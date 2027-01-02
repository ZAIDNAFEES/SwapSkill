import crypto from "crypto";

export interface AuthenticatedUser {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  authTime?: number;
}

export function sanitizeFirebaseProjectId(raw?: string | null, fallback = "swapskill-abbe1"): string {
  if (!raw || typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed.project_id === "string" && parsed.project_id.trim()) {
        return parsed.project_id.trim();
      }
      if (parsed && typeof parsed.projectId === "string" && parsed.projectId.trim()) {
        return parsed.projectId.trim();
      }
    } catch {
      const match = trimmed.match(/"project_id"\s*:\s*"([^"]+)"/);
      if (match && match[1]) return match[1].trim();
    }
  }
  if (/^[a-z0-9-]+$/i.test(trimmed)) {
    return trimmed;
  }
  return fallback;
}

export const CANONICAL_FIREBASE_PROJECT_ID = "swapskill-abbe1";

let warnedProjectEnvOverride = false;
function pinCanonicalProjectId(raw?: string | null, context = "env"): string {
  if (raw && typeof raw === "string") {
    const parsed = sanitizeFirebaseProjectId(raw.replace(/^["']+|["']+$/g, "").trim(), "");
    if (parsed && parsed !== CANONICAL_FIREBASE_PROJECT_ID && !warnedProjectEnvOverride) {
      warnedProjectEnvOverride = true;
      console.warn(
        `[SecurityUtils] Ignoring Firebase project ID override from ${context} ("${parsed}"). Enforcing canonical project "${CANONICAL_FIREBASE_PROJECT_ID}".`
      );
    }
  }
  return CANONICAL_FIREBASE_PROJECT_ID;
}

export const DEFAULT_PROJECT_ID = CANONICAL_FIREBASE_PROJECT_ID;

export const CANONICAL_FIRESTORE_DATABASE_ID = "(default)";

export const DEFAULT_DATABASE_ID = CANONICAL_FIRESTORE_DATABASE_ID;

export const VERIFICATION_ADMIN_EMAIL = "zaidnafees8321@gmail.com";

// Cache of Google's official Firebase Secure Token X.509 signing certificates
const GOOGLE_CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

// Short-lived cache of cryptographically verified tokens (never exceeds token exp or 5 mins)
const verifiedTokenCache = new Map<string, { user: AuthenticatedUser; expiresAt: number }>();

// In-memory weighted sliding-window rate limit buckets.
// Strictly bounded with LRU eviction to prevent memory exhaustion attacks.
// NOTE: Serverless deployments (e.g. Vercel) do not share memory across isolates
// or cold starts; pair with edge/WAF rules or shared Redis/KV for global limits.
interface RateBucket {
  windowStart: number;
  currCount: number;
  prevCount: number;
  expiresAt: number;
}

export const MAX_RATE_BUCKETS = 10_000;
const MAX_RATE_KEY_LENGTH = 256;
const RATE_SWEEP_INTERVAL_MS = 60_000;

const rateBuckets = new Map<string, RateBucket>();
let nextRateSweepAt = 0;

function pruneRateBuckets(now: number): void {
  if (now >= nextRateSweepAt || rateBuckets.size >= MAX_RATE_BUCKETS) {
    nextRateSweepAt = now + RATE_SWEEP_INTERVAL_MS;
    for (const [k, v] of rateBuckets.entries()) {
      if (v.expiresAt <= now) rateBuckets.delete(k);
    }
  }
  while (rateBuckets.size >= MAX_RATE_BUCKETS) {
    const oldestKey = rateBuckets.keys().next().value;
    if (oldestKey === undefined) break;
    rateBuckets.delete(oldestKey);
  }
}

export function __resetRateBucketsForTests(): void {
  rateBuckets.clear();
  nextRateSweepAt = 0;
}

export function __getRateBucketCountForTests(): number {
  return rateBuckets.size;
}

export function checkRateLimit(key: string, maxRequests: number, windowMs: number): {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
} {
  const safeWindowMs = Number.isFinite(windowMs) && windowMs > 0 ? Math.max(1, Math.floor(windowMs)) : 1000;
  if (!Number.isFinite(maxRequests) || maxRequests <= 0) {
    return { allowed: false, remaining: 0, retryAfterSeconds: Math.max(1, Math.ceil(safeWindowMs / 1000)) };
  }

  const now = Date.now();
  const safeKey = String(key || "unknown").slice(0, MAX_RATE_KEY_LENGTH);
  const existing = rateBuckets.get(safeKey);

  if (!existing || existing.expiresAt <= now) {
    if (existing) rateBuckets.delete(safeKey);
    pruneRateBuckets(now);
    rateBuckets.set(safeKey, {
      windowStart: now,
      currCount: 1,
      prevCount: 0,
      expiresAt: now + safeWindowMs * 2,
    });
    return { allowed: true, remaining: Math.max(0, Math.floor(maxRequests - 1)), retryAfterSeconds: 0 };
  }

  const elapsed = now - existing.windowStart;
  if (elapsed >= safeWindowMs * 2) {
    existing.windowStart = now;
    existing.prevCount = 0;
    existing.currCount = 0;
  } else if (elapsed >= safeWindowMs) {
    existing.windowStart += safeWindowMs;
    existing.prevCount = existing.currCount;
    existing.currCount = 0;
  }

  const windowElapsed = Math.max(0, now - existing.windowStart);
  const prevWeight = Math.max(0, 1 - windowElapsed / safeWindowMs);
  const effectiveCount = existing.prevCount * prevWeight + existing.currCount;

  // Refresh LRU recency order
  rateBuckets.delete(safeKey);
  existing.expiresAt = existing.windowStart + safeWindowMs * 2;
  rateBuckets.set(safeKey, existing);

  if (existing.currCount >= maxRequests || effectiveCount + 1 > maxRequests + 1e-9) {
    let retryMs = safeWindowMs - windowElapsed;
    if (existing.currCount < maxRequests && existing.prevCount > 0) {
      const neededWeight = Math.max(0, (maxRequests - 1 - existing.currCount) / existing.prevCount);
      const targetElapsed = (1 - neededWeight) * safeWindowMs;
      retryMs = Math.max(1, targetElapsed - windowElapsed);
    }
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.min(Math.ceil(safeWindowMs / 1000), Math.ceil(retryMs / 1000))),
    };
  }

  existing.currCount += 1;
  const remaining = Math.max(0, Math.floor(maxRequests - (effectiveCount + 1) + 1e-9));
  return { allowed: true, remaining, retryAfterSeconds: 0 };
}

export function getClientIp(req: any): string {
  const xff = req?.headers?.["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    return xff.split(",")[0].trim();
  }
  return String(req?.ip || req?.socket?.remoteAddress || "unknown");
}

function base64UrlDecodeToBuffer(str: string): Buffer {
  const normalized = str.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, "base64");
}

