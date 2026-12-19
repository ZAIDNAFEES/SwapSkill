import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  formatCallDuration,
  formatCallHistoryEvent,
  isCallActivityNotification,
  isCallLogMessage,
  isExcludedFromActivityCenter,
  isMessageActivityNotification,
} from "../src/utils/activityNotifications";

test("isExcludedFromActivityCenter removes both call and message notifications while preserving sessions and connections", () => {
  // Calls excluded
  assert.equal(isCallActivityNotification({ id: "1", type: "incoming_call", callId: "c1" }), true);
  assert.equal(isExcludedFromActivityCenter({ id: "1", type: "incoming_call", callId: "c1" }), true);
  assert.equal(isExcludedFromActivityCenter({ id: "2", type: "call_missed", callerName: "Alex" }), true);
  assert.equal(isExcludedFromActivityCenter({ id: "3", type: "call_rejected" }), true);
  assert.equal(isExcludedFromActivityCenter({ id: "4", type: "call_cancelled" }), true);
  assert.equal(isExcludedFromActivityCenter({ id: "5", message: "Alex is calling (Video Call)" }), true);

  // Messages excluded from Activity Center
  assert.equal(isMessageActivityNotification({ id: "m1", type: "chat", message: "Hey there" }), true);
  assert.equal(isExcludedFromActivityCenter({ id: "m1", type: "chat", message: "Hey there" }), true);
  assert.equal(isExcludedFromActivityCenter({ id: "m2", type: "message", chatId: "chat_1" }), true);
  assert.equal(isExcludedFromActivityCenter({ id: "m3", type: "message_request", chatId: "chat_2" }), true);
  assert.equal(isExcludedFromActivityCenter({ id: "m4", type: "note_reply", chatId: "chat_3" }), true);
  assert.equal(isExcludedFromActivityCenter({ id: "m5", chatId: "chat_4", message: "Hello" }), true);

  // Sessions & Connections retained
  assert.equal(
    isExcludedFromActivityCenter({ id: "s1", type: "booking", sessionId: "sess_1", message: "Booked a session" }),
    false
  );
  assert.equal(
    isExcludedFromActivityCenter({ id: "s2", type: "session_accepted", sessionId: "sess_2" }),
    false
  );
  assert.equal(
    isExcludedFromActivityCenter({ id: "s3", type: "session_reminder", sessionId: "sess_3" }),
    false
  );
  assert.equal(
    isExcludedFromActivityCenter({ id: "f1", type: "follower", message: "started following you" }),
    false
  );
  assert.equal(
    isExcludedFromActivityCenter({ id: "f2", type: "follow_request", message: "sent you a follow request" }),
    false
  );
  assert.equal(
    isExcludedFromActivityCenter({ id: "f3", type: "connection_accepted", message: "accepted your connection" }),
    false
  );
  assert.equal(
    isExcludedFromActivityCenter({ id: "r1", type: "review", message: "left a 5-star review" }),
    false
  );
  assert.equal(
    isExcludedFromActivityCenter({ id: "fo1", type: "faceoff", faceOffBattleId: "battle_1" }),
    false
  );
});

test("NotificationsDrawer strictly exposes All | Sessions | Connections tabs and removes Messages and Calls", () => {
  const drawerSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/NotificationsDrawer.tsx"), "utf8");
  const signalingSrc = fs.readFileSync(path.resolve(process.cwd(), "src/services/callSignalingService.ts"), "utf8");
  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), "server.ts"), "utf8");
  const appCtxSrc = fs.readFileSync(path.resolve(process.cwd(), "src/context/AppContext.tsx"), "utf8");
  const homeSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/HomeView.tsx"), "utf8");

  assert.equal(drawerSrc.includes('type NotificationTab = "all" | "sessions" | "connections"'), true);
  assert.equal(drawerSrc.includes('"messages"'), false, "Messages tab must be completely removed");
  assert.equal(drawerSrc.includes('"calls"'), false, "Calls tab must be completely removed");
  assert.equal(drawerSrc.includes("call_incoming"), false);
  assert.equal(drawerSrc.includes("call_missed"), false);
  assert.equal(drawerSrc.includes("call_rejected"), false);
  assert.equal(drawerSrc.includes("isExcludedFromActivityCenter"), true);
  assert.equal(drawerSrc.includes("You're all caught up"), true);
  assert.equal(drawerSrc.includes("No session updates yet."), true);
  assert.equal(drawerSrc.includes("Your connections will appear here."), true);
  assert.equal(drawerSrc.includes("This Week"), true);

  // Real-time chat sync/sounds in AppContext must remain intact for DM notifications while Activity state filters them out
  assert.equal(appCtxSrc.includes("applyRealtimeIncomingMessage"), true);
  assert.equal(appCtxSrc.includes("notifyNewChatMessage"), true);
  assert.equal(appCtxSrc.includes("isExcludedFromActivityCenter"), true);
  assert.equal(homeSrc.includes("isExcludedFromActivityCenter"), true);

  // Native FCM incoming call push intact, no Firestore in-app call notification write
  const initiateIdx = signalingSrc.indexOf("public async initiateCall(");
  const setOfferIdx = signalingSrc.indexOf("public async setCallOffer(");
  const initiateSlice = signalingSrc.slice(initiateIdx, setOfferIdx);
  assert.equal(initiateSlice.includes('"notifications"'), false);
  assert.equal(initiateSlice.includes("dispatchPushNotification"), true);
  assert.equal(serverSrc.includes("!isCallNotification && !isCallCancellation"), true);
});

test("formatCallHistoryEvent distinguishes caller vs callee for completed, missed, and declined calls", () => {
  const callerUid = "user_caller";
  const calleeUid = "user_callee";

  const completedVideoMsg = {
    type: "call_log",
    senderId: callerUid,
    callData: {
      callId: "c_1",
      callType: "video",
      status: "completed",
      durationSeconds: 185,
      callerId: callerUid,
      receiverId: calleeUid,
    },
  };

  assert.equal(isCallLogMessage(completedVideoMsg), true);
  const callerView = formatCallHistoryEvent(completedVideoMsg, callerUid, "3:42 PM");
  const calleeView = formatCallHistoryEvent(completedVideoMsg, calleeUid, "3:42 PM");
  assert.equal(callerView.title, "You started a video call");
  assert.equal(callerView.subtitle, "03:05 · 3:42 PM");
  assert.equal(calleeView.title, "Incoming video call");
  assert.equal(calleeView.subtitle, "03:05 · 3:42 PM");

  const missedVoiceMsg = {
    type: "call_log",
    senderId: callerUid,
    callData: {
      callId: "c_2",
      callType: "audio",
      status: "missed",
      durationSeconds: 0,
      callerId: callerUid,
      receiverId: calleeUid,
    },
  };

  const callerMissedView = formatCallHistoryEvent(missedVoiceMsg, callerUid, "4:10 PM");
  const calleeMissedView = formatCallHistoryEvent(missedVoiceMsg, calleeUid, "4:10 PM");
  assert.equal(callerMissedView.title, "You started a voice call");
  assert.equal(callerMissedView.subtitle, "No answer · 4:10 PM");
  assert.equal(calleeMissedView.title, "Missed voice call");
  assert.equal(calleeMissedView.subtitle, "4:10 PM");
  assert.equal(formatCallDuration(3665), "1:01:05");
});
