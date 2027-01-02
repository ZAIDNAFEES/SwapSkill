import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { Capacitor } from "@capacitor/core";
import { createPortal } from "react-dom";
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  SwitchCamera,
  Phone,
  PhoneOff,
  Volume2,
  VolumeX,
  Sparkles,
  AlertCircle,
  RefreshCw,
  Minimize2,
  Maximize2,
  ChevronDown,
  MonitorUp,
  MonitorOff,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Smartphone,
  X,
  Hand,
  Smile,
  Zap,
  MoreHorizontal,
  Clock,
  CheckCircle2,
  PauseCircle,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { useBackHandler } from "../utils/navigationManager";
import { doc, getDoc, onSnapshot, updateDoc, serverTimestamp, Unsubscribe } from "firebase/firestore";
import { auth, db } from "../firebase";
import { UserAvatar } from "./UserAvatar";
import { resolveUserAvatarUrl } from "../utils/avatar";
import {
  WebRTCService,
  RemoteVideoHealthTracker,
  inspectVideoElementHealth,
  resolveAnswererMediaWithFallback,
  confirmTransportAndMediaConnected,
} from "../services/webrtcService";
import { LiveScreenShareStudio } from "./LiveScreenShareStudio";
import { isCallDebugEnabled } from "../config/featureFlags";
import { CallDebugOverlay, buildCallDebugSnapshotText } from "./CallDebugOverlay";
import { logWarn } from "../utils/logger";

function bindMediaTracksToElement(
  el: HTMLMediaElement | null,
  stream: MediaStream | null,
  kind: "video" | "audio"
): void {
  if (!el || !stream) return;
  const targetTracks =
    kind === "video"
      ? stream.getVideoTracks().filter((t) => t.readyState !== "ended")
      : stream.getAudioTracks().filter((t) => t.readyState !== "ended");
  if (targetTracks.length === 0) return;

  const currentSrc = el.srcObject as MediaStream | null;
  const currentIds = currentSrc
    ? (kind === "video" ? currentSrc.getVideoTracks() : currentSrc.getAudioTracks())
        .map((t) => t.id)
        .join(",")
    : "";
  const nextIds = targetTracks.map((t) => t.id).join(",");

  if (!currentSrc || currentIds !== nextIds) {
    el.srcObject = new MediaStream(targetTracks);
  }
  el.play().catch(() => {
    // INTENTIONAL: Media autoplay rejection before user gesture is handled by subsequent media events.
  });
}

function isCallDocStaleOrTerminal(callData: any): boolean {
  if (!callData) return true;
  const status = String(callData.status || "").toLowerCase();
  if (
    status === "ended" ||
    status === "cancelled" ||
    status === "rejected" ||
    status === "missed" ||
    status === "busy" ||
    callData.endReason === "user_busy"
  ) {
    return true;
  }
  const createdMs = Number(callData.createdTimestamp || 0);
  if (createdMs > 0) {
    const ageMs = Date.now() - createdMs;
    if ((status === "calling" || status === "ringing") && ageMs > 120_000) {
      return true;
    }
    if (ageMs > 6 * 60 * 60 * 1000) {
      return true;
    }
  }
  return false;
}
import {
  callSignalingService,
  generateUniqueCallId,
  getCallDocId,
  logCallToConversation,
  isBusyCallOutcome,
  isFirestoreQuotaExceededError,
} from "../services/callSignalingService";
import { getOrCreateConversation } from "../utils/conversationUtils";
import {
  joinLiveSession,
  leaveLiveSession,
  recordSessionLeaveBeacon,
  sendSessionHeartbeat,
} from "../services/sessionPresenceService";
import { mobileLifecycleService } from "../services/mobile/lifecycle";
import { mobileAudioRoutingService } from "../services/mobile/audio";
import { mobileNetworkService, attachCallNetworkMonitor } from "../services/mobile/network";
import { completeSessionWithServerRewards } from "../services/rewardsClient";
import { mobilePermissionService } from "../services/mobile/permissions";
import { activeCallSessionService } from "../services/activeCallSessionService";
import { mobileForegroundService } from "../services/mobile/foregroundService";
import { mobileCallKitService } from "../services/mobile/callKitService";
import {
  playCallEnded,
  playBusyTone,
  stopIncomingCallRingtone,
  startOutgoingRingtone,
  stopOutgoingRingtone,
  stopAllCallSounds,
  triggerHapticFeedback,
} from "../utils/sound";

// 1x1 solid dark SVG poster to eradicate Android WebView default play glyph placeholders
const BLACK_POSTER = "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1' height='1'%3E%3Crect width='1' height='1' fill='%230c0d12'/%3E%3C/svg%3E";

export interface LiveSwapSessionOutcome {
  mode: "complete" | "pause";
  durationSeconds: number;
  remainingSeconds: number;
  partnerUid: string;
  partnerName: string;
  partnerPhoto?: string;
  skillName?: string;
  sessionDuration?: number;
  scheduledTime?: any;
  sessionEndTime?: any;
  completionVerified?: boolean;
  verifiedOverlapSeconds?: number;
}

export interface LiveSwapCallModalProps {
  isOpen: boolean;
  onClose: () => void;
  partnerName: string;
  partnerPhoto?: string;
  partnerUid: string;
  sessionId: string;
  conversationId?: string;
  skillName?: string;
  currentUserId: string;
  currentUserName: string;
  currentUserPhoto?: string;
  sessionDuration?: number; // in minutes (e.g. 30, 45, 60)
  scheduledTime?: any;
  sessionEndTime?: any;
  onSessionCompleted?: (sessionId: string, outcome?: LiveSwapSessionOutcome) => void;
  initialCallType?: "video" | "audio";
  isCaller?: boolean; // legacy compat
  incomingCallId?: string; // legacy compat
}

function parseSessionTimestampMs(val: any): number | null {
  if (!val) return null;
  if (typeof val === "number" && !Number.isNaN(val)) return val;
  if (typeof val?.toMillis === "function") {
    try {
      return val.toMillis();
    } catch (_) {
      // INTENTIONAL: Non-Timestamp objects fall back to other timestamp parsers below.
    }
  }
  if (typeof val?.seconds === "number") return val.seconds * 1000;
  if (val instanceof Date) return val.getTime();
  const parsed = Date.parse(String(val));
  return Number.isNaN(parsed) ? null : parsed;
}

export type CallStage =
  | "waiting"     // Waiting for partner to join the room
  | "initiating"  // Preparing camera/mic and signaling
  | "calling"     // Caller calling partner ("Calling...")
  | "ringing"     // Ringing partner / callee receiving call ("Ringing...")
  | "connecting"  // Both joined, WebRTC negotiating
  | "connected"   // Audio/video stream active
  | "reconnecting" // Network hiccup / ICE disconnected, attempting recovery
  | "ending"      // Tear down in progress
  | "ended"       // Call finished
  | "failed";     // Fatal connection error

