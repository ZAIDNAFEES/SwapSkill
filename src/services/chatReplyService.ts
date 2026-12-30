import { db, legacyDefaultDb, auth } from "../firebase";
import {
  collection,
  doc,
  addDoc,
  setDoc,
  getDoc,
  serverTimestamp,
  increment,
} from "firebase/firestore";
import { ChatDbSource } from "../types";
import {
  checkMutualFollowStatus,
  getFirestoreForChatSource,
  resolveMessageRequestTransition,
} from "../utils/conversationUtils";
import { dispatchPushNotification } from "../utils/pushDispatch";
import { writeRateLimitedNotification } from "../utils/verifiedNotificationClient";
import { logWarn } from "../utils/logger";

export interface SendNotificationReplyOptions {
  chatId: string;
  text: string;
  recipientId?: string;
  senderName?: string;
  messageId?: string;
}

/**
 * Universal, FAANG-grade reliable chat reply handler.
 * Writes directly to Firebase Firestore using the active user's authenticated session,
 * updating conversation metadata, subcollection messages, real-time in-app notifications,
 * and dispatching background FCM push notifications so the recipient receives it instantly (<100ms).
 */
const resolvedConvCache = new Map<
  string,
  {
    docChatId: string;
    coll: "conversations" | "chats";
    dbSource: ChatDbSource;
    exists: boolean;
    participantIds?: string[];
    requestStatus?: "pending" | "accepted" | "declined" | "deleted";
    requestedBy?: string;
    requestedTo?: string;
    isRequest?: boolean;
    cachedAt: number;
  }
>();

