import { useSyncExternalStore } from "react";
import { Message, UserProfile } from "../types";

export interface CachedChatMessage extends Omit<Message, "timestamp"> {
  id: string;
  clientMsgId?: string;
  clientTimestamp?: number;
  createdAt?: unknown;
  timestamp?: unknown;
  deliveredAt?: unknown;
  readAt?: unknown;
  sourceDb?: "primary" | "legacyDefault";
  sourceCollection?: "conversations" | "chats" | string;
  sourceChatId?: string;
  isRead?: boolean;
  sendError?: boolean;
  _optimisticPending?: boolean;
  _hasPendingWrites?: boolean;
  _fromPush?: boolean;
  _syntheticPreview?: boolean;
  _receivedLocallyAt?: number;
  replyToId?: string;
  replyToText?: string;
  replyToSenderName?: string;
  replyToMedia?: "image" | "video" | "audio" | "file";
  replyToImageUrl?: string;
  isEdited?: boolean;
  isForwarded?: boolean;
  pinned?: boolean;
  imageUrl?: string;
  videoUrl?: string;
  mediaType?: "image" | "video";
  audioUrl?: string;
  fileUrl?: string;
  fileName?: string;
  fileSize?: number;
  isViewOnce?: boolean;
  viewMode?: "view_once" | "allow_replay" | "keep_in_chat";
  isOpened?: boolean;
  openedBy?: string[];
  replayCount?: Record<string, number>;
  starredBy?: string[];
  deliveredTo?: string[];
  readBy?: string[];
  deletedFor?: string[];
  deleted?: boolean;
  isDeleted?: boolean;
  reactions?: Record<string, string>;
  callData?: {
    callId?: string;
    callType?: "video" | "audio";
    status?:
      | "accepted"
      | "completed"
      | "ended"
      | "missed"
      | "unanswered"
      | "declined"
      | "failed";
    durationSeconds?: number;
    callerId?: string;
    callerName?: string;
    receiverId?: string;
    receiverName?: string;
  };
  faceOffShare?: {
    battleId: string;
    challengeTitle: string;
    skillName: string;
    creatorId?: string;
    creatorName: string;
    creatorPhoto?: string;
    opponentName?: string;
    status: string;
    battleMode?: "direct" | "open";
    thumbnailUrl?: string;
    videoUrl?: string;
  };
}

const EMPTY_CHAT_MESSAGES: CachedChatMessage[] = [];

let messagesByChat: Record<string, CachedChatMessage[]> = {};
let profilesById: Record<string, UserProfile> = {};

const chatListeners = new Map<string, Set<() => void>>();
const profileListeners = new Map<string, Set<() => void>>();
const allProfilesListeners = new Set<() => void>();

function notifyChatListeners(chatId: string) {
  const listeners = chatListeners.get(chatId);
  if (!listeners || listeners.size === 0) return;
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // INTENTIONAL: Subscriber errors must not break remaining cache store notifications.
    }
  });
}

function notifyProfileListeners(uid: string) {
  const listeners = profileListeners.get(uid);
  if (listeners && listeners.size > 0) {
    listeners.forEach((listener) => {
      try {
        listener();
      } catch {
        // INTENTIONAL: Subscriber errors must not break remaining profile store notifications.
      }
    });
  }
}

function notifyAllProfilesListeners() {
  if (allProfilesListeners.size === 0) return;
  allProfilesListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // INTENTIONAL: Subscriber errors must not break remaining profiles-map notifications.
    }
  });
}

export function getMessagesCacheSnapshot(): Record<string, CachedChatMessage[]> {
  return messagesByChat;
}

export function getCachedChatMessages(chatId: string): CachedChatMessage[] {
  if (!chatId) return EMPTY_CHAT_MESSAGES;
  return messagesByChat[chatId] || EMPTY_CHAT_MESSAGES;
}

export function setCachedChatMessages(chatId: string, messages: CachedChatMessage[]): boolean {
  if (!chatId) return false;
  if (messagesByChat[chatId] === messages) return false;
  messagesByChat = { ...messagesByChat, [chatId]: messages };
  notifyChatListeners(chatId);
  return true;
}

