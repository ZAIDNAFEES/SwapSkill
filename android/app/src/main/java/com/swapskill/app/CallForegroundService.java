package com.swapskill.app;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

/**
 * Native Android Foreground Service for SwapSkill Live Swap Calls.
 * Keeps WebRTC media audio, microphone, and network sockets alive across
 * Home, app switching, and screen lock.
 */
public class CallForegroundService extends Service {

    public static final String ACTION_START_CALL = "com.swapskill.app.ACTION_START_CALL";
    public static final String ACTION_STOP_CALL = "com.swapskill.app.ACTION_STOP_CALL";
    public static final String ACTION_START_SCREEN_SHARE = "com.swapskill.app.ACTION_START_SCREEN_SHARE";
    public static final String ACTION_STOP_SCREEN_SHARE = "com.swapskill.app.ACTION_STOP_SCREEN_SHARE";
    public static final String CHANNEL_ID = "swapskill_ongoing_calls";
    public static final int NOTIFICATION_ID = 88201;

    public static volatile boolean isCallActive = false;
    public static volatile boolean isScreenSharingActive = false;
    public static volatile CallForegroundService instance = null;
    private static volatile String activePartnerName = "Skill Swap Partner";
    private static volatile String activeSessionId = "";
    private static volatile String activeCallId = "";

    private PowerManager.WakeLock wakeLock;
    private String currentCallType = "video";

    public static String getActiveCallId() {
        return activeCallId != null ? activeCallId.trim() : "";
    }

    public static boolean hasActiveCallId() {
        return IncomingCallManager.isValidCallId(activeCallId);
    }

    public static boolean isActuallyCallActive() {
        if (!isCallActive) {
            return false;
        }
        if (instance != null && hasActiveCallId()) {
            return true;
        }
        if (instance == null && !hasActiveCallId()) {
            isCallActive = false;
            isScreenSharingActive = false;
            return false;
        }
        return true;
    }

    public static void startService(Context context, String partnerName, String callType, String sessionId, String callId) {
        if (context == null || !IncomingCallManager.isValidCallId(callId)) return;
        if (IncomingCallManager.getInstance(context).isCallTerminated(callId)) {
            android.util.Log.w("CallForegroundService", "[CALL_LIFECYCLE] Refusing startService for already-terminated callId=" + callId);
            return;
        }
        try {
            Intent intent = new Intent(context, CallForegroundService.class);
            intent.setAction(ACTION_START_CALL);
            intent.putExtra("partnerName", partnerName);
            intent.putExtra("callType", callType);
            intent.putExtra("sessionId", sessionId);
            intent.putExtra("callId", callId);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
        } catch (Exception e) {
            android.util.Log.e("CallForegroundService", "[CALL_LIFECYCLE] Failed to start service: " + e.getMessage(), e);
        }
    }

    public static void setScreenShareState(Context context, boolean isSharing) {
        setScreenShareState(context, isSharing, activeCallId);
    }

