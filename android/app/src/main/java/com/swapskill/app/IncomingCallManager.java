package com.swapskill.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.AssetFileDescriptor;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.provider.Settings;
import android.util.Log;
import androidx.core.app.NotificationCompat;

/**
 * Singleton to manage incoming call ringing, synchronized vibration, full-screen notification,
 * and automatic ringing timeout across all Android lifecycle states.
 */
public class IncomingCallManager {

    private static final String TAG = "IncomingCallManager";
    public static final String CHANNEL_ID = "incoming_calls_v2";
    public static final String INCOMING_ALERT_CHANNEL_ID = "incoming_calls_v2";
    public static final String LEGACY_CALL_CHANNEL_ID = "swapskill_calls";
    public static final String LEGACY_ALERT_CHANNEL_ID = "swapskill_calls_alert_v2";
    public static final String ACTION_CALL_CANCELLED = "com.swapskill.app.ACTION_CALL_CANCELLED";
    // Synchronized with ~4s musical phrases: 250ms pulse + 3750ms pause
    public static final long[] RINGTONE_VIBRATION_PATTERN = new long[]{0L, 250L, 3750L};
    private static final String PREFS_FCM_NAME = "swapskill_fcm_prefs";
    private static final String PREF_CALL_RINGTONE = "pref_call_ringtone";
    private static final String PREF_VIBRATION_FEEDBACK = "pref_vibration_feedback";
    private static final String PREVIEW_CALL_ID = "settings_preview";

    private static volatile IncomingCallManager instance;

    private MediaPlayer mediaPlayer;
    private Vibrator vibrator;
    private AudioManager audioManager;
    private AudioFocusRequest audioFocusRequest;
    private AudioManager.OnAudioFocusChangeListener audioFocusChangeListener;
    private boolean hasAudioFocus = false;
    private boolean pausedForTransientFocusLoss = false;
    private PowerManager.WakeLock wakeLock;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private Runnable timeoutRunnable;
    private String currentCallId;
    private int activeNotificationId = 0;
    private boolean isForegroundOnlyRinging = false;
    private boolean currentPlaySound = true;
    private boolean currentVibrate = true;
    private final java.util.Set<String> terminatedCallIds = new java.util.LinkedHashSet<>();
    private final java.util.Set<String> suppressedRingingCallIds = new java.util.LinkedHashSet<>();

    private IncomingCallManager() {}

    public static boolean isValidCallId(String callId) {
        if (callId == null) return false;
        String trimmed = callId.trim();
        return !trimmed.isEmpty() && !trimmed.contains("..") && trimmed.matches("^[A-Za-z0-9_.:-]{1,128}$");
    }

    public static int getNotificationIdForCall(String callId) {
        if (callId == null || callId.trim().isEmpty()) return 100000;
        return ((callId.trim().hashCode() & 0x7fffffff) % 900000) + 100000;
    }

    public synchronized void markCallTerminated(String callId) {
        if (!isValidCallId(callId)) return;
        String clean = callId.trim();
        terminatedCallIds.add(clean);
        suppressedRingingCallIds.add(clean);
        if (terminatedCallIds.size() > 60) {
            java.util.Iterator<String> it = terminatedCallIds.iterator();
            if (it.hasNext()) {
                it.next();
                it.remove();
            }
        }
        if (suppressedRingingCallIds.size() > 80) {
            java.util.Iterator<String> it = suppressedRingingCallIds.iterator();
            if (it.hasNext()) {
                it.next();
                it.remove();
            }
        }
    }

    public synchronized void markCallSuppressed(String callId) {
        if (!isValidCallId(callId)) return;
        String clean = callId.trim();
        if (PREVIEW_CALL_ID.equals(clean)) return;
        suppressedRingingCallIds.add(clean);
        if (suppressedRingingCallIds.size() > 80) {
            java.util.Iterator<String> it = suppressedRingingCallIds.iterator();
            if (it.hasNext()) {
                it.next();
                it.remove();
            }
        }
    }

    public synchronized boolean isCallTerminated(String callId) {
        return isValidCallId(callId) && terminatedCallIds.contains(callId.trim());
    }

    public synchronized boolean isCallSuppressedFromRinging(String callId) {
        if (!isValidCallId(callId)) return true;
        String clean = callId.trim();
        if (PREVIEW_CALL_ID.equals(clean)) return false;
        return terminatedCallIds.contains(clean) || suppressedRingingCallIds.contains(clean);
    }

    public synchronized boolean isRinging() {
        return currentCallId != null;
    }

    public static IncomingCallManager getInstance(Context context) {
        if (instance == null) {
            synchronized (IncomingCallManager.class) {
                if (instance == null) {
                    instance = new IncomingCallManager();
                }
            }
        }
        return instance;
    }

