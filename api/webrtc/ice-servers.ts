import { App, cert, getApps, initializeApp } from "firebase-admin/app";
import { Firestore, getFirestore } from "firebase-admin/firestore";
import {
  applyStrictCors,
  checkRateLimit,
  DEFAULT_DATABASE_ID,
  DEFAULT_PROJECT_ID,
  evaluateAppCheckHeader,
  extractBearerOrBodyToken,
  getClientIp,
  getServiceAccountCredentials,
  verifyFirebaseIdTokenStrict,
} from "../../server/securityUtils.js";

/**
 * WebRTC ICE Servers Configuration & Multi-Provider Resolver
 *
 * Robustly resolves STUN and server-side TURN ICE servers for peer-to-peer audio,
 * video, and screen-sharing sessions with strict credential isolation.
 */

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export type TurnDiagnosticCode =
  | "ok"
  | "turn_not_configured"
  | "turn_credentials_unavailable"
  | "turn_auth_failed";

export interface IceServersResolutionResult {
  iceServers: IceServerConfig[];
  turnEnabled: boolean;
  turnConfigured: boolean;
  turnProvider: "metered" | "custom" | null;
  turnDiagnosticCode: TurnDiagnosticCode;
  stunServerCount?: number;
  turnServerCount?: number;
  diagnostic: string;
  timestamp: number;
}

/**
 * High-reliability STUN endpoints for initial direct peer NAT discovery.
 * Excluded dead host stun.relay.metered.ca:80 which fails DNS resolution on Android devices.
 */
export const DEFAULT_STUN_SERVERS: string[] = [
  "stun:stun.l.google.com:19302",
  "stun:stun1.l.google.com:19302",
  "stun:stun.cloudflare.com:3478",
];

/**
 * Normalizes TURN URLs only. Never converts a STUN (`stun:` / `stuns:`) URL into a TURN URL.
 */
export function normalizeTurnUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  let url = rawUrl.trim();
  if (!url) return "";

  url = url.replace(/\/+$/, "");

  // Never coerce a STUN URL into TURN — STUN belongs in normalizeStunUrl only.
  if (/^stuns?:(\/\/)?/i.test(url)) {
    return "";
  }

  // Reject HTTP/HTTPS API endpoints (those belong in dynamic Metered API fetch, never TURN ICE URLs)
  if (/^https?:\/\//i.test(url)) {
    return "";
  }

  // Reject obsolete ExpressTurn hosts if present in legacy generic env vars
  if (/expressturn\.com/i.test(url)) {
    return "";
  }

  if (/^turns?:\/\//i.test(url)) {
    url = url.replace(/^turn:\/\//i, "turn:").replace(/^turns:\/\//i, "turns:");
  }

  if (/[\s@]/.test(url)) {
    return "";
  }

  if (/^turns?:/i.test(url)) {
    return /^turns?:[^:\s]+(?::\d+)?(?:\?.*)?$/i.test(url) ? url : "";
  }

  const isSecure =
    /:5349\b/i.test(url) ||
    /transport=(tls|tcp-tls)/i.test(url) ||
    /\bturns\b/i.test(url);

  const normalized = `${isSecure ? "turns:" : "turn:"}${url}`;
  return /^turns?:[^:\s]+(?::\d+)?(?:\?.*)?$/i.test(normalized) ? normalized : "";
}