async function fetchGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && certsExpiresAt > now && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }

  const res = await fetch(GOOGLE_CERTS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Google Secure Token certs: HTTP ${res.status}`);
  }
  const cacheControl = res.headers.get("cache-control") || "";
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.min(Number(maxAgeMatch[1]), 21600) : 3600;

  const json = (await res.json()) as Record<string, string>;
  if (json && typeof json === "object" && Object.keys(json).length > 0) {
    cachedCerts = json;
    certsExpiresAt = now + maxAgeSec * 1000;
  }
  return cachedCerts;
}

/**
 * Cryptographically verifies a Firebase ID token JWT using Google's official RS256 X.509 certificates
 * (and validates header, signature, aud, iss, exp, iat, and sub).
 * Never trusts unsigned or decode-only JWT payloads.
 */
export async function verifyFirebaseJwtSignature(token: string): Promise<AuthenticatedUser | null> {
  if (!token || typeof token !== "string") return null;
  const trimmed = token.trim();
  if (!trimmed || trimmed.length > 8192) return null;

  const cached = verifiedTokenCache.get(trimmed);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.user;
  }

  const parts = trimmed.split(".");
  if (parts.length !== 3) return null;

  try {
    const header = JSON.parse(base64UrlDecodeToBuffer(parts[0]).toString("utf8"));
    const payload = JSON.parse(base64UrlDecodeToBuffer(parts[1]).toString("utf8"));

    if (!header || header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
      return null;
    }

    const expectedProject = pinCanonicalProjectId(
      process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID,
      "verifyFirebaseIdTokenStrict"
    );
    const expectedIssuer = `https://securetoken.google.com/${expectedProject}`;
    const nowSec = Math.floor(Date.now() / 1000);

    if (payload.aud !== expectedProject || payload.iss !== expectedIssuer) {
      return null;
    }
    if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
      return null;
    }
    if (typeof payload.iat !== "number" || payload.iat > nowSec + 300) {
      return null;
    }
    const uid = typeof payload.sub === "string" && payload.sub.length > 0 && payload.sub.length <= 128
      ? payload.sub
      : "";
    if (!uid) return null;

    let certs = await fetchGooglePublicCerts(false);
    let certPem = certs[header.kid];
    if (!certPem) {
      certs = await fetchGooglePublicCerts(true);
      certPem = certs[header.kid];
    }
    if (!certPem) {
      return null;
    }

    const signingInput = `${parts[0]}.${parts[1]}`;
    const signatureBuf = base64UrlDecodeToBuffer(parts[2]);
    const verifier = crypto.createVerify("RSA-SHA256");
    verifier.update(signingInput);
    verifier.end();

    const isValidSig = verifier.verify(certPem, signatureBuf);
    if (!isValidSig) {
      return null;
    }

    const user: AuthenticatedUser = {
      uid,
      email: typeof payload.email === "string" ? payload.email : undefined,
      emailVerified: Boolean(payload.email_verified),
      authTime: typeof payload.auth_time === "number" ? payload.auth_time : undefined,
    };

    if (verifiedTokenCache.size > 5000) {
      verifiedTokenCache.clear();
    }
    const ttlMs = Math.min((payload.exp - nowSec) * 1000, 300_000);
    if (ttlMs > 5000) {
      verifiedTokenCache.set(trimmed, { user, expiresAt: Date.now() + ttlMs });
    }
    return user;
  } catch {
    return null;
  }
}

