import { onAuthStateChanged, type Unsubscribe as AuthUnsubscribe } from "firebase/auth";
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  type Unsubscribe,
} from "firebase/firestore";
import { auth, db } from "../firebase";
import { logWarn } from "../utils/logger";
import { isVerificationAdminEmail } from "../utils/verificationAdmin";
import { dispatchPushNotification } from "../utils/pushDispatch";
import { writeRateLimitedNotification } from "../utils/verifiedNotificationClient";
import type {
  FaceOffComment,
  FaceOffCommentReply,
  FaceOffCommentReportReason,
} from "../types/faceOff";

export const FACE_OFF_COMMENTS_PAGE_SIZE = 10;
export const FACE_OFF_REPLIES_PAGE_SIZE = 6;
export const FACE_OFF_COMMENT_MAX_LENGTH = 600;
export const FACE_OFF_REPORT_DETAILS_MAX_LENGTH = 300;

export enum CommentOperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
}

export interface CommentAuthorHint {
  fullName?: string | null;
  displayName?: string | null;
  username?: string | null;
  photoUrl?: string | null;
  verified?: boolean;
}

export interface PaginatedCommentsSnapshot {
  comments: FaceOffComment[];
  hasMore: boolean;
}

export interface PaginatedRepliesSnapshot {
  replies: FaceOffCommentReply[];
  hasMore: boolean;
}

export const FACE_OFF_REPORT_REASONS: Array<{
  id: FaceOffCommentReportReason;
  label: string;
}> = [
  { id: "spam", label: "Spam or self-promotion" },
  { id: "harassment", label: "Harassment or abuse" },
  { id: "inappropriate", label: "Inappropriate content" },
  { id: "misinformation", label: "Misleading claim" },
  { id: "other", label: "Other issue" },
];

export function validateFaceOffCommentText(rawText: string): string {
  const normalized = String(rawText || "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!normalized) {
    throw new Error("Please write a comment before posting.");
  }
  if (normalized.length > FACE_OFF_COMMENT_MAX_LENGTH) {
    throw new Error(`Comments must be ${FACE_OFF_COMMENT_MAX_LENGTH} characters or less.`);
  }
  return normalized;
}

