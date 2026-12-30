import { Capacitor, registerPlugin } from "@capacitor/core";
import { isValidCallId } from "../../utils/callValidation";
import { logWarn } from "../../utils/logger";

export type CallLifecycleState =
  | "ACTIVE_CALL_UI_VISIBLE"
  | "ACTIVE_CALL_MINIMIZED"
  | "APP_BACKGROUND"
  | "SCREEN_LOCKED"
  | "CALL_ENDED";

export interface PendingAcceptedCall {
  hasPendingCall: boolean;
  callId?: string;
  sessionId?: string;
  callerId?: string;
  callerName?: string;
  callerPhoto?: string;
  callType?: "video" | "audio";
  skillName?: string;
  conversationId?: string;
  alreadyAccepted?: boolean;
}

export interface CallPermissionsStatus {
  notificationsGranted: boolean;
  fullScreenIntentGranted: boolean;
  canUseFullScreenIntent?: boolean;
  ignoringBatteryOptimizations: boolean;
  notificationsEnabled?: boolean;
  cameraGranted?: boolean;
  microphoneGranted?: boolean;
}

export interface CallAlertDiagnostics {
  notificationsEnabled: boolean;
  incomingChannelImportance: number;
  fullScreenIntentGranted: boolean;
  batteryOptimizationIgnored: boolean;
  doNotDisturbBlocksCalls: boolean;
  isKeyguardLocked: boolean;
  sdkInt: number;
  manufacturer: string;
  events: string[];
}

export interface PendingChatPush {
  chatId: string;
  senderId?: string;
  senderName?: string;
  senderPhoto?: string;
  message?: string;
  fullMessage?: string;
  messageId?: string;
  createdAtMs?: number;
}

export interface PendingUnsentReply {
  chatId: string;
  senderId?: string;
  recipientId?: string;
  senderName?: string;
  text: string;
  messageId?: string;
  createdAtMs?: number;
}

export interface PendingNativeReferral {
  hasPendingReferral: boolean;
  referralCode?: string;
  attributionSource?: "app_link" | "play_install_referrer";
}