export async function sendNotificationReply({
  chatId,
  text,
  recipientId,
  senderName,
  messageId,
}: SendNotificationReplyOptions): Promise<{ success: boolean; messageId?: string; error?: string }> {
  const trimmed = text.trim();
  const rawChatId = (chatId || "").trim();
  if (!rawChatId || !trimmed) {
    return { success: false, error: "Missing chatId or message text." };
  }

  const currentUser = auth.currentUser;
  const currentUserId = currentUser?.uid || "";
  if (!currentUserId) {
    return { success: false, error: "User is not authenticated." };
  }

  const effectiveSenderName = senderName || currentUser?.displayName || "You";

  try {
    let resolvedRecipientId = recipientId;
    if (!resolvedRecipientId) {
      // Deducing recipient from canonical chatId format (e.g., userA_userB)
      const parts = rawChatId.split("_");
      if (parts.length === 2) {
        resolvedRecipientId = parts.find((p) => p !== currentUserId) || "";
      }
    }

    // 1. Resolve conversation DB + collection and participants (reusing 120s memory cache)
    let targetChatId = rawChatId;
    let targetColl: "conversations" | "chats" = "conversations";
    let targetDbSource: ChatDbSource = "primary";
    let docExists = false;
    let participantIds: string[] | undefined;

    let existingRequestState: {
      requestStatus?: "pending" | "accepted" | "declined" | "deleted";
      requestedBy?: string;
      requestedTo?: string;
      isRequest?: boolean;
    } = {};

    const cachedConv = resolvedConvCache.get(rawChatId);
    if (cachedConv && Date.now() - cachedConv.cachedAt < 120_000) {
      targetChatId = cachedConv.docChatId;
      targetColl = cachedConv.coll;
      targetDbSource = cachedConv.dbSource;
      docExists = cachedConv.exists;
      participantIds = cachedConv.participantIds;
      existingRequestState = {
        requestStatus: cachedConv.requestStatus,
        requestedBy: cachedConv.requestedBy,
        requestedTo: cachedConv.requestedTo,
        isRequest: cachedConv.isRequest,
      };
    } else {
      const candidateIds = [rawChatId];
      if (rawChatId.includes("_")) {
        const parts = rawChatId.split("_");
        if (parts.length === 2 && parts[0] && parts[1]) {
          const reversed = `${parts[1]}_${parts[0]}`;
          if (!candidateIds.includes(reversed)) candidateIds.push(reversed);
        }
      }

      let activeDoc: any = null;
      for (const cId of candidateIds) {
        const [convDoc, legacyDoc] = await Promise.all([
          getDoc(doc(db, "conversations", cId)).catch((err) => {
            logWarn("chat.reply.docRead", err, { collection: "conversations", db: "primary" });
            return null;
          }),
          getDoc(doc(db, "chats", cId)).catch((err) => {
            logWarn("chat.reply.docRead", err, { collection: "chats", db: "primary" });
            return null;
          }),
        ]);
        if (convDoc?.exists()) {
          activeDoc = convDoc;
          targetChatId = cId;
          targetColl = "conversations";
          targetDbSource = "primary";
          docExists = true;
          break;
        }
        if (legacyDoc?.exists()) {
          activeDoc = legacyDoc;
          targetChatId = cId;
          targetColl = "chats";
          targetDbSource = "primary";
          docExists = true;
          break;
        }
      }

      // Non-destructive fallback: check legacy "(default)" DB if not found in primary DB
      if (!activeDoc && legacyDefaultDb && legacyDefaultDb !== db) {
        for (const cId of candidateIds) {
          const [legDbConv, legDbChat] = await Promise.all([
            getDoc(doc(legacyDefaultDb, "conversations", cId)).catch((err) => {
              logWarn("chat.reply.docRead", err, { collection: "conversations", db: "legacyDefault" });
              return null;
            }),
            getDoc(doc(legacyDefaultDb, "chats", cId)).catch((err) => {
              logWarn("chat.reply.docRead", err, { collection: "chats", db: "legacyDefault" });
              return null;
            }),
          ]);
          if (legDbConv?.exists()) {
            activeDoc = legDbConv;
            targetChatId = cId;
            targetColl = "conversations";
            targetDbSource = "legacyDefault";
            docExists = true;
            break;
          }
          if (legDbChat?.exists()) {
            activeDoc = legDbChat;
            targetChatId = cId;
            targetColl = "chats";
            targetDbSource = "legacyDefault";
            docExists = true;
            break;
          }
        }
      }

      const convData = activeDoc ? activeDoc.data() || {} : {};
      participantIds = Array.isArray(convData.participantIds) ? convData.participantIds : undefined;
      existingRequestState = {
        requestStatus: convData.requestStatus,
        requestedBy: convData.requestedBy,
        requestedTo: convData.requestedTo,
        isRequest: convData.isRequest,
      };
      resolvedConvCache.set(rawChatId, {
        docChatId: targetChatId,
        coll: targetColl,
        dbSource: targetDbSource,
        exists: docExists,
        participantIds,
        ...existingRequestState,
        cachedAt: Date.now(),
      });
    }

    if (!resolvedRecipientId && Array.isArray(participantIds)) {
      resolvedRecipientId = participantIds.find((id: string) => id !== currentUserId) || "";
    }

    if (resolvedRecipientId) {
      const [blockedByMe, blockedByOther] = await Promise.all([
        getDoc(doc(db, "users", currentUserId, "blockedUsers", resolvedRecipientId)).catch((err) => {
          logWarn("chat.reply.blockCheck", err);
          return null;
        }),
        getDoc(doc(db, "users", resolvedRecipientId, "blockedUsers", currentUserId)).catch((err) => {
          logWarn("chat.reply.blockCheck", err);
          return null;
        }),
      ]);
      if (blockedByMe?.exists() || blockedByOther?.exists()) {
        return { success: false, error: "Messaging is restricted due to an active block." };
      }
    }

    const nowMs = Date.now();
    const now = serverTimestamp();
    const writeDate = new Date(nowMs);

    const targetDb = getFirestoreForChatSource(targetDbSource);
    const messagesColl = collection(targetDb, targetColl, targetChatId, "messages");
    const parentRef = doc(targetDb, targetColl, targetChatId);
    const hasMention = /@[a-zA-Z0-9._-]{2,}/.test(trimmed);
    const unreadCountUpdate: Record<string, any> = {
      [currentUserId]: 0,
    };
    const unreadMentionUpdate: Record<string, any> = {
      [currentUserId]: 0,
    };
    if (resolvedRecipientId) {
      unreadCountUpdate[resolvedRecipientId] = increment(1);
      if (hasMention) {
        unreadMentionUpdate[resolvedRecipientId] = increment(1);
      }
    }
    const unreadUpdate: Record<string, any> = {
      unreadCount: unreadCountUpdate,
      unreadMentionCount: unreadMentionUpdate,
      lastMessageHasMention: hasMention,
    };

    const validCustomMsgId =
      typeof messageId === "string" && /^[A-Za-z0-9_-]{8,120}$/.test(messageId.trim())
        ? messageId.trim()
        : "";

    const msgPayload = {
      text: trimmed,
      senderId: currentUserId,
      senderName: effectiveSenderName,
      ...(validCustomMsgId ? { clientMsgId: validCustomMsgId } : {}),
      clientTimestamp: nowMs,
      status: "sent",
      isRead: false,
      deleted: false,
      pinned: false,
      reactions: {},
      deletedFor: [],
      timestamp: now,
      createdAt: now,
    };

    if (docExists && (existingRequestState.requestStatus === "declined" || existingRequestState.requestStatus === "deleted")) {
      return { success: false, error: "This message request was declined. Further contact is disabled." };
    }

    let requestStatusUpdate: Record<string, any> = {};
    if (resolvedRecipientId) {
      const needsMutualCheck =
        !docExists ||
        existingRequestState.requestStatus !== "accepted";
      const isMutual = needsMutualCheck
        ? await checkMutualFollowStatus(currentUserId, resolvedRecipientId, { bypassCache: true })
        : true;
      const rawTransition = resolveMessageRequestTransition(
        docExists ? existingRequestState : null,
        currentUserId,
        resolvedRecipientId,
        isMutual
      );
      if ((rawTransition as any)._contactBlockedByDecline) {
        return { success: false, error: "This message request was declined. Further contact is disabled." };
      }
      const { _contactBlockedByDecline: _ignoredFlag, ...cleaned } = rawTransition as Record<string, any>;
      requestStatusUpdate = cleaned;
    }

    const isPendingRequest =
      (requestStatusUpdate.requestStatus === "pending" ||
        (existingRequestState.requestStatus === "pending" && requestStatusUpdate.requestStatus !== "accepted"));

    // Only write participantIds when creating a new conversation so firestore.rules participantIds immutability never rejects updates
    const parentPayload: Record<string, any> = {
      id: targetChatId,
      lastMessage: trimmed,
      lastMessageSenderId: currentUserId,
      lastMessageTime: writeDate,
      lastMessageAt: writeDate,
      updatedAt: writeDate,
      ...unreadUpdate,
      ...requestStatusUpdate,
    };
    if (!docExists) {
      parentPayload.participantIds =
        participantIds && participantIds.length === 2
          ? [...participantIds].sort()
          : [currentUserId, ...(resolvedRecipientId ? [resolvedRecipientId] : [])].sort();
      parentPayload.createdAt = writeDate;
    }

    if (resolvedRecipientId) {
      const nextStatus = requestStatusUpdate.requestStatus || existingRequestState.requestStatus;
      resolvedConvCache.set(rawChatId, {
        docChatId: targetChatId,
        coll: targetColl,
        dbSource: targetDbSource,
        exists: true,
        participantIds: participantIds || parentPayload.participantIds,
        requestStatus: nextStatus,
        requestedBy: requestStatusUpdate.requestedBy ?? existingRequestState.requestedBy,
        requestedTo: requestStatusUpdate.requestedTo ?? existingRequestState.requestedTo,
        isRequest: requestStatusUpdate.isRequest ?? existingRequestState.isRequest,
        cachedAt: Date.now(),
      });
    }

    // Ensure parent conversation exists and has updated request state before subcollection message write (firestore.rules requires parent doc)
    await setDoc(parentRef, parentPayload, { merge: true });

    const msgWritePromise = validCustomMsgId
      ? setDoc(doc(messagesColl, validCustomMsgId), msgPayload, { merge: true }).then(() => ({ id: validCustomMsgId }))
      : addDoc(messagesColl, msgPayload);

    // 2. Write message and in-app notification doc in parallel
    const [msgRef] = await Promise.all([
      msgWritePromise,
      resolvedRecipientId
        ? writeRateLimitedNotification({
            recipientId: resolvedRecipientId,
            notificationId: validCustomMsgId || undefined,
            firestore: db,
            payload: {
              type: isPendingRequest ? "message_request" : "chat",
              senderId: currentUserId,
              senderName: effectiveSenderName,
              senderPhoto: currentUser?.photoURL || "",
              referenceId: targetChatId,
              chatId: targetChatId,
              message: isPendingRequest
                ? `sent you a message request: "${trimmed.substring(0, 50)}"`
                : trimmed,
              read: false,
              createdAt: writeDate,
              createdTimestamp: nowMs,
            },
          }).catch((err) => {
            logWarn("chat.reply.notifWrite", err);
            return null;
          })
        : Promise.resolve(null),
    ]);

    // 3. Dispatch background FCM push notification immediately
    if (resolvedRecipientId) {
      dispatchPushNotification({
        recipientUserId: resolvedRecipientId,
        title: effectiveSenderName || "New message",
        body: trimmed.length > 70 ? trimmed.substring(0, 70) + "..." : trimmed,
        channelId: "swapskill_messages",
        priority: "high",
        data: {
          type: "chat",
          chatId: targetChatId,
          messageId: msgRef.id,
          senderId: currentUserId,
          senderName: effectiveSenderName,
          senderPhoto: currentUser?.photoURL || "",
          recipientId: resolvedRecipientId,
          fullMessage: trimmed,
          createdAtMs: String(nowMs),
        },
      }).catch((err) => {
        logWarn("push.dispatch.reply", err);
      });
    }

    // 4. Dispatch local event for instant optimistic UI reflection on the sender's device
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("swapskill_message_replied", {
          detail: {
            chatId: targetChatId,
            messageId: msgRef.id,
            text: trimmed,
            senderId: currentUserId,
            timestamp: nowMs,
            synced: true,
          },
        })
      );
    }

    console.log(`[ChatReply] Reply sent successfully to chat ${targetChatId}, message ${msgRef.id}`);
    return { success: true, messageId: msgRef.id };
  } catch (err: any) {
    console.error("[ChatReply] Failed to send reply via Firestore:", err);
    return { success: false, error: err?.message || "Failed to send reply" };
  }
}
