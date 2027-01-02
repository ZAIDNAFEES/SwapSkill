import { 
  collection, 
  doc, 
  getDoc, 
  getDocs, 
  setDoc, 
  runTransaction,
  query, 
  where,
  limit,
  type Firestore
} from "firebase/firestore";
import { db } from "../firebase";
import { Chat, ChatDbSource, ChatSourceRef } from "../types";
import { logWarn } from "./logger";

export const getFirestoreForChatSource = (_sourceDb?: ChatDbSource): Firestore => {
  return db;
};

export interface ConversationRequestState {
  requestStatus?: "pending" | "accepted" | "declined" | "deleted";
  requestedBy?: string;
  requestedTo?: string;
  isRequest?: boolean;
  requestDeletedBy?: string[];
  lastMessage?: string;
  lastMessageSenderId?: string;
}

export const isPendingMessageRequestForUser = (
  chat: ConversationRequestState | null | undefined,
  currentUserId: string
): boolean => {
  if (!chat || !currentUserId) return false;
  if (Array.isArray(chat.requestDeletedBy) && chat.requestDeletedBy.includes(currentUserId)) {
    return false;
  }
  if (
    chat.requestStatus === "accepted" ||
    chat.requestStatus === "declined" ||
    chat.requestStatus === "deleted"
  ) {
    return false;
  }
  const isPending = chat.requestStatus === "pending" || chat.isRequest === true;
  if (!isPending) return false;
  if (chat.requestedTo) {
    return chat.requestedTo === currentUserId;
  }
  if (chat.requestedBy) {
    return chat.requestedBy !== currentUserId;
  }
  return Boolean(chat.lastMessageSenderId && chat.lastMessageSenderId !== currentUserId);
};

export const isOutgoingPendingRequestForUser = (
  chat: ConversationRequestState | null | undefined,
  currentUserId: string
): boolean => {
  if (!chat || !currentUserId) return false;
  if (
    chat.requestStatus === "accepted" ||
    chat.requestStatus === "declined" ||
    chat.requestStatus === "deleted"
  ) {
    return false;
  }
  const isPending = chat.requestStatus === "pending" || chat.isRequest === true;
  if (!isPending) return false;
  if (chat.requestedBy) {
    return chat.requestedBy === currentUserId;
  }
  if (chat.requestedTo) {
    return chat.requestedTo !== currentUserId;
  }
  return chat.lastMessageSenderId === currentUserId;
};

export const isDeclinedOrDeletedRequest = (
  chat: ConversationRequestState | null | undefined
): boolean => {
  return Boolean(chat && (chat.requestStatus === "declined" || chat.requestStatus === "deleted"));
};

/**
 * Mirrors Firestore `isAllowedToMessageParent()` semantics for UI/rules parity:
 * - Blocked, deleted, or declined conversations cannot receive new messages.
 * - Accepted conversations allow both participants.
 * - While staying pending, only the authorized requester may send follow-ups;
 *   the recipient must accept (directly or via atomic accept-and-reply batch).
 */
export const canSendMessageInConversation = (
  chat: (ConversationRequestState & { participantIds?: string[]; deletedParticipantIds?: string[] }) | null | undefined,
  currentUserId: string,
  options?: { isBlocked?: boolean; isDeletedUser?: boolean; acceptingAtomically?: boolean }
): boolean => {
  if (!currentUserId || options?.isBlocked || options?.isDeletedUser) return false;
  if (!chat) return true;
  if (Array.isArray(chat.participantIds) && chat.participantIds.length === 2 && !chat.participantIds.includes(currentUserId)) {
    return false;
  }
  if (Array.isArray(chat.deletedParticipantIds) && chat.deletedParticipantIds.length > 0) {
    return false;
  }
  if (isDeclinedOrDeletedRequest(chat)) return false;
  if (chat.requestStatus === "accepted") return true;
  if (chat.requestStatus === "pending" || chat.isRequest === true) {
    if (options?.acceptingAtomically && isPendingMessageRequestForUser(chat, currentUserId)) {
      return true;
    }
    return isOutgoingPendingRequestForUser(chat, currentUserId);
  }
  return true;
};

export const canCallInConversation = (
  chat: (ConversationRequestState & { lastMessage?: string; lastMessageSenderId?: string }) | null | undefined,
  currentUserId: string,
  options?: {
    isMutualFollow?: boolean;
    hasConfirmedSession?: boolean;
    isBlocked?: boolean;
    isDeletedUser?: boolean;
  }
): boolean => {
  if (!currentUserId || options?.isBlocked || options?.isDeletedUser) return false;
  if (Array.isArray((chat as any)?.deletedParticipantIds) && (chat as any).deletedParticipantIds.length > 0) {
    return false;
  }
  if (options?.hasConfirmedSession) return true;
  if (!chat) return Boolean(options?.isMutualFollow);

  if (isDeclinedOrDeletedRequest(chat)) return false;
  if (isPendingMessageRequestForUser(chat, currentUserId)) return false;
  if (isOutgoingPendingRequestForUser(chat, currentUserId)) return false;

  if (chat.requestStatus === "accepted") return true;

  // Legacy engaged conversation without explicit requestStatus
  if (
    !chat.requestStatus &&
    !chat.isRequest &&
    chat.lastMessageSenderId &&
    chat.lastMessageSenderId !== currentUserId &&
    !isPlaceholderConversationPreview(chat.lastMessage)
  ) {
    return true;
  }

  return Boolean(options?.isMutualFollow);
};

export const buildInitialRequestFields = (
  senderId: string,
  recipientId: string,
  isMutualFollow: boolean
): {
  requestStatus: "pending" | "accepted";
  isRequest: boolean;
  requestedBy?: string;
  requestedTo?: string;
} => {
  if (isMutualFollow) {
    return { requestStatus: "accepted", isRequest: false };
  }
  return {
    requestStatus: "pending",
    requestedBy: senderId,
    requestedTo: recipientId,
    isRequest: true,
  };
};

export const resolveMessageRequestTransition = (
  existingChat: ConversationRequestState | null | undefined,
  senderId: string,
  recipientId: string,
  isMutualFollow: boolean
): Record<string, any> => {
  if (!senderId || !recipientId || senderId === recipientId) return {};
  const status = existingChat?.requestStatus;

  if (status === "accepted") {
    return {};
  }

  if (status === "pending" || existingChat?.isRequest === true) {
    const isRecipientReplying =
      existingChat?.requestedTo === senderId ||
      (Boolean(existingChat?.requestedBy) && existingChat?.requestedBy !== senderId) ||
      (!existingChat?.requestedTo &&
        !existingChat?.requestedBy &&
        Boolean(existingChat?.lastMessageSenderId) &&
        existingChat?.lastMessageSenderId !== senderId);
    if (isRecipientReplying || isMutualFollow) {
      return { requestStatus: "accepted", isRequest: false };
    }
    return {
      requestStatus: "pending",
      requestedBy: existingChat?.requestedBy || senderId,
      requestedTo: existingChat?.requestedTo || recipientId,
      isRequest: true,
    };
  }

  // Delete rejects the request and prevents further contact from either side on this declined request
  if (status === "declined" || status === "deleted") {
    return {
      requestStatus: status,
      isRequest: false,
      _contactBlockedByDecline: true,
    };
  }

  // Uninitialized / legacy chat without requestStatus:
  // If partner already replied in an existing non-placeholder conversation -> preserve as accepted;
  // otherwise enforce mutual-follow check (accepted only if mutual, else Message Request).
  if (
    existingChat &&
    existingChat.lastMessageSenderId &&
    existingChat.lastMessageSenderId !== senderId &&
    !isPlaceholderConversationPreview(existingChat.lastMessage)
  ) {
    return { requestStatus: "accepted", isRequest: false };
  }
  return buildInitialRequestFields(senderId, recipientId, isMutualFollow);
};

