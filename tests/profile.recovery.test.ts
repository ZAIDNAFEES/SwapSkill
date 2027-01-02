import assert from "node:assert/strict";
import test from "node:test";
import {
  hasSubstantiveProfileIdentity,
  isActiveUserProfile,
  isDisplayableUserProfile,
  mergeUserProfiles,
  normalizeUserProfile,
} from "../src/utils/profileLoader";
import { DEFAULT_AVATAR, getUserProfilePhoto } from "../src/types";

test("normalizeUserProfile normalizes legacy aliases, stats, and handles without losing fields", () => {
  const normalized = normalizeUserProfile(
    {
      displayName: "Zaid Nafees",
      handle: "@zaidnafees",
      avatarUrl: "https://cdn.example.com/avatar.jpg",
      bannerUrl: "https://cdn.example.com/cover.jpg",
      about: "Design & TypeScript mentor",
      teachSkills: ["TypeScript", "UI Design", "TypeScript"],
      learnSkills: "Guitar, Piano",
      followers: ["u1", "u2", "u3"],
      following: ["u4", "u5"],
      swapsCompleted: 9,
      rating: 4.9,
      reviewCount: 7,
      verificationStatus: "approved",
    },
    "uid-legacy-123"
  );

  assert.equal(normalized.uid, "uid-legacy-123");
  assert.equal(normalized.fullName, "Zaid Nafees");
  assert.equal(normalized.username, "zaidnafees");
  assert.equal(normalized.photoUrl, "https://cdn.example.com/avatar.jpg");
  assert.equal(normalized.coverPhotoUrl, "https://cdn.example.com/cover.jpg");
  assert.equal(normalized.bio, "Design & TypeScript mentor");
  assert.deepEqual(normalized.skillsToTeach, ["TypeScript", "UI Design"]);
  assert.deepEqual(normalized.skillsToLearn, ["Guitar", "Piano"]);
  assert.equal(normalized.followersCount, 3);
  assert.equal(normalized.followingCount, 2);
  assert.equal(normalized.sessionsCount, 9);
  assert.equal(normalized.verified, true);
  assert.equal(isDisplayableUserProfile(normalized), true);
  assert.equal(hasSubstantiveProfileIdentity(normalized), true);
});

test("push-token-only stub document is flagged non-substantive and non-displayable", () => {
  const stub = normalizeUserProfile(
    {
      fcmTokens: ["fcm-token-abc"],
      pushToken: "fcm-token-abc",
      pushPlatform: "android",
      lastPushTokenUpdate: { seconds: 1700000000 },
    },
    "user-stub-1"
  );

  assert.equal(stub.uid, "user-stub-1");
  assert.equal(stub.fullName, "");
  assert.equal(stub.username, "");
  assert.equal(hasSubstantiveProfileIdentity(stub), false);
  assert.equal(isDisplayableUserProfile(stub), false);
  assert.equal(isActiveUserProfile(stub), true);
});

test("mergeUserProfiles preserves full legacy profile when primary DB only holds a push-token stub", () => {
  const primaryStub = normalizeUserProfile(
    {
      fcmTokens: ["tok-1"],
      pushToken: "tok-1",
      pushPlatform: "android",
      fullName: "",
      skillsToTeach: [],
      followersCount: 0,
    },
    "uid-real-user"
  );

  const legacyFull = normalizeUserProfile(
    {
      uid: "uid-real-user",
      fullName: "Aarav Mehta",
      username: "aarav",
      bio: "Full-stack engineer & violinist",
      city: "Mumbai",
      country: "India",
      photoUrl: "https://cdn.example.com/aarav.jpg",
      skillsToTeach: ["React", "Node.js"],
      skillsToLearn: ["Violin"],
      followersCount: 18,
      followingCount: 11,
      sessionsCount: 6,
      verified: true,
      verificationStatus: "approved",
      rating: 4.8,
      reviewCount: 5,
    },
    "uid-real-user"
  );

  const merged = mergeUserProfiles(primaryStub, legacyFull);
  assert.equal(merged.uid, "uid-real-user");
  assert.equal(merged.fullName, "Aarav Mehta");
  assert.equal(merged.username, "aarav");
  assert.equal(merged.bio, "Full-stack engineer & violinist");
  assert.equal(merged.photoUrl, "https://cdn.example.com/aarav.jpg");
  assert.deepEqual(merged.skillsToTeach, ["React", "Node.js"]);
  assert.deepEqual(merged.skillsToLearn, ["Violin"]);
  assert.equal(merged.followersCount, 18);
  assert.equal(merged.followingCount, 11);
  assert.equal(merged.sessionsCount, 6);
  assert.equal(merged.verified, true);
  assert.equal((merged as any).pushToken, "tok-1");
  assert.equal(isDisplayableUserProfile(merged), true);
  assert.equal(hasSubstantiveProfileIdentity(merged), true);
});

