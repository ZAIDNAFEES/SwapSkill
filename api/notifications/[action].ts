import { applyStrictCors, evaluateAppCheckHeader } from "../../server/securityUtils.js";
import { handleRemoveToken, handleSendPush, handleSyncToken } from "../../server/notificationsHandlers.js";

function resolveAction(req: any): string {
  const qAction = req?.query?.action;
  if (Array.isArray(qAction) && qAction.length > 0) {
    return String(qAction[qAction.length - 1] || "").trim().toLowerCase();
  }
  if (typeof qAction === "string" && qAction.trim()) {
    return qAction.trim().toLowerCase();
  }
  const urlPath = String(req?.path || req?.url || "").split("?")[0];
  const segments = urlPath.split("/").filter(Boolean);
  return (segments[segments.length - 1] || "").trim().toLowerCase();
}

export default async function handler(req: any, res: any) {
  const action = resolveAction(req);
  if (action === "send-push" || action === "sync-token" || action === "remove-token") {
    if (req.method !== "OPTIONS") {
      const appCheck = await evaluateAppCheckHeader(req);
      if (!appCheck.allowed) {
        applyStrictCors(req, res, "POST,OPTIONS");
        return res.status(appCheck.statusCode || 401).json({ error: appCheck.error || "App Check verification failed." });
      }
    }
    if (action === "send-push") return handleSendPush(req, res);
    if (action === "sync-token") return handleSyncToken(req, res);
    return handleRemoveToken(req, res);
  }

  const { preflightHandled, originAllowed } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;
  if (!originAllowed) return res.status(403).json({ error: "CORS origin not allowed." });
  return res.status(404).json({ error: "Notification endpoint not found." });
}
