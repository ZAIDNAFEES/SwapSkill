import React, { useState, useEffect, useMemo, useRef } from "react";
import { collection, onSnapshot, doc, getDoc, deleteDoc, updateDoc } from "firebase/firestore";
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  linkWithCredential,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  updatePassword,
} from "firebase/auth";
import { auth, db } from "../firebase";
import { getUserDocWithLegacyFallback } from "../utils/profileLoader";
import { useApp } from "../context/AppContext";
import { logWarn } from "../utils/logger";
import { formatFriendlyApiError } from "../utils/apiConfig";
import {
  isUserEmailVerifiedOrTrusted,
  sendEmailChangeLink,
  sendPasswordResetLink,
  sendVerificationLink,
} from "../utils/firebaseEmailActions";
import { LEGAL_ROUTES, navigateToLegalRoute } from "../legal/legalRoutes";
import { UserProfile, Session } from "../types";
import { UserAvatar } from "./UserAvatar";
import logoImg from "../assets/logo.jpg";
import { 
  ChevronLeft,
  ChevronRight,
  User, 
  Bell, 
  Slash, 
  HelpCircle, 
  LogOut, 
  Trash2, 
  CheckCircle,
  Mail,
  Key,
  Clock,
  AlertTriangle,
  ShieldCheck,
  Shield,
  Info,
  RotateCcw,
  AlertCircle,
  Search,
  Volume2,
  Smartphone,
  PhoneCall,
  MessageSquare,
  Play,
  Square,
  Sparkles,
  Loader2,
  Check,
  ExternalLink,
  FileText,
  BadgeCheck,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Eye,
  EyeOff,
  Lock
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { safeLocalStorage } from "../utils/safeStorage";
import { Capacitor } from "@capacitor/core";
import { pushNotificationService } from "../services/mobile/pushNotificationService";
import {
  mobileForegroundService,
  CallPermissionsStatus,
  CallAlertDiagnostics
} from "../services/mobile/foregroundService";
import { mobileLifecycleService } from "../services/mobile/lifecycle";
import { 
  playNotificationSound,
  playSessionReminder10Min,
  playSessionStarting,
  startIncomingCallRingtone,
  stopIncomingCallRingtone,
  triggerHapticFeedback
} from "../utils/sound";
import BlockUserConfirmModal from "./BlockUserConfirmModal";
import { PremiumToast } from "./PremiumConfirmSheets";
import { useBackHandler } from "../utils/navigationManager";
import {
  restoreDeletedSession,
  permanentlyDeleteSession,
  autoCleanupExpiredSessions,
  getTimestampMs
} from "../services/sessionTrashService";
import GetVerifiedModal from "./GetVerifiedModal";
import AdminVerificationPanel from "./AdminVerificationPanel";
import { isVerificationAdminEmail } from "../utils/verificationAdmin";

interface SettingsViewProps {
  currentUserId: string;
  onClose: () => void;
  onLogOut: () => void;
}

type ActiveSection = "menu" | "account" | "notifications" | "blocked" | "security" | "verificationAdmin" | "help" | "about" | "recentlyDeleted" | "privacy" | "terms";

// ==========================================
// iOS-STYLE UI COMPONENTS
// ==========================================

function IOSToggle({
  checked,
  onChange,
  disabled = false,
  ariaLabel
}: {
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onChange}
      className={`relative inline-flex h-[28px] w-[48px] shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none select-none ${
        checked ? "bg-[#1B4370]" : "bg-[#CBD5E1] dark:bg-[#39393D]"
      } ${disabled ? "opacity-50 cursor-not-allowed" : ""}`}
    >
      <span
        className={`pointer-events-none inline-block h-[24px] w-[24px] rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out transform ${
          checked ? "translate-x-5" : "translate-x-0"
        }`}
      />
    </button>
  );
}

function IOSGroup({
  title,
  footer,
  children
}: {
  title?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col">
      {title && (
        <div className="px-4 pb-1.5 pt-3.5 text-[11.5px] font-semibold text-[#526275] dark:text-neutral-500 uppercase tracking-[0.04em] select-none">
          {title}
        </div>
      )}
      <div className="rounded-2xl bg-[#FFFFFF] dark:bg-[#1C1C1E] border border-[#E2E8F0] dark:border-white/10 overflow-hidden shadow-[0_2px_8px_rgba(27,67,112,0.03)] divide-y divide-[#E2E8F0]/75 dark:divide-white/10">
        {children}
      </div>
      {footer && (
        <div className="px-4 pt-1.5 text-[12px] text-[#526275] dark:text-neutral-500 leading-relaxed select-none">
          {footer}
        </div>
      )}
    </div>
  );
}

function IOSRow({
  icon: Icon,
  iconBg,
  title,
  subtitle,
  rightContent,
  onClick,
  showChevron = true,
  destructive = false
}: {
  icon?: any;
  iconBg?: string;
  title: string;
  subtitle?: string;
  rightContent?: React.ReactNode;
  onClick?: () => void;
  showChevron?: boolean;
  destructive?: boolean;
}) {
  const content = (
    <div className="flex items-center gap-3.5 px-4 py-3 min-h-[52px] w-full text-left transition hover:bg-[#EBF1F8] active:bg-[#EBF1F8]/70 dark:active:bg-white/[0.04]">
      {Icon && (
        <div
          className={`w-[32px] h-[32px] rounded-xl flex items-center justify-center shrink-0 ${iconBg || "bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0]"}`}
        >
          <Icon className="w-[16px] h-[16px] stroke-[2]" />
        </div>
      )}
      <div className="flex-1 min-w-0 pr-1">
        <div className={`text-[14.5px] leading-snug tracking-[-0.01em] ${destructive ? "text-[#B43C3A] font-semibold text-center" : "text-[#15202E] dark:text-[#FFFFFF] font-medium"}`}>
          {title}
        </div>
        {subtitle && (
          <div className="text-[12px] text-[#526275] dark:text-neutral-400 leading-tight mt-0.5 truncate">
            {subtitle}
          </div>
        )}
      </div>
      {rightContent && <div className="shrink-0 flex items-center gap-2">{rightContent}</div>}
      {showChevron && (
        <ChevronRight className="w-4 h-4 text-[#7B8A9C] dark:text-neutral-600 shrink-0 stroke-[2]" />
      )}
    </div>
  );

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className="w-full text-left cursor-pointer select-none">
        {content}
      </button>
    );
  }
  return content;
}

// ==========================================
// MAIN SETTINGS VIEW
// ==========================================

