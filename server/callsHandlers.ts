import {
  applyStrictCors,
  checkRateLimit,
  extractBearerOrBodyToken,
  getCandidateDatabaseIds,
  getClientIp,
  getGoogleOAuthAccessToken,
  isValidFirestoreDocId,
  sanitizeServerError,
  verifyFirebaseIdTokenStrict,
} from "./securityUtils.js";

const TERMINAL_STATUSES = new Set(["ended", "cancelled", "rejected", "missed", "busy"]);
const CONNECTED_STATUSES = new Set(["connected", "in_call"]);
const ACTIVE_PROGRESS_STATUSES = new Set(["accepting", "connecting", "connected", "in_call"]);

export async function checkPairBlockedOrDeletedRest(params: {
  projectId: string;
  dbIds: string[];
  oauthToken: string;
  uidA: string;
  uidB: string;
}): Promise<{ restricted: boolean; reason?: "blocked" | "deleted" }> {
  const { projectId, dbIds, oauthToken, uidA, uidB } = params;
  if (!uidA || !uidB || !oauthToken) {
    return { restricted: false };
  }

  for (const dbId of dbIds) {
    const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(
      dbId
    )}/documents`;
    const [delA, delB, blockAB, blockBA] = await Promise.all([
      fetch(`${base}/deletedUsers/${encodeURIComponent(uidA)}`, {
        headers: { Authorization: `Bearer ${oauthToken}` },
      }).catch(() => null),
      fetch(`${base}/deletedUsers/${encodeURIComponent(uidB)}`, {
        headers: { Authorization: `Bearer ${oauthToken}` },
      }).catch(() => null),
      uidA !== uidB
        ? fetch(
            `${base}/users/${encodeURIComponent(uidA)}/blockedUsers/${encodeURIComponent(uidB)}`,
            { headers: { Authorization: `Bearer ${oauthToken}` } }
          ).catch(() => null)
        : Promise.resolve(null),
      uidA !== uidB
        ? fetch(
            `${base}/users/${encodeURIComponent(uidB)}/blockedUsers/${encodeURIComponent(uidA)}`,
            { headers: { Authorization: `Bearer ${oauthToken}` } }
          ).catch(() => null)
        : Promise.resolve(null),
    ]);

    if ((delA && delA.ok) || (delB && delB.ok)) {
      return { restricted: true, reason: "deleted" };
    }
    if ((blockAB && blockAB.ok) || (blockBA && blockBA.ok)) {
      return { restricted: true, reason: "blocked" };
    }
  }

  return { restricted: false };
}

function isSessionMismatch(docSessionId: string, reqSessionId: unknown, callId: string): boolean {
  if (typeof reqSessionId !== "string" || !reqSessionId.trim()) return false;
  const cleanReq = reqSessionId.trim();
  const cleanDoc = (docSessionId || "").trim();
  if (!cleanDoc) return false;
  return cleanDoc !== cleanReq && cleanReq !== callId;
}

export async function runRestCallTransaction<T>(params: {
  projectId: string;
  dbId: string;
  token: string;
  callId: string;
  mutate: (docJson: any) => Promise<
    | { ok: true; statusCode: number; payload: T; writeFields?: Record<string, any>; updateMask?: string[] }
    | { ok: false; statusCode: number; payload: Record<string, any> }
  >;
}): Promise<{ ok: boolean; statusCode: number; payload: any; notFound?: boolean }> {
  const { projectId, dbId, token, callId, mutate } = params;
  const baseDocsUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(
    dbId
  )}/documents`;
  const callDocUrl = `${baseDocsUrl}/calls/${encodeURIComponent(callId)}`;
  const fullDocName = `projects/${projectId}/databases/${dbId}/documents/calls/${callId}`;

  for (let attempt = 0; attempt < 3; attempt++) {
    const beginRes = await fetch(`${baseDocsUrl}:beginTransaction`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ options: { readWrite: {} } }),
    }).catch(() => null);

    if (!beginRes || !beginRes.ok) {
      return {
        ok: false,
        statusCode: 502,
        payload: { error: "Failed to begin Firestore transaction." },
      };
    }

    const txJson: any = await beginRes.json().catch(() => null);
    const txId = txJson?.transaction;
    if (!txId) {
      return {
        ok: false,
        statusCode: 502,
        payload: { error: "Missing Firestore transaction identifier." },
      };
    }

    const rollbackTx = async () => {
      await fetch(`${baseDocsUrl}:rollback`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ transaction: txId }),
      }).catch(() => {});
    };

    const getRes = await fetch(`${callDocUrl}?transaction=${encodeURIComponent(txId)}`, {
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => null);

    if (!getRes) {
      await rollbackTx();
      return { ok: false, statusCode: 502, payload: { error: "Failed to read call document." } };
    }
    if (getRes.status === 404) {
      await rollbackTx();
      return { ok: false, statusCode: 404, notFound: true, payload: { error: "Call not found." } };
    }
    if (!getRes.ok) {
      await rollbackTx();
      return { ok: false, statusCode: 502, payload: { error: "Failed to fetch call document." } };
    }

    const docJson: any = await getRes.json().catch(() => null);
    if (!docJson || !docJson.fields) {
      await rollbackTx();
      return { ok: false, statusCode: 404, notFound: true, payload: { error: "Call not found." } };
    }

    const decision = await mutate(docJson);
    if (!decision.ok) {
      await rollbackTx();
      return { ok: false, statusCode: decision.statusCode, payload: decision.payload };
    }

    // Read-only idempotent outcome — release transaction cleanly without overwriting existing fields
    if (!decision.writeFields || !decision.updateMask || decision.updateMask.length === 0) {
      await rollbackTx();
      return { ok: true, statusCode: decision.statusCode, payload: decision.payload };
    }

    const commitRes = await fetch(`${baseDocsUrl}:commit`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        transaction: txId,
        writes: [
          {
            update: {
              name: docJson.name || fullDocName,
              fields: decision.writeFields,
            },
            updateMask: {
              fieldPaths: decision.updateMask,
            },
            ...(docJson.updateTime ? { currentDocument: { updateTime: docJson.updateTime } } : {}),
          },
        ],
      }),
    }).catch(() => null);

    if (commitRes && commitRes.ok) {
      return { ok: true, statusCode: decision.statusCode, payload: decision.payload };
    }

    // Retry only on optimistic concurrency / transaction abort conflicts (409/412)
    if (commitRes && (commitRes.status === 409 || commitRes.status === 412) && attempt < 2) {
      continue;
    }

    return {
      ok: false,
      statusCode: 502,
      payload: { error: "Failed to commit call transition transaction." },
    };
  }

  return { ok: false, statusCode: 409, payload: { error: "Concurrent call update conflict." } };
}

