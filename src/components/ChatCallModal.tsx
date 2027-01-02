import React, { useState, useEffect, useRef, useCallback } from "react";
import { Capacitor } from "@capacitor/core";
import { createPortal } from "react-dom";
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  PhoneOff,
  RefreshCw,
  Volume2,
  VolumeX,
  ChevronDown,
  Maximize2,
  Minimize2,
  AlertCircle,
  CheckCircle2,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { useBackHandler } from "../utils/navigationManager";
import { doc, getDoc, updateDoc, serverTimestamp, Unsubscribe } from "firebase/firestore";
import { db, auth } from "../firebase";
import { getOrCreateConversation, getOtherParticipantId } from "../utils/conversationUtils";
import { UserAvatar } from "./UserAvatar";
import { resolveUserAvatarUrl } from "../utils/avatar";
import {
  WebRTCService,
  RemoteVideoHealthTracker,
  inspectVideoElementHealth,
  resolveAnswererMediaWithFallback,
  confirmTransportAndMediaConnected,
} from "../services/webrtcService";
import {
  callSignalingService,
  logCallToConversation,
  generateUniqueCallId,
  generateUniqueSessionId,
  isBusyCallOutcome,
  isFirestoreQuotaExceededError,
} from "../services/callSignalingService";
import { mobileAudioRoutingService } from "../services/mobile/audio";
import { mobilePermissionService } from "../services/mobile/permissions";
import { mobileLifecycleService } from "../services/mobile/lifecycle";
import { mobileForegroundService } from "../services/mobile/foregroundService";
import { mobileCallKitService } from "../services/mobile/callKitService";
import { activeCallSessionService } from "../services/activeCallSessionService";
import { mobileNetworkService, attachCallNetworkMonitor } from "../services/mobile/network";
import {
  startOutgoingRingtone,
  stopOutgoingRingtone,
  stopIncomingCallRingtone,
  stopAllCallSounds,
  playCallEnded,
  playBusyTone,
  triggerHapticFeedback,
} from "../utils/sound";
import { safeLocalStorage } from "../utils/safeStorage";
import { isCallDebugEnabled } from "../config/featureFlags";
import { CallDebugOverlay, buildCallDebugSnapshotText } from "./CallDebugOverlay";
import { logWarn } from "../utils/logger";
import { consumePreconnectSessionAsync } from "../services/callPreconnectService";
import { notifyPreviewCameraReleased } from "../services/mobile/permissions";

// 1x1 solid dark SVG poster to eradicate Android WebView default play glyph placeholders
const BLACK_POSTER = "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1' height='1'%3E%3Crect width='1' height='1' fill='%230c0d12'/%3E%3C/svg%3E";

export interface ChatCallModalProps {
  isOpen: boolean;
  onClose: () => void;
  partnerName: string;
  partnerPhoto?: string;
  partnerUid: string;
  currentUserId: string;
  currentUserName: string;
  currentUserPhoto?: string;
  incomingCallId?: string;
  sessionId?: string;
  isCaller?: boolean;
  callType?: "video" | "audio";
  conversationId?: string;
  skillName?: string;
  sessionDuration?: number;
  previewStream?: MediaStream | null;
  onSessionCompleted?: (sessionId?: string) => void;
}

