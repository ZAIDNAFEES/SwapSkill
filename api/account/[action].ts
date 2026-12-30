import { handleAccountActionRequest } from "../../server/accountHandlers.js";

export default async function handler(req: any, res: any) {
  return handleAccountActionRequest(req, res);
}
