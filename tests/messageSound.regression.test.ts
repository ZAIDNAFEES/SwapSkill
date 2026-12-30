import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Capacitor } from "@capacitor/core";
import { soundService } from "../src/services/soundFeedbackService";
import { mobileForegroundService } from "../src/services/mobile/foregroundService";
import { activeChatTrackingService } from "../src/services/activeChatTrackingService";
import { pushNotificationService } from "../src/services/mobile/pushNotificationService";
import { crossPlatformNotificationManager } from "../src/services/notificationAdapter";

function withMockedAndroidMessageEnv(fn: () => void) {
  const origGetPlatform = Capacitor.getPlatform;
  const origIsNative = Capacitor.isNativePlatform;
  const origPlayMsg = mobileForegroundService.playMessageNotificationSound;
  const origShowNativeChat = mobileForegroundService.showNativeChatNotification;
  const origStartRingtone = mobileForegroundService.startIncomingRingtone;
  const origStopRingtone = mobileForegroundService.stopIncomingRingtone;
  const origSetPrefs = mobileForegroundService.setRingtonePreferences;
  const origPrefs = soundService.getPreferences();
  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;

  (Capacitor as any).getPlatform = () => "android";
  (Capacitor as any).isNativePlatform = () => true;
  (globalThis as any).window = undefined;
  (globalThis as any).document = { visibilityState: "visible" };

  try {
    fn();
  } finally {
    soundService.stopAllCallSounds();
    soundService.updatePreferences(origPrefs);
    activeChatTrackingService.setTab("feed");
    activeChatTrackingService.setActiveChat(null);
    (Capacitor as any).getPlatform = origGetPlatform;
    (Capacitor as any).isNativePlatform = origIsNative;
    mobileForegroundService.playMessageNotificationSound = origPlayMsg;
    mobileForegroundService.showNativeChatNotification = origShowNativeChat;
    mobileForegroundService.startIncomingRingtone = origStartRingtone;
    mobileForegroundService.stopIncomingRingtone = origStopRingtone;
    mobileForegroundService.setRingtonePreferences = origSetPrefs;
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
  }
}

test("bundled message notification WAV matches approved SwapSkill file byte-for-byte", () => {
  const bundledPath = path.resolve(process.cwd(), "android/app/src/main/res/raw/swapskill_message.wav");
  const sourcePath = path.resolve(
    process.cwd(),
    "public/assets/aistudio/swapskill_message_notification__1__2b9f2d05.wav"
  );

  assert.equal(fs.existsSync(bundledPath), true, "android/app/src/main/res/raw/swapskill_message.wav must exist");
  const bundledBytes = fs.readFileSync(bundledPath);
  assert.ok(bundledBytes.length > 44, "WAV file must contain valid RIFF header + PCM frames");
  assert.equal(bundledBytes.toString("ascii", 0, 4), "RIFF");
  assert.equal(bundledBytes.toString("ascii", 8, 12), "WAVE");

  if (fs.existsSync(sourcePath)) {
    const sourceBytes = fs.readFileSync(sourcePath);
    assert.equal(Buffer.compare(bundledBytes, sourceBytes), 0, "Bundled WAV must match provided asset exactly");
  }
});