async function fetchParticipantTokens(params: {
  projectId: string;
  dbId: string;
  token: string;
  participantUid: string;
}): Promise<string[]> {
  const { projectId, dbId, token, participantUid } = params;
  const tokens: string[] = [];
  const [userRes, secRes] = await Promise.all([
    fetch(
      `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(
        dbId
      )}/documents/users/${encodeURIComponent(participantUid)}`,
      { headers: { Authorization: `Bearer ${token}` } }
    ).catch(() => null),
    fetch(
      `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(
        dbId
      )}/documents/users/${encodeURIComponent(participantUid)}/security/tokens`,
      { headers: { Authorization: `Bearer ${token}` } }
    ).catch(() => null),
  ]);

  for (const r of [secRes, userRes]) {
    if (r && r.ok) {
      const uDoc = await r.json().catch(() => ({}));
      const pushTok = uDoc.fields?.pushToken?.stringValue;
      if (typeof pushTok === "string" && pushTok.trim().length > 10) tokens.push(pushTok.trim());
      const arr = uDoc.fields?.fcmTokens?.arrayValue?.values;
      if (Array.isArray(arr)) {
        arr.forEach((v: any) => {
          if (typeof v?.stringValue === "string" && v.stringValue.trim().length > 10) {
            tokens.push(v.stringValue.trim());
          }
        });
      }
    }
  }
  return Array.from(new Set(tokens));
}

