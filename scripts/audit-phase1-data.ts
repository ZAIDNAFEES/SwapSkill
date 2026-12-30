import "dotenv/config";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import {
  DEFAULT_DATABASE_ID,
  DEFAULT_PROJECT_ID,
  getCandidateDatabaseIds,
  getServiceAccountCredentials,
} from "../server/securityUtils.js";

function initAdminApp() {
  const existing = getApps();
  if (existing.length > 0 && existing[0]) return existing[0];
  const sa = getServiceAccountCredentials();
  if (sa) {
    return initializeApp({
      credential: cert({
        projectId: sa.project_id || DEFAULT_PROJECT_ID,
        clientEmail: sa.client_email,
        privateKey: sa.private_key,
      }),
      projectId: sa.project_id || DEFAULT_PROJECT_ID,
    });
  }
  return initializeApp({ projectId: DEFAULT_PROJECT_ID });
}

function parseArgs(argv: string[]) {
  const apply = argv.includes("--apply");
  const dbArg = argv.find((a) => a.startsWith("--db="));
  const dbId = dbArg ? dbArg.slice("--db=".length).trim() : "";
  return { apply, dbId };
}

async function runAudit() {
  const { apply, dbId: overrideDbId } = parseArgs(process.argv.slice(2));
  const app = initAdminApp();
  const candidates = overrideDbId ? [overrideDbId] : getCandidateDatabaseIds();
  const dbId = candidates[0] || DEFAULT_DATABASE_ID || "(default)";
  const db = dbId && dbId !== "(default)" ? getFirestore(app, dbId) : getFirestore(app);

  console.log(`\n[Phase1 Audit] Database: ${dbId} | Mode: ${apply ? "APPLY (repair derived counters only)" : "DRY-RUN (read-only)"}\n`);

  const [usersSnap, sessionsSnap, reviewsSnap, ledgerSnap] = await Promise.all([
    db.collection("users").get(),
    db.collection("sessions").get(),
    db.collection("reviews").get(),
    db.collection("rewardLedger").get(),
  ]);

  const sessionsById = new Map<string, Record<string, any>>();
  for (const d of sessionsSnap.docs) {
    sessionsById.set(d.id, d.data() || {});
  }

  const sessionLedgerIds = new Set<string>();
  for (const d of ledgerSnap.docs) {
    if (d.id.startsWith("session_complete_")) {
      sessionLedgerIds.add(d.id.slice("session_complete_".length));
    }
  }

  // 1. Audit sessions: self-created or unverified completed sessions vs ledger
  const suspiciousCompletedSessions: Array<{ id: string; reason: string }> = [];
  for (const d of sessionsSnap.docs) {
    const s = d.data() || {};
    const status = String(s.status || "").trim().toLowerCase();
    const createdBy = String(s.createdBy || s.senderId || "").trim();
    const acceptedBy = String(s.acceptedBy || "").trim();
    const hasLedger = sessionLedgerIds.has(d.id);

    if (s.completionRewardsAwarded === true && (!hasLedger || !acceptedBy || (createdBy && createdBy === acceptedBy))) {
      suspiciousCompletedSessions.push({
        id: d.id,
        reason: !hasLedger
          ? "completionRewardsAwarded=true without rewardLedger entry"
          : "missing distinct acceptedBy",
      });
    } else if (status === "completed" && s.completionVerified !== true && s.completionRewardsAwarded === true) {
      suspiciousCompletedSessions.push({
        id: d.id,
        reason: "rewarded without completionVerified=true",
      });
    }
  }

  // 2. Audit reviews: verify each review links to a verified completed session + recompute per-reviewee verified rating/count
  const invalidReviewIds: string[] = [];
  const verifiedStatsByReviewee = new Map<string, { sum: number; count: number }>();

  for (const d of reviewsSnap.docs) {
    const r = d.data() || {};
    const revieweeId = String(r.revieweeId || "").trim();
    const reviewerId = String(r.reviewerId || "").trim();
    const sid = String(r.sessionId || "").trim();
    const rating = Number(r.rating || 0);
    const s = sid ? sessionsById.get(sid) : undefined;

    const isSessionVerified =
      Boolean(s) &&
      String(s?.status || "").trim().toLowerCase() === "completed" &&
      s?.completionVerified === true &&
      s?.completionRewardsAwarded === true;

    const isParticipantPair =
      Boolean(s) &&
      ((s?.teacherId === reviewerId && (s?.learnerId === revieweeId || s?.studentId === revieweeId)) ||
        ((s?.learnerId === reviewerId || s?.studentId === reviewerId) && s?.teacherId === revieweeId));

    const isVerifiedReview =
      r.verified === true &&
      isSessionVerified &&
      isParticipantPair &&
      Number.isFinite(rating) &&
      rating >= 1 &&
      rating <= 5;

    if (!isVerifiedReview) {
      invalidReviewIds.push(d.id);
      continue;
    }

    if (revieweeId) {
      const curr = verifiedStatsByReviewee.get(revieweeId) || { sum: 0, count: 0 };
      curr.sum += rating;
      curr.count += 1;
      verifiedStatsByReviewee.set(revieweeId, curr);
    }
  }

  // 3. Audit user follower counts and rating/reviewCount mismatches
  const followerMismatches: Array<{ uid: string; stored: number; actual: number }> = [];
  const ratingMismatches: Array<{
    uid: string;
    storedRating: number;
    expectedRating: number;
    storedCount: number;
    expectedCount: number;
  }> = [];

  for (const uDoc of usersSnap.docs) {
    const u = uDoc.data() || {};
    const uid = uDoc.id;

    const followersSnap = await uDoc.ref.collection("followers").get();
    const actualFollowers = followersSnap.size;
    const storedFollowers = Number(u.followersCount || 0);
    if (storedFollowers !== actualFollowers) {
      followerMismatches.push({ uid, stored: storedFollowers, actual: actualFollowers });
    }

    const vStats = verifiedStatsByReviewee.get(uid) || { sum: 0, count: 0 };
    const expectedRating = vStats.count > 0 ? Math.round((vStats.sum / vStats.count) * 10) / 10 : 0;
    const storedRating = Number(u.rating || 0);
    const storedCount = Number(u.reviewCount || 0);

    if (storedCount !== vStats.count || Math.abs(storedRating - expectedRating) > 0.05) {
      ratingMismatches.push({
        uid,
        storedRating,
        expectedRating,
        storedCount,
        expectedCount: vStats.count,
      });
    }

    if (apply && (storedFollowers !== actualFollowers || storedCount !== vStats.count || Math.abs(storedRating - expectedRating) > 0.05)) {
      await uDoc.ref.update({
        followersCount: actualFollowers,
        reviewCount: vStats.count,
        rating: expectedRating,
      });
    }
  }

  console.log("=== Phase 1 Audit Summary ===");
  console.log(`Users scanned:                ${usersSnap.size}`);
  console.log(`Sessions scanned:             ${sessionsSnap.size}`);
  console.log(`Suspicious rewarded sessions: ${suspiciousCompletedSessions.length}`);
  if (suspiciousCompletedSessions.length > 0) {
    console.log("  Sample session IDs:", suspiciousCompletedSessions.slice(0, 10));
  }
  console.log(`Reviews scanned:              ${reviewsSnap.size}`);
  console.log(`Unverified/invalid reviews:   ${invalidReviewIds.length}`);
  if (invalidReviewIds.length > 0) {
    console.log("  Sample review IDs:", invalidReviewIds.slice(0, 10));
  }
  console.log(`Follower count mismatches:    ${followerMismatches.length}`);
  if (followerMismatches.length > 0) {
    console.log("  Sample follower mismatches:", followerMismatches.slice(0, 10));
  }
  console.log(`Rating/reviewCount mismatches:${ratingMismatches.length}`);
  if (ratingMismatches.length > 0) {
    console.log("  Sample rating mismatches:", ratingMismatches.slice(0, 10));
  }

  if (!apply && (followerMismatches.length > 0 || ratingMismatches.length > 0)) {
    console.log("\nDry-run complete. Re-run with --apply to repair derived followersCount/rating/reviewCount fields only (no records will be deleted).");
  } else {
    console.log("\nDone.");
  }
}

runAudit().catch((err) => {
  console.error("[Phase1 Audit] Error:", err);
  process.exit(1);
});