    public synchronized void setRingtonePreferences(Context context, boolean callRingtone, boolean vibrationFeedback) {
        if (context == null) return;
        Context appCtx = context.getApplicationContext() != null ? context.getApplicationContext() : context;
        try {
            SharedPreferences prefs = SafeStorageUtils.getDeviceProtectedSharedPreferences(appCtx, PREFS_FCM_NAME);
            if (prefs != null) {
                prefs.edit()
                        .putBoolean(PREF_CALL_RINGTONE, callRingtone)
                        .putBoolean(PREF_VIBRATION_FEEDBACK, vibrationFeedback)
                        .apply();
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to persist ringtone preferences: " + e.getMessage());
        }
        if (!callRingtone) {
            currentPlaySound = false;
            stopRingtone();
        }
        if (!vibrationFeedback) {
            currentVibrate = false;
            stopVibration();
        }
    }

    public synchronized boolean startForegroundRinging(
            Context context,
            String callId,
            boolean playSound,
            boolean vibrate
    ) {
        if (context == null || !isValidCallId(callId)) {
            Log.w(TAG, "[INCOMING_CALL] Rejecting startForegroundRinging with invalid callId=" + callId);
            return false;
        }
        final Context appCtx = context.getApplicationContext() != null ? context.getApplicationContext() : context;
        final String finalCallId = callId.trim();
        final boolean isPreview = PREVIEW_CALL_ID.equals(finalCallId);

        if (!isPreview) {
            if (isCallSuppressedFromRinging(finalCallId)) {
                Log.i(TAG, "[INCOMING_CALL] Ignoring startForegroundRinging for terminated/suppressed callId=" + finalCallId);
                return false;
            }
            if (CallForegroundService.isActuallyCallActive()) {
                Log.i(TAG, "[INCOMING_CALL] Ignoring startForegroundRinging because another call is already active");
                return false;
            }
        }

        if (finalCallId.equals(currentCallId)) {
            currentPlaySound = playSound;
            currentVibrate = vibrate;
            ensureAudioAndVibrationPlayingIfNeeded(appCtx);
            return true;
        }

        if (currentCallId != null) {
            stopIncomingCall(appCtx, currentCallId, false);
        }

        currentCallId = finalCallId;
        activeNotificationId = 0;
        isForegroundOnlyRinging = true;
        currentPlaySound = playSound;
        currentVibrate = vibrate;

        Log.i(TAG, "[INCOMING_CALL] Starting native foreground ringtone for callId=" + finalCallId + " sound=" + playSound + " vibrate=" + vibrate);

        if (currentPlaySound) {
            startRingtone(appCtx);
        } else {
            stopRingtone();
        }

        if (currentVibrate && !isPreview) {
            startVibration(appCtx);
        } else {
            stopVibration();
        }

        if (timeoutRunnable != null) {
            mainHandler.removeCallbacks(timeoutRunnable);
            timeoutRunnable = null;
        }
        long timeoutMs = isPreview ? 24000L : 45000L;
        timeoutRunnable = () -> {
            synchronized (IncomingCallManager.this) {
                if (!finalCallId.equals(currentCallId)) {
                    return;
                }
            }
            Log.i(TAG, "[INCOMING_CALL] Foreground ringing safety timeout reached for callId=" + finalCallId);
            stopIncomingCall(appCtx, finalCallId, false);
        };
        mainHandler.postDelayed(timeoutRunnable, timeoutMs);
        return true;
    }

    public synchronized void ensureRingingIfActive(Context context, String callId) {
        if (context == null || !isValidCallId(callId)) return;
        String cleanCallId = callId.trim();
        if (isCallTerminated(cleanCallId) || CallForegroundService.isActuallyCallActive()) {
            stopIncomingCall(context, cleanCallId, isCallTerminated(cleanCallId));
            return;
        }
        if (cleanCallId.equals(currentCallId)) {
            ensureAudioAndVibrationPlayingIfNeeded(context);
        } else if (currentCallId == null && !isCallSuppressedFromRinging(cleanCallId)) {
            startForegroundRinging(context, cleanCallId, true, true);
        }
    }

    public synchronized void syncRingingOnAppResume(Context context) {
        if (context == null || currentCallId == null) return;
        if (isCallTerminated(currentCallId) || CallForegroundService.isActuallyCallActive()) {
            stopIncomingCall(context, currentCallId, isCallTerminated(currentCallId));
            return;
        }
        ensureAudioAndVibrationPlayingIfNeeded(context);
    }

    public synchronized void stopRingingForDismissedActivity(Context context, String callId) {
        if (!isValidCallId(callId)) return;
        String cleanCallId = callId.trim();
        if (cleanCallId.equals(currentCallId)) {
            stopIncomingCall(context, cleanCallId, false);
        }
    }

    private void ensureAudioAndVibrationPlayingIfNeeded(Context context) {
        Context appCtx = context.getApplicationContext() != null ? context.getApplicationContext() : context;
        boolean audioPlaying = false;
        if (mediaPlayer != null) {
            try {
                audioPlaying = mediaPlayer.isPlaying();
            } catch (Exception ignored) {
                audioPlaying = false;
            }
        }
        if (currentPlaySound && !audioPlaying && !pausedForTransientFocusLoss) {
            startRingtone(appCtx);
        }
        if (currentVibrate && !PREVIEW_CALL_ID.equals(currentCallId) && vibrator == null) {
            startVibration(appCtx);
        }
    }

    public synchronized void showIncomingCall(
            Context context,
            String callId,
            String sessionId,
            String callerName,
            String callerPhoto,
            String callType,
            String skillName
    ) {
        showIncomingCall(context, callId, sessionId, null, callerName, callerPhoto, callType, skillName, null);
    }

    public synchronized void showIncomingCall(
            Context context,
            String callId,
            String sessionId,
            String callerId,
            String callerName,
            String callerPhoto,
            String callType,
            String skillName,
            String conversationId
    ) {
        if (context == null || !isValidCallId(callId)) {
            Log.w(TAG, "[INCOMING_CALL] Rejecting showIncomingCall with missing/invalid callId");
            return;
        }
        final Context appCtx = context.getApplicationContext() != null ? context.getApplicationContext() : context;
        final String finalCallId = callId.trim();

        if (isCallSuppressedFromRinging(finalCallId)) {
            Log.i(TAG, "[INCOMING_CALL] Ignoring showIncomingCall for terminated/suppressed callId=" + finalCallId);
            return;
        }

        if (CallForegroundService.isActuallyCallActive()) {
            Log.i(TAG, "[INCOMING_CALL] Ignoring showIncomingCall because another call is already active");
            return;
        }

        boolean promoteForegroundRing = false;
        // If this exact call is already ringing, avoid duplicating
        if (finalCallId.equals(currentCallId)) {
            if (!isForegroundOnlyRinging) {
                Log.d(TAG, "Call " + finalCallId + " is already ringing with notification.");
                ensureAudioAndVibrationPlayingIfNeeded(appCtx);
                return;
            }
            promoteForegroundRing = true;
            Log.i(TAG, "[INCOMING_CALL] Promoting foreground ringing call to notification/FSI for callId=" + finalCallId);
        }

        // Stop any previous ringing call before starting new one (without marking it terminated)
        if (!promoteForegroundRing && currentCallId != null) {
            stopIncomingCall(appCtx, currentCallId, false);
        }

        currentCallId = finalCallId;
        activeNotificationId = getNotificationIdForCall(finalCallId);
        isForegroundOnlyRinging = false;
        currentPlaySound = true;
        currentVibrate = true;
        Log.i(TAG, "[TIMING] INCOMING_UI_SHOWN: (native manager ringing) callId=" + finalCallId + " caller=" + callerName + " t=" + System.currentTimeMillis());
        Log.i(TAG, "[TIMING] T5_NATIVE_INCOMING_CALL_MANAGER_RINGING: callId=" + callId + " caller=" + callerName + " t=" + System.currentTimeMillis());
        Log.i(TAG, "[INCOMING_CALL] Starting incoming call ringing for callId=" + callId + " from " + callerName);

        // 1. Ensure high priority silent notification channel exists (native MediaPlayer + Vibrator handle audio/haptics)
        createCallsChannel(appCtx);

        // 2. Wake device screen up ONLY if screen is off or keyguard is locked (avoid unnecessary wake locks)
        try {
            PowerManager pm = (PowerManager) appCtx.getSystemService(Context.POWER_SERVICE);
            android.app.KeyguardManager km = (android.app.KeyguardManager) appCtx.getSystemService(Context.KEYGUARD_SERVICE);
            boolean screenOff = pm != null && !pm.isInteractive();
            boolean isLocked = km != null && km.isKeyguardLocked();
            if (pm != null && (screenOff || isLocked)) {
                if (wakeLock != null && wakeLock.isHeld()) {
                    try { wakeLock.release(); } catch (Exception ignored) {}
                }
                try {
                    @SuppressWarnings("deprecation")
                    int screenWakeFlags = PowerManager.SCREEN_BRIGHT_WAKE_LOCK
                            | PowerManager.ACQUIRE_CAUSES_WAKEUP
                            | PowerManager.ON_AFTER_RELEASE;
                    wakeLock = pm.newWakeLock(screenWakeFlags, "SwapSkill:IncomingCallWakeLock");
                    wakeLock.acquire(15000);
                } catch (Exception screenWakeErr) {
                    Log.w(TAG, "Screen wakeup lock unavailable, using PARTIAL_WAKE_LOCK: " + screenWakeErr.getMessage());
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SwapSkill:IncomingCallWakeLock");
                    wakeLock.acquire(15000);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to acquire wake lock: " + e.getMessage());
        }

        // 3. Start or verify looping ringtone & synchronized vibration without duplicating playback
        try {
            ensureAudioAndVibrationPlayingIfNeeded(appCtx);
        } catch (Exception e) {
            Log.w(TAG, "Non-fatal error starting ringtone/vibration: " + e.getMessage());
        }

        // 5. Build Full Screen Intent to wake device and show IncomingCallActivity over lock screen
        Intent fullScreenIntent = new Intent(context, IncomingCallActivity.class);
        fullScreenIntent.putExtra("callId", finalCallId);
        fullScreenIntent.putExtra("sessionId", sessionId);
        fullScreenIntent.putExtra("callerId", callerId);
        fullScreenIntent.putExtra("callerName", callerName);
        fullScreenIntent.putExtra("callerPhoto", callerPhoto);
        fullScreenIntent.putExtra("callType", callType);
        fullScreenIntent.putExtra("skillName", skillName);
        fullScreenIntent.putExtra("conversationId", conversationId);
        fullScreenIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);

        int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent fullScreenPendingIntent = PendingIntent.getActivity(
                context,
                activeNotificationId + 1000000,
                fullScreenIntent,
                pendingFlags
        );

        // 6. Build Immediate Native Answer Action Intent (directly launches MainActivity to call screen in 0ms)
        Intent answerIntent = new Intent(context, MainActivity.class);
        answerIntent.setAction(Intent.ACTION_VIEW);
        Uri callUri = Uri.parse("swapskill://call/" + Uri.encode(finalCallId) +
                "?sessionId=" + Uri.encode(sessionId != null ? sessionId : "") +
                "&autoAccept=true" +
                "&alreadyAccepted=true" +
                "&callerId=" + Uri.encode(callerId != null ? callerId : "") +
                "&callerName=" + Uri.encode(callerName != null ? callerName : "") +
                "&callerPhoto=" + Uri.encode(callerPhoto != null ? callerPhoto : "") +
                "&callType=" + Uri.encode(callType != null ? callType : "video") +
                "&skillName=" + Uri.encode(skillName != null ? skillName : "Chat Call") +
                "&conversationId=" + Uri.encode(conversationId != null ? conversationId : ""));
        answerIntent.setData(callUri);
        answerIntent.putExtra("callId", finalCallId);
        answerIntent.putExtra("sessionId", sessionId);
        answerIntent.putExtra("callerId", callerId);
        answerIntent.putExtra("callerName", callerName);
        answerIntent.putExtra("callerPhoto", callerPhoto);
        answerIntent.putExtra("callType", callType);
        answerIntent.putExtra("skillName", skillName);
        answerIntent.putExtra("conversationId", conversationId);
        answerIntent.putExtra("autoAccept", true);
        answerIntent.putExtra("alreadyAccepted", true);
        answerIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);

        PendingIntent answerPendingIntent = PendingIntent.getActivity(
                context,
                activeNotificationId + 2000000,
                answerIntent,
                pendingFlags
        );

        // 7. Build Decline Action Intent
        Intent declineIntent = new Intent(context, CallActionReceiver.class);
        declineIntent.setAction(CallActionReceiver.ACTION_DECLINE);
        declineIntent.setData(Uri.parse("swapskill://decline/" + Uri.encode(finalCallId)));
        declineIntent.putExtra("callId", finalCallId);
        declineIntent.putExtra("sessionId", sessionId);

        PendingIntent declinePendingIntent = PendingIntent.getBroadcast(
                context,
                activeNotificationId + 3000000,
                declineIntent,
                pendingFlags
        );

        // 8. Assemble Notification with Heads-up Priority
        String typeLabel = "audio".equalsIgnoreCase(callType) ? "Voice" : "Video";
        String contentText = (skillName != null && !skillName.trim().isEmpty() && !"Chat Call".equalsIgnoreCase(skillName.trim()))
                ? "Incoming " + typeLabel + " Call for " + skillName
                : "Incoming " + typeLabel + " Call";

        int smallIcon = R.drawable.ic_stat_swapskill;
        if (smallIcon == 0) {
            smallIcon = android.R.drawable.stat_sys_phone_call;
        }

        // Check Android 14+ (UPSIDE_DOWN_CAKE) Full-Screen Intent Permission
        NotificationManager nm = (NotificationManager) appCtx.getSystemService(Context.NOTIFICATION_SERVICE);
        boolean canUseFullScreen = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            if (nm != null) {
                try {
                    canUseFullScreen = nm.canUseFullScreenIntent();
                } catch (Exception e) {
                    Log.w(TAG, "Error checking canUseFullScreenIntent: " + e.getMessage());
                }
            }
        }

        NotificationCompat.Builder builder = new NotificationCompat.Builder(appCtx, INCOMING_ALERT_CHANNEL_ID)
                .setSmallIcon(smallIcon)
                .setContentTitle(callerName != null && !callerName.trim().isEmpty() ? callerName : "Skill Swap Partner")
                .setContentText(contentText)
                .setStyle(new NotificationCompat.BigTextStyle()
                        .setBigContentTitle(callerName != null && !callerName.trim().isEmpty() ? callerName : "Skill Swap Partner")
                        .bigText(contentText))
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setSilent(false)
                .setOnlyAlertOnce(true)
                .setDefaults(NotificationCompat.DEFAULT_LIGHTS)
                .setSound(null)
                .setVibrate(null)
                .setLights(0xFF10B981, 1000, 1000)
                .setContentIntent(fullScreenPendingIntent)
                .setFullScreenIntent(fullScreenPendingIntent, true)
                .addAction(android.R.drawable.ic_menu_call, "Answer", answerPendingIntent)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Decline", declinePendingIntent);

        if (nm != null) {
            try {
                nm.notify(activeNotificationId, builder.build());
                Log.i(TAG, "[TIMING] INCOMING_UI_SHOWN: (heads-up notification) callId=" + callId + " caller=" + callerName + " t=" + System.currentTimeMillis());
                Log.i(TAG, "[INCOMING_CALL] Successfully posted incoming call notification id=" + activeNotificationId);
            } catch (SecurityException se) {
                Log.e(TAG, "Notification permission missing: " + se.getMessage());
            } catch (Exception e) {
                Log.e(TAG, "Failed to post incoming call notification: " + e.getMessage());
            }
        }

        // On locked device, also attempt direct activity launch over keyguard if full screen intent is allowed
        if (canUseFullScreen) {
            android.app.KeyguardManager km = (android.app.KeyguardManager) appCtx.getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null && km.isKeyguardLocked()) {
                try {
                    appCtx.startActivity(fullScreenIntent);
                } catch (Exception e) {
                    Log.d(TAG, "Direct launch over keyguard fallback non-fatal: " + e.getMessage());
                }
            }
        }