export interface CallForegroundPluginInterface {
  startCallForeground(options: {
    partnerName: string;
    callType: "video" | "audio";
    sessionId?: string;
    callId?: string;
  }): Promise<{ started: boolean }>;
  stopCallForeground(options?: { callId?: string }): Promise<{ stopped: boolean }>;
  restoreLockScreenAfterCall?(): Promise<{ restored: boolean; movedToBack?: boolean }>;
  startIncomingRingtone?(options: { callId: string; playSound?: boolean; vibrate?: boolean }): Promise<{ started: boolean }>;
  stopIncomingRingtone?(options: { callId: string; markTerminated?: boolean }): Promise<{ stopped: boolean }>;
  setRingtonePreferences?(options: { callRingtone: boolean; vibrationFeedback: boolean; chatSounds?: boolean }): Promise<{ saved: boolean }>;
  playMessageNotification?(options: { dedupeKey?: string; playSound?: boolean; vibrate?: boolean }): Promise<{ played: boolean }>;
  getPendingAcceptedCall?(): Promise<PendingAcceptedCall>;
  clearPendingAcceptedCall?(options?: { callId?: string }): Promise<{ cleared: boolean }>;
  consumePendingChatPushes?(): Promise<{ pushes: PendingChatPush[] }>;
  consumePendingUnsentReplies?(): Promise<{ replies: PendingUnsentReply[] }>;
  getPendingChatOpen?(): Promise<{ hasPendingChat: boolean; chatId?: string }>;
  clearChatNotifHistory?(options: { chatId: string }): Promise<{ cleared: boolean }>;
  syncMutedChats?(options: { mutedChatIds: string[] }): Promise<{ synced: boolean }>;
  showChatMessagingNotification?(options: {
    chatId: string;
    senderId?: string;
    senderName?: string;
    senderPhoto?: string;
    messageText?: string;
    messageId?: string;
  }): Promise<{ shown: boolean }>;
  getFcmToken?(): Promise<{ token: string | null; platform: string }>;
  setPushUserId?(options: {
    userId: string;
    backendUrl?: string;
    idToken?: string;
    refreshToken?: string;
    firebaseApiKey?: string;
    displayName?: string;
    clearUser?: boolean;
  }): Promise<{ success?: boolean; saved?: boolean }>;
  canScheduleExactAlarms?(): Promise<{ granted: boolean; sdkInt?: number }>;
  openExactAlarmSettings?(): Promise<{ success?: boolean; opened?: boolean }>;
  checkCallPermissions?(): Promise<CallPermissionsStatus>;
  ensureCallPermissions?(options?: { video?: boolean; audio?: boolean }): Promise<{ cameraGranted: boolean; microphoneGranted: boolean }>;
  requestIgnoreBatteryOptimizations?(): Promise<{ success?: boolean; requested?: boolean }>;
  openAppSettings?(): Promise<{ success?: boolean; opened?: boolean }>;
  openFullScreenIntentSettings?(): Promise<{ success?: boolean; opened?: boolean }>;
  getCallAlertDiagnostics?(): Promise<CallAlertDiagnostics>;
  openNotificationSettings?(): Promise<{ success?: boolean; opened?: boolean }>;
  openChannelSettings?(): Promise<{ success?: boolean; opened?: boolean }>;
  triggerTestIncomingCall?(options?: { delayMs?: number }): Promise<{ scheduled: boolean; delayMs?: number }>;
  isPipSupported?(): Promise<{ supported: boolean }>;
  enterPip?(): Promise<{ success: boolean }>;
  setScreenShareState?(options: { isSharing: boolean; callId?: string }): Promise<{ success: boolean; isSharing: boolean }>;
  isScreenShareActive?(): Promise<{ isSharing: boolean }>;
  startNativeScreenShare?(): Promise<{ success: boolean; streamUrl: string; width: number; height: number }>;
  stopNativeScreenShare?(): Promise<{ success: boolean }>;
  setAudioRoute?(options: { route: "speaker" | "earpiece" }): Promise<{ success: boolean; route: string; isSpeaker: boolean }>;
  downloadFile?(options: { url?: string; base64Data?: string; mimeType?: string; fileName: string }): Promise<{ success: boolean; downloadId?: number; fileName?: string; method?: string }>;
  getPendingReferral?(): Promise<PendingNativeReferral>;
  clearPendingReferral?(): Promise<{ cleared: boolean }>;
  addListener(eventName: "callEndedByNotification", listenerFunc: (data: any) => void): Promise<any>;
  addListener(eventName: "callAcceptedNatively", listenerFunc: (data: PendingAcceptedCall) => void): Promise<any>;
  addListener(eventName: "pipModeChanged", listenerFunc: (data: { inPip: boolean }) => void): Promise<any>;
  addListener(eventName: "screenLockStateChanged", listenerFunc: (data: { screenLocked: boolean }) => void): Promise<any>;
  addListener(eventName: "messageRepliedNatively", listenerFunc: (data: { chatId: string; text: string; senderId?: string; recipientId?: string; senderName?: string; messageId?: string; timestamp?: number; synced?: boolean }) => void): Promise<any>;
  addListener(eventName: "chatNotificationOpened", listenerFunc: (data: { chatId: string }) => void): Promise<any>;
  addListener(eventName: "chatMutedNatively", listenerFunc: (data: { chatId: string }) => void): Promise<any>;
  addListener(eventName: "chatMarkedReadNatively", listenerFunc: (data: { chatId: string }) => void): Promise<any>;
  addListener(eventName: "referralCaptured", listenerFunc: (data: PendingNativeReferral) => void): Promise<any>;
}

const CallForegroundPlugin = registerPlugin<CallForegroundPluginInterface>("CallForegroundPlugin");

class MobileForegroundService {
  private isRunning = false;
  private currentLifecycleState: CallLifecycleState = "ACTIVE_CALL_UI_VISIBLE";
  private lifecycleStateListeners: Set<(state: CallLifecycleState) => void> = new Set();

  public getLifecycleState(): CallLifecycleState {
    return this.currentLifecycleState;
  }

  public setLifecycleState(newState: CallLifecycleState): void {
    if (this.currentLifecycleState === newState) return;
    const previous = this.currentLifecycleState;
    this.currentLifecycleState = newState;
    console.log(`[CALL_LIFECYCLE] APP_STATE: ${previous} -> ${newState}`);
    this.lifecycleStateListeners.forEach((listener) => {
      try {
        listener(newState);
      } catch (err) {
        console.error("[MobileForegroundService] Error in lifecycle state listener:", err);
      }
    });
  }

  public onLifecycleStateChanged(callback: (state: CallLifecycleState) => void): () => void {
    this.lifecycleStateListeners.add(callback);
    return () => {
      this.lifecycleStateListeners.delete(callback);
    };
  }

