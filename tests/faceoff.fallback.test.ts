import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregatePeriodRankingsFromBattles,
  buildGlobalLeaderboard,
  buildSkillLeaderboardSnapshot,
  calculateFaceOffResult,
  canViewFaceOffVoteBreakdown,
  compareFaceOffRankProfiles,
  extractUserTopSkillRanks,
  groupMyFaceOffBattles,
  isFaceOffBattleDeadlineExpired,
  reconcileProfileWithXpLedger,
  shouldFallbackFromFaceOffHttpStatus,
  toFaceOffSkillSlug,
} from "../server/faceOffLogic.ts";
import { isFirestoreNotFoundError, mapAdminDbError, resolveAction } from "../server/faceOffHandler.ts";

test("shouldFallbackFromFaceOffHttpStatus falls back for 404, 405, 500-505+, and ADMIN_DB_UNAVAILABLE", () => {
  for (const status of [404, 405, 500, 502, 503, 504, 505, 520]) {
    assert.equal(
      shouldFallbackFromFaceOffHttpStatus(status),
      true,
      `Expected status ${status} to trigger Firestore fallback`
    );
  }

  assert.equal(shouldFallbackFromFaceOffHttpStatus(400, "ADMIN_DB_UNAVAILABLE"), true);

  for (const status of [200, 201, 400, 401, 403, 409, 429]) {
    assert.equal(
      shouldFallbackFromFaceOffHttpStatus(status),
      false,
      `Expected status ${status} NOT to trigger Firestore fallback`
    );
  }
});

test("groupMyFaceOffBattles separates deadline-expired pending_invite & open battles from active battles", () => {
  const now = 1_800_000_000_000;
  const battles = [
    {
      id: "expired-invite-to-me",
      status: "pending_invite",
      opponentId: "user-1",
      submissionDeadlineMs: now - 60_000,
    },
    {
      id: "expired-open-spot",
      status: "open",
      opponentId: null,
      submissionDeadlineMs: now - 5_000,
    },
    {
      id: "live-invite-to-me",
      status: "pending_invite",
      opponentId: "user-1",
      submissionDeadlineMs: now + 3_600_000,
    },
    {
      id: "live-submitting",
      status: "submitting",
      opponentId: "user-2",
      submissionDeadlineMs: now + 3_600_000,
    },
    {
      id: "live-voting",
      status: "voting",
      opponentId: "user-2",
      submissionDeadlineMs: now - 10_000,
    },
    {
      id: "finished",
      status: "completed",
      opponentId: "user-2",
      submissionDeadlineMs: now - 86_400_000,
    },
  ];

  const grouped = groupMyFaceOffBattles(battles, "user-1", now);

  assert.deepEqual(
    grouped.pendingInvites.map((b) => b.id),
    ["live-invite-to-me"]
  );
  assert.deepEqual(
    grouped.active.map((b) => b.id),
    ["live-submitting", "live-voting"]
  );
  assert.deepEqual(
    grouped.completed.map((b) => b.id),
    ["finished"]
  );
  assert.deepEqual(
    grouped.archived.map((b) => b.id),
    ["expired-invite-to-me", "expired-open-spot"]
  );

  assert.equal(isFaceOffBattleDeadlineExpired(battles[0], now), true);
  assert.equal(isFaceOffBattleDeadlineExpired(battles[4], now), false);
});

test("resolveAction reads Express params.route, Vercel query.route, or request path", () => {
  assert.equal(resolveAction({ params: { route: "create" } }), "create");
  assert.equal(resolveAction({ query: { route: ["respond"] } }), "respond");
  assert.equal(resolveAction({ path: "/api/face-off/submit/" }), "submit");
  assert.equal(resolveAction({ url: "/api/face-off/vote?foo=1" }), "vote");
});