export function normalizeTurnUrls(input: string | string[] | undefined | null): string[] {
  if (!input) return [];
  let rawList: string[] = [];
  if (Array.isArray(input)) {
    rawList = input.map((s) => String(s ?? "").trim());
  } else {
    const trimmed = input.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          rawList = parsed.map((s) => String(s ?? "").trim());
        }
      } catch (_) {}
    }
    if (rawList.length === 0) {
      rawList = trimmed.split(/[\n,;]+/).map((s) => s.replace(/^["'\[\]]+|["'\[\]]+$/g, "").trim());
    }
  }

  const result: string[] = [];
  for (const item of rawList) {
    const normalized = normalizeTurnUrl(item);
    if (normalized && !result.includes(normalized)) {
      result.push(normalized);
    }
  }
  return result;
}

export function normalizeStunUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  let url = rawUrl.trim().replace(/\/+$/, "");
  if (!url) return "";

  // Reject dead stun.relay.metered.ca host
  if (/stun\.relay\.metered\.ca/i.test(url)) {
    return "";
  }

  if (/^turns?:(\/\/)?/i.test(url)) {
    return "";
  }

  if (/^stuns?:\/\//i.test(url)) {
    url = url.replace(/^stun:\/\//i, "stun:").replace(/^stuns:\/\//i, "stuns:");
  }
  if (/^stuns?:/i.test(url)) {
    return url;
  }
  const isSecure = /:5349\b/i.test(url);
  return `${isSecure ? "stuns:" : "stun:"}${url}`;
}

export function normalizeStunUrls(input: string | string[] | undefined | null): string[] {
  if (!input) return [];
  const rawList = Array.isArray(input)
    ? input
    : input.split(/[\n,;]+/).map((s) => s.trim());

  const result: string[] = [];
  for (const item of rawList) {
    const normalized = normalizeStunUrl(item);
    if (normalized && !result.includes(normalized)) {
      result.push(normalized);
    }
  }
  return result;
}

export const METERED_DEFAULT_TURN_URLS: string[] = [
  "turn:global.relay.metered.ca:3478",
  "turn:global.relay.metered.ca:443",
  "turn:global.relay.metered.ca:80",
  "turn:global.relay.metered.ca:3478?transport=tcp",
  "turn:global.relay.metered.ca:443?transport=tcp",
  "turn:global.relay.metered.ca:80?transport=tcp",
  "turns:global.relay.metered.ca:443?transport=tcp",
];

export const METERED_STANDARD_TURN_URLS: string[] = [
  "turn:standard.relay.metered.ca:3478",
  "turn:standard.relay.metered.ca:443",
  "turn:standard.relay.metered.ca:80",
  "turn:standard.relay.metered.ca:3478?transport=tcp",
  "turn:standard.relay.metered.ca:443?transport=tcp",
  "turn:standard.relay.metered.ca:80?transport=tcp",
  "turns:standard.relay.metered.ca:443?transport=tcp",
];

function getTurnUrlReliabilityRank(url: string): number {
  const lower = url.toLowerCase();
  if (/^turns:/i.test(lower)) return 6;
  const isTcp = /transport=tcp/i.test(lower);
  const is3478 = /:3478(?:\?|$)/i.test(lower);
  const is443 = /:443(?:\?|$)/i.test(lower);
  if (!isTcp) {
    if (is3478) return 0; // TURN UDP 3478 first
    if (is443) return 1;
    return 2; // TURN UDP 80 / other
  }
  if (is3478) return 3;
  if (is443) return 4;
  return 5;
}

export function orderTurnUrlsForReliability(urls: string[]): string[] {
  const deduped: string[] = [];
  for (const u of urls) {
    if (u && !deduped.includes(u)) {
      deduped.push(u);
    }
  }
  return deduped
    .map((url, idx) => ({ url, idx, rank: getTurnUrlReliabilityRank(url) }))
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.idx - b.idx))
    .map((item) => item.url);
}

/**
 * Resolves STUN + configured server-only TURN servers with strict credential isolation.
 * Primary relay provider: Metered (METERED_TURN_USERNAME + METERED_TURN_CREDENTIAL).
 * Never embeds hardcoded TURN credentials in source control or exposes secrets on errors.
 */
