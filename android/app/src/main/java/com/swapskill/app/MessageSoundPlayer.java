package com.swapskill.app;

import android.app.NotificationManager;
import android.content.Context;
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
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.util.Log;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Plays the local SwapSkill message notification WAV (R.raw.swapskill_message)
 * and a short, gentle vibration in foreground when a genuine new message arrives
 * for a conversation not currently open on screen.
 * Isolated from IncomingCallManager so call ringtone and call vibration are never disrupted.
 */
public final class MessageSoundPlayer {

    private static final String TAG = "MessageSoundPlayer";
    private static final String PREFS_NAME = "swapskill_fcm_prefs";
    private static final String PREF_CHAT_SOUNDS = "pref_chat_sounds";
    private static final String PREF_VIBRATION_FEEDBACK = "pref_vibration_feedback";

    // Short, gentle double pulse for chat messages (non-looping)
    public static final long[] MESSAGE_VIBRATION_PATTERN = new long[]{0L, 120L, 60L, 120L};
    private static final long DEDUPE_WINDOW_MS = 15_000L;
    private static final long NO_KEY_THROTTLE_MS = 600L;

    private static final Object LOCK = new Object();
    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static final Map<String, Long> RECENT_PLAYED_KEYS = new LinkedHashMap<>();

    private static MediaPlayer activePlayer;
    private static AudioManager activeAudioManager;
    private static AudioFocusRequest activeFocusRequest;
    private static AudioManager.OnAudioFocusChangeListener activeFocusListener;
    private static boolean hasAudioFocus = false;
    private static long lastUnkeyedPlayMs = 0L;

    private MessageSoundPlayer() {}

