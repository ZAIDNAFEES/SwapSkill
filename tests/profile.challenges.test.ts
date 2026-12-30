import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("faceOffService.subscribeUserProfileFaceOffChallenges obeys Firestore rules, auth gating, and real-time sync", () => {
  const serviceSrc = readSource("src/services/faceOffService.ts");

  assert.match(serviceSrc, /export function subscribeUserProfileFaceOffChallenges/);
  assert.match(serviceSrc, /onAuthStateChanged\(auth,/);
  assert.match(serviceSrc, /where\("isPublic", "==", true\), limit\(150\)/);
  assert.match(serviceSrc, /where\("status", "==", "open"\), limit\(60\)/);
  assert.match(serviceSrc, /where\("participantIds", "array-contains", cleanTargetUid\), limit\(60\)/);
  assert.match(serviceSrc, /subscribeFaceOffMutated/);
  assert.match(serviceSrc, /handleFirestoreError\(err, OperationType\.LIST, path\)/);

  // Must never combine participantIds array-contains with isPublic == true in one unindexed query
  assert.equal(
    /where\("participantIds"[^)]+\),\s*where\("isPublic"/.test(serviceSrc),
    false
  );
  assert.equal(
    /where\("isPublic"[^)]+\),\s*where\("participantIds"/.test(serviceSrc),
    false
  );
});

test("ProfileChallengesGallery renders Uploaded and Completed tabs with 3-column square grid and states", () => {
  const gallerySrc = readSource("src/components/faceoff/ProfileChallengesGallery.tsx");

  assert.match(gallerySrc, /subscribeUserProfileFaceOffChallenges/);
  assert.match(gallerySrc, /"uploaded"\s*\|\s*"completed"/);
  assert.match(gallerySrc, />\s*Uploaded\s*</);
  assert.match(gallerySrc, />\s*Completed\s*</);
  assert.match(gallerySrc, /b\.status !== "completed"/);
  assert.match(gallerySrc, /b\.status === "completed"/);
  assert.match(gallerySrc, /grid grid-cols-3/);
  assert.match(gallerySrc, /aspect-square/);
  assert.match(gallerySrc, />\s*LIVE\s*</);
  assert.match(gallerySrc, />\s*FINAL\s*</);
  assert.match(gallerySrc, />\s*OPEN\s*</);
  assert.match(gallerySrc, /import FaceOffVerticalFeedViewer/);
  assert.match(gallerySrc, /<FaceOffVerticalFeedViewer/);
  assert.match(gallerySrc, /onClose=\{closeBattleFeed\}/);

  // Loading, empty, and error states
  assert.match(gallerySrc, /aria-label="Loading challenges"/);
  assert.match(gallerySrc, /No challenges yet/);
  assert.match(gallerySrc, /No active uploaded challenges/);
  assert.match(gallerySrc, /No completed challenges yet/);
  assert.match(gallerySrc, /Could not load challenges/);
  assert.match(gallerySrc, /Retry/);

  // Zero gold/yellow winner hexes
  assert.equal(/C4963C|A67C33|9A6F22|E5B85C|F7E0AE|F6DE9F/i.test(gallerySrc), false);
});

test("ProfileView implements Instagram-style horizontal swipe pager placing Challenges on page 2", () => {
  const profileSrc = readSource("src/components/ProfileView.tsx");

  assert.match(
    profileSrc,
    /import ProfileChallengesGallery from "\.\/faceoff\/ProfileChallengesGallery"/
  );

  // Subtle Instagram-style tab bar
  assert.match(profileSrc, /aria-label="Profile sections"/);
  assert.match(profileSrc, />\s*Profile\s*</);
  assert.match(profileSrc, />\s*Challenges\s*</);

  // Horizontal touch swipe mechanics preserving vertical scroll
  assert.match(profileSrc, /touch-pan-y/);
  assert.match(profileSrc, /onTouchStart=\{handleProfileTouchStart\}/);
  assert.match(profileSrc, /onTouchMove=\{handleProfileTouchMove\}/);
  assert.match(profileSrc, /onTouchEnd=\{handleProfileTouchEndOrCancel\}/);
  assert.match(profileSrc, /onTouchCancel=\{handleProfileTouchEndOrCancel\}/);

  // Page 0 holds original profile sections, Page 1 holds ProfileChallengesGallery
  const page0Start = profileSrc.indexOf('id="profile-page-panel"');
  const page1Start = profileSrc.indexOf('id="profile-challenges-panel"');
  assert.ok(page0Start > 0 && page1Start > page0Start);

  const page0Slice = profileSrc.slice(page0Start, page1Start);
  assert.match(page0Slice, /Skills taught/);
  assert.match(page0Slice, /Want to learn/);
  assert.match(page0Slice, /Details/);
  assert.match(page0Slice, /Reviews/);
  assert.equal(page0Slice.includes("<ProfileChallengesGallery"), false);

  const page1Slice = profileSrc.slice(page1Start);
  assert.match(page1Slice, /<ProfileChallengesGallery/);
  assert.match(page1Slice, /targetUserId=\{profile\.uid \|\| selectedUserId\}/);
  assert.match(page1Slice, /isActive=\{isTabActive\}/);
});