test("mapAdminDbError returns 503 ADMIN_DB_UNAVAILABLE for credential/metadata/5 NOT_FOUND failures", () => {
  const metadataErr = mapAdminDbError(new Error("Unable to detect a Project Id in the current environment."));
  assert.equal(metadataErr.status, 503);
  assert.equal(metadataErr.code, "ADMIN_DB_UNAVAILABLE");

  const tokenErr = mapAdminDbError(new Error("Could not refresh access token: ENOTFOUND metadata.google.internal"));
  assert.equal(tokenErr.status, 503);
  assert.equal(tokenErr.code, "ADMIN_DB_UNAVAILABLE");

  const dbNotFoundErr = mapAdminDbError(Object.assign(new Error("5 NOT_FOUND:"), { code: 5 }));
  assert.equal(isFirestoreNotFoundError(Object.assign(new Error("5 NOT_FOUND:"), { code: 5 })), true);
  assert.equal(dbNotFoundErr.status, 503);
  assert.equal(dbNotFoundErr.code, "ADMIN_DB_UNAVAILABLE");

  const http404 = { statusCode: 404, code: "NOT_FOUND", message: "Battle not found." };
  assert.equal(isFirestoreNotFoundError(http404), false);
  assert.equal(mapAdminDbError(http404).status, 404);

  const validationErr = mapAdminDbError({ statusCode: 400, code: "BAD_REQUEST", message: "Invalid input" });
  assert.equal(validationErr.status, 400);
});

test("Face-Off client submit avoids reading opponent submission before both submit and rules preserve blind upload privacy", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");

  const faceOffService = fs.readFileSync(
    path.join(process.cwd(), "src", "services", "faceOffService.ts"),
    "utf8"
  );
  const firestoreRules = fs.readFileSync(
    path.join(process.cwd(), "firestore.rules"),
    "utf8"
  );

  // Step 1 must commit caller submission before Step 2 reads opponent submission
  const step1Section =
    faceOffService.match(/Step 1: Commit the caller's own blind submission[\s\S]*?Step 2: Once BOTH competitors/)?.[0] ||
    "";
  assert.equal(step1Section.length > 0, true);
  assert.equal(step1Section.includes("otherSubRef"), false);
  assert.equal(step1Section.includes("otherAlreadySubmitted"), true);

  // Firestore rules must keep submissions private until both competitors are in submittedUserIds or battle isPublic
  const submissionsBlock =
    firestoreRules.match(/match \/submissions\/\{userId\}[\s\S]*?\n\s*\}/)?.[0] || "";
  assert.equal(submissionsBlock.length > 0, true);
  assert.equal(submissionsBlock.includes("submittedUserIds.size() == 2"), true);
  assert.equal(submissionsBlock.includes("submittedUserIds.hasAll(["), true);

  // Launching voting requires both submissions to exist
  const faceOffBlock =
    firestoreRules.match(/match \/faceOffBattles\/\{battleId\}[\s\S]*?match \/submissions\/\{userId\}/)?.[0] ||
    "";
  assert.equal(
    faceOffBlock.includes(
      "existsAfter(/databases/$(database)/documents/faceOffBattles/$(battleId)/submissions/$(resource.data.opponentId))"
    ),
    true
  );
});

test("calculateFaceOffResult awards deterministic winner, loser, draw, and daily bonus XP", () => {
  const day1Ms = Date.UTC(2026, 5, 10, 14, 0, 0);
  const firstBattle = calculateFaceOffResult({
    creatorId: "alice",
    opponentId: "bob",
    judgingMode: "community_only",
    votesCountA: 12,
    votesCountB: 5,
    judgeScores: [],
    calculatedAtMs: day1Ms,
    creatorLastRewardDateKey: undefined,
    opponentLastRewardDateKey: "2026-06-10",
  });

  assert.equal(firstBattle.winnerId, "alice");
  assert.equal(firstBattle.creatorXpDelta, 45); // +10 base +30 win +5 daily
  assert.equal(firstBattle.opponentXpDelta, 10); // +10 base +0 daily (already rewarded today)
});

