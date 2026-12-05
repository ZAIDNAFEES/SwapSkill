import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
} from "firebase/firestore";
import type { User } from "firebase/auth";
import { auth, db, firebaseConfig } from "../firebase";
import { formatFriendlyApiError, getApiUrl, isNetworkFetchError } from "../utils/apiConfig";
import { uploadImageToCloudinary } from "../utils/cloudinary";
import { sanitizeExternalLink } from "../utils/urlSecurity";
import {
  ALLOWED_BATTLE_MODES,
  ALLOWED_DIFFICULTIES,
  ALLOWED_FORMATS,
  ALLOWED_JUDGING_MODES,
  FACE_OFF_MAX_DEADLINE_MS,
  FACE_OFF_MIN_DEADLINE_MS,
  FACE_OFF_REQUIRED_JUDGES,
  FACE_OFF_VOTING_DURATION_MS,
  calculateFaceOffResult,
  sanitizeServerExternalUrl,
  sanitizeServerImageUrl,
} from "../../server/faceOffLogic";
import type {
  FaceOffBattle,
  FaceOffBattleMode,
  FaceOffDifficulty,
  FaceOffJudgeAssignment,
  FaceOffJudgeScore,
  FaceOffJudgingMode,
  FaceOffProfile,
  FaceOffSubmission,
  FaceOffSubmissionFormat,
} from "../types/faceOff";

const VERIFICATION_ADMIN_EMAIL = "zaidnafees8321@gmail.com";
const API_REQUEST_TIMEOUT_MS = 1600;
const DIRECT_FS_SESSION_KEY = "swapskill_fo_direct_fs";