    public static void setScreenShareState(Context context, boolean isSharing, @Nullable String callId) {
        if (context == null) return;

        // Strict active-call validation: if no call is active or service instance is stopped, NEVER dispatch screen-share intents
        // to prevent recreating notification 88201 or throwing ForegroundServiceDidNotStartInTimeException after call has ended!
        if (!isCallActive || instance == null) {
            android.util.Log.w("CallForegroundService", "[CALL_LIFECYCLE] setScreenShareState rejected at API boundary (no active call): isSharing=" + isSharing + ", targetCallId=" + callId + ", isCallActive=" + isCallActive + ", instance=" + instance);
            return;
        }

        // Strict callId matching: if intent is for an older/different call, reject purely without touching current call
        if (activeCallId != null && !activeCallId.trim().isEmpty()) {
            if (callId == null || callId.trim().isEmpty() || !activeCallId.trim().equalsIgnoreCase(callId.trim())) {
                android.util.Log.w("CallForegroundService", "[CALL_LIFECYCLE] setScreenShareState rejected at API boundary (callId mismatch): target=" + callId + ", active=" + activeCallId);
                return;
            }
        }

        try {
            Intent intent = new Intent(context, CallForegroundService.class);
            intent.setAction(isSharing ? ACTION_START_SCREEN_SHARE : ACTION_STOP_SCREEN_SHARE);
            if (callId != null && !callId.trim().isEmpty()) {
                intent.putExtra("callId", callId.trim());
            } else if (activeCallId != null && !activeCallId.trim().isEmpty()) {
                intent.putExtra("callId", activeCallId.trim());
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
        } catch (Exception e) {
            android.util.Log.e("CallForegroundService", "[CALL_LIFECYCLE] Failed to update screen share state: " + e.getMessage(), e);
        }
    }

    /**
     * Synchronously promotes an active CallForegroundService to include FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
     * immediately before MediaProjectionManager.getMediaProjection() is invoked (required on Android 14+ / API 34+).
     */
    public static void promoteForScreenShareImmediate(Context context) {
        if (context == null) return;
        if (isCallActive && instance != null && hasActiveCallId()) {
            try {
                isScreenSharingActive = true;
                Notification notification = instance.buildForegroundNotification(
                        activePartnerName,
                        "Screen Sharing",
                        activeSessionId,
                        activeCallId,
                        instance.currentCallType
                );
                instance.applyForegroundServiceTypes(notification);
                android.util.Log.i("CallForegroundService", "[CALL_LIFECYCLE] Synchronously promoted foreground service for MediaProjection");
                return;
            } catch (Throwable t) {
                android.util.Log.w("CallForegroundService", "[CALL_LIFECYCLE] Synchronous screen share promotion failed, falling back to intent: " + t.getMessage());
            }
        }
        setScreenShareState(context, true);
    }

    public static synchronized String terminateNativeCall(Context context, @Nullable String callId, String reason) {
        android.util.Log.i("CallForegroundService", "[CALL_LIFECYCLE] Centralized terminateNativeCall invoked: reason=" + reason + ", targetCallId=" + callId + ", activeCallId=" + activeCallId);

        if (!IncomingCallManager.isValidCallId(callId)) {
            android.util.Log.w("CallForegroundService", "[CALL_LIFECYCLE] terminateNativeCall ignored: missing or invalid callId (" + callId + ") for reason=" + reason);
            return "";
        }
        final String targetCallId = callId.trim();

        // Strict callId matching: if an active call exists with a different callId,
        // NEVER kill the newer active call. Only clean up the older targetCallId's ringing state.
        if (hasActiveCallId() && !activeCallId.trim().equals(targetCallId)) {
            android.util.Log.w("CallForegroundService", "[CALL_LIFECYCLE] terminateNativeCall scoped away from activeCallId=" + activeCallId + " (only clearing target callId=" + targetCallId + ")");
            if (context != null) {
                try {
                    IncomingCallManager.getInstance(context).stopIncomingCall(context, targetCallId, true);
                } catch (Exception e) {
                    android.util.Log.w("CallForegroundService", "Failed stopping incoming call for other targetCallId: " + e.getMessage());
                }
            }
            return "";
        }

        final String previousActiveCallId = activeCallId;
        final String resolvedCallId = targetCallId;

        // Clear native active call state FIRST (before stopping foreground service or screen capture)
        // so stale/asynchronous MediaProjection callbacks cannot call setScreenShareState() -> startForegroundService().
        isCallActive = false;
        isScreenSharingActive = false;
        activeCallId = "";
        activeSessionId = "";
        activePartnerName = "Skill Swap Partner";

        // 1. Immediately dismiss matching incoming ringing, vibration, and alert notifications (and mark terminated)
        if (context != null) {
            try {
                IncomingCallManager.getInstance(context).stopIncomingCall(context, resolvedCallId, true);
            } catch (Exception e) {
                android.util.Log.w("CallForegroundService", "terminateNativeCall stopIncomingCall failed: " + e.getMessage());
            }
        }

        // 2. Stop running foreground service instance
        if (instance != null) {
            try {
                instance.releaseWakeLock();
            } catch (Exception e) {
                android.util.Log.w("CallForegroundService", "terminateNativeCall releaseWakeLock failed: " + e.getMessage());
            }

            try {
                instance.stopForeground(true);
            } catch (Exception e) {
                android.util.Log.w("CallForegroundService", "terminateNativeCall stopForeground(true) failed: " + e.getMessage());
            }

            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    instance.stopForeground(STOP_FOREGROUND_REMOVE);
                }
            } catch (Exception e) {
                android.util.Log.w("CallForegroundService", "terminateNativeCall STOP_FOREGROUND_REMOVE failed: " + e.getMessage());
            }

            try {
                instance.stopSelf();
            } catch (Exception e) {
                android.util.Log.w("CallForegroundService", "terminateNativeCall stopSelf failed: " + e.getMessage());
            }

            instance = null;
        }