export function patchCachedChatMessagesBatch(
  entries: Record<string, CachedChatMessage[]>,
  options?: { preserveExisting?: boolean }
): string[] {
  const preserveExisting = Boolean(options?.preserveExisting);
  const changedChatIds: string[] = [];
  let nextMap: Record<string, CachedChatMessage[]> | null = null;

  for (const [chatId, messages] of Object.entries(entries)) {
    if (!chatId || !Array.isArray(messages)) continue;
    if (preserveExisting && messagesByChat[chatId]?.length) continue;
    if (messagesByChat[chatId] === messages) continue;
    if (!nextMap) nextMap = { ...messagesByChat };
    nextMap[chatId] = messages;
    changedChatIds.push(chatId);
  }

  if (!nextMap || changedChatIds.length === 0) return [];
  messagesByChat = nextMap;
  for (const chatId of changedChatIds) {
    notifyChatListeners(chatId);
  }
  return changedChatIds;
}

export function clearAllCachedMessages(): void {
  const previousIds = Object.keys(messagesByChat);
  if (previousIds.length === 0) return;
  messagesByChat = {};
  for (const chatId of previousIds) {
    notifyChatListeners(chatId);
  }
}

export function getProfilesCacheSnapshot(): Record<string, UserProfile> {
  return profilesById;
}

export function getCachedProfile(uid: string): UserProfile | undefined {
  if (!uid) return undefined;
  return profilesById[uid];
}

export function setCachedProfile(uid: string, profile: UserProfile): boolean {
  if (!uid) return false;
  if (profilesById[uid] === profile) return false;
  profilesById = { ...profilesById, [uid]: profile };
  notifyProfileListeners(uid);
  notifyAllProfilesListeners();
  return true;
}

export function setCachedProfilesBatch(updates: Record<string, UserProfile>): string[] {
  const changedUids: string[] = [];
  let nextMap: Record<string, UserProfile> | null = null;
  for (const [uid, profile] of Object.entries(updates)) {
    if (!uid || !profile) continue;
    if (profilesById[uid] === profile) continue;
    if (!nextMap) nextMap = { ...profilesById };
    nextMap[uid] = profile;
    changedUids.push(uid);
  }
  if (!nextMap || changedUids.length === 0) return [];
  profilesById = nextMap;
  for (const uid of changedUids) {
    notifyProfileListeners(uid);
  }
  notifyAllProfilesListeners();
  return changedUids;
}

export function replaceAllCachedProfiles(nextMap: Record<string, UserProfile>): void {
  const prevUids = new Set([...Object.keys(profilesById), ...Object.keys(nextMap)]);
  profilesById = nextMap;
  prevUids.forEach((uid) => {
    notifyProfileListeners(uid);
  });
  notifyAllProfilesListeners();
}

export function useChatMessagesCache(chatId: string | null | undefined): CachedChatMessage[] {
  const targetId = chatId || "";
  return useSyncExternalStore(
    (onStoreChange) => {
      if (!targetId) return () => {};
      let set = chatListeners.get(targetId);
      if (!set) {
        set = new Set();
        chatListeners.set(targetId, set);
      }
      set.add(onStoreChange);
      return () => {
        const cur = chatListeners.get(targetId);
        if (!cur) return;
        cur.delete(onStoreChange);
        if (cur.size === 0) {
          chatListeners.delete(targetId);
        }
      };
    },
    () => (targetId ? getCachedChatMessages(targetId) : EMPTY_CHAT_MESSAGES),
    () => (targetId ? getCachedChatMessages(targetId) : EMPTY_CHAT_MESSAGES)
  );
}

export function useCachedProfile(uid: string | null | undefined): UserProfile | undefined {
  const targetUid = (uid || "").trim();
  return useSyncExternalStore(
    (onStoreChange) => {
      if (!targetUid) return () => {};
      let set = profileListeners.get(targetUid);
      if (!set) {
        set = new Set();
        profileListeners.set(targetUid, set);
      }
      set.add(onStoreChange);
      return () => {
        const cur = profileListeners.get(targetUid);
        if (!cur) return;
        cur.delete(onStoreChange);
        if (cur.size === 0) {
          profileListeners.delete(targetUid);
        }
      };
    },
    () => (targetUid ? profilesById[targetUid] : undefined),
    () => (targetUid ? profilesById[targetUid] : undefined)
  );
}

export function useProfilesCacheMap(): Record<string, UserProfile> {
  return useSyncExternalStore(
    (onStoreChange) => {
      allProfilesListeners.add(onStoreChange);
      return () => {
        allProfilesListeners.delete(onStoreChange);
      };
    },
    () => profilesById,
    () => profilesById
  );
}
