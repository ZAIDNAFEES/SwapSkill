import {
  VERIFICATION_ADMIN_EMAIL,
  applyStrictCors,
  checkRateLimit,
  extractBearerOrBodyToken,
  getCandidateDatabaseIds,
  getClientIp,
  getGoogleOAuthAccessToken,
  isValidFirestoreDocId,
  sanitizeFcmDataPayload,
  sanitizeServerError,
  verifyFirebaseIdTokenStrict,
} from "./securityUtils.js";
import { doesUserFollowTargetRest, isPairBlockedRest } from "./chatHandlers.js";
import { sendApnsVoipPush } from "./apnsVoipService.js";

function extractRestStrArray(field: any): string[] {
  const arr = field?.arrayValue?.values;
  if (!Array.isArray(arr)) return [];
  return arr.map((v: any) => String(v?.stringValue || "").trim()).filter(Boolean);
}

function isPlaceholderPreviewPush(text: string): boolean {
  const t = text.trim().toLowerCase();
  return !t || t === "conversation initiated" || t === "started a conversation";
}

export async function isUserDeletedRest(
  projectId: string,
  dbIds: string[],
  oauthToken: string,
  uid: string
): Promise<boolean> {
  if (!uid || !oauthToken) return false;
  for (const dbId of dbIds) {
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(
      dbId
    )}/documents/deletedUsers/${encodeURIComponent(uid)}`;
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${oauthToken}` },
    }).catch(() => null);
    if (r && r.ok) {
      return true;
    }
  }
  return false;
}

async function checkCallSafetyRest(params: {
  projectId: string;
  dbIds: string[];
  oauthToken: string;
  uidA: string;
  uidB: string;
}): Promise<{ restricted: boolean; reason?: "blocked" | "deleted" | "error" }> {
  const { projectId, dbIds, oauthToken, uidA, uidB } = params;
  if (!uidA || !uidB || !oauthToken) {
    return { restricted: true, reason: "error" };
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
      fetch(
        `${base}/users/${encodeURIComponent(uidA)}/blockedUsers/${encodeURIComponent(uidB)}`,
        { headers: { Authorization: `Bearer ${oauthToken}` } }
      ).catch(() => null),
      fetch(
        `${base}/users/${encodeURIComponent(uidB)}/blockedUsers/${encodeURIComponent(uidA)}`,
        { headers: { Authorization: `Bearer ${oauthToken}` } }
      ).catch(() => null),
    ]);

    if ((delA && delA.ok) || (delB && delB.ok)) {
      return { restricted: true, reason: "deleted" };
    }
    if ((blockAB && blockAB.ok) || (blockBA && blockBA.ok)) {
      return { restricted: true, reason: "blocked" };
    }
    for (const resp of [delA, delB, blockAB, blockBA]) {
      if (!resp || (resp.status !== 404 && !resp.ok)) {
        return { restricted: true, reason: "error" };
      }
    }
  }
  return { restricted: false };
}

