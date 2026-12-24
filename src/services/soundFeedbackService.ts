// Comprehensive Sound, Ringtone & Haptic Feedback Engine for SwapSkill
// Built using Web Audio API synthesis for zero latency, zero external asset dependencies, 
// and 100% offline reliability on Web and Native Mobile (Capacitor Android & iOS).

import { safeLocalStorage } from "../utils/safeStorage";
import { Capacitor } from "@capacitor/core";
import { Haptics, ImpactStyle, NotificationType } from "@capacitor/haptics";
import { App as CapApp } from "@capacitor/app";
import { mobileForegroundService } from "./mobile/foregroundService";
import { logWarn } from "../utils/logger";

export interface SoundPreferences {
  notificationSounds: boolean;     // General notification chimes
  callRingtone: boolean;           // Live Swap incoming call ringtone
  chatSounds: boolean;             // New incoming chat message sound
  sessionReminderSounds: boolean;  // 10-min session reminder
  sessionStartSounds: boolean;     // Session starting reminder
  vibrationFeedback: boolean;      // Haptic / vibration feedback
}

export const DEFAULT_SOUND_PREFERENCES: SoundPreferences = {
  notificationSounds: true,
  callRingtone: true,
  chatSounds: true,
  sessionReminderSounds: true,
  sessionStartSounds: true,
  vibrationFeedback: true,
};

const STORAGE_KEY = "swap_sound_preferences";

// In-memory audio context instance (lazy initialized on first user interaction)
let sharedAudioCtx: AudioContext | null = null;

// Track whether the app is currently in foreground on mobile
let isAppInForeground = true;
if (typeof window !== "undefined" && Capacitor.isNativePlatform()) {
  try {
    CapApp.getState().then((state) => {
      isAppInForeground = state.isActive;
    }).catch(() => {
      // INTENTIONAL: Optional foreground state query defaults to true.
    });
    CapApp.addListener("appStateChange", (state) => {
      isAppInForeground = state.isActive;
    });
  } catch (_) {
    // INTENTIONAL: Native app state listener optional outside full runtime.
  }
}

function unlockSharedAudioContext() {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === "suspended") {
      sharedAudioCtx.resume().catch(() => {
        // INTENTIONAL: AudioContext autoplay unlock may defer until user gesture.
      });
    }
  } catch (_) {
    // INTENTIONAL: Web Audio API optional on restricted environments.
  }
}

if (typeof window !== "undefined") {
  const handleFirstGesture = () => {
    unlockSharedAudioContext();
    if (sharedAudioCtx && sharedAudioCtx.state === "running") {
      window.removeEventListener("touchstart", handleFirstGesture, true);
      window.removeEventListener("pointerdown", handleFirstGesture, true);
      window.removeEventListener("click", handleFirstGesture, true);
      window.removeEventListener("keydown", handleFirstGesture, true);
    }
  };
  window.addEventListener("touchstart", handleFirstGesture, { capture: true, passive: true });
  window.addEventListener("pointerdown", handleFirstGesture, { capture: true, passive: true });
  window.addEventListener("click", handleFirstGesture, { capture: true, passive: true });
  window.addEventListener("keydown", handleFirstGesture, { capture: true, passive: true });
}

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  // If native mobile app is in background, suppress foreground Web Audio playback
  // Native notification channels handle audio/vibration in background respecting DND/Silent
  if (Capacitor.isNativePlatform() && !isAppInForeground) {
    return null;
  }
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === "suspended") {
      sharedAudioCtx.resume().catch(() => {
        // INTENTIONAL: AudioContext resume waits for user interaction when suspended.
      });
    }
    return sharedAudioCtx;
  } catch (err) {
    console.warn("[SoundService] Failed to initialize AudioContext:", err);
    return null;
  }
}

// Sound Deduplication and Rate-limiting Cache
const playedDeduplicationMap = new Map<string, number>();
const THROTTLE_MS = 600;
const DEDUPE_WINDOW_MS = 8000;

function isDuplicate(key?: string): boolean {
  if (!key) return false;
  const now = Date.now();
  const lastTime = playedDeduplicationMap.get(key);
  if (lastTime && now - lastTime < DEDUPE_WINDOW_MS) {
    return true;
  }
  playedDeduplicationMap.set(key, now);
  
  // Cleanup old entries
  if (playedDeduplicationMap.size > 200) {
    playedDeduplicationMap.forEach((time, k) => {
      if (now - time > 30000) playedDeduplicationMap.delete(k);
    });
  }
  return false;
}

