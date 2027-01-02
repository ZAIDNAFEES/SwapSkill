import { App, cert, getApp, getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, Firestore, getFirestore } from "firebase-admin/firestore";
import {
  AuthenticatedUser,
  DEFAULT_PROJECT_ID,
  applyStrictCors,
  checkRateLimit,
  extractBearerOrBodyToken,
  getClientIp,
  getServiceAccountCredentials,
  isValidFirestoreDocId,
  verifyFirebaseIdTokenStrict,
} from "./securityUtils.js";

export const CAMPUS_DATABASE_ID = (
  process.env.CAMPUS_FIRESTORE_DATABASE_ID ||
  "ai-studio-swapskillcampus-812e51c1-3cfd-4974-a434-da3949286e6e"
).trim();

export const PLAY_STORE_APP_ID = "com.swapskill.app";
export const VALID_ATTRIBUTION_SOURCES = new Set([
  "app_link",
  "play_install_referrer",
  "manual_code",
] as const);

export type AttributionSource = "app_link" | "play_install_referrer" | "manual_code";
export type CampusActivityEventType = "daily_active" | "skill_session_completed";

export interface CampusHandlerDeps {
  campusDb?: Firestore | null;
  verifyToken?: (token: string) => Promise<AuthenticatedUser | null>;
}

const CAMPUS_APP_NAME = "swapskill-campus-admin";
let cachedCampusApp: App | null = null;
const campusDbCache = new Map<string, Firestore>();

export function getCampusAdminApp(): App | null {
  if (cachedCampusApp) return cachedCampusApp;

  const existingNamed = getApps().find((a) => a.name === CAMPUS_APP_NAME);
  if (existingNamed) {
    cachedCampusApp = existingNamed;
    return cachedCampusApp;
  }

  const sa = getServiceAccountCredentials();
  if (sa) {
    try {
      cachedCampusApp = initializeApp(
        {
          credential: cert({
            projectId: sa.project_id || DEFAULT_PROJECT_ID,
            clientEmail: sa.client_email,
            privateKey: sa.private_key,
          }),
          projectId: sa.project_id || DEFAULT_PROJECT_ID,
        },
        CAMPUS_APP_NAME
      );
      return cachedCampusApp;
    } catch (err: any) {
      if (err?.code === "app/duplicate-app") {
        try {
          cachedCampusApp = getApp(CAMPUS_APP_NAME);
          return cachedCampusApp;
        } catch {
          // fall through
        }
      }
      console.warn("[Campus] Admin init with service account failed:", err);
      return null;
    }
  }

  // On Vercel or environments without GCP metadata/ADC credentials, fail fast with null
  // so endpoints return structured HTTP 503 JSON instead of failing mid-query.
  const hasAdcRuntime = Boolean(
    process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.K_SERVICE
  );
  if (process.env.VERCEL || !hasAdcRuntime) {
    console.warn(
      "[Campus] Firebase Admin credentials are missing (set FIREBASE_SERVICE_ACCOUNT or FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY)."
    );
    return null;
  }

  const existingDefault = getApps().find((a) => a.name === "[DEFAULT]");
  if (existingDefault) {
    cachedCampusApp = existingDefault;
    return cachedCampusApp;
  }

  try {
    cachedCampusApp = initializeApp({ projectId: DEFAULT_PROJECT_ID }, CAMPUS_APP_NAME);
    return cachedCampusApp;
  } catch (err: any) {
    if (err?.code === "app/duplicate-app") {
      try {
        cachedCampusApp = getApp(CAMPUS_APP_NAME);
        return cachedCampusApp;
      } catch {
        // ignore
      }
    }
    console.warn("[Campus] Fallback Admin init failed:", err);
    return null;
  }
}

export function getCampusFirestore(injectedDb?: Firestore | null): Firestore | null {
  if (injectedDb) return injectedDb;
  const app = getCampusAdminApp();
  if (!app) return null;

  const dbId = CAMPUS_DATABASE_ID;
  const cached = campusDbCache.get(dbId);
  if (cached) return cached;

  try {
    const db = getFirestore(app, dbId);
    campusDbCache.set(dbId, db);
    return db;
  } catch (err) {
    console.warn(`[Campus] Failed to open Campus Firestore (${dbId}):`, err);
    return null;
  }
}

