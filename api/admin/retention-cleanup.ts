import crypto from "crypto";
import { cert, getApps, initializeApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { runScheduledRetentionCleanup } from "../../server/retentionService.js";
import {
  DEFAULT_PROJECT_ID,
  VERIFICATION_ADMIN_EMAIL,
  applyStrictCors,
  checkRateLimit,
  evaluateAppCheckHeader,
  extractBearerOrBodyToken,
  getCandidateDatabaseIds,
  getClientIp,
  getServiceAccountCredentials,
  sanitizeServerError,
  verifyFirebaseIdTokenStrict,
} from "../../server/securityUtils.js";

function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getRetentionAdminApp(): App | null {
  const existing = getApps();
  if (existing.length > 0 && existing[0]) return existing[0];
  const sa = getServiceAccountCredentials();
  if (!sa) return null;
  try {
    return initializeApp({
      credential: cert({
        projectId: sa.project_id || DEFAULT_PROJECT_ID,
        clientEmail: sa.client_email,
        privateKey: sa.private_key,
      }),
      projectId: sa.project_id || DEFAULT_PROJECT_ID,
    });
  } catch {
    return null;
  }
}

function resolveAdminDbs(req: any, explicitDbs?: Firestore[]): Firestore[] {
  if (Array.isArray(explicitDbs) && explicitDbs.length > 0) {
    return explicitDbs;
  }
  const app = getRetentionAdminApp();
  if (!app) return [];
  const dbs: Firestore[] = [];
  for (const dbId of getCandidateDatabaseIds(req)) {
    if (!dbId) continue;
    try {
      dbs.push(dbId === "(default)" ? getFirestore(app) : getFirestore(app, dbId));
    } catch {
      // skip unavailable db id
    }
  }
  return dbs;
}

export async function handleRetentionCleanup(
  req: any,
  res: any,
  opts?: { dbs?: Firestore[]; nowMs?: number; adminApp?: any }
) {
  const { preflightHandled, originAllowed } = applyStrictCors(req, res, "GET,POST,OPTIONS");
  if (preflightHandled) return;
  if (!originAllowed) return res.status(403).json({ error: "CORS origin not allowed." });

  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use GET or POST." });
  }

  const rate = checkRateLimit(`retention-cleanup:${getClientIp(req)}`, 10, 60_000);
  if (!rate.allowed) {
    res.setHeader("Retry-After", String(rate.retryAfterSeconds));
    return res.status(429).json({ error: "Rate limit exceeded." });
  }

  const token = extractBearerOrBodyToken(req);
  const cronSecret = String(process.env.CRON_SECRET || "").trim();
  const isValidCron = Boolean(cronSecret && token && timingSafeEquals(token, cronSecret));

  if (!isValidCron) {
    const authUser = token ? await verifyFirebaseIdTokenStrict(token) : null;
    if (!authUser || !authUser.uid) {
      return res.status(401).json({ error: "Unauthorized: Valid admin or cron authorization required." });
    }
    if (
      authUser.email?.toLowerCase() !== VERIFICATION_ADMIN_EMAIL ||
      authUser.emailVerified !== true
    ) {
      return res.status(403).json({ error: "Forbidden: Verified admin authorization required." });
    }
    // Apply App Check on human/admin invocations while preserving CRON_SECRET scheduled execution.
    const appCheck = await evaluateAppCheckHeader(req, opts?.adminApp ?? (getRetentionAdminApp() || undefined));
    if (!appCheck.allowed) {
      return res.status(appCheck.statusCode || 401).json({ error: appCheck.error || "App Check verification failed." });
    }
  }

  const dbs = resolveAdminDbs(req, opts?.dbs);
  if (dbs.length === 0) {
    return res.status(503).json({ error: "Service unavailable: Firestore Admin credentials missing." });
  }

  try {
    const result = await runScheduledRetentionCleanup({ dbs, nowMs: opts?.nowMs });
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    console.error("[RetentionCleanup] Failed:", err);
    return res.status(500).json({ error: sanitizeServerError(err, "Retention cleanup failed.") });
  }
}

export default async function handler(req: any, res: any) {
  return handleRetentionCleanup(req, res);
}