/**
 * Universal Haptic / Vibration trigger
 */
export async function triggerHapticFeedback(type: "light" | "medium" | "heavy" | "success" | "warning" | "error" | "pattern", pattern: number[] = [40]) {
  const prefs = soundService.getPreferences();
  if (!prefs.vibrationFeedback) return;

  try {
    if (Capacitor.isNativePlatform()) {
      if (type === "success") {
        await Haptics.notification({ type: NotificationType.Success });
      } else if (type === "warning") {
        await Haptics.notification({ type: NotificationType.Warning });
      } else if (type === "error") {
        await Haptics.notification({ type: NotificationType.Error });
      } else if (type === "heavy") {
        await Haptics.impact({ style: ImpactStyle.Heavy });
      } else if (type === "medium") {
        await Haptics.impact({ style: ImpactStyle.Medium });
      } else if (type === "light") {
        await Haptics.impact({ style: ImpactStyle.Light });
      } else {
        await Haptics.vibrate({ duration: pattern[0] || 50 });
      }
      return;
    }

    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(pattern);
    }
  } catch (_) {
    // Graceful fallback if haptics are disabled or unsupported
  }
}

class SoundFeedbackService {
  private preferences: SoundPreferences = { ...DEFAULT_SOUND_PREFERENCES };
  private ringtoneInterval: NodeJS.Timeout | null = null;
  private ringtoneTimeout: NodeJS.Timeout | null = null;
  private isRingtonePlaying = false;
  private activeIncomingCallKey: string | null = null;
  private incomingEpoch = 0;
  private incomingMasterGain: GainNode | null = null;
  private activeIncomingOscs = new Set<OscillatorNode>();
  private outgoingToneInterval: NodeJS.Timeout | null = null;
  private isOutgoingTonePlaying = false;
  private activeOutgoingCallKey: string | null = null;
  private outgoingEpoch = 0;
  private outgoingMasterGain: GainNode | null = null;
  private activeOutgoingOscs = new Set<OscillatorNode>();
  private playedCallEndedKeys = new Set<string>();
  private lastCallEndedAtMs = 0;
  private lastPlayedTimeByType: Record<string, number> = {};
  private lastGlobalSoundTime = 0;

  constructor() {
    this.loadPreferences();
  }

  public unlockAudio() {
    unlockSharedAudioContext();
  }

  public loadPreferences(): SoundPreferences {
    try {
      const stored = safeLocalStorage.getItem(STORAGE_KEY);
      if (stored) {
        this.preferences = { ...DEFAULT_SOUND_PREFERENCES, ...JSON.parse(stored) };
      }
    } catch (_) {
      this.preferences = { ...DEFAULT_SOUND_PREFERENCES };
    }
    if (Capacitor.getPlatform() === "android") {
      void mobileForegroundService.setRingtonePreferences(
        this.preferences.callRingtone,
        this.preferences.vibrationFeedback,
        this.preferences.chatSounds
      );
    }
    return this.preferences;
  }

  public getPreferences(): SoundPreferences {
    return { ...this.preferences };
  }

  public updatePreferences(partial: Partial<SoundPreferences>): SoundPreferences {
    this.preferences = { ...this.preferences, ...partial };
    try {
      safeLocalStorage.setItem(STORAGE_KEY, JSON.stringify(this.preferences));
    } catch (err) {
      logWarn("sound.prefs.cacheWrite", err);
    }
    if (Capacitor.getPlatform() === "android") {
      void mobileForegroundService.setRingtonePreferences(
        this.preferences.callRingtone,
        this.preferences.vibrationFeedback,
        this.preferences.chatSounds
      );
    }
    return { ...this.preferences };
  }

  private canPlay(soundType: keyof SoundPreferences, dedupeKey?: string): boolean {
    if (!this.preferences[soundType]) return false;
    if (dedupeKey && isDuplicate(dedupeKey)) return false;

    const now = Date.now();
    // Global throttle to prevent multiple overlapping audio events
    if (now - this.lastGlobalSoundTime < 350) return false;

    const last = this.lastPlayedTimeByType[soundType] || 0;
    if (now - last < THROTTLE_MS) return false;

    this.lastPlayedTimeByType[soundType] = now;
    this.lastGlobalSoundTime = now;
    return true;
  }

