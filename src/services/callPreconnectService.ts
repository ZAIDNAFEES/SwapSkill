import { doc, getDoc, Unsubscribe } from "firebase/firestore";
import { auth, db } from "../firebase";
import { CallSignalingData, callSignalingService } from "./callSignalingService";
import { WebRTCService } from "./webrtcService";
import {
  getCanonicalParticipantKey,
  isPlaceholderConversationPreview,
} from "../utils/conversationUtils";
import { isValidCallId } from "../utils/callValidation";
import { logWarn } from "../utils/logger";

export interface PreconnectSession {
  callId: string;
  sessionId: string;
  webrtc: WebRTCService;
  remoteStream: MediaStream | null;
  pendingControlMessages: Array<{ type: string; callId?: string; [key: string]: any }>;
  pcState: RTCPeerConnectionState | null;
  iceState: RTCIceConnectionState | null;
  preAnswerWritten: boolean;
  preAnswerWritePromise: Promise<void> | null;
  answer: { type: "answer"; sdp: string } | null;
  remotePeerEndedEarly: boolean;
  unsubCandidates: Unsubscribe | null;
  cancelled: boolean;
  consumed: boolean;
  startedAtMs: number;
}

const activePreconnects = new Map<string, PreconnectSession>();
const inFlightPreconnects = new Map<string, Promise<PreconnectSession | null>>();
const cancelledPreconnectIds = new Set<string>();

export function isAcceptedConversationForPreconnect(
  data: Record<string, any> | null | undefined
): boolean {
  if (!data || typeof data !== "object") return false;
  if (Array.isArray(data.deletedParticipantIds) && data.deletedParticipantIds.length > 0) {
    return false;
  }
  const reqStatus = String(data.requestStatus || "").toLowerCase();
  if (reqStatus === "pending" || reqStatus === "declined" || reqStatus === "deleted") {
    return false;
  }
  if (data.isRequest === true) {
    return false;
  }
  if (reqStatus === "accepted") {
    return true;
  }
  if (
    !reqStatus &&
    !data.isRequest &&
    typeof data.lastMessageSenderId === "string" &&
    data.lastMessageSenderId.trim().length > 0 &&
    !isPlaceholderConversationPreview(data.lastMessage)
  ) {
    return true;
  }
  return false;
}

export function isOneToOneChatCallEligibleForPreconnect(
  call: Partial<CallSignalingData> | null | undefined
): boolean {
  if (!call) return false;
  const isLiveSwap = Boolean(
    (call as any).isLiveSwap ||
      (call.sessionId && !call.sessionId.startsWith("chat_") && call.skillName && call.skillName !== "Chat Call")
  );
  if (isLiveSwap) return false;
  return Boolean(call.offer && typeof call.offer.sdp === "string" && call.offer.sdp.trim().length > 0);
}

export async function canPreconnectCall(
  call: Partial<CallSignalingData> | null | undefined,
  currentUid?: string | null,
  options?: { cachedChats?: Array<Record<string, any>> | null }
): Promise<boolean> {
  const uid = (currentUid || auth.currentUser?.uid || "").trim();
  const callId = (call?.id || (call as any)?.callId || "").trim();
  if (!call || !uid || !isValidCallId(callId)) return false;
  if (call.receiverId !== uid || !call.callerId || call.callerId === uid) return false;
  if (callSignalingService.isCallTerminated(callId) || callSignalingService.isCallAccepted(callId)) {
    return false;
  }

  const st = String(call.status || "").toLowerCase();
  if (st !== "calling" && st !== "ringing") return false;
  if (!isOneToOneChatCallEligibleForPreconnect(call)) return false;

  const canonicalId = getCanonicalParticipantKey(call.callerId, call.receiverId);
  const explicitConvId = (call.conversationId || "").trim();
  const candidateIds = Array.from(new Set([explicitConvId, canonicalId].filter(Boolean)));

  if (Array.isArray(options?.cachedChats) && options.cachedChats.length > 0) {
    const matched = options.cachedChats.find((chat) => {
      if (!chat) return false;
      if (candidateIds.includes(String(chat.id || ""))) return true;
      const participants = Array.isArray(chat.participantIds) ? chat.participantIds : [];
      return participants.includes(call.callerId!) && participants.includes(call.receiverId!);
    });
    if (matched) {
      return isAcceptedConversationForPreconnect(matched);
    }
  }

  const convCollections = ["conversations", "chats"] as const;
  const snapshots: Array<Record<string, any>> = [];
  for (const convId of candidateIds) {
    for (const coll of convCollections) {
      try {
        const snap = await getDoc(doc(db, coll, convId));
        if (snap.exists()) {
          snapshots.push(snap.data() as Record<string, any>);
        }
      } catch (err) {
        logWarn("call.preconnect.convRead", err);
      }
    }
  }

  if (snapshots.length === 0) {
    return false;
  }
  for (const data of snapshots) {
    const reqStatus = String(data.requestStatus || "").toLowerCase();
    if (reqStatus === "declined" || reqStatus === "deleted" || reqStatus === "pending" || data.isRequest === true) {
      return false;
    }
  }
  return snapshots.some((data) => isAcceptedConversationForPreconnect(data));
}