export function getResolvedIceServers(): IceServersResolutionResult {
  const iceServers: IceServerConfig[] = [];

  // 1. STUN Servers
  const defaultStuns = normalizeStunUrls(DEFAULT_STUN_SERVERS);
  const customStunRaw = process.env.STUN_URL || process.env.STUN_URLS;
  const customStuns = customStunRaw ? normalizeStunUrls(customStunRaw) : [];
  const combinedStuns = [...defaultStuns];
  for (const s of customStuns) {
    if (!combinedStuns.includes(s)) {
      combinedStuns.push(s);
    }
  }
  for (const stunUrl of combinedStuns) {
    iceServers.push({ urls: stunUrl });
  }

  // 2. Discover Provider Environment Variables (server-only env vars)
  const envMeteredUrl = (
    process.env.METERED_TURN_URL ||
    process.env.METERED_URL ||
    process.env.METERED_TURN_URLS ||
    process.env.METERED_URLS ||
    ""
  ).trim();
  const envMeteredUsername = (
    process.env.METERED_TURN_USERNAME ||
    process.env.METERED_USERNAME ||
    process.env.METERED_USER ||
    ""
  ).trim();
  const envMeteredCredential = (
    process.env.METERED_TURN_CREDENTIAL ||
    process.env.METERED_CREDENTIAL ||
    process.env.METERED_PASSWORD ||
    process.env.METERED_SECRET ||
    ""
  ).trim();

  const envGenericTurnUrl = (process.env.TURN_URL || process.env.COTURN_URL || "").trim();
  const envGenericTurnUsername = (process.env.TURN_USERNAME || process.env.COTURN_USERNAME || "").trim();
  const envGenericTurnCredential = (
    process.env.TURN_CREDENTIAL ||
    process.env.TURN_PASSWORD ||
    process.env.COTURN_PASSWORD ||
    ""
  ).trim();

  const isGenericMetered = /metered\.ca|metered/i.test(envGenericTurnUrl);
  let turnProvider: "metered" | "custom" | null = null;

  // 3. Metered Primary Relay Provider (only when non-empty username & credential are configured)
  let meteredUrls: string[] = [];
  const meteredUser = envMeteredUsername || (isGenericMetered ? envGenericTurnUsername : "");
  const meteredPass = envMeteredCredential || (isGenericMetered ? envGenericTurnCredential : "");

  const usedDefaultMeteredList = !envMeteredUrl && !isGenericMetered && Boolean(meteredUser && meteredPass);

  if (envMeteredUrl) {
    meteredUrls = orderTurnUrlsForReliability(normalizeTurnUrls(envMeteredUrl));
  } else if (isGenericMetered) {
    meteredUrls = orderTurnUrlsForReliability(normalizeTurnUrls(envGenericTurnUrl));
  } else if (meteredUser && meteredPass) {
    meteredUrls = [...METERED_DEFAULT_TURN_URLS];
  }

  // Ensure custom Metered URL lists also include turns:...:443?transport=tcp as last-resort
  if (meteredUrls.length > 0 && !meteredUrls.some((u) => /^turns:.*:443\?transport=tcp$/i.test(u))) {
    meteredUrls = orderTurnUrlsForReliability([
      ...meteredUrls,
      "turns:global.relay.metered.ca:443?transport=tcp",
    ]);
  }

  if (meteredUrls.length > 0 && meteredUser && meteredPass) {
    iceServers.push({
      urls: meteredUrls,
      username: meteredUser,
      credential: meteredPass,
    });
    if (usedDefaultMeteredList) {
      iceServers.push({
        urls: [...METERED_STANDARD_TURN_URLS],
        username: meteredUser,
        credential: meteredPass,
      });
    }
    turnProvider = "metered";
  }

  // 4. Optional Custom Coturn / Generic Relay Provider (excludes Metered & obsolete ExpressTurn)
  if (envGenericTurnUrl && !isGenericMetered) {
    const customCoturnUrls = normalizeTurnUrls(envGenericTurnUrl);
    if (customCoturnUrls.length > 0 && envGenericTurnUsername && envGenericTurnCredential) {
      iceServers.push({
        urls: customCoturnUrls,
        username: envGenericTurnUsername,
        credential: envGenericTurnCredential,
      });
      if (!turnProvider) turnProvider = "custom";
    }
  }

  const turnConfigured = iceServers.some((s) => {
    const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
    return (
      urls.some((u) => /^turns?:/i.test(u)) &&
      typeof s.username === "string" &&
      s.username.trim().length > 0 &&
      typeof s.credential === "string" &&
      s.credential.trim().length > 0
    );
  });

  const missingVars: string[] = [];
  if (!meteredUser && !turnConfigured) missingVars.push("METERED_TURN_USERNAME");
  if (!meteredPass && !turnConfigured) missingVars.push("METERED_TURN_CREDENTIAL");

  const diagnostic = turnConfigured
    ? `TURN relay credentials configured (${turnProvider}). Runtime relay availability must be confirmed via ICE relay candidate gathering.`
    : `TURN relay credentials not configured on backend (missing ${
        missingVars.length > 0 ? missingVars.join(", ") : "METERED_TURN_USERNAME, METERED_TURN_CREDENTIAL"
      }). Returning STUN-only servers; calls across symmetric NATs or different networks require valid TURN credentials.`;

  const stunServerCount = iceServers.filter((s) => {
    const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
    return urls.some((u) => /^stuns?:/i.test(u));
  }).length;
  const turnServerCount = iceServers.filter((s) => {
    const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
    return urls.some((u) => /^turns?:/i.test(u)) && Boolean(s.username?.trim()) && Boolean(s.credential?.trim());
  }).length;

  return {
    iceServers,
    turnEnabled: turnConfigured,
    turnConfigured,
    turnProvider,
    turnDiagnosticCode: turnConfigured ? "ok" : "turn_not_configured",
    stunServerCount,
    turnServerCount,
    diagnostic,
    timestamp: Date.now(),
  };
}

const EXPIRING_METERED_EXPIRY_SECONDS = 172800; // 48 hours
const EXPIRING_METERED_REFRESH_LEFT_MS = 24 * 60 * 60 * 1000; // Rotate when < 24h left
const EXPIRING_METERED_PROMOTE_MIN_AGE_MS = 180 * 1000; // Keep serving current for >= 180s after creating next
const EXPIRING_METERED_LEASE_MS = 60 * 1000; // 60s creation lease lock
const TURN_CONFIG_COLLECTION = "_serverConfig";
const TURN_CONFIG_DOC_ID = "turnCredential";

interface StoredTurnCredentialRecord {
  apiKey: string;
  createdAt: number;
  expiresAt: number;
}

interface StoredTurnConfigDoc {
  current?: StoredTurnCredentialRecord | null;
  next?: StoredTurnCredentialRecord | null;
  leaseUntil?: number;
}

export interface ResolveIceServersOptions {
  firestore?: Firestore | null;
  nowFn?: () => number;
}

const turnFirestoreCache = new Map<string, Firestore>();
let cachedTurnAdminApp: App | null = null;

function getTurnAdminApp(): App | null {
  if (cachedTurnAdminApp) return cachedTurnAdminApp;
  const existing = getApps();
  if (existing.length > 0 && existing[0]) {
    cachedTurnAdminApp = existing[0];
    return cachedTurnAdminApp;
  }

  const sa = getServiceAccountCredentials();
  if (sa) {
    try {
      cachedTurnAdminApp = initializeApp({
        credential: cert({
          projectId: sa.project_id || DEFAULT_PROJECT_ID,
          clientEmail: sa.client_email,
          privateKey: sa.private_key,
        }),
        projectId: sa.project_id || DEFAULT_PROJECT_ID,
      });
      return cachedTurnAdminApp;
    } catch (err) {
      console.warn("[TURN] Admin init with service account failed:", err);
    }
  }

  try {
    cachedTurnAdminApp = initializeApp({ projectId: DEFAULT_PROJECT_ID });
    return cachedTurnAdminApp;
  } catch (err) {
    console.warn("[TURN] Firebase Admin initialization unavailable:", err);
    return null;
  }
}