export default function LiveSwapCallModal({
  isOpen,
  onClose,
  partnerName,
  partnerPhoto,
  partnerUid,
  sessionId,
  conversationId,
  skillName,
  currentUserId,
  currentUserName,
  currentUserPhoto,
  sessionDuration = 30,
  scheduledTime,
  sessionEndTime,
  onSessionCompleted,
  initialCallType = "video",
  isCaller = false,
  incomingCallId,
}: LiveSwapCallModalProps) {
  if (!isOpen) return null;

  // DOM Video & Audio Refs
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);

  // WebRTC Service & Active Media Stream Refs
  const webrtcRef = useRef<WebRTCService | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);

  // Session & Call State: IMO-style Calling / Ringing
  const [callStage, setCallStage] = useState<CallStage>(
    incomingCallId && !isCaller ? "connecting" : isCaller ? "calling" : "waiting"
  );
  const [statusMessage, setStatusMessage] = useState<string>(
    incomingCallId && !isCaller
      ? "Connecting..."
      : isCaller
      ? "Calling..."
      : `Waiting for ${partnerName} to join...`
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [participantCount, setParticipantCount] = useState<number>(1);
  const [hasRemoteVideo, setHasRemoteVideo] = useState<boolean>(false);
  const [remoteStreamRevision, setRemoteStreamRevision] = useState<number>(0);
  const [isRemoteVideoPlaying, setIsRemoteVideoPlaying] = useState<boolean>(false);
  const [isLocalVideoPlaying, setIsLocalVideoPlaying] = useState<boolean>(false);
  const [isLocalScreenPlaying, setIsLocalScreenPlaying] = useState<boolean>(false);
  const [callDebugText, setCallDebugText] = useState<string>("");
  const mediaPermissionDeniedRef = useRef<boolean>(false);
  const [permissionDialog, setPermissionDialog] = useState<{
    open: boolean;
    granted: boolean;
    needVideo: boolean;
  } | null>(null);

  // Media Controls State
  const [isAudioMuted, setIsAudioMuted] = useState(false);
  const [isVideoMuted, setIsVideoMuted] = useState(initialCallType === "audio");
  const [isSpeakerOn, setIsSpeakerOn] = useState(true);
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const [cameraFlipError, setCameraFlipError] = useState<string | null>(null);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const durationSecondsRef = useRef(0);
  durationSecondsRef.current = durationSeconds;

  // Screen Share & Stage Zoom State (Educational Tech-Giant Polish)
  const [isSharingScreen, setIsSharingScreen] = useState<boolean>(false);
  const [isRemoteSharingScreen, setIsRemoteSharingScreen] = useState<boolean>(false);
  const [screenSharingPresenterName, setScreenSharingPresenterName] = useState<string>("");
  const [screenZoomLevel, setScreenZoomLevel] = useState<number>(1);
  const [screenFitMode, setScreenFitMode] = useState<"contain" | "cover">("contain");
  const [screenShareToast, setScreenShareToast] = useState<string | null>(null);
  const localScreenStreamRef = useRef<MediaStream | null>(null);
  const nativeScreenCleanupRef = useRef<(() => Promise<void>) | null>(null);
  const presenterScreenVideoRef = useRef<HTMLVideoElement | null>(null);
  const [localScreenRevision, setLocalScreenRevision] = useState<number>(0);
  const [isStudioOpen, setIsStudioOpen] = useState<boolean>(false);
  const [showMobileScreenShareHelp, setShowMobileScreenShareHelp] = useState<boolean>(false);
  const isSharingScreenRef = useRef<boolean>(false);
  isSharingScreenRef.current = isSharingScreen;
  const isRemoteSharingScreenRef = useRef<boolean>(false);
  isRemoteSharingScreenRef.current = isRemoteSharingScreen;
  const [screenPan, setScreenPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isLandscapeTheater, setIsLandscapeTheater] = useState<boolean>(false);
  const [isPiPMinimized, setIsPiPMinimized] = useState<boolean>(false);
  const theaterStageRef = useRef<HTMLDivElement | null>(null);
  const isPanningScreenRef = useRef(false);
  const screenPanStartRef = useRef<{ x: number; y: number; initPanX: number; initPanY: number }>({
    x: 0,
    y: 0,
    initPanX: 0,
    initPanY: 0,
  });

  // Zoom & Google Meet Tech-Giant Features State
  const [floatingReactions, setFloatingReactions] = useState<
    { id: string; emoji: string; senderName: string; x: number; key: string }[]
  >([]);
  const [isReactionPickerOpen, setIsReactionPickerOpen] = useState<boolean>(false);
  const [isMoreActionsOpen, setIsMoreActionsOpen] = useState<boolean>(false);
  const touchPinchRef = useRef<{
    initialDist: number;
    initialZoom: number;
    isPinching: boolean;
    hasPannedOrPinched: boolean;
    lastTapTime: number;
    panStart: { x: number; y: number; initPanX: number; initPanY: number };
  }>({
    initialDist: 0,
    initialZoom: 1,
    isPinching: false,
    hasPannedOrPinched: false,
    lastTapTime: 0,
    panStart: { x: 0, y: 0, initPanX: 0, initPanY: 0 },
  });
  const lastReactionIdRef = useRef<string | null>(null);

  // Raise Hand
  const [isHandRaised, setIsHandRaised] = useState<boolean>(false);
  const [partnerHandRaised, setPartnerHandRaised] = useState<string | null>(null);

  // Active Speaker Voice Glow
  const [isLocalSpeaking, setIsLocalSpeaking] = useState<boolean>(false);
  const [isRemoteSpeaking, setIsRemoteSpeaking] = useState<boolean>(false);

  // Laser Pointer on Screen Share
  const [isLaserPointerActive, setIsLaserPointerActive] = useState<boolean>(false);
  const [localLaser, setLocalLaser] = useState<{ x: number; y: number } | null>(null);
  const [remoteLaser, setRemoteLaser] = useState<{ x: number; y: number; senderName?: string } | null>(null);
  const lastLaserSentRef = useRef<number>(0);

  // Floating PiP Dragging State
  const [pipPosition, setPipPosition] = useState<{ x: number; y: number } | null>(null);
  const isDraggingPipRef = useRef(false);
  const dragStartRef = useRef<{ startX: number; startY: number; initX: number; initY: number }>({
    startX: 0,
    startY: 0,
    initX: 0,
    initY: 0,
  });

  // Native Android Picture-in-Picture State
  const [isNativePip, setIsNativePip] = useState<boolean>(false);
  const [nativePipSupported, setNativePipSupported] = useState<boolean>(false);

  // In-app Minimize State (IMO-style Draggable Floating Mini-Window)
  const [isMinimized, setIsMinimized] = useState<boolean>(false);
  const miniRemoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const isDraggingRef = useRef<boolean>(false);

  // IMO-Style Touch-to-Toggle Call Interface Controls (Mute, Camera, Flip, Speaker, End)
  const [areControlsVisible, setAreControlsVisible] = useState<boolean>(true);
  const controlsTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // 50/50 Fair Split Exchange Clock
  const [teachingPhase, setTeachingPhase] = useState<1 | 2>(1);
  const handleToggleTeachingTurn = useCallback(() => {
    triggerHapticFeedback("medium");
    setTeachingPhase((prev) => (prev === 1 ? 2 : 1));
  }, []);

  // End / Pause / Wait decision & scheduled countdown state (0 extra Firestore reads)
  const [showEndConfirmSheet, setShowEndConfirmSheet] = useState(false);
  const [partnerLeftPrompt, setPartnerLeftPrompt] = useState(false);
  const [timeCompleteNoticeDismissed, setTimeCompleteNoticeDismissed] = useState(false);
  const [remainingSessionSeconds, setRemainingSessionSeconds] = useState<number | null>(null);
  const remainingSessionSecondsRef = useRef<number | null>(null);
  remainingSessionSecondsRef.current = remainingSessionSeconds;
  const isFinalizingEndRef = useRef(false);

  const resetControlsTimer = useCallback(() => {
    if (controlsTimeoutRef.current) {
      clearTimeout(controlsTimeoutRef.current);
      controlsTimeoutRef.current = null;
    }
    // Auto-hide controls after 4.5 seconds of inactivity when visible
    controlsTimeoutRef.current = setTimeout(() => {
      setAreControlsVisible(false);
    }, 4500);
  }, []);

  const handleScreenTap = useCallback((e: React.MouseEvent<HTMLDivElement> | React.TouchEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    // Don't toggle controls if user was pinching or panning screen
    if (touchPinchRef.current.hasPannedOrPinched) {
      touchPinchRef.current.hasPannedOrPinched = false;
      return;
    }
    // Don't toggle controls if user clicked on any interactive button, local camera PiP, or control elements
    if (
      target.closest("button") ||
      target.closest("#live-swap-local-pip") ||
      target.closest("#more-actions-sheet") ||
      target.closest(".no-controls-toggle")
    ) {
      return;
    }
    setAreControlsVisible((prev) => {
      const next = !prev;
      if (controlsTimeoutRef.current) {
        clearTimeout(controlsTimeoutRef.current);
        controlsTimeoutRef.current = null;
      }
      if (next) {
        controlsTimeoutRef.current = setTimeout(() => {
          setAreControlsVisible(false);
        }, 4500);
      }
      return next;
    });
  }, []);

  // Callback ref for instantaneous, glitch-free binding to User B's remote video element
  const attachMiniRemoteVideo = useCallback((el: HTMLVideoElement | null) => {
    miniRemoteVideoRef.current = el;
    if (!el) return;
    const stream = remoteStreamRef.current || webrtcRef.current?.getRemoteStream() || activeCallSessionService.getActiveSession()?.remoteStream || null;
    if (stream) {
      bindMediaTracksToElement(el, stream, "video");
    }
  }, []);

  // Intercept back button when in full-screen call to minimize into floating PiP instead of closing
  useBackHandler(isOpen && !isMinimized, () => {
    triggerHapticFeedback("light");
    setIsMinimized(true);
    return true; // consumed
  });

  useEffect(() => {
    mobileForegroundService.isPipSupported().then((supported) => {
      setNativePipSupported(supported);
    });
  }, []);

  // Sync remote video stream seamlessly across full-screen and draggable mini PiP window
  useEffect(() => {
    const stream = remoteStreamRef.current || webrtcRef.current?.getRemoteStream() || activeCallSessionService.getActiveSession()?.remoteStream || null;
    if (!stream) return;

    if (isMinimized && miniRemoteVideoRef.current) {
      bindMediaTracksToElement(miniRemoteVideoRef.current, stream, "video");
    } else if (!isMinimized && remoteVideoRef.current) {
      bindMediaTracksToElement(remoteVideoRef.current, stream, "video");
      if (remoteVideoRef.current.videoWidth > 0 || remoteVideoRef.current.readyState >= 2) {
        setIsRemoteVideoPlaying(true);
      }
    }
  }, [isMinimized, hasRemoteVideo, remoteStreamRevision]);

  // CallStage ref for callbacks & timeouts
  const callStageRef = useRef<CallStage>(callStage);
  callStageRef.current = callStage;

  // Connection & Reconnection Timeout Refs
  const connectionTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const offererRecoveryTimerRef = useRef<NodeJS.Timeout | null>(null);
  const answererRecoveryTimerRef = useRef<NodeJS.Timeout | null>(null);
  const watchdog8sTimerRef = useRef<NodeJS.Timeout | null>(null);
  const watchdog16sTimerRef = useRef<NodeJS.Timeout | null>(null);
  const watchdog25sTimerRef = useRef<NodeJS.Timeout | null>(null);
  const watchdogArmedCallIdRef = useRef<string | null>(null);
  const rtpConfirmTimerRef = useRef<NodeJS.Timeout | null>(null);
  const offererElectionFallbackTimerRef = useRef<NodeJS.Timeout | null>(null);
  const busyCloseTimerRef = useRef<NodeJS.Timeout | null>(null);
  const checkedSessionCallIdsRef = useRef<Set<string>>(new Set());
  const iceRestartCountRef = useRef<number>(0);
  const triggerIceRecoveryRef = useRef<((reason: string, force?: boolean) => void) | null>(null);

  const clearWatchdogTimers = useCallback(() => {
    watchdogArmedCallIdRef.current = null;
    if (watchdog8sTimerRef.current) {
      clearTimeout(watchdog8sTimerRef.current);
      watchdog8sTimerRef.current = null;
    }
    if (watchdog16sTimerRef.current) {
      clearTimeout(watchdog16sTimerRef.current);
      watchdog16sTimerRef.current = null;
    }
    if (watchdog25sTimerRef.current) {
      clearTimeout(watchdog25sTimerRef.current);
      watchdog25sTimerRef.current = null;
    }
  }, []);

  // LIVE status indicator visibility: Active during connecting, calling, ringing, connected, or reconnecting
  const isLiveActive =
    callStage === "connecting" ||
    callStage === "calling" ||
    callStage === "ringing" ||
    callStage === "connected" ||
    callStage === "reconnecting";

  // Call Negotiation Synchronization Refs
  const activeCallIdRef = useRef<string | null>(incomingCallId || null);
  const isNegotiatingRef = useRef<boolean>(false);
  const connectedAtRef = useRef<number | null>(null);
  const timerIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const hasFullCleanedUpRef = useRef<boolean>(false);
  const hasInitiatedRef = useRef<boolean>(false);

  // Stabilize props in refs to avoid triggering effect re-runs on prop changes
  const partnerNameRef = useRef(partnerName);
  partnerNameRef.current = partnerName;
  const partnerUidRef = useRef(partnerUid);
  partnerUidRef.current = partnerUid;
  const partnerPhotoRef = useRef(partnerPhoto);
  partnerPhotoRef.current = partnerPhoto;
  const currentUserNameRef = useRef(currentUserName);
  currentUserNameRef.current = currentUserName;
  const currentUserPhotoRef = useRef(currentUserPhoto);
  currentUserPhotoRef.current = currentUserPhoto;
  const skillNameRef = useRef(skillName);
  skillNameRef.current = skillName;
  const isVideoMutedRef = useRef(isVideoMuted);
  isVideoMutedRef.current = isVideoMuted;
  const isAudioMutedRef = useRef(isAudioMuted);
  isAudioMutedRef.current = isAudioMuted;
  const facingModeRef = useRef(facingMode);
  facingModeRef.current = facingMode;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onSessionCompletedRef = useRef(onSessionCompleted);
  onSessionCompletedRef.current = onSessionCompleted;
  const setupStartedCallKeyRef = useRef<string | null>(null);

  // Firestore Listeners Refs
  const unsubSessionRef = useRef<Unsubscribe | null>(null);
  const unsubCallRef = useRef<Unsubscribe | null>(null);
  const unsubCandidatesRef = useRef<Unsubscribe | null>(null);
  const hasExplicitlyEndedRef = useRef<boolean>(false);

  // Dynamic Profile & Name Display State (hydrated live from Firestore to ensure SwapSkill custom photo is used)
  const [partnerDisplayName, setPartnerDisplayName] = useState<string>(partnerName || "Partner");
  const [partnerDisplayPhoto, setPartnerDisplayPhoto] = useState<string>(partnerPhoto || "");
  const [currentDisplayName, setCurrentDisplayName] = useState<string>(currentUserName || "You");
  const [currentDisplayPhoto, setCurrentDisplayPhoto] = useState<string>(currentUserPhoto || "");

  useEffect(() => {
    if (partnerName) setPartnerDisplayName(partnerName);
    if (partnerPhoto) setPartnerDisplayPhoto(partnerPhoto);
  }, [partnerName, partnerPhoto]);

  useEffect(() => {
    if (currentUserName) setCurrentDisplayName(currentUserName);
    if (currentUserPhoto) setCurrentDisplayPhoto(currentUserPhoto);
  }, [currentUserName, currentUserPhoto]);

  // Background hydration: Load fresh SwapSkill profile photos concurrently from Firestore users documents
  useEffect(() => {
    let active = true;
    const fetchFreshPhotos = async () => {
      const { getUserDocWithLegacyFallback } = await import("../utils/profileLoader");
      await Promise.all([
        partnerUid
          ? getUserDocWithLegacyFallback(partnerUid)
              .then((resolved) => {
                if (active && resolved?.data) {
                  const data = resolved.data;
                  const freshPhoto = resolveUserAvatarUrl(data);
                  if (freshPhoto) setPartnerDisplayPhoto(freshPhoto);
                  if (data.fullName) setPartnerDisplayName(data.fullName);
                }
              })
              .catch((err) => {
                logWarn("call.profile.read", err);
              })
          : Promise.resolve(),
        currentUserId
          ? getUserDocWithLegacyFallback(currentUserId)
              .then((resolved) => {
                if (active && resolved?.data) {
                  const data = resolved.data;
                  const freshPhoto = resolveUserAvatarUrl(data);
                  if (freshPhoto) setCurrentDisplayPhoto(freshPhoto);
                  if (data.fullName) setCurrentDisplayName(data.fullName);
                }
              })
              .catch((err) => {
                logWarn("call.profile.read", err);
              })
          : Promise.resolve(),
      ]);
    };
    fetchFreshPhotos();
    return () => { active = false; };
  }, [partnerUid, currentUserId]);

  /**
   * Format call duration into MM:SS
   */
  const formattedDuration = useMemo(() => {
    const mins = Math.floor(durationSeconds / 60);
    const secs = durationSeconds % 60;
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }, [durationSeconds]);

  const formattedRemaining = useMemo(() => {
    if (remainingSessionSeconds === null) return "";
    if (remainingSessionSeconds <= 0) return "0m left";
    const mins = Math.ceil(remainingSessionSeconds / 60);
    if (mins >= 60) {
      const hrs = Math.floor(mins / 60);
      const remM = mins % 60;
      return `${hrs}h ${remM}m left`;
    }
    return `${mins}m left`;
  }, [remainingSessionSeconds]);

  // Client-side scheduled session window countdown (zero Firestore reads)
  useEffect(() => {
    if (!isOpen) return;
    const endMsExplicit = parseSessionTimestampMs(sessionEndTime);
    const startMsExplicit = parseSessionTimestampMs(scheduledTime);
    const durationMins = sessionDuration || 30;
    const deadlineMs =
      endMsExplicit ??
      (startMsExplicit ? startMsExplicit + durationMins * 60_000 : null);

    const updateRemaining = () => {
      const targetDeadline =
        deadlineMs ??
        (connectedAtRef.current
          ? connectedAtRef.current + durationMins * 60_000
          : null);
      if (!targetDeadline) {
        setRemainingSessionSeconds(null);
        return;
      }
      const rem = Math.max(0, Math.floor((targetDeadline - Date.now()) / 1000));
      setRemainingSessionSeconds(rem);
    };

    updateRemaining();
    const timer = setInterval(updateRemaining, 1000);
    return () => clearInterval(timer);
  }, [isOpen, sessionEndTime, scheduledTime, sessionDuration]);

  /**
   * Timer management: strictly driven by stable connectedAt timestamp.
   * Starts ONLY when WebRTC connection is connected, never during calling or ringing.
   * Starts exactly once and is immune to redundant state updates or connection events.
   */
  const startDurationTimer = useCallback((customStartTimestamp?: number) => {
    if (connectedAtRef.current) {
      console.log("[CALL_TIMER] Connected timer already running, preserving current elapsed time");
      return;
    }
    const startTime = customStartTimestamp && customStartTimestamp <= Date.now() 
      ? customStartTimestamp 
      : Date.now();
    connectedAtRef.current = startTime;
    const initialElapsed = Math.max(0, Math.floor((Date.now() - startTime) / 1000));
    setDurationSeconds(initialElapsed);
    console.log("[CALL_TIMER] Connected timer started with elapsed:", initialElapsed);

    if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    timerIntervalRef.current = setInterval(() => {
      if (connectedAtRef.current) {
        const elapsed = Math.floor((Date.now() - connectedAtRef.current) / 1000);
        setDurationSeconds(elapsed);
      }
    }, 1000);
  }, []);

  const stopDurationTimer = useCallback(() => {
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
      console.log("[CALL_TIMER] Connected timer stopped");
    }
    connectedAtRef.current = null;
  }, []);

  /**
   * Cleans up an active WebRTC negotiation/call instance when partner leaves
   * or a new negotiation round begins.
   */
  const cleanupActiveCall = useCallback(async (reason: string) => {
    console.log(`[LIVE SWAP] CLEANUP_REASON: ${reason}`);

    const currentCallId = activeCallIdRef.current || undefined;
    if (currentCallId) {
      stopIncomingCallRingtone(currentCallId);
      stopOutgoingRingtone(currentCallId);
    }
    stopDurationTimer();

    clearWatchdogTimers();
    if (connectionTimeoutRef.current) {
      clearTimeout(connectionTimeoutRef.current);
      connectionTimeoutRef.current = null;
    }
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
    if (offererRecoveryTimerRef.current) {
      clearTimeout(offererRecoveryTimerRef.current);
      offererRecoveryTimerRef.current = null;
    }
    if (answererRecoveryTimerRef.current) {
      clearTimeout(answererRecoveryTimerRef.current);
      answererRecoveryTimerRef.current = null;
    }
    if (rtpConfirmTimerRef.current) {
      clearTimeout(rtpConfirmTimerRef.current);
      rtpConfirmTimerRef.current = null;
    }
    if (offererElectionFallbackTimerRef.current) {
      clearTimeout(offererElectionFallbackTimerRef.current);
      offererElectionFallbackTimerRef.current = null;
    }
    if (busyCloseTimerRef.current) {
      clearTimeout(busyCloseTimerRef.current);
      busyCloseTimerRef.current = null;
    }
    if (controlsTimeoutRef.current) {
      clearTimeout(controlsTimeoutRef.current);
      controlsTimeoutRef.current = null;
    }
    iceRestartCountRef.current = 0;
    triggerIceRecoveryRef.current = null;

    if (unsubCallRef.current) {
      unsubCallRef.current();
      unsubCallRef.current = null;
    }
    if (unsubCandidatesRef.current) {
      unsubCandidatesRef.current();
      unsubCandidatesRef.current = null;
    }

    if (webrtcRef.current) {
      webrtcRef.current.cleanup();
      webrtcRef.current = null;
    }

    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }

    // 1. Screen-share cleanup: Await native screen cleanup and setScreenShareState(false)
    // completely BEFORE any call to stopCallForegroundService so no racing intent can recreate notification 88201!
    if (nativeScreenCleanupRef.current) {
      try {
        await nativeScreenCleanupRef.current();
      } catch (err) {
        logWarn("call.screenShare.cleanup", err);
      }
      nativeScreenCleanupRef.current = null;
    }
    if (localScreenStreamRef.current) {
      localScreenStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (_) {
          // INTENTIONAL: Local screen share track stop during cleanup.
        }
      });
      localScreenStreamRef.current = null;
    }
    try {
      await mobileForegroundService.setScreenShareState(false, currentCallId);
    } catch (err) {
      logWarn("call.foregroundService.screenShare", err);
    }

    remoteStreamRef.current = null;
    setHasRemoteVideo(false);
    setIsRemoteVideoPlaying(false);
    setIsSharingScreen(false);
    setIsRemoteSharingScreen(false);
    setScreenZoomLevel(1);
    setRemoteStreamRevision((prev) => prev + 1);

    if (currentCallId) {
      callSignalingService.clearActiveCall(currentCallId);
    }
    isNegotiatingRef.current = false;
  }, [stopDurationTimer, clearWatchdogTimers]);

  /**
   * Complete teardown when user exits the Live Swap room
   */
  const performFullCleanup = useCallback(
    async (reason: string, shouldNotifyPresence = true) => {
      if (hasFullCleanedUpRef.current) return;
      hasFullCleanedUpRef.current = true;
      setupStartedCallKeyRef.current = null;

      console.log(`[LIVE SWAP] CLEANUP_REASON: Full teardown (${reason})`);

      // Capture active call ID BEFORE any state clearing
      const targetCallId = activeCallIdRef.current || undefined;

      // 1. Complete screen-share teardown and active call cleanup FIRST
      await cleanupActiveCall(reason);

      // 2. Stop local camera and microphone tracks
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch (_) {
            // INTENTIONAL: Local track stop during call cleanup.
          }
        });
        localStreamRef.current = null;
      }
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = null;
      }

      // 3. Unsubscribe session room listener
      if (unsubSessionRef.current) {
        unsubSessionRef.current();
        unsubSessionRef.current = null;
      }

      // 4. Release Mobile Screen Wake Lock and reset audio routing
      await mobileLifecycleService.releaseCallWakeLock();
      await mobileAudioRoutingService.resetAudioRouting();
      mobilePermissionService.releaseActiveStream();

      // 5. FINALLY terminate native Android Foreground Service and iOS CallKit
      // Screen-share cleanup has finished, so no asynchronous intent can recreate notification 88201!
      if (targetCallId) {
        await mobileForegroundService.stopCallForegroundService(targetCallId);
        await mobileCallKitService.endCall(targetCallId);
        await activeCallSessionService.endActiveCallExplicitly(reason, targetCallId);
      }

      // 6. Explicitly terminate session in CallSignalingService (ONE CALL = ONE SESSION)
      if (sessionId) {
        callSignalingService.terminateSession(sessionId, targetCallId, reason);
      }
      callSignalingService.unregisterActiveCall(sessionId, targetCallId);
      if (targetCallId) {
        callSignalingService.resetCallState(targetCallId);
      }
      if (currentUserId) {
        callSignalingService.setUserInCallPresence(currentUserId, false).catch((err) => {
          logWarn("call.presence.update", err);
        });
      }
      activeCallIdRef.current = null;

      // 7. Update Session Presence atomically (preserves isLive if partner is still in call)
      if (shouldNotifyPresence && sessionId && currentUserId) {
        try {
          const leaveRes = await leaveLiveSession(sessionId, currentUserId);
          if (leaveRes.remainingCount === 0) {
            await updateDoc(doc(db, "sessions", sessionId), {
              currentCallId: null,
            }).catch((err) => {
              logWarn("session.update", err);
            });
          }
        } catch (e) {
          console.warn("[LiveSwap] Error updating session leave state:", e);
        }
      }
    },
    [cleanupActiveCall, sessionId, currentUserId]
  );

  /**
   * User ends the call or pauses to rejoin later
   */
  const handleEndCall = useCallback(
    async (
      reason = "User left session",
      mode: "complete" | "pause" | "busy" = "complete"
    ) => {
      if (isFinalizingEndRef.current) return;
      isFinalizingEndRef.current = true;
      hasExplicitlyEndedRef.current = true;
      setShowEndConfirmSheet(false);
      setPartnerLeftPrompt(false);

      const finalDuration = durationSecondsRef.current;
      const finalRemaining = remainingSessionSecondsRef.current ?? 0;
      const wasConnected =
        callStageRef.current === "connected" ||
        callStageRef.current === "reconnecting" ||
        finalDuration > 0;
      const capturedCallId = activeCallIdRef.current;
      const targetCallId = capturedCallId || undefined;
      const finalCallId = capturedCallId || `call_${Date.now()}`;

      if (currentUserId) {
        callSignalingService.setUserInCallPresence(currentUserId, false).catch((err) => {
          logWarn("call.presence.update", err);
        });
      }

      console.log(`[LIVE SWAP] EXPLICIT_END_CALL (${mode}): ${reason}`);
      if (capturedCallId) {
        stopOutgoingRingtone(capturedCallId);
        stopIncomingCallRingtone(capturedCallId);
      }
      setCallStage("ended");
      setStatusMessage(
        mode === "busy"
          ? `${partnerNameRef.current} is on another call`
          : mode === "pause"
          ? "Session paused"
          : "Session completed"
      );

      // 1. Complete screen-share and active call cleanup FIRST
      try {
        await cleanupActiveCall(reason);
      } catch (err) {
        logWarn("call.cleanup", err);
      }
      try {
        await mobileAudioRoutingService.resetAudioRouting();
      } catch (err) {
        logWarn("call.audioRoute.reset", err);
      }
      try {
        await mobileLifecycleService.releaseCallWakeLock();
      } catch (err) {
        logWarn("call.wakeLock.release", err);
      }
      try {
        mobilePermissionService.releaseActiveStream();
      } catch (_) {
        // INTENTIONAL: Permission preview stream release during exit teardown is best-effort.
      }

      // 2. Terminate native Android Foreground Service AFTER screen-share cleanup completes
      if (targetCallId) {
        try {
          await mobileForegroundService.stopCallForegroundService(targetCallId);
        } catch (err) {
          logWarn("call.foregroundService.stop", err);
        }
        try {
          await activeCallSessionService.endActiveCallExplicitly(reason, targetCallId);
        } catch (err) {
          logWarn("call.sessionService.end", err);
        }
      }

      if (mode === "busy") {
        if (capturedCallId) {
          callSignalingService.markCallTerminated(capturedCallId, sessionId || undefined);
        }
        if (sessionId) {
          callSignalingService.terminateSession(sessionId, targetCallId, reason);
        }
        callSignalingService.unregisterActiveCall(sessionId, targetCallId);
        setIsMinimized(false);
        onCloseRef.current();
        return;
      }

      // Persist real call log entry into conversation
      const writeCallLog = async () => {
        try {
          let targetChatId = conversationId;
          if (!targetChatId && currentUserId && partnerUid) {
            const resolved = await getOrCreateConversation(currentUserId, partnerUid, undefined, undefined, { createIfMissing: true });
            targetChatId = resolved.chatId;
          }
          if (targetChatId) {
            const lowerReason = reason.toLowerCase();
            const resolvedStatus =
              lowerReason.includes("declined") || lowerReason.includes("rejected")
                ? "declined"
                : wasConnected
                ? finalDuration > 0
                  ? "completed"
                  : "ended"
                : isCaller
                ? "unanswered"
                : "missed";
            await logCallToConversation({
              conversationId: targetChatId,
              callId: finalCallId,
              callType: initialCallType,
              status: resolvedStatus,
              durationSeconds: finalDuration,
              callerId: isCaller ? currentUserId : partnerUid,
              callerName: isCaller ? currentUserName : partnerName,
              receiverId: isCaller ? partnerUid : currentUserId,
              receiverName: isCaller ? partnerName : currentUserName,
              currentUserId: currentUserId,
            });
          }
        } catch (logErr) {
          console.warn("[LiveSwap] Error writing call log:", logErr);
        }
      };
      writeCallLog();

      if (capturedCallId) {
        try {
          await callSignalingService.endCall(
            capturedCallId,
            reason,
            sessionId,
            finalDuration,
            partnerUid
          );
        } catch (err) {
          console.warn("[LiveSwap] Non-fatal error signaling call end:", err);
        }
      }

      if (sessionId) {
        callSignalingService.terminateSession(sessionId, targetCallId, reason);
      }

      let completionVerified = false;
      let verifiedOverlapSeconds: number | undefined;

      if (sessionId) {
        try {
          await leaveLiveSession(sessionId, currentUserId);
        } catch (err) {
          logWarn("session.leave", err);
        }

        try {
          if (mode === "complete") {
            try {
              const rewardRes = await completeSessionWithServerRewards(sessionId);
              completionVerified = Boolean(rewardRes?.completionVerified);
              verifiedOverlapSeconds = rewardRes?.verifiedOverlapSeconds;
            } catch (rewardErr) {
              console.warn("[LiveSwap] Authoritative session completion fallback:", rewardErr);
              await updateDoc(doc(db, "sessions", sessionId), {
                status: "Completed",
                sessionEnded: true,
                isEnded: true,
                meetingEnded: true,
                currentCallId: null,
                currentCallCallerId: null,
                actualEndTime: serverTimestamp(),
                completedAt: serverTimestamp(),
              });
            }
          } else {
            await updateDoc(doc(db, "sessions", sessionId), {
              currentCallId: null,
              currentCallCallerId: null,
            });
          }
        } catch (err) {
          logWarn("session.end.update", err);
        }
      }

      playCallEnded(capturedCallId ? `call_ended_${capturedCallId}` : undefined);
      setIsMinimized(false);
      onSessionCompletedRef.current?.(sessionId, {
        mode,
        durationSeconds: finalDuration,
        remainingSeconds: finalRemaining,
        partnerUid,
        partnerName: partnerDisplayName || partnerName,
        partnerPhoto: partnerDisplayPhoto || partnerPhoto,
        skillName,
        sessionDuration,
        scheduledTime,
        sessionEndTime,
        completionVerified,
        verifiedOverlapSeconds,
      });
      onCloseRef.current();
    },
    [
      sessionId,
      cleanupActiveCall,
      conversationId,
      currentUserId,
      partnerUid,
      initialCallType,
      isCaller,
      currentUserName,
      partnerName,
      partnerDisplayName,
      partnerDisplayPhoto,
      partnerPhoto,
      skillName,
      sessionDuration,
      scheduledTime,
      sessionEndTime,
    ]
  );

  const terminateCallForPermissionDenied = useCallback(
    async (reason = "Permission denied") => {
      if (!isFinalizingEndRef.current) {
        isFinalizingEndRef.current = true;
        hasExplicitlyEndedRef.current = true;
        setShowEndConfirmSheet(false);
        setPartnerLeftPrompt(false);

        const capturedCallId = activeCallIdRef.current;
        const targetCallId = capturedCallId || undefined;

        if (currentUserId) {
          callSignalingService.setUserInCallPresence(currentUserId, false).catch((err) => {
            logWarn("call.presence.update", err);
          });
        }
        if (capturedCallId) {
          callSignalingService.markCallTerminated(capturedCallId, sessionId || undefined);
          stopOutgoingRingtone(capturedCallId);
          stopIncomingCallRingtone(capturedCallId);
        }

        try {
          await cleanupActiveCall(reason);
        } catch (err) {
          logWarn("call.cleanup", err);
        }
        try {
          await mobileAudioRoutingService.resetAudioRouting();
        } catch (err) {
          logWarn("call.audioRoute.reset", err);
        }
        try {
          await mobileLifecycleService.releaseCallWakeLock();
        } catch (err) {
          logWarn("call.wakeLock.release", err);
        }
        try {
          mobilePermissionService.releaseActiveStream();
        } catch (_) {
          // INTENTIONAL: Permission preview stream release during permission-denied teardown is best-effort.
        }

        if (targetCallId) {
          try {
            await mobileForegroundService.stopCallForegroundService(targetCallId);
          } catch (err) {
            logWarn("call.foregroundService.stop", err);
          }
          try {
            await activeCallSessionService.endActiveCallExplicitly(reason, targetCallId);
          } catch (err) {
            logWarn("call.sessionService.end", err);
          }
          try {
            await callSignalingService.endCall(targetCallId, reason, sessionId, 0, partnerUid);
          } catch (err) {
            logWarn("call.signaling.end", err);
          }
        }
        if (sessionId) {
          callSignalingService.terminateSession(sessionId, targetCallId, reason);
          updateDoc(doc(db, "sessions", sessionId), {
            currentCallId: null,
            currentCallCallerId: null,
          }).catch((err) => {
            logWarn("session.update", err);
          });
        }
        callSignalingService.unregisterActiveCall(sessionId, targetCallId);
        setIsMinimized(false);
      }

      setCallStage("failed");
      setStatusMessage("Microphone/camera permission needed");
      setErrorMessage("Please allow microphone and camera access to join the call.");
      setPermissionDialog({
        open: true,
        granted: false,
        needVideo: initialCallType === "video",
      });
    },
    [cleanupActiveCall, currentUserId, initialCallType, partnerUid, sessionId]
  );

  const terminateCallForPermissionDeniedRef = useRef(terminateCallForPermissionDenied);
  terminateCallForPermissionDeniedRef.current = terminateCallForPermissionDenied;

  useEffect(() => {
    if (!permissionDialog?.open || permissionDialog.granted) return;
    const needVideo = permissionDialog.needVideo;
    let cancelled = false;
    const unsub = mobileLifecycleService.addAppStateListener(async (isActive) => {
      if (!isActive || cancelled) return;
      try {
        if (Capacitor.getPlatform() === "android") {
          const nativeStatus = await mobileForegroundService.checkCallPermissions();
          if (cancelled) return;
          if (
            nativeStatus &&
            nativeStatus.microphoneGranted &&
            (!needVideo || nativeStatus.cameraGranted)
          ) {
            setPermissionDialog((prev) => (prev ? { ...prev, granted: true } : prev));
          }
        } else {
          const webStatus = await mobilePermissionService.checkPermissions();
          if (cancelled) return;
          if (
            webStatus.microphone === "granted" &&
            (!needVideo || webStatus.camera === "granted")
          ) {
            setPermissionDialog((prev) => (prev ? { ...prev, granted: true } : prev));
          }
        }
      } catch (err) {
        logWarn("permissions.resumeCheck", err);
      }
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [permissionDialog?.open, permissionDialog?.granted, permissionDialog?.needVideo]);

  /**
   * Acquire local camera and microphone stream and render in PiP
   */
  const acquireLocalMedia = useCallback(async (): Promise<MediaStream | null> => {
    mediaPermissionDeniedRef.current = false;
    try {
      if (localStreamRef.current && localStreamRef.current.active) {
        console.log("[CALL_TRACE] Step 4: Reusing existing active local stream");
        setIsLocalVideoPlaying(true);
        if (localVideoRef.current && localVideoRef.current.srcObject !== localStreamRef.current) {
          localVideoRef.current.srcObject = localStreamRef.current;
          localVideoRef.current.play().catch(() => {
            // INTENTIONAL: Local video preview autoplay may reject on some WebViews until interaction.
          });
        }
        return localStreamRef.current;
      }

      console.log("[CALL_TRACE] Step 1: Requesting camera and microphone access via MobilePermissionService...");
      if (callStageRef.current === "initiating" || callStageRef.current === "waiting") {
        setStatusMessage(isCaller ? "Calling..." : `Waiting for ${partnerNameRef.current} to join...`);
      }
      const res = await mobilePermissionService.acquireCallMediaStream({
        video: !isVideoMutedRef.current,
        audio: true,
        facingMode: facingModeRef.current,
      });

      if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current) {
        res.stream?.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch (_) {
            // INTENTIONAL: Acquired track stop when call already ended.
          }
        });
        return null;
      }

      if (!res.success || !res.stream) {
        let denied = res.errorType === "denied";
        // If initial video+audio request failed, check if audio-only works
        if (!isVideoMutedRef.current) {
          console.warn("[CALL_TRACE] Video+Audio failed, attempting audio-only fallback...");
          const audioOnlyRes = await mobilePermissionService.acquireCallMediaStream({
            video: false,
            audio: true,
          });
          if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current) {
            audioOnlyRes.stream?.getTracks().forEach((t) => {
              try {
                t.stop();
              } catch (_) {
                // INTENTIONAL: Fallback audio-only track stop when call already ended.
              }
            });
            return null;
          }
          if (audioOnlyRes.success && audioOnlyRes.stream) {
            console.log("[CALL_TRACE] Audio-only stream acquired successfully!");
            isVideoMutedRef.current = true;
            setIsVideoMuted(true);
            const stream = audioOnlyRes.stream;
            localStreamRef.current = stream;
            setIsLocalVideoPlaying(true);
            activeCallSessionService.updateLocalStream(stream);
            setErrorMessage(null);
            return stream;
          }
          if (audioOnlyRes.errorType === "denied") {
            denied = true;
          }
        }

        mediaPermissionDeniedRef.current = denied;
        console.error("[CALL_TRACE] Step 2 FAILED: Media acquisition failed:", res.error, res.errorType);
        setErrorMessage(res.error || "Please allow camera and microphone access to join the Live Swap.");
        setStatusMessage("Camera & microphone access failed");
        setCallStage("failed");
        return null;
      }

      const stream = res.stream;
      localStreamRef.current = stream;
      setIsLocalVideoPlaying(true);
      activeCallSessionService.updateLocalStream(stream);
      setErrorMessage(null);

      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
        localVideoRef.current.play().catch(() => {
          // INTENTIONAL: Local preview play() rejection is non-fatal.
        });
      }
      return stream;
    } catch (err: any) {
      console.error("[CALL_TRACE] Step 2 FAILED: Unexpected error acquiring local media:", err);
      setErrorMessage(err?.message || "Please allow camera and microphone access to join the Live Swap.");
      setStatusMessage("Camera & microphone access failed");
      setCallStage("failed");
      return null;
    }
  }, []);

  const bindRemoteVideoStream = useCallback((el: HTMLVideoElement | null, stream: MediaStream | null) => {
    if (!el || !stream) return;
    bindMediaTracksToElement(el, stream, "video");
    if (el.videoWidth > 0 || el.readyState >= 2) {
      setIsRemoteVideoPlaying(true);
    }
  }, []);

  /**
   * Helper to attach remote media stream to HTML elements
   */
  const handleRemoteStream = useCallback((stream: MediaStream) => {
    const videoTracks = stream.getVideoTracks();
    const audioTracks = stream.getAudioTracks();
    const hasVideo = videoTracks.length > 0 && videoTracks.some((t) => t.enabled && t.readyState !== "ended");

    console.log(
      `[LS_DEBUG] handleRemoteStream: video=${videoTracks.length} (hasLiveVideo=${hasVideo}), audio=${audioTracks.length}`
    );

    remoteStreamRef.current = stream;
    activeCallSessionService.updateRemoteStream(stream);
    setHasRemoteVideo(hasVideo);
    setRemoteStreamRevision((prev) => prev + 1);

    videoTracks.forEach((t) => {
      if ((t as any).__swapLsBound) return;
      (t as any).__swapLsBound = true;
      const handleUnmute = () => {
        console.log(`[LS_DEBUG] Remote video track unmuted and active (id: ${t.id})`);
        setHasRemoteVideo(true);
        bindRemoteVideoStream(remoteVideoRef.current, remoteStreamRef.current || stream);
        if (miniRemoteVideoRef.current) {
          bindRemoteVideoStream(miniRemoteVideoRef.current, remoteStreamRef.current || stream);
        }
      };
      const handleMute = () => {
        console.log(`[LS_DEBUG] Remote video track muted (id: ${t.id})`);
      };

      t.addEventListener("unmute", handleUnmute);
      t.addEventListener("mute", handleMute);
    });

    if (hasVideo) {
      if (remoteVideoRef.current) {
        bindRemoteVideoStream(remoteVideoRef.current, stream);
      }
      if (miniRemoteVideoRef.current) {
        bindRemoteVideoStream(miniRemoteVideoRef.current, stream);
      }
    }

    if (remoteAudioRef.current) {
      bindMediaTracksToElement(remoteAudioRef.current, stream, "audio");
    }
  }, [bindRemoteVideoStream]);

  /**
   * Sync remote video element srcObject on revision or stage changes
   */
  useEffect(() => {
    if (remoteVideoRef.current && remoteStreamRef.current) {
      bindRemoteVideoStream(remoteVideoRef.current, remoteStreamRef.current);
    }
    if (miniRemoteVideoRef.current && remoteStreamRef.current) {
      bindRemoteVideoStream(miniRemoteVideoRef.current, remoteStreamRef.current);
    }
    if (remoteAudioRef.current && remoteStreamRef.current) {
      bindMediaTracksToElement(remoteAudioRef.current, remoteStreamRef.current, "audio");
    }
  }, [remoteStreamRevision, callStage, hasRemoteVideo, bindRemoteVideoStream]);

  // Self-healing remote video decoder check until the first video frame renders (handles TURN relay keyframe latency)
  useEffect(() => {
    if (!isOpen || (callStage !== "connected" && callStage !== "reconnecting") || !hasRemoteVideo || isRemoteVideoPlaying) {
      return;
    }
    let checks = 0;
    const nudge = () => {
      checks += 1;
      const el = isMinimized ? miniRemoteVideoRef.current : remoteVideoRef.current;
      const stream = remoteStreamRef.current;
      if (!el || !stream) return;
      if (el.videoWidth > 0 || el.readyState >= 2) {
        setIsRemoteVideoPlaying(true);
        return;
      }
      bindRemoteVideoStream(el, stream);
      if (checks >= 35) {
        clearInterval(interval);
      }
    };
    const interval = setInterval(nudge, 450);
    nudge();
    return () => {
      clearInterval(interval);
    };
  }, [isOpen, isMinimized, callStage, hasRemoteVideo, isRemoteVideoPlaying, bindRemoteVideoStream]);

  // Consecutive RTP delta & element-attachment health monitor during connected video calls
  useEffect(() => {
    if (!isOpen || callStage !== "connected") return;
    const tracker = new RemoteVideoHealthTracker();
    let isChecking = false;

    const checkVideoHealth = async () => {
      if (isChecking || hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current) return;
      const webrtc = webrtcRef.current;
      if (!webrtc) return;
      isChecking = true;
      try {
        const flow = await webrtc.verifyMediaFlow();
        const stream =
          remoteStreamRef.current ||
          webrtc.getRemoteStream() ||
          activeCallSessionService.getActiveSession()?.remoteStream ||
          null;
        const targetEl = isMinimized ? miniRemoteVideoRef.current : remoteVideoRef.current;
        const videoElementStatus = inspectVideoElementHealth(targetEl, stream);
        const decision = tracker.evaluate({ flow, videoElementStatus });

        if (decision.shouldReattachVideoElement && targetEl && stream) {
          console.warn(`[LiveSwap] ${decision.diagnostic}`);
          bindRemoteVideoStream(targetEl, stream);
        }
        if (decision.shouldRequestIceRestart) {
          console.warn(`[LiveSwap] ${decision.diagnostic}`);
          triggerIceRecoveryRef.current?.("Sustained remote video RTP stall", true);
        }
      } catch (_) {
        // INTENTIONAL: Periodic video health poll; retried on next interval.
      } finally {
        isChecking = false;
      }
    };

    const monitorInterval = setInterval(() => {
      void checkVideoHealth();
    }, 3000);
    return () => {
      clearInterval(monitorInterval);
    };
  }, [isOpen, callStage, isMinimized, bindRemoteVideoStream]);

  /**
   * Enterprise-Grade Synthesized Audio Feedback (Chimes, Pings, Clicks)
   */
  const playSynthChime = useCallback((type: "reaction" | "hand") => {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;

      if (type === "reaction") {
        // High-end marimba chord: C5 -> E5 -> G5
        [523.25, 659.25, 783.99].forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, now + idx * 0.05);
          gain.gain.setValueAtTime(0.08, now + idx * 0.05);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.05 + 0.35);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + idx * 0.05);
          osc.stop(now + idx * 0.05 + 0.35);
        });
      } else if (type === "hand") {
        // Two-tone bell ping: 660Hz -> 880Hz
        [660, 880].forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, now + idx * 0.08);
          gain.gain.setValueAtTime(0.09, now + idx * 0.08);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.08 + 0.4);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + idx * 0.08);
          osc.stop(now + idx * 0.08 + 0.4);
        });
      }
    } catch (_) {
      // INTENTIONAL: Optional Web Audio bell chime is non-critical UI feedback.
    }
  }, []);

  /**
   * Trigger floating emoji reactions
   */
  const triggerReactionBurst = useCallback(
    (emoji: string, senderName: string) => {
      playSynthChime("reaction");
      triggerHapticFeedback("light");
      const newItems = Array.from({ length: 6 }).map((_, i) => ({
        id: `${Date.now()}_${Math.random()}`,
        emoji,
        senderName,
        x: 20 + Math.random() * 60,
        key: `${Date.now()}_${i}_${Math.random()}`,
      }));
      setFloatingReactions((prev) => [...prev.slice(-15), ...newItems]);
      setTimeout(() => {
        setFloatingReactions((prev) => prev.filter((r) => !newItems.some((n) => n.key === r.key)));
      }, 3400);
    },
    [playSynthChime]
  );

  const handleSendReaction = useCallback(
    async (emoji: string) => {
      triggerHapticFeedback("medium");
      setIsReactionPickerOpen(false);
      triggerReactionBurst(emoji, currentUserNameRef.current || currentUserName || "You");
      if (activeCallIdRef.current) {
        await callSignalingService.sendReaction(
          activeCallIdRef.current,
          emoji,
          currentUserId,
          currentUserNameRef.current || currentUserName
        );
      }
    },
    [currentUserId, currentUserName, triggerReactionBurst]
  );

  const handleToggleRaiseHand = useCallback(async () => {
    triggerHapticFeedback("medium");
    const next = !isHandRaised;
    setIsHandRaised(next);
    if (next) playSynthChime("hand");
    if (activeCallIdRef.current) {
      await callSignalingService.setHandRaise(
        activeCallIdRef.current,
        next,
        currentUserId,
        currentUserNameRef.current || currentUserName
      );
    }
  }, [isHandRaised, currentUserId, currentUserName, playSynthChime]);

  /**
   * Real-Time Active Speaker Detection & Acoustic Pulse (Apple / Google Meet Style)
   */
  useEffect(() => {
    if (callStage !== "connected") {
      setIsLocalSpeaking(false);
      setIsRemoteSpeaking(false);
      return;
    }

    let audioCtx: AudioContext | null = null;
    let animId: number;

    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      audioCtx = new AudioCtx();

      let localAnalyser: AnalyserNode | null = null;
      let remoteAnalyser: AnalyserNode | null = null;

      if (localStreamRef.current && localStreamRef.current.getAudioTracks().some((t) => t.enabled)) {
        try {
          const localSource = audioCtx.createMediaStreamSource(localStreamRef.current);
          localAnalyser = audioCtx.createAnalyser();
          localAnalyser.fftSize = 64;
          localSource.connect(localAnalyser);
        } catch (_) {
          // INTENTIONAL: Optional local speaking indicator Web Audio analyser.
        }
      }

      if (remoteStreamRef.current && remoteStreamRef.current.getAudioTracks().length > 0) {
        try {
          const remoteSource = audioCtx.createMediaStreamSource(remoteStreamRef.current);
          remoteAnalyser = audioCtx.createAnalyser();
          remoteAnalyser.fftSize = 64;
          remoteSource.connect(remoteAnalyser);
        } catch (_) {
          // INTENTIONAL: Optional remote speaking indicator Web Audio analyser.
        }
      }

      const localData = new Uint8Array(32);
      const remoteData = new Uint8Array(32);
      let lastCheck = 0;

      const analyzeAudio = (now: number) => {
        if (now - lastCheck > 120) {
          lastCheck = now;
          if (localAnalyser && !isAudioMuted) {
            localAnalyser.getByteFrequencyData(localData);
            const sum = localData.reduce((a, b) => a + b, 0);
            setIsLocalSpeaking(sum / localData.length > 14);
          } else {
            setIsLocalSpeaking(false);
          }

          if (remoteAnalyser) {
            remoteAnalyser.getByteFrequencyData(remoteData);
            const sum = remoteData.reduce((a, b) => a + b, 0);
            setIsRemoteSpeaking(sum / remoteData.length > 14);
          } else {
            setIsRemoteSpeaking(false);
          }
        }
        animId = requestAnimationFrame(analyzeAudio);
      };
      animId = requestAnimationFrame(analyzeAudio);
    } catch (_) {
      // INTENTIONAL: Optional speaking-indicator AudioContext setup unsupported on device.
    }

    return () => {
      cancelAnimationFrame(animId);
      if (audioCtx) {
        try {
          audioCtx.close();
        } catch (_) {
          // INTENTIONAL: AudioContext teardown on effect cleanup.
        }
      }
    };
  }, [callStage, isAudioMuted, remoteStreamRevision]);

  /**
   * OFFERER WORKFLOW (Direct Caller or Deterministic smaller UID)
   * Starts PeerConnection, ICE gathering & SDP Offer immediately at t=0ms without waiting for camera warmup.
   */
  const startOffererWorkflow = useCallback(
    async (callId: string, passedMediaOrPromise?: MediaStream | Promise<MediaStream | null> | null) => {
      try {
        console.log(`[LIVE SWAP] AUTO_NEGOTIATION_STARTED: Offerer for call ${callId}`);
        setCallStage("calling");
        setStatusMessage("Calling...");
        setErrorMessage(null);

        // 1. Start Native Foreground Service & fetch cached ICE servers + receiver availability concurrently
        mobileForegroundService.startCallForegroundService({
          partnerName: partnerNameRef.current || partnerName,
          callType: initialCallType,
          sessionId,
          callId,
        }).catch((err) => {
          logWarn("call.foregroundService.start", err);
        });

        const directStream =
          passedMediaOrPromise && typeof (passedMediaOrPromise as any).getTracks === "function"
            ? (passedMediaOrPromise as MediaStream)
            : localStreamRef.current && localStreamRef.current.active
            ? localStreamRef.current
            : null;
        const mediaPromise: Promise<MediaStream | null> = directStream
          ? Promise.resolve(directStream)
          : passedMediaOrPromise && typeof (passedMediaOrPromise as any).then === "function"
          ? (passedMediaOrPromise as Promise<MediaStream | null>)
          : acquireLocalMedia();

        const targetPartnerUid = partnerUidRef.current || partnerUid;
        const [iceServers, isPartnerAlreadyInCall] = await Promise.all([
          WebRTCService.ensureTurnIceServers(),
          targetPartnerUid
            ? callSignalingService.checkUserInCallPresence(targetPartnerUid, {
                sessionId,
                currentUserId,
                callId,
              })
            : Promise.resolve(false),
        ]);
        if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current) return;

        if (isPartnerAlreadyInCall) {
          console.log(`[LiveSwap] Receiver ${targetPartnerUid} is busy on another call`);
          stopOutgoingRingtone(callId);
          playBusyTone(`live_busy_${callId}`);
          setCallStage("ended");
          setStatusMessage(`${partnerNameRef.current} is on another call`);
          isNegotiatingRef.current = false;
          if (busyCloseTimerRef.current) clearTimeout(busyCloseTimerRef.current);
          busyCloseTimerRef.current = setTimeout(() => {
            busyCloseTimerRef.current = null;
            if (activeCallIdRef.current === callId && !hasExplicitlyEndedRef.current) {
              void handleEndCall("Partner is on another call", "busy");
            }
          }, 2400);
          return;
        }

        callSignalingService.setUserInCallPresence(currentUserId, true, {
          sessionId,
          partnerUid: targetPartnerUid,
          callId,
          state: "active",
        }).catch((err) => {
          logWarn("call.presence.update", err);
        });

        const handleConnectedState = () => {
          clearWatchdogTimers();
          if (connectionTimeoutRef.current) {
            clearTimeout(connectionTimeoutRef.current);
            connectionTimeoutRef.current = null;
          }
          if (reconnectTimeoutRef.current) {
            clearTimeout(reconnectTimeoutRef.current);
            reconnectTimeoutRef.current = null;
          }
          if (offererRecoveryTimerRef.current) {
            clearTimeout(offererRecoveryTimerRef.current);
            offererRecoveryTimerRef.current = null;
          }
          if (rtpConfirmTimerRef.current) {
            clearTimeout(rtpConfirmTimerRef.current);
            rtpConfirmTimerRef.current = null;
          }
          iceRestartCountRef.current = 0;
          stopOutgoingRingtone(callId);
          setCallStage("connected");
          setStatusMessage("Connected");
          setErrorMessage(null);
          startDurationTimer();
          callSignalingService.markCallConnected(callId);
          callSignalingService.setActiveCallConnected(callId);
          activeCallSessionService.setCallStage("connected");
          if (currentUserId && partnerUid) {
            void (async () => {
              try {
                let targetChatId = conversationId;
                if (!targetChatId) {
                  const resolved = await getOrCreateConversation(currentUserId, partnerUid, undefined, undefined, { createIfMissing: true });
                  targetChatId = resolved.chatId;
                }
                if (targetChatId) {
                  await logCallToConversation({
                    conversationId: targetChatId,
                    callId,
                    callType: initialCallType,
                    status: "accepted",
                    durationSeconds: 0,
                    callerId: isCaller ? currentUserId : partnerUid,
                    callerName: isCaller ? currentUserName : partnerNameRef.current,
                    receiverId: isCaller ? partnerUid : currentUserId,
                    receiverName: isCaller ? partnerNameRef.current : currentUserName,
                    currentUserId,
                  });
                }
              } catch (err) {
                logWarn("call.history.accepted", err);
              }
            })();
          }
          mobileForegroundService.startCallForegroundService({
            partnerName: partnerNameRef.current,
            callType: initialCallType,
            sessionId,
            callId,
          }).catch((err) => {
            logWarn("call.foregroundService.start", err);
          });
          mobileCallKitService.reportCallConnected(callId).catch((err) => {
            logWarn("call.callKit.connected", err);
          });
          updateDoc(doc(db, "sessions", sessionId), {
            isLive: true,
            liveAt: serverTimestamp(),
          }).catch((err) => {
            logWarn("session.update", err);
          });
        };

        const confirmOffererConnected = async (retryCount = 0) => {
          const pcNow = webrtcRef.current;
          if (!pcNow || hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current) return;
          const verification = await confirmTransportAndMediaConnected(pcNow, "LiveSwap:Offerer");
          if (verification.connected) {
            handleConnectedState();
          } else if (verification.awaitingFirstRtpPacket && retryCount < 180) {
            if (rtpConfirmTimerRef.current) clearTimeout(rtpConfirmTimerRef.current);
            rtpConfirmTimerRef.current = setTimeout(() => {
              rtpConfirmTimerRef.current = null;
              if (!hasExplicitlyEndedRef.current && callStageRef.current !== "connected") {
                void confirmOffererConnected(retryCount + 1);
              }
            }, 100);
          } else if (
            verification.awaitingFirstRtpPacket &&
            !hasExplicitlyEndedRef.current &&
            callStageRef.current !== "connected"
          ) {
            setCallStage("failed");
            setStatusMessage("Connection failed, tap to retry");
            setErrorMessage("No audio/video received from your partner. Please retry.");
          }
        };

        let offererIceRestartCount = 0;
        let lastOffererRestartAt = 0;
        let lastHandledRestartRequestAt = 0;
        let isOffererRestartInFlight = false;

        const triggerOffererIceRestart = async (reason: string, force = false, preferRelayArg?: boolean) => {
          if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current) return;
          const pcNow = webrtc.getConnectionState();
          const iceNow = webrtc.getIceConnectionState();
          if (!force && pcNow === "connected" && (iceNow === "connected" || iceNow === "completed")) return;
          if (!webrtc.isReadyForIceRestart()) {
            console.log(`[LiveSwap WebRTC] Deferring Offerer ICE restart (${reason}): signalingState=${webrtc.getSignalingState()}`);
            return;
          }
          if (isOffererRestartInFlight) return;
          const now = Date.now();
          const minCooldown = offererIceRestartCount === 0 ? 2000 : 3500;
          if (offererIceRestartCount >= 3 || now - lastOffererRestartAt < minCooldown) return;
          isOffererRestartInFlight = true;
          offererIceRestartCount++;
          iceRestartCountRef.current = offererIceRestartCount;
          lastOffererRestartAt = now;
          const preferRelay = preferRelayArg ?? (reason === "answerer request" || force);
          console.warn(`[LiveSwap WebRTC] Triggering Offerer ICE restart #${offererIceRestartCount} (${reason}, preferRelay=${preferRelay})`);
          void webrtc.logIceDiagnosticsSnapshot(`LiveSwap:iceRestart#${offererIceRestartCount}:${reason}`);
          setStatusMessage("Reconnecting call...");
          try {
            callSignalingService.resetIceCandidateCounts(callId, "caller");
            const restartOffer = await webrtc.restartIce({ reason, preferRelay });
            if (restartOffer && activeCallIdRef.current === callId && !hasExplicitlyEndedRef.current) {
              await updateDoc(doc(db, "calls", callId), {
                offer: restartOffer,
                iceRestartAt: serverTimestamp(),
              });
              console.log("[LiveSwap WebRTC] ICE restart offer sent to signaling");
            } else {
              offererIceRestartCount = Math.max(0, offererIceRestartCount - 1);
              iceRestartCountRef.current = offererIceRestartCount;
            }
          } catch (err) {
            console.warn("[LiveSwap WebRTC] ICE restart offer error:", err);
          } finally {
            isOffererRestartInFlight = false;
          }
        };

        const armOffererConnectWatchdog = () => {
          if (
            hasExplicitlyEndedRef.current ||
            hasFullCleanedUpRef.current ||
            callStageRef.current === "connected" ||
            callStageRef.current === "failed" ||
            activeCallIdRef.current !== callId
          ) {
            return;
          }
          if (watchdogArmedCallIdRef.current === callId) return;
          watchdogArmedCallIdRef.current = callId;
          console.log(`[WEBRTC] LiveSwap Offerer watchdog armed for callId=${callId} (8s / 16s / 25s)`);

          const runOffererWatchdogRestart = (label: string, retryOnUnstable: boolean) => {
            if (
              hasExplicitlyEndedRef.current ||
              hasFullCleanedUpRef.current ||
              activeCallIdRef.current !== callId ||
              callStageRef.current === "connected" ||
              callStageRef.current === "failed"
            ) {
              return;
            }
            const pcNow = webrtc.getConnectionState();
            const iceNow = webrtc.getIceConnectionState();
            if (pcNow === "connected") {
              void confirmOffererConnected();
              return;
            }
            if (!webrtc.isReadyForIceRestart()) {
              if (retryOnUnstable) {
                setTimeout(() => runOffererWatchdogRestart(`${label}-retry`, false), 1500);
              }
              return;
            }
            console.warn(`[WEBRTC] LiveSwap Offerer watchdog (${label}): pc=${pcNow}, ice=${iceNow} -> triggering relay ICE restart`);
            void triggerOffererIceRestart(`watchdog-${label}`, true, true);
          };

          watchdog8sTimerRef.current = setTimeout(() => {
            watchdog8sTimerRef.current = null;
            runOffererWatchdogRestart("8s", true);
          }, 8000);

          watchdog16sTimerRef.current = setTimeout(() => {
            watchdog16sTimerRef.current = null;
            runOffererWatchdogRestart("16s", true);
          }, 16000);

          watchdog25sTimerRef.current = setTimeout(() => {
            watchdog25sTimerRef.current = null;
            if (
              hasExplicitlyEndedRef.current ||
              hasFullCleanedUpRef.current ||
              activeCallIdRef.current !== callId ||
              callStageRef.current === "connected"
            ) {
              return;
            }
            if (webrtc.getConnectionState() === "connected") {
              void confirmOffererConnected();
              return;
            }
            console.warn("[WEBRTC] LiveSwap Offerer watchdog reached 25s without connection -> surfacing retry UI");
            void webrtc.logIceDiagnosticsSnapshot("LiveSwap:Offerer:watchdog25s");
            stopOutgoingRingtone(callId);
            clearWatchdogTimers();
            setCallStage("failed");
            setStatusMessage("Connection failed, tap to retry");
            setErrorMessage("Connection failed, tap to retry");
          }, 25000);
        };

        const scheduleOffererPostAnswerRecovery = () => {
          armOffererConnectWatchdog();
        };

        triggerIceRecoveryRef.current = (reason: string, force = false) => {
          void triggerOffererIceRestart(reason, force, force || reason.includes("failed"));
        };

        const webrtc = new WebRTCService({
          onLocalStream: (stream) => {
            activeCallSessionService.updateLocalStream(stream);
            if (localVideoRef.current) {
              localVideoRef.current.srcObject = stream;
              localVideoRef.current.play().catch(() => {
                // INTENTIONAL: Local preview play() rejection is non-fatal.
              });
            }
          },
          onRemoteStream: handleRemoteStream,
          onIceCandidate: (candidate) => {
            callSignalingService.addCallerCandidate(callId, candidate);
          },
          onIceGatheringStateChange: (gatheringState) => {
            if (gatheringState === "complete") {
              callSignalingService.flushIceCandidates("caller", callId);
            }
          },
          onIceRestartNeeded: async () => {
            await triggerOffererIceRestart("onIceRestartNeeded");
          },
          onRenegotiationNeeded: async () => {
            if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || activeCallIdRef.current !== callId) return;
            try {
              const reOffer = await webrtc.createRenegotiationOffer();
              if (reOffer && activeCallIdRef.current === callId && !hasExplicitlyEndedRef.current) {
                await updateDoc(doc(db, "calls", callId), { offer: reOffer });
                console.log("[LiveSwap WebRTC] Sent post-media renegotiation offer");
              }
            } catch (err) {
              console.warn("[LiveSwap WebRTC] Renegotiation offer error:", err);
            }
          },
          onIceConnectionStateChange: (iceState) => {
            if (iceState === "connected" || iceState === "completed") {
              void confirmOffererConnected();
            }
          },
          onConnectionStateChange: (state) => {
            if (state === "connected") {
              offererIceRestartCount = 0;
              void confirmOffererConnected();
            } else if (state === "disconnected") {
              console.warn("[LiveSwap WebRTC] Connection temporarily disconnected on offerer, awaiting ICE recovery...");
              setCallStage("reconnecting");
              setStatusMessage("Reconnecting call…");

              if (!reconnectTimeoutRef.current) {
                reconnectTimeoutRef.current = setTimeout(() => {
                  if (callStageRef.current === "reconnecting") {
                    console.error("[LiveSwap WebRTC] Reconnection timed out after 15s on offerer");
                    setCallStage("failed");
                    setStatusMessage("Connection lost");
                    setErrorMessage("Connection dropped. Please check your network and retry.");
                  }
                }, 15000);
              }
            } else if (state === "failed") {
              if (offererIceRestartCount < 3 && !hasExplicitlyEndedRef.current) {
                console.warn("[LiveSwap WebRTC] Offerer PeerConnection failed, attempting automatic ICE restart...");
                void triggerOffererIceRestart("PeerConnection failed", true, true);
                return;
              }
              console.error("[LiveSwap WebRTC] Connection failed on offerer");
              stopOutgoingRingtone(callId);
              clearWatchdogTimers();
              if (connectionTimeoutRef.current) {
                clearTimeout(connectionTimeoutRef.current);
                connectionTimeoutRef.current = null;
              }
              if (reconnectTimeoutRef.current) {
                clearTimeout(reconnectTimeoutRef.current);
                reconnectTimeoutRef.current = null;
              }
              setCallStage("failed");
              setStatusMessage("Connection failed, tap to retry");
              setErrorMessage("Connection failed, tap to retry");
              updateDoc(doc(db, "sessions", sessionId), {
                isLive: false,
              }).catch((err) => {
                logWarn("session.update", err);
              });
            }
          },
        });

        const directHasLiveVideo = Boolean(
          directStream?.getVideoTracks().some((t) => t.readyState !== "ended")
        );
        const finalOfferIceServers = WebRTCService.hasPendingIceRefresh()
          ? await WebRTCService.ensureTurnIceServers()
          : iceServers;
        if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || activeCallIdRef.current !== callId) return;
        webrtcRef.current = webrtc;
        webrtc.initPeerConnection(finalOfferIceServers, directStream, {
          enableVideo: initialCallType === "video",
          isAnswerer: false,
          requireVideoTrack: initialCallType === "video" && !isVideoMutedRef.current,
        });
        activeCallSessionService.registerSession({
          sessionId,
          callId,
          partnerName: partnerNameRef.current,
          partnerPhoto: partnerPhotoRef.current,
          partnerUid: partnerUidRef.current,
          skillName: skillNameRef.current,
          callType: initialCallType,
          isCaller: true,
          localStream: directStream,
          webrtcService: webrtc,
        });

        // Resolve local camera/mic acquisition AND await serialized replaceTrack binding before Offer SDP creation
        const ensureOffererMediaAttachedPromise: Promise<{
          ready: boolean;
          hasLiveVideo: boolean;
          isAudioOnly: boolean;
          failed?: boolean;
          permissionDenied?: boolean;
        }> = (async () => {
          try {
            if (directStream) {
              const isAudioOnly = !directHasLiveVideo;
              if (isAudioOnly) {
                webrtc.markAudioOnlyFallback();
              }
              await webrtc.attachLocalStream(directStream, { audioOnlyFallback: isAudioOnly });
              return { ready: true, hasLiveVideo: directHasLiveVideo, isAudioOnly };
            }

            const resolvedStream = await mediaPromise;
            if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || webrtcRef.current !== webrtc) {
              resolvedStream?.getTracks().forEach((t) => {
                try {
                  t.stop();
                } catch (_) {
                  // INTENTIONAL: Track stop when call ended mid-acquire.
                }
              });
              return { ready: false, hasLiveVideo: false, isAudioOnly: false };
            }
            if (!resolvedStream) {
              webrtc.markAudioOnlyFallback();
              return {
                ready: false,
                hasLiveVideo: false,
                isAudioOnly: false,
                failed: true,
                permissionDenied: mediaPermissionDeniedRef.current,
              };
            }

            const hasLiveVideo = resolvedStream.getVideoTracks().some((t) => t.readyState !== "ended");
            const isAudioOnly = !hasLiveVideo;
            if (isAudioOnly) {
              webrtc.markAudioOnlyFallback();
            }
            localStreamRef.current = resolvedStream;
            setIsLocalVideoPlaying(true);
            await webrtc.attachLocalStream(resolvedStream, { audioOnlyFallback: isAudioOnly });
            return { ready: true, hasLiveVideo, isAudioOnly };
          } catch (mediaErr) {
            console.warn("[LiveSwap WebRTC] Offerer media attachment failed:", mediaErr);
            return { ready: false, hasLiveVideo: false, isAudioOnly: false, failed: true };
          }
        })();

        // Configure Mobile Speaker Audio non-blockingly in background
        mobileAudioRoutingService.setAudioRoute("speaker", remoteAudioRef.current).catch((err) => {
          logWarn("call.audioRoute.set", err);
        });

        // 2. 35s outgoing ringing timeout: after 35s, silence ringtone and transition to open meeting room waiting for partner
        if (connectionTimeoutRef.current) clearTimeout(connectionTimeoutRef.current);
        connectionTimeoutRef.current = setTimeout(() => {
          if (activeCallIdRef.current === callId && (callStageRef.current === "calling" || callStageRef.current === "ringing")) {
            console.log("[LiveSwap] Ringing completed. Keeping meeting room live in waiting state for partner");
            stopOutgoingRingtone(callId);
            setCallStage("waiting");
            setStatusMessage(`Waiting for ${partnerNameRef.current} to join…`);
          }
        }, 35000);

        // Wait for real media resolution AND confirmed RTCPeerConnection track attachment before Offer SDP
        const offererMediaStatus = await ensureOffererMediaAttachedPromise;
        if (!offererMediaStatus.ready) {
          stopOutgoingRingtone(callId);
          if (connectionTimeoutRef.current) {
            clearTimeout(connectionTimeoutRef.current);
            connectionTimeoutRef.current = null;
          }
          isNegotiatingRef.current = false;
          if (offererMediaStatus.permissionDenied || offererMediaStatus.failed) {
            void terminateCallForPermissionDeniedRef.current("Permission denied");
          }
          return;
        }
        if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || activeCallIdRef.current !== callId) return;

        // 3. Generate SDP Offer (enforcing bound video track whenever video is intended) and initiate call atomically
        const shouldRequireVideoOnOffer =
          offererMediaStatus.hasLiveVideo && !isVideoMutedRef.current;
        const offer = await webrtc.createOffer({
          requireVideoTrack: shouldRequireVideoOnOffer,
        });
        if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || activeCallIdRef.current !== callId) return;

        console.log(`[TIMING] T0_CALL_INITIATED_LIVESWAP: callId=${callId} sessionId=${sessionId}`);
        await callSignalingService.initiateCall({
          callId,
          sessionId,
          ...(conversationId ? { conversationId } : {}),
          callerId: auth.currentUser?.uid || currentUserId,
          callerName: currentUserNameRef.current || currentUserName,
          callerPhoto: currentUserPhotoRef.current || currentUserPhoto,
          receiverId: partnerUidRef.current || partnerUid,
          receiverName: partnerNameRef.current || partnerName,
          receiverPhoto: partnerPhotoRef.current || partnerPhoto,
          callType: isVideoMutedRef.current ? "audio" : "video",
          skillName: skillNameRef.current || skillName,
          offer,
        });
        if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || activeCallIdRef.current !== callId) return;

        // 4. Attach call doc + calleeCandidates listeners AFTER calls/{callId} exists in Firestore
        let lastHandledAnswerSdp = "";
        unsubCallRef.current = callSignalingService.listenToCall(
          callId,
          async (callData) => {
            if (!callData || hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || activeCallIdRef.current !== callId) return;

            if (callData.status === "ringing") {
              if (callStageRef.current !== "ringing") {
                setCallStage("ringing");
                setStatusMessage("Ringing...");
                startOutgoingRingtone(callId);
              }
            }

            if (callData.status === "accepting" || (callData.status as any) === "connecting") {
              stopOutgoingRingtone(callId);
              if (callStageRef.current !== "connected" && callStageRef.current !== "reconnecting") {
                setCallStage("connecting");
                setStatusMessage("Connecting...");
              }
              armOffererConnectWatchdog();
            }

            if (isBusyCallOutcome(callData)) {
              stopOutgoingRingtone(callId);
              playBusyTone(`live_busy_${callId}`);
              await cleanupActiveCall("Partner is on another call");
              setCallStage("ended");
              setStatusMessage(`${partnerNameRef.current} is on another call`);
              if (busyCloseTimerRef.current) clearTimeout(busyCloseTimerRef.current);
              busyCloseTimerRef.current = setTimeout(() => {
                busyCloseTimerRef.current = null;
                if (activeCallIdRef.current === callId && !hasExplicitlyEndedRef.current) {
                  void handleEndCall("Partner is on another call", "busy");
                }
              }, 2400);
              return;
            }

            if (callData.status === "rejected") {
              stopOutgoingRingtone(callId);
              cleanupActiveCall("Call declined");
              setCallStage("ended");
              setStatusMessage(`${partnerNameRef.current} declined the call.`);
              setTimeout(() => {
                if (!hasExplicitlyEndedRef.current) {
                  void handleEndCall("Call declined");
                }
              }, 1500);
              return;
            }

            if (callData.status === "ended" || (callData.status as any) === "cancelled") {
              if (callData.endReason === "glare_merged") {
                console.log(`[LiveSwap] Ignoring glare_merged on offerer listener for ${callId}`);
                return;
              }
              stopOutgoingRingtone(callId);
              playCallEnded(`call_ended_${callId}`);
              const targetCallId = activeCallIdRef.current || callId;
              activeCallSessionService.endActiveCallExplicitly("Remote peer left the call", targetCallId);
              await cleanupActiveCall("Remote peer left the call");
              activeCallIdRef.current = null;
              hasInitiatedRef.current = false;
              if (sessionId) {
                updateDoc(doc(db, "sessions", sessionId), {
                  currentCallId: null,
                  currentCallCallerId: null,
                }).catch((err) => {
                  logWarn("session.update", err);
                });
              }
              setCallStage("waiting");
              setStatusMessage(`${partnerNameRef.current} left the call`);
              setPartnerLeftPrompt(true);
              return;
            }

            if (callData.status === "connected" || (callData as any).status === "in_call") {
              stopAllCallSounds(callId);
              void confirmOffererConnected();
            }

            // Real-time synchronization of screen sharing state
            if (callData.isScreenSharing) {
              const isLocalSharing = isSharingScreenRef.current || (callData.screenSharingUid && callData.screenSharingUid === currentUserId);
              if (!isLocalSharing) {
                setIsRemoteSharingScreen(true);
                setScreenSharingPresenterName(callData.screenSharingName || partnerNameRef.current || "Partner");
              } else {
                setIsRemoteSharingScreen(false);
              }
            } else {
              setIsRemoteSharingScreen(false);
              setScreenPan({ x: 0, y: 0 });
              setScreenZoomLevel(1);
            }

            // Real-time synchronization of floating emoji reactions
            if (callData.latestReaction && callData.latestReaction.id !== lastReactionIdRef.current) {
              lastReactionIdRef.current = callData.latestReaction.id;
              if (callData.latestReaction.senderId !== currentUserId) {
                triggerReactionBurst(callData.latestReaction.emoji, callData.latestReaction.senderName);
              }
            }

            // Real-time synchronization of Raise Hand status
            if (callData.raisedHand) {
              if (callData.raisedHand.userId !== currentUserId) {
                setPartnerHandRaised(callData.raisedHand.userName || partnerNameRef.current || "Partner");
              } else {
                setPartnerHandRaised(null);
              }
            } else {
              setPartnerHandRaised(null);
            }

            // Real-time synchronization of Laser Pointer on screen share
            if (callData.laserPointer) {
              if (callData.laserPointer.userId !== currentUserId) {
                setRemoteLaser({
                  x: callData.laserPointer.x,
                  y: callData.laserPointer.y,
                  senderName: partnerNameRef.current || "Partner",
                });
              }
            } else {
              setRemoteLaser(null);
            }

            if (
              callData.iceRestartRequestedAt &&
              callData.iceRestartRequestedAt > lastHandledRestartRequestAt
            ) {
              lastHandledRestartRequestAt = callData.iceRestartRequestedAt;
              void triggerOffererIceRestart("answerer request", true);
            }

            if (callData.answer && callData.answer.sdp !== lastHandledAnswerSdp) {
              lastHandledAnswerSdp = callData.answer.sdp;
              console.log(`[SIGNALING] ANSWER_RECEIVED on offerer for call ${callId}`);
              stopOutgoingRingtone(callId);
              if (callStageRef.current !== "connected" && callStageRef.current !== "reconnecting") {
                setCallStage("connecting");
                setStatusMessage("Connecting...");
              }
              await webrtc.setRemoteAnswer(callData.answer.sdp);
              scheduleOffererPostAnswerRecovery();
            }
          },
          (listenErr) => {
            if (isFirestoreQuotaExceededError(listenErr)) {
              stopOutgoingRingtone(callId);
              setCallStage("failed");
              setStatusMessage("Daily database quota exceeded");
              setErrorMessage("Firestore daily free read quota reached. Please try again tomorrow or upgrade your Firebase plan.");
            }
          }
        );

        unsubCandidatesRef.current = callSignalingService.listenToCalleeCandidates(
          callId,
          (cand) => {
            console.log("[WEBRTC_ICE_CANDIDATE_RECEIVED]");
            webrtc.addIceCandidate(cand);
          }
        );
      } catch (err: any) {
        console.error("[LiveSwap WebRTC] Error in Offerer workflow:", err);
        stopOutgoingRingtone(callId);
        setCallStage("failed");
        setErrorMessage(
          isFirestoreQuotaExceededError(err)
            ? "Firestore daily free read quota reached. Please try again tomorrow or upgrade your Firebase plan."
            : err?.message || "Failed to negotiate connection."
        );
        isNegotiatingRef.current = false;
      }
    },
    [
      acquireLocalMedia,
      handleRemoteStream,
      currentUserId,
      sessionId,
      startDurationTimer,
      cleanupActiveCall,
      handleEndCall,
      clearWatchdogTimers,
    ]
  );

  /**
   * ANSWERER WORKFLOW (Direct Answerer or Deterministic larger UID)
   * Initializes PeerConnection & Signaling listeners immediately at t=0ms without waiting for camera warmup.
   */
  const startAnswererWorkflow = useCallback(
    async (callId: string, passedMediaOrPromise?: MediaStream | Promise<MediaStream | null> | null) => {
      try {
        console.log(`[LIVE SWAP] AUTO_NEGOTIATION_STARTED: Answerer for call ${callId}`);
        callSignalingService.setUserInCallPresence(currentUserId, true, {
          sessionId,
          partnerUid: partnerUidRef.current || partnerUid,
          callId,
          state: "active",
        }).catch((err) => {
          logWarn("call.presence.update", err);
        });
        setCallStage("connecting");
        setStatusMessage("Connecting...");
        setErrorMessage(null);

        let answererRestartRequests = 0;
        let lastAnswererRestartReqAt = 0;
        let isAnswererRestartInFlight = false;
        const requestOffererIceRestart = (reason: string, force = false) => {
          if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current) return;
          const pcNow = webrtcRef.current?.getConnectionState();
          const iceNow = webrtcRef.current?.getIceConnectionState();
          if (!force && pcNow === "connected" && (iceNow === "connected" || iceNow === "completed")) return;
          if (isAnswererRestartInFlight) return;
          const now = Date.now();
          const minCooldown = answererRestartRequests === 0 ? 2500 : 4000;
          if (answererRestartRequests >= 3 || now - lastAnswererRestartReqAt < minCooldown) return;
          isAnswererRestartInFlight = true;
          answererRestartRequests++;
          lastAnswererRestartReqAt = now;
          console.log(`[LiveSwap WebRTC] Answerer requesting ICE restart #${answererRestartRequests} (${reason})`);
          callSignalingService
            .requestIceRestart(callId)
            .catch((err) => {
              logWarn("call.iceRestart", err);
            })
            .finally(() => {
              isAnswererRestartInFlight = false;
            });
        };

        triggerIceRecoveryRef.current = (reason: string, force = false) => {
          requestOffererIceRestart(reason, force);
        };

        // Start Answerer Connect Watchdog: 8s -> 16s -> 25s -> retry UI
        const startAnswererNegotiationTimers = (_options?: { startRecoveryTimer?: boolean }) => {
          if (
            hasExplicitlyEndedRef.current ||
            hasFullCleanedUpRef.current ||
            callStageRef.current === "connected" ||
            callStageRef.current === "failed" ||
            activeCallIdRef.current !== callId
          ) {
            return;
          }
          if (watchdogArmedCallIdRef.current === callId) return;
          watchdogArmedCallIdRef.current = callId;
          console.log(`[WEBRTC] LiveSwap Answerer watchdog armed for callId=${callId} (8s / 16s / 25s)`);

          const runAnswererRestartCheck = (label: string) => {
            if (
              hasExplicitlyEndedRef.current ||
              hasFullCleanedUpRef.current ||
              activeCallIdRef.current !== callId ||
              callStageRef.current === "connected" ||
              callStageRef.current === "failed"
            ) {
              return;
            }
            const pcNow = webrtcRef.current?.getConnectionState();
            const iceNow = webrtcRef.current?.getIceConnectionState();
            if (pcNow === "connected") {
              void confirmAnswererConnected();
              return;
            }
            console.warn(`[WEBRTC] LiveSwap Answerer watchdog (${label}): pc=${pcNow}, ice=${iceNow} -> requesting relay ICE restart`);
            requestOffererIceRestart(`watchdog-${label}`, true);
          };

          watchdog8sTimerRef.current = setTimeout(() => {
            watchdog8sTimerRef.current = null;
            runAnswererRestartCheck("8s");
          }, 8000);

          watchdog16sTimerRef.current = setTimeout(() => {
            watchdog16sTimerRef.current = null;
            runAnswererRestartCheck("16s");
          }, 16000);

          watchdog25sTimerRef.current = setTimeout(() => {
            watchdog25sTimerRef.current = null;
            if (
              hasExplicitlyEndedRef.current ||
              hasFullCleanedUpRef.current ||
              activeCallIdRef.current !== callId ||
              callStageRef.current === "connected"
            ) {
              return;
            }
            const pcNow = webrtcRef.current?.getConnectionState();
            const iceNow = webrtcRef.current?.getIceConnectionState();
            if (pcNow === "connected" || iceNow === "connected" || iceNow === "completed") {
              void confirmAnswererConnected();
              return;
            }
            console.warn("[WEBRTC] LiveSwap Answerer watchdog reached 25s without connection -> surfacing retry UI");
            void webrtcRef.current?.logIceDiagnosticsSnapshot("LiveSwap:Answerer:watchdog25s");
            clearWatchdogTimers();
            setCallStage("failed");
            setStatusMessage("Connection failed, tap to retry");
            setErrorMessage("Connection failed, tap to retry");
          }, 25000);
        };

        // 1. Start Native Foreground Service EARLY in parallel
        mobileForegroundService.startCallForegroundService({
          partnerName: partnerNameRef.current || partnerName,
          callType: initialCallType,
          sessionId,
          callId,
        }).catch((err) => {
          logWarn("call.foregroundService.start", err);
        });

        const directStream =
          passedMediaOrPromise && typeof (passedMediaOrPromise as any).getTracks === "function"
            ? (passedMediaOrPromise as MediaStream)
            : localStreamRef.current && localStreamRef.current.active
            ? localStreamRef.current
            : null;
        const mediaPromise: Promise<MediaStream | null> = directStream
          ? Promise.resolve(directStream)
          : passedMediaOrPromise && typeof (passedMediaOrPromise as any).then === "function"
          ? (passedMediaOrPromise as Promise<MediaStream | null>)
          : acquireLocalMedia();

        const iceServers = await WebRTCService.ensureTurnIceServers();
        if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current) return;

        const handleConnectedState = () => {
          clearWatchdogTimers();
          if (connectionTimeoutRef.current) {
            clearTimeout(connectionTimeoutRef.current);
            connectionTimeoutRef.current = null;
          }
          if (reconnectTimeoutRef.current) {
            clearTimeout(reconnectTimeoutRef.current);
            reconnectTimeoutRef.current = null;
          }
          if (answererRecoveryTimerRef.current) {
            clearTimeout(answererRecoveryTimerRef.current);
            answererRecoveryTimerRef.current = null;
          }
          if (rtpConfirmTimerRef.current) {
            clearTimeout(rtpConfirmTimerRef.current);
            rtpConfirmTimerRef.current = null;
          }
          iceRestartCountRef.current = 0;
          stopIncomingCallRingtone(callId);
          setCallStage("connected");
          setStatusMessage("Connected");
          setErrorMessage(null);
          startDurationTimer();
          callSignalingService.markCallConnected(callId);
          callSignalingService.setActiveCallConnected(callId);
          activeCallSessionService.setCallStage("connected");
          if (currentUserId && partnerUid) {
            void (async () => {
              try {
                let targetChatId = conversationId;
                if (!targetChatId) {
                  const resolved = await getOrCreateConversation(currentUserId, partnerUid, undefined, undefined, { createIfMissing: true });
                  targetChatId = resolved.chatId;
                }
                if (targetChatId) {
                  await logCallToConversation({
                    conversationId: targetChatId,
                    callId,
                    callType: initialCallType,
                    status: "accepted",
                    durationSeconds: 0,
                    callerId: isCaller ? currentUserId : partnerUid,
                    callerName: isCaller ? currentUserName : partnerNameRef.current,
                    receiverId: isCaller ? partnerUid : currentUserId,
                    receiverName: isCaller ? partnerNameRef.current : currentUserName,
                    currentUserId,
                  });
                }
              } catch (err) {
                logWarn("call.history.accepted", err);
              }
            })();
          }
          mobileForegroundService.startCallForegroundService({
            partnerName: partnerNameRef.current,
            callType: initialCallType,
            sessionId,
            callId,
          }).catch((err) => {
            logWarn("call.foregroundService.start", err);
          });
          mobileCallKitService.reportCallConnected(callId).catch((err) => {
            logWarn("call.callKit.connected", err);
          });
          updateDoc(doc(db, "sessions", sessionId), {
            isLive: true,
            liveAt: serverTimestamp(),
          }).catch((err) => {
            logWarn("session.update", err);
          });
        };

        const confirmAnswererConnected = async (retryCount = 0) => {
          const pcNow = webrtcRef.current;
          if (!pcNow || hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current) return;
          const verification = await confirmTransportAndMediaConnected(pcNow, "LiveSwap:Answerer");
          if (verification.connected) {
            handleConnectedState();
          } else if (verification.awaitingFirstRtpPacket && retryCount < 180) {
            if (rtpConfirmTimerRef.current) clearTimeout(rtpConfirmTimerRef.current);
            rtpConfirmTimerRef.current = setTimeout(() => {
              rtpConfirmTimerRef.current = null;
              if (!hasExplicitlyEndedRef.current && callStageRef.current !== "connected") {
                void confirmAnswererConnected(retryCount + 1);
              }
            }, 100);
          } else if (
            verification.awaitingFirstRtpPacket &&
            !hasExplicitlyEndedRef.current &&
            callStageRef.current !== "connected"
          ) {
            setCallStage("failed");
            setStatusMessage("Connection failed, tap to retry");
            setErrorMessage("No audio/video received from your partner. Please retry.");
          }
        };

        const webrtc = new WebRTCService({
          onLocalStream: (stream) => {
            activeCallSessionService.updateLocalStream(stream);
            if (localVideoRef.current) {
              localVideoRef.current.srcObject = stream;
              localVideoRef.current.play().catch(() => {
                // INTENTIONAL: Local preview play() rejection is non-fatal.
              });
            }
          },
          onRemoteStream: handleRemoteStream,
          onIceCandidate: (candidate) => {
            callSignalingService.addCalleeCandidate(callId, candidate);
          },
          onIceGatheringStateChange: (gatheringState) => {
            if (gatheringState === "complete") {
              callSignalingService.flushIceCandidates("callee", callId);
            }
          },
          onIceRestartNeeded: () => {
            console.warn("[LiveSwap WebRTC] ICE restart needed on answerer, requesting remote restart offer...");
            requestOffererIceRestart("onIceRestartNeeded");
            setCallStage("reconnecting");
            setStatusMessage("Reconnecting call…");
          },
          onRenegotiationNeeded: () => {
            if (!hasExplicitlyEndedRef.current && !hasFullCleanedUpRef.current && activeCallIdRef.current === callId) {
              callSignalingService.requestIceRestart(callId).catch((err) => {
                logWarn("call.iceRestart", err);
              });
            }
          },
          onIceConnectionStateChange: (iceState) => {
            if (iceState === "connected" || iceState === "completed") {
              void confirmAnswererConnected();
            }
          },
          onConnectionStateChange: (state) => {
            if (state === "connected") {
              answererRestartRequests = 0;
              void confirmAnswererConnected();
            } else if (state === "disconnected") {
              console.warn("[LiveSwap WebRTC] Connection temporarily disconnected on answerer, attempting recovery...");
              setCallStage("reconnecting");
              setStatusMessage("Reconnecting call…");

              if (!reconnectTimeoutRef.current) {
                reconnectTimeoutRef.current = setTimeout(() => {
                  if (callStageRef.current === "reconnecting") {
                    console.error("[LiveSwap WebRTC] Reconnection timed out after 15s on answerer");
                    setCallStage("failed");
                    setStatusMessage("Connection lost");
                    setErrorMessage("Connection dropped. Please check your network and retry.");
                  }
                }, 15000);
              }
            } else if (state === "failed") {
              if (answererRestartRequests < 3 && !hasExplicitlyEndedRef.current) {
                console.warn("[LiveSwap WebRTC] Answerer connection failed transiently, requesting Offerer ICE restart...");
                requestOffererIceRestart("PeerConnection failed", true);
                setCallStage("reconnecting");
                setStatusMessage("Reconnecting call...");
                return;
              }
              console.error("[LiveSwap WebRTC] Connection failed on answerer");
              clearWatchdogTimers();
              if (connectionTimeoutRef.current) {
                clearTimeout(connectionTimeoutRef.current);
                connectionTimeoutRef.current = null;
              }
              if (reconnectTimeoutRef.current) {
                clearTimeout(reconnectTimeoutRef.current);
                reconnectTimeoutRef.current = null;
              }
              setCallStage("failed");
              setStatusMessage("Connection failed, tap to retry");
              setErrorMessage("Connection failed, tap to retry");
              updateDoc(doc(db, "sessions", sessionId), {
                isLive: false,
              }).catch((err) => {
                logWarn("session.update", err);
              });
            }
          },
        });

        const finalAnswerIceServers = WebRTCService.hasPendingIceRefresh()
          ? await WebRTCService.ensureTurnIceServers()
          : iceServers;
        if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || activeCallIdRef.current !== callId) return;
        console.log(`[CALL_ATTACH] callId=${callId} sessionId=${sessionId}`);
        webrtcRef.current = webrtc;
        webrtc.initPeerConnection(finalAnswerIceServers, directStream, {
          enableVideo: initialCallType === "video",
          isAnswerer: true,
          requireVideoTrack: initialCallType === "video" && !isVideoMutedRef.current,
        });
        console.log("[WEBRTC_PC_CREATED]");
        startAnswererNegotiationTimers();

        activeCallSessionService.registerSession({
          sessionId,
          callId,
          partnerName: partnerNameRef.current,
          partnerPhoto: partnerPhotoRef.current,
          partnerUid: partnerUidRef.current,
          skillName: skillNameRef.current,
          callType: initialCallType,
          isCaller: false,
          localStream: directStream,
          webrtcService: webrtc,
        });

        // Resolve local camera/mic acquisition AND register local stream safely for Answerer mid-matched binding
        const ensureAnswererMediaAttachedPromise: Promise<{
          ready: boolean;
          hasLiveVideo: boolean;
          isAudioOnly: boolean;
          failed?: boolean;
        }> = (async () => {
          try {
            if (directStream) {
              const hasLiveVideo = directStream.getVideoTracks().some((t) => t.readyState !== "ended");
              const isAudioOnly = !hasLiveVideo;
              if (isAudioOnly) {
                webrtc.markAudioOnlyFallback();
              }
              await webrtc.attachLocalStream(directStream, { audioOnlyFallback: isAudioOnly });
              return { ready: true, hasLiveVideo, isAudioOnly };
            }

            const resolvedStream = await mediaPromise;
            if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || webrtcRef.current !== webrtc) {
              resolvedStream?.getTracks().forEach((t) => {
                try {
                  t.stop();
                } catch (_) {
                  // INTENTIONAL: Track stop when call ended while awaiting local media.
                }
              });
              return { ready: false, hasLiveVideo: false, isAudioOnly: false };
            }

            const resolved = await resolveAnswererMediaWithFallback({
              primaryStream: resolvedStream,
              primaryErrorType: mediaPermissionDeniedRef.current ? "denied" : undefined,
              wantVideo: initialCallType === "video" && !isVideoMutedRef.current,
              tryAudioFallback: async () => {
                const audioOnlyRes = await mobilePermissionService.acquireCallMediaStream({
                  video: false,
                  audio: true,
                });
                return {
                  stream: audioOnlyRes.success ? audioOnlyRes.stream : null,
                  error: audioOnlyRes.error,
                  errorType: audioOnlyRes.errorType,
                };
              },
            });

            if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || webrtcRef.current !== webrtc) {
              resolved.stream?.getTracks().forEach((t) => {
                try {
                  t.stop();
                } catch (_) {
                  // INTENTIONAL: Track stop when call ended while awaiting fallback media.
                }
              });
              return { ready: false, hasLiveVideo: false, isAudioOnly: false };
            }

            if (resolved.permissionDenied || !resolved.ready) {
              webrtc.markAudioOnlyFallback();
              void terminateCallForPermissionDeniedRef.current("Permission denied");
              return { ready: false, hasLiveVideo: false, isAudioOnly: false, failed: true };
            }

            if (resolved.receiveOnlyFallback || !resolved.stream) {
              console.warn("[LiveSwap WebRTC] Answerer local media unavailable; answering in receive-only mode so call connects");
              webrtc.markAudioOnlyFallback();
              isVideoMutedRef.current = true;
              setIsVideoMuted(true);
              setErrorMessage(null);
              setCallStage("connecting");
              setStatusMessage("Connecting...");
              return { ready: true, hasLiveVideo: false, isAudioOnly: true };
            }

            const finalStream = resolved.stream;
            const hasLiveVideo = resolved.hasLiveVideo;
            const isAudioOnly = resolved.isAudioOnly;
            if (isAudioOnly) {
              webrtc.markAudioOnlyFallback();
              isVideoMutedRef.current = true;
              setIsVideoMuted(true);
            }
            localStreamRef.current = finalStream;
            setIsLocalVideoPlaying(true);
            activeCallSessionService.updateLocalStream(finalStream);
            await webrtc.attachLocalStream(finalStream, { audioOnlyFallback: isAudioOnly });
            return { ready: true, hasLiveVideo, isAudioOnly };
          } catch (mediaErr) {
            console.warn("[LiveSwap WebRTC] Answerer media attachment failed; falling back to receive-only answer:", mediaErr);
            webrtc.markAudioOnlyFallback();
            return { ready: true, hasLiveVideo: false, isAudioOnly: true };
          }
        })();

        // 2. Configure Mobile Speaker Audio non-blockingly
        mobileAudioRoutingService.setAudioRoute("speaker", remoteAudioRef.current).catch((err) => {
          logWarn("call.audioRoute.set", err);
        });

        // 3. Listen for Caller's ICE Candidates in real-time (delivers all existing & streaming candidates)
        unsubCandidatesRef.current = callSignalingService.listenToCallerCandidates(
          callId,
          (cand) => {
            console.log("[WEBRTC_ICE_CANDIDATE_RECEIVED]");
            webrtc.addIceCandidate(cand);
          }
        );

        // 4. Listen for the Offer document and generate Answer deterministically after local media settles
        let lastHandledOfferSdp = "";
        let lastSentAnswerSdp = "";
        let offerHandlingChain: Promise<void> = Promise.resolve();
        unsubCallRef.current = callSignalingService.listenToCall(callId, async (callData) => {
          if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || activeCallIdRef.current !== callId) return;
          if (!callData) {
            playCallEnded(`call_ended_${callId}`);
            const targetCallId = activeCallIdRef.current || callId;
            activeCallSessionService.endActiveCallExplicitly("Call no longer available", targetCallId);
            await cleanupActiveCall("Call no longer available");
            activeCallIdRef.current = null;
            hasInitiatedRef.current = false;
            setCallStage("waiting");
            setStatusMessage(`${partnerNameRef.current} left the call`);
            setPartnerLeftPrompt(true);
            return;
          }

          if (callData.status === "accepting") {
            if (callStageRef.current !== "connected" && callStageRef.current !== "reconnecting") {
              setCallStage("connecting");
              setStatusMessage("Connecting...");
            }
          }

          if (isBusyCallOutcome(callData)) {
            stopIncomingCallRingtone(callId);
            playBusyTone(`live_busy_${callId}`);
            await cleanupActiveCall("Partner is on another call");
            setCallStage("ended");
            setStatusMessage(`${partnerNameRef.current} is on another call`);
            if (busyCloseTimerRef.current) clearTimeout(busyCloseTimerRef.current);
            busyCloseTimerRef.current = setTimeout(() => {
              busyCloseTimerRef.current = null;
              if (activeCallIdRef.current === callId && !hasExplicitlyEndedRef.current) {
                void handleEndCall("Partner is on another call", "busy");
              }
            }, 2400);
            return;
          }

          if (callData.status === "ended" || (callData.status as any) === "cancelled" || callData.status === "rejected" || (callData.status as any) === "missed") {
            if (callData.endReason === "glare_merged") {
              console.log(`[LiveSwap] Ignoring glare_merged on answerer listener for ${callId}`);
              return;
            }
            playCallEnded(`call_ended_${callId}`);
            const targetCallId = activeCallIdRef.current || callId;
            activeCallSessionService.endActiveCallExplicitly("Remote peer left the call", targetCallId);
            await cleanupActiveCall("Remote peer left the call");
            activeCallIdRef.current = null;
            hasInitiatedRef.current = false;
            if (sessionId) {
              updateDoc(doc(db, "sessions", sessionId), {
                currentCallId: null,
                currentCallCallerId: null,
              }).catch((err) => {
                logWarn("session.update", err);
              });
            }
            setCallStage("waiting");
            setStatusMessage(`${partnerNameRef.current} left the call`);
            setPartnerLeftPrompt(true);
            return;
          }

          if (callData.status === "connected" || (callData as any).status === "in_call") {
            stopAllCallSounds(callId);
            void confirmAnswererConnected();
          }

          // Real-time synchronization of screen sharing state
          if (callData.isScreenSharing) {
            const isLocalSharing = isSharingScreenRef.current || (callData.screenSharingUid && callData.screenSharingUid === currentUserId);
            if (!isLocalSharing) {
              setIsRemoteSharingScreen(true);
              setScreenSharingPresenterName(callData.screenSharingName || partnerNameRef.current || "Partner");
            } else {
              setIsRemoteSharingScreen(false);
            }
          } else {
            setIsRemoteSharingScreen(false);
            setScreenPan({ x: 0, y: 0 });
            setScreenZoomLevel(1);
          }

          // Real-time synchronization of floating emoji reactions
          if (callData.latestReaction && callData.latestReaction.id !== lastReactionIdRef.current) {
            lastReactionIdRef.current = callData.latestReaction.id;
            if (callData.latestReaction.senderId !== currentUserId) {
              triggerReactionBurst(callData.latestReaction.emoji, callData.latestReaction.senderName);
            }
          }

          // Real-time synchronization of Raise Hand status
          if (callData.raisedHand) {
            if (callData.raisedHand.userId !== currentUserId) {
              setPartnerHandRaised(callData.raisedHand.userName || partnerNameRef.current || "Partner");
            } else {
              setPartnerHandRaised(null);
            }
          } else {
            setPartnerHandRaised(null);
          }

          // Real-time synchronization of Laser Pointer on screen share
          if (callData.laserPointer) {
            if (callData.laserPointer.userId !== currentUserId) {
              setRemoteLaser({
                x: callData.laserPointer.x,
                y: callData.laserPointer.y,
                senderName: partnerNameRef.current || "Partner",
              });
            }
          } else {
            setRemoteLaser(null);
          }

          if (callData.offer && callData.offer.sdp && callData.offer.sdp !== lastHandledOfferSdp) {
            const incomingOfferSdp = callData.offer.sdp;
            const isRestartOrRenegotiationOffer = Boolean(lastHandledOfferSdp);
            lastHandledOfferSdp = incomingOfferSdp;
            if (isRestartOrRenegotiationOffer) {
              callSignalingService.resetIceCandidateCounts(callId, "callee");
            }
            console.log("[WEBRTC_OFFER_FOUND]");
            console.log(`[LIVE SWAP] Offer received on Answerer for call ${callId}. Ensuring local media is attached before answering...`);
            if (callStageRef.current !== "connected" && callStageRef.current !== "reconnecting") {
              setCallStage("connecting");
              setStatusMessage("Connecting...");
            }
            offerHandlingChain = offerHandlingChain
              .then(async () => {
                const answererMediaStatus = await ensureAnswererMediaAttachedPromise;
                if (!answererMediaStatus.ready) {
                  isNegotiatingRef.current = false;
                  return;
                }
                if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || activeCallIdRef.current !== callId) return;

                startAnswererNegotiationTimers({ startRecoveryTimer: false });
                const shouldRequireVideoOnAnswer =
                  answererMediaStatus.hasLiveVideo && !isVideoMutedRef.current;
                const answer = await webrtc.createAnswer(incomingOfferSdp, {
                  requireVideoTrack: shouldRequireVideoOnAnswer,
                  iceGatheringTimeoutMs: 0,
                });
                console.log("[WEBRTC_REMOTE_DESCRIPTION_SET]");
                console.log("[WEBRTC_ANSWER_CREATED]");
                if (hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || activeCallIdRef.current !== callId) return;
                if (answer.sdp && answer.sdp === lastSentAnswerSdp) return;
                lastSentAnswerSdp = answer.sdp;
                await callSignalingService.answerCall(callId, answer);
                startAnswererNegotiationTimers({ startRecoveryTimer: true });
                console.log("[WEBRTC_ANSWER_STORED]");
              })
              .catch((ansErr) => {
                console.warn("[LiveSwap WebRTC] Error handling offer on Answerer:", ansErr);
              });
          }
          },
          (listenErr) => {
            if (isFirestoreQuotaExceededError(listenErr)) {
              stopIncomingCallRingtone(callId);
              setCallStage("failed");
              setStatusMessage("Daily database quota exceeded");
              setErrorMessage("Firestore daily free read quota reached. Please try again tomorrow or upgrade your Firebase plan.");
            }
          }
        );
      } catch (err: any) {
        console.error("[LiveSwap WebRTC] Error in Answerer workflow:", err);
        setCallStage("failed");
        setErrorMessage(
          isFirestoreQuotaExceededError(err)
            ? "Firestore daily free read quota reached. Please try again tomorrow or upgrade your Firebase plan."
            : err?.message || "Failed to answer connection."
        );
        isNegotiatingRef.current = false;
      }
    },
    [
      acquireLocalMedia,
      handleRemoteStream,
      currentUserId,
      sessionId,
      startDurationTimer,
      cleanupActiveCall,
      handleEndCall,
      clearWatchdogTimers,
    ]
  );

  const acquireLocalMediaRef = useRef(acquireLocalMedia);
  acquireLocalMediaRef.current = acquireLocalMedia;
  const startOffererWorkflowRef = useRef(startOffererWorkflow);
  startOffererWorkflowRef.current = startOffererWorkflow;
  const startAnswererWorkflowRef = useRef(startAnswererWorkflow);
  startAnswererWorkflowRef.current = startAnswererWorkflow;
  const cleanupActiveCallRef = useRef(cleanupActiveCall);
  cleanupActiveCallRef.current = cleanupActiveCall;
  const performFullCleanupRef = useRef(performFullCleanup);
  performFullCleanupRef.current = performFullCleanup;

  /**
   * Keep user inside the meeting room waiting for partner to rejoin cleanly
   */
  const handleStayAndWaitForPartner = useCallback(() => {
    setPartnerLeftPrompt(false);
    setShowEndConfirmSheet(false);
    setCallStage("waiting");
    setStatusMessage(`Waiting for ${partnerNameRef.current} to rejoin...`);
    hasInitiatedRef.current = false;
    activeCallIdRef.current = null;
    if (offererElectionFallbackTimerRef.current) {
      clearTimeout(offererElectionFallbackTimerRef.current);
      offererElectionFallbackTimerRef.current = null;
    }

    if (sessionId && currentUserId) {
      callSignalingService.setUserInCallPresence(currentUserId, true, {
        sessionId,
        partnerUid: partnerUidRef.current || partnerUid,
        callId: null,
        state: "waiting",
      }).catch((err) => {
        logWarn("call.presence.update", err);
      });
      joinLiveSession(sessionId, currentUserId).catch((err) => {
        logWarn("session.join", err);
      });
      if (!unsubSessionRef.current) {
        const sessionDocRef = doc(db, "sessions", sessionId);
        unsubSessionRef.current = onSnapshot(
          sessionDocRef,
          async (snap) => {
            if (!snap.exists() || hasExplicitlyEndedRef.current) return;
            const data = snap.data();
            const participants: string[] = Array.isArray(data.liveParticipants)
              ? data.liveParticipants
              : [];
            setParticipantCount(participants.length);

            const activeCallIdOnSession = data.currentCallId;
            const callerIdOnSession = data.currentCallCallerId;
            if (
              activeCallIdOnSession &&
              !hasInitiatedRef.current &&
              callerIdOnSession !== currentUserId &&
              !callSignalingService.isCallTerminated(activeCallIdOnSession) &&
              !checkedSessionCallIdsRef.current.has(activeCallIdOnSession)
            ) {
              checkedSessionCallIdsRef.current.add(activeCallIdOnSession);
              const existingCall = await callSignalingService.getCall(activeCallIdOnSession);
              if (isCallDocStaleOrTerminal(existingCall)) {
                await updateDoc(sessionDocRef, {
                  currentCallId: null,
                  currentCallCallerId: null,
                }).catch((err) => {
                  logWarn("session.update", err);
                });
                return;
              }
              if (hasInitiatedRef.current || hasExplicitlyEndedRef.current) return;
              hasInitiatedRef.current = true;
              activeCallIdRef.current = activeCallIdOnSession;
              isNegotiatingRef.current = true;
              startAnswererWorkflowRef.current(
                activeCallIdOnSession,
                localStreamRef.current || acquireLocalMediaRef.current()
              );
            }
          },
          (err) => {
            console.warn("[LiveSwap] Error listening to session presence on rejoin wait:", err);
          }
        );
      }
    }
  }, [sessionId, currentUserId, partnerUid]);

  /**
   * Main Room & Presence Synchronization Lifecycle
   */
  useEffect(() => {
    if (!isOpen || !sessionId || !currentUserId) return;

    const setupKey = `${sessionId}::${incomingCallId || (isCaller ? "caller" : "room")}`;

    // Guard: Prevent re-initializing if already active for this session/call key
    if (setupStartedCallKeyRef.current === setupKey) {
      return;
    }

    const isGlareHandoff = Boolean(
      setupStartedCallKeyRef.current &&
        setupStartedCallKeyRef.current.startsWith(`${sessionId}::`) &&
        !isCaller &&
        incomingCallId
    );

    setupStartedCallKeyRef.current = setupKey;
    hasFullCleanedUpRef.current = false;
    let isCancelled = false;

    if (isGlareHandoff && incomingCallId) {
      console.log(`[LiveSwap] Glare handoff: switching to partner call ${incomingCallId}`);
      clearWatchdogTimers();
      if (connectionTimeoutRef.current) { clearTimeout(connectionTimeoutRef.current); connectionTimeoutRef.current = null; }
      if (reconnectTimeoutRef.current) { clearTimeout(reconnectTimeoutRef.current); reconnectTimeoutRef.current = null; }
      if (answererRecoveryTimerRef.current) { clearTimeout(answererRecoveryTimerRef.current); answererRecoveryTimerRef.current = null; }
      if (busyCloseTimerRef.current) { clearTimeout(busyCloseTimerRef.current); busyCloseTimerRef.current = null; }
      if (unsubCallRef.current) {
        try {
          unsubCallRef.current();
        } catch (_) {
          // INTENTIONAL: Snapshot unsubscribe during offerer-election reset.
        }
        unsubCallRef.current = null;
      }
      if (unsubCandidatesRef.current) {
        try {
          unsubCandidatesRef.current();
        } catch (_) {
          // INTENTIONAL: Candidate unsubscribe during offerer-election reset.
        }
        unsubCandidatesRef.current = null;
      }
      if (unsubSessionRef.current) {
        try {
          unsubSessionRef.current();
        } catch (_) {
          // INTENTIONAL: Session listener unsubscribe during offerer-election reset.
        }
        unsubSessionRef.current = null;
      }
      if (webrtcRef.current) {
        try {
          webrtcRef.current.closePeerConnectionKeepingLocalStream();
        } catch (_) {
          // INTENTIONAL: PeerConnection close during offerer-election reset.
        }
        webrtcRef.current = null;
      }
      if (activeCallIdRef.current && activeCallIdRef.current !== incomingCallId) {
        stopAllCallSounds(activeCallIdRef.current);
      }
      hasInitiatedRef.current = true;
      isNegotiatingRef.current = true;
      activeCallIdRef.current = incomingCallId;
      callSignalingService.registerActiveCall(sessionId, incomingCallId, {
        partnerUid: partnerUidRef.current || partnerUid,
        isCaller: false,
      });
      callSignalingService.setUserInCallPresence(currentUserId, true, {
        sessionId,
        partnerUid: partnerUidRef.current || partnerUid,
        callId: incomingCallId,
        state: "active",
      }).catch((err) => {
        logWarn("call.presence.update", err);
      });
      updateDoc(doc(db, "sessions", sessionId), {
        currentCallId: incomingCallId,
        currentCallCallerId: partnerUidRef.current || partnerUid,
        callUpdatedAt: serverTimestamp(),
      }).catch((err) => {
        logWarn("session.update", err);
      });
      startAnswererWorkflowRef.current(
        incomingCallId,
        localStreamRef.current && localStreamRef.current.active
          ? localStreamRef.current
          : acquireLocalMediaRef.current()
      );
      return () => {
        isCancelled = true;
      };
    }

    const setupCall = async () => {
      try {
        console.log(`[CALL_TRACE] Initializing Live Swap room for session ${sessionId}...`);

        // CASE 0: Re-attach to existing decoupled active call session if one is already running
        const existingSession = activeCallSessionService.getActiveSession();
        if (existingSession && existingSession.sessionId === sessionId && existingSession.webrtcService) {
          console.log(`[CALL_TRACE] Re-attaching to existing decoupled call session: ${existingSession.callId}`);
          activeCallIdRef.current = existingSession.callId;
          hasInitiatedRef.current = true;
          webrtcRef.current = existingSession.webrtcService;
          localStreamRef.current = existingSession.localStream;
          remoteStreamRef.current = existingSession.remoteStream;

          if (localVideoRef.current && existingSession.localStream) {
            bindMediaTracksToElement(localVideoRef.current, existingSession.localStream, "video");
          }
          if (remoteVideoRef.current && existingSession.remoteStream) {
            bindMediaTracksToElement(remoteVideoRef.current, existingSession.remoteStream, "video");
            if (remoteVideoRef.current.videoWidth > 0 || remoteVideoRef.current.readyState >= 2) {
              setIsRemoteVideoPlaying(true);
            }
          }
          if (remoteAudioRef.current && existingSession.remoteStream) {
            bindMediaTracksToElement(remoteAudioRef.current, existingSession.remoteStream, "audio");
          }

          setHasRemoteVideo(Boolean(existingSession.remoteStream?.getVideoTracks().some((t) => t.enabled && t.readyState !== "ended")));
          setCallStage("connected");
          setStatusMessage("Connected");
          startDurationTimer(existingSession.startedAt);
          return;
        }

        callSignalingService.registerActiveCall(sessionId, incomingCallId || undefined, {
          partnerUid: partnerUidRef.current || partnerUid,
          isCaller,
        });
        if (!isCaller) {
          callSignalingService.setUserInCallPresence(currentUserId, true, {
            sessionId,
            partnerUid: partnerUidRef.current || partnerUid,
            callId: incomingCallId || null,
            state: incomingCallId ? "active" : "waiting",
          }).catch((err) => {
            logWarn("call.presence.update", err);
          });
        }
        setCallStage(incomingCallId && !isCaller ? "connecting" : isCaller ? "calling" : "initiating");
        setErrorMessage(null);

        // Step 1: Launch camera + microphone capture CONCURRENTLY without blocking signaling or WebRTC setup
        const mediaPromise = acquireLocalMediaRef.current().then((stream) => {
          if (isCancelled || hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current) {
            stream?.getTracks().forEach((t) => {
              try {
                t.stop();
              } catch (_) {
                // INTENTIONAL: Track stop when call ended before local media promise resolved.
              }
            });
            return null;
          }
          return stream;
        });

        // Step 2: Acquire Mobile Screen Wake Lock & register Room Presence concurrently in background
        mobileLifecycleService.acquireCallWakeLock();
        joinLiveSession(sessionId, currentUserId).catch((err) => {
          console.warn("[LiveSwap] Non-fatal joinLiveSession error:", err);
        });

        // Fast-Path 1: User explicitly answered an incoming call or entered as callee
        if (!isCaller && incomingCallId && !hasInitiatedRef.current) {
          const targetCallId = incomingCallId;
          hasInitiatedRef.current = true;
          activeCallIdRef.current = targetCallId;
          isNegotiatingRef.current = true;
          console.log(`[CALL_TRACE] Instant Callee startup for callId: ${targetCallId}`);
          startAnswererWorkflowRef.current(targetCallId, mediaPromise);
          return;
        }

        // Fast-Path 2: User explicitly initiated the call as caller
        if (isCaller && !hasInitiatedRef.current) {
          hasInitiatedRef.current = true;
          const newCallId = activeCallIdRef.current || generateUniqueCallId(sessionId);
          activeCallIdRef.current = newCallId;
          isNegotiatingRef.current = true;
          callSignalingService.registerActiveCall(sessionId, newCallId, {
            partnerUid: partnerUidRef.current || partnerUid,
            isCaller: true,
          });
          console.log(`[CALL_TRACE] Instant Caller startup for callId: ${newCallId}`);

          startOffererWorkflowRef.current(newCallId, mediaPromise);

          updateDoc(doc(db, "sessions", sessionId), {
            currentCallId: newCallId,
            currentCallCallerId: currentUserId,
            callUpdatedAt: serverTimestamp(),
          }).catch((err) => {
            console.warn("[LiveSwap] Error syncing currentCallId to session doc:", err);
          });

          return;
        }

        // CASE 3: Neutral room entry / In-room peer synchronization (direct onSnapshot eliminates sequential pre-reads)
        setCallStage("waiting");
        setStatusMessage(`Waiting for ${partnerNameRef.current} to join...`);

        const sessionDocRef = doc(db, "sessions", sessionId);
        unsubSessionRef.current = onSnapshot(
          sessionDocRef,
          async (snap) => {
            if (isCancelled || !snap.exists()) return;
            const data = snap.data();

            const participants: string[] = Array.isArray(data.liveParticipants)
              ? data.liveParticipants
              : [];
            const count = participants.length;
            setParticipantCount(count);

            console.log(`[LIVE SWAP] PARTICIPANT_COUNT: ${count}, currentCallId: ${data.currentCallId}`);

            // A) Check if an active call already exists on this session (validate not stale/ended first):
            const activeCallIdOnSession = data.currentCallId;
            const callerIdOnSession = data.currentCallCallerId;
            if (activeCallIdOnSession && !hasInitiatedRef.current) {
              if (callSignalingService.isCallTerminated(activeCallIdOnSession)) {
                activeCallIdRef.current = null;
                if (!checkedSessionCallIdsRef.current.has(activeCallIdOnSession)) {
                  checkedSessionCallIdsRef.current.add(activeCallIdOnSession);
                  await updateDoc(sessionDocRef, {
                    currentCallId: null,
                    currentCallCallerId: null,
                  }).catch((err) => {
                    logWarn("session.update", err);
                  });
                  return;
                }
              } else if (!checkedSessionCallIdsRef.current.has(activeCallIdOnSession)) {
                checkedSessionCallIdsRef.current.add(activeCallIdOnSession);
                const existingCall = await callSignalingService.getCall(activeCallIdOnSession);
                if (isCancelled || hasInitiatedRef.current) return;

                if (
                  isCallDocStaleOrTerminal(existingCall) ||
                  (existingCall?.callerId !== currentUserId && existingCall?.receiverId !== currentUserId)
                ) {
                  console.log(`[LiveSwap] Clearing stale session currentCallId: ${activeCallIdOnSession}`);
                  activeCallIdRef.current = null;
                  await updateDoc(sessionDocRef, {
                    currentCallId: null,
                    currentCallCallerId: null,
                  }).catch((err) => {
                    logWarn("session.update", err);
                  });
                  return;
                }

                const isPartnerCall = callerIdOnSession
                  ? callerIdOnSession !== currentUserId
                  : (participants.length > 0 && participants[0] !== currentUserId);

                if (isPartnerCall) {
                  if (offererElectionFallbackTimerRef.current) {
                    clearTimeout(offererElectionFallbackTimerRef.current);
                    offererElectionFallbackTimerRef.current = null;
                  }
                  hasInitiatedRef.current = true;
                  activeCallIdRef.current = activeCallIdOnSession;
                  isNegotiatingRef.current = true;
                  callSignalingService.registerActiveCall(sessionId, activeCallIdOnSession, {
                    partnerUid: partnerUidRef.current || partnerUid,
                    isCaller: false,
                  });
                  console.log(`[CALL_TRACE] Fast-path answering verified partner call ${activeCallIdOnSession}`);
                  startAnswererWorkflowRef.current(
                    activeCallIdOnSession,
                    localStreamRef.current || mediaPromise
                  );
                  return;
                } else {
                  activeCallIdRef.current = activeCallIdOnSession;
                }
              }
            }

            // B) If less than 2 participants -> Waiting state
            if (count < 2) {
              if (offererElectionFallbackTimerRef.current) {
                clearTimeout(offererElectionFallbackTimerRef.current);
                offererElectionFallbackTimerRef.current = null;
              }
              if (!hasInitiatedRef.current && !activeCallIdRef.current) {
                setCallStage("waiting");
                setStatusMessage(
                  participants.includes(currentUserId)
                    ? `Waiting for ${partnerNameRef.current} to join...`
                    : "Connecting..."
                );
              }
              return;
            }

            // C) Exactly 2 participants in room and NO valid active call exists yet -> Deterministic election
            if (!hasInitiatedRef.current && (!activeCallIdRef.current || checkedSessionCallIdsRef.current.has(activeCallIdRef.current))) {
              const sortedUids = [...participants].sort();
              const offererUid = sortedUids[0];
              const amIOfferer = currentUserId === offererUid;

              if (amIOfferer) {
                if (offererElectionFallbackTimerRef.current) {
                  clearTimeout(offererElectionFallbackTimerRef.current);
                  offererElectionFallbackTimerRef.current = null;
                }
                hasInitiatedRef.current = true;
                const newCallId = generateUniqueCallId(sessionId);
                activeCallIdRef.current = newCallId;
                callSignalingService.registerActiveCall(sessionId, newCallId, {
                  partnerUid: partnerUidRef.current || partnerUid,
                  isCaller: true,
                });
                console.log(`[CALL_TRACE] Step 5: Deterministic Offerer startup for callId: ${newCallId}`);
                startOffererWorkflowRef.current(
                  newCallId,
                  localStreamRef.current || mediaPromise
                );

                try {
                  await updateDoc(sessionDocRef, {
                    currentCallId: newCallId,
                    currentCallCallerId: currentUserId,
                    callUpdatedAt: serverTimestamp(),
                  });
                } catch (err) {
                  console.warn("[LiveSwap] Error syncing currentCallId to session doc:", err);
                }
              } else {
                console.log("[CALL_TRACE] Waiting for deterministic offerer to write currentCallId...");
                setCallStage("connecting");
                setStatusMessage("Connecting...");

                // Safety net: if elected offerer is a stale ghost UID or failed to publish callId within 6s, promote self to Offerer
                if (!offererElectionFallbackTimerRef.current) {
                  offererElectionFallbackTimerRef.current = setTimeout(async () => {
                    offererElectionFallbackTimerRef.current = null;
                    if (isCancelled || hasInitiatedRef.current || hasExplicitlyEndedRef.current) return;
                    const latestSnap = await getDoc(sessionDocRef).catch((err) => {
                      logWarn("session.read", err);
                      return null;
                    });
                    const latestData = latestSnap?.exists() ? latestSnap.data() : null;
                    if (latestData?.currentCallId && !checkedSessionCallIdsRef.current.has(latestData.currentCallId)) {
                      return;
                    }
                    hasInitiatedRef.current = true;
                    const fallbackCallId = generateUniqueCallId(sessionId);
                    activeCallIdRef.current = fallbackCallId;
                    callSignalingService.registerActiveCall(sessionId, fallbackCallId, {
                      partnerUid: partnerUidRef.current || partnerUid,
                      isCaller: true,
                    });
                    console.log(`[CALL_TRACE] Non-offerer promoted to Offerer after 6s timeout: ${fallbackCallId}`);
                    startOffererWorkflowRef.current(
                      fallbackCallId,
                      localStreamRef.current || mediaPromise
                    );
                    updateDoc(sessionDocRef, {
                      currentCallId: fallbackCallId,
                      currentCallCallerId: currentUserId,
                      callUpdatedAt: serverTimestamp(),
                    }).catch((err) => {
                      logWarn("session.update", err);
                    });
                  }, 6000);
                }
              }
            }
          },
          (err) => {
            console.warn("[LiveSwap] Error listening to session presence:", err);
          }
        );
      } catch (err: any) {
        console.error("[CALL_TRACE] setupCall error:", err);
        setCallStage("failed");
        setStatusMessage("Connection failed");
        setErrorMessage(err?.message || "Failed to establish call.");
      }
    };

    setupCall();

    return () => {
      isCancelled = true;
    };
  }, [isOpen, sessionId, currentUserId, isCaller, incomingCallId]);

  // Ensure full cleanup runs only if modal is closed AND the call was explicitly ended
  useEffect(() => {
    if (!isOpen && hasExplicitlyEndedRef.current && !hasFullCleanedUpRef.current) {
      performFullCleanupRef.current("Modal closed after explicit call end", true);
    }
  }, [isOpen]);

  // Flag-gated WebRTC live diagnostics polling (1s interval, zero credentials exposed)
  useEffect(() => {
    if (!isCallDebugEnabled()) return;
    if (!isOpen) {
      setCallDebugText("");
      return;
    }
    let active = true;
    const pollDiagnostics = async () => {
      const rtc = webrtcRef.current;
      const bootstrap = WebRTCService.getLastIceBootstrapStatus();
      const details = rtc ? await rtc.getDetailedIceDiagnostics() : null;
      const signalingStats = callSignalingService.getCallSignalingDebugStats(activeCallIdRef.current);
      if (!active) return;
      setCallDebugText(
        buildCallDebugSnapshotText({
          callId: activeCallIdRef.current,
          stage: callStageRef.current,
          role: isCaller ? "caller" : "callee",
          details,
          bootstrap,
          signalingStats,
          fallbackRestartCount: iceRestartCountRef.current,
        })
      );
    };
    void pollDiagnostics();
    const timer = setInterval(() => {
      void pollDiagnostics();
    }, 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [isOpen, isCaller, callStage]);

  // Decoupled WebRTC lifecycle: Active call survives unmount (e.g. backgrounding, route navigation)
  useEffect(() => {
    return () => {
      if (!hasExplicitlyEndedRef.current && activeCallSessionService.hasActiveCall()) {
        console.log("[LIVE SWAP] Modal unmounted while call is active. Decoupling UI and preserving active WebRTC media & signaling in background.");
        activeCallSessionService.markModalDetached();
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = null;
        }
        if (remoteVideoRef.current) {
          remoteVideoRef.current.srcObject = null;
        }
      } else if (hasExplicitlyEndedRef.current && !hasFullCleanedUpRef.current) {
        performFullCleanupRef.current("Explicit end call finalized on unmount", true);
      }
    };
  }, []);

  /**
   * Handle Tab / Window Close Beacon & Lightweight Active-Call Presence Heartbeat
   */
  useEffect(() => {
    const handleBeforeUnload = () => {
      recordSessionLeaveBeacon(sessionId, currentUserId, false);
      if (currentUserId) {
        callSignalingService.setUserInCallPresence(currentUserId, false).catch((err) => {
          logWarn("call.presence.update", err);
        });
      }
      const cId = activeCallIdRef.current;
      if (cId && !hasExplicitlyEndedRef.current) {
        callSignalingService
          .endCall(cId, "Page closed", sessionId, durationSecondsRef.current, partnerUidRef.current || partnerUid)
          .catch((err) => {
            logWarn("call.signaling.end", err);
          });
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("pagehide", handleBeforeUnload);

    const heartbeat = setInterval(() => {
      if (!isOpen || hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || !currentUserId) return;
      const stage = callStageRef.current;
      if (stage === "ended" || stage === "failed") return;
      const cId = activeCallIdRef.current;
      if (!cId && stage === "calling") return;
      callSignalingService
        .setUserInCallPresence(currentUserId, true, {
          sessionId,
          partnerUid: partnerUidRef.current || partnerUid,
          callId: cId || null,
          state: cId ? "active" : "waiting",
        })
        .catch((err) => {
          logWarn("call.presence.update", err);
        });
    }, 120000);

    const sessionHeartbeatTimer = setInterval(() => {
      if (!isOpen || hasExplicitlyEndedRef.current || hasFullCleanedUpRef.current || !sessionId || !currentUserId) return;
      const stage = callStageRef.current;
      if (stage === "ended" || stage === "failed") return;
      sendSessionHeartbeat(sessionId, currentUserId).catch((err) => {
        logWarn("session.presence.heartbeat", err);
      });
    }, 30_000);

    return () => {
      clearInterval(heartbeat);
      clearInterval(sessionHeartbeatTimer);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("pagehide", handleBeforeUnload);
    };
  }, [isOpen, sessionId, currentUserId, partnerUid]);

  /**
   * Monitor Network Switches & App Background -> Foreground Transitions
   */
  useEffect(() => {
    if (!isOpen) return;

    // 1. Network state monitoring with initial Capacitor Network seeding (Wi-Fi <-> Cellular, Offline -> Online)
    const unsubNet = attachCallNetworkMonitor({
      getCurrentStatus: () => mobileNetworkService.getCurrentStatus(),
      getCachedStatus: () => mobileNetworkService.getCachedStatus(),
      onNetworkStatusChange: (cb) => mobileNetworkService.onNetworkStatusChange(cb),
      getConnectionState: () => webrtcRef.current?.getConnectionState(),
      getIceConnectionState: () => webrtcRef.current?.getIceConnectionState(),
      onDisconnected: () => {
        setStatusMessage("Network disconnected. Waiting for connection...");
      },
      onRecoveringStatus: () => {
        setStatusMessage("Network restored. Reconnecting…");
      },
      onHealthyStatus: () => {
        setStatusMessage("Connected");
      },
      onRecover: (reason, force) => {
        if (hasExplicitlyEndedRef.current || !webrtcRef.current) return;
        console.log("[LiveSwap] Triggering signaled ICE recovery after network switch/restore...");
        triggerIceRecoveryRef.current?.(reason, force);
      },
    });

    // Helper for structured call lifecycle telemetry
    const logCallLifecycleTelemetry = (trigger: string) => {
      console.log(`[CALL_LIFECYCLE] ${trigger}`);
      if (localStreamRef.current) {
        const vt = localStreamRef.current.getVideoTracks()[0];
        if (vt) {
          console.log(`[CALL_LIFECYCLE] LOCAL_VIDEO_TRACK_STATE readyState=${vt.readyState} enabled=${vt.enabled} muted=${vt.muted}`);
        }
        const at = localStreamRef.current.getAudioTracks()[0];
        if (at) {
          console.log(`[CALL_LIFECYCLE] LOCAL_AUDIO_TRACK_STATE readyState=${at.readyState} enabled=${at.enabled} muted=${at.muted}`);
        }
      }
      if (webrtcRef.current) {
        const pc = webrtcRef.current.getPeerConnection();
        if (pc) {
          console.log(`[CALL_LIFECYCLE] PEER_CONNECTION_STATE ${pc.connectionState}`);
          console.log(`[CALL_LIFECYCLE] ICE_CONNECTION_STATE ${pc.iceConnectionState}`);
          console.log(`[CALL_LIFECYCLE] ICE_GATHERING_STATE ${pc.iceGatheringState}`);
          pc.getSenders().forEach((s) => {
            if (s.track) {
              if (s.track.kind === "video") {
                console.log(`[CALL_LIFECYCLE] RTP_SENDER_VIDEO_TRACK readyState=${s.track.readyState} enabled=${s.track.enabled}`);
              } else if (s.track.kind === "audio") {
                console.log(`[CALL_LIFECYCLE] RTP_SENDER_AUDIO_TRACK readyState=${s.track.readyState} enabled=${s.track.enabled}`);
              }
            }
          });
        }
      }
    };

    // 2. Background -> Foreground lifecycle resumption
    const unsubLife = mobileLifecycleService.addAppStateListener((isActive) => {
      console.log(`[LIVE SWAP] App lifecycle transition: isActive=${isActive}`);
      if (!isActive) {
        // SCREEN-OFF / BACKGROUND:
        // Remote audio and video pipeline must continue uninterrupted.
        // DO NOT stop tracks, DO NOT set track.enabled = false, DO NOT destroy WebRTC connection.
        logCallLifecycleTelemetry("APP_BACKGROUND");
        console.log("[LiveSwap] Screen off / app backgrounded. Maintaining active video & audio streams.");
        if (!isNativePip) {
          mobileForegroundService.setLifecycleState("APP_BACKGROUND");
        }
        if (
          (callStageRef.current === "connected" || callStageRef.current === "reconnecting") &&
          activeCallIdRef.current &&
          !mobileForegroundService.isServiceRunning()
        ) {
          mobileForegroundService.startCallForegroundService({
            partnerName: partnerNameRef.current || partnerName,
            callType: initialCallType,
            sessionId,
            callId: activeCallIdRef.current,
          }).catch((err) => {
            logWarn("call.foregroundService.start", err);
          });
        }
        
        // Ensure local media tracks retain their user-configured enabled state
        if (localStreamRef.current) {
          localStreamRef.current.getVideoTracks().forEach((track) => {
            track.enabled = !isVideoMutedRef.current;
          });
          localStreamRef.current.getAudioTracks().forEach((track) => {
            track.enabled = !isAudioMutedRef.current;
          });
        }
        if (remoteAudioRef.current && remoteAudioRef.current.paused) {
          remoteAudioRef.current.play().catch(() => {
            // INTENTIONAL: Resume remote audio during lifecycle event is best-effort.
          });
        }
      } else {
        // FOREGROUND / SCREEN-ON:
        logCallLifecycleTelemetry("APP_FOREGROUND");
        if (!isNativePip) {
          mobileForegroundService.setLifecycleState("ACTIVE_CALL_UI_VISIBLE");
        }
        // Re-acquire screen wake lock on foreground
        mobileLifecycleService.acquireCallWakeLock();
        console.log("[CALL_LIFECYCLE] WAKELOCK_ACQUIRED");

        // Restore preserved audio route (speakerphone/earpiece)
        const savedRoute = mobileAudioRoutingService.getCurrentRoute();
        mobileAudioRoutingService.setAudioRoute(savedRoute, remoteAudioRef.current).catch((err) => {
          logWarn("call.audioRoute.set", err);
        });

        // Ensure audio element resumes playback if paused by OS during screen off
        if (remoteAudioRef.current && remoteAudioRef.current.paused) {
          remoteAudioRef.current.play().catch(() => {
            // INTENTIONAL: Resume audio playback on foreground may reject without gesture.
          });
        }

        // Ensure video elements resume playback (mobile WebViews pause media when backgrounded)
        if (remoteVideoRef.current && remoteVideoRef.current.paused) {
          remoteVideoRef.current.play().catch(() => {
            // INTENTIONAL: Resume remote video playback on foreground may reject without gesture.
          });
        }
        if (localVideoRef.current && localVideoRef.current.paused) {
          localVideoRef.current.play().catch(() => {
            // INTENTIONAL: Resume local preview playback on foreground is best-effort.
          });
        }

        // Camera recovery: On mobile (iOS / Android), camera hardware may end during screen off.
        // If user was not video-muted, inspect the track and re-acquire if ended.
        if (!isVideoMutedRef.current) {
          const currentVTrack = localStreamRef.current?.getVideoTracks()[0];
          if (!currentVTrack || currentVTrack.readyState === "ended") {
            console.log("[LiveSwap] Local camera track stopped during background, re-acquiring camera...");
            navigator.mediaDevices
              ?.getUserMedia({
                video: {
                  facingMode: webrtcRef.current?.getCurrentFacingMode() || facingModeRef.current || "user",
                  width: { ideal: 1280, max: 1920 },
                  height: { ideal: 720, max: 1080 },
                },
                audio: false,
              })
              .then(async (newCamStream) => {
                const newTrack = newCamStream.getVideoTracks()[0];
                if (!newTrack || !localStreamRef.current) return;
                newTrack.enabled = !isVideoMutedRef.current;

                // Remove ended track and add new track
                localStreamRef.current.getVideoTracks().forEach((t) => {
                  try {
                    localStreamRef.current?.removeTrack(t);
                    t.stop();
                  } catch (_) {
                    // INTENTIONAL: Stopping superseded local video track is best-effort.
                  }
                });
                localStreamRef.current.addTrack(newTrack);

                if (localVideoRef.current) {
                  localVideoRef.current.srcObject = localStreamRef.current;
                  localVideoRef.current.play().catch(() => {
                    // INTENTIONAL: Local preview resume after background recovery is best-effort.
                  });
                }

                // Seamlessly replace outgoing track on WebRTC without rebuilding connection
                if (webrtcRef.current) {
                  const pc = webrtcRef.current.getPeerConnection();
                  if (pc) {
                    const transceivers = pc.getTransceivers?.() || [];
                    const vTransceiver = transceivers.find(
                      (t) => t.sender?.track?.kind === "video" || t.receiver?.track?.kind === "video"
                    );
                    const vSender = vTransceiver?.sender || pc.getSenders().find((s) => s.track?.kind === "video");
                    if (vSender) {
                      await vSender.replaceTrack(newTrack);
                      console.log("[LiveSwap] Replaced video track on RTCRtpSender after foreground restore");
                    }
                  }
                }
              })
              .catch((err) => {
                console.warn("[LiveSwap] Non-fatal camera re-acquisition on foreground:", err);
              });
          } else {
            currentVTrack.enabled = true;
          }
        }

        // Re-verify network & ICE state through signaled restart flow (never un-signaled restartIce)
        if (webrtcRef.current) {
          const iceState = webrtcRef.current.getIceConnectionState();
          const pcState = webrtcRef.current.getConnectionState();
          if (iceState === "disconnected" || iceState === "failed" || pcState === "disconnected" || pcState === "failed") {
            console.log("[LiveSwap] App foregrounded with degraded ICE, requesting signaled ICE recovery...");
            if (callStageRef.current === "connected" || callStageRef.current === "reconnecting") {
              setStatusMessage("Reconnecting...");
            }
            triggerIceRecoveryRef.current?.("App foregrounded");
          }
        }
      }
    });

    // 3. Screen lock / unlock broadcast listener
    const unsubScreenLock = mobileForegroundService.onScreenLockStateChanged((screenLocked) => {
      logCallLifecycleTelemetry(screenLocked ? "SCREEN_LOCK" : "SCREEN_UNLOCK");
      if (screenLocked) {
        mobileForegroundService.setLifecycleState("SCREEN_LOCKED");
        // Keep video track enabled when device locks
        if (localStreamRef.current) {
          localStreamRef.current.getVideoTracks().forEach((track) => {
            track.enabled = !isVideoMutedRef.current;
          });
          localStreamRef.current.getAudioTracks().forEach((track) => {
            track.enabled = !isAudioMutedRef.current;
          });
        }
      } else {
        if (isNativePip) {
          mobileForegroundService.setLifecycleState("ACTIVE_CALL_MINIMIZED");
        } else {
          mobileForegroundService.setLifecycleState("ACTIVE_CALL_UI_VISIBLE");
        }
      }
    });

    // 4. Picture-in-Picture mode change listener
    const unsubPip = mobileForegroundService.onPipModeChanged((inPip) => {
      setIsNativePip(inPip);
      if (inPip) {
        mobileForegroundService.setLifecycleState("ACTIVE_CALL_MINIMIZED");
      } else if (callStageRef.current === "connected" || callStageRef.current === "reconnecting") {
        mobileForegroundService.setLifecycleState("ACTIVE_CALL_UI_VISIBLE");
      }
    });

    return () => {
      unsubNet();
      unsubLife();
      unsubScreenLock();
      unsubPip();
    };
  }, [isOpen]);

  /**
   * Toggle Microphone (Mute / Unmute)
   * Controls ONLY the local audio track without touching connection or renegotiating
   */
  const handleToggleMic = useCallback(() => {
    const nextMuted = !isAudioMutedRef.current;
    isAudioMutedRef.current = nextMuted;
    setIsAudioMuted(nextMuted);

    const audioEnabled = !nextMuted;

    // 1. Control localStream tracks
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = audioEnabled;
      });
    }

    // 2. Control webrtcService localStream and RTCRtpSender
    if (webrtcRef.current) {
      webrtcRef.current.setAudioEnabled(audioEnabled);
      const pc = (webrtcRef.current as any).peerConnection as RTCPeerConnection | null;
      if (pc) {
        pc.getSenders().forEach((sender) => {
          if (sender.track && sender.track.kind === "audio") {
            sender.track.enabled = audioEnabled;
          }
        });
      }
    }

    console.log(`[CONTROL_DEBUG] MIC_TOGGLE: enabled=${audioEnabled}`);
  }, []);

  /**
   * Toggle Camera (Video On / Off)
   * Controls ONLY the local video track without touching connection or renegotiating
   */
  const handleToggleVideo = useCallback(() => {
    const nextVideoMuted = !isVideoMutedRef.current;
    isVideoMutedRef.current = nextVideoMuted;
    setIsVideoMuted(nextVideoMuted);

    const videoEnabled = !nextVideoMuted;

    // 1. Control localStream tracks
    if (localStreamRef.current) {
      localStreamRef.current.getVideoTracks().forEach((track) => {
        track.enabled = videoEnabled;
      });
    }

    // 2. Control webrtcService localStream and RTCRtpSender
    if (webrtcRef.current) {
      webrtcRef.current.setVideoEnabled(videoEnabled);
      const pc = (webrtcRef.current as any).peerConnection as RTCPeerConnection | null;
      if (pc) {
        pc.getSenders().forEach((sender) => {
          if (sender.track && sender.track.kind === "video") {
            sender.track.enabled = videoEnabled;
          }
        });
      }
    }

    console.log(`[CONTROL_DEBUG] CAMERA_TOGGLE: enabled=${videoEnabled}`);
  }, []);

  const isSwitchingCameraRef = useRef(false);

  /**
   * Switch Camera (Front <-> Back on Mobile & Desktop)
   * Safely stops previous camera track, opens new facingMode (audio: false), and replaces track on RTCRtpSender
   */
  const handleSwitchCamera = useCallback(async () => {
    if (isSwitchingCameraRef.current) return;
    isSwitchingCameraRef.current = true;

    const nextFacing = facingModeRef.current === "user" ? "environment" : "user";
    const prevFacing = facingModeRef.current;
    facingModeRef.current = nextFacing;
    setFacingMode(nextFacing);

    console.log(
      `[CAMERA_FLIP] Switching from ${prevFacing === "user" ? "front" : "environment"} to ${
        nextFacing === "user" ? "front" : "environment"
      } camera`
    );

    try {
      if (webrtcRef.current) {
        const updatedStream = await webrtcRef.current.switchCamera(nextFacing);
        if (updatedStream) {
          localStreamRef.current = updatedStream;
          if (localVideoRef.current) {
            localVideoRef.current.srcObject = null;
            localVideoRef.current.srcObject = updatedStream;
            localVideoRef.current.play().catch(() => {
              // INTENTIONAL: Local preview resume after camera switch is best-effort.
            });
          }
        }
      } else if (localStreamRef.current) {
        // Pre-connection preview camera switch
        const oldTracks = localStreamRef.current.getVideoTracks();
        const oldTrack = oldTracks[0] || null;
        const wasVideoEnabled = oldTrack ? oldTrack.enabled : !isVideoMutedRef.current;

        let newCamStream: MediaStream | null = null;
        try {
          newCamStream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: nextFacing },
              width: { ideal: 1280, max: 1920 },
              height: { ideal: 720, max: 1080 },
            },
            audio: false,
          });
        } catch (_e) {
          // If parallel capture failed, release old track and retry
          if (oldTrack) {
            try {
              localStreamRef.current.removeTrack(oldTrack);
              oldTrack.stop();
            } catch (_) {
              // INTENTIONAL: Releasing old camera track before retry is best-effort.
            }
          }
          newCamStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: nextFacing },
            audio: false,
          });
        }

        const newVideoTracks = newCamStream.getVideoTracks();
        const newTrack = newVideoTracks[0];
        if (newTrack && localStreamRef.current) {
          newTrack.enabled = wasVideoEnabled;
          if (oldTrack && oldTrack !== newTrack) {
            try {
              localStreamRef.current.removeTrack(oldTrack);
              oldTrack.stop();
            } catch (_) {
              // INTENTIONAL: Stopping superseded camera track is best-effort.
            }
          }
          localStreamRef.current.addTrack(newTrack);
        }

        // Clean up any surplus tracks
        for (let i = 1; i < newVideoTracks.length; i++) {
          try {
            newVideoTracks[i].stop();
          } catch (_) {
            // INTENTIONAL: Stopping extra camera tracks is best-effort.
          }
        }

        if (localVideoRef.current && localStreamRef.current) {
          localVideoRef.current.srcObject = null;
          localVideoRef.current.srcObject = localStreamRef.current;
          localVideoRef.current.play().catch(() => {
            // INTENTIONAL: Local preview resume after pre-call camera switch is best-effort.
          });
        }
      }
    } catch (err: any) {
      console.warn("[CAMERA_FLIP] Error switching camera:", err);
      facingModeRef.current = prevFacing;
      setFacingMode(prevFacing);
      setCameraFlipError(err?.message || "Could not switch camera.");
      setTimeout(() => setCameraFlipError(null), 3500);
    } finally {
      isSwitchingCameraRef.current = false;
    }
  }, []);

  /**
   * Speaker On / Off (Earpiece vs Speaker)
   */
  const handleToggleSpeaker = useCallback(async () => {
    const nextSpeakerState = !isSpeakerOn;
    setIsSpeakerOn(nextSpeakerState);
    try {
      await mobileAudioRoutingService.setAudioRoute(
        nextSpeakerState ? "speaker" : "earpiece",
        remoteAudioRef.current
      );
    } catch (e) {
      console.warn("[LiveSwap] Failed to toggle audio route:", e);
    }
  }, [isSpeakerOn]);

  /**
   * Rotate View / Landscape Theater Mode toggle
   */
  const handleToggleRotateView = useCallback(async () => {
    triggerHapticFeedback("medium");
    const nextState = !isLandscapeTheater;
    setIsLandscapeTheater(nextState);

    // Attempt browser/device orientation lock if supported
    try {
      const orientation = (screen as any).orientation || (window as any).screen?.orientation;
      if (orientation) {
        if (nextState && orientation.lock) {
          await orientation.lock("landscape").catch(() => {
            // INTENTIONAL: Screen orientation lock unsupported in many desktop/mobile WebViews.
          });
        } else if (!nextState && orientation.unlock) {
          orientation.unlock();
        }
      }
    } catch (_) {
      // INTENTIONAL: Screen orientation toggle is optional UI enhancement.
    }
  }, [isLandscapeTheater]);

  // Ensure presenter screen video element is actively playing when screen sharing begins
  useEffect(() => {
    if (isSharingScreen && presenterScreenVideoRef.current && localScreenStreamRef.current) {
      if (presenterScreenVideoRef.current.srcObject !== localScreenStreamRef.current) {
        presenterScreenVideoRef.current.srcObject = localScreenStreamRef.current;
      }
      presenterScreenVideoRef.current.play().catch(() => {
        // INTENTIONAL: Screen share local preview autoplay is best-effort.
      });
    }
  }, [isSharingScreen, localScreenRevision]);

  /**
   * Screen Share with Custom / Canvas Stream (for Live Screen Share Studio)
   */
  const startScreenShareWithStream = useCallback(
    async (stream: MediaStream) => {
      if (!webrtcRef.current) return;
      try {
        console.log("[LiveSwap] Starting screen share with custom stream/studio");
        const screenStream = await webrtcRef.current.startScreenShare(stream, async () => {
          console.log("[LiveSwap] Screen sharing stream ended");
          if (localScreenStreamRef.current) {
            localScreenStreamRef.current.getTracks().forEach((track) => {
              try {
                track.stop();
              } catch (_) {
                // INTENTIONAL: Stopping ended custom screen-share track is best-effort.
              }
            });
            localScreenStreamRef.current = null;
          }
          await mobileForegroundService.setScreenShareState(false, activeCallIdRef.current || undefined);
          setIsSharingScreen(false);
          setIsStudioOpen(false);
          setLocalScreenRevision((prev) => prev + 1);
          if (activeCallIdRef.current) {
            await callSignalingService.setScreenSharing(activeCallIdRef.current, false);
          }
        });

        await mobileForegroundService.setScreenShareState(true, activeCallIdRef.current || undefined);
        localScreenStreamRef.current = screenStream;
        setIsSharingScreen(true);
        setLocalScreenRevision((prev) => prev + 1);

        if (activeCallIdRef.current) {
          await callSignalingService.setScreenSharing(
            activeCallIdRef.current,
            true,
            currentUserId,
            currentUserNameRef.current || currentUserName
          );
        }
      } catch (err: any) {
        console.warn("[LiveSwap] Failed to publish screen share stream:", err);
      }
    },
    [currentUserId, currentUserName]
  );

  const handleStartNativeScreenShare = useCallback(async () => {
    if (!webrtcRef.current) return;

    // PATH 1: Android Native App (Capacitor) - Full Device Screen Capture via MediaProjection
    if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android") {
      try {
        console.log("[LiveSwap] Requesting Android system screen capture prompt...");
        const res = await mobileForegroundService.startNativeScreenCapture();
        if (res && res.success && res.streamUrl) {
          console.log("[LiveSwap] Native screen capture granted, streamUrl:", res.streamUrl);
          const img = new Image();
          img.crossOrigin = "anonymous";
          img.style.position = "fixed";
          img.style.left = "-9999px";
          img.style.top = "-9999px";
          img.style.width = "1px";
          img.style.height = "1px";
          img.style.opacity = "0";
          img.style.pointerEvents = "none";
          try {
            document.body.appendChild(img);
          } catch (_) {
            // INTENTIONAL: Attaching hidden frame buffer img is optional for canvas capture.
          }
          const sep = res.streamUrl.includes("?") ? "&" : "?";
          img.src = `${res.streamUrl}${sep}t=${Date.now()}`;

          const canvas = document.createElement("canvas");
          canvas.width = res.width || 576;
          canvas.height = res.height || 1024;
          const ctx = canvas.getContext("2d", { alpha: false });
          if (ctx) {
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = "medium";
          }

          let isStreaming = true;
          let animFrameId: number | null = null;
          let intervalTimerId: any = null;
          let lastDrawTime = 0;

          const drawFrame = () => {
            if (!isStreaming) return;
            const now = performance.now();
            // Fluid 30 fps (33ms window)
            if (now - lastDrawTime >= 30) {
              if (img.complete && img.naturalWidth > 0 && ctx) {
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                lastDrawTime = now;
              }
            }
          };

          // 1. Continuous interval ensures steady 30fps streaming even when minimized to Home screen / other apps
          intervalTimerId = setInterval(drawFrame, 33);

          // 2. vsync render loop for foreground smoothness
          const renderLoop = () => {
            if (!isStreaming) return;
            drawFrame();
            animFrameId = requestAnimationFrame(renderLoop);
          };
          animFrameId = requestAnimationFrame(renderLoop);

          const customStream = (canvas as any).captureStream ? (canvas as any).captureStream(30) : null;
          if (!customStream || customStream.getVideoTracks().length === 0) {
            throw new Error("Could not initialize video track from system screen capture.");
          }
          const capTrack = customStream.getVideoTracks()[0];
          try {
            capTrack.contentHint = "motion";
          } catch (_) {
            // INTENTIONAL: MediaStreamTrack.contentHint is unsupported in some WebViews.
          }

          nativeScreenCleanupRef.current = async () => {
            isStreaming = false;
            if (intervalTimerId) {
              clearInterval(intervalTimerId);
              intervalTimerId = null;
            }
            if (animFrameId) {
              cancelAnimationFrame(animFrameId);
              animFrameId = null;
            }
            try {
              img.src = "";
              img.remove();
            } catch (_) {
              // INTENTIONAL: Removing temporary screen capture img element is best-effort.
            }
            await mobileForegroundService.stopNativeScreenCapture();
          };

          const screenStream = await webrtcRef.current.startScreenShare(customStream, async () => {
            console.log("[LiveSwap] Native screen sharing ended");
            if (nativeScreenCleanupRef.current) {
              await nativeScreenCleanupRef.current();
              nativeScreenCleanupRef.current = null;
            }
            if (localScreenStreamRef.current) {
              localScreenStreamRef.current.getTracks().forEach((track) => {
                try {
                  track.stop();
                } catch (_) {
                  // INTENTIONAL: Stopping ended native screen-share track is best-effort.
                }
              });
              localScreenStreamRef.current = null;
            }
            await mobileForegroundService.setScreenShareState(false, activeCallIdRef.current || undefined);
            setIsSharingScreen(false);
            setLocalScreenRevision((prev) => prev + 1);
            if (activeCallIdRef.current) {
              await callSignalingService.setScreenSharing(activeCallIdRef.current, false);
            }
          });

          await mobileForegroundService.setScreenShareState(true, activeCallIdRef.current || undefined);
          localScreenStreamRef.current = screenStream;
          setIsSharingScreen(true);
          setLocalScreenRevision((prev) => prev + 1);

          if (activeCallIdRef.current) {
            await callSignalingService.setScreenSharing(
              activeCallIdRef.current,
              true,
              currentUserId,
              currentUserNameRef.current || currentUserName
            );
          }
          return;
        }
      } catch (err: any) {
        console.warn("[LiveSwap] Native screen share prompt dismissed or error:", err);
        if (err?.message?.includes("cancelled") || err?.message?.includes("denied") || err?.name === "AbortError") {
          return;
        }
        setScreenShareToast(err?.message || "Screen capture could not be started.");
        setTimeout(() => setScreenShareToast(null), 4000);
        return;
      }
    }

    // PATH 2: Desktop / Standard Web browser with getDisplayMedia
    try {
      const screenStream = await webrtcRef.current.startScreenShare(async () => {
        console.log("[LiveSwap] Screen sharing ended by browser UI");
        if (localScreenStreamRef.current) {
          localScreenStreamRef.current.getTracks().forEach((track) => {
            try {
              track.stop();
            } catch (_) {
              // INTENTIONAL: Stopping ended browser screen-share track is best-effort.
            }
          });
          localScreenStreamRef.current = null;
        }
        await mobileForegroundService.setScreenShareState(false, activeCallIdRef.current || undefined);
        setIsSharingScreen(false);
        setLocalScreenRevision((prev) => prev + 1);
        if (activeCallIdRef.current) {
          await callSignalingService.setScreenSharing(activeCallIdRef.current, false);
        }
      });

      await mobileForegroundService.setScreenShareState(true, activeCallIdRef.current || undefined);
      localScreenStreamRef.current = screenStream;
      setIsSharingScreen(true);
      setLocalScreenRevision((prev) => prev + 1);

      if (activeCallIdRef.current) {
        await callSignalingService.setScreenSharing(
          activeCallIdRef.current,
          true,
          currentUserId,
          currentUserNameRef.current || currentUserName
        );
      }
    } catch (err: any) {
      if (err?.name === "NotAllowedError" || err?.name === "AbortError" || err?.message?.includes("Permission denied")) {
        console.log("[LiveSwap] Screen share permission cancelled or dismissed by user");
      } else {
        console.warn("[LiveSwap] Screen share failed:", err);
        const isMobileOrTablet =
          typeof navigator !== "undefined" &&
          /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
        if (isMobileOrTablet) {
          setScreenShareToast("For full device screen sharing on mobile, open the SwapSkill Android app.");
        } else {
          setScreenShareToast(err?.message || "Could not start screen sharing.");
        }
        setTimeout(() => setScreenShareToast(null), 5000);
      }
    }
  }, [currentUserId, currentUserName]);

  /**
   * Screen Share Toggle Handler (Zoom / Meet tech-giant quality)
   * Captures desktop or mobile display directly in the immediate user tap gesture
   */
  const handleToggleScreenShare = useCallback(async () => {
    triggerHapticFeedback("medium");
    if (!webrtcRef.current) {
      setScreenShareToast("Call is not connected yet.");
      setTimeout(() => setScreenShareToast(null), 3000);
      return;
    }

    if (isSharingScreen) {
      try {
        if (nativeScreenCleanupRef.current) {
          await nativeScreenCleanupRef.current();
          nativeScreenCleanupRef.current = null;
        }
        if (localScreenStreamRef.current) {
          localScreenStreamRef.current.getTracks().forEach((track) => {
            try {
              track.stop();
            } catch (_) {
              // INTENTIONAL: Stopping stopped screen-share track is best-effort.
            }
          });
          localScreenStreamRef.current = null;
        }
        await webrtcRef.current.stopScreenShare();
        await mobileForegroundService.setScreenShareState(false, activeCallIdRef.current || undefined);
        setIsSharingScreen(false);
        setIsStudioOpen(false);
        setLocalScreenRevision((prev) => prev + 1);
        if (activeCallIdRef.current) {
          await callSignalingService.setScreenSharing(activeCallIdRef.current, false);
        }
      } catch (err) {
        console.warn("[LiveSwap] Error stopping screen share:", err);
      }
    } else {
      // Trigger native screen sharing directly in this immediate user tap gesture
      await handleStartNativeScreenShare();
    }
  }, [isSharingScreen, handleStartNativeScreenShare]);

  /**
   * Mobile Multi-Touch Pinch-to-Zoom, Double-Tap, and Desktop Pan Handlers
   */
  const clampScreenPan = useCallback((x: number, y: number, zoom: number) => {
    if (zoom <= 1) return { x: 0, y: 0 };
    const maxX = (zoom - 1) * 240;
    const maxY = (zoom - 1) * 360;
    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    };
  }, []);

  const handleScreenTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (e.touches.length === 2) {
        // 2-finger pinch start
        touchPinchRef.current.isPinching = true;
        touchPinchRef.current.hasPannedOrPinched = true;
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        touchPinchRef.current.initialDist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
        touchPinchRef.current.initialZoom = screenZoomLevel;
      } else if (e.touches.length === 1) {
        touchPinchRef.current.isPinching = false;
        const now = Date.now();
        // Double-tap to zoom (1x <-> 2.2x)
        if (now - touchPinchRef.current.lastTapTime < 300) {
          touchPinchRef.current.hasPannedOrPinched = true;
          triggerHapticFeedback("medium");
          setScreenZoomLevel((prev) => {
            if (prev > 1.2) {
              setScreenPan({ x: 0, y: 0 });
              return 1;
            } else {
              return 2.2;
            }
          });
          touchPinchRef.current.lastTapTime = 0;
          return;
        }
        touchPinchRef.current.lastTapTime = now;

        if (screenZoomLevel > 1) {
          touchPinchRef.current.panStart = {
            x: e.touches[0].clientX,
            y: e.touches[0].clientY,
            initPanX: screenPan.x,
            initPanY: screenPan.y,
          };
        }
      }
    },
    [screenZoomLevel, screenPan]
  );

  const handleScreenTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (e.touches.length === 2 && touchPinchRef.current.isPinching) {
        touchPinchRef.current.hasPannedOrPinched = true;
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const dist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
        if (touchPinchRef.current.initialDist > 0) {
          const factor = dist / touchPinchRef.current.initialDist;
          const nextZoom = Math.min(3.5, Math.max(1, +(touchPinchRef.current.initialZoom * factor).toFixed(2)));
          setScreenZoomLevel(nextZoom);
          if (nextZoom === 1) {
            setScreenPan({ x: 0, y: 0 });
          }
        }
      } else if (e.touches.length === 1 && screenZoomLevel > 1) {
        touchPinchRef.current.hasPannedOrPinched = true;
        const dx = e.touches[0].clientX - touchPinchRef.current.panStart.x;
        const dy = e.touches[0].clientY - touchPinchRef.current.panStart.y;
        const nextX = touchPinchRef.current.panStart.initPanX + dx / screenZoomLevel;
        const nextY = touchPinchRef.current.panStart.initPanY + dy / screenZoomLevel;
        setScreenPan(clampScreenPan(nextX, nextY, screenZoomLevel));
      }
    },
    [screenZoomLevel, clampScreenPan]
  );

  const handleScreenTouchEnd = useCallback((e: React.TouchEvent) => {
    if (e.touches.length < 2) {
      touchPinchRef.current.isPinching = false;
    }
  }, []);

  const handleScreenWheel = useCallback(
    (e: React.WheelEvent) => {
      if (!isRemoteSharingScreen) return;
      e.preventDefault();
      setScreenZoomLevel((prev) => {
        const delta = e.deltaY < 0 ? 0.25 : -0.25;
        const next = Math.min(3.5, Math.max(1, +(prev + delta).toFixed(2)));
        if (next === 1) {
          setScreenPan({ x: 0, y: 0 });
        }
        return next;
      });
    },
    [isRemoteSharingScreen]
  );

  const handleScreenPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (screenZoomLevel <= 1 || e.pointerType === "touch") return;
      isPanningScreenRef.current = true;
      touchPinchRef.current.hasPannedOrPinched = true;
      screenPanStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        initPanX: screenPan.x,
        initPanY: screenPan.y,
      };
      try {
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
      } catch (_) {
        // INTENTIONAL: Pointer capture may throw if pointer already released.
      }
    },
    [screenZoomLevel, screenPan]
  );

  const handleScreenPointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!isPanningScreenRef.current || screenZoomLevel <= 1 || e.pointerType === "touch") return;
      touchPinchRef.current.hasPannedOrPinched = true;
      const dx = e.clientX - screenPanStartRef.current.x;
      const dy = e.clientY - screenPanStartRef.current.y;
      const nextX = screenPanStartRef.current.initPanX + dx / screenZoomLevel;
      const nextY = screenPanStartRef.current.initPanY + dy / screenZoomLevel;
      setScreenPan(clampScreenPan(nextX, nextY, screenZoomLevel));
    },
    [screenZoomLevel, clampScreenPan]
  );

  const handleScreenPointerUp = useCallback((e: React.PointerEvent) => {
    if (isPanningScreenRef.current) {
      isPanningScreenRef.current = false;
      try {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
      } catch (_) {
        // INTENTIONAL: Pointer capture release may throw if already released.
      }
    }
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    try {
      if (!document.fullscreenElement) {
        theaterStageRef.current?.requestFullscreen?.().catch(() => {
          // INTENTIONAL: Fullscreen request may reject outside user gesture or on iOS WebViews.
        });
      } else {
        document.exitFullscreen?.().catch(() => {
          // INTENTIONAL: Exit fullscreen is best-effort.
        });
      }
    } catch (_) {
      // INTENTIONAL: Fullscreen API unavailable or disallowed.
    }
  }, []);

  /**
   * Pointer Move Handler for Interactive Screen Share Laser Pointer
   */
  const handleLaserPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isLaserPointerActive) return;
      const stage = theaterStageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      setLocalLaser({ x, y });

      const now = Date.now();
      if (now - lastLaserSentRef.current > 60 && activeCallIdRef.current) {
        lastLaserSentRef.current = now;
        callSignalingService.updateLaserPointer(activeCallIdRef.current, { x, y }, currentUserId);
      }
    },
    [isLaserPointerActive, currentUserId]
  );

  /**
   * Pointer Drag Handlers for Movable PiP Preview
   */
  const handlePipPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;

    const rect = e.currentTarget.getBoundingClientRect();
    dragStartRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      initX: rect.left,
      initY: rect.top,
    };
    isDraggingPipRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch (_) {
      // INTENTIONAL: PiP drag pointer capture is best-effort.
    }
  };

  const handlePipPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingPipRef.current) return;
    const deltaX = e.clientX - dragStartRef.current.startX;
    const deltaY = e.clientY - dragStartRef.current.startY;

    const rect = e.currentTarget.getBoundingClientRect();
    const width = rect.width || 120;
    const height = rect.height || 160;
    const minX = 8;
    const maxX = Math.max(8, window.innerWidth - width - 8);
    const minY = 8;
    const maxY = Math.max(8, window.innerHeight - height - 90);

    const clampedX = Math.min(Math.max(minX, dragStartRef.current.initX + deltaX), maxX);
    const clampedY = Math.min(Math.max(minY, dragStartRef.current.initY + deltaY), maxY);

    setPipPosition({ x: clampedX, y: clampedY });
  };

  const handlePipPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDraggingPipRef.current) {
      isDraggingPipRef.current = false;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch (_) {
        // INTENTIONAL: PiP drag pointer release is best-effort.
      }
    }
  };

  const handleUserInteraction = useCallback(() => {
    if (remoteAudioRef.current && remoteStreamRef.current) {
      if (remoteAudioRef.current.paused) {
        remoteAudioRef.current.play().catch(() => {
          // INTENTIONAL: Remote audio unlock playback on user tap is best-effort.
        });
      }
    }
  }, []);

  const isRemoteVideoActive =
    (callStage === "connected" || callStage === "reconnecting") &&
    (hasRemoteVideo ||
      Boolean(remoteStreamRef.current?.getVideoTracks().some((t) => t.enabled && t.readyState !== "ended"))) &&
    (isRemoteVideoPlaying ||
      (remoteVideoRef.current?.videoWidth ?? 0) > 0 ||
      (miniRemoteVideoRef.current?.videoWidth ?? 0) > 0);

  const modalContent = (
    <>
      {/* Audio Element for Remote Incoming Audio */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        className="fixed -top-[9999px] -left-[9999px] opacity-0 pointer-events-none w-px h-px"
      />

      {/* FULL-SCREEN LIVE SWAP CALL INTERFACE */}
      <div
        id="webrtc-liveswap-modal"
        onClick={handleScreenTap}
        onPointerDown={handleUserInteraction}
        className={`fixed inset-0 z-[99999] w-screen h-screen min-h-[100dvh] bg-[#0B0C10] text-white select-none overflow-hidden cursor-pointer ${
          isMinimized ? "hidden" : "block"
        } ${isNativePip ? "p-0" : ""}`}
        style={
          isNativePip
            ? { height: "100%", width: "100%", padding: 0 }
            : {
                height: "100%",
                paddingLeft: "env(safe-area-inset-left, 0px)",
                paddingRight: "env(safe-area-inset-right, 0px)",
              }
        }
      >
        {/* ========================================================================= */}
        {/* 1. TOP BAR (Clean Floating Translucent Header — Zero Overflow)            */}
        {/* ========================================================================= */}
        <header
          className={`absolute top-0 inset-x-0 z-30 px-4 sm:px-6 pb-8 bg-gradient-to-b from-black/75 via-black/35 to-transparent flex items-center justify-between gap-3 pointer-events-none transition-all duration-300 ease-out ${
            areControlsVisible
              ? "translate-y-0 opacity-100"
              : "-translate-y-4 opacity-0"
          } ${isNativePip ? "hidden" : ""}`}
          style={{
            paddingTop: "max(12px, env(safe-area-inset-top, 12px))",
          }}
        >
          {/* Left: Minimize & Partner Identity */}
          <div className="flex items-center gap-3 min-w-0 flex-1 pointer-events-auto">
            <button
              type="button"
              id="btn-minimize-live-swap"
              onClick={(e) => {
                e.stopPropagation();
                triggerHapticFeedback("light");
                setIsMinimized(true);
              }}
              className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/18 active:scale-95 text-white flex items-center justify-center transition border border-white/12 backdrop-blur-md cursor-pointer shrink-0"
              title="Minimize call"
              aria-label="Minimize call"
            >
              <ChevronDown className="w-5 h-5 stroke-[2.2]" />
            </button>

            <UserAvatar
              userId={partnerUid}
              src={partnerDisplayPhoto}
              name={partnerDisplayName}
              alt={partnerDisplayName}
              className="w-9 h-9 rounded-full object-cover border border-white/15 shrink-0"
            />

            <div className="flex flex-col min-w-0">
              <span className="text-[15px] font-semibold text-white tracking-tight truncate leading-tight">
                {partnerDisplayName}
              </span>
              <div className="flex items-center gap-1.5 text-[12px] text-white/65 leading-tight mt-0.5 min-w-0">
                <span
                  className={`inline-block w-1.5 h-1.5 rounded-full shrink-0 ${
                    callStage === "connected"
                      ? "bg-emerald-400"
                      : callStage === "failed"
                      ? "bg-rose-500"
                      : callStage === "reconnecting"
                      ? "bg-white/75 animate-pulse"
                      : "bg-sky-400 animate-pulse"
                  }`}
                />
                <span className="truncate">
                  {statusMessage === "Reconnecting..."
                    ? "Reconnecting..."
                    : isRemoteSpeaking
                    ? "Speaking"
                    : callStage === "connected"
                    ? teachingPhase === 1
                      ? "Your turn"
                      : "Partner turn"
                    : statusMessage}
                </span>
                {skillName && (
                  <span className="hidden sm:inline truncate text-white/45">
                    · {skillName}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Right: Duration Timer, Optional Turn Switch (Desktop), Native PiP */}
          <div className="flex items-center gap-2 shrink-0 pointer-events-auto">
            {(callStage === "connected" || callStage === "reconnecting") && (
              <div
                id="live-swap-timer-badge"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 backdrop-blur-md border border-white/12 text-white text-[12.5px] font-mono font-medium tabular-nums"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                <span>{formattedDuration}</span>
                {formattedRemaining && (
                  <span className="hidden sm:inline text-white/55">
                    / {formattedRemaining}
                  </span>
                )}
              </div>
            )}

            {(callStage === "connected" || callStage === "reconnecting") && (
              <button
                type="button"
                onClick={handleToggleTeachingTurn}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/18 active:scale-95 border border-white/12 text-[12px] font-medium text-[#FFFFFF] backdrop-blur-md transition cursor-pointer"
                title="Switch teaching turn"
              >
                <span>{teachingPhase === 1 ? "Your Turn" : "Partner Turn"}</span>
              </button>
            )}

            {nativePipSupported && (
              <button
                type="button"
                id="btn-enter-native-pip"
                onClick={() => mobileForegroundService.enterPipMode()}
                className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/18 active:scale-95 text-white flex items-center justify-center border border-white/12 backdrop-blur-md transition cursor-pointer"
                title="Picture in picture"
                aria-label="Picture in picture"
              >
                <Minimize2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </header>

      {/* ========================================================================= */}
      {/* 2. MAIN STAGE (Remote User Full-Screen Video & Educational Screen Share)  */}
      {/* ========================================================================= */}
      {(() => {
        const isScreenShareActive = isSharingScreen || isRemoteSharingScreen;

        return (
          <div
            ref={theaterStageRef}
            onPointerMove={handleLaserPointerMove}
            className="relative w-full h-full flex items-center justify-center overflow-hidden bg-[#0B0C10] select-none"
          >
            {/* Screen Share / Remote Video Stage (Full-screen, persistent mounting, never unmounted to prevent black screen) */}
            <div
              className={`absolute inset-0 w-full h-full flex items-center justify-center overflow-hidden transition-colors duration-300 ${
                isScreenShareActive ? "bg-[#07090E]" : "bg-black"
              }`}
            >
              <video
                ref={remoteVideoRef}
                poster={BLACK_POSTER}
                autoPlay
                playsInline
                muted={true}
                // @ts-ignore
                webkit-playsinline="true"
                x5-playsinline="true"
                controls={false}
                disablePictureInPicture
                onLoadedMetadata={(e) => {
                  e.currentTarget.play().catch(() => {
                    // INTENTIONAL: Video autoplay policy handled by subsequent events.
                  });
                  if (e.currentTarget.videoWidth > 0) setIsRemoteVideoPlaying(true);
                }}
                onCanPlay={(e) => {
                  e.currentTarget.play().catch(() => {
                    // INTENTIONAL: Video autoplay policy handled by subsequent events.
                  });
                  if (e.currentTarget.videoWidth > 0) setIsRemoteVideoPlaying(true);
                }}
                onResize={(e) => {
                  if (e.currentTarget.videoWidth > 0) setIsRemoteVideoPlaying(true);
                }}
                onPlaying={() => setIsRemoteVideoPlaying(true)}
                onLoadedData={(e) => {
                  if (e.currentTarget.videoWidth > 0) setIsRemoteVideoPlaying(true);
                }}
                onTouchStart={handleScreenTouchStart}
                onTouchMove={handleScreenTouchMove}
                onTouchEnd={handleScreenTouchEnd}
                onWheel={handleScreenWheel}
                onPointerDown={handleScreenPointerDown}
                onPointerMove={handleScreenPointerMove}
                onPointerUp={handleScreenPointerUp}
                style={{
                  transform: isRemoteSharingScreen
                    ? `${isLandscapeTheater ? "rotate(90deg) " : ""}scale(${screenZoomLevel}) translate(${screenPan.x}px, ${screenPan.y}px)`
                    : isLandscapeTheater
                    ? "rotate(90deg) scale(1.35)"
                    : undefined,
                  transformOrigin: "center center",
                  touchAction: isRemoteSharingScreen ? "none" : "auto",
                  willChange: isRemoteSharingScreen ? "transform" : "auto",
                }}
                className={`select-none ${
                  isRemoteSharingScreen ? "transition-none" : "transition-all duration-300 ease-out"
                } ${
                  isRemoteSharingScreen
                    ? screenFitMode === "contain"
                      ? "max-w-full max-h-full w-auto h-auto object-contain mx-auto my-auto shadow-2xl cursor-grab active:cursor-grabbing"
                      : "w-full h-full object-cover"
                    : "w-full h-full object-cover"
                } ${isRemoteVideoActive ? "opacity-100" : "opacity-0"}`}
              />
            </div>

            {/* Top Screen Share Status Bar for Presenter */}
            {isSharingScreen && (
              <div className="absolute top-[72px] sm:top-20 z-30 flex items-center gap-2.5 px-3.5 py-2 rounded-full bg-[#16171C]/90 backdrop-blur-xl border border-white/15 text-white shadow-xl">
                <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                <span className="text-xs sm:text-sm font-medium">Sharing screen</span>
                <button
                  type="button"
                  onClick={handleToggleScreenShare}
                  className="ml-1 px-3 py-1 rounded-full bg-[#EF4444] hover:bg-[#DC2626] active:scale-95 text-white text-xs font-semibold transition cursor-pointer"
                >
                  Stop
                </button>
              </div>
            )}

            {isRemoteSharingScreen && (
              <div className="absolute top-[72px] sm:top-20 z-30 flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-1.5 rounded-full bg-[#16171C]/90 backdrop-blur-xl border border-white/15 text-white shadow-2xl max-w-[94%] overflow-x-auto scrollbar-none">
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                  <span className="text-xs sm:text-sm font-medium truncate max-w-[120px] xs:max-w-[160px]">
                    {screenSharingPresenterName || partnerName}
                  </span>
                </div>

                {/* Tech-Giant Zoom / Pan pill for reading small code & presentation slides */}
                <div className="flex items-center gap-1 ml-1.5 border-l border-white/20 pl-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setScreenZoomLevel((prev) => {
                        const next = Math.max(1, +(prev - 0.25).toFixed(2));
                        if (next === 1) setScreenPan({ x: 0, y: 0 });
                        return next;
                      });
                    }}
                    className="p-1 rounded-full hover:bg-white/20 active:scale-90 text-white transition cursor-pointer"
                    title="Zoom out"
                    aria-label="Zoom out"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <span className="text-[11px] font-mono text-white/90 min-w-[34px] text-center font-bold">
                    {Math.round(screenZoomLevel * 100)}%
                  </span>
                  <button
                    type="button"
                    onClick={() => setScreenZoomLevel((prev) => Math.min(3, +(prev + 0.25).toFixed(2)))}
                    className="p-1 rounded-full hover:bg-white/20 active:scale-90 text-white transition cursor-pointer"
                    title="Zoom in"
                    aria-label="Zoom in"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                  {(screenZoomLevel !== 1 || screenPan.x !== 0 || screenPan.y !== 0) && (
                    <button
                      type="button"
                      onClick={() => {
                        setScreenZoomLevel(1);
                        setScreenPan({ x: 0, y: 0 });
                      }}
                      className="p-1 rounded-full hover:bg-white/20 active:scale-90 text-white/70 hover:text-white transition cursor-pointer ml-0.5"
                      title="Reset 100%"
                      aria-label="Reset zoom"
                    >
                      <RotateCcw className="w-3 h-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setScreenFitMode((prev) => (prev === "contain" ? "cover" : "contain"))}
                    className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-white/10 hover:bg-white/20 active:scale-95 text-white/90 transition ml-1 cursor-pointer"
                    title={screenFitMode === "contain" ? "Fit Entire Screen (100% visible)" : "Fill Screen (Cropped)"}
                  >
                    {screenFitMode === "contain" ? "Fit" : "Fill"}
                  </button>

                  {/* Mobile Landscape Rotate Button */}
                  <button
                    type="button"
                    onClick={() => setIsLandscapeTheater((prev) => !prev)}
                    className={`p-1 rounded-full transition cursor-pointer sm:hidden ${
                      isLandscapeTheater ? "bg-[#A88348]/30 text-[#E8D5B5]" : "hover:bg-white/20 text-white/80 hover:text-white"
                    }`}
                    title="Rotate landscape view"
                    aria-label="Rotate landscape view"
                  >
                    <Smartphone className={`w-3.5 h-3.5 ${isLandscapeTheater ? "rotate-90 text-[#E8D5B5]" : ""}`} />
                  </button>

                  {/* Laser Pointer Toggle */}
                  <button
                    type="button"
                    onClick={() => {
                      setIsLaserPointerActive((prev) => !prev);
                      if (isLaserPointerActive) {
                        setLocalLaser(null);
                        if (activeCallIdRef.current) {
                          callSignalingService.updateLaserPointer(activeCallIdRef.current, null, currentUserId);
                        }
                      }
                    }}
                    className={`p-1 rounded-full transition cursor-pointer ${
                      isLaserPointerActive
                        ? "bg-rose-500 text-white shadow-[0_0_12px_#f43f5e]"
                        : "hover:bg-white/20 text-white/80 hover:text-white"
                    }`}
                    title={isLaserPointerActive ? "Turn off Laser Pointer" : "Turn on Laser Pointer"}
                    aria-label="Laser Pointer"
                  >
                    <Zap className="w-3.5 h-3.5" />
                  </button>

                  {/* Fullscreen Button */}
                  <button
                    type="button"
                    onClick={handleToggleFullscreen}
                    className="p-1 rounded-full hover:bg-white/20 active:scale-90 text-white/80 hover:text-white transition cursor-pointer"
                    title="Toggle Fullscreen"
                    aria-label="Toggle fullscreen"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Interactive Laser Pointer (Local & Remote) */}
            {isLaserPointerActive && localLaser && (
              <div
                style={{ left: `${localLaser.x * 100}%`, top: `${localLaser.y * 100}%` }}
                className="absolute pointer-events-none -translate-x-1/2 -translate-y-1/2 z-40 flex items-center gap-1.5"
              >
                <div className="relative flex items-center justify-center">
                  <span className="w-5 h-5 rounded-full bg-rose-500/40 animate-ping absolute" />
                  <span className="w-3.5 h-3.5 rounded-full bg-rose-500 border-2 border-white shadow-[0_0_15px_#f43f5e]" />
                </div>
                <span className="px-1.5 py-0.5 rounded bg-black/80 backdrop-blur-sm text-[10.5px] font-bold text-rose-300 border border-rose-500/40 shadow-lg whitespace-nowrap">
                  Laser (You)
                </span>
              </div>
            )}

            {remoteLaser && (
              <div
                style={{ left: `${remoteLaser.x * 100}%`, top: `${remoteLaser.y * 100}%` }}
                className="absolute pointer-events-none -translate-x-1/2 -translate-y-1/2 z-40 flex items-center gap-1.5 transition-all duration-75"
              >
                <div className="relative flex items-center justify-center">
                  <span className="w-5 h-5 rounded-full bg-sky-400/40 animate-ping absolute" />
                  <span className="w-3.5 h-3.5 rounded-full bg-sky-400 border-2 border-white shadow-[0_0_15px_#38bdf8]" />
                </div>
                <span className="px-1.5 py-0.5 rounded bg-black/80 backdrop-blur-sm text-[10.5px] font-bold text-sky-300 border border-sky-400/40 shadow-lg whitespace-nowrap">
                  {remoteLaser.senderName || partnerName}
                </span>
              </div>
            )}

            {/* Hand Raised Alert Banner */}
            {(isHandRaised || partnerHandRaised) && (
              <div className="absolute top-16 sm:top-20 z-40 flex items-center gap-2 px-3.5 sm:px-4 py-1.5 rounded-full bg-[#1B4370]/95 backdrop-blur-md border border-[#A88348]/40 text-[#FFFFFF] shadow-2xl animate-in fade-in slide-in-from-top-2">
                <span className="text-sm">✋</span>
                <span className="text-xs sm:text-sm font-bold tracking-wide">
                  {isHandRaised ? "You raised hand" : `${partnerHandRaised} raised hand`}
                </span>
                {isHandRaised && (
                  <button
                    type="button"
                    onClick={handleToggleRaiseHand}
                    className="ml-1.5 px-2 py-0.5 rounded-full bg-white/15 hover:bg-white/25 text-[#FFFFFF] text-[10px] font-bold transition cursor-pointer"
                  >
                    Lower
                  </button>
                )}
              </div>
            )}

            {/* Native Android PiP Floating Overlay Badge */}
            {isNativePip && (
              <div className="absolute top-2 left-2 z-50 flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-black/60 backdrop-blur-md border border-white/20 text-white text-[10px] font-medium shadow-md pointer-events-none select-none">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                <span className="font-semibold tracking-wide">SwapSkill</span>
                {(callStage === "connected" || callStage === "reconnecting") && (
                  <span className="text-white/80 font-mono text-[10.5px]">· {formattedDuration}</span>
                )}
              </div>
            )}

            {/* Clean Center Calling / Voice-Only Stage */}
            {!isRemoteVideoActive && !isSharingScreen && (
              <div
                className={`relative flex flex-col items-center justify-center text-center z-10 max-w-sm ${
                  isNativePip ? "scale-75 p-2" : "px-6 py-8"
                }`}
              >
                <div
                  className="pointer-events-none absolute -inset-24 rounded-full opacity-70"
                  style={{
                    background: "radial-gradient(circle, rgba(201,169,110,0.09) 0%, transparent 65%)",
                  }}
                />

                <div className="relative mb-5 flex items-center justify-center">
                  {(callStage === "calling" ||
                    callStage === "ringing" ||
                    callStage === "waiting" ||
                    callStage === "connecting") && (
                    <div className="absolute w-36 h-36 sm:w-44 sm:h-44 rounded-full border border-white/15 animate-ping pointer-events-none" style={{ animationDuration: "2.4s" }} />
                  )}

                  <UserAvatar
                    userId={partnerUid}
                    src={partnerDisplayPhoto}
                    name={partnerDisplayName}
                    alt={partnerDisplayName}
                    className={`relative w-28 h-28 sm:w-36 sm:h-36 rounded-full object-cover shadow-[0_20px_50px_rgba(0,0,0,0.6)] z-10 transition-all duration-300 ${
                      isRemoteSpeaking
                        ? "ring-3 ring-emerald-400/90"
                        : "ring-1 ring-white/15"
                    }`}
                  />
                </div>

                <h3 className="font-display text-2xl sm:text-3xl font-semibold text-white tracking-tight truncate max-w-[280px]">
                  {partnerDisplayName}
                </h3>

                <p className="text-sm text-white/55 mt-1 font-normal truncate max-w-[260px]">
                  {skillName || "Live Swap Session"}
                </p>

                <div className="mt-3.5 flex items-center justify-center gap-2 text-[13px] font-medium text-white/75 tabular-nums">
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      callStage === "connected"
                        ? "bg-emerald-400"
                        : callStage === "failed"
                        ? "bg-rose-500"
                        : callStage === "reconnecting"
                        ? "bg-white/75 animate-pulse"
                        : "bg-sky-400 animate-pulse"
                    }`}
                  />
                  {callStage === "connected" ? (
                    <span className="font-mono text-white/85">{formattedDuration}</span>
                  ) : (
                    <span className="truncate max-w-[240px]">{statusMessage}</span>
                  )}
                </div>

                {/* Error Display & Retry */}
                {errorMessage && (
                  <div className="mt-5 p-3.5 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-200 text-xs flex flex-col items-center gap-2.5 max-w-xs">
                    <div className="flex items-center gap-1.5 text-center">
                      <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                      <span>{errorMessage}</span>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        setErrorMessage(null);
                        setCallStage("connecting");
                        setStatusMessage("Connecting...");
                        const prevCallId = activeCallIdRef.current;
                        await cleanupActiveCall("User clicked retry");
                        const stream = await acquireLocalMedia();
                        if ((stream && stream.active) || (!isCaller && (incomingCallId || prevCallId))) {
                          joinLiveSession(sessionId, currentUserId);
                          const retryCallId = incomingCallId || prevCallId;
                          if (!isCaller && retryCallId) {
                            hasInitiatedRef.current = true;
                            activeCallIdRef.current = retryCallId;
                            isNegotiatingRef.current = true;
                            startAnswererWorkflow(retryCallId, stream || null);
                          } else if (isCaller && stream) {
                            hasInitiatedRef.current = true;
                            const newCallId = generateUniqueCallId(sessionId);
                            activeCallIdRef.current = newCallId;
                            isNegotiatingRef.current = true;
                            updateDoc(doc(db, "sessions", sessionId), {
                              currentCallId: newCallId,
                              currentCallCallerId: currentUserId,
                              callUpdatedAt: serverTimestamp(),
                            }).catch((err) => {
                              logWarn("session.update", err);
                            });
                            startOffererWorkflow(newCallId, stream);
                          } else {
                            setCallStage("waiting");
                            setStatusMessage(`Waiting for ${partnerNameRef.current} to join...`);
                          }
                        }
                      }}
                      className="px-3.5 py-1.5 bg-rose-500 hover:bg-rose-600 active:scale-95 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" /> Retry & Connect
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Floating Local / Partner Camera PiP */}
            {isPiPMinimized ? (
              <button
                type="button"
                onClick={() => setIsPiPMinimized(false)}
                className={`absolute right-4 sm:right-6 z-40 px-3 py-1.5 rounded-full bg-[#16171C]/90 border border-white/15 text-white shadow-xl flex items-center gap-2 text-xs font-medium backdrop-blur-md hover:bg-[#1E2028] transition-[top,background-color] duration-300 active:scale-95 cursor-pointer select-none ${
                  areControlsVisible ? "top-[74px] sm:top-20" : "top-4 sm:top-5"
                }`}
                title="Expand camera preview"
              >
                <UserAvatar
                  userId={isSharingScreen ? partnerUid : currentUserId}
                  src={isSharingScreen ? partnerDisplayPhoto : currentDisplayPhoto}
                  name={isSharingScreen ? partnerDisplayName : currentDisplayName}
                  alt="Preview"
                  className="w-5 h-5 rounded-full object-cover"
                />
                <span>Camera</span>
                <ChevronDown className="w-3.5 h-3.5 rotate-180 text-white/70" />
              </button>
            ) : (
              <div
                id="local-pip-preview"
                onPointerDown={handlePipPointerDown}
                onPointerMove={handlePipPointerMove}
                onPointerUp={handlePipPointerUp}
                style={
                  pipPosition
                    ? { left: `${pipPosition.x}px`, top: `${pipPosition.y}px`, right: "auto" }
                    : undefined
                }
                className={`absolute ${
                  isNativePip ? "hidden" : ""
                } ${
                  pipPosition
                    ? ""
                    : areControlsVisible
                    ? "top-[74px] right-4 sm:top-20 sm:right-6"
                    : "top-4 right-4 sm:top-5 sm:right-6"
                } w-[104px] h-[148px] sm:w-36 sm:h-52 rounded-2xl overflow-hidden border ${
                  (isSharingScreen ? isRemoteSpeaking : isLocalSpeaking)
                    ? "border-emerald-400/80 ring-2 ring-emerald-400/35"
                    : "border-white/18"
                } shadow-[0_14px_36px_rgba(0,0,0,0.65)] z-40 bg-[#141519]/95 backdrop-blur-md flex items-center justify-center cursor-grab active:cursor-grabbing select-none touch-none transition-[top,border-color] duration-300`}
              >
                {/* Minimize PiP */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsPiPMinimized(true);
                  }}
                  className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/55 hover:bg-black/80 active:scale-90 text-white/85 hover:text-white flex items-center justify-center transition z-50 cursor-pointer"
                  title="Minimize camera preview"
                  aria-label="Minimize preview"
                >
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>

                {/* Video in PiP */}
                <video
                  ref={(el) => {
                    if (!el) return;
                    if (isSharingScreen && hasRemoteVideo && remoteStreamRef.current) {
                      bindMediaTracksToElement(el, remoteStreamRef.current, "video");
                    } else {
                      localVideoRef.current = el;
                      if (localStreamRef.current) {
                        bindMediaTracksToElement(el, localStreamRef.current, "video");
                      }
                    }
                  }}
                  poster={BLACK_POSTER}
                  autoPlay
                  playsInline
                  muted
                  // @ts-ignore
                  webkit-playsinline="true"
                  x5-playsinline="true"
                  controls={false}
                  disablePictureInPicture
                  onPlaying={() => setIsLocalVideoPlaying(true)}
                  onLoadedData={() => setIsLocalVideoPlaying(true)}
                  className={`w-full h-full object-cover pointer-events-none transition-opacity duration-200 ${
                    !isSharingScreen && facingMode === "user" ? "-scale-x-100" : ""
                  } ${(!isSharingScreen && isVideoMuted) || (isSharingScreen && !hasRemoteVideo) ? "hidden" : "block"} ${
                    isLocalVideoPlaying || (isSharingScreen && isRemoteVideoPlaying) ? "opacity-100" : "opacity-0"
                  }`}
                />

                {/* Clean Fallback Avatar if Local Camera is Off */}
                {((!isSharingScreen && isVideoMuted) || (isSharingScreen && !hasRemoteVideo)) && (
                  <div className="flex flex-col items-center justify-center gap-1.5 p-2 text-center pointer-events-none">
                    <UserAvatar
                      userId={isSharingScreen ? partnerUid : currentUserId}
                      src={isSharingScreen ? partnerDisplayPhoto : currentDisplayPhoto}
                      name={isSharingScreen ? partnerDisplayName : currentDisplayName}
                      alt={isSharingScreen ? partnerDisplayName : currentDisplayName}
                      className="w-11 h-11 rounded-full object-cover border border-white/15"
                    />
                    <span className="text-[10.5px] text-white/60 font-medium">
                      {isSharingScreen ? "Camera off" : "Camera off"}
                    </span>
                  </div>
                )}

                {/* Bottom Bar on PiP: Clean Label + Flip Camera */}
                <div className="absolute inset-x-1.5 bottom-1.5 flex items-center justify-between gap-1 pointer-events-none">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/60 backdrop-blur-xs text-[10px] font-medium text-white/90">
                    <span>You</span>
                    {isAudioMuted && <MicOff className="w-2.5 h-2.5 text-rose-400 shrink-0" />}
                  </span>

                  {!isVideoMuted && !isSharingScreen && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSwitchCamera();
                      }}
                      className="pointer-events-auto w-6 h-6 rounded-full bg-black/60 hover:bg-black/85 active:scale-90 text-white/90 flex items-center justify-center transition cursor-pointer"
                      title="Flip camera"
                      aria-label="Flip camera"
                    >
                      <SwitchCamera className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
        })()}

        {/* Toast Banner for Camera Flip Warning / Error */}
        {cameraFlipError && (
          <div className="absolute top-[74px] sm:top-20 z-50 left-1/2 -translate-x-1/2 px-3.5 py-2 rounded-full bg-[#16171C]/95 backdrop-blur-xl text-[#F5F5F7] text-[12.5px] font-medium shadow-xl border border-rose-500/35 flex items-center gap-2 pointer-events-none">
            <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <span>{cameraFlipError}</span>
          </div>
        )}

        {/* ========================================================================= */}
        {/* 4. BOTTOM CONTROLS DOCK (Symmetrical Tech-Giant Dock)                     */}
        {/* ========================================================================= */}
        <footer
          className={`absolute bottom-0 inset-x-0 z-30 w-full px-4 sm:px-6 pt-10 flex flex-col items-center justify-center bg-gradient-to-t from-black/85 via-black/45 to-transparent transition-all duration-300 ease-out pb-[max(1.25rem,env(safe-area-inset-bottom,20px))] ${
            areControlsVisible
              ? "translate-y-0 opacity-100 pointer-events-auto"
              : "translate-y-6 opacity-0 pointer-events-none"
          } ${isNativePip ? "hidden" : ""}`}
        >
        {/* Mobile Slide-Up More Actions Sheet */}
        <AnimatePresence>
          {isMoreActionsOpen && (
            <motion.div
              id="more-actions-sheet"
              initial={{ opacity: 0, y: 16, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 16, scale: 0.97 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="sm:hidden absolute bottom-24 z-50 w-[92%] max-w-sm rounded-3xl bg-[#16171C]/95 backdrop-blur-2xl border border-white/12 p-4 shadow-[0_24px_60px_rgba(0,0,0,0.85)]"
            >
              <div className="flex items-center justify-between pb-3 mb-3 border-b border-white/10">
                <span className="text-[13px] font-semibold text-white">Call options</span>
                <button
                  type="button"
                  onClick={() => setIsMoreActionsOpen(false)}
                  className="w-7 h-7 rounded-full text-white/60 hover:text-white hover:bg-white/10 flex items-center justify-center transition cursor-pointer"
                  aria-label="Close options"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Quick Reactions Row */}
              <div className="flex items-center justify-between px-2 py-1.5 mb-3 bg-white/[0.04] rounded-2xl border border-white/[0.07]">
                {["👏", "❤️", "🔥", "💡", "🎉", "👍"].map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => {
                      handleSendReaction(emoji);
                      setIsMoreActionsOpen(false);
                    }}
                    className="text-xl p-1.5 hover:scale-120 active:scale-90 transition-transform cursor-pointer"
                  >
                    {emoji}
                  </button>
                ))}
              </div>

              {/* Action Tiles Grid */}
              <div className="grid grid-cols-3 gap-2">
                {/* 1. Flip Camera */}
                <button
                  type="button"
                  onClick={() => {
                    handleSwitchCamera();
                    setIsMoreActionsOpen(false);
                  }}
                  disabled={isVideoMuted}
                  className={`flex flex-col items-center justify-center gap-1.5 p-3 rounded-2xl border transition active:scale-95 cursor-pointer ${
                    isVideoMuted
                      ? "opacity-35 pointer-events-none bg-white/[0.03] border-white/[0.06] text-white/40"
                      : "bg-white/[0.07] hover:bg-white/[0.12] border-white/[0.08] text-white"
                  }`}
                >
                  <SwitchCamera className="w-5 h-5" />
                  <span className="text-[11px] font-medium text-white/85">Flip</span>
                </button>

                {/* 2. Speaker Mode */}
                <button
                  type="button"
                  onClick={handleToggleSpeaker}
                  className={`flex flex-col items-center justify-center gap-1.5 p-3 rounded-2xl border transition active:scale-95 cursor-pointer ${
                    isSpeakerOn
                      ? "bg-white/15 border-white/25 text-white"
                      : "bg-white/[0.07] hover:bg-white/[0.12] border-white/[0.08] text-white/80"
                  }`}
                >
                  {isSpeakerOn ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5 text-white/70" />}
                  <span className="text-[11px] font-medium">{isSpeakerOn ? "Speaker" : "Earpiece"}</span>
                </button>

                {/* 3. Raise Hand */}
                <button
                  type="button"
                  onClick={() => {
                    handleToggleRaiseHand();
                    setIsMoreActionsOpen(false);
                  }}
                  className={`flex flex-col items-center justify-center gap-1.5 p-3 rounded-2xl border transition active:scale-95 cursor-pointer ${
                    isHandRaised
                      ? "bg-[#A88348]/25 border-[#E8D5B5]/45 text-[#E8D5B5]"
                      : "bg-white/[0.07] hover:bg-white/[0.12] border-white/[0.08] text-white"
                  }`}
                >
                  <Hand className="w-5 h-5" />
                  <span className="text-[11px] font-medium">{isHandRaised ? "Lower" : "Raise hand"}</span>
                </button>

                {/* 4. Whiteboard & Code Studio */}
                <button
                  type="button"
                  onClick={() => {
                    triggerHapticFeedback("light");
                    setIsStudioOpen(true);
                    setIsMoreActionsOpen(false);
                  }}
                  className="flex flex-col items-center justify-center gap-1.5 p-3 rounded-2xl bg-white/[0.07] hover:bg-white/[0.12] border border-white/[0.08] text-white transition active:scale-95 cursor-pointer"
                >
                  <Sparkles className="w-5 h-5" />
                  <span className="text-[11px] font-medium text-white/85">Whiteboard</span>
                </button>

                {/* 5. Rotate View */}
                <button
                  type="button"
                  onClick={() => {
                    handleToggleRotateView();
                    setIsMoreActionsOpen(false);
                  }}
                  className={`flex flex-col items-center justify-center gap-1.5 p-3 rounded-2xl border transition active:scale-95 cursor-pointer ${
                    isLandscapeTheater
                      ? "bg-[#A88348]/25 border-[#E8D5B5]/45 text-[#E8D5B5]"
                      : "bg-white/[0.07] hover:bg-white/[0.12] border-white/[0.08] text-white"
                  }`}
                >
                  <Smartphone className={`w-5 h-5 ${isLandscapeTheater ? "rotate-90" : ""}`} />
                  <span className="text-[11px] font-medium text-white/85">Rotate</span>
                </button>

                {/* 6. Teaching Turn Switch */}
                <button
                  type="button"
                  onClick={() => {
                    handleToggleTeachingTurn();
                    setIsMoreActionsOpen(false);
                  }}
                  className="flex flex-col items-center justify-center gap-1.5 p-3 rounded-2xl bg-white/[0.07] hover:bg-white/[0.12] border border-white/[0.08] text-white transition active:scale-95 cursor-pointer"
                >
                  <RefreshCw className="w-5 h-5 text-[#E8D5B5]" />
                  <span className="text-[11px] font-medium text-white/85">
                    {teachingPhase === 1 ? "Your turn" : "Partner turn"}
                  </span>
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Mobile Symmetrical 5-Column Primary Dock */}
        <div className="sm:hidden grid grid-cols-5 items-center w-full max-w-[368px] px-2.5 py-2.5 rounded-[28px] bg-[#16171C]/90 backdrop-blur-2xl border border-white/12 shadow-[0_20px_50px_rgba(0,0,0,0.75)]">
          {/* 1. Mic */}
          <button
            type="button"
            id="btn-toggle-mic"
            onClick={handleToggleMic}
            className="flex flex-col items-center justify-center gap-1 cursor-pointer active:scale-92 transition-transform touch-manipulation"
            title={isAudioMuted ? "Unmute microphone" : "Mute microphone"}
            aria-label="Toggle microphone"
          >
            <div
              className={`w-12 h-12 rounded-full flex items-center justify-center transition ${
                isAudioMuted
                  ? "bg-rose-500 text-white"
                  : "bg-white/12 hover:bg-white/18 text-white"
              }`}
            >
              {isAudioMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
            </div>
            <span className={`text-[11px] font-medium whitespace-nowrap ${isAudioMuted ? "text-rose-400" : "text-white/75"}`}>
              {isAudioMuted ? "Unmute" : "Mute"}
            </span>
          </button>

          {/* 2. Camera */}
          <button
            type="button"
            id="btn-toggle-video"
            onClick={handleToggleVideo}
            className="flex flex-col items-center justify-center gap-1 cursor-pointer active:scale-92 transition-transform touch-manipulation"
            title={isVideoMuted ? "Turn camera on" : "Turn camera off"}
            aria-label="Toggle camera"
          >
            <div
              className={`w-12 h-12 rounded-full flex items-center justify-center transition ${
                isVideoMuted
                  ? "bg-rose-500 text-white"
                  : "bg-white/12 hover:bg-white/18 text-white"
              }`}
            >
              {isVideoMuted ? <VideoOff className="w-5 h-5" /> : <Video className="w-5 h-5" />}
            </div>
            <span className={`text-[11px] font-medium whitespace-nowrap ${isVideoMuted ? "text-rose-400" : "text-white/75"}`}>
              {isVideoMuted ? "Cam Off" : "Camera"}
            </span>
          </button>

          {/* 3. Share */}
          <button
            type="button"
            id="btn-toggle-screen-share"
            onClick={handleToggleScreenShare}
            className="flex flex-col items-center justify-center gap-1 cursor-pointer active:scale-92 transition-transform touch-manipulation"
            title={isSharingScreen ? "Stop sharing screen" : "Share screen"}
            aria-label="Share screen"
          >
            <div
              className={`w-12 h-12 rounded-full flex items-center justify-center transition ${
                isSharingScreen
                  ? "bg-emerald-500 text-white"
                  : "bg-white/12 hover:bg-white/18 text-white"
              }`}
            >
              {isSharingScreen ? <MonitorOff className="w-5 h-5" /> : <MonitorUp className="w-5 h-5" />}
            </div>
            <span className={`text-[11px] font-medium whitespace-nowrap ${isSharingScreen ? "text-emerald-400" : "text-white/75"}`}>
              {isSharingScreen ? "Sharing" : "Share"}
            </span>
          </button>

          {/* 4. More */}
          <button
            type="button"
            id="btn-mobile-more-actions"
            onClick={() => {
              triggerHapticFeedback("light");
              setIsMoreActionsOpen((prev) => !prev);
            }}
            className="relative flex flex-col items-center justify-center gap-1 cursor-pointer active:scale-92 transition-transform touch-manipulation"
            title="More options"
            aria-label="More options"
          >
            <div
              className={`w-12 h-12 rounded-full flex items-center justify-center transition ${
                isMoreActionsOpen
                  ? "bg-white/25 text-white"
                  : "bg-white/12 hover:bg-white/18 text-white"
              }`}
            >
              <MoreHorizontal className="w-5 h-5" />
            </div>
            {(isHandRaised || partnerHandRaised) && (
              <span className="absolute top-0.5 right-3 w-2 h-2 rounded-full bg-white ring-2 ring-[#16171C]" />
            )}
            <span className="text-[11px] font-medium text-white/75 whitespace-nowrap">More</span>
          </button>

          {/* 5. End */}
          <button
            type="button"
            id="btn-end-call"
            onClick={() => {
              triggerHapticFeedback("medium");
              if (callStage === "failed" || callStage === "ended") {
                void handleEndCall("User closed failed call", "pause");
                return;
              }
              setShowEndConfirmSheet(true);
            }}
            className="flex flex-col items-center justify-center gap-1 cursor-pointer active:scale-92 transition-transform touch-manipulation"
            title="End or pause session"
            aria-label="End or pause session"
          >
            <div className="w-12 h-12 rounded-full bg-[#EF4444] hover:bg-[#DC2626] text-white flex items-center justify-center transition shadow-lg shadow-red-600/25">
              <PhoneOff className="w-5 h-5" />
            </div>
            <span className="text-[11px] font-medium text-red-400 whitespace-nowrap">End</span>
          </button>
        </div>

        {/* Desktop Clean Controls Dock */}
        <div className="hidden sm:flex items-center justify-center gap-3 bg-[#16171C]/90 backdrop-blur-2xl border border-white/12 rounded-[30px] px-5 py-3 shadow-[0_20px_50px_rgba(0,0,0,0.75)] max-w-full">
          {/* Desktop Flip Camera */}
          <button
            type="button"
            id="btn-switch-camera"
            onClick={handleSwitchCamera}
            className={`flex flex-col items-center gap-1 group cursor-pointer active:scale-92 transition-transform w-13 ${
              isVideoMuted ? "opacity-35 pointer-events-none" : ""
            }`}
            title="Flip camera"
            aria-label="Flip camera"
            disabled={isVideoMuted}
          >
            <div className="w-12 h-12 rounded-full bg-white/10 hover:bg-white/18 text-white flex items-center justify-center transition">
              <SwitchCamera className="w-5 h-5" />
            </div>
            <span className="text-[11px] font-medium text-white/70 group-hover:text-white transition">Flip</span>
          </button>

          {/* Desktop Speaker Toggle */}
          <button
            type="button"
            id="btn-toggle-speaker"
            onClick={handleToggleSpeaker}
            className="flex flex-col items-center gap-1 group cursor-pointer active:scale-92 transition-transform w-13"
            title={isSpeakerOn ? "Speaker on" : "Earpiece mode"}
            aria-label="Toggle speaker"
          >
            <div
              className={`w-12 h-12 rounded-full flex items-center justify-center transition ${
                isSpeakerOn
                  ? "bg-white/18 text-white"
                  : "bg-white/8 text-white/65 hover:bg-white/14"
              }`}
            >
              {isSpeakerOn ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
            </div>
            <span className="text-[11px] font-medium text-white/70 group-hover:text-white transition">
              {isSpeakerOn ? "Speaker" : "Earpiece"}
            </span>
          </button>

          <div className="w-px h-8 bg-white/12 mx-1" />

          {/* Desktop Mic */}
          <button
            type="button"
            onClick={handleToggleMic}
            className="flex flex-col items-center gap-1 group cursor-pointer active:scale-92 transition-transform w-13"
            title={isAudioMuted ? "Unmute microphone" : "Mute microphone"}
            aria-label="Toggle microphone"
          >
            <div
              className={`w-12 h-12 rounded-full flex items-center justify-center transition ${
                isAudioMuted
                  ? "bg-rose-500 text-white"
                  : "bg-white/12 hover:bg-white/20 text-white"
              }`}
            >
              {isAudioMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
            </div>
            <span className={`text-[11px] font-medium transition ${isAudioMuted ? "text-rose-400" : "text-white/70 group-hover:text-white"}`}>
              {isAudioMuted ? "Unmute" : "Mute"}
            </span>
          </button>

          {/* Desktop Camera */}
          <button
            type="button"
            onClick={handleToggleVideo}
            className="flex flex-col items-center gap-1 group cursor-pointer active:scale-92 transition-transform w-13"
            title={isVideoMuted ? "Turn camera on" : "Turn camera off"}
            aria-label="Toggle camera"
          >
            <div
              className={`w-12 h-12 rounded-full flex items-center justify-center transition ${
                isVideoMuted
                  ? "bg-rose-500 text-white"
                  : "bg-white/12 hover:bg-white/20 text-white"
              }`}
            >
              {isVideoMuted ? <VideoOff className="w-5 h-5" /> : <Video className="w-5 h-5" />}
            </div>
            <span className={`text-[11px] font-medium transition ${isVideoMuted ? "text-rose-400" : "text-white/70 group-hover:text-white"}`}>
              {isVideoMuted ? "Cam Off" : "Camera"}
            </span>
          </button>

          {/* Desktop Share Screen */}
          <button
            type="button"
            onClick={handleToggleScreenShare}
            className="flex flex-col items-center gap-1 group cursor-pointer active:scale-92 transition-transform w-13"
            title={isSharingScreen ? "Stop sharing screen" : "Share screen"}
            aria-label="Share screen"
          >
            <div
              className={`w-12 h-12 rounded-full flex items-center justify-center transition ${
                isSharingScreen
                  ? "bg-emerald-500 text-white"
                  : "bg-white/12 hover:bg-white/20 text-white"
              }`}
            >
              {isSharingScreen ? <MonitorOff className="w-5 h-5" /> : <MonitorUp className="w-5 h-5" />}
            </div>
            <span className={`text-[11px] font-medium transition ${isSharingScreen ? "text-emerald-400" : "text-white/70 group-hover:text-white"}`}>
              {isSharingScreen ? "Sharing" : "Share"}
            </span>
          </button>

          <div className="w-px h-8 bg-white/12 mx-1" />

          {/* Desktop Reactions */}
          <button
            type="button"
            id="btn-toggle-reactions"
            onClick={() => {
              triggerHapticFeedback("light");
              setIsReactionPickerOpen((prev) => !prev);
            }}
            className="flex flex-col items-center gap-1 group cursor-pointer active:scale-92 transition-transform w-13"
            title="Send reaction"
            aria-label="Send reaction"
          >
            <div
              className={`w-12 h-12 rounded-full flex items-center justify-center transition ${
                isReactionPickerOpen
                  ? "bg-white text-black"
                  : "bg-white/10 hover:bg-white/18 text-white"
              }`}
            >
              <Smile className="w-5 h-5" />
            </div>
            <span className="text-[11px] font-medium text-white/70 group-hover:text-white transition">React</span>
          </button>

          {/* Desktop Raise Hand */}
          <button
            type="button"
            id="btn-toggle-raise-hand"
            onClick={handleToggleRaiseHand}
            className="flex flex-col items-center gap-1 group cursor-pointer active:scale-92 transition-transform w-13"
            title={isHandRaised ? "Lower hand" : "Raise hand"}
            aria-label="Toggle raise hand"
          >
            <div
              className={`w-12 h-12 rounded-full flex items-center justify-center transition ${
                isHandRaised
                  ? "bg-[#1B4370] text-[#E8D5B5] border border-[#A88348]/50 shadow-lg shadow-[#1B4370]/40"
                  : "bg-white/10 hover:bg-white/18 text-white"
              }`}
            >
              <Hand className="w-5 h-5" />
            </div>
            <span className={`text-[11px] font-medium transition ${isHandRaised ? "text-[#E8D5B5]" : "text-white/70 group-hover:text-white"}`}>
              {isHandRaised ? "Raised" : "Hand"}
            </span>
          </button>

          {/* Desktop Whiteboard */}
          <button
            type="button"
            id="btn-open-presentation-studio"
            onClick={() => {
              triggerHapticFeedback("light");
              setIsStudioOpen(true);
            }}
            className="flex flex-col items-center gap-1 group cursor-pointer active:scale-92 transition-transform w-14"
            title="Open whiteboard & code studio"
            aria-label="Open whiteboard"
          >
            <div className="w-12 h-12 rounded-full bg-white/10 hover:bg-white/18 text-white flex items-center justify-center transition">
              <Sparkles className="w-5 h-5" />
            </div>
            <span className="text-[11px] font-medium text-white/70 group-hover:text-white transition">Board</span>
          </button>

          {/* Desktop End Call */}
          <button
            type="button"
            onClick={() => {
              triggerHapticFeedback("medium");
              if (callStage === "failed" || callStage === "ended") {
                void handleEndCall("User closed failed call", "pause");
                return;
              }
              setShowEndConfirmSheet(true);
            }}
            className="flex flex-col items-center gap-1 group cursor-pointer active:scale-92 transition-transform w-13 ml-1"
            title="End or pause session"
            aria-label="End or pause session"
          >
            <div className="w-12 h-12 rounded-full bg-[#EF4444] hover:bg-[#DC2626] text-white flex items-center justify-center shadow-lg shadow-red-600/25 transition">
              <PhoneOff className="w-5 h-5" />
            </div>
            <span className="text-[11px] font-medium text-red-400 group-hover:text-red-300 transition">End</span>
          </button>
        </div>

        {/* Desktop Quick Emoji Reaction Pill Picker */}
        <AnimatePresence>
          {isReactionPickerOpen && (
            <motion.div
              initial={{ opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.96 }}
              className="absolute bottom-24 z-50 flex items-center gap-1.5 px-3 py-2 rounded-full bg-[#16171C]/95 backdrop-blur-2xl border border-white/15 shadow-2xl"
            >
              {["👏", "❤️", "🔥", "💡", "🎉", "💯", "👍"].map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => handleSendReaction(emoji)}
                  className="text-xl p-1.5 hover:scale-125 active:scale-95 transition-transform cursor-pointer hover:bg-white/10 rounded-full select-none"
                  title={`Send ${emoji}`}
                >
                  {emoji}
                </button>
              ))}
            </motion.div>
          )}
        </AnimatePresence>
      </footer>

      {/* Screen Share Toast Notification (Properly positioned below header with semantic icon) */}
      {screenShareToast && (() => {
        const isErrToast = /fail|could not|error|not connected|open the/i.test(screenShareToast);
        return (
          <div
            className={`absolute top-[74px] sm:top-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#16171C]/95 text-white text-xs font-medium shadow-2xl backdrop-blur-xl max-w-[90vw] sm:max-w-sm text-center pointer-events-none border ${
              isErrToast ? "border-rose-500/35" : "border-white/15"
            }`}
          >
            <div className="flex items-center justify-center gap-2">
              {isErrToast ? (
                <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              ) : (
                <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
              )}
              <span className="truncate">{screenShareToast}</span>
            </div>
          </div>
        );
      })()}

      {/* Real-Time Floating Emoji Reaction Burst */}
      <div className="absolute inset-0 pointer-events-none z-50 overflow-hidden">
        <AnimatePresence>
          {floatingReactions.map((reaction) => (
            <motion.div
              key={reaction.key}
              initial={{ opacity: 0, y: 0, scale: 0.6 }}
              animate={{
                opacity: [0, 1, 1, 0],
                y: -280 - Math.random() * 120,
                x: (Math.random() - 0.5) * 80,
                scale: [0.6, 1.3, 1.1, 0.9],
              }}
              exit={{ opacity: 0 }}
              transition={{ duration: 3.2, ease: "easeOut" }}
              style={{
                position: "absolute",
                bottom: "100px",
                left: `${reaction.x}%`,
              }}
              className="flex flex-col items-center select-none"
            >
              <span className="text-3xl sm:text-4xl filter drop-shadow-[0_4px_12px_rgba(0,0,0,0.6)]">
                {reaction.emoji}
              </span>
              <span className="text-[10px] font-semibold text-white/90 bg-black/60 px-1.5 py-0.5 rounded-full backdrop-blur-sm border border-white/10 mt-1 whitespace-nowrap">
                {reaction.senderName}
              </span>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      {/* Mobile Browser Screen Share Guidance Modal */}
      <AnimatePresence>
        {showMobileScreenShareHelp && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="w-full max-w-sm rounded-2xl bg-[#161B22] border border-white/15 p-5 shadow-2xl text-white"
            >
              <div className="flex items-center justify-between mb-3.5">
                <div className="flex items-center gap-2.5">
                  <div className="p-2.5 rounded-xl bg-[#A88348]/20 text-[#E8D5B5]">
                    <Smartphone className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-display font-bold text-base leading-tight">Mobile Screen Share</h3>
                    <p className="text-xs text-white/60">Android Browser Security Policy</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMobileScreenShareHelp(false)}
                  className="p-1.5 rounded-full hover:bg-white/10 text-white/60 hover:text-white transition cursor-pointer"
                  title="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-3 text-xs text-white/80 leading-relaxed mb-4">
                <p>
                  You are running SwapSkill in a mobile browser. Android OS blocks browser tabs from recording your other apps and home screen for system security.
                </p>

                <div className="p-3 rounded-xl bg-white/5 border border-white/10 space-y-2">
                  <div className="font-semibold text-white flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-sky-400 shrink-0" />
                    How to enable screen share in Chrome:
                  </div>
                  <ol className="list-decimal list-inside space-y-1 text-white/70 pl-1 text-[11px]">
                    <li>Tap Chrome's 3-dot menu (<span className="text-white font-bold">⋮</span>) at top right</li>
                    <li>Check the <span className="text-sky-300 font-semibold">'Desktop site'</span> box</li>
                    <li>Tap <span className="text-white font-semibold">Share Screen</span> again to broadcast!</li>
                  </ol>
                </div>

                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-300">
                  <div className="font-semibold flex items-center gap-1.5 mb-1">
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    Live Presentation & Whiteboard:
                  </div>
                  <p className="text-[11px] text-emerald-200/80">
                    You can present interactive live code, draw diagrams, write notes, and share slides directly inside this browser call!
                  </p>
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowMobileScreenShareHelp(false);
                    setIsStudioOpen(true);
                  }}
                  className="flex-1 py-2.5 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-95 text-white font-semibold text-xs transition cursor-pointer flex items-center justify-center gap-1.5 shadow-md shadow-emerald-500/30"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Open Studio
                </button>
                <button
                  type="button"
                  onClick={() => setShowMobileScreenShareHelp(false)}
                  className="py-2.5 px-4 rounded-xl bg-white/10 hover:bg-white/15 active:scale-95 text-white font-semibold text-xs transition cursor-pointer"
                >
                  Got It
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Live Screen Share Studio (Whiteboard, Code, Notes, Slides) */}
      {isStudioOpen && (
        <LiveScreenShareStudio
          partnerName={partnerDisplayName}
          skillName={skillName}
          onStreamReady={startScreenShareWithStream}
          onStopSharing={handleToggleScreenShare}
        />
      )}

      {/* Scheduled Time Completed Non-Blocking Notice */}
      <AnimatePresence>
        {remainingSessionSeconds === 0 &&
          durationSeconds >= 10 &&
          !timeCompleteNoticeDismissed &&
          !showEndConfirmSheet &&
          !partnerLeftPrompt &&
          (callStage === "connected" || callStage === "reconnecting") && (
            <motion.div
              initial={{ opacity: 0, y: -16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -16 }}
              className="no-controls-toggle absolute top-16 sm:top-20 left-1/2 -translate-x-1/2 z-50 w-[92%] max-w-md rounded-2xl bg-zinc-950/95 backdrop-blur-xl border border-white/20 p-3.5 shadow-2xl flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-[#A88348]/20 border border-[#A88348]/35 flex items-center justify-center text-[#E8D5B5] shrink-0">
                  <Clock className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-[12.5px] font-bold text-white truncate">
                    Scheduled swap time reached
                  </p>
                  <p className="text-[11px] text-white/65 truncate">
                    Wrap up cleanly or continue talking as needed.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setTimeCompleteNoticeDismissed(true)}
                  className="h-8 px-2.5 rounded-lg bg-white/10 hover:bg-white/15 text-white/85 text-[11px] font-semibold transition cursor-pointer"
                >
                  Wait
                </button>
                <button
                  type="button"
                  onClick={() => setShowEndConfirmSheet(true)}
                  className="h-8 px-3 rounded-lg bg-[#1B4370] hover:bg-[#133154] border border-[#A88348]/40 text-white text-[11px] font-bold transition cursor-pointer"
                >
                  End & Rate
                </button>
              </div>
            </motion.div>
          )}
      </AnimatePresence>

      {/* End / Pause & Rejoin Decision Sheet */}
      <AnimatePresence>
        {showEndConfirmSheet && (
          <div
            onClick={() => setShowEndConfirmSheet(false)}
            className="no-controls-toggle fixed inset-0 z-[100000] bg-black/75 backdrop-blur-md flex items-end sm:items-center justify-center sm:p-4"
          >
            <motion.div
              initial={{ opacity: 0, y: 24, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 20, scale: 0.97 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl bg-[#111217] border-t sm:border border-white/15 p-5 sm:p-6 shadow-2xl text-white space-y-4"
              style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom, 24px))" }}
            >
              <div className="w-10 h-1 rounded-full bg-white/20 mx-auto sm:hidden" />

              <div className="flex items-center gap-3">
                <UserAvatar
                  userId={partnerUid}
                  src={partnerDisplayPhoto}
                  name={partnerDisplayName}
                  alt={partnerDisplayName}
                  roundedClassName="rounded-2xl"
                  className="w-11 h-11 object-cover border border-white/15 shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <h3 className="font-display text-[16px] font-bold text-white leading-tight">
                    Finish or pause session?
                  </h3>
                  <p className="text-[12px] text-white/65 mt-0.5 truncate tabular-nums">
                    {partnerDisplayName} · {formattedDuration} elapsed
                    {formattedRemaining ? ` · ${formattedRemaining}` : ""}
                  </p>
                </div>
              </div>

              <div className="space-y-2.5">
                {/* 1. End & Complete Session */}
                <button
                  id="live-confirm-complete-session-btn"
                  type="button"
                  onClick={() => void handleEndCall("Session completed by user", "complete")}
                  className="w-full p-3.5 rounded-2xl bg-[#1B4370] hover:bg-[#133154] border border-[#A88348]/40 text-white text-left flex items-center gap-3 transition active:scale-[0.98] cursor-pointer shadow-lg shadow-black/30"
                >
                  <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-5 h-5 text-[#E8D5B5]" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-bold">
                      End & Complete Session
                    </span>
                    <span className="block text-[11px] text-white/80 mt-0.5">
                      Finalize swap, rate {partnerDisplayName} & unlock certificate
                    </span>
                  </div>
                </button>

                {/* 2. Leave & Rejoin Later (Wait) */}
                <button
                  id="live-confirm-pause-session-btn"
                  type="button"
                  onClick={() => void handleEndCall("User paused session to rejoin later", "pause")}
                  className="w-full p-3.5 rounded-2xl bg-white/8 hover:bg-white/12 border border-white/15 text-white text-left flex items-center gap-3 transition active:scale-[0.98] cursor-pointer"
                >
                  <div className="w-9 h-9 rounded-xl bg-white/10 flex items-center justify-center shrink-0">
                    <PauseCircle className="w-5 h-5 text-[#E8D5B5]" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-semibold">
                      Leave & Rejoin Later
                    </span>
                    <span className="block text-[11px] text-white/65 mt-0.5 tabular-nums">
                      {remainingSessionSeconds && remainingSessionSeconds > 0
                        ? `Keep session open (${formattedRemaining}) so you can rejoin anytime`
                        : "Leave call temporarily without marking completed"}
                    </span>
                  </div>
                </button>

                {/* 3. Cancel / Stay in Call */}
                <button
                  type="button"
                  onClick={() => setShowEndConfirmSheet(false)}
                  className="w-full h-11 rounded-xl bg-transparent hover:bg-white/8 border border-white/10 text-white/80 text-[13px] font-semibold transition cursor-pointer"
                >
                  Return to Call
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Partner Left Room Recovery Sheet (Wait vs Leave & Rejoin vs End & Rate) */}
      <AnimatePresence>
        {partnerLeftPrompt && (
          <div className="no-controls-toggle fixed inset-0 z-[100000] bg-black/80 backdrop-blur-md flex items-end sm:items-center justify-center sm:p-4">
            <motion.div
              initial={{ opacity: 0, y: 24, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 20, scale: 0.97 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl bg-[#1B4370] border-t sm:border border-white/15 p-5 sm:p-6 shadow-2xl text-white space-y-4"
              style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom, 24px))" }}
            >
              <div className="flex items-center gap-3">
                <UserAvatar
                  userId={partnerUid}
                  src={partnerDisplayPhoto}
                  name={partnerDisplayName}
                  alt={partnerDisplayName}
                  roundedClassName="rounded-2xl"
                  className="w-11 h-11 object-cover border border-white/15 shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <h3 className="font-display text-[16px] font-bold text-white leading-tight">
                    {partnerDisplayName} left the call
                  </h3>
                  <p className="text-[12px] text-white/65 mt-0.5 tabular-nums">
                    Connected {formattedDuration}
                    {formattedRemaining ? ` · ${formattedRemaining}` : ""}
                  </p>
                </div>
              </div>

              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={handleStayAndWaitForPartner}
                  className="w-full h-11 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white font-semibold text-[13px] flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer"
                >
                  <Clock className="w-4 h-4 text-[#E8D5B5]" />
                  <span>Wait in Room for Partner</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleEndCall("User paused after partner left", "pause")}
                  className="w-full h-11 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white/90 font-semibold text-[13px] flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer"
                >
                  <PauseCircle className="w-4 h-4 text-white/75" />
                  <span>Leave & Rejoin Later</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleEndCall("Session completed after call", "complete")}
                  className="w-full h-12 rounded-xl bg-[#A88348] hover:bg-[#8C6D3A] text-white font-bold text-[13.5px] flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer shadow-lg shadow-black/25"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>End & Rate Session</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>

  {/* ========================================================================= */}
  {/* DRAGGABLE FLOATING MINI-CALL WINDOW (IMO STYLE: ONLY USER B VIDEO)         */}
  {/* ========================================================================= */}
  <AnimatePresence>
    {isMinimized && (
      <motion.div
        id="live-swap-mini-pip"
        drag
        dragElastic={0.1}
        dragMomentum={false}
            dragConstraints={{
              left: -(typeof window !== "undefined" ? window.innerWidth - 140 : 260),
              right: 0,
              top: -(typeof window !== "undefined" ? 50 : 20),
              bottom: typeof window !== "undefined" ? window.innerHeight - 220 : 500,
            }}
        initial={{ scale: 0.82, opacity: 0, y: -20 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.82, opacity: 0 }}
        transition={{ type: "spring", stiffness: 380, damping: 26 }}
        onDragStart={() => {
          isDraggingRef.current = true;
        }}
        onDragEnd={() => {
          setTimeout(() => {
            isDraggingRef.current = false;
          }, 120);
        }}
        onTap={() => {
          if (isDraggingRef.current) return;
          triggerHapticFeedback("light");
          setIsMinimized(false);
        }}
        className="fixed top-16 right-4 z-[99999] w-28 h-40 xs:w-32 xs:h-48 rounded-2xl overflow-hidden shadow-2xl bg-black cursor-grab active:cursor-grabbing select-none group touch-none ring-1 ring-white/20 border border-black/40"
        style={{
          boxShadow: "0 16px 40px -8px rgba(0,0,0,0.85), 0 0 15px rgba(0,0,0,0.5)",
        }}
        title="Tap to expand call"
      >
        {/* User B's Live Remote Video Stream (Pure full-bleed edge-to-edge, identical to IMO) */}
        <div className="w-full h-full relative bg-black overflow-hidden">
          <video
            ref={attachMiniRemoteVideo}
            poster={BLACK_POSTER}
            autoPlay
            playsInline
            muted={true}
            // @ts-ignore
            webkit-playsinline="true"
            x5-playsinline="true"
            controls={false}
            disablePictureInPicture
            className={`w-full h-full object-cover transition-opacity duration-200 ${
              isRemoteVideoActive && isRemoteVideoPlaying ? "opacity-100 block" : "opacity-0 hidden"
            }`}
          />

          {/* Voice Call / Camera-Off Fallback UI (User B Avatar & Minimal Name/Time) */}
          {(!isRemoteVideoActive || !isRemoteVideoPlaying) && (
            <div className="absolute inset-0 w-full h-full flex flex-col items-center justify-center p-2.5 text-center bg-zinc-950">
              <div className="w-12 h-12 rounded-full overflow-hidden ring-1 ring-white/20 bg-zinc-800 shadow-md mb-1.5">
                <UserAvatar
                  userId={partnerUid}
                  src={partnerDisplayPhoto}
                  name={partnerDisplayName}
                  alt={partnerDisplayName}
                  className="w-full h-full object-cover"
                />
              </div>
              <span className="text-[11px] font-medium text-white truncate max-w-[95px]">
                {partnerDisplayName}
              </span>
              <span className="text-[10px] font-mono text-emerald-400 mt-0.5">
                {isLiveActive ? formattedDuration : statusMessage}
              </span>
            </div>
          )}
        </div>

        {/* Subtle expand indicator icon on hover (Desktop) */}
        <div className="absolute top-1.5 right-1.5 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
          <div className="w-5 h-5 rounded-full bg-black/60 text-white/90 flex items-center justify-center backdrop-blur-sm border border-white/10 shadow">
            <Maximize2 className="w-2.5 h-2.5" />
          </div>
        </div>
      </motion.div>
    )}
  </AnimatePresence>

  {permissionDialog?.open && (
    <div
      id="live-swap-permission-dialog"
      className="no-controls-toggle fixed inset-0 z-[100001] bg-[#1B4370]/80 backdrop-blur-md flex items-center justify-center p-4"
    >
      <div className="w-full max-w-sm rounded-3xl bg-[#1B4370] border border-white/15 p-6 shadow-2xl text-[#FFFFFF] space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-2xl bg-[#133154] border border-white/12 flex items-center justify-center shrink-0">
            {permissionDialog.granted ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-400" />
            ) : (
              <AlertCircle className="w-5 h-5 text-[#E8D5B5]" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-[17px] font-bold text-[#FFFFFF] leading-snug">
              {permissionDialog.granted
                ? "Permission granted, you can call now"
                : "Microphone/camera permission needed"}
            </h3>
            <p className="text-[13px] text-white/75 mt-1.5 leading-relaxed">
              {permissionDialog.granted
                ? "Your microphone and camera access are ready. Close this dialog to start your call."
                : permissionDialog.needVideo
                ? "SwapSkill needs access to your microphone and camera to join Live Swap calls."
                : "SwapSkill needs access to your microphone to join Live Swap calls."}
            </p>
          </div>
        </div>

        {!permissionDialog.granted && !Capacitor.isNativePlatform() && (
          <p className="text-[12px] text-[#E8D5B5] bg-[#133154] border border-white/12 rounded-2xl px-3.5 py-2.5 leading-relaxed">
            Open your browser&apos;s site permissions (click the lock or camera icon in the address bar) and allow microphone
            {permissionDialog.needVideo ? " and camera" : ""} access.
          </p>
        )}

        <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
          {permissionDialog.granted ? (
            <button
              type="button"
              onClick={() => {
                setPermissionDialog(null);
                onCloseRef.current();
              }}
              className="w-full h-11 rounded-xl bg-[#A88348] hover:bg-[#8C6D3A] text-white font-bold text-[13.5px] transition cursor-pointer"
            >
              Done
            </button>
          ) : (
            <>
              {Capacitor.isNativePlatform() && (
                <button
                  type="button"
                  onClick={() => {
                    void mobileForegroundService.openAppSettings();
                  }}
                  className="flex-1 h-11 rounded-xl bg-[#A88348] hover:bg-[#8C6D3A] text-white font-bold text-[13.5px] transition cursor-pointer"
                >
                  Open Settings
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setPermissionDialog(null);
                  onCloseRef.current();
                }}
                className="flex-1 h-11 rounded-xl bg-white/10 hover:bg-white/16 border border-white/12 text-[#FFFFFF] font-semibold text-[13.5px] transition cursor-pointer"
              >
                Not now
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )}

  {isCallDebugEnabled() && callDebugText && (
    <CallDebugOverlay id="live-call-webrtc-debug-overlay" text={callDebugText} />
  )}
</>
);

  return createPortal(modalContent, document.body);
}
