import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  BadgeCheck,
  Bell,
  Calendar,
  CalendarCheck2,
  CalendarX2,
  CheckCheck,
  CheckCircle2,
  Clock,
  Heart,
  MessageCircle,
  Star,
  Swords,
  UserCheck,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { UserProfile } from "../types";
import { resolveUserAvatarUrl, resolveCleanDisplayName } from "../utils/avatar";
import { UserAvatar } from "./UserAvatar";
import { LoadingTransition } from "./SkeletonLoader";
import { useElasticOverscroll } from "../hooks/useElasticOverscroll";
import { isExcludedFromActivityCenter } from "../utils/activityNotifications";
import { useProfilesCacheMap } from "../stores/appCacheStore";

export interface RawNotificationItem {
  id: string;
  type?: string;
  senderId?: string;
  callerId?: string;
  fromUserId?: string;
  senderName?: string;
  senderUsername?: string;
  callerName?: string;
  fromUserName?: string;
  senderPhoto?: string;
  callerPhoto?: string;
  fromUserPhoto?: string;
  referenceId?: string;
  faceOffBattleId?: string;
  commentId?: string;
  replyId?: string;
  contextSnippet?: string;
  openComments?: boolean;
  sessionId?: string;
  battleId?: string;
  conversationId?: string;
  chatId?: string;
  callId?: string;
  callType?: string;
  skillName?: string;
  title?: string;
  message?: string;
  body?: string;
  read?: boolean;
  createdAt?: any;
  createdTimestamp?: any;
  createdAtMs?: any;
  timestamp?: any;
  data?: Record<string, any>;
}

type SessionVariant =
  | "session_request"
  | "session_accepted"
  | "session_declined"
  | "session_reminder"
  | "session_completed"
  | "session_update";

type ConnectionVariant =
  | "follower"
  | "follow_request"
  | "connection_accepted"
  | "review"
  | "faceoff"
  | "faceoff_comment"
  | "faceoff_comment_reply"
  | "faceoff_comment_like"
  | "faceoff_reply_like"
  | "connection_update";

type NotificationCategory = "sessions" | "connections";
type NotificationVariant = SessionVariant | ConnectionVariant;

export type NotificationTab = "all" | "sessions" | "connections";

interface NormalizedNotification {
  id: string;
  raw: RawNotificationItem;
  category: NotificationCategory;
  variant: NotificationVariant;
  actorId: string;
  actorName: string;
  actorUsername: string;
  actorPhoto: string;
  actorVerified: boolean;
  headline: string;
  categoryLabel: string;
  topic: string;
  timestampMs: number;
  read: boolean;
}

interface NotificationsDrawerProps {
  isOpen: boolean;
  notifications: RawNotificationItem[];
  profilesCache: Record<string, UserProfile>;
  loading: boolean;
  unreadCount: number;
  onClose: () => void;
  onSelectNotification: (notif: RawNotificationItem, idsToMarkRead: string[]) => void;
  onDismissNotification: (idsToDelete: string[], e: React.MouseEvent) => void;
  onMarkAllAsRead: () => void;
}

const NOISE_TOPICS = new Set([
  "chat call",
  "voice call",
  "video call",
  "audio call",
  "call",
  "direct message",
  "message",
]);

export function extractNotifTimestampMs(n: RawNotificationItem): number {
  const candidates = [
    n?.createdAt,
    n?.createdTimestamp,
    n?.createdAtMs,
    n?.timestamp,
    n?.data?.createdAt,
    n?.data?.createdAtMs,
    n?.data?.timestamp,
  ];
  for (const val of candidates) {
    if (!val) continue;
    if (typeof val === "number" && !Number.isNaN(val)) {
      return val < 1e12 ? val * 1000 : val;
    }
    if (typeof val?.toMillis === "function") {
      try {
        return val.toMillis();
      } catch (_) {
        // INTENTIONAL: Non-standard timestamp object may throw on toMillis(); try next format.
      }
    }
    if (typeof val?.toDate === "function") {
      try {
        return val.toDate().getTime();
      } catch (_) {
        // INTENTIONAL: Non-standard timestamp object may throw on toDate(); try next format.
      }
    }
    if (typeof val?.seconds === "number") {
      return val.seconds * 1000;
    }
    if (typeof val?._seconds === "number") {
      return val._seconds * 1000;
    }
    if (val instanceof Date) {
      return val.getTime();
    }
    if (typeof val === "string") {
      const parsed = Date.parse(val);
      if (!Number.isNaN(parsed)) return parsed;
    }
  }
  return 0;
}