export async function verifyCallAuthorizationRest(params: {
  callerId: string;
  recipientUserId: string;
  conversationId?: string;
  sessionId?: string;
  oauth: { token: string; projectId: string } | null;
  callerJwtToken?: string;
  candidateDbIds: string[];
}): Promise<{ allowed: boolean; statusCode?: number; error?: string }> {
  const { callerId, recipientUserId, conversationId, sessionId, oauth, callerJwtToken, candidateDbIds } = params;
  if (!callerId || !recipientUserId || callerId === recipientUserId) {
    return { allowed: false, statusCode: 400, error: "Invalid call participants." };
  }
  const bearer = oauth?.token || callerJwtToken || "";
  const projectId = oauth?.projectId || "swapskill-abbe1";
  if (!bearer) {
    return { allowed: false, statusCode: 403, error: "Forbidden: Unable to verify call eligibility." };
  }

  const fetchDocRest = async (coll: string, docId: string): Promise<Record<string, any> | null> => {
    if (!isValidFirestoreDocId(coll) || !isValidFirestoreDocId(docId)) return null;
    for (const dbId of candidateDbIds) {
      const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(
        dbId
      )}/documents/${encodeURIComponent(coll)}/${encodeURIComponent(docId)}`;
      const r = await fetch(url, { headers: { Authorization: `Bearer ${bearer}` } }).catch(() => null);
      if (r && r.ok) {
        const json = await r.json().catch(() => null);
        if (json?.fields) return json.fields;
      }
    }
    return null;
  };

  const safety = await checkCallSafetyRest({
    projectId,
    dbIds: candidateDbIds,
    oauthToken: bearer,
    uidA: callerId,
    uidB: recipientUserId,
  });
  if (safety.restricted) {
    if (safety.reason === "deleted") {
      return { allowed: false, statusCode: 403, error: "Forbidden: Calls are disabled for deleted accounts." };
    }
    if (safety.reason === "blocked") {
      return { allowed: false, statusCode: 403, error: "Forbidden: Calls are restricted due to an active block." };
    }
    return { allowed: false, statusCode: 503, error: "Unable to verify call safety status. Please try again." };
  }

  const cleanSessionId = String(sessionId || "").trim();
  if (
    cleanSessionId &&
    !cleanSessionId.startsWith("chat_") &&
    !cleanSessionId.startsWith("call_") &&
    !cleanSessionId.startsWith("sess_chat_") &&
    !cleanSessionId.startsWith("sess_call_") &&
    isValidFirestoreDocId(cleanSessionId)
  ) {
    const sFields = await fetchDocRest("sessions", cleanSessionId);
    if (sFields) {
      const members = new Set<string>(
        [
          sFields.teacherId?.stringValue || "",
          sFields.learnerId?.stringValue || "",
          sFields.studentId?.stringValue || "",
          ...extractRestStrArray(sFields.participantIds),
        ].filter(Boolean)
      );
      const st = String(sFields.status?.stringValue || "").trim().toLowerCase();
      const hasAcceptedBy = Boolean(String(sFields.acceptedBy?.stringValue || "").trim());
      const isConfirmedActive =
        st === "accepted" ||
        st === "confirmed" ||
        (hasAcceptedBy &&
          !["cancelled", "declined", "rejected", "deleted", "completed", "pending", "requested"].includes(st));
      if (members.has(callerId) && members.has(recipientUserId) && isConfirmedActive) {
        return { allowed: true };
      }
    }
  }

  const canonicalSorted = [callerId, recipientUserId].sort().join("_");
  const canonicalReversed = `${recipientUserId}_${callerId}`;
  const candidateChatIds = Array.from(
    new Set([String(conversationId || "").trim(), canonicalSorted].filter((id) => isValidFirestoreDocId(id)))
  );

  const foundConversations: Array<{ id: string; fields: Record<string, any> }> = [];
  for (const cId of candidateChatIds) {
    for (const coll of ["conversations", "chats"]) {
      const fields = await fetchDocRest(coll, cId);
      if (!fields) continue;
      const participantIds = extractRestStrArray(fields.participantIds);
      const matchesPair =
        participantIds.length > 0
          ? participantIds.includes(callerId) && participantIds.includes(recipientUserId)
          : cId === canonicalSorted || cId === canonicalReversed;
      if (matchesPair) {
        foundConversations.push({ id: cId, fields });
      }
    }
  }

  for (const { fields } of foundConversations) {
    const deletedParticipants = extractRestStrArray(fields.deletedParticipantIds);
    if (deletedParticipants.length > 0) {
      return { allowed: false, statusCode: 403, error: "Forbidden: Calls are disabled for deleted accounts." };
    }
    const reqStatus = String(fields.requestStatus?.stringValue || "").trim();
    if (reqStatus === "declined" || reqStatus === "deleted") {
      return { allowed: false, statusCode: 403, error: "Forbidden: Calls are disabled for declined message requests." };
    }
  }

  for (const { fields } of foundConversations) {
    const reqStatus = String(fields.requestStatus?.stringValue || "").trim();
    const isReq = Boolean(fields.isRequest?.booleanValue);
    if (reqStatus === "pending" || (isReq && reqStatus !== "accepted")) {
      return { allowed: false, statusCode: 403, error: "Forbidden: Calls are disabled until message request is accepted." };
    }
  }

  for (const { fields } of foundConversations) {
    const reqStatus = String(fields.requestStatus?.stringValue || "").trim();
    if (reqStatus === "accepted") {
      return { allowed: true };
    }
  }

  for (const { fields } of foundConversations) {
    const reqStatus = String(fields.requestStatus?.stringValue || "").trim();
    const isReq = Boolean(fields.isRequest?.booleanValue);
    const lastSender = String(fields.lastMessageSenderId?.stringValue || "").trim();
    const lastMsg = String(fields.lastMessage?.stringValue || "").trim();
    if (!reqStatus && !isReq && lastSender && lastSender !== callerId && !isPlaceholderPreviewPush(lastMsg)) {
      return { allowed: true };
    }
  }

  const [aFollowsB, bFollowsA] = await Promise.all([
    doesUserFollowTargetRest(projectId, candidateDbIds, bearer, callerId, recipientUserId),
    doesUserFollowTargetRest(projectId, candidateDbIds, bearer, recipientUserId, callerId),
  ]);
  if (aFollowsB && bFollowsA) {
    return { allowed: true };
  }

  return {
    allowed: false,
    statusCode: 403,
    error: "Forbidden: Calls require mutual following, an accepted message request, or an active Swap session.",
  };
}

export async function verifyNonCallPushRelationship(params: {
  authUser: { uid: string; email?: string; emailVerified?: boolean };
  recipientUserId: string;
  pushType: string;
  data: Record<string, any>;
  oauth: { token: string; projectId: string } | null;
  callerJwtToken?: string;
  candidateDbIds: string[];
}): Promise<{ allowed: boolean; statusCode?: number; error?: string }> {
  const { authUser, recipientUserId, pushType, data, oauth, callerJwtToken, candidateDbIds } = params;
  if (recipientUserId === authUser.uid) {
    return { allowed: true };
  }
  if (authUser.email?.toLowerCase() === VERIFICATION_ADMIN_EMAIL && authUser.emailVerified === true) {
    return { allowed: true };
  }

  const bearer = oauth?.token || callerJwtToken || "";
  const projectId = oauth?.projectId || "swapskill-abbe1";

  const [callerDeleted, recipientDeleted] = await Promise.all([
    isUserDeletedRest(projectId, candidateDbIds, bearer, authUser.uid),
    isUserDeletedRest(projectId, candidateDbIds, bearer, recipientUserId),
  ]);
  if (callerDeleted || recipientDeleted) {
    return { allowed: false, statusCode: 403, error: "Forbidden: Notifications are disabled for deleted accounts." };
  }

  const fetchPathRest = async (docPath: string): Promise<Record<string, any> | null> => {
    const segments = docPath
      .split("/")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!bearer || segments.length < 2 || segments.some((s) => !isValidFirestoreDocId(s))) {
      return null;
    }
    const encodedPath = segments.map((s) => encodeURIComponent(s)).join("/");
    for (const dbId of candidateDbIds) {
      const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(
        dbId
      )}/documents/${encodedPath}`;
      const r = await fetch(url, { headers: { Authorization: `Bearer ${bearer}` } }).catch(() => null);
      if (r && r.ok) {
        const json = await r.json().catch(() => null);
        if (json?.fields) return json.fields;
      }
    }
    return null;
  };

  const fetchDocRest = async (coll: string, docId: string): Promise<Record<string, any> | null> => {
    if (!isValidFirestoreDocId(coll) || !isValidFirestoreDocId(docId)) return null;
    return fetchPathRest(`${coll}/${docId}`);
  };

  const typeLower = String(pushType || "").trim().toLowerCase();

  // 1. Chat / message pushes require shared chat/conversation membership
  if (
    typeLower === "chat" ||
    typeLower === "message" ||
    typeLower === "message_request" ||
    Boolean(data?.chatId && String(data.chatId).trim())
  ) {
    if (await isPairBlockedRest(projectId, candidateDbIds, bearer, authUser.uid, recipientUserId)) {
      return { allowed: false, statusCode: 403, error: "Forbidden: Messaging is restricted due to an active block." };
    }

    const rawChatId = String(data?.chatId || "").trim();
    if (!isValidFirestoreDocId(rawChatId)) {
      return { allowed: false, statusCode: 400, error: "Valid chatId required for chat push notifications." };
    }
    const candidateChatIds = [rawChatId];
    if (rawChatId.includes("_")) {
      const parts = rawChatId.split("_");
      if (parts.length === 2 && parts[0] && parts[1]) {
        const rev = `${parts[1]}_${parts[0]}`;
        if (!candidateChatIds.includes(rev)) candidateChatIds.push(rev);
      }
    }
    for (const cId of candidateChatIds) {
      for (const coll of ["conversations", "chats"]) {
        const fields = await fetchDocRest(coll, cId);
        if (fields) {
          const reqStatus = String(fields.requestStatus?.stringValue || "").trim();
          if (reqStatus === "declined" || reqStatus === "deleted") {
            return { allowed: false, statusCode: 403, error: "Forbidden: Message request was declined." };
          }
          const participantIds = extractRestStrArray(fields.participantIds);
          const convParts = cId.includes("_") ? cId.split("_") : [];
          const hasCaller = participantIds.includes(authUser.uid) || convParts.includes(authUser.uid);
          const hasRecipient = participantIds.includes(recipientUserId) || convParts.includes(recipientUserId);
          if (hasCaller && hasRecipient) {
            return { allowed: true };
          }
          return { allowed: false, statusCode: 403, error: "Forbidden: Sender and recipient do not share this chat." };
        }
      }
    }

    return { allowed: false, statusCode: 403, error: "Forbidden: Conversation context not found for push dispatch." };
  }

  // 2. Skill Battle notifications require battle participation/judge role
  if (typeLower.startsWith("battle_") || Boolean(data?.battleId && String(data.battleId).trim())) {
    if (typeLower === "battle_judge_approved" || typeLower === "battle_judge_rejected") {
      return { allowed: false, statusCode: 403, error: "Forbidden: Admin privileges required for judge decision alerts." };
    }
    const battleId = String(data?.battleId || "").trim();
    if (!isValidFirestoreDocId(battleId)) {
      return { allowed: false, statusCode: 400, error: "Valid battleId required for battle notifications." };
    }
    const bFields = await fetchDocRest("battles", battleId);
    if (!bFields) {
      return { allowed: false, statusCode: 404, error: "Battle record not found." };
    }
    const allowedSet = new Set<string>(
      [
        bFields.creatorId?.stringValue || "",
        bFields.opponentId?.stringValue || "",
        ...extractRestStrArray(bFields.judgeIds),
        ...extractRestStrArray(bFields.participantIds),
      ].filter(Boolean)
    );
    if (allowedSet.has(authUser.uid) && allowedSet.has(recipientUserId)) {
      return { allowed: true };
    }
    return { allowed: false, statusCode: 403, error: "Forbidden: Caller and recipient must share this battle." };
  }

  // 3. Skill Face-Off notifications (battle participants + verified comment/reply/like actors)
  if (typeLower.startsWith("faceoff_") || Boolean(data?.faceOffBattleId && String(data.faceOffBattleId).trim())) {
    const foId = String(data?.faceOffBattleId || data?.battleId || "").trim();
    if (!isValidFirestoreDocId(foId)) {
      return { allowed: false, statusCode: 400, error: "Valid faceOffBattleId required." };
    }
    const foFields = await fetchDocRest("faceOffBattles", foId);
    if (!foFields) {
      return { allowed: false, statusCode: 404, error: "Face-Off battle not found." };
    }

    const battleOwnersSet = new Set<string>(
      [
        foFields.creatorId?.stringValue || "",
        foFields.opponentId?.stringValue || "",
        ...extractRestStrArray(foFields.participantIds),
      ].filter(Boolean)
    );

    if (typeLower === "faceoff_comment") {
      const commentId = String(data?.commentId || "").trim();
      if (!isValidFirestoreDocId(commentId)) {
        return { allowed: false, statusCode: 400, error: "Valid commentId required for comment notifications." };
      }
      const cFields = await fetchPathRest(`faceOffBattles/${foId}/comments/${commentId}`);
      if (!cFields || cFields.authorId?.stringValue !== authUser.uid) {
        return { allowed: false, statusCode: 403, error: "Forbidden: Verified comment authorship required." };
      }
      if (battleOwnersSet.has(recipientUserId) && recipientUserId !== authUser.uid) {
        return { allowed: true };
      }
      return { allowed: false, statusCode: 403, error: "Forbidden: Recipient must be an owner of this Face-Off post." };
    }

    if (typeLower === "faceoff_comment_reply") {
      const commentId = String(data?.commentId || "").trim();
      const replyId = String(data?.replyId || "").trim();
      if (!isValidFirestoreDocId(commentId) || !isValidFirestoreDocId(replyId)) {
        return { allowed: false, statusCode: 400, error: "Valid commentId and replyId required." };
      }
      const [cFields, rFields] = await Promise.all([
        fetchPathRest(`faceOffBattles/${foId}/comments/${commentId}`),
        fetchPathRest(`faceOffBattles/${foId}/comments/${commentId}/replies/${replyId}`),
      ]);
      if (!cFields || !rFields || rFields.authorId?.stringValue !== authUser.uid) {
        return { allowed: false, statusCode: 403, error: "Forbidden: Verified reply authorship required." };
      }
      const validRecipients = new Set<string>(
        [
          cFields.authorId?.stringValue || "",
          rFields.replyToUserId?.stringValue || "",
        ].filter(Boolean)
      );
      if (validRecipients.has(recipientUserId) && recipientUserId !== authUser.uid) {
        return { allowed: true };
      }
      return { allowed: false, statusCode: 403, error: "Forbidden: Recipient must be the comment or reply target." };
    }

    if (typeLower === "faceoff_comment_like") {
      const commentId = String(data?.commentId || "").trim();
      if (!isValidFirestoreDocId(commentId)) {
        return { allowed: false, statusCode: 400, error: "Valid commentId required for comment like notifications." };
      }
      const [cFields, likeFields] = await Promise.all([
        fetchPathRest(`faceOffBattles/${foId}/comments/${commentId}`),
        fetchPathRest(`faceOffBattles/${foId}/comments/${commentId}/likes/${authUser.uid}`),
      ]);
      if (!cFields || !likeFields) {
        return { allowed: false, statusCode: 403, error: "Forbidden: Verified comment like record required." };
      }
      if (cFields.authorId?.stringValue === recipientUserId && recipientUserId !== authUser.uid) {
        return { allowed: true };
      }
      return { allowed: false, statusCode: 403, error: "Forbidden: Recipient must be the comment author." };
    }

    if (typeLower === "faceoff_reply_like") {
      const commentId = String(data?.commentId || "").trim();
      const replyId = String(data?.replyId || "").trim();
      if (!isValidFirestoreDocId(commentId) || !isValidFirestoreDocId(replyId)) {
        return { allowed: false, statusCode: 400, error: "Valid commentId and replyId required." };
      }
      const [rFields, likeFields] = await Promise.all([
        fetchPathRest(`faceOffBattles/${foId}/comments/${commentId}/replies/${replyId}`),
        fetchPathRest(`faceOffBattles/${foId}/comments/${commentId}/replies/${replyId}/likes/${authUser.uid}`),
      ]);
      if (!rFields || !likeFields) {
        return { allowed: false, statusCode: 403, error: "Forbidden: Verified reply like record required." };
      }
      if (rFields.authorId?.stringValue === recipientUserId && recipientUserId !== authUser.uid) {
        return { allowed: true };
      }
      return { allowed: false, statusCode: 403, error: "Forbidden: Recipient must be the reply author." };
    }

    const allowedSet = new Set<string>(
      [
        foFields.creatorId?.stringValue || "",
        foFields.opponentId?.stringValue || "",
        ...extractRestStrArray(foFields.judgeIds),
        ...extractRestStrArray(foFields.participantIds),
      ].filter(Boolean)
    );
    if (allowedSet.has(authUser.uid) && allowedSet.has(recipientUserId)) {
      return { allowed: true };
    }
    return { allowed: false, statusCode: 403, error: "Forbidden: Not a participant in this Face-Off." };
  }

  // 4. Session / Booking notifications require shared session/booking record
  if (data?.sessionId && isValidFirestoreDocId(String(data.sessionId).trim())) {
    const sFields = await fetchDocRest("sessions", String(data.sessionId).trim());
    if (sFields) {
      const members = new Set<string>(
        [
          sFields.teacherId?.stringValue || "",
          sFields.learnerId?.stringValue || "",
          sFields.createdBy?.stringValue || "",
          ...extractRestStrArray(sFields.participantIds),
        ].filter(Boolean)
      );
      if (members.has(authUser.uid) && members.has(recipientUserId)) {
        return { allowed: true };
      }
    }
    return { allowed: false, statusCode: 403, error: "Forbidden: Sender and recipient do not share this session." };
  }

  if (data?.bookingId && isValidFirestoreDocId(String(data.bookingId).trim())) {
    const bkFields = await fetchDocRest("bookings", String(data.bookingId).trim());
    if (bkFields) {
      const members = new Set<string>(
        [
          bkFields.teacherId?.stringValue || "",
          bkFields.learnerId?.stringValue || "",
          bkFields.fromUserId?.stringValue || "",
          bkFields.toUserId?.stringValue || "",
          bkFields.requesterId?.stringValue || "",
          bkFields.recipientId?.stringValue || "",
          ...extractRestStrArray(bkFields.participantIds),
        ].filter(Boolean)
      );
      if (members.has(authUser.uid) && members.has(recipientUserId)) {
        return { allowed: true };
      }
    }
    return { allowed: false, statusCode: 403, error: "Forbidden: Sender and recipient do not share this booking." };
  }

  return {
    allowed: false,
    statusCode: 403,
    error: "Forbidden: Push notifications require a verified shared chat, call, battle, or session context.",
  };
}

