/**
 * WebRTC Firestore Signaling Service
 * 
 * Handles real-time SDP Offer/Answer exchanges, ICE Candidate trickling,
 * call state synchronization, and connection lifecycle across Web and Android APK.
 */

import { logWarn } from "../utils/logger";
import {
  collection,
  doc,
  setDoc,
  updateDoc,
  getDoc,
  getDocs,
  addDoc,
  writeBatch,
  onSnapshot,
  query,
  where,
  limit,
  runTransaction,
  serverTimestamp,
  Unsubscribe,
} from "firebase/firestore";
import { db, auth } from "../firebase";
import { getApiUrl } from "../utils/apiConfig";
import { stopIncomingCallRingtone } from "../utils/sound";
import { dispatchPushNotification } from "../utils/pushDispatch";
import {
  canTransitionCallStatus,
  isConnectedCallStatus,
  isTerminalCallStatus,
  isValidCallId,
  parseCallTimestampMs,
  validateIncomingCallEvent,
} from "../utils/callValidation";
import { verifyCallEligibility } from "../utils/conversationUtils";

export type CallStatus =
  | "calling"
  | "accepting"
  | "ringing"
  | "connecting"
  | "connected"
  | "rejected"
  | "ended"
  | "busy"
  | "missed";

export type SessionLifecycleState =
  | "IDLE"
  | "CALLING"
  | "RINGING"
  | "CONNECTING"
  | "CONNECTED"
  | "ENDING"
  | "TERMINATED";

export interface CallSignalingData {
  id: string;
  sessionId: string;
  conversationId?: string;
  callerId: string;
  callerName: string;
  callerPhoto?: string;
  receiverId: string;
  receiverName: string;
  receiverPhoto?: string;
  status: CallStatus;
  callType: "video" | "audio";
  offer?: {
    type: "offer";
    sdp: string;
  };
  preAnswer?: {
    type: "answer";
    sdp: string;
  } | null;
  answer?: {
    type: "answer";
    sdp: string;
  };
  createdAt?: any;
  acceptedAt?: any;
  connectedAt?: any;
  endedAt?: any;
  endReason?: string;
  iceRestartRequestedAt?: number;
  skillName?: string;
  durationSeconds?: number;
  isScreenSharing?: boolean;
  screenSharingUid?: string | null;
  screenSharingName?: string | null;
  screenSharingUpdatedAt?: any;
  latestReaction?: {
    id: string;
    emoji: string;
    senderId: string;
    senderName: string;
    timestamp: any;
  } | null;
  raisedHand?: {
    userId: string;
    userName: string;
    isRaised: boolean;
    timestamp: any;
  } | null;
  laserPointer?: {
    x: number;
    y: number;
    userId: string;
    timestamp: any;
  } | null;
}

export interface IceCandidatePayload {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  usernameFragment?: string | null;
  createdAt: number;
}

export interface CallSignalingDebugStats {
  callerWriteOk: number;
  callerWriteFail: number;
  callerLastWriteErr: string | null;
  calleeWriteOk: number;
  calleeWriteFail: number;
  calleeLastWriteErr: string | null;
  heardCallerCount: number;
  heardCalleeCount: number;
  lastListenCallerErr: string | null;
  lastListenCalleeErr: string | null;
}

const ICE_WRITE_RETRY_DELAYS_MS = [300, 800, 1500] as const;
const ICE_LISTEN_RETRY_DELAYS_MS = [300, 800, 1500, 3000] as const;

export const PRESENCE_ACTIVE_STALE_MS = 4 * 60 * 1000;
export const PRESENCE_WAITING_STALE_MS = 90 * 1000;

