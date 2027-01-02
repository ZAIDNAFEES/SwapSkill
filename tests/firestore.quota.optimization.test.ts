import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("1. Quota circuit-breaker detects resource-exhausted and activates/clears backoff cleanly", async () => {
  const pl = await import("../src/utils/profileLoader");
  pl.clearFirestoreQuotaBackoff();
  assert.equal(pl.isFirestoreQuotaBackoffActive(), false);

  assert.equal(
    pl.isFirestoreQuotaError({ code: "resource-exhausted", message: "Quota exceeded" }),
    true
  );
  assert.equal(
    pl.isFirestoreQuotaError("Quota exceeded for quota metric 'Free daily read units per project'"),
    true
  );
  assert.equal(pl.isFirestoreQuotaError({ code: "permission-denied", message: "Denied" }), false);

  pl.markFirestoreQuotaExceeded(60_000);
  assert.equal(pl.isFirestoreQuotaBackoffActive(), true);
  pl.clearFirestoreQuotaBackoff();
  assert.equal(pl.isFirestoreQuotaBackoffActive(), false);
});

test("2. Profile loader caches substantive profiles with TTL and serves cache during quota backoff", async () => {
  const pl = await import("../src/utils/profileLoader");
  pl.clearProfileLoaderCache();
  pl.clearFirestoreQuotaBackoff();

  pl.seedProfileLoaderCache({
    uid: "u_cached_1",
    fullName: "Cached User",
    username: "cacheduser",
    skillsToTeach: ["Design"],
    skillsToLearn: ["Code"],
  } as any);

  // Even while quota backoff is active, seeded profile returns immediately with zero Firestore read
  pl.markFirestoreQuotaExceeded(60_000);
  const res = await pl.getUserDocWithLegacyFallback("u_cached_1");
  assert.ok(res);
  assert.equal(res.data.uid, "u_cached_1");
  assert.equal(res.data.fullName, "Cached User");

  // Missing UID returns null during backoff without throwing
  const miss = await pl.getUserDocWithLegacyFallback("u_missing_during_backoff");
  assert.equal(miss, null);

  pl.clearProfileLoaderCache();
  pl.clearFirestoreQuotaBackoff();
});

test("3. High-read regressions remain fixed across AppContext, FollowersFollowingView, MessagesView, ProfileView, and conversationUtils", () => {
  const appCtx = fs.readFileSync(path.resolve("src/context/AppContext.tsx"), "utf8");
  assert.match(appCtx, /const profileLastFetchedAtRef = useRef/);
  assert.match(appCtx, /const profileFetchInFlightRef = useRef/);
  assert.doesNotMatch(appCtx, /lastFeedFetchRef\.current = 0;\s*\n\s*console\.error\("Error loading feed:"/);
  assert.match(appCtx, /topRecent = sorted\.slice\(0,\s*3\)/);
  assert.match(appCtx, /limitToLast\(20\)/);
  assert.match(appCtx, /limit\(50\)/);
  assert.match(appCtx, /QUOTA_EXCEEDED_USER_MESSAGE/);
  assert.doesNotMatch(appCtx, /refreshFeed\(discoveryUsersRef\.current\.length > 0\)/);
  assert.doesNotMatch(appCtx, /fetchProfile\(user\.uid\)\.then\(/);
  assert.match(appCtx, /startAfter\(lastFeedDocRef\.current\)/);

  const followers = fs.readFileSync(path.resolve("src/components/FollowersFollowingView.tsx"), "utf8");
  assert.match(followers, /firestoreLimit\(100\)/);
  assert.doesNotMatch(followers, /onSnapshot\(\s*userDocRef/);
  assert.match(followers, /getUserDocWithLegacyFallback\(id\)/);

  const messages = fs.readFileSync(path.resolve("src/components/MessagesView.tsx"), "utf8");
  assert.match(messages, /lastNotesSyncAtRef/);
  assert.match(messages, /where\("activeNote\.expiresAt",\s*">",\s*notesCutoffMs\),\s*\n\s*limit\(25\)/);

  const profileView = fs.readFileSync(path.resolve("src/components/ProfileView.tsx"), "utf8");
  assert.match(profileView, /where\("revieweeId",\s*"==",\s*targetRevieweeUid\),\s*limit\(40\)/);

  const convUtils = fs.readFileSync(path.resolve("src/utils/conversationUtils.ts"), "utf8");
  assert.match(convUtils, /where\("participantIds",\s*"array-contains",\s*cleanCurrent\),\s*limit\(50\)/);

  const homeView = fs.readFileSync(path.resolve("src/components/HomeView.tsx"), "utf8");
  assert.match(homeView, /Daily read limit reached/);
});
