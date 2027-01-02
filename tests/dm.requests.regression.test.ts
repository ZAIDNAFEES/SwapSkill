import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  buildInitialRequestFields,
  canCallInConversation,
  consolidateConversations,
  getCanonicalParticipantKey,
  getOtherParticipantId,
  invalidateResolvedConversationCache,
  isDeclinedOrDeletedRequest,
  isOutgoingPendingRequestForUser,
  isPendingMessageRequestForUser,
  normalizeLegacyChatDoc,
  resolveMessageRequestTransition,
  updateResolvedConversationCache,
} from "../src/utils/conversationUtils";
import { resolveServerRequestTransition } from "../server/chatHandlers";

const ROOT = process.cwd();
const readRepoFile = (relPath: string) => fs.readFileSync(path.join(ROOT, relPath), "utf8");

test("1-4. Messaging permissions matrix: neither, A->B, B->A => Message Request; mutual A<->B => Direct DM", () => {
  // 1. Neither follows
  assert.deepEqual(buildInitialRequestFields("newUserA", "existingUserB", false), {
    requestStatus: "pending",
    requestedBy: "newUserA",
    requestedTo: "existingUserB",
    isRequest: true,
  });

  // 2. A follows B only (non-mutual -> false)
  const aToBOnly = buildInitialRequestFields("userA", "userB", false);
  assert.equal(aToBOnly.requestStatus, "pending");
  assert.equal(aToBOnly.isRequest, true);
  assert.equal(isPendingMessageRequestForUser(aToBOnly, "userB"), true);
  assert.equal(isOutgoingPendingRequestForUser(aToBOnly, "userA"), true);

  // 3. B follows A only (non-mutual -> false)
  const bToAOnly = buildInitialRequestFields("userA", "userB", false);
  assert.equal(bToAOnly.requestStatus, "pending");
  assert.equal(bToAOnly.isRequest, true);

  // 4. Mutual follow (A <-> B -> true)
  const mutual = buildInitialRequestFields("userA", "userB", true);
  assert.deepEqual(mutual, { requestStatus: "accepted", isRequest: false });
  assert.equal(isPendingMessageRequestForUser(mutual, "userB"), false);
  assert.equal(isOutgoingPendingRequestForUser(mutual, "userA"), false);
});