export default function ChatCallModal({
  isOpen,
  onClose,
  partnerName,
  partnerPhoto,
  partnerUid,
  currentUserId,
  currentUserName,
  currentUserPhoto,
  incomingCallId,
  sessionId: sessionIdProp,
  isCaller = false,
  callType = "video",
  conversationId,
  skillName,
  sessionDuration,
  previewStream,
  onSessionCompleted,
}: ChatCallModalProps) {
  // Call Lifecycle Stage: "calling" | "ringing" | "connecting" | "connected" | "ended" | "failed"
  const [callStage, setCallStage] = useState<"calling" | "ringing" | "connecting" | "connected" | "ended" | "failed">(
    isCaller ? "calling" : "connecting"
  );
  const [statusText, setStatusText] = useState<string>(isCaller ? "Calling..." : "");
  const [isPeerAccepted, setIsPeerAccepted] = useState<boolean>(!isCaller);
  const [durationSeconds, setDurationSeconds] = useState<number>(0);
  const [retryAttempt, setRetryAttempt] = useState<number>(0);
  const [callDebugText, setCallDebugText] = useState<string>("");
  const [permissionDialog, setPermissionDialog] = useState<{
    open: boolean;
    granted: boolean;
    needVideo: boolean;
  } | null>(null);

  // Synchronized state refs to prevent re-triggering main effect on state transitions
  const callStageRef = useRef(callStage);
  callStageRef.current = callStage;
  const durationSecondsRef = useRef(durationSeconds);
  durationSecondsRef.current = durationSeconds;

  // Media Controls State
  const [isAudioMuted, setIsAudioMuted] = useState<boolean>(false);
  const [isVideoMuted, setIsVideoMuted] = useState<boolean>(callType === "audio");
  const [isSpeakerOn, setIsSpeakerOn] = useState<boolean>(callType === "video");
  const isSpeakerOnRef = useRef<boolean>(callType === "video");
  isSpeakerOnRef.current = isSpeakerOn;
  const [isFlippingCamera, setIsFlippingCamera] = useState<boolean>(false);
  const [hasRemoteVideo, setHasRemoteVideo] = useState<boolean>(false);
  const [cameraFacingMode, setCameraFacingMode] = useState<"user" | "environment">("user");
  const [isRemoteVideoPlaying, setIsRemoteVideoPlaying] = useState<boolean>(false);
  const [isLocalVideoPlaying, setIsLocalVideoPlaying] = useState<boolean>(false);

  // Screen Share & Stage Zoom State
  // In-app Minimize State (IMO-style Draggable Floating Mini-Window)
  const [isMinimized, setIsMinimized] = useState<boolean>(false);

  // IMO-Style Touch-to-Toggle Call Interface Controls (Mute, Camera, Flip, Speaker, End)
  const [areControlsVisible, setAreControlsVisible] = useState<boolean>(true);
  const controlsTimeoutRef = useRef<NodeJS.Timeout | null>(null);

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
    // Don't toggle controls if user clicked on any interactive button, local camera PiP, or control elements
    if (
      target.closest("button") ||
      target.closest("#chat-call-local-pip") ||
      target.closest("#chat-call-corner-pip") ||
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

  // Intercept back button when in full-screen call to minimize into floating PiP instead of closing
  useBackHandler(isOpen && !isMinimized, () => {
    triggerHapticFeedback("light");
    setIsMinimized(true);
    return true; // consumed
  });

  // Dynamic Profile & Name Display State (hydrated live from Firestore to ensure SwapSkill custom photo is used)
  const [partnerDisplayName, setPartnerDisplayName] = useState<string>(partnerName || "Partner");
  const [partnerDisplayPhoto, setPartnerDisplayPhoto] = useState<string>(partnerPhoto || "");
  const [currentDisplayName, setCurrentDisplayName] = useState<string>(currentUserName || "You");
  const [currentDisplayPhoto, setCurrentDisplayPhoto] = useState<string>(currentUserPhoto || "");

  const setupStartedCallIdRef = useRef<string | null>(null);
  const partnerUidRef = useRef(partnerUid);
  partnerUidRef.current = partnerUid;
  const currentUserIdRef = useRef(currentUserId);
  currentUserIdRef.current = currentUserId;
  const skillNameRef = useRef(skillName);
  skillNameRef.current = skillName;
  const onSessionCompletedRef = useRef(onSessionCompleted);
  onSessionCompletedRef.current = onSessionCompleted;

  // Sync prop changes into display state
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
      await Promise.all([
        partnerUid
          ? getDoc(doc(db, "users", partnerUid))
              .then((pSnap) => {
                if (active && pSnap.exists()) {
                  const data = pSnap.data();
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
          ? getDoc(doc(db, "users", currentUserId))
              .then((uSnap) => {
                if (active && uSnap.exists()) {
                  const data = uSnap.data();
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

  // Track muted states in refs for mobile screen-off event handlers
  const isAudioMutedRef = useRef<boolean>(false);
  isAudioMutedRef.current = isAudioMuted;
  const isVideoMutedRef = useRef<boolean>(callType === "audio");
  isVideoMutedRef.current = isVideoMuted;

  // References
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const miniRemoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);

  const [isStreamSwapped, setIsStreamSwapped] = useState<boolean>(false);
  const isStreamSwappedRef = useRef<boolean>(isStreamSwapped);
  isStreamSwappedRef.current = isStreamSwapped;
  const modalContainerRef = useRef<HTMLDivElement | null>(null);
  const cornerPipRef = useRef<HTMLDivElement | null>(null);

  const webrtcRef = useRef<WebRTCService | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);

  partnerUidRef.current = partnerUid;
  const isDraggingRef = useRef<boolean>(false);
  const partnerNameRef = useRef(partnerName);
  partnerNameRef.current = partnerName;
  const partnerPhotoRef = useRef(partnerPhoto);
  partnerPhotoRef.current = partnerPhoto;
  currentUserIdRef.current = currentUserId;
  const currentUserNameRef = useRef(currentUserName);
  currentUserNameRef.current = currentUserName;
  const currentUserPhotoRef = useRef(currentUserPhoto);
  currentUserPhotoRef.current = currentUserPhoto;

  const activeCallIdRef = useRef<string>(incomingCallId || "");
  const sessionIdRef = useRef<string>(sessionIdProp || "");
  const unsubCallRef = useRef<Unsubscribe | null>(null);
  const unsubCandidatesRef = useRef<Unsubscribe | null>(null);
  const durationTimerRef = useRef<NodeJS.Timeout | null>(null);
  const connectionTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const iceRecoveryTimerRef = useRef<NodeJS.Timeout | null>(null);
  const watchdog8sTimerRef = useRef<NodeJS.Timeout | null>(null);
  const watchdog16sTimerRef = useRef<NodeJS.Timeout | null>(null);
  const watchdog25sTimerRef = useRef<NodeJS.Timeout | null>(null);
  const watchdogArmedCallIdRef = useRef<string | null>(null);
  const rtpConfirmTimerRef = useRef<NodeJS.Timeout | null>(null);
  const ringingTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const delayedConnectingTimerRef = useRef<NodeJS.Timeout | null>(null);
  const connectedAtMsRef = useRef<number | null>(null);
  const hasEndedRef = useRef<boolean>(false);
  const hasExplicitlyEndedRef = useRef<boolean>(false);
  const isCallAcceptedByPeerRef = useRef<boolean>(!isCaller);
  const hasLoggedFirstAudioRef = useRef<boolean>(false);
  const hasLoggedPcConnectedRef = useRef<boolean>(false);
  const byeGraceUntilRef = useRef<number>(0);
  const handedOffPreviewStreamRef = useRef<MediaStream | null>(previewStream || null);
  if (previewStream && previewStream !== handedOffPreviewStreamRef.current) {
    handedOffPreviewStreamRef.current = previewStream;
  }
  const triggerIceRecoveryRef = useRef<((reason: string, force?: boolean) => void) | null>(null);

  const clearDelayedConnectingTimer = useCallback(() => {
    if (delayedConnectingTimerRef.current) {
      clearTimeout(delayedConnectingTimerRef.current);
      delayedConnectingTimerRef.current = null;
    }
  }, []);

  const scheduleDelayedConnectingStatus = useCallback(() => {
    if (hasEndedRef.current || hasExplicitlyEndedRef.current) return;
    if (callStageRef.current === "connected" || hasMarkedConnectedRef.current) return;
    if (delayedConnectingTimerRef.current) return;
    delayedConnectingTimerRef.current = setTimeout(() => {
      delayedConnectingTimerRef.current = null;
      if (
        !hasEndedRef.current &&
        !hasExplicitlyEndedRef.current &&
        callStageRef.current !== "connected" &&
        callStageRef.current !== "failed" &&
        !hasMarkedConnectedRef.current
      ) {
        setStatusText("Connecting...");
      }
    }, 3100);
  }, []);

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

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Format Duration string: 00:01, 00:02, etc.
  const formattedDuration = React.useMemo(() => {
    const mins = Math.floor(durationSeconds / 60);
    const secs = durationSeconds % 60;
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }, [durationSeconds]);

  // Synchronized Duration Timer
  const startDurationTimer = useCallback((connectedAtMs?: number) => {
    if (durationTimerRef.current) return;
    const startTime = connectedAtMs || Date.now();
    connectedAtMsRef.current = startTime;

    const initialElapsed = Math.max(0, Math.floor((Date.now() - startTime) / 1000));
    setDurationSeconds(initialElapsed);

    durationTimerRef.current = setInterval(() => {
      const elapsed = Math.max(0, Math.floor((Date.now() - startTime) / 1000));
      setDurationSeconds(elapsed);
    }, 1000);
  }, []);

  const hasMarkedConnectedRef = useRef<boolean>(false);

  // Fast, unified call connection handler: clears timeouts, starts timer, updates active session,
  // and writes status to Firestore at most ONCE to strictly conserve quota.
  const markCallConnected = useCallback((connectedAtTime?: number) => {
    if (activeCallIdRef.current) {
      stopAllCallSounds(activeCallIdRef.current);
    }
    clearWatchdogTimers();
    clearDelayedConnectingTimer();
    if (connectionTimeoutRef.current) {
      clearTimeout(connectionTimeoutRef.current);
      connectionTimeoutRef.current = null;
    }
    if (iceRecoveryTimerRef.current) {
      clearTimeout(iceRecoveryTimerRef.current);
      iceRecoveryTimerRef.current = null;
    }
    if (rtpConfirmTimerRef.current) {
      clearTimeout(rtpConfirmTimerRef.current);
      rtpConfirmTimerRef.current = null;
    }
    if (ringingTimeoutRef.current) {
      clearTimeout(ringingTimeoutRef.current);
      ringingTimeoutRef.current = null;
    }
    if (callStageRef.current !== "connected") {
      setCallStage("connected");
      setStatusText("");
      activeCallSessionService.setCallStage("connected");
    } else {
      setStatusText("");
    }
    const startTime = connectedAtTime || connectedAtMsRef.current || Date.now();
    startDurationTimer(startTime);

    const callId = activeCallIdRef.current;
    if (!hasMarkedConnectedRef.current && callId && !callSignalingService.isCallTerminated(callId)) {
      hasMarkedConnectedRef.current = true;
      callSignalingService.setActiveCallConnected(callId);
      callSignalingService.markCallConnected(callId).catch((err) => {
        logWarn("call.signaling.markConnected", err);
      });
      mobileForegroundService.startCallForegroundService({
        partnerName: partnerNameRef.current || partnerName,
        callType,
        sessionId: sessionIdRef.current,
        callId,
      }).catch((err) => {
        logWarn("call.foregroundService.start", err);
      });
      mobileCallKitService.reportCallConnected(callId).catch((err) => {
        logWarn("call.callKit.connected", err);
      });
      const effUid = currentUserIdRef.current || currentUserId;
      const effPartnerUid = partnerUidRef.current || partnerUid;
      void (async () => {
        try {
          let targetConvId = conversationId;
          if (!targetConvId && effUid && effPartnerUid) {
            const resolved = await getOrCreateConversation(effUid, effPartnerUid, undefined, undefined, { createIfMissing: true });
            targetConvId = resolved.chatId;
          }
          if (targetConvId) {
            await logCallToConversation({
              conversationId: targetConvId,
              callId,
              callType,
              status: "accepted",
              durationSeconds: 0,
              callerId: isCaller ? effUid : effPartnerUid,
              callerName: isCaller ? (currentUserNameRef.current || currentUserName) : (partnerNameRef.current || partnerName),
              receiverId: isCaller ? effPartnerUid : effUid,
              receiverName: isCaller ? (partnerNameRef.current || partnerName) : (currentUserNameRef.current || currentUserName),
              currentUserId: effUid,
            });
          }
        } catch (err) {
          logWarn("call.history.accepted", err);
        }
      })();
    }
  }, [startDurationTimer, clearWatchdogTimers, clearDelayedConnectingTimer, currentUserId, partnerUid, conversationId, callType, isCaller, currentUserName, partnerName]);

  const confirmPeerConnected = useCallback(async (connectedAtTime?: number, retryCount = 0): Promise<boolean> => {
    const webrtc = webrtcRef.current;
    if (!webrtc || hasEndedRef.current) return false;
    if (isCaller && !isCallAcceptedByPeerRef.current) return false;
    const verification = await confirmTransportAndMediaConnected(webrtc, "ChatCall");
    if (!verification.connected) {
      if (verification.awaitingFirstRtpPacket && retryCount < 180 && !hasEndedRef.current) {
        if (rtpConfirmTimerRef.current) clearTimeout(rtpConfirmTimerRef.current);
        rtpConfirmTimerRef.current = setTimeout(() => {
          rtpConfirmTimerRef.current = null;
          if (!hasEndedRef.current && callStageRef.current !== "connected") {
            void confirmPeerConnected(connectedAtTime, retryCount + 1);
          }
        }, 100);
      } else if (
        verification.awaitingFirstRtpPacket &&
        !hasEndedRef.current &&
        callStageRef.current !== "connected"
      ) {
        setCallStage("failed");
        setStatusText("No audio/video received, tap to retry");
      }
      return false;
    }
    if (rtpConfirmTimerRef.current) {
      clearTimeout(rtpConfirmTimerRef.current);
      rtpConfirmTimerRef.current = null;
    }
    if (!hasLoggedPcConnectedRef.current) {
      hasLoggedPcConnectedRef.current = true;
      console.log(`[TIMING] PC_CONNECTED: callId=${activeCallIdRef.current || "unknown"} t=${Date.now()}`);
    }
    markCallConnected(connectedAtTime);
    return true;
  }, [markCallConnected, isCaller]);

  // Complete cleanup helper
  const performCleanup = useCallback((reason: string, isExplicit = false) => {
    // If component is unmounting but user did not explicitly click End Call, detach into background
    if (!isExplicit && !hasExplicitlyEndedRef.current && activeCallSessionService.hasActiveCall()) {
      activeCallSessionService.markModalDetached();
      console.log(`[ChatCall] Modal unmounted while call is active. Preserving media & WebRTC in background.`);
      return;
    }

    if (!isExplicit && !hasExplicitlyEndedRef.current) {
      // Re-render or component lifecycle transition without explicit call termination: preserve WebRTC connection!
      return;
    }

    if (hasEndedRef.current) return;
    if (isExplicit) {
      hasEndedRef.current = true;
    }
    console.log(`[ChatCall] performCleanup invoked: reason="${reason}"`);

    if (activeCallIdRef.current) {
      stopAllCallSounds(activeCallIdRef.current);
    }
    mobileLifecycleService.releaseCallWakeLock();
    mobileAudioRoutingService.resetAudioRouting(remoteAudioRef.current);
    mobilePermissionService.releaseActiveStream();

    // Clear timers
    clearWatchdogTimers();
    clearDelayedConnectingTimer();
    if (durationTimerRef.current) {
      clearInterval(durationTimerRef.current);
      durationTimerRef.current = null;
    }
    if (connectionTimeoutRef.current) {
      clearTimeout(connectionTimeoutRef.current);
      connectionTimeoutRef.current = null;
    }
    if (iceRecoveryTimerRef.current) {
      clearTimeout(iceRecoveryTimerRef.current);
      iceRecoveryTimerRef.current = null;
    }
    if (rtpConfirmTimerRef.current) {
      clearTimeout(rtpConfirmTimerRef.current);
      rtpConfirmTimerRef.current = null;
    }
    if (ringingTimeoutRef.current) {
      clearTimeout(ringingTimeoutRef.current);
      ringingTimeoutRef.current = null;
    }
    if (controlsTimeoutRef.current) {
      clearTimeout(controlsTimeoutRef.current);
      controlsTimeoutRef.current = null;
    }

    // Detach Firestore signaling listeners
    if (unsubCallRef.current) {
      try {
        unsubCallRef.current();
      } catch (_) {
        // INTENTIONAL: Listener teardown during call cleanup.
      }
      unsubCallRef.current = null;
    }
    if (unsubCandidatesRef.current) {
      try {
        unsubCandidatesRef.current();
      } catch (_) {
        // INTENTIONAL: Candidate listener teardown during call cleanup.
      }
      unsubCandidatesRef.current = null;
    }

    // Stop and close WebRTC (defer close if within the 200ms ctl bye wire grace window)
    triggerIceRecoveryRef.current = null;
    if (webrtcRef.current) {
      const rtcToClose = webrtcRef.current;
      webrtcRef.current = null;
      const remainingGraceMs = byeGraceUntilRef.current - Date.now();
      const closeRtc = () => {
        try {
          rtcToClose.close();
        } catch (_) {
          // INTENTIONAL: WebRTC teardown during call cleanup.
        }
      };
      if (remainingGraceMs > 0) {
        setTimeout(closeRtc, remainingGraceMs);
      } else {
        closeRtc();
      }
    }

    // Stop local tracks and any unattached handed-off preview tracks
    if (localStreamRef.current) {
      try {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
      } catch (_) {
        // INTENTIONAL: Local track teardown during call cleanup.
      }
      localStreamRef.current = null;
    }
    if (handedOffPreviewStreamRef.current) {
      try {
        handedOffPreviewStreamRef.current.getTracks().forEach((t) => t.stop());
      } catch (_) {
        // INTENTIONAL: Preview track teardown during call cleanup.
      }
      handedOffPreviewStreamRef.current = null;
    }

    // Clear media element bindings
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    if (miniRemoteVideoRef.current) miniRemoteVideoRef.current.srcObject = null;
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;

    // Unregister from signaling service and reset per-call active state
    if (activeCallIdRef.current) {
      callSignalingService.unregisterActiveCall(sessionIdRef.current || undefined, activeCallIdRef.current);
      callSignalingService.resetCallState(activeCallIdRef.current);
      callSignalingService.ensureCallEndedInFirestore(activeCallIdRef.current, reason || "Call closed").catch((err) => {
        logWarn("call.signaling.ensureEnded", err);
      });
    }
    if (!callSignalingService.hasActiveCall()) {
      callSignalingService.setUserInCallPresence(currentUserIdRef.current || currentUserId, false).catch((err) => {
        logWarn("call.presence.update", err);
      });
    }
  }, [currentUserId, clearWatchdogTimers, clearDelayedConnectingTimer]);

  // Stable End Call Handler referencing refs to avoid tearing down effects
  const handleEndCall = useCallback(
    (
      reason = "User hung up",
      overrideStatus?:
        | "completed"
        | "ended"
        | "missed"
        | "unanswered"
        | "declined"
        | "failed"
    ) => {
      if (hasExplicitlyEndedRef.current) return;
      hasExplicitlyEndedRef.current = true;

      const callId = activeCallIdRef.current;
      // Phase 1: Send instant "bye" over ctl DataChannel FIRST before closing UI or PeerConnection
      const sentBye = Boolean(
        callId &&
        reason !== "Remote peer ended" &&
        reason !== "Caller ended the call" &&
        reason !== "Caller cancelled the call" &&
        reason !== "Call was cancelled" &&
        webrtcRef.current?.sendControlMessage({ type: "bye", callId })
      );
      if (sentBye) {
        byeGraceUntilRef.current = Date.now() + 200;
      }

      if (callId) {
        // Synchronously mark terminated before async steps so in-flight setup/initiation aborts immediately
        callSignalingService.markCallTerminated(callId, sessionIdRef.current || undefined);
      }
      const duration = durationSecondsRef.current;
      const wasConnected =
        callStageRef.current === "connected" ||
        hasMarkedConnectedRef.current ||
        duration > 0;
      const isBusyOrMerged = reason === "user_busy" || reason === "glare_merged";

      const resolvedStatus:
        | "completed"
        | "ended"
        | "missed"
        | "unanswered"
        | "declined"
        | "failed" =
        overrideStatus ||
        (wasConnected
          ? duration > 0
            ? "completed"
            : "ended"
          : isCaller
          ? "unanswered"
          : "declined");
      const finalStatus =
        resolvedStatus === "completed" && duration <= 0 ? "ended" : resolvedStatus;

      console.warn(`[ChatCall] Instant cut: callId=${callId}, wasConnected=${wasConnected}, duration=${duration}s, status=${finalStatus}, reason=${reason}`);

      // 1. Immediately silence ringtones/audio scoped to this callId, and play subtle end chime unless busy/merged
      if (callId) {
        stopAllCallSounds(callId);
      }
      if (!isBusyOrMerged) {
        playCallEnded(callId ? `call_ended_${callId}` : undefined);
      }

      // Immediately cancel Android foreground service notification and tear down active media scoped to callId
      if (callId) {
        try {
          mobileForegroundService.stopCallForegroundService(callId).catch((err) => {
            logWarn("call.foregroundService.stop", err);
          });
        } catch (err) {
          logWarn("call.foregroundService.stop", err);
        }
        try {
          activeCallSessionService.endActiveCallExplicitly(reason, callId).catch((err) => {
            logWarn("call.sessionService.end", err);
          });
        } catch (err) {
          logWarn("call.sessionService.end", err);
        }
      }
      callSignalingService.setUserInCallPresence(currentUserIdRef.current || currentUserId, false).catch((err) => {
        logWarn("call.presence.update", err);
      });

      // 2. DISMISS MODAL IMMEDIATELY (0ms delay) so both caller and receiver screens close cleanly
      setIsMinimized(false);
      onCloseRef.current();

      // 3. Kill local camera/mic media tracks and detach listeners instantly so device sensors stop with zero lag
      if (unsubCallRef.current) {
        try {
          unsubCallRef.current();
        } catch (_) {
          // INTENTIONAL: Listener teardown on call end.
        }
        unsubCallRef.current = null;
      }
      if (unsubCandidatesRef.current) {
        try {
          unsubCandidatesRef.current();
        } catch (_) {
          // INTENTIONAL: Candidate listener teardown on call end.
        }
        unsubCandidatesRef.current = null;
      }
      try {
        localStreamRef.current?.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch (_) {
            // INTENTIONAL: Local track stop on call end.
          }
        });
        localStreamRef.current = null;
      } catch (_) {
        // INTENTIONAL: Best-effort local stream teardown.
      }
      try {
        handedOffPreviewStreamRef.current?.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch (_) {
            // INTENTIONAL: Handed-off preview track stop on call end.
          }
        });
        handedOffPreviewStreamRef.current = null;
      } catch (_) {
        // INTENTIONAL: Best-effort handed-off preview teardown.
      }

      try {
        remoteStreamRef.current?.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch (_) {
            // INTENTIONAL: Remote track stop on call end.
          }
        });
        remoteStreamRef.current = null;
      } catch (_) {
        // INTENTIONAL: Best-effort remote stream teardown.
      }

      // 4. Shut down background signaling (non-blocking updateDoc + push) & close PeerConnection after 200ms bye grace
      void (async () => {
        if (callId && reason !== "glare_merged") {
          try {
            const targetPartnerUid = partnerUidRef.current || partnerUid;
            await callSignalingService.endCall(callId, reason, sessionIdRef.current, duration, targetPartnerUid);
          } catch (err) {
            console.warn("[ChatCall] Error writing call end status:", err);
          }
        }

        if (callId) {
          try {
            await mobileCallKitService.endCall(callId);
          } catch (err) {
            logWarn("call.callKit.end", err);
          }
        }
        try {
          await mobileLifecycleService.releaseCallWakeLock();
        } catch (err) {
          logWarn("call.wakeLock.release", err);
        }
        try {
          await mobileAudioRoutingService.resetAudioRouting(remoteAudioRef.current);
        } catch (err) {
          logWarn("call.audioRoute.reset", err);
        }
        try {
          mobilePermissionService.releaseActiveStream();
        } catch (_) {
          // INTENTIONAL: Best-effort active stream release on call end.
        }

        if (sentBye) {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        performCleanup(reason, true);

        // Log to conversation thread (skip false missed-call noise for busy or glare-merged calls)
        if (callId && !isBusyOrMerged) {
          try {
            const effUid = currentUserIdRef.current || currentUserId;
            const effPartnerUid = partnerUidRef.current || partnerUid;
            let targetConversationId = conversationId;
            if (!targetConversationId && effUid && effPartnerUid) {
              const resolved = await getOrCreateConversation(effUid, effPartnerUid, undefined, undefined, { createIfMissing: true });
              targetConversationId = resolved.chatId;
            }
            if (targetConversationId) {
              await logCallToConversation({
                conversationId: targetConversationId,
                callId,
                callType,
                status: finalStatus,
                durationSeconds: duration,
                callerId: isCaller ? effUid : effPartnerUid,
                callerName: isCaller ? (currentUserNameRef.current || currentUserName) : (partnerNameRef.current || partnerName),
                receiverId: isCaller ? effPartnerUid : effUid,
                receiverName: isCaller ? (partnerNameRef.current || partnerName) : (currentUserNameRef.current || currentUserName),
                currentUserId: effUid,
              });
            }
          } catch (err) {
            console.warn("[ChatCall] Error logging call:", err);
          }
        }
      })();
    },
    [
      isCaller,
      partnerUid,
      currentUserId,
      currentUserName,
      partnerName,
      conversationId,
      callType,
      performCleanup,
    ]
  );

  const handleEndCallRef = useRef(handleEndCall);
  handleEndCallRef.current = handleEndCall;

  const terminateCallForPermissionDenied = useCallback(
    (reason = "Permission denied") => {
      if (!hasExplicitlyEndedRef.current) {
        hasExplicitlyEndedRef.current = true;
        const callId = activeCallIdRef.current;
        if (callId) {
          callSignalingService.markCallTerminated(callId, sessionIdRef.current || undefined);
          stopAllCallSounds(callId);
          try {
            mobileForegroundService.stopCallForegroundService(callId).catch((err) => {
              logWarn("call.foregroundService.stop", err);
            });
          } catch (err) {
            logWarn("call.foregroundService.stop", err);
          }
          try {
            activeCallSessionService.endActiveCallExplicitly(reason, callId).catch((err) => {
              logWarn("call.sessionService.end", err);
            });
          } catch (err) {
            logWarn("call.sessionService.end", err);
          }
        }
        callSignalingService.setUserInCallPresence(currentUserIdRef.current || currentUserId, false).catch((err) => {
          logWarn("call.presence.update", err);
        });
        setIsMinimized(false);
        if (unsubCallRef.current) {
          try {
            unsubCallRef.current();
          } catch (_) {
            // INTENTIONAL: Listener teardown on permission abort.
          }
          unsubCallRef.current = null;
        }
        if (unsubCandidatesRef.current) {
          try {
            unsubCandidatesRef.current();
          } catch (_) {
            // INTENTIONAL: Candidate listener teardown on permission abort.
          }
          unsubCandidatesRef.current = null;
        }
        try {
          localStreamRef.current?.getTracks().forEach((t) => {
            try {
              t.stop();
            } catch (_) {
              // INTENTIONAL: Local track stop on permission abort.
            }
          });
          localStreamRef.current = null;
        } catch (_) {
          // INTENTIONAL: Best-effort local stream teardown.
        }
        try {
          remoteStreamRef.current?.getTracks().forEach((t) => {
            try {
              t.stop();
            } catch (_) {
              // INTENTIONAL: Remote track stop on permission abort.
            }
          });
          remoteStreamRef.current = null;
        } catch (_) {
          // INTENTIONAL: Best-effort remote stream teardown.
        }

        void (async () => {
          if (callId) {
            try {
              const targetPartnerUid = partnerUidRef.current || partnerUid;
              await callSignalingService.endCall(callId, reason, sessionIdRef.current, 0, targetPartnerUid);
            } catch (err) {
              logWarn("call.signaling.end", err);
            }
            try {
              await mobileCallKitService.endCall(callId);
            } catch (err) {
              logWarn("call.callKit.end", err);
            }
          }
          try {
            await mobileLifecycleService.releaseCallWakeLock();
          } catch (err) {
            logWarn("call.wakeLock.release", err);
          }
          try {
            await mobileAudioRoutingService.resetAudioRouting(remoteAudioRef.current);
          } catch (err) {
            logWarn("call.audioRoute.reset", err);
          }
          try {
            mobilePermissionService.releaseActiveStream();
          } catch (_) {
            // INTENTIONAL: Best-effort active stream release.
          }
          performCleanup(reason, true);
        })();
      }

      setCallStage("failed");
      setStatusText("Microphone/camera permission needed");
      setPermissionDialog({
        open: true,
        granted: false,
        needVideo: callType === "video",
      });
    },
    [callType, currentUserId, partnerUid, performCleanup]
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

  // Ensure full cleanup runs only if modal is closed AND the call was explicitly ended
  useEffect(() => {
    if (!isOpen && hasExplicitlyEndedRef.current) {
      performCleanup("Modal closed after explicit call end", true);
    }
  }, [isOpen, performCleanup]);

  // Bind only active video tracks to muted <video> elements (prevents audio-first srcObject trap and decoder resets on mobile WebViews)
  const bindVideoElementStream = useCallback((el: HTMLVideoElement | null, stream: MediaStream | null) => {
    if (!el) return;
    if (!stream) {
      if (el.srcObject) el.srcObject = null;
      return;
    }
    const videoTracks = stream.getVideoTracks().filter((t) => t.readyState !== "ended");
    if (videoTracks.length === 0) {
      if (el.srcObject) el.srcObject = null;
      return;
    }

    const currentSrc = el.srcObject as MediaStream | null;
    const currentVideoTracks = currentSrc ? currentSrc.getVideoTracks() : [];
    const hasEndedBoundTrack = currentVideoTracks.some((t) => t.readyState === "ended");
    const currentTrackIds = currentVideoTracks.map((t) => t.id).join(",");
    const nextTrackIds = videoTracks.map((t) => t.id).join(",");

    if (!currentSrc || hasEndedBoundTrack || currentTrackIds !== nextTrackIds) {
      el.srcObject = new MediaStream(videoTracks);
    }
    el.play().catch(() => {
      // INTENTIONAL: WebView autoplay may defer until user interaction; media events re-trigger play.
    });
  }, []);

  // Handle remote media track reception
  const handleRemoteStream = useCallback((stream: MediaStream) => {
    console.log("[WEBRTC_REMOTE_TRACK]");
    console.log(`[ChatCall] Remote stream received: videoTracks=${stream.getVideoTracks().length}, audioTracks=${stream.getAudioTracks().length}`);
    remoteStreamRef.current = stream;

    const peerAcceptedNow = !isCaller || isCallAcceptedByPeerRef.current;
    const videoTracks = stream.getVideoTracks();
    const hasLiveVideo = videoTracks.length > 0 && videoTracks.some((t) => t.enabled && t.readyState !== "ended");
    if (peerAcceptedNow) {
      setHasRemoteVideo(hasLiveVideo);
    }

    const pcState = webrtcRef.current?.getConnectionState();
    if (pcState === "connected" && peerAcceptedNow) {
      void confirmPeerConnected();
    }

    if (hasLiveVideo && peerAcceptedNow) {
      const swapped = isStreamSwappedRef.current;
      const targetRemoteEl = swapped ? localVideoRef.current : remoteVideoRef.current;
      if (targetRemoteEl) {
        bindVideoElementStream(targetRemoteEl, stream);
        if (targetRemoteEl.videoWidth > 0) {
          setIsRemoteVideoPlaying(true);
        }
      }
      if (miniRemoteVideoRef.current) {
        bindVideoElementStream(miniRemoteVideoRef.current, stream);
      }
    }

    if (remoteAudioRef.current) {
      const audioTracks = stream.getAudioTracks().filter((t) => t.readyState !== "ended");
      const targetAudioStream = audioTracks.length > 0 ? new MediaStream(audioTracks) : stream;
      const currAudio = remoteAudioRef.current.srcObject as MediaStream | null;
      const currIds = currAudio ? currAudio.getAudioTracks().map((t) => t.id).join(",") : "";
      const nextIds = targetAudioStream.getAudioTracks().map((t) => t.id).join(",");
      remoteAudioRef.current.muted = !peerAcceptedNow;
      if (!currAudio || currIds !== nextIds || (peerAcceptedNow && remoteAudioRef.current.paused)) {
        remoteAudioRef.current.srcObject = targetAudioStream;
        remoteAudioRef.current.volume = peerAcceptedNow ? (isSpeakerOnRef.current ? 1.0 : 0.35) : 0;
        if (peerAcceptedNow) {
          remoteAudioRef.current.play().catch(() => {
            // INTENTIONAL: Audio play() rejection before user gesture is non-fatal.
          });
        }
      }
    }

    // Attach track unmute/mute listeners without duplicating handlers
    videoTracks.forEach((track) => {
      if ((track as any).__swapChatBound) return;
      (track as any).__swapChatBound = true;

      const handleUnmute = () => {
        console.log(`[ChatCall] Remote video track unmuted and active (id: ${track.id})`);
        if (isCaller && !isCallAcceptedByPeerRef.current) return;
        setHasRemoteVideo(true);
        void confirmPeerConnected();
        const latestStream = remoteStreamRef.current || stream;
        const swapped = isStreamSwappedRef.current;
        const targetRemoteEl = swapped ? localVideoRef.current : remoteVideoRef.current;
        if (targetRemoteEl) {
          bindVideoElementStream(targetRemoteEl, latestStream);
        }
        if (miniRemoteVideoRef.current) {
          bindVideoElementStream(miniRemoteVideoRef.current, latestStream);
        }
      };
      const handleMute = () => {
        console.log(`[ChatCall] Remote video track muted (id: ${track.id})`);
      };

      track.addEventListener("unmute", handleUnmute);
      track.addEventListener("mute", handleMute);
    });
  }, [confirmPeerConnected, bindVideoElementStream, isCaller]);

  // Synchronize remote video and audio whenever stream or callStage updates
  useEffect(() => {
    const peerAcceptedNow = !isCaller || isPeerAccepted;
    if (!peerAcceptedNow) return;
    const stream = remoteStreamRef.current || webrtcRef.current?.getRemoteStream() || activeCallSessionService.getActiveSession()?.remoteStream;
    if (stream) {
      const targetRemoteEl = isStreamSwapped ? localVideoRef.current : remoteVideoRef.current;
      if (targetRemoteEl) {
        bindVideoElementStream(targetRemoteEl, stream);
      }
      if (remoteAudioRef.current && (remoteAudioRef.current.srcObject !== stream || remoteAudioRef.current.paused)) {
        remoteAudioRef.current.muted = false;
        remoteAudioRef.current.volume = isSpeakerOnRef.current ? 1.0 : 0.35;
        if (!remoteAudioRef.current.srcObject) {
          remoteAudioRef.current.srcObject = stream;
        }
        remoteAudioRef.current.play().catch(() => {
          // INTENTIONAL: Audio play() rejection before user gesture is non-fatal.
        });
      }
      if (stream.getVideoTracks().some((t) => t.enabled && t.readyState !== "ended")) {
        setHasRemoteVideo(true);
        if (targetRemoteEl && targetRemoteEl.videoWidth > 0) {
          setIsRemoteVideoPlaying(true);
        }
      }
    }
  }, [callStage, hasRemoteVideo, isStreamSwapped, bindVideoElementStream, isCaller, isPeerAccepted]);

  // Callback ref for instantaneous, glitch-free binding to User B's remote video element when call is minimized
  const attachMiniRemoteVideo = useCallback((el: HTMLVideoElement | null) => {
    miniRemoteVideoRef.current = el;
    if (!el) return;
    // ALWAYS attach User B's remote stream when minimized (IMO style)
    const stream = remoteStreamRef.current || webrtcRef.current?.getRemoteStream() || activeCallSessionService.getActiveSession()?.remoteStream;
    bindVideoElementStream(el, stream || null);
  }, [bindVideoElementStream]);

  // Callback ref for the full-screen video element (User B by default, or self if swapped)
  const attachFullScreenVideo = useCallback((el: HTMLVideoElement | null) => {
    remoteVideoRef.current = el;
    if (!el) return;
    const remoteStream = remoteStreamRef.current || webrtcRef.current?.getRemoteStream() || activeCallSessionService.getActiveSession()?.remoteStream;
    const localStream = localStreamRef.current;
    const stream = isStreamSwapped ? localStream : remoteStream;
    bindVideoElementStream(el, stream || null);
  }, [isStreamSwapped, bindVideoElementStream]);

  // Callback ref for the draggable corner thumbnail video element (self by default, or User B if swapped)
  const attachPipThumbnailVideo = useCallback((el: HTMLVideoElement | null) => {
    localVideoRef.current = el;
    if (!el) return;
    const remoteStream = remoteStreamRef.current || webrtcRef.current?.getRemoteStream() || activeCallSessionService.getActiveSession()?.remoteStream;
    const localStream = localStreamRef.current;
    const stream = isStreamSwapped ? remoteStream : localStream;
    bindVideoElementStream(el, stream || null);
  }, [isStreamSwapped, bindVideoElementStream]);

  // Sync streams seamlessly across full-screen, corner thumbnail, and draggable mini PiP window
  useEffect(() => {
    const remoteStream = remoteStreamRef.current || webrtcRef.current?.getRemoteStream() || activeCallSessionService.getActiveSession()?.remoteStream;
    const localStream = localStreamRef.current;

    // 1. Minimized floating PiP: ALWAYS User B's Remote Stream (IMO style)
    if (isMinimized && miniRemoteVideoRef.current) {
      bindVideoElementStream(miniRemoteVideoRef.current, remoteStream || null);
      return;
    }

    if (isMinimized) return;

    // 2. Full-Screen video:
    const mainStream = isStreamSwapped ? localStream : remoteStream;
    if (remoteVideoRef.current) {
      bindVideoElementStream(remoteVideoRef.current, mainStream || null);
    }

    // 3. Corner Thumbnail video:
    const thumbStream = isStreamSwapped ? remoteStream : localStream;
    if (localVideoRef.current) {
      bindVideoElementStream(localVideoRef.current, thumbStream || null);
    }
  }, [isMinimized, isStreamSwapped, hasRemoteVideo, bindVideoElementStream]);

  // Main Call Setup Lifecycle - Executes ONCE per call session
  useEffect(() => {
    const resolvedCurrentUid =
      auth.currentUser?.uid ||
      (currentUserId && currentUserId !== "current_user" && currentUserId !== "user" ? currentUserId : "") ||
      (currentUserIdRef.current && currentUserIdRef.current !== "current_user" && currentUserIdRef.current !== "user" ? currentUserIdRef.current : "") ||
      (() => {
        try {
          const saved = safeLocalStorage.getItem("swap_cache_user_profile");
          if (saved) return JSON.parse(saved)?.uid || "";
        } catch (_) {
          // INTENTIONAL: Ignore unreadable cached profile JSON and fall back to user ID key.
        }
        return safeLocalStorage.getItem("current_user_id") || "";
      })() ||
      currentUserId ||
      "user";

    const effectiveCurrentUserId = resolvedCurrentUid;
    currentUserIdRef.current = effectiveCurrentUserId;

    if (!isOpen || !effectiveCurrentUserId) return;
    const resolvedPartnerUid =
      partnerUid ||
      partnerUidRef.current ||
      (conversationId
        ? getOtherParticipantId({ id: conversationId }, effectiveCurrentUserId) || ""
        : "") ||
      "";
    if (resolvedPartnerUid) {
      partnerUidRef.current = resolvedPartnerUid;
    }

    if (isCaller && !resolvedPartnerUid) {
      console.warn("[ChatCall] Cannot initiate call: missing partner UID for conversation:", conversationId);
      setStatusText("Unable to connect");
      const failTimer = setTimeout(() => {
        handleEndCallRef.current("Unable to connect", "failed");
      }, 900);
      return () => clearTimeout(failTimer);
    }

    const callId = incomingCallId || generateUniqueCallId(`chat_${conversationId || "call"}`);
    const sessionId = sessionIdProp || generateUniqueSessionId(`chat_${conversationId || "sess"}`);

    // Guard: Prevent re-running or tearing down the live WebRTC connection for the same callId
    if (setupStartedCallIdRef.current === callId) {
      return;
    }

    // Glare merge handoff: switching from our outgoing callId -> partner's winner callId cleanly
    const isGlareHandoff = Boolean(setupStartedCallIdRef.current && setupStartedCallIdRef.current !== callId);
    if (isGlareHandoff) {
      console.log(`[ChatCall] Glare handoff: ${setupStartedCallIdRef.current} -> ${callId} (isCaller=${isCaller})`);
      clearWatchdogTimers();
      if (connectionTimeoutRef.current) { clearTimeout(connectionTimeoutRef.current); connectionTimeoutRef.current = null; }
      if (iceRecoveryTimerRef.current) { clearTimeout(iceRecoveryTimerRef.current); iceRecoveryTimerRef.current = null; }
      if (rtpConfirmTimerRef.current) { clearTimeout(rtpConfirmTimerRef.current); rtpConfirmTimerRef.current = null; }
      if (ringingTimeoutRef.current) { clearTimeout(ringingTimeoutRef.current); ringingTimeoutRef.current = null; }
      if (unsubCallRef.current) {
        try {
          unsubCallRef.current();
        } catch (_) {
          // INTENTIONAL: Listener teardown on call retry.
        }
        unsubCallRef.current = null;
      }
      if (unsubCandidatesRef.current) {
        try {
          unsubCandidatesRef.current();
        } catch (_) {
          // INTENTIONAL: Candidate listener teardown on call retry.
        }
        unsubCandidatesRef.current = null;
      }
      if (webrtcRef.current) {
        try {
          webrtcRef.current.closePeerConnectionKeepingLocalStream();
        } catch (_) {
          // INTENTIONAL: PeerConnection reset on retry.
        }
        webrtcRef.current = null;
      }
      const prevOutgoingCallId = setupStartedCallIdRef.current;
      if (prevOutgoingCallId) {
        stopAllCallSounds(prevOutgoingCallId);
      }
      hasMarkedConnectedRef.current = false;
    }

    setupStartedCallIdRef.current = callId;
    hasEndedRef.current = false;
    hasExplicitlyEndedRef.current = false;

    let isCancelled = false;
    activeCallIdRef.current = callId;
    sessionIdRef.current = sessionId;

    console.log(`[CALL_ATTACH] callId=${callId} sessionId=${sessionId}`);
    console.log(`[ChatCall] Initiating call workflow: callId=${callId}, sessionId=${sessionId}, isCaller=${isCaller}, callType=${callType}`);
    callSignalingService.registerActiveCall(sessionId, callId, {
      partnerUid: resolvedPartnerUid,
      isCaller,
    });
    if (!isCaller) {
      callSignalingService.setUserInCallPresence(effectiveCurrentUserId, true, {
        sessionId,
        partnerUid: resolvedPartnerUid,
        callId,
        state: "active",
      }).catch((err) => {
        logWarn("call.presence.update", err);
      });
    }
    mobileLifecycleService.acquireCallWakeLock();

    // Early registration in activeCallSessionService to decouple from React lifecycle
    activeCallSessionService.registerSession({
      sessionId,
      callId,
      partnerName: partnerNameRef.current || partnerName,
      partnerPhoto: partnerPhotoRef.current || partnerPhoto,
      partnerUid: partnerUidRef.current || partnerUid,
      skillName: skillNameRef.current || skillName || (conversationId ? "Chat Call" : "Live Swap Call"),
      callType,
      isCaller,
      localStream: localStreamRef.current,
      webrtcService: null,
    });

    let iceRestartAttempts = 0;
    let lastIceRestartAtMs = 0;
    let lastHandledRestartRequestAt = 0;
    let isIceRestartInFlight = false;

    const triggerCallerIceRestart = async (reason: string, force = false, preferRelay = false) => {
      if (!isCaller || !webrtcRef.current || hasEndedRef.current) return;
      const pcState = webrtcRef.current.getConnectionState();
      const iceState = webrtcRef.current.getIceConnectionState();
      if (!force && pcState === "connected" && (iceState === "connected" || iceState === "completed")) return;
      if (!webrtcRef.current.isReadyForIceRestart()) {
        console.log(`[ChatCall] Deferring Caller ICE restart (${reason}): signalingState=${webrtcRef.current.getSignalingState()}`);
        return;
      }
      if (isIceRestartInFlight) return;
      const now = Date.now();
      const minCooldown = iceRestartAttempts === 0 ? 2000 : 3500;
      if (iceRestartAttempts >= 3 || now - lastIceRestartAtMs < minCooldown) return;
      isIceRestartInFlight = true;
      iceRestartAttempts++;
      lastIceRestartAtMs = now;
      console.log(`[ChatCall] Triggering Caller ICE restart #${iceRestartAttempts} (${reason}, preferRelay=${preferRelay})`);
      void webrtcRef.current.logIceDiagnosticsSnapshot(`ChatCall:iceRestart#${iceRestartAttempts}:${reason}`);
      try {
        callSignalingService.resetIceCandidateCounts(callId, "caller");
        const restartOffer = await webrtcRef.current.restartIce({ reason, preferRelay });
        if (restartOffer && callId && !hasEndedRef.current && activeCallIdRef.current === callId) {
          await updateDoc(doc(db, "calls", callId), {
            offer: restartOffer,
            iceRestartAt: serverTimestamp(),
          });
        } else {
          iceRestartAttempts = Math.max(0, iceRestartAttempts - 1);
        }
      } catch (e) {
        console.warn("[ChatCall] Error during ICE restart:", e);
      } finally {
        isIceRestartInFlight = false;
      }
    };

    const triggerCalleeIceRestartRequest = (force = false) => {
      if (isCaller || hasEndedRef.current) return;
      const pcState = webrtcRef.current?.getConnectionState();
      const iceState = webrtcRef.current?.getIceConnectionState();
      if (!force && pcState === "connected" && (iceState === "connected" || iceState === "completed")) return;
      if (isIceRestartInFlight) return;
      const now = Date.now();
      const minCooldown = iceRestartAttempts === 0 ? 2500 : 4000;
      if (iceRestartAttempts >= 3 || now - lastIceRestartAtMs < minCooldown) return;
      isIceRestartInFlight = true;
      iceRestartAttempts++;
      lastIceRestartAtMs = now;
      console.log(`[ChatCall] Callee requesting ICE restart #${iceRestartAttempts} from Caller`);
      callSignalingService
        .requestIceRestart(callId)
        .catch((err) => {
          logWarn("call.iceRestart", err);
        })
        .finally(() => {
          isIceRestartInFlight = false;
        });
    };

    triggerIceRecoveryRef.current = (reason: string, force = false) => {
      if (isCaller) {
        void triggerCallerIceRestart(reason, force, force || reason.includes("failed"));
      } else {
        triggerCalleeIceRestartRequest(force);
      }
    };

    // Connect Watchdog: 8s (relay-escalated ICE restart #1) -> 16s (ICE restart #2) -> 25s (retry UI)
    const armConnectWatchdog = () => {
      if (ringingTimeoutRef.current) {
        clearTimeout(ringingTimeoutRef.current);
        ringingTimeoutRef.current = null;
      }
      if (hasEndedRef.current || hasExplicitlyEndedRef.current || callStageRef.current === "connected" || callStageRef.current === "failed") {
        return;
      }
      if (watchdogArmedCallIdRef.current === callId) return;
      watchdogArmedCallIdRef.current = callId;
      console.info(`[WEBRTC] Connect watchdog armed for callId=${callId} (8s / 16s / 25s)`);

      const isTransportConnecting = () => {
        const pcState = webrtcRef.current?.getConnectionState();
        const iceState = webrtcRef.current?.getIceConnectionState();
        if (pcState === "connected") return false;
        return (
          iceState === "new" ||
          iceState === "checking" ||
          iceState === "disconnected" ||
          iceState === "failed" ||
          pcState !== "connected"
        );
      };

      const runRestartAttempt = (label: string, retryIfUnstable: boolean) => {
        if (
          isCancelled ||
          hasEndedRef.current ||
          hasExplicitlyEndedRef.current ||
          activeCallIdRef.current !== callId ||
          callStageRef.current === "connected" ||
          callStageRef.current === "failed"
        ) {
          return;
        }
        const pcState = webrtcRef.current?.getConnectionState();
        const iceState = webrtcRef.current?.getIceConnectionState();
        if (pcState === "connected") {
          void confirmPeerConnected();
          return;
        }
        if (!isTransportConnecting()) return;

        console.warn(`[WEBRTC] Connect watchdog (${label}): pc=${pcState}, ice=${iceState} -> triggering relay ICE restart`);
        if (isCaller) {
          if (!webrtcRef.current?.isReadyForIceRestart()) {
            if (retryIfUnstable) {
              setTimeout(() => runRestartAttempt(`${label}-retry`, false), 1500);
            }
            return;
          }
          void triggerCallerIceRestart(`watchdog-${label}`, true, true);
        } else {
          triggerCalleeIceRestartRequest(true);
        }
      };

      watchdog8sTimerRef.current = setTimeout(() => {
        watchdog8sTimerRef.current = null;
        runRestartAttempt("8s", true);
      }, 8000);

      watchdog16sTimerRef.current = setTimeout(() => {
        watchdog16sTimerRef.current = null;
        runRestartAttempt("16s", true);
      }, 16000);

      watchdog25sTimerRef.current = setTimeout(() => {
        watchdog25sTimerRef.current = null;
        if (
          isCancelled ||
          hasEndedRef.current ||
          hasExplicitlyEndedRef.current ||
          activeCallIdRef.current !== callId ||
          callStageRef.current === "connected"
        ) {
          return;
        }
        const pcState = webrtcRef.current?.getConnectionState();
        if (pcState === "connected") {
          void confirmPeerConnected();
          return;
        }
        console.warn("[WEBRTC] Connect watchdog reached 25s without connection; transitioning to failed retry UI");
        void webrtcRef.current?.logIceDiagnosticsSnapshot("ChatCall:watchdog25s");
        stopAllCallSounds(callId);
        clearWatchdogTimers();
        setCallStage("failed");
        setStatusText("Connection failed, tap to retry");
      }, 25000);
    };

    // Start WebRTC negotiation watchdog once call is accepted/answered
    const startNegotiationTimeout = (_options?: { startRecoveryTimer?: boolean }) => {
      armConnectWatchdog();
    };

    // 1. Clean Calling state: silent until receiver acknowledges live delivery (status === "ringing")
    isCallAcceptedByPeerRef.current = !isCaller;
    hasLoggedFirstAudioRef.current = false;
    hasLoggedPcConnectedRef.current = false;
    setIsPeerAccepted(!isCaller);
    if (isCaller) {
      setCallStage("calling");
      setStatusText("Calling...");
      ringingTimeoutRef.current = setTimeout(() => {
        if (
          !hasEndedRef.current &&
          (callStageRef.current === "calling" || callStageRef.current === "ringing")
        ) {
          console.warn("[ChatCall] Ringing timeout reached (35s) without answer");
          handleEndCallRef.current("No answer", "unanswered");
        }
      }, 35000);
    } else {
      stopAllCallSounds(callId);
      setCallStage("connecting");
      setStatusText("");
      scheduleDelayedConnectingStatus();
    }

    // Background -> Foreground lifecycle resumption & screen wake lock management
    const unsubLife = mobileLifecycleService.addAppStateListener((isActive) => {
      console.log(`[CALL_LIFECYCLE] App lifecycle transition: isActive=${isActive}`);
      if (!isActive) {
        // SCREEN-OFF / BACKGROUND:
        // Remote audio and video must continue uninterrupted. Do NOT stop tracks or destroy WebRTC.
        console.log("[CALL_LIFECYCLE] APP_BACKGROUND: Maintaining audio and video call pipeline.");
        if (
          callStageRef.current === "connected" &&
          activeCallIdRef.current &&
          !mobileForegroundService.isServiceRunning()
        ) {
          mobileForegroundService.startCallForegroundService({
            partnerName: partnerNameRef.current || partnerName,
            callType,
            sessionId: sessionIdRef.current,
            callId: activeCallIdRef.current,
          }).catch((err) => {
            logWarn("call.foregroundService.start", err);
          });
        }
        // Keep local tracks enabled according to user mute settings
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
            // INTENTIONAL: Resume audio playback while app transitions is best-effort.
          });
        }
      } else {
        // FOREGROUND / SCREEN-ON:
        console.log("[CALL_LIFECYCLE] APP_FOREGROUND");
        mobileLifecycleService.acquireCallWakeLock();
        console.log("[CALL_LIFECYCLE] WAKELOCK_ACQUIRED");
        const savedRoute = mobileAudioRoutingService.getCurrentRoute();
        mobileAudioRoutingService.setAudioRoute(savedRoute, remoteAudioRef.current).catch((err) => {
          logWarn("call.audioRoute.set", err);
        });

        if (remoteAudioRef.current && remoteAudioRef.current.paused) {
          remoteAudioRef.current.play().catch(() => {
            // INTENTIONAL: Autoplay/resume on foreground may reject without gesture.
          });
        }
        if (remoteVideoRef.current && remoteVideoRef.current.paused) {
          remoteVideoRef.current.play().catch(() => {
            // INTENTIONAL: Autoplay/resume on foreground may reject without gesture.
          });
        }
        if (localVideoRef.current && localVideoRef.current.paused) {
          localVideoRef.current.play().catch(() => {
            // INTENTIONAL: Local preview resume on foreground is best-effort.
          });
        }

        // Restore local video track if unmuted
        if (localStreamRef.current && !isVideoMutedRef.current && callType === "video") {
          localStreamRef.current.getVideoTracks().forEach((track) => {
            track.enabled = true;
          });
        }

        // Re-verify network & ICE state through signaled restart flow (never un-signaled restartIce)
        if (webrtcRef.current) {
          const iceState = webrtcRef.current.getIceConnectionState();
          const pcState = webrtcRef.current.getConnectionState();
          if (iceState === "disconnected" || iceState === "failed" || pcState === "disconnected" || pcState === "failed") {
            console.log("[ChatCall] App foregrounded with degraded ICE, triggering signaled ICE recovery...");
            if (callStageRef.current === "connected") {
              setStatusText("Reconnecting...");
            }
            if (isCaller) {
              void triggerCallerIceRestart("App foregrounded");
            } else {
              triggerCalleeIceRestartRequest();
            }
          }
        }
      }
    });

    // Mobile network listener with initial Capacitor Network status seeding to catch first WiFi <-> Cellular transitions safely
    const unsubNet = attachCallNetworkMonitor({
      getCurrentStatus: () => mobileNetworkService.getCurrentStatus(),
      getCachedStatus: () => mobileNetworkService.getCachedStatus(),
      onNetworkStatusChange: (cb) => mobileNetworkService.onNetworkStatusChange(cb),
      getConnectionState: () => webrtcRef.current?.getConnectionState(),
      getIceConnectionState: () => webrtcRef.current?.getIceConnectionState(),
      onDisconnected: () => {
        setStatusText("Network disconnected. Waiting for connection...");
      },
      onRecoveringStatus: () => {
        setStatusText(hasMarkedConnectedRef.current ? "Reconnecting..." : "Network restored. Reconnecting…");
      },
      onHealthyStatus: () => {
        if (callStageRef.current === "connected" || hasMarkedConnectedRef.current) {
          setStatusText("");
        } else {
          setStatusText("");
          scheduleDelayedConnectingStatus();
        }
      },
      onRecover: (reason, force) => {
        if (hasEndedRef.current || activeCallIdRef.current !== callId || !webrtcRef.current) return;
        triggerIceRecoveryRef.current?.(reason, force);
      },
    });

    // Native notification action listener (e.g. Android notification hang-up button)
    const unsubCallEndedNotification = activeCallSessionService.addCallEndedListener((reason, endedCallId) => {
      if (endedCallId && activeCallIdRef.current && endedCallId !== activeCallIdRef.current) {
        return;
      }
      console.log("[ChatCall] Received notification action to end call:", reason, endedCallId);
      handleEndCallRef.current(reason, "completed");
    });

    // Keep lightweight active-call presence fresh during calls >2 mins (0 reads, 1 write per 2m only while in call)
    const presenceHeartbeatInterval = setInterval(() => {
      if (hasEndedRef.current || hasExplicitlyEndedRef.current || activeCallIdRef.current !== callId) return;
      if (isCaller && (callStageRef.current === "calling" || callStageRef.current === "failed")) return;
      callSignalingService.setUserInCallPresence(effectiveCurrentUserId, true, {
        sessionId,
        partnerUid: resolvedPartnerUid,
        callId,
        state: "active",
      }).catch((err) => {
        logWarn("call.presence.update", err);
      });
    }, 120000);

    // Ensure closing tab/window cleanly clears inCall presence and ends call signaling
    const handleUnloadCleanup = () => {
      if (hasExplicitlyEndedRef.current) return;
      callSignalingService.setUserInCallPresence(effectiveCurrentUserId, false).catch((err) => {
        logWarn("call.presence.update", err);
      });
      if (activeCallIdRef.current === callId) {
        callSignalingService.endCall(callId, "Page closed", sessionId, durationSecondsRef.current, resolvedPartnerUid).catch((err) => {
          logWarn("call.signaling.end", err);
        });
      }
    };
    window.addEventListener("pagehide", handleUnloadCleanup);
    window.addEventListener("beforeunload", handleUnloadCleanup);

    let mediaFailed = false;

    const setupCallSession = async () => {
      try {
        // Step 0: Check if activeCallSessionService already holds a live session for this callId
        const existingSession = activeCallSessionService.getActiveSession();
        if (existingSession && existingSession.callId === callId && existingSession.webrtcService) {
          console.log(`[ChatCall] Reattaching to existing active call session: callId=${callId}`);
          webrtcRef.current = existingSession.webrtcService;
          localStreamRef.current = existingSession.localStream;
          remoteStreamRef.current = existingSession.remoteStream;
          setCallStage(existingSession.callStage);
          setStatusText("");
          if (existingSession.callStage !== "connected") {
            scheduleDelayedConnectingStatus();
          }

          if (existingSession.localStream) {
            const targetLocalEl = isStreamSwappedRef.current ? remoteVideoRef.current : localVideoRef.current;
            bindVideoElementStream(targetLocalEl, existingSession.localStream);
          }
          if (existingSession.remoteStream) {
            handleRemoteStream(existingSession.remoteStream);
          }
          if (existingSession.callStage === "connected") {
            startDurationTimer(existingSession.startedAt);
          }
          return;
        }

        // Step A: Launch camera/mic acquisition (or reuse warm glare stream) & Android Foreground Service
        mobileForegroundService.startCallForegroundService({
          partnerName: partnerNameRef.current || partnerName,
          callType,
          sessionId,
          callId,
        }).catch((err) => {
          logWarn("call.foregroundService.start", err);
        });

        const existingLocalStream =
          localStreamRef.current && localStreamRef.current.active ? localStreamRef.current : null;
        const handedPreview =
          !isCaller &&
          callType === "video" &&
          handedOffPreviewStreamRef.current &&
          handedOffPreviewStreamRef.current.active &&
          handedOffPreviewStreamRef.current.getVideoTracks().some((t) => t.readyState !== "ended")
            ? handedOffPreviewStreamRef.current
            : null;

        const acquireInitialMedia = async () => {
          if (existingLocalStream) {
            return { success: true, stream: existingLocalStream, error: null, errorType: null };
          }
          if (handedPreview) {
            const audioRes = await mobilePermissionService.acquireCallMediaStream({
              video: false,
              audio: true,
            });
            if (audioRes.success && audioRes.stream) {
              const combinedTracks = [
                ...audioRes.stream.getAudioTracks(),
                ...handedPreview.getVideoTracks().filter((t) => t.readyState !== "ended"),
              ];
              const combinedStream = new MediaStream(combinedTracks);
              handedOffPreviewStreamRef.current = null;
              notifyPreviewCameraReleased();
              return { success: true, stream: combinedStream, error: null, errorType: null };
            }
            // Release handed-off preview if audio failed so normal fallback can run cleanly
            try {
              handedPreview.getTracks().forEach((t) => t.stop());
            } catch (_) {
              // INTENTIONAL: Preview track release on fallback.
            }
            handedOffPreviewStreamRef.current = null;
            notifyPreviewCameraReleased();
            return audioRes;
          }
          return mobilePermissionService.acquireCallMediaStream({
            video: callType === "video",
            audio: true,
            facingMode: "user",
          });
        };

        const mediaPromise = acquireInitialMedia();

        // Start signaling immediately with offer: null so Firestore doc & FCM push don't wait on media/TURN/createOffer
        let earlyInitiateError: unknown = null;
        const earlyInitiatePromise = isCaller
          ? (() => {
              const effCallerName = currentUserNameRef.current || currentUserName || "User";
              const effPartnerName = partnerNameRef.current || partnerName || "Partner";
              const effSkillName = skillNameRef.current || skillName || (conversationId ? "Chat Call" : "Live Swap Call");
              console.warn(`[TIMING] T0_CALL_INITIATED: callId=${callId} sessionId=${sessionId} caller=${effCallerName} receiver=${effPartnerName} skill=${effSkillName} t=${Date.now()}`);
              return callSignalingService
                .initiateCall({
                  callId,
                  sessionId,
                  conversationId,
                  callerId: effectiveCurrentUserId,
                  callerName: effCallerName,
                  callerPhoto: currentUserPhotoRef.current || currentUserPhoto || "",
                  receiverId: partnerUidRef.current || partnerUid || "",
                  receiverName: effPartnerName,
                  receiverPhoto: partnerPhotoRef.current || partnerPhoto || "",
                  callType,
                  skillName: effSkillName,
                  offer: null,
                })
                .catch((err) => {
                  earlyInitiateError = err;
                });
            })()
          : null;

        const [preconnectSession, iceServers, isPartnerAlreadyInCall] = await Promise.all([
          !isCaller ? consumePreconnectSessionAsync(callId) : Promise.resolve(null),
          WebRTCService.ensureTurnIceServers(),
          isCaller && resolvedPartnerUid
            ? callSignalingService.checkUserInCallPresence(resolvedPartnerUid, {
                sessionId,
                currentUserId: effectiveCurrentUserId,
                callId,
              })
            : Promise.resolve(false),
        ]);
        if (isCancelled || hasEndedRef.current || hasExplicitlyEndedRef.current || activeCallIdRef.current !== callId) {
          if (preconnectSession) {
            try {
              preconnectSession.unsubCandidates?.();
              preconnectSession.webrtc.close();
            } catch (_) {
              // INTENTIONAL: Teardown consumed preconnect if call aborted mid-setup.
            }
          }
          if (!existingLocalStream) {
            mediaPromise.then((res) => {
              res.stream?.getTracks().forEach((t) => {
                try {
                  t.stop();
                } catch (_) {
                  // INTENTIONAL: Track stop when call cancelled before media resolved.
                }
              });
            }).catch((err) => {
              logWarn("call.mediaAcquire.cancelled", err);
            });
          }
          return;
        }

        if (isCaller && isPartnerAlreadyInCall) {
          console.warn(`[ChatCall] Partner ${resolvedPartnerUid} is already on another call (presence check); cancelling early callId=${callId}`);
          callSignalingService.markCallTerminated(callId, sessionId);
          void callSignalingService.endCall(callId, "user_busy").catch((err) => {
            logWarn("call.busy.end", err);
          });
          stopOutgoingRingtone(callId);
          playBusyTone(`busy_${callId}`);
          setCallStage("failed");
          setStatusText(`${partnerDisplayName || partnerName} is on another call`);
          if (ringingTimeoutRef.current) {
            clearTimeout(ringingTimeoutRef.current);
            ringingTimeoutRef.current = null;
          }
          setTimeout(() => {
            if (!hasEndedRef.current && activeCallIdRef.current === callId) {
              handleEndCallRef.current("user_busy", "failed");
            }
          }, 2400);
          return;
        }

        if (isCaller) {
          callSignalingService.setUserInCallPresence(effectiveCurrentUserId, true, {
            sessionId,
            partnerUid: resolvedPartnerUid,
            callId,
            state: "active",
          }).catch((err) => {
            logWarn("call.presence.update", err);
          });
        }

        let hasRestoredOutbound = false;
        let acceptPeerCallback: (() => void) | null = null;
        let activeWebrtc: WebRTCService;

        const sharedWebrtcEvents = {
          onLocalStream: (s: MediaStream) => {
            activeCallSessionService.updateLocalStream(s);
            const targetLocalEl = isStreamSwappedRef.current ? remoteVideoRef.current : localVideoRef.current;
            bindVideoElementStream(targetLocalEl, s);
          },
          onRemoteStream: (stream: MediaStream) => {
            activeCallSessionService.updateRemoteStream(stream);
            handleRemoteStream(stream);
          },
          onIceCandidate: (candidate: RTCIceCandidate) => {
            if (isCaller) {
              callSignalingService.addCallerCandidate(callId, candidate);
            } else {
              callSignalingService.addCalleeCandidate(callId, candidate);
            }
          },
          onIceGatheringStateChange: (gatheringState: RTCIceGatheringState) => {
            console.log(`[ChatCall] ICE Gathering State: ${gatheringState}`);
            if (gatheringState === "complete") {
              callSignalingService.flushIceCandidates(isCaller ? "caller" : "callee", callId);
            }
          },
          onIceConnectionStateChange: (iceState: RTCIceConnectionState) => {
            console.log(`[ChatCall] ICE Connection State: ${iceState}`);
            const pcNow = activeWebrtc?.getConnectionState();
            const isAccepted = !isCaller || isCallAcceptedByPeerRef.current;
            if ((iceState === "connected" || iceState === "completed") && pcNow === "connected") {
              iceRestartAttempts = 0;
              if (isAccepted) {
                if (!hasLoggedPcConnectedRef.current) {
                  hasLoggedPcConnectedRef.current = true;
                  console.log(`[TIMING] PC_CONNECTED: callId=${callId} t=${Date.now()}`);
                }
                void confirmPeerConnected();
              }
            } else if (iceState === "disconnected" && (callStageRef.current === "connected" || hasMarkedConnectedRef.current)) {
              setStatusText("Reconnecting...");
            }
          },
          onConnectionStateChange: (state: RTCPeerConnectionState) => {
            console.log(`[ChatCall] PeerConnection State: ${state}`);
            const isAccepted = !isCaller || isCallAcceptedByPeerRef.current;
            if (state === "connected") {
              iceRestartAttempts = 0;
              if (!hasLoggedPcConnectedRef.current) {
                hasLoggedPcConnectedRef.current = true;
                console.log(`[TIMING] PC_CONNECTED: callId=${callId} t=${Date.now()}`);
              }
              if (isAccepted) {
                void confirmPeerConnected();
              }
            } else if (state === "disconnected") {
              if (hasMarkedConnectedRef.current || callStageRef.current === "connected") {
                setStatusText("Reconnecting...");
              }
            } else if (state === "failed") {
              console.warn("[ChatCall] WebRTC connection failed, attempting automatic ICE recovery");
              if (isCaller && webrtcRef.current && !hasEndedRef.current) {
                if (iceRestartAttempts < 3) {
                  if (hasMarkedConnectedRef.current || callStageRef.current === "connected") {
                    setStatusText("Reconnecting...");
                  }
                  void triggerCallerIceRestart("PeerConnection failed", true, true);
                } else {
                  clearWatchdogTimers();
                  setCallStage("failed");
                  setStatusText("Connection failed, tap to retry");
                }
              } else if (!isCaller && !hasEndedRef.current) {
                if (iceRestartAttempts < 3) {
                  if (hasMarkedConnectedRef.current || callStageRef.current === "connected") {
                    setStatusText("Reconnecting...");
                  }
                  triggerCalleeIceRestartRequest(true);
                } else {
                  setTimeout(() => {
                    const pcNow = webrtcRef.current?.getConnectionState();
                    const iceNow = webrtcRef.current?.getIceConnectionState();
                    if (
                      callStageRef.current !== "connected" &&
                      pcNow !== "connected" &&
                      iceNow !== "connected" &&
                      iceNow !== "completed" &&
                      !hasEndedRef.current
                    ) {
                      clearWatchdogTimers();
                      setCallStage("failed");
                      setStatusText("Connection failed, tap to retry");
                    }
                  }, 4000);
                }
              }
            }
          },
          onIceRestartNeeded: async () => {
            console.log("[ChatCall] ICE restart needed due to network switch or disconnect");
            if (isCaller) {
              await triggerCallerIceRestart("onIceRestartNeeded");
            } else {
              triggerCalleeIceRestartRequest();
            }
          },
          onRenegotiationNeeded: async () => {
            if (hasEndedRef.current || activeCallIdRef.current !== callId) return;
            if (isCaller) {
              try {
                const reOffer = await activeWebrtc.createRenegotiationOffer();
                if (reOffer && callId && !hasEndedRef.current && activeCallIdRef.current === callId) {
                  await updateDoc(doc(db, "calls", callId), { offer: reOffer });
                  console.log("[ChatCall] Sent post-media renegotiation offer");
                }
              } catch (e) {
                console.warn("[ChatCall] Renegotiation offer failed:", e);
              }
            } else {
              callSignalingService.requestIceRestart(callId).catch((err) => {
                logWarn("call.iceRestart", err);
              });
            }
          },
          onControlMessage: (msg: { type: string; callId?: string }) => {
            if (msg.callId && msg.callId !== callId) return;
            if (msg.type === "bye") {
              console.log(`[ChatCall] Instant ctl bye received for ${callId}`);
              const connectedAlready =
                callStageRef.current === "connected" ||
                hasMarkedConnectedRef.current ||
                durationSecondsRef.current > 0;
              handleEndCallRef.current(
                "Remote peer ended",
                connectedAlready ? "completed" : "missed"
              );
              return;
            }
            if (msg.type === "accept" && isCaller) {
              console.log(`[ChatCall] Instant ctl accept received for ${callId}`);
              acceptPeerCallback?.();
            }
          },
        };

        // Step B: Reuse pre-connected WebRTC instance on Callee if available, else initialize fresh PeerConnection
        let resolvedIceServers: RTCIceServer[] = iceServers;
        const webrtc = preconnectSession ? preconnectSession.webrtc : new WebRTCService(sharedWebrtcEvents);
        activeWebrtc = webrtc;
        if (preconnectSession) {
          webrtc.setEvents(sharedWebrtcEvents);
          if (preconnectSession.unsubCandidates) {
            unsubCandidatesRef.current = preconnectSession.unsubCandidates;
          }
          if (preconnectSession.remoteStream) {
            remoteStreamRef.current = preconnectSession.remoteStream;
            activeCallSessionService.updateRemoteStream(preconnectSession.remoteStream);
            handleRemoteStream(preconnectSession.remoteStream);
          }
          const hadEarlyBye = preconnectSession.pendingControlMessages.some(
            (m) => m.type === "bye" && (!m.callId || m.callId === callId)
          );
          if (hadEarlyBye) {
            handleEndCallRef.current("Remote peer ended", "missed");
            return;
          }
        } else {
          const warmLocalStream =
            (localStreamRef.current && localStreamRef.current.active ? localStreamRef.current : null) ||
            existingLocalStream;
          const finalIceServers = WebRTCService.hasPendingIceRefresh()
            ? await WebRTCService.ensureTurnIceServers()
            : iceServers;
          resolvedIceServers = finalIceServers;
          if (isCancelled || hasEndedRef.current || hasExplicitlyEndedRef.current || activeCallIdRef.current !== callId) {
            return;
          }
          webrtc.initPeerConnection(finalIceServers, warmLocalStream, {
            enableVideo: callType === "video",
            isAnswerer: !isCaller,
            requireVideoTrack: callType === "video" && !isVideoMutedRef.current,
          });
          console.log("[WEBRTC_PC_CREATED]");
        }

        webrtcRef.current = webrtc;
        if (!isCaller) {
          if (preconnectSession) {
            // Notify caller immediately over ctl data channel that callee tapped Accept
            webrtc.sendControlMessage({ type: "accept", callId });
            if (webrtc.getConnectionState() === "connected") {
              if (!hasLoggedPcConnectedRef.current) {
                hasLoggedPcConnectedRef.current = true;
                console.log(`[TIMING] PC_CONNECTED: callId=${callId} t=${Date.now()}`);
              }
              void confirmPeerConnected();
            } else {
              armConnectWatchdog();
            }
          } else {
            armConnectWatchdog();
          }
        }

        // Update decoupled active call session reference immediately
        activeCallSessionService.registerSession({
          sessionId,
          callId,
          partnerName: partnerNameRef.current || partnerName,
          partnerPhoto: partnerPhotoRef.current || partnerPhoto,
          partnerUid: partnerUidRef.current || partnerUid,
          skillName: skillNameRef.current || skillName || "Chat Call",
          callType,
          isCaller,
          localStream: localStreamRef.current,
          webrtcService: webrtc,
        });

        // Step C: Resolve local media + audio-only fallback AND bind via restoreOutboundMedia (preconnect) or attachLocalStream
        const mediaSetupPromise: Promise<{
          ready: boolean;
          hasLiveVideo: boolean;
          isAudioOnly: boolean;
        }> = (async () => {
          try {
            const mediaRes = await mediaPromise;
            if (isCancelled || hasEndedRef.current || hasExplicitlyEndedRef.current || webrtcRef.current !== webrtc) {
              if (!existingLocalStream) {
                mediaRes.stream?.getTracks().forEach((t) => {
                  try {
                    t.stop();
                  } catch (_) {
                    // INTENTIONAL: Track stop after answerer call cancelled.
                  }
                });
              }
              return { ready: false, hasLiveVideo: false, isAudioOnly: false };
            }

            let localStream = mediaRes.success ? mediaRes.stream : null;
            let didAudioOnlyFallback = false;

            if (!isCaller && !localStream) {
              const resolved = await resolveAnswererMediaWithFallback({
                primaryStream: null,
                primaryError: mediaRes.error,
                primaryErrorType: mediaRes.errorType,
                wantVideo: callType === "video",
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
              if (isCancelled || hasEndedRef.current || hasExplicitlyEndedRef.current || webrtcRef.current !== webrtc) {
                resolved.stream?.getTracks().forEach((t) => {
                  try {
                    t.stop();
                  } catch (_) {
                    // INTENTIONAL: Track stop after fallback media cancelled.
                  }
                });
                return { ready: false, hasLiveVideo: false, isAudioOnly: false };
              }
              if (resolved.permissionDenied) {
                mediaFailed = true;
                webrtc.markAudioOnlyFallback();
                console.error("[ChatCall] Answerer media permission denied:", resolved.error);
                if (!hasEndedRef.current && activeCallIdRef.current === callId) {
                  terminateCallForPermissionDeniedRef.current("Permission denied");
                }
                return { ready: false, hasLiveVideo: false, isAudioOnly: false };
              }
              if (resolved.stream) {
                localStream = resolved.stream;
                didAudioOnlyFallback = resolved.isAudioOnly;
                if (didAudioOnlyFallback) {
                  isVideoMutedRef.current = true;
                  setIsVideoMuted(true);
                }
              } else if (resolved.receiveOnlyFallback) {
                console.warn("[ChatCall] Answerer mic/camera transiently busy; answering in receive-only fallback so call completes:", resolved.error);
                webrtc.markAudioOnlyFallback();
                isVideoMutedRef.current = true;
                setIsVideoMuted(true);
                return { ready: true, hasLiveVideo: false, isAudioOnly: true };
              }
            }

            if (!localStream && callType === "video") {
              console.warn("[ChatCall] Video+audio capture failed, attempting audio-only fallback...");
              const audioOnlyRes = await mobilePermissionService.acquireCallMediaStream({
                video: false,
                audio: true,
              });
              if (isCancelled || hasEndedRef.current || hasExplicitlyEndedRef.current || webrtcRef.current !== webrtc) {
                audioOnlyRes.stream?.getTracks().forEach((t) => {
                  try {
                    t.stop();
                  } catch (_) {
                    // INTENTIONAL: Track stop after audio-only media cancelled.
                  }
                });
                return { ready: false, hasLiveVideo: false, isAudioOnly: false };
              }
              if (audioOnlyRes.success && audioOnlyRes.stream) {
                console.log("[ChatCall] Audio-only stream acquired as fallback!");
                localStream = audioOnlyRes.stream;
                didAudioOnlyFallback = true;
                isVideoMutedRef.current = true;
                setIsVideoMuted(true);
              }
            }

            if (!localStream) {
              mediaFailed = true;
              webrtc.markAudioOnlyFallback();
              console.error("[ChatCall] Local media acquisition failed:", mediaRes.error);
              if (!hasEndedRef.current && activeCallIdRef.current === callId) {
                terminateCallForPermissionDeniedRef.current("Permission denied");
              }
              return { ready: false, hasLiveVideo: false, isAudioOnly: false };
            }

            const hasLiveVideo = localStream.getVideoTracks().some((t) => t.readyState !== "ended");
            const isAudioOnly = didAudioOnlyFallback || !hasLiveVideo;
            if (isAudioOnly) {
              webrtc.markAudioOnlyFallback();
            }
            localStreamRef.current = localStream;
            setIsLocalVideoPlaying(true);
            console.log("[WEBRTC_LOCAL_STREAM_READY]");
            if (preconnectSession) {
              await webrtc.restoreOutboundMedia(localStream);
            } else {
              await webrtc.attachLocalStream(localStream, { audioOnlyFallback: isAudioOnly });
            }
            return { ready: true, hasLiveVideo, isAudioOnly };
          } catch (mediaErr) {
            console.error("[ChatCall] Unexpected async media error:", mediaErr);
            return { ready: false, hasLiveVideo: false, isAudioOnly: false };
          }
        })();

        // Step D: Configure Audio Route (Speaker for video, earpiece for voice) in background
        mobileAudioRoutingService.setAudioRoute(
          callType === "video" ? "speaker" : "earpiece",
          remoteAudioRef.current
        ).catch((err) => {
          logWarn("call.audioRoute.set", err);
        });

        // ==========================================
        // CALLER WORKFLOW: Attach listeners, create Offer, suspend outbound while ringing, and single-write initiateCall
        // ==========================================
        if (isCaller) {
          console.log(`[CALL_ATTACH] callId=${callId} sessionId=${sessionId}`);

          const withStepTimeout = <T,>(promise: Promise<T>, stepName: string, timeoutMs = 8000): Promise<T> => {
            let timeoutId: ReturnType<typeof setTimeout> | null = null;
            return Promise.race([
              promise.finally(() => {
                if (timeoutId !== null) clearTimeout(timeoutId);
              }),
              new Promise<T>((_, reject) => {
                timeoutId = setTimeout(() => {
                  reject(new Error(`${stepName} timed out after ${timeoutMs}ms`));
                }, timeoutMs);
              }),
            ]);
          };

          const getCallerAbortReasons = (extraNotReady = false): string[] => {
            const reasons: string[] = [];
            if (extraNotReady) reasons.push("!callerMediaStatus.ready");
            if (mediaFailed) reasons.push("mediaFailed");
            if (isCancelled) reasons.push("isCancelled");
            if (hasEndedRef.current) reasons.push("hasEnded");
            if (hasExplicitlyEndedRef.current) reasons.push("hasExplicitlyEnded");
            if (activeCallIdRef.current !== callId) reasons.push(`callId_changed(${activeCallIdRef.current})`);
            return reasons;
          };

          // Ensure cold local camera/mic tracks are bound before generating SDP Offer so Call #1 carries live video SSRC
          console.warn(`[ChatCall] caller step START: media_ready callId=${callId}`);
          const callerMediaStatus = await mediaSetupPromise;
          console.warn(`[ChatCall] caller step DONE: media_ready callId=${callId} ready=${callerMediaStatus.ready}`);
          {
            const abortReasons = getCallerAbortReasons(!callerMediaStatus.ready);
            if (abortReasons.length > 0) {
              console.warn(`[ChatCall] caller abort after media_ready: callId=${callId} reasons=${abortReasons.join(",")}`);
              return;
            }
          }

          // Generate Offer locally (enforcing bound video track whenever video is intended)
          console.warn(`[ChatCall] caller step START: createOffer callId=${callId}`);
          const offer = await withStepTimeout(
            webrtc.createOffer({
              requireVideoTrack: callerMediaStatus.hasLiveVideo && !isVideoMutedRef.current,
            }),
            "createOffer"
          );
          console.warn(`[ChatCall] caller step DONE: createOffer callId=${callId}`);
          {
            const abortReasons = getCallerAbortReasons();
            if (abortReasons.length > 0) {
              console.warn(`[ChatCall] caller abort after createOffer: callId=${callId} reasons=${abortReasons.join(",")}`);
              return;
            }
          }

          // Phase 3: Keep outbound mic/camera off the wire while ringing (local self-preview stays live)
          console.warn(`[ChatCall] caller step START: suspendOutboundMedia callId=${callId} peerAccepted=${isCallAcceptedByPeerRef.current}`);
          if (!isCallAcceptedByPeerRef.current) {
            await withStepTimeout(webrtc.suspendOutboundMedia(), "suspendOutboundMedia");
          }
          console.warn(`[ChatCall] caller step DONE: suspendOutboundMedia callId=${callId}`);

          const handlePeerAccepted = (acceptedAt?: number) => {
            const firstAccept = !isCallAcceptedByPeerRef.current;
            isCallAcceptedByPeerRef.current = true;
            setIsPeerAccepted(true);
            stopOutgoingRingtone(callId);
            if (typeof acceptedAt === "number") {
              // Do not backdate call timer to accept tap; timer starts when real media flows.
            }
            if (remoteAudioRef.current) {
              remoteAudioRef.current.muted = false;
              remoteAudioRef.current.volume = isSpeakerOnRef.current ? 1.0 : 0.35;
              if (remoteAudioRef.current.srcObject && remoteAudioRef.current.paused) {
                remoteAudioRef.current.play().catch(() => {
                  // INTENTIONAL: Audio play() rejection before user gesture is non-fatal.
                });
              }
            }
            if (remoteStreamRef.current) {
              handleRemoteStream(remoteStreamRef.current);
            }
            if (!hasRestoredOutbound) {
              hasRestoredOutbound = true;
              void webrtc.restoreOutboundMedia();
            }
            if (webrtc.getConnectionState() === "connected") {
              if (!hasLoggedPcConnectedRef.current) {
                hasLoggedPcConnectedRef.current = true;
                console.log(`[TIMING] PC_CONNECTED: callId=${callId} t=${Date.now()}`);
              }
              void confirmPeerConnected();
            } else if (firstAccept && callStageRef.current !== "connected") {
              setCallStage("connecting");
              setStatusText("");
              scheduleDelayedConnectingStatus();
              startNegotiationTimeout({ startRecoveryTimer: false });
            }
          };
          acceptPeerCallback = () => handlePeerAccepted();

          console.warn(`[ChatCall] caller step START: initiateCall_wait callId=${callId}`);
          if (earlyInitiatePromise) {
            await earlyInitiatePromise;
            if (earlyInitiateError) {
              throw earlyInitiateError;
            }
          }
          console.warn(`[ChatCall] caller step DONE: initiateCall_wait callId=${callId}`);
          {
            const abortReasons = getCallerAbortReasons();
            if (abortReasons.length > 0) {
              console.warn(`[ChatCall] caller abort after initiateCall: callId=${callId} reasons=${abortReasons.join(",")}`);
              return;
            }
          }

          console.warn(`[ChatCall] caller step START: setCallOffer callId=${callId}`);
          await callSignalingService.setCallOffer(callId, offer);
          console.warn(`[ChatCall] caller step DONE: setCallOffer callId=${callId}`);
          {
            const abortReasons = getCallerAbortReasons();
            if (abortReasons.length > 0) {
              console.warn(`[ChatCall] caller abort after setCallOffer: callId=${callId} reasons=${abortReasons.join(",")}`);
              return;
            }
          }

          // Attach call doc + calleeCandidates listeners AFTER calls/{callId} exists in Firestore so
          // security rules exists() check passes and we never spend reads on an uncreated document.
          let lastHandledPreAnswerSdp = "";
          let isApplyingPreAnswer = false;
          let preAnswerClearedWhileApplying = false;
          let hasRebuiltForClearedPreAnswer = false;
          let rebuildForClearedPreAnswerPromise: Promise<void> | null = null;
          let lastHandledAnswerSdp = "";

          const rebuildCallerForClearedPreAnswer = (): Promise<void> => {
            if (rebuildForClearedPreAnswerPromise) {
              return rebuildForClearedPreAnswerPromise;
            }
            if (
              hasRebuiltForClearedPreAnswer ||
              hasEndedRef.current ||
              hasExplicitlyEndedRef.current ||
              activeCallIdRef.current !== callId
            ) {
              return Promise.resolve();
            }
            hasRebuiltForClearedPreAnswer = true;
            const runRebuild = (async () => {
              console.log(
                `[ChatCall] preAnswer cleared by callee for ${callId}; rebuilding Caller PeerConnection, resetting ICE candidates, and creating NEW offer`
              );
              const deadPreSdp = lastHandledPreAnswerSdp;
              lastHandledPreAnswerSdp = "";
              lastHandledAnswerSdp = "";

              const callerMedia = await mediaSetupPromise;
              if (
                !callerMedia.ready ||
                mediaFailed ||
                isCancelled ||
                hasEndedRef.current ||
                hasExplicitlyEndedRef.current ||
                activeCallIdRef.current !== callId
              ) {
                return;
              }

              const liveLocal =
                localStreamRef.current && localStreamRef.current.active ? localStreamRef.current : null;
              const hasLiveVideo = Boolean(
                liveLocal?.getVideoTracks().some((t) => t.readyState !== "ended")
              );
              const isAudioOnly = !hasLiveVideo || isVideoMutedRef.current;

              callSignalingService.resetIceCandidateCounts(callId, "caller");
              const rebuildIceServers =
                resolvedIceServers.length > 0
                  ? resolvedIceServers
                  : await WebRTCService.ensureTurnIceServers();
              if (
                isCancelled ||
                hasEndedRef.current ||
                hasExplicitlyEndedRef.current ||
                activeCallIdRef.current !== callId
              ) {
                return;
              }

              hasLoggedPcConnectedRef.current = false;
              if (isCallAcceptedByPeerRef.current) {
                hasRestoredOutbound = true;
              }
              webrtc.initPeerConnection(rebuildIceServers, liveLocal, {
                enableVideo: callType === "video",
                isAnswerer: false,
                requireVideoTrack: hasLiveVideo && !isVideoMutedRef.current,
              });
              if (deadPreSdp) {
                webrtc.retireRemoteSdpUfrags(deadPreSdp);
              }
              if (liveLocal) {
                await webrtc.attachLocalStream(liveLocal, { audioOnlyFallback: isAudioOnly });
              }
              const newOffer = await webrtc.createOffer({
                requireVideoTrack: hasLiveVideo && !isVideoMutedRef.current,
              });
              if (!isCallAcceptedByPeerRef.current) {
                await webrtc.suspendOutboundMedia();
              }
              if (hasEndedRef.current || hasExplicitlyEndedRef.current || activeCallIdRef.current !== callId) {
                return;
              }
              await callSignalingService.setCallOffer(callId, newOffer);
              console.log(`[ChatCall] Wrote NEW offer after cleared preAnswer for ${callId}`);
            })().catch((rebuildErr) => {
              console.warn("[ChatCall] Failed rebuilding Caller PeerConnection for cleared preAnswer:", rebuildErr);
            });
            rebuildForClearedPreAnswerPromise = runRebuild;
            return runRebuild;
          };

          const handlePeerAcceptedSafe = (acceptedAt?: number, deferConnectCheck = false) => {
            if (!deferConnectCheck) {
              handlePeerAccepted(acceptedAt);
              return;
            }
            isCallAcceptedByPeerRef.current = true;
            setIsPeerAccepted(true);
            stopOutgoingRingtone(callId);
            if (typeof acceptedAt === "number") {
              // Do not backdate call timer to accept tap; timer starts when real media flows.
            }
            if (remoteAudioRef.current) {
              remoteAudioRef.current.muted = false;
              remoteAudioRef.current.volume = isSpeakerOnRef.current ? 1.0 : 0.35;
            }
            if (callStageRef.current !== "connected") {
              setCallStage("connecting");
              setStatusText("");
              scheduleDelayedConnectingStatus();
            }
          };

          console.warn(`[ChatCall] caller step START: listenToCall_attach callId=${callId}`);
          unsubCallRef.current = callSignalingService.listenToCall(
            callId,
            async (callData) => {
              console.warn(
                `[ChatCall] caller listenToCall snapshot: callId=${callId} status=${callData?.status ?? "missing"} hasOffer=${Boolean(callData?.offer?.sdp)} hasAnswer=${Boolean(callData?.answer?.sdp)}`
              );
              if (!callData || hasEndedRef.current || activeCallIdRef.current !== callId) return;

              if (isBusyCallOutcome(callData)) {
                stopOutgoingRingtone(callId);
                playBusyTone(`busy_${callId}`);
                setCallStage("failed");
                setStatusText(`${partnerDisplayName || partnerName} is on another call`);
                if (ringingTimeoutRef.current) {
                  clearTimeout(ringingTimeoutRef.current);
                  ringingTimeoutRef.current = null;
                }
                setTimeout(() => {
                  if (!hasEndedRef.current && activeCallIdRef.current === callId) {
                    handleEndCallRef.current("user_busy", "failed");
                  }
                }, 2400);
                return;
              } else if (callData.status === "rejected") {
                stopOutgoingRingtone(callId);
                setStatusText("Call declined");
                handleEndCallRef.current("Call declined", "declined");
                return;
              } else if (callData.status === "ended") {
                if (callData.endReason === "glare_merged") {
                  return;
                }
                stopAllCallSounds(callId);
                setStatusText("Call ended");
                const connectedAlready = callStageRef.current === "connected" || hasMarkedConnectedRef.current || durationSecondsRef.current > 0;
                handleEndCallRef.current("Remote peer ended", connectedAlready ? "completed" : "missed");
                return;
              }

              // If Callee restarted and cleared preAnswer to null, Caller must rebuild PC & send a NEW offer
              const preAnswerWasRemoved =
                !callData.preAnswer?.sdp &&
                !lastHandledAnswerSdp &&
                !hasRebuiltForClearedPreAnswer &&
                Boolean(lastHandledPreAnswerSdp || isApplyingPreAnswer);
              if (preAnswerWasRemoved) {
                if (isApplyingPreAnswer) {
                  preAnswerClearedWhileApplying = true;
                } else {
                  void rebuildCallerForClearedPreAnswer();
                }
              }

              const rebuildingNow = Boolean(preAnswerWasRemoved || rebuildForClearedPreAnswerPromise);

              const deferAcceptMediaUntilRebuild = Boolean(
                rebuildingNow && !lastHandledAnswerSdp && !callData.answer?.sdp
              );

              if (callData.status === "ringing") {
                if (!isCallAcceptedByPeerRef.current && (callStageRef.current === "calling" || callStageRef.current === "ringing")) {
                  setCallStage("ringing");
                  setStatusText("Ringing...");
                  startOutgoingRingtone(callId);
                }
              } else if (callData.status === "accepting" || callData.status === "connecting") {
                handlePeerAcceptedSafe(
                  typeof callData.acceptedAt === "number" ? callData.acceptedAt : undefined,
                  deferAcceptMediaUntilRebuild
                );
              } else if (callData.status === "connected" || (callData as any).status === "in_call") {
                handlePeerAcceptedSafe(
                  typeof callData.acceptedAt === "number" ? callData.acceptedAt : undefined,
                  deferAcceptMediaUntilRebuild
                );
              }

              // Pre-connect answer received during ringing: apply silently without leaving Ringing or unmuting audio
              if (
                (callData.status === "calling" || callData.status === "ringing") &&
                callData.preAnswer?.sdp &&
                !isApplyingPreAnswer &&
                !hasRebuiltForClearedPreAnswer &&
                callData.preAnswer.sdp !== lastHandledPreAnswerSdp &&
                !lastHandledAnswerSdp
              ) {
                const candidatePreSdp = callData.preAnswer.sdp;
                isApplyingPreAnswer = true;
                try {
                  console.log("[ChatCall] preAnswer received during ringing");
                  await webrtc.setRemoteAnswer(candidatePreSdp);
                  lastHandledPreAnswerSdp = candidatePreSdp;
                  console.log("[WEBRTC_REMOTE_DESCRIPTION_SET]");
                } catch (preErr) {
                  console.warn("[ChatCall] Non-fatal preAnswer setRemoteAnswer error:", preErr);
                } finally {
                  isApplyingPreAnswer = false;
                  if (preAnswerClearedWhileApplying && !lastHandledAnswerSdp) {
                    preAnswerClearedWhileApplying = false;
                    void rebuildCallerForClearedPreAnswer();
                  }
                }
              }

              // Callee requested an ICE restart: always generate a fresh iceRestart:true offer with relay escalation
              if (
                callData.iceRestartRequestedAt &&
                callData.iceRestartRequestedAt > lastHandledRestartRequestAt
              ) {
                lastHandledRestartAtUpdate: {
                  lastHandledRestartRequestAt = callData.iceRestartRequestedAt;
                  void triggerCallerIceRestart("callee request", true, true);
                  break lastHandledRestartAtUpdate;
                }
              }

              // Remote peer answered
              if (callData.answer && callData.answer.sdp && callData.answer.sdp !== lastHandledAnswerSdp) {
                const incomingAnswerSdp = callData.answer.sdp;
                if (rebuildForClearedPreAnswerPromise) {
                  await rebuildForClearedPreAnswerPromise;
                }
                handlePeerAccepted(typeof callData.acceptedAt === "number" ? callData.acceptedAt : undefined);
                if (incomingAnswerSdp === lastHandledPreAnswerSdp) {
                  lastHandledAnswerSdp = incomingAnswerSdp;
                } else {
                  console.log("[ChatCall] Answer received from receiver. Setting remote description...");
                  try {
                    await webrtc.setRemoteAnswer(incomingAnswerSdp);
                    lastHandledAnswerSdp = incomingAnswerSdp;
                    console.log("[WEBRTC_REMOTE_DESCRIPTION_SET]");
                    startNegotiationTimeout({ startRecoveryTimer: true });
                  } catch (ansErr) {
                    console.warn("[ChatCall] Non-fatal setRemoteAnswer error:", ansErr);
                  }
                }
              }
            },
            (listenErr) => {
              if (hasEndedRef.current || activeCallIdRef.current !== callId) return;
              if (isFirestoreQuotaExceededError(listenErr)) {
                stopAllCallSounds(callId);
                setCallStage("failed");
                setStatusText("Daily database quota exceeded");
              }
            }
          );
          console.warn(`[ChatCall] caller step DONE: listenToCall_attach callId=${callId}`);

          unsubCandidatesRef.current = callSignalingService.listenToCalleeCandidates(
            callId,
            (candidate) => {
              console.log("[WEBRTC_ICE_CANDIDATE_RECEIVED]");
              webrtc.addIceCandidate(candidate);
            }
          );
        }
        // ==========================================
        // CALLEE WORKFLOW: Reuse pre-connected PC or create Answer immediately
        // ==========================================
        else {
          console.log(`[CALL_ATTACH] callId=${callId} sessionId=${sessionId}`);

          if (preconnectSession) {
            if (!unsubCandidatesRef.current) {
              unsubCandidatesRef.current = callSignalingService.listenToCallerCandidates(
                callId,
                (candidate) => {
                  console.log("[WEBRTC_ICE_CANDIDATE_RECEIVED]");
                  webrtc.addIceCandidate(candidate);
                }
              );
            }
            void (async () => {
              const calleeMediaStatus = await mediaSetupPromise;
              if (!calleeMediaStatus.ready || mediaFailed || isCancelled || hasEndedRef.current || hasExplicitlyEndedRef.current || activeCallIdRef.current !== callId) {
                return;
              }
              if (preconnectSession.answer?.sdp) {
                await callSignalingService.answerCall(callId, preconnectSession.answer);
              }
              if (webrtc.getConnectionState() === "connected") {
                if (!hasLoggedPcConnectedRef.current) {
                  hasLoggedPcConnectedRef.current = true;
                  console.log(`[TIMING] PC_CONNECTED: callId=${callId} t=${Date.now()}`);
                }
                void confirmPeerConnected();
              } else {
                startNegotiationTimeout({ startRecoveryTimer: true });
              }
            })();
          } else {
            // 1. Listen to Caller Candidates in real time (delivers all existing & streaming candidates immediately)
            unsubCandidatesRef.current = callSignalingService.listenToCallerCandidates(
              callId,
              (candidate) => {
                console.log("[WEBRTC_ICE_CANDIDATE_RECEIVED]");
                webrtc.addIceCandidate(candidate);
              }
            );
          }

          // 2. Attach real-time listener to Call Document immediately (fires on tick 0 with initial state!)
          let lastHandledOfferSdp = preconnectSession ? "PRECONNECTED_INITIAL" : "";
          let lastSentAnswerSdp = preconnectSession?.answer?.sdp || "";
          let stalePreAnswerOfferSdp: string | null = null;
          let isClearingStalePreAnswer = false;
          let hasClearedStalePreAnswer = false;
          let offerHandlingChain: Promise<void> = Promise.resolve();
          unsubCallRef.current = callSignalingService.listenToCall(callId, async (callData) => {
            if (hasEndedRef.current || hasExplicitlyEndedRef.current || activeCallIdRef.current !== callId) return;
            if (!callData) {
              stopAllCallSounds(callId);
              setStatusText("Call was cancelled");
              handleEndCallRef.current("Call no longer available", "missed");
              return;
            }

            if (callData.status === "ended" || (callData.status as any) === "missed") {
              stopAllCallSounds(callId);
              setStatusText("Call ended");
              const connectedAlready = callStageRef.current === "connected" || hasMarkedConnectedRef.current || durationSecondsRef.current > 0;
              handleEndCallRef.current(
                connectedAlready ? "Caller ended the call" : "Caller cancelled the call",
                connectedAlready ? "completed" : "missed"
              );
              return;
            }

            if (callData.status === "rejected" || (callData.status as any) === "cancelled" || (callData.status as any) === "busy") {
              stopAllCallSounds(callId);
              setStatusText("Call cancelled");
              handleEndCallRef.current("Call was cancelled", "missed");
              return;
            }

            if (callData.status === "connected" || (callData as any).status === "in_call") {
              void confirmPeerConnected();
            }

            // If Callee restarted and has no pre-connect session while preAnswer exists in Firestore,
            // clear preAnswer to null and wait for Caller's NEW offer instead of answering the stale offer.
            if (
              !preconnectSession &&
              callData.preAnswer?.sdp &&
              !hasClearedStalePreAnswer &&
              !isClearingStalePreAnswer
            ) {
              isClearingStalePreAnswer = true;
              const staleOfferSdp = callData.offer?.sdp || "";
              stalePreAnswerOfferSdp = staleOfferSdp || null;
              if (staleOfferSdp) {
                lastHandledOfferSdp = staleOfferSdp;
                webrtc.retireRemoteSdpUfrags(staleOfferSdp);
              }
              callSignalingService.resetIceCandidateCounts(callId, "callee");
              if (callStageRef.current !== "connected") {
                setCallStage("connecting");
                scheduleDelayedConnectingStatus();
              }
              console.log(
                `[ChatCall] No local preconnect session while preAnswer exists on calls/${callId}; setting preAnswer=null and waiting for NEW offer`
              );
              const cleared = await callSignalingService.clearCallPreAnswer(callId);
              isClearingStalePreAnswer = false;
              if (cleared) {
                hasClearedStalePreAnswer = true;
              } else {
                stalePreAnswerOfferSdp = null;
                if (lastHandledOfferSdp === staleOfferSdp) {
                  lastHandledOfferSdp = "";
                }
              }
              return;
            }

            if (isClearingStalePreAnswer) {
              return;
            }

            if (
              callData.offer &&
              callData.offer.sdp &&
              callData.offer.sdp !== lastHandledOfferSdp &&
              (!stalePreAnswerOfferSdp || callData.offer.sdp !== stalePreAnswerOfferSdp)
            ) {
              const incomingOfferSdp = callData.offer.sdp;
              // Skip redundant re-answering of the initial pre-connected offer SDP
              if (lastHandledOfferSdp === "PRECONNECTED_INITIAL" && webrtc.getSignalingState() === "stable") {
                lastHandledOfferSdp = incomingOfferSdp;
                return;
              }
              const isRestartOrRenegotiationOffer = Boolean(lastHandledOfferSdp && lastHandledOfferSdp !== "PRECONNECTED_INITIAL");
              lastHandledOfferSdp = incomingOfferSdp;
              if (isRestartOrRenegotiationOffer) {
                callSignalingService.resetIceCandidateCounts(callId, "callee");
              }
              console.log("[WEBRTC_OFFER_FOUND]");
              console.log("[ChatCall] Callee received offer from snapshot. Ensuring local media settles before answering...");
              if (callStageRef.current !== "connected") {
                setCallStage("connecting");
                scheduleDelayedConnectingStatus();
              }

              offerHandlingChain = offerHandlingChain.then(async () => {
                try {
                  const calleeMediaStatus = await mediaSetupPromise;
                  if (!calleeMediaStatus.ready || mediaFailed || isCancelled || hasEndedRef.current || hasExplicitlyEndedRef.current || activeCallIdRef.current !== callId) return;

                  startNegotiationTimeout({ startRecoveryTimer: false });
                  const answer = await webrtc.createAnswer(incomingOfferSdp, {
                    requireVideoTrack: calleeMediaStatus.hasLiveVideo && !isVideoMutedRef.current,
                    iceGatheringTimeoutMs: 0,
                  });
                  console.log("[WEBRTC_REMOTE_DESCRIPTION_SET]");
                  console.log("[WEBRTC_ANSWER_CREATED]");

                  if (hasEndedRef.current || activeCallIdRef.current !== callId) return;
                  if (answer.sdp && answer.sdp === lastSentAnswerSdp) return;
                  lastSentAnswerSdp = answer.sdp;

                  await callSignalingService.answerCall(callId, answer);
                  startNegotiationTimeout({ startRecoveryTimer: true });
                  console.log("[WEBRTC_ANSWER_STORED]");
                  console.log("[ChatCall] Callee answer written to Firestore successfully");
                } catch (answerErr) {
                  console.warn("[ChatCall] Non-fatal createAnswer error:", answerErr);
                }
              });
            }
          },
            (listenErr) => {
              if (hasEndedRef.current || activeCallIdRef.current !== callId) return;
              if (isFirestoreQuotaExceededError(listenErr)) {
                stopAllCallSounds(callId);
                setCallStage("failed");
                setStatusText("Daily database quota exceeded");
              }
            }
          );
        }
      } catch (err: any) {
        const errCtx = err?.callErrorContext;
        const errCode = typeof err?.code === "string" ? err.code.trim() : "";
        const errName =
          typeof err?.name === "string" && err.name.trim() && err.name.trim() !== "Error"
            ? err.name.trim()
            : "";
        const errMessage = typeof err?.message === "string" ? err.message.trim() : "";
        const opLabel =
          typeof errCtx?.operation === "string" && errCtx.operation.trim()
            ? errCtx.operation.trim()
            : "";
        console.error("[ChatCall] Fatal error setting up call session:", {
          code: errCode || errName || "unknown",
          operation: opLabel || "setup",
          path: errCtx?.path || `calls/${callId}`,
          message: errMessage.slice(0, 120),
        });
        const quotaExceeded = isFirestoreQuotaExceededError(err);
        const rawReason = [errCode || errName || errMessage, opLabel ? `op:${opLabel}` : ""]
          .filter(Boolean)
          .join(" | ")
          .slice(0, 120);
        setCallStage("failed");
        setStatusText(
          quotaExceeded
            ? "Daily database quota exceeded"
            : rawReason
              ? `Unable to connect (${rawReason})`
              : "Unable to connect"
        );
        setTimeout(() => {
          if (!hasEndedRef.current && activeCallIdRef.current === callId) {
            handleEndCallRef.current(quotaExceeded ? "Database quota exceeded" : "Connection error", "failed");
          }
        }, quotaExceeded ? 4000 : 6000);
      }
    };

    setupCallSession();

    return () => {
      clearInterval(presenceHeartbeatInterval);
      window.removeEventListener("pagehide", handleUnloadCleanup);
      window.removeEventListener("beforeunload", handleUnloadCleanup);
      unsubLife();
      unsubNet();
      unsubCallEndedNotification();
      // On regular component unmount, do NOT tear down active WebRTC or cancel call
    };
  }, [
    isOpen,
    incomingCallId,
    sessionIdProp,
    isCaller,
    callType,
    conversationId,
    retryAttempt,
    clearWatchdogTimers,
  ]);

  const handleRetryConnection = useCallback(() => {
    triggerHapticFeedback("medium");
    clearWatchdogTimers();
    if (connectionTimeoutRef.current) {
      clearTimeout(connectionTimeoutRef.current);
      connectionTimeoutRef.current = null;
    }
    if (iceRecoveryTimerRef.current) {
      clearTimeout(iceRecoveryTimerRef.current);
      iceRecoveryTimerRef.current = null;
    }
    if (rtpConfirmTimerRef.current) {
      clearTimeout(rtpConfirmTimerRef.current);
      rtpConfirmTimerRef.current = null;
    }
    if (ringingTimeoutRef.current) {
      clearTimeout(ringingTimeoutRef.current);
      ringingTimeoutRef.current = null;
    }
    if (unsubCallRef.current) {
      try {
        unsubCallRef.current();
      } catch (_) {
        // INTENTIONAL: Listener teardown on call retry.
      }
      unsubCallRef.current = null;
    }
    if (unsubCandidatesRef.current) {
      try {
        unsubCandidatesRef.current();
      } catch (_) {
        // INTENTIONAL: Candidate listener teardown on call retry.
      }
      unsubCandidatesRef.current = null;
    }
    if (webrtcRef.current) {
      try {
        webrtcRef.current.closePeerConnectionKeepingLocalStream();
      } catch (_) {
        // INTENTIONAL: PeerConnection reset on retry.
      }
      webrtcRef.current = null;
    }
    const priorCallId = activeCallIdRef.current;
    if (priorCallId && isCaller) {
      callSignalingService.endCall(priorCallId, "User retrying call", sessionIdRef.current || undefined, 0, partnerUidRef.current || partnerUid).catch((err) => {
        logWarn("call.signaling.end", err);
      });
    }
    setupStartedCallIdRef.current = null;
    hasEndedRef.current = false;
    hasExplicitlyEndedRef.current = false;
    hasMarkedConnectedRef.current = false;
    isCallAcceptedByPeerRef.current = !isCaller;
    hasLoggedFirstAudioRef.current = false;
    hasLoggedPcConnectedRef.current = false;
    setIsPeerAccepted(!isCaller);
    clearDelayedConnectingTimer();
    setCallStage(isCaller ? "calling" : "connecting");
    setStatusText(isCaller ? "Calling..." : "");
    if (!isCaller) {
      scheduleDelayedConnectingStatus();
    }
    setRetryAttempt((prev) => prev + 1);
  }, [clearWatchdogTimers, clearDelayedConnectingTimer, scheduleDelayedConnectingStatus, isCaller, partnerUid]);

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

  // Media Toggle Handlers
  const handleToggleMic = () => {
    if (!webrtcRef.current) return;
    triggerHapticFeedback("light");
    const nextMuted = !isAudioMuted;
    webrtcRef.current.setAudioEnabled(!nextMuted);
    setIsAudioMuted(nextMuted);
  };

  const handleToggleVideo = () => {
    if (!webrtcRef.current) return;
    triggerHapticFeedback("light");
    const nextMuted = !isVideoMuted;
    webrtcRef.current.setVideoEnabled(!nextMuted);
    setIsVideoMuted(nextMuted);
  };

  const handleToggleSpeaker = async () => {
    triggerHapticFeedback("light");
    const nextSpeaker = !isSpeakerOn;
    setIsSpeakerOn(nextSpeaker);
    if (remoteAudioRef.current) {
      remoteAudioRef.current.volume = nextSpeaker ? 1.0 : 0.35;
    }
    await mobileAudioRoutingService.setAudioRoute(
      nextSpeaker ? "speaker" : "earpiece",
      remoteAudioRef.current
    );
  };

  const handleFlipCamera = async () => {
    if (!webrtcRef.current || isFlippingCamera) return;
    triggerHapticFeedback("medium");
    setIsFlippingCamera(true);
    const targetFacing = cameraFacingMode === "user" ? "environment" : "user";
    try {
      const newStream = await webrtcRef.current.switchCamera(targetFacing);
      setCameraFacingMode(targetFacing);
      if (newStream) {
        localStreamRef.current = newStream;
        const targetLocalEl = isStreamSwappedRef.current ? remoteVideoRef.current : localVideoRef.current;
        bindVideoElementStream(targetLocalEl, newStream);
      }
    } catch (err) {
      console.warn("[ChatCall] Camera switch error:", err);
    } finally {
      setTimeout(() => setIsFlippingCamera(false), 600);
    }
  };

  const isVideoCall = callType === "video";
  const isConnected = callStage === "connected";
  const activeRemoteStream = remoteStreamRef.current || activeCallSessionService.getActiveSession()?.remoteStream;
  const hasLiveVideoTrack = Boolean(
    activeRemoteStream &&
    activeRemoteStream.getVideoTracks().length > 0 &&
    activeRemoteStream.getVideoTracks().some((t) => t.readyState !== "ended" && t.enabled)
  );
  const showRemoteVideo = isConnected && isVideoCall && (hasRemoteVideo || hasLiveVideoTrack);
  const isMainVideoVisible = isConnected && isVideoCall && (isStreamSwapped ? (!isVideoMuted && isLocalVideoPlaying) : (showRemoteVideo && isRemoteVideoPlaying));
  const isPipVideoVisible = isStreamSwapped
    ? (showRemoteVideo && isRemoteVideoPlaying)
    : (!isVideoMuted && isLocalVideoPlaying);

  // Self-healing video playback recovery: poll until first remote frame decodes (handles TURN keyframe / cold decoder latency)
  useEffect(() => {
    if (!isOpen || !isVideoCall) return;
    if (!isConnected || !showRemoteVideo || isRemoteVideoPlaying) return;

    let checks = 0;
    const nudgePlayback = () => {
      checks += 1;
      const el = isStreamSwapped ? localVideoRef.current : remoteVideoRef.current;
      const stream = remoteStreamRef.current || webrtcRef.current?.getRemoteStream() || activeCallSessionService.getActiveSession()?.remoteStream;
      if (!el || !stream) return;

      const vTracks = stream.getVideoTracks().filter((t) => t.readyState !== "ended");
      if (vTracks.length === 0) return;

      const curr = el.srcObject as MediaStream | null;
      const currIds = curr ? curr.getVideoTracks().map((t) => t.id).join(",") : "";
      const nextIds = vTracks.map((t) => t.id).join(",");
      const hasMatchingTrack = Boolean(curr && currIds === nextIds);

      if (hasMatchingTrack && ((el.videoWidth > 0 && el.videoHeight > 0) || el.readyState >= 2)) {
        setIsRemoteVideoPlaying(true);
        return;
      }

      if (!hasMatchingTrack) {
        el.srcObject = new MediaStream(vTracks);
      }
      el.play().catch(() => {
        // INTENTIONAL: Video play() retry is non-fatal while waiting for frames.
      });
      if (checks >= 35) {
        clearInterval(interval);
      }
    };

    const interval = setInterval(nudgePlayback, 450);
    nudgePlayback();
    return () => {
      clearInterval(interval);
    };
  }, [isOpen, isVideoCall, isConnected, showRemoteVideo, isRemoteVideoPlaying, isStreamSwapped]);

  // Consecutive RTP delta, first-audio timing & element-attachment health monitor during connected calls
  useEffect(() => {
    if (!isOpen || !isConnected) return;
    const tracker = new RemoteVideoHealthTracker();
    let isChecking = false;

    const checkMediaHealth = async () => {
      if (isChecking || hasEndedRef.current || hasExplicitlyEndedRef.current) return;
      const webrtc = webrtcRef.current;
      if (!webrtc) return;
      isChecking = true;
      try {
        const flow = await webrtc.verifyMediaFlow();
        if (!hasLoggedFirstAudioRef.current && flow.inboundAudioBytes > 0) {
          hasLoggedFirstAudioRef.current = true;
          console.log(`[TIMING] FIRST_AUDIO: callId=${activeCallIdRef.current || "unknown"} bytes=${flow.inboundAudioBytes} t=${Date.now()}`);
        }
        if (!isVideoCall) return;
        const stream =
          remoteStreamRef.current ||
          webrtc.getRemoteStream() ||
          activeCallSessionService.getActiveSession()?.remoteStream;
        const targetEl = isMinimized
          ? miniRemoteVideoRef.current
          : isStreamSwappedRef.current
          ? localVideoRef.current
          : remoteVideoRef.current;
        const videoElementStatus = inspectVideoElementHealth(targetEl, stream);
        const decision = tracker.evaluate({ flow, videoElementStatus });

        if (decision.shouldReattachVideoElement && targetEl && stream) {
          console.warn(`[ChatCall] ${decision.diagnostic}`);
          bindVideoElementStream(targetEl, stream);
          targetEl.play().catch(() => {
            // INTENTIONAL: Reattached video play() rejection is non-fatal.
          });
        }
        if (decision.shouldRequestIceRestart) {
          console.warn(`[ChatCall] ${decision.diagnostic}`);
          triggerIceRecoveryRef.current?.("Sustained remote video RTP stall", true);
        }
      } catch (_) {
        // INTENTIONAL: Periodic media health poll; retried on next interval.
      } finally {
        isChecking = false;
      }
    };

    const initialProbeTimer = setTimeout(() => {
      void checkMediaHealth();
    }, 350);
    const monitorInterval = setInterval(() => {
      void checkMediaHealth();
    }, 3000);
    return () => {
      clearTimeout(initialProbeTimer);
      clearInterval(monitorInterval);
    };
  }, [isOpen, isVideoCall, isConnected, isMinimized, bindVideoElementStream]);

  if (!isOpen) return null;

  const modalContent = (
    <>
      {/* Audio element for playing remote incoming voice/video audio (always mounted in DOM) */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        muted={isCaller && !isPeerAccepted}
        onPlaying={() => {
          if (!isCaller || isCallAcceptedByPeerRef.current) {
            if (!hasLoggedFirstAudioRef.current) {
              hasLoggedFirstAudioRef.current = true;
              console.log(`[TIMING] FIRST_AUDIO: callId=${activeCallIdRef.current || "unknown"} event=audio_playing t=${Date.now()}`);
            }
            void confirmPeerConnected();
          }
        }}
        className="fixed -top-[9999px] -left-[9999px] opacity-0 pointer-events-none w-px h-px"
      />

      {/* FULL-SCREEN VIDEO CALL INTERFACE */}
      <div
        id="chat-call-screen"
        ref={modalContainerRef}
        onClick={handleScreenTap}
        className={`fixed inset-0 z-[99999] w-screen h-screen min-h-[100dvh] bg-[#0B0C10] text-white overflow-hidden select-none cursor-pointer ${
          isMinimized ? "hidden" : "block"
        }`}
        style={{
          paddingLeft: "env(safe-area-inset-left, 0px)",
          paddingRight: "env(safe-area-inset-right, 0px)",
        }}
      >
        {/* ========================================================================= */}
        {/* FULL-SCREEN VIDEO (Remote / Swapped Stream)                               */}
        {/* ========================================================================= */}
        {isVideoCall && (
          <div className="absolute inset-0 w-full h-full flex items-center justify-center overflow-hidden pointer-events-none bg-black">
            <video
              ref={attachFullScreenVideo}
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
                  // INTENTIONAL: Video autoplay policy handled by subsequent metadata/canplay/interaction.
                });
                if (e.currentTarget.videoWidth > 0) {
                  if (isStreamSwappedRef.current) setIsLocalVideoPlaying(true);
                  else setIsRemoteVideoPlaying(true);
                }
              }}
              onCanPlay={(e) => {
                e.currentTarget.play().catch(() => {
                  // INTENTIONAL: Video autoplay policy handled by subsequent events.
                });
                if (e.currentTarget.videoWidth > 0) {
                  if (isStreamSwappedRef.current) setIsLocalVideoPlaying(true);
                  else setIsRemoteVideoPlaying(true);
                }
              }}
              onResize={(e) => {
                if (e.currentTarget.videoWidth > 0) {
                  if (isStreamSwappedRef.current) setIsLocalVideoPlaying(true);
                  else setIsRemoteVideoPlaying(true);
                }
              }}
              onPlaying={() => {
                if (isStreamSwappedRef.current) {
                  setIsLocalVideoPlaying(true);
                } else {
                  setIsRemoteVideoPlaying(true);
                  void confirmPeerConnected();
                }
              }}
              onLoadedData={(e) => {
                if (e.currentTarget.videoWidth > 0) {
                  if (isStreamSwappedRef.current) setIsLocalVideoPlaying(true);
                  else setIsRemoteVideoPlaying(true);
                }
              }}
              className={`w-full h-full object-cover transition-opacity duration-300 ${
                isMainVideoVisible ? "opacity-100" : "opacity-0"
              }`}
              style={{
                transform:
                  isStreamSwapped && cameraFacingMode === "user"
                    ? "scaleX(-1)"
                    : "none",
                transformOrigin: "center center",
              }}
            />
          </div>
        )}

        {/* ========================================================================= */}
        {/* TOP HEADER (Clean Floating Translucent Bar — Zero Clutter)                */}
        {/* ========================================================================= */}
        <header
          className={`absolute top-0 inset-x-0 z-30 w-full px-4 sm:px-6 pb-8 flex items-center justify-between gap-3 bg-gradient-to-b from-black/75 via-black/35 to-transparent pointer-events-none transition-all duration-300 ease-out ${
            areControlsVisible
              ? "translate-y-0 opacity-100"
              : "-translate-y-4 opacity-0"
          }`}
          style={{ paddingTop: "max(12px, env(safe-area-inset-top, 12px))" }}
        >
          <div className="flex items-center gap-3 min-w-0 flex-1 pointer-events-auto">
            <button
              type="button"
              id="btn-minimize-call"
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
              className="w-9 h-9 border border-white/15 shrink-0"
            />

            <div className="flex flex-col min-w-0">
              <h2 className="font-display text-[15px] font-semibold text-white tracking-tight truncate leading-tight">
                {partnerDisplayName}
              </h2>
              <div className="flex items-center gap-1.5 text-[12px] text-white/65 leading-tight mt-0.5 min-w-0">
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    isConnected ? "bg-emerald-400" : "bg-sky-400 animate-pulse"
                  }`}
                />
                <span className="truncate">
                  {isConnected
                    ? statusText || (isVideoCall ? "Video call" : "Voice call")
                    : statusText}
                </span>
                {skillName && skillName !== "Chat Call" && (
                  <span className="hidden sm:inline truncate text-white/45">
                    · {skillName}
                  </span>
                )}
              </div>
            </div>
          </div>

          {isConnected && (
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 backdrop-blur-md border border-white/12 text-white text-[12.5px] font-mono font-medium tabular-nums shrink-0 pointer-events-auto">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
              <span>{formattedDuration}</span>
            </div>
          )}
        </header>

        {/* ========================================================================= */}
        {/* DRAGGABLE CORNER VIDEO THUMBNAIL (Self Preview / Switchable)             */}
        {/* ========================================================================= */}
        {isVideoCall && (
          <motion.div
            id="chat-call-corner-pip"
            ref={cornerPipRef}
            drag
            dragElastic={0.12}
            dragMomentum={false}
            dragConstraints={modalContainerRef}
            whileTap={{ scale: 0.96 }}
            onClick={(e) => {
              e.stopPropagation();
              if (isDraggingRef.current) return;
              triggerHapticFeedback("light");
              setIsStreamSwapped((prev) => !prev);
            }}
            onDragStart={() => {
              isDraggingRef.current = true;
            }}
            onDragEnd={() => {
              setTimeout(() => {
                isDraggingRef.current = false;
              }, 120);
            }}
            className={`absolute right-4 sm:right-6 z-40 w-[104px] h-[148px] sm:w-36 sm:h-52 rounded-2xl overflow-hidden shadow-[0_14px_36px_rgba(0,0,0,0.65)] border border-white/18 bg-[#141519]/95 backdrop-blur-md pointer-events-auto cursor-grab active:cursor-grabbing touch-none select-none group transition-[bottom] duration-300 ${
              areControlsVisible ? "bottom-[116px] sm:bottom-28" : "bottom-6"
            }`}
            title="Tap to swap view · Drag to reposition"
          >
            <video
              ref={attachPipThumbnailVideo}
              poster={BLACK_POSTER}
              autoPlay
              muted={true}
              playsInline
              // @ts-ignore
              webkit-playsinline="true"
              x5-playsinline="true"
              controls={false}
              disablePictureInPicture
              onPlaying={() => {
                if (isStreamSwappedRef.current) {
                  setIsRemoteVideoPlaying(true);
                } else {
                  setIsLocalVideoPlaying(true);
                }
              }}
              onLoadedData={(e) => {
                if (isStreamSwappedRef.current) {
                  if (e.currentTarget.videoWidth > 0) setIsRemoteVideoPlaying(true);
                } else {
                  setIsLocalVideoPlaying(true);
                }
              }}
              className={`w-full h-full object-cover pointer-events-none transition-opacity duration-200 ${
                !isStreamSwapped && isVideoMuted
                  ? "hidden"
                  : isPipVideoVisible
                  ? "opacity-100 block"
                  : "opacity-0 block"
              }`}
              style={{
                transform: !isStreamSwapped && cameraFacingMode === "user" ? "scaleX(-1)" : "none",
              }}
            />

            {/* Connecting placeholder before first frame renders */}
            {!isStreamSwapped && !isVideoMuted && !isLocalVideoPlaying && (
              <div className="absolute inset-0 z-10 w-full h-full flex flex-col items-center justify-center bg-[#141519] text-white/70 p-2 text-center pointer-events-none">
                <UserAvatar
                  userId={currentUserId}
                  src={currentDisplayPhoto}
                  name={currentDisplayName}
                  className="w-10 h-10 border border-white/15 mb-1.5"
                />
                <span className="text-[10.5px] font-medium text-white/60">Starting…</span>
              </div>
            )}

            {!isStreamSwapped && isVideoMuted && (
              <div className="absolute inset-0 z-10 w-full h-full flex flex-col items-center justify-center gap-1.5 bg-[#141519] text-white/50 p-2 text-center pointer-events-none">
                <VideoOff size={18} className="text-white/60" />
                <span className="text-[10.5px] font-medium text-white/60">Camera off</span>
              </div>
            )}

            {isStreamSwapped && (!showRemoteVideo || !isRemoteVideoPlaying) && (
              <div className="absolute inset-0 z-10 w-full h-full flex flex-col items-center justify-center gap-1.5 bg-[#141519] text-white/50 p-2 text-center pointer-events-none">
                <UserAvatar
                  userId={partnerUid}
                  src={partnerDisplayPhoto}
                  name={partnerDisplayName}
                  className="w-10 h-10 border border-white/15"
                />
                <span className="text-[10.5px] font-medium text-white/60 truncate max-w-[84px]">
                  {partnerDisplayName}
                </span>
              </div>
            )}

            <div className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/55 backdrop-blur-xs text-white/85 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
              <RefreshCw size={11} />
            </div>
            <div className="absolute bottom-1.5 left-1.5 max-w-[88px] truncate px-2 py-0.5 rounded-full bg-black/60 backdrop-blur-xs text-[10px] font-medium text-white/90 pointer-events-none">
              {isStreamSwapped ? partnerDisplayName : "You"}
            </div>
          </motion.div>
        )}

        {/* ========================================================================= */}
        {/* VOICE CALL / CONNECTING CENTER STAGE                                      */}
        {/* ========================================================================= */}
        {!isMainVideoVisible && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center px-6 text-center pointer-events-none">
            <div
              className="pointer-events-none absolute w-80 h-80 rounded-full opacity-70"
              style={{
                background: "radial-gradient(circle, rgba(201,169,110,0.09) 0%, transparent 65%)",
              }}
            />

            <div className="relative mb-6 flex items-center justify-center">
              {!isConnected && (
                <div
                  className="absolute w-36 h-36 sm:w-44 sm:h-44 rounded-full border border-white/15 animate-ping pointer-events-none"
                  style={{ animationDuration: "2.4s" }}
                />
              )}

              <UserAvatar
                userId={partnerUid}
                src={partnerDisplayPhoto}
                name={partnerDisplayName}
                className="w-28 h-28 sm:w-36 sm:h-36 ring-1 ring-white/15 shadow-[0_20px_50px_rgba(0,0,0,0.6)] relative z-10"
              />
            </div>

            <h1 className="font-display text-2xl sm:text-3xl font-semibold text-white tracking-tight truncate max-w-[280px]">
              {partnerDisplayName}
            </h1>

            {skillName && skillName !== "Chat Call" && (
              <p className="mt-1 text-sm text-white/55 font-normal truncate max-w-[260px]">
                {skillName}
              </p>
            )}

            <div className="mt-3.5 flex flex-col items-center justify-center gap-2 text-[13px] font-medium text-white/75 tabular-nums">
              {callStage === "failed" ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRetryConnection();
                  }}
                  className="pointer-events-auto inline-flex items-center gap-2 px-4 py-2 rounded-full bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-100 text-[13px] font-medium transition active:scale-95 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-rose-300" />
                  <span>{statusText || "Connection failed, tap to retry"}</span>
                </button>
              ) : (
                <div className="flex items-center justify-center gap-2">
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      isConnected ? "bg-emerald-400" : "bg-sky-400 animate-pulse"
                    }`}
                  />
                  {isConnected ? (
                    <span className="font-mono text-white/85">{formattedDuration}</span>
                  ) : (
                    <span>{statusText}</span>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* BOTTOM CALL CONTROLS (Symmetrical Floating Dock)                         */}
        {/* ========================================================================= */}
        <footer
          className={`absolute bottom-0 inset-x-0 z-30 w-full px-4 sm:px-6 pt-10 flex flex-col items-center justify-center bg-gradient-to-t from-black/85 via-black/45 to-transparent transition-all duration-300 ease-out pb-[max(1.25rem,env(safe-area-inset-bottom,20px))] ${
            areControlsVisible
              ? "translate-y-0 opacity-100 pointer-events-auto"
              : "translate-y-6 opacity-0 pointer-events-none"
          }`}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`grid ${
              isVideoCall ? "grid-cols-5 max-w-[368px] sm:max-w-[420px]" : "grid-cols-3 max-w-[248px] sm:max-w-[280px]"
            } items-center w-full px-3 py-2.5 rounded-[28px] bg-[#16171C]/90 backdrop-blur-2xl border border-white/12 shadow-[0_20px_50px_rgba(0,0,0,0.75)]`}
          >
            {/* 1. Mute */}
            <button
              type="button"
              id="btn-call-mute-mic"
              onClick={handleToggleMic}
              className="flex flex-col items-center justify-center gap-1 cursor-pointer active:scale-92 transition-transform touch-manipulation"
              title={isAudioMuted ? "Unmute" : "Mute"}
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

            {/* 2. Camera (Video Call) */}
            {isVideoCall && (
              <button
                type="button"
                id="btn-call-toggle-camera"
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
            )}

            {/* 3. Flip Camera (Video Call) */}
            {isVideoCall && (
              <button
                type="button"
                id="btn-call-flip-camera"
                onClick={handleFlipCamera}
                disabled={isVideoMuted || isFlippingCamera}
                className={`flex flex-col items-center justify-center gap-1 cursor-pointer active:scale-92 transition-transform touch-manipulation ${
                  isVideoMuted ? "opacity-35 pointer-events-none" : ""
                }`}
                title="Flip camera"
                aria-label="Flip camera"
              >
                <div className="w-12 h-12 rounded-full bg-white/12 hover:bg-white/18 text-white flex items-center justify-center transition">
                  <RefreshCw className={`w-5 h-5 ${isFlippingCamera ? "animate-spin" : ""}`} />
                </div>
                <span className="text-[11px] font-medium text-white/75 whitespace-nowrap">Flip</span>
              </button>
            )}

            {/* 4. Speaker */}
            <button
              type="button"
              id="btn-call-toggle-speaker"
              onClick={handleToggleSpeaker}
              className="flex flex-col items-center justify-center gap-1 cursor-pointer active:scale-92 transition-transform touch-manipulation"
              title={isSpeakerOn ? "Speaker on" : "Earpiece"}
              aria-label="Toggle speaker"
            >
              <div
                className={`w-12 h-12 rounded-full flex items-center justify-center transition ${
                  isSpeakerOn
                    ? "bg-white/22 text-white"
                    : "bg-white/10 hover:bg-white/16 text-white/75"
                }`}
              >
                {isSpeakerOn ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
              </div>
              <span className="text-[11px] font-medium text-white/75 whitespace-nowrap">
                {isSpeakerOn ? "Speaker" : "Earpiece"}
              </span>
            </button>

            {/* 5. End Call */}
            <button
              type="button"
              id="btn-call-end"
              onClick={() => handleEndCall("User ended call")}
              className="flex flex-col items-center justify-center gap-1 cursor-pointer active:scale-92 transition-transform touch-manipulation"
              title="End call"
              aria-label="End call"
            >
              <div className="w-12 h-12 rounded-full bg-[#EF4444] hover:bg-[#DC2626] text-white flex items-center justify-center shadow-lg shadow-red-600/25 transition">
                <PhoneOff className="w-5 h-5" />
              </div>
              <span className="text-[11px] font-medium text-red-400 whitespace-nowrap">End</span>
            </button>
          </div>
        </footer>
      </div>

      {/* ========================================================================= */}
      {/* DRAGGABLE FLOATING MINI-CALL WINDOW (IMO STYLE: ONLY USER B VIDEO)         */}
      {/* ========================================================================= */}
      <AnimatePresence>
        {isMinimized && (
          <motion.div
            id="chat-call-mini-pip"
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
            {isVideoCall ? (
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
                    showRemoteVideo && isRemoteVideoPlaying ? "opacity-100 block" : "opacity-0 hidden"
                  }`}
                />
                {(!showRemoteVideo || !isRemoteVideoPlaying) && (
                  <div className="absolute inset-0 w-full h-full flex flex-col items-center justify-center p-2.5 text-center bg-zinc-950">
                    <UserAvatar
                      userId={partnerUid}
                      src={partnerDisplayPhoto}
                      name={partnerDisplayName}
                      className="w-12 h-12 ring-1 ring-white/20 shadow-md mb-1.5"
                    />
                    <span className="text-[11px] font-medium text-white truncate max-w-[95px]">
                      {partnerDisplayName}
                    </span>
                    <span className="text-[10px] font-mono text-emerald-400 mt-0.5">
                      {formattedDuration}
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center p-2.5 text-center bg-zinc-950">
                <UserAvatar
                  userId={partnerUid}
                  src={partnerDisplayPhoto}
                  name={partnerDisplayName}
                  className="w-12 h-12 ring-1 ring-white/20 shadow-md mb-1.5"
                />
                <span className="text-[11px] font-medium text-white truncate max-w-[95px]">
                  {partnerDisplayName}
                </span>
                <span className="text-[10px] font-mono text-emerald-400 mt-0.5">
                  {formattedDuration}
                </span>
              </div>
            )}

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
          id="chat-call-permission-dialog"
          className="fixed inset-0 z-[100001] bg-[#1B4370]/75 backdrop-blur-md flex items-center justify-center p-4"
        >
          <div className="w-full max-w-sm rounded-3xl bg-[#1B4370] border border-white/15 p-6 shadow-2xl text-[#FFFFFF] space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[#133154] border border-white/12 flex items-center justify-center shrink-0">
                {permissionDialog.granted ? (
                  <CheckCircle2 className="w-5 h-5 text-[#C8D4BC]" />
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
                    ? "SwapSkill needs access to your microphone and camera to place or answer video calls."
                    : "SwapSkill needs access to your microphone to place or answer voice calls."}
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
        <CallDebugOverlay id="call-webrtc-debug-overlay" text={callDebugText} />
      )}
    </>
  );

  return createPortal(modalContent, document.body);
}
