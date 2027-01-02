/**
 * Push Notification & FCM Token Management Service
 * 
 * Bridges @capacitor/push-notifications for Native Android & iOS with Firestore token persistence,
 * channel setup, background message handling, and foreground sound triggering.
 */

import { PushNotifications, Token, PushNotificationSchema, ActionPerformed } from "@capacitor/push-notifications";
import { Capacitor } from "@capacitor/core";
import { doc, getDoc, updateDoc, setDoc, arrayUnion, arrayRemove, serverTimestamp } from "firebase/firestore";
import { getMessaging, getToken, onMessage, isSupported } from "firebase/messaging";
import { app, auth, db, firebaseConfig } from "../../firebase";
import { safeLocalStorage } from "../../utils/safeStorage";
import {
  startIncomingCallRingtone,
  stopIncomingCallRingtone,
  playNewChatMessage,
  playNotificationSound,
  playSessionReminder10Min,
  playSessionStarting,
} from "../../utils/sound";
import { mobileDeepLinkService } from "./deepLinks";
import { mobileCallKitService } from "./callKitService";
import { mobileForegroundService, PendingChatPush } from "./foregroundService";
import { mobileLifecycleService } from "./lifecycle";
import { activeChatTrackingService } from "../activeChatTrackingService";
import { callSignalingService } from "../callSignalingService";
import { getApiBaseUrl, getApiUrl, DEFAULT_PRODUCTION_BACKEND_URL } from "../../utils/apiConfig";
import { getMutedChatIds, isChatMuted } from "../../utils/mutedChats";
import { sendNotificationReply } from "../chatReplyService";
import { isValidCallId, validateIncomingCallEvent } from "../../utils/callValidation";
import { logWarn } from "../../utils/logger";

export class PushNotificationService {
  private isInitialized = false;
  private currentUserId: string | null = null;
  private currentToken: string | null = null;
  private webMessagingInstance: any = null;
  private webSyncInFlight = false;
  private swMessageListenerAttached = false;
  private visibilityListenerAttached = false;
  private webIdTokenUnsub: (() => void) | null = null;
  private lifecycleDrainUnsub: (() => void) | null = null;
  private drainInFlight = false;
  private unsentFlushInFlight = false;

  public isNative(): boolean {
    return Capacitor.isNativePlatform();
  }

  /**
   * Drains buffered chat push payloads from native Android preferences, Capacitor delivered tray notifications,
   * and Web Service Worker CacheStorage so launcher-icon opens hydrate latest messages at 0ms with 0 extra reads.
   */
  public async flushPendingUnsentReplies(): Promise<void> {
    if (
      typeof window === "undefined" ||
      this.unsentFlushInFlight ||
      Capacitor.getPlatform() !== "android" ||
      !auth.currentUser?.uid
    ) {
      return;
    }
    this.unsentFlushInFlight = true;
    try {
      const pending = await mobileForegroundService.consumePendingUnsentReplies();
      if (!pending.length) return;
      for (const item of pending) {
        if (!item?.chatId || !item?.text) continue;
        try {
          await sendNotificationReply({
            chatId: item.chatId,
            text: item.text,
            recipientId: item.recipientId,
            senderName: item.senderName || auth.currentUser?.displayName || undefined,
            messageId: item.messageId,
          });
        } catch (err) {
          console.warn("[PushNotification] Failed flushing unsent native reply:", err);
        }
      }
    } finally {
      this.unsentFlushInFlight = false;
    }
  }

  private async cacheSwIdToken(idToken: string | null): Promise<void> {
    if (typeof window === "undefined" || !("caches" in window)) return;
    try {
      const cache = await caches.open("swap-auth-cache");
      if (idToken) {
        await cache.put(
          "/swap-id-token",
          new Response(idToken, { headers: { "Content-Type": "text/plain" } })
        );
      } else {
        await cache.delete("/swap-id-token");
      }
    } catch (err) {
      logWarn("push.sw.tokenCacheWrite", err);
    }
  }

