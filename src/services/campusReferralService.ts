import type { User } from "firebase/auth";
import { auth } from "../firebase";
import { getApiUrl } from "../utils/apiConfig";
import { logWarn } from "../utils/logger";
import { safeLocalStorage } from "../utils/safeStorage";
import { mobileForegroundService } from "./mobile/foregroundService";

export type ReferralAttributionSource = "app_link" | "play_install_referrer" | "manual_code";

export interface PendingReferralAttribution {
  referralCode: string;
  attributionSource: ReferralAttributionSource;
  capturedAt: number;
}

const PENDING_REFERRAL_STORAGE_KEY = "swapskill_pending_campus_referral_v1";
const DAILY_ACTIVE_PREFIX = "swapskill_campus_daily_v1_";
const NOT_REFERRED_PREFIX = "swapskill_campus_unreferred_v1_";
const SESSION_TRACKED_PREFIX = "swapskill_campus_session_v1_";
const NOT_REFERRED_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

const inFlightDailySync = new Set<string>();
const inFlightAttributionSubmissions = new Map<
  string,
  Promise<{
    ok: boolean;
    attributed?: boolean;
    retryable?: boolean;
    code?: string;
    error?: string;
  }>
>();
const inFlightPendingRetries = new Map<
  string,
  Promise<{
    attempted: boolean;
    ok: boolean;
    attributed?: boolean;
    retryable?: boolean;
    code?: string;
    error?: string;
  }>
>();

const PERMANENT_REFERRAL_ERROR_CODES = new Set([
  "INVALID_REFERRAL_CODE",
  "INACTIVE_REFERRAL_CODE",
  "SELF_REFERRAL_BLOCKED",
  "ALREADY_ATTRIBUTED",
  "BAD_REQUEST",
  "CORS_DENIED",
]);

function isRetryableReferralFailure(status: number, code?: string): boolean {
  if (code && PERMANENT_REFERRAL_ERROR_CODES.has(code)) {
    return false;
  }
  if (status === 400 || status === 403 || status === 404 || status === 409) {
    return false;
  }
  return true;
}

export function sanitizeReferralInput(raw: string): string {
  if (!raw || typeof raw !== "string") return "";
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 32);
}

export function normalizeReferralCode(raw: string): string {
  const cleaned = sanitizeReferralInput(raw);
  return cleaned.length >= 3 && cleaned.length <= 32 ? cleaned : "";
}

function getUtcDateKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

