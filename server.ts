import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import dns from "node:dns/promises";
import net from "node:net";
import { Readable } from "node:stream";
import { initializeApp, cert, getApps, App } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getMessaging, MulticastMessage } from "firebase-admin/messaging";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { sendApnsVoipPush } from "./server/apnsVoipService.js";
import { resolveIceServersWithDynamicFallback } from "./api/webrtc/ice-servers.js";
import { decryptVerificationEnvelope } from "./server/verificationCrypto.js";
import { attachBattleRealtimeServer, BattleRealtimeBridge } from "./server/battleRealtimeServer.js";
import { registerBattleApiRoutes } from "./server/battleApiRoutes.js";
import { mediasoupSfuService } from "./server/mediasoupSfuService.js";
import { handleFaceOffRequest } from "./server/faceOffHandler.js";
import { handleAccountActionRequest } from "./server/accountHandlers.js";
import { handleSessionCompleteReward, handleSubmitReviewReward } from "./server/rewardsService.js";
import {
  handleCampusReferralRedirect,
  handleTrackCampusActivity,
  handleVerifyCampusReferral,
} from "./server/campusHandlers.js";
import { handleSessionAction } from "./server/sessionHandlers.js";
import { handleRetentionCleanup } from "./api/admin/retention-cleanup.js";
import { runScheduledRetentionCleanup } from "./server/retentionService.js";

import {
  DEFAULT_DATABASE_ID,
  DEFAULT_PROJECT_ID,
  VERIFICATION_ADMIN_EMAIL,
  applySecurityHeaders,
  checkRateLimit,
  evaluateAppCheckHeader,
  extractBearerOrBodyToken,
  getCandidateDatabaseIds,
  getClientIp,
  getGoogleOAuthAccessToken,
  isValidFirestoreDocId,
  resolveSafeBackendUrl,
  sanitizeFcmDataPayload,
  sanitizeServerError,
  verifyFirebaseIdTokenStrict,
} from "./server/securityUtils.js";
import { isPairBlockedRest } from "./server/chatHandlers.js";
import {
  isUserDeletedRest,
  verifyCallAuthorizationRest,
  verifyNonCallPushRelationship,
} from "./server/notificationsHandlers.js";

let firebaseAdminApp: App | null = null;
let adminFirestore: ReturnType<typeof getFirestore> | null = null;
const userTokenCache = new Map<string, Set<string>>();

interface AuthenticatedUser {
  uid: string;
  email?: string;
  emailVerified?: boolean;
}

async function verifyStrictAdminToken(req: express.Request): Promise<AuthenticatedUser | null> {
  const token = extractBearerOrBodyToken(req);
  if (!token) return null;

  const adminApp = getFirebaseAdmin();
  if (adminApp) {
    try {
      const decoded = await getAuth(adminApp).verifyIdToken(token);
      if (
        decoded.email?.toLowerCase() === VERIFICATION_ADMIN_EMAIL &&
        decoded.email_verified === true
      ) {
        return { uid: decoded.uid, email: decoded.email, emailVerified: true };
      }
      return null;
    } catch (_) {
      // Fall through to cryptographic Google X.509 / Identity Toolkit verification
    }
  }

  const verified = await verifyFirebaseIdTokenStrict(token);
  if (
    verified &&
    verified.uid &&
    verified.email?.toLowerCase() === VERIFICATION_ADMIN_EMAIL &&
    verified.emailVerified === true
  ) {
    return verified;
  }
  return null;
}

const verifiedAuthCache = new Map<string, { user: AuthenticatedUser; expiresAt: number }>();

async function verifyAuthToken(req: express.Request): Promise<AuthenticatedUser | null> {
  const token = extractBearerOrBodyToken(req);
  return verifyFirebaseIdTokenString(token);
}

async function verifyFirebaseIdTokenString(token: string): Promise<AuthenticatedUser | null> {
  if (!token || typeof token !== "string") {
    return null;
  }

  const trimmed = token.trim();
  const cached = verifiedAuthCache.get(trimmed);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.user;
  }

  const adminApp = getFirebaseAdmin();
  if (adminApp) {
    try {
      const auth = getAuth(adminApp);
      const decoded = await auth.verifyIdToken(trimmed);
      const user: AuthenticatedUser = {
        uid: decoded.uid,
        email: decoded.email,
        emailVerified: Boolean(decoded.email_verified),
      };
      const cacheTtlMs = Math.min((decoded.exp ? decoded.exp * 1000 - Date.now() : 300000), 300000);
      if (cacheTtlMs > 10000) {
        if (verifiedAuthCache.size > 5000) verifiedAuthCache.clear();
        verifiedAuthCache.set(trimmed, { user, expiresAt: Date.now() + cacheTtlMs });
      }
      return user;
    } catch (err) {
      // Only fall through if local ADC credentials are absent; reject forged/expired tokens strictly
      const msg = String((err as any)?.message || "");
      if (!msg.includes("credential") && !msg.includes("metadata") && !msg.includes("default")) {
        return null;
      }
    }
  }

  // Strict cryptographic fallback: Google RS256 X.509 signature or Identity Toolkit ok=true
  const verified = await verifyFirebaseIdTokenStrict(trimmed);
  if (verified) {
    if (verifiedAuthCache.size > 5000) verifiedAuthCache.clear();
    verifiedAuthCache.set(trimmed, { user: verified, expiresAt: Date.now() + 300000 });
    return verified;
  }

  return null;
}

function getFirebaseAdmin(): App | null {
  if (firebaseAdminApp) return firebaseAdminApp;

  try {
    const existingApps = getApps();
    if (existingApps.length > 0 && existingApps[0]) {
      firebaseAdminApp = existingApps[0];
      return firebaseAdminApp;
    }

    const serviceAccountRaw =
      process.env.FIREBASE_SERVICE_ACCOUNT ||
      process.env.FCM_SERVICE_ACCOUNT_KEY ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON;

    if (serviceAccountRaw) {
      let parsedCreds: any = null;
      try {
        parsedCreds = JSON.parse(serviceAccountRaw);
      } catch (e) {
        try {
          const decoded = Buffer.from(serviceAccountRaw, "base64").toString("utf8");
          parsedCreds = JSON.parse(decoded);
        } catch (_) {
          console.warn("[FCM v1] Could not parse FIREBASE_SERVICE_ACCOUNT as JSON string.");
        }
      }

      if (parsedCreds && parsedCreds.private_key && parsedCreds.client_email) {
        if (typeof parsedCreds.private_key === "string") {
          parsedCreds.private_key = parsedCreds.private_key.replace(/\\n/g, "\n");
        }
        firebaseAdminApp = initializeApp({
          credential: cert(parsedCreds),
          projectId: parsedCreds.project_id || DEFAULT_PROJECT_ID,
        });
        console.log(`[FCM v1] Firebase Admin initialized for project: ${parsedCreds.project_id}`);
        return firebaseAdminApp;
      }
    }

    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
    const privateKey = process.env.FIREBASE_PRIVATE_KEY;
    const projectId = DEFAULT_PROJECT_ID;

    if (clientEmail && privateKey) {
      firebaseAdminApp = initializeApp({
        credential: cert({
          projectId,
          clientEmail,
          privateKey: privateKey.replace(/\\n/g, "\n"),
        }),
        projectId,
      });
      console.log(`[FCM v1] Firebase Admin initialized from individual env credentials for project: ${projectId}`);
      return firebaseAdminApp;
    }

    try {
      firebaseAdminApp = initializeApp({ projectId });
      console.log(`[Firebase Admin] Initialized with Application Default Credentials for project: ${projectId}`);
      return firebaseAdminApp;
    } catch (_) {}

    return null;
  } catch (err) {
    console.warn("[FCM v1] Lazy initialization attempt:", err);
    return null;
  }
}

const adminFirestoreByDb = new Map<string, ReturnType<typeof getFirestore>>();

function getAdminFirestoreForDb(dbId?: string): ReturnType<typeof getFirestore> | null {
  const adminApp = getFirebaseAdmin();
  if (!adminApp) return null;
  const requestedDbId = (dbId || "").trim();
  if (requestedDbId && requestedDbId !== DEFAULT_DATABASE_ID) {
    console.warn(
      `[Admin Firestore] Refusing non-canonical database "${requestedDbId}". Enforcing canonical database "${DEFAULT_DATABASE_ID}".`
    );
    return null;
  }
  const targetDbId = DEFAULT_DATABASE_ID;
  const cached = adminFirestoreByDb.get(targetDbId);
  if (cached) return cached;
  try {
    const dbInstance =
      targetDbId === "(default)" ? getFirestore(adminApp) : getFirestore(adminApp, targetDbId);
    adminFirestoreByDb.set(targetDbId, dbInstance);
    return dbInstance;
  } catch (err) {
    console.warn(`[Admin Firestore] Error getting Firestore for dbId=${targetDbId}:`, err);
    return null;
  }
}

function getAdminFirestore(): ReturnType<typeof getFirestore> | null {
  if (adminFirestore) return adminFirestore;
  const instance = getAdminFirestoreForDb(DEFAULT_DATABASE_ID);
  if (instance) {
    adminFirestore = instance;
    return adminFirestore;
  }
  return null;
}

function extractRestStringArray(arrField: any): string[] {
  const values = arrField?.arrayValue?.values;
  if (!Array.isArray(values)) return [];
  return values
    .map((v: any) => (typeof v?.stringValue === "string" ? v.stringValue.trim() : ""))
    .filter((s: string) => s.length > 10);
}

function isFirestoreNotFoundError(err: unknown): boolean {
  if (!err) return false;
  const code = (err as any)?.code;
  if (code === 5 || String(code) === "5" || String(code).toUpperCase() === "NOT_FOUND") {
    return true;
  }
  const msg = String((err as any)?.message || "");
  return /\b5\s+NOT_FOUND\b/i.test(msg) || /\bNOT_FOUND\b/i.test(msg);
}

function isStaleFcmTokenError(errCode?: string, errMsg?: string): boolean {
  const code = String(errCode || "").toLowerCase();
  const msg = String(errMsg || "").toLowerCase();
  return (
    code === "messaging/registration-token-not-registered" ||
    code === "messaging/invalid-registration-token" ||
    msg.includes("not registered") ||
    msg.includes("notregistered") ||
    msg.includes("invalid registration") ||
    msg.includes("invalidregistration") ||
    msg.includes("unregistered")
  );
}