export async function startCalleePreconnect(
  call: CallSignalingData,
  options?: {
    currentUid?: string | null;
    cachedChats?: Array<Record<string, any>> | null;
    onRemoteBye?: (callId: string) => void;
    webrtcFactory?: () => WebRTCService;
    ensureIceServers?: () => Promise<RTCIceServer[]>;
  }
): Promise<PreconnectSession | null> {
  const callId = (call.id || (call as any).callId || "").trim();
  if (!isValidCallId(callId)) return null;

  const existing = activePreconnects.get(callId);
  if (existing && !existing.cancelled && !existing.consumed) {
    return existing;
  }
  const inFlight = inFlightPreconnects.get(callId);
  if (inFlight) {
    return inFlight;
  }

  cancelledPreconnectIds.delete(callId);

  const runner = (async (): Promise<PreconnectSession | null> => {
    try {
      const eligible = await canPreconnectCall(call, options?.currentUid, {
        cachedChats: options?.cachedChats,
      });
      if (!eligible) {
        console.log(`[Preconnect] Skipping pre-connect for ${callId} (ineligible or request not accepted)`);
        return null;
      }

      if (
        cancelledPreconnectIds.has(callId) ||
        callSignalingService.isCallTerminated(callId) ||
        callSignalingService.isCallAccepted(callId)
      ) {
        return null;
      }

      const iceServers = await (options?.ensureIceServers
        ? options.ensureIceServers()
        : WebRTCService.ensureTurnIceServers());
      if (
        cancelledPreconnectIds.has(callId) ||
        callSignalingService.isCallTerminated(callId) ||
        callSignalingService.isCallAccepted(callId)
      ) {
        return null;
      }

      const session: PreconnectSession = {
        callId,
        sessionId: call.sessionId || callId,
        webrtc: null as unknown as WebRTCService,
        remoteStream: null,
        pendingControlMessages: [],
        pcState: null,
        iceState: null,
        preAnswerWritten: false,
        preAnswerWritePromise: null,
        answer: null,
        remotePeerEndedEarly: false,
        unsubCandidates: null,
        cancelled: false,
        consumed: false,
        startedAtMs: Date.now(),
      };

      const webrtcEvents = {
        onRemoteStream: (stream: MediaStream) => {
          if (session.cancelled || session.consumed) return;
          session.remoteStream = stream;
        },
        onIceCandidate: (candidate: RTCIceCandidate) => {
          if (session.cancelled) return;
          callSignalingService.addCalleeCandidate(callId, candidate);
        },
        onIceGatheringStateChange: (gatheringState: RTCIceGatheringState) => {
          if (session.cancelled) return;
          if (gatheringState === "complete") {
            void callSignalingService.flushIceCandidates("callee", callId);
          }
        },
        onConnectionStateChange: (state: RTCPeerConnectionState) => {
          session.pcState = state;
        },
        onIceConnectionStateChange: (iceState: RTCIceConnectionState) => {
          session.iceState = iceState;
        },
        onControlMessage: (msg: { type: string; callId?: string; [key: string]: any }) => {
          if (session.cancelled || session.consumed) return;
          if (msg.type === "bye" && (!msg.callId || msg.callId === callId)) {
            session.remotePeerEndedEarly = true;
            session.pendingControlMessages.push(msg);
            options?.onRemoteBye?.(callId);
          } else {
            session.pendingControlMessages.push(msg);
          }
        },
      };

      const webrtc = options?.webrtcFactory
        ? options.webrtcFactory()
        : new WebRTCService(webrtcEvents);
      if (options?.webrtcFactory) {
        webrtc.setEvents(webrtcEvents);
      }

      session.webrtc = webrtc;
      activePreconnects.set(callId, session);

      webrtc.initPeerConnection(iceServers, null, {
        enableVideo: call.callType !== "audio",
        isAnswerer: true,
        requireVideoTrack: false,
      });

      session.unsubCandidates = callSignalingService.listenToCallerCandidates(callId, (candidate) => {
        if (!session.cancelled && !session.consumed) {
          webrtc.addIceCandidate(candidate);
        }
      });

      const answer = await webrtc.createAnswer(call.offer!.sdp, {
        requireVideoTrack: false,
        iceGatheringTimeoutMs: 0,
        allowTracklessSendRecv: true,
      });
      session.answer = answer;

      if (
        session.cancelled ||
        cancelledPreconnectIds.has(callId) ||
        callSignalingService.isCallTerminated(callId)
      ) {
        if (!session.consumed) {
          destroyPreconnect(callId, "Cancelled or terminated before preAnswer write");
        }
        return null;
      }

      // If Accept already occurred after PeerConnection/answer creation, keep the ready session alive
      // for immediate reuse without needing to write preAnswer first.
      if (!callSignalingService.isCallAccepted(callId) && !session.consumed) {
        const writePromise = callSignalingService
          .setCallPreAnswer(callId, answer)
          .then(() => {
            session.preAnswerWritten = true;
          })
          .finally(() => {
            if (session.preAnswerWritePromise === writePromise) {
              session.preAnswerWritePromise = null;
            }
          });
        session.preAnswerWritePromise = writePromise;
        await writePromise;
      } else {
        session.preAnswerWritten = true;
      }

      if (
        session.cancelled ||
        cancelledPreconnectIds.has(callId) ||
        callSignalingService.isCallTerminated(callId)
      ) {
        if (!session.consumed) {
          destroyPreconnect(callId, "Cancelled during preAnswer write");
        }
        return null;
      }

      console.log(`[Preconnect] Callee pre-connected while ringing for ${callId} in ${Date.now() - session.startedAtMs}ms`);
      return session;
    } catch (err) {
      logWarn(`call.preconnect.${callId}`, err);
      destroyPreconnect(callId, "Pre-connect error");
      return null;
    } finally {
      inFlightPreconnects.delete(callId);
    }
  })();

  inFlightPreconnects.set(callId, runner);
  return runner;
}