function readStoredPendingReferral(): PendingReferralAttribution | null {
  try {
    const raw = safeLocalStorage.getItem(PENDING_REFERRAL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const code = normalizeReferralCode(parsed?.referralCode || "");
    if (!code) return null;
    const source: ReferralAttributionSource =
      parsed?.attributionSource === "play_install_referrer"
        ? "play_install_referrer"
        : parsed?.attributionSource === "manual_code"
        ? "manual_code"
        : "app_link";
    return {
      referralCode: code,
      attributionSource: source,
      capturedAt: Number(parsed?.capturedAt || Date.now()),
    };
  } catch {
    return null;
  }
}

export function savePendingReferralAttribution(
  referralCode: string,
  attributionSource: ReferralAttributionSource,
  overwriteExisting = true
): PendingReferralAttribution | null {
  const cleanCode = normalizeReferralCode(referralCode);
  if (!cleanCode) return null;

  const existing = readStoredPendingReferral();
  if (existing && !overwriteExisting) {
    return existing;
  }

  const record: PendingReferralAttribution = {
    referralCode: cleanCode,
    attributionSource,
    capturedAt: Date.now(),
  };
  try {
    safeLocalStorage.setItem(PENDING_REFERRAL_STORAGE_KEY, JSON.stringify(record));
  } catch (err) {
    logWarn("campus.referral.savePending", err);
  }
  return record;
}

export function captureWebReferralFromUrl(): PendingReferralAttribution | null {
  if (typeof window === "undefined" || !window.location) return null;

  try {
    const pathname = window.location.pathname || "";
    const pathMatch = pathname.match(/^\/ref\/([A-Za-z0-9]+)/i);
    if (pathMatch?.[1]) {
      return savePendingReferralAttribution(pathMatch[1], "app_link", true);
    }

    const params = new URLSearchParams(window.location.search || "");
    const paramCode = params.get("referral_code") || params.get("ref") || "";
    if (paramCode) {
      return savePendingReferralAttribution(paramCode, "app_link", true);
    }
  } catch (err) {
    logWarn("campus.referral.captureWebUrl", err);
  }

  return readStoredPendingReferral();
}

export async function getPendingReferralAttribution(): Promise<PendingReferralAttribution | null> {
  const webCaptured = captureWebReferralFromUrl();

  try {
    const nativePending = await mobileForegroundService.getPendingReferral();
    if (nativePending?.hasPendingReferral && nativePending.referralCode) {
      const source: ReferralAttributionSource =
        nativePending.attributionSource === "play_install_referrer"
          ? "play_install_referrer"
          : "app_link";
      return savePendingReferralAttribution(nativePending.referralCode, source, true);
    }
  } catch (err) {
    logWarn("campus.referral.readNativePending", err);
  }

  return webCaptured || readStoredPendingReferral();
}

export async function clearPendingReferralAttribution(): Promise<void> {
  try {
    safeLocalStorage.removeItem(PENDING_REFERRAL_STORAGE_KEY);
  } catch (err) {
    logWarn("campus.referral.clearLocal", err);
  }
  try {
    await mobileForegroundService.clearPendingReferral();
  } catch (err) {
    logWarn("campus.referral.clearNative", err);
  }
}

function isUserCachedNotReferred(uid: string): boolean {
  try {
    const raw = safeLocalStorage.getItem(`${NOT_REFERRED_PREFIX}${uid}`);
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts) || Date.now() - ts > NOT_REFERRED_TTL_MS) {
      safeLocalStorage.removeItem(`${NOT_REFERRED_PREFIX}${uid}`);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function markUserCachedNotReferred(uid: string): void {
  try {
    safeLocalStorage.setItem(`${NOT_REFERRED_PREFIX}${uid}`, String(Date.now()));
  } catch (err) {
    logWarn("campus.referral.cacheNotReferred", err);
  }
}

function clearUserCachedNotReferred(uid: string): void {
  try {
    safeLocalStorage.removeItem(`${NOT_REFERRED_PREFIX}${uid}`);
  } catch (err) {
    logWarn("campus.referral.clearNotReferred", err);
  }
}

export async function submitReferralAttribution(params: {
  referralCode: string;
  attributionSource: ReferralAttributionSource;
  user?: User | null;
}): Promise<{
  ok: boolean;
  attributed?: boolean;
  retryable?: boolean;
  code?: string;
  error?: string;
}> {
  const cleanCode = normalizeReferralCode(params.referralCode);
  if (!cleanCode) {
    return {
      ok: false,
      retryable: false,
      code: "INVALID_REFERRAL_CODE",
      error: "Please enter a valid alphanumeric referral code (at least 3 characters).",
    };
  }

  const targetUser = params.user || auth.currentUser;
  if (!targetUser) {
    savePendingReferralAttribution(cleanCode, params.attributionSource, true);
    return {
      ok: false,
      retryable: true,
      code: "UNAUTHENTICATED",
      error: "Sign in first to verify referral attribution.",
    };
  }

  // Persist pending attribution before calling backend so transient/server errors
  // are automatically retried once the user opens or reloads the app.
  savePendingReferralAttribution(cleanCode, params.attributionSource, true);
  clearUserCachedNotReferred(targetUser.uid);

  const inFlightKey = `${targetUser.uid}:${cleanCode}`;
  const existingRequest = inFlightAttributionSubmissions.get(inFlightKey);
  if (existingRequest) {
    return existingRequest;
  }

  const runSubmission = (async () => {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;

    try {
      const idToken = await targetUser
        .getIdToken(true)
        .catch(() => targetUser.getIdToken());
      const resp = await fetch(getApiUrl("/api/campus/verify-referral"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          referralCode: cleanCode,
          attributionSource: params.attributionSource,
        }),
        ...(controller ? { signal: controller.signal } : {}),
      });

      const data = await resp.json().catch(() => ({}));
      if (resp.ok) {
        clearUserCachedNotReferred(targetUser.uid);
        safeLocalStorage.setItem(`${DAILY_ACTIVE_PREFIX}${targetUser.uid}_${getUtcDateKey()}`, "1");
        await clearPendingReferralAttribution();
        return { ok: true, attributed: true, retryable: false };
      }

      const code = String(data?.code || `HTTP_${resp.status}`);
      const retryable = isRetryableReferralFailure(resp.status, code);
      if (!retryable) {
        await clearPendingReferralAttribution();
      }

      return {
        ok: false,
        retryable,
        code,
        error: data?.error || "Referral code could not be verified.",
      };
    } catch (err: any) {
      logWarn("campus.referral.verify", err);
      return {
        ok: false,
        retryable: true,
        code: "NETWORK_ERROR",
        error: "Could not verify referral code right now. We will retry automatically.",
      };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      inFlightAttributionSubmissions.delete(inFlightKey);
    }
  })();

  inFlightAttributionSubmissions.set(inFlightKey, runSubmission);
  return runSubmission;
}

