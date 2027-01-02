import crypto from "crypto";
import {
  applyStrictCors,
  checkRateLimit,
  extractBearerOrBodyToken,
  getCandidateDatabaseIds,
  getClientIp,
  getGoogleOAuthAccessToken,
  isValidFirestoreDocId,
  resolveSafeBackendUrl,
  sanitizeServerError,
  verifyFirebaseIdTokenStrict,
} from "./securityUtils.js";

function extractStringArray(field: any): string[] {
  const vals = field?.arrayValue?.values;
  if (!Array.isArray(vals)) return [];
  return vals.map((v: any) => String(v?.stringValue || "").trim()).filter(Boolean);
}

function isValidClientMsgId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9_-]{4,120}$/.test(id.trim());
}

function extractStringField(field: any): string {
  return typeof field?.stringValue === "string" ? field.stringValue.trim() : "";
}

function isPlaceholderPreviewServer(text: string): boolean {
  const t = text.trim().toLowerCase();
  return !t || t === "conversation initiated" || t === "started a conversation";
}

export async function doesUserFollowTargetRest(
  projectId: string,
  dbIds: string[],
  oauthToken: string,
  followerUid: string,
  targetUid: string
): Promise<boolean> {
  if (!followerUid || !targetUid || followerUid === targetUid) return false;
  for (const dbId of dbIds) {
    const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(dbId)}/documents`;
    const [followingDocRes, userDocRes] = await Promise.all([
      fetch(`${base}/users/${encodeURIComponent(followerUid)}/following/${encodeURIComponent(targetUid)}`, {
        headers: { Authorization: `Bearer ${oauthToken}` },
      }).catch(() => null),
      fetch(`${base}/users/${encodeURIComponent(followerUid)}`, {
        headers: { Authorization: `Bearer ${oauthToken}` },
      }).catch(() => null),
    ]);
    if (followingDocRes && followingDocRes.ok) return true;
    if (userDocRes && userDocRes.ok) {
      const uDoc = await userDocRes.json().catch(() => ({}));
      const followingList = extractStringArray(uDoc?.fields?.followingList);
      if (followingList.includes(targetUid)) return true;
    }
  }
  return false;
}

export async function isPairBlockedRest(
  projectId: string,
  dbIds: string[],
  oauthToken: string,
  uidA: string,
  uidB: string
): Promise<boolean> {
  if (!uidA || !uidB || uidA === uidB) return false;
  for (const dbId of dbIds) {
    const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(dbId)}/documents`;
    const [aBlockedB, bBlockedA] = await Promise.all([
      fetch(`${base}/users/${encodeURIComponent(uidA)}/blockedUsers/${encodeURIComponent(uidB)}`, {
        headers: { Authorization: `Bearer ${oauthToken}` },
      }).catch(() => null),
      fetch(`${base}/users/${encodeURIComponent(uidB)}/blockedUsers/${encodeURIComponent(uidA)}`, {
        headers: { Authorization: `Bearer ${oauthToken}` },
      }).catch(() => null),
    ]);
    if ((aBlockedB && aBlockedB.ok) || (bBlockedA && bBlockedA.ok)) {
      return true;
    }
  }
  return false;
}