  public async drainPendingChatPushes(): Promise<void> {
    if (typeof window === "undefined" || this.drainInFlight) return;
    this.drainInFlight = true;
    try {
      void this.flushPendingUnsentReplies();
      const collected: PendingChatPush[] = [];

      if (this.isNative()) {
        try {
          const nativePushes = await mobileForegroundService.consumePendingChatPushes();
          if (Array.isArray(nativePushes) && nativePushes.length > 0) {
            collected.push(...nativePushes);
          }
        } catch (err) {
          logWarn("push.drain.native", err);
        }

        try {
          const delivered = await PushNotifications.getDeliveredNotifications();
          const list = delivered?.notifications || [];
          for (const item of list) {
            const d: any = item?.data || {};
            const cId = d.chatId || d.referenceId;
            if (!cId) continue;
            const dType = String(d.type || "").toLowerCase();
            if (dType && dType !== "chat" && dType !== "message" && dType !== "message_request") continue;
            collected.push({
              chatId: cId,
              senderId: d.senderId || "",
              senderName: d.senderName || d.title || item.title || "",
              senderPhoto: d.senderPhoto || d.icon || "",
              message: d.body || d.message || item.body || "",
              fullMessage: d.fullMessage || d.body || d.message || item.body || "",
              messageId: d.messageId || "",
              createdAtMs: d.createdAtMs ? Number(d.createdAtMs) : Date.now(),
            });
          }
        } catch (err) {
          logWarn("push.drain.delivered", err);
        }
      } else if ("caches" in window) {
        try {
          const cache = await caches.open("swap-push-bridge-v1");
          const res = await cache.match("/swap-pending-chat-pushes");
          if (res) {
            const parsed = await res.json().catch(() => {
              // INTENTIONAL: Corrupt SW pending push cache JSON falls back to null.
              return null;
            });
            await cache.delete("/swap-pending-chat-pushes").catch((err) => {
              logWarn("push.drain.swCacheDelete", err);
            });
            if (Array.isArray(parsed) && parsed.length > 0) {
              collected.push(...parsed);
            }
          }
        } catch (err) {
          logWarn("push.drain.swCache", err);
        }
      }

      if (collected.length > 0) {
        collected.sort((a, b) => Number(a.createdAtMs || 0) - Number(b.createdAtMs || 0));
        for (const p of collected) {
          if (!p?.chatId) continue;
          const msgBody = p.fullMessage || p.message || "";
          if (!msgBody) continue;
          const ts = Number(p.createdAtMs);
          window.dispatchEvent(
            new CustomEvent("swapskill_sync_message_from_push", {
              detail: {
                chatId: p.chatId,
                senderId: p.senderId || "",
                senderName: p.senderName || "New Message",
                senderPhoto: p.senderPhoto || "",
                message: p.message || msgBody,
                fullMessage: p.fullMessage || msgBody,
                messageId: p.messageId || "",
                createdAtMs: Number.isFinite(ts) && ts > 0 ? ts : Date.now(),
              },
            })
          );
        }
      }
    } finally {
      this.drainInFlight = false;
    }
  }

  /**
   * Safe cross-browser Notification.requestPermission wrapper (supports Promise & legacy callback APIs)
   */
  private async requestWebNotificationPermissionSafe(): Promise<NotificationPermission> {
    if (typeof window === "undefined" || !("Notification" in window)) return "denied";
    try {
      if (Notification.permission === "granted" || Notification.permission === "denied") {
        return Notification.permission;
      }
      let cbResult: NotificationPermission | null = null;
      const maybePromise = (Notification as any).requestPermission((perm: NotificationPermission) => {
        cbResult = perm;
      });
      if (maybePromise && typeof maybePromise.then === "function") {
        return await maybePromise;
      }
      return cbResult || Notification.permission;
    } catch {
      return typeof Notification !== "undefined" ? Notification.permission : "denied";
    }
  }

  /**
   * Initializes Push Notifications for the authenticated user
   */
  public async init(userId: string): Promise<void> {
    if (!userId || typeof window === "undefined") return;
    const userChanged = this.currentUserId !== userId;
    this.currentUserId = userId;

    if (!this.lifecycleDrainUnsub) {
      this.lifecycleDrainUnsub = mobileLifecycleService.addAppStateListener((isActive) => {
        if (isActive && this.currentUserId) {
          void this.drainPendingChatPushes();
        }
      });
    }

    if (this.isNative()) {
      void mobileForegroundService.syncMutedChats(getMutedChatIds());
    }

    // Drain any buffered pushes on init/re-init immediately
    void this.drainPendingChatPushes();

    if (this.isInitialized && !userChanged) {
      if (this.isNative() && Capacitor.getPlatform() === "android") {
        const idToken = await auth.currentUser?.getIdToken().catch((err) => {
          logWarn("auth.token.read", err);
          return undefined;
        });
        const fallbackOrigin =
          typeof window !== "undefined" &&
          window.location?.origin &&
          !window.location.hostname.includes("localhost") &&
          !window.location.protocol.startsWith("capacitor")
            ? window.location.origin
            : "";
        const backendUrl = getApiBaseUrl() || fallbackOrigin || DEFAULT_PRODUCTION_BACKEND_URL;
        void mobileForegroundService.setPushUserId(
          userId,
          backendUrl,
          idToken,
          auth.currentUser?.displayName || undefined,
          false,
          auth.currentUser?.refreshToken || undefined,
          firebaseConfig.apiKey
        );
      }
      if (this.currentToken) {
        const syncedKey = `fcm_token_synced_${userId}_${this.currentToken}`;
        if (!safeLocalStorage.getItem(syncedKey)) {
          await this.saveTokenToFirestore(userId, this.currentToken);
        }
      } else if (!this.isNative() && "Notification" in window && Notification.permission === "granted") {
        await this.syncWebFcmToken(userId);
      }
      return;
    }
    this.isInitialized = true;

    if (this.isNative()) {
      await this.initNativePush(userId);
    } else {
      await this.initWebPush(userId);
    }
  }