function getTurnAdminFirestore(): Firestore | null {
  const app = getTurnAdminApp();
  if (!app) return null;

  const dbId: string = DEFAULT_DATABASE_ID;
  if (!dbId) {
    console.error("[TURN] Missing canonical Firestore database ID for TURN credential coordination.");
    return null;
  }
  const cached = turnFirestoreCache.get(dbId);
  if (cached) return cached;

  try {
    const db = dbId === "(default)" ? getFirestore(app) : getFirestore(app, dbId);
    turnFirestoreCache.set(dbId, db);
    return db;
  } catch (err) {
    console.warn(`[TURN] Failed to open canonical Firestore (${dbId}):`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

function sanitizeMeteredAppName(rawAppName: string): string {
  return rawAppName
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\.metered\.live.*$/i, "")
    .replace(/[^a-z0-9-]/gi, "");
}

function getMeteredCredentialsApiUrl(): string {
  const rawTurnUrl = (
    process.env.METERED_TURN_URL ||
    process.env.METERED_URL ||
    ""
  ).trim();
  if (/^https:\/\/[^\s]+\.metered\.live\/api\/v1\/turn\/credentials/i.test(rawTurnUrl)) {
    return rawTurnUrl;
  }

  const apiKey = (
    process.env.METERED_API_KEY ||
    process.env.METERED_APP_API_KEY ||
    ""
  ).trim();
  if (!apiKey) return "";

  const appName = sanitizeMeteredAppName(
    process.env.METERED_APP_NAME ||
      process.env.METERED_DOMAIN ||
      "swapskill"
  );

  if (!appName) return "";
  return `https://${appName}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(apiKey)}`;
}

async function fetchWithTimeout(url: string, init?: RequestInit, timeoutMs = 3000): Promise<Response> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeout = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      ...(init || {}),
      signal: controller ? controller.signal : undefined,
    });
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function isValidStoredTurnRecord(raw: any, now: number): raw is StoredTurnCredentialRecord {
  return Boolean(
    raw &&
      typeof raw === "object" &&
      typeof raw.apiKey === "string" &&
      raw.apiKey.trim().length > 0 &&
      typeof raw.createdAt === "number" &&
      Number.isFinite(raw.createdAt) &&
      typeof raw.expiresAt === "number" &&
      Number.isFinite(raw.expiresAt) &&
      raw.expiresAt > now
  );
}

async function resolveTurnApiKeyFromFirestore(
  appName: string,
  secretKey: string,
  db: Firestore,
  nowFn: () => number
): Promise<string | null> {
  const docRef = db.collection(TURN_CONFIG_COLLECTION).doc(TURN_CONFIG_DOC_ID);
  const txNow = nowFn();

  const step1 = await db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef);
    const data: StoredTurnConfigDoc = snap.exists ? ((snap.data() as StoredTurnConfigDoc) || {}) : {};
    const current = isValidStoredTurnRecord(data.current, txNow) ? data.current : null;
    const next = isValidStoredTurnRecord(data.next, txNow) ? data.next : null;
    const leaseUntil = typeof data.leaseUntil === "number" && Number.isFinite(data.leaseUntil) ? data.leaseUntil : 0;

    if (next) {
      if (txNow - next.createdAt >= EXPIRING_METERED_PROMOTE_MIN_AGE_MS) {
        tx.set(
          docRef,
          {
            current: next,
            next: null,
            leaseUntil: 0,
          },
          { merge: true }
        );
        return { apiKey: next.apiKey, needsCreate: false };
      }
      if (current) {
        return { apiKey: current.apiKey, needsCreate: false };
      }
      return { apiKey: next.apiKey, needsCreate: false };
    }

    if (current && current.expiresAt - txNow > EXPIRING_METERED_REFRESH_LEFT_MS) {
      return { apiKey: current.apiKey, needsCreate: false };
    }

    if (leaseUntil > txNow) {
      if (current) {
        return { apiKey: current.apiKey, needsCreate: false };
      }
      return { apiKey: null, needsCreate: false };
    }

    tx.set(
      docRef,
      {
        leaseUntil: txNow + EXPIRING_METERED_LEASE_MS,
      },
      { merge: true }
    );
    return {
      apiKey: current ? current.apiKey : null,
      needsCreate: true,
    };
  });

  if (!step1.needsCreate) {
    return step1.apiKey;
  }

  let createdRecord: StoredTurnCredentialRecord | null = null;
  try {
    const createEndpoint = `https://${appName}.metered.live/api/v1/turn/credential?secretKey=${encodeURIComponent(secretKey)}`;
    const createRes = await fetchWithTimeout(
      createEndpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expiryInSeconds: EXPIRING_METERED_EXPIRY_SECONDS,
          label: "swapskill-turn",
        }),
      },
      3500
    );
    if (!createRes.ok) {
      const err: any = new Error(`Metered credential creation returned HTTP ${createRes.status}`);
      err.httpStatus = createRes.status;
      throw err;
    }

    const created: any = await createRes.json();
    const newApiKey = typeof created?.apiKey === "string" ? created.apiKey.trim() : "";
    if (!newApiKey) {
      throw new Error("Metered credential creation did not return apiKey");
    }

    const createdAt = nowFn();
    const ttlSeconds =
      typeof created?.expiryInSeconds === "number" && Number.isFinite(created.expiryInSeconds) && created.expiryInSeconds > 0
        ? created.expiryInSeconds
        : EXPIRING_METERED_EXPIRY_SECONDS;
    createdRecord = {
      apiKey: newApiKey,
      createdAt,
      expiresAt: createdAt + ttlSeconds * 1000,
    };
  } catch (err) {
    await db
      .runTransaction(async (tx) => {
        const snap = await tx.get(docRef);
        if (snap.exists) {
          tx.set(docRef, { leaseUntil: 0 }, { merge: true });
        }
      })
      .catch(() => {});
    throw err;
  }

  const commitNow = nowFn();
  const chosenApiKey = await db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef);
    const data: StoredTurnConfigDoc = snap.exists ? ((snap.data() as StoredTurnConfigDoc) || {}) : {};
    const freshCurrent = isValidStoredTurnRecord(data.current, commitNow) ? data.current : null;

    if (!freshCurrent) {
      tx.set(
        docRef,
        {
          current: createdRecord,
          next: null,
          leaseUntil: 0,
        },
        { merge: true }
      );
      return createdRecord!.apiKey;
    }

    tx.set(
      docRef,
      {
        current: freshCurrent,
        next: createdRecord,
        leaseUntil: 0,
      },
      { merge: true }
    );
    return freshCurrent.apiKey;
  });

  return chosenApiKey;
}