export async function handleSendPush(req: any, res: any) {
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
      return res.status(401).json({ error: "Unauthorized: Valid Firebase authentication token required." });
    }

    const rate = checkRateLimit(`send-push:${authUser.uid}:${getClientIp(req)}`, 80, 60_000);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({ error: "Rate limit exceeded for push notifications." });
    }

    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch (_) {}
    }

    const {
      recipientUserId,
      targetUid,
      title: rawTitle,
      body: notifBody = "",
      channelId = "swapskill_general",
      priority = "high",
      data = {},
    } = body || {};

    const resolvedRecipientId = String(recipientUserId || targetUid || "").trim();
    const callPushType = String(data?.type || "");
    const isCallCancellation =
      callPushType === "call_cancelled" ||
      callPushType === "call_ended" ||
      callPushType === "call_rejected" ||
      callPushType === "call_missed";
    const isIncomingCall =
      callPushType === "incoming_call" || (channelId === "swapskill_calls" && !isCallCancellation);
    const title = rawTitle !== undefined ? String(rawTitle) : isCallCancellation ? "" : "SwapSkill Alert";

    if (!isValidFirestoreDocId(resolvedRecipientId) || (!title && !isCallCancellation)) {
      return res.status(400).json({ error: "Valid recipientUserId and title are required." });
    }

    const isSelfTest = resolvedRecipientId === authUser.uid;
    if (!isSelfTest) {
      const pairRate = checkRateLimit(`send-push-pair:${authUser.uid}:${resolvedRecipientId}`, 15, 60_000);
      if (!pairRate.allowed) {
        res.setHeader("Retry-After", String(pairRate.retryAfterSeconds));
        return res.status(429).json({ error: "Rate limit exceeded for notifications to this recipient." });
      }
      if (callPushType === "incoming_call" && data?.callerId && data.callerId !== authUser.uid) {
        return res.status(403).json({ error: "Forbidden: callerId does not match authenticated user." });
      }
      if (data?.senderId && data.senderId !== authUser.uid) {
        return res.status(403).json({ error: "Forbidden: senderId does not match authenticated user." });
      }
    }

    const oauth = await getGoogleOAuthAccessToken();
    if (!oauth) {
      return res.status(503).json({ error: "Service unavailable: Push backend credentials missing." });
    }

    const candidateDbIds = getCandidateDatabaseIds(req);

    // Authoritative Firestore check for ALL call notifications (blocks forged incoming calls and forged cancellations)
    if ((isIncomingCall || isCallCancellation) && !isSelfTest) {
      const callId = String(data?.callId || "").trim();
      if (!isValidFirestoreDocId(callId)) {
        return res.status(400).json({ error: "Valid callId required for call notifications." });
      }
      const fetchCallDocRest = async (bearerToken: string) => {
        for (const dbId of candidateDbIds) {
          const callUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
            dbId
          )}/documents/calls/${encodeURIComponent(callId)}`;
          const callRes = await fetch(callUrl, {
            headers: { Authorization: `Bearer ${bearerToken}` },
          }).catch(() => null);
          if (callRes && callRes.ok) {
            return await callRes.json().catch(() => null);
          }
        }
        return null;
      };

      let callDocData: any = await fetchCallDocRest(oauth.token);
      if (!callDocData && token) {
        callDocData = await fetchCallDocRest(token);
      }
      if (!callDocData) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        callDocData = await fetchCallDocRest(oauth.token);
        if (!callDocData && token) {
          callDocData = await fetchCallDocRest(token);
        }
      }
      if (!callDocData) {
        console.warn(`[Vercel FCM] 404 Call record not found for push dispatch callId=${callId}`);
        return res.status(404).json({ error: "Call record not found for push dispatch." });
      }
      const cFields = callDocData.fields || {};
      const dbCallerId = cFields.callerId?.stringValue || "";
      const dbReceiverId = cFields.receiverId?.stringValue || "";
      const dbStatus = String(cFields.status?.stringValue || "").trim().toLowerCase();

      if (isIncomingCall) {
        if (dbCallerId !== authUser.uid || dbReceiverId !== resolvedRecipientId) {
          return res.status(403).json({ error: "Forbidden: Caller/receiver mismatch on call document." });
        }
        if (["ended", "cancelled", "rejected", "missed", "busy"].includes(dbStatus)) {
          return res.status(409).json({ ok: false, sent: false, error: "Call is already terminated." });
        }
        const callAuth = await verifyCallAuthorizationRest({
          callerId: authUser.uid,
          recipientUserId: resolvedRecipientId,
          conversationId: cFields.conversationId?.stringValue || data?.conversationId,
          sessionId: cFields.sessionId?.stringValue || data?.sessionId,
          oauth,
          callerJwtToken: token,
          candidateDbIds,
        });
        if (!callAuth.allowed) {
          return res.status(callAuth.statusCode || 403).json({ error: callAuth.error || "Forbidden." });
        }
      } else {
        const isParticipant = authUser.uid === dbCallerId || authUser.uid === dbReceiverId;
        const expectedOther = authUser.uid === dbCallerId ? dbReceiverId : dbCallerId;
        if (!isParticipant || resolvedRecipientId !== expectedOther) {
          return res.status(403).json({ error: "Forbidden: Participant mismatch for call termination push." });
        }
        const [blocked, callerDeleted, recipientDeleted] = await Promise.all([
          isPairBlockedRest(oauth.projectId, candidateDbIds, oauth.token, dbCallerId, dbReceiverId),
          isUserDeletedRest(oauth.projectId, candidateDbIds, oauth.token, dbCallerId),
          isUserDeletedRest(oauth.projectId, candidateDbIds, oauth.token, dbReceiverId),
        ]);
        if (callerDeleted || recipientDeleted) {
          return res.status(403).json({ error: "Forbidden: Calls are disabled for deleted accounts." });
        }
        if (blocked) {
          return res.status(403).json({ error: "Forbidden: Calls are restricted due to an active block." });
        }
      }
    } else if (!isSelfTest) {
      const relCheck = await verifyNonCallPushRelationship({
        authUser,
        recipientUserId: resolvedRecipientId,
        pushType: callPushType || String(body?.type || ""),
        data: data && typeof data === "object" ? data : {},
        oauth,
        callerJwtToken: token,
        candidateDbIds,
      });
      if (!relCheck.allowed) {
        return res.status(relCheck.statusCode || 403).json({ error: relCheck.error || "Forbidden." });
      }
    }

    // Never trust client-supplied pushToken/deviceTokens for recipient delivery; read strictly from Firestore
    const targetTokens: string[] = [];
    const targetVoipTokens: string[] = [];
    const foundDbIds = new Set<string>();

    for (const dbId of candidateDbIds) {
      const firestoreUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
        dbId
      )}/documents/users/${encodeURIComponent(resolvedRecipientId)}`;
      const secUrl = `${firestoreUrl}/security/tokens`;

      const [fRes, sRes] = await Promise.all([
        fetch(firestoreUrl, { headers: { Authorization: `Bearer ${oauth.token}` } }).catch(() => null),
        fetch(secUrl, { headers: { Authorization: `Bearer ${oauth.token}` } }).catch(() => null),
      ]);

      if (fRes && fRes.ok) {
        foundDbIds.add(dbId);
        const uDoc = await fRes.json().catch(() => ({}));
        const fields = uDoc.fields || {};
        if (fields.pushToken?.stringValue && fields.pushToken.stringValue.trim().length > 10) {
          targetTokens.push(fields.pushToken.stringValue.trim());
        }
        const fcmArr = fields.fcmTokens?.arrayValue?.values;
        if (Array.isArray(fcmArr)) {
          fcmArr.forEach((v: any) => {
            if (v.stringValue && v.stringValue.trim().length > 10) {
              targetTokens.push(v.stringValue.trim());
            }
          });
        }
        if (fields.voipToken?.stringValue && fields.voipToken.stringValue.trim().length >= 32) {
          targetVoipTokens.push(fields.voipToken.stringValue.trim());
        }
        const voipArr = fields.voipTokens?.arrayValue?.values;
        if (Array.isArray(voipArr)) {
          voipArr.forEach((v: any) => {
            if (v.stringValue && v.stringValue.trim().length >= 32) {
              targetVoipTokens.push(v.stringValue.trim());
            }
          });
        }
      }

      if (sRes && sRes.ok) {
        foundDbIds.add(dbId);
        const sDoc = await sRes.json().catch(() => ({}));
        const fields = sDoc.fields || {};
        if (fields.pushToken?.stringValue && fields.pushToken.stringValue.trim().length > 10) {
          targetTokens.push(fields.pushToken.stringValue.trim());
        }
        const secArr = fields.fcmTokens?.arrayValue?.values;
        if (Array.isArray(secArr)) {
          secArr.forEach((v: any) => {
            if (v.stringValue && v.stringValue.trim().length > 10) {
              targetTokens.push(v.stringValue.trim());
            }
          });
        }
        if (fields.voipToken?.stringValue && fields.voipToken.stringValue.trim().length >= 32) {
          targetVoipTokens.push(fields.voipToken.stringValue.trim());
        }
        const secVoipArr = fields.voipTokens?.arrayValue?.values;
        if (Array.isArray(secVoipArr)) {
          secVoipArr.forEach((v: any) => {
            if (v.stringValue && v.stringValue.trim().length >= 32) {
              targetVoipTokens.push(v.stringValue.trim());
            }
          });
        }
      }
    }

    const uniqueTokens = Array.from(new Set(targetTokens.filter(Boolean)));
    const uniqueVoipTokens = isIncomingCall
      ? Array.from(new Set(targetVoipTokens.filter(Boolean)))
      : [];
    if (uniqueTokens.length === 0 && uniqueVoipTokens.length === 0) {
      return res.status(200).json({
        ok: false,
        sent: false,
        successCount: 0,
        failureCount: 0,
        totalTokens: 0,
        message: "No registered device push tokens found for recipient.",
      });
    }

    const isCallEvent = isIncomingCall || isCallCancellation;
    const isChatMessageEvent =
      !isCallEvent &&
      (data.type === "chat" ||
        data.type === "message" ||
        data.type === "message_request" ||
        Boolean(data.chatId && String(data.chatId).trim()));
    const useAndroidDataOnly = isCallEvent || isChatMessageEvent;

    const rawStringifiedData: Record<string, any> = {
      title: String(title),
      body: String(notifBody),
      channelId: String(channelId),
      ...(data || {}),
    };
    if (!isSelfTest && !rawStringifiedData.senderId) {
      rawStringifiedData.senderId = authUser.uid;
    }
    if (isIncomingCall) {
      rawStringifiedData.timestamp = String(Date.now());
    } else if (isCallCancellation && !rawStringifiedData.timestamp) {
      rawStringifiedData.timestamp = String(Date.now());
    }
    const stringifiedData = sanitizeFcmDataPayload(rawStringifiedData);

    const fcmEndpoint = `https://fcm.googleapis.com/v1/projects/${oauth.projectId}/messages:send`;
    let successCount = 0;
    let failureCount = 0;
    const staleTokens: string[] = [];

    await Promise.all(
      uniqueTokens.map(async (fcmToken) => {
        try {
          const messagePayload: any = {
            token: fcmToken,
            data: stringifiedData,
            android: {
              priority: "HIGH",
              direct_boot_ok: true,
              ttl: isCallEvent ? "60s" : "86400s",
              ...(!useAndroidDataOnly
                ? {
                    notification: {
                      title: String(title),
                      body: String(notifBody),
                      channel_id: channelId || "swapskill_general",
                      sound: "default",
                      default_sound: true,
                      default_vibrate_timings: true,
                      notification_priority: "PRIORITY_HIGH",
                      visibility: "PUBLIC",
                    },
                  }
                : {}),
            },
            apns: isCallCancellation
              ? {
                  headers: {
                    "apns-priority": "5",
                    "apns-push-type": "background",
                    "apns-expiration": String(Math.floor(Date.now() / 1000) + 60),
                  },
                  payload: {
                    aps: { "content-available": 1 },
                    ...stringifiedData,
                  },
                }
              : {
                  headers: {
                    "apns-priority": isIncomingCall || priority === "high" ? "10" : "5",
                    "apns-push-type": "alert",
                    "apns-expiration": String(Math.floor(Date.now() / 1000) + (isIncomingCall ? 60 : 86400)),
                  },
                  payload: {
                    aps: {
                      alert: { title, body: notifBody },
                      sound: "default",
                      badge: 1,
                      "content-available": 1,
                      ...(isIncomingCall ? { category: "INCOMING_CALL" } : {}),
                    },
                    ...stringifiedData,
                  },
                },
            webpush: isCallCancellation
              ? {
                  headers: { Urgency: "high", TTL: "60" },
                  data: stringifiedData,
                }
              : {
                  headers: {
                    Urgency: isIncomingCall || priority === "high" ? "high" : "normal",
                    TTL: isIncomingCall ? "60" : "86400",
                  },
                  data: stringifiedData,
                  notification: {
                    title,
                    body: notifBody,
                    icon: "/favicon.ico",
                    badge: "/favicon.ico",
                  },
                },
          };

          if (!useAndroidDataOnly) {
            messagePayload.notification = {
              title: String(title),
              body: String(notifBody),
            };
          }

          const response = await fetch(fcmEndpoint, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${oauth.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ message: messagePayload }),
          });

          if (response.ok) {
            successCount++;
          } else {
            failureCount++;
            const errBody = await response.text().catch(() => "");
            const isStale =
              response.status === 404 ||
              errBody.includes("UNREGISTERED") ||
              errBody.includes("registration-token-not-registered") ||
              errBody.includes("invalid-registration-token");
            if (isStale) {
              staleTokens.push(fcmToken);
            } else {
              console.warn(`[Vercel FCM Error] status=${response.status} type=${callPushType} body=${errBody.slice(0, 300)}`);
            }
          }
        } catch (_) {
          failureCount++;
        }
      })
    );

    // Send real Apple PushKit VoIP pushes for incoming_call ONLY (never for cancellations,
    // because iOS 13+ requires every VoIP push to report a CallKit incoming call).
    let voipSuccessCount = 0;
    let voipFailureCount = 0;
    let voipSkipped = false;
    if (uniqueVoipTokens.length > 0 && isIncomingCall) {
      const voipResults = await Promise.all(
        uniqueVoipTokens.map((voipToken) =>
          sendApnsVoipPush({
            voipToken,
            type: "incoming_call",
            callId: String(data?.callId || ""),
            sessionId: String(data?.sessionId || data?.callId || ""),
            callerId: String(data?.callerId || authUser.uid),
            receiverId: resolvedRecipientId,
            callerName: String(data?.callerName || "SwapSkill Partner"),
            callerPhoto: typeof data?.callerPhoto === "string" ? data.callerPhoto : "",
            callType: String(data?.callType || "video"),
            skillName: typeof data?.skillName === "string" ? data.skillName : "",
          })
        )
      );
      for (const vr of voipResults) {
        if (vr.success) {
          voipSuccessCount++;
          successCount++;
        } else if (vr.skipped) {
          voipSkipped = true;
        } else {
          voipFailureCount++;
          failureCount++;
        }
      }
    }

    if (staleTokens.length > 0 && resolvedRecipientId) {
      const staleSet = new Set(staleTokens);
      const dbTargets = foundDbIds.size > 0 ? Array.from(foundDbIds) : candidateDbIds;
      try {
        await Promise.all(
          dbTargets.map(async (dbId) => {
            const baseDocUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
              dbId
            )}/documents/users/${encodeURIComponent(resolvedRecipientId)}`;
            const secDocUrl = `${baseDocUrl}/security/tokens`;

            await Promise.all(
              [secDocUrl, baseDocUrl].map(async (docUrl) => {
                const docRes = await fetch(docUrl, {
                  headers: { Authorization: `Bearer ${oauth.token}` },
                }).catch(() => null);
                if (!docRes || !docRes.ok) return;

                const docJson = await docRes.json().catch(() => ({}));
                const fields = docJson.fields || {};
                const docArr = extractRestStrArray(fields.fcmTokens);
                const docPush = String(fields.pushToken?.stringValue || "").trim();
                const nextArr = docArr.filter((t) => !staleSet.has(t));
                const hasBadPush = Boolean(docPush && staleSet.has(docPush));

                if (nextArr.length === docArr.length && !hasBadPush) return;

                const updatePaths = ["fcmTokens"];
                const patchFields: Record<string, any> = {
                  fcmTokens: {
                    arrayValue: {
                      values: nextArr.map((t) => ({ stringValue: t })),
                    },
                  },
                };
                if (hasBadPush) {
                  patchFields.pushToken = { stringValue: nextArr[nextArr.length - 1] || "" };
                  updatePaths.push("pushToken");
                }
                const maskQuery = updatePaths.map((p) => `updateMask.fieldPaths=${encodeURIComponent(p)}`).join("&");
                await fetch(`${docUrl}?${maskQuery}`, {
                  method: "PATCH",
                  headers: {
                    Authorization: `Bearer ${oauth.token}`,
                    "Content-Type": "application/json",
                  },
                  body: JSON.stringify({ fields: patchFields }),
                }).catch(() => {});
              })
            );
          })
        );
        console.log(`[Vercel FCM] Pruned ${staleTokens.length} unregistered token(s) for user ${resolvedRecipientId}`);
      } catch (_) {}
    }

    const pushChatId = typeof stringifiedData.chatId === "string" ? stringifiedData.chatId.trim() : "";
    const pushMessageId = typeof stringifiedData.messageId === "string" ? stringifiedData.messageId.trim() : "";
    const isChatPushDelivery =
      successCount > 0 &&
      (callPushType === "chat" || callPushType === "message_request") &&
      isValidFirestoreDocId(pushChatId) &&
      isValidFirestoreDocId(pushMessageId);

    if (isChatPushDelivery) {
      const deliveryNowIso = new Date().toISOString();
      const dbTargets = foundDbIds.size > 0 ? Array.from(foundDbIds) : candidateDbIds;
      await Promise.all(
        dbTargets.map(async (dbId) => {
          for (const coll of ["conversations", "chats"] as const) {
            const msgUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
              dbId
            )}/documents/${coll}/${encodeURIComponent(pushChatId)}/messages/${encodeURIComponent(pushMessageId)}`;
            const existingMsgRes = await fetch(msgUrl, {
              headers: { Authorization: `Bearer ${oauth.token}` },
            }).catch(() => null);
            if (!existingMsgRes || !existingMsgRes.ok) continue;

            const existingJson = await existingMsgRes.json().catch(() => ({}));
            const fields = existingJson.fields || {};
            const isAlreadyRead = Boolean(fields.isRead?.booleanValue);
            const currStatus = String(fields.status?.stringValue || "sent");
            if (isAlreadyRead || currStatus === "seen" || currStatus === "delivered") {
              break;
            }

            await fetch(
              `${msgUrl}?updateMask.fieldPaths=status&updateMask.fieldPaths=deliveredAt`,
              {
                method: "PATCH",
                headers: {
                  Authorization: `Bearer ${oauth.token}`,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({
                  fields: {
                    status: { stringValue: "delivered" },
                    deliveredAt: { timestampValue: deliveryNowIso },
                  },
                }),
              }
            ).catch(() => {});

            const parentUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
              dbId
            )}/documents/${coll}/${encodeURIComponent(pushChatId)}`;
            const parentRes = await fetch(parentUrl, {
              headers: { Authorization: `Bearer ${oauth.token}` },
            }).catch(() => null);
            if (parentRes && parentRes.ok) {
              const pJson = await parentRes.json().catch(() => ({}));
              const pStatus = String(pJson?.fields?.lastMessageStatus?.stringValue || "sent");
              if (!pStatus || pStatus === "sent") {
                await fetch(`${parentUrl}?updateMask.fieldPaths=lastMessageStatus`, {
                  method: "PATCH",
                  headers: {
                    Authorization: `Bearer ${oauth.token}`,
                    "Content-Type": "application/json",
                  },
                  body: JSON.stringify({
                    fields: { lastMessageStatus: { stringValue: "delivered" } },
                  }),
                }).catch(() => {});
              }
            }
            break;
          }
        })
      ).catch(() => {});
    }

    return res.status(200).json({
      ok: successCount > 0,
      sent: successCount > 0,
      successCount,
      failureCount,
      totalTokens: uniqueTokens.length,
      ...(uniqueVoipTokens.length > 0
        ? {
            totalVoipTokens: uniqueVoipTokens.length,
            voipSuccessCount,
            voipFailureCount,
            voipSkipped,
          }
        : {}),
    });
  } catch (err: any) {
    console.error("[Vercel FCM Handler Error]:", err);
    return res.status(500).json({ error: sanitizeServerError(err, "Failed to dispatch push notification.") });
  }
}

export async function handleSyncToken(req: any, res: any) {
  const { preflightHandled, originAllowed } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;
  if (!originAllowed) return res.status(403).json({ error: "CORS origin not allowed." });

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  try {
    const tokenStr = extractBearerOrBodyToken(req);
    const authUser = tokenStr ? await verifyFirebaseIdTokenStrict(tokenStr) : null;
    if (!authUser || !authUser.uid) {
      return res.status(401).json({ error: "Unauthorized: Missing, invalid, or expired Firebase ID token." });
    }

    const rate = checkRateLimit(`sync-token:${authUser.uid}:${getClientIp(req)}`, 30, 60_000);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({ error: "Too many token sync requests." });
    }

    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const { userId, token, platform = "android" } = body;

    if (!token || typeof token !== "string" || token.trim().length < 10 || token.trim().length > 4096) {
      return res.status(400).json({ error: "Bad Request: A valid FCM token string is required." });
    }

    if (userId && typeof userId === "string" && userId.trim() !== authUser.uid) {
      return res.status(403).json({ error: "Forbidden: Cannot register or modify FCM tokens for another user." });
    }

    const cleanToken = token.trim();
    const safePlatform = String(platform || "android").slice(0, 32);
    const targetUserId = authUser.uid;

    const oauth = await getGoogleOAuthAccessToken();
    if (!oauth) {
      return res.status(503).json({ error: "Service unavailable: Backend service account not configured." });
    }

    const candidateDbIds = getCandidateDatabaseIds(req);
    let updatedTokens: string[] = [cleanToken];
    let syncedCount = 0;

    for (const dbId of candidateDbIds) {
      try {
        const userDocUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
          dbId
        )}/documents/users/${encodeURIComponent(targetUserId)}`;
        const securityDocBaseUrl = `${userDocUrl}/security/tokens`;

        let existingTokens: string[] = [];
        try {
          const [secRes, rootRes] = await Promise.all([
            fetch(securityDocBaseUrl, { headers: { Authorization: `Bearer ${oauth.token}` } }).catch(() => null),
            fetch(userDocUrl, { headers: { Authorization: `Bearer ${oauth.token}` } }).catch(() => null),
          ]);
          for (const resp of [secRes, rootRes]) {
            if (resp && resp.ok) {
              const docJson = await resp.json().catch(() => ({}));
              const currentArr = docJson.fields?.fcmTokens?.arrayValue?.values;
              if (Array.isArray(currentArr)) {
                existingTokens.push(...currentArr.map((v: any) => v.stringValue).filter(Boolean));
              }
              if (docJson.fields?.pushToken?.stringValue) {
                existingTokens.push(docJson.fields.pushToken.stringValue);
              }
            }
          }
        } catch (_) {}

        updatedTokens = Array.from(new Set([...existingTokens, cleanToken])).slice(-15);

        const patchBody = {
          fields: {
            pushToken: { stringValue: cleanToken },
            pushPlatform: { stringValue: safePlatform },
            lastPushTokenUpdate: { timestampValue: new Date().toISOString() },
            fcmTokens: {
              arrayValue: {
                values: updatedTokens.map((t) => ({ stringValue: t })),
              },
            },
          },
        };

        // Write exclusively to owner-private security/tokens subcollection (no PII/token exposure on public users/{uid})
        const securityPatchUrl = `${securityDocBaseUrl}?updateMask.fieldPaths=pushToken&updateMask.fieldPaths=fcmTokens&updateMask.fieldPaths=pushPlatform&updateMask.fieldPaths=lastPushTokenUpdate`;
        const p2 = await fetch(securityPatchUrl, {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${oauth.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(patchBody),
        }).catch(() => null);

        if (p2 && p2.ok) syncedCount++;
      } catch (dbErr) {
        console.warn(`[SyncToken] Non-fatal error syncing to database ${dbId}:`, dbErr);
      }
    }

    if (syncedCount === 0) {
      return res.status(502).json({ error: "Failed to persist push token to Firestore." });
    }

    return res.status(200).json({
      ok: true,
      synced: true,
      userId: targetUserId,
      totalTokens: updatedTokens.length,
      status: "updated",
    });
  } catch (err: any) {
    console.error("[SyncToken Handler Error]:", err);
    return res.status(500).json({ error: sanitizeServerError(err, "Failed to sync push token") });
  }
}

