import React, { useState, useEffect, useCallback, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  X,
  ChevronLeft,
  Phone,
  Video,
  Search,
  Bell,
  BellOff,
  Pin,
  Palette,
  Star,
  Image as ImageIcon,
  ShieldCheck,
  Ban,
  ShieldAlert,
  ChevronRight,
  Lock,
  User,
  Copy,
  Check,
  Share2,
  CheckCircle2,
  MapPin,
} from "lucide-react";
import { SmartImage } from "../SmartImage";
import { UserProfile } from "../../types";
import { safeLocalStorage } from "../../utils/safeStorage";
import { triggerHapticFeedback } from "../../utils/sound";

export interface ChatInfoModalProps {
  isOpen: boolean;
  onClose: () => void;
  otherUserProfile: UserProfile | null;
  otherUserPresence?: {
    status?: "online" | "offline";
    lastSeen?: any;
  } | null;
  formatLastSeen: (ts: any) => string;
  onVoiceCall?: () => void;
  onVideoCall?: () => void;
  onSearchInChat?: () => void;
  onOpenGallery?: () => void;
  onOpenStarred?: () => void;
  onOpenWallpaper?: () => void;
  isPinned?: boolean;
  isMuted?: boolean;
  isArchived?: boolean;
  isBlocked?: boolean;
  onTogglePin?: () => void;
  onToggleMute?: () => void;
  onToggleArchive?: () => void;
  onToggleBlock?: () => void;
  onReportUser?: () => void;
  onViewProfile?: (uid: string) => void;
  sharedMediaThumbnails?: string[];
  totalMediaCount?: number;
  totalDocsCount?: number;
  totalLinksCount?: number;
  totalStarredCount?: number;
}