test("calculateFaceOffResult respects same-day UTC bonus cap and handles draws cleanly", () => {
  const dayMs = Date.UTC(2026, 5, 10, 14, 0, 0);
  const sameDayRes = calculateFaceOffResult({
    creatorId: "alice",
    opponentId: "bob",
    judgingMode: "community_only",
    votesCountA: 10,
    votesCountB: 4,
    judgeScores: [],
    calculatedAtMs: dayMs,
    creatorLastRewardDateKey: "2026-06-10",
    opponentLastRewardDateKey: "2026-06-09",
  });

  assert.equal(sameDayRes.winnerId, "alice");
  assert.equal(sameDayRes.creatorXpDelta, 40); // no duplicate daily bonus
  assert.equal(sameDayRes.opponentXpDelta, 15); // +10 base +5 first battle today

  const drawRes = calculateFaceOffResult({
    creatorId: "alice",
    opponentId: "bob",
    judgingMode: "community_only",
    votesCountA: 7,
    votesCountB: 7,
    judgeScores: [],
    calculatedAtMs: dayMs,
    creatorLastRewardDateKey: "2026-06-09",
    opponentLastRewardDateKey: "2026-06-10",
  });

  assert.equal(drawRes.winnerId, "draw");
  assert.equal(drawRes.creatorXpDelta, 30); // +10 +15 +5
  assert.equal(drawRes.opponentXpDelta, 25); // +10 +15 +0
});

test("buildGlobalLeaderboard ranks higher XP first, applies deterministic tie-breakers, deduplicates, and filters ineligible users", () => {
  const ranked = buildGlobalLeaderboard(
    [
      {
        uid: "u-later-tie",
        fullName: "Later Tie",
        wins: 2,
        losses: 1,
        draws: 0,
        totalBattles: 3,
        xp: 120,
        xpAchievedAtMs: 2_000,
        updatedAtMs: 2_000,
      },
      {
        uid: "u-top",
        fullName: "Top User",
        wins: 4,
        losses: 0,
        draws: 0,
        totalBattles: 4,
        xp: 250,
        xpAchievedAtMs: 3_000,
        previousRank: 3,
        updatedAtMs: 3_000,
      },
      {
        uid: "u-earlier-tie",
        fullName: "Earlier Tie",
        wins: 2,
        losses: 1,
        draws: 0,
        totalBattles: 3,
        xp: 120,
        xpAchievedAtMs: 1_000,
        updatedAtMs: 1_000,
      },
      {
        uid: "u-more-wins-tie",
        fullName: "More Wins Tie",
        wins: 3,
        losses: 0,
        draws: 0,
        totalBattles: 3,
        xp: 120,
        xpAchievedAtMs: 5_000,
        updatedAtMs: 5_000,
      },
      {
        uid: "u-suspended",
        fullName: "Suspended User",
        wins: 10,
        losses: 0,
        draws: 0,
        totalBattles: 10,
        xp: 999,
        suspended: true,
        updatedAtMs: 500,
      },
      {
        uid: "u-zero",
        fullName: "Zero XP",
        wins: 0,
        losses: 0,
        draws: 0,
        totalBattles: 0,
        xp: 0,
        updatedAtMs: 900,
      },
      // Duplicate UID record with lower stats should be deduped cleanly
      {
        uid: "u-top",
        fullName: "Top User Old",
        wins: 1,
        losses: 0,
        draws: 0,
        totalBattles: 1,
        xp: 45,
        updatedAtMs: 100,
      },
    ],
    { excludedUids: new Set(["u-excluded"]) }
  );

  assert.deepEqual(
    ranked.map((r) => ({ uid: r.uid, rank: r.rank, xp: r.xp })),
    [
      { uid: "u-top", rank: 1, xp: 250 },
      { uid: "u-more-wins-tie", rank: 2, xp: 120 },
      { uid: "u-earlier-tie", rank: 3, xp: 120 },
      { uid: "u-later-tie", rank: 4, xp: 120 },
    ]
  );

  assert.equal(ranked[0].rankDelta, 2); // previousRank 3 -> rank 1 = +2
  assert.equal(ranked[1].rankDelta, null); // no fabricated delta when previousRank missing
  assert.equal(ranked[0].winRatePct, 100);
  assert.equal(
    compareFaceOffRankProfiles(ranked[2], ranked[3]) < 0,
    true,
    "Earlier xpAchievedAtMs must rank higher on equal XP & wins"
  );
});