test("native Android message notification channel, migration, local player, and call isolation are configured", () => {
  const playerSrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/MessageSoundPlayer.java"),
    "utf8"
  );
  const fcmSrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/SwapSkillMessagingService.java"),
    "utf8"
  );
  const mainSrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/MainActivity.java"),
    "utf8"
  );
  const pluginSrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/CallForegroundPlugin.java"),
    "utf8"
  );
  const callMgrSrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/IncomingCallManager.java"),
    "utf8"
  );

  // Local bundled WAV player + gentle single vibration + DND/silent/focus + no call disruption
  assert.equal(playerSrc.includes("R.raw.swapskill_message"), true);
  assert.equal(playerSrc.includes("setLooping(false)"), true);
  assert.equal(playerSrc.includes("AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK"), true);
  assert.equal(playerSrc.includes("new long[]{0L, 120L, 60L, 120L}"), true);
  assert.equal(playerSrc.includes("VibrationAttributes.USAGE_NOTIFICATION"), true);
  assert.equal(playerSrc.includes("PRIORITY_CATEGORY_MESSAGES"), true);
  assert.equal(playerSrc.includes("RINGER_MODE_SILENT"), true);
  assert.equal(playerSrc.includes("isActuallyCallActive() || IncomingCallManager.getInstance(appCtx).isRinging()"), true);

  // Channel ID, name, importance, custom URI, visibility, and safe one-time migration from swapskill_messages
  assert.equal(fcmSrc.includes('MESSAGE_CHANNEL_ID = "swapskill_messages_v2"'), true);
  assert.equal(fcmSrc.includes('LEGACY_MESSAGE_CHANNEL_ID = "swapskill_messages"'), true);
  assert.equal(fcmSrc.includes('MESSAGE_CHANNEL_NAME = "SwapSkill Messages"'), true);
  assert.equal(fcmSrc.includes("NotificationManager.IMPORTANCE_DEFAULT"), true);
  assert.equal(fcmSrc.includes("Notification.VISIBILITY_PRIVATE"), true);
  assert.equal(fcmSrc.includes("deleteNotificationChannel(LEGACY_MESSAGE_CHANNEL_ID)"), true);
  assert.equal(fcmSrc.includes("R.raw.swapskill_message"), true);
  assert.equal(fcmSrc.includes(".setDefaults(silentAlert ? 0 : NotificationCompat.DEFAULT_LIGHTS)"), true);
  assert.equal(fcmSrc.includes("(isCall || isMessageChannel) ? NotificationCompat.DEFAULT_LIGHTS"), true);
  assert.equal(fcmSrc.includes("DEFAULT_SOUND"), false);

  // Non-message / outgoing event filtering
  assert.equal(fcmSrc.includes('"typing_indicator"'), true);
  assert.equal(fcmSrc.includes('"read_receipt"'), true);
  assert.equal(fcmSrc.includes('"delivery_receipt"'), true);
  assert.equal(fcmSrc.includes("Dropping outgoing chat push sent by current user"), true);

  // MainActivity & Capacitor plugin bridge
  assert.equal(mainSrc.includes("SwapSkillMessagingService.ensureMessageChannelExists(this)"), true);
  assert.equal(pluginSrc.includes("public void playMessageNotification"), true);
  assert.equal(pluginSrc.includes('"pref_chat_sounds"'), true);

  // Existing incoming call ringtone behavior preserved
  assert.equal(callMgrSrc.includes("R.raw.swapskill_incoming_call"), true);
  assert.equal(callMgrSrc.includes(".setSilent(false)"), true);
  assert.equal(callMgrSrc.includes("public synchronized boolean isRinging()"), true);
});

test("zero Gemini/AI/external audio downloads are used in message notification sound modules", () => {
  const filesToAudit = [
    "android/app/src/main/java/com/swapskill/app/MessageSoundPlayer.java",
    "android/app/src/main/java/com/swapskill/app/SwapSkillMessagingService.java",
    "src/services/soundFeedbackService.ts",
    "src/services/notificationAdapter.ts",
  ];
  for (const rel of filesToAudit) {
    const content = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
    assert.equal(content.includes("@google/genai"), false, `${rel} must not use Gemini SDK`);
    assert.equal(content.includes("generativelanguage.googleapis.com"), false, `${rel} must not call Gemini API`);
    assert.equal(/https?:\/\/.*\.(wav|mp3|ogg)/i.test(content), false, `${rel} must not download external audio`);
  }
});

