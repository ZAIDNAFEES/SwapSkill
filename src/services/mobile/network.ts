/**
 * Mobile Network Resilience & Connectivity Service
 * Monitors Online/Offline status, Wi-Fi ↔ Cellular transitions,
 * and triggers proactive WebRTC / Firestore re-sync when network returns.
 */

import { Network, ConnectionStatus } from "@capacitor/network";
import { Capacitor } from "@capacitor/core";
import { logWarn } from "../../utils/logger";

export type NetworkStatusChangeListener = (status: {
  connected: boolean;
  connectionType: string;
}) => void;

export function normalizeConnectionType(raw?: string | null): string {
  const clean = String(raw || "").trim().toLowerCase();
  if (!clean) return "unknown";
  return clean;
}

export function isKnownActiveNetworkType(netType: string): boolean {
  return Boolean(netType && netType !== "none" && netType !== "unknown");
}

export interface CallNetworkMonitorDeps {
  getCurrentStatus: () => Promise<{ connected: boolean; connectionType: string }>;
  getCachedStatus?: () => { connected: boolean; connectionType: string; initialized: boolean };
  onNetworkStatusChange: (listener: NetworkStatusChangeListener) => () => void;
  getConnectionState: () => RTCPeerConnectionState | null | undefined;
  getIceConnectionState: () => RTCIceConnectionState | null | undefined;
  onDisconnected?: () => void;
  onHealthyStatus?: () => void;
  onRecoveringStatus?: () => void;
  onRecover: (reason: string, force: boolean) => void;
  settleDelayMs?: number;
}

