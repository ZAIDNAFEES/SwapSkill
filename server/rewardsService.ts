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
  verifyFirebaseIdTokenStrict,
} from "./securityUtils.js";

const firestoreCache = new Map<string, Firestore>();
let cachedApp: App | null = null;

function getRewardsAdminApp(): App | null {
  if (cachedApp) return cachedApp;
  const existing = getApps();
  if (existing.length > 0 && existing[0]) {
    cachedApp = existing[0];
    return cachedApp;
  }

  const sa = getServiceAccountCredentials();
  if (sa) {
    try {
      cachedApp = initializeApp({
        credential: cert({
          projectId: sa.project_id || DEFAULT_PROJECT_ID,
          clientEmail: sa.client_email,
          privateKey: sa.private_key,
        }),
        projectId: sa.project_id || DEFAULT_PROJECT_ID,
      });
      return cachedApp;
    } catch (err) {
      console.warn("[Rewards] Admin init with service account failed:", err);
    }
  }

  try {
    cachedApp = initializeApp({ projectId: DEFAULT_PROJECT_ID });
    return cachedApp;
  } catch {
    return null;
  }
}

export function getRewardsFirestore(req?: any, injectedDb?: Firestore | null): Firestore | null {
  if (injectedDb) return injectedDb;
  const app = getRewardsAdminApp();
  if (!app) return null;

  const candidates = getCandidateDatabaseIds(req);
  const dbId = candidates[0] || DEFAULT_DATABASE_ID || "(default)";
  const cached = firestoreCache.get(dbId);
  if (cached) return cached;

  try {
    const db = dbId && dbId !== "(default)" ? getFirestore(app, dbId) : getFirestore(app);
    firestoreCache.set(dbId, db);
    return db;
  } catch (err) {
    console.warn(`[Rewards] Failed to open Firestore (${dbId}):`, err);
    return null;
  }
}

function parseJsonBody(rawBody: any): Record<string, any> {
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

function mapRewardsError(err: any): { status: number; code: string; message: string } {
  const msg = String(err?.message || err || "Unknown server error");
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
      message: "Database service unavailable for authoritative rewards.",
    };
  }
  if (typeof err?.statusCode === "number") {
    return {
      status: err.statusCode,
      code: err.code || "BAD_REQUEST",
      message: msg,
    };
  }
  return { status: 500, code: "INTERNAL_ERROR", message: "Failed to process reward operation." };
}

