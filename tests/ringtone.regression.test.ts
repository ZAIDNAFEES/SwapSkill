import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Capacitor } from "@capacitor/core";
import { soundService } from "../src/services/soundFeedbackService";
import { mobileForegroundService } from "../src/services/mobile/foregroundService";

function withMockedAndroidPlatform(fn: () => void) {
  const origGetPlatform = Capacitor.getPlatform;
  const origIsNative = Capacitor.isNativePlatform;
  const origStart = mobileForegroundService.startIncomingRingtone;
  const origStop = mobileForegroundService.stopIncomingRingtone;
  const origSetPrefs = mobileForegroundService.setRingtonePreferences;

  (Capacitor as any).getPlatform = () => "android";
  (Capacitor as any).isNativePlatform = () => true;

  try {
    fn();
  } finally {
    soundService.stopAllCallSounds();
    (Capacitor as any).getPlatform = origGetPlatform;
    (Capacitor as any).isNativePlatform = origIsNative;
    mobileForegroundService.startIncomingRingtone = origStart;
    mobileForegroundService.stopIncomingRingtone = origStop;
    mobileForegroundService.setRingtonePreferences = origSetPrefs;
  }
}

test("bundled incoming call MP3 asset matches approved SwapSkill ringtone file byte-for-byte", () => {
  const bundledPath = path.resolve(process.cwd(), "android/app/src/main/res/raw/swapskill_incoming_call.mp3");
  const sourcePath = path.resolve(
    process.cwd(),
    "public/assets/aistudio/soundreality-phone-ringtone-caller-tune-451049_adcbac77.mp3"
  );

  assert.equal(fs.existsSync(bundledPath), true, "android/app/src/main/res/raw/swapskill_incoming_call.mp3 must exist");
  const bundledBytes = fs.readFileSync(bundledPath);
  assert.ok(bundledBytes.length > 1024, "MP3 file must contain valid audio frames");
  const isId3 = bundledBytes.toString("ascii", 0, 3) === "ID3";
  const isMpegFrame = bundledBytes[0] === 0xff && (bundledBytes[1] & 0xe0) === 0xe0;
  assert.equal(isId3 || isMpegFrame, true, "File must be a valid MP3 (ID3 or MPEG frame sync)");

  if (fs.existsSync(sourcePath)) {
    const sourceBytes = fs.readFileSync(sourcePath);
    assert.equal(Buffer.compare(bundledBytes, sourceBytes), 0, "Bundled MP3 must be an unmodified exact copy");
  }
});

test("native Android IncomingCallManager, IncomingCallActivity, MainActivity, and CallForegroundPlugin implement local WAV + synchronized vibration lifecycle", () => {
  const managerSrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/IncomingCallManager.java"),
    "utf8"
  );
  const activitySrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/IncomingCallActivity.java"),
    "utf8"
  );
  const mainActivitySrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/MainActivity.java"),
    "utf8"
  );
  const pluginSrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/CallForegroundPlugin.java"),
    "utf8"
  );
  const manifestSrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/AndroidManifest.xml"),
    "utf8"
  );

  // Local resource playback + looping + no external download or default RingtoneManager fallback
  assert.equal(managerSrc.includes("R.raw.swapskill_incoming_call"), true);
  assert.equal(managerSrc.includes("setLooping(true)"), true);
  assert.equal(managerSrc.includes("RingtoneManager"), false);

  // Synchronized 4s phrase vibration waveform (250ms vibrate, 3750ms pause)
  assert.equal(managerSrc.includes("new long[]{0L, 250L, 3750L}"), true);
  assert.equal(managerSrc.includes("VibrationEffect.createWaveform"), true);
  assert.equal(managerSrc.includes("VibrationAttributes.USAGE_RINGTONE"), true);

  // AudioFocus + DND + Silent + System vibration settings compliance
  assert.equal(managerSrc.includes("AUDIOFOCUS_GAIN_TRANSIENT"), true);
  assert.equal(managerSrc.includes("getCurrentInterruptionFilter"), true);
  assert.equal(managerSrc.includes("RINGER_MODE_SILENT"), true);
  assert.equal(managerSrc.includes("VIBRATE_WHEN_RINGING"), true);

  // Heads-up notification silent channel incoming_calls_v2 (no duplicate OS sound/vibration) while keeping setSilent(false)
  assert.equal(managerSrc.includes('INCOMING_ALERT_CHANNEL_ID = "incoming_calls_v2"'), true);
  assert.equal(managerSrc.includes("alertChannel.setSound(null, null)"), true);
  assert.equal(managerSrc.includes(".setSound(null)"), true);
  assert.equal(managerSrc.includes(".setSilent(true)"), false);
  assert.equal(managerSrc.includes(".setSilent(false)"), true);

  // Activity dismissal & app resume synchronization
  assert.equal(activitySrc.includes("ensureRingingIfActive"), true);
  assert.equal(activitySrc.includes("stopRingingForDismissedActivity"), true);
  assert.equal(mainActivitySrc.includes("syncRingingOnAppResume"), true);

  // Capacitor plugin methods
  assert.equal(pluginSrc.includes("public void startIncomingRingtone"), true);
  assert.equal(pluginSrc.includes("public void stopIncomingRingtone"), true);
  assert.equal(pluginSrc.includes("public void setRingtonePreferences"), true);

  // Reused permissions declared in AndroidManifest.xml
  assert.equal(manifestSrc.includes("android.permission.VIBRATE"), true);
  assert.equal(manifestSrc.includes("android.permission.MODIFY_AUDIO_SETTINGS"), true);
});

