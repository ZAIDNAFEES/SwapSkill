import { handleSessionAction } from "../../server/sessionHandlers.js";

export default async function handler(req: any, res: any) {
  return handleSessionAction(req, res);
}
