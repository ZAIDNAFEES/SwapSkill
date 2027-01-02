import { decryptVerificationEnvelope } from "../../../server/verificationCrypto.js";
import {
  VERIFICATION_ADMIN_EMAIL,
  applyStrictCors,
  checkRateLimit,
  evaluateAppCheckHeader,
  extractBearerOrBodyToken,
  getClientIp,
  verifyFirebaseIdTokenStrict,
} from "../../../server/securityUtils.js";

async function verifyStrictAdminHeader(req: any): Promise<{ uid: string; email: string } | null> {
  const token = extractBearerOrBodyToken(req);
  if (!token) return null;

  const verified = await verifyFirebaseIdTokenStrict(token);
  if (
    verified &&
    verified.uid &&
    verified.email?.toLowerCase() === VERIFICATION_ADMIN_EMAIL &&
    verified.emailVerified === true
  ) {
    return { uid: verified.uid, email: verified.email };
  }
  return null;
}

export default async function handler(req: any, res: any) {
  const { preflightHandled } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const token = extractBearerOrBodyToken(req);
  const authUser = token ? await verifyFirebaseIdTokenStrict(token) : null;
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
    return res.status(429).json({ error: "Rate limit exceeded." });
  }
  const appCheck = await evaluateAppCheckHeader(req);
  if (!appCheck.allowed) {
    return res.status(appCheck.statusCode || 401).json({ error: appCheck.error || "App Check verification failed." });
  }

  if (!process.env.VERIFICATION_RSA_PRIVATE_KEY?.trim()) {
    return res.status(503).json({
      error: "Service unavailable: VERIFICATION_RSA_PRIVATE_KEY is not configured on the server.",
    });
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (_) {}
  }

  const items = Array.isArray(body?.items) ? body.items : [];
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
        error: err?.message || "Decryption failed",
      };
    }
  });

  return res.status(200).json({ ok: true, results });
}
