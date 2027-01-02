import { initializeApp, getApps, getApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { getStorage } from "firebase-admin/storage";
import * as functionsV1 from "firebase-functions/v1";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";
import {
  CAMPUS_DB_ID,
  DEFAULT_STORAGE_BUCKET,
  PRIMARY_DB_ID,
  isValidCleanupUid,
  runFullUserDeletionCleanup,
} from "./userDeletionCleanup";

const app = getApps().length ? getApp() : initializeApp();

const ONLINE_WINDOW_MS = 120_000;
const AUTH_DELETE_MAX_RETRY_AGE_MS = 24 * 60 * 60 * 1000;

function extractTimestampMs(val: any): number {
  if (!val) return 0;
  if (typeof val === "number") return val < 1e11 ? val * 1000 : val;
  if (typeof val.toMillis === "function") return val.toMillis();
  if (typeof val.seconds === "number") return val.seconds * 1000;
  return 0;
}

function isCallLogPayload(msgData: FirebaseFirestore.DocumentData): boolean {
  const txt = typeof msgData.text === "string" ? msgData.text.toLowerCase() : "";
  return Boolean(
    msgData.type === "call_log" ||
      msgData.callType ||
      txt.includes("missed voice call") ||
      txt.includes("missed video call")
  );
}

function buildMessagePreviewText(msgData: FirebaseFirestore.DocumentData): {
  previewText: string;
  fullText: string;
} {
  const rawText = typeof msgData.text === "string" ? msgData.text.trim() : "";
  if (rawText) {
    return {
      previewText: rawText,
      fullText: rawText.slice(0, 500),
    };
  }
  const isVideo = Boolean(msgData.videoUrl || msgData.mediaType === "video");
  if (msgData.isViewOnce) {
    const isReplay = msgData.viewMode === "allow_replay";
    const text = isReplay
      ? isVideo
        ? "Sent a replayable video 🎥"
        : "Sent a replayable photo 📷"
      : isVideo
        ? "Sent a view once video 🎥"
        : "Sent a view once photo 📷";
    return { previewText: text, fullText: "" };
  }
  if (msgData.videoUrl) return { previewText: "Sent a video 🎥", fullText: "" };
  if (msgData.imageUrl) return { previewText: "Sent a photo 📷", fullText: "" };
  if (msgData.audioUrl) return { previewText: "Sent a voice note 🎙️", fullText: "" };
  if (msgData.fileUrl) {
    return {
      previewText: `Sent a file 📎: ${msgData.fileName || "document"}`,
      fullText: "",
    };
  }
  return { previewText: "Sent you a message", fullText: "" };
}

async function getRecipientFcmTokens(
  primaryDb: FirebaseFirestore.Firestore,
  chatDb: FirebaseFirestore.Firestore,
  recipientId: string
): Promise<string[]> {
  const tokenSet = new Set<string>();
  const reads: Array<Promise<FirebaseFirestore.DocumentSnapshot | null>> = [
    primaryDb.doc(`users/${recipientId}/security/tokens`).get().catch(() => null),
    primaryDb.doc(`users/${recipientId}`).get().catch(() => null),
  ];
  if (chatDb !== primaryDb) {
    reads.push(
      chatDb.doc(`users/${recipientId}/security/tokens`).get().catch(() => null),
      chatDb.doc(`users/${recipientId}`).get().catch(() => null)
    );
  }
  const snaps = await Promise.all(reads);

  const collect = (data: FirebaseFirestore.DocumentData | undefined) => {
    if (!data) return;
    if (typeof data.pushToken === "string" && data.pushToken.trim().length > 10) {
      tokenSet.add(data.pushToken.trim());
    }
    if (Array.isArray(data.fcmTokens)) {
      for (const t of data.fcmTokens) {
        if (typeof t === "string" && t.trim().length > 10) {
          tokenSet.add(t.trim());
        }
      }
    }
  };

  for (const snap of snaps) {
    collect(snap?.data());
  }
  return Array.from(tokenSet);
}

async function isPairBlocked(
  primaryDb: FirebaseFirestore.Firestore,
  uidA: string,
  uidB: string
): Promise<boolean> {
  const [aBlockedB, bBlockedA] = await Promise.all([
    primaryDb.doc(`users/${uidA}/blockedUsers/${uidB}`).get().catch(() => null),
    primaryDb.doc(`users/${uidB}/blockedUsers/${uidA}`).get().catch(() => null),
  ]);
  return Boolean(aBlockedB?.exists || bBlockedA?.exists);
}

async function handleMessageCreated(
  databaseId: string,
  collectionName: "conversations" | "chats",
  chatId: string,
  msgId: string,
  msgData: FirebaseFirestore.DocumentData | undefined
): Promise<void> {
  if (!msgData || msgData.deleted || msgData.isDeleted) return;

  const senderId = String(msgData.senderId || "").trim();
  if (!senderId) return;

  const primaryDb = PRIMARY_DB_ID === "(default)" ? getFirestore(app) : getFirestore(app, PRIMARY_DB_ID);
  const chatDb =
    databaseId === PRIMARY_DB_ID ? primaryDb : getFirestore(app, databaseId);

  const parentRef = chatDb.doc(`${collectionName}/${chatId}`);
  const msgRef = chatDb.doc(`${collectionName}/${chatId}/messages/${msgId}`);

  const parentSnap = await parentRef.get().catch(() => null);
  const parentData = parentSnap?.data();
  const participantIds = Array.isArray(parentData?.participantIds)
    ? (parentData.participantIds as string[])
    : [];

  let recipientId = participantIds.find((id) => id && id !== senderId) || "";
  if (!recipientId && chatId.includes("_")) {
    const parts = chatId.split("_");
    if (parts.length === 2) {
      recipientId = parts[0] === senderId ? parts[1] : parts[0];
    }
  }
  if (!recipientId || recipientId === senderId) return;

  if (parentData?.requestStatus === "declined" || parentData?.requestStatus === "deleted") {
    return;
  }

  // Skip notification, push, and delivery receipt if either user blocked the other
  if (await isPairBlocked(primaryDb, senderId, recipientId)) {
    return;
  }

  const createdAtMs =
    extractTimestampMs(msgData.createdAt) ||
    extractTimestampMs(msgData.clientTimestamp) ||
    Date.now();
  const isReq =
    parentData?.requestStatus === "pending" ||
    (Boolean(parentData?.isRequest) && parentData?.requestStatus !== "accepted");

  let pushDelivered = false;
  let recipientOnline = false;

  // Skip activity notification & push for inline call logs
  if (!isCallLogPayload(msgData)) {
    const senderSnap = await primaryDb.doc(`users/${senderId}`).get().catch(() => null);
    const senderData = senderSnap?.data();
    const senderName =
      (typeof msgData.senderName === "string" && msgData.senderName.trim()) ||
      (typeof senderData?.fullName === "string" && senderData.fullName.trim()) ||
      (typeof senderData?.username === "string" && senderData.username.trim()) ||
      "Someone";
    const senderPhoto =
      (typeof msgData.senderPhoto === "string" && msgData.senderPhoto.trim()) ||
      (typeof senderData?.photoURL === "string" && senderData.photoURL.trim()) ||
      "";

    const { previewText, fullText } = buildMessagePreviewText(msgData);
    const notifMessage = isReq
      ? `sent you a message request: "${previewText.slice(0, 50)}"`
      : previewText;
    const notifType = isReq ? "message_request" : "chat";

    // Deduplicate notification + push deterministically using messageId as document ID
    const dedupeKey =
      (typeof msgData.clientMsgId === "string" && msgData.clientMsgId.trim()) || msgId;
    const notifDocRef = primaryDb.doc(`users/${recipientId}/notifications/${dedupeKey}`);
    let isFirstCreation = true;
    try {
      await notifDocRef.create({
        type: notifType,
        isRequest: isReq,
        requestStatus: isReq ? "pending" : "accepted",
        senderId,
        senderName,
        senderPhoto,
        referenceId: chatId,
        chatId,
        messageId: msgId,
        message: notifMessage,
        read: false,
        createdAt: FieldValue.serverTimestamp(),
        createdTimestamp: createdAtMs,
      });
    } catch (err: any) {
      if (err?.code === 6 || err?.code === "already-exists" || /already exists/i.test(String(err?.message || ""))) {
        isFirstCreation = false;
      } else {
        console.warn("Could not write notification doc:", err);
      }
    }

    if (isFirstCreation) {
      const tokens = await getRecipientFcmTokens(primaryDb, chatDb, recipientId);
      if (tokens.length > 0) {
        const pushBody = isReq ? notifMessage : previewText.slice(0, 70);
        const fcmData: Record<string, string> = {
          type: notifType,
          isRequest: isReq ? "true" : "false",
          requestStatus: isReq ? "pending" : "accepted",
          chatId,
          messageId: msgId,
          senderId,
          senderName,
          senderPhoto,
          recipientId,
          createdAtMs: String(createdAtMs),
          ...(fullText ? { fullMessage: fullText } : {}),
        };

        const response = await getMessaging(app)
          .sendEachForMulticast({
            tokens,
            notification: {
              title: senderName,
              body: pushBody,
            },
            data: fcmData,
            android: {
              priority: "high",
              ttl: 2419_200_000,
              notification: {
                channelId: "swapskill_messages",
                tag: `chat_${chatId}`,
                sound: "default",
              },
            },
          })
          .catch((err) => {
            console.warn("FCM chat push failed:", err);
            return null;
          });

        if (response && response.responses.some((r) => r.success)) {
          pushDelivered = true;
        }
      }
    }
  }

  // Upgrade "sent" -> "delivered" when FCM succeeded or recipient presence is online
  if (!msgData.isRead && msgData.status !== "seen" && msgData.status !== "delivered") {
    if (!pushDelivered) {
      const presenceSnap = await primaryDb.doc(`userPresence/${recipientId}`).get().catch(() => null);
      if (presenceSnap?.exists) {
        const pData = presenceSnap.data();
        const lastSeenMs = extractTimestampMs(pData?.lastSeen);
        recipientOnline =
          pData?.status === "online" &&
          (lastSeenMs === 0 || Date.now() - lastSeenMs < ONLINE_WINDOW_MS);
      }
    }

    if (pushDelivered || recipientOnline) {
      await chatDb.runTransaction(async (tx) => {
        const latestMsg = await tx.get(msgRef);
        if (!latestMsg.exists) return;
        const latestData = latestMsg.data();
        if (!latestData || latestData.isRead || latestData.status === "seen" || latestData.status === "delivered") {
          return;
        }

        tx.update(msgRef, {
          status: "delivered",
          deliveredAt: FieldValue.serverTimestamp(),
        });

        const latestParent = await tx.get(parentRef);
        if (latestParent.exists) {
          const pData = latestParent.data();
          if (
            pData &&
            pData.lastMessageSenderId === senderId &&
            (!pData.lastMessageStatus || pData.lastMessageStatus === "sent")
          ) {
            tx.update(parentRef, { lastMessageStatus: "delivered" });
          }
        }
      });
    }
  }
}

export const onConversationMessageCreated = onDocumentCreated(
  {
    document: "conversations/{chatId}/messages/{msgId}",
    database: PRIMARY_DB_ID,
    region: "us-central1",
  },
  async (event) => {
    const { chatId, msgId } = event.params;
    await handleMessageCreated(
      PRIMARY_DB_ID,
      "conversations",
      chatId,
      msgId,
      event.data?.data()
    );
  }
);

export const onLegacyChatMessageCreated = onDocumentCreated(
  {
    document: "chats/{chatId}/messages/{msgId}",
    database: PRIMARY_DB_ID,
    region: "us-central1",
  },
  async (event) => {
    const { chatId, msgId } = event.params;
    await handleMessageCreated(
      PRIMARY_DB_ID,
      "chats",
      chatId,
      msgId,
      event.data?.data()
    );
  }
);

const RETENTION_MS = 180 * 24 * 60 * 60 * 1000;
const RESOLVED_REPORT_STATUSES = new Set(["resolved", "closed", "dismissed"]);

function retentionEpochMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 0 && value < 1e11 ? value * 1000 : value;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value && typeof value === "object") {
    const v = value as any;
    if (typeof v.toMillis === "function") return v.toMillis();
    if (typeof v.seconds === "number") return v.seconds * 1000;
  }
  return null;
}