export function resolveServerRequestTransition(
  existingFields: any,
  docExists: boolean,
  senderId: string,
  recipientId: string,
  isMutualFollow: boolean
): {
  requestStatus?: "pending" | "accepted";
  isRequest?: boolean;
  requestedBy?: string;
  requestedTo?: string;
  clearDeletedBy?: boolean;
  blockedByDecline?: boolean;
} {
  if (!senderId || !recipientId || senderId === recipientId) return {};
  const status = docExists ? extractStringField(existingFields?.requestStatus) : "";
  const isReqFlag = docExists ? Boolean(existingFields?.isRequest?.booleanValue) : false;
  const reqBy = docExists ? extractStringField(existingFields?.requestedBy) : "";
  const reqTo = docExists ? extractStringField(existingFields?.requestedTo) : "";
  const lastSender = docExists ? extractStringField(existingFields?.lastMessageSenderId) : "";
  const lastMsg = docExists ? extractStringField(existingFields?.lastMessage) : "";

  if (status === "accepted") {
    return {};
  }

  if (status === "declined" || status === "deleted") {
    return { blockedByDecline: true };
  }

  if (status === "pending" || isReqFlag) {
    const isRecipientReplying =
      reqTo === senderId ||
      (Boolean(reqBy) && reqBy !== senderId) ||
      (!reqTo && !reqBy && Boolean(lastSender) && lastSender !== senderId);
    if (isRecipientReplying || isMutualFollow) {
      return { requestStatus: "accepted", isRequest: false };
    }
    return {
      requestStatus: "pending",
      isRequest: true,
      requestedBy: reqBy || senderId,
      requestedTo: reqTo || recipientId,
    };
  }

  if (docExists && !isReqFlag && lastSender && lastSender !== senderId && !isPlaceholderPreviewServer(lastMsg)) {
    return { requestStatus: "accepted", isRequest: false };
  }

  if (isMutualFollow) {
    return { requestStatus: "accepted", isRequest: false };
  }
  return {
    requestStatus: "pending",
    isRequest: true,
    requestedBy: senderId,
    requestedTo: recipientId,
  };
}