    public static boolean playForegroundMessageAlert(
            Context context,
            String dedupeKey,
            boolean playSound,
            boolean vibrate
    ) {
        if (context == null) return false;
        final Context appCtx = context.getApplicationContext() != null ? context.getApplicationContext() : context;

        // Never interrupt an active call or ringing incoming call
        if (CallForegroundService.isActuallyCallActive() || IncomingCallManager.getInstance(appCtx).isRinging()) {
            Log.d(TAG, "[CHAT_SOUND] Skipping message alert because a call is active or ringing.");
            return false;
        }

        final String cleanKey = dedupeKey != null ? dedupeKey.trim() : "";
        final long nowMs = System.currentTimeMillis();

        synchronized (LOCK) {
            if (!cleanKey.isEmpty()) {
                Long prevTs = RECENT_PLAYED_KEYS.get(cleanKey);
                if (prevTs != null && (nowMs - prevTs) < DEDUPE_WINDOW_MS) {
                    Log.d(TAG, "[CHAT_SOUND] Skipping duplicate foreground message alert key=" + cleanKey);
                    return false;
                }
                RECENT_PLAYED_KEYS.put(cleanKey, nowMs);
                if (RECENT_PLAYED_KEYS.size() > 80) {
                    Iterator<Map.Entry<String, Long>> it = RECENT_PLAYED_KEYS.entrySet().iterator();
                    while (it.hasNext() && RECENT_PLAYED_KEYS.size() > 60) {
                        Map.Entry<String, Long> entry = it.next();
                        if ((nowMs - entry.getValue()) > DEDUPE_WINDOW_MS || RECENT_PLAYED_KEYS.size() > 60) {
                            it.remove();
                        }
                    }
                }
            } else {
                if ((nowMs - lastUnkeyedPlayMs) < NO_KEY_THROTTLE_MS) {
                    return false;
                }
                lastUnkeyedPlayMs = nowMs;
            }
        }

        boolean prefChatSounds = true;
        boolean prefVibration = true;
        try {
            SharedPreferences prefs = SafeStorageUtils.getDeviceProtectedSharedPreferences(appCtx, PREFS_NAME);
            if (prefs != null) {
                prefChatSounds = prefs.getBoolean(PREF_CHAT_SOUNDS, true);
                prefVibration = prefs.getBoolean(PREF_VIBRATION_FEEDBACK, true);
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed reading chat sound preferences: " + e.getMessage());
        }

        final boolean effectiveSound = playSound && prefChatSounds;
        final boolean effectiveVibrate = vibrate && prefVibration;
        if (!effectiveSound && !effectiveVibrate) {
            return false;
        }

        if (!isMessageAllowedByDnd(appCtx)) {
            Log.d(TAG, "[CHAT_SOUND] Suppressed by Do Not Disturb filter.");
            return false;
        }

        AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
        int ringerMode = am != null ? am.getRingerMode() : AudioManager.RINGER_MODE_NORMAL;
        if (ringerMode == AudioManager.RINGER_MODE_SILENT) {
            Log.d(TAG, "[CHAT_SOUND] Suppressed in RINGER_MODE_SILENT.");
            return false;
        }

        boolean didTrigger = false;

        if (effectiveSound
                && ringerMode == AudioManager.RINGER_MODE_NORMAL
                && (am == null || am.getStreamVolume(AudioManager.STREAM_NOTIFICATION) > 0)) {
            didTrigger = startLocalMessageSound(appCtx);
        }

        if (effectiveVibrate) {
            boolean vibOk = triggerGentleMessageVibration(appCtx);
            didTrigger = didTrigger || vibOk;
        }

        return didTrigger;
    }

    private static boolean startLocalMessageSound(Context appCtx) {
        synchronized (LOCK) {
            releasePlayerLocked();
            if (!requestTransientMessageFocusLocked(appCtx)) {
                Log.d(TAG, "[CHAT_SOUND] Transient audio focus not granted; skipping message chime.");
                return false;
            }

            AssetFileDescriptor afd = null;
            try {
                MediaPlayer mp = new MediaPlayer();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    AudioAttributes attrs = new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build();
                    mp.setAudioAttributes(attrs);
                } else {
                    @SuppressWarnings("deprecation")
                    int streamType = AudioManager.STREAM_NOTIFICATION;
                    mp.setAudioStreamType(streamType);
                }

                afd = appCtx.getResources().openRawResourceFd(R.raw.swapskill_message);
                if (afd != null) {
                    mp.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
                } else {
                    Uri localUri = Uri.parse("android.resource://" + appCtx.getPackageName() + "/" + R.raw.swapskill_message);
                    mp.setDataSource(appCtx, localUri);
                }

                mp.setLooping(false);
                mp.setVolume(1.0f, 1.0f);
                mp.setOnCompletionListener(completed -> {
                    synchronized (LOCK) {
                        if (activePlayer == completed) {
                            releasePlayerLocked();
                        } else {
                            try { completed.release(); } catch (Exception e) { Log.w(TAG, "Completed player release failed: " + e.getMessage()); }
                        }
                    }
                });
                mp.setOnErrorListener((errored, what, extra) -> {
                    Log.w(TAG, "[CHAT_SOUND] MediaPlayer error what=" + what + " extra=" + extra);
                    synchronized (LOCK) {
                        if (activePlayer == errored) {
                            releasePlayerLocked();
                        } else {
                            try { errored.release(); } catch (Exception e) { Log.w(TAG, "Errored player release failed: " + e.getMessage()); }
                        }
                    }
                    return true;
                });

                mp.prepare();
                mp.start();
                activePlayer = mp;
                return true;
            } catch (Exception e) {
                Log.w(TAG, "[CHAT_SOUND] Local message MediaPlayer failed: " + e.getMessage());
                releasePlayerLocked();
                return false;
            } finally {
                if (afd != null) {
                    try {
                        afd.close();
                    } catch (Exception e) {
                        Log.w(TAG, "Closing message AssetFileDescriptor failed: " + e.getMessage());
                    }
                }
            }
        }
    }