/**
 * Fallback cryptographic check via Firebase Identity Toolkit `accounts:lookup`
 * (only returns trusted user when lookupRes.ok === true and localId matches).
 */
export async function verifyFirebaseTokenViaIdentityToolkit(token: string): Promise<AuthenticatedUser | null> {
  if (!token || typeof token !== "string") return null;
  const apiKey = process.env.FIREBASE_WEB_API_KEY || process.env.VITE_FIREBASE_API_KEY || "";
  if (!apiKey) return null;

  try {
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: token.trim() }),
      }
    );
    if (!lookupRes.ok) return null;
    const data: any = await lookupRes.json();
    const apiUser = data?.users?.[0];
    if (!apiUser?.localId) return null;
    return {
      uid: String(apiUser.localId),
      email: typeof apiUser.email === "string" ? apiUser.email : undefined,
      emailVerified: Boolean(apiUser.emailVerified),
    };
  } catch {
    return null;
  }
}

export async function verifyFirebaseIdTokenStrict(token: string): Promise<AuthenticatedUser | null> {
  const sigVerified = await verifyFirebaseJwtSignature(token);
  if (sigVerified) return sigVerified;
  return verifyFirebaseTokenViaIdentityToolkit(token);
}

export function extractBearerOrBodyToken(req: any): string {
  const authHeader = req?.headers?.authorization || req?.headers?.Authorization;
  if (typeof authHeader === "string" && authHeader.trim()) {
    return authHeader.startsWith("Bearer ") ? authHeader.substring(7).trim() : authHeader.trim();
  }
  let body = req?.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      body = undefined;
    }
  }
  if (body && typeof body.idToken === "string" && body.idToken.trim()) {
    return body.idToken.trim();
  }
  return "";
}

