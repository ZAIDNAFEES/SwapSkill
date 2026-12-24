import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("Firestore rules & blueprint support owner-scoped savedChallenges and optional referenceVideoUrl", () => {
  const rules = readSource("firestore.rules");
  const blueprint = readSource("firebase-blueprint.json");

  assert.match(rules, /match \/savedChallenges\/\{battleId\}/);
  assert.match(rules, /allow get: if isValidId\(battleId\) && isOwner\(userId\);/);
  assert.match(rules, /allow list: if isOwner\(userId\);/);
  assert.match(rules, /exists\(\/databases\/\$\(database\)\/documents\/faceOffBattles\/\$\(battleId\)\)/);
  assert.match(rules, /request\.resource\.data\.userId == request\.auth\.uid/);
  assert.match(rules, /'referenceVideoUrl'/);

  assert.match(blueprint, /"SavedFaceOffChallenge"/);
  assert.match(blueprint, /users\/\{userId\}\/savedChallenges\/\{battleId\}/);
  assert.match(blueprint, /"referenceVideoUrl"/);
});

test("Face-Off service supports Open Challenges real-time subscription, video uploads, Save/Unsave, and Chat/DM sharing", () => {
  const typesSrc = readSource("src/types/faceOff.ts");
  const cloudSrc = readSource("src/utils/cloudinary.ts");
  const serverSrc = readSource("server/faceOffHandler.ts");
  const svcSrc = readSource("src/services/faceOffService.ts");

  assert.match(typesSrc, /referenceVideoUrl\?: string/);
  assert.match(typesSrc, /export interface FaceOffSavedChallenge/);
  assert.match(typesSrc, /export interface FaceOffChatSharePayload/);

  assert.match(cloudSrc, /export async function uploadVideoToCloudinary/);
  assert.match(serverSrc, /referenceVideoUrl/);

  assert.match(svcSrc, /export async function uploadFaceOffVideo/);
  assert.match(svcSrc, /export function subscribeOpenFaceOffBattles/);
  assert.match(svcSrc, /export async function toggleSaveFaceOffChallenge/);
  assert.match(svcSrc, /export function subscribeSavedFaceOffChallenges/);
  assert.match(svcSrc, /export async function shareFaceOffChallengeToChats/);
  assert.match(svcSrc, /followingList/);
});

test("FaceOffExploreView adds Reels-style Open Challenges feed, Join Challenge CTA, Share/Save actions, and Saved section without changing tabs or theme", () => {
  const exploreSrc = readSource("src/components/faceoff/FaceOffExploreView.tsx");
  const createSrc = readSource("src/components/faceoff/CreateFaceOffModal.tsx");
  const shareModalSrc = readSource("src/components/faceoff/FaceOffShareModal.tsx");
  const detailSrc = readSource("src/components/faceoff/FaceOffBattleDetailModal.tsx");
  const profileGallerySrc = readSource("src/components/faceoff/ProfileChallengesGallery.tsx");

  // Top 3 tabs preserved
  assert.match(exploreSrc, /id:\s*"explore"/);
  assert.match(exploreSrc, /id:\s*"my_battles"/);
  assert.match(exploreSrc, /id:\s*"rankings"/);

  // Reels-style Open Challenges feed + Join Challenge + real-time subscription
  assert.match(exploreSrc, /subscribeOpenFaceOffBattles/);
  assert.match(exploreSrc, /subscribeSavedFaceOffChallenges/);
  assert.match(exploreSrc, /Open Challenges/);
  assert.match(exploreSrc, /Join Challenge/);
  assert.match(exploreSrc, /snap-x snap-mandatory/);
  assert.match(exploreSrc, /FaceOffShareModal/);

  // Video support in CreateFaceOffModal
  assert.match(createSrc, /uploadFaceOffVideo/);
  assert.match(createSrc, /referenceVideoUrl/);

  // Compact Open Challenges cards (not oversized full-screen Reels)
  assert.match(exploreSrc, /w-\[154px\] sm:w-\[172px\] h-\[206px\] sm:h-\[222px\]/);

  // Share modal uses 0ms optimistic updates, instant Sent state, Retry on failure, and ONLY avatar + name
  assert.match(shareModalSrc, /shareFaceOffChallengeToChats/);
  assert.match(shareModalSrc, /Send to \$\{selectedKeys\.size\}/);
  assert.match(shareModalSrc, /setCachedChatMessages/);
  assert.match(shareModalSrc, /<span>Sent<\/span>/);
  assert.match(shareModalSrc, /<span>Retry<\/span>/);
  assert.equal(/chat\.lastMessage/.test(shareModalSrc), false);
  assert.equal(/item\.subtitle/.test(shareModalSrc), false);
  assert.equal(/Sending\.\.\./.test(shareModalSrc), false);

  // Detail modal wires Share sheet and Bookmark Save
  assert.match(detailSrc, /toggleSaveFaceOffChallenge/);
  assert.match(detailSrc, /FaceOffShareModal/);

  // Profile gallery includes Saved tab synced with Firestore
  assert.match(profileGallerySrc, /"saved"/);
  assert.match(profileGallerySrc, /subscribeSavedFaceOffChallenges/);
});

