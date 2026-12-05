import {
  applyStrictCors,
  checkRateLimit,
  extractBearerOrBodyToken,
  getClientIp,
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

export interface IceServersResolutionResult {
  iceServers: IceServerConfig[];
  turnEnabled: boolean;
  turnConfigured: boolean;
  turnProvider: "metered" | "custom" | null;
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
  "turn:global.relay.metered.ca:80",
  "turn:global.relay.metered.ca:80?transport=tcp",
  "turn:global.relay.metered.ca:443",
  "turns:global.relay.metered.ca:443?transport=tcp",
];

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

  if (envMeteredUrl) {
    meteredUrls = normalizeTurnUrls(envMeteredUrl);
  } else if (isGenericMetered) {
    meteredUrls = normalizeTurnUrls(envGenericTurnUrl);
  } else if (meteredUser && meteredPass) {
    meteredUrls = [...METERED_DEFAULT_TURN_URLS];
  }

  if (meteredUrls.length > 0 && meteredUser && meteredPass) {
    iceServers.push({
      urls: meteredUrls,
      username: meteredUser,
      credential: meteredPass,
    });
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

  return {
    iceServers,
    turnEnabled: turnConfigured,
    turnConfigured,
    turnProvider,
    diagnostic,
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

  const resolved = getResolvedIceServers();
  return res.status(200).json(resolved);
}