export const scheduledRetentionCleanup = onSchedule(
  {
    schedule: "every 24 hours",
    region: "us-central1",
    timeZone: "Etc/UTC",
  },
  async () => {
    const cutoffMs = Date.now() - RETENTION_MS;
    const dbs = [PRIMARY_DB_ID === "(default)" ? getFirestore(app) : getFirestore(app, PRIMARY_DB_ID)];

    for (const db of dbs) {
      const loginSnap = await db.collection("loginLogs").get().catch(() => null);
      if (loginSnap) {
        let batch = db.batch();
        let ops = 0;
        for (const docSnap of loginSnap.docs) {
          const d = docSnap.data() || {};
          const tsMs = retentionEpochMs(d.timestamp) ?? retentionEpochMs(d.createdAt);
          if (tsMs !== null && tsMs <= cutoffMs) {
            batch.delete(docSnap.ref);
            ops++;
            if (ops >= 400) {
              await batch.commit();
              batch = db.batch();
              ops = 0;
            }
          }
        }
        if (ops > 0) await batch.commit();
      }

      const reportsSnap = await db.collection("reports").get().catch(() => null);
      if (reportsSnap) {
        let batch = db.batch();
        let ops = 0;
        for (const docSnap of reportsSnap.docs) {
          const d = docSnap.data() || {};
          const status = String(d.status || "open").trim().toLowerCase();
          if (!RESOLVED_REPORT_STATUSES.has(status)) continue;
          const resolvedMs = retentionEpochMs(d.resolvedAt);
          if (resolvedMs !== null && resolvedMs <= cutoffMs) {
            batch.delete(docSnap.ref);
            ops++;
            if (ops >= 400) {
              await batch.commit();
              batch = db.batch();
              ops = 0;
            }
          }
        }
        if (ops > 0) await batch.commit();
      }
    }
  }
);

