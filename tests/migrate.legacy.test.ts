import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyLegacyChatStatus,
  mergeDocPreserveNewer,
  mergeConversationPayload,
} from "../scripts/migrate-legacy-chats.mjs";

test("mergeDocPreserveNewer never overwrites newer target fields and fills missing ones", () => {
  const existing = {
    displayName: "New Name",
    updatedAt: 2000,
    bio: "",
  };
  const source = {
    displayName: "Old Name",
    bio: "Legacy bio",
    location: "Delhi",
    updatedAt: 1000,
  };
  const { payload, changed } = mergeDocPreserveNewer(existing, source);
  assert.equal(changed, true);
  assert.equal(payload.displayName, "New Name");
  assert.equal(payload.updatedAt, 2000);
  assert.equal(payload.bio, "Legacy bio");
  assert.equal(payload.location, "Delhi");
});

test("classifyLegacyChatStatus never promotes pending, declined, or deleted requests to accepted", () => {
  const pair = ["alice", "bob"];
  const bothSent = new Set(["alice", "bob"]);

  assert.equal(
    classifyLegacyChatStatus({ requestStatus: "pending", isRequest: true }, { requestStatus: "accepted" }, pair, bothSent).requestStatus,
    "pending"
  );
  assert.equal(
    classifyLegacyChatStatus({ requestStatus: "accepted" }, { requestStatus: "pending", isRequest: true }, pair, bothSent).requestStatus,
    "pending"
  );
  assert.equal(
    classifyLegacyChatStatus({ requestStatus: "accepted" }, { requestStatus: "declined" }, pair, bothSent).requestStatus,
    "declined"
  );
  assert.equal(
    classifyLegacyChatStatus({ requestStatus: "declined" }, { requestStatus: "accepted" }, pair, bothSent).requestStatus,
    "declined"
  );
  const del = classifyLegacyChatStatus(
    { requestStatus: "accepted" },
    { deletedParticipantIds: ["bob"] },
    pair,
    bothSent
  );
  assert.equal(del.requestStatus, "deleted");
  assert.deepEqual(del.deletedParticipantIds, ["bob"]);
});

test("classifyLegacyChatStatus accepts unlabelled legacy chat ONLY when both participants sent messages", () => {
  const pair = ["alice", "bob"];

  const both = classifyLegacyChatStatus(null, { lastMessage: "hi" }, pair, new Set(["alice", "bob"]));
  assert.equal(both.requestStatus, "accepted");
  assert.equal(both.isRequest, false);

  const oneOnly: Record<string, any> = classifyLegacyChatStatus(null, { lastMessage: "hi", lastMessageSenderId: "alice" }, pair, new Set(["alice"]));
  assert.equal(oneOnly.requestStatus, "pending");
  assert.equal(oneOnly.isRequest, true);
  assert.equal(oneOnly.requestedBy, "alice");
  assert.equal(oneOnly.requestedTo, "bob");

  const none = classifyLegacyChatStatus(null, { lastMessage: "hi" }, pair, new Set());
  assert.equal(none.requestStatus, "pending");
  assert.equal(none.isRequest, true);
});

test("mergeConversationPayload preserves canonical ID, participantIds, and newer preview", () => {
  const merged = mergeConversationPayload(
    { lastMessage: "newer", lastMessageAt: 5000, updatedAt: 5000, requestStatus: "accepted" },
    { lastMessage: "older", lastMessageAt: 1000, updatedAt: 1000 },
    "alice_bob",
    ["alice", "bob"],
    new Set(["alice", "bob"])
  );
  assert.equal(merged.id, "alice_bob");
  assert.deepEqual(merged.participantIds, ["alice", "bob"]);
  assert.equal(merged.lastMessage, "newer");
  assert.equal(merged.requestStatus, "accepted");
  assert.equal(merged.isRequest, false);
});