test("soundService.playNewChatMessage routes to native Android player, deduplicates FCM+Firestore, respects preferences, and yields during active calls", () => {
  withMockedAndroidMessageEnv(() => {
    const played: Array<{ dedupeKey?: string; options?: any }> = [];
    mobileForegroundService.playMessageNotificationSound = async (dedupeKey, options) => {
      played.push({ dedupeKey, options });
      return true;
    };
    mobileForegroundService.startIncomingRingtone = async () => true;
    mobileForegroundService.stopIncomingRingtone = async () => true;
    mobileForegroundService.setRingtonePreferences = async () => {};

    soundService.updatePreferences({ chatSounds: true, vibrationFeedback: true, callRingtone: true });

    // FCM + Firestore duplicate keys for the same messageId coalesce into one native trigger
    soundService.playNewChatMessage("fcm_msg_msg_101");
    soundService.playNewChatMessage("msg_msg_101");
    assert.equal(played.length, 1);
    assert.deepEqual(played[0], {
      dedupeKey: "chatmsg_msg_101",
      options: { playSound: true, vibrate: true },
    });

    // Disabled chatSounds + enabled vibration triggers vibration-only request
    soundService.updatePreferences({ chatSounds: false, vibrationFeedback: true });
    soundService.playNewChatMessage("msg_102");
    assert.equal(played.length, 2);
    assert.deepEqual(played[1], {
      dedupeKey: "chatmsg_102",
      options: { playSound: false, vibrate: true },
    });

    // Both disabled -> nothing plays
    soundService.updatePreferences({ chatSounds: false, vibrationFeedback: false });
    soundService.playNewChatMessage("msg_103");
    assert.equal(played.length, 2);

    // Active incoming call ringtone suppresses message chime completely
    soundService.updatePreferences({ chatSounds: true, vibrationFeedback: true });
    soundService.startIncomingCallRingtone("call_999", "call_999");
    soundService.playNewChatMessage("msg_104");
    assert.equal(played.length, 2);
    soundService.stopIncomingCallRingtone("call_999");

    // Distinct new message after call ends plays normally
    soundService.playNewChatMessage("msg_105");
    assert.equal(played.length, 3);
  });
});

test("foreground push and notificationAdapter play for other chats, suppress active chat, ignore outgoing/typing/receipts, and deduplicate", () => {
  withMockedAndroidMessageEnv(() => {
    const played: string[] = [];
    mobileForegroundService.playMessageNotificationSound = async (dedupeKey) => {
      if (dedupeKey) played.push(dedupeKey);
      return true;
    };
    mobileForegroundService.showNativeChatNotification = async () => true;
    mobileForegroundService.setRingtonePreferences = async () => {};

    soundService.updatePreferences({ chatSounds: true, vibrationFeedback: true });
    (pushNotificationService as any).currentUserId = "user_me";

    // Open chat A on Messages tab
    activeChatTrackingService.setTab("messages");
    activeChatTrackingService.setActiveChat({ chatId: "chat_A", partnerId: "partner_A" });

    // 1. Message for currently active chat_A -> suppressed
    (pushNotificationService as any).handleForegroundPush({
      title: "Partner A",
      body: "Hello in active chat",
      data: {
        type: "chat",
        chatId: "chat_A",
        senderId: "partner_A",
        messageId: "m_active_1",
        body: "Hello in active chat",
      },
    });
    assert.equal(played.length, 0);

    // 2. Message for different chat_B -> plays once
    (pushNotificationService as any).handleForegroundPush({
      title: "Partner B",
      body: "Hi in chat B",
      data: {
        type: "chat",
        chatId: "chat_B",
        senderId: "partner_B",
        messageId: "m_other_1",
        body: "Hi in chat B",
      },
    });
    assert.equal(played.length, 1);

    // 3. Duplicate Firestore listener trigger for the exact same messageId -> deduplicated
    void crossPlatformNotificationManager.notifyNewChatMessage({
      chatId: "chat_B",
      senderName: "Partner B",
      messageText: "Hi in chat B",
      messageId: "m_other_1",
      senderId: "partner_B",
    });
    assert.equal(played.length, 1);

    // 4. Outgoing message sent by current user -> suppressed
    (pushNotificationService as any).handleForegroundPush({
      title: "Me",
      body: "My own message",
      data: {
        type: "chat",
        chatId: "chat_B",
        senderId: "user_me",
        messageId: "m_self_1",
        body: "My own message",
      },
    });
    assert.equal(played.length, 1);

    // 5. Typing indicator / read receipt / delivery receipt -> suppressed even with chatId
    for (const nonMsgType of ["typing", "typing_indicator", "read_receipt", "delivery_receipt", "message_read"]) {
      (pushNotificationService as any).handleForegroundPush({
        title: "Partner B",
        body: "",
        data: {
          type: nonMsgType,
          chatId: "chat_B",
          senderId: "partner_B",
          messageId: `m_${nonMsgType}`,
        },
      });
    }
    assert.equal(played.length, 1);

    // 6. Session reminder does NOT play message notification sound
    (pushNotificationService as any).handleForegroundPush({
      title: "Reminder",
      body: "Starts in 10m",
      data: {
        type: "reminder_10m",
        sessionId: "sess_1",
      },
    });
    assert.equal(played.length, 1);
  });
});
