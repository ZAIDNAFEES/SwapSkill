import { Device, types as mediasoupTypes } from "mediasoup-client";
import { auth } from "../../firebase";
import { getApiUrl, isApiUrlConfigured } from "../../utils/apiConfig";
import { mobilePermissionService } from "../mobile/permissions";
import { BattleNetworkQuality } from "../../types/battle";
import {
  BattleRealtimeClient,
  RoomPublishersState,
  RoomRole,
  SfuProducerSummary,
} from "./battleRealtimeClient";
import { WebRTCService, sanitizeIceServers } from "../webrtcService";
import { logWarn } from "../../utils/logger";

export type ViewerStreamStatus = "offline" | "connecting" | "live" | "buffering" | "reconnecting";
export type StreamQualitySetting = "auto" | "1080p" | "720p" | "480p";

export type LocalMediaErrorCode =
  | "none"
  | "permission-denied"
  | "not-found"
  | "busy"
  | "camera-denied-audio-only"
  | "unknown";

export interface SlotVideoMetrics {
  width: number;
  height: number;
  fps?: number;
}

export interface BattleMediaConfig {
  mode: "mediasoup_sfu" | "ws_webrtc_relay";
  sfuUrl?: string;
  role: RoomRole;
  canPublish: boolean;
  maxDirectPeers?: number;
  iceServers: RTCIceServer[];
  capabilities?: {
    maxQuality?: string;
    simulcast?: boolean;
    sfuConfigured?: boolean;
    mediasoupWorkerPresent?: boolean;
    workerAlive?: boolean;
    sfuReason?: string;
    reason?: string;
  };
}

export interface BattleMediaCallbacks {
  onModeResolved?: (config: BattleMediaConfig) => void;
  onLocalStream?: (stream: MediaStream | null) => void;
  onLocalMediaError?: (code: LocalMediaErrorCode, message?: string) => void;
  onSlotStream?: (slot: "A" | "B", stream: MediaStream | null) => void;
  onSlotStatus?: (slot: "A" | "B", status: ViewerStreamStatus) => void;
  onSlotMetrics?: (slot: "A" | "B", metrics: SlotVideoMetrics) => void;
  onNetworkQuality?: (quality: BattleNetworkQuality) => void;
}

const isDevEnv = (): boolean =>
  typeof import.meta !== "undefined" && Boolean((import.meta as any).env?.DEV);

async function waitForFirebaseIdToken(forceRefresh = false): Promise<string> {
  let user = auth.currentUser;
  if (!user) {
    user = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        unsub();
        resolve(auth.currentUser);
      }, 2500);
      const unsub = auth.onAuthStateChanged((u) => {
        if (u) {
          clearTimeout(timer);
          unsub();
          resolve(u);
        }
      });
    });
  }
  if (!user) return "";
  return (await user.getIdToken(forceRefresh).catch(() => "")) || "";
}

export async function fetchBattleMediaConfig(
  battleId: string,
  role: RoomRole,
  displayName: string
): Promise<BattleMediaConfig> {
  let token = await waitForFirebaseIdToken(false);
  const fallbackIce = await WebRTCService.fetchIceServers();
  const hasExplicitApi = isApiUrlConfigured();
  let diagnosticReason = "";

  try {
    const endpoint = getApiUrl(
      `/api/battles/${encodeURIComponent(battleId)}/media-config?role=${encodeURIComponent(
        role
      )}&name=${encodeURIComponent(displayName)}`
    );
    let res = await fetch(endpoint, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (res.status === 401) {
      token = await waitForFirebaseIdToken(true);
      if (token) {
        res = await fetch(endpoint, {
          headers: { Authorization: `Bearer ${token}` },
        });
      }
    }
    if (res.ok) {
      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) {
        diagnosticReason = hasExplicitApi
          ? `Backend /media-config returned non-JSON (${contentType || "unknown"}) at ${endpoint}.`
          : "VITE_API_URL is not configured; frontend received non-JSON from same-origin /api/battles/.../media-config. SFU is inactive.";
        console.warn(`[BattleMedia][${battleId}] ${diagnosticReason}`);
      } else {
        const cfg = (await res.json()) as BattleMediaConfig;
        if (isDevEnv()) {
          console.debug(`[BattleMedia][${battleId}] media-config resolved`, {
            mode: cfg.mode,
            role: cfg.role,
            canPublish: cfg.canPublish,
            iceServerCount: cfg.iceServers?.length || 0,
            reason: cfg.capabilities?.sfuReason || cfg.capabilities?.reason,
          });
        }
        return cfg;
      }
    } else {
      diagnosticReason = hasExplicitApi
        ? `Backend /media-config returned HTTP ${res.status}; falling back to WebRTC relay.`
        : `VITE_API_URL is not configured and same-origin /media-config returned HTTP ${res.status}; SFU is inactive.`;
      console.warn(`[BattleMedia][${battleId}] ${diagnosticReason}`);
    }
  } catch (err: any) {
    diagnosticReason = hasExplicitApi
      ? `Backend /media-config request failed (${err?.message || String(err)}); verify VPS backend / CORS.`
      : `VITE_API_URL is not configured and /media-config failed (${err?.message || String(err)}); SFU is inactive.`;
    console.warn(`[BattleMedia][${battleId}] ${diagnosticReason}`);
  }

  const fallbackCfg: BattleMediaConfig = {
    mode: "ws_webrtc_relay",
    role,
    canPublish: role === "competitorA" || role === "competitorB",
    maxDirectPeers: 25,
    iceServers: fallbackIce,
    capabilities: {
      maxQuality: "1080p",
      simulcast: false,
      sfuConfigured: false,
      sfuReason: diagnosticReason || "SFU unavailable; using WebRTC relay fallback.",
      reason: diagnosticReason || "SFU unavailable; using WebRTC relay fallback.",
    },
  };
  if (isDevEnv()) {
    console.debug(`[BattleMedia][${battleId}] media-config fallback`, {
      mode: fallbackCfg.mode,
      role: fallbackCfg.role,
      iceServerCount: fallbackCfg.iceServers.length,
      reason: fallbackCfg.capabilities?.sfuReason,
    });
  }
  return fallbackCfg;
}

function classifyMediaError(errMsg?: string): LocalMediaErrorCode {
  const msg = (errMsg || "").toLowerCase();
  if (msg.includes("permission") || msg.includes("denied") || msg.includes("notallowed")) {
    return "permission-denied";
  }
  if (msg.includes("no camera") || msg.includes("notfound") || msg.includes("device")) {
    return "not-found";
  }
  if (msg.includes("in use") || msg.includes("busy") || msg.includes("notreadable") || msg.includes("trackstart")) {
    return "busy";
  }
  return "unknown";
}

async function acquireCameraTrackWithFallback(
  facingMode: "user" | "environment"
): Promise<MediaStreamTrack | null> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    return null;
  }
  const attempts: MediaStreamConstraints[] = [
    {
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
      audio: false,
    },
    {
      video: { facingMode: { ideal: facingMode } },
      audio: false,
    },
    { video: true, audio: false },
  ];

  for (const constraints of attempts) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      const track = stream.getVideoTracks()[0];
      if (track) return track;
      stream.getTracks().forEach((t) => t.stop());
    } catch (_) {
      // Try next relaxed constraint profile
    }
  }
  return null;
}

function qualityToMaxBitrate(q: StreamQualitySetting | "high" | "medium" | "low"): number {
  if (q === "480p" || q === "low") return 600_000;
  if (q === "720p" || q === "medium") return 1_300_000;
  return 2_500_000;
}

function qualityToPref(q: StreamQualitySetting): "high" | "medium" | "low" {
  if (q === "480p") return "low";
  if (q === "720p") return "medium";
  return "high";
}

export interface BattleMediaController {
  readonly mode: "mediasoup_sfu" | "ws_webrtc_relay";
  startStageMedia: (audioOnlyFallback?: boolean) => Promise<{
    ok: boolean;
    camActive: boolean;
    micActive: boolean;
  }>;
  stopStageMedia: () => Promise<void>;
  subscribeAsViewer: () => Promise<void>;
  onRealtimeReconnected: (publishers: RoomPublishersState) => void;
  setMicEnabled: (enabled: boolean) => Promise<boolean>;
  setCamEnabled: (enabled: boolean) => Promise<boolean>;
  flipCamera: () => Promise<boolean>;
  setScreenShareTrack: (track: MediaStreamTrack | null) => Promise<void>;
  setViewerQuality: (quality: StreamQualitySetting) => void;
  handlePublishersSnapshot: (publishers: RoomPublishersState) => void;
  handleSfuProducersUpdate: (producers: SfuProducerSummary[]) => void;
  handleRtcViewerJoin: (evt: {
    viewerConnId: string;
    viewerUid: string;
    viewerRole: RoomRole;
    targetSlot: "A" | "B";
    preferredQuality: "high" | "medium" | "low";
  }) => void;
  handleRtcViewerLeave: (evt: { viewerConnId: string }) => void;
  handleRtcSignal: (evt: {
    fromConnId: string;
    fromUid: string;
    fromSlot?: "A" | "B";
    targetSlot?: "A" | "B";
    signalType: "offer" | "answer" | "ice" | "renegotiate";
    direction?: "out" | "in";
    payload: any;
  }) => void;
  handleRtcPublisherUnavailable: (targetSlot: "A" | "B") => void;
  handlePeerDisconnected: (evt: { connId: string }) => void;
  cleanup: () => Promise<void>;
}

/**
 * Zero-Glare Multi-Peer WebSocket + TURN WebRTC Broadcast Engine
 * - Outbound PCs handle publishing (`mySlot` -> subscriber `connId`, tagged `direction: "out"`).
 * - Inbound PCs handle subscribing (`otherSlot` -> local slot tile, tagged `direction: "in"`).
 * - Uses an in-flight subscription guard & same-publisher renegotiation reuse so slow mobile links
 *   never tear down pending offers or drop late-starting camera/audio tracks.
 */
class WsWebRtcMediaController implements BattleMediaController {
  public readonly mode = "ws_webrtc_relay" as const;

  private disposed = false;
  private localCameraStream: MediaStream | null = null;
  private screenVideoTrack: MediaStreamTrack | null = null;
  private currentFacingMode: "user" | "environment" = "user";
  private micEnabled = true;
  private camEnabled = true;
  private isPublishing = false;
  private viewerQuality: StreamQualitySetting = "auto";
  private lastPublishers: RoomPublishersState = { A: null, B: null };

  private outboundPeers = new Map<
    string,
    {
      pc: RTCPeerConnection;
      stream: MediaStream;
      isViewer: boolean;
      targetConnId: string;
      preferredQuality: "high" | "medium" | "low";
      pendingIce: RTCIceCandidateInit[];
      remoteSet: boolean;
      videoSender: RTCRtpSender | null;
      audioSender: RTCRtpSender | null;
      createdAtMs: number;
      renegotiateQueued: boolean;
    }
  >();

  private inboundPeers = new Map<
    "A" | "B",
    {
      pc: RTCPeerConnection;
      publisherConnId: string;
      stream: MediaStream;
      pendingIce: RTCIceCandidateInit[];
      remoteSet: boolean;
      subscribedAtMs: number;
    }
  >();