  // 1. Session Reminder (10 minutes before) - Gentle ascending two-tone chime
  public playSessionReminder10Min(dedupeKey?: string) {
    if (!this.canPlay("sessionReminderSounds", dedupeKey)) return;

    try {
      const ctx = getAudioContext();
      if (!ctx) return;
      const now = ctx.currentTime;

      // Note 1: G5 (783.99 Hz)
      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = "sine";
      osc1.frequency.setValueAtTime(783.99, now);
      gain1.gain.setValueAtTime(0.001, now);
      gain1.gain.linearRampToValueAtTime(0.18, now + 0.02);
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start(now);
      osc1.stop(now + 0.35);

      // Note 2: C6 (1046.50 Hz) - 120ms later with soft harmonic warmth
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = "sine";
      osc2.frequency.setValueAtTime(1046.50, now + 0.12);
      gain2.gain.setValueAtTime(0.001, now + 0.12);
      gain2.gain.linearRampToValueAtTime(0.22, now + 0.14);
      gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
      osc2.connect(gain2);
      gain2.connect(ctx.destination);
      osc2.start(now + 0.12);
      osc2.stop(now + 0.65);

      triggerHapticFeedback("pattern", [60, 40, 60]);
    } catch (e) {
      console.warn("[SoundService] Session reminder sound failed:", e);
    }
  }

  // 2. Session Starting Reminder (Live Now / Starting) - Crisp 4-note ascending chime
  public playSessionStarting(dedupeKey?: string) {
    if (this.preferences.sessionStartSounds === false) return;
    if (!this.canPlay("sessionReminderSounds", dedupeKey)) return;

    try {
      const ctx = getAudioContext();
      if (!ctx) return;
      const now = ctx.currentTime;

      // Chord progression: C5 -> E5 -> G5 -> C6
      const notes = [523.25, 659.25, 783.99, 1046.50];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const startTime = now + idx * 0.09;
        const duration = 0.45 + (idx === notes.length - 1 ? 0.3 : 0);

        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, startTime);

        gain.gain.setValueAtTime(0.001, startTime);
        gain.gain.linearRampToValueAtTime(0.18, startTime + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(startTime);
        osc.stop(startTime + duration);
      });