export const ChatInfoModal: React.FC<ChatInfoModalProps> = ({
  isOpen,
  onClose,
  otherUserProfile,
  otherUserPresence,
  formatLastSeen,
  onVoiceCall,
  onVideoCall,
  onSearchInChat,
  onOpenGallery,
  onOpenStarred,
  onOpenWallpaper,
  isPinned = false,
  isMuted = false,
  isBlocked = false,
  onTogglePin,
  onToggleMute,
  onToggleBlock,
  onReportUser,
  onViewProfile,
  sharedMediaThumbnails = [],
  totalMediaCount = 0,
  totalDocsCount = 0,
  totalLinksCount = 0,
  totalStarredCount = 0,
}) => {
  const [copiedUsername, setCopiedUsername] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Synchronized optimistic state for Pin and Mute toggles to ensure immediate reactive UI
  const [localPinned, setLocalPinned] = useState<boolean>(isPinned);
  const [localMuted, setLocalMuted] = useState<boolean>(isMuted);

  useEffect(() => {
    setLocalPinned(isPinned);
  }, [isPinned]);

  useEffect(() => {
    setLocalMuted(isMuted);
  }, [isMuted]);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 2200);
  }, []);

  // Dismiss on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  const isOnline = otherUserPresence?.status === "online";
  const statusLabel = isOnline ? "Active now" : formatLastSeen(otherUserPresence?.lastSeen);

  const handleCopyUsername = () => {
    if (!otherUserProfile?.username) return;
    triggerHapticFeedback("light");
    const uname = `@${otherUserProfile.username}`;
    try {
      navigator.clipboard.writeText(uname);
      setCopiedUsername(true);
      showToast(`Copied ${uname}`);
      setTimeout(() => setCopiedUsername(false), 2000);
    } catch (_) {}
  };

  const handleShareContact = () => {
    triggerHapticFeedback("medium");
    const shareText = `Connect with ${otherUserProfile?.fullName || "Member"} on SwapSkill: ${window.location.origin}`;
    try {
      if (navigator.share) {
        navigator.share({
          title: otherUserProfile?.fullName || "SwapSkill Member",
          text: shareText,
          url: window.location.href,
        }).catch(() => {});
      } else {
        navigator.clipboard.writeText(shareText);
        setCopiedLink(true);
        showToast("Contact link copied to clipboard");
        setTimeout(() => setCopiedLink(false), 2000);
      }
    } catch (_) {}
  };

  /**
   * Pre-cache full profile before navigating to ensure 0ms instantaneous rendering
   */
  const handleOpenFullProfile = () => {
    if (!otherUserProfile?.uid) return;
    triggerHapticFeedback("medium");

    // Instantly hydrate multi-tier profile cache
    try {
      safeLocalStorage.setItem("swap_cached_profile", JSON.stringify(otherUserProfile));
      safeLocalStorage.setItem(`swap_cached_profile_${otherUserProfile.uid}`, JSON.stringify(otherUserProfile));
      const raw = safeLocalStorage.getItem("swap_cache_profiles_map");
      const map = raw ? JSON.parse(raw) : {};
      map[otherUserProfile.uid] = otherUserProfile;
      safeLocalStorage.setItem("swap_cache_profiles_map", JSON.stringify(map));
    } catch (_) {}

    onClose();
    if (onViewProfile) {
      onViewProfile(otherUserProfile.uid);
    }
  };

  // Immediate reactive toggle for Pin
  const handleTogglePinAction = () => {
    triggerHapticFeedback("light");
    const nextPinned = !localPinned;
    setLocalPinned(nextPinned);
    showToast(nextPinned ? "Conversation pinned to top" : "Conversation unpinned");
    onTogglePin?.();
  };

  // Immediate reactive toggle for Mute
  const handleToggleMuteAction = () => {
    triggerHapticFeedback("light");
    const nextMuted = !localMuted;
    setLocalMuted(nextMuted);
    showToast(nextMuted ? "Notifications muted" : "Notifications unmuted");
    onToggleMute?.();
  };

  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const [dragOffsetX, setDragOffsetX] = useState(0);

  const isMobileScreen = typeof window !== "undefined" && window.innerWidth < 640;
  const totalSharedItems = totalMediaCount + totalDocsCount + totalLinksCount;

  return (
    <AnimatePresence>
      {isOpen && (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Contact Information"
        className="fixed inset-0 z-[120] flex items-stretch sm:items-center justify-center p-0 sm:p-5 overflow-hidden select-none font-sans"
      >
        {/* Subtle Backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: "easeOut" }}
          onClick={onClose}
          className="fixed inset-0 bg-[#0D0D0F]/50 sm:backdrop-blur-sm cursor-pointer"
        />

        {/* Full-screen horizontal push on mobile, centered sheet on desktop */}
        <motion.div
          initial={isMobileScreen ? { x: "100%" } : { opacity: 0, y: 16, scale: 0.98 }}
          animate={isMobileScreen ? { x: dragOffsetX } : { opacity: 1, y: 0, scale: 1 }}
          exit={isMobileScreen ? { x: "100%" } : { opacity: 0, y: 16, scale: 0.98 }}
          transition={
            dragOffsetX > 0
              ? { duration: 0 }
              : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }
          }
          onTouchStart={(e) => {
            if (!isMobileScreen) return;
            const t = e.touches[0];
            if (t && t.clientX <= 32) {
              touchStartRef.current = { x: t.clientX, y: t.clientY, time: Date.now() };
            } else {
              touchStartRef.current = null;
            }
          }}
          onTouchMove={(e) => {
            if (!touchStartRef.current) return;
            const t = e.touches[0];
            const dx = t.clientX - touchStartRef.current.x;
            const dy = t.clientY - touchStartRef.current.y;
            if (dx > 8 && Math.abs(dx) > Math.abs(dy)) {
              setDragOffsetX(Math.max(0, dx));
            }
          }}
          onTouchEnd={(e) => {
            if (!touchStartRef.current) {
              if (dragOffsetX > 0) setDragOffsetX(0);
              return;
            }
            const t = e.changedTouches[0];
            const dx = t ? t.clientX - touchStartRef.current.x : dragOffsetX;
            const dt = Date.now() - touchStartRef.current.time;
            const velocity = dx / Math.max(dt, 16);
            touchStartRef.current = null;
            setDragOffsetX(0);
            if (dx > 90 || (dx > 45 && velocity > 0.45)) {
              onClose();
            }
          }}
          className="relative z-10 w-full sm:max-w-[440px] h-full sm:h-[86vh] sm:max-h-[760px] bg-[#F7F4EE] dark:bg-[#121316] text-[#0D0D0F] dark:text-[#F7F4EE] sm:border sm:border-[#E8E4DB] sm:dark:border-neutral-800 rounded-none sm:rounded-[28px] shadow-[0_24px_70px_rgba(13,13,15,0.22)] flex flex-col overflow-hidden transform-gpu will-change-transform"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Top Bar Header */}
          <div className="flex items-center justify-between px-4 sm:px-5 pt-[max(env(safe-area-inset-top,0px),12px)] sm:pt-3.5 pb-3 border-b border-[#E8E4DB] dark:border-neutral-800 shrink-0 bg-[#FFFFFF]/95 dark:bg-[#17181C]/95 backdrop-blur-md relative z-20">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onClose}
                className="sm:hidden w-10 h-10 -ml-1.5 rounded-full hover:bg-[#F7F4EE] dark:hover:bg-neutral-800 active:scale-95 text-[#0D0D0F] dark:text-zinc-200 flex items-center justify-center transition cursor-pointer"
                aria-label="Back to chat"
              >
                <ChevronLeft size={22} />
              </button>
              <h3 className="text-[16px] font-semibold tracking-tight text-[#0D0D0F] dark:text-white">
                Contact info
              </h3>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleShareContact}
                className="w-10 h-10 rounded-full hover:bg-[#F7F4EE] dark:hover:bg-neutral-800 active:scale-95 text-[#52525B] hover:text-[#0D0D0F] dark:text-zinc-300 dark:hover:text-white flex items-center justify-center transition cursor-pointer"
                title="Share Contact"
                aria-label="Share Contact"
              >
                {copiedLink ? <Check size={17} className="text-emerald-600 dark:text-emerald-400" /> : <Share2 size={17} />}
              </button>

              <button
                type="button"
                onClick={onClose}
                className="hidden sm:flex w-10 h-10 -mr-1 rounded-full hover:bg-[#F7F4EE] dark:hover:bg-neutral-800 active:scale-95 text-[#52525B] hover:text-[#0D0D0F] dark:text-zinc-300 dark:hover:text-white items-center justify-center transition cursor-pointer"
                aria-label="Close contact info"
                title="Close"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          {/* Floating Toast Feedback */}
          <AnimatePresence>
            {toastMessage && (
              <motion.div
                initial={{ opacity: 0, y: -8, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.96 }}
                className="absolute top-14 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-full bg-[#0D0D0F] dark:bg-[#F7F4EE] text-[#F7F4EE] dark:text-[#0D0D0F] text-[12px] font-medium shadow-lg flex items-center gap-1.5 pointer-events-none whitespace-nowrap"
              >
                <CheckCircle2 size={13} className="text-emerald-400 dark:text-emerald-600 shrink-0" />
                <span>{toastMessage}</span>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Scrollable Body */}
          <div
            className="flex-1 overflow-y-auto px-4 sm:px-5 pt-6 space-y-4 scrollbar-none relative z-10"
            style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 28px)" }}
          >
            {/* User Profile Hero */}
            <div className="flex flex-col items-center text-center pb-1">
              <div className="relative mb-3.5">
                <div className="w-24 h-24 rounded-full overflow-hidden ring-1 ring-[#E8E4DB] dark:ring-neutral-700 bg-[#EFEAE0] dark:bg-neutral-800 shadow-sm">
                  <SmartImage
                    src={otherUserProfile?.photoUrl || otherUserProfile?.profilePhotoUrl}
                    alt={otherUserProfile?.fullName || "User"}
                    className="w-full h-full object-cover"
                    fallbackType="profile"
                    fullName={otherUserProfile?.fullName}
                  />
                </div>

                {isOnline && (
                  <span
                    aria-label="Active now"
                    className="absolute bottom-0.5 right-0.5 w-4 h-4 rounded-full bg-emerald-500 ring-[2.5px] ring-[#F7F4EE] dark:ring-[#121316]"
                  />
                )}
              </div>

              {/* Full Name & Verified Badge */}
              <div className="flex items-center justify-center gap-1.5 px-2">
                <h2 className="text-[22px] font-bold text-[#0D0D0F] dark:text-white tracking-tight leading-snug">
                  {otherUserProfile?.fullName || "SwapSkill Member"}
                </h2>
                <span title="Verified Member" className="inline-flex">
                  <ShieldCheck size={18} className="text-[#9A7A42] dark:text-[#C9A96E] shrink-0" />
                </span>
              </div>

              {/* Quiet Username Line with Quick Copy */}
              {otherUserProfile?.username && (
                <button
                  type="button"
                  onClick={handleCopyUsername}
                  className="inline-flex items-center gap-1.5 text-[13px] text-[#71717A] dark:text-zinc-400 hover:text-[#0D0D0F] dark:hover:text-white font-medium mt-0.5 px-2.5 py-1 rounded-lg hover:bg-[#EFEAE0]/70 dark:hover:bg-white/[0.04] active:scale-95 transition cursor-pointer group"
                  title="Tap to copy username"
                >
                  <span>@{otherUserProfile.username}</span>
                  {copiedUsername ? (
                    <Check size={12} className="text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy size={12} className="opacity-60 group-hover:opacity-100 transition-opacity" />
                  )}
                </button>
              )}

              {/* Clean Presence & City Line */}
              {(statusLabel || otherUserProfile?.city) && (
                <div className="flex items-center justify-center flex-wrap gap-x-1.5 gap-y-0.5 text-[12px] text-[#71717A] dark:text-zinc-400 mt-1">
                  {statusLabel && (
                    <span className={isOnline ? "text-emerald-600 dark:text-emerald-400 font-medium" : ""}>
                      {statusLabel}
                    </span>
                  )}
                  {statusLabel && otherUserProfile?.city && (
                    <span aria-hidden="true" className="text-[#D4CEC2] dark:text-zinc-600">·</span>
                  )}
                  {otherUserProfile?.city && (
                    <span className="inline-flex items-center gap-1">
                      <MapPin size={11.5} className="opacity-70 shrink-0" />
                      <span>{otherUserProfile.city}</span>
                    </span>
                  )}
                </div>
              )}

              {/* Unboxed Editorial Bio */}
              {otherUserProfile?.bio && (
                <p className="mt-3 text-[13.5px] text-[#52525B] dark:text-zinc-300 leading-relaxed max-w-[310px]">
                  {otherUserProfile.bio}
                </p>
              )}

              {/* Clean Unboxed Skills Summary */}
              {((otherUserProfile?.skillsToTeach && otherUserProfile.skillsToTeach.length > 0) ||
                (otherUserProfile?.skillsToLearn && otherUserProfile.skillsToLearn.length > 0)) && (
                <div className="mt-2.5 flex flex-col items-center gap-0.5 text-[12px] text-[#71717A] dark:text-zinc-400 max-w-xs">
                  {otherUserProfile.skillsToTeach && otherUserProfile.skillsToTeach.length > 0 && (
                    <p className="leading-snug">
                      <span className="font-semibold text-[#0D0D0F] dark:text-zinc-200">Teaches</span>{" "}
                      {otherUserProfile.skillsToTeach.slice(0, 3).join(" · ")}
                    </p>
                  )}
                  {otherUserProfile.skillsToLearn && otherUserProfile.skillsToLearn.length > 0 && (
                    <p className="leading-snug">
                      <span className="font-semibold text-[#0D0D0F] dark:text-zinc-200">Wants</span>{" "}
                      {otherUserProfile.skillsToLearn.slice(0, 2).join(" · ")}
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Quick Actions Row (Single-Level Surface Tiles) */}
            <div className="grid grid-cols-4 gap-2">
              {onVoiceCall && (
                <button
                  type="button"
                  onClick={() => {
                    triggerHapticFeedback("medium");
                    onClose();
                    onVoiceCall();
                  }}
                  className="min-h-[64px] flex flex-col items-center justify-center gap-1.5 py-2.5 px-1 rounded-2xl bg-[#FFFFFF] dark:bg-[#17181C] hover:bg-[#FAF8F4] dark:hover:bg-[#1D1F25] active:scale-[0.97] border border-[#E8E4DB] dark:border-neutral-800 transition cursor-pointer"
                  title="Voice Call"
                >
                  <Phone size={18} className="text-[#0D0D0F] dark:text-zinc-100" />
                  <span className="text-[11.5px] font-medium text-[#0D0D0F] dark:text-zinc-200">Audio</span>
                </button>
              )}

              {onVideoCall && (
                <button
                  type="button"
                  onClick={() => {
                    triggerHapticFeedback("medium");
                    onClose();
                    onVideoCall();
                  }}
                  className="min-h-[64px] flex flex-col items-center justify-center gap-1.5 py-2.5 px-1 rounded-2xl bg-[#FFFFFF] dark:bg-[#17181C] hover:bg-[#FAF8F4] dark:hover:bg-[#1D1F25] active:scale-[0.97] border border-[#E8E4DB] dark:border-neutral-800 transition cursor-pointer"
                  title="Video Call"
                >
                  <Video size={18} className="text-[#0D0D0F] dark:text-zinc-100" />
                  <span className="text-[11.5px] font-medium text-[#0D0D0F] dark:text-zinc-200">Video</span>
                </button>
              )}

              {onSearchInChat && (
                <button
                  type="button"
                  onClick={() => {
                    triggerHapticFeedback("light");
                    onClose();
                    onSearchInChat();
                  }}
                  className="min-h-[64px] flex flex-col items-center justify-center gap-1.5 py-2.5 px-1 rounded-2xl bg-[#FFFFFF] dark:bg-[#17181C] hover:bg-[#FAF8F4] dark:hover:bg-[#1D1F25] active:scale-[0.97] border border-[#E8E4DB] dark:border-neutral-800 transition cursor-pointer"
                  title="Search Messages"
                >
                  <Search size={18} className="text-[#0D0D0F] dark:text-zinc-100" />
                  <span className="text-[11.5px] font-medium text-[#0D0D0F] dark:text-zinc-200">Search</span>
                </button>
              )}

              {onToggleMute && (
                <button
                  type="button"
                  onClick={handleToggleMuteAction}
                  className="min-h-[64px] flex flex-col items-center justify-center gap-1.5 py-2.5 px-1 rounded-2xl bg-[#FFFFFF] dark:bg-[#17181C] hover:bg-[#FAF8F4] dark:hover:bg-[#1D1F25] active:scale-[0.97] border border-[#E8E4DB] dark:border-neutral-800 transition cursor-pointer"
                  title={localMuted ? "Unmute Notifications" : "Mute Notifications"}
                >
                  {localMuted ? (
                    <BellOff size={18} className="text-[#9A7A42] dark:text-[#C9A96E]" />
                  ) : (
                    <Bell size={18} className="text-[#0D0D0F] dark:text-zinc-100" />
                  )}
                  <span className="text-[11.5px] font-medium text-[#0D0D0F] dark:text-zinc-200">
                    {localMuted ? "Unmute" : "Mute"}
                  </span>
                </button>
              )}
            </div>

            {/* Full Profile Row */}
            {onViewProfile && otherUserProfile?.uid && (
              <button
                type="button"
                onClick={handleOpenFullProfile}
                className="w-full min-h-[56px] rounded-2xl bg-[#FFFFFF] dark:bg-[#17181C] border border-[#E8E4DB] dark:border-neutral-800 px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer hover:bg-[#FAF8F4] dark:hover:bg-[#1D1F25] active:scale-[0.99] transition text-left group"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <User size={18} className="text-[#9A7A42] dark:text-[#C9A96E] shrink-0" />
                  <div className="min-w-0">
                    <span className="text-[14px] font-medium text-[#0D0D0F] dark:text-white block leading-snug">
                      Full Profile & Skills
                    </span>
                    <p className="text-[12px] text-[#71717A] dark:text-zinc-400 truncate mt-0.5">
                      Reviews, portfolio & swap history
                    </p>
                  </div>
                </div>
                <ChevronRight size={16} className="text-[#A1A1AA] dark:text-zinc-500 group-hover:translate-x-0.5 transition-transform shrink-0" />
              </button>
            )}

            {/* Shared Media, Docs & Links */}
            <div className="rounded-2xl bg-[#FFFFFF] dark:bg-[#17181C] border border-[#E8E4DB] dark:border-neutral-800 overflow-hidden">
              <button
                type="button"
                onClick={() => {
                  triggerHapticFeedback("light");
                  onClose();
                  onOpenGallery?.();
                }}
                className="w-full min-h-[54px] px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-[#FAF8F4] dark:hover:bg-[#1D1F25] transition cursor-pointer text-left group"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <ImageIcon size={18} className="text-[#52525B] dark:text-zinc-400 shrink-0" />
                  <span className="text-[14px] font-medium text-[#0D0D0F] dark:text-white truncate">
                    Media, Docs & Links
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-[13px] text-[#71717A] dark:text-zinc-400 shrink-0">
                  <span className="tabular-nums font-medium">{totalSharedItems}</span>
                  <ChevronRight size={16} className="text-[#A1A1AA] dark:text-zinc-500 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>

              {sharedMediaThumbnails && sharedMediaThumbnails.length > 0 && (
                <div
                  onClick={() => {
                    triggerHapticFeedback("light");
                    onClose();
                    onOpenGallery?.();
                  }}
                  className="grid grid-cols-4 gap-1.5 px-4 pb-3.5 cursor-pointer"
                >
                  {sharedMediaThumbnails.slice(0, 4).map((url, idx) => {
                    const isVid =
                      /^data:video\//i.test(url) ||
                      /\.(mp4|webm|mov|m4v|3gp)(\?|$)/i.test(url) ||
                      url.includes("/video/upload/");
                    return (
                      <div
                        key={idx}
                        className="aspect-square rounded-xl overflow-hidden bg-[#EFEAE0] dark:bg-neutral-800 relative group/thumb"
                      >
                        {isVid ? (
                          <>
                            <video
                              src={url}
                              muted
                              playsInline
                              preload="metadata"
                              className="w-full h-full object-cover group-hover/thumb:scale-105 transition-transform duration-200"
                            />
                            <div className="absolute inset-0 flex items-center justify-center bg-black/25 pointer-events-none">
                              <div className="w-6 h-6 rounded-full bg-black/60 flex items-center justify-center text-white text-[9px]">
                                ▶
                              </div>
                            </div>
                          </>
                        ) : (
                          <img
                            src={url}
                            alt="Shared preview"
                            className="w-full h-full object-cover group-hover/thumb:scale-105 transition-transform duration-200"
                          />
                        )}
                        {idx === 3 && sharedMediaThumbnails.length > 4 && (
                          <div className="absolute inset-0 bg-[#0D0D0F]/55 backdrop-blur-2xs flex items-center justify-center text-white text-xs font-semibold tabular-nums">
                            +{sharedMediaThumbnails.length - 3}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Conversation Preferences */}
            <div className="rounded-2xl bg-[#FFFFFF] dark:bg-[#17181C] border border-[#E8E4DB] dark:border-neutral-800 overflow-hidden divide-y divide-[#EFECE4] dark:divide-neutral-800/80">
              {onOpenWallpaper && (
                <button
                  type="button"
                  onClick={() => {
                    triggerHapticFeedback("light");
                    onClose();
                    onOpenWallpaper();
                  }}
                  className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#FAF8F4] dark:hover:bg-[#1D1F25] transition cursor-pointer group"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <Palette size={18} className="text-[#52525B] dark:text-zinc-400 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-[14px] font-medium text-[#0D0D0F] dark:text-white leading-snug">
                        Chat Wallpaper
                      </p>
                      <p className="text-[12px] text-[#71717A] dark:text-zinc-400 truncate mt-0.5">
                        Custom theme for this conversation
                      </p>
                    </div>
                  </div>
                  <ChevronRight size={16} className="text-[#A1A1AA] dark:text-zinc-500 group-hover:translate-x-0.5 transition-transform shrink-0" />
                </button>
              )}

              {onOpenStarred && (
                <button
                  type="button"
                  onClick={() => {
                    triggerHapticFeedback("light");
                    onClose();
                    onOpenStarred();
                  }}
                  className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#FAF8F4] dark:hover:bg-[#1D1F25] transition cursor-pointer group"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <Star size={18} className="text-[#9A7A42] dark:text-[#C9A96E] shrink-0" />
                    <span className="text-[14px] font-medium text-[#0D0D0F] dark:text-white truncate">
                      Starred Messages
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[13px] text-[#71717A] dark:text-zinc-400 shrink-0">
                    <span className="tabular-nums font-medium">{totalStarredCount}</span>
                    <ChevronRight size={16} className="text-[#A1A1AA] dark:text-zinc-500 group-hover:translate-x-0.5 transition-transform" />
                  </div>
                </button>
              )}

              {onTogglePin && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={localPinned}
                  onClick={handleTogglePinAction}
                  className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#FAF8F4] dark:hover:bg-[#1D1F25] transition cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <Pin
                      size={18}
                      className={`shrink-0 transition-transform ${
                        localPinned
                          ? "text-[#9A7A42] dark:text-[#C9A96E] rotate-45"
                          : "text-[#52525B] dark:text-zinc-400"
                      }`}
                    />
                    <span className="text-[14px] font-medium text-[#0D0D0F] dark:text-white truncate">
                      Pin Conversation
                    </span>
                  </div>

                  <div
                    className={`w-11 h-6 flex items-center rounded-full p-0.5 transition-colors duration-200 shrink-0 ${
                      localPinned ? "bg-[#0D0D0F] dark:bg-[#C9A96E]" : "bg-[#E2DDD2] dark:bg-neutral-700"
                    }`}
                  >
                    <div
                      className={`bg-white dark:bg-[#121316] w-5 h-5 rounded-full shadow-xs transform transition-transform duration-200 ${
                        localPinned ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </div>
                </button>
              )}
            </div>

            {/* Block & Report Group */}
            {(onToggleBlock || onReportUser) && (
              <div className="rounded-2xl bg-[#FFFFFF] dark:bg-[#17181C] border border-[#E8E4DB] dark:border-neutral-800 overflow-hidden divide-y divide-[#EFECE4] dark:divide-neutral-800/80">
                {onToggleBlock && (
                  <button
                    type="button"
                    onClick={() => {
                      triggerHapticFeedback("medium");
                      onClose();
                      onToggleBlock();
                    }}
                    className="w-full min-h-[52px] px-4 py-3 flex items-center gap-3.5 text-left hover:bg-rose-50/70 dark:hover:bg-rose-950/25 text-rose-600 dark:text-rose-400 transition cursor-pointer"
                  >
                    <Ban size={18} className="shrink-0" />
                    <span className="text-[14px] font-medium">
                      {isBlocked ? "Unblock Contact" : "Block Contact"}
                    </span>
                  </button>
                )}

                {onReportUser && (
                  <button
                    type="button"
                    onClick={() => {
                      triggerHapticFeedback("medium");
                      onClose();
                      onReportUser();
                    }}
                    className="w-full min-h-[52px] px-4 py-3 flex items-center gap-3.5 text-left hover:bg-[#FAF8F4] dark:hover:bg-[#1D1F25] text-[#52525B] dark:text-zinc-300 hover:text-[#0D0D0F] dark:hover:text-white transition cursor-pointer"
                  >
                    <ShieldAlert size={18} className="shrink-0" />
                    <span className="text-[14px] font-medium">Report Contact</span>
                  </button>
                )}
              </div>
            )}

            {/* Quiet Encryption Footer */}
            <div className="pt-1 pb-2 px-4 flex flex-col items-center text-center gap-1 text-[#71717A] dark:text-zinc-500">
              <div className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#52525B] dark:text-zinc-400">
                <Lock size={12} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>End-to-end encrypted</span>
              </div>
              <p className="text-[11px] leading-relaxed max-w-[280px]">
                Messages, calls, and shared files stay private between participants.
              </p>
            </div>
          </div>
        </motion.div>
      </div>
      )}
    </AnimatePresence>
  );
};

export default ChatInfoModal;
