import { handleFaceOffRequest } from "../../server/faceOffHandler.js";

export default async function handler(req: any, res: any) {
  return handleFaceOffRequest(req, res);
}