const NAMED_DATABASE_ID = CANONICAL_FIRESTORE_DATABASE_ID;
let warnedDbEnvOverride = false;

export function getCandidateDatabaseIds(_req?: any): string[] {
  const envDb = (process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || "").trim();
  if (envDb && envDb !== NAMED_DATABASE_ID && !warnedDbEnvOverride) {
    warnedDbEnvOverride = true;
    console.warn(
      `[SecurityUtils] Ignoring FIREBASE_DATABASE_ID/VITE_FIREBASE_DATABASE_ID override ("${envDb}"). Enforcing canonical database "${NAMED_DATABASE_ID}".`
    );
  }
  return [NAMED_DATABASE_ID];
}

export function isValidFirestoreDocId(id: unknown): id is string {
  if (typeof id !== "string") return false;
  const trimmed = id.trim();
  return (
    trimmed.length >= 1 &&
    trimmed.length <= 256 &&
    !trimmed.includes("/") &&
    !trimmed.includes("\\") &&
    !trimmed.includes("..")
  );
}

function normalizeOrigin(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed || trimmed === "*") return "";
  if (
    /^https?:\/\//i.test(trimmed) ||
    /^capacitor:\/\//i.test(trimmed) ||
    /^ionic:\/\//i.test(trimmed)
  ) {
    return trimmed.toLowerCase();
  }
  return `https://${trimmed.toLowerCase()}`;
}

export function getAllowedOriginsSet(): Set<string> {
  const isProduction = process.env.NODE_ENV === "production";
  const explicitEnvOrigins = [
    process.env.CORS_ORIGIN || "",
    process.env.ALLOWED_ORIGINS || "",
    process.env.FRONTEND_URL || "",
    process.env.VERCEL_FRONTEND_URL || "",
    process.env.PUBLIC_APP_URL || "",
    process.env.VITE_PUBLIC_APP_URL || "",
    process.env.VERCEL_URL || "",
  ]
    .flatMap((entry) => entry.split(","))
    .map(normalizeOrigin)
    .filter(Boolean);

  return new Set<string>([
    ...explicitEnvOrigins,
    "https://swap-skill1.vercel.app",
    "https://swapskill.ai.studio",
    "https://swapskill.app",
    "https://www.swapskill.app",
    "https://localhost",
    "capacitor://localhost",
    "ionic://localhost",
    "http://localhost",
    ...(!isProduction
      ? [
          "http://localhost:3000",
          "http://127.0.0.1:3000",
          "http://localhost:5173",
          "http://127.0.0.1:5173",
        ]
      : []),
  ]);
}

/**
 * Applies strict origin-validated CORS headers on serverless endpoints.
 * Never sets `Access-Control-Allow-Origin: *` alongside `Access-Control-Allow-Credentials: true`.
 */
