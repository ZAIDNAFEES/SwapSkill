import React, { useEffect, useRef, useState, useCallback } from "react";
import { Video, Phone, PhoneOff, ArrowLeftRight, Camera, CameraOff } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { Capacitor } from "@capacitor/core";
import { UserAvatar } from "./UserAvatar";
import { CallSignalingData, callSignalingService, logCallToConversation } from "../services/callSignalingService";
import { getOrCreateConversation } from "../utils/conversationUtils";
import {
  startIncomingCallRingtone,
  stopIncomingCallRingtone,
  playCallEnded,
  triggerHapticFeedback,
} from "../utils/sound";
import { logWarn } from "../utils/logger";
import { notifyPreviewCameraReleased } from "../services/mobile/permissions";
import {
  startCalleePreconnect,
  destroyPreconnect,
  sendByeAndDestroyPreconnect,
} from "../services/callPreconnectService";

interface IncomingCallPromptProps {
  call: CallSignalingData | null;
  cachedChats?: Array<Record<string, any>> | null;
  onAccept: (call: CallSignalingData, options?: { previewStream?: MediaStream | null }) => void;
  onDecline: (call: CallSignalingData) => void;
  onCallerCancelled?: (call: CallSignalingData) => void;
}

export default function IncomingCallPrompt({
  call,
  cachedChats,
  onAccept,
  onDecline,
  onCallerCancelled,
}: IncomingCallPromptProps) {
  const hapticIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);
  const hasDismissedRef = useRef<boolean>(false);
  const acceptedRef = useRef<boolean>(false);
  const cachedChatsRef = useRef(cachedChats);
  cachedChatsRef.current = cachedChats;
  const onDeclineRef = useRef(onDecline);
  onDeclineRef.current = onDecline;
  const onAcceptRef = useRef(onAccept);
  onAcceptRef.current = onAccept;
  const onCallerCancelledRef = useRef(onCallerCancelled);
  onCallerCancelledRef.current = onCallerCancelled;

  const selfVideoRef = useRef<HTMLVideoElement | null>(null);
  const previewStreamRef = useRef<MediaStream | null>(null);
  const [hasCameraPreview, setHasCameraPreview] = useState<boolean>(false);
  const [isPreviewHidden, setIsPreviewHidden] = useState<boolean>(false);

  const callId = call?.id || (call as any)?.callId;
  const isVoiceCall = call?.callType === "audio";
  const isSwapMeeting = Boolean(
    (call as any)?.isLiveSwap ||
      (call?.sessionId &&
        !call.sessionId.startsWith("chat_") &&
        call?.skillName &&
        call.skillName !== "Chat Call")
  );
  const shouldShowCameraPreview = Boolean(call && callId && !isVoiceCall && !isPreviewHidden);

  const stopCameraPreview = useCallback(() => {
    const stream = previewStreamRef.current;
    previewStreamRef.current = null;
    if (stream) {
      const hadVideoTracks = stream.getVideoTracks().length > 0;
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (_) {
          // INTENTIONAL: Preview media track stop may throw if track already ended.
        }
      });
      if (hadVideoTracks) {
        notifyPreviewCameraReleased();
      }
    }
    if (selfVideoRef.current) {
      try {
        selfVideoRef.current.srcObject = null;
      } catch (_) {
        // INTENTIONAL: Detaching video srcObject during unmount cleanup is best-effort.
      }
    }
    setHasCameraPreview(false);
  }, []);

  // Reset privacy toggle when a new incoming call arrives
  useEffect(() => {
    setIsPreviewHidden(false);
  }, [callId]);

  // Lightweight video-only front camera preview for incoming video & live swap video calls (imo-style)
  useEffect(() => {
    if (!shouldShowCameraPreview) {
      stopCameraPreview();
      return;
    }

    let cancelled = false;

    const startPreview = async () => {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: "user",
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });

        if (cancelled || hasDismissedRef.current) {
          stream.getTracks().forEach((track) => {
            try {
              track.stop();
            } catch (_) {
              // INTENTIONAL: Track cleanup when camera preview cancelled mid-acquire.
            }
          });
          return;
        }

        previewStreamRef.current = stream;
        setHasCameraPreview(true);
        if (selfVideoRef.current) {
          selfVideoRef.current.srcObject = stream;
          selfVideoRef.current.play().catch(() => {
            // INTENTIONAL: Autoplay policy on muted preview is non-fatal.
          });
        }
      } catch (_) {
        if (!cancelled) {
          setHasCameraPreview(false);
        }
      }
    };

    startPreview();

    return () => {
      cancelled = true;
      stopCameraPreview();
    };
  }, [shouldShowCameraPreview, stopCameraPreview]);

  // Re-attach srcObject if video element mounts slightly after stream resolves
  useEffect(() => {
    if (hasCameraPreview && selfVideoRef.current && previewStreamRef.current) {
      if (selfVideoRef.current.srcObject !== previewStreamRef.current) {
        selfVideoRef.current.srcObject = previewStreamRef.current;
      }
      selfVideoRef.current.play().catch(() => {
        // INTENTIONAL: Autoplay policy on muted preview is non-fatal.
      });
    }
  }, [hasCameraPreview, isPreviewHidden]);

  useEffect(() => {
    hasDismissedRef.current = false;
    acceptedRef.current = false;
    const capturedCallId = callId;
    if (!call || !capturedCallId) {
      stopCameraPreview();
      if (hapticIntervalRef.current) clearInterval(hapticIntervalRef.current);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      return;
    }

    if (callSignalingService.isCallTerminated(capturedCallId)) {
      stopCameraPreview();
      stopIncomingCallRingtone(capturedCallId);
      destroyPreconnect(capturedCallId, "Call already terminated");
      hasDismissedRef.current = true;
      (onCallerCancelledRef.current || onDeclineRef.current)(call);
      return;
    }

    console.log(`[TIMING] RING_SHOWN: callId=${capturedCallId} t=${Date.now()}`);
    console.log(`[TIMING] INCOMING_UI_SHOWN: (prompt mounted) callId=${capturedCallId} t=${Date.now()}`);
    console.log(`[IncomingCallPrompt] Initializing incoming call alert for: ${capturedCallId}`);

    const dismissForRemoteCancel = (reasonStatus: string) => {
      if (hasDismissedRef.current) return;
      hasDismissedRef.current = true;
      callSignalingService.markCallTerminated(capturedCallId, call.sessionId);
      destroyPreconnect(capturedCallId, `Remote cancel (${reasonStatus})`);
      stopCameraPreview();
      stopIncomingCallRingtone(capturedCallId);
      if (hapticIntervalRef.current) clearInterval(hapticIntervalRef.current);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      if (onCallerCancelledRef.current) {
        onCallerCancelledRef.current(call);
      } else {
        onDeclineRef.current(call);
      }
    };

    const tryStartPreconnect = (targetCall: CallSignalingData) => {
      if (hasDismissedRef.current || acceptedRef.current) return;
      if (!targetCall?.offer?.sdp) return;
      void startCalleePreconnect(targetCall, {
        currentUid: targetCall.receiverId,
        cachedChats: cachedChatsRef.current,
        onRemoteBye: () => {
          console.log(`[IncomingCallPrompt] Received ctl bye for ${capturedCallId} while ringing`);
          dismissForRemoteCancel("cancelled");
        },
      });
    };

    // Start pre-connect while ringing for eligible 1:1 calls if offer is already attached
    tryStartPreconnect(call);

    // 1. Atomically confirm live device ring (aborts immediately if caller already cut/cancelled)
    callSignalingService.setCallRinging(capturedCallId).then((res) => {
      if (hasDismissedRef.current) return;
      if (!res.ringing && (res.status === "ended" || res.status === "cancelled" || res.status === "rejected" || res.status === "missed" || res.status === "not_found")) {
        console.log(`[IncomingCallPrompt] Dismissing ${capturedCallId} immediately: call already ${res.status}`);
        dismissForRemoteCancel(String(res.status));
      }
    }).catch((err) => {
      logWarn("call.signaling.setRinging", err);
    });

    // 2. Play polyphonic ringtone scoped to this exact callId
    startIncomingCallRingtone(capturedCallId, capturedCallId);

    // 3. On non-Android platforms, trigger periodic JS haptic pulse (Android uses native synchronized phrase vibration)
    if (Capacitor.getPlatform() !== "android") {
      triggerHapticFeedback("pattern", [120, 80, 120]);
      hapticIntervalRef.current = setInterval(() => {
        triggerHapticFeedback("pattern", [120, 80, 120]);
      }, 2400);
    }

    const persistIncomingOutcome = (status: "missed" | "unanswered" | "declined") => {
      const resolvedCallId = call.id || (call as any).callId;
      if (!resolvedCallId || !call.callerId || !call.receiverId) return;
      void (async () => {
        try {
          let targetConvId = call.conversationId;
          if (!targetConvId) {
            const res = await getOrCreateConversation(call.receiverId, call.callerId, undefined, undefined, { createIfMissing: true });
            targetConvId = res.chatId;
          }
          if (targetConvId) {
            await logCallToConversation({
              conversationId: targetConvId,
              callId: resolvedCallId,
              callType: call.callType || "video",
              status,
              durationSeconds: 0,
              callerId: call.callerId,
              callerName: call.callerName,
              receiverId: call.receiverId,
              receiverName: call.receiverName,
              currentUserId: call.receiverId,
            });
          }
        } catch (err) {
          logWarn("call.history.incoming", err);
        }
      })();
    };

    // 4. Listen to the call document for remote cancel and late offer SDP
    const unsubscribe = callSignalingService.listenToCall(capturedCallId, (updated) => {
      if (hasDismissedRef.current) return;
      const st = (updated?.status || "") as string;
      if (!updated || st === "ended" || st === "rejected" || st === "cancelled" || st === "missed" || st === "busy") {
        console.log(`[IncomingCallPrompt] Call ${capturedCallId} was ended/cancelled remotely (status=${st || "missing"})`);
        if (updated) {
          playCallEnded(`call_ended_${capturedCallId}`);
        }
        if (st === "cancelled" || st === "missed" || st === "ended") {
          persistIncomingOutcome(st === "missed" ? "missed" : "unanswered");
        }
        dismissForRemoteCancel(st || "missing");
        return;
      }
      if ((st === "calling" || st === "ringing") && updated.offer?.sdp) {
        tryStartPreconnect({ ...call, ...updated, id: updated.id || capturedCallId });
      }
    });

    // 5. Auto-timeout after 35 seconds of ringing
    timeoutRef.current = setTimeout(() => {
      if (hasDismissedRef.current) return;
      hasDismissedRef.current = true;
      console.log(`[IncomingCallPrompt] Call ${capturedCallId} timed out without answer`);
      callSignalingService.markCallTerminated(capturedCallId, call.sessionId);
      sendByeAndDestroyPreconnect(capturedCallId, "Missed call timeout");
      stopCameraPreview();
      stopIncomingCallRingtone(capturedCallId);
      if (hapticIntervalRef.current) clearInterval(hapticIntervalRef.current);
      callSignalingService.markCallMissed(capturedCallId, "Missed call (timed out)", call.sessionId, call.callerId);
      persistIncomingOutcome("missed");
      if (onCallerCancelledRef.current) {
        onCallerCancelledRef.current(call);
      } else {
        onDeclineRef.current(call);
      }
    }, 35000);

    return () => {
      const wasAcceptedThroughAnyPath =
        acceptedRef.current || callSignalingService.isCallAccepted(capturedCallId);
      if (!wasAcceptedThroughAnyPath) {
        destroyPreconnect(capturedCallId, "Prompt unmounted before accept");
      }
      stopCameraPreview();
      stopIncomingCallRingtone(capturedCallId);
      unsubscribe();
      if (hapticIntervalRef.current) clearInterval(hapticIntervalRef.current);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, [callId, stopCameraPreview]);

  if (!call) return null;

  const handleAccept = () => {
    if (hasDismissedRef.current) return;
    hasDismissedRef.current = true;
    acceptedRef.current = true;
    console.log(`[TIMING] ACCEPT_TAPPED: callId=${callId || "unknown"} t=${Date.now()}`);

    let handedOffPreviewStream: MediaStream | null = null;
    if (!isSwapMeeting && previewStreamRef.current && previewStreamRef.current.active) {
      handedOffPreviewStream = previewStreamRef.current;
      previewStreamRef.current = null;
      if (selfVideoRef.current) {
        try {
          selfVideoRef.current.srcObject = null;
        } catch (_) {
          // INTENTIONAL: Detaching handed-off preview srcObject is best-effort.
        }
      }
      setHasCameraPreview(false);
    } else {
      // Release preview camera BEFORE call modal opens WebRTC getUserMedia
      stopCameraPreview();
    }

    if (callId) {
      stopIncomingCallRingtone(callId);
    }
    if (hapticIntervalRef.current) clearInterval(hapticIntervalRef.current);
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    onAccept(call, handedOffPreviewStream ? { previewStream: handedOffPreviewStream } : undefined);
  };

  const handleDecline = () => {
    if (hasDismissedRef.current) return;
    hasDismissedRef.current = true;
    stopCameraPreview();
    const targetId = call.id || (call as any).callId;
    if (targetId) {
      callSignalingService.markCallTerminated(targetId, call.sessionId);
      sendByeAndDestroyPreconnect(targetId, "Declined by user");
      stopIncomingCallRingtone(targetId);
    }
    if (hapticIntervalRef.current) clearInterval(hapticIntervalRef.current);
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    if (targetId) {
      callSignalingService.rejectCall(targetId, "Declined by user", call.sessionId, call.callerId);
      playCallEnded(`call_ended_${targetId}`);
      void (async () => {
        try {
          let targetConvId = call.conversationId;
          if (!targetConvId && call.receiverId && call.callerId) {
            const res = await getOrCreateConversation(call.receiverId, call.callerId, undefined, undefined, { createIfMissing: true });
            targetConvId = res.chatId;
          }
          if (targetConvId) {
            await logCallToConversation({
              conversationId: targetConvId,
              callId: targetId,
              callType: call.callType || "video",
              status: "declined",
              durationSeconds: 0,
              callerId: call.callerId,
              callerName: call.callerName,
              receiverId: call.receiverId,
              receiverName: call.receiverName,
              currentUserId: call.receiverId,
            });
          }
        } catch (err) {
          logWarn("call.history.declined", err);
        }
      })();
    }
    onDecline(call);
  };

  const showLiveSelfBackdrop = !isVoiceCall && hasCameraPreview && !isPreviewHidden;
  const skillLabel =
    call.skillName && call.skillName !== "Chat Call" && call.skillName !== "Skill Swap"
      ? call.skillName
      : "Live Skill Swap";

  return (
    <AnimatePresence>
      <div
        id="swapskill-incoming-call-overlay"
        className="fixed inset-0 z-[100000] pointer-events-auto flex flex-col items-center justify-between overflow-hidden bg-[#1B4370] select-none font-sans"
      >
        {/* Fullscreen Self-Camera Preview for Incoming Video & Live Swap Video Calls (imo-style) */}
        {!isVoiceCall && (
          <video
            ref={selfVideoRef}
            autoPlay
            playsInline
            muted
            className={`absolute inset-0 w-full h-full object-cover -scale-x-100 transition-opacity duration-300 ${
              showLiveSelfBackdrop ? "opacity-100" : "opacity-0 pointer-events-none"
            }`}
          />
        )}

        {/* Measured Readability Scrims */}
        {showLiveSelfBackdrop ? (
          <>
            <div className="absolute inset-0 bg-gradient-to-b from-black/75 via-black/15 to-black/85 pointer-events-none" />
            {isSwapMeeting && (
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(37,99,235,0.28),transparent_55%)] pointer-events-none" />
            )}
          </>
        ) : (
          <div
            className={`absolute inset-0 pointer-events-none ${
              isSwapMeeting
                ? "bg-gradient-to-b from-[#235287] via-[#1B4370] to-[#0B1120]"
                : "bg-gradient-to-b from-[#235287]/98 via-[#1B4370]/98 to-[#0B1120]"
            }`}
          />
        )}

        {/* Foreground Content */}
        <div className="relative z-10 w-full h-full flex flex-col items-center justify-between p-6 pt-[calc(env(safe-area-inset-top,0px)+28px)] pb-[calc(env(safe-area-inset-bottom,0px)+36px)]">
          {/* Top Header */}
          <motion.div
            initial={{ opacity: 0, y: -16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25 }}
            className="w-full max-w-md flex flex-col items-center gap-3 text-center relative"
          >
            {/* Optional Preview On/Off Toggle on Video Calls */}
            {!isVoiceCall && (hasCameraPreview || isPreviewHidden) && (
              <button
                type="button"
                onClick={() => setIsPreviewHidden((prev) => !prev)}
                className="absolute right-0 top-0 w-9 h-9 rounded-full bg-black/45 hover:bg-black/65 border border-white/15 text-white/90 flex items-center justify-center backdrop-blur-md transition cursor-pointer"
                title={isPreviewHidden ? "Show camera preview" : "Hide camera preview"}
                aria-label={isPreviewHidden ? "Show camera preview" : "Hide camera preview"}
              >
                {isPreviewHidden ? <CameraOff size={16} /> : <Camera size={16} />}
              </button>
            )}

            {/* Top Call Type Label */}
            {isSwapMeeting ? (
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#1B4370]/90 border border-[#A88348]/45 text-[11px] font-bold tracking-[0.08em] uppercase text-[#E8D5B5] backdrop-blur-md shadow-sm">
                <ArrowLeftRight size={13} />
                <span>Live Swap Meeting</span>
              </div>
            ) : (
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-black/45 border border-emerald-400/35 text-[11px] font-bold tracking-[0.08em] uppercase text-emerald-400 backdrop-blur-md">
                {isVoiceCall ? <Phone size={13} /> : <Video size={13} />}
                <span>{isVoiceCall ? "Incoming Voice Call" : "Incoming Video Call"}</span>
              </div>
            )}

            {/* When live self-camera is active, keep caller info compact in the upper region so face preview stays unobstructed */}
            {showLiveSelfBackdrop && (
              <div className="flex flex-col items-center mt-2">
                <div
                  className={`w-20 h-20 rounded-full overflow-hidden shadow-[0_12px_32px_rgba(0,0,0,0.65)] bg-slate-900 ${
                    isSwapMeeting
                      ? "ring-2 ring-[#E8D5B5]/90"
                      : "ring-2 ring-white/40"
                  }`}
                >
                  <UserAvatar
                    userId={call.callerId}
                    src={call.callerPhoto}
                    name={call.callerName}
                    className="w-full h-full"
                  />
                </div>

                <h2 className="font-display text-2xl font-bold text-white mt-3.5 tracking-tight drop-shadow-md">
                  {call.callerName || "Swap Partner"}
                </h2>

                {isSwapMeeting ? (
                  <p className="text-sm font-semibold text-[#FFFFFF] mt-1 drop-shadow">
                    Swap Session • {skillLabel}
                  </p>
                ) : (
                  <p className="text-sm text-white/80 font-medium mt-0.5 drop-shadow">
                    SwapSkill Video Call
                  </p>
                )}

                <p className="text-xs text-white/70 mt-1 drop-shadow">Ringing…</p>
              </div>
            )}
          </motion.div>

          {/* Center Caller Lockup when Voice Call OR when Camera Preview is off/unavailable */}
          {!showLiveSelfBackdrop && (
            <motion.div
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.35, delay: 0.05 }}
              className="flex flex-col items-center text-center my-auto relative"
            >
              <div
                className={`absolute w-48 h-48 sm:w-56 sm:h-56 rounded-full border animate-ping pointer-events-none ${
                  isSwapMeeting ? "border-white/25" : "border-emerald-500/20"
                }`}
                style={{ animationDuration: "2.8s" }}
              />
              <div
                className={`absolute w-40 h-40 sm:w-48 sm:h-48 rounded-full border animate-pulse pointer-events-none ${
                  isSwapMeeting ? "border-white/20" : "border-emerald-500/25"
                }`}
                style={{ animationDuration: "2s" }}
              />

              <div
                className={`w-32 h-32 sm:w-36 sm:h-36 rounded-full overflow-hidden shadow-[0_16px_40px_rgba(0,0,0,0.8)] relative z-10 bg-zinc-900 ${
                  isSwapMeeting ? "ring-4 ring-white/60" : "ring-4 ring-white/15"
                }`}
              >
                <UserAvatar
                  userId={call.callerId}
                  src={call.callerPhoto}
                  name={call.callerName}
                  className="w-full h-full"
                />
              </div>

              <h2 className="font-display text-2xl sm:text-3xl font-bold text-white mt-6 tracking-tight">
                {call.callerName || "Swap Partner"}
              </h2>

              {isSwapMeeting ? (
                <>
                  <p className="text-sm sm:text-base text-[#FFFFFF] font-semibold mt-1.5">
                    Swap Session • {skillLabel}
                  </p>
                  <p className="text-xs text-zinc-400 mt-1.5">
                    {isVoiceCall ? "Live Audio Swap • Ringing…" : "Live Video Swap • Ringing…"}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm text-zinc-400 font-medium mt-1">
                    {isVoiceCall ? "SwapSkill Voice Call" : "SwapSkill Video Call"}
                  </p>
                  <p className="text-xs text-zinc-500 mt-1.5">Ringing…</p>
                </>
              )}
            </motion.div>
          )}

          {/* Bottom Actions */}
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, delay: 0.1 }}
            className="w-full max-w-xs flex flex-col items-center gap-5"
          >
            {showLiveSelfBackdrop && (
              <p className="text-[11.5px] font-medium text-white/75 px-3 py-1 rounded-full bg-black/40 backdrop-blur-md border border-white/10">
                Only visible to you until you {isSwapMeeting ? "join" : "answer"}
              </p>
            )}

            <div className="w-full flex items-center justify-around gap-8">
              {/* Decline Button */}
              <div className="flex flex-col items-center gap-2.5">
                <button
                  id="decline-incoming-call-btn"
                  type="button"
                  onClick={handleDecline}
                  className="w-16 h-16 rounded-full bg-rose-600 hover:bg-rose-500 active:bg-rose-700 text-white flex items-center justify-center shadow-lg shadow-rose-600/40 ring-4 ring-rose-500/20 cursor-pointer transition-transform active:scale-90"
                  title="Decline"
                  aria-label="Decline Call"
                >
                  <PhoneOff size={24} />
                </button>
                <span className="text-xs font-medium text-white/80">Decline</span>
              </div>

              {/* Accept / Join Swap Button */}
              <div className="flex flex-col items-center gap-2.5">
                <button
                  id="accept-incoming-call-btn"
                  type="button"
                  onClick={handleAccept}
                  className={`w-16 h-16 rounded-full flex items-center justify-center cursor-pointer transition-transform active:scale-90 shadow-xl ${
                    isSwapMeeting
                      ? "bg-[#A88348] hover:bg-[#8C6D3A] text-white shadow-[#A88348]/35 ring-4 ring-[#E8D5B5]/30"
                      : "bg-emerald-500 hover:bg-emerald-400 active:bg-emerald-600 text-white shadow-emerald-500/50 ring-4 ring-emerald-400/25"
                  }`}
                  title={isSwapMeeting ? "Join Swap" : "Accept"}
                  aria-label={isSwapMeeting ? "Join Swap Meeting" : "Accept Call"}
                >
                  {isVoiceCall ? <Phone size={24} /> : <Video size={24} />}
                </button>
                <span
                  className={`text-xs font-semibold ${
                    isSwapMeeting ? "text-[#E8D5B5]" : "text-emerald-400"
                  }`}
                >
                  {isSwapMeeting ? "Join Swap" : "Accept"}
                </span>
              </div>
            </div>
          </motion.div>
        </div>
      </div>
    </AnimatePresence>
  );
}
