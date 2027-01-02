import { applyStrictCors, evaluateAppCheckHeader } from "../../server/securityUtils.js";
import { handleSessionCompleteReward, handleSubmitReviewReward } from "../../server/rewardsService.js";
import {
  handleCampusReferralRedirect,
  handleTrackCampusActivity,
  handleVerifyCampusReferral,
} from "../../server/campusHandlers.js";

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
  try {
    const action = resolveAction(req);
    if (action === "session-complete" || action === "submit-review") {
      if (req.method !== "OPTIONS") {
        const appCheck = await evaluateAppCheckHeader(req);
        if (!appCheck.allowed) {
          applyStrictCors(req, res, "POST,OPTIONS");
          return res.status(appCheck.statusCode || 401).json({ error: appCheck.error || "App Check verification failed." });
        }
      }
      if (action === "session-complete") return await handleSessionCompleteReward(req, res);
      return await handleSubmitReviewReward(req, res);
    }
    if (action === "campus-verify-referral") {
      return await handleVerifyCampusReferral(req, res);
    }
    if (action === "campus-track-activity") {
      return await handleTrackCampusActivity(req, res);
    }
    if (action === "campus-ref") {
      return await handleCampusReferralRedirect(req, res);
    }

    const { preflightHandled } = applyStrictCors(req, res, "POST,OPTIONS");
    if (preflightHandled) return;
    return res.status(404).json({ error: "Rewards endpoint not found.", code: "NOT_FOUND" });
  } catch (err: any) {
    console.error("[/api/rewards] Unhandled handler error:", err);
    if (!res.headersSent) {
      return res.status(500).json({
        error: "Rewards endpoint encountered an unexpected error.",
        code: "INTERNAL_ERROR",
      });
    }
  }
}
