export type SwapLogLevel = "warn" | "error";

export interface SwapLogEntry {
  ts: number;
  level: SwapLogLevel;
  scope: string;
  code?: string;
  message: string;
  extra?: Record<string, string | number | boolean>;
}

const MAX_BUFFER_SIZE = 200;
const logBuffer: SwapLogEntry[] = [];

const SENSITIVE_KEY_RE =
  /(token|auth|secret|password|passwd|email|phone|message|text|body|content|payload|cookie|key|credential|photo|avatar|uid|userId)/i;

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._-]+/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g;
const QUERY_SECRET_RE = /([?&](?:token|key|apiKey|access_token|idToken|refreshToken)=)[^&\s]+/gi;

function scrubText(raw: string): string {
  return raw
    .replace(JWT_RE, "[redacted-jwt]")
    .replace(BEARER_RE, "Bearer [redacted]")
    .replace(QUERY_SECRET_RE, "$1[redacted]")
    .replace(EMAIL_RE, "[redacted-email]")
    .slice(0, 300);
}

function extractErrorMeta(err: unknown): { code?: string; message: string } {
  if (err == null) {
    return { message: "Unknown error" };
  }
  if (typeof err === "string") {
    return { message: scrubText(err) };
  }
  if (typeof err === "object") {
    const obj = err as { code?: unknown; name?: unknown; message?: unknown; status?: unknown };
    let code: string | undefined;
    if (typeof obj.code === "string" || typeof obj.code === "number") {
      code = String(obj.code).slice(0, 64);
    } else if (typeof obj.status === "number") {
      code = `HTTP_${obj.status}`;
    } else if (typeof obj.name === "string" && obj.name !== "Error") {
      code = obj.name.slice(0, 64);
    }
    const rawMsg =
      typeof obj.message === "string"
        ? obj.message
        : typeof obj.name === "string"
        ? obj.name
        : "Unexpected error";
    return {
      ...(code ? { code } : {}),
      message: scrubText(rawMsg),
    };
  }
  return { message: scrubText(String(err)) };
}

function sanitizeExtra(
  extra?: Record<string, unknown>
): Record<string, string | number | boolean> | undefined {
  if (!extra || typeof extra !== "object") return undefined;
  const out: Record<string, string | number | boolean> = {};
  let hasKeys = false;
  for (const [k, v] of Object.entries(extra)) {
    if (SENSITIVE_KEY_RE.test(k)) continue;
    if (typeof v === "number" || typeof v === "boolean") {
      out[k] = v;
      hasKeys = true;
    } else if (typeof v === "string") {
      out[k] = scrubText(v).slice(0, 80);
      hasKeys = true;
    }
  }
  return hasKeys ? out : undefined;
}

function pushEntry(entry: SwapLogEntry): void {
  if (logBuffer.length >= MAX_BUFFER_SIZE) {
    logBuffer.shift();
  }
  logBuffer.push(entry);
}

export function logWarn(
  scope: string,
  err?: unknown,
  extra?: Record<string, unknown>
): void {
  const { code, message } = extractErrorMeta(err);
  const safeExtra = sanitizeExtra(extra);
  pushEntry({
    ts: Date.now(),
    level: "warn",
    scope,
    ...(code ? { code } : {}),
    message,
    ...(safeExtra ? { extra: safeExtra } : {}),
  });
  const prefix = code ? `[${scope}] (${code})` : `[${scope}]`;
  if (safeExtra) {
    console.warn(prefix, message, safeExtra);
  } else {
    console.warn(prefix, message);
  }
}

export function logError(
  scope: string,
  err?: unknown,
  extra?: Record<string, unknown>
): void {
  const { code, message } = extractErrorMeta(err);
  const safeExtra = sanitizeExtra(extra);
  pushEntry({
    ts: Date.now(),
    level: "error",
    scope,
    ...(code ? { code } : {}),
    message,
    ...(safeExtra ? { extra: safeExtra } : {}),
  });
  const prefix = code ? `[${scope}] (${code})` : `[${scope}]`;
  if (safeExtra) {
    console.error(prefix, message, safeExtra);
  } else {
    console.error(prefix, message);
  }
}

export function getSwapDebugLogs(): SwapLogEntry[] {
  return [...logBuffer];
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    // malformed cached JSON: return caller fallback
    return fallback;
  }
}

declare global {
  interface Window {
    __swapDebugLogs?: () => SwapLogEntry[];
  }
}

if (typeof window !== "undefined") {
  window.__swapDebugLogs = getSwapDebugLogs;
}