export async function handleChatMarkRead(req: any, res: any) {
  const { preflightHandled, originAllowed } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;
  if (!originAllowed) return res.status(403).json({ error: "CORS origin not allowed." });

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  try {
    const token = extractBearerOrBodyToken(req);
    const authUser = token ? await verifyFirebaseIdTokenStrict(token) : null;
    if (!authUser || !authUser.uid) {
      return res.status(401).json({ error: "Unauthorized: Valid Firebase ID token required." });
    }

    const rate = checkRateLimit(`chat-mark-read:${authUser.uid}:${getClientIp(req)}`, 80, 60_000);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({ error: "Too many mark-read requests." });
    }

    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch (_) {}
    }

    const { chatId, userId } = body || {};
    if (!isValidFirestoreDocId(chatId)) {
      return res.status(400).json({ error: "Valid chatId is required." });
    }
    if (userId && typeof userId === "string" && userId.trim() !== authUser.uid) {
      return res.status(403).json({ error: "Forbidden: userId does not match authenticated user." });
    }

    const effectiveUserId = authUser.uid;
    const oauth = await getGoogleOAuthAccessToken();
    if (!oauth) {
      return res.status(503).json({ error: "Database service unavailable." });
    }

    const candidateDbIds = getCandidateDatabaseIds(req);
    const candidateChatIds = [chatId.trim()];
    if (chatId.includes("_")) {
      const parts = chatId.trim().split("_");
      if (parts.length === 2 && parts[0] && parts[1]) {
        const reversed = `${parts[1]}_${parts[0]}`;
        if (!candidateChatIds.includes(reversed)) candidateChatIds.push(reversed);
      }
    }

    let resolvedDbId = "";
    let resolvedColl: "conversations" | "chats" = "conversations";
    let resolvedChatId = chatId.trim();
    let docData: any = null;

    outer: for (const dbId of candidateDbIds) {
      for (const cId of candidateChatIds) {
        for (const coll of ["conversations", "chats"] as const) {
          const docUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
            dbId
          )}/documents/${coll}/${encodeURIComponent(cId)}`;
          const docRes = await fetch(docUrl, {
            headers: { Authorization: `Bearer ${oauth.token}` },
          }).catch(() => null);
          if (docRes && docRes.ok) {
            docData = await docRes.json().catch(() => null);
            if (docData && docData.fields) {
              resolvedDbId = dbId;
              resolvedColl = coll;
              resolvedChatId = cId;
              break outer;
            }
          }
        }
      }
    }

    if (!docData || !resolvedDbId) {
      return res.status(404).json({ error: "Conversation not found." });
    }

    const participants = extractStringArray(docData.fields?.participantIds);
    const canonicalParticipants = resolvedChatId.includes("_") ? resolvedChatId.split("_") : [];
    if (!participants.includes(effectiveUserId) && !canonicalParticipants.includes(effectiveUserId)) {
      return res.status(403).json({ error: "Forbidden: User is not a participant in this conversation." });
    }

    // Do not send read receipts or clear pending status when the recipient previews an unaccepted message request
    const reqStatus = extractStringField(docData.fields?.requestStatus);
    const isReqFlag = Boolean(docData.fields?.isRequest?.booleanValue);
    const reqBy = extractStringField(docData.fields?.requestedBy);
    const reqTo = extractStringField(docData.fields?.requestedTo);
    const isIncomingPendingForMe =
      reqStatus !== "accepted" &&
      reqStatus !== "declined" &&
      reqStatus !== "deleted" &&
      (reqStatus === "pending" || isReqFlag) &&
      (reqTo === effectiveUserId || (Boolean(reqBy) && reqBy !== effectiveUserId));
    if (isIncomingPendingForMe) {
      return res.status(200).json({ ok: true, chatId: resolvedChatId, skippedPendingRequest: true });
    }

    const dbBaseUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
      resolvedDbId
    )}/documents`;

    const patchUrl = `${dbBaseUrl}/${resolvedColl}/${encodeURIComponent(
      resolvedChatId
    )}?updateMask.fieldPaths=${encodeURIComponent(`unreadCount.${effectiveUserId}`)}`;

    await fetch(patchUrl, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${oauth.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fields: {
          unreadCount: {
            mapValue: {
              fields: {
                [effectiveUserId]: { integerValue: "0" },
              },
            },
          },
        },
      }),
    });

    // Mark up to 30 recent unread messages from partner as seen
    try {
      const parentDocPath = `projects/${oauth.projectId}/databases/${resolvedDbId}/documents/${resolvedColl}/${resolvedChatId}`;
      const queryRes = await fetch(`${dbBaseUrl}/${resolvedColl}/${encodeURIComponent(resolvedChatId)}:runQuery`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${oauth.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: "messages" }],
            where: {
              fieldFilter: {
                field: { fieldPath: "isRead" },
                op: "EQUAL",
                value: { booleanValue: false },
              },
            },
            limit: 30,
          },
        }),
      }).catch(() => null);

      if (queryRes && queryRes.ok) {
        const rows = (await queryRes.json().catch(() => [])) as any[];
        const writes: any[] = [];
        const nowIso = new Date().toISOString();
        for (const row of rows) {
          const docItem = row?.document;
          if (!docItem?.name || !docItem?.fields) continue;
          const msgSender = docItem.fields.senderId?.stringValue || "";
          if (msgSender && msgSender !== effectiveUserId) {
            writes.push({
              update: {
                name: docItem.name,
                fields: {
                  isRead: { booleanValue: true },
                  status: { stringValue: "seen" },
                  readAt: { timestampValue: nowIso },
                },
              },
              updateMask: {
                fieldPaths: ["isRead", "status", "readAt"],
              },
            });
          }
        }
        if (writes.length > 0 && parentDocPath) {
          await fetch(`${dbBaseUrl}:commit`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${oauth.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ writes }),
          }).catch(() => {});
        }
      }
    } catch (_) {}

    return res.status(200).json({ ok: true, chatId: resolvedChatId });
  } catch (err: any) {
    console.error("[Vercel /api/chat/mark-read Error]:", err);
    return res.status(500).json({ error: sanitizeServerError(err, "Failed to mark chat as read") });
  }
}

