/**
 * WebRTC 1-to-1 Real-Time Audio/Video Communication Service
 * 
 * Provides pure standard WebRTC peer connection, media capture, camera switching,
 * track management, and deterministic resource cleanup for SwapSkill on Web & Android APK.
 */

import { getApiBaseUrl } from "../utils/apiConfig";
import { auth } from "../firebase";

export interface WebRTCServiceEvents {
  onRemoteStream?: (stream: MediaStream) => void;
  onLocalStream?: (stream: MediaStream) => void;
  onIceCandidate?: (candidate: RTCIceCandidate) => void;
  onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
  onIceConnectionStateChange?: (state: RTCIceConnectionState) => void;
  onIceGatheringStateChange?: (state: RTCIceGatheringState) => void;
  onIceRestartNeeded?: () => void;
  onRenegotiationNeeded?: () => void;
  onError?: (error: Error) => void;
}

export interface WebRTCMediaOptions {
  video?: boolean;
  audio?: boolean;
  facingMode?: "user" | "environment";
  preferredVideoDeviceId?: string;
}

export interface IceBootstrapStatus {
  ok: boolean;
  turnConfigured: boolean;
  turnProvider: string | null;
  diagnostic: string;
  fetchedAt: number;
  fromCache: boolean;
  httpStatus?: number;
}

export interface MediaFlowVerificationResult {
  connected: boolean;
  mediaFlowing: boolean;
  audioFlowing?: boolean;
  videoFlowing?: boolean;
  hasRemoteAudio: boolean;
  hasRemoteVideo: boolean;
  inboundAudioBytes: number;
  inboundVideoBytes: number;
  inboundAudioDeltaBytes?: number;
  inboundVideoDeltaBytes?: number;
  inboundVideoFramesDecoded?: number;
  inboundVideoFramesDelta?: number;
  remoteVideoTrackState?: "live" | "muted" | "disabled" | "ended" | "missing";
  remoteVideoExpected?: boolean;
  outboundAudioBytes: number;
  outboundVideoBytes: number;
  gatheredCandidateTypes: string[];
  connectionState: RTCPeerConnectionState | null;
  iceConnectionState: RTCIceConnectionState | null;
  usingRelay?: boolean;
  selectedCandidatePairState?: string | null;
  localCandidateType?: string | null;
  remoteCandidateType?: string | null;
  selectedProtocol?: string | null;
}

export interface VideoElementHealthStatus {
  attached: boolean;
  matchingTrack: boolean;
  paused: boolean;
  readyState: number;
  videoWidth: number;
  videoHeight: number;
}

export interface VideoHealthDecision {
  status:
    | "healthy"
    | "camera_disabled"
    | "temporary_muted"
    | "track_ended"
    | "element_detached_or_paused"
    | "pending_stall_confirmation"
    | "video_stalled_recover"
    | "cooldown_or_bounded";
  shouldReattachVideoElement: boolean;
  shouldRequestIceRestart: boolean;
  diagnostic: string;
}

export interface ParsedSdpIceUfrags {
  sessionUfrag: string;
  mediaUfrags: Map<string, string>;
  byMlineIndex: Map<number, string>;
  primaryUfrag: string;
}

export function parseSdpIceUfrags(sdp?: string | null): ParsedSdpIceUfrags {
  const mediaUfrags = new Map<string, string>();
  const byMlineIndex = new Map<number, string>();
  let sessionUfrag = "";
  if (!sdp || typeof sdp !== "string") {
    return { sessionUfrag, mediaUfrags, byMlineIndex, primaryUfrag: "" };
  }

  const lines = sdp.split(/\r?\n/);
  let currentMline = -1;
  let currentMid: string | null = null;
  let currentSectionUfrag = "";

  const commitCurrentSection = () => {
    if (currentMline < 0) return;
    const effective = currentSectionUfrag || sessionUfrag;
    if (effective) {
      byMlineIndex.set(currentMline, effective);
      if (currentMid !== null) {
        mediaUfrags.set(currentMid, effective);
      }
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("m=")) {
      commitCurrentSection();
      currentMline += 1;
      currentMid = null;
      currentSectionUfrag = "";
      continue;
    }
    if (line.startsWith("a=ice-ufrag:")) {
      const val = line.slice("a=ice-ufrag:".length).trim();
      if (val) {
        if (currentMline < 0) {
          sessionUfrag = val;
        } else {
          currentSectionUfrag = val;
        }
      }
      continue;
    }
    if (currentMline >= 0 && line.startsWith("a=mid:")) {
      const mid = line.slice("a=mid:".length).trim();
      if (mid) {
        currentMid = mid;
      }
    }
  }
  commitCurrentSection();

  const firstMediaUfrag = byMlineIndex.size > 0 ? Array.from(byMlineIndex.values())[0] : "";
  return {
    sessionUfrag,
    mediaUfrags,
    byMlineIndex,
    primaryUfrag: firstMediaUfrag || sessionUfrag || "",
  };
}

export function extractIceUfragFromSdp(sdp?: string | null): string {
  return parseSdpIceUfrags(sdp).primaryUfrag;
}

export function inspectVideoElementHealth(
  el: HTMLVideoElement | null | undefined,
  stream: MediaStream | null | undefined
): VideoElementHealthStatus | null {
  if (!el || !stream) return null;
  const vTracks = stream.getVideoTracks().filter((t) => t.readyState !== "ended");
  if (vTracks.length === 0) return null;
  const currSrc = el.srcObject as MediaStream | null;
  const currIds = currSrc ? currSrc.getVideoTracks().map((t) => t.id).join(",") : "";
  const nextIds = vTracks.map((t) => t.id).join(",");
  return {
    attached: Boolean(currSrc),
    matchingTrack: Boolean(currSrc && currIds === nextIds),
    paused: Boolean(el.paused),
    readyState: Number(el.readyState || 0),
    videoWidth: Number(el.videoWidth || 0),
    videoHeight: Number(el.videoHeight || 0),
  };
}

export class RemoteVideoHealthTracker {
  private consecutiveStallSamples = 0;
  private stallStartedAtMs: number | null = null;
  private mutedStartedAtMs: number | null = null;
  private lastRecoveryAtMs = 0;
  private recoveryAttempts = 0;
  private readonly minConsecutiveSamples: number;
  private readonly minStallDurationMs: number;
  private readonly tempMutedGraceMs: number;
  private readonly cooldownMs: number;
  private readonly maxRecoveries: number;

  constructor(options?: {
    minConsecutiveSamples?: number;
    minStallDurationMs?: number;
    tempMutedGraceMs?: number;
    cooldownMs?: number;
    maxRecoveries?: number;
  }) {
    this.minConsecutiveSamples = options?.minConsecutiveSamples ?? 3;
    this.minStallDurationMs = options?.minStallDurationMs ?? 5000;
    this.tempMutedGraceMs = options?.tempMutedGraceMs ?? 8000;
    this.cooldownMs = options?.cooldownMs ?? 15000;
    this.maxRecoveries = options?.maxRecoveries ?? 2;
  }

  public resetStallWindow(): void {
    this.consecutiveStallSamples = 0;
    this.stallStartedAtMs = null;
  }

  public resetMutedWindow(): void {
    this.mutedStartedAtMs = null;
  }

  public evaluate(params: {
    flow: MediaFlowVerificationResult;
    remoteCameraDisabled?: boolean;
    videoElementStatus?: VideoElementHealthStatus | null;
    nowMs?: number;
  }): VideoHealthDecision {
    const nowMs = params.nowMs ?? Date.now();
    const { flow, remoteCameraDisabled, videoElementStatus } = params;

    // Only explicit remote camera-off signaling or inactive/missing video negotiation disables recovery
    if (remoteCameraDisabled === true || flow.remoteVideoExpected === false) {
      this.resetStallWindow();
      this.resetMutedWindow();
      return {
        status: "camera_disabled",
        shouldReattachVideoElement: false,
        shouldRequestIceRestart: false,
        diagnostic: "Remote camera explicitly disabled or video transceiver inactive; skipping recovery.",
      };
    }

    if (flow.remoteVideoTrackState === "ended") {
      this.resetStallWindow();
      this.resetMutedWindow();
      return {
        status: "track_ended",
        shouldReattachVideoElement: false,
        shouldRequestIceRestart: false,
        diagnostic: "Remote video track ended; waiting for remote renegotiation.",
      };
    }

    // Track muted is treated as temporary unless sustained beyond grace period without RTP
    if (flow.remoteVideoTrackState === "muted" && !flow.videoFlowing) {
      this.resetStallWindow();
      if (this.mutedStartedAtMs === null) {
        this.mutedStartedAtMs = nowMs;
      }
      const mutedElapsedMs = nowMs - this.mutedStartedAtMs;
      if (mutedElapsedMs < this.tempMutedGraceMs) {
        return {
          status: "temporary_muted",
          shouldReattachVideoElement: false,
          shouldRequestIceRestart: false,
          diagnostic: `Remote video track temporarily muted (${mutedElapsedMs}ms/${this.tempMutedGraceMs}ms grace); monitoring before recovery.`,
        };
      }

      if (
        this.recoveryAttempts >= this.maxRecoveries ||
        (this.lastRecoveryAtMs > 0 && nowMs - this.lastRecoveryAtMs < this.cooldownMs)
      ) {
        return {
          status: "cooldown_or_bounded",
          shouldReattachVideoElement: false,
          shouldRequestIceRestart: false,
          diagnostic: `Sustained mute recovery bounded/cooldown active (attempts=${this.recoveryAttempts}/${this.maxRecoveries}).`,
        };
      }

      this.recoveryAttempts += 1;
      this.lastRecoveryAtMs = nowMs;
      this.resetMutedWindow();
      return {
        status: "video_stalled_recover",
        shouldReattachVideoElement: true,
        shouldRequestIceRestart: true,
        diagnostic: `Remote video track remained muted beyond ${this.tempMutedGraceMs}ms; requesting bounded ICE recovery #${this.recoveryAttempts}.`,
      };
    }

    // Any live/unmuted video RTP resets temporary-muted condition
    this.resetMutedWindow();

    if (flow.videoFlowing) {
      this.resetStallWindow();
      const needsElementFix = Boolean(
        videoElementStatus &&
          (!videoElementStatus.attached ||
            !videoElementStatus.matchingTrack ||
            videoElementStatus.paused ||
            (videoElementStatus.videoWidth === 0 && videoElementStatus.readyState < 2))
      );
      if (needsElementFix) {
        return {
          status: "element_detached_or_paused",
          shouldReattachVideoElement: true,
          shouldRequestIceRestart: false,
          diagnostic: "Video RTP is flowing but <video> element is detached/paused/unrendered; rebinding media element without ICE restart.",
        };
      }
      return {
        status: "healthy",
        shouldReattachVideoElement: false,
        shouldRequestIceRestart: false,
        diagnostic: "Remote video RTP and rendering healthy.",
      };
    }

    // Video RTP stopped increasing while remote video is expected to be active
    if (this.stallStartedAtMs === null) {
      this.stallStartedAtMs = nowMs;
    }
    this.consecutiveStallSamples += 1;
    const stallElapsedMs = nowMs - this.stallStartedAtMs;

    if (
      this.consecutiveStallSamples < this.minConsecutiveSamples ||
      stallElapsedMs < this.minStallDurationMs
    ) {
      return {
        status: "pending_stall_confirmation",
        shouldReattachVideoElement: false,
        shouldRequestIceRestart: false,
        diagnostic: `Inbound video bytes flat (sample ${this.consecutiveStallSamples}/${this.minConsecutiveSamples}, elapsed=${stallElapsedMs}ms); waiting before recovery.`,
      };
    }

    if (
      this.recoveryAttempts >= this.maxRecoveries ||
      (this.lastRecoveryAtMs > 0 && nowMs - this.lastRecoveryAtMs < this.cooldownMs)
    ) {
      return {
        status: "cooldown_or_bounded",
        shouldReattachVideoElement: false,
        shouldRequestIceRestart: false,
        diagnostic: `Video stall recovery bounded/cooldown active (attempts=${this.recoveryAttempts}/${this.maxRecoveries}).`,
      };
    }

    this.recoveryAttempts += 1;
    this.lastRecoveryAtMs = nowMs;
    this.resetStallWindow();
    return {
      status: "video_stalled_recover",
      shouldReattachVideoElement: true,
      shouldRequestIceRestart: true,
      diagnostic: `Sustained inbound video RTP stall confirmed (audioFlowing=${Boolean(flow.audioFlowing)}); requesting signaled ICE recovery #${this.recoveryAttempts}.`,
    };
  }
}

/**
 * Normalizes and validates any raw STUN/TURN URL into valid RFC-compliant WebRTC format.
 * Preserves STUN as STUN, fixes 'turn://' / 'stun://' double-slash typos,
 * drops dead/obsolete hosts, and discards invalid entries so RTCPeerConnection never throws.
 */