const MUTUAL_FOLLOW_CACHE_TTL_MS = 15_000;
const mutualFollowCache = new Map<string, { value: boolean; cachedAt: number }>();

const getMutualCacheKey = (uidA: string, uidB: string): string =>
  [uidA.trim(), uidB.trim()].sort().join("_");

export type FollowProofHint =
  | "subcollection"
  | "users_list"
  | "subcol_a_list_b"
  | "list_a_subcol_b";

export interface CallEligibilityResult {
  allowed: boolean;
  reason?: string;
  followProofHint?: FollowProofHint;
}

const CALL_ELIGIBILITY_CACHE_TTL_MS = 10_000;
const callEligibilityCache = new Map<string, { result: CallEligibilityResult; cachedAt: number }>();
const inFlightCallEligibilityChecks = new Map<string, Promise<CallEligibilityResult>>();

export const invalidateMutualFollowCache = (uidA?: string | null, uidB?: string | null): void => {
  if (!uidA || !uidB) return;
  const pairKey = getMutualCacheKey(uidA, uidB);
  mutualFollowCache.delete(pairKey);
  for (const key of Array.from(callEligibilityCache.keys())) {
    if (key.startsWith(`${pairKey}::`)) {
      callEligibilityCache.delete(key);
    }
  }
};

export const getCachedMutualFollowStatus = (uidA?: string | null, uidB?: string | null): boolean | null => {
  if (!uidA || !uidB) return null;
  const cleanA = uidA.trim();
  const cleanB = uidB.trim();
  if (!cleanA || !cleanB || cleanA === cleanB) return null;
  const cached = mutualFollowCache.get(getMutualCacheKey(cleanA, cleanB));
  if (!cached) return null;
  if (Date.now() - cached.cachedAt >= MUTUAL_FOLLOW_CACHE_TTL_MS) return null;
  return cached.value;
};

type UserFollowSource = "subcollection" | "users_list" | null;

const resolveUserFollowSource = async (
  followerId: string,
  targetId: string
): Promise<UserFollowSource> => {
  if (!followerId || !targetId || followerId === targetId) return null;
  try {
    const followingSnap = await getDoc(doc(db, "users", followerId, "following", targetId));
    if (followingSnap.exists()) return "subcollection";
  } catch (err) {
    logWarn("chat.followStatus.read", err);
  }

  try {
    const userSnap = await getDoc(doc(db, "users", followerId));
    if (userSnap.exists()) {
      const list = userSnap.data()?.followingList;
      if (Array.isArray(list) && list.includes(targetId)) return "users_list";
    }
  } catch (err) {
    logWarn("chat.followStatus.read", err);
  }

  return null;
};

const doesUserFollowTarget = async (followerId: string, targetId: string): Promise<boolean> => {
  return Boolean(await resolveUserFollowSource(followerId, targetId));
};

const resolveMutualFollowProof = async (
  uidA: string,
  uidB: string
): Promise<{ mutual: boolean; hint?: FollowProofHint }> => {
  const cleanA = (uidA || "").trim();
  const cleanB = (uidB || "").trim();
  if (!cleanA || !cleanB || cleanA === cleanB) return { mutual: false };

  const [sourceA, sourceB] = await Promise.all([
    resolveUserFollowSource(cleanA, cleanB),
    resolveUserFollowSource(cleanB, cleanA),
  ]);

  const isMutual = Boolean(sourceA && sourceB);
  mutualFollowCache.set(getMutualCacheKey(cleanA, cleanB), {
    value: isMutual,
    cachedAt: Date.now(),
  });
  if (!isMutual) return { mutual: false };

  let hint: FollowProofHint;
  if (sourceA === "subcollection" && sourceB === "subcollection") hint = "subcollection";
  else if (sourceA === "users_list" && sourceB === "users_list") hint = "users_list";
  else if (sourceA === "subcollection" && sourceB === "users_list") hint = "subcol_a_list_b";
  else hint = "list_a_subcol_b";

  return { mutual: true, hint };
};

/**
 * Strictly checks mutual follow (A follows B AND B follows A) against Firestore.
 * One-sided follows always return false.
 */
export const checkMutualFollowStatus = async (
  uidA: string,
  uidB: string,
  options?: { bypassCache?: boolean }
): Promise<boolean> => {
  const cleanA = (uidA || "").trim();
  const cleanB = (uidB || "").trim();
  if (!cleanA || !cleanB || cleanA === cleanB) return false;

  const cacheKey = getMutualCacheKey(cleanA, cleanB);
  if (!options?.bypassCache) {
    const cached = mutualFollowCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < MUTUAL_FOLLOW_CACHE_TTL_MS) {
      return cached.value;
    }
  }

  const [aFollowsB, bFollowsA] = await Promise.all([
    doesUserFollowTarget(cleanA, cleanB),
    doesUserFollowTarget(cleanB, cleanA),
  ]);

  const isMutual = Boolean(aFollowsB && bFollowsA);
  mutualFollowCache.set(cacheKey, { value: isMutual, cachedAt: Date.now() });
  return isMutual;
};

export const isPlaceholderConversationPreview = (text?: string | null): boolean => {
  const t = typeof text === "string" ? text.trim().toLowerCase() : "";
  return !t || t === "conversation initiated" || t === "started a conversation";
};