class RewardHttpError extends Error {
  statusCode: number;
  code: string;
  constructor(statusCode: number, message: string, code = "BAD_REQUEST") {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export async function handleSessionCompleteReward(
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

  try {
    const token = extractBearerOrBodyToken(req);
    const authUser = token ? await verifyFirebaseIdTokenStrict(token) : null;
    if (!authUser?.uid) {
      return res.status(401).json({ error: "Unauthorized: Valid Firebase authentication token required." });
    }

    const rate = checkRateLimit(`reward-session:${authUser.uid}:${getClientIp(req)}`, 25, 60_000);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({ error: "Too many completion requests. Please wait a moment." });
    }

    const body = parseJsonBody(req.body);
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!isValidFirestoreDocId(sessionId)) {
      return res.status(400).json({ error: "Valid sessionId is required." });
    }

    const rawDuration = Number(body.actualDurationSeconds);
    const actualDurationSeconds =
      Number.isFinite(rawDuration) && rawDuration >= 0
        ? Math.min(86400, Math.round(rawDuration))
        : null;

    const db = getRewardsFirestore(req, injectedDb);
    if (!db) {
      return res.status(503).json({
        error: "Database service unavailable.",
        code: "ADMIN_DB_UNAVAILABLE",
      });
    }

    const sessionRef = db.collection("sessions").doc(sessionId);
    const ledgerRef = db.collection("rewardLedger").doc(`session_complete_${sessionId}`);

    const outcome = await db.runTransaction(async (tx) => {
      const [sessionSnap, ledgerSnap] = await Promise.all([tx.get(sessionRef), tx.get(ledgerRef)]);
      if (!sessionSnap.exists) {
        throw new RewardHttpError(404, "Session not found.", "NOT_FOUND");
      }

      const sData = sessionSnap.data() || {};
      const teacherId = String(sData.teacherId || "").trim();
      const learnerId = String(sData.learnerId || sData.studentId || "").trim();
      const createdBy = String(sData.createdBy || "").trim();
      const participantIds = Array.isArray(sData.participantIds) ? sData.participantIds : [];

      const isParticipant =
        teacherId === authUser.uid ||
        learnerId === authUser.uid ||
        createdBy === authUser.uid ||
        participantIds.includes(authUser.uid);

      if (!isParticipant) {
        throw new RewardHttpError(403, "Forbidden: Caller is not a participant in this session.", "FORBIDDEN");
      }

      const normalizedStatus = String(sData.status || "").trim().toLowerCase();
      if (["cancelled", "rejected", "declined", "deleted"].includes(normalizedStatus)) {
        throw new RewardHttpError(400, "Cannot complete a cancelled or declined session.", "INVALID_STATE");
      }

      if (!isValidFirestoreDocId(teacherId) || !isValidFirestoreDocId(learnerId) || teacherId === learnerId) {
        throw new RewardHttpError(400, "Invalid session participant pair.", "INVALID_PARTICIPANTS");
      }

      if (ledgerSnap.exists || sData.completionRewardsAwarded === true) {
        if (normalizedStatus !== "completed") {
          tx.update(sessionRef, {
            status: "Completed",
            sessionEnded: true,
            isEnded: true,
            meetingEnded: true,
            isLive: false,
            currentCallId: null,
            currentCallCallerId: null,
            completedAt: sData.completedAt || FieldValue.serverTimestamp(),
            actualEndTime: sData.actualEndTime || FieldValue.serverTimestamp(),
            ...(actualDurationSeconds !== null ? { actualDurationSeconds } : {}),
          });
        }
        return {
          alreadyAwarded: true,
          teacherId,
          learnerId,
          teacherName: String(sData.teacherName || "Swap Partner"),
          skillName: String(sData.skillName || sData.skill || "Skill Exchange"),
        };
      }

      const teacherRef = db.collection("users").doc(teacherId);
      const learnerRef = db.collection("users").doc(learnerId);
      const [teacherSnap, learnerSnap] = await Promise.all([tx.get(teacherRef), tx.get(learnerRef)]);

      if (teacherSnap.exists) {
        const tData = teacherSnap.data() || {};
        tx.update(teacherRef, {
          sessionsCount: Number(tData.sessionsCount || 0) + 1,
          swapsCompleted: Number(tData.swapsCompleted || 0) + 1,
          points: Number(tData.points || 0) + 50,
        });
      }

      if (learnerSnap.exists) {
        const lData = learnerSnap.data() || {};
        tx.update(learnerRef, {
          points: Number(lData.points || 0) + 20,
        });
      }

      tx.set(ledgerRef, {
        type: "session_complete",
        sessionId,
        teacherId,
        learnerId,
        teacherPointsDelta: 50,
        learnerPointsDelta: 20,
        awardedBy: authUser.uid,
        awardedAt: FieldValue.serverTimestamp(),
      });

      tx.update(sessionRef, {
        status: "Completed",
        sessionEnded: true,
        isEnded: true,
        meetingEnded: true,
        isLive: false,
        currentCallId: null,
        currentCallCallerId: null,
        completionRewardsAwarded: true,
        actualEndTime: sData.actualEndTime || FieldValue.serverTimestamp(),
        completedAt: sData.completedAt || FieldValue.serverTimestamp(),
        ...(actualDurationSeconds !== null ? { actualDurationSeconds } : {}),
      });

      return {
        alreadyAwarded: false,
        teacherId,
        learnerId,
        teacherName: String(sData.teacherName || "Swap Partner"),
        skillName: String(sData.skillName || sData.skill || "Skill Exchange"),
      };
    });

    if (!outcome.alreadyAwarded) {
      const partnerId = outcome.teacherId === authUser.uid ? outcome.learnerId : outcome.teacherId;
      const partnerBonus = partnerId === outcome.teacherId ? 50 : 20;
      if (isValidFirestoreDocId(partnerId) && partnerId !== authUser.uid) {
        await db
          .collection("users")
          .doc(partnerId)
          .collection("notifications")
          .add({
            type: "booking",
            senderId: authUser.uid,
            senderName: outcome.teacherName,
            senderPhoto: "",
            referenceId: sessionId,
            message: `marked the session [${outcome.skillName}] as successfully completed! +${partnerBonus} points added!`,
            read: false,
            createdAt: FieldValue.serverTimestamp(),
          })
          .catch(() => {});
      }
    }

    return res.status(200).json({
      ok: true,
      sessionId,
      alreadyAwarded: outcome.alreadyAwarded,
      teacherPointsAdded: outcome.alreadyAwarded ? 0 : 50,
      learnerPointsAdded: outcome.alreadyAwarded ? 0 : 20,
    });
  } catch (err: any) {
    const mapped = mapRewardsError(err);
    if (mapped.status >= 500) {
      console.error("[/api/rewards/session-complete Error]:", err);
    }
    return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
  }
}