  public getCurrentUserId(): string | null {
    return this.currentUserId || auth.currentUser?.uid || null;
  }

  /**
   * Native Capacitor Push Notifications Setup (Android & iOS)
   */
  private async initNativePush(userId: string): Promise<void> {
    try {
      // 1. Create native Android notification channels
      if (Capacitor.getPlatform() === "android") {
        await this.createAndroidChannels();
      }

      // 2. Attach listeners BEFORE registering (prevents race condition on Android cold-start)
      PushNotifications.removeAllListeners().catch(() => {
        // INTENTIONAL: Best-effort listener reset before attaching fresh listeners.
      });

      PushNotifications.addListener("registration", async (token: Token) => {
        console.log(`[PushNotification] FCM device token registered (length=${token.value?.length || 0})`);
        this.currentToken = token.value;
        await this.saveTokenToFirestore(userId, token.value);
        await mobileCallKitService.syncVoipTokenToFirestore(userId);
      });

      PushNotifications.addListener("registrationError", (err: any) => {
        console.warn("[PushNotification] Registration error:", err);
      });

      PushNotifications.addListener("pushNotificationReceived", (notification: PushNotificationSchema) => {
        console.log("[PushNotification] Foreground push received:", notification.title);
        this.handleForegroundPush(notification);
      });

      PushNotifications.addListener("pushNotificationActionPerformed", (action: ActionPerformed) => {
        console.log("[PushNotification] Push action performed:", action.actionId);
        this.handlePushAction(action);
      });

      // 3. Cache userId into native SharedPreferences and sync existing native FCM token if present
      if (Capacitor.getPlatform() === "android") {
        const idToken = await auth.currentUser?.getIdToken().catch((err) => {
          logWarn("auth.token.read", err);
          return undefined;
        });
        const fallbackOrigin =
          typeof window !== "undefined" &&
          window.location?.origin &&
          !window.location.hostname.includes("localhost") &&
          !window.location.protocol.startsWith("capacitor")
            ? window.location.origin
            : "";
        const backendUrl = getApiBaseUrl() || fallbackOrigin || DEFAULT_PRODUCTION_BACKEND_URL;
        const displayName = auth.currentUser?.displayName || undefined;
        await mobileForegroundService.setPushUserId(
          userId,
          backendUrl,
          idToken,
          displayName,
          false,
          auth.currentUser?.refreshToken || undefined,
          firebaseConfig.apiKey
        );

        // Keep ID token, refreshToken & displayName updated across token renewals
        auth.onIdTokenChanged(async (user) => {
          if (user && Capacitor.getPlatform() === "android") {
            try {
              const freshToken = await user.getIdToken();
              await mobileForegroundService.setPushUserId(
                user.uid,
                backendUrl,
                freshToken,
                user.displayName || undefined,
                false,
                user.refreshToken || undefined,
                firebaseConfig.apiKey
              );
            } catch (err) {
              console.warn("[PushNotification] Failed to sync refreshed ID token:", err);
            }
          }
        });

        const nativeToken = await mobileForegroundService.getNativeFcmToken();
        if (nativeToken && nativeToken !== this.currentToken) {
          console.log(`[PushNotification] Retrieved existing native FCM token (length=${nativeToken.length})`);
          this.currentToken = nativeToken;
          await this.saveTokenToFirestore(userId, nativeToken);
        } else if (!nativeToken) {
          // Retry once after Play Services finishes cold-booting on slower older Android phones
          setTimeout(() => {
            if (!this.currentToken && this.currentUserId === userId) {
              mobileForegroundService.getNativeFcmToken().then((delayedToken) => {
                if (delayedToken && !this.currentToken && this.currentUserId === userId) {
                  this.currentToken = delayedToken;
                  this.saveTokenToFirestore(userId, delayedToken).catch((err) => {
                    logWarn("push.native.delayedTokenSave", err);
                  });
                }
              }).catch((err) => {
                logWarn("push.native.delayedTokenRead", err);
              });
            }
          }, 3000);
        }

        // Listen for native call acceptance when user clicks Answer on the notification action button
        mobileForegroundService.onCallAcceptedNatively((callData) => {
          console.log("[PushNotification] onCallAcceptedNatively triggered in JS:", callData);
          if (
            callData &&
            isValidCallId(callData.callId) &&
            !callSignalingService.isCallTerminated(callData.callId)
          ) {
            const deepLinkUrl = `swapskill://call/${callData.callId}?sessionId=${callData.sessionId || ""}&autoAccept=true&alreadyAccepted=true&callerId=${encodeURIComponent(callData.callerId || "")}&callerName=${encodeURIComponent(callData.callerName || "")}&callerPhoto=${encodeURIComponent(callData.callerPhoto || "")}&callType=${encodeURIComponent(callData.callType || "")}&skillName=${encodeURIComponent(callData.skillName || "")}&conversationId=${encodeURIComponent(callData.conversationId || "")}`;
            mobileDeepLinkService.processDeepLinkUrl(deepLinkUrl);
          }
        });

        // Listen for native notification inline replies; if native HTTP backend call failed/expired, immediately deliver via Firebase Web SDK
        mobileForegroundService.onMessageRepliedNatively((replyData) => {
          console.log("[PushNotification] onMessageRepliedNatively triggered in JS:", replyData);
          if (replyData?.chatId && replyData?.text && replyData.synced !== true) {
            void sendNotificationReply({
              chatId: replyData.chatId,
              text: replyData.text,
              recipientId: replyData.recipientId,
              senderName: replyData.senderName || auth.currentUser?.displayName || undefined,
              messageId: replyData.messageId,
            });
          }
        });
      }

      // 4. Request notification display permissions (Android 13+ & iOS) before registration
      try {
        const permStatus = await PushNotifications.checkPermissions();
        if (permStatus.receive === "granted") {
          safeLocalStorage.setItem("swap_push_notifications_enabled", "true");
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("swap_push_status_changed", { detail: { enabled: true } }));
          }
        } else {
          const req = await PushNotifications.requestPermissions();
          if (req.receive === "granted") {
            safeLocalStorage.setItem("swap_push_notifications_enabled", "true");
            if (typeof window !== "undefined") {
              window.dispatchEvent(new CustomEvent("swap_push_status_changed", { detail: { enabled: true } }));
            }
          }
        }
      } catch (permErr) {
        console.warn("[PushNotification] Permission check/request error:", permErr);
      }