export const normalizeLegacyChatDoc = (
  rawData: any,
  docId: string,
  opts: { isLegacyCollection: boolean; dbSource: ChatDbSource },
  currentUid?: string
): Chat | null => {
  if (!docId || !rawData || typeof rawData !== "object") return null;

  const rawParticipants = Array.isArray(rawData.participantIds)
    ? rawData.participantIds
    : Array.isArray(rawData.participants)
    ? rawData.participants
    : Array.isArray(rawData.members)
    ? rawData.members
    : Array.isArray(rawData.userIds)
    ? rawData.userIds
    : [];

  let participantIds: string[] = Array.from(
    new Set(
      rawParticipants
        .filter((id: unknown): id is string => typeof id === "string" && id.trim().length > 0)
        .map((id: string) => id.trim())
    )
  );

  if (participantIds.length < 2 && docId.includes("_")) {
    const rawParts = docId
      .replace(/^chat_/, "")
      .split("_")
      .map((p) => p.trim())
      .filter(
        (p) =>
          p.length > 0 &&
          p !== "direct" &&
          p !== "chat" &&
          p !== "legacy" &&
          p !== "conv" &&
          p !== "call" &&
          p !== "sess"
      );
    if (rawParts.length === 2 && rawParts[0] !== rawParts[1]) {
      participantIds = rawParts;
    }
  }

  if (currentUid) {
    const cleanUid = currentUid.trim();
    const isParticipant =
      participantIds.includes(cleanUid) ||
      rawData.requestedBy === cleanUid ||
      rawData.requestedTo === cleanUid;
    if (!isParticipant) return null;
  }

  const coll: "conversations" | "chats" = opts.isLegacyCollection ? "chats" : "conversations";

  return {
    ...rawData,
    id: docId,
    participantIds,
    isLegacy: opts.isLegacyCollection,
    sourceDb: opts.dbSource,
    sourceCollection: coll,
    mergedChatIds: Array.isArray(rawData.mergedChatIds) && rawData.mergedChatIds.length > 0
      ? rawData.mergedChatIds
      : [docId],
    mergedSources: [{ id: docId, collection: coll, dbSource: opts.dbSource }],
  } as Chat;
};

export const getTimestampMs = (timeVal: any): number => {
  if (!timeVal) return 0;
  if (typeof timeVal === "number") return timeVal > 1e11 ? timeVal : timeVal * 1000;
  if (typeof timeVal.toMillis === "function") return timeVal.toMillis();
  if (timeVal.seconds !== undefined) return timeVal.seconds * 1000 + (timeVal.nanoseconds || 0) / 1e6;
  if (timeVal instanceof Date) return timeVal.getTime();
  if (typeof timeVal === "string") {
    const parsed = Date.parse(timeVal);
    return isNaN(parsed) ? 0 : parsed;
  }
  return 0;
};

export const getTimestampSeconds = (timeVal: any): number => {
  return getTimestampMs(timeVal) / 1000;
};

/**
 * Returns the deterministic canonical identity for a 1:1 conversation between two Firebase UIDs.
 * Example: ['uidA', 'uidB'].sort().join('_') -> "uidA_uidB"
 * Order of arguments does NOT matter: (A, B) and (B, A) produce the exact same key.
 */
export const getCanonicalParticipantKey = (uid1: string, uid2: string): string => {
  if (!uid1 || !uid2) return "";
  const clean1 = uid1.trim();
  const clean2 = uid2.trim();
  if (!clean1 || !clean2 || clean1 === clean2) return "";
  return [clean1, clean2].sort().join("_");
};

/**
 * Derives the unique participant pair key from any Chat document.
 */
export const getParticipantKeyFromChat = (
  chat: { participantIds?: string[]; id?: string; otherUserId?: string } | null | undefined,
  currentUserId?: string
): string => {
  if (!chat) return "";
  if (Array.isArray(chat.participantIds)) {
    const valid = chat.participantIds
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      .map((id) => id.trim());
    if (valid.length >= 2) {
      return [...valid].sort().join("_");
    }
    if (valid.length === 1 && currentUserId && valid[0] !== currentUserId.trim()) {
      return [valid[0], currentUserId.trim()].sort().join("_");
    }
  }

  if (chat.id && chat.id.includes("_")) {
    const parts = chat.id.split("_").map((p) => p.trim()).filter(Boolean);
    if (parts.length === 2) {
      return parts.sort().join("_");
    }
  }

  if (chat.otherUserId && currentUserId && chat.otherUserId !== currentUserId) {
    return [chat.otherUserId.trim(), currentUserId.trim()].sort().join("_");
  }

  return chat.id || "";
};

/**
 * Accurately extracts the OTHER participant ID from a chat.
 * Never returns the current user's UID.
 */
export const getOtherParticipantId = (
  chat: { participantIds?: string[]; otherUserId?: string; requestedBy?: string; requestedTo?: string; id?: string } | null | undefined,
  currentUserId: string
): string | null => {
  if (!chat || !currentUserId) return null;
  const cleanCurrent = currentUserId.trim();

  if (Array.isArray(chat.participantIds)) {
    const other = chat.participantIds.find((id) => id && id.trim() !== cleanCurrent);
    if (other) return other.trim();
  }

  if (chat.otherUserId && chat.otherUserId.trim() !== cleanCurrent) {
    return chat.otherUserId.trim();
  }

  const chatAny = chat as any;
  if (chatAny.requestedBy && chatAny.requestedBy.trim() !== cleanCurrent) {
    return chatAny.requestedBy.trim();
  }
  if (chatAny.requestedTo && chatAny.requestedTo.trim() !== cleanCurrent) {
    return chatAny.requestedTo.trim();
  }

  if (chat.id && chat.id.includes("_")) {
    const rawParts = chat.id.split("_").map((p) => p.trim()).filter(Boolean);
    const parts = rawParts.filter(
      (p) => p !== "direct" && p !== "chat" && p !== "legacy" && p !== "conv" && p !== "call" && p !== "sess"
    );
    const other = parts.find((p) => p !== cleanCurrent);
    if (other) return other;
  }

  return null;
};

/**
 * Consolidates multiple Firestore conversation documents for the exact same pair of Firebase UIDs
 * into a single unified logical conversation row in memory.
 * - Chooses the document with the newest lastMessage / message history as primary.
 * - Retains all merged doc IDs so messages from duplicate documents are never lost.
 * - Combines unread counts and preference flags.
 */
