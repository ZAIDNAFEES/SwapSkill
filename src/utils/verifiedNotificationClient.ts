import {
  collection,
  doc,
  runTransaction,
  serverTimestamp,
  type Firestore,
} from "firebase/firestore";
import { auth, db as defaultDb } from "../firebase";

const RATE_WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 15;

/**
 * Atomically writes a recipient notification alongside the sender's per-recipient
 * server-clock rate-limit document (`users/{recipientId}/notifLimits/{senderId}`).
 * Required by Firestore Security Rules to enforce verified-event + 15/min rate limits.
 */
export async function writeRateLimitedNotification(params: {
  recipientId: string;
  notificationId?: string;
  payload: Record<string, any>;
  firestore?: Firestore;
}): Promise<string | null> {
  const { recipientId, notificationId, payload, firestore = defaultDb } = params;
  const senderUid = auth.currentUser?.uid || String(payload?.senderId || "").trim();
  if (!recipientId || !senderUid) return null;

  const notifRef = notificationId
    ? doc(firestore, "users", recipientId, "notifications", notificationId)
    : doc(collection(firestore, "users", recipientId, "notifications"));

  if (senderUid === recipientId) {
    await runTransaction(firestore, async (tx) => {
      tx.set(notifRef, payload);
    });
    return notifRef.id;
  }

  const limitRef = doc(firestore, "users", recipientId, "notifLimits", senderUid);
  await runTransaction(firestore, async (tx) => {
    const limitSnap = await tx.get(limitRef);
    const nowMs = Date.now();
    if (!limitSnap.exists()) {
      tx.set(limitRef, {
        senderId: senderUid,
        windowStart: serverTimestamp(),
        lastSentAt: serverTimestamp(),
        count: 1,
      });
    } else {
      const d = limitSnap.data() || {};
      const winStart = d.windowStart;
      const winStartMs =
        typeof winStart?.toMillis === "function"
          ? winStart.toMillis()
          : typeof winStart?.seconds === "number"
            ? winStart.seconds * 1000
            : 0;
      const windowExpired = winStartMs > 0 && nowMs - winStartMs >= RATE_WINDOW_MS;
      const prevCount = typeof d.count === "number" ? d.count : 0;

      if (windowExpired) {
        tx.update(limitRef, {
          senderId: senderUid,
          windowStart: serverTimestamp(),
          lastSentAt: serverTimestamp(),
          count: 1,
        });
      } else {
        if (prevCount >= MAX_PER_WINDOW) {
          throw new Error("Notification rate limit exceeded.");
        }
        tx.update(limitRef, {
          senderId: senderUid,
          windowStart: winStart ?? serverTimestamp(),
          lastSentAt: serverTimestamp(),
          count: prevCount + 1,
        });
      }
    }

    tx.set(notifRef, payload);
  });

  return notifRef.id;
}