      // 5. Register with Google FCM / Apple APNs to obtain device token
      await PushNotifications.register();
    } catch (err) {
      console.warn("[PushNotification] Error initializing native push:", err);
    }
  }

  /**
   * Web Push Setup & Service Worker Event Listeners
   */
  private async initWebPush(userId: string): Promise<void> {
    if (typeof window === "undefined") return;

    // Listen for Service Worker background notification actions (Answer call / Open session)
    if ("serviceWorker" in navigator) {
      // Always register /sw.js early with updateViaCache: "none" so old phones flush stale cached workers
      navigator.serviceWorker
        .register("/sw.js", { scope: "/", updateViaCache: "none" })
        .then((reg) => {
          reg.update().catch((err) => {
            logWarn("push.sw.update", err);
          });
        })
        .catch((err) => {
          logWarn("push.sw.register", err);
        });

      const initialTok = await auth.currentUser?.getIdToken().catch((err) => {
        logWarn("auth.token.read", err);
        return null;
      });
      if (initialTok) {
        void this.cacheSwIdToken(initialTok);
      }
      if (!this.webIdTokenUnsub) {
        this.webIdTokenUnsub = auth.onIdTokenChanged(async (user) => {
          if (user) {
            const fresh = await user.getIdToken().catch((err) => {
              logWarn("auth.token.read", err);
              return null;
            });
            void this.cacheSwIdToken(fresh || null);
          } else {
            void this.cacheSwIdToken(null);
          }
        });
      }

      if (!this.swMessageListenerAttached) {
        this.swMessageListenerAttached = true;
        navigator.serviceWorker.addEventListener("message", (event) => {
          const msg = event.data;
          if (!msg) return;
          if (msg.type === "INCOMING_CALL_ACTION" && msg.callId) {
            mobileDeepLinkService.processDeepLinkUrl(
              `swapskill://call/${msg.callId}?sessionId=${msg.sessionId || ""}${msg.autoAccept ? "&autoAccept=true" : ""}`
            );
          } else if (msg.type === "NAVIGATE_NOTIFICATION") {
            if (msg.sessionId) {
              mobileDeepLinkService.processDeepLinkUrl(`swapskill://session/${msg.sessionId}`);
            } else if (msg.chatId) {
              mobileDeepLinkService.processDeepLinkUrl(`swapskill://chat/${msg.chatId}`);
            }
          } else if (msg.type === "CHAT_PUSH_RECEIVED" && msg.push?.chatId) {
            const p = msg.push;
            window.dispatchEvent(
              new CustomEvent("swapskill_sync_message_from_push", {
                detail: {
                  chatId: p.chatId,
                  senderId: p.senderId || "",
                  senderName: p.senderName || "New Message",
                  senderPhoto: p.senderPhoto || "",
                  message: p.message || p.fullMessage || "",
                  fullMessage: p.fullMessage || p.message || "",
                  messageId: p.messageId || "",
                  createdAtMs: Number(p.createdAtMs) || Date.now(),
                },
              })
            );
          } else if (msg.type === "CALL_CANCELLED_PUSH" && isValidCallId(msg.callId)) {
            callSignalingService.markCallTerminated(msg.callId);
            stopIncomingCallRingtone(msg.callId);
            window.dispatchEvent(
              new CustomEvent("swapskill_call_cancelled_notif", { detail: { callId: msg.callId } })
            );
          }
        });
      }
    }

    // Retry Web FCM token sync if permission was granted later or on tab focus when no token yet (0 Firestore reads)
    if (!this.visibilityListenerAttached) {
      this.visibilityListenerAttached = true;
      document.addEventListener("visibilitychange", () => {
        if (
          document.visibilityState === "visible" &&
          !this.currentToken &&
          this.currentUserId &&
          "Notification" in window &&
          Notification.permission === "granted"
        ) {
          this.syncWebFcmToken(this.currentUserId).catch((err) => {
            logWarn("push.web.syncOnFocus", err);
          });
        }
      });
    }

    try {
      const supported = await isSupported();
      if (!supported) {
        console.log("[PushNotification] Firebase Web Messaging not supported in this browser environment.");
        return;
      }

      this.webMessagingInstance = getMessaging(app);

      // Foreground message listener
      onMessage(this.webMessagingInstance, (payload) => {
        console.log("[WebPush] Foreground push received:", payload);
        const data = payload.data || {};
        this.handleForegroundPush({
          title: payload.notification?.title || data.title || "SwapSkill",
          body: payload.notification?.body || data.body || "",
          data: data,
        } as any);
      });

      // Only sync automatically if permission is ALREADY granted.
      // When permission is "default", let NotificationPermissionExplainModal prompt cleanly on user tap
      // (older & newer Android Chrome/MIUI/Samsung browsers block non-gesture permission prompts).
      if ("Notification" in window && Notification.permission === "granted") {
        await this.syncWebFcmToken(userId);
        safeLocalStorage.setItem("swap_push_notifications_enabled", "true");
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("swap_push_status_changed", { detail: { enabled: true } }));
        }
      }
    } catch (err) {
      console.warn("[PushNotification] Web push init check:", err);
    }
  }

  /**
   * Syncs Web FCM registration token to Firestore
   */
  public async syncWebFcmToken(userId?: string): Promise<string | null> {
    const targetUserId = userId || this.currentUserId;
    if (!targetUserId || typeof window === "undefined" || !("serviceWorker" in navigator)) return null;
    if (this.webSyncInFlight) return this.currentToken;

    this.webSyncInFlight = true;
    try {
      if (!this.webMessagingInstance) {
        const supported = await isSupported();
        if (!supported) return null;
        this.webMessagingInstance = getMessaging(app);
      }

      const swReg = await navigator.serviceWorker.register("/sw.js", {
        scope: "/",
        updateViaCache: "none",
      });
      swReg.update().catch((err) => {
        logWarn("push.sw.update", err);
      });
      if (!swReg.active) {
        await Promise.race([
          navigator.serviceWorker.ready,
          new Promise((resolve) => setTimeout(resolve, 4000)),
        ]);
      }

      const vapidKey = (import.meta as any).env?.VITE_FIREBASE_VAPID_KEY || undefined;
      const token = await getToken(this.webMessagingInstance, {
        serviceWorkerRegistration: swReg,
        vapidKey,
      });

      if (token) {
        this.currentToken = token;
        await this.saveTokenToFirestore(targetUserId, token);
        console.log("[PushNotification] Web FCM token registered and saved to Firestore.");
        return token;
      }
    } catch (err) {
      console.warn("[PushNotification] Error syncing Web FCM token:", err);
    } finally {
      this.webSyncInFlight = false;
    }
    return null;
  }

  /**
   * Request user permission and register device for Push Notifications
   */
  public async requestPermissionAndRegister(userId?: string): Promise<boolean> {
    const targetUserId = userId || this.currentUserId || auth.currentUser?.uid;
    if (!targetUserId || typeof window === "undefined") return false;

    if (this.isNative()) {
      try {
        const req = await PushNotifications.requestPermissions();
        if (req.receive === "granted") {
          await PushNotifications.register();
          safeLocalStorage.setItem("swap_push_notifications_enabled", "true");
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("swap_push_status_changed", { detail: { enabled: true } }));
          }
          return true;
        }
        return false;
      } catch (err) {
        console.warn("[PushNotification] Native request permission error:", err);
        return false;
      }
    } else {
      if (!("Notification" in window)) return false;
      try {
        const permission = await this.requestWebNotificationPermissionSafe();
        if (permission === "granted") {
          await this.syncWebFcmToken(targetUserId);
          safeLocalStorage.setItem("swap_push_notifications_enabled", "true");
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("swap_push_status_changed", { detail: { enabled: true } }));
          }
          return true;
        }
        return false;
      } catch (err) {
        console.warn("[PushNotification] Web request permission error:", err);
        return false;
      }
    }
  }

  /**
   * Create Android Notification Channels with sound and high importance
   */
  private async createAndroidChannels(): Promise<void> {
    const channels = [
      {
        id: "swapskill_calls",
        name: "Live Swap Calls",
        description: "Incoming audio and video Live Swap calls",
        importance: 4 as const,
        visibility: 1 as const,
        vibration: false,
        lights: true,
        lightColor: "#C9A96E",
      },
      {
        id: "swapskill_session_alarms",
        name: "Session Reminders & Alarms",
        description: "10-minute and session start notifications",
        importance: 4 as const,
        visibility: 1 as const,
        vibration: true,
        lights: true,
        lightColor: "#C9A96E",
      },
      {
        id: "swapskill_messages_v2",
        name: "SwapSkill Messages",
        description: "New direct messages from partners",
        importance: 3 as const,
        visibility: 0 as const,
        vibration: true,
        sound: "swapskill_message.wav",
        lights: true,
        lightColor: "#C9A96E",
      },
      {
        id: "swapskill_general",
        name: "General Notifications",
        description: "Session requests, confirmations, and announcements",
        importance: 4 as const,
        visibility: 1 as const,
      },
    ];
    for (const ch of channels) {
      try {
        await PushNotifications.createChannel(ch);
      } catch (err) {
        console.warn("[PushNotification] createAndroidChannels error for", ch.id, err);
      }
    }
  }

  /**
   * Saves FCM device token to the user's Firestore document
   */
  private async saveTokenToFirestore(userId: string, token: string): Promise<void> {
    if (!userId || !token) return;

    try {
      // 1. Strict privacy isolation: Persist FCM tokens exclusively in owner/server-only security/tokens doc
      const tokenDocRef = doc(db, "users", userId, "security", "tokens");
      await setDoc(tokenDocRef, {
        fcmTokens: arrayUnion(token),
        pushToken: token,
        pushPlatform: Capacitor.getPlatform(),
        lastPushTokenUpdate: serverTimestamp(),
      }, { merge: true });

      safeLocalStorage.setItem(`fcm_token_synced_${userId}_active`, "true");
      console.log("[PushNotification] Token securely synced to private security/tokens doc.");

      // 2. Redundant sync to backend endpoint (updates security/tokens and caps multi-device token array)
      const idToken = await auth.currentUser?.getIdToken().catch((err) => {
        logWarn("auth.token.read", err);
        return undefined;
      });
      if (idToken) {
        fetch(getApiUrl("/api/notifications/sync-token"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ userId, token, platform: Capacitor.getPlatform() }),
        }).catch((err) => {
          logWarn("push.token.syncApi", err);
        });
      }
    } catch (err) {
      console.warn("[PushNotification] Failed to save token to private security doc:", err);
    }
  }

  /**
   * Handles foreground push notifications (plays professional sounds and displays feedback)
   */
  private handleForegroundPush(notification: PushNotificationSchema): void {
    const data = notification.data || {};
    const type = data.type || "";

    if (type === "incoming_call") {
      const callId = data.callId;
      const activeUid = this.currentUserId || auth.currentUser?.uid || "";

      const validation = validateIncomingCallEvent({
        callId,
        callerId: data.callerId,
        receiverId: data.receiverId,
        currentUserId: activeUid,
        timestamp: data.timestamp ?? data.createdTimestamp,
      });
      if (!validation.valid) {
        console.log(`[PushNotification] Suppressing invalid/stale incoming call push (${callId || "none"}): ${validation.reason}`);
        return;
      }

      if (
        callSignalingService.isCallAccepted(callId) ||
        callSignalingService.isCallTerminated(callId) ||
        callSignalingService.isUserInCall()
      ) {
        console.log("[PushNotification] Suppressing foreground incoming call push - call already accepted or active:", callId);
        return;
      }
      console.log(`[TIMING] FCM_RECEIVED: callId=${data.callId} t=${Date.now()}`);
      console.log("[PushNotification] Incoming call received in foreground (awaiting auth verification before ring):", data.callId);
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("swapskill_incoming_call_notif", {
            detail: {
              ...data,
              callId: data.callId,
              sessionId: data.sessionId || "",
              callerId: data.callerId || "",
              receiverId: data.receiverId || "",
              callerName: data.callerName || data.title || "Partner",
              callerPhoto: data.callerPhoto || "",
              callType: data.callType || "video",
              skillName: data.skillName || "",
              timestamp: String(validation.timestampMs || data.timestamp || Date.now()),
            },
          })
        );
      }
    } else if (type === "call_cancelled" || type === "call_ended" || type === "call_rejected" || type === "call_missed") {
      if (!isValidCallId(data.callId)) {
        console.log("[PushNotification] Ignoring terminal call push without valid callId");
        return;
      }
      console.log("[PushNotification] Remote call cancelled/ended received in foreground:", data.callId);
      callSignalingService.markCallTerminated(data.callId, data.sessionId || undefined);
      stopIncomingCallRingtone(data.callId);
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("swapskill_call_cancelled_notif", {
            detail: { callId: data.callId },
          })
        );
      }
    } else if (
      type === "typing" ||
      type === "typing_indicator" ||
      type === "read_receipt" ||
      type === "delivery_receipt" ||
      type === "message_read" ||
      type === "message_delivered" ||
      type === "receipt" ||
      type === "presence"
    ) {
      return;
    } else if (type === "message" || type === "chat" || type === "message_request" || (!type && Boolean(data.chatId))) {
      const incomingChatId = data.chatId || data.referenceId;
      const senderId = data.senderId || "";
      const activeUid = this.currentUserId || auth.currentUser?.uid || "";
      if (senderId && activeUid && senderId === activeUid) {
        return;
      }
      const messageText = data.body || data.message || notification.body || "";
      const senderName = data.senderName || data.title || notification.title || "New Message";
      const createdAtMs = data.createdAtMs ? Number(data.createdAtMs) : Date.now();

      // Always hydrate chats & message cache immediately at 0ms (even if chat is currently open)
      if (typeof window !== "undefined" && incomingChatId) {
        window.dispatchEvent(
          new CustomEvent("swapskill_sync_message_from_push", {
            detail: {
              chatId: incomingChatId,
              senderId,
              type,
              isRequest: type === "message_request",
              requestStatus: data.requestStatus || (type === "message_request" ? "pending" : undefined),
              message: messageText,
              fullMessage: data.fullMessage || messageText,
              senderName,
              senderPhoto: data.senderPhoto || data.icon || "",
              messageId: data.messageId || "",
              createdAtMs: Number.isFinite(createdAtMs) && createdAtMs > 0 ? createdAtMs : Date.now(),
            },
          })
        );
      }

      // Suppress notification sound and banner if the chat is currently open and visible OR muted
      if (activeChatTrackingService.isChatCurrentlyOpenAndVisible(incomingChatId, senderId) || isChatMuted(incomingChatId)) {
        console.log(`[PushNotification] Suppressed foreground chat alert because chat "${incomingChatId}" is open or muted.`);
        return;
      }
      // When native Android app is backgrounded, SwapSkillMessagingService already posted MessagingStyle + sound
      if (
        this.isNative() &&
        Capacitor.getPlatform() === "android" &&
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      const msgDedupeKey = data.messageId
        ? `msg_${data.messageId}`
        : `msg_${incomingChatId}_${senderId}_${messageText}`;
      playNewChatMessage(msgDedupeKey);
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("swapskill_new_message_notif", {
            detail: {
              chatId: incomingChatId,
              senderId,
              type,
              isRequest: type === "message_request",
              requestStatus: data.requestStatus || (type === "message_request" ? "pending" : undefined),
              message: messageText,
              fullMessage: data.fullMessage || messageText,
              senderName,
              senderPhoto: data.senderPhoto || data.icon || "",
              messageId: data.messageId || "",
              createdAtMs: Number.isFinite(createdAtMs) && createdAtMs > 0 ? createdAtMs : Date.now(),
            },
          })
        );
      }
    } else if (
      type === "faceoff_comment" ||
      type === "faceoff_comment_reply" ||
      type === "faceoff_comment_like" ||
      type === "faceoff_reply_like"
    ) {
      const senderId = data.senderId || "";
      const activeUid = this.currentUserId || auth.currentUser?.uid || "";
      if (senderId && activeUid && senderId === activeUid) {
        return;
      }
      if (
        this.isNative() &&
        Capacitor.getPlatform() === "android" &&
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      const dedupeId = data.replyId || data.commentId || data.faceOffBattleId || Date.now();
      playNotificationSound(`fcm_fo_${type}_${dedupeId}`);
      if (typeof window !== "undefined") {
        const createdAtMs = data.createdAtMs ? Number(data.createdAtMs) : Date.now();
        window.dispatchEvent(
          new CustomEvent("swapskill_new_activity_notif", {
            detail: {
              type,
              senderId,
              senderName: data.senderName || data.title || notification.title || "SwapSkill Member",
              senderUsername: data.senderUsername || "",
              senderPhoto: data.senderPhoto || data.icon || "",
              message: data.body || data.message || notification.body || "New activity on your Face-Off",
              faceOffBattleId: data.faceOffBattleId || data.battleId || "",
              commentId: data.commentId || "",
              replyId: data.replyId || "",
              openComments: data.openComments !== "false",
              createdAtMs: Number.isFinite(createdAtMs) && createdAtMs > 0 ? createdAtMs : Date.now(),
            },
          })
        );
      }
    } else if (type === "reminder_10m" || data.sessionId) {
      playSessionReminder10Min(`fcm_rem10_${data.sessionId}`);
    } else if (type === "reminder_start") {
      playSessionStarting(`fcm_remstart_${data.sessionId}`);
    }
  }

  /**
   * Handles user tapping on a notification to deep-link directly into call/session/chat
   */
  private handlePushAction(action: ActionPerformed): void {
    const data = action.notification.data || {};
    const sessionId = data.sessionId;
    const callId = data.callId;
    const isCall = data.type === "incoming_call" || Boolean(callId);
    const isLive = data.isLive === "true" || data.isLive === true || isCall;
    const chatId = data.chatId || data.referenceId;
    const faceOffBattleId = data.faceOffBattleId || data.battleId;

    if (isCall && isValidCallId(callId)) {
      if (action.actionId === "decline") {
        console.log("[PushNotification] Call declined via notification action:", callId);
        stopIncomingCallRingtone(callId);
        callSignalingService.rejectCall(callId, "Call declined from notification", sessionId);
        return;
      }
      const isAutoAccept = action.actionId === "accept";
      mobileDeepLinkService.processDeepLinkUrl(
        `swapskill://call/${callId}?sessionId=${sessionId || ""}${isAutoAccept ? "&autoAccept=true" : ""}`
      );
    } else if (faceOffBattleId || String(data.type || "").startsWith("faceoff")) {
      if (faceOffBattleId) {
        const qs = new URLSearchParams();
        if (
          data.openComments === "true" ||
          data.openComments === true ||
          String(data.type || "").includes("comment") ||
          String(data.type || "").includes("reply")
        ) {
          qs.set("openComments", "true");
        }
        if (data.commentId) qs.set("commentId", String(data.commentId));
        mobileDeepLinkService.processDeepLinkUrl(
          `swapskill://faceoff/${encodeURIComponent(String(faceOffBattleId))}?${qs.toString()}`
        );
      }
    } else if (sessionId) {
      mobileDeepLinkService.processDeepLinkUrl(
        isLive ? `swapskill://live/${sessionId}` : `swapskill://session/${sessionId}`
      );
    } else if (chatId) {
      if (typeof window !== "undefined") {
        const createdAtMs = data.createdAtMs ? Number(data.createdAtMs) : Date.now();
        window.dispatchEvent(
          new CustomEvent("swapskill_sync_message_from_push", {
            detail: {
              chatId,
              senderId: data.senderId || "",
              message: data.body || data.message || action.notification.body || "",
              fullMessage: data.fullMessage || data.body || data.message || action.notification.body || "",
              senderName: data.senderName || data.title || action.notification.title || "New Message",
              senderPhoto: data.senderPhoto || data.icon || "",
              messageId: data.messageId || "",
              createdAtMs: Number.isFinite(createdAtMs) && createdAtMs > 0 ? createdAtMs : Date.now(),
            },
          })
        );
      }
      mobileDeepLinkService.processDeepLinkUrl(`swapskill://chat/${chatId}`);
    }
  }

  public getCurrentToken(): string | null {
    return this.currentToken;
  }

  /**
   * Remove token from Firestore and reset state on user sign-out
   */
  public async unregisterOrLogout(userId?: string): Promise<void> {
    const targetUserId = userId || this.currentUserId;
    const token = this.currentToken;

    if (targetUserId && token) {
      try {
        const tokenDocRef = doc(db, "users", targetUserId, "security", "tokens");
        await updateDoc(tokenDocRef, {
          fcmTokens: arrayRemove(token),
        }).catch((err) => {
          logWarn("push.token.removeFirestore", err);
        });

        const idToken = await auth.currentUser?.getIdToken().catch((err) => {
          logWarn("auth.token.read", err);
          return undefined;
        });
        if (idToken) {
          fetch(getApiUrl("/api/notifications/remove-token"), {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({ userId: targetUserId, token }),
          }).catch((err) => {
            logWarn("push.token.removeApi", err);
          });
        }

        safeLocalStorage.removeItem(`fcm_token_synced_${targetUserId}_active`);
        safeLocalStorage.removeItem(`fcm_token_synced_${targetUserId}_${token}`);
        console.log("[PushNotification] Removed FCM token from private security doc on logout.");
      } catch (err) {
        console.warn("[PushNotification] Error removing token on logout:", err);
      }
    }

    void this.cacheSwIdToken(null);
    if (Capacitor.getPlatform() === "android") {
      void mobileForegroundService.setPushUserId("", undefined, "", "", true);
    }
    this.isInitialized = false;
    this.currentUserId = null;
  }
}

export const pushNotificationService = new PushNotificationService();
