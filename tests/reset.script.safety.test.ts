import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("Reset script enforces strict project/DB allowlists, Campus denylist, dry-run default, and scoped media deletion", async () => {
  const mod = await import("../scripts/reset-main-swapskill.mjs");

  // 1. Project ID pinned strictly to swapskill-abbe1
  assert.equal(mod.assertSafeProjectId("swapskill-abbe1"), "swapskill-abbe1");
  assert.throws(() => mod.assertSafeProjectId("other-project"), /SAFETY ABORT/);
  assert.throws(() => mod.assertSafeProjectId(""), /SAFETY ABORT/);

  // 2. Main DB allowlist permits ONLY (default) and legacy Enterprise DB
  assert.equal(mod.assertSafeMainDatabaseId("(default)"), "(default)");
  assert.equal(
    mod.assertSafeMainDatabaseId("ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238"),
    "ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238"
  );

  // 3. Campus DB is strictly DENYLISTED
  assert.throws(
    () => mod.assertSafeMainDatabaseId("ai-studio-swapskillcampus-812e51c1-3cfd-4974-a434-da3949286e6e"),
    /DENYLISTED|Campus/
  );
  assert.throws(() => mod.assertSafeMainDatabaseId("random-db"), /not in the explicit/);

  // 4. Dry-run is default; exact confirmation phrase required
  assert.equal(mod.parseArgs([]).dryRun, true);
  assert.equal(mod.parseArgs(["--dry-run"]).dryRun, true);
  assert.equal(mod.parseArgs(["--execute", "--dry-run"]).dryRun, true);
  assert.equal(mod.parseArgs(["--execute"]).dryRun, false);
  assert.equal(mod.CONFIRMATION_PHRASE, "RESET_MAIN_SWAPSKILL_DATA_AND_AUTH_AND_MEDIA");

  // 5. System config collections are preserved
  assert.equal(mod.isPreservedCollection("_serverConfig"), true);
  assert.equal(mod.isPreservedCollection("countries"), true);
  assert.equal(mod.isPreservedCollection("languages"), true);
  assert.equal(mod.isPreservedCollection("users"), false);
  assert.equal(mod.isPreservedCollection("conversations"), false);

  // 6. Storage deletion strictly scoped to user-generated prefixes
  assert.equal(mod.isAllowedStoragePath("profiles/u1/avatar.jpg"), true);
  assert.equal(mod.isAllowedStoragePath("users/u1/chats/c1/img.png"), true);
  assert.equal(mod.isAllowedStoragePath("chats/c1/file.pdf"), true);
  assert.equal(mod.isAllowedStoragePath("battles/b1/clip.mp4"), true);
  assert.equal(mod.isAllowedStoragePath("branding/logo.png"), false);
  assert.equal(mod.isAllowedStoragePath("static/banner.jpg"), false);
  assert.equal(mod.isAllowedStoragePath("../users/u1/x.png"), false);

  // 7. Cloudinary deletion strictly scoped to SwapSkill folders
  assert.equal(mod.isAllowedCloudinaryPublicId("swap_skill_profiles/abc123"), true);
  assert.equal(mod.isAllowedCloudinaryPublicId("swap_skill_chat/msg_9"), true);
  assert.equal(mod.isAllowedCloudinaryPublicId("swap_skill_verifications/doc1"), true);
  assert.equal(mod.isAllowedCloudinaryPublicId("swap_skill_battles/vid1"), true);
  assert.equal(mod.isAllowedCloudinaryPublicId("other_app/photo1"), false);
  assert.equal(mod.isAllowedCloudinaryPublicId("logo"), false);
  assert.equal(mod.isAllowedCloudinaryPublicId("campus_assets/banner"), false);

  // 8. Required Standard Edition composite indexes exist in firestore.indexes.json + firebase.json
  const fbJson = JSON.parse(fs.readFileSync(path.resolve("firebase.json"), "utf8"));
  assert.equal(fbJson.firestore[0].database, "(default)");
  assert.equal(fbJson.firestore[0].indexes, "firestore.indexes.json");

  const idxJson = JSON.parse(fs.readFileSync(path.resolve("firestore.indexes.json"), "utf8"));
  const colGroups = idxJson.indexes.map((i: any) => i.collectionGroup).sort();
  assert.deepEqual(colGroups, ["reviews", "verificationRequests"]);
});