  private subscribeCooldown = new Map<"A" | "B", number>();
  private pendingSubscribes = new Map<"A" | "B", { publisherConnId: string; sentAtMs: number }>();
  private earlyInboundIce = new Map<string, RTCIceCandidateInit[]>();
  private pendingViewerJoins = new Map<
    string,
    {
      viewerConnId: string;
      viewerUid: string;
      viewerRole: RoomRole;
      targetSlot: "A" | "B";
      preferredQuality: "high" | "medium" | "low";
    }
  >();
  private seenInboundIce = new Map<string, Set<string>>();
  private seenOutboundIce = new Map<string, Set<string>>();
  private attachedRemoteTracks = new WeakSet<MediaStreamTrack>();
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private watchdogTickCount = 0;
  private networkQuality: BattleNetworkQuality = "unknown";
  private readonly sanitizedIceServers: RTCIceServer[];

  constructor(
    private readonly role: RoomRole,
    private readonly mySlot: "A" | "B" | undefined,
    private readonly iceServers: RTCIceServer[],
    private readonly maxDirectPeers: number,
    private readonly wsClient: BattleRealtimeClient,
    private readonly callbacks: BattleMediaCallbacks
  ) {
    this.sanitizedIceServers = sanitizeIceServers(this.iceServers);
  }

  private devLog(msg: string, data?: Record<string, any>) {
    if (isDevEnv()) {
      console.debug(`[BattleMedia:WS][role=${this.role}][slot=${this.mySlot || "viewer"}] ${msg}`, data || "");
    }
  }

  private sanitizeCandidateInit(raw: any): RTCIceCandidateInit | null {
    if (!raw || typeof raw.candidate !== "string" || !raw.candidate.trim()) {
      return null;
    }
    const clean: RTCIceCandidateInit = { candidate: raw.candidate };
    if (typeof raw.sdpMid === "string" && raw.sdpMid.length > 0) {
      clean.sdpMid = raw.sdpMid;
    }
    if (typeof raw.sdpMLineIndex === "number" && Number.isFinite(raw.sdpMLineIndex)) {
      clean.sdpMLineIndex = raw.sdpMLineIndex;
    }
    if (clean.sdpMid === undefined && clean.sdpMLineIndex === undefined) {
      clean.sdpMLineIndex = 0;
    }
    if (typeof raw.usernameFragment === "string" && raw.usernameFragment.length > 0) {
      clean.usernameFragment = raw.usernameFragment;
    }
    return clean;
  }

  private addIceSafely(
    pc: RTCPeerConnection,
    seenMap: Map<string, Set<string>>,
    key: string,
    rawCandidate: any
  ) {
    const clean = this.sanitizeCandidateInit(rawCandidate);
    if (!clean) return;
    let seen = seenMap.get(key);
    if (!seen) {
      seen = new Set<string>();
      seenMap.set(key, seen);
    }
    const fp = `${clean.candidate}|${clean.sdpMid ?? ""}|${clean.sdpMLineIndex ?? ""}`;
    if (seen.has(fp)) return;
    seen.add(fp);
    pc.addIceCandidate(new RTCIceCandidate(clean)).catch((err) => {
      logWarn("battle.media.addIceCandidate", err);
    });
  }

  private clearIceCachePrefix(seenMap: Map<string, Set<string>>, prefix: string) {
    for (const key of seenMap.keys()) {
      if (key.startsWith(prefix)) {
        seenMap.delete(key);
      }
    }
  }

  private createPeerConnection(): RTCPeerConnection {
    const cfg: RTCConfiguration = {
      iceServers: this.sanitizedIceServers,
      iceCandidatePoolSize: 4,
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
    };
    try {
      return new RTCPeerConnection(cfg);
    } catch {
      return new RTCPeerConnection({
        iceServers: sanitizeIceServers([]),
        iceCandidatePoolSize: 4,
        bundlePolicy: "max-bundle",
        rtcpMuxPolicy: "require",
      });
    }
  }

  private getOutboundVideoTrack(): MediaStreamTrack | null {
    if (this.screenVideoTrack && this.screenVideoTrack.readyState === "live") {
      return this.screenVideoTrack;
    }
    return this.localCameraStream?.getVideoTracks()?.[0] || null;
  }

  private getOutboundAudioTrack(): MediaStreamTrack | null {
    return this.localCameraStream?.getAudioTracks()?.[0] || null;
  }

  private emitLocalPreviewStream() {
    const tracks: MediaStreamTrack[] = [];
    const vTrack = this.getOutboundVideoTrack();
    const aTrack = this.getOutboundAudioTrack();
    if (vTrack) tracks.push(vTrack);
    if (aTrack) tracks.push(aTrack);
    this.callbacks.onLocalStream?.(tracks.length > 0 ? new MediaStream(tracks) : null);

    if (this.mySlot && vTrack) {
      const s = vTrack.getSettings?.();
      if (s?.width && s?.height) {
        this.callbacks.onSlotMetrics?.(this.mySlot, {
          width: s.width,
          height: s.height,
          fps: s.frameRate ? Math.round(s.frameRate) : undefined,
        });
      }
    }
  }

