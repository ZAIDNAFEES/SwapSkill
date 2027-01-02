import React, { useState, useEffect, useRef, useCallback, Suspense } from "react";
import {
  doc,
  getDoc,
  updateDoc,
  setDoc,
  collection,
  query,
  where,
  getDocs,
  addDoc,
  deleteDoc,
  getDocFromServer,
  serverTimestamp,
  runTransaction,
  onSnapshot,
  limit,
  writeBatch
} from "firebase/firestore";
import { AnimatePresence, motion } from "motion/react";
import { deleteUser, signOut, updateProfile as updateAuthProfile } from "firebase/auth";
import { ref as storageRef, getDownloadURL } from "firebase/storage";
import { db, auth, storage } from "../firebase";
import { UserProfile, Review, DEFAULT_AVATAR, getUserProfilePhoto } from "../types";
import {
  findUserByFieldWithLegacy,
  getCandidateFirestoreDbs,
  getFirestoreDbMeta,
  getUserDocWithLegacyFallback,
  hasSubstantiveProfileIdentity,
  logProfileDiagnostic,
  normalizeUserProfile,
} from "../utils/profileLoader";
import { safeLocalStorage } from "../utils/safeStorage";
import { logWarn } from "../utils/logger";
import { writeRateLimitedNotification } from "../utils/verifiedNotificationClient";
import { useApp } from "../context/AppContext";
import { useProfilesCacheMap } from "../stores/appCacheStore";
import { useTabActive } from "../context/TabVisibilityContext";
import {
  getOtherParticipantId,
  resolveConversationPreview,
} from "../utils/conversationUtils";
import { PremiumToast } from "./PremiumConfirmSheets";
import FollowButton from "./FollowButton";
import BlockUserConfirmModal from "./BlockUserConfirmModal";
import { useBackHandler } from "../utils/navigationManager";
import { getShareProfileUrl } from "../utils/apiConfig";
import { sanitizeExternalLink } from "../utils/urlSecurity";
import { formatChatText } from "../utils/textFormatter";
import { pushNotificationService } from "../services/mobile/pushNotificationService";
import { callSignalingService } from "../services/callSignalingService";
import { triggerDirectFileDownload } from "../utils/fileDownload";
import { lazyWithRetry } from "../utils/lazyWithRetry";
import { ENABLE_SKILL_BATTLE } from "../config/featureFlags";
import { ProfileBattleStatsCard } from "./battles/ProfileBattleStatsCard";
import { FaceOffTopRankBadge } from "./faceoff/FaceOffTopRankBadge";
import ProfileChallengesGallery from "./faceoff/ProfileChallengesGallery";
import { subscribeUserTopSkillRanks } from "../services/faceOffService";
import type { FaceOffUserSkillRank } from "../types/faceOff";
import {
  User,
  Sparkles,
  BookOpen,
  MapPin,
  Clock,
  LogOut,
  Trash2,
  Download,
  Globe,
  Star,
  MessageSquare,
  CalendarDays,
  Calendar,
  X,
  Check,
  ShieldAlert,
  ArrowRight,
  ArrowLeft,
  UserX,
  Share2,
  Instagram,
  Linkedin,
  Github,
  Flag,
  Slash,
  PenTool,
  CheckCircle,
  Briefcase,
  AlertCircle,
  Camera,
  Eye,
  UploadCloud,
  Plus,
  Cloud,
  Database,
  Award,
  Search,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Phone,
  Edit3,
  Loader2,
  BadgeCheck,
  RefreshCw,
  Swords,
  LayoutGrid
} from "lucide-react";
import { OperationType, handleFirestoreError } from "../utils/firestoreError";
import { compressImage, optimizeImage, applyCloudinaryAutoOptimization } from "../utils/imageCompressor";
import { uploadImageToCloudinary } from "../utils/cloudinary";
import { ImageCropModal } from "./ImageCropModal";
import CountryPicker from "./CountryPicker";
import SearchablePickerModal from "./SearchablePickerModal";
import { WORLD_LANGUAGES } from "../data/languages";
import { Shield } from "lucide-react";
import { SmartImage } from "./SmartImage";
import { UserAvatar } from "./UserAvatar";
import { resolveUserAvatarUrl } from "../utils/avatar";
const SettingsView = lazyWithRetry(() => import("./SettingsView"), "SettingsView", "/src/components/SettingsView.tsx");
import GetVerifiedModal from "./GetVerifiedModal";
const FollowersFollowingView = lazyWithRetry(
  () => import("./FollowersFollowingView"),
  "FollowersFollowingView",
  "/src/components/FollowersFollowingView.tsx"
);
import { Settings } from "lucide-react";
import SkeletonLoader, { LoadingTransition } from "./SkeletonLoader";
import {
  getLocalDateString,
  getLocalTimeString,
  parseLocalDateTime,
  isPastTimeSlot,
  isPastDateTime,
  validateSessionDateTime,
  roundToNearest15
} from "../utils/dateTimeValidation";

interface FullscreenViewerProps {
  src: string;
  alt: string;
  layoutId: string;
  showDownload?: boolean;
  onClose: () => void;
}

function FullscreenViewer({
  src,
  alt,
  layoutId,
  showDownload,
  onClose
}: FullscreenViewerProps) {
  const [scale, setScale] = useState(1);
  const scaleRef = useRef(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const isCover = layoutId.includes("cover");

  const applyScale = (next: number) => {
    const clamped = Math.min(4, Math.max(1, next));
    scaleRef.current = clamped;
    setScale(clamped);
    if (clamped === 1) {
      setPan({ x: 0, y: 0 });
    }
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const handleWheel = (e: React.WheelEvent) => {
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    applyScale(scaleRef.current * factor);
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (scaleRef.current > 1) {
      applyScale(1);
    } else {
      applyScale(2.25);
    }
  };

  const touchStartDist = useRef(0);
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      touchStartDist.current = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && touchStartDist.current > 0) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      applyScale(scaleRef.current * (dist / touchStartDist.current));
      touchStartDist.current = dist;
    }
  };

  const handleTouchEnd = () => {
    touchStartDist.current = 0;
  };

  const handleDownload = async () => {
    const fileName = alt ? `${alt.toLowerCase().replace(/\s+/g, "_")}.jpg` : "download.jpg";
    await triggerDirectFileDownload(src, fileName).catch((err) => {
      logWarn("profile.media.download", err);
    });
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
      ref={containerRef}
      onWheel={handleWheel}
      role="dialog"
      aria-modal="true"
      aria-label={alt || "Image preview"}
      className="fixed inset-0 z-[120] bg-black flex items-center justify-center p-3 sm:p-6 select-none touch-none"
      onClick={onClose}
    >
      <div className="absolute top-[max(0.875rem,env(safe-area-inset-top))] right-[max(0.875rem,env(safe-area-inset-right))] z-20 flex items-center gap-2">
        {showDownload && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void handleDownload();
            }}
            className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 active:bg-white/25 border border-white/15 backdrop-blur-md flex items-center justify-center text-white/90 hover:text-white transition-colors cursor-pointer"
            aria-label="Download image"
            title="Download"
          >
            <Download className="w-4 h-4" strokeWidth={1.9} />
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 active:bg-white/25 border border-white/15 backdrop-blur-md flex items-center justify-center text-white/90 hover:text-white transition-colors cursor-pointer"
          aria-label="Close viewer"
          title="Close"
        >
          <X className="w-4 h-4" strokeWidth={2} />
        </button>
      </div>

      <motion.div
        initial={{ opacity: 0, scale: 0.94 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.96 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        className="w-full h-full flex items-center justify-center overflow-hidden"
      >
        <motion.div
          drag
          dragConstraints={
            scale > 1
              ? false
              : { top: 0, bottom: 0, left: 0, right: 0 }
          }
          dragElastic={scale > 1 ? 0.2 : { top: 0.12, bottom: 0.45, left: 0.08, right: 0.08 }}
          onDragEnd={(_, info) => {
            if (scaleRef.current === 1 && info.offset.y > 100) {
              onClose();
            } else if (scaleRef.current > 1) {
              setPan((prev) => ({ x: prev.x + info.offset.x, y: prev.y + info.offset.y }));
            }
          }}
          animate={{ x: scale > 1 ? pan.x : 0, y: scale > 1 ? pan.y : 0, scale }}
          transition={{ type: "spring", damping: 28, stiffness: 260, mass: 0.7 }}
          onDoubleClick={handleDoubleClick}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onClick={(e) => e.stopPropagation()}
          className={`flex items-center justify-center cursor-grab active:cursor-grabbing ${
            isCover
              ? "w-[min(96vw,1200px)] h-[min(82dvh,760px)]"
              : "w-[min(92vw,700px)] h-[min(92vw,700px)] max-h-[82dvh]"
          }`}
        >
          <img
            src={src || undefined}
            alt={alt}
            referrerPolicy="no-referrer"
            draggable={false}
            onDragStart={(e) => e.preventDefault()}
            onContextMenu={(e) => e.preventDefault()}
            className="w-full h-full object-contain pointer-events-none select-none"
          />
        </motion.div>
      </motion.div>
    </motion.div>
  );
}

interface ProfileViewProps {
  currentUserId: string;
  selectedUserId: string; // Could be currentUserId or another user's ID
  isActive?: boolean;
  onNavigateToTab: (tab: "home" | "search" | "messages" | "sessions" | "battles" | "profile") => void;
  onOpenChat: (chatId: string) => void;
  onLogOutComplete: () => void;
  onSelectUser?: (userId: string) => void;
  onBack?: () => void;
}

