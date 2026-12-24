import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  FACE_OFF_COMMENT_MAX_LENGTH,
  formatCommentTimeAgo,
  validateFaceOffCommentText,
} from "../src/services/faceOffCommentsService";

const ROOT = path.resolve(import.meta.dirname, "..");

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("Battles explore feed uses responsive 3-col mobile / 4-col desktop square thumbnail grid with VS & Live/Final indicators", () => {
  const exploreSrc = readSource("src/components/faceoff/FaceOffExploreView.tsx");
  const uiSrc = readSource("src/components/faceoff/FaceOffUI.tsx");

  // Grid responsiveness: 3 columns on mobile, 4 columns on wider screens
  assert.match(exploreSrc, /grid grid-cols-3 sm:grid-cols-4/);
  assert.match(uiSrc, /grid grid-cols-3 sm:grid-cols-4/);

  // Square aspect ratio tiles opening immersive vertical feed / battle detail
  assert.match(exploreSrc, /aspect-square/);
  assert.match(exploreSrc, /onClick=\{\(\) => openBattleFeed\(battle\.id\)\}/);
  assert.match(exploreSrc, /VS/);
  assert.match(exploreSrc, />\s*Live\s*</);
  assert.match(exploreSrc, />\s*Final\s*</);
  assert.match(exploreSrc, /currentUserProfile=\{currentUserProfile\}/);
});