class CampusHttpError extends Error {
  statusCode: number;
  code: string;
  constructor(statusCode: number, message: string, code = "BAD_REQUEST") {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function parseJsonBody(rawBody: any): Record<string, any> {
  if (!rawBody) return {};
  if (typeof rawBody === "string") {
    try {
      const parsed = JSON.parse(rawBody);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof rawBody === "object" ? rawBody : {};
}

export function normalizeReferralCode(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (cleaned.length < 3 || cleaned.length > 32) return "";
  return cleaned;
}

export function normalizeAttributionSource(raw: unknown): AttributionSource {
  if (typeof raw === "string") {
    const cleaned = raw.trim().toLowerCase();
    if (
      cleaned === "app_link" ||
      cleaned === "play_install_referrer" ||
      cleaned === "manual_code"
    ) {
      return cleaned;
    }
  }
  return "manual_code";
}

export function buildAnonymizedDisplayHandle(user: AuthenticatedUser): string {
  const uidSuffix = (user.uid || "member").replace(/[^a-zA-Z0-9]/g, "").slice(0, 6) || "member";
  const emailLocal = (user.email || "").split("@")[0] || "";
  const cleanPrefix = emailLocal
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 12)
    .toLowerCase();
  const base = cleanPrefix ? `${cleanPrefix}_${uidSuffix}` : `user_${uidSuffix}`;
  return base.slice(0, 64);
}

async function verifyCampusUser(
  req: any,
  customVerifier?: (token: string) => Promise<AuthenticatedUser | null>
): Promise<AuthenticatedUser | null> {
  const token = extractBearerOrBodyToken(req);
  if (!token) return null;
  if (customVerifier) {
    return customVerifier(token);
  }
  return verifyFirebaseIdTokenStrict(token);
}

function mapCampusError(err: any): { status: number; code: string; message: string } {
  const msg = String(err?.message || err || "Unknown server error");
  if (err instanceof CampusHttpError || typeof err?.statusCode === "number") {
    return {
      status: err.statusCode,
      code: err.code || "BAD_REQUEST",
      message: msg,
    };
  }
  if (
    msg.includes("Could not load the default credentials") ||
    msg.includes("PERMISSION_DENIED") ||
    msg.includes("Unauthenticated") ||
    msg.includes("Missing or insufficient permissions") ||
    err?.code === 7 ||
    err?.code === 16
  ) {
    return {
      status: 503,
      code: "CAMPUS_DB_UNAVAILABLE",
      message: "Campus attribution service is temporarily unavailable.",
    };
  }
  return {
    status: 500,
    code: "INTERNAL_ERROR",
    message: "Failed to process campus referral request.",
  };
}

async function findAmbassadorByCode(
  campusDb: Firestore,
  referralCode: string
): Promise<{
  id: string;
  data: Record<string, any>;
} | null> {
  // Single-field equality query avoids needing a composite index in Campus Firestore.
  const snap = await campusDb
    .collection("campus_ambassadors")
    .where("referralCode", "==", referralCode)
    .limit(5)
    .get();

  if (snap.empty) return null;
  const activeDoc = snap.docs.find((d) => String(d.data()?.status || "").toLowerCase() === "active");
  const chosen = activeDoc || snap.docs[0];
  return {
    id: chosen.id,
    data: chosen.data() || {},
  };
}

export async function handleVerifyCampusReferral(
  req: any,
  res: any,
  deps: CampusHandlerDeps = {}
) {
  const { preflightHandled, originAllowed } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;
  if (!originAllowed) {
    return res.status(403).json({ error: "CORS origin not allowed", code: "CORS_DENIED" });
  }
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" });
  }

  try {
    const clientIp = getClientIp(req);
    const ipLimit = checkRateLimit(`campus_verify_ip:${clientIp}`, 25, 60_000);
    if (!ipLimit.allowed) {
      res.setHeader("Retry-After", String(ipLimit.retryAfterSeconds));
      return res.status(429).json({
        error: "Too many referral verification requests. Please try again shortly.",
        code: "RATE_LIMITED",
      });
    }

    const authUser = await verifyCampusUser(req, deps.verifyToken);
    if (!authUser?.uid) {
      return res.status(401).json({ error: "Unauthorized", code: "UNAUTHORIZED" });
    }

    const body = parseJsonBody(req.body);
    const rawCode = typeof body.referralCode === "string" ? body.referralCode.trim() : "";
    const cleanCode = normalizeReferralCode(rawCode);
    if (!cleanCode) {
      return res.status(400).json({
        error: "Please enter a valid alphanumeric referral code.",
        code: "INVALID_REFERRAL_CODE",
      });
    }
    const attributionSource = normalizeAttributionSource(body.attributionSource);

    const campusDb = getCampusFirestore(deps.campusDb);
    if (!campusDb) {
      return res.status(503).json({
        error: "Campus attribution service is temporarily unavailable.",
        code: "CAMPUS_DB_UNAVAILABLE",
      });
    }
    const ambassador = await findAmbassadorByCode(campusDb, cleanCode);
    if (!ambassador) {
      return res.status(404).json({
        error: "Referral code not found. Please check the code and try again.",
        code: "INVALID_REFERRAL_CODE",
      });
    }

    const ambassadorStatus = String(ambassador.data?.status || "").trim().toLowerCase();
    if (ambassadorStatus !== "active") {
      return res.status(400).json({
        error: "This referral code is no longer active.",
        code: "INACTIVE_REFERRAL_CODE",
      });
    }

    const ambassadorUid = String(
      ambassador.data?.firebaseUid || ambassador.data?.uid || ""
    ).trim();
    const ambassadorEmail = String(ambassador.data?.email || "").trim().toLowerCase();
    const callerEmail = String(authUser.email || "").trim().toLowerCase();

    if (
      (ambassadorUid && ambassadorUid === authUser.uid) ||
      (ambassadorEmail && callerEmail && ambassadorEmail === callerEmail)
    ) {
      return res.status(400).json({
        error: "You cannot apply your own campus referral code.",
        code: "SELF_REFERRAL_BLOCKED",
      });
    }

    const collegeId = String(ambassador.data?.collegeId || "").trim();
    const referredDisplayHandle = buildAnonymizedDisplayHandle(authUser);

    const result = await campusDb.runTransaction(async (tx) => {
      const attributionRef = campusDb
        .collection("campus_referral_attributions")
        .doc(authUser.uid);
      const existingSnap = await tx.get(attributionRef);
      if (existingSnap.exists) {
        throw new CampusHttpError(
          409,
          "A referral attribution has already been recorded for this account.",
          "ALREADY_ATTRIBUTED"
        );
      }

      const nowIso = new Date().toISOString();
      const attributionDoc = {
        referredUserUid: authUser.uid,
        referredDisplayHandle,
        ambassadorId: ambassador.id,
        ambassadorUid,
        ambassadorEmail: String(ambassador.data?.email || "").trim(),
        collegeId,
        referralCode: cleanCode,
        attributionSource,
        verified: true,
        active7d: true,
        active30d: true,
        completedSessions: 0,
        registeredAt: nowIso,
        lastActiveAt: nowIso,
        createdAt: nowIso,
      };

      const eventRef = campusDb
        .collection("campus_referral_events")
        .doc(`${authUser.uid}_verified_registration`);

      tx.set(attributionRef, attributionDoc);
      tx.set(eventRef, {
        ambassadorId: ambassador.id,
        ambassadorUid,
        ambassadorEmail: String(ambassador.data?.email || "").trim(),
        collegeId,
        referralCode: cleanCode,
        eventType: "verified_registration",
        referredUserUid: authUser.uid,
        backendVerified: true,
        timestamp: nowIso,
      });

      return {
        ok: true,
        attributed: true,
        referralCode: cleanCode,
        attributionSource,
        ambassadorId: ambassador.id,
        collegeId,
        registeredAt: nowIso,
      };
    });

    return res.status(200).json(result);
  } catch (err: any) {
    const mapped = mapCampusError(err);
    if (mapped.status >= 500) {
      console.error("[Campus] verify-referral error:", err);
    }
    return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
  }
}

export async function handleTrackCampusActivity(
  req: any,
  res: any,
  deps: CampusHandlerDeps = {}
) {
  const { preflightHandled, originAllowed } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;
  if (!originAllowed) {
    return res.status(403).json({ error: "CORS origin not allowed", code: "CORS_DENIED" });
  }
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" });
  }

  try {
    const clientIp = getClientIp(req);
    const ipLimit = checkRateLimit(`campus_track_ip:${clientIp}`, 60, 60_000);
    if (!ipLimit.allowed) {
      res.setHeader("Retry-After", String(ipLimit.retryAfterSeconds));
      return res.status(429).json({
        error: "Too many activity sync requests.",
        code: "RATE_LIMITED",
      });
    }

    const authUser = await verifyCampusUser(req, deps.verifyToken);
    if (!authUser?.uid) {
      return res.status(401).json({ error: "Unauthorized", code: "UNAUTHORIZED" });
    }

    const body = parseJsonBody(req.body);
    const eventType = String(body.eventType || "").trim() as CampusActivityEventType;
    if (eventType !== "daily_active" && eventType !== "skill_session_completed") {
      return res.status(400).json({
        error: "Unsupported eventType.",
        code: "INVALID_EVENT_TYPE",
      });
    }

    const rawSessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    const safeSessionId = rawSessionId && isValidFirestoreDocId(rawSessionId) ? rawSessionId : "";

    const campusDb = getCampusFirestore(deps.campusDb);
    if (!campusDb) {
      return res.status(503).json({
        error: "Campus activity tracking service is temporarily unavailable.",
        code: "CAMPUS_DB_UNAVAILABLE",
      });
    }
    const now = new Date();
    const nowIso = now.toISOString();
    const dateKey = nowIso.slice(0, 10); // UTC YYYY-MM-DD

    const result = await campusDb.runTransaction(async (tx) => {
      const attributionRef = campusDb
        .collection("campus_referral_attributions")
        .doc(authUser.uid);
      const attrSnap = await tx.get(attributionRef);
      if (!attrSnap.exists) {
        return {
          ok: true,
          tracked: false,
          reason: "not_referred",
        };
      }

      const attr = attrSnap.data() || {};
      const baseEvent = {
        ambassadorId: String(attr.ambassadorId || ""),
        ambassadorUid: String(attr.ambassadorUid || ""),
        ambassadorEmail: String(attr.ambassadorEmail || ""),
        collegeId: String(attr.collegeId || ""),
        referralCode: String(attr.referralCode || ""),
        referredUserUid: authUser.uid,
        backendVerified: true,
        timestamp: nowIso,
      };

      if (eventType === "daily_active") {
        const dailyEventRef = campusDb
          .collection("campus_referral_events")
          .doc(`${authUser.uid}_${dateKey}_active`);
        const dailySnap = await tx.get(dailyEventRef);

        tx.update(attributionRef, {
          lastActiveAt: nowIso,
          active7d: true,
          active30d: true,
        });

        if (!dailySnap.exists) {
          tx.set(dailyEventRef, {
            ...baseEvent,
            eventType: "active_7d",
            dateKey,
          });
          return {
            ok: true,
            tracked: true,
            eventLogged: true,
            eventType: "active_7d",
            dateKey,
          };
        }

        return {
          ok: true,
          tracked: true,
          eventLogged: false,
          duplicateDaily: true,
          eventType: "active_7d",
          dateKey,
        };
      }

      // eventType === "skill_session_completed"
      if (safeSessionId) {
        const sessionEventRef = campusDb
          .collection("campus_referral_events")
          .doc(`${authUser.uid}_session_${safeSessionId}`);
        const sessionSnap = await tx.get(sessionEventRef);

        if (sessionSnap.exists) {
          tx.update(attributionRef, {
            lastActiveAt: nowIso,
            active7d: true,
            active30d: true,
          });
          return {
            ok: true,
            tracked: true,
            eventLogged: false,
            duplicateSession: true,
            eventType: "skill_session_completed",
          };
        }

        tx.update(attributionRef, {
          lastActiveAt: nowIso,
          active7d: true,
          active30d: true,
          completedSessions: FieldValue.increment(1),
        });
        tx.set(sessionEventRef, {
          ...baseEvent,
          eventType: "skill_session_completed",
          sessionId: safeSessionId,
        });
        return {
          ok: true,
          tracked: true,
          eventLogged: true,
          eventType: "skill_session_completed",
          sessionId: safeSessionId,
        };
      }

      const freshEventRef = campusDb.collection("campus_referral_events").doc();
      tx.update(attributionRef, {
        lastActiveAt: nowIso,
        active7d: true,
        active30d: true,
        completedSessions: FieldValue.increment(1),
      });
      tx.set(freshEventRef, {
        ...baseEvent,
        eventType: "skill_session_completed",
      });
      return {
        ok: true,
        tracked: true,
        eventLogged: true,
        eventType: "skill_session_completed",
      };
    });

    return res.status(200).json(result);
  } catch (err: any) {
    const mapped = mapCampusError(err);
    if (mapped.status >= 500) {
      console.error("[Campus] track-activity error:", err);
    }
    return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
  }
}

export function buildPlayStoreReferralUrl(referralCode?: string): string {
  const cleanCode = normalizeReferralCode(referralCode);
  if (!cleanCode) {
    return `https://play.google.com/store/apps/details?id=${PLAY_STORE_APP_ID}`;
  }
  const encodedReferrer = encodeURIComponent(`referral_code=${cleanCode}`);
  return `https://play.google.com/store/apps/details?id=${PLAY_STORE_APP_ID}&referrer=${encodedReferrer}`;
}

export async function handleCampusReferralRedirect(
  req: any,
  res: any,
  deps: CampusHandlerDeps = {}
) {
  const { preflightHandled } = applyStrictCors(req, res, "GET,HEAD,OPTIONS");
  if (preflightHandled) return;
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).json({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" });
  }

  let rawCode = "";
  if (typeof req?.params?.code === "string") {
    rawCode = req.params.code;
  } else if (typeof req?.query?.code === "string") {
    rawCode = req.query.code;
  } else {
    const urlPath = String(req?.path || req?.url || "").split("?")[0];
    const match = urlPath.match(/\/ref\/([^/]+)/i);
    if (match?.[1]) {
      rawCode = match[1];
    }
  }

  const cleanCode = normalizeReferralCode(rawCode);
  const clientIp = getClientIp(req);
  const rate = checkRateLimit(`campus_ref_click:${clientIp}`, 60, 60_000);

  if (cleanCode && rate.allowed) {
    try {
      const campusDb = getCampusFirestore(deps.campusDb);
      if (campusDb) {
        const ambassador = await findAmbassadorByCode(campusDb, cleanCode);
        if (ambassador && String(ambassador.data?.status || "").toLowerCase() === "active") {
          const nowIso = new Date().toISOString();
          await campusDb.collection("campus_referral_events").add({
            ambassadorId: ambassador.id,
            ambassadorUid: String(ambassador.data?.firebaseUid || ambassador.data?.uid || ""),
            ambassadorEmail: String(ambassador.data?.email || ""),
            collegeId: String(ambassador.data?.collegeId || ""),
            referralCode: cleanCode,
            eventType: "link_click",
            referredUserUid: null,
            backendVerified: true,
            timestamp: nowIso,
          });
        }
      }
    } catch (err) {
      // Never block redirect if logging fails or rate limited
      console.warn("[Campus] Non-fatal link_click log failure:", err);
    }
  }

  const redirectTarget = buildPlayStoreReferralUrl(cleanCode);
  res.setHeader("Cache-Control", "no-store");
  if (typeof res.redirect === "function") {
    return res.redirect(302, redirectTarget);
  }
  res.setHeader("Location", redirectTarget);
  return res.status(302).end();
}