export const consolidateConversations = (rawChats: Chat[], currentUserId?: string): Chat[] => {
  if (!rawChats || rawChats.length === 0) return [];

  const groups = new Map<string, Chat[]>();

  for (const c of rawChats) {
    if (!c || !c.id) continue;
    const key = getParticipantKeyFromChat(c, currentUserId);
    if (!key) {
      const existing = groups.get(c.id) || [];
      existing.push(c);
      groups.set(c.id, existing);
      continue;
    }
    const existing = groups.get(key) || [];
    existing.push(c);
    groups.set(key, existing);
  }

  const consolidated: Chat[] = [];

  const extractUnreadMaps = (c: Chat): { unread: Record<string, number>; mentions: Record<string, number> } => {
    const unread: Record<string, number> = {};
    const mentions: Record<string, number> = {};
    if (c.unreadCount) {
      for (const [uid, count] of Object.entries(c.unreadCount)) {
        if (typeof count === "number") unread[uid] = count;
      }
    }
    if (c.unreadMentionCount) {
      for (const [uid, count] of Object.entries(c.unreadMentionCount)) {
        if (typeof count === "number") mentions[uid] = count;
      }
    }
    // Recover counts written by older clients using setDoc with literal dotted keys ("unreadCount.<uid>")
    // only if nested map has no entry for that uid or the message is recent (< 5 min)
    const msgTimeMs = getTimestampMs(c.lastMessageAt || c.lastMessageTime || c.updatedAt || c.createdAt);
    const isRecentMsg = msgTimeMs > 0 && (Date.now() - msgTimeMs < 5 * 60 * 1000);
    for (const [rawKey, rawVal] of Object.entries(c as Record<string, any>)) {
      if (typeof rawVal === "number" && rawVal > 0) {
        if (rawKey.startsWith("unreadCount.")) {
          const uid = rawKey.slice("unreadCount.".length);
          if (uid && (unread[uid] === undefined || isRecentMsg)) {
            unread[uid] = Math.max(unread[uid] || 0, rawVal);
          }
        } else if (rawKey.startsWith("unreadMentionCount.")) {
          const uid = rawKey.slice("unreadMentionCount.".length);
          if (uid && (mentions[uid] === undefined || isRecentMsg)) {
            mentions[uid] = Math.max(mentions[uid] || 0, rawVal);
          }
        }
      }
    }
    return { unread, mentions };
  };

  const buildChatSources = (c: Chat): ChatSourceRef[] => {
    if (Array.isArray(c.mergedSources) && c.mergedSources.length > 0) {
      return c.mergedSources;
    }
    const coll: "conversations" | "chats" = c.sourceCollection || (c.isLegacy ? "chats" : "conversations");
    const dbSource: ChatDbSource = c.sourceDb || "primary";
    const ids = Array.isArray(c.mergedChatIds) && c.mergedChatIds.length > 0 ? c.mergedChatIds : [c.id];
    return ids.map((id) => ({ id, collection: coll, dbSource }));
  };

  for (const [key, group] of groups.entries()) {
    if (group.length === 1) {
      const single = group[0];
      const otherId = currentUserId ? getOtherParticipantId(single, currentUserId) : undefined;
      const { unread, mentions } = extractUnreadMaps(single);
      const singleColl: "conversations" | "chats" = single.sourceCollection || (single.isLegacy ? "chats" : "conversations");
      const singleDb: ChatDbSource = single.sourceDb || "primary";
      const singleSources = buildChatSources(single);
      consolidated.push({
        ...single,
        unreadCount: unread,
        ...(Object.keys(mentions).length > 0 ? { unreadMentionCount: mentions } : {}),
        isLegacy: singleColl === "chats",
        sourceDb: singleDb,
        sourceCollection: singleColl,
        mergedChatIds: Array.from(new Set(singleSources.map((s) => s.id))),
        mergedSources: singleSources,
        otherUserId: (single as any).otherUserId || otherId || undefined
      } as Chat);
      continue;
    }

    // Multiple documents found for the EXACT same 2 participant UIDs!
    // Sort group to pick the best primary document:
    // 1. Real message content over empty / "Conversation initiated" placeholder stubs
    // 2. Newest timestamp
    // 3. Non-empty last message
    // 4. Preferred 'conversations' collection over legacy 'chats'
    // 5. Preferred primary DB over legacyDefault DB
    // 6. Preferred canonical ID (uidA_uidB)
    const sortedGroup = [...group].sort((a, b) => {
      const hasRealA = !isPlaceholderConversationPreview(a.lastMessage);
      const hasRealB = !isPlaceholderConversationPreview(b.lastMessage);
      if (hasRealA !== hasRealB) return hasRealA ? -1 : 1;

      const timeA = getTimestampMs(a.lastMessageAt || a.lastMessageTime || a.updatedAt || a.createdAt);
      const timeB = getTimestampMs(b.lastMessageAt || b.lastMessageTime || b.updatedAt || b.createdAt);
      if (timeB !== timeA) return timeB - timeA;

      const hasMsgA = Boolean(a.lastMessage && a.lastMessage.trim().length > 0);
      const hasMsgB = Boolean(b.lastMessage && b.lastMessage.trim().length > 0);
      if (hasMsgA !== hasMsgB) return hasMsgA ? -1 : 1;

      if (Boolean(a.isLegacy) !== Boolean(b.isLegacy)) return a.isLegacy ? 1 : -1;

      const dbA = a.sourceDb || "primary";
      const dbB = b.sourceDb || "primary";
      if (dbA !== dbB) return dbA === "primary" ? -1 : 1;

      if (a.id === key) return -1;
      if (b.id === key) return 1;
      return 0;
    });

    const primary = sortedGroup[0];
    const sourceMap = new Map<string, ChatSourceRef>();
    for (const c of sortedGroup) {
      for (const src of buildChatSources(c)) {
        const srcKey = `${src.dbSource}:${src.collection}:${src.id}`;
        if (!sourceMap.has(srcKey)) {
          sourceMap.set(srcKey, src);
        }
      }
    }
    const mergedSources = Array.from(sourceMap.values());
    const allMergedIds = Array.from(new Set(mergedSources.map((s) => s.id)));

    // Merge unread counts & unread mention counts (including legacy dotted fields)
    const mergedUnread: Record<string, number> = {};
    const mergedUnreadMentions: Record<string, number> = {};
    for (const c of group) {
      const { unread, mentions } = extractUnreadMaps(c);
      for (const [uid, count] of Object.entries(unread)) {
        mergedUnread[uid] = (mergedUnread[uid] || 0) + count;
      }
      for (const [uid, count] of Object.entries(mentions)) {
        mergedUnreadMentions[uid] = (mergedUnreadMentions[uid] || 0) + count;
      }
    }

    const mergedPinned = Array.from(new Set(group.flatMap((c) => c.pinnedUsers || [])));
    const mergedArchived = Array.from(new Set(group.flatMap((c) => c.archivedUsers || [])));
    const mergedMuted = Array.from(new Set(group.flatMap((c) => c.mutedUsers || [])));
    const mergedRequestDeletedBy = Array.from(new Set(group.flatMap((c) => c.requestDeletedBy || [])));

    // Choose best lastMessage and timestamps (never overwrite a real message with a placeholder stub)
    const realDoc = sortedGroup.find((c) => !isPlaceholderConversationPreview(c.lastMessage));
    const bestLastMessage =
      (!isPlaceholderConversationPreview(primary.lastMessage) ? primary.lastMessage : realDoc?.lastMessage) ||
      primary.lastMessage ||
      group.find((c) => c.lastMessage && c.lastMessage.trim().length > 0)?.lastMessage ||
      "";
    const bestSourceDoc = !isPlaceholderConversationPreview(primary.lastMessage) ? primary : (realDoc || primary);
    const bestLastMessageSenderId = bestSourceDoc.lastMessageSenderId || group.find((c) => c.lastMessageSenderId)?.lastMessageSenderId || "";
    const bestLastMessageTime = bestSourceDoc.lastMessageTime || bestSourceDoc.lastMessageAt || primary.lastMessageTime || primary.lastMessageAt || new Date();
    const bestLastMessageAt = bestSourceDoc.lastMessageAt || bestSourceDoc.lastMessageTime || primary.lastMessageAt || primary.lastMessageTime || bestLastMessageTime;
    const bestUpdatedAt = primary.updatedAt || bestLastMessageAt || new Date();
    const bestCreatedAt = primary.createdAt || bestLastMessageTime || new Date();
    const bestHasMention = primary.lastMessageHasMention ?? group.find((c) => c.lastMessageHasMention !== undefined)?.lastMessageHasMention;

    // Preserve Instagram message request fields (prefer accepted if any doc in pair was accepted)
    const bestRequestStatus =
      group.find((c) => c.requestStatus === "accepted")?.requestStatus ||
      primary.requestStatus ||
      group.find((c) => c.requestStatus)?.requestStatus;
    const reqSourceDoc = group.find((c) => c.requestStatus === bestRequestStatus) || primary;
    const bestRequestedBy = reqSourceDoc.requestedBy || primary.requestedBy || group.find((c) => c.requestedBy)?.requestedBy;
    const bestRequestedTo = reqSourceDoc.requestedTo || primary.requestedTo || group.find((c) => c.requestedTo)?.requestedTo;
    const bestIsRequest =
      bestRequestStatus === "accepted"
        ? false
        : reqSourceDoc.isRequest !== undefined
        ? reqSourceDoc.isRequest
        : group.find((c) => c.isRequest !== undefined)?.isRequest;

    const otherId = currentUserId ? getOtherParticipantId(primary, currentUserId) : undefined;
    const primaryCollection: "conversations" | "chats" = primary.sourceCollection || (primary.isLegacy ? "chats" : "conversations");
    const primaryDb: ChatDbSource = primary.sourceDb || "primary";

    consolidated.push({
      ...primary,
      id: primary.id,
      participantIds: Array.isArray(primary.participantIds) && primary.participantIds.length >= 2 
        ? primary.participantIds 
        : key.includes("_") ? key.split("_") : primary.participantIds,
      lastMessage: bestLastMessage,
      lastMessageSenderId: bestLastMessageSenderId,
      lastMessageTime: bestLastMessageTime,
      lastMessageAt: bestLastMessageAt,
      updatedAt: bestUpdatedAt,
      createdAt: bestCreatedAt,
      unreadCount: mergedUnread,
      unreadMentionCount: Object.keys(mergedUnreadMentions).length > 0 ? mergedUnreadMentions : undefined,
      lastMessageHasMention: bestHasMention,
      pinnedUsers: mergedPinned.length > 0 ? mergedPinned : undefined,
      archivedUsers: mergedArchived.length > 0 ? mergedArchived : undefined,
      mutedUsers: mergedMuted.length > 0 ? mergedMuted : undefined,
      requestStatus: bestRequestStatus,
      requestedBy: bestRequestedBy,
      requestedTo: bestRequestedTo,
      isRequest: bestIsRequest,
      requestDeletedBy: mergedRequestDeletedBy.length > 0 ? mergedRequestDeletedBy : undefined,
      mergedChatIds: allMergedIds,
      mergedSources,
      isLegacy: primaryCollection === "chats",
      sourceDb: primaryDb,
      sourceCollection: primaryCollection,
      otherUserId: (primary as any).otherUserId || otherId || undefined
    } as Chat);
  }

  return consolidated;
};

