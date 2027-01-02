import React from "react";
import {
  Ban,
  Check,
  CheckCheck,
  ChevronDown,
  Clock,
  Download,
  FileText,
  Forward,
  Image as ImageIcon,
  Loader2,
  Mic,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Play,
  Reply,
  RotateCcw,
  Star,
  Swords,
  Video,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { UserProfile } from "../../types";
import type { CachedChatMessage } from "../../stores/appCacheStore";
import { formatCallHistoryEvent } from "../../utils/activityNotifications";
import { sanitizeDownloadFilename } from "../../utils/fileDownload";
import { getCloudinaryVideoPlaybackCandidates } from "../../utils/imageCompressor";
import { extractFirstUrl } from "../../utils/linkPreview";
import { safeLocalStorage } from "../../utils/safeStorage";
import { formatChatText } from "../../utils/textFormatter";
import { SmartImage } from "../SmartImage";
import { UserAvatar } from "../UserAvatar";
import { AudioWaveformPlayer } from "./AudioWaveformPlayer";
import { LinkPreviewCard } from "./LinkPreviewCard";

export interface MessageRowActions {
  onToggleSelect: (msgId: string) => void;
  onBubbleContextMenu: (e: React.MouseEvent, msg: CachedChatMessage) => void;
  onBubbleTouchStart: (e: React.TouchEvent, msg: CachedChatMessage) => void;
  onBubbleTouchMove: (e: React.TouchEvent, msg: CachedChatMessage) => void;
  onBubbleTouchEnd: (msg: CachedChatMessage) => void;
  onStartReply: (msg: CachedChatMessage) => void;
  onToggleActionsMenu: (msgId: string | null) => void;
  onReactToMessage: (msgId: string, emoji: string, clickCoords?: { x: number; y: number }) => void;
  onScrollToMessage: (replyToId: string) => void;
  onOpenViewOnce: (msg: CachedChatMessage) => void;
  onOpenFullscreenVideo: (url: string | null) => void;
  onOpenFullscreenImage: (url: string | null) => void;
  onDirectDownload: (key: string, url: string | undefined, fileName: string) => void;
  onSelectUser?: (userId: string) => void;
  onRetrySend: (msg: CachedChatMessage) => void;
  onInitiateVideoCall: () => void;
  onInitiateVoiceCall: () => void;
  onTriggerBurst: (emoji: string, coords: { x: number; y: number }, msgId: string) => void;
  onSetActiveReactionInfo: (info: { msgId: string; emoji: string } | null) => void;
  isHorizontalSwipeActive: () => boolean;
}

export interface MemoizedMessageRowProps {
  msg: CachedChatMessage;
  currentUserId: string;
  otherUserId: string;
  otherUserName: string;
  currentUserProfile: UserProfile | null;
  otherUserProfile: UserProfile | null;
  participantIds: string[];
  isSelf: boolean;
  isDeleted: boolean;
  isCallLog: boolean;
  isSameSender: boolean;
  showDateDivider: boolean;
  dateLabel: string;
  marginClass: string;
  isSelected: boolean;
  selectionMode: boolean;
  isHighlighted: boolean;
  isSwiping: boolean;
  swipeOffset: number;
  showReactionsPalette: boolean;
  activeReactionEmoji: string | null;
  downloadingKey: string | null;
  downloadedKey: string | null;
  isNewlyArrived: boolean;
  isLocallyConfirmedSent: boolean;
  hasOnStartCall: boolean;
  actionsRef: React.MutableRefObject<MessageRowActions>;
}

const formatRowMsgTime = (val: unknown): string => {
  if (!val) return "";
  let date: Date | null = null;
  if (typeof val === "number") {
    date = new Date(val < 1e11 ? val * 1000 : val);
  } else if (typeof val === "object" && val !== null && "toMillis" in val && typeof (val as { toMillis: () => number }).toMillis === "function") {
    date = new Date((val as { toMillis: () => number }).toMillis());
  } else if (typeof val === "object" && val !== null && "seconds" in val && typeof (val as { seconds: number }).seconds === "number") {
    const ts = val as { seconds: number; nanoseconds?: number };
    date = new Date(ts.seconds * 1000 + (ts.nanoseconds || 0) / 1e6);
  } else if (val instanceof Date) {
    date = val;
  } else if (typeof val === "string") {
    const parsed = Date.parse(val);
    if (!isNaN(parsed)) date = new Date(parsed);
  }
  if (!date || isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

const isRowEphemeralMedia = (m?: { isViewOnce?: boolean; viewMode?: string } | null): boolean =>
  Boolean(m && (m.isViewOnce || m.viewMode === "view_once" || m.viewMode === "allow_replay"));

const getRowViewMode = (m?: { viewMode?: string } | null): "view_once" | "allow_replay" =>
  m?.viewMode === "allow_replay" ? "allow_replay" : "view_once";

const getRowEphemeralViews = (m: CachedChatMessage, uid: string): number => {
  if (!uid) return 0;
  if (typeof m.replayCount?.[uid] === "number") return m.replayCount[uid];
  if (m.openedBy?.includes(uid)) return 1;
  return 0;
};

const MemoizedMessageRowInner: React.FC<MemoizedMessageRowProps> = ({
  msg: m,
  currentUserId,
  otherUserId,
  otherUserName,
  currentUserProfile,
  otherUserProfile,
  participantIds,
  isSelf,
  isDeleted,
  isCallLog,
  isSameSender,
  showDateDivider,
  dateLabel,
  marginClass,
  isSelected,
  selectionMode,
  isHighlighted,
  isSwiping,
  swipeOffset,
  showReactionsPalette,
  activeReactionEmoji,
  downloadingKey,
  downloadedKey,
  isNewlyArrived,
  isLocallyConfirmedSent,
  hasOnStartCall,
  actionsRef,
}) => {
  const docKey = `doc_${m.id}`;
  const isDownloading = downloadingKey === docKey;
  const isDownloaded = downloadedKey === docKey;

  return (
    <React.Fragment>
      {showDateDivider && (
        <div className="flex justify-center my-2.5 select-none pointer-events-none">
          <span
            style={{
              background: "var(--chat-date-bg)",
              color: "var(--chat-date-text)",
              borderColor: "var(--chat-date-border)",
            }}
            className="px-3 py-0.5 rounded-full text-[11px] font-medium tracking-tight border shadow-2xs backdrop-blur-md transition-colors duration-300"
          >
            {dateLabel}
          </span>
        </div>
      )}
      <div
        onClick={() => {
          if (selectionMode) {
            actionsRef.current.onToggleSelect(m.id);
          }
        }}
        className={`flex items-center w-full min-w-0 transition-colors ${
          isNewlyArrived ? "animate-slide-up" : ""
        } ${
          isSelected ? "bg-[#1B4370]/8 dark:bg-[#18181B]/20 px-1 py-1 rounded-lg" : ""
        } ${isCallLog ? "justify-center" : isSelf ? "justify-end" : "justify-start"} ${marginClass}`}
      >
        {/* Selection Checkbox (WhatsApp style) */}
        {selectionMode && (
          <div
            onClick={(e) => {
              e.stopPropagation();
              actionsRef.current.onToggleSelect(m.id);
            }}
            className={`shrink-0 cursor-pointer p-1.5 transition-transform ${
              isSelf && !isCallLog ? "order-last ml-2" : "order-first mr-2"
            }`}
          >
            <div
              className={`w-5 h-5 rounded-full border flex items-center justify-center transition-all ${
                isSelected
                  ? "bg-[#1B4370] border-[#1B4370] text-white shadow-xs scale-105"
                  : "border-[#7B8A9C] hover:border-[#526275] bg-transparent"
              }`}
            >
              <Check size={12} strokeWidth={3} className={isSelected ? "opacity-100" : "opacity-0"} />
            </div>
          </div>
        )}

        {isCallLog ? (
          (() => {
            const callTimeStr = formatRowMsgTime(m.createdAt || m.timestamp || m.clientTimestamp);
            const evt = formatCallHistoryEvent(m, currentUserId, callTimeStr);
            const isAlertTone = evt.isMissed || evt.isDeclined || evt.isFailed;

            return (
              <div
                id={`msg-bubble-${m.id}`}
                onContextMenu={(e) => actionsRef.current.onBubbleContextMenu(e, m)}
                style={{
                  background: "var(--chat-date-bg)",
                  color: "var(--chat-date-text)",
                  borderColor: "var(--chat-date-border)",
                }}
                className={`inline-flex items-center gap-2.5 px-3.5 py-2 rounded-2xl border backdrop-blur-md shadow-2xs max-w-[88%] sm:max-w-[340px] select-none transition-colors ${
                  isHighlighted ? "ring-2 ring-[var(--chat-accent)] ring-offset-2 ring-offset-transparent" : ""
                }`}
              >
                <div
                  style={
                    isAlertTone
                      ? {
                          background: "var(--chat-call-missed-recv-bg)",
                          color: "var(--chat-call-missed-recv-text)",
                        }
                      : {
                          background: "var(--chat-call-icon-recv-bg)",
                          color: "var(--chat-call-icon-recv-text)",
                        }
                  }
                  className="w-7 h-7 rounded-full flex items-center justify-center shrink-0"
                >
                  {isAlertTone ? (
                    <PhoneMissed size={14} strokeWidth={2.1} />
                  ) : evt.isOutgoing ? (
                    <PhoneOutgoing size={14} strokeWidth={2.1} />
                  ) : (
                    <PhoneIncoming size={14} strokeWidth={2.1} />
                  )}
                </div>

                <div className="min-w-0 flex-1 text-left">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <p
                      style={isAlertTone ? { color: "var(--chat-call-missed-recv-text)" } : undefined}
                      className="text-[12.5px] font-medium leading-tight truncate"
                    >
                      {evt.title}
                    </p>
                  </div>
                  {evt.subtitle && (
                    <p className="text-[11px] opacity-75 leading-tight mt-0.5 tabular-nums truncate">
                      {evt.subtitle}
                    </p>
                  )}
                </div>

                {(otherUserProfile || otherUserId) && hasOnStartCall && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (evt.isVideo) {
                        actionsRef.current.onInitiateVideoCall();
                      } else {
                        actionsRef.current.onInitiateVoiceCall();
                      }
                    }}
                    style={{ color: "var(--chat-call-icon-recv-text)" }}
                    className="w-7 h-7 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition shrink-0 cursor-pointer"
                    title="Call back"
                    aria-label="Call back"
                  >
                    {evt.isVideo ? <Video size={14} /> : <Phone size={14} />}
                  </button>
                )}
              </div>
            );
          })()
        ) : (
          /* Message Bubble Container with Swipe gesture */
          <div className={`flex flex-col relative max-w-[85%] sm:max-w-[75%] min-w-0 ${isSelf ? "items-end" : "items-start"}`}>
            {/* Swipe-to-reply Animated Visual Indicator */}
            {isSwiping && swipeOffset > 0 && (
              <div
                className="absolute -left-9 top-1/2 -translate-y-1/2 flex items-center justify-center pointer-events-none z-10"
                style={{
                  opacity: Math.min(1, swipeOffset / 25),
                  transform: `translateY(-50%) scale(${Math.min(1, swipeOffset / 32)})`,
                }}
              >
                <div
                  className={`w-7 h-7 rounded-full flex items-center justify-center shadow-md transition-colors ${
                    swipeOffset >= 36
                      ? "bg-[#1B4370] text-white dark:bg-white dark:text-[#15202E]"
                      : "bg-theme-surface text-theme-secondary border border-theme-border"
                  }`}
                >
                  <Reply size={13} />
                </div>
              </div>
            )}

            <div className={`group relative flex items-center gap-1.5 max-w-full min-w-0 ${isSelf ? "justify-end" : "justify-start"}`}>
              {/* Desktop/Web Hover Action Triggers (Self) */}
              {isSelf && !isDeleted && !selectionMode && (
                <div className="hidden md:flex opacity-0 group-hover:opacity-100 items-center gap-1 transition select-none mr-1 shrink-0">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      actionsRef.current.onStartReply(m);
                    }}
                    className="p-1 hover:bg-theme-surface rounded-lg text-theme-secondary hover:text-theme-text transition cursor-pointer"
                    title="Reply"
                  >
                    <Reply size={12} />
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      actionsRef.current.onToggleActionsMenu(showReactionsPalette ? null : m.id);
                    }}
                    className="p-1 hover:bg-theme-surface rounded-lg text-theme-secondary hover:text-theme-text transition cursor-pointer"
                    title="Actions"
                  >
                    <ChevronDown size={13} />
                  </button>
                </div>
              )}

              {/* The Bubble */}
              <div
                id={`msg-bubble-${m.id}`}
                onContextMenu={(e) => actionsRef.current.onBubbleContextMenu(e, m)}
                onTouchStart={(e) => actionsRef.current.onBubbleTouchStart(e, m)}
                onTouchMove={(e) => actionsRef.current.onBubbleTouchMove(e, m)}
                onTouchEnd={() => actionsRef.current.onBubbleTouchEnd(m)}
                onDoubleClick={(e) => {
                  if (isDeleted) return;
                  e.stopPropagation();
                  actionsRef.current.onReactToMessage(m.id, "❤️", { x: e.clientX, y: e.clientY });
                }}
                style={{
                  transform: isSwiping ? `translateX(${swipeOffset}px)` : "translateX(0px)",
                  transition:
                    isSwiping && actionsRef.current.isHorizontalSwipeActive()
                      ? "none"
                      : "transform 0.22s cubic-bezier(0.16, 1, 0.3, 1), background 0.28s ease, border-color 0.28s ease, color 0.22s ease, box-shadow 0.28s ease",
                  ...(isDeleted
                    ? {
                        background: "var(--chat-surface-elevated)",
                        color: "var(--chat-surface-subtext)",
                        borderColor: "var(--chat-surface-border)",
                      }
                    : isSelf
                    ? {
                        background: "var(--chat-sent-bg)",
                        color: "var(--chat-sent-text)",
                        borderColor: "var(--chat-sent-border)",
                        boxShadow: "var(--chat-sent-shadow)",
                      }
                    : {
                        background: "var(--chat-recv-bg)",
                        color: "var(--chat-recv-text)",
                        borderColor: "var(--chat-recv-border)",
                        boxShadow: "var(--chat-recv-shadow)",
                      }),
                }}
                className={`px-[12px] py-[7px] relative backdrop-blur-md border break-words leading-[1.38] text-[14px] font-normal min-w-0 max-w-full [overflow-wrap:anywhere] select-none [-webkit-touch-callout:none] [-webkit-user-select:none] [user-select:none] ${
                  isHighlighted ? "ring-2 ring-[var(--chat-accent)] ring-offset-2 ring-offset-transparent" : ""
                } ${
                  isDeleted
                    ? "italic rounded-[16px]"
                    : isSelf
                    ? isSameSender
                      ? "rounded-[16px]"
                      : "rounded-[16px] rounded-tr-[4px]"
                    : isSameSender
                    ? "rounded-[16px]"
                    : "rounded-[16px] rounded-tl-[4px]"
                } ${!isDeleted && m.reactions && Object.keys(m.reactions).length > 0 ? "mb-3.5" : ""}`}
              >
                {/* Forwarded Tag */}
                {m.isForwarded && !isDeleted && (
                  <div
                    style={{ color: isSelf ? "var(--chat-sent-meta)" : "var(--chat-recv-meta)" }}
                    className="flex items-center gap-1 text-[10.5px] italic mb-1 select-none"
                  >
                    <Forward size={11} className="shrink-0" />
                    <span>Forwarded</span>
                  </div>
                )}

                {/* Quoted Reply Anchor */}
                {m.replyToId && !isDeleted && (
                  <div
                    onClick={(e) => {
                      e.stopPropagation();
                      actionsRef.current.onScrollToMessage(m.replyToId!);
                    }}
                    style={{
                      background: isSelf ? "var(--chat-sent-reply-bg)" : "var(--chat-recv-reply-bg)",
                      borderLeftColor: isSelf ? "var(--chat-sent-tick-read)" : "var(--chat-accent)",
                      color: isSelf ? "var(--chat-sent-text)" : "var(--chat-recv-text)",
                    }}
                    className="mb-1.5 -mx-1 px-2.5 py-1.5 rounded-lg border-l-[3px] cursor-pointer transition hover:opacity-90 select-none flex flex-col gap-0.5 text-left min-w-0 max-w-full overflow-hidden"
                  >
                    <div
                      style={{ color: isSelf ? "var(--chat-sent-tick-read)" : "var(--chat-accent)" }}
                      className="flex items-center gap-1 text-[10.5px] font-semibold min-w-0"
                    >
                      <Reply size={10} className="shrink-0" />
                      <span className="truncate">
                        {m.replyToSenderName || (m.senderId === currentUserId ? "You" : otherUserName)}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] opacity-80 truncate font-normal min-w-0">
                      {m.replyToMedia === "image" && <ImageIcon size={11} className="shrink-0 opacity-85" />}
                      {m.replyToMedia === "audio" && <Mic size={11} className="shrink-0 opacity-85" />}
                      {m.replyToMedia === "file" && <FileText size={11} className="shrink-0 opacity-85" />}
                      <span className="truncate">{m.replyToText || "Message"}</span>
                    </div>
                  </div>
                )}

                {/* DELETED MESSAGE STATE */}
                {isDeleted ? (
                  <div
                    style={{ color: "var(--chat-surface-subtext)" }}
                    className="flex items-center gap-2 py-0.5 text-[13px] select-none"
                  >
                    <Ban size={14} className="shrink-0 opacity-70" />
                    <span>{isSelf ? "You deleted this message" : "This message was deleted"}</span>
                  </div>
                ) : (
                  <>
                    {/* Photo / Video Attachment (Ephemeral View Once / Allow Replay OR Keep in Chat) */}
                    {(m.imageUrl || m.videoUrl) &&
                      (isRowEphemeralMedia(m) ? (
                        (() => {
                          const isSender = m.senderId === currentUserId;
                          const mode = getRowViewMode(m);
                          const maxViews = mode === "allow_replay" ? 2 : 1;
                          const isVideoItem = Boolean(m.videoUrl || m.mediaType === "video");
                          const mediaLabel = isVideoItem ? "Video" : "Photo";
                          const otherParticipantId = participantIds.find((id) => id !== currentUserId) || "";

                          const recipientViews = otherParticipantId
                            ? getRowEphemeralViews(m, otherParticipantId)
                            : m.openedBy?.some((id: string) => id !== currentUserId)
                            ? 1
                            : 0;
                          const myViews = getRowEphemeralViews(m, currentUserId);
                          const viewsCount = isSender ? recipientViews : myViews;

                          const isExpired = viewsCount >= maxViews;
                          const canReplay = !isSender && mode === "allow_replay" && myViews === 1;

                          return (
                            <div
                              onClick={(e) => {
                                e.stopPropagation();
                                actionsRef.current.onOpenViewOnce(m);
                              }}
                              className={`flex items-center gap-2.5 sm:gap-3 px-3.5 py-2 sm:px-4 sm:py-2.5 rounded-2xl cursor-pointer select-none transition-all my-1 max-w-[255px] shadow-sm active:scale-[0.98] ${
                                isExpired
                                  ? isSender
                                    ? "bg-white/12 dark:bg-black/8 border border-white/15 dark:border-black/15 text-white/85 dark:text-[#15202E]/80"
                                    : "bg-[#EBF1F8] dark:bg-white/10 border border-[#CBD5E1] dark:border-white/12 text-[#526275] dark:text-[#CBD5E1]"
                                  : canReplay
                                  ? "bg-[#1B4370] border border-white/30 hover:border-white/50 text-white"
                                  : isSender
                                  ? "bg-[#1B4370] text-white dark:bg-[#EBF1F8] dark:text-[#15202E] border border-white/20 dark:border-black/15"
                                  : "bg-gradient-to-r from-[#235287] to-[#1B4370] border border-[#A88348]/50 hover:border-[#A88348] text-white shadow-[#1B4370]/15"
                              }`}
                              title={
                                isExpired
                                  ? `Opened ${mediaLabel.toLowerCase()}`
                                  : canReplay
                                  ? `Tap to replay ${mediaLabel.toLowerCase()}`
                                  : mode === "allow_replay"
                                  ? `Replayable ${mediaLabel.toLowerCase()}`
                                  : `View once ${mediaLabel.toLowerCase()}`
                              }
                            >
                              {/* Left Badge Icon */}
                              <div className="shrink-0">
                                {isExpired ? (
                                  <div className="w-7 h-7 rounded-full border border-dashed border-current flex items-center justify-center opacity-70">
                                    <div className="w-1.5 h-1.5 rounded-full bg-current" />
                                  </div>
                                ) : canReplay ? (
                                  <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-white/15 text-white border border-white/40 flex items-center justify-center">
                                    <RotateCcw size={14} />
                                  </div>
                                ) : mode === "allow_replay" ? (
                                  <div
                                    className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center ${
                                      isSender
                                        ? "bg-white/15 dark:bg-black/10 text-current border border-current/40"
                                        : "bg-[#A88348]/20 text-[#E5C992] border-2 border-[#A88348]"
                                    }`}
                                  >
                                    <RotateCcw size={14} />
                                  </div>
                                ) : (
                                  <div
                                    className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center font-bold text-xs shadow-xs ${
                                      isSender
                                        ? "bg-white/15 dark:bg-black/10 text-current border border-dashed border-current/50"
                                        : "bg-[#A88348]/20 text-[#E5C992] border-2 border-dashed border-[#A88348]"
                                    }`}
                                  >
                                    1
                                  </div>
                                )}
                              </div>

                              {/* Label + State */}
                              <div className="min-w-0 flex-1">
                                <div className={`font-bold text-[13px] leading-tight flex items-center gap-1.5 ${isExpired ? "opacity-90" : ""}`}>
                                  {isVideoItem && !isExpired && <Video size={13} className="shrink-0 opacity-90" />}
                                  <span>{isExpired ? "Opened" : canReplay ? "Tap to replay" : mediaLabel}</span>
                                  {!isExpired && !isSender && !canReplay && <span className="w-1.5 h-1.5 rounded-full bg-[#A88348]" />}
                                </div>
                                <div className={`text-[10.5px] mt-0.5 font-medium leading-tight ${isExpired ? "opacity-70" : "opacity-80"}`}>
                                  {isSender
                                    ? isExpired
                                      ? `Viewed · ${mediaLabel}`
                                      : mode === "allow_replay" && recipientViews === 1
                                      ? "Opened · 1 replay left"
                                      : mode === "allow_replay"
                                      ? "Delivered · Allow replay"
                                      : "Delivered · View once"
                                    : isExpired
                                    ? `${mediaLabel} expired`
                                    : canReplay
                                    ? `${mediaLabel} · Final replay`
                                    : mode === "allow_replay"
                                    ? "Tap to view · Allow replay"
                                    : "Tap to view · 1 view"}
                                </div>
                              </div>
                            </div>
                          );
                        })()
                      ) : m.videoUrl ? (
                        <div
                          className="relative max-w-[235px] max-h-[260px] rounded-xl overflow-hidden mb-1.5 cursor-pointer border border-white/10 shadow-sm bg-black group transition hover:scale-[1.01]"
                          onClick={(e) => {
                            e.stopPropagation();
                            actionsRef.current.onOpenFullscreenVideo(
                              getCloudinaryVideoPlaybackCandidates(m.videoUrl)[0] || m.videoUrl || null
                            );
                          }}
                        >
                          <video
                            src={getCloudinaryVideoPlaybackCandidates(m.videoUrl)[0] || m.videoUrl}
                            poster="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
                            muted
                            playsInline
                            preload="metadata"
                            className="w-full h-full max-h-[240px] object-cover pointer-events-none"
                          />
                          <div className="absolute inset-0 bg-black/25 group-hover:bg-black/35 transition flex items-center justify-center">
                            <div className="w-11 h-11 rounded-full bg-black/65 backdrop-blur-sm border border-white/25 flex items-center justify-center text-white shadow-lg">
                              <Play size={18} className="fill-white ml-0.5" />
                            </div>
                          </div>
                          <div className="absolute bottom-2 left-2 px-2 py-0.5 rounded-md bg-black/60 backdrop-blur-sm text-[10px] font-semibold text-white flex items-center gap-1">
                            <Video size={10} />
                            <span>Video</span>
                          </div>
                        </div>
                      ) : (
                        <div
                          className="max-w-[220px] max-h-[220px] rounded-xl overflow-hidden mb-1.5 cursor-pointer border border-white/5 shadow-sm transition hover:scale-[1.01]"
                          onClick={(e) => {
                            e.stopPropagation();
                            actionsRef.current.onOpenFullscreenImage(m.imageUrl || null);
                          }}
                        >
                          <SmartImage
                            src={m.imageUrl}
                            alt="attachment"
                            className="w-full h-full object-cover"
                            fallbackType="cover"
                            sizeType="standard"
                          />
                        </div>
                      ))}

                    {/* Audio Voice Note */}
                    {m.audioUrl && <AudioWaveformPlayer src={m.audioUrl} isSelf={isSelf} />}

                    {/* File Document Attachment */}
                    {m.fileUrl &&
                      (() => {
                        const safeFileName = sanitizeDownloadFilename(m.fileName, "attachment");
                        return (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              actionsRef.current.onDirectDownload(docKey, m.fileUrl, safeFileName);
                            }}
                            disabled={isDownloading}
                            style={{
                              background: isSelf ? "var(--chat-file-sent-bg)" : "var(--chat-file-recv-bg)",
                              borderColor: isSelf ? "var(--chat-file-sent-border)" : "var(--chat-file-recv-border)",
                            }}
                            className="flex items-center gap-2.5 p-2.5 rounded-xl border mt-1 w-full min-w-0 max-w-[280px] sm:max-w-xs cursor-pointer transition hover:opacity-95 active:scale-[0.99] text-left"
                            title={`Download ${safeFileName}`}
                          >
                            <div
                              style={{
                                background: isSelf ? "var(--chat-file-icon-sent-bg)" : "var(--chat-file-icon-recv-bg)",
                                color: isSelf ? "var(--chat-file-icon-sent-text)" : "var(--chat-file-icon-recv-text)",
                              }}
                              className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 transition-colors"
                            >
                              <FileText size={18} />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="text-[12.5px] font-semibold truncate leading-tight">{m.fileName || "attachment"}</p>
                              <p
                                style={{ color: isSelf ? "var(--chat-sent-meta)" : "var(--chat-recv-meta)" }}
                                className="text-[10.5px] font-mono mt-0.5"
                              >
                                {isDownloading
                                  ? "Downloading..."
                                  : isDownloaded
                                  ? "Saved to Downloads"
                                  : m.fileSize
                                  ? m.fileSize < 1024 * 1024
                                    ? `${(m.fileSize / 1024).toFixed(1)} KB`
                                    : `${(m.fileSize / (1024 * 1024)).toFixed(1)} MB`
                                  : "Document"}
                              </p>
                            </div>
                            <span
                              style={{
                                color: isSelf ? "var(--chat-download-icon-sent)" : "var(--chat-download-icon-recv)",
                              }}
                              className="w-9 h-9 rounded-full flex items-center justify-center transition shrink-0"
                            >
                              {isDownloading ? (
                                <Loader2
                                  size={16}
                                  style={{ color: isSelf ? "var(--chat-sent-tick-read)" : "var(--chat-accent)" }}
                                  className="animate-spin"
                                />
                              ) : isDownloaded ? (
                                <Check
                                  size={16}
                                  style={{ color: isSelf ? "var(--chat-sent-tick-read)" : "var(--chat-accent)" }}
                                />
                              ) : (
                                <Download size={16} />
                              )}
                            </span>
                          </button>
                        );
                      })()}

                    {/* Message text (strip auto-generated Face-Off share caption/URL so only user note shows) */}
                    {(() => {
                      const hasShare = Boolean(m.faceOffShare?.battleId) || Boolean(m.text && /[?&]faceoff=([A-Za-z0-9_-]{3,80})/.test(m.text));
                      if (!m.text) return null;
                      let displayText = m.text;
                      if (hasShare) {
                        displayText = m.text
                          .replace(/\n*\s*Check out this Skill Face-Off:[\s\S]*$/i, "")
                          .replace(/https?:\/\/[^\s]*[?&]faceoff=[^\s]*/gi, "")
                          .replace(/\?[?&]*faceoff=[A-Za-z0-9_%-]+/gi, "")
                          .trim();
                        if (
                          m.faceOffShare?.challengeTitle &&
                          displayText.endsWith(`${m.faceOffShare.challengeTitle} (${m.faceOffShare.skillName})`)
                        ) {
                          displayText = displayText
                            .slice(0, -`${m.faceOffShare.challengeTitle} (${m.faceOffShare.skillName})`.length)
                            .trim();
                        }
                      }
                      if (!displayText) return null;
                      return (
                        <p className="font-normal whitespace-pre-wrap text-[14.5px] leading-[1.44] tracking-[-0.008em] break-words [overflow-wrap:anywhere] min-w-0 max-w-full select-none [-webkit-touch-callout:none] [-webkit-user-select:none] [user-select:none] mb-1.5">
                          {formatChatText(displayText, (username) => actionsRef.current.onSelectUser?.(username))}
                        </p>
                      );
                    })()}

                    {/* Single Instagram-Reel-Style Shared Skill Face-Off Card */}
                    {!m.deleted &&
                      !m.isDeleted &&
                      (() => {
                        const share = m.faceOffShare;
                        const textFaceoffMatch =
                          !share && m.text
                            ? m.text.match(/[?&]faceoff=([A-Za-z0-9_-]{3,80})/)
                            : null;
                        const battleId = share?.battleId || textFaceoffMatch?.[1] || "";
                        if (!battleId) return null;

                        const openSharedChallenge = (e: React.MouseEvent) => {
                          e.stopPropagation();
                          try {
                            safeLocalStorage.setItem("swap_pending_faceoff_id", battleId);
                          } catch {
                            // INTENTIONAL: storage fallback
                          }
                          window.dispatchEvent(
                            new CustomEvent("swapskill:open-faceoff", {
                              detail: { battleId },
                            })
                          );
                        };

                        return (
                          <button
                            type="button"
                            onClick={openSharedChallenge}
                            aria-label={`View Challenge: ${share?.challengeTitle || "Skill Face-Off"}`}
                            className="group relative mt-0.5 mb-0.5 block w-[218px] sm:w-[238px] overflow-hidden rounded-[18px] bg-[#0F172A] text-left text-white shadow-[0_6px_22px_rgba(15,23,42,0.18)] ring-1 ring-black/[0.08] transition-transform duration-150 active:scale-[0.985] cursor-pointer"
                          >
                            {/* Cover / Video Preview Backdrop */}
                            <div className="relative h-[236px] sm:h-[252px] w-full overflow-hidden bg-gradient-to-br from-[#163A63] via-[#13243B] to-[#0B111E]">
                              {share?.videoUrl ? (
                                <video
                                  src={share.videoUrl}
                                  poster={share.thumbnailUrl || undefined}
                                  muted
                                  loop
                                  playsInline
                                  preload="metadata"
                                  className="h-full w-full object-cover object-center transition-transform duration-300 group-hover:scale-[1.03]"
                                />
                              ) : share?.thumbnailUrl ? (
                                <SmartImage
                                  src={share.thumbnailUrl}
                                  alt={share.challengeTitle || "Skill Face-Off"}
                                  fallbackType="cover"
                                  className="h-full w-full object-cover object-center transition-transform duration-300 group-hover:scale-[1.03]"
                                />
                              ) : (
                                <div className="flex h-full w-full flex-col items-center justify-center px-4 text-center">
                                  <div className="flex h-12 w-12 items-center justify-center rounded-full bg-white/12 ring-1 ring-white/20 backdrop-blur-sm">
                                    <Swords className="h-6 w-6 text-white" />
                                  </div>
                                </div>
                              )}

                              {/* Subtle Instagram-Style Top & Bottom Dark Overlay */}
                              <div
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black/75 via-black/30 to-transparent"
                              />
                              <div
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-x-0 bottom-0 h-36 bg-gradient-to-t from-black/90 via-black/55 to-transparent"
                              />

                              {/* Creator Profile Picture & Name */}
                              <div className="absolute inset-x-3 top-3 z-10 flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-2">
                                  <UserAvatar
                                    userId={share?.creatorId}
                                    src={share?.creatorPhoto}
                                    name={share?.creatorName || "Creator"}
                                    className="h-7 w-7 shrink-0 border border-white/40 shadow-sm"
                                  />
                                  <span className="truncate text-[12.5px] font-semibold text-white drop-shadow-xs">
                                    {share?.creatorName || "Skill Face-Off"}
                                  </span>
                                </div>
                                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-black/45 text-white/95 backdrop-blur-md">
                                  {share?.videoUrl ? (
                                    <Play className="h-3 w-3 fill-current ml-0.5" />
                                  ) : (
                                    <Swords className="h-3 w-3" />
                                  )}
                                </span>
                              </div>

                              {/* Bottom Challenge Title, Skill Category & View Challenge Action */}
                              <div className="absolute inset-x-3 bottom-3 z-10 space-y-2">
                                <div className="space-y-0.5">
                                  <p className="text-[10.5px] font-semibold uppercase tracking-[0.04em] text-white/80 truncate">
                                    {share?.skillName || "Skill Challenge"}
                                  </p>
                                  <p className="text-[14px] font-semibold leading-snug text-white line-clamp-2 drop-shadow-xs">
                                    {share?.challengeTitle || "Skill Face-Off Challenge"}
                                  </p>
                                </div>
                                <div className="inline-flex w-full items-center justify-center rounded-xl bg-white/95 px-3 py-1.5 text-[12px] font-semibold text-[#111827] shadow-sm transition group-hover:bg-white">
                                  View Challenge
                                </div>
                              </div>
                            </div>
                          </button>
                        );
                      })()}

                    {/* Rich Link Preview Card */}
                    {!m.deleted &&
                      !m.isDeleted &&
                      !m.faceOffShare &&
                      m.text &&
                      (() => {
                        const previewUrl = extractFirstUrl(m.text);
                        if (!previewUrl || /[?&]faceoff=/.test(previewUrl)) return null;
                        return <LinkPreviewCard url={previewUrl} isSelf={isSelf} />;
                      })()}
                  </>
                )}

                {/* Message Footer stats indicator */}
                <div
                  style={{ color: isSelf ? "var(--chat-sent-meta)" : "var(--chat-recv-meta)" }}
                  className="flex items-center justify-end gap-1 mt-0.5 text-[10.5px] select-none font-sans font-normal tracking-tight"
                >
                  {m.starredBy?.includes(currentUserId) && (
                    <Star
                      size={10}
                      style={{
                        color: isSelf ? "var(--chat-sent-tick-read)" : "var(--chat-accent)",
                        fill: isSelf ? "var(--chat-sent-tick-read)" : "var(--chat-accent)",
                      }}
                      className="shrink-0"
                    />
                  )}
                  {m.isEdited && !isDeleted && (
                    <span className="text-[10.5px] uppercase tracking-wider font-medium opacity-80 mr-0.5">Edited</span>
                  )}
                  <span>{formatRowMsgTime(m.createdAt || m.timestamp || m.clientTimestamp)}</span>
                  {isSelf && (
                    <span className="flex items-center shrink-0 ml-0.5">
                      {(() => {
                        const isPendingUploadOrWrite =
                          (Boolean(m._optimisticPending) ||
                            m.id.startsWith("optimistic_") ||
                            Boolean(m._hasPendingWrites)) &&
                          !isLocallyConfirmedSent;

                        if (m.sendError) {
                          return (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                actionsRef.current.onRetrySend(m);
                              }}
                              className="text-rose-400 text-[10.5px] hover:underline flex items-center gap-0.5 cursor-pointer font-semibold"
                              title="Sending failed. Tap to retry."
                            >
                              Retry ⚠️
                            </button>
                          );
                        }
                        if (isPendingUploadOrWrite) {
                          return <Clock size={10.5} style={{ color: "var(--chat-sent-tick)" }} title="Sending..." />;
                        }
                        if (m.isRead || m.status === "seen") {
                          return <CheckCheck size={13} style={{ color: "var(--chat-sent-tick-read)" }} title="Read" />;
                        }
                        if (m.status === "delivered") {
                          return <CheckCheck size={13} style={{ color: "var(--chat-sent-tick)" }} title="Delivered" />;
                        }
                        return <Check size={13} style={{ color: "var(--chat-sent-tick)" }} title="Sent" />;
                      })()}
                    </span>
                  )}
                </div>

                {/* Active Message Reactions tags */}
                {!isDeleted &&
                  m.reactions &&
                  Object.keys(m.reactions).length > 0 &&
                  (() => {
                    const grouped = {} as Record<string, { count: number; users: string[] }>;
                    (Object.entries(m.reactions) as [string, string][]).forEach(([userId, emoji]) => {
                      if (!emoji || typeof emoji !== "string") return;
                      const trimmed = emoji.trim();
                      if (/^[a-zA-Z0-9_\s]+$/.test(trimmed)) return;
                      if (!grouped[trimmed]) {
                        grouped[trimmed] = { count: 0, users: [] };
                      }
                      grouped[trimmed].count += 1;
                      grouped[trimmed].users.push(userId);
                    });

                    if (Object.keys(grouped).length === 0) return null;

                    return (
                      <div className={`absolute -bottom-3 ${isSelf ? "right-2" : "left-2"} flex flex-wrap gap-1 z-20 pointer-events-auto`}>
                        {Object.entries(grouped).map(([emoji, data]) => {
                          const hasReacted = m.reactions?.[currentUserId] === emoji;
                          const isPopupOpen = activeReactionEmoji === emoji;
                          return (
                            <div key={emoji} className="relative select-none">
                              <motion.button
                                initial={{ scale: 0, opacity: 0 }}
                                animate={{ scale: 1, opacity: 1 }}
                                exit={{ scale: 0, opacity: 0 }}
                                transition={{ type: "spring", stiffness: 460, damping: 20 }}
                                whileHover={{ scale: 1.12, y: -1 }}
                                whileTap={{ scale: 0.9 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isPopupOpen) {
                                    actionsRef.current.onSetActiveReactionInfo(null);
                                  } else {
                                    actionsRef.current.onTriggerBurst(emoji, { x: e.clientX, y: e.clientY }, m.id);
                                    actionsRef.current.onSetActiveReactionInfo({ msgId: m.id, emoji });
                                  }
                                }}
                                style={
                                  hasReacted
                                    ? {
                                        background: "var(--chat-reaction-active-bg)",
                                        borderColor: "var(--chat-reaction-active-border)",
                                        color: "var(--chat-reaction-text)",
                                      }
                                    : {
                                        background: "var(--chat-reaction-bg)",
                                        borderColor: "var(--chat-reaction-border)",
                                        color: "var(--chat-reaction-text)",
                                      }
                                }
                                className="h-[25px] px-2.5 rounded-full backdrop-blur-md flex items-center gap-1.5 transition-all duration-150 border cursor-pointer select-none shadow-sm"
                                title={`Reacted with ${emoji}`}
                              >
                                <motion.span
                                  key={`${emoji}-${data.count}`}
                                  initial={{ scale: 1.3 }}
                                  animate={{ scale: 1 }}
                                  transition={{ type: "spring", stiffness: 500, damping: 18 }}
                                  className="native-emoji text-[15px] leading-none inline-block"
                                >
                                  {emoji}
                                </motion.span>
                                {data.count > 1 && (
                                  <span className="font-semibold font-mono text-[10px] text-zinc-300">{data.count}</span>
                                )}
                              </motion.button>

                              {/* Glassmorphism Reaction Sheet Card */}
                              <AnimatePresence>
                                {isPopupOpen && (
                                  <>
                                    <div
                                      className="fixed inset-0 z-40 bg-transparent"
                                      onClick={(ev) => {
                                        ev.stopPropagation();
                                        actionsRef.current.onSetActiveReactionInfo(null);
                                      }}
                                    />
                                    <motion.div
                                      initial={{ opacity: 0, scale: 0.92, y: 6 }}
                                      animate={{ opacity: 1, scale: 1, y: 0 }}
                                      exit={{ opacity: 0, scale: 0.92, y: 6 }}
                                      transition={{ type: "spring", stiffness: 440, damping: 24 }}
                                      className={`absolute bottom-full mb-2 ${
                                        isSelf ? "right-0 origin-bottom-right" : "left-0 origin-bottom-left"
                                      } z-50 bg-[#161720]/98 backdrop-blur-2xl border border-white/15 rounded-2xl p-3 shadow-[0_18px_50px_rgba(0,0,0,0.85)] min-w-[200px] max-w-[250px] text-left select-none text-white`}
                                      onClick={(ev) => ev.stopPropagation()}
                                    >
                                      <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/10">
                                        <div className="flex items-center gap-1.5">
                                          <span className="native-emoji text-xl leading-none">{emoji}</span>
                                          <span className="text-[12px] font-semibold text-zinc-200">Reactions</span>
                                          <span className="text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-white/10 text-zinc-400">
                                            {data.count}
                                          </span>
                                        </div>
                                        <button
                                          type="button"
                                          onClick={(ev) => {
                                            ev.stopPropagation();
                                            actionsRef.current.onSetActiveReactionInfo(null);
                                          }}
                                          className="w-5 h-5 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer text-xs"
                                        >
                                          ✕
                                        </button>
                                      </div>

                                      <div className="flex flex-col gap-1.5 max-h-[120px] overflow-y-auto scrollbar-none py-0.5">
                                        {data.users.map((userId) => {
                                          const isCurrentUser = userId === currentUserId;
                                          const userName = isCurrentUser
                                            ? currentUserProfile?.fullName || "You"
                                            : otherUserProfile?.fullName || "Participant";

                                          return (
                                            <div
                                              key={userId}
                                              className="flex items-center justify-between py-1 px-1.5 rounded-xl hover:bg-white/5 transition-colors"
                                            >
                                              <div className="flex items-center gap-2 min-w-0 flex-1">
                                                <UserAvatar
                                                  user={isCurrentUser ? currentUserProfile : otherUserProfile}
                                                  userId={userId}
                                                  name={userName}
                                                  className="w-6 h-6 border border-white/20 shrink-0"
                                                />
                                                <div className="flex flex-col min-w-0">
                                                  <span className="text-[12px] font-medium text-zinc-100 truncate">
                                                    {userName}
                                                  </span>
                                                  {isCurrentUser && (
                                                    <span className="text-[10.5px] text-zinc-400 font-sans">Tap to remove</span>
                                                  )}
                                                </div>
                                              </div>
                                              <span className="native-emoji text-sm shrink-0 ml-1.5">{emoji}</span>
                                            </div>
                                          );
                                        })}
                                      </div>

                                      <button
                                        type="button"
                                        onClick={(ev) => {
                                          ev.stopPropagation();
                                          actionsRef.current.onReactToMessage(m.id, emoji, {
                                            x: ev.clientX,
                                            y: ev.clientY,
                                          });
                                          actionsRef.current.onSetActiveReactionInfo(null);
                                        }}
                                        className={`w-full mt-2 py-1.5 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-xs active:scale-95 ${
                                          hasReacted
                                            ? "bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/25"
                                            : "bg-white/15 hover:bg-white/25 text-white border border-white/25"
                                        }`}
                                      >
                                        {hasReacted ? "Remove Reaction" : `React with ${emoji}`}
                                      </button>
                                    </motion.div>
                                  </>
                                )}
                              </AnimatePresence>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
              </div>

              {/* Desktop/Web Hover Action Triggers (Recipient) */}
              {!isSelf && !isDeleted && !selectionMode && (
                <div className="hidden md:flex opacity-0 group-hover:opacity-100 items-center gap-1 transition select-none ml-1 shrink-0">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      actionsRef.current.onToggleActionsMenu(showReactionsPalette ? null : m.id);
                    }}
                    className="p-1 hover:bg-theme-surface rounded-lg text-theme-secondary hover:text-theme-text transition cursor-pointer"
                    title="Actions"
                  >
                    <ChevronDown size={13} />
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      actionsRef.current.onStartReply(m);
                    }}
                    className="p-1 hover:bg-theme-surface rounded-lg text-theme-secondary hover:text-theme-text transition cursor-pointer"
                    title="Reply"
                  >
                    <Reply size={12} />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </React.Fragment>
  );
};

function areReactionsEqual(
  a?: Record<string, string>,
  b?: Record<string, string>
): boolean {
  if (a === b) return true;
  const keysA = a ? Object.keys(a) : [];
  const keysB = b ? Object.keys(b) : [];
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (a![k] !== b![k]) return false;
  }
  return true;
}

function areProfileDisplayEqual(a: UserProfile | null, b: UserProfile | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.uid === b.uid && a.fullName === b.fullName && a.photoUrl === b.photoUrl;
}

export function areMessageRowPropsEqual(prev: MemoizedMessageRowProps, next: MemoizedMessageRowProps): boolean {
  const pm = prev.msg;
  const nm = next.msg;
  const docKey = `doc_${nm.id}`;

  return (
    pm.id === nm.id &&
    pm.clientMsgId === nm.clientMsgId &&
    pm.text === nm.text &&
    pm.status === nm.status &&
    Boolean(pm.isRead) === Boolean(nm.isRead) &&
    Boolean(pm.deleted) === Boolean(nm.deleted) &&
    Boolean(pm.isDeleted) === Boolean(nm.isDeleted) &&
    Boolean(pm.isEdited) === Boolean(nm.isEdited) &&
    Boolean(pm.isForwarded) === Boolean(nm.isForwarded) &&
    Boolean(pm.pinned) === Boolean(nm.pinned) &&
    Boolean(pm.isViewOnce) === Boolean(nm.isViewOnce) &&
    pm.viewMode === nm.viewMode &&
    Boolean(pm.isOpened) === Boolean(nm.isOpened) &&
    pm.imageUrl === nm.imageUrl &&
    pm.videoUrl === nm.videoUrl &&
    pm.audioUrl === nm.audioUrl &&
    pm.fileUrl === nm.fileUrl &&
    pm.fileName === nm.fileName &&
    pm.replyToId === nm.replyToId &&
    pm.replyToText === nm.replyToText &&
    pm.replyToSenderName === nm.replyToSenderName &&
    pm.replyToMedia === nm.replyToMedia &&
    pm.replyToImageUrl === nm.replyToImageUrl &&
    pm.faceOffShare?.battleId === nm.faceOffShare?.battleId &&
    pm.faceOffShare?.challengeTitle === nm.faceOffShare?.challengeTitle &&
    pm.faceOffShare?.creatorPhoto === nm.faceOffShare?.creatorPhoto &&
    pm.faceOffShare?.thumbnailUrl === nm.faceOffShare?.thumbnailUrl &&
    Boolean(pm.sendError) === Boolean(nm.sendError) &&
    Boolean(pm._optimisticPending) === Boolean(nm._optimisticPending) &&
    Boolean(pm._hasPendingWrites) === Boolean(nm._hasPendingWrites) &&
    areReactionsEqual(pm.reactions, nm.reactions) &&
    Boolean(pm.starredBy?.includes(prev.currentUserId)) === Boolean(nm.starredBy?.includes(next.currentUserId)) &&
    (pm.openedBy?.length || 0) === (nm.openedBy?.length || 0) &&
    (pm.deliveredTo?.length || 0) === (nm.deliveredTo?.length || 0) &&
    (pm.readBy?.length || 0) === (nm.readBy?.length || 0) &&
    pm.replayCount?.[prev.currentUserId] === nm.replayCount?.[next.currentUserId] &&
    (next.otherUserId ? pm.replayCount?.[prev.otherUserId] === nm.replayCount?.[next.otherUserId] : true) &&
    prev.isSelf === next.isSelf &&
    prev.isDeleted === next.isDeleted &&
    prev.isCallLog === next.isCallLog &&
    prev.isSameSender === next.isSameSender &&
    prev.showDateDivider === next.showDateDivider &&
    prev.dateLabel === next.dateLabel &&
    prev.marginClass === next.marginClass &&
    prev.isSelected === next.isSelected &&
    prev.selectionMode === next.selectionMode &&
    prev.isHighlighted === next.isHighlighted &&
    prev.isSwiping === next.isSwiping &&
    (prev.isSwiping ? prev.swipeOffset : 0) === (next.isSwiping ? next.swipeOffset : 0) &&
    prev.showReactionsPalette === next.showReactionsPalette &&
    prev.activeReactionEmoji === next.activeReactionEmoji &&
    (prev.downloadingKey === docKey) === (next.downloadingKey === docKey) &&
    (prev.downloadedKey === docKey) === (next.downloadedKey === docKey) &&
    prev.isNewlyArrived === next.isNewlyArrived &&
    prev.isLocallyConfirmedSent === next.isLocallyConfirmedSent &&
    prev.otherUserName === next.otherUserName &&
    areProfileDisplayEqual(prev.currentUserProfile, next.currentUserProfile) &&
    areProfileDisplayEqual(prev.otherUserProfile, next.otherUserProfile) &&
    prev.hasOnStartCall === next.hasOnStartCall
  );
}

export const MemoizedMessageRow = React.memo(MemoizedMessageRowInner, areMessageRowPropsEqual);
