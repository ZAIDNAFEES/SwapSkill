import {
  addDoc,
  arrayUnion,
  collection,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import { auth, db, firebaseConfig } from "../firebase";
import { formatFriendlyApiError, getApiUrl, isNetworkFetchError } from "../utils/apiConfig";
import { logWarn } from "../utils/logger";

const REWARDS_REQUEST_TIMEOUT_MS = 10_000;
let preferDirectFirestoreRewardsFallback = false;

function shouldFallbackFromHttpStatus(status: number, code?: string): boolean {
  return (
    status === 404 ||
    status === 405 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    code === "ADMIN_DB_UNAVAILABLE"
  );
}

function sanitizeDocIdSegment(raw: string): string {
  return String(raw || "").replace(/[^a-zA-Z0-9_-]/g, "_");
}

function resolveSessionReviewee(
  sessionData: Record<string, any> | null,
  currentUid: string,
  hintPartnerUid?: string
): string {
  if (sessionData) {
    const teacherId = String(sessionData.teacherId || "").trim();
    const learnerId = String(sessionData.learnerId || sessionData.studentId || "").trim();
    const participantIds = Array.isArray(sessionData.participantIds) ? sessionData.participantIds : [];
    if (teacherId === currentUid && learnerId && learnerId !== currentUid) return learnerId;
    if (learnerId === currentUid && teacherId && teacherId !== currentUid) return teacherId;
    const otherParticipant = participantIds.find(
      (id: unknown) => typeof id === "string" && id.trim() && id.trim() !== currentUid
    );
    if (typeof otherParticipant === "string" && otherParticipant.trim()) {
      return otherParticipant.trim();
    }
  }
  const trimmedHint = String(hintPartnerUid || "").trim();
  if (trimmedHint && trimmedHint !== currentUid && trimmedHint !== "partner") {
    return trimmedHint;
  }
  return "";
}

async function postAuthoritativeReward<T>(
  endpoint: string,
  payload: Record<string, unknown>
): Promise<{ ok: true; data: T } | { ok: false; shouldFallback: true }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error("Please sign in to complete this action.");
  }

  if (preferDirectFirestoreRewardsFallback) {
    return { ok: false, shouldFallback: true };
  }

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), REWARDS_REQUEST_TIMEOUT_MS) : null;

  try {
    const token = await user.getIdToken();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };
    if (firebaseConfig.databaseId && firebaseConfig.databaseId !== "(default)") {
      headers["X-SwapSkill-Db-Id"] = firebaseConfig.databaseId;
    }

    const res = await fetch(getApiUrl(endpoint), {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      ...(controller ? { signal: controller.signal } : {}),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (shouldFallbackFromHttpStatus(res.status, data?.code)) {
        preferDirectFirestoreRewardsFallback = true;
        return { ok: false, shouldFallback: true };
      }
      const err: any = new Error(
        formatFriendlyApiError(data?.error, `Request could not be completed (${res.status}).`)
      );
      err.status = res.status;
      err.code = data?.code;
      throw err;
    }

    return { ok: true, data: data as T };
  } catch (err: any) {
    if (isNetworkFetchError(err)) {
      preferDirectFirestoreRewardsFallback = true;
      return { ok: false, shouldFallback: true };
    }
    throw new Error(formatFriendlyApiError(err, "Unable to save right now. Please try again."));
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

async function completeSessionDirectFallback(
  sessionId: string,
  actualDurationSeconds?: number
): Promise<{
  ok: boolean;
  sessionId: string;
  alreadyAwarded: boolean;
  teacherPointsAdded: number;
  learnerPointsAdded: number;
}> {
  if (sessionId) {
    try {
      await updateDoc(doc(db, "sessions", sessionId), {
        status: "Completed",
        sessionEnded: true,
        isEnded: true,
        meetingEnded: true,
        isLive: false,
        currentCallId: null,
        currentCallCallerId: null,
        actualEndTime: serverTimestamp(),
        completedAt: serverTimestamp(),
        ...(typeof actualDurationSeconds === "number" && Number.isFinite(actualDurationSeconds)
          ? { actualDurationSeconds: Math.max(0, Math.round(actualDurationSeconds)) }
          : {}),
      });
    } catch (err) {
      console.warn("[RewardsClient] Non-fatal direct session complete fallback:", err);
    }
  }

  return {
    ok: true,
    sessionId,
    alreadyAwarded: false,
    teacherPointsAdded: 0,
    learnerPointsAdded: 0,
  };
}

export async function completeSessionWithServerRewards(
  sessionId: string,
  actualDurationSeconds?: number
): Promise<{
  ok: boolean;
  sessionId: string;
  alreadyAwarded: boolean;
  teacherPointsAdded: number;
  learnerPointsAdded: number;
}> {
  const result = await postAuthoritativeReward<{
    ok: boolean;
    sessionId: string;
    alreadyAwarded: boolean;
    teacherPointsAdded: number;
    learnerPointsAdded: number;
  }>("/api/rewards/session-complete", {
    sessionId,
    ...(typeof actualDurationSeconds === "number" ? { actualDurationSeconds } : {}),
  });

  if (result.ok) {
    return result.data;
  }
  return completeSessionDirectFallback(sessionId, actualDurationSeconds);
}

export async function submitSessionReviewWithServerRewards(input: {
  sessionId: string;
  rating: number;
  comment: string;
  taughtProperly: "yes" | "no" | "partial" | "";
  feedbackChips: string[];
  partnerUid?: string;
  skillName?: string;
  reviewerName?: string;
}): Promise<{
  ok: boolean;
  reviewId: string;
  revieweeId: string;
  rating: number;
  reviewCount: number;
  bonusPointsAwarded: number;
  creditAwarded: boolean;
}> {
  const serverPayload = {
    sessionId: input.sessionId,
    rating: input.rating,
    comment: input.comment,
    taughtProperly: input.taughtProperly,
    feedbackChips: input.feedbackChips,
  };

  const result = await postAuthoritativeReward<{
    ok: boolean;
    reviewId: string;
    revieweeId: string;
    rating: number;
    reviewCount: number;
    bonusPointsAwarded: number;
    creditAwarded: boolean;
  }>("/api/rewards/submit-review", serverPayload);

  if (result.ok) {
    return result.data;
  }

  // Direct Firestore fallback (strictly compliant with firestore.rules:
  // writes immutable reviews/{reviewId} and updates participant-owned sessions/{sessionId};
  // never modifies Admin-locked user stats or rewardLedger).
  const user = auth.currentUser;
  if (!user) {
    throw new Error("Please sign in to submit your review.");
  }

  const sessionId = String(input.sessionId || "").trim();
  const safeSessionSegment = sanitizeDocIdSegment(sessionId);
  const safeUidSegment = sanitizeDocIdSegment(user.uid);
  const reviewId = `review_${safeSessionSegment || "session"}_${safeUidSegment}`.slice(0, 128);
  const reviewRef = doc(db, "reviews", reviewId);
  const sessionRef = doc(db, "sessions", sessionId);

  const [sessionSnap, existingReviewSnap] = await Promise.all([
    sessionId
      ? getDoc(sessionRef).catch((err) => {
          logWarn("rewards.session.read", err);
          return null;
        })
      : Promise.resolve(null),
    getDoc(reviewRef).catch((err) => {
      logWarn("rewards.review.read", err);
      return null;
    }),
  ]);

  const sData = sessionSnap && sessionSnap.exists() ? (sessionSnap.data() as Record<string, any>) : null;
  const revieweeId = resolveSessionReviewee(sData, user.uid, input.partnerUid);

  if (!revieweeId) {
    throw new Error("Could not identify your session partner for this review.");
  }

  const rating = Math.min(5, Math.max(1, Math.round(Number(input.rating || 5) * 10) / 10));
  const comment = String(input.comment || "").trim().slice(0, 1000);
  if (!comment) {
    throw new Error("Please add a brief review note.");
  }

  const skillTaught = String(
    input.skillName || sData?.skillName || sData?.skill || "Skill Exchange"
  ).slice(0, 100);
  const reviewerName = String(
    input.reviewerName || user.displayName || "SwapSkill Member"
  ).slice(0, 80);

  if (!existingReviewSnap || !existingReviewSnap.exists()) {
    await setDoc(reviewRef, {
      sessionId,
      reviewerId: user.uid,
      revieweeId,
      reviewerName,
      rating,
      comment,
      taughtProperly: input.taughtProperly || "",
      feedbackChips: Array.isArray(input.feedbackChips) ? input.feedbackChips.slice(0, 10) : [],
      skillTaught,
      createdAt: serverTimestamp(),
    });
  }

  if (sessionSnap && sessionSnap.exists()) {
    await updateDoc(sessionRef, {
      rating,
      feedbackText: comment,
      feedbackChips: Array.isArray(input.feedbackChips) ? input.feedbackChips.slice(0, 10) : [],
      taughtProperlyRating: input.taughtProperly || "",
      reviewedBy: arrayUnion(user.uid),
    }).catch((err) => {
      console.warn("[RewardsClient] Non-fatal session review sync update:", err);
    });
  }

  // Best-effort partner notification (permitted by firestore.rules when senderId == auth.uid)
  addDoc(collection(db, "users", revieweeId, "notifications"), {
    type: "review",
    senderId: user.uid,
    senderName: reviewerName,
    senderPhoto: "",
    referenceId: sessionId,
    message: `rated your ${skillTaught} live swap (${rating.toFixed(1)}★)`,
    read: false,
    createdAt: serverTimestamp(),
  }).catch((err) => {
    logWarn("rewards.review.notifWrite", err);
  });

  return {
    ok: true,
    reviewId,
    revieweeId,
    rating,
    reviewCount: 1,
    bonusPointsAwarded: 0,
    creditAwarded: false,
  };
}
