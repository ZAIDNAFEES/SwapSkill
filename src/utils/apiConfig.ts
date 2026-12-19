import { Capacitor } from "@capacitor/core";

// Default deployed production backend URL used automatically by native Android/iOS APK builds
export const DEFAULT_PRODUCTION_BACKEND_URL = "https://swap-skill1.vercel.app";

export function getProductionBackendUrl(): string {
  return DEFAULT_PRODUCTION_BACKEND_URL;
}

/**
 * Retrieves the base URL for API requests.
 * 
 * - Web Browser:
 *   Returns `""` by default so requests use same-origin relative URLs (`/api/...`).
 *   If `VITE_API_URL` is explicitly configured, it uses that domain instead.
 * 
 * - Android / iOS Native APK (Capacitor):
 *   Runs in a local WebView container (`https://localhost` or `capacitor://localhost`).
 *   Relative URLs will fail because there is no API server on the device.
 *   Therefore, the APK requires the deployed HTTPS backend URL, which defaults to
 *   your Vercel deployment (`https://swap-skill1.vercel.app`) or can be overridden via `VITE_API_URL`.
 */
function getViteEnv(key: string): string {
  const metaEnv = (import.meta as unknown as { env?: Record<string, unknown> })?.env;
  const val = metaEnv?.[key];
  return typeof val === "string" ? val : "";
}

export function isApiUrlConfigured(): boolean {
  return Boolean(
    (
      getViteEnv("VITE_API_URL") ||
      getViteEnv("VITE_BACKEND_URL") ||
      getViteEnv("VITE_VERCEL_URL") ||
      ""
    ).trim()
  );
}

export function shouldUseSameOriginOnWeb(
  configuredApiUrl: string,
  currentLocationOrigin?: string,
  isNativePlatform = Capacitor.isNativePlatform()
): boolean {
  if (isNativePlatform) return false;
  if (!configuredApiUrl) return true;
  if (!currentLocationOrigin) return false;

  try {
    const target = new URL(
      /^https?:\/\//i.test(configuredApiUrl) ? configuredApiUrl : `https://${configuredApiUrl}`
    );
    const current = new URL(currentLocationOrigin);
    if (target.origin.toLowerCase() === current.origin.toLowerCase()) {
      return true;
    }

    const curHost = current.hostname.toLowerCase();
    const targetHost = target.hostname.toLowerCase();

    // When running in a web browser served directly from our own backend host
    // (Vercel prod/preview, SwapSkill domains, AI Studio Run, or local Express+Vite),
    // same-origin relative /api/* routes avoid stale VITE_API_URL and CORS blocks.
    const isSelfHostedBackendWeb =
      curHost === "localhost" ||
      curHost === "127.0.0.1" ||
      curHost.endsWith(".vercel.app") ||
      curHost.endsWith(".ai.studio") ||
      curHost.endsWith(".run.app") ||
      curHost === "swapskill.app" ||
      curHost.endsWith(".swapskill.app");

    const isStalePreviewTarget =
      targetHost.startsWith("ais-pre-") ||
      targetHost.startsWith("ais-dev-") ||
      targetHost === "localhost" ||
      targetHost === "127.0.0.1";

    return isSelfHostedBackendWeb || isStalePreviewTarget;
  } catch {
    return false;
  }
}

export function getApiBaseUrl(): string {
  const envApiUrl = (
    getViteEnv("VITE_API_URL") ||
    getViteEnv("VITE_BACKEND_URL") ||
    getViteEnv("VITE_VERCEL_URL") ||
    ""
  ).trim().replace(/\/+$/, "");

  const isNative = Capacitor.isNativePlatform();
  const currentOrigin = typeof window !== "undefined" ? window.location?.origin || "" : "";

  if (shouldUseSameOriginOnWeb(envApiUrl, currentOrigin, isNative)) {
    return "";
  }

  if (envApiUrl) {
    // Ensure protocol is present
    if (!envApiUrl.startsWith("http://") && !envApiUrl.startsWith("https://")) {
      return `https://${envApiUrl}`;
    }
    return envApiUrl;
  }

  // Web browser uses relative path to current origin
  if (!isNative) {
    return "";
  }

  // Native Android/iOS builds: automatically use the deployed Vercel URL
  return DEFAULT_PRODUCTION_BACKEND_URL;
}