    private static void releasePlayerLocked() {
        if (activePlayer != null) {
            try {
                if (activePlayer.isPlaying()) {
                    activePlayer.stop();
                }
            } catch (Exception e) {
                Log.w(TAG, "releasePlayerLocked stop failed: " + e.getMessage());
            }
            try {
                activePlayer.reset();
            } catch (Exception e) {
                Log.w(TAG, "releasePlayerLocked reset failed: " + e.getMessage());
            }
            try {
                activePlayer.release();
            } catch (Exception e) {
                Log.w(TAG, "releasePlayerLocked release failed: " + e.getMessage());
            }
            activePlayer = null;
        }
        abandonTransientMessageFocusLocked();
    }

    private static boolean requestTransientMessageFocusLocked(Context appCtx) {
        activeAudioManager = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
        if (activeAudioManager == null) return true;

        if (activeFocusListener == null) {
            activeFocusListener = focusChange -> {
                if (focusChange == AudioManager.AUDIOFOCUS_LOSS || focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                    synchronized (LOCK) {
                        releasePlayerLocked();
                    }
                }
            };
        }

        int result;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
            activeFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(false)
                    .setWillPauseWhenDucked(false)
                    .setOnAudioFocusChangeListener(activeFocusListener, MAIN_HANDLER)
                    .build();
            result = activeAudioManager.requestAudioFocus(activeFocusRequest);
        } else {
            @SuppressWarnings("deprecation")
            int legacyResult = activeAudioManager.requestAudioFocus(
                    activeFocusListener,
                    AudioManager.STREAM_NOTIFICATION,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
            );
            result = legacyResult;
        }

        hasAudioFocus = (result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED);
        return hasAudioFocus;
    }

    private static void abandonTransientMessageFocusLocked() {
        if (activeAudioManager != null && hasAudioFocus) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && activeFocusRequest != null) {
                    activeAudioManager.abandonAudioFocusRequest(activeFocusRequest);
                } else if (activeFocusListener != null) {
                    @SuppressWarnings("deprecation")
                    int ignored = activeAudioManager.abandonAudioFocus(activeFocusListener);
                }
            } catch (Exception e) {
                Log.w(TAG, "abandonTransientMessageFocusLocked failed: " + e.getMessage());
            }
        }
        hasAudioFocus = false;
        activeFocusRequest = null;
    }

    private static boolean triggerGentleMessageVibration(Context appCtx) {
        try {
            Vibrator vibrator = resolveVibrator(appCtx);
            if (vibrator == null || !vibrator.hasVibrator()) {
                return false;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                VibrationEffect effect = VibrationEffect.createWaveform(MESSAGE_VIBRATION_PATTERN, -1);
                VibrationAttributes attrs = new VibrationAttributes.Builder()
                        .setUsage(VibrationAttributes.USAGE_NOTIFICATION)
                        .build();
                vibrator.vibrate(effect, attrs);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                VibrationEffect effect = VibrationEffect.createWaveform(MESSAGE_VIBRATION_PATTERN, -1);
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                        .build();
                @SuppressWarnings("deprecation")
                boolean vibrateWithAudio = true;
                if (vibrateWithAudio) {
                    vibrator.vibrate(effect, attrs);
                }
            } else {
                @SuppressWarnings("deprecation")
                long[] pattern = MESSAGE_VIBRATION_PATTERN;
                vibrator.vibrate(pattern, -1);
            }
            return true;
        } catch (Exception e) {
            Log.w(TAG, "[CHAT_SOUND] Message vibration non-fatal: " + e.getMessage());
            return false;
        }
    }

    private static Vibrator resolveVibrator(Context context) {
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

    private static boolean isMessageAllowedByDnd(Context context) {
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
                return (policy.priorityCategories & NotificationManager.Policy.PRIORITY_CATEGORY_MESSAGES) != 0;
            }
        } catch (Exception e) {
            Log.w(TAG, "isMessageAllowedByDnd check failed: " + e.getMessage());
        }
        return true;
    }
}