export function formatCommentTimeAgo(createdAtMs: number, nowMs = Date.now()): string {
  if (!Number.isFinite(createdAtMs) || createdAtMs <= 0) return "now";
  const diffSec = Math.max(0, Math.floor((nowMs - createdAtMs) / 1000));
  if (diffSec < 45) return "now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  if (diffSec < 604800) return `${Math.floor(diffSec / 86400)}d`;
  if (diffSec < 2592000) return `${Math.floor(diffSec / 604800)}w`;
  return new Date(createdAtMs).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function handleCommentFirestoreError(
  error: unknown,
  operationType: CommentOperationType,
  path: string
): Error {
  const errObj = error as { code?: string; message?: string } | null;
  logWarn("faceOffComments", error, { operationType, path });
  if (errObj?.code === "permission-denied") {
    return new Error("You do not have permission to perform this comment action.");
  }
  if (errObj?.code === "unavailable" || errObj?.code === "deadline-exceeded") {
    return new Error("Network issue while syncing comments. Please try again.");
  }
  if (error instanceof Error && error.message) {
    return error;
  }
  return new Error("Could not complete comment action.");
}

export function subscribeFaceOffCommentsAuth(
  onAuthChange: (uid: string | null) => void
): AuthUnsubscribe {
  if (auth.currentUser?.uid) {
    onAuthChange(auth.currentUser.uid);
  }
  return onAuthStateChanged(auth, (user) => {
    onAuthChange(user?.uid || null);
  });
}

function requireSignedInUser() {
  const user = auth.currentUser;
  if (!user) {
    throw new Error("Please sign in to join the conversation.");
  }
  return user;
}

export type FaceOffCommentNotificationType =
  | "faceoff_comment"
  | "faceoff_comment_reply"
  | "faceoff_comment_like"
  | "faceoff_reply_like";

const dispatchedCommentNotifKeys = new Set<string>();
const LIKE_NOTIF_STORAGE_KEY = "swapskill_sent_comment_like_notifs";

function hasDispatchedLikeNotification(key: string): boolean {
  if (dispatchedCommentNotifKeys.has(key)) return true;
  try {
    if (typeof sessionStorage !== "undefined") {
      const raw = sessionStorage.getItem(LIKE_NOTIF_STORAGE_KEY);
      if (raw) {
        const list = JSON.parse(raw) as string[];
        if (Array.isArray(list) && list.includes(key)) {
          dispatchedCommentNotifKeys.add(key);
          return true;
        }
      }
    }
  } catch (_) {
    // INTENTIONAL: Optional sessionStorage dedupe cache lookup.
  }
  return false;
}

function markDispatchedLikeNotification(key: string): void {
  dispatchedCommentNotifKeys.add(key);
  if (dispatchedCommentNotifKeys.size > 400) {
    const first = dispatchedCommentNotifKeys.values().next().value;
    if (first) dispatchedCommentNotifKeys.delete(first);
  }
  try {
    if (typeof sessionStorage !== "undefined") {
      const raw = sessionStorage.getItem(LIKE_NOTIF_STORAGE_KEY);
      const list = raw ? (JSON.parse(raw) as string[]) : [];
      const next = Array.isArray(list) ? list.filter((x) => x !== key) : [];
      next.push(key);
      sessionStorage.setItem(LIKE_NOTIF_STORAGE_KEY, JSON.stringify(next.slice(-200)));
    }
  } catch (_) {
    // INTENTIONAL: Optional sessionStorage dedupe cache persistence.
  }
}

export function buildNotificationSnippet(raw: string, maxLen = 90): string {
  const cleaned = String(raw || "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…` : cleaned;
}

export function resolveUniqueNotificationRecipients(
  candidateIds: Array<string | undefined | null>,
  actorUid: string
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of candidateIds) {
    const uid = String(raw || "").trim();
    if (!uid || uid === actorUid || seen.has(uid)) continue;
    seen.add(uid);
    out.push(uid);
  }
  return out;
}

async function emitFaceOffCommentNotifications(params: {
  type: FaceOffCommentNotificationType;
  actorUid: string;
  actor: {
    authorName: string;
    authorUsername?: string;
    authorPhoto?: string;
  };
  recipientIds: string[];
  battleId: string;
  commentId: string;
  replyId?: string;
  postTitle?: string;
  snippet?: string;
  getMessageForRecipient: (recipientId: string) => {
    title: string;
    message: string;
    pushBody: string;
  };
}): Promise<void> {
  const uniqueRecipients = resolveUniqueNotificationRecipients(params.recipientIds, params.actorUid);
  if (uniqueRecipients.length === 0) return;

  const isLikeType =
    params.type === "faceoff_comment_like" || params.type === "faceoff_reply_like";
  const nowMs = Date.now();
  const actorTag = params.actor.authorUsername
    ? `@${params.actor.authorUsername}`
    : params.actor.authorName;

  await Promise.all(
    uniqueRecipients.map(async (recipientId) => {
      const likeKey = `${params.type}_${params.actorUid}_${params.battleId}_${params.commentId}_${params.replyId || ""}`;
      if (isLikeType && hasDispatchedLikeNotification(likeKey)) {
        return;
      }

      const deterministicId =
        params.type === "faceoff_comment"
          ? `fo_cmt_${params.battleId}_${params.commentId}`
          : params.type === "faceoff_comment_reply"
          ? `fo_rep_${params.battleId}_${params.commentId}_${params.replyId || nowMs}`
          : params.type === "faceoff_comment_like"
          ? `fo_clike_${params.battleId}_${params.commentId}_${params.actorUid}`
          : `fo_rlike_${params.battleId}_${params.commentId}_${params.replyId || ""}_${params.actorUid}`;

      const copy = params.getMessageForRecipient(recipientId);
      const snippet = buildNotificationSnippet(params.snippet || "");
      const postTitle = buildNotificationSnippet(params.postTitle || "", 60);

      if (isLikeType) {
        markDispatchedLikeNotification(likeKey);
      }

      try {
        await writeRateLimitedNotification({
          recipientId,
          notificationId: deterministicId,
          firestore: db,
          payload: {
            type: params.type,
            senderId: params.actorUid,
            senderName: params.actor.authorName,
            ...(params.actor.authorUsername ? { senderUsername: params.actor.authorUsername } : {}),
            ...(params.actor.authorPhoto ? { senderPhoto: params.actor.authorPhoto } : {}),
            referenceId: params.battleId,
            faceOffBattleId: params.battleId,
            commentId: params.commentId,
            ...(params.replyId ? { replyId: params.replyId } : {}),
            ...(postTitle ? { skillName: postTitle } : {}),
            ...(snippet ? { contextSnippet: snippet } : {}),
            openComments: true,
            title: copy.title.slice(0, 120),
            message: copy.message.slice(0, 220),
            data: {
              type: params.type,
              faceOffBattleId: params.battleId,
              commentId: params.commentId,
              ...(params.replyId ? { replyId: params.replyId } : {}),
              senderUsername: params.actor.authorUsername || "",
              ...(snippet ? { contextSnippet: snippet } : {}),
              ...(postTitle ? { postTitle } : {}),
              openComments: true,
            },
            read: false,
            createdAt: serverTimestamp(),
            createdAtMs: nowMs,
          },
        });
      } catch (err) {
        // Note: For deterministic like IDs across reloads, if the recipient still has the exact same unread/read
        // notification doc, Firestore rejects update by non-owner — which prevents duplicate alerts cleanly.
        logWarn("faceOffComments.notification.write", err, {
          type: params.type,
          recipientId,
          deterministicId,
        });
        if (isLikeType) return;
      }

      dispatchPushNotification({
        recipientUserId: recipientId,
        title: `${params.actor.authorName} (${actorTag})`.slice(0, 100),
        body: copy.pushBody.slice(0, 200),
        channelId: "swapskill_general",
        priority: "high",
        data: {
          type: params.type,
          faceOffBattleId: params.battleId,
          commentId: params.commentId,
          ...(params.replyId ? { replyId: params.replyId } : {}),
          openComments: "true",
          senderId: params.actorUid,
          senderName: params.actor.authorName,
          senderUsername: params.actor.authorUsername || "",
          senderPhoto: params.actor.authorPhoto || "",
          contextSnippet: snippet,
          createdAtMs: String(nowMs),
        },
      }).catch((err) => {
        logWarn("faceOffComments.notification.push", err, { type: params.type, recipientId });
      });
    })
  );
}

async function resolveCommentAuthor(
  uid: string,
  hint?: CommentAuthorHint
): Promise<{
  authorName: string;
  authorUsername?: string;
  authorPhoto?: string;
  authorVerified?: boolean;
}> {
  let authorName = (hint?.fullName || hint?.displayName || "").trim();
  let authorUsername = (hint?.username || "").trim().replace(/^@+/, "");
  let authorPhoto = (hint?.photoUrl || "").trim();
  let authorVerified = Boolean(hint?.verified);

  if (!authorName || !authorPhoto) {
    try {
      const userSnap = await getDoc(doc(db, "users", uid));
      if (userSnap.exists()) {
        const d = userSnap.data() as Record<string, unknown>;
        if (!authorName) {
          authorName = String(d.fullName || d.displayName || "").trim();
        }
        if (!authorUsername) {
          authorUsername = String(d.username || "").trim().replace(/^@+/, "");
        }
        if (!authorPhoto) {
          authorPhoto = String(d.photoUrl || d.avatarUrl || "").trim();
        }
        if (!authorVerified) {
          authorVerified = d.verified === true || d.verificationStatus === "approved";
        }
      }
    } catch (err) {
      logWarn("faceOffComments.resolveAuthor", err, { path: `users/${uid}` });
    }
  }

  if (!authorName && auth.currentUser?.uid === uid) {
    authorName = String(auth.currentUser.displayName || "").trim();
  }
  if (!authorPhoto && auth.currentUser?.uid === uid) {
    authorPhoto = String(auth.currentUser.photoURL || "").trim();
  }

  const safeAuthorName =
    (authorName || (authorUsername ? `@${authorUsername}` : "SwapSkill Member"))
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "SwapSkill Member";
  const safeUsername = authorUsername.replace(/\s+/g, "").slice(0, 60);
  const safePhoto =
    authorPhoto && /^https?:\/\//i.test(authorPhoto) && authorPhoto.length <= 1000
      ? authorPhoto
      : undefined;

  return {
    authorName: safeAuthorName,
    ...(safeUsername ? { authorUsername: safeUsername } : {}),
    ...(safePhoto ? { authorPhoto: safePhoto } : {}),
    ...(authorVerified ? { authorVerified: true } : {}),
  };
}

function mapCommentDoc(id: string, battleId: string, data: Record<string, unknown>): FaceOffComment {
  return {
    id,
    battleId: String(data.battleId || battleId),
    authorId: String(data.authorId || ""),
    authorName: String(data.authorName || "Member"),
    authorUsername: data.authorUsername ? String(data.authorUsername) : undefined,
    authorPhoto: data.authorPhoto ? String(data.authorPhoto) : undefined,
    authorVerified: Boolean(data.authorVerified),
    text: String(data.text || ""),
    likesCount: Math.max(0, Math.floor(Number(data.likesCount || 0))),
    replyCount: Math.max(0, Math.floor(Number(data.replyCount || 0))),
    createdAtMs: Number(data.createdAtMs || 0),
    updatedAtMs: Number(data.updatedAtMs || data.createdAtMs || 0),
  };
}

function mapReplyDoc(
  id: string,
  battleId: string,
  parentCommentId: string,
  data: Record<string, unknown>
): FaceOffCommentReply {
  return {
    id,
    battleId: String(data.battleId || battleId),
    parentCommentId: String(data.parentCommentId || parentCommentId),
    replyToUserId: data.replyToUserId ? String(data.replyToUserId) : undefined,
    replyToName: data.replyToName ? String(data.replyToName) : undefined,
    authorId: String(data.authorId || ""),
    authorName: String(data.authorName || "Member"),
    authorUsername: data.authorUsername ? String(data.authorUsername) : undefined,
    authorPhoto: data.authorPhoto ? String(data.authorPhoto) : undefined,
    authorVerified: Boolean(data.authorVerified),
    text: String(data.text || ""),
    likesCount: Math.max(0, Math.floor(Number(data.likesCount || 0))),
    createdAtMs: Number(data.createdAtMs || 0),
    updatedAtMs: Number(data.updatedAtMs || data.createdAtMs || 0),
  };
}

export function subscribeFaceOffComments(
  battleId: string,
  limitCount: number,
  onData: (snapshot: PaginatedCommentsSnapshot) => void,
  onError: (error: Error) => void
): Unsubscribe {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limitCount)));
  const path = `faceOffBattles/${battleId}/comments`;
  const commentsQuery = query(
    collection(db, "faceOffBattles", battleId, "comments"),
    orderBy("createdAtMs", "desc"),
    limit(safeLimit + 1)
  );

  return onSnapshot(
    commentsQuery,
    (snap) => {
      const docs = snap.docs;
      const hasMore = docs.length > safeLimit;
      const sliced = hasMore ? docs.slice(0, safeLimit) : docs;
      const comments = sliced.map((d) =>
        mapCommentDoc(d.id, battleId, d.data() as Record<string, unknown>)
      );
      onData({ comments, hasMore });
    },
    (err) => {
      onError(handleCommentFirestoreError(err, CommentOperationType.LIST, path));
    }
  );
}