export async function handleChatSendReply(req: any, res: any) {
  const { preflightHandled, originAllowed } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;
  if (!originAllowed) return res.status(403).json({ error: "CORS origin not allowed." });

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  try {
    const token = extractBearerOrBodyToken(req);
    const authUser = token ? await verifyFirebaseIdTokenStrict(token) : null;
    if (!authUser || !authUser.uid) {
      return res.status(401).json({ error: "Unauthorized: Valid Firebase ID token required." });
    }

    const rate = checkRateLimit(`chat-reply:${authUser.uid}:${getClientIp(req)}`, 60, 60_000);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({ error: "Too many reply requests." });
    }

    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch (_) {}
    }

    const { chatId, text, senderId, recipientId, senderName, clientMsgId, backendUrl: bodyBackendUrl } = body || {};
    if (!isValidFirestoreDocId(chatId) || !text || typeof text !== "string" || !text.trim()) {
      return res.status(400).json({ error: "Valid chatId and non-empty text are required." });
    }
    const trimmedText = text.trim();
    if (trimmedText.length > 4000) {
      return res.status(400).json({ error: "Message exceeds maximum length." });
    }
    if (senderId && typeof senderId === "string" && senderId.trim() !== authUser.uid) {
      return res.status(403).json({ error: "Forbidden: senderId does not match authenticated user." });
    }

    const effectiveSenderId = authUser.uid;
    const oauth = await getGoogleOAuthAccessToken();
    if (!oauth) {
      return res.status(503).json({ error: "Database service unavailable." });
    }

    const candidateDbIds = getCandidateDatabaseIds(req);
    const rawChatId = chatId.trim();
    const candidateChatIds = [rawChatId];
    if (rawChatId.includes("_")) {
      const parts = rawChatId.split("_");
      if (parts.length === 2 && parts[0] && parts[1]) {
        const canonicalSorted = [...parts].sort().join("_");
        const reversed = `${parts[1]}_${parts[0]}`;
        if (!candidateChatIds.includes(canonicalSorted)) candidateChatIds.unshift(canonicalSorted);
        if (!candidateChatIds.includes(reversed)) candidateChatIds.push(reversed);
      }
    }

    let resolvedDbId = "";
    let resolvedColl: "conversations" | "chats" = "conversations";
    let resolvedChatId = rawChatId;
    let docData: any = null;

    outer: for (const dbId of candidateDbIds) {
      for (const cId of candidateChatIds) {
        for (const coll of ["conversations", "chats"] as const) {
          const docUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
            dbId
          )}/documents/${coll}/${encodeURIComponent(cId)}`;
          const docRes = await fetch(docUrl, {
            headers: { Authorization: `Bearer ${oauth.token}` },
          }).catch(() => null);
          if (docRes && docRes.ok) {
            docData = await docRes.json().catch(() => null);
            if (docData && docData.fields) {
              resolvedDbId = dbId;
              resolvedColl = coll;
              resolvedChatId = cId;
              break outer;
            }
          }
        }
      }
    }

    const canonicalParts = rawChatId.includes("_") ? rawChatId.split("_") : [];
    const isCanonicalParticipant = canonicalParts.length === 2 && canonicalParts.includes(effectiveSenderId);
    const docExists = Boolean(docData && resolvedDbId);

    if (!docExists) {
      if (!isCanonicalParticipant) {
        return res.status(404).json({ error: "Conversation not found." });
      }
      resolvedDbId = candidateDbIds[0];
      resolvedColl = "conversations";
      resolvedChatId = [...canonicalParts].sort().join("_");
    }

    const existingParticipants = docExists ? extractStringArray(docData.fields?.participantIds) : [];
    if (
      docExists &&
      !existingParticipants.includes(effectiveSenderId) &&
      !(resolvedChatId.includes("_") && resolvedChatId.split("_").includes(effectiveSenderId))
    ) {
      return res.status(403).json({ error: "Forbidden: Authenticated user is not a participant in this conversation." });
    }

    let targetRecipientId = typeof recipientId === "string" ? recipientId.trim() : "";
    if (!targetRecipientId) {
      targetRecipientId =
        existingParticipants.find((id) => id !== effectiveSenderId) ||
        canonicalParts.find((id) => id !== effectiveSenderId) ||
        "";
    }
    if (
      targetRecipientId &&
      existingParticipants.length > 0 &&
      !existingParticipants.includes(targetRecipientId) &&
      !canonicalParts.includes(targetRecipientId)
    ) {
      return res.status(403).json({ error: "Forbidden: recipientId is not a participant in this conversation." });
    }

    if (targetRecipientId && targetRecipientId === effectiveSenderId) {
      return res.status(400).json({ error: "Cannot message yourself." });
    }

    // Enforce block state + mutual-follow / message request state server-side
    const existingReqStatus = docExists ? extractStringField(docData.fields?.requestStatus) : "";
    const existingIsReq = docExists ? Boolean(docData.fields?.isRequest?.booleanValue) : false;
    const existingReqBy = docExists ? extractStringField(docData.fields?.requestedBy) : "";
    const existingReqTo = docExists ? extractStringField(docData.fields?.requestedTo) : "";
    const isRecipientReplying =
      (existingReqStatus === "pending" || existingIsReq) &&
      (existingReqTo === effectiveSenderId || (Boolean(existingReqBy) && existingReqBy !== effectiveSenderId));

    const needsMutualFollowCheck =
      Boolean(targetRecipientId) &&
      (!docExists || existingReqStatus !== "accepted") &&
      !isRecipientReplying;

    const checkDeletedUser = async (uid: string): Promise<boolean> => {
      if (!uid) return false;
      for (const dbId of candidateDbIds) {
        const r = await fetch(
          `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
            dbId
          )}/documents/deletedUsers/${encodeURIComponent(uid)}`,
          { headers: { Authorization: `Bearer ${oauth.token}` } }
        ).catch(() => null);
        if (r && r.ok) return true;
      }
      return false;
    };

    const [blocked, senderDeleted, recipientDeleted, aFollowsB, bFollowsA] = await Promise.all([
      targetRecipientId ? isPairBlockedRest(oauth.projectId, candidateDbIds, oauth.token, effectiveSenderId, targetRecipientId) : Promise.resolve(false),
      checkDeletedUser(effectiveSenderId),
      targetRecipientId ? checkDeletedUser(targetRecipientId) : Promise.resolve(false),
      needsMutualFollowCheck ? doesUserFollowTargetRest(oauth.projectId, candidateDbIds, oauth.token, effectiveSenderId, targetRecipientId) : Promise.resolve(true),
      needsMutualFollowCheck ? doesUserFollowTargetRest(oauth.projectId, candidateDbIds, oauth.token, targetRecipientId, effectiveSenderId) : Promise.resolve(true),
    ]);

    if (senderDeleted || recipientDeleted) {
      return res.status(403).json({ error: "This account has been deleted. Messaging is disabled." });
    }
    if (blocked) {
      return res.status(403).json({ error: "Messaging is restricted due to an active block." });
    }
    if (docExists && (existingReqStatus === "declined" || existingReqStatus === "deleted")) {
      return res.status(403).json({ error: "This message request was declined. Further contact is disabled." });
    }

    const isMutualFollow = Boolean(aFollowsB && bFollowsA);
    const transition = targetRecipientId
      ? resolveServerRequestTransition(docData?.fields, docExists, effectiveSenderId, targetRecipientId, isMutualFollow)
      : {};
    if (transition.blockedByDecline) {
      return res.status(403).json({ error: "This message request was declined. Further contact is disabled." });
    }
    const effectiveNextStatus = transition.requestStatus || existingReqStatus;
    const isPendingRequest =
      effectiveNextStatus === "pending" ||
      ((existingReqStatus === "pending" || existingIsReq) && effectiveNextStatus !== "accepted");

    let cleanSenderName = String(senderName || "").trim().slice(0, 80);
    let senderPhoto = "";
    const needsSenderLookup = !cleanSenderName || cleanSenderName === "SwapSkill User" || cleanSenderName === "You";

    // Look up recipient tokens (+ sender profile if needed) across candidate DBs concurrently
    const targetTokens: string[] = [];
    let notifDbId = resolvedDbId;

    const lookupPromises: Promise<void>[] = [];
    if (targetRecipientId) {
      for (const dbId of candidateDbIds) {
        lookupPromises.push(
          (async () => {
            const uUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
              dbId
            )}/documents/users/${encodeURIComponent(targetRecipientId)}`;
            const sUrl = `${uUrl}/security/tokens`;
            const [uRes, sRes] = await Promise.all([
              fetch(uUrl, { headers: { Authorization: `Bearer ${oauth.token}` } }).catch(() => null),
              fetch(sUrl, { headers: { Authorization: `Bearer ${oauth.token}` } }).catch(() => null),
            ]);
            if (uRes && uRes.ok) {
              notifDbId = dbId;
              const uDoc = await uRes.json().catch(() => ({}));
              const f = uDoc.fields || {};
              if (f.pushToken?.stringValue) targetTokens.push(f.pushToken.stringValue.trim());
              targetTokens.push(...extractStringArray(f.fcmTokens));
            }
            if (sRes && sRes.ok) {
              const sDoc = await sRes.json().catch(() => ({}));
              const f = sDoc.fields || {};
              if (f.pushToken?.stringValue) targetTokens.push(f.pushToken.stringValue.trim());
              targetTokens.push(...extractStringArray(f.fcmTokens));
            }
          })()
        );
      }
    }

    if (needsSenderLookup) {
      lookupPromises.push(
        (async () => {
          for (const dbId of candidateDbIds) {
            const sUserUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
              dbId
            )}/documents/users/${encodeURIComponent(effectiveSenderId)}`;
            const sRes = await fetch(sUserUrl, {
              headers: { Authorization: `Bearer ${oauth.token}` },
            }).catch(() => null);
            if (sRes && sRes.ok) {
              const sDoc = await sRes.json().catch(() => ({}));
              const f = sDoc.fields || {};
              const resolvedName = f.name?.stringValue || f.displayName?.stringValue || f.fullName?.stringValue || "";
              const resolvedPhoto = f.photoURL?.stringValue || f.avatar?.stringValue || "";
              if (resolvedName && (!cleanSenderName || cleanSenderName === "SwapSkill User" || cleanSenderName === "You")) {
                cleanSenderName = resolvedName.slice(0, 80);
              }
              if (resolvedPhoto) senderPhoto = resolvedPhoto;
              if (resolvedName) break;
            }
          }
        })()
      );
    }

    const lookupDone = Promise.all(lookupPromises);

    const safeMessageId = isValidClientMsgId(clientMsgId)
      ? clientMsgId.trim()
      : `reply_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const finalSenderName = cleanSenderName || "SwapSkill User";

    const dbBaseUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
      resolvedDbId
    )}/documents`;
    const convDocPath = `projects/${oauth.projectId}/databases/${resolvedDbId}/documents/${resolvedColl}/${resolvedChatId}`;
    const msgDocPath = `${convDocPath}/messages/${safeMessageId}`;

    const unreadFields: Record<string, any> = {
      [effectiveSenderId]: { integerValue: "0" },
    };
    const updateMaskPaths = [
      "id",
      "lastMessage",
      "lastMessageSenderId",
      "lastMessageTime",
      "lastMessageAt",
      "updatedAt",
      `unreadCount.${effectiveSenderId}`,
    ];
    const convFields: Record<string, any> = {
      id: { stringValue: resolvedChatId },
      lastMessage: { stringValue: trimmedText },
      lastMessageSenderId: { stringValue: effectiveSenderId },
      lastMessageTime: { timestampValue: nowIso },
      lastMessageAt: { timestampValue: nowIso },
      updatedAt: { timestampValue: nowIso },
      unreadCount: {
        mapValue: {
          fields: unreadFields,
        },
      },
    };

    if (transition.requestStatus) {
      convFields.requestStatus = { stringValue: transition.requestStatus };
      updateMaskPaths.push("requestStatus");
    }
    if (transition.isRequest !== undefined) {
      convFields.isRequest = { booleanValue: transition.isRequest };
      updateMaskPaths.push("isRequest");
    }
    if (transition.requestedBy) {
      convFields.requestedBy = { stringValue: transition.requestedBy };
      updateMaskPaths.push("requestedBy");
    }
    if (transition.requestedTo) {
      convFields.requestedTo = { stringValue: transition.requestedTo };
      updateMaskPaths.push("requestedTo");
    }
    if (transition.clearDeletedBy) {
      convFields.requestDeletedBy = { arrayValue: { values: [] } };
      updateMaskPaths.push("requestDeletedBy");
    }

    if (!docExists && targetRecipientId) {
      const sortedParticipants = [effectiveSenderId, targetRecipientId].sort();
      convFields.participantIds = {
        arrayValue: {
          values: sortedParticipants.map((id) => ({ stringValue: id })),
        },
      };
      convFields.createdAt = { timestampValue: nowIso };
      updateMaskPaths.push("participantIds", "createdAt");
    }

    const updateTransforms: any[] = [];
    if (targetRecipientId) {
      updateTransforms.push({
        fieldPath: `unreadCount.${targetRecipientId}`,
        increment: { integerValue: "1" },
      });
    }

    const writes: any[] = [
      {
        update: {
          name: convDocPath,
          fields: convFields,
        },
        updateMask: {
          fieldPaths: updateMaskPaths,
        },
        ...(updateTransforms.length > 0 ? { updateTransforms } : {}),
      },
      {
        update: {
          name: msgDocPath,
          fields: {
            text: { stringValue: trimmedText },
            senderId: { stringValue: effectiveSenderId },
            senderName: { stringValue: finalSenderName },
            clientMsgId: { stringValue: safeMessageId },
            clientTimestamp: { integerValue: String(nowMs) },
            status: { stringValue: "sent" },
            isRead: { booleanValue: false },
            deleted: { booleanValue: false },
            pinned: { booleanValue: false },
            reactions: { mapValue: { fields: {} } },
            deletedFor: { arrayValue: { values: [] } },
            timestamp: { timestampValue: nowIso },
            createdAt: { timestampValue: nowIso },
          },
        },
      },
    ];

    const commitRes = await fetch(`${dbBaseUrl}:commit`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${oauth.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ writes }),
    });

    if (!commitRes.ok) {
      const errText = await commitRes.text().catch(() => "");
      console.error("[Vercel /api/chat/send-reply] Firestore commit failed:", commitRes.status, errText);
      return res.status(502).json({ error: "Failed to persist reply message." });
    }

    // Ensure token & sender lookups completed before dispatching notifications
    await lookupDone;

    if (targetRecipientId) {
      const activeBackendUrl = resolveSafeBackendUrl(req, bodyBackendUrl);
      const uniqueTokens = Array.from(new Set(targetTokens.filter((t) => t.length > 10)));

      const notifUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
        notifDbId || resolvedDbId
      )}/documents/users/${encodeURIComponent(targetRecipientId)}/notifications`;

      const notifType = isPendingRequest ? "message_request" : "chat";
      const notifBodyText = isPendingRequest
        ? `sent you a message request: "${trimmedText.substring(0, 50)}"`
        : trimmedText;

      const inAppNotifPromise = fetch(notifUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${oauth.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fields: {
            type: { stringValue: notifType },
            isRequest: { booleanValue: isPendingRequest },
            requestStatus: { stringValue: isPendingRequest ? "pending" : "accepted" },
            senderId: { stringValue: effectiveSenderId },
            senderName: { stringValue: finalSenderName },
            ...(senderPhoto ? { senderPhoto: { stringValue: senderPhoto } } : {}),
            referenceId: { stringValue: resolvedChatId },
            chatId: { stringValue: resolvedChatId },
            messageId: { stringValue: safeMessageId },
            message: { stringValue: notifBodyText },
            read: { booleanValue: false },
            createdAt: { timestampValue: nowIso },
            createdTimestamp: { integerValue: String(nowMs) },
          },
        }),
      }).catch(() => null);

      const previewBody = isPendingRequest
        ? `sent you a message request: "${trimmedText.substring(0, 50)}"`
        : trimmedText.length > 70
        ? `${trimmedText.substring(0, 70)}...`
        : trimmedText;
      const replyPushData: Record<string, string> = {
        type: notifType,
        isRequest: isPendingRequest ? "true" : "false",
        requestStatus: isPendingRequest ? "pending" : "accepted",
        chatId: resolvedChatId,
        messageId: safeMessageId,
        senderId: effectiveSenderId,
        senderName: finalSenderName,
        ...(senderPhoto ? { senderPhoto } : {}),
        recipientId: targetRecipientId,
        title: finalSenderName,
        body: previewBody,
        fullMessage: trimmedText,
        channelId: "swapskill_messages",
        backendUrl: activeBackendUrl,
        createdAtMs: String(nowMs),
      };

      const fcmEndpoint = `https://fcm.googleapis.com/v1/projects/${oauth.projectId}/messages:send`;
      const fcmPromise =
        uniqueTokens.length > 0
          ? Promise.all(
              uniqueTokens.map((fcmToken) =>
                fetch(fcmEndpoint, {
                  method: "POST",
                  headers: {
                    Authorization: `Bearer ${oauth.token}`,
                    "Content-Type": "application/json",
                  },
                  body: JSON.stringify({
                    message: {
                      token: fcmToken,
                      data: replyPushData,
                      android: {
                        priority: "HIGH",
                        direct_boot_ok: true,
                        ttl: "86400s",
                      },
                      apns: {
                        headers: {
                          "apns-priority": "10",
                          "apns-push-type": "alert",
                        },
                        payload: {
                          aps: {
                            alert: {
                              title: finalSenderName,
                              body: previewBody,
                            },
                            sound: "default",
                            badge: 1,
                          },
                          ...replyPushData,
                        },
                      },
                      webpush: {
                        headers: {
                          Urgency: "high",
                          TTL: "86400",
                        },
                        data: replyPushData,
                        notification: {
                          title: finalSenderName,
                          body: previewBody,
                          icon: "/favicon.ico",
                        },
                      },
                    },
                  }),
                }).catch(() => null)
              )
            )
          : Promise.resolve([]);

      const [, fcmResults] = await Promise.all([inAppNotifPromise, fcmPromise]);
      const anyFcmDelivered = Array.isArray(fcmResults) && fcmResults.some((r) => Boolean(r && r.ok));
      if (anyFcmDelivered) {
        const deliveredNowIso = new Date().toISOString();
        const msgPatchUrl = `https://firestore.googleapis.com/v1/${msgDocPath}?updateMask.fieldPaths=status&updateMask.fieldPaths=deliveredAt`;
        const convPatchUrl = `https://firestore.googleapis.com/v1/${convDocPath}?updateMask.fieldPaths=lastMessageStatus`;
        await Promise.allSettled([
          fetch(msgPatchUrl, {
            method: "PATCH",
            headers: {
              Authorization: `Bearer ${oauth.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              fields: {
                status: { stringValue: "delivered" },
                deliveredAt: { timestampValue: deliveredNowIso },
              },
            }),
          }),
          fetch(convPatchUrl, {
            method: "PATCH",
            headers: {
              Authorization: `Bearer ${oauth.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              fields: { lastMessageStatus: { stringValue: "delivered" } },
            }),
          }),
        ]);
      }
    }

    return res.status(200).json({ ok: true, messageId: safeMessageId, chatId: resolvedChatId });
  } catch (err: any) {
    console.error("[Vercel /api/chat/send-reply Error]:", err);
    return res.status(500).json({ error: sanitizeServerError(err, "Failed to send reply") });
  }
}