test("mergeUserProfiles prefers edited primary non-empty fields and skips DEFAULT_AVATAR placeholders", () => {
  const primaryEdited = normalizeUserProfile(
    {
      uid: "uid-edit-user",
      fullName: "Updated Name",
      bio: "Updated bio",
      avatarUrl: DEFAULT_AVATAR,
    },
    "uid-edit-user"
  );

  const legacyOriginal = normalizeUserProfile(
    {
      uid: "uid-edit-user",
      fullName: "Old Name",
      username: "original_user",
      bio: "Old bio",
      photoUrl: "https://cdn.example.com/real-photo.jpg",
      skillsToTeach: ["Python"],
      followersCount: 4,
    },
    "uid-edit-user"
  );

  const merged = mergeUserProfiles(primaryEdited, legacyOriginal);
  assert.equal(merged.fullName, "Updated Name");
  assert.equal(merged.bio, "Updated bio");
  assert.equal(merged.username, "original_user");
  assert.equal(getUserProfilePhoto(merged), "https://cdn.example.com/real-photo.jpg");
  assert.deepEqual(merged.skillsToTeach, ["Python"]);
  assert.equal(merged.followersCount, 4);
});

test("mergeUserProfiles and getUserProfilePhoto respect explicit photoRemoved and coverRemoved flags", () => {
  const removedPrimary = normalizeUserProfile(
    {
      uid: "uid-rm-1",
      fullName: "Zaid Nafees",
      username: "zaidnafees",
      photoRemoved: true,
      coverRemoved: true,
    },
    "uid-rm-1"
  );

  const legacyWithOldImages = normalizeUserProfile(
    {
      uid: "uid-rm-1",
      fullName: "Zaid Nafees",
      username: "zaidnafees",
      photoUrl: "https://cdn.example.com/old-pfp.jpg",
      coverPhotoUrl: "https://cdn.example.com/old-cover.jpg",
    },
    "uid-rm-1"
  );

  const mergedRemoved = mergeUserProfiles(removedPrimary, legacyWithOldImages);
  assert.equal(mergedRemoved.photoRemoved, true);
  assert.equal(mergedRemoved.coverRemoved, true);
  assert.equal(mergedRemoved.photoUrl, "");
  assert.equal(mergedRemoved.coverPhotoUrl, undefined);
  assert.equal(
    getUserProfilePhoto(mergedRemoved, { photoURL: "https://lh3.googleusercontent.com/google.jpg" }),
    DEFAULT_AVATAR
  );

  const reuploaded = normalizeUserProfile(
    {
      ...mergedRemoved,
      profilePhotoUrl: "https://cdn.example.com/new-pfp.jpg",
      photoUrl: "https://cdn.example.com/new-pfp.jpg",
      photoRemoved: false,
      coverPhotoUrl: "https://cdn.example.com/new-cover.jpg",
      coverUrl: "https://cdn.example.com/new-cover.jpg",
      coverRemoved: false,
    },
    "uid-rm-1"
  );

  assert.equal(reuploaded.photoRemoved, false);
  assert.equal(reuploaded.coverRemoved, false);
  assert.equal(getUserProfilePhoto(reuploaded), "https://cdn.example.com/new-pfp.jpg");
  assert.equal(reuploaded.coverPhotoUrl, "https://cdn.example.com/new-cover.jpg");
});

