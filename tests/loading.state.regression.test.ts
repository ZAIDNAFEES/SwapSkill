import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  getCachedExploreFaceOffBattles,
  getCachedFaceOffProfile,
  getCachedFaceOffRankingsSnapshot,
  getCachedFaceOffSkillCatalog,
  getCachedMyFaceOffBattles,
  getCachedOpenFaceOffBattles,
} from "../src/services/faceOffService";

const ROOT = path.resolve(import.meta.dirname, "..");

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("App startup and tab keep-alive avoid re-triggering SplashScreen and delayed Suspense skeletons", () => {
  const appSrc = readSource("src/App.tsx");

  // checkProfile must depend on uid/verification identity, not re-run when currentUserProfile mutates
  assert.match(appSrc, /checkedProfileUidRef\.current === uid/);
  assert.match(appSrc, /\}, \[firebaseUser\?\.uid, isEmailVerified, authVerificationVersion, setProfileInCache\]\);/);

  // Primary tabs preload immediately on auth instead of 1200ms+ staggered timers
  assert.doesNotMatch(appSrc, /1200 \+ idx \* 550/);
  assert.match(appSrc, /immediateLoaders\.forEach\(\(loader\) => safePreload\(loader\)\)/);

  // HomeView suspense fallback matches feed layout (not faceoff)
  assert.match(appSrc, /<Suspense fallback=\{<SkeletonLoader type="feed" \/>\}>\s*<HomeView/);
});

test("AppContext guards initial loading states for Discover, Chats, and Sessions against background refresh flicker", () => {
  const ctxSrc = readSource("src/context/AppContext.tsx");

  assert.match(ctxSrc, /hasLoadedDiscoveryRef/);
  assert.match(ctxSrc, /hasLoadedChatsRef/);
  assert.match(ctxSrc, /hasLoadedSessionsRef/);
  assert.match(ctxSrc, /loadingSessions/);

  // Background refreshFeed does not re-enable loadingDiscovery once initial data or load settled
  assert.match(
    ctxSrc,
    /if \(!hasLoadedDiscoveryRef\.current && discoveryUsersRef\.current\.length === 0\)\s*\{\s*setLoadingDiscovery\(true\);\s*\}/
  );
  // Throttled early return resets loadingDiscovery when already settled
  assert.match(
    ctxSrc,
    /if \(hasLoadedDiscoveryRef\.current \|\| discoveryUsersRef\.current\.length > 0\)\s*\{\s*setLoadingDiscovery\(false\);\s*\}/
  );

  // HomeView does not loop refreshFeed(true) when discoveryUsers updates
  const homeSrc = readSource("src/components/HomeView.tsx");
  assert.match(homeSrc, /initialFeedRequestedForUidRef/);
  assert.doesNotMatch(homeSrc, /discoveryUsers\.some\(\(u\) => !isDisplayableUserProfile\(u\)\)/);
});

test("Explore & Face-Off eliminate double Suspense skeletons, expose synchronous cache readers, and isolate section loading", () => {
  const searchSrc = readSource("src/components/SearchView.tsx");
  const exploreSrc = readSource("src/components/faceoff/FaceOffExploreView.tsx");

  // SearchView imports FaceOffExploreView directly (no nested Suspense skeleton behind tab Suspense)
  assert.match(searchSrc, /import FaceOffExploreView from "\.\/faceoff\/FaceOffExploreView"/);
  assert.doesNotMatch(searchSrc, /lazyWithRetry\([^)]*FaceOffExploreView/);

  // Synchronous cache getters return null cleanly on empty cold cache without throwing
  assert.equal(getCachedExploreFaceOffBattles(), null);
  assert.equal(getCachedOpenFaceOffBattles(), null);
  assert.equal(getCachedMyFaceOffBattles("u-cold"), null);
  assert.equal(getCachedFaceOffSkillCatalog(), null);
  assert.equal(getCachedFaceOffProfile("u-cold"), null);
  assert.equal(getCachedFaceOffRankingsSnapshot("u-cold", { period: "all" }), null);

  // FaceOffExploreView uses per-section loading state and decouples loadSectionData from filter deps
  assert.match(exploreSrc, /loadingSections/);
  assert.match(exploreSrc, /getCachedExploreFaceOffBattles/);
  assert.match(exploreSrc, /rankingsPeriodRef\.current/);
  assert.match(exploreSrc, /rankingsSkillRef\.current/);
  assert.doesNotMatch(exploreSrc, /\}, \[currentUserId, rankingsPeriod, rankingsSkill\]\);/);
});

test("Sessions, Chats, Profile, and LoadingTransition avoid empty/stale flashes and redundant fetches", () => {
  const sessionsSrc = readSource("src/components/SessionsView.tsx");
  const messagesSrc = readSource("src/components/MessagesView.tsx");
  const profileSrc = readSource("src/components/ProfileView.tsx");
  const loaderSrc = readSource("src/components/SkeletonLoader.tsx");

  assert.match(sessionsSrc, /const loading = loadingSessions && globalSessions\.length === 0;/);
  assert.match(messagesSrc, /loadedEmptyChatIdsRef/);
  assert.match(profileSrc, /resolveCachedProfileSync/);
  assert.match(profileSrc, /if \(\s*profileReloadNonce === 0 &&\s*currentUserProfile &&\s*hasSubstantiveProfileIdentity\(currentUserProfile\)\s*\)/);
  assert.doesNotMatch(loaderSrc, /if \(!showSkeleton\) \{\s*return null;/);
});

test("Profile PullToRefresh renders zero-height overlay indicator so refreshing never shifts content downward", () => {
  const ptrSrc = readSource("src/components/PullToRefresh.tsx");
  const appSrc = readSource("src/App.tsx");
  const profileSrc = readSource("src/components/ProfileView.tsx");

  assert.match(ptrSrc, /overlayIndicator\?:\s*boolean/);
  assert.match(ptrSrc, /sticky top-0 left-0 right-0 z-40 h-0 w-full overflow-visible/);
  assert.match(ptrSrc, /absolute top-0 inset-x-0 flex items-center justify-center/);

  const profileOverlayCount = (appSrc.match(/<PullToRefresh\s+overlayIndicator\s+onRefresh=\{\(\) => fetchProfile\(/g) || []).length;
  assert.equal(profileOverlayCount, 2);

  assert.match(profileSrc, /swap_cache_user_profile/);
});