export async function retryPendingReferralAttribution(user?: User | null): Promise<{
  attempted: boolean;
  ok: boolean;
  attributed?: boolean;
  retryable?: boolean;
  code?: string;
  error?: string;
}> {
  const targetUser = user || auth.currentUser;
  const uid = targetUser?.uid;
  if (!uid) {
    return { attempted: false, ok: false };
  }

  const existingRetry = inFlightPendingRetries.get(uid);
  if (existingRetry) {
    return existingRetry;
  }

  const runRetry = (async () => {
    try {
      const pending = await getPendingReferralAttribution();
      if (!pending?.referralCode) {
        return { attempted: false, ok: false };
      }

      clearUserCachedNotReferred(uid);
      const result = await submitReferralAttribution({
        referralCode: pending.referralCode,
        attributionSource: pending.attributionSource,
        user: targetUser,
      });

      return {
        attempted: true,
        ...result,
      };
    } finally {
      inFlightPendingRetries.delete(uid);
    }
  })();

  inFlightPendingRetries.set(uid, runRetry);
  return runRetry;
}

export async function trackDailyActiveIfNeeded(user?: User | null): Promise<void> {
  const targetUser = user || auth.currentUser;
  const uid = targetUser?.uid;
  if (!uid) return;

  if (isUserCachedNotReferred(uid)) return;

  const dateKey = getUtcDateKey();
  const dailyStorageKey = `${DAILY_ACTIVE_PREFIX}${uid}_${dateKey}`;
  if (safeLocalStorage.getItem(dailyStorageKey) === "1") {
    return;
  }

  const inFlightKey = `${uid}_${dateKey}`;
  if (inFlightDailySync.has(inFlightKey)) return;
  inFlightDailySync.add(inFlightKey);

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;

  try {
    const idToken = await targetUser.getIdToken();
    const resp = await fetch(getApiUrl("/api/campus/track-activity"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ eventType: "daily_active" }),
      ...(controller ? { signal: controller.signal } : {}),
    });

    if (!resp.ok) return;
    const data = await resp.json().catch(() => ({}));
    if (data?.tracked === false) {
      markUserCachedNotReferred(uid);
      return;
    }
    if (data?.tracked === true) {
      safeLocalStorage.setItem(dailyStorageKey, "1");
    }
  } catch (err) {
    logWarn("campus.activity.dailyActive", err);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    inFlightDailySync.delete(inFlightKey);
  }
}

export async function trackSkillSessionCompletedActivity(
  sessionId?: string,
  user?: User | null
): Promise<void> {
  const targetUser = user || auth.currentUser;
  const uid = targetUser?.uid;
  if (!uid) return;

  if (isUserCachedNotReferred(uid)) return;

  const cleanSessionId = typeof sessionId === "string" ? sessionId.trim() : "";
  const sessionKey = cleanSessionId ? `${SESSION_TRACKED_PREFIX}${uid}_${cleanSessionId}` : "";
  if (sessionKey && safeLocalStorage.getItem(sessionKey) === "1") {
    return;
  }

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;

  try {
    const idToken = await targetUser.getIdToken();
    const resp = await fetch(getApiUrl("/api/campus/track-activity"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        eventType: "skill_session_completed",
        ...(cleanSessionId ? { sessionId: cleanSessionId } : {}),
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });

    if (!resp.ok) return;
    const data = await resp.json().catch(() => ({}));
    if (data?.tracked === false) {
      markUserCachedNotReferred(uid);
      return;
    }
    if (data?.tracked === true && sessionKey) {
      safeLocalStorage.setItem(sessionKey, "1");
    }
  } catch (err) {
    logWarn("campus.activity.sessionCompleted", err);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}
