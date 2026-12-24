import { auth, firebaseConfig } from "../firebase";
import { getApiUrl, getApiBaseUrl, DEFAULT_PRODUCTION_BACKEND_URL } from "./apiConfig";
import { getAppCheckTokenSafe } from "./appCheck";
import { logWarn } from "./logger";

export interface PushNotificationPayload {
  recipientUserId: string;
  pushToken?: string;
  deviceTokens?: string[];
  title: string;
  body: string;
  channelId?: string;
  priority?: "high" | "normal";
  sound?: string;
  data?: Record<string, any>;
}

/**
 * Secure dispatcher for FCM push notifications across Web and native Android/iOS apps.
 */
export async function dispatchPushNotification(payload: PushNotificationPayload): Promise<boolean> {
  const startTime = Date.now();

  try {
    const [idToken, appCheckToken] = await Promise.all([
      auth.currentUser?.getIdToken().catch((err) => {
        logWarn("push.dispatch.idToken", err);
        return undefined;
      }),
      getAppCheckTokenSafe().catch((err) => {
        logWarn("push.dispatch.appCheck", err);
        return null;
      }),
    ]);
    if (!idToken) {
      console.warn("[PushDispatch] Skipping push dispatch: missing authenticated Firebase ID token.");
      return false;
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`,
      ...(appCheckToken ? { "X-Firebase-AppCheck": appCheckToken } : {}),
      ...(firebaseConfig.databaseId ? { "X-SwapSkill-Db-Id": firebaseConfig.databaseId } : {}),
    };

    const endpointUrl = getApiUrl("/api/notifications/send-push");

    const fallbackOrigin =
      typeof window !== "undefined" &&
      window.location?.origin &&
      !window.location.hostname.includes("localhost") &&
      !window.location.protocol.startsWith("capacitor")
        ? window.location.origin
        : "";
    const resolvedBackendUrl = getApiBaseUrl() || fallbackOrigin || DEFAULT_PRODUCTION_BACKEND_URL;

    const sanitizedData: Record<string, any> = {};
    for (const [k, v] of Object.entries(payload.data || {})) {
      if (v === undefined || v === null) continue;
      if (typeof v === "string") {
        const trimmed = v.trim();
        const isMediaKey = /photo|icon|avatar|image/i.test(k);
        if (/^data:/i.test(trimmed) || (isMediaKey && trimmed.length > 1000)) {
          sanitizedData[k] = "";
          continue;
        }
      }
      sanitizedData[k] = v;
    }

    // Never transmit client-supplied recipient pushToken/deviceTokens; backend resolves recipient tokens from Firestore
    const requestBody = {
      recipientUserId: payload.recipientUserId,
      title: payload.title,
      body: payload.body,
      channelId: payload.channelId || "swapskill_general",
      priority: payload.priority || "high",
      sound: payload.sound || "default",
      data: {
        backendUrl: resolvedBackendUrl,
        ...sanitizedData,
      },
    };

    const res = await fetch(endpointUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
    });

    if (res.ok) {
      const json = await res.json().catch((err) => {
        logWarn("push.dispatch.parseJson", err);
        return {};
      });
      const delivered =
        Boolean(json.sent) ||
        Number(json.deliveredCount || 0) > 0 ||
        Number(json.successCount || 0) > 0 ||
        Boolean(json.voipDispatched) ||
        Boolean(json.deduplicated);

      if (json.ok && delivered) {
        console.log(
          `[TIMING] FCM_SENT: recipientUserId=${payload.recipientUserId} callId=${payload.data?.callId || ""} elapsed=${Date.now() - startTime}ms`
        );
        return true;
      }
      logWarn("push.dispatch.rejected", undefined, { ok: Boolean(json?.ok) });
      return false;
    } else {
      const errText = await res.text().catch(() => {
        // INTENTIONAL: Best-effort response text read; HTTP status is logged below.
        return "";
      });
      logWarn("push.dispatch.http", undefined, { status: res.status });
      console.warn(`[PushDispatch] Endpoint ${endpointUrl} returned status ${res.status}: ${errText.slice(0, 200)}`);
    }
  } catch (err) {
    logWarn("push.dispatch", err);
  }

  return false;
}
