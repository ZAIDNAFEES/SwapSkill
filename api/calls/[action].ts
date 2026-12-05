import { applyStrictCors } from "../../server/securityUtils.js";
import { handleCallAccept, handleCallReject } from "../../server/callsHandlers.js";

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
  if (action === "accept") {
    return handleCallAccept(req, res);
  }
  if (action === "reject") {
    return handleCallReject(req, res);
  }

  const { preflightHandled } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;
  return res.status(404).json({ error: "Call endpoint not found." });
}