        // 9. Auto-timeout after 35 seconds (safety against dropped signals)
        if (timeoutRunnable != null) {
            mainHandler.removeCallbacks(timeoutRunnable);
            timeoutRunnable = null;
        }
        final String timeoutSessionId = sessionId != null ? sessionId : "";
        timeoutRunnable = () -> {
            synchronized (IncomingCallManager.this) {
                if (!finalCallId.equals(currentCallId) || isCallTerminated(finalCallId) || CallForegroundService.isCallActive) {
                    return;
                }
            }
            Log.w(TAG, "[INCOMING_CALL] Ringing timed out after 35s for callId=" + finalCallId);
            stopIncomingCall(appCtx, finalCallId, true);
            sendBackendCallRejectOrMiss(appCtx, finalCallId, timeoutSessionId, "miss", "Missed call (timed out)");
        };
        mainHandler.postDelayed(timeoutRunnable, 35000);
    }

    /**
     * Immediately accepts the call from the native layer without waiting for React/WebView to initialize.
     * Starts CallForegroundService immediately, persists metadata to SharedPreferences,
     * updates the backend via async HTTP, and boots MainActivity into the pre-accepted call.
     */
    public synchronized void acceptCall(
            Context context,
            String callId,
            String sessionId,
            String callerId,
            String callerName,
            String callerPhoto,
            String callType,
            String skillName,
            String conversationId
    ) {
        if (!isValidCallId(callId)) {
            return;
        }

        final String finalCallId = callId.trim();
        if (isCallTerminated(finalCallId)) {
            Log.i(TAG, "[INCOMING_CALL] Ignoring acceptCall for already-terminated callId=" + finalCallId);
            stopIncomingCall(context, finalCallId, true);
            return;
        }

        if (CallForegroundService.isCallActive) {
            String activeNativeId = CallForegroundService.getActiveCallId();
            if (!activeNativeId.isEmpty() && !activeNativeId.equals(finalCallId)) {
                Log.w(TAG, "[INCOMING_CALL] Ignoring acceptCall for " + finalCallId + " while active call " + activeNativeId + " is running");
                stopIncomingCall(context, finalCallId, false);
                return;
            }
        }

        final String finalSessionId = sessionId != null ? sessionId : "";
        final String safeName = (callerName != null && !callerName.trim().isEmpty()) ? callerName : "Skill Swap Partner";
        final String safeType = (callType != null && !callType.trim().isEmpty()) ? callType : "video";
        final String safeCallerId = callerId != null ? callerId : "";
        final String safePhoto = callerPhoto != null ? callerPhoto : "";
        final String safeSkill = skillName != null ? skillName : "";
        final String safeConvId = conversationId != null ? conversationId : "";

        Log.i(TAG, "[INCOMING_CALL] Immediate native call acceptance: callId=" + finalCallId + " partner=" + safeName);

        // 1. Immediately stop ringing, vibration, and dismiss notification WITHOUT marking callId as terminated
        stopIncomingCall(context, finalCallId, false);

        // 2. Start CallForegroundService immediately so process is protected and media service is active
        CallForegroundService.startService(context, safeName, safeType, finalSessionId, finalCallId);

        // 3. Persist accepted call to SharedPreferences so React can consume it without blocking on Firestore
        try {
            android.content.SharedPreferences prefs = SafeStorageUtils.getDeviceProtectedSharedPreferences(context, "swapskill_call_prefs");
            if (prefs != null) {
                prefs.edit()
                        .putString("pending_accepted_call_id", finalCallId)
                        .putString("pending_accepted_session_id", finalSessionId)
                        .putString("pending_accepted_caller_id", safeCallerId)
                        .putString("pending_accepted_caller_name", safeName)
                        .putString("pending_accepted_caller_photo", safePhoto)
                        .putString("pending_accepted_call_type", safeType)
                        .putString("pending_accepted_skill_name", safeSkill)
                        .putString("pending_accepted_conversation_id", safeConvId)
                        .putLong("pending_accepted_timestamp", System.currentTimeMillis())
                        .putBoolean("pending_accepted_consumed", false)
                        .apply();
                Log.i(TAG, "[INCOMING_CALL] Saved pre-accepted call state to device-protected SharedPreferences");
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to persist accepted call prefs: " + e.getMessage());
        }

        // 3b. If React bridge is already active in memory and user is unlocked, immediately dispatch callAcceptedNatively
        if (SafeStorageUtils.isUserUnlocked(context)) {
            try {
                com.getcapacitor.JSObject jsObj = new com.getcapacitor.JSObject();
                jsObj.put("callId", finalCallId);
                jsObj.put("sessionId", finalSessionId);
                jsObj.put("callerId", safeCallerId);
                jsObj.put("callerName", safeName);
                jsObj.put("callerPhoto", safePhoto);
                jsObj.put("callType", safeType);
                jsObj.put("skillName", safeSkill);
                jsObj.put("conversationId", safeConvId);
                jsObj.put("alreadyAccepted", true);
                CallForegroundPlugin.notifyCallAcceptedNatively(jsObj);
            } catch (Exception e) {
                Log.d(TAG, "CallForegroundPlugin notifyCallAcceptedNatively non-fatal: " + e.getMessage());
            }
        }

        // 4. Asynchronously notify backend /api/calls/accept in background thread
        new Thread(() -> {
            android.content.SharedPreferences fcmPrefs = SafeStorageUtils.getDeviceProtectedSharedPreferences(context, "swapskill_fcm_prefs");
            String customBackend = fcmPrefs != null ? fcmPrefs.getString("backend_api_url", null) : null;
            String idToken = fcmPrefs != null ? fcmPrefs.getString("current_id_token", null) : null;
            java.util.List<String> endpoints = new java.util.ArrayList<>();
            if (SwapSkillMessagingService.isAllowedBackendOrigin(customBackend)) {
                endpoints.add(customBackend.trim().replaceAll("/+$", "") + "/api/calls/accept");
            }
            endpoints.add("https://swap-skill1.vercel.app/api/calls/accept");
            endpoints.add("http://127.0.0.1:3000/api/calls/accept");

            for (String endpointUrl : endpoints) {
                if (!SwapSkillMessagingService.isAllowedBackendOrigin(endpointUrl)) continue;
                try {
                    java.net.URL url = new java.net.URL(endpointUrl);
                    java.net.HttpURLConnection conn = (java.net.HttpURLConnection) url.openConnection();
                    conn.setRequestMethod("POST");
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestProperty("Content-Type", "application/json");
                    if (idToken != null && !idToken.trim().isEmpty()) {
                        conn.setRequestProperty("Authorization", "Bearer " + idToken.trim());
                    }
                    conn.setConnectTimeout(4000);
                    conn.setReadTimeout(4000);
                    conn.setDoOutput(true);

                    org.json.JSONObject payload = new org.json.JSONObject();
                    payload.put("callId", finalCallId);
                    payload.put("sessionId", finalSessionId);
                    String jsonPayload = payload.toString();
                    try (java.io.OutputStream os = conn.getOutputStream()) {
                        os.write(jsonPayload.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                    }
                    int responseCode = conn.getResponseCode();
                    Log.d(TAG, "Accept endpoint response code: " + responseCode);
                    conn.disconnect();
                    if (responseCode >= 200 && responseCode < 300) {
                        break;
                    }
                } catch (Exception e) {
                    Log.d(TAG, "Accept endpoint non-fatal: " + e.getMessage());
                }
            }
        }).start();

        // 5. Launch MainActivity with deep link and extras
        try {
            if (!(context instanceof MainActivity)) {
                Intent launchIntent = new Intent(context, MainActivity.class);
                launchIntent.setAction(Intent.ACTION_VIEW);
                Uri callUri = Uri.parse("swapskill://call/" + Uri.encode(finalCallId) +
                        "?sessionId=" + Uri.encode(finalSessionId) +
                        "&autoAccept=true" +
                        "&alreadyAccepted=true" +
                        "&callerId=" + Uri.encode(safeCallerId) +
                        "&callerName=" + Uri.encode(safeName) +
                        "&callerPhoto=" + Uri.encode(safePhoto) +
                        "&callType=" + Uri.encode(safeType) +
                        "&skillName=" + Uri.encode(safeSkill) +
                        "&conversationId=" + Uri.encode(safeConvId));
                launchIntent.setData(callUri);
                launchIntent.putExtra("callId", finalCallId);
                launchIntent.putExtra("sessionId", finalSessionId);
                launchIntent.putExtra("autoAccept", true);
                launchIntent.putExtra("alreadyAccepted", true);
                launchIntent.putExtra("callerId", safeCallerId);
                launchIntent.putExtra("callerName", safeName);
                launchIntent.putExtra("callerPhoto", safePhoto);
                launchIntent.putExtra("callType", safeType);
                launchIntent.putExtra("skillName", safeSkill);
                launchIntent.putExtra("conversationId", safeConvId);
                launchIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                context.startActivity(launchIntent);
                Log.i(TAG, "[INCOMING_CALL] Successfully launched MainActivity with alreadyAccepted=true");
            }
        } catch (Exception e) {
            Log.e(TAG, "Failed to launch MainActivity after accept: " + e.getMessage(), e);
        }
    }

    /**
     * Immediately rejects the call from the native layer.
     */
    public synchronized void rejectCall(Context context, String callId, String sessionId, String reason) {
        if (!isValidCallId(callId)) {
            return;
        }

        final String finalCallId = callId.trim();
        final String finalSessionId = sessionId != null ? sessionId : "";
        final String finalReason = (reason != null && !reason.trim().isEmpty()) ? reason : "Declined by user";

        Log.i(TAG, "[INCOMING_CALL] Immediate native call rejection: callId=" + finalCallId + " reason=" + finalReason);
        stopIncomingCall(context, finalCallId, true);

        if (context != null) {
            try {
                if (CallForegroundPlugin.pendingAcceptedCallCache != null &&
                        finalCallId.equals(CallForegroundPlugin.pendingAcceptedCallCache.getString("callId", ""))) {
                    CallForegroundPlugin.pendingAcceptedCallCache = null;
                }
                android.content.SharedPreferences prefs = SafeStorageUtils.getDeviceProtectedSharedPreferences(context, "swapskill_call_prefs");
                if (prefs != null && finalCallId.equals(prefs.getString("pending_accepted_call_id", null))) {
                    prefs.edit()
                            .putBoolean("pending_accepted_consumed", true)
                            .remove("pending_accepted_call_id")
                            .apply();
                }
            } catch (Exception ignored) {}
        }

        sendBackendCallRejectOrMiss(context, finalCallId, finalSessionId, "reject", finalReason);
    }

    private void sendBackendCallRejectOrMiss(Context context, String finalCallId, String sessionId, String action, String reason) {
        if (context == null || !isValidCallId(finalCallId)) return;
        final Context appCtx = context.getApplicationContext() != null ? context.getApplicationContext() : context;
        new Thread(() -> {
            android.content.SharedPreferences fcmPrefs = SafeStorageUtils.getDeviceProtectedSharedPreferences(appCtx, "swapskill_fcm_prefs");
            String customBackend = fcmPrefs != null ? fcmPrefs.getString("backend_api_url", null) : null;
            String idToken = fcmPrefs != null ? fcmPrefs.getString("current_id_token", null) : null;
            java.util.List<String> endpoints = new java.util.ArrayList<>();
            if (SwapSkillMessagingService.isAllowedBackendOrigin(customBackend)) {
                endpoints.add(customBackend.trim().replaceAll("/+$", "") + "/api/calls/reject");
            }
            endpoints.add("https://swap-skill1.vercel.app/api/calls/reject");
            endpoints.add("http://127.0.0.1:3000/api/calls/reject");

            for (String endpointUrl : endpoints) {
                if (!SwapSkillMessagingService.isAllowedBackendOrigin(endpointUrl)) continue;
                try {
                    java.net.URL url = new java.net.URL(endpointUrl);
                    java.net.HttpURLConnection conn = (java.net.HttpURLConnection) url.openConnection();
                    conn.setRequestMethod("POST");
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestProperty("Content-Type", "application/json");
                    if (idToken != null && !idToken.trim().isEmpty()) {
                        conn.setRequestProperty("Authorization", "Bearer " + idToken.trim());
                    }
                    conn.setConnectTimeout(4000);
                    conn.setReadTimeout(4000);
                    conn.setDoOutput(true);

                    org.json.JSONObject payload = new org.json.JSONObject();
                    payload.put("callId", finalCallId);
                    payload.put("sessionId", sessionId != null ? sessionId : "");
                    payload.put("action", action != null ? action : "reject");
                    payload.put("reason", reason != null ? reason : "Declined by user");
                    String jsonPayload = payload.toString();
                    try (java.io.OutputStream os = conn.getOutputStream()) {
                        os.write(jsonPayload.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                    }
                    int responseCode = conn.getResponseCode();
                    Log.d(TAG, "Reject/Miss (" + action + ") endpoint response code: " + responseCode);
                    conn.disconnect();
                    if (responseCode >= 200 && responseCode < 300) {
                        break;
                    }
                } catch (Exception e) {
                    Log.d(TAG, "Reject/Miss endpoint non-fatal: " + e.getMessage());
                }
            }
        }).start();
    }

    public synchronized void stopIncomingCall() {
        // Unscoped stop without callId is prohibited to avoid silencing newer calls.
    }

    public synchronized void stopIncomingCall(Context context) {
        // Unscoped stop without callId is prohibited to avoid silencing newer calls.
    }

    public synchronized void stopIncomingCall(Context context, String callId) {
        stopIncomingCall(context, callId, false);
    }

    public synchronized void stopIncomingCall(Context context, String callId, boolean markTerminated) {
        if (!isValidCallId(callId)) {
            Log.w(TAG, "[INCOMING_CALL] Ignoring stopIncomingCall without valid callId (" + callId + ")");
            return;
        }
        final String finalCallId = callId.trim();
        if (markTerminated) {
            markCallTerminated(finalCallId);
        } else {
            markCallSuppressed(finalCallId);
        }

        // Always cancel specific call notification and notify matching IncomingCallActivity even if currentCallId differs
        if (context != null) {
            try {
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.cancel(getNotificationIdForCall(finalCallId));
                }
            } catch (Exception ignored) {}

            try {
                Intent cancelBroadcast = new Intent(ACTION_CALL_CANCELLED);
                cancelBroadcast.setPackage(context.getPackageName());
                cancelBroadcast.putExtra("callId", finalCallId);
                context.sendBroadcast(cancelBroadcast);
            } catch (Exception ignored) {}
        }

        // Only silence ringtone, vibration, timeout, and wakeLock if finalCallId matches currentCallId
        if (currentCallId == null || !finalCallId.equals(currentCallId)) {
            return;
        }

        stopRingtone();
        stopVibration();

        Log.i(TAG, "[INCOMING_CALL] Stopping incoming call ringing for callId=" + finalCallId + " markTerminated=" + markTerminated);

        if (timeoutRunnable != null) {
            mainHandler.removeCallbacks(timeoutRunnable);
            timeoutRunnable = null;
        }

        // Release WakeLock
        if (wakeLock != null) {
            try {
                if (wakeLock.isHeld()) {
                    wakeLock.release();
                }
            } catch (Exception ignored) {}
            wakeLock = null;
        }

        // Dismiss notification safely
        if (context != null) {
            try {
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null && activeNotificationId != 0) {
                    nm.cancel(activeNotificationId);
                }
            } catch (Exception ignored) {}
        }
        activeNotificationId = 0;
        isForegroundOnlyRinging = false;
        currentPlaySound = true;
        currentVibrate = true;

        currentCallId = null;
    }

    private boolean isCallAllowedByDnd(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || context == null) {
            return true;
        }
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return true;
            int filter = nm.getCurrentInterruptionFilter();
            if (filter == NotificationManager.INTERRUPTION_FILTER_ALL
                    || filter == NotificationManager.INTERRUPTION_FILTER_UNKNOWN) {
                return true;
            }
            if (filter == NotificationManager.INTERRUPTION_FILTER_NONE
                    || filter == NotificationManager.INTERRUPTION_FILTER_ALARMS) {
                return false;
            }
            if (filter == NotificationManager.INTERRUPTION_FILTER_PRIORITY) {
                NotificationManager.Policy policy = nm.getNotificationPolicy();
                if (policy == null) return false;
                return (policy.priorityCategories & NotificationManager.Policy.PRIORITY_CATEGORY_CALLS) != 0;
            }
        } catch (Exception e) {
            Log.w(TAG, "Could not inspect DND policy: " + e.getMessage());
        }
        return true;
    }

    private boolean shouldPlayRingtoneAudio(Context context) {
        if (!currentPlaySound || context == null) return false;
        try {
            SharedPreferences prefs = SafeStorageUtils.getDeviceProtectedSharedPreferences(context, PREFS_FCM_NAME);
            if (prefs != null && !prefs.getBoolean(PREF_CALL_RINGTONE, true)) {
                return false;
            }
        } catch (Exception ignored) {}

        AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (am != null) {
            if (am.getMode() == AudioManager.MODE_IN_CALL) {
                Log.i(TAG, "[INCOMING_CALL] Ringtone audio muted during active cellular call");
                return false;
            }
            int ringerMode = am.getRingerMode();
            if (ringerMode == AudioManager.RINGER_MODE_SILENT || ringerMode == AudioManager.RINGER_MODE_VIBRATE) {
                Log.i(TAG, "[INCOMING_CALL] Ringtone audio muted by ringer mode=" + ringerMode);
                return false;
            }
            if (am.getStreamVolume(AudioManager.STREAM_RING) <= 0) {
                Log.i(TAG, "[INCOMING_CALL] Ringtone audio muted because STREAM_RING volume is 0");
                return false;
            }
        }
        if (!isCallAllowedByDnd(context)) {
            Log.i(TAG, "[INCOMING_CALL] Ringtone audio muted by Do Not Disturb filter");
            return false;
        }
        return true;
    }

    private boolean shouldVibrateForCall(Context context) {
        if (!currentVibrate || context == null) return false;
        try {
            SharedPreferences prefs = SafeStorageUtils.getDeviceProtectedSharedPreferences(context, PREFS_FCM_NAME);
            if (prefs != null && !prefs.getBoolean(PREF_VIBRATION_FEEDBACK, true)) {
                return false;
            }
        } catch (Exception ignored) {}

        AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        int ringerMode = am != null ? am.getRingerMode() : AudioManager.RINGER_MODE_NORMAL;
        if (ringerMode == AudioManager.RINGER_MODE_SILENT) {
            Log.i(TAG, "[INCOMING_CALL] Vibration suppressed in RINGER_MODE_SILENT");
            return false;
        }
        if (!isCallAllowedByDnd(context)) {
            Log.i(TAG, "[INCOMING_CALL] Vibration suppressed by Do Not Disturb filter");
            return false;
        }
        if (ringerMode == AudioManager.RINGER_MODE_NORMAL) {
            int ringVibIntensity = -1;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                try {
                    ringVibIntensity = Settings.System.getInt(
                            context.getContentResolver(),
                            "ring_vibration_intensity",
                            -1
                    );
                    if (ringVibIntensity == 0) {
                        Log.i(TAG, "[INCOMING_CALL] Vibration disabled by system ring_vibration_intensity=0");
                        return false;
                    }
                } catch (Exception ignored) {}
            }
            if (ringVibIntensity < 0) {
                try {
                    @SuppressWarnings("deprecation")
                    int vibrateWhenRinging = Settings.System.getInt(
                            context.getContentResolver(),
                            Settings.System.VIBRATE_WHEN_RINGING,
                            1
                    );
                    if (vibrateWhenRinging == 0) {
                        Log.i(TAG, "[INCOMING_CALL] Vibration disabled by system VIBRATE_WHEN_RINGING setting");
                        return false;
                    }
                } catch (Exception ignored) {}
            }
        }
        return true;
    }

    private boolean requestRingtoneAudioFocus(Context context) {
        audioManager = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audioManager == null) return true;

        if (audioFocusChangeListener == null) {
            audioFocusChangeListener = focusChange -> {
                synchronized (IncomingCallManager.this) {
                    if (currentCallId == null) return;
                    if (focusChange == AudioManager.AUDIOFOCUS_LOSS) {
                        Log.i(TAG, "[INCOMING_CALL] Audio focus lost permanently; stopping ringtone audio");
                        pausedForTransientFocusLoss = false;
                        stopRingtone();
                    } else if (focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                        if (mediaPlayer != null) {
                            try {
                                if (mediaPlayer.isPlaying()) {
                                    mediaPlayer.pause();
                                    pausedForTransientFocusLoss = true;
                                }
                            } catch (Exception ignored) {}
                        }
                    } else if (focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
                        if (mediaPlayer != null) {
                            try {
                                mediaPlayer.setVolume(0.35f, 0.35f);
                            } catch (Exception ignored) {}
                        }
                    } else if (focusChange == AudioManager.AUDIOFOCUS_GAIN) {
                        if (mediaPlayer != null && currentPlaySound) {
                            try {
                                mediaPlayer.setVolume(1.0f, 1.0f);
                                if (pausedForTransientFocusLoss && !mediaPlayer.isPlaying()) {
                                    mediaPlayer.start();
                                }
                            } catch (Exception ignored) {}
                        }
                        pausedForTransientFocusLoss = false;
                    }
                }
            };
        }

        int result;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
            audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(false)
                    .setWillPauseWhenDucked(false)
                    .setOnAudioFocusChangeListener(audioFocusChangeListener, mainHandler)
                    .build();
            result = audioManager.requestAudioFocus(audioFocusRequest);
        } else {
            @SuppressWarnings("deprecation")
            int legacyResult = audioManager.requestAudioFocus(
                    audioFocusChangeListener,
                    AudioManager.STREAM_RING,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
            );
            result = legacyResult;
        }
        hasAudioFocus = (result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED);
        pausedForTransientFocusLoss = false;
        return hasAudioFocus;
    }

    private void abandonRingtoneAudioFocus() {
        if (audioManager != null && hasAudioFocus) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && audioFocusRequest != null) {
                    audioManager.abandonAudioFocusRequest(audioFocusRequest);
                } else if (audioFocusChangeListener != null) {
                    @SuppressWarnings("deprecation")
                    int ignored = audioManager.abandonAudioFocus(audioFocusChangeListener);
                }
            } catch (Exception ignored) {}
        }
        hasAudioFocus = false;
        audioFocusRequest = null;
        pausedForTransientFocusLoss = false;
    }

    private void startRingtone(Context context) {
        try {
            stopRingtone();
            Context appCtx = context.getApplicationContext() != null ? context.getApplicationContext() : context;
            if (!shouldPlayRingtoneAudio(appCtx)) {
                return;
            }
            if (!requestRingtoneAudioFocus(appCtx)) {
                Log.w(TAG, "[INCOMING_CALL] Audio focus not granted immediately; continuing ringtone playback on ringtone stream");
            }

            AssetFileDescriptor afd = null;
            try {
                mediaPlayer = new MediaPlayer();
                try {
                    mediaPlayer.setWakeMode(appCtx, PowerManager.PARTIAL_WAKE_LOCK);
                } catch (Exception ignored) {}
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    AudioAttributes attrs = new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build();
                    mediaPlayer.setAudioAttributes(attrs);
                } else {
                    @SuppressWarnings("deprecation")
                    int streamType = AudioManager.STREAM_RING;
                    mediaPlayer.setAudioStreamType(streamType);
                }
                afd = appCtx.getResources().openRawResourceFd(R.raw.swapskill_incoming_call);
                if (afd != null) {
                    mediaPlayer.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
                } else {
                    Uri localUri = Uri.parse("android.resource://" + appCtx.getPackageName() + "/" + R.raw.swapskill_incoming_call);
                    mediaPlayer.setDataSource(appCtx, localUri);
                }
                mediaPlayer.setLooping(true);
                mediaPlayer.setVolume(1.0f, 1.0f);
                mediaPlayer.setOnCompletionListener(mp -> {
                    synchronized (IncomingCallManager.this) {
                        if (mp == mediaPlayer && currentCallId != null && currentPlaySound && !pausedForTransientFocusLoss) {
                            try {
                                mp.seekTo(0);
                                mp.start();
                            } catch (Exception loopErr) {
                                Log.w(TAG, "Ringtone completion loop restart non-fatal: " + loopErr.getMessage());
                            }
                        }
                    }
                });
                mediaPlayer.setOnErrorListener((mp, what, extra) -> {
                    Log.w(TAG, "MediaPlayer error what=" + what + " extra=" + extra);
                    synchronized (IncomingCallManager.this) {
                        if (mp == mediaPlayer) {
                            stopRingtone();
                        }
                    }
                    return true;
                });
                mediaPlayer.prepare();
                mediaPlayer.start();
            } catch (Exception primaryErr) {
                Log.w(TAG, "Local SwapSkill MediaPlayer ringtone failed: " + primaryErr.getMessage());
                stopRingtone();
            } finally {
                if (afd != null) {
                    try {
                        afd.close();
                    } catch (Exception ignored) {}
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Could not play ringtone: " + e.getMessage());
            stopRingtone();
        }
    }

    private void stopRingtone() {
        pausedForTransientFocusLoss = false;
        if (mediaPlayer != null) {
            try {
                if (mediaPlayer.isPlaying()) {
                    mediaPlayer.stop();
                }
            } catch (Exception ignored) {}
            try {
                mediaPlayer.reset();
            } catch (Exception ignored) {}
            try {
                mediaPlayer.release();
            } catch (Exception ignored) {}
            mediaPlayer = null;
        }
        abandonRingtoneAudioFocus();
    }

    private Vibrator resolveVibrator(Context context) {
        if (context == null) return null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager vm = (VibratorManager) context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            if (vm != null) {
                Vibrator v = vm.getDefaultVibrator();
                if (v != null && v.hasVibrator()) {
                    return v;
                }
            }
        }
        @SuppressWarnings("deprecation")
        Vibrator legacy = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
        return legacy;
    }

    private void startVibration(Context context) {
        try {
            stopVibration();
            Context appCtx = context.getApplicationContext() != null ? context.getApplicationContext() : context;
            if (!shouldVibrateForCall(appCtx)) {
                return;
            }
            vibrator = resolveVibrator(appCtx);
            if (vibrator != null && vibrator.hasVibrator()) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    VibrationEffect effect = VibrationEffect.createWaveform(RINGTONE_VIBRATION_PATTERN, 0);
                    VibrationAttributes vibAttrs = new VibrationAttributes.Builder()
                            .setUsage(VibrationAttributes.USAGE_RINGTONE)
                            .build();
                    vibrator.vibrate(effect, vibAttrs);
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    VibrationEffect effect = VibrationEffect.createWaveform(RINGTONE_VIBRATION_PATTERN, 0);
                    AudioAttributes audioAttrs = new AudioAttributes.Builder()
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .build();
                    @SuppressWarnings("deprecation")
                    boolean useAudioAttrs = true;
                    if (useAudioAttrs) {
                        vibrator.vibrate(effect, audioAttrs);
                    }
                } else {
                    @SuppressWarnings("deprecation")
                    long[] legacyPattern = RINGTONE_VIBRATION_PATTERN;
                    vibrator.vibrate(legacyPattern, 0);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Vibration failed: " + e.getMessage());
        }
    }

    private void stopVibration() {
        if (vibrator != null) {
            try {
                vibrator.cancel();
            } catch (Exception ignored) {}
            vibrator = null;
        }
    }

    private void createCallsChannel(Context context) {
        ensureIncomingCallsChannel(context);
    }

    public static synchronized void ensureIncomingCallsChannel(Context context) {
        if (context != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                try {
                    if (nm.getNotificationChannel(LEGACY_CALL_CHANNEL_ID) != null) {
                        nm.deleteNotificationChannel(LEGACY_CALL_CHANNEL_ID);
                    }
                } catch (Exception ignored) {}
                try {
                    if (nm.getNotificationChannel(LEGACY_ALERT_CHANNEL_ID) != null) {
                        nm.deleteNotificationChannel(LEGACY_ALERT_CHANNEL_ID);
                    }
                } catch (Exception ignored) {}

                NotificationChannel existingAlert = nm.getNotificationChannel(INCOMING_ALERT_CHANNEL_ID);
                if (existingAlert != null && (existingAlert.getImportance() < NotificationManager.IMPORTANCE_HIGH
                        || existingAlert.getSound() != null
                        || existingAlert.shouldVibrate())) {
                    try {
                        nm.deleteNotificationChannel(INCOMING_ALERT_CHANNEL_ID);
                    } catch (Exception ignored) {}
                }
                if (nm.getNotificationChannel(INCOMING_ALERT_CHANNEL_ID) == null) {
                    NotificationChannel alertChannel = new NotificationChannel(
                            INCOMING_ALERT_CHANNEL_ID,
                            "Incoming Call Alerts",
                            NotificationManager.IMPORTANCE_HIGH
                    );
                    alertChannel.setDescription("Full-screen and heads-up incoming SwapSkill call notifications");
                    alertChannel.enableVibration(false);
                    alertChannel.setSound(null, null);
                    alertChannel.enableLights(true);
                    alertChannel.setLightColor(0xFF10B981);
                    alertChannel.setShowBadge(true);
                    alertChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                    alertChannel.setBypassDnd(true);
                    nm.createNotificationChannel(alertChannel);
                }
            }
        }
    }
}