export function subscribeFaceOffCommentReplies(
  battleId: string,
  commentId: string,
  limitCount: number,
  onData: (snapshot: PaginatedRepliesSnapshot) => void,
  onError: (error: Error) => void
): Unsubscribe {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limitCount)));
  const path = `faceOffBattles/${battleId}/comments/${commentId}/replies`;
  const repliesQuery = query(
    collection(db, "faceOffBattles", battleId, "comments", commentId, "replies"),
    orderBy("createdAtMs", "asc"),
    limit(safeLimit + 1)
  );

  return onSnapshot(
    repliesQuery,
    (snap) => {
      const docs = snap.docs;
      const hasMore = docs.length > safeLimit;
      const sliced = hasMore ? docs.slice(0, safeLimit) : docs;
      const replies = sliced.map((d) =>
        mapReplyDoc(d.id, battleId, commentId, d.data() as Record<string, unknown>)
      );
      onData({ replies, hasMore });
    },
    (err) => {
      onError(handleCommentFirestoreError(err, CommentOperationType.LIST, path));
    }
  );
}

export async function fetchCommentLikedStates(
  battleId: string,
  commentIds: string[],
  currentUserId: string
): Promise<Record<string, boolean>> {
  if (!currentUserId || commentIds.length === 0) return {};
  const uniqueIds = Array.from(new Set(commentIds)).slice(0, 100);
  const results = await Promise.all(
    uniqueIds.map(async (cid) => {
      try {
        const snap = await getDoc(
          doc(db, "faceOffBattles", battleId, "comments", cid, "likes", currentUserId)
        );
        return [cid, snap.exists()] as const;
      } catch (err) {
        logWarn("faceOffComments.fetchLikeState", err, {
          path: `faceOffBattles/${battleId}/comments/${cid}/likes/${currentUserId}`,
        });
        return [cid, false] as const;
      }
    })
  );
  return Object.fromEntries(results);
}

