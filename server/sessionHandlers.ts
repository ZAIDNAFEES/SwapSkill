import { App, cert, getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, Firestore, getFirestore } from "firebase-admin/firestore";
import {
  applyStrictCors,
  checkRateLimit,
  DEFAULT_DATABASE_ID,
  DEFAULT_PROJECT_ID,
  extractBearerOrBodyToken,
  getCandidateDatabaseIds,
  getClientIp,
  getServiceAccountCredentials,
  isValidFirestoreDocId,
  sanitizeServerError,
  verifyFirebaseIdTokenStrict,
} from "./securityUtils.js";

export const SESSION_REWARD_CONFIG = {
  MIN_OVERLAP_SECONDS: 300,
  HEARTBEAT_INTERVAL_SECONDS: 30,
  HEARTBEAT_STALE_SECONDS: 45,
  MAX_REWARDED_SESSIONS_PER_PAIR_PER_DAY: 1,
} as const;

export interface PresenceUserRecord {
  active: boolean;
  joinedAtMs: number | null;
  lastHeartbeatMs: number | null;
}

export interface ServerPresenceState {
  users: Record<string, PresenceUserRecord>;
  lastTickMs: number;
  verifiedOverlapMs: number;
  verifiedOverlapSeconds: number;
}

export type SessionPresenceEvent = "join" | "heartbeat" | "leave" | "finalize";

let cachedSessionApp: App | null = null;
const sessionDbCache = new Map<string, Firestore>();

function getSessionAdminApp(): App | null {
  if (cachedSessionApp) return cachedSessionApp;
  const existing = getApps();
  if (existing.length > 0 && existing[0]) {
    cachedSessionApp = existing[0];
    return cachedSessionApp;
  }

  const sa = getServiceAccountCredentials();
  if (sa) {
    try {
      cachedSessionApp = initializeApp({
        credential: cert({
          projectId: sa.project_id || DEFAULT_PROJECT_ID,
          clientEmail: sa.client_email,
          privateKey: sa.private_key,
        }),
        projectId: sa.project_id || DEFAULT_PROJECT_ID,
      });
      return cachedSessionApp;
    } catch (err) {
      console.warn("[SessionHandlers] Admin init with service account failed:", err);
    }
  }

  try {
    cachedSessionApp = initializeApp({ projectId: DEFAULT_PROJECT_ID });
    return cachedSessionApp;
  } catch {
    return null;
  }
}

export function getSessionFirestore(req?: any, injectedDb?: Firestore | null): Firestore | null {
  if (injectedDb) return injectedDb;
  const app = getSessionAdminApp();
  if (!app) return null;

  const candidates = getCandidateDatabaseIds(req);
  const dbId = candidates[0] || DEFAULT_DATABASE_ID || "(default)";
  const cached = sessionDbCache.get(dbId);
  if (cached) return cached;

  try {
    const db = dbId && dbId !== "(default)" ? getFirestore(app, dbId) : getFirestore(app);
    sessionDbCache.set(dbId, db);
    return db;
  } catch (err) {
    console.warn(`[SessionHandlers] Failed to open Firestore (${dbId}):`, err);
    return null;
  }
}