export function applyStrictCors(
  req: any,
  res: any,
  methods = "GET,POST,OPTIONS"
): { preflightHandled: boolean; originAllowed: boolean } {
  res.setHeader("Vary", "Origin");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const rawOrigin = typeof req?.headers?.origin === "string" ? req.headers.origin.trim() : "";

  if (!rawOrigin) {
    if (req?.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", methods);
      res.setHeader(
        "Access-Control-Allow-Headers",
        "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-SwapSkill-Db-Id, X-Firebase-AppCheck"
      );
      res.status(204).end();
      return { preflightHandled: true, originAllowed: true };
    }
    return { preflightHandled: false, originAllowed: true };
  }

  const normalizedReqOrigin = rawOrigin.replace(/\/+$/, "").toLowerCase();
  const reqHost =
    typeof req?.headers?.host === "string" ? req.headers.host.trim().toLowerCase() : "";
  const forwardedHostRaw =
    typeof req?.headers?.["x-forwarded-host"] === "string"
      ? req.headers["x-forwarded-host"]
      : "";
  const forwardedHost = forwardedHostRaw.split(",")[0]?.trim().toLowerCase() || "";

  const isSameHostOrigin =
    (Boolean(reqHost) &&
      (normalizedReqOrigin === `https://${reqHost}` || normalizedReqOrigin === `http://${reqHost}`)) ||
    (Boolean(forwardedHost) &&
      (normalizedReqOrigin === `https://${forwardedHost}` ||
        normalizedReqOrigin === `http://${forwardedHost}`));

  const isAllowed = getAllowedOriginsSet().has(normalizedReqOrigin) || isSameHostOrigin;
  if (isAllowed) {
    res.setHeader("Access-Control-Allow-Origin", rawOrigin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", methods);
    res.setHeader(
      "Access-Control-Allow-Headers",
      "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-SwapSkill-Db-Id, X-Firebase-AppCheck"
    );
    if (req?.method === "OPTIONS") {
      res.status(204).end();
      return { preflightHandled: true, originAllowed: true };
    }
    return { preflightHandled: false, originAllowed: true };
  }

  if (req?.method === "OPTIONS") {
    res.status(403).json({ error: "CORS origin not allowed" });
    return { preflightHandled: true, originAllowed: false };
  }
  return { preflightHandled: false, originAllowed: false };
}

function base64UrlEncode(str: string | Buffer): string {
  return Buffer.from(str)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizePrivateKeyPem(rawKey: unknown): string {
  if (typeof rawKey !== "string") return "";
  return stripWrappingQuotes(rawKey)
    .replace(/\\\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n")
    .trim();
}

export function getServiceAccountCredentials(): {
  project_id: string;
  client_email: string;
  private_key: string;
} | null {
  const envRaw =
    process.env.FIREBASE_SERVICE_ACCOUNT ||
    process.env.FCM_SERVICE_ACCOUNT_KEY ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON;

  if (envRaw && typeof envRaw === "string" && envRaw.trim()) {
    const trimmedRaw = envRaw.trim();
    const unquotedRaw = stripWrappingQuotes(trimmedRaw);
    const candidates = [trimmedRaw, unquotedRaw];
    for (const baseStr of [trimmedRaw, unquotedRaw]) {
      try {
        const decoded = Buffer.from(baseStr, "base64").toString("utf8").trim();
        if (decoded.startsWith("{")) candidates.push(decoded);
      } catch {
        // ignore non-base64 strings
      }
    }

    for (const candidate of candidates) {
      if (!candidate) continue;
      try {
        let parsed: any = JSON.parse(candidate);
        if (typeof parsed === "string") {
          parsed = JSON.parse(parsed);
        }
        const clientEmail = typeof parsed?.client_email === "string" ? parsed.client_email.trim() : "";
        const privateKey = normalizePrivateKeyPem(parsed?.private_key);
        if (clientEmail && privateKey) {
          return {
            project_id: pinCanonicalProjectId(
              parsed.project_id || process.env.FIREBASE_PROJECT_ID,
              "service_account"
            ),
            client_email: clientEmail,
            private_key: privateKey,
          };
        }
      } catch {
        // try next form
      }
    }
  }

  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL
    ? stripWrappingQuotes(process.env.FIREBASE_CLIENT_EMAIL)
    : "";
  const privateKey = process.env.FIREBASE_PRIVATE_KEY
    ? normalizePrivateKeyPem(process.env.FIREBASE_PRIVATE_KEY)
    : "";
  if (clientEmail && privateKey) {
    return {
      project_id: pinCanonicalProjectId(
        process.env.FIREBASE_PROJECT_ID,
        "FIREBASE_PROJECT_ID"
      ),
      client_email: clientEmail,
      private_key: privateKey,
    };
  }

  return null;
}

let cachedSaToken: string | null = null;
let saTokenExpiresAt = 0;

export async function getGoogleOAuthAccessToken(): Promise<{
  token: string;
  projectId: string;
} | null> {
  const sa = getServiceAccountCredentials();
  if (!sa) return null;

  const now = Math.floor(Date.now() / 1000);
  if (cachedSaToken && saTokenExpiresAt > now + 120) {
    return { token: cachedSaToken, projectId: sa.project_id };
  }

  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore",
      aud: "https://oauth2.googleapis.com/token",
      exp: now + 3600,
      iat: now,
    })
  );

  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${claimSet}`);
  const signature = base64UrlEncode(signer.sign(sa.private_key));
  const assertion = `${header}.${claimSet}.${signature}`;

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${assertion}`,
  });

  if (!tokenRes.ok) {
    return null;
  }

  const data: any = await tokenRes.json();
  if (!data?.access_token) return null;
  cachedSaToken = data.access_token;
  saTokenExpiresAt = now + (Number(data.expires_in) || 3600);
  return { token: cachedSaToken!, projectId: sa.project_id };
}