function readPreferClientFirestore(): boolean {
  try {
    return typeof window !== "undefined" && window.sessionStorage?.getItem(DIRECT_FS_SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

let preferClientFirestore = readPreferClientFirestore();

function markPreferClientFirestore() {
  preferClientFirestore = true;
  try {
    if (typeof window !== "undefined") {
      window.sessionStorage?.setItem(DIRECT_FS_SESSION_KEY, "1");
    }
  } catch {
    // ignore storage errors
  }
}

export const POPULAR_FACE_OFF_SKILLS = [
  "UI Design",
  "Coding",
  "Photography",
  "Video Editing",
  "Digital Art",
  "Creative Writing",
  "Singing",
  "Dancing",
  "Cooking",
  "Gaming",
  "Chess",
  "Makeup",
  "Illustration",
  "Music Production",
  "3D Modeling",
  "Frontend Dev",
  "Guitar",
  "Public Speaking",
];

const CACHE_TTL_MS = 60 * 1000;
const FOLLOWING_CACHE_TTL_MS = 3 * 60 * 1000;

let exploreCache: { data: FaceOffBattle[]; ts: number } | null = null;
let openCache: { data: FaceOffBattle[]; ts: number } | null = null;
let rankingsCache: { data: FaceOffProfile[]; ts: number } | null = null;
const myBattlesCache = new Map<string, { data: FaceOffBattle[]; ts: number }>();
const followingCache = new Map<string, { ids: Set<string>; ts: number }>();

type FaceOffMutationListener = (battle: FaceOffBattle) => void;
const mutationListeners = new Set<FaceOffMutationListener>();

export function subscribeFaceOffMutated(listener: FaceOffMutationListener): () => void {
  mutationListeners.add(listener);
  return () => {
    mutationListeners.delete(listener);
  };
}

export function isFaceOffVotingClosed(
  battle: Pick<FaceOffBattle, "status" | "votingEndsAtMs">,
  nowMs = Date.now()
): boolean {
  if (battle.status === "completed" || battle.status === "judging") return true;
  if (battle.status === "voting" && battle.votingEndsAtMs && nowMs >= battle.votingEndsAtMs) {
    return true;
  }
  return false;
}

function patchCachesWithBattle(battle: FaceOffBattle) {
  if (exploreCache) {
    const exists = exploreCache.data.some((b) => b.id === battle.id);
    if (battle.isPublic) {
      exploreCache = {
        data: exists
          ? exploreCache.data.map((b) => (b.id === battle.id ? battle : b))
          : [battle, ...exploreCache.data],
        ts: exploreCache.ts,
      };
    } else if (exists) {
      exploreCache = {
        data: exploreCache.data.filter((b) => b.id !== battle.id),
        ts: exploreCache.ts,
      };
    }
  }

  if (openCache) {
    const exists = openCache.data.some((b) => b.id === battle.id);
    if (battle.status === "open" && !battle.opponentId) {
      openCache = {
        data: exists
          ? openCache.data.map((b) => (b.id === battle.id ? battle : b))
          : [battle, ...openCache.data],
        ts: openCache.ts,
      };
    } else if (exists) {
      openCache = {
        data: openCache.data.filter((b) => b.id !== battle.id),
        ts: openCache.ts,
      };
    }
  }

  myBattlesCache.forEach((entry, uid) => {
    const involved = battle.participantIds?.includes(uid) || battle.judgeIds?.includes(uid);
    const exists = entry.data.some((b) => b.id === battle.id);
    if (involved) {
      myBattlesCache.set(uid, {
        data: exists
          ? entry.data.map((b) => (b.id === battle.id ? battle : b))
          : [battle, ...entry.data],
        ts: entry.ts,
      });
    } else if (exists) {
      myBattlesCache.set(uid, {
        data: entry.data.filter((b) => b.id !== battle.id),
        ts: entry.ts,
      });
    }
  });

  if (battle.status === "completed") {
    rankingsCache = null;
  }
}

export function emitFaceOffBattleMutated(battle: FaceOffBattle) {
  patchCachesWithBattle(battle);
  mutationListeners.forEach((listener) => {
    try {
      listener(battle);
    } catch {
      // ignore listener errors
    }
  });
}

export function invalidateFaceOffCaches() {
  exploreCache = null;
  openCache = null;
  rankingsCache = null;
  myBattlesCache.clear();
}

export function shouldFallbackFromFaceOffHttpStatus(status: number, code?: string): boolean {
  return (
    status === 404 ||
    status === 405 ||
    status >= 500 ||
    code === "ADMIN_DB_UNAVAILABLE"
  );
}

export function validateFaceOffImageFile(file: File, maxSizeMb = 8): string | null {
  const allowedTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  if (!allowedTypes.includes(file.type)) {
    return "Please choose a valid image file (PNG, JPG, WebP, or GIF).";
  }
  const maxBytes = maxSizeMb * 1024 * 1024;
  if (file.size > maxBytes) {
    return `Image size exceeds ${maxSizeMb}MB limit.`;
  }
  return null;
}

export async function uploadFaceOffImage(
  file: File,
  kind: "thumbnail" | "submission" | "reference",
  onProgress?: (pct: number) => void
): Promise<string> {
  const validationError = validateFaceOffImageFile(file, kind === "submission" ? 10 : 8);
  if (validationError) {
    throw new Error(validationError);
  }

  return uploadImageToCloudinary(file, {
    type: "other",
    folder: "swap_skill_battles",
    fileName: `faceoff_${kind}_${Date.now()}`,
    onProgress,
    allowDevOfflineFallback: true,
  });
}

function isClientAdminUser(user: User): boolean {
  return String(user.email || "").toLowerCase() === VERIFICATION_ADMIN_EMAIL && user.emailVerified === true;
}

interface ClientUserSummary {
  uid: string;
  fullName: string;
  username: string;
  photoUrl: string;
  verified: boolean;
}

const USER_SUMMARY_TTL_MS = 2 * 60 * 1000;
const userSummaryCache = new Map<string, { summary: ClientUserSummary; ts: number }>();

async function getClientUserSummary(
  uid: string,
  fallbackAuthUser?: User
): Promise<ClientUserSummary | null> {
  const cached = userSummaryCache.get(uid);
  if (cached && Date.now() - cached.ts < USER_SUMMARY_TTL_MS) {
    return cached.summary;
  }

  const { getUserDocWithLegacyFallback } = await import("../utils/profileLoader");
  const resolved = await getUserDocWithLegacyFallback(uid).catch(() => null);
  if (!resolved?.data) {
    if (fallbackAuthUser && fallbackAuthUser.uid === uid) {
      const summary: ClientUserSummary = {
        uid,
        fullName: String(
          fallbackAuthUser.displayName ||
            fallbackAuthUser.email?.split("@")[0] ||
            "SwapSkill Member"
        ).slice(0, 80),
        username: "",
        photoUrl: String(fallbackAuthUser.photoURL || ""),
        verified: false,
      };
      userSummaryCache.set(uid, { summary, ts: Date.now() });
      return summary;
    }
    return null;
  }
  const d = resolved.data as any;
  const summary: ClientUserSummary = {
    uid,
    fullName: String(
      d.fullName || d.displayName || fallbackAuthUser?.displayName || "SwapSkill Member"
    ).slice(0, 80),
    username: String(d.username || "").slice(0, 40),
    photoUrl: String(d.photoUrl || d.profilePic || fallbackAuthUser?.photoURL || ""),
    verified: Boolean(d.verified === true || d.verificationStatus === "approved"),
  };
  userSummaryCache.set(uid, { summary, ts: Date.now() });
  return summary;
}

async function sendClientFaceOffNotification(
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
    await addDoc(collection(db, "users", recipientId, "notifications"), {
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
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn("[FaceOff Notification] Could not notify user:", err);
  }
}

async function runClientFinalizeBattleTransaction(
  battleId: string,
  nowMs: number
): Promise<{ battle: FaceOffBattle; awaitingJudges: boolean; judgeScoresCount: number }> {
  const battleRef = doc(db, "faceOffBattles", battleId);

  const outcome = await runTransaction(db, async (tx) => {
    const battleSnap = await tx.get(battleRef);
    if (!battleSnap.exists()) {
      throw new Error("Battle not found.");
    }

    const battle = { ...(battleSnap.data() as FaceOffBattle), id: battleSnap.id };

    if (battle.status === "completed" && battle.xpAwardedAtMs) {
      return { battle, awaitingJudges: false, judgeScoresCount: battle.finalScores?.judgeCount || 0 };
    }

    if (battle.status !== "voting" && battle.status !== "judging") {
      throw new Error(`Battle cannot be finalized from status "${battle.status}".`);
    }

    if (!battle.opponentId) {
      throw new Error("Battle is missing an opponent.");
    }

    const votingEndsAtMs = Number(battle.votingEndsAtMs || 0);
    if (nowMs < votingEndsAtMs) {
      throw new Error("Voting period has not ended yet.");
    }

    let judgeScores: Array<{ scoreA: number; scoreB: number }> = [];
    if (battle.judgingMode === "community_plus_judges") {
      const candidateJudgeIds = Array.from(
        new Set([...(battle.judgeIds || []), ...(battle.judgeSubmittedIds || [])].filter(Boolean))
      );
      const judgeScoreSnaps = await Promise.all(
        candidateJudgeIds.map((jid) =>
          tx.get(doc(db, "faceOffBattles", battleId, "judgeScores", jid))
        )
      );
      judgeScores = judgeScoreSnaps
        .filter((s) => s.exists())
        .map((s) => ({
          scoreA: Number(s.data()?.scoreA || 0),
          scoreB: Number(s.data()?.scoreB || 0),
        }));
    }

    if (battle.judgingMode === "community_plus_judges" && judgeScores.length < FACE_OFF_REQUIRED_JUDGES) {
      if (battle.status !== "judging") {
        tx.update(battleRef, { status: "judging", updatedAtMs: nowMs });
        battle.status = "judging";
        battle.updatedAtMs = nowMs;
      }
      return { battle, awaitingJudges: true, judgeScoresCount: judgeScores.length };
    }

    const creatorProfileRef = doc(db, "faceOffProfiles", battle.creatorId);
    const opponentProfileRef = doc(db, "faceOffProfiles", battle.opponentId);
    const creatorLedgerRef = doc(db, "faceOffProfiles", battle.creatorId, "xpLedger", battleId);
    const opponentLedgerRef = doc(db, "faceOffProfiles", battle.opponentId, "xpLedger", battleId);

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

    if (!creatorLedgerSnap.exists()) {
      const isWin = result.winnerId === battle.creatorId;
      const isDraw = result.winnerId === "draw";
      const isLoss = !isWin && !isDraw;
      const xpDelta = Math.floor(result.creatorXpDelta);

      const updatedProfile: FaceOffProfile = {
        uid: battle.creatorId,
        fullName: battle.creatorName,
        username: battle.creatorUsername,
        photoUrl: battle.creatorPhoto,
        wins: Math.floor(Number(creatorProfileData.wins || 0)) + (isWin ? 1 : 0),
        losses: Math.floor(Number(creatorProfileData.losses || 0)) + (isLoss ? 1 : 0),
        draws: Math.floor(Number(creatorProfileData.draws || 0)) + (isDraw ? 1 : 0),
        totalBattles: Math.floor(Number(creatorProfileData.totalBattles || 0)) + 1,
        xp: Math.floor(Number(creatorProfileData.xp || 0)) + xpDelta,
        lastRewardDateKey: result.dateKey,
        lastBattleId: battleId,
        updatedAtMs: nowMs,
      };
      tx.set(creatorProfileRef, updatedProfile, { merge: true });
      tx.set(creatorLedgerRef, {
        battleId,
        uid: battle.creatorId,
        xpDelta,
        outcome: isWin ? "win" : isDraw ? "draw" : "loss",
        dateKey: result.dateKey,
        awardedAtMs: nowMs,
      });
    }

    if (!opponentLedgerSnap.exists()) {
      const isWin = result.winnerId === battle.opponentId;
      const isDraw = result.winnerId === "draw";
      const isLoss = !isWin && !isDraw;
      const xpDelta = Math.floor(result.opponentXpDelta);

      const updatedProfile: FaceOffProfile = {
        uid: battle.opponentId,
        fullName: battle.opponentName || "Competitor B",
        username: battle.opponentUsername || "",
        photoUrl: battle.opponentPhoto || "",
        wins: Math.floor(Number(opponentProfileData.wins || 0)) + (isWin ? 1 : 0),
        losses: Math.floor(Number(opponentProfileData.losses || 0)) + (isLoss ? 1 : 0),
        draws: Math.floor(Number(opponentProfileData.draws || 0)) + (isDraw ? 1 : 0),
        totalBattles: Math.floor(Number(opponentProfileData.totalBattles || 0)) + 1,
        xp: Math.floor(Number(opponentProfileData.xp || 0)) + xpDelta,
        lastRewardDateKey: result.dateKey,
        lastBattleId: battleId,
        updatedAtMs: nowMs,
      };
      tx.set(opponentProfileRef, updatedProfile, { merge: true });
      tx.set(opponentLedgerRef, {
        battleId,
        uid: battle.opponentId,
        xpDelta,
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

    void Promise.all([
      sendClientFaceOffNotification(b.creatorId, {
        senderId: b.opponentId || "system",
        senderName: "Skill Face-Off",
        battleId: b.id,
        message: `Results are in for "${b.challengeTitle}": ${winLabel} +${b.finalScores?.xpAwarded.creator || 10} XP`,
      }),
      b.opponentId
        ? sendClientFaceOffNotification(b.opponentId, {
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

async function executeClientFaceOffAction(
  action: string,
  body: Record<string, any>,
  currentUser: User
): Promise<any> {
  const nowMs = Math.floor(Date.now());

  if (action === "create") {
    const skillName = String(body.skillName || "").trim();
    const challengeTitle = String(body.challengeTitle || "").trim();
    const description = String(body.description || "").trim();
    const difficulty = String(body.difficulty || "Intermediate") as FaceOffDifficulty;
    const submissionFormat = String(body.submissionFormat || "image") as FaceOffSubmissionFormat;
    const battleMode = String(body.battleMode || "open") as FaceOffBattleMode;
    const judgingMode = String(body.judgingMode || "community_only") as FaceOffJudgingMode;
    const submissionDeadlineMs = Math.floor(Number(body.submissionDeadlineMs || 0));
    const rawRefImage = body.referenceImageUrl ? sanitizeServerImageUrl(body.referenceImageUrl) : "";

    if (skillName.length < 2 || skillName.length > 60) {
      throw new Error("Skill name must be between 2 and 60 characters.");
    }
    if (challengeTitle.length < 3 || challengeTitle.length > 120) {
      throw new Error("Challenge title must be between 3 and 120 characters.");
    }
    if (description.length < 5 || description.length > 1500) {
      throw new Error("Challenge description must be between 5 and 1500 characters.");
    }
    if (!ALLOWED_DIFFICULTIES.includes(difficulty)) {
      throw new Error("Invalid difficulty level.");
    }
    if (!ALLOWED_FORMATS.includes(submissionFormat)) {
      throw new Error("Invalid submission format.");
    }
    if (!ALLOWED_BATTLE_MODES.includes(battleMode)) {
      throw new Error("Invalid battle mode.");
    }
    if (!ALLOWED_JUDGING_MODES.includes(judgingMode)) {
      throw new Error("Invalid judging mode.");
    }
    if (
      !Number.isFinite(submissionDeadlineMs) ||
      submissionDeadlineMs < nowMs + FACE_OFF_MIN_DEADLINE_MS - 60_000 ||
      submissionDeadlineMs > nowMs + FACE_OFF_MAX_DEADLINE_MS + 60_000
    ) {
      throw new Error("Submission deadline must be between 15 minutes and 14 days from now.");
    }

    const creator = await getClientUserSummary(currentUser.uid, currentUser);
    if (!creator) {
      throw new Error("Creator profile not found.");
    }

    let opponent: ClientUserSummary | null = null;
    if (battleMode === "direct") {
      const opponentId = String(body.opponentId || "").trim();
      if (!opponentId) {
        throw new Error("Please select an opponent for a direct challenge.");
      }
      if (opponentId === currentUser.uid) {
        throw new Error("You cannot challenge yourself.");
      }
      opponent = await getClientUserSummary(opponentId);
      if (!opponent) {
        throw new Error("Selected opponent was not found.");
      }
    }

    const battleRef = doc(collection(db, "faceOffBattles"));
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

    await setDoc(battleRef, newBattle);

    if (opponent) {
      void sendClientFaceOffNotification(opponent.uid, {
        senderId: creator.uid,
        senderName: creator.fullName,
        senderPhoto: creator.photoUrl,
        battleId: newBattle.id,
        message: `${creator.fullName} challenged you to a "${skillName}" Skill Face-Off: ${challengeTitle}`,
      });
    }

    return { ok: true, battle: newBattle };
  }

  if (action === "respond") {
    const battleId = String(body.battleId || "").trim();
    const responseAction = String(body.action || "").trim().toLowerCase();
    if (!battleId || !["accept", "decline", "join"].includes(responseAction)) {
      throw new Error("Invalid battle response request.");
    }

    const joinerSummary =
      responseAction === "join" ? await getClientUserSummary(currentUser.uid, currentUser) : null;
    if (responseAction === "join" && !joinerSummary) {
      throw new Error("User profile not found.");
    }

    const battleRef = doc(db, "faceOffBattles", battleId);
    const updatedBattle = await runTransaction(db, async (tx) => {
      const snap = await tx.get(battleRef);
      if (!snap.exists()) {
        throw new Error("Battle not found.");
      }
      const battle = { ...(snap.data() as FaceOffBattle), id: snap.id };

      if (responseAction === "accept" || responseAction === "decline") {
        if (battle.battleMode !== "direct" || battle.status !== "pending_invite") {
          throw new Error("This invitation is no longer pending.");
        }
        if (battle.opponentId !== currentUser.uid) {
          throw new Error("Only the invited opponent can respond to this challenge.");
        }

        const nextStatus = responseAction === "accept" ? "submitting" : "declined";
        tx.update(battleRef, {
          status: nextStatus,
          updatedAtMs: nowMs,
        });
        return { ...battle, status: nextStatus, updatedAtMs: nowMs } as FaceOffBattle;
      }

      if (battle.battleMode !== "open" || battle.status !== "open" || battle.opponentId) {
        throw new Error("This open battle already has an opponent or is closed.");
      }
      if (battle.creatorId === currentUser.uid) {
        throw new Error("You cannot join your own open battle.");
      }
      if (nowMs > battle.submissionDeadlineMs) {
        throw new Error("This challenge's submission deadline has passed.");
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
      void sendClientFaceOffNotification(updatedBattle.creatorId, {
        senderId: currentUser.uid,
        senderName: responderName,
        senderPhoto: updatedBattle.opponentPhoto,
        battleId: updatedBattle.id,
        message: `${responderName} joined "${updatedBattle.challengeTitle}". Upload your project & thumbnail before the deadline!`,
      });
    } else if (responseAction === "decline") {
      void sendClientFaceOffNotification(updatedBattle.creatorId, {
        senderId: currentUser.uid,
        senderName: updatedBattle.opponentName || "Opponent",
        senderPhoto: updatedBattle.opponentPhoto,
        battleId: updatedBattle.id,
        message: `${updatedBattle.opponentName || "Your opponent"} declined "${updatedBattle.challengeTitle}".`,
      });
    }

    return { ok: true, battle: updatedBattle };
  }

  if (action === "cancel") {
    const battleId = String(body.battleId || "").trim();
    if (!battleId) throw new Error("battleId is required.");

    const battleRef = doc(db, "faceOffBattles", battleId);
    const cancelled = await runTransaction(db, async (tx) => {
      const snap = await tx.get(battleRef);
      if (!snap.exists()) throw new Error("Battle not found.");
      const battle = { ...(snap.data() as FaceOffBattle), id: snap.id };
      if (battle.creatorId !== currentUser.uid) {
        throw new Error("Only the battle creator can cancel.");
      }
      if (!["pending_invite", "open"].includes(battle.status)) {
        throw new Error("Only pending or open battles can be cancelled.");
      }
      tx.update(battleRef, { status: "cancelled", updatedAtMs: nowMs });
      return { ...battle, status: "cancelled" as const, updatedAtMs: nowMs };
    });

    return { ok: true, battle: cancelled };
  }

  if (action === "submit") {
    const battleId = String(body.battleId || "").trim();
    const projectTitle = String(body.projectTitle || "").trim();
    const projectDescription = String(body.projectDescription || "").trim();
    const thumbnailUrl = sanitizeServerImageUrl(body.thumbnailUrl);
    const rawProjectUrl = body.projectUrl;
    const rawProjectText = typeof body.projectText === "string" ? body.projectText.trim() : "";

    if (!battleId) throw new Error("battleId is required.");
    if (projectTitle.length < 2 || projectTitle.length > 120) {
      throw new Error("Project title must be between 2 and 120 characters.");
    }
    if (projectDescription.length < 5 || projectDescription.length > 2000) {
      throw new Error("Project description must be between 5 and 2000 characters.");
    }
    if (!thumbnailUrl) {
      throw new Error("A mandatory cover thumbnail image upload is required.");
    }

    const battleRef = doc(db, "faceOffBattles", battleId);
    const mySubRef = doc(db, "faceOffBattles", battleId, "submissions", currentUser.uid);

    const txOutcome = await runTransaction(db, async (tx) => {
      const battleSnap = await tx.get(battleRef);
      if (!battleSnap.exists()) throw new Error("Battle not found.");
      const battle = { ...(battleSnap.data() as FaceOffBattle), id: battleSnap.id };

      if (battle.creatorId !== currentUser.uid && battle.opponentId !== currentUser.uid) {
        throw new Error("Only competitors in this battle can submit entries.");
      }
      if (battle.status !== "submitting" || battle.isPublic) {
        throw new Error("Submissions are locked once voting begins.");
      }
      if (nowMs > battle.submissionDeadlineMs) {
        throw new Error("The submission deadline has passed.");
      }
      if (!battle.opponentId) {
        throw new Error("Both competitors must be in the battle before submitting.");
      }

      let cleanProjectUrl = "";
      let cleanProjectText = "";
      if (battle.submissionFormat === "image") {
        cleanProjectUrl = sanitizeServerImageUrl(rawProjectUrl);
        if (!cleanProjectUrl) {
          throw new Error("Please upload your actual project image.");
        }
      } else if (battle.submissionFormat === "link") {
        cleanProjectUrl = sanitizeServerExternalUrl(rawProjectUrl);
        if (!cleanProjectUrl) {
          throw new Error("Please provide a valid public https:// project URL.");
        }
      } else if (battle.submissionFormat === "text") {
        if (rawProjectText.length < 20 || rawProjectText.length > 12000) {
          throw new Error("Written project content must be between 20 and 12,000 characters.");
        }
        cleanProjectText = rawProjectText;
      }

      const otherUid = battle.creatorId === currentUser.uid ? battle.opponentId : battle.creatorId;
      const otherSubRef = doc(db, "faceOffBattles", battleId, "submissions", otherUid);
      const [existingMySubSnap, otherSubSnap] = await Promise.all([
        tx.get(mySubRef),
        tx.get(otherSubRef),
      ]);

      if (existingMySubSnap.exists() && existingMySubSnap.data()?.locked === true) {
        throw new Error("Your submission is already locked.");
      }

      const submittedAtMs = existingMySubSnap.exists()
        ? Math.floor(Number(existingMySubSnap.data()?.submittedAtMs || nowMs))
        : nowMs;

      const bothSubmitted =
        otherSubSnap.exists() && Boolean(String(otherSubSnap.data()?.thumbnailUrl || "").trim());

      const nextMySubmission: FaceOffSubmission = {
        userId: currentUser.uid,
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
      submittedSet.add(currentUser.uid);

      if (bothSubmitted) {
        const otherSub = otherSubSnap.data() as FaceOffSubmission;
        const creatorThumb =
          battle.creatorId === currentUser.uid ? nextMySubmission.thumbnailUrl : otherSub.thumbnailUrl;
        const opponentThumb =
          battle.opponentId === currentUser.uid ? nextMySubmission.thumbnailUrl : otherSub.thumbnailUrl;

        if (!creatorThumb || !opponentThumb) {
          throw new Error("Both competitors require their own cover thumbnail.");
        }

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
      void Promise.all([
        sendClientFaceOffNotification(b.creatorId, {
          senderId: b.opponentId || currentUser.uid,
          senderName: "Skill Face-Off",
          battleId: b.id,
          message: `Both projects submitted! Voting is now LIVE for 24h on "${b.challengeTitle}".`,
        }),
        b.opponentId
          ? sendClientFaceOffNotification(b.opponentId, {
              senderId: b.creatorId,
              senderName: "Skill Face-Off",
              battleId: b.id,
              message: `Both projects submitted! Voting is now LIVE for 24h on "${b.challengeTitle}".`,
            })
          : Promise.resolve(),
      ]);
    } else {
      void sendClientFaceOffNotification(txOutcome.otherUid, {
        senderId: currentUser.uid,
        senderName: "Opponent Ready",
        battleId: txOutcome.battle.id,
        message: `Your opponent uploaded their project for "${txOutcome.battle.challengeTitle}". Submit yours to launch voting!`,
      });
    }

    return {
      ok: true,
      battle: txOutcome.battle,
      submission: txOutcome.submission,
      votingJustStarted: txOutcome.votingJustStarted,
    };
  }

  if (action === "vote") {
    const battleId = String(body.battleId || "").trim();
    const selectedCompetitorId = String(body.selectedCompetitorId || "").trim();
    if (!battleId || !selectedCompetitorId) {
      throw new Error("battleId and selectedCompetitorId are required.");
    }

    const battleRef = doc(db, "faceOffBattles", battleId);
    const voteRef = doc(db, "faceOffBattles", battleId, "votes", currentUser.uid);

    const updatedBattle = await runTransaction(db, async (tx) => {
      const [battleSnap, voteSnap] = await Promise.all([tx.get(battleRef), tx.get(voteRef)]);
      if (!battleSnap.exists()) throw new Error("Battle not found.");
      const battle = { ...(battleSnap.data() as FaceOffBattle), id: battleSnap.id };

      if (battle.creatorId === currentUser.uid || battle.opponentId === currentUser.uid) {
        throw new Error("Competitors cannot vote in their own battle.");
      }
      if (battle.status !== "voting" || !battle.isPublic) {
        throw new Error("Voting is not currently open for this battle.");
      }
      if (battle.votingEndsAtMs && nowMs > battle.votingEndsAtMs) {
        throw new Error("The 24-hour voting window has closed.");
      }
      if (selectedCompetitorId !== battle.creatorId && selectedCompetitorId !== battle.opponentId) {
        throw new Error("Invalid competitor selection.");
      }
      if (voteSnap.exists()) {
        throw new Error("You have already voted in this battle.");
      }

      const isA = selectedCompetitorId === battle.creatorId;
      const nextVotesA = Math.floor(Number(battle.votesCountA || 0)) + (isA ? 1 : 0);
      const nextVotesB = Math.floor(Number(battle.votesCountB || 0)) + (isA ? 0 : 1);
      const nextTotal = nextVotesA + nextVotesB;

      tx.set(voteRef, {
        voterId: currentUser.uid,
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

    return { ok: true, battle: updatedBattle, myVote: selectedCompetitorId };
  }

  if (action === "assign-judges") {
    if (!isClientAdminUser(currentUser)) {
      throw new Error("Only verified platform admin can assign expert judges.");
    }

    const battleId = String(body.battleId || "").trim();
    const rawJudgeIds = Array.isArray(body.judgeIds) ? body.judgeIds : [];
    const judgeIds = Array.from(
      new Set(rawJudgeIds.map((id: unknown) => String(id || "").trim()).filter(Boolean))
    );

    if (!battleId) throw new Error("battleId is required.");
    if (judgeIds.length === 0 || judgeIds.length > FACE_OFF_REQUIRED_JUDGES) {
      throw new Error(`Assign between 1 and ${FACE_OFF_REQUIRED_JUDGES} unique judges.`);
    }

    const judgeSummaries = await Promise.all(judgeIds.map((jid) => getClientUserSummary(jid)));
    judgeSummaries.forEach((s, idx) => {
      if (!s) throw new Error(`Judge user ${judgeIds[idx]} not found.`);
    });

    const existingAssignSnaps = await getDocs(
      query(collection(db, "faceOffBattles", battleId, "judgeAssignments"), limit(10))
    );

    const battleRef = doc(db, "faceOffBattles", battleId);
    const updatedBattle = await runTransaction(db, async (tx) => {
      const snap = await tx.get(battleRef);
      if (!snap.exists()) throw new Error("Battle not found.");
      const battle = { ...(snap.data() as FaceOffBattle), id: snap.id };

      if (battle.judgingMode !== "community_plus_judges") {
        throw new Error("This battle uses Community Only judging.");
      }
      if (battle.status === "completed") {
        throw new Error("Cannot reassign judges on a completed battle.");
      }
      for (const jid of judgeIds) {
        if (jid === battle.creatorId || jid === battle.opponentId) {
          throw new Error("Competitors cannot be assigned as judges in their own battle.");
        }
      }

      const existingSubmitted = new Set(battle.judgeSubmittedIds || []);

      existingAssignSnaps.docs.forEach((docSnap) => {
        if (!judgeIds.includes(docSnap.id) && !existingSubmitted.has(docSnap.id)) {
          tx.delete(doc(db, "faceOffBattles", battleId, "judgeAssignments", docSnap.id));
        }
      });

      judgeSummaries.forEach((summary) => {
        if (!summary) return;
        const assignRef = doc(db, "faceOffBattles", battleId, "judgeAssignments", summary.uid);
        tx.set(
          assignRef,
          {
            judgeId: summary.uid,
            judgeName: summary.fullName,
            judgeUsername: summary.username,
            judgePhoto: summary.photoUrl,
            assignedBy: currentUser.uid,
            assignedAtMs: nowMs,
            scored: existingSubmitted.has(summary.uid),
          },
          { merge: true }
        );
      });

      const mergedJudgeIds = Array.from(
        new Set([...Array.from(existingSubmitted), ...judgeIds])
      ).slice(0, FACE_OFF_REQUIRED_JUDGES);

      tx.update(battleRef, {
        judgeIds: mergedJudgeIds,
        updatedAtMs: nowMs,
      });

      return { ...battle, judgeIds: mergedJudgeIds, updatedAtMs: nowMs } as FaceOffBattle;
    });

    void Promise.all(
      judgeIds.map((jid) =>
        sendClientFaceOffNotification(jid, {
          senderId: currentUser.uid,
          senderName: "Skill Face-Off Admin",
          battleId: updatedBattle.id,
          message: `You have been assigned as an Expert Judge for "${updatedBattle.challengeTitle}".`,
        })
      )
    );

    return { ok: true, battle: updatedBattle };
  }

  if (action === "judge-score") {
    const battleId = String(body.battleId || "").trim();
    const scoreA = Number(body.scoreA);
    const scoreB = Number(body.scoreB);
    const feedback = typeof body.feedback === "string" ? body.feedback.trim().slice(0, 500) : "";

    if (!battleId) throw new Error("battleId is required.");
    if (
      !Number.isFinite(scoreA) ||
      scoreA < 0 ||
      scoreA > 10 ||
      !Number.isFinite(scoreB) ||
      scoreB < 0 ||
      scoreB > 10
    ) {
      throw new Error("Judge scores must be between 0 and 10.");
    }

    const judgeSummary = await getClientUserSummary(currentUser.uid, currentUser);
    const battleRef = doc(db, "faceOffBattles", battleId);
    const assignRef = doc(db, "faceOffBattles", battleId, "judgeAssignments", currentUser.uid);
    const scoreRef = doc(db, "faceOffBattles", battleId, "judgeScores", currentUser.uid);

    const postScore = await runTransaction(db, async (tx) => {
      const [battleSnap, assignSnap, existingScoreSnap] = await Promise.all([
        tx.get(battleRef),
        tx.get(assignRef),
        tx.get(scoreRef),
      ]);
      if (!battleSnap.exists()) throw new Error("Battle not found.");
      const battle = { ...(battleSnap.data() as FaceOffBattle), id: battleSnap.id };

      if (battle.judgingMode !== "community_plus_judges") {
        throw new Error("This battle does not accept judge scores.");
      }
      if (battle.creatorId === currentUser.uid || battle.opponentId === currentUser.uid) {
        throw new Error("Competitors cannot judge their own battle.");
      }
      if (!assignSnap.exists() && !(battle.judgeIds || []).includes(currentUser.uid)) {
        throw new Error("You are not assigned as an approved judge for this battle.");
      }
      if (!["voting", "judging"].includes(battle.status)) {
        throw new Error("Judging is not open for this battle.");
      }
      if (existingScoreSnap.exists()) {
        throw new Error("You have already submitted your official scorecard.");
      }

      const roundedA = Math.round(scoreA * 10) / 10;
      const roundedB = Math.round(scoreB * 10) / 10;

      tx.set(scoreRef, {
        judgeId: currentUser.uid,
        judgeName: judgeSummary?.fullName || "Approved Judge",
        scoreA: roundedA,
        scoreB: roundedB,
        ...(feedback ? { feedback } : {}),
        submittedAtMs: nowMs,
      });

      if (assignSnap.exists()) {
        tx.update(assignRef, { scored: true });
      }

      const nextSubmittedIds = Array.from(
        new Set([...(battle.judgeSubmittedIds || []), currentUser.uid])
      );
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
      const finalized = await runClientFinalizeBattleTransaction(battleId, Math.floor(Date.now()));
      return { ok: true, battle: finalized.battle, finalized: !finalized.awaitingJudges };
    }

    return { ok: true, battle: postScore.battle, finalized: false };
  }

  if (action === "finalize") {
    const battleId = String(body.battleId || "").trim();
    if (!battleId) throw new Error("battleId is required.");

    const outcome = await runClientFinalizeBattleTransaction(battleId, nowMs);
    return {
      ok: true,
      battle: outcome.battle,
      awaitingJudges: outcome.awaitingJudges,
      judgeScoresCount: outcome.judgeScoresCount,
    };
  }

  throw new Error(`Unknown Skill Face-Off action: ${action}`);
}

async function callFaceOffApi<T = any>(action: string, payload: Record<string, any>): Promise<T> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error("Please sign in to continue.");
  }

  if (preferClientFirestore) {
    const fallbackResult = await executeClientFaceOffAction(action, payload, currentUser);
    if (fallbackResult?.battle) {
      emitFaceOffBattleMutated(fallbackResult.battle);
    } else {
      invalidateFaceOffCaches();
    }
    return fallbackResult as T;
  }

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), API_REQUEST_TIMEOUT_MS) : null;

  try {
    const idToken = await currentUser.getIdToken();
    const res = await fetch(getApiUrl(`/api/face-off/${action}`), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        ...payload,
        ...(firebaseConfig.databaseId ? { dbId: firebaseConfig.databaseId } : {}),
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const shouldFallback =
        res.status === 0 || shouldFallbackFromFaceOffHttpStatus(res.status, data?.code);

      if (shouldFallback) {
        markPreferClientFirestore();
        const fallbackResult = await executeClientFaceOffAction(action, payload, currentUser);
        if (fallbackResult?.battle) {
          emitFaceOffBattleMutated(fallbackResult.battle);
        } else {
          invalidateFaceOffCaches();
        }
        return fallbackResult as T;
      }

      throw new Error(formatFriendlyApiError(data?.error, `Request failed (${res.status})`));
    }

    if (data?.battle) {
      emitFaceOffBattleMutated(data.battle);
    } else {
      invalidateFaceOffCaches();
    }
    return data as T;
  } catch (err: any) {
    if (isNetworkFetchError(err)) {
      markPreferClientFirestore();
      const fallbackResult = await executeClientFaceOffAction(action, payload, currentUser);
      if (fallbackResult?.battle) {
        emitFaceOffBattleMutated(fallbackResult.battle);
      } else {
        invalidateFaceOffCaches();
      }
      return fallbackResult as T;
    }

    throw new Error(formatFriendlyApiError(err, "Unable to complete action right now."));
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

export async function fetchExploreFaceOffBattles(forceRefresh = false): Promise<FaceOffBattle[]> {
  if (!forceRefresh && exploreCache && Date.now() - exploreCache.ts < CACHE_TTL_MS) {
    return exploreCache.data;
  }

  const snap = await getDocs(
    query(collection(db, "faceOffBattles"), where("isPublic", "==", true), limit(40))
  );
  const items: FaceOffBattle[] = [];
  snap.forEach((d) => {
    items.push({ ...(d.data() as FaceOffBattle), id: d.id });
  });
  items.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
  exploreCache = { data: items, ts: Date.now() };
  return items;
}

export async function fetchOpenFaceOffBattles(forceRefresh = false): Promise<FaceOffBattle[]> {
  if (!forceRefresh && openCache && Date.now() - openCache.ts < CACHE_TTL_MS) {
    return openCache.data;
  }

  const snap = await getDocs(
    query(collection(db, "faceOffBattles"), where("status", "==", "open"), limit(30))
  );
  const items: FaceOffBattle[] = [];
  const now = Date.now();
  snap.forEach((d) => {
    const data = { ...(d.data() as FaceOffBattle), id: d.id };
    if (!data.opponentId && data.submissionDeadlineMs > now) {
      items.push(data);
    }
  });
  items.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
  openCache = { data: items, ts: Date.now() };
  return items;
}

export async function fetchMyFaceOffBattles(
  userId: string,
  forceRefresh = false
): Promise<FaceOffBattle[]> {
  if (!userId) return [];
  const cached = myBattlesCache.get(userId);
  if (!forceRefresh && cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.data;
  }

  const battlesCol = collection(db, "faceOffBattles");
  const [partSnap, judgeSnap] = await Promise.allSettled([
    getDocs(query(battlesCol, where("participantIds", "array-contains", userId), limit(30))),
    getDocs(query(battlesCol, where("judgeIds", "array-contains", userId), limit(15))),
  ]);

  const map = new Map<string, FaceOffBattle>();
  if (partSnap.status === "fulfilled") {
    partSnap.value.forEach((d) => map.set(d.id, { ...(d.data() as FaceOffBattle), id: d.id }));
  }
  if (judgeSnap.status === "fulfilled") {
    judgeSnap.value.forEach((d) => map.set(d.id, { ...(d.data() as FaceOffBattle), id: d.id }));
  }

  const list = Array.from(map.values()).sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
  myBattlesCache.set(userId, { data: list, ts: Date.now() });
  return list;
}

export async function fetchUnifiedExploreFaceOffFeed(
  userId: string,
  forceRefresh = false
): Promise<{ feed: FaceOffBattle[]; myBattles: FaceOffBattle[] }> {
  const [publicBattles, openBattles, myBattles] = await Promise.all([
    fetchExploreFaceOffBattles(forceRefresh),
    fetchOpenFaceOffBattles(forceRefresh),
    userId ? fetchMyFaceOffBattles(userId, forceRefresh) : Promise.resolve([]),
  ]);

  const map = new Map<string, FaceOffBattle>();
  for (const b of publicBattles) map.set(b.id, b);
  for (const b of openBattles) {
    if (!map.has(b.id)) map.set(b.id, b);
  }
  for (const b of myBattles) {
    if (!["declined", "cancelled", "expired"].includes(b.status) && !map.has(b.id)) {
      map.set(b.id, b);
    }
  }

  const feed = Array.from(map.values()).sort((a, b) => {
    const scoreStatus = (s: FaceOffBattle["status"]) =>
      s === "voting" ? 4 : s === "open" ? 3 : s === "submitting" || s === "pending_invite" ? 2 : 1;
    const diff = scoreStatus(b.status) - scoreStatus(a.status);
    if (diff !== 0) return diff;
    return (b.updatedAtMs || b.createdAtMs || 0) - (a.updatedAtMs || a.createdAtMs || 0);
  });

  return { feed, myBattles };
}

export async function fetchFollowingUserIds(userId: string): Promise<Set<string>> {
  if (!userId) return new Set();
  const cached = followingCache.get(userId);
  if (cached && Date.now() - cached.ts < FOLLOWING_CACHE_TTL_MS) {
    return cached.ids;
  }
  try {
    const snap = await getDocs(query(collection(db, "users", userId, "following"), limit(100)));
    const ids = new Set<string>();
    snap.forEach((d) => ids.add(d.id));
    followingCache.set(userId, { ids, ts: Date.now() });
    return ids;
  } catch {
    return new Set();
  }
}

export async function fetchFaceOffProfile(userId: string): Promise<FaceOffProfile | null> {
  if (!userId) return null;
  try {
    const snap = await getDoc(doc(db, "faceOffProfiles", userId));
    if (!snap.exists()) return null;
    return snap.data() as FaceOffProfile;
  } catch {
    return null;
  }
}

export async function fetchFaceOffRankings(forceRefresh = false): Promise<FaceOffProfile[]> {
  if (!forceRefresh && rankingsCache && Date.now() - rankingsCache.ts < CACHE_TTL_MS) {
    return rankingsCache.data;
  }
  try {
    const snap = await getDocs(
      query(collection(db, "faceOffProfiles"), orderBy("xp", "desc"), limit(25))
    );
    const list: FaceOffProfile[] = [];
    snap.forEach((d) => list.push({ ...(d.data() as FaceOffProfile), uid: d.id }));
    rankingsCache = { data: list, ts: Date.now() };
    return list;
  } catch {
    return [];
  }
}

export interface FaceOffBattleDetail {
  battle: FaceOffBattle;
  submissionA: FaceOffSubmission | null;
  submissionB: FaceOffSubmission | null;
  myVote: string | null;
  judgeAssignments: FaceOffJudgeAssignment[];
  judgeScores: FaceOffJudgeScore[];
}

export async function fetchSingleFaceOffSubmission(
  battleId: string,
  userId: string
): Promise<FaceOffSubmission | null> {
  if (!battleId || !userId) return null;
  try {
    const snap = await getDoc(doc(db, "faceOffBattles", battleId, "submissions", userId));
    return snap.exists() ? (snap.data() as FaceOffSubmission) : null;
  } catch {
    return null;
  }
}

export async function fetchFaceOffBattleDetail(
  battleId: string,
  currentUserId: string,
  isAdmin = false,
  knownBattle?: FaceOffBattle | null
): Promise<FaceOffBattleDetail> {
  const battleRef = doc(db, "faceOffBattles", battleId);

  if (knownBattle && knownBattle.id === battleId) {
    const isCreator = knownBattle.creatorId === currentUserId;
    const isOpponent = knownBattle.opponentId === currentUserId;
    const isJudge = Array.isArray(knownBattle.judgeIds) && knownBattle.judgeIds.includes(currentUserId);
    const canReadOtherSub = knownBattle.isPublic || isJudge || isAdmin;

    const [battleSnap, subASnap, subBSnap, voteSnap, assignSnap, scoresSnap] = await Promise.all([
      getDoc(battleRef),
      canReadOtherSub || isCreator
        ? getDoc(doc(db, "faceOffBattles", battleId, "submissions", knownBattle.creatorId)).catch(() => null)
        : Promise.resolve(null),
      knownBattle.opponentId && (canReadOtherSub || isOpponent)
        ? getDoc(doc(db, "faceOffBattles", battleId, "submissions", knownBattle.opponentId)).catch(() => null)
        : Promise.resolve(null),
      currentUserId
        ? getDoc(doc(db, "faceOffBattles", battleId, "votes", currentUserId)).catch(() => null)
        : Promise.resolve(null),
      knownBattle.judgingMode === "community_plus_judges"
        ? getDocs(query(collection(db, "faceOffBattles", battleId, "judgeAssignments"), limit(5))).catch(() => null)
        : Promise.resolve(null),
      knownBattle.judgingMode === "community_plus_judges"
        ? getDocs(query(collection(db, "faceOffBattles", battleId, "judgeScores"), limit(5))).catch(() => null)
        : Promise.resolve(null),
    ]);

    if (!battleSnap.exists()) {
      throw new Error("Battle not found.");
    }
    const battle = { ...(battleSnap.data() as FaceOffBattle), id: battleSnap.id };

    const submissionA = subASnap && subASnap.exists() ? (subASnap.data() as FaceOffSubmission) : null;
    const submissionB = subBSnap && subBSnap.exists() ? (subBSnap.data() as FaceOffSubmission) : null;
    const myVote =
      voteSnap && voteSnap.exists() ? String(voteSnap.data()?.selectedCompetitorId || "") || null : null;

    const judgeAssignments: FaceOffJudgeAssignment[] = [];
    assignSnap?.forEach((d) => judgeAssignments.push(d.data() as FaceOffJudgeAssignment));

    const judgeScores: FaceOffJudgeScore[] = [];
    scoresSnap?.forEach((d) => judgeScores.push(d.data() as FaceOffJudgeScore));

    return {
      battle,
      submissionA,
      submissionB,
      myVote,
      judgeAssignments,
      judgeScores,
    };
  }

  const battleSnap = await getDoc(battleRef);
  if (!battleSnap.exists()) {
    throw new Error("Battle not found.");
  }

  const battle = { ...(battleSnap.data() as FaceOffBattle), id: battleSnap.id };
  const isCreator = battle.creatorId === currentUserId;
  const isOpponent = battle.opponentId === currentUserId;
  const isJudge = Array.isArray(battle.judgeIds) && battle.judgeIds.includes(currentUserId);
  const canReadOtherSub = battle.isPublic || isJudge || isAdmin;

  const [subASnap, subBSnap, voteSnap, assignSnap, scoresSnap] = await Promise.all([
    canReadOtherSub || isCreator
      ? getDoc(doc(db, "faceOffBattles", battleId, "submissions", battle.creatorId)).catch(() => null)
      : Promise.resolve(null),
    battle.opponentId && (canReadOtherSub || isOpponent)
      ? getDoc(doc(db, "faceOffBattles", battleId, "submissions", battle.opponentId)).catch(() => null)
      : Promise.resolve(null),
    currentUserId
      ? getDoc(doc(db, "faceOffBattles", battleId, "votes", currentUserId)).catch(() => null)
      : Promise.resolve(null),
    battle.judgingMode === "community_plus_judges"
      ? getDocs(query(collection(db, "faceOffBattles", battleId, "judgeAssignments"), limit(5))).catch(() => null)
      : Promise.resolve(null),
    battle.judgingMode === "community_plus_judges"
      ? getDocs(query(collection(db, "faceOffBattles", battleId, "judgeScores"), limit(5))).catch(() => null)
      : Promise.resolve(null),
  ]);

  const submissionA = subASnap && subASnap.exists() ? (subASnap.data() as FaceOffSubmission) : null;
  const submissionB = subBSnap && subBSnap.exists() ? (subBSnap.data() as FaceOffSubmission) : null;
  const myVote =
    voteSnap && voteSnap.exists() ? String(voteSnap.data()?.selectedCompetitorId || "") || null : null;

  const judgeAssignments: FaceOffJudgeAssignment[] = [];
  assignSnap?.forEach((d) => judgeAssignments.push(d.data() as FaceOffJudgeAssignment));

  const judgeScores: FaceOffJudgeScore[] = [];
  scoresSnap?.forEach((d) => judgeScores.push(d.data() as FaceOffJudgeScore));

  return {
    battle,
    submissionA,
    submissionB,
    myVote,
    judgeAssignments,
    judgeScores,
  };
}

export interface CreateFaceOffInput {
  skillName: string;
  challengeTitle: string;
  description: string;
  difficulty: FaceOffDifficulty;
  submissionFormat: FaceOffSubmissionFormat;
  battleMode: FaceOffBattleMode;
  judgingMode: FaceOffJudgingMode;
  submissionDeadlineMs: number;
  opponentId?: string;
  referenceImageUrl?: string;
}

export async function createFaceOffBattle(input: CreateFaceOffInput): Promise<FaceOffBattle> {
  const res = await callFaceOffApi<{ ok: boolean; battle: FaceOffBattle }>("create", input);
  return res.battle;
}

export async function respondToFaceOffBattle(
  battleId: string,
  action: "accept" | "decline" | "join"
): Promise<FaceOffBattle> {
  const res = await callFaceOffApi<{ ok: boolean; battle: FaceOffBattle }>("respond", {
    battleId,
    action,
  });
  return res.battle;
}

export async function cancelFaceOffBattle(battleId: string): Promise<FaceOffBattle> {
  const res = await callFaceOffApi<{ ok: boolean; battle: FaceOffBattle }>("cancel", { battleId });
  return res.battle;
}

export interface SubmitFaceOffProjectInput {
  battleId: string;
  projectTitle: string;
  projectDescription: string;
  projectUrl?: string;
  projectText?: string;
  thumbnailUrl: string;
}

export async function submitFaceOffProject(
  input: SubmitFaceOffProjectInput
): Promise<{ battle: FaceOffBattle; submission: FaceOffSubmission; votingJustStarted: boolean }> {
  const cleanedUrl = input.projectUrl ? sanitizeExternalLink(input.projectUrl) || input.projectUrl : "";
  return callFaceOffApi("submit", {
    ...input,
    projectUrl: cleanedUrl,
  });
}

export async function castFaceOffVote(
  battleId: string,
  selectedCompetitorId: string
): Promise<{ battle: FaceOffBattle; myVote: string }> {
  return callFaceOffApi("vote", { battleId, selectedCompetitorId });
}

export async function assignFaceOffJudges(
  battleId: string,
  judgeIds: string[]
): Promise<FaceOffBattle> {
  const res = await callFaceOffApi<{ ok: boolean; battle: FaceOffBattle }>("assign-judges", {
    battleId,
    judgeIds,
  });
  return res.battle;
}

export async function submitFaceOffJudgeScore(
  battleId: string,
  scoreA: number,
  scoreB: number,
  feedback?: string
): Promise<{ battle: FaceOffBattle; finalized: boolean }> {
  return callFaceOffApi("judge-score", { battleId, scoreA, scoreB, feedback });
}

export async function finalizeFaceOffBattle(
  battleId: string
): Promise<{ battle: FaceOffBattle; awaitingJudges?: boolean; judgeScoresCount?: number }> {
  return callFaceOffApi("finalize", { battleId });
}
