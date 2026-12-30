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
import {
  SESSION_REWARD_CONFIG,
  advanceOverlapState,
  canonicalPairId,
  getUtcDateKey,
} from "./sessionHandlers.js";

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

function isSessionVerifiedCompletedData(sData: Record<string, any> | undefined): boolean {
  if (!sData) return false;
  const st = String(sData.status || "").trim().toLowerCase();
  return (
    st === "completed" &&
    sData.completionVerified === true &&
    sData.completionRewardsAwarded === true
  );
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

    const db = getRewardsFirestore(req, injectedDb);
    if (!db) {
      return res.status(503).json({
        error: "Database service unavailable.",
        code: "ADMIN_DB_UNAVAILABLE",
      });
    }

    const nowMs = Date.now();
    const utcDate = getUtcDateKey(nowMs);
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
      const createdBy = String(sData.createdBy || sData.senderId || "").trim();
      const acceptedBy = String(sData.acceptedBy || "").trim();

      if (!isValidFirestoreDocId(teacherId) || !isValidFirestoreDocId(learnerId) || teacherId === learnerId) {
        throw new RewardHttpError(400, "Invalid session participant pair.", "INVALID_PARTICIPANTS");
      }

      const isParticipant = authUser.uid === teacherId || authUser.uid === learnerId;
      if (!isParticipant) {
        throw new RewardHttpError(403, "Forbidden: Caller is not a participant in this session.", "FORBIDDEN");
      }

      const normalizedStatus = String(sData.status || "").trim().toLowerCase();
      if (["cancelled", "rejected", "declined", "deleted"].includes(normalizedStatus)) {
        throw new RewardHttpError(400, "Cannot complete a cancelled or declined session.", "INVALID_STATE");
      }

      const pairId = canonicalPairId(teacherId, learnerId);
      const pairDailyRef = db.collection("rewardLedger").doc(`pair_daily_${pairId}_${utcDate}`);
      const teacherRef = db.collection("users").doc(teacherId);
      const learnerRef = db.collection("users").doc(learnerId);
      const deletedTeacherRef = db.collection("deletedUsers").doc(teacherId);
      const deletedLearnerRef = db.collection("deletedUsers").doc(learnerId);

      const [
        pairDailySnap,
        teacherSnap,
        learnerSnap,
        deletedTeacherSnap,
        deletedLearnerSnap,
      ] = await Promise.all([
        tx.get(pairDailyRef),
        tx.get(teacherRef),
        tx.get(learnerRef),
        tx.get(deletedTeacherRef),
        tx.get(deletedLearnerRef),
      ]);

      const overlapRes = advanceOverlapState({
        currentState: sData.serverPresence,
        fallbackOverlapSeconds: Number(sData.verifiedOverlapSeconds || 0),
        participantA: teacherId,
        participantB: learnerId,
        actingUid: authUser.uid,
        event: "finalize",
        nowMs,
      });

      if (ledgerSnap.exists || sData.completionRewardsAwarded === true) {
        if (normalizedStatus !== "completed" || sData.isLive === true) {
          tx.update(sessionRef, {
            status: "Completed",
            sessionEnded: true,
            isEnded: true,
            meetingEnded: true,
            isLive: false,
            liveParticipants: [],
            currentCallId: null,
            currentCallCallerId: null,
            verifiedOverlapSeconds: overlapRes.verifiedOverlapSeconds,
            serverPresence: overlapRes.serverPresence,
            completedAt: sData.completedAt || FieldValue.serverTimestamp(),
            actualEndTime: sData.actualEndTime || FieldValue.serverTimestamp(),
          });
        }
        return {
          alreadyAwarded: true,
          rewarded: true,
          completionVerified: Boolean(sData.completionVerified),
          verifiedOverlapSeconds: overlapRes.verifiedOverlapSeconds,
          reason: "ALREADY_AWARDED",
          teacherId,
          learnerId,
          teacherName: String(sData.teacherName || "Swap Partner"),
          skillName: String(sData.skillName || sData.skill || "Skill Exchange"),
        };
      }

      if (deletedTeacherSnap.exists || deletedLearnerSnap.exists) {
        throw new RewardHttpError(403, "Cannot award rewards for a deleted user account.", "ACCOUNT_DELETED");
      }

      const distinctAccepted =
        Boolean(createdBy) &&
        Boolean(acceptedBy) &&
        (createdBy === teacherId || createdBy === learnerId) &&
        (acceptedBy === teacherId || acceptedBy === learnerId) &&
        createdBy !== acceptedBy;

      const overlapOk =
        overlapRes.bothJoined &&
        overlapRes.verifiedOverlapSeconds >= SESSION_REWARD_CONFIG.MIN_OVERLAP_SECONDS;

      if (!distinctAccepted || !overlapOk || pairDailySnap.exists) {
        const denyReason = !distinctAccepted
          ? "SELF_CREATED_OR_UNACCEPTED"
          : !overlapOk
          ? "INSUFFICIENT_OVERLAP"
          : "DAILY_PAIR_LIMIT_REACHED";

        tx.update(sessionRef, {
          status: "Completed",
          sessionEnded: true,
          isEnded: true,
          meetingEnded: true,
          isLive: false,
          liveParticipants: [],
          currentCallId: null,
          currentCallCallerId: null,
          completionVerified: false,
          completionRewardsAwarded: false,
          verifiedOverlapSeconds: overlapRes.verifiedOverlapSeconds,
          serverPresence: overlapRes.serverPresence,
          actualEndTime: sData.actualEndTime || FieldValue.serverTimestamp(),
          completedAt: sData.completedAt || FieldValue.serverTimestamp(),
        });

        return {
          alreadyAwarded: false,
          rewarded: false,
          completionVerified: false,
          verifiedOverlapSeconds: overlapRes.verifiedOverlapSeconds,
          reason: denyReason,
          teacherId,
          learnerId,
          teacherName: String(sData.teacherName || "Swap Partner"),
          skillName: String(sData.skillName || sData.skill || "Skill Exchange"),
        };
      }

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
        pairId,
        utcDate,
        teacherId,
        learnerId,
        createdBy,
        acceptedBy,
        verifiedOverlapSeconds: overlapRes.verifiedOverlapSeconds,
        teacherPointsDelta: 50,
        learnerPointsDelta: 20,
        awardedBy: authUser.uid,
        awardedAt: FieldValue.serverTimestamp(),
      });

      tx.set(pairDailyRef, {
        type: "pair_daily_reward_cap",
        pairId,
        utcDate,
        sessionId,
        teacherId,
        learnerId,
        awardedAt: FieldValue.serverTimestamp(),
      });

      tx.update(sessionRef, {
        status: "Completed",
        sessionEnded: true,
        isEnded: true,
        meetingEnded: true,
        isLive: false,
        liveParticipants: [],
        currentCallId: null,
        currentCallCallerId: null,
        completionVerified: true,
        completionVerifiedAt: FieldValue.serverTimestamp(),
        completionRewardsAwarded: true,
        verifiedOverlapSeconds: overlapRes.verifiedOverlapSeconds,
        serverPresence: overlapRes.serverPresence,
        actualEndTime: sData.actualEndTime || FieldValue.serverTimestamp(),
        completedAt: sData.completedAt || FieldValue.serverTimestamp(),
      });

      return {
        alreadyAwarded: false,
        rewarded: true,
        completionVerified: true,
        verifiedOverlapSeconds: overlapRes.verifiedOverlapSeconds,
        reason: "VERIFIED",
        teacherId,
        learnerId,
        teacherName: String(sData.teacherName || "Swap Partner"),
        skillName: String(sData.skillName || sData.skill || "Skill Exchange"),
      };
    });

    if (!outcome.alreadyAwarded && outcome.rewarded) {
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
      rewarded: outcome.rewarded,
      completionVerified: outcome.completionVerified,
      verifiedOverlapSeconds: outcome.verifiedOverlapSeconds,
      minOverlapRequiredSeconds: SESSION_REWARD_CONFIG.MIN_OVERLAP_SECONDS,
      reason: outcome.reason,
      teacherPointsAdded: !outcome.alreadyAwarded && outcome.rewarded ? 50 : 0,
      learnerPointsAdded: !outcome.alreadyAwarded && outcome.rewarded ? 20 : 0,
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
    const completeLedgerRef = db.collection("rewardLedger").doc(`session_complete_${sessionId}`);
    const ledgerRef = db.collection("rewardLedger").doc(`review_${sessionId}_${authUser.uid}`);
    const reviewDocId = `review_${sessionId}_${authUser.uid}`;
    const reviewRef = db.collection("reviews").doc(reviewDocId);

    const outcome = await db.runTransaction(async (tx) => {
      const [
        sessionSnap,
        completeLedgerSnap,
        ledgerSnap,
        deterministicReviewSnap,
        existingReviewsSnap,
      ] = await Promise.all([
        tx.get(sessionRef),
        tx.get(completeLedgerRef),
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

      if (!isValidFirestoreDocId(teacherId) || !isValidFirestoreDocId(learnerId) || teacherId === learnerId) {
        throw new RewardHttpError(400, "Valid partner reviewee could not be resolved for this session.", "INVALID_PARTICIPANTS");
      }

      const isParticipant = teacherId === authUser.uid || learnerId === authUser.uid;
      if (!isParticipant) {
        throw new RewardHttpError(403, "Forbidden: Caller is not a participant in this session.", "FORBIDDEN");
      }

      if (!isSessionVerifiedCompletedData(sData) || !completeLedgerSnap.exists) {
        throw new RewardHttpError(
          403,
          "Only verified live sessions meeting the minimum concurrent duration can be reviewed.",
          "UNVERIFIED_SESSION"
        );
      }

      const revieweeId = teacherId === authUser.uid ? learnerId : teacherId;
      if (!isValidFirestoreDocId(revieweeId) || revieweeId === authUser.uid) {
        throw new RewardHttpError(400, "Valid partner reviewee could not be resolved for this session.", "INVALID_PARTICIPANTS");
      }

      if (ledgerSnap.exists || deterministicReviewSnap.exists || !existingReviewsSnap.empty) {
        throw new RewardHttpError(409, "You have already submitted a review for this session.", "ALREADY_REVIEWED");
      }

      const reviewerRef = db.collection("users").doc(authUser.uid);
      const revieweeRef = db.collection("users").doc(revieweeId);
      const deletedRevieweeRef = db.collection("deletedUsers").doc(revieweeId);
      const revieweeReviewsQuery = db.collection("reviews").where("revieweeId", "==", revieweeId);

      const [reviewerSnap, revieweeSnap, deletedRevieweeSnap, allRevieweeReviewsSnap] = await Promise.all([
        tx.get(reviewerRef),
        tx.get(revieweeRef),
        tx.get(deletedRevieweeRef),
        tx.get(revieweeReviewsQuery),
      ]);

      if (deletedRevieweeSnap.exists) {
        throw new RewardHttpError(403, "Cannot review a deleted account.", "ACCOUNT_DELETED");
      }

      // Verify every historical review against its authoritative session + rewardLedger doc
      const uniqueHistoricalSessionIds = Array.from(
        new Set(
          allRevieweeReviewsSnap.docs
            .map((d) => String(d.data()?.sessionId || "").trim())
            .filter((sid) => sid && sid !== sessionId && isValidFirestoreDocId(sid))
        )
      );

      const histSessionsMap = new Map<string, Record<string, any>>();
      const histLedgersExists = new Set<string>();
      if (uniqueHistoricalSessionIds.length > 0) {
        const histReads = await Promise.all(
          uniqueHistoricalSessionIds.map(async (sid) => {
            const [sSnap, lSnap] = await Promise.all([
              tx.get(db.collection("sessions").doc(sid)),
              tx.get(db.collection("rewardLedger").doc(`session_complete_${sid}`)),
            ]);
            return { sid, sSnap, lSnap };
          })
        );
        for (const item of histReads) {
          if (item.sSnap.exists) {
            histSessionsMap.set(item.sid, item.sSnap.data() || {});
          }
          if (item.lSnap.exists) {
            histLedgersExists.add(item.sid);
          }
        }
      }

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
      const seenHistoricalKeys = new Set<string>();
      allRevieweeReviewsSnap.forEach((docSnap) => {
        const rData = docSnap.data() || {};
        const sid = String(rData.sessionId || "").trim();
        const reviewerUid = String(rData.reviewerId || "").trim();
        const val = Number(rData.rating || 0);
        if (!sid || !reviewerUid || !Number.isFinite(val) || val < 1 || val > 5) return;
        const dedupeKey = `${sid}_${reviewerUid}`;
        if (seenHistoricalKeys.has(dedupeKey)) return;
        const hSession = sid === sessionId ? sData : histSessionsMap.get(sid);
        const hLedgerOk = sid === sessionId ? completeLedgerSnap.exists : histLedgersExists.has(sid);
        if (!hSession || !hLedgerOk || !isSessionVerifiedCompletedData(hSession)) {
          return;
        }
        const hTeacher = String(hSession.teacherId || "").trim();
        const hLearner = String(hSession.learnerId || hSession.studentId || "").trim();
        if (reviewerUid !== hTeacher && reviewerUid !== hLearner) {
          return;
        }
        seenHistoricalKeys.add(dedupeKey);
        sumRatings += val;
        countRatings += 1;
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
        verified: true,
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