let cachedIdToolkitToken: string | null = null;
let idToolkitTokenExpiresAt = 0;

/**
 * Obtains a short-lived OAuth2 access token scoped strictly to Google Identity Toolkit
 * (Firebase Auth Admin REST API) so server routes can revoke tokens and delete Auth users
 * without loading the Admin Auth SDK's ESM-only transitive dependency on Vercel.
 */
export async function getGoogleIdentityToolkitAccessToken(): Promise<{
  token: string;
  projectId: string;
} | null> {
  const sa = getServiceAccountCredentials();
  if (!sa) return null;

  const now = Math.floor(Date.now() / 1000);
  if (cachedIdToolkitToken && idToolkitTokenExpiresAt > now + 120) {
    return { token: cachedIdToolkitToken, projectId: sa.project_id };
  }

  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/identitytoolkit",
      aud: "https://oauth2.googleapis.com/token",
      exp: now + 3600,
      iat: now,
    })
  );

  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${claimSet}`);
  const signature = base64UrlEncode(signer.sign(sa.private_key));
  const assertion = `${header}.${claimSet}.${signature}`;

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${assertion}`,
  });

  if (!tokenRes.ok) {
    return null;
  }

  const data: any = await tokenRes.json();
  if (!data?.access_token) return null;
  cachedIdToolkitToken = data.access_token;
  idToolkitTokenExpiresAt = now + (Number(data.expires_in) || 3600);
  return { token: cachedIdToolkitToken!, projectId: sa.project_id };
}

/**
 * Sanitizes an FCM `data` payload so every value is a string, base64 `data:` image URLs
 * are stripped (preventing 10KB-50KB avatar strings from overflowing FCM's 4096-byte limit),
 * and total serialized JSON size stays safely below FCM's 4096-byte cap.
 */
export function sanitizeFcmDataPayload(raw: Record<string, any>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw || {})) {
    if (v === undefined || v === null) continue;
    let str = typeof v === "object" ? JSON.stringify(v) : String(v);
    const trimmed = str.trim();
    const isMediaField = /photo|icon|avatar|image/i.test(k);
    if (/^data:/i.test(trimmed) || (isMediaField && trimmed.length > 1000)) {
      str = "";
    } else if (k === "fullMessage" && str.length > 800) {
      str = str.slice(0, 800);
    } else if ((k === "body" || k === "message") && str.length > 450) {
      str = str.slice(0, 450);
    } else if ((k === "title" || k === "callerName" || k === "senderName" || k === "skillName") && str.length > 160) {
      str = str.slice(0, 160);
    } else if (k === "backendUrl" && str.length > 256) {
      str = str.slice(0, 256);
    }
    result[k] = str;
  }

  const MAX_BYTES = 3500;
  const droppableOrder = [
    "receiverPhoto",
    "callerPhoto",
    "senderPhoto",
    "icon",
    "fullMessage",
    "skillName",
    "backendUrl",
  ];
  for (const key of droppableOrder) {
    if (Buffer.byteLength(JSON.stringify(result), "utf8") <= MAX_BYTES) break;
    if (key in result && result[key]) {
      result[key] = "";
    }
  }
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > MAX_BYTES && result.body) {
    result.body = result.body.slice(0, 120);
  }
  return result;
}