export default function SettingsView({ currentUserId, onClose, onLogOut }: SettingsViewProps) {
  const { 
    currentUserProfile, 
    updateProfile, 
    setShowLogoutConfirm, 
    setShowDeleteConfirm,
    setAccountActionMode,
    sessions = [],
    refreshSessions,
    profilesCache = {},
    soundPreferences,
    updateSoundPreferences
  } = useApp();
  
  const [activeSection, setActiveSection] = useState<ActiveSection>("menu");
  const [showGetVerifiedModal, setShowGetVerifiedModal] = useState(false);
  const [localVerifyPending, setLocalVerifyPending] = useState(false);

  const isVerificationAdmin = isVerificationAdminEmail(
    auth.currentUser?.email || currentUserProfile?.email
  );

  const changeSection = (section: ActiveSection) => {
    stopIncomingCallRingtone();
    setIsPlayingRingtonePreview(false);
    setActiveSection(section);
  };

  // Sound ringtone preview state
  const [isPlayingRingtonePreview, setIsPlayingRingtonePreview] = useState(false);
  const [playingToneId, setPlayingToneId] = useState<string | null>(null);

  const handleToggleRingtonePreview = () => {
    if (isPlayingRingtonePreview) {
      stopIncomingCallRingtone();
      setIsPlayingRingtonePreview(false);
    } else {
      startIncomingCallRingtone("settings_preview");
      setIsPlayingRingtonePreview(true);
    }
  };

  const playToneAudition = (id: string, playFn: () => void) => {
    setPlayingToneId(id);
    playFn();
    setTimeout(() => setPlayingToneId(null), 1200);
  };

  // Stop ringtone preview on unmount or section change
  useEffect(() => {
    return () => {
      stopIncomingCallRingtone();
    };
  }, [activeSection]);

  // Background Push State
  const [pushPermStatus, setPushPermStatus] = useState<string>("default");
  const [isEnablingPush, setIsEnablingPush] = useState(false);
  const [isPushAlertsEnabled, setIsPushAlertsEnabled] = useState<boolean>(() => {
    const saved = safeLocalStorage.getItem("swap_push_notifications_enabled");
    if (saved !== null) return saved === "true";
    return typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted";
  });

  useEffect(() => {
    if (typeof window !== "undefined" && "Notification" in window) {
      setPushPermStatus(Notification.permission);
      if (Notification.permission === "denied") {
        setIsPushAlertsEnabled(false);
      } else if (Notification.permission === "granted") {
        setIsPushAlertsEnabled(true);
        safeLocalStorage.setItem("swap_push_notifications_enabled", "true");
      }
    }
  }, [activeSection]);

  useEffect(() => {
    const handlePushStatusChanged = (e: any) => {
      const enabled = e.detail?.enabled ?? true;
      setIsPushAlertsEnabled(enabled);
      if (typeof window !== "undefined" && "Notification" in window) {
        setPushPermStatus(Notification.permission);
      }
    };
    window.addEventListener("swap_push_status_changed", handlePushStatusChanged);
    return () => window.removeEventListener("swap_push_status_changed", handlePushStatusChanged);
  }, []);

  const handleTogglePushAlerts = async () => {
    if (isPushAlertsEnabled) {
      setIsPushAlertsEnabled(false);
      safeLocalStorage.setItem("swap_push_notifications_enabled", "false");
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("swap_push_status_changed", { detail: { enabled: false } }));
      }
      setToast({ message: "High-priority push alerts turned off", type: "success" });
    } else {
      setIsEnablingPush(true);
      try {
        const granted = await pushNotificationService.requestPermissionAndRegister(currentUserId);
        if (typeof window !== "undefined" && "Notification" in window) {
          setPushPermStatus(Notification.permission);
        }
        if (granted) {
          setIsPushAlertsEnabled(true);
          safeLocalStorage.setItem("swap_push_notifications_enabled", "true");
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("swap_push_status_changed", { detail: { enabled: true } }));
          }
          setToast({ message: "High-priority push alerts enabled", type: "success" });
        } else {
          setIsPushAlertsEnabled(false);
          safeLocalStorage.setItem("swap_push_notifications_enabled", "false");
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("swap_push_status_changed", { detail: { enabled: false } }));
          }
          setToast({ message: "Please allow notifications in browser or device settings", type: "error" });
        }
      } catch (e: any) {
        setToast({ message: e.message || "Failed to enable notifications", type: "error" });
      } finally {
        setIsEnablingPush(false);
      }
    }
  };

  // Unblock confirmation modal states
  const [showUnblockModal, setShowUnblockModal] = useState(false);
  const [selectedUserToUnblock, setSelectedUserToUnblock] = useState<UserProfile | null>(null);
  const [toast, setToast] = useState<{ message: string; type: "success" | "error" } | null>(null);

  // Intercept back button when in a sub-section or when unblock modal is open
  useBackHandler(showUnblockModal, () => {
    setShowUnblockModal(false);
  });
  useBackHandler(activeSection !== "menu", () => {
    setActiveSection("menu");
  });
  
  // Recently Deleted State
  const [restoringSessionId, setRestoringSessionId] = useState<string | null>(null);
  const [permanentDeleteTarget, setPermanentDeleteTarget] = useState<Session | null>(null);
  const [isDeletingPermanently, setIsDeletingPermanently] = useState(false);
  const [trashToast, setTrashToast] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [trashSearchQuery, setTrashSearchQuery] = useState("");

  const deletedSessions = useMemo(() => {
    return sessions
      .filter((s) => s.status === "deleted" || s.deletedAt)
      .sort((a, b) => {
        const timeA = getTimestampMs(a.deletedAt) || 0;
        const timeB = getTimestampMs(b.deletedAt) || 0;
        return timeB - timeA;
      });
  }, [sessions]);

  const filteredDeletedSessions = useMemo(() => {
    if (!trashSearchQuery.trim()) return deletedSessions;
    const q = trashSearchQuery.toLowerCase();
    return deletedSessions.filter((s) => {
      const isTeacher = s.teacherId === currentUserId;
      const otherName = isTeacher ? (s.learnerName || s.studentName || "") : (s.teacherName || "");
      const skill = (s.skillName || s.skill || "").toLowerCase();
      return otherName.toLowerCase().includes(q) || skill.includes(q);
    });
  }, [deletedSessions, trashSearchQuery, currentUserId]);

  // Auto cleanup expired deleted sessions (older than 30 days) whenever Recently Deleted is opened
  useEffect(() => {
    if (activeSection === "recentlyDeleted" && deletedSessions.length > 0) {
      autoCleanupExpiredSessions(deletedSessions, currentUserId)
        .then((cleanedIds) => {
          if (cleanedIds.length > 0) {
            setTrashToast({
              type: "success",
              text: `Auto-cleaned ${cleanedIds.length} expired session${cleanedIds.length > 1 ? "s" : ""} (>30 days).`
            });
            setTimeout(() => setTrashToast(null), 4000);
            refreshSessions?.();
          }
        })
        .catch((err) => {
          console.warn("Auto cleanup error:", err);
        });
    }
  }, [activeSection, deletedSessions, currentUserId, refreshSessions]);

  // Restore Session Handler
  const handleRestoreSession = async (session: Session) => {
    try {
      setRestoringSessionId(session.id);
      setTrashToast(null);
      const res = await restoreDeletedSession(session, currentUserId);
      setTrashToast({
        type: "success",
        text: `Session restored as ${res.restoredStatus === "completed" ? "Completed" : "Active"}.`
      });
      setTimeout(() => setTrashToast(null), 3500);
      refreshSessions?.();
    } catch (err: any) {
      console.error("Error restoring session:", err);
      setTrashToast({
        type: "error",
        text: err.message || "Failed to restore session."
      });
      setTimeout(() => setTrashToast(null), 4000);
    } finally {
      setRestoringSessionId(null);
    }
  };

  // Permanent Delete Handler
  const handleConfirmPermanentDelete = async () => {
    if (!permanentDeleteTarget) return;
    try {
      setIsDeletingPermanently(true);
      setTrashToast(null);
      await permanentlyDeleteSession(permanentDeleteTarget.id, currentUserId);
      setTrashToast({
        type: "success",
        text: "Session permanently deleted."
      });
      setTimeout(() => setTrashToast(null), 3500);
      setPermanentDeleteTarget(null);
      refreshSessions?.();
    } catch (err: any) {
      console.error("Error permanently deleting session:", err);
      setTrashToast({
        type: "error",
        text: err.message || "Failed to permanently delete session."
      });
      setTimeout(() => setTrashToast(null), 4000);
    } finally {
      setIsDeletingPermanently(false);
    }
  };
  
  // Blocked users state
  const [blockedIds, setBlockedIds] = useState<string[]>([]);
  const [blockedProfiles, setBlockedProfiles] = useState<Record<string, UserProfile>>({});
  const [loadingBlocked, setLoadingBlocked] = useState(false);
  const [unblockingId, setUnblockingId] = useState<string | null>(null);

  // Account & Security state (native Firebase Authentication state)
  type VerificationSource = "google" | "firebase" | "none";
  interface AccountOverviewState {
    loaded: boolean;
    loading: boolean;
    email: string;
    providers: string[];
    emailVerified: boolean;
    verificationSource: VerificationSource;
  }

  const deriveLocalProviders = (): string[] => {
    const user = auth.currentUser;
    if (!user) return [];
    const list = (user.providerData || [])
      .map((p) => p?.providerId)
      .filter((id): id is string => Boolean(id));
    if (list.length === 0 && user.email) {
      return ["password"];
    }
    return Array.from(new Set(list));
  };

  const [accountOverview, setAccountOverview] = useState<AccountOverviewState>(() => {
    const user = auth.currentUser;
    const providers = deriveLocalProviders();
    const hasGoogle = providers.includes("google.com");
    const verified = isUserEmailVerifiedOrTrusted(user);
    return {
      loaded: false,
      loading: false,
      email: user?.email || currentUserProfile?.email || "",
      providers,
      emailVerified: verified,
      verificationSource: verified ? (hasGoogle ? "google" : "firebase") : "none",
    };
  });

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const currentPasswordRef = useRef<HTMLInputElement | null>(null);
  const newPasswordRef = useRef<HTMLInputElement | null>(null);
  const confirmPasswordRef = useRef<HTMLInputElement | null>(null);
  const newEmailInputRef = useRef<HTMLInputElement | null>(null);
  const changeEmailPasswordRef = useRef<HTMLInputElement | null>(null);

  const restoreScrollPosition = React.useCallback((savedScrollTop: number) => {
    if (typeof window === "undefined") return;
    requestAnimationFrame(() => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = savedScrollTop;
      }
    });
  }, []);

  const focusFieldWithoutScroll = React.useCallback(
    (ref: React.RefObject<HTMLInputElement | null>, savedScrollTop: number) => {
      if (typeof window === "undefined") return;
      requestAnimationFrame(() => {
        try {
          ref.current?.focus({ preventScroll: true });
        } catch {
          // Focus best-effort without shifting scroll
        }
        if (scrollContainerRef.current) {
          scrollContainerRef.current.scrollTop = savedScrollTop;
        }
      });
    },
    []
  );

  // Scoped feedback states (rendered directly inside their relevant sections so scroll never jumps)
  const [verifyEmailFeedback, setVerifyEmailFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [isSendingFirebaseVerifyLink, setIsSendingFirebaseVerifyLink] = useState(false);
  const [verifyEmailCooldown, setVerifyEmailCooldown] = useState(0);

  const [emailChangeFeedback, setEmailChangeFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Change Email (Firebase native reauthentication + verifyBeforeUpdateEmail link)
  const [showChangeEmailPanel, setShowChangeEmailPanel] = useState(false);
  const [newEmailInput, setNewEmailInput] = useState("");
  const [changeEmailPassword, setChangeEmailPassword] = useState("");
  const [showChangeEmailPassword, setShowChangeEmailPassword] = useState(false);
  const [changeEmailBusy, setChangeEmailBusy] = useState(false);
  const [pendingVerificationLinkEmail, setPendingVerificationLinkEmail] = useState<string | null>(null);

  // Provider-aware Password Management
  const [showPasswordPanel, setShowPasswordPanel] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);
  const [isSendingPasswordReset, setIsSendingPasswordReset] = useState(false);
  const [passwordFieldErrors, setPasswordFieldErrors] = useState<{
    current?: string;
    next?: string;
    confirm?: string;
    form?: string;
  }>({});
  const [passwordSuccessMsg, setPasswordSuccessMsg] = useState<string | null>(null);
  const [passwordResetFeedback, setPasswordResetFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const hasGoogleProvider = accountOverview.providers.includes("google.com");
  const hasPasswordProvider = accountOverview.providers.includes("password");

  const mapFirebaseAccountError = (err: any, fallback: string): string => {
    const code = String(err?.code || "").toLowerCase();
    if (code === "auth/wrong-password" || code === "auth/invalid-credential") {
      return "Incorrect current password. Please check and try again.";
    }
    if (code === "auth/weak-password") {
      return "Please choose a stronger password (at least 6 characters).";
    }
    if (code === "auth/requires-recent-login") {
      return "For your security, please verify your credentials again before saving this change.";
    }
    if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
      return "Google confirmation was cancelled. Please try again when ready.";
    }
    if (code === "auth/email-already-in-use" || code === "auth/email-already-exists") {
      return "That email address is already linked to another SwapSkill account.";
    }
    if (code === "auth/invalid-email" || code === "auth/invalid-new-email") {
      return "Please enter a valid email address.";
    }
    if (code === "auth/too-many-requests") {
      return "Too many attempts right now. Please wait a moment and try again.";
    }
    if (code === "auth/credential-already-in-use") {
      return "This credential is already linked to another account.";
    }
    if (code === "auth/provider-already-linked") {
      return "Password login is already enabled for this account.";
    }
    return formatFriendlyApiError(err, fallback);
  };

  const refreshAccountStatus = React.useCallback(async () => {
    const user = auth.currentUser;
    if (!user) return;
    setAccountOverview((prev) => ({ ...prev, loading: true }));

    try {
      try {
        await user.reload();
      } catch (reloadErr) {
        logWarn("account.status.userReload", reloadErr);
      }

      const freshUser = auth.currentUser || user;
      const providers = Array.from(
        new Set(
          (freshUser.providerData || [])
            .map((p) => p?.providerId)
            .filter((id): id is string => Boolean(id))
        )
      );
      if (providers.length === 0 && freshUser.email) {
        providers.push("password");
      }

      const currentEmail = (freshUser.email || currentUserProfile?.email || "").trim();
      const verified = isUserEmailVerifiedOrTrusted(freshUser);
      const hasGoogle = providers.includes("google.com");

      if (verified) {
        try {
          await freshUser.getIdToken(true);
        } catch (tokenErr) {
          logWarn("account.status.tokenRefresh", tokenErr);
        }
      }

      // If user clicked the Firebase verifyBeforeUpdateEmail link, sync Firestore profile email cleanly
      if (
        freshUser.email &&
        currentUserProfile?.email &&
        freshUser.email.trim().toLowerCase() !== currentUserProfile.email.trim().toLowerCase()
      ) {
        setPendingVerificationLinkEmail(null);
        updateProfile({ email: freshUser.email.trim().toLowerCase() }).catch((syncErr) => {
          logWarn("account.status.profileEmailSync", syncErr);
        });
      }

      setAccountOverview({
        loaded: true,
        loading: false,
        email: currentEmail,
        providers,
        emailVerified: verified,
        verificationSource: verified ? (hasGoogle ? "google" : "firebase") : "none",
      });
    } catch (err) {
      logWarn("account.status.refresh", err);
      setAccountOverview((prev) => ({ ...prev, loaded: true, loading: false }));
    }
  }, [currentUserProfile?.email, updateProfile]);

  useEffect(() => {
    if (activeSection === "account") {
      void refreshAccountStatus();
    }
  }, [activeSection, refreshAccountStatus]);

  useEffect(() => {
    if (verifyEmailCooldown <= 0) return;
    const t = setTimeout(() => setVerifyEmailCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(t);
  }, [verifyEmailCooldown]);

  const handleSendFirebaseVerificationEmail = async () => {
    const user = auth.currentUser;
    if (!user || isSendingFirebaseVerifyLink || verifyEmailCooldown > 0) return;
    const savedScrollTop = scrollContainerRef.current?.scrollTop ?? 0;
    setVerifyEmailFeedback(null);
    setIsSendingFirebaseVerifyLink(true);
    try {
      await sendVerificationLink(user);
      setVerifyEmailCooldown(45);
      setVerifyEmailFeedback({
        type: "success",
        text: `Verification link sent to ${user.email || accountOverview.email}. Open the link in your inbox, then tap "Refresh status".`,
      });
    } catch (err: any) {
      if (String(err?.code || "").toLowerCase() === "auth/too-many-requests") {
        setVerifyEmailCooldown(45);
      }
      setVerifyEmailFeedback({
        type: "error",
        text: mapFirebaseAccountError(err, "Could not send Firebase verification email right now."),
      });
    } finally {
      setIsSendingFirebaseVerifyLink(false);
      restoreScrollPosition(savedScrollTop);
    }
  };

  const resetChangeEmailFlow = () => {
    setNewEmailInput("");
    setChangeEmailPassword("");
    setShowChangeEmailPassword(false);
    setEmailChangeFeedback(null);
  };

  const handleToggleChangeEmailPanel = () => {
    const savedScrollTop = scrollContainerRef.current?.scrollTop ?? 0;
    if (showChangeEmailPanel) {
      setShowChangeEmailPanel(false);
      resetChangeEmailFlow();
    } else {
      resetChangeEmailFlow();
      setShowChangeEmailPanel(true);
    }
    restoreScrollPosition(savedScrollTop);
  };

  const handleSendEmailChangeLink = async (e: React.FormEvent) => {
    e.preventDefault();
    const user = auth.currentUser;
    if (!user || changeEmailBusy) return;
    const savedScrollTop = scrollContainerRef.current?.scrollTop ?? 0;

    const cleanNewEmail = newEmailInput.trim().toLowerCase();
    if (!cleanNewEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanNewEmail)) {
      setEmailChangeFeedback({ type: "error", text: "Please enter a valid new email address." });
      focusFieldWithoutScroll(newEmailInputRef, savedScrollTop);
      return;
    }
    if (cleanNewEmail === (user.email || accountOverview.email || "").trim().toLowerCase()) {
      setEmailChangeFeedback({
        type: "error",
        text: "Enter a new email address different from your current one.",
      });
      focusFieldWithoutScroll(newEmailInputRef, savedScrollTop);
      return;
    }
    if (hasPasswordProvider && !changeEmailPassword) {
      setEmailChangeFeedback({
        type: "error",
        text: "Enter your current password to confirm this email change.",
      });
      focusFieldWithoutScroll(changeEmailPasswordRef, savedScrollTop);
      return;
    }

    setEmailChangeFeedback(null);
    setChangeEmailBusy(true);
    try {
      // Proper Firebase reauthentication before requesting email update verification link
      if (hasPasswordProvider) {
        const currentLoginEmail = user.email || accountOverview.email;
        if (!currentLoginEmail) {
          throw new Error("Current sign-in email is unavailable.");
        }
        const credential = EmailAuthProvider.credential(currentLoginEmail, changeEmailPassword);
        await reauthenticateWithCredential(user, credential);
      } else {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: "select_account" });
        await reauthenticateWithPopup(user, provider);
      }

      await sendEmailChangeLink(user, cleanNewEmail);
      setPendingVerificationLinkEmail(cleanNewEmail);
      setShowChangeEmailPanel(false);
      resetChangeEmailFlow();
      setEmailChangeFeedback({
        type: "success",
        text: `Verification link sent to ${cleanNewEmail}. Open the link in your inbox to finish changing your sign-in email.`,
      });
      restoreScrollPosition(savedScrollTop);
    } catch (err: any) {
      setEmailChangeFeedback({
        type: "error",
        text: mapFirebaseAccountError(err, "Could not send confirmation link for your new email."),
      });
      if (hasPasswordProvider) {
        focusFieldWithoutScroll(changeEmailPasswordRef, savedScrollTop);
      } else {
        focusFieldWithoutScroll(newEmailInputRef, savedScrollTop);
      }
    } finally {
      setChangeEmailBusy(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const user = auth.currentUser;
    if (!user || isUpdatingPassword) return;
    const savedScrollTop = scrollContainerRef.current?.scrollTop ?? 0;

    setPasswordSuccessMsg(null);
    setPasswordFieldErrors({});

    if (!currentPassword) {
      setPasswordFieldErrors({ current: "Please enter your current password." });
      focusFieldWithoutScroll(currentPasswordRef, savedScrollTop);
      return;
    }
    if (newPassword.length < 6) {
      setPasswordFieldErrors({ next: "New password must be at least 6 characters." });
      focusFieldWithoutScroll(newPasswordRef, savedScrollTop);
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordFieldErrors({
        next: "Please choose a new password different from your current one.",
      });
      focusFieldWithoutScroll(newPasswordRef, savedScrollTop);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordFieldErrors({ confirm: "New passwords do not match." });
      focusFieldWithoutScroll(confirmPasswordRef, savedScrollTop);
      return;
    }

    setIsUpdatingPassword(true);
    try {
      const loginEmail = user.email || accountOverview.email;
      if (!loginEmail) {
        throw new Error("Account email not found.");
      }
      const credential = EmailAuthProvider.credential(loginEmail, currentPassword);
      await reauthenticateWithCredential(user, credential);
      await updatePassword(user, newPassword);

      // Keep form expanded and preserve exact scroll position on confirmed update
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordFieldErrors({});
      setPasswordSuccessMsg("Your password has been updated.");
      restoreScrollPosition(savedScrollTop);
    } catch (err: any) {
      const code = String(err?.code || "").toLowerCase();
      const friendlyText = mapFirebaseAccountError(err, "Could not update password. Please try again.");
      if (code === "auth/wrong-password" || code === "auth/invalid-credential") {
        setPasswordFieldErrors({ current: friendlyText });
        focusFieldWithoutScroll(currentPasswordRef, savedScrollTop);
      } else if (code === "auth/weak-password") {
        setPasswordFieldErrors({ next: friendlyText });
        focusFieldWithoutScroll(newPasswordRef, savedScrollTop);
      } else {
        setPasswordFieldErrors({ form: friendlyText });
        restoreScrollPosition(savedScrollTop);
      }
    } finally {
      setIsUpdatingPassword(false);
    }
  };

  const handleAddBackupPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const user = auth.currentUser;
    if (!user || isUpdatingPassword) return;
    const savedScrollTop = scrollContainerRef.current?.scrollTop ?? 0;

    setPasswordSuccessMsg(null);
    setPasswordFieldErrors({});

    if (newPassword.length < 6) {
      setPasswordFieldErrors({ next: "Password must be at least 6 characters." });
      focusFieldWithoutScroll(newPasswordRef, savedScrollTop);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordFieldErrors({ confirm: "Passwords do not match." });
      focusFieldWithoutScroll(confirmPasswordRef, savedScrollTop);
      return;
    }

    const emailToLink = (user.email || accountOverview.email || "").trim();
    if (!emailToLink) {
      setPasswordFieldErrors({ form: "No email is linked to this Google account." });
      restoreScrollPosition(savedScrollTop);
      return;
    }

    setIsUpdatingPassword(true);
    try {
      const googleProvider = new GoogleAuthProvider();
      googleProvider.setCustomParameters({ prompt: "select_account" });
      await reauthenticateWithPopup(user, googleProvider);
      const emailCredential = EmailAuthProvider.credential(emailToLink, newPassword);
      await linkWithCredential(user, emailCredential);

      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordFieldErrors({});
      await refreshAccountStatus();
      setPasswordSuccessMsg(
        "Backup password added. You can now sign in with Google or your password."
      );
      restoreScrollPosition(savedScrollTop);
    } catch (err: any) {
      const code = String(err?.code || "").toLowerCase();
      const friendlyText = mapFirebaseAccountError(
        err,
        "Could not link a backup password right now."
      );
      if (code === "auth/weak-password") {
        setPasswordFieldErrors({ next: friendlyText });
        focusFieldWithoutScroll(newPasswordRef, savedScrollTop);
      } else {
        setPasswordFieldErrors({ form: friendlyText });
        restoreScrollPosition(savedScrollTop);
      }
    } finally {
      setIsUpdatingPassword(false);
    }
  };

  const handleSendPasswordReset = async () => {
    if (isSendingPasswordReset) return;
    const savedScrollTop = scrollContainerRef.current?.scrollTop ?? 0;
    const targetEmail = (auth.currentUser?.email || accountOverview.email || "").trim();
    if (!targetEmail) {
      setPasswordResetFeedback({ type: "error", text: "No email address found for this account." });
      restoreScrollPosition(savedScrollTop);
      return;
    }
    setPasswordResetFeedback(null);
    setIsSendingPasswordReset(true);
    try {
      await sendPasswordResetLink(auth, targetEmail);
      setPasswordResetFeedback({
        type: "success",
        text: `Password reset link sent to ${targetEmail}.`,
      });
    } catch (err: any) {
      setPasswordResetFeedback({
        type: "error",
        text: mapFirebaseAccountError(err, "Could not send password reset email."),
      });
    } finally {
      setIsSendingPasswordReset(false);
      restoreScrollPosition(savedScrollTop);
    }
  };

  // Reactive Privacy & Notification settings state
  const [isStealthMode, setIsStealthMode] = useState<boolean>(currentUserProfile?.isStealthMode ?? false);
  const [isOnlineVisible, setIsOnlineVisible] = useState<boolean>(currentUserProfile?.isOnlineVisible ?? true);

  const [notifSettings, setNotifSettings] = useState({
    directMessages: currentUserProfile?.notificationSettings?.directMessages ?? true,
    bookingRequests: currentUserProfile?.notificationSettings?.bookingRequests ?? true,
    newFollowers: currentUserProfile?.notificationSettings?.newFollowers ?? true,
    completedReviews: currentUserProfile?.notificationSettings?.completedReviews ?? true,
  });

  const [androidCallPerms, setAndroidCallPerms] = useState<CallPermissionsStatus | null>(null);
  const [callDiag, setCallDiag] = useState<CallAlertDiagnostics | null>(null);
  const [showDiagEvents, setShowDiagEvents] = useState(false);
  const [testCallCountdown, setTestCallCountdown] = useState<number | null>(null);
  const isAndroidNative = Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";

  const refreshCallAlertDiagnostics = React.useCallback(async () => {
    if (!isAndroidNative) return;
    try {
      const [perms, diag] = await Promise.all([
        mobileForegroundService.checkCallPermissions(),
        mobileForegroundService.getCallAlertDiagnostics(),
      ]);
      if (perms) setAndroidCallPerms(perms);
      if (diag) setCallDiag(diag);
    } catch (err) {
      logWarn("permissions.diagnostics.read", err);
    }
  }, [isAndroidNative]);

  useEffect(() => {
    if (!isAndroidNative || activeSection !== "notifications") return;
    void refreshCallAlertDiagnostics();
    const unsubApp = mobileLifecycleService.addAppStateListener((isActive) => {
      if (isActive) {
        void refreshCallAlertDiagnostics();
      }
    });
    const onFocus = () => {
      void refreshCallAlertDiagnostics();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      unsubApp();
      window.removeEventListener("focus", onFocus);
    };
  }, [activeSection, isAndroidNative, refreshCallAlertDiagnostics]);

  useEffect(() => {
    if (testCallCountdown === null) return;
    if (testCallCountdown <= 0) {
      setTestCallCountdown(null);
      setTimeout(() => {
        void refreshCallAlertDiagnostics();
      }, 1500);
      return;
    }
    const timer = setTimeout(() => {
      setTestCallCountdown((prev) => (prev !== null ? prev - 1 : null));
    }, 1000);
    return () => clearTimeout(timer);
  }, [testCallCountdown, refreshCallAlertDiagnostics]);

  const [savingPrivacyMsg, setSavingPrivacyMsg] = useState<string | null>(null);

  // Sync states if currentUserProfile updates from Firestore
  useEffect(() => {
    if (currentUserProfile) {
      if (currentUserProfile.isStealthMode !== undefined) setIsStealthMode(currentUserProfile.isStealthMode);
      if (currentUserProfile.isOnlineVisible !== undefined) setIsOnlineVisible(currentUserProfile.isOnlineVisible);
      if (currentUserProfile.notificationSettings) {
        setNotifSettings({
          directMessages: currentUserProfile.notificationSettings.directMessages ?? true,
          bookingRequests: currentUserProfile.notificationSettings.bookingRequests ?? true,
          newFollowers: currentUserProfile.notificationSettings.newFollowers ?? true,
          completedReviews: currentUserProfile.notificationSettings.completedReviews ?? true,
        });
      }
    }
  }, [currentUserProfile]);

  const handleToggleStealth = async () => {
    const nextVal = !isStealthMode;
    setIsStealthMode(nextVal);
    try {
      await updateProfile({ isStealthMode: nextVal });
      setSavingPrivacyMsg("Updated");
      setTimeout(() => setSavingPrivacyMsg(null), 2000);
    } catch (err) {
      console.error("Failed to update stealth mode:", err);
      setIsStealthMode(!nextVal);
    }
  };

  const handleToggleOnlineVisible = async () => {
    const nextVal = !isOnlineVisible;
    setIsOnlineVisible(nextVal);
    try {
      await updateProfile({ isOnlineVisible: nextVal });
      setSavingPrivacyMsg("Updated");
      setTimeout(() => setSavingPrivacyMsg(null), 2000);
    } catch (err) {
      console.error("Failed to update online state:", err);
      setIsOnlineVisible(!nextVal);
    }
  };

  const handleToggleNotif = async (key: keyof typeof notifSettings) => {
    const updated = { ...notifSettings, [key]: !notifSettings[key] };
    setNotifSettings(updated);
    try {
      await updateProfile({ notificationSettings: updated });
    } catch (err) {
      console.error("Failed to update notification settings:", err);
      setNotifSettings(notifSettings);
    }
  };

  // Listen to blocked users subcollection
  useEffect(() => {
    if (activeSection !== "blocked") return;

    setLoadingBlocked(true);
    const blockedRef = collection(db, "users", currentUserId, "blockedUsers");
    const unsub = onSnapshot(blockedRef, async (snapshot) => {
      const ids: string[] = [];
      snapshot.forEach((doc) => {
        ids.push(doc.id);
      });
      setBlockedIds(ids);
      setLoadingBlocked(false);
    }, (err) => {
      console.error("Error loading blocked users:", err);
      setLoadingBlocked(false);
    });

    return () => unsub();
  }, [activeSection, currentUserId]);

  // Fetch blocked user details
  useEffect(() => {
    if (blockedIds.length === 0) return;

    let cancelled = false;
    blockedIds.forEach(async (id) => {
      if (blockedProfiles[id]) return;
      try {
        const resolved = await getUserDocWithLegacyFallback(id);
        if (!cancelled && resolved?.data) {
          setBlockedProfiles((prev) => ({ ...prev, [id]: resolved.data }));
        }
      } catch (err) {
        console.error("Error fetching blocked profile:", id, err);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [blockedIds]);

  const handleOpenUnblock = (blockedId: string, profile?: UserProfile) => {
    setSelectedUserToUnblock(profile || { uid: blockedId, fullName: "Member", username: "user" } as UserProfile);
    setShowUnblockModal(true);
  };

  const handleConfirmUnblock = async () => {
    if (!selectedUserToUnblock) return;
    const blockedId = selectedUserToUnblock.uid;
    setUnblockingId(blockedId);
    try {
      const blockDocRef = doc(db, "users", currentUserId, "blockedUsers", blockedId);
      await deleteDoc(blockDocRef);
      setBlockedIds((prev) => prev.filter((id) => id !== blockedId));
      setShowUnblockModal(false);
      setSelectedUserToUnblock(null);
      setToast({ message: "User unblocked", type: "success" });
    } catch (err) {
      console.error("Unblock failed:", err);
      setToast({ message: "Failed to unblock user. Please try again.", type: "error" });
    } finally {
      setUnblockingId(null);
    }
  };

  // Subpage Header
  const renderHeader = (title: string, onBack: () => void) => (
    <div 
      className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F7F9FC]/95 dark:bg-[#000000]/95 backdrop-blur-md flex items-center justify-between shrink-0 sticky top-0 z-30"
      style={{
        paddingTop: "max(env(safe-area-inset-top, 0px), 14px)",
      }}
    >
      <button
        type="button"
        onClick={onBack}
        className="min-h-[36px] -ml-1.5 px-2 rounded-xl flex items-center gap-1 text-[#15202E] hover:bg-[#EBF1F8] active:opacity-75 transition cursor-pointer text-[14.5px] font-medium shrink-0"
      >
        <ChevronLeft className="w-5 h-5 -ml-1 stroke-[2.2]" />
        <span>Settings</span>
      </button>
      <h3 className="type-card-title text-[16px] text-[#15202E] dark:text-[#FFFFFF] text-center truncate max-w-[200px] sm:max-w-md">
        {title}
      </h3>
      <div className="w-16" /> {/* Symmetrical spacer for centering */}
    </div>
  );

  return (
    <div 
      ref={scrollContainerRef}
      className="fixed inset-0 z-50 flex flex-col bg-[#F7F9FC] dark:bg-[#000000] text-theme-text-primary font-sans select-none overflow-y-auto mobile-scroll [overflow-anchor:none]"
      style={{
        paddingBottom: "max(env(safe-area-inset-bottom, 0px), 24px)",
      }}
    >
      <AnimatePresence mode="wait">
        
        {/* ========================================== */}
        {/* MAIN SETTINGS MENU                         */}
        {/* ========================================== */}
        {activeSection === "menu" && (
          <motion.div
            key="menu"
            initial={{ opacity: 0, x: -10 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -10 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0 }}
            className="flex-1 flex flex-col"
          >
            {/* Top Navigation Bar with Done Button */}
            <div 
              className="px-4 py-3 bg-[#F7F9FC]/95 dark:bg-[#000000]/95 backdrop-blur-md shrink-0 sticky top-0 z-30 flex items-center justify-between border-b border-[#E2E8F0] dark:border-white/[0.08]"
              style={{
                paddingTop: "max(env(safe-area-inset-top, 0px), 14px)",
              }}
            >
              <span className="w-12" />
              <h2 className="type-section text-[18px] font-bold text-[#15202E] dark:text-[#FFFFFF] text-center">
                Settings
              </h2>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[36px] px-2.5 -mr-1 rounded-xl text-[14.5px] font-semibold text-[#15202E] hover:bg-[#EBF1F8] active:opacity-75 transition cursor-pointer"
              >
                Done
              </button>
            </div>

            <div className="flex flex-col gap-5 px-4 pt-4 pb-36 max-w-xl mx-auto w-full">
              
              {/* Profile Summary Card */}
              {currentUserProfile && (
                <div className="rounded-2xl bg-[#FFFFFF] dark:bg-[#1C1C1E] border border-[#E2E8F0] dark:border-white/10 overflow-hidden shadow-[0_2px_10px_rgba(27,67,112,0.04)]">
                  <button
                    onClick={() => changeSection("account")}
                    className="w-full p-4 flex items-center gap-4 text-left hover:bg-[#EBF1F8] active:bg-[#EBF1F8]/70 dark:hover:bg-white/[0.02] transition cursor-pointer"
                  >
                    <UserAvatar
                      user={currentUserProfile}
                      userId={currentUserProfile.uid}
                      name={currentUserProfile.fullName}
                      className="w-[56px] h-[56px] border-2 border-[#CBD5E1] dark:border-white/[0.1] shrink-0"
                    />
                    <div className="flex-1 min-w-0 pr-1">
                      <h4 className="type-card-title text-[16px] text-[#15202E] dark:text-[#FFFFFF] truncate leading-tight flex items-center gap-1.5">
                        {currentUserProfile.fullName}
                        {currentUserProfile.verified && (
                          <span className="text-[#15202E] text-[11px] uppercase font-semibold tracking-wider px-1.5 py-0.5 rounded-md bg-[#EBF1F8] border border-[#E2E8F0]">
                            Verified
                          </span>
                        )}
                      </h4>
                      <p className="text-[13px] text-[#526275] dark:text-neutral-400 truncate mt-1">
                        @{currentUserProfile.username} · Account & Privacy
                      </p>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#7B8A9C] dark:text-neutral-600 shrink-0 stroke-[2]" />
                  </button>
                </div>
              )}

              {/* Group 1: Preferences */}
              <IOSGroup title="Preferences">
                <IOSRow
                  icon={BadgeCheck}
                  iconBg="bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0]"
                  title="Get Verified"
                  subtitle={
                    currentUserProfile?.verified
                      ? "Official verification mark active"
                      : "Verified badge & identity"
                  }
                  rightContent={
                    currentUserProfile?.verified ? (
                      <span className="text-[12px] font-semibold text-[#15202E] dark:text-emerald-400">
                        Verified
                      </span>
                    ) : localVerifyPending || currentUserProfile?.verificationStatus === "pending" ? (
                      <span className="text-[12px] font-semibold text-[#8C6D3A] dark:text-[#D4D4D4]">
                        Pending
                      </span>
                    ) : (
                      <span className="text-[12px] font-semibold text-[#15202E]">
                        Apply
                      </span>
                    )
                  }
                  onClick={() => setShowGetVerifiedModal(true)}
                />
                {isVerificationAdmin && (
                  <IOSRow
                    icon={ShieldCheck}
                    iconBg="bg-[#1B4370] text-white"
                    title="Verification Requests"
                    subtitle="Review pending badge applications"
                    onClick={() => changeSection("verificationAdmin")}
                  />
                )}
                <IOSRow
                  icon={User}
                  iconBg="bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0]"
                  title="Account & Privacy"
                  subtitle="Credentials, stealth mode & security"
                  onClick={() => changeSection("account")}
                />
                <IOSRow
                  icon={Volume2}
                  iconBg="bg-[#F7F9FC] text-[#8C6D3A] border border-[#E2E8F0]"
                  title="Sounds & Notifications"
                  subtitle="Ringtones, chat tones, session alerts"
                  onClick={() => changeSection("notifications")}
                />
                <IOSRow
                  icon={Slash}
                  iconBg="bg-[#FBF3F2] text-[#B43C3A] border border-[#EED6D5]"
                  title="Blocked Users"
                  subtitle="Manage restricted connections"
                  onClick={() => changeSection("blocked")}
                />
                <IOSRow
                  icon={ShieldCheck}
                  iconBg="bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0]"
                  title="Security & Devices"
                  subtitle="Active session integrity & trusted hardware"
                  onClick={() => changeSection("security")}
                />
              </IOSGroup>

              {/* Group 2: Trash / Retention */}
              <IOSGroup title="Data & Storage">
                <IOSRow
                  icon={RotateCcw}
                  iconBg="bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0]"
                  title="Recently Deleted"
                  subtitle="30-day retention for deleted swap sessions"
                  rightContent={
                    deletedSessions.length > 0 ? (
                      <span className="px-2 py-0.5 rounded-full text-[11.5px] font-semibold tabular-nums bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0]">
                        {deletedSessions.length}
                      </span>
                    ) : undefined
                  }
                  onClick={() => changeSection("recentlyDeleted")}
                />
              </IOSGroup>

              {/* Group 3: Support & About */}
              <IOSGroup title="Support & System">
                <IOSRow
                  icon={HelpCircle}
                  iconBg="bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0]"
                  title="Help & FAQ"
                  subtitle="Knowledge base & support inquiry"
                  onClick={() => changeSection("help")}
                />
                <IOSRow
                  icon={Info}
                  iconBg="bg-[#EBF1F8] text-[#526275] border border-[#E2E8F0]"
                  title="About SwapSkill"
                  rightContent={
                    <span className="text-[12.5px] text-[#526275] font-normal tabular-nums">
                      1.0.4
                    </span>
                  }
                  onClick={() => changeSection("about")}
                />
              </IOSGroup>

              {/* Group 4: Sign Out */}
              <div className="pt-1">
                <div className="rounded-2xl bg-[#FFFFFF] dark:bg-[#1C1C1E] border border-[#EED6D5] dark:border-white/10 overflow-hidden shadow-[0_1px_2px_rgba(27,67,112,0.03)]">
                  <button
                    type="button"
                    onClick={() => setShowLogoutConfirm(true)}
                    className="w-full py-3.5 px-4 flex items-center justify-center gap-2 text-[#B43C3A] hover:bg-[#FBF3F2] active:opacity-70 transition cursor-pointer text-[14.5px] font-semibold"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>

            </div>
          </motion.div>
        )}

        {/* ========================================== */}
        {/* 2. SOUNDS & NOTIFICATIONS (IPHONE LEVEL)   */}
        {/* ========================================== */}
        {activeSection === "notifications" && (
          <motion.div
            key="notifications"
            initial={{ opacity: 0, x: 15 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 15 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0 }}
            className="flex-1 flex flex-col"
          >
            {renderHeader("Sounds & Haptics", () => { 
              stopIncomingCallRingtone();
              setIsPlayingRingtonePreview(false);
              setActiveSection("menu"); 
            })}

            <div className="flex flex-col gap-5 px-4 pt-4 pb-36 max-w-xl mx-auto w-full">
              
              {/* Group 1: Device Push & Incoming Alert Toggle */}
              <IOSGroup 
                title="Device Push Alerts"
                footer="Native push notifications deliver incoming video calls and messages even if your screen is locked or the app is closed."
              >
                <div className="flex items-center justify-between px-4 py-3 min-h-[52px]">
                  <div className="flex items-center gap-3.5 pr-2">
                    <div className="w-[32px] h-[32px] rounded-xl bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0] flex items-center justify-center shrink-0">
                      <Bell className="w-4 h-4 stroke-[2]" />
                    </div>
                    <div>
                      <div className="text-[14.5px] text-theme-text-primary font-medium">Push Notification Alerts</div>
                      <div className="text-[11.5px] text-[#526275]">
                        {isPushAlertsEnabled
                          ? "Enabled · High-priority background delivery"
                          : pushPermStatus === "denied"
                          ? "Blocked in browser settings · Enable notifications for this site"
                          : "Disabled · Turn on to receive alerts"}
                      </div>
                    </div>
                  </div>
                  <div className="shrink-0">
                    <IOSToggle
                      checked={isPushAlertsEnabled}
                      onChange={handleTogglePushAlerts}
                      disabled={isEnablingPush}
                      ariaLabel="Toggle Push Notification Alerts"
                    />
                  </div>
                </div>
                {isAndroidNative && androidCallPerms && !androidCallPerms.fullScreenIntentGranted && (
                  <button
                    type="button"
                    onClick={async () => {
                      await mobileForegroundService.openFullScreenIntentSettings();
                      setTimeout(() => {
                        mobileForegroundService
                          .checkCallPermissions()
                          .then((s) => s && setAndroidCallPerms(s))
                          .catch((err) => {
                            logWarn("permissions.fullScreenRefresh", err);
                          });
                      }, 1000);
                    }}
                    className="w-full flex items-center justify-between px-4 py-3 min-h-[52px] text-left hover:bg-[#EBF1F8] transition cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 pr-2">
                      <div className="w-[32px] h-[32px] rounded-xl bg-[#FBF3F2] text-[#B43C3A] border border-[#EED6D5] flex items-center justify-center shrink-0">
                        <PhoneCall className="w-4 h-4 stroke-[2]" />
                      </div>
                      <div>
                        <div className="text-[14.5px] text-theme-text-primary font-medium">Enable Full-Screen Call Alerts</div>
                        <div className="text-[11.5px] text-[#526275]">
                          Required on Android 14+ so incoming calls ring over your lock screen
                        </div>
                      </div>
                    </div>
                    <span className="text-[12px] font-semibold text-[#15202E] shrink-0">Allow</span>
                  </button>
                )}
                {isAndroidNative && androidCallPerms && !androidCallPerms.ignoringBatteryOptimizations && (
                  <button
                    type="button"
                    onClick={async () => {
                      await mobileForegroundService.requestIgnoreBatteryOptimizations();
                      setTimeout(() => {
                        mobileForegroundService
                          .checkCallPermissions()
                          .then((s) => s && setAndroidCallPerms(s))
                          .catch((err) => {
                            logWarn("permissions.batteryRefresh", err);
                          });
                      }, 1000);
                    }}
                    className="w-full flex items-center justify-between px-4 py-3 min-h-[52px] text-left hover:bg-[#EBF1F8] transition cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 pr-2">
                      <div className="w-[32px] h-[32px] rounded-xl bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0] flex items-center justify-center shrink-0">
                        <Smartphone className="w-4 h-4 stroke-[2]" />
                      </div>
                      <div>
                        <div className="text-[14.5px] text-theme-text-primary font-medium">Unrestricted Background Calls</div>
                        <div className="text-[11.5px] text-[#526275]">
                          Prevent battery saver from delaying call pushes when closed
                        </div>
                      </div>
                    </div>
                    <span className="text-[12px] font-semibold text-[#15202E] shrink-0">Enable</span>
                  </button>
                )}
              </IOSGroup>

              {/* Group 1B: Android Call Alerts Check & Self-Test */}
              {isAndroidNative && (
                <IOSGroup
                  title="Call alerts check"
                  footer={
                    callDiag?.manufacturer &&
                    /xiaomi|oppo|vivo|realme|samsung/i.test(callDiag.manufacturer)
                      ? `${callDiag.manufacturer} devices may also require enabling "Show on Lock Screen" and "Autostart" in system app permissions so incoming calls wake the screen reliably.`
                      : "Verify these permissions so incoming calls wake your lock screen and ring reliably."
                  }
                >
                  {(() => {
                    const notifOk = callDiag
                      ? callDiag.notificationsEnabled
                      : Boolean(androidCallPerms?.notificationsEnabled ?? true);
                    const channelOk = callDiag
                      ? callDiag.incomingChannelImportance >= 4 || callDiag.incomingChannelImportance === -1
                      : true;
                    const fsiOk = callDiag
                      ? callDiag.fullScreenIntentGranted
                      : Boolean(androidCallPerms?.fullScreenIntentGranted ?? true);
                    const batteryOk = callDiag
                      ? callDiag.batteryOptimizationIgnored
                      : Boolean(androidCallPerms?.ignoringBatteryOptimizations ?? true);
                    const dndOk = callDiag ? !callDiag.doNotDisturbBlocksCalls : true;

                    const rows = [
                      {
                        key: "notifications",
                        label: "Notifications",
                        ok: notifOk,
                        okDetail: "Enabled",
                        badDetail: "Blocked · Turn on app notifications",
                        onFix: async () => {
                          await mobileForegroundService.openNotificationSettings();
                        },
                      },
                      {
                        key: "channel",
                        label: "Call channel",
                        ok: channelOk,
                        okDetail: "High priority",
                        badDetail: "Low or silenced · Set Incoming Call Alerts to High",
                        onFix: async () => {
                          await mobileForegroundService.openChannelSettings();
                        },
                      },
                      {
                        key: "fsi",
                        label: "Full-screen alerts",
                        ok: fsiOk,
                        okDetail: "Allowed over lock screen",
                        badDetail: "Restricted · Enable full-screen call alerts",
                        onFix: async () => {
                          await mobileForegroundService.openFullScreenIntentSettings();
                        },
                      },
                      {
                        key: "battery",
                        label: "Battery optimization",
                        ok: batteryOk,
                        okDetail: "Unrestricted",
                        badDetail: "Optimized · Allow unrestricted background use",
                        onFix: async () => {
                          await mobileForegroundService.requestIgnoreBatteryOptimizations();
                        },
                      },
                      {
                        key: "dnd",
                        label: "Do Not Disturb",
                        ok: dndOk,
                        okDetail: "Calls allowed",
                        badDetail: "Blocking calls · Allow calls in DND settings",
                        onFix: async () => {
                          await mobileForegroundService.openNotificationSettings();
                        },
                      },
                    ];

                    return (
                      <>
                        {rows.map((row) => (
                          <div
                            key={row.key}
                            className="flex items-center justify-between gap-3 px-4 py-3 min-h-[52px]"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <span
                                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                                  row.ok ? "bg-emerald-500" : "bg-rose-500"
                                }`}
                              />
                              <div className="min-w-0">
                                <div className="text-[14px] font-medium text-theme-text-primary truncate">
                                  {row.label}
                                </div>
                                <div
                                  className={`text-[11.5px] truncate ${
                                    row.ok ? "text-emerald-700 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                                  }`}
                                >
                                  {row.ok ? row.okDetail : row.badDetail}
                                </div>
                              </div>
                            </div>
                            <div className="shrink-0 flex items-center gap-2">
                              {row.ok ? (
                                <span className="text-[11.5px] font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                                  <Check className="w-3.5 h-3.5" />
                                  OK
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={row.onFix}
                                  className="ss-btn ss-btn-primary ss-btn-sm"
                                >
                                  Fix
                                </button>
                              )}
                            </div>
                          </div>
                        ))}

                        {callDiag?.manufacturer &&
                          /xiaomi|oppo|vivo|realme|samsung/i.test(callDiag.manufacturer) && (
                            <div className="flex items-center justify-between gap-3 px-4 py-3 bg-[#EBF1F8] dark:bg-white/[0.03]">
                              <div className="min-w-0">
                                <div className="text-[12.5px] font-medium text-[#15202E] dark:text-[#FFFFFF]">
                                  {callDiag.manufacturer} Lock-Screen Permission
                                </div>
                                <div className="text-[11px] text-[#526275] dark:text-neutral-400">
                                  Check App Info → Other permissions → Show on Lock Screen
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => mobileForegroundService.openAppSettings()}
                                className="ss-btn ss-btn-secondary ss-btn-sm shrink-0"
                              >
                                App Info
                              </button>
                            </div>
                          )}

                        {/* Self-test button */}
                        <div className="px-4 py-3.5 flex flex-col gap-2">
                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-[14px] font-medium text-theme-text-primary">
                                Lock-screen self-test
                              </div>
                              <div className="text-[11.5px] text-[#526275]">
                                {testCallCountdown !== null
                                  ? `Now lock your phone and wait (${testCallCountdown}s)`
                                  : "Now lock your phone and wait"}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={testCallCountdown !== null}
                              onClick={async () => {
                                const res = await mobileForegroundService.triggerTestIncomingCall(10000);
                                if (res.scheduled) {
                                  setTestCallCountdown(10);
                                  setToast({
                                    message: "Test call in 10s — lock your phone and wait",
                                    type: "success",
                                  });
                                } else {
                                  setToast({
                                    message: "Could not schedule test call",
                                    type: "error",
                                  });
                                }
                              }}
                              className="ss-btn ss-btn-primary ss-btn-sm shrink-0"
                            >
                              {testCallCountdown !== null
                                ? `Sending in ${testCallCountdown}s`
                                : "Send test call in 10 seconds"}
                            </button>
                          </div>
                        </div>

                        {/* Collapsible diagnostic events */}
                        <div className="flex flex-col">
                          <div className="flex items-center justify-between px-4 py-2.5">
                            <button
                              type="button"
                              onClick={() => {
                                const next = !showDiagEvents;
                                setShowDiagEvents(next);
                                if (next) void refreshCallAlertDiagnostics();
                              }}
                              className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[#15202E] dark:text-[#E2E8F0] cursor-pointer"
                            >
                              <span>Show last events</span>
                              {showDiagEvents ? (
                                <ChevronUp className="w-4 h-4" />
                              ) : (
                                <ChevronDown className="w-4 h-4" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => void refreshCallAlertDiagnostics()}
                              className="text-[11.5px] text-[#526275] hover:text-[#15202E] flex items-center gap-1 cursor-pointer"
                              aria-label="Refresh call alert diagnostics"
                            >
                              <RefreshCw className="w-3 h-3" />
                              <span>Refresh</span>
                            </button>
                          </div>
                          {showDiagEvents && (
                            <div className="px-4 pb-3 pt-1">
                              {callDiag?.events && callDiag.events.length > 0 ? (
                                <ul className="space-y-1.5 max-h-48 overflow-y-auto rounded-xl bg-[#EBF1F8] dark:bg-black/30 border border-[#E2E8F0] dark:border-white/10 p-2.5 text-[11px] font-mono text-[#15202E] dark:text-neutral-300">
                                  {callDiag.events.map((ev, idx) => (
                                    <li key={idx} className="leading-snug break-words">
                                      {ev}
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                <div className="rounded-xl bg-[#EBF1F8] dark:bg-black/30 border border-[#E2E8F0] dark:border-white/10 p-2.5 text-[11.5px] text-[#526275]">
                                  No call alert events recorded yet.
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </>
                    );
                  })()}
                </IOSGroup>
              )}

              {/* Group 2: Audio & Alert Sounds (Clean On/Off Toggles) */}
              <IOSGroup 
                title="Alert Sounds"
                footer="Individual sound toggles for incoming calls, chat messages, and scheduled session reminders."
              >
                {/* 1. Call Notification Sound */}
                <div className="flex items-center justify-between px-4 py-3 min-h-[52px]">
                  <div className="flex items-center gap-3.5 pr-2">
                    <div className="w-[32px] h-[32px] rounded-xl bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0] flex items-center justify-center shrink-0">
                      <PhoneCall className="w-4 h-4 stroke-[2]" />
                    </div>
                    <div>
                      <div className="text-[14.5px] text-theme-text-primary font-medium">Call Notification Sound</div>
                      <div className="text-[11.5px] text-[#526275]">Incoming call ringtone chime</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={handleToggleRingtonePreview}
                      className={`ss-btn ss-btn-sm ${
                        isPlayingRingtonePreview 
                          ? "ss-btn-destructive" 
                          : "ss-btn-secondary"
                      }`}
                    >
                      {isPlayingRingtonePreview ? (
                        <>
                          <Square className="w-2.5 h-2.5 fill-current" />
                          Stop
                        </>
                      ) : (
                        <>
                          <Play className="w-2.5 h-2.5 fill-current" />
                          Test
                        </>
                      )}
                    </button>
                    <IOSToggle
                      checked={soundPreferences.callRingtone}
                      onChange={() => updateSoundPreferences({ callRingtone: !soundPreferences.callRingtone })}
                      ariaLabel="Toggle Call Notification Sound"
                    />
                  </div>
                </div>

                {/* 2. Session Notification Sound */}
                <div className="flex items-center justify-between px-4 py-3 min-h-[52px]">
                  <div className="flex items-center gap-3.5 pr-2">
                    <div className="w-[32px] h-[32px] rounded-xl bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0] flex items-center justify-center shrink-0">
                      <Play className="w-3.5 h-3.5 fill-current" />
                    </div>
                    <div>
                      <div className="text-[14.5px] text-theme-text-primary font-medium">Session Notification Sound</div>
                      <div className="text-[11.5px] text-[#526275]">Alert when scheduled session begins</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => playToneAudition("session_start", () => playSessionStarting("settings_start"))}
                      className="ss-btn ss-btn-secondary ss-btn-sm"
                    >
                      <Play className="w-2.5 h-2.5 fill-current" />
                      Test
                    </button>
                    <IOSToggle
                      checked={soundPreferences.sessionStartSounds ?? true}
                      onChange={() => updateSoundPreferences({ sessionStartSounds: !(soundPreferences.sessionStartSounds ?? true) })}
                      ariaLabel="Toggle Session Notification Sound"
                    />
                  </div>
                </div>

                {/* 4. 10 Mins Reminder Sound */}
                <div className="flex items-center justify-between px-4 py-3 min-h-[52px]">
                  <div className="flex items-center gap-3.5 pr-2">
                    <div className="w-[32px] h-[32px] rounded-xl bg-[#F7F9FC] text-[#8C6D3A] border border-[#E2E8F0] flex items-center justify-center shrink-0">
                      <Clock className="w-4 h-4 stroke-[2]" />
                    </div>
                    <div>
                      <div className="text-[14.5px] text-theme-text-primary font-medium">10 Mins Reminder Sound</div>
                      <div className="text-[11.5px] text-[#526275]">Advance 10-minute warning chime</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => playToneAudition("reminder", () => playSessionReminder10Min("settings_10m"))}
                      className="ss-btn ss-btn-secondary ss-btn-sm"
                    >
                      <Play className="w-2.5 h-2.5 fill-current" />
                      Test
                    </button>
                    <IOSToggle
                      checked={soundPreferences.sessionReminderSounds}
                      onChange={() => updateSoundPreferences({ sessionReminderSounds: !soundPreferences.sessionReminderSounds })}
                      ariaLabel="Toggle 10 Mins Reminder Sound"
                    />
                  </div>
                </div>

                {/* 5. General Notification Sounds */}
                <div className="flex items-center justify-between px-4 py-3 min-h-[52px]">
                  <div className="flex items-center gap-3.5 pr-2">
                    <div className="w-[32px] h-[32px] rounded-xl bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0] flex items-center justify-center shrink-0">
                      <Bell className="w-4 h-4 stroke-[2]" />
                    </div>
                    <div>
                      <div className="text-[14.5px] text-theme-text-primary font-medium">Notification Sound</div>
                      <div className="text-[11.5px] text-[#526275]">General app and activity chimes</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => playToneAudition("notif", () => playNotificationSound("settings_notif"))}
                      className="ss-btn ss-btn-secondary ss-btn-sm"
                    >
                      <Play className="w-2.5 h-2.5 fill-current" />
                      Test
                    </button>
                    <IOSToggle
                      checked={soundPreferences.notificationSounds}
                      onChange={() => updateSoundPreferences({ notificationSounds: !soundPreferences.notificationSounds })}
                      ariaLabel="Toggle Notification Sound"
                    />
                  </div>
                </div>

                {/* 6. Vibration & Haptic Feedback */}
                <div className="flex items-center justify-between px-4 py-3 min-h-[52px]">
                  <div className="flex items-center gap-3.5 pr-2">
                    <div className="w-[32px] h-[32px] rounded-xl bg-[#EBF1F8] text-[#526275] border border-[#E2E8F0] flex items-center justify-center shrink-0">
                      <Smartphone className="w-4 h-4 stroke-[2]" />
                    </div>
                    <div>
                      <div className="text-[14.5px] text-theme-text-primary font-medium">Vibration & Haptics</div>
                      <div className="text-[11.5px] text-[#526275]">Tactile physical feedback</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => triggerHapticFeedback("medium")}
                      className="ss-btn ss-btn-secondary ss-btn-sm"
                    >
                      <Play className="w-2.5 h-2.5 fill-current" />
                      Pulse
                    </button>
                    <IOSToggle
                      checked={soundPreferences.vibrationFeedback}
                      onChange={() => updateSoundPreferences({ vibrationFeedback: !soundPreferences.vibrationFeedback })}
                      ariaLabel="Toggle Vibration Feedback"
                    />
                  </div>
                </div>
              </IOSGroup>

            </div>
          </motion.div>
        )}

        {/* ========================================== */}
        {/* 3. ACCOUNT & PRIVACY                       */}
        {/* ========================================== */}
        {activeSection === "account" && (
          <motion.div
            key="account"
            initial={{ opacity: 0, x: 15 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 15 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0 }}
            className="flex-1 flex flex-col"
          >
            {renderHeader("Account & Privacy", () => {
              setActiveSection("menu");
              setVerifyEmailFeedback(null);
              setEmailChangeFeedback(null);
              setPasswordFieldErrors({});
              setPasswordSuccessMsg(null);
              setPasswordResetFeedback(null);
              setShowChangeEmailPanel(false);
              setShowPasswordPanel(false);
            })}

            <div className="flex flex-col gap-7 px-4 sm:px-6 pt-6 pb-36 max-w-2xl mx-auto w-full">

              {/* Subtle Account Identity Anchor (Unboxed Typography) */}
              <div className="px-1">
                <h2 className="text-[20px] font-semibold tracking-[-0.02em] text-[#15202E] dark:text-white leading-tight truncate">
                  {currentUserProfile?.fullName || auth.currentUser?.displayName || "SwapSkill Account"}
                </h2>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] text-[#526275] dark:text-neutral-400">
                  <span className="truncate max-w-[260px] sm:max-w-sm">
                    {accountOverview.email || "No email linked"}
                  </span>
                  <span aria-hidden="true" className="text-[#CBD5E1] dark:text-neutral-600">·</span>
                  {accountOverview.loading && !accountOverview.loaded ? (
                    <span>Checking status…</span>
                  ) : accountOverview.emailVerified ? (
                    <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                      {accountOverview.verificationSource === "google"
                        ? "Verified via Google"
                        : "Verified via Firebase"}
                    </span>
                  ) : (
                    <span className="text-amber-700 dark:text-amber-400 font-medium">
                      Verification pending
                    </span>
                  )}
                </div>
              </div>

              {/* 1. Account Identity & Email Verification */}
              <section aria-labelledby="account-identity-heading">
                <h3
                  id="account-identity-heading"
                  className="px-1 pb-2 text-[12px] font-medium tracking-[0.01em] text-[#526275] dark:text-neutral-400"
                >
                  Account Identity
                </h3>

                <div className="rounded-2xl bg-white dark:bg-[#141416] ring-1 ring-black/[0.06] dark:ring-white/[0.08] overflow-hidden divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                  {/* Sign-In Email & Native Firebase Change-Email Flow */}
                  <div>
                    <button
                      type="button"
                      onClick={handleToggleChangeEmailPanel}
                      className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-4 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.03] active:bg-black/[0.04] transition-colors cursor-pointer"
                    >
                      <span className="text-[14.5px] font-medium text-[#15202E] dark:text-white shrink-0">
                        Email Address
                      </span>
                      <span className="flex items-center gap-2 min-w-0">
                        <span className="text-[14px] text-[#526275] dark:text-neutral-400 truncate max-w-[180px] sm:max-w-[260px]">
                          {showChangeEmailPanel ? "Cancel" : accountOverview.email || "Not set"}
                        </span>
                        <ChevronRight
                          className={`w-4 h-4 text-[#94A3B8] dark:text-neutral-500 shrink-0 transition-transform duration-150 ${
                            showChangeEmailPanel ? "rotate-90" : ""
                          }`}
                        />
                      </span>
                    </button>

                    {!showChangeEmailPanel && emailChangeFeedback && (
                      <div
                        role={emailChangeFeedback.type === "error" ? "alert" : "status"}
                        className={`px-4 py-2.5 border-t border-black/[0.05] dark:border-white/[0.07] flex items-start gap-2 text-[12.5px] leading-snug ${
                          emailChangeFeedback.type === "success"
                            ? "bg-[#F4F8FC] dark:bg-emerald-950/30 text-[#15202E] dark:text-emerald-300"
                            : "bg-[#FBF3F2] dark:bg-rose-950/30 text-[#B43C3A] dark:text-rose-300"
                        }`}
                      >
                        {emailChangeFeedback.type === "success" ? (
                          <CheckCircle className="w-3.5 h-3.5 text-[#1B4370] dark:text-emerald-400 shrink-0 mt-0.5" />
                        ) : (
                          <AlertCircle className="w-3.5 h-3.5 text-[#B43C3A] dark:text-rose-400 shrink-0 mt-0.5" />
                        )}
                        <span className="flex-1">{emailChangeFeedback.text}</span>
                      </div>
                    )}

                    {showChangeEmailPanel && (
                      <form
                        noValidate
                        onSubmit={handleSendEmailChangeLink}
                        className="px-4 py-4 bg-[#FAFBFD] dark:bg-white/[0.02] border-t border-black/[0.05] dark:border-white/[0.07] flex flex-col gap-3"
                      >
                        <div className="text-[12px] font-medium text-[#526275] dark:text-neutral-400">
                          We&apos;ll send a Firebase confirmation link to your new email before updating your sign-in address.
                        </div>

                        {emailChangeFeedback && (
                          <div
                            role={emailChangeFeedback.type === "error" ? "alert" : "status"}
                            className={`flex items-start gap-2 px-3 py-2.5 rounded-xl text-[12.5px] leading-snug ${
                              emailChangeFeedback.type === "success"
                                ? "bg-[#EBF1F8] dark:bg-emerald-950/40 text-[#15202E] dark:text-emerald-300"
                                : "bg-[#FBF3F2] dark:bg-rose-950/40 text-[#B43C3A] dark:text-rose-300"
                            }`}
                          >
                            {emailChangeFeedback.type === "success" ? (
                              <CheckCircle className="w-3.5 h-3.5 text-[#1B4370] dark:text-emerald-400 shrink-0 mt-0.5" />
                            ) : (
                              <AlertCircle className="w-3.5 h-3.5 text-[#B43C3A] dark:text-rose-400 shrink-0 mt-0.5" />
                            )}
                            <span className="flex-1">{emailChangeFeedback.text}</span>
                          </div>
                        )}

                        <input
                          ref={newEmailInputRef}
                          type="email"
                          autoComplete="email"
                          value={newEmailInput}
                          onChange={(e) => {
                            setNewEmailInput(e.target.value);
                            if (emailChangeFeedback) setEmailChangeFeedback(null);
                          }}
                          placeholder="New email address (name@example.com)"
                          aria-label="New Email Address"
                          aria-invalid={emailChangeFeedback?.type === "error"}
                          className={`w-full h-11 px-3.5 rounded-xl text-[14.5px] text-[#15202E] dark:text-white placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 ${
                            emailChangeFeedback?.type === "error"
                              ? "bg-[#FEF8F8] dark:bg-rose-950/20 ring-1 ring-[#B43C3A] focus:ring-[#B43C3A]"
                              : "bg-white dark:bg-[#1C1C1F] ring-1 ring-black/[0.1] dark:ring-white/[0.12] focus:ring-[#1B4370]"
                          }`}
                        />

                        {hasPasswordProvider ? (
                          <div className="relative">
                            <input
                              ref={changeEmailPasswordRef}
                              type={showChangeEmailPassword ? "text" : "password"}
                              autoComplete="current-password"
                              value={changeEmailPassword}
                              onChange={(e) => {
                                setChangeEmailPassword(e.target.value);
                                if (emailChangeFeedback?.type === "error") setEmailChangeFeedback(null);
                              }}
                              placeholder="Current password to confirm"
                              aria-label="Current Password"
                              className={`w-full h-11 pl-3.5 pr-12 rounded-xl text-[14.5px] text-[#15202E] dark:text-white placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 ${
                                emailChangeFeedback?.type === "error"
                                  ? "bg-[#FEF8F8] dark:bg-rose-950/20 ring-1 ring-[#B43C3A] focus:ring-[#B43C3A]"
                                  : "bg-white dark:bg-[#1C1C1F] ring-1 ring-black/[0.1] dark:ring-white/[0.12] focus:ring-[#1B4370]"
                              }`}
                            />
                            <button
                              type="button"
                              onClick={() => setShowChangeEmailPassword((s) => !s)}
                              aria-label={showChangeEmailPassword ? "Hide password" : "Show password"}
                              className="absolute right-0.5 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center text-[#526275] hover:text-[#15202E] dark:hover:text-white cursor-pointer"
                            >
                              {showChangeEmailPassword ? (
                                <EyeOff className="w-4 h-4" />
                              ) : (
                                <Eye className="w-4 h-4" />
                              )}
                            </button>
                          </div>
                        ) : (
                          <p className="text-[12.5px] text-[#526275] dark:text-neutral-400 leading-relaxed">
                            You&apos;ll confirm with Google before we send the verification link.
                          </p>
                        )}

                        <div className="flex items-center justify-end gap-2.5 pt-0.5">
                          <button
                            type="button"
                            onClick={handleToggleChangeEmailPanel}
                            className="min-h-[44px] px-4 rounded-xl text-[13.5px] font-medium text-[#526275] dark:text-neutral-400 hover:text-[#15202E] dark:hover:text-white transition cursor-pointer whitespace-nowrap shrink-0"
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            aria-disabled={changeEmailBusy}
                            aria-busy={changeEmailBusy}
                            className={`min-h-[44px] px-5 rounded-xl bg-[#1B4370] hover:bg-[#163A63] text-white text-[13.5px] font-medium transition cursor-pointer inline-flex items-center gap-2 whitespace-nowrap shrink-0 ${
                              changeEmailBusy ? "opacity-60 pointer-events-none" : ""
                            }`}
                          >
                            {changeEmailBusy ? (
                              <>
                                <Loader2 className="w-4 h-4 animate-spin" />
                                <span>Sending link…</span>
                              </>
                            ) : hasPasswordProvider ? (
                              <span>Send Verification Link</span>
                            ) : (
                              <span>Confirm with Google</span>
                            )}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>

                  {/* Email Verification Row */}
                  <div>
                    <div className="min-h-[52px] px-4 py-3 flex items-center justify-between gap-4">
                      <span className="text-[14.5px] font-medium text-[#15202E] dark:text-white">
                        Email Verification
                      </span>

                      <div className="flex items-center gap-2.5 shrink-0">
                        {accountOverview.loading && !accountOverview.loaded ? (
                          <span className="inline-flex items-center gap-1.5 text-[13.5px] text-[#526275] dark:text-neutral-400">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Checking</span>
                          </span>
                        ) : accountOverview.emailVerified ? (
                          <span className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-emerald-700 dark:text-emerald-400">
                            <Check className="w-3.5 h-3.5 stroke-[2.4]" />
                            <span>
                              {accountOverview.verificationSource === "google"
                                ? "Verified · Google"
                                : "Verified · Firebase"}
                            </span>
                          </span>
                        ) : (
                          <>
                            <span className="text-[13.5px] font-medium text-amber-700 dark:text-amber-400">
                              Unverified
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleSendFirebaseVerificationEmail()}
                              aria-disabled={isSendingFirebaseVerifyLink || verifyEmailCooldown > 0}
                              aria-busy={isSendingFirebaseVerifyLink}
                              className={`min-h-[36px] px-3.5 rounded-lg bg-[#1B4370] hover:bg-[#163A63] text-white text-[12.5px] font-medium transition cursor-pointer whitespace-nowrap ${
                                isSendingFirebaseVerifyLink || verifyEmailCooldown > 0
                                  ? "opacity-60 pointer-events-none"
                                  : ""
                              }`}
                            >
                              {isSendingFirebaseVerifyLink
                                ? "Sending…"
                                : verifyEmailCooldown > 0
                                ? `Wait ${verifyEmailCooldown}s`
                                : "Send Link"}
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {verifyEmailFeedback && (
                      <div
                        role={verifyEmailFeedback.type === "error" ? "alert" : "status"}
                        className={`px-4 py-3 border-t border-black/[0.05] dark:border-white/[0.07] text-[12.5px] leading-snug ${
                          verifyEmailFeedback.type === "success"
                            ? "bg-[#F4F8FC] dark:bg-emerald-950/30 text-[#15202E] dark:text-emerald-300"
                            : "bg-[#FBF3F2] dark:bg-rose-950/30 text-[#B43C3A] dark:text-rose-300"
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          {verifyEmailFeedback.type === "success" ? (
                            <CheckCircle className="w-3.5 h-3.5 text-[#1B4370] dark:text-emerald-400 shrink-0 mt-0.5" />
                          ) : (
                            <AlertCircle className="w-3.5 h-3.5 text-[#B43C3A] dark:text-rose-400 shrink-0 mt-0.5" />
                          )}
                          <span className="flex-1">{verifyEmailFeedback.text}</span>
                        </div>

                        {!accountOverview.emailVerified && verifyEmailFeedback.type === "success" && (
                          <div className="mt-2 pl-5.5">
                            <button
                              type="button"
                              onClick={() => void refreshAccountStatus()}
                              className="text-[12px] font-medium text-[#1B4370] dark:text-sky-400 hover:underline cursor-pointer"
                            >
                              I&apos;ve verified — Refresh status
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Authentication Provider Row */}
                  <div className="min-h-[52px] px-4 py-3 flex items-center justify-between gap-4">
                    <span className="text-[14.5px] font-medium text-[#15202E] dark:text-white">
                      Authentication Provider
                    </span>
                    <span className="text-[14px] text-[#526275] dark:text-neutral-400 text-right">
                      {hasGoogleProvider && hasPasswordProvider
                        ? "Google & Password"
                        : hasGoogleProvider
                        ? "Google Sign-In"
                        : "Email & Password"}
                    </span>
                  </div>
                </div>

                {pendingVerificationLinkEmail && (
                  <div className="px-1 pt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[#526275] dark:text-neutral-400 leading-relaxed">
                    <span>
                      Confirmation link sent to {pendingVerificationLinkEmail}. Open it to complete switching your sign-in email.
                    </span>
                    <button
                      type="button"
                      onClick={() => void refreshAccountStatus()}
                      className="font-medium text-[#1B4370] dark:text-sky-400 hover:underline cursor-pointer"
                    >
                      Refresh status
                    </button>
                  </div>
                )}
              </section>

              {/* 2. Password & Security */}
              <section aria-labelledby="password-security-heading">
                <h3
                  id="password-security-heading"
                  className="px-1 pb-2 text-[12px] font-medium tracking-[0.01em] text-[#526275] dark:text-neutral-400"
                >
                  Password & Security
                </h3>

                <div className="rounded-2xl bg-white dark:bg-[#141416] ring-1 ring-black/[0.06] dark:ring-white/[0.08] overflow-hidden divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                  {hasPasswordProvider ? (
                    <>
                      <div>
                        <button
                          type="button"
                          onClick={() => {
                            const savedScrollTop = scrollContainerRef.current?.scrollTop ?? 0;
                            setPasswordFieldErrors({});
                            setPasswordSuccessMsg(null);
                            setShowPasswordPanel((v) => !v);
                            setCurrentPassword("");
                            setNewPassword("");
                            setConfirmPassword("");
                            restoreScrollPosition(savedScrollTop);
                          }}
                          className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-4 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.03] active:bg-black/[0.04] transition-colors cursor-pointer"
                        >
                          <span className="text-[14.5px] font-medium text-[#15202E] dark:text-white">
                            Password
                          </span>
                          <span className="flex items-center gap-2 shrink-0">
                            <span className="text-[14px] text-[#526275] dark:text-neutral-400">
                              {showPasswordPanel ? "Close" : "Update"}
                            </span>
                            <ChevronRight
                              className={`w-4 h-4 text-[#94A3B8] dark:text-neutral-500 transition-transform duration-150 ${
                                showPasswordPanel ? "rotate-90" : ""
                              }`}
                            />
                          </span>
                        </button>

                        {showPasswordPanel && (
                          <form
                            noValidate
                            onSubmit={handleChangePassword}
                            className="px-4 py-4 bg-[#FAFBFD] dark:bg-white/[0.02] border-t border-black/[0.05] dark:border-white/[0.07] flex flex-col gap-3"
                          >
                            {passwordSuccessMsg && (
                              <div
                                role="status"
                                className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-[#EBF1F8] dark:bg-emerald-950/40 text-[#15202E] dark:text-emerald-300 text-[12.5px] leading-snug"
                              >
                                <CheckCircle className="w-3.5 h-3.5 text-[#1B4370] dark:text-emerald-400 shrink-0 mt-0.5" />
                                <span className="flex-1">{passwordSuccessMsg}</span>
                              </div>
                            )}

                            {passwordFieldErrors.form && (
                              <div
                                role="alert"
                                className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-[#FBF3F2] dark:bg-rose-950/40 text-[#B43C3A] dark:text-rose-300 text-[12.5px] leading-snug"
                              >
                                <AlertCircle className="w-3.5 h-3.5 text-[#B43C3A] dark:text-rose-400 shrink-0 mt-0.5" />
                                <span className="flex-1">{passwordFieldErrors.form}</span>
                              </div>
                            )}

                            <div>
                              <div className="relative">
                                <input
                                  ref={currentPasswordRef}
                                  type={showCurrentPassword ? "text" : "password"}
                                  autoComplete="current-password"
                                  value={currentPassword}
                                  onChange={(e) => {
                                    setCurrentPassword(e.target.value);
                                    if (passwordFieldErrors.current || passwordFieldErrors.form) {
                                      setPasswordFieldErrors((prev) => ({ ...prev, current: undefined, form: undefined }));
                                    }
                                    if (passwordSuccessMsg) setPasswordSuccessMsg(null);
                                  }}
                                  placeholder="Current password"
                                  aria-label="Current Password"
                                  aria-invalid={Boolean(passwordFieldErrors.current)}
                                  className={`w-full h-11 pl-3.5 pr-12 rounded-xl text-[14.5px] text-[#15202E] dark:text-white placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 ${
                                    passwordFieldErrors.current
                                      ? "bg-[#FEF8F8] dark:bg-rose-950/20 ring-1 ring-[#B43C3A] focus:ring-[#B43C3A]"
                                      : "bg-white dark:bg-[#1C1C1F] ring-1 ring-black/[0.1] dark:ring-white/[0.12] focus:ring-[#1B4370]"
                                  }`}
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowCurrentPassword((s) => !s)}
                                  aria-label={showCurrentPassword ? "Hide current password" : "Show current password"}
                                  className="absolute right-0.5 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center text-[#526275] hover:text-[#15202E] dark:hover:text-white cursor-pointer"
                                >
                                  {showCurrentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                              </div>
                              {passwordFieldErrors.current && (
                                <p
                                  role="alert"
                                  className="mt-1.5 px-1 text-[12px] font-medium text-[#B43C3A] dark:text-rose-400"
                                >
                                  {passwordFieldErrors.current}
                                </p>
                              )}
                            </div>

                            <div>
                              <div className="relative">
                                <input
                                  ref={newPasswordRef}
                                  type={showNewPassword ? "text" : "password"}
                                  autoComplete="new-password"
                                  value={newPassword}
                                  onChange={(e) => {
                                    setNewPassword(e.target.value);
                                    if (passwordFieldErrors.next || passwordFieldErrors.confirm || passwordFieldErrors.form) {
                                      setPasswordFieldErrors((prev) => ({ ...prev, next: undefined, confirm: undefined, form: undefined }));
                                    }
                                    if (passwordSuccessMsg) setPasswordSuccessMsg(null);
                                  }}
                                  placeholder="New password (min 6 characters)"
                                  aria-label="New Password"
                                  aria-invalid={Boolean(passwordFieldErrors.next)}
                                  className={`w-full h-11 pl-3.5 pr-12 rounded-xl text-[14.5px] text-[#15202E] dark:text-white placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 ${
                                    passwordFieldErrors.next
                                      ? "bg-[#FEF8F8] dark:bg-rose-950/20 ring-1 ring-[#B43C3A] focus:ring-[#B43C3A]"
                                      : "bg-white dark:bg-[#1C1C1F] ring-1 ring-black/[0.1] dark:ring-white/[0.12] focus:ring-[#1B4370]"
                                  }`}
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowNewPassword((s) => !s)}
                                  aria-label={showNewPassword ? "Hide new password" : "Show new password"}
                                  className="absolute right-0.5 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center text-[#526275] hover:text-[#15202E] dark:hover:text-white cursor-pointer"
                                >
                                  {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                              </div>
                              {passwordFieldErrors.next && (
                                <p
                                  role="alert"
                                  className="mt-1.5 px-1 text-[12px] font-medium text-[#B43C3A] dark:text-rose-400"
                                >
                                  {passwordFieldErrors.next}
                                </p>
                              )}
                            </div>

                            <div>
                              <div className="relative">
                                <input
                                  ref={confirmPasswordRef}
                                  type={showConfirmPassword ? "text" : "password"}
                                  autoComplete="new-password"
                                  value={confirmPassword}
                                  onChange={(e) => {
                                    setConfirmPassword(e.target.value);
                                    if (passwordFieldErrors.confirm || passwordFieldErrors.form) {
                                      setPasswordFieldErrors((prev) => ({ ...prev, confirm: undefined, form: undefined }));
                                    }
                                    if (passwordSuccessMsg) setPasswordSuccessMsg(null);
                                  }}
                                  placeholder="Confirm new password"
                                  aria-label="Confirm New Password"
                                  aria-invalid={Boolean(passwordFieldErrors.confirm)}
                                  className={`w-full h-11 pl-3.5 pr-12 rounded-xl text-[14.5px] text-[#15202E] dark:text-white placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 ${
                                    passwordFieldErrors.confirm
                                      ? "bg-[#FEF8F8] dark:bg-rose-950/20 ring-1 ring-[#B43C3A] focus:ring-[#B43C3A]"
                                      : "bg-white dark:bg-[#1C1C1F] ring-1 ring-black/[0.1] dark:ring-white/[0.12] focus:ring-[#1B4370]"
                                  }`}
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowConfirmPassword((s) => !s)}
                                  aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                                  className="absolute right-0.5 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center text-[#526275] hover:text-[#15202E] dark:hover:text-white cursor-pointer"
                                >
                                  {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                              </div>
                              {passwordFieldErrors.confirm && (
                                <p
                                  role="alert"
                                  className="mt-1.5 px-1 text-[12px] font-medium text-[#B43C3A] dark:text-rose-400"
                                >
                                  {passwordFieldErrors.confirm}
                                </p>
                              )}
                            </div>

                            <div className="flex items-center justify-end gap-2.5 pt-0.5">
                              <button
                                type="submit"
                                aria-disabled={isUpdatingPassword}
                                aria-busy={isUpdatingPassword}
                                className={`min-h-[44px] px-5 rounded-xl bg-[#1B4370] hover:bg-[#163A63] text-white text-[13.5px] font-medium transition cursor-pointer inline-flex items-center gap-2 whitespace-nowrap shrink-0 ${
                                  isUpdatingPassword ? "opacity-60 pointer-events-none" : ""
                                }`}
                              >
                                {isUpdatingPassword ? (
                                  <>
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                    <span>Updating…</span>
                                  </>
                                ) : (
                                  <span>Save Password</span>
                                )}
                              </button>
                            </div>
                          </form>
                        )}
                      </div>

                      <div>
                        <button
                          type="button"
                          onClick={() => void handleSendPasswordReset()}
                          aria-disabled={isSendingPasswordReset}
                          aria-busy={isSendingPasswordReset}
                          className={`w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-4 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.03] active:bg-black/[0.04] transition-colors cursor-pointer ${
                            isSendingPasswordReset ? "opacity-50 pointer-events-none" : ""
                          }`}
                        >
                          <span className="text-[14.5px] font-medium text-[#15202E] dark:text-white">
                            Send Password Reset Email
                          </span>
                          <span className="text-[13.5px] font-medium text-[#1B4370] dark:text-sky-400 shrink-0 whitespace-nowrap">
                            {isSendingPasswordReset ? "Sending…" : "Send Link"}
                          </span>
                        </button>

                        {passwordResetFeedback && (
                          <div
                            role={passwordResetFeedback.type === "error" ? "alert" : "status"}
                            className={`px-4 py-2.5 border-t border-black/[0.05] dark:border-white/[0.07] flex items-start gap-2 text-[12.5px] leading-snug ${
                              passwordResetFeedback.type === "success"
                                ? "bg-[#F4F8FC] dark:bg-emerald-950/30 text-[#15202E] dark:text-emerald-300"
                                : "bg-[#FBF3F2] dark:bg-rose-950/30 text-[#B43C3A] dark:text-rose-300"
                            }`}
                          >
                            {passwordResetFeedback.type === "success" ? (
                              <CheckCircle className="w-3.5 h-3.5 text-[#1B4370] dark:text-emerald-400 shrink-0 mt-0.5" />
                            ) : (
                              <AlertCircle className="w-3.5 h-3.5 text-[#B43C3A] dark:text-rose-400 shrink-0 mt-0.5" />
                            )}
                            <span className="flex-1">{passwordResetFeedback.text}</span>
                          </div>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="min-h-[52px] px-4 py-3 flex items-center justify-between gap-4">
                        <span className="text-[14.5px] font-medium text-[#15202E] dark:text-white">
                          Password
                        </span>
                        <span className="text-[13.5px] text-[#526275] dark:text-neutral-400 text-right">
                          Managed by Google Sign-In
                        </span>
                      </div>

                      <div>
                        <button
                          type="button"
                          onClick={() => {
                            const savedScrollTop = scrollContainerRef.current?.scrollTop ?? 0;
                            setPasswordFieldErrors({});
                            setPasswordSuccessMsg(null);
                            setShowPasswordPanel((v) => !v);
                            setNewPassword("");
                            setConfirmPassword("");
                            restoreScrollPosition(savedScrollTop);
                          }}
                          className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-4 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.03] active:bg-black/[0.04] transition-colors cursor-pointer"
                        >
                          <span className="text-[14.5px] font-medium text-[#15202E] dark:text-white">
                            Add Backup Password
                          </span>
                          <span className="flex items-center gap-2 shrink-0">
                            <span className="text-[14px] text-[#1B4370] dark:text-sky-400 font-medium">
                              {showPasswordPanel ? "Close" : "Set up"}
                            </span>
                            <ChevronRight
                              className={`w-4 h-4 text-[#94A3B8] dark:text-neutral-500 transition-transform duration-150 ${
                                showPasswordPanel ? "rotate-90" : ""
                              }`}
                            />
                          </span>
                        </button>

                        {showPasswordPanel && (
                          <form
                            noValidate
                            onSubmit={handleAddBackupPassword}
                            className="px-4 py-4 bg-[#FAFBFD] dark:bg-white/[0.02] border-t border-black/[0.05] dark:border-white/[0.07] flex flex-col gap-3"
                          >
                            {passwordSuccessMsg && (
                              <div
                                role="status"
                                className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-[#EBF1F8] dark:bg-emerald-950/40 text-[#15202E] dark:text-emerald-300 text-[12.5px] leading-snug"
                              >
                                <CheckCircle className="w-3.5 h-3.5 text-[#1B4370] dark:text-emerald-400 shrink-0 mt-0.5" />
                                <span className="flex-1">{passwordSuccessMsg}</span>
                              </div>
                            )}

                            {passwordFieldErrors.form && (
                              <div
                                role="alert"
                                className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-[#FBF3F2] dark:bg-rose-950/40 text-[#B43C3A] dark:text-rose-300 text-[12.5px] leading-snug"
                              >
                                <AlertCircle className="w-3.5 h-3.5 text-[#B43C3A] dark:text-rose-400 shrink-0 mt-0.5" />
                                <span className="flex-1">{passwordFieldErrors.form}</span>
                              </div>
                            )}

                            <div>
                              <div className="relative">
                                <input
                                  ref={newPasswordRef}
                                  type={showNewPassword ? "text" : "password"}
                                  autoComplete="new-password"
                                  value={newPassword}
                                  onChange={(e) => {
                                    setNewPassword(e.target.value);
                                    if (passwordFieldErrors.next || passwordFieldErrors.confirm || passwordFieldErrors.form) {
                                      setPasswordFieldErrors((prev) => ({ ...prev, next: undefined, confirm: undefined, form: undefined }));
                                    }
                                    if (passwordSuccessMsg) setPasswordSuccessMsg(null);
                                  }}
                                  placeholder="Backup password (min 6 characters)"
                                  aria-label="Backup Password"
                                  aria-invalid={Boolean(passwordFieldErrors.next)}
                                  className={`w-full h-11 pl-3.5 pr-12 rounded-xl text-[14.5px] text-[#15202E] dark:text-white placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 ${
                                    passwordFieldErrors.next
                                      ? "bg-[#FEF8F8] dark:bg-rose-950/20 ring-1 ring-[#B43C3A] focus:ring-[#B43C3A]"
                                      : "bg-white dark:bg-[#1C1C1F] ring-1 ring-black/[0.1] dark:ring-white/[0.12] focus:ring-[#1B4370]"
                                  }`}
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowNewPassword((s) => !s)}
                                  aria-label={showNewPassword ? "Hide password" : "Show password"}
                                  className="absolute right-0.5 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center text-[#526275] hover:text-[#15202E] dark:hover:text-white cursor-pointer"
                                >
                                  {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                              </div>
                              {passwordFieldErrors.next && (
                                <p
                                  role="alert"
                                  className="mt-1.5 px-1 text-[12px] font-medium text-[#B43C3A] dark:text-rose-400"
                                >
                                  {passwordFieldErrors.next}
                                </p>
                              )}
                            </div>

                            <div>
                              <div className="relative">
                                <input
                                  ref={confirmPasswordRef}
                                  type={showConfirmPassword ? "text" : "password"}
                                  autoComplete="new-password"
                                  value={confirmPassword}
                                  onChange={(e) => {
                                    setConfirmPassword(e.target.value);
                                    if (passwordFieldErrors.confirm || passwordFieldErrors.form) {
                                      setPasswordFieldErrors((prev) => ({ ...prev, confirm: undefined, form: undefined }));
                                    }
                                    if (passwordSuccessMsg) setPasswordSuccessMsg(null);
                                  }}
                                  placeholder="Confirm backup password"
                                  aria-label="Confirm Backup Password"
                                  aria-invalid={Boolean(passwordFieldErrors.confirm)}
                                  className={`w-full h-11 pl-3.5 pr-12 rounded-xl text-[14.5px] text-[#15202E] dark:text-white placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 ${
                                    passwordFieldErrors.confirm
                                      ? "bg-[#FEF8F8] dark:bg-rose-950/20 ring-1 ring-[#B43C3A] focus:ring-[#B43C3A]"
                                      : "bg-white dark:bg-[#1C1C1F] ring-1 ring-black/[0.1] dark:ring-white/[0.12] focus:ring-[#1B4370]"
                                  }`}
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowConfirmPassword((s) => !s)}
                                  aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                                  className="absolute right-0.5 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center text-[#526275] hover:text-[#15202E] dark:hover:text-white cursor-pointer"
                                >
                                  {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                              </div>
                              {passwordFieldErrors.confirm && (
                                <p
                                  role="alert"
                                  className="mt-1.5 px-1 text-[12px] font-medium text-[#B43C3A] dark:text-rose-400"
                                >
                                  {passwordFieldErrors.confirm}
                                </p>
                              )}
                            </div>

                            <div className="flex items-center justify-end gap-2.5 pt-0.5">
                              <button
                                type="submit"
                                aria-disabled={isUpdatingPassword}
                                aria-busy={isUpdatingPassword}
                                className={`min-h-[44px] px-5 rounded-xl bg-[#1B4370] hover:bg-[#163A63] text-white text-[13.5px] font-medium transition cursor-pointer inline-flex items-center gap-2 whitespace-nowrap shrink-0 ${
                                  isUpdatingPassword ? "opacity-60 pointer-events-none" : ""
                                }`}
                              >
                                {isUpdatingPassword ? (
                                  <>
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                    <span>Saving…</span>
                                  </>
                                ) : (
                                  <span>Verify with Google & Save</span>
                                )}
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </section>

              {/* 3. Privacy & Visibility */}
              <section aria-labelledby="privacy-visibility-heading">
                <div className="px-1 pb-2 flex items-center justify-between">
                  <h3
                    id="privacy-visibility-heading"
                    className="text-[12px] font-medium tracking-[0.01em] text-[#526275] dark:text-neutral-400"
                  >
                    Privacy & Visibility
                  </h3>
                  {savingPrivacyMsg && (
                    <span className="text-[12px] font-medium text-[#1B4370] dark:text-sky-400">
                      Saved
                    </span>
                  )}
                </div>

                <div className="rounded-2xl bg-white dark:bg-[#141416] ring-1 ring-black/[0.06] dark:ring-white/[0.08] overflow-hidden divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                  <div className="min-h-[56px] px-4 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-[14.5px] font-medium text-[#15202E] dark:text-white leading-snug">
                        Stealth Profile Mode
                      </div>
                      <div className="text-[12px] text-[#526275] dark:text-neutral-400 mt-0.5">
                        Only followers can view your bio and skills
                      </div>
                    </div>
                    <IOSToggle
                      checked={isStealthMode}
                      onChange={handleToggleStealth}
                      ariaLabel="Toggle Stealth Mode"
                    />
                  </div>

                  <div className="min-h-[56px] px-4 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-[14.5px] font-medium text-[#15202E] dark:text-white leading-snug">
                        Online Status Indicator
                      </div>
                      <div className="text-[12px] text-[#526275] dark:text-neutral-400 mt-0.5">
                        Show active presence in chats
                      </div>
                    </div>
                    <IOSToggle
                      checked={isOnlineVisible}
                      onChange={handleToggleOnlineVisible}
                      ariaLabel="Toggle Online Status"
                    />
                  </div>
                </div>
              </section>

              {/* 4. Danger Zone */}
              <section aria-labelledby="danger-zone-heading">
                <h3
                  id="danger-zone-heading"
                  className="px-1 pb-2 text-[12px] font-medium tracking-[0.01em] text-[#526275] dark:text-neutral-400"
                >
                  Account Ownership &amp; Danger Zone
                </h3>

                <div className="rounded-2xl bg-white dark:bg-[#141416] ring-1 ring-black/[0.06] dark:ring-white/[0.08] overflow-hidden divide-y divide-[#E2E8F0] dark:divide-white/[0.08]">
                  <button
                    type="button"
                    onClick={() => {
                      setAccountActionMode("deactivate");
                      setShowDeleteConfirm(true);
                    }}
                    className="w-full min-h-[54px] px-4 py-3 text-left flex items-center justify-between gap-3 hover:bg-[#EBF1F8]/70 dark:hover:bg-white/[0.04] transition-colors cursor-pointer"
                  >
                    <div>
                      <div className="text-[14.5px] font-medium text-[#15202E] dark:text-white leading-snug">
                        Deactivate Account
                      </div>
                      <div className="text-[12px] text-[#526275] dark:text-neutral-400 mt-0.5">
                        Temporarily hide your profile while keeping all chats, sessions &amp; data
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setAccountActionMode("delete");
                      setShowDeleteConfirm(true);
                    }}
                    className="w-full min-h-[52px] px-4 py-3 text-center text-[14.5px] font-medium text-[#B43C3A] dark:text-rose-400 hover:bg-[#B43C3A]/[0.04] active:bg-[#B43C3A]/[0.08] transition-colors cursor-pointer"
                  >
                    Delete Account Permanently
                  </button>
                </div>

                <p className="px-1 pt-2 text-[12px] text-[#526275] dark:text-neutral-500 leading-relaxed">
                  Deactivation is reversible by signing back in with your password. Permanent deletion wipes your account and cannot be undone.{" "}
                  <a
                    href="/data-deletion"
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                      e.preventDefault();
                      navigateToLegalRoute("/data-deletion");
                    }}
                    className="font-medium text-[#1B4370] dark:text-[#93C5FD] hover:underline"
                  >
                    Read Account &amp; Data Deletion Policy
                  </a>
                  .
                </p>
              </section>

            </div>
          </motion.div>
        )}

        {/* ========================================== */}
        {/* 4. BLOCKED USERS                           */}
        {/* ========================================== */}
        {activeSection === "blocked" && (
          <motion.div
            key="blocked"
            initial={{ opacity: 0, x: 15 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 15 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0 }}
            className="flex-1 flex flex-col"
          >
            {renderHeader("Blocked Users", () => setActiveSection("menu"))}
            
            <div className="flex flex-col gap-4 px-4 pt-4 pb-36 max-w-xl mx-auto w-full">
              <IOSGroup 
                title="Restricted List"
                footer="Blocked users cannot message you, request skill swaps, or browse your schedule."
              >
                {loadingBlocked ? (
                  <div className="flex items-center justify-center py-10 gap-2 text-[#526275] text-xs">
                    <Loader2 className="w-4 h-4 animate-spin text-[#15202E]" /> Loading blocked list...
                  </div>
                ) : blockedIds.length === 0 ? (
                  <div className="py-12 text-center text-[#526275] flex flex-col items-center gap-2">
                    <CheckCircle className="w-8 h-8 text-[#15202E]" />
                    <p className="text-sm font-medium text-[#15202E] dark:text-[#FFFFFF]">No Blocked Users</p>
                    <p className="text-xs text-[#526275] max-w-[240px]">
                      Anyone you block will appear here. You can unblock them at any time.
                    </p>
                  </div>
                ) : (
                  blockedIds.map((id) => {
                    const p = blockedProfiles[id];
                    return (
                      <div
                        key={id}
                        className="p-3.5 flex items-center justify-between gap-3 hover:bg-[#EBF1F8] dark:hover:bg-white/[0.02] transition"
                      >
                        <div className="w-9 h-9 rounded-full overflow-hidden border border-[#E2E8F0] dark:border-white/[0.1] shrink-0">
                          {p ? (
                            <UserAvatar
                              user={p}
                              userId={id}
                              name={p.fullName}
                              className="w-full h-full"
                            />
                          ) : (
                            <div className="w-full h-full bg-[#EBF1F8] dark:bg-neutral-800" />
                          )}
                        </div>

                        <div className="flex-1 min-w-0">
                          <h4 className="font-display text-[14px] font-medium text-theme-text-primary truncate">
                            {p?.fullName || "Member"}
                          </h4>
                          <span className="text-[11px] text-[#526275] block truncate">
                            @{p?.username || "user"}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleOpenUnblock(id, p)}
                          disabled={unblockingId === id}
                          className="min-h-[36px] h-9 px-3.5 bg-[#EBF1F8] hover:bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E] font-semibold text-[12.5px] rounded-xl transition cursor-pointer inline-flex items-center justify-center"
                        >
                          {unblockingId === id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#15202E]" />
                          ) : (
                            "Unblock"
                          )}
                        </button>
                      </div>
                    );
                  })
                )}
              </IOSGroup>
            </div>
          </motion.div>
        )}

        {/* ========================================== */}
        {/* 5. SECURITY & DEVICES                      */}
        {/* ========================================== */}
        {activeSection === "security" && (
          <motion.div
            key="security"
            initial={{ opacity: 0, x: 15 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 15 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0 }}
            className="flex-1 flex flex-col"
          >
            {renderHeader("Security & Devices", () => setActiveSection("menu"))}
            
            <div className="flex flex-col gap-5 px-4 pt-4 pb-36 max-w-xl mx-auto w-full">
              <IOSGroup title="Hardware Verification">
                <div className="p-4 flex items-start gap-3">
                  <div className="w-8 h-8 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center text-[#15202E] shrink-0">
                    <ShieldCheck className="w-4.5 h-4.5" />
                  </div>
                  <div>
                    <h5 className="text-[14px] font-semibold text-theme-text-primary">Trusted Device Session</h5>
                    <p className="text-[12px] text-[#526275] dark:text-neutral-400 mt-0.5 leading-relaxed">
                      Your credentials and push notification registration are verified with end-to-end token encryption.
                    </p>
                  </div>
                </div>
              </IOSGroup>

              <IOSGroup 
                title="Active Logins"
                footer="If you see an unfamiliar device, update your password in Account & Privacy."
              >
                <div className="px-4 py-3 flex items-center justify-between">
                  <div>
                    <div className="text-[14px] text-theme-text-primary font-medium">Current Device</div>
                    <div className="text-[11.5px] text-[#526275]">Mobile Client / Browser</div>
                  </div>
                  <span className="text-[12px] text-[#15202E] font-semibold">Active Now</span>
                </div>
              </IOSGroup>
            </div>
          </motion.div>
        )}

        {/* ========================================== */}
        {/* 5B. ADMIN VERIFICATION REVIEW CONSOLE      */}
        {/* ========================================== */}
        {activeSection === "verificationAdmin" && isVerificationAdmin && (
          <motion.div
            key="verificationAdmin"
            initial={{ opacity: 0, x: 15 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 15 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0 }}
            className="flex-1 flex flex-col"
          >
            {renderHeader("Verification Queue", () => setActiveSection("menu"))}

            <div className="flex flex-col gap-4 px-4 pt-4 pb-36 max-w-xl mx-auto w-full">
              <AdminVerificationPanel
                onStatusToast={(msg, type) => setToast({ message: msg, type })}
              />
            </div>
          </motion.div>
        )}

        {/* ========================================== */}
        {/* 6. RECENTLY DELETED SESSIONS               */}
        {/* ========================================== */}
        {activeSection === "recentlyDeleted" && (
          <motion.div
            key="recentlyDeleted"
            initial={{ opacity: 0, x: 15 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 15 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0 }}
            className="flex-1 flex flex-col"
          >
            {renderHeader("Recently Deleted", () => setActiveSection("menu"))}

            <div className="flex flex-col gap-4 px-4 pt-4 pb-36 max-w-xl mx-auto w-full">
              
              {/* 30-Day Policy Card */}
              <div className="rounded-2xl bg-[#FFFFFF] dark:bg-[#1C1C1E] border border-[#E2E8F0] p-4 shadow-[0_2px_8px_rgba(27,67,112,0.03)] flex items-start gap-3">
                <div className="w-8 h-8 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center text-[#15202E] shrink-0">
                  <RotateCcw className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <h4 className="font-display text-[13.5px] font-semibold text-theme-text-primary">30-Day Recovery Window</h4>
                  <p className="text-[11.5px] text-[#526275] dark:text-neutral-400 mt-0.5 leading-relaxed">
                    Deleted swap sessions remain recoverable here for 30 days before being automatically purged from the database.
                  </p>
                </div>
              </div>

              {trashToast && (
                <div
                  className={`px-3.5 py-2.5 rounded-xl text-[12.5px] flex items-center gap-2.5 border ${
                    trashToast.type === "success"
                      ? "bg-[#1B4370] border-[#1B4370] text-white"
                      : "bg-[#1B4370] border-[#B43C3A]/50 text-white"
                  }`}
                >
                  {trashToast.type === "success" ? (
                    <CheckCircle className="w-4 h-4 text-[#CBD5E1] shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-[#F2B8B5] shrink-0" />
                  )}
                  <span className="flex-1 font-medium">{trashToast.text}</span>
                </div>
              )}

              {deletedSessions.length > 2 && (
                <div className="relative">
                  <Search className="w-4 h-4 text-[#526275] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={trashSearchQuery}
                    onChange={(e) => setTrashSearchQuery(e.target.value)}
                    placeholder="Search deleted sessions..."
                    className="w-full h-10 pl-9 pr-3.5 text-[13px] rounded-xl bg-[#FFFFFF] dark:bg-[#1C1C1E] border border-[#E2E8F0] text-theme-text-primary placeholder-[#7B8A9C] focus:outline-none focus:border-[#1B4370]"
                  />
                </div>
              )}

              {filteredDeletedSessions.length === 0 ? (
                <div className="py-16 text-center text-[#526275] flex flex-col items-center gap-2">
                  <RotateCcw className="w-8 h-8 text-[#7B8A9C]" />
                  <p className="text-sm font-medium text-theme-text-primary">No Deleted Sessions</p>
                  <p className="text-xs text-[#526275] max-w-[240px]">
                    Any sessions you delete will be held here safely for 30 days.
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {filteredDeletedSessions.map((session) => {
                    const isTeacher = session.teacherId === currentUserId;
                    const partnerName = isTeacher 
                      ? (session.learnerName || session.studentName || "Swap Partner")
                      : (session.teacherName || "Swap Partner");
                    const isRestoring = restoringSessionId === session.id;

                    return (
                      <div
                        key={session.id}
                        className="rounded-2xl bg-[#FFFFFF] dark:bg-[#1C1C1E] border border-[#E2E8F0] p-4 shadow-[0_2px_8px_rgba(27,67,112,0.03)] flex flex-col gap-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <h4 className="font-display text-[15px] font-semibold text-theme-text-primary">
                              {session.skillName || session.skill || "Swap Session"}
                            </h4>
                            <p className="text-[12px] text-[#526275] mt-0.5">
                              with {partnerName}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            disabled={isRestoring}
                            onClick={() => handleRestoreSession(session)}
                            className="flex-1 ss-btn ss-btn-secondary ss-btn-md"
                          >
                            {isRestoring ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <RotateCcw className="w-3.5 h-3.5" />
                            )}
                            <span>Restore</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setPermanentDeleteTarget(session)}
                            className="ss-btn ss-btn-destructive-soft ss-btn-md"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

            </div>
          </motion.div>
        )}

        {/* ========================================== */}
        {/* 7. HELP & FAQ                              */}
        {/* ========================================== */}
        {activeSection === "help" && (
          <motion.div
            key="help"
            initial={{ opacity: 0, x: 15 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 15 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0 }}
            className="flex-1 flex flex-col"
          >
            {renderHeader("Help & FAQs", () => setActiveSection("menu"))}
            
            <div className="flex flex-col gap-4 px-4 pt-4 pb-36 max-w-xl mx-auto w-full">
              <IOSGroup title="Frequently Asked Questions">
                {[
                  { q: "How do skill swap credits work?", a: "Earn points by teaching a peer, then spend those credits to learn new skills from other mentors." },
                  { q: "What does blocking a member do?", a: "Blocked members cannot search for your profile, message you, or submit schedule requests." },
                  { q: "How do verified badges work?", a: "Members submit encrypted identity and skill proof via Settings > Get Verified. Only the platform administrator can approve and issue verified badges." }
                ].map((faq, idx) => (
                  <div key={idx} className="p-4 flex flex-col gap-1">
                    <h5 className="text-[14px] font-semibold text-theme-text-primary">{faq.q}</h5>
                    <p className="text-[12px] text-[#526275] dark:text-neutral-400 leading-relaxed">{faq.a}</p>
                  </div>
                ))}
              </IOSGroup>

              <div className="rounded-2xl bg-[#FFFFFF] dark:bg-[#1C1C1E] border border-[#E2E8F0] p-5 text-center flex flex-col items-center gap-1.5 shadow-[0_2px_8px_rgba(27,67,112,0.03)]">
                <div className="w-10 h-10 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center text-[#15202E] mb-1">
                  <Mail className="w-5 h-5" />
                </div>
                <h4 className="font-display text-[15px] font-semibold text-theme-text-primary">Need More Assistance?</h4>
                <p className="text-[12px] text-[#526275] max-w-[240px]">
                  Our support team is always available to help you with sessions or account issues.
                </p>
                <a
                  href="mailto:swapskillceo@gmail.com"
                  className="mt-2 text-[13px] font-semibold text-[#15202E] hover:underline"
                >
                  swapskillceo@gmail.com
                </a>
              </div>
            </div>
          </motion.div>
        )}

        {/* ========================================== */}
        {/* 8. ABOUT SWAPSKILL                         */}
        {/* ========================================== */}
        {activeSection === "about" && (
          <motion.div
            key="about"
            initial={{ opacity: 0, x: 15 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 15 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0 }}
            className="flex-1 flex flex-col"
          >
            {renderHeader("About", () => setActiveSection("menu"))}
            
            <div className="flex flex-col gap-6 px-4 pt-8 pb-36 max-w-xl mx-auto w-full items-center text-center">
              
              <div className="w-20 h-20 rounded-[18px] overflow-hidden shadow-md border border-[#CBD5E1] dark:border-white/[0.1] bg-white">
                <img src={logoImg} alt="SwapSkill" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
              </div>

              <div>
                <h3 className="font-display text-[19px] font-bold text-theme-text-primary tracking-tight">SwapSkill</h3>
                <p className="text-[12px] text-[#526275] mt-0.5">Version 1.0.4 (Build 2026)</p>
              </div>

              <div className="w-full rounded-[14px] bg-theme-surface dark:bg-[#1C1C1E] border border-theme-border/60 p-4 text-left shadow-2xs">
                <p className="text-[13px] text-neutral-600 dark:text-neutral-300 leading-relaxed">
                  SwapSkill is a high-trust peer-to-peer knowledge swapping platform enabling skilled practitioners to barter expertise, book schedules, and grow their craft networks globally without financial barriers.
                </p>
              </div>

              {/* Legal & Trust Center Directory */}
              <div className="w-full flex flex-col gap-2 text-left">
                <div className="px-1 pb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#526275]">
                  Legal &amp; Trust Center
                </div>
                <div className="w-full rounded-[16px] bg-theme-surface dark:bg-[#1C1C1E] border border-theme-border/60 divide-y divide-[#E2E8F0] dark:divide-white/[0.08] overflow-hidden">
                  {LEGAL_ROUTES.map((policy) => (
                    <a
                      key={policy.id}
                      href={policy.path}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                        e.preventDefault();
                        navigateToLegalRoute(policy.path);
                      }}
                      className="w-full flex items-center justify-between p-3.5 hover:bg-[#EBF1F8] dark:hover:bg-[#252528] transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {policy.id === "privacy" || policy.id === "safety" ? (
                          <ShieldCheck className="w-4 h-4 text-[#1B4370] dark:text-[#93C5FD] shrink-0" />
                        ) : (
                          <FileText className="w-4 h-4 text-[#15202E] dark:text-[#D4D4D4] shrink-0" />
                        )}
                        <span className="text-[13.5px] font-medium text-theme-text-primary truncate">
                          {policy.title}
                        </span>
                      </div>
                      <ChevronRight className="w-4 h-4 text-[#7B8A9C] shrink-0" />
                    </a>
                  ))}
                </div>
              </div>

              <div className="text-[11px] text-[#526275] mt-4">
                © 2026 SwapSkill ([Legal Entity Name — Placeholder]). All rights reserved.
              </div>

            </div>
          </motion.div>
        )}

        {/* ========================================== */}
        {/* 9. PRIVACY POLICY & DATA SAFETY            */}
        {/* ========================================== */}
        {activeSection === "privacy" && (
          <motion.div
            key="privacy"
            initial={{ opacity: 0, x: 15 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 15 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0 }}
            className="flex-1 flex flex-col"
          >
            {renderHeader("Privacy Policy", () => setActiveSection("about"))}
            
            <div className="flex flex-col gap-4 px-4 pt-6 pb-36 max-w-xl mx-auto w-full text-left">
              <div className="rounded-[14px] bg-theme-surface dark:bg-[#1C1C1E] border border-theme-border/60 p-4 shadow-2xs">
                <h4 className="font-display text-[14px] font-bold text-theme-text-primary mb-2 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#15202E]" />
                  Camera & Microphone Usage
                </h4>
                <p className="text-[12px] text-neutral-600 dark:text-neutral-300 leading-relaxed">
                  SwapSkill requests Camera and Microphone permissions solely to facilitate user-initiated real-time peer-to-peer audio and video knowledge exchange sessions via WebRTC. Media streams are transmitted encrypted end-to-end between peers and are never recorded, analyzed, or stored on our servers without your explicit consent.
                </p>
              </div>

              <div className="rounded-[14px] bg-theme-surface dark:bg-[#1C1C1E] border border-theme-border/60 p-4 shadow-2xs">
                <h4 className="font-display text-[14px] font-bold text-theme-text-primary mb-2 flex items-center gap-2">
                  <User className="w-4 h-4 text-[#15202E]" />
                  Account & Personal Data
                </h4>
                <p className="text-[12px] text-neutral-600 dark:text-neutral-300 leading-relaxed">
                  We collect only necessary profile data (display name, username, email, and public skills) to provide matching and scheduling features. Your authentication is protected by Firebase Authentication and Google Cloud infrastructure with strict security rules.
                </p>
              </div>

              <div className="rounded-2xl bg-[#FFFFFF] dark:bg-[#1C1C1E] border border-[#E2E8F0] p-4 shadow-[0_2px_8px_rgba(27,67,112,0.03)]">
                <h4 className="font-display text-[14px] font-bold text-theme-text-primary mb-2 flex items-center gap-2">
                  <Bell className="w-4 h-4 text-[#15202E]" />
                  Push Notifications
                </h4>
                <p className="text-[12px] text-[#526275] dark:text-neutral-300 leading-relaxed">
                  Push notifications (FCM on Android, APNs on iOS) are used exclusively to alert you to incoming call invitations, verified session reminders, and direct messages. You can toggle notification categories at any time under Settings &gt; Notifications.
                </p>
              </div>

              <div className="rounded-[14px] bg-theme-surface dark:bg-[#1C1C1E] border border-theme-border/60 p-4 shadow-2xs">
                <h4 className="font-display text-[14px] font-bold text-theme-text-primary mb-2 flex items-center gap-2">
                  <Trash2 className="w-4 h-4 text-[#B43C3A]" />
                  Right to Account Deletion
                </h4>
                <p className="text-[12px] text-neutral-600 dark:text-neutral-300 leading-relaxed">
                  In compliance with Google Play Developer Policies, you have the full right to delete your account and all associated personal data at any time directly in Settings &gt; Account &gt; Delete Account.
                </p>
              </div>

              <button
                type="button"
                onClick={() => navigateToLegalRoute("/privacy")}
                className="w-full ss-btn ss-btn-primary ss-btn-md"
              >
                <span>Open Full Privacy Policy</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </button>

              <div className="text-[11px] text-[#526275] text-center mt-2">
                SwapSkill Legal &amp; Trust Center
              </div>
            </div>
          </motion.div>
        )}

        {/* ========================================== */}
        {/* 10. TERMS OF SERVICE                       */}
        {/* ========================================== */}
        {activeSection === "terms" && (
          <motion.div
            key="terms"
            initial={{ opacity: 0, x: 15 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 15 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0 }}
            className="flex-1 flex flex-col"
          >
            {renderHeader("Terms of Service", () => setActiveSection("about"))}
            
            <div className="flex flex-col gap-4 px-4 pt-6 pb-36 max-w-xl mx-auto w-full text-left">
              <div className="rounded-[14px] bg-theme-surface dark:bg-[#1C1C1E] border border-theme-border/60 p-4 shadow-2xs">
                <h4 className="font-display text-[14px] font-bold text-theme-text-primary mb-2">1. Peer-to-Peer Exchange Code</h4>
                <p className="text-[12px] text-neutral-600 dark:text-neutral-300 leading-relaxed">
                  SwapSkill operates on mutual respect and collaborative learning. All sessions must adhere to professional community standards. Harassment, hateful speech, unsolicited commercial advertising, and inappropriate conduct are strictly prohibited.
                </p>
              </div>

              <div className="rounded-[14px] bg-theme-surface dark:bg-[#1C1C1E] border border-theme-border/60 p-4 shadow-2xs">
                <h4 className="font-display text-[14px] font-bold text-theme-text-primary mb-2">2. Safety &amp; Reporting</h4>
                <p className="text-[12px] text-neutral-600 dark:text-neutral-300 leading-relaxed">
                  Users can block any individual immediately via their profile or chat. Violations can be confidentially reported to platform moderators through the in-app report workflow.
                </p>
              </div>

              <div className="rounded-[14px] bg-theme-surface dark:bg-[#1C1C1E] border border-theme-border/60 p-4 shadow-2xs">
                <h4 className="font-display text-[14px] font-bold text-theme-text-primary mb-2">3. User Responsibility</h4>
                <p className="text-[12px] text-neutral-600 dark:text-neutral-300 leading-relaxed">
                  Skills shared on SwapSkill represent the individual experiences of our community members. Users should exercise standard caution when applying advice in technical, legal, or health disciplines.
                </p>
              </div>

              <button
                type="button"
                onClick={() => navigateToLegalRoute("/terms")}
                className="w-full ss-btn ss-btn-primary ss-btn-md"
              >
                <span>Open Full Terms of Service</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </button>

              <div className="text-[11px] text-[#526275] text-center mt-2">
                SwapSkill Legal &amp; Trust Center
              </div>
            </div>
          </motion.div>
        )}

      </AnimatePresence>

      {/* Permanent Delete Modal Dialog */}
      <AnimatePresence>
        {permanentDeleteTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 select-none">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => {
                if (!isDeletingPermanently) setPermanentDeleteTarget(null);
              }}
              className="absolute inset-0 bg-[#1B4370]/45 backdrop-blur-xs"
            />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="relative w-full max-w-xs rounded-[20px] bg-theme-surface dark:bg-[#1C1C1E] border border-theme-border/60 p-5 shadow-2xl z-10 flex flex-col gap-3 text-center"
            >
              <div className="w-11 h-11 rounded-full bg-[#FBF3F2] border border-[#EED6D5] flex items-center justify-center text-[#B43C3A] mx-auto">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-display text-[16px] font-bold text-theme-text-primary">Delete Permanently?</h3>
                <p className="text-[12px] text-[#526275] mt-1 leading-normal">
                  This session will be purged from the database and cannot be recovered.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2.5 mt-2">
                <button
                  type="button"
                  disabled={isDeletingPermanently}
                  onClick={() => setPermanentDeleteTarget(null)}
                  className="ss-btn ss-btn-secondary ss-btn-md"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeletingPermanently}
                  onClick={handleConfirmPermanentDelete}
                  className="ss-btn ss-btn-destructive ss-btn-md"
                >
                  {isDeletingPermanently ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                  <span>Delete</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Unblock User Confirmation Modal */}
      <BlockUserConfirmModal
        isOpen={showUnblockModal}
        mode="unblock"
        targetUser={selectedUserToUnblock ? {
          uid: selectedUserToUnblock.uid,
          username: selectedUserToUnblock.username,
          fullName: selectedUserToUnblock.fullName,
          photoUrl: selectedUserToUnblock.photoUrl || (selectedUserToUnblock as any).photoURL
        } : null}
        onConfirm={handleConfirmUnblock}
        onClose={() => setShowUnblockModal(false)}
      />

      {/* Get Verified Modal */}
      {currentUserProfile && (
        <GetVerifiedModal
          isOpen={showGetVerifiedModal}
          profile={currentUserProfile}
          onClose={() => setShowGetVerifiedModal(false)}
          onSubmitted={() => {
            setLocalVerifyPending(true);
            setToast({
              message: "Verification request submitted for review.",
              type: "success",
            });
          }}
        />
      )}

      {/* Success/Error Toast */}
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