interface ExpiringTurnLookupOutcome {
  servers: IceServerConfig[] | null;
  failureCode?: Exclude<TurnDiagnosticCode, "ok" | "turn_not_configured">;
  failureReason?: string;
}

async function fetchExpiringMeteredTurnServers(
  appName: string,
  secretKey: string,
  options?: ResolveIceServersOptions
): Promise<ExpiringTurnLookupOutcome> {
  const db = options?.firestore !== undefined ? options.firestore : getTurnAdminFirestore();
  if (!db) {
    console.warn("[TURN] Canonical Firebase Admin Firestore unavailable; falling back to static TURN configuration.");
    return {
      servers: null,
      failureCode: "turn_credentials_unavailable",
      failureReason: "Canonical Firestore unavailable for expiring TURN credential coordination.",
    };
  }

  const nowFn = options?.nowFn || (() => Date.now());

  try {
    const chosenApiKey = await resolveTurnApiKeyFromFirestore(appName, secretKey, db, nowFn);
    if (!chosenApiKey) {
      console.warn("[TURN] No active expiring TURN credential available; falling back to static TURN configuration.");
      return {
        servers: null,
        failureCode: "turn_credentials_unavailable",
        failureReason: "No active expiring TURN credential was available.",
      };
    }

    const listEndpoint = `https://${appName}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(chosenApiKey)}`;
    const listRes = await fetchWithTimeout(listEndpoint, undefined, 3000);
    if (!listRes.ok) {
      console.warn(`[TURN] Metered ICE credentials lookup failed (HTTP ${listRes.status}); falling back to static TURN configuration.`);
      const isAuthErr = listRes.status === 401 || listRes.status === 403;
      return {
        servers: null,
        failureCode: isAuthErr ? "turn_auth_failed" : "turn_credentials_unavailable",
        failureReason: isAuthErr
          ? `Metered ICE credentials lookup rejected (HTTP ${listRes.status}).`
          : `Metered ICE credentials lookup failed (HTTP ${listRes.status}).`,
      };
    }

    const listData = await listRes.json();
    if (!Array.isArray(listData)) {
      console.warn("[TURN] Metered ICE credentials lookup returned unexpected payload; falling back to static TURN configuration.");
      return {
        servers: null,
        failureCode: "turn_credentials_unavailable",
        failureReason: "Metered ICE credentials lookup returned an unexpected payload.",
      };
    }

    let username = "";
    let credential = "";
    const fetchedUrls: string[] = [];

    for (const item of listData) {
      if (!item || !item.urls) continue;
      const itemUser = typeof item.username === "string" ? item.username.trim() : "";
      const itemCred = typeof item.credential === "string" ? item.credential.trim() : "";
      const turnUrls = normalizeTurnUrls(item.urls);
      if (turnUrls.length > 0 && itemUser && itemCred) {
        if (!username) username = itemUser;
        if (!credential) credential = itemCred;
        for (const u of turnUrls) {
          if (!fetchedUrls.includes(u)) fetchedUrls.push(u);
        }
      }
    }

    if (!username || !credential) {
      console.warn("[TURN] Metered ICE credentials list contained no valid relay credentials; falling back to static TURN configuration.");
      return {
        servers: null,
        failureCode: "turn_credentials_unavailable",
        failureReason: "Metered ICE credentials list contained no valid relay credentials.",
      };
    }

    const envMeteredUrl = (
      process.env.METERED_TURN_URL ||
      process.env.METERED_URL ||
      process.env.METERED_TURN_URLS ||
      process.env.METERED_URLS ||
      ""
    ).trim();

    const standardUrlSet = new Set(METERED_STANDARD_TURN_URLS);
    const fetchedExtraGlobalUrls = fetchedUrls.filter((u) => !standardUrlSet.has(u));
    const fetchedStandardUrls = fetchedUrls.filter((u) => standardUrlSet.has(u));

    let primaryUrls = envMeteredUrl
      ? orderTurnUrlsForReliability(normalizeTurnUrls(envMeteredUrl))
      : orderTurnUrlsForReliability([...METERED_DEFAULT_TURN_URLS, ...fetchedExtraGlobalUrls]);

    if (!primaryUrls.some((u) => /^turns:.*:443\?transport=tcp$/i.test(u))) {
      primaryUrls = orderTurnUrlsForReliability([
        ...primaryUrls,
        "turns:global.relay.metered.ca:443?transport=tcp",
      ]);
    }

    const turnServers: IceServerConfig[] = [
      {
        urls: primaryUrls,
        username,
        credential,
      },
    ];

    if (!envMeteredUrl) {
      turnServers.push({
        urls: orderTurnUrlsForReliability([...METERED_STANDARD_TURN_URLS, ...fetchedStandardUrls]),
        username,
        credential,
      });
    }

    return { servers: turnServers };
  } catch (err: any) {
    const status = typeof err?.httpStatus === "number" ? err.httpStatus : undefined;
    const isAuthErr = status === 401 || status === 403;
    const safeMsg = typeof err?.message === "string" ? err.message.replace(/(?:secretKey|apiKey)=[^&\s]+/gi, "[REDACTED]") : String(err);
    console.warn("[TURN] Expiring Metered credential resolution failed; falling back to static TURN configuration:", safeMsg);
    return {
      servers: null,
      failureCode: isAuthErr ? "turn_auth_failed" : "turn_credentials_unavailable",
      failureReason: isAuthErr
        ? `Metered TURN credential authentication failed (HTTP ${status}).`
        : "Expiring Metered TURN credential lookup failed.",
    };
  }
}