/**
 * Validates and resolves backendUrl to an allowlisted HTTPS SwapSkill origin or request host,
 * preventing untrusted host reflection into push notifications.
 */
export function resolveSafeBackendUrl(req: any, candidateUrl?: unknown): string {
  const forwardedHostRaw =
    typeof req?.headers?.["x-forwarded-host"] === "string" ? req.headers["x-forwarded-host"] : "";
  const forwardedHost = forwardedHostRaw.split(",")[0]?.trim().toLowerCase() || "";
  const reqHost = (forwardedHost || (typeof req?.headers?.host === "string" ? req.headers.host.trim().toLowerCase() : ""))
    .replace(/\/+$/, "");

  const allowedOrigins = getAllowedOriginsSet();
  if (typeof candidateUrl === "string" && candidateUrl.trim()) {
    try {
      const parsed = new URL(candidateUrl.trim());
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
        const origin = parsed.origin.toLowerCase();
        const isSameReqHost =
          Boolean(reqHost) &&
          !reqHost.includes("localhost") &&
          !reqHost.startsWith("127.0.0.1") &&
          (parsed.host.toLowerCase() === reqHost || parsed.hostname.toLowerCase() === reqHost);
        if (allowedOrigins.has(origin) || isSameReqHost) {
          return origin;
        }
      }
    } catch {
      // Fall back to safe server host below
    }
  }

  if (reqHost && !reqHost.includes("localhost") && !reqHost.startsWith("127.0.0.1")) {
    return `https://${reqHost}`;
  }
  return "https://swapskill.ai.studio";
}

export function sanitizeServerError(err: unknown, fallback: string): string {
  if (process.env.NODE_ENV === "production") {
    return fallback;
  }
  const msg = typeof (err as any)?.message === "string" ? (err as any).message.trim() : "";
  if (!msg || msg.length > 200 || /credential|token|private_key|secret|password|stack/i.test(msg)) {
    return fallback;
  }
  return msg;
}

export type AppCheckEnforcementMode = "off" | "monitor" | "enforce";

const loggedAppCheckWarnings = new Set<string>();

function warnAppCheckOnce(key: string, message: string): void {
  if (loggedAppCheckWarnings.has(key)) return;
  if (loggedAppCheckWarnings.size >= 32) return;
  loggedAppCheckWarnings.add(key);
  console.warn(`[AppCheck] ${message}`);
}

export function __resetAppCheckWarningsForTests(): void {
  loggedAppCheckWarnings.clear();
}

function isProductionRuntime(): boolean {
  return (
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL === "1" ||
    process.env.VERCEL_ENV === "production"
  );
}

export function getAppCheckEnforcementMode(): AppCheckEnforcementMode {
  const raw = String(process.env.APP_CHECK_ENFORCEMENT ?? "").trim().toLowerCase();
  if (raw === "enforce" || raw === "monitor") return raw;
  if (raw === "off") {
    if (isProductionRuntime()) {
      warnAppCheckOnce(
        "prod-explicit-off",
        "APP_CHECK_ENFORCEMENT=off is explicitly configured in production; App Check verification is bypassed until set to monitor or enforce."
      );
    }
    return "off";
  }
  if (isProductionRuntime()) {
    warnAppCheckOnce(
      raw ? "prod-invalid-default-monitor" : "prod-unset-default-monitor",
      raw
        ? `Invalid APP_CHECK_ENFORCEMENT value "${raw.slice(0, 32)}" in production; defaulting to "monitor" instead of "off".`
        : 'APP_CHECK_ENFORCEMENT is unset in production; defaulting to "monitor" instead of "off". Set APP_CHECK_ENFORCEMENT=enforce once Web/Android App Check tokens are active.'
    );
    return "monitor";
  }
  return "off";
}