export async function handleSubmitReviewReward(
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

  try {
    const token = extractBearerOrBodyToken(req);
    const authUser = token ? await verifyFirebaseIdTokenStrict(token) : null;
    if (!authUser?.uid) {
      return res.status(401).json({ error: "Unauthorized: Valid Firebase authentication token required." });
    }

    const rate = checkRateLimit(`reward-review:${authUser.uid}:${getClientIp(req)}`, 20, 60_000);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({ error: "Too many review submissions. Please wait a moment." });
    }

    const body = parseJsonBody(req.body);
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!isValidFirestoreDocId(sessionId)) {
      return res.status(400).json({ error: "Valid sessionId is required." });
    }

    const rawRating = Number(body.rating);
    if (!Number.isFinite(rawRating) || rawRating < 1 || rawRating > 5) {
      return res.status(400).json({ error: "Rating must be a valid number between 1 and 5." });
    }
    const rating = Math.round(rawRating * 10) / 10;

    const comment = typeof body.comment === "string" ? body.comment.trim() : "";
    if (comment.length < 1 || comment.length > 1000) {
      return res.status(400).json({ error: "Written review comment must be between 1 and 1000 characters." });
    }

    const taughtProperlyRaw = typeof body.taughtProperly === "string" ? body.taughtProperly.trim().toLowerCase() : "";
    const taughtProperly =
      taughtProperlyRaw === "yes" || taughtProperlyRaw === "no" || taughtProperlyRaw === "partial"
        ? taughtProperlyRaw
        : "";

    const rawChips = Array.isArray(body.feedbackChips) ? body.feedbackChips : [];
    const feedbackChips = rawChips
      .filter((c: unknown) => typeof c === "string" && c.trim().length > 0)
      .map((c: string) => c.trim().slice(0, 60))
      .slice(0, 10);

    const db = getRewardsFirestore(req, injectedDb);
    if (!db) {
      return res.status(503).json({
        error: "Database service unavailable.",
        code: "ADMIN_DB_UNAVAILABLE",
      });
    }

    const sessionRef = db.collection("sessions").doc(sessionId);
    const ledgerRef = db.collection("rewardLedger").doc(`review_${sessionId}_${authUser.uid}`);
    const reviewDocId = `review_${sessionId}_${authUser.uid}`;
    const reviewRef = db.collection("reviews").doc(reviewDocId);

    const outcome = await db.runTransaction(async (tx) => {
      const [sessionSnap, ledgerSnap, deterministicReviewSnap, existingReviewsSnap] = await Promise.all([
        tx.get(sessionRef),
        tx.get(ledgerRef),
        tx.get(reviewRef),
        tx.get(
          db
            .collection("reviews")
            .where("sessionId", "==", sessionId)
            .where("reviewerId", "==", authUser.uid)
            .limit(1)
        ),
      ]);

      if (!sessionSnap.exists) {
        throw new RewardHttpError(404, "Session not found.", "NOT_FOUND");
      }

      const sData = sessionSnap.data() || {};
      const teacherId = String(sData.teacherId || "").trim();
      const learnerId = String(sData.learnerId || sData.studentId || "").trim();
      const participantIds = Array.isArray(sData.participantIds) ? sData.participantIds : [];

      const isParticipant =
        teacherId === authUser.uid ||
        learnerId === authUser.uid ||
        participantIds.includes(authUser.uid);

      if (!isParticipant) {
        throw new RewardHttpError(403, "Forbidden: Caller is not a participant in this session.", "FORBIDDEN");
      }

      const normalizedStatus = String(sData.status || "").trim().toLowerCase();
      if (["cancelled", "rejected", "declined", "deleted"].includes(normalizedStatus)) {
        throw new RewardHttpError(400, "Cannot review a cancelled or declined session.", "INVALID_STATE");
      }

      const revieweeId =
        teacherId === authUser.uid
          ? learnerId
          : learnerId === authUser.uid
          ? teacherId
          : participantIds.find((id: unknown) => typeof id === "string" && id !== authUser.uid) || "";

      if (!isValidFirestoreDocId(revieweeId) || revieweeId === authUser.uid) {
        throw new RewardHttpError(400, "Valid partner reviewee could not be resolved for this session.", "INVALID_PARTICIPANTS");
      }

      if (ledgerSnap.exists || deterministicReviewSnap.exists || !existingReviewsSnap.empty) {
        throw new RewardHttpError(409, "You have already submitted a review for this session.", "ALREADY_REVIEWED");
      }

      const reviewerRef = db.collection("users").doc(authUser.uid);
      const revieweeRef = db.collection("users").doc(revieweeId);
      const revieweeReviewsQuery = db.collection("reviews").where("revieweeId", "==", revieweeId);

      const [reviewerSnap, revieweeSnap, allRevieweeReviewsSnap] = await Promise.all([
        tx.get(reviewerRef),
        tx.get(revieweeRef),
        tx.get(revieweeReviewsQuery),
      ]);

      const reviewerData = reviewerSnap.data() || {};
      const revieweeData = revieweeSnap.data() || {};

      const reviewerName = String(
        reviewerData.fullName ||
          (teacherId === authUser.uid ? sData.teacherName : sData.learnerName || sData.studentName) ||
          "SwapSkill Member"
      ).slice(0, 80);
      const reviewerPhoto = String(reviewerData.photoUrl || "").slice(0, 500);
      const skillName = String(sData.skillName || sData.skill || "Skill Exchange").slice(0, 100);

      let sumRatings = rating;
      let countRatings = 1;
      allRevieweeReviewsSnap.forEach((docSnap) => {
        const val = Number(docSnap.data()?.rating || 0);
        if (Number.isFinite(val) && val > 0) {
          sumRatings += val;
          countRatings += 1;
        }
      });

      const avgRating = parseFloat((sumRatings / countRatings).toFixed(1));
      const bonusPointsAwarded = taughtProperly === "yes" ? 25 : 0;
      const creditAwarded = taughtProperly === "no";

      tx.set(reviewRef, {
        sessionId,
        reviewerId: authUser.uid,
        revieweeId,
        reviewerName,
        rating,
        comment,
        taughtProperly,
        feedbackChips,
        skillTaught: skillName,
        createdAt: FieldValue.serverTimestamp(),
      });

      tx.set(ledgerRef, {
        type: "session_review",
        sessionId,
        reviewerId: authUser.uid,
        revieweeId,
        rating,
        taughtProperly,
        bonusPointsAwarded,
        creditAwarded,
        awardedAt: FieldValue.serverTimestamp(),
      });

      if (revieweeSnap.exists) {
        const revieweeUpdate: Record<string, any> = {
          rating: avgRating,
          reviewCount: countRatings,
        };
        if (bonusPointsAwarded > 0) {
          revieweeUpdate.points = Number(revieweeData.points || 0) + bonusPointsAwarded;
        }
        tx.update(revieweeRef, revieweeUpdate);
      }

      if (creditAwarded && reviewerSnap.exists) {
        tx.update(reviewerRef, {
          swapCredits: Number(reviewerData.swapCredits || 0) + 1,
        });
      }

      tx.update(sessionRef, {
        rating,
        feedbackText: comment,
        feedbackChips,
        taughtProperlyRating: taughtProperly,
        reviewedBy: FieldValue.arrayUnion(authUser.uid),
      });

      return {
        reviewId: reviewDocId,
        revieweeId,
        reviewerName,
        reviewerPhoto,
        skillName,
        avgRating,
        reviewCount: countRatings,
        bonusPointsAwarded,
        creditAwarded,
      };
    });

    await db
      .collection("users")
      .doc(outcome.revieweeId)
      .collection("notifications")
      .add({
        type: "review",
        senderId: authUser.uid,
        senderName: outcome.reviewerName,
        senderPhoto: outcome.reviewerPhoto || "",
        referenceId: sessionId,
        message: `rated your ${outcome.skillName} live swap (${rating.toFixed(1)}★)`,
        read: false,
        createdAt: FieldValue.serverTimestamp(),
      })
      .catch(() => {});

    return res.status(200).json({
      ok: true,
      reviewId: outcome.reviewId,
      revieweeId: outcome.revieweeId,
      rating: outcome.avgRating,
      reviewCount: outcome.reviewCount,
      bonusPointsAwarded: outcome.bonusPointsAwarded,
      creditAwarded: outcome.creditAwarded,
    });
  } catch (err: any) {
    const mapped = mapRewardsError(err);
    if (mapped.status >= 500) {
      console.error("[/api/rewards/submit-review Error]:", err);
    }
    return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
  }
}