interface DynamicTurnLookupOutcome {
  servers: IceServerConfig[];
  failureCode?: Exclude<TurnDiagnosticCode, "ok" | "turn_not_configured">;
  failureReason?: string;
}

async function fetchDynamicMeteredIceServers(): Promise<DynamicTurnLookupOutcome> {
  const endpoint = getMeteredCredentialsApiUrl();
  if (!endpoint) return { servers: [] };

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeout = controller ? setTimeout(() => controller.abort(), 2500) : null;
  try {
    const res = await fetch(endpoint, { signal: controller ? controller.signal : undefined });
    if (timeout) clearTimeout(timeout);
    if (!res.ok) {
      const isAuthErr = res.status === 401 || res.status === 403;
      return {
        servers: [],
        failureCode: isAuthErr ? "turn_auth_failed" : "turn_credentials_unavailable",
        failureReason: isAuthErr
          ? `Dynamic Metered API authentication rejected (HTTP ${res.status}).`
          : `Dynamic Metered API request failed (HTTP ${res.status}).`,
      };
    }
    const data = await res.json();
    if (!Array.isArray(data)) {
      return {
        servers: [],
        failureCode: "turn_credentials_unavailable",
        failureReason: "Dynamic Metered API returned an unexpected payload.",
      };
    }

    const sanitized: IceServerConfig[] = [];
    for (const item of data) {
      if (!item || !item.urls) continue;
      const username = typeof item.username === "string" ? item.username.trim() : "";
      const credential = typeof item.credential === "string" ? item.credential.trim() : "";
      const turnUrls = normalizeTurnUrls(item.urls);
      if (turnUrls.length > 0 && username && credential) {
        sanitized.push({
          urls: turnUrls.length === 1 ? turnUrls[0] : orderTurnUrlsForReliability(turnUrls),
          username,
          credential,
        });
        continue;
      }
      const stunUrls = normalizeStunUrls(item.urls);
      if (stunUrls.length > 0) {
        sanitized.push({ urls: stunUrls.length === 1 ? stunUrls[0] : stunUrls });
      }
    }

    const hasRelay = sanitized.some((s) => {
      const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
      return urls.some((u) => /^turns?:/i.test(u)) && Boolean(s.username) && Boolean(s.credential);
    });
    if (!hasRelay) {
      return {
        servers: [],
        failureCode: "turn_credentials_unavailable",
        failureReason: "Dynamic Metered API returned no valid relay credentials.",
      };
    }

    return { servers: sanitized };
  } catch {
    if (timeout) clearTimeout(timeout);
    return {
      servers: [],
      failureCode: "turn_credentials_unavailable",
      failureReason: "Dynamic Metered API request failed or timed out.",
    };
  }
}