export async function evaluateAppCheckHeader(
  req: any,
  adminApp?: any
): Promise<{ allowed: boolean; mode: AppCheckEnforcementMode; statusCode?: number; error?: string }> {
  const mode = getAppCheckEnforcementMode();
  const token =
    typeof req?.headers?.["x-firebase-appcheck"] === "string"
      ? req.headers["x-firebase-appcheck"].trim()
      : "";

  if (mode === "off") {
    return { allowed: true, mode };
  }

  if (!token) {
    if (mode === "enforce") {
      return {
        allowed: false,
        mode,
        statusCode: 401,
        error: "App Check verification required.",
      };
    }
    warnAppCheckOnce(
      "missing-token-monitor",
      "Request received without x-firebase-appcheck header while in monitor mode. Enable App Check on Web/Android clients before switching to enforce."
    );
    return { allowed: true, mode };
  }

  let verifierApp = adminApp;
  if (!verifierApp) {
    try {
      const { getApps } = await import("firebase-admin/app");
      const apps = getApps();
      if (apps.length > 0) verifierApp = apps[0];
    } catch {
      // leave verifierApp undefined
    }
  }

  if (!verifierApp) {
    if (mode === "enforce") {
      return { allowed: false, mode, statusCode: 503, error: "App Check verifier unavailable." };
    }
    warnAppCheckOnce(
      "verifier-unavailable-monitor",
      "Firebase Admin verifier unavailable for App Check token validation in monitor mode."
    );
    return { allowed: true, mode };
  }

  try {
    const { getAppCheck } = await import("firebase-admin/app-check");
    await getAppCheck(verifierApp).verifyToken(token);
    return { allowed: true, mode };
  } catch {
    if (mode === "enforce") {
      return {
        allowed: false,
        mode,
        statusCode: 401,
        error: "Invalid Firebase App Check token.",
      };
    }
    warnAppCheckOnce(
      "invalid-token-monitor",
      "Invalid or expired x-firebase-appcheck token observed in monitor mode."
    );
    return { allowed: true, mode };
  }
}

export function buildContentSecurityPolicy(isProduction = process.env.NODE_ENV === "production"): string {
  const scriptSrc = [
    "'self'",
    "https://apis.google.com",
    "https://www.gstatic.com",
    "https://www.google.com",
    "https://www.recaptcha.net",
    ...(isProduction ? [] : ["'unsafe-inline'", "'unsafe-eval'"]),
  ].join(" ");

  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https:",
    "connect-src 'self' https: wss: ws: https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.ingest.de.sentry.io",
    "frame-src 'self' https://*.firebaseapp.com https://*.web.app https://accounts.google.com https://www.google.com https://www.recaptcha.net",
    "frame-ancestors 'self' https://aistudio.google.com https://*.aistudio.google.com https://*.google.com https://*.googleusercontent.com",
    "object-src 'none'",
    "base-uri 'self'",
  ].join("; ");
}

export function buildSecurityHeaders(isProduction = process.env.NODE_ENV === "production"): Record<string, string> {
  return {
    "Content-Security-Policy": buildContentSecurityPolicy(isProduction),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "Permissions-Policy": "camera=(self), microphone=(self), display-capture=(self), geolocation=()",
    "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
  };
}

export function applySecurityHeaders(res: any, isProduction = process.env.NODE_ENV === "production"): void {
  const headers = buildSecurityHeaders(isProduction);
  for (const [name, value] of Object.entries(headers)) {
    res.setHeader(name, value);
  }
}



