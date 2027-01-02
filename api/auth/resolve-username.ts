import {
  applyStrictCors,
  checkRateLimit,
  evaluateAppCheckHeader,
  getCandidateDatabaseIds,
  getClientIp,
  getGoogleOAuthAccessToken,
} from "../../server/securityUtils.js";

async function findUserByFieldRest(params: {
  projectId: string;
  dbId: string;
  token: string;
  field: "username" | "handle";
  value: string;
}): Promise<{ uid: string; email: string } | null> {
  const { projectId, dbId, token, field, value } = params;
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(
    dbId
  )}/documents:runQuery`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "users" }],
        where: {
          fieldFilter: {
            field: { fieldPath: field },
            op: "EQUAL",
            value: { stringValue: value },
          },
        },
        limit: 1,
      },
    }),
  }).catch(() => null);

  if (!res || !res.ok) return null;
  const rows = (await res.json().catch(() => [])) as any[];
  const firstDoc = Array.isArray(rows) ? rows.find((r) => r?.document)?.document : null;
  if (!firstDoc) return null;

  const docName = String(firstDoc.name || "");
  const docId = docName.split("/").pop() || "";
  const fields = firstDoc.fields || {};
  const uid = String(fields.uid?.stringValue || docId || "").trim();
  const rootEmail = String(fields.email?.stringValue || "").trim();

  if (rootEmail) {
    return { uid, email: rootEmail };
  }

  if (uid) {
    const privUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(
      dbId
    )}/documents/users/${encodeURIComponent(uid)}/private/account`;
    const privRes = await fetch(privUrl, {
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => null);
    if (privRes && privRes.ok) {
      const privDoc = (await privRes.json().catch(() => null)) as any;
      const privEmail = String(privDoc?.fields?.email?.stringValue || "").trim();
      if (privEmail) {
        return { uid, email: privEmail };
      }
    }
  }

  return uid ? { uid, email: "" } : null;
}

export default async function handler(req: any, res: any) {
  const { preflightHandled } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  try {
    const rate = checkRateLimit(`resolve-username:${getClientIp(req)}`, 15, 60_000);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({
        error: "Too many login lookup attempts. Please wait a moment and try again.",
      });
    }
    const appCheck = await evaluateAppCheckHeader(req);
    if (!appCheck.allowed) {
      return res.status(appCheck.statusCode || 401).json({ error: appCheck.error || "App Check verification failed." });
    }

    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        body = {};
      }
    }

    const rawUsername = String(body?.username || "").trim().replace(/^@+/, "");
    const cleanUsername = rawUsername.replace(/\s+/g, "").toLowerCase();
    if (!cleanUsername || cleanUsername.length > 64) {
      return res.status(400).json({ error: "Please enter a valid username." });
    }

    const oauth = await getGoogleOAuthAccessToken();
    if (!oauth) {
      return res.status(503).json({
        error: "Username lookup service is unavailable.",
        code: "ADMIN_UNAVAILABLE",
      });
    }

    const candidateDbIds = getCandidateDatabaseIds(req);
    const searchTerms = Array.from(
      new Set([cleanUsername, rawUsername, `@${cleanUsername}`, `@${rawUsername}`].filter(Boolean))
    );

    let matchedUid = "";
    let matchedEmail = "";

    for (const dbId of candidateDbIds) {
      for (const field of ["username", "handle"] as const) {
        for (const term of searchTerms) {
          const found = await findUserByFieldRest({
            projectId: oauth.projectId,
            dbId,
            token: oauth.token,
            field,
            value: term,
          });
          if (found) {
            matchedUid = found.uid;
            matchedEmail = found.email;
            break;
          }
        }
        if (matchedUid) break;
      }
      if (matchedUid) break;
    }

    if (!matchedUid) {
      return res.status(404).json({
        error: `No account found matching username "@${cleanUsername}".`,
        code: "USERNAME_NOT_FOUND",
      });
    }

    if (!matchedEmail) {
      return res.status(404).json({
        error: `Account found for "@${cleanUsername}", but no email address is linked.`,
        code: "EMAIL_NOT_LINKED",
      });
    }

    return res.status(200).json({ email: matchedEmail });
  } catch (err: any) {
    console.error("[Vercel /api/auth/resolve-username Error]:", err);
    return res.status(500).json({ error: "Failed to resolve username." });
  }
}