test("reconcileProfileWithXpLedger deduplicates battle IDs and verifies total XP consistency", () => {
  const result = reconcileProfileWithXpLedger(
    { xp: 85, totalBattles: 2 },
    [
      { battleId: "b1", uid: "u1", xpDelta: 45, outcome: "win", dateKey: "2026-06-09", awardedAtMs: 1000 },
      { battleId: "b2", uid: "u1", xpDelta: 40, outcome: "win", dateKey: "2026-06-10", awardedAtMs: 2000 },
      // Duplicate battleId entry must not inflate sum
      { battleId: "b2", uid: "u1", xpDelta: 40, outcome: "win", dateKey: "2026-06-10", awardedAtMs: 2000 },
    ]
  );

  assert.equal(result.ledgerXpSum, 85);
  assert.equal(result.ledgerBattleCount, 2);
  assert.equal(result.matchesProfile, true);
});

test("aggregatePeriodRankingsFromBattles aggregates weekly/monthly earned XP from verified completed battles only", () => {
  const now = 2_000_000_000_000;
  const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;

  const entries = aggregatePeriodRankingsFromBattles(
    [
      {
        id: "recent-1",
        status: "completed",
        winnerId: "u2",
        creatorId: "u1",
        creatorName: "User One",
        creatorUsername: "one",
        creatorPhoto: "",
        opponentId: "u2",
        opponentName: "User Two",
        opponentUsername: "two",
        opponentPhoto: "",
        xpAwardedAtMs: now - 86_400_000,
        updatedAtMs: now - 86_400_000,
        finalScores: {
          votesA: 2,
          votesB: 8,
          totalVotes: 10,
          communityPctA: 20,
          communityPctB: 80,
          judgeAvgA: null,
          judgeAvgB: null,
          judgeCount: 0,
          finalScoreA: 20,
          finalScoreB: 80,
          judgingMode: "community_only",
          calculatedAtMs: now - 86_400_000,
          xpAwarded: { creator: 15, opponent: 45 },
        },
      },
      {
        id: "old-excluded",
        status: "completed",
        winnerId: "u1",
        creatorId: "u1",
        creatorName: "User One",
        creatorUsername: "one",
        creatorPhoto: "",
        opponentId: "u2",
        opponentName: "User Two",
        opponentUsername: "two",
        opponentPhoto: "",
        xpAwardedAtMs: sevenDaysAgo - 1_000,
        updatedAtMs: sevenDaysAgo - 1_000,
        finalScores: {
          votesA: 10,
          votesB: 1,
          totalVotes: 11,
          communityPctA: 91,
          communityPctB: 9,
          judgeAvgA: null,
          judgeAvgB: null,
          judgeCount: 0,
          finalScoreA: 91,
          finalScoreB: 9,
          judgingMode: "community_only",
          calculatedAtMs: sevenDaysAgo - 1_000,
          xpAwarded: { creator: 45, opponent: 15 },
        },
      },
    ],
    sevenDaysAgo
  );

  assert.deepEqual(
    entries.map((e) => ({ uid: e.uid, xp: e.xp, rank: e.rank, wins: e.wins })),
    [
      { uid: "u2", xp: 45, rank: 1, wins: 1 },
      { uid: "u1", xp: 15, rank: 2, wins: 0 },
    ]
  );
});

