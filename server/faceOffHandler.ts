import { initializeApp, cert, getApps, App } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue, Firestore } from "firebase-admin/firestore";
import {
  ALLOWED_BATTLE_MODES,
  ALLOWED_DIFFICULTIES,
  ALLOWED_FORMATS,
  ALLOWED_JUDGING_MODES,
  FACE_OFF_MAX_DEADLINE_MS,
  FACE_OFF_MIN_DEADLINE_MS,
  FACE_OFF_REQUIRED_JUDGES,
  FACE_OFF_VOTING_DURATION_MS,
  buildSkillLeaderboardSnapshot,
  calculateFaceOffResult,
  normalizeFaceOffSkillKey,
  sanitizeServerExternalUrl,
  sanitizeServerImageUrl,
  toFaceOffSkillSlug,
} from "./faceOffLogic.js";
import type {
  FaceOffBattle,
  FaceOffBattleMode,
  FaceOffDifficulty,
  FaceOffJudgingMode,
  FaceOffProfile,
  FaceOffSubmission,
  FaceOffSubmissionFormat,
} from "../src/types/faceOff.js";

import {
  applyStrictCors,
  checkRateLimit,
  DEFAULT_DATABASE_ID,
  DEFAULT_PROJECT_ID,
  getClientIp,
  isValidFirestoreDocId,
  verifyFirebaseIdTokenStrict,
} from "./securityUtils.js";

const VERIFICATION_ADMIN_EMAIL = "zaidnafees8321@gmail.com";
const PROJECT_ID = DEFAULT_PROJECT_ID || "swapskill-abbe1";
const PROVISIONED_DB_ID = DEFAULT_DATABASE_ID || "ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238";

let cachedAdminApp: App | null = null;
let adcUnavailable = false;
const firestoreByDbId = new Map<string, Firestore>();
const authVerifyCache = new Map<string, { user: VerifiedUser; expiresAt: number }>();

function hasExplicitAdminCredentials(): boolean {
  return Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT ||
      process.env.FCM_SERVICE_ACCOUNT_KEY ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON ||
      (process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY)
  );
}

export interface VerifiedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
}

function getAllowedDbId(rawHeader?: unknown): string {
  const candidates = [
    PROVISIONED_DB_ID,
    "(default)",
    process.env.FIREBASE_DATABASE_ID,
    process.env.VITE_FIREBASE_DATABASE_ID,
  ]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0 && !v.trim().startsWith("G-"))
    .map((v) => v.trim());

  if (typeof rawHeader === "string") {
    const clean = rawHeader.trim();
    if (candidates.includes(clean)) return clean;
  }

  const envDb = (process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || "").trim();
  if (envDb && !envDb.startsWith("G-")) {
    return envDb;
  }
  return PROVISIONED_DB_ID;
}

function getCandidateFaceOffDbIds(rawHeader?: unknown): string[] {
  const primary = getAllowedDbId(rawHeader);
  const envDb = (process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || "").trim();
  return Array.from(
    new Set(
      [
        primary,
        PROVISIONED_DB_ID,
        ...(envDb && !envDb.startsWith("G-") ? [envDb] : []),
        "(default)",
      ].filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    )
  );
}

function getAdminApp(): App | null {
  if (cachedAdminApp) return cachedAdminApp;

  const existing = getApps();
  if (existing.length > 0 && existing[0]) {
    cachedAdminApp = existing[0];
    return cachedAdminApp;
  }

  const serviceAccountRaw =
    process.env.FIREBASE_SERVICE_ACCOUNT ||
    process.env.FCM_SERVICE_ACCOUNT_KEY ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON;

  if (serviceAccountRaw) {
    try {
      let parsed: any = null;
      try {
        parsed = JSON.parse(serviceAccountRaw);
      } catch {
        parsed = JSON.parse(Buffer.from(serviceAccountRaw, "base64").toString("utf8"));
      }
      if (parsed?.private_key && parsed?.client_email) {
        parsed.private_key = String(parsed.private_key).replace(/\\n/g, "\n");
        cachedAdminApp = initializeApp({
          credential: cert(parsed),
          projectId: parsed.project_id || PROJECT_ID,
        });
        return cachedAdminApp;
      }
    } catch (err) {
      console.warn("[FaceOff Admin] Failed to parse service account JSON:", err);
    }
  }

  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY;
  if (clientEmail && privateKey) {
    cachedAdminApp = initializeApp({
      credential: cert({
        projectId: PROJECT_ID,
        clientEmail,
        privateKey: privateKey.replace(/\\n/g, "\n"),
      }),
      projectId: PROJECT_ID,
    });
    return cachedAdminApp;
  }

  try {
    cachedAdminApp = initializeApp({ projectId: PROJECT_ID });
    return cachedAdminApp;
  } catch {
    return null;
  }
}

function getAdminDb(dbId: string): Firestore | null {
  const app = getAdminApp();
  if (!app) return null;

  const key = dbId || "(default)";
  const existing = firestoreByDbId.get(key);
  if (existing) return existing;

  try {
    const db = key === "(default)" ? getFirestore(app) : getFirestore(app, key);
    firestoreByDbId.set(key, db);
    return db;
  } catch (err) {
    console.warn(`[FaceOff Admin] getFirestore(${key}) failed:`, err);
    return null;
  }
}

async function verifyBearerUser(authHeader: unknown): Promise<VerifiedUser | null> {
  if (typeof authHeader !== "string") return null;
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : authHeader.trim();
  if (!token) return null;

  const cached = authVerifyCache.get(token);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.user;
  }

  const app = getAdminApp();
  if (app) {
    try {
      const decoded = await getAuth(app).verifyIdToken(token);
      const verified: VerifiedUser = {
        uid: decoded.uid,
        email: String(decoded.email || ""),
        emailVerified: Boolean(decoded.email_verified),
      };
      authVerifyCache.set(token, { user: verified, expiresAt: Date.now() + 5 * 60 * 1000 });
      return verified;
    } catch {
      // Fallback to Identity Toolkit token lookup if local credentials aren't bound
    }
  }

  const strictVerified = await verifyFirebaseIdTokenStrict(token);
  if (!strictVerified?.uid) {
    return null;
  }
  const verified: VerifiedUser = {
    uid: strictVerified.uid,
    email: String(strictVerified.email || ""),
    emailVerified: Boolean(strictVerified.emailVerified),
  };
  authVerifyCache.set(token, { user: verified, expiresAt: Date.now() + 5 * 60 * 1000 });
  return verified;
}

function isAdminUser(user: VerifiedUser): boolean {
  return user.email.toLowerCase() === VERIFICATION_ADMIN_EMAIL && user.emailVerified === true;
}