export function attachCallNetworkMonitor(deps: CallNetworkMonitorDeps): () => void {
  const cached = deps.getCachedStatus?.();
  let lastNetType: string | null = cached?.initialized
    ? normalizeConnectionType(cached.connectionType)
    : null;
  let lastActiveNetType: string | null =
    lastNetType && isKnownActiveNetworkType(lastNetType) ? lastNetType : null;
  let receivedEvent = false;
  let disposed = false;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  const settleDelayMs = deps.settleDelayMs ?? 450;

  const clearSettleTimer = () => {
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  void deps
    .getCurrentStatus()
    .then((initial) => {
      if (disposed || receivedEvent) return;
      const initialType = normalizeConnectionType(initial?.connectionType);
      if (lastNetType === null) {
        lastNetType = initialType;
      }
      if (!lastActiveNetType && isKnownActiveNetworkType(initialType)) {
        lastActiveNetType = initialType;
      }
      if (initial && initial.connected === false) {
        deps.onDisconnected?.();
      }
    })
    .catch((err) => {
      logWarn("network.initialStatus", err);
    });

  const unsub = deps.onNetworkStatusChange((netStatus) => {
    if (disposed) return;
    receivedEvent = true;

    const prevType = lastNetType;
    const prevActiveType = lastActiveNetType;
    const nextType = normalizeConnectionType(netStatus?.connectionType);
    lastNetType = nextType;
    if (isKnownActiveNetworkType(nextType)) {
      lastActiveNetType = nextType;
    }

    if (!netStatus?.connected) {
      clearSettleTimer();
      deps.onDisconnected?.();
      return;
    }

    const pcState = deps.getConnectionState();
    const iceState = deps.getIceConnectionState();
    if (!pcState || pcState === "closed" || pcState === "new") {
      return;
    }

    // Ignore initial snapshot/unknown-only baselines before a known active interface existed,
    // and compare across unknown/none gaps using the preserved last active interface.
    const hasBaseline = prevType !== null;
    const switchedBetweenKnownInterfaces = Boolean(
      hasBaseline &&
        isKnownActiveNetworkType(nextType) &&
        prevActiveType &&
        prevActiveType !== nextType
    );

    const cameBackOnline = Boolean(
      hasBaseline &&
        prevType === "none" &&
        isKnownActiveNetworkType(nextType) &&
        pcState === "connecting"
    );

    const isDegraded =
      iceState === "disconnected" ||
      iceState === "failed" ||
      pcState === "disconnected" ||
      pcState === "failed";

    if (isDegraded || switchedBetweenKnownInterfaces || cameBackOnline) {
      deps.onRecoveringStatus?.();
      clearSettleTimer();
      settleTimer = setTimeout(() => {
        settleTimer = null;
        if (disposed) return;
        const postPc = deps.getConnectionState();
        const postIce = deps.getIceConnectionState();
        if (!postPc || postPc === "closed" || postPc === "new") return;

        const postHealthy =
          postPc === "connected" &&
          (postIce === "connected" || postIce === "completed") &&
          !switchedBetweenKnownInterfaces;
        if (postHealthy) {
          deps.onHealthyStatus?.();
          return;
        }

        deps.onRecover(
          switchedBetweenKnownInterfaces ? "Network interface switched" : "Network restored",
          switchedBetweenKnownInterfaces
        );
      }, settleDelayMs);
    } else {
      deps.onHealthyStatus?.();
    }
  });

  return () => {
    disposed = true;
    clearSettleTimer();
    try {
      unsub();
    } catch (_) {
      // INTENTIONAL: Network listener teardown is safe to ignore on unmount.
    }
  };
}

export class MobileNetworkService {
  private listeners: Set<NetworkStatusChangeListener> = new Set();
  private isOnlineState: boolean = true;
  private currentConnectionType: string = "unknown";
  private hasResolvedInitialStatus = false;
  private isInitialized = false;
  private initPromise: Promise<void> | null = null;

  public async init(): Promise<void> {
    if (typeof window === "undefined") return;
    if (this.initPromise) return this.initPromise;
    this.isInitialized = true;

    this.initPromise = (async () => {
      if (Capacitor.isNativePlatform()) {
        try {
          const status = await Network.getStatus();
          this.isOnlineState = status.connected;
          this.currentConnectionType = normalizeConnectionType(status.connectionType);
          this.hasResolvedInitialStatus = true;

          Network.addListener("networkStatusChange", (nextStatus: ConnectionStatus) => {
            const normalizedType = normalizeConnectionType(nextStatus.connectionType);
            console.log(
              `[MobileNetwork] Native network status changed: connected=${nextStatus.connected}, type=${normalizedType}`
            );
            this.isOnlineState = nextStatus.connected;
            this.currentConnectionType = normalizedType;
            this.hasResolvedInitialStatus = true;
            this.notifyListeners({
              connected: nextStatus.connected,
              connectionType: normalizedType,
            });
          });
          return;
        } catch (err) {
          console.warn("[MobileNetwork] Network plugin init error:", err);
        }
      }

      // Web Fallback
      const navOnline = typeof navigator !== "undefined" ? navigator.onLine : true;
      const webConnType =
        typeof navigator !== "undefined" && (navigator as any).connection?.type
          ? normalizeConnectionType((navigator as any).connection.type)
          : navOnline
          ? "wifi"
          : "none";
      this.isOnlineState = navOnline;
      this.currentConnectionType = webConnType;
      this.hasResolvedInitialStatus = true;

      window.addEventListener("online", () => {
        const nextWebType =
          typeof navigator !== "undefined" && (navigator as any).connection?.type
            ? normalizeConnectionType((navigator as any).connection.type)
            : "wifi";
        console.log(`[MobileNetwork] Browser online event (type=${nextWebType})`);
        this.isOnlineState = true;
        this.currentConnectionType = nextWebType;
        this.hasResolvedInitialStatus = true;
        this.notifyListeners({ connected: true, connectionType: nextWebType });
      });

      window.addEventListener("offline", () => {
        console.log("[MobileNetwork] Browser offline event");
        this.isOnlineState = false;
        this.currentConnectionType = "none";
        this.hasResolvedInitialStatus = true;
        this.notifyListeners({ connected: false, connectionType: "none" });
      });
    })();

    return this.initPromise;
  }

  public async getCurrentStatus(): Promise<{ connected: boolean; connectionType: string }> {
    if (!this.isInitialized && typeof window !== "undefined") {
      await this.init();
    }
    if (Capacitor.isNativePlatform()) {
      try {
        const status = await Network.getStatus();
        this.isOnlineState = status.connected;
        this.currentConnectionType = normalizeConnectionType(status.connectionType);
        this.hasResolvedInitialStatus = true;
        return {
          connected: status.connected,
          connectionType: this.currentConnectionType,
        };
      } catch (err) {
        logWarn("network.nativeStatus", err);
      }
    }
    const connected = typeof navigator !== "undefined" ? navigator.onLine : this.isOnlineState;
    this.isOnlineState = connected;
    if (!connected) {
      this.currentConnectionType = "none";
    }
    this.hasResolvedInitialStatus = true;
    return {
      connected,
      connectionType: this.currentConnectionType,
    };
  }

  public getCachedStatus(): { connected: boolean; connectionType: string; initialized: boolean } {
    return {
      connected: this.isOnlineState,
      connectionType: this.currentConnectionType,
      initialized: this.hasResolvedInitialStatus,
    };
  }

  public isOnline(): boolean {
    return this.isOnlineState;
  }

  public addListener(listener: NetworkStatusChangeListener): () => void {
    if (!this.isInitialized && typeof window !== "undefined") {
      void this.init();
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public onNetworkStatusChange(listener: NetworkStatusChangeListener): () => void {
    return this.addListener(listener);
  }

  private notifyListeners(status: { connected: boolean; connectionType: string }) {
    this.listeners.forEach((listener) => {
      try {
        listener(status);
      } catch (err) {
        console.error("[MobileNetwork] Error in listener:", err);
      }
    });
  }
}

export const mobileNetworkService = new MobileNetworkService();
