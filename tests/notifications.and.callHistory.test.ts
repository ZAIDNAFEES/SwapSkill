import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { verifyNonCallPushRelationship } from "../server/notificationsHandlers";
import {
  buildNotificationSnippet,
  resolveUniqueNotificationRecipients,
} from "../src/services/faceOffCommentsService";
import {
  formatCallDuration,
  formatCallHistoryEvent,
  isCallActivityNotification,
  isCallLogMessage,
  isExcludedFromActivityCenter,
  isMessageActivityNotification,
} from "../src/utils/activityNotifications";
import {
  formatCallHistoryText,
  shouldUpgradeCallLog,
} from "../src/services/callSignalingService";

function createRestDoc(fields: Record<string, any>) {
  return new Response(JSON.stringify({ fields }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function createNotFound() {
  return new Response(JSON.stringify({ error: { code: 404, status: "NOT_FOUND" } }), {
    status: 404,
    headers: { "Content-Type": "application/json" },
  });
}

test("verifyNonCallPushRelationship authorizes verified Face-Off comment, reply, and like pushes and blocks spoofing or self-notifications", async () => {
  const originalFetch = globalThis.fetch;

  const mockDocs: Record<string, Record<string, any>> = {
    "faceOffBattles/fo_1": {
      creatorId: { stringValue: "owner_1" },
      opponentId: { stringValue: "opponent_1" },
      participantIds: {
        arrayValue: { values: [{ stringValue: "owner_1" }, { stringValue: "opponent_1" }] },
      },
    },
    "faceOffBattles/fo_1/comments/c_1": {
      authorId: { stringValue: "commenter_1" },
      text: { stringValue: "Clean footwork in round 2!" },
    },
    "faceOffBattles/fo_1/comments/c_1/likes/liker_1": {
      userId: { stringValue: "liker_1" },
    },
    "faceOffBattles/fo_1/comments/c_1/replies/r_1": {
      authorId: { stringValue: "replier_1" },
      replyToUserId: { stringValue: "commenter_1" },
      text: { stringValue: "Agreed, super crisp transitions" },
    },
    "faceOffBattles/fo_1/comments/c_1/replies/r_1/likes/reply_liker_1": {
      userId: { stringValue: "reply_liker_1" },
    },
  };

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const marker = "/documents/";
    const idx = url.indexOf(marker);
    const rel = idx >= 0 ? decodeURIComponent(url.slice(idx + marker.length)) : "";
    if (mockDocs[rel]) {
      return createRestDoc(mockDocs[rel]);
    }
    return createNotFound();
  }) as typeof fetch;

  try {
    const baseOpts = {
      oauth: { token: "mock-oauth", projectId: "swapskill-abbe1" },
      candidateDbIds: ["ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238"],
    };

    // 1. faceoff_comment: valid commenter -> battle creator / opponent allowed; non-owner or spoofed author blocked
    const commentToCreator = await verifyNonCallPushRelationship({
      ...baseOpts,
      authUser: { uid: "commenter_1" },
      recipientUserId: "owner_1",
      pushType: "faceoff_comment",
      data: { faceOffBattleId: "fo_1", commentId: "c_1" },
    });
    assert.equal(commentToCreator.allowed, true);

    const commentToOpponent = await verifyNonCallPushRelationship({
      ...baseOpts,
      authUser: { uid: "commenter_1" },
      recipientUserId: "opponent_1",
      pushType: "faceoff_comment",
      data: { faceOffBattleId: "fo_1", commentId: "c_1" },
    });
    assert.equal(commentToOpponent.allowed, true);

    const commentSpoofedAuthor = await verifyNonCallPushRelationship({
      ...baseOpts,
      authUser: { uid: "attacker_9" },
      recipientUserId: "owner_1",
      pushType: "faceoff_comment",
      data: { faceOffBattleId: "fo_1", commentId: "c_1" },
    });
    assert.equal(commentSpoofedAuthor.allowed, false);
    assert.equal(commentSpoofedAuthor.statusCode, 403);

    const commentToRandomUser = await verifyNonCallPushRelationship({
      ...baseOpts,
      authUser: { uid: "commenter_1" },
      recipientUserId: "bystander_5",
      pushType: "faceoff_comment",
      data: { faceOffBattleId: "fo_1", commentId: "c_1" },
    });
    assert.equal(commentToRandomUser.allowed, false);
    assert.equal(commentToRandomUser.statusCode, 403);

    // 2. faceoff_comment_reply: valid replier -> parent comment author allowed; spoofed or unrelated recipient blocked
    const replyOk = await verifyNonCallPushRelationship({
      ...baseOpts,
      authUser: { uid: "replier_1" },
      recipientUserId: "commenter_1",
      pushType: "faceoff_comment_reply",
      data: { faceOffBattleId: "fo_1", commentId: "c_1", replyId: "r_1" },
    });
    assert.equal(replyOk.allowed, true);

    const replySpoofed = await verifyNonCallPushRelationship({
      ...baseOpts,
      authUser: { uid: "attacker_9" },
      recipientUserId: "commenter_1",
      pushType: "faceoff_comment_reply",
      data: { faceOffBattleId: "fo_1", commentId: "c_1", replyId: "r_1" },
    });
    assert.equal(replySpoofed.allowed, false);

    const replyWrongRecipient = await verifyNonCallPushRelationship({
      ...baseOpts,
      authUser: { uid: "replier_1" },
      recipientUserId: "bystander_5",
      pushType: "faceoff_comment_reply",
      data: { faceOffBattleId: "fo_1", commentId: "c_1", replyId: "r_1" },
    });
    assert.equal(replyWrongRecipient.allowed, false);

    // 3. faceoff_comment_like: verified liker -> comment author allowed; unliked user or wrong recipient blocked
    const commentLikeOk = await verifyNonCallPushRelationship({
      ...baseOpts,
      authUser: { uid: "liker_1" },
      recipientUserId: "commenter_1",
      pushType: "faceoff_comment_like",
      data: { faceOffBattleId: "fo_1", commentId: "c_1" },
    });
    assert.equal(commentLikeOk.allowed, true);

    const commentLikeMissingDoc = await verifyNonCallPushRelationship({
      ...baseOpts,
      authUser: { uid: "unverified_liker" },
      recipientUserId: "commenter_1",
      pushType: "faceoff_comment_like",
      data: { faceOffBattleId: "fo_1", commentId: "c_1" },
    });
    assert.equal(commentLikeMissingDoc.allowed, false);

    const commentLikeWrongRecipient = await verifyNonCallPushRelationship({
      ...baseOpts,
      authUser: { uid: "liker_1" },
      recipientUserId: "owner_1",
      pushType: "faceoff_comment_like",
      data: { faceOffBattleId: "fo_1", commentId: "c_1" },
    });
    assert.equal(commentLikeWrongRecipient.allowed, false);

    // 4. faceoff_reply_like: verified reply liker -> reply author allowed; missing like or wrong recipient blocked
    const replyLikeOk = await verifyNonCallPushRelationship({
      ...baseOpts,
      authUser: { uid: "reply_liker_1" },
      recipientUserId: "replier_1",
      pushType: "faceoff_reply_like",
      data: { faceOffBattleId: "fo_1", commentId: "c_1", replyId: "r_1" },
    });
    assert.equal(replyLikeOk.allowed, true);

    const replyLikeMissingDoc = await verifyNonCallPushRelationship({
      ...baseOpts,
      authUser: { uid: "liker_1" },
      recipientUserId: "replier_1",
      pushType: "faceoff_reply_like",
      data: { faceOffBattleId: "fo_1", commentId: "c_1", replyId: "r_1" },
    });
    assert.equal(replyLikeMissingDoc.allowed, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Face-Off comment notification recipient resolver and snippet builder prevent self and duplicate alerts", () => {
  assert.deepEqual(
    resolveUniqueNotificationRecipients(
      ["owner_1", "owner_1", "actor_1", "opponent_1", "", null, undefined, "opponent_1"],
      "actor_1"
    ),
    ["owner_1", "opponent_1"]
  );
  assert.deepEqual(resolveUniqueNotificationRecipients(["actor_1"], "actor_1"), []);

  assert.equal(buildNotificationSnippet("   hello \n\n  world   "), "hello world");
  assert.equal(buildNotificationSnippet("   "), "");
  const longSnippet = buildNotificationSnippet("a".repeat(120), 20);
  assert.equal(longSnippet.length, 20);
  assert.equal(longSnippet.endsWith("…"), true);
});

test("Activity Center keeps all Face-Off comment, reply, and like notifications even if comment text mentions call or message", () => {
  const commentWithCallText = {
    id: "n1",
    type: "faceoff_comment",
    message: '@alex commented: "Let us do a voice call or send a message after round 2!"',
    faceOffBattleId: "fo_1",
    commentId: "c_1",
  };
  const replyWithMessageText = {
    id: "n2",
    type: "faceoff_comment_reply",
    message: '@maya replied: "Loved that video call breakdown"',
    faceOffBattleId: "fo_1",
    commentId: "c_1",
    replyId: "r_1",
  };
  const commentLike = {
    id: "n3",
    type: "faceoff_comment_like",
    message: "@sam liked your comment",
    faceOffBattleId: "fo_1",
    commentId: "c_1",
  };
  const replyLike = {
    id: "n4",
    type: "faceoff_reply_like",
    message: "@sam liked your reply",
    faceOffBattleId: "fo_1",
    commentId: "c_1",
    replyId: "r_1",
  };

  for (const notif of [commentWithCallText, replyWithMessageText, commentLike, replyLike]) {
    assert.equal(isCallActivityNotification(notif), false);
    assert.equal(isMessageActivityNotification(notif), false);
    assert.equal(isExcludedFromActivityCenter(notif), false);
  }
});

test("formatCallHistoryEvent covers outgoing/incoming audio/video for accepted, completed, ended, missed, unanswered, declined, and failed", () => {
  const caller = "u_caller";
  const callee = "u_callee";

  const makeLog = (
    callType: "audio" | "video",
    status: string,
    durationSeconds = 0
  ) => ({
    type: "call_log",
    senderId: caller,
    callData: {
      callId: `call_${status}`,
      callType,
      status,
      durationSeconds,
      callerId: caller,
      receiverId: callee,
    },
  });

  // Accepted (live / pre-completion state)
  const acceptedCaller = formatCallHistoryEvent(makeLog("audio", "accepted"), caller, "2:00 PM");
  const acceptedCallee = formatCallHistoryEvent(makeLog("audio", "accepted"), callee, "2:00 PM");
  assert.equal(acceptedCaller.title, "Outgoing voice call");
  assert.equal(acceptedCaller.subtitle, "Accepted · 2:00 PM");
  assert.equal(acceptedCaller.isAccepted, true);
  assert.equal(acceptedCallee.title, "Incoming voice call");
  assert.equal(acceptedCallee.subtitle, "Accepted · 2:00 PM");

  // Completed with duration (> 1 hour and < 1 hour)
  const completedCaller = formatCallHistoryEvent(makeLog("video", "completed", 135), caller, "2:05 PM");
  assert.equal(completedCaller.title, "Outgoing video call");
  assert.equal(completedCaller.subtitle, "02:15 · 2:05 PM");
  assert.equal(completedCaller.isVideo, true);
  assert.equal(formatCallDuration(3725), "1:02:05");

  // Ended (0s duration)
  const endedCallee = formatCallHistoryEvent(makeLog("audio", "ended", 0), callee, "2:10 PM");
  assert.equal(endedCallee.title, "Incoming voice call");
  assert.equal(endedCallee.subtitle, "Ended · 2:10 PM");

  // Unanswered (caller timeout / cancel before answer)
  const unansCaller = formatCallHistoryEvent(makeLog("video", "unanswered"), caller, "2:15 PM");
  const unansCallee = formatCallHistoryEvent(makeLog("video", "unanswered"), callee, "2:15 PM");
  assert.equal(unansCaller.title, "Outgoing video call");
  assert.equal(unansCaller.subtitle, "Unanswered · 2:15 PM");
  assert.equal(unansCallee.title, "Missed video call");
  assert.equal(unansCallee.subtitle, "Unanswered · 2:15 PM");
  assert.equal(unansCallee.isUnanswered, true);
  assert.equal(unansCallee.isMissed, true);

  // Missed
  const missedCaller = formatCallHistoryEvent(makeLog("audio", "missed"), caller, "2:20 PM");
  const missedCallee = formatCallHistoryEvent(makeLog("audio", "missed"), callee, "2:20 PM");
  assert.equal(missedCaller.title, "Outgoing voice call");
  assert.equal(missedCaller.subtitle, "No answer · 2:20 PM");
  assert.equal(missedCallee.title, "Missed voice call");
  assert.equal(missedCallee.subtitle, "2:20 PM");

  // Declined
  const declinedCaller = formatCallHistoryEvent(makeLog("video", "declined"), caller, "2:25 PM");
  const declinedCallee = formatCallHistoryEvent(makeLog("video", "declined"), callee, "2:25 PM");
  assert.equal(declinedCaller.title, "Outgoing video call");
  assert.equal(declinedCaller.subtitle, "Declined · 2:25 PM");
  assert.equal(declinedCallee.title, "Declined video call");
  assert.equal(declinedCallee.subtitle, "2:25 PM");

  // Failed
  const failedCallee = formatCallHistoryEvent(makeLog("audio", "failed"), callee, "2:30 PM");
  assert.equal(failedCallee.title, "Voice call couldn't connect");
  assert.equal(failedCallee.subtitle, "Unable to connect · 2:30 PM");
  assert.equal(failedCallee.isFailed, true);

  assert.equal(isCallLogMessage(makeLog("audio", "accepted")), true);
});

test("shouldUpgradeCallLog and formatCallHistoryText enforce monotonic call lifecycle transitions without duplicates", () => {
  // Valid forward upgrades
  assert.equal(
    shouldUpgradeCallLog({
      existingStatus: "accepted",
      existingDuration: 0,
      incomingStatus: "completed",
      incomingDuration: 42,
    }),
    true
  );
  assert.equal(
    shouldUpgradeCallLog({
      existingStatus: "accepted",
      existingDuration: 0,
      incomingStatus: "ended",
      incomingDuration: 0,
    }),
    true
  );
  assert.equal(
    shouldUpgradeCallLog({
      existingStatus: "completed",
      existingDuration: 42,
      incomingStatus: "completed",
      incomingDuration: 45,
    }),
    true
  );

  // Blocked downgrades or duplicate updates
  assert.equal(
    shouldUpgradeCallLog({
      existingStatus: "completed",
      existingDuration: 45,
      incomingStatus: "missed",
      incomingDuration: 0,
    }),
    false
  );
  assert.equal(
    shouldUpgradeCallLog({
      existingStatus: "completed",
      existingDuration: 45,
      incomingStatus: "completed",
      incomingDuration: 45,
    }),
    false
  );
  assert.equal(
    shouldUpgradeCallLog({
      existingStatus: "declined",
      existingDuration: 0,
      incomingStatus: "unanswered",
      incomingDuration: 0,
    }),
    false
  );
  assert.equal(
    shouldUpgradeCallLog({
      existingStatus: "accepted",
      existingDuration: 0,
      incomingStatus: "declined",
      incomingDuration: 0,
    }),
    false
  );

  assert.equal(
    formatCallHistoryText({ callType: "video", status: "completed", durationSeconds: 95 }),
    "Video call · 01:35"
  );
  assert.equal(
    formatCallHistoryText({ callType: "audio", status: "accepted" }),
    "Voice call · Accepted"
  );
  assert.equal(
    formatCallHistoryText({ callType: "video", status: "unanswered" }),
    "Unanswered video call"
  );
});

test("firestore.rules permits cross-participant call_log lifecycle updates while keeping callId and senderId immutable", () => {
  const rulesSrc = fs.readFileSync(path.resolve(process.cwd(), "firestore.rules"), "utf8");
  const matches = rulesSrc.match(/resource\.data\.get\('type', ''\) == 'call_log'/g) || [];
  assert.ok(matches.length >= 2, "Expected call_log update rules for both chats and conversations");
  assert.equal(
    rulesSrc.includes("request.resource.data.callData.get('callId', '') == resource.data.callData.get('callId', '')"),
    true
  );
  assert.equal(
    rulesSrc.includes("'text', 'type', 'callData', 'status', 'updatedAt'"),
    true
  );
});
