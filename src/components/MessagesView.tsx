import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from "react";
import { 
  collection, 
  query, 
  onSnapshot, 
  doc, 
  getDoc, 
  setDoc, 
  deleteDoc, 
  updateDoc, 
  orderBy, 
  limit, 
  limitToLast,
  endBefore,
  addDoc, 
  where,
  getDocs,
  writeBatch,
  arrayUnion,
  arrayRemove,
  serverTimestamp,
  increment,
  FieldPath,
  deleteField
} from "firebase/firestore";
import { auth, db } from "../firebase";
import { useApp } from "../context/AppContext";
import { Chat, ChatDbSource, ChatSourceRef, Message, UserNote, UserProfile } from "../types";
import { searchUsers } from "../services/userSearchService";
import {
  buildInitialRequestFields,
  canCallInConversation,
  checkMutualFollowStatus,
  getCachedMutualFollowStatus,
  getCanonicalParticipantKey,
  getFirestoreForChatSource,
  getOrCreateConversation,
  getTimestampMs,
  invalidateResolvedConversationCache,
  isDeclinedOrDeletedRequest,
  isOutgoingPendingRequestForUser,
  isPendingMessageRequestForUser,
  isUserDeleted,
  resolveConversationPreview,
  resolveMessageRequestTransition,
  updateResolvedConversationCache,
} from "../utils/conversationUtils";
import { SmartImage } from "./SmartImage";
import { UserAvatar } from "./UserAvatar";
import { resolveUserAvatarUrl } from "../utils/avatar";
import { formatCallHistoryEvent, isCallLogMessage } from "../utils/activityNotifications";
import { PullToRefresh } from "./PullToRefresh";
import { useKeyboardViewport } from "../hooks/useKeyboardViewport";
import { useElasticOverscroll } from "../hooks/useElasticOverscroll";
import { logError, logWarn } from "../utils/logger";
import {
  isFirestoreQuotaBackoffActive,
  isFirestoreQuotaError,
  markFirestoreQuotaExceeded,
} from "../utils/profileLoader";
import { writeRateLimitedNotification } from "../utils/verifiedNotificationClient";
import { 
  Search, 
  ChevronLeft, 
  MoreVertical, 
  Send, 
  Paperclip, 
  Mic, 
  Image as ImageIcon, 
  Camera, 
  Smile, 
  Check, 
  CheckCheck, 
  Pin, 
  Trash2, 
  Edit3, 
  Copy, 
  Reply, 
  Forward,
  CheckSquare,
  ArrowRight, 
  Archive, 
  Bell, 
  BellOff, 
  SearchIcon, 
  FileText, 
  Download, 
  Play, 
  Pause, 
  X, 
  MoreHorizontal, 
  CheckCircle,
  HelpCircle,
  Loader2,
  Lock,
  ArrowUpRight,
  ArrowDownLeft,
  Maximize2,
  User,
  Info,
  ShieldAlert,
  Ban,
  MessageSquare,
  ChevronRight,
  Inbox,
  Clock,
  Slash,
  ChevronDown,
  Phone,
  PhoneMissed,
  PhoneIncoming,
  PhoneOutgoing,
  Video,
  Star,
  Palette,
  UserCheck,
  SquarePen,
  Plus,
  RotateCcw,
  Keyboard,
  Square
} from "lucide-react";
import { motion, AnimatePresence, useMotionValue, useTransform, animate } from "motion/react";
import type RecordRTCType from "recordrtc";
import SkeletonLoader, { LoadingTransition, Skeleton } from "./SkeletonLoader";
import BlockUserConfirmModal from "./BlockUserConfirmModal";
import { PremiumToast } from "./PremiumConfirmSheets";
import { useBackHandler } from "../utils/navigationManager";
import { Capacitor } from "@capacitor/core";
import { activeChatTrackingService } from "../services/activeChatTrackingService";
import { mobileForegroundService } from "../services/mobile/foregroundService";
import { getApiUrl } from "../utils/apiConfig";
import { dispatchPushNotification } from "../utils/pushDispatch";
import { useTabActive } from "../context/TabVisibilityContext";
import { 
  DeleteMessageConfirmModal, 
  isMessageDeleted, 
  MessageDeleteTarget 
} from "./chat/DeleteMessageConfirmModal";
import type { ForwardTargetChat } from "./chat/ForwardMessageModal";
const ForwardMessageModal = React.lazy(() =>
  import("./chat/ForwardMessageModal").then((m) => ({ default: m.ForwardMessageModal }))
);
import { SelectionHeader } from "./chat/SelectionHeader";
import { MessageContextMenu, ContextMenuMessage } from "./chat/MessageContextMenu";
import { AudioWaveformPlayer } from "./chat/AudioWaveformPlayer";
import { LinkPreviewCard } from "./chat/LinkPreviewCard";
import { extractFirstUrl } from "../utils/linkPreview";
import { WALLPAPER_PRESETS } from "./chat/wallpaperPresets";
const ChatWallpaperModal = React.lazy(() =>
  import("./chat/ChatWallpaperModal").then((m) => ({ default: m.ChatWallpaperModal }))
);
import {
  ChatWallpaperThemePalette,
  computeSyncChatWallpaperPalette,
  extractPaletteFromWallpaperImage,
  paletteToCssVariables,
} from "../utils/chatWallpaperTheme";
const StarredMessagesModal = React.lazy(() =>
  import("./chat/StarredMessagesModal").then((m) => ({ default: m.StarredMessagesModal }))
);
const MessageInfoModal = React.lazy(() =>
  import("./chat/MessageInfoModal").then((m) => ({ default: m.MessageInfoModal }))
);
const ChatGalleryModal = React.lazy(() =>
  import("./chat/ChatGalleryModal").then((m) => ({ default: m.ChatGalleryModal }))
);
const ChatInfoModal = React.lazy(() =>
  import("./chat/ChatInfoModal").then((m) => ({ default: m.ChatInfoModal }))
);
import { ReactionBurstEffect, emitReactionBurst } from "./chat/ReactionBurstEffect";
const ChatEmojiPicker = React.lazy(() =>
  import("./chat/ChatEmojiPicker").then((m) => ({ default: m.ChatEmojiPicker }))
);
import type { ViewOnceMode, EphemeralMediaType } from "./chat/InstagramCameraModal";
const InstagramCameraModal = React.lazy(() =>
  import("./chat/InstagramCameraModal").then((m) => ({ default: m.InstagramCameraModal }))
);
import {
  InstagramNotesTray,
  InstagramNoteComposerModal,
  InstagramNoteViewerModal,
  NoteTrayContact,
  getValidActiveNote,
} from "./chat/InstagramNotes";
const ViewOnceViewerModal = React.lazy(() =>
  import("./chat/ViewOnceViewerModal").then((m) => ({ default: m.ViewOnceViewerModal }))
);
import { formatChatText } from "../utils/textFormatter";
import { safeLocalStorage } from "../utils/safeStorage";
import { optimizeImage, applyCloudinaryAutoOptimization, applyCloudinaryVideoOptimization, getCloudinaryVideoPlaybackCandidates } from "../utils/imageCompressor";
import { uploadImageToCloudinary, isCloudinaryConfigured, getCloudinaryConfig } from "../utils/cloudinary";
import { isSafeUrl, sanitizeUrl } from "../utils/urlSecurity";
import {
  sanitizeDownloadFilename,
  triggerDirectFileDownload,
} from "../utils/fileDownload";
import { getSyncMemoryCachedMessages, readChatMessagesFromIdb } from "../utils/messageCacheDb";
import { getCachedChatMessages, getProfilesCacheSnapshot, useCachedProfile } from "../stores/appCacheStore";
import { MemoizedMessageRow, MessageRowActions } from "./chat/MemoizedMessageRow";

const EMPTY_PARTICIPANTS: string[] = [];

interface MessagesViewProps {
  currentUserId: string;
  initialChatId?: string | null;
  activeChatId?: string | null;
  onCloseChat?: () => void;
  onSelectUser?: (userId: string) => void;
  onChatSelect?: (chatId: string | null) => void;
  onActiveChatChange?: (hasActiveChat: boolean, chatId: string | null) => void;
  onStartCall?: (partnerUser: any, callType: "video" | "audio", conversationId: string) => void;
  isActive?: boolean;
}

interface ExtendedMessage extends Message {
  id: string;
  sourceDb?: ChatDbSource;
  sourceCollection?: string;
  sourceChatId?: string;
  createdAt?: any;
  clientTimestamp?: number;
  clientMsgId?: string;
  sendError?: boolean;
  _optimisticPending?: boolean;
  _hasPendingWrites?: boolean;
  _fromPush?: boolean;
  _syntheticPreview?: boolean;
  _receivedLocallyAt?: number;
  isRead?: boolean;
  replyToId?: string;
  replyToText?: string;
  replyToSenderName?: string;
  replyToMedia?: "image" | "video" | "audio" | "file";
  replyToImageUrl?: string;
  isEdited?: boolean;
  imageUrl?: string;
  videoUrl?: string;
  mediaType?: "image" | "video";
  audioUrl?: string;
  fileUrl?: string;
  fileName?: string;
  fileSize?: number;
  deletedFor?: string[];
  deleted?: boolean;
  isDeleted?: boolean;
  reactions?: Record<string, string>;
  pinned?: boolean;
  isForwarded?: boolean;
  starredBy?: string[];
  deliveredAt?: any;
  readAt?: any;
  isViewOnce?: boolean;
  viewMode?: "view_once" | "allow_replay" | "keep_in_chat";
  openedBy?: string[];
  openedAt?: any;
  replayCount?: Record<string, number>;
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
}

export const getMessageTimeMs = (msg: any): number => {
  if (!msg) return 0;
  const parseTs = (val: any): number => {
    if (!val) return 0;
    if (typeof val === "number") return val < 1e11 ? val * 1000 : val;
    if (typeof val.toMillis === "function") return val.toMillis();
    if (val.seconds !== undefined) return val.seconds * 1000 + (val.nanoseconds || 0) / 1e6;
    if (val instanceof Date) return val.getTime();
    if (typeof val === "string") {
      const parsed = Date.parse(val);
      return isNaN(parsed) ? 0 : parsed;
    }
    return 0;
  };
  return parseTs(msg.createdAt) || parseTs(msg.timestamp) || parseTs(msg.clientTimestamp) || 0;
};

const compareMessagesAsc = (a: ExtendedMessage, b: ExtendedMessage): number => {
  const tA = getMessageTimeMs(a);
  const tB = getMessageTimeMs(b);
  if (tA !== tB) return tA - tB;
  const cA = a.clientTimestamp || 0;
  const cB = b.clientTimestamp || 0;
  if (cA !== cB) return cA - cB;
  return String(a.clientMsgId || a.id).localeCompare(String(b.clientMsgId || b.id));
};

const formatChatDateDivider = (timeMs: number): string => {
  if (!timeMs) return "";
  const d = new Date(timeMs);
  if (isNaN(d.getTime())) return "";
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "Today";
  const yesterday = new Date();
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString([], {
    month: "long",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
};

const isEphemeralMediaMessage = (m?: { isViewOnce?: boolean; viewMode?: string } | null): boolean =>
  Boolean(m && (m.isViewOnce || m.viewMode === "view_once" || m.viewMode === "allow_replay"));

const getEffectiveViewMode = (m?: { viewMode?: string } | null): "view_once" | "allow_replay" =>
  m?.viewMode === "allow_replay" ? "allow_replay" : "view_once";

const getEphemeralViewsForUser = (m: ExtendedMessage, uid: string): number => {
  if (!uid) return 0;
  if (typeof m.replayCount?.[uid] === "number") return m.replayCount[uid];
  if (m.openedBy?.includes(uid)) return 1;
  return 0;
};

interface ExtendedChat extends Chat {
  id: string;
  otherUser?: UserProfile | null;
  isLegacy?: boolean;
  sourceDb?: ChatDbSource;
  sourceCollection?: "conversations" | "chats";
  otherUserId?: string;
  _isUnsavedStub?: boolean;
}

// Pure Helpers to reliably identify and resolve the other participant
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
  if (chat.requestedBy && chat.requestedBy.trim() !== cleanCurrent) {
    return chat.requestedBy.trim();
  }
  if (chat.requestedTo && chat.requestedTo.trim() !== cleanCurrent) {
    return chat.requestedTo.trim();
  }
  if (chat.id && chat.id.includes("_")) {
    const rawParts = chat.id.replace(/^chat_/, "").split("_").map((p) => p.trim()).filter(Boolean);
    const parts = rawParts.filter(
      (p) => p !== "direct" && p !== "chat" && p !== "legacy" && p !== "conv" && p !== "call" && p !== "sess"
    );
    const other = parts.find((p) => p !== cleanCurrent);
    if (other) return other;
  }
  return null;
};

export const isDeletedParticipant = (
  chat: ExtendedChat | null | undefined,
  uid: string | null | undefined,
  profile?: UserProfile | null,
  deletedMap?: Record<string, boolean>
): boolean => {
  if (!uid) return false;
  if (Array.isArray(chat?.deletedParticipantIds) && chat.deletedParticipantIds.includes(uid)) {
    return true;
  }
  if (deletedMap && deletedMap[uid]) return true;
  if (
    profile &&
    (profile.isDeleted === true ||
      profile.deleted === true ||
      profile.status === "deleted" ||
      (profile as any).accountStatus === "deleted")
  ) {
    return true;
  }
  return false;
};

export const resolveOtherUserProfile = (
  otherUserId: string | null | undefined,
  chat: ExtendedChat | null | undefined,
  profilesCache: Record<string, UserProfile> | undefined,
  chatProfiles: Record<string, UserProfile>
): UserProfile | null => {
  if (!otherUserId) return null;
  // 1. Check profilesCache
  if (profilesCache && profilesCache[otherUserId] && profilesCache[otherUserId].uid === otherUserId) {
    return profilesCache[otherUserId];
  }
  // 2. Check chatProfiles
  if (chatProfiles && chatProfiles[otherUserId] && chatProfiles[otherUserId].uid === otherUserId) {
    return chatProfiles[otherUserId];
  }
  // 3. Only use chat.otherUser if its UID strictly matches otherUserId (never if it's the current user)
  if (chat?.otherUser && chat.otherUser.uid === otherUserId) {
    return chat.otherUser;
  }
  return null;
};

// Memoized Chat Header Component

interface ChatHeaderProps {
  otherUserProfile: UserProfile | null;
  otherUserPresence: { status: string; lastSeen?: any } | null;
  onBackClick: () => void;
  onSearchInChatClick: () => void;
  onDropdownToggle: () => void;
  showOptionsDropdown: boolean;
  activeChat: ExtendedChat;
  currentUserId: string;
  handleTogglePinChat: () => void;
  handleToggleArchiveChat: () => void;
  handleToggleMuteChat: () => void;
  handleToggleBlockUser: () => void;
  setShowReportModal: (show: boolean) => void;
  blockedUsers: string[];
  formatLastSeen: (timestamp: any) => string;
  onSelectUser?: (userId: string) => void;
  hasExchangedMessages?: boolean;
  onVoiceCall?: () => void;
  onVideoCall?: () => void;
  otherUserTyping?: boolean;
  onOpenGallery?: () => void;
  onOpenStarred?: () => void;
  onOpenWallpaper?: () => void;
  onOpenChatInfo?: () => void;
}

const ChatHeader = React.memo(({
  otherUserProfile,
  otherUserPresence,
  onBackClick,
  onSearchInChatClick,
  onDropdownToggle,
  showOptionsDropdown,
  activeChat,
  currentUserId,
  handleTogglePinChat,
  handleToggleArchiveChat,
  handleToggleMuteChat,
  handleToggleBlockUser,
  setShowReportModal,
  blockedUsers,
  formatLastSeen,
  onSelectUser,
  hasExchangedMessages = true,
  onVoiceCall,
  onVideoCall,
  otherUserTyping = false,
  onOpenGallery,
  onOpenStarred,
  onOpenWallpaper,
  onOpenChatInfo,
}: ChatHeaderProps) => {
  const isDeletedAccountHeader = Boolean(
    otherUserProfile?.isDeleted ||
      otherUserProfile?.deleted ||
      otherUserProfile?.status === "deleted"
  );
  const isOnline = !isDeletedAccountHeader && otherUserPresence?.status === "online";
  const statusText = isDeletedAccountHeader
    ? "Account deleted"
    : otherUserTyping
    ? "typing..."
    : isOnline
    ? "Active now"
    : formatLastSeen(otherUserPresence?.lastSeen);

  return (
    <div
      style={{
        background: "var(--chat-header-bg)",
        color: "var(--chat-header-text)",
        borderColor: "var(--chat-header-border)",
      }}
      className="shrink-0 flex-none backdrop-blur-md border-b flex items-center justify-between px-2.5 sm:px-4 shadow-[0_1px_3px_rgba(13,13,15,0.05)] relative z-20 select-none w-full pt-[env(safe-area-inset-top,0px)] min-h-[calc(56px+env(safe-area-inset-top,0px))] transition-colors duration-300"
    >
      {/* Left: Back button + User Identity */}
      <div className="flex items-center gap-1 min-w-0 flex-1">
        <button 
          onClick={onBackClick}
          style={{ color: "var(--chat-header-icon)" }}
          className="md:hidden w-9 h-9 -ml-0.5 rounded-full hover:bg-[var(--chat-header-icon-hover)] transition-colors shrink-0 cursor-pointer flex items-center justify-center active:scale-95"
          title="Back to conversations"
          aria-label="Back"
        >
          <ChevronLeft size={23} />
        </button>

        <div className="flex items-center min-w-0 flex-1">
          {!otherUserProfile ? (
            <div className="flex items-center gap-2.5 min-w-0 py-1">
              <Skeleton className="w-9 h-9 rounded-full shrink-0" />
              <div className="flex flex-col gap-1.5 justify-center min-w-0">
                <Skeleton className="w-24 h-3 rounded" />
                <Skeleton className="w-16 h-2 rounded" />
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (isDeletedAccountHeader) return;
                if (onOpenChatInfo) onOpenChatInfo();
                else onSelectUser?.(otherUserProfile.uid);
              }}
              className={`group flex items-center gap-2.5 text-left outline-none focus:outline-none py-1 px-1 rounded-xl transition-colors relative overflow-hidden min-w-0 ${
                isDeletedAccountHeader ? "cursor-default" : "cursor-pointer hover:bg-[var(--chat-header-icon-hover)]"
              }`}
            >
              <div className="relative shrink-0 flex items-center">
                <UserAvatar
                  user={otherUserProfile}
                  userId={otherUserProfile.uid || (otherUserProfile as any).id}
                  src={isDeletedAccountHeader ? "" : undefined}
                  name={isDeletedAccountHeader ? "Deleted User" : otherUserProfile.fullName || "User"}
                  className="w-9 h-9 sm:w-10 sm:h-10 border shrink-0"
                />
                {isOnline && (
                  <span
                    style={{
                      backgroundColor: "var(--chat-header-accent)",
                      borderColor: "var(--chat-header-bg)",
                    }}
                    className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2"
                  />
                )}
              </div>

              <div className="flex flex-col justify-center min-w-0">
                <h3
                  style={{ color: "var(--chat-header-text)" }}
                  className="font-display text-[15.5px] font-semibold leading-tight truncate max-w-[165px] xs:max-w-[205px] sm:max-w-[280px]"
                >
                  {isDeletedAccountHeader ? "Deleted User" : otherUserProfile.fullName || "Member"}
                </h3>
                <div className="flex items-center gap-1 leading-none text-[11.5px] mt-0.5 min-w-0">
                  <span
                    style={{
                      color:
                        !isDeletedAccountHeader && (otherUserTyping || isOnline)
                          ? "var(--chat-header-accent)"
                          : "var(--chat-header-subtext)",
                    }}
                    className={`truncate max-w-[155px] sm:max-w-[200px] ${
                      !isDeletedAccountHeader && otherUserTyping
                        ? "font-medium italic"
                        : isOnline
                        ? "font-medium"
                        : "font-normal"
                    }`}
                  >
                    {statusText}
                  </span>
                </div>
              </div>
            </button>
          )}
        </div>
      </div>

      {/* Right: Real Calling Actions & Options Menu */}
      <div className="relative flex items-center gap-0.5 sm:gap-1 shrink-0">
        {onVideoCall && (
          <button
            id="chat-header-video-call-btn"
            type="button"
            onClick={onVideoCall}
            style={{ color: "var(--chat-header-icon)" }}
            className="w-9 h-9 rounded-full hover:bg-[var(--chat-header-icon-hover)] active:scale-95 transition-colors duration-150 cursor-pointer flex items-center justify-center shrink-0"
            title="Start video call"
            aria-label="Start video call"
          >
            <Video size={20} strokeWidth={1.9} />
          </button>
        )}

        {onVoiceCall && (
          <button
            id="chat-header-voice-call-btn"
            type="button"
            onClick={onVoiceCall}
            style={{ color: "var(--chat-header-icon)" }}
            className="w-9 h-9 rounded-full hover:bg-[var(--chat-header-icon-hover)] active:scale-95 transition-colors duration-150 cursor-pointer flex items-center justify-center shrink-0"
            title="Start voice call"
            aria-label="Start voice call"
          >
            <Phone size={19} strokeWidth={1.9} />
          </button>
        )}

        <button 
          id="chat-header-options-btn"
          onClick={onDropdownToggle}
          style={{ color: "var(--chat-header-icon)" }}
          className="w-9 h-9 rounded-full hover:bg-[var(--chat-header-icon-hover)] active:scale-95 transition-all duration-150 cursor-pointer flex items-center justify-center shrink-0 border border-transparent"
          title="More options"
          aria-label="More options"
        >
          <MoreVertical size={18} />
        </button>
        
        <AnimatePresence>
          {showOptionsDropdown && (
            <motion.div 
              initial={{ opacity: 0, scale: 0.95, y: -6 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: -6 }}
              transition={{ duration: 0.15, ease: "easeOut" }}
              style={{
                background: "var(--chat-surface-elevated)",
                borderColor: "var(--chat-surface-border)",
                color: "var(--chat-surface-text)",
              }}
              className="absolute right-0 top-[44px] w-52 backdrop-blur-xl border rounded-2xl shadow-xl p-1.5 z-50 text-xs font-medium"
            >
              {onOpenChatInfo && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenChatInfo();
                    onDropdownToggle();
                  }}
                  className="flex items-center gap-2.5 w-full p-2.5 text-left hover:bg-[var(--chat-header-icon-hover)] rounded-xl transition cursor-pointer"
                >
                  <UserCheck size={14} style={{ color: "var(--chat-accent)" }} />
                  <span>Contact Info</span>
                </button>
              )}

              {onVoiceCall && (
                <button
                  type="button"
                  onClick={() => {
                    onVoiceCall();
                    onDropdownToggle();
                  }}
                  className="flex items-center gap-2.5 w-full p-2.5 text-left hover:bg-[var(--chat-header-icon-hover)] rounded-xl transition cursor-pointer"
                >
                  <Phone size={14} style={{ color: "var(--chat-accent)" }} />
                  <span>Start Voice Call</span>
                </button>
              )}

              {onVideoCall && (
                <button
                  type="button"
                  onClick={() => {
                    onVideoCall();
                    onDropdownToggle();
                  }}
                  className="flex items-center gap-2.5 w-full p-2.5 text-left hover:bg-[var(--chat-header-icon-hover)] rounded-xl transition cursor-pointer"
                >
                  <Video size={14} style={{ color: "var(--chat-accent)" }} />
                  <span>Start Video Call</span>
                </button>
              )}

              {(onVoiceCall || onVideoCall) && (
                <div style={{ borderColor: "var(--chat-divider)" }} className="border-t my-1" />
              )}

              <button 
                onClick={() => {
                  onSearchInChatClick();
                  onDropdownToggle();
                }}
                className="flex items-center gap-2.5 w-full p-2.5 text-left hover:bg-[var(--chat-header-icon-hover)] rounded-xl transition cursor-pointer"
              >
                <SearchIcon size={14} style={{ color: "var(--chat-accent)" }} />
                <span>Search in Conversation</span>
              </button>

              {onOpenGallery && (
                <button 
                  type="button"
                  onClick={() => {
                    onOpenGallery();
                    onDropdownToggle();
                  }}
                  className="flex items-center gap-2.5 w-full p-2.5 text-left hover:bg-[var(--chat-header-icon-hover)] rounded-xl transition cursor-pointer"
                >
                  <ImageIcon size={14} style={{ color: "var(--chat-accent)" }} />
                  <span>Media, Links & Docs</span>
                </button>
              )}

              {onOpenStarred && (
                <button 
                  type="button"
                  onClick={() => {
                    onOpenStarred();
                    onDropdownToggle();
                  }}
                  className="flex items-center gap-2.5 w-full p-2.5 text-left hover:bg-[var(--chat-header-icon-hover)] rounded-xl transition cursor-pointer"
                >
                  <Star size={14} style={{ color: "var(--chat-accent)" }} />
                  <span>Starred Messages</span>
                </button>
              )}

              {onOpenWallpaper && (
                <button 
                  type="button"
                  onClick={() => {
                    onOpenWallpaper();
                    onDropdownToggle();
                  }}
                  className="flex items-center gap-2.5 w-full p-2.5 text-left hover:bg-[var(--chat-header-icon-hover)] rounded-xl transition cursor-pointer"
                >
                  <Palette size={14} style={{ color: "var(--chat-accent)" }} />
                  <span>Chat Wallpaper</span>
                </button>
              )}

              <button 
                onClick={() => {
                  handleTogglePinChat();
                  onDropdownToggle();
                }}
                className="flex items-center gap-2.5 w-full p-2.5 text-left hover:bg-[var(--chat-header-icon-hover)] rounded-xl transition cursor-pointer"
              >
                <Pin size={14} style={{ color: "var(--chat-accent)" }} className="rotate-45" />
                <span>{activeChat?.pinnedUsers?.includes(currentUserId) ? "Unpin Chat" : "Pin Chat"}</span>
              </button>
              
              <button 
                onClick={() => {
                  handleToggleArchiveChat();
                  onDropdownToggle();
                }}
                className="flex items-center gap-2.5 w-full p-2.5 text-left hover:bg-[var(--chat-header-icon-hover)] rounded-xl transition cursor-pointer"
              >
                <Archive size={14} style={{ color: "var(--chat-surface-subtext)" }} />
                <span>{activeChat?.archivedUsers?.includes(currentUserId) ? "Unarchive" : "Archive"}</span>
              </button>

              <button 
                onClick={() => {
                  handleToggleMuteChat();
                  onDropdownToggle();
                }}
                className="flex items-center gap-2.5 w-full p-2.5 text-left hover:bg-[var(--chat-header-icon-hover)] rounded-xl transition cursor-pointer"
              >
                {activeChat?.mutedUsers?.includes(currentUserId) ? (
                  <Bell size={14} style={{ color: "var(--chat-accent)" }} />
                ) : (
                  <BellOff size={14} style={{ color: "var(--chat-surface-subtext)" }} />
                )}
                <span>{activeChat?.mutedUsers?.includes(currentUserId) ? "Unmute Notifications" : "Mute Notifications"}</span>
              </button>

              <div style={{ borderColor: "var(--chat-divider)" }} className="border-t my-1" />

              <button 
                onClick={() => {
                  handleToggleBlockUser();
                  onDropdownToggle();
                }}
                disabled={!(activeChat?.otherUserId || otherUserProfile?.uid)}
                className="flex items-center gap-2.5 w-full p-2.5 text-left text-rose-500 hover:bg-rose-500/10 rounded-xl transition cursor-pointer disabled:opacity-50"
              >
                <Ban size={14} className="text-rose-500" />
                <span>{(activeChat?.otherUserId || otherUserProfile?.uid) && blockedUsers.includes(activeChat?.otherUserId || otherUserProfile?.uid || "") ? "Unblock User" : "Block User"}</span>
              </button>

              <button 
                onClick={() => {
                  setShowReportModal(true);
                  onDropdownToggle();
                }}
                style={{ color: "var(--chat-surface-subtext)" }}
                className="flex items-center gap-2.5 w-full p-2.5 text-left hover:bg-[var(--chat-header-icon-hover)] rounded-xl transition cursor-pointer"
              >
                <ShieldAlert size={14} style={{ color: "var(--chat-surface-subtext)" }} />
                <span>Report Account</span>
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
});

ChatHeader.displayName = "ChatHeader";

export default function MessagesView({ 
  currentUserId, 
  initialChatId, 
  activeChatId, 
  onCloseChat, 
  onSelectUser,
  onChatSelect,
  onActiveChatChange,
  onStartCall,
  isActive,
}: MessagesViewProps) {
  const isTabActive = useTabActive(isActive);
  const { currentUserProfile, chats: globalChats, sessions, loadingChats, chatsConnectionHint, refreshChats, setMessagesInCache, fetchProfile, updateProfile } = useApp();
  
  // Navigation & View States
  const [activeChat, setActiveChat] = useState<ExtendedChat | null>(null);
  const [displayChat, setDisplayChat] = useState<ExtendedChat | null>(null);

  // Retain active chat during the sliding exit animation to prevent unmount flashes
  useEffect(() => {
    if (activeChat) {
      setDisplayChat(activeChat);
    } else {
      const timer = setTimeout(() => {
        setDisplayChat(null);
        setMessages([]);
      }, 320);
      return () => clearTimeout(timer);
    }
  }, [activeChat]);

  // Mobile (<768px) WhatsApp 60fps GPU slide + interactive left-edge swipe-back motion values
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < 768 : false
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 767px)");
    const syncViewport = () => setIsMobileViewport(mq.matches);
    syncViewport();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", syncViewport);
      return () => mq.removeEventListener("change", syncViewport);
    }
    mq.addListener(syncViewport);
    return () => mq.removeListener(syncViewport);
  }, []);

  const getMobileWidth = useCallback(() => {
    if (typeof window === "undefined") return 390;
    return Math.max(280, window.innerWidth || document.documentElement?.clientWidth || 390);
  }, []);

  const chatX = useMotionValue<number>(
    typeof window !== "undefined" && window.innerWidth < 768 ? Math.max(280, window.innerWidth) : 0
  );
  const sidebarX = useTransform(chatX, (val) => {
    const w = getMobileWidth();
    const progress = Math.max(0, Math.min(1, val / w));
    return -w * 0.24 * (1 - progress);
  });
  const sidebarScrimOpacity = useTransform(chatX, (val) => {
    const w = getMobileWidth();
    const progress = Math.max(0, Math.min(1, val / w));
    return 0.14 * (1 - progress);
  });
  const edgeSwipeRef = useRef<{
    tracking: boolean;
    active: boolean;
    startX: number;
    startY: number;
    currentX: number;
    startTime: number;
  }>({
    tracking: false,
    active: false,
    startX: 0,
    startY: 0,
    currentX: 0,
    startTime: 0,
  });

  useEffect(() => {
    if (!isMobileViewport) {
      chatX.set(0);
      return;
    }
    const w = getMobileWidth();
    if (activeChat) {
      const controls = animate(chatX, 0, {
        duration: 0.2,
        ease: [0.22, 1, 0.36, 1],
      });
      return () => controls.stop();
    } else {
      if (chatX.get() >= w - 2) {
        chatX.set(w);
        return;
      }
      const controls = animate(chatX, w, {
        duration: 0.18,
        ease: [0.22, 1, 0.36, 1],
      });
      return () => controls.stop();
    }
  }, [activeChat, isMobileViewport, chatX, getMobileWidth]);

  // Instagram-style Notes State (24h expiring + real-time synced via single bounded query)
  const [userNoteObj, setUserNoteObj] = useState<UserNote | null>(() => {
    const profileNote = getValidActiveNote(currentUserProfile?.activeNote);
    if (profileNote) return profileNote;
    try {
      const savedV2 = safeLocalStorage.getItem(`swap_user_note_v2_${currentUserId}`);
      if (savedV2) {
        return getValidActiveNote(JSON.parse(savedV2));
      }
      const legacy = safeLocalStorage.getItem(`swap_user_note_${currentUserId}`);
      if (legacy && legacy.trim()) {
        const now = Date.now();
        return { text: legacy.trim(), createdAt: now, expiresAt: now + 24 * 60 * 60 * 1000 };
      }
    } catch {
      // INTENTIONAL: Corrupt cached note JSON falls back to null.
    }
    return null;
  });
  const [liveNotesMap, setLiveNotesMap] = useState<Record<string, { profile: UserProfile; note: UserNote }>>({});
  const [liveNotesServerSynced, setLiveNotesServerSynced] = useState<boolean>(false);
  const [isEditingNote, setIsEditingNote] = useState<boolean>(false);
  const [viewingContactNote, setViewingContactNote] = useState<NoteTrayContact | null>(null);

  // Keep own note in lock-step sync with Firestore profile (including cross-device deletes/rollbacks)
  useEffect(() => {
    if (!currentUserProfile || currentUserProfile.uid !== currentUserId) return;
    const valid = getValidActiveNote(currentUserProfile.activeNote ?? null);
    setUserNoteObj(valid);
    try {
      if (valid) {
        safeLocalStorage.setItem(`swap_user_note_v2_${currentUserId}`, JSON.stringify(valid));
      } else {
        safeLocalStorage.removeItem(`swap_user_note_v2_${currentUserId}`);
        safeLocalStorage.removeItem(`swap_user_note_${currentUserId}`);
      }
    } catch (err) {
      logWarn("chat.note.cacheWrite", err);
    }
  }, [currentUserProfile?.uid, currentUserProfile?.activeNote, currentUserId]);

  // Single quota-safe real-time listener for ALL active 24h notes across users
  // Reads ONLY users who currently have a non-expired activeNote (paused when hidden/quota-limited, throttled across tab switches)
  const lastNotesSyncAtRef = useRef<number>(0);
  useEffect(() => {
    if (!currentUserId || !isTabActive) return;
    if (isFirestoreQuotaBackoffActive()) return;
    if (lastNotesSyncAtRef.current > 0 && Date.now() - lastNotesSyncAtRef.current < 60_000) {
      return;
    }
    const notesCutoffMs = Date.now() - 2 * 60 * 60 * 1000;
    const qActiveNotes = query(
      collection(db, "users"),
      where("activeNote.expiresAt", ">", notesCutoffMs),
      limit(25)
    );

    const unsubNotes = onSnapshot(
      qActiveNotes,
      (snapshot) => {
        const nextMap: Record<string, { profile: UserProfile; note: UserNote }> = {};
        snapshot.docs.forEach((docSnap) => {
          const rawData = docSnap.data({ serverTimestamps: "estimate" }) as UserProfile;
          const uid = (rawData?.uid || docSnap.id || "").trim();
          if (!uid) return;
          const normalizedProfile: UserProfile = { ...rawData, uid };
          const validNote = getValidActiveNote(normalizedProfile.activeNote);
          if (validNote) {
            nextMap[uid] = { profile: normalizedProfile, note: validNote };
          }
        });
        setLiveNotesMap(nextMap);
        if (!snapshot.metadata?.fromCache) {
          lastNotesSyncAtRef.current = Date.now();
          setLiveNotesServerSynced(true);
        }
      },
      (err) => {
        if (isFirestoreQuotaError(err)) {
          markFirestoreQuotaExceeded();
        }
        console.warn("[Notes] Live notes listener fallback:", err?.message || err);
      }
    );

    return () => {
      unsubNotes();
    };
  }, [currentUserId, isTabActive]);

  const [messages, setMessages] = useState<ExtendedMessage[]>([]);
  const LIVE_MESSAGE_WINDOW = 50;
  const [hasOlderMessages, setHasOlderMessages] = useState<boolean>(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState<boolean>(false);
  const olderMessagesRef = useRef<Map<string, ExtendedMessage>>(new Map());
  const oldestDocBySourceRef = useRef<Map<string, any>>(new Map());
  const updateCombinedMessagesRef = useRef<((isFromCache?: boolean) => void) | null>(null);
  const confirmedLocalSentIdsRef = useRef<Set<string>>(new Set());
  const seenRenderedMsgKeysRef = useRef<Set<string>>(new Set());
  const activeListeningChatIdRef = useRef<string | null>(null);
  
  // Load other user details for all filtered chats
  const [chatProfiles, setChatProfiles] = useState<Record<string, UserProfile>>({});
  const [deletedPartnerMap, setDeletedPartnerMap] = useState<Record<string, boolean>>({});

  const effectiveChat = activeChat || displayChat;

  const otherUserId = useMemo(() => {
    return getOtherParticipantId(effectiveChat, currentUserId);
  }, [effectiveChat, currentUserId]);

  useEffect(() => {
    const nextIds: Record<string, boolean> = {};
    for (const c of globalChats as ExtendedChat[]) {
      if (Array.isArray(c.deletedParticipantIds)) {
        for (const deletedUid of c.deletedParticipantIds) {
          if (deletedUid && deletedUid !== currentUserId) {
            nextIds[deletedUid] = true;
          }
        }
      }
    }
    if (Object.keys(nextIds).length > 0) {
      setDeletedPartnerMap((prev) => {
        let changed = false;
        const merged = { ...prev };
        for (const k of Object.keys(nextIds)) {
          if (!merged[k]) {
            merged[k] = true;
            changed = true;
          }
        }
        return changed ? merged : prev;
      });
    }
  }, [globalChats, currentUserId]);

  useEffect(() => {
    if (!otherUserId) return;
    let cancelled = false;
    void isUserDeleted(otherUserId).then((deleted) => {
      if (!cancelled && deleted) {
        setDeletedPartnerMap((prev) => (prev[otherUserId] ? prev : { ...prev, [otherUserId]: true }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [otherUserId]);

  const cachedOtherUserProfile = useCachedProfile(otherUserId);
  const rawOtherUserProfile = useMemo(() => {
    const cacheLookup = cachedOtherUserProfile && otherUserId ? { [otherUserId]: cachedOtherUserProfile } : getProfilesCacheSnapshot();
    return resolveOtherUserProfile(otherUserId, effectiveChat, cacheLookup, chatProfiles);
  }, [otherUserId, effectiveChat, cachedOtherUserProfile, chatProfiles]);

  const isOtherUserDeleted = useMemo(() => {
    return Boolean(
      otherUserId &&
        isDeletedParticipant(effectiveChat, otherUserId, rawOtherUserProfile, deletedPartnerMap)
    );
  }, [effectiveChat, otherUserId, rawOtherUserProfile, deletedPartnerMap]);

  const otherUserProfile = useMemo(() => {
    if (isOtherUserDeleted && otherUserId) {
      return {
        uid: otherUserId,
        id: otherUserId,
        fullName: "Deleted User",
        username: "",
        photoUrl: "",
        photoURL: "",
        isDeleted: true,
        deleted: true,
        status: "deleted",
      } as unknown as UserProfile;
    }
    return rawOtherUserProfile;
  }, [isOtherUserDeleted, otherUserId, rawOtherUserProfile]);

  // Synchronize active chat state to parent App (for responsive layout adaptation and bottom nav control)
  const isInitialMountRef = useRef(true);
  const prevReportedActiveRef = useRef<{ hasActive: boolean; id: string | null }>({
    hasActive: false,
    id: null,
  });

  useEffect(() => {
    const hasActive = Boolean(activeChat);
    const id = activeChat?.id || null;

    // If mounting and an activeChatId prop was provided, do not immediately broadcast false/null
    if (isInitialMountRef.current) {
      isInitialMountRef.current = false;
      if (!hasActive && activeChatId) {
        return;
      }
    }

    if (
      prevReportedActiveRef.current.hasActive === hasActive &&
      prevReportedActiveRef.current.id === id
    ) {
      return;
    }

    prevReportedActiveRef.current = { hasActive, id };

    if (onActiveChatChange) {
      onActiveChatChange(hasActive, id);
    }
  }, [activeChat?.id, onActiveChatChange]);

  // Synchronize active chat tracking for notification suppression & clear native stacked notification history
  useEffect(() => {
    if (activeChat && activeChat.id) {
      activeChatTrackingService.setActiveChat({
        chatId: activeChat.id,
        partnerId: otherUserId || null,
        participantIds: activeChat.participantIds || [],
        mergedChatIds: activeChat.mergedChatIds || [],
      });
      if (Capacitor.isNativePlatform()) {
        const canonicalPairId =
          currentUserId && otherUserId ? [currentUserId, otherUserId].sort().join("_") : "";
        const idsToClear = new Set<string>([
          activeChat.id,
          ...(Array.isArray(activeChat.mergedChatIds) ? activeChat.mergedChatIds : []),
          ...(canonicalPairId ? [canonicalPairId] : []),
        ]);
        idsToClear.forEach((cid) => {
          if (cid) void mobileForegroundService.clearChatNotifHistory(cid);
        });
      }
    } else {
      activeChatTrackingService.setActiveChat(null);
    }
  }, [activeChat?.id, (activeChat?.mergedChatIds || []).join("|"), otherUserId, currentUserId]);

  useEffect(() => {
    return () => {
      activeChatTrackingService.setActiveChat(null);
    };
  }, []);

  const [mutualFollowMap, setMutualFollowMap] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!currentUserId || !otherUserId) return;
    let cancelled = false;
    const syncMutual = async () => {
      try {
        const mutual = await checkMutualFollowStatus(currentUserId, otherUserId, { bypassCache: true });
        if (!cancelled) {
          setMutualFollowMap((prev) =>
            prev[otherUserId] === mutual ? prev : { ...prev, [otherUserId]: mutual }
          );
        }
      } catch (err) {
        logWarn("chat.mutualFollow.sync", err);
      }
    };
    void syncMutual();

    const handleFollowChanged = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (!detail?.targetUserId || detail.targetUserId === otherUserId) {
        void syncMutual();
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("swapskill_follow_changed", handleFollowChanged);
    }
    return () => {
      cancelled = true;
      if (typeof window !== "undefined") {
        window.removeEventListener("swapskill_follow_changed", handleFollowChanged);
      }
    };
  }, [
    currentUserId,
    otherUserId,
    currentUserProfile?.followingList?.length,
    otherUserProfile?.followingList?.length,
  ]);

  const hasConfirmedSessionForUser = useCallback(
    (partnerId?: string | null): boolean => {
      if (!currentUserId || !partnerId || !Array.isArray(sessions)) return false;
      return sessions.some((s: any) => {
        if (!s) return false;
        const st = String(s.status || "").toLowerCase();
        if (st === "cancelled" || st === "declined" || st === "rejected") return false;
        const participants = new Set<string>(
          [
            s.teacherId,
            s.learnerId,
            (s as any).studentId,
            ...(Array.isArray(s.participantIds) ? s.participantIds : []),
          ].filter((x): x is string => typeof x === "string" && x.length > 0)
        );
        return participants.has(currentUserId) && participants.has(partnerId);
      });
    },
    [currentUserId, sessions]
  );

  const isMutualFollowWithUser = useCallback(
    (partnerId?: string | null, partnerProfile?: UserProfile | null): boolean => {
      if (!currentUserId || !partnerId) return false;
      if (partnerId in mutualFollowMap) return Boolean(mutualFollowMap[partnerId]);
      const cached = getCachedMutualFollowStatus(currentUserId, partnerId);
      if (cached !== null) return cached;
      const iFollow = Boolean(currentUserProfile?.followingList?.includes(partnerId));
      const theyFollow = Boolean(
        partnerProfile?.followingList?.includes(currentUserId) ||
          (partnerProfile as any)?.following?.includes?.(currentUserId)
      );
      return iFollow && theyFollow;
    },
    [currentUserId, mutualFollowMap, currentUserProfile?.followingList]
  );

  const isActiveChatDeclined = isDeclinedOrDeletedRequest(effectiveChat);
  const canCallActiveChat = useMemo(() => {
    if (!effectiveChat || !currentUserId || !otherUserId || isOtherUserDeleted) return false;
    return canCallInConversation(effectiveChat, currentUserId, {
      isMutualFollow: isMutualFollowWithUser(otherUserId, otherUserProfile),
      hasConfirmedSession: hasConfirmedSessionForUser(otherUserId),
      isDeletedUser: isOtherUserDeleted,
    });
  }, [
    effectiveChat,
    currentUserId,
    otherUserId,
    otherUserProfile,
    isOtherUserDeleted,
    isMutualFollowWithUser,
    hasConfirmedSessionForUser,
  ]);

  const handleInitiateVoiceCall = useCallback(() => {
    if (!activeChat) return;
    if (isOtherUserDeleted) {
      setToast({ message: "This account has been deleted. Calls are disabled.", type: "info" });
      return;
    }
    if (isDeclinedOrDeletedRequest(activeChat)) {
      setToast({ message: "This message request was declined. Calls are disabled.", type: "info" });
      return;
    }
    if (!canCallActiveChat) {
      setToast({ message: "Calls are disabled until this message request is accepted.", type: "info" });
      return;
    }
    const resolvedOtherId = otherUserId || activeChat?.otherUserId || getOtherParticipantId(activeChat, currentUserId);
    const snapshotPhoto = resolveUserAvatarUrl(null, {
      explicitSrc: (activeChat as any).otherUserPhoto || (activeChat as any).partnerPhoto,
    });
    const targetUser = otherUserProfile || (resolvedOtherId ? ({
      uid: resolvedOtherId,
      id: resolvedOtherId,
      fullName: (activeChat as any).otherUserName || (activeChat as any).name || (activeChat as any).partnerName || "Contact",
      photoUrl: snapshotPhoto,
      photoURL: snapshotPhoto,
    } as unknown as UserProfile) : null);
    if (!targetUser) return;
    if (onStartCall) {
      onStartCall(targetUser, "audio", activeChat.id);
    }
  }, [otherUserProfile, otherUserId, activeChat, currentUserId, onStartCall, canCallActiveChat, isOtherUserDeleted]);

  const handleInitiateVideoCall = useCallback(() => {
    if (!activeChat) return;
    if (isOtherUserDeleted) {
      setToast({ message: "This account has been deleted. Calls are disabled.", type: "info" });
      return;
    }
    if (isDeclinedOrDeletedRequest(activeChat)) {
      setToast({ message: "This message request was declined. Calls are disabled.", type: "info" });
      return;
    }
    if (!canCallActiveChat) {
      setToast({ message: "Calls are disabled until this message request is accepted.", type: "info" });
      return;
    }
    const resolvedOtherId = otherUserId || activeChat?.otherUserId || getOtherParticipantId(activeChat, currentUserId);
    const snapshotPhoto = resolveUserAvatarUrl(null, {
      explicitSrc: (activeChat as any).otherUserPhoto || (activeChat as any).partnerPhoto,
    });
    const targetUser = otherUserProfile || (resolvedOtherId ? ({
      uid: resolvedOtherId,
      id: resolvedOtherId,
      fullName: (activeChat as any).otherUserName || (activeChat as any).name || (activeChat as any).partnerName || "Contact",
      photoUrl: snapshotPhoto,
      photoURL: snapshotPhoto,
    } as unknown as UserProfile) : null);
    if (!targetUser) return;
    if (onStartCall) {
      onStartCall(targetUser, "video", activeChat.id);
    }
  }, [otherUserProfile, otherUserId, activeChat, currentUserId, onStartCall, canCallActiveChat, isOtherUserDeleted]);

  useEffect(() => {
    if (otherUserId && !otherUserProfile && !isOtherUserDeleted && fetchProfile) {
      fetchProfile(otherUserId).catch(err => {
        console.error("Error loading other user profile:", err);
      });
    }
  }, [otherUserId, otherUserProfile, isOtherUserDeleted, fetchProfile]);

  // Search state for conversations and new contacts
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [searchResults, setSearchResults] = useState<UserProfile[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  
  // Chat list filter & Instagram-style requests state
  const [chatFilterText, setChatFilterText] = useState("");
  const [showRequestsView, setShowRequestsView] = useState(false);
  const [requestsSearchText, setRequestsSearchText] = useState("");

  // Camera Capture States & Instagram One-Time Camera
  const [showCamera, setShowCamera] = useState(false);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [showInstagramCamera, setShowInstagramCamera] = useState(false);
  const [viewingViewOnceMessage, setViewingViewOnceMessage] = useState<ExtendedMessage | null>(null);

  // Block & Report States
  const [blockedUsers, setBlockedUsers] = useState<string[]>([]);
  const [blockedByUsers, setBlockedByUsers] = useState<string[]>([]);
  const [showBlockModal, setShowBlockModal] = useState(false);
  const [blockModalTarget, setBlockModalTarget] = useState<UserProfile | null>(null);
  const [blockModalMode, setBlockModalMode] = useState<"block" | "unblock">("block");
  const [toast, setToast] = useState<{ message: string; type: "success" | "error" | "info" } | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [downloadedKey, setDownloadedKey] = useState<string | null>(null);

  const handleDirectDownload = useCallback(
    (key: string, url?: string | null, fileName?: string | null) => {
      if (!url) return;
      void triggerDirectFileDownload(url, fileName, {
        onStart: () => {
          setDownloadingKey(key);
        },
        onSuccess: (savedName) => {
          setDownloadingKey((curr) => (curr === key ? null : curr));
          setDownloadedKey(key);
          setToast({ message: `Downloaded ${savedName}`, type: "success" });
          setTimeout(() => {
            setDownloadedKey((curr) => (curr === key ? null : curr));
          }, 2200);
        },
        onError: () => {
          setDownloadingKey((curr) => (curr === key ? null : curr));
          setToast({ message: "Could not download file. Please try again.", type: "error" });
        },
      });
    },
    []
  );
  const [showReportModal, setShowReportModal] = useState(false);
  const [reportCategory, setReportCategory] = useState("Spam");
  const [reportComments, setReportComments] = useState("");
  const [submittingReport, setSubmittingReport] = useState(false);
  const [reportSuccess, setReportSuccess] = useState(false);
  const [reportError, setReportError] = useState("");

  // Mobile Keyboard & Viewport Insets
  const { isKeyboardOpen, keyboardInset, visualViewportHeight, lastKeyboardHeight } = useKeyboardViewport();

  // Input & Edit States
  const [typedMessage, setTypedMessage] = useState("");
  const [editingMessage, setEditingMessage] = useState<ExtendedMessage | null>(null);
  const [replyToMessage, setReplyToMessage] = useState<ExtendedMessage | null>(null);
  const [searchInChatText, setSearchInChatText] = useState("");
  const [showSearchInChat, setShowSearchInChat] = useState(false);

  // Real-time @ mention autocomplete states (Zero-quota priority using in-memory cache)
  const [mentionQuery, setMentionQuery] = useState<string>("");
  const [mentionStartIndex, setMentionStartIndex] = useState<number>(-1);
  const [showMentionSuggestions, setShowMentionSuggestions] = useState<boolean>(false);
  const [selectedMentionIndex, setSelectedMentionIndex] = useState<number>(0);
  const [remoteMentionUsers, setRemoteMentionUsers] = useState<UserProfile[]>([]);
  const mentionSearchTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const viewportTransitionUntilRef = useRef<number>(0);
  const emojiCursorPosRef = useRef<number | null>(null);

  // Close mention popup and emoji keyboard if user switches chat
  useEffect(() => {
    setShowMentionSuggestions(false);
    setMentionQuery("");
    setMentionStartIndex(-1);
    setShowEmojiPicker(false);
    emojiCursorPosRef.current = null;
  }, [activeChat?.id]);

  // Zero-quota in-memory pool of potential mentions:
  // Combines active chat partner, all chat profiles in current conversations, cached profiles, and current user
  const knownMentionUsers = useMemo<UserProfile[]>(() => {
    const map = new Map<string, UserProfile>();
    if (otherUserProfile?.uid) {
      map.set(otherUserProfile.uid, otherUserProfile);
    }
    (Object.values(chatProfiles || {}) as UserProfile[]).forEach((p) => {
      if (p?.uid && !map.has(p.uid)) map.set(p.uid, p);
    });
    (Object.values(getProfilesCacheSnapshot() || {}) as UserProfile[]).forEach((p) => {
      if (p?.uid && !map.has(p.uid)) map.set(p.uid, p);
    });
    if (currentUserProfile?.uid && !map.has(currentUserProfile.uid)) {
      map.set(currentUserProfile.uid, currentUserProfile);
    }
    remoteMentionUsers.forEach((p) => {
      if (p?.uid && !map.has(p.uid)) map.set(p.uid, p);
    });
    return Array.from(map.values()).filter(p => !p.isDeleted && !p.deleted && p.status !== "deleted");
  }, [otherUserProfile, chatProfiles, currentUserProfile, remoteMentionUsers]);

  const mentionSuggestions = useMemo<UserProfile[]>(() => {
    if (!showMentionSuggestions) return [];
    const q = (mentionQuery || "").toLowerCase().trim();
    if (!q) {
      // Suggest active chat partner first, then recent contacts
      return knownMentionUsers.slice(0, 6);
    }
    return knownMentionUsers
      .filter((u) => {
        const usernameMatch = (u.username || "").toLowerCase().includes(q);
        const nameMatch = (u.fullName || "").toLowerCase().includes(q);
        return usernameMatch || nameMatch;
      })
      .slice(0, 6);
  }, [showMentionSuggestions, mentionQuery, knownMentionUsers]);

  // Remote search fallback ONLY when local results are scarce and query is >= 2 chars, debounced to protect quota
  useEffect(() => {
    if (!showMentionSuggestions) return;
    const clean = (mentionQuery || "").toLowerCase().trim();
    if (clean.length < 2 || mentionSuggestions.length >= 3) {
      if (mentionSearchTimeoutRef.current) {
        clearTimeout(mentionSearchTimeoutRef.current);
        mentionSearchTimeoutRef.current = null;
      }
      return;
    }

    if (mentionSearchTimeoutRef.current) {
      clearTimeout(mentionSearchTimeoutRef.current);
    }

    mentionSearchTimeoutRef.current = setTimeout(async () => {
      try {
        const results = await searchUsers(clean, { currentUserId, limitCount: 4 });
        if (results && results.length > 0) {
          setRemoteMentionUsers((prev) => {
            const next = [...prev];
            results.forEach((r) => {
              if (!next.some((p) => p.uid === r.uid)) {
                next.push(r);
              }
            });
            return next;
          });
        }
      } catch (err) {
        console.warn("Mention remote search error:", err);
      }
    }, 350);

    return () => {
      if (mentionSearchTimeoutRef.current) {
        clearTimeout(mentionSearchTimeoutRef.current);
      }
    };
  }, [mentionQuery, showMentionSuggestions, mentionSuggestions.length, currentUserId]);

  // Auto-grow input textarea height based on typing text without layout thrashing
  const adjustTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const scrollH = el.scrollHeight;
    const minH = 36;
    const maxH = 110;
    const targetHeight = Math.min(Math.max(scrollH, minH), maxH);
    el.style.height = `${targetHeight}px`;
    el.style.overflowY = scrollH > maxH ? "auto" : "hidden";

    // If anchored to bottom, ensure container stays pinned when input grows
    if (isNearBottomRef.current && chatScrollContainerRef.current) {
      const container = chatScrollContainerRef.current;
      container.scrollTop = container.scrollHeight - container.clientHeight;
    }
  }, []);

  useEffect(() => {
    adjustTextareaHeight();
  }, [typedMessage, adjustTextareaHeight]);

  // Insert selected mention into message input
  const handleSelectMention = useCallback((user: UserProfile) => {
    const handle = user.username || user.fullName?.replace(/\s+/g, "").toLowerCase() || user.uid;
    const replacement = `@${handle} `;

    const text = typedMessage;
    const atIdx = mentionStartIndex >= 0 ? mentionStartIndex : text.lastIndexOf("@");
    if (atIdx === -1) {
      setTypedMessage((prev) => prev + replacement);
      setShowMentionSuggestions(false);
      return;
    }

    const beforeMention = text.slice(0, atIdx);
    const afterMention = text.slice(atIdx + 1 + mentionQuery.length);

    const newText = `${beforeMention}${replacement}${afterMention}`;
    setTypedMessage(newText);
    setShowMentionSuggestions(false);
    setMentionQuery("");
    setMentionStartIndex(-1);
    setSelectedMentionIndex(0);

    setTimeout(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        const cursorPosition = beforeMention.length + replacement.length;
        textareaRef.current.setSelectionRange(cursorPosition, cursorPosition);
        adjustTextareaHeight();
      }
    }, 20);
  }, [typedMessage, mentionStartIndex, mentionQuery, adjustTextareaHeight]);
  
  // Interactive Overlays & Actions
  const [selectedMsgId, setSelectedMsgId] = useState<string | null>(null);
  const [selectedMsgCoords, setSelectedMsgCoords] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
  } | null>(null);

  // Multi-message selection mode (WhatsApp style)
  const [selectedMsgIds, setSelectedMsgIds] = useState<Set<string>>(new Set());

  // Delete Confirmation Modal States
  const [showDeleteModal, setShowDeleteModal] = useState<boolean>(false);
  const [deleteTargetMessages, setDeleteTargetMessages] = useState<ExtendedMessage[]>([]);

  // Forward Modal States
  const [showForwardModal, setShowForwardModal] = useState<boolean>(false);
  const [forwardTargetMessages, setForwardTargetMessages] = useState<ExtendedMessage[]>([]);

  // Smooth scroll target pulse
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);

  // Swipe-to-reply states & gesture tracking
  const [swipingMsgId, setSwipingMsgId] = useState<string | null>(null);
  const [swipeOffset, setSwipeOffset] = useState<number>(0);
  const swipeThresholdCrossedRef = useRef<boolean>(false);
  const touchCoordRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const isHorizontalSwipeRef = useRef<boolean | null>(null);

  // Deletion idempotency locks & client tracking
  const isDeletingMsgRef = useRef<Set<string>>(new Set());
  const deletedForMeSetRef = useRef<Set<string>>(new Set());
  const deletedForEveryoneSetRef = useRef<Set<string>>(new Set());
  
  // Message Reactions States
  const [reactionsDetailMsg, setReactionsDetailMsg] = useState<ExtendedMessage | null>(null);
  const [bursts, setBursts] = useState<{ id: string; emoji: string; x: number; y: number }[]>([]);
  const [detailTab, setDetailTab] = useState<string>("All");
  const [activeReactionInfo, setActiveReactionInfo] = useState<{ msgId: string; emoji: string } | null>(null);

  const handleInsertEmoji = (emoji: string) => {
    setTypedMessage((prev) => {
      const textarea = textareaRef.current;
      const fallbackPos = emojiCursorPosRef.current !== null ? Math.min(emojiCursorPosRef.current, prev.length) : prev.length;
      const start = textarea && document.activeElement === textarea
        ? (textarea.selectionStart ?? fallbackPos)
        : fallbackPos;
      const end = textarea && document.activeElement === textarea
        ? (textarea.selectionEnd ?? start)
        : start;
      const next = prev.substring(0, start) + emoji + prev.substring(end);
      const nextCursor = start + emoji.length;
      emojiCursorPosRef.current = nextCursor;

      // Never call .focus() while docked emoji keyboard is open (otherwise Android Gboard pops up over it)
      if (textarea && !showEmojiPicker && document.activeElement === textarea) {
        setTimeout(() => {
          if (textareaRef.current) {
            textareaRef.current.selectionStart = textareaRef.current.selectionEnd = nextCursor;
          }
        }, 0);
      }
      return next;
    });
  };

  const handleDeleteEmojiChar = () => {
    setTypedMessage((prev) => {
      if (!prev) {
        emojiCursorPosRef.current = 0;
        return "";
      }
      const textarea = textareaRef.current;
      const pos = textarea && document.activeElement === textarea
        ? (textarea.selectionStart ?? prev.length)
        : (emojiCursorPosRef.current !== null ? Math.min(emojiCursorPosRef.current, prev.length) : prev.length);

      const beforeCursor = prev.slice(0, pos);
      const afterCursor = prev.slice(pos);
      if (!beforeCursor) return prev;

      let nextBefore = "";
      if (typeof Intl !== "undefined" && (Intl as any).Segmenter) {
        const segmenter = new (Intl as any).Segmenter(undefined, { granularity: "grapheme" });
        const segments = Array.from(segmenter.segment(beforeCursor)) as Array<{ segment: string }>;
        segments.pop();
        nextBefore = segments.map((s) => s.segment).join("");
      } else {
        const chars = Array.from(beforeCursor);
        chars.pop();
        nextBefore = chars.join("");
      }

      emojiCursorPosRef.current = nextBefore.length;
      return nextBefore + afterCursor;
    });
  };

  // Measure message bubble coordinates when selected
  useEffect(() => {
    if (selectedMsgId) {
      const el = document.getElementById(`msg-bubble-${selectedMsgId}`);
      if (el) {
        const rect = el.getBoundingClientRect();
        setSelectedMsgCoords({
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height
        });
        return;
      }
    }
    setSelectedMsgCoords(null);
  }, [selectedMsgId]);

  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const longPressTimeoutRef = useRef<any>(null);
  const hasMovedRef = useRef<boolean>(false);

  const [fullscreenImage, setFullscreenImage] = useState<string | null>(null);
  const [fullscreenVideo, setFullscreenVideo] = useState<string | null>(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [showOptionsDropdown, setShowOptionsDropdown] = useState(false);
  const [showChatInfoModal, setShowChatInfoModal] = useState(false);

  // Back button interception for overlays & open subviews in MessagesView
  useBackHandler(selectedMsgIds.size > 0, () => {
    setSelectedMsgIds(new Set());
  });
  useBackHandler(showDeleteModal, () => {
    setShowDeleteModal(false);
    setDeleteTargetMessages([]);
  });
  useBackHandler(showForwardModal, () => {
    setShowForwardModal(false);
  });
  useBackHandler(showBlockModal, () => {
    setShowBlockModal(false);
  });
  useBackHandler(showReportModal, () => {
    setShowReportModal(false);
  });
  useBackHandler(isEditingNote, () => {
    setIsEditingNote(false);
  });
  useBackHandler(Boolean(viewingContactNote), () => {
    setViewingContactNote(null);
  });
  useBackHandler(Boolean(fullscreenImage), () => {
    setFullscreenImage(null);
  });
  useBackHandler(Boolean(fullscreenVideo), () => {
    setFullscreenVideo(null);
  });
  useBackHandler(showEmojiPicker, () => {
    setShowEmojiPicker(false);
  });
  useBackHandler(showOptionsDropdown, () => {
    setShowOptionsDropdown(false);
  });
  useBackHandler(showSearchInChat, () => {
    setShowSearchInChat(false);
  });
  useBackHandler(showChatInfoModal, () => {
    setShowChatInfoModal(false);
  });
  useBackHandler(Boolean(selectedMsgId), () => {
    setSelectedMsgId(null);
  });
  useBackHandler(Boolean(activeChat), () => {
    setActiveChat(null);
    if (onChatSelect) onChatSelect(null);
    if (onCloseChat) onCloseChat();
  });
  useBackHandler(showRequestsView && !activeChat, () => {
    setShowRequestsView(false);
    setRequestsSearchText("");
  });

  // Loading & Pagination States
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [showMsgSkeleton, setShowMsgSkeleton] = useState(false);
  const [hasConfirmedServerSnap, setHasConfirmedServerSnap] = useState(false);
  const [isConnectingMessages, setIsConnectingMessages] = useState(false);
  const loadedEmptyChatIdsRef = useRef<Set<string>>(new Set());
  const [messagesLimit, setMessagesLimit] = useState(20);
  const [hasMoreMessages, setHasMoreMessages] = useState(true);

  // Delay skeleton visibility slightly so instant cache/IndexedDB hits never flash shimmer placeholders
  useEffect(() => {
    if (!loadingMessages || messages.length > 0) {
      setShowMsgSkeleton(false);
      return;
    }
    const timer = setTimeout(() => {
      setShowMsgSkeleton(true);
    }, 150);
    return () => clearTimeout(timer);
  }, [loadingMessages, messages.length]);
  
  // Typing & Connection States
  const [isTyping, setIsTyping] = useState(false);
  const [otherUserTyping, setOtherUserTyping] = useState(false);
  const [otherUserPresence, setOtherUserPresence] = useState<{ status: string; lastSeen?: any } | null>(null);
  
  // Upload State Tracking
  const [uploadProgress, setUploadProgress] = useState<Record<string, number>>({});
  const [uploadError, setUploadError] = useState<Record<string, string>>({});
  
  // Voice Recording Live / Simulated State
  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [voiceWaves, setVoiceWaves] = useState<number[]>([]);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [previewAudioUrl, setPreviewAudioUrl] = useState<string | null>(null);
  const [isUploadingVoice, setIsUploadingVoice] = useState(false);

  const [draftIsPlaying, setDraftIsPlaying] = useState(false);
  const [draftDuration, setDraftDuration] = useState(0);
  const [draftCurrentTime, setDraftCurrentTime] = useState(0);
  
  const draftAudioRef = useRef<HTMLAudioElement | null>(null);

  // New WhatsApp-style Features States
  const [showWallpaperModal, setShowWallpaperModal] = useState(false);
  const [currentWallpaperId, setCurrentWallpaperId] = useState<string>("default");
  const [wallpaperCustomUrl, setWallpaperCustomUrl] = useState<string | null>(null);
  const [wallpaperDim, setWallpaperDim] = useState<number>(0.35);
  const [wallpaperBlur, setWallpaperBlur] = useState<boolean>(false);
  const [savedWallpaperPalette, setSavedWallpaperPalette] =
    useState<Partial<ChatWallpaperThemePalette> | null>(null);
  const [asyncWallpaperPalette, setAsyncWallpaperPalette] =
    useState<ChatWallpaperThemePalette | null>(null);
  const [isAppDark, setIsAppDark] = useState<boolean>(() =>
    typeof document !== "undefined" && document.documentElement.classList.contains("dark")
  );
  const [showStarredModal, setShowStarredModal] = useState(false);
  const [showGalleryModal, setShowGalleryModal] = useState(false);
  const [infoMessage, setInfoMessage] = useState<ExtendedMessage | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [unreadAwayCount, setUnreadAwayCount] = useState(0);

  // Track app dark-mode changes so adaptive default & fallbacks stay in sync
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const root = document.documentElement;
    const syncDark = () => setIsAppDark(root.classList.contains("dark"));
    syncDark();
    const observer = new MutationObserver(syncDark);
    observer.observe(root, { attributes: true, attributeFilter: ["class", "data-theme"] });
    return () => observer.disconnect();
  }, []);

  // Sync wallpaper preference for active chat with real-time bidirectional Firestore sync
  useEffect(() => {
    if (!activeChat) {
      setCurrentWallpaperId("default");
      setWallpaperCustomUrl(null);
      setWallpaperDim(0.35);
      setWallpaperBlur(false);
      setSavedWallpaperPalette(null);
      setAsyncWallpaperPalette(null);
      return;
    }

    const chatId = activeChat.id;

    // 1. Initial fast local cache recall
    const saved = safeLocalStorage.getItem(`swapskill_wallpaper_${chatId}`) ||
                  safeLocalStorage.getItem("swapskill_wallpaper_default") ||
                  "default";
    const customImg = safeLocalStorage.getItem(`swapskill_custom_wallpaper_${chatId}`) ||
                      safeLocalStorage.getItem("swapskill_custom_wallpaper_default") ||
                      null;
    const dimVal = safeLocalStorage.getItem(`swapskill_wallpaper_dim_${chatId}`) ||
                   safeLocalStorage.getItem("swapskill_wallpaper_dim_default");
    const blurVal = safeLocalStorage.getItem(`swapskill_wallpaper_blur_${chatId}`) ||
                    safeLocalStorage.getItem("swapskill_wallpaper_blur_default");
    const cachedPaletteRaw = safeLocalStorage.getItem(`swapskill_wallpaper_palette_${chatId}`);

    setCurrentWallpaperId(saved);
    setWallpaperCustomUrl(customImg);
    if (dimVal) setWallpaperDim(parseFloat(dimVal));
    if (blurVal) setWallpaperBlur(blurVal === "true");
    if (cachedPaletteRaw) {
      try {
        setSavedWallpaperPalette(JSON.parse(cachedPaletteRaw));
      } catch {
        setSavedWallpaperPalette(null);
      }
    } else {
      setSavedWallpaperPalette(null);
    }

    // 2. Real-time Firestore synchronization listener for both chat participants
    const applyRemoteWallpaper = (data: any) => {
      if (data && data.wallpaper) {
        const wp = data.wallpaper;
        const newPresetId = wp.id || wp.presetId || "default";
        const newCustomUrl = wp.customUrl || null;
        const newDim = typeof wp.dim === "number" ? wp.dim : 0.35;
        const newBlur = Boolean(wp.blur);

        setCurrentWallpaperId(newPresetId);
        setWallpaperCustomUrl(newCustomUrl);
        setWallpaperDim(newDim);
        setWallpaperBlur(newBlur);
        if (wp.themePalette && typeof wp.themePalette === "object") {
          setSavedWallpaperPalette(wp.themePalette);
          try {
            safeLocalStorage.setItem(
              `swapskill_wallpaper_palette_${chatId}`,
              JSON.stringify(wp.themePalette)
            );
          } catch (err) {
            logWarn("chat.wallpaper.cacheWrite", err);
          }
        }

        safeLocalStorage.setItem(`swapskill_wallpaper_${chatId}`, newPresetId);
        safeLocalStorage.setItem(`swapskill_wallpaper_dim_${chatId}`, newDim.toString());
        safeLocalStorage.setItem(`swapskill_wallpaper_blur_${chatId}`, newBlur ? "true" : "false");
        if (newCustomUrl) {
          safeLocalStorage.setItem(`swapskill_custom_wallpaper_${chatId}`, newCustomUrl);
        }
      }
    };

    if (!isTabActive || activeChat._isUnsavedStub || activeChat.sourceDb === "legacyDefault") {
      return;
    }

    const targetDb = getFirestoreForChatSource(activeChat?.sourceDb);
    const primarySourceCols = new Set<"conversations" | "chats">();
    if (Array.isArray(activeChat.mergedSources) && activeChat.mergedSources.length > 0) {
      activeChat.mergedSources.forEach((src) => {
        if (src.dbSource !== "legacyDefault" && src.id === chatId) {
          primarySourceCols.add(src.collection);
        }
      });
    }
    if (primarySourceCols.size === 0) {
      primarySourceCols.add(activeChat.sourceCollection || (activeChat.isLegacy ? "chats" : "conversations"));
    }

    const wpUnsubs: Array<() => void> = [];
    primarySourceCols.forEach((colName) => {
      const ref = doc(targetDb, colName, chatId);
      const unsub = onSnapshot(
        ref,
        (snap) => {
          if (snap.exists()) {
            applyRemoteWallpaper(snap.data());
          }
        },
        (err) => {
          logWarn("chat.wallpaper.listener", err);
        }
      );
      wpUnsubs.push(unsub);
    });

    return () => {
      wpUnsubs.forEach((u) => u());
    };
  }, [isTabActive, activeChat?.id, activeChat?.sourceDb, activeChat?.sourceCollection, activeChat?.isLegacy, activeChat?._isUnsavedStub]);

  const activeWallpaperPreset = useMemo(() => {
    if (currentWallpaperId === "custom" && wallpaperCustomUrl) {
      return {
        id: "custom",
        name: "My Custom Photo",
        category: "minimal" as const,
        description: "From gallery",
        previewBg: "bg-black",
        imageUrl: wallpaperCustomUrl,
        backgroundColor: "#1C1D1B",
        textColor: "text-zinc-100",
        backgroundSize: "cover",
        backgroundPosition: "center",
        backgroundRepeat: "no-repeat",
      };
    }
    return WALLPAPER_PRESETS.find(p => p.id === currentWallpaperId) || WALLPAPER_PRESETS[0];
  }, [currentWallpaperId, wallpaperCustomUrl]);

  const syncWallpaperPalette = useMemo(() => {
    return computeSyncChatWallpaperPalette(
      activeWallpaperPreset,
      wallpaperDim,
      isAppDark,
      savedWallpaperPalette
    );
  }, [activeWallpaperPreset, wallpaperDim, isAppDark, savedWallpaperPalette]);

  useEffect(() => {
    if (!activeWallpaperPreset?.imageUrl) {
      setAsyncWallpaperPalette(null);
      return;
    }
    let cancelled = false;
    extractPaletteFromWallpaperImage(activeWallpaperPreset, wallpaperDim, isAppDark).then(
      (extracted) => {
        if (cancelled) return;
        setAsyncWallpaperPalette(extracted);
        if (activeChat?.id) {
          try {
            safeLocalStorage.setItem(
              `swapskill_wallpaper_palette_${activeChat.id}`,
              JSON.stringify(extracted)
            );
          } catch (err) {
            logWarn("chat.wallpaper.cacheWrite", err);
          }
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [activeWallpaperPreset, wallpaperDim, isAppDark, activeChat?.id]);

  const activeChatThemePalette = useMemo(() => {
    if (
      asyncWallpaperPalette &&
      asyncWallpaperPalette.key === syncWallpaperPalette.key
    ) {
      return asyncWallpaperPalette;
    }
    return syncWallpaperPalette;
  }, [asyncWallpaperPalette, syncWallpaperPalette]);

  const chatThemeCssVars = useMemo(
    () => paletteToCssVariables(activeChatThemePalette),
    [activeChatThemePalette]
  );

  // Starred messages derived state
  const starredMessages = useMemo(() => {
    return messages.filter(m => m.starredBy?.includes(currentUserId) && !m.deleted && !m.isDeleted);
  }, [messages, currentUserId]);

  const handleToggleStarMessage = useCallback(async (msg: ExtendedMessage | ContextMenuMessage) => {
    if (!activeChat) return;
    const ext = msg as ExtendedMessage;
    if (isEphemeralMediaMessage(ext)) {
      setToast({ message: "View once & replay media cannot be starred.", type: "info" });
      return;
    }
    const isStarred = msg.starredBy?.includes(currentUserId);
    const collectionName = ext.sourceCollection || (activeChat.isLegacy ? "chats" : "conversations");
    const chatId = ext.sourceChatId || activeChat.id;
    const targetDb = getFirestoreForChatSource(ext.sourceDb || activeChat.sourceDb);
    const msgDocRef = doc(targetDb, collectionName, chatId, "messages", msg.id);

    // Optimistic state update
    setMessages(prev => prev.map(m => {
      if (m.id === msg.id) {
        const currentStarred = m.starredBy || [];
        const updatedStarred = isStarred
          ? currentStarred.filter(id => id !== currentUserId)
          : [...currentStarred, currentUserId];
        return { ...m, starredBy: updatedStarred };
      }
      return m;
    }));

    try {
      await updateDoc(msgDocRef, {
        starredBy: isStarred ? arrayRemove(currentUserId) : arrayUnion(currentUserId)
      });
    } catch (err) {
      console.error("Failed to toggle starred status:", err);
    }
  }, [activeChat, currentUserId]);

  const recorderRef = useRef<RecordRTCType | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordedDurationRef = useRef<number>(0);
  
  // Refs
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const chatScrollContainerRef = useRef<HTMLDivElement>(null);
  const lastLoggedMsgId = useRef<string | null>(null);
  const isFirstLoadRef = useRef(true);
  const chatOpenedAtRef = useRef<number>(Date.now());
  const isNearBottomRef = useRef(true);
  const userInteractingRef = useRef(false);
  const interactionTimerRef = useRef<any>(null);
  const recordIntervalRef = useRef<any>(null);
  const typingTimeoutRef = useRef<any>(null);
  const otherTypingTimerRef = useRef<any>(null);
  const activeChatRef = useRef<ExtendedChat | null>(activeChat);
  activeChatRef.current = activeChat;
  const isTypingRef = useRef(false);
  isTypingRef.current = isTyping;
  const lastTypingHeartbeatRef = useRef(0);
  const latestTypingIntentRef = useRef(false);
  const typingSeqRef = useRef(0);
  const markedSeenIdsRef = useRef<Set<string>>(new Set());
  const markedDeliveredIdsRef = useRef<Set<string>>(new Set());
  const triggerReadCheckRef = useRef<(() => void) | null>(null);
  const readCheckRafRef = useRef<number | null>(null);

  // Synchronize typing status to Firestore with monotonic sequence, timestamp, and race protection
  const updateTypingStatus = useCallback(async (typing: boolean, targetChatId?: string) => {
    const chatId = targetChatId || activeChatRef.current?.id;
    if (!chatId || !currentUserId) return;

    const seq = ++typingSeqRef.current;
    const writeTime = Date.now();
    latestTypingIntentRef.current = typing;

    // If setting typing to false, cancel any pending typing timeouts
    if (!typing && typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
    }

    try {
      // Race protection: If a newer intent has superseded this one, abort delayed write
      if (typing === true && latestTypingIntentRef.current === false) {
        return;
      }
      if (typing === true && seq < typingSeqRef.current) {
        return;
      }

      const typingDocRef = doc(db, "typingStatus", chatId);
      await setDoc(typingDocRef, {
        [currentUserId]: typing,
        [`${currentUserId}_typing`]: typing,
        [`${currentUserId}_updatedAt`]: writeTime,
        [`${currentUserId}_seq`]: seq,
        updatedAt: writeTime
      }, { merge: true });
    } catch (err) {
      console.error("Error setting typing status:", err);
    }
  }, [currentUserId]);

  // Message scroll tracking refs to preserve position when older messages load
  const messagesContentRef = useRef<HTMLDivElement | null>(null);

  useElasticOverscroll({
    scrollRef: chatScrollContainerRef,
    targetRef: messagesContentRef,
    allowTop: true,
    allowBottom: true,
    disabled: !activeChat?.id,
    reattachKey: activeChat?.id || null,
  });
  const lastScrolledChatIdRef = useRef<string | null>(null);
  const chatAnchorLockUntilRef = useRef<number>(0);
  const prevFirstMsgIdRef = useRef<string | null>(null);
  const prevLastMsgIdRef = useRef<string | null>(null);
  const prevScrollHeightRef = useRef<number>(0);
  const prevScrollTopRef = useRef<number>(0);

  const checkIsNearBottom = useCallback((threshold = 160) => {
    const container = chatScrollContainerRef.current;
    if (!container) return true;
    const distance = container.scrollHeight - container.scrollTop - container.clientHeight;
    return distance <= threshold;
  }, []);

  const pinToBottomInstant = useCallback(() => {
    const container = chatScrollContainerRef.current;
    if (!container) return;
    const targetScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    container.scrollTop = targetScrollTop;
    prevScrollHeightRef.current = container.scrollHeight;
    prevScrollTopRef.current = container.scrollTop;
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const container = chatScrollContainerRef.current;
    if (!container) return;
    const targetScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);

    if (behavior === "auto") {
      container.scrollTop = targetScrollTop;
      prevScrollHeightRef.current = container.scrollHeight;
      prevScrollTopRef.current = container.scrollTop;
    } else {
      container.scrollTo({ top: targetScrollTop, behavior: "smooth" });
    }
  }, []);

  // Monitor BOTH viewport container resize (keyboard, input bar) AND inner content resize (images, audio, link previews loading)
  useEffect(() => {
    const container = chatScrollContainerRef.current;
    if (!container) return;
    const contentEl = messagesContentRef.current;

    const handleAnyResize = () => {
      const shouldStickToBottom =
        !userInteractingRef.current &&
        (isNearBottomRef.current || Date.now() < chatAnchorLockUntilRef.current);

      if (shouldStickToBottom) {
        isNearBottomRef.current = true;
        pinToBottomInstant();
        if (Date.now() < chatAnchorLockUntilRef.current) {
          setShowScrollBottom(false);
          setUnreadAwayCount(0);
        }
      }
    };

    const ro = new ResizeObserver(() => {
      handleAnyResize();
    });
    ro.observe(container);
    if (contentEl) {
      ro.observe(contentEl);
    }

    // Also listen to visualViewport for mobile soft keyboard in WebView/Capacitor
    const vv = window.visualViewport;
    const handleVisualViewportChange = () => {
      if (!userInteractingRef.current && isNearBottomRef.current && chatScrollContainerRef.current) {
        pinToBottomInstant();
      }
    };

    if (vv) {
      vv.addEventListener("resize", handleVisualViewportChange);
      vv.addEventListener("scroll", handleVisualViewportChange);
    }

    return () => {
      ro.disconnect();
      if (vv) {
        vv.removeEventListener("resize", handleVisualViewportChange);
        vv.removeEventListener("scroll", handleVisualViewportChange);
      }
    };
  }, [activeChat?.id, loadingMessages, pinToBottomInstant]);

  // Re-anchor to bottom when keyboard or docked emoji drawer opens/closes (only if user was already near bottom)
  useEffect(() => {
    if (!userInteractingRef.current && isNearBottomRef.current && chatScrollContainerRef.current) {
      viewportTransitionUntilRef.current = Date.now() + 500;
      pinToBottomInstant();

      const rAf = requestAnimationFrame(() => {
        if (!userInteractingRef.current && isNearBottomRef.current && chatScrollContainerRef.current) {
          pinToBottomInstant();
        }
      });
      const timer1 = setTimeout(() => {
        if (!userInteractingRef.current && isNearBottomRef.current && chatScrollContainerRef.current) {
          pinToBottomInstant();
        }
      }, 120);
      const timer2 = setTimeout(() => {
        if (!userInteractingRef.current && isNearBottomRef.current && chatScrollContainerRef.current) {
          pinToBottomInstant();
        }
      }, 280);

      return () => {
        cancelAnimationFrame(rAf);
        clearTimeout(timer1);
        clearTimeout(timer2);
      };
    }
  }, [isKeyboardOpen, visualViewportHeight, keyboardInset, showEmojiPicker, otherUserTyping, pinToBottomInstant]);

  // Synchronize scroll position synchronously before paint when activeChat or messages change
  useLayoutEffect(() => {
    const currentChatId = activeChat?.id || null;
    if (currentChatId !== lastScrolledChatIdRef.current) {
      lastScrolledChatIdRef.current = currentChatId;
      isFirstLoadRef.current = true;
      isNearBottomRef.current = true;
      userInteractingRef.current = false;
      chatAnchorLockUntilRef.current = Date.now() + 1400;
      prevFirstMsgIdRef.current = null;
      prevLastMsgIdRef.current = null;
      prevScrollHeightRef.current = 0;
      prevScrollTopRef.current = 0;
      setShowScrollBottom(false);
      setUnreadAwayCount(0);
    }

    const container = chatScrollContainerRef.current;
    if (!container || messages.length === 0) return;

    const firstMsg = messages[0];
    const lastMsg = messages[messages.length - 1];
    const firstStableKey = firstMsg ? (firstMsg.clientMsgId || firstMsg.id) : null;
    const lastStableKey = lastMsg ? (lastMsg.clientMsgId || lastMsg.id) : null;

    const prevFirstId = prevFirstMsgIdRef.current;
    const prevLastId = prevLastMsgIdRef.current;
    const prevHeight = prevScrollHeightRef.current;
    const prevTop = prevScrollTopRef.current;

    const isInitial = isFirstLoadRef.current || !prevLastId;

    if (isInitial) {
      isFirstLoadRef.current = false;
      isNearBottomRef.current = true;
      chatAnchorLockUntilRef.current = Date.now() + 1400;
      pinToBottomInstant();
      setShowScrollBottom(false);
      setUnreadAwayCount(0);
      requestAnimationFrame(() => {
        if (!userInteractingRef.current && isNearBottomRef.current) {
          pinToBottomInstant();
        }
      });
    } else if (firstStableKey && prevFirstId && firstStableKey !== prevFirstId && prevHeight > 0 && (!lastStableKey || lastStableKey === prevLastId)) {
      // Older messages were prepended at top: PRESERVE exact scroll position with zero jump
      const heightDiff = container.scrollHeight - prevHeight;
      if (heightDiff !== 0) {
        container.scrollTop = Math.max(0, prevTop + heightDiff);
      }
    } else if (lastStableKey && lastStableKey !== prevLastId) {
      // New message appended at bottom
      const isSentByMe = lastMsg.senderId === currentUserId;
      if (isSentByMe) {
        // I sent a message: always scroll down smoothly
        isNearBottomRef.current = true;
        scrollToBottom("smooth");
        setUnreadAwayCount(0);
        setShowScrollBottom(false);
      } else if (isNearBottomRef.current || (!userInteractingRef.current && Date.now() < chatAnchorLockUntilRef.current)) {
        // Incoming message or initial hydration update: pin smoothly or instantly if still opening
        if (Date.now() < chatAnchorLockUntilRef.current) {
          pinToBottomInstant();
        } else {
          scrollToBottom("smooth");
        }
        setUnreadAwayCount(0);
        setShowScrollBottom(false);
      } else {
        // If user was reading older messages, DO NOT force scroll, show unread count pill!
        setUnreadAwayCount((prev) => prev + 1);
        setShowScrollBottom(true);
      }
    } else if (!userInteractingRef.current && (isNearBottomRef.current || Date.now() < chatAnchorLockUntilRef.current)) {
      // Content updated (reactions, edits, delivery status, optimistic confirmation) while anchored at bottom
      pinToBottomInstant();
    }

    // Update tracking refs using stable keys so optimistic->server confirmation never double-scrolls
    prevFirstMsgIdRef.current = firstStableKey;
    prevLastMsgIdRef.current = lastStableKey;
    prevScrollHeightRef.current = container.scrollHeight;
    prevScrollTopRef.current = container.scrollTop;
  }, [activeChat?.id, messages, currentUserId, scrollToBottom, pinToBottomInstant]);

  // Synchronize target chat from props
  const targetId = activeChatId || initialChatId;
  const lastTargetIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (targetId) {
      const match = globalChats.find(
        (c) => c.id === targetId || (c.mergedChatIds && c.mergedChatIds.includes(targetId))
      );
      if (match) {
        setActiveChat(prev => {
          if (prev && (prev.id === targetId || prev.id === match.id)) {
            const hasChanged = 
              prev.lastMessage !== match.lastMessage ||
              prev.lastMessageSenderId !== match.lastMessageSenderId ||
              prev.lastMessageTime?.toString() !== match.lastMessageTime?.toString() ||
              prev.unreadCount !== match.unreadCount ||
              prev.sourceDb !== match.sourceDb ||
              prev.sourceCollection !== match.sourceCollection ||
              prev.requestStatus !== match.requestStatus ||
              prev.isRequest !== match.isRequest ||
              prev.requestedBy !== match.requestedBy ||
              prev.requestedTo !== match.requestedTo ||
              (prev.requestDeletedBy?.length || 0) !== (match.requestDeletedBy?.length || 0) ||
              (prev.mergedSources?.length || 0) !== (match.mergedSources?.length || 0) ||
              (prev.pinnedUsers?.length || 0) !== (match.pinnedUsers?.length || 0) ||
              (prev.archivedUsers?.length || 0) !== (match.archivedUsers?.length || 0) ||
              (prev.mutedUsers?.length || 0) !== (match.mutedUsers?.length || 0) ||
              (!prev.otherUser && (match as ExtendedChat).otherUser);

            if (!hasChanged) {
              return prev;
            }

            return {
              ...prev,
              ...match,
              otherUser: prev.otherUser || (match as ExtendedChat).otherUser
            };
          }
          return match as ExtendedChat;
        });
        lastTargetIdRef.current = targetId;
      } else if (lastTargetIdRef.current !== targetId) {
        lastTargetIdRef.current = targetId;
        // Immediate optimistic activeChat placeholder if canonical ID (never writes to Firestore)
        const parts = targetId.split("_");
        const guessedOtherId = parts.length === 2 ? parts.find(id => id !== currentUserId) : null;
        if (guessedOtherId) {
          setActiveChat(prev => {
            if (prev && prev.id === targetId) return prev;
            return {
              id: targetId,
              participantIds: [currentUserId, guessedOtherId].sort(),
              lastMessage: "",
              lastMessageSenderId: "",
              lastMessageTime: new Date(),
              unreadCount: { [currentUserId]: 0, [guessedOtherId]: 0 },
              isLegacy: false,
              sourceDb: "primary",
              _isUnsavedStub: true,
              otherUser: getProfilesCacheSnapshot()[guessedOtherId] || null,
            };
          });
        }

        // Parallel / Fast load chat doc read-only (with non-destructive fallback to legacy "(default)" DB)
        const loadChatSilently = async () => {
          try {
            const [convSnap, chatSnap] = await Promise.all([
              getDoc(doc(db, "conversations", targetId)).catch((err) => {
                logWarn("chat.open.docRead", err, { collection: "conversations", db: "primary" });
                return null;
              }),
              getDoc(doc(db, "chats", targetId)).catch((err) => {
                logWarn("chat.open.docRead", err, { collection: "chats", db: "primary" });
                return null;
              }),
            ]);

            let docSnap = (convSnap && convSnap.exists()) ? convSnap : (chatSnap && chatSnap.exists()) ? chatSnap : null;
            let isLegacy = !convSnap?.exists() && !!chatSnap?.exists();
            let resolvedSourceDb: ChatDbSource = "primary";

            if (docSnap && docSnap.exists()) {
              const data = docSnap.data() as Chat;
              if (Array.isArray(data.participantIds) && data.participantIds.length > 0 && !data.participantIds.includes(currentUserId)) {
                return;
              }
              const otherId = Array.isArray(data.participantIds) ? data.participantIds.find(id => id !== currentUserId) : guessedOtherId;
              const cachedProfiles = getProfilesCacheSnapshot();
              let otherUser: UserProfile | null = otherId && cachedProfiles[otherId] ? cachedProfiles[otherId] : null;
              if (otherId && !otherUser) {
                otherUser = await fetchProfile(otherId);
              }
              const sourceCollection: "conversations" | "chats" = isLegacy ? "chats" : "conversations";
              setActiveChat(prev => ({
                ...(prev || {}),
                ...data,
                id: docSnap!.id,
                isLegacy,
                sourceDb: resolvedSourceDb,
                sourceCollection,
                _isUnsavedStub: false,
                mergedChatIds: [docSnap!.id],
                mergedSources: [{ id: docSnap!.id, collection: sourceCollection, dbSource: resolvedSourceDb }],
                otherUser: otherUser || prev?.otherUser
              }));
            } else if (guessedOtherId) {
              // Resolve live mutual follow & profile read-only for unsaved stub (never creates empty Firestore doc)
              const cachedProfiles = getProfilesCacheSnapshot();
              const [otherUser, isMutual] = await Promise.all([
                cachedProfiles[guessedOtherId] ? Promise.resolve(cachedProfiles[guessedOtherId]) : fetchProfile(guessedOtherId),
                checkMutualFollowStatus(currentUserId, guessedOtherId, { bypassCache: true }),
              ]);
              const initialReqFields = buildInitialRequestFields(currentUserId, guessedOtherId, isMutual);
              setActiveChat(prev => {
                if (!prev || prev.id !== targetId || !prev._isUnsavedStub) return prev;
                return {
                  ...prev,
                  ...initialReqFields,
                  _isUnsavedStub: true,
                  ...(otherUser ? { otherUser } : {}),
                };
              });
            }
          } catch (e) {
            console.error("Error loading target chat silently:", e);
          }
        };
        loadChatSilently();
      }
    } else {
      // Only reset activeChat if it was explicitly loaded from props and is now cleared.
      // This prevents closing the chat when selected via the local list sidebar.
      if (lastTargetIdRef.current) {
        setActiveChat(null);
        lastTargetIdRef.current = null;
      }
    }
  }, [targetId, globalChats, currentUserId]);

  // Re-evaluate mutual follow state on open unsaved stubs if follow relationship changes
  useEffect(() => {
    const handleFollowChanged = async (e: Event) => {
      const targetUid = (e as CustomEvent<any>)?.detail?.targetUserId;
      const currentActive = activeChatRef.current;
      if (!currentActive || !currentUserId) return;
      const otherId = getOtherParticipantId(currentActive, currentUserId);
      if (!otherId || (targetUid && targetUid !== otherId)) return;
      if (currentActive._isUnsavedStub) {
        const isMutual = await checkMutualFollowStatus(currentUserId, otherId, { bypassCache: true });
        const initialReqFields = buildInitialRequestFields(currentUserId, otherId, isMutual);
        setActiveChat((prev) => (prev && prev.id === currentActive.id ? { ...prev, ...initialReqFields } : prev));
      }
    };
    window.addEventListener("swapskill_follow_changed", handleFollowChanged);
    return () => window.removeEventListener("swapskill_follow_changed", handleFollowChanged);
  }, [currentUserId]);

  // Presence is managed globally by AppContext to conserve Firestore write quota.

  // Clean up typing status on tab switch, window minimize, disconnect, or page unload
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        if (isTypingRef.current && activeChatRef.current?.id) {
          if (typingTimeoutRef.current) {
            clearTimeout(typingTimeoutRef.current);
            typingTimeoutRef.current = null;
          }
          isTypingRef.current = false;
          setIsTyping(false);
          updateTypingStatus(false, activeChatRef.current.id);
        }
      }
    };

    const handleBeforeUnload = () => {
      if (isTypingRef.current && activeChatRef.current?.id) {
        updateTypingStatus(false, activeChatRef.current.id);
      }
    };

    const handleOffline = () => {
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }
      if (otherTypingTimerRef.current) {
        clearTimeout(otherTypingTimerRef.current);
        otherTypingTimerRef.current = null;
      }
      isTypingRef.current = false;
      setIsTyping(false);
      setOtherUserTyping(false);
    };

    const handleOnline = () => {
      // On network reconnect, never automatically restore old typing=true
      isTypingRef.current = false;
      setIsTyping(false);
    };

    window.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("pagehide", handleBeforeUnload);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);

    return () => {
      window.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("pagehide", handleBeforeUnload);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, [currentUserId, updateTypingStatus]);

  // Listen for instant notification reply events dispatched by background services or native receiver
  useEffect(() => {
    const handleNotificationReplied = (e: Event) => {
      const customEvt = e as CustomEvent;
      const detail = customEvt?.detail;
      if (!detail || !detail.text) return;
      if (activeChat && (activeChat.id === detail.chatId || (activeChat.mergedChatIds && activeChat.mergedChatIds.includes(detail.chatId)))) {
        const optimisticId = `optimistic_${detail.messageId || Date.now()}`;
        const replyTs = typeof detail.timestamp === "number" ? detail.timestamp : Date.now();
        const newMsg: ExtendedMessage = {
          id: optimisticId,
          clientMsgId: detail.messageId || optimisticId,
          text: detail.text,
          senderId: detail.senderId || currentUserId || "",
          status: "sent",
          isRead: false,
          createdAt: { toDate: () => new Date(replyTs) } as any,
          timestamp: { toDate: () => new Date(replyTs) } as any,
        };
        setMessages(prev => {
          if (
            prev.some(
              (m) =>
                m.id === optimisticId ||
                m.id === detail.messageId ||
                (detail.messageId && m.clientMsgId === detail.messageId) ||
                (m.senderId === newMsg.senderId &&
                  (m.text || "").trim() === String(detail.text).trim() &&
                  Math.abs(getMessageTimeMs(m) - replyTs) < 5000)
            )
          ) {
            return prev;
          }
          return [...prev, newMsg];
        });
      }
    };

    window.addEventListener("swapskill_message_replied", handleNotificationReplied);
    return () => {
      window.removeEventListener("swapskill_message_replied", handleNotificationReplied);
    };
  }, [activeChat, currentUserId]);

  // Listen to blocked users for current user (people I blocked)
  useEffect(() => {
    if (!currentUserId || !isTabActive) return;
    const unsub = onSnapshot(
      query(collection(db, "users", currentUserId, "blockedUsers"), limit(200)),
      (snap) => {
        const blocked: string[] = [];
        snap.forEach(d => blocked.push(d.id));
        setBlockedUsers(blocked);
      },
      (err) => {
        console.warn("Blocked users listener error:", err);
      }
    );
    return () => unsub();
  }, [currentUserId, isTabActive]);

  // Listen to blocked users for the other user (people who blocked me)
  useEffect(() => {
    if (!activeChat) {
      setBlockedByUsers([]);
      return;
    }
    if (!isTabActive) return;
    const otherId = activeChat.participantIds?.find(id => id !== currentUserId);
    if (!otherId) return;

    const unsub = onSnapshot(doc(db, "users", otherId, "blockedUsers", currentUserId), (snap) => {
      if (snap.exists()) {
        setBlockedByUsers([otherId]);
      } else {
        setBlockedByUsers([]);
      }
    }, (err) => {
      console.warn("Error listening to other user block state:", err);
      setBlockedByUsers([]);
    });
    return () => unsub();
  }, [activeChat?.id, currentUserId, isTabActive]);

  // Hardware Camera Access Functions
  const openCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      setCameraStream(stream);
      setShowCamera(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      }, 100);
    } catch (e) {
      console.warn("Failed to access hardware camera:", e);
    }
  };

  const closeCamera = () => {
    if (cameraStream) {
      cameraStream.getTracks().forEach(track => track.stop());
    }
    setCameraStream(null);
    setShowCamera(false);
  };

  const capturePhoto = async () => {
    if (!videoRef.current) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = videoRef.current.videoWidth || 640;
      canvas.height = videoRef.current.videoHeight || 480;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(async (blob) => {
          if (blob) {
            closeCamera();
            const file = new File([blob], `camera_${Date.now()}.jpg`, { type: "image/jpeg" });
            const url = await handleCloudinaryUpload(file, "image");
            handleSendMessage({ imageUrl: url });
          }
        }, "image/jpeg", 0.94);
      }
    } catch (e) {
      console.error("Failed to capture photo:", e);
    }
  };

  // Instagram Direct One-Time & Replay Camera Send Handler (Photos + Videos)
  // Closes the camera UI immediately like WhatsApp/Instagram while uploading cleanly in background
  const handleInstagramCameraSend = async (payload: {
    file: File;
    mediaType: EphemeralMediaType;
    viewMode: ViewOnceMode;
  }) => {
    const isVideo =
      payload.mediaType === "video" || payload.file.type.startsWith("video/");
    const isEphemeral = payload.viewMode !== "keep_in_chat";

    // Close camera immediately so user is never stuck watching a 10s "Sending..." modal
    setShowInstagramCamera(false);

    void (async () => {
      try {
        if (isVideo) {
          const url = await handleCloudinaryUpload(payload.file, "video");
          await handleSendMessage({
            videoUrl: url,
            mediaType: "video",
            isViewOnce: isEphemeral,
            viewMode: payload.viewMode,
          });
        } else {
          // Single-pass optimization happens inside uploadImageToCloudinary (avoids double-compression blur)
          const url = await handleCloudinaryUpload(payload.file, "image");
          await handleSendMessage({
            imageUrl: url,
            mediaType: "image",
            isViewOnce: isEphemeral,
            viewMode: payload.viewMode,
          });
        }
      } catch (err: any) {
        console.error("[InstagramCamera] Failed to send media:", err);
        setToast({ message: err?.message || "Failed to send media. Please try again.", type: "error" });
      }
    })();
  };

  // Instagram View Once & Allow Replay Open / Close Handlers
  const handleOpenViewOnce = (msg: ExtendedMessage) => {
    const mode = getEffectiveViewMode(msg);
    const maxViews = mode === "allow_replay" ? 2 : 1;
    const isVideo = Boolean(msg.videoUrl || msg.mediaType === "video");
    const noun = isVideo ? "video" : "photo";
    const otherId = activeChat?.participantIds?.find((id) => id !== currentUserId) || "";

    if (msg.senderId === currentUserId) {
      const recipientViews = otherId
        ? getEphemeralViewsForUser(msg, otherId)
        : msg.openedBy?.some((id) => id !== currentUserId)
        ? 1
        : 0;
      if (recipientViews >= maxViews) {
        setToast({ message: `${isVideo ? "Video" : "Photo"} was viewed and has expired.`, type: "info" });
      } else if (mode === "allow_replay" && recipientViews === 1) {
        setToast({ message: `Viewed once · Recipient has 1 replay left.`, type: "info" });
      } else {
        setToast({
          message:
            mode === "allow_replay"
              ? `You sent a replayable ${noun} (viewable twice).`
              : `You sent a View Once ${noun}. It disappears after viewing.`,
          type: "info",
        });
      }
      return;
    }

    const myViews = getEphemeralViewsForUser(msg, currentUserId);
    if (myViews >= maxViews) {
      setToast({ message: `This ${noun} has expired and cannot be viewed again.`, type: "info" });
      return;
    }

    if (!msg.videoUrl && !msg.imageUrl) {
      setToast({ message: `${isVideo ? "Video" : "Photo"} is unavailable or has expired.`, type: "error" });
      return;
    }

    setViewingViewOnceMessage(msg);
  };

  const handleCloseViewOnce = async () => {
    const msg = viewingViewOnceMessage;
    setViewingViewOnceMessage(null);
    if (!msg || !activeChat) return;

    const mode = getEffectiveViewMode(msg);
    const maxViews = mode === "allow_replay" ? 2 : 1;
    const prevViews = getEphemeralViewsForUser(msg, currentUserId);
    const nextViews = Math.min(maxViews, prevViews + 1);
    const isNowExpired = nextViews >= maxViews;

    // Synchronously update local UI with 0 delay
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id === msg.id) {
          const openedBy = m.openedBy ? [...m.openedBy] : [];
          if (!openedBy.includes(currentUserId)) openedBy.push(currentUserId);
          return {
            ...m,
            openedBy,
            replayCount: { ...(m.replayCount || {}), [currentUserId]: nextViews },
            isOpened: isNowExpired,
          };
        }
        return m;
      })
    );

    // Persist view count & opened state to Firestore
    try {
      const collectionName = msg.sourceCollection || (activeChat.isLegacy ? "chats" : "conversations");
      const chatId = msg.sourceChatId || activeChat.id;
      const targetDb = getFirestoreForChatSource(msg.sourceDb || activeChat.sourceDb);
      const msgRef = doc(targetDb, collectionName, chatId, "messages", msg.id);
      await updateDoc(msgRef, {
        openedBy: arrayUnion(currentUserId),
        [`replayCount.${currentUserId}`]: nextViews,
        isOpened: isNowExpired,
        openedAt: new Date(),
      });
    } catch (err) {
      console.warn("[ViewOnce] Could not update opened status in Firestore:", err);
    }
  };

  // Image Compression Helper (Resizes large images up to 1200x1200 while maintaining aspect ratio and visual fidelity)
  const compressImage = (file: File): Promise<Blob | File> => {
    return optimizeImage(file, {
      type: "other",
      maxWidth: 1200,
      maxHeight: 1200,
      quality: 0.85
    });
  };

  // Message Requests: pending incoming requests directed to current user (and not deleted/accepted)
  const messageRequests = useMemo(() => {
    return (globalChats as ExtendedChat[])
      .filter((c) => {
        if (!c || !c.id) return false;
        return isPendingMessageRequestForUser(c, currentUserId);
      })
      .map((c) => {
        const otherId = getOtherParticipantId(c, currentUserId);
        return {
          ...c,
          otherUserId: otherId || undefined
        };
      })
      .sort((a, b) => {
        const timeA = getTimestampMs(a.lastMessageAt || a.lastMessageTime || a.updatedAt || a.createdAt);
        const timeB = getTimestampMs(b.lastMessageAt || b.lastMessageTime || b.updatedAt || b.createdAt);
        return timeB - timeA;
      });
  }, [globalChats, currentUserId]);

  const unreadRequestsCount = useMemo(() => {
    return messageRequests.reduce((sum, c) => sum + (c.unreadCount?.[currentUserId] || (c.requestStatus === "pending" ? 1 : 0)), 0);
  }, [messageRequests, currentUserId]);

  const totalCallsCount = useMemo(() => {
    return (globalChats as ExtendedChat[]).filter((c) => {
      const msg = c.lastMessage?.toLowerCase() || "";
      return (c as any).hasCalls || (c as any).callData || msg.includes("call") || msg.includes("📞") || msg.includes("missed");
    }).length;
  }, [globalChats]);

  // Filter global chats list (Direct active chats + outgoing pending requests)
  const filteredChats = useMemo(() => {
    let result = (globalChats as ExtendedChat[])
      .filter((c) => {
        if (!c || !c.id) return false;
        if (c.requestDeletedBy?.includes(currentUserId)) return false;
        // Exclude pending message requests directed to me (they live in the Requests section)
        if (isPendingMessageRequestForUser(c, currentUserId)) return false;
        return true;
      })
      .map(c => {
        const otherId = getOtherParticipantId(c, currentUserId);
        return {
          ...c,
          otherUserId: otherId || undefined
        };
      });

    if (chatFilterText.trim()) {
      const filterLower = chatFilterText.toLowerCase();
      if (filterLower === "unread") {
        result = result.filter(c => (c.unreadCount?.[currentUserId] || 0) > 0);
      } else if (filterLower === "calls") {
        result = result.filter(c => {
          const msg = c.lastMessage?.toLowerCase() || "";
          return (c as any).hasCalls || (c as any).callData || msg.includes("call") || msg.includes("📞") || msg.includes("missed");
        });
      } else if (filterLower === "pinned") {
        result = result.filter(c => c.pinnedUsers?.includes(currentUserId));
      } else if (filterLower === "archived") {
        result = result.filter(c => c.archivedUsers?.includes(currentUserId));
      } else {
        result = result.filter(c => c.lastMessage?.toLowerCase().includes(filterLower));
      }
    }

    if (searchQuery.trim()) {
      const term = searchQuery.toLowerCase();
      const cachedProfiles = getProfilesCacheSnapshot();
      result = result.filter(c => {
        const otherId = c.otherUserId || getOtherParticipantId(c, currentUserId);
        const otherUserObj = resolveOtherUserProfile(otherId, c, cachedProfiles, chatProfiles);
        const matchesName = otherUserObj?.fullName?.toLowerCase().includes(term);
        const matchesUser = otherUserObj?.username?.toLowerCase().includes(term);
        const matchesMsg = c.lastMessage?.toLowerCase().includes(term);
        return Boolean(matchesName || matchesUser || matchesMsg);
      });
    }

    // Always sort conversations by latest activity/message timestamp (lastMessageAt / lastMessageTime) descending
    result.sort((a, b) => {
      // Prioritize pinned chats if in All or Pinned view
      if (chatFilterText === "" || chatFilterText === "Pinned") {
        const isPinnedA = a.pinnedUsers?.includes(currentUserId) ? 1 : 0;
        const isPinnedB = b.pinnedUsers?.includes(currentUserId) ? 1 : 0;
        if (isPinnedB !== isPinnedA) return isPinnedB - isPinnedA;
      }

      const timeA = getTimestampMs(a.lastMessageAt || a.lastMessageTime || a.updatedAt || a.createdAt);
      const timeB = getTimestampMs(b.lastMessageAt || b.lastMessageTime || b.updatedAt || b.createdAt);
      if (timeB !== timeA) return timeB - timeA;
      return String(a.id || "").localeCompare(String(b.id || ""));
    });

    return result;
  }, [globalChats, chatFilterText, searchQuery, chatProfiles, currentUserId]);

  // Dynamic filter chip counts & total unread
  const { totalUnreadChats, totalPinnedChats, totalArchivedChats, totalUnreadMessages } = useMemo(() => {
    let unreadChats = 0;
    let pinnedChats = 0;
    let archivedChats = 0;
    let unreadMsgs = 0;

    (globalChats as ExtendedChat[]).forEach(c => {
      if (!c || !c.id || c.requestDeletedBy?.includes(currentUserId)) return;
      if (isPendingMessageRequestForUser(c, currentUserId)) return;

      const unread = c.unreadCount?.[currentUserId] || 0;
      if (unread > 0) {
        unreadChats += 1;
        unreadMsgs += unread;
      }
      if (c.pinnedUsers?.includes(currentUserId)) {
        pinnedChats += 1;
      }
      if (c.archivedUsers?.includes(currentUserId)) {
        archivedChats += 1;
      }
    });

    return {
      totalUnreadChats: unreadChats,
      totalPinnedChats: pinnedChats,
      totalArchivedChats: archivedChats,
      totalUnreadMessages: unreadMsgs
    };
  }, [globalChats, currentUserId]);

  // Only include users who currently have a valid active (unexpired) Note
  const noteTrayContacts = useMemo<NoteTrayContact[]>(() => {
    if (!currentUserId) return [];
    const profilesSnapshot = getProfilesCacheSnapshot();
    const seenUids = new Set<string>();
    const items: NoteTrayContact[] = [];
    const blockedSet = new Set<string>([
      ...(blockedUsers || []),
      ...(currentUserProfile?.blockedUsers || []),
    ]);

    const followingSet = new Set<string>([
      ...(currentUserProfile?.followingList || []),
      ...((currentUserProfile as any)?.following || []),
      ...(currentUserProfile?.followers || []),
    ]);

    const sessionPartnerSet = new Set<string>();
    (sessions || []).forEach((s: any) => {
      if (s?.teacherId && s.teacherId !== currentUserId) sessionPartnerSet.add(s.teacherId);
      if (s?.learnerId && s.learnerId !== currentUserId) sessionPartnerSet.add(s.learnerId);
      if (Array.isArray(s?.participantIds)) {
        s.participantIds.forEach((pid: string) => {
          if (pid && pid !== currentUserId) sessionPartnerSet.add(pid);
        });
      }
    });

    const baseChatsSorted = (globalChats as ExtendedChat[])
      .filter((c) => {
        if (!c || !c.id) return false;
        if (c.requestDeletedBy?.includes(currentUserId)) return false;
        return !isPendingMessageRequestForUser(c, currentUserId);
      })
      .sort((a, b) => {
        const timeA = getTimestampMs(a.lastMessageAt || a.lastMessageTime || a.updatedAt || a.createdAt);
        const timeB = getTimestampMs(b.lastMessageAt || b.lastMessageTime || b.updatedAt || b.createdAt);
        return timeB - timeA;
      });

    // 1. Check chat partners with active Notes
    baseChatsSorted.forEach((c) => {
      const otherId = c.otherUserId || getOtherParticipantId(c, currentUserId);
      if (!otherId || otherId === currentUserId || seenUids.has(otherId) || blockedSet.has(otherId)) return;

      const liveEntry = liveNotesMap[otherId];
      const cachedProfile = resolveOtherUserProfile(otherId, c, profilesSnapshot, chatProfiles);
      const otherUserObj = liveEntry?.profile || cachedProfile;

      const validNote = liveEntry
        ? getValidActiveNote(liveEntry.note)
        : liveNotesServerSynced
          ? null
          : getValidActiveNote(cachedProfile?.activeNote);

      if (!validNote) return;

      seenUids.add(otherId);
      const name = otherUserObj?.fullName?.trim() || (c as any).otherUserName?.trim() || "Partner";
      const photo = resolveUserAvatarUrl(otherUserObj, {
        explicitSrc: (c as any).otherUserPhoto,
      });
      const isOtherTyping = Boolean(activeChat?.id === c.id && otherUserTyping);
      items.push({
        uid: otherId,
        chatId: c.id,
        chatObj: { ...c, otherUserId: otherId },
        profile: otherUserObj,
        displayName: name,
        photoUrl: photo,
        note: validNote,
        isTyping: isOtherTyping,
      });
    });

    // 2. Include connected users (following / followers / swap partners) with live active Notes
    Object.keys(liveNotesMap).forEach((uid) => {
      if (!uid || uid === currentUserId || seenUids.has(uid) || blockedSet.has(uid)) return;
      const entry = liveNotesMap[uid];
      if (!entry) return;
      const p = entry.profile;
      const validNote = getValidActiveNote(entry.note);
      if (!validNote) return;

      const isConnected =
        followingSet.has(uid) ||
        sessionPartnerSet.has(uid) ||
        (p.followingList || []).includes(currentUserId) ||
        ((p as any).following || []).includes(currentUserId) ||
        (p.followers || []).includes(currentUserId);
      if (!isConnected) return;

      seenUids.add(uid);
      items.push({
        uid,
        profile: p,
        displayName: p.fullName || p.username || "Partner",
        photoUrl: resolveUserAvatarUrl(p),
        note: validNote,
      });
    });

    // 3. Fallback before first server snapshot completes: check cached connections
    if (!liveNotesServerSynced && profilesSnapshot) {
      (Object.values(profilesSnapshot) as UserProfile[]).forEach((p) => {
        if (!p?.uid || p.uid === currentUserId || seenUids.has(p.uid) || blockedSet.has(p.uid)) return;
        const validNote = getValidActiveNote(p.activeNote);
        if (!validNote) return;
        const isConnected =
          followingSet.has(p.uid) ||
          sessionPartnerSet.has(p.uid) ||
          (p.followingList || []).includes(currentUserId) ||
          ((p as any).following || []).includes(currentUserId);
        if (!isConnected) return;
        seenUids.add(p.uid);
        items.push({
          uid: p.uid,
          profile: p,
          displayName: p.fullName || p.username || "Partner",
          photoUrl: resolveUserAvatarUrl(p),
          note: validNote,
        });
      });
    }

    // Sort newest active Note first
    items.sort((a, b) => (b.note?.createdAt || 0) - (a.note?.createdAt || 0));
    return items.slice(0, 20);
  }, [
    currentUserId,
    blockedUsers,
    currentUserProfile,
    sessions,
    globalChats,
    liveNotesMap,
    chatProfiles,
    liveNotesServerSynced,
    activeChat?.id,
    otherUserTyping,
  ]);

  // Actions for Message Requests
  const handleAcceptRequest = async (chatId: string) => {
    try {
      const targetChat = (globalChats as ExtendedChat[]).find(c => c.id === chatId) || activeChat;
      const collectionName = targetChat?.sourceCollection || (targetChat?.isLegacy ? "chats" : "conversations");
      const targetDb = getFirestoreForChatSource(targetChat?.sourceDb);
      const chatRef = doc(targetDb, collectionName, chatId);
      const writeNow = new Date();
      const acceptPatch: Record<string, any> = {
        requestStatus: "accepted",
        isRequest: false,
        requestDeletedBy: [],
        [`unreadCount.${currentUserId}`]: 0,
        [`unreadMentionCount.${currentUserId}`]: 0,
        updatedAt: writeNow
      };

      const sourceUpdates: Promise<any>[] = [updateDoc(chatRef, acceptPatch)];
      if (Array.isArray(targetChat?.mergedSources) && targetChat.mergedSources.length > 1) {
        targetChat.mergedSources.forEach((src) => {
          if (src.id !== chatId || src.collection !== collectionName || src.dbSource !== (targetChat.sourceDb || "primary")) {
            const altDb = getFirestoreForChatSource(src.dbSource);
            sourceUpdates.push(
              updateDoc(doc(altDb, src.collection, src.id), acceptPatch).catch((err) => {
                logWarn("chat.request.acceptAltSource", err, { collection: src.collection });
              })
            );
          }
        });
      }
      await Promise.all(sourceUpdates);

      const acceptedOtherId = targetChat ? getOtherParticipantId(targetChat, currentUserId) : null;
      if (acceptedOtherId) {
        updateResolvedConversationCache(currentUserId, acceptedOtherId, {
          chatId,
          isLegacy: Boolean(targetChat?.isLegacy),
          sourceDb: targetChat?.sourceDb || "primary",
          requestStatus: "accepted",
          isRequest: false,
        });
      }

      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("swapskill_patch_chat_local", {
          detail: {
            chatId,
            patch: { requestStatus: "accepted", isRequest: false, requestDeletedBy: [], updatedAt: writeNow }
          }
        }));
        window.dispatchEvent(new CustomEvent("swapskill_chat_marked_read", {
          detail: { chatId }
        }));
      }

      if (activeChat && activeChat.id === chatId) {
        setActiveChat(prev => prev ? ({
          ...prev,
          requestStatus: "accepted",
          isRequest: false,
          requestDeletedBy: []
        }) : null);
      }
      setShowRequestsView(false);
      setRequestsSearchText("");
      setToast({ message: "Message request accepted", type: "success" });
    } catch (err) {
      console.error("Error accepting message request:", err);
      setToast({ message: "Failed to accept message request. Please try again.", type: "error" });
    }
  };

  const handleDeleteRequest = async (chatId: string) => {
    try {
      const targetChat = (globalChats as ExtendedChat[]).find(c => c.id === chatId) || activeChat;
      const collectionName = targetChat?.sourceCollection || (targetChat?.isLegacy ? "chats" : "conversations");
      const targetDb = getFirestoreForChatSource(targetChat?.sourceDb);
      const chatRef = doc(targetDb, collectionName, chatId);
      const writeNow = new Date();
      const deletePatch: Record<string, any> = {
        requestDeletedBy: arrayUnion(currentUserId),
        requestStatus: "declined",
        isRequest: false,
        [`unreadCount.${currentUserId}`]: 0,
        [`unreadMentionCount.${currentUserId}`]: 0,
        updatedAt: writeNow
      };

      const sourceUpdates: Promise<any>[] = [updateDoc(chatRef, deletePatch)];
      if (Array.isArray(targetChat?.mergedSources) && targetChat.mergedSources.length > 1) {
        targetChat.mergedSources.forEach((src) => {
          if (src.id !== chatId || src.collection !== collectionName || src.dbSource !== (targetChat.sourceDb || "primary")) {
            const altDb = getFirestoreForChatSource(src.dbSource);
            sourceUpdates.push(
              updateDoc(doc(altDb, src.collection, src.id), deletePatch).catch((err) => {
                logWarn("chat.request.deleteAltSource", err, { collection: src.collection });
              })
            );
          }
        });
      }
      await Promise.all(sourceUpdates);

      const declinedOtherId = targetChat ? getOtherParticipantId(targetChat, currentUserId) : null;
      if (declinedOtherId) {
        invalidateResolvedConversationCache(currentUserId, declinedOtherId);
      }

      if (typeof window !== "undefined") {
        const nextDeletedBy = Array.from(new Set([...(targetChat?.requestDeletedBy || []), currentUserId]));
        window.dispatchEvent(new CustomEvent("swapskill_patch_chat_local", {
          detail: {
            chatId,
            patch: { requestDeletedBy: nextDeletedBy, requestStatus: "declined", isRequest: false, updatedAt: writeNow }
          }
        }));
        window.dispatchEvent(new CustomEvent("swapskill_chat_marked_read", {
          detail: { chatId }
        }));
      }

      if (activeChat && activeChat.id === chatId) {
        setActiveChat(null);
        if (onCloseChat) onCloseChat();
      }
      setToast({ message: "Message request declined", type: "info" });
    } catch (err) {
      console.error("Error deleting message request:", err);
      setToast({ message: "Failed to delete message request. Please try again.", type: "error" });
    }
  };

  const handleBlockAndDeclineRequest = async (chatId: string, otherUid: string) => {
    try {
      if (otherUid) {
        const blockDocRef = doc(db, "users", currentUserId, "blockedUsers", otherUid);
        await setDoc(blockDocRef, { blockedAt: new Date() });
        setBlockedUsers(prev => [...prev, otherUid]);
      }
      await handleDeleteRequest(chatId);
    } catch (err) {
      console.error("Error blocking user from request:", err);
    }
  };

  const chatProfilesRef = useRef(chatProfiles);
  useEffect(() => {
    chatProfilesRef.current = chatProfiles;
  }, [chatProfiles]);

  useEffect(() => {
    const fetchMissingProfiles = async () => {
      const allDisplayChats = [...filteredChats, ...messageRequests];
      const missingIds = Array.from(
        new Set(
          allDisplayChats
            .map(c => c?.otherUserId)
            .filter((id): id is string => !!id && !chatProfilesRef.current[id])
        )
      );

      if (missingIds.length === 0) return;

      const updated = { ...chatProfilesRef.current };
      let hasNew = false;
      
      const fetchPromises = missingIds.map(async (uid) => {
        try {
          const p = await fetchProfile(uid);
          return { uid, p };
        } catch (e) {
          console.error("Error fetching user detail:", uid, e);
          return { uid, p: null };
        }
      });

      const results = await Promise.all(fetchPromises);
      results.forEach(({ uid, p }) => {
        if (p) {
          updated[uid] = p;
          hasNew = true;
        }
      });

      if (hasNew) {
        setChatProfiles(updated);
      }
    };
    fetchMissingProfiles();
  }, [filteredChats, messageRequests]);

  // Instant User Search logic
  useEffect(() => {
    const cleanSearch = searchQuery.trim();
    if (!cleanSearch) {
      setSearchResults([]);
      setSearchingUsers(false);
      return;
    }

    setSearchingUsers(true);
    const delayDebounce = setTimeout(async () => {
      try {
        const matches = await searchUsers(cleanSearch, {
          currentUserId,
          limitCount: 30
        });
        setSearchResults(matches);
      } catch (e) {
        console.error("Error searching users:", e);
      } finally {
        setSearchingUsers(false);
      }
    }, 250);

    return () => clearTimeout(delayDebounce);
  }, [searchQuery, currentUserId]);

  // Helper: verifies the chat is genuinely open, foreground-visible, non-pending, and rendered with non-zero layout box
  const canMarkMessagesAsSeen = useCallback((chatId?: string | null): boolean => {
    if (!chatId || !currentUserId) return false;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return false;
    if (!activeChatTrackingService.isChatCurrentlyOpenAndVisible(chatId)) return false;
    if (isPendingMessageRequestForUser(activeChatRef.current, currentUserId)) return false;
    const container = chatScrollContainerRef.current;
    if (!container) return false;
    const rect = container.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    return true;
  }, [currentUserId]);

  const canMarkMessagesAsSeenRef = useRef(canMarkMessagesAsSeen);
  canMarkMessagesAsSeenRef.current = canMarkMessagesAsSeen;
  const updateTypingStatusRef = useRef(updateTypingStatus);
  updateTypingStatusRef.current = updateTypingStatus;

  // Clear stale parent unread count ONLY when user is genuinely viewing the open chat and no loaded incoming messages remain unread
  useEffect(() => {
    if (!activeChat || !currentUserId || !canMarkMessagesAsSeen(activeChat.id)) return;
    if (loadingMessages) return;
    const hasUnreadLoadedIncoming = messages.some(
      (m) => !m.deleted && !m.isDeleted && m.senderId !== currentUserId && (!m.isRead || m.status !== "seen")
    );
    if (hasUnreadLoadedIncoming) return;

    const currentUnread = activeChat.unreadCount?.[currentUserId] || 0;
    const currentMentions = activeChat.unreadMentionCount?.[currentUserId] || 0;
    const hasLegacyDottedUnread = (activeChat as any)[`unreadCount.${currentUserId}`] !== undefined;
    const hasLegacyDottedMention = (activeChat as any)[`unreadMentionCount.${currentUserId}`] !== undefined;
    const collectionName = activeChat.isLegacy ? "chats" : "conversations";

    if (currentUnread > 0 || currentMentions > 0 || hasLegacyDottedUnread || hasLegacyDottedMention) {
      const primaryDb = getFirestoreForChatSource(activeChat.sourceDb);
      const clearRef = doc(primaryDb, collectionName, activeChat.id);
      updateDoc(clearRef, {
        [`unreadCount.${currentUserId}`]: 0,
        [`unreadMentionCount.${currentUserId}`]: 0
      }).catch(console.error);
      if (hasLegacyDottedUnread) {
        updateDoc(clearRef, new FieldPath(`unreadCount.${currentUserId}`), deleteField()).catch((err) => {
          logWarn("chat.unread.clearDotted", err);
        });
      }
      if (hasLegacyDottedMention) {
        updateDoc(clearRef, new FieldPath(`unreadMentionCount.${currentUserId}`), deleteField()).catch((err) => {
          logWarn("chat.unread.clearMentionDotted", err);
        });
      }
      if (Array.isArray(activeChat.mergedSources) && activeChat.mergedSources.length > 1) {
        activeChat.mergedSources.forEach((src) => {
          if (src.id !== activeChat.id || src.collection !== collectionName || src.dbSource !== (activeChat.sourceDb || "primary")) {
            const altDb = getFirestoreForChatSource(src.dbSource);
            const altRef = doc(altDb, src.collection, src.id);
            updateDoc(altRef, {
              [`unreadCount.${currentUserId}`]: 0,
              [`unreadMentionCount.${currentUserId}`]: 0
            }).catch((err) => {
              logWarn("chat.unread.clearAlt", err);
            });
            updateDoc(altRef, new FieldPath(`unreadCount.${currentUserId}`), deleteField()).catch((err) => {
              logWarn("chat.unread.clearAltDotted", err);
            });
          }
        });
      } else if (activeChat.mergedChatIds && activeChat.mergedChatIds.length > 1) {
        activeChat.mergedChatIds.forEach((mId) => {
          if (mId !== activeChat.id) {
            const altRef = doc(primaryDb, collectionName === "chats" ? "conversations" : "chats", mId);
            updateDoc(altRef, {
              [`unreadCount.${currentUserId}`]: 0,
              [`unreadMentionCount.${currentUserId}`]: 0
            }).catch((err) => {
              logWarn("chat.unread.clearAlt", err);
            });
            updateDoc(altRef, new FieldPath(`unreadCount.${currentUserId}`), deleteField()).catch((err) => {
              logWarn("chat.unread.clearAltDotted", err);
            });
          }
        });
      }
    }
  }, [
    activeChat?.id,
    activeChat?.sourceDb,
    activeChat?.requestStatus,
    activeChat?.requestedBy,
    activeChat?.requestedTo,
    activeChat?.isRequest,
    activeChat?.unreadCount?.[currentUserId],
    activeChat?.unreadMentionCount?.[currentUserId],
    currentUserId,
    canMarkMessagesAsSeen,
    loadingMessages,
    messages,
  ]);

  // Reset per-chat ephemeral tracking refs cleanly when switching chats
  useEffect(() => {
    setHasOlderMessages(false);
    setLoadingOlderMessages(false);
    olderMessagesRef.current.clear();
    oldestDocBySourceRef.current.clear();
    confirmedLocalSentIdsRef.current.clear();
    seenRenderedMsgKeysRef.current.clear();
    markedDeliveredIdsRef.current.clear();
  }, [activeChat?.id]);

  // Mark rendered keys post-commit, persist debounced cache, and schedule viewport-gated read check
  useEffect(() => {
    messages.forEach((m) => {
      seenRenderedMsgKeysRef.current.add(m.clientMsgId || m.id);
    });
    if (activeChat?.id && messages.length > 0 && triggerReadCheckRef.current) {
      if (readCheckRafRef.current) cancelAnimationFrame(readCheckRafRef.current);
      readCheckRafRef.current = requestAnimationFrame(() => {
        readCheckRafRef.current = null;
        triggerReadCheckRef.current?.();
      });
    }
    if (!activeChat?.id || !setMessagesInCache || messages.length === 0) return;
    const chatId = activeChat.id;
    const cacheable = messages.filter((m) => !m._syntheticPreview);
    if (cacheable.length === 0) return;
    const timer = setTimeout(() => {
      setMessagesInCache(chatId, cacheable);
    }, 150);
    return () => {
      clearTimeout(timer);
      if (readCheckRafRef.current) {
        cancelAnimationFrame(readCheckRafRef.current);
        readCheckRafRef.current = null;
      }
    };
  }, [activeChat?.id, messages, setMessagesInCache]);

  // Re-evaluate read receipts whenever app foreground visibility, window focus, or Messages tab changes
  useEffect(() => {
    const scheduleReadCheck = () => {
      if (readCheckRafRef.current) cancelAnimationFrame(readCheckRafRef.current);
      readCheckRafRef.current = requestAnimationFrame(() => {
        readCheckRafRef.current = null;
        triggerReadCheckRef.current?.();
      });
    };

    const handleVis = () => {
      if (document.visibilityState === "visible") {
        scheduleReadCheck();
      }
    };
    window.addEventListener("visibilitychange", handleVis);
    window.addEventListener("focus", scheduleReadCheck);
    const unsubTab = activeChatTrackingService.onTabChange((isMsgTab) => {
      if (isMsgTab) scheduleReadCheck();
    });
    const unsubChat = activeChatTrackingService.onActiveChatChange((cid) => {
      if (cid) scheduleReadCheck();
    });

    return () => {
      window.removeEventListener("visibilitychange", handleVis);
      window.removeEventListener("focus", scheduleReadCheck);
      unsubTab();
      unsubChat();
    };
  }, []);

  // Load older message pages via one-shot cursor query (NEVER tears down live listeners)
  const loadOlderMessages = useCallback(async () => {
    const current = activeChatRef.current;
    if (!current || current._isUnsavedStub || loadingOlderMessages) return;

    const primaryColl: "conversations" | "chats" = current.sourceCollection || (current.isLegacy ? "chats" : "conversations");
    const secondaryColl: "conversations" | "chats" = primaryColl === "chats" ? "conversations" : "chats";
    const primaryDbSource: ChatDbSource = current.sourceDb || "primary";

    const sourceList: ChatSourceRef[] = [];
    const seenSrc = new Set<string>();
    const addSrc = (src: ChatSourceRef) => {
      const k = `${src.dbSource}:${src.collection}:${src.id}`;
      if (!seenSrc.has(k)) {
        seenSrc.add(k);
        sourceList.push(src);
      }
    };
    if (Array.isArray(current.mergedSources) && current.mergedSources.length > 0) {
      current.mergedSources.forEach(addSrc);
    } else {
      addSrc({ id: current.id, collection: primaryColl, dbSource: primaryDbSource });
      if (current.mergedChatIds && current.mergedChatIds.length > 1) {
        current.mergedChatIds.forEach((mId) => {
          addSrc({ id: mId, collection: primaryColl, dbSource: primaryDbSource });
          addSrc({ id: mId, collection: secondaryColl, dbSource: primaryDbSource });
        });
      }
    }

    setLoadingOlderMessages(true);
    try {
      let anyMore = false;
      await Promise.all(
        sourceList.map(async (src) => {
          const srcKey = `${src.dbSource}:${src.collection}:${src.id}`;
          const oldestSnap = oldestDocBySourceRef.current.get(srcKey);
          if (!oldestSnap) return;
          try {
            const targetDb = getFirestoreForChatSource(src.dbSource);
            const colRef = collection(targetDb, src.collection, src.id, "messages");
            const olderQuery = query(
              colRef,
              orderBy("createdAt", "asc"),
              endBefore(oldestSnap),
              limitToLast(LIVE_MESSAGE_WINDOW)
            );
            const snap = await getDocs(olderQuery);
            if (!snap.empty) {
              oldestDocBySourceRef.current.set(srcKey, snap.docs[0]);
              if (snap.size >= LIVE_MESSAGE_WINDOW) {
                anyMore = true;
              }
              const sourcePrefix = `${src.dbSource}:${src.collection}:${src.id}:`;
              snap.forEach((docSnap) => {
                const storeKey = `${sourcePrefix}${docSnap.id}`;
                const msg = docSnap.data({ serverTimestamps: "estimate" }) as ExtendedMessage;
                if (deletedForMeSetRef.current.has(docSnap.id) || msg.deletedFor?.includes(currentUserId)) {
                  olderMessagesRef.current.delete(storeKey);
                  return;
                }
                const deleted = Boolean(
                  deletedForEveryoneSetRef.current.has(docSnap.id) ||
                  isMessageDeleted(msg)
                );
                const isMsgRead = Boolean(msg.isRead || msg.status === "seen");
                olderMessagesRef.current.set(storeKey, {
                  ...msg,
                  id: docSnap.id,
                  sourceDb: src.dbSource,
                  sourceCollection: src.collection,
                  sourceChatId: src.id,
                  isRead: isMsgRead,
                  status: isMsgRead ? "seen" : msg.status,
                  deleted,
                  isDeleted: deleted,
                  ...(deleted ? {
                    text: (msg as any).deletedByAccount || msg.text === "Message deleted" ? "Message deleted" : "This message was deleted",
                    imageUrl: undefined,
                    videoUrl: undefined,
                    audioUrl: undefined,
                    fileUrl: undefined,
                    fileName: undefined,
                    fileSize: undefined,
                    reactions: {},
                    pinned: false,
                  } : {}),
                });
              });
            } else {
              oldestDocBySourceRef.current.delete(srcKey);
            }
          } catch (err) {
            console.warn("Could not load earlier messages for source:", srcKey, err);
          }
        })
      );

      if (activeChatRef.current?.id === current.id) {
        setHasOlderMessages(anyMore);
        updateCombinedMessagesRef.current?.(false);
      }
    } finally {
      setLoadingOlderMessages(false);
    }
  }, [currentUserId, loadingOlderMessages]);

  // Listen to active chat details (Presence, typing, and bounded real-time messages)
  useEffect(() => {
    const targetChatId = activeChat?.id || null;
    const isSameChat = targetChatId && activeListeningChatIdRef.current === targetChatId;
    activeListeningChatIdRef.current = targetChatId;

    if (!isSameChat) {
      isFirstLoadRef.current = true;
      chatOpenedAtRef.current = Date.now();
      isNearBottomRef.current = true;
      prevFirstMsgIdRef.current = null;
      prevLastMsgIdRef.current = null;
      prevScrollHeightRef.current = 0;
      prevScrollTopRef.current = 0;
    }

    if (!activeChat) {
      if (!displayChat) {
        setMessages([]);
      }
      setHasConfirmedServerSnap(false);
      setIsConnectingMessages(false);
      setOtherUserTyping(false);
      setOtherUserPresence(null);
      triggerReadCheckRef.current = null;
      updateCombinedMessagesRef.current = null;
      return;
    }

    if (!isTabActive) {
      setOtherUserTyping(false);
      triggerReadCheckRef.current = null;
      updateCombinedMessagesRef.current = null;
      return;
    }

    if (!isSameChat) {
      setHasConfirmedServerSnap(Boolean(activeChat._isUnsavedStub));
      setIsConnectingMessages(false);
    }

    const otherId = Array.isArray(activeChat.participantIds) ? activeChat.participantIds.find((id) => id !== currentUserId) : undefined;

    const isGenericChatPreview = (txt?: string): boolean => {
      const t = (txt || "").trim().toLowerCase();
      if (!t) return true;
      return (
        t.startsWith("sent a photo") ||
        t.startsWith("sent a video") ||
        t.startsWith("sent a view once") ||
        t.startsWith("sent a replayable") ||
        t.startsWith("sent a voice note") ||
        t.startsWith("sent a file") ||
        t.startsWith("shared a ") ||
        t === "started a conversation" ||
        t === "conversation initiated" ||
        t === "this message was deleted" ||
        t.startsWith("missed ")
      );
    };

    // 1. Instant zero-flicker hydration from sync memory cache -> IndexedDB -> latest parent chat preview
    if (!isSameChat) {
      const cacheKeys = Array.from(new Set([activeChat.id, ...(activeChat.mergedChatIds || [])]));
      const combinedCached: ExtendedMessage[] = [];
      const seenCachedKeys = new Set<string>();
      cacheKeys.forEach((k) => {
        const memList = getSyncMemoryCachedMessages(currentUserId, k) as ExtendedMessage[] | null;
        const reactList = (getCachedChatMessages(k) as ExtendedMessage[]) || [];
        const list = memList && memList.length >= reactList.length ? memList : reactList;
        list.forEach((m) => {
          if (m?._syntheticPreview) return;
          const dedupeKey = m.clientMsgId || m.id;
          if (!seenCachedKeys.has(dedupeKey) && !seenCachedKeys.has(m.id)) {
            seenCachedKeys.add(dedupeKey);
            seenCachedKeys.add(m.id);
            combinedCached.push(m);
          }
        });
      });

      const sortedCached = combinedCached.sort(compareMessagesAsc);

      // If parent chat already knows about a newer text message than local cache, use as temporary preview until real messages arrive
      const parentLastMsg = (activeChat.lastMessage || "").trim();
      const parentLastTs = getTimestampMs(activeChat.lastMessageAt || activeChat.lastMessageTime || activeChat.updatedAt);
      const latestCachedMsg = sortedCached.length > 0 ? sortedCached[sortedCached.length - 1] : null;
      const latestCachedTs = latestCachedMsg ? getMessageTimeMs(latestCachedMsg) : 0;
      const tailHasSameText = Boolean(
        latestCachedMsg &&
        (latestCachedMsg.text || "").trim() === parentLastMsg &&
        (!activeChat.lastMessageSenderId || latestCachedMsg.senderId === activeChat.lastMessageSenderId)
      );

      if (
        parentLastMsg &&
        !isGenericChatPreview(parentLastMsg) &&
        parentLastTs > 0 &&
        !tailHasSameText &&
        (sortedCached.length === 0 || parentLastTs > latestCachedTs + 250)
      ) {
        const previewId = `preview_${activeChat.id}_${parentLastTs}`;
        sortedCached.push({
          id: previewId,
          clientMsgId: previewId,
          _syntheticPreview: true,
          senderId: activeChat.lastMessageSenderId || otherId || "",
          text: parentLastMsg,
          createdAt: parentLastTs,
          timestamp: parentLastTs,
          clientTimestamp: parentLastTs,
          status: "delivered",
          isRead: false,
          deleted: false,
          reactions: {},
          deletedFor: [],
        });
        sortedCached.sort(compareMessagesAsc);
      }

      if (sortedCached.length > 0) {
        sortedCached.forEach((cm) => seenRenderedMsgKeysRef.current.add(cm.clientMsgId || cm.id));
        chatAnchorLockUntilRef.current = Date.now() + 1400;
        setMessages(sortedCached);
        setLoadingMessages(false);
      } else {
        chatAnchorLockUntilRef.current = Date.now() + 1400;
        const confirmedPreviouslyEmpty = loadedEmptyChatIdsRef.current.has(activeChat.id);
        setHasConfirmedServerSnap(Boolean(activeChat._isUnsavedStub || confirmedPreviouslyEmpty));
        setLoadingMessages(!activeChat._isUnsavedStub && !confirmedPreviouslyEmpty);
        setMessages([]);

        // Step 2 in open order: asynchronously hydrate from IndexedDB if sync memory missed
        if (!activeChat._isUnsavedStub && currentUserId) {
          Promise.all(cacheKeys.map((k) => readChatMessagesFromIdb(currentUserId, k)))
            .then((lists) => {
              if (isEffectCleanedUp || hasPrimaryServerSnap || messagesStore.size > 0) return;
              const idbCombined: ExtendedMessage[] = [];
              const idbSeen = new Set<string>();
              lists.forEach((lst) => {
                (lst || []).forEach((m: ExtendedMessage) => {
                  if (!m || m._syntheticPreview) return;
                  const dk = m.clientMsgId || m.id;
                  if (!idbSeen.has(dk) && !idbSeen.has(m.id)) {
                    idbSeen.add(dk);
                    idbSeen.add(m.id);
                    idbCombined.push(m);
                  }
                });
              });
              if (idbCombined.length > 0) {
                idbCombined.sort(compareMessagesAsc);
                idbCombined.forEach((cm) => seenRenderedMsgKeysRef.current.add(cm.clientMsgId || cm.id));
                setMessages(idbCombined);
                setLoadingMessages(false);
              }
            })
            .catch((err) => {
              logWarn("chat.cache.idbRead", err);
            });
        }
      }
    }

    const fallbackTimer = setTimeout(() => {
      if (!isEffectCleanedUp && messagesStore.size === 0 && !hasPrimaryServerSnap) {
        setIsConnectingMessages(true);
      }
    }, 2500);

    const primaryColl: "conversations" | "chats" = activeChat.sourceCollection || (activeChat.isLegacy ? "chats" : "conversations");
    const secondaryColl: "conversations" | "chats" = primaryColl === "chats" ? "conversations" : "chats";
    const primaryDbSource: ChatDbSource = activeChat.sourceDb || "primary";
    const messagesStore = new Map<string, ExtendedMessage>();
    let batchCommitInFlight = false;
    let hasPrimaryServerSnap = false;
    let isEffectCleanedUp = false;

    const updateCombinedMessages = (isFromCache = false) => {
      const mergedMap = new Map<string, ExtendedMessage>();
      olderMessagesRef.current.forEach((m, k) => mergedMap.set(k, m));
      messagesStore.forEach((m, k) => mergedMap.set(k, m));
      const allLoaded = Array.from(mergedMap.values());
      allLoaded.sort(compareMessagesAsc);

      const confirmedEmptyFromCacheOnly = isFromCache && allLoaded.length === 0 && !hasPrimaryServerSnap;
      if (confirmedEmptyFromCacheOnly) {
        setLoadingMessages(true);
        return;
      }

      clearTimeout(fallbackTimer);
      setIsConnectingMessages(false);

      setMessages(prev => {
        if (seenRenderedMsgKeysRef.current.size === 0 && allLoaded.length > 0) {
          allLoaded.forEach((m) => seenRenderedMsgKeysRef.current.add(m.clientMsgId || m.id));
        }

        const nowTs = Date.now();
        const pendingOptimistic = prev.filter(m =>
          m._optimisticPending ||
          m.id.startsWith("optimistic_") ||
          (m._fromPush && (
            isFromCache ||
            !hasPrimaryServerSnap ||
            nowTs - (m._receivedLocallyAt || chatOpenedAtRef.current) < 12000
          )) ||
          (m._syntheticPreview && !hasPrimaryServerSnap && isFromCache && allLoaded.length === 0)
        );
        const unresolved = pendingOptimistic.filter(o => {
          if (o._syntheticPreview && (allLoaded.length > 0 || hasPrimaryServerSnap)) return false;
          const matchedServer = allLoaded.find(s => {
            if (s.id === o.id || (o.clientMsgId && s.clientMsgId === o.clientMsgId) || s.clientMsgId === o.id) return true;
            const senderMatch = !o.senderId || s.senderId === o.senderId;
            const textMatch = (s.text || "").trim() === (o.text || "").trim();
            const imageMatch = !o.imageUrl || s.imageUrl === o.imageUrl;
            const videoMatch = !o.videoUrl || s.videoUrl === o.videoUrl;
            const audioMatch = !o.audioUrl || s.audioUrl === o.audioUrl;
            const fileMatch = !o.fileUrl || s.fileUrl === o.fileUrl;
            const timeDiff = Math.abs(getMessageTimeMs(s) - getMessageTimeMs(o));
            return senderMatch && textMatch && imageMatch && videoMatch && audioMatch && fileMatch && timeDiff < 60000;
          });
          if (matchedServer) {
            // Preserve zero-flicker replacement: mark reconciled server key as already rendered
            seenRenderedMsgKeysRef.current.add(matchedServer.clientMsgId || matchedServer.id);
            seenRenderedMsgKeysRef.current.add(matchedServer.id);
            return false;
          }
          return true;
        });

        const seen = new Set<string>();
        const finalMsgs: ExtendedMessage[] = [];
        [...allLoaded, ...unresolved].forEach(m => {
          const dedupeKey = m.clientMsgId || m.id;
          if (!seen.has(dedupeKey) && !seen.has(m.id)) {
            seen.add(dedupeKey);
            seen.add(m.id);
            finalMsgs.push(m);
          }
        });

        finalMsgs.sort(compareMessagesAsc);

        if (prev.length === finalMsgs.length && prev.length > 0) {
          let unchanged = true;
          for (let i = 0; i < prev.length; i++) {
            const p = prev[i];
            const n = finalMsgs[i];
            if (
              p.id !== n.id ||
              p.clientMsgId !== n.clientMsgId ||
              p.text !== n.text ||
              p.status !== n.status ||
              p.isRead !== n.isRead ||
              p.deleted !== n.deleted ||
              p.isEdited !== n.isEdited ||
              p.reactions !== n.reactions ||
              p.openedBy?.length !== n.openedBy?.length ||
              Boolean(p._fromPush) !== Boolean(n._fromPush) ||
              Boolean(p._syntheticPreview) !== Boolean(n._syntheticPreview) ||
              Boolean(p._hasPendingWrites) !== Boolean(n._hasPendingWrites) ||
              Boolean(p.sendError) !== Boolean(n.sendError)
            ) {
              unchanged = false;
              break;
            }
          }
          if (unchanged) return prev;
        }

        return finalMsgs;
      });

      if (allLoaded.length > 0) {
        loadedEmptyChatIdsRef.current.delete(activeChat.id);
      } else if (!isFromCache || hasPrimaryServerSnap) {
        loadedEmptyChatIdsRef.current.add(activeChat.id);
      }

      if (!isFromCache || hasPrimaryServerSnap) {
        setHasConfirmedServerSnap(true);
      }
      setLoadingMessages(false);
    };
    updateCombinedMessagesRef.current = updateCombinedMessages;

    const markMessagesDelivered = (fallbackColl: string, fallbackChatId: string, fallbackDbSource: ChatDbSource) => {
      if (isEffectCleanedUp) return;
      const reqStatus = activeChatRef.current?.requestStatus;
      if (reqStatus === "declined" || reqStatus === "deleted") return;
      const canSeeNow = canMarkMessagesAsSeenRef.current(fallbackChatId);
      const toDeliver: Array<{ dbSource: ChatDbSource; coll: string; chatDocId: string; msgId: string; storeKey: string }> = [];

      messagesStore.forEach((m, storeKey) => {
        if (
          !m.deleted &&
          !m.isDeleted &&
          m.senderId !== currentUserId &&
          !m.isRead &&
          (!m.status || m.status === "sent") &&
          !markedDeliveredIdsRef.current.has(storeKey) &&
          !markedSeenIdsRef.current.has(storeKey)
        ) {
          // If user is actively viewing right now and the bubble is visible, skip delivered and let seen commit directly
          if (canSeeNow) {
            const el = document.getElementById(`msg-bubble-${m.id}`);
            const container = chatScrollContainerRef.current;
            if (el && container) {
              const cRect = container.getBoundingClientRect();
              const eRect = el.getBoundingClientRect();
              if (eRect.height > 0 && eRect.bottom > cRect.top + 8 && eRect.top < cRect.bottom - 8) {
                return;
              }
            }
          }
          toDeliver.push({
            dbSource: m.sourceDb || fallbackDbSource,
            coll: m.sourceCollection || fallbackColl,
            chatDocId: m.sourceChatId || fallbackChatId,
            msgId: m.id,
            storeKey,
          });
        }
      });

      if (toDeliver.length === 0) return;
      const slice = toDeliver.slice(0, 50);
      slice.forEach((item) => markedDeliveredIdsRef.current.add(item.storeKey));

      const byDb = new Map<ChatDbSource, typeof slice>();
      slice.forEach((item) => {
        const list = byDb.get(item.dbSource) || [];
        list.push(item);
        byDb.set(item.dbSource, list);
      });

      byDb.forEach((items, dbSrc) => {
        const targetDb = getFirestoreForChatSource(dbSrc);
        const batch = writeBatch(targetDb);
        items.forEach((item) => {
          batch.update(doc(targetDb, item.coll, item.chatDocId, "messages", item.msgId), {
            status: "delivered",
          });
        });
        batch.commit().catch((err) => {
          logWarn("chat.receipts.delivered", err);
          console.warn("Could not mark messages delivered:", err);
          items.forEach((item) => markedDeliveredIdsRef.current.delete(item.storeKey));
        });
      });
    };

    const flushUnreadReceipts = (fallbackColl: string, fallbackChatId: string, fallbackDbSource: ChatDbSource) => {
      if (isEffectCleanedUp || batchCommitInFlight) return;
      if (!canMarkMessagesAsSeenRef.current(fallbackChatId)) {
        // Still confirm delivery (double grey ticks) without falsely marking read
        markMessagesDelivered(fallbackColl, fallbackChatId, fallbackDbSource);
        return;
      }

      const container = chatScrollContainerRef.current;
      if (!container) return;
      const containerRect = container.getBoundingClientRect();
      if (containerRect.width === 0 || containerRect.height === 0) return;

      const unreadToMark: Array<{ dbSource: ChatDbSource; coll: string; chatDocId: string; msgId: string; storeKey: string }> = [];
      let totalRemainingUnread = 0;

      // Combine live + loaded older messages to determine accurate remaining unread & latest message
      const allKnown = new Map<string, ExtendedMessage>();
      olderMessagesRef.current.forEach((m, k) => allKnown.set(k, m));
      messagesStore.forEach((m, k) => allKnown.set(k, m));

      let latestMsg: ExtendedMessage | null = null;
      let latestMsgTime = -1;

      allKnown.forEach((m, storeKey) => {
        if (!m.deleted && !m.isDeleted) {
          const ts = getMessageTimeMs(m);
          if (ts >= latestMsgTime) {
            latestMsgTime = ts;
            latestMsg = m;
          }
        }
        if (
          !m.deleted &&
          !m.isDeleted &&
          m.senderId !== currentUserId &&
          (!m.isRead || m.status !== "seen") &&
          !markedSeenIdsRef.current.has(storeKey)
        ) {
          const el = document.getElementById(`msg-bubble-${m.id}`);
          const elRect = el ? el.getBoundingClientRect() : null;
          const isVisibleInReadingArea = Boolean(
            elRect &&
            elRect.height > 0 &&
            elRect.bottom > containerRect.top + 8 &&
            elRect.top < containerRect.bottom - 8
          );
          if (isVisibleInReadingArea) {
            unreadToMark.push({
              dbSource: m.sourceDb || fallbackDbSource,
              coll: m.sourceCollection || fallbackColl,
              chatDocId: m.sourceChatId || fallbackChatId,
              msgId: m.id,
              storeKey,
            });
          } else {
            totalRemainingUnread += 1;
          }
        }
      });

      if (unreadToMark.length === 0) return;

      const batchSlice = unreadToMark.slice(0, 100);
      const willRemainingCount = Math.max(0, totalRemainingUnread + (unreadToMark.length - batchSlice.length));
      batchSlice.forEach((item) => markedSeenIdsRef.current.add(item.storeKey));
      batchCommitInFlight = true;

      const markedSet = new Set(batchSlice.map((b) => b.msgId));
      const latestIsIncomingAndNowSeen = Boolean(
        latestMsg &&
        (latestMsg as ExtendedMessage).senderId !== currentUserId &&
        (
          (latestMsg as ExtendedMessage).isRead ||
          (latestMsg as ExtendedMessage).status === "seen" ||
          markedSet.has((latestMsg as ExtendedMessage).id)
        )
      );

      // Group writes per Firestore DB instance
      const byDb = new Map<ChatDbSource, typeof batchSlice>();
      batchSlice.forEach((item) => {
        const list = byDb.get(item.dbSource) || [];
        list.push(item);
        byDb.set(item.dbSource, list);
      });

      const nowRead = new Date();
      const commitPromises = Array.from(byDb.entries()).map(([dbSrc, items]) => {
        const targetDb = getFirestoreForChatSource(dbSrc);
        const msgBatch = writeBatch(targetDb);
        items.forEach((item) => {
          msgBatch.update(doc(targetDb, item.coll, item.chatDocId, "messages", item.msgId), {
            isRead: true,
            status: "seen",
            readAt: nowRead,
          });
        });

        const msgWritePromise = msgBatch.commit().catch((err) => {
          logWarn("chat.receipts.seen", err);
          console.warn("Could not commit message read receipts batch:", err);
          items.forEach((item) => markedSeenIdsRef.current.delete(item.storeKey));
        });

        const parentColl = items[0].coll;
        const parentChatId = items[0].chatDocId;
        const parentReadPatch: Record<string, any> = {
          [`unreadCount.${currentUserId}`]: willRemainingCount,
          ...(willRemainingCount === 0 ? { [`unreadMentionCount.${currentUserId}`]: 0 } : {}),
          ...(latestIsIncomingAndNowSeen && willRemainingCount === 0 ? { lastMessageStatus: "seen" } : {}),
        };

        const parentPromises: Promise<void>[] = [
          updateDoc(doc(targetDb, parentColl, parentChatId), parentReadPatch).catch((err) => {
            logWarn("chat.receipts.parentUpdate", err);
            console.warn("Parent unreadCount/lastMessageStatus update warning:", err);
          }),
        ];

        if (willRemainingCount === 0 && Array.isArray(activeChatRef.current?.mergedSources)) {
          activeChatRef.current!.mergedSources!.forEach((src) => {
            if (src.dbSource === dbSrc && (src.id !== parentChatId || src.collection !== parentColl)) {
              parentPromises.push(
                updateDoc(doc(targetDb, src.collection, src.id), {
                  [`unreadCount.${currentUserId}`]: 0,
                  [`unreadMentionCount.${currentUserId}`]: 0,
                }).catch((err) => {
                  logWarn("chat.receipts.mergedParentClear", err);
                  console.warn("Merged parent unreadCount clear warning:", src.id, err);
                })
              );
            }
          });
        }

        return Promise.all([msgWritePromise, ...parentPromises]);
      });

      if (willRemainingCount === 0 && typeof window !== "undefined") {
        const syncedReadIds = Array.from(
          new Set([fallbackChatId, ...(activeChatRef.current?.mergedChatIds || [])].filter(Boolean))
        );
        syncedReadIds.forEach((cid) => {
          window.dispatchEvent(new CustomEvent("swapskill_chat_marked_read", { detail: { chatId: cid } }));
        });
      }

      Promise.all(commitPromises).finally(() => {
        batchCommitInFlight = false;
        if (!isEffectCleanedUp) {
          flushUnreadReceipts(fallbackColl, fallbackChatId, fallbackDbSource);
        }
      });
    };
    triggerReadCheckRef.current = () => flushUnreadReceipts(primaryColl, activeChat.id, primaryDbSource);

    const handleSnapshotDocs = (
      snapshot: any,
      collName: "conversations" | "chats",
      cId: string,
      dbSource: ChatDbSource,
      isPrimaryQuery = false
    ) => {
      const srcKey = `${dbSource}:${collName}:${cId}`;
      if (snapshot.docs && snapshot.docs.length > 0 && !oldestDocBySourceRef.current.has(srcKey)) {
        oldestDocBySourceRef.current.set(srcKey, snapshot.docs[0]);
      }
      if (isPrimaryQuery) {
        if (olderMessagesRef.current.size === 0) {
          setHasOlderMessages(snapshot.size >= LIVE_MESSAGE_WINDOW);
        }
        if (!snapshot.metadata?.fromCache) {
          hasPrimaryServerSnap = true;
        }
      }

      const sourcePrefix = `${dbSource}:${collName}:${cId}:`;
      snapshot.docChanges().forEach((change: any) => {
        if (change.type === "removed") {
          messagesStore.delete(`${sourcePrefix}${change.doc.id}`);
        }
      });

      snapshot.forEach((docSnap: any) => {
        const storeKey = `${sourcePrefix}${docSnap.id}`;
        const msg = docSnap.data({ serverTimestamps: "estimate" }) as ExtendedMessage;
        if (deletedForMeSetRef.current.has(docSnap.id) || msg.deletedFor?.includes(currentUserId)) {
          messagesStore.delete(storeKey);
          return;
        }

        const deleted = Boolean(
          deletedForEveryoneSetRef.current.has(docSnap.id) || 
          isMessageDeleted(msg)
        );

        const isMsgRead = Boolean(msg.isRead || msg.status === "seen");
        const hasPendingWrites = Boolean(docSnap.metadata?.hasPendingWrites);
        const processedMsg: ExtendedMessage = {
          ...msg,
          id: docSnap.id,
          sourceDb: dbSource,
          sourceCollection: collName,
          sourceChatId: cId,
          _hasPendingWrites: hasPendingWrites,
          isRead: isMsgRead,
          status: isMsgRead ? "seen" : (msg.status || "sent"),
          deleted,
          isDeleted: deleted,
          ...(deleted ? {
            text: (msg as any).deletedByAccount || msg.text === "Message deleted" ? "Message deleted" : "This message was deleted",
            imageUrl: undefined,
            videoUrl: undefined,
            audioUrl: undefined,
            fileUrl: undefined,
            fileName: undefined,
            fileSize: undefined,
            reactions: {},
            pinned: false,
            faceOffShare: undefined
          } : {})
        };

        messagesStore.set(storeKey, processedMsg);
      });

      updateCombinedMessages(Boolean(snapshot.metadata?.fromCache));
      requestAnimationFrame(() => {
        if (!isEffectCleanedUp) {
          flushUnreadReceipts(collName, cId, dbSource);
        }
      });
    };

    const unsubscribers: (() => void)[] = [];
    const targetChatIds = Array.from(new Set([activeChat.id, ...(activeChat.mergedChatIds || [])]));

    const sourceListenerMap = new Map<string, ChatSourceRef>();
    const addSource = (src: ChatSourceRef) => {
      const k = `${src.dbSource}:${src.collection}:${src.id}`;
      if (!sourceListenerMap.has(k)) {
        sourceListenerMap.set(k, src);
      }
    };

    if (Array.isArray(activeChat.mergedSources) && activeChat.mergedSources.length > 0) {
      activeChat.mergedSources.forEach(addSource);
    } else {
      addSource({ id: activeChat.id, collection: primaryColl, dbSource: primaryDbSource });
      if (activeChat.mergedChatIds && activeChat.mergedChatIds.length > 1) {
        activeChat.mergedChatIds.forEach((mId) => {
          addSource({ id: mId, collection: primaryColl, dbSource: primaryDbSource });
          addSource({ id: mId, collection: secondaryColl, dbSource: primaryDbSource });
        });
      }
    }
    const listenerSources = Array.from(sourceListenerMap.values());

    // Listen to instant push-synced messages targeting this currently open chat (0 extra reads)
    const handleOpenChatPushSync = (e: Event) => {
      const detail = (e as CustomEvent<any>).detail;
      if (!detail || !detail.chatId) return;
      const matchesOpenChat =
        targetChatIds.includes(detail.chatId) ||
        Boolean(otherId && detail.senderId && detail.senderId === otherId);
      if (!matchesOpenChat) return;

      const rawPushText = (detail.fullMessage || detail.message || "").trim();
      if (!rawPushText || isGenericChatPreview(rawPushText)) return;
      const reqMatch = rawPushText.match(/^sent you a message request:\s*"([\s\S]*)"$/i);
      const cleanPushText = reqMatch ? reqMatch[1] : rawPushText;
      if (!cleanPushText) return;

      const pushTs = typeof detail.createdAtMs === "number" && detail.createdAtMs > 0 ? detail.createdAtMs : Date.now();
      const pushKey = detail.messageId || `push_${pushTs}_${Math.random().toString(36).slice(2, 6)}`;

      setLoadingMessages(false);
      setMessages((prev) => {
        const exists = prev.some((m) => {
          if (detail.messageId && (m.id === detail.messageId || m.clientMsgId === detail.messageId)) return true;
          const sameSender = !detail.senderId || m.senderId === detail.senderId;
          const sameText = (m.text || "").trim() === cleanPushText;
          return sameSender && sameText && Math.abs(getMessageTimeMs(m) - pushTs) < 60000;
        });
        if (exists) return prev;
        const pushMsg: ExtendedMessage = {
          id: detail.messageId ? `push_${detail.messageId}` : pushKey,
          clientMsgId: pushKey,
          _fromPush: true,
          _receivedLocallyAt: Date.now(),
          senderId: detail.senderId || otherId || "",
          text: cleanPushText,
          createdAt: pushTs,
          timestamp: pushTs,
          clientTimestamp: pushTs,
          status: "delivered",
          isRead: false,
          deleted: false,
          reactions: {},
          deletedFor: [],
        };
        const next = [...prev, pushMsg];
        next.sort(compareMessagesAsc);
        return next;
      });
    };

    window.addEventListener("swapskill_sync_message_from_push", handleOpenChatPushSync);
    window.addEventListener("swapskill_new_message_notif", handleOpenChatPushSync);
    unsubscribers.push(() => {
      window.removeEventListener("swapskill_sync_message_from_push", handleOpenChatPushSync);
      window.removeEventListener("swapskill_new_message_notif", handleOpenChatPushSync);
    });

    // Listen to each resolved subcollection source with a stable bounded live tail window
    if (activeChat._isUnsavedStub) {
      clearTimeout(fallbackTimer);
      setHasConfirmedServerSnap(true);
      setIsConnectingMessages(false);
      setLoadingMessages(false);
    } else {
      listenerSources.forEach((src, idx) => {
        try {
          const targetDb = getFirestoreForChatSource(src.dbSource);
          const colRef = collection(targetDb, src.collection, src.id, "messages");
          const q = query(colRef, orderBy("createdAt", "asc"), limitToLast(LIVE_MESSAGE_WINDOW));
          const qFallback = query(colRef, limit(LIVE_MESSAGE_WINDOW));

          const runLegacyGetDocsFallback = () => {
            getDocs(q)
              .catch(() => getDocs(qFallback))
              .then((snapshot) => {
                if (!isEffectCleanedUp && snapshot) {
                  handleSnapshotDocs(snapshot, src.collection, src.id, src.dbSource, idx === 0);
                }
              })
              .catch(() => {
                if (!isEffectCleanedUp && idx === 0 && messagesStore.size === 0) {
                  setIsConnectingMessages(true);
                }
              });
          };

          const unsub = onSnapshot(q, { includeMetadataChanges: true }, (snapshot) => {
            handleSnapshotDocs(snapshot, src.collection, src.id, src.dbSource, idx === 0);
          }, (err: any) => {
            if (isEffectCleanedUp) return;
            const errCode = err?.code;
            const isIndexOrQueryFallback = errCode === "failed-precondition" || errCode === "invalid-argument";
            if (isIndexOrQueryFallback) {
              const unsubFallback = onSnapshot(qFallback, { includeMetadataChanges: true }, (fallbackSnap) => {
                handleSnapshotDocs(fallbackSnap, src.collection, src.id, src.dbSource, idx === 0);
              }, () => {
                if (src.dbSource === "legacyDefault") {
                  runLegacyGetDocsFallback();
                } else if (!isEffectCleanedUp && idx === 0 && messagesStore.size === 0) {
                  setIsConnectingMessages(true);
                }
              });
              unsubscribers.push(unsubFallback);
              return;
            }
            if (src.dbSource === "legacyDefault") {
              runLegacyGetDocsFallback();
            } else if (idx === 0 && messagesStore.size === 0) {
              setIsConnectingMessages(true);
            }
          });
          unsubscribers.push(unsub);
        } catch (e) {
          if (idx === 0 && messagesStore.size === 0) {
            setIsConnectingMessages(true);
          }
        }
      });
    }

    const unsubscribeMessages = () => {
      unsubscribers.forEach(fn => fn());
    };

    // 2. Realtime typing indicators inside typingStatus collection
    const currentChatId = activeChat.id;
    const typingDocRef = doc(db, "typingStatus", currentChatId);

    const unsubscribeTyping = (!activeChat._isUnsavedStub && activeChat.sourceDb !== "legacyDefault")
      ? onSnapshot(typingDocRef, (snapshot) => {
      if (activeChatRef.current?.id !== currentChatId) return;

      if (otherTypingTimerRef.current) {
        clearTimeout(otherTypingTimerRef.current);
        otherTypingTimerRef.current = null;
      }

      if (!snapshot.exists() || !otherId || otherId === currentUserId) {
        setOtherUserTyping(false);
        return;
      }

      const data = snapshot.data();
      const isTypingFlag = data[`${otherId}_typing`] !== undefined
        ? Boolean(data[`${otherId}_typing`])
        : Boolean(data[otherId]);

      if (!isTypingFlag) {
        setOtherUserTyping(false);
        return;
      }

      let lastTypedMs = 0;
      const userTs = data[`${otherId}_updatedAt`];
      if (userTs) {
        lastTypedMs = typeof userTs === "number"
          ? userTs
          : (userTs?.toMillis?.() || new Date(userTs).getTime());
      } else if (data.updatedAt) {
        const topTs = data.updatedAt;
        lastTypedMs = typeof topTs === "number"
          ? topTs
          : (topTs?.toMillis?.() || new Date(topTs).getTime());
      }

      const now = Date.now();
      const age = now - lastTypedMs;

      if (lastTypedMs > 0 && age >= 3500) {
        setOtherUserTyping(false);
        return;
      }

      setOtherUserTyping(true);

      const remainingMs = lastTypedMs > 0 ? Math.max(400, 3500 - age) : 3000;
      otherTypingTimerRef.current = setTimeout(() => {
        if (activeChatRef.current?.id === currentChatId) {
          setOtherUserTyping(false);
        }
      }, remainingMs);
    }, (err) => {
      console.warn("Typing status listener error:", err);
      setOtherUserTyping(false);
    })
      : () => {};

    // 3. Realtime presence indicator
    let unsubscribePresence = () => {};
    if (otherId) {
      const presenceDocRef = doc(db, "userPresence", otherId);
      unsubscribePresence = onSnapshot(presenceDocRef, (snapshot) => {
        if (snapshot.exists()) {
          const data = snapshot.data();
          setOtherUserPresence({
            status: data.status || "offline",
            lastSeen: data.lastSeen
          });
        } else {
          setOtherUserPresence(null);
        }
      }, (err) => {
        console.warn("User presence listener error:", err);
      });
    }

    return () => {
      isEffectCleanedUp = true;
      triggerReadCheckRef.current = null;
      updateCombinedMessagesRef.current = null;
      clearTimeout(fallbackTimer);
      if (otherTypingTimerRef.current) {
        clearTimeout(otherTypingTimerRef.current);
        otherTypingTimerRef.current = null;
      }
      unsubscribeMessages();
      unsubscribeTyping();
      unsubscribePresence();

      setOtherUserTyping(false);

      if (isTypingRef.current && currentChatId) {
        isTypingRef.current = false;
        setIsTyping(false);
        updateTypingStatusRef.current(false, currentChatId);
      }
    };
  }, [
    activeChat?.id,
    activeChat?.isLegacy,
    activeChat?.sourceDb,
    activeChat?.sourceCollection,
    activeChat?._isUnsavedStub,
    Boolean(isPendingMessageRequestForUser(activeChat, currentUserId)),
    (activeChat?.mergedSources || []).map((s) => `${s.dbSource}:${s.collection}:${s.id}`).join("|"),
    currentUserId,
    isTabActive,
  ]);

  // Handle scrolling to track scroll position & flush newly visible read receipts
  const handleScroll = () => {
    const container = chatScrollContainerRef.current;
    if (!container) return;
    const distance = container.scrollHeight - container.scrollTop - container.clientHeight;
    const nearBottom = distance <= 140;

    if (
      !userInteractingRef.current &&
      (Date.now() < chatAnchorLockUntilRef.current || (isNearBottomRef.current && Date.now() < viewportTransitionUntilRef.current)) &&
      !nearBottom
    ) {
      pinToBottomInstant();
      isNearBottomRef.current = true;
      setShowScrollBottom(false);
      setUnreadAwayCount(0);
      return;
    }

    isNearBottomRef.current = nearBottom;
    setShowScrollBottom(!nearBottom);
    prevScrollTopRef.current = container.scrollTop;
    if (nearBottom) {
      setUnreadAwayCount(0);
    }

    if (triggerReadCheckRef.current) {
      if (readCheckRafRef.current) cancelAnimationFrame(readCheckRafRef.current);
      readCheckRafRef.current = requestAnimationFrame(() => {
        readCheckRafRef.current = null;
        triggerReadCheckRef.current?.();
      });
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setTypedMessage(val);
    adjustTextareaHeight();

    // Real-time mention detection preceding cursor
    const cursor = e.target.selectionStart ?? val.length;
    const textBeforeCursor = val.slice(0, cursor);
    const mentionMatch = textBeforeCursor.match(/(?:^|\s)@([a-zA-Z0-9_.-]*)$/);

    if (mentionMatch) {
      setShowMentionSuggestions(true);
      const queryStr = mentionMatch[1] || "";
      setMentionQuery(queryStr);
      const atIndex = textBeforeCursor.lastIndexOf("@");
      setMentionStartIndex(atIndex);
      setSelectedMentionIndex(0);
    } else {
      setShowMentionSuggestions(false);
      setMentionQuery("");
      setMentionStartIndex(-1);
    }

    const trimmed = val.trim();
    // 1. If input was cleared or is only whitespace, immediately clear typing status
    if (trimmed.length === 0) {
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }
      if (isTypingRef.current) {
        isTypingRef.current = false;
        setIsTyping(false);
        updateTypingStatus(false);
      }
      return;
    }

    // 2. Debounce/throttle typing writes: trigger on start, and heartbeat refresh every 4000ms
    const now = Date.now();
    if (!isTypingRef.current || now - lastTypingHeartbeatRef.current >= 4000) {
      isTypingRef.current = true;
      setIsTyping(true);
      lastTypingHeartbeatRef.current = now;
      updateTypingStatus(true);
    }

    // 3. Reset idle timeout: automatically clear typing after 3000ms of inactivity
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      isTypingRef.current = false;
      setIsTyping(false);
      updateTypingStatus(false);
    }, 3000);
  };

  // Web Audio Analyser for smooth Real-time Waveform Visualization
  const VOICE_BAR_COUNT = 24;
  const startAnalyser = (stream: MediaStream) => {
    stopAnalyser();
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const audioContext = new AudioCtx();
      if (audioContext.state === "suspended") {
        audioContext.resume().catch(() => {
          // INTENTIONAL: Optional AudioContext unlock when autoplay is blocked.
        });
      }
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);

      audioContextRef.current = audioContext;
      analyserRef.current = analyser;

      const bufferLength = analyser.frequencyBinCount;
      const dataArray = new Uint8Array(bufferLength);
      let lastSampleTs = 0;

      const updateWave = (now: number) => {
        if (!analyserRef.current) return;
        animationFrameRef.current = requestAnimationFrame(updateWave);
        if (now - lastSampleTs < 75) return;
        lastSampleTs = now;

        analyserRef.current.getByteFrequencyData(dataArray);
        let sum = 0;
        for (let i = 0; i < bufferLength; i++) {
          sum += dataArray[i];
        }
        const avg = sum / Math.max(1, bufferLength);
        const normalized = Math.min(1, avg / 95);
        const waveHeight = Math.max(16, Math.min(100, Math.round(16 + normalized * 84)));

        setVoiceWaves((prev) => {
          const base = prev.length === VOICE_BAR_COUNT ? prev : Array.from({ length: VOICE_BAR_COUNT }, () => 16);
          return [...base.slice(1), waveHeight];
        });
      };

      animationFrameRef.current = requestAnimationFrame(updateWave);
    } catch (e) {
      console.warn("Could not start Web Audio analyser:", e);
      let lastFallbackTs = 0;
      const fallbackLoop = (now: number) => {
        animationFrameRef.current = requestAnimationFrame(fallbackLoop);
        if (now - lastFallbackTs < 110) return;
        lastFallbackTs = now;
        const height = Math.floor(Math.random() * 48) + 22;
        setVoiceWaves((prev) => {
          const base = prev.length === VOICE_BAR_COUNT ? prev : Array.from({ length: VOICE_BAR_COUNT }, () => 16);
          return [...base.slice(1), height];
        });
      };
      animationFrameRef.current = requestAnimationFrame(fallbackLoop);
    }
  };

  const stopAnalyser = () => {
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch((e) => console.warn(e));
      audioContextRef.current = null;
    }
    analyserRef.current = null;
  };

  // Live RecordRTC audio recording handlers
  const startRecording = async () => {
    if (isRecording) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setToast({ message: "Voice recording is not supported on this browser.", type: "error" });
      return;
    }

    if (recordIntervalRef.current) {
      clearInterval(recordIntervalRef.current);
      recordIntervalRef.current = null;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const { default: RecordRTC } = await import("recordrtc");
      const isMediaRecorderSupported = typeof MediaRecorder !== "undefined";
      const useWebM = isMediaRecorderSupported && MediaRecorder.isTypeSupported("audio/webm;codecs=opus");
      const useMp4 = !useWebM && isMediaRecorderSupported && MediaRecorder.isTypeSupported("audio/mp4");
      const recorder = new RecordRTC(stream, {
        type: "audio",
        mimeType: (useWebM ? "audio/webm" : useMp4 ? "audio/mp4" : "audio/wav") as any,
        numberOfAudioChannels: 1,
        desiredSampRate: 16000,
        recorderType: useWebM || useMp4 ? RecordRTC.MediaStreamRecorder : RecordRTC.StereoAudioRecorder,
      });

      recorder.startRecording();
      recorderRef.current = recorder;
      recordedDurationRef.current = 0;

      setIsRecording(true);
      setIsPaused(false);
      setRecordingDuration(0);
      setVoiceWaves(Array.from({ length: VOICE_BAR_COUNT }, () => 16));
      setRecordedBlob(null);
      setPreviewAudioUrl(null);

      startAnalyser(stream);

      recordIntervalRef.current = setInterval(() => {
        recordedDurationRef.current += 1;
        setRecordingDuration(recordedDurationRef.current);
      }, 1000);
    } catch (err) {
      console.warn("Audio recording initialization failed:", err);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      setIsRecording(false);
      setIsPaused(false);
      setRecordingDuration(0);
      setToast({ message: "Microphone permission denied or unavailable.", type: "error" });
    }
  };

  const pauseRecording = () => {
    if (recorderRef.current && isRecording && !isPaused) {
      try {
        recorderRef.current.pauseRecording();
      } catch (e) {
        console.warn("Pause recording warning:", e);
      }
      setIsPaused(true);
      if (recordIntervalRef.current) {
        clearInterval(recordIntervalRef.current);
        recordIntervalRef.current = null;
      }
      stopAnalyser();
    }
  };

  const resumeRecording = () => {
    if (recorderRef.current && isRecording && isPaused) {
      try {
        recorderRef.current.resumeRecording();
      } catch (e) {
        console.warn("Resume recording warning:", e);
      }
      setIsPaused(false);

      recordIntervalRef.current = setInterval(() => {
        recordedDurationRef.current += 1;
        setRecordingDuration(recordedDurationRef.current);
      }, 1000);

      if (streamRef.current) {
        startAnalyser(streamRef.current);
      }
    }
  };

  const uploadAndSendVoiceBlob = async (blob: Blob) => {
    if (!blob || blob.size === 0) return;

    if (draftAudioRef.current) {
      draftAudioRef.current.pause();
      draftAudioRef.current = null;
    }
    setDraftIsPlaying(false);

    const mimeType = blob.type || "audio/webm";
    const extension = mimeType.includes("wav") ? "wav" : mimeType.includes("mp4") ? "mp4" : "webm";
    const file = new File([blob], `voice_note_${Date.now()}.${extension}`, { type: mimeType });
    setIsUploadingVoice(true);
    try {
      const url = await handleCloudinaryUpload(file, "voice_notes");
      handleSendMessage({ audioUrl: url });
      discardDraftRecording();
    } catch (e: any) {
      console.warn("Cloudinary voice note upload failed, attempting direct audio fallback:", e);
      try {
        await new Promise<void>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            if (reader.result) {
              handleSendMessage({ audioUrl: reader.result as string });
              discardDraftRecording();
              resolve();
            } else {
              reject(new Error("Empty audio fallback"));
            }
          };
          reader.onerror = () => reject(reader.error || new Error("Audio read error"));
          reader.readAsDataURL(blob);
        });
      } catch (fallbackErr) {
        console.error("Direct voice note fallback failed:", fallbackErr);
        setToast({ message: "Could not send voice note. Please try again.", type: "error" });
      }
    } finally {
      setIsUploadingVoice(false);
    }
  };

  const stopRecordingAndPreview = () => {
    if (recordIntervalRef.current) {
      clearInterval(recordIntervalRef.current);
      recordIntervalRef.current = null;
    }
    stopAnalyser();

    const rec = recorderRef.current;
    recorderRef.current = null;
    if (rec) {
      rec.stopRecording(() => {
        const blob = rec.getBlob();
        try {
          rec.destroy();
        } catch (_) {
          // INTENTIONAL: Best-effort RecordRTC teardown on preview stop.
        }

        if (streamRef.current) {
          streamRef.current.getTracks().forEach((track) => track.stop());
          streamRef.current = null;
        }

        if (!blob || blob.size === 0) {
          setIsRecording(false);
          setIsPaused(false);
          setVoiceWaves([]);
          return;
        }

        const previewUrl = URL.createObjectURL(blob);
        setRecordedBlob(blob);
        setPreviewAudioUrl(previewUrl);
        setDraftDuration(Math.max(1, recordedDurationRef.current));
        setDraftCurrentTime(0);
        setIsRecording(false);
        setIsPaused(false);
      });
    } else {
      setIsRecording(false);
      setIsPaused(false);
      setRecordedBlob(null);
      setPreviewAudioUrl(null);
      setVoiceWaves([]);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
    }
  };

  const sendRecordingNow = () => {
    if (recordIntervalRef.current) {
      clearInterval(recordIntervalRef.current);
      recordIntervalRef.current = null;
    }
    stopAnalyser();

    const rec = recorderRef.current;
    recorderRef.current = null;
    if (rec) {
      rec.stopRecording(() => {
        const blob = rec.getBlob();
        try {
          rec.destroy();
        } catch (_) {
          // INTENTIONAL: Best-effort RecordRTC teardown on immediate send.
        }

        if (streamRef.current) {
          streamRef.current.getTracks().forEach((track) => track.stop());
          streamRef.current = null;
        }

        setIsRecording(false);
        setIsPaused(false);

        if (blob && blob.size > 0) {
          uploadAndSendVoiceBlob(blob);
        } else {
          setVoiceWaves([]);
          setRecordingDuration(0);
        }
      });
    } else {
      cancelRecording();
    }
  };

  const cancelRecording = () => {
    if (recordIntervalRef.current) {
      clearInterval(recordIntervalRef.current);
      recordIntervalRef.current = null;
    }
    stopAnalyser();

    if (recorderRef.current) {
      try {
        recorderRef.current.destroy();
      } catch (_) {
        // INTENTIONAL: Best-effort RecordRTC teardown on cancel.
      }
      recorderRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }

    setIsRecording(false);
    setIsPaused(false);
    setRecordedBlob(null);
    setPreviewAudioUrl(null);
    setVoiceWaves([]);
    recordedDurationRef.current = 0;
    setRecordingDuration(0);
  };

  const discardDraftRecording = () => {
    if (draftAudioRef.current) {
      draftAudioRef.current.pause();
      draftAudioRef.current = null;
    }
    setDraftIsPlaying(false);
    setDraftCurrentTime(0);
    setDraftDuration(0);
    if (previewAudioUrl) {
      URL.revokeObjectURL(previewAudioUrl);
      setPreviewAudioUrl(null);
    }
    setRecordedBlob(null);
    setVoiceWaves([]);
    recordedDurationRef.current = 0;
    setRecordingDuration(0);
    setIsPaused(false);
  };

  const sendDraftRecording = async () => {
    if (!recordedBlob) return;
    await uploadAndSendVoiceBlob(recordedBlob);
  };

  const togglePlayDraft = () => {
    if (!previewAudioUrl) return;
    if (!draftAudioRef.current) {
      const audio = new Audio(previewAudioUrl);
      draftAudioRef.current = audio;
      const syncFiniteDuration = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          setDraftDuration(audio.duration);
        } else if (recordedDurationRef.current > 0) {
          setDraftDuration(recordedDurationRef.current);
        }
      };
      audio.addEventListener("loadedmetadata", syncFiniteDuration);
      audio.addEventListener("durationchange", syncFiniteDuration);
      audio.addEventListener("timeupdate", () => {
        setDraftCurrentTime(audio.currentTime || 0);
      });
      audio.addEventListener("ended", () => {
        setDraftIsPlaying(false);
        setDraftCurrentTime(0);
      });
    }

    if (draftIsPlaying) {
      draftAudioRef.current.pause();
      setDraftIsPlaying(false);
    } else {
      draftAudioRef.current.play().catch((e) => console.warn("Draft audio playback issue:", e));
      setDraftIsPlaying(true);
    }
  };

  const seekDraftAudio = (ratio: number) => {
    const total = Number.isFinite(draftDuration) && draftDuration > 0 ? draftDuration : recordedDurationRef.current;
    if (!total || !Number.isFinite(total)) return;
    const clamped = Math.max(0, Math.min(1, ratio));
    const targetTime = clamped * total;
    setDraftCurrentTime(targetTime);
    if (draftAudioRef.current) {
      draftAudioRef.current.currentTime = targetTime;
    }
  };

  // Secure Unsigned Upload to Cloudinary with resilient fallback for voice notes
  const handleCloudinaryUpload = async (file: File, folderKey: string): Promise<string> => {
    const isImage = (file.type.startsWith("image/") || folderKey === "image") && folderKey !== "video";
    const isVideo = file.type.startsWith("video/") || folderKey === "video";
    const isAudio = file.type.startsWith("audio/") || folderKey === "voice_notes";

    setUploadProgress((prev) => ({ ...prev, [folderKey]: 10 }));

    if (isImage) {
      try {
        const url = await uploadImageToCloudinary(file, {
          type: "chat",
          folder: "swap_skill_chat",
          onProgress: (pct) => {
            setUploadProgress((prev) => ({ ...prev, [folderKey]: pct }));
          },
        });

        setUploadProgress((prev) => ({ ...prev, [folderKey]: 100 }));
        setTimeout(() => {
          setUploadProgress((prev) => {
            const copy = { ...prev };
            delete copy[folderKey];
            return copy;
          });
        }, 1000);

        return url;
      } catch (uploadErr) {
        setUploadProgress((prev) => {
          const copy = { ...prev };
          delete copy[folderKey];
          return copy;
        });
        throw uploadErr;
      }
    }

    // Helper: Resilient Data URL reader
    const readAsDataUrlFallback = (): Promise<string> => {
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onprogress = (e) => {
          if (e.lengthComputable) {
            setUploadProgress((prev) => ({ ...prev, [folderKey]: Math.round((e.loaded / e.total) * 100) }));
          }
        };
        reader.onload = () => {
          setUploadProgress((prev) => ({ ...prev, [folderKey]: 100 }));
          setTimeout(() => {
            setUploadProgress((prev) => {
              const copy = { ...prev };
              delete copy[folderKey];
              return copy;
            });
          }, 1000);
          resolve(reader.result as string);
        };
        reader.onerror = (e) => reject(e);
        reader.readAsDataURL(file);
      });
    };

    // For non-image attachments (videos, voice notes, documents)
    const { cloudName, uploadPreset, isConfigured } = getCloudinaryConfig();

    if (!isConfigured) {
      if (isVideo && file.size > 750 * 1024) {
        setUploadProgress((prev) => {
          const copy = { ...prev };
          delete copy[folderKey];
          return copy;
        });
        throw new Error("Video is too large without Cloudinary configured. Try a shorter clip or configure Cloudinary.");
      }
      return readAsDataUrlFallback();
    }

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("upload_preset", uploadPreset);
      formData.append(
        "folder",
        isAudio ? "swap_skill_audio" : isVideo ? "swap_skill_videos" : "swap_skill_docs"
      );

      // In Cloudinary, audio and video files belong to the /video/upload endpoint
      const resourceType = isAudio || isVideo ? "video" : "auto";
      const uploadUrl = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/upload`;

      const xhr = new XMLHttpRequest();
      xhr.open("POST", uploadUrl, true);

      const uploadPromise = new Promise<string>((resolve, reject) => {
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) {
            const progress = Math.round((e.loaded / e.total) * 100);
            setUploadProgress((prev) => ({ ...prev, [folderKey]: progress }));
          }
        };

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              const data = JSON.parse(xhr.responseText);
              setUploadProgress((prev) => ({ ...prev, [folderKey]: 100 }));
              setTimeout(() => {
                setUploadProgress((prev) => {
                  const copy = { ...prev };
                  delete copy[folderKey];
                  return copy;
                });
              }, 1000);
              const rawUrl = data.secure_url || data.url;
              resolve(isVideo ? applyCloudinaryVideoOptimization(rawUrl) : rawUrl);
            } catch (_) {
              reject(new Error("Invalid response from Cloudinary"));
            }
          } else {
            let errorDetail = `Cloudinary upload failed with status ${xhr.status}`;
            try {
              const parsed = JSON.parse(xhr.responseText);
              if (parsed.error?.message) {
                errorDetail = parsed.error.message;
              }
            } catch (_) {
              // INTENTIONAL: Non-JSON upload error response keeps generic status detail.
            }
            reject(new Error(errorDetail));
          }
        };

        xhr.onerror = () => reject(new Error("Network upload error"));
      });

      xhr.send(formData);
      return await uploadPromise;
    } catch (err: any) {
      // If Cloudinary rejects the upload (e.g. status 400 because upload preset is restricted to image-only),
      // provide a seamless fallback for audio voice notes and lightweight files (< 800 KB) so user messaging never breaks!
      const MAX_FALLBACK_SIZE = 800 * 1024; // 800 KB (well within Firestore 1MB limit)
      if (isAudio || file.size <= MAX_FALLBACK_SIZE) {
        console.warn(
          `[Cloudinary] ${isAudio ? "Voice note" : "File"} upload to Cloudinary failed (${err?.message || "status 400"}). Falling back to resilient audio data storage.`
        );
        return readAsDataUrlFallback();
      }

      setUploadProgress((prev) => {
        const copy = { ...prev };
        delete copy[folderKey];
        return copy;
      });
      throw new Error(`File upload failed: ${err?.message || "Please check your network and try again"}`);
    }
  };

  // Media Attachment trigger
  const triggerMediaUpload = async (e: React.ChangeEvent<HTMLInputElement>, type: "image" | "file") => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (type === "file") {
      const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25MB
      if (file.size > MAX_FILE_SIZE) {
        setToast({ message: "File size exceeds 25MB limit", type: "error" });
        e.target.value = "";
        return;
      }
    }

    try {
      // Images are optimized in a single crisp pass inside uploadImageToCloudinary (avoids double-compression blur)
      const url = await handleCloudinaryUpload(file, type);
      if (type === "image") {
        handleSendMessage({ imageUrl: url });
      } else {
        handleSendMessage({ 
          fileUrl: url, 
          fileName: file.name, 
          fileSize: file.size 
        });
      }
    } catch (e) {
      console.error("Attachment upload error:", e);
      setToast({ message: "Failed to upload file. Please try again.", type: "error" });
    } finally {
      try {
        e.target.value = "";
      } catch (_) {
        // INTENTIONAL: Optional reset of synthetic or unmounted file input value.
      }
    }
  };

  // SEND MESSAGE HANDLER (Atomic writeBatch for parent + deterministic msgId, offline-safe optimistic state)
  const handleSendMessage = async (payload: {
    text?: string;
    imageUrl?: string | null;
    videoUrl?: string | null;
    mediaType?: "image" | "video";
    audioUrl?: string | null;
    fileUrl?: string | null;
    fileName?: string | null;
    fileSize?: number | null;
    isViewOnce?: boolean;
    viewMode?: ViewOnceMode;
    retryTempId?: string;
  }) => {
    if (!activeChat) return;

    // Check Block, Deleted Account, & Declined Request Status: Do not send if restricted
    const otherId = getOtherParticipantId(activeChat, currentUserId) || undefined;
    if (otherId && isDeletedParticipant(activeChat, otherId, rawOtherUserProfile, deletedPartnerMap)) {
      setToast({ message: "This account has been deleted. Messaging is disabled.", type: "info" });
      return;
    }
    if (otherId && (blockedUsers.includes(otherId) || blockedByUsers.includes(otherId))) {
      console.warn("Cannot send message. Messaging is restricted due to block.");
      return;
    }
    if (isDeclinedOrDeletedRequest(activeChat)) {
      setToast({ message: "This message request was declined. Further messaging is disabled.", type: "info" });
      return;
    }

    // Prepare quote metadata if replying to a message BEFORE clearing reply state
    let replySnippet = "";
    let replySender = "";
    let replyMedia: "image" | "video" | "audio" | "file" | undefined = undefined;
    let replyImageUrl: string | undefined = undefined;
    const replySnapshot = payload.retryTempId ? null : replyToMessage;

    if (replySnapshot) {
      replySender = replySnapshot.senderId === currentUserId
        ? "You"
        : (otherUserProfile?.fullName || otherUserProfile?.username || "Contact");
      const replyIsEphemeral = isEphemeralMediaMessage(replySnapshot);
      if (replySnapshot.videoUrl || replySnapshot.mediaType === "video") {
        replySnippet = replyIsEphemeral ? "Disappearing video" : "Video";
        replyMedia = "video";
      } else if (replySnapshot.imageUrl) {
        replySnippet = replyIsEphemeral ? "Disappearing photo" : "Photo";
        replyMedia = "image";
        if (!replyIsEphemeral) {
          replyImageUrl = replySnapshot.imageUrl;
        }
      } else if (replySnapshot.audioUrl) {
        replySnippet = "Voice note";
        replyMedia = "audio";
      } else if (replySnapshot.fileUrl) {
        replySnippet = replySnapshot.fileName || "File";
        replyMedia = "file";
      } else {
        replySnippet = replySnapshot.text || "Message";
      }
    }

    // Clear composer, reply bar, and typing status SYNCHRONOUSLY so offline sends never lock UI
    if (payload.text && !payload.retryTempId) {
      setTypedMessage("");
      setShowMentionSuggestions(false);
      setMentionQuery("");
      setMentionStartIndex(-1);
      if (textareaRef.current) {
        textareaRef.current.style.height = "auto";
      }
    }
    if (replySnapshot) {
      setReplyToMessage(null);
    }
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
    }
    if (isTypingRef.current) {
      isTypingRef.current = false;
      setIsTyping(false);
      updateTypingStatus(false);
    }

    const collectionName = activeChat.sourceCollection || (activeChat.isLegacy ? "chats" : "conversations");
    const targetDb = getFirestoreForChatSource(activeChat.sourceDb);

    // 1. Deterministic clientMsgId reused directly as Firestore document ID (prevents duplicate messages on retry)
    const tempId = payload.retryTempId || ("msg_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7));
    const now = new Date();

    const tempMsg: ExtendedMessage = {
      id: tempId,
      clientMsgId: tempId,
      _optimisticPending: true,
      _hasPendingWrites: true,
      senderId: currentUserId,
      text: payload.text || "",
      createdAt: now,
      timestamp: now,
      clientTimestamp: now.getTime(),
      status: "sent",
      isRead: false,
      deleted: false,
      reactions: {},
      pinned: false,
      deletedFor: [],
      ...(payload.imageUrl ? { imageUrl: payload.imageUrl } : {}),
      ...(payload.videoUrl ? { videoUrl: payload.videoUrl } : {}),
      ...(payload.mediaType ? { mediaType: payload.mediaType } : {}),
      ...(payload.viewMode ? { viewMode: payload.viewMode } : {}),
      ...(payload.isViewOnce ? { isViewOnce: true, viewMode: payload.viewMode || "view_once", openedBy: [], replayCount: {} } : {}),
      ...(payload.audioUrl ? { audioUrl: payload.audioUrl } : {}),
      ...(payload.fileUrl ? {
        fileUrl: payload.fileUrl,
        fileName: payload.fileName || "document",
        fileSize: payload.fileSize || 0,
      } : {}),
      ...(replySnapshot ? {
        replyToId: replySnapshot.id,
        replyToText: replySnippet,
        replyToSenderName: replySender,
        ...(replyMedia ? { replyToMedia: replyMedia } : {}),
        ...(replyImageUrl ? { replyToImageUrl: replyImageUrl } : {}),
      } : {}),
    };

    // Compute readable parent preview text immediately for 0ms inbox ordering
    let lastMsgText = payload.text || "";
    const isVidMsg = Boolean(payload.videoUrl || payload.mediaType === "video");
    if (payload.isViewOnce) {
      if (payload.viewMode === "allow_replay") {
        lastMsgText = isVidMsg ? "Sent a replayable video 🎥" : "Sent a replayable photo 📷";
      } else {
        lastMsgText = isVidMsg ? "Sent a view once video 🎥" : "Sent a view once photo 📷";
      }
    } else if (payload.videoUrl) lastMsgText = "Sent a video 🎥";
    else if (payload.imageUrl) lastMsgText = "Sent a photo 📷";
    else if (payload.audioUrl) lastMsgText = "Sent a voice note 🎙️";
    else if (payload.fileUrl) lastMsgText = `Sent a file 📎: ${payload.fileName}`;

    // 2. Append to bottom of local list optimistically (or reset failed bubble in-place on retry) & promote conversation at 0ms
    setMessages((prev) => {
      const existingIdx = prev.findIndex((m) => m.id === tempId || m.clientMsgId === tempId);
      if (existingIdx !== -1) {
        return prev.map((m, i) =>
          i === existingIdx
            ? { ...m, _optimisticPending: true, _hasPendingWrites: true, sendError: false, status: "sent" }
            : m
        );
      }
      const next = [...prev, tempMsg];
      next.sort(compareMessagesAsc);
      return next;
    });

    const canonicalPairId = otherId ? getCanonicalParticipantKey(currentUserId, otherId) : "";
    const matchedLiveChat =
      activeChat._isUnsavedStub && otherId
        ? (globalChats as ExtendedChat[]).find(
            (c) => !c._isUnsavedStub && getOtherParticipantId(c, currentUserId) === otherId
          )
        : undefined;
    if (matchedLiveChat && isDeclinedOrDeletedRequest(matchedLiveChat)) {
      setMessages((prev) => prev.filter((m) => m.id !== tempId && m.clientMsgId !== tempId));
      setToast({ message: "This message request was declined. Further messaging is disabled.", type: "info" });
      return;
    }
    const isStubChat = Boolean(activeChat._isUnsavedStub && !matchedLiveChat && otherId && canonicalPairId);
    const resolvedChatId = matchedLiveChat ? matchedLiveChat.id : isStubChat ? canonicalPairId : activeChat.id;
    const resolvedCollectionName: "conversations" | "chats" = matchedLiveChat
      ? matchedLiveChat.sourceCollection || (matchedLiveChat.isLegacy ? "chats" : "conversations")
      : isStubChat
      ? "conversations"
      : collectionName;
    const resolvedTargetDb = matchedLiveChat
      ? getFirestoreForChatSource(matchedLiveChat.sourceDb)
      : isStubChat
      ? db
      : targetDb;
    const resolvedSourceDb: ChatDbSource = matchedLiveChat
      ? matchedLiveChat.sourceDb || "primary"
      : isStubChat
      ? "primary"
      : activeChat.sourceDb || "primary";
    const resolvedState: any = matchedLiveChat || activeChat;

    // Pin scroll to bottom immediately upon sending and lock against keyboard resize jumps
    userInteractingRef.current = false;
    isNearBottomRef.current = true;
    chatAnchorLockUntilRef.current = Date.now() + 700;
    viewportTransitionUntilRef.current = Date.now() + 700;
    emojiCursorPosRef.current = 0;
    scrollToBottom("auto");

    try {
      const newMsgObj: any = {
        senderId: currentUserId,
        text: payload.text || "",
        createdAt: serverTimestamp(),
        timestamp: serverTimestamp(),
        clientTimestamp: now.getTime(),
        clientMsgId: tempId,
        status: "sent",
        isRead: false,
        deleted: false,
        reactions: {},
        pinned: false,
        deletedFor: [],
      };

      if (payload.imageUrl) newMsgObj.imageUrl = payload.imageUrl;
      if (payload.videoUrl) newMsgObj.videoUrl = payload.videoUrl;
      if (payload.mediaType) newMsgObj.mediaType = payload.mediaType;
      if (payload.viewMode) newMsgObj.viewMode = payload.viewMode;
      if (payload.isViewOnce) {
        newMsgObj.isViewOnce = true;
        newMsgObj.viewMode = payload.viewMode || "view_once";
        newMsgObj.openedBy = [];
        newMsgObj.replayCount = {};
      }
      if (payload.audioUrl) newMsgObj.audioUrl = payload.audioUrl;
      if (payload.fileUrl) {
        newMsgObj.fileUrl = payload.fileUrl;
        newMsgObj.fileName = payload.fileName || "document";
        newMsgObj.fileSize = payload.fileSize || 0;
      }

      if (replySnapshot) {
        newMsgObj.replyToId = replySnapshot.id;
        newMsgObj.replyToText = replySnippet;
        newMsgObj.replyToSenderName = replySender;
        if (replyMedia) newMsgObj.replyToMedia = replyMedia;
        if (replyImageUrl) newMsgObj.replyToImageUrl = replyImageUrl;
      }

      const messagesRef = collection(resolvedTargetDb, resolvedCollectionName, resolvedChatId, "messages");

      // Detect @mention or direct reply-mention to recipient
      const rawTextLower = (payload.text || "").toLowerCase();
      const otherHandle = (otherUserProfile?.username || otherUserProfile?.fullName?.replace(/\s+/g, "") || "").toLowerCase();
      const otherFirst = (otherUserProfile?.fullName?.split(" ")[0] || "").toLowerCase();
      const isMention = Boolean(
        otherId && (
          (otherHandle && rawTextLower.includes(`@${otherHandle}`)) ||
          (otherFirst && rawTextLower.includes(`@${otherFirst}`)) ||
          (replySnapshot && replySnapshot.senderId === otherId) ||
          /@[a-z0-9._-]{2,}/i.test(payload.text || "")
        )
      );

      // Update unread & mention balances as nested maps (required for setDoc with merge: true)
      const unreadUpdate: Record<string, any> = otherId ? {
        unreadCount: {
          [otherId]: increment(1),
          [currentUserId]: 0,
        },
        unreadMentionCount: {
          [currentUserId]: 0,
          ...(isMention ? { [otherId]: increment(1) } : {}),
        },
        lastMessageHasMention: isMention,
      } : {};

      // Always verify fresh mutual-follow state server-side before deciding Message Request vs Direct DM
      // whenever the chat is not already accepted (prevents stale follow-cache permission errors).
      let requestStatusUpdate: Record<string, any> = {};
      if (otherId && (isStubChat || resolvedState.requestStatus !== "accepted")) {
        const isRecipientReplying = !isStubChat && isPendingMessageRequestForUser(resolvedState, currentUserId);
        const isMutualFollow = isRecipientReplying
          ? true
          : await checkMutualFollowStatus(currentUserId, otherId, { bypassCache: true });
        requestStatusUpdate = resolveMessageRequestTransition(
          isStubChat ? null : resolvedState,
          currentUserId,
          otherId,
          isMutualFollow
        );
      }

      if ((requestStatusUpdate as any)._contactBlockedByDecline) {
        setMessages((prev) => prev.filter((m) => m.id !== tempId && m.clientMsgId !== tempId));
        setToast({ message: "This message request was declined. Further messaging is disabled.", type: "info" });
        return;
      }

      if (isStubChat && otherId && !requestStatusUpdate.requestStatus) {
        const initialReq = buildInitialRequestFields(
          currentUserId,
          otherId,
          resolvedState.requestStatus === "accepted"
        );
        requestStatusUpdate = {
          ...initialReq,
          ...requestStatusUpdate,
        };
      }

      if (isStubChat || matchedLiveChat || Object.keys(requestStatusUpdate).length > 0) {
        setActiveChat((prev) => prev ? ({
          ...prev,
          id: resolvedChatId,
          isLegacy: resolvedCollectionName === "chats",
          sourceDb: resolvedSourceDb,
          sourceCollection: resolvedCollectionName,
          _isUnsavedStub: false,
          ...requestStatusUpdate,
        }) : null);
      }

      const parentRef = doc(resolvedTargetDb, resolvedCollectionName, resolvedChatId);
      const writeNow = new Date();
      const senderDisplayName = currentUserProfile?.fullName || auth.currentUser?.displayName || "Someone";
      const senderAvatar = resolveUserAvatarUrl(currentUserProfile, { fallbackUser: auth.currentUser });

      const nextRequestStatus = requestStatusUpdate.requestStatus ?? resolvedState.requestStatus;
      const isReq = nextRequestStatus === "pending" || (Boolean(resolvedState.isRequest) && nextRequestStatus !== "accepted");

      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("swapskill_patch_chat_local", {
          detail: {
            chatId: resolvedChatId,
            patch: {
              lastMessage: lastMsgText,
              lastMessageSenderId: currentUserId,
              lastMessageStatus: "sent",
              lastMessageTime: now,
              lastMessageAt: now,
              updatedAt: now,
              ...requestStatusUpdate,
            },
          },
        }));
      }

      if (otherId) {
        updateResolvedConversationCache(currentUserId, otherId, {
          chatId: resolvedChatId,
          isLegacy: resolvedCollectionName === "chats",
          sourceDb: resolvedSourceDb,
          requestStatus: nextRequestStatus,
          requestedBy: requestStatusUpdate.requestedBy ?? resolvedState.requestedBy,
          requestedTo: requestStatusUpdate.requestedTo ?? resolvedState.requestedTo,
          isRequest: requestStatusUpdate.isRequest ?? resolvedState.isRequest,
        });
      }

      const parentWritePayload: Record<string, any> = {
        id: resolvedChatId,
        lastMessage: lastMsgText,
        lastMessageSenderId: currentUserId,
        lastMessageStatus: "sent",
        lastMessageTime: writeNow,
        lastMessageAt: writeNow,
        updatedAt: writeNow,
        ...unreadUpdate,
        ...requestStatusUpdate,
      };
      if (isStubChat || !Array.isArray(resolvedState.participantIds) || resolvedState.participantIds.length < 2) {
        parentWritePayload.participantIds = [currentUserId, ...(otherId ? [otherId] : [])].sort();
      }
      if (isStubChat) {
        parentWritePayload.createdAt = writeNow;
      }

      // Single atomic writeBatch for parent chat metadata + deterministic message document
      const batch = writeBatch(resolvedTargetDb);
      batch.set(parentRef, parentWritePayload, { merge: true });
      batch.set(doc(messagesRef, tempId), newMsgObj);

      batch
        .commit()
        .then(() => {
          // Mark tempId confirmed only after server batch ack (offline stays Clock via _hasPendingWrites/_optimisticPending)
          confirmedLocalSentIdsRef.current.add(tempId);
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id === tempId || m.clientMsgId === tempId) {
                return {
                  ...m,
                  status: m.status === "delivered" || m.status === "seen" ? m.status : "sent",
                  _optimisticPending: false,
                  _hasPendingWrites: false,
                  sendError: false,
                };
              }
              return m;
            })
          );

          if (isStubChat && otherId) {
            const pairUids = [currentUserId, otherId].sort();
            pairUids.forEach((pUid) => {
              const memberId = `${resolvedChatId}_${pUid}`;
              setDoc(doc(db, "conversationMembers", memberId), {
                id: memberId,
                conversationId: resolvedChatId,
                userId: pUid,
                joinedAt: writeNow,
              }).catch((err) => {
                logWarn("chat.send.memberWrite", err);
              });
            });
          }

          // Fallback client notification + push strictly AFTER batch commit succeeds (disabled when Cloud Functions active)
          const serverNotifsEnabled =
            (import.meta as any).env?.VITE_USE_SERVER_CHAT_NOTIFICATIONS === "true";
          if (otherId && !serverNotifsEnabled) {
            writeRateLimitedNotification({
              recipientId: otherId,
              notificationId: tempId,
              firestore: db,
              payload: {
                type: isReq ? "message_request" : "chat",
                senderId: currentUserId,
                senderName: senderDisplayName,
                senderPhoto: senderAvatar,
                referenceId: resolvedChatId,
                chatId: resolvedChatId,
                messageId: tempId,
                message: isReq
                  ? `sent you a message request: "${lastMsgText.substring(0, 50)}"`
                  : (lastMsgText || "Sent you a message"),
                read: false,
                createdAt: writeNow,
                createdTimestamp: writeNow.getTime(),
              },
            }).catch((err) => {
              logWarn("chat.send.notifWrite", err);
            });

            dispatchPushNotification({
              recipientUserId: otherId,
              title: currentUserProfile?.fullName || auth.currentUser?.displayName || "New message",
              body: isReq
                ? `sent you a message request: "${lastMsgText.substring(0, 50)}"`
                : lastMsgText.substring(0, 70),
              channelId: "swapskill_messages",
              priority: "high",
              data: {
                type: isReq ? "message_request" : "chat",
                isRequest: isReq ? "true" : "false",
                requestStatus: isReq ? "pending" : "accepted",
                chatId: resolvedChatId,
                messageId: tempId,
                senderId: currentUserId,
                senderName: senderDisplayName,
                senderPhoto: senderAvatar,
                recipientId: otherId,
                createdAtMs: String(writeNow.getTime()),
                hasClientNotif: "true",
                ...(payload.text ? { fullMessage: payload.text.substring(0, 500) } : {}),
              },
            }).catch((err) => {
              logWarn("push.dispatch.chat", err);
            });
          }
        })
        .catch((err: any) => {
          logError("chat.send.batch", err);
          console.error("Error committing atomic message batch:", err);
          if (err?.code === "permission-denied") {
            setToast({ message: "Unable to send message. Messaging may be restricted for this conversation.", type: "error" });
          }
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id === tempId || m.clientMsgId === tempId) {
                return {
                  ...m,
                  _optimisticPending: false,
                  _hasPendingWrites: false,
                  status: "error" as any,
                  sendError: true,
                };
              }
              return m;
            })
          );
        });
    } catch (err: any) {
      console.error("Error preparing message batch:", err);
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id === tempId || m.clientMsgId === tempId) {
            return {
              ...m,
              _optimisticPending: false,
              _hasPendingWrites: false,
              status: "error" as any,
              sendError: true,
            };
          }
          return m;
        })
      );
    }
  };

  // Pin Chat
  const handleTogglePinChat = async () => {
    if (!activeChat) return;
    const collectionName = activeChat.sourceCollection || (activeChat.isLegacy ? "chats" : "conversations");
    const targetDb = getFirestoreForChatSource(activeChat.sourceDb);
    try {
      const chatRef = doc(targetDb, collectionName, activeChat.id);
      const isPinned = activeChat.pinnedUsers?.includes(currentUserId);
      const updatedPinned = isPinned
        ? activeChat.pinnedUsers?.filter((id) => id !== currentUserId) || []
        : [...(activeChat.pinnedUsers || []), currentUserId];

      await updateDoc(chatRef, { pinnedUsers: updatedPinned });
      setActiveChat({ ...activeChat, pinnedUsers: updatedPinned });
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("swapskill_patch_chat_local", {
          detail: { chatId: activeChat.id, patch: { pinnedUsers: updatedPinned } }
        }));
      }
      setShowOptionsDropdown(false);
    } catch (err) {
      console.error("Error pinning chat:", err);
    }
  };

  // Archive Chat
  const handleToggleArchiveChat = async () => {
    if (!activeChat) return;
    const collectionName = activeChat.sourceCollection || (activeChat.isLegacy ? "chats" : "conversations");
    const targetDb = getFirestoreForChatSource(activeChat.sourceDb);
    try {
      const chatRef = doc(targetDb, collectionName, activeChat.id);
      const isArchived = activeChat.archivedUsers?.includes(currentUserId);
      const updatedArchived = isArchived
        ? activeChat.archivedUsers?.filter((id) => id !== currentUserId) || []
        : [...(activeChat.archivedUsers || []), currentUserId];

      await updateDoc(chatRef, { archivedUsers: updatedArchived });
      setActiveChat({ ...activeChat, archivedUsers: updatedArchived });
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("swapskill_patch_chat_local", {
          detail: { chatId: activeChat.id, patch: { archivedUsers: updatedArchived } }
        }));
      }
      setShowOptionsDropdown(false);
    } catch (err) {
      console.error("Error archiving chat:", err);
    }
  };

  // Mute Chat
  const handleToggleMuteChat = async () => {
    if (!activeChat) return;
    const collectionName = activeChat.sourceCollection || (activeChat.isLegacy ? "chats" : "conversations");
    const targetDb = getFirestoreForChatSource(activeChat.sourceDb);
    try {
      const chatRef = doc(targetDb, collectionName, activeChat.id);
      const isMuted = activeChat.mutedUsers?.includes(currentUserId);
      const updatedMuted = isMuted
        ? activeChat.mutedUsers?.filter((id) => id !== currentUserId) || []
        : [...(activeChat.mutedUsers || []), currentUserId];

      await updateDoc(chatRef, { mutedUsers: updatedMuted });
      setActiveChat({ ...activeChat, mutedUsers: updatedMuted });
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("swapskill_patch_chat_local", {
          detail: { chatId: activeChat.id, patch: { mutedUsers: updatedMuted } }
        }));
      }
      setShowOptionsDropdown(false);
    } catch (err) {
      console.error("Error muting chat:", err);
    }
  };

  // Open Block/Unblock Confirmation Modal
  const handleOpenBlockModal = (overrideMode?: "block" | "unblock", overrideTarget?: UserProfile | null) => {
    const target = overrideTarget || otherUserProfile || (otherUserId ? { uid: otherUserId, fullName: "Member", username: "user" } as UserProfile : null);
    if (!target) return;
    const isCurrentlyBlocked = target.uid ? blockedUsers.includes(target.uid) : false;
    const mode = overrideMode || (isCurrentlyBlocked ? "unblock" : "block");
    setBlockModalTarget(target);
    setBlockModalMode(mode);
    setShowBlockModal(true);
    setShowOptionsDropdown(false);
  };

  const handleConfirmBlockAction = async () => {
    if (!blockModalTarget?.uid) return;
    const targetId = blockModalTarget.uid;
    try {
      const isCurrentlyBlocked = blockedUsers.includes(targetId);
      const blockDocRef = doc(db, "users", currentUserId, "blockedUsers", targetId);
      if (blockModalMode === "unblock") {
        await deleteDoc(blockDocRef);
        setBlockedUsers(prev => prev.filter(id => id !== targetId));
        setShowBlockModal(false);
        setToast({ message: "User unblocked", type: "success" });
      } else {
        await setDoc(blockDocRef, {
          id: targetId,
          blockedAt: new Date()
        });
        setBlockedUsers(prev => [...prev.filter(id => id !== targetId), targetId]);
        if (activeChat && (activeChat.isRequest || activeChat.requestStatus === "pending")) {
          await handleDeleteRequest(activeChat.id);
        }
        setShowBlockModal(false);
        setToast({ message: "User blocked", type: "success" });
      }
    } catch (err) {
      console.error("Error toggling block:", err);
      setToast({ message: "Action failed. Please try again.", type: "error" });
    }
  };

  // Block / Unblock User
  const handleToggleBlockUser = async () => {
    handleOpenBlockModal();
  };

  // Submit User Misconduct Report (deterministic ID + atomic server-clock cooldown)
  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChat || !currentUserId) return;
    const otherId = Array.isArray(activeChat.participantIds) ? activeChat.participantIds.find((id) => id !== currentUserId) : undefined;
    if (!otherId) return;

    setSubmittingReport(true);
    setReportError("");
    try {
      const reportDocId = `report_${currentUserId}_${otherId}`;
      const reportRef = doc(db, "reports", reportDocId);
      const cooldownRef = doc(db, "users", currentUserId, "security", "reportCooldown");
      const batch = writeBatch(db);
      batch.set(reportRef, {
        reporterId: currentUserId,
        reportedUserId: otherId,
        category: reportCategory,
        comments: reportComments.slice(0, 800),
        reason: `${reportCategory}: ${reportComments}`.trim().slice(0, 1000),
        status: "open",
        createdAt: serverTimestamp(),
      });
      batch.set(cooldownRef, {
        lastReportAt: serverTimestamp(),
      });
      await batch.commit();
      setReportSuccess(true);
      setTimeout(() => {
        setShowReportModal(false);
        setReportSuccess(false);
        setReportComments("");
        setReportError("");
        setShowOptionsDropdown(false);
      }, 1500);
    } catch (err: any) {
      console.error("Error submitting report:", err);
      setReportError(
        err?.code === "permission-denied" || err?.code === "already-exists"
          ? "You have already reported this user or must wait 60 seconds before reporting again."
          : "Could not submit report. Please try again."
      );
    } finally {
      setSubmittingReport(false);
    }
  };

  // Message Edits Submit
  const handleEditMessageSubmit = async () => {
    if (!activeChat || !editingMessage) return;
    const collectionName = editingMessage.sourceCollection || (activeChat.isLegacy ? "chats" : "conversations");
    const chatId = editingMessage.sourceChatId || activeChat.id;
    const targetDb = getFirestoreForChatSource(editingMessage.sourceDb || activeChat.sourceDb);
    try {
      const msgRef = doc(targetDb, collectionName, chatId, "messages", editingMessage.id);
      await updateDoc(msgRef, {
        text: typedMessage.trim(),
        isEdited: true
      });
      setEditingMessage(null);
      setTypedMessage("");
      setShowMentionSuggestions(false);
      setMentionQuery("");
      setMentionStartIndex(-1);
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }
      if (isTypingRef.current) {
        isTypingRef.current = false;
        setIsTyping(false);
        updateTypingStatus(false);
      }
      if (textareaRef.current) {
        textareaRef.current.style.height = "auto";
      }
    } catch (err) {
      console.error("Error editing message:", err);
    }
  };

  const triggerBurst = (
    emoji: string, 
    coordsOrEvent?: React.MouseEvent | { x: number; y: number }, 
    msgId?: string
  ) => {
    let x = typeof window !== "undefined" ? window.innerWidth / 2 : 200;
    let y = typeof window !== "undefined" ? window.innerHeight / 2 : 300;

    if (coordsOrEvent) {
      if ("clientX" in coordsOrEvent && typeof coordsOrEvent.clientX === "number") {
        x = coordsOrEvent.clientX;
        y = coordsOrEvent.clientY;
      } else if ("x" in coordsOrEvent && "y" in coordsOrEvent) {
        x = coordsOrEvent.x;
        y = coordsOrEvent.y;
      }
    } else if (msgId) {
      const el = document.getElementById(`msg-bubble-${msgId}`);
      if (el) {
        const rect = el.getBoundingClientRect();
        x = rect.left + rect.width / 2;
        y = rect.top + rect.height / 2;
      }
    } else if (selectedMsgCoords) {
      x = selectedMsgCoords.left + selectedMsgCoords.width / 2;
      y = selectedMsgCoords.top + selectedMsgCoords.height / 2;
    }

    emitReactionBurst(emoji, x, y);
  };

  // Scroll smoothly to original replied message with gold pulse highlight
  const handleScrollToMessage = (replyToId: string) => {
    const el = document.getElementById(`msg-bubble-${replyToId}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      setHighlightedMsgId(replyToId);
      setTimeout(() => {
        setHighlightedMsgId((curr) => (curr === replyToId ? null : curr));
      }, 1800);
    } else {
      setToast({ message: "Original message is not loaded", type: "info" });
    }
  };

  // Start reply with auto-focus
  const handleStartReply = (msg: ExtendedMessage) => {
    if (isMessageDeleted(msg)) return;
    setReplyToMessage(msg);
    setTimeout(() => {
      textareaRef.current?.focus();
    }, 50);
  };

  // Mobile 1:1 Left-Edge Swipe-Back Gesture (WhatsApp-style interactive pop transition)
  const handleChatEdgeTouchStartCapture = (e: React.TouchEvent) => {
    if (!isMobileViewport || !activeChat) return;
    if (
      showChatInfoModal ||
      fullscreenImage ||
      fullscreenVideo ||
      showInstagramCamera ||
      viewingViewOnceMessage ||
      showDeleteModal ||
      showForwardModal ||
      selectedMsgIds.size > 0
    ) {
      return;
    }
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    if (t.clientX > 28) return;

    edgeSwipeRef.current = {
      tracking: true,
      active: false,
      startX: t.clientX,
      startY: t.clientY,
      currentX: 0,
      startTime: performance.now(),
    };
  };

  const handleChatEdgeTouchMove = (e: React.TouchEvent) => {
    const st = edgeSwipeRef.current;
    if (!st.tracking || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - st.startX;
    const dy = t.clientY - st.startY;

    if (!st.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
        st.tracking = false;
        return;
      }
      if (dx > 8 && dx > Math.abs(dy) * 1.15) {
        st.active = true;
        if (longPressTimeoutRef.current) {
          clearTimeout(longPressTimeoutRef.current);
          longPressTimeoutRef.current = null;
        }
        if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      }
    }

    if (st.active) {
      e.stopPropagation();
      const clampedX = Math.max(0, Math.min(dx, getMobileWidth()));
      st.currentX = clampedX;
      chatX.set(clampedX);
    }
  };

  const handleChatEdgeTouchEnd = () => {
    const st = edgeSwipeRef.current;
    if (!st.tracking) return;
    const wasActive = st.active;
    const finalX = st.currentX;
    const elapsedMs = Math.max(16, performance.now() - st.startTime);
    edgeSwipeRef.current = {
      tracking: false,
      active: false,
      startX: 0,
      startY: 0,
      currentX: 0,
      startTime: 0,
    };

    if (!wasActive) return;

    const w = getMobileWidth();
    const velocityPxPerMs = finalX / elapsedMs;
    if (finalX > w * 0.32 || velocityPxPerMs > 0.45) {
      animate(chatX, w, { duration: 0.16, ease: [0.22, 1, 0.36, 1] });
      setActiveChat(null);
      if (onChatSelect) onChatSelect(null);
      if (onCloseChat) onCloseChat();
    } else {
      animate(chatX, 0, { duration: 0.18, ease: [0.22, 1, 0.36, 1] });
    }
  };

  // Mobile Touch handlers: Swipe-to-reply & Long-press Context Menu
  const handleBubbleTouchStart = (e: React.TouchEvent, msg: ExtendedMessage) => {
    if (selectedMsgIds.size > 0) return; // In selection mode, taps toggle selection
    const touch = e.touches[0];
    if (touch.clientX <= 28) return; // Reserve left screen edge strictly for chat swipe-back
    touchCoordRef.current = { x: touch.clientX, y: touch.clientY, time: Date.now() };
    isHorizontalSwipeRef.current = null;
    swipeThresholdCrossedRef.current = false;

    if (longPressTimeoutRef.current) clearTimeout(longPressTimeoutRef.current);
    if (typeof window !== "undefined" && window.getSelection) {
      window.getSelection()?.removeAllRanges();
    }
    longPressTimeoutRef.current = setTimeout(() => {
      if (!isHorizontalSwipeRef.current) {
        if (typeof window !== "undefined" && window.getSelection) {
          window.getSelection()?.removeAllRanges();
        }
        if (typeof navigator !== "undefined" && navigator.vibrate) {
          navigator.vibrate(35);
        }
        setSelectedMsgId(msg.id);
      }
    }, 420);
  };

  const handleBubbleTouchMove = (e: React.TouchEvent, msg: ExtendedMessage) => {
    if (!touchCoordRef.current || selectedMsgIds.size > 0) return;
    const touch = e.touches[0];
    const dx = touch.clientX - touchCoordRef.current.x;
    const dy = touch.clientY - touchCoordRef.current.y;

    if (isHorizontalSwipeRef.current === null) {
      // Check gesture direction
      if (Math.abs(dy) > 7 && Math.abs(dy) >= Math.abs(dx)) {
        // Vertical scroll initiated: cancel swipe & long press
        isHorizontalSwipeRef.current = false;
        if (longPressTimeoutRef.current) {
          clearTimeout(longPressTimeoutRef.current);
          longPressTimeoutRef.current = null;
        }
        return;
      }
      if (dx > 10 && Math.abs(dx) > Math.abs(dy) * 1.2 && !isMessageDeleted(msg)) {
        // Horizontal swipe-to-reply initiated
        isHorizontalSwipeRef.current = true;
        if (longPressTimeoutRef.current) {
          clearTimeout(longPressTimeoutRef.current);
          longPressTimeoutRef.current = null;
        }
      }
    }

    if (isHorizontalSwipeRef.current === true) {
      const offset = Math.max(0, Math.min(dx * 0.42, 54));
      setSwipingMsgId(msg.id);
      setSwipeOffset(offset);

      if (offset >= 36 && !swipeThresholdCrossedRef.current) {
        swipeThresholdCrossedRef.current = true;
        if (typeof navigator !== "undefined" && navigator.vibrate) {
          navigator.vibrate(20);
        }
      } else if (offset < 36 && swipeThresholdCrossedRef.current) {
        swipeThresholdCrossedRef.current = false;
      }
    }
  };

  const handleBubbleTouchEnd = (msg: ExtendedMessage) => {
    if (longPressTimeoutRef.current) {
      clearTimeout(longPressTimeoutRef.current);
      longPressTimeoutRef.current = null;
    }

    if (isHorizontalSwipeRef.current === true && swipingMsgId === msg.id) {
      if (swipeThresholdCrossedRef.current || swipeOffset >= 36) {
        handleStartReply(msg);
      }
      setSwipeOffset(0);
      setTimeout(() => {
        setSwipingMsgId(null);
      }, 200);
    }

    touchCoordRef.current = null;
    isHorizontalSwipeRef.current = null;
    swipeThresholdCrossedRef.current = false;
  };

  // Desktop right-click context menu
  const handleBubbleContextMenu = (e: React.MouseEvent, msg: ExtendedMessage) => {
    e.preventDefault();
    e.stopPropagation();
    if (typeof window !== "undefined" && window.getSelection) {
      window.getSelection()?.removeAllRanges();
    }
    if (selectedMsgIds.size > 0) {
      handleToggleSelect(msg.id);
      return;
    }
    setSelectedMsgId(msg.id);
  };

  // Selection mode toggles
  const handleToggleSelect = (msgId: string) => {
    setSelectedMsgIds(prev => {
      const next = new Set(prev);
      if (next.has(msgId)) {
        next.delete(msgId);
      } else {
        next.add(msgId);
      }
      return next;
    });
  };

  const handleSelectMessageFromMenu = (msg: ExtendedMessage) => {
    setSelectedMsgIds(new Set([msg.id]));
    setSelectedMsgId(null);
  };

  const handleCopyMessage = (msg: ExtendedMessage) => {
    if (msg.text) {
      navigator.clipboard.writeText(msg.text);
      setToast({ message: "Message copied", type: "success" });
    }
  };

  const handleCopySelected = () => {
    const selectedMsgs = messages.filter(m => selectedMsgIds.has(m.id) && !isMessageDeleted(m));
    const text = selectedMsgs.map(m => m.text).filter(Boolean).join("\n\n");
    if (text) {
      navigator.clipboard.writeText(text);
      setToast({ message: `Copied ${selectedMsgs.length} message${selectedMsgs.length > 1 ? "s" : ""}`, type: "success" });
    }
    setSelectedMsgIds(new Set());
  };

  const handleOpenForwardForSingle = (msg: ExtendedMessage) => {
    setForwardTargetMessages([msg]);
    setShowForwardModal(true);
    setSelectedMsgId(null);
  };

  const handleOpenForwardForSelected = () => {
    const selectedMsgs = messages.filter(m => selectedMsgIds.has(m.id) && !isMessageDeleted(m));
    if (selectedMsgs.length > 0) {
      setForwardTargetMessages(selectedMsgs);
      setShowForwardModal(true);
    }
  };

  const handleForwardToChat = async (targetChat: ForwardTargetChat) => {
    if (!forwardTargetMessages || forwardTargetMessages.length === 0) return;
    const collectionName = targetChat.sourceCollection || (targetChat.isLegacy ? "chats" : "conversations");
    const targetDb = getFirestoreForChatSource(targetChat.sourceDb);
    const messagesRef = collection(targetDb, collectionName, targetChat.id, "messages");

    const forwardable = forwardTargetMessages.filter(
      (msg) => !isMessageDeleted(msg) && !isEphemeralMediaMessage(msg)
    );
    if (forwardable.length === 0) {
      setToast({ message: "View once & replay media cannot be forwarded.", type: "info" });
      return;
    }

    for (const msg of forwardable) {
      const now = new Date();
      const tempId = "fwd_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7);
      const newMsgObj: any = {
        senderId: currentUserId,
        text: msg.text || "",
        createdAt: now,
        timestamp: now,
        clientMsgId: tempId,
        status: "sent",
        deleted: false,
        reactions: {},
        pinned: false,
        deletedFor: [],
        isForwarded: true
      };
      if (msg.imageUrl) newMsgObj.imageUrl = msg.imageUrl;
      if (msg.videoUrl) newMsgObj.videoUrl = msg.videoUrl;
      if (msg.mediaType) newMsgObj.mediaType = msg.mediaType;
      if (msg.audioUrl) newMsgObj.audioUrl = msg.audioUrl;
      if (msg.fileUrl) {
        newMsgObj.fileUrl = msg.fileUrl;
        newMsgObj.fileName = msg.fileName || "document";
        newMsgObj.fileSize = msg.fileSize || 0;
      }
      if (msg.faceOffShare) newMsgObj.faceOffShare = msg.faceOffShare;
      await addDoc(messagesRef, newMsgObj);
    }

    const last = forwardable[forwardable.length - 1];
    let lastText = last.text || "Forwarded message";
    if (last.videoUrl) lastText = "Sent a video 🎥";
    else if (last.imageUrl) lastText = "Sent an image 📷";
    else if (last.audioUrl) lastText = "Sent a voice note 🎙️";
    else if (last.fileUrl) lastText = `Sent a file 📎: ${last.fileName || "document"}`;

    const fwdTime = new Date();
    const chatDocRef = doc(targetDb, collectionName, targetChat.id);
    await updateDoc(chatDocRef, {
      lastMessage: lastText,
      lastMessageSenderId: currentUserId,
      lastMessageTime: fwdTime,
      updatedAt: fwdTime
    }).catch((err) => {
      logWarn("chat.edit.parentUpdate", err);
    });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("swapskill_patch_chat_local", {
        detail: {
          chatId: targetChat.id,
          patch: { lastMessage: lastText, lastMessageSenderId: currentUserId, lastMessageTime: fwdTime, updatedAt: fwdTime }
        }
      }));
    }

    setToast({ message: "Message forwarded", type: "success" });
    setShowForwardModal(false);
    setForwardTargetMessages([]);
    setSelectedMsgIds(new Set());
  };

  // Open Delete Confirmation modal for single message
  const handleOpenDeleteForSingle = (msg: ExtendedMessage) => {
    if (msg.deletedFor?.includes(currentUserId) || deletedForMeSetRef.current.has(msg.id)) {
      setSelectedMsgId(null);
      return;
    }
    setDeleteTargetMessages([msg]);
    setShowDeleteModal(true);
    setSelectedMsgId(null);
  };

  // Open Delete Confirmation modal for selected messages
  const handleOpenDeleteForSelected = () => {
    const selectedMsgs = messages.filter(
      m => selectedMsgIds.has(m.id) && !m.deletedFor?.includes(currentUserId) && !deletedForMeSetRef.current.has(m.id)
    );
    if (selectedMsgs.length > 0) {
      setDeleteTargetMessages(selectedMsgs);
      setShowDeleteModal(true);
    } else {
      setSelectedMsgIds(new Set());
    }
  };

  // Message reaction toggle with celebratory animation burst & optimistic UI
  const handleReactToMessage = (msgId: string, emoji: string, clickCoords?: { x: number; y: number }) => {
    if (!activeChat || !msgId || !emoji) return;
    const cleanEmoji = emoji.trim();
    if (/^[a-zA-Z0-9_\s]+$/.test(cleanEmoji)) return; // Strictly ignore text or initials

    // Instant tactile feedback and close menu immediately
    if (typeof navigator !== "undefined" && navigator.vibrate) {
      navigator.vibrate(15);
    }
    setSelectedMsgId(null);

    // Trigger lightweight reaction burst
    triggerBurst(cleanEmoji, clickCoords, msgId);

    // Optimistically update message reaction in local state for instantaneous UI feedback
    setMessages(prev => prev.map(m => {
      if (m.id !== msgId) return m;
      const currentReactions = { ...(m.reactions || {}) };
      if (currentReactions[currentUserId] === cleanEmoji) {
        delete currentReactions[currentUserId];
      } else {
        currentReactions[currentUserId] = cleanEmoji;
      }
      return { ...m, reactions: currentReactions };
    }));

    const targetMsg = messages.find(m => m.id === msgId);
    const collectionName = targetMsg?.sourceCollection || (activeChat.isLegacy ? "chats" : "conversations");
    const chatId = targetMsg?.sourceChatId || activeChat.id;
    const targetDb = getFirestoreForChatSource(targetMsg?.sourceDb || activeChat.sourceDb);

    // Fast background update without blocking read or UI thread
    const currentReactions = { ...(targetMsg?.reactions || {}) };
    let updatedReactions = { ...currentReactions };
    if (updatedReactions[currentUserId] === cleanEmoji) {
      delete updatedReactions[currentUserId];
    } else {
      updatedReactions[currentUserId] = cleanEmoji;
    }

    try {
      const msgRef = doc(targetDb, collectionName, chatId, "messages", msgId);
      updateDoc(msgRef, { reactions: updatedReactions }).catch(err => {
        console.warn("Non-fatal background reaction sync error:", err);
      });
    } catch (err) {
      console.warn("Reaction setup error:", err);
    }
  };

  // Idempotent, robust message deletions
  const handleDeleteForEveryone = async (msgId: string) => {
    if (!activeChat || !msgId) return;
    if (isDeletingMsgRef.current.has(msgId)) return;

    const targetMsg = messages.find(m => m.id === msgId);
    if (!targetMsg || isMessageDeleted(targetMsg)) {
      setSelectedMsgId(null);
      return;
    }
    if (targetMsg.senderId !== currentUserId) {
      setSelectedMsgId(null);
      return;
    }

    isDeletingMsgRef.current.add(msgId);
    deletedForEveryoneSetRef.current.add(msgId);
    setSelectedMsgId(null);

    // 1. Optimistic UI update: instantly render deleted tombstone
    setMessages(prev => prev.map(m => {
      if (m.id === msgId) {
        return {
          ...m,
          text: "This message was deleted",
          deleted: true,
          isDeleted: true,
          imageUrl: undefined,
          audioUrl: undefined,
          fileUrl: undefined,
          fileName: undefined,
          fileSize: undefined,
          reactions: {},
          pinned: false,
          isEdited: false
        };
      }
      return m;
    }));

    // 2. Database update
    const collectionName = targetMsg?.sourceCollection || (activeChat.isLegacy ? "chats" : "conversations");
    const chatId = targetMsg?.sourceChatId || activeChat.id;
    const targetDb = getFirestoreForChatSource(targetMsg?.sourceDb || activeChat.sourceDb);
    try {
      const msgRef = doc(targetDb, collectionName, chatId, "messages", msgId);
      await updateDoc(msgRef, {
        text: "This message was deleted",
        deleted: true,
        isDeleted: true,
        imageUrl: null,
        audioUrl: null,
        fileUrl: null,
        fileName: null,
        fileSize: null,
        reactions: {},
        pinned: false
      });

      if (activeChat.lastMessageSenderId === currentUserId) {
        const chatRef = doc(targetDb, collectionName, chatId);
        await updateDoc(chatRef, {
          lastMessage: "This message was deleted"
        }).catch((err) => {
          logWarn("chat.delete.parentUpdate", err);
        });
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("swapskill_patch_chat_local", {
            detail: { chatId, patch: { lastMessage: "This message was deleted" } }
          }));
        }
      }
    } catch (err) {
      console.error("Delete failed:", err);
      setToast({ message: "Failed to delete message", type: "error" });
    } finally {
      isDeletingMsgRef.current.delete(msgId);
    }
  };

  const handleDeleteForMe = async (msgId: string) => {
    if (!activeChat || !msgId) return;
    if (isDeletingMsgRef.current.has(msgId)) return;

    const targetMsg = messages.find(m => m.id === msgId);
    if (!targetMsg || targetMsg.deletedFor?.includes(currentUserId)) {
      setSelectedMsgId(null);
      return;
    }

    isDeletingMsgRef.current.add(msgId);
    deletedForMeSetRef.current.add(msgId);
    setSelectedMsgId(null);

    // 1. Optimistic UI update: remove from local messages state
    setMessages(prev => prev.filter(m => m.id !== msgId));

    // 2. Database update: Atomic arrayUnion
    const collectionName = targetMsg?.sourceCollection || (activeChat.isLegacy ? "chats" : "conversations");
    const chatId = targetMsg?.sourceChatId || activeChat.id;
    const targetDb = getFirestoreForChatSource(targetMsg?.sourceDb || activeChat.sourceDb);
    try {
      const msgRef = doc(targetDb, collectionName, chatId, "messages", msgId);
      await updateDoc(msgRef, {
        deletedFor: arrayUnion(currentUserId)
      });
    } catch (err) {
      console.error("Delete for me failed:", err);
      setToast({ message: "Failed to delete message", type: "error" });
    } finally {
      isDeletingMsgRef.current.delete(msgId);
    }
  };

  const handleConfirmBatchDeleteForEveryone = async () => {
    const targets = [...deleteTargetMessages];
    setShowDeleteModal(false);
    setDeleteTargetMessages([]);
    setSelectedMsgIds(new Set());
    setSelectedMsgId(null);

    for (const msg of targets) {
      if (msg.senderId === currentUserId && !isMessageDeleted(msg)) {
        await handleDeleteForEveryone(msg.id);
      }
    }
  };

  const handleConfirmBatchDeleteForMe = async () => {
    const targets = [...deleteTargetMessages];
    setShowDeleteModal(false);
    setDeleteTargetMessages([]);
    setSelectedMsgIds(new Set());
    setSelectedMsgId(null);

    for (const msg of targets) {
      await handleDeleteForMe(msg.id);
    }
  };

  const handleExecuteForward = async (targetChatIds: string[]) => {
    if (targetChatIds.length === 0 || forwardTargetMessages.length === 0) return;
    const forwardable = forwardTargetMessages.filter(
      (msg) => !isMessageDeleted(msg) && !isEphemeralMediaMessage(msg)
    );
    if (forwardable.length === 0) {
      setToast({ message: "View once & replay media cannot be forwarded.", type: "info" });
      setShowForwardModal(false);
      return;
    }
    setShowForwardModal(false);
    try {
      for (const targetChatId of targetChatIds) {
        const targetChat = globalChats.find(c => c.id === targetChatId);
        const isLegacy = targetChat?.isLegacy ?? false;
        const collectionName = targetChat?.sourceCollection || (isLegacy ? "chats" : "conversations");
        const targetDb = getFirestoreForChatSource(targetChat?.sourceDb);
        
        for (const msg of forwardable) {
          const newMsgData: any = {
            senderId: currentUserId,
            timestamp: serverTimestamp(),
            createdAt: serverTimestamp(),
            status: "sent",
            isForwarded: true,
          };
          if (msg.text) newMsgData.text = msg.text;
          if (msg.imageUrl) newMsgData.imageUrl = msg.imageUrl;
          if (msg.videoUrl) newMsgData.videoUrl = msg.videoUrl;
          if (msg.mediaType) newMsgData.mediaType = msg.mediaType;
          if (msg.audioUrl) newMsgData.audioUrl = msg.audioUrl;
          if (msg.fileUrl) {
            newMsgData.fileUrl = msg.fileUrl;
            newMsgData.fileName = msg.fileName;
            newMsgData.fileSize = msg.fileSize;
          }
          if (msg.faceOffShare) newMsgData.faceOffShare = msg.faceOffShare;

          await addDoc(collection(targetDb, collectionName, targetChatId, "messages"), newMsgData);
          
          const lastMsgPreview = msg.text 
            ? `Forwarded: ${msg.text}` 
            : msg.videoUrl
              ? "Forwarded video"
              : msg.imageUrl 
                ? "Forwarded photo" 
                : msg.audioUrl 
                  ? "Forwarded voice message" 
                  : "Forwarded file";
          
          await updateDoc(doc(targetDb, collectionName, targetChatId), {
            lastMessage: lastMsgPreview,
            lastMessageTime: serverTimestamp(),
            lastMessageAt: serverTimestamp(),
            lastMessageSenderId: currentUserId,
          }).catch((err) => {
            logWarn("chat.forward.parentUpdate", err);
          });

          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("swapskill_patch_chat_local", {
              detail: {
                chatId: targetChatId,
                patch: { lastMessage: lastMsgPreview, lastMessageTime: Date.now(), lastMessageAt: Date.now(), lastMessageSenderId: currentUserId }
              }
            }));
          }
        }
      }
      setToast({ message: `Message${forwardable.length > 1 ? "s" : ""} forwarded`, type: "info" });
    } catch (err) {
      console.error("Forwarding failed:", err);
      setToast({ message: "Failed to forward message", type: "error" });
    } finally {
      setSelectedMsgIds(new Set());
      setForwardTargetMessages([]);
    }
  };

  // Pin single message inside chat window
  const handleTogglePinMessage = async (msgId: string, currentlyPinned?: boolean) => {
    if (!activeChat) return;
    const targetMsg = messages.find(m => m.id === msgId);
    const collectionName = targetMsg?.sourceCollection || (activeChat.isLegacy ? "chats" : "conversations");
    const chatId = targetMsg?.sourceChatId || activeChat.id;
    const targetDb = getFirestoreForChatSource(targetMsg?.sourceDb || activeChat.sourceDb);
    try {
      const msgRef = doc(targetDb, collectionName, chatId, "messages", msgId);
      await updateDoc(msgRef, {
        pinned: !currentlyPinned
      });
      setSelectedMsgId(null);
    } catch (e) {
      console.error("Message pinning toggle failed:", e);
    }
  };

  // Opening conversations from Instant Search (read-only until first message is sent)
  const handleCreateNewConversation = async (targetUser: UserProfile) => {
    if (!targetUser?.uid || !currentUserId || targetUser.uid === currentUserId) return;

    // 1. First check if a conversation with targetUser already exists in globalChats
    const existing = globalChats.find((c) => {
      const otherId = getOtherParticipantId(c, currentUserId);
      return otherId === targetUser.uid;
    });
    if (existing) {
      setActiveChat({ ...existing, otherUser: targetUser } as ExtendedChat);
      if (onChatSelect) onChatSelect(existing.id);
      setSearchQuery("");
      setIsSearchOpen(false);
      return;
    }

    try {
      const res = await resolveConversationPreview(currentUserId, targetUser.uid, { bypassFollowCache: true });
      const { chatId, isLegacy, sourceDb, isNew } = res;

      const targetDb = getFirestoreForChatSource(sourceDb);
      const sourceCollection: "conversations" | "chats" = isLegacy ? "chats" : "conversations";
      const convDoc = !isNew
        ? await getDoc(doc(targetDb, sourceCollection, chatId)).catch((err) => {
            logWarn("chat.open.docRead", err, { collection: sourceCollection });
            return null;
          })
        : null;

      const now = new Date();
      const convData = convDoc?.exists() ? (convDoc.data() as Chat) : ({
        id: chatId,
        participantIds: [currentUserId, targetUser.uid].sort(),
        lastMessage: "",
        lastMessageSenderId: "",
        lastMessageTime: now,
        lastMessageAt: now,
        updatedAt: now,
        createdAt: now,
        unreadCount: { [currentUserId]: 0, [targetUser.uid]: 0 },
        requestStatus: res.requestStatus,
        requestedBy: res.requestedBy,
        requestedTo: res.requestedTo,
        isRequest: res.isRequest,
      } as Chat);

      setActiveChat({
        ...convData,
        id: chatId,
        otherUser: targetUser,
        isLegacy,
        sourceDb,
        sourceCollection,
        _isUnsavedStub: !convDoc?.exists(),
        mergedChatIds: [chatId],
        mergedSources: [{ id: chatId, collection: sourceCollection, dbSource: sourceDb }],
      });
      if (onChatSelect) onChatSelect(chatId);
      setSearchQuery("");
      setIsSearchOpen(false);
    } catch (e) {
      console.error("Failed to open conversation:", e);
    }
  };

  // Matched platform users who don't already have an active conversation
  const nonChatSearchResults = useMemo(() => {
    if (!searchQuery.trim() || searchResults.length === 0) return [];
    const existingOtherUserIds = new Set(
      (globalChats as ExtendedChat[]).map(c => c?.otherUserId || getOtherParticipantId(c, currentUserId))
    );
    return searchResults.filter(u => !existingOtherUserIds.has(u.uid) && u.uid !== currentUserId);
  }, [searchQuery, searchResults, globalChats, currentUserId]);

  // Search inside chat filtering
  const chatMessagesFiltered = useMemo(() => {
    if (!searchInChatText.trim()) return messages;
    const qLower = searchInChatText.toLowerCase();
    return messages.filter(m => m.text?.toLowerCase().includes(qLower));
  }, [messages, searchInChatText]);

  const pinnedMessagesInChat = useMemo(() => {
    return messages.filter(m => m.pinned && !m.deleted);
  }, [messages]);

  // Helper date formatting
  const formatMsgTime = (val: any) => {
    if (!val) return "";
    let date: Date | null = null;
    if (typeof val === "number") {
      date = new Date(val < 1e11 ? val * 1000 : val);
    } else if (val && typeof val.toMillis === "function") {
      date = new Date(val.toMillis());
    } else if (val && val.seconds !== undefined) {
      date = new Date(val.seconds * 1000 + (val.nanoseconds || 0) / 1e6);
    } else if (val instanceof Date) {
      date = val;
    } else if (typeof val === "string") {
      const parsed = Date.parse(val);
      if (!isNaN(parsed)) date = new Date(parsed);
    }
    if (!date || isNaN(date.getTime())) return "";
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  const formatLastSeen = (timestamp: any) => {
    if (!timestamp) return "Offline";
    const seconds = timestamp?.seconds || (typeof timestamp === "string" ? Date.parse(timestamp) / 1000 : null);
    if (!seconds) return "Offline";
    const d = new Date(seconds * 1000);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    const diffMins = Math.floor(diffMs / 60000);

    if (diffMins < 1) return "Active just now";
    if (diffMins < 60) return `Active ${diffMins}m ago`;
    
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `Active ${diffHours}h ago`;

    const yesterday = new Date();
    yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) {
      return `Active yesterday at ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    }

    return `Active on ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
  };

  const formatChatTimestamp = (timestamp: any) => {
    if (!timestamp) return "";
    let d: Date | null = null;
    if (typeof timestamp === "number") {
      d = new Date(timestamp < 1e11 ? timestamp * 1000 : timestamp);
    } else if (timestamp && typeof timestamp.toMillis === "function") {
      d = new Date(timestamp.toMillis());
    } else if (timestamp && timestamp.seconds !== undefined) {
      d = new Date(timestamp.seconds * 1000 + (timestamp.nanoseconds || 0) / 1e6);
    } else if (timestamp instanceof Date) {
      d = timestamp;
    } else if (typeof timestamp === "string") {
      const parsed = Date.parse(timestamp);
      if (!isNaN(parsed)) d = new Date(parsed);
    }
    if (!d || isNaN(d.getTime())) return "";
    const now = new Date();
    
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    
    const yesterday = new Date();
    yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) {
      return "Yesterday";
    }
    
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  };

  const rowActionsRef = useRef<MessageRowActions>({} as MessageRowActions);
  rowActionsRef.current = {
    onToggleSelect: handleToggleSelect,
    onBubbleContextMenu: handleBubbleContextMenu,
    onBubbleTouchStart: handleBubbleTouchStart,
    onBubbleTouchMove: handleBubbleTouchMove,
    onBubbleTouchEnd: handleBubbleTouchEnd,
    onStartReply: handleStartReply,
    onToggleActionsMenu: (msgId) => setSelectedMsgId(msgId),
    onReactToMessage: handleReactToMessage,
    onScrollToMessage: handleScrollToMessage,
    onOpenViewOnce: handleOpenViewOnce,
    onOpenFullscreenVideo: (url) => setFullscreenVideo(url),
    onOpenFullscreenImage: (url) => setFullscreenImage(url),
    onDirectDownload: handleDirectDownload,
    onSelectUser,
    onRetrySend: (msg) =>
      handleSendMessage({
        text: msg.text,
        imageUrl: msg.imageUrl,
        videoUrl: msg.videoUrl,
        mediaType: msg.mediaType,
        audioUrl: msg.audioUrl,
        fileUrl: msg.fileUrl,
        fileName: msg.fileName,
        fileSize: msg.fileSize,
        isViewOnce: msg.isViewOnce,
        viewMode: msg.viewMode,
        retryTempId: msg.clientMsgId || msg.id,
      }),
    onInitiateVideoCall: handleInitiateVideoCall,
    onInitiateVoiceCall: handleInitiateVoiceCall,
    onTriggerBurst: triggerBurst,
    onSetActiveReactionInfo: setActiveReactionInfo,
    isHorizontalSwipeActive: () => Boolean(isHorizontalSwipeRef.current),
  };

  return (
    <div className="flex-1 min-h-0 h-full w-full bg-theme-bg relative text-theme-text overflow-hidden rounded-none md:flex">
      
      {/* 1. CHAT LIST / SIDEBAR PANEL */}
      <motion.div
        style={isMobileViewport ? { x: sidebarX, opacity: 1 } : undefined}
        className={`absolute inset-0 md:relative md:inset-auto w-full md:w-72 lg:w-80 shrink-0 flex flex-col border-r border-[#E2E8F0] dark:border-neutral-800/80 swapskill-ambient-canvas dark:bg-[#1B4370] h-full transform-gpu will-change-transform md:transform-none! md:opacity-100! ${
          activeChat ? "pointer-events-none md:pointer-events-auto" : ""
        }`}
      >
        
        {/* Luxury Executive Header, Search Bar & Segmented Filters OR Message Requests Sub-header */}
        {showRequestsView ? (
          <div className="flex flex-col border-b border-[#E2E8F0] dark:border-neutral-800/80 bg-white dark:bg-[#1C1D1B] shrink-0 select-none">
            <div className="px-3 pt-[max(env(safe-area-inset-top,0px),14px)] pb-2.5 flex items-center justify-between w-full">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowRequestsView(false);
                    setRequestsSearchText("");
                  }}
                  className="ss-btn ss-btn-tertiary ss-btn-icon-sm !rounded-full shrink-0"
                  title="Back to Chats"
                  aria-label="Back to Chats"
                >
                  <ChevronLeft size={20} />
                </button>
                <h1 className="type-page text-[#15202E] dark:text-white">
                  Message requests
                </h1>
                {messageRequests.length > 0 && (
                  <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-[#1B4370] text-[#FFFFFF] shadow-2xs tabular-nums">
                    {messageRequests.length}
                  </span>
                )}
              </div>
            </div>
          </div>
        ) : (
        <div className="flex flex-col border-b border-[#E2E8F0] dark:border-neutral-800/80 bg-[#F7F9FC]/95 dark:bg-[#1B4370] shrink-0 select-none">
          {/* Header Row */}
          <div className="px-4 pt-[max(env(safe-area-inset-top,0px),16px)] pb-2 flex items-center justify-between w-full">
            <div className="flex items-center gap-2.5">
              <h1 className="type-page text-[#15202E] dark:text-white">
                Chats
              </h1>
              {totalUnreadMessages > 0 && (
                <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-[#1B4370] text-[#FFFFFF] shadow-2xs tabular-nums">
                  {totalUnreadMessages > 99 ? "99+" : totalUnreadMessages}
                </span>
              )}
            </div>
            <div className="flex items-center">
              <button
                type="button"
                onClick={() => {
                  setIsSearchOpen((prev) => {
                    const next = !prev;
                    if (next) {
                      setTimeout(() => searchInputRef.current?.focus(), 60);
                    } else {
                      setSearchQuery("");
                    }
                    return next;
                  });
                }}
                className={`ss-btn ss-btn-icon !rounded-full ${
                  isSearchOpen
                    ? "ss-btn-primary"
                    : "ss-btn-tertiary"
                }`}
                title={isSearchOpen ? "Close search" : "Search conversations or contacts"}
                aria-label="Search conversations"
              >
                <Search size={18} />
              </button>
            </div>
          </div>

          {/* Collapsible Search Drawer: Pops up only when user clicks Search */}
          <AnimatePresence>
            {(isSearchOpen || searchQuery.trim().length > 0) && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
                className="overflow-hidden px-3.5 pt-1 pb-2"
              >
                <div className="flex items-center gap-2">
                  <div className="relative flex-1 flex items-center group">
                    <Search className="absolute left-3.5 w-4 h-4 text-[#7B8A9C] group-focus-within:text-[#15202E] dark:group-focus-within:text-white transition-colors pointer-events-none" />
                    <input
                      ref={searchInputRef}
                      type="text"
                      placeholder="Search conversations or contacts..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="w-full pl-9.5 pr-8 py-2 bg-[#FFFFFF] dark:bg-neutral-800/60 hover:bg-[#FFFFFF] dark:hover:bg-neutral-800/90 focus:bg-[#FFFFFF] dark:focus:bg-neutral-900 border border-[#CBD5E1] dark:border-neutral-700/50 focus:border-[#1B4370] dark:focus:border-[#FFFFFF] rounded-xl text-[13px] text-[#15202E] dark:text-white placeholder:text-[#7B8A9C] outline-none focus:ring-2 focus:ring-[#1B4370]/10 dark:focus:ring-[#FFFFFF]/20 transition-all duration-150 shadow-2xs"
                    />
                    {searchQuery.trim().length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery("")}
                        className="absolute right-2.5 p-1 text-[#7B8A9C] hover:text-[#15202E] dark:hover:text-neutral-200 transition cursor-pointer"
                        aria-label="Clear search text"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setIsSearchOpen(false);
                      setSearchQuery("");
                    }}
                    className="ss-btn ss-btn-tertiary ss-btn-sm shrink-0"
                  >
                    Cancel
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

        </div>
        )}

        {/* Requests Sub-view Mode OR Unified Scrollable Inbox (Notes + Requests + Chats) */}
        {showRequestsView ? (
          <div className="flex-1 flex flex-col min-h-0 bg-white dark:bg-[#1B4370]">
            {/* Requests Privacy Hint */}
            <div className="px-4 py-2.5 bg-[#EBF1F8] dark:bg-[#222320] border-b border-[#E2E8F0] dark:border-neutral-800 text-[11px] text-[#526275] dark:text-neutral-400 leading-relaxed flex items-center gap-2 select-none shrink-0">
              <Info size={13} className="text-[#15202E] dark:text-neutral-400 shrink-0" />
              <span>
                Preview messages privately — senders won&apos;t see a read receipt until you accept.
              </span>
            </div>

            {/* Requests Filter Search (shown when requests exist) */}
            {messageRequests.length > 0 && (
              <div className="px-3.5 py-2 border-b border-[#E2E8F0] dark:border-neutral-800/60 bg-white dark:bg-[#1B4370]">
                <div className="relative flex items-center">
                  <Search className="absolute left-3 w-3.5 h-3.5 text-[#526275] pointer-events-none" />
                  <input
                    type="text"
                    placeholder="Filter requests..."
                    value={requestsSearchText}
                    onChange={(e) => setRequestsSearchText(e.target.value)}
                    className="w-full pl-8 pr-4 py-1.5 bg-[#EBF1F8] dark:bg-neutral-800/60 border border-[#CBD5E1] dark:border-neutral-700/50 rounded-xl text-xs text-[#15202E] dark:text-white placeholder:text-[#7B8A9C] outline-none focus:border-[#1B4370]/60 dark:focus:border-white/40 transition"
                  />
                </div>
              </div>
            )}

            {/* Requests List */}
            <PullToRefresh
              onRefresh={refreshChats}
              className="flex-1 min-h-0 overflow-y-auto divide-y divide-[#E2E8F0]/80 dark:divide-neutral-800/60 mobile-scroll"
            >
              <div className="pb-20 md:pb-4">
              {messageRequests.length === 0 ? (
                <div className="h-64 flex flex-col items-center justify-center p-6 text-center select-none bg-[#F7F9FC]/60 dark:bg-transparent">
                  <div className="w-12 h-12 rounded-2xl bg-white dark:bg-neutral-800/80 border border-[#E2E8F0] dark:border-neutral-700 flex items-center justify-center mb-3.5 text-[#15202E] dark:text-neutral-300 shadow-2xs">
                    <Inbox className="w-5 h-5" />
                  </div>
                  <p className="text-sm font-semibold text-[#15202E] dark:text-neutral-200">
                    No message requests
                  </p>
                  <p className="text-xs text-[#526275] dark:text-neutral-400 mt-1 max-w-[240px] leading-relaxed">
                    Messages from people you don&apos;t mutually follow will appear here.
                  </p>
                </div>
              ) : (
                messageRequests
                  .filter((req) => {
                    if (!requestsSearchText.trim()) return true;
                    const q = requestsSearchText.toLowerCase();
                    const otherId = req.otherUserId || getOtherParticipantId(req, currentUserId);
                    const userObj = resolveOtherUserProfile(otherId, req, getProfilesCacheSnapshot(), chatProfiles);
                    return (
                      userObj?.fullName?.toLowerCase().includes(q) ||
                      userObj?.username?.toLowerCase().includes(q) ||
                      req.lastMessage?.toLowerCase().includes(q)
                    );
                  })
                  .map((req) => {
                    const otherId = req.otherUserId || getOtherParticipantId(req, currentUserId);
                    const otherUserObj = resolveOtherUserProfile(otherId, req, getProfilesCacheSnapshot(), chatProfiles);
                    const isActive = activeChat?.id === req.id;

                    return (
                      <div
                        key={req.id}
                        onClick={() => {
                          setActiveChat(req);
                          if (onChatSelect) onChatSelect(req.id);
                        }}
                        className={`px-4 py-3.5 hover:bg-[#EBF1F8] dark:hover:bg-white/[0.03] transition-colors duration-150 cursor-pointer relative select-none border-l-[3px] ${
                          isActive
                            ? "bg-[#EBF1F8] dark:bg-white/[0.05] border-[#1B4370] dark:border-[#27272A]"
                            : "bg-white dark:bg-transparent border-transparent"
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <UserAvatar
                            user={otherUserObj}
                            userId={otherId}
                            src={(req as any).otherUserPhoto}
                            name={otherUserObj?.fullName || (req as any).otherUserName || "User"}
                            className="w-11 h-11 border border-[#E2E8F0] dark:border-neutral-700 shrink-0"
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-[13.5px] font-semibold truncate text-[#15202E] dark:text-white">
                                {otherUserObj?.fullName || (req as any).otherUserName || "Swap Partner"}
                              </p>
                              <span className="text-[10.5px] text-[#526275] dark:text-neutral-400 shrink-0 tabular-nums">
                                {formatChatTimestamp(req.lastMessageAt || req.lastMessageTime || req.updatedAt)}
                              </span>
                            </div>
                            <p className="text-[12px] text-[#526275] dark:text-neutral-400 truncate mt-0.5">
                              {req.lastMessage || "Sent you a message request"}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center justify-end gap-2 mt-2.5 pl-14">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteRequest(req.id);
                            }}
                            className="ss-btn ss-btn-secondary ss-btn-sm"
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleAcceptRequest(req.id);
                            }}
                            className="ss-btn ss-btn-primary ss-btn-sm"
                          >
                            Accept
                          </button>
                        </div>
                      </div>
                    );
                  })
              )}
              </div>
            </PullToRefresh>
          </div>
        ) : (
          /* Single Unified Vertical Scroll View: Notes + Requests Strip + Conversations */
          <PullToRefresh
            onRefresh={refreshChats}
            className="flex-1 min-h-0 overflow-y-auto mobile-scroll"
          >
            <div className="pb-20 md:pb-4">
              {/* Instagram-Style Notes Tray (Only users with active unexpired Notes + Add/Your note) */}
              {!searchQuery.trim() && (
                <InstagramNotesTray
                  currentUserProfile={currentUserProfile}
                  userNote={userNoteObj}
                  contacts={noteTrayContacts}
                  onOpenOwnNote={() => setIsEditingNote(true)}
                  onSelectContact={async (contact) => {
                    if (getValidActiveNote(contact.note)) {
                      setViewingContactNote(contact);
                      return;
                    }
                    if (contact.chatObj) {
                      setActiveChat(contact.chatObj);
                      if (onChatSelect) onChatSelect(contact.chatObj.id);
                    } else {
                      const res = await resolveConversationPreview(currentUserId, contact.uid, { bypassFollowCache: true });
                      const sourceCollection: "conversations" | "chats" = res.isLegacy ? "chats" : "conversations";
                      const syntheticChat: ExtendedChat = {
                        id: res.chatId,
                        participantIds: [currentUserId, contact.uid].sort(),
                        otherUserId: contact.uid,
                        otherUser: contact.profile || undefined,
                        lastMessage: "",
                        lastMessageSenderId: "",
                        lastMessageTime: new Date(),
                        unreadCount: { [currentUserId]: 0, [contact.uid]: 0 },
                        isLegacy: res.isLegacy,
                        sourceDb: res.sourceDb,
                        sourceCollection,
                        _isUnsavedStub: Boolean(res.isNew),
                        requestStatus: res.requestStatus,
                        requestedBy: res.requestedBy,
                        requestedTo: res.requestedTo,
                        isRequest: res.isRequest,
                      };
                      setActiveChat(syntheticChat);
                      if (onChatSelect) onChatSelect(res.chatId);
                    }
                  }}
                />
              )}

              {/* Messages & Requests Discovery Row */}
              {!searchQuery.trim() && (
                messageRequests.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setShowRequestsView(true);
                      setRequestsSearchText("");
                    }}
                    className="w-full flex items-center justify-between px-4 py-3 bg-[#EBF1F8] hover:bg-[#EBF1F8] dark:bg-[#222320] dark:hover:bg-[#1A1A20] border-b border-[#E2E8F0] dark:border-neutral-800 transition cursor-pointer group select-none"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9.5 h-9.5 rounded-full bg-white dark:bg-neutral-900 border border-[#CBD5E1] dark:border-neutral-700 flex items-center justify-center text-[#15202E] dark:text-white relative shrink-0 shadow-2xs">
                        <Inbox size={15} />
                        {unreadRequestsCount > 0 && (
                          <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#1B4370] ring-2 ring-[#E2E8F0] dark:ring-[#222320]" />
                        )}
                      </div>
                      <div className="text-left min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[13px] font-semibold text-[#15202E] dark:text-white">
                            Message requests
                          </span>
                          <span className="px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold bg-[#1B4370] text-[#FFFFFF] tabular-nums">
                            {messageRequests.length}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#526275] dark:text-neutral-400 truncate">
                          {unreadRequestsCount > 0
                            ? `${unreadRequestsCount} unread request${unreadRequestsCount > 1 ? "s" : ""}`
                            : `${messageRequests.length} pending request${messageRequests.length > 1 ? "s" : ""}`}
                        </p>
                      </div>
                    </div>
                    <ChevronRight size={16} className="text-[#526275] group-hover:text-[#15202E] dark:group-hover:text-white transition shrink-0 ml-2" />
                  </button>
                ) : (
                  <div className="px-4 py-2.5 flex items-center justify-between border-b border-[#E2E8F0]/80 dark:border-neutral-800/60 bg-[#F7F9FC]/60 dark:bg-[#1B4370] select-none">
                    <span className="text-[12px] font-semibold tracking-tight text-[#526275] dark:text-neutral-300 uppercase">
                      {chatFilterText ? chatFilterText : "Messages"}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setShowRequestsView(true);
                        setRequestsSearchText("");
                      }}
                      className="flex items-center gap-0.5 py-0.5 pl-2 pr-0.5 text-[12px] font-medium text-[#526275] hover:text-[#15202E] dark:text-neutral-400 dark:hover:text-white transition cursor-pointer"
                      title="View message requests"
                    >
                      <span>Requests</span>
                      <ChevronRight size={14} />
                    </button>
                  </div>
                )
              )}

              {loadingChats && globalChats.length === 0 ? (
                <div className="p-3">
                  <SkeletonLoader type="messages" count={6} />
                </div>
              ) : filteredChats.length === 0 && nonChatSearchResults.length === 0 && !searchingUsers ? (
                <div className="h-56 flex flex-col items-center justify-center p-6 text-center text-neutral-400 select-none">
                  <div className="w-12 h-12 rounded-2xl bg-white dark:bg-neutral-800/80 border border-[#E2E8F0] dark:border-neutral-700/60 flex items-center justify-center mb-3 text-[#526275] shadow-2xs">
                    <MessageSquare className="w-5 h-5 opacity-80" />
                  </div>
                  <p className="text-sm font-semibold text-[#15202E] dark:text-neutral-200">
                    {searchQuery.trim()
                      ? `No chats found for "${searchQuery}"`
                      : chatFilterText === "Unread"
                      ? "No unread messages"
                      : chatFilterText === "Pinned"
                      ? "No pinned conversations"
                      : chatFilterText === "Archived"
                      ? "No archived conversations"
                      : chatsConnectionHint
                      ? chatsConnectionHint
                      : "No conversations yet"}
                  </p>
                  <p className="text-xs text-[#526275] dark:text-neutral-500 mt-1 max-w-[220px]">
                    {searchQuery.trim()
                      ? "Try searching another name or skill"
                      : chatsConnectionHint
                      ? "Check your internet connection and pull down to refresh"
                      : "Search for a partner or start swapping skills to chat"}
                  </p>
                </div>
              ) : (
                <div className="pt-1.5">
                  {filteredChats.map((c, idx) => {
                    const otherId = c.otherUserId || getOtherParticipantId(c, currentUserId);
                    const rawOtherObj = resolveOtherUserProfile(otherId, c, getProfilesCacheSnapshot(), chatProfiles);
                    const isDeletedOther = Boolean(
                      otherId && isDeletedParticipant(c, otherId, rawOtherObj, deletedPartnerMap)
                    );
                    const otherUserObj = isDeletedOther && otherId
                      ? ({
                          uid: otherId,
                          id: otherId,
                          fullName: "Deleted User",
                          username: "",
                          photoUrl: "",
                          photoURL: "",
                          isDeleted: true,
                        } as unknown as UserProfile)
                      : rawOtherObj;
                    const isPinned = c.pinnedUsers?.includes(currentUserId);
                    const unread = c.unreadCount?.[currentUserId] || 0;
                    const mentionCount = c.unreadMentionCount?.[currentUserId] || 0;
                    const isActive = activeChat?.id === c.id;
                    const isOutgoingPending = isOutgoingPendingRequestForUser(c, currentUserId);
                    const isOtherOnline = Boolean(
                      !isDeletedOther && otherId && otherUserPresence?.userId === otherId && otherUserPresence?.status === "online"
                    );
                    const isOtherTyping = Boolean(!isDeletedOther && isActive && otherUserTyping && otherId && otherId !== currentUserId);

                    const displayName = isDeletedOther
                      ? "Deleted User"
                      : otherUserObj?.fullName?.trim()
                      || (c as any).otherUserName?.trim()
                      || (otherUserObj?.username ? (otherUserObj.username.replace(/@/g, "").charAt(0).toUpperCase() + otherUserObj.username.replace(/@/g, "").slice(1)) : "Swap Partner");

                    const lastMsg = c.lastMessage || "";
                    const isMissedCall = lastMsg.toLowerCase().includes("missed") && lastMsg.toLowerCase().includes("call");
                    const isDeleted =
                      lastMsg.toLowerCase().includes("message was deleted") ||
                      lastMsg.trim().toLowerCase() === "message deleted";
                    const isSelfSender = c.lastMessageSenderId === currentUserId;

                    const myUsernameLower = (currentUserProfile?.username || "").toLowerCase();
                    const myFullHandleLower = (currentUserProfile?.fullName?.replace(/\s+/g, "") || "").toLowerCase();
                    const myFirstLower = (currentUserProfile?.fullName?.split(" ")[0] || "").toLowerCase();
                    const lastMsgLower = lastMsg.toLowerCase();
                    const hasMention = Boolean(
                      unread > 0 &&
                      !isSelfSender &&
                      (
                        mentionCount > 0 ||
                        c.lastMessageHasMention ||
                        (myUsernameLower && lastMsgLower.includes(`@${myUsernameLower}`)) ||
                        (myFullHandleLower && lastMsgLower.includes(`@${myFullHandleLower}`)) ||
                        (myFirstLower && lastMsgLower.includes(`@${myFirstLower}`))
                      )
                    );

                    const otherUnread = otherId ? (c.unreadCount?.[otherId] ?? 0) : 0;
                    const isSeenByOther =
                      !isOutgoingPending &&
                      c.lastMessageStatus === "seen" &&
                      otherUnread === 0;
                    const isDeliveredToOther =
                      !isOutgoingPending &&
                      (c.lastMessageStatus === "delivered" ||
                        (!c.lastMessageStatus && otherUnread === 0 && Boolean(otherId && c.unreadCount && otherId in c.unreadCount)));

                    return (
                      <div key={c.id}>
                        <div
                          onClick={() => {
                            setActiveChat(c);
                            setIsSearchOpen(false);
                            setSearchQuery("");
                            if (onChatSelect) onChatSelect(c.id);
                          }}
                          className={`group relative flex items-center gap-3.5 px-3 py-2.5 mx-2 rounded-2xl transition-all duration-150 cursor-pointer select-none touch-manipulation active:scale-[0.985] ${
                            isActive
                              ? "bg-[#FFFFFF] dark:bg-neutral-800 shadow-[0_2px_10px_-3px_rgba(27,67,112,0.08)] ring-1 ring-[#CBD5E1] dark:ring-white/10"
                              : "hover:bg-[#FFFFFF]/85 dark:hover:bg-white/[0.04] active:bg-[#FFFFFF] dark:active:bg-neutral-800/50"
                          }`}
                        >
                          {/* Avatar & presence */}
                          <div className="relative shrink-0">
                            <div className="w-12 h-12 rounded-full ring-1 ring-black/5 dark:ring-white/10 p-0.5 bg-white dark:bg-neutral-900 shadow-2xs">
                              <UserAvatar
                                user={otherUserObj}
                                userId={otherId}
                                src={isDeletedOther ? "" : (c as any).otherUserPhoto}
                                name={displayName}
                                className="w-full h-full"
                              />
                            </div>
                            {/* Presence Indicator */}
                            {(isOtherTyping || isOtherOnline) && (
                              <span
                                className={`absolute bottom-0.5 right-0.5 w-3 h-3 rounded-full ring-2 ring-white dark:ring-neutral-900 ${
                                  isOtherTyping
                                    ? "bg-[#1B4370]"
                                    : "bg-[#1B4370] shadow-xs"
                                }`}
                              />
                            )}
                          </div>

                          {/* Content Preview */}
                          <div className="flex-1 min-w-0">
                            {/* Top: Name & Timestamp */}
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0 truncate">
                                <span className={`text-[14.5px] truncate tracking-[-0.012em] ${unread > 0 ? "font-semibold text-[#15202E] dark:text-white" : "font-semibold text-[#15202E] dark:text-neutral-200"}`}>
                                  {displayName}
                                </span>
                                {isOutgoingPending && (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#F7F9FC] dark:bg-neutral-800/80 border border-[#E2E8F0] dark:border-neutral-700 text-[#526275] dark:text-neutral-300 text-[10.5px] font-medium shrink-0">
                                    <Clock size={9} />
                                    <span>Pending</span>
                                  </span>
                                )}
                              </div>
                              <span className={`text-[11px] tracking-tight shrink-0 tabular-nums ${
                                unread > 0
                                  ? "font-semibold text-[#15202E] dark:text-[#CBD5E1]"
                                  : "font-normal text-[#526275] dark:text-neutral-500"
                              }`}>
                                {formatChatTimestamp(c.lastMessageAt || c.lastMessageTime || c.updatedAt)}
                              </span>
                            </div>

                            {/* Bottom: Message Snippet & Indicators */}
                            <div className="flex items-center justify-between mt-0.5 gap-2">
                              <div className="flex items-center gap-1.5 min-w-0 truncate flex-1">
                                {/* Accurate Sent (1 grey) / Delivered (2 grey) / Seen (2 blue) checkmark */}
                                {!isOtherTyping && isSelfSender && (
                                  isSeenByOther ? (
                                    <CheckCheck size={14} className="text-[#2563EB] dark:text-[#38BDF8] shrink-0" title="Read" />
                                  ) : isDeliveredToOther ? (
                                    <CheckCheck size={14} className="text-[#7B8A9C] dark:text-neutral-500 shrink-0" title="Delivered" />
                                  ) : (
                                    <Check size={13} className="text-[#7B8A9C] dark:text-neutral-500 shrink-0" title="Sent" />
                                  )
                                )}

                                {isOtherTyping ? (
                                  <p className="text-xs text-[#15202E] dark:text-neutral-200 font-medium flex items-center gap-1.5">
                                    <span className="inline-flex gap-0.5">
                                      <span className="w-1.5 h-1.5 rounded-full bg-[#1B4370] dark:bg-white animate-bounce" style={{ animationDelay: "0ms" }} />
                                      <span className="w-1.5 h-1.5 rounded-full bg-[#1B4370] dark:bg-white animate-bounce" style={{ animationDelay: "150ms" }} />
                                      <span className="w-1.5 h-1.5 rounded-full bg-[#1B4370] dark:bg-white animate-bounce" style={{ animationDelay: "300ms" }} />
                                    </span>
                                    <span>typing...</span>
                                  </p>
                                ) : isMissedCall ? (
                                  <p className="text-xs text-[#B43C3A] dark:text-rose-400 font-medium truncate flex items-center gap-1">
                                    <PhoneMissed size={12} className="shrink-0" />
                                    <span>{lastMsg}</span>
                                  </p>
                                ) : isDeleted ? (
                                  <p className="text-xs text-[#7B8A9C] dark:text-neutral-500 italic truncate flex items-center gap-1">
                                    <Slash size={11} className="shrink-0" />
                                    <span>{lastMsg.trim().toLowerCase() === "message deleted" ? "Message deleted" : "This message was deleted"}</span>
                                  </p>
                                ) : (
                                  <p className={`text-[12.5px] truncate ${unread > 0 ? "text-[#15202E] dark:text-[#FFFFFF] font-medium" : "text-[#526275] dark:text-neutral-400"}`}>
                                    {lastMsg || "Started a conversation"}
                                  </p>
                                )}
                              </div>

                              {/* Right meta: Mention badge, Unread badge or Pinned icon, plus desktop-only hover call actions */}
                              <div className="flex items-center gap-1.5 shrink-0">
                                {onStartCall &&
                                  otherId &&
                                  !isDeletedOther &&
                                  !blockedUsers.includes(otherId) &&
                                  !blockedByUsers.includes(otherId) &&
                                  canCallInConversation(c, currentUserId, {
                                    isMutualFollow: isMutualFollowWithUser(otherId, otherUserObj),
                                    hasConfirmedSession: hasConfirmedSessionForUser(otherId),
                                    isDeletedUser: isDeletedOther,
                                  }) && (
                                  <div className="hidden sm:group-hover:flex items-center gap-0.5 transition-all">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        const resolvedPhoto = resolveUserAvatarUrl(otherUserObj, {
                                          explicitSrc: (c as any).otherUserPhoto,
                                        });
                                        const target = otherUserObj || ({
                                          uid: otherId,
                                          id: otherId,
                                          fullName: displayName,
                                          photoUrl: resolvedPhoto,
                                          photoURL: resolvedPhoto,
                                        } as unknown as UserProfile);
                                        onStartCall(target, "audio", c.id);
                                      }}
                                      className="w-6.5 h-6.5 rounded-full flex items-center justify-center text-[#526275] hover:text-[#15202E] dark:hover:text-white hover:bg-[#EBF1F8] dark:hover:bg-neutral-700/60 transition cursor-pointer"
                                      title="Voice call"
                                      aria-label="Voice call"
                                    >
                                      <Phone size={12} />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        const resolvedPhoto = resolveUserAvatarUrl(otherUserObj, {
                                          explicitSrc: (c as any).otherUserPhoto,
                                        });
                                        const target = otherUserObj || ({
                                          uid: otherId,
                                          id: otherId,
                                          fullName: displayName,
                                          photoUrl: resolvedPhoto,
                                          photoURL: resolvedPhoto,
                                        } as unknown as UserProfile);
                                        onStartCall(target, "video", c.id);
                                      }}
                                      className="w-6.5 h-6.5 rounded-full flex items-center justify-center text-[#526275] hover:text-[#15202E] dark:hover:text-white hover:bg-[#EBF1F8] dark:hover:bg-neutral-700/60 transition cursor-pointer"
                                      title="Video call"
                                      aria-label="Video call"
                                    >
                                      <Video size={13} />
                                    </button>
                                  </div>
                                )}
                                {isPinned && <Pin size={11} className="text-[#526275] dark:text-neutral-400 fill-current rotate-45 shrink-0" />}
                                {hasMention && (
                                  <span
                                    className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#EBF1F8] dark:bg-[#18181B]/20 border border-[#CBD5E1] dark:border-[#27272A]/40 text-[#15202E] dark:text-[#CBD5E1] text-[10.5px] font-bold flex items-center justify-center shrink-0"
                                    title="Mentioned you"
                                  >
                                    @
                                  </span>
                                )}
                                {!isOutgoingPending && unread > 0 && (
                                  <span className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-[#1B4370] text-[#FFFFFF] text-[10.5px] font-semibold flex items-center justify-center shadow-2xs shrink-0 tabular-nums">
                                    {unread > 99 ? "99+" : unread}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                        {/* Inset Divider */}
                        {idx < filteredChats.length - 1 && (
                          <div className="ml-[72px] mr-4 border-b border-[#E2E8F0]/75 dark:border-neutral-800/60" />
                        )}
                      </div>
                    );
                  })}

                  {/* Platform search matches when searching new contacts */}
                  {searchQuery.trim().length > 0 && nonChatSearchResults.length > 0 && (
                    <div className="p-3 bg-[#EBF1F8] dark:bg-neutral-900/60 border-t border-[#E2E8F0] dark:border-neutral-800/60 mt-2">
                      <div className="text-[10.5px] uppercase tracking-wider text-[#526275] font-semibold px-1 py-1 flex items-center justify-between">
                        <span>People on SwapSkill</span>
                        {searchingUsers && <Loader2 className="w-3 h-3 animate-spin text-[#15202E] dark:text-white" />}
                      </div>
                      <div className="flex flex-col gap-1 mt-1.5">
                        {nonChatSearchResults.map((u) => (
                          <div 
                            key={u.uid}
                            onClick={() => handleCreateNewConversation(u)}
                            className="flex items-center gap-3 p-2.5 hover:bg-white dark:hover:bg-neutral-800 rounded-xl transition cursor-pointer shadow-2xs border border-transparent hover:border-[#E2E8F0] dark:hover:border-neutral-700/50"
                          >
                            <UserAvatar
                              user={u}
                              userId={u.uid}
                              name={u.fullName}
                              className="w-10 h-10 border border-[#E2E8F0] dark:border-neutral-700/80 shrink-0"
                            />
                            <div className="flex-1 min-w-0">
                              <p className="text-xs font-semibold truncate text-[#15202E] dark:text-white">{u.fullName}</p>
                              <p className="text-[11px] text-[#526275] truncate">@{u.username}</p>
                            </div>
                            <span className="ss-btn ss-btn-secondary ss-btn-sm !h-8 !min-h-[32px] shrink-0">
                              Message
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </PullToRefresh>
        )}
        {isMobileViewport && (
          <motion.div
            style={{ opacity: sidebarScrimOpacity }}
            className="absolute inset-0 bg-black pointer-events-none z-20 md:hidden"
          />
        )}
      </motion.div>

      {/* 2. CHAT AREA WINDOW */}
      <motion.div 
        id="chat-area-window"
        style={isMobileViewport ? { ...chatThemeCssVars, x: chatX } : chatThemeCssVars}
        onTouchStartCapture={handleChatEdgeTouchStartCapture}
        onTouchMove={handleChatEdgeTouchMove}
        onTouchEnd={handleChatEdgeTouchEnd}
        onTouchCancel={handleChatEdgeTouchEnd}
        className={`fixed inset-0 md:relative md:inset-auto z-40 md:z-auto flex-1 flex flex-col min-w-0 w-full md:w-auto h-full min-h-0 bg-[#F7F9FC] dark:bg-[#1B4370] overflow-hidden transform-gpu will-change-transform md:transform-none! ${
          !activeChat ? "pointer-events-none md:pointer-events-auto" : ""
        }`}
      >
        {effectiveChat ? (
          <>
            {/* Header: WhatsApp-style Selection Header when selecting messages, otherwise standard ChatHeader */}
            {selectedMsgIds.size > 0 ? (
              <SelectionHeader
                selectedCount={selectedMsgIds.size}
                onExitSelection={() => setSelectedMsgIds(new Set())}
                onCopy={handleCopySelected}
                onForward={handleOpenForwardForSelected}
                onDelete={handleOpenDeleteForSelected}
              />
            ) : (
              <ChatHeader 
                otherUserProfile={otherUserProfile}
                otherUserPresence={otherUserPresence}
                otherUserTyping={otherUserTyping}
                onBackClick={() => {
                  setActiveChat(null);
                  if (onChatSelect) onChatSelect(null);
                  if (onCloseChat) onCloseChat();
                }}
                onSearchInChatClick={() => setShowSearchInChat(!showSearchInChat)}
                onDropdownToggle={() => setShowOptionsDropdown(!showOptionsDropdown)}
                showOptionsDropdown={showOptionsDropdown}
                activeChat={effectiveChat}
                currentUserId={currentUserId}
                handleTogglePinChat={handleTogglePinChat}
                handleToggleArchiveChat={handleToggleArchiveChat}
                handleToggleMuteChat={handleToggleMuteChat}
                handleToggleBlockUser={handleToggleBlockUser}
                setShowReportModal={setShowReportModal}
                blockedUsers={blockedUsers}
                formatLastSeen={formatLastSeen}
                onSelectUser={onSelectUser}
                hasExchangedMessages={messages.length > 0}
                onVoiceCall={canCallActiveChat ? handleInitiateVoiceCall : undefined}
                onVideoCall={canCallActiveChat ? handleInitiateVideoCall : undefined}
                onOpenGallery={() => setShowGalleryModal(true)}
                onOpenStarred={() => setShowStarredModal(true)}
                onOpenWallpaper={() => setShowWallpaperModal(true)}
                onOpenChatInfo={() => setShowChatInfoModal(true)}
              />
            )}

            {/* In-Chat Search Drawer */}
            {showSearchInChat && (
              <div
                style={{
                  background: "var(--chat-header-bg)",
                  borderColor: "var(--chat-header-border)",
                  color: "var(--chat-surface-text)",
                }}
                className="flex-none backdrop-blur-xl border-b px-3.5 py-2.5 flex items-center justify-between gap-2.5 relative z-10 animate-fade-in select-none"
              >
                <div className="relative flex-1 flex items-center">
                  <SearchIcon
                    style={{ color: "var(--chat-accent)" }}
                    className="absolute left-3 w-3.5 h-3.5 pointer-events-none"
                  />
                  <input
                    type="text"
                    placeholder="Search in conversation..."
                    value={searchInChatText}
                    onChange={(e) => setSearchInChatText(e.target.value)}
                    autoFocus
                    style={{
                      background: "var(--chat-composer-bg)",
                      borderColor: "var(--chat-surface-border)",
                      color: "var(--chat-composer-text)",
                    }}
                    className="w-full pl-9 pr-16 py-1.5 border rounded-xl text-xs placeholder:text-[var(--chat-composer-placeholder)] outline-none focus:border-[var(--chat-composer-focus-border)] transition"
                  />
                  {searchInChatText && (
                    <span
                      style={{ color: "var(--chat-surface-subtext)" }}
                      className="absolute right-3 text-[10px] font-mono tabular-nums"
                    >
                      {chatMessagesFiltered.length} match{chatMessagesFiltered.length === 1 ? "" : "es"}
                    </span>
                  )}
                </div>
                <button 
                  onClick={() => {
                    setSearchInChatText("");
                    setShowSearchInChat(false);
                  }}
                  style={{ color: "var(--chat-header-icon)" }}
                  className="w-7 h-7 rounded-lg hover:bg-[var(--chat-header-icon-hover)] active:scale-90 flex items-center justify-center transition cursor-pointer"
                  title="Close search"
                >
                  <X size={14} />
                </button>
              </div>
            )}

            {/* Pinned Messages Header Ribbon */}
            {pinnedMessagesInChat.length > 0 && (
              <div
                style={{
                  background: "var(--chat-surface-elevated)",
                  borderColor: "var(--chat-surface-border)",
                  color: "var(--chat-surface-text)",
                }}
                className="flex-none backdrop-blur-md border-b py-1.5 px-3 flex items-center justify-between gap-3 text-xs relative z-10 animate-fade-in"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Pin size={12} style={{ color: "var(--chat-accent)" }} className="rotate-45 shrink-0" />
                  <span
                    style={{ color: "var(--chat-surface-subtext)" }}
                    className="font-semibold text-[11px] uppercase tracking-wider shrink-0"
                  >
                    Pinned Message:
                  </span>
                  <p className="truncate font-normal text-[11px]">{pinnedMessagesInChat[0].text || "[Attachment]"}</p>
                </div>
                <button 
                  onClick={() => handleTogglePinMessage(pinnedMessagesInChat[0].id, true)}
                  style={{ color: "var(--chat-accent)" }}
                  className="text-[10px] font-semibold tracking-wide hover:underline cursor-pointer shrink-0"
                >
                  Unpin
                </button>
              </div>
            )}

            {/* Outgoing Message Request Waiting Banner */}
            {activeChat && isOutgoingPendingRequestForUser(activeChat, currentUserId) && (
              <div className="flex-none bg-[#EBF1F8] dark:bg-[#222320] border-b border-[#E2E8F0] dark:border-neutral-800 px-4 py-2 flex items-center justify-between text-xs text-[#15202E] dark:text-neutral-400 select-none animate-fade-in">
                <div className="flex items-center gap-2">
                  <Clock size={14} className="shrink-0 text-[#15202E] dark:text-neutral-400" />
                  <span className="font-medium text-[11.5px]">
                    Message request sent • Waiting for {otherUserProfile?.fullName || "recipient"} to accept
                  </span>
                </div>
              </div>
            )}

            {/* Incoming Message Request Preview Notice */}
            {activeChat && isPendingMessageRequestForUser(activeChat, currentUserId) && (
              <div className="flex-none bg-[#F7F9FC] dark:bg-[#222320] border-b border-[#E2E8F0] dark:border-neutral-800 px-4 py-2 flex items-center justify-between text-xs text-[#15202E] dark:text-neutral-200 select-none animate-fade-in">
                <div className="flex items-center gap-2">
                  <Inbox size={14} className="shrink-0 text-[#A88348] dark:text-neutral-400" />
                  <span className="font-medium text-[11px]">
                    Message request • Previewing conversation from {otherUserProfile?.fullName || "User"}
                  </span>
                </div>
              </div>
            )}

            {/* Main Chat Stage with Full-Height Fixed Wallpaper Layer */}
            <div className="relative flex-1 min-h-0 flex flex-col w-full overflow-hidden">
              {/* Fixed Wallpaper Background (SwapSkill Warm Ivory default) */}
              <div 
                className="absolute inset-0 w-full h-full pointer-events-none select-none bg-[#F7F9FC] dark:bg-[#1B4370]"
                style={{ 
                  backgroundImage: activeWallpaperPreset?.id !== "default" && activeWallpaperPreset?.imageUrl
                    ? `linear-gradient(rgba(13, 13, 16, ${wallpaperDim}), rgba(13, 13, 16, ${wallpaperDim})), url("${activeWallpaperPreset.imageUrl}")`
                    : (activeWallpaperPreset?.id !== "default"
                        ? activeWallpaperPreset?.patternSvg
                        : `url("data:image/svg+xml,%3Csvg width='120' height='120' viewBox='0 0 120 120' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%238E887E' stroke-width='1.1' stroke-opacity='0.14' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 25h16a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4h-8l-5 4v-4h-3a4 4 0 0 1-4-4v-8a4 4 0 0 1 4-4z'/%3E%3Cpath d='M75 20l25 8-12 12-13-20zm13 8l-8 7'/%3E%3Cpath d='M20 75a6 6 0 0 0 6 6h12a6 6 0 0 0 6-6v-12h-24v12zm18-6a3 3 0 0 1 3-3h1a3 3 0 0 1 3 3v2a3 3 0 0 1-3 3h-1a3 3 0 0 1-3-3z'/%3E%3Cpath d='M85 70a6 6 0 0 0-8.5 0l-.5.5-.5-.5a6 6 0 0 0-8.5 8.5l9 9 9-9a6 6 0 0 0 0-8.5z'/%3E%3Cpath d='M55 45l3 7 7 3-7 3-3 7-3-7-7-3 7-3z'/%3E%3Ccircle cx='60' cy='95' r='4'/%3E%3Cpath d='M64 95v-10h6'/%3E%3Cpath d='M10 100h15v10h-15z'/%3E%3C/g%3E%3C/svg%3E")`),
                  backgroundColor: activeWallpaperPreset?.id !== "default" && activeWallpaperPreset?.backgroundColor !== "transparent" ? activeWallpaperPreset?.backgroundColor : undefined,
                  backgroundRepeat: activeWallpaperPreset?.id !== "default" ? (activeWallpaperPreset?.backgroundRepeat || (activeWallpaperPreset?.imageUrl ? "no-repeat" : "repeat")) : "repeat",
                  backgroundSize: activeWallpaperPreset?.id !== "default" ? (activeWallpaperPreset?.backgroundSize || (activeWallpaperPreset?.imageUrl ? "cover" : undefined)) : "120px 120px",
                  backgroundPosition: activeWallpaperPreset?.backgroundPosition || "center",
                  filter: wallpaperBlur ? "blur(3px)" : "none",
                }}
              />

              {/* Scrollable Messages Panel */}
              <div 
                ref={chatScrollContainerRef}
                onScroll={handleScroll}
                onTouchStart={() => {
                  userInteractingRef.current = true;
                  chatAnchorLockUntilRef.current = 0;
                  if (interactionTimerRef.current) clearTimeout(interactionTimerRef.current);
                }}
                onTouchEnd={() => {
                  if (interactionTimerRef.current) clearTimeout(interactionTimerRef.current);
                  interactionTimerRef.current = setTimeout(() => {
                    userInteractingRef.current = false;
                  }, 400);
                }}
                onWheel={() => {
                  userInteractingRef.current = true;
                  chatAnchorLockUntilRef.current = 0;
                  if (interactionTimerRef.current) clearTimeout(interactionTimerRef.current);
                  interactionTimerRef.current = setTimeout(() => {
                    userInteractingRef.current = false;
                  }, 400);
                }}
                style={{ 
                  overflowAnchor: "none",
                }}
                className="relative z-10 flex-1 overflow-y-auto min-h-0 px-3.5 pt-2 pb-4 flex flex-col bg-transparent w-full max-w-full overflow-x-hidden overscroll-y-contain transition-colors duration-300"
              >
              <div ref={messagesContentRef} className="w-full flex flex-col mt-auto">
              <LoadingTransition isLoading={showMsgSkeleton && messages.length === 0} type="chat-messages" count={4}>
                {messages.length === 0 ? (
                  (effectiveChat?._isUnsavedStub || (hasConfirmedServerSnap && !loadingMessages)) ? (
                    <div className="flex-1 flex flex-col items-center justify-center p-6 text-center max-w-sm mx-auto select-none my-auto">
                      {/* Refined Minimal Illustration */}
                      <div className="relative mb-4 flex items-center justify-center">
                        <div className="w-16 h-16 rounded-2xl bg-white dark:bg-[#1B4370] border border-[#E2E8F0] dark:border-neutral-800 flex items-center justify-center shadow-sm relative">
                          <MessageSquare size={26} className="text-[#15202E] dark:text-[#CBD5E1]" strokeWidth={1.8} />
                        </div>
                      </div>

                      <h3 className="font-display text-[15px] font-semibold text-[#15202E] dark:text-theme-text">
                        Start a conversation with {otherUserProfile?.fullName?.split(" ")[0] || "your partner"}
                      </h3>
                      <p className="text-xs text-[#526275] dark:text-theme-secondary mt-1 leading-relaxed max-w-[260px]">
                        Break the ice and collaborate on skill exchange sessions.
                      </p>

                      {/* Suggested Starter Messages */}
                      <div className="w-full flex flex-col gap-2 mt-5">
                        {[
                          "Hi! I'm interested in your skill",
                          "When would you like to start?",
                          "Tell me more about what you want to learn"
                        ].map((starterText) => (
                          <button
                            key={starterText}
                            type="button"
                            onClick={() => {
                              setTypedMessage(starterText);
                              if (textareaRef.current) {
                                textareaRef.current.focus();
                              }
                            }}
                            className="w-full px-3.5 py-2.5 rounded-xl bg-white/95 dark:bg-theme-surface hover:bg-[#EBF1F8] dark:hover:bg-theme-border/40 border border-[#E2E8F0] dark:border-theme-border/70 hover:border-[#1B4370]/40 dark:hover:border-[#FFFFFF]/50 text-xs text-[#15202E] dark:text-theme-text text-left transition-all duration-150 flex items-center justify-between group cursor-pointer shadow-2xs"
                          >
                            <span className="truncate">{starterText}</span>
                            <Send size={11} className="opacity-0 group-hover:opacity-100 text-[#15202E] dark:text-[#CBD5E1] transition-opacity shrink-0 ml-2" />
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="flex-1 flex flex-col items-center justify-center p-6 min-h-[160px] select-none my-auto">
                      {isConnectingMessages ? (
                        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium border bg-white/80 dark:bg-theme-surface/80 text-theme-secondary border-theme-border/60 backdrop-blur-md">
                          <Loader2 size={13} className="animate-spin" />
                          <span>Connecting...</span>
                        </div>
                      ) : null}
                    </div>
                  )
              ) : chatMessagesFiltered.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-theme-secondary">
                  <Lock className="w-8 h-8 text-theme-border mb-2" />
                  <p className="text-xs font-semibold">End-to-End Secure Conversation</p>
                  <p className="text-[10px] text-theme-secondary/70 mt-1 max-w-xs">All exchanges are cryptographically restricted to peer participants. No other users can query this feed.</p>
                </div>
              ) : (
                <>
                  {hasOlderMessages && (
                    <div className="flex justify-center py-2">
                      <button
                        type="button"
                        disabled={loadingOlderMessages}
                        onClick={loadOlderMessages}
                        style={{
                          background: "var(--chat-date-bg)",
                          color: "var(--chat-date-text)",
                          borderColor: "var(--chat-date-border)",
                        }}
                        className="px-3.5 py-1.5 rounded-full text-[11px] font-medium border backdrop-blur-md hover:opacity-90 disabled:opacity-60 transition shadow-2xs cursor-pointer flex items-center gap-1.5"
                      >
                        {loadingOlderMessages && <Loader2 className="w-3 h-3 animate-spin" />}
                        <span>{loadingOlderMessages ? "Loading..." : "Load earlier messages"}</span>
                      </button>
                    </div>
                  )}
                  {chatMessagesFiltered.map((m, index) => {
                  const isSelf = m.senderId === currentUserId;
                  const isDeleted = isMessageDeleted(m);
                  const isCallLog = !isDeleted && isCallLogMessage(m);
                  const isSelected = selectedMsgIds.has(m.id);
                  const isSwiping = swipingMsgId === m.id;
                  const isHighlighted = highlightedMsgId === m.id;
                  const showReactionsPalette = selectedMsgId === m.id;

                  const stableKey = m.clientMsgId || m.id;
                  const msgTimeMs = getMessageTimeMs(m);
                  const prevMsg = index > 0 ? chatMessagesFiltered[index - 1] : null;
                  const prevTimeMs = prevMsg ? getMessageTimeMs(prevMsg) : 0;
                  const dateLabel = formatChatDateDivider(msgTimeMs);
                  const prevDateLabel = prevMsg ? formatChatDateDivider(prevTimeMs) : "";
                  const showDateDivider = Boolean(dateLabel && dateLabel !== prevDateLabel);

                  const prevIsCallLog = prevMsg ? !isMessageDeleted(prevMsg) && isCallLogMessage(prevMsg) : false;
                  const isSameSender = !showDateDivider && !isCallLog && !prevIsCallLog && prevMsg ? prevMsg.senderId === m.senderId : false;
                  const marginClass = isCallLog ? "my-2" : showDateDivider ? "mt-1" : isSameSender ? "mt-[2px]" : "mt-2.5";

                  const isNewlyArrived =
                    Boolean(m._optimisticPending) ||
                    (
                      !isFirstLoadRef.current &&
                      seenRenderedMsgKeysRef.current.size > 0 &&
                      !seenRenderedMsgKeysRef.current.has(stableKey) &&
                      msgTimeMs >= chatOpenedAtRef.current - 500
                    );

                  return (
                    <MemoizedMessageRow
                      key={stableKey}
                      msg={m}
                      currentUserId={currentUserId}
                      otherUserId={otherUserId || activeChat?.otherUserId || ""}
                      otherUserName={otherUserProfile?.fullName || "Contact"}
                      currentUserProfile={currentUserProfile || null}
                      otherUserProfile={otherUserProfile || null}
                      participantIds={activeChat?.participantIds || EMPTY_PARTICIPANTS}
                      isSelf={isSelf}
                      isDeleted={isDeleted}
                      isCallLog={isCallLog}
                      isSameSender={isSameSender}
                      showDateDivider={showDateDivider}
                      dateLabel={dateLabel}
                      marginClass={marginClass}
                      isSelected={isSelected}
                      selectionMode={selectedMsgIds.size > 0}
                      isHighlighted={isHighlighted}
                      isSwiping={isSwiping}
                      swipeOffset={isSwiping ? swipeOffset : 0}
                      showReactionsPalette={showReactionsPalette}
                      activeReactionEmoji={activeReactionInfo?.msgId === m.id ? activeReactionInfo.emoji : null}
                      downloadingKey={downloadingKey}
                      downloadedKey={downloadedKey}
                      isNewlyArrived={isNewlyArrived}
                      isLocallyConfirmedSent={confirmedLocalSentIdsRef.current.has(stableKey)}
                      hasOnStartCall={Boolean(onStartCall && canCallActiveChat)}
                      actionsRef={rowActionsRef}
                    />
                  );
                })}
                </>
              )}
              </LoadingTransition>

              {/* Inline Typing Indicator at message tail (inside feed so it never shifts wallpaper or resizes stage) */}
              <AnimatePresence>
                {otherUserTyping && (
                  <motion.div 
                    key="bottom-typing-indicator"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 4 }}
                    transition={{ duration: 0.16, ease: "easeOut" }}
                    className="pt-2 pb-1 flex items-center bg-transparent select-none"
                  >
                    <div
                      style={{
                        background: "var(--chat-typing-bg)",
                        borderColor: "var(--chat-surface-border)",
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full backdrop-blur-md border shadow-xs transition-colors duration-300"
                    >
                      <div className="flex gap-1 items-center h-3 shrink-0">
                        <motion.span 
                          animate={{ y: [0, -3, 0], opacity: [0.4, 1, 0.4] }}
                          transition={{ duration: 0.6, repeat: Infinity, delay: 0, ease: "easeInOut" }}
                          style={{ backgroundColor: "var(--chat-typing-text)" }}
                          className="w-1.5 h-1.5 rounded-full" 
                        />
                        <motion.span 
                          animate={{ y: [0, -3, 0], opacity: [0.4, 1, 0.4] }}
                          transition={{ duration: 0.6, repeat: Infinity, delay: 0.15, ease: "easeInOut" }}
                          style={{ backgroundColor: "var(--chat-typing-text)" }}
                          className="w-1.5 h-1.5 rounded-full" 
                        />
                        <motion.span 
                          animate={{ y: [0, -3, 0], opacity: [0.4, 1, 0.4] }}
                          transition={{ duration: 0.6, repeat: Infinity, delay: 0.3, ease: "easeInOut" }}
                          style={{ backgroundColor: "var(--chat-typing-text)" }}
                          className="w-1.5 h-1.5 rounded-full" 
                        />
                      </div>
                      <span
                        style={{ color: "var(--chat-typing-text)" }}
                        className="text-[11px] font-medium lowercase italic tracking-tight"
                      >
                        typing...
                      </span>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              <div ref={messagesEndRef} className="h-px w-full shrink-0 pointer-events-none opacity-0" aria-hidden="true" style={{ overflowAnchor: "none" }} />
              </div>
            </div>

            {/* In-app Reply banner preview (Floats cleanly over wallpaper above input pill) */}
            {replyToMessage && (
              <div
                style={{
                  background: "var(--chat-surface-elevated)",
                  borderColor: "var(--chat-surface-border)",
                  color: "var(--chat-surface-text)",
                }}
                className="relative z-20 flex-none h-10 min-h-[40px] max-h-[40px] mx-2 mb-1 px-3 rounded-2xl border backdrop-blur-md shadow-sm flex items-center justify-between gap-3 shrink-0 select-none overflow-hidden transition-colors duration-200"
              >
                <div className="flex items-center gap-1.5 text-xs min-w-0 flex-1 overflow-hidden">
                  <Reply size={13} style={{ color: "var(--chat-accent)" }} className="shrink-0" />
                  <span style={{ color: "var(--chat-accent)" }} className="shrink-0 font-semibold uppercase text-[10.5px] tracking-wide">
                    Replying:
                  </span>
                  <p className="truncate font-normal text-[11.5px] min-w-0">"{replyToMessage.text || "[Attachment]"}"</p>
                </div>
                <button 
                  onClick={() => setReplyToMessage(null)}
                  style={{ color: "var(--chat-surface-subtext)" }}
                  className="p-1 hover:bg-[var(--chat-composer-icon-hover)] rounded-lg transition cursor-pointer shrink-0"
                  aria-label="Cancel reply"
                >
                  <X size={14} />
                </button>
              </div>
            )}

            {/* In-app Edits banner preview */}
            {editingMessage && (
              <div
                style={{
                  background: "var(--chat-surface-elevated)",
                  borderColor: "var(--chat-surface-border)",
                  color: "var(--chat-surface-text)",
                }}
                className="relative z-20 flex-none h-10 min-h-[40px] max-h-[40px] mx-2 mb-1 px-3 rounded-2xl border backdrop-blur-md shadow-sm flex items-center justify-between gap-3 shrink-0 select-none overflow-hidden transition-colors duration-200"
              >
                <div className="flex items-center gap-1.5 text-xs min-w-0 flex-1 overflow-hidden">
                  <Edit3 size={13} style={{ color: "var(--chat-accent)" }} className="shrink-0" />
                  <span style={{ color: "var(--chat-accent)" }} className="shrink-0 font-semibold uppercase text-[10.5px] tracking-wide">
                    Editing:
                  </span>
                  <p className="truncate font-normal text-[11.5px] min-w-0">"{editingMessage.text}"</p>
                </div>
                <button 
                  onClick={() => {
                    setEditingMessage(null);
                    setTypedMessage("");
                    if (typingTimeoutRef.current) {
                      clearTimeout(typingTimeoutRef.current);
                      typingTimeoutRef.current = null;
                    }
                    if (isTypingRef.current) {
                      isTypingRef.current = false;
                      setIsTyping(false);
                      updateTypingStatus(false);
                    }
                    if (textareaRef.current) {
                      textareaRef.current.style.height = "auto";
                    }
                  }}
                  style={{ color: "var(--chat-surface-subtext)" }}
                  className="p-1 hover:bg-[var(--chat-composer-icon-hover)] rounded-lg transition cursor-pointer"
                >
                  <X size={13} />
                </button>
              </div>
            )}

            {/* Media Upload Loading overlay bar */}
            {Object.keys(uploadProgress).map((key) => {
              const pct = Math.min(100, Math.max(8, uploadProgress[key] ?? 10));
              return (
                <div
                  key={key}
                  style={{
                    background: "var(--chat-surface-elevated)",
                    borderColor: "var(--chat-surface-border)",
                    color: "var(--chat-surface-text)",
                  }}
                  className="relative z-20 flex-none mx-2 mb-1.5 px-4 py-2.5 rounded-2xl border backdrop-blur-md shadow-sm text-xs flex items-center justify-between gap-3 select-none"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="relative flex items-center justify-center">
                      <Loader2 size={16} style={{ color: "var(--chat-accent)" }} className="animate-spin" />
                    </div>
                    <span className="font-semibold tracking-tight">
                      {key === "video" ? "Sending video..." : "Uploading..."} {pct}%
                    </span>
                  </div>
                  <div className="w-24 h-1.5 bg-black/10 dark:bg-white/10 rounded-full overflow-hidden relative">
                    <div
                      className="h-full rounded-full transition-all duration-200"
                      style={{ width: `${pct}%`, backgroundColor: "var(--chat-accent)" }}
                    />
                  </div>
                </div>
              );
            })}

            {/* Live voice recording active mic bar */}
            {isRecording && (
              <div
                style={{
                  paddingBottom: isKeyboardOpen || showEmojiPicker ? "6px" : "max(env(safe-area-inset-bottom, 0px), 8px)"
                }}
                className="relative z-20 flex-none shrink-0 w-full min-h-[54px] pt-1.5 px-2 sm:px-3 bg-transparent flex items-end gap-1.5 sm:gap-2 select-none"
              >
                <div
                  style={{
                    background: "var(--chat-composer-bg)",
                    borderColor: "var(--chat-composer-border)",
                    boxShadow: "var(--chat-composer-shadow)",
                  }}
                  className="flex-1 min-w-0 h-[46px] backdrop-blur-md border rounded-[26px] px-1.5 flex items-center gap-2 transition-colors duration-200"
                >
                  {/* Discard Recording */}
                  <button
                    type="button"
                    onClick={cancelRecording}
                    style={{ color: "var(--chat-composer-icon)" }}
                    className="w-8 h-8 rounded-full hover:bg-rose-500/10 hover:text-rose-500 transition-colors cursor-pointer flex items-center justify-center shrink-0"
                    title="Discard Recording"
                    aria-label="Discard Recording"
                  >
                    <Trash2 size={17} />
                  </button>

                  {/* Live Indicator & Tabular Timer */}
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      style={!isPaused ? undefined : { backgroundColor: "var(--chat-composer-icon-active)" }}
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        isPaused ? "opacity-60" : "bg-rose-500 animate-pulse"
                      }`}
                    />
                    <span
                      style={{ color: "var(--chat-composer-text)" }}
                      className="text-[13px] font-semibold tabular-nums tracking-tight min-w-[34px]"
                    >
                      {Math.floor(recordingDuration / 60)}:{("0" + (recordingDuration % 60)).slice(-2)}
                    </span>
                  </div>

                  {/* Symmetric Studio Equalizer Track */}
                  <div className="flex-1 min-w-0 h-7 flex items-center justify-center gap-[2.5px] px-1 overflow-hidden">
                    {(voiceWaves.length === 24 ? voiceWaves : Array.from({ length: 24 }, (_, idx) => voiceWaves[idx] ?? 16)).map((h, idx) => (
                      <div
                        key={idx}
                        style={{
                          height: `${Math.max(18, Math.min(100, isPaused ? Math.min(h, 36) : h))}%`,
                          backgroundColor: isPaused ? "var(--chat-composer-placeholder)" : "var(--chat-composer-icon-active)",
                          opacity: isPaused ? 0.35 : 1,
                        }}
                        className="w-[2.5px] rounded-full transition-[height,background-color] duration-100"
                      />
                    ))}
                    {isPaused && (
                      <span
                        style={{ color: "var(--chat-composer-placeholder)" }}
                        className="ml-1.5 text-[11px] font-medium shrink-0"
                      >
                        Paused
                      </span>
                    )}
                  </div>

                  {/* Pause / Resume Toggle */}
                  <button
                    type="button"
                    onClick={isPaused ? resumeRecording : pauseRecording}
                    style={{ color: "var(--chat-composer-text)" }}
                    className="w-8 h-8 rounded-full hover:bg-[var(--chat-composer-icon-hover)] transition-colors cursor-pointer flex items-center justify-center shrink-0"
                    title={isPaused ? "Resume Recording" : "Pause Recording"}
                    aria-label={isPaused ? "Resume Recording" : "Pause Recording"}
                  >
                    {isPaused ? <Mic size={16} style={{ color: "var(--chat-composer-icon-active)" }} /> : <Pause size={15} />}
                  </button>

                  {/* Stop & Preview Draft */}
                  <button
                    type="button"
                    onClick={stopRecordingAndPreview}
                    style={{
                      background: "var(--chat-composer-icon-hover)",
                      color: "var(--chat-composer-icon-active)",
                    }}
                    className="w-8 h-8 rounded-full hover:opacity-90 transition-colors cursor-pointer flex items-center justify-center shrink-0"
                    title="Stop & Preview"
                    aria-label="Stop & Preview"
                  >
                    <Square size={11} className="fill-current" />
                  </button>
                </div>

                {/* Primary Dynamic Send Button */}
                <button
                  type="button"
                  onClick={sendRecordingNow}
                  style={{
                    backgroundColor: "var(--chat-send-bg)",
                    color: "var(--chat-send-text)",
                    borderColor: "var(--chat-send-border)",
                  }}
                  className="w-[46px] h-[46px] rounded-full border flex items-center justify-center cursor-pointer shadow-[0_3px_10px_rgba(13,13,15,0.22)] hover:opacity-95 active:scale-95 transition-all shrink-0"
                  title="Send Voice Note"
                  aria-label="Send Voice Note"
                >
                  <Send size={18} className="ml-0.5" />
                </button>
              </div>
            )}

            {/* Draft voice preview player bar */}
            {previewAudioUrl && !isRecording && !isUploadingVoice && (
              <div
                style={{
                  paddingBottom: isKeyboardOpen || showEmojiPicker ? "6px" : "max(env(safe-area-inset-bottom, 0px), 8px)"
                }}
                className="relative z-20 flex-none shrink-0 w-full min-h-[54px] pt-1.5 px-2 sm:px-3 bg-transparent flex items-end gap-1.5 sm:gap-2 select-none"
              >
                {(() => {
                  const totalSecs =
                    Number.isFinite(draftDuration) && draftDuration > 0
                      ? draftDuration
                      : Math.max(1, recordingDuration);
                  const progressPct = Math.max(0, Math.min(1, draftCurrentTime / totalSecs));
                  const bars =
                    voiceWaves.length > 0
                      ? voiceWaves.slice(-24)
                      : Array.from({ length: 24 }, (_, idx) => 28 + ((idx * 17) % 52));
                  return (
                    <div
                      style={{
                        background: "var(--chat-composer-bg)",
                        borderColor: "var(--chat-composer-border)",
                        boxShadow: "var(--chat-composer-shadow)",
                      }}
                      className="flex-1 min-w-0 h-[46px] backdrop-blur-md border rounded-[26px] px-1.5 flex items-center gap-2 transition-colors duration-200"
                    >
                      {/* Discard Draft */}
                      <button
                        type="button"
                        onClick={discardDraftRecording}
                        style={{ color: "var(--chat-composer-icon)" }}
                        className="w-8 h-8 rounded-full hover:bg-rose-500/10 hover:text-rose-500 transition-colors cursor-pointer flex items-center justify-center shrink-0"
                        title="Discard Voice Note"
                        aria-label="Discard Voice Note"
                      >
                        <Trash2 size={17} />
                      </button>

                      {/* Play / Pause Draft */}
                      <button
                        type="button"
                        onClick={togglePlayDraft}
                        style={{
                          backgroundColor: "var(--chat-send-bg)",
                          color: "var(--chat-send-text)",
                        }}
                        className="w-8 h-8 rounded-full flex items-center justify-center hover:opacity-95 transition shrink-0 cursor-pointer"
                        title={draftIsPlaying ? "Pause Preview" : "Play Preview"}
                        aria-label={draftIsPlaying ? "Pause Preview" : "Play Preview"}
                      >
                        {draftIsPlaying ? <Pause size={13} /> : <Play size={13} className="ml-0.5" />}
                      </button>

                      {/* Interactive Waveform Progress Track */}
                      <div
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          if (rect.width > 0) {
                            seekDraftAudio((e.clientX - rect.left) / rect.width);
                          }
                        }}
                        role="slider"
                        aria-label="Voice preview progress"
                        aria-valuemin={0}
                        aria-valuemax={Math.round(totalSecs)}
                        aria-valuenow={Math.round(draftCurrentTime)}
                        className="flex-1 min-w-0 h-7 flex items-center justify-between gap-[2.5px] px-1 cursor-pointer"
                      >
                        {bars.map((h, idx) => {
                          const barPos = (idx + 0.5) / bars.length;
                          const isPlayed = barPos <= progressPct;
                          return (
                            <div
                              key={idx}
                              style={{
                                height: `${Math.max(20, Math.min(95, h))}%`,
                                backgroundColor: isPlayed ? "var(--chat-composer-icon-active)" : "var(--chat-composer-placeholder)",
                                opacity: isPlayed ? 1 : 0.35,
                              }}
                              className="flex-1 max-w-[3px] rounded-full transition-colors duration-100"
                            />
                          );
                        })}
                      </div>

                      {/* Tabular Time Display */}
                      <span
                        style={{ color: "var(--chat-composer-placeholder)" }}
                        className="text-[11.5px] font-semibold tabular-nums pr-2 shrink-0"
                      >
                        {draftIsPlaying || draftCurrentTime > 0
                          ? `${Math.floor(draftCurrentTime / 60)}:${("0" + Math.floor(draftCurrentTime % 60)).slice(-2)}`
                          : `${Math.floor(totalSecs / 60)}:${("0" + Math.floor(totalSecs % 60)).slice(-2)}`}
                      </span>
                    </div>
                  );
                })()}

                {/* Primary Dynamic Send Button */}
                <button
                  type="button"
                  onClick={sendDraftRecording}
                  disabled={isUploadingVoice}
                  style={{
                    backgroundColor: "var(--chat-send-bg)",
                    color: "var(--chat-send-text)",
                    borderColor: "var(--chat-send-border)",
                  }}
                  className="w-[46px] h-[46px] rounded-full border flex items-center justify-center cursor-pointer shadow-[0_3px_10px_rgba(13,13,15,0.22)] hover:opacity-95 active:scale-95 transition-all shrink-0 disabled:opacity-50"
                  title="Send Voice Note"
                  aria-label="Send Voice Note"
                >
                  <Send size={18} className="ml-0.5" />
                </button>
              </div>
            )}

            {/* Voice upload progress bar */}
            {isUploadingVoice && (
              <div
                style={{
                  paddingBottom: isKeyboardOpen || showEmojiPicker ? "6px" : "max(env(safe-area-inset-bottom, 0px), 8px)"
                }}
                className="relative z-20 flex-none shrink-0 w-full min-h-[54px] pt-1.5 px-2 sm:px-3 bg-transparent flex items-end gap-1.5 sm:gap-2 select-none"
              >
                <div
                  style={{
                    background: "var(--chat-composer-bg)",
                    borderColor: "var(--chat-composer-border)",
                    boxShadow: "var(--chat-composer-shadow)",
                    color: "var(--chat-composer-text)",
                  }}
                  className="flex-1 min-w-0 h-[46px] backdrop-blur-md border rounded-[26px] px-4 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5">
                    <Loader2 size={16} style={{ color: "var(--chat-accent)" }} className="animate-spin" />
                    <span className="text-xs font-semibold tracking-tight">
                      Sending voice note...
                    </span>
                  </div>
                  <div className="w-24 h-1.5 bg-black/10 dark:bg-white/10 rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-200"
                      style={{
                        width: `${Math.max(25, uploadProgress["voice_notes"] ?? 45)}%`,
                        backgroundColor: "var(--chat-accent)",
                      }}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* INPUT CONTROLS FOOTER OR REQUEST DECISION BAR */}
            {!isRecording && !previewAudioUrl && !isUploadingVoice && (
              isOtherUserDeleted ? (
                <div className="relative z-20 flex-none min-h-[52px] px-4 py-2.5 mx-2 mb-2 rounded-2xl border border-[#E2E8F0] dark:border-neutral-800 bg-[#F7F9FC]/95 dark:bg-[#222320]/95 flex items-center justify-center text-center text-xs font-medium text-[#526275] dark:text-neutral-300 select-none shadow-xs">
                  <Lock size={13} className="mr-2 text-[#7B8A9C] shrink-0" />
                  This account has been deleted. Messaging and calling are disabled.
                </div>
              ) : otherUserId && (blockedUsers.includes(otherUserId) || blockedByUsers.includes(otherUserId)) ? (
                <div className="relative z-20 flex-none h-[52px] mx-2 mb-2 rounded-2xl border border-[#EED6D5] bg-[#FBF3F2]/95 dark:bg-[#18181D]/95 flex items-center justify-center text-center text-[10px] font-bold text-[#B43C3A] select-none font-mono tracking-widest uppercase shadow-xs">
                  <Lock size={12} className="mr-1.5 text-[#B43C3A] shrink-0" />
                  Messaging is restricted due to active block state
                </div>
              ) : isActiveChatDeclined ? (
                <div className="relative z-20 flex-none min-h-[52px] px-4 py-2.5 mx-2 mb-2 rounded-2xl border border-[#E2E8F0] dark:border-neutral-800 bg-[#F7F9FC]/95 dark:bg-[#222320]/95 flex items-center justify-center text-center text-xs font-medium text-[#526275] dark:text-neutral-300 select-none shadow-xs">
                  <Lock size={13} className="mr-2 text-[#7B8A9C] shrink-0" />
                  Message request declined — further messaging and calls are disabled.
                </div>
              ) : effectiveChat && isPendingMessageRequestForUser(effectiveChat, currentUserId) ? (
                /* REQUEST DECISION FOOTER */
                <div className="relative z-20 flex-none p-4 mx-2 mb-2 rounded-2xl border border-[#E2E8F0] dark:border-neutral-800 bg-[#FFFFFF]/95 dark:bg-[#222320]/95 backdrop-blur-md shadow-lg select-none">
                  <div className="text-center mb-3">
                    <p className="text-xs font-semibold text-[#15202E] dark:text-white">
                      Message request from {otherUserProfile?.fullName || "this user"}
                    </p>
                    <p className="text-[11px] text-[#526275] dark:text-neutral-400 mt-0.5 max-w-sm mx-auto leading-normal">
                      Accept to move this chat to your inbox. They won&apos;t know you&apos;ve seen their message until you accept.
                    </p>
                  </div>
                  <div className="flex items-center justify-center gap-2.5 max-w-sm mx-auto">
                    {/* Block */}
                    <button
                      onClick={() => handleOpenBlockModal("block")}
                      className="flex-1 ss-btn ss-btn-destructive-soft ss-btn-sm"
                    >
                      <Ban size={13} />
                      <span>Block</span>
                    </button>
                    {/* Delete */}
                    <button
                      onClick={() => effectiveChat?.id && handleDeleteRequest(effectiveChat.id)}
                      className="flex-1 ss-btn ss-btn-secondary ss-btn-sm"
                    >
                      <Trash2 size={13} />
                      <span>Delete</span>
                    </button>
                    {/* Accept */}
                    <button
                      onClick={() => effectiveChat?.id && handleAcceptRequest(effectiveChat.id)}
                      className="flex-1 ss-btn ss-btn-primary ss-btn-sm"
                    >
                      <Check size={14} />
                      <span>Accept</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div 
                  style={{
                    paddingBottom: isKeyboardOpen || showEmojiPicker ? "6px" : "max(env(safe-area-inset-bottom, 0px), 8px)"
                  }}
                  className="relative z-20 flex-none shrink-0 w-full min-h-[54px] pt-1.5 px-2 sm:px-3 bg-transparent flex items-end gap-1.5 sm:gap-2 select-none"
                >

                  {/* Luxury Floating Pill Input Bar (Wallpaper visible all around it) */}
                  <div
                    style={{
                      background: "var(--chat-composer-bg)",
                      borderColor: "var(--chat-composer-border)",
                      boxShadow: "var(--chat-composer-shadow)",
                    }}
                    className="flex-1 min-w-0 relative flex items-end min-h-[46px] backdrop-blur-md border focus-within:border-[var(--chat-composer-focus-border)] rounded-[26px] px-2 py-1 transition-colors duration-200"
                  >
                    
                    {/* Real-time Mention Autocomplete Suggestions Popup */}
                    <AnimatePresence>
                      {showMentionSuggestions && mentionSuggestions.length > 0 && (
                        <motion.div
                          initial={{ opacity: 0, y: 6, scale: 0.98 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: 6, scale: 0.98 }}
                          transition={{ duration: 0.15 }}
                          style={{
                            background: "var(--chat-surface-elevated)",
                            borderColor: "var(--chat-surface-border)",
                            color: "var(--chat-surface-text)",
                          }}
                          className="absolute bottom-[calc(100%+8px)] left-0 right-0 z-50 backdrop-blur-xl border shadow-2xl rounded-2xl overflow-hidden max-h-56 flex flex-col"
                        >
                          <div
                            style={{
                              borderColor: "var(--chat-divider)",
                              color: "var(--chat-surface-subtext)",
                            }}
                            className="px-3 py-1.5 border-b flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider"
                          >
                            <span>Tag Member</span>
                            <span className="text-[10px] lowercase opacity-75 font-normal">Tap or Enter</span>
                          </div>
                          <div className="overflow-y-auto divide-y divide-[var(--chat-divider)] scrollbar-none py-1">
                            {mentionSuggestions.map((user, idx) => {
                              const isSelected = idx === selectedMentionIndex;
                              const displayHandle = user.username || user.fullName?.replace(/\s+/g, "").toLowerCase() || "user";
                              return (
                                <button
                                  key={user.uid || idx}
                                  type="button"
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    handleSelectMention(user);
                                  }}
                                  style={
                                    isSelected
                                      ? { background: "var(--chat-accent-soft)", color: "var(--chat-surface-text)" }
                                      : { color: "var(--chat-surface-text)" }
                                  }
                                  className="w-full px-3 py-2 flex items-center gap-2.5 text-left transition-colors cursor-pointer hover:bg-[var(--chat-composer-icon-hover)]"
                                >
                                  <UserAvatar
                                    user={user as any}
                                    userId={(user as any).uid || (user as any).id}
                                    name={user.fullName || user.username}
                                    className="w-8 h-8 shrink-0 border border-[var(--chat-surface-border)]"
                                  />
                                  <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-1.5">
                                      <span className="text-[13px] font-semibold truncate">
                                        {user.fullName || "Community Member"}
                                      </span>
                                      {user.isVerified && (
                                        <span className="text-[#15202E] text-xs">●</span>
                                      )}
                                    </div>
                                    <div
                                      style={{ color: "var(--chat-accent)" }}
                                      className="text-[12px] font-medium truncate"
                                    >
                                      @{displayHandle}
                                    </div>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    {/* WhatsApp Emoji <-> System Keyboard Toggle */}
                    <div className="flex items-center shrink-0">
                      <button 
                        type="button"
                        id="btn-chat-toggle-emoji"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          viewportTransitionUntilRef.current = Date.now() + 500;
                          if (showEmojiPicker) {
                            setShowEmojiPicker(false);
                            setTimeout(() => {
                              textareaRef.current?.focus();
                            }, 20);
                          } else {
                            if (textareaRef.current) {
                              emojiCursorPosRef.current = textareaRef.current.selectionStart ?? typedMessage.length;
                              textareaRef.current.blur();
                            }
                            setShowEmojiPicker(true);
                          }
                        }}
                        style={{ color: showEmojiPicker ? "var(--chat-composer-icon-active)" : "var(--chat-composer-icon)" }}
                        className="w-9 h-9 rounded-full hover:bg-[var(--chat-composer-icon-hover)] hover:text-[var(--chat-composer-icon-active)] transition-colors cursor-pointer flex items-center justify-center shrink-0"
                        title={showEmojiPicker ? "Show Keyboard" : "Emojis"}
                        aria-label={showEmojiPicker ? "Show Keyboard" : "Emojis"}
                      >
                        {showEmojiPicker ? <Keyboard size={20} /> : <Smile size={20} />}
                      </button>
                    </div>

                    {/* Auto-growing Textarea */}
                    <textarea
                      ref={textareaRef}
                      rows={1}
                      placeholder={editingMessage ? "Edit message..." : "Message"}
                      value={typedMessage}
                      onChange={handleInputChange}
                      onPointerDown={() => {
                        if (showEmojiPicker) {
                          viewportTransitionUntilRef.current = Date.now() + 500;
                          setShowEmojiPicker(false);
                        }
                      }}
                      onFocus={() => {
                        if (showEmojiPicker) {
                          viewportTransitionUntilRef.current = Date.now() + 500;
                          setShowEmojiPicker(false);
                        }
                        if (window.scrollY !== 0) {
                          window.scrollTo(0, 0);
                        }
                        if (isNearBottomRef.current) {
                          viewportTransitionUntilRef.current = Date.now() + 500;
                          pinToBottomInstant();
                          requestAnimationFrame(() => {
                            if (isNearBottomRef.current) {
                              pinToBottomInstant();
                            }
                          });
                        }
                      }}
                      onKeyDown={(e) => {
                        if (showMentionSuggestions && mentionSuggestions.length > 0) {
                          if (e.key === "ArrowDown") {
                            e.preventDefault();
                            setSelectedMentionIndex((prev) => (prev + 1) % mentionSuggestions.length);
                            return;
                          }
                          if (e.key === "ArrowUp") {
                            e.preventDefault();
                            setSelectedMentionIndex((prev) => (prev - 1 + mentionSuggestions.length) % mentionSuggestions.length);
                            return;
                          }
                          if (e.key === "Enter" || e.key === "Tab") {
                            if (!e.shiftKey) {
                              e.preventDefault();
                              const targetUser = mentionSuggestions[selectedMentionIndex] || mentionSuggestions[0];
                              if (targetUser) {
                                handleSelectMention(targetUser);
                                return;
                              }
                            }
                          }
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setShowMentionSuggestions(false);
                            return;
                          }
                        }

                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          if (typedMessage.trim().length > 0) {
                            if (editingMessage) {
                              handleEditMessageSubmit();
                            } else {
                              handleSendMessage({ text: typedMessage.trim() });
                            }
                          }
                        }
                      }}
                      style={{
                        resize: "none",
                        color: "var(--chat-composer-text)",
                        caretColor: "var(--chat-composer-icon-active)",
                      }}
                      className="flex-1 min-w-0 max-h-[110px] py-1.5 px-1.5 bg-transparent outline-none text-[16px] md:text-[14.5px] placeholder:text-[var(--chat-composer-placeholder)] overflow-y-auto scrollbar-none leading-[1.35] break-words"
                    />

                    {/* Right inside pill: Gallery, Document, and One-Time Camera (collapse Gallery & Camera while typing for roomy input) */}
                    <div className="flex items-center gap-0.5 shrink-0">
                      {typedMessage.trim().length === 0 && (
                        <label 
                          style={{ color: "var(--chat-composer-icon)" }}
                          className="w-9 h-9 rounded-full hover:bg-[var(--chat-composer-icon-hover)] hover:text-[var(--chat-composer-icon-active)] transition-colors cursor-pointer flex items-center justify-center" 
                          title="Attach Image"
                          aria-label="Attach Image"
                        >
                          <ImageIcon size={18} />
                          <input type="file" accept="image/*" className="hidden" onChange={(e) => triggerMediaUpload(e, "image")} />
                        </label>
                      )}
                      
                      <label 
                        style={{ color: "var(--chat-composer-icon)" }}
                        className="w-9 h-9 rounded-full hover:bg-[var(--chat-composer-icon-hover)] hover:text-[var(--chat-composer-icon-active)] transition-colors cursor-pointer flex items-center justify-center" 
                        title="Attach Document"
                        aria-label="Attach Document"
                      >
                        <Paperclip size={18} />
                        <input 
                          type="file" 
                          accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.json,.zip,.rar,.7z,.tar,.gz,.js,.ts,.tsx,.jsx,.py,.java,.cpp,.c,.html,.css,.xml,.md,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/zip,text/*" 
                          className="hidden" 
                          onChange={(e) => triggerMediaUpload(e, "file")} 
                        />
                      </label>

                      {typedMessage.trim().length === 0 && (
                        <button 
                          type="button"
                          onClick={() => setShowInstagramCamera(true)}
                          style={{ color: "var(--chat-composer-icon)" }}
                          className="w-9 h-9 rounded-full hover:bg-[var(--chat-composer-icon-hover)] hover:text-[var(--chat-composer-icon-active)] transition-colors cursor-pointer flex items-center justify-center shrink-0" 
                          title="One-Time Photo & Video"
                          aria-label="One-Time Photo & Video"
                        >
                          <Camera size={19} />
                        </button>
                      )}
                    </div>
                  </div>
 
                  {/* Dynamic Wallpaper-Adaptive Circular Send / Mic Button */}
                  <div className="shrink-0 flex items-center justify-center">
                    {typedMessage.trim().length > 0 ? (
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          if (editingMessage) {
                            handleEditMessageSubmit();
                          } else {
                            handleSendMessage({ text: typedMessage.trim() });
                          }
                        }}
                        style={{
                          backgroundColor: "var(--chat-send-bg)",
                          color: "var(--chat-send-text)",
                          borderColor: "var(--chat-send-border)",
                        }}
                        className="w-[46px] h-[46px] rounded-full border flex items-center justify-center cursor-pointer shadow-[0_3px_10px_rgba(13,13,15,0.22)] hover:opacity-95 active:scale-95 transition-all"
                        title="Send Message"
                        aria-label="Send Message"
                      >
                        <Send size={18} className="ml-0.5" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={startRecording}
                        style={{
                          backgroundColor: "var(--chat-send-bg)",
                          color: "var(--chat-send-text)",
                          borderColor: "var(--chat-send-border)",
                        }}
                        className="w-[46px] h-[46px] rounded-full border flex items-center justify-center cursor-pointer shadow-[0_3px_10px_rgba(13,13,15,0.22)] hover:opacity-95 active:scale-95 transition-all"
                        title="Record Voice Note"
                        aria-label="Record Voice Note"
                      >
                        <Mic size={20} />
                      </button>
                    )}
                  </div>
                </div>
              )
            )}

              {/* Floating Scroll to Bottom Button (Always anchored above composer inside wallpaper stage) */}
              <AnimatePresence>
                {showScrollBottom && (
                  <motion.button
                    key="scroll-to-bottom-btn"
                    type="button"
                    initial={{ opacity: 0, scale: 0.8, y: 8 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.8, y: 8 }}
                    transition={{ duration: 0.15 }}
                    onClick={() => {
                      userInteractingRef.current = false;
                      isNearBottomRef.current = true;
                      scrollToBottom("smooth");
                      setUnreadAwayCount(0);
                      setShowScrollBottom(false);
                    }}
                    style={{
                      background: "var(--chat-scroll-btn-bg)",
                      borderColor: "var(--chat-scroll-btn-border)",
                      color: "var(--chat-scroll-btn-text)",
                    }}
                    className={`absolute right-3 bottom-18 sm:bottom-20 z-30 rounded-full backdrop-blur-md border shadow-[0_3px_10px_rgba(13,13,15,0.2)] active:scale-95 transition-all flex items-center justify-center cursor-pointer group select-none ${
                      unreadAwayCount > 0 ? "h-9 px-3 gap-1.5" : "w-9 h-9"
                    }`}
                    title="Scroll to latest messages"
                    aria-label="Scroll to bottom"
                  >
                    {unreadAwayCount > 0 && (
                      <span
                        style={{
                          backgroundColor: "var(--chat-send-bg)",
                          color: "var(--chat-send-text)",
                          borderColor: "var(--chat-send-border)",
                        }}
                        className="px-2 py-0.5 rounded-full border text-[11px] font-semibold font-sans flex items-center justify-center shadow-xs"
                      >
                        {unreadAwayCount > 99 ? "99+" : unreadAwayCount} new {unreadAwayCount === 1 ? "message" : "messages"}
                      </span>
                    )}
                    <ChevronDown size={19} className="transition-transform group-hover:translate-y-0.5" />
                  </motion.button>
                )}
              </AnimatePresence>
            </div>

            {/* Bottom-Docked WhatsApp Emoji Keyboard (Replaces System Keyboard Height Smoothly) */}
            <AnimatePresence initial={false}>
              {showEmojiPicker && (
                <React.Suspense fallback={null}>
                  <ChatEmojiPicker
                    isOpen={showEmojiPicker}
                    onSelectEmoji={handleInsertEmoji}
                    onDeleteChar={handleDeleteEmojiChar}
                    onClose={() => setShowEmojiPicker(false)}
                    dockHeight={lastKeyboardHeight}
                  />
                </React.Suspense>
              )}
            </AnimatePresence>

            {/* Fallback Keyboard Inset Spacer (Only for iOS/non-resizing overlay keyboards when emoji drawer is closed) */}
            {!showEmojiPicker && keyboardInset > 0 && (
              <div style={{ height: `${keyboardInset}px` }} className="flex-none shrink-0 w-full" />
            )}
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center select-none swapskill-ambient-canvas dark:bg-[#1B4370]">
            <div className="w-16 h-16 rounded-3xl bg-white dark:bg-neutral-900 border border-[#E2E8F0] dark:border-neutral-800 flex items-center justify-center mb-4 text-[#15202E] dark:text-[#CBD5E1] shadow-xs">
              <MessageSquare className="w-7 h-7" />
            </div>
            <h2 className="font-display text-lg font-bold tracking-tight text-[#15202E] dark:text-white">
              SwapSkill Messenger
            </h2>
            <p className="text-[13px] text-[#526275] dark:text-neutral-400 max-w-sm mt-2 leading-relaxed">
              Select a conversation to start chatting, or search a partner&apos;s name to exchange skills in real time.
            </p>
            <div className="inline-flex items-center gap-2 mt-4 px-3 py-1.5 rounded-full bg-white dark:bg-neutral-900 border border-[#E2E8F0] dark:border-neutral-800 text-[11px] font-medium text-[#526275] dark:text-neutral-400 shadow-2xs">
              <Lock size={12} className="text-[#15202E]" />
              <span>Real-time End-to-End Secure</span>
            </div>
          </div>
        )}
      </motion.div>



      {/* 4. PHOTO FULL SCREEN MODAL */}
      <AnimatePresence>
        {fullscreenImage && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setFullscreenImage(null)}
            className="fixed inset-0 bg-black/95 flex flex-col items-center justify-center p-4 z-50 cursor-zoom-out select-none"
          >
            <button 
              onClick={() => setFullscreenImage(null)}
              aria-label="Close photo"
              className="absolute top-6 right-6 ss-btn ss-btn-glass-dark ss-btn-icon !rounded-full shadow-lg"
            >
              <X size={18} />
            </button>
            <motion.div 
              initial={{ scale: 0.95, opacity: 0, y: 15 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 15 }}
              transition={{ type: "spring", stiffness: 350, damping: 25 }}
              onClick={(e) => e.stopPropagation()}
              className="max-w-4xl max-h-[75vh] overflow-hidden rounded-2xl border border-white/10 shadow-2xl"
            >
              <img
                src={fullscreenImage}
                alt="fullscreen attachment"
                draggable={false}
                onDragStart={(e) => e.preventDefault()}
                onContextMenu={(e) => e.preventDefault()}
                className="w-full h-full object-contain max-h-[75vh] select-none pointer-events-none"
                referrerPolicy="no-referrer"
              />
            </motion.div>
            <motion.div 
              initial={{ y: 10, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 10, opacity: 0 }}
              transition={{ delay: 0.05 }}
              className="mt-6 flex gap-3"
            >
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  handleDirectDownload("fullscreen_img", fullscreenImage, "attachment_image");
                }}
                disabled={downloadingKey === "fullscreen_img"}
                className="ss-btn ss-btn-glass-dark ss-btn-md shadow-lg"
              >
                {downloadingKey === "fullscreen_img" ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : downloadedKey === "fullscreen_img" ? (
                  <Check size={14} className="text-emerald-400" />
                ) : (
                  <Download size={14} />
                )}
                <span>{downloadingKey === "fullscreen_img" ? "Downloading..." : "Download Photo"}</span>
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 4B. VIDEO FULL SCREEN MODAL */}
      <AnimatePresence>
        {fullscreenVideo && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setFullscreenVideo(null)}
            className="fixed inset-0 bg-black/95 flex flex-col items-center justify-center p-4 z-50 select-none"
          >
            <button
              type="button"
              onClick={() => setFullscreenVideo(null)}
              aria-label="Close video"
              className="absolute top-6 right-6 ss-btn ss-btn-glass-dark ss-btn-icon !rounded-full shadow-lg"
            >
              <X size={18} />
            </button>
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 15 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 15 }}
              transition={{ type: "spring", stiffness: 350, damping: 25 }}
              onClick={(e) => e.stopPropagation()}
              className="max-w-4xl max-h-[78vh] overflow-hidden rounded-2xl border border-white/10 shadow-2xl bg-black"
            >
              <video
                src={getCloudinaryVideoPlaybackCandidates(fullscreenVideo)[0] || fullscreenVideo}
                poster="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
                controls
                autoPlay
                playsInline
                className="w-full h-full max-h-[78vh] object-contain"
              />
            </motion.div>
            <motion.div
              initial={{ y: 10, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 10, opacity: 0 }}
              transition={{ delay: 0.05 }}
              className="mt-5 flex gap-3"
            >
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  handleDirectDownload("fullscreen_vid", fullscreenVideo, "attachment_video.mp4");
                }}
                disabled={downloadingKey === "fullscreen_vid"}
                className="ss-btn ss-btn-glass-dark ss-btn-md shadow-lg"
              >
                {downloadingKey === "fullscreen_vid" ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : downloadedKey === "fullscreen_vid" ? (
                  <Check size={14} className="text-emerald-400" />
                ) : (
                  <Download size={14} />
                )}
                <span>{downloadingKey === "fullscreen_vid" ? "Downloading..." : "Download Video"}</span>
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 5. USER MISCONDUCT REPORT MODAL */}
      <AnimatePresence>
        {showReportModal && (
          <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 z-50">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-theme-card border border-theme-border rounded-3xl p-6 w-full max-w-md shadow-2xl relative"
            >
              <button 
                onClick={() => setShowReportModal(false)}
                aria-label="Close"
                className="absolute top-4 right-4 ss-btn ss-btn-tertiary ss-btn-icon-sm"
              >
                <X size={18} />
              </button>

              <div className="flex items-center gap-2 mb-4">
                <ShieldAlert className="text-rose-600 w-5 h-5" />
                <h3 className="font-display text-base font-bold text-theme-text">Report Platform Misconduct</h3>
              </div>

              {reportSuccess ? (
                <div className="py-8 text-center">
                  <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-green-500/10 text-green-500 mb-3">
                    <CheckCircle size={24} />
                  </div>
                  <h4 className="font-display text-sm font-semibold text-theme-text">Report Submitted Successfully</h4>
                  <p className="text-xs text-theme-secondary mt-1 max-w-xs mx-auto">Thank you for helping keep SwapSkill safe. Our trust and safety officers will review the logs within 24 hours.</p>
                </div>
              ) : (
                <form onSubmit={handleSubmitReport} className="space-y-4">
                  <div>
                    <label className="block text-[10.5px] font-semibold uppercase tracking-wider text-theme-secondary mb-1.5">Category</label>
                    <select 
                      value={reportCategory}
                      onChange={(e) => setReportCategory(e.target.value)}
                      className="w-full p-3 bg-theme-bg border border-theme-border rounded-xl text-xs outline-none focus:border-theme-accent text-theme-text"
                    >
                      <option value="Spam">Spam or unwanted solicitation</option>
                      <option value="Harassment">Abusive language or harassment</option>
                      <option value="Inappropriate Content">Inappropriate files or media</option>
                      <option value="Fraud">Suspicious or fraudulent behavior</option>
                      <option value="Other">Other misconduct</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10.5px] font-semibold uppercase tracking-wider text-theme-secondary mb-1.5">Detailed comments</label>
                    <textarea 
                      required
                      placeholder="Please provide context or specific message excerpts to help our moderators review..."
                      value={reportComments}
                      onChange={(e) => setReportComments(e.target.value)}
                      rows={4}
                      className="w-full p-3 bg-theme-bg border border-theme-border rounded-xl text-xs outline-none focus:border-theme-accent text-theme-text resize-none"
                    />
                  </div>
                  {reportError && (
                    <p className="text-xs text-red-500 font-medium">{reportError}</p>
                  )}

                  <div className="flex justify-end gap-2.5 pt-2">
                    <button 
                      type="button"
                      onClick={() => setShowReportModal(false)}
                      className="ss-btn ss-btn-secondary ss-btn-md"
                    >
                      Cancel
                    </button>
                    <button 
                      type="submit"
                      disabled={submittingReport || reportComments.trim().length === 0}
                      className="ss-btn ss-btn-destructive ss-btn-md"
                    >
                      {submittingReport ? "Submitting..." : "Submit Report"}
                    </button>
                  </div>
                </form>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 6. INSTAGRAM DIRECT ONE-TIME CAMERA MODAL */}
      {showInstagramCamera && (
        <React.Suspense fallback={null}>
          <InstagramCameraModal
            isOpen={showInstagramCamera}
            onClose={() => setShowInstagramCamera(false)}
            recipientName={otherUserProfile?.fullName || otherUserProfile?.username || "Contact"}
            onSend={handleInstagramCameraSend}
          />
        </React.Suspense>
      )}

      {/* 7. INSTAGRAM VIEW ONCE / ALLOW REPLAY FULL-SCREEN DISAPPEARING VIEWER */}
      {viewingViewOnceMessage && (
        <React.Suspense fallback={null}>
          <ViewOnceViewerModal
            isOpen={Boolean(viewingViewOnceMessage)}
            onClose={handleCloseViewOnce}
            mediaUrl={viewingViewOnceMessage.videoUrl || viewingViewOnceMessage.imageUrl || ""}
            imageUrl={viewingViewOnceMessage.imageUrl || ""}
            mediaType={
              viewingViewOnceMessage.videoUrl || viewingViewOnceMessage.mediaType === "video"
                ? "video"
                : "image"
            }
            viewMode={getEffectiveViewMode(viewingViewOnceMessage)}
            isReplay={
              getEffectiveViewMode(viewingViewOnceMessage) === "allow_replay" &&
              getEphemeralViewsForUser(viewingViewOnceMessage, currentUserId) === 1
            }
            senderName={
              viewingViewOnceMessage.senderId === currentUserId
                ? "You"
                : otherUserProfile?.fullName || otherUserProfile?.username || "Contact"
            }
            senderPhoto={
              viewingViewOnceMessage.senderId === currentUserId
                ? resolveUserAvatarUrl(currentUserProfile, { fallbackUser: auth.currentUser })
                : resolveUserAvatarUrl(otherUserProfile)
            }
            durationSeconds={7}
          />
        </React.Suspense>
      )}

      {/* Dynamic Celebration Bursts for Emoji reactions */}
      <ReactionBurstEffect 
        bursts={bursts} 
        onComplete={(id) => setBursts(prev => prev.filter(b => b.id !== id))} 
      />

      {/* Premium reactions details bottom sheet */}
      <AnimatePresence>
        {reactionsDetailMsg && (
          <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-end md:items-center justify-center z-[100] p-0 md:p-4 animate-fade-in font-sans">
            <div className="absolute inset-0" onClick={() => {
              setReactionsDetailMsg(null);
              setDetailTab("All");
            }} />

            <motion.div 
              initial={{ y: "100%", opacity: 0.5 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: "100%", opacity: 0.5 }}
              transition={{ type: "spring", damping: 25, stiffness: 350 }}
              className="relative w-full md:max-w-md bg-white dark:bg-[#1B4370] border-t md:border border-[#E2E8F0] dark:border-neutral-800 rounded-t-[24px] md:rounded-[24px] shadow-2xl overflow-hidden flex flex-col max-h-[80vh] md:max-h-[600px] z-10 text-[#15202E] dark:text-[#FFFFFF]"
            >
              <div className="flex md:hidden justify-center py-2.5 shrink-0">
                <div className="w-12 h-1.5 bg-[#CBD5E1] dark:bg-zinc-700/60 rounded-full" />
              </div>

              <div className="flex justify-between items-center px-5 py-4 border-b border-[#E2E8F0] dark:border-white/5 shrink-0">
                <h3 className="font-display text-xs font-bold uppercase tracking-[0.15em] text-[#526275] dark:text-zinc-400">Message Reactions</h3>
                <button 
                  onClick={() => {
                    setReactionsDetailMsg(null);
                    setDetailTab("All");
                  }}
                  aria-label="Close"
                  className="ss-btn ss-btn-tertiary ss-btn-icon-sm"
                >
                  <X size={16} />
                </button>
              </div>

              {(() => {
                const reactionEntries = Object.entries(reactionsDetailMsg.reactions || {}) as [string, string][];
                const countsByEmoji: Record<string, number> = {};
                reactionEntries.forEach(([_, emoji]) => {
                  countsByEmoji[emoji] = (countsByEmoji[emoji] || 0) + 1;
                });
                const tabs = ["All", ...Object.keys(countsByEmoji)];

                return (
                  <>
                    <div className="flex items-center gap-1.5 px-4 py-2 bg-[#EBF1F8] dark:bg-black/20 border-b border-[#E2E8F0] dark:border-white/5 overflow-x-auto shrink-0 scrollbar-none">
                      {tabs.map((tab) => {
                        const count = tab === "All" ? reactionEntries.length : countsByEmoji[tab];
                        const isActive = detailTab === tab;
                        return (
                          <button
                            key={tab}
                            onClick={() => setDetailTab(tab)}
                            className={`min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold shrink-0 transition inline-flex items-center gap-1.5 cursor-pointer ${
                              isActive 
                                ? "bg-[#1B4370] text-white dark:bg-[#18181B] dark:text-white shadow-xs" 
                                : "bg-white dark:bg-white/5 hover:bg-[#EBF1F8] dark:hover:bg-white/10 text-[#526275] hover:text-[#15202E] dark:text-zinc-400 dark:hover:text-white border border-[#E2E8F0] dark:border-transparent"
                            }`}
                          >
                            <span>{tab === "All" ? "All" : tab}</span>
                            <span className={`text-[10.5px] font-bold tabular-nums ${isActive ? "text-white/85" : "text-[#526275] dark:text-zinc-500"}`}>
                              {count}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-3 min-h-[150px]">
                      {reactionEntries
                        .filter(([_, emoji]) => detailTab === "All" || emoji === detailTab)
                        .map(([userId, emoji]) => {
                          const profile = getProfilesCacheSnapshot()?.[userId] || chatProfiles[userId] || null;
                          const isCurrentUser = userId === currentUserId;

                          return (
                            <div 
                              key={userId} 
                              className="flex items-center justify-between p-2 bg-[#EBF1F8] dark:bg-white/[0.02] border border-[#E2E8F0] dark:border-white/[0.04] rounded-2xl hover:bg-[#EBF1F8] dark:hover:bg-white/[0.04] transition duration-200"
                            >
                              <div className="flex items-center gap-3">
                                <UserAvatar
                                  user={profile}
                                  userId={userId}
                                  name={profile?.fullName || "Partner"}
                                  className="w-10 h-10 border border-[#E2E8F0] dark:border-white/10 shrink-0"
                                />
                                <div className="min-w-0">
                                  <p className="text-xs font-bold text-[#15202E] dark:text-white truncate flex items-center gap-1.5">
                                    <span>{profile?.fullName || "User"}</span>
                                    {isCurrentUser && (
                                      <span className="text-[10.5px] bg-[#1B4370] text-white px-1.5 py-0.5 rounded-md uppercase font-semibold">You</span>
                                    )}
                                  </p>
                                  <p className="text-[10.5px] text-[#526275] dark:text-zinc-400">
                                    @{profile?.username || "user"}
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center gap-2">
                                <span className="text-lg">{emoji}</span>
                                {isCurrentUser && (
                                  <button
                                    onClick={() => {
                                      handleReactToMessage(reactionsDetailMsg.id, emoji as string);
                                      setReactionsDetailMsg(null);
                                      setDetailTab("All");
                                    }}
                                    className="ss-btn ss-btn-destructive-soft ss-btn-sm !h-8 !min-h-[32px]"
                                  >
                                    Remove
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </>
                );
              })()}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* WhatsApp style Context Menu */}
      <MessageContextMenu
        isOpen={Boolean(selectedMsgId && selectedMsgCoords)}
        selectedMsg={selectedMsgId ? (messages.find(m => m.id === selectedMsgId) as any) : null}
        coords={selectedMsgCoords}
        currentUserId={currentUserId}
        onReact={(emoji, e) => {
          if (selectedMsgId) {
            handleReactToMessage(
              selectedMsgId, 
              emoji, 
              e ? { x: e.clientX, y: e.clientY } : undefined
            );
          }
          setSelectedMsgId(null);
        }}
        onReply={(msg) => {
          handleStartReply(msg as ExtendedMessage);
          setSelectedMsgId(null);
        }}
        onCopy={(msg) => {
          if (msg.text) {
            navigator.clipboard.writeText(msg.text);
            setToast({ message: "Text copied to clipboard", type: "info" });
          }
          setSelectedMsgId(null);
        }}
        onForward={(msg) => {
          setForwardTargetMessages([msg as ExtendedMessage]);
          setShowForwardModal(true);
          setSelectedMsgId(null);
        }}
        onSelect={(msg) => {
          setSelectedMsgIds(new Set([msg.id]));
          setSelectedMsgId(null);
        }}
        onTogglePin={(msg) => {
          handleTogglePinMessage(msg.id, msg.pinned);
          setSelectedMsgId(null);
        }}
        onToggleStar={(msg) => {
          handleToggleStarMessage(msg);
          setSelectedMsgId(null);
        }}
        onMessageInfo={(msg) => {
          setInfoMessage(msg as ExtendedMessage);
          setSelectedMsgId(null);
        }}
        onEdit={(msg) => {
          setEditingMessage(msg as ExtendedMessage);
          setTypedMessage(msg.text || "");
          setSelectedMsgId(null);
          setTimeout(() => {
            adjustTextareaHeight();
            textareaRef.current?.focus();
          }, 50);
        }}
        onDelete={(msg) => {
          if (msg.deletedFor?.includes(currentUserId) || deletedForMeSetRef.current.has(msg.id)) {
            setSelectedMsgId(null);
            return;
          }
          setDeleteTargetMessages([msg as ExtendedMessage]);
          setShowDeleteModal(true);
          setSelectedMsgId(null);
        }}
        onClose={() => setSelectedMsgId(null)}
      />

      {/* WhatsApp-style Starred Messages Modal */}
      {showStarredModal && (
        <React.Suspense fallback={null}>
          <StarredMessagesModal
            isOpen={showStarredModal}
            starredMessages={starredMessages.map((m) => ({
              id: m.id,
              senderId: m.senderId,
              senderName: m.senderId === currentUserId ? "You" : (otherUserProfile?.fullName || "Contact"),
              text: m.text,
              imageUrl: isEphemeralMediaMessage(m) ? undefined : m.imageUrl,
              audioUrl: m.audioUrl,
              fileUrl: m.fileUrl,
              fileName: m.fileName,
              timestamp: m.timestamp || m.createdAt,
            }))}
            currentUserId={currentUserId}
            partnerName={otherUserProfile?.fullName || "Contact"}
            onSelectMessage={(msgId) => {
              setShowStarredModal(false);
              handleScrollToMessage(msgId);
            }}
            onUnstarMessage={(msgId) => {
              const target = messages.find((m) => m.id === msgId);
              if (target) {
                handleToggleStarMessage(target);
              }
            }}
            onClose={() => setShowStarredModal(false)}
          />
        </React.Suspense>
      )}

      {/* WhatsApp-style Message Info Modal */}
      {infoMessage && (
        <React.Suspense fallback={null}>
          <MessageInfoModal
            isOpen={Boolean(infoMessage)}
            message={{
              id: infoMessage.id,
              text: infoMessage.text,
              imageUrl: isEphemeralMediaMessage(infoMessage) ? undefined : infoMessage.imageUrl,
              audioUrl: infoMessage.audioUrl,
              fileUrl: infoMessage.fileUrl,
              fileName: infoMessage.fileName,
              status: infoMessage.status,
              timestamp: infoMessage.timestamp || infoMessage.createdAt,
              deliveredAt: infoMessage.deliveredAt,
              readAt: infoMessage.readAt,
            }}
            onClose={() => setInfoMessage(null)}
          />
        </React.Suspense>
      )}

      {/* WhatsApp-style Media, Links & Docs Gallery Modal (Keep-in-Chat ONLY) */}
      {showGalleryModal && (
        <React.Suspense fallback={null}>
          <ChatGalleryModal
            isOpen={showGalleryModal}
            messages={messages
              .filter((m) => !isEphemeralMediaMessage(m))
              .map((m) => ({
                id: m.id,
                senderId: m.senderId,
                text: m.text,
                imageUrl: m.imageUrl,
                videoUrl: m.videoUrl,
                fileUrl: m.fileUrl,
                fileName: m.fileName,
                fileSize: m.fileSize,
                timestamp: m.timestamp || m.createdAt,
                isViewOnce: m.isViewOnce,
                viewMode: m.viewMode,
              }))}
            partnerName={otherUserProfile?.fullName || "Contact"}
            onSelectMessage={(msgId) => {
              setShowGalleryModal(false);
              handleScrollToMessage(msgId);
            }}
            onClose={() => setShowGalleryModal(false)}
          />
        </React.Suspense>
      )}

      {/* WhatsApp-style Chat Wallpaper Modal */}
      {activeChat && showWallpaperModal && (
        <React.Suspense fallback={null}>
          <ChatWallpaperModal
            isOpen={showWallpaperModal}
            chatId={activeChat.id}
            currentUserId={currentUserId}
            currentWallpaperId={currentWallpaperId}
            currentCustomUrl={wallpaperCustomUrl}
            currentDim={wallpaperDim}
            currentBlur={wallpaperBlur}
            onSelectWallpaper={async (presetId, customUrl, dim, blur) => {
              const effectiveDim = typeof dim === "number" ? dim : 0.35;
              const effectiveBlur = Boolean(blur);
              setCurrentWallpaperId(presetId);
              if (customUrl !== undefined) setWallpaperCustomUrl(customUrl || null);
              if (dim !== undefined) setWallpaperDim(dim);
              if (blur !== undefined) setWallpaperBlur(effectiveBlur);

              const targetPreset =
                presetId === "custom" && (customUrl || wallpaperCustomUrl)
                  ? {
                      id: "custom",
                      imageUrl: customUrl || wallpaperCustomUrl || undefined,
                      backgroundColor: "#1C1D1B",
                    }
                  : WALLPAPER_PRESETS.find((p) => p.id === presetId) || WALLPAPER_PRESETS[0];

              const computedPalette = targetPreset?.imageUrl
                ? await extractPaletteFromWallpaperImage(targetPreset, effectiveDim, isAppDark)
                : computeSyncChatWallpaperPalette(targetPreset, effectiveDim, isAppDark);

              setSavedWallpaperPalette(computedPalette);
              setAsyncWallpaperPalette(computedPalette);

              const chatId = activeChat.id;
              try {
                safeLocalStorage.setItem(
                  `swapskill_wallpaper_palette_${chatId}`,
                  JSON.stringify(computedPalette)
                );
              } catch (err) {
                logWarn("chat.wallpaper.cacheWrite", err);
              }

              const wallpaperPayload = {
                id: presetId,
                customUrl: customUrl || null,
                dim: effectiveDim,
                blur: effectiveBlur,
                themePalette: computedPalette,
                updatedAt: serverTimestamp(),
                setBy: currentUserId,
              };

              const targetDb = getFirestoreForChatSource(activeChat.sourceDb);
              try {
                await updateDoc(doc(targetDb, "conversations", chatId), {
                  wallpaper: wallpaperPayload,
                });
              } catch (err) {
                try {
                  await updateDoc(doc(targetDb, "chats", chatId), {
                    wallpaper: wallpaperPayload,
                  });
                } catch (legacyErr) {
                  logWarn("chat.wallpaper.persist", legacyErr);
                }
              }
            }}
            onClose={() => setShowWallpaperModal(false)}
          />
        </React.Suspense>
      )}

      {/* Modern Luxury Chat / Contact Info Modal */}
      {activeChat && showChatInfoModal && (
        <React.Suspense fallback={null}>
          <ChatInfoModal
            isOpen={showChatInfoModal}
            onClose={() => setShowChatInfoModal(false)}
            otherUserProfile={otherUserProfile}
            otherUserPresence={otherUserPresence}
            formatLastSeen={formatLastSeen}
            onVoiceCall={canCallActiveChat ? handleInitiateVoiceCall : undefined}
            onVideoCall={canCallActiveChat ? handleInitiateVideoCall : undefined}
            onSearchInChat={() => setShowSearchInChat(true)}
            onOpenGallery={() => setShowGalleryModal(true)}
            onOpenStarred={() => setShowStarredModal(true)}
            onOpenWallpaper={() => setShowWallpaperModal(true)}
            isPinned={Boolean(effectiveChat?.pinnedUsers?.includes(currentUserId))}
            isMuted={Boolean(effectiveChat?.mutedUsers?.includes(currentUserId))}
            isArchived={Boolean(effectiveChat?.archivedUsers?.includes(currentUserId))}
            isBlocked={Boolean((otherUserId || effectiveChat?.otherUserId) && blockedUsers.includes(otherUserId || effectiveChat?.otherUserId || ""))}
            onTogglePin={handleTogglePinChat}
            onToggleMute={handleToggleMuteChat}
            onToggleArchive={handleToggleArchiveChat}
            onToggleBlock={handleToggleBlockUser}
            onReportUser={() => setShowReportModal(true)}
            onViewProfile={(uid) => {
              if (otherUserProfile) {
                try {
                  safeLocalStorage.setItem("swap_cached_profile", JSON.stringify(otherUserProfile));
                  safeLocalStorage.setItem(`swap_cached_profile_${uid}`, JSON.stringify(otherUserProfile));
                  const raw = safeLocalStorage.getItem("swap_cache_profiles_map");
                  const map = raw ? JSON.parse(raw) : {};
                  map[uid] = otherUserProfile;
                  safeLocalStorage.setItem("swap_cache_profiles_map", JSON.stringify(map));
                } catch (err) {
                  logWarn("profile.cache.write", err);
                }
              }
              onSelectUser?.(uid);
            }}
            sharedMediaThumbnails={messages
              .filter((m) => !isEphemeralMediaMessage(m) && Boolean(m.imageUrl || m.videoUrl))
              .map((m) => (m.videoUrl || m.imageUrl)!)
              .slice(0, 6)}
            totalMediaCount={
              messages.filter((m) => !isEphemeralMediaMessage(m) && Boolean(m.imageUrl || m.videoUrl)).length
            }
            totalDocsCount={messages.filter((m) => Boolean(m.fileUrl)).length}
            totalLinksCount={messages.filter((m) => Boolean(m.text && (m.text.includes("http://") || m.text.includes("https://")))).length}
            totalStarredCount={starredMessages.length}
          />
        </React.Suspense>
      )}

      {/* WhatsApp-style Delete Confirmation Modal */}
      <DeleteMessageConfirmModal
        isOpen={showDeleteModal}
        targetMessages={deleteTargetMessages}
        currentUserId={currentUserId}
        onDeleteForMe={handleConfirmBatchDeleteForMe}
        onDeleteForEveryone={handleConfirmBatchDeleteForEveryone}
        onClose={() => {
          setShowDeleteModal(false);
          setDeleteTargetMessages([]);
        }}
      />

      {/* WhatsApp-style Forward Modal */}
      {showForwardModal && (
        <React.Suspense fallback={null}>
          <ForwardMessageModal
            isOpen={showForwardModal}
            currentUserId={currentUserId}
            availableChats={globalChats.map(c => {
              const otherId = getOtherParticipantId(c, currentUserId);
              const otherProf = c.participantProfiles?.[otherId] || chatProfiles[otherId] || null;
              return {
                id: c.id,
                name: otherProf?.fullName || otherProf?.username || "Conversation",
                avatarUrl: resolveUserAvatarUrl(otherProf),
                isOnline: otherId === activeChat?.otherUserId ? otherUserPresence?.status === "online" : false,
                isLegacy: c.isLegacy,
                sourceDb: c.sourceDb,
                sourceCollection: c.sourceCollection,
              };
            })}
            forwardMessages={forwardTargetMessages}
            onForward={handleExecuteForward}
            onClose={() => {
              setShowForwardModal(false);
              setForwardTargetMessages([]);
            }}
          />
        </React.Suspense>
      )}

      {/* Block / Unblock User Confirmation Modal */}
      <BlockUserConfirmModal
        isOpen={showBlockModal}
        mode={blockModalMode}
        targetUser={blockModalTarget ? {
          uid: blockModalTarget.uid,
          username: blockModalTarget.username,
          fullName: blockModalTarget.fullName,
          photoUrl: resolveUserAvatarUrl(blockModalTarget)
        } : null}
        onConfirm={handleConfirmBlockAction}
        onClose={() => setShowBlockModal(false)}
      />

      {/* Instagram-Style Note Composer / Action Sheet */}
      <InstagramNoteComposerModal
        isOpen={isEditingNote}
        existingNote={userNoteObj}
        currentUserProfile={currentUserProfile}
        onClose={() => setIsEditingNote(false)}
        onSaveNote={async (nextNote) => {
          setUserNoteObj(nextNote);
          try {
            safeLocalStorage.setItem(`swap_user_note_v2_${currentUserId}`, JSON.stringify(nextNote));
            safeLocalStorage.removeItem(`swap_user_note_${currentUserId}`);
          } catch (err) {
            logWarn("chat.note.cacheWrite", err);
          }
          await updateProfile({ activeNote: nextNote });
        }}
        onDeleteNote={async () => {
          setUserNoteObj(null);
          try {
            safeLocalStorage.removeItem(`swap_user_note_v2_${currentUserId}`);
            safeLocalStorage.removeItem(`swap_user_note_${currentUserId}`);
          } catch (err) {
            logWarn("chat.note.cacheWrite", err);
          }
          await updateProfile({ activeNote: null });
        }}
      />

      {/* Instagram-Style Contact Note Viewer & Quick Reply Sheet */}
      <InstagramNoteViewerModal
        contact={viewingContactNote}
        onClose={() => setViewingContactNote(null)}
        onOpenChat={async (contact) => {
          if (contact.chatObj) {
            setActiveChat(contact.chatObj);
            if (onChatSelect) onChatSelect(contact.chatObj.id);
          } else {
            const res = await resolveConversationPreview(currentUserId, contact.uid, { bypassFollowCache: true });
            const sourceCollection: "conversations" | "chats" = res.isLegacy ? "chats" : "conversations";
            const syntheticChat: ExtendedChat = {
              id: res.chatId,
              participantIds: [currentUserId, contact.uid].sort(),
              otherUserId: contact.uid,
              otherUser: contact.profile || undefined,
              lastMessage: "",
              lastMessageSenderId: "",
              lastMessageTime: new Date(),
              unreadCount: { [currentUserId]: 0, [contact.uid]: 0 },
              isLegacy: res.isLegacy,
              sourceDb: res.sourceDb,
              sourceCollection,
              _isUnsavedStub: Boolean(res.isNew),
              mergedChatIds: [res.chatId],
              mergedSources: [{ id: res.chatId, collection: sourceCollection, dbSource: res.sourceDb }],
              requestStatus: res.requestStatus,
              requestedBy: res.requestedBy,
              requestedTo: res.requestedTo,
              isRequest: res.isRequest,
            };
            setActiveChat(syntheticChat);
            if (onChatSelect) onChatSelect(res.chatId);
          }
        }}
        onReplyToNote={async (contact, note, replyText) => {
          if (blockedUsers.includes(contact.uid) || blockedByUsers.includes(contact.uid)) {
            return;
          }
          if (isDeclinedOrDeletedRequest(contact.chatObj)) {
            setToast({ message: "This message request was declined. Further messaging is disabled.", type: "info" });
            return;
          }

          let targetChatId = contact.chatObj?.id;
          let targetParticipantIds: string[] = contact.chatObj?.participantIds || [currentUserId, contact.uid].sort();
          let isLegacy = Boolean(contact.chatObj?.isLegacy);
          let targetSourceDb: ChatDbSource = contact.chatObj?.sourceDb || "primary";
          let existingReqState = contact.chatObj;
          let createdNow = false;

          if (!targetChatId) {
            const res = await getOrCreateConversation(
              currentUserId,
              contact.uid,
              replyText,
              undefined,
              { createIfMissing: true, bypassCache: true }
            );
            targetChatId = res.chatId;
            isLegacy = res.isLegacy;
            targetSourceDb = res.sourceDb;
            createdNow = Boolean(res.isNew);
            existingReqState = {
              requestStatus: res.requestStatus,
              requestedBy: res.requestedBy,
              requestedTo: res.requestedTo,
              isRequest: res.isRequest,
            } as ExtendedChat;
          }
          if (!targetChatId) return;

          const collectionName = contact.chatObj?.sourceCollection || (isLegacy ? "chats" : "conversations");
          const targetDb = getFirestoreForChatSource(targetSourceDb);
          const now = new Date();
          const clientMsgId = `note_reply_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
          const notePreview = note.text || `${note.moodEmoji || ""} ${note.moodLabel || ""}`.trim();
          const replyQuoteText = `Note: "${notePreview}"`;

          const isRecipientReplying = !createdNow && isPendingMessageRequestForUser(existingReqState, currentUserId);
          const isMutualFollow =
            (!createdNow && existingReqState?.requestStatus === "accepted") || isRecipientReplying
              ? true
              : await checkMutualFollowStatus(currentUserId, contact.uid, { bypassCache: true });
          const rawTransition = resolveMessageRequestTransition(
            createdNow ? null : existingReqState,
            currentUserId,
            contact.uid,
            isMutualFollow
          );
          if ((rawTransition as any)._contactBlockedByDecline || isDeclinedOrDeletedRequest(existingReqState)) {
            setToast({ message: "This message request was declined. Further messaging is disabled.", type: "info" });
            return;
          }
          const { _contactBlockedByDecline: _ignoredFlag, ...requestStatusUpdate } = rawTransition as Record<string, any>;
          const nextRequestStatus = requestStatusUpdate.requestStatus ?? existingReqState?.requestStatus;
          const isReq =
            nextRequestStatus === "pending" ||
            (Boolean(existingReqState?.isRequest) && nextRequestStatus !== "accepted");

          updateResolvedConversationCache(currentUserId, contact.uid, {
            chatId: targetChatId,
            isLegacy,
            sourceDb: targetSourceDb,
            requestStatus: nextRequestStatus,
            requestedBy: requestStatusUpdate.requestedBy ?? existingReqState?.requestedBy,
            requestedTo: requestStatusUpdate.requestedTo ?? existingReqState?.requestedTo,
            isRequest: requestStatusUpdate.isRequest ?? existingReqState?.isRequest,
          });

          const msgPayload = {
            senderId: currentUserId,
            text: replyText,
            createdAt: serverTimestamp(),
            timestamp: serverTimestamp(),
            clientTimestamp: now.getTime(),
            clientMsgId,
            status: "sent",
            isRead: false,
            deleted: false,
            reactions: {},
            pinned: false,
            deletedFor: [],
            replyToId: `note_${contact.uid}_${note.createdAt || now.getTime()}`,
            replyToText: replyQuoteText,
            replyToSenderName: contact.displayName,
          };

          const parentRef = doc(targetDb, collectionName, targetChatId);
          const senderName = currentUserProfile?.fullName || auth.currentUser?.displayName || "Someone";
          const senderPhoto = resolveUserAvatarUrl(currentUserProfile, { fallbackUser: auth.currentUser });

          const parentNotePayload: Record<string, any> = {
            id: targetChatId,
            lastMessage: replyText,
            lastMessageSenderId: currentUserId,
            lastMessageStatus: "sent",
            lastMessageTime: now,
            lastMessageAt: now,
            updatedAt: now,
            unreadCount: {
              [contact.uid]: increment(1),
              [currentUserId]: 0,
            },
            ...requestStatusUpdate,
          };
          if (!createdNow && (!contact.chatObj?.participantIds || contact.chatObj.participantIds.length < 2)) {
            parentNotePayload.participantIds = targetParticipantIds;
          }

          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("swapskill_patch_chat_local", {
              detail: {
                chatId: targetChatId,
                patch: {
                  lastMessage: replyText,
                  lastMessageSenderId: currentUserId,
                  lastMessageStatus: "sent",
                  lastMessageTime: now,
                  lastMessageAt: now,
                  updatedAt: now,
                  ...requestStatusUpdate,
                }
              }
            }));
          }

          const noteBatch = writeBatch(targetDb);
          noteBatch.set(parentRef, parentNotePayload, { merge: true });
          noteBatch.set(doc(collection(targetDb, collectionName, targetChatId, "messages"), clientMsgId), msgPayload);
          await noteBatch.commit();

          const serverNotifsEnabled =
            (import.meta as any).env?.VITE_USE_SERVER_CHAT_NOTIFICATIONS === "true";
          if (!serverNotifsEnabled) {
            writeRateLimitedNotification({
              recipientId: contact.uid,
              notificationId: clientMsgId,
              firestore: db,
              payload: {
                type: isReq ? "message_request" : "chat",
                senderId: currentUserId,
                senderName,
                senderPhoto,
                referenceId: targetChatId,
                chatId: targetChatId,
                messageId: clientMsgId,
                message: isReq
                  ? `sent you a message request: "${replyText.substring(0, 50)}"`
                  : `Replied to your note: ${replyText.substring(0, 65)}`,
                read: false,
                createdAt: now,
                createdTimestamp: now.getTime(),
              },
            }).catch((err) => {
              logWarn("chat.quickReply.notifWrite", err);
            });

            dispatchPushNotification({
              recipientUserId: contact.uid,
              title: currentUserProfile?.fullName || auth.currentUser?.displayName || "New message",
              body: isReq
                ? `sent you a message request: "${replyText.substring(0, 50)}"`
                : `Replied to your note: ${replyText.substring(0, 65)}`,
              channelId: "swapskill_messages",
              priority: "high",
              data: {
                type: isReq ? "message_request" : "chat",
                isRequest: isReq ? "true" : "false",
                requestStatus: isReq ? "pending" : "accepted",
                chatId: targetChatId,
                messageId: clientMsgId,
                senderId: currentUserId,
                senderName,
                senderPhoto,
                recipientId: contact.uid,
                createdAtMs: String(now.getTime()),
                hasClientNotif: "true",
                fullMessage: replyText.substring(0, 500),
              },
            }).catch((err) => {
              logWarn("push.dispatch.quickReply", err);
            });
          }
        }}
      />

      {/* Toast Notification */}
      <AnimatePresence>
        {toast && (
          <PremiumToast
            message={toast.message}
            type={toast.type}
            onClose={() => setToast(null)}
          />
        )}
      </AnimatePresence>

    </div>
  );
}