export async function handleCallAccept(req: any, res: any) {
  const { preflightHandled, originAllowed } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;
  if (!originAllowed) return res.status(403).json({ error: "CORS origin not allowed." });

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

    const { callId, sessionId } = body || {};
    if (!isValidFirestoreDocId(callId)) {
      return res.status(400).json({ error: "Missing or invalid callId parameter." });
    }

    const authToken = extractBearerOrBodyToken(req);
    const authUser = authToken ? await verifyFirebaseIdTokenStrict(authToken) : null;
    if (!authUser || !authUser.uid) {
      return res.status(401).json({ error: "Unauthorized: Valid Firebase ID token required." });
    }

    const rate = checkRateLimit(`calls-accept:${authUser.uid}:${getClientIp(req)}`, 40, 60_000);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({ error: "Too many call accept requests." });
    }

    const oauth = await getGoogleOAuthAccessToken();
    if (!oauth) {
      return res.status(503).json({ error: "Service unavailable: Backend service account not configured." });
    }

    const candidateDbIds = getCandidateDatabaseIds(req);
    let activeDbId = "";
    let txResult: { ok: boolean; statusCode: number; payload: any; notFound?: boolean } | null = null;

    for (const dbId of candidateDbIds) {
      const resAttempt = await runRestCallTransaction<{
        ok: boolean;
        callId: string;
        status: string;
        callerId: string;
        receiverId: string;
        idempotent?: boolean;
      }>({
        projectId: oauth.projectId,
        dbId,
        token: oauth.token,
        callId,
        mutate: async (docData) => {
          const callerId = docData.fields?.callerId?.stringValue || "";
          const receiverId = docData.fields?.receiverId?.stringValue || "";
          const docSessionId = docData.fields?.sessionId?.stringValue || "";
          const currentStatus = String(docData.fields?.status?.stringValue || "").trim().toLowerCase();

          if (authUser.uid !== receiverId) {
            return {
              ok: false,
              statusCode: 403,
              payload: { error: "Forbidden: Only the call recipient can accept this call." },
            };
          }

          const restriction = await checkPairBlockedOrDeletedRest({
            projectId: oauth.projectId,
            dbIds: [dbId],
            oauthToken: oauth.token,
            uidA: callerId,
            uidB: receiverId,
          });
          if (restriction.restricted) {
            return {
              ok: false,
              statusCode: 403,
              payload: {
                error:
                  restriction.reason === "deleted"
                    ? "Forbidden: One of the call participant accounts has been deleted."
                    : "Forbidden: Calls are restricted due to an active block.",
              },
            };
          }

          if (isSessionMismatch(docSessionId, sessionId, callId)) {
            return {
              ok: false,
              statusCode: 409,
              payload: { ok: false, error: "Call session mismatch." },
            };
          }

          if (TERMINAL_STATUSES.has(currentStatus)) {
            return {
              ok: false,
              statusCode: 409,
              payload: {
                ok: false,
                cancelled: true,
                status: currentStatus,
                error: "Call already cancelled or ended.",
              },
            };
          }

          if (ACTIVE_PROGRESS_STATUSES.has(currentStatus)) {
            return {
              ok: true,
              statusCode: 200,
              payload: {
                ok: true,
                callId,
                status: currentStatus,
                callerId,
                receiverId,
                idempotent: true,
              },
            };
          }

          const acceptedIso = new Date().toISOString();
          return {
            ok: true,
            statusCode: 200,
            payload: {
              ok: true,
              callId,
              status: "accepting",
              callerId,
              receiverId,
              idempotent: false,
            },
            updateMask: ["status", "acceptedAt"],
            writeFields: {
              status: { stringValue: "accepting" },
              acceptedAt: { timestampValue: acceptedIso },
            },
          };
        },
      });

      if (resAttempt.notFound) {
        continue;
      }
      activeDbId = dbId;
      txResult = resAttempt;
      break;
    }

    if (!txResult) {
      return res.status(404).json({ error: "Call not found." });
    }
    if (!txResult.ok) {
      return res.status(txResult.statusCode).json(txResult.payload);
    }

    const { callerId, receiverId, idempotent } = txResult.payload;
    const otherParticipantId = authUser.uid === callerId ? receiverId : callerId;
    if (otherParticipantId && !idempotent && activeDbId) {
      const uniqueTokens = await fetchParticipantTokens({
        projectId: oauth.projectId,
        dbId: activeDbId,
        token: oauth.token,
        participantUid: otherParticipantId,
      });
      await Promise.all(
        uniqueTokens.map(async (fcmToken) => {
          try {
            await fetch(`https://fcm.googleapis.com/v1/projects/${oauth.projectId}/messages:send`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${oauth.token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                message: {
                  token: fcmToken,
                  data: {
                    type: "call_accepted",
                    callId,
                    sessionId: String(sessionId || ""),
                    status: "accepting",
                    timestamp: String(Date.now()),
                  },
                  android: {
                    priority: "high",
                    ttl: "60s",
                  },
                },
              }),
            });
          } catch (_) {}
        })
      );
    }

    return res.status(200).json({ ok: true, callId, status: txResult.payload.status, idempotent: Boolean(idempotent) });
  } catch (err: any) {
    console.error("[api/calls/accept] Error:", err);
    return res.status(500).json({ error: sanitizeServerError(err, "Failed to accept call.") });
  }
}