function parseJsonBody(rawBody: any): Record<string, any> {
  if (!rawBody) return {};
  if (typeof rawBody === "string") {
    try {
      return JSON.parse(rawBody);
    } catch {
      return {};
    }
  }
  return typeof rawBody === "object" ? rawBody : {};
}

export function resolveAction(req: any): string {
  const routeParam = req?.query?.route ?? req?.params?.route;
  if (Array.isArray(routeParam) && routeParam.length > 0) {
    return String(routeParam[routeParam.length - 1] || "").toLowerCase();
  }
  if (typeof routeParam === "string" && routeParam) {
    return routeParam.split("/").filter(Boolean).pop()?.toLowerCase() || "";
  }
  const urlPath = String(req?.path || req?.url || "").split("?")[0];
  const segments = urlPath.split("/").filter(Boolean);
  return (segments[segments.length - 1] || "").toLowerCase();
}

export function isFirestoreNotFoundError(err: unknown): boolean {
  if (!err || err instanceof HttpError || typeof (err as any)?.statusCode === "number") {
    return false;
  }
  const code = (err as any)?.code;
  if (code === 5 || String(code) === "5" || String(code).toUpperCase() === "NOT_FOUND") {
    return true;
  }
  const msg = String((err as any)?.message || "");
  return /\b5\s+NOT_FOUND\b/i.test(msg) || /\bNOT_FOUND\b/i.test(msg);
}

export function mapAdminDbError(err: any): { status: number; code: string; message: string } {
  const msg = String(err?.message || err || "Unknown server error");
  if (err instanceof HttpError || (err?.statusCode && typeof err.statusCode === "number")) {
    return { status: err.statusCode, code: err.code || "BAD_REQUEST", message: msg };
  }

  const lower = msg.toLowerCase();
  const isUnavailableCredsOrMetadata =
    lower.includes("could not load the default credentials") ||
    lower.includes("unable to detect") ||
    lower.includes("could not refresh access token") ||
    lower.includes("metadata.google.internal") ||
    lower.includes("permission_denied") ||
    lower.includes("unauthenticated") ||
    lower.includes("missing or insufficient permissions") ||
    lower.includes("enotfound") ||
    lower.includes("econnrefused") ||
    isFirestoreNotFoundError(err) ||
    err?.code === 7 ||
    err?.code === 16 ||
    (!hasExplicitAdminCredentials() &&
      (err?.code === 14 ||
        err?.code === 2 ||
        err?.code === 4 ||
        lower.includes("unavailable") ||
        lower.includes("deadline_exceeded")));

  if (isUnavailableCredsOrMetadata) {
    if (!hasExplicitAdminCredentials()) {
      adcUnavailable = true;
    }
    return {
      status: 503,
      code: "ADMIN_DB_UNAVAILABLE",
      message:
        "Server database credentials are not configured yet. Set FIREBASE_SERVICE_ACCOUNT on the server to process Skill Face-Off writes.",
    };
  }
  return { status: 500, code: "INTERNAL_ERROR", message: msg };
}