test("canViewFaceOffVoteBreakdown keeps blind votes sealed during active voting until eligible", () => {
  assert.equal(
    canViewFaceOffVoteBreakdown({ isCompetitor: true, hasVoted: false, votingEnded: false, status: "voting" }),
    false
  );
  assert.equal(
    canViewFaceOffVoteBreakdown({ isCompetitor: false, hasVoted: false, votingEnded: false, status: "voting" }),
    false
  );
  assert.equal(
    canViewFaceOffVoteBreakdown({ isCompetitor: false, hasVoted: true, votingEnded: false, status: "voting" }),
    true
  );
  assert.equal(
    canViewFaceOffVoteBreakdown({ isCompetitor: true, hasVoted: false, votingEnded: true, status: "voting" }),
    true
  );
  assert.equal(
    canViewFaceOffVoteBreakdown({ isCompetitor: true, hasVoted: false, votingEnded: false, status: "completed" }),
    true
  );
});

function makeCompletedSkillBattle(params: {
  id: string;
  skillName: string;
  creatorId: string;
  opponentId: string;
  winnerId: string;
  creatorXp: number;
  opponentXp: number;
  awardedAtMs: number;
}) {
  return {
    id: params.id,
    status: "completed" as const,
    skillName: params.skillName,
    skillNameLower: params.skillName.trim().toLowerCase(),
    winnerId: params.winnerId,
    creatorId: params.creatorId,
    creatorName: `User ${params.creatorId}`,
    creatorUsername: params.creatorId,
    creatorPhoto: "",
    opponentId: params.opponentId,
    opponentName: `User ${params.opponentId}`,
    opponentUsername: params.opponentId,
    opponentPhoto: "",
    xpAwardedAtMs: params.awardedAtMs,
    updatedAtMs: params.awardedAtMs,
    finalScores: {
      votesA: 6,
      votesB: 4,
      totalVotes: 10,
      communityPctA: 60,
      communityPctB: 40,
      judgeAvgA: null,
      judgeAvgB: null,
      judgeCount: 0,
      finalScoreA: 60,
      finalScoreB: 40,
      judgingMode: "community_only" as const,
      calculatedAtMs: params.awardedAtMs,
      xpAwarded: {
        creator: params.creatorXp,
        opponent: params.opponentXp,
      },
    },
  };
}

test("toFaceOffSkillSlug generates deterministic Firestore-safe IDs without collisions for symbol skills", () => {
  const cppSlug = toFaceOffSkillSlug("C++");
  const cSharpSlug = toFaceOffSkillSlug("C#");
  const uiUxSlug = toFaceOffSkillSlug("UI/UX Design");

  assert.notEqual(cppSlug, cSharpSlug);
  assert.match(cppSlug, /^[a-zA-Z0-9_-]+$/);
  assert.match(cSharpSlug, /^[a-zA-Z0-9_-]+$/);
  assert.match(uiUxSlug, /^[a-zA-Z0-9_-]+$/);
  assert.equal(toFaceOffSkillSlug("  python "), toFaceOffSkillSlug("Python"));
});