export async function fetchReplyLikedStates(
  battleId: string,
  commentId: string,
  replyIds: string[],
  currentUserId: string
): Promise<Record<string, boolean>> {
  if (!currentUserId || replyIds.length === 0) return {};
  const uniqueIds = Array.from(new Set(replyIds)).slice(0, 100);
  const results = await Promise.all(
    uniqueIds.map(async (rid) => {
      try {
        const snap = await getDoc(
          doc(
            db,
            "faceOffBattles",
            battleId,
            "comments",
            commentId,
            "replies",
            rid,
            "likes",
            currentUserId
          )
        );
        return [rid, snap.exists()] as const;
      } catch (err) {
        logWarn("faceOffComments.fetchReplyLikeState", err, {
          path: `faceOffBattles/${battleId}/comments/${commentId}/replies/${rid}/likes/${currentUserId}`,
        });
        return [rid, false] as const;
      }
    })
  );
  return Object.fromEntries(results);
}

export async function postFaceOffComment(
  battleId: string,
  rawText: string,
  authorHint?: CommentAuthorHint
): Promise<{ comment: FaceOffComment; nextCommentsCount: number }> {
  const user = requireSignedInUser();
  const text = validateFaceOffCommentText(rawText);
  const author = await resolveCommentAuthor(user.uid, authorHint);
  const nowMs = Math.floor(Date.now());
  const battleRef = doc(db, "faceOffBattles", battleId);
  const commentRef = doc(collection(db, "faceOffBattles", battleId, "comments"));
  const path = `faceOffBattles/${battleId}/comments/${commentRef.id}`;

  const comment: FaceOffComment = {
    id: commentRef.id,
    battleId,
    authorId: user.uid,
    authorName: author.authorName,
    ...(author.authorUsername ? { authorUsername: author.authorUsername } : {}),
    ...(author.authorPhoto ? { authorPhoto: author.authorPhoto } : {}),
    ...(author.authorVerified ? { authorVerified: true } : {}),
    text,
    likesCount: 0,
    replyCount: 0,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  };

  try {
    const txResult = await runTransaction(db, async (tx) => {
      const battleSnap = await tx.get(battleRef);
      if (!battleSnap.exists()) {
        throw new Error("This Face-Off could not be found.");
      }
      const bData = battleSnap.data() as Record<string, unknown>;
      const currentCount = Math.max(0, Math.floor(Number(bData?.commentsCount || 0)));
      const updatedCount = currentCount + 1;
      tx.set(commentRef, {
        ...comment,
        createdAt: serverTimestamp(),
      });
      tx.update(battleRef, {
        commentsCount: updatedCount,
        updatedAtMs: nowMs,
      });
      const participantIds = Array.isArray(bData?.participantIds)
        ? (bData.participantIds as unknown[]).map((v) => String(v || "").trim()).filter(Boolean)
        : [];
      return {
        nextCommentsCount: updatedCount,
        recipients: [
          String(bData?.creatorId || "").trim(),
          String(bData?.opponentId || "").trim(),
          ...participantIds,
        ],
        postTitle: String(bData?.challengeTitle || bData?.skillName || "Skill Face-Off").trim(),
      };
    });

    const snippet = buildNotificationSnippet(text);
    void emitFaceOffCommentNotifications({
      type: "faceoff_comment",
      actorUid: user.uid,
      actor: author,
      recipientIds: txResult.recipients,
      battleId,
      commentId: comment.id,
      postTitle: txResult.postTitle,
      snippet,
      getMessageForRecipient: () => ({
        title: "New comment on your Face-Off",
        message: snippet ? `commented on your post: "${snippet}"` : "commented on your post",
        pushBody: snippet
          ? `Commented on your Face-Off: "${snippet}"`
          : "Commented on your Face-Off post",
      }),
    });

    return { comment, nextCommentsCount: txResult.nextCommentsCount };
  } catch (err) {
    throw handleCommentFirestoreError(err, CommentOperationType.CREATE, path);
  }
}