test("FaceOffBattleDetailModal renders unified Instagram post layout, real battle likes, voting/results, and opens FaceOffCommentsSheet", () => {
  const modalSrc = readSource("src/components/faceoff/FaceOffBattleDetailModal.tsx");

  // Preserves voting, submission, judging, and completed results showcase
  assert.match(modalSrc, /castFaceOffVote/);
  assert.match(modalSrc, /submitFaceOffProject/);
  assert.match(modalSrc, /submitFaceOffJudgeScore/);
  assert.match(modalSrc, /finalizeFaceOffBattle/);

  // Instagram-style unified social post structure, hero proportions, & real battle likes
  assert.match(modalSrc, /renderPostMediaPane/);
  assert.match(modalSrc, /aspect-\[3\/4\]/);
  assert.match(modalSrc, /#111827/);
  assert.match(modalSrc, /#163A63/);
  assert.match(modalSrc, /toggleFaceOffBattleLike/);
  assert.match(modalSrc, /fetchFaceOffBattleLikedState/);
  assert.match(modalSrc, /aria-label=\{battleLiked \? "Unlike battle" : "Like battle"\}/);
  assert.match(modalSrc, /aria-label="Open battle comments"/);
  assert.match(modalSrc, /aria-label="Share battle link"/);
  assert.match(modalSrc, /aria-label="View votes"/);
  assert.match(modalSrc, /setVotesSheetOpen\(true\)/);
  assert.match(modalSrc, /aria-label="Vote breakdown"/);

  // LIVE & FINAL states, navy Winner badge (no gold/yellow), Inter font-sans, and post Rankings/Rematch removed
  assert.match(modalSrc, />LIVE</);
  assert.match(modalSrc, /isDraw \? "DRAW" : "FINAL"/);
  assert.match(modalSrc, /font-sans/);
  assert.match(modalSrc, /bg-\[#EEF3FA\] text-\[#163A63\]/);
  assert.match(modalSrc, />\s*Winner\s*</);
  assert.equal(/>Rankings</.test(modalSrc), false);
  assert.equal(/>Rematch</.test(modalSrc), false);
  assert.equal(/C4963C|A67C33|9A6F22|E5B85C|F7E0AE|F6DE9F/i.test(modalSrc), false);
  assert.equal(/animate-pulse/.test(modalSrc), false);

  // Global Rankings feature remains intact in FaceOffExploreView without gold/yellow badge styling
  const exploreSrc = readSource("src/components/faceoff/FaceOffExploreView.tsx");
  assert.match(exploreSrc, /id:\s*"rankings"/);
  assert.equal(/F6DE9F/i.test(exploreSrc), false);

  // Removes inline FaceOffCommentsSection and mounts Instagram-style bottom sheet FaceOffCommentsSheet
  assert.equal(/FaceOffCommentsSection/.test(modalSrc), false);
  assert.match(modalSrc, /import FaceOffCommentsSheet from "\.\/FaceOffCommentsSheet"/);
  assert.match(modalSrc, /<FaceOffCommentsSheet/);
  assert.match(modalSrc, /setCommentsSheetOpen\(true\)/);
  assert.match(modalSrc, /onCommentsCountChange=\{handleCommentsCountChange\}/);
  assert.match(modalSrc, /emitFaceOffBattleMutated/);
});

test("FaceOffCommentsSheet implements bottom sheet, visualViewport keyboard handling, auth gating, real-time updates, pagination, replies, likes, delete, and reporting", () => {
  const sheetSrc = readSource("src/components/faceoff/FaceOffCommentsSheet.tsx");
  const serviceSrc = readSource("src/services/faceOffCommentsService.ts");

  assert.match(serviceSrc, /onAuthStateChanged/);
  assert.match(serviceSrc, /subscribeFaceOffCommentsAuth/);
  assert.match(serviceSrc, /fetchFaceOffBattleLikedState/);
  assert.match(serviceSrc, /toggleFaceOffBattleLike/);

  assert.match(sheetSrc, /subscribeFaceOffCommentsAuth/);
  assert.match(sheetSrc, /visualViewport/);
  assert.match(sheetSrc, /subscribeFaceOffComments/);
  assert.match(sheetSrc, /subscribeFaceOffCommentReplies/);
  assert.match(sheetSrc, /postFaceOffComment/);
  assert.match(sheetSrc, /postFaceOffCommentReply/);
  assert.match(sheetSrc, /toggleFaceOffCommentLike/);
  assert.match(sheetSrc, /toggleFaceOffReplyLike/);
  assert.match(sheetSrc, /deleteFaceOffComment/);
  assert.match(sheetSrc, /deleteFaceOffReply/);
  assert.match(sheetSrc, /reportFaceOffComment/);
  assert.match(sheetSrc, /reportFaceOffReply/);
  assert.match(sheetSrc, /Load more comments/);
  assert.match(sheetSrc, /Load more replies/);
  assert.match(sheetSrc, /No comments yet/);
  assert.match(sheetSrc, /inFlightKeys/);
});

test("Comment text validator & timestamp formatter enforce bounds cleanly", () => {
  assert.throws(() => validateFaceOffCommentText("   "), /Please write a comment/);
  assert.throws(
    () => validateFaceOffCommentText("a".repeat(FACE_OFF_COMMENT_MAX_LENGTH + 1)),
    /600 characters or less/
  );
  assert.equal(validateFaceOffCommentText("  Great framing!\n\n\n\nLove the lighting  "), "Great framing!\n\nLove the lighting");

  const now = 1_700_000_000_000;
  assert.equal(formatCommentTimeAgo(now - 10_000, now), "now");
  assert.equal(formatCommentTimeAgo(now - 5 * 60_000, now), "5m");
  assert.equal(formatCommentTimeAgo(now - 3 * 3_600_000, now), "3h");
  assert.equal(formatCommentTimeAgo(now - 2 * 86_400_000, now), "2d");
});

test("Firestore rules and blueprint secure Face-Off battle likes, comments, replies, deletion, and allow collection list queries without leaf-wildcard failures", () => {
  const rules = readSource("firestore.rules");
  const blueprint = JSON.parse(readSource("firebase-blueprint.json"));

  // Balanced braces & safety
  assert.equal((rules.match(/\{/g) || []).length, (rules.match(/\}/g) || []).length);
  assert.equal(/allow\s+read\s*,\s*write\s*:\s*if\s+true\s*;/.test(rules), false);

  // Rules structure for battle likes, comments, likes, reports, replies
  assert.match(rules, /function canAccessFaceOffBattleComments\(battleId\)/);
  assert.match(rules, /exists\(battlePath\)/);
  assert.match(rules, /get\(battlePath\)\.data\.get\('isPublic', false\)/);
  assert.match(rules, /function isValidFaceOffCommentCreate\(data, battleId, commentId\)/);
  assert.match(rules, /function isValidFaceOffReplyCreate\(data, battleId, commentId, replyId\)/);
  assert.match(rules, /existsAfter\(\/databases\/\$\(database\)\/documents\/faceOffBattles\/\$\(battleId\)\/likes\/\$\(request\.auth\.uid\)\)/);
  assert.match(rules, /match \/comments\/\{commentId\}/);
  assert.match(rules, /match \/replies\/\{replyId\}/);
  assert.match(rules, /match \/likes\/\{userId\}/);
  assert.match(rules, /match \/reports\/\{reporterId\}/);
  assert.match(rules, /existsAfter\(\/databases\/\$\(database\)\/documents\/faceOffBattles\/\$\(battleId\)\/comments\/\$\(commentId\)\/likes\/\$\(request\.auth\.uid\)\)/);
  assert.match(rules, /resource\.data\.authorId == request\.auth\.uid \|\| isVerificationAdmin\(\)/);

  // Collection queries must not fail on unbound leaf wildcards in allow read
  assert.equal(/match \/comments\/\{commentId\}\s*\{\s*allow read:[^;]*isValidId\(commentId\)/.test(rules), false);
  assert.equal(/match \/replies\/\{replyId\}\s*\{\s*allow read:[^;]*isValidId\(replyId\)/.test(rules), false);

  // Blueprint includes entities and paths
  assert.ok(blueprint.entities.FaceOffBattle.properties.likesCount);
  assert.ok(blueprint.entities.FaceOffComment);
  assert.ok(blueprint.entities.FaceOffCommentReply);
  assert.ok(blueprint.entities.FaceOffCommentLike);
  assert.ok(blueprint.entities.FaceOffCommentReport);
  assert.ok(blueprint.firestore["faceOffBattles/{battleId}/likes/{userId}"]);
  assert.ok(blueprint.firestore["faceOffBattles/{battleId}/comments/{commentId}"]);
  assert.ok(blueprint.firestore["faceOffBattles/{battleId}/comments/{commentId}/likes/{userId}"]);
  assert.ok(blueprint.firestore["faceOffBattles/{battleId}/comments/{commentId}/reports/{reporterId}"]);
  assert.ok(blueprint.firestore["faceOffBattles/{battleId}/comments/{commentId}/replies/{replyId}"]);
});