      triggerHapticFeedback("pattern", [80, 50, 80]);
    } catch (e) {
      console.warn("[SoundService] Session starting sound failed:", e);
    }
  }

  private resolveIncomingCallKey(dedupeKey?: string, callId?: string): string | null {
    if (callId && callId.trim()) return callId.trim();
    if (!dedupeKey || !dedupeKey.trim()) return null;
    const trimmed = dedupeKey.trim();
    for (const prefix of ["fcm_call_", "prompt_ring_", "inapp_ring_", "incoming_call_"]) {
      if (trimmed.startsWith(prefix)) {
        const rest = trimmed.slice(prefix.length).trim();
        return rest || null;
      }
    }
    return trimmed;
  }

  // 3. Incoming Live Swap Call Ringtone - Local native WAV + synchronized vibration on Android, Web Audio fallback on Web
  public startIncomingCallRingtone(dedupeKey?: string, callId?: string) {
    const incomingKey = this.resolveIncomingCallKey(dedupeKey, callId);
    const prefs = this.getPreferences();
    const isAndroid = Capacitor.getPlatform() === "android";

    if (!prefs.callRingtone && !(isAndroid && prefs.vibrationFeedback)) {
      return;
    }

    if (isAndroid) {
      const targetCallId = incomingKey || undefined;
      if (this.isRingtonePlaying) {
        if (incomingKey && incomingKey !== this.activeIncomingCallKey) {
          this.activeIncomingCallKey = incomingKey;
          if (this.ringtoneTimeout) {
            clearTimeout(this.ringtoneTimeout);
          }
          const capturedKey = incomingKey;
          this.ringtoneTimeout = setTimeout(() => {
            this.stopIncomingCallRingtone(capturedKey);
          }, 45000);
          if (targetCallId) {
            void mobileForegroundService.startIncomingRingtone(targetCallId, {
              playSound: prefs.callRingtone,
              vibrate: prefs.vibrationFeedback,
            });
          }
        }
        return;
      }

      this.isRingtonePlaying = true;
      this.activeIncomingCallKey = incomingKey;
      this.incomingEpoch++;
      if (targetCallId) {
        void mobileForegroundService.startIncomingRingtone(targetCallId, {
          playSound: prefs.callRingtone,
          vibrate: prefs.vibrationFeedback,
        });
      }
      const capturedKey = incomingKey || undefined;
      this.ringtoneTimeout = setTimeout(() => {
        this.stopIncomingCallRingtone(capturedKey);
      }, 45000);
      return;
    }

    // On iOS native, CallKit / native notification handles incoming ringing.
    if (Capacitor.isNativePlatform()) {
      return;
    }

    if (this.isRingtonePlaying) {
      // Transfer ownership if a newer call starts while ringtone is already playing,
      // and refresh the 45s timeout bound to this newer callId.
      if (incomingKey && incomingKey !== this.activeIncomingCallKey) {
        this.activeIncomingCallKey = incomingKey;
        if (this.ringtoneTimeout) {
          clearTimeout(this.ringtoneTimeout);
        }
        const capturedKey = incomingKey;
        this.ringtoneTimeout = setTimeout(() => {
          this.stopIncomingCallRingtone(capturedKey);
        }, 45000);
      }
      return;
    }

    this.isRingtonePlaying = true;
    this.activeIncomingCallKey = incomingKey;
    const epoch = ++this.incomingEpoch;

    const playRingtonePulse = () => {
      if (!this.isRingtonePlaying || this.incomingEpoch !== epoch) return;
      try {
        const ctx = getAudioContext();
        if (!ctx || !this.isRingtonePlaying || this.incomingEpoch !== epoch) return;
        const now = ctx.currentTime;

        if (!this.incomingMasterGain || this.incomingMasterGain.context !== ctx) {
          this.incomingMasterGain = ctx.createGain();
          this.incomingMasterGain.gain.setValueAtTime(1, now);
          this.incomingMasterGain.connect(ctx.destination);
        } else {
          this.incomingMasterGain.gain.setValueAtTime(1, now);
        }
        const master = this.incomingMasterGain;

        const scheduleTone = (freq: number, offset: number, dur: number, peak: number) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, now + offset);
          gain.gain.setValueAtTime(0.001, now + offset);
          gain.gain.linearRampToValueAtTime(peak, now + offset + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, now + offset + dur);
          osc.connect(gain);
          gain.connect(master);
          this.activeIncomingOscs.add(osc);
          osc.onended = () => {
            this.activeIncomingOscs.delete(osc);
            try {
              osc.disconnect();
            } catch (_) {
              // INTENTIONAL: Web Audio node already disconnected.
            }
            try {
              gain.disconnect();
            } catch (_) {
              // INTENTIONAL: Web Audio gain node already disconnected.
            }
          };
          osc.start(now + offset);
          osc.stop(now + offset + dur);
        };

        // Modern warm double-tone mallet chord + response + echo
        scheduleTone(698.46, 0, 0.4, 0.15);
        scheduleTone(880.00, 0, 0.4, 0.15);
        scheduleTone(1046.50, 0.16, 0.49, 0.2);
        scheduleTone(1396.91, 0.32, 0.58, 0.15);

        // Rhythmic vibration pulse during ringtone
        triggerHapticFeedback("pattern", [120, 80, 120]);
      } catch (e) {
        console.warn("[SoundService] Ringtone pulse error:", e);
      }
    };

    // Play first pulse immediately
    playRingtonePulse();

    // Repeat every 2.4 seconds
    this.ringtoneInterval = setInterval(playRingtonePulse, 2400);

    // Auto-timeout after 45 seconds if unhandled (scoped to this call key)
    const capturedKey = incomingKey || undefined;
    this.ringtoneTimeout = setTimeout(() => {
      this.stopIncomingCallRingtone(capturedKey);
    }, 45000);
  }

  public stopIncomingCallRingtone(callId?: string) {
    const cleanCallId = callId ? callId.trim() : "";
    if (cleanCallId && this.activeIncomingCallKey && cleanCallId !== this.activeIncomingCallKey) {
      console.log(`[SoundService] Ignoring stopIncomingCallRingtone for old call ${cleanCallId}; active ringtone belongs to ${this.activeIncomingCallKey}`);
      return;
    }
    const targetStopId = cleanCallId || this.activeIncomingCallKey || undefined;
    this.isRingtonePlaying = false;
    this.activeIncomingCallKey = null;
    this.incomingEpoch++;
    if (Capacitor.getPlatform() === "android" && targetStopId) {
      void mobileForegroundService.stopIncomingRingtone(targetStopId);
    }
    if (this.ringtoneInterval) {
      clearInterval(this.ringtoneInterval);
      this.ringtoneInterval = null;
    }
    if (this.ringtoneTimeout) {
      clearTimeout(this.ringtoneTimeout);
      this.ringtoneTimeout = null;
    }
    if (this.incomingMasterGain) {
      try {
        this.incomingMasterGain.gain.cancelScheduledValues(0);
        this.incomingMasterGain.gain.setValueAtTime(0, this.incomingMasterGain.context.currentTime);
        this.incomingMasterGain.disconnect();
      } catch (_) {
        // INTENTIONAL: Incoming master gain teardown is safe to ignore.
      }
      this.incomingMasterGain = null;
    }
    this.activeIncomingOscs.forEach((osc) => {
      try {
        osc.stop();
      } catch (_) {
        // INTENTIONAL: Oscillator already stopped.
      }
      try {
        osc.disconnect();
      } catch (_) {
        // INTENTIONAL: Oscillator already disconnected.
      }
    });
    this.activeIncomingOscs.clear();
  }

  // Outgoing Call Ringback Tone - Realistic soft double pulse (440Hz + 480Hz) every 3 seconds
  public startOutgoingRingtone(callId?: string) {
    const outgoingKey = callId && callId.trim() ? callId.trim() : null;
    const prefs = this.getPreferences();
    if (!prefs.callRingtone) return;

    if (this.isOutgoingTonePlaying) {
      if (outgoingKey && outgoingKey !== this.activeOutgoingCallKey) {
        this.activeOutgoingCallKey = outgoingKey;
      }
      return;
    }

    this.isOutgoingTonePlaying = true;
    this.activeOutgoingCallKey = outgoingKey;
    const epoch = ++this.outgoingEpoch;

    const playDialTonePulse = () => {
      if (!this.isOutgoingTonePlaying || this.outgoingEpoch !== epoch) return;
      try {
        const ctx = getAudioContext();
        if (!ctx || !this.isOutgoingTonePlaying || this.outgoingEpoch !== epoch) return;
        const now = ctx.currentTime;

        if (!this.outgoingMasterGain || this.outgoingMasterGain.context !== ctx) {
          this.outgoingMasterGain = ctx.createGain();
          this.outgoingMasterGain.gain.setValueAtTime(1, now);
          this.outgoingMasterGain.connect(ctx.destination);
        } else {
          this.outgoingMasterGain.gain.setValueAtTime(1, now);
        }
        const master = this.outgoingMasterGain;

        // Realistic subtle ringing tone (440Hz + 480Hz dual tone)
        [440, 480].forEach((freq) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, now);

          gain.gain.setValueAtTime(0.001, now);
          gain.gain.linearRampToValueAtTime(0.06, now + 0.05);
          gain.gain.setValueAtTime(0.06, now + 1.2);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 1.3);

          osc.connect(gain);
          gain.connect(master);
          this.activeOutgoingOscs.add(osc);
          osc.onended = () => {
            this.activeOutgoingOscs.delete(osc);
            try {
              osc.disconnect();
            } catch (_) {
              // INTENTIONAL: Web Audio node already disconnected.
            }
            try {
              gain.disconnect();
            } catch (_) {
              // INTENTIONAL: Web Audio gain node already disconnected.
            }
          };
          osc.start(now);
          osc.stop(now + 1.35);
        });
      } catch (e) {
        console.warn("[SoundService] Outgoing ringtone pulse error:", e);
      }
    };

    // Play initial pulse
    playDialTonePulse();

    // Repeat every 3.2 seconds
    this.outgoingToneInterval = setInterval(playDialTonePulse, 3200);
  }

  public stopOutgoingRingtone(callId?: string) {
    const cleanCallId = callId ? callId.trim() : "";
    if (cleanCallId && this.activeOutgoingCallKey && cleanCallId !== this.activeOutgoingCallKey) {
      return;
    }
    this.isOutgoingTonePlaying = false;
    this.activeOutgoingCallKey = null;
    this.outgoingEpoch++;
    if (this.outgoingToneInterval) {
      clearInterval(this.outgoingToneInterval);
      this.outgoingToneInterval = null;
    }
    if (this.outgoingMasterGain) {
      try {
        this.outgoingMasterGain.gain.cancelScheduledValues(0);
        this.outgoingMasterGain.gain.setValueAtTime(0, this.outgoingMasterGain.context.currentTime);
        this.outgoingMasterGain.disconnect();
      } catch (_) {
        // INTENTIONAL: Outgoing master gain teardown is safe to ignore.
      }
      this.outgoingMasterGain = null;
    }
    this.activeOutgoingOscs.forEach((osc) => {
      try {
        osc.stop();
      } catch (_) {
        // INTENTIONAL: Oscillator already stopped.
      }
      try {
        osc.disconnect();
      } catch (_) {
        // INTENTIONAL: Oscillator already disconnected.
      }
    });
    this.activeOutgoingOscs.clear();
  }

  public stopAllCallSounds(callId?: string) {
    this.stopIncomingCallRingtone(callId);
    this.stopOutgoingRingtone(callId);
  }

  // 4. Session Request Received - Sophisticated soft mallet ping
  public playSessionRequestReceived(dedupeKey?: string) {
    if (!this.canPlay("notificationSounds", dedupeKey)) return;

    try {
      const ctx = getAudioContext();
      if (!ctx) return;
      const now = ctx.currentTime;

      // Note: F5 (698.46 Hz) -> C6 (1046.50 Hz)
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(698.46, now);
      osc.frequency.exponentialRampToValueAtTime(1046.50, now + 0.08);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.22, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.38);

      triggerHapticFeedback("light");
    } catch (e) {
      console.warn("[SoundService] Session request sound error:", e);
    }
  }

  // 5. Session Accepted - Uplifting harmonic confirmation chime
  public playSessionAccepted(dedupeKey?: string) {
    if (!this.canPlay("notificationSounds", dedupeKey)) return;

    try {
      const ctx = getAudioContext();
      if (!ctx) return;
      const now = ctx.currentTime;

      // Major Triad Harmony: E5 (659.25) -> G#5 (830.61) -> B5 (987.77) -> E6 (1318.51)
      const triad = [659.25, 830.61, 987.77, 1318.51];
      triad.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = now + idx * 0.06;
        const dur = 0.38 + (idx === triad.length - 1 ? 0.25 : 0);

        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, start);

        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(0.18, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + dur);
      });

      triggerHapticFeedback("success");
    } catch (e) {
      console.warn("[SoundService] Session accepted sound error:", e);
    }
  }

  private resolveChatMessageKey(dedupeKey?: string): string | undefined {
    if (!dedupeKey || !dedupeKey.trim()) return undefined;
    let trimmed = dedupeKey.trim();
    for (const prefix of ["fcm_msg_", "msg_"]) {
      if (trimmed.startsWith(prefix)) {
        trimmed = trimmed.slice(prefix.length).trim();
        break;
      }
    }
    return trimmed ? `chatmsg_${trimmed}` : undefined;
  }

  // 6. New Chat Message - Local Android R.raw.swapskill_message WAV + gentle vibration on Android; soft Web Audio chime on Web
  public playNewChatMessage(dedupeKey?: string) {
    const prefs = this.getPreferences();
    const isAndroid = Capacitor.getPlatform() === "android";
    if (!prefs.chatSounds && !(isAndroid && prefs.vibrationFeedback)) {
      return;
    }

    const canonicalKey = this.resolveChatMessageKey(dedupeKey);
    if (canonicalKey && isDuplicate(canonicalKey)) {
      return;
    }

    if (isAndroid) {
      if (this.isRingtonePlaying || this.isOutgoingTonePlaying) {
        return;
      }
      const now = Date.now();
      const last = this.lastPlayedTimeByType["chatSounds"] || 0;
      if (!canonicalKey && now - last < THROTTLE_MS) {
        return;
      }
      this.lastPlayedTimeByType["chatSounds"] = now;
      this.lastGlobalSoundTime = now;

      void mobileForegroundService.playMessageNotificationSound(canonicalKey, {
        playSound: prefs.chatSounds,
        vibrate: prefs.vibrationFeedback,
      });
      return;
    }

    if (Capacitor.isNativePlatform()) {
      return;
    }

    if (!this.canPlay("chatSounds")) return;

    try {
      const ctx = getAudioContext();
      if (!ctx) return;
      const now = ctx.currentTime;

      const notes = [
        { freq: 783.99, offset: 0, dur: 0.16, peak: 0.16 },
        { freq: 1174.66, offset: 0.065, dur: 0.24, peak: 0.14 },
      ];
      notes.forEach(({ freq, offset, dur, peak }) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + offset);
        gain.gain.setValueAtTime(0.001, now + offset);
        gain.gain.linearRampToValueAtTime(peak, now + offset + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + offset + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + dur);
      });
    } catch (e) {
      console.warn("[SoundService] Chat message sound error:", e);
    }
  }

  // 7. Call Ended - Gentle, soft descending fade tone (strictly once per callId)
  public playCallEnded(dedupeKey?: string) {
    const nowMs = Date.now();
    if (dedupeKey) {
      if (this.playedCallEndedKeys.has(dedupeKey)) return;
      this.playedCallEndedKeys.add(dedupeKey);
      if (this.playedCallEndedKeys.size > 150) {
        const arr = Array.from(this.playedCallEndedKeys);
        this.playedCallEndedKeys = new Set(arr.slice(arr.length - 80));
      }
    } else if (nowMs - this.lastCallEndedAtMs < 2500) {
      return;
    }
    if (!this.canPlay("notificationSounds", dedupeKey)) return;
    this.lastCallEndedAtMs = nowMs;

    try {
      const ctx = getAudioContext();
      if (!ctx) return;
      const now = ctx.currentTime;

      // Descending pair: G5 (783.99) -> D5 (587.33) -> C5 (523.25)
      const notes = [783.99, 587.33, 523.25];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = now + idx * 0.1;
        const dur = 0.35 + (idx === notes.length - 1 ? 0.2 : 0);

        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, start);

        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(0.16, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + dur);
      });

      triggerHapticFeedback("pattern", [50, 40, 30]);
    } catch (e) {
      console.warn("[SoundService] Call ended sound error:", e);
    }
  }

  // 8. Busy Tone - Short telecom cadence (480Hz + 620Hz dual-tone, 3 brief pips) when partner is on another call
  public playBusyTone(dedupeKey?: string) {
    if (dedupeKey && !this.canPlay("notificationSounds", dedupeKey)) return;

    try {
      const ctx = getAudioContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const master = ctx.createGain();
      master.gain.setValueAtTime(1, now);
      master.connect(ctx.destination);

      for (let pip = 0; pip < 3; pip++) {
        const start = now + pip * 0.48;
        const dur = 0.28;
        [480, 620].forEach((freq) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, start);
          gain.gain.setValueAtTime(0.001, start);
          gain.gain.linearRampToValueAtTime(0.06, start + 0.02);
          gain.gain.setValueAtTime(0.06, start + dur - 0.04);
          gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
          osc.connect(gain);
          gain.connect(master);
          osc.start(start);
          osc.stop(start + dur + 0.01);
        });
      }

      triggerHapticFeedback("pattern", [70, 80, 70]);
    } catch (e) {
      console.warn("[SoundService] Busy tone error:", e);
    }
  }

  // General Notification Pop
  public playGenericNotification(dedupeKey?: string) {
    if (!this.canPlay("notificationSounds", dedupeKey)) return;

    try {
      const ctx = getAudioContext();
      if (!ctx) return;
      const now = ctx.currentTime;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(587.33, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);

      gain.gain.setValueAtTime(0.25, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.22);

      triggerHapticFeedback("light");
    } catch (e) {
      console.warn("[SoundService] Notification sound error:", e);
    }
  }
}

export const soundService = new SoundFeedbackService();