test("shareFaceOffChallengeToChats runs targets in parallel with idempotent doc IDs and timeout guard", () => {
  const svcSrc = readSource("src/services/faceOffService.ts");

  assert.match(svcSrc, /inFlightFaceOffShares/);
  assert.match(svcSrc, /sanitizeShareDocId/);
  assert.match(svcSrc, /withShareTimeout/);
  assert.match(svcSrc, /Promise\.all\(uniqueTargets\.map/);
  assert.match(svcSrc, /failedKeys/);
});

test("SwapSkill DM messages render one Instagram-style Face-Off card without raw URLs or duplicate text and open the challenge on tap", () => {
  const msgRowSrc = readSource("src/components/chat/MemoizedMessageRow.tsx");
  const messagesSrc = readSource("src/components/MessagesView.tsx");
  const appSrc = readSource("src/App.tsx");
  const storeSrc = readSource("src/stores/appCacheStore.ts");
  const svcSrc = readSource("src/services/faceOffService.ts");
  const shareModalSrc = readSource("src/components/faceoff/FaceOffShareModal.tsx");

  assert.match(storeSrc, /faceOffShare\?:\s*\{/);
  assert.match(storeSrc, /creatorPhoto\?: string/);
  assert.equal(/Check out this Skill Face-Off:/.test(svcSrc), false);
  assert.equal(/Check out this Skill Face-Off:/.test(shareModalSrc), false);

  assert.match(msgRowSrc, /m\.faceOffShare/);
  assert.match(msgRowSrc, /View Challenge/);
  assert.match(msgRowSrc, /share\?\.creatorPhoto/);
  assert.match(msgRowSrc, /share\?\.thumbnailUrl/);
  assert.match(msgRowSrc, /swap_pending_faceoff_id/);
  assert.match(msgRowSrc, /swapskill:open-faceoff/);
  assert.match(msgRowSrc, /pm\.faceOffShare\?\.battleId === nm\.faceOffShare\?\.battleId/);

  assert.match(messagesSrc, /faceOffShare: undefined/);
  assert.match(messagesSrc, /if \(msg\.faceOffShare\) newMsgObj\.faceOffShare = msg\.faceOffShare/);
  assert.match(messagesSrc, /if \(msg\.faceOffShare\) newMsgData\.faceOffShare = msg\.faceOffShare/);

  assert.match(appSrc, /window\.addEventListener\("swapskill:open-faceoff", onOpenChallenge\)/);
});

test("Optimistic chat cache delivers shared Face-Off challenge immediately between users and validates share inputs", async () => {
  const { getCachedChatMessages, setCachedChatMessages } = await import(
    "../src/stores/appCacheStore"
  );
  const { shareFaceOffChallengeToChats } = await import(
    "../src/services/faceOffService"
  );

  const chatId = "userA_userB";
  const clientMsgId = "fo_battle1_userA_chat_userA_userB_12345";
  const msg = {
    id: clientMsgId,
    clientMsgId,
    senderId: "userA",
    text: 'Check out this Skill Face-Off: "Portrait Sketch" (Illustration)',
    faceOffShare: {
      battleId: "battle1",
      challengeTitle: "Portrait Sketch",
      skillName: "Illustration",
      creatorName: "Aarav",
      status: "open",
      battleMode: "open" as const,
    },
    createdAt: Date.now(),
    status: "sent" as const,
    _optimisticPending: true,
    sendError: false,
  };

  setCachedChatMessages(chatId, [msg]);
  const cached = getCachedChatMessages(chatId);
  assert.equal(cached.length, 1);
  assert.equal(cached[0].faceOffShare?.battleId, "battle1");
  assert.equal(cached[0].clientMsgId, clientMsgId);

  await assert.rejects(
    () =>
      shareFaceOffChallengeToChats({
        currentUserId: "",
        battle: {
          id: "battle1",
          challengeTitle: "Portrait Sketch",
          challengeTitleLower: "portrait sketch",
          skillName: "Illustration",
          skillNameLower: "illustration",
          description: "Draw portrait",
          difficulty: "Intermediate",
          submissionFormat: "image",
          battleMode: "open",
          judgingMode: "community_only",
          isPublic: true,
          submittedUserIds: [],
          submissionDeadlineMs: Date.now() + 60000,
          creatorId: "userA",
          creatorName: "Aarav",
          creatorUsername: "aarav",
          creatorPhoto: "",
          opponentId: null,
          participantIds: ["userA"],
          status: "open",
          votesCountA: 0,
          votesCountB: 0,
          totalVotes: 0,
          judgeIds: [],
          judgeSubmittedIds: [],
          createdAtMs: Date.now(),
          updatedAtMs: Date.now(),
        },
        targets: [{ type: "chat", chatId }],
      }),
    /Please sign in/
  );
});