export function consumePreconnectSession(callId: string): PreconnectSession | null {
  const session = activePreconnects.get(callId);
  if (!session) return null;
  const readyForAccept =
    session.preAnswerWritten ||
    (Boolean(session.answer?.sdp) && callSignalingService.isCallAccepted(callId));
  if (session.cancelled || session.consumed || session.remotePeerEndedEarly || !readyForAccept) {
    destroyPreconnect(callId, "Unfinished or cancelled pre-connect fell back to normal flow");
    return null;
  }
  session.consumed = true;
  activePreconnects.delete(callId);
  return session;
}

export async function consumePreconnectSessionAsync(callId: string): Promise<PreconnectSession | null> {
  const inFlight = inFlightPreconnects.get(callId);
  if (inFlight) {
    try {
      await inFlight;
    } catch (err) {
      logWarn(`call.preconnect.awaitInFlight:${callId}`, err);
    }
  }

  const session = activePreconnects.get(callId);
  if (!session) return null;

  if (session.preAnswerWritePromise) {
    try {
      await session.preAnswerWritePromise;
    } catch (err) {
      logWarn(`call.preconnect.awaitWrite:${callId}`, err);
    }
  }

  if (session.cancelled || session.consumed || session.remotePeerEndedEarly || !session.answer?.sdp) {
    destroyPreconnect(callId, "Unfinished or cancelled pre-connect fell back to normal flow");
    return null;
  }

  session.consumed = true;
  activePreconnects.delete(callId);
  return session;
}

export function sendControlByeOnPreconnect(callId: string): boolean {
  const session = activePreconnects.get(callId);
  if (!session || session.cancelled) return false;
  return session.webrtc.sendControlMessage({ type: "bye", callId });
}

export function sendByeAndDestroyPreconnect(callId?: string, _reason?: string): void {
  if (!callId) return;
  cancelledPreconnectIds.add(callId);
  const session = activePreconnects.get(callId);
  if (!session) return;
  activePreconnects.delete(callId);
  session.cancelled = true;
  if (session.unsubCandidates) {
    try {
      session.unsubCandidates();
    } catch (_) {
      // INTENTIONAL: Candidate listener cleanup during preconnect teardown.
    }
    session.unsubCandidates = null;
  }
  if (!session.consumed && session.webrtc) {
    const sentBye = session.webrtc.sendControlMessage({ type: "bye", callId });
    const closeNow = () => {
      try {
        session.webrtc.close();
      } catch (_) {
        // INTENTIONAL: PeerConnection cleanup during preconnect teardown.
      }
    };
    if (sentBye) {
      setTimeout(closeNow, 200);
    } else {
      closeNow();
    }
  }
}

export function destroyPreconnect(callId?: string, _reason?: string): void {
  if (!callId) return;
  cancelledPreconnectIds.add(callId);
  const session = activePreconnects.get(callId);
  if (!session) return;
  activePreconnects.delete(callId);
  session.cancelled = true;
  if (session.unsubCandidates) {
    try {
      session.unsubCandidates();
    } catch (_) {
      // INTENTIONAL: Candidate listener cleanup during preconnect teardown.
    }
    session.unsubCandidates = null;
  }
  if (!session.consumed && session.webrtc) {
    try {
      session.webrtc.close();
    } catch (_) {
      // INTENTIONAL: PeerConnection cleanup during preconnect teardown.
    }
  }
}