test("soundFeedbackService delegates Android incoming ringtone lifecycle cleanly, deduplicates repeats, ignores outgoing calls, and allows subsequent calls", () => {
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = undefined;

  try {
    withMockedAndroidPlatform(() => {
      const startedCalls: Array<{ callId?: string; options?: any }> = [];
      const stoppedCalls: Array<{ callId?: string; markTerminated?: boolean }> = [];

      mobileForegroundService.startIncomingRingtone = async (callId, options) => {
        startedCalls.push({ callId, options });
        return true;
      };
      mobileForegroundService.stopIncomingRingtone = async (callId, markTerminated) => {
        stoppedCalls.push({ callId, markTerminated });
        return true;
      };
      mobileForegroundService.setRingtonePreferences = async () => {};

      soundService.stopAllCallSounds();
      soundService.updatePreferences({ callRingtone: true, vibrationFeedback: true });

      // 1 & 2. Incoming audio or video call starts native ringtone once
      soundService.startIncomingCallRingtone("call_audio_1", "call_audio_1");
      assert.equal(startedCalls.length, 1);
      assert.equal(startedCalls[0].callId, "call_audio_1");
      assert.deepEqual(startedCalls[0].options, { playSound: true, vibrate: true });

      // 8. Duplicate listener / FCM trigger for same callId does not restart native ringtone
      soundService.startIncomingCallRingtone("fcm_call_call_audio_1", "call_audio_1");
      assert.equal(startedCalls.length, 1);

      // 5/6/7. Accepting, rejecting, or caller cancelling immediately stops native ringtone
      soundService.stopIncomingCallRingtone("call_audio_1");
      assert.equal(stoppedCalls.length, 1);
      assert.equal(stoppedCalls[0].callId, "call_audio_1");

      // Outgoing ringback never triggers incoming native ringtone
      soundService.startOutgoingRingtone("outgoing_call_1");
      assert.equal(startedCalls.length, 1);
      soundService.stopOutgoingRingtone("outgoing_call_1");
      assert.equal(stoppedCalls.length, 1);

      // 9. After ending one call, a subsequent incoming call rings normally
      soundService.startIncomingCallRingtone("call_video_2", "call_video_2");
      assert.equal(startedCalls.length, 2);
      assert.equal(startedCalls[1].callId, "call_video_2");

      // Stale stop for call_audio_1 cannot silence call_video_2
      soundService.stopIncomingCallRingtone("call_audio_1");
      assert.equal(stoppedCalls.length, 1);

      // Stopping call_video_2 succeeds
      soundService.stopIncomingCallRingtone("call_video_2");
      assert.equal(stoppedCalls.length, 2);
      assert.equal(stoppedCalls[1].callId, "call_video_2");
    });
  } finally {
    (globalThis as any).window = prevWindow;
  }
});

test("IncomingCallPrompt guards JS 2.4s Haptics loop on Android so native 4s synchronized vibration is sole haptic source", () => {
  const promptSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/IncomingCallPrompt.tsx"),
    "utf8"
  );
  assert.equal(promptSrc.includes('Capacitor.getPlatform() !== "android"'), true);
});