export function sanitizeIceUrl(rawUrl: string, hasCredentials = false): string | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  let url = rawUrl.trim().replace(/\/+$/, "");
  if (!url) return null;

  // Drop dead stun.relay.metered.ca or obsolete free.expressturn.com entries
  if (/stun\.relay\.metered\.ca/i.test(url) || /expressturn\.com/i.test(url)) {
    return null;
  }

  // Fix common typo: protocol with double slashes (e.g., turn://host:3478 or turns://host:5349)
  if (/^turns?:\/\//i.test(url)) {
    url = url.replace(/^turn:\/\//i, "turn:").replace(/^turns:\/\//i, "turns:");
  } else if (/^stuns?:\/\//i.test(url)) {
    url = url.replace(/^stun:\/\//i, "stun:").replace(/^stuns:\/\//i, "stuns:");
  }

  // If already starts with valid scheme (never convert stun: into turn:)
  if (/^(stun|stuns|turn|turns):/i.test(url)) {
    return url;
  }

  // Missing scheme: infer conservatively from credentials or hostname
  const isTurn = hasCredentials || /turn|relay/i.test(url);
  const isSecure = /:5349\b/i.test(url) || /transport=(tls|tcp-tls)/i.test(url) || /\bturns\b/i.test(url);

  if (isTurn) {
    return `${isSecure ? "turns:" : "turn:"}${url}`;
  } else {
    return `${isSecure ? "stuns:" : "stun:"}${url}`;
  }
}

/**
 * Sanitizes an array of RTCIceServer objects:
 * - Normalizes all URLs so none can throw "not a valid stun or turn URL"
 * - Drops TURN entries missing non-empty username or credential (prevents challenge failures)
 * - Drops completely invalid / dead entries and guarantees valid STUN fallback
 */
export function sanitizeIceServers(servers: RTCIceServer[]): RTCIceServer[] {
  if (!Array.isArray(servers) || servers.length === 0) {
    return DEFAULT_ICE_SERVERS;
  }

  const sanitized: RTCIceServer[] = [];

  for (const server of servers) {
    if (!server) continue;
    const rawUrls = Array.isArray(server.urls) ? server.urls : [server.urls];
    const hasCreds =
      typeof server.username === "string" &&
      server.username.trim().length > 0 &&
      typeof server.credential === "string" &&
      server.credential.trim().length > 0;

    const validUrls: string[] = [];
    for (const raw of rawUrls) {
      const fixed = sanitizeIceUrl(raw, hasCreds);
      if (!fixed || !/^(stun|stuns|turn|turns):/i.test(fixed)) continue;
      // Never emit TURN servers without non-empty credentials
      if (/^turns?:/i.test(fixed) && !hasCreds) continue;
      if (!validUrls.includes(fixed)) {
        validUrls.push(fixed);
      }
    }

    if (validUrls.length > 0) {
      sanitized.push({
        urls: validUrls.length === 1 ? validUrls[0] : validUrls,
        ...(hasCreds ? { username: server.username!.trim(), credential: server.credential!.trim() } : {}),
      });
    }
  }

  return sanitized.length > 0 ? sanitized : DEFAULT_ICE_SERVERS;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
];

const ICE_SERVER_CACHE_TTL_MS = 5 * 60 * 1000;
const ICE_FETCH_ATTEMPT_TIMEOUT_MS = 4500;
const ICE_FETCH_MAX_ATTEMPTS = 4;
const ICE_AUTH_WAIT_MS = 6000;

export class WebRTCService {
  private peerConnection: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private outboundStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private seenCandidates = new Set<string>();
  private gatheredCandidateTypes = new Set<string>();
  private events: WebRTCServiceEvents = {};
  private currentFacingMode: "user" | "environment" = "user";
  private isCleanedUp = false;
  private configuredTurnPresent = false;
  private static cachedIceServers: RTCIceServer[] | null = null;
  private static lastIceRefreshAt = 0;
  private static iceRefreshInFlight: Promise<RTCIceServer[]> | null = null;
  private static lastIceBootstrapStatus: IceBootstrapStatus = {
    ok: false,
    turnConfigured: false,
    turnProvider: null,
    diagnostic: "ICE bootstrap not yet executed.",
    fetchedAt: 0,
    fromCache: false,
  };
  private isRestartingIce = false;
  private isRenegotiating = false;
  private pendingRenegotiation = false;
  private isAnswerer = false;
  private enableVideoRequested = true;
  private audioOnlyFallback = false;
  private requireVideoTrackOnInitialSdp = false;
  private hasCreatedInitialOffer = false;
  private lastCreatedInitialOffer: { type: "offer"; sdp: string } | null = null;
  private lastAnsweredOfferSdp: string | null = null;
  private lastCreatedAnswer: { type: "answer"; sdp: string } | null = null;
  private remoteIceGeneration = 0;
  private lastRemoteIceUfrag: string | null = null;
  private remoteSessionIceUfrag = "";
  private remoteMediaIceUfrags = new Map<string, string>();
  private remoteMlineIceUfrags = new Map<number, string>();
  private retiredRemoteIceUfrags = new Set<string>();
  private candidateRetryMeta = new WeakMap<RTCIceCandidateInit, { retries: number }>();
  private pendingCandidateRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private lastStatsSample: {
    sampledAtMs: number;
    inboundAudioBytes: number;
    inboundVideoBytes: number;
    inboundVideoFramesDecoded: number;
  } | null = null;
  private attachedRemoteTracks = new WeakSet<MediaStreamTrack>();
  private remoteTrackCleanupFns: Array<() => void> = [];
  private remoteVideoMutedSinceMs: number | null = null;
  private negotiatedSentKinds = new Set<"audio" | "video">();
  private iceRestartDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private screenStream: MediaStream | null = null;
  private savedCameraTrack: MediaStreamTrack | null = null;
  private onScreenShareEndedCallback?: () => void;
  private sdpQueue: Promise<any> = Promise.resolve();

  private runSdpSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.sdpQueue.then(fn, fn);
    this.sdpQueue = next.catch(() => {});
    return next;
  }

  public static hasTurnServer(servers?: RTCIceServer[] | null): boolean {
    if (!Array.isArray(servers) || servers.length === 0) return false;
    return servers.some((s) => {
      const urls = Array.isArray(s?.urls) ? s.urls : [s?.urls];
      const hasTurnUrl = urls.some((u) => typeof u === "string" && /^turns?:/i.test(u.trim()));
      const hasCreds =
        typeof s?.username === "string" &&
        s.username.trim().length > 0 &&
        typeof s?.credential === "string" &&
        s.credential.trim().length > 0;
      return hasTurnUrl && hasCreds;
    });
  }

  public static getLastIceBootstrapStatus(): IceBootstrapStatus {
    return { ...WebRTCService.lastIceBootstrapStatus };
  }

  public static hasPendingIceRefresh(): boolean {
    return Boolean(WebRTCService.iceRefreshInFlight);
  }

  public hasConfiguredTurn(): boolean {
    return this.configuredTurnPresent;
  }

  public static resetIceCacheForTests(): void {
    WebRTCService.cachedIceServers = null;
    WebRTCService.lastIceRefreshAt = 0;
    WebRTCService.iceRefreshInFlight = null;
    WebRTCService.lastIceBootstrapStatus = {
      ok: false,
      turnConfigured: false,
      turnProvider: null,
      diagnostic: "ICE bootstrap reset.",
      fetchedAt: 0,
      fromCache: false,
    };
  }

  constructor(events?: WebRTCServiceEvents) {
    if (events) {
      this.events = events;
    }
  }

  private static async waitForAuthUser(maxWaitMs = ICE_AUTH_WAIT_MS): Promise<any | null> {
    if (auth?.currentUser) return auth.currentUser;
    if (!auth) return null;

    const hasOnAuthStateChanged = typeof (auth as any).onAuthStateChanged === "function";
    const hasAuthStateReady = typeof (auth as any).authStateReady === "function";
    if (!hasOnAuthStateChanged && !hasAuthStateReady) return auth.currentUser || null;

    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let unsub: (() => void) | undefined;
      const done = (user: any | null) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (typeof unsub === "function") {
          try { unsub(); } catch (_) {}
        }
        resolve(user);
      };
      timer = setTimeout(() => done(auth.currentUser || null), maxWaitMs);

      if (hasAuthStateReady) {
        Promise.resolve((auth as any).authStateReady())
          .then(() => {
            if (auth.currentUser) {
              done(auth.currentUser);
            }
          })
          .catch(() => {});
      }

      if (hasOnAuthStateChanged) {
        try {
          unsub = (auth as any).onAuthStateChanged((u: any) => {
            if (u) done(u);
          });
        } catch (_) {
          if (!hasAuthStateReady) done(auth.currentUser || null);
        }
      }
    });
  }

  /**
   * Securely loads TURN & STUN servers from the backend `/api/webrtc/ice-servers` BEFORE creating RTCPeerConnection.
   * Waits for auth readiness if needed and retries transient errors with exponential backoff + jitter.
   * Never logs or exposes credentials/tokens.
   */
  public static async fetchIceServers(forceRefresh = false): Promise<RTCIceServer[]> {
    const now = Date.now();
    const isCold = WebRTCService.lastIceRefreshAt === 0;
    const missingTurn = !WebRTCService.hasTurnServer(WebRTCService.cachedIceServers);
    const isStale = now - WebRTCService.lastIceRefreshAt > ICE_SERVER_CACHE_TTL_MS;

    if (!forceRefresh && !isCold && !isStale && !missingTurn && WebRTCService.cachedIceServers) {
      WebRTCService.lastIceBootstrapStatus = {
        ...WebRTCService.lastIceBootstrapStatus,
        fromCache: true,
      };
      return sanitizeIceServers(WebRTCService.cachedIceServers);
    }

    if (WebRTCService.iceRefreshInFlight) {
      return WebRTCService.iceRefreshInFlight;
    }

    const baseUrl = getApiBaseUrl();
    const endpoint = baseUrl ? `${baseUrl}/api/webrtc/ice-servers` : "/api/webrtc/ice-servers";

    WebRTCService.iceRefreshInFlight = (async (): Promise<RTCIceServer[]> => {
      try {
        let user = await WebRTCService.waitForAuthUser(ICE_AUTH_WAIT_MS);
        if (!user || typeof user.getIdToken !== "function") {
          const fallbackCached = WebRTCService.hasTurnServer(WebRTCService.cachedIceServers)
            ? sanitizeIceServers(WebRTCService.cachedIceServers!)
            : null;
          const diag = fallbackCached
            ? "Auth user temporarily unavailable; reusing previously validated TURN cache."
            : "Auth user unavailable during ICE bootstrap; using Google STUN fallback only (cross-network/mobile-data calls require authenticated TURN).";
          WebRTCService.lastIceBootstrapStatus = {
            ok: false,
            turnConfigured: Boolean(fallbackCached),
            turnProvider: fallbackCached ? WebRTCService.lastIceBootstrapStatus.turnProvider : null,
            diagnostic: diag,
            fetchedAt: Date.now(),
            fromCache: Boolean(fallbackCached),
          };
          console.warn(`[WebRTC] ${diag}`);
          return fallbackCached || DEFAULT_ICE_SERVERS;
        }

        let lastStatus: number | undefined;
        let forceTokenRefresh = false;

        for (let attempt = 1; attempt <= ICE_FETCH_MAX_ATTEMPTS; attempt++) {
          const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
          const timeoutId = controller ? setTimeout(() => controller.abort(), ICE_FETCH_ATTEMPT_TIMEOUT_MS) : null;

          try {
            if (!user || typeof user.getIdToken !== "function") {
              user = await WebRTCService.waitForAuthUser(1500);
            }
            const idToken = user ? await user.getIdToken(forceTokenRefresh) : "";
            forceTokenRefresh = false;

            const res = await fetch(endpoint, {
              signal: controller ? controller.signal : undefined,
              headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
            });
            if (timeoutId) clearTimeout(timeoutId);
            lastStatus = res?.status;

            if (res && res.ok) {
              const data = await res.json();
              if (data && Array.isArray(data.iceServers) && data.iceServers.length > 0) {
                const resolvedServers = sanitizeIceServers(data.iceServers);
                const hasTurnCreds = WebRTCService.hasTurnServer(resolvedServers);
                const backendTurnFlag = data.turnEnabled !== false && data.turnConfigured !== false;
                const turnReady = hasTurnCreds && backendTurnFlag;
                const diagnostic =
                  typeof data.diagnostic === "string" && data.diagnostic
                    ? data.diagnostic
                    : turnReady
                    ? "TURN relay credentials configured (relay allocation pending WebRTC ICE check)."
                    : "Backend returned STUN-only servers (no valid TURN credentials configured).";

                if (turnReady) {
                  WebRTCService.cachedIceServers = resolvedServers;
                  WebRTCService.lastIceRefreshAt = Date.now();
                } else {
                  WebRTCService.cachedIceServers = null;
                  WebRTCService.lastIceRefreshAt = 0;
                }

                WebRTCService.lastIceBootstrapStatus = {
                  ok: true,
                  turnConfigured: turnReady,
                  turnProvider: turnReady && typeof data.turnProvider === "string" ? data.turnProvider : null,
                  diagnostic,
                  fetchedAt: Date.now(),
                  fromCache: false,
                  httpStatus: res.status,
                };

                if (!turnReady) {
                  console.warn(`[WebRTC] TURN unavailable during ICE bootstrap (${diagnostic}); using Google STUN fallback only.`);
                } else {
                  console.log(
                    `[WebRTC] ICE bootstrap loaded ${resolvedServers.length} servers (provider=${
                      WebRTCService.lastIceBootstrapStatus.turnProvider || "unknown"
                    }, turnCredentialsPresent=true)`
                  );
                }
                return resolvedServers;
              }
            }

            // Force-refresh Firebase token once on 401 before failing or retrying
            if (res && res.status === 401 && attempt < ICE_FETCH_MAX_ATTEMPTS) {
              forceTokenRefresh = true;
            } else if (res && res.status >= 400 && res.status < 500 && res.status !== 429) {
              break;
            }
          } catch (_) {
            if (timeoutId) clearTimeout(timeoutId);
          }

          if (attempt < ICE_FETCH_MAX_ATTEMPTS) {
            const baseDelay = attempt === 1 ? 300 : attempt === 2 ? 700 : 1400;
            const jitter = Math.floor(Math.random() * 120);
            await new Promise((r) => setTimeout(r, baseDelay + jitter));
          }
        }

        const cachedTurn = WebRTCService.hasTurnServer(WebRTCService.cachedIceServers)
          ? sanitizeIceServers(WebRTCService.cachedIceServers!)
          : null;
        const diag = `Failed to fetch ICE servers from backend (${endpoint}${
          lastStatus ? ` HTTP ${lastStatus}` : ""
        }); ${cachedTurn ? "reusing cached TURN servers." : "falling back to Google STUN-only."}`;
        WebRTCService.lastIceBootstrapStatus = {
          ok: false,
          turnConfigured: Boolean(cachedTurn),
          turnProvider: cachedTurn ? WebRTCService.lastIceBootstrapStatus.turnProvider : null,
          diagnostic: diag,
          fetchedAt: Date.now(),
          fromCache: Boolean(cachedTurn),
          httpStatus: lastStatus,
        };
        console.warn(`[WebRTC] ${diag}`);
        return cachedTurn || DEFAULT_ICE_SERVERS;
      } finally {
        WebRTCService.iceRefreshInFlight = null;
      }
    })();

    return WebRTCService.iceRefreshInFlight;
  }

  public setEvents(events: WebRTCServiceEvents) {
    this.events = { ...this.events, ...events };
  }

  /**
   * Acquire local camera and microphone stream with optimal mobile audio processing
   */
  public async getLocalUserMedia(options: WebRTCMediaOptions = {}): Promise<MediaStream> {
    const {
      video = true,
      audio = true,
      facingMode = "user",
      preferredVideoDeviceId,
    } = options;

    this.currentFacingMode = facingMode;

    if (this.localStream) {
      this.stopLocalTracks();
    }

    const videoConstraints: MediaTrackConstraints | boolean = video
      ? preferredVideoDeviceId
        ? { deviceId: { exact: preferredVideoDeviceId } }
        : {
            facingMode: { ideal: facingMode },
            width: { ideal: 640, max: 1280 },
            height: { ideal: 480, max: 720 },
            frameRate: { ideal: 30, max: 30 },
          }
      : false;

    const audioConstraints: MediaTrackConstraints | boolean = audio
      ? {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        }
      : false;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: audioConstraints,
      });

      this.localStream = stream;
      this.isCleanedUp = false;
      console.log(`[WEBRTC] LOCAL_STREAM_READY: ${stream.getVideoTracks().length} video, ${stream.getAudioTracks().length} audio tracks`);
      this.events.onLocalStream?.(stream);
      return stream;
    } catch (err: any) {
      console.warn("[WebRTC] Primary getUserMedia failed, attempting fallback:", err);
      // Fallback: try basic video & audio without restrictive constraints
      try {
        const fallbackStream = await navigator.mediaDevices.getUserMedia({
          video: !!video,
          audio: !!audio,
        });
        this.localStream = fallbackStream;
        this.isCleanedUp = false;
        console.log(`[WEBRTC] LOCAL_STREAM_READY (Fallback): ${fallbackStream.getVideoTracks().length} video, ${fallbackStream.getAudioTracks().length} audio tracks`);
        this.events.onLocalStream?.(fallbackStream);
        return fallbackStream;
      } catch (fallbackErr: any) {
        console.error("[WebRTC] Fallback getUserMedia also failed:", fallbackErr);
        throw fallbackErr;
      }
    }
  }

  /**
   * Directly sets an already acquired local stream
   */
  public setLocalStream(stream: MediaStream | null): void {
    this.localStream = stream;
    if (stream) {
      this.isCleanedUp = false;
      console.log(`[WEBRTC] LOCAL_STREAM_READY (Set directly): ${stream.getVideoTracks().length} video, ${stream.getAudioTracks().length} audio tracks`);
      this.events.onLocalStream?.(stream);
    }
  }

  /**
   * Initializes RTCPeerConnection immediately (even before camera/mic stream resolves)
   * using pre-configured sendrecv transceivers bound to a persistent outbound MediaStream.
   */
  public initPeerConnection(
    customIceServers?: RTCIceServer[],
    existingStream?: MediaStream | null,
    options?: { enableVideo?: boolean; isAnswerer?: boolean; requireVideoTrack?: boolean }
  ): RTCPeerConnection {
    if (this.peerConnection) {
      this.cleanupPeerConnection();
    }

    this.isAnswerer = Boolean(options?.isAnswerer);
    this.enableVideoRequested =
      options?.enableVideo !== undefined
        ? Boolean(options.enableVideo)
        : existingStream
        ? existingStream.getVideoTracks().length > 0
        : true;
    this.audioOnlyFallback = false;
    this.requireVideoTrackOnInitialSdp = Boolean(options?.requireVideoTrack);
    this.hasCreatedInitialOffer = false;
    this.lastCreatedInitialOffer = null;
    this.lastAnsweredOfferSdp = null;
    this.lastCreatedAnswer = null;
    this.remoteIceGeneration = 0;
    this.lastRemoteIceUfrag = null;
    this.remoteSessionIceUfrag = "";
    this.remoteMediaIceUfrags.clear();
    this.remoteMlineIceUfrags.clear();
    this.retiredRemoteIceUfrags.clear();
    this.candidateRetryMeta = new WeakMap<RTCIceCandidateInit, { retries: number }>();
    this.lastStatsSample = null;
    this.remoteVideoMutedSinceMs = null;

    if (existingStream) {
      this.localStream = existingStream;
    }

    // 1. Sanitize all incoming ICE servers so RTCPeerConnection constructor never throws "not a valid stun or turn URL"
    const rawServers = customIceServers && customIceServers.length > 0
      ? customIceServers
      : (WebRTCService.cachedIceServers || DEFAULT_ICE_SERVERS);

    if ((!customIceServers || customIceServers.length === 0) && WebRTCService.iceRefreshInFlight) {
      console.warn("[WEBRTC] initPeerConnection invoked while ICE server refresh is still pending; callers should await fetchIceServers() first.");
    }

    const iceServers = sanitizeIceServers(rawServers);
    this.configuredTurnPresent = WebRTCService.hasTurnServer(iceServers);
    if (!this.configuredTurnPresent) {
      console.warn("[WEBRTC] Warning: RTCPeerConnection initialized without validated TURN servers (STUN-only fallback); mobile-data/symmetric-NAT calls may stall.");
    }

    const config: RTCConfiguration = {
      iceServers,
      iceCandidatePoolSize: 4, // Pre-gather STUN+TURN candidate pool immediately
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
    };

    console.log(
      `[WEBRTC] Creating RTCPeerConnection (isAnswerer=${this.isAnswerer}, turnConfigured=${this.configuredTurnPresent}) with ${iceServers.length} ICE servers:`,
      iceServers.map((s) => (Array.isArray(s.urls) ? s.urls.join(", ") : s.urls)).join(" | ")
    );

    let pc: RTCPeerConnection;
    try {
      pc = new RTCPeerConnection(config);
    } catch (pcErr) {
      this.configuredTurnPresent = false;
      console.warn("[WEBRTC] Failed to construct RTCPeerConnection with configured servers, falling back to guaranteed DEFAULT_ICE_SERVERS:", pcErr);
      pc = new RTCPeerConnection({
        iceServers: DEFAULT_ICE_SERVERS,
        iceCandidatePoolSize: 4,
        bundlePolicy: "max-bundle",
        rtcpMuxPolicy: "require",
      });
    }

    this.peerConnection = pc;
    this.isCleanedUp = false;
    this.isRenegotiating = false;
    this.pendingRenegotiation = false;
    this.negotiatedSentKinds.clear();
    this.remoteStream = new MediaStream();
    this.outboundStream = existingStream || new MediaStream();
    this.pendingCandidates = [];
    this.seenCandidates.clear();
    this.gatheredCandidateTypes.clear();
    console.log("[WEBRTC_PC_CREATED]");
    console.log("[WEBRTC] PEER_CONNECTION_CREATED");

    const emitFreshRemoteStream = () => {
      if (!this.remoteStream) return;
      const liveTracks = this.remoteStream.getTracks().filter((t) => t.readyState !== "ended");
      const freshSnapshot = new MediaStream(liveTracks);
      this.remoteStream = freshSnapshot;
      this.events.onRemoteStream?.(freshSnapshot);
    };

    // Handle remote tracks with robust multi-track combination, deduplication, and fresh MediaStream snapshots
    pc.ontrack = (event) => {
      const track = event.track;
      console.log("[WEBRTC_REMOTE_TRACK]");
      console.log(`[LS_DEBUG] ontrack received: kind=${track.kind}, id=${track.id}, readyState=${track.readyState}, muted=${track.muted}`);

      // Note: Do NOT force jitterBufferTarget=0 / playoutDelayHint=0 on video tracks —
      // zero-jitter video starves multi-packet I-frame assembly on mobile networks and causes solid black video.
      if (event.receiver && track.kind === "audio") {
        try {
          if ("playoutDelayHint" in event.receiver) {
            (event.receiver as any).playoutDelayHint = 0.02;
          }
        } catch (_) {}
      }

      if (!this.remoteStream) {
        this.remoteStream = new MediaStream();
      }

      // If an existing track of the same kind is present with a different ID, remove it
      this.remoteStream.getTracks().forEach((existingTrack) => {
        if (existingTrack.kind === track.kind && existingTrack.id !== track.id) {
          console.log(`[LS_DEBUG] Replacing existing remote ${track.kind} track (${existingTrack.id}) with new track (${track.id})`);
          try {
            this.remoteStream?.removeTrack(existingTrack);
          } catch (_) {}
        }
      });

      // Add track to combined remoteStream if not already in it
      if (!this.remoteStream.getTracks().some((t) => t.id === track.id)) {
        this.remoteStream.addTrack(track);
        console.log(`[LS_DEBUG] Added remote ${track.kind} track to combined stream. Total tracks now: video=${this.remoteStream.getVideoTracks().length}, audio=${this.remoteStream.getAudioTracks().length}`);
      }

      // Also merge any tracks present in event.streams[0] into this.remoteStream
      if (event.streams && event.streams[0]) {
        event.streams[0].getTracks().forEach((stTrack) => {
          if (!this.remoteStream?.getTracks().some((t) => t.id === stTrack.id)) {
            this.remoteStream?.addTrack(stTrack);
            console.log(`[LS_DEBUG] Merged stream[0] track ${stTrack.kind} (${stTrack.id}) into remoteStream`);
          }
        });
      }

      // Emit a fresh MediaStream snapshot so <video>.srcObject !== stream always triggers rebind when video arrives after audio
      emitFreshRemoteStream();

      if (!this.attachedRemoteTracks.has(track)) {
        this.attachedRemoteTracks.add(track);
        const handleUnmute = () => {
          if (track.kind === "video") {
            this.remoteVideoMutedSinceMs = null;
          }
          console.log(`[LS_DEBUG] Remote track ${track.kind} (${track.id}) unmuted, emitting refreshed remote stream`);
          emitFreshRemoteStream();
        };

        const handleMute = () => {
          if (track.kind === "video" && this.remoteVideoMutedSinceMs === null) {
            this.remoteVideoMutedSinceMs = Date.now();
          }
          console.log(`[LS_DEBUG] Remote track ${track.kind} (${track.id}) muted`);
        };

        const handleEnded = () => {
          if (track.kind === "video") {
            this.remoteVideoMutedSinceMs = null;
          }
          console.log(`[LS_DEBUG] Remote track ${track.kind} (${track.id}) ended`);
          emitFreshRemoteStream();
        };

        track.addEventListener("unmute", handleUnmute);
        track.addEventListener("mute", handleMute);
        track.addEventListener("ended", handleEnded);
        this.remoteTrackCleanupFns.push(() => {
          try {
            track.removeEventListener("unmute", handleUnmute);
            track.removeEventListener("mute", handleMute);
            track.removeEventListener("ended", handleEnded);
          } catch (_) {}
        });
      }
    };

    // Handle local ICE candidates & track non-sensitive candidate types (host/srflx/prflx/relay)
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        const typMatch = /\styp\s+([a-z0-9_]+)/i.exec(event.candidate.candidate || "");
        const candType = typMatch ? typMatch[1].toLowerCase() : "unknown";
        this.gatheredCandidateTypes.add(candType);
        console.log(`[SIGNALING] ICE_CANDIDATE_GENERATED (type=${candType})`);
        this.events.onIceCandidate?.(event.candidate);
      } else {
        console.log(
          `[SIGNALING] ICE_GATHERING_COMPLETE (gatheredTypes=${
            Array.from(this.gatheredCandidateTypes).join(",") || "none"
          })`
        );
      }
    };

    // ICE Gathering State logging
    pc.onicegatheringstatechange = () => {
      console.log(`[WEBRTC] ICE_GATHERING_STATE: ${pc.iceGatheringState}`);
      if (pc.iceGatheringState === "complete") {
        const relayGathered = this.hasRelayCandidate();
        const gatheredList = this.getGatheredCandidateTypes().join(",") || "none";
        console.log(
          `[WEBRTC] ICE_GATHERING_SUMMARY: turnConfigured=${this.configuredTurnPresent}, relayCandidateGathered=${relayGathered}, gatheredTypes=${gatheredList}`
        );
        if (this.configuredTurnPresent && !relayGathered) {
          console.warn(
            "[WEBRTC] TURN credentials were configured, but zero relay ICE candidates were gathered (relay endpoint may be unreachable on current network)."
          );
        }
      }
      this.events.onIceGatheringStateChange?.(pc.iceGatheringState);
    };

    // Connection state logging & events
    pc.onconnectionstatechange = () => {
      console.log(`[WEBRTC_CONNECTION_STATE] ${pc.connectionState}`);
      console.log(`[WEBRTC] CONNECTION_STATE: ${pc.connectionState} (iceConnectionState: ${pc.iceConnectionState}, iceGatheringState: ${pc.iceGatheringState})`);
      if (pc.connectionState === "connected") {
        if (this.iceRestartDebounceTimer) {
          clearTimeout(this.iceRestartDebounceTimer);
          this.iceRestartDebounceTimer = null;
        }
        console.log("[CALL_TRACE] Step 7: WebRTC connection established successfully!");
        console.log("[LIVE SWAP] PEER_CONNECTED");
      } else if (pc.connectionState === "failed") {
        console.error("[MEDIA_DEBUG] Room connection failure - PeerConnection connectionState failed");
        console.error("[WEBRTC] CALL_FAILED - PeerConnection connectionState failed");
      }
      this.events.onConnectionStateChange?.(pc.connectionState);
    };

    pc.oniceconnectionstatechange = () => {
      console.log(`[WEBRTC_ICE_STATE] ${pc.iceConnectionState}`);
      console.log(`[WEBRTC] ICE_CONNECTION_STATE: ${pc.iceConnectionState} (connectionState: ${pc.connectionState}, iceGatheringState: ${pc.iceGatheringState})`);
      if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") {
        if (this.iceRestartDebounceTimer) {
          clearTimeout(this.iceRestartDebounceTimer);
          this.iceRestartDebounceTimer = null;
        }
        console.log("[CALL_TRACE] Step 7: WebRTC ICE connected successfully!");
        console.log("[LIVE SWAP] ICE_CONNECTED");
        // Only emit legacy connected fallback when PeerConnection.connectionState is genuinely unavailable;
        // when pc.connectionState exists, await actual DTLS/connectionState === "connected" + media flow verification.
        if (!pc.connectionState && pc.connectionState !== "connecting") {
          this.events.onConnectionStateChange?.("connected");
        }
      } else if (pc.iceConnectionState === "failed") {
        if (this.iceRestartDebounceTimer) {
          clearTimeout(this.iceRestartDebounceTimer);
          this.iceRestartDebounceTimer = null;
        }
        console.warn("[WEBRTC] ICE state is failed. Requesting immediate reconnect/restart...");
        this.events.onIceRestartNeeded?.();
      } else if (pc.iceConnectionState === "disconnected") {
        // Transient disconnects frequently self-recover within <1.5s; debounce to avoid spurious renegotiations
        if (!this.iceRestartDebounceTimer) {
          this.iceRestartDebounceTimer = setTimeout(() => {
            this.iceRestartDebounceTimer = null;
            if (
              this.peerConnection === pc &&
              (pc.iceConnectionState === "disconnected" || pc.iceConnectionState === "failed")
            ) {
              console.warn(`[WEBRTC] ICE remained ${pc.iceConnectionState} after 1.5s. Requesting reconnect/restart...`);
              this.events.onIceRestartNeeded?.();
            }
          }, 1500);
        }
      }
      this.events.onIceConnectionStateChange?.(pc.iceConnectionState);
    };

    pc.onsignalingstatechange = () => {
      if (this.peerConnection !== pc || this.isCleanedUp) return;
      if (pc.signalingState === "stable" && this.pendingRenegotiation && !this.isRenegotiating) {
        this.pendingRenegotiation = false;
        console.log("[WebRTC] Signaling reached stable with pending late-media renegotiation; triggering now...");
        this.events.onRenegotiationNeeded?.();
      }
    };

    // Add local tracks if stream is already acquired AND we are not an Answerer waiting on setRemoteDescription
    if (this.localStream && !this.isAnswerer) {
      console.log("[CALL_TRACE] Step 5: Initializing peer connection with local tracks...");
      this.localStream.getTracks().forEach((track) => {
        try {
          const senders = pc.getSenders();
          const existingSender = senders.find((s) => s.track && s.track.kind === track.kind);
          if (existingSender) {
            existingSender.replaceTrack(track);
            console.log(`[CALL_TRACE] Step 6: Local track replaced in PeerConnection: kind=${track.kind}`);
          } else {
            pc.addTrack(track, this.localStream!);
            console.log(`[CALL_TRACE] Step 6: Local track published to PeerConnection: kind=${track.kind}`);
          }
        } catch (e) {
          console.warn("[WebRTC] Error adding local track to peer connection:", e);
        }
      });
    }

    // Pre-create sendrecv transceivers ONLY on the Offerer.
    // The Answerer MUST let setRemoteDescription(offer) create/match exact mid-bound transceivers
    // so local tracks never bind to orphan mid=null transceivers (prevents 1-way black video).
    if (!this.isAnswerer) {
      const enableVideo =
        options?.enableVideo !== undefined
          ? options.enableVideo
          : this.localStream
          ? this.localStream.getVideoTracks().length > 0
          : true;
      const kinds: ("audio" | "video")[] = enableVideo ? ["audio", "video"] : ["audio"];
      kinds.forEach((kind) => {
        const transceiver = pc.getTransceivers().find((t) => t.currentDirection !== "stopped" && t.direction !== "stopped" && t.receiver.track.kind === kind);
        if (transceiver) {
          if (transceiver.direction !== "sendrecv") {
            transceiver.direction = "sendrecv";
          }
        } else {
          try {
            if (this.outboundStream) {
              pc.addTransceiver(kind, { direction: "sendrecv", streams: [this.outboundStream] });
            } else {
              pc.addTransceiver(kind, { direction: "sendrecv" });
            }
            console.log(`[WebRTC] Initialized ${kind} transceiver with sendrecv direction`);
          } catch (e) {
            try {
              pc.addTransceiver(kind, { direction: "sendrecv" });
            } catch (fallbackErr) {
              console.warn(`[WebRTC] Could not add transceiver for ${kind}:`, fallbackErr);
            }
          }
        }
      });
    }

    return pc;
  }

  private findTransceiverByKind(kind: "audio" | "video"): RTCRtpTransceiver | null {
    if (!this.peerConnection || !this.peerConnection.getTransceivers) return null;
    const transceivers = this.peerConnection.getTransceivers().filter((t) => t.currentDirection !== "stopped" && t.direction !== "stopped");
    // Prioritize already-negotiated transceivers with a valid mid
    return (
      transceivers.find(
        (t) =>
          t.mid !== null &&
          (t.receiver?.track?.kind === kind || t.sender?.track?.kind === kind)
      ) ||
      transceivers.find(
        (t) => t.receiver?.track?.kind === kind || t.sender?.track?.kind === kind
      ) ||
      null
    );
  }

  private async bindLocalStreamToPeerConnection(stream: MediaStream): Promise<void> {
    const pc = this.peerConnection;
    if (!pc || pc.signalingState === "closed") return;

    const tracks = stream.getTracks().filter((t) => t.readyState !== "ended");
    for (const track of tracks) {
      try {
        const kind = track.kind === "video" ? "video" : "audio";
        const matchingTransceiver = this.findTransceiverByKind(kind);
        const senders = pc.getSenders ? pc.getSenders() : [];
        const matchingSender =
          matchingTransceiver?.sender ||
          senders.find((s) => s.track?.kind === kind) ||
          null;

        if (matchingTransceiver && matchingTransceiver.direction !== "sendrecv") {
          matchingTransceiver.direction = "sendrecv";
        }

        if (matchingSender) {
          const targetStream = this.outboundStream || stream;
          if (targetStream && !targetStream.getTracks().some((t) => t.id === track.id)) {
            try {
              targetStream.addTrack(track);
            } catch (_) {}
          }
          if (matchingSender.track?.id !== track.id) {
            try {
              await matchingSender.replaceTrack(track);
              console.log(`[WebRTC] Bound local ${track.kind} track via replaceTrack (mid=${matchingTransceiver?.mid ?? "none"})`);
            } catch (repErr) {
              console.warn(`[WebRTC] replaceTrack failed for ${track.kind}, attempting addTrack fallback:`, repErr);
              pc.addTrack(track, targetStream);
            }
          }
          if (typeof (matchingSender as any).setStreams === "function" && targetStream) {
            try {
              (matchingSender as any).setStreams(targetStream);
            } catch (_) {}
          }
          try {
            const hasNegotiated = Boolean(pc.currentLocalDescription || pc.currentRemoteDescription);
            const params = matchingSender.getParameters();
            if (hasNegotiated && params.encodings && params.encodings.length > 0) {
              params.encodings.forEach((enc) => {
                enc.active = true;
                if (kind === "video") {
                  enc.maxBitrate = 1500000;
                  enc.maxFramerate = 30;
                }
              });
              if (kind === "video") {
                // @ts-ignore
                if ("degradationPreference" in params) {
                  // @ts-ignore
                  params.degradationPreference = "maintain-framerate";
                }
              }
              await matchingSender.setParameters(params);
            }
          } catch (_) {}
        } else {
          pc.addTrack(track, stream);
          console.log(`[WebRTC] Added local ${track.kind} track directly to PeerConnection`);
        }
      } catch (err) {
        console.warn(`[WebRTC] Error binding local ${track.kind} track:`, err);
      }
    }
  }

  public hasAttachedLocalTrack(kind: "audio" | "video"): boolean {
    const pc = this.peerConnection;
    if (!pc || pc.signalingState === "closed") return false;
    try {
      return pc.getSenders().some(
        (sender) => Boolean(sender.track && sender.track.kind === kind && sender.track.readyState !== "ended")
      );
    } catch (_) {
      return false;
    }
  }

  public hasLiveLocalVideoTrack(): boolean {
    return this.hasAttachedLocalTrack("video");
  }

  public markAudioOnlyFallback(): void {
    this.audioOnlyFallback = true;
    this.enableVideoRequested = false;
    this.requireVideoTrackOnInitialSdp = false;
    const pc = this.peerConnection;
    if (!pc || pc.signalingState === "closed" || this.isCleanedUp) return;
    try {
      const videoTr = this.findTransceiverByKind("video");
      const hasBoundVideo = Boolean(
        videoTr?.sender?.track && videoTr.sender.track.readyState !== "ended"
      );
      if (videoTr && !hasBoundVideo && !this.isScreenSharing() && videoTr.direction === "sendrecv") {
        videoTr.direction = "recvonly";
      }
    } catch (_) {}
  }

  private applyTransceiverDirectionsForBoundMedia(pc: RTCPeerConnection): void {
    const hasLiveLocalVideo =
      this.hasAttachedLocalTrack("video") ||
      Boolean(this.localStream?.getVideoTracks().some((t) => t.readyState !== "ended")) ||
      this.isScreenSharing();
    const hasLiveLocalAudio =
      this.hasAttachedLocalTrack("audio") ||
      Boolean(this.localStream?.getAudioTracks().some((t) => t.readyState !== "ended"));

    pc.getTransceivers().forEach((t) => {
      if (t.currentDirection === "stopped" || t.direction === "stopped") return;
      const kind = t.receiver?.track?.kind || t.sender?.track?.kind;
      if (kind === "video") {
        if (this.audioOnlyFallback && !hasLiveLocalVideo) {
          if (t.direction === "sendrecv" || t.direction === "sendonly") {
            t.direction = "recvonly";
          }
          return;
        }
        if (hasLiveLocalVideo && t.direction !== "sendrecv") {
          t.direction = "sendrecv";
        }
      } else if (kind === "audio") {
        if ((hasLiveLocalAudio || !this.localStream) && t.direction !== "sendrecv") {
          t.direction = "sendrecv";
        }
      } else if (t.direction !== "sendrecv") {
        t.direction = "sendrecv";
      }
    });
  }

  private recordNegotiatedSentKinds(): void {
    const pc = this.peerConnection;
    if (!pc || pc.signalingState === "closed") return;
    try {
      pc.getSenders().forEach((sender) => {
        const track = sender?.track;
        if (track && track.readyState !== "ended" && (track.kind === "audio" || track.kind === "video")) {
          this.negotiatedSentKinds.add(track.kind);
        }
      });
    } catch (_) {}
  }

  /**
   * Attaches a local MediaStream onto existing RTCPeerConnection transceivers/senders
   * via replaceTrack() serialized behind any in-flight SDP negotiation.
   * Returns a Promise that resolves once track binding has completed.
   * Triggers renegotiation if local media arrived after initial SDP completed without a live track of that kind.
   */
  public attachLocalStream(
    stream: MediaStream,
    options?: { audioOnlyFallback?: boolean }
  ): Promise<void> {
    if (this.isCleanedUp) {
      stream.getTracks().forEach((t) => {
        try { t.stop(); } catch (_) {}
      });
      return Promise.resolve();
    }

    const hasLiveVideoInStream = stream.getVideoTracks().some((t) => t.readyState !== "ended");
    if (options?.audioOnlyFallback || (!hasLiveVideoInStream && stream.getAudioTracks().some((t) => t.readyState !== "ended") && this.audioOnlyFallback)) {
      this.markAudioOnlyFallback();
    } else if (hasLiveVideoInStream) {
      this.audioOnlyFallback = false;
      this.enableVideoRequested = true;
    }

    this.localStream = stream;
    this.isCleanedUp = false;
    console.log(
      `[WEBRTC] ATTACH_LOCAL_STREAM: ${stream.getVideoTracks().length} video, ${stream.getAudioTracks().length} audio tracks`
    );
    this.events.onLocalStream?.(stream);

    return this.runSdpSerialized(async () => {
      const pc = this.peerConnection;
      if (!pc || pc.signalingState === "closed" || this.isCleanedUp) return;

      // If Answerer has not yet processed remote Offer, defer track attachment to createAnswer()
      // right after setRemoteDescription(offer) so tracks bind to the exact mid-matched transceivers.
      if (this.isAnswerer && !pc.remoteDescription) {
        console.log("[WebRTC] Deferring Answerer track bind until setRemoteDescription(offer)");
        return;
      }

      await this.bindLocalStreamToPeerConnection(stream);

      const hasInitialSdp = Boolean(pc.localDescription && pc.localDescription.sdp);
      if (hasInitialSdp) {
        const liveKinds = new Set<"audio" | "video">(
          stream
            .getTracks()
            .filter((t) => t.readyState !== "ended" && (t.kind === "audio" || t.kind === "video"))
            .map((t) => t.kind as "audio" | "video")
        );
        let needsRenegotiation = false;
        liveKinds.forEach((kind) => {
          if (!this.negotiatedSentKinds.has(kind)) {
            needsRenegotiation = true;
            return;
          }
          const tr = this.findTransceiverByKind(kind);
          if (tr && (tr.currentDirection === "recvonly" || tr.currentDirection === "inactive")) {
            needsRenegotiation = true;
          }
        });
        if (needsRenegotiation) {
          this.applyTransceiverDirectionsForBoundMedia(pc);
          if (pc.signalingState !== "stable") {
            console.log(`[WebRTC] Late local media resolved while signalingState=${pc.signalingState}; queuing renegotiation until stable`);
            this.pendingRenegotiation = true;
          } else {
            this.pendingRenegotiation = false;
            console.log("[WebRTC] Late local media resolved after initial SDP without live tracks; triggering renegotiation...");
            this.events.onRenegotiationNeeded?.();
          }
        }
      }
    });
  }

  /**
   * Caller: Create WebRTC Offer
   */
  public async createOffer(options?: { requireVideoTrack?: boolean }): Promise<{ type: "offer"; sdp: string }> {
    return this.runSdpSerialized(async () => {
      const pc = this.peerConnection;
      if (!pc || pc.signalingState === "closed" || this.isCleanedUp) {
        throw new Error("PeerConnection not initialized. Call initPeerConnection first.");
      }

      if (this.hasCreatedInitialOffer && this.lastCreatedInitialOffer && pc.signalingState === "have-local-offer") {
        console.log("[WebRTC] Duplicate initial createOffer ignored; returning existing local offer");
        return this.lastCreatedInitialOffer;
      }

      if (this.localStream) {
        await this.bindLocalStreamToPeerConnection(this.localStream);
      }

      const mustRequireVideo = options?.requireVideoTrack ?? (this.requireVideoTrackOnInitialSdp && !this.audioOnlyFallback);
      const hasBoundVideo = this.hasAttachedLocalTrack("video");
      if (mustRequireVideo && !hasBoundVideo) {
        throw new Error("Cannot create initial video SDP offer without an attached live local video track.");
      }
      if (this.enableVideoRequested && !this.audioOnlyFallback && !hasBoundVideo) {
        console.warn("[WebRTC] createOffer proceeding without an attached local video track (audioOnlyFallback=false)");
      }

      // Configure transceiver directions cleanly (preserving recvonly when in audio-only fallback)
      this.applyTransceiverDirectionsForBoundMedia(pc);

      const hasVideoTransceiver = pc
        .getTransceivers()
        .some((t) => t.receiver?.track?.kind === "video" || t.sender?.track?.kind === "video");
      const hasVideo =
        hasVideoTransceiver ||
        this.enableVideoRequested ||
        hasBoundVideo ||
        Boolean(this.localStream && this.localStream.getVideoTracks().length > 0);
      this.recordNegotiatedSentKinds();
      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: hasVideo,
      });

      await pc.setLocalDescription(offer);
      console.log("[LS_DEBUG] OFFER_CREATED - Local description set for caller");

      const result: { type: "offer"; sdp: string } = {
        type: "offer",
        sdp: offer.sdp || "",
      };
      this.hasCreatedInitialOffer = true;
      this.lastCreatedInitialOffer = result;
      return result;
    });
  }

  /**
   * Creates an in-call SDP renegotiation offer (without restarting ICE or clearing candidates)
   * when local media tracks resolve after initial offer/answer exchange.
   */
  public async createRenegotiationOffer(): Promise<{ type: "offer"; sdp: string } | null> {
    if (!this.peerConnection || this.isRenegotiating || this.isCleanedUp) return null;
    this.isRenegotiating = true;

    try {
      return await this.runSdpSerialized(async () => {
        const pc = this.peerConnection;
        if (!pc || pc.signalingState === "closed" || this.isCleanedUp) return null;
        if (pc.signalingState !== "stable") {
          this.pendingRenegotiation = true;
          return null;
        }
        this.pendingRenegotiation = false;

        if (this.localStream) {
          await this.bindLocalStreamToPeerConnection(this.localStream);
        }

        pc.getTransceivers().forEach((t) => {
          if (t.currentDirection !== "stopped" && t.direction !== "stopped" && t.direction !== "sendrecv") {
            t.direction = "sendrecv";
          }
        });

        const hasVideo =
          this.enableVideoRequested ||
          Boolean(this.localStream && this.localStream.getVideoTracks().length > 0) ||
          pc.getTransceivers().some((t) => t.receiver?.track?.kind === "video" || t.sender?.track?.kind === "video");

        this.recordNegotiatedSentKinds();
        const offer = await pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: hasVideo,
        });

        await pc.setLocalDescription(offer);
        console.log("[WebRTC] RENEGOTIATION_OFFER_CREATED");
        return {
          type: "offer",
          sdp: offer.sdp || "",
        };
      });
    } catch (err) {
      console.warn("[WebRTC] createRenegotiationOffer error:", err);
      return null;
    } finally {
      this.isRenegotiating = false;
    }
  }

  /**
   * Caller or Callee triggers an ICE restart to re-negotiate media and NAT paths
   * following a network switch (Wi-Fi <-> Cellular) or ICE failure.
   */
  public async restartIce(): Promise<{ type: "offer"; sdp: string } | null> {
    if (!this.peerConnection || this.isCleanedUp || this.isRestartingIce) return null;
    this.isRestartingIce = true;

    try {
      return await this.runSdpSerialized(async () => {
        if (!this.peerConnection || this.isCleanedUp || this.peerConnection.signalingState === "closed") {
          return null;
        }
        if (this.peerConnection.signalingState === "have-remote-offer") {
          console.log("[WebRTC] Deferring ICE restart while signalingState=have-remote-offer");
          return null;
        }
        console.log("[LS_DEBUG] ICE_RESTART_REQUESTED");
        this.seenCandidates.clear();
        if ("restartIce" in this.peerConnection) {
          (this.peerConnection as any).restartIce();
        }

        this.recordNegotiatedSentKinds();
        const offer = await this.peerConnection.createOffer({
          iceRestart: true,
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
        });

        await this.peerConnection.setLocalDescription(offer);
        console.log("[LS_DEBUG] ICE_RESTART_OFFER_GENERATED");
        return {
          type: "offer",
          sdp: offer.sdp || "",
        };
      });
    } catch (err) {
      console.warn("[WebRTC] restartIce error:", err);
      return null;
    } finally {
      this.isRestartingIce = false;
    }
  }

  /**
   * Callee: Set remote Offer and Create WebRTC Answer (serialized cleanly so local track binds never race createAnswer)
   */
  public async createAnswer(
    offerSdp: string,
    options?: { requireVideoTrack?: boolean }
  ): Promise<{ type: "answer"; sdp: string }> {
    return this.runSdpSerialized(async () => {
      const pc = this.peerConnection;
      if (!pc || pc.signalingState === "closed" || this.isCleanedUp) {
        throw new Error("PeerConnection not initialized. Call initPeerConnection first.");
      }

      if (this.lastAnsweredOfferSdp === offerSdp && this.lastCreatedAnswer) {
        console.log("[WebRTC] Duplicate createAnswer for identical offer SDP ignored; returning existing answer");
        return this.lastCreatedAnswer;
      }

      const isNewOfferVsPrior = Boolean(this.lastAnsweredOfferSdp && this.lastAnsweredOfferSdp !== offerSdp);

      const mustRequireVideo = options?.requireVideoTrack ?? (this.requireVideoTrackOnInitialSdp && !this.audioOnlyFallback);
      if (mustRequireVideo) {
        const hasLiveStreamVideo =
          this.hasAttachedLocalTrack("video") ||
          Boolean(this.localStream?.getVideoTracks().some((t) => t.readyState !== "ended"));
        if (!hasLiveStreamVideo) {
          throw new Error("Cannot create initial video SDP answer without an active local video track ready to bind.");
        }
      }

      const remoteDesc = new RTCSessionDescription({
        type: "offer",
        sdp: offerSdp,
      });

      await pc.setRemoteDescription(remoteDesc);
      this.commitRemoteSdpUfrags(offerSdp, isNewOfferVsPrior);
      console.log("[WEBRTC_REMOTE_DESCRIPTION_SET]");
      console.log("[WEBRTC] REMOTE_DESCRIPTION_SET (Offer) on Callee");

      // Bind local tracks synchronously onto matched mid transceivers before generating SDP Answer
      if (this.localStream) {
        await this.bindLocalStreamToPeerConnection(this.localStream);
      }

      const hasBoundVideo = this.hasAttachedLocalTrack("video");
      if (mustRequireVideo && !hasBoundVideo) {
        throw new Error("Local video track was not attached to RTCPeerConnection before creating SDP answer.");
      }
      if (this.enableVideoRequested && !this.audioOnlyFallback && !hasBoundVideo) {
        console.warn("[WebRTC] createAnswer proceeding without an attached local video track (audioOnlyFallback=false)");
      }

      // Configure transceivers to sendrecv for bound media (preserving recvonly for video in audio-only fallback)
      this.applyTransceiverDirectionsForBoundMedia(pc);

      this.recordNegotiatedSentKinds();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      console.log("[WEBRTC_ANSWER_CREATED]");
      console.log("[WEBRTC] ANSWER_CREATED - Local description set on Callee");

      // Flush queued candidates after both remote Offer and local Answer are set
      await this.flushPendingCandidates();

      const result: { type: "answer"; sdp: string } = {
        type: "answer",
        sdp: answer.sdp || "",
      };
      this.lastAnsweredOfferSdp = offerSdp;
      this.lastCreatedAnswer = result;
      return result;
    });
  }

  /**
   * Caller: Set remote Answer received from Callee
   */
  public async setRemoteAnswer(answerSdp: string): Promise<void> {
    return this.runSdpSerialized(async () => {
      if (!this.peerConnection || this.peerConnection.signalingState === "closed") {
        throw new Error("PeerConnection not initialized.");
      }

      if (this.peerConnection.signalingState === "stable") {
        console.log("[WebRTC] Remote description already set (state is stable), skipping duplicate");
        return;
      }

      const remoteDesc = new RTCSessionDescription({
        type: "answer",
        sdp: answerSdp,
      });

      await this.peerConnection.setRemoteDescription(remoteDesc);
      this.commitRemoteSdpUfrags(answerSdp, false);
      console.log("[WEBRTC] REMOTE_DESCRIPTION_SET (Answer) on Caller");

      // Process queued candidates immediately
      await this.flushPendingCandidates();

      const postAnswerState = this.peerConnection?.signalingState as RTCSignalingState | undefined;
      if (this.pendingRenegotiation && postAnswerState === "stable" && !this.isCleanedUp) {
        this.pendingRenegotiation = false;
        queueMicrotask(() => {
          if (!this.isCleanedUp && this.peerConnection?.signalingState === "stable") {
            this.events.onRenegotiationNeeded?.();
          }
        });
      }
    });
  }

  private commitRemoteSdpUfrags(sdp: string, isNewOfferVsPrior: boolean): void {
    const parsed = parseSdpIceUfrags(sdp);
    const oldUfrags = new Set<string>();
    if (this.lastRemoteIceUfrag) oldUfrags.add(this.lastRemoteIceUfrag);
    if (this.remoteSessionIceUfrag) oldUfrags.add(this.remoteSessionIceUfrag);
    this.remoteMediaIceUfrags.forEach((u) => {
      if (u) oldUfrags.add(u);
    });
    this.remoteMlineIceUfrags.forEach((u) => {
      if (u) oldUfrags.add(u);
    });

    const newUfrags = new Set<string>();
    if (parsed.primaryUfrag) newUfrags.add(parsed.primaryUfrag);
    if (parsed.sessionUfrag) newUfrags.add(parsed.sessionUfrag);
    parsed.mediaUfrags.forEach((u) => {
      if (u) newUfrags.add(u);
    });
    parsed.byMlineIndex.forEach((u) => {
      if (u) newUfrags.add(u);
    });

    let ufragChanged = false;
    oldUfrags.forEach((oldU) => {
      if (!newUfrags.has(oldU)) {
        ufragChanged = true;
        this.retiredRemoteIceUfrags.add(oldU);
      }
    });
    newUfrags.forEach((nu) => {
      this.retiredRemoteIceUfrags.delete(nu);
    });

    if (isNewOfferVsPrior || (oldUfrags.size > 0 && ufragChanged)) {
      this.remoteIceGeneration += 1;
      console.log(
        `[WebRTC] Committed remote ICE generation #${this.remoteIceGeneration} (preserving ${this.pendingCandidates.length} pending candidates)`
      );
    }

    this.remoteSessionIceUfrag = parsed.sessionUfrag;
    this.remoteMediaIceUfrags = parsed.mediaUfrags;
    this.remoteMlineIceUfrags = parsed.byMlineIndex;
    if (parsed.primaryUfrag) {
      this.lastRemoteIceUfrag = parsed.primaryUfrag;
    }
  }

  private getExpectedRemoteUfrag(sdpMid?: string | null, sdpMLineIndex?: number | null): string {
    if (sdpMid !== undefined && sdpMid !== null) {
      const midKey = String(sdpMid);
      const midUfrag = this.remoteMediaIceUfrags.get(midKey);
      if (midUfrag) return midUfrag;
    }
    if (typeof sdpMLineIndex === "number") {
      const mlineUfrag = this.remoteMlineIceUfrags.get(sdpMLineIndex);
      if (mlineUfrag) return mlineUfrag;
    }
    return this.remoteSessionIceUfrag || this.lastRemoteIceUfrag || "";
  }

  private extractCandidateUfrag(candidateInit: RTCIceCandidateInit): string {
    const raw = (candidateInit.candidate || "").trim();
    const match = /\bufrag\s+(\S+)/i.exec(raw);
    return (candidateInit.usernameFragment || match?.[1] || "").trim();
  }

  private isRecoverableIceCandidateError(err: any): boolean {
    if (!this.peerConnection || this.peerConnection.signalingState === "closed" || this.isCleanedUp) {
      return false;
    }
    const name = String(err?.name || "");
    if (name === "SyntaxError" || name === "TypeError" || name === "InvalidAccessError") {
      return false;
    }
    return true;
  }

  private enqueuePendingCandidateBounded(cand: RTCIceCandidateInit, retries: number): void {
    const MAX_PENDING_CANDIDATES = 64;
    const exists = this.pendingCandidates.some(
      (p) =>
        p === cand ||
        (p.candidate === cand.candidate &&
          (p.sdpMid ?? null) === (cand.sdpMid ?? null) &&
          (p.sdpMLineIndex ?? null) === (cand.sdpMLineIndex ?? null) &&
          (p.usernameFragment ?? null) === (cand.usernameFragment ?? null))
    );
    if (exists) return;
    if (this.pendingCandidates.length >= MAX_PENDING_CANDIDATES) {
      this.pendingCandidates.shift();
    }
    this.candidateRetryMeta.set(cand, { retries });
    this.pendingCandidates.push(cand);
  }

  private schedulePendingCandidateRetry(): void {
    if (this.pendingCandidateRetryTimer || this.isCleanedUp) return;
    this.pendingCandidateRetryTimer = setTimeout(() => {
      this.pendingCandidateRetryTimer = null;
      if (!this.isCleanedUp && this.peerConnection && this.peerConnection.signalingState !== "closed") {
        void this.flushPendingCandidates();
      }
    }, 150);
  }

  /**
   * Safely formats and cleans an RTCIceCandidateInit payload to ensure standard W3C compatibility
   */
  private sanitizeCandidateInit(candidateInit: RTCIceCandidateInit): RTCIceCandidateInit {
    const clean: RTCIceCandidateInit = {
      candidate: candidateInit.candidate,
    };
    if (candidateInit.sdpMid !== undefined && candidateInit.sdpMid !== null) {
      clean.sdpMid = String(candidateInit.sdpMid);
    }
    if (typeof candidateInit.sdpMLineIndex === "number") {
      clean.sdpMLineIndex = candidateInit.sdpMLineIndex;
    }
    if (candidateInit.usernameFragment) {
      clean.usernameFragment = candidateInit.usernameFragment;
    }
    return clean;
  }

  /**
   * Add ICE candidate from remote peer (with generation-aware queuing & bounded retry)
   */
  public async addIceCandidate(candidateInit: RTCIceCandidateInit): Promise<void> {
    if (this.isCleanedUp || !candidateInit || typeof candidateInit.candidate !== "string") return;
    if (this.peerConnection?.signalingState === "closed") return;

    const candStr = candidateInit.candidate.trim();
    const isEndOfCandidates = candStr === "";
    if (
      isEndOfCandidates &&
      (candidateInit.sdpMid === undefined || candidateInit.sdpMid === null) &&
      typeof candidateInit.sdpMLineIndex !== "number"
    ) {
      return;
    }

    const hasRemote = !!(this.peerConnection?.remoteDescription && this.peerConnection.remoteDescription.sdp);
    const candUfrag = this.extractCandidateUfrag(candidateInit);
    const expectedUfrag = this.getExpectedRemoteUfrag(candidateInit.sdpMid, candidateInit.sdpMLineIndex);

    // Discard known stale-generation candidates (including end-of-candidates) safely
    if (candUfrag && expectedUfrag && candUfrag !== expectedUfrag && this.retiredRemoteIceUfrags.has(candUfrag)) {
      console.log(
        `[WebRTC] Discarding stale-generation ICE ${isEndOfCandidates ? "end-of-candidates" : "candidate"} (ufrag=${candUfrag}, expected=${expectedUfrag})`
      );
      return;
    }

    const keyPrefix = isEndOfCandidates ? "eoc" : candStr;
    const candKey = candUfrag
      ? `${keyPrefix}|${candidateInit.sdpMid ?? ""}|${candidateInit.sdpMLineIndex ?? ""}|ufrag:${candUfrag}`
      : `${keyPrefix}|${candidateInit.sdpMid ?? ""}|${candidateInit.sdpMLineIndex ?? ""}|expected:${expectedUfrag}|gen:${this.remoteIceGeneration}`;
    if (this.seenCandidates.has(candKey)) {
      return;
    }
    this.seenCandidates.add(candKey);

    if (!isEndOfCandidates) {
      console.log("[SIGNALING] ICE_RECEIVED");
    }

    const isFutureUfragBeforeRemoteSdp = Boolean(candUfrag && expectedUfrag && candUfrag !== expectedUfrag);

    if (!this.peerConnection || !hasRemote || isFutureUfragBeforeRemoteSdp) {
      console.log(
        `[WebRTC] Queuing ICE ${isEndOfCandidates ? "end-of-candidates" : "candidate"} until remote description matches (total pending: ${this.pendingCandidates.length + 1})`
      );
      this.enqueuePendingCandidateBounded(candidateInit, 0);
      return;
    }

    try {
      const cleanCandidate = this.sanitizeCandidateInit(candidateInit);
      await this.peerConnection.addIceCandidate(new RTCIceCandidate(cleanCandidate));
      if (!isEndOfCandidates) {
        console.log("[WebRTC] ICE_ADDED - Remote candidate added to PeerConnection");
      }
    } catch (err) {
      if (this.isRecoverableIceCandidateError(err)) {
        const meta = this.candidateRetryMeta.get(candidateInit) || { retries: 0 };
        if (meta.retries < 2) {
          console.warn(
            `[WebRTC] Recoverable ${isEndOfCandidates ? "end-of-candidates" : "addIceCandidate"} failure; preserving for retry:`,
            err
          );
          this.enqueuePendingCandidateBounded(candidateInit, meta.retries + 1);
          this.schedulePendingCandidateRetry();
          return;
        }
      }
      console.warn(
        `[WebRTC] Failed to add remote ICE ${isEndOfCandidates ? "end-of-candidates" : "candidate"}:`,
        err
      );
    }
  }

  /**
   * Returns ICE candidate priority rank (lower = faster connection path):
   * host UDP (0) < srflx/prflx (1) < relay UDP (2) < relay TCP/TLS (3) < host TCP (4)
   */
  private getCandidatePriorityScore(candStr?: string): number {
    if (!candStr) return 99;
    const lower = candStr.toLowerCase();
    if (lower.includes("typ host")) {
      return /\stcp\s/.test(lower) ? 4 : 0;
    }
    if (lower.includes("typ srflx") || lower.includes("typ prflx")) {
      return 1;
    }
    if (lower.includes("typ relay")) {
      return /\stcp\s/.test(lower) ? 3 : 2;
    }
    return 5;
  }

  /**
   * Flush only candidates matching the currently active remote ICE generation,
   * preserving future-generation candidates and discarding stale-generation ones.
   */
  private async flushPendingCandidates(): Promise<void> {
    const pc = this.peerConnection;
    const hasRemote = !!(pc?.remoteDescription && pc.remoteDescription.sdp);
    if (this.isCleanedUp || !pc || pc.signalingState === "closed" || !hasRemote || this.pendingCandidates.length === 0) {
      return;
    }

    const snapshot = this.pendingCandidates.splice(0, this.pendingCandidates.length);
    const applicable: RTCIceCandidateInit[] = [];
    const preservedFuture: RTCIceCandidateInit[] = [];

    for (const cand of snapshot) {
      const candUfrag = this.extractCandidateUfrag(cand);
      const expectedUfrag = this.getExpectedRemoteUfrag(cand.sdpMid, cand.sdpMLineIndex);
      if (candUfrag && expectedUfrag && candUfrag !== expectedUfrag) {
        if (this.retiredRemoteIceUfrags.has(candUfrag)) {
          console.log(
            `[WebRTC] Dropped stale queued ICE candidate (ufrag=${candUfrag}, active=${expectedUfrag})`
          );
        } else {
          preservedFuture.push(cand);
        }
      } else {
        applicable.push(cand);
      }
    }

    for (const fut of preservedFuture) {
      const retries = this.candidateRetryMeta.get(fut)?.retries ?? 0;
      this.enqueuePendingCandidateBounded(fut, retries);
    }

    if (applicable.length === 0) return;

    const sorted = applicable.sort(
      (a, b) => this.getCandidatePriorityScore(a.candidate) - this.getCandidatePriorityScore(b.candidate)
    );

    console.log(
      `[WebRTC] Flushing ${sorted.length} active-generation queued ICE candidates (preservedFuture=${preservedFuture.length})...`
    );

    let needsRetry = false;
    await Promise.allSettled(
      sorted.map(async (cand) => {
        if (this.isCleanedUp || pc.signalingState === "closed") return;
        const candUfrag = this.extractCandidateUfrag(cand);
        const expectedUfrag = this.getExpectedRemoteUfrag(cand.sdpMid, cand.sdpMLineIndex);
        if (candUfrag && expectedUfrag && candUfrag !== expectedUfrag && this.retiredRemoteIceUfrags.has(candUfrag)) {
          return;
        }
        try {
          if (!candUfrag) {
            const rawTrimmed = (cand.candidate || "").trim();
            const prefix = rawTrimmed === "" ? "eoc" : rawTrimmed;
            this.seenCandidates.add(
              `${prefix}|${cand.sdpMid ?? ""}|${cand.sdpMLineIndex ?? ""}|expected:${expectedUfrag}|gen:${this.remoteIceGeneration}`
            );
          }
          const cleanCand = this.sanitizeCandidateInit(cand);
          await pc.addIceCandidate(new RTCIceCandidate(cleanCand));
        } catch (err) {
          const meta = this.candidateRetryMeta.get(cand) || { retries: 0 };
          if (this.isRecoverableIceCandidateError(err) && meta.retries < 2) {
            this.enqueuePendingCandidateBounded(cand, meta.retries + 1);
            needsRetry = true;
            console.warn("[WebRTC] Recoverable queued candidate failure; preserved for bounded retry:", err);
          } else {
            console.warn("[WebRTC] Failed to flush queued candidate:", err);
          }
        }
      })
    );

    if (needsRetry) {
      this.schedulePendingCandidateRetry();
    }
  }

  /**
   * Switch between Front ("user") and Back ("environment") camera on Mobile / Desktop
   * Safely acquires new camera with rollback recovery to prevent losing outgoing video.
   */
  public async switchCamera(targetFacingMode?: "user" | "environment"): Promise<MediaStream | null> {
    const prevFacing = this.currentFacingMode;
    const nextFacing = targetFacingMode || (this.currentFacingMode === "user" ? "environment" : "user");

    console.log(
      `[CAMERA_FLIP] Requesting switch from ${prevFacing === "user" ? "front" : "environment"} to ${
        nextFacing === "user" ? "front" : "environment"
      } camera`
    );

    // 1. Locate the outgoing VIDEO sender / transceiver BEFORE modifying any tracks (prefer active mid-bound)
    let videoSender: RTCRtpSender | null = null;
    if (this.peerConnection) {
      const videoTransceiver = this.findTransceiverByKind("video");
      if (videoTransceiver && videoTransceiver.sender) {
        videoSender = videoTransceiver.sender;
      } else {
        videoSender =
          this.peerConnection.getSenders().find((s) => s.track && s.track.kind === "video") || null;
      }
    }

    // 2. Identify current active video track and preserve references
    const oldVideoTracks = this.localStream ? this.localStream.getVideoTracks() : [];
    const oldTrack = oldVideoTracks[0] || null;
    const wasVideoEnabled = oldTrack ? oldTrack.enabled : true;

    // 3. Enumerate devices to check if multiple cameras exist
    let numVideoDevices = 2;
    try {
      if (navigator.mediaDevices?.enumerateDevices) {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoInputs = devices.filter((d) => d.kind === "videoinput");
        numVideoDevices = videoInputs.length;
        if (numVideoDevices <= 1) {
          console.warn("[CAMERA_FLIP] Only one video input device detected on this hardware.");
        }
      }
    } catch (e) {
      console.log("[CAMERA_FLIP] Could not enumerate devices:", e);
    }

    // 4. Safe Acquisition with Rollback Recovery
    let newStream: MediaStream | null = null;
    let didStopOldTrackFirst = false;

    // Strategy A: Try acquiring new camera in parallel without stopping old track first
    try {
      newStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: nextFacing },
          width: { ideal: 1280, max: 1920 },
          height: { ideal: 720, max: 1080 },
        },
        audio: false,
      });
    } catch (parallelErr: any) {
      console.log("[CAMERA_FLIP] Parallel camera acquisition error, checking fallback:", parallelErr?.name);

      // Strategy B: If hardware lock prevents parallel capture (NotReadableError or TrackStartError)
      // or overconstrained, stop old track and try with simpler constraints
      if (
        parallelErr?.name === "NotReadableError" ||
        parallelErr?.name === "TrackStartError" ||
        parallelErr?.name === "OverconstrainedError" ||
        numVideoDevices > 1
      ) {
        didStopOldTrackFirst = true;
        if (oldTrack) {
          try {
            oldTrack.stop();
          } catch (_) {}
        }

        try {
          newStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: nextFacing },
            audio: false,
          });
        } catch (retryErr: any) {
          console.error(`[CAMERA_FLIP] Failed to acquire ${nextFacing} camera:`, retryErr);

          // ROLLBACK RECOVERY: Try to restore previous camera
          try {
            console.log(`[CAMERA_FLIP] Attempting rollback to recover ${prevFacing} camera...`);
            const rollbackStream = await navigator.mediaDevices.getUserMedia({
              video: { facingMode: prevFacing },
              audio: false,
            });
            const rollbackTrack = rollbackStream.getVideoTracks()[0];
            if (rollbackTrack && this.localStream) {
              rollbackTrack.enabled = wasVideoEnabled;
              this.localStream.addTrack(rollbackTrack);
              if (videoSender) {
                await videoSender.replaceTrack(rollbackTrack);
              }
              this.events.onLocalStream?.(this.localStream);
            }
          } catch (rollbackErr) {
            console.error("[CAMERA_FLIP] Rollback recovery also failed:", rollbackErr);
          }

          throw new Error(
            retryErr?.name === "OverconstrainedError" || retryErr?.name === "NotFoundError"
              ? "Secondary camera not found on this device."
              : retryErr?.message || "Failed to switch camera."
          );
        }
      } else {
        // Did not stop old track, old track is still active and valid!
        console.warn("[CAMERA_FLIP] Acquisition failed but old track remains active:", parallelErr);
        throw new Error(
          parallelErr?.name === "NotAllowedError"
            ? "Camera permission denied."
            : "Secondary camera unavailable."
        );
      }
    }

    // Verify acquired track
    const newVideoTracks = newStream.getVideoTracks();
    const newVideoTrack = newVideoTracks[0];
    if (!newVideoTrack) {
      console.warn("[CAMERA_FLIP] No video track returned in new camera stream");
      throw new Error("No video track found from camera.");
    }

    // Stop extra tracks if browser created multiples
    for (let i = 1; i < newVideoTracks.length; i++) {
      try {
        newVideoTracks[i].stop();
      } catch (_) {}
    }

    // Preserve previous video enabled/mute state
    newVideoTrack.enabled = wasVideoEnabled;

    // If old track wasn't stopped yet, stop and remove it now
    if (!didStopOldTrackFirst && oldTrack) {
      try {
        this.localStream?.removeTrack(oldTrack);
        oldTrack.stop();
      } catch (_) {}
    }

    // Attach new track to localStream
    if (this.localStream) {
      this.localStream.getVideoTracks().forEach((t) => {
        if (t.id !== newVideoTrack.id) {
          try {
            this.localStream?.removeTrack(t);
            t.stop();
          } catch (_) {}
        }
      });
      this.localStream.addTrack(newVideoTrack);
    } else {
      this.localStream = newStream;
    }

    // Replace outgoing track on RTCRtpSender
    if (videoSender) {
      try {
        await videoSender.replaceTrack(newVideoTrack);
        console.log("[CAMERA_FLIP] Outgoing video track successfully replaced on RTCRtpSender");
      } catch (repErr) {
        console.error("[CAMERA_FLIP] replaceTrack failed on RTCRtpSender:", repErr);
      }
    }

    this.currentFacingMode = nextFacing;
    this.events.onLocalStream?.(this.localStream);
    return this.localStream;
  }

  /**
   * Toggle local microphone track on / off
   */
  public setAudioEnabled(enabled: boolean): boolean {
    let tracksCount = 0;
    if (this.localStream) {
      this.localStream.getAudioTracks().forEach((track) => {
        track.enabled = enabled;
        tracksCount++;
      });
    }
    if (this.peerConnection) {
      this.peerConnection.getSenders().forEach((sender) => {
        if (sender.track && sender.track.kind === "audio") {
          sender.track.enabled = enabled;
        }
      });
    }
    console.log(`[CONTROL_DEBUG] MIC_TOGGLE: enabled=${enabled}, tracksCount=${tracksCount}`);
    return enabled;
  }

  /**
   * Toggle local camera track on / off
   */
  public setVideoEnabled(enabled: boolean): boolean {
    let tracksCount = 0;
    if (this.localStream) {
      this.localStream.getVideoTracks().forEach((track) => {
        track.enabled = enabled;
        tracksCount++;
      });
    }
    if (this.peerConnection) {
      this.peerConnection.getSenders().forEach((sender) => {
        if (sender.track && sender.track.kind === "video") {
          sender.track.enabled = enabled;
        }
      });
    }
    console.log(`[CONTROL_DEBUG] CAMERA_TOGGLE: enabled=${enabled}, tracksCount=${tracksCount}`);
    return enabled;
  }

  /**
   * Starts screen sharing by replacing outgoing video track with screen capture or custom stream track.
   * Supports both native getDisplayMedia and high-performance canvas capture streams.
   */
  public async startScreenShare(
    customStreamOrOnEnded?: MediaStream | (() => void),
    onEnded?: () => void
  ): Promise<MediaStream> {
    let customStream: MediaStream | null = null;
    let actualOnEnded: (() => void) | undefined = onEnded;

    if (customStreamOrOnEnded instanceof MediaStream) {
      customStream = customStreamOrOnEnded;
    } else if (typeof customStreamOrOnEnded === "function") {
      actualOnEnded = customStreamOrOnEnded;
    }

    try {
      let screenStream: MediaStream;
      if (customStream && customStream.getVideoTracks().length > 0) {
        screenStream = customStream;
        console.log("[SCREEN_SHARE] Using provided high-performance screen/canvas stream");
      } else {
        const nav = typeof navigator !== "undefined" ? (navigator as any) : null;
        const getDisplayMedia =
          nav?.mediaDevices?.getDisplayMedia?.bind(nav.mediaDevices) ||
          nav?.getDisplayMedia?.bind(nav) ||
          nav?.mediaDevices?.webkitGetDisplayMedia?.bind(nav.mediaDevices);

        if (!getDisplayMedia) {
          throw new Error("Device screen capture is not natively supported by this browser.");
        }
        const isMobileOrTablet =
          typeof navigator !== "undefined" &&
          /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
        
        try {
          // Enterprise-grade Full HD (1080p@30fps) screen capture with cursor.
          // Capping at 1080p eliminates 4K/Retina encoding choke and packet queue delays while ensuring code and text are 100% pin-sharp.
          screenStream = await getDisplayMedia({
            video: {
              cursor: "always",
              displaySurface: "monitor",
              width: { ideal: 1920, max: 1920 },
              height: { ideal: 1080, max: 1080 },
              frameRate: { ideal: 30, max: 30 },
            } as any,
            audio: false,
          });
        } catch (err: any) {
          console.warn("[SCREEN_SHARE] 1080p constraints rejected, retrying standard HD:", err);
          try {
            screenStream = await getDisplayMedia({
              video: {
                width: { ideal: 1280, max: 1920 },
                height: { ideal: 720, max: 1080 },
                frameRate: { ideal: 30, max: 30 },
              } as any,
              audio: false,
            });
          } catch (retryErr) {
            console.warn("[SCREEN_SHARE] Retrying with basic video constraint:", retryErr);
            try {
              screenStream = await getDisplayMedia({ video: true });
            } catch (fallbackErr) {
              console.warn("[SCREEN_SHARE] Retrying with empty constraints for maximum browser compatibility:", fallbackErr);
              screenStream = await getDisplayMedia();
            }
          }
        }
      }

      const screenTrack = screenStream.getVideoTracks()[0];
      if (!screenTrack) {
        throw new Error("No video track captured from screen.");
      }

      // Ensure captured track is enabled and prioritize smooth real-time delivery over buffering
      screenTrack.enabled = true;
      try {
        // 'motion' ensures Chromium delivers frames without buffering delays or dropping frame rates
        screenTrack.contentHint = "motion";
      } catch (hintErr) {
        console.warn("[SCREEN_SHARE] Could not set contentHint:", hintErr);
      }

      this.screenStream = screenStream;
      this.onScreenShareEndedCallback = actualOnEnded;

      // Preserve current active camera track to restore later
      const currentCamTrack = this.localStream?.getVideoTracks().find((t) => t.readyState === "live") || null;
      if (currentCamTrack && currentCamTrack !== screenTrack) {
        this.savedCameraTrack = currentCamTrack;
      }

      // Replace outgoing video track on active RTCRtpSender or add if not present
      let videoSender: RTCRtpSender | null = null;
      if (this.peerConnection) {
        const videoTransceiver = this.findTransceiverByKind("video");
        if (videoTransceiver && videoTransceiver.sender) {
          videoSender = videoTransceiver.sender;
        } else {
          videoSender =
            this.peerConnection.getSenders().find((s) => s.track && s.track.kind === "video") || null;
        }

        if (videoSender) {
          await videoSender.replaceTrack(screenTrack);
          console.log("[SCREEN_SHARE] Outgoing track successfully replaced with screenTrack");

          // Optimize WebRTC encoder parameters for ultra-crisp, lag-free screen sharing (Zoom / Google Meet standard)
          try {
            const isMobile =
              typeof navigator !== "undefined" &&
              /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

            const params = videoSender.getParameters();
            if (!params.encodings || params.encodings.length === 0) {
              params.encodings = [{}];
            }
            params.encodings.forEach((enc) => {
              // 2.2 Mbps on mobile, 3.2 Mbps on desktop: optimal for 1080p/720p 30fps without packet queues
              enc.maxBitrate = isMobile ? 2200000 : 3200000;
              enc.maxFramerate = 30; // Fluid 30 fps
              delete (enc as any).minBitrate; // Allow adaptive down-stepping to prevent packet buffer stalls
              enc.scaleResolutionDownBy = 1.0;
              enc.networkPriority = "high";
              // @ts-ignore
              enc.priority = "high";
            });
            // Prioritize framerate so 2nd user sees real-time, lag-free updates with zero frame queue buildup
            // @ts-ignore
            if ("degradationPreference" in params) {
              // @ts-ignore
              params.degradationPreference = "maintain-framerate";
            }
            await videoSender.setParameters(params);
            console.log(`[SCREEN_SHARE] Real-time smooth screen encoding applied (isMobile=${isMobile})`);
          } catch (paramErr) {
            console.warn("[SCREEN_SHARE] Could not set encoding parameters (non-fatal):", paramErr);
          }
        } else {
          console.log("[SCREEN_SHARE] Adding screenTrack directly to peerConnection");
          this.peerConnection.addTrack(screenTrack, this.localStream || screenStream);
        }
      }

      // Handle user stopping screen share via browser floating bar or track ending
      screenTrack.onended = async () => {
        console.log("[SCREEN_SHARE] Screen sharing track ended");
        await this.stopScreenShare();
        if (this.onScreenShareEndedCallback) {
          this.onScreenShareEndedCallback();
        }
      };

      return screenStream;
    } catch (err: any) {
      console.warn("[SCREEN_SHARE] Failed to acquire display media:", err);
      throw err;
    }
  }

  /**
   * Stops active screen sharing and seamlessly restores the original camera track.
   */
  public async stopScreenShare(): Promise<void> {
    if (this.screenStream) {
      this.screenStream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (_) {}
      });
      this.screenStream = null;
    }

    let videoSender: RTCRtpSender | null = null;
    if (this.peerConnection) {
      const videoTransceiver = this.findTransceiverByKind("video");
      if (videoTransceiver && videoTransceiver.sender) {
        videoSender = videoTransceiver.sender;
      } else {
        videoSender =
          this.peerConnection.getSenders().find((s) => s.track && s.track.kind === "video") || null;
      }
    }

    // Restore previous camera track if live
    if (this.savedCameraTrack && this.savedCameraTrack.readyState === "live") {
      if (videoSender) {
        await videoSender.replaceTrack(this.savedCameraTrack);
        console.log("[SCREEN_SHARE] Restored original camera track");
        try {
          const params = videoSender.getParameters();
          if (params && params.encodings) {
            params.encodings.forEach((enc) => {
              enc.maxBitrate = 1500000;
              delete (enc as any).minBitrate;
              enc.scaleResolutionDownBy = 1.0;
              enc.networkPriority = "medium";
            });
            // @ts-ignore
            if ("degradationPreference" in params) {
              // @ts-ignore
              params.degradationPreference = "balanced";
            }
            await videoSender.setParameters(params);
          }
        } catch (_) {}
      }
      this.savedCameraTrack = null;
    } else if (this.localStream) {
      const fallbackCamTrack = this.localStream.getVideoTracks().find((t) => t.readyState === "live");
      if (fallbackCamTrack && videoSender) {
        await videoSender.replaceTrack(fallbackCamTrack);
        console.log("[SCREEN_SHARE] Restored fallback camera track");
      } else if (videoSender) {
        await videoSender.replaceTrack(null);
      }
    } else if (videoSender) {
      await videoSender.replaceTrack(null);
    }
  }

  public isScreenSharing(): boolean {
    return Boolean(this.screenStream && this.screenStream.active);
  }

  public getScreenStream(): MediaStream | null {
    return this.screenStream;
  }

  /**
   * Stops all active tracks on localStream
   */
  public stopLocalTracks(): void {
    if (this.localStream) {
      this.localStream.getTracks().forEach((track) => {
        try {
          track.stop();
          console.log(`[WebRTC] Stopped local track: kind=${track.kind}`);
        } catch (_) {}
      });
      this.localStream = null;
    }
  }

  /**
   * Closes RTCPeerConnection and resets remote stream
   */
  private cleanupPeerConnection(): void {
    if (this.iceRestartDebounceTimer) {
      clearTimeout(this.iceRestartDebounceTimer);
      this.iceRestartDebounceTimer = null;
    }
    if (this.pendingCandidateRetryTimer) {
      clearTimeout(this.pendingCandidateRetryTimer);
      this.pendingCandidateRetryTimer = null;
    }

    for (const removeListeners of this.remoteTrackCleanupFns) {
      removeListeners();
    }
    this.remoteTrackCleanupFns = [];
    this.attachedRemoteTracks = new WeakSet<MediaStreamTrack>();

    if (this.peerConnection) {
      try {
        // Explicitly remove all track senders before closing
        this.peerConnection.getSenders().forEach((sender) => {
          try {
            this.peerConnection?.removeTrack(sender);
          } catch (_) {}
        });

        this.peerConnection.ontrack = null;
        this.peerConnection.onicecandidate = null;
        this.peerConnection.onicegatheringstatechange = null;
        this.peerConnection.onsignalingstatechange = null;
        this.peerConnection.onconnectionstatechange = null;
        this.peerConnection.oniceconnectionstatechange = null;
        this.peerConnection.close();
        console.log("[WebRTC] RTCPeerConnection closed and all senders removed successfully");
      } catch (err) {
        console.warn("[WebRTC] Non-fatal error closing peer connection:", err);
      }
      this.peerConnection = null;
    }

    this.outboundStream = null;

    if (this.remoteStream) {
      this.remoteStream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (_) {}
      });
      this.remoteStream = null;
    }

    this.pendingCandidates = [];
    this.seenCandidates.clear();
    this.gatheredCandidateTypes.clear();
    this.negotiatedSentKinds.clear();
    this.isRenegotiating = false;
    this.pendingRenegotiation = false;
    this.audioOnlyFallback = false;
    this.requireVideoTrackOnInitialSdp = false;
    this.hasCreatedInitialOffer = false;
    this.lastCreatedInitialOffer = null;
    this.lastAnsweredOfferSdp = null;
    this.lastCreatedAnswer = null;
    this.remoteIceGeneration = 0;
    this.lastRemoteIceUfrag = null;
    this.remoteSessionIceUfrag = "";
    this.remoteMediaIceUfrags.clear();
    this.remoteMlineIceUfrags.clear();
    this.retiredRemoteIceUfrags.clear();
    this.candidateRetryMeta = new WeakMap<RTCIceCandidateInit, { retries: number }>();
    this.lastStatsSample = null;
    this.remoteVideoMutedSinceMs = null;
  }

  /**
   * Closes RTCPeerConnection while keeping localStream alive (e.g., glare merge handoff).
   */
  public closePeerConnectionKeepingLocalStream(): void {
    this.cleanupPeerConnection();
  }

  /**
   * Complete, safe cleanup of all WebRTC media streams, tracks, and connections.
   */
  public cleanup(): void {
    if (this.isCleanedUp) return;
    this.isCleanedUp = true;
    console.log("[WebRTC] Executing complete WebRTC cleanup...");

    if (this.screenStream) {
      this.screenStream.getTracks().forEach((track) => {
        try {
          track.onended = null;
          track.stop();
        } catch (_) {}
      });
      this.screenStream = null;
    }
    this.savedCameraTrack = null;
    this.onScreenShareEndedCallback = undefined;

    this.stopLocalTracks();
    this.cleanupPeerConnection();
  }

  /**
   * Standard close alias for cleanup()
   */
  public close(): void {
    this.cleanup();
  }

  /**
   * Check if peer connection is actively connecting or connected
   */
  public isActive(): boolean {
    if (!this.peerConnection) return false;
    const state = this.peerConnection.connectionState;
    return state === "connected" || state === "connecting" || state === "new";
  }

  public getConnectionState(): RTCPeerConnectionState | null {
    return this.peerConnection?.connectionState || null;
  }

  public getIceConnectionState(): RTCIceConnectionState | null {
    return this.peerConnection?.iceConnectionState || null;
  }

  public getLocalStream(): MediaStream | null {
    return this.localStream;
  }

  public getRemoteStream(): MediaStream | null {
    return this.remoteStream;
  }

  public getPeerConnection(): RTCPeerConnection | null {
    return this.peerConnection;
  }

  public getCurrentFacingMode(): "user" | "environment" {
    return this.currentFacingMode;
  }

  public getGatheredCandidateTypes(): string[] {
    return Array.from(this.gatheredCandidateTypes);
  }

  public hasRelayCandidate(): boolean {
    return this.gatheredCandidateTypes.has("relay");
  }

  public getIceDiagnostics(): {
    turnConfigured: boolean;
    relayCandidateGathered: boolean;
    gatheredCandidateTypes: string[];
    bootstrapStatus: IceBootstrapStatus;
  } {
    return {
      turnConfigured: this.configuredTurnPresent,
      relayCandidateGathered: this.hasRelayCandidate(),
      gatheredCandidateTypes: this.getGatheredCandidateTypes(),
      bootstrapStatus: WebRTCService.getLastIceBootstrapStatus(),
    };
  }

  public async verifyMediaFlow(): Promise<MediaFlowVerificationResult> {
    const pc = this.peerConnection;
    const connectionState = pc?.connectionState || null;
    const iceConnectionState = pc?.iceConnectionState || null;
    const gatheredCandidateTypes = this.getGatheredCandidateTypes();

    const allRemoteVideoTracks = this.remoteStream ? this.remoteStream.getVideoTracks() : [];
    const remoteAudioTracks = this.remoteStream ? this.remoteStream.getAudioTracks().filter((t) => t.readyState !== "ended") : [];
    const remoteVideoTracks = allRemoteVideoTracks.filter((t) => t.readyState !== "ended");
    const hasRemoteAudio = remoteAudioTracks.length > 0;
    const hasRemoteVideo = remoteVideoTracks.length > 0;

    let remoteVideoTrackState: "live" | "muted" | "disabled" | "ended" | "missing" = "missing";
    if (remoteVideoTracks.length > 0) {
      const primaryTrack = remoteVideoTracks[0];
      if (primaryTrack.muted) {
        remoteVideoTrackState = "muted";
        if (this.remoteVideoMutedSinceMs === null) {
          this.remoteVideoMutedSinceMs = Date.now();
        }
      } else if (!primaryTrack.enabled) {
        // Receiver-side track.enabled does not prove sender camera state, only local track enable flag
        remoteVideoTrackState = "disabled";
        this.remoteVideoMutedSinceMs = null;
      } else {
        remoteVideoTrackState = "live";
        this.remoteVideoMutedSinceMs = null;
      }
    } else if (allRemoteVideoTracks.some((t) => t.readyState === "ended")) {
      remoteVideoTrackState = "ended";
      this.remoteVideoMutedSinceMs = null;
    }

    const videoTransceiver = this.findTransceiverByKind("video");
    const videoDirection = videoTransceiver?.currentDirection || videoTransceiver?.direction || null;
    const remoteTransceiverSendingVideo =
      !videoDirection || videoDirection === "sendrecv" || videoDirection === "recvonly";
    // Do NOT mark remoteVideoExpected=false merely because track.muted or local track.enabled is false
    const remoteVideoExpected = Boolean(
      hasRemoteVideo && remoteVideoTrackState !== "ended" && remoteTransceiverSendingVideo
    );

    if (!pc || pc.signalingState === "closed" || this.isCleanedUp) {
      return {
        connected: false,
        mediaFlowing: false,
        audioFlowing: false,
        videoFlowing: false,
        hasRemoteAudio,
        hasRemoteVideo,
        inboundAudioBytes: 0,
        inboundVideoBytes: 0,
        inboundAudioDeltaBytes: 0,
        inboundVideoDeltaBytes: 0,
        inboundVideoFramesDecoded: 0,
        inboundVideoFramesDelta: 0,
        remoteVideoTrackState,
        remoteVideoExpected: false,
        outboundAudioBytes: 0,
        outboundVideoBytes: 0,
        gatheredCandidateTypes,
        connectionState,
        iceConnectionState,
        usingRelay: false,
        selectedCandidatePairState: "unknown",
        localCandidateType: "unknown",
        remoteCandidateType: "unknown",
        selectedProtocol: "unknown",
      };
    }

    const icePaired = iceConnectionState === "connected" || iceConnectionState === "completed";
    const dtlsConnected = connectionState === "connected";
    const transportConnected = dtlsConnected || (icePaired && connectionState !== "failed" && connectionState !== "closed");

    let inboundAudioBytes = 0;
    let inboundVideoBytes = 0;
    let inboundVideoFramesDecoded = 0;
    let outboundAudioBytes = 0;
    let outboundVideoBytes = 0;
    let candidatePairSucceeded = false;
    let usingRelay = false;
    let selectedCandidatePairState: string = "unknown";
    let localCandidateType: string = "unknown";
    let remoteCandidateType: string = "unknown";
    let selectedProtocol: string = "unknown";

    if (typeof pc.getStats === "function") {
      try {
        const stats = await pc.getStats();
        const candidateById = new Map<string, any>();
        const pairById = new Map<string, any>();
        let transportSelectedPairId: string | null = null;
        let fallbackSelectedFlagPair: any = null;
        let fallbackNominatedPair: any = null;

        stats?.forEach?.((report: any) => {
          const kind = report.kind || report.mediaType;
          if (report.type === "inbound-rtp") {
            const bytes = Number(report.bytesReceived || 0);
            if (kind === "audio") inboundAudioBytes += bytes;
            if (kind === "video") {
              inboundVideoBytes += bytes;
              inboundVideoFramesDecoded += Number(report.framesDecoded || 0);
            }
          } else if (report.type === "outbound-rtp") {
            const bytes = Number(report.bytesSent || 0);
            if (kind === "audio") outboundAudioBytes += bytes;
            if (kind === "video") outboundVideoBytes += bytes;
          } else if (report.type === "local-candidate" || report.type === "remote-candidate") {
            if (report.id) candidateById.set(report.id, report);
          } else if (report.type === "transport" && typeof report.selectedCandidatePairId === "string") {
            transportSelectedPairId = report.selectedCandidatePairId;
          } else if (report.type === "candidate-pair") {
            if (report.id) pairById.set(report.id, report);
            if (report.state === "succeeded") {
              candidatePairSucceeded = true;
            }
            if (report.selected === true && !fallbackSelectedFlagPair) {
              fallbackSelectedFlagPair = report;
            }
            if (report.nominated === true && report.state === "succeeded" && !fallbackNominatedPair) {
              fallbackNominatedPair = report;
            }
          }
        });

        // Strict selection: never fall back to an arbitrary unselected succeeded pair
        const selectedPair =
          (transportSelectedPairId ? pairById.get(transportSelectedPairId) : null) ||
          fallbackSelectedFlagPair ||
          fallbackNominatedPair ||
          null;

        if (selectedPair) {
          selectedCandidatePairState =
            typeof selectedPair.state === "string" && selectedPair.state ? selectedPair.state : "unknown";
          if (selectedPair.state === "succeeded") {
            candidatePairSucceeded = true;
          }
          const localCand = selectedPair.localCandidateId ? candidateById.get(selectedPair.localCandidateId) : null;
          const remoteCand = selectedPair.remoteCandidateId ? candidateById.get(selectedPair.remoteCandidateId) : null;
          localCandidateType =
            typeof localCand?.candidateType === "string" && localCand.candidateType
              ? localCand.candidateType
              : "unknown";
          remoteCandidateType =
            typeof remoteCand?.candidateType === "string" && remoteCand.candidateType
              ? remoteCand.candidateType
              : "unknown";
          selectedProtocol =
            typeof localCand?.protocol === "string" && localCand.protocol
              ? localCand.protocol
              : typeof remoteCand?.protocol === "string" && remoteCand.protocol
              ? remoteCand.protocol
              : "unknown";
          usingRelay = localCandidateType === "relay" || remoteCandidateType === "relay";
        }
      } catch (_) {}

      const nowMs = Date.now();
      const prevSample = this.lastStatsSample;
      const inboundAudioDeltaBytes = prevSample
        ? Math.max(0, inboundAudioBytes - prevSample.inboundAudioBytes)
        : inboundAudioBytes;
      const inboundVideoDeltaBytes = prevSample
        ? Math.max(0, inboundVideoBytes - prevSample.inboundVideoBytes)
        : inboundVideoBytes;
      const inboundVideoFramesDelta = prevSample
        ? Math.max(0, inboundVideoFramesDecoded - prevSample.inboundVideoFramesDecoded)
        : inboundVideoFramesDecoded;

      this.lastStatsSample = {
        sampledAtMs: nowMs,
        inboundAudioBytes,
        inboundVideoBytes,
        inboundVideoFramesDecoded,
      };

      const audioFlowing = inboundAudioDeltaBytes > 0;
      const videoFlowing = inboundVideoDeltaBytes > 0 || inboundVideoFramesDelta > 0;
      const totalRtpBytes = inboundAudioBytes + inboundVideoBytes + outboundAudioBytes + outboundVideoBytes;
      const mediaFlowing = totalRtpBytes > 0;
      const connected = Boolean(
        dtlsConnected && (mediaFlowing || candidatePairSucceeded || hasRemoteAudio || hasRemoteVideo)
      );
      return {
        connected,
        mediaFlowing,
        audioFlowing,
        videoFlowing,
        hasRemoteAudio,
        hasRemoteVideo,
        inboundAudioBytes,
        inboundVideoBytes,
        inboundAudioDeltaBytes,
        inboundVideoDeltaBytes,
        inboundVideoFramesDecoded,
        inboundVideoFramesDelta,
        remoteVideoTrackState,
        remoteVideoExpected,
        outboundAudioBytes,
        outboundVideoBytes,
        gatheredCandidateTypes,
        connectionState,
        iceConnectionState,
        usingRelay,
        selectedCandidatePairState,
        localCandidateType,
        remoteCandidateType,
        selectedProtocol,
      };
    }

    // Fallback for test environments without RTCPeerConnection.getStats()
    return {
      connected: Boolean(transportConnected),
      mediaFlowing: Boolean(transportConnected),
      audioFlowing: Boolean(transportConnected && hasRemoteAudio),
      videoFlowing: Boolean(transportConnected && remoteVideoExpected),
      hasRemoteAudio,
      hasRemoteVideo,
      inboundAudioBytes: 0,
      inboundVideoBytes: 0,
      inboundAudioDeltaBytes: 0,
      inboundVideoDeltaBytes: 0,
      inboundVideoFramesDecoded: 0,
      inboundVideoFramesDelta: 0,
      remoteVideoTrackState,
      remoteVideoExpected,
      outboundAudioBytes: 0,
      outboundVideoBytes: 0,
      gatheredCandidateTypes,
      connectionState,
      iceConnectionState,
      usingRelay: false,
      selectedCandidatePairState: "unknown",
      localCandidateType: "unknown",
      remoteCandidateType: "unknown",
      selectedProtocol: "unknown",
    };
  }
}
