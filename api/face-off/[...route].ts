import { handleFaceOffRequest } from "../../server/faceOffHandler.js";
import { applyStrictCors, evaluateAppCheckHeader } from "../../server/securityUtils.js";

export default async function handler(req: any, res: any) {
  if (req.method !== "OPTIONS") {
    const appCheck = await evaluateAppCheckHeader(req);
    if (!appCheck.allowed) {
      applyStrictCors(req, res, "GET,POST,OPTIONS");
      return res.status(appCheck.statusCode || 401).json({ error: appCheck.error || "App Check verification failed." });
    }
  }
  return handleFaceOffRequest(req, res);
}