export const onAuthUserDeleted = functionsV1
  .runWith({
    failurePolicy: true,
    timeoutSeconds: 540,
    memory: "512MB",
  })
  .region("us-central1")
  .auth.user()
  .onDelete(async (user, context) => {
    const uid = String(user?.uid || "").trim();
    if (!isValidCleanupUid(uid)) {
      console.warn("[onAuthUserDeleted] Ignoring invalid uid");
      return;
    }

    const eventTimestampMs = Date.parse(String(context?.timestamp || ""));
    if (
      Number.isFinite(eventTimestampMs) &&
      Date.now() - eventTimestampMs > AUTH_DELETE_MAX_RETRY_AGE_MS
    ) {
      console.warn("[onAuthUserDeleted] Dropping expired retry event", {
        uid,
        eventAgeMs: Date.now() - eventTimestampMs,
      });
      return;
    }

    const result = await runFullUserDeletionCleanup(uid, {
      databases: [
        {
          databaseId: PRIMARY_DB_ID,
          db: PRIMARY_DB_ID === "(default)" ? getFirestore(app) : getFirestore(app, PRIMARY_DB_ID),
        },
      ],
      campusDb: getFirestore(app, CAMPUS_DB_ID),
      campusDatabaseId: CAMPUS_DB_ID,
      storage: getStorage(app),
      bucketName: DEFAULT_STORAGE_BUCKET,
      throwOnError: true,
    });

    console.log("[onAuthUserDeleted] Cleanup completed", {
      uid,
      deletedStorageFiles: result.deletedStorageFiles,
      databases: result.databases,
      campus: result.campus,
    });
  });