export async function postFaceOffCommentReply(
  battleId: string,
  parentCommentId: string,
  rawText: string,
  replyTo?: { userId?: string; name?: string },
  authorHint?: CommentAuthorHint
): Promise<{ reply: FaceOffCommentReply; nextReplyCount: number }> {
  const user = requireSignedInUser();
  const text = validateFaceOffCommentText(rawText);
  const author = await resolveCommentAuthor(user.uid, authorHint);
  const nowMs = Math.floor(Date.now());
  const battleRef = doc(db, "faceOffBattles", battleId);
  const parentRef = doc(db, "faceOffBattles", battleId, "comments", parentCommentId);
  const replyRef = doc(
    collection(db, "faceOffBattles", battleId, "comments", parentCommentId, "replies")
  );
  const path = `faceOffBattles/${battleId}/comments/${parentCommentId}/replies/${replyRef.id}`;

  const cleanReplyToName = replyTo?.name?.trim().slice(0, 80);
  const cleanReplyToUserId = replyTo?.userId?.trim().slice(0, 128);

  const reply: FaceOffCommentReply = {
    id: replyRef.id,
    battleId,
    parentCommentId,
    ...(cleanReplyToUserId ? { replyToUserId: cleanReplyToUserId } : {}),
    ...(cleanReplyToName ? { replyToName: cleanReplyToName } : {}),
    authorId: user.uid,
    authorName: author.authorName,
    ...(author.authorUsername ? { authorUsername: author.authorUsername } : {}),
    ...(author.authorPhoto ? { authorPhoto: author.authorPhoto } : {}),
    ...(author.authorVerified ? { authorVerified: true } : {}),
    text,
    likesCount: 0,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  };

  try {
    const txResult = await runTransaction(db, async (tx) => {
      const [parentSnap, battleSnap] = await Promise.all([tx.get(parentRef), tx.get(battleRef)]);
      if (!parentSnap.exists()) {
        throw new Error("That comment is no longer available.");
      }
      const parentData = parentSnap.data() as Record<string, unknown>;
      const battleData = battleSnap.exists()
        ? (battleSnap.data() as Record<string, unknown>)
        : {};
      const currentReplies = Math.max(0, Math.floor(Number(parentData?.replyCount || 0)));
      const updatedReplies = currentReplies + 1;
      tx.set(replyRef, {
        ...reply,
        createdAt: serverTimestamp(),
      });
      tx.update(parentRef, {
        replyCount: updatedReplies,
        updatedAtMs: nowMs,
      });
      return {
        nextReplyCount: updatedReplies,
        parentAuthorId: String(parentData?.authorId || "").trim(),
        postTitle: String(
          battleData?.challengeTitle || battleData?.skillName || "Skill Face-Off"
        ).trim(),
      };
    });

    const snippet = buildNotificationSnippet(text);
    void emitFaceOffCommentNotifications({
      type: "faceoff_comment_reply",
      actorUid: user.uid,
      actor: author,
      recipientIds: [cleanReplyToUserId, txResult.parentAuthorId],
      battleId,
      commentId: parentCommentId,
      replyId: reply.id,
      postTitle: txResult.postTitle,
      snippet,
      getMessageForRecipient: (recipientId) => {
        const isDirectTarget = Boolean(cleanReplyToUserId && recipientId === cleanReplyToUserId);
        return {
          title: "New reply to your comment",
          message: snippet
            ? `${isDirectTarget ? "replied to your comment" : "replied on your comment"}: "${snippet}"`
            : "replied to your comment",
          pushBody: snippet ? `Replied: "${snippet}"` : "Replied to your comment",
        };
      },
    });

    return { reply, nextReplyCount: txResult.nextReplyCount };
  } catch (err) {
    throw handleCommentFirestoreError(err, CommentOperationType.CREATE, path);
  }
}

