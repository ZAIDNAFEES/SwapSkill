import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { dedupeDiscoveryUsersByUid, normalizeUserProfile } from "../src/utils/profileLoader";

const makeProfile = (overrides: Record<string, any>) =>
  normalizeUserProfile(
    {
      fullName: "Community Member",
      username: "member",
      skillsToTeach: ["Design"],
      skillsToLearn: ["Code"],
      ...overrides,
    },
    String(overrides.uid || "")
  );

test("1. Discover excludes authenticated user's own profile (self-profile exclusion)", () => {
  const selfProfile = makeProfile({ uid: "uid_self", fullName: "Zaid Nafees Siddiqui", username: "zaid" });
  const peerA = makeProfile({ uid: "uid_peer_a", fullName: "Amina Khan", username: "amina" });
  const peerB = makeProfile({ uid: "uid_peer_b", fullName: "Omar Ali", username: "omar" });

  const result = dedupeDiscoveryUsersByUid(
    [selfProfile, peerA, { ...selfProfile, uid: " uid_self " }, peerB],
    ["uid_self"]
  );

  assert.deepEqual(
    result.map((u) => u.uid),
    ["uid_peer_a", "uid_peer_b"]
  );
});

test("2. Discover deduplicates strictly by Firebase UID and merges cached + fresh records", () => {
  const cachedDoc = makeProfile({
    uid: "uid_123",
    fullName: "Zaid Nafees Siddiqui",
    username: "zaid_main",
    bio: "",
    city: "Mumbai",
  });
  const freshDoc = makeProfile({
    uid: "uid_123",
    fullName: "Zaid Nafees Siddiqui",
    username: "zaid_main",
    bio: "Full-stack builder",
    city: "Mumbai",
  });
  const otherSameName = makeProfile({
    uid: "uid_456",
    fullName: "Zaid Nafees Siddiqui",
    username: "zaid_main",
    bio: "Second distinct Auth UID",
  });

  const result = dedupeDiscoveryUsersByUid([cachedDoc, freshDoc, otherSameName], ["uid_self"]);

  // uid_123 appears exactly once with merged bio; uid_456 MUST remain distinct despite same name/username
  assert.equal(result.length, 2);
  assert.deepEqual(
    result.map((u) => u.uid),
    ["uid_123", "uid_456"]
  );
  assert.equal(result[0].bio, "Full-stack builder");
  assert.equal(result[1].bio, "Second distinct Auth UID");
});

test("3. Discover drops entries without a real Firebase UID (no synthetic user-idx keys)", () => {
  const missingUid = makeProfile({ uid: "", fullName: "Ghost User", username: "ghost" });
  const whitespaceUid = makeProfile({ uid: "   ", fullName: "Blank UID", username: "blank" });
  const validPeer = makeProfile({ uid: "uid_real", fullName: "Sara Noor", username: "sara" });

  const result = dedupeDiscoveryUsersByUid([missingUid, whitespaceUid, validPeer], ["uid_self"]);
  assert.deepEqual(
    result.map((u) => u.uid),
    ["uid_real"]
  );

  const homeSrc = fs.readFileSync(path.resolve("src/components/HomeView.tsx"), "utf8");
  assert.doesNotMatch(homeSrc, /user-\$\{idx\}/);
  assert.match(homeSrc, /dedupeDiscoveryUsersByUid\(discoveryUsers/);
  assert.match(homeSrc, /otherUsers\.length === 0/);

  const appCtxSrc = fs.readFileSync(path.resolve("src/context/AppContext.tsx"), "utf8");
  assert.match(appCtxSrc, /dedupeDiscoveryUsersByUid\(users,\s*excludedUids\)/);
  assert.match(appCtxSrc, /dedupeDiscoveryUsersByUid\(\[\.\.\.prev,\s*\.\.\.loadedUsers\],\s*excludedUids\)/);
});