export interface CachedConversationEntry {
  chatId: string;
  isLegacy: boolean;
  sourceDb: ChatDbSource;
  requestStatus?: "pending" | "accepted" | "declined" | "deleted";
  requestedBy?: string;
  requestedTo?: string;
  isRequest?: boolean;
}

// In-memory cache for persisted conversation IDs and in-flight promises to eliminate redundant Firestore queries
const resolvedConversationCache = new Map<string, CachedConversationEntry>();
const inFlightConversationPromises = new Map<string, Promise<GetOrCreateConversationResult>>();

export const invalidateResolvedConversationCache = (uidA?: string | null, uidB?: string | null): void => {
  if (!uidA || !uidB) return;
  const canonical = getCanonicalParticipantKey(uidA, uidB);
  if (!canonical) return;
  resolvedConversationCache.delete(`${uidA.trim()}::${canonical}`);
  resolvedConversationCache.delete(`${uidB.trim()}::${canonical}`);
  const pairKey = getMutualCacheKey(uidA, uidB);
  for (const key of Array.from(callEligibilityCache.keys())) {
    if (key.startsWith(`${pairKey}::`)) {
      callEligibilityCache.delete(key);
    }
  }
};

export const updateResolvedConversationCache = (
  uidA: string,
  uidB: string,
  entry: Partial<CachedConversationEntry> & { chatId: string }
): void => {
  const canonical = getCanonicalParticipantKey(uidA, uidB);
  if (!canonical) return;
  const keys = [`${uidA.trim()}::${canonical}`, `${uidB.trim()}::${canonical}`];
  for (const key of keys) {
    const prev = resolvedConversationCache.get(key);
    resolvedConversationCache.set(key, {
      chatId: entry.chatId || prev?.chatId || canonical,
      isLegacy: entry.isLegacy ?? prev?.isLegacy ?? false,
      sourceDb: entry.sourceDb ?? prev?.sourceDb ?? "primary",
      requestStatus: entry.requestStatus ?? prev?.requestStatus,
      requestedBy: entry.requestedBy ?? prev?.requestedBy,
      requestedTo: entry.requestedTo ?? prev?.requestedTo,
      isRequest: entry.isRequest ?? prev?.isRequest,
    });
  }
};

export interface GetOrCreateConversationResult {
  chatId: string;
  isNew: boolean;
  isUnsavedStub?: boolean;
  isLegacy: boolean;
  sourceDb: ChatDbSource;
  requestStatus?: "pending" | "accepted" | "declined" | "deleted";
  requestedBy?: string;
  requestedTo?: string;
  isRequest?: boolean;
}

export interface GetOrCreateConversationOptions {
  createIfMissing?: boolean;
  bypassCache?: boolean;
}

const isUserPairBlockedStrict = async (
  uidA: string,
  uidB: string
): Promise<{ blocked: boolean; error: boolean; quotaError: boolean }> => {
  const isQuotaErr = (err: unknown): boolean => {
    const msg = String((err as any)?.message || "");
    const code = String((err as any)?.code || "").toLowerCase();
    return (
      code === "resource-exhausted" ||
      code.endsWith("/resource-exhausted") ||
      /quota.*exceeded|free daily read units/i.test(msg)
    );
  };
  let sawError = false;
  let sawQuotaError = false;
  const checkOne = async (ownerUid: string, targetUid: string): Promise<boolean> => {
    try {
      const snap = await getDoc(doc(db, "users", ownerUid, "blockedUsers", targetUid));
      return snap.exists();
    } catch (err) {
      sawError = true;
      if (isQuotaErr(err)) sawQuotaError = true;
      console.warn("[CallEligibility] Firestore read failed", {
        operation: "get",
        path: "users/{uid}/blockedUsers/{otherUid}",
        code: String((err as any)?.code || (err as any)?.name || "unknown"),
      });
      logWarn("chat.blockStatus.read", err);
      return false;
    }
  };
  const [aBlockedB, bBlockedA] = await Promise.all([
    checkOne(uidA, uidB),
    checkOne(uidB, uidA),
  ]);
  return { blocked: Boolean(aBlockedB || bBlockedA), error: sawError, quotaError: sawQuotaError };
};