  /**
   * Start native Android foreground service for active Live Swap calls.
   * This promotes the app process to a foreground service with TYPE_MICROPHONE/CAMERA,
   * keeping audio tracks, camera stream, microphone capture, and network sockets active across
   * Home, app switching, and screen lock.
   */
  public async startCallForegroundService(params: {
    partnerName: string;
    callType?: "video" | "audio";
    sessionId?: string;
    callId?: string;
  }): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android") {
      return false;
    }

    try {
      console.log(`[CALL_LIFECYCLE] FOREGROUND_SERVICE_START requested for partner=${params.partnerName}, callType=${params.callType || "video"}`);
      await CallForegroundPlugin.startCallForeground({
        partnerName: params.partnerName || "Swap Partner",
        callType: params.callType || "video",
        sessionId: params.sessionId || "",
        callId: params.callId || "",
      });
      this.isRunning = true;
      console.log("[CALL_LIFECYCLE] Native Android call foreground service successfully running");
      return true;
    } catch (err) {
      console.warn("[CALL_LIFECYCLE] Failed to start native foreground service:", err);
      return false;
    }
  }

  /**
   * Stop native Android foreground service when the call is explicitly ended.
   */
  public async stopCallForegroundService(callId?: string): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android") {
      return false;
    }
    if (!isValidCallId(callId)) {
      console.warn(`[CALL_LIFECYCLE] Ignoring stopCallForegroundService without valid callId (${String(callId || "")})`);
      return false;
    }

    try {
      console.log(`[CALL_LIFECYCLE] FOREGROUND_SERVICE_STOP requested for callId=${callId}`);
      await CallForegroundPlugin.stopCallForeground({ callId });
      this.isRunning = false;
      console.log("[CALL_LIFECYCLE] Native Android call foreground service stopped");
      return true;
    } catch (err) {
      console.warn("[CALL_LIFECYCLE] Failed to stop native foreground service:", err);
      return false;
    }
  }

  public isServiceRunning(): boolean {
    return this.isRunning;
  }

  /**
   * Restores the Android lock screen after an incoming call opened over keyguard ends,
   * is declined, is cancelled by the caller, or is missed.
   * No-ops on web/iOS and leaves the app open if the user unlocked the phone during the call.
   */
  public async restoreLockScreenAfterCall(): Promise<boolean> {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") {
      return false;
    }
    if (!CallForegroundPlugin.restoreLockScreenAfterCall) {
      return false;
    }
    try {
      const res = await CallForegroundPlugin.restoreLockScreenAfterCall();
      return Boolean(res?.restored);
    } catch (err) {
      console.warn("[ForegroundService] restoreLockScreenAfterCall error:", err);
      return false;
    }
  }

  public async startIncomingRingtone(
    callId?: string,
    options?: { playSound?: boolean; vibrate?: boolean }
  ): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.startIncomingRingtone) {
      return false;
    }
    if (!isValidCallId(callId)) {
      return false;
    }
    try {
      const res = await CallForegroundPlugin.startIncomingRingtone({
        callId: callId.trim(),
        playSound: options?.playSound ?? true,
        vibrate: options?.vibrate ?? true,
      });
      return Boolean(res?.started);
    } catch (err) {
      console.warn("[ForegroundService] startIncomingRingtone error:", err);
      return false;
    }
  }

  public async stopIncomingRingtone(callId?: string, markTerminated = false): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.stopIncomingRingtone) {
      return false;
    }
    if (!isValidCallId(callId)) {
      return false;
    }
    try {
      const res = await CallForegroundPlugin.stopIncomingRingtone({
        callId: callId.trim(),
        markTerminated,
      });
      return Boolean(res?.stopped);
    } catch (err) {
      console.warn("[ForegroundService] stopIncomingRingtone error:", err);
      return false;
    }
  }

  public async setRingtonePreferences(
    callRingtone: boolean,
    vibrationFeedback: boolean,
    chatSounds?: boolean
  ): Promise<void> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.setRingtonePreferences) {
      return;
    }
    try {
      await CallForegroundPlugin.setRingtonePreferences({
        callRingtone,
        vibrationFeedback,
        ...(typeof chatSounds === "boolean" ? { chatSounds } : {}),
      });
    } catch (err) {
      console.warn("[ForegroundService] setRingtonePreferences error:", err);
    }
  }

  public async playMessageNotificationSound(
    dedupeKey?: string,
    options?: { playSound?: boolean; vibrate?: boolean }
  ): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.playMessageNotification) {
      return false;
    }
    try {
      const res = await CallForegroundPlugin.playMessageNotification({
        dedupeKey: dedupeKey || "",
        playSound: options?.playSound ?? true,
        vibrate: options?.vibrate ?? true,
      });
      return Boolean(res?.played);
    } catch (err) {
      console.warn("[ForegroundService] playMessageNotificationSound error:", err);
      return false;
    }
  }

  /**
   * Promotes the native foreground service to MEDIA_PROJECTION type during active screen sharing
   * so Android OS allows continuous background capture across home, app switching, and lock screen.
   */
  public async setScreenShareState(isSharing: boolean, callId?: string): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.setScreenShareState) {
      return false;
    }
    try {
      console.log(`[CALL_LIFECYCLE] setScreenShareState(${isSharing}, callId=${callId}) requesting native mediaProjection service promotion`);
      const res = await CallForegroundPlugin.setScreenShareState({ isSharing, callId: callId || undefined });
      return Boolean(res?.success);
    } catch (err) {
      console.warn("[MobileForegroundService] Failed to set screen share state:", err);
      return false;
    }
  }

  public async isScreenShareActive(): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.isScreenShareActive) {
      return false;
    }
    try {
      const res = await CallForegroundPlugin.isScreenShareActive();
      return Boolean(res?.isSharing);
    } catch {
      return false;
    }
  }

  /**
   * Retrieves any pre-accepted call payload stored by the native layer
   * when the user clicked Answer on incoming call notification / activity while app was terminated.
   */
  public async getPendingAcceptedCall(): Promise<PendingAcceptedCall | null> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.getPendingAcceptedCall) {
      return null;
    }
    try {
      const res = await CallForegroundPlugin.getPendingAcceptedCall();
      if (res && res.hasPendingCall && res.callId) {
        console.log("[MobileForegroundService] Found pending pre-accepted call:", res);
        return res;
      }
      return null;
    } catch (err) {
      console.warn("[MobileForegroundService] Failed to check pending accepted call:", err);
      return null;
    }
  }

  public async clearPendingAcceptedCall(callId?: string): Promise<void> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.clearPendingAcceptedCall) {
      return;
    }
    try {
      await CallForegroundPlugin.clearPendingAcceptedCall(callId ? { callId } : undefined);
    } catch (err) {
      console.warn("[MobileForegroundService] Failed to clear pending accepted call:", err);
    }
  }

  public async ensureCallPermissions(options?: {
    video?: boolean;
    audio?: boolean;
  }): Promise<{ cameraGranted: boolean; microphoneGranted: boolean } | null> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.ensureCallPermissions) {
      return null;
    }
    try {
      return await CallForegroundPlugin.ensureCallPermissions({
        video: options?.video ?? true,
        audio: options?.audio ?? true,
      });
    } catch (err) {
      console.warn("[MobileForegroundService] ensureCallPermissions error:", err);
      return null;
    }
  }

  /**
   * Check if Android Picture-in-Picture is supported on this device
   */
  public async isPipSupported(): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.isPipSupported) {
      return false;
    }
    try {
      const res = await CallForegroundPlugin.isPipSupported();
      return !!res?.supported;
    } catch {
      return false;
    }
  }

  /**
   * Trigger native Android Picture-in-Picture window
   */
  public async enterPipMode(): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.enterPip) {
      return false;
    }
    try {
      console.log("[CALL_LIFECYCLE] Requesting native Android Picture-in-Picture");
      const res = await CallForegroundPlugin.enterPip();
      return !!res?.success;
    } catch (err) {
      console.warn("[CALL_LIFECYCLE] Failed to enter PiP mode:", err);
      return false;
    }
  }

  /**
   * Listen for Picture-in-Picture mode transitions
   */
  public onPipModeChanged(callback: (inPip: boolean) => void): () => void {
    if (Capacitor.getPlatform() !== "android") return () => {};
    let sub: any = null;
    try {
      sub = CallForegroundPlugin.addListener("pipModeChanged", (data) => {
        console.log(`[CALL_LIFECYCLE] pipModeChanged received: inPip=${data.inPip}`);
        callback(data.inPip);
      });
    } catch (err) {
      console.warn("[ForegroundService] Failed to bind pipModeChanged listener:", err);
    }
    return () => {
      sub?.then?.((s: any) => s.remove?.());
    };
  }

  /**
   * Listen for screen lock / unlock state changes from native broadcast receiver
   */
  public onScreenLockStateChanged(callback: (screenLocked: boolean) => void): () => void {
    if (Capacitor.getPlatform() !== "android") return () => {};
    let sub: any = null;
    try {
      sub = CallForegroundPlugin.addListener("screenLockStateChanged", (data) => {
        console.log(`[CALL_LIFECYCLE] ${data.screenLocked ? "SCREEN_LOCK" : "SCREEN_UNLOCK"}`);
        callback(data.screenLocked);
      });
    } catch (err) {
      console.warn("[ForegroundService] Failed to bind screenLockStateChanged listener:", err);
    }
    return () => {
      sub?.then?.((s: any) => s.remove?.());
    };
  }

  /**
   * Listen for user tapping "End Call" on the Android notification action button
   */
  public onCallEndedByNotification(callback: (callId?: string) => void): () => void {
    if (Capacitor.getPlatform() !== "android") return () => {};
    let sub: any = null;
    try {
      sub = CallForegroundPlugin.addListener("callEndedByNotification", (data) => {
        const callId = typeof data?.callId === "string" && data.callId.trim() ? data.callId.trim() : undefined;
        console.log(`[ForegroundService] Received callEndedByNotification event from native service (callId=${callId || "none"})`);
        callback(callId);
      });
    } catch (err) {
      console.warn("[ForegroundService] Failed to bind callEndedByNotification listener:", err);
    }
    return () => {
      sub?.then?.((s: any) => s.remove?.());
    };
  }

  /**
   * Listen for native call acceptance when user taps Answer on incoming call banner/notification
   */
  public onCallAcceptedNatively(callback: (data: PendingAcceptedCall) => void): () => void {
    if (Capacitor.getPlatform() !== "android") return () => {};
    let sub: any = null;
    try {
      sub = CallForegroundPlugin.addListener("callAcceptedNatively", (data) => {
        console.log("[ForegroundService] Received callAcceptedNatively event from native service:", data);
        callback(data);
      });
    } catch (err) {
      console.warn("[ForegroundService] Failed to bind callAcceptedNatively listener:", err);
    }
    return () => {
      sub?.then?.((s: any) => s.remove?.());
    };
  }

  /**
   * Listen for native notification inline reply dispatched by Android ChatActionReceiver
   */
  public onMessageRepliedNatively(callback: (data: { chatId: string; text: string; senderId?: string; recipientId?: string; senderName?: string; messageId?: string; timestamp?: number; synced?: boolean }) => void): () => void {
    if (Capacitor.getPlatform() !== "android") return () => {};
    let sub: any = null;
    try {
      sub = CallForegroundPlugin.addListener("messageRepliedNatively", (data) => {
        console.log("[ForegroundService] Received messageRepliedNatively event from native service:", data);
        callback(data);
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("swapskill_message_replied", {
              detail: data,
            })
          );
        }
      });
    } catch (err) {
      console.warn("[ForegroundService] Failed to bind messageRepliedNatively listener:", err);
    }
    return () => {
      sub?.then?.((s: any) => s.remove?.());
    };
  }

  /**
   * Retrieves the current native FCM token cached by Android FirebaseMessagingService
   */
  public async getNativeFcmToken(): Promise<string | null> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.getFcmToken) {
      return null;
    }
    try {
      const res = await CallForegroundPlugin.getFcmToken();
      return res?.token || null;
    } catch (err) {
      console.warn("[ForegroundService] Failed to get native FCM token:", err);
      return null;
    }
  }

  /**
   * Caches current authenticated user ID in native SharedPreferences so
   * background FCM token refreshes can sync directly to Firestore/backend
   */
  public async setPushUserId(
    userId: string,
    backendUrl?: string,
    idToken?: string,
    displayName?: string,
    clearUser?: boolean,
    refreshToken?: string,
    firebaseApiKey?: string
  ): Promise<void> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.setPushUserId) {
      return;
    }
    try {
      await CallForegroundPlugin.setPushUserId({
        userId,
        backendUrl,
        idToken,
        refreshToken,
        firebaseApiKey,
        displayName,
        clearUser,
      });
    } catch (err) {
      console.warn("[ForegroundService] Failed to setPushUserId in native layer:", err);
    }
  }

  /**
   * Verifies critical calling permissions: notifications, full-screen intent, battery optimization
   */
  public async checkCallPermissions(): Promise<CallPermissionsStatus | null> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.checkCallPermissions) {
      return null;
    }
    try {
      const res = await CallForegroundPlugin.checkCallPermissions();
      if (!res) return null;
      const fullScreenIntentGranted = Boolean(res.fullScreenIntentGranted ?? res.canUseFullScreenIntent ?? true);
      const notificationsGranted = Boolean(res.notificationsGranted ?? res.notificationsEnabled ?? true);
      return {
        notificationsGranted,
        notificationsEnabled: notificationsGranted,
        fullScreenIntentGranted,
        canUseFullScreenIntent: fullScreenIntentGranted,
        ignoringBatteryOptimizations: Boolean(res.ignoringBatteryOptimizations),
        ...(typeof res.cameraGranted === "boolean" ? { cameraGranted: res.cameraGranted } : {}),
        ...(typeof res.microphoneGranted === "boolean" ? { microphoneGranted: res.microphoneGranted } : {}),
      };
    } catch (err) {
      console.warn("[ForegroundService] Failed to check call permissions:", err);
      return null;
    }
  }

  /**
   * Prompts user to disable battery optimization (crucial for Infinix/XOS devices)
   */
  public async requestIgnoreBatteryOptimizations(): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.requestIgnoreBatteryOptimizations) {
      return false;
    }
    try {
      const res = await CallForegroundPlugin.requestIgnoreBatteryOptimizations();
      return Boolean(res?.success ?? res?.requested);
    } catch (err) {
      console.warn("[ForegroundService] Failed to request battery optimization ignore:", err);
      return false;
    }
  }

  /**
   * Opens Android App Details Settings so user can grant Microphone / Camera permissions
   */
  public async openAppSettings(): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.openAppSettings) {
      return false;
    }
    try {
      const res = await CallForegroundPlugin.openAppSettings();
      return Boolean(res?.success ?? res?.opened);
    } catch (err) {
      console.warn("[ForegroundService] Failed to open app settings:", err);
      return false;
    }
  }

  /**
   * Opens Full Screen Intent permission screen on Android 14+
   */
  public async openFullScreenIntentSettings(): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.openFullScreenIntentSettings) {
      return false;
    }
    try {
      const res = await CallForegroundPlugin.openFullScreenIntentSettings();
      return Boolean(res?.success ?? res?.opened);
    } catch (err) {
      console.warn("[ForegroundService] Failed to open full screen intent settings:", err);
      return false;
    }
  }

  /**
   * Checks AlarmManager.canScheduleExactAlarms() on Android 12+ (API 31+)
   */
  public async canScheduleExactAlarms(): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.canScheduleExactAlarms) {
      return true;
    }
    try {
      const res = await CallForegroundPlugin.canScheduleExactAlarms();
      return Boolean(res?.granted ?? true);
    } catch (err) {
      console.warn("[ForegroundService] Failed to check canScheduleExactAlarms:", err);
      return false;
    }
  }

  /**
   * Opens Android's Alarms & reminders settings (ACTION_REQUEST_SCHEDULE_EXACT_ALARM)
   */
  public async openExactAlarmSettings(): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.openExactAlarmSettings) {
      return false;
    }
    try {
      const res = await CallForegroundPlugin.openExactAlarmSettings();
      return Boolean(res?.success ?? res?.opened);
    } catch (err) {
      console.warn("[ForegroundService] Failed to open exact alarm settings:", err);
      return false;
    }
  }

  public async getCallAlertDiagnostics(): Promise<CallAlertDiagnostics | null> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.getCallAlertDiagnostics) {
      return null;
    }
    try {
      const res = await CallForegroundPlugin.getCallAlertDiagnostics();
      if (!res) return null;
      return {
        notificationsEnabled: Boolean(res.notificationsEnabled),
        incomingChannelImportance: Number(res.incomingChannelImportance ?? -1),
        fullScreenIntentGranted: Boolean(res.fullScreenIntentGranted ?? true),
        batteryOptimizationIgnored: Boolean(res.batteryOptimizationIgnored),
        doNotDisturbBlocksCalls: Boolean(res.doNotDisturbBlocksCalls),
        isKeyguardLocked: Boolean(res.isKeyguardLocked),
        sdkInt: Number(res.sdkInt ?? 0),
        manufacturer: String(res.manufacturer || ""),
        events: Array.isArray(res.events) ? res.events : [],
      };
    } catch (err) {
      console.warn("[ForegroundService] Failed to get call alert diagnostics:", err);
      return null;
    }
  }

  public async openNotificationSettings(): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.openNotificationSettings) {
      return false;
    }
    try {
      const res = await CallForegroundPlugin.openNotificationSettings();
      return Boolean(res?.success ?? res?.opened);
    } catch (err) {
      console.warn("[ForegroundService] Failed to open notification settings:", err);
      return false;
    }
  }

  public async openChannelSettings(): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.openChannelSettings) {
      return false;
    }
    try {
      const res = await CallForegroundPlugin.openChannelSettings();
      return Boolean(res?.success ?? res?.opened);
    } catch (err) {
      console.warn("[ForegroundService] Failed to open channel settings:", err);
      return false;
    }
  }

  public async triggerTestIncomingCall(delayMs = 10000): Promise<{ scheduled: boolean; delayMs?: number }> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.triggerTestIncomingCall) {
      return { scheduled: false };
    }
    try {
      const res = await CallForegroundPlugin.triggerTestIncomingCall({ delayMs });
      return {
        scheduled: Boolean(res?.scheduled),
        delayMs: res?.delayMs,
      };
    } catch (err) {
      console.warn("[ForegroundService] Failed to schedule test incoming call:", err);
      return { scheduled: false };
    }
  }

  /**
   * Triggers native Android MediaProjection screen capture prompt and streaming engine
   */
  public async startNativeScreenCapture(): Promise<{
    success: boolean;
    streamUrl?: string;
    width?: number;
    height?: number;
  }> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.startNativeScreenShare) {
      return { success: false };
    }
    try {
      const res = await CallForegroundPlugin.startNativeScreenShare();
      return res;
    } catch (err) {
      console.warn("[ForegroundService] startNativeScreenCapture error:", err);
      throw err;
    }
  }

  /**
   * Stops native Android MediaProjection screen capture and local loopback server
   */
  public async stopNativeScreenCapture(): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.stopNativeScreenShare) {
      return false;
    }
    try {
      const res = await CallForegroundPlugin.stopNativeScreenShare();
      return !!res?.success;
    } catch (err) {
      console.warn("[ForegroundService] stopNativeScreenCapture error:", err);
      return false;
    }
  }

  /**
   * Switches physical audio output between Loudspeaker and phone Earpiece on Android
   */
  public async setAudioRoute(route: "speaker" | "earpiece"): Promise<boolean> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.setAudioRoute) {
      return false;
    }
    try {
      console.log(`[CALL_LIFECYCLE] setAudioRoute(${route}) requesting native audio routing`);
      const res = await CallForegroundPlugin.setAudioRoute({ route });
      return Boolean(res?.success);
    } catch (err) {
      console.warn("[ForegroundService] setAudioRoute error:", err);
      return false;
    }
  }

  /**
   * Atomically consumes buffered chat FCM payloads captured natively while backgrounded/killed
   */
  public async consumePendingChatPushes(): Promise<PendingChatPush[]> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.consumePendingChatPushes) {
      return [];
    }
    try {
      const res = await CallForegroundPlugin.consumePendingChatPushes();
      return Array.isArray(res?.pushes) ? res.pushes : [];
    } catch (err) {
      console.warn("[ForegroundService] consumePendingChatPushes error:", err);
      return [];
    }
  }

  public async consumePendingUnsentReplies(): Promise<PendingUnsentReply[]> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.consumePendingUnsentReplies) {
      return [];
    }
    try {
      const res = await CallForegroundPlugin.consumePendingUnsentReplies();
      return Array.isArray(res?.replies) ? res.replies : [];
    } catch (err) {
      console.warn("[ForegroundService] consumePendingUnsentReplies error:", err);
      return [];
    }
  }

  public async getPendingChatOpen(): Promise<string | null> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.getPendingChatOpen) {
      return null;
    }
    try {
      const res = await CallForegroundPlugin.getPendingChatOpen();
      return res?.hasPendingChat && res?.chatId ? res.chatId : null;
    } catch {
      return null;
    }
  }

  public async clearChatNotifHistory(chatId: string): Promise<void> {
    if (!chatId || Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.clearChatNotifHistory) {
      return;
    }
    try {
      await CallForegroundPlugin.clearChatNotifHistory({ chatId });
    } catch (err) {
      logWarn("notifications.native.clearChatHistory", err);
    }
  }

  public async syncMutedChats(mutedChatIds: string[]): Promise<void> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.syncMutedChats) {
      return;
    }
    try {
      await CallForegroundPlugin.syncMutedChats({ mutedChatIds });
    } catch (err) {
      logWarn("notifications.native.syncMutedChats", err);
    }
  }

  public async showNativeChatNotification(params: {
    chatId: string;
    senderId?: string;
    senderName?: string;
    senderPhoto?: string;
    messageText?: string;
    messageId?: string;
  }): Promise<boolean> {
    if (
      !params.chatId ||
      Capacitor.getPlatform() !== "android" ||
      !CallForegroundPlugin.showChatMessagingNotification
    ) {
      return false;
    }
    try {
      const res = await CallForegroundPlugin.showChatMessagingNotification({
        chatId: params.chatId,
        senderId: params.senderId || "",
        senderName: params.senderName || "New Message",
        senderPhoto: params.senderPhoto || "",
        messageText: params.messageText || "Sent you a message",
        messageId: params.messageId || "",
      });
      return Boolean(res?.shown);
    } catch {
      return false;
    }
  }

  public onChatOpenedNatively(callback: (chatId: string) => void): () => void {
    if (Capacitor.getPlatform() !== "android") return () => {};
    let sub: any = null;
    try {
      sub = CallForegroundPlugin.addListener("chatNotificationOpened", (data) => {
        if (data?.chatId) callback(data.chatId);
      });
    } catch (err) {
      logWarn("notifications.native.chatOpenListener", err);
    }
    return () => {
      sub?.then?.((s: any) => s.remove?.());
    };
  }

  public onChatMutedNatively(callback: (chatId: string) => void): () => void {
    if (Capacitor.getPlatform() !== "android") return () => {};
    let sub: any = null;
    try {
      sub = CallForegroundPlugin.addListener("chatMutedNatively", (data) => {
        if (data?.chatId) callback(data.chatId);
      });
    } catch (err) {
      logWarn("notifications.native.chatMuteListener", err);
    }
    return () => {
      sub?.then?.((s: any) => s.remove?.());
    };
  }

  public onChatMarkedReadNatively(callback: (chatId: string) => void): () => void {
    if (Capacitor.getPlatform() !== "android") return () => {};
    let sub: any = null;
    try {
      sub = CallForegroundPlugin.addListener("chatMarkedReadNatively", (data) => {
        if (data?.chatId) callback(data.chatId);
      });
    } catch (err) {
      logWarn("notifications.native.chatReadListener", err);
    }
    return () => {
      sub?.then?.((s: any) => s.remove?.());
    };
  }

  public async downloadFileNatively(options: {
    url?: string;
    base64Data?: string;
    mimeType?: string;
    fileName: string;
  }): Promise<{ success: boolean; fileName?: string; method?: string }> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.downloadFile) {
      return { success: false };
    }
    try {
      const res = await CallForegroundPlugin.downloadFile(options);
      return {
        success: Boolean(res?.success),
        fileName: res?.fileName,
        method: res?.method,
      };
    } catch (err) {
      console.warn("[ForegroundService] downloadFileNatively error:", err);
      return { success: false };
    }
  }

  public async getPendingReferral(): Promise<PendingNativeReferral | null> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.getPendingReferral) {
      return null;
    }
    try {
      const res = await CallForegroundPlugin.getPendingReferral();
      if (res?.hasPendingReferral && res?.referralCode) {
        return res;
      }
      return null;
    } catch (err) {
      logWarn("referral.native.getPending", err);
      return null;
    }
  }

  public async clearPendingReferral(): Promise<void> {
    if (Capacitor.getPlatform() !== "android" || !CallForegroundPlugin.clearPendingReferral) {
      return;
    }
    try {
      await CallForegroundPlugin.clearPendingReferral();
    } catch (err) {
      logWarn("referral.native.clearPending", err);
    }
  }

  public onReferralCapturedNatively(callback: (data: PendingNativeReferral) => void): () => void {
    if (Capacitor.getPlatform() !== "android") return () => {};
    let sub: any = null;
    try {
      sub = CallForegroundPlugin.addListener("referralCaptured", (data) => {
        if (data?.referralCode) callback(data);
      });
    } catch (err) {
      logWarn("referral.native.listener", err);
    }
    return () => {
      sub?.then?.((s: any) => s.remove?.());
    };
  }
}

export const mobileForegroundService = new MobileForegroundService();
