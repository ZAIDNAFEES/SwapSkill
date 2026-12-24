/**
 * Mobile Audio Output & Routing Manager
 * Provides reliable speakerphone, earpiece, and Bluetooth headset routing
 * during WebRTC audio/video calls.
 */

import { Capacitor } from "@capacitor/core";
import { mobileForegroundService } from "./foregroundService";

export type AudioOutputMode = "speaker" | "earpiece" | "bluetooth" | "default";

export class MobileAudioRoutingService {
  private currentMode: AudioOutputMode = "speaker";

  /**
   * Returns current audio route
   */
  public getCurrentRoute(): AudioOutputMode {
    return this.currentMode;
  }

  /**
   * Requests audio routing to speakerphone or earpiece
   */
  public async setAudioRoute(
    mode: AudioOutputMode,
    audioElement?: HTMLAudioElement | null
  ): Promise<boolean> {
    this.currentMode = mode;

    // Immediately adjust physical playback level on the audio element:
    // When earpiece is selected, drop volume to 35% so it doesn't blast like a loudspeaker;
    // When speaker is selected, boost to 100% full volume.
    if (audioElement) {
      try {
        audioElement.volume = mode === "earpiece" ? 0.35 : 1.0;
      } catch (_) {
        // INTENTIONAL: Optional HTMLAudioElement volume clamp when browser blocks programmatic volume.
      }
    }

    // 1. Android Native Capacitor Bridge
    if (Capacitor.getPlatform() === "android") {
      try {
        const nativeMode = mode === "earpiece" ? "earpiece" : "speaker";
        await mobileForegroundService.setAudioRoute(nativeMode);
      } catch (err) {
        console.warn("[AudioRouting] native setAudioRoute error:", err);
      }
    }

    // 2. If Native Android / iOS Window Bridge is present
    if (typeof window !== "undefined") {
      const win = window as any;
      if (win.AndroidAudioBridge?.setSpeakerphoneOn) {
        try {
          win.AndroidAudioBridge.setSpeakerphoneOn(mode === "speaker");
          return true;
        } catch (e) {
          console.warn("[AudioRouting] AndroidAudioBridge error:", e);
        }
      }
      if (win.webkit?.messageHandlers?.audioBridge?.postMessage) {
        try {
          win.webkit.messageHandlers.audioBridge.postMessage({
            action: "setAudioRoute",
            route: mode,
          });
          return true;
        } catch (e) {
          console.warn("[AudioRouting] iOS audioBridge error:", e);
        }
      }
    }

    // 2. Web Audio output sink ID (supported in Chrome/Chromium Android)
    if (audioElement && "setSinkId" in audioElement) {
      try {
        const devices = await navigator.mediaDevices?.enumerateDevices?.();
        if (devices) {
          const audioOutputs = devices.filter((d) => d.kind === "audiooutput");
          if (mode === "speaker") {
            const speaker = audioOutputs.find((d) =>
              d.label.toLowerCase().includes("speaker") || d.label.toLowerCase().includes("lautsprecher")
            );
            if (speaker?.deviceId) {
              await (audioElement as any).setSinkId(speaker.deviceId);
              return true;
            }
          } else if (mode === "earpiece") {
            const earpiece = audioOutputs.find((d) =>
              d.label.toLowerCase().includes("earpiece") || d.label.toLowerCase().includes("receiver")
            );
            if (earpiece?.deviceId) {
              await (audioElement as any).setSinkId(earpiece.deviceId);
              return true;
            }
          }
          // Default sink
          await (audioElement as any).setSinkId("");
          return true;
        }
      } catch (e) {
        console.warn("[AudioRouting] setSinkId error:", e);
      }
    }

    return true;
  }

  /**
   * Resets audio route to default phone/system device
   */
  public async resetAudioRouting(audioElement?: HTMLAudioElement | null): Promise<void> {
    await this.setAudioRoute("default", audioElement);
  }

  /**
   * Enumerate available audio output devices
   */
  public async getAvailableAudioDevices(): Promise<{ id: string; label: string; mode: AudioOutputMode }[]> {
    const list: { id: string; label: string; mode: AudioOutputMode }[] = [
      { id: "speaker", label: "Loud Speaker", mode: "speaker" },
      { id: "earpiece", label: "Phone Earpiece", mode: "earpiece" },
    ];

    if (typeof navigator !== "undefined" && navigator.mediaDevices?.enumerateDevices) {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const outputs = devices.filter((d) => d.kind === "audiooutput");
        outputs.forEach((dev, idx) => {
          const lbl = dev.label || `Audio Device ${idx + 1}`;
          const isBT = lbl.toLowerCase().includes("bluetooth") || lbl.toLowerCase().includes("headset");
          list.push({
            id: dev.deviceId || `device-${idx}`,
            label: lbl,
            mode: isBT ? "bluetooth" : "default",
          });
        });
      } catch (e) {
        // Enumerate not permitted or failed
      }
    }

    return list;
  }
}

export const mobileAudioRoutingService = new MobileAudioRoutingService();