export function isPartnerPresenceBusy(
  data: any,
  expectedContext?: {
    sessionId?: string | null;
    currentUserId?: string | null;
    callId?: string | null;
  }
): boolean {
  if (!data || data?.inCall !== true) return false;

  const updatedMs = Number(data?.inCallUpdatedAt || 0);
  // Stale protection: any active-call presence without a fresh heartbeat (>4m) or without a timestamp is stale
  if (!updatedMs || Date.now() - updatedMs > PRESENCE_ACTIVE_STALE_MS) {
    return false;
  }

  if (expectedContext) {
    if (expectedContext.sessionId && data?.inCallSessionId === expectedContext.sessionId) {
      return false;
    }
    if (expectedContext.callId && data?.inCallId === expectedContext.callId) {
      return false;
    }
    // Never falsely block when the partner's last/glare call was with the caller themselves
    if (
      expectedContext.currentUserId &&
      data?.inCallPartnerUid &&
      data.inCallPartnerUid === expectedContext.currentUserId
    ) {
      return false;
    }
  }

  if (data?.inCallState === "waiting") {
    if (!data?.inCallId && (Date.now() - updatedMs > PRESENCE_WAITING_STALE_MS || data?.status === "offline")) {
      return false;
    }
    if (
      expectedContext?.currentUserId &&
      (!data?.inCallPartnerUid || data.inCallPartnerUid === expectedContext.currentUserId)
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Returns a clean deterministic signaling call document ID for a Swap Session.
 */
export function getCallDocId(sessionId: string): string {
  const cleanId = (sessionId || "").replace(/[^a-zA-Z0-9_-]/g, "");
  return `call_${cleanId}`;
}

/**
 * Generates a globally unique call ID for every new WebRTC call.
 * Avoids reusing deterministic session IDs to prevent stale SDP / ICE candidate collisions.
 */
export function generateUniqueCallId(prefix?: string): string {
  const cleanId = (prefix || "call").replace(/[^a-zA-Z0-9_-]/g, "");
  const randomSuffix = Math.random().toString(36).substring(2, 9);
  const perfNow = typeof performance !== "undefined" ? Math.floor(performance.now() * 1000) % 10000 : Math.floor(Math.random() * 10000);
  return `call_${cleanId}_${Date.now()}_${perfNow}_${randomSuffix}`;
}

/**
 * Generates a globally unique session ID for every new call attempt.
 * Never reuse a terminated sessionId across repeated calls.
 */
export function generateUniqueSessionId(prefix?: string): string {
  const cleanId = (prefix || "sess").replace(/[^a-zA-Z0-9_-]/g, "");
  const randomSuffix = Math.random().toString(36).substring(2, 9);
  const perfNow = typeof performance !== "undefined" ? Math.floor(performance.now() * 1000) % 10000 : Math.floor(Math.random() * 10000);
  return `sess_${cleanId}_${Date.now()}_${perfNow}_${randomSuffix}`;
}

export function isBusyCallOutcome(data?: Partial<CallSignalingData> | null): boolean {
  if (!data) return false;
  const st = String(data.status || "").toLowerCase();
  const reason = String(data.endReason || "").toLowerCase();
  return st === "busy" || reason === "user_busy" || reason === "busy";
}

export function resolveMutualGlare(
  myUid: string,
  partnerUid: string,
  isMyCallConnected: boolean = false
): "busy" | "keep_outgoing" | "switch_to_incoming" {
  if (isMyCallConnected) return "busy";
  if (!myUid || !partnerUid) return "keep_outgoing";
  return myUid < partnerUid ? "keep_outgoing" : "switch_to_incoming";
}

export function isFirestoreQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return typeof err === "string" && /quota.*exceeded|free daily read units|resource-exhausted/i.test(err);
  }
  const code = String((err as any).code || "").toLowerCase();
  const msg = String((err as any).message || "");
  return (
    code === "resource-exhausted" ||
    code.endsWith("/resource-exhausted") ||
    /quota.*exceeded|free daily read units/i.test(msg)
  );
}

export class CallSignalingService {
  private activeCallId: string | null = null;
  private activeSessionId: string | null = null;
  private activePartnerUid: string | null = null;
  private activeIsCaller = false;
  private activeIsConnected = false;
  private inCallCount = 0;
  private handledCallIds = new Set<string>();
  private notifiedCallIds = new Set<string>();
  private endedCallIds = new Set<string>();
  private acceptedCallIds = new Set<string>();
  private terminatedSessionIds = new Set<string>();
  private sessionLifecycleStates = new Map<string, SessionLifecycleState>();
  private activeCallListeners = new Map<string, Set<Unsubscribe>>();
  private handledFingerprints = new Set<string>();
  private activeIncomingUnsubscribe: Unsubscribe | null = null;
  private lastListeningUserId: string | null = null;
  private callParticipantCache = new Map<string, { callerId: string; receiverId: string }>();
  private inFlightInitiations = new Map<string, Promise<void>>();
  private createdCallDocs = new Set<string>();
  private endedFirestoreWriteIds = new Set<string>();
  private markedConnectedIds = new Set<string>();
  private callerCandCounts = new Map<string, number>();
  private calleeCandCounts = new Map<string, number>();
  private callerLocalHostCounts = new Map<string, number>();
  private calleeLocalHostCounts = new Map<string, number>();
  private callerSrflxCounts = new Map<string, number>();
  private calleeSrflxCounts = new Map<string, number>();
  private callerIceRelayCounts = new Map<string, number>();
  private calleeIceRelayCounts = new Map<string, number>();
  private callerIceGenerations = new Map<string, number>();
  private calleeIceGenerations = new Map<string, number>();
  private seenIceSignatures = new Map<string, Set<string>>();
  private signalingDebugStats = new Map<string, CallSignalingDebugStats>();
  private callDocCreatedWaiters = new Map<string, Array<() => void>>();
  private inFlightIceFlushes = new Map<string, Promise<void>>();
  private firestoreOps = {
    addDoc,
    doc,
    writeBatch,
    onSnapshot,
  };
  private inCallPresenceSeq = new Map<string, number>();
  private inCallPresenceQueues = new Map<string, Promise<void>>();
  private iceFlushQueues = new Map<
    string,
    {
      role: "caller" | "callee";
      callId: string;
      items: IceCandidatePayload[];
      timer: ReturnType<typeof setTimeout> | null;
    }
  >();

  public setFirestoreOpsForTests(
    overrides?: Partial<{
      addDoc: typeof addDoc;
      doc: typeof doc;
      writeBatch: typeof writeBatch;
      onSnapshot: typeof onSnapshot;
    }>
  ): void {
    this.firestoreOps = {
      addDoc,
      doc,
      writeBatch,
      onSnapshot,
      ...(overrides || {}),
    };
  }

  private isUnroutableLocalHostCandidate(candStr: string): boolean {
    const parts = candStr.trim().split(/\s+/);
    const ip = (parts[4] || "").toLowerCase();
    return ip.endsWith(".local") || ip.startsWith("fe80:") || ip.startsWith("169.254.");
  }

  private getIcePriorityRank(candStr?: string): number {
    if (!candStr) return 99;
    const lower = candStr.toLowerCase();
    if (lower.includes("typ host")) {
      if (/\stcp\s/.test(lower)) return 5;
      return this.isUnroutableLocalHostCandidate(candStr) ? 4 : 0;
    }
    if (lower.includes("typ srflx") || lower.includes("typ prflx")) {
      return 1;
    }
    if (lower.includes("typ relay")) {
      return /\stcp\s/.test(lower) ? 3 : 2;
    }
    return 6;
  }

  public getIceSignature(
    candStr: string,
    sdpMLineIndex?: number | null,
    usernameFragment?: string | null,
    iceGeneration?: number
  ): string {
    const trimmed = candStr.trim();
    const parts = trimmed.split(/\s+/);
    const ufragMatch = /\bufrag\s+(\S+)/i.exec(trimmed);
    const genMatch = /\bgeneration\s+(\S+)/i.exec(trimmed);
    const ufrag = (usernameFragment || ufragMatch?.[1] || "").trim();
    const generation = (genMatch?.[1] || "").trim();
    const genPrefix = typeof iceGeneration === "number" && iceGeneration > 0 ? `g${iceGeneration}|` : "";

    // Standard SDP candidate format: candidate:<foundation> <component> <protocol> <priority> <ip> <port> typ <type> ...
    if (parts.length >= 8) {
      const protocol = (parts[2] || "").toLowerCase();
      const ip = parts[4] || "";
      const port = parts[5] || "";
      const typ = (parts[7] || "").toLowerCase();
      return `${genPrefix}${ufrag}|${generation}|${typ}|${protocol}|${ip}|${port}|${sdpMLineIndex ?? 0}`;
    }
    return `${genPrefix}${ufrag}|${generation}|${trimmed}|${sdpMLineIndex ?? 0}`;
  }

  private getOrCreateCallDebugStats(callId: string): CallSignalingDebugStats {
    let stats = this.signalingDebugStats.get(callId);
    if (!stats) {
      stats = {
        callerWriteOk: 0,
        callerWriteFail: 0,
        callerLastWriteErr: null,
        calleeWriteOk: 0,
        calleeWriteFail: 0,
        calleeLastWriteErr: null,
        heardCallerCount: 0,
        heardCalleeCount: 0,
        lastListenCallerErr: null,
        lastListenCalleeErr: null,
      };
      this.signalingDebugStats.set(callId, stats);
    }
    return stats;
  }

  public getCallSignalingDebugStats(callId?: string | null): CallSignalingDebugStats {
    if (!callId) {
      return {
        callerWriteOk: 0,
        callerWriteFail: 0,
        callerLastWriteErr: null,
        calleeWriteOk: 0,
        calleeWriteFail: 0,
        calleeLastWriteErr: null,
        heardCallerCount: 0,
        heardCalleeCount: 0,
        lastListenCallerErr: null,
        lastListenCalleeErr: null,
      };
    }
    return { ...this.getOrCreateCallDebugStats(callId) };
  }

  private formatSignalingError(err: any): string {
    const code = typeof err?.code === "string" && err.code ? err.code : "";
    const msg = typeof err?.message === "string" && err.message ? err.message : String(err || "unknown");
    if (code && !msg.includes(code)) {
      return `${code}: ${msg}`;
    }
    return code || msg;
  }

  private notifyCallDocCreatedWaiters(callId: string): void {
    const waiters = this.callDocCreatedWaiters.get(callId);
    if (!waiters || waiters.length === 0) return;
    this.callDocCreatedWaiters.delete(callId);
    waiters.forEach((cb) => {
      try {
        cb();
      } catch (err) {
        logWarn("call.signaling.callback", err);
      }
    });
  }

  private clearIceBuffersForCall(callId?: string): void {
    if (!callId) return;
    (["caller", "callee"] as const).forEach((role) => {
      const qKey = `${role}:${callId}`;
      const entry = this.iceFlushQueues.get(qKey);
      if (entry?.timer) {
        clearTimeout(entry.timer);
      }
      this.iceFlushQueues.delete(qKey);
      this.seenIceSignatures.delete(qKey);
    });
    this.notifyCallDocCreatedWaiters(callId);
    this.callerCandCounts.delete(callId);
    this.calleeCandCounts.delete(callId);
    this.callerLocalHostCounts.delete(callId);
    this.calleeLocalHostCounts.delete(callId);
    this.callerSrflxCounts.delete(callId);
    this.calleeSrflxCounts.delete(callId);
    this.callerIceRelayCounts.delete(callId);
    this.calleeIceRelayCounts.delete(callId);
    this.callerIceGenerations.delete(callId);
    this.calleeIceGenerations.delete(callId);
    this.signalingDebugStats.delete(callId);
  }

  private async writeIceItemsWithRetry(
    callId: string,
    role: "caller" | "callee",
    items: IceCandidatePayload[],
    attempt: number = 0
  ): Promise<void> {
    if (items.length === 0 || this.isCallTerminated(callId)) return;

    const colName = role === "caller" ? "callerCandidates" : "calleeCandidates";
    const candidatesCol = collection(db, "calls", callId, colName);
    const candTypeList = items
      .map((i) => (/\styp\s+([a-z0-9_]+)/i.exec(i.candidate)?.[1] || "unknown").toLowerCase())
      .join(",");
    const stats = this.getOrCreateCallDebugStats(callId);

    try {
      if (items.length === 1) {
        await this.firestoreOps.addDoc(candidatesCol, items[0]);
        if (role === "caller") {
          stats.callerWriteOk += 1;
          stats.callerLastWriteErr = null;
        } else {
          stats.calleeWriteOk += 1;
          stats.calleeLastWriteErr = null;
        }
        console.log(`[SIGNALING] ${role.toUpperCase()}_ICE_SENT (1)`);
        console.log(`[WEBRTC] Candidate sent (${role}, type=${candTypeList})`);
        return;
      }

      const batch = this.firestoreOps.writeBatch(db);
      for (const payload of items) {
        const newDocRef = this.firestoreOps.doc(candidatesCol);
        batch.set(newDocRef, payload);
      }
      await batch.commit();
      if (role === "caller") {
        stats.callerWriteOk += items.length;
        stats.callerLastWriteErr = null;
      } else {
        stats.calleeWriteOk += items.length;
        stats.calleeLastWriteErr = null;
      }
      console.log(`[SIGNALING] ${role.toUpperCase()}_ICE_BATCH_SENT (${items.length})`);
      console.log(`[WEBRTC] Candidate batch sent (${role}, count=${items.length}, types=[${candTypeList}])`);
    } catch (err: any) {
      const formattedErr = this.formatSignalingError(err);
      const shortErr = String(err?.code || err?.message || err || "err").slice(0, 64);
      if (role === "caller") {
        stats.callerLastWriteErr = shortErr;
      } else {
        stats.calleeLastWriteErr = shortErr;
      }
      console.error(
        `[SIGNALING] Failed to write ${role} ICE candidate(s) (operation=create, path=calls/${callId}/${colName}, attempt=${attempt + 1}/${ICE_WRITE_RETRY_DELAYS_MS.length + 1}, count=${items.length}, err=${formattedErr}):`,
        { code: String(err?.code || err?.name || "unknown") }
      );

      if (attempt < ICE_WRITE_RETRY_DELAYS_MS.length && !this.isCallTerminated(callId)) {
        const delayMs = ICE_WRITE_RETRY_DELAYS_MS[attempt];
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        if (!this.isCallTerminated(callId)) {
          return this.writeIceItemsWithRetry(callId, role, items, attempt + 1);
        }
        return;
      }

      if (role === "caller") {
        stats.callerWriteFail += items.length;
      } else {
        stats.calleeWriteFail += items.length;
      }
    }
  }

  private flushIceQueue(queueKey: string): Promise<void> {
    const entry = this.iceFlushQueues.get(queueKey);
    if (!entry) return this.inFlightIceFlushes.get(queueKey) || Promise.resolve();
    // Wait until calls/{callId} exists in Firestore before flushing caller candidates
    // (firestore.rules requires exists(/databases/$(database)/documents/calls/$(callId))).
    if (entry.role === "caller" && !this.createdCallDocs.has(entry.callId)) {
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      return this.inFlightIceFlushes.get(queueKey) || Promise.resolve();
    }
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    const items = entry.items.splice(0, entry.items.length);
    this.iceFlushQueues.delete(queueKey);

    if (items.length === 0 || this.isCallTerminated(entry.callId)) {
      return this.inFlightIceFlushes.get(queueKey) || Promise.resolve();
    }

    const prev = this.inFlightIceFlushes.get(queueKey) || Promise.resolve();
    const run = prev
      .catch(() => {
        // INTENTIONAL: Keep per-call ICE flush queue chain alive across transient errors.
      })
      .then(() => this.writeIceItemsWithRetry(entry.callId, entry.role, items, 0))
      .finally(() => {
        if (this.inFlightIceFlushes.get(queueKey) === run) {
          this.inFlightIceFlushes.delete(queueKey);
        }
      });
    this.inFlightIceFlushes.set(queueKey, run);
    return run;
  }

  private enqueueIceCandidate(role: "caller" | "callee", callId: string, candidate: RTCIceCandidate): void {
    if (!candidate || !candidate.candidate) return;
    const candStr = candidate.candidate.trim();
    const candTyp = (/\styp\s+([a-z0-9_]+)/i.exec(candStr)?.[1] || "unknown").toLowerCase();
    if (this.isCallTerminated(callId)) {
      console.log(`[WEBRTC] Candidate dropped (role=${role}, type=${candTyp}, reason=call_terminated)`);
      return;
    }

    const isHostTcp = /\styp\s+host\b/i.test(candStr) && /\stcp\s/i.test(candStr);
    if (isHostTcp) {
      // Skip host TCP candidates — high latency and virtually unused when host UDP / STUN / TURN exist
      console.log(`[WEBRTC] Candidate dropped (role=${role}, type=${candTyp}, reason=host_tcp_filtered)`);
      return;
    }

    const queueKey = `${role}:${callId}`;
    let seenSet = this.seenIceSignatures.get(queueKey);
    if (!seenSet) {
      seenSet = new Set<string>();
      this.seenIceSignatures.set(queueKey, seenSet);
    }
    const roleGen =
      (role === "caller" ? this.callerIceGenerations.get(callId) : this.calleeIceGenerations.get(callId)) || 0;
    const sig = this.getIceSignature(
      candStr,
      typeof candidate.sdpMLineIndex === "number" ? candidate.sdpMLineIndex : null,
      candidate.usernameFragment || null,
      roleGen
    );
    if (seenSet.has(sig)) {
      console.log(`[WEBRTC] Candidate dropped (role=${role}, type=${candTyp}, reason=duplicate_signature)`);
      return;
    }

    const isRelay = /\styp\s+relay\b/i.test(candStr);
    const isSrflxOrPrflx = /\styp\s+(srflx|prflx)\b/i.test(candStr);
    const hostMap = role === "caller" ? this.callerCandCounts : this.calleeCandCounts;
    const localHostMap = role === "caller" ? this.callerLocalHostCounts : this.calleeLocalHostCounts;
    const srflxMap = role === "caller" ? this.callerSrflxCounts : this.calleeSrflxCounts;
    const relayMap = role === "caller" ? this.callerIceRelayCounts : this.calleeIceRelayCounts;

    if (isRelay) {
      const rCount = relayMap.get(callId) || 0;
      if (rCount >= 24) {
        console.log(`[WEBRTC] Candidate dropped (role=${role}, type=${candTyp}, reason=relay_cap_24)`);
        return;
      }
      relayMap.set(callId, rCount + 1);
    } else if (isSrflxOrPrflx) {
      const sCount = srflxMap.get(callId) || 0;
      if (sCount >= 12) {
        console.log(`[WEBRTC] Candidate dropped (role=${role}, type=${candTyp}, reason=srflx_cap_12)`);
        return;
      }
      srflxMap.set(callId, sCount + 1);
    } else {
      if (this.isUnroutableLocalHostCandidate(candStr)) {
        const lhCount = localHostMap.get(callId) || 0;
        if (lhCount >= 2) {
          console.log(`[WEBRTC] Candidate dropped (role=${role}, type=${candTyp}, reason=local_host_cap_2)`);
          return;
        }
        localHostMap.set(callId, lhCount + 1);
      }
      const hCount = hostMap.get(callId) || 0;
      if (hCount >= 10) {
        console.log(`[WEBRTC] Candidate dropped (role=${role}, type=${candTyp}, reason=host_cap_10)`);
        return;
      }
      hostMap.set(callId, hCount + 1);
    }

    seenSet.add(sig);

    const candPayload: IceCandidatePayload = {
      candidate: candStr,
      sdpMid: candidate.sdpMid || null,
      sdpMLineIndex: typeof candidate.sdpMLineIndex === "number" ? candidate.sdpMLineIndex : null,
      usernameFragment: candidate.usernameFragment || null,
      createdAt: Date.now(),
    };

    let entry = this.iceFlushQueues.get(queueKey);
    if (!entry) {
      entry = { role, callId, items: [], timer: null };
      this.iceFlushQueues.set(queueKey, entry);
    }
    entry.items.push(candPayload);

    // Coalesce ICE candidates (including bursts of TURN relay ports) into fewer writeBatch commits:
    // flush at 10 candidates, after 100ms, or immediately on gatheringState === "complete".
    if (entry.items.length >= 10) {
      this.flushIceQueue(queueKey);
    } else if (!entry.timer) {
      entry.timer = setTimeout(() => {
        this.flushIceQueue(queueKey);
      }, 100);
    }
  }

  public getSessionState(sessionId: string): SessionLifecycleState {
    if (this.terminatedSessionIds.has(sessionId)) return "TERMINATED";
    return this.sessionLifecycleStates.get(sessionId) || "IDLE";
  }

  public setSessionState(sessionId: string, state: SessionLifecycleState): void {
    this.sessionLifecycleStates.set(sessionId, state);
    if (state === "TERMINATED") {
      this.terminatedSessionIds.add(sessionId);
    } else {
      this.terminatedSessionIds.delete(sessionId);
    }
  }

  public isSessionTerminated(sessionId?: string): boolean {
    if (!sessionId) return false;
    return this.terminatedSessionIds.has(sessionId);
  }

  public isCallTerminated(callId?: string): boolean {
    if (!callId) return false;
    return this.endedCallIds.has(callId);
  }

  public markCallTerminated(callId?: string, sessionId?: string): void {
    if (callId) {
      this.endedCallIds.add(callId);
      this.handledCallIds.add(callId);
      this.acceptedCallIds.delete(callId);
      this.clearIceBuffersForCall(callId);
      if (this.activeCallId === callId) {
        this.activeCallId = null;
        this.inCallCount = 0;
      }
      this.cleanupCallListeners(callId);
    }
    if (sessionId) {
      this.terminatedSessionIds.add(sessionId);
      this.sessionLifecycleStates.set(sessionId, "TERMINATED");
      if (this.activeSessionId === sessionId) {
        this.activeSessionId = null;
      }
    }
  }

  public isCallOrSessionTerminated(callId?: string, sessionId?: string): boolean {
    if (callId && this.endedCallIds.has(callId)) return true;
    if (sessionId && this.terminatedSessionIds.has(sessionId)) return true;
    return false;
  }

  public terminateSession(sessionId: string, callId?: string, reason: string = "Session terminated"): void {
    console.log(`[Signaling] TERMINATE_SESSION: sessionId=${sessionId}, callId=${callId}, reason=${reason}`);
    this.terminatedSessionIds.add(sessionId);
    this.sessionLifecycleStates.set(sessionId, "TERMINATED");

    if (callId) {
      this.endedCallIds.add(callId);
      this.handledCallIds.add(callId);
      this.clearIceBuffersForCall(callId);
      if (this.activeCallId === callId) {
        this.activeCallId = null;
      }
      this.cleanupCallListeners(callId);
    }

    if (this.activeSessionId === sessionId) {
      this.activeSessionId = null;
    }
    this.inCallCount = 0;
  }

  public registerActiveCall(
    sessionId?: string,
    callId?: string,
    meta?: { partnerUid?: string; isCaller?: boolean; isConnected?: boolean }
  ): void {
    this.inCallCount = 1;
    if (callId) {
      this.activeCallId = callId;
      this.handledCallIds.add(callId);
      this.endedCallIds.delete(callId);
    }
    if (sessionId) {
      this.activeSessionId = sessionId;
      this.terminatedSessionIds.delete(sessionId);
      this.sessionLifecycleStates.set(sessionId, "CALLING");
    }
    if (meta?.partnerUid !== undefined) {
      this.activePartnerUid = meta.partnerUid || null;
    }
    if (meta?.isCaller !== undefined) {
      this.activeIsCaller = meta.isCaller;
    }
    if (meta?.isConnected !== undefined) {
      this.activeIsConnected = meta.isConnected;
    } else {
      this.activeIsConnected = false;
    }
    console.log(`[Signaling] Register active call: sessionId=${sessionId}, callId=${callId}`);
  }

  public setActiveCallConnected(callId?: string): void {
    if (!callId || this.activeCallId === callId) {
      this.activeIsConnected = true;
    }
  }

  public getActiveCallContext(): {
    callId: string | null;
    sessionId: string | null;
    partnerUid: string | null;
    isCaller: boolean;
    isConnected: boolean;
  } {
    return {
      callId: this.activeCallId,
      sessionId: this.activeSessionId,
      partnerUid: this.activePartnerUid,
      isCaller: this.activeIsCaller,
      isConnected: this.activeIsConnected,
    };
  }

  public unregisterActiveCall(sessionId?: string, callId?: string): void {
    const matchesActiveCall = Boolean(callId && this.activeCallId === callId);
    const matchesActiveSessionWithoutCallId = Boolean(!callId && sessionId && this.activeSessionId === sessionId);
    if (matchesActiveCall || matchesActiveSessionWithoutCallId) {
      this.inCallCount = 0;
      this.activeCallId = null;
      this.activeSessionId = null;
      this.activePartnerUid = null;
      this.activeIsCaller = false;
      this.activeIsConnected = false;
    } else if (callId && this.activeCallId && this.activeCallId !== callId) {
      console.log(`[Signaling] Scoped unregisterActiveCall(${callId}): preserving active call ${this.activeCallId}`);
    }
    if (callId) {
      this.endedCallIds.add(callId);
      this.handledCallIds.add(callId);
      this.clearIceBuffersForCall(callId);
      this.cleanupCallListeners(callId);
    }
    if (sessionId) {
      this.terminatedSessionIds.add(sessionId);
      this.sessionLifecycleStates.set(sessionId, "TERMINATED");
    }
  }

  /**
   * Resets active per-call locks and listeners without forgetting handled/ended call IDs.
   * Strictly scoped: NEVER clears an active call unless `onlyIfCallId` matches `this.activeCallId`.
   */
  public resetCallState(onlyIfCallId?: string): void {
    if (this.activeCallId && (!onlyIfCallId || this.activeCallId !== onlyIfCallId)) {
      console.log(`[Signaling] Skipping resetCallState(${onlyIfCallId || "none"}); active call ${this.activeCallId} is protected`);
      return;
    }
    console.log(`[Signaling] Resetting active per-call locks and listeners (scope=${onlyIfCallId || "idle"})`);
    this.activeCallId = null;
    this.activeSessionId = null;
    this.activePartnerUid = null;
    this.activeIsCaller = false;
    this.activeIsConnected = false;
    this.inCallCount = 0;
    if (onlyIfCallId) {
      this.cleanupCallListeners(onlyIfCallId);
      this.acceptedCallIds.delete(onlyIfCallId);
      this.clearIceBuffersForCall(onlyIfCallId);
    } else {
      this.cleanupAllCallListeners();
      this.acceptedCallIds.clear();
      this.iceFlushQueues.forEach((entry) => {
        if (entry.timer) clearTimeout(entry.timer);
      });
      this.iceFlushQueues.clear();
      this.seenIceSignatures.clear();
      this.callerCandCounts.clear();
      this.calleeCandCounts.clear();
      this.callerLocalHostCounts.clear();
      this.calleeLocalHostCounts.clear();
      this.callerSrflxCounts.clear();
      this.calleeSrflxCounts.clear();
      this.callerIceRelayCounts.clear();
      this.calleeIceRelayCounts.clear();
    }

    // Prevent memory leaks while keeping history of recent call IDs (prevents repeating zombie calls)
    if (this.notifiedCallIds.size > 200) {
      const arr = Array.from(this.notifiedCallIds);
      this.notifiedCallIds = new Set(arr.slice(arr.length - 100));
    }
    if (this.handledCallIds.size > 200) {
      const arr = Array.from(this.handledCallIds);
      this.handledCallIds = new Set(arr.slice(arr.length - 100));
    }
    if (this.handledFingerprints.size > 200) {
      const arr = Array.from(this.handledFingerprints);
      this.handledFingerprints = new Set(arr.slice(arr.length - 100));
    }
    if (this.callParticipantCache.size > 120) {
      const keys = Array.from(this.callParticipantCache.keys());
      for (let i = 0; i < keys.length - 60; i++) {
        this.callParticipantCache.delete(keys[i]);
      }
    }
    if (this.markedConnectedIds.size > 200) {
      const arr = Array.from(this.markedConnectedIds);
      this.markedConnectedIds = new Set(arr.slice(arr.length - 100));
    }
  }

  /**
   * Unconditional purge used ONLY on explicit sign-out or account switch.
   */
  public resetAllStateOnSignOut(): void {
    console.log("[Signaling] Purging all call signaling state on sign-out / account switch");
    this.activeCallId = null;
    this.activeSessionId = null;
    this.activePartnerUid = null;
    this.activeIsCaller = false;
    this.activeIsConnected = false;
    this.inCallCount = 0;
    this.cleanupAllCallListeners();
    this.acceptedCallIds.clear();
    this.notifiedCallIds.clear();
    this.handledCallIds.clear();
    this.handledFingerprints.clear();
    this.terminatedSessionIds.clear();
    this.sessionLifecycleStates.clear();
    this.createdCallDocs.clear();
    this.iceFlushQueues.forEach((entry) => {
      if (entry.timer) clearTimeout(entry.timer);
    });
    this.iceFlushQueues.clear();
    this.seenIceSignatures.clear();
    this.callerCandCounts.clear();
    this.calleeCandCounts.clear();
    this.callerLocalHostCounts.clear();
    this.calleeLocalHostCounts.clear();
    this.callerSrflxCounts.clear();
    this.calleeSrflxCounts.clear();
    this.callerIceRelayCounts.clear();
    this.calleeIceRelayCounts.clear();
    this.signalingDebugStats.clear();
    this.callDocCreatedWaiters.forEach((waiters) => {
      waiters.forEach((cb) => {
        try {
          cb();
        } catch (err) {
          logWarn("call.signaling.waiterCallback", err);
        }
      });
    });
    this.callDocCreatedWaiters.clear();
  }

  public isUserInCall(): boolean {
    return this.activeCallId !== null || this.inCallCount > 0;
  }

  public getActiveSessionId(): string | null {
    return this.activeSessionId;
  }

  public getEventFingerprint(callData: { id?: string; sessionId?: string; callerId?: string; receiverId?: string }): string {
    const cId = callData.id || "";
    const sId = callData.sessionId || "";
    const from = callData.callerId || "";
    const to = callData.receiverId || "";
    return `${cId}::${sId}::${from}::${to}`;
  }

  public setActiveCallId(callId: string | null): void {
    this.activeCallId = callId;
    if (callId) {
      this.handledCallIds.add(callId);
      this.endedCallIds.delete(callId);
      this.inCallCount = 1;
    } else {
      this.inCallCount = 0;
    }
  }

  public getActiveCallId(): string | null {
    return this.activeCallId;
  }

  public hasActiveCall(): boolean {
    return this.activeCallId !== null || this.inCallCount > 0;
  }

  public markCallHandled(callId: string): void {
    this.handledCallIds.add(callId);
  }

  public isCallHandled(callId: string): boolean {
    return this.handledCallIds.has(callId) || this.endedCallIds.has(callId);
  }

  public clearActiveCall(callId?: string): void {
    if (!isValidCallId(callId)) return;
    if (this.activeCallId === callId) {
      this.activeCallId = null;
      this.activeSessionId = null;
      this.activePartnerUid = null;
      this.activeIsCaller = false;
      this.activeIsConnected = false;
      this.inCallCount = 0;
    }
    this.endedCallIds.add(callId);
    this.handledCallIds.add(callId);
    this.clearIceBuffersForCall(callId);
    this.cleanupCallListeners(callId);
  }

  /**
   * Publishes lightweight active call flag & room context on userPresence/{uid} on real call transitions only (zero polling).
   * Serialized per uid with monotonic sequencing so an older `inCall: true` write can never overwrite a newer `inCall: false` cleanup.
   */
  public async setUserInCallPresence(
    uid: string | null | undefined,
    inCall: boolean,
    meta?: {
      sessionId?: string | null;
      partnerUid?: string | null;
      callId?: string | null;
      state?: "waiting" | "active";
    }
  ): Promise<void> {
    if (!uid || uid === "current_user" || uid === "user") return;
    const seq = (this.inCallPresenceSeq.get(uid) || 0) + 1;
    this.inCallPresenceSeq.set(uid, seq);

    const prev = this.inCallPresenceQueues.get(uid) || Promise.resolve();
    const task = prev
      .catch(() => {
        // INTENTIONAL: Keep per-user presence update queue alive after transient errors.
      })
      .then(async () => {
        // If a newer presence transition occurred while queued, skip stale `inCall: true` writes
        if (inCall && (this.inCallPresenceSeq.get(uid) || 0) !== seq) {
          return;
        }
        try {
          await setDoc(
            doc(db, "userPresence", uid),
            {
              inCall,
              inCallUpdatedAt: Date.now(),
              inCallSessionId: inCall ? (meta?.sessionId ?? null) : null,
              inCallPartnerUid: inCall ? (meta?.partnerUid ?? null) : null,
              inCallId: inCall ? (meta?.callId ?? null) : null,
              inCallState: inCall ? (meta?.state || "active") : null,
            },
            { merge: true }
          );
        } catch (err) {
          logWarn("call.presence.update", err);
        }
      });

    this.inCallPresenceQueues.set(uid, task);
    await task;
  }

  /**
   * Single-read check on call initiation to detect if partner is actively on another call.
   * Cross-verifies backing call docs when accessible and ignores stale/expired/self-partner flags.
   */
  public async checkUserInCallPresence(
    partnerUid?: string | null,
    expectedContext?: {
      sessionId?: string | null;
      currentUserId?: string | null;
      callId?: string | null;
    }
  ): Promise<boolean> {
    if (!partnerUid || partnerUid === "current_user" || partnerUid === "user") return false;
    try {
      const snap = await getDoc(doc(db, "userPresence", partnerUid));
      if (!snap.exists()) return false;
      const data = snap.data();
      if (!isPartnerPresenceBusy(data, expectedContext)) {
        return false;
      }

      const updatedMs = Number(data?.inCallUpdatedAt || 0);
      const now = Date.now();
      const inCallId = typeof data?.inCallId === "string" ? data.inCallId.trim() : "";

      // Every real active call carries a valid callId; unbacked flags are ignored unless very fresh waiting state
      if (!inCallId || !isValidCallId(inCallId)) {
        return (
          data?.inCallState === "waiting" &&
          updatedMs > 0 &&
          now - updatedMs < PRESENCE_WAITING_STALE_MS &&
          data?.status !== "offline"
        );
      }

      // 1 conditional read ONLY when partner has inCall === true (zero extra reads during normal idle calls)
      try {
        const callSnap = await getDoc(doc(db, "calls", inCallId));
        if (!callSnap.exists()) {
          // Only allow a brief grace window if partner's call doc creation is literally in-flight right now
          return updatedMs > 0 && now - updatedMs < 10_000;
        }
        const callData = callSnap.data() as CallSignalingData & { createdTimestamp?: any };
        const st = String(callData?.status || "").toLowerCase();
        if (isTerminalCallStatus(st)) {
          return false;
        }
        const currentUid = expectedContext?.currentUserId;
        if (
          currentUid &&
          ((callData.callerId === currentUid && callData.receiverId === partnerUid) ||
            (callData.receiverId === currentUid && callData.callerId === partnerUid))
        ) {
          return false;
        }
        const createdMs =
          parseCallTimestampMs(callData.createdTimestamp) ??
          parseCallTimestampMs(callData.createdAt) ??
          updatedMs;
        const ageMs = createdMs > 0 ? now - createdMs : 0;
        if ((st === "calling" || st === "ringing") && ageMs > 65_000) {
          return false;
        }
        if ((st === "accepting" || st === "connecting") && ageMs > 90_000) {
          return false;
        }
        return true;
      } catch (callErr: any) {
        // Security rules restrict reading `calls/{id}` to participants; `permission-denied` confirms the call exists with another user.
        if (callErr?.code === "permission-denied") {
          if (data?.status === "offline" && updatedMs > 0 && now - updatedMs > 90_000) {
            return false;
          }
          return updatedMs > 0 && now - updatedMs < PRESENCE_ACTIVE_STALE_MS;
        }
        return false;
      }
    } catch (_) {
      return false;
    }
  }

  /**
   * Caller initiates the WebRTC call by writing the offer and metadata to Firestore.
   */
  public async initiateCall(params: {
    callId: string;
    sessionId: string;
    conversationId?: string;
    callerId: string;
    callerName: string;
    callerPhoto?: string;
    receiverId: string;
    receiverName: string;
    receiverPhoto?: string;
    callType?: "video" | "audio";
    skillName?: string;
    offer?: { type: "offer"; sdp: string } | RTCSessionDescriptionInit | null;
  }): Promise<void> {
    const t0 = Date.now();
    const {
      callId,
      sessionId,
      conversationId,
      callerId,
      callerName,
      callerPhoto = "",
      receiverId,
      receiverName,
      receiverPhoto = "",
      callType = "video",
      skillName = "",
      offer = null,
    } = params;

    const rawCallerId = (callerId || "").trim();
    const authUid = auth.currentUser?.uid || "";
    const resolvedCallerId =
      authUid || (rawCallerId && rawCallerId !== "current_user" && rawCallerId !== "user" ? rawCallerId : "");
    if (!resolvedCallerId) {
      const err: any = new Error("Authentication required to start a call. Please sign in again.");
      err.code = "unauthenticated";
      err.callErrorContext = { operation: "auth_check", path: `calls/${callId}` };
      throw err;
    }
    if (authUid && rawCallerId && rawCallerId !== "current_user" && rawCallerId !== "user" && rawCallerId !== authUid) {
      console.warn("[Signaling] Caller UID mismatch with authenticated Firebase user; aborting call setup", {
        operation: "create",
        path: `calls/${callId}`,
        callerMatchesAuth: false,
      });
      const err: any = new Error("Account session changed. Please refresh and try calling again.");
      err.code = "permission-denied";
      err.callErrorContext = { operation: "auth_identity_check", path: `calls/${callId}` };
      throw err;
    }
    const safePushCallerPhoto =
      typeof callerPhoto === "string" && !/^data:/i.test(callerPhoto.trim()) && callerPhoto.length <= 1000
        ? callerPhoto
        : "";

    // Abort immediately if the caller already hung up or closed the call before signaling wrote
    if (this.endedCallIds.has(callId) || (sessionId && this.terminatedSessionIds.has(sessionId))) {
      console.log(`[Signaling] Skipping initiateCall for already-cancelled callId=${callId}`);
      return;
    }

    // Enforce Instagram-style call authorization (mutual follow, accepted DM, or verified Swap session)
    const callEligibility = await verifyCallEligibility({
      callerId: resolvedCallerId,
      receiverId,
      conversationId,
      sessionId,
      bypassCache: true,
    });
    if (!callEligibility.allowed) {
      throw new Error(callEligibility.reason || "Calls are disabled until the message request is accepted.");
    }
    if (this.endedCallIds.has(callId) || (sessionId && this.terminatedSessionIds.has(sessionId))) {
      console.log(`[Signaling] Skipping initiateCall after eligibility check (cancelled): callId=${callId}`);
      return;
    }

    this.setActiveCallId(callId);
    this.callParticipantCache.set(callId, { callerId: resolvedCallerId, receiverId });
    const callDocRef = doc(db, "calls", callId);

    const callPayload: Record<string, any> = {
      id: callId,
      sessionId,
      callerId: resolvedCallerId,
      callerName,
      callerPhoto,
      receiverId,
      receiverName,
      receiverPhoto,
      callType,
      skillName,
      status: "calling",
      offer: offer ? {
        type: offer.type,
        sdp: offer.sdp,
      } : null,
      answer: null,
      createdAt: serverTimestamp(),
      createdTimestamp: Date.now(),
      acceptedAt: null,
      connectedAt: null,
      endedAt: null,
      endReason: null,
    };

    if (conversationId) {
      callPayload.conversationId = conversationId;
    }
    if (callEligibility.followProofHint) {
      callPayload.followProofHint = callEligibility.followProofHint;
    }

    console.warn(`[TIMING] CALL_TAPPED: callId=${callId} receiverId=${receiverId} callerId=${callerId} t=${t0}`);

    const runInitiation = async () => {
      try {
        // Re-check before writing to Firestore
        if (this.endedCallIds.has(callId)) {
          console.log(`[Signaling] Aborting initiateCall pre-write (caller cancelled): ${callId}`);
          return;
        }

        // 1. Write authoritative call document to Firestore FIRST so callee never receives a push for a nonexistent/cancelled call
        try {
          await setDoc(callDocRef, callPayload);
        } catch (writeErr: any) {
          const cleanConvId = (conversationId || "").trim();
          const canonicalPair = [resolvedCallerId, receiverId].sort().join("_");
          const isRealSwapSess = Boolean(
            sessionId &&
              !sessionId.startsWith("chat_") &&
              !sessionId.startsWith("call_") &&
              !sessionId.startsWith("sess_chat_") &&
              !sessionId.startsWith("sess_call_")
          );
          const ctx = {
            operation: "create",
            path: `calls/${callId}`,
            code: String(writeErr?.code || writeErr?.name || "unknown"),
            authUidPresent: Boolean(auth.currentUser?.uid),
            callerMatchesAuth: Boolean(auth.currentUser?.uid && auth.currentUser.uid === resolvedCallerId),
            isRealSwapSession: isRealSwapSess,
            hasConversationId: Boolean(cleanConvId),
            isCanonicalConvId: Boolean(cleanConvId && cleanConvId === canonicalPair),
            isLegacyConvId: cleanConvId.startsWith("legacy_"),
            followProofHint: callEligibility.followProofHint || "none",
            callIdLength: callId.length,
            callType,
          };
          console.error("[Signaling] Firestore call create denied/failed:", ctx);
          if (writeErr && typeof writeErr === "object") {
            writeErr.callErrorContext = { operation: "create", path: `calls/${callId}` };
          }
          throw writeErr;
        }
        this.createdCallDocs.add(callId);
        this.notifyCallDocCreatedWaiters(callId);
        console.warn(`[TIMING] FIRESTORE_CREATED: callId=${callId} t=${Date.now()} elapsed=${Date.now() - t0}ms`);

        // Immediately flush any caller ICE candidates buffered while awaiting media/setDoc
        void this.flushIceQueue(`caller:${callId}`);

        // If the caller hung up while setDoc was in flight, immediately finalize the doc as ended and skip all ringing pushes!
        if (this.endedCallIds.has(callId)) {
          console.log(`[Signaling] Caller cancelled during setDoc; finalizing ${callId} as ended without notifying receiver.`);
          if (!this.endedFirestoreWriteIds.has(callId)) {
            this.endedFirestoreWriteIds.add(callId);
            await updateDoc(callDocRef, {
              status: "ended",
              endedAt: serverTimestamp(),
              endReason: "Caller cancelled before ring",
            }).catch((err) => {
              logWarn("call.signaling.cancelWrite", err);
            });
          }
          return;
        }

        console.log(`[LIVE SWAP] CALL_CREATED: callId=${callId}`);
        if (offer) {
          console.log(`[LIVE SWAP] OFFER_SENT: callId=${callId}`);
          console.log(`[SIGNALING] OFFER_WRITTEN to calls/${callId}`);
        }

        // 2. Dispatch FCM push notification to recipient device ONLY when still calling
        // (Incoming calls are delivered exclusively via native OS notifications / FCM & calls/ collection — never in-app Activity)
        const tFcmStart = Date.now();
        dispatchPushNotification({
          recipientUserId: receiverId,
          title: "Incoming SwapSkill Call",
          body: `${callerName} is calling (${
            callType === "audio" ? "Voice" : "Video"
          } Call)`,
          channelId: "swapskill_calls",
          priority: "high",
          sound: "default",
          data: {
            type: "incoming_call",
            callId,
            sessionId,
            conversationId: conversationId || "",
            callerId: resolvedCallerId,
            receiverId,
            callerName,
            callerPhoto: safePushCallerPhoto,
            callType: callType || "video",
            skillName: skillName || "",
            timestamp: String(Date.now()),
          },
        }).then((sent) => {
          console.warn(`[TIMING] FCM_SENT: callId=${callId} success=${sent} t=${Date.now()} elapsed=${Date.now() - tFcmStart}ms totalFromT0=${Date.now() - t0}ms`);
        }).catch((err) => {
          console.warn("[Signaling] Non-fatal push dispatch error:", err);
        });
      } finally {
        this.inFlightInitiations.delete(callId);
      }
    };

    const initPromise = runInitiation();
    this.inFlightInitiations.set(callId, initPromise);
    await initPromise;
  }

  /**
   * Updates an existing call document with the generated WebRTC SDP offer.
   * Enables asynchronous offer generation while call alert is already ringing on callee device!
   */
  public async setCallOffer(
    callId: string,
    offer: { type: "offer"; sdp: string } | RTCSessionDescriptionInit
  ): Promise<void> {
    if (this.endedCallIds.has(callId)) return;
    if (!offer || typeof offer.sdp !== "string" || !offer.sdp.trim() || offer.type !== "offer") {
      return;
    }
    const callDocRef = doc(db, "calls", callId);
    const retryDelaysMs = [500, 1500];
    let lastErr: unknown = null;

    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
      if (this.endedCallIds.has(callId)) return;
      try {
        await updateDoc(callDocRef, {
          offer: {
            type: offer.type,
            sdp: offer.sdp,
          },
        });
        console.warn(`[TIMING] T3_OFFER_STORED_ASYNC: callId=${callId} attempt=${attempt + 1}`);
        console.log(`[SIGNALING] OFFER_ATTACHED to calls/${callId}`);
        console.log(`[LIVE SWAP] OFFER_SENT: callId=${callId}`);
        return;
      } catch (err) {
        lastErr = err;
        if (this.endedCallIds.has(callId)) return;
        console.warn(
          `[Signaling] Error setting call offer (attempt ${attempt + 1}/${retryDelaysMs.length + 1}) for ${callId}:`,
          err
        );
        if (attempt < retryDelaysMs.length) {
          await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]));
        }
      }
    }

    if (this.endedCallIds.has(callId)) return;
    throw lastErr;
  }

  /**
   * Receiver acknowledges live device delivery and atomically transitions status "calling" -> "ringing".
   * Never resurrects calls that have already been cancelled, ended, rejected, or missed.
   */
  public async setCallRinging(callId: string): Promise<{ ringing: boolean; status?: string }> {
    if (!callId || this.endedCallIds.has(callId)) {
      return { ringing: false, status: "ended" };
    }
    const callDocRef = doc(db, "calls", callId);
    try {
      const res = await runTransaction(db, async (tx) => {
        const snap = await tx.get(callDocRef);
        if (!snap.exists()) {
          return { ringing: false, status: "not_found" };
        }
        const data = snap.data() as CallSignalingData;
        const st = String(data?.status || "");
        if (st === "calling") {
          tx.update(callDocRef, { status: "ringing" });
          return { ringing: true, status: "ringing" };
        }
        if (st === "ringing") {
          return { ringing: true, status: "ringing" };
        }
        return { ringing: false, status: st };
      });
      if (res.ringing) {
        console.log(`[Signaling] Call ${callId} confirmed ringing`);
      } else {
        console.log(`[Signaling] Skipped ringing for ${callId}: current status=${res.status}`);
      }
      return res;
    } catch (err) {
      console.warn(`[Signaling] Non-fatal error setting call ringing ${callId}:`, err);
      return { ringing: false, status: "error" };
    }
  }

  public isCallAccepted(callId: string): boolean {
    if (!callId) return false;
    return this.activeCallId === callId || this.acceptedCallIds.has(callId);
  }

  public markCallAccepted(callId: string): void {
    if (!callId) return;
    this.acceptedCallIds.add(callId);
    this.handledCallIds.add(callId);
    this.endedCallIds.delete(callId);
    this.setActiveCallId(callId);
  }

  public async acceptCall(callId: string): Promise<{ accepted: boolean; status?: string }> {
    if (!callId || this.endedCallIds.has(callId)) {
      return { accepted: false, status: "ended" };
    }
    this.markCallAccepted(callId);
    const callDocRef = doc(db, "calls", callId);
    try {
      const result = await runTransaction(db, async (tx) => {
        const snap = await tx.get(callDocRef);
        if (!snap.exists()) {
          return { accepted: false, status: "not_found" };
        }
        const data = snap.data() as CallSignalingData;
        const currentStatus = (data?.status || "") as string;
        if (
          currentStatus === "ended" ||
          currentStatus === "cancelled" ||
          currentStatus === "rejected" ||
          currentStatus === "missed"
        ) {
          return { accepted: false, status: currentStatus };
        }
        // Never regress status backwards if already accepting, connecting, connected, or in_call
        if (
          currentStatus === "accepting" ||
          currentStatus === "connecting" ||
          currentStatus === "connected" ||
          currentStatus === "in_call"
        ) {
          return { accepted: true, status: currentStatus };
        }
        tx.update(callDocRef, {
          status: "accepting",
          acceptedAt: data?.acceptedAt || Date.now(),
        });
        return { accepted: true, status: "accepting" };
      });

      if (!result.accepted) {
        console.log(`[Signaling] Refused acceptCall for ${callId} because status=${result.status}`);
        this.markCallTerminated(callId);
        return result;
      }

      console.log(`[Signaling] CALL_ACCEPTED - Call ${callId} accepted (status=${result.status})`);
      return result;
    } catch (err) {
      console.warn(`[Signaling] Error in acceptCall transaction for ${callId}:`, err);
      this.acceptedCallIds.delete(callId);
      if (this.activeCallId === callId) {
        this.activeCallId = null;
      }
      return { accepted: false, status: "error" };
    }
  }

  /**
   * Callee accepts the call and atomically writes the answer SDP to Firestore.
   */
  public async answerCall(callId: string, answer: { type: "answer"; sdp: string }): Promise<void> {
    if (!isValidCallId(callId) || this.endedCallIds.has(callId)) return;
    if (!answer || typeof answer.sdp !== "string" || !answer.sdp.trim() || answer.type !== "answer") {
      throw new Error("Invalid WebRTC answer SDP");
    }
    const callDocRef = doc(db, "calls", callId);
    const currentUid = auth.currentUser?.uid;

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(callDocRef);
      if (!snap.exists()) return;
      const data = snap.data() as CallSignalingData;
      if (currentUid && data.callerId !== currentUid && data.receiverId !== currentUid) {
        throw new Error("Unauthorized call answer attempt");
      }
      const st = String(data?.status || "");
      if (isTerminalCallStatus(st)) {
        return;
      }
      const nextStatus = isConnectedCallStatus(st) ? st : "connecting";
      tx.update(callDocRef, {
        answer: {
          type: answer.type,
          sdp: answer.sdp,
        },
        status: nextStatus,
        acceptedAt: data?.acceptedAt || Date.now(),
      });
    });

    console.log(`[LIVE SWAP] ANSWER_SENT: callId=${callId}`);
    console.log(`[SIGNALING] ANSWER_WRITTEN to calls/${callId}`);
  }

  /**
   * Callee writes a pre-connected WebRTC answer SDP while status stays "ringing"
   * (without flipping status to accepting/connecting until the user taps Accept).
   */
  public async setCallPreAnswer(
    callId: string,
    preAnswer: { type: "answer"; sdp: string }
  ): Promise<void> {
    if (!isValidCallId(callId) || this.endedCallIds.has(callId) || this.isCallAccepted(callId)) {
      return;
    }
    if (!preAnswer || preAnswer.type !== "answer" || typeof preAnswer.sdp !== "string" || !preAnswer.sdp.trim()) {
      throw new Error("Invalid WebRTC preAnswer SDP");
    }
    const callDocRef = doc(db, "calls", callId);
    try {
      await updateDoc(callDocRef, {
        preAnswer: {
          type: "answer",
          sdp: preAnswer.sdp,
        },
      });
      console.log(`[SIGNALING] PRE_ANSWER_WRITTEN to calls/${callId}`);
    } catch (err) {
      console.warn(`[Signaling] Non-fatal error writing preAnswer for ${callId}:`, err);
    }
  }

  public async clearCallPreAnswer(callId: string): Promise<boolean> {
    if (!isValidCallId(callId) || this.endedCallIds.has(callId)) {
      return false;
    }
    const callDocRef = doc(db, "calls", callId);
    try {
      await updateDoc(callDocRef, {
        preAnswer: null,
      });
      console.log(`[SIGNALING] PRE_ANSWER_CLEARED on calls/${callId}`);
      return true;
    } catch (err) {
      console.warn(`[Signaling] Error clearing preAnswer for ${callId}:`, err);
      return false;
    }
  }

  /**
   * Reject an incoming call (idempotent & protected against overwriting connected or terminal calls)
   */
  public async rejectCall(
    callId: string,
    reason: string = "User declined the call",
    sessionId?: string,
    recipientUid?: string
  ): Promise<void> {
    if (!isValidCallId(callId)) return;
    this.markCallTerminated(callId, sessionId);

    const participants = this.callParticipantCache.get(callId);
    const currentUid = auth.currentUser?.uid;
    const otherUserId =
      recipientUid ||
      (participants ? (currentUid === participants.callerId ? participants.receiverId : participants.callerId) : undefined);

    if (otherUserId && otherUserId !== currentUid) {
      dispatchPushNotification({
        recipientUserId: otherUserId,
        title: "",
        body: "",
        channelId: "swapskill_calls",
        priority: "high",
        data: {
          type: "call_rejected",
          callId,
          sessionId: sessionId || "",
          reason,
          timestamp: String(Date.now()),
        },
      }).catch((err) => {
        logWarn("push.dispatch.callRejected", err);
      });
    }
    this.clearActiveCall(callId);
    if (sessionId) {
      this.terminateSession(sessionId, callId, reason);
    }

    const pendingInit = this.inFlightInitiations.get(callId);
    if (pendingInit) {
      await pendingInit.catch(() => {
        // INTENTIONAL: Barrier wait for pending initiation before rejection write.
      });
    }

    if (this.endedFirestoreWriteIds.has(callId)) return;
    this.endedFirestoreWriteIds.add(callId);

    const callDocRef = doc(db, "calls", callId);
    try {
      console.log(`[Signaling] Rejecting call ${callId}: ${reason}`);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(callDocRef);
        if (!snap.exists()) return;
        const data = snap.data() as CallSignalingData;
        if (currentUid && data.callerId !== currentUid && data.receiverId !== currentUid) {
          return;
        }
        const st = String(data?.status || "");
        if (isTerminalCallStatus(st) || isConnectedCallStatus(st)) {
          return;
        }
        tx.update(callDocRef, {
          status: "rejected",
          endedAt: serverTimestamp(),
          endReason: reason,
        });
      });
    } catch (err) {
      console.warn(`[Signaling] Non-fatal error rejecting call ${callId}:`, err);
    }
  }

  /**
   * Mark an unanswered incoming call as missed upon timeout (never overwrites connected/accepted/ended calls)
   */
  public async markCallMissed(
    callId: string,
    reason: string = "Missed call (timed out)",
    sessionId?: string,
    recipientUid?: string
  ): Promise<void> {
    if (!isValidCallId(callId)) return;
    this.markCallTerminated(callId, sessionId);

    const participants = this.callParticipantCache.get(callId);
    const currentUid = auth.currentUser?.uid;
    const otherUserId =
      recipientUid ||
      (participants ? (currentUid === participants.callerId ? participants.receiverId : participants.callerId) : undefined);

    if (otherUserId && otherUserId !== currentUid) {
      dispatchPushNotification({
        recipientUserId: otherUserId,
        title: "",
        body: "",
        channelId: "swapskill_calls",
        priority: "high",
        data: {
          type: "call_missed",
          callId,
          sessionId: sessionId || "",
          reason,
          timestamp: String(Date.now()),
        },
      }).catch((err) => {
        logWarn("push.dispatch.callMissed", err);
      });
    }
    this.clearActiveCall(callId);
    if (sessionId) {
      this.terminateSession(sessionId, callId, reason);
    }

    if (this.endedFirestoreWriteIds.has(callId)) return;
    this.endedFirestoreWriteIds.add(callId);

    const callDocRef = doc(db, "calls", callId);
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(callDocRef);
        if (!snap.exists()) return;
        const data = snap.data() as CallSignalingData;
        if (currentUid && data.callerId !== currentUid && data.receiverId !== currentUid) {
          return;
        }
        const st = String(data?.status || "").toLowerCase();
        if (st !== "calling" && st !== "ringing") {
          return;
        }
        tx.update(callDocRef, {
          status: "missed",
          endedAt: serverTimestamp(),
          endReason: reason,
        });
      });
    } catch (err) {
      console.warn(`[Signaling] Non-fatal error marking call ${callId} missed:`, err);
    }
  }

  /**
   * Reject an incoming 3rd-party call as busy WITHOUT interrupting this device's active ongoing call.
   */
  public async markCallBusy(
    callId: string,
    sessionId?: string,
    callerId?: string
  ): Promise<void> {
    if (!isValidCallId(callId)) return;
    this.endedCallIds.add(callId);
    this.handledCallIds.add(callId);
    this.notifiedCallIds.add(callId);
    this.acceptedCallIds.delete(callId);

    if (callerId && callerId !== auth.currentUser?.uid) {
      dispatchPushNotification({
        recipientUserId: callerId,
        title: "",
        body: "",
        channelId: "swapskill_calls",
        priority: "high",
        data: {
          type: "call_cancelled",
          callId,
          sessionId: sessionId || "",
          reason: "user_busy",
          timestamp: String(Date.now()),
        },
      }).catch((err) => {
        logWarn("push.dispatch.callCancelled", err);
      });
    }

    if (this.endedFirestoreWriteIds.has(callId)) return;
    this.endedFirestoreWriteIds.add(callId);
    const callDocRef = doc(db, "calls", callId);
    try {
      const currentUid = auth.currentUser?.uid;
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(callDocRef);
        if (!snap.exists()) return;
        const data = snap.data() as CallSignalingData;
        if (currentUid && data.callerId !== currentUid && data.receiverId !== currentUid) {
          return;
        }
        const st = String(data?.status || "");
        if (isTerminalCallStatus(st) || isConnectedCallStatus(st)) {
          return;
        }
        tx.update(callDocRef, {
          status: "rejected",
          endedAt: serverTimestamp(),
          endReason: "user_busy",
        });
      });
      console.log(`[Signaling] Marked call ${callId} as busy (user_busy) without touching active call`);
    } catch (err) {
      console.warn(`[Signaling] Non-fatal error marking call ${callId} busy:`, err);
    }
  }

  /**
   * Silently cancels this device's redundant outgoing call during mutual simultaneous call merge (glare).
   */
  public async cancelCallForGlareMerge(callId: string, sessionId?: string): Promise<void> {
    if (!isValidCallId(callId)) return;
    this.endedCallIds.add(callId);
    this.handledCallIds.add(callId);
    this.acceptedCallIds.delete(callId);
    this.clearIceBuffersForCall(callId);

    this.cleanupCallListeners(callId);

    const pendingInit = this.inFlightInitiations.get(callId);
    if (pendingInit) {
      await pendingInit.catch(() => {
        // INTENTIONAL: Barrier wait for pending initiation before closing call.
      });
    }

    if (this.endedFirestoreWriteIds.has(callId)) return;
    this.endedFirestoreWriteIds.add(callId);
    const callDocRef = doc(db, "calls", callId);
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(callDocRef);
        if (!snap.exists()) return;
        const data = snap.data() as CallSignalingData;
        const st = String(data?.status || "");
        if (isTerminalCallStatus(st) || isConnectedCallStatus(st)) {
          return;
        }
        tx.update(callDocRef, {
          status: "ended",
          endedAt: serverTimestamp(),
          endReason: "glare_merged",
        });
      });
      console.log(`[Signaling] Cancelled redundant glare call ${callId} (session=${sessionId || "none"})`);
    } catch (err) {
      console.warn(`[Signaling] Non-fatal error cancelling glare call ${callId}:`, err);
    }
  }

  /**
   * Mark call as connected once RTCPeerConnection is actually connected (at most once per callId)
   */
  public async markCallConnected(callId: string): Promise<void> {
    if (!isValidCallId(callId) || this.isCallTerminated(callId) || this.markedConnectedIds.has(callId)) return;
    this.markedConnectedIds.add(callId);
    this.setActiveCallConnected(callId);
    const callDocRef = doc(db, "calls", callId);
    try {
      console.log(`[LIVE SWAP] CALL_CONNECTED: callId=${callId}`);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(callDocRef);
        if (!snap.exists()) return;
        const data = snap.data() as CallSignalingData;
        const st = String(data?.status || "");
        if (!canTransitionCallStatus(st, "connected")) {
          return;
        }
        if (isConnectedCallStatus(st)) return;
        tx.update(callDocRef, {
          status: "connected",
          connectedAt: data?.connectedAt || serverTimestamp(),
        });
      });
    } catch (err) {
      console.warn(`[Signaling] Non-fatal error updating call connected status for ${callId}:`, err);
    }
  }

  /**
   * Updates screen sharing state on the active call signaling document
   */
  public async setScreenSharing(
    callId: string,
    isSharing: boolean,
    sharingUid?: string,
    sharingName?: string
  ): Promise<void> {
    if (!callId) return;
    const callDocRef = doc(db, "calls", callId);
    try {
      const resolvedUid = isSharing ? (sharingUid || auth.currentUser?.uid || null) : null;
      const resolvedName = isSharing ? (sharingName || auth.currentUser?.displayName || null) : null;
      console.log(`[Signaling] Updating screen sharing state: callId=${callId}, isSharing=${isSharing}, sharingUid=${resolvedUid}`);
      await updateDoc(callDocRef, {
        isScreenSharing: isSharing,
        screenSharingUid: resolvedUid,
        screenSharingName: resolvedName,
        screenSharingUpdatedAt: serverTimestamp(),
      });
    } catch (err) {
      console.warn(`[Signaling] Non-fatal error updating screen sharing for ${callId}:`, err);
    }
  }

  /**
   * Broadcast an ephemeral reaction (👏, ❤️, 🔥, 🚀, 💡, 🎉) to the active call
   */
  public async sendReaction(
    callId: string,
    emoji: string,
    senderId: string,
    senderName?: string
  ): Promise<void> {
    if (!callId) return;
    try {
      const callDocRef = doc(db, "calls", callId);
      await updateDoc(callDocRef, {
        latestReaction: {
          id: `${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          emoji,
          senderId,
          senderName: senderName || "Participant",
          timestamp: Date.now(),
        },
      });
    } catch (err) {
      console.warn("[Signaling] sendReaction non-fatal error:", err);
    }
  }

  /**
   * Updates Raise Hand state on active call signaling document
   */
  public async setHandRaise(
    callId: string,
    isRaised: boolean,
    userId?: string,
    userName?: string
  ): Promise<void> {
    if (!callId) return;
    try {
      const callDocRef = doc(db, "calls", callId);
      await updateDoc(callDocRef, {
        raisedHand: isRaised
          ? {
              userId: userId || auth.currentUser?.uid || null,
              userName: userName || auth.currentUser?.displayName || "Participant",
              timestamp: Date.now(),
            }
          : null,
      });
    } catch (err) {
      console.warn("[Signaling] setHandRaise non-fatal error:", err);
    }
  }

  /**
   * Updates live laser pointer coordinates on the active screen share
   */
  public async updateLaserPointer(
    callId: string,
    pointer: { x: number; y: number } | null,
    userId: string
  ): Promise<void> {
    if (!callId) return;
    try {
      const callDocRef = doc(db, "calls", callId);
      await updateDoc(callDocRef, {
        laserPointer: pointer
          ? {
              x: pointer.x,
              y: pointer.y,
              userId,
              timestamp: Date.now(),
            }
          : null,
      });
    } catch (err) {
      logWarn("call.pointer.update", err);
    }
  }

  public async ensureCallEndedInFirestore(callId: string, reason: string = "Call closed"): Promise<void> {
    if (!isValidCallId(callId)) return;
    this.endedCallIds.add(callId);
    const pendingInit = this.inFlightInitiations.get(callId);
    if (pendingInit) {
      await pendingInit.catch(() => {
        // INTENTIONAL: Barrier wait for pending initiation before marking call ended.
      });
    }
    if (this.endedFirestoreWriteIds.has(callId)) return;
    this.endedFirestoreWriteIds.add(callId);
    const callDocRef = doc(db, "calls", callId);
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(callDocRef);
        if (!snap.exists()) return;
        const data = snap.data() as CallSignalingData;
        if (isTerminalCallStatus(data?.status)) return;
        tx.update(callDocRef, {
          status: "ended",
          endedAt: serverTimestamp(),
          endReason: reason,
        });
      });
    } catch (err) {
      logWarn("call.signaling.ensureEnded", err);
    }
  }

  /**
   * End an active call and immediately invalidate its call ID (atomic transaction)
   */
  public async endCall(
    callId: string,
    reason: string = "Call ended by user",
    sessionId?: string,
    durationSeconds?: number,
    recipientUid?: string
  ): Promise<void> {
    if (!isValidCallId(callId)) return;
    // Mark terminated SYNCHRONOUSLY first so any in-flight initiateCall aborts cleanly
    this.markCallTerminated(callId, sessionId);

    const participants = this.callParticipantCache.get(callId);
    const currentUid = auth.currentUser?.uid;
    const otherUserId = recipientUid || (participants ? (currentUid === participants.callerId ? participants.receiverId : participants.callerId) : undefined);
    if (otherUserId && otherUserId !== currentUid) {
      try {
        // Send silent high-priority data message to terminate ongoing call notification on other device
        dispatchPushNotification({
          recipientUserId: otherUserId,
          title: "",
          body: "",
          channelId: "swapskill_calls",
          priority: "high",
          data: {
            type: "call_ended",
            callId,
            sessionId: sessionId || "",
            reason,
            timestamp: String(Date.now()),
          },
        }).catch((err) => {
          logWarn("push.dispatch.callEnded", err);
        });
      } catch (err) {
        logWarn("push.dispatch.callEnded", err);
      }
    }

    this.clearActiveCall(callId);
    if (sessionId) {
      this.terminateSession(sessionId, callId, reason);
    }

    // If initiateCall is still creating the Firestore doc, await it before patching status to ended
    const pendingInit = this.inFlightInitiations.get(callId);
    if (pendingInit) {
      await pendingInit.catch(() => {
        // INTENTIONAL: Barrier wait for pending initiation before termination.
      });
    }

    if (this.endedFirestoreWriteIds.has(callId)) return;
    this.endedFirestoreWriteIds.add(callId);

    const callDocRef = doc(db, "calls", callId);
    const updateData: Record<string, any> = {
      status: "ended",
      endedAt: serverTimestamp(),
      endReason: reason,
    };
    if (typeof durationSeconds === "number") {
      updateData.durationSeconds = durationSeconds;
    }
    console.log(`[LIVE SWAP] CALL_ENDED: callId=${callId}, reason=${reason}`);
    // Single background updateDoc (no transaction round trip); ignore if already terminal or forbidden post-end
    void updateDoc(callDocRef, updateData).catch((err) => {
      logWarn(`call.signaling.endCall:${callId}`, err);
    });
  }

  public isCallerCallDocCreated(callId: string): boolean {
    return this.createdCallDocs.has(callId);
  }

  /**
   * Flush any queued local ICE candidates immediately (e.g. when gathering hits complete)
   */
  public flushIceCandidates(role: "caller" | "callee", callId: string): Promise<void> {
    if (!callId) return Promise.resolve();
    return this.flushIceQueue(`${role}:${callId}`);
  }

  /**
   * Reset candidate counters and seen signatures before an ICE restart so new-generation
   * host/STUN/TURN paths are never dropped as duplicates of the previous generation.
   * Preserves any valid un-flushed candidate buffers in iceFlushQueues.
   */
  public resetIceCandidateCounts(callId: string, role?: "caller" | "callee"): void {
    if (!callId) return;
    if (!role || role === "caller") {
      this.callerCandCounts.delete(callId);
      this.callerLocalHostCounts.delete(callId);
      this.callerSrflxCounts.delete(callId);
      this.callerIceRelayCounts.delete(callId);
      this.seenIceSignatures.delete(`caller:${callId}`);
      this.callerIceGenerations.set(callId, (this.callerIceGenerations.get(callId) || 0) + 1);
    }
    if (!role || role === "callee") {
      this.calleeCandCounts.delete(callId);
      this.calleeLocalHostCounts.delete(callId);
      this.calleeSrflxCounts.delete(callId);
      this.calleeIceRelayCounts.delete(callId);
      this.seenIceSignatures.delete(`callee:${callId}`);
      this.calleeIceGenerations.set(callId, (this.calleeIceGenerations.get(callId) || 0) + 1);
    }
  }

  /**
   * Callee notifies Caller that its ICE/DTLS handshake stalled/failed and needs an ICE restart offer
   */
  public async requestIceRestart(callId: string): Promise<void> {
    if (!callId || this.isCallTerminated(callId)) return;
    try {
      await updateDoc(doc(db, "calls", callId), {
        iceRestartRequestedAt: Date.now(),
      });
    } catch (err) {
      console.warn(`[Signaling] Non-fatal error requesting ICE restart for ${callId}:`, err);
    }
  }

  /**
   * Write ICE candidate from Caller (filtered, deduplicated, micro-batched)
   */
  public async addCallerCandidate(callId: string, candidate: RTCIceCandidate): Promise<void> {
    this.enqueueIceCandidate("caller", callId, candidate);
  }

  /**
   * Write ICE candidate from Callee (filtered, deduplicated, micro-batched)
   */
  public async addCalleeCandidate(callId: string, candidate: RTCIceCandidate): Promise<void> {
    this.enqueueIceCandidate("callee", callId, candidate);
  }

  /**
   * Subscribe to call document updates (Offer, Answer, Status changes)
   */
  public listenToCall(
    callId: string,
    onUpdate: (data: CallSignalingData | null) => void,
    onError?: (error: Error) => void
  ): Unsubscribe {
    // If call is already ended/terminated, don't attach new listener
    if (this.isCallTerminated(callId)) {
      console.log(`[Signaling] Skipping listenToCall for already-terminated call: ${callId}`);
      onUpdate(null);
      return () => {};
    }

    const callDocRef = doc(db, "calls", callId);

    const unsub = onSnapshot(
      callDocRef,
      (snapshot) => {
        if (!snapshot.exists()) {
          onUpdate(null);
          return;
        }
        const data = snapshot.data() as CallSignalingData;
        const st = (data.status || "") as string;
        if (st === "ended" || st === "cancelled" || st === "rejected" || st === "missed") {
          this.endedCallIds.add(callId);
          if (data.sessionId && data.endReason !== "glare_merged") {
            this.terminateSession(data.sessionId, callId, data.endReason || "Call ended");
          }
        }
        onUpdate(data);
      },
      (err) => {
        console.error(`[Signaling] Error listening to calls/${callId}:`, err);
        onError?.(err);
      }
    );

    const wrappedUnsub = () => {
      this.removeCallListener(callId, wrappedUnsub);
      try {
        unsub();
      } catch (_) {
        // INTENTIONAL: Listener unsubscribe on call cleanup.
      }
    };
    this.trackCallListener(callId, wrappedUnsub);
    return wrappedUnsub;
  }

  private trackCallListener(callId: string, unsub: Unsubscribe): void {
    let set = this.activeCallListeners.get(callId);
    if (!set) {
      set = new Set<Unsubscribe>();
      this.activeCallListeners.set(callId, set);
    }
    set.add(unsub);
  }

  private removeCallListener(callId: string, unsub: Unsubscribe): void {
    const set = this.activeCallListeners.get(callId);
    if (!set) return;
    set.delete(unsub);
    if (set.size === 0) {
      this.activeCallListeners.delete(callId);
    }
  }

  private cleanupCallListeners(callId: string): void {
    const set = this.activeCallListeners.get(callId);
    if (!set) return;
    this.activeCallListeners.delete(callId);
    set.forEach((unsub) => {
      try {
        unsub();
      } catch (_) {
        // INTENTIONAL: Listener teardown on call cleanup.
      }
    });
  }

  private cleanupAllCallListeners(): void {
    const allSets = Array.from(this.activeCallListeners.values());
    this.activeCallListeners.clear();
    allSets.forEach((set) => {
      set.forEach((unsub) => {
        try {
          unsub();
        } catch (_) {
          // INTENTIONAL: Bulk listener teardown on call signaling reset.
        }
      });
    });
  }

  private subscribeToIceCandidates(
    role: "caller" | "callee",
    callId: string,
    onCandidate: (candidate: RTCIceCandidateInit) => void
  ): Unsubscribe {
    if (this.isCallTerminated(callId)) {
      return () => {};
    }

    const colName = role === "caller" ? "callerCandidates" : "calleeCandidates";
    const candidatesCol = collection(db, "calls", callId, colName);
    const processedIds = new Set<string>();
    const stats = this.getOrCreateCallDebugStats(callId);
    let disposed = false;
    let currentUnsub: Unsubscribe | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryAttempt = 0;

    const attach = () => {
      if (disposed || this.isCallTerminated(callId)) return;

      // Guard against firestore.rules `exists(calls/{callId})` race when caller starts
      // listening before initiateCall's setDoc completes: defer cleanly until createdCallDocs triggers.
      if (
        role === "callee" &&
        this.activeCallId === callId &&
        this.activeIsCaller &&
        !this.createdCallDocs.has(callId)
      ) {
        const waiters = this.callDocCreatedWaiters.get(callId) || [];
        let triggered = false;
        const resume = () => {
          if (triggered || disposed || this.isCallTerminated(callId)) return;
          triggered = true;
          if (retryTimer) {
            clearTimeout(retryTimer);
            retryTimer = null;
          }
          attach();
        };
        waiters.push(resume);
        this.callDocCreatedWaiters.set(callId, waiters);
        // Bounded fallback timer in case calls/{callId} was created out-of-band in tests
        retryTimer = setTimeout(() => {
          retryTimer = null;
          resume();
        }, 1200);
        return;
      }

      currentUnsub = this.firestoreOps.onSnapshot(
        candidatesCol,
        (snapshot) => {
          if (disposed || this.isCallTerminated(callId)) return;
          retryAttempt = 0;
          if (role === "caller") {
            stats.lastListenCallerErr = null;
          } else {
            stats.lastListenCalleeErr = null;
          }

          const incomingBatch: RTCIceCandidateInit[] = [];
          snapshot.docChanges().forEach((change) => {
            if (change.type === "added" && !processedIds.has(change.doc.id)) {
              processedIds.add(change.doc.id);
              const data = change.doc.data() as IceCandidatePayload;
              if (data && data.candidate) {
                incomingBatch.push({
                  candidate: data.candidate,
                  sdpMid: data.sdpMid !== null && data.sdpMid !== undefined ? String(data.sdpMid) : undefined,
                  sdpMLineIndex: typeof data.sdpMLineIndex === "number" ? data.sdpMLineIndex : undefined,
                  usernameFragment: data.usernameFragment || undefined,
                });
              }
            }
          });
          if (incomingBatch.length > 0) {
            if (role === "caller") {
              stats.heardCallerCount += incomingBatch.length;
            } else {
              stats.heardCalleeCount += incomingBatch.length;
            }
          }
          if (incomingBatch.length > 1) {
            incomingBatch.sort(
              (a, b) => this.getIcePriorityRank(a.candidate) - this.getIcePriorityRank(b.candidate)
            );
          }
          incomingBatch.forEach((cand) => {
            const candTyp = (/\styp\s+([a-z0-9_]+)/i.exec(cand.candidate || "")?.[1] || "unknown").toLowerCase();
            console.log(`[SIGNALING] ${role.toUpperCase()}_ICE_RECEIVED`);
            console.log(`[WEBRTC] Candidate received (from=${role}, type=${candTyp})`);
            onCandidate(cand);
          });
        },
        (err: any) => {
          const formattedErr = this.formatSignalingError(err);
          const shortErr = String(err?.code || err?.message || err || "err").slice(0, 64);
          if (role === "caller") {
            stats.lastListenCallerErr = shortErr;
          } else {
            stats.lastListenCalleeErr = shortErr;
          }
          console.error(
            `[SIGNALING] Error listening to ${colName} on ${callId} (attempt=${retryAttempt + 1}, err=${formattedErr}):`,
            err
          );
          if (currentUnsub) {
            try {
              currentUnsub();
            } catch (_) {
              // INTENTIONAL: ICE listener teardown before retry.
            }
            currentUnsub = null;
          }
          if (isFirestoreQuotaExceededError(err)) {
            retryAttempt = ICE_LISTEN_RETRY_DELAYS_MS.length;
            return;
          }
          if (!disposed && !this.isCallTerminated(callId) && retryAttempt < ICE_LISTEN_RETRY_DELAYS_MS.length) {
            const delayMs = ICE_LISTEN_RETRY_DELAYS_MS[retryAttempt++];
            retryTimer = setTimeout(() => {
              retryTimer = null;
              attach();
            }, delayMs);
          }
        }
      );
    };

    attach();

    const wrappedIceUnsub = () => {
      this.removeCallListener(callId, wrappedIceUnsub);
      disposed = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (currentUnsub) {
        try {
          currentUnsub();
        } catch (_) {
          // INTENTIONAL: ICE listener teardown on caller dispose.
        }
        currentUnsub = null;
      }
    };
    this.trackCallListener(callId, wrappedIceUnsub);
    return wrappedIceUnsub;
  }

  /**
   * Subscribe to ICE candidates added by the Caller (used by Callee)
   */
  public listenToCallerCandidates(
    callId: string,
    onCandidate: (candidate: RTCIceCandidateInit) => void
  ): Unsubscribe {
    return this.subscribeToIceCandidates("caller", callId, onCandidate);
  }

  /**
   * Subscribe to ICE candidates added by the Callee (used by Caller)
   */
  public listenToCalleeCandidates(
    callId: string,
    onCandidate: (candidate: RTCIceCandidateInit) => void
  ): Unsubscribe {
    return this.subscribeToIceCandidates("callee", callId, onCandidate);
  }

  /**
   * One-shot fetch of pre-existing caller ICE candidates from Firestore
   */
  public async getCallerCandidates(callId: string): Promise<RTCIceCandidateInit[]> {
    if (this.isCallTerminated(callId)) return [];
    try {
      const candidatesCol = collection(db, "calls", callId, "callerCandidates");
      const snap = await getDocs(query(candidatesCol, limit(60)));
      const candidates: RTCIceCandidateInit[] = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data() as IceCandidatePayload;
        if (data && data.candidate) {
          candidates.push({
            candidate: data.candidate,
            sdpMid: data.sdpMid !== null && data.sdpMid !== undefined ? String(data.sdpMid) : undefined,
            sdpMLineIndex: typeof data.sdpMLineIndex === "number" ? data.sdpMLineIndex : undefined,
            usernameFragment: data.usernameFragment || undefined,
          });
        }
      });
      console.log(`[SIGNALING] Fetched ${candidates.length} pre-existing caller candidates for call ${callId}`);
      return candidates;
    } catch (err) {
      console.warn(`[Signaling] Error fetching existing caller candidates for ${callId}:`, err);
      return [];
    }
  }

  /**
   * One-shot fetch of pre-existing callee ICE candidates from Firestore
   */
  public async getCalleeCandidates(callId: string): Promise<RTCIceCandidateInit[]> {
    if (this.isCallTerminated(callId)) return [];
    try {
      const candidatesCol = collection(db, "calls", callId, "calleeCandidates");
      const snap = await getDocs(query(candidatesCol, limit(60)));
      const candidates: RTCIceCandidateInit[] = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data() as IceCandidatePayload;
        if (data && data.candidate) {
          candidates.push({
            candidate: data.candidate,
            sdpMid: data.sdpMid !== null && data.sdpMid !== undefined ? String(data.sdpMid) : undefined,
            sdpMLineIndex: typeof data.sdpMLineIndex === "number" ? data.sdpMLineIndex : undefined,
            usernameFragment: data.usernameFragment || undefined,
          });
        }
      });
      console.log(`[SIGNALING] Fetched ${candidates.length} pre-existing callee candidates for call ${callId}`);
      return candidates;
    } catch (err) {
      console.warn(`[Signaling] Error fetching existing callee candidates for ${callId}:`, err);
      return [];
    }
  }

  /**
   * Fetch current call document once
   */
  public async getCall(
    callId: string,
    options?: { throwOnError?: boolean }
  ): Promise<CallSignalingData | null> {
    try {
      const callDocRef = doc(db, "calls", callId);
      const snap = await getDoc(callDocRef);
      if (!snap.exists()) return null;
      return snap.data() as CallSignalingData;
    } catch (err) {
      console.warn(`[Signaling] Error getting call ${callId}:`, err);
      if (options?.throwOnError) {
        throw err;
      }
      return null;
    }
  }

  /**
   * Listen for real-time incoming calls where receiverId === currentUserId and status === "calling"
   */
  public listenToIncomingCalls(
    currentUserId: string,
    onIncomingCall: (callData: CallSignalingData) => void,
    onError?: (error: Error) => void,
    onCallCancelled?: (callId: string) => void
  ): Unsubscribe {
    // Unsubscribe previous incoming listener to prevent duplicate listeners
    if (this.activeIncomingUnsubscribe) {
      console.log(`[Signaling] Unsubscribing previous incoming listener for user: ${currentUserId}`);
      this.activeIncomingUnsubscribe();
      this.activeIncomingUnsubscribe = null;
    }

    // If user switched accounts on this device, purge transient lock/notification state from prior account
    if (this.lastListeningUserId && this.lastListeningUserId !== currentUserId) {
      this.resetAllStateOnSignOut();
    }
    this.lastListeningUserId = currentUserId;

    const callsCol = collection(db, "calls");
    // Single-field equality filter: Never requires a composite index in Firestore!
    const qIncoming = query(
      callsCol,
      where("receiverId", "==", currentUserId)
    );

    let isInitialSnapshot = true;
    let hasSeenServerSnapshot = false;

    const unsubscribe = onSnapshot(
      qIncoming,
      (snapshot) => {
        const processingInitialSnapshot = isInitialSnapshot;
        isInitialSnapshot = false;
        const isFromCache = Boolean(snapshot.metadata?.fromCache);
        const isWarmUpSnapshot = processingInitialSnapshot || !hasSeenServerSnapshot || isFromCache;

        snapshot.docChanges().forEach((change) => {
          if (change.type === "removed") {
            const removedCallId = change.doc.id;
            this.endedCallIds.add(removedCallId);
            this.handledCallIds.add(removedCallId);
            // CRITICAL: If this call is currently active or being answered by this device, DO NOT cancel or terminate!
            if (this.activeCallId === removedCallId || this.isCallAccepted(removedCallId)) {
              console.log(`[Signaling] Call ${removedCallId} transitioned out of incoming state (now active/accepted). Retaining.`);
              return;
            }

            console.log(`[Signaling] Incoming call removed/cancelled by caller before answer: ${removedCallId}`);
            stopIncomingCallRingtone(removedCallId);
            onCallCancelled?.(removedCallId);
            return;
          }

          if (change.type === "added" || change.type === "modified") {
            const data = {
              ...(change.doc.data({ serverTimestamps: "estimate" }) as any),
              id: change.doc.id,
            } as CallSignalingData;
            const callId = data.id || (data as any).callId;
            if (!isValidCallId(callId)) return;

            // 0. RACE PROTECTION: Only drop if this SPECIFIC callId has already been ended
            if (this.isCallTerminated(callId)) {
              return;
            }

            const fingerprint = this.getEventFingerprint(data);

            // 1. Ignore if current user is caller (must never notify caller of own call)
            if (data.callerId === currentUserId) {
              return;
            }

            // 2. Ignore if receiver is not current user
            if (data.receiverId !== currentUserId) {
              return;
            }

            if (data.callerId && data.receiverId) {
              this.callParticipantCache.set(callId, { callerId: data.callerId, receiverId: data.receiverId });
            }

            // 3. Ignore non-calling and non-ringing status
            if (data.status !== "calling" && data.status !== "ringing") {
              if (
                data.status === "ended" ||
                (data.status as any) === "cancelled" ||
                data.status === "rejected" ||
                data.status === "missed" ||
                (data.status as any) === "busy"
              ) {
                this.endedCallIds.add(callId);
                this.handledCallIds.add(callId);
                this.acceptedCallIds.delete(callId);
                if (data.sessionId && data.endReason !== "glare_merged") {
                  this.terminateSession(data.sessionId, callId, data.endReason || "Call ended");
                }
                console.log(`[Signaling] Call ${callId} status transitioned to ${data.status} (${data.endReason || ""})`);
                stopIncomingCallRingtone(callId);
                onCallCancelled?.(callId);
              }
              return;
            }

            // 4. Ignore already ended, accepted, or notified calls / fingerprints
            // Never re-trigger incoming call UI when SDP offer attaches asynchronously to an already-notified call
            if (
              this.endedCallIds.has(callId) ||
              this.notifiedCallIds.has(callId) ||
              this.activeCallId === callId ||
              this.isCallAccepted(callId) ||
              this.handledFingerprints.has(fingerprint)
            ) {
              return;
            }

            // 5. Strict Canonical Stale / Phantom / Future Call Validation
            const rawTs = (data as any).createdTimestamp ?? data.createdAt;
            const validation = validateIncomingCallEvent({
              callId,
              callerId: data.callerId,
              receiverId: data.receiverId,
              currentUserId,
              timestamp: rawTs,
            });

            if (!validation.valid) {
              console.log(
                `[Signaling] Ignoring invalid/stale call: ${callId} (warmUp=${isWarmUpSnapshot}, reason=${validation.reason})`
              );
              this.endedCallIds.add(callId);
              this.markCallHandled(callId);
              this.handledFingerprints.add(fingerprint);
              return;
            }

            // 6. Verify relationship eligibility (accepted DM, mutual follow, or active Swap session)
            // before ever surfacing incoming call UI/ringtone to the recipient.
            this.handledFingerprints.add(fingerprint);
            void verifyCallEligibility({
              callerId: data.callerId,
              receiverId: currentUserId,
              conversationId: data.conversationId,
              sessionId: data.sessionId,
              bypassCache: true,
            })
              .then((eligibility) => {
                if (
                  this.endedCallIds.has(callId) ||
                  this.isCallTerminated(callId) ||
                  this.notifiedCallIds.has(callId) ||
                  this.activeCallId === callId ||
                  this.isCallAccepted(callId)
                ) {
                  return;
                }
                if (!eligibility.allowed) {
                  const reason = eligibility.reason || "ineligible";
                  const isTemporaryEligibilityErr =
                    /unable to verify|quota|network|offline|unavailable|timeout|failed to fetch|resource-exhausted/i.test(
                      reason
                    );
                  if (isTemporaryEligibilityErr) {
                    this.handledFingerprints.delete(fingerprint);
                    console.warn(
                      `[Signaling] Temporary eligibility error for incoming call, will retry on next snapshot: callId=${callId} reason=${reason}`
                    );
                    return;
                  }
                  console.log(
                    `[Signaling] Blocked unauthorized incoming call ${callId} from ${data.callerId}: ${eligibility.reason}`
                  );
                  this.endedCallIds.add(callId);
                  this.markCallHandled(callId);
                  return;
                }
                this.notifiedCallIds.add(callId);
                this.markCallHandled(callId);
                console.log(`[TIMING] T4_CALLEE_RECEIVED_CALL: callId=${callId} caller=${data.callerName} hasOffer=${Boolean(data.offer)}`);
                console.log(`[Signaling] INCOMING_CALL_RECEIVED for user ${currentUserId} callId=${callId} (caller=${data.callerName})`);
                onIncomingCall(data);
              })
              .catch((err) => {
                logWarn("call.incoming.eligibility", err);
              });
          }
        });

        if (!isFromCache) {
          hasSeenServerSnapshot = true;
        }
      },
      (err) => {
        console.warn(`[Signaling] Error listening for incoming calls:`, err);
        onError?.(err);
      }
    );

    this.activeIncomingUnsubscribe = unsubscribe;
    return () => {
      if (this.activeIncomingUnsubscribe === unsubscribe) {
        this.activeIncomingUnsubscribe = null;
      }
      unsubscribe();
    };
  }
}

export const callSignalingService = new CallSignalingService();

export type CallHistoryStatus =
  | "accepted"
  | "completed"
  | "ended"
  | "missed"
  | "unanswered"
  | "declined"
  | "failed";

export interface LogCallParams {
  conversationId: string;
  callId: string;
  callType: "video" | "audio";
  status: CallHistoryStatus;
  durationSeconds?: number;
  callerId: string;
  callerName?: string;
  receiverId: string;
  receiverName?: string;
  currentUserId: string;
}

const CALL_LOG_STATUS_PRIORITY: Record<string, number> = {
  failed: 1,
  unanswered: 2,
  missed: 2,
  declined: 3,
  accepted: 4,
  ended: 5,
  completed: 5,
};

const loggedCallLogKeys = new Set<string>();
const inFlightCallLogWrites = new Map<string, Promise<void>>();

export function formatCallHistoryText(params: {
  callType: "video" | "audio";
  status: CallHistoryStatus;
  durationSeconds?: number;
}): string {
  const { callType, status, durationSeconds = 0 } = params;
  const typeLabel = callType === "video" ? "Video call" : "Voice call";

  if (status === "completed" || status === "ended") {
    if (durationSeconds > 0) {
      const total = Math.floor(durationSeconds);
      const hrs = Math.floor(total / 3600);
      const mins = Math.floor((total % 3600) / 60);
      const secs = total % 60;
      const formattedDuration =
        hrs > 0
          ? `${hrs}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`
          : `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
      return `${typeLabel} · ${formattedDuration}`;
    }
    return `${typeLabel} · Ended`;
  }
  if (status === "accepted") {
    return `${typeLabel} · Accepted`;
  }
  if (status === "declined") {
    return "Call declined";
  }
  if (status === "unanswered") {
    return callType === "video" ? "Unanswered video call" : "Unanswered voice call";
  }
  if (status === "missed") {
    return callType === "video" ? "Missed video call" : "Missed voice call";
  }
  return "Unable to connect";
}

export function shouldUpgradeCallLog(params: {
  existingStatus?: string;
  existingDuration?: number;
  incomingStatus: CallHistoryStatus;
  incomingDuration?: number;
}): boolean {
  const existingPriority =
    CALL_LOG_STATUS_PRIORITY[String(params.existingStatus || "").toLowerCase()] || 0;
  const incomingPriority =
    CALL_LOG_STATUS_PRIORITY[String(params.incomingStatus || "").toLowerCase()] || 0;
  const existingDuration = Math.max(0, Math.floor(Number(params.existingDuration || 0)));
  const incomingDuration = Math.max(0, Math.floor(Number(params.incomingDuration || 0)));

  if (existingPriority > incomingPriority) {
    return false;
  }
  if (existingPriority === incomingPriority && existingDuration >= incomingDuration) {
    return false;
  }
  return true;
}

export async function logCallToConversation(params: LogCallParams): Promise<void> {
  const { conversationId, callId } = params;
  if (!conversationId || !callId) return;

  const cleanDuration = Math.max(0, Math.floor(Number(params.durationSeconds || 0)));
  const dedupKey = `${conversationId}_${callId}_${params.status}_${cleanDuration}`;
  if (loggedCallLogKeys.has(dedupKey)) {
    return;
  }

  const queueKey = `${conversationId}_${callId}`;
  const previousWrite = inFlightCallLogWrites.get(queueKey) || Promise.resolve();
  const currentWrite = previousWrite
    .catch(() => {
      // INTENTIONAL: Prior serialized write logged its own warning; proceed with next state transition.
    })
    .then(async () => {
      await executeLogCallToConversation({ ...params, durationSeconds: cleanDuration }, dedupKey);
    });

  inFlightCallLogWrites.set(queueKey, currentWrite);
  try {
    await currentWrite;
  } finally {
    if (inFlightCallLogWrites.get(queueKey) === currentWrite) {
      inFlightCallLogWrites.delete(queueKey);
    }
  }
}

async function executeLogCallToConversation(params: LogCallParams, dedupKey: string): Promise<void> {
  const {
    conversationId,
    callId,
    callType,
    status,
    durationSeconds = 0,
    callerId,
    callerName,
    receiverId,
    receiverName,
    currentUserId,
  } = params;

  if (loggedCallLogKeys.has(dedupKey)) {
    return;
  }
  loggedCallLogKeys.add(dedupKey);
  if (loggedCallLogKeys.size > 500) {
    const first = loggedCallLogKeys.values().next().value;
    if (first) loggedCallLogKeys.delete(first);
  }

  const normalizedDuration =
    status === "completed" || status === "ended" ? Math.max(0, Math.floor(durationSeconds)) : 0;
  const text = formatCallHistoryText({
    callType,
    status,
    durationSeconds: normalizedDuration,
  });

  const callDocMsgId = `call_${callId}`;

  try {
    const isLegacy = conversationId.startsWith("legacy_");
    const collectionName = isLegacy ? "chats" : "conversations";
    const msgRef = doc(db, collectionName, conversationId, "messages", callDocMsgId);
    const convRef = doc(db, collectionName, conversationId);
    const sender = currentUserId || callerId;

    const callDataPayload = {
      callId,
      callType,
      status,
      durationSeconds: normalizedDuration,
      callerId,
      callerName: callerName || "Member",
      receiverId,
      receiverName: receiverName || "Member",
    };

    const existingSnap = await getDoc(msgRef).catch((err) => {
      logWarn("call.history.msgRead", err);
      return null;
    });

    const applyUpdate = async (existingData: any) => {
      const existingStatus = String(existingData?.callData?.status || "").toLowerCase();
      const existingDuration = Number(existingData?.callData?.durationSeconds || 0);
      if (
        !shouldUpgradeCallLog({
          existingStatus,
          existingDuration,
          incomingStatus: status,
          incomingDuration: normalizedDuration,
        })
      ) {
        return;
      }

      const now = serverTimestamp();
      await updateDoc(msgRef, {
        text,
        type: "call_log",
        status: "delivered",
        updatedAt: now,
        callData: {
          ...callDataPayload,
          callerId: callDataPayload.callerId || existingData?.callData?.callerId || sender,
          receiverId: callDataPayload.receiverId || existingData?.callData?.receiverId || "",
        },
      });

      await updateDoc(convRef, {
        lastMessage: text,
        lastMessageSenderId: existingData?.senderId || sender,
        lastMessageTime: now,
        lastMessageAt: now,
        updatedAt: now,
        hasCalls: true,
      }).catch((err) => {
        logWarn("call.history.convUpdate", err);
      });

      console.log(`[Signaling] Call log upgraded in conversation "${conversationId}": ${text}`);
    };

    if (existingSnap && existingSnap.exists()) {
      await applyUpdate(existingSnap.data());
      return;
    }

    const now = serverTimestamp();

    try {
      await setDoc(msgRef, {
        id: callDocMsgId,
        senderId: sender,
        text,
        createdAt: now,
        timestamp: now,
        updatedAt: now,
        type: "call_log",
        status: "delivered",
        callData: callDataPayload,
      });
    } catch (writeErr) {
      // Handle race condition where the other participant created call_${callId} milliseconds earlier:
      // re-read the document and upgrade it in-place if incoming priority is higher.
      const retrySnap = await getDoc(msgRef).catch((readErr) => {
        logWarn("call.history.msgRetryRead", readErr);
        return null;
      });
      if (retrySnap && retrySnap.exists()) {
        await applyUpdate(retrySnap.data());
        return;
      }
      throw writeErr;
    }

    await updateDoc(convRef, {
      lastMessage: text,
      lastMessageSenderId: sender,
      lastMessageTime: now,
      lastMessageAt: now,
      updatedAt: now,
      hasCalls: true,
    }).catch((err) => {
      logWarn("call.history.convUpdate", err);
    });

    console.log(`[Signaling] Call logged to conversation "${conversationId}": ${text}`);
  } catch (err) {
    console.warn(`[Signaling] Non-fatal error logging call to conversation:`, err);
  }
}