function formatRelativeTime(tsMs: number, nowMs: number): string {
  if (!tsMs || tsMs <= 0) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (diffSec < 45) return "Now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;

  const date = new Date(tsMs);
  const today = new Date(nowMs);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  if (tsMs >= startOfYesterday && tsMs < startOfToday) {
    return "Yesterday";
  }

  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d`;

  return date.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}),
  });
}

function getSectionLabel(tsMs: number, nowMs: number): "Today" | "This Week" | "Earlier" {
  if (!tsMs || tsMs <= 0) return "Earlier";
  const now = new Date(nowMs);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (tsMs >= startOfToday) return "Today";
  if (tsMs >= startOfToday - 6 * 24 * 60 * 60 * 1000) return "This Week";
  return "Earlier";
}

function normalizeNotification(
  n: RawNotificationItem,
  profilesCache: Record<string, UserProfile>
): NormalizedNotification {
  const nested = n.data || {};
  const rawType = String(n.type || nested.type || "").toLowerCase().trim();
  const actorId = String(
    n.senderId || n.fromUserId || nested.senderId || ""
  ).trim();
  const cachedProfile = actorId ? profilesCache[actorId] : undefined;

  const snapshotActorName = String(
    n.senderName ||
      n.fromUserName ||
      nested.senderName ||
      ""
  ).trim();
  const actorName = resolveCleanDisplayName(
    { ...(cachedProfile || {}), fullName: cachedProfile?.fullName || snapshotActorName },
    ""
  );
  const actorUsername = String(
    cachedProfile?.username || n.senderUsername || nested.senderUsername || ""
  )
    .trim()
    .replace(/^@+/, "");

  const rawMsg = String(n.message || n.body || nested.fullMessage || "").trim();
  const lowerMsg = rawMsg.toLowerCase();

  const snapshotPhoto = String(
    n.senderPhoto ||
      n.fromUserPhoto ||
      nested.senderPhoto ||
      ""
  ).trim();
  const actorPhoto = resolveUserAvatarUrl(cachedProfile, {
    explicitSrc: snapshotPhoto,
  });

  const tsMs = extractNotifTimestampMs(n);
  const isFaceOffCommentLike = rawType === "faceoff_comment_like";
  const isFaceOffReplyLike = rawType === "faceoff_reply_like";
  const isFaceOffCommentReply = rawType === "faceoff_comment_reply";
  const isFaceOffComment = rawType === "faceoff_comment";
  const isFaceOff =
    rawType === "faceoff" ||
    isFaceOffCommentLike ||
    isFaceOffReplyLike ||
    isFaceOffCommentReply ||
    isFaceOffComment ||
    Boolean((n as any).faceOffBattleId || (nested as any).faceOffBattleId);

  const isSessionItem =
    !isFaceOff &&
    (rawType.includes("booking") ||
      rawType.includes("session") ||
      Boolean(n.sessionId || nested.sessionId) ||
      lowerMsg.includes("session") ||
      lowerMsg.includes("swap request") ||
      lowerMsg.includes("booked") ||
      lowerMsg.includes("rescheduled"));

  let category: NotificationCategory = isSessionItem ? "sessions" : "connections";
  let variant: NotificationVariant = "connection_update";

  if (isSessionItem) {
    category = "sessions";
    if (
      rawType.includes("declined") ||
      rawType.includes("rejected") ||
      rawType.includes("cancelled") ||
      lowerMsg.includes("declined") ||
      lowerMsg.includes("rejected") ||
      lowerMsg.includes("cancelled")
    ) {
      variant = "session_declined";
    } else if (
      rawType.includes("completed") ||
      lowerMsg.includes("completed") ||
      lowerMsg.includes("finished")
    ) {
      variant = "session_completed";
    } else if (
      rawType.includes("reminder") ||
      rawType.includes("upcoming") ||
      lowerMsg.includes("reminder") ||
      lowerMsg.includes("starting soon") ||
      lowerMsg.includes("starts in") ||
      lowerMsg.includes("upcoming")
    ) {
      variant = "session_reminder";
    } else if (
      rawType.includes("accepted") ||
      rawType.includes("confirmed") ||
      lowerMsg.includes("accepted") ||
      lowerMsg.includes("confirmed")
    ) {
      variant = "session_accepted";
    } else if (
      rawType === "booking" ||
      rawType === "session_request" ||
      rawType === "booking_request" ||
      lowerMsg.includes("request") ||
      lowerMsg.includes("booked")
    ) {
      variant = "session_request";
    } else {
      variant = "session_update";
    }
  } else {
    category = "connections";
    if (rawType === "follow_request" || lowerMsg.includes("follow request")) {
      variant = "follow_request";
    } else if (
      rawType === "connection_accepted" ||
      (rawType === "connection" && lowerMsg.includes("accepted")) ||
      lowerMsg.includes("accepted your connection")
    ) {
      variant = "connection_accepted";
    } else if (rawType === "review" || lowerMsg.includes("review") || lowerMsg.includes("rated")) {
      variant = "review";
    } else if (isFaceOffCommentLike) {
      variant = "faceoff_comment_like";
    } else if (isFaceOffReplyLike) {
      variant = "faceoff_reply_like";
    } else if (isFaceOffCommentReply) {
      variant = "faceoff_comment_reply";
    } else if (isFaceOffComment) {
      variant = "faceoff_comment";
    } else if (isFaceOff || rawType.includes("battle") || Boolean(n.battleId || nested.battleId)) {
      variant = "faceoff";
    } else if (
      rawType === "follower" ||
      rawType === "connection" ||
      lowerMsg.includes("following") ||
      lowerMsg.includes("connected")
    ) {
      variant = "follower";
    } else {
      variant = "connection_update";
    }
  }

  let cleanBody = rawMsg;
  if (actorName && cleanBody.toLowerCase().startsWith(actorName.toLowerCase())) {
    cleanBody = cleanBody.slice(actorName.length).trim();
  }

  const contextSnippet = String(n.contextSnippet || nested.contextSnippet || "").trim();
  let headline = cleanBody;
  let categoryLabel = "";

  if (variant === "session_request") {
    if (!headline) headline = "requested a skill session";
    categoryLabel = "Session request";
  } else if (variant === "session_accepted") {
    if (!headline) headline = "accepted your session";
    categoryLabel = "Session accepted";
  } else if (variant === "session_declined") {
    if (!headline) headline = "declined your session request";
    categoryLabel = "Session declined";
  } else if (variant === "session_reminder") {
    if (!headline) headline = "upcoming session reminder";
    categoryLabel = "Upcoming session";
  } else if (variant === "session_completed") {
    if (!headline) headline = "completed a session with you";
    categoryLabel = "Session completed";
  } else if (variant === "session_update") {
    if (!headline) headline = "sent a session update";
    categoryLabel = "Session update";
  } else if (variant === "follow_request") {
    if (!headline) headline = "sent you a follow request";
    categoryLabel = "Follow request";
  } else if (variant === "connection_accepted") {
    if (!headline) headline = "accepted your connection";
    categoryLabel = "Connected";
  } else if (variant === "review") {
    if (!headline) headline = "left a new review";
    categoryLabel = "Review";
  } else if (variant === "faceoff_comment_like") {
    if (!headline) {
      headline = contextSnippet
        ? `liked your comment: "${contextSnippet}"`
        : "liked your comment";
    }
    categoryLabel = "Comment like";
  } else if (variant === "faceoff_reply_like") {
    if (!headline) {
      headline = contextSnippet
        ? `liked your reply: "${contextSnippet}"`
        : "liked your reply";
    }
    categoryLabel = "Reply like";
  } else if (variant === "faceoff_comment_reply") {
    if (!headline) {
      headline = contextSnippet
        ? `replied to your comment: "${contextSnippet}"`
        : "replied to your comment";
    }
    categoryLabel = "Reply";
  } else if (variant === "faceoff_comment") {
    if (!headline) {
      headline = contextSnippet
        ? `commented on your post: "${contextSnippet}"`
        : "commented on your post";
    }
    categoryLabel = "Comment";
  } else if (variant === "faceoff") {
    if (!headline) {
      headline = String(n.title || "sent a Skill Face-Off update");
    }
    categoryLabel = "Skill Face-Off";
  } else if (variant === "follower") {
    if (!headline) headline = "started following you";
    categoryLabel = "New follower";
  } else {
    if (!headline) headline = String(n.title || "shared a connection update");
    categoryLabel = "Connection";
  }

  const rawSkill = String(n.skillName || nested.skillName || nested.postTitle || "").trim();
  const topic =
    rawSkill &&
    !NOISE_TOPICS.has(rawSkill.toLowerCase()) &&
    !headline.toLowerCase().includes(rawSkill.toLowerCase())
      ? rawSkill
      : "";

  return {
    id: n.id,
    raw: n,
    category,
    variant,
    actorId,
    actorName,
    actorUsername,
    actorPhoto,
    actorVerified: Boolean(cachedProfile?.verified),
    headline,
    categoryLabel,
    topic,
    timestampMs: tsMs,
    read: Boolean(n.read),
  };
}

function getVariantVisuals(variant: NotificationVariant) {
  switch (variant) {
    case "session_accepted":
      return {
        badgeBg: "bg-[#1B4370] text-[#FFFFFF]",
        iconColor: "text-[#15202E]",
        Icon: CalendarCheck2,
      };
    case "session_declined":
      return {
        badgeBg: "bg-[#A8403E] text-[#FFFFFF]",
        iconColor: "text-[#A8403E]",
        Icon: CalendarX2,
      };
    case "session_reminder":
      return {
        badgeBg: "bg-[#1B4370] text-[#FFFFFF]",
        iconColor: "text-[#15202E]",
        Icon: Clock,
      };
    case "session_completed":
      return {
        badgeBg: "bg-[#1B4370] text-[#FFFFFF]",
        iconColor: "text-[#15202E]",
        Icon: CheckCircle2,
      };
    case "session_request":
    case "session_update":
      return {
        badgeBg: "bg-[#1B4370] text-[#FFFFFF]",
        iconColor: "text-[#15202E]",
        Icon: Calendar,
      };
    case "connection_accepted":
      return {
        badgeBg: "bg-[#1B4370] text-[#FFFFFF]",
        iconColor: "text-[#15202E]",
        Icon: UserCheck,
      };
    case "review":
      return {
        badgeBg: "bg-[#9A7438] text-[#FFFFFF]",
        iconColor: "text-[#9A7438]",
        Icon: Star,
      };
    case "faceoff_comment_like":
    case "faceoff_reply_like":
      return {
        badgeBg: "bg-[#B43C3A] text-[#FFFFFF]",
        iconColor: "text-[#B43C3A]",
        Icon: Heart,
      };
    case "faceoff_comment":
    case "faceoff_comment_reply":
      return {
        badgeBg: "bg-[#1B4370] text-[#FFFFFF]",
        iconColor: "text-[#1B4370]",
        Icon: MessageCircle,
      };
    case "faceoff":
      return {
        badgeBg: "bg-[#1B4370] text-[#FFFFFF]",
        iconColor: "text-[#15202E]",
        Icon: Swords,
      };
    case "follow_request":
    case "follower":
    case "connection_update":
    default:
      return {
        badgeBg: "bg-[#1B4370] text-[#FFFFFF]",
        iconColor: "text-[#15202E]",
        Icon: UserPlus,
      };
  }
}

export default function NotificationsDrawer({
  isOpen,
  notifications,
  profilesCache,
  loading,
  unreadCount,
  onClose,
  onSelectNotification,
  onDismissNotification,
  onMarkAllAsRead,
}: NotificationsDrawerProps) {
  const storeProfilesCache = useProfilesCacheMap();
  const resolvedProfilesCache = Object.keys(storeProfilesCache).length > 0 ? storeProfilesCache : profilesCache;
  const [activeTab, setActiveTab] = useState<NotificationTab>("all");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (unreadCount === 0 && unreadOnly) {
      setUnreadOnly(false);
    }
  }, [unreadCount, unreadOnly]);

  useElasticOverscroll({
    scrollRef,
    targetRef: contentRef,
    allowTop: true,
    allowBottom: true,
    disabled: !isOpen,
    reattachKey: isOpen ? `${activeTab}:${unreadOnly}` : false,
  });

  const nowMs = Date.now();

  const normalizedList = useMemo(() => {
    const seenIds = new Set<string>();
    const normalized: NormalizedNotification[] = [];
    for (const raw of notifications) {
      if (!raw || !raw.id || seenIds.has(raw.id)) continue;
      if (isExcludedFromActivityCenter(raw)) continue;
      seenIds.add(raw.id);
      normalized.push(normalizeNotification(raw, resolvedProfilesCache));
    }
    normalized.sort((a, b) => b.timestampMs - a.timestampMs);
    return normalized;
  }, [notifications, resolvedProfilesCache]);

  const unreadByTab = useMemo(() => {
    const counts: Record<NotificationTab, number> = {
      all: 0,
      sessions: 0,
      connections: 0,
    };
    for (const item of normalizedList) {
      if (!item.read) {
        counts.all += 1;
        counts[item.category] += 1;
      }
    }
    return counts;
  }, [normalizedList]);

  const filteredItems = useMemo(
    () =>
      normalizedList.filter(
        (n) => (activeTab === "all" || n.category === activeTab) && (!unreadOnly || !n.read)
      ),
    [normalizedList, activeTab, unreadOnly]
  );

  const sectionedEntries = useMemo(() => {
    const buckets: Array<{ label: "Today" | "This Week" | "Earlier"; rows: NormalizedNotification[] }> = [];
    let currentLabel: "" | "Today" | "This Week" | "Earlier" = "";
    for (const item of filteredItems) {
      const label = getSectionLabel(item.timestampMs, nowMs);
      if (label !== currentLabel) {
        currentLabel = label;
        buckets.push({ label, rows: [item] });
      } else {
        buckets[buckets.length - 1].rows.push(item);
      }
    }
    return buckets;
  }, [filteredItems, nowMs]);

  const tabs: Array<{ id: NotificationTab; label: string; unread: number }> = [
    { id: "all", label: "All", unread: unreadByTab.all },
    { id: "sessions", label: "Sessions", unread: unreadByTab.sessions },
    { id: "connections", label: "Connections", unread: unreadByTab.connections },
  ];

  const emptyStateCopy = useMemo(() => {
    if (unreadOnly) {
      return {
        icon: CheckCheck,
        title: "No unread notifications",
        subtitle: "Everything in this category has been read.",
      };
    }
    if (activeTab === "sessions") {
      return {
        icon: Calendar,
        title: "No session updates yet.",
        subtitle: "Session requests, confirmations, and reminders will appear here.",
      };
    }
    if (activeTab === "connections") {
      return {
        icon: Users,
        title: "Your connections will appear here.",
        subtitle: "New followers, follow requests, and connection updates will appear here.",
      };
    }
    return {
      icon: Bell,
      title: "You're all caught up",
      subtitle: "New activity will appear here.",
    };
  }, [activeTab, unreadOnly]);

  const EmptyIcon = emptyStateCopy.icon;
  const effectiveUnreadCount = unreadByTab.all;

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Activity"
          onClick={onClose}
          className="fixed inset-0 z-[70] bg-[#1B4370]/40 backdrop-blur-[2px] flex justify-end font-sans"
        >
          <motion.div
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "tween", duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-[430px] bg-[#F7F9FC] sm:border-l sm:border-[#E2E8F0] h-full flex flex-col relative z-50 sm:shadow-[0_20px_50px_rgba(27,67,112,0.16)] overflow-hidden"
          >
            {/* Compact Warm Ivory Header */}
            <header
              className="bg-[#F7F9FC] border-b border-[#E2E8F0] shrink-0"
              style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 14px)" }}
            >
              <div className="px-4 sm:px-5 pt-0.5 pb-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="font-display text-[21px] font-bold tracking-[-0.025em] text-[#15202E] leading-tight">
                    Activity
                  </h2>
                  <p className="text-[12.5px] font-medium text-[#526275] leading-tight mt-0.5 tabular-nums truncate">
                    {effectiveUnreadCount > 0
                      ? `${effectiveUnreadCount} unread ${effectiveUnreadCount === 1 ? "update" : "updates"}`
                      : "You're all caught up"}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {effectiveUnreadCount > 0 && (
                    <button
                      id="mark-all-read-btn"
                      type="button"
                      onClick={onMarkAllAsRead}
                      className="min-h-[38px] px-3 rounded-xl text-[12.5px] font-semibold text-[#15202E] hover:bg-[#EBF1F8] active:bg-[#EBF1F8] transition-colors cursor-pointer whitespace-nowrap"
                    >
                      Mark all read
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close activity"
                    className="w-10 h-10 rounded-full bg-[#FFFFFF] border border-[#E2E8F0] text-[#526275] hover:text-[#15202E] hover:border-[#CBD5E1] active:scale-95 shadow-[0_1px_2px_rgba(27,67,112,0.04)] flex items-center justify-center transition-all cursor-pointer shrink-0"
                  >
                    <X className="w-[17px] h-[17px]" strokeWidth={2} />
                  </button>
                </div>
              </div>

              {/* Refined 3-Tab Segmented Navigation */}
              <div className="px-4 sm:px-5 pb-3.5">
                <nav
                  aria-label="Activity categories"
                  className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0]"
                >
                  {tabs.map((tab) => {
                    const isActive = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveTab(tab.id)}
                        className={`relative min-h-[38px] px-2 rounded-[9px] text-[13px] transition-colors cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap ${
                          isActive
                            ? "font-semibold text-[#15202E]"
                            : "font-medium text-[#526275] hover:text-[#15202E]"
                        }`}
                      >
                        {isActive && (
                          <motion.span
                            layoutId="activity-tab-pill"
                            aria-hidden="true"
                            transition={{ type: "spring", stiffness: 520, damping: 38 }}
                            className="absolute inset-0 rounded-[9px] bg-[#FFFFFF] shadow-[0_1px_3px_rgba(27,67,112,0.09)]"
                          />
                        )}
                        <span className="relative z-10">{tab.label}</span>
                        {tab.unread > 0 && (
                          <span
                            className={`relative z-10 text-[11px] font-semibold tabular-nums leading-none ${
                              isActive ? "text-[#15202E]" : "text-[#526275]"
                            }`}
                          >
                            {tab.unread > 99 ? "99+" : tab.unread}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </nav>
              </div>
            </header>

            {/* Scrollable Notifications Feed */}
            <div
              ref={scrollRef}
              className="flex-1 overflow-y-auto min-h-0 bg-[#F7F9FC] mobile-scroll overscroll-y-contain"
              style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 24px)" }}
            >
              <div ref={contentRef} className="w-full pb-5">
                <LoadingTransition
                  isLoading={loading && notifications.length === 0}
                  type="notifications"
                  count={6}
                >
                  {sectionedEntries.length === 0 ? (
                    <div className="mx-4 sm:mx-5 mt-5 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] py-16 px-6 flex flex-col items-center text-center shadow-[0_2px_8px_rgba(27,67,112,0.03)]">
                      <div className="w-14 h-14 rounded-2xl bg-[#F7F9FC] border border-[#E2E8F0] flex items-center justify-center mb-4">
                        <EmptyIcon className="w-6 h-6 text-[#15202E]" strokeWidth={1.75} />
                      </div>
                      <p className="font-display text-[16px] font-semibold text-[#15202E] tracking-[-0.015em]">
                        {emptyStateCopy.title}
                      </p>
                      <p className="text-[13px] text-[#526275] max-w-[260px] mt-1.5 leading-[1.5]">
                        {emptyStateCopy.subtitle}
                      </p>
                      {(activeTab !== "all" || unreadOnly) && normalizedList.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setUnreadOnly(false);
                            setActiveTab("all");
                          }}
                          className="mt-5 min-h-[38px] px-4 rounded-xl bg-[#F7F9FC] hover:bg-[#EBF1F8] border border-[#E2E8F0] text-[12.5px] font-semibold text-[#15202E] transition-colors cursor-pointer"
                        >
                          {unreadOnly ? "Show all activity" : "View all activity"}
                        </button>
                      )}
                    </div>
                  ) : (
                    sectionedEntries.map((section, sectionIdx) => (
                      <section
                        key={section.label}
                        className={sectionIdx === 0 ? "pt-4" : "pt-5"}
                      >
                        <div className="px-5 pb-2 flex items-center justify-between gap-2">
                          <h3 className="text-[12.5px] font-semibold text-[#526275] tracking-[-0.005em]">
                            {section.label}
                          </h3>

                          {sectionIdx === 0 && effectiveUnreadCount > 0 && (
                            <button
                              type="button"
                              onClick={() => setUnreadOnly((v) => !v)}
                              className={`text-[12px] font-semibold cursor-pointer transition-colors whitespace-nowrap py-1 px-2.5 -mr-2 rounded-lg ${
                                unreadOnly
                                  ? "text-[#15202E] bg-[#EBF1F8]"
                                  : "text-[#526275] hover:text-[#15202E] hover:bg-[#EBF1F8]"
                              }`}
                            >
                              {unreadOnly ? "Unread only" : "Filter unread"}
                            </button>
                          )}
                        </div>

                        <div className="mx-4 sm:mx-5 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] shadow-[0_1px_4px_rgba(27,67,112,0.035)] overflow-hidden divide-y divide-[#E2E8F0]">
                          <AnimatePresence initial={false}>
                            {section.rows.map((item) => {
                              const timeLabel = formatRelativeTime(item.timestampMs, nowMs);
                              const isUnread = !item.read;
                              const visuals = getVariantVisuals(item.variant);
                              const VariantIcon = visuals.Icon;

                              return (
                                <motion.div
                                  key={item.id}
                                  layout="position"
                                  initial={{ opacity: 1 }}
                                  exit={{ opacity: 0, height: 0, overflow: "hidden" }}
                                  transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                                >
                                  <div
                                    role="button"
                                    tabIndex={0}
                                    onClick={() =>
                                      onSelectNotification(item.raw, isUnread ? [item.id] : [])
                                    }
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter" || e.key === " ") {
                                        e.preventDefault();
                                        onSelectNotification(item.raw, isUnread ? [item.id] : []);
                                      }
                                    }}
                                    className={`px-4 py-3.5 min-h-[70px] flex items-start gap-3.5 cursor-pointer transition-colors group select-none ${
                                      isUnread
                                        ? "bg-[#FFFFFF] hover:bg-[#EBF1F8] active:bg-[#EBF1F8]"
                                        : "bg-[#FFFFFF] hover:bg-[#EBF1F8] active:bg-[#EBF1F8]"
                                    }`}
                                  >
                                    {/* Circular Avatar + Subtle Category Glyph */}
                                    <div className="relative shrink-0 mt-0.5">
                                      {item.actorName || item.actorPhoto || item.actorId ? (
                                        <UserAvatar
                                          userId={item.actorId}
                                          src={item.actorPhoto}
                                          name={item.actorName || "Member"}
                                          className="w-11 h-11 ring-1 ring-[#E2E8F0]"
                                        />
                                      ) : (
                                        <div className="w-11 h-11 rounded-full bg-[#F7F9FC] border border-[#E2E8F0] text-[#15202E] flex items-center justify-center">
                                          <VariantIcon className="w-[18px] h-[18px]" strokeWidth={1.85} />
                                        </div>
                                      )}

                                      {(item.actorName || item.actorPhoto || item.actorId) && (
                                        <span
                                          aria-hidden="true"
                                          className={`absolute -bottom-0.5 -right-0.5 w-[18px] h-[18px] rounded-full flex items-center justify-center ring-2 ${
                                            isUnread ? "ring-[#FFFFFF]" : "ring-[#FFFFFF]"
                                          } ${visuals.badgeBg} shadow-[0_1px_2px_rgba(27,67,112,0.14)] pointer-events-none`}
                                        >
                                          <VariantIcon className="w-[10px] h-[10px]" strokeWidth={2.3} />
                                        </span>
                                      )}
                                    </div>

                                    {/* Notification Copy & Clean Unboxed Metadata */}
                                    <div className="flex-1 min-w-0 pt-0.5">
                                      <p className="text-[13.75px] leading-[1.42] tracking-[-0.008em] text-[#15202E] break-words">
                                        {item.actorName && (
                                          <span className="font-semibold text-[#15202E]">
                                            {item.actorName}
                                            {item.actorVerified && (
                                              <BadgeCheck
                                                className="inline-block w-3.5 h-3.5 text-[#15202E] fill-[#1B4370]/10 align-[-2px] ml-1"
                                                aria-label="Verified"
                                              />
                                            )}
                                            {item.actorUsername && (
                                              <span className="font-normal text-[#526275] ml-1 text-[12.5px]">
                                                @{item.actorUsername}
                                              </span>
                                            )}{" "}
                                          </span>
                                        )}
                                        <span className={isUnread ? "text-[#15202E]" : "text-[#526275]"}>
                                          {item.headline}
                                        </span>
                                      </p>

                                      <div className="flex items-center gap-1.5 mt-1 text-[11.5px] leading-tight text-[#526275] min-w-0">
                                        <VariantIcon
                                          className={`w-3 h-3 shrink-0 ${visuals.iconColor}`}
                                          strokeWidth={2}
                                        />
                                        <span className="font-medium text-[#526275] shrink-0">
                                          {item.categoryLabel}
                                        </span>
                                        {item.topic && (
                                          <>
                                            <span aria-hidden="true">·</span>
                                            <span className="truncate">{item.topic}</span>
                                          </>
                                        )}
                                      </div>
                                    </div>

                                    {/* Right-Aligned Timestamp, Unread Dot & Quiet Dismiss */}
                                    <div className="flex flex-col items-end justify-between gap-2 shrink-0 pt-0.5 pl-1 self-stretch">
                                      <div className="flex items-center gap-1.5">
                                        {timeLabel && (
                                          <span className="text-[11.5px] font-medium text-[#7B8A9C] tabular-nums whitespace-nowrap">
                                            {timeLabel}
                                          </span>
                                        )}
                                        {isUnread && (
                                          <span
                                            className="w-2 h-2 rounded-full bg-[#1B4370] shrink-0"
                                            aria-label="Unread"
                                          />
                                        )}
                                      </div>

                                      <button
                                        type="button"
                                        onClick={(e) => onDismissNotification([item.id], e)}
                                        aria-label="Dismiss notification"
                                        title="Dismiss"
                                        className="w-7 h-7 -mr-1 rounded-full flex items-center justify-center text-[#7B8A9C] sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 hover:bg-[#EBF1F8] hover:text-[#15202E] transition-all cursor-pointer shrink-0"
                                      >
                                        <X className="w-3.5 h-3.5" strokeWidth={1.9} />
                                      </button>
                                    </div>
                                  </div>
                                </motion.div>
                              );
                            })}
                          </AnimatePresence>
                        </div>
                      </section>
                    ))
                  )}
                </LoadingTransition>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