export interface TurnTransportAuditResult {
  hasAnyTurn: boolean;
  hasUdp3478: boolean;
  hasTcp443: boolean;
  hasTls443: boolean;
  missingTransports: string[];
}

export function auditIceServersTurnTransports(
  iceServers: IceServerConfig[]
): TurnTransportAuditResult {
  const turnUrls: string[] = [];
  for (const srv of iceServers) {
    if (!srv?.username?.trim() || !srv?.credential?.trim()) continue;
    const urls = Array.isArray(srv.urls) ? srv.urls : [srv.urls];
    for (const url of urls) {
      if (typeof url === "string" && /^turns?:/i.test(url)) {
        turnUrls.push(url.trim().toLowerCase());
      }
    }
  }

  const hasUdp3478 = turnUrls.some(
    (u) => /^turn:/.test(u) && /:3478(?:\?|$)/.test(u) && !/transport=(tcp|tls)/i.test(u)
  );
  const hasTcp443 = turnUrls.some(
    (u) => /^turn:/.test(u) && /:443(?:\?|$)/.test(u) && /transport=tcp/i.test(u)
  );
  const hasTls443 = turnUrls.some(
    (u) => /^turns:/.test(u) && /:443(?:\?|$)/.test(u)
  );

  const missingTransports: string[] = [];
  if (!hasUdp3478) missingTransports.push("TURN UDP 3478");
  if (!hasTcp443) missingTransports.push("TURN TCP 443");
  if (!hasTls443) missingTransports.push("TURN TLS 443");

  return {
    hasAnyTurn: turnUrls.length > 0,
    hasUdp3478,
    hasTcp443,
    hasTls443,
    missingTransports,
  };
}

function logTurnTransportAuditIfDegraded(iceServers: IceServerConfig[]): void {
  const audit = auditIceServersTurnTransports(iceServers);
  if (!audit.hasAnyTurn) {
    console.warn("[TURN] CRITICAL: No authenticated TURN relay URLs resolved — WebRTC will fall back to STUN-only and may fail on symmetric NAT or cellular networks.");
  } else if (audit.missingTransports.length > 0) {
    console.warn(`[TURN] Incomplete TURN transport coverage (missing: ${audit.missingTransports.join(", ")})`);
  }
}