class HttpError extends Error {
  statusCode: number;
  code: string;
  constructor(statusCode: number, message: string, code = "BAD_REQUEST") {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

async function sendFaceOffNotification(
  db: Firestore,
  recipientId: string,
  payload: {
    senderId: string;
    senderName: string;
    senderPhoto?: string;
    battleId: string;
    message: string;
  }
) {
  if (!recipientId || recipientId === payload.senderId) return;
  try {
    await db
      .collection("users")
      .doc(recipientId)
      .collection("notifications")
      .add({
        type: "faceoff",
        senderId: payload.senderId,
        senderName: payload.senderName,
        senderPhoto: payload.senderPhoto || "",
        referenceId: payload.battleId,
        faceOffBattleId: payload.battleId,
        data: {
          type: "faceoff",
          faceOffBattleId: payload.battleId,
        },
        message: payload.message.slice(0, 200),
        read: false,
        createdAt: FieldValue.serverTimestamp(),
      });
  } catch (err) {
    console.warn("[FaceOff Notification] Could not notify user:", err);
  }
}

async function getUserSummary(db: Firestore, uid: string) {
  const snap = await db.collection("users").doc(uid).get();
  if (!snap.exists) return null;
  const d = snap.data() || {};
  return {
    uid,
    fullName: String(d.fullName || d.displayName || "SwapSkill Member").slice(0, 80),
    username: String(d.username || "").slice(0, 40),
    photoUrl: String(d.photoUrl || d.profilePic || ""),
    verified: Boolean(d.verified === true || d.verificationStatus === "approved"),
  };
}

/**
 * Runs inside an atomic Firestore transaction to finalize voting / judging and award idempotent XP.
 */
async function runFinalizeBattleTransaction(
  db: Firestore,
  battleId: string,
  nowMs: number
): Promise<{ battle: FaceOffBattle; awaitingJudges: boolean; judgeScoresCount: number }> {
  const battleRef = db.collection("faceOffBattles").doc(battleId);
  const judgeScoresCol = battleRef.collection("judgeScores");

  const outcome = await db.runTransaction(async (tx) => {
    const battleSnap = await tx.get(battleRef);
    if (!battleSnap.exists) {
      throw new HttpError(404, "Battle not found.", "NOT_FOUND");
    }

    const battle = { ...(battleSnap.data() as FaceOffBattle), id: battleSnap.id };

    if (battle.status === "completed" && battle.xpAwardedAtMs) {
      return { battle, awaitingJudges: false, judgeScoresCount: battle.finalScores?.judgeCount || 0 };
    }

    if (battle.status !== "voting" && battle.status !== "judging") {
      throw new HttpError(400, `Battle cannot be finalized from status "${battle.status}".`);
    }

    if (!battle.opponentId) {
      throw new HttpError(400, "Battle is missing an opponent.");
    }

    const votingEndsAtMs = Number(battle.votingEndsAtMs || 0);
    if (nowMs < votingEndsAtMs) {
      throw new HttpError(400, "Voting period has not ended yet.");
    }

    const judgeScoresSnap =
      battle.judgingMode === "community_plus_judges" ? await tx.get(judgeScoresCol) : null;
    const judgeScores = judgeScoresSnap
      ? judgeScoresSnap.docs.map((d) => ({
          scoreA: Number(d.data()?.scoreA || 0),
          scoreB: Number(d.data()?.scoreB || 0),
        }))
      : [];

    if (battle.judgingMode === "community_plus_judges" && judgeScores.length < FACE_OFF_REQUIRED_JUDGES) {
      // Lock voting cleanly by moving into judging until all 3 approved judges submit
      if (battle.status !== "judging") {
        tx.update(battleRef, { status: "judging", updatedAtMs: nowMs });
        battle.status = "judging";
        battle.updatedAtMs = nowMs;
      }
      return { battle, awaitingJudges: true, judgeScoresCount: judgeScores.length };
    }

    // All required inputs ready: read both FaceOff profiles & idempotent XP ledger docs BEFORE writing
    const creatorProfileRef = db.collection("faceOffProfiles").doc(battle.creatorId);
    const opponentProfileRef = db.collection("faceOffProfiles").doc(battle.opponentId);
    const creatorLedgerRef = creatorProfileRef.collection("xpLedger").doc(battleId);
    const opponentLedgerRef = opponentProfileRef.collection("xpLedger").doc(battleId);

    const [creatorProfileSnap, opponentProfileSnap, creatorLedgerSnap, opponentLedgerSnap] =
      await Promise.all([
        tx.get(creatorProfileRef),
        tx.get(opponentProfileRef),
        tx.get(creatorLedgerRef),
        tx.get(opponentLedgerRef),
      ]);

    const creatorProfileData = (creatorProfileSnap.data() || {}) as Partial<FaceOffProfile>;
    const opponentProfileData = (opponentProfileSnap.data() || {}) as Partial<FaceOffProfile>;

    const result = calculateFaceOffResult({
      creatorId: battle.creatorId,
      opponentId: battle.opponentId,
      judgingMode: battle.judgingMode,
      votesCountA: battle.votesCountA,
      votesCountB: battle.votesCountB,
      judgeScores,
      calculatedAtMs: nowMs,
      creatorLastRewardDateKey: creatorProfileData.lastRewardDateKey,
      opponentLastRewardDateKey: opponentProfileData.lastRewardDateKey,
    });

    // Idempotent profile updates (only if ledger doesn't already record this battle)
    if (!creatorLedgerSnap.exists) {
      const isWin = result.winnerId === battle.creatorId;
      const isDraw = result.winnerId === "draw";
      const isLoss = !isWin && !isDraw;

      const updatedProfile: FaceOffProfile = {
        uid: battle.creatorId,
        fullName: battle.creatorName,
        username: battle.creatorUsername,
        photoUrl: battle.creatorPhoto,
        wins: (creatorProfileData.wins || 0) + (isWin ? 1 : 0),
        losses: (creatorProfileData.losses || 0) + (isLoss ? 1 : 0),
        draws: (creatorProfileData.draws || 0) + (isDraw ? 1 : 0),
        totalBattles: (creatorProfileData.totalBattles || 0) + 1,
        xp: (creatorProfileData.xp || 0) + result.creatorXpDelta,
        lastRewardDateKey: result.dateKey,
        lastBattleId: battleId,
        xpAchievedAtMs: nowMs,
        updatedAtMs: nowMs,
      };
      tx.set(creatorProfileRef, updatedProfile, { merge: true });
      tx.set(creatorLedgerRef, {
        battleId,
        uid: battle.creatorId,
        xpDelta: result.creatorXpDelta,
        outcome: isWin ? "win" : isDraw ? "draw" : "loss",
        dateKey: result.dateKey,
        awardedAtMs: nowMs,
      });
    }

    if (!opponentLedgerSnap.exists) {
      const isWin = result.winnerId === battle.opponentId;
      const isDraw = result.winnerId === "draw";
      const isLoss = !isWin && !isDraw;

      const updatedProfile: FaceOffProfile = {
        uid: battle.opponentId,
        fullName: battle.opponentName || "Competitor B",
        username: battle.opponentUsername || "",
        photoUrl: battle.opponentPhoto || "",
        wins: (opponentProfileData.wins || 0) + (isWin ? 1 : 0),
        losses: (opponentProfileData.losses || 0) + (isLoss ? 1 : 0),
        draws: (opponentProfileData.draws || 0) + (isDraw ? 1 : 0),
        totalBattles: (opponentProfileData.totalBattles || 0) + 1,
        xp: (opponentProfileData.xp || 0) + result.opponentXpDelta,
        lastRewardDateKey: result.dateKey,
        lastBattleId: battleId,
        xpAchievedAtMs: nowMs,
        updatedAtMs: nowMs,
      };
      tx.set(opponentProfileRef, updatedProfile, { merge: true });
      tx.set(opponentLedgerRef, {
        battleId,
        uid: battle.opponentId,
        xpDelta: result.opponentXpDelta,
        outcome: isWin ? "win" : isDraw ? "draw" : "loss",
        dateKey: result.dateKey,
        awardedAtMs: nowMs,
      });
    }

    tx.update(battleRef, {
      status: "completed",
      winnerId: result.winnerId,
      finalScores: result.finalScores,
      xpAwardedAtMs: nowMs,
      updatedAtMs: nowMs,
    });

    const completedBattle: FaceOffBattle = {
      ...battle,
      status: "completed",
      winnerId: result.winnerId,
      finalScores: result.finalScores,
      xpAwardedAtMs: nowMs,
      updatedAtMs: nowMs,
    };

    return {
      battle: completedBattle,
      awaitingJudges: false,
      judgeScoresCount: judgeScores.length,
    };
  });

  if (!outcome.awaitingJudges && outcome.battle.status === "completed") {
    const b = outcome.battle;
    const winLabel =
      b.winnerId === "draw"
        ? "It ended in a Draw!"
        : b.winnerId === b.creatorId
        ? `${b.creatorName} won!`
        : `${b.opponentName || "Opponent"} won!`;

    await Promise.all([
      syncServerSkillLeaderboard(db, b.skillName, b.id),
      sendFaceOffNotification(db, b.creatorId, {
        senderId: b.opponentId || "system",
        senderName: "Skill Face-Off",
        battleId: b.id,
        message: `Results are in for "${b.challengeTitle}": ${winLabel} +${b.finalScores?.xpAwarded.creator || 10} XP`,
      }),
      b.opponentId
        ? sendFaceOffNotification(db, b.opponentId, {
            senderId: b.creatorId,
            senderName: "Skill Face-Off",
            battleId: b.id,
            message: `Results are in for "${b.challengeTitle}": ${winLabel} +${b.finalScores?.xpAwarded.opponent || 10} XP`,
          })
        : Promise.resolve(),
    ]);
  }

  return outcome;
}

async function syncServerSkillLeaderboard(
  db: Firestore,
  skillName: string,
  lastBattleId?: string
): Promise<void> {
  const skillKey = normalizeFaceOffSkillKey(skillName);
  if (!skillKey) return;
  try {
    const battlesSnap = await db
      .collection("faceOffBattles")
      .where("skillNameLower", "==", skillKey)
      .limit(500)
      .get();

    const battles: FaceOffBattle[] = [];
    const uidSet = new Set<string>();
    battlesSnap.forEach((docSnap) => {
      const data = { ...(docSnap.data() as FaceOffBattle), id: docSnap.id };
      if (data.status === "completed" && data.opponentId && data.winnerId) {
        battles.push(data);
        if (data.creatorId) uidSet.add(data.creatorId);
        if (data.opponentId) uidSet.add(data.opponentId);
      }
    });

    if (battles.length === 0) return;

    const profileByUid = new Map<string, FaceOffProfile>();
    const excludedUids = new Set<string>();
    const uids = Array.from(uidSet);

    for (let i = 0; i < uids.length; i += 100) {
      const chunk = uids.slice(i, i + 100);
      const profileRefs = chunk.map((uid) => db.collection("faceOffProfiles").doc(uid));
      const suspRefs = chunk.map((uid) => db.collection("battleSuspensions").doc(uid));
      const [profileSnaps, suspSnaps] = await Promise.all([
        db.getAll(...profileRefs),
        db.getAll(...suspRefs),
      ]);
      profileSnaps.forEach((snap) => {
        if (snap.exists) {
          profileByUid.set(snap.id, { ...(snap.data() as FaceOffProfile), uid: snap.id });
        }
      });
      suspSnaps.forEach((snap) => {
        if (snap.exists && snap.data()?.active === true) {
          excludedUids.add(snap.id);
        }
      });
    }

    const snapshot = buildSkillLeaderboardSnapshot({
      skillName,
      battles,
      profileByUid,
      excludedUids,
      lastBattleId,
      nowMs: Date.now(),
    });
    if (!snapshot) return;

    await db
      .collection("faceOffSkillLeaderboards")
      .doc(snapshot.skillSlug || toFaceOffSkillSlug(skillKey))
      .set(snapshot);
  } catch (err) {
    console.warn("[FaceOff SkillLeaderboard Sync] Non-fatal sync warning:", err);
  }
}

export async function handleFaceOffRequest(req: any, res: any) {
  const { preflightHandled, originAllowed } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;
  if (!originAllowed) {
    return res.status(403).json({ error: "CORS origin not allowed." });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  const action = resolveAction(req);
  const authUser = await verifyBearerUser(req.headers?.authorization);
  if (!authUser) {
    return res.status(401).json({ error: "Authentication required." });
  }

  const rate = checkRateLimit(`faceoff:${authUser.uid}:${getClientIp(req)}`, 60, 60_000);
  if (!rate.allowed) {
    res.setHeader("Retry-After", String(rate.retryAfterSeconds));
    return res.status(429).json({ error: "Too many Face-Off requests. Please wait a moment." });
  }

  if (adcUnavailable && !hasExplicitAdminCredentials()) {
    return res.status(503).json({
      error: "Server database credentials are not configured yet (FIREBASE_SERVICE_ACCOUNT required).",
      code: "ADMIN_DB_UNAVAILABLE",
    });
  }

  const body = parseJsonBody(req.body);
  const candidateDbIds = getCandidateFaceOffDbIds(req.headers?.["x-swapskill-db-id"] || body?.dbId);
  const candidateDbs = candidateDbIds
    .map((id) => getAdminDb(id))
    .filter((inst): inst is Firestore => Boolean(inst));

  if (candidateDbs.length === 0) {
    return res.status(503).json({
      error: "Server database credentials are not configured yet (FIREBASE_SERVICE_ACCOUNT required).",
      code: "ADMIN_DB_UNAVAILABLE",
    });
  }

  const nowMs = Date.now();

  const executeOnDb = async (db: Firestore): Promise<{ status: number; payload: Record<string, any> }> => {
    // 1. CREATE BATTLE
    if (action === "create") {
      const skillName = String(body.skillName || "").trim();
      const challengeTitle = String(body.challengeTitle || "").trim();
      const description = String(body.description || "").trim();
      const difficulty = String(body.difficulty || "Intermediate") as FaceOffDifficulty;
      const submissionFormat = String(body.submissionFormat || "image") as FaceOffSubmissionFormat;
      const battleMode = String(body.battleMode || "open") as FaceOffBattleMode;
      const judgingMode = String(body.judgingMode || "community_only") as FaceOffJudgingMode;
      const submissionDeadlineMs = Number(body.submissionDeadlineMs || 0);
      const rawRefImage = body.referenceImageUrl ? sanitizeServerImageUrl(body.referenceImageUrl) : "";
      const rawRefVideo = body.referenceVideoUrl ? sanitizeServerExternalUrl(body.referenceVideoUrl) || "" : "";

      if (skillName.length < 2 || skillName.length > 60) {
        throw new HttpError(400, "Skill name must be between 2 and 60 characters.");
      }
      if (challengeTitle.length < 3 || challengeTitle.length > 120) {
        throw new HttpError(400, "Challenge title must be between 3 and 120 characters.");
      }
      if (description.length < 5 || description.length > 1500) {
        throw new HttpError(400, "Challenge description must be between 5 and 1500 characters.");
      }
      if (!ALLOWED_DIFFICULTIES.includes(difficulty)) {
        throw new HttpError(400, "Invalid difficulty level.");
      }
      if (!ALLOWED_FORMATS.includes(submissionFormat)) {
        throw new HttpError(400, "Invalid submission format.");
      }
      if (!ALLOWED_BATTLE_MODES.includes(battleMode)) {
        throw new HttpError(400, "Invalid battle mode.");
      }
      if (!ALLOWED_JUDGING_MODES.includes(judgingMode)) {
        throw new HttpError(400, "Invalid judging mode.");
      }
      if (
        !Number.isFinite(submissionDeadlineMs) ||
        submissionDeadlineMs < nowMs + FACE_OFF_MIN_DEADLINE_MS - 60_000 ||
        submissionDeadlineMs > nowMs + FACE_OFF_MAX_DEADLINE_MS + 60_000
      ) {
        throw new HttpError(400, "Submission deadline must be between 15 minutes and 14 days from now.");
      }

      const creator = await getUserSummary(db, authUser.uid);
      if (!creator) {
        throw new HttpError(404, "Creator profile not found.");
      }

      let opponent: Awaited<ReturnType<typeof getUserSummary>> = null;
      if (battleMode === "direct") {
        const opponentId = String(body.opponentId || "").trim();
        if (!isValidFirestoreDocId(opponentId)) {
          throw new HttpError(400, "Please select a valid opponent for a direct challenge.");
        }
        if (opponentId === authUser.uid) {
          throw new HttpError(400, "You cannot challenge yourself.");
        }
        opponent = await getUserSummary(db, opponentId);
        if (!opponent) {
          throw new HttpError(404, "Selected opponent was not found.");
        }
      }

      const battleRef = db.collection("faceOffBattles").doc();
      const newBattle: FaceOffBattle = {
        id: battleRef.id,
        creatorId: creator.uid,
        creatorName: creator.fullName,
        creatorUsername: creator.username,
        creatorPhoto: creator.photoUrl,
        creatorVerified: creator.verified,
        opponentId: opponent ? opponent.uid : null,
        opponentName: opponent ? opponent.fullName : "",
        opponentUsername: opponent ? opponent.username : "",
        opponentPhoto: opponent ? opponent.photoUrl : "",
        opponentVerified: opponent ? opponent.verified : false,
        participantIds: opponent ? [creator.uid, opponent.uid] : [creator.uid],
        skillName,
        skillNameLower: skillName.toLowerCase(),
        challengeTitle,
        challengeTitleLower: challengeTitle.toLowerCase(),
        description,
        difficulty,
        submissionFormat,
        ...(rawRefImage ? { referenceImageUrl: rawRefImage } : {}),
        ...(rawRefVideo ? { referenceVideoUrl: rawRefVideo } : {}),
        battleMode,
        judgingMode,
        status: battleMode === "direct" ? "pending_invite" : "open",
        isPublic: false,
        submittedUserIds: [],
        votesCountA: 0,
        votesCountB: 0,
        totalVotes: 0,
        judgeIds: [],
        judgeSubmittedIds: [],
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
        submissionDeadlineMs,
        votingStartedAtMs: null,
        votingEndsAtMs: null,
        winnerId: null,
        finalScores: null,
        xpAwardedAtMs: null,
      };

      await battleRef.set(newBattle);

      if (opponent) {
        await sendFaceOffNotification(db, opponent.uid, {
          senderId: creator.uid,
          senderName: creator.fullName,
          senderPhoto: creator.photoUrl,
          battleId: newBattle.id,
          message: `${creator.fullName} challenged you to a "${skillName}" Skill Face-Off: ${challengeTitle}`,
        });
      }

      return { status: 201, payload: { ok: true, battle: newBattle } };
    }

    // 2. RESPOND TO INVITE / JOIN OPEN BATTLE
    if (action === "respond") {
      const battleId = String(body.battleId || "").trim();
      const responseAction = String(body.action || "").trim().toLowerCase(); // accept | decline | join
      if (!isValidFirestoreDocId(battleId) || !["accept", "decline", "join"].includes(responseAction)) {
        throw new HttpError(400, "Invalid battle response request.");
      }

      const joinerSummary = responseAction === "join" ? await getUserSummary(db, authUser.uid) : null;
      if (responseAction === "join" && !joinerSummary) {
        throw new HttpError(404, "User profile not found.");
      }

      const battleRef = db.collection("faceOffBattles").doc(battleId);
      const updatedBattle = await db.runTransaction(async (tx) => {
        const snap = await tx.get(battleRef);
        if (!snap.exists) {
          throw new HttpError(404, "Battle not found.", "NOT_FOUND");
        }
        const battle = { ...(snap.data() as FaceOffBattle), id: snap.id };

        if (responseAction === "accept" || responseAction === "decline") {
          if (battle.battleMode !== "direct" || battle.status !== "pending_invite") {
            throw new HttpError(400, "This invitation is no longer pending.");
          }
          if (battle.opponentId !== authUser.uid) {
            throw new HttpError(403, "Only the invited opponent can respond to this challenge.", "FORBIDDEN");
          }

          const nextStatus = responseAction === "accept" ? "submitting" : "declined";
          tx.update(battleRef, {
            status: nextStatus,
            updatedAtMs: nowMs,
          });
          return { ...battle, status: nextStatus, updatedAtMs: nowMs } as FaceOffBattle;
        }

        // Open battle join
        if (battle.battleMode !== "open" || battle.status !== "open" || battle.opponentId) {
          throw new HttpError(409, "This open battle already has an opponent or is closed.", "CONFLICT");
        }
        if (battle.creatorId === authUser.uid) {
          throw new HttpError(400, "You cannot join your own open battle.");
        }
        if (nowMs > battle.submissionDeadlineMs) {
          throw new HttpError(400, "This challenge's submission deadline has passed.");
        }

        const patch = {
          opponentId: joinerSummary!.uid,
          opponentName: joinerSummary!.fullName,
          opponentUsername: joinerSummary!.username,
          opponentPhoto: joinerSummary!.photoUrl,
          opponentVerified: joinerSummary!.verified,
          participantIds: [battle.creatorId, joinerSummary!.uid],
          status: "submitting" as const,
          updatedAtMs: nowMs,
        };
        tx.update(battleRef, patch);
        return { ...battle, ...patch } as FaceOffBattle;
      });

      if (responseAction === "accept" || responseAction === "join") {
        const responderName = updatedBattle.opponentName || "Your opponent";
        await sendFaceOffNotification(db, updatedBattle.creatorId, {
          senderId: authUser.uid,
          senderName: responderName,
          senderPhoto: updatedBattle.opponentPhoto,
          battleId: updatedBattle.id,
          message: `${responderName} joined "${updatedBattle.challengeTitle}". Upload your project & thumbnail before the deadline!`,
        });
      } else if (responseAction === "decline") {
        await sendFaceOffNotification(db, updatedBattle.creatorId, {
          senderId: authUser.uid,
          senderName: updatedBattle.opponentName || "Opponent",
          senderPhoto: updatedBattle.opponentPhoto,
          battleId: updatedBattle.id,
          message: `${updatedBattle.opponentName || "Your opponent"} declined "${updatedBattle.challengeTitle}".`,
        });
      }

      return { status: 200, payload: { ok: true, battle: updatedBattle } };
    }

    // 3. CANCEL BATTLE (Creator before submissions start)
    if (action === "cancel") {
      const battleId = String(body.battleId || "").trim();
      if (!isValidFirestoreDocId(battleId)) throw new HttpError(400, "Valid battleId is required.");

      const battleRef = db.collection("faceOffBattles").doc(battleId);
      const cancelled = await db.runTransaction(async (tx) => {
        const snap = await tx.get(battleRef);
        if (!snap.exists) throw new HttpError(404, "Battle not found.", "NOT_FOUND");
        const battle = { ...(snap.data() as FaceOffBattle), id: snap.id };
        if (battle.creatorId !== authUser.uid && !isAdminUser(authUser)) {
          throw new HttpError(403, "Only the battle creator can cancel.", "FORBIDDEN");
        }
        if (!["pending_invite", "open"].includes(battle.status)) {
          throw new HttpError(400, "Only pending or open battles can be cancelled.");
        }
        tx.update(battleRef, { status: "cancelled", updatedAtMs: nowMs });
        return { ...battle, status: "cancelled" as const, updatedAtMs: nowMs };
      });

      return { status: 200, payload: { ok: true, battle: cancelled } };
    }

    // 4. INDIVIDUAL PROJECT SUBMISSION + MANDATORY SEPARATE COVER THUMBNAIL
    if (action === "submit") {
      const battleId = String(body.battleId || "").trim();
      const projectTitle = String(body.projectTitle || "").trim();
      const projectDescription = String(body.projectDescription || "").trim();
      const thumbnailUrl = sanitizeServerImageUrl(body.thumbnailUrl);
      const rawProjectUrl = body.projectUrl;
      const rawProjectText = typeof body.projectText === "string" ? body.projectText.trim() : "";

      if (!isValidFirestoreDocId(battleId)) throw new HttpError(400, "Valid battleId is required.");
      if (projectTitle.length < 2 || projectTitle.length > 120) {
        throw new HttpError(400, "Project title must be between 2 and 120 characters.");
      }
      if (projectDescription.length < 5 || projectDescription.length > 2000) {
        throw new HttpError(400, "Project description must be between 5 and 2000 characters.");
      }
      if (!thumbnailUrl) {
        throw new HttpError(400, "A mandatory cover thumbnail image upload is required.");
      }

      const battleRef = db.collection("faceOffBattles").doc(battleId);
      const mySubRef = battleRef.collection("submissions").doc(authUser.uid);

      const txOutcome = await db.runTransaction(async (tx) => {
        const battleSnap = await tx.get(battleRef);
        if (!battleSnap.exists) throw new HttpError(404, "Battle not found.", "NOT_FOUND");
        const battle = { ...(battleSnap.data() as FaceOffBattle), id: battleSnap.id };

        if (battle.creatorId !== authUser.uid && battle.opponentId !== authUser.uid) {
          throw new HttpError(403, "Only competitors in this battle can submit entries.", "FORBIDDEN");
        }
        if (battle.status !== "submitting" || battle.isPublic) {
          throw new HttpError(400, "Submissions are locked once voting begins.");
        }
        if (nowMs > battle.submissionDeadlineMs) {
          throw new HttpError(400, "The submission deadline has passed.");
        }
        if (!battle.opponentId) {
          throw new HttpError(400, "Both competitors must be in the battle before submitting.");
        }

        // Validate format-specific project payload
        let cleanProjectUrl = "";
        let cleanProjectText = "";
        if (battle.submissionFormat === "image") {
          cleanProjectUrl = sanitizeServerImageUrl(rawProjectUrl);
          if (!cleanProjectUrl) {
            throw new HttpError(400, "Please upload your actual project image.");
          }
        } else if (battle.submissionFormat === "link") {
          cleanProjectUrl = sanitizeServerExternalUrl(rawProjectUrl);
          if (!cleanProjectUrl) {
            throw new HttpError(400, "Please provide a valid public https:// project URL.");
          }
        } else if (battle.submissionFormat === "text") {
          if (rawProjectText.length < 20 || rawProjectText.length > 12000) {
            throw new HttpError(400, "Written project content must be between 20 and 12,000 characters.");
          }
          cleanProjectText = rawProjectText;
        }

        const otherUid = battle.creatorId === authUser.uid ? battle.opponentId : battle.creatorId;
        const otherSubRef = battleRef.collection("submissions").doc(otherUid);
        const [existingMySubSnap, otherSubSnap] = await Promise.all([
          tx.get(mySubRef),
          tx.get(otherSubRef),
        ]);

        if (existingMySubSnap.exists && existingMySubSnap.data()?.locked === true) {
          throw new HttpError(400, "Your submission is already locked.");
        }

        const submittedAtMs = existingMySubSnap.exists
          ? Number(existingMySubSnap.data()?.submittedAtMs || nowMs)
          : nowMs;

        const bothSubmitted =
          otherSubSnap.exists &&
          Boolean(String(otherSubSnap.data()?.thumbnailUrl || "").trim());

        const nextMySubmission: FaceOffSubmission = {
          userId: authUser.uid,
          battleId,
          projectTitle,
          projectDescription,
          submissionType: battle.submissionFormat,
          projectUrl: cleanProjectUrl,
          ...(cleanProjectText ? { projectText: cleanProjectText } : {}),
          thumbnailUrl,
          submittedAtMs,
          updatedAtMs: nowMs,
          locked: bothSubmitted,
        };

        tx.set(mySubRef, nextMySubmission);

        const submittedSet = new Set(Array.isArray(battle.submittedUserIds) ? battle.submittedUserIds : []);
        submittedSet.add(authUser.uid);

        if (bothSubmitted) {
          const otherSub = otherSubSnap.data() as FaceOffSubmission;
          const creatorThumb =
            battle.creatorId === authUser.uid ? nextMySubmission.thumbnailUrl : otherSub.thumbnailUrl;
          const opponentThumb =
            battle.opponentId === authUser.uid ? nextMySubmission.thumbnailUrl : otherSub.thumbnailUrl;

          if (!creatorThumb || !opponentThumb) {
            throw new HttpError(400, "Both competitors require their own cover thumbnail.");
          }

          // Lock other competitor's submission atomically too
          tx.update(otherSubRef, { locked: true, updatedAtMs: nowMs });

          const votingEndsAtMs = nowMs + FACE_OFF_VOTING_DURATION_MS;
          const battlePatch = {
            submittedUserIds: [battle.creatorId, battle.opponentId],
            thumbnailA: creatorThumb,
            thumbnailB: opponentThumb,
            status: "voting" as const,
            isPublic: true,
            votingStartedAtMs: nowMs,
            votingEndsAtMs,
            updatedAtMs: nowMs,
          };
          tx.update(battleRef, battlePatch);
          return {
            battle: { ...battle, ...battlePatch } as FaceOffBattle,
            submission: nextMySubmission,
            votingJustStarted: true,
            otherUid,
          };
        }

        const battlePatch = {
          submittedUserIds: Array.from(submittedSet),
          updatedAtMs: nowMs,
        };
        tx.update(battleRef, battlePatch);
        return {
          battle: { ...battle, ...battlePatch } as FaceOffBattle,
          submission: nextMySubmission,
          votingJustStarted: false,
          otherUid,
        };
      });

      if (txOutcome.votingJustStarted) {
        const b = txOutcome.battle;
        await Promise.all([
          sendFaceOffNotification(db, b.creatorId, {
            senderId: b.opponentId || authUser.uid,
            senderName: "Skill Face-Off",
            battleId: b.id,
            message: `Both projects submitted! Voting is now LIVE for 24h on "${b.challengeTitle}".`,
          }),
          b.opponentId
            ? sendFaceOffNotification(db, b.opponentId, {
                senderId: b.creatorId,
                senderName: "Skill Face-Off",
                battleId: b.id,
                message: `Both projects submitted! Voting is now LIVE for 24h on "${b.challengeTitle}".`,
              })
            : Promise.resolve(),
        ]);
      } else {
        await sendFaceOffNotification(db, txOutcome.otherUid, {
          senderId: authUser.uid,
          senderName: "Opponent Ready",
          battleId: txOutcome.battle.id,
          message: `Your opponent uploaded their project for "${txOutcome.battle.challengeTitle}". Submit yours to launch voting!`,
        });
      }

      return {
        status: 200,
        payload: {
          ok: true,
          battle: txOutcome.battle,
          submission: txOutcome.submission,
          votingJustStarted: txOutcome.votingJustStarted,
        },
      };
    }

    // 5. COMMUNITY VOTE (1 vote per authenticated account, competitors blocked, 24h window enforced)
    if (action === "vote") {
      const battleId = String(body.battleId || "").trim();
      const selectedCompetitorId = String(body.selectedCompetitorId || "").trim();
      if (!isValidFirestoreDocId(battleId) || !isValidFirestoreDocId(selectedCompetitorId)) {
        throw new HttpError(400, "Valid battleId and selectedCompetitorId are required.");
      }

      const battleRef = db.collection("faceOffBattles").doc(battleId);
      const voteRef = battleRef.collection("votes").doc(authUser.uid);

      const updatedBattle = await db.runTransaction(async (tx) => {
        const [battleSnap, voteSnap] = await Promise.all([tx.get(battleRef), tx.get(voteRef)]);
        if (!battleSnap.exists) throw new HttpError(404, "Battle not found.", "NOT_FOUND");
        const battle = { ...(battleSnap.data() as FaceOffBattle), id: battleSnap.id };

        if (battle.creatorId === authUser.uid || battle.opponentId === authUser.uid) {
          throw new HttpError(403, "Competitors cannot vote in their own battle.", "FORBIDDEN");
        }
        if (battle.status !== "voting" || !battle.isPublic) {
          throw new HttpError(400, "Voting is not currently open for this battle.");
        }
        if (battle.votingEndsAtMs && nowMs > battle.votingEndsAtMs) {
          throw new HttpError(400, "The 24-hour voting window has closed.");
        }
        if (selectedCompetitorId !== battle.creatorId && selectedCompetitorId !== battle.opponentId) {
          throw new HttpError(400, "Invalid competitor selection.");
        }
        if (voteSnap.exists) {
          throw new HttpError(409, "You have already voted in this battle.", "ALREADY_VOTED");
        }

        const isA = selectedCompetitorId === battle.creatorId;
        const nextVotesA = (battle.votesCountA || 0) + (isA ? 1 : 0);
        const nextVotesB = (battle.votesCountB || 0) + (isA ? 0 : 1);
        const nextTotal = nextVotesA + nextVotesB;

        tx.set(voteRef, {
          voterId: authUser.uid,
          selectedCompetitorId,
          createdAtMs: nowMs,
        });
        tx.update(battleRef, {
          votesCountA: nextVotesA,
          votesCountB: nextVotesB,
          totalVotes: nextTotal,
          updatedAtMs: nowMs,
        });

        return {
          ...battle,
          votesCountA: nextVotesA,
          votesCountB: nextVotesB,
          totalVotes: nextTotal,
          updatedAtMs: nowMs,
        } as FaceOffBattle;
      });

      return { status: 200, payload: { ok: true, battle: updatedBattle, myVote: selectedCompetitorId } };
    }

    // 6. ADMIN: ASSIGN APPROVED JUDGES (Max 3, non-competitors)
    if (action === "assign-judges") {
      if (!isAdminUser(authUser)) {
        throw new HttpError(403, "Only verified platform admin can assign expert judges.", "FORBIDDEN");
      }

      const battleId = String(body.battleId || "").trim();
      const rawJudgeIds = Array.isArray(body.judgeIds) ? body.judgeIds : [];
      const judgeIds = Array.from(
        new Set(rawJudgeIds.map((id: unknown) => String(id || "").trim()).filter(Boolean))
      );

      if (!isValidFirestoreDocId(battleId)) throw new HttpError(400, "Valid battleId is required.");
      if (
        judgeIds.length === 0 ||
        judgeIds.length > FACE_OFF_REQUIRED_JUDGES ||
        judgeIds.some((jid) => !isValidFirestoreDocId(jid))
      ) {
        throw new HttpError(400, `Assign between 1 and ${FACE_OFF_REQUIRED_JUDGES} valid unique judges.`);
      }

      const judgeSummaries = await Promise.all(judgeIds.map((jid) => getUserSummary(db, jid)));
      judgeSummaries.forEach((s, idx) => {
        if (!s) throw new HttpError(404, `Judge user ${judgeIds[idx]} not found.`);
      });

      const battleRef = db.collection("faceOffBattles").doc(battleId);
      const updatedBattle = await db.runTransaction(async (tx) => {
        const snap = await tx.get(battleRef);
        if (!snap.exists) throw new HttpError(404, "Battle not found.", "NOT_FOUND");
        const battle = { ...(snap.data() as FaceOffBattle), id: snap.id };

        if (battle.judgingMode !== "community_plus_judges") {
          throw new HttpError(400, "This battle uses Community Only judging.");
        }
        if (battle.status === "completed") {
          throw new HttpError(400, "Cannot reassign judges on a completed battle.");
        }
        for (const jid of judgeIds) {
          if (jid === battle.creatorId || jid === battle.opponentId) {
            throw new HttpError(400, "Competitors cannot be assigned as judges in their own battle.");
          }
        }

        const existingAssignmentsSnap = await tx.get(battleRef.collection("judgeAssignments"));
        const existingSubmitted = new Set(battle.judgeSubmittedIds || []);

        // Remove stale judge assignments who haven't scored yet
        existingAssignmentsSnap.docs.forEach((docSnap) => {
          if (!judgeIds.includes(docSnap.id) && !existingSubmitted.has(docSnap.id)) {
            tx.delete(docSnap.ref);
          }
        });

        judgeSummaries.forEach((summary) => {
          if (!summary) return;
          const assignRef = battleRef.collection("judgeAssignments").doc(summary.uid);
          tx.set(
            assignRef,
            {
              judgeId: summary.uid,
              judgeName: summary.fullName,
              judgeUsername: summary.username,
              judgePhoto: summary.photoUrl,
              assignedBy: authUser.uid,
              assignedAtMs: nowMs,
              scored: existingSubmitted.has(summary.uid),
            },
            { merge: true }
          );
        });

        const mergedJudgeIds = Array.from(new Set([...Array.from(existingSubmitted), ...judgeIds])).slice(
          0,
          FACE_OFF_REQUIRED_JUDGES
        );

        tx.update(battleRef, {
          judgeIds: mergedJudgeIds,
          updatedAtMs: nowMs,
        });

        return { ...battle, judgeIds: mergedJudgeIds, updatedAtMs: nowMs } as FaceOffBattle;
      });

      await Promise.all(
        judgeIds.map((jid) =>
          sendFaceOffNotification(db, jid, {
            senderId: authUser.uid,
            senderName: "Skill Face-Off Admin",
            battleId: updatedBattle.id,
            message: `You have been assigned as an Expert Judge for "${updatedBattle.challengeTitle}".`,
          })
        )
      );

      return { status: 200, payload: { ok: true, battle: updatedBattle } };
    }

    // 7. EXPERT JUDGE SCORE SUBMISSION (Independent 0-10 score each, auto-finalizes if voting ended & 3/3 scored)
    if (action === "judge-score") {
      const battleId = String(body.battleId || "").trim();
      const scoreA = Number(body.scoreA);
      const scoreB = Number(body.scoreB);
      const feedback = typeof body.feedback === "string" ? body.feedback.trim().slice(0, 500) : "";

      if (!isValidFirestoreDocId(battleId)) throw new HttpError(400, "Valid battleId is required.");
      if (!Number.isFinite(scoreA) || scoreA < 0 || scoreA > 10 || !Number.isFinite(scoreB) || scoreB < 0 || scoreB > 10) {
        throw new HttpError(400, "Judge scores must be between 0 and 10.");
      }

      const judgeSummary = await getUserSummary(db, authUser.uid);
      const battleRef = db.collection("faceOffBattles").doc(battleId);
      const assignRef = battleRef.collection("judgeAssignments").doc(authUser.uid);
      const scoreRef = battleRef.collection("judgeScores").doc(authUser.uid);

      const postScore = await db.runTransaction(async (tx) => {
        const [battleSnap, assignSnap, existingScoreSnap] = await Promise.all([
          tx.get(battleRef),
          tx.get(assignRef),
          tx.get(scoreRef),
        ]);
        if (!battleSnap.exists) throw new HttpError(404, "Battle not found.", "NOT_FOUND");
        const battle = { ...(battleSnap.data() as FaceOffBattle), id: battleSnap.id };

        if (battle.judgingMode !== "community_plus_judges") {
          throw new HttpError(400, "This battle does not accept judge scores.");
        }
        if (battle.creatorId === authUser.uid || battle.opponentId === authUser.uid) {
          throw new HttpError(403, "Competitors cannot judge their own battle.", "FORBIDDEN");
        }
        if (!assignSnap.exists && !(battle.judgeIds || []).includes(authUser.uid)) {
          throw new HttpError(403, "You are not assigned as an approved judge for this battle.", "FORBIDDEN");
        }
        if (!["voting", "judging"].includes(battle.status)) {
          throw new HttpError(400, "Judging is not open for this battle.");
        }
        if (existingScoreSnap.exists) {
          throw new HttpError(409, "You have already submitted your official scorecard.", "ALREADY_SCORED");
        }

        const roundedA = Math.round(scoreA * 10) / 10;
        const roundedB = Math.round(scoreB * 10) / 10;

        tx.set(scoreRef, {
          judgeId: authUser.uid,
          judgeName: judgeSummary?.fullName || "Approved Judge",
          scoreA: roundedA,
          scoreB: roundedB,
          ...(feedback ? { feedback } : {}),
          submittedAtMs: nowMs,
        });

        tx.set(assignRef, { scored: true }, { merge: true });

        const nextSubmittedIds = Array.from(new Set([...(battle.judgeSubmittedIds || []), authUser.uid]));
        tx.update(battleRef, {
          judgeSubmittedIds: nextSubmittedIds,
          updatedAtMs: nowMs,
        });

        const votingEnded = Boolean(battle.votingEndsAtMs && nowMs >= battle.votingEndsAtMs);
        return {
          battle: { ...battle, judgeSubmittedIds: nextSubmittedIds, updatedAtMs: nowMs },
          shouldTryFinalize: votingEnded && nextSubmittedIds.length >= FACE_OFF_REQUIRED_JUDGES,
        };
      });

      if (postScore.shouldTryFinalize) {
        const finalized = await runFinalizeBattleTransaction(db, battleId, Date.now());
        return {
          status: 200,
          payload: { ok: true, battle: finalized.battle, finalized: !finalized.awaitingJudges },
        };
      }

      return { status: 200, payload: { ok: true, battle: postScore.battle, finalized: false } };
    }

    // 8. FINALIZE BATTLE (Calculates winner & awards XP idempotently once 24h voting ends)
    if (action === "finalize") {
      const battleId = String(body.battleId || "").trim();
      if (!isValidFirestoreDocId(battleId)) throw new HttpError(400, "Valid battleId is required.");

      const outcome = await runFinalizeBattleTransaction(db, battleId, nowMs);
      return {
        status: 200,
        payload: {
          ok: true,
          battle: outcome.battle,
          awaitingJudges: outcome.awaitingJudges,
          judgeScoresCount: outcome.judgeScoresCount,
        },
      };
    }

    return { status: 404, payload: { error: `Unknown Skill Face-Off action: ${action}` } };
  };

  try {
    let lastNotFoundErr: any = null;
    let lastHttp404Err: HttpError | null = null;

    for (const db of candidateDbs) {
      try {
        const result = await executeOnDb(db);
        return res.status(result.status).json(result.payload);
      } catch (err: any) {
        if (isFirestoreNotFoundError(err)) {
          lastNotFoundErr = err;
          continue;
        }
        if (err instanceof HttpError && err.statusCode === 404) {
          lastHttp404Err = err;
          continue;
        }
        throw err;
      }
    }

    if (lastHttp404Err) {
      throw lastHttp404Err;
    }
    throw lastNotFoundErr || new Error("No accessible Firestore database found.");
  } catch (err: any) {
    const mapped = mapAdminDbError(err);
    if (mapped.status >= 500 && mapped.code !== "ADMIN_DB_UNAVAILABLE") {
      console.error(`[/api/face-off/${action} Error]:`, err);
    }
    return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
  }
}