function parseJsonBody(req: any): Record<string, any> {
  const rawBody = req?.body;
  if (!rawBody) return {};
  if (typeof rawBody === "string") {
    try {
      const parsed = JSON.parse(rawBody);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof rawBody === "object" ? rawBody : {};
}

export function resolveSessionAction(req: any): string {
  const paramAction = req?.params?.action || req?.query?.action;
  if (Array.isArray(paramAction) && paramAction.length > 0) {
    return String(paramAction[paramAction.length - 1] || "").trim().toLowerCase();
  }
  if (typeof paramAction === "string" && paramAction.trim()) {
    return paramAction.trim().toLowerCase();
  }
  const urlPath = String(req?.path || req?.url || "").split("?")[0];
  const segments = urlPath.split("/").filter(Boolean);
  return (segments[segments.length - 1] || "").trim().toLowerCase();
}

export function canonicalPairId(uidA: string, uidB: string): string {
  return [uidA, uidB].sort().join("_");
}

export function getUtcDateKey(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function normalizeUserRecord(raw: any): PresenceUserRecord {
  return {
    active: raw?.active === true,
    joinedAtMs: typeof raw?.joinedAtMs === "number" && Number.isFinite(raw.joinedAtMs) ? raw.joinedAtMs : null,
    lastHeartbeatMs:
      typeof raw?.lastHeartbeatMs === "number" && Number.isFinite(raw.lastHeartbeatMs)
        ? raw.lastHeartbeatMs
        : null,
  };
}

/**
 * Pure strict dual check-in overlap calculator.
 * Accrues time ONLY across intervals where BOTH users are active AND neither user's heartbeat
 * has expired beyond HEARTBEAT_STALE_SECONDS. Never computes now - max(joinA, joinB).
 */
export function advanceOverlapState(params: {
  currentState: any;
  fallbackOverlapSeconds?: number;
  participantA: string;
  participantB: string;
  actingUid: string;
  event: SessionPresenceEvent;
  nowMs: number;
  config?: { HEARTBEAT_STALE_SECONDS: number };
}): {
  serverPresence: ServerPresenceState;
  verifiedOverlapSeconds: number;
  liveParticipants: string[];
  bothJoined: boolean;
} {
  const {
    currentState,
    fallbackOverlapSeconds = 0,
    participantA,
    participantB,
    actingUid,
    event,
    nowMs,
    config = SESSION_REWARD_CONFIG,
  } = params;

  const staleWindowMs = Math.max(1, config.HEARTBEAT_STALE_SECONDS) * 1000;
  const rawUsers = currentState?.users && typeof currentState.users === "object" ? currentState.users : {};
  const userA = normalizeUserRecord(rawUsers[participantA]);
  const userB = normalizeUserRecord(rawUsers[participantB]);

  const rawOverlapMs =
    typeof currentState?.verifiedOverlapMs === "number" && Number.isFinite(currentState.verifiedOverlapMs)
      ? currentState.verifiedOverlapMs
      : Math.max(0, Number(currentState?.verifiedOverlapSeconds ?? fallbackOverlapSeconds) || 0) * 1000;

  let verifiedOverlapMs = Math.max(0, rawOverlapMs);
  const lastTickMs =
    typeof currentState?.lastTickMs === "number" && Number.isFinite(currentState.lastTickMs)
      ? currentState.lastTickMs
      : 0;

  if (lastTickMs > 0 && nowMs > lastTickMs) {
    if (
      userA.active &&
      userB.active &&
      userA.lastHeartbeatMs !== null &&
      userB.lastHeartbeatMs !== null
    ) {
      const expiresAMs = userA.lastHeartbeatMs + staleWindowMs;
      const expiresBMs = userB.lastHeartbeatMs + staleWindowMs;
      const overlapEndMs = Math.min(nowMs, expiresAMs, expiresBMs);
      if (overlapEndMs > lastTickMs) {
        verifiedOverlapMs += overlapEndMs - lastTickMs;
      }
    }
  }

  // Expire any stale participant whose heartbeat deadline has already passed
  if (userA.active && (userA.lastHeartbeatMs === null || nowMs > userA.lastHeartbeatMs + staleWindowMs)) {
    userA.active = false;
  }
  if (userB.active && (userB.lastHeartbeatMs === null || nowMs > userB.lastHeartbeatMs + staleWindowMs)) {
    userB.active = false;
  }

  const users: Record<string, PresenceUserRecord> = {
    [participantA]: userA,
    [participantB]: userB,
  };

  const actingRecord = users[actingUid];
  if (actingRecord) {
    if (event === "join" || event === "heartbeat") {
      actingRecord.active = true;
      actingRecord.lastHeartbeatMs = nowMs;
      if (actingRecord.joinedAtMs === null) {
        actingRecord.joinedAtMs = nowMs;
      }
    } else if (event === "leave") {
      actingRecord.active = false;
    }
  }

  if (event === "finalize") {
    users[participantA].active = false;
    users[participantB].active = false;
  }

  const verifiedOverlapSeconds = Math.floor(verifiedOverlapMs / 1000);
  const newLastTickMs = Math.max(lastTickMs, nowMs);
  const liveParticipants = [participantA, participantB].filter((uid) => users[uid]?.active === true);
  const bothJoined = users[participantA].joinedAtMs !== null && users[participantB].joinedAtMs !== null;

  return {
    serverPresence: {
      users,
      lastTickMs: newLastTickMs,
      verifiedOverlapMs,
      verifiedOverlapSeconds,
    },
    verifiedOverlapSeconds,
    liveParticipants,
    bothJoined,
  };
}

class SessionHttpError extends Error {
  statusCode: number;
  code: string;
  constructor(statusCode: number, message: string, code = "BAD_REQUEST") {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function mapSessionError(err: any): { status: number; code: string; message: string } {
  if (typeof err?.statusCode === "number") {
    return {
      status: err.statusCode,
      code: err.code || "BAD_REQUEST",
      message: String(err.message || "Request failed."),
    };
  }
  const msg = String(err?.message || err || "");
  if (
    msg.includes("Could not load the default credentials") ||
    msg.includes("PERMISSION_DENIED") ||
    msg.includes("Unauthenticated") ||
    msg.includes("Missing or insufficient permissions") ||
    err?.code === 7 ||
    err?.code === 16
  ) {
    return {
      status: 503,
      code: "ADMIN_DB_UNAVAILABLE",
      message: "Database service unavailable for session verification.",
    };
  }
  return {
    status: 500,
    code: "INTERNAL_ERROR",
    message: sanitizeServerError(err, "Failed to process session action."),
  };
}

export async function handleSessionAction(
  req: any,
  res: any,
  injectedDb?: Firestore | null
) {
  const { preflightHandled, originAllowed } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;
  if (!originAllowed) {
    return res.status(403).json({ error: "CORS origin not allowed." });
  }
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  const action = resolveSessionAction(req);
  if (action !== "accept" && action !== "join" && action !== "heartbeat" && action !== "leave") {
    return res.status(404).json({ error: "Session action not found." });
  }

  try {
    const token = extractBearerOrBodyToken(req);
    const authUser = token ? await verifyFirebaseIdTokenStrict(token) : null;
    if (!authUser?.uid) {
      return res.status(401).json({ error: "Unauthorized: Valid Firebase authentication token required." });
    }

    const rate = checkRateLimit(`session-${action}:${authUser.uid}:${getClientIp(req)}`, 80, 60_000);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({ error: "Too many session requests. Please wait a moment." });
    }

    const body = parseJsonBody(req);
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!isValidFirestoreDocId(sessionId)) {
      return res.status(400).json({ error: "Valid sessionId is required." });
    }

    if (body.userId && typeof body.userId === "string" && body.userId.trim() !== authUser.uid) {
      return res.status(403).json({ error: "Forbidden: Caller does not match userId." });
    }

    const db = getSessionFirestore(req, injectedDb);
    if (!db) {
      return res.status(503).json({
        error: "Database service unavailable.",
        code: "ADMIN_DB_UNAVAILABLE",
      });
    }

    const sessionRef = db.collection("sessions").doc(sessionId);

    const outcome = await db.runTransaction(async (tx) => {
      const sessionSnap = await tx.get(sessionRef);
      if (!sessionSnap.exists) {
        throw new SessionHttpError(404, "Session document not found.", "NOT_FOUND");
      }

      const sData = sessionSnap.data() || {};
      const teacherId = String(sData.teacherId || "").trim();
      const learnerId = String(sData.learnerId || sData.studentId || "").trim();
      const createdBy = String(sData.createdBy || sData.senderId || "").trim();
      const acceptedBy = String(sData.acceptedBy || "").trim();

      if (!isValidFirestoreDocId(teacherId) || !isValidFirestoreDocId(learnerId) || teacherId === learnerId) {
        throw new SessionHttpError(400, "Invalid session participant pair.", "INVALID_PARTICIPANTS");
      }

      if (authUser.uid !== teacherId && authUser.uid !== learnerId) {
        throw new SessionHttpError(
          403,
          "Forbidden: Authenticated user is not a participant in this session.",
          "FORBIDDEN"
        );
      }

      const partnerId = authUser.uid === teacherId ? learnerId : teacherId;
      const [
        deletedTeacherSnap,
        deletedLearnerSnap,
        blockTeacherSnap,
        blockLearnerSnap,
      ] = await Promise.all([
        tx.get(db.collection("deletedUsers").doc(teacherId)),
        tx.get(db.collection("deletedUsers").doc(learnerId)),
        tx.get(db.collection("users").doc(teacherId).collection("blockedUsers").doc(learnerId)),
        tx.get(db.collection("users").doc(learnerId).collection("blockedUsers").doc(teacherId)),
      ]);

      const isBlockedOrDeleted =
        deletedTeacherSnap.exists ||
        deletedLearnerSnap.exists ||
        blockTeacherSnap.exists ||
        blockLearnerSnap.exists;

      const normalizedStatus = String(sData.status || "").trim().toLowerCase();
      const sessionEnded =
        normalizedStatus === "completed" ||
        sData.sessionEnded === true ||
        sData.isEnded === true;

      if (action === "accept") {
        if (isBlockedOrDeleted) {
          throw new SessionHttpError(
            403,
            "Cannot accept session because a participant account is blocked or deleted.",
            "BLOCKED_OR_DELETED"
          );
        }
        if (["cancelled", "rejected", "declined", "deleted"].includes(normalizedStatus) || sessionEnded) {
          throw new SessionHttpError(409, "Session can no longer be accepted.", "INVALID_STATE");
        }
        if (!createdBy || createdBy === authUser.uid) {
          throw new SessionHttpError(
            403,
            "Session creator cannot accept their own session request.",
            "SELF_ACCEPT_FORBIDDEN"
          );
        }
        if (normalizedStatus === "confirmed" || normalizedStatus === "accepted") {
          if (acceptedBy && acceptedBy !== createdBy) {
            return {
              ok: true,
              action,
              sessionId,
              status: sData.status || "confirmed",
              acceptedBy,
              alreadyAccepted: true,
            };
          }
        }

        tx.update(sessionRef, {
          status: "confirmed",
          acceptedBy: authUser.uid,
          acceptedAt: FieldValue.serverTimestamp(),
        });

        return {
          ok: true,
          action,
          sessionId,
          status: "confirmed",
          acceptedBy: authUser.uid,
          alreadyAccepted: false,
          partnerId,
          skillName: String(sData.skillName || sData.skill || "Skill Exchange"),
          teacherName: String(sData.teacherName || "Partner"),
        };
      }

      // join | heartbeat | leave
      if (["cancelled", "rejected", "declined", "deleted"].includes(normalizedStatus)) {
        throw new SessionHttpError(409, "Session has been cancelled or deleted.", "INVALID_STATE");
      }

      if (sessionEnded) {
        return {
          ok: true,
          action,
          sessionId,
          sessionEnded: true,
          remainingCount: 0,
          verifiedOverlapSeconds: Number(
            sData.verifiedOverlapSeconds ?? sData.serverPresence?.verifiedOverlapSeconds ?? 0
          ),
        };
      }

      if ((action === "join" || action === "heartbeat") && isBlockedOrDeleted) {
        throw new SessionHttpError(
          403,
          "Live session access is blocked because an account is blocked or deleted.",
          "BLOCKED_OR_DELETED"
        );
      }

      // Do not start counting overlap if session has not yet been accepted by the non-creator
      const hasValidNonCreatorAccept =
        Boolean(createdBy) &&
        Boolean(acceptedBy) &&
        createdBy !== acceptedBy &&
        (normalizedStatus === "confirmed" || normalizedStatus === "accepted" || normalizedStatus === "live");

      if ((action === "join" || action === "heartbeat") && !hasValidNonCreatorAccept) {
        throw new SessionHttpError(
          403,
          "Live swap check-in requires the recipient to accept this session first.",
          "SESSION_NOT_ACCEPTED"
        );
      }

      const nowMs = Date.now();
      const overlapRes = advanceOverlapState({
        currentState: sData.serverPresence,
        fallbackOverlapSeconds: Number(sData.verifiedOverlapSeconds || 0),
        participantA: teacherId,
        participantB: learnerId,
        actingUid: authUser.uid,
        event: action,
        nowMs,
      });

      const updatePayload: Record<string, any> = {
        serverPresence: overlapRes.serverPresence,
        verifiedOverlapSeconds: overlapRes.verifiedOverlapSeconds,
        liveParticipants: overlapRes.liveParticipants,
        isLive: overlapRes.liveParticipants.length > 0,
      };

      if (action === "join") {
        updatePayload.hasStartedLive = true;
        updatePayload.lastLiveActivity = FieldValue.serverTimestamp();
        if (!sData.actualStartTime) {
          updatePayload.actualStartTime = FieldValue.serverTimestamp();
        }
      } else if (action === "heartbeat") {
        updatePayload.lastLiveActivity = FieldValue.serverTimestamp();
      } else {
        updatePayload.lastLeaveTime = FieldValue.serverTimestamp();
      }

      tx.update(sessionRef, updatePayload);

      return {
        ok: true,
        action,
        sessionId,
        sessionEnded: false,
        remainingCount: overlapRes.liveParticipants.length,
        liveParticipants: overlapRes.liveParticipants,
        verifiedOverlapSeconds: overlapRes.verifiedOverlapSeconds,
        minOverlapRequiredSeconds: SESSION_REWARD_CONFIG.MIN_OVERLAP_SECONDS,
        bothJoined: overlapRes.bothJoined,
      };
    });

    return res.status(200).json(outcome);
  } catch (err: any) {
    const mapped = mapSessionError(err);
    if (mapped.status >= 500) {
      console.error(`[/api/session/${action} Error]:`, err);
    }
    return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
  }
}