export async function handleCallReject(req: any, res: any) {
  const { preflightHandled, originAllowed } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;
  if (!originAllowed) return res.status(403).json({ error: "CORS origin not allowed." });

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

    const { callId, sessionId, reason, action } = body || {};
    if (!isValidFirestoreDocId(callId)) {
      return res.status(400).json({ error: "Missing or invalid callId parameter." });
    }

    const authToken = extractBearerOrBodyToken(req);
    const authUser = authToken ? await verifyFirebaseIdTokenStrict(authToken) : null;
    if (!authUser || !authUser.uid) {
      return res.status(401).json({ error: "Unauthorized: Valid Firebase ID token required." });
    }

    const rate = checkRateLimit(`calls-reject:${authUser.uid}:${getClientIp(req)}`, 40, 60_000);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({ error: "Too many call reject requests." });
    }

    const oauth = await getGoogleOAuthAccessToken();
    if (!oauth) {
      return res.status(503).json({ error: "Service unavailable: Backend service account not configured." });
    }

    const safeReason = String(reason || "Declined by user").slice(0, 120);
    const reasonLower = safeReason.toLowerCase();
    const targetTerminalStatus =
      action === "miss" ||
      reasonLower.includes("timed out") ||
      reasonLower.includes("missed") ||
      reasonLower.includes("no answer")
        ? "missed"
        : "rejected";

    const candidateDbIds = getCandidateDatabaseIds(req);
    let activeDbId = "";
    let txResult: { ok: boolean; statusCode: number; payload: any; notFound?: boolean } | null = null;

    for (const dbId of candidateDbIds) {
      const resAttempt = await runRestCallTransaction<{
        ok: boolean;
        callId: string;
        status: string;
        callerId: string;
        receiverId: string;
        idempotent?: boolean;
      }>({
        projectId: oauth.projectId,
        dbId,
        token: oauth.token,
        callId,
        mutate: async (docData) => {
          const callerId = docData.fields?.callerId?.stringValue || "";
          const receiverId = docData.fields?.receiverId?.stringValue || "";
          const docSessionId = docData.fields?.sessionId?.stringValue || "";
          const currentStatus = String(docData.fields?.status?.stringValue || "").trim().toLowerCase();

          if (authUser.uid !== callerId && authUser.uid !== receiverId) {
            return {
              ok: false,
              statusCode: 403,
              payload: { error: "Forbidden: Authenticated user is not a participant in this call." },
            };
          }

          const restriction = await checkPairBlockedOrDeletedRest({
            projectId: oauth.projectId,
            dbIds: [dbId],
            oauthToken: oauth.token,
            uidA: callerId,
            uidB: receiverId,
          });
          if (restriction.restricted) {
            return {
              ok: false,
              statusCode: 403,
              payload: {
                error:
                  restriction.reason === "deleted"
                    ? "Forbidden: One of the call participant accounts has been deleted."
                    : "Forbidden: Calls are restricted due to an active block.",
              },
            };
          }

          if (isSessionMismatch(docSessionId, sessionId, callId)) {
            return {
              ok: false,
              statusCode: 409,
              payload: { ok: false, error: "Call session mismatch." },
            };
          }

          if (CONNECTED_STATUSES.has(currentStatus)) {
            return {
              ok: false,
              statusCode: 409,
              payload: {
                ok: false,
                connected: true,
                status: currentStatus,
                error: "Cannot reject/miss a connected call.",
              },
            };
          }

          if (TERMINAL_STATUSES.has(currentStatus)) {
            return {
              ok: true,
              statusCode: 200,
              payload: {
                ok: true,
                callId,
                status: currentStatus,
                callerId,
                receiverId,
                idempotent: true,
              },
            };
          }

          const finalStatus =
            authUser.uid === callerId && targetTerminalStatus === "rejected"
              ? "cancelled"
              : targetTerminalStatus;

          return {
            ok: true,
            statusCode: 200,
            payload: {
              ok: true,
              callId,
              status: finalStatus,
              callerId,
              receiverId,
              idempotent: false,
            },
            updateMask: ["status", "endedAt", "endReason"],
            writeFields: {
              status: { stringValue: finalStatus },
              endedAt: { timestampValue: new Date().toISOString() },
              endReason: { stringValue: safeReason },
            },
          };
        },
      });

      if (resAttempt.notFound) {
        continue;
      }
      activeDbId = dbId;
      txResult = resAttempt;
      break;
    }

    if (!txResult) {
      return res.status(404).json({ error: "Call not found." });
    }
    if (!txResult.ok) {
      return res.status(txResult.statusCode).json(txResult.payload);
    }

    const { callerId, receiverId, idempotent, status: finalStatus } = txResult.payload;
    const otherParticipantId = authUser.uid === callerId ? receiverId : callerId;
    if (otherParticipantId && !idempotent && activeDbId) {
      const uniqueTokens = await fetchParticipantTokens({
        projectId: oauth.projectId,
        dbId: activeDbId,
        token: oauth.token,
        participantUid: otherParticipantId,
      });
      await Promise.all(
        uniqueTokens.map(async (fcmToken) => {
          try {
            await fetch(`https://fcm.googleapis.com/v1/projects/${oauth.projectId}/messages:send`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${oauth.token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                message: {
                  token: fcmToken,
                  data: {
                    type: finalStatus === "missed" ? "call_missed" : "call_cancelled",
                    callId,
                    sessionId: String(sessionId || ""),
                    reason: safeReason,
                    timestamp: String(Date.now()),
                  },
                  android: {
                    priority: "high",
                    direct_boot_ok: true,
                    ttl: "60s",
                  },
                  apns: {
                    headers: {
                      "apns-priority": "5",
                      "apns-push-type": "background",
                      "apns-expiration": String(Math.floor(Date.now() / 1000) + 60),
                    },
                    payload: {
                      aps: { "content-available": 1 },
                      type: finalStatus === "missed" ? "call_missed" : "call_cancelled",
                      callId,
                      sessionId: String(sessionId || ""),
                      reason: safeReason,
                      timestamp: String(Date.now()),
                    },
                  },
                },
              }),
            });
          } catch (_) {}
        })
      );
    }

    return res.status(200).json({ ok: true, callId, status: finalStatus, idempotent: Boolean(idempotent) });
  } catch (err: any) {
    console.error("[api/calls/reject] Error:", err);
    return res.status(500).json({ error: sanitizeServerError(err, "Failed to reject call.") });
  }
}