        // 3. Stop service intent via Context
        if (context != null) {
            try {
                Intent intent = new Intent(context, CallForegroundService.class);
                context.stopService(intent);
            } catch (Exception e) {
                android.util.Log.w("CallForegroundService", "terminateNativeCall stopService failed: " + e.getMessage());
            }
        }

        // 4. Force cancel ongoing foreground notification ID 88201 and exact call notification IDs (never cancel unrelated 1001 chat IDs)
        if (context != null) {
            try {
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.cancel(NOTIFICATION_ID);
                    nm.cancel(IncomingCallManager.getNotificationIdForCall(resolvedCallId));
                    if (IncomingCallManager.isValidCallId(previousActiveCallId)) {
                        nm.cancel(IncomingCallManager.getNotificationIdForCall(previousActiveCallId));
                    }
                }
            } catch (Exception e) {
                android.util.Log.w("CallForegroundService", "terminateNativeCall notification cancel failed: " + e.getMessage());
            }
        }

        // 5. Stop screen capture WITHOUT dispatching setScreenShareState(false) -> startForegroundService()
        if (context != null) {
            try {
                AndroidScreenShareManager.getInstance().stopCapture(context, false);
            } catch (Exception e) {
                android.util.Log.w("CallForegroundService", "terminateNativeCall stopCapture failed: " + e.getMessage());
            }
        }

        // 6. Reset audio routing back to normal
        if (context != null) {
            try {
                AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
                if (am != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        am.clearCommunicationDevice();
                    }
                    am.setSpeakerphoneOn(false);
                    am.setMode(AudioManager.MODE_NORMAL);
                }
            } catch (Exception e) {
                android.util.Log.w("CallForegroundService", "terminateNativeCall audio reset failed: " + e.getMessage());
            }
        }

        // 7. Reset PiP state
        try {
            if (context instanceof MainActivity) {
                final MainActivity mainActivity = (MainActivity) context;
                mainActivity.runOnUiThread(() -> mainActivity.updatePipState(false));
            } else if (CallForegroundPlugin.instance != null && CallForegroundPlugin.instance.getActivity() instanceof MainActivity) {
                final MainActivity mainActivity = (MainActivity) CallForegroundPlugin.instance.getActivity();
                mainActivity.runOnUiThread(() -> mainActivity.updatePipState(false));
            }
        } catch (Exception e) {
            android.util.Log.w("CallForegroundService", "terminateNativeCall reset PiP failed: " + e.getMessage());
        }

        return resolvedCallId;
    }

    public static void stopService(Context context) {
        if (hasActiveCallId()) {
            terminateNativeCall(context, activeCallId, "CallForegroundService.stopService");
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_STOP_CALL.equals(action)) {
            String callId = intent.getStringExtra("callId");
            boolean fromNotification = intent.getBooleanExtra("fromNotificationButton", false);
            if (!IncomingCallManager.isValidCallId(callId) && fromNotification && hasActiveCallId()) {
                callId = activeCallId;
            }
            String stoppedCallId = terminateNativeCall(this, callId, fromNotification ? "ACTION_STOP_CALL_NOTIFICATION" : "ACTION_STOP_CALL");
            if (fromNotification && IncomingCallManager.isValidCallId(stoppedCallId)) {
                CallForegroundPlugin.notifyCallEndedByNotification(stoppedCallId);
            }
            return START_NOT_STICKY;
        }

        if (ACTION_START_SCREEN_SHARE.equals(action) || ACTION_STOP_SCREEN_SHARE.equals(action)) {
            String targetCallId = intent.getStringExtra("callId");

            // 1. Strict active-call validation: If no call is currently active or service is stopping,
            // fulfill foreground contract briefly if Android started via startForegroundService() and immediately remove + stopSelf()
            // so ForegroundServiceDidNotStartInTimeException can never be thrown and no orphaned notification appears.
            if (!isCallActive || instance == null) {
                android.util.Log.w("CallForegroundService", "[CALL_LIFECYCLE] Stale screen-share intent rejected (no active call): action=" + action + ", targetCallId=" + targetCallId + ", isCallActive=" + isCallActive + ", instance=" + instance);
                try {
                    Notification cleanupNotification = buildForegroundNotification("Skill Swap Partner", "Call Ended", "", "", currentCallType);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                        startForeground(NOTIFICATION_ID, cleanupNotification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        startForeground(NOTIFICATION_ID, cleanupNotification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
                    } else {
                        startForeground(NOTIFICATION_ID, cleanupNotification);
                    }
                } catch (Throwable t) {
                    android.util.Log.w("CallForegroundService", "Stale screen-share startForeground failed: " + t.getMessage());
                }
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                        stopForeground(STOP_FOREGROUND_REMOVE);
                    } else {
                        stopForeground(true);
                    }
                    NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                    if (nm != null) {
                        nm.cancel(NOTIFICATION_ID);
                    }
                } catch (Exception e) {
                    android.util.Log.w("CallForegroundService", "Stale screen-share cleanup failed: " + e.getMessage());
                }
                instance = null;
                stopSelf();
                return START_NOT_STICKY;
            }

            // 2. Strict callId validation: If a call IS active, but intent is from a previous/different call,
            // reject purely without touching the new call!
            // - DO NOT cancel notification 88201
            // - DO NOT call stopForeground()
            // - DO NOT call stopSelf()
            // - DO NOT touch the new call's isScreenSharingActive state!
            boolean hasActiveCallId = activeCallId != null && !activeCallId.trim().isEmpty();
            boolean hasTargetCallId = targetCallId != null && !targetCallId.trim().isEmpty();
            boolean isCallIdMatch = hasActiveCallId && hasTargetCallId && activeCallId.trim().equalsIgnoreCase(targetCallId.trim());

            if (!isCallIdMatch) {
                android.util.Log.w("CallForegroundService", "[CALL_LIFECYCLE] Stale screen-share intent rejected during active call (callId mismatch): target=" + targetCallId + ", active=" + activeCallId + ", action=" + action + " (active call unharmed)");
                return START_NOT_STICKY;
            }

            boolean isSharing = ACTION_START_SCREEN_SHARE.equals(action);
            isScreenSharingActive = isSharing;
            android.util.Log.i("CallForegroundService", "[CALL_LIFECYCLE] FOREGROUND_SERVICE_SCREEN_SHARE: state updated to isSharing=" + isSharing + " for callId=" + activeCallId);

            String statusText = isSharing ? "Screen Sharing" : ("audio".equalsIgnoreCase(currentCallType) ? "Voice Call" : "Live Video Call");
            Notification notification = buildForegroundNotification(activePartnerName, statusText, activeSessionId, activeCallId, currentCallType);
            applyForegroundServiceTypes(notification);
            return START_NOT_STICKY;
        }

        if (ACTION_START_CALL.equals(action)) {
            String callId = intent.getStringExtra("callId");
            if (!IncomingCallManager.isValidCallId(callId) || IncomingCallManager.getInstance(this).isCallTerminated(callId)) {
                android.util.Log.w("CallForegroundService", "[CALL_LIFECYCLE] Rejecting ACTION_START_CALL for invalid or terminated callId=" + callId);
                if (!isCallActive || !hasActiveCallId()) {
                    try {
                        Notification cleanupNotification = buildForegroundNotification("Skill Swap Partner", "Call Ended", "", "", currentCallType);
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                            startForeground(NOTIFICATION_ID, cleanupNotification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            startForeground(NOTIFICATION_ID, cleanupNotification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
                        } else {
                            startForeground(NOTIFICATION_ID, cleanupNotification);
                        }
                    } catch (Throwable t) {
                        android.util.Log.w("CallForegroundService", "Terminated ACTION_START_CALL startForeground failed: " + t.getMessage());
                    }
                    try {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                            stopForeground(STOP_FOREGROUND_REMOVE);
                        } else {
                            stopForeground(true);
                        }
                        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                        if (nm != null) {
                            nm.cancel(NOTIFICATION_ID);
                        }
                    } catch (Exception e) {
                        android.util.Log.w("CallForegroundService", "Terminated ACTION_START_CALL cleanup failed: " + e.getMessage());
                    }
                    instance = null;
                    stopSelf();
                }
                return START_NOT_STICKY;
            }

            final String cleanCallId = callId.trim();
            if (!cleanCallId.equals(activeCallId)) {
                isScreenSharingActive = false;
            }
            isCallActive = true;
            String partnerName = intent.getStringExtra("partnerName");
            if (partnerName == null || partnerName.trim().isEmpty()) {
                partnerName = "Skill Swap Partner";
            }
            activePartnerName = partnerName;
            String callType = intent.getStringExtra("callType");
            if (callType == null || callType.trim().isEmpty()) {
                callType = "video";
            }
            this.currentCallType = callType;
            String typeStr = "audio".equalsIgnoreCase(callType) ? "Voice Call" : "Live Video Call";
            String sessionId = intent.getStringExtra("sessionId");
            if (sessionId != null) activeSessionId = sessionId;
            activeCallId = cleanCallId;

            android.util.Log.i("CallForegroundService", "[CALL_LIFECYCLE] FOREGROUND_SERVICE_START: Starting active call service for " + partnerName + " (" + typeStr + ") callId=" + cleanCallId);

            // Stop ringing cleanly without marking call terminated
            IncomingCallManager.getInstance(this).stopIncomingCall(this, cleanCallId, false);

            // Acquire partial wake lock to prevent CPU sleep during active call
            acquireWakeLock();

            // Build foreground notification
            Notification notification = buildForegroundNotification(partnerName, typeStr, sessionId, cleanCallId, callType);
            applyForegroundServiceTypes(notification);

            return START_NOT_STICKY;
        }

        return START_NOT_STICKY;
    }

    private void applyForegroundServiceTypes(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                boolean hasMicPerm = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
                boolean hasCamPerm = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;

                int serviceType = 0;
                if (hasMicPerm) {
                    serviceType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
                }
                if (!"audio".equalsIgnoreCase(currentCallType) && hasCamPerm) {
                    serviceType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
                }
                if (isScreenSharingActive) {
                    serviceType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION;
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                    serviceType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK;
                }
                if (serviceType == 0) {
                    serviceType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
                            ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                            : ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
                }
                android.util.Log.d("CallForegroundService", "[CALL_LIFECYCLE] FOREGROUND_SERVICE_TYPE: " + serviceType);
                startForeground(NOTIFICATION_ID, notification, serviceType);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Throwable t) {
            android.util.Log.w("CallForegroundService", "[CALL_LIFECYCLE] Typed startForeground failed, applying safe fallback: " + t.getMessage());
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                    startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
                } else {
                    startForeground(NOTIFICATION_ID, notification);
                }
            } catch (Throwable fallbackErr) {
                android.util.Log.e("CallForegroundService", "[CALL_LIFECYCLE] Secondary fallback startForeground: " + fallbackErr.getMessage());
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
                    } else {
                        startForeground(NOTIFICATION_ID, notification);
                    }
                } catch (Throwable innerErr) {
                    android.util.Log.w("CallForegroundService", "Tertiary fallback startForeground failed: " + innerErr.getMessage());
                }
            }
        }
    }

    private Notification buildForegroundNotification(String partnerName, String typeStr, String sessionId, String callId, String callType) {
        // Pending intent to return to MainActivity / active call screen
        Intent returnIntent = new Intent(this, MainActivity.class);
        returnIntent.setAction(Intent.ACTION_VIEW);
        returnIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (sessionId != null && !sessionId.isEmpty()) {
            returnIntent.putExtra("sessionId", sessionId);
        }
        if (callId != null && !callId.isEmpty()) {
            returnIntent.putExtra("callId", callId);
        }

        int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentPendingIntent = PendingIntent.getActivity(this, 0, returnIntent, pendingFlags);

        // Pending intent to end call
        Intent stopIntent = new Intent(this, CallForegroundService.class);
        stopIntent.setAction(ACTION_STOP_CALL);
        stopIntent.putExtra("fromNotificationButton", true);
        if (callId != null && !callId.isEmpty()) {
            stopIntent.putExtra("callId", callId);
        } else if (activeCallId != null && !activeCallId.isEmpty()) {
            stopIntent.putExtra("callId", activeCallId);
        }
        PendingIntent stopPendingIntent = PendingIntent.getService(this, 1, stopIntent, pendingFlags);

        String effectiveCallType = callType != null ? callType : this.currentCallType;

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_phone_call)
                .setContentTitle("SwapSkill: In Call with " + partnerName)
                .setContentText("Active " + typeStr + " · Audio & Mic streaming")
                .setSubText("audio".equalsIgnoreCase(effectiveCallType) ? "Voice Call" : "Video Call")
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setOngoing(true)
                .setSilent(true)
                .setContentIntent(contentPendingIntent)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "End Call", stopPendingIntent);

        return builder.build();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) {
                NotificationChannel channel = new NotificationChannel(
                        CHANNEL_ID,
                        "Ongoing Live Swap Calls",
                        NotificationManager.IMPORTANCE_LOW
                );
                channel.setDescription("Ongoing audio and video call status for SwapSkill sessions");
                channel.enableVibration(false);
                channel.setSound(null, null);
                channel.setShowBadge(false);
                channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                manager.createNotificationChannel(channel);
            }
        }
    }

    private void acquireWakeLock() {
        if (wakeLock == null) {
            try {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SwapSkill:CallForegroundWakeLock");
                    wakeLock.acquire(120 * 60 * 1000L); // Max 2 hours safety limit
                    android.util.Log.i("CallForegroundService", "[CALL_LIFECYCLE] WAKELOCK_ACQUIRED: Held PARTIAL_WAKE_LOCK for WebRTC background calling");
                }
            } catch (Exception e) {
                android.util.Log.w("CallForegroundService", "[CALL_LIFECYCLE] Failed to acquire wake lock: " + e.getMessage());
            }
        }
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
                android.util.Log.i("CallForegroundService", "[CALL_LIFECYCLE] WAKELOCK_RELEASED: Released wake lock");
            } catch (Exception e) {
                android.util.Log.w("CallForegroundService", "Failed releasing wake lock: " + e.getMessage());
            }
            wakeLock = null;
        }
    }

    public void stopForegroundService() {
        if (hasActiveCallId()) {
            terminateNativeCall(this, activeCallId, "stopForegroundService");
        }
    }

    @Override
    public void onDestroy() {
        if (hasActiveCallId()) {
            terminateNativeCall(this, activeCallId, "onDestroy");
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