const isUserPairBlocked = async (uidA: string, uidB: string): Promise<boolean> => {
  const res = await isUserPairBlockedStrict(uidA, uidB);
  return res.blocked;
};

const isUserDeletedStrict = async (
  uid: string
): Promise<{ deleted: boolean; error: boolean; quotaError: boolean }> => {
  const cleanUid = (uid || "").trim();
  if (!cleanUid) return { deleted: false, error: false, quotaError: false };
  try {
    const snap = await getDoc(doc(db, "deletedUsers", cleanUid));
    return {
      deleted: Boolean(snap.exists() && snap.data()?.deleted !== false),
      error: false,
      quotaError: false,
    };
  } catch (err) {
    const msg = String((err as any)?.message || "");
    const code = String((err as any)?.code || "").toLowerCase();
    const quotaError =
      code === "resource-exhausted" ||
      code.endsWith("/resource-exhausted") ||
      /quota.*exceeded|free daily read units/i.test(msg);
    console.warn("[CallEligibility] Firestore read failed", {
      operation: "get",
      path: "deletedUsers/{uid}",
      code: code || "unknown",
    });
    logWarn("chat.deletedUser.read", err);
    return { deleted: false, error: true, quotaError };
  }
};

export const isUserDeleted = async (uid: string): Promise<boolean> => {
  const res = await isUserDeletedStrict(uid);
  return res.deleted;
};

const isVerifiedActiveSwapSession = (
  sData: Record<string, any> | null | undefined,
  callerId: string,
  receiverId: string
): boolean => {
  if (!sData || typeof sData !== "object") return false;
  const participants = new Set<string>(
    [
      sData.teacherId,
      sData.learnerId,
      sData.studentId,
      ...(Array.isArray(sData.participantIds) ? sData.participantIds : []),
    ].filter((x): x is string => typeof x === "string" && x.length > 0)
  );
  if (!participants.has(callerId) || !participants.has(receiverId)) return false;
  const sStatus = String(sData.status || "").trim().toLowerCase();
  if (sStatus === "accepted" || sStatus === "confirmed") {
    return true;
  }
  const hasAcceptedBy = typeof sData.acceptedBy === "string" && sData.acceptedBy.trim().length > 0;
  return (
    hasAcceptedBy &&
    !["cancelled", "declined", "rejected", "deleted", "completed", "pending", "requested"].includes(sStatus)
  );
};

export const verifyCallEligibility = async (params: {
  callerId: string;
  receiverId: string;
  conversationId?: string;
  sessionId?: string;
  bypassCache?: boolean;
}): Promise<CallEligibilityResult> => {
  const callerId = (params.callerId || "").trim();
  const receiverId = (params.receiverId || "").trim();
  if (!callerId || !receiverId || callerId === receiverId) {
    return { allowed: false, reason: "Invalid call participants." };
  }

  const bypassCache = Boolean(params.bypassCache);
  const sessionId = (params.sessionId || "").trim();
  const isRealSwapSession = Boolean(
    sessionId &&
      !sessionId.startsWith("chat_") &&
      !sessionId.startsWith("call_") &&
      !sessionId.startsWith("sess_chat_") &&
      !sessionId.startsWith("sess_call_")
  );
  const pairKey = getMutualCacheKey(callerId, receiverId);
  const cacheKey = `${pairKey}::${callerId}::${params.conversationId?.trim() || ""}::${isRealSwapSession ? sessionId : ""}`;

  if (!bypassCache) {
    const cachedEntry = callEligibilityCache.get(cacheKey);
    if (cachedEntry && Date.now() - cachedEntry.cachedAt < CALL_ELIGIBILITY_CACHE_TTL_MS) {
      return cachedEntry.result;
    }

    const existingInFlight = inFlightCallEligibilityChecks.get(cacheKey);
    if (existingInFlight) {
      return existingInFlight;
    }
  }

  const runCheck = async (): Promise<CallEligibilityResult> => {
    let sawQuotaError = false;
    const isQuotaErr = (err: unknown): boolean => {
      const msg = String((err as any)?.message || "");
      const code = String((err as any)?.code || "").toLowerCase();
      return (
        code === "resource-exhausted" ||
        code.endsWith("/resource-exhausted") ||
        /quota.*exceeded|free daily read units/i.test(msg)
      );
    };

    const [callerDelRes, receiverDelRes, blockRes] = await Promise.all([
      isUserDeletedStrict(callerId),
      isUserDeletedStrict(receiverId),
      isUserPairBlockedStrict(callerId, receiverId),
    ]);
    if (callerDelRes.deleted || receiverDelRes.deleted) {
      return { allowed: false, reason: "This account has been deleted. Calls are disabled." };
    }
    if (blockRes.blocked) {
      return { allowed: false, reason: "Calls are restricted due to an active block." };
    }
    if (callerDelRes.quotaError || receiverDelRes.quotaError || blockRes.quotaError) {
      return {
        allowed: false,
        reason: "Daily database quota exceeded. Please try again later or upgrade the Firebase plan.",
      };
    }
    if (callerDelRes.error || receiverDelRes.error || blockRes.error) {
      return { allowed: false, reason: "Unable to verify call safety status. Please try again." };
    }

    if (isRealSwapSession) {
      try {
        const sessSnap = await getDoc(doc(db, "sessions", sessionId));
        if (sessSnap.exists()) {
          if (isVerifiedActiveSwapSession(sessSnap.data() || {}, callerId, receiverId)) {
            return { allowed: true };
          }
        }
      } catch (err) {
        if (isQuotaErr(err)) sawQuotaError = true;
        console.warn("[CallEligibility] Firestore read failed", {
          operation: "get",
          path: "sessions/{sessionId}",
          code: String((err as any)?.code || (err as any)?.name || "unknown"),
        });
        logWarn("call.eligibility.sessionCheck", err);
      }
    }

    const canonicalId = getCanonicalParticipantKey(callerId, receiverId);
    const explicitConvId = params.conversationId?.trim();
    const candidateIds = Array.from(
      new Set([explicitConvId, canonicalId].filter((x): x is string => Boolean(x)))
    );

    const isConvMatchingPair = (cId: string, data: any): boolean => {
      if (Array.isArray(data?.participantIds) && data.participantIds.length > 0) {
        return data.participantIds.includes(callerId) && data.participantIds.includes(receiverId);
      }
      return cId === canonicalId || cId === `${receiverId}_${callerId}`;
    };

    const evaluateConvSnapshots = (
      snapshots: Array<{ id: string; data: any }>
    ): { allowed: boolean; reason?: string } | null => {
      const matching = snapshots.filter((s) => isConvMatchingPair(s.id, s.data));
      for (const { data } of matching) {
        if (Array.isArray(data?.deletedParticipantIds) && data.deletedParticipantIds.length > 0) {
          return { allowed: false, reason: "This account has been deleted. Calls are disabled." };
        }
        if (data?.requestStatus === "declined" || data?.requestStatus === "deleted") {
          return { allowed: false, reason: "Message request was declined." };
        }
      }
      for (const { data } of matching) {
        if (data?.requestStatus === "pending" || data?.isRequest === true) {
          return { allowed: false, reason: "Calls are disabled until the message request is accepted." };
        }
      }
      for (const { data } of matching) {
        if (data?.requestStatus === "accepted") {
          return { allowed: true };
        }
      }
      for (const { data } of matching) {
        if (
          !data?.requestStatus &&
          !data?.isRequest &&
          data?.lastMessageSenderId &&
          data.lastMessageSenderId !== callerId &&
          !isPlaceholderConversationPreview(data?.lastMessage)
        ) {
          return { allowed: true };
        }
      }
      return null;
    };

    const readConvDocs = async (targetDb: Firestore): Promise<Array<{ id: string; data: any }>> => {
      const snaps: Array<{ id: string; data: any }> = [];
      await Promise.all(
        candidateIds.flatMap((cId) =>
          (["conversations", "chats"] as const).map(async (coll) => {
            try {
              const snap = await getDoc(doc(targetDb, coll, cId));
              if (snap.exists()) {
                snaps.push({ id: cId, data: snap.data() });
              }
            } catch (err) {
              if (isQuotaErr(err)) sawQuotaError = true;
              console.warn("[CallEligibility] Firestore read failed", {
                operation: "get",
                path: `${coll}/{conversationId}`,
                code: String((err as any)?.code || (err as any)?.name || "unknown"),
              });
              logWarn("call.eligibility.convRead", err);
            }
          })
        )
      );
      return snaps;
    };

    const primaryDecision = evaluateConvSnapshots(await readConvDocs(db));
    if (primaryDecision) {
      return primaryDecision;
    }

    const followProof = await resolveMutualFollowProof(callerId, receiverId);
    if (followProof.mutual) {
      return { allowed: true, followProofHint: followProof.hint };
    }

    if (sawQuotaError) {
      return {
        allowed: false,
        reason: "Daily database quota exceeded. Please try again later or upgrade the Firebase plan.",
      };
    }

    return {
      allowed: false,
      reason: "Calls are only allowed between mutual followers or after a message request is accepted.",
    };
  };

  if (bypassCache) {
    return runCheck();
  }

  const promise = runCheck()
    .then((result) => {
      if (
        !result.reason?.includes("Daily database quota exceeded") &&
        !result.reason?.includes("Unable to verify call safety status")
      ) {
        callEligibilityCache.set(cacheKey, { result, cachedAt: Date.now() });
      }
      return result;
    })
    .finally(() => {
      inFlightCallEligibilityChecks.delete(cacheKey);
    });

  inFlightCallEligibilityChecks.set(cacheKey, promise);
  return promise;
};

