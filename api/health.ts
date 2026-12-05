import { applyStrictCors } from "../server/securityUtils.js";

export default async function handler(req: any, res: any) {
  const { preflightHandled } = applyStrictCors(req, res, "GET,OPTIONS");
  if (preflightHandled) return;

  return res.status(200).json({
    status: "ok",
    timestamp: new Date().toISOString(),
    service: "SwapSkill Realtime Backend",
  });
}
