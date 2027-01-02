import type { FirebaseApp } from "firebase/app";
import {
  initializeAppCheck,
  ReCaptchaV3Provider,
  ReCaptchaEnterpriseProvider,
  getToken,
  type AppCheck,
} from "firebase/app-check";

let appCheckInstance: AppCheck | null = null;
let initAttempted = false;

/**
 * Initializes Firebase App Check in a staged, non-breaking way:
 * - Only initializes when a reCAPTCHA site key is explicitly configured via
 *   `VITE_FIREBASE_APP_CHECK_SITE_KEY` (or `VITE_RECAPTCHA_SITE_KEY`).
 * - Supports dev-only debug tokens via `VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN` when `import.meta.env.DEV` is true.
 * - Skips cleanly on native Capacitor WebViews where web reCAPTCHA v3 does not apply.
 */
export function initFirebaseAppCheck(app: FirebaseApp): AppCheck | null {
  if (initAttempted) return appCheckInstance;
  initAttempted = true;

  if (typeof window === "undefined") return null;

  const isNativeCapacitor = Boolean((window as any).Capacitor?.isNativePlatform?.());
  if (isNativeCapacitor) {
    return null;
  }

  const env = (import.meta as any).env || {};
  const siteKey = String(
    env.VITE_FIREBASE_APP_CHECK_SITE_KEY || env.VITE_RECAPTCHA_SITE_KEY || ""
  ).trim();

  if (!siteKey) {
    return null;
  }

  try {
    if (env.DEV && env.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN) {
      const debugVal = String(env.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN).trim();
      (window as any).FIREBASE_APPCHECK_DEBUG_TOKEN =
        debugVal === "true" ? true : debugVal;
    }

    const providerType = String(env.VITE_FIREBASE_APP_CHECK_PROVIDER || "v3").toLowerCase();
    const provider =
      providerType === "enterprise"
        ? new ReCaptchaEnterpriseProvider(siteKey)
        : new ReCaptchaV3Provider(siteKey);

    appCheckInstance = initializeAppCheck(app, {
      provider,
      isTokenAutoRefreshEnabled: true,
    });
    return appCheckInstance;
  } catch (err) {
    console.warn("[AppCheck] Staged initialization skipped:", err);
    return null;
  }
}

export async function getAppCheckTokenSafe(): Promise<string | null> {
  if (!appCheckInstance) return null;
  try {
    const res = await getToken(appCheckInstance, false);
    return res?.token || null;
  } catch {
    return null;
  }
}
