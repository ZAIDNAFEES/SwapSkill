import assert from "node:assert/strict";
import test from "node:test";
import {
  consolidateConversations,
  getOtherParticipantId,
  isPlaceholderConversationPreview,
  normalizeLegacyChatDoc,
} from "../src/utils/conversationUtils";

test("normalizeLegacyChatDoc rejects documents that do not belong to the active user", () => {
  const foreignChat = normalizeLegacyChatDoc(
    {
      participantIds: ["userA", "userB"],
      lastMessage: "Private message",
      lastMessageAt: 1700000000000,
    },
    "userA_userB",
    { isLegacyCollection: false, dbSource: "legacyDefault" },
    "userC"
  );

  assert.equal(foreignChat, null);
});

test("normalizeLegacyChatDoc normalizes legacy participant aliases and tracks sourceDb/sourceCollection", () => {
  const legacyChat = normalizeLegacyChatDoc(
    {
      participants: ["uid1", "uid2"],
      lastMessage: "Let us schedule our swap!",
      lastMessageSenderId: "uid2",
      lastMessageTime: { seconds: 1700000000, nanoseconds: 0 },
      unreadCount: { uid1: 2, uid2: 0 },
    },
    "legacy_room_123",
    { isLegacyCollection: true, dbSource: "legacyDefault" },
    "uid1"
  );

  assert.ok(legacyChat);
  assert.equal(legacyChat.id, "legacy_room_123");
  assert.deepEqual(legacyChat.participantIds, ["uid1", "uid2"]);
  assert.equal(legacyChat.sourceDb, "legacyDefault");
  assert.equal(legacyChat.sourceCollection, "chats");
  assert.equal(legacyChat.isLegacy, true);
  assert.deepEqual(legacyChat.mergedSources, [
    { id: "legacy_room_123", collection: "chats", dbSource: "legacyDefault" },
  ]);
  assert.equal(getOtherParticipantId(legacyChat, "uid1"), "uid2");
});

test("consolidateConversations prefers real legacyDefault chat over newer empty 'Conversation initiated' stub and preserves mergedSources", () => {
  const primaryStub = normalizeLegacyChatDoc(
    {
      participantIds: ["me", "zaid"],
      lastMessage: "Conversation initiated",
      lastMessageSenderId: "me",
      lastMessageAt: 1790000000000,
      unreadCount: { me: 0, zaid: 0 },
    },
    "me_zaid",
    { isLegacyCollection: false, dbSource: "primary" },
    "me"
  )!;

  const legacyRealChat = normalizeLegacyChatDoc(
    {
      participantIds: ["me", "zaid"],
      lastMessage: "Hey! Ready for Python session tomorrow?",
      lastMessageSenderId: "zaid",
      lastMessageAt: 1750000000000,
      unreadCount: { me: 3, zaid: 0 },
      pinnedUsers: ["me"],
      requestStatus: "accepted",
      isRequest: false,
    },
    "old_chat_me_zaid",
    { isLegacyCollection: true, dbSource: "legacyDefault" },
    "me"
  )!;

  assert.equal(isPlaceholderConversationPreview(primaryStub.lastMessage), true);
  assert.equal(isPlaceholderConversationPreview(legacyRealChat.lastMessage), false);

  const consolidated = consolidateConversations([primaryStub, legacyRealChat], "me");
  assert.equal(consolidated.length, 1);

  const chat = consolidated[0];
  assert.equal(chat.id, "old_chat_me_zaid");
  assert.equal(chat.sourceDb, "legacyDefault");
  assert.equal(chat.sourceCollection, "chats");
  assert.equal(chat.isLegacy, true);
  assert.equal(chat.lastMessage, "Hey! Ready for Python session tomorrow?");
  assert.equal(chat.unreadCount.me, 3);
  assert.deepEqual(chat.pinnedUsers, ["me"]);
  assert.equal(chat.requestStatus, "accepted");
  assert.equal(chat.isRequest, false);
  assert.deepEqual(chat.mergedChatIds, ["old_chat_me_zaid", "me_zaid"]);
  assert.deepEqual(chat.mergedSources, [
    { id: "old_chat_me_zaid", collection: "chats", dbSource: "legacyDefault" },
    { id: "me_zaid", collection: "conversations", dbSource: "primary" },
  ]);
});

test("consolidateConversations merges both DBs cleanly when primary has a newer real message", () => {
  const primaryReal = normalizeLegacyChatDoc(
    {
      participantIds: ["me", "partner"],
      lastMessage: "See you at 5pm!",
      lastMessageSenderId: "me",
      lastMessageAt: 1790000000000,
      unreadCount: { me: 0, partner: 1 },
      requestStatus: "accepted",
    },
    "me_partner",
    { isLegacyCollection: false, dbSource: "primary" },
    "me"
  )!;

  const legacyReal = normalizeLegacyChatDoc(
    {
      participantIds: ["me", "partner"],
      lastMessage: "Old message from earlier swap",
      lastMessageSenderId: "partner",
      lastMessageAt: 1710000000000,
      unreadCount: { me: 1, partner: 0 },
      archivedUsers: ["me"],
    },
    "me_partner",
    { isLegacyCollection: false, dbSource: "legacyDefault" },
    "me"
  )!;

  const consolidated = consolidateConversations([legacyReal, primaryReal], "me");
  assert.equal(consolidated.length, 1);

  const chat = consolidated[0];
  assert.equal(chat.id, "me_partner");
  assert.equal(chat.sourceDb, "primary");
  assert.equal(chat.sourceCollection, "conversations");
  assert.equal(chat.isLegacy, false);
  assert.equal(chat.lastMessage, "See you at 5pm!");
  assert.equal(chat.unreadCount.me, 1);
  assert.deepEqual(chat.archivedUsers, ["me"]);
  assert.deepEqual(chat.mergedSources, [
    { id: "me_partner", collection: "conversations", dbSource: "primary" },
    { id: "me_partner", collection: "conversations", dbSource: "legacyDefault" },
  ]);
});