  public async startStageMedia(
    audioOnlyFallback = false
  ): Promise<{ ok: boolean; camActive: boolean; micActive: boolean }> {
    if (!this.mySlot || this.disposed) return { ok: false, camActive: false, micActive: false };

    if (this.localCameraStream) {
      this.localCameraStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch (_) {
          // INTENTIONAL: Track stop teardown.
        }
      });
      this.localCameraStream = null;
    }
    mobilePermissionService.releaseActiveStream();

    let acquiredStream: MediaStream | null = null;
    let camActive = false;

    if (!audioOnlyFallback) {
      const videoRes = await mobilePermissionService.acquireCallMediaStream({
        video: true,
        audio: true,
      });
      if (videoRes.success && videoRes.stream) {
        acquiredStream = videoRes.stream;
        camActive = videoRes.stream.getVideoTracks().length > 0;
        this.callbacks.onLocalMediaError?.("none");
      } else {
        const audioRes = await mobilePermissionService.acquireCallMediaStream({
          video: false,
          audio: true,
        });
        if (audioRes.success && audioRes.stream) {
          acquiredStream = audioRes.stream;
          camActive = false;
          this.callbacks.onLocalMediaError?.(
            "camera-denied-audio-only",
            videoRes.error || "Camera unavailable — broadcasting microphone only"
          );
        } else {
          this.callbacks.onLocalMediaError?.(
            classifyMediaError(videoRes.error || audioRes.error),
            videoRes.error || audioRes.error || "Camera and microphone permissions are required."
          );
          return { ok: false, camActive: false, micActive: false };
        }
      }
    } else {
      const audioRes = await mobilePermissionService.acquireCallMediaStream({
        video: false,
        audio: true,
      });
      if (audioRes.success && audioRes.stream) {
        acquiredStream = audioRes.stream;
        camActive = false;
        this.callbacks.onLocalMediaError?.("none");
      } else {
        this.callbacks.onLocalMediaError?.(
          classifyMediaError(audioRes.error),
          audioRes.error || "Microphone permission denied."
        );
        return { ok: false, camActive: false, micActive: false };
      }
    }

    if (this.disposed) {
      acquiredStream.getTracks().forEach((t) => t.stop());
      return { ok: false, camActive: false, micActive: false };
    }

    this.localCameraStream = acquiredStream;
    this.camEnabled = camActive;
    const micActive = acquiredStream.getAudioTracks().length > 0;
    this.micEnabled = micActive;
    this.isPublishing = true;

    this.devLog("startStageMedia ready", {
      connId: this.wsClient.getConnectionId(),
      camActive,
      micActive,
    });

    this.emitLocalPreviewStream();
    this.publishStateOverWs();
    this.wsClient.requestRoomSync();
    this.startStatsLoop();

    await this.replaceAllOutboundTracks(this.getOutboundVideoTrack(), this.getOutboundAudioTrack());
    if (this.pendingViewerJoins.size > 0) {
      const buffered = Array.from(this.pendingViewerJoins.values());
      this.pendingViewerJoins.clear();
      buffered.forEach((evt) => this.handleRtcViewerJoin(evt));
    }
    this.handlePublishersSnapshot(this.lastPublishers);

    return { ok: true, camActive, micActive };
  }

  private publishStateOverWs() {
    if (!this.mySlot) return;
    this.wsClient.updatePublisherState({
      publishing: this.isPublishing,
      micActive: this.micEnabled,
      camActive: this.camEnabled,
      screenSharing: Boolean(this.screenVideoTrack),
      networkQuality: this.networkQuality,
    });
  }

  public async stopStageMedia(): Promise<void> {
    this.isPublishing = false;
    this.stopStatsLoop();

    for (const [id, entry] of this.outboundPeers) {
      try {
        entry.pc.close();
      } catch (_) {
        // INTENTIONAL: Outbound PeerConnection close during teardown.
      }
      this.outboundPeers.delete(id);
      this.seenOutboundIce.delete(id);
    }

    if (this.localCameraStream) {
      this.localCameraStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch (_) {
          // INTENTIONAL: Local camera track stop during teardown.
        }
      });
      this.localCameraStream = null;
    }
    mobilePermissionService.releaseActiveStream();
    this.callbacks.onLocalStream?.(null);
    this.publishStateOverWs();
  }

  public async subscribeAsViewer(): Promise<void> {
    if (this.disposed) return;
    this.devLog("subscribeAsViewer", { connId: this.wsClient.getConnectionId() });
    this.startStatsLoop();
    this.wsClient.requestRoomSync();
    this.handlePublishersSnapshot(this.lastPublishers);
  }

  public onRealtimeReconnected(publishers: RoomPublishersState): void {
    if (this.disposed) return;
    this.devLog("onRealtimeReconnected", {
      connId: this.wsClient.getConnectionId(),
      pubA: publishers.A?.connId || null,
      pubB: publishers.B?.connId || null,
    });

    this.subscribeCooldown.clear();
    this.pendingSubscribes.clear();

    for (const [slot, entry] of this.inboundPeers.entries()) {
      const targetPub = publishers[slot];
      const stale =
        !targetPub?.publishing ||
        targetPub.connId !== entry.publisherConnId ||
        entry.pc.connectionState === "failed" ||
        entry.pc.connectionState === "closed";
      if (stale) {
        try {
          entry.pc.close();
        } catch (_) {
          // INTENTIONAL: Inbound PeerConnection close on participant disconnect.
        }
        this.inboundPeers.delete(slot);
        this.clearIceCachePrefix(this.seenInboundIce, `${slot}:`);
        this.callbacks.onSlotStream?.(slot, null);
      }
    }

    for (const [viewerConnId, out] of this.outboundPeers.entries()) {
      if (out.pc.connectionState === "failed" || out.pc.connectionState === "closed") {
        try {
          out.pc.close();
        } catch (_) {
          // INTENTIONAL: Outbound PeerConnection close on viewer disconnect.
        }
        this.outboundPeers.delete(viewerConnId);
        this.seenOutboundIce.delete(viewerConnId);
      }
    }

    if (this.isPublishing && this.mySlot) {
      this.publishStateOverWs();
      if (this.pendingViewerJoins.size > 0) {
        const buffered = Array.from(this.pendingViewerJoins.values());
        this.pendingViewerJoins.clear();
        buffered.forEach((evt) => this.handleRtcViewerJoin(evt));
      }
    }

    this.wsClient.requestRoomSync();
    this.handlePublishersSnapshot(publishers);
  }

  public async setMicEnabled(enabled: boolean): Promise<boolean> {
    this.micEnabled = enabled;
    const existingAudio = this.localCameraStream?.getAudioTracks() || [];
    const hasLiveAudio = existingAudio.some((t) => t.readyState === "live");

    if (enabled && !hasLiveAudio && navigator?.mediaDevices?.getUserMedia) {
      try {
        const micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        const freshAudio = micStream.getAudioTracks()[0];
        if (freshAudio) {
          freshAudio.enabled = true;
          if (!this.localCameraStream) {
            this.localCameraStream = new MediaStream([freshAudio]);
          } else {
            existingAudio.forEach((old) => {
              this.localCameraStream?.removeTrack(old);
              try {
                old.stop();
              } catch (_) {
                // INTENTIONAL: Old audio track teardown on microphone toggle.
              }
            });
            this.localCameraStream.addTrack(freshAudio);
          }
          await this.replaceAllOutboundTracks(undefined, freshAudio);
          this.emitLocalPreviewStream();
        }
      } catch {
        this.micEnabled = false;
      }
    } else {
      existingAudio.forEach((t) => {
        t.enabled = enabled;
      });
      for (const entry of this.outboundPeers.values()) {
        if (entry.audioSender?.track) {
          entry.audioSender.track.enabled = enabled;
        }
      }
    }

    this.publishStateOverWs();
    return this.micEnabled;
  }

  public async setCamEnabled(enabled: boolean): Promise<boolean> {
    this.camEnabled = enabled;
    const existingVideo = this.localCameraStream?.getVideoTracks() || [];
    const hasLiveVideo = existingVideo.some((t) => t.readyState === "live");

    if (enabled && !hasLiveVideo && navigator?.mediaDevices?.getUserMedia) {
      try {
        const freshTrack = await acquireCameraTrackWithFallback(this.currentFacingMode);
        if (freshTrack) {
          freshTrack.enabled = true;
          if (!this.localCameraStream) {
            this.localCameraStream = new MediaStream([freshTrack]);
          } else {
            existingVideo.forEach((old) => {
              this.localCameraStream?.removeTrack(old);
              try {
                old.stop();
              } catch (_) {
                // INTENTIONAL: Old video track teardown on camera toggle.
              }
            });
            this.localCameraStream.addTrack(freshTrack);
          }
          if (!this.screenVideoTrack) {
            await this.replaceAllOutboundVideoTracks(freshTrack);
          }
          this.emitLocalPreviewStream();
        } else {
          this.camEnabled = false;
        }
      } catch {
        this.camEnabled = false;
      }
    } else {
      existingVideo.forEach((t) => {
        t.enabled = enabled;
      });
      for (const entry of this.outboundPeers.values()) {
        if (!this.screenVideoTrack && entry.videoSender?.track) {
          entry.videoSender.track.enabled = enabled;
        }
      }
    }

    this.publishStateOverWs();
    return this.camEnabled;
  }

  public async flipCamera(): Promise<boolean> {
    if (!this.localCameraStream) return false;
    const prevFacing = this.currentFacingMode;
    const nextFacing = prevFacing === "user" ? "environment" : "user";

    // Stop existing camera tracks BEFORE opening the opposite lens (required by Android Camera2 HAL)
    const oldTracks = this.localCameraStream.getVideoTracks();
    oldTracks.forEach((t) => {
      this.localCameraStream?.removeTrack(t);
      try {
        t.stop();
      } catch (_) {
        // INTENTIONAL: Previous camera track teardown before camera switch.
      }
    });

    const newTrack = await acquireCameraTrackWithFallback(nextFacing);
    if (!newTrack) {
      // Restore previous camera if secondary camera is unavailable
      if (this.camEnabled) {
        const restored = await acquireCameraTrackWithFallback(prevFacing);
        if (restored && this.localCameraStream) {
          restored.enabled = this.camEnabled;
          this.localCameraStream.addTrack(restored);
          if (!this.screenVideoTrack) {
            await this.replaceAllOutboundVideoTracks(restored);
          }
          this.emitLocalPreviewStream();
        }
      }
      return false;
    }

    newTrack.enabled = this.camEnabled;
    this.localCameraStream.addTrack(newTrack);
    this.currentFacingMode = nextFacing;

    if (!this.screenVideoTrack) {
      await this.replaceAllOutboundVideoTracks(newTrack);
    }
    this.emitLocalPreviewStream();
    return true;
  }

  public async setScreenShareTrack(track: MediaStreamTrack | null): Promise<void> {
    this.screenVideoTrack = track;
    const targetTrack = this.getOutboundVideoTrack();
    await this.replaceAllOutboundVideoTracks(targetTrack);
    this.emitLocalPreviewStream();
    this.publishStateOverWs();
  }

  private async replaceAllOutboundVideoTracks(track: MediaStreamTrack | null): Promise<void> {
    await this.replaceAllOutboundTracks(track, undefined);
  }

  private async applyOutboundVideoBitrate(
    sender: RTCRtpSender | null,
    preferredQuality: "high" | "medium" | "low"
  ) {
    if (!sender) return;
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = qualityToMaxBitrate(preferredQuality);
      await sender.setParameters(params).catch((err) => {
        logWarn("battle.media.setParameters", err);
      });
    } catch (err) {
      logWarn("battle.media.setParameters", err);
    }
  }

  private async renegotiateOutboundPeer(entry: {
    pc: RTCPeerConnection;
    targetConnId: string;
    renegotiateQueued: boolean;
  }) {
    if (this.disposed || !this.mySlot) return;
    if (entry.pc.signalingState !== "stable") {
      entry.renegotiateQueued = true;
      return;
    }
    entry.renegotiateQueued = false;
    try {
      const offer = await entry.pc.createOffer();
      await entry.pc.setLocalDescription(offer);
      this.devLog("sending renegotiation offer", { toConnId: entry.targetConnId });
      this.wsClient.sendRtcSignal({
        toConnId: entry.targetConnId,
        targetSlot: this.mySlot,
        signalType: "offer",
        direction: "out",
        payload: {
          sdp: entry.pc.localDescription?.sdp || offer.sdp,
          type: entry.pc.localDescription?.type || offer.type,
        },
      });
    } catch (err) {
      this.devLog("renegotiation offer error", {
        toConnId: entry.targetConnId,
        error: String((err as any)?.message || err),
      });
    }
  }

  private async replaceAllOutboundTracks(
    videoTrack: MediaStreamTrack | null | undefined,
    audioTrack: MediaStreamTrack | null | undefined
  ): Promise<void> {
    const ops: Promise<void>[] = [];
    for (const entry of this.outboundPeers.values()) {
      let needsRenegotiation = false;
      if (videoTrack !== undefined) {
        if (entry.videoSender) {
          ops.push(
            entry.videoSender.replaceTrack(videoTrack).catch((err) => {
              logWarn("battle.media.replaceTrack", err);
            })
          );
        } else if (videoTrack) {
          try {
            if (!entry.stream.getTracks().some((t) => t.id === videoTrack.id)) {
              entry.stream.addTrack(videoTrack);
            }
            entry.videoSender = entry.pc.addTrack(videoTrack, entry.stream);
            needsRenegotiation = true;
          } catch (err) {
            logWarn("battle.media.addTrack", err);
          }
        }
      }
      if (audioTrack !== undefined) {
        if (entry.audioSender) {
          ops.push(
            entry.audioSender.replaceTrack(audioTrack).catch((err) => {
              logWarn("battle.media.replaceTrack", err);
            })
          );
        } else if (audioTrack) {
          try {
            if (!entry.stream.getTracks().some((t) => t.id === audioTrack.id)) {
              entry.stream.addTrack(audioTrack);
            }
            entry.audioSender = entry.pc.addTrack(audioTrack, entry.stream);
            needsRenegotiation = true;
          } catch (err) {
            logWarn("battle.media.addTrack", err);
          }
        }
      }
      if (needsRenegotiation) {
        ops.push(this.renegotiateOutboundPeer(entry));
      }
    }
    await Promise.all(ops);
  }

  public setViewerQuality(quality: StreamQualitySetting): void {
    this.viewerQuality = quality;
    const pref = qualityToPref(quality);
    if (this.lastPublishers.A?.publishing && this.mySlot !== "A") {
      this.wsClient.subscribeStream("A", pref);
    }
    if (this.lastPublishers.B?.publishing && this.mySlot !== "B") {
      this.wsClient.subscribeStream("B", pref);
    }
  }

  private requestSlotSubscribe(slot: "A" | "B", publisherConnId: string) {
    const now = Date.now();
    const pending = this.pendingSubscribes.get(slot);
    if (pending && pending.publisherConnId === publisherConnId && now - pending.sentAtMs < 6500) {
      return;
    }
    const lastReq = this.subscribeCooldown.get(slot) || 0;
    if (now - lastReq < 2200) return;

    this.subscribeCooldown.set(slot, now);
    this.pendingSubscribes.set(slot, { publisherConnId, sentAtMs: now });
    this.devLog("requestSlotSubscribe", { slot, publisherConnId });
    this.callbacks.onSlotStatus?.(slot, "connecting");
    this.wsClient.subscribeStream(slot, qualityToPref(this.viewerQuality));
  }

  public handlePublishersSnapshot(publishers: RoomPublishersState): void {
    this.lastPublishers = publishers;
    if (this.disposed) return;

    const slots: Array<"A" | "B"> = ["A", "B"];
    for (const slot of slots) {
      if (this.mySlot === slot) continue;

      const pub = publishers[slot];
      const existing = this.inboundPeers.get(slot);

      if (!pub || !pub.publishing) {
        this.pendingSubscribes.delete(slot);
        this.subscribeCooldown.delete(slot);
        if (existing) {
          try {
            existing.pc.close();
          } catch (_) {
            // INTENTIONAL: Close previous inbound PeerConnection before replacing slot publisher.
          }
          this.inboundPeers.delete(slot);
          this.clearIceCachePrefix(this.seenInboundIce, `${slot}:`);
        }
        this.callbacks.onSlotStream?.(slot, null);
        this.callbacks.onSlotStatus?.(slot, "offline");
        continue;
      }

      if (existing && existing.publisherConnId !== pub.connId) {
        this.devLog("publisher connId changed; resetting inbound peer", {
          slot,
          oldConnId: existing.publisherConnId,
          newConnId: pub.connId,
        });
        this.pendingSubscribes.delete(slot);
        this.subscribeCooldown.delete(slot);
        try {
          existing.pc.close();
        } catch (_) {
          // INTENTIONAL: Close inbound PeerConnection when publisher leaves stage.
        }
        this.inboundPeers.delete(slot);
        this.clearIceCachePrefix(this.seenInboundIce, `${slot}:${existing.publisherConnId}`);
      }

      const current = this.inboundPeers.get(slot);
      if (!current) {
        this.requestSlotSubscribe(slot, pub.connId);
      } else if (
        current.pc.connectionState === "failed" ||
        current.pc.connectionState === "closed"
      ) {
        this.pendingSubscribes.delete(slot);
        this.subscribeCooldown.delete(slot);
        try {
          current.pc.close();
        } catch (_) {
          // INTENTIONAL: Close failed/closed inbound PeerConnection before re-subscribing.
        }
        this.inboundPeers.delete(slot);
        this.requestSlotSubscribe(slot, pub.connId);
      }
    }
  }

  public handleSfuProducersUpdate(): void {}

  public handleRtcPublisherUnavailable(targetSlot: "A" | "B"): void {
    this.pendingSubscribes.delete(targetSlot);
    this.subscribeCooldown.delete(targetSlot);
    if (!this.inboundPeers.has(targetSlot) && !this.lastPublishers[targetSlot]?.publishing) {
      this.callbacks.onSlotStatus?.(targetSlot, "offline");
    }
  }

  public handleRtcViewerJoin(evt: {
    viewerConnId: string;
    viewerUid: string;
    viewerRole: RoomRole;
    targetSlot: "A" | "B";
    preferredQuality: "high" | "medium" | "low";
  }): void {
    if (!this.mySlot || evt.targetSlot !== this.mySlot) return;
    if (evt.viewerConnId === this.wsClient.getConnectionId()) return;

    // Buffer viewer joins that arrive while local camera/mic is still starting
    if (!this.isPublishing) {
      this.pendingViewerJoins.set(evt.viewerConnId, evt);
      return;
    }

    if (
      !this.outboundPeers.has(evt.viewerConnId) &&
      this.outboundPeers.size >= this.maxDirectPeers
    ) {
      return;
    }

    const prev = this.outboundPeers.get(evt.viewerConnId);
    if (prev) {
      const pcState = prev.pc.connectionState;
      const iceState = prev.pc.iceConnectionState;
      const ageMs = Date.now() - prev.createdAtMs;

      // Never destroy an active in-flight offer or already-connected peer on duplicate join signals
      if (pcState !== "failed" && pcState !== "closed") {
        if (prev.pc.signalingState === "have-local-offer" && ageMs < 6500) {
          this.devLog("ignoring duplicate rtc_viewer_join while offer in flight", {
            viewerConnId: evt.viewerConnId,
            ageMs,
          });
          return;
        }
        if (pcState === "connected" || iceState === "connected" || iceState === "completed") {
          if (prev.preferredQuality !== evt.preferredQuality) {
            prev.preferredQuality = evt.preferredQuality;
            void this.applyOutboundVideoBitrate(prev.videoSender, evt.preferredQuality);
          }
          this.devLog("reusing live outbound peer for rtc_viewer_join", {
            viewerConnId: evt.viewerConnId,
          });
          return;
        }
        if (ageMs < 5500) {
          this.devLog("ignoring duplicate rtc_viewer_join during fresh ICE negotiation", {
            viewerConnId: evt.viewerConnId,
            ageMs,
          });
          return;
        }
      }

      try {
        prev.pc.close();
      } catch (_) {
        // INTENTIONAL: Close previous outbound PeerConnection before rebuilding viewer peer.
      }
      this.outboundPeers.delete(evt.viewerConnId);
      this.seenOutboundIce.delete(evt.viewerConnId);
    }

    void this.createOutboundPeerOffer(
      evt.viewerConnId,
      evt.preferredQuality,
      evt.viewerRole === "spectator" || evt.viewerRole === "judge" || evt.viewerRole === "admin"
    );
  }

  public handleRtcViewerLeave(evt: { viewerConnId: string }): void {
    const entry = this.outboundPeers.get(evt.viewerConnId);
    if (entry) {
      try {
        entry.pc.close();
      } catch (_) {
        // INTENTIONAL: Close outbound PeerConnection after failed offer creation.
      }
      this.outboundPeers.delete(evt.viewerConnId);
      this.seenOutboundIce.delete(evt.viewerConnId);
    }
  }

  public handlePeerDisconnected(evt: { connId: string }): void {
    this.handleRtcViewerLeave({ viewerConnId: evt.connId });
    for (const [slot, entry] of this.inboundPeers.entries()) {
      if (entry.publisherConnId === evt.connId) {
        this.pendingSubscribes.delete(slot);
        this.subscribeCooldown.delete(slot);
        try {
          entry.pc.close();
        } catch (_) {
          // INTENTIONAL: Close inbound PeerConnection when publisher becomes unavailable.
        }
        this.inboundPeers.delete(slot);
        this.clearIceCachePrefix(this.seenInboundIce, `${slot}:${evt.connId}`);
        this.callbacks.onSlotStream?.(slot, null);
        this.callbacks.onSlotStatus?.(slot, "offline");
      }
    }
  }

  private async createOutboundPeerOffer(
    targetConnId: string,
    preferredQuality: "high" | "medium" | "low",
    isViewer: boolean
  ) {
    if (!this.mySlot || this.disposed) return;

    const pc = this.createPeerConnection();
    const stream = new MediaStream();
    const entry = {
      pc,
      stream,
      isViewer,
      targetConnId,
      preferredQuality,
      pendingIce: [] as RTCIceCandidateInit[],
      remoteSet: false,
      videoSender: null as RTCRtpSender | null,
      audioSender: null as RTCRtpSender | null,
      createdAtMs: Date.now(),
      renegotiateQueued: false,
    };
    this.outboundPeers.set(targetConnId, entry);

    const audioTrack = this.getOutboundAudioTrack();
    const videoTrack = this.getOutboundVideoTrack();

    if (audioTrack) {
      stream.addTrack(audioTrack);
      entry.audioSender = pc.addTrack(audioTrack, stream);
    } else {
      const aTrans = pc.addTransceiver("audio", { direction: "sendonly" });
      entry.audioSender = aTrans.sender;
    }

    if (videoTrack) {
      stream.addTrack(videoTrack);
      entry.videoSender = pc.addTrack(videoTrack, stream);
    } else {
      const vTrans = pc.addTransceiver("video", { direction: "sendonly" });
      entry.videoSender = vTrans.sender;
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.wsClient.sendRtcSignal({
          toConnId: targetConnId,
          targetSlot: this.mySlot,
          signalType: "ice",
          direction: "out",
          payload: event.candidate.toJSON(),
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      this.devLog("outbound iceConnectionState", {
        targetConnId,
        iceState: pc.iceConnectionState,
      });
      if (pc.iceConnectionState === "failed") {
        pc.restartIce?.();
      }
    };

    pc.onconnectionstatechange = () => {
      this.devLog("outbound connectionState", {
        targetConnId,
        state: pc.connectionState,
      });
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (videoTrack && entry.videoSender) {
        await this.applyOutboundVideoBitrate(entry.videoSender, preferredQuality);
      }
      this.devLog("sending outbound offer", {
        targetConnId,
        hasVideo: Boolean(videoTrack),
        hasAudio: Boolean(audioTrack),
      });
      this.wsClient.sendRtcSignal({
        toConnId: targetConnId,
        targetSlot: this.mySlot,
        signalType: "offer",
        direction: "out",
        payload: {
          sdp: pc.localDescription?.sdp || offer.sdp,
          type: pc.localDescription?.type || offer.type,
        },
      });
    } catch (err) {
      console.warn("[BattleMedia] Offer error:", err);
      try {
        pc.close();
      } catch (_) {
        // INTENTIONAL: Close failed/disconnected outbound PeerConnection.
      }
      if (this.outboundPeers.get(targetConnId)?.pc === pc) {
        this.outboundPeers.delete(targetConnId);
      }
    }
  }

  public handleRtcSignal(evt: {
    fromConnId: string;
    fromUid: string;
    fromSlot?: "A" | "B";
    targetSlot?: "A" | "B";
    signalType: "offer" | "answer" | "ice" | "renegotiate";
    direction?: "out" | "in";
    payload: any;
  }): void {
    if (this.disposed) return;

    if (evt.signalType === "answer") {
      const out = this.outboundPeers.get(evt.fromConnId);
      if (!out || !evt.payload?.sdp) return;
      void out.pc
        .setRemoteDescription(new RTCSessionDescription({ type: "answer", sdp: evt.payload.sdp }))
        .then(() => {
          out.remoteSet = true;
          this.devLog("outbound remote answer applied", { fromConnId: evt.fromConnId });
          const queued = out.pendingIce.splice(0);
          queued.forEach((c) =>
            this.addIceSafely(out.pc, this.seenOutboundIce, evt.fromConnId, c)
          );
          if (out.renegotiateQueued) {
            void this.renegotiateOutboundPeer(out);
          }
        })
        .catch((err) => {
          this.devLog("outbound setRemoteDescription answer failed", {
            fromConnId: evt.fromConnId,
            error: String(err?.message || err),
          });
        });
      return;
    }

    if (evt.signalType === "ice") {
      const candidateInit = this.sanitizeCandidateInit(evt.payload);
      if (!candidateInit) return;

      const slot = evt.targetSlot || evt.fromSlot;
      if (evt.direction === "out") {
        if (slot) {
          const inbound = this.inboundPeers.get(slot);
          if (inbound && inbound.publisherConnId === evt.fromConnId) {
            if (inbound.remoteSet) {
              this.addIceSafely(
                inbound.pc,
                this.seenInboundIce,
                `${slot}:${evt.fromConnId}`,
                candidateInit
              );
            } else {
              inbound.pendingIce.push(candidateInit);
            }
          } else {
            const earlyKey = `${slot}:${evt.fromConnId}`;
            const buf = this.earlyInboundIce.get(earlyKey) || [];
            if (buf.length < 48) {
              buf.push(candidateInit);
              this.earlyInboundIce.set(earlyKey, buf);
            }
          }
        }
        return;
      }

      if (evt.direction === "in") {
        const out = this.outboundPeers.get(evt.fromConnId);
        if (out) {
          if (out.remoteSet) {
            this.addIceSafely(out.pc, this.seenOutboundIce, evt.fromConnId, candidateInit);
          } else {
            out.pendingIce.push(candidateInit);
          }
        }
        return;
      }

      if (slot && slot !== this.mySlot) {
        const inbound = this.inboundPeers.get(slot);
        if (inbound && inbound.publisherConnId === evt.fromConnId) {
          if (inbound.remoteSet) {
            this.addIceSafely(
              inbound.pc,
              this.seenInboundIce,
              `${slot}:${evt.fromConnId}`,
              candidateInit
            );
          } else {
            inbound.pendingIce.push(candidateInit);
          }
          return;
        }
      }
      const out = this.outboundPeers.get(evt.fromConnId);
      if (out) {
        if (out.remoteSet) {
          this.addIceSafely(out.pc, this.seenOutboundIce, evt.fromConnId, candidateInit);
        } else {
          out.pendingIce.push(candidateInit);
        }
      }
      return;
    }

    if (evt.signalType === "offer" && evt.payload?.sdp) {
      const slot = evt.targetSlot || evt.fromSlot;
      if (!slot || slot === this.mySlot) return;
      void this.acceptInboundOffer(slot, evt.fromConnId, evt.payload.sdp);
    }
  }

  private async acceptInboundOffer(slot: "A" | "B", publisherConnId: string, offerSdp: string) {
    this.pendingSubscribes.delete(slot);

    const prev = this.inboundPeers.get(slot);
    // Reuse existing PeerConnection for same-publisher renegotiations (camera/screen/audio updates)
    if (
      prev &&
      prev.publisherConnId === publisherConnId &&
      prev.pc.signalingState !== "closed" &&
      prev.pc.connectionState !== "closed" &&
      prev.pc.connectionState !== "failed"
    ) {
      try {
        this.devLog("accepting same-publisher renegotiation offer", { slot, publisherConnId });
        prev.remoteSet = false;
        await prev.pc.setRemoteDescription(
          new RTCSessionDescription({ type: "offer", sdp: offerSdp })
        );
        prev.remoteSet = true;
        const queued = prev.pendingIce.splice(0);
        queued.forEach((c) =>
          this.addIceSafely(prev.pc, this.seenInboundIce, `${slot}:${publisherConnId}`, c)
        );
        const answer = await prev.pc.createAnswer();
        await prev.pc.setLocalDescription(answer);
        this.wsClient.sendRtcSignal({
          toConnId: publisherConnId,
          targetSlot: slot,
          signalType: "answer",
          direction: "in",
          payload: {
            sdp: prev.pc.localDescription?.sdp || answer.sdp,
            type: prev.pc.localDescription?.type || answer.type,
          },
        });
        return;
      } catch (err) {
        this.devLog("renegotiation reuse failed; rebuilding inbound PC", {
          slot,
          error: String((err as any)?.message || err),
        });
      }
    }

    if (prev) {
      try {
        prev.pc.close();
      } catch (_) {
        // INTENTIONAL: Close previous inbound PeerConnection before replacing subscription.
      }
      this.inboundPeers.delete(slot);
      this.clearIceCachePrefix(this.seenInboundIce, `${slot}:${prev.publisherConnId}`);
    }

    const pc = this.createPeerConnection();
    const stream = new MediaStream();
    const earlyKey = `${slot}:${publisherConnId}`;
    const preBufferedIce = this.earlyInboundIce.get(earlyKey) || [];
    this.earlyInboundIce.delete(earlyKey);

    const inbound = {
      pc,
      publisherConnId,
      stream,
      pendingIce: preBufferedIce,
      remoteSet: false,
      subscribedAtMs: Date.now(),
    };
    this.inboundPeers.set(slot, inbound);

    const emitFreshRemoteStream = () => {
      if (this.disposed || this.inboundPeers.get(slot)?.pc !== pc) return;
      const liveTracks = inbound.stream.getTracks().filter((t) => t.readyState !== "ended");
      const fresh = new MediaStream(liveTracks);
      inbound.stream = fresh;
      this.callbacks.onSlotStream?.(slot, liveTracks.length > 0 ? fresh : null);
      if (liveTracks.length > 0) {
        this.callbacks.onSlotStatus?.(slot, "live");
      }
    };

    pc.ontrack = (event) => {
      const track = event.track;
      this.devLog("inbound ontrack", {
        slot,
        publisherConnId,
        kind: track.kind,
        readyState: track.readyState,
        muted: track.muted,
      });

      inbound.stream.getTracks().forEach((existingTrack) => {
        if (existingTrack.kind === track.kind && existingTrack.id !== track.id) {
          try {
            inbound.stream.removeTrack(existingTrack);
          } catch (_) {
            // INTENTIONAL: Best-effort stale track cleanup on inbound stream.
          }
        }
      });

      if (!inbound.stream.getTracks().some((t) => t.id === track.id)) {
        inbound.stream.addTrack(track);
      }

      if (event.streams && event.streams[0]) {
        event.streams[0].getTracks().forEach((stTrack) => {
          if (!inbound.stream.getTracks().some((t) => t.id === stTrack.id)) {
            inbound.stream.addTrack(stTrack);
          }
        });
      }

      emitFreshRemoteStream();

      if (!this.attachedRemoteTracks.has(track)) {
        this.attachedRemoteTracks.add(track);
        track.addEventListener("unmute", () => {
          this.devLog("remote track unmuted", { slot, kind: track.kind });
          emitFreshRemoteStream();
        });
        track.addEventListener("ended", () => {
          this.devLog("remote track ended", { slot, kind: track.kind });
          emitFreshRemoteStream();
        });
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.wsClient.sendRtcSignal({
          toConnId: publisherConnId,
          targetSlot: slot,
          signalType: "ice",
          direction: "in",
          payload: event.candidate.toJSON(),
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      this.devLog("inbound iceConnectionState", {
        slot,
        publisherConnId,
        iceState: pc.iceConnectionState,
      });
      if (pc.iceConnectionState === "failed") {
        pc.restartIce?.();
      } else if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") {
        this.callbacks.onSlotStatus?.(slot, "live");
      }
    };

    pc.onconnectionstatechange = () => {
      this.devLog("inbound connectionState", {
        slot,
        publisherConnId,
        state: pc.connectionState,
      });
      if (pc.connectionState === "connected") {
        this.callbacks.onSlotStatus?.(slot, "live");
      } else if (pc.connectionState === "disconnected") {
        this.callbacks.onSlotStatus?.(slot, "buffering");
      } else if (pc.connectionState === "failed") {
        this.callbacks.onSlotStatus?.(slot, "reconnecting");
        this.pendingSubscribes.delete(slot);
        this.subscribeCooldown.delete(slot);
        const pub = this.lastPublishers[slot];
        if (pub?.publishing) {
          setTimeout(() => {
            if (!this.disposed && this.lastPublishers[slot]?.publishing) {
              this.requestSlotSubscribe(slot, this.lastPublishers[slot]!.connId);
            }
          }, 1200);
        }
      }
    };

    try {
      await pc.setRemoteDescription(new RTCSessionDescription({ type: "offer", sdp: offerSdp }));
      inbound.remoteSet = true;
      const queued = inbound.pendingIce.splice(0);
      queued.forEach((c) =>
        this.addIceSafely(pc, this.seenInboundIce, `${slot}:${publisherConnId}`, c)
      );

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.devLog("sending inbound answer", { slot, publisherConnId });
      this.wsClient.sendRtcSignal({
        toConnId: publisherConnId,
        targetSlot: slot,
        signalType: "answer",
        direction: "in",
        payload: {
          sdp: pc.localDescription?.sdp || answer.sdp,
          type: pc.localDescription?.type || answer.type,
        },
      });
    } catch (err) {
      console.warn(`[BattleMedia] Accept offer failed for slot ${slot}:`, err);
      this.callbacks.onSlotStatus?.(slot, "reconnecting");
    }
  }

  private startStatsLoop() {
    this.stopStatsLoop();
    this.watchdogTickCount = 0;
    this.statsTimer = setInterval(async () => {
      if (this.disposed) return;
      this.watchdogTickCount += 1;

      if (this.wsClient.isReady()) {
        const myConnId = this.wsClient.getConnectionId();
        if (this.isPublishing && this.mySlot) {
          const myPub = this.lastPublishers[this.mySlot];
          if (!myPub?.publishing || (myConnId && myPub.connId !== myConnId)) {
            this.publishStateOverWs();
          }
        }

        if (this.watchdogTickCount % 2 === 0) {
          const missingPub =
            (this.mySlot !== "A" && !this.lastPublishers.A?.publishing) ||
            (this.mySlot !== "B" && !this.lastPublishers.B?.publishing);
          if (missingPub) {
            this.wsClient.requestRoomSync();
          }
        }

        const slots: Array<"A" | "B"> = ["A", "B"];
        for (const slot of slots) {
          if (slot === this.mySlot) continue;
          const pub = this.lastPublishers[slot];
          if (!pub?.publishing) continue;

          const inbound = this.inboundPeers.get(slot);
          if (!inbound) {
            this.requestSlotSubscribe(slot, pub.connId);
          } else {
            const ageMs = Date.now() - inbound.subscribedAtMs;
            const pcState = inbound.pc.connectionState;
            const iceState = inbound.pc.iceConnectionState;
            const isConnected =
              pcState === "connected" ||
              iceState === "connected" ||
              iceState === "completed";
            const isStalled =
              pcState === "failed" ||
              pcState === "closed" ||
              (ageMs > 12000 && !isConnected && iceState !== "checking") ||
              (ageMs > 20000 && !isConnected);

            if (isStalled) {
              this.devLog("recovering stalled inbound peer", {
                slot,
                ageMs,
                pcState,
                iceState,
              });
              this.pendingSubscribes.delete(slot);
              this.subscribeCooldown.delete(slot);
              try {
                inbound.pc.close();
              } catch (_) {
                // INTENTIONAL: Close stalled inbound PeerConnection before reconnect.
              }
              this.inboundPeers.delete(slot);
              this.callbacks.onSlotStatus?.(slot, "reconnecting");
              this.requestSlotSubscribe(slot, pub.connId);
            }
          }
        }
      }

      for (const [slot, entry] of this.inboundPeers.entries()) {
        try {
          const stats = await entry.pc.getStats();
          stats.forEach((report: any) => {
            if (
              report.type === "inbound-rtp" &&
              report.kind === "video" &&
              report.frameWidth > 0 &&
              report.frameHeight > 0
            ) {
              this.callbacks.onSlotMetrics?.(slot, {
                width: Number(report.frameWidth),
                height: Number(report.frameHeight),
                fps: report.framesPerSecond ? Math.round(report.framesPerSecond) : undefined,
              });
            }
          });
        } catch (_) {
          // INTENTIONAL: Best-effort periodic inbound RTP stats poll; retried on next tick.
        }
      }

      const firstEntry =
        this.outboundPeers.values().next().value ||
        this.inboundPeers.values().next().value;
      if (!firstEntry) return;
      try {
        const stats = await firstEntry.pc.getStats();
        let rttMs = 0;
        let packetsLost = 0;
        stats.forEach((report: any) => {
          if (report.type === "candidate-pair" && report.state === "succeeded" && report.currentRoundTripTime) {
            rttMs = report.currentRoundTripTime * 1000;
          }
          if (report.type === "remote-inbound-rtp" && typeof report.packetsLost === "number") {
            packetsLost += report.packetsLost;
          }
        });
        let q: BattleNetworkQuality = "good";
        if (rttMs > 0 && rttMs < 130 && packetsLost < 10) q = "excellent";
        else if (rttMs > 320 || packetsLost > 40) q = "poor";
        if (q !== this.networkQuality) {
          this.networkQuality = q;
          this.callbacks.onNetworkQuality?.(q);
          this.publishStateOverWs();
        }
      } catch (_) {
        // INTENTIONAL: Best-effort periodic network-quality stats poll; retried on next tick.
      }
    }, 2500);
  }

  private stopStatsLoop() {
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }

  public async cleanup(): Promise<void> {
    this.disposed = true;
    this.pendingSubscribes.clear();
    this.subscribeCooldown.clear();
    this.earlyInboundIce.clear();
    this.pendingViewerJoins.clear();
    await this.stopStageMedia();
    for (const [slot, entry] of this.inboundPeers) {
      try {
        entry.pc.close();
      } catch (_) {
        // INTENTIONAL: Close inbound PeerConnection during adapter stop.
      }
      this.inboundPeers.delete(slot);
    }
    this.seenInboundIce.clear();
    this.seenOutboundIce.clear();
  }
}

/**
 * Self-Hosted mediasoup SFU Media Controller
 * Activated automatically when server verifies mediasoup worker binary & UDP host config (`mode === "mediasoup_sfu"`).
 */
class MediasoupSfuMediaController implements BattleMediaController {
  public readonly mode = "mediasoup_sfu" as const;

  private disposed = false;
  private device: Device | null = null;
  private sendTransport: mediasoupTypes.Transport | null = null;
  private recvTransport: mediasoupTypes.Transport | null = null;
  private audioProducer: mediasoupTypes.Producer | null = null;
  private videoProducer: mediasoupTypes.Producer | null = null;
  private lastKnownConnId: string | null = null;
  private syncInFlight = false;
  private syncNeedsRerun = false;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private attachedRemoteTracks = new WeakSet<MediaStreamTrack>();
  private consumersByProducer = new Map<
    string,
    { consumer: mediasoupTypes.Consumer; slot: "A" | "B"; track: MediaStreamTrack }
  >();
  private slotStreams: Record<"A" | "B", MediaStream> = {
    A: new MediaStream(),
    B: new MediaStream(),
  };

  private localCameraStream: MediaStream | null = null;
  private screenVideoTrack: MediaStreamTrack | null = null;
  private currentFacingMode: "user" | "environment" = "user";
  private micEnabled = true;
  private camEnabled = true;
  private isPublishing = false;
  private viewerQuality: StreamQualitySetting = "auto";
  private knownProducers: SfuProducerSummary[] = [];

  constructor(
    private readonly config: BattleMediaConfig,
    private readonly mySlot: "A" | "B" | undefined,
    private readonly wsClient: BattleRealtimeClient,
    private readonly callbacks: BattleMediaCallbacks
  ) {}

  private devLog(msg: string, data?: Record<string, any>) {
    if (isDevEnv()) {
      console.debug(`[BattleMedia:SFU][role=${this.config.role}][slot=${this.mySlot || "viewer"}] ${msg}`, data || "");
    }
  }

  private async ensureDeviceAndRecvTransport() {
    if (this.disposed) return;
    const currentConnId = this.wsClient.getConnectionId();
    if (this.lastKnownConnId && currentConnId && this.lastKnownConnId !== currentConnId) {
      this.teardownTransportsForNewSession();
    }
    if (currentConnId) {
      this.lastKnownConnId = currentConnId;
    }

    if (this.device && this.device.loaded && this.recvTransport && !this.recvTransport.closed) {
      return;
    }

    if (!this.device || !this.device.loaded) {
      const rtpCapabilities = await this.wsClient.sfuRequest<mediasoupTypes.RtpCapabilities>(
        "getRouterRtpCapabilities"
      );
      const device = new Device();
      await device.load({ routerRtpCapabilities: rtpCapabilities });
      this.device = device;
    }

    const params = await this.wsClient.sfuRequest<any>("createTransport", { direction: "recv" });
    const recvTransport = this.device.createRecvTransport({
      ...params,
      iceServers: this.config.iceServers,
    });
    this.devLog("recvTransport created", { transportId: recvTransport.id });

    recvTransport.on("connect", ({ dtlsParameters }, callback, errback) => {
      this.wsClient
        .sfuRequest("connectTransport", {
          transportId: recvTransport.id,
          dtlsParameters,
        })
        .then(() => {
          this.devLog("recvTransport connected", { transportId: recvTransport.id });
          callback();
        })
        .catch((err) => {
          console.error("[MediasoupSFU] recvTransport DTLS connect failed:", err?.message || err);
          errback(err);
        });
    });

    recvTransport.on("connectionstatechange", (state) => {
      this.devLog("recvTransport connectionstatechange", { state });
      if (state === "connected") {
        for (const entry of this.consumersByProducer.values()) {
          this.callbacks.onSlotStatus?.(entry.slot, "live");
        }
      } else if (state === "failed" || state === "disconnected") {
        console.warn("[MediasoupSFU] recvTransport connection degraded:", { state });
        if (this.mySlot !== "A") this.callbacks.onSlotStatus?.("A", "reconnecting");
        if (this.mySlot !== "B") this.callbacks.onSlotStatus?.("B", "reconnecting");
      }
    });

    this.recvTransport = recvTransport;
  }

  private async ensureSendTransport() {
    await this.ensureDeviceAndRecvTransport();
    if (this.sendTransport && !this.sendTransport.closed) return;
    if (!this.device) throw new Error("SFU device unavailable");

    const params = await this.wsClient.sfuRequest<any>("createTransport", { direction: "send" });
    const sendTransport = this.device.createSendTransport({
      ...params,
      iceServers: this.config.iceServers,
    });
    this.devLog("sendTransport created", { transportId: sendTransport.id });

    sendTransport.on("connect", ({ dtlsParameters }, callback, errback) => {
      this.wsClient
        .sfuRequest("connectTransport", {
          transportId: sendTransport.id,
          dtlsParameters,
        })
        .then(() => {
          this.devLog("sendTransport connected", { transportId: sendTransport.id });
          callback();
        })
        .catch((err) => {
          console.error("[MediasoupSFU] sendTransport DTLS connect failed:", err?.message || err);
          errback(err);
        });
    });

    sendTransport.on("produce", ({ kind, rtpParameters, appData }, callback, errback) => {
      this.wsClient
        .sfuRequest<{ id: string }>("produce", {
          transportId: sendTransport.id,
          kind,
          rtpParameters,
          source: appData?.source || (kind === "audio" ? "microphone" : "camera"),
        })
        .then(({ id }) => {
          this.devLog("local producer created", { producerId: id, kind });
          callback({ id });
        })
        .catch((err) => {
          console.error("[MediasoupSFU] sendTransport produce failed:", {
            kind,
            error: err?.message || String(err),
          });
          errback(err);
        });
    });

    sendTransport.on("connectionstatechange", (state) => {
      this.devLog("sendTransport connectionstatechange", { state });
      if (state === "failed" || state === "disconnected") {
        console.warn("[MediasoupSFU] sendTransport connection degraded:", { state });
      }
    });

    this.sendTransport = sendTransport;
  }

  private async publishActiveTracksToSendTransport() {
    if (!this.sendTransport || this.sendTransport.closed) return;
    const aTrack = this.localCameraStream?.getAudioTracks()[0];
    if (aTrack && (!this.audioProducer || this.audioProducer.closed)) {
      this.audioProducer = await this.sendTransport.produce({
        track: aTrack,
        appData: { source: "microphone" },
      });
      if (!this.micEnabled) {
        this.audioProducer.pause();
      }
    }

    const vTrack =
      (this.screenVideoTrack && this.screenVideoTrack.readyState === "live"
        ? this.screenVideoTrack
        : this.localCameraStream?.getVideoTracks()[0]) || null;
    if (vTrack && (!this.videoProducer || this.videoProducer.closed)) {
      this.videoProducer = await this.sendTransport.produce({
        track: vTrack,
        encodings: [
          { rid: "r0", maxBitrate: 350_000, scalabilityMode: "S1T3" },
          { rid: "r1", maxBitrate: 900_000, scalabilityMode: "S1T3" },
          { rid: "r2", maxBitrate: 2_200_000, scalabilityMode: "S1T3" },
        ],
        codecOptions: { videoGoogleStartBitrate: 1000 },
        appData: { source: this.screenVideoTrack ? "screen" : "camera" },
      });
      if (!this.camEnabled && !this.screenVideoTrack) {
        this.videoProducer.pause();
      }
    }
  }

  private teardownTransportsForNewSession() {
    this.devLog("tearing down stale SFU transports for reconnected session");
    for (const entry of this.consumersByProducer.values()) {
      try {
        entry.consumer.close();
      } catch (_) {
        // INTENTIONAL: Consumer close during SFU adapter disposal.
      }
    }
    this.consumersByProducer.clear();
    this.slotStreams = { A: new MediaStream(), B: new MediaStream() };
    if (this.mySlot !== "A") this.callbacks.onSlotStream?.("A", null);
    if (this.mySlot !== "B") this.callbacks.onSlotStream?.("B", null);

    try {
      this.audioProducer?.close();
    } catch (_) {
      // INTENTIONAL: Audio producer close during SFU adapter disposal.
    }
    try {
      this.videoProducer?.close();
    } catch (_) {
      // INTENTIONAL: Video producer close during SFU adapter disposal.
    }
    this.audioProducer = null;
    this.videoProducer = null;

    try {
      this.recvTransport?.close();
    } catch (_) {
      // INTENTIONAL: Receive transport close during SFU adapter disposal.
    }
    this.recvTransport = null;

    try {
      this.sendTransport?.close();
    } catch (_) {
      // INTENTIONAL: Send transport close during SFU adapter disposal.
    }
    this.sendTransport = null;
  }

  private emitLocalPreviewStream() {
    const tracks: MediaStreamTrack[] = [];
    const vTrack =
      (this.screenVideoTrack && this.screenVideoTrack.readyState === "live"
        ? this.screenVideoTrack
        : this.localCameraStream?.getVideoTracks()[0]) || null;
    const aTrack = this.localCameraStream?.getAudioTracks()[0] || null;
    if (vTrack) tracks.push(vTrack);
    if (aTrack) tracks.push(aTrack);
    this.callbacks.onLocalStream?.(tracks.length > 0 ? new MediaStream(tracks) : null);

    if (this.mySlot && vTrack) {
      const s = vTrack.getSettings?.();
      if (s?.width && s?.height) {
        this.callbacks.onSlotMetrics?.(this.mySlot, {
          width: s.width,
          height: s.height,
          fps: s.frameRate ? Math.round(s.frameRate) : undefined,
        });
      }
    }
  }

  private async syncStagePublishing(): Promise<boolean> {
    if (this.disposed || !this.isPublishing || !this.mySlot || !this.localCameraStream) {
      return false;
    }
    if (!this.wsClient.isReady()) {
      return false;
    }
    await this.ensureSendTransport();
    await this.publishActiveTracksToSendTransport();
    this.wsClient.updatePublisherState({
      publishing: true,
      micActive: this.micEnabled,
      camActive: this.camEnabled,
      screenSharing: Boolean(this.screenVideoTrack),
      networkQuality: "good",
    });
    return true;
  }

  public async startStageMedia(
    audioOnlyFallback = false
  ): Promise<{ ok: boolean; camActive: boolean; micActive: boolean }> {
    if (!this.mySlot || this.disposed) return { ok: false, camActive: false, micActive: false };

    const prevAudioPid = this.audioProducer?.id;
    const prevVideoPid = this.videoProducer?.id;
    try {
      this.audioProducer?.close();
    } catch (_) {
      // INTENTIONAL: Audio producer close when stopping stage media.
    }
    try {
      this.videoProducer?.close();
    } catch (_) {
      // INTENTIONAL: Video producer close when stopping stage media.
    }
    this.audioProducer = null;
    this.videoProducer = null;
    if (this.wsClient.isReady()) {
      if (prevAudioPid) {
        void this.wsClient.sfuRequest("closeProducer", { producerId: prevAudioPid }).catch((err) => {
          logWarn("battle.media.sfuRequest", err);
        });
      }
      if (prevVideoPid) {
        void this.wsClient.sfuRequest("closeProducer", { producerId: prevVideoPid }).catch((err) => {
          logWarn("battle.media.sfuRequest", err);
        });
      }
    }

    if (this.localCameraStream) {
      this.localCameraStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch (_) {
          // INTENTIONAL: Local camera track stop when leaving stage.
        }
      });
      this.localCameraStream = null;
    }
    mobilePermissionService.releaseActiveStream();

    let acquiredStream: MediaStream | null = null;
    let camActive = false;
    if (!audioOnlyFallback) {
      const videoRes = await mobilePermissionService.acquireCallMediaStream({ video: true, audio: true });
      if (videoRes.success && videoRes.stream) {
        acquiredStream = videoRes.stream;
        camActive = videoRes.stream.getVideoTracks().length > 0;
        this.callbacks.onLocalMediaError?.("none");
      } else {
        const audioRes = await mobilePermissionService.acquireCallMediaStream({ video: false, audio: true });
        if (audioRes.success && audioRes.stream) {
          acquiredStream = audioRes.stream;
          this.callbacks.onLocalMediaError?.("camera-denied-audio-only", videoRes.error);
        } else {
          this.callbacks.onLocalMediaError?.(classifyMediaError(videoRes.error || audioRes.error), videoRes.error);
          return { ok: false, camActive: false, micActive: false };
        }
      }
    } else {
      const audioRes = await mobilePermissionService.acquireCallMediaStream({ video: false, audio: true });
      if (audioRes.success && audioRes.stream) {
        acquiredStream = audioRes.stream;
        this.callbacks.onLocalMediaError?.("none");
      } else {
        this.callbacks.onLocalMediaError?.(classifyMediaError(audioRes.error), audioRes.error);
        return { ok: false, camActive: false, micActive: false };
      }
    }

    if (this.disposed) {
      acquiredStream.getTracks().forEach((t) => t.stop());
      return { ok: false, camActive: false, micActive: false };
    }

    this.localCameraStream = acquiredStream;
    this.camEnabled = camActive;
    const micActive = acquiredStream.getAudioTracks().length > 0;
    this.micEnabled = micActive;
    this.isPublishing = true;
    this.emitLocalPreviewStream();

    // Update optimistic publisher state (queued cleanly if WS handshake is still settling)
    this.wsClient.updatePublisherState({
      publishing: true,
      micActive: this.micEnabled,
      camActive: this.camEnabled,
      screenSharing: Boolean(this.screenVideoTrack),
      networkQuality: "good",
    });

    if (this.wsClient.isReady()) {
      try {
        await this.syncStagePublishing();
      } catch (err: any) {
        this.devLog("SFU publish deferred after transient startup error", {
          error: err?.message || String(err),
        });
        this.callbacks.onLocalMediaError?.(
          "unknown",
          err?.message || "Connecting live media router..."
        );
      }
      this.wsClient.requestRoomSync();
      void this.syncConsumers();
    } else {
      this.devLog("wsClient not yet ready; deferring SFU publish until realtime connect");
    }

    this.startSfuStatsLoop();
    return { ok: true, camActive, micActive };
  }

  public async stopStageMedia(): Promise<void> {
    this.isPublishing = false;
    this.stopSfuStatsLoop();
    const audioPid = this.audioProducer?.id;
    const videoPid = this.videoProducer?.id;
    try {
      this.audioProducer?.close();
    } catch (_) {
      // INTENTIONAL: Audio producer close on SFU adapter stop.
    }
    try {
      this.videoProducer?.close();
    } catch (_) {
      // INTENTIONAL: Video producer close on SFU adapter stop.
    }
    this.audioProducer = null;
    this.videoProducer = null;

    if (this.wsClient.isReady()) {
      if (audioPid) {
        void this.wsClient.sfuRequest("closeProducer", { producerId: audioPid }).catch((err) => {
          logWarn("battle.media.sfuRequest", err);
        });
      }
      if (videoPid) {
        void this.wsClient.sfuRequest("closeProducer", { producerId: videoPid }).catch((err) => {
          logWarn("battle.media.sfuRequest", err);
        });
      }
    }

    try {
      this.sendTransport?.close();
    } catch (_) {
      // INTENTIONAL: Send transport close on SFU adapter stop.
    }
    this.sendTransport = null;

    this.localCameraStream?.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch (_) {
        // INTENTIONAL: Local camera track stop on SFU adapter stop.
      }
    });
    this.localCameraStream = null;
    mobilePermissionService.releaseActiveStream();
    this.callbacks.onLocalStream?.(null);
    this.wsClient.updatePublisherState({ publishing: false });
  }

  public async subscribeAsViewer(): Promise<void> {
    if (this.disposed) return;
    if (this.wsClient.isReady()) {
      try {
        await this.ensureDeviceAndRecvTransport();
      } catch (err) {
        this.devLog("subscribeAsViewer init error", { error: String((err as any)?.message || err) });
      }
      this.wsClient.requestRoomSync();
      void this.syncConsumers();
    }
    this.startSfuStatsLoop();
  }

  public onRealtimeReconnected(): void {
    if (this.disposed) return;
    const currentConnId = this.wsClient.getConnectionId();
    this.devLog("onRealtimeReconnected", { currentConnId, prevConnId: this.lastKnownConnId });

    void (async () => {
      try {
        if (currentConnId !== this.lastKnownConnId || !this.recvTransport || this.recvTransport.closed) {
          this.teardownTransportsForNewSession();
        }
        await this.ensureDeviceAndRecvTransport();
        if (this.isPublishing && this.mySlot && this.localCameraStream) {
          await this.syncStagePublishing();
        }
        this.wsClient.requestRoomSync();
        await this.syncConsumers();
      } catch (err) {
        this.devLog("SFU reconnect recovery error", { error: String((err as any)?.message || err) });
      }
    })();
  }

  public handleSfuProducersUpdate(producers: SfuProducerSummary[]): void {
    this.knownProducers = producers;
    void this.syncConsumers();
  }

  private async syncConsumers() {
    if (this.disposed || !this.wsClient.isReady()) return;
    if (this.syncInFlight) {
      this.syncNeedsRerun = true;
      return;
    }

    this.syncInFlight = true;
    try {
      do {
        this.syncNeedsRerun = false;
        try {
          await this.ensureDeviceAndRecvTransport();
        } catch {
          return;
        }
        if (!this.device || !this.recvTransport || this.recvTransport.closed) return;

        const myConnId = this.wsClient.getConnectionId();
        const activeIds = new Set(this.knownProducers.map((p) => p.producerId));

        // Close removed producers cleanly
        for (const [prodId, entry] of this.consumersByProducer.entries()) {
          if (!activeIds.has(prodId)) {
            try {
              entry.consumer.close();
            } catch (_) {
              // INTENTIONAL: Consumer close when remote producer ends.
            }
            this.slotStreams[entry.slot].removeTrack(entry.track);
            this.consumersByProducer.delete(prodId);
            const tracks = this.slotStreams[entry.slot].getTracks().filter((t) => t.readyState !== "ended");
            this.callbacks.onSlotStream?.(
              entry.slot,
              tracks.length > 0 ? new MediaStream(tracks) : null
            );
            if (tracks.length === 0) {
              this.callbacks.onSlotStatus?.(entry.slot, "offline");
            }
          }
        }

        const emitSlot = (slot: "A" | "B") => {
          const liveTracks = this.slotStreams[slot].getTracks().filter((t) => t.readyState !== "ended");
          this.callbacks.onSlotStream?.(slot, liveTracks.length > 0 ? new MediaStream(liveTracks) : null);
          if (liveTracks.length > 0) {
            this.callbacks.onSlotStatus?.(slot, "live");
          }
        };

        for (const prod of this.knownProducers) {
          if (prod.connId === myConnId || prod.slot === this.mySlot) continue;
          if (this.consumersByProducer.has(prod.producerId)) continue;

          this.callbacks.onSlotStatus?.(prod.slot, "connecting");
          try {
            const res = await this.wsClient.sfuRequest<{
              id: string;
              producerId: string;
              kind: "audio" | "video";
              rtpParameters: any;
            }>("consume", {
              transportId: this.recvTransport.id,
              producerId: prod.producerId,
              rtpCapabilities: this.device.rtpCapabilities,
            });

            const consumer = await this.recvTransport.consume({
              id: res.id,
              producerId: res.producerId,
              kind: res.kind,
              rtpParameters: res.rtpParameters,
            });

            await this.wsClient.sfuRequest("resumeConsumer", { consumerId: consumer.id });
            this.devLog("consumer created & resumed", {
              slot: prod.slot,
              producerId: prod.producerId,
              consumerId: consumer.id,
              kind: prod.kind,
            });

            const track = consumer.track;
            // Replace older track of the same kind on this slot
            this.slotStreams[prod.slot].getTracks().forEach((oldTrack) => {
              if (oldTrack.kind === track.kind && oldTrack.id !== track.id) {
                try {
                  this.slotStreams[prod.slot].removeTrack(oldTrack);
                } catch (_) {
                  // INTENTIONAL: Best-effort stale track cleanup on SFU slot stream.
                }
              }
            });

            this.consumersByProducer.set(prod.producerId, { consumer, slot: prod.slot, track });
            this.slotStreams[prod.slot].addTrack(track);
            emitSlot(prod.slot);

            if (!this.attachedRemoteTracks.has(track)) {
              this.attachedRemoteTracks.add(track);
              track.addEventListener("unmute", () => emitSlot(prod.slot));
              track.addEventListener("ended", () => emitSlot(prod.slot));
            }
          } catch (err) {
            console.warn("[MediasoupSFU] consume error:", err);
            this.callbacks.onSlotStatus?.(prod.slot, "reconnecting");
          }
        }
      } while (this.syncNeedsRerun && !this.disposed);
    } finally {
      this.syncInFlight = false;
    }
  }

  private startSfuStatsLoop() {
    this.stopSfuStatsLoop();
    this.statsTimer = setInterval(async () => {
      if (this.disposed) return;

      if (this.wsClient.isReady()) {
        // Recover deferred publish if socket connected after startStageMedia()
        if (this.isPublishing && this.mySlot && this.localCameraStream && (!this.sendTransport || this.sendTransport.closed)) {
          try {
            await this.syncStagePublishing();
          } catch (err) {
            logWarn("battle.media.syncStage", err);
          }
        }

        // Reconcile any unconsumed knownProducers (recovers transient consume errors automatically)
        const myConnId = this.wsClient.getConnectionId();
        const hasMissingConsumer = this.knownProducers.some(
          (p) => p.connId !== myConnId && p.slot !== this.mySlot && !this.consumersByProducer.has(p.producerId)
        );
        if (hasMissingConsumer && !this.syncInFlight) {
          void this.syncConsumers();
        }
      }

      for (const entry of this.consumersByProducer.values()) {
        if (entry.consumer.kind !== "video" || entry.consumer.closed) continue;
        try {
          const stats = await entry.consumer.getStats();
          stats.forEach((report: any) => {
            if (
              report.type === "inbound-rtp" &&
              report.kind === "video" &&
              report.frameWidth > 0 &&
              report.frameHeight > 0
            ) {
              this.callbacks.onSlotMetrics?.(entry.slot, {
                width: Number(report.frameWidth),
                height: Number(report.frameHeight),
                fps: report.framesPerSecond ? Math.round(report.framesPerSecond) : undefined,
              });
            }
          });
        } catch (_) {
          // INTENTIONAL: Best-effort periodic SFU consumer stats poll; retried on next tick.
        }
      }
    }, 2500);
  }

  private stopSfuStatsLoop() {
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }

  public async setMicEnabled(enabled: boolean): Promise<boolean> {
    this.micEnabled = enabled;
    const existingAudio = this.localCameraStream?.getAudioTracks() || [];
    const hasLiveAudio = existingAudio.some((t) => t.readyState === "live");

    if (enabled && !hasLiveAudio && navigator?.mediaDevices?.getUserMedia) {
      try {
        const micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        const freshAudio = micStream.getAudioTracks()[0];
        if (freshAudio) {
          freshAudio.enabled = true;
          if (!this.localCameraStream) {
            this.localCameraStream = new MediaStream([freshAudio]);
          } else {
            existingAudio.forEach((old) => {
              this.localCameraStream?.removeTrack(old);
              try {
                old.stop();
              } catch (_) {
                // INTENTIONAL: Stop stale audio track before replacing mic track.
              }
            });
            this.localCameraStream.addTrack(freshAudio);
          }
          if (this.audioProducer && !this.audioProducer.closed) {
            await this.audioProducer.replaceTrack({ track: freshAudio });
            this.audioProducer.resume();
            if (this.wsClient.isReady()) {
              void this.wsClient.sfuRequest("resumeProducer", { producerId: this.audioProducer.id }).catch((err) => {
                logWarn("battle.media.sfuRequest", err);
              });
            }
          } else if (this.sendTransport && !this.sendTransport.closed) {
            this.audioProducer = await this.sendTransport.produce({
              track: freshAudio,
              appData: { source: "microphone" },
            });
          }
          this.emitLocalPreviewStream();
        }
      } catch {
        this.micEnabled = false;
      }
    } else {
      existingAudio.forEach((t) => {
        t.enabled = enabled;
      });
      if (this.audioProducer && !this.audioProducer.closed) {
        if (enabled) {
          this.audioProducer.resume();
          if (this.wsClient.isReady()) {
            void this.wsClient.sfuRequest("resumeProducer", { producerId: this.audioProducer.id }).catch((err) => {
              logWarn("battle.media.sfuRequest", err);
            });
          }
        } else {
          this.audioProducer.pause();
          if (this.wsClient.isReady()) {
            void this.wsClient.sfuRequest("pauseProducer", { producerId: this.audioProducer.id }).catch((err) => {
              logWarn("battle.media.sfuRequest", err);
            });
          }
        }
      }
    }

    this.wsClient.updatePublisherState({
      publishing: this.isPublishing,
      micActive: this.micEnabled,
      camActive: this.camEnabled,
      screenSharing: Boolean(this.screenVideoTrack),
    });
    return this.micEnabled;
  }

  public async setCamEnabled(enabled: boolean): Promise<boolean> {
    this.camEnabled = enabled;
    const existingVideo = this.localCameraStream?.getVideoTracks() || [];
    const hasLiveVideo = existingVideo.some((t) => t.readyState === "live");

    if (enabled && !hasLiveVideo && navigator?.mediaDevices?.getUserMedia) {
      try {
        const freshTrack = await acquireCameraTrackWithFallback(this.currentFacingMode);
        if (freshTrack) {
          freshTrack.enabled = true;
          if (!this.localCameraStream) {
            this.localCameraStream = new MediaStream([freshTrack]);
          } else {
            existingVideo.forEach((old) => {
              this.localCameraStream?.removeTrack(old);
              try {
                old.stop();
              } catch (_) {
                // INTENTIONAL: Stop stale video track before replacing camera track.
              }
            });
            this.localCameraStream.addTrack(freshTrack);
          }
          if (!this.screenVideoTrack) {
            if (this.videoProducer && !this.videoProducer.closed) {
              await this.videoProducer.replaceTrack({ track: freshTrack });
              this.videoProducer.resume();
              if (this.wsClient.isReady()) {
                void this.wsClient.sfuRequest("resumeProducer", { producerId: this.videoProducer.id }).catch((err) => {
                  logWarn("battle.media.sfuRequest", err);
                });
              }
            } else if (this.sendTransport && !this.sendTransport.closed) {
              this.videoProducer = await this.sendTransport.produce({
                track: freshTrack,
                encodings: [
                  { rid: "r0", maxBitrate: 350_000, scalabilityMode: "S1T3" },
                  { rid: "r1", maxBitrate: 900_000, scalabilityMode: "S1T3" },
                  { rid: "r2", maxBitrate: 2_200_000, scalabilityMode: "S1T3" },
                ],
                codecOptions: { videoGoogleStartBitrate: 1000 },
                appData: { source: "camera" },
              });
            }
          }
          this.emitLocalPreviewStream();
        } else {
          this.camEnabled = false;
        }
      } catch {
        this.camEnabled = false;
      }
    } else {
      existingVideo.forEach((t) => {
        t.enabled = enabled;
      });
      if (!this.screenVideoTrack && this.videoProducer && !this.videoProducer.closed) {
        if (enabled) {
          this.videoProducer.resume();
          if (this.wsClient.isReady()) {
            void this.wsClient.sfuRequest("resumeProducer", { producerId: this.videoProducer.id }).catch((err) => {
              logWarn("battle.media.sfuRequest", err);
            });
          }
        } else {
          this.videoProducer.pause();
          if (this.wsClient.isReady()) {
            void this.wsClient.sfuRequest("pauseProducer", { producerId: this.videoProducer.id }).catch((err) => {
              logWarn("battle.media.sfuRequest", err);
            });
          }
        }
      }
    }

    this.wsClient.updatePublisherState({
      publishing: this.isPublishing,
      micActive: this.micEnabled,
      camActive: this.camEnabled,
      screenSharing: Boolean(this.screenVideoTrack),
    });
    return this.camEnabled;
  }

  public async flipCamera(): Promise<boolean> {
    if (!this.localCameraStream) return false;
    const prevFacing = this.currentFacingMode;
    const nextFacing = prevFacing === "user" ? "environment" : "user";

    // Release active camera track before opening secondary lens on mobile Camera2 hardware
    this.localCameraStream.getVideoTracks().forEach((t) => {
      this.localCameraStream?.removeTrack(t);
      try {
        t.stop();
      } catch (_) {
        // INTENTIONAL: Stop old camera track before SFU camera flip.
      }
    });

    const newTrack = await acquireCameraTrackWithFallback(nextFacing);
    if (!newTrack) {
      if (this.camEnabled) {
        const restored = await acquireCameraTrackWithFallback(prevFacing);
        if (restored && this.localCameraStream) {
          restored.enabled = this.camEnabled;
          this.localCameraStream.addTrack(restored);
          if (!this.screenVideoTrack && this.videoProducer && !this.videoProducer.closed) {
            await this.videoProducer.replaceTrack({ track: restored }).catch((err) => {
              logWarn("battle.media.replaceTrack", err);
            });
          }
          this.emitLocalPreviewStream();
        }
      }
      return false;
    }

    newTrack.enabled = this.camEnabled;
    this.localCameraStream.addTrack(newTrack);
    this.currentFacingMode = nextFacing;
    if (!this.screenVideoTrack && this.videoProducer && !this.videoProducer.closed) {
      await this.videoProducer.replaceTrack({ track: newTrack }).catch((err) => {
        logWarn("battle.media.replaceTrack", err);
      });
    }
    this.emitLocalPreviewStream();
    return true;
  }

  public async setScreenShareTrack(track: MediaStreamTrack | null): Promise<void> {
    this.screenVideoTrack = track;
    if (track) {
      if (this.videoProducer && !this.videoProducer.closed) {
        await this.videoProducer.replaceTrack({ track }).catch((err) => {
          logWarn("battle.media.replaceTrack", err);
        });
        if (this.videoProducer.paused) {
          this.videoProducer.resume();
          if (this.wsClient.isReady()) {
            void this.wsClient.sfuRequest("resumeProducer", { producerId: this.videoProducer.id }).catch((err) => {
              logWarn("battle.media.sfuRequest", err);
            });
          }
        }
      } else if (this.sendTransport && !this.sendTransport.closed) {
        this.videoProducer = await this.sendTransport.produce({
          track,
          encodings: [
            { rid: "r0", maxBitrate: 350_000, scalabilityMode: "S1T3" },
            { rid: "r1", maxBitrate: 900_000, scalabilityMode: "S1T3" },
            { rid: "r2", maxBitrate: 2_200_000, scalabilityMode: "S1T3" },
          ],
          codecOptions: { videoGoogleStartBitrate: 1000 },
          appData: { source: "screen" },
        });
      }
    } else {
      const camTrack = this.localCameraStream?.getVideoTracks().find((t) => t.readyState === "live") || null;
      if (camTrack && this.videoProducer && !this.videoProducer.closed) {
        await this.videoProducer.replaceTrack({ track: camTrack }).catch((err) => {
          logWarn("battle.media.replaceTrack", err);
        });
        if (!this.camEnabled) {
          this.videoProducer.pause();
          if (this.wsClient.isReady()) {
            void this.wsClient.sfuRequest("pauseProducer", { producerId: this.videoProducer.id }).catch((err) => {
              logWarn("battle.media.sfuRequest", err);
            });
          }
        }
      } else if (this.videoProducer) {
        const oldPid = this.videoProducer.id;
        try {
          this.videoProducer.close();
        } catch (_) {
          // INTENTIONAL: Close video producer when stopping screen share without live cam track.
        }
        this.videoProducer = null;
        if (this.wsClient.isReady()) {
          void this.wsClient.sfuRequest("closeProducer", { producerId: oldPid }).catch((err) => {
            logWarn("battle.media.sfuRequest", err);
          });
        }
      }
    }

    this.emitLocalPreviewStream();
    this.wsClient.updatePublisherState({
      publishing: this.isPublishing,
      micActive: this.micEnabled,
      camActive: this.camEnabled,
      screenSharing: Boolean(track),
    });
  }

  public setViewerQuality(quality: StreamQualitySetting): void {
    this.viewerQuality = quality;
    const spatialLayer = quality === "480p" ? 0 : quality === "720p" ? 1 : 2;
    this.consumersByProducer.forEach(({ consumer }) => {
      if (consumer.kind === "video") {
        void this.wsClient
          .sfuRequest("setPreferredLayers", {
            consumerId: consumer.id,
            spatialLayer,
            temporalLayer: 2,
          })
          .catch((err) => {
            logWarn("battle.media.sfuRequest", err);
          });
      }
    });
  }

  public handlePublishersSnapshot(): void {}
  public handleRtcViewerJoin(): void {}
  public handleRtcViewerLeave(): void {}
  public handleRtcSignal(): void {}
  public handleRtcPublisherUnavailable(): void {}
  public handlePeerDisconnected(): void {}

  public async cleanup(): Promise<void> {
    this.disposed = true;
    this.stopSfuStatsLoop();
    await this.stopStageMedia();
    this.consumersByProducer.forEach(({ consumer }) => {
      try {
        consumer.close();
      } catch (_) {
        // INTENTIONAL: Consumer close on SFU client disconnect.
      }
    });
    this.consumersByProducer.clear();
    try {
      this.recvTransport?.close();
    } catch (_) {
      // INTENTIONAL: Receive transport close on SFU client disconnect.
    }
    this.recvTransport = null;
  }
}

export async function createBattleMediaController(params: {
  battleId: string;
  role: RoomRole;
  mySlot?: "A" | "B";
  displayName: string;
  wsClient: BattleRealtimeClient;
  callbacks: BattleMediaCallbacks;
}): Promise<BattleMediaController> {
  const config = await fetchBattleMediaConfig(params.battleId, params.role, params.displayName);
  params.callbacks.onModeResolved?.(config);

  if (config.mode === "mediasoup_sfu") {
    return new MediasoupSfuMediaController(config, params.mySlot, params.wsClient, params.callbacks);
  }

  return new WsWebRtcMediaController(
    params.role,
    params.mySlot,
    config.iceServers,
    config.maxDirectPeers || 25,
    params.wsClient,
    params.callbacks
  );
}