export async function handleRemoveToken(req: any, res: any) {
  const { preflightHandled, originAllowed } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;
  if (!originAllowed) return res.status(403).json({ error: "CORS origin not allowed." });

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  try {
    const tokenStr = extractBearerOrBodyToken(req);
    const authUser = tokenStr ? await verifyFirebaseIdTokenStrict(tokenStr) : null;
    if (!authUser || !authUser.uid) {
      return res.status(401).json({ error: "Unauthorized: Missing, invalid, or expired Firebase ID token." });
    }

    const rate = checkRateLimit(`remove-token:${authUser.uid}:${getClientIp(req)}`, 30, 60_000);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({ error: "Too many token removal requests." });
    }

    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const { userId, token } = body;

    if (userId && typeof userId === "string" && userId.trim() !== authUser.uid) {
      return res.status(403).json({ error: "Forbidden: Cannot remove FCM tokens for another user." });
    }

    const cleanToken = typeof token === "string" ? token.trim() : "";
    if (cleanToken && cleanToken.length > 4096) {
      return res.status(400).json({ error: "Invalid token parameter." });
    }

    const oauth = await getGoogleOAuthAccessToken();
    if (!oauth) {
      return res.status(200).json({ ok: true, removed: false });
    }

    const candidateDbIds = getCandidateDatabaseIds(req);
    const targetUserId = authUser.uid;

    for (const dbId of candidateDbIds) {
      const userDocUrl = `https://firestore.googleapis.com/v1/projects/${oauth.projectId}/databases/${encodeURIComponent(
        dbId
      )}/documents/users/${encodeURIComponent(targetUserId)}`;
      const secDocUrl = `${userDocUrl}/security/tokens`;

      for (const docUrl of [secDocUrl, userDocUrl]) {
        const docRes = await fetch(docUrl, {
          headers: { Authorization: `Bearer ${oauth.token}` },
        }).catch(() => null);
        if (!docRes || !docRes.ok) continue;

        const docJson = await docRes.json().catch(() => ({}));
        const fields = docJson.fields || {};
        const existingArr = extractRestStrArray(fields.fcmTokens);
        const currentPush = String(fields.pushToken?.stringValue || "").trim();

        const nextArr = cleanToken ? existingArr.filter((t) => t !== cleanToken) : [];
        const updatePaths = ["fcmTokens"];
        const patchFields: Record<string, any> = {
          fcmTokens: {
            arrayValue: {
              values: nextArr.map((t) => ({ stringValue: t })),
            },
          },
        };
        if (!cleanToken || currentPush === cleanToken) {
          patchFields.pushToken = { stringValue: nextArr[nextArr.length - 1] || "" };
          updatePaths.push("pushToken");
        }

        const maskQuery = updatePaths.map((p) => `updateMask.fieldPaths=${encodeURIComponent(p)}`).join("&");
        await fetch(`${docUrl}?${maskQuery}`, {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${oauth.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ fields: patchFields }),
        }).catch(() => {});
      }
    }

    return res.status(200).json({ ok: true, removed: true });
  } catch (err: any) {
    console.error("[RemoveToken Handler Error]:", err);
    return res.status(500).json({ error: sanitizeServerError(err, "Failed to remove push token") });
  }
}