async function pruneStaleFcmTokens(params: {
  recipientUserId: string;
  badTokens: string[];
  candidateDbIds: string[];
  oauth?: { token: string; projectId: string } | null;
}): Promise<void> {
  const { recipientUserId, badTokens, candidateDbIds, oauth } = params;
  const uniqueBad = Array.from(new Set(badTokens.map((t) => String(t || "").trim()).filter(Boolean)));
  if (!recipientUserId || uniqueBad.length === 0) return;

  const badSet = new Set(uniqueBad);

  // 1. Always evict from in-memory userTokenCache immediately so dead tokens are never re-served
  const mem = userTokenCache.get(recipientUserId);
  if (mem) {
    for (const bad of uniqueBad) {
      mem.delete(bad);
    }
    if (mem.size === 0) {
      userTokenCache.delete(recipientUserId);
    }
  }

  let prunedAnyDoc = false;

  // 2. Prune from every accessible candidate Firestore database via Admin SDK (batched per doc)
  for (const dbId of candidateDbIds) {
    const dbInst = getAdminFirestoreForDb(dbId);
    if (!dbInst) continue;
    try {
      const userDocRef = dbInst.collection("users").doc(recipientUserId);
      const secDocRef = userDocRef.collection("security").doc("tokens");
      const [uSnap, secSnap] = await Promise.all([
        userDocRef.get().catch(() => null),
        secDocRef.get().catch(() => null),
      ]);

      for (const [docRef, snap] of [
        [secDocRef, secSnap],
        [userDocRef, uSnap],
      ] as const) {
        if (!snap || !snap.exists) continue;
        const data = snap.data() || {};
        const currentArr = Array.isArray(data.fcmTokens)
          ? data.fcmTokens.filter((t: any) => typeof t === "string" && t.trim().length > 10)
          : [];
        const nextArr = currentArr.filter((t: string) => !badSet.has(t.trim()));
        const hasBadPushToken = typeof data.pushToken === "string" && badSet.has(data.pushToken.trim());

        if (nextArr.length !== currentArr.length || hasBadPushToken) {
          const patch: Record<string, any> = {
            fcmTokens: nextArr,
          };
          if (hasBadPushToken) {
            patch.pushToken = nextArr[nextArr.length - 1] || FieldValue.delete();
          }
          await docRef.update(patch).catch(() => {});
          prunedAnyDoc = true;
        }
      }
    } catch (_) {
      // Try next candidate DB or REST fallback below
    }
  }

  // 3. OAuth REST fallback if Admin SDK failed or was unavailable
  if (!prunedAnyDoc && oauth) {
    for (const dbId of candidateDbIds) {
      const baseDocUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
        dbId
      )}/documents/users/${encodeURIComponent(recipientUserId)}`;
      const secDocUrl = `${baseDocUrl}/security/tokens`;

      for (const docUrl of [secDocUrl, baseDocUrl]) {
        const docRes = await fetch(docUrl, {
          headers: { Authorization: `Bearer ${oauth.token}` },
        }).catch(() => null);
        if (!docRes || !docRes.ok) continue;

        const docJson: any = await docRes.json().catch(() => ({}));
        const fields = docJson?.fields || {};
        const currentArr = extractRestStringArray(fields.fcmTokens);
        const currentPush = typeof fields.pushToken?.stringValue === "string" ? fields.pushToken.stringValue.trim() : "";

        const nextArr = currentArr.filter((t) => !badSet.has(t));
        const hasBadPushToken = Boolean(currentPush && badSet.has(currentPush));
        if (nextArr.length === currentArr.length && !hasBadPushToken) continue;

        const updatePaths = ["fcmTokens"];
        const patchFields: Record<string, any> = {
          fcmTokens: {
            arrayValue: {
              values: nextArr.map((t) => ({ stringValue: t })),
            },
          },
        };
        if (hasBadPushToken) {
          patchFields.pushToken = { stringValue: nextArr[nextArr.length - 1] || "" };
          updatePaths.push("pushToken");
        }
        const maskQuery = updatePaths.map((p) => `updateMask.fieldPaths=${encodeURIComponent(p)}`).join("&");
        await fetch(`${docUrl}?${maskQuery}`, {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${oauth.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ fields: patchFields }),
        }).catch(() => {});
      }
    }
  }
}

const ENABLE_SKILL_BATTLE =
  String(process.env.ENABLE_SKILL_BATTLE || "false").trim().toLowerCase() === "true";

async function startServer() {
  const app = express();
  app.set("trust proxy", 1);

  const isCompiledServer =
    (typeof __filename === "string" && __filename.endsWith("server.cjs")) ||
    Boolean(process.argv[1]?.endsWith("server.cjs"));
  const isProduction =
    process.env.NODE_ENV === "production" ||
    (isCompiledServer && process.env.NODE_ENV !== "development");

  // Exact CORS origin allowlist for Vercel frontend domain(s), configured custom domain(s),
  // Capacitor native WebView origins, and local dev origins (non-production only).
  const normalizeOrigin = (raw: string): string => {
    const trimmed = raw.trim().replace(/\/+$/, "");
    if (!trimmed || trimmed === "*") return "";
    if (/^https?:\/\//i.test(trimmed) || /^capacitor:\/\//i.test(trimmed) || /^ionic:\/\//i.test(trimmed)) {
      return trimmed.toLowerCase();
    }
    return `https://${trimmed.toLowerCase()}`;
  };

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

  if (isProduction && explicitEnvOrigins.length === 0) {
    console.warn(
      "[CORS] No CORS_ORIGIN/FRONTEND_URL configured in production; browser cross-origin requests from Vercel/custom domains will be rejected unless CORS_ORIGIN is set."
    );
  }

  const allowedOriginSet = new Set<string>([
    ...explicitEnvOrigins,
    // Required Capacitor Android/iOS WebView origins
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

  app.use((req, res, next) => {
    applySecurityHeaders(res, isProduction);
    res.setHeader("Vary", "Origin");
    const rawOrigin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    if (!rawOrigin) {
      if (req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS,PATCH,DELETE,POST,PUT");
        res.setHeader(
          "Access-Control-Allow-Headers",
          "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-SwapSkill-Db-Id, X-Firebase-AppCheck"
        );
        return res.status(204).end();
      }
      return next();
    }

    const normalizedReqOrigin = rawOrigin.replace(/\/+$/, "").toLowerCase();
    const reqHost = typeof req.headers.host === "string" ? req.headers.host.trim().toLowerCase() : "";
    const forwardedHostRaw = typeof req.headers["x-forwarded-host"] === "string" ? req.headers["x-forwarded-host"] : "";
    const forwardedHost = forwardedHostRaw.split(",")[0]?.trim().toLowerCase() || "";
    const isSameHostOrigin =
      (Boolean(reqHost) &&
        (normalizedReqOrigin === `https://${reqHost}` || normalizedReqOrigin === `http://${reqHost}`)) ||
      (Boolean(forwardedHost) &&
        (normalizedReqOrigin === `https://${forwardedHost}` || normalizedReqOrigin === `http://${forwardedHost}`));

    const isAllowed = allowedOriginSet.has(normalizedReqOrigin) || isSameHostOrigin;

    if (isAllowed) {
      res.setHeader("Access-Control-Allow-Origin", rawOrigin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS,PATCH,DELETE,POST,PUT");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-SwapSkill-Db-Id, X-Firebase-AppCheck"
      );
      if (req.method === "OPTIONS") {
        return res.status(204).end();
      }
      return next();
    }

    // Do NOT allow unknown origins with credentials
    if (req.method === "OPTIONS" || (req.path.startsWith("/api/") && req.method !== "GET" && req.method !== "HEAD")) {
      return res.status(403).json({ error: "CORS origin not allowed" });
    }
    return next();
  });

  // Parse CLI args (e.g. tsx server.ts --port 3000 --host 0.0.0.0)
  const args = process.argv.slice(2);
  let cliPort: number | null = null;
  let cliHost = "0.0.0.0";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--port" && args[i + 1]) {
      cliPort = Number(args[i + 1]);
    } else if (args[i].startsWith("--port=")) {
      cliPort = Number(args[i].split("=")[1]);
    } else if (args[i] === "--host" && args[i + 1]) {
      cliHost = args[i + 1];
    } else if (args[i].startsWith("--host=")) {
      cliHost = args[i].split("=")[1];
    }
  }

  // In development, AI Studio routes ingress through nginx (port 8080) to the applet on port 3000 (DEFAULT_APP_PORT).
  // In dev mode, the Express dev server MUST bind to port 3000.
  const appPort = process.env.DEFAULT_APP_PORT ? Number(process.env.DEFAULT_APP_PORT) : 3000;
  const PORT = cliPort || (!isProduction ? appPort : (Number(process.env.PORT) || 3000));
  const HOST = process.env.HOST || cliHost || "0.0.0.0";

  app.use(express.json({ limit: "512kb" }));

  app.get("/api/health", (_req, res) => {
    if (!ENABLE_SKILL_BATTLE) {
      return res.json({
        status: "ok",
        timestamp: new Date().toISOString(),
        uptimeSeconds: Math.round(process.uptime()),
        features: {
          skillBattle: false,
        },
        sfu: {
          mode: "disabled",
          ready: false,
          workerBinaryPresent: false,
          workerAlive: false,
          announcedIpConfigured: false,
          portRange: null,
          reason: "Skill Battle feature is currently disabled (ENABLE_SKILL_BATTLE=false)",
        },
        realtime: {
          wsPath: "/ws/battles",
          activeRooms: 0,
          totalConnections: 0,
        },
      });
    }
    const sfuCap = mediasoupSfuService.getCapabilityInfo();
    const realtimeStats = battleRealtimeBridge?.getStats() || {
      activeRooms: 0,
      totalConnections: 0,
    };
    const sfuReady = Boolean(sfuCap.ready && sfuCap.workerAlive);
    res.json({
      status: "ok",
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      features: {
        skillBattle: true,
      },
      sfu: {
        mode: sfuReady ? "mediasoup_sfu" : "ws_webrtc_relay",
        ready: sfuReady,
        workerBinaryPresent: sfuCap.workerBinaryPresent,
        workerAlive: sfuCap.workerAlive,
        announcedIpConfigured: sfuCap.announcedIpConfigured,
        portRange: sfuCap.portRange,
        ...(sfuCap.reason ? { reason: sfuCap.reason } : {}),
      },
      realtime: {
        wsPath: "/ws/battles",
        activeRooms: realtimeStats.activeRooms,
        totalConnections: realtimeStats.totalConnections,
      },
    });
  });

  const isPrivateIpAddress = (ip: string): boolean => {
    const cleanIp = ip.toLowerCase().replace(/^::ffff:/, "");
    if (net.isIPv4(cleanIp)) {
      const parts = cleanIp.split(".").map(Number);
      if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
      const [a, b] = parts;
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      return false;
    }
    if (net.isIPv6(cleanIp)) {
      if (cleanIp === "::" || cleanIp === "::1") return true;
      if (cleanIp.startsWith("fe80:") || cleanIp.startsWith("fc") || cleanIp.startsWith("fd")) {
        return true;
      }
      return false;
    }
    return true;
  };

  const ALLOWED_DOWNLOAD_HOSTS = new Set([
    "res.cloudinary.com",
    "firebasestorage.googleapis.com",
    "storage.googleapis.com",
  ]);

  const validateSafeRemoteDownloadUrl = async (rawUrl: string): Promise<URL> => {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") {
      throw new Error("Only HTTPS URLs are allowed");
    }
    if (parsed.username || parsed.password) {
      throw new Error("Credentials in URL are not allowed");
    }
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === "localhost" ||
      host.endsWith(".local") ||
      host.endsWith(".internal")
    ) {
      const err: any = new Error("Download host is not in the allowed file storage list");
      err.statusCode = 403;
      throw err;
    }
    if (!ALLOWED_DOWNLOAD_HOSTS.has(host)) {
      const err: any = new Error("Download host is not in the allowed file storage list");
      err.statusCode = 403;
      throw err;
    }
    if (net.isIP(host)) {
      if (isPrivateIpAddress(host)) throw new Error("Private IP not allowed");
      return parsed;
    }
    const addrs = await dns.lookup(host, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateIpAddress(a.address))) {
      throw new Error("Private network host not allowed");
    }
    return parsed;
  };

  const sanitizeAttachmentFilename = (rawName: unknown, contentType = ""): string => {
    let base = String(rawName || "attachment")
      .replace(/[\r\n"\\/:*?<>|]+/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 140);
    if (!base) base = "attachment";
    if (!/\.[a-zA-Z0-9]{1,8}$/.test(base)) {
      const mime = contentType.toLowerCase().split(";")[0].trim();
      const extMap: Record<string, string> = {
        "application/pdf": "pdf",
        "application/msword": "doc",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
        "application/vnd.ms-excel": "xls",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
        "application/vnd.ms-powerpoint": "ppt",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
        "application/zip": "zip",
        "application/json": "json",
        "text/plain": "txt",
        "text/csv": "csv",
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/webp": "webp",
        "image/gif": "gif",
        "video/mp4": "mp4",
        "video/webm": "webm",
        "audio/mpeg": "mp3",
      };
      if (extMap[mime]) base = `${base}.${extMap[mime]}`;
    }
    return base;
  };

  const enforceAppCheckGate = async (req: express.Request, res: express.Response): Promise<boolean> => {
    const appCheckOutcome = await evaluateAppCheckHeader(req, getFirebaseAdmin());
    if (!appCheckOutcome.allowed) {
      res.status(appCheckOutcome.statusCode || 401).json({
        error: appCheckOutcome.error || "App Check verification failed.",
      });
      return false;
    }
    return true;
  };

  app.get("/api/download-file", async (req, res) => {
    try {
      const authUser = await verifyAuthToken(req).catch(() => null);
      if (!authUser || !authUser.uid) {
        return res.status(401).json({
          error: "Unauthorized: Valid Firebase authentication token required to download files.",
        });
      }

      const rate = checkRateLimit(`download:${authUser.uid}:${getClientIp(req)}`, 80, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many download requests" });
      }
      if (!(await enforceAppCheckGate(req, res))) return;

      const rawUrl = typeof req.query.url === "string" ? req.query.url.trim() : "";
      if (!rawUrl || rawUrl.length > 4096) {
        return res.status(400).json({ error: "Missing or invalid url parameter" });
      }

      let currentUrl = await validateSafeRemoteDownloadUrl(rawUrl);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 25_000);

      let upstream: globalThis.Response | null = null;
      try {
        for (let hops = 0; hops < 4; hops++) {
          const resp = await fetch(currentUrl.toString(), {
            method: "GET",
            redirect: "manual",
            signal: controller.signal,
          });
          if (resp.status >= 300 && resp.status < 400) {
            const loc = resp.headers.get("location");
            if (!loc) break;
            const resolved = new URL(loc, currentUrl);
            currentUrl = await validateSafeRemoteDownloadUrl(resolved.toString());
            continue;
          }
          upstream = resp;
          break;
        }
      } finally {
        clearTimeout(timeout);
      }

      if (!upstream || !upstream.ok || !upstream.body) {
        return res.status(upstream?.status || 502).json({ error: "Could not fetch attachment" });
      }

      const MAX_BYTES = 35 * 1024 * 1024;
      const contentLength = Number(upstream.headers.get("content-length") || "0");
      if (contentLength > MAX_BYTES) {
        return res.status(413).json({ error: "File exceeds 35MB download limit" });
      }

      const upstreamType = upstream.headers.get("content-type") || "application/octet-stream";
      const lowerType = upstreamType.toLowerCase();
      const safeType =
        lowerType.includes("text/html") ||
        lowerType.includes("image/svg+xml") ||
        lowerType.includes("xhtml") ||
        lowerType.includes("javascript")
          ? "application/octet-stream"
          : upstreamType;
      const safeName = sanitizeAttachmentFilename(req.query.name, safeType);
      const asciiFallback = safeName.replace(/[^\x20-\x7E]/g, "_");

      res.setHeader("Content-Type", safeType);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(safeName)}`
      );
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, max-age=3600");
      if (contentLength > 0) {
        res.setHeader("Content-Length", String(contentLength));
      }

      const nodeStream = Readable.fromWeb(upstream.body as any);
      let streamedBytes = 0;
      nodeStream.on("data", (chunk: Buffer) => {
        streamedBytes += chunk.length;
        if (streamedBytes > MAX_BYTES) {
          nodeStream.destroy(new Error("Download exceeded 35MB limit"));
        }
      });
      nodeStream.on("error", (streamErr) => {
        console.warn("[/api/download-file stream error]:", streamErr);
        if (!res.headersSent) {
          res.status(413).end();
        } else {
          res.destroy();
        }
      });
      return nodeStream.pipe(res);
    } catch (err: any) {
      console.warn("[/api/download-file]:", err?.message || err);
      if (!res.headersSent) {
        const statusCode =
          typeof err?.statusCode === "number" && err.statusCode >= 400 && err.statusCode < 500
            ? err.statusCode
            : 400;
        return res.status(statusCode).json({ error: err?.message || "Invalid download request" });
      }
      return res.end();
    }
  });

  app.post(
    "/api/download-file",
    express.urlencoded({ extended: false, limit: "4mb" }),
    async (req, res) => {
      try {
        const authUser = await verifyAuthToken(req).catch(() => null);
        if (!authUser || !authUser.uid) {
          return res.status(401).json({
            error: "Unauthorized: Valid Firebase authentication token required to download files.",
          });
        }

        const rate = checkRateLimit(`download-post:${authUser.uid}:${getClientIp(req)}`, 80, 60_000);
        if (!rate.allowed) {
          res.setHeader("Retry-After", String(rate.retryAfterSeconds));
          return res.status(429).json({ error: "Too many download requests" });
        }
        if (!(await enforceAppCheckGate(req, res))) return;

        const dataUrl = typeof req.body?.dataUrl === "string" ? req.body.dataUrl.trim() : "";
        const lower = dataUrl.toLowerCase();
        if (
          !lower.startsWith("data:") ||
          lower.startsWith("data:text/html") ||
          lower.startsWith("data:text/javascript") ||
          lower.startsWith("data:application/javascript") ||
          lower.startsWith("data:application/xhtml") ||
          lower.startsWith("data:image/svg+xml")
        ) {
          return res.status(400).json({ error: "Invalid attachment payload" });
        }

        const commaIdx = dataUrl.indexOf(",");
        if (commaIdx === -1) {
          return res.status(400).json({ error: "Malformed data URL" });
        }
        const header = dataUrl.slice(5, commaIdx);
        const body = dataUrl.slice(commaIdx + 1);
        const mime = (header.split(";")[0] || "application/octet-stream").trim() || "application/octet-stream";
        const isBase64 = /;base64/i.test(header);
        const buf = isBase64
          ? Buffer.from(body.replace(/\s+/g, ""), "base64")
          : Buffer.from(decodeURIComponent(body), "utf8");

        if (buf.length > 35 * 1024 * 1024) {
          return res.status(413).json({ error: "Attachment exceeds size limit" });
        }

        const safeName = sanitizeAttachmentFilename(req.body?.name, mime);
        const asciiFallback = safeName.replace(/[^\x20-\x7E]/g, "_");

        res.setHeader("Content-Type", mime);
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(safeName)}`
        );
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Length", String(buf.length));
        return res.send(buf);
      } catch (err: any) {
        console.warn("[POST /api/download-file]:", err?.message || err);
        return res.status(400).json({ error: "Failed to process attachment download" });
      }
    }
  );

  // WebRTC ICE Servers Configuration Endpoint (Authenticated & Rate-Limited)
  app.get("/api/webrtc/ice-servers", async (req, res) => {
    const authUser = await verifyAuthToken(req).catch(() => null);
    if (!authUser || !authUser.uid) {
      return res.status(401).json({
        error: "Unauthorized: Valid Firebase authentication token required to access ICE credentials.",
      });
    }

    const rate = checkRateLimit(`ice:${authUser.uid}:${getClientIp(req)}`, 60, 60_000);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({ error: "Too many ICE server requests." });
    }
    if (!(await enforceAppCheckGate(req, res))) return;

    const resolved = await resolveIceServersWithDynamicFallback({ firestore: getAdminFirestore() });
    return res.json(resolved);
  });

  // In-memory push deduplication cache (Key -> timestamp)
  const pushDedupeCache = new Map<string, number>();

  // Clean old entries every 5 minutes
  setInterval(() => {
    const cutoff = Date.now() - 60000;
    for (const [key, ts] of pushDedupeCache.entries()) {
      if (ts < cutoff) {
        pushDedupeCache.delete(key);
      }
    }
  }, 300000);

  // Push Notification Dispatch Endpoint (FCM / Background Push)
  // Triggers real push notifications for Session Reminders, Incoming Calls, and Chat Messages
  app.post(["/api/notifications/send-push", "/api/send-push"], async (req, res) => {
    try {
      const authUser = await verifyAuthToken(req);
      if (!authUser) {
        return res.status(401).json({ error: "Unauthorized: Valid Firebase authentication token required." });
      }

      const rate = checkRateLimit(`send-push:${authUser.uid}:${getClientIp(req)}`, 80, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Rate limit exceeded for push notifications." });
      }

      const appCheckOutcome = await evaluateAppCheckHeader(req, getFirebaseAdmin());
      if (!appCheckOutcome.allowed) {
        return res.status(appCheckOutcome.statusCode || 401).json({ error: appCheckOutcome.error || "App Check failed." });
      }

      const {
        recipientUserId: rawRecipientUserId,
        targetUid,
        title: rawTitle,
        body,
        data = {},
        channelId = "swapskill_general",
        priority = "high",
        sound = "default",
      } = req.body || {};

      const recipientUserId = String(rawRecipientUserId || targetUid || "").trim();
      const callPushType = String(data?.type || "");
      const isCallCancellation =
        callPushType === "call_cancelled" ||
        callPushType === "call_ended" ||
        callPushType === "call_rejected" ||
        callPushType === "call_missed";
      const isCallNotification =
        callPushType === "incoming_call" ||
        (channelId === "swapskill_calls" && !isCallCancellation);
      const title = rawTitle !== undefined ? String(rawTitle) : isCallCancellation ? "" : "SwapSkill Alert";

      if (!isValidFirestoreDocId(recipientUserId) || (!title && !isCallCancellation)) {
        return res.status(400).json({ error: "Valid recipientUserId and title are required." });
      }

      const isSelfTest = recipientUserId === authUser.uid;
      if (!isSelfTest) {
        const pairRate = checkRateLimit(`send-push-pair:${authUser.uid}:${recipientUserId}`, 15, 60_000);
        if (!pairRate.allowed) {
          res.setHeader("Retry-After", String(pairRate.retryAfterSeconds));
          return res.status(429).json({ error: "Rate limit exceeded for notifications to this recipient." });
        }
        if (callPushType === "incoming_call" && data.callerId && data.callerId !== authUser.uid) {
          return res.status(403).json({ error: "Forbidden: callerId does not match authenticated user." });
        }
        if (data.senderId && data.senderId !== authUser.uid) {
          return res.status(403).json({ error: "Forbidden: senderId does not match authenticated user." });
        }
      }

      const adminDb = getAdminFirestore();
      const candidateDbIds = getCandidateDatabaseIds(req);
      const oauthPromise = getGoogleOAuthAccessToken().catch(() => null);
      const callerJwtToken = extractBearerOrBodyToken(req);

      // Verify call existence & participant relationship in Firestore for ALL call notifications (incoming + cancellations)
      if ((isCallNotification || isCallCancellation) && !isSelfTest) {
        const incomingCallId = String(data?.callId || "").trim();
        if (!isValidFirestoreDocId(incomingCallId)) {
          return res.status(400).json({ error: "Valid callId is required for call notifications." });
        }

        let callDoc: Record<string, any> | null = null;
        let sawAdminError = false;

        for (const dbId of candidateDbIds) {
          const dbForId = getAdminFirestoreForDb(dbId);
          if (!dbForId) continue;
          try {
            const snap = await dbForId.collection("calls").doc(incomingCallId).get();
            if (snap && snap.exists) {
              callDoc = snap.data() || {};
              break;
            }
          } catch (_) {
            sawAdminError = true;
          }
        }

        const lookupCallViaRest = async (bearerToken: string, projectId: string): Promise<Record<string, any> | null> => {
          for (const dbId of candidateDbIds) {
            const callUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(
              dbId
            )}/documents/calls/${encodeURIComponent(incomingCallId)}`;
            const callRes = await fetch(callUrl, {
              headers: { Authorization: `Bearer ${bearerToken}` },
            }).catch(() => null);
            if (callRes && callRes.ok) {
              const json: any = await callRes.json().catch(() => null);
              const fields = json?.fields || {};
              return {
                callerId: fields.callerId?.stringValue || "",
                receiverId: fields.receiverId?.stringValue || "",
                status: fields.status?.stringValue || "",
                conversationId: fields.conversationId?.stringValue || "",
                sessionId: fields.sessionId?.stringValue || "",
              };
            }
          }
          return null;
        };

        if (!callDoc) {
          const oauth = await oauthPromise;
          if (oauth) {
            callDoc = await lookupCallViaRest(oauth.token, oauth.projectId);
          }
        }

        // Fallback to verified participant's own Firebase ID token via Firestore REST
        // (enforces Firestore participant-only read rules even when SA lacks Datastore read permission or hits DB mismatch).
        if (!callDoc && callerJwtToken) {
          callDoc = await lookupCallViaRest(callerJwtToken, DEFAULT_PROJECT_ID);
        }

        if (!callDoc) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          for (const dbId of candidateDbIds) {
            const dbForId = getAdminFirestoreForDb(dbId);
            if (!dbForId) continue;
            try {
              const snap = await dbForId.collection("calls").doc(incomingCallId).get();
              if (snap && snap.exists) {
                callDoc = snap.data() || {};
                break;
              }
            } catch (_) {}
          }
          if (!callDoc && callerJwtToken) {
            callDoc = await lookupCallViaRest(callerJwtToken, DEFAULT_PROJECT_ID);
          }
        }

        if (!callDoc) {
          console.warn(`[Push] 404 Call record not found for push dispatch callId=${incomingCallId} adminDb=${Boolean(adminDb)} sawAdminError=${sawAdminError}`);
          return res.status(404).json({ error: "Call record not found for push dispatch." });
        }

        const dbStatus = String(callDoc.status || "").trim().toLowerCase();
        if (!isCallCancellation) {
          if (callDoc.callerId !== authUser.uid || callDoc.receiverId !== recipientUserId) {
            return res.status(403).json({ error: "Forbidden: Call participants do not match authenticated caller." });
          }
          if (["ended", "cancelled", "rejected", "missed", "busy"].includes(dbStatus)) {
            return res.status(409).json({ ok: false, sent: false, error: "Call is already terminated." });
          }
          const oauth = await oauthPromise;
          const callAuth = await verifyCallAuthorizationRest({
            callerId: authUser.uid,
            recipientUserId,
            conversationId: callDoc.conversationId || data?.conversationId,
            sessionId: callDoc.sessionId || data?.sessionId,
            oauth,
            callerJwtToken,
            candidateDbIds,
          });
          if (!callAuth.allowed) {
            return res.status(callAuth.statusCode || 403).json({ error: callAuth.error || "Forbidden." });
          }
        } else {
          const isParticipant = authUser.uid === callDoc.callerId || authUser.uid === callDoc.receiverId;
          const expectedOther = authUser.uid === callDoc.callerId ? callDoc.receiverId : callDoc.callerId;
          if (!isParticipant || recipientUserId !== expectedOther) {
            return res.status(403).json({ error: "Forbidden: Participant mismatch for call termination push." });
          }
          const oauth = await oauthPromise;
          const bearer = oauth?.token || callerJwtToken || "";
          const projectId = oauth?.projectId || DEFAULT_PROJECT_ID;
          const [blocked, callerDeleted, recipientDeleted] = await Promise.all([
            isPairBlockedRest(projectId, candidateDbIds, bearer, callDoc.callerId, callDoc.receiverId),
            isUserDeletedRest(projectId, candidateDbIds, bearer, callDoc.callerId),
            isUserDeletedRest(projectId, candidateDbIds, bearer, callDoc.receiverId),
          ]);
          if (callerDeleted || recipientDeleted) {
            return res.status(403).json({ error: "Forbidden: Calls are disabled for deleted accounts." });
          }
          if (blocked) {
            return res.status(403).json({ error: "Forbidden: Calls are restricted due to an active block." });
          }
        }
      } else if (!isSelfTest) {
        const pushTypeVal = String(callPushType || (req.body as any)?.type || "");
        const oauth = await oauthPromise;
        const relCheck = await verifyNonCallPushRelationship({
          authUser,
          recipientUserId,
          pushType: pushTypeVal,
          data: data && typeof data === "object" ? data : {},
          oauth,
          callerJwtToken,
          candidateDbIds,
        });
        if (!relCheck.allowed) {
          return res.status(relCheck.statusCode || 403).json({ error: relCheck.error || "Forbidden." });
        }
      }

      const now = Date.now();
      const eventKey = isCallCancellation
        ? `${recipientUserId}:cancel_${data.callId || now}`
        : isCallNotification
        ? `${recipientUserId}:call_${data.callId || now}`
        : `${recipientUserId}:${data.messageId || (data.type === "chat" || data.type === "message_request" ? `chat_${data.chatId}_${now}` : "") || data.callId || data.sessionId || data.eventId || data.type || title}`;
      const lastSent = pushDedupeCache.get(eventKey);
      if (!isCallCancellation && !isSelfTest && lastSent && now - lastSent < (isCallNotification ? 10000 : 30000)) {
        return res.json({ ok: true, sent: true, deduplicated: true, recipientUserId });
      }
      pushDedupeCache.set(eventKey, now);

      // Securely fetch recipient's current pushToken + ALL fcmTokens[] from Firestore using Firebase Admin SDK (or SA REST fallback).
      // Never trust client-supplied pushToken or deviceTokens for recipient delivery.
      const candidateTokens: string[] = [];
      let voipToken = "";
      const workingAdminDbIds: string[] = [];
      const resolvedAdminDbIds: string[] = [];
      const workingRestDbIds: string[] = [];
      const resolvedRestDbIds: string[] = [];

      if (recipientUserId) {
        let fetchedAnyUserDoc = false;
        for (const dbId of candidateDbIds) {
          const dbForId = getAdminFirestoreForDb(dbId);
          if (!dbForId) continue;
          try {
            let dbNotFound = false;
            const [userDoc, secDoc] = await Promise.all([
              dbForId.collection("users").doc(recipientUserId).get().catch((err: any) => {
                if (isFirestoreNotFoundError(err)) dbNotFound = true;
                return null;
              }),
              dbForId.collection("users").doc(recipientUserId).collection("security").doc("tokens").get().catch((err: any) => {
                if (isFirestoreNotFoundError(err)) dbNotFound = true;
                return null;
              }),
            ]);

            if (!dbNotFound && (userDoc !== null || secDoc !== null)) {
              workingAdminDbIds.push(dbId);
            }

            if (userDoc && userDoc.exists) {
              fetchedAnyUserDoc = true;
              if (!resolvedAdminDbIds.includes(dbId)) resolvedAdminDbIds.push(dbId);
              const userData = userDoc.data() || {};
              if (typeof userData.pushToken === "string" && userData.pushToken.trim().length > 10) {
                candidateTokens.push(userData.pushToken.trim());
              }
              if (Array.isArray(userData.fcmTokens)) {
                for (const tok of userData.fcmTokens) {
                  if (typeof tok === "string" && tok.trim().length > 10) {
                    candidateTokens.push(tok.trim());
                  }
                }
              }
              if (typeof userData.voipToken === "string" && userData.voipToken.trim()) {
                voipToken = userData.voipToken.trim();
              }
            }

            if (secDoc && secDoc.exists) {
              fetchedAnyUserDoc = true;
              if (!resolvedAdminDbIds.includes(dbId)) resolvedAdminDbIds.push(dbId);
              const secData = secDoc.data() || {};
              if (typeof secData.pushToken === "string" && secData.pushToken.trim().length > 10) {
                candidateTokens.push(secData.pushToken.trim());
              }
              if (Array.isArray(secData.fcmTokens)) {
                for (const tok of secData.fcmTokens) {
                  if (typeof tok === "string" && tok.trim().length > 10) {
                    candidateTokens.push(tok.trim());
                  }
                }
              }
              if (!voipToken && typeof secData.voipToken === "string" && secData.voipToken.trim()) {
                voipToken = secData.voipToken.trim();
              }
            }
            if (candidateTokens.length > 0) break;
          } catch (err) {
            if (!isFirestoreNotFoundError(err)) {
              console.warn(`[Push] Error fetching recipient device tokens (dbId=${dbId}):`, err);
            }
          }
        }

        if (!fetchedAnyUserDoc || candidateTokens.length === 0) {
          const oauth = await oauthPromise;
          if (oauth) {
            for (const dbId of candidateDbIds) {
              const userUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
                dbId
              )}/documents/users/${encodeURIComponent(recipientUserId)}`;
              const secUrl = `${userUrl}/security/tokens`;
              const [uRes, sRes] = await Promise.all([
                fetch(userUrl, { headers: { Authorization: `Bearer ${oauth.token}` } }).catch(() => null),
                fetch(secUrl, { headers: { Authorization: `Bearer ${oauth.token}` } }).catch(() => null),
              ]);
              if (uRes && uRes.ok) {
                if (!workingRestDbIds.includes(dbId)) workingRestDbIds.push(dbId);
                if (!resolvedRestDbIds.includes(dbId)) resolvedRestDbIds.push(dbId);
                const uJson: any = await uRes.json().catch(() => ({}));
                const fields = uJson?.fields || {};
                if (typeof fields.pushToken?.stringValue === "string" && fields.pushToken.stringValue.trim().length > 10) {
                  candidateTokens.push(fields.pushToken.stringValue.trim());
                }
                candidateTokens.push(...extractRestStringArray(fields.fcmTokens));
                if (!voipToken && typeof fields.voipToken?.stringValue === "string") {
                  voipToken = fields.voipToken.stringValue.trim();
                }
              }
              if (sRes && sRes.ok) {
                if (!workingRestDbIds.includes(dbId)) workingRestDbIds.push(dbId);
                if (!resolvedRestDbIds.includes(dbId)) resolvedRestDbIds.push(dbId);
                const sJson: any = await sRes.json().catch(() => ({}));
                const fields = sJson?.fields || {};
                if (typeof fields.pushToken?.stringValue === "string" && fields.pushToken.stringValue.trim().length > 10) {
                  candidateTokens.push(fields.pushToken.stringValue.trim());
                }
                candidateTokens.push(...extractRestStringArray(fields.fcmTokens));
                if (!voipToken && typeof fields.voipToken?.stringValue === "string") {
                  voipToken = fields.voipToken.stringValue.trim();
                }
              }
              if (candidateTokens.length > 0) break;
            }
          }
        }
      }

      // Check server in-memory token cache populated by authenticated /api/notifications/sync-token
      const memoryTokens = userTokenCache.get(recipientUserId);
      if (memoryTokens && memoryTokens.size > 0) {
        memoryTokens.forEach((t) => {
          if (typeof t === "string" && t.trim().length > 10) {
            candidateTokens.push(t.trim());
          }
        });
      }

      const deviceTokens = Array.from(new Set(candidateTokens));

      if (deviceTokens.length > 0 && recipientUserId) {
        let mem = userTokenCache.get(recipientUserId);
        if (!mem) {
          mem = new Set<string>();
          userTokenCache.set(recipientUserId, mem);
        }
        for (const tok of deviceTokens) mem.add(tok);
      }

      const fcmServerKey = process.env.FCM_SERVER_KEY || "";
      let deliveredCount = 0;
      let voipDispatched = false;
      const adminApp = getFirebaseAdmin();

      const isIncomingCall = isCallNotification && !isCallCancellation;
      const callId = data?.callId || "";

      if (isIncomingCall && voipToken) {
        try {
          const apnsResult = await sendApnsVoipPush({
            voipToken,
            callId: data?.callId || "",
            sessionId: data?.sessionId || "",
            callerId: data?.callerId || "",
            callerName: data?.callerName || title || "Skill Swap Partner",
            callerPhoto: data?.callerPhoto,
            callType: data?.callType || "video",
            skillName: data?.skillName,
          });

          if (apnsResult.success) {
            voipDispatched = true;
            deliveredCount++;
          } else if (apnsResult.skipped) {
            console.log(`[Push] iOS VoIP APNs signing key not configured; client will receive FCM/in-app notification fallback.`);
          } else if (
            apnsResult.statusCode === 410 ||
            apnsResult.reason?.includes("BadDeviceToken") ||
            apnsResult.reason?.includes("Unregistered")
          ) {
            if (adminDb) {
              try {
                await adminDb
                  .collection("users")
                  .doc(recipientUserId)
                  .collection("security")
                  .doc("tokens")
                  .set(
                    {
                      voipToken: FieldValue.delete(),
                      lastInvalidVoipToken: voipToken,
                    },
                    { merge: true }
                  );
                await adminDb
                  .collection("users")
                  .doc(recipientUserId)
                  .update({
                    voipToken: FieldValue.delete(),
                  })
                  .catch(() => {});
              } catch (_) {}
            }
          }
        } catch (apnsErr: any) {
          console.error(`[LIVE SWAP] PUSH_FAILED: iOS VoIP APNs error - ${apnsErr?.message}`);
        }
      }

      // Pipeline 2: Android & Web FCM Multicast Push (and standard iOS notifications)
      if (adminApp && deviceTokens.length > 0) {
        // Modern FCM HTTP v1 using Firebase Admin SDK
        try {
          const isCallEvent = isIncomingCall || isCallCancellation;
          const rawStringifiedData: Record<string, any> = {
            title: String(title || ""),
            body: String(body || ""),
            channelId: String(channelId),
            ...(data && typeof data === "object" ? data : {}),
          };
          if (isIncomingCall) {
            // Authoritative server UTC prevents caller/receiver device clock skew from dropping live incoming calls
            rawStringifiedData.timestamp = String(Date.now());
          } else if (isCallCancellation && !rawStringifiedData.timestamp) {
            rawStringifiedData.timestamp = String(Date.now());
          }
          const stringifiedData = sanitizeFcmDataPayload(rawStringifiedData);
          const isChatMessageEvent =
            !isCallEvent &&
            (stringifiedData.type === "chat" ||
              stringifiedData.type === "message" ||
              stringifiedData.type === "message_request" ||
              Boolean(stringifiedData.chatId && stringifiedData.chatId.trim()));
          const useAndroidDataOnly = isCallEvent || isChatMessageEvent;

          // Build modern FCM multicast payload
          // Both call events and chat messages use high-priority Android DATA messages.
          // Call cancellations are strictly silent/data-only across Android, APNs, and WebPush
          // so devices dismiss the ringing banner without rendering an empty phantom card.
          const multicastPayload: any = {
            tokens: deviceTokens,
            data: stringifiedData,
            android: {
              priority: isCallEvent || isChatMessageEvent || priority === "high" ? "high" : "normal",
              ttl: isCallEvent ? 60 * 1000 : 86400 * 1000,
              directBootOk: true,
            },
            apns: isCallCancellation
              ? {
                  headers: {
                    "apns-priority": "5",
                    "apns-push-type": "background",
                    "apns-expiration": String(Math.floor(Date.now() / 1000) + 60),
                  },
                  payload: {
                    aps: {
                      "content-available": 1,
                    },
                    ...stringifiedData,
                  },
                }
              : {
                  headers: {
                    "apns-priority": isIncomingCall || priority === "high" ? "10" : "5",
                    "apns-push-type": "alert",
                    "apns-expiration": String(Math.floor(Date.now() / 1000) + (isIncomingCall ? 60 : 86400)),
                  },
                  payload: {
                    aps: {
                      alert: {
                        title: String(title || "SwapSkill"),
                        body: String(body || ""),
                      },
                      sound: sound || "default",
                      badge: 1,
                      "content-available": 1,
                      ...(isIncomingCall ? { category: "INCOMING_CALL" } : {}),
                    },
                    ...stringifiedData,
                  },
                },
            webpush: isCallCancellation
              ? {
                  headers: {
                    Urgency: "high",
                    TTL: "60",
                  },
                  data: stringifiedData,
                }
              : {
                  headers: {
                    Urgency: isIncomingCall || priority === "high" ? "high" : "normal",
                    TTL: isIncomingCall ? "60" : "86400",
                  },
                  data: stringifiedData,
                  notification: {
                    title: String(title || "SwapSkill"),
                    body: String(body || ""),
                    icon: "/favicon.ico",
                  },
                },
          };

          if (!useAndroidDataOnly) {
            multicastPayload.notification = {
              title: String(title || "SwapSkill"),
              body: String(body || ""),
            };
            multicastPayload.android.notification = {
              title: String(title || "SwapSkill"),
              body: String(body || ""),
              channelId: channelId || "swapskill_general",
              sound: sound || "default",
              defaultSound: true,
              defaultVibrateTimings: true,
              priority: "high",
              visibility: "public",
            };
          }

          const response = await getMessaging(adminApp).sendEachForMulticast(multicastPayload);

          deliveredCount = response.successCount;
          console.log(`[Push FCM v1] Dispatched to ${response.successCount}/${deviceTokens.length} devices (Failures: ${response.failureCount})`);
          if (response.successCount > 0) {
            console.log(`[TIMING] FCM_SENT: (backend) callId=${callId} successCount=${response.successCount} t=${Date.now()}`);
            console.log(`[LIVE SWAP] PUSH_SENT: FCM multicast delivered to ${response.successCount} device(s)`);
          }
          if (response.failureCount > 0) {
            const staleTokensToPrune: string[] = [];
            const nonStaleErrors: Array<{ tokenPrefix: string; errCode: string; errMsg: string }> = [];

            response.responses.forEach((resp, idx) => {
              if (!resp.success) {
                const errCode = resp.error?.code || "";
                const errMsg = resp.error?.message || "";
                const badToken = deviceTokens[idx];
                if (isStaleFcmTokenError(errCode, errMsg)) {
                  if (badToken) {
                    staleTokensToPrune.push(badToken);
                  }
                } else {
                  nonStaleErrors.push({
                    tokenPrefix: badToken?.substring(0, 12) || "unknown",
                    errCode,
                    errMsg,
                  });
                }
              }
            });

            if (staleTokensToPrune.length > 0 && recipientUserId) {
              const oauth = await oauthPromise;
              await pruneStaleFcmTokens({
                recipientUserId,
                badTokens: staleTokensToPrune,
                candidateDbIds,
                oauth,
              }).catch(() => {});
              console.log(`[Push FCM v1] Pruned ${staleTokensToPrune.length} unregistered token(s) for user ${recipientUserId}`);
            }

            if (nonStaleErrors.length > 0) {
              console.log(`[LIVE SWAP] PUSH_FAILED: FCM multicast failed for ${nonStaleErrors.length} token(s)`);
              for (const item of nonStaleErrors) {
                console.warn(`[Push FCM v1] Token ${item.tokenPrefix}... failed: ${item.errMsg} (code: ${item.errCode})`);
              }
            }
          }
        } catch (fcmV1Err: any) {
          console.error(`[LIVE SWAP] PUSH_FAILED: FCM v1 Multicast dispatch error:`, fcmV1Err?.message || fcmV1Err);
        }
      } else if (fcmServerKey && deviceTokens.length > 0) {
        // Fallback to FCM HTTP Legacy endpoint
        const isCallEventLegacy = isIncomingCall || isCallCancellation;
        const clickAction = isIncomingCall && callId ? `swapskill://call/${callId}` : "FLUTTER_NOTIFICATION_CLICK";
        const fcmPayload: any = {
          registration_ids: deviceTokens,
          priority: isCallEventLegacy || priority === "high" ? "high" : "normal",
          time_to_live: isCallEventLegacy ? 60 : 86400,
          data: sanitizeFcmDataPayload({
            ...data,
            ...(isCallEventLegacy && !data?.timestamp ? { timestamp: String(Date.now()) } : {}),
            title,
            body,
            channelId: isIncomingCall ? "swapskill_calls" : channelId,
            click_action: clickAction,
          }),
        };

        if (!isCallEventLegacy) {
          fcmPayload.notification = {
            title,
            body,
            sound: sound || "default",
            android_channel_id: isIncomingCall ? "swapskill_calls" : channelId,
            click_action: clickAction,
          };
        }

        const fcmRes = await fetch("https://fcm.googleapis.com/fcm/send", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `key=${fcmServerKey}`,
          },
          body: JSON.stringify(fcmPayload),
        });

        if (fcmRes.ok) {
          const fcmJson = await fcmRes.json();
          deliveredCount = fcmJson.success || 0;
          console.log(`[Push FCM Legacy] Dispatched to ${deliveredCount}/${deviceTokens.length} devices`);
          if (Array.isArray(fcmJson.results)) {
            const legacyStale: string[] = [];
            fcmJson.results.forEach((r: any, idx: number) => {
              if (r?.error && isStaleFcmTokenError(r.error, r.error) && deviceTokens[idx]) {
                legacyStale.push(deviceTokens[idx]);
              }
            });
            if (legacyStale.length > 0 && recipientUserId) {
              const oauth = await oauthPromise;
              await pruneStaleFcmTokens({
                recipientUserId,
                badTokens: legacyStale,
                candidateDbIds,
                oauth,
              }).catch(() => {});
            }
          }
          if (deliveredCount > 0) {
            console.log(`[LIVE SWAP] PUSH_SENT: FCM Legacy delivered to ${deliveredCount} device(s)`);
          }
        } else {
          console.error(`[LIVE SWAP] PUSH_FAILED: FCM Legacy error response -`, await fcmRes.text());
        }
      } else {
        console.log(`[Push] In-app fallback only (Registered tokens: ${deviceTokens.length}, FCM v1 Admin configured: ${Boolean(adminApp)})`);
      }

      // Also persist to Firestore notifications collection for non-call alerts when client did not write one
      // Call events belong strictly in native OS notifications/FCM and in-chat call logs, never in-app Activity.
      if (!isCallNotification && !isCallCancellation && data?.hasClientNotif !== "true" && recipientUserId) {
        const orderedDbIds = Array.from(
          new Set([...resolvedAdminDbIds, ...workingAdminDbIds, ...resolvedRestDbIds, ...workingRestDbIds, ...candidateDbIds])
        );
        const notifDocData = {
          type: data?.type || "general",
          title,
          body: body || "",
          message: body || "",
          senderId: data?.senderId || "",
          senderName: data?.senderName || title || "",
          senderPhoto: data?.senderPhoto || "",
          chatId: data?.chatId || "",
          messageId: data?.messageId || "",
          referenceId: data?.chatId || data?.sessionId || data?.callId || "",
          channelId,
          data: data || {},
          read: false,
          createdAt: FieldValue.serverTimestamp(),
        };

        let savedNotif = false;
        let lastNonNotFoundErr: any = null;

        for (const dbId of orderedDbIds) {
          const dbForId = getAdminFirestoreForDb(dbId);
          if (!dbForId) continue;
          try {
            await dbForId.collection("users").doc(recipientUserId).collection("notifications").add(notifDocData);
            console.log(`[Push] In-app notification saved for user: ${recipientUserId}`);
            savedNotif = true;
            break;
          } catch (err: any) {
            if (isFirestoreNotFoundError(err)) {
              continue;
            }
            lastNonNotFoundErr = err;
          }
        }

        if (!savedNotif) {
          const oauth = await oauthPromise;
          const restToken = oauth?.token || (data?.senderId === authUser.uid || data?.callerId === authUser.uid ? callerJwtToken : "");
          const restProject = oauth?.projectId || DEFAULT_PROJECT_ID;
          if (restToken) {
            const restFields: Record<string, any> = {
              type: { stringValue: String(notifDocData.type) },
              title: { stringValue: String(notifDocData.title) },
              body: { stringValue: String(notifDocData.body) },
              message: { stringValue: String(notifDocData.message) },
              senderId: { stringValue: String(notifDocData.senderId) },
              senderName: { stringValue: String(notifDocData.senderName) },
              senderPhoto: { stringValue: String(notifDocData.senderPhoto) },
              chatId: { stringValue: String(notifDocData.chatId) },
              messageId: { stringValue: String(notifDocData.messageId) },
              referenceId: { stringValue: String(notifDocData.referenceId) },
              channelId: { stringValue: String(notifDocData.channelId) },
              read: { booleanValue: false },
              createdAt: { timestampValue: new Date().toISOString() },
            };
            if (data?.callerId) {
              restFields.callerId = { stringValue: String(data.callerId) };
            }
            for (const dbId of orderedDbIds) {
              const notifUrl = `https://firestore.googleapis.com/v1/projects/${restProject}/databases/${encodeURIComponent(
                dbId
              )}/documents/users/${encodeURIComponent(recipientUserId)}/notifications`;
              const r = await fetch(notifUrl, {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${restToken}`,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({ fields: restFields }),
              }).catch(() => null);
              if (r && r.ok) {
                console.log(`[Push] In-app notification saved for user via REST: ${recipientUserId}`);
                savedNotif = true;
                break;
              }
            }
          }
        }

        if (!savedNotif && lastNonNotFoundErr) {
          console.warn("[Push] Fallback write to notifications collection failed:", lastNonNotFoundErr?.message || lastNonNotFoundErr);
        }
      }

      return res.json({
        ok: deliveredCount > 0,
        sent: deliveredCount > 0,
        deliveredCount,
        voipDispatched,
        deviceCount: deviceTokens.length,
        hasAdminApp: Boolean(adminApp),
        recipientUserId,
      });
    } catch (err: any) {
      console.error("[/api/notifications/send-push Error]:", err);
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to send push notification.") });
    }
  });

  // Token Sync Endpoint (Used by client web app, native SwapSkillMessagingService.onNewToken & CallForegroundPlugin)
  app.post("/api/notifications/sync-token", express.json({ type: ["application/json", "text/plain"] }), async (req, res) => {
    try {
      // 1. Authenticate caller via Firebase ID token
      const authUser = await verifyAuthToken(req);
      if (!authUser || !authUser.uid) {
        return res.status(401).json({ error: "Unauthorized: Missing, invalid, or expired Firebase ID token." });
      }

      const rate = checkRateLimit(`sync-token:${authUser.uid}:${getClientIp(req)}`, 30, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many token sync requests." });
      }
      if (!(await enforceAppCheckGate(req, res))) return;

      let body = req.body;
      if (typeof body === "string") {
        try {
          body = JSON.parse(body);
        } catch {}
      }
      const { userId, token, platform = "android" } = body || {};

      // 2. Validate FCM token format/type and reject malformed input with HTTP 400
      if (!token || typeof token !== "string" || token.trim().length < 10 || token.trim().length > 4096) {
        return res.status(400).json({ error: "Bad Request: A valid non-empty FCM token string is required." });
      }

      const cleanToken = token.trim();

      // 3. Authorization check: If request body contains "userId", require authenticatedUid === userId
      if (userId && typeof userId === "string" && userId.trim() !== authUser.uid) {
        return res.status(403).json({ error: "Forbidden: Cannot register or modify FCM tokens for another user." });
      }

      // 4. Authoritative user ID
      const targetUserId = authUser.uid;
      const safePlatform = String(platform || "android").slice(0, 32);

      console.log(`[Push] Syncing refreshed token for authenticated user ${targetUserId} (len=${cleanToken.length}, platform=${safePlatform})`);

      // Store in high-speed in-memory token cache for instant call routing
      let userSet = userTokenCache.get(targetUserId);
      if (!userSet) {
        userSet = new Set<string>();
        userTokenCache.set(targetUserId, userSet);
      }
      userSet.add(cleanToken);

      const candidateDbIds = getCandidateDatabaseIds(req);
      let syncedToAdminDb = false;

      for (const dbId of candidateDbIds) {
        const dbInst = getAdminFirestoreForDb(dbId);
        if (!dbInst) continue;
        try {
          const userRef = dbInst.collection("users").doc(targetUserId);
          const secRef = userRef.collection("security").doc("tokens");
          let dbNotFound = false;
          const [secSnap, rootSnap] = await Promise.all([
            secRef.get().catch((err: any) => {
              if (isFirestoreNotFoundError(err)) dbNotFound = true;
              return null;
            }),
            userRef.get().catch((err: any) => {
              if (isFirestoreNotFoundError(err)) dbNotFound = true;
              return null;
            }),
          ]);
          if (dbNotFound) continue;

          const existingTokens: string[] = [];
          for (const snap of [secSnap, rootSnap]) {
            if (snap && snap.exists) {
              const d = snap.data() || {};
              if (Array.isArray(d.fcmTokens)) {
                for (const t of d.fcmTokens) {
                  if (typeof t === "string" && t.trim().length > 10) existingTokens.push(t.trim());
                }
              }
              if (typeof d.pushToken === "string" && d.pushToken.trim().length > 10) {
                existingTokens.push(d.pushToken.trim());
              }
            }
          }
          const updatedTokens = Array.from(new Set([...existingTokens, cleanToken])).slice(-15);

          // Write tokens exclusively to owner-private security/tokens (never to public users/{uid})
          await secRef.set(
            {
              fcmTokens: updatedTokens,
              pushToken: cleanToken,
              pushPlatform: safePlatform,
              lastPushTokenUpdate: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
          syncedToAdminDb = true;
          break;
        } catch (dbErr: any) {
          if (!isFirestoreNotFoundError(dbErr)) {
            console.warn(`[Push] sync-token Admin SDK fallback check (dbId=${dbId}):`, dbErr?.message || dbErr);
          }
        }
      }

      if (!syncedToAdminDb) {
        const oauth = await getGoogleOAuthAccessToken().catch(() => null);
        if (oauth) {
          for (const dbId of candidateDbIds) {
            try {
              const userDocUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
                dbId
              )}/documents/users/${encodeURIComponent(targetUserId)}`;
              const secDocUrl = `${userDocUrl}/security/tokens`;
              const [secRes, rootRes] = await Promise.all([
                fetch(secDocUrl, { headers: { Authorization: `Bearer ${oauth.token}` } }).catch(() => null),
                fetch(userDocUrl, { headers: { Authorization: `Bearer ${oauth.token}` } }).catch(() => null),
              ]);
              const existingTokens: string[] = [];
              for (const resp of [secRes, rootRes]) {
                if (resp && resp.ok) {
                  const docJson: any = await resp.json().catch(() => ({}));
                  existingTokens.push(...extractRestStringArray(docJson.fields?.fcmTokens));
                  if (typeof docJson.fields?.pushToken?.stringValue === "string" && docJson.fields.pushToken.stringValue.trim().length > 10) {
                    existingTokens.push(docJson.fields.pushToken.stringValue.trim());
                  }
                }
              }
              const updatedTokens = Array.from(new Set([...existingTokens, cleanToken])).slice(-15);
              const patchRes = await fetch(
                `${secDocUrl}?updateMask.fieldPaths=pushToken&updateMask.fieldPaths=fcmTokens&updateMask.fieldPaths=pushPlatform&updateMask.fieldPaths=lastPushTokenUpdate`,
                {
                  method: "PATCH",
                  headers: {
                    Authorization: `Bearer ${oauth.token}`,
                    "Content-Type": "application/json",
                  },
                  body: JSON.stringify({
                    fields: {
                      pushToken: { stringValue: cleanToken },
                      pushPlatform: { stringValue: safePlatform },
                      lastPushTokenUpdate: { timestampValue: new Date().toISOString() },
                      fcmTokens: {
                        arrayValue: {
                          values: updatedTokens.map((t) => ({ stringValue: t })),
                        },
                      },
                    },
                  }),
                }
              ).catch(() => null);
              if (patchRes && patchRes.ok) break;
            } catch (_) {}
          }
        }
      }

      return res.json({ ok: true, synced: true, userId: targetUserId });
    } catch (err: any) {
      console.error("[/api/notifications/sync-token Error]:", err);
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to sync push token") });
    }
  });

  // Token Removal Endpoint (Detach FCM token cleanly on logout)
  app.post("/api/notifications/remove-token", express.json({ type: ["application/json", "text/plain"] }), async (req, res) => {
    try {
      const authUser = await verifyAuthToken(req);
      if (!authUser || !authUser.uid) {
        return res.status(401).json({ error: "Unauthorized: Missing, invalid, or expired Firebase ID token." });
      }

      const rate = checkRateLimit(`remove-token:${authUser.uid}:${getClientIp(req)}`, 30, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many token removal requests." });
      }
      if (!(await enforceAppCheckGate(req, res))) return;

      let body = req.body;
      if (typeof body === "string") {
        try {
          body = JSON.parse(body);
        } catch {}
      }
      const { userId, token } = body || {};
      if (userId && typeof userId === "string" && userId.trim() !== authUser.uid) {
        return res.status(403).json({ error: "Forbidden: Cannot remove FCM tokens for another user." });
      }

      const cleanToken = typeof token === "string" ? token.trim() : "";
      if (cleanToken && cleanToken.length > 4096) {
        return res.status(400).json({ error: "Invalid token parameter." });
      }

      const targetUserId = authUser.uid;
      const mem = userTokenCache.get(targetUserId);
      if (mem) {
        if (cleanToken) mem.delete(cleanToken);
        else mem.clear();
      }

      const candidateDbIds = getCandidateDatabaseIds(req);
      for (const dbId of candidateDbIds) {
        const dbInst = getAdminFirestoreForDb(dbId);
        if (!dbInst) continue;
        try {
          const userRef = dbInst.collection("users").doc(targetUserId);
          const secRef = userRef.collection("security").doc("tokens");
          let dbNotFound = false;
          const [secSnap, rootSnap] = await Promise.all([
            secRef.get().catch((err: any) => {
              if (isFirestoreNotFoundError(err)) dbNotFound = true;
              return null;
            }),
            userRef.get().catch((err: any) => {
              if (isFirestoreNotFoundError(err)) dbNotFound = true;
              return null;
            }),
          ]);
          if (dbNotFound) continue;

          if (secSnap && secSnap.exists) {
            const sData = secSnap.data() || {};
            const nextArr = cleanToken
              ? (Array.isArray(sData.fcmTokens) ? sData.fcmTokens : []).filter((t: any) => t !== cleanToken)
              : [];
            const patch: Record<string, any> = { fcmTokens: nextArr };
            if (!cleanToken || sData.pushToken === cleanToken) {
              patch.pushToken = nextArr[nextArr.length - 1] || FieldValue.delete();
            }
            await secRef.update(patch).catch(() => {});
          }
          if (rootSnap && rootSnap.exists) {
            const rData = rootSnap.data() || {};
            const hasLegacy = rData.pushToken || Array.isArray(rData.fcmTokens);
            if (hasLegacy) {
              const nextArr = cleanToken
                ? (Array.isArray(rData.fcmTokens) ? rData.fcmTokens : []).filter((t: any) => t !== cleanToken)
                : [];
              const patch: Record<string, any> = { fcmTokens: nextArr };
              if (!cleanToken || rData.pushToken === cleanToken) {
                patch.pushToken = nextArr[nextArr.length - 1] || FieldValue.delete();
              }
              await userRef.update(patch).catch(() => {});
            }
          }
        } catch (_) {}
      }

      return res.json({ ok: true, removed: true });
    } catch (err: any) {
      console.error("[/api/notifications/remove-token Error]:", err);
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to remove push token") });
    }
  });

  // Call Acceptance Endpoint (Used by native IncomingCallManager / CallActionReceiver)
  app.post("/api/calls/accept", express.json({ type: ["application/json", "text/plain"] }), async (req, res) => {
    try {
      let body = req.body;
      if (typeof body === "string") {
        try {
          body = JSON.parse(body);
        } catch {}
      }
      const { callId, sessionId } = body || {};
      if (!isValidFirestoreDocId(callId)) {
        return res.status(400).json({ error: "Missing or invalid callId parameter." });
      }

      // 1. Authenticate the caller with Firebase ID token
      const authUser = await verifyAuthToken(req);
      if (!authUser || !authUser.uid) {
        return res.status(401).json({ error: "Unauthorized: Valid Firebase ID token required." });
      }

      const rate = checkRateLimit(`calls-accept:${authUser.uid}:${getClientIp(req)}`, 40, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many call accept requests." });
      }
      if (!(await enforceAppCheckGate(req, res))) return;

      console.log(`[API] Processing native call acceptance for callId=${callId} by user=${authUser.uid}`);
      const candidateDbIds = getCandidateDatabaseIds(req);
      let activeDb: ReturnType<typeof getFirestore> | null = null;
      let txResult:
        | { ok: false; statusCode: number; cancelled?: boolean; callStatus?: string; error: string }
        | { ok: true; callerId: string; receiverId: string; callStatus: string; idempotent: boolean }
        | null = null;

      for (const dbId of candidateDbIds) {
        const dbInst = getAdminFirestoreForDb(dbId);
        if (!dbInst) continue;
        try {
          const callDocRef = dbInst.collection("calls").doc(callId);
          const attempt = await dbInst.runTransaction(async (tx) => {
            const snap = await tx.get(callDocRef);
            if (!snap.exists) {
              return { ok: false as const, statusCode: 404, error: "Call not found." };
            }

            const callData = snap.data() || {};
            const callerId = callData.callerId || "";
            const receiverId = callData.receiverId || "";
            const docSessionId = typeof callData.sessionId === "string" ? callData.sessionId.trim() : "";
            const currentStatus = String(callData.status || "").trim().toLowerCase();

            if (authUser.uid !== callerId && authUser.uid !== receiverId) {
              return {
                ok: false as const,
                statusCode: 403,
                error: "Forbidden: Authenticated user is not a participant in this call.",
              };
            }

            const [delCaller, delReceiver, blkCaller, blkReceiver] = await Promise.all([
              tx.get(dbInst.collection("deletedUsers").doc(callerId)),
              tx.get(dbInst.collection("deletedUsers").doc(receiverId)),
              tx.get(dbInst.collection("users").doc(callerId).collection("blockedUsers").doc(receiverId)),
              tx.get(dbInst.collection("users").doc(receiverId).collection("blockedUsers").doc(callerId)),
            ]);
            if (delCaller.exists || delReceiver.exists) {
              return {
                ok: false as const,
                statusCode: 403,
                error: "Forbidden: One of the call participant accounts has been deleted.",
              };
            }
            if (blkCaller.exists || blkReceiver.exists) {
              return {
                ok: false as const,
                statusCode: 403,
                error: "Forbidden: Calls are restricted due to an active block.",
              };
            }

            if (
              typeof sessionId === "string" &&
              sessionId.trim() &&
              docSessionId &&
              docSessionId !== sessionId.trim() &&
              sessionId.trim() !== callId
            ) {
              return { ok: false as const, statusCode: 409, error: "Call session mismatch." };
            }

            if (["ended", "cancelled", "rejected", "missed", "busy"].includes(currentStatus)) {
              return {
                ok: false as const,
                statusCode: 409,
                cancelled: true,
                callStatus: currentStatus,
                error: "Call already cancelled or ended.",
              };
            }

            const isAlreadyFurtherAlong = ["accepting", "connecting", "connected", "in_call"].includes(currentStatus);
            if (!isAlreadyFurtherAlong) {
              tx.set(
                callDocRef,
                {
                  status: "accepting",
                  acceptedAt: callData.acceptedAt || FieldValue.serverTimestamp(),
                },
                { merge: true }
              );
            }

            return {
              ok: true as const,
              callerId,
              receiverId,
              callStatus: isAlreadyFurtherAlong ? currentStatus : "accepting",
              idempotent: isAlreadyFurtherAlong,
            };
          });

          if (!attempt.ok && attempt.statusCode === 404) {
            continue;
          }
          activeDb = dbInst;
          txResult = attempt;
          break;
        } catch (txErr: any) {
          if (isFirestoreNotFoundError(txErr)) continue;
          throw txErr;
        }
      }

      if (!txResult) {
        if (!getAdminFirestore()) {
          return res.status(500).json({ error: "Database service unavailable." });
        }
        return res.status(404).json({ error: "Call not found." });
      }

      if (!txResult.ok && "error" in txResult) {
        if (txResult.statusCode === 403) {
          console.warn(`[API] Forbidden: User ${authUser.uid} is not a participant in call ${callId}`);
        }
        return res.status(txResult.statusCode).json({
          ok: false,
          ...(txResult.cancelled ? { cancelled: true, status: txResult.callStatus } : {}),
          error: txResult.error,
        });
      }

      const { callerId, receiverId, idempotent, callStatus } = txResult as {
        ok: true;
        callerId: string;
        receiverId: string;
        callStatus: string;
        idempotent: boolean;
      };

      // 4. Notify the caller (or other participant) via FCM data push when newly transitioning to accepting
      const otherParticipantId = authUser.uid === callerId ? receiverId : callerId;
      if (otherParticipantId && !idempotent) {
        try {
          let targetTokens: string[] = [];
          const memTokens = userTokenCache.get(otherParticipantId);
          if (memTokens) memTokens.forEach((t) => targetTokens.push(t));
          for (const dbId of candidateDbIds) {
            const dbInst = getAdminFirestoreForDb(dbId) || activeDb;
            if (!dbInst) continue;
            const [secSnap, userDoc] = await Promise.all([
              dbInst.collection("users").doc(otherParticipantId).collection("security").doc("tokens").get().catch(() => null),
              dbInst.collection("users").doc(otherParticipantId).get().catch(() => null),
            ]);
            if (secSnap && secSnap.exists) {
              if (Array.isArray(secSnap.data()?.fcmTokens)) targetTokens.push(...secSnap.data()!.fcmTokens);
              if (secSnap.data()?.pushToken) targetTokens.push(secSnap.data()!.pushToken);
            }
            if (userDoc && userDoc.exists) {
              const uData = userDoc.data() || {};
              if (Array.isArray(uData.fcmTokens)) targetTokens.push(...uData.fcmTokens);
              if (uData.pushToken) targetTokens.push(uData.pushToken);
            }
            if (targetTokens.length > 0) break;
          }
          const uniqueTokens = Array.from(new Set(targetTokens.filter(t => typeof t === "string" && t.trim().length > 10)));
          if (uniqueTokens.length > 0) {
            const adminApp = getFirebaseAdmin();
            if (adminApp) {
              const fcmResp = await getMessaging(adminApp).sendEachForMulticast({
                tokens: uniqueTokens,
                data: {
                  type: "call_accepted",
                  callId,
                  sessionId: sessionId || "",
                  status: "accepting",
                  timestamp: String(Date.now()),
                },
                android: {
                  priority: "high",
                  ttl: 60 * 1000,
                },
              });
              const dead = fcmResp.responses
                .map((r, i) => (!r.success && isStaleFcmTokenError(r.error?.code, r.error?.message) ? uniqueTokens[i] : ""))
                .filter(Boolean);
              if (dead.length > 0) {
                const oauth = await getGoogleOAuthAccessToken().catch(() => null);
                await pruneStaleFcmTokens({ recipientUserId: otherParticipantId, badTokens: dead, candidateDbIds, oauth }).catch(() => {});
              }
              console.log(`[API] Dispatched call_accepted FCM to participant ${otherParticipantId} (${fcmResp.successCount}/${uniqueTokens.length} devices)`);
            }
          }
        } catch (pushErr) {
          console.warn("[API] Non-fatal error pushing call_accepted:", pushErr);
        }
      }

      return res.json({ ok: true, callId, status: callStatus, idempotent });
    } catch (err: any) {
      console.error("[/api/calls/accept Error]:", err);
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to accept call") });
    }
  });

  // Call Rejection / Missed Endpoint (Used by native CallActionReceiver and background tasks)
  app.post("/api/calls/reject", express.json({ type: ["application/json", "text/plain"] }), async (req, res) => {
    try {
      let body = req.body;
      if (typeof body === "string") {
        try {
          body = JSON.parse(body);
        } catch {}
      }
      const { callId, sessionId, reason, action } = body || {};
      if (!isValidFirestoreDocId(callId)) {
        return res.status(400).json({ error: "Missing or invalid callId parameter." });
      }

      // 1. Authenticate the caller with Firebase ID token
      const authUser = await verifyAuthToken(req);
      if (!authUser || !authUser.uid) {
        return res.status(401).json({ error: "Unauthorized: Valid Firebase ID token required." });
      }

      const rate = checkRateLimit(`calls-reject:${authUser.uid}:${getClientIp(req)}`, 40, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many call reject requests." });
      }
      if (!(await enforceAppCheckGate(req, res))) return;

      const safeReason = String(reason || "Declined by user").slice(0, 120);
      const reasonLower = safeReason.toLowerCase();
      const targetTerminalStatus =
        action === "miss" ||
        reasonLower.includes("timed out") ||
        reasonLower.includes("missed") ||
        reasonLower.includes("no answer")
          ? "missed"
          : "rejected";

      console.log(`[API] Processing call ${targetTerminalStatus} for callId=${callId} by user=${authUser.uid}, reason=${safeReason}`);
      const candidateDbIds = getCandidateDatabaseIds(req);
      let activeDb: ReturnType<typeof getFirestore> | null = null;
      let txResult:
        | { ok: false; statusCode: number; connected?: boolean; callStatus?: string; error: string }
        | { ok: true; callerId: string; receiverId: string; callStatus: string; idempotent: boolean }
        | null = null;

      for (const dbId of candidateDbIds) {
        const dbInst = getAdminFirestoreForDb(dbId);
        if (!dbInst) continue;
        try {
          const callDocRef = dbInst.collection("calls").doc(callId);
          const attempt = await dbInst.runTransaction(async (tx) => {
            const snap = await tx.get(callDocRef);
            if (!snap.exists) {
              return { ok: false as const, statusCode: 404, error: "Call not found." };
            }

            const callData = snap.data() || {};
            const callerId = callData.callerId || "";
            const receiverId = callData.receiverId || "";
            const docSessionId = typeof callData.sessionId === "string" ? callData.sessionId.trim() : "";
            const currentStatus = String(callData.status || "").trim().toLowerCase();

            if (authUser.uid !== callerId && authUser.uid !== receiverId) {
              return {
                ok: false as const,
                statusCode: 403,
                error: "Forbidden: Authenticated user is not a participant in this call.",
              };
            }

            const [delCaller, delReceiver, blkCaller, blkReceiver] = await Promise.all([
              tx.get(dbInst.collection("deletedUsers").doc(callerId)),
              tx.get(dbInst.collection("deletedUsers").doc(receiverId)),
              tx.get(dbInst.collection("users").doc(callerId).collection("blockedUsers").doc(receiverId)),
              tx.get(dbInst.collection("users").doc(receiverId).collection("blockedUsers").doc(callerId)),
            ]);
            if (delCaller.exists || delReceiver.exists) {
              return {
                ok: false as const,
                statusCode: 403,
                error: "Forbidden: One of the call participant accounts has been deleted.",
              };
            }
            if (blkCaller.exists || blkReceiver.exists) {
              return {
                ok: false as const,
                statusCode: 403,
                error: "Forbidden: Calls are restricted due to an active block.",
              };
            }

            if (
              typeof sessionId === "string" &&
              sessionId.trim() &&
              docSessionId &&
              docSessionId !== sessionId.trim() &&
              sessionId.trim() !== callId
            ) {
              return { ok: false as const, statusCode: 409, error: "Call session mismatch." };
            }

            if (["connected", "in_call"].includes(currentStatus)) {
              return {
                ok: false as const,
                statusCode: 409,
                connected: true,
                callStatus: currentStatus,
                error: "Cannot reject/miss a connected call.",
              };
            }

            if (["ended", "cancelled", "rejected", "missed", "busy"].includes(currentStatus)) {
              return {
                ok: true as const,
                callerId,
                receiverId,
                callStatus: currentStatus,
                idempotent: true,
              };
            }

            const finalStatus =
              authUser.uid === callerId && targetTerminalStatus === "rejected"
                ? "cancelled"
                : targetTerminalStatus;

            tx.set(
              callDocRef,
              {
                status: finalStatus,
                endedAt: FieldValue.serverTimestamp(),
                endReason: safeReason,
              },
              { merge: true }
            );

            return {
              ok: true as const,
              callerId,
              receiverId,
              callStatus: finalStatus,
              idempotent: false,
            };
          });

          if (!attempt.ok && attempt.statusCode === 404) {
            continue;
          }
          activeDb = dbInst;
          txResult = attempt;
          break;
        } catch (txErr: any) {
          if (isFirestoreNotFoundError(txErr)) continue;
          throw txErr;
        }
      }

      if (!txResult) {
        if (!getAdminFirestore()) {
          return res.status(500).json({ error: "Database service unavailable." });
        }
        return res.status(404).json({ error: "Call not found." });
      }

      if (!txResult.ok && "error" in txResult) {
        return res.status(txResult.statusCode).json({
          ok: false,
          ...(txResult.connected ? { connected: true, status: txResult.callStatus } : {}),
          error: txResult.error,
        });
      }

      const { callerId, receiverId, idempotent, callStatus: finalStatus } = txResult as {
        ok: true;
        callerId: string;
        receiverId: string;
        callStatus: string;
        idempotent: boolean;
      };

      // 4. Notify the other participant that call was rejected/cancelled/missed only if newly transitioned
      const otherParticipantId = authUser.uid === callerId ? receiverId : callerId;
      if (otherParticipantId && !idempotent) {
        try {
          let targetTokens: string[] = [];
          const memTokens = userTokenCache.get(otherParticipantId);
          if (memTokens) memTokens.forEach((t) => targetTokens.push(t));
          for (const dbId of candidateDbIds) {
            const dbInst = getAdminFirestoreForDb(dbId) || activeDb;
            if (!dbInst) continue;
            const [secSnap, userDoc] = await Promise.all([
              dbInst.collection("users").doc(otherParticipantId).collection("security").doc("tokens").get().catch(() => null),
              dbInst.collection("users").doc(otherParticipantId).get().catch(() => null),
            ]);
            if (secSnap && secSnap.exists) {
              if (Array.isArray(secSnap.data()?.fcmTokens)) targetTokens.push(...secSnap.data()!.fcmTokens);
              if (secSnap.data()?.pushToken) targetTokens.push(secSnap.data()!.pushToken);
            }
            if (userDoc && userDoc.exists) {
              const uData = userDoc.data() || {};
              if (Array.isArray(uData.fcmTokens)) targetTokens.push(...uData.fcmTokens);
              if (uData.pushToken) targetTokens.push(uData.pushToken);
            }
            if (targetTokens.length > 0) break;
          }
          const uniqueTokens = Array.from(new Set(targetTokens.filter(t => typeof t === "string" && t.trim().length > 10)));
          if (uniqueTokens.length > 0) {
            const adminApp = getFirebaseAdmin();
            if (adminApp) {
              const fcmResp = await getMessaging(adminApp).sendEachForMulticast({
                tokens: uniqueTokens,
                data: {
                  type: finalStatus === "missed" ? "call_missed" : "call_cancelled",
                  callId,
                  sessionId: sessionId || "",
                  reason: safeReason,
                  timestamp: String(Date.now()),
                },
                android: {
                  priority: "high",
                  ttl: 60 * 1000,
                },
              });
              const dead = fcmResp.responses
                .map((r, i) => (!r.success && isStaleFcmTokenError(r.error?.code, r.error?.message) ? uniqueTokens[i] : ""))
                .filter(Boolean);
              if (dead.length > 0) {
                const oauth = await getGoogleOAuthAccessToken().catch(() => null);
                await pruneStaleFcmTokens({ recipientUserId: otherParticipantId, badTokens: dead, candidateDbIds, oauth }).catch(() => {});
              }
              console.log(`[API] Dispatched ${finalStatus} FCM to participant ${otherParticipantId} (${fcmResp.successCount}/${uniqueTokens.length} devices)`);
            }
          }
        } catch (pushErr) {
          console.warn("[API] Non-fatal error pushing call termination:", pushErr);
        }
      }

      return res.json({ ok: true, callId, status: finalStatus, idempotent });
    } catch (err: any) {
      console.error("[/api/calls/reject Error]:", err);
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to reject call") });
    }
  });

  // Chat Notification Action: Mark Chat as Read (Authenticated Participant Only)
  app.post("/api/chat/mark-read", express.json({ type: ["application/json", "text/plain"] }), async (req, res) => {
    try {
      const authUser = await verifyAuthToken(req);
      if (!authUser || !authUser.uid) {
        return res.status(401).json({ error: "Unauthorized: Valid Firebase ID token required." });
      }

      const rate = checkRateLimit(`chat-mark-read:${authUser.uid}:${getClientIp(req)}`, 80, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many mark-read requests." });
      }
      if (!(await enforceAppCheckGate(req, res))) return;

      let body = req.body;
      if (typeof body === "string") {
        try { body = JSON.parse(body); } catch (_) {}
      }
      const { chatId, userId } = body || {};
      if (!isValidFirestoreDocId(chatId)) {
        return res.status(400).json({ error: "Valid chatId is required." });
      }
      if (userId && typeof userId === "string" && userId.trim() !== authUser.uid) {
        return res.status(403).json({ error: "Forbidden: userId does not match authenticated user." });
      }
      const effectiveUserId = authUser.uid;
      const rawChatId = chatId.trim();
      const candidateChatIds = [rawChatId];
      if (rawChatId.includes("_")) {
        const parts = rawChatId.split("_");
        if (parts.length === 2 && parts[0] && parts[1]) {
          const reversed = `${parts[1]}_${parts[0]}`;
          if (!candidateChatIds.includes(reversed)) candidateChatIds.push(reversed);
        }
      }

      const candidateDbIds = getCandidateDatabaseIds(req);
      let resolvedDb: ReturnType<typeof getFirestore> | null = null;
      let chatDocRef: FirebaseFirestore.DocumentReference | null = null;
      let snap: FirebaseFirestore.DocumentSnapshot | null = null;
      let resolvedChatId = rawChatId;

      outerMarkRead: for (const dbId of candidateDbIds) {
        const dbInstance = getAdminFirestoreForDb(dbId);
        if (!dbInstance) continue;
        for (const cId of candidateChatIds) {
          for (const coll of ["conversations", "chats"] as const) {
            const ref = dbInstance.collection(coll).doc(cId);
            const docSnap = await ref.get().catch(() => null);
            if (docSnap && docSnap.exists) {
              resolvedDb = dbInstance;
              chatDocRef = ref;
              snap = docSnap;
              resolvedChatId = cId;
              break outerMarkRead;
            }
          }
        }
      }

      if (!resolvedDb) {
        return res.status(getAdminFirestore() ? 404 : 503).json({
          error: getAdminFirestore() ? "Conversation not found." : "Database service unavailable.",
        });
      }
      if (!snap || !snap.exists || !chatDocRef) {
        return res.status(404).json({ error: "Conversation not found." });
      }

      const chatData = snap.data() || {};
      const participants = Array.isArray(chatData.participantIds) ? chatData.participantIds : [];
      const canonicalParticipants = resolvedChatId.includes("_") ? resolvedChatId.split("_") : [];
      if (!participants.includes(effectiveUserId) && !canonicalParticipants.includes(effectiveUserId)) {
        return res.status(403).json({ error: "Forbidden: User is not a participant in this conversation." });
      }

      // Do not leak read receipts or clear pending state when the recipient previews an incoming message request
      const reqStatus = String(chatData.requestStatus || "").trim();
      const isReqFlag = Boolean(chatData.isRequest);
      const reqBy = String(chatData.requestedBy || "").trim();
      const reqTo = String(chatData.requestedTo || "").trim();
      const isIncomingPendingForMe =
        reqStatus !== "accepted" &&
        reqStatus !== "declined" &&
        reqStatus !== "deleted" &&
        (reqStatus === "pending" || isReqFlag) &&
        (reqTo === effectiveUserId || (Boolean(reqBy) && reqBy !== effectiveUserId));
      if (isIncomingPendingForMe) {
        return res.json({ ok: true, chatId: resolvedChatId, skippedPendingRequest: true });
      }

      // 1. Reset unreadCount for this user using nested map syntax
      await chatDocRef.set({
        unreadCount: {
          [effectiveUserId]: 0,
        },
      }, { merge: true });

      // 2. Mark recent unread messages sent by other participants as seen
      const msgsQuery = await chatDocRef.collection("messages")
        .where("senderId", "!=", effectiveUserId)
        .limit(30)
        .get();

      const batch = resolvedDb.batch();
      let updateCount = 0;
      msgsQuery.forEach((docSnap) => {
        const m = docSnap.data();
        if (!m.isRead || m.status !== "seen") {
          batch.update(docSnap.ref, {
            isRead: true,
            status: "seen",
            readAt: FieldValue.serverTimestamp(),
          });
          updateCount++;
        }
      });
      if (updateCount > 0) {
        await batch.commit();
      }

      return res.json({ ok: true, chatId: resolvedChatId });
    } catch (err: any) {
      console.error("[/api/chat/mark-read Error]:", err);
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to mark chat as read") });
    }
  });

  // Chat Notification Action: Send Inline Reply (Authenticated Participant Only)
  app.post("/api/chat/send-reply", express.json({ type: ["application/json", "text/plain"] }), async (req, res) => {
    try {
      const authUser = await verifyAuthToken(req);
      if (!authUser || !authUser.uid) {
        return res.status(401).json({ error: "Unauthorized: Valid Firebase ID token required." });
      }

      const rate = checkRateLimit(`chat-reply:${authUser.uid}:${getClientIp(req)}`, 60, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many reply requests." });
      }
      if (!(await enforceAppCheckGate(req, res))) return;

      let body = req.body;
      if (typeof body === "string") {
        try { body = JSON.parse(body); } catch (_) {}
      }
      const { chatId, text, senderId, recipientId, senderName, clientMsgId, backendUrl: bodyBackendUrl } = body || {};
      if (!isValidFirestoreDocId(chatId) || !text || typeof text !== "string" || !text.trim()) {
        return res.status(400).json({ error: "Valid chatId and non-empty text are required." });
      }
      if (text.trim().length > 4000) {
        return res.status(400).json({ error: "Message exceeds maximum length." });
      }
      if (senderId && typeof senderId === "string" && senderId.trim() !== authUser.uid) {
        return res.status(403).json({ error: "Forbidden: senderId does not match authenticated user." });
      }
      const effectiveSenderId = authUser.uid;
      const rawChatId = chatId.trim();
      const candidateChatIds = [rawChatId];
      if (rawChatId.includes("_")) {
        const parts = rawChatId.split("_");
        if (parts.length === 2 && parts[0] && parts[1]) {
          const reversed = `${parts[1]}_${parts[0]}`;
          if (!candidateChatIds.includes(reversed)) candidateChatIds.push(reversed);
        }
      }

      const candidateDbIds = getCandidateDatabaseIds(req);
      let primaryAdminDb = getAdminFirestore();
      if (!primaryAdminDb) {
        return res.status(503).json({ error: "Database service unavailable." });
      }

      let resolvedDb: ReturnType<typeof getFirestore> = primaryAdminDb;
      let chatDocRef: FirebaseFirestore.DocumentReference | null = null;
      let chatSnap: FirebaseFirestore.DocumentSnapshot | null = null;
      let resolvedChatId = rawChatId;

      outerReply: for (const dbId of candidateDbIds) {
        const dbInstance = getAdminFirestoreForDb(dbId);
        if (!dbInstance) continue;
        for (const cId of candidateChatIds) {
          for (const coll of ["conversations", "chats"] as const) {
            const ref = dbInstance.collection(coll).doc(cId);
            const snap = await ref.get().catch(() => null);
            if (snap && snap.exists) {
              resolvedDb = dbInstance;
              chatDocRef = ref;
              chatSnap = snap;
              resolvedChatId = cId;
              break outerReply;
            }
          }
        }
      }

      const canonicalParts = rawChatId.includes("_") ? rawChatId.split("_") : [];
      const isCanonicalParticipant = canonicalParts.length === 2 && canonicalParts.includes(effectiveSenderId);
      const isNewDoc = !chatSnap || !chatSnap.exists;

      if (isNewDoc) {
        if (!isCanonicalParticipant) {
          return res.status(404).json({ error: "Conversation not found." });
        }
        resolvedDb = primaryAdminDb;
        chatDocRef = primaryAdminDb.collection("conversations").doc(rawChatId);
        resolvedChatId = rawChatId;
      }

      const docData = chatSnap?.data() || {};
      const participants = Array.isArray(docData.participantIds) ? docData.participantIds : [];
      const resolvedCanonicalParts = resolvedChatId.includes("_") ? resolvedChatId.split("_") : [];
      if (
        !isNewDoc &&
        !participants.includes(effectiveSenderId) &&
        !resolvedCanonicalParts.includes(effectiveSenderId)
      ) {
        return res.status(403).json({ error: "Forbidden: Authenticated user is not a participant in this conversation." });
      }

      let targetRecipientId = typeof recipientId === "string" ? recipientId.trim() : "";
      if (!targetRecipientId) {
        targetRecipientId =
          participants.find((id: string) => id !== effectiveSenderId) ||
          resolvedCanonicalParts.find((id: string) => id !== effectiveSenderId) ||
          "";
      }
      if (
        targetRecipientId &&
        participants.length > 0 &&
        !participants.includes(targetRecipientId) &&
        !resolvedCanonicalParts.includes(targetRecipientId)
      ) {
        return res.status(403).json({ error: "Forbidden: recipientId is not a participant in this conversation." });
      }
      if (targetRecipientId && targetRecipientId === effectiveSenderId) {
        return res.status(400).json({ error: "Cannot message yourself." });
      }

      // Enforce block state, declined-request lock, and mutual-follow request routing
      const existingReqStatus = String(docData.requestStatus || "").trim();
      const existingIsReq = Boolean(docData.isRequest);
      const existingReqBy = String(docData.requestedBy || "").trim();
      const existingReqTo = String(docData.requestedTo || "").trim();
      const existingLastSender = String(docData.lastMessageSenderId || "").trim();
      const existingLastMsg = String(docData.lastMessage || "").trim();

      if (!isNewDoc && (existingReqStatus === "declined" || existingReqStatus === "deleted")) {
        return res.status(403).json({ error: "This message request was declined. Further contact is disabled." });
      }

      let serverReplyRequestFields: Record<string, any> = {};
      let serverReplyIsPendingRequest = false;

      if (targetRecipientId) {
        let isPairBlocked = false;
        let senderFollowsRecipient = false;
        let recipientFollowsSender = false;
        const isRecipientReplying =
          (existingReqStatus === "pending" || existingIsReq) &&
          (existingReqTo === effectiveSenderId ||
            (Boolean(existingReqBy) && existingReqBy !== effectiveSenderId) ||
            (!existingReqTo && !existingReqBy && Boolean(existingLastSender) && existingLastSender !== effectiveSenderId));
        const needsMutualCheck = (isNewDoc || existingReqStatus !== "accepted") && !isRecipientReplying;

        await Promise.all(
          candidateDbIds.map(async (dbId) => {
            const dbInst = getAdminFirestoreForDb(dbId);
            if (!dbInst) return;
            const [b1, b2, f1, f2, u1, u2] = await Promise.all([
              dbInst.collection("users").doc(effectiveSenderId).collection("blockedUsers").doc(targetRecipientId).get().catch(() => null),
              dbInst.collection("users").doc(targetRecipientId).collection("blockedUsers").doc(effectiveSenderId).get().catch(() => null),
              needsMutualCheck ? dbInst.collection("users").doc(effectiveSenderId).collection("following").doc(targetRecipientId).get().catch(() => null) : Promise.resolve(null),
              needsMutualCheck ? dbInst.collection("users").doc(targetRecipientId).collection("following").doc(effectiveSenderId).get().catch(() => null) : Promise.resolve(null),
              needsMutualCheck ? dbInst.collection("users").doc(effectiveSenderId).get().catch(() => null) : Promise.resolve(null),
              needsMutualCheck ? dbInst.collection("users").doc(targetRecipientId).get().catch(() => null) : Promise.resolve(null),
            ]);
            if ((b1 && b1.exists) || (b2 && b2.exists)) isPairBlocked = true;
            if (f1 && f1.exists) senderFollowsRecipient = true;
            if (f2 && f2.exists) recipientFollowsSender = true;
            if (u1 && u1.exists) {
              const fl = (u1.data() || {}).followingList;
              if (Array.isArray(fl) && fl.includes(targetRecipientId)) senderFollowsRecipient = true;
            }
            if (u2 && u2.exists) {
              const fl = (u2.data() || {}).followingList;
              if (Array.isArray(fl) && fl.includes(effectiveSenderId)) recipientFollowsSender = true;
            }
          })
        );

        if (isPairBlocked) {
          return res.status(403).json({ error: "Messaging is restricted due to an active block." });
        }

        const isMutualFollow = !needsMutualCheck || (senderFollowsRecipient && recipientFollowsSender);
        let requestFieldsUpdate: Record<string, any> = {};
        if (existingReqStatus !== "accepted") {
          if (existingReqStatus === "pending" || existingIsReq) {
            if (isRecipientReplying || isMutualFollow) {
              requestFieldsUpdate = { requestStatus: "accepted", isRequest: false };
            } else {
              requestFieldsUpdate = {
                requestStatus: "pending",
                isRequest: true,
                requestedBy: existingReqBy || effectiveSenderId,
                requestedTo: existingReqTo || targetRecipientId,
              };
            }
          } else {
            const existingPlaceholder =
              !existingLastMsg ||
              existingLastMsg.toLowerCase() === "conversation initiated" ||
              existingLastMsg.toLowerCase() === "started a conversation";
            if (!isNewDoc && existingLastSender && existingLastSender !== effectiveSenderId && !existingPlaceholder) {
              requestFieldsUpdate = { requestStatus: "accepted", isRequest: false };
            } else if (isMutualFollow) {
              requestFieldsUpdate = { requestStatus: "accepted", isRequest: false };
            } else {
              requestFieldsUpdate = {
                requestStatus: "pending",
                isRequest: true,
                requestedBy: effectiveSenderId,
                requestedTo: targetRecipientId,
              };
            }
          }
        }
        serverReplyRequestFields = requestFieldsUpdate;
        serverReplyIsPendingRequest =
          requestFieldsUpdate.requestStatus === "pending" ||
          ((existingReqStatus === "pending" || existingIsReq) && requestFieldsUpdate.requestStatus !== "accepted");
      }

      let cleanSenderName = String(senderName || "").trim().slice(0, 80);
      let senderPhoto = "";
      const needsSenderLookup = !cleanSenderName || cleanSenderName === "SwapSkill User" || cleanSenderName === "You";
      if (needsSenderLookup) {
        try {
          for (const dbId of candidateDbIds) {
            const dbInst = getAdminFirestoreForDb(dbId);
            if (!dbInst) continue;
            const sDoc = await dbInst.collection("users").doc(effectiveSenderId).get().catch(() => null);
            if (sDoc && sDoc.exists) {
              const sData = sDoc.data() || {};
              const resolvedName = sData.name || sData.displayName || sData.fullName || "";
              const resolvedPhoto = sData.photoURL || sData.avatar || "";
              if (resolvedName && (!cleanSenderName || cleanSenderName === "SwapSkill User" || cleanSenderName === "You")) {
                cleanSenderName = String(resolvedName).trim().slice(0, 80);
              }
              if (resolvedPhoto) senderPhoto = String(resolvedPhoto);
              if (resolvedName) break;
            }
          }
        } catch (_) {}
      }
      const finalSenderName = cleanSenderName || "SwapSkill User";

      const trimmedText = text.trim();
      const nowMs = Date.now();
      const now = FieldValue.serverTimestamp();
      const validClientMsgId =
        typeof clientMsgId === "string" && /^[A-Za-z0-9_-]{4,120}$/.test(clientMsgId.trim())
          ? clientMsgId.trim()
          : "";
      const msgDocRef = validClientMsgId
        ? chatDocRef!.collection("messages").doc(validClientMsgId)
        : chatDocRef!.collection("messages").doc();
      const finalMessageId = msgDocRef.id;

      const unreadCountMap: Record<string, any> = {
        [effectiveSenderId]: 0,
      };
      if (targetRecipientId) {
        unreadCountMap[targetRecipientId] = FieldValue.increment(1);
      }

      const convWritePayload: Record<string, any> = {
        id: resolvedChatId,
        lastMessage: trimmedText,
        lastMessageSenderId: effectiveSenderId,
        lastMessageTime: now,
        lastMessageAt: now,
        updatedAt: now,
        unreadCount: unreadCountMap,
        ...serverReplyRequestFields,
      };
      if (isNewDoc && targetRecipientId) {
        convWritePayload.participantIds = [effectiveSenderId, targetRecipientId].sort();
        convWritePayload.createdAt = now;
      }

      // Persist message + parent metadata atomically before dispatching notification/FCM
      await Promise.all([
        msgDocRef.set(
          {
            text: trimmedText,
            senderId: effectiveSenderId,
            senderName: finalSenderName,
            clientMsgId: finalMessageId,
            clientTimestamp: nowMs,
            status: "sent",
            isRead: false,
            deleted: false,
            pinned: false,
            reactions: {},
            deletedFor: [],
            timestamp: now,
            createdAt: now,
          },
          { merge: true }
        ),
        chatDocRef!.set(convWritePayload, { merge: true }),
      ]);

      // Await in-app notification & FCM dispatch before responding so Cloud Run/serverless never drops background push
      if (targetRecipientId) {
        try {
          const replyNotifType = serverReplyIsPendingRequest ? "message_request" : "chat";
          const replyPreviewBody = serverReplyIsPendingRequest
            ? `sent you a message request: "${trimmedText.substring(0, 50)}"`
            : trimmedText.length > 70
            ? trimmedText.substring(0, 70) + "..."
            : trimmedText;
          const notifTask = resolvedDb
            .collection("users")
            .doc(targetRecipientId)
            .collection("notifications")
            .add({
              type: replyNotifType,
              senderId: effectiveSenderId,
              senderName: finalSenderName,
              ...(senderPhoto ? { senderPhoto } : {}),
              referenceId: resolvedChatId,
              chatId: resolvedChatId,
              messageId: finalMessageId,
              message: serverReplyIsPendingRequest ? replyPreviewBody : trimmedText,
              read: false,
              createdAt: FieldValue.serverTimestamp(),
              createdTimestamp: nowMs,
            })
            .catch(() => null);

          const tokenLookupAndSendTask = (async () => {
            const targetTokens: string[] = [];
            const cachedTokens = userTokenCache.get(targetRecipientId);
            if (cachedTokens && cachedTokens.size > 0) {
              cachedTokens.forEach((t) => targetTokens.push(t));
            }

            const tokenReads: Promise<void>[] = [];
            for (const dbId of candidateDbIds) {
              const dbInst = getAdminFirestoreForDb(dbId);
              if (!dbInst) continue;
              tokenReads.push(
                Promise.all([
                  dbInst.collection("users").doc(targetRecipientId).collection("security").doc("tokens").get().catch(() => null),
                  dbInst.collection("users").doc(targetRecipientId).get().catch(() => null),
                ]).then(([secSnap, userDoc]) => {
                  if (secSnap && secSnap.exists) {
                    const sData = secSnap.data() || {};
                    if (Array.isArray(sData.fcmTokens)) targetTokens.push(...sData.fcmTokens);
                    if (sData.pushToken) targetTokens.push(sData.pushToken);
                  }
                  if (userDoc && userDoc.exists) {
                    const uData = userDoc.data() || {};
                    if (Array.isArray(uData.fcmTokens)) targetTokens.push(...uData.fcmTokens);
                    if (uData.pushToken) targetTokens.push(uData.pushToken);
                  }
                })
              );
            }
            await Promise.all(tokenReads);

            const uniqueTokens = Array.from(
              new Set(targetTokens.filter((t: any) => typeof t === "string" && t.trim().length > 10))
            );
            if (uniqueTokens.length > 0) {
              let mem = userTokenCache.get(targetRecipientId);
              if (!mem) {
                mem = new Set<string>();
                userTokenCache.set(targetRecipientId, mem);
              }
              for (const tok of uniqueTokens) mem.add(tok);

              const activeBackendUrl = resolveSafeBackendUrl(req, bodyBackendUrl);

              const adminApp = getFirebaseAdmin();
              if (adminApp) {
                const replyPushData: Record<string, string> = {
                  type: replyNotifType,
                  chatId: resolvedChatId,
                  messageId: finalMessageId,
                  senderId: effectiveSenderId,
                  senderName: finalSenderName,
                  ...(senderPhoto ? { senderPhoto } : {}),
                  recipientId: targetRecipientId,
                  title: finalSenderName,
                  body: replyPreviewBody,
                  fullMessage: trimmedText,
                  channelId: "swapskill_messages",
                  backendUrl: activeBackendUrl,
                  createdAtMs: String(nowMs),
                };
                const replyResp = await getMessaging(adminApp).sendEachForMulticast({
                  tokens: uniqueTokens,
                  data: replyPushData,
                  android: {
                    priority: "high",
                    directBootOk: true,
                    ttl: 86400 * 1000,
                  },
                  apns: {
                    headers: {
                      "apns-priority": "10",
                      "apns-push-type": "alert",
                    },
                    payload: {
                      aps: {
                        alert: {
                          title: finalSenderName,
                          body: replyPushData.body,
                        },
                        sound: "default",
                        badge: 1,
                      },
                      ...replyPushData,
                    },
                  },
                  webpush: {
                    headers: {
                      Urgency: "high",
                      TTL: "86400",
                    },
                    data: replyPushData,
                    notification: {
                      title: finalSenderName,
                      body: replyPushData.body,
                      icon: "/favicon.ico",
                    },
                  },
                });
                const deadReplyTokens = replyResp.responses
                  .map((r, i) => (!r.success && isStaleFcmTokenError(r.error?.code, r.error?.message) ? uniqueTokens[i] : ""))
                  .filter(Boolean);
                if (deadReplyTokens.length > 0) {
                  const oauth = await getGoogleOAuthAccessToken().catch(() => null);
                  await pruneStaleFcmTokens({
                    recipientUserId: targetRecipientId,
                    badTokens: deadReplyTokens,
                    candidateDbIds,
                    oauth,
                  }).catch(() => {});
                }
                console.log(`[API] Inline reply sent and FCM dispatched to ${targetRecipientId} (${replyResp.successCount}/${uniqueTokens.length} devices)`);
              }
            }
          })();

          await Promise.allSettled([notifTask, tokenLookupAndSendTask]);
        } catch (pushErr) {
          console.warn("[API] Failed to dispatch reply FCM:", pushErr);
        }
      }

      return res.json({ ok: true, messageId: finalMessageId, chatId: resolvedChatId });
    } catch (err: any) {
      console.error("[/api/chat/send-reply Error]:", err);
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to send reply") });
    }
  });

  // Server-authoritative Session Lifecycle & Live Presence Check-In Endpoints
  // Handles /api/session/accept, /api/session/join, /api/session/heartbeat, /api/session/leave
  app.all("/api/session/:action", express.json({ type: ["application/json", "text/plain"] }), (req, res) => {
    return handleSessionAction(req, res, getAdminFirestore());
  });

  // Strict Admin-Only Endpoint: Decrypts encrypted verification dossiers (RSA-OAEP-2048 + AES-256-GCM)
  app.post("/api/admin/verification/decrypt", async (req, res) => {
    try {
      const authUser = await verifyAuthToken(req);
      if (!authUser) {
        return res.status(401).json({
          error: "Unauthorized: Valid authentication required.",
        });
      }
      if (
        authUser.email?.toLowerCase() !== VERIFICATION_ADMIN_EMAIL ||
        authUser.emailVerified !== true
      ) {
        return res.status(403).json({
          error: "Forbidden: Verified admin credentials required to decrypt verification dossiers.",
        });
      }
      const adminUser = authUser;

      const rate = checkRateLimit(`admin-decrypt:${adminUser.uid}:${getClientIp(req)}`, 30, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many decryption requests." });
      }
      if (!(await enforceAppCheckGate(req, res))) return;

      if (!process.env.VERIFICATION_RSA_PRIVATE_KEY?.trim()) {
        return res.status(503).json({
          error: "Service unavailable: VERIFICATION_RSA_PRIVATE_KEY is not configured.",
        });
      }

      const items = Array.isArray(req.body?.items) ? req.body.items : [];
      if (items.length > 50) {
        return res.status(400).json({ error: "Batch size limit exceeded (max 50 items)." });
      }

      const results = items.map((item: any) => {
        try {
          const decrypted = decryptVerificationEnvelope(item.encryptedEnvelope);
          return {
            id: String(item.id || ""),
            ok: true,
            dossier: decrypted.dossier,
            integrityVerified: decrypted.integrityVerified,
          };
        } catch (err: any) {
          return {
            id: String(item.id || ""),
            ok: false,
            error: "Decryption failed",
          };
        }
      });

      return res.status(200).json({ ok: true, results });
    } catch (err: any) {
      console.error("[/api/admin/verification/decrypt Error]:", err);
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to decrypt dossiers.") });
    }
  });

  // Lightweight Admin Notification Alert when a user submits a verification request (0 client queries)
  app.post("/api/verification/notify-admin", async (req, res) => {
    try {
      const authUser = await verifyAuthToken(req);
      if (!authUser) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      const rate = checkRateLimit(`verify-notify:${authUser.uid}:${getClientIp(req)}`, 5, 10 * 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many verification notifications. Please wait before trying again." });
      }
      if (!(await enforceAppCheckGate(req, res))) return;
      const applicantName = String(req.body?.applicantName || "A member").slice(0, 80);
      const category = String(req.body?.category || "skilled").slice(0, 32);

      const adminDb = getAdminFirestore();
      if (!adminDb) {
        return res.status(200).json({ ok: true, notified: false });
      }

      let adminUid = "";
      const adminSnap = await adminDb
        .collection("users")
        .where("email", "==", VERIFICATION_ADMIN_EMAIL)
        .limit(1)
        .get()
        .catch(() => null);

      if (adminSnap && !adminSnap.empty) {
        adminUid = adminSnap.docs[0].id;
      } else {
        // Fallback via Firebase Auth Admin when public user documents omit email PII
        const adminApp = getFirebaseAdmin();
        if (adminApp) {
          try {
            const adminRecord = await getAuth(adminApp).getUserByEmail(VERIFICATION_ADMIN_EMAIL);
            adminUid = adminRecord.uid;
          } catch (_) {}
        }
      }

      if (!adminUid) {
        return res.status(200).json({ ok: true, notified: false });
      }

      await adminDb.collection("users").doc(adminUid).collection("notifications").add({
        type: "booking",
        senderId: authUser.uid,
        senderName: applicantName,
        senderPhoto: "",
        referenceId: authUser.uid,
        message: `New encrypted verification request from ${applicantName} (${category}). Review in Settings > Verification Requests.`,
        read: false,
        createdAt: FieldValue.serverTimestamp(),
      });

      return res.status(200).json({ ok: true, notified: true });
    } catch (err: any) {
      console.warn("[/api/verification/notify-admin]:", err?.message || err);
      return res.status(200).json({ ok: true, notified: false });
    }
  });

  // Securely resolve username -> account email for username + password login under owner-only profile rules
  app.post(
    "/api/auth/resolve-username",
    express.json({ type: ["application/json", "text/plain"] }),
    async (req, res) => {
      try {
        const rate = checkRateLimit(`resolve-username:${getClientIp(req)}`, 15, 60_000);
        if (!rate.allowed) {
          res.setHeader("Retry-After", String(rate.retryAfterSeconds));
          return res.status(429).json({ error: "Too many login lookup attempts. Please wait a moment and try again." });
        }
        if (!(await enforceAppCheckGate(req, res))) return;

        const rawUsername = String(req.body?.username || "").trim().replace(/^@+/, "");
        const cleanUsername = rawUsername.replace(/\s+/g, "").toLowerCase();
        if (!cleanUsername || cleanUsername.length > 64) {
          return res.status(400).json({ error: "Please enter a valid username." });
        }

        const candidateDbs = [
          getAdminFirestoreForDb(DEFAULT_DATABASE_ID),
        ].filter(Boolean) as Array<ReturnType<typeof getFirestore>>;

        if (candidateDbs.length === 0) {
          return res.status(503).json({
            error: "Username lookup service is unavailable on this server.",
            code: "ADMIN_UNAVAILABLE",
          });
        }

        const adminApp = getFirebaseAdmin();
        const searchTerms = Array.from(
          new Set([cleanUsername, rawUsername, `@${cleanUsername}`, `@${rawUsername}`].filter(Boolean))
        );

        let matchedUid = "";
        let matchedEmail = "";

        for (const adminDb of candidateDbs) {
          for (const field of ["username", "handle"] as const) {
            for (const term of searchTerms) {
              const snap = await adminDb
                .collection("users")
                .where(field, "==", term)
                .limit(1)
                .get()
                .catch(() => null);
              if (snap && !snap.empty) {
                const userDoc = snap.docs[0];
                const data = userDoc.data() || {};
                matchedUid = String(data.uid || userDoc.id || "").trim();
                matchedEmail = typeof data.email === "string" ? data.email.trim() : "";

                if (!matchedEmail && matchedUid) {
                  const privSnap = await adminDb
                    .collection("users")
                    .doc(matchedUid)
                    .collection("private")
                    .doc("account")
                    .get()
                    .catch(() => null);
                  const privEmail = privSnap?.exists ? privSnap.data()?.email : "";
                  if (typeof privEmail === "string" && privEmail.trim()) {
                    matchedEmail = privEmail.trim();
                  }
                }
                break;
              }
            }
            if (matchedUid) break;
          }
          if (matchedUid) break;
        }

        if (!matchedEmail && matchedUid && adminApp) {
          try {
            const authRecord = await getAuth(adminApp).getUser(matchedUid);
            if (authRecord?.email) {
              matchedEmail = authRecord.email.trim();
            }
          } catch (authLookupErr) {
            console.warn("[/api/auth/resolve-username] Auth record lookup fallback:", authLookupErr);
          }
        }

        if (!matchedUid) {
          return res.status(404).json({
            error: `No account found matching username "@${cleanUsername}".`,
            code: "USERNAME_NOT_FOUND",
          });
        }

        if (!matchedEmail) {
          return res.status(404).json({
            error: `Account found for "@${cleanUsername}", but no email address is linked.`,
            code: "EMAIL_NOT_LINKED",
          });
        }

        return res.status(200).json({ email: matchedEmail });
      } catch (err: any) {
        console.error("[/api/auth/resolve-username Error]:", err);
        return res.status(500).json({ error: sanitizeServerError(err, "Failed to resolve username.") });
      }
    }
  );

  // Account Lifecycle (Deactivate, Reactivate, Permanently Delete)
  app.all("/api/account/:action", (req, res) => {
    return handleAccountActionRequest(req, res);
  });

  // Server-Authoritative Session Completion & Peer Review Rewards
  app.all("/api/rewards/session-complete", (req, res) => {
    return handleSessionCompleteReward(req, res, getAdminFirestore());
  });
  app.all("/api/rewards/submit-review", (req, res) => {
    return handleSubmitReviewReward(req, res, getAdminFirestore());
  });

  // Campus Ambassador Referral Attribution, Daily/Session Activity Sync & Play Store Redirect
  app.all("/api/campus/verify-referral", (req, res) => {
    return handleVerifyCampusReferral(req, res);
  });
  app.all("/api/campus/track-activity", (req, res) => {
    return handleTrackCampusActivity(req, res);
  });
  app.get("/ref/:code", (req, res) => {
    return handleCampusReferralRedirect(req, res);
  });

  // Skill Face-Off (1v1 project competitions + community voting + optional expert judges)
  app.all(["/api/face-off/:route", "/api/face-off/*"], (req, res) => {
    return handleFaceOffRequest(req, res);
  });

  // Scheduled / Admin 180-Day Retention Cleanup Endpoint
  app.all("/api/admin/retention-cleanup", (req, res) => {
    const dbs = getCandidateDatabaseIds(req)
      .map((dbId) => getAdminFirestoreForDb(dbId))
      .filter((d): d is NonNullable<typeof d> => Boolean(d));
    return handleRetentionCleanup(req, res, { dbs });
  });

  const retentionInterval = setInterval(() => {
    const dbs = getCandidateDatabaseIds()
      .map((dbId) => getAdminFirestoreForDb(dbId))
      .filter((d): d is NonNullable<typeof d> => Boolean(d));
    if (dbs.length > 0) {
      runScheduledRetentionCleanup({ dbs }).catch((err) => {
        console.warn("[RetentionCleanup] Scheduled pass failed:", err);
      });
    }
  }, 24 * 60 * 60 * 1000);
  retentionInterval.unref?.();

  let battleRealtimeBridge: BattleRealtimeBridge | null = null;

  if (ENABLE_SKILL_BATTLE) {
    await mediasoupSfuService.initWorker();

    registerBattleApiRoutes(app, {
      verifyAuthToken,
      getAdminDb: getAdminFirestore,
      getAdminApp: getFirebaseAdmin,
      isAdminEmail: (email?: string) => email?.toLowerCase() === VERIFICATION_ADMIN_EMAIL,
      getRealtimeBridge: () => battleRealtimeBridge,
    });
  } else {
    app.all("/api/battles*", (_req, res) => {
      return res.status(503).json({
        error: "Skill Battle is temporarily disabled.",
        code: "SKILL_BATTLE_DISABLED",
      });
    });
  }

  const distPath = path.join(process.cwd(), "dist");
  const indexHtmlPath = path.join(distPath, "index.html");
  const useStaticDist =
    isProduction ||
    process.env.FORCE_STATIC_DIST === "true" ||
    (isCompiledServer && fs.existsSync(indexHtmlPath));

  if (!useStaticDist) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: "spa",
    });

    app.use(vite.middlewares);
  } else {
    app.use(
      express.static(distPath, {
        index: false,
        setHeaders: (res, filePath) => {
          const normalized = filePath.replace(/\\/g, "/");
          if (normalized.endsWith("/index.html") || normalized.endsWith("/sw.js")) {
            res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
          } else if (normalized.includes("/assets/")) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          }
        },
      })
    );

    app.get("*", (req, res) => {
      const reqPath = (req.path || "").toLowerCase();
      // Never return index.html for missing JS/CSS/asset/API/source module requests
      if (
        reqPath.startsWith("/api/") ||
        reqPath.startsWith("/assets/") ||
        reqPath.startsWith("/src/") ||
        reqPath.startsWith("/@") ||
        reqPath.startsWith("/node_modules/") ||
        /\.(?:js|mjs|cjs|css|map|ts|tsx|jsx|json|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|mp4|webm|wav|mp3)$/i.test(
          reqPath
        )
      ) {
        return res.status(404).end();
      }
      if (!fs.existsSync(indexHtmlPath)) {
        res.setHeader("Retry-After", "2");
        return res.status(503).json({
          error: "Application bundle is temporarily unavailable. Please retry shortly.",
          service: "swapskill-backend",
        });
      }
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      return res.sendFile(indexHtmlPath, (err) => {
        if (err && !res.headersSent) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code === "ENOENT") {
            res.setHeader("Retry-After", "2");
            res.status(503).json({
              error: "Application bundle is updating. Please retry shortly.",
              service: "swapskill-backend",
            });
          } else {
            res.status(500).end();
          }
        }
      });
    });
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`Server running on http://${HOST}:${PORT}`);
  });

  if (ENABLE_SKILL_BATTLE) {
    battleRealtimeBridge = attachBattleRealtimeServer(server, {
      verifyTokenString: verifyFirebaseIdTokenString,
      getAdminDb: getAdminFirestore,
      getAdminApp: getFirebaseAdmin,
      isAdminEmail: (email?: string) => email?.toLowerCase() === VERIFICATION_ADMIN_EMAIL,
    });
  }

  let shuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] Received ${signal}; closing realtime bridge, mediasoup SFU, and HTTP server...`);

    const forceExitTimer = setTimeout(() => {
      console.error("[Server] Forced exit after shutdown timeout.");
      process.exit(1);
    }, 8000);
    forceExitTimer.unref?.();

    try {
      if (battleRealtimeBridge) {
        await battleRealtimeBridge.close();
      }
      await mediasoupSfuService.shutdown();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      clearTimeout(forceExitTimer);
      process.exit(0);
    } catch (err) {
      console.error("[Server] Shutdown error:", err);
      clearTimeout(forceExitTimer);
      process.exit(1);
    }
  };

  process.once("SIGTERM", () => void gracefulShutdown("SIGTERM"));
  process.once("SIGINT", () => void gracefulShutdown("SIGINT"));

  server.on("error", (err: any) => {
    if (err.code === "EADDRINUSE") {
      console.error(`Port ${PORT} is already in use.`);
    } else {
      console.error("Server error:", err);
    }
  });
}

process.on("unhandledRejection", (reason) => {
  console.warn("[Server] Unhandled rejection (captured):", reason);
});

process.on("uncaughtException", (err) => {
  console.error("[Server] Uncaught exception (captured):", err);
});

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});