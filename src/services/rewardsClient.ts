import { doc, serverTimestamp, updateDoc } from "firebase/firestore";
import { auth, db, firebaseConfig } from "../firebase";
import { formatFriendlyApiError, getApiUrl, isNetworkFetchError } from "../utils/apiConfig";
import { trackSkillSessionCompletedActivity } from "./campusReferralService";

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

async function postAuthoritativeReward<T>(
  endpoint: string,
  payload: Record<string, unknown>,
  allowDirectFallback: boolean
): Promise<{ ok: true; data: T } | { ok: false; shouldFallback: true }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error("Please sign in to complete this action.");
  }

  if (allowDirectFallback && preferDirectFirestoreRewardsFallback) {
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
      if (allowDirectFallback && shouldFallbackFromHttpStatus(res.status, data?.code)) {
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
    if (allowDirectFallback && isNetworkFetchError(err)) {
      preferDirectFirestoreRewardsFallback = true;
      return { ok: false, shouldFallback: true };
    }
    throw new Error(formatFriendlyApiError(err, "Unable to save right now. Please try again."));
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

async function completeSessionDirectFallback(
  sessionId: string
): Promise<{
  ok: boolean;
  sessionId: string;
  rewarded: boolean;
  completionVerified: boolean;
  alreadyAwarded: boolean;
  teacherPointsAdded: number;
  learnerPointsAdded: number;
  verifiedOverlapSeconds?: number;
  reason?: string;
}> {
  if (sessionId) {
    try {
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
    } catch (err) {
      console.warn("[RewardsClient] Non-fatal direct session complete fallback:", err);
    }
  }

  return {
    ok: true,
    sessionId,
    rewarded: false,
    completionVerified: false,
    alreadyAwarded: false,
    teacherPointsAdded: 0,
    learnerPointsAdded: 0,
    reason: "offline_unverified_completion",
  };
}

export async function completeSessionWithServerRewards(
  sessionId: string,
  _actualDurationSeconds?: number
): Promise<{
  ok: boolean;
  sessionId: string;
  rewarded?: boolean;
  completionVerified?: boolean;
  alreadyAwarded: boolean;
  teacherPointsAdded: number;
  learnerPointsAdded: number;
  verifiedOverlapSeconds?: number;
  reason?: string;
}> {
  const result = await postAuthoritativeReward<{
    ok: boolean;
    sessionId: string;
    rewarded?: boolean;
    completionVerified?: boolean;
    alreadyAwarded: boolean;
    teacherPointsAdded: number;
    learnerPointsAdded: number;
    verifiedOverlapSeconds?: number;
    reason?: string;
  }>(
    "/api/rewards/session-complete",
    {
      // Never send client-calculated duration for rewards; server computes overlap via dual check-in.
      sessionId,
    },
    true
  );

  if (result.ok) {
    void trackSkillSessionCompletedActivity(sessionId);
    return result.data;
  }
  const fallbackRes = await completeSessionDirectFallback(sessionId);
  void trackSkillSessionCompletedActivity(sessionId);
  return fallbackRes;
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
  }>("/api/rewards/submit-review", serverPayload, false);

  if (result.ok) {
    return result.data;
  }
  throw new Error("Session review verification service is currently unavailable. Please try again.");
}