test("buildSkillLeaderboardSnapshot & extractUserTopSkillRanks enforce strict Top 100 cutoff, dynamic rank shifts, and multi-skill ordering", () => {
  const baseMs = 1_800_000_000_000;
  const javaBattles = [];
  // Create 105 distinct Java competitors: j-1 gets highest XP, j-105 gets lowest XP
  for (let i = 1; i <= 105; i++) {
    const uid = `j-${i}`;
    javaBattles.push(
      makeCompletedSkillBattle({
        id: `java-b-${i}`,
        skillName: "Java",
        creatorId: uid,
        opponentId: "sparring-bot",
        winnerId: uid,
        creatorXp: 2000 - i * 10, // strictly decreasing XP
        opponentXp: 5, // sparring-bot accumulates 5 * 105 = 525 XP, wait -> give opponent 1 XP and exclude it or keep small
        awardedAtMs: baseMs + i * 1000,
      })
    );
  }
  // Use excludedUids for sparring-bot so j-1..j-105 map cleanly to ranks #1..#105
  const excludedUids = new Set(["sparring-bot"]);

  const javaSnapshot = buildSkillLeaderboardSnapshot({
    skillName: "Java",
    battles: javaBattles,
    excludedUids,
    nowMs: baseMs + 500_000,
  });

  assert.ok(javaSnapshot);
  assert.equal(javaSnapshot.entries.length, 100);
  assert.equal(javaSnapshot.top100Uids.length, 100);
  assert.equal(javaSnapshot.totalRankedCount, 105);

  // User ranked #12 in Java and #45 in Python
  const pythonBattles = [];
  for (let i = 1; i <= 50; i++) {
    const uid = i === 45 ? "j-12" : `py-${i}`;
    pythonBattles.push(
      makeCompletedSkillBattle({
        id: `py-b-${i}`,
        skillName: "Python",
        creatorId: uid,
        opponentId: "sparring-bot",
        winnerId: uid,
        creatorXp: 1500 - i * 10,
        opponentXp: 5,
        awardedAtMs: baseMs + i * 1000,
      })
    );
  }
  const pythonSnapshot = buildSkillLeaderboardSnapshot({
    skillName: "Python",
    battles: pythonBattles,
    excludedUids,
    nowMs: baseMs + 500_000,
  });
  assert.ok(pythonSnapshot);

  // Primary badge should be #12 Java (highest rank first), with #45 Python second
  const j12Ranks = extractUserTopSkillRanks("j-12", [pythonSnapshot, javaSnapshot]);
  assert.deepEqual(
    j12Ranks.map((r) => ({ skill: r.skillName, rank: r.rank })),
    [
      { skill: "Java", rank: 12 },
      { skill: "Python", rank: 45 },
    ]
  );

  // Rank #100 qualifies; ranks #101..#105 must NOT receive a Top 100 badge
  const j100Ranks = extractUserTopSkillRanks("j-100", [javaSnapshot, pythonSnapshot]);
  assert.equal(j100Ranks.length, 1);
  assert.equal(j100Ranks[0].rank, 100);

  for (const outsideUid of ["j-101", "j-105", "never-played-user"]) {
    assert.deepEqual(extractUserTopSkillRanks(outsideUid, [javaSnapshot, pythonSnapshot]), []);
  }

  // Dynamic rank shift: j-18 wins new Java battles to overtake j-12..j-17 -> j-12 drops dynamically to #13
  const updatedJavaBattles = [
    ...javaBattles,
    makeCompletedSkillBattle({
      id: "java-overtake",
      skillName: "Java",
      creatorId: "j-18",
      opponentId: "sparring-bot",
      winnerId: "j-18",
      creatorXp: 300, // pushes j-18 past j-12
      opponentXp: 5,
      awardedAtMs: baseMs + 900_000,
    }),
  ];
  const updatedJavaSnapshot = buildSkillLeaderboardSnapshot({
    skillName: "Java",
    battles: updatedJavaBattles,
    excludedUids,
    nowMs: baseMs + 950_000,
  });
  assert.ok(updatedJavaSnapshot);

  const j12Updated = extractUserTopSkillRanks("j-12", [updatedJavaSnapshot, pythonSnapshot]);
  assert.equal(j12Updated[0].skillName, "Java");
  assert.equal(j12Updated[0].rank, 13);
  // Consistency check: leaderboard entry and profile rank share exact same rank & XP
  const leaderboardEntry = updatedJavaSnapshot.entries.find((e) => e.uid === "j-12");
  assert.ok(leaderboardEntry);
  assert.equal(j12Updated[0].rank, leaderboardEntry.rank);
  assert.equal(j12Updated[0].xp, leaderboardEntry.xp);
});