export default function ProfileView({
  currentUserId,
  selectedUserId,
  isActive,
  onNavigateToTab,
  onOpenChat,
  onLogOutComplete,
  onSelectUser,
  onBack
}: ProfileViewProps) {
  const isTabActive = useTabActive(isActive);
  const { setShowLogoutConfirm, chats, toggleFollow, currentUserProfile, updateProfile, setProfileInCache } = useApp();
  const profilesCache = useProfilesCacheMap();
  const isMe = currentUserId === selectedUserId;

  const resolveCachedProfileSync = useCallback((uid: string): UserProfile | null => {
    if (!uid) return null;
    if (uid === currentUserId && currentUserProfile && hasSubstantiveProfileIdentity(currentUserProfile)) {
      return normalizeUserProfile(currentUserProfile, currentUserProfile.uid || uid);
    }
    if (profilesCache && profilesCache[uid] && hasSubstantiveProfileIdentity(profilesCache[uid])) {
      return normalizeUserProfile(profilesCache[uid], uid);
    }
    try {
      const perUserKey = `swap_cached_profile_${uid}`;
      const cached =
        safeLocalStorage.getItem(perUserKey) ||
        (uid === currentUserId
          ? safeLocalStorage.getItem("swap_cache_user_profile") ||
            safeLocalStorage.getItem("swap_cached_profile")
          : null);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && (parsed.uid === uid || parsed.id === uid)) {
          const normalized = normalizeUserProfile(parsed, uid);
          if (hasSubstantiveProfileIdentity(normalized)) {
            return normalized;
          }
        }
      }
    } catch (_) {
      // INTENTIONAL: Corrupted or unavailable cached profile JSON falls through to network fetch.
    }
    return null;
  }, [currentUserId, currentUserProfile, profilesCache]);

  const [profile, setProfile] = useState<UserProfile | null>(() => resolveCachedProfileSync(selectedUserId));
  const [reviews, setReviews] = useState<Review[]>([]);
  const [topSkillRanks, setTopSkillRanks] = useState<FaceOffUserSkillRank[]>([]);
  const [loading, setLoading] = useState<boolean>(() => !resolveCachedProfileSync(selectedUserId));
  const profileRef = useRef<UserProfile | null>(profile);
  profileRef.current = profile;
  const lastProfileUidRef = useRef<string>(selectedUserId);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isUserNotFound, setIsUserNotFound] = useState(false);
  const [notFoundHandle, setNotFoundHandle] = useState<string>("");

  useEffect(() => {
    if (!selectedUserId) {
      setTopSkillRanks([]);
      return;
    }
    if (!isTabActive) {
      return;
    }
    const unsubscribe = subscribeUserTopSkillRanks(selectedUserId, (ranks) => {
      setTopSkillRanks(ranks);
    });
    return () => {
      unsubscribe();
    };
  }, [selectedUserId, isTabActive]);

  // Overlays & Sub-pages states
  const [showSettings, setShowSettings] = useState(false);
  const [activeSubPage, setActiveSubPage] = useState<"followers" | "following" | null>(null);

  // Connection/Follow logic
  const [isFollowing, setIsFollowing] = useState<boolean>(() => {
    return (currentUserProfile?.followingList || []).includes(selectedUserId);
  });
  const [followersCount, setFollowersCount] = useState(0);
  const [followingCount, setFollowingCount] = useState(0);
  const [followLoading, setFollowLoading] = useState(false);
  const [showUnfollowConfirm, setShowUnfollowConfirm] = useState(false);
  const [isFollowHovered, setIsFollowHovered] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [messageLoading, setMessageLoading] = useState(false);
  const [messageError, setMessageError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; type: "success" | "error" } | null>(null);
  const [fullscreenImage, setFullscreenImage] = useState<{
    src: string;
    alt: string;
    layoutId: string;
    showDownload?: boolean;
  } | null>(null);

  // Blocking logic
  const [isBlocked, setIsBlocked] = useState(false);
  const [isBlockedByThem, setIsBlockedByThem] = useState(false);
  const [showBlockModal, setShowBlockModal] = useState(false);
  const [blockModalMode, setBlockModalMode] = useState<"block" | "unblock">("block");

  // Scheduling session modal state
  const [isScheduling, setIsScheduling] = useState(false);
  const [selectedSkill, setSelectedSkill] = useState("");
  const [sessionDateTime, setSessionDateTime] = useState("");
  const [sessionLoading, setSessionLoading] = useState(false);
  const [sessionSuccess, setSessionSuccess] = useState(false);
  const [sessionError, setSessionError] = useState("");

  // New States for booking system upgrade
  const [sessionDuration, setSessionDuration] = useState<number>(60);
  const [sessionType, setSessionType] = useState<"HD Video Call" | "Voice Call" | "Chat Session">("HD Video Call");
  const [sessionNotes, setSessionNotes] = useState("");
  const [teachableSkills, setTeachableSkills] = useState<string[]>([]);
  const [fetchingTeachableSkills, setFetchingTeachableSkills] = useState(false);

  // Upgraded Skill Swap booking flow states
  const [bookingStep, setBookingStep] = useState(1);
  const [skillToTeach, setSkillToTeach] = useState("");
  const [learnSearch, setLearnSearch] = useState("");
  const [teachSearch, setTeachSearch] = useState("");
  const [submittingStage, setSubmittingStage] = useState<"idle" | "matching" | "sending" | "done">("idle");

  // Edit profile state (for self profile)
  const [isEditing, setIsEditing] = useState(false);
  const [isSavingEdits, setIsSavingEdits] = useState(false);
  const [showSaveSuccessToast, setShowSaveSuccessToast] = useState(false);
  const [avatarPulse, setAvatarPulse] = useState(false);
  const profileHeaderRef = useRef<HTMLDivElement>(null);
  const [editFullName, setEditFullName] = useState("");
  const [editBio, setEditBio] = useState("");
  const [editAvailability, setEditAvailability] = useState("");
  const [editCity, setEditCity] = useState("");
  const [editPhotoUrl, setEditPhotoUrl] = useState("");
  const [editCoverUrl, setEditCoverUrl] = useState("");
  const [editPhotoRemoved, setEditPhotoRemoved] = useState(false);
  const [editCoverRemoved, setEditCoverRemoved] = useState(false);
  const [editInstagram, setEditInstagram] = useState("");
  const [editLinkedin, setEditLinkedin] = useState("");
  const [editGithub, setEditGithub] = useState("");
  const [editPortfolio, setEditPortfolio] = useState("");
  const [editWebsite, setEditWebsite] = useState("");

  // New Edit Profile states for Requirement 12
  const [editUsername, setEditUsername] = useState("");
  const [editCountry, setEditCountry] = useState("");
  const [editCountryCode, setEditCountryCode] = useState("US");
  const [editLanguages, setEditLanguages] = useState<string[]>([]);
  const [editCurrentLanguage, setEditCurrentLanguage] = useState("");
  const [editLanguagePickerOpen, setEditLanguagePickerOpen] = useState(false);
  const [editSkillsToTeach, setEditSkillsToTeach] = useState<string[]>([]);
  const [editCurrentSkillTeach, setEditCurrentSkillTeach] = useState("");
  const [editSkillProficiencies, setEditSkillProficiencies] = useState<Record<string, "Beginner" | "Intermediate" | "Advanced" | "Expert">>({});
  const [selectedTeachLevel, setSelectedTeachLevel] = useState<"Beginner" | "Intermediate" | "Advanced" | "Expert">("Intermediate");

  const [editSkillsToLearn, setEditSkillsToLearn] = useState<string[]>([]);
  const [editCurrentSkillLearn, setEditCurrentSkillLearn] = useState("");
  const [editLearnSkillLevels, setEditLearnSkillLevels] = useState<Record<string, string>>({});
  const [selectedLearnLevel, setSelectedLearnLevel] = useState<string>("Beginner");

  // Image Upload Progress and Ref States
  const profileInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);

  // Photo / Cover action sheet & remove confirmation states
  const [mediaActionSheet, setMediaActionSheet] = useState<{
    isOpen: boolean;
    type: "profile" | "cover";
  }>({
    isOpen: false,
    type: "profile",
  });
  const [removingMedia, setRemovingMedia] = useState<"profile" | "cover" | null>(null);
  const [removeConfirmType, setRemoveConfirmType] = useState<"profile" | "cover" | null>(null);

  // Image Cropper State
  const [cropModalState, setCropModalState] = useState<{
    isOpen: boolean;
    imageSrc: string | null;
    cropType: "profile" | "cover";
    isUploading: boolean;
  }>({
    isOpen: false,
    imageSrc: null,
    cropType: "profile",
    isUploading: false,
  });

  const handleTriggerProfileUpload = () => {
    profileInputRef.current?.click();
  };

  const handleTriggerCoverUpload = () => {
    coverInputRef.current?.click();
  };
  const topRef = useRef<HTMLDivElement>(null);
  const profileContainerRef = useRef<HTMLDivElement>(null);
  const [isPhotoHighlight, setIsPhotoHighlight] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ [key: string]: number }>({});
  const [uploadError, setUploadError] = useState("");
  const [editError, setEditError] = useState("");

  // Cloudinary credentials states
  const [cloudinaryCloudName, setCloudinaryCloudName] = useState(() => {
    let saved = "";
    try {
      saved = safeLocalStorage.getItem("cloudinary_cloud_name") || "";
    } catch (_) {
      // INTENTIONAL: Cloudinary override storage lookup is optional.
    }
    return (import.meta as any).env?.VITE_CLOUDINARY_CLOUD_NAME || saved;
  });
  const [cloudinaryUploadPreset, setCloudinaryUploadPreset] = useState(() => {
    let saved = "";
    try {
      saved = safeLocalStorage.getItem("cloudinary_upload_preset") || "";
    } catch (_) {
      // INTENTIONAL: Cloudinary preset storage lookup is optional.
    }
    return (import.meta as any).env?.VITE_CLOUDINARY_UPLOAD_PRESET || saved;
  });
  const [showCloudinaryConfig, setShowCloudinaryConfig] = useState(false);

  // Delete account verification
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  // Share overlay
  const [showShareSuccess, setShowShareSuccess] = useState(false);

  // Report user dialog
  const [showReportDialog, setShowReportDialog] = useState(false);
  const [reportReason, setReportReason] = useState("");
  const [reportLoading, setReportLoading] = useState(false);
  const [reportSuccess, setReportSuccess] = useState(false);
  const [reportError, setReportError] = useState("");

  // Identity & Verification Portal State (strictly admin-approved, never self-verified)
  const [showVerifyModal, setShowVerifyModal] = useState(false);
  const [showAllReviews, setShowAllReviews] = useState(false);
  const reviewsSectionRef = useRef<HTMLDivElement>(null);

  // Instagram-style horizontal swipe state between Profile info (page 0) and Challenges (page 1)
  const [activeProfileTab, setActiveProfileTab] = useState<"profile" | "challenges">("profile");
  const [swipeOffsetPx, setSwipeOffsetPx] = useState(0);
  const [isSwipeDragging, setIsSwipeDragging] = useState(false);
  const [isSwipeTransitioning, setIsSwipeTransitioning] = useState(false);
  const [challengesCount, setChallengesCount] = useState<number | null>(null);
  const swipeContainerRef = useRef<HTMLDivElement>(null);
  const swipeTransitionTimerRef = useRef<number | null>(null);
  const swipeGestureRef = useRef<{
    startX: number;
    startY: number;
    startTime: number;
    axis: "none" | "horizontal" | "vertical";
    active: boolean;
    currentDx: number;
  }>({
    startX: 0,
    startY: 0,
    startTime: 0,
    axis: "none",
    active: false,
    currentDx: 0,
  });

  const switchProfileTab = useCallback((nextTab: "profile" | "challenges") => {
    if (swipeTransitionTimerRef.current !== null) {
      window.clearTimeout(swipeTransitionTimerRef.current);
    }
    setIsSwipeDragging(false);
    setSwipeOffsetPx(0);
    setIsSwipeTransitioning(true);
    setActiveProfileTab(nextTab);
    swipeTransitionTimerRef.current = window.setTimeout(() => {
      setIsSwipeTransitioning(false);
      swipeTransitionTimerRef.current = null;
    }, 300);
  }, []);

  useEffect(() => {
    return () => {
      if (swipeTransitionTimerRef.current !== null) {
        window.clearTimeout(swipeTransitionTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setShowAllReviews(false);
    setActiveProfileTab("profile");
    setSwipeOffsetPx(0);
    setIsSwipeDragging(false);
    setIsSwipeTransitioning(false);
    setChallengesCount(null);
  }, [selectedUserId]);

  // Intercept back button for open modals, sheets and subpages in ProfileView
  useBackHandler(showBlockModal, () => {
    setShowBlockModal(false);
  });
  useBackHandler(Boolean(fullscreenImage), () => {
    setFullscreenImage(null);
  });
  useBackHandler(showReportDialog, () => {
    setShowReportDialog(false);
  });
  useBackHandler(showUnfollowConfirm, () => {
    setShowUnfollowConfirm(false);
  });
  useBackHandler(showVerifyModal, () => {
    setShowVerifyModal(false);
  });
  useBackHandler(isScheduling, () => {
    setIsScheduling(false);
  });
  useBackHandler(isEditing, () => {
    setIsEditing(false);
  });
  useBackHandler(showSettings, () => {
    setShowSettings(false);
  });
  useBackHandler(Boolean(activeSubPage), () => {
    setActiveSubPage(null);
  });
  useBackHandler(mediaActionSheet.isOpen && !removingMedia, () => {
    setMediaActionSheet((prev) => ({ ...prev, isOpen: false }));
  });
  useBackHandler(Boolean(removeConfirmType) && !removingMedia, () => {
    setRemoveConfirmType(null);
  });

  // Immediate synchronization with currentUserProfile
  useEffect(() => {
    if (isMe && currentUserProfile && hasSubstantiveProfileIdentity(currentUserProfile)) {
      const normalized = normalizeUserProfile(currentUserProfile, currentUserProfile.uid || selectedUserId);
      setProfile(normalized);
      setLoading(false);
      setFollowersCount(normalized.followersCount || 0);
      setFollowingCount(normalized.followingCount || 0);
      setEditFullName(normalized.fullName || "");
      setEditBio(normalized.bio || "");
      setEditAvailability(normalized.availability || "");
      setEditCity(normalized.city || "");
      setEditPhotoUrl(normalized.profilePhotoUrl || normalized.photoUrl || "");
      setEditCoverUrl(normalized.coverPhotoUrl || normalized.coverUrl || "");
      setEditPhotoRemoved(Boolean(normalized.photoRemoved));
      setEditCoverRemoved(Boolean(normalized.coverRemoved));
      setEditInstagram(normalized.instagram || "");
      setEditLinkedin(normalized.linkedin || "");
      setEditGithub(normalized.github || "");
      setEditPortfolio(normalized.portfolio || "");
      setEditWebsite(normalized.website || "");
      setEditUsername(normalized.username || "");
      setEditCountry(normalized.country || "");
      setEditCountryCode(normalized.countryCode || "");
      setEditLanguages(normalized.languages || []);
      setEditSkillsToTeach((normalized.skillsToTeach || []).filter(s => s && s.trim()));
      setEditSkillsToLearn((normalized.skillsToLearn || []).filter(s => s && s.trim()));
      setEditSkillProficiencies(normalized.skillProficiencies || {});
      setEditLearnSkillLevels((normalized as any).learnSkillLevels || {});
      try {
        safeLocalStorage.setItem("swap_cached_profile", JSON.stringify(normalized));
      } catch (err) {
        logWarn("profile.cache.write", err);
      }
    }
  }, [isMe, currentUserProfile, selectedUserId]);

  // Reactive synchronization with AppContext cache when browsing another user's profile (e.g., pull-to-refresh)
  useEffect(() => {
    if (!isMe && profilesCache && profilesCache[selectedUserId] && hasSubstantiveProfileIdentity(profilesCache[selectedUserId])) {
      const cached = normalizeUserProfile(profilesCache[selectedUserId], selectedUserId);
      setProfile(cached);
      setFollowersCount(cached.followersCount || 0);
      setFollowingCount(cached.followingCount || 0);
      setLoading(false);
    }
  }, [isMe, profilesCache, selectedUserId]);

  const [profileReloadNonce, setProfileReloadNonce] = useState(0);

  // Load profile details and reviews
  useEffect(() => {
    let isCancelled = false;
    const isSwitchingUser = lastProfileUidRef.current !== selectedUserId;
    lastProfileUidRef.current = selectedUserId;

    const cachedForTarget = resolveCachedProfileSync(selectedUserId);
    if (isSwitchingUser) {
      setReviews([]);
      setIsUserNotFound(false);
      setLoadError(null);
      setProfile(cachedForTarget);
      if (cachedForTarget) {
        setFollowersCount(cachedForTarget.followersCount || 0);
        setFollowingCount(cachedForTarget.followingCount || 0);
      }
    }

    async function loadProfileData() {
      if (cachedForTarget || (!isSwitchingUser && profileRef.current)) {
        setLoading(false);
      } else {
        setLoading(true);
      }
      setLoadError(null);
      try {
        const loadReviewsForUid = async (targetRevieweeUid: string) => {
          try {
            const candidateDbs = getCandidateFirestoreDbs();
            const settled = await Promise.allSettled(
              candidateDbs.map((targetDb) =>
                getDocs(query(collection(targetDb, "reviews"), where("revieweeId", "==", targetRevieweeUid), limit(40)))
              )
            );
            if (isCancelled) return;
            const reviewMap = new Map<string, Review>();
            settled.forEach((res) => {
              if (res.status !== "fulfilled") return;
              res.value.forEach((d) => {
                if (!reviewMap.has(d.id)) {
                  reviewMap.set(d.id, { ...(d.data() as Review), id: d.id });
                }
              });
            });
            setReviews(Array.from(reviewMap.values()));
          } catch (err) {
            logWarn("profile.reviews.read", err);
          }
        };

        if (isMe) {
          // AppContext already keeps currentUserProfile live via onSnapshot; skip duplicate getDoc on initial mount unless explicitly retried
          if (
            profileReloadNonce === 0 &&
            currentUserProfile &&
            hasSubstantiveProfileIdentity(currentUserProfile)
          ) {
            setIsUserNotFound(false);
            setLoading(false);
            void loadReviewsForUid(selectedUserId);
            return;
          }

          const resolved = await getUserDocWithLegacyFallback(selectedUserId);
          if (isCancelled) return;
          if (resolved?.data) {
            const data = resolved.data;
            setIsUserNotFound(false);
            setProfile(data);
            setProfileInCache(data);
            setFollowersCount(data.followersCount || 0);
            setFollowingCount(data.followingCount || 0);
            setEditFullName(data.fullName || "");
            setEditBio(data.bio || "");
            setEditAvailability(data.availability || "");
            setEditCity(data.city || "");
            setEditPhotoUrl(data.profilePhotoUrl || data.photoUrl || "");
            setEditCoverUrl(data.coverPhotoUrl || data.coverUrl || "");
            setEditPhotoRemoved(Boolean(data.photoRemoved));
            setEditCoverRemoved(Boolean(data.coverRemoved));
            setEditInstagram(data.instagram || "");
            setEditLinkedin(data.linkedin || "");
            setEditGithub(data.github || "");
            setEditPortfolio(data.portfolio || "");
            setEditWebsite(data.website || "");
            setEditUsername(data.username || "");
            setEditCountry(data.country || "");
            setEditCountryCode(data.countryCode || "");
            setEditLanguages(data.languages || []);
            setEditSkillsToTeach((data.skillsToTeach || []).filter(s => s && s.trim()));
            setEditSkillsToLearn((data.skillsToLearn || []).filter(s => s && s.trim()));
            setEditSkillProficiencies(data.skillProficiencies || {});
            setEditLearnSkillLevels((data as any).learnSkillLevels || {});
            try {
              if (hasSubstantiveProfileIdentity(data)) {
                safeLocalStorage.setItem("swap_cached_profile", JSON.stringify(data));
              }
            } catch (err) {
              logWarn("profile.cache.write", err);
            }
          } else {
            const meta = getFirestoreDbMeta(db);
            logProfileDiagnostic({
              stage: "ProfileView:selfMissing",
              uid: selectedUserId,
              projectId: meta.projectId,
              databaseId: meta.databaseId,
              status: "not_found",
            });
          }
          setLoading(false);

          // Asynchronously load reviews without blocking UI
          void loadReviewsForUid(selectedUserId);
          return;
        }

        // For other users:
        let targetUid = selectedUserId;
        let userDocData: UserProfile | null = null;
        let isDocFound = false;
        let profileSourceDb = db;

        // 1. Direct UID lookup (primary + legacy DB)
        const directResolved = await getUserDocWithLegacyFallback(selectedUserId);
        if (directResolved?.data) {
          userDocData = directResolved.data;
          targetUid = directResolved.data.uid || selectedUserId;
          profileSourceDb = directResolved.sourceDb;
          isDocFound = true;
        } else {
          // 2. If not found by direct doc ID, check if selectedUserId is a username (e.g., from an @mention or search)
          const cleanUsername = selectedUserId.replace(/^@/, "").trim().toLowerCase();
          if (cleanUsername) {
            try {
              const byUsername = await findUserByFieldWithLegacy("username", cleanUsername);
              if (byUsername?.data) {
                userDocData = byUsername.data;
                targetUid = byUsername.docId;
                profileSourceDb = byUsername.sourceDb;
                isDocFound = true;
              }
            } catch (err) {
              console.warn("[ProfileView] Username lookup notice:", err);
            }
          }
        }

        if (isCancelled) return;

        // Check if user account was deleted, deactivated, or in trash
        const isAccountDeleted = Boolean(
          userDocData && (
            userDocData.isDeleted ||
            (userDocData as any).deleted ||
            (userDocData as any).status === "deleted" ||
            (userDocData as any).inTrash ||
            (userDocData as any).isDeactivated
          )
        );

        if (!isDocFound || !userDocData || isAccountDeleted) {
          setProfile(null);
          setIsUserNotFound(true);
          const rawHandle = selectedUserId.startsWith("@") ? selectedUserId.slice(1) : selectedUserId;
          setNotFoundHandle(userDocData?.username || rawHandle);
          setLoading(false);
          return;
        }

        // Active, valid user found! Cache it so re-opening this user is instantaneous
        setIsUserNotFound(false);
        setProfile(userDocData);
        setProfileInCache(userDocData);
        setFollowersCount(userDocData.followersCount || 0);
        setFollowingCount(userDocData.followingCount || 0);
        try {
          if (hasSubstantiveProfileIdentity(userDocData)) {
            safeLocalStorage.setItem(`swap_cached_profile_${targetUid}`, JSON.stringify(userDocData));
          }
        } catch (err) {
          logWarn("profile.cache.write", err);
        }

        // Fetch follow and block statuses using targetUid (read from primary, fallback to profile source DB)
        const followDocRef = doc(db, "users", targetUid, "followers", currentUserId);
        const blockDocRef = doc(db, "users", currentUserId, "blockedUsers", targetUid);
        const blockByThemRef = doc(db, "users", targetUid, "blockedUsers", currentUserId);

        const [followSnap, blockSnap, blockByThemSnap] = await Promise.all([
          getDoc(followDocRef).catch((err) => {
            logWarn("profile.relation.read", err);
            return null;
          }),
          getDoc(blockDocRef).catch((err) => {
            logWarn("profile.relation.read", err);
            return null;
          }),
          getDoc(blockByThemRef).catch((err) => {
            logWarn("profile.relation.read", err);
            return null;
          })
        ]);

        let followingExists = Boolean(followSnap?.exists());
        if (!followingExists && profileSourceDb !== db) {
          const legacyFollowSnap = await getDoc(doc(profileSourceDb, "users", targetUid, "followers", currentUserId)).catch((err) => {
            logWarn("profile.relation.read", err);
            return null;
          });
          followingExists = Boolean(legacyFollowSnap?.exists());
        }

        if (isCancelled) return;
        setIsFollowing(followingExists);
        setIsBlocked(Boolean(blockSnap?.exists()));
        setIsBlockedByThem(Boolean(blockByThemSnap?.exists()));
        setLoading(false);

        // Reviews for other user
        void loadReviewsForUid(targetUid);
      } catch (err: any) {
        if (!isCancelled) {
          const meta = getFirestoreDbMeta(db);
          logProfileDiagnostic({
            stage: "ProfileView:loadError",
            uid: selectedUserId,
            projectId: meta.projectId,
            databaseId: meta.databaseId,
            errorCode: err?.code,
            errorMessage: err?.message,
          });
          console.error("Error loading profile details:", err);
          if (!cachedForTarget && !profileRef.current) {
            setLoadError(err?.message || String(err));
          }
        }
      } finally {
        if (!isCancelled) {
          setLoading(false);
        }
      }
    }
    loadProfileData();
    return () => {
      isCancelled = true;
    };
  }, [selectedUserId, currentUserId, isMe, profileReloadNonce]);

  // Automatically fetch selected user's skillsToTeach from Firestore when opening the modal
  useEffect(() => {
    if (isScheduling && selectedUserId) {
      const fetchTeachableSkills = async () => {
        setFetchingTeachableSkills(true);
        try {
          const resolved = await getUserDocWithLegacyFallback(selectedUserId);
          if (resolved?.data) {
            setTeachableSkills(resolved.data.skillsToTeach || []);
          }
        } catch (err) {
          console.error("Error fetching teachable skills:", err);
        } finally {
          setFetchingTeachableSkills(false);
        }
      };
      fetchTeachableSkills();
    }
  }, [isScheduling, selectedUserId]);

  // Real-time unread chat count sync for other users' profiles
  useEffect(() => {
    if (!currentUserId || !selectedUserId || isMe) {
      setUnreadCount(0);
      return;
    }
    const existingChat = chats.find(c => {
      const otherId = getOtherParticipantId(c, currentUserId);
      return otherId === selectedUserId;
    });
    setUnreadCount(existingChat?.unreadCount?.[currentUserId] || 0);
  }, [chats, currentUserId, selectedUserId, isMe]);

  // Cropped Image Upload logic
  const handleUploadCroppedImage = async (croppedBlob: Blob, type: "profile" | "cover") => {
    if (!croppedBlob) return;
    setUploadError("");

    try {
      // Set upload progress to 5% initially to indicate starting
      setUploadProgress((prev) => ({
        ...prev,
        [type]: 5
      }));

      // Upload via unified production Cloudinary service
      // CRITICAL: When Cloudinary credentials are configured, errors fail fast rather than dumping large Base64 into Firestore
      const downloadUrl = await uploadImageToCloudinary(croppedBlob, {
        type: type === "profile" ? "profile" : "cover",
        fileName: `${type}_photos_${currentUserId}.jpg`,
        folder: "swap_skill_profiles",
        onProgress: (pct) => {
          setUploadProgress((prev) => ({
            ...prev,
            [type]: pct
          }));
        }
      });

      // Update Firestore document (with legacy "(default)" DB fallback if needed)
      const userRef = doc(db, "users", currentUserId);
      const updateData: any = {};
      if (type === "profile") {
        updateData.profilePhotoUrl = downloadUrl;
        updateData.photoUrl = downloadUrl;
        updateData.photoRemoved = false;
      } else {
        updateData.coverPhotoUrl = downloadUrl;
        updateData.coverUrl = downloadUrl;
        updateData.coverRemoved = false;
      }

      await updateDoc(userRef, updateData);
      updateProfile(updateData, { skipFirestore: true });

      // Update local profile state immediately
      setProfile((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          ...updateData
        };
      });

      if (type === "profile") {
        setEditPhotoUrl(downloadUrl);
        setEditPhotoRemoved(false);
      } else {
        setEditCoverUrl(downloadUrl);
        setEditCoverRemoved(false);
      }

      // Progress complete animation
      setUploadProgress((prev) => ({
        ...prev,
        [type]: 100
      }));

      // Clear progress indicator
      setTimeout(() => {
        setUploadProgress((prev) => {
          const copy = { ...prev };
          delete copy[type];
          return copy;
        });
      }, 1200);

    } catch (err: any) {
      console.error("Image upload error:", err);
      setUploadProgress((prev) => {
        const copy = { ...prev };
        delete copy[type];
        return copy;
      });
      setUploadError(`Failed to upload ${type} image: ${err.message || err}`);
      throw err;
    }
  };

  const handleProfilePhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      if (!file.type.startsWith("image/")) {
        setUploadError("Please select a valid image file (JPEG, PNG, WebP).");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        setCropModalState({
          isOpen: true,
          imageSrc: reader.result as string,
          cropType: "profile",
          isUploading: false,
        });
      };
      reader.onerror = () => {
        setUploadError("Failed to read the image file. Please try again.");
      };
      reader.readAsDataURL(file);
      e.target.value = ""; // Reset to allow re-selecting same file
    }
  };

  const handleCoverPhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      if (!file.type.startsWith("image/")) {
        setUploadError("Please select a valid image file (JPEG, PNG, WebP).");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        setCropModalState({
          isOpen: true,
          imageSrc: reader.result as string,
          cropType: "cover",
          isUploading: false,
        });
      };
      reader.onerror = () => {
        setUploadError("Failed to read the image file. Please try again.");
      };
      reader.readAsDataURL(file);
      e.target.value = ""; // Reset to allow re-selecting same file
    }
  };

  const handleConfirmCrop = async (croppedBlob: Blob) => {
    setCropModalState((prev) => ({ ...prev, isUploading: true }));
    try {
      await handleUploadCroppedImage(croppedBlob, cropModalState.cropType);
      setCropModalState({
        isOpen: false,
        imageSrc: null,
        cropType: "profile",
        isUploading: false,
      });
    } catch (err) {
      setCropModalState((prev) => ({ ...prev, isUploading: false }));
    }
  };

  // Remove Profile Photo or Cover Banner cleanly (single Firestore write, zero extra reads)
  const handleRemoveMedia = async (type: "profile" | "cover") => {
    if (!currentUserId || removingMedia) return;
    setUploadError("");
    setRemovingMedia(type);

    const updateData: Record<string, any> =
      type === "profile"
        ? {
            profilePhotoUrl: "",
            photoUrl: "",
            photoURL: "",
            profileImage: "",
            profileImageUrl: "",
            profilePhoto: "",
            profilePic: "",
            avatar_url: "",
            avatarUrl: "",
            avatarURL: "",
            avatar: "",
            photo: "",
            photoRemoved: true,
          }
        : {
            coverPhotoUrl: "",
            coverUrl: "",
            bannerUrl: "",
            cover: "",
            coverRemoved: true,
          };

    try {
      const userRef = doc(db, "users", currentUserId);
      await updateDoc(userRef, updateData);

      // Clear Firebase Auth photoURL as well so Google/Auth fallback never restores removed photo
      if (type === "profile" && auth.currentUser?.uid === currentUserId && auth.currentUser.photoURL) {
        try {
          await updateAuthProfile(auth.currentUser, { photoURL: "" });
        } catch (authErr) {
          logWarn("profile.removeMedia.authPhotoClear", authErr);
        }
      }

      updateProfile(updateData, { skipFirestore: true });

      const nextNormalized = profile
        ? normalizeUserProfile({ ...profile, ...updateData }, profile.uid || currentUserId)
        : null;
      setProfile((prev) => {
        if (!prev) return prev;
        return normalizeUserProfile({ ...prev, ...updateData }, prev.uid || currentUserId);
      });

      try {
        if (nextNormalized) {
          const serialized = JSON.stringify(nextNormalized);
          safeLocalStorage.setItem("swap_cached_profile", serialized);
          safeLocalStorage.setItem(`swap_cached_profile_${currentUserId}`, serialized);
        } else {
          safeLocalStorage.removeItem("swap_cached_profile");
          safeLocalStorage.removeItem(`swap_cached_profile_${currentUserId}`);
        }
      } catch (cacheErr) {
        logWarn("profile.removeMedia.cacheSync", cacheErr);
      }

      if (type === "profile") {
        setEditPhotoUrl("");
        setEditPhotoRemoved(true);
      } else {
        setEditCoverUrl("");
        setEditCoverRemoved(true);
      }

      setMediaActionSheet((prev) => ({ ...prev, isOpen: false }));
      setRemoveConfirmType(null);
      setToast({
        message: type === "profile" ? "Profile photo removed" : "Cover banner removed",
        type: "success",
      });
      setTimeout(() => setToast(null), 2600);
    } catch (err: any) {
      console.error(`Failed to remove ${type} image:`, err);
      setUploadError(
        `Could not remove ${type === "profile" ? "profile photo" : "cover banner"}. Please check your connection.`
      );
      setMediaActionSheet((prev) => ({ ...prev, isOpen: false }));
      setRemoveConfirmType(null);
    } finally {
      setRemovingMedia(null);
    }
  };

  // Tag list edit helpers
  const addEditLanguage = () => {
    if (editCurrentLanguage.trim() && !editLanguages.includes(editCurrentLanguage.trim())) {
      setEditLanguages([...editLanguages, editCurrentLanguage.trim()]);
      setEditCurrentLanguage("");
    }
  };

  const removeEditLanguage = (lang: string) => {
    setEditLanguages(editLanguages.filter((l) => l !== lang));
  };

  const TEACH_LEVELS: { id: "Beginner" | "Intermediate" | "Advanced" | "Expert"; label: string; badge: string }[] = [
    { id: "Beginner", label: "Beginner", badge: "🌱" },
    { id: "Intermediate", label: "Intermediate", badge: "⚡" },
    { id: "Advanced", label: "Advanced", badge: "🚀" },
    { id: "Expert", label: "Expert", badge: "🏆" }
  ];

  const LEARN_LEVELS: { id: string; label: string; badge: string }[] = [
    { id: "Beginner", label: "Beginner", badge: "🌱" },
    { id: "Intermediate", label: "Intermediate", badge: "⚡" },
    { id: "Advanced", label: "Advanced", badge: "🚀" },
    { id: "Any Level", label: "Any Level", badge: "✦" }
  ];

  const addEditSkillTeach = () => {
    const trimmed = editCurrentSkillTeach.trim();
    if (trimmed && !editSkillsToTeach.includes(trimmed)) {
      setEditSkillsToTeach([...editSkillsToTeach, trimmed]);
      setEditSkillProficiencies((prev) => ({
        ...prev,
        [trimmed]: selectedTeachLevel
      }));
      setEditCurrentSkillTeach("");
    }
  };

  const removeEditSkillTeach = (skill: string) => {
    setEditSkillsToTeach(editSkillsToTeach.filter((s) => s !== skill));
    setEditSkillProficiencies((prev) => {
      const copy = { ...prev };
      delete copy[skill];
      return copy;
    });
  };

  const updateSkillTeachLevel = (skill: string, newLevel: "Beginner" | "Intermediate" | "Advanced" | "Expert") => {
    setEditSkillProficiencies((prev) => ({
      ...prev,
      [skill]: newLevel
    }));
  };

  const addEditSkillLearn = () => {
    const trimmed = editCurrentSkillLearn.trim();
    if (trimmed && !editSkillsToLearn.includes(trimmed)) {
      setEditSkillsToLearn([...editSkillsToLearn, trimmed]);
      setEditLearnSkillLevels((prev) => ({
        ...prev,
        [trimmed]: selectedLearnLevel
      }));
      setEditCurrentSkillLearn("");
    }
  };

  const removeEditSkillLearn = (skill: string) => {
    setEditSkillsToLearn(editSkillsToLearn.filter((s) => s !== skill));
    setEditLearnSkillLevels((prev) => {
      const copy = { ...prev };
      delete copy[skill];
      return copy;
    });
  };

  const updateSkillLearnLevel = (skill: string, newLevel: string) => {
    setEditLearnSkillLevels((prev) => ({
      ...prev,
      [skill]: newLevel
    }));
  };

  // Follow/Unfollow Handler (Optimistic & Super Fast)
  const handleFollowToggle = async () => {
    if (!profile || isMe) return;
    if (followLoading) return;

    setFollowLoading(true);

    // Optimistic update of local state (0ms)
    const originalIsFollowing = isFollowing;
    const originalFollowersCount = followersCount;
    const originalFollowingCount = followingCount;

    const nextFollowingState = !originalIsFollowing;
    setIsFollowing(nextFollowingState);
    setFollowersCount((prev) => nextFollowingState ? prev + 1 : Math.max(0, prev - 1));
    if (selectedUserId === currentUserId) {
      setFollowingCount((prev) => nextFollowingState ? prev + 1 : Math.max(0, prev - 1));
    }

    try {
      await toggleFollow(selectedUserId);
    } catch (err) {
      console.error("Error executing follow toggle:", err);
      // Rollback optimistic state on error
      setIsFollowing(originalIsFollowing);
      setFollowersCount(originalFollowersCount);
      setFollowingCount(originalFollowingCount);
    } finally {
      setFollowLoading(false);
    }
  };

  // Open Block/Unblock Confirmation Modal
  const handleOpenBlockModal = (overrideMode?: "block" | "unblock") => {
    const mode = overrideMode || (isBlocked ? "unblock" : "block");
    setBlockModalMode(mode);
    setShowBlockModal(true);
  };

  // Confirmed Block/Unblock Handler
  const handleConfirmBlockAction = async () => {
    if (!profile || !selectedUserId) return;

    try {
      const blockDocRef = doc(db, "users", currentUserId, "blockedUsers", selectedUserId);
      
      if (blockModalMode === "unblock") {
        await deleteDoc(blockDocRef);
        setIsBlocked(false);
        setShowBlockModal(false);
        setToast({ message: "User unblocked", type: "success" });
      } else {
        await setDoc(blockDocRef, { 
          id: selectedUserId,
          blockedAt: new Date() 
        });
        setIsBlocked(true);
        // Unfollow automatically if blocked
        if (isFollowing) {
          await handleFollowToggle();
        }
        setShowBlockModal(false);
        setToast({ message: "User blocked", type: "success" });
      }
    } catch (err) {
      console.error("Error executing block action:", err);
      setToast({ message: "Action failed. Please try again.", type: "error" });
    }
  };

  // Chat Initiator: Instant navigation with background canonical provisioning
  const handleMessageUser = async () => {
    if (!profile || !selectedUserId || !currentUserId) return;
    setMessageLoading(true);
    setMessageError(null);

    try {
      // 1. Check if conversation already exists in memory
      const existing = chats.find(c => {
        const otherId = getOtherParticipantId(c, currentUserId);
        return otherId === selectedUserId;
      });

      if (existing) {
        onOpenChat(existing.id);
        setMessageLoading(false);
        return;
      }

      // 2. Resolve existing conversation read-only (never create empty Firestore doc before sending first message)
      const preview = await resolveConversationPreview(currentUserId, selectedUserId, { bypassFollowCache: true });
      onOpenChat(preview.chatId);
    } catch (err: any) {
      console.error("Error creating/navigating chat room:", err);
      setMessageError(err?.message || String(err));
      setToast({ message: "Could not open conversation: " + (err?.message || "Please check your network."), type: "error" });
    } finally {
      setMessageLoading(false);
    }
  };  // Timezone helpers
  const parseTimezoneOffset = (tzString: string): number => {
    const match = tzString.match(/GMT\s*([+-]\d{2}):(\d{2})/);
    if (match) {
      const sign = match[1][0] === '+' ? 1 : -1;
      const hours = parseInt(match[1].slice(1), 10);
      const minutes = parseInt(match[2], 10);
      return sign * (hours * 60 + minutes);
    }
    return 0; // Default to UTC
  };

  const formatInTimezone = (date: Date, tzString: string): string => {
    const offsetMinutes = parseTimezoneOffset(tzString);
    const utcTime = date.getTime() + (date.getTimezoneOffset() * 60000);
    const targetTime = new Date(utcTime + (offsetMinutes * 60000));
    return targetTime.toLocaleString([], {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true
    });
  };

  // Schedule Session Request Handler (Upgraded Production System)
  const handleScheduleSession = async (e?: React.FormEvent | React.MouseEvent) => {
    if (e) e.preventDefault();
    if (!profile) return;
    setSessionError("");

    if (bookingStep !== 6) {
      return;
    }

    if (!auth.currentUser) {
      setSessionError("You must be signed in to book a session.");
      return;
    }

    if (!selectedSkill) {
      setSessionError("Please select the skill you want to learn.");
      return;
    }

    if (!skillToTeach) {
      setSessionError("Please specify the skill you will teach.");
      return;
    }

    if (!sessionDateTime) {
      setSessionError("Please select a date and time for the session.");
      return;
    }

    const roundedDateTimeStr = roundToNearest15(sessionDateTime, true);
    
    // Smoothly update the field in the UI so the user sees the rounded booking time
    setSessionDateTime(roundedDateTimeStr);

    const validation = validateSessionDateTime(roundedDateTimeStr, new Date());
    if (!validation.isValid || !validation.date) {
      setSessionError(validation.error || "Please select a future time.");
      return;
    }

    const selectedDate = validation.date;

    if (sessionNotes.length > 500) {
      setSessionError("Notes cannot exceed 500 characters.");
      return;
    }

    setSessionLoading(true);

    try {
      // Step 1 of animation: Finding the best match
      setSubmittingStage("matching");

      // Step 2: Sending request
      setSubmittingStage("sending");

      const sessionsRef = collection(db, "sessions");
      
      const meetingId = Math.random().toString(36).substring(2, 10).toUpperCase();
      const studentId = currentUserId;
      const studentName = currentUserProfile?.fullName || auth.currentUser?.displayName || "Student";
      
      const teacherId = selectedUserId;
      const teacherName = profile.fullName;

      // Construct highly detailed notes for backwards compatibility
      const fullNotesText = `✨ Skill Swap Session Details:\n📚 Learning: ${selectedSkill}\n🎓 Teaching: ${skillToTeach}\n\n💬 Message/Goals:\n${sessionNotes.trim() || "No extra goals specified."}`;

      const sessionEndTime = new Date(selectedDate.getTime() + sessionDuration * 60000);

      const newSessionRef = doc(sessionsRef);
      const sessionObj = {
        id: newSessionRef.id,
        sessionId: newSessionRef.id,
        createdBy: currentUserId,
        participantIds: [teacherId, studentId],
        teacherId,
        studentId,
        learnerId: studentId, // Backwards compatibility for rules / views
        senderId: studentId,  // Explicit senderId
        receiverId: teacherId, // Explicit receiverId
        teacherName,
        studentName,
        learnerName: studentName, // Backwards compatibility
        skill: selectedSkill,
        skillName: selectedSkill, // Backwards compatibility
        teachSkill: skillToTeach, // Custom field for teach skill
        duration: sessionDuration,
        sessionType,
        status: "Pending", // Set initial status exactly to Pending (capitalized as required)
        scheduledTime: selectedDate,
        sessionEndTime,
        createdAt: new Date(),
        notes: fullNotesText.substring(0, 1000),
        timezone: currentUserProfile?.timezone || "UTC (GMT +00:00)",
        meetingId
      };

      await setDoc(newSessionRef, sessionObj);

      // Notify teacher immediately: "New Session Request"
      await writeRateLimitedNotification({
        recipientId: teacherId,
        firestore: db,
        payload: {
          type: "booking",
          senderId: currentUserId,
          senderName: studentName,
          senderPhoto: resolveUserAvatarUrl(currentUserProfile, { fallbackUser: auth.currentUser }),
          referenceId: newSessionRef.id,
          sessionId: newSessionRef.id,
          message: `requested a skill swap! Learn [${selectedSkill}] & Teach [${skillToTeach}]. Type: ${sessionType}, Duration: ${sessionDuration}m`,
          read: false,
          createdAt: new Date(),
        },
      }).catch((notifErr) => {
        logWarn("profile.booking.notifWrite", notifErr);
      });

      // Step 3: Done
      setSubmittingStage("done");

      // Show the beautiful success card
      setSessionSuccess(true);

    } catch (err) {
      console.error("Error creating session request:", err);
      setSessionError("Failed to book session. Please try again.");
      setSubmittingStage("idle");
    } finally {
      setSessionLoading(false);
    }
  };

  // Report User Misconduct (deterministic ID + atomic server-clock cooldown)
  const handleReportUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportReason.trim() || !currentUserId || !selectedUserId) return;
    setReportLoading(true);
    setReportError("");

    try {
      const reportDocId = `report_${currentUserId}_${selectedUserId}`;
      const reportRef = doc(db, "reports", reportDocId);
      const cooldownRef = doc(db, "users", currentUserId, "security", "reportCooldown");
      const batch = writeBatch(db);
      batch.set(reportRef, {
        reporterId: currentUserId,
        reportedUserId: selectedUserId,
        reason: reportReason.trim().slice(0, 1000),
        status: "open",
        createdAt: serverTimestamp(),
      });
      batch.set(cooldownRef, {
        lastReportAt: serverTimestamp(),
      });
      await batch.commit();

      setReportSuccess(true);
      setTimeout(() => {
        setShowReportDialog(false);
        setReportSuccess(false);
        setReportReason("");
        setReportError("");
      }, 2500);
    } catch (err: any) {
      console.error("Error creating report:", err);
      setReportError(
        err?.code === "permission-denied" || err?.code === "already-exists"
          ? "You have already reported this user or must wait 60 seconds before reporting again."
          : "Could not submit report. Please try again."
      );
    } finally {
      setReportLoading(false);
    }
  };

  // Share Profile
  const handleShareProfile = async () => {
    const targetUserId = selectedUserId || profile?.id || "";
    const inviteUrl = getShareProfileUrl(targetUserId);
    const shareText = `Check out ${profile?.fullName || "this"}'s premium peer learning profile on SwapSkill! Teach, Learn, and Swap crafts.`;

    if (navigator.share) {
      try {
        await navigator.share({
          title: `${profile?.fullName} - SwapSkill`,
          text: shareText,
          url: inviteUrl
        });
      } catch (e) {
        console.log("Web share cancelled or failed");
      }
    } else {
      try {
        await navigator.clipboard.writeText(`${shareText}\n${inviteUrl}`);
        setShowShareSuccess(true);
        setTimeout(() => setShowShareSuccess(false), 2500);
      } catch (err) {
        console.error("Failed to copy", err);
      }
    }
  };

  // Check if we are already at the top of any parent or window scroll container
  const isAlreadyAtTop = () => {
    if (window.scrollY > 10) return false;
    if (profileContainerRef.current && profileContainerRef.current.scrollTop > 10) return false;
    let parent = profileContainerRef.current?.parentElement;
    while (parent) {
      if (parent.scrollTop > 10) return false;
      parent = parent.parentElement;
    }
    return true;
  };

  // Smooth scroll to top, focus input, and animate cover/profile photo soft glow
  const handleEditProfileToggle = () => {
    const alreadyTop = isAlreadyAtTop();
    
    if (alreadyTop) {
      setIsEditing(!isEditing);
      if (!isEditing) {
        setTimeout(() => {
          const field = document.getElementById("edit-fullname-input") || document.getElementById("edit-profile-photo-btn");
          field?.focus();
        }, 100);
      }
      return;
    }

    if (!isEditing) {
      setIsEditing(true);
    }

    // Scroll smoothly to the very top (takes about 300-500ms)
    topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });

    // Focus and highlight after reaching the top
    setTimeout(() => {
      setIsPhotoHighlight(true);
      
      const field = document.getElementById("edit-fullname-input") || document.getElementById("edit-profile-photo-btn");
      if (field) {
        field.focus();
      }

      // Keep glowing for 2 seconds
      setTimeout(() => {
        setIsPhotoHighlight(false);
      }, 2000);
    }, 450);
  };

  // Save Self Profile Edits
  const handleSaveEdits = async () => {
    if (!profile) return;
    setEditError("");

    if (!editFullName.trim() || !editUsername.trim().toLowerCase().replace(/\s+/g, "") || !editCity.trim() || !editCountry.trim()) {
      setEditError("Please complete all required fields (Full Name, Username, Country, and City).");
      return;
    }

    if (editSkillsToTeach.length === 0) {
      setEditError("Please add at least one skill you want to teach.");
      return;
    }

    if (editSkillsToLearn.length === 0) {
      setEditError("Please add at least one skill you want to learn.");
      return;
    }

    try {
      setIsSavingEdits(true);
      const userRef = doc(db, "users", currentUserId);
      const updatedFields: Record<string, any> = {
        fullName: editFullName.trim(),
        bio: editBio.trim(),
        availability: editAvailability,
        city: editCity.trim(),
        photoUrl: editPhotoUrl,
        profilePhotoUrl: editPhotoUrl,
        photoRemoved: editPhotoRemoved,
        ...(editPhotoRemoved
          ? {
              photoURL: "",
              profileImage: "",
              profileImageUrl: "",
              profilePhoto: "",
              profilePic: "",
              avatar_url: "",
              avatarUrl: "",
              avatarURL: "",
              avatar: "",
              photo: "",
            }
          : {}),
        coverUrl: editCoverUrl,
        coverPhotoUrl: editCoverUrl,
        coverRemoved: editCoverRemoved,
        ...(editCoverRemoved ? { bannerUrl: "", cover: "" } : {}),
        instagram: editInstagram.trim(),
        linkedin: editLinkedin.trim(),
        github: editGithub.trim(),
        portfolio: editPortfolio.trim(),
        website: editWebsite.trim(),
        username: editUsername.trim().toLowerCase().replace(/\s+/g, ""),
        country: editCountry,
        countryCode: editCountryCode,
        languages: editLanguages,
        skillsToTeach: editSkillsToTeach,
        skillsToLearn: editSkillsToLearn,
        skillProficiencies: editSkillProficiencies,
        learnSkillLevels: editLearnSkillLevels
      };

      await updateDoc(userRef, updatedFields);
      updateProfile(updatedFields, { skipFirestore: true });

      setProfile((prev: any) =>
        normalizeUserProfile({ ...prev, ...updatedFields }, prev?.uid || currentUserId)
      );
      setIsEditing(false);
      setIsSavingEdits(false);

      // Show Toast
      setShowSaveSuccessToast(true);
      setTimeout(() => setShowSaveSuccessToast(false), 3500);

      // Smooth scroll to top / profile header
      if (profileHeaderRef.current) {
        profileHeaderRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
      } else {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }

      // Trigger avatar pulse effect
      setAvatarPulse(true);
      setTimeout(() => setAvatarPulse(false), 2000);
    } catch (err) {
      console.error("Error saving edits:", err);
      setIsSavingEdits(false);
      setEditError("Failed to save edits. Please check your network connection.");
    }
  };

  // Log Out
  const handleLogOut = async () => {
    try {
      await callSignalingService.setUserInCallPresence(auth.currentUser?.uid, false).catch((err) => {
        logWarn("auth.logout.callPresence", err);
      });
      await pushNotificationService.unregisterOrLogout(auth.currentUser?.uid).catch((err) => {
        logWarn("auth.logout.pushUnregister", err);
      });
      await signOut(auth);
      onLogOutComplete();
    } catch (err) {
      console.error("Logout failed:", err);
    }
  };

  // Account Deletion
  const handleDeleteAccount = async () => {
    const user = auth.currentUser;
    if (!user) return;
    setDeleteError("");

    try {
      // 1. Delete user profile document in Firestore
      await deleteDoc(doc(db, "users", currentUserId));
      
      // 2. Delete user in Firebase Auth
      await deleteUser(user);
      
      onLogOutComplete();
    } catch (err: any) {
      console.error("Error deleting account:", err);
      if (err.code === "auth/requires-recent-login") {
        setDeleteError("This operation requires a fresh login. Please sign out and sign back in to delete.");
      } else {
        setDeleteError("Failed to complete account deletion.");
      }
    }
  };

  // Format joined date beautifully
  const getJoinedDateString = () => {
    if (!profile?.createdAt) return "July 2026";
    try {
      const date = profile.createdAt.toDate ? profile.createdAt.toDate() : new Date(profile.createdAt);
      return date.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    } catch (e) {
      return "July 2026";
    }
  };

  if (loading || !profile) {
    if (loading) {
      return (
        <LoadingTransition isLoading={loading} type="profile">
          <div className="min-h-screen bg-[#F7F9FC]" />
        </LoadingTransition>
      );
    }

    if (loadError && !isUserNotFound) {
      return (
        <div className="flex flex-col items-center justify-center min-h-screen bg-[#F7F9FC] text-[#15202E] p-6 font-sans text-center animate-fade-in">
          <div className="w-16 h-16 rounded-full bg-[#FBF3F2] border border-[#EED6D5] flex items-center justify-center mb-4 text-[#B43C3A]">
            <AlertCircle className="w-8 h-8" />
          </div>
          <h2 className="font-display text-lg font-bold text-[#15202E]">Unable to load profile</h2>
          <p className="text-[#526275] text-xs mt-1 max-w-xs leading-relaxed mb-5">
            {loadError}
          </p>
          <div className="flex items-center gap-3">
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="px-5 h-11 border border-[#E2E8F0] bg-[#FFFFFF] hover:bg-[#EBF1F8] text-[#15202E] rounded-xl text-xs font-semibold transition active:scale-95 cursor-pointer"
              >
                Go Back
              </button>
            )}
            <button
              type="button"
              onClick={() => setProfileReloadNonce((n) => n + 1)}
              className="px-6 h-11 bg-[#1B4370] hover:bg-[#133154] text-white rounded-xl text-xs font-semibold flex items-center gap-2 transition active:scale-95 cursor-pointer shadow-xs"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
          </div>
        </div>
      );
    }

    // Instagram-style "User not found" view when viewing another user who is deleted, in trash, or non-existent
    if (!isMe || isUserNotFound) {
      const displayTitle = notFoundHandle ? `@${notFoundHandle}` : "Profile";

      return (
        <div className="flex flex-col min-h-screen swapskill-ambient-canvas text-[#15202E] font-sans animate-fade-in select-none">
          {/* Instagram-style minimalist top header with real Back button */}
          <div className="sticky top-0 z-30 bg-[#EBF1F8]/95 backdrop-blur-md border-b border-[#E2E8F0] px-4 h-14 flex items-center justify-between">
            <button
              onClick={() => {
                if (onBack) {
                  onBack();
                } else {
                  onNavigateToTab("home");
                }
              }}
              className="p-2 -ml-2 rounded-full hover:bg-[#EBF1F8] transition active:scale-95 text-[#15202E] cursor-pointer"
              aria-label="Go back"
              title="Go back"
            >
              <ArrowLeft className="w-5 h-5 text-[#15202E]" />
            </button>
            <span className="text-sm font-bold text-[#15202E] truncate max-w-[200px]">
              {displayTitle}
            </span>
            <div className="w-8" />
          </div>

          {/* Instagram-style Empty State Center Stage */}
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center max-w-sm mx-auto my-auto">
            {/* Minimalist circular avatar outline with UserX icon */}
            <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full border-2 border-dashed border-[#CBD5E1] bg-white flex items-center justify-center mb-5 text-[#7B8A9C]">
              <UserX className="w-10 h-10 stroke-[1.5] text-[#7B8A9C]" />
            </div>

            <h2 className="font-display text-xl font-bold text-[#15202E] tracking-tight mb-2">
              User not found
            </h2>

            <p className="text-xs sm:text-sm text-[#526275] leading-relaxed max-w-xs mb-6">
              The link you followed may be broken, or the account may have been removed.
            </p>

            <div className="flex flex-col sm:flex-row items-center gap-3 w-full max-w-xs">
              {onBack && (
                <button
                  type="button"
                  onClick={onBack}
                  className="w-full h-11 px-5 rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] hover:bg-[#EBF1F8] text-[#15202E] text-xs font-semibold transition active:scale-95 cursor-pointer shadow-2xs"
                >
                  Go Back
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigateToTab("home")}
                className="w-full h-11 px-5 rounded-xl bg-[#1B4370] hover:bg-[#133154] text-white text-xs font-semibold transition active:scale-95 cursor-pointer shadow-xs"
              >
                Back to Home
              </button>
            </div>
          </div>
        </div>
      );
    }

    // Fallback for current user whose profile is not yet completed
    return (
      <div className="flex flex-col items-center justify-center min-h-screen swapskill-ambient-canvas text-[#15202E] p-6 font-sans text-center animate-fade-in">
        <div className="w-16 h-16 rounded-full bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center mb-4 text-[#15202E]">
          <Sparkles className="w-8 h-8 text-[#15202E]" />
        </div>
        <h2 className="font-display text-lg font-bold text-[#15202E]">Complete Your Profile</h2>
        <p className="text-[#526275] text-xs mt-1 max-w-xs leading-relaxed mb-5">
          Set up your SwapSkill profile to start exchanging skills and connecting with peers.
        </p>
        <button
          onClick={() => onNavigateToTab("home")}
          className="px-6 h-11 bg-[#1B4370] hover:bg-[#133154] text-white rounded-xl text-xs font-semibold transition active:scale-95 cursor-pointer shadow-xs"
        >
          Return Home
        </button>
      </div>
    );
  }

  // Calculate rating average strictly from verified reviews
  const verifiedReviews = reviews.filter((r) => r.verified === true);
  const calculatedAvgRating = reviews.length > 0
    ? (verifiedReviews.length > 0
        ? parseFloat((verifiedReviews.reduce((sum, r) => sum + r.rating, 0) / verifiedReviews.length).toFixed(1))
        : 0)
    : ((profile.reviewCount && profile.reviewCount > 0) ? (profile.rating || 0) : 0);
  const avgRating = calculatedAvgRating;
  const completedSessionsCount = profile.sessionsCount || (profile as any).swapsCompleted || 0;
  const resolvedProfilePhoto = getUserProfilePhoto(profile);
  const hasCustomProfilePhoto = Boolean(
    resolvedProfilePhoto &&
      resolvedProfilePhoto !== DEFAULT_AVATAR &&
      !profile.photoRemoved
  );
  const resolvedCoverPhoto = profile.coverRemoved
    ? ""
    : profile.coverPhotoUrl || profile.coverUrl || (profile as any).bannerUrl || "";
  const resolvedFullName =
    profile.fullName ||
    profile.displayName ||
    (profile as any).name ||
    (profile.username ? `@${profile.username}` : "SwapSkill Member");

  if (showSettings) {
    return (
      <Suspense fallback={<SkeletonLoader type="settings" />}>
        <SettingsView
          currentUserId={currentUserId}
          onClose={() => setShowSettings(false)}
          onLogOut={handleLogOut}
        />
      </Suspense>
    );
  }

  if (activeSubPage) {
    return (
      <Suspense
        fallback={
          <div className="px-4 pt-5 max-w-2xl mx-auto w-full">
            <SkeletonLoader type="followers" count={6} />
          </div>
        }
      >
        <FollowersFollowingView
          userId={selectedUserId}
          type={activeSubPage}
          currentUserId={currentUserId}
          onClose={() => setActiveSubPage(null)}
          onSelectUser={(uid) => {
            if (onSelectUser) {
              onSelectUser(uid);
            }
            setActiveSubPage(null);
          }}
          onOpenChat={onOpenChat}
        />
      </Suspense>
    );
  }

  return (
    <div ref={profileContainerRef} className="min-h-full swapskill-ambient-canvas text-[#15202E] font-sans pb-28 relative w-full overflow-x-clip">
      <div ref={topRef} id="profile-page-top" className="absolute top-0 left-0 w-full h-px pointer-events-none" />
      
      {/* Hidden File Inputs for Profile and Cover Photos */}
      <input
        type="file"
        ref={profileInputRef}
        onChange={handleProfilePhotoChange}
        accept="image/*"
        className="hidden"
      />
      <input
        type="file"
        ref={coverInputRef}
        onChange={handleCoverPhotoChange}
        accept="image/*"
        className="hidden"
      />

      {/* Top Banner Cover Image (LinkedIn 4:1 Panoramic Ratio: 1584 × 396) */}
      <div className="w-full md:max-w-4xl md:mx-auto md:px-6 md:pt-4">
        <div
          id="profile-cover-container"
          className={`w-full aspect-[4/1] min-h-[132px] sm:min-h-[168px] relative bg-gradient-to-br from-[#235287] via-[#1B4370] to-[#1B4370] overflow-hidden cursor-pointer transition-all duration-500 md:rounded-3xl md:border md:border-[#CBD5E1]/60 md:shadow-sm ${
            isPhotoHighlight
              ? "ring-2 ring-white/80 z-20"
              : "ring-0"
          }`}
          onClick={() => {
            if (resolvedCoverPhoto) {
              setFullscreenImage({
                src: resolvedCoverPhoto,
                alt: "Cover Banner",
                layoutId: "cover-photo-fullscreen",
                showDownload: isMe
              });
            } else if (isMe) {
              coverInputRef.current?.click();
            }
          }}
        >
          {!resolvedCoverPhoto && (
            <div
              className="absolute inset-0 opacity-80 pointer-events-none"
              style={{
                backgroundImage: "radial-gradient(circle at 20% 25%, rgba(168,131,72,0.22), transparent 55%), radial-gradient(circle at 85% 75%, rgba(79,93,70,0.18), transparent 50%)"
              }}
            />
          )}
          <SmartImage
            src={resolvedCoverPhoto}
            alt="Cover Banner"
            className="w-full h-full animate-fade-in object-cover"
            fallbackType="cover"
            layoutId="cover-photo-fullscreen"
          />
          {resolvedCoverPhoto && (
            <div className="absolute inset-0 bg-gradient-to-b from-black/35 via-transparent to-black/25 pointer-events-none" />
          )}

          {onBack && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onBack();
              }}
              style={{ top: "max(env(safe-area-inset-top, 0px), 12px)" }}
              className="absolute left-3 z-20 ss-btn ss-btn-glass-dark ss-btn-icon-sm !rounded-full"
              title="Go Back"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
          )}

          {isMe && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (resolvedCoverPhoto) {
                  setMediaActionSheet({ isOpen: true, type: "cover" });
                } else {
                  coverInputRef.current?.click();
                }
              }}
              className="absolute bottom-3 right-3 z-20 ss-btn ss-btn-glass ss-btn-icon-sm !rounded-full shadow-md animate-fade-in"
              title={resolvedCoverPhoto ? "Manage Cover Banner" : "Add Cover Banner (1584 × 396)"}
              aria-label={resolvedCoverPhoto ? "Manage Cover Banner" : "Add Cover Banner"}
            >
              <Camera className="w-4 h-4 text-[#15202E]" />
            </button>
          )}

          {/* Upload Cover Progress */}
          {uploadProgress.cover !== undefined && (
            <div className="absolute inset-0 bg-[#1B4370]/80 backdrop-blur-sm flex flex-col items-center justify-center z-20 transition">
              <div className="w-56 bg-[#FFFFFF] border border-[#E2E8F0] p-3.5 rounded-2xl text-center shadow-lg">
                <p className="text-[11px] text-[#15202E] font-semibold mb-1.5">
                  Uploading banner ({uploadProgress.cover}%)
                </p>
                <div className="w-full bg-[#EBF1F8] h-1.5 rounded-full overflow-hidden border border-[#CBD5E1]">
                  <div
                    className="bg-[#1B4370] h-full transition-all duration-300"
                    style={{ width: `${uploadProgress.cover}%` }}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Floating Quick Navigation or Report Badge */}
          <div
            className="absolute right-3 flex gap-2 z-20"
            style={{ top: "max(env(safe-area-inset-top, 0px), 12px)" }}
          >
            <button
              id="profile-share-banner-btn"
              onClick={(e) => {
                e.stopPropagation();
                handleShareProfile();
              }}
              className="ss-btn ss-btn-glass-dark ss-btn-icon-sm !rounded-full"
              title="Share Profile"
            >
              <Share2 className="w-4 h-4" />
            </button>

            {isMe && (
              <button
                id="profile-settings-banner-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowSettings(true);
                }}
                className="ss-btn ss-btn-glass-dark ss-btn-icon-sm !rounded-full"
                title="Settings"
              >
                <Settings className="w-4 h-4" />
              </button>
            )}

            {!isMe && (
              <>
                <button
                  id="profile-report-banner-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowReportDialog(true);
                  }}
                  className="ss-btn ss-btn-glass-dark ss-btn-icon-sm !rounded-full"
                  title="Report"
                >
                  <Flag className="w-4 h-4" />
                </button>

                <button
                  id="profile-block-banner-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleOpenBlockModal();
                  }}
                  className={`ss-btn ss-btn-icon-sm !rounded-full ${
                    isBlocked
                      ? "bg-[#B43C3A] border border-[#EED6D5] text-white"
                      : "ss-btn-glass-dark"
                  }`}
                  title={isBlocked ? "Unblock User" : "Block User"}
                >
                  <Slash className="w-4 h-4" />
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Main Container */}
      <div className="px-4 sm:px-6 -mt-8 sm:-mt-10 relative z-10 flex flex-col gap-4 md:max-w-4xl md:mx-auto w-full">
        
        {/* Upload Error Banner if present */}
        {uploadError && (
          <div className="bg-[#FBF3F2] border border-[#EED6D5] text-[#B43C3A] px-4 py-3 rounded-xl flex items-center gap-2.5 text-xs animate-fade-in z-20">
            <AlertCircle className="w-4 h-4 text-[#B43C3A] flex-shrink-0" />
            <p className="flex-1 font-medium">{uploadError}</p>
            <button onClick={() => setUploadError("")} className="text-[#B43C3A]/70 hover:text-[#B43C3A] cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Clean Profile Identity Header Card */}
        <section
          ref={profileHeaderRef}
          className="relative bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl px-5 pb-5 pt-0 sm:px-6 sm:pb-6 shadow-xs flex flex-col items-center text-center"
        >
          {/* Avatar Anchor */}
          <div className="relative -mt-12 sm:-mt-14">
            <div 
              id="profile-avatar-container"
              className={`relative rounded-full border-4 border-[#FFFFFF] shadow-md overflow-hidden w-24 h-24 sm:w-28 sm:h-28 ${
                hasCustomProfilePhoto || isMe ? "cursor-pointer" : "cursor-default"
              } transition-all duration-500 bg-[#EBF1F8] ${
                avatarPulse
                  ? "ring-2 ring-[#1B4370] scale-105"
                  : isPhotoHighlight 
                  ? "ring-2 ring-[#1B4370] scale-105" 
                  : "ring-1 ring-[#CBD5E1]"
              }`}
              onClick={() => {
                if (hasCustomProfilePhoto) {
                  setFullscreenImage({
                    src: resolvedProfilePhoto,
                    alt: resolvedFullName,
                    layoutId: "profile-photo-fullscreen",
                    showDownload: false
                  });
                } else if (isMe) {
                  handleTriggerProfileUpload();
                }
              }}
            >
              <UserAvatar
                user={profile}
                userId={profile.uid}
                src={hasCustomProfilePhoto ? resolvedProfilePhoto : ""}
                name={resolvedFullName}
                className="w-full h-full"
                layoutId="profile-photo-fullscreen"
              />

              {/* Upload Profile Progress Overlay */}
              {uploadProgress.profile !== undefined && (
                <div className="absolute inset-0 bg-[#1B4370]/85 flex flex-col items-center justify-center z-10 transition">
                  <span className="text-xs text-white font-medium animate-pulse">{uploadProgress.profile}%</span>
                  <span className="text-[10px] text-[#CBD5E1] uppercase tracking-wider">Uploading</span>
                </div>
              )}
            </div>

            {isMe && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (hasCustomProfilePhoto) {
                    setMediaActionSheet({ isOpen: true, type: "profile" });
                  } else {
                    handleTriggerProfileUpload();
                  }
                }}
                className="absolute bottom-0 right-0 z-20 w-8 h-8 bg-[#1B4370] hover:bg-[#133154] text-white rounded-full transition shadow-md border-2 border-[#FFFFFF] cursor-pointer flex items-center justify-center animate-fade-in active:scale-95"
                title={hasCustomProfilePhoto ? "Manage Profile Photo" : "Add Profile Photo"}
                aria-label={hasCustomProfilePhoto ? "Manage Profile Photo" : "Add Profile Photo"}
              >
                <Camera className="w-3.5 h-3.5" />
              </button>
            )}

            {profile.verified && (
              <span className={`absolute bottom-1 ${isMe ? "left-0" : "right-0"} w-6 h-6 rounded-full bg-[#1B4370] text-[#FFFFFF] text-[10px] font-bold flex items-center justify-center border-2 border-[#FFFFFF] z-20 animate-fade-in`} title="Verified Member">
                <Check className="w-3.5 h-3.5 stroke-[2.5]" />
              </span>
            )}
          </div>

          {/* Compact Face-Off Global Rank Chip (immediately below profile photo, above name/username) */}
          {!isBlocked && !isBlockedByThem && topSkillRanks.length > 0 && (
            <div className="mt-2.5 flex justify-center z-20 w-full">
              <FaceOffTopRankBadge
                ranks={topSkillRanks}
                onViewSkillLeaderboard={(skillKey, skillName) => {
                  try {
                    safeLocalStorage.setItem(
                      "swap_pending_faceoff_rankings_skill",
                      JSON.stringify({ skillKey, skillName })
                    );
                    window.dispatchEvent(
                      new CustomEvent("swapskill:open-faceoff-rankings", {
                        detail: { skillKey, skillName },
                      })
                    );
                  } catch {
                    // INTENTIONAL: Dispatching optional face-off modal event should not block navigation.
                  }
                  onNavigateToTab("search");
                }}
              />
            </div>
          )}

          {/* Identity Name & Quiet Metadata Strip */}
          <div
            className={`${
              !isBlocked && !isBlockedByThem && topSkillRanks.length > 0 ? "mt-2" : "mt-3"
            } flex flex-col items-center max-w-lg w-full`}
          >
            <h2 className="type-page text-[#15202E] flex items-center gap-1.5 justify-center flex-wrap">
              <span>{resolvedFullName}</span>
              {profile.verified && <BadgeCheck className="w-5 h-5 text-[#15202E] shrink-0" />}
            </h2>

            <div className="mt-0.5 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 text-[12.5px] text-[#526275]">
              {profile.username && <span className="font-medium text-[#526275]">@{profile.username}</span>}
              {(profile.city || profile.country) && (
                <>
                  {profile.username && <span aria-hidden="true">·</span>}
                  <span>{[profile.city, profile.country].filter(Boolean).join(", ")}</span>
                </>
              )}
              {(profile as any).verificationBadgeLabel && profile.verified && (profile as any).verificationBadgeLabel !== "Verified" && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold text-[#15202E]">
                    {(profile as any).verificationBadgeLabel}
                  </span>
                </>
              )}
            </div>

            {/* Integrated Bio */}
            {profile.bio ? (
              <p className="mt-2.5 text-[14px] text-[#526275] leading-[1.54] tracking-[-0.008em] font-normal max-w-md break-words">
                {formatChatText(profile.bio, (u) => onSelectUser?.(u))}
              </p>
            ) : isMe ? (
              <button
                type="button"
                onClick={handleEditProfileToggle}
                className="mt-2.5 text-[12.5px] text-[#15202E] hover:text-[#133154] font-semibold transition cursor-pointer"
              >
                + Add a bio
              </button>
            ) : null}

            {/* Quiet Circular Social Links */}
            {(
              (profile.github && sanitizeExternalLink(profile.github)) ||
              (profile.linkedin && sanitizeExternalLink(profile.linkedin)) ||
              (profile.instagram && sanitizeExternalLink(profile.instagram)) ||
              ((profile.website || profile.portfolio) && sanitizeExternalLink(profile.website || profile.portfolio))
            ) && (
              <div className="flex items-center justify-center gap-2 mt-3">
                {profile.github && sanitizeExternalLink(profile.github) && (
                  <a
                    href={sanitizeExternalLink(profile.github)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="GitHub"
                    aria-label="GitHub"
                    className="w-8 h-8 rounded-full bg-[#EBF1F8] hover:bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E] hover:text-[#15202E] inline-flex items-center justify-center transition"
                  >
                    <Github className="w-3.5 h-3.5" />
                  </a>
                )}
                {profile.linkedin && sanitizeExternalLink(profile.linkedin) && (
                  <a
                    href={sanitizeExternalLink(profile.linkedin)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="LinkedIn"
                    aria-label="LinkedIn"
                    className="w-8 h-8 rounded-full bg-[#EBF1F8] hover:bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E] hover:text-[#15202E] inline-flex items-center justify-center transition"
                  >
                    <Linkedin className="w-3.5 h-3.5" />
                  </a>
                )}
                {profile.instagram && sanitizeExternalLink(profile.instagram) && (
                  <a
                    href={sanitizeExternalLink(profile.instagram)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Instagram"
                    aria-label="Instagram"
                    className="w-8 h-8 rounded-full bg-[#EBF1F8] hover:bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E] hover:text-[#15202E] inline-flex items-center justify-center transition"
                  >
                    <Instagram className="w-3.5 h-3.5" />
                  </a>
                )}
                {(profile.website || profile.portfolio) && sanitizeExternalLink(profile.website || profile.portfolio) && (
                  <a
                    href={sanitizeExternalLink(profile.website || profile.portfolio)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Website"
                    aria-label="Website"
                    className="w-8 h-8 rounded-full bg-[#EBF1F8] hover:bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E] hover:text-[#15202E] inline-flex items-center justify-center transition"
                  >
                    <Globe className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            )}
          </div>

          {/* Unboxed Metrics Row */}
          <div className="w-full mt-4 pt-3.5 border-t border-[#E2E8F0] grid grid-cols-4 divide-x divide-[#E2E8F0]">
            <button
              type="button"
              onClick={() => setActiveSubPage("followers")}
              className="flex flex-col items-center text-center cursor-pointer hover:opacity-75 transition px-1"
            >
              <span className="text-[16px] font-bold text-[#15202E] tabular-nums block overflow-hidden">
                <motion.span
                  key={followersCount}
                  initial={{ y: 12, opacity: 0 }}
                  animate={{ y: 0, opacity: 1 }}
                  transition={{ type: "spring", stiffness: 300, damping: 20 }}
                  className="inline-block"
                >
                  {followersCount}
                </motion.span>
              </span>
              <span className="text-[11px] text-[#526275] font-medium mt-0.5">Followers</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSubPage("following")}
              className="flex flex-col items-center text-center cursor-pointer hover:opacity-75 transition px-1"
            >
              <span className="text-[16px] font-bold text-[#15202E] tabular-nums block overflow-hidden">
                <motion.span
                  key={followingCount}
                  initial={{ y: 12, opacity: 0 }}
                  animate={{ y: 0, opacity: 1 }}
                  transition={{ type: "spring", stiffness: 300, damping: 20 }}
                  className="inline-block"
                >
                  {followingCount}
                </motion.span>
              </span>
              <span className="text-[11px] text-[#526275] font-medium mt-0.5">Following</span>
            </button>

            <div className="flex flex-col items-center text-center px-1">
              <span className="text-[16px] font-bold text-[#15202E] tabular-nums">
                {completedSessionsCount}
              </span>
              <span className="text-[11px] text-[#526275] font-medium mt-0.5">Swaps</span>
            </div>

            <button
              type="button"
              onClick={() => reviewsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
              className="flex flex-col items-center text-center cursor-pointer hover:opacity-75 transition px-1"
            >
              <span className="text-[16px] font-bold text-[#15202E] tabular-nums flex items-center gap-1 justify-center">
                {avgRating > 0 ? (
                  <>
                    <span>{avgRating.toFixed(1)}</span>
                    <Star className="w-3.5 h-3.5 fill-[#A88348] text-[#A88348]" />
                  </>
                ) : (
                  <span className="text-[#15202E] font-semibold text-[13px]">New</span>
                )}
              </span>
              <span className="text-[11px] text-[#526275] font-medium mt-0.5">Rating</span>
            </button>
          </div>

          {/* Primary Action Controls */}
          <div className="flex gap-2.5 w-full mt-4">
          {isMe ? (
            /* Controls for current user */
            <div className="w-full">
              <div className="grid grid-cols-2 gap-3 w-full items-center">
                {(() => {
                  const isProfileComplete = Boolean(profile?.bio && (profile?.profilePhotoUrl || profile?.photoUrl) && profile?.city && (profile?.skillsToTeach?.length || 0) > 0);
                  return (
                    <button
                      id="profile-edit-toggle-btn"
                      onClick={handleEditProfileToggle}
                      className={`w-full ss-btn ss-btn-lg ${
                        !isProfileComplete && !isEditing ? "ss-btn-primary" : "ss-btn-secondary"
                      }`}
                    >
                      <Edit3
                        className={`w-3.5 h-3.5 ${
                          !isProfileComplete && !isEditing ? "text-white" : "text-[#526275]"
                        }`}
                      />
                      <span className="truncate">{isEditing ? "Close Editor" : isProfileComplete ? "Edit Profile" : "Complete Profile"}</span>
                    </button>
                  );
                })()}
                
                <button
                  id="profile-settings-btn"
                  onClick={() => setShowSettings(true)}
                  className="w-full ss-btn ss-btn-secondary ss-btn-lg group"
                  title="Settings"
                >
                  <Settings className="w-3.5 h-3.5 text-[#526275]" />
                  <span>Settings</span>
                </button>
              </div>
            </div>
          ) : isBlocked ? (
            /* If we blocked this user */
            <div className="w-full p-6 bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl flex flex-col items-center text-center gap-2">
              <Slash className="w-6 h-6 text-[#526275]" />
              <h4 className="font-display text-xs font-bold text-[#15202E]">You have blocked this member</h4>
              <p className="text-xs text-[#526275] leading-relaxed max-w-xs">
                You cannot follow, message, or swap skills with this user unless you unblock them.
              </p>
              <button
                onClick={() => handleOpenBlockModal("unblock")}
                className="mt-2 ss-btn ss-btn-secondary ss-btn-md"
              >
                Unblock User
              </button>
            </div>
          ) : isBlockedByThem ? (
            /* If they blocked us */
            <div className="w-full p-6 bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl flex flex-col items-center text-center gap-2">
              <ShieldAlert className="w-6 h-6 text-[#526275]" />
              <h4 className="font-display text-xs font-bold text-[#15202E]">Profile Unavailable</h4>
              <p className="text-xs text-[#526275] leading-relaxed max-w-xs">
                This member profile has restricted access and cannot be followed or messaged.
              </p>
            </div>
          ) : (
            /* Controls for browsing other user profile normally */
            <div className="flex flex-col gap-3 w-full">
              {/* ROW 1: Follow & Message in one line */}
              <div className="grid grid-cols-2 gap-3 w-full items-center">
                {/* 1. FOLLOW BUTTON */}
                <FollowButton
                  isFollowing={isFollowing}
                  isLoading={followLoading}
                  onClick={() => {
                    if (isFollowing) {
                      setShowUnfollowConfirm(true);
                    } else {
                      handleFollowToggle();
                    }
                  }}
                  fullWidth
                  className="w-full h-11"
                />

                {/* 2. MESSAGE BUTTON */}
                <button
                  id="profile-message-btn"
                  disabled={messageLoading}
                  onClick={handleMessageUser}
                  className="w-full ss-btn ss-btn-secondary ss-btn-lg relative whitespace-nowrap group"
                >
                  {messageLoading ? (
                    <div className="w-4 h-4 rounded-full border-2 border-[#1B4370] border-t-transparent animate-spin" />
                  ) : (
                    <>
                      <MessageSquare className="w-3.5 h-3.5 text-[#526275]" />
                      <span>Message</span>
                    </>
                  )}
                  {unreadCount > 0 && (
                    <span className="absolute -top-1.5 -right-1.5 bg-[#1B4370] text-[#FFFFFF] text-[10px] font-bold h-5 min-w-5 px-1.5 rounded-full flex items-center justify-center ring-2 ring-[#FFFFFF]">
                      {unreadCount}
                    </span>
                  )}
                </button>
              </div>

              {/* ROW 2: BOOK SWAP BUTTON */}
              <button
                id="profile-schedule-btn"
                onClick={() => setIsScheduling(true)}
                className="w-full ss-btn ss-btn-primary ss-btn-lg whitespace-nowrap group"
              >
                <CalendarDays className="w-4 h-4 text-white" />
                <span>Request Skill Swap</span>
              </button>

              {/* ROW 3: CHALLENGE TO SKILL FACE-OFF */}
              <button
                id="profile-challenge-faceoff-btn"
                type="button"
                onClick={() => {
                  if (!profile?.uid) return;
                  const compactTarget = {
                    uid: profile.uid,
                    fullName: profile.fullName || "SwapSkill Creator",
                    username: profile.username || "",
                    photoUrl: profile.photoUrl || "",
                    profilePhotoUrl: profile.profilePhotoUrl || "",
                    avatar: profile.avatar || "",
                    verified: Boolean(profile.verified),
                    skillsToTeach: Array.isArray(profile.skillsToTeach)
                      ? profile.skillsToTeach.slice(0, 5)
                      : [],
                    skillsToLearn: Array.isArray(profile.skillsToLearn)
                      ? profile.skillsToLearn.slice(0, 5)
                      : [],
                  };
                  try {
                    safeLocalStorage.setItem(
                      "swap_pending_faceoff_challenge",
                      JSON.stringify(compactTarget)
                    );
                    window.dispatchEvent(
                      new CustomEvent("swapskill:open-challenge", { detail: compactTarget })
                    );
                  } catch {
                    // INTENTIONAL: Dispatching challenge quick-action event is optional UI hook.
                  }
                }}
                className="w-full ss-btn ss-btn-secondary ss-btn-lg whitespace-nowrap"
              >
                <Swords className="w-4 h-4 text-[#15202E]" />
                <span>Challenge to Face-Off</span>
              </button>
            </div>
          )}
        </div>
        </section>

        {/* Share profile alert */}
        {showShareSuccess && (
          <div className="p-3 bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E] rounded-xl text-xs font-medium flex items-center gap-2 animate-fade-in">
            <Check className="w-4 h-4" /> Profile share link copied to clipboard successfully!
          </div>
        )}

        {/* Profile editing form */}
        {isEditing && isMe && (
          <div className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl overflow-hidden animate-fade-in shadow-xs">
            {/* Editorial Editor Header */}
            <div className="px-5 py-4 border-b border-[#E2E8F0] bg-[#EBF1F8] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="font-display text-[15px] font-bold text-[#15202E] tracking-tight">
                  Edit Profile
                </h3>
                <p className="text-[12px] text-[#526275] mt-0.5 truncate">
                  Manage your photo, bio, location, and skill exchange
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsEditing(false)}
                aria-label="Close profile editor"
                className="ss-btn ss-btn-tertiary ss-btn-icon-sm shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 flex flex-col gap-6">
              {/* Section 1: Photos & Media */}
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-[#15202E]">
                    Profile media
                  </span>
                  <span className="text-[11.5px] text-[#526275]">
                    JPG, PNG up to 5MB
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {/* Profile Photo Tile */}
                  <div className="w-full min-h-[68px] p-3 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center gap-3">
                    <button
                      id="edit-profile-photo-btn"
                      type="button"
                      onClick={handleTriggerProfileUpload}
                      disabled={uploadProgress.profile !== undefined || removingMedia === "profile"}
                      className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer disabled:opacity-60 group"
                    >
                      <UserAvatar
                        user={profile}
                        userId={profile.uid}
                        src={hasCustomProfilePhoto ? (editPhotoUrl || resolvedProfilePhoto) : ""}
                        name={editFullName || profile.fullName}
                        className="w-11 h-11 border border-[#CBD5E1] shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <span className="block text-[13px] font-semibold text-[#15202E] whitespace-nowrap truncate">
                          Profile photo
                        </span>
                        <span className="block text-[11.5px] text-[#526275] truncate mt-0.5">
                          {removingMedia === "profile"
                            ? "Removing..."
                            : uploadProgress.profile !== undefined
                            ? `Uploading ${uploadProgress.profile}%...`
                            : hasCustomProfilePhoto
                            ? "Tap to change"
                            : "Tap to add"}
                        </span>
                      </div>
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={handleTriggerProfileUpload}
                        disabled={uploadProgress.profile !== undefined || removingMedia === "profile"}
                        title="Change profile photo"
                        aria-label="Change profile photo"
                        className="w-9 h-9 rounded-lg bg-[#FFFFFF] border border-[#E2E8F0] hover:border-[#1B4370]/45 hover:bg-[#EBF1F8] flex items-center justify-center text-[#15202E] cursor-pointer disabled:opacity-50 transition"
                      >
                        {uploadProgress.profile !== undefined ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#15202E]" />
                        ) : (
                          <Camera className="w-3.5 h-3.5 text-[#526275]" />
                        )}
                      </button>

                      {hasCustomProfilePhoto && (
                        <button
                          type="button"
                          onClick={() => setRemoveConfirmType("profile")}
                          disabled={uploadProgress.profile !== undefined || removingMedia === "profile"}
                          title="Remove profile photo"
                          aria-label="Remove profile photo"
                          className="w-9 h-9 rounded-lg bg-[#FFFFFF] border border-[#E2E8F0] hover:border-[#EED6D5] hover:bg-[#FBF3F2] flex items-center justify-center text-[#526275] hover:text-[#B43C3A] cursor-pointer disabled:opacity-50 transition"
                        >
                          {removingMedia === "profile" ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#B43C3A]" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Cover Photo Tile */}
                  <div className="w-full min-h-[68px] p-3 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center gap-3">
                    <button
                      id="edit-cover-photo-btn"
                      type="button"
                      onClick={handleTriggerCoverUpload}
                      disabled={uploadProgress.cover !== undefined || removingMedia === "cover"}
                      className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer disabled:opacity-60 group"
                    >
                      <div className="w-16 h-9 rounded-lg overflow-hidden border border-[#CBD5E1] bg-[#1B4370] shrink-0">
                        {resolvedCoverPhoto ? (
                          <SmartImage
                            src={editCoverUrl || resolvedCoverPhoto}
                            alt="Cover preview"
                            fallbackType="cover"
                            sizeType="thumbnail"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full bg-gradient-to-br from-[#235287] via-[#1B4370] to-[#1B4370] flex items-center justify-center">
                            <Camera className="w-3.5 h-3.5 text-white/80" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <span className="block text-[13px] font-semibold text-[#15202E] whitespace-nowrap truncate">
                          Cover banner
                        </span>
                        <span className="block text-[11.5px] text-[#526275] truncate mt-0.5">
                          {removingMedia === "cover"
                            ? "Removing..."
                            : uploadProgress.cover !== undefined
                            ? `Uploading ${uploadProgress.cover}%...`
                            : resolvedCoverPhoto
                            ? "1584 × 396 · 4:1 banner"
                            : "Tap to add banner"}
                        </span>
                      </div>
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={handleTriggerCoverUpload}
                        disabled={uploadProgress.cover !== undefined || removingMedia === "cover"}
                        title="Change cover banner"
                        aria-label="Change cover banner"
                        className="w-9 h-9 rounded-lg bg-[#FFFFFF] border border-[#E2E8F0] hover:border-[#1B4370]/45 hover:bg-[#EBF1F8] flex items-center justify-center text-[#15202E] cursor-pointer disabled:opacity-50 transition"
                      >
                        {uploadProgress.cover !== undefined ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#15202E]" />
                        ) : (
                          <Camera className="w-3.5 h-3.5 text-[#526275]" />
                        )}
                      </button>

                      {Boolean(resolvedCoverPhoto) && (
                        <button
                          type="button"
                          onClick={() => setRemoveConfirmType("cover")}
                          disabled={uploadProgress.cover !== undefined || removingMedia === "cover"}
                          title="Remove cover banner"
                          aria-label="Remove cover banner"
                          className="w-9 h-9 rounded-lg bg-[#FFFFFF] border border-[#E2E8F0] hover:border-[#EED6D5] hover:bg-[#FBF3F2] flex items-center justify-center text-[#526275] hover:text-[#B43C3A] cursor-pointer disabled:opacity-50 transition"
                        >
                          {removingMedia === "cover" ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#B43C3A]" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {uploadError && (
                  <p className="text-[12px] text-[#B43C3A] font-medium">{uploadError}</p>
                )}
              </div>

              {/* Section 2: Identity & Bio */}
              <div className="pt-5 border-t border-[#E2E8F0] flex flex-col gap-3.5">
                <span className="text-[13px] font-semibold text-[#15202E]">
                  Basic information
                </span>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="edit-fullname-input" className="text-[12px] font-medium text-[#526275]">
                      Display name
                    </label>
                    <input
                      id="edit-fullname-input"
                      type="text"
                      autoComplete="off"
                      placeholder="Your full name"
                      value={editFullName}
                      onChange={(e) => setEditFullName(e.target.value)}
                      className="w-full h-11 px-3.5 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[13px] font-medium text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 transition [&:-webkit-autofill]:shadow-[inset_0_0_0_1000px_#EBF1F8]"
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="edit-username-input" className="text-[12px] font-medium text-[#526275]">
                      Username
                    </label>
                    <div className="relative">
                      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#526275] text-[13px] font-medium">
                        @
                      </span>
                      <input
                        id="edit-username-input"
                        type="text"
                        autoComplete="off"
                        placeholder="username"
                        value={editUsername}
                        onChange={(e) => setEditUsername(e.target.value.toLowerCase().replace(/\s+/g, ""))}
                        className="w-full h-11 pl-8 pr-3.5 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[13px] font-medium text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 transition [&:-webkit-autofill]:shadow-[inset_0_0_0_1000px_#EBF1F8]"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="edit-bio-input" className="text-[12px] font-medium text-[#526275]">
                      Bio
                    </label>
                    <span className="text-[11px] text-[#526275] tabular-nums">
                      {editBio.length} chars
                    </span>
                  </div>
                  <textarea
                    id="edit-bio-input"
                    rows={3}
                    placeholder="Share your background, interests, and what you love teaching..."
                    value={editBio}
                    onChange={(e) => setEditBio(e.target.value)}
                    className="w-full p-3.5 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[13px] text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 transition resize-none leading-relaxed"
                  />
                </div>
              </div>

              {/* Section 3: Location, Availability & Languages */}
              <div className="pt-5 border-t border-[#E2E8F0] flex flex-col gap-3.5">
                <span className="text-[13px] font-semibold text-[#15202E]">
                  Location &amp; languages
                </span>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <CountryPicker
                    selectedCode={editCountryCode}
                    onChange={(c) => {
                      setEditCountryCode(c.code);
                      setEditCountry(c.name);
                    }}
                    label="Country"
                  />

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="edit-city-input" className="text-[12px] font-medium text-[#526275]">
                      City
                    </label>
                    <input
                      id="edit-city-input"
                      type="text"
                      autoComplete="off"
                      placeholder="e.g. Mumbai, London, New York"
                      value={editCity}
                      onChange={(e) => setEditCity(e.target.value)}
                      className="w-full h-11 px-3.5 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[13px] font-medium text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 transition [&:-webkit-autofill]:shadow-[inset_0_0_0_1000px_#EBF1F8]"
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="edit-availability-input" className="text-[12px] font-medium text-[#526275]">
                    Availability
                  </label>
                  <input
                    id="edit-availability-input"
                    type="text"
                    autoComplete="off"
                    placeholder="e.g. Weekends, Weekday evenings, Flexible"
                    value={editAvailability}
                    onChange={(e) => setEditAvailability(e.target.value)}
                    className="w-full h-11 px-3.5 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[13px] font-medium text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 transition"
                  />
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {["Flexible", "Weekends", "Evenings", "Morning slots"].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setEditAvailability(preset)}
                        className={`px-2.5 py-1 rounded-lg text-[11.5px] font-medium border transition cursor-pointer ${
                          editAvailability === preset
                            ? "bg-[#1B4370] text-[#FFFFFF] border-[#1B4370]"
                            : "bg-[#EBF1F8] text-[#15202E] border-[#E2E8F0] hover:bg-[#EBF1F8]"
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-col gap-1.5 pt-1">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="edit-languages-input" className="text-[12px] font-medium text-[#526275]">
                      Languages spoken
                    </label>
                    <button
                      id="edit-browse-languages-btn"
                      type="button"
                      onClick={() => setEditLanguagePickerOpen(true)}
                      className="ss-btn ss-btn-secondary ss-btn-sm"
                    >
                      <Search className="w-3.5 h-3.5 text-[#526275]" />
                      <span>Browse A–Z</span>
                    </button>
                  </div>
                  <div className="flex items-center gap-2 w-full min-w-0">
                    <input
                      id="edit-languages-input"
                      type="text"
                      placeholder="Add a language..."
                      value={editCurrentLanguage}
                      onChange={(e) => setEditCurrentLanguage(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addEditLanguage())}
                      className="w-0 min-w-0 flex-1 h-11 px-3.5 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[13px] font-medium text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 transition"
                    />
                    <button
                      type="button"
                      onClick={addEditLanguage}
                      aria-label="Add language"
                      className="ss-btn ss-btn-secondary ss-btn-lg shrink-0"
                    >
                      <Plus className="w-4 h-4 text-[#15202E]" />
                      <span>Add</span>
                    </button>
                  </div>
                  {editLanguages.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-1">
                      {editLanguages.map((lang) => (
                        <span
                          key={lang}
                          className="pl-2.5 pr-1.5 py-1 bg-[#EBF1F8] border border-[#E2E8F0] text-[12px] text-[#15202E] font-medium rounded-lg inline-flex items-center gap-1.5"
                        >
                          <span>{lang}</span>
                          <button
                            type="button"
                            onClick={() => removeEditLanguage(lang)}
                            aria-label={`Remove ${lang}`}
                            className="w-4 h-4 rounded hover:bg-[#EBF1F8] text-[#526275] hover:text-[#15202E] flex items-center justify-center transition cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Section 4: Skills Exchange */}
              <div className="pt-5 border-t border-[#E2E8F0] flex flex-col gap-4">
                <span className="text-[13px] font-semibold text-[#15202E]">
                  Skills exchange
                </span>

                {/* Skills to Teach */}
                <div className="flex flex-col gap-2 p-3.5 rounded-2xl bg-[#EBF1F8]/75 border border-[#E2E8F0]">
                  <div className="flex items-center justify-between">
                    <label htmlFor="edit-skills-teach-input" className="text-[12px] font-semibold text-[#15202E]">
                      Skills you can teach
                    </label>
                    <span className="text-[11px] text-[#15202E]">Set level &amp; add</span>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      id="edit-skills-teach-input"
                      type="text"
                      placeholder="e.g. English, Python, Guitar"
                      value={editCurrentSkillTeach}
                      onChange={(e) => setEditCurrentSkillTeach(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addEditSkillTeach())}
                      className="w-full sm:flex-1 h-11 px-3.5 bg-[#FFFFFF] border border-[#E2E8F0] rounded-xl text-[13px] font-medium text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:border-[#1B4370] transition"
                    />

                    <div className="flex items-center gap-2 shrink-0">
                      <div className="relative flex-1 sm:w-40">
                        <select
                          id="edit-skill-teach-level-select"
                          value={selectedTeachLevel}
                          onChange={(e) => setSelectedTeachLevel(e.target.value as any)}
                          className="w-full h-11 appearance-none pl-3.5 pr-8 bg-[#FFFFFF] hover:bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[12.5px] font-semibold text-[#15202E] cursor-pointer focus:outline-none focus:border-[#1B4370] transition"
                        >
                          <option value="Beginner">Beginner</option>
                          <option value="Intermediate">Intermediate</option>
                          <option value="Advanced">Advanced</option>
                          <option value="Expert">Expert</option>
                        </select>
                        <ChevronDown className="w-4 h-4 text-[#15202E] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      </div>

                      <button
                        type="button"
                        onClick={addEditSkillTeach}
                        className="ss-btn ss-btn-secondary ss-btn-lg shrink-0 !border-[#E2E8F0] !text-[#15202E] hover:!bg-[#EBF1F8]"
                      >
                        <Plus className="w-4 h-4 text-[#15202E]" />
                        <span>Add</span>
                      </button>
                    </div>
                  </div>

                  {editSkillsToTeach.filter((s) => s && s.trim()).length > 0 && (
                    <div className="flex flex-wrap gap-2 mt-0.5">
                      {editSkillsToTeach.filter((s) => s && s.trim()).map((skill) => {
                        const currentLevel = editSkillProficiencies[skill] || "Intermediate";
                        return (
                          <div
                            key={skill}
                            className="inline-flex items-center gap-2 pl-3 pr-2 py-1.5 rounded-xl bg-[#FFFFFF] border border-[#E2E8F0] hover:border-[#CBD5E1] transition"
                          >
                            <span className="text-[12.5px] font-semibold text-[#133154]">{skill}</span>

                            <div className="relative inline-flex items-center">
                              <select
                                value={currentLevel}
                                onChange={(e) => updateSkillTeachLevel(skill, e.target.value as any)}
                                className="appearance-none bg-[#EBF1F8] hover:bg-[#EBF1F8] border border-[#E2E8F0] rounded-lg pl-2 pr-6 py-1 text-[11px] font-semibold text-[#15202E] cursor-pointer focus:outline-none focus:border-[#1B4370]"
                                title="Change proficiency level"
                              >
                                <option value="Beginner">Beginner</option>
                                <option value="Intermediate">Intermediate</option>
                                <option value="Advanced">Advanced</option>
                                <option value="Expert">Expert</option>
                              </select>
                              <ChevronDown className="w-3 h-3 text-[#15202E] absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            </div>

                            <button
                              type="button"
                              onClick={() => removeEditSkillTeach(skill)}
                              className="w-6 h-6 rounded-md hover:bg-[#FBF3F2] text-[#15202E] hover:text-[#B43C3A] flex items-center justify-center transition cursor-pointer"
                              title="Remove"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Skills to Learn */}
                <div className="flex flex-col gap-2 p-3.5 rounded-2xl bg-[#F7F9FC]/80 border border-[#E2E8F0]">
                  <div className="flex items-center justify-between">
                    <label htmlFor="edit-skills-learn-input" className="text-[12px] font-semibold text-[#8C6D3A]">
                      Skills you want to learn
                    </label>
                    <span className="text-[11px] text-[#A88348]">Target level</span>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      id="edit-skills-learn-input"
                      type="text"
                      placeholder="e.g. Hindi, Spanish, UI Design"
                      value={editCurrentSkillLearn}
                      onChange={(e) => setEditCurrentSkillLearn(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addEditSkillLearn())}
                      className="w-full sm:flex-1 h-11 px-3.5 bg-[#FFFFFF] border border-[#E2E8F0] rounded-xl text-[13px] font-medium text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:border-[#A88348] transition"
                    />

                    <div className="flex items-center gap-2 shrink-0">
                      <div className="relative flex-1 sm:w-40">
                        <select
                          id="edit-skill-learn-level-select"
                          value={selectedLearnLevel}
                          onChange={(e) => setSelectedLearnLevel(e.target.value)}
                          className="w-full h-11 appearance-none pl-3.5 pr-8 bg-[#FFFFFF] hover:bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[12.5px] font-semibold text-[#15202E] cursor-pointer focus:outline-none focus:border-[#A88348] transition"
                        >
                          <option value="Beginner">Beginner</option>
                          <option value="Intermediate">Intermediate</option>
                          <option value="Advanced">Advanced</option>
                          <option value="Any Level">Any Level</option>
                        </select>
                        <ChevronDown className="w-4 h-4 text-[#A88348] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      </div>

                      <button
                        type="button"
                        onClick={addEditSkillLearn}
                        className="ss-btn ss-btn-secondary ss-btn-lg shrink-0 !border-[#E2E8F0] !text-[#8C6D3A] hover:!bg-[#EBF1F8]"
                      >
                        <Plus className="w-4 h-4 text-[#A88348]" />
                        <span>Add</span>
                      </button>
                    </div>
                  </div>

                  {editSkillsToLearn.filter((s) => s && s.trim()).length > 0 && (
                    <div className="flex flex-wrap gap-2 mt-0.5">
                      {editSkillsToLearn.filter((s) => s && s.trim()).map((skill) => {
                        const currentLevel = editLearnSkillLevels[skill] || "Beginner";
                        return (
                          <div
                            key={skill}
                            className="inline-flex items-center gap-2 pl-3 pr-2 py-1.5 rounded-xl bg-[#FFFFFF] border border-[#E2E8F0] hover:border-[#CBD5E1] transition"
                          >
                            <span className="text-[12.5px] font-semibold text-[#6E542B]">{skill}</span>

                            <div className="relative inline-flex items-center">
                              <select
                                value={currentLevel}
                                onChange={(e) => updateSkillLearnLevel(skill, e.target.value)}
                                className="appearance-none bg-[#F7F9FC] hover:bg-[#EBF1F8] border border-[#E2E8F0] rounded-lg pl-2 pr-6 py-1 text-[11px] font-semibold text-[#8C6D3A] cursor-pointer focus:outline-none focus:border-[#A88348]"
                                title="Change target level"
                              >
                                <option value="Beginner">Beginner</option>
                                <option value="Intermediate">Intermediate</option>
                                <option value="Advanced">Advanced</option>
                                <option value="Any Level">Any Level</option>
                              </select>
                              <ChevronDown className="w-3 h-3 text-[#A88348] absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            </div>

                            <button
                              type="button"
                              onClick={() => removeEditSkillLearn(skill)}
                              className="w-6 h-6 rounded-md hover:bg-[#FBF3F2] text-[#A88348] hover:text-[#B43C3A] flex items-center justify-center transition cursor-pointer"
                              title="Remove"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Section 5: Social & Web Links */}
              <div className="pt-5 border-t border-[#E2E8F0] flex flex-col gap-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-[#15202E]">
                    Social &amp; web links
                  </span>
                  <span className="text-[11px] text-[#526275]">Optional</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="edit-linkedin-input" className="text-[11.5px] font-medium text-[#526275]">
                      LinkedIn
                    </label>
                    <div className="relative">
                      <Linkedin className="w-3.5 h-3.5 text-[#526275] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="edit-linkedin-input"
                        type="text"
                        placeholder="linkedin.com/in/username"
                        value={editLinkedin}
                        onChange={(e) => setEditLinkedin(e.target.value)}
                        className="w-full h-10 pl-9 pr-3 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[12.5px] text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 transition"
                      />
                    </div>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor="edit-github-input" className="text-[11.5px] font-medium text-[#526275]">
                      GitHub
                    </label>
                    <div className="relative">
                      <Github className="w-3.5 h-3.5 text-[#526275] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="edit-github-input"
                        type="text"
                        placeholder="github.com/username"
                        value={editGithub}
                        onChange={(e) => setEditGithub(e.target.value)}
                        className="w-full h-10 pl-9 pr-3 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[12.5px] text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 transition"
                      />
                    </div>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor="edit-instagram-input" className="text-[11.5px] font-medium text-[#526275]">
                      Instagram
                    </label>
                    <div className="relative">
                      <Instagram className="w-3.5 h-3.5 text-[#526275] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="edit-instagram-input"
                        type="text"
                        placeholder="instagram.com/username"
                        value={editInstagram}
                        onChange={(e) => setEditInstagram(e.target.value)}
                        className="w-full h-10 pl-9 pr-3 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[12.5px] text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 transition"
                      />
                    </div>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor="edit-website-input" className="text-[11.5px] font-medium text-[#526275]">
                      Website
                    </label>
                    <div className="relative">
                      <Globe className="w-3.5 h-3.5 text-[#526275] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="edit-website-input"
                        type="text"
                        placeholder="example.com"
                        value={editWebsite}
                        onChange={(e) => setEditWebsite(e.target.value)}
                        className="w-full h-10 pl-9 pr-3 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[12.5px] text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 transition"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {editError && (
                <div className="p-3 bg-[#FBF3F2] border border-[#EED6D5] text-[#B43C3A] rounded-xl text-[12px] flex items-center gap-2 font-medium">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{editError}</span>
                </div>
              )}

              {/* Footer Actions */}
              <div className="pt-4 border-t border-[#E2E8F0] flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={isSavingEdits}
                  onClick={() => setIsEditing(false)}
                  className="ss-btn ss-btn-secondary ss-btn-lg"
                >
                  Cancel
                </button>
                <button
                  id="edit-save-btn"
                  type="button"
                  disabled={isSavingEdits}
                  onClick={handleSaveEdits}
                  className="flex-1 ss-btn ss-btn-primary ss-btn-lg"
                >
                  {isSavingEdits ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-[#FFFFFF]" />
                      <span>Saving changes...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4 text-[#FFFFFF]" strokeWidth={2.5} />
                      <span>Save Changes</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Conditional Privacy Shield */}
        {(isBlocked || isBlockedByThem) ? (
          <div className="p-8 bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl flex flex-col items-center text-center gap-2.5 py-12 animate-fade-in shadow-xs">
            <ShieldAlert className="w-8 h-8 text-[#526275]" />
            <h4 className="font-display text-[14px] font-semibold text-[#15202E]">Private Profile Information</h4>
            <p className="text-[12.5px] text-[#526275] leading-relaxed max-w-xs">
              {isBlocked 
                ? "This member's details are hidden because you have blocked them." 
                : "This profile has restricted details and is currently private."}
            </p>
          </div>
        ) : (() => {
          const teachList = (profile.skillsToTeach || []).filter(Boolean);
          const learnList = (profile.skillsToLearn || []).filter(Boolean);

          const myLearnLower = (currentUserProfile?.skillsToLearn || []).map((s) => s.toLowerCase().trim());
          const myTeachLower = (currentUserProfile?.skillsToTeach || []).map((s) => s.toLowerCase().trim());

          const matchedTeachForMe = !isMe
            ? teachList.filter((s) => myLearnLower.some((m) => m === s.toLowerCase().trim()))
            : [];
          const matchedLearnForThem = !isMe
            ? learnList.filter((s) => myTeachLower.some((m) => m === s.toLowerCase().trim()))
            : [];

          const openSwapWithSkill = (skillName: string) => {
            setSelectedSkill(skillName);
            setBookingStep(2);
            setIsScheduling(true);
          };

          const visibleReviews = showAllReviews ? reviews : reviews.slice(0, 3);

          const pageIndex = activeProfileTab === "profile" ? 0 : 1;
          const swipeWidth = swipeContainerRef.current?.clientWidth || 360;
          const dragRatio = Math.max(-1, Math.min(1, -swipeOffsetPx / Math.max(1, swipeWidth)));
          const tabUnderlinePercent = Math.max(0, Math.min(100, (pageIndex + dragRatio) * 100));

          const handleProfileTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
            if (
              e.touches.length !== 1 ||
              isEditing ||
              isScheduling ||
              showVerifyModal ||
              showReportDialog ||
              showBlockModal ||
              showUnfollowConfirm ||
              Boolean(fullscreenImage)
            ) {
              swipeGestureRef.current.active = false;
              return;
            }
            const touch = e.touches[0];
            swipeGestureRef.current = {
              startX: touch.clientX,
              startY: touch.clientY,
              startTime: Date.now(),
              axis: "none",
              active: true,
              currentDx: 0,
            };
          };

          const handleProfileTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
            const gesture = swipeGestureRef.current;
            if (!gesture.active || e.touches.length !== 1) return;

            const touch = e.touches[0];
            const dx = touch.clientX - gesture.startX;
            const dy = touch.clientY - gesture.startY;

            if (gesture.axis === "none") {
              if (Math.hypot(dx, dy) < 10) return;
              if (Math.abs(dx) > Math.abs(dy) * 1.25) {
                gesture.axis = "horizontal";
                setIsSwipeDragging(true);
              } else {
                gesture.axis = "vertical";
                gesture.active = false;
                return;
              }
            }

            if (gesture.axis === "horizontal") {
              const containerW = swipeContainerRef.current?.clientWidth || 360;
              let dampedDx = dx;
              if (activeProfileTab === "profile") {
                dampedDx = dx > 0 ? dx * 0.22 : Math.max(-containerW, dx);
              } else {
                dampedDx = dx < 0 ? dx * 0.22 : Math.min(containerW, dx);
              }
              gesture.currentDx = dampedDx;
              setSwipeOffsetPx(dampedDx);
            }
          };

          const handleProfileTouchEndOrCancel = () => {
            const gesture = swipeGestureRef.current;
            if (!gesture.active) {
              gesture.axis = "none";
              return;
            }

            const wasHorizontal = gesture.axis === "horizontal";
            const dx = gesture.currentDx;
            const elapsedMs = Math.max(16, Date.now() - gesture.startTime);
            const velocity = Math.abs(dx) / elapsedMs;
            const containerW = swipeContainerRef.current?.clientWidth || 360;

            gesture.active = false;
            gesture.axis = "none";
            gesture.currentDx = 0;

            if (!wasHorizontal) return;

            if (
              activeProfileTab === "profile" &&
              (dx < -containerW * 0.22 || (dx < -36 && velocity > 0.32))
            ) {
              switchProfileTab("challenges");
            } else if (
              activeProfileTab === "challenges" &&
              (dx > containerW * 0.22 || (dx > 36 && velocity > 0.32))
            ) {
              switchProfileTab("profile");
            } else {
              switchProfileTab(activeProfileTab);
            }
          };

          return (
            <div className="flex flex-col gap-4">
              {/* Instagram-Style Profile / Challenges Tab Bar */}
              <div
                role="tablist"
                aria-label="Profile sections"
                onKeyDown={(e) => {
                  if (e.key === "ArrowRight") {
                    e.preventDefault();
                    switchProfileTab("challenges");
                  } else if (e.key === "ArrowLeft") {
                    e.preventDefault();
                    switchProfileTab("profile");
                  }
                }}
                className="relative grid grid-cols-2 bg-[#FFFFFF]/92 backdrop-blur-xs border border-[#E2E8F0] rounded-2xl overflow-hidden shadow-xs"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeProfileTab === "profile"}
                  aria-controls="profile-page-panel"
                  onClick={() => switchProfileTab("profile")}
                  className={`min-h-[44px] px-3 flex items-center justify-center gap-2 text-[13px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    activeProfileTab === "profile"
                      ? "text-[#15202E]"
                      : "text-[#64748B] hover:text-[#15202E]"
                  }`}
                >
                  <User
                    className="w-4 h-4 shrink-0"
                    strokeWidth={activeProfileTab === "profile" ? 2.2 : 1.8}
                  />
                  <span>Profile</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeProfileTab === "challenges"}
                  aria-controls="profile-challenges-panel"
                  onClick={() => switchProfileTab("challenges")}
                  className={`min-h-[44px] px-3 flex items-center justify-center gap-2 text-[13px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    activeProfileTab === "challenges"
                      ? "text-[#15202E]"
                      : "text-[#64748B] hover:text-[#15202E]"
                  }`}
                >
                  <LayoutGrid
                    className="w-4 h-4 shrink-0"
                    strokeWidth={activeProfileTab === "challenges" ? 2.2 : 1.8}
                  />
                  <span>Challenges</span>
                  {challengesCount !== null && challengesCount > 0 && (
                    <span className="text-[11.5px] font-medium text-[#64748B] tabular-nums">
                      {challengesCount}
                    </span>
                  )}
                </button>

                {/* Active Tab Underline Indicator */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-0 left-0 w-1/2 h-[2.5px] bg-[#163A63] rounded-full"
                  style={{
                    transform: `translate3d(${tabUnderlinePercent}%, 0, 0)`,
                    transition: isSwipeDragging
                      ? "none"
                      : "transform 280ms cubic-bezier(0.16, 1, 0.3, 1)",
                  }}
                />
              </div>

              {/* Horizontal Swipe Viewport */}
              <div
                ref={swipeContainerRef}
                onTouchStart={handleProfileTouchStart}
                onTouchMove={handleProfileTouchMove}
                onTouchEnd={handleProfileTouchEndOrCancel}
                onTouchCancel={handleProfileTouchEndOrCancel}
                className="w-full overflow-hidden touch-pan-y"
              >
                <div
                  className="flex flex-nowrap w-full items-start will-change-transform"
                  style={{
                    transform: `translate3d(calc(${
                      activeProfileTab === "profile" ? "0%" : "-100%"
                    } + ${swipeOffsetPx}px), 0, 0)`,
                    transition: isSwipeDragging
                      ? "none"
                      : "transform 280ms cubic-bezier(0.16, 1, 0.3, 1)",
                  }}
                >
                  {/* Page 0: Original Profile Information (Skills, Battles, Details, Verification, Reviews) */}
                  <div
                    id="profile-page-panel"
                    role="tabpanel"
                    aria-hidden={activeProfileTab !== "profile"}
                    className={`w-full shrink-0 min-w-0 flex flex-col gap-5 ${
                      activeProfileTab !== "profile" && !isSwipeDragging && !isSwipeTransitioning
                        ? "h-0 overflow-hidden pointer-events-none select-none"
                        : ""
                    }`}
                  >
                    {/* 1. Skill Exchange Card (Clean hairline list with Olive & Warm Gold identity) */}
                    <div className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl overflow-hidden shadow-xs">
                      <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[#E2E8F0]">
                        {/* Offers to teach */}
                        <div className="p-5 flex flex-col gap-3">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="w-2 h-2 rounded-full bg-[#1B4370]" />
                              <h3 className="type-card-title text-[15px] text-[#15202E]">Skills taught</h3>
                            </div>
                            <span className="px-2 py-0.5 rounded-full bg-[#EBF1F8] border border-[#E2E8F0] text-[11px] font-semibold text-[#15202E] tabular-nums">{teachList.length}</span>
                          </div>

                          {teachList.length > 0 ? (
                            <div className="divide-y divide-[#E2E8F0]">
                              {teachList.map((skill) => {
                                const prof = profile.skillProficiencies?.[skill] || "Intermediate";
                                const cred = profile.skillCredentials?.[skill];
                                const segments = prof === "Beginner" ? 1 : prof === "Intermediate" ? 2 : prof === "Advanced" ? 3 : 4;
                                const isDirectMatch = matchedTeachForMe.includes(skill);

                                const RowEl = !isMe ? "button" : "div";
                                return (
                                  <RowEl
                                    key={skill}
                                    {...(!isMe
                                      ? {
                                          type: "button" as const,
                                          onClick: () => openSwapWithSkill(skill)
                                        }
                                      : {})}
                                    className={`w-full text-left py-2.5 first:pt-1 last:pb-0 flex items-center justify-between gap-3 ${
                                      !isMe ? "cursor-pointer group hover:bg-[#EBF1F8]/60 rounded-lg px-2 -mx-2 transition" : ""
                                    }`}
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <span className="text-[13.5px] font-semibold text-[#15202E] truncate">
                                          {skill}
                                        </span>
                                        {isDirectMatch && (
                                          <span className="text-[11px] font-semibold text-[#15202E] bg-[#EBF1F8] px-1.5 py-0.5 rounded-md border border-[#E2E8F0] shrink-0">
                                            Match
                                          </span>
                                        )}
                                      </div>
                                      <div className="text-[12px] text-[#526275] flex flex-wrap items-center gap-1.5 mt-0.5">
                                        <span>{prof}</span>
                                        {cred && (
                                          <>
                                            <span aria-hidden="true">·</span>
                                            <span className="text-[#526275] truncate">{cred}</span>
                                          </>
                                        )}
                                      </div>
                                    </div>

                                    <div className="flex items-center gap-2 shrink-0">
                                      <div className="flex items-center gap-1" title={`${prof} (${segments}/4)`}>
                                        {[1, 2, 3, 4].map((seg) => (
                                          <span
                                            key={`gauge-${skill}-${seg}`}
                                            className={`w-2.5 h-1.5 rounded-full ${
                                              seg <= segments ? "bg-[#1B4370]" : "bg-[#EBF1F8]"
                                            }`}
                                          />
                                        ))}
                                      </div>
                                      {!isMe && (
                                        <ChevronRight className="w-3.5 h-3.5 text-[#7B8A9C] group-hover:text-[#15202E] transition-colors" />
                                      )}
                                    </div>
                                  </RowEl>
                                );
                              })}
                            </div>
                          ) : (
                            <p className="py-3 text-[13px] text-[#526275]">No teaching skills listed yet.</p>
                          )}
                        </div>

                        {/* Want to learn */}
                        <div className="p-5 flex flex-col gap-3">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="w-2 h-2 rounded-full bg-[#A88348]" />
                              <h3 className="type-card-title text-[15px] text-[#15202E]">Want to learn</h3>
                            </div>
                            <span className="px-2 py-0.5 rounded-full bg-[#F7F9FC] border border-[#E2E8F0] text-[11px] font-semibold text-[#8C6D3A] tabular-nums">{learnList.length}</span>
                          </div>

                          {learnList.length > 0 ? (
                            <div className="divide-y divide-[#E2E8F0]">
                              {learnList.map((skill) => {
                                const targetLevel = (profile as any).learnSkillLevels?.[skill] || "Beginner";
                                const canTeachThem = matchedLearnForThem.includes(skill);

                                return (
                                  <div
                                    key={skill}
                                    className="py-2.5 first:pt-1 last:pb-0 flex items-center justify-between gap-3"
                                  >
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <span className="text-[13.5px] font-semibold text-[#15202E] truncate">
                                        {skill}
                                      </span>
                                      {canTeachThem && (
                                        <span className="text-[11px] font-semibold text-[#8C6D3A] bg-[#F7F9FC] px-1.5 py-0.5 rounded-md border border-[#E2E8F0] shrink-0">
                                          You teach
                                        </span>
                                      )}
                                    </div>
                                    <span className="text-[12px] text-[#526275] shrink-0">
                                      {targetLevel}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          ) : (
                            <p className="py-3 text-[13px] text-[#526275]">No learning goals listed yet.</p>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* 1B. Competitive Skill Battles Record */}
                    {ENABLE_SKILL_BATTLE && (
                      <ProfileBattleStatsCard
                        userId={selectedUserId}
                        userName={profile.fullName}
                        userPhoto={profile.photoUrl || profile.profilePhotoUrl}
                        onOpenBattlesHub={() => onNavigateToTab("battles")}
                      />
                    )}

                    {/* 2. Details Card (Clean hairline rows) */}
                    <div className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl p-5 flex flex-col gap-3 shadow-xs">
                      <h3 className="font-display text-[14px] font-bold text-[#15202E]">Details</h3>
                      <div className="divide-y divide-[#E2E8F0]">
                        <div className="flex items-center justify-between text-[13px] py-2.5 first:pt-1">
                          <span className="text-[#526275] flex items-center gap-2">
                            <span className="w-6 h-6 rounded-lg bg-[#EBF1F8] text-[#15202E] flex items-center justify-center">
                              <Clock className="w-3.5 h-3.5" />
                            </span>
                            Availability
                          </span>
                          <span className="text-[#15202E] font-medium">
                            {profile.availability || "Flexible"}
                          </span>
                        </div>

                        <div className="flex items-center justify-between text-[13px] py-2.5 gap-4">
                          <span className="text-[#526275] flex items-center gap-2 shrink-0">
                            <span className="w-6 h-6 rounded-lg bg-[#EBF1F8] text-[#15202E] flex items-center justify-center">
                              <Globe className="w-3.5 h-3.5" />
                            </span>
                            Languages
                          </span>
                          <span className="text-[#15202E] font-medium text-right truncate">
                            {profile.languages && profile.languages.length > 0 ? profile.languages.join(", ") : "English"}
                          </span>
                        </div>

                        <div className="flex items-center justify-between text-[13px] py-2.5 last:pb-0">
                          <span className="text-[#526275] flex items-center gap-2">
                            <span className="w-6 h-6 rounded-lg bg-[#EBF1F8] text-[#15202E] flex items-center justify-center">
                              <CalendarDays className="w-3.5 h-3.5" />
                            </span>
                            Joined
                          </span>
                          <span className="text-[#15202E] font-medium tabular-nums">{getJoinedDateString()}</span>
                        </div>
                      </div>
                    </div>

                    {/* 3. Subtle Verification Prompt (Own unverified profile only) */}
                    {isMe && !profile.verified && (
                      <div className="px-5 py-4 rounded-2xl bg-gradient-to-r from-[#EBF1F8] to-[#E2E8F0] border border-[#CBD5E1] flex items-center justify-between gap-3.5 shadow-xs">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-9 h-9 rounded-xl bg-[#1B4370] text-white flex items-center justify-center shrink-0 shadow-xs">
                            <BadgeCheck className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <h4 className="font-display text-[13.5px] font-bold text-[#15202E] truncate">
                              Get Verified
                            </h4>
                            <p className="text-[12px] text-[#526275] truncate">
                              Request a verified badge for your profile.
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowVerifyModal(true)}
                          className="ss-btn ss-btn-primary ss-btn-sm shrink-0 whitespace-nowrap"
                        >
                          Apply
                        </button>
                      </div>
                    )}

                    {/* 4. Reviews Card */}
                    <div
                      ref={reviewsSectionRef}
                      className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl p-5 flex flex-col gap-3 shadow-xs"
                    >
                      <div className="flex items-baseline justify-between gap-3">
                        <h3 className="font-display text-[14px] font-bold text-[#15202E]">Reviews</h3>
                        {reviews.length > 0 && (
                          <span className="text-[12px] text-[#526275] tabular-nums inline-flex items-center gap-1">
                            <Star className="w-3.5 h-3.5 fill-[#A88348] text-[#A88348]" />
                            <strong className="text-[#15202E] font-semibold">{avgRating.toFixed(1)}</strong>
                            <span>· {reviews.length}</span>
                          </span>
                        )}
                      </div>

                      {reviews.length === 0 ? (
                        <p className="py-3 text-[13px] text-[#526275] text-center">No reviews yet.</p>
                      ) : (
                        <>
                          <div className="divide-y divide-[#E2E8F0]">
                            {visibleReviews.map((review) => (
                              <div
                                key={review.id}
                                className="py-3 first:pt-1 last:pb-0 flex flex-col gap-1"
                              >
                                <div className="flex justify-between items-center gap-2">
                                  <span className="text-[13.5px] font-semibold text-[#15202E] truncate">
                                    {review.reviewerName}
                                  </span>
                                  <div className="flex gap-0.5 shrink-0">
                                    {Array.from({ length: 5 }).map((_, idx) => (
                                      <Star
                                        key={idx}
                                        className={`w-3.5 h-3.5 ${
                                          idx < review.rating ? "text-[#A88348] fill-[#A88348]" : "text-[#CBD5E1]"
                                        }`}
                                      />
                                    ))}
                                  </div>
                                </div>
                                <p className="text-[13px] text-[#526275] leading-relaxed font-normal">
                                  &ldquo;{review.comment}&rdquo;
                                </p>
                              </div>
                            ))}
                          </div>

                          {reviews.length > 3 && (
                            <button
                              type="button"
                              onClick={() => setShowAllReviews((prev) => !prev)}
                              className="pt-2.5 border-t border-[#E2E8F0] text-[12.5px] font-semibold text-[#15202E] hover:text-[#133154] transition text-center cursor-pointer"
                            >
                              {showAllReviews ? "Show less" : `Show all ${reviews.length} reviews`}
                            </button>
                          )}
                        </>
                      )}
                    </div>

                    {/* Complete profile prompt harmonized with app palette */}
                    {isMe && (!profile.bio || !profile.skillsToTeach || profile.skillsToTeach.length === 0 || !profile.skillsToLearn || profile.skillsToLearn.length === 0) && (
                      <div className="p-5 rounded-2xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-between gap-4 shadow-xs">
                        <div className="min-w-0">
                          <h4 className="font-display text-[14px] font-bold text-[#15202E]">Finish setting up your profile</h4>
                          <p className="text-[12.5px] text-[#526275] mt-0.5 leading-relaxed">
                            Add your bio and skills so peers can discover you for swaps.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={handleEditProfileToggle}
                          className="ss-btn ss-btn-primary ss-btn-md shrink-0 whitespace-nowrap"
                        >
                          Complete
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Page 1: Full-Width Instagram-Style Challenges Page (Uploaded & Completed Tabs + 3-Col Grid) */}
                  <div
                    id="profile-challenges-panel"
                    role="tabpanel"
                    aria-hidden={activeProfileTab !== "challenges"}
                    className={`w-full shrink-0 min-w-0 flex flex-col gap-5 ${
                      activeProfileTab !== "challenges" && !isSwipeDragging && !isSwipeTransitioning
                        ? "h-0 overflow-hidden pointer-events-none select-none"
                        : ""
                    }`}
                  >
                    <ProfileChallengesGallery
                      targetUserId={profile.uid || selectedUserId}
                      currentUserId={currentUserId}
                      currentUserEmail={auth.currentUser?.email || currentUserProfile?.email || null}
                      currentUserProfile={currentUserProfile}
                      isMe={isMe}
                      isActive={isTabActive}
                      onSelectUser={onSelectUser}
                      onCreateChallenge={() => onNavigateToTab("search")}
                      onCountChange={setChallengesCount}
                    />
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

      </div>

      {/* Scheduling Session Booking Modal Overlay */}
      {isScheduling && !isMe && (() => {
        const now = new Date();
        const formatDateTimeLocal = (date: Date) => {
          const year = date.getFullYear();
          const month = String(date.getMonth() + 1).padStart(2, "0");
          const day = String(date.getDate()).padStart(2, "0");
          const hours = String(date.getHours()).padStart(2, "0");
          const minutes = String(date.getMinutes()).padStart(2, "0");
          return `${year}-${month}-${day}T${hours}:${minutes}`;
        };
        const minDateTime = roundToNearest15(formatDateTimeLocal(now));
        const selectedDateObject = sessionDateTime ? new Date(sessionDateTime) : null;

        // Step definitions with icons and subtitles
        const stepMetadata = [
          { icon: "📚", title: "What do you want to learn?", desc: `Select from ${profile.fullName}'s expert skills.` },
          { icon: "🎓", title: "What will you teach?", desc: "Your partner will learn this from you in return." },
          { icon: "⏱", title: "How long should the session be?", desc: "Choose a duration that fits your learning pace." },
          { icon: "🎥", title: "How do you want to connect?", desc: "Choose your preferred communication protocol." },
          { icon: "📅", title: "Choose Date & Time", desc: "Select a time comfortable for both practitioners to swap skills." },
          { icon: "💬", title: "Exchange Goals & Notes", desc: "Specify any targets, questions, or learning paths." }
        ];

        return (
          <div className="fixed inset-0 z-[120] bg-[#1B4370]/45 backdrop-blur-md flex items-center justify-center p-3 sm:p-4 font-sans overflow-y-auto pb-20 sm:pb-6">
            <div className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-3xl p-5 sm:p-6 w-full max-w-xl flex flex-col max-h-[85vh] sm:max-h-[88vh] shadow-2xl relative overflow-hidden text-[#15202E] my-auto">
              
              {/* Modal Header */}
              <div className="flex justify-between items-start pb-3 border-b border-[#E2E8F0] gap-4 shrink-0">
                <div className="flex flex-col gap-0.5">
                  <h3 className="font-display font-bold text-base sm:text-lg text-[#15202E]">
                    Request skill swap
                  </h3>
                  <span className="text-xs text-[#526275]">Learn one skill, teach one skill in return.</span>
                </div>
                <button
                  id="close-schedule-modal-btn"
                  type="button"
                  onClick={() => {
                    setIsScheduling(false);
                    setBookingStep(1);
                    setSubmittingStage("idle");
                  }}
                  aria-label="Close"
                  className="ss-btn ss-btn-tertiary ss-btn-icon-sm shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Step Progress Bar */}
              {!sessionSuccess && (
                <div className="flex flex-col gap-1.5 py-3 shrink-0">
                  <div className="flex items-center justify-between text-[12px] text-[#526275] tabular-nums">
                    <span>Step {bookingStep} of 6 · <strong className="text-[#15202E] font-semibold">{stepMetadata[bookingStep - 1].title}</strong></span>
                    <span className="text-[#15202E] font-semibold">{Math.round((bookingStep / 6) * 100)}%</span>
                  </div>
                  <div className="grid grid-cols-6 gap-1.5">
                    {[1, 2, 3, 4, 5, 6].map((i) => (
                      <div
                        key={i}
                        className={`h-1.5 rounded-full transition-all duration-300 ${
                          i === bookingStep
                            ? "bg-[#1B4370]"
                            : i < bookingStep
                            ? "bg-[#1B4370]"
                            : "bg-[#EBF1F8]"
                        }`}
                      />
                    ))}
                  </div>
                </div>
              )}

              {sessionError && (
                <div className="p-3 bg-[#FBF3F2] border border-[#EED6D5] rounded-2xl text-xs text-[#B43C3A] flex items-center gap-2 font-medium shrink-0 my-1">
                  <AlertCircle className="w-4 h-4 text-[#B43C3A] shrink-0" />
                  <span>{sessionError}</span>
                </div>
              )}

              {/* Success Screen */}
              {sessionSuccess ? (
                <div className="flex flex-col items-center text-center py-8 px-4 gap-5 animate-fade-in overflow-y-auto">
                  <div className="w-16 h-16 rounded-full border border-[#E2E8F0] flex items-center justify-center bg-[#EBF1F8]">
                    <Check className="w-7 h-7 text-[#15202E] stroke-[2.5]" />
                  </div>
                  
                  <div className="flex flex-col gap-1.5">
                    <h4 className="font-display font-bold text-[18px] text-[#15202E] tracking-tight">Request Sent</h4>
                    <p className="text-[13.5px] text-[#526275]">Waiting for your partner to confirm.</p>
                    <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 bg-[#EBF1F8] border border-[#E2E8F0] rounded-full text-[11px] text-[#526275] self-center">
                      <Clock className="w-3.5 h-3.5 text-[#15202E]" />
                      <span>Estimated response: <strong className="text-[#15202E]">Under 10 minutes</strong></span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setIsScheduling(false);
                      setSessionSuccess(false);
                      setSelectedSkill("");
                      setSkillToTeach("");
                      setSessionDateTime("");
                      setSessionNotes("");
                      setBookingStep(1);
                      setSubmittingStage("idle");
                      onNavigateToTab("sessions");
                    }}
                    className="w-full ss-btn ss-btn-primary ss-btn-lg"
                  >
                    <span>View Sessions</span>
                    <ArrowRight className="w-4 h-4 text-[#FFFFFF]" />
                  </button>
                </div>
              ) : fetchingTeachableSkills ? (
                <div className="py-2">
                  <SkeletonLoader type="swap" />
                </div>
              ) : teachableSkills.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center py-10 px-4 gap-4 bg-[#EBF1F8] border border-[#E2E8F0] rounded-2xl">
                  <div className="w-11 h-11 rounded-full bg-[#FBF3F2] border border-[#EED6D5] flex items-center justify-center text-[#B43C3A]">
                    <AlertCircle className="w-5 h-5" />
                  </div>
                  <div className="flex flex-col gap-1">
                    <h4 className="font-display text-[14px] font-semibold text-[#15202E]">Booking Unavailable</h4>
                    <p className="text-[12.5px] text-[#526275] max-w-xs leading-relaxed">
                      This user has not listed any teachable skills yet.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsScheduling(false)}
                    className="ss-btn ss-btn-secondary ss-btn-md"
                  >
                    Close
                  </button>
                </div>
              ) : (
                <form onSubmit={(e) => { e.preventDefault(); if (bookingStep === 6) handleScheduleSession(e); }} className="flex flex-col flex-1 min-h-0">
                  
                  {/* Scrollable Body Content */}
                  <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 space-y-3.5 py-1">
                    {/* Step Description */}
                    <p className="text-[12.5px] text-[#15202E] leading-snug px-3 py-2 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl font-medium">
                      {stepMetadata[bookingStep - 1].desc}
                    </p>

                    {/* ACTIVE QUESTION PANEL */}
                    <div className="flex flex-col gap-4">
                    
                    {/* STEP 1: Learn Skill Selection */}
                    {bookingStep === 1 && (
                      <div className="flex flex-col gap-3 animate-fade-in">
                        <div className="relative">
                          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526275]" />
                          <input
                            type="text"
                            placeholder="Search their skills..."
                            value={learnSearch}
                            onChange={(e) => setLearnSearch(e.target.value)}
                            className="w-full h-11 pl-10 pr-4 bg-[#EBF1F8] focus:bg-[#FFFFFF] border border-[#E2E8F0] rounded-xl text-[13.5px] text-[#15202E] placeholder-[#7B8A9C] focus:outline-none focus:border-[#1B4370] transition"
                          />
                        </div>
                        
                        <div className="grid grid-cols-2 gap-2.5 max-h-48 overflow-y-auto pr-1">
                          {(teachableSkills.filter(s => s.toLowerCase().includes(learnSearch.toLowerCase())).length > 0
                            ? teachableSkills.filter(s => s.toLowerCase().includes(learnSearch.toLowerCase()))
                            : ["Python", "English", "UI Design", "Photography"].filter(s => s.toLowerCase().includes(learnSearch.toLowerCase()))
                          ).map((skill) => {
                            const isSelected = selectedSkill === skill;
                            return (
                              <button
                                key={skill}
                                type="button"
                                onClick={() => {
                                  setSelectedSkill(skill);
                                  setSessionError("");
                                  setBookingStep(2);
                                }}
                                className={`p-3.5 rounded-xl border text-left flex items-center justify-between transition group cursor-pointer active:scale-[0.98] ${
                                  isSelected
                                    ? "border-[#1B4370] bg-[#1B4370] text-[#FFFFFF] shadow-xs"
                                    : "border-[#E2E8F0] bg-[#EBF1F8] text-[#15202E] hover:border-[#CBD5E1] hover:bg-[#EBF1F8]"
                                }`}
                              >
                                <div className="flex flex-col min-w-0">
                                  <span className="text-[13px] font-semibold truncate">{skill}</span>
                                  <span className={`text-[11px] ${isSelected ? "text-white/80" : "text-[#526275]"}`}>Available</span>
                                </div>
                                {isSelected ? (
                                  <Check className="w-4 h-4 text-white shrink-0" />
                                ) : (
                                  <ArrowRight className="w-3.5 h-3.5 text-[#15202E] opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* STEP 2: Teach Skill Selection */}
                    {bookingStep === 2 && (
                      <div className="flex flex-col gap-4 animate-fade-in">
                        <div className="relative">
                          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526275]" />
                          <input
                            type="text"
                            placeholder="Type a skill you can teach them..."
                            value={skillToTeach}
                            onChange={(e) => {
                              setSkillToTeach(e.target.value);
                              setTeachSearch(e.target.value);
                              setSessionError("");
                            }}
                            className="w-full h-11 pl-10 pr-4 bg-[#EBF1F8] focus:bg-[#FFFFFF] border border-[#E2E8F0] rounded-xl text-[13.5px] text-[#15202E] placeholder-[#7B8A9C] focus:outline-none focus:border-[#1B4370] transition"
                          />
                        </div>

                        <div className="flex flex-col gap-2">
                          <span className="text-[12px] font-medium text-[#526275]">Suggestions based on your profile</span>
                          <div className="flex flex-wrap gap-2">
                            {(currentUserProfile?.skillsToTeach && currentUserProfile.skillsToTeach.length > 0
                              ? currentUserProfile.skillsToTeach
                              : ["TypeScript", "React", "Spanish", "Product Strategy", "Growth Marketing"]
                            ).filter(s => s.toLowerCase().includes(teachSearch.toLowerCase())).map((skill) => {
                              const isSelected = skillToTeach === skill;
                              return (
                                <button
                                  key={skill}
                                  type="button"
                                  onClick={() => {
                                    setSkillToTeach(skill);
                                    setSessionError("");
                                    setBookingStep(3);
                                  }}
                                  className={`px-3.5 py-2 rounded-xl text-[12.5px] font-semibold border transition active:scale-[0.98] cursor-pointer ${
                                    isSelected
                                      ? "bg-[#1B4370] border-[#1B4370] text-[#FFFFFF]"
                                      : "bg-[#EBF1F8] border-[#E2E8F0] text-[#15202E] hover:bg-[#EBF1F8]"
                                  }`}
                                >
                                  {skill}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* STEP 3: Duration selection */}
                    {bookingStep === 3 && (
                      <div className="grid grid-cols-3 gap-2.5 animate-fade-in">
                        {[
                          { value: 30, label: "30 min", desc: "Quick check-in & exchange" },
                          { value: 60, label: "60 min", desc: "Balanced deep dive" },
                          { value: 90, label: "90 min", desc: "Extended workshop" }
                        ].map((dur) => {
                          const isSelected = sessionDuration === dur.value;
                          return (
                            <button
                              key={dur.value}
                              type="button"
                              onClick={() => {
                                setSessionDuration(dur.value);
                                setBookingStep(4);
                              }}
                              className={`p-4 rounded-xl border flex flex-col items-center text-center justify-between gap-2 min-h-[104px] transition active:scale-[0.98] cursor-pointer ${
                                isSelected
                                  ? "border-[#1B4370] bg-[#1B4370] text-[#FFFFFF]"
                                  : "border-[#E2E8F0] bg-[#EBF1F8] text-[#15202E] hover:border-[#CBD5E1] hover:bg-[#EBF1F8]"
                              }`}
                            >
                              <span className="text-[14px] font-bold">{dur.label}</span>
                              <span className={`text-[11px] leading-snug ${isSelected ? "text-white/80" : "text-[#526275]"}`}>{dur.desc}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* STEP 4: Protocol selection */}
                    {bookingStep === 4 && (
                      <div className="grid grid-cols-3 gap-2.5 animate-fade-in">
                        {[
                          { value: "HD Video Call", label: "Video Call", icon: Camera },
                          { value: "Voice Call", label: "Voice Call", icon: Phone },
                          { value: "Chat Session", label: "Chat Session", icon: MessageSquare }
                        ].map((item) => {
                          const isSelected = sessionType === item.value;
                          const IconComponent = item.icon;
                          return (
                            <button
                              key={item.value}
                              type="button"
                              onClick={() => {
                                setSessionType(item.value as any);
                                setBookingStep(5);
                              }}
                              className={`p-4 rounded-xl border flex flex-col items-center text-center gap-2.5 transition active:scale-[0.98] cursor-pointer ${
                                isSelected
                                  ? "border-[#1B4370] bg-[#1B4370] text-[#FFFFFF]"
                                  : "border-[#E2E8F0] bg-[#EBF1F8] text-[#15202E] hover:border-[#CBD5E1] hover:bg-[#EBF1F8]"
                              }`}
                            >
                              <IconComponent className={`w-5 h-5 ${isSelected ? "text-[#FFFFFF]" : "text-[#15202E]"}`} />
                              <span className="text-[12.5px] font-semibold">{item.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* STEP 5: Date and Time */}
                    {bookingStep === 5 && (() => {
                      const now = new Date();
                      const todayStr = getLocalDateString(now);
                      
                      const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
                      const tomorrowStr = getLocalDateString(tomorrow);
                      
                      const in2Days = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
                      const in2DaysStr = getLocalDateString(in2Days);

                      const curDateStr = sessionDateTime ? sessionDateTime.split("T")[0] : tomorrowStr;
                      const curTimeStr = sessionDateTime && sessionDateTime.includes("T") ? sessionDateTime.split("T")[1] : "10:00";
                      const isSelectedDateToday = curDateStr === todayStr;

                      const updateDateTime = (newDate: string, newTime: string) => {
                        setSessionError("");
                        setSessionDateTime(`${newDate}T${newTime}`);
                      };

                      const timePresets = [
                        { label: "09:00 AM", value: "09:00" },
                        { label: "11:00 AM", value: "11:00" },
                        { label: "02:00 PM", value: "14:00" },
                        { label: "04:00 PM", value: "16:00" },
                        { label: "06:00 PM", value: "18:00" },
                        { label: "08:00 PM", value: "20:00" },
                      ];

                      const isCurrentChoicePast = isPastDateTime(curDateStr, curTimeStr, now);

                      return (
                        <div className="flex flex-col gap-4 animate-fade-in">
                          {/* Quick Date Presets & Date Picker */}
                          <div className="flex flex-col gap-2">
                            <label className="text-[12px] font-semibold text-[#15202E] flex items-center gap-1.5">
                              <Calendar className="w-3.5 h-3.5 text-[#15202E]" /> Select date
                            </label>

                            <div className="grid grid-cols-3 gap-2">
                              {[
                                { label: "Today", date: todayStr },
                                { label: "Tomorrow", date: tomorrowStr },
                                { label: "In 2 Days", date: in2DaysStr },
                              ].map((item) => (
                                <button
                                  key={item.date}
                                  type="button"
                                  onClick={() => {
                                    if (item.date === todayStr && isPastTimeSlot(item.date, curTimeStr, now)) {
                                      const nextSlot = timePresets.find(p => !isPastTimeSlot(item.date, p.value, now));
                                      const fallbackTime = nextSlot ? nextSlot.value : getLocalTimeString(new Date(now.getTime() + 30 * 60 * 1000));
                                      updateDateTime(item.date, fallbackTime);
                                    } else {
                                      updateDateTime(item.date, curTimeStr);
                                    }
                                  }}
                                  className={`h-9 px-3 rounded-xl border text-[12.5px] font-semibold transition active:scale-[0.98] cursor-pointer ${
                                    curDateStr === item.date
                                      ? "border-[#1B4370] bg-[#1B4370] text-[#FFFFFF]"
                                      : "border-[#E2E8F0] bg-[#EBF1F8] text-[#15202E] hover:bg-[#EBF1F8] hover:border-[#CBD5E1]"
                                  }`}
                                >
                                  {item.label}
                                </button>
                              ))}
                            </div>

                            <input
                              type="date"
                              value={curDateStr}
                              min={todayStr}
                              onChange={(e) => {
                                const newDate = e.target.value;
                                if (newDate === todayStr && isPastTimeSlot(newDate, curTimeStr, now)) {
                                  const nextSlot = timePresets.find(p => !isPastTimeSlot(newDate, p.value, now));
                                  const fallbackTime = nextSlot ? nextSlot.value : getLocalTimeString(new Date(now.getTime() + 30 * 60 * 1000));
                                  updateDateTime(newDate, fallbackTime);
                                } else {
                                  updateDateTime(newDate, curTimeStr);
                                }
                              }}
                              className="w-full h-11 px-3.5 bg-[#EBF1F8] focus:bg-[#FFFFFF] border border-[#E2E8F0] rounded-xl text-[13px] text-[#15202E] focus:outline-none focus:border-[#1B4370] font-medium"
                              required
                            />
                          </div>

                          {/* Quick Time Presets & Custom Time Picker */}
                          <div className="flex flex-col gap-2">
                            <label className="text-[12px] font-semibold text-[#15202E] flex items-center gap-1.5">
                              <Clock className="w-3.5 h-3.5 text-[#15202E]" /> Select time
                            </label>

                            <div className="grid grid-cols-3 gap-2">
                              {timePresets.map((preset) => {
                                const isPast = isPastTimeSlot(curDateStr, preset.value, now);
                                const isSelected = curTimeStr === preset.value && !isPast;
                                return (
                                  <button
                                    key={preset.value}
                                    type="button"
                                    disabled={isPast}
                                    onClick={() => {
                                      if (!isPast) {
                                        updateDateTime(curDateStr, preset.value);
                                      }
                                    }}
                                    title={isPast ? "This time slot has already passed today" : undefined}
                                    className={`h-9 px-2 rounded-xl border text-[12px] font-semibold transition tabular-nums ${
                                      isPast
                                        ? "opacity-40 bg-[#EBF1F8] border-[#E2E8F0] text-[#7B8A9C] cursor-not-allowed line-through"
                                        : isSelected
                                        ? "border-[#1B4370] bg-[#1B4370] text-[#FFFFFF] cursor-pointer"
                                        : "border-[#E2E8F0] bg-[#EBF1F8] text-[#15202E] hover:bg-[#EBF1F8] hover:border-[#CBD5E1] cursor-pointer"
                                    }`}
                                  >
                                    {preset.label}
                                  </button>
                                );
                              })}
                            </div>

                            <div className="flex items-center gap-2 mt-1">
                              <span className="text-[12px] text-[#526275] shrink-0 font-medium">Custom time:</span>
                              <input
                                type="time"
                                value={curTimeStr}
                                min={isSelectedDateToday ? getLocalTimeString(now) : undefined}
                                onChange={(e) => updateDateTime(curDateStr, e.target.value)}
                                className={`flex-1 h-10 px-3 bg-[#EBF1F8] focus:bg-[#FFFFFF] border rounded-xl text-[13px] text-[#15202E] focus:outline-none font-medium transition ${
                                  isCurrentChoicePast ? "border-[#EED6D5] bg-[#FBF3F2] focus:border-[#B43C3A]" : "border-[#E2E8F0] focus:border-[#1B4370]"
                                }`}
                                required
                              />
                            </div>

                            {isCurrentChoicePast && (
                              <div className="p-2.5 bg-[#F7F9FC] border border-[#E2E8F0] rounded-xl flex items-center gap-2 text-xs text-[#8C6D3A] animate-fade-in">
                                <AlertCircle className="w-4 h-4 text-[#A88348] shrink-0" />
                                <span>Please select a future time.</span>
                              </div>
                            )}
                          </div>

                          {selectedDateObject && !isCurrentChoicePast && (
                            <div className="p-3.5 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl flex flex-col gap-1.5 text-xs">
                              <div className="flex justify-between items-center">
                                <span className="text-[#15202E] font-medium">Scheduled slot</span>
                                <span className="font-semibold text-[#15202E] tabular-nums">
                                  {selectedDateObject.toLocaleString([], {
                                    weekday: "short",
                                    month: "short",
                                    day: "numeric",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                    hour12: true
                                  })}
                                </span>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* STEP 6: Optional goals note */}
                    {bookingStep === 6 && (
                      <div className="flex flex-col gap-3 animate-fade-in">
                        <div className="flex justify-between items-center">
                          <span className="text-[12px] font-medium text-[#526275]">Quick topics</span>
                          <span className="text-[11.5px] font-mono text-[#526275] tabular-nums">
                            {sessionNotes.length}/200
                          </span>
                        </div>
                        
                        <div className="flex flex-wrap gap-2">
                          {[
                            "I'm a beginner.",
                            "I need interview preparation.",
                            "I only want to practice speaking."
                          ].map((note) => (
                            <button
                              key={note}
                              type="button"
                              onClick={() => {
                                setSessionNotes(note);
                              }}
                              className="px-3 py-1.5 bg-[#EBF1F8] hover:bg-[#EBF1F8] border border-[#E2E8F0] text-[12px] font-medium rounded-xl text-[#15202E] transition cursor-pointer"
                            >
                              {note}
                            </button>
                          ))}
                        </div>

                        <textarea
                          value={sessionNotes}
                          onChange={(e) => setSessionNotes(e.target.value.substring(0, 200))}
                          placeholder="Specify what you want to learn or any topics you wish to cover..."
                          className="w-full h-24 p-3.5 bg-[#EBF1F8] focus:bg-[#FFFFFF] border border-[#E2E8F0] rounded-xl text-[13px] text-[#15202E] placeholder-[#7B8A9C] focus:outline-none focus:border-[#1B4370] transition resize-none leading-relaxed"
                          maxLength={200}
                        />
                      </div>
                    )}

                  </div>
                  </div>

                  {/* BOTTOM NAVIGATION ACTIONS */}
                  <div className="flex items-center gap-2.5 mt-3 pt-3 border-t border-[#E2E8F0] shrink-0 bg-[#FFFFFF] z-10">
                    {bookingStep > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          setSessionError("");
                          setBookingStep(prev => prev - 1);
                        }}
                        className="ss-btn ss-btn-secondary ss-btn-lg shrink-0"
                      >
                        <ChevronLeft className="w-4 h-4 text-[#526275]" />
                        <span>Back</span>
                      </button>
                    )}

                    {bookingStep < 6 ? (
                      <button
                        type="button"
                        onClick={() => {
                          if (bookingStep === 1 && !selectedSkill) {
                            setSessionError("Please select the skill you want to learn first.");
                            return;
                          }
                          if (bookingStep === 2 && !skillToTeach) {
                            setSessionError("Please select or specify the skill you will teach first.");
                            return;
                          }
                          if (bookingStep === 5) {
                            const curDate = sessionDateTime ? sessionDateTime.split("T")[0] : getLocalDateString(new Date(Date.now() + 24 * 60 * 60 * 1000));
                            const curTime = sessionDateTime && sessionDateTime.includes("T") ? sessionDateTime.split("T")[1] : "10:00";
                            const effectiveDateTime = sessionDateTime || `${curDate}T${curTime}`;
                            const validation = validateSessionDateTime(effectiveDateTime, new Date());
                            if (!validation.isValid) {
                              setSessionError(validation.error || "Please select a future time.");
                              return;
                            }
                            if (!sessionDateTime) {
                              setSessionDateTime(effectiveDateTime);
                            }
                          }
                          setSessionError("");
                          setBookingStep(prev => prev + 1);
                        }}
                        className="flex-1 ss-btn ss-btn-primary ss-btn-lg"
                      >
                        <span>Continue</span>
                        <ChevronRight className="w-4 h-4 text-[#FFFFFF]" />
                      </button>
                    ) : (
                      <button
                        id="schedule-submit-btn"
                        type="button"
                        onClick={(e) => handleScheduleSession(e)}
                        disabled={sessionLoading}
                        className="flex-1 ss-btn ss-btn-primary ss-btn-lg"
                      >
                        {submittingStage === "idle" && (
                          <span>Send Swap Request</span>
                        )}
                        {submittingStage === "matching" && (
                          <div className="flex items-center gap-2">
                            <span className="w-4 h-4 border-2 border-[#FFFFFF] border-t-transparent rounded-full animate-spin"></span>
                            <span>Checking availability...</span>
                          </div>
                        )}
                        {submittingStage === "sending" && (
                          <div className="flex items-center gap-2">
                            <span className="w-4 h-4 border-2 border-[#FFFFFF] border-t-transparent rounded-full animate-spin"></span>
                            <span>Sending request...</span>
                          </div>
                        )}
                        {submittingStage === "done" && (
                          <div className="flex items-center gap-2">
                            <Check className="w-4 h-4 text-[#FFFFFF]" />
                            <span>Request Sent</span>
                          </div>
                        )}
                      </button>
                    )}
                  </div>

                </form>
              )}
            </div>
          </div>
        );
      })()}

      {/* Report User Dialog Modal */}
      {showReportDialog && (
        <div className="fixed inset-0 z-50 bg-[#1B4370]/45 backdrop-blur-xs flex items-center justify-center p-4 font-sans">
          <div className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-3xl p-6 w-full max-w-sm flex flex-col gap-4 animate-scale-up shadow-2xl">
            <div className="flex justify-between items-center border-b border-[#E2E8F0] pb-3">
              <h3 className="font-display font-bold text-[15.5px] text-[#B43C3A] flex items-center gap-1.5">
                <Flag className="w-4 h-4" /> Report Misconduct
              </h3>
              <button
                type="button"
                onClick={() => setShowReportDialog(false)}
                className="ss-btn ss-btn-tertiary ss-btn-icon-sm shrink-0"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {reportSuccess ? (
              <div className="flex flex-col items-center text-center py-6 gap-3 animate-fade-in">
                <div className="w-12 h-12 rounded-full bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center text-[#15202E]">
                  <Check className="w-6 h-6" />
                </div>
                <h4 className="font-display font-semibold text-[15px] text-[#15202E]">Report Received</h4>
                <p className="text-[12.5px] text-[#526275] leading-relaxed">
                  The moderation team has been notified. Thank you for helping keep SwapSkill safe.
                </p>
              </div>
            ) : (
              <form onSubmit={handleReportUser} className="flex flex-col gap-4">
                <p className="text-[12.5px] text-[#526275] leading-relaxed">
                  Describe the violation or abusive behavior. Verified reports are reviewed within 24 hours.
                </p>
                <textarea
                  id="report-reason-input"
                  rows={4}
                  required
                  placeholder="Provide details of the incident..."
                  value={reportReason}
                  onChange={(e) => setReportReason(e.target.value)}
                  className="w-full p-3.5 bg-[#EBF1F8] focus:bg-[#FFFFFF] border border-[#E2E8F0] rounded-xl text-[13px] text-[#15202E] placeholder-[#7B8A9C] focus:outline-none focus:border-[#1B4370] resize-none leading-relaxed"
                />
                {reportError && (
                  <p className="text-[12px] text-red-600 font-medium">{reportError}</p>
                )}
                <button
                  type="submit"
                  disabled={reportLoading || !reportReason.trim()}
                  className="w-full ss-btn ss-btn-destructive ss-btn-lg"
                >
                  {reportLoading ? "Submitting..." : "Submit Report"}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Encrypted Verification Application Modal (Admin-reviewed only) */}
      {isMe && profile && (
        <GetVerifiedModal
          isOpen={showVerifyModal}
          profile={profile}
          onClose={() => setShowVerifyModal(false)}
        />
      )}

      {/* Fullscreen Photo Viewer */}
      <AnimatePresence>
        {fullscreenImage && (
          <FullscreenViewer
            src={fullscreenImage.src}
            alt={fullscreenImage.alt}
            layoutId={fullscreenImage.layoutId}
            showDownload={fullscreenImage.showDownload}
            onClose={() => setFullscreenImage(null)}
          />
        )}
      </AnimatePresence>

      {/* Unfollow Confirmation Dialog Modal */}
      <AnimatePresence>
        {showUnfollowConfirm && profile && (
          <div className="fixed inset-0 z-50 bg-[#1B4370]/45 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4 font-sans">
            <motion.div 
              initial={{ scale: 0.96, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.96, opacity: 0 }}
              className="bg-[#FFFFFF] border-t sm:border border-[#E2E8F0] rounded-t-3xl sm:rounded-2xl p-6 pb-7 sm:pb-6 w-full sm:max-w-[360px] flex flex-col gap-4 shadow-2xl"
            >
              <div className="flex flex-col items-center text-center gap-3">
                <UserAvatar
                  user={profile}
                  userId={profile.uid}
                  name={profile.fullName || "User"}
                  className="w-14 h-14 border border-[#CBD5E1]"
                />
                <div className="flex flex-col gap-1">
                  <h3 className="font-display font-bold text-[15.5px] text-[#15202E]">Remove connection with @{profile.username}?</h3>
                  <p className="text-[#526275] text-[12.5px] leading-relaxed">
                    Are you sure you want to disconnect from {profile.fullName}?
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2.5 mt-1">
                <button
                  type="button"
                  onClick={() => setShowUnfollowConfirm(false)}
                  className="flex-1 ss-btn ss-btn-secondary ss-btn-lg"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowUnfollowConfirm(false);
                    handleFollowToggle(); // Trigger actual unfollow
                  }}
                  className="flex-1 ss-btn ss-btn-destructive ss-btn-lg"
                >
                  Disconnect
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showSaveSuccessToast && (
          <motion.div
            initial={{ y: -14, opacity: 0, scale: 0.96 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: -10, opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="fixed top-[max(env(safe-area-inset-top,0px)+14px,16px)] inset-x-0 mx-auto w-fit max-w-[calc(100vw-2rem)] z-[99995] bg-[#1B4370]/95 border border-white/12 text-white backdrop-blur-xl px-3.5 py-2 rounded-full shadow-[0_12px_32px_-8px_rgba(27,67,112,0.5)] flex items-center gap-2 pointer-events-none select-none"
          >
            <div className="w-4 h-4 rounded-full bg-[#1B4370]/30 text-[#CBD5E1] flex items-center justify-center shrink-0">
              <Check className="w-2.5 h-2.5 stroke-[2.75]" />
            </div>
            <span className="text-[12.5px] font-medium tracking-[-0.01em] text-white whitespace-nowrap">
              Profile updated
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {toast && (
          <PremiumToast 
            message={toast.message} 
            type={toast.type} 
            onClose={() => setToast(null)} 
          />
        )}
      </AnimatePresence>

      {/* Block / Unblock User Confirmation Modal */}
      <BlockUserConfirmModal
        isOpen={showBlockModal}
        mode={blockModalMode}
        targetUser={{
          uid: selectedUserId,
          username: profile?.username,
          fullName: profile?.fullName,
          photoUrl: resolveUserAvatarUrl(profile)
        }}
        onConfirm={handleConfirmBlockAction}
        onClose={() => setShowBlockModal(false)}
      />

      {/* Image Cropper Modal for Profile Avatar and Cover Banner */}
      <ImageCropModal
        isOpen={cropModalState.isOpen}
        imageSrc={cropModalState.imageSrc}
        cropType={cropModalState.cropType}
        isProcessing={cropModalState.isUploading}
        onClose={() => {
          if (!cropModalState.isUploading) {
            setCropModalState({
              isOpen: false,
              imageSrc: null,
              cropType: "profile",
              isUploading: false,
            });
          }
        }}
        onConfirm={handleConfirmCrop}
      />

      {/* Profile & Cover Photo Action Sheet */}
      <AnimatePresence>
        {isMe && mediaActionSheet.isOpen && (
          <div
            className="fixed inset-0 z-50 bg-[#1B4370]/45 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4 font-sans"
            onClick={() => {
              if (!removingMedia) {
                setMediaActionSheet((prev) => ({ ...prev, isOpen: false }));
              }
            }}
          >
            <motion.div
              initial={{ y: 24, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 20, opacity: 0 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-label={mediaActionSheet.type === "profile" ? "Manage profile photo" : "Manage cover banner"}
              className="w-full sm:max-w-[380px] bg-[#FFFFFF] border-t sm:border border-[#E2E8F0] rounded-t-[26px] sm:rounded-2xl overflow-hidden shadow-2xl"
              style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 16px)" }}
            >
              <div className="w-9 h-1 bg-[#CBD5E1] rounded-full mx-auto mt-2.5 sm:hidden" />

              {/* Header */}
              <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  {mediaActionSheet.type === "profile" ? (
                    <UserAvatar
                      user={profile}
                      userId={profile.uid}
                      src={hasCustomProfilePhoto ? resolvedProfilePhoto : ""}
                      name={resolvedFullName}
                      className="w-10 h-10 border border-[#CBD5E1] shrink-0"
                    />
                  ) : (
                    <div className="w-14 h-9 rounded-lg overflow-hidden border border-[#CBD5E1] bg-[#1B4370] shrink-0">
                      <SmartImage
                        src={resolvedCoverPhoto}
                        alt="Cover banner"
                        fallbackType="cover"
                        sizeType="thumbnail"
                        className="w-full h-full object-cover"
                      />
                    </div>
                  )}
                  <div className="min-w-0">
                    <h3 className="font-display text-[15px] font-bold text-[#15202E] truncate">
                      {mediaActionSheet.type === "profile" ? "Profile Photo" : "Cover Banner"}
                    </h3>
                    <p className="text-[12px] text-[#526275] truncate">
                      {mediaActionSheet.type === "profile"
                        ? "Choose a new photo or remove current"
                        : "1584 × 396 recommended size"}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={Boolean(removingMedia)}
                  onClick={() => setMediaActionSheet((prev) => ({ ...prev, isOpen: false }))}
                  aria-label="Close"
                  className="ss-btn ss-btn-tertiary ss-btn-icon-sm shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Actions */}
              <div className="divide-y divide-[#E2E8F0]">
                <button
                  type="button"
                  disabled={Boolean(removingMedia)}
                  onClick={() => {
                    const targetType = mediaActionSheet.type;
                    setMediaActionSheet((prev) => ({ ...prev, isOpen: false }));
                    if (targetType === "profile") {
                      handleTriggerProfileUpload();
                    } else {
                      handleTriggerCoverUpload();
                    }
                  }}
                  className="w-full min-h-[52px] px-5 flex items-center gap-3.5 text-left hover:bg-[#EBF1F8] active:bg-[#EBF1F8] transition-colors cursor-pointer disabled:opacity-50"
                >
                  <span className="w-9 h-9 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center text-[#15202E] shrink-0">
                    <Camera className="w-4 h-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-semibold text-[#15202E]">
                      {mediaActionSheet.type === "profile" ? "Upload new photo" : "Upload new banner"}
                    </span>
                    <span className="block text-[11.5px] text-[#526275]">
                      Select and crop an image
                    </span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[#7B8A9C] shrink-0" />
                </button>

                <button
                  type="button"
                  disabled={Boolean(removingMedia)}
                  onClick={() => {
                    const targetType = mediaActionSheet.type;
                    setMediaActionSheet((prev) => ({ ...prev, isOpen: false }));
                    if (targetType === "profile" && hasCustomProfilePhoto) {
                      setFullscreenImage({
                        src: resolvedProfilePhoto,
                        alt: resolvedFullName,
                        layoutId: "profile-photo-fullscreen",
                        showDownload: false,
                      });
                    } else if (targetType === "cover" && resolvedCoverPhoto) {
                      setFullscreenImage({
                        src: resolvedCoverPhoto,
                        alt: "Cover Banner",
                        layoutId: "cover-photo-fullscreen",
                        showDownload: true,
                      });
                    }
                  }}
                  className="w-full min-h-[52px] px-5 flex items-center gap-3.5 text-left hover:bg-[#EBF1F8] active:bg-[#EBF1F8] transition-colors cursor-pointer disabled:opacity-50"
                >
                  <span className="w-9 h-9 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center text-[#15202E] shrink-0">
                    <Eye className="w-4 h-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-semibold text-[#15202E]">
                      View full size
                    </span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[#7B8A9C] shrink-0" />
                </button>

                <button
                  type="button"
                  disabled={Boolean(removingMedia)}
                  onClick={() => void handleRemoveMedia(mediaActionSheet.type)}
                  className="w-full min-h-[52px] px-5 flex items-center gap-3.5 text-left hover:bg-[#FBF3F2] active:bg-[#F5E1E0] transition-colors cursor-pointer disabled:opacity-60"
                >
                  <span className="w-9 h-9 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] flex items-center justify-center text-[#B43C3A] shrink-0">
                    {removingMedia === mediaActionSheet.type ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Trash2 className="w-4 h-4" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-semibold text-[#B43C3A]">
                      {removingMedia === mediaActionSheet.type
                        ? "Removing..."
                        : mediaActionSheet.type === "profile"
                        ? "Remove profile photo"
                        : "Remove cover banner"}
                    </span>
                    <span className="block text-[11.5px] text-[#B43C3A]/85">
                      {mediaActionSheet.type === "profile"
                        ? "Revert to initials avatar"
                        : "Revert to default navy banner"}
                    </span>
                  </div>
                </button>
              </div>

              <div className="px-4 pt-3">
                <button
                  type="button"
                  disabled={Boolean(removingMedia)}
                  onClick={() => setMediaActionSheet((prev) => ({ ...prev, isOpen: false }))}
                  className="w-full ss-btn ss-btn-secondary ss-btn-lg"
                >
                  Cancel
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Edit Profile Inline Remove Media Confirmation */}
      <AnimatePresence>
        {isMe && removeConfirmType && (
          <div
            className="fixed inset-0 z-50 bg-[#1B4370]/45 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4 font-sans"
            onClick={() => {
              if (!removingMedia) setRemoveConfirmType(null);
            }}
          >
            <motion.div
              initial={{ scale: 0.96, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.96, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              className="bg-[#FFFFFF] border-t sm:border border-[#E2E8F0] rounded-t-3xl sm:rounded-2xl p-6 pb-7 sm:pb-6 w-full sm:max-w-[360px] flex flex-col gap-4 shadow-2xl"
            >
              <div className="flex flex-col items-center text-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-[#FBF3F2] border border-[#EED6D5] flex items-center justify-center text-[#B43C3A]">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div className="flex flex-col gap-1">
                  <h3 className="font-display font-bold text-[15.5px] text-[#15202E]">
                    {removeConfirmType === "profile" ? "Remove profile photo?" : "Remove cover banner?"}
                  </h3>
                  <p className="text-[#526275] text-[12.5px] leading-relaxed">
                    {removeConfirmType === "profile"
                      ? "Your avatar will switch back to your initials badge until you upload a new photo."
                      : "Your banner will revert to the clean default SwapSkill backdrop."}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2.5 mt-1">
                <button
                  type="button"
                  disabled={Boolean(removingMedia)}
                  onClick={() => setRemoveConfirmType(null)}
                  className="flex-1 ss-btn ss-btn-secondary ss-btn-lg"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={Boolean(removingMedia)}
                  onClick={() => void handleRemoveMedia(removeConfirmType)}
                  className="flex-1 ss-btn ss-btn-destructive ss-btn-lg"
                >
                  {removingMedia === removeConfirmType ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Removing...</span>
                    </>
                  ) : (
                    <span>Remove</span>
                  )}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* A-Z Searchable Language Picker Modal */}
      <SearchablePickerModal
        isOpen={editLanguagePickerOpen}
        onClose={() => setEditLanguagePickerOpen(false)}
        title="Select Languages Spoken"
        searchPlaceholder="Search language A–Z (e.g. Hindi, English, Spanish)..."
        options={WORLD_LANGUAGES.map((l) => ({ value: l, label: l }))}
        selectedValues={editLanguages}
        multiSelect
        onToggleMulti={(lang) => {
          setEditLanguages((prev) => {
            const exists = prev.some((l) => l.toLowerCase() === lang.toLowerCase());
            if (exists) {
              return prev.filter((l) => l.toLowerCase() !== lang.toLowerCase());
            }
            return [...prev, lang];
          });
        }}
      />
    </div>
  );
}