test("5. Opening profile, followers list, new chat search, contact bar, or notes never creates empty Firestore conversations", () => {
  const convUtils = readRepoFile("src/utils/conversationUtils.ts");
  assert.match(convUtils, /export const resolveConversationPreview = async/);
  assert.match(convUtils, /if \(!shouldCreateIfMissing\) \{\s*return \{[\s\S]*?isUnsavedStub:\s*true/);
  assert.match(
    convUtils,
    /const shouldCreateIfMissing =\s*options\?\.createIfMissing !== undefined\s*\?\s*options\.createIfMissing\s*:\s*Boolean\(typeof initialLastMessage === "string" && initialLastMessage\.trim\(\)\.length > 0\)/
  );

  const profileView = readRepoFile("src/components/ProfileView.tsx");
  assert.doesNotMatch(profileView, /getOrCreateConversation/);
  assert.match(profileView, /resolveConversationPreview/);

  const followersView = readRepoFile("src/components/FollowersFollowingView.tsx");
  assert.doesNotMatch(followersView, /getOrCreateConversation/);
  assert.match(followersView, /resolveConversationPreview/);

  const messagesView = readRepoFile("src/components/MessagesView.tsx");
  assert.match(messagesView, /handleCreateNewConversation[\s\S]*?resolveConversationPreview/);
  assert.match(messagesView, /onSelectContact[\s\S]*?resolveConversationPreview/);
  assert.match(messagesView, /onOpenChat[\s\S]*?resolveConversationPreview/);
});

test("6. First message send awaits parent conversation creation before writing message subcollection", () => {
  const messagesView = readRepoFile("src/components/MessagesView.tsx");
  const sendSectionStart = messagesView.indexOf("const handleSendMessage");
  const sendSectionEnd = messagesView.indexOf("const handleTogglePinChat");
  const sendSection = messagesView.slice(sendSectionStart, sendSectionEnd);

  assert.match(sendSection, /const isStubChat = Boolean\(activeChat\._isUnsavedStub && !matchedLiveChat && otherId && canonicalPairId\);/);
  assert.match(sendSection, /const batch = writeBatch\(resolvedTargetDb\);/);
  assert.match(sendSection, /batch\.set\(parentRef, parentWritePayload, \{ merge: true \}\);/);
  assert.match(sendSection, /batch\.set\(doc\(messagesRef, tempId\), newMsgObj\);/);
  const commitOffset = sendSection.search(/batch\s*\.commit\(/);
  assert.ok(commitOffset > -1, "handleSendMessage must call batch.commit()");
  assert.ok(
    sendSection.indexOf("batch.set(parentRef, parentWritePayload, { merge: true });") < commitOffset &&
      sendSection.indexOf("batch.set(doc(messagesRef, tempId), newMsgObj);") < commitOffset,
    "Parent doc creation/update and message doc write must be staged before batch.commit()"
  );

  const chatReplySvc = readRepoFile("src/services/chatReplyService.ts");
  assert.ok(
    chatReplySvc.indexOf("await setDoc(parentRef, parentPayload, { merge: true });") <
      chatReplySvc.indexOf("addDoc(messagesColl, msgPayload)"),
    "chatReplyService must await parentRef creation before writing message"
  );
});

test("7-9. Accept, Delete/Decline prevents further contact, Recipient Reply, Outgoing Pending badge, and Preserved Accepted History", () => {
  // Recipient accepts / replies to pending request
  const pendingState = {
    requestStatus: "pending" as const,
    requestedBy: "alice",
    requestedTo: "bob",
    isRequest: true,
  };
  assert.deepEqual(resolveMessageRequestTransition(pendingState, "bob", "alice", false), {
    requestStatus: "accepted",
    isRequest: false,
  });

  // Sender follow-up remains pending until accepted
  assert.deepEqual(resolveMessageRequestTransition(pendingState, "alice", "bob", false), {
    requestStatus: "pending",
    requestedBy: "alice",
    requestedTo: "bob",
    isRequest: true,
  });

  // Legacy/partial pending doc without requestedBy/requestedTo falls back safely to lastMessageSenderId
  const partialPending = {
    requestStatus: "pending" as const,
    isRequest: true,
    lastMessageSenderId: "alice",
  };
  assert.equal(isPendingMessageRequestForUser(partialPending, "bob"), true);
  assert.equal(isOutgoingPendingRequestForUser(partialPending, "alice"), true);
  assert.equal(isPendingMessageRequestForUser(partialPending, "alice"), false);

  // Delete rejects the request and prevents further contact from either side
  const declined = { ...pendingState, requestStatus: "declined" as const, requestDeletedBy: ["bob"], isRequest: false };
  assert.equal(isPendingMessageRequestForUser(declined, "bob"), false);
  assert.equal(isOutgoingPendingRequestForUser(declined, "alice"), false);
  assert.equal(isDeclinedOrDeletedRequest(declined), true);
  assert.equal(resolveMessageRequestTransition(declined, "alice", "bob", false)._contactBlockedByDecline, true);
  assert.equal(resolveMessageRequestTransition(declined, "alice", "bob", true)._contactBlockedByDecline, true);

  // Server request transition also locks declined/deleted conversations
  assert.deepEqual(
    resolveServerRequestTransition(
      { requestStatus: { stringValue: "declined" } },
      true,
      "alice",
      "bob",
      true
    ),
    { blockedByDecline: true }
  );

  // Existing accepted conversation always preserves accepted status regardless of follow status
  const accepted = { requestStatus: "accepted" as const, isRequest: false };
  assert.deepEqual(resolveMessageRequestTransition(accepted, "alice", "bob", false), {});
  assert.deepEqual(resolveMessageRequestTransition(accepted, "bob", "alice", false), {});

  // Outgoing pending request displays "Pending" status label and suppresses read receipts / unread badge in MessagesView
  const messagesView = readRepoFile("src/components/MessagesView.tsx");
  assert.match(messagesView, /isOutgoingPending[\s\S]*?<span>Pending<\/span>/);
  assert.match(messagesView, /!isOutgoingPending &&[\s\S]*?c\.lastMessageStatus === "seen" &&[\s\S]*?otherUnread === 0/);
  assert.match(messagesView, /!isOutgoingPending && unread > 0/);
});

test("10. Simultaneous requests share single canonical ID and atomic transaction guard", () => {
  assert.equal(getCanonicalParticipantKey("user_z", "user_a"), "user_a_user_z");
  assert.equal(getCanonicalParticipantKey("user_a", "user_z"), "user_a_user_z");

  const convUtils = readRepoFile("src/utils/conversationUtils.ts");
  assert.match(convUtils, /runTransaction\(db,\s*async\s*\(tx\)\s*=>/);
  assert.match(convUtils, /const existingSnap = await tx\.get\(convRef\);\s*if \(existingSnap\.exists\(\)\)/);
});

test("11. Cache tracks request fields cleanly and invalidates on follow/unfollow", () => {
  updateResolvedConversationCache("userA", "userB", {
    chatId: "userA_userB",
    isLegacy: false,
    sourceDb: "primary",
    requestStatus: "pending",
    requestedBy: "userA",
    requestedTo: "userB",
    isRequest: true,
  });
  invalidateResolvedConversationCache("userA", "userB");

  const appCtx = readRepoFile("src/context/AppContext.tsx");
  assert.match(appCtx, /invalidateMutualFollowCache\(currentUserId, targetUserId\);\s*invalidateResolvedConversationCache\(currentUserId, targetUserId\);/);
  assert.match(appCtx, /p\.requestStatus !== s\.requestStatus/);
  assert.match(appCtx, /p\.isRequest !== s\.isRequest/);
});

test("12. Real-time push & notification bridge preserves message_request classification and never leaks to Primary DM", () => {
  const pushSvc = readRepoFile("src/services/mobile/pushNotificationService.ts");
  assert.match(pushSvc, /isRequest:\s*type === "message_request"/);

  const appCtx = readRepoFile("src/context/AppContext.tsx");
  assert.match(appCtx, /pendingSyntheticChatsRef/);
  assert.match(appCtx, /const isIncomingRequest =[\s\S]*?normalizedType === "message_request"/);
  assert.match(appCtx, /isRequest:\s*notifType === "message_request"/);
  assert.match(appCtx, /if \(notifType === "chat" \|\| notifType === "message" \|\| notifType === "message_request"/);
});

test("13. Instagram-style call authorization blocks pending, declined, non-mutual, and blocked pairs; permits mutual, accepted, and confirmed Swap sessions", () => {
  const incomingPending = {
    requestStatus: "pending" as const,
    requestedBy: "alice",
    requestedTo: "bob",
    isRequest: true,
  };
  const outgoingPending = incomingPending;
  const declined = { ...incomingPending, requestStatus: "declined" as const, isRequest: false };
  const accepted = { requestStatus: "accepted" as const, isRequest: false };

  // Blocked even for mutual followers without a confirmed session
  assert.equal(canCallInConversation(incomingPending, "bob", { isMutualFollow: true }), false);
  assert.equal(canCallInConversation(outgoingPending, "alice", { isMutualFollow: true }), false);
  assert.equal(canCallInConversation(declined, "alice", { isMutualFollow: true }), false);
  assert.equal(canCallInConversation(declined, "bob", { isMutualFollow: true }), false);
  assert.equal(canCallInConversation(null, "alice", { isMutualFollow: false }), false);
  assert.equal(canCallInConversation(accepted, "alice", { isBlocked: true }), false);

  // Allowed when accepted, mutual follow (non-pending/non-declined), engaged legacy DM, or confirmed session
  assert.equal(canCallInConversation(accepted, "alice", { isMutualFollow: false }), true);
  assert.equal(canCallInConversation(accepted, "bob", { isMutualFollow: false }), true);
  assert.equal(canCallInConversation(null, "alice", { isMutualFollow: true }), true);
  assert.equal(
    canCallInConversation(
      { lastMessage: "Hey!", lastMessageSenderId: "bob" },
      "alice",
      { isMutualFollow: false }
    ),
    true
  );
  assert.equal(canCallInConversation(incomingPending, "alice", { hasConfirmedSession: true }), true);

  // UI, App, and WebRTC signaling gates
  const messagesView = readRepoFile("src/components/MessagesView.tsx");
  assert.match(messagesView, /onVoiceCall=\{canCallActiveChat \? handleInitiateVoiceCall : undefined\}/);
  assert.match(messagesView, /onVideoCall=\{canCallActiveChat \? handleInitiateVideoCall : undefined\}/);
  assert.match(messagesView, /Message request declined — further messaging and calls are disabled/);

  const signaling = readRepoFile("src/services/callSignalingService.ts");
  assert.match(signaling, /await verifyCallEligibility\(/);
  assert.match(signaling, /Blocked unauthorized incoming call/);

  const appTsx = readRepoFile("src/App.tsx");
  assert.match(appTsx, /handleStartCallFromChat[\s\S]*?verifyCallEligibility\(/);
  assert.match(appTsx, /Suppressing incoming call for pending\/declined request/);
});

test("14. Legacy uninitialized conversations preserve engaged history while empty stubs enforce mutual follow", () => {
  const engagedLegacy = {
    lastMessage: "Hey, ready for our guitar swap?",
    lastMessageSenderId: "bob",
  };
  assert.deepEqual(resolveMessageRequestTransition(engagedLegacy, "alice", "bob", false), {
    requestStatus: "accepted",
    isRequest: false,
  });

  const emptyStub = {
    lastMessage: "",
    lastMessageSenderId: "alice",
  };
  assert.deepEqual(resolveMessageRequestTransition(emptyStub, "alice", "bob", false), {
    requestStatus: "pending",
    requestedBy: "alice",
    requestedTo: "bob",
    isRequest: true,
  });

  const legacyDoc = normalizeLegacyChatDoc(
    {
      participants: ["bob", "alice"],
      lastMessage: "Old session message",
      lastMessageSenderId: "bob",
      lastMessageAt: 1700000000000,
    },
    "legacy_alice_bob",
    { isLegacyCollection: true, dbSource: "legacyDefault" },
    "alice"
  )!;
  const consolidated = consolidateConversations([legacyDoc], "alice");
  assert.equal(consolidated.length, 1);
  assert.equal(getOtherParticipantId(consolidated[0], "alice"), "bob");
  assert.equal(consolidated[0].lastMessage, "Old session message");
});

test("15. Server handlers enforce block check, declined lock, mutual follow, request routing, call authorization, and read-receipt protection", () => {
  const serverHandlers = readRepoFile("server/chatHandlers.ts");
  assert.match(serverHandlers, /isIncomingPendingForMe[\s\S]*?skippedPendingRequest:\s*true/);
  assert.match(serverHandlers, /isPairBlockedRest/);
  assert.match(serverHandlers, /doesUserFollowTargetRest/);
  assert.match(serverHandlers, /resolveServerRequestTransition/);
  assert.match(serverHandlers, /\[effectiveSenderId,\s*targetRecipientId\]\.sort\(\)/);
  assert.match(serverHandlers, /const notifType = isPendingRequest \? "message_request" : "chat"/);

  const notifHandlers = readRepoFile("server/notificationsHandlers.ts");
  assert.match(notifHandlers, /export async function verifyCallAuthorizationRest/);
  assert.match(notifHandlers, /const callAuth = await verifyCallAuthorizationRest/);

  const serverTs = readRepoFile("server.ts");
  assert.match(serverTs, /skippedPendingRequest:\s*true/);
  assert.match(serverTs, /const callAuth = await verifyCallAuthorizationRest/);
  assert.match(serverTs, /This message request was declined\. Further contact is disabled/);
});

test("16. Firestore rules enforce bilateral block checks, declined locks, call authorization, and message creation guards", () => {
  const rules = readRepoFile("firestore.rules");
  assert.match(rules, /function isBlockedBetween\(uidA, uidB\)/);
  assert.match(rules, /function canCreateMessageInParent\(coll, docId\)/);
  assert.match(rules, /function isAuthorizedToCreateCall\(callerId, receiverId, sessionId, conversationId\)/);
  assert.match(rules, /isAuthorizedToCreateCall\(\s*request\.auth\.uid,\s*request\.resource\.data\.receiverId/);
  assert.match(rules, /!\(prevData\.get\('requestStatus', ''\) in \['declined', 'deleted'\]\)/);
  assert.match(rules, /request\.resource\.data\.participantIds\.toSet\(\) == resource\.data\.participantIds\.toSet\(\)/);
  assert.match(rules, /canCreateMessageInParent\('chats', chatId\)/);
  assert.match(rules, /canCreateMessageInParent\('conversations', conversationId\)/);
  assert.match(rules, /!isBlockedBetween\(data\.participantIds\[0\], data\.participantIds\[1\]\)/);
});

test("17. DM/Request fixes prevent Primary DM leaks, cache unwrapped first messages, preserve request status across patches/pushes, and always re-verify mutual follow from Firestore", () => {
  // chatReplyService: only reuse cached conversation when accepted, and classify push notifications properly
  const chatReplySvc = readRepoFile("src/services/chatReplyService.ts");
  assert.match(
    chatReplySvc,
    /cachedConv\.exists &&\s*cachedConv\.requestStatus === "accepted"/
  );
  assert.match(chatReplySvc, /type: isPendingRequest \? "message_request" : "chat"/);
  assert.match(chatReplySvc, /isRequest: isPendingRequest \? "true" : "false"/);
  assert.match(chatReplySvc, /requestStatus: isPendingRequest \? "pending" : "accepted"/);

  // AppContext: unseen synthetic chats default to pending unless explicitly accepted; reqMatch messages are cached immediately; handlePatchChatLocal preserves request metadata
  const appCtx = readRepoFile("src/context/AppContext.tsx");
  assert.match(
    appCtx,
    /const isConfirmedAccepted = payload\.requestStatus === "accepted" && !isIncomingRequest;/
  );
  assert.match(
    appCtx,
    /const isSyntheticPending = !isFromMe && payload\.requestStatus !== "accepted";/
  );
  assert.match(
    appCtx,
    /if \(!isGenericPreviewText\(cleanText\) && senderId\)/
  );
  assert.doesNotMatch(
    appCtx,
    /if \(!reqMatch && !isGenericPreviewText\(cleanText\) && senderId\)/
  );
  assert.match(
    appCtx,
    /if \(hasActivityPatch \|\| patch\.requestStatus !== undefined\)/
  );
  assert.match(
    appCtx,
    /requestStatus:\s*notifRequestStatus/
  );

  // pushNotificationService: forwards requestStatus on both push sync events
  const pushSvc = readRepoFile("src/services/mobile/pushNotificationService.ts");
  const requestStatusMatches = pushSvc.match(
    /requestStatus:\s*data\.requestStatus \|\| \(type === "message_request" \? "pending" : undefined\)/g
  );
  assert.equal(requestStatusMatches?.length, 2);

  // MessagesView: loadChatSilently cannot clobber _isUnsavedStub after first send; handleSendMessage re-checks mutual follow on stubs; noteReply re-checks when createdNow
  const messagesView = readRepoFile("src/components/MessagesView.tsx");
  assert.match(
    messagesView,
    /if \(!prev \|\| prev\.id !== targetId \|\| !prev\._isUnsavedStub\) return prev;/
  );
  assert.match(
    messagesView,
    /if \(otherId && \(isStubChat \|\| resolvedState\.requestStatus !== "accepted"\)\)/
  );
  assert.match(
    messagesView,
    /const isRecipientReplying = !isStubChat && isPendingMessageRequestForUser\(resolvedState, currentUserId\);/
  );
  assert.match(
    messagesView,
    /resolveMessageRequestTransition\(\s*isStubChat \? null : resolvedState/
  );
  assert.match(
    messagesView,
    /requestStatus:\s*isReq \? "pending" : "accepted"/
  );
  assert.match(
    messagesView,
    /const isRecipientReplying = !createdNow && isPendingMessageRequestForUser\(existingReqState, currentUserId\);/
  );

  // faceOffService: never trusts client-provided selfFollowingList when creating conversations; writes createdAt
  const faceOffSvc = readRepoFile("src/services/faceOffService.ts");
  assert.doesNotMatch(faceOffSvc, /knownSelfFollows/);
  assert.match(
    faceOffSvc,
    /const follows12 = Boolean\(f1\?\.exists\(\)\) \|\| u1Following\.includes\(otherUid\);/
  );
  assert.match(
    faceOffSvc,
    /batch\.set\(convRef, \{\s*participantIds: sortedIds,\s*createdAt: serverTimestamp\(\),/
  );

  // server/chatHandlers.ts and functions/src/index.ts: propagate isRequest and requestStatus
  const serverChat = readRepoFile("server/chatHandlers.ts");
  assert.match(serverChat, /isRequest: \{ booleanValue: isPendingRequest \}/);
  assert.match(
    serverChat,
    /requestStatus: \{ stringValue: isPendingRequest \? "pending" : "accepted" \}/
  );
  assert.match(serverChat, /isRequest: isPendingRequest \? "true" : "false"/);
  assert.match(serverChat, /requestStatus: isPendingRequest \? "pending" : "accepted"/);

  const fnIndex = readRepoFile("functions/src/index.ts");
  assert.match(fnIndex, /isRequest: isReq,/);
  assert.match(fnIndex, /requestStatus: isReq \? "pending" : "accepted",/);
  assert.match(fnIndex, /isRequest: isReq \? "true" : "false",/);
});