export async function toggleFaceOffCommentLike(
  battleId: string,
  commentId: string,
  authorHint?: CommentAuthorHint
): Promise<{ liked: boolean; likesCount: number }> {
  const user = requireSignedInUser();
  const battleRef = doc(db, "faceOffBattles", battleId);
  const commentRef = doc(db, "faceOffBattles", battleId, "comments", commentId);
  const likeRef = doc(db, "faceOffBattles", battleId, "comments", commentId, "likes", user.uid);
  const nowMs = Math.floor(Date.now());
  const path = `faceOffBattles/${battleId}/comments/${commentId}/likes/${user.uid}`;

  try {
    const txResult = await runTransaction(db, async (tx) => {
      const [commentSnap, likeSnap, battleSnap] = await Promise.all([
        tx.get(commentRef),
        tx.get(likeRef),
        tx.get(battleRef),
      ]);
      if (!commentSnap.exists()) {
        throw new Error("Comment was removed.");
      }
      const cData = commentSnap.data() as Record<string, unknown>;
      const bData = battleSnap.exists() ? (battleSnap.data() as Record<string, unknown>) : {};
      const currentLikes = Math.max(0, Math.floor(Number(cData?.likesCount || 0)));
      if (likeSnap.exists()) {
        const nextLikes = Math.max(0, currentLikes - 1);
        tx.delete(likeRef);
        tx.update(commentRef, { likesCount: nextLikes, updatedAtMs: nowMs });
        return {
          liked: false,
          likesCount: nextLikes,
          commentAuthorId: "",
          commentText: "",
          postTitle: "",
        };
      }
      const nextLikes = currentLikes + 1;
      tx.set(likeRef, {
        userId: user.uid,
        commentId,
        createdAtMs: nowMs,
      });
      tx.update(commentRef, { likesCount: nextLikes, updatedAtMs: nowMs });
      return {
        liked: true,
        likesCount: nextLikes,
        commentAuthorId: String(cData?.authorId || "").trim(),
        commentText: String(cData?.text || "").trim(),
        postTitle: String(bData?.challengeTitle || bData?.skillName || "Skill Face-Off").trim(),
      };
    });

    if (txResult.liked && txResult.commentAuthorId && txResult.commentAuthorId !== user.uid) {
      const snippet = buildNotificationSnippet(txResult.commentText);
      void resolveCommentAuthor(user.uid, authorHint).then((actor) =>
        emitFaceOffCommentNotifications({
          type: "faceoff_comment_like",
          actorUid: user.uid,
          actor,
          recipientIds: [txResult.commentAuthorId],
          battleId,
          commentId,
          postTitle: txResult.postTitle,
          snippet,
          getMessageForRecipient: () => ({
            title: "Someone liked your comment",
            message: snippet ? `liked your comment: "${snippet}"` : "liked your comment",
            pushBody: snippet ? `Liked your comment: "${snippet}"` : "Liked your comment",
          }),
        })
      );
    }

    return { liked: txResult.liked, likesCount: txResult.likesCount };
  } catch (err) {
    throw handleCommentFirestoreError(err, CommentOperationType.UPDATE, path);
  }
}

export async function toggleFaceOffReplyLike(
  battleId: string,
  commentId: string,
  replyId: string,
  authorHint?: CommentAuthorHint
): Promise<{ liked: boolean; likesCount: number }> {
  const user = requireSignedInUser();
  const battleRef = doc(db, "faceOffBattles", battleId);
  const replyRef = doc(db, "faceOffBattles", battleId, "comments", commentId, "replies", replyId);
  const likeRef = doc(
    db,
    "faceOffBattles",
    battleId,
    "comments",
    commentId,
    "replies",
    replyId,
    "likes",
    user.uid
  );
  const nowMs = Math.floor(Date.now());
  const path = `faceOffBattles/${battleId}/comments/${commentId}/replies/${replyId}/likes/${user.uid}`;

  try {
    const txResult = await runTransaction(db, async (tx) => {
      const [replySnap, likeSnap, battleSnap] = await Promise.all([
        tx.get(replyRef),
        tx.get(likeRef),
        tx.get(battleRef),
      ]);
      if (!replySnap.exists()) {
        throw new Error("Reply was removed.");
      }
      const rData = replySnap.data() as Record<string, unknown>;
      const bData = battleSnap.exists() ? (battleSnap.data() as Record<string, unknown>) : {};
      const currentLikes = Math.max(0, Math.floor(Number(rData?.likesCount || 0)));
      if (likeSnap.exists()) {
        const nextLikes = Math.max(0, currentLikes - 1);
        tx.delete(likeRef);
        tx.update(replyRef, { likesCount: nextLikes, updatedAtMs: nowMs });
        return {
          liked: false,
          likesCount: nextLikes,
          replyAuthorId: "",
          replyText: "",
          postTitle: "",
        };
      }
      const nextLikes = currentLikes + 1;
      tx.set(likeRef, {
        userId: user.uid,
        replyId,
        createdAtMs: nowMs,
      });
      tx.update(replyRef, { likesCount: nextLikes, updatedAtMs: nowMs });
      return {
        liked: true,
        likesCount: nextLikes,
        replyAuthorId: String(rData?.authorId || "").trim(),
        replyText: String(rData?.text || "").trim(),
        postTitle: String(bData?.challengeTitle || bData?.skillName || "Skill Face-Off").trim(),
      };
    });

    if (txResult.liked && txResult.replyAuthorId && txResult.replyAuthorId !== user.uid) {
      const snippet = buildNotificationSnippet(txResult.replyText);
      void resolveCommentAuthor(user.uid, authorHint).then((actor) =>
        emitFaceOffCommentNotifications({
          type: "faceoff_reply_like",
          actorUid: user.uid,
          actor,
          recipientIds: [txResult.replyAuthorId],
          battleId,
          commentId,
          replyId,
          postTitle: txResult.postTitle,
          snippet,
          getMessageForRecipient: () => ({
            title: "Someone liked your reply",
            message: snippet ? `liked your reply: "${snippet}"` : "liked your reply",
            pushBody: snippet ? `Liked your reply: "${snippet}"` : "Liked your reply",
          }),
        })
      );
    }

    return { liked: txResult.liked, likesCount: txResult.likesCount };
  } catch (err) {
    throw handleCommentFirestoreError(err, CommentOperationType.UPDATE, path);
  }
}

