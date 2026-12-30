import { applyStrictCors } from "../../server/securityUtils.js";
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
  const action = resolveAction(req);
  if (action === "session-complete") {
    return handleSessionCompleteReward(req, res);
  }
  if (action === "submit-review") {
    return handleSubmitReviewReward(req, res);
  }
  if (action === "campus-verify-referral") {
    return handleVerifyCampusReferral(req, res);
  }
  if (action === "campus-track-activity") {
    return handleTrackCampusActivity(req, res);
  }
  if (action === "campus-ref") {
    return handleCampusReferralRedirect(req, res);
  }

  const { preflightHandled } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;
  return res.status(404).json({ error: "Rewards endpoint not found." });
}