export async function resolveIceServersWithDynamicFallback(
  options?: ResolveIceServersOptions
): Promise<IceServersResolutionResult> {
  const base = getResolvedIceServers();

  // Preferred: Server-side expiring Metered TURN credentials (48h expiry, Firestore-coordinated rotation)
  const expiringAppName = sanitizeMeteredAppName(
    process.env.METERED_APP_NAME || process.env.METERED_DOMAIN || ""
  );
  const expiringSecretKey = (process.env.METERED_SECRET_KEY || "").trim();
  let lastTurnFailureCode: Exclude<TurnDiagnosticCode, "ok" | "turn_not_configured"> | null = null;
  let lastTurnFailureReason: string | null = null;

  if (!expiringAppName || !expiringSecretKey) {
    console.warn("[TURN] METERED_APP_NAME/METERED_DOMAIN or METERED_SECRET_KEY not configured; using fallback TURN configuration.");
  } else {
    const expiringOutcome = await fetchExpiringMeteredTurnServers(expiringAppName, expiringSecretKey, options);
    const expiringTurnServers = expiringOutcome.servers;
    if (!expiringTurnServers || expiringTurnServers.length === 0) {
      lastTurnFailureCode = expiringOutcome.failureCode || "turn_credentials_unavailable";
      lastTurnFailureReason = expiringOutcome.failureReason || null;
    } else {
      const stunOnlyServers = base.iceServers.filter((s) => {
        const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
        return urls.some((u) => /^stuns?:/i.test(u)) && !urls.some((u) => /^turns?:/i.test(u));
      });
      const customNonMeteredTurnServers = base.iceServers.filter((s) => {
        const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
        return (
          urls.some((u) => /^turns?:/i.test(u)) &&
          !urls.some((u) => /metered\.ca/i.test(u)) &&
          Boolean(s.username?.trim()) &&
          Boolean(s.credential?.trim())
        );
      });

      const combined = [...stunOnlyServers, ...expiringTurnServers, ...customNonMeteredTurnServers];
      const stunServerCount = combined.filter((s) => {
        const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
        return urls.some((u) => /^stuns?:/i.test(u));
      }).length;
      const turnServerCount = combined.filter((s) => {
        const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
        return urls.some((u) => /^turns?:/i.test(u)) && Boolean(s.username?.trim()) && Boolean(s.credential?.trim());
      }).length;

      logTurnTransportAuditIfDegraded(combined);
      return {
        iceServers: combined,
        turnEnabled: true,
        turnConfigured: true,
        turnProvider: "metered",
        turnDiagnosticCode: "ok",
        stunServerCount,
        turnServerCount,
        diagnostic: "TURN relay credentials configured via expiring Metered REST API (metered).",
        timestamp: Date.now(),
      };
    }
  }

  const dynamicEndpointConfigured = Boolean(getMeteredCredentialsApiUrl());
  if (base.turnConfigured && !dynamicEndpointConfigured) {
    logTurnTransportAuditIfDegraded(base.iceServers);
    return base;
  }

  const dynamicOutcome = await fetchDynamicMeteredIceServers();
  const dynamicServers = dynamicOutcome.servers;
  if (dynamicServers.length === 0) {
    if (dynamicOutcome.failureCode && !lastTurnFailureCode) {
      lastTurnFailureCode = dynamicOutcome.failureCode;
      lastTurnFailureReason = dynamicOutcome.failureReason || null;
    }
    logTurnTransportAuditIfDegraded(base.iceServers);
    if (!base.turnConfigured && lastTurnFailureCode) {
      return {
        ...base,
        turnDiagnosticCode: lastTurnFailureCode,
        diagnostic: `${lastTurnFailureReason || "TURN relay credentials unavailable."} Returning STUN-only servers; calls across symmetric NATs or different networks require valid TURN credentials.`,
      };
    }
    return base;
  }

  const combined: IceServerConfig[] = [...base.iceServers];
  const dynamicTurnEntries: IceServerConfig[] = [];
  for (const srv of dynamicServers) {
    const urls = Array.isArray(srv.urls) ? srv.urls : [srv.urls];
    const isRelay = urls.some((u) => /^turns?:/i.test(u)) && Boolean(srv.username) && Boolean(srv.credential);
    if (isRelay) {
      dynamicTurnEntries.push({
        ...srv,
        urls: urls.length === 1 ? urls[0] : orderTurnUrlsForReliability(urls),
      });
    }
  }

  dynamicTurnEntries.sort((a, b) => {
    const aFirst = Array.isArray(a.urls) ? a.urls[0] || "" : a.urls;
    const bFirst = Array.isArray(b.urls) ? b.urls[0] || "" : b.urls;
    return getTurnUrlReliabilityRank(aFirst) - getTurnUrlReliabilityRank(bFirst);
  });

  for (const srv of dynamicTurnEntries) {
    combined.push(srv);
  }

  const hasTlsLastResort = combined.some((s) => {
    const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
    return urls.some((u) => /^turns:.*:443\?transport=tcp$/i.test(u)) && Boolean(s.username) && Boolean(s.credential);
  });
  if (!hasTlsLastResort && dynamicTurnEntries.length > 0) {
    const donor = dynamicTurnEntries[0];
    combined.push({
      urls: "turns:global.relay.metered.ca:443?transport=tcp",
      username: donor.username,
      credential: donor.credential,
    });
  }

  const stunServerCount = combined.filter((s) => {
    const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
    return urls.some((u) => /^stuns?:/i.test(u));
  }).length;
  const turnServerCount = combined.filter((s) => {
    const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
    return urls.some((u) => /^turns?:/i.test(u)) && Boolean(s.username?.trim()) && Boolean(s.credential?.trim());
  }).length;

  logTurnTransportAuditIfDegraded(combined);
  return {
    iceServers: combined,
    turnEnabled: true,
    turnConfigured: true,
    turnProvider: base.turnProvider || "metered",
    turnDiagnosticCode: "ok",
    stunServerCount,
    turnServerCount,
    diagnostic: base.turnConfigured
      ? `TURN relay credentials configured (${base.turnProvider}) + dynamic Metered API.`
      : "TURN relay credentials configured via dynamic Metered API (metered).",
    timestamp: Date.now(),
  };
}

/**
 * Serverless API Route Handler (/api/webrtc/ice-servers)
 */
export default async function handler(req: any, res: any) {
  const { preflightHandled } = applyStrictCors(req, res, "GET,OPTIONS");
  if (preflightHandled) return;

  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed. Use GET." });
  }

  const token = extractBearerOrBodyToken(req);
  if (!token) {
    return res.status(401).json({
      error: "Unauthorized: Valid Firebase authentication token required to access ICE credentials.",
    });
  }

  const authUser = await verifyFirebaseIdTokenStrict(token);
  if (!authUser || !authUser.uid) {
    return res.status(401).json({
      error: "Unauthorized: Invalid or expired Firebase authentication token.",
    });
  }

  const rate = checkRateLimit(`ice:${authUser.uid}:${getClientIp(req)}`, 60, 60_000);
  if (!rate.allowed) {
    res.setHeader("Retry-After", String(rate.retryAfterSeconds));
    return res.status(429).json({ error: "Too many ICE server requests. Please retry shortly." });
  }
  const appCheck = await evaluateAppCheckHeader(req);
  if (!appCheck.allowed) {
    return res.status(appCheck.statusCode || 401).json({ error: appCheck.error || "App Check verification failed." });
  }

  const resolved = await resolveIceServersWithDynamicFallback();
  return res.status(200).json(resolved);
}

