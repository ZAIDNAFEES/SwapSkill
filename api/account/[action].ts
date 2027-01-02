import { handleAccountActionRequest } from "../../server/accountHandlers.js";
import { applyStrictCors, evaluateAppCheckHeader } from "../../server/securityUtils.js";

export default async function handler(req: any, res: any) {
  try {
    if (req.method !== "OPTIONS") {
      const appCheck = await evaluateAppCheckHeader(req);
      if (!appCheck.allowed) {
        applyStrictCors(req, res, "POST,OPTIONS");
        return res.status(appCheck.statusCode || 401).json({ error: appCheck.error || "App Check verification failed." });
      }
    }
    return await handleAccountActionRequest(req, res);
  } catch (err: any) {
    console.error("[/api/account] Unhandled handler error:", err);
    if (!res.headersSent) {
      return res.status(500).json({
        error: "Account service encountered an unexpected error. Please try again.",
        code: "INTERNAL_ERROR",
      });
    }
  }
}
