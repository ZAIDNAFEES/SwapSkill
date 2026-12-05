import {
  applyStrictCors,
  checkRateLimit,
  extractBearerOrBodyToken,
  getCandidateDatabaseIds,
  getClientIp,
  getGoogleOAuthAccessToken,
  isValidFirestoreDocId,
  verifyFirebaseIdTokenStrict,
} from "../../server/securityUtils.js";

export default async function handler(req: any, res: any) {
  const { preflightHandled } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  try {
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch (_) {}
    }

    const sessionId = body?.sessionId;
    const userId = body?.userId;
    if (!isValidFirestoreDocId(sessionId) || !isValidFirestoreDocId(userId)) {
      return res.status(400).json({ error: "Valid sessionId and userId are required." });
    }

    const token = extractBearerOrBodyToken(req);
    if (!token) {
      return res.status(401).json({ error: "Unauthorized: Valid Firebase authentication token required." });
    }

    const authUser = await verifyFirebaseIdTokenStrict(token);
    if (!authUser || !authUser.uid) {
      return res.status(401).json({ error: "Unauthorized: Invalid or expired Firebase authentication token." });
    }

    if (authUser.uid !== userId) {
      return res.status(403).json({ error: "Forbidden: Caller does not match userId." });
    }

    const rate = checkRateLimit(`session-leave:${authUser.uid}:${getClientIp(req)}`, 40, 60_000);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({ error: "Too many requests." });
    }

    const oauth = await getGoogleOAuthAccessToken();
    if (!oauth) {
      return res.status(503).json({ error: "Service unavailable: Backend service account credentials missing." });
    }

    const cleanSessionId = encodeURIComponent(sessionId.trim());
    const candidateDbIds = getCandidateDatabaseIds(req);
    let activeDbId = "";
    let docData: any = null;

    for (const dbId of candidateDbIds) {
      const url = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
        dbId
      )}/documents/sessions/${cleanSessionId}`;
      const getRes = await fetch(url, {
        headers: { Authorization: `Bearer ${oauth.token}` },
      }).catch(() => null);
      if (getRes && getRes.ok) {
        activeDbId = dbId;
        docData = await getRes.json();
        break;
      }
    }

    if (!docData || !activeDbId) {
      return res.status(404).json({ error: "Session document not found." });
    }

    const fields = docData.fields || {};
    const teacherId = fields.teacherId?.stringValue || "";
    const learnerId = fields.learnerId?.stringValue || "";
    const createdBy = fields.createdBy?.stringValue || "";
    const participantIds = (fields.participantIds?.arrayValue?.values || [])
      .map((v: any) => v.stringValue)
      .filter(Boolean);
    const existingParticipants = (fields.liveParticipants?.arrayValue?.values || [])
      .map((v: any) => v.stringValue)
      .filter(Boolean);

    const isParticipant =
      teacherId === authUser.uid ||
      learnerId === authUser.uid ||
      createdBy === authUser.uid ||
      participantIds.includes(authUser.uid) ||
      existingParticipants.includes(authUser.uid);

    if (!isParticipant) {
      return res.status(403).json({
        error: "Forbidden: authenticated user is not a participant in this session.",
      });
    }

    const status = (fields.status?.stringValue || "").toLowerCase();
    const sessionEnded = fields.sessionEnded?.booleanValue || fields.isEnded?.booleanValue || false;

    if (status === "completed" || sessionEnded) {
      return res.status(200).json({ ok: true, sessionEnded: true, remainingCount: 0 });
    }

    const remaining = existingParticipants.filter((id: string) => id !== userId);
    const nowIso = new Date().toISOString();
    const firestoreDocUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
      activeDbId
    )}/documents/sessions/${cleanSessionId}`;

    if (remaining.length > 0) {
      const updateMask = "updateMask.fieldPaths=liveParticipants&updateMask.fieldPaths=lastLeaveTime";
      const patchRes = await fetch(`${firestoreDocUrl}?${updateMask}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${oauth.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fields: {
            liveParticipants: {
              arrayValue: {
                values: remaining.map((id: string) => ({ stringValue: id })),
              },
            },
            lastLeaveTime: { timestampValue: nowIso },
          },
        }),
      });
      if (!patchRes.ok) {
        return res.status(502).json({ error: "Failed to persist session leave state." });
      }
      return res.status(200).json({ ok: true, sessionEnded: false, remainingCount: remaining.length });
    }

    const updateMask =
      "updateMask.fieldPaths=liveParticipants&updateMask.fieldPaths=isLive&updateMask.fieldPaths=lastLeaveTime";
    const patchRes = await fetch(`${firestoreDocUrl}?${updateMask}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${oauth.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fields: {
          liveParticipants: { arrayValue: { values: [] } },
          isLive: { booleanValue: false },
          lastLeaveTime: { timestampValue: nowIso },
        },
      }),
    });
    if (!patchRes.ok) {
      return res.status(502).json({ error: "Failed to persist session leave state." });
    }
    return res.status(200).json({ ok: true, sessionEnded: false, remainingCount: 0 });
  } catch (err: any) {
    console.error("[Vercel /api/session/leave Error]:", err);
    return res.status(500).json({ error: err?.message || "Failed to process session leave." });
  }
}