/**
 * Resolves the full URL for any API endpoint (e.g., `/api/session/leave`, `/api/health`).
 */
export function getApiUrl(endpoint: string): string {
  const cleanPath = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
  const baseUrl = getApiBaseUrl();
  return `${baseUrl}${cleanPath}`;
}

/**
 * Resolves the public app origin/base URL for generating share links, deep links, etc.
 * Never returns localhost, 127.0.0.1, 192.168.x.x, 10.x.x.x, or Capacitor internal origins.
 * Dynamically uses the production web origin if running on a real domain, or falls back
 * to the configured production URL.
 */
export function getPublicAppOrigin(): string {
  // 1. Explicitly configured client-side public app URL or domain
  const explicitUrl = (
    getViteEnv("VITE_PUBLIC_APP_URL") ||
    getViteEnv("VITE_APP_URL") ||
    getViteEnv("VITE_API_URL") ||
    getViteEnv("VITE_BACKEND_URL") ||
    ""
  ).trim().replace(/\/+$/, "");

  if (explicitUrl) {
    if (!explicitUrl.startsWith("http://") && !explicitUrl.startsWith("https://")) {
      return `https://${explicitUrl}`;
    }
    return explicitUrl;
  }

  // 2. Check window.location.origin in web browser
  if (typeof window !== "undefined" && window.location?.origin) {
    const origin = window.location.origin;
    const hostname = window.location.hostname?.toLowerCase() || "";
    const isLocalOrInternal =
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname.startsWith("192.168.") ||
      hostname.startsWith("10.") ||
      hostname.endsWith(".local") ||
      origin.startsWith("capacitor://") ||
      origin.startsWith("ionic://");

    // If running on a real web domain (production web or custom domain), dynamically use current origin!
    if (!isLocalOrInternal && origin.startsWith("http")) {
      return origin;
    }
  }

  // 3. Native APK or local development fallback to deployed production URL
  return DEFAULT_PRODUCTION_BACKEND_URL;
}

/**
 * Generates a public, shareable profile URL for any user.
 * Guaranteed to be a valid, production HTTPS link.
 */
export function getShareProfileUrl(userId: string): string {
  const base = getPublicAppOrigin();
  return `${base}/profile/${encodeURIComponent(userId)}`;
}

/**
 * Returns true if the caught value represents a transport/network/timeout failure
 * (e.g., TypeError: Failed to fetch, Load failed, AbortError, offline WebView).
 */
export function isNetworkFetchError(err: unknown): boolean {
  if (!err) return false;
  const anyErr = err as any;
  const name = String(anyErr?.name || "");
  const message = String(anyErr?.message || (typeof err === "string" ? err : "") || "");
  if (name === "AbortError") return true;
  if (err instanceof TypeError && /fetch|network|load|connect/i.test(message || "fetch")) {
    return true;
  }
  return /failed to fetch|load failed|networkerror|network request failed|err_name_not_resolved|err_connection|internet disconnected/i.test(
    message
  );
}

/**
 * Converts low-level browser/WebView transport messages ("Failed to fetch", "Load failed")
 * into clean user-facing copy while preserving meaningful application errors.
 */
export function formatFriendlyApiError(
  err: unknown,
  fallbackMessage = "Unable to connect right now. Please try again."
): string {
  if (isNetworkFetchError(err)) {
    return fallbackMessage;
  }
  const rawMessage = String(
    (err as any)?.message || (typeof err === "string" ? err : "") || ""
  ).trim();
  if (!rawMessage || /^failed to fetch$/i.test(rawMessage) || /^load failed$/i.test(rawMessage)) {
    return fallbackMessage;
  }
  return rawMessage;
}