export async function deleteFaceOffComment(
  battleId: string,
  commentId: string
): Promise<{ nextCommentsCount: number }> {
  const user = requireSignedInUser();
  const isAdmin = isVerificationAdminEmail(user.email);
  const battleRef = doc(db, "faceOffBattles", battleId);
  const commentRef = doc(db, "faceOffBattles", battleId, "comments", commentId);
  const nowMs = Math.floor(Date.now());
  const path = `faceOffBattles/${battleId}/comments/${commentId}`;

  try {
    return await runTransaction(db, async (tx) => {
      const [battleSnap, commentSnap] = await Promise.all([tx.get(battleRef), tx.get(commentRef)]);
      if (!commentSnap.exists()) {
        const existingCount = battleSnap.exists()
          ? Math.max(0, Math.floor(Number((battleSnap.data() as Record<string, unknown>)?.commentsCount || 0)))
          : 0;
        return { nextCommentsCount: existingCount };
      }
      const commentData = commentSnap.data() as Record<string, unknown>;
      if (commentData.authorId !== user.uid && !isAdmin) {
        throw new Error("You can only delete your own comments.");
      }

      tx.delete(commentRef);
      let nextCommentsCount = 0;
      if (battleSnap.exists()) {
        const currentCount = Math.max(
          0,
          Math.floor(Number((battleSnap.data() as Record<string, unknown>)?.commentsCount || 0))
        );
        nextCommentsCount = Math.max(0, currentCount - 1);
        if (currentCount > 0) {
          tx.update(battleRef, {
            commentsCount: nextCommentsCount,
            updatedAtMs: nowMs,
          });
        }
      }
      return { nextCommentsCount };
    });
  } catch (err) {
    throw handleCommentFirestoreError(err, CommentOperationType.DELETE, path);
  }
}

export async function deleteFaceOffReply(
  battleId: string,
  commentId: string,
  replyId: string
): Promise<{ nextReplyCount: number }> {
  const user = requireSignedInUser();
  const isAdmin = isVerificationAdminEmail(user.email);
  const parentRef = doc(db, "faceOffBattles", battleId, "comments", commentId);
  const replyRef = doc(db, "faceOffBattles", battleId, "comments", commentId, "replies", replyId);
  const nowMs = Math.floor(Date.now());
  const path = `faceOffBattles/${battleId}/comments/${commentId}/replies/${replyId}`;

  try {
    return await runTransaction(db, async (tx) => {
      const [parentSnap, replySnap] = await Promise.all([tx.get(parentRef), tx.get(replyRef)]);
      if (!replySnap.exists()) {
        const existingReplies = parentSnap.exists()
          ? Math.max(0, Math.floor(Number((parentSnap.data() as Record<string, unknown>)?.replyCount || 0)))
          : 0;
        return { nextReplyCount: existingReplies };
      }
      const replyData = replySnap.data() as Record<string, unknown>;
      if (replyData.authorId !== user.uid && !isAdmin) {
        throw new Error("You can only delete your own replies.");
      }

      tx.delete(replyRef);
      let nextReplyCount = 0;
      if (parentSnap.exists()) {
        const currentReplies = Math.max(
          0,
          Math.floor(Number((parentSnap.data() as Record<string, unknown>)?.replyCount || 0))
        );
        nextReplyCount = Math.max(0, currentReplies - 1);
        if (currentReplies > 0) {
          tx.update(parentRef, {
            replyCount: nextReplyCount,
            updatedAtMs: nowMs,
          });
        }
      }
      return { nextReplyCount };
    });
  } catch (err) {
    throw handleCommentFirestoreError(err, CommentOperationType.DELETE, path);
  }
}