/**
 * Read-only conversation resolver.
 * Finds any existing canonical or legacy conversation for (currentUserId, otherUserId).
 * If none exists, returns an unsaved canonical preview with live mutual-follow request status
 * WITHOUT creating any Firestore document.
 */
export const resolveConversationPreview = async (
  currentUserId: string,
  otherUserId: string,
  options?: { bypassFollowCache?: boolean }
): Promise<GetOrCreateConversationResult> => {
  return getOrCreateConversation(currentUserId, otherUserId, undefined, undefined, {
    createIfMissing: false,
    bypassCache: options?.bypassFollowCache ?? true,
  });
};

/**
 * Retrieves an existing conversation or (only when `createIfMissing` is true or a non-empty `initialLastMessage` is supplied)
 * atomically creates ONE canonical conversation for the two Firebase UIDs.
 *
 * Strictly enforces mutual-follow DM privacy when creating or previewing a new conversation:
 * - Mutual follow (A -> B AND B -> A) => accepted direct inbox chat
 * - One-sided follow or no follow => pending Message Request
 */
export const getOrCreateConversation = async (
  currentUserId: string,
  otherUserId: string,
  initialLastMessage?: string,
  _requestOptions?: {
    requestStatus?: "pending" | "accepted" | "declined" | "deleted";
    requestedBy?: string;
    requestedTo?: string;
    isRequest?: boolean;
  },
  options?: GetOrCreateConversationOptions
): Promise<GetOrCreateConversationResult> => {
  if (!currentUserId || !otherUserId) {
    throw new Error("Missing participant ID for conversation");
  }

  const cleanCurrent = currentUserId.trim();
  const cleanOther = otherUserId.trim();

  if (cleanCurrent === cleanOther) {
    throw new Error("Cannot create conversation with oneself");
  }

  const shouldCreateIfMissing =
    options?.createIfMissing !== undefined
      ? options.createIfMissing
      : Boolean(typeof initialLastMessage === "string" && initialLastMessage.trim().length > 0);

  const participantIds = [cleanCurrent, cleanOther].sort();
  const canonicalChatId = participantIds.join("_");
  const cacheKey = `${cleanCurrent}::${canonicalChatId}`;

  // 0. Check in-memory resolved cache (only bypass when explicitly requested or when unaccepted status may have changed)
  const cached = resolvedConversationCache.get(cacheKey);
  if (cached && !options?.bypassCache && cached.requestStatus === "accepted") {
    return {
      chatId: cached.chatId,
      isNew: false,
      isUnsavedStub: false,
      isLegacy: cached.isLegacy,
      sourceDb: cached.sourceDb,
      requestStatus: cached.requestStatus,
      requestedBy: cached.requestedBy,
      requestedTo: cached.requestedTo,
      isRequest: cached.isRequest,
    };
  }

  const inFlightKey = `${cacheKey}::${shouldCreateIfMissing ? "create" : "read"}`;
  if (inFlightConversationPromises.has(inFlightKey)) {
    return inFlightConversationPromises.get(inFlightKey)!;
  }

  const pickBestMatch = (
    candidates: Array<{ chatId: string; isLegacy: boolean; sourceDb: ChatDbSource; data: any }>
  ): CachedConversationEntry | null => {
    const valid = candidates.filter((c) => {
      const pIds = c.data?.participantIds;
      return !Array.isArray(pIds) || pIds.includes(cleanCurrent);
    });
    if (valid.length === 0) return null;
    valid.sort((a, b) => {
      const realA = !isPlaceholderConversationPreview(a.data?.lastMessage);
      const realB = !isPlaceholderConversationPreview(b.data?.lastMessage);
      if (realA !== realB) return realA ? -1 : 1;
      const tA = getTimestampMs(a.data?.lastMessageAt || a.data?.lastMessageTime || a.data?.updatedAt || a.data?.createdAt);
      const tB = getTimestampMs(b.data?.lastMessageAt || b.data?.lastMessageTime || b.data?.updatedAt || b.data?.createdAt);
      if (tB !== tA) return tB - tA;
      if (a.sourceDb !== b.sourceDb) return a.sourceDb === "primary" ? -1 : 1;
      if (a.isLegacy !== b.isLegacy) return a.isLegacy ? 1 : -1;
      return 0;
    });
    const best = valid[0];
    return {
      chatId: best.chatId,
      isLegacy: best.isLegacy,
      sourceDb: best.sourceDb,
      requestStatus: best.data?.requestStatus,
      requestedBy: best.data?.requestedBy,
      requestedTo: best.data?.requestedTo,
      isRequest: best.data?.isRequest,
    };
  };

  const executionPromise = (async (): Promise<GetOrCreateConversationResult> => {
    // 1. Parallel check for canonical document across primary and legacy "(default)" DBs
    try {
      const canonicalReads: Array<Promise<{ chatId: string; isLegacy: boolean; sourceDb: ChatDbSource; snap: any } | null>> = [
        getDoc(doc(db, "conversations", canonicalChatId))
          .then((snap) => (snap.exists() ? { chatId: canonicalChatId, isLegacy: false, sourceDb: "primary" as ChatDbSource, snap } : null))
          .catch((err) => {
            logWarn("chat.conversation.read", err);
            return null;
          }),
        getDoc(doc(db, "chats", canonicalChatId))
          .then((snap) => (snap.exists() ? { chatId: canonicalChatId, isLegacy: true, sourceDb: "primary" as ChatDbSource, snap } : null))
          .catch((err) => {
            logWarn("chat.conversation.read", err);
            return null;
          }),
      ];

      const settledCanonical = await Promise.all(canonicalReads);
      const foundCanonical = settledCanonical
        .filter((item): item is NonNullable<typeof item> => Boolean(item))
        .map((item) => ({
          chatId: item.chatId,
          isLegacy: item.isLegacy,
          sourceDb: item.sourceDb,
          data: item.snap.data(),
        }));

      const bestCanonical = pickBestMatch(foundCanonical);
      if (bestCanonical) {
        resolvedConversationCache.set(cacheKey, bestCanonical);
        return { ...bestCanonical, isNew: false, isUnsavedStub: false };
      }
    } catch (e) {
      console.warn("Could not check canonical conversation docs in parallel:", e);
    }

    // 2. Query participantIds across both DBs & collections if not found by canonical ID
    try {
      const queries: Array<Promise<Array<{ chatId: string; isLegacy: boolean; sourceDb: ChatDbSource; data: any }>>> = [
        getDocs(query(collection(db, "conversations"), where("participantIds", "array-contains", cleanCurrent), limit(50)))
          .then((snap) =>
            snap.docs
              .filter((d) => Array.isArray(d.data()?.participantIds) && d.data().participantIds.includes(cleanOther))
              .map((d) => ({ chatId: d.id, isLegacy: false, sourceDb: "primary" as ChatDbSource, data: d.data() }))
          )
          .catch(() => []),
        getDocs(query(collection(db, "chats"), where("participantIds", "array-contains", cleanCurrent), limit(50)))
          .then((snap) =>
            snap.docs
              .filter((d) => Array.isArray(d.data()?.participantIds) && d.data().participantIds.includes(cleanOther))
              .map((d) => ({ chatId: d.id, isLegacy: true, sourceDb: "primary" as ChatDbSource, data: d.data() }))
          )
          .catch(() => []),
      ];

      const queryResults = (await Promise.all(queries)).flat();
      const bestQueried = pickBestMatch(queryResults);
      if (bestQueried) {
        resolvedConversationCache.set(cacheKey, bestQueried);
        return { ...bestQueried, isNew: false, isUnsavedStub: false };
      }
    } catch (e) {
      console.warn("Could not query existing conversations by participantIds:", e);
    }

    // 3. No conversation exists anywhere: strictly check mutual follow from Firestore
    const isMutual = await checkMutualFollowStatus(cleanCurrent, cleanOther, { bypassCache: true });
    const initialRequestFields = buildInitialRequestFields(cleanCurrent, cleanOther, isMutual);

    // Read-only preview mode: DO NOT write an empty conversation doc to Firestore
    if (!shouldCreateIfMissing) {
      return {
        chatId: canonicalChatId,
        isNew: true,
        isUnsavedStub: true,
        isLegacy: false,
        sourceDb: "primary",
        ...initialRequestFields,
      };
    }

    if (await isUserPairBlocked(cleanCurrent, cleanOther)) {
      throw new Error("Messaging is restricted due to an active block.");
    }

    const convRef = doc(db, "conversations", canonicalChatId);
    const txOutcome = await runTransaction(db, async (tx) => {
      const existingSnap = await tx.get(convRef);
      if (existingSnap.exists()) {
        const existingData = existingSnap.data() || {};
        return {
          created: false,
          entry: {
            chatId: canonicalChatId,
            isLegacy: false,
            sourceDb: "primary" as ChatDbSource,
            requestStatus: existingData.requestStatus,
            requestedBy: existingData.requestedBy,
            requestedTo: existingData.requestedTo,
            isRequest: existingData.isRequest,
          } as CachedConversationEntry,
        };
      }

      const now = new Date();
      const initData: Record<string, any> = {
        id: canonicalChatId,
        participantIds,
        lastMessage: initialLastMessage ?? "",
        lastMessageSenderId: cleanCurrent,
        lastMessageTime: now,
        lastMessageAt: now,
        updatedAt: now,
        createdAt: now,
        unreadCount: {
          [cleanCurrent]: 0,
          [cleanOther]: 0,
        },
        ...initialRequestFields,
      };

      tx.set(convRef, initData);
      return {
        created: true,
        entry: {
          chatId: canonicalChatId,
          isLegacy: false,
          sourceDb: "primary" as ChatDbSource,
          ...initialRequestFields,
        } as CachedConversationEntry,
      };
    });

    if (txOutcome.created) {
      await Promise.all(
        participantIds.map((uid) => {
          const memberId = `${canonicalChatId}_${uid}`;
          return setDoc(doc(db, "conversationMembers", memberId), {
            id: memberId,
            conversationId: canonicalChatId,
            userId: uid,
            joinedAt: new Date(),
          }).catch((e) => console.warn("Could not write conversationMembers normalization:", e));
        })
      );
    }

    resolvedConversationCache.set(cacheKey, txOutcome.entry);
    return {
      ...txOutcome.entry,
      isNew: txOutcome.created,
      isUnsavedStub: false,
    };
  })();

  inFlightConversationPromises.set(inFlightKey, executionPromise);

  try {
    const result = await executionPromise;
    return result;
  } finally {
    inFlightConversationPromises.delete(inFlightKey);
  }
};
