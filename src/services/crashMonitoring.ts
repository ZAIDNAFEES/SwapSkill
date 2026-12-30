import * as Sentry from "@sentry/react";

let sentryInitialized = false;

const SENSITIVE_KEYS = new Set([
  "email",
  "useremail",
  "phone",
  "phonenumber",
  "message",
  "text",
  "body",
  "comment",
  "lastmessage",
  "fullmessage",
  "token",
  "idtoken",
  "accesstoken",
  "refreshtoken",
  "fcmtoken",
  "voiptoken",
  "password",
  "secret",
  "authorization",
  "cookie",
  "set-cookie",
  "x-firebase-appcheck",
  "x-swapskill-db-id",
  "dsn",
]);

const SENSITIVE_QUERY_KEYS = [
  "idToken",
  "token",
  "auth",
  "access_token",
  "refresh_token",
  "code",
  "key",
  "secret",
  "password",
  "email",
];

function scrubString(input: string): string {
  let out = input;
  // Redact email addresses
  out = out.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]");
  // Redact Bearer tokens
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]");
  // Redact JWT tokens (header.payload.signature)
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/g, "[redacted-jwt]");
  // Redact sensitive URL query parameters
  for (const param of SENSITIVE_QUERY_KEYS) {
    const re = new RegExp(`((?:^|[?&])${param}=)[^&#\\s]+`, "gi");
    out = out.replace(re, "$1[redacted]");
  }
  return out;
}

export function scrubPiiValue<T>(value: T, depth = 0): T {
  if (value === null || value === undefined || depth > 5) {
    return value;
  }
  if (typeof value === "string") {
    return scrubString(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubPiiValue(item, depth + 1)) as unknown as T;
  }
  if (typeof value === "object") {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = "[redacted]";
      } else {
        out[k] = scrubPiiValue(v, depth + 1);
      }
    }
    return out as T;
  }
  return value;
}

export function sanitizeSentryBreadcrumb(breadcrumb: Sentry.Breadcrumb): Sentry.Breadcrumb | null {
  if (!breadcrumb) return null;
  // Never record typed input contents (could contain messages, emails, passwords)
  if (breadcrumb.category === "ui.input") {
    return null;
  }
  const cloned: Sentry.Breadcrumb = { ...breadcrumb };
  if (typeof cloned.message === "string") {
    cloned.message = scrubString(cloned.message);
  }
  if (cloned.data && typeof cloned.data === "object") {
    cloned.data = scrubPiiValue(cloned.data);
  }
  return cloned;
}

export function sanitizeSentryEvent<T extends Sentry.Event>(event: T): T | null {
  if (!event) return null;
  const cloned: T = { ...event };

  // Strip user identity completely (no emails, usernames, UIDs, or IP addresses)
  delete cloned.user;

  if (cloned.request) {
    const req = { ...cloned.request };
    if (typeof req.url === "string") {
      req.url = scrubString(req.url);
    }
    if (typeof req.query_string === "string") {
      req.query_string = scrubString(req.query_string);
    } else if (req.query_string && typeof req.query_string === "object") {
      req.query_string = scrubPiiValue(req.query_string);
    }
    if (req.headers && typeof req.headers === "object") {
      const cleanHeaders: Record<string, string> = {};
      for (const [hKey, hVal] of Object.entries(req.headers)) {
        if (!SENSITIVE_KEYS.has(hKey.toLowerCase()) && typeof hVal === "string") {
          cleanHeaders[hKey] = scrubString(hVal);
        }
      }
      req.headers = cleanHeaders;
    }
    delete req.cookies;
    delete req.data;
    cloned.request = req;
  }

  if (cloned.extra) {
    cloned.extra = scrubPiiValue(cloned.extra);
  }
  if (cloned.contexts) {
    cloned.contexts = scrubPiiValue(cloned.contexts);
  }
  if (cloned.tags) {
    cloned.tags = scrubPiiValue(cloned.tags);
  }
  if (typeof cloned.message === "string") {
    cloned.message = scrubString(cloned.message);
  }
  if (cloned.exception?.values) {
    cloned.exception = {
      ...cloned.exception,
      values: cloned.exception.values.map((ex) => ({
        ...ex,
        value: typeof ex.value === "string" ? scrubString(ex.value) : ex.value,
      })),
    };
  }
  if (Array.isArray(cloned.breadcrumbs)) {
    cloned.breadcrumbs = cloned.breadcrumbs
      .map((b) => sanitizeSentryBreadcrumb(b))
      .filter((b): b is Sentry.Breadcrumb => b !== null);
  }

  return cloned;
}

export function getConfiguredSentryDsn(envOverride?: Record<string, string | undefined>): string {
  const raw = envOverride
    ? envOverride.VITE_SENTRY_DSN
    : (import.meta as unknown as { env?: Record<string, string | undefined> })?.env?.VITE_SENTRY_DSN;
  return typeof raw === "string" ? raw.trim() : "";
}

function detectRuntimeSurface(): "android-webview" | "web" {
  if (typeof window === "undefined") return "web";
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string } }).Capacitor;
  if (cap?.isNativePlatform?.() && cap?.getPlatform?.() === "android") {
    return "android-webview";
  }
  if (typeof navigator !== "undefined" && /; wv\)/i.test(navigator.userAgent || "")) {
    return "android-webview";
  }
  return "web";
}

export function initCrashMonitoring(envOverride?: Record<string, string | undefined>): boolean {
  if (sentryInitialized) return true;
  const dsn = getConfiguredSentryDsn(envOverride);
  if (!dsn) {
    return false;
  }

  const mode = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env?.MODE || "production";
  Sentry.init({
    dsn,
    enabled: true,
    environment: mode,
    attachStacktrace: true,
    tracesSampleRate: 0,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    initialScope: {
      tags: {
        surface: detectRuntimeSurface(),
      },
    },
    beforeSend: (event) => sanitizeSentryEvent(event),
    beforeBreadcrumb: (breadcrumb) => sanitizeSentryBreadcrumb(breadcrumb),
  });

  sentryInitialized = true;
  return true;
}

export function captureCrashException(error: unknown, componentStack?: string | null): void {
  if (!sentryInitialized) return;
  Sentry.captureException(error, {
    extra: componentStack ? { componentStack: scrubString(componentStack) } : undefined,
  });
}

export function isCrashMonitoringEnabled(): boolean {
  return sentryInitialized;
}