export async function reportFaceOffComment(
  battleId: string,
  commentId: string,
  reason: FaceOffCommentReportReason,
  details?: string
): Promise<void> {
  const user = requireSignedInUser();
  const cleanReason = String(reason || "").trim().slice(0, 80);
  if (cleanReason.length < 2) {
    throw new Error("Please choose a reason for your report.");
  }
  const cleanDetails = details
    ? details.trim().slice(0, FACE_OFF_REPORT_DETAILS_MAX_LENGTH)
    : "";
  const reportRef = doc(db, "faceOffBattles", battleId, "comments", commentId, "reports", user.uid);
  const path = `faceOffBattles/${battleId}/comments/${commentId}/reports/${user.uid}`;
  const nowMs = Math.floor(Date.now());

  try {
    await runTransaction(db, async (tx) => {
      const existing = await tx.get(reportRef);
      if (existing.exists()) {
        throw new Error("You have already reported this comment.");
      }
      tx.set(reportRef, {
        reporterId: user.uid,
        commentId,
        battleId,
        reason: cleanReason,
        ...(cleanDetails ? { details: cleanDetails } : {}),
        createdAtMs: nowMs,
      });
    });
  } catch (err) {
    throw handleCommentFirestoreError(err, CommentOperationType.CREATE, path);
  }
}

export async function reportFaceOffReply(
  battleId: string,
  commentId: string,
  replyId: string,
  reason: FaceOffCommentReportReason,
  details?: string
): Promise<void> {
  const user = requireSignedInUser();
  const cleanReason = String(reason || "").trim().slice(0, 80);
  if (cleanReason.length < 2) {
    throw new Error("Please choose a reason for your report.");
  }
  const cleanDetails = details
    ? details.trim().slice(0, FACE_OFF_REPORT_DETAILS_MAX_LENGTH)
    : "";
  const reportRef = doc(
    db,
    "faceOffBattles",
    battleId,
    "comments",
    commentId,
    "replies",
    replyId,
    "reports",
    user.uid
  );
  const path = `faceOffBattles/${battleId}/comments/${commentId}/replies/${replyId}/reports/${user.uid}`;
  const nowMs = Math.floor(Date.now());

  try {
    await runTransaction(db, async (tx) => {
      const existing = await tx.get(reportRef);
      if (existing.exists()) {
        throw new Error("You have already reported this reply.");
      }
      tx.set(reportRef, {
        reporterId: user.uid,
        replyId,
        commentId,
        battleId,
        reason: cleanReason,
        ...(cleanDetails ? { details: cleanDetails } : {}),
        createdAtMs: nowMs,
      });
    });
  } catch (err) {
    throw handleCommentFirestoreError(err, CommentOperationType.CREATE, path);
  }
}

export async function fetchFaceOffBattleLikedState(
  battleId: string,
  userId: string
): Promise<boolean> {
  if (!battleId || !userId || auth.currentUser?.uid !== userId) return false;
  try {
    const snap = await getDoc(doc(db, "faceOffBattles", battleId, "likes", userId));
    return snap.exists();
  } catch (err) {
    logWarn("faceOffBattle.fetchLikeState", err, {
      path: `faceOffBattles/${battleId}/likes/${userId}`,
    });
    return false;
  }
}

export async function toggleFaceOffBattleLike(
  battleId: string
): Promise<{ liked: boolean; likesCount: number }> {
  const user = requireSignedInUser();
  const battleRef = doc(db, "faceOffBattles", battleId);
  const likeRef = doc(db, "faceOffBattles", battleId, "likes", user.uid);
  const nowMs = Math.floor(Date.now());
  const path = `faceOffBattles/${battleId}/likes/${user.uid}`;

  try {
    return await runTransaction(db, async (tx) => {
      const [battleSnap, likeSnap] = await Promise.all([tx.get(battleRef), tx.get(likeRef)]);
      if (!battleSnap.exists()) {
        throw new Error("This Face-Off could not be found.");
      }
      const currentLikes = Math.max(
        0,
        Math.floor(Number((battleSnap.data() as Record<string, unknown>)?.likesCount || 0))
      );
      if (likeSnap.exists()) {
        const nextLikes = Math.max(0, currentLikes - 1);
        tx.delete(likeRef);
        tx.update(battleRef, { likesCount: nextLikes, updatedAtMs: nowMs });
        return { liked: false, likesCount: nextLikes };
      }
      const nextLikes = currentLikes + 1;
      tx.set(likeRef, {
        userId: user.uid,
        battleId,
        createdAtMs: nowMs,
      });
      tx.update(battleRef, { likesCount: nextLikes, updatedAtMs: nowMs });
      return { liked: true, likesCount: nextLikes };
    });
  } catch (err) {
    throw handleCommentFirestoreError(err, CommentOperationType.UPDATE, path);
  }
}

