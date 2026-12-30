import React, { useState, useEffect } from "react";
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  updateDoc,
  addDoc,
  setDoc,
  getDoc,
  getDocs
} from "firebase/firestore";
import { db, auth } from "../firebase";
import { Session, Review, UserProfile } from "../types";
import { useApp } from "../context/AppContext";
import { useTabActive } from "../context/TabVisibilityContext";
import { useProfilesCacheMap } from "../stores/appCacheStore";
import { getOrCreateConversation } from "../utils/conversationUtils";
import { UserAvatar } from "./UserAvatar";
import { resolveUserAvatarUrl } from "../utils/avatar";
import { safeLocalStorage } from "../utils/safeStorage";
import { completeSessionWithServerRewards, submitSessionReviewWithServerRewards } from "../services/rewardsClient";
import { acceptSessionAuthoritative } from "../services/sessionPresenceService";
import { writeRateLimitedNotification } from "../utils/verifiedNotificationClient";
import { logWarn } from "../utils/logger";
import { 
  Calendar, 
  Video,
  Clock, 
  Check, 
  X, 
  AlertTriangle, 
  Star, 
  Shield, 
  HelpCircle, 
  ArrowRight, 
  AlertCircle,
  XCircle,
  RefreshCw,
  MessageSquare,
  Sparkles,
  ChevronRight,
  Award,
  FileText,
  MessageCircle,
  ExternalLink,
  CheckCircle,
  User,
  Heart,
  ChevronDown,
  Info,
  Loader2,
  Copy,
  Send,
  Trash2,
  ArrowLeftRight
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import SkeletonLoader, { LoadingTransition, Skeleton } from "./SkeletonLoader";
const CertificateModal = React.lazy(() => import("./CertificateModal"));
import type { LiveSwapSessionOutcome } from "./LiveSwapCallModal";
import PostSessionSummaryModal, { PostSessionOutcomeMeta } from "./PostSessionSummaryModal";
import { PremiumToast } from "./PremiumConfirmSheets";
const LiveSwapCallModal = React.lazy(() => import("./LiveSwapCallModal"));
import { generateUniqueCallId, callSignalingService, CallSignalingData } from "../services/callSignalingService";
import {
  getLocalDateString,
  getLocalTimeString,
  parseLocalDateTime,
  isPastTimeSlot,
  isPastDateTime,
  validateSessionDateTime,
  roundToNearest15
} from "../utils/dateTimeValidation";
import {
  isSessionActivelyLive,
  softDeleteSession
} from "../services/sessionTrashService";
import { formatSessionCountdown } from "../services/sessionReminderService";

// Helper to normalize session status strings
export const getNormalizedStatus = (status: string, session?: Partial<Session>): "pending" | "upcoming" | "completed" | "cancelled" | "deleted" => {
  const s = (status || "").toLowerCase();
  if (s === "deleted" || session?.deletedAt) return "deleted";
  if (session?.sessionEnded === true || session?.isEnded === true || session?.meetingEnded === true || s === "completed") return "completed";
  if (s === "cancelled" || s === "rejected") return "cancelled";
  if (s === "requested" || s === "pending") return "pending";
  if (s === "accepted" || s === "upcoming" || s === "confirmed") return "upcoming";
  return "pending";
};

// Helper to format session start time as "Starts at [time]"
const getStartsAtLabel = (scheduledTime: any): string => {
  if (!scheduledTime) return "Starts soon";
  const date = scheduledTime?.seconds ? new Date(scheduledTime.seconds * 1000) : new Date(scheduledTime);
  if (isNaN(date.getTime())) return "Starts soon";
  
  const timeStr = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return `Starts at ${timeStr}`;
};

interface SessionsViewProps {
  currentUserId: string;
  onStartCall?: (callConfig: {
    sessionId: string;
    partnerName: string;
    partnerPhoto?: string;
    partnerUid?: string;
    skillName: string;
    sessionDuration?: number;
    scheduledTime?: any;
    sessionEndTime?: any;
    isCaller?: boolean;
    initialCallType?: "video" | "audio";
    incomingCallId?: string;
    conversationId?: string;
  }) => void;
  isActive?: boolean;
}

const computeSessionSubState = (session: Session, now: Date) => {
  if (
    session.sessionEnded === true ||
    session.isEnded === true ||
    session.meetingEnded === true ||
    (session.status || "").toLowerCase() === "completed"
  ) {
    return {
      status: "completed",
      countdownText: "Completed",
      elapsedText: "",
      diffMins: -999999,
      isLive: false,
      isPaused: false,
      isEnded: true,
      isMissed: false,
    };
  }

  const normalized = getNormalizedStatus(session.status, session);
  if (normalized !== "upcoming") {
    return {
      status: normalized,
      countdownText: "",
      elapsedText: "",
      diffMins: 999999,
      isLive: false,
      isPaused: false,
      isEnded: normalized === "completed" || normalized === "cancelled",
      isMissed: false,
    };
  }

  const scheduledDate = session.scheduledTime?.seconds
    ? new Date(session.scheduledTime.seconds * 1000)
    : new Date(session.scheduledTime);

  const diffMs = scheduledDate.getTime() - now.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const duration = session.duration || 60;
  const endTimeMs = session.sessionEndTime?.seconds
    ? session.sessionEndTime.seconds * 1000
    : session.sessionEndTime
    ? new Date(session.sessionEndTime).getTime()
    : scheduledDate.getTime() + duration * 60000;

  const isLiveRoom = session.isLive === true || (Array.isArray(session.liveParticipants) && session.liveParticipants.length > 0);
  const hasRemainingWindow = !isNaN(endTimeMs) && now.getTime() < endTimeMs;
  const wasPausedWithTimeLeft = Boolean(session.hasStartedLive) && hasRemainingWindow;

  if (isLiveRoom || wasPausedWithTimeLeft || (diffMins <= 0 && diffMins >= -duration)) {
    const elapsedSecs = Math.max(0, Math.floor((now.getTime() - scheduledDate.getTime()) / 1000));
    const remainingSecs = !isNaN(endTimeMs)
      ? Math.max(0, Math.floor((endTimeMs - now.getTime()) / 1000))
      : Math.max(0, duration * 60 - elapsedSecs);
    const remainingMins = Math.ceil(remainingSecs / 60);
    const isPaused = !isLiveRoom && Boolean(session.hasStartedLive);

    const pad = (num: number) => String(num).padStart(2, "0");
    const minStr = pad(Math.floor(elapsedSecs / 60));
    const secStr = pad(elapsedSecs % 60);

    return {
      status: "live",
      countdownText:
        remainingMins > 0
          ? isPaused
            ? `${remainingMins}m left to rejoin`
            : `${remainingMins}m remaining`
          : "Room active",
      elapsedText: `${minStr}:${secStr} / ${duration}:00`,
      diffMins,
      isLive: true,
      isPaused,
      isEnded: false,
      isMissed: false,
    };
  }

  if (diffMins > 0 && diffMins <= 15) {
    return {
      status: "starting_soon",
      countdownText: `Starts in ${diffMins}m`,
      elapsedText: "",
      diffMins,
      isLive: false,
      isPaused: false,
      isEnded: false,
      isMissed: false,
    };
  }

  if (diffMins > 15) {
    return {
      status: "upcoming",
      countdownText: formatSessionCountdown(session.scheduledTime, now),
      elapsedText: "",
      diffMins,
      isLive: false,
      isPaused: false,
      isEnded: false,
      isMissed: false,
    };
  }

  const wasStarted = session.hasStartedLive || session.actualStartTime || session.isLive;
  if (!wasStarted) {
    return {
      status: "missed",
      countdownText: "Missed",
      elapsedText: "",
      diffMins,
      isLive: false,
      isPaused: false,
      isEnded: true,
      isMissed: true,
    };
  }

  return {
    status: "ended",
    countdownText: "Ended",
    elapsedText: "",
    diffMins,
    isLive: false,
    isPaused: false,
    isEnded: true,
    isMissed: false,
  };
};

const SessionCountdownText = React.memo(function SessionCountdownText({
  session,
  isTabActive,
  fallbackText,
}: {
  session: Session;
  isTabActive: boolean;
  fallbackText?: string;
}) {
  const [tickMs, setTickMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!isTabActive) return;
    setTickMs(Date.now());
    const schedMs = session.scheduledTime?.seconds
      ? session.scheduledTime.seconds * 1000
      : new Date(session.scheduledTime).getTime();
    const isLiveRoom = session.isLive === true || (Array.isArray(session.liveParticipants) && session.liveParticipants.length > 0);
    const needsSecondPrecision =
      isLiveRoom || (!isNaN(schedMs) && Math.abs(schedMs - Date.now()) <= 120000);
    const interval = setInterval(() => {
      setTickMs(Date.now());
    }, needsSecondPrecision ? 1000 : 30000);
    return () => clearInterval(interval);
  }, [isTabActive, session.scheduledTime, session.sessionEndTime, session.isLive, session.liveParticipants, session.hasStartedLive]);

  const text = computeSessionSubState(session, new Date(tickMs)).countdownText || fallbackText || "";
  return <>{text}</>;
});

type TabType = "pending" | "upcoming" | "completed" | "cancelled";
type DateRangeFilter = "lifetime" | "today" | "week" | "month";

const DATE_RANGE_LABELS: Record<DateRangeFilter, string> = {
  lifetime: "All Time",
  today: "Today",
  week: "This Week",
  month: "This Month",
};

const DATE_RANGE_SHORT: Record<DateRangeFilter, string> = {
  lifetime: "total",
  today: "today",
  week: "this week",
  month: "this month",
};

const getSessionTimestampMs = (session: Session): number => {
  const raw = session.scheduledTime || session.createdAt;
  if (!raw) return 0;
  if (raw instanceof Date) return isNaN(raw.getTime()) ? 0 : raw.getTime();
  if (typeof raw?.toDate === "function") {
    const d = raw.toDate();
    return d instanceof Date && !isNaN(d.getTime()) ? d.getTime() : 0;
  }
  if (typeof raw?.seconds === "number") return raw.seconds * 1000;
  if (typeof raw?._seconds === "number") return raw._seconds * 1000;
  const parsed = new Date(raw).getTime();
  return isNaN(parsed) ? 0 : parsed;
};

export default function SessionsView({ currentUserId, onStartCall, isActive }: SessionsViewProps) {
  const isTabActive = useTabActive(isActive);
  const { sessions: globalSessions, loadingSessions, currentUserProfile, fetchProfile } = useApp();
  const profiles = useProfilesCacheMap();

  const sessions = React.useMemo(() => {
    return [...(globalSessions || [])]
      .filter((s) => s.status !== "deleted" && !s.deletedAt)
      .sort((a, b) => {
        const t1 = a.scheduledTime?.seconds ? a.scheduledTime.seconds * 1000 : new Date(a.scheduledTime).getTime() || 0;
        const t2 = b.scheduledTime?.seconds ? b.scheduledTime.seconds * 1000 : new Date(b.scheduledTime).getTime() || 0;
        return t1 - t2;
      });
  }, [globalSessions]);

  // Soft deletion modal state
  const [sessionToDelete, setSessionToDelete] = useState<Session | null>(null);
  const [isDeletingSession, setIsDeletingSession] = useState<boolean>(false);
  const [deleteSessionError, setDeleteSessionError] = useState<string>("");
  const [deleteSessionToast, setDeleteSessionToast] = useState<string>("");
  const [actionToast, setActionToast] = useState<{
    message: string;
    type: "success" | "error" | "info";
  } | null>(null);

  // Dismissed active session alert IDs (synced to localStorage per user)
  const [dismissedAlerts, setDismissedAlerts] = useState<Record<string, number>>(() => {
    try {
      const raw = safeLocalStorage.getItem(`swap_dismissed_alerts_${currentUserId}`);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  const handleDismissAlert = React.useCallback((sessionId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setDismissedAlerts((prev) => {
      const next = { ...prev, [sessionId]: Date.now() };
      try {
        safeLocalStorage.setItem(`swap_dismissed_alerts_${currentUserId}`, JSON.stringify(next));
      } catch (_) {
        // INTENTIONAL: Persisting dismissed alert preferences to localStorage is optional.
      }
      return next;
    });
  }, [currentUserId]);

  const handleQuickCompleteAlert = async (session: Session, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    handleDismissAlert(session.id);
    await handleUpdateStatus(session.id, "completed");
  };

  const handleRequestDelete = (session: Session, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (isSessionActivelyLive(session)) {
      setActionToast({
        message: "Please end the active Live Swap call before deleting this session.",
        type: "info",
      });
      return;
    }
    setSessionToDelete(session);
    setDeleteSessionError("");
  };

  const handleConfirmSoftDelete = async () => {
    if (!sessionToDelete) return;
    try {
      setIsDeletingSession(true);
      setDeleteSessionError("");
      await softDeleteSession(sessionToDelete, currentUserId);
      setDeleteSessionToast("Session moved to Recently Deleted in Settings.");
      setTimeout(() => setDeleteSessionToast(""), 3500);
      setSessionToDelete(null);
      if (selectedWorkspaceSession?.id === sessionToDelete.id) {
        setSelectedWorkspaceSession(null);
      }
    } catch (err: any) {
      console.error("Error deleting session:", err);
      setDeleteSessionError(err.message || "Failed to delete session.");
    } finally {
      setIsDeletingSession(false);
    }
  };

  const loading = loadingSessions && globalSessions.length === 0;
  const [activeTab, setActiveTab] = useState<TabType>("pending");
  const [dateRange, setDateRange] = useState<DateRangeFilter>("lifetime");
  const [isDateDropdownOpen, setIsDateDropdownOpen] = useState(false);
  const dateDropdownRef = React.useRef<HTMLDivElement | null>(null);
  const [isFilterDropdownOpen, setIsFilterDropdownOpen] = useState(false);
  const filterDropdownRef = React.useRef<HTMLDivElement | null>(null);

  // Local calendar date key updates only when day rolls over (zero excessive recalculation)
  const [todayKey, setTodayKey] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  });

  useEffect(() => {
    if (!isTabActive) return;
    const syncToday = () => {
      const d = new Date();
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      setTodayKey((prev) => (prev === key ? prev : key));
    };
    syncToday();
    const interval = setInterval(syncToday, 60000);
    return () => clearInterval(interval);
  }, [isTabActive]);

  const dateBoundaries = React.useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
    const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();

    // Monday-to-Sunday calendar week bounds
    const dayOfWeek = (now.getDay() + 6) % 7; // Mon=0 ... Sun=6
    const startOfWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dayOfWeek, 0, 0, 0, 0).getTime();
    const endOfWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (6 - dayOfWeek), 23, 59, 59, 999).getTime();

    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0).getTime();
    const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999).getTime();

    return { startOfToday, endOfToday, startOfWeek, endOfWeek, startOfMonth, endOfMonth };
  }, [todayKey]);

  const dateCounts = React.useMemo(() => {
    let today = 0;
    let week = 0;
    let month = 0;
    for (const s of sessions) {
      const ms = getSessionTimestampMs(s);
      if (!ms) continue;
      if (ms >= dateBoundaries.startOfToday && ms <= dateBoundaries.endOfToday) today++;
      if (ms >= dateBoundaries.startOfWeek && ms <= dateBoundaries.endOfWeek) week++;
      if (ms >= dateBoundaries.startOfMonth && ms <= dateBoundaries.endOfMonth) month++;
    }
    return {
      lifetime: sessions.length,
      today,
      week,
      month,
    };
  }, [sessions, dateBoundaries]);

  const dateFilteredSessions = React.useMemo(() => {
    if (dateRange === "lifetime") return sessions;
    return sessions.filter((s) => {
      const ms = getSessionTimestampMs(s);
      if (!ms) return false;
      if (dateRange === "today") return ms >= dateBoundaries.startOfToday && ms <= dateBoundaries.endOfToday;
      if (dateRange === "week") return ms >= dateBoundaries.startOfWeek && ms <= dateBoundaries.endOfWeek;
      if (dateRange === "month") return ms >= dateBoundaries.startOfMonth && ms <= dateBoundaries.endOfMonth;
      return true;
    });
  }, [sessions, dateRange, dateBoundaries]);

  // Unseen notification dot states for Upcoming and Cancelled
  const [hasUnseenUpcoming, setHasUnseenUpcoming] = useState<boolean>(() => {
    try {
      const stored = safeLocalStorage.getItem(`swap_unseen_upcoming_${currentUserId}`);
      return stored === "true";
    } catch {
      return false;
    }
  });

  const [hasUnseenCancelled, setHasUnseenCancelled] = useState<boolean>(() => {
    try {
      const stored = safeLocalStorage.getItem(`swap_unseen_cancelled_${currentUserId}`);
      return stored === "true";
    } catch {
      return false;
    }
  });

  // Lifetime totals for unseen badge accuracy
  const lifetimeUpcomingCount = sessions.filter(s => getNormalizedStatus(s.status, s) === "upcoming").length;
  const lifetimeCancelledCount = sessions.filter(s => getNormalizedStatus(s.status, s) === "cancelled").length;

  // Dynamic counts for the active timeframe
  const upcomingCount = dateFilteredSessions.filter(s => getNormalizedStatus(s.status, s) === "upcoming").length;
  const cancelledCount = dateFilteredSessions.filter(s => getNormalizedStatus(s.status, s) === "cancelled").length;
  const pendingCount = dateFilteredSessions.filter(s => getNormalizedStatus(s.status, s) === "pending").length;
  const completedCount = dateFilteredSessions.filter(s => getNormalizedStatus(s.status, s) === "completed").length;

  // Track new/unseen activity for upcoming and cancelled sections
  useEffect(() => {
    try {
      const lastUpcoming = parseInt(safeLocalStorage.getItem(`swap_seen_upcoming_count_${currentUserId}`) || "0", 10);
      const lastCancelled = parseInt(safeLocalStorage.getItem(`swap_seen_cancelled_count_${currentUserId}`) || "0", 10);

      if (activeTab === "upcoming") {
        setHasUnseenUpcoming(false);
        safeLocalStorage.setItem(`swap_seen_upcoming_count_${currentUserId}`, String(lifetimeUpcomingCount));
        safeLocalStorage.setItem(`swap_unseen_upcoming_${currentUserId}`, "false");
      } else if (lifetimeUpcomingCount > lastUpcoming) {
        setHasUnseenUpcoming(true);
        safeLocalStorage.setItem(`swap_unseen_upcoming_${currentUserId}`, "true");
      }

      if (activeTab === "cancelled") {
        setHasUnseenCancelled(false);
        safeLocalStorage.setItem(`swap_seen_cancelled_count_${currentUserId}`, String(lifetimeCancelledCount));
        safeLocalStorage.setItem(`swap_unseen_cancelled_${currentUserId}`, "false");
      } else if (lifetimeCancelledCount > lastCancelled) {
        setHasUnseenCancelled(true);
        safeLocalStorage.setItem(`swap_unseen_cancelled_${currentUserId}`, "true");
      }
    } catch (_) {
      // INTENTIONAL: Storing unseen badge state in localStorage is optional UX state.
    }
  }, [sessions, activeTab, currentUserId, lifetimeUpcomingCount, lifetimeCancelledCount]);

  // Click outside / Escape to close dropdowns
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (filterDropdownRef.current && !filterDropdownRef.current.contains(event.target as Node)) {
        setIsFilterDropdownOpen(false);
      }
      if (dateDropdownRef.current && !dateDropdownRef.current.contains(event.target as Node)) {
        setIsDateDropdownOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsDateDropdownOpen(false);
        setIsFilterDropdownOpen(false);
      }
    };
    if (isFilterDropdownOpen || isDateDropdownOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      document.addEventListener("keydown", handleKeyDown);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isFilterDropdownOpen, isDateDropdownOpen]);

  // Handler for selecting tab from dropdown
  const handleSelectTab = (tabId: TabType) => {
    setActiveTab(tabId);
    setIsFilterDropdownOpen(false);
    if (tabId === "upcoming") {
      setHasUnseenUpcoming(false);
      try {
        safeLocalStorage.setItem(`swap_seen_upcoming_count_${currentUserId}`, String(lifetimeUpcomingCount));
        safeLocalStorage.setItem(`swap_unseen_upcoming_${currentUserId}`, "false");
      } catch (_) {
        // INTENTIONAL: Clearing unseen upcoming badge in localStorage is optional UX state.
      }
    }
    if (tabId === "cancelled") {
      setHasUnseenCancelled(false);
      try {
        safeLocalStorage.setItem(`swap_seen_cancelled_count_${currentUserId}`, String(lifetimeCancelledCount));
        safeLocalStorage.setItem(`swap_unseen_cancelled_${currentUserId}`, "false");
      } catch (_) {
        // INTENTIONAL: Clearing unseen cancelled badge in localStorage is optional UX state.
      }
    }
  };

  const TAB_LABELS: Record<TabType, string> = {
    pending: "Requested",
    upcoming: "Upcoming",
    completed: "Completed",
    cancelled: "Cancelled",
  };

  // High-precision time ticker updating every second for smooth ticking countdowns
  const [currentTime, setCurrentTime] = useState(new Date());

  // Workspace active details drawer
  const [selectedWorkspaceSession, setSelectedWorkspaceSession] = useState<Session | null>(null);

  // Workspace controls & notes
  const [workspaceNotes, setWorkspaceNotes] = useState("");
  const [workspaceActiveTab, setWorkspaceActiveTab] = useState<"notes" | "review" | "chat">("notes");

  // Review & Rating Modal States
  const [activeReviewSession, setActiveReviewSession] = useState<Session | null>(null);
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState("");
  const [submittingReview, setSubmittingReview] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [taughtProperlyRating, setTaughtProperlyRating] = useState<"yes" | "partial" | "no">("yes");
  const [selectedFeedbackChips, setSelectedFeedbackChips] = useState<string[]>(["Clear Explanations", "Well Prepared"]);

  // Cancellation modal state
  const [cancellingSession, setCancellingSession] = useState<Session | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancellingLoading, setCancellingLoading] = useState(false);

  // Hardware Back button and Escape key close handler for Cancellation bottom sheet
  useEffect(() => {
    if (!cancellingSession) return;
    
    // Add dummy history entry to handle Back button
    window.history.pushState({ sheetOpen: true }, "");
    
    const handlePopState = (e: PopStateEvent) => {
      setCancellingSession(null);
      setCancelReason("");
    };
    
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setCancellingSession(null);
        setCancelReason("");
      }
    };
    
    window.addEventListener("popstate", handlePopState);
    window.addEventListener("keydown", handleKeyDown);
    
    return () => {
      window.removeEventListener("popstate", handlePopState);
      window.removeEventListener("keydown", handleKeyDown);
      if (window.history.state?.sheetOpen) {
        window.history.back();
      }
    };
  }, [cancellingSession]);

  // Rescheduling modal state
  const [reschedulingSession, setReschedulingSession] = useState<Session | null>(null);
  const [rescheduleDateTime, setRescheduleDateTime] = useState("");
  const [rescheduleLoading, setRescheduleLoading] = useState(false);
  const [rescheduleError, setRescheduleError] = useState("");
  const [otherUserProfile, setOtherUserProfile] = useState<UserProfile | null>(null);

  // Certificate & Fallback Post-Session Summary Modal State
  const [activeCertificate, setActiveCertificate] = useState<Session | null>(null);
  const [fallbackPostOutcome, setFallbackPostOutcome] = useState<PostSessionOutcomeMeta | null>(null);

  // Active WebRTC Realtime Media Live Swap Calling Session State
  const [activeLiveSwapSession, setActiveLiveSwapSession] = useState<{
    session: Session;
  } | null>(null);

  // Request Another Session State (Creates Brand New Session ID & Room)
  const [requestingAnotherSession, setRequestingAnotherSession] = useState<Session | null>(null);
  const [newSessionSkill, setNewSessionSkill] = useState("");
  const [newSessionTeachSkill, setNewSessionTeachSkill] = useState("");
  const [newSessionDateTime, setNewSessionDateTime] = useState("");
  const [newSessionDuration, setNewSessionDuration] = useState(30);
  const [newSessionNotes, setNewSessionNotes] = useState("");
  const [newSessionLoading, setNewSessionLoading] = useState(false);
  const [newSessionError, setNewSessionError] = useState("");
  const [newSessionSuccess, setNewSessionSuccess] = useState(false);

  // Handle requesting a new follow-up session with the partner
  const handleRequestAnotherSessionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requestingAnotherSession) return;

    const validation = validateSessionDateTime(newSessionDateTime, new Date());
    if (!validation.isValid || !validation.date) {
      setNewSessionError(validation.error || "Please select a future time.");
      return;
    }

    const selectedDate = validation.date;
    const isTeacher = requestingAnotherSession.teacherId === currentUserId;
    const partnerId = isTeacher 
      ? (requestingAnotherSession.learnerId || requestingAnotherSession.studentId)
      : requestingAnotherSession.teacherId;
    const partnerName = isTeacher
      ? (requestingAnotherSession.learnerName || requestingAnotherSession.studentName || profiles[partnerId || ""]?.fullName || "Partner")
      : (requestingAnotherSession.teacherName || profiles[partnerId || ""]?.fullName || "Partner");
    const myName = currentUserProfile?.fullName || auth.currentUser?.displayName || "Student";

    if (!partnerId) {
      setNewSessionError("Unable to identify partner for new session.");
      return;
    }

    setNewSessionLoading(true);
    setNewSessionError("");

    try {
      const duration = newSessionDuration || 30;
      const sessionEndTime = new Date(selectedDate.getTime() + duration * 60000);
      const meetingId = Math.random().toString(36).substring(2, 10).toUpperCase();

      const newSessionRef = doc(collection(db, "sessions"));
      const newSessionObj = {
        id: newSessionRef.id,
        sessionId: newSessionRef.id,
        callId: `call_${newSessionRef.id}`,
        createdBy: currentUserId,
        participantIds: [partnerId, currentUserId],
        teacherId: partnerId,
        studentId: currentUserId,
        learnerId: currentUserId,
        senderId: currentUserId,
        receiverId: partnerId,
        teacherName: partnerName,
        studentName: myName,
        learnerName: myName,
        skill: newSessionSkill || requestingAnotherSession.skill || requestingAnotherSession.skillName || "Skill Swap",
        skillName: newSessionSkill || requestingAnotherSession.skillName || requestingAnotherSession.skill || "Skill Swap",
        teachSkill: newSessionTeachSkill || requestingAnotherSession.teachSkill || "",
        duration,
        sessionType: requestingAnotherSession.sessionType || "1-on-1 Video",
        status: "Pending",
        scheduledTime: selectedDate,
        sessionEndTime,
        createdAt: new Date(),
        notes: newSessionNotes.trim() || "Follow-up skill swap session.",
        timezone: currentUserProfile?.timezone || "UTC (GMT +00:00)",
        meetingId,
      };

      await setDoc(newSessionRef, newSessionObj);

      // Send booking notification to partner
      try {
        await writeRateLimitedNotification({
          recipientId: partnerId,
          firestore: db,
          payload: {
            type: "booking",
            senderId: currentUserId,
            senderName: myName,
            senderPhoto: resolveUserAvatarUrl(currentUserProfile, { fallbackUser: auth.currentUser }),
            referenceId: newSessionRef.id,
            sessionId: newSessionRef.id,
            message: `requested another skill swap session! Topic: [${newSessionSkill || "Skill Swap"}]. Duration: ${duration}m`,
            read: false,
            createdAt: new Date(),
          },
        });
      } catch (notifErr) {
        console.warn("Could not write notification:", notifErr);
      }

      setNewSessionSuccess(true);
      setTimeout(() => {
        setRequestingAnotherSession(null);
        setNewSessionSuccess(false);
        setNewSessionDateTime("");
        setNewSessionNotes("");
        setActiveTab("pending");
      }, 1200);

    } catch (err: any) {
      console.error("Error creating new session request:", err);
      setNewSessionError(err.message || "Failed to schedule new session.");
    } finally {
      setNewSessionLoading(false);
    }
  };

  // Handle joining a Live Swap for an accepted/upcoming session
  const handleJoinLiveSwap = (session: Session) => {
    if (!session) return;

    // Strict access control: only participants of this Swap Session may join
    const isParticipant =
      session.teacherId === currentUserId ||
      session.learnerId === currentUserId ||
      session.studentId === currentUserId;

    if (!isParticipant) {
      setActionToast({
        message: "Only confirmed participants of this session can join the Live Swap.",
        type: "error",
      });
      return;
    }

    // State check: only accepted, confirmed, or upcoming sessions can start Live Swap
    if (session.status === "cancelled" || session.status === "rejected") {
      setActionToast({
        message: "Live Swap is not available for cancelled or declined sessions.",
        type: "info",
      });
      return;
    }

    if (session.status?.toLowerCase() === "completed") {
      setActionToast({
        message: "This Swap Session has already been marked as completed.",
        type: "info",
      });
      return;
    }

    console.log(`[WebRTC Live Swap] User "${currentUserProfile?.fullName || currentUserId}" joining Live Swap session "${session.id}"`);

    const isTeacher = session.teacherId === currentUserId;
    const partnerId = isTeacher
      ? (session.learnerId || session.studentId || (session as any).learnerUid || (session as any).studentUid)
      : (session.teacherId || (session as any).teacherUid);
    const partnerProfile = partnerId ? profiles[partnerId] : null;
    const partnerName = isTeacher
      ? (session.learnerName || session.studentName || partnerProfile?.fullName || "Swap Partner")
      : (session.teacherName || partnerProfile?.fullName || "Swap Partner");
    const partnerPhoto = resolveUserAvatarUrl(partnerProfile, {
      explicitSrc: isTeacher
        ? (session.learnerPhoto || (session as any).studentPhoto)
        : session.teacherPhoto,
    });

    const existingCallId = (session as any).currentCallId || undefined;
    const hasExistingCall = Boolean(existingCallId);

    if (onStartCall) {
      onStartCall({
        sessionId: session.id,
        partnerName,
        partnerPhoto,
        partnerUid: partnerId || "",
        skillName: session.skillName || session.skill || "Skill Swap",
        sessionDuration: session.duration || 30,
        scheduledTime: session.scheduledTime,
        sessionEndTime: session.sessionEndTime,
        isCaller: !hasExistingCall,
        incomingCallId: existingCallId,
        initialCallType: "video",
      });
      return;
    }

    setActiveLiveSwapSession({
      session,
    });
  };
  // Dual-timezone parsing helpers
  const parseTimezoneOffset = (tzString: string): number => {
    const match = tzString?.match(/GMT\s*([+-]\d{2}):(\d{2})/);
    if (match) {
      const sign = match[1][0] === '+' ? 1 : -1;
      const hours = parseInt(match[1].slice(1), 10);
      const minutes = parseInt(match[2], 10);
      return sign * (hours * 60 + minutes);
    }
    return 0; // Default to UTC
  };

  const formatInTimezone = (date: Date, tzString: string): string => {
    const offsetMinutes = parseTimezoneOffset(tzString || "UTC (GMT +00:00)");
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

  // Dynamic partner profile fetcher to cache user details (photos, bio, timezone)
  useEffect(() => {
    const missingIds = sessions
      .map(s => s.teacherId === currentUserId ? (s.learnerId || s.studentId) : s.teacherId)
      .filter(id => id && !profiles[id as string]);

    const uniqueMissing = Array.from(new Set(missingIds)) as string[];

    uniqueMissing.forEach(id => {
      fetchProfile(id as string);
    });
  }, [sessions, currentUserId, profiles, fetchProfile]);

  // Fetch other user profile when reschedule modal mounts
  useEffect(() => {
    if (reschedulingSession) {
      const otherId = reschedulingSession.teacherId === currentUserId 
        ? (reschedulingSession.learnerId || reschedulingSession.studentId) 
        : reschedulingSession.teacherId;
      if (otherId) {
        fetchProfile(otherId as string).then((p) => {
          if (p) setOtherUserProfile(p);
        });
      }
    } else {
      setOtherUserProfile(null);
    }
  }, [reschedulingSession, currentUserId, fetchProfile]);

  // Coarse status ticker (30s) gated on active tab/foreground + exact boundary wakeups; live per-second display is isolated in SessionCountdownText
  useEffect(() => {
    if (!isTabActive) return;
    setCurrentTime(new Date());

    const nowMs = Date.now();
    let hasUpcoming = false;
    let soonestBoundaryMs: number | null = null;

    for (const s of sessions) {
      if (s.sessionEnded || s.isEnded || s.meetingEnded) continue;
      const normalized = getNormalizedStatus(s.status, s);
      if (normalized !== "upcoming") continue;
      hasUpcoming = true;
      const schedMs = s.scheduledTime?.seconds
        ? s.scheduledTime.seconds * 1000
        : new Date(s.scheduledTime).getTime();
      if (!isNaN(schedMs)) {
        const untilStart = schedMs - nowMs;
        if (untilStart > 0 && untilStart <= 30000) {
          soonestBoundaryMs = soonestBoundaryMs === null ? untilStart : Math.min(soonestBoundaryMs, untilStart);
        }
        const untilStartingSoon = untilStart - 15 * 60000;
        if (untilStartingSoon > 0 && untilStartingSoon <= 30000) {
          soonestBoundaryMs = soonestBoundaryMs === null ? untilStartingSoon : Math.min(soonestBoundaryMs, untilStartingSoon);
        }
      }
    }

    if (!hasUpcoming) return;

    const ticker = setInterval(() => {
      setCurrentTime(new Date());
    }, 30000);

    const boundaryTimer =
      soonestBoundaryMs !== null
        ? setTimeout(() => setCurrentTime(new Date()), soonestBoundaryMs + 50)
        : null;

    return () => {
      clearInterval(ticker);
      if (boundaryTimer) clearTimeout(boundaryTimer);
    };
  }, [sessions, isTabActive]);

  // Automatic expiration cleanup: if an upcoming session exceeds scheduled duration, mark ended in Firestore
  useEffect(() => {
    const now = new Date();
    sessions.forEach((s) => {
      const normalized = getNormalizedStatus(s.status, s);
      if (normalized === "upcoming" && s.sessionEnded !== true && s.isEnded !== true && s.meetingEnded !== true) {
        const scheduledDate = s.scheduledTime?.seconds 
          ? new Date(s.scheduledTime.seconds * 1000) 
          : new Date(s.scheduledTime);
        const duration = s.duration || 60;
        const endTime = s.sessionEndTime?.seconds 
          ? new Date(s.sessionEndTime.seconds * 1000) 
          : (s.sessionEndTime ? new Date(s.sessionEndTime) : new Date(scheduledDate.getTime() + duration * 60000));
        
        if (now.getTime() >= endTime.getTime()) {
          const sessionRef = doc(db, "sessions", s.id);
          updateDoc(sessionRef, {
            status: "completed",
            sessionEnded: true,
            isEnded: true,
            meetingEnded: true,
            actualEndTime: new Date(),
            completedAt: new Date()
          }).catch((err) => {
            logWarn("session.autoComplete.write", err);
          });
        }
      }
    });
  }, [sessions]);

  // High fidelity sub-state resolver for Upcoming/Accepted lifecycle
  const getSessionSubState = computeSessionSubState;

  const getCountdownText = (scheduledTime: any, now: Date) => {
    return formatSessionCountdown(scheduledTime, now);
  };

  // Status handlers
  const handleUpdateStatus = async (sessionId: string, newStatus: "accepted" | "completed") => {
    try {
      if (newStatus === "completed") {
        await completeSessionWithServerRewards(sessionId);
        return;
      }

      await acceptSessionAuthoritative(sessionId);
      const sessionRef = doc(db, "sessions", sessionId);
      const sessionSnap = await getDoc(sessionRef);
      if (sessionSnap.exists()) {
        const sData = sessionSnap.data() as Session;
        const studentId = sData.learnerId || sData.studentId;

        if (newStatus === "accepted") {
          try {
            await getOrCreateConversation(
              sData.teacherId,
              studentId,
              "✦ Swap Session accepted! Let's coordinate here. ✦",
              undefined,
              { createIfMissing: true }
            );
          } catch (e) {
            console.warn("Could not create/get canonical conversation on accept:", e);
          }

          await writeRateLimitedNotification({
            recipientId: studentId,
            firestore: db,
            payload: {
              type: "booking",
              senderId: currentUserId,
              senderName: sData.teacherName,
              senderPhoto: resolveUserAvatarUrl(currentUserProfile, { fallbackUser: auth.currentUser }),
              referenceId: sessionId,
              sessionId,
              message: `accepted your booking request for [${sData.skillName || sData.skill}]! Realtime HD room and chat channel generated.`,
              read: false,
              createdAt: new Date(),
            },
          }).catch((notifErr) => {
            console.warn("Could not write notification:", notifErr);
          });
        }
      }
    } catch (err) {
      console.error("Error updating status:", err);
    }
  };

  const handleCancelSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancellingSession) return;

    const isSender = cancellingSession.senderId === currentUserId || cancellingSession.studentId === currentUserId || cancellingSession.learnerId === currentUserId;
    const finalReason = cancelReason.trim() || (isSender ? "Cancelled by requester" : "No reason provided");

    setCancellingLoading(true);
    try {
      const sessionRef = doc(db, "sessions", cancellingSession.id);
      const isTeacher = cancellingSession.teacherId === currentUserId;
      const otherId = isTeacher ? (cancellingSession.learnerId || cancellingSession.studentId) : cancellingSession.teacherId;
      const dbStatus = cancellingSession.status === "requested" || cancellingSession.status === "Pending" ? "Rejected" : "Cancelled";

      await updateDoc(sessionRef, {
        status: dbStatus,
        cancelReason: finalReason,
        cancelledBy: currentUserId
      });

      if (otherId) {
        await writeRateLimitedNotification({
          recipientId: otherId,
          firestore: db,
          payload: {
            type: "booking",
            senderId: currentUserId,
            senderName: isTeacher ? cancellingSession.teacherName : (cancellingSession.learnerName || cancellingSession.studentName),
            senderPhoto: resolveUserAvatarUrl(currentUserProfile, { fallbackUser: auth.currentUser }),
            referenceId: cancellingSession.id,
            sessionId: cancellingSession.id,
            message: `${dbStatus === "Rejected" ? "declined" : "cancelled"} the [${cancellingSession.skillName || cancellingSession.skill}] exchange session. Reason: "${finalReason}"`,
            read: false,
            createdAt: new Date(),
          },
        }).catch((notifErr) => {
          console.warn("Could not write notification:", notifErr);
        });
      }

      setCancellingSession(null);
      setCancelReason("");
    } catch (err) {
      console.error("Error rejecting/cancelling session:", err);
    } finally {
      setCancellingLoading(false);
    }
  };

  const handleRescheduleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reschedulingSession || !rescheduleDateTime) {
      setRescheduleError("Please select a date and time for the session.");
      return;
    }

    const roundedDateTimeStr = roundToNearest15(rescheduleDateTime, true);
    setRescheduleDateTime(roundedDateTimeStr);

    const validation = validateSessionDateTime(roundedDateTimeStr, new Date());
    if (!validation.isValid || !validation.date) {
      setRescheduleError(validation.error || "Please select a future time.");
      return;
    }

    const selectedDate = validation.date;

    setRescheduleLoading(true);
    setRescheduleError("");

    try {
      const sessionRef = doc(db, "sessions", reschedulingSession.id);
      
      await updateDoc(sessionRef, {
        scheduledTime: selectedDate,
        status: "Pending"
      });

      const isTeacher = reschedulingSession.teacherId === currentUserId;
      const otherId = isTeacher ? (reschedulingSession.learnerId || reschedulingSession.studentId) : reschedulingSession.teacherId;

      if (otherId) {
        await writeRateLimitedNotification({
          recipientId: otherId,
          firestore: db,
          payload: {
            type: "booking",
            senderId: currentUserId,
            senderName: isTeacher ? reschedulingSession.teacherName : (reschedulingSession.learnerName || reschedulingSession.studentName),
            senderPhoto: resolveUserAvatarUrl(currentUserProfile, { fallbackUser: auth.currentUser }),
            referenceId: reschedulingSession.id,
            sessionId: reschedulingSession.id,
            message: `rescheduled the [${reschedulingSession.skillName || reschedulingSession.skill}] session to ${selectedDate.toLocaleString()}. Status reset to Pending.`,
            read: false,
            createdAt: new Date(),
          },
        }).catch((notifErr) => {
          console.warn("Could not write notification:", notifErr);
        });
      }

      setReschedulingSession(null);
      setRescheduleDateTime("");
    } catch (err) {
      console.error("Error rescheduling:", err);
      setRescheduleError("Failed to update schedule. Try again.");
    } finally {
      setRescheduleLoading(false);
    }
  };

  const handleSubmitReview = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const sessionToReview = activeReviewSession || selectedWorkspaceSession;
    if (!sessionToReview) return;
    setReviewError("");

    if (!comment.trim()) {
      setReviewError("Please provide written feedback.");
      return;
    }

    setSubmittingReview(true);
    try {
      await submitSessionReviewWithServerRewards({
        sessionId: sessionToReview.id,
        rating,
        comment: comment.trim(),
        taughtProperly: taughtProperlyRating,
        feedbackChips: selectedFeedbackChips,
      });

      setActiveReviewSession(null);
      setComment("");
      setRating(5);
      
      // Auto close workspace or sync states
      if (selectedWorkspaceSession?.id === sessionToReview.id) {
        setSelectedWorkspaceSession(null);
      }
    } catch (err: any) {
      console.error("Error submitting review:", err);
      setReviewError(err?.message || "Failed to lock review ledger.");
    } finally {
      setSubmittingReview(false);
    }
  };

  // Filter list by selected timeframe + active status tab
  const filteredSessions = dateFilteredSessions.filter(
    (s) => getNormalizedStatus(s.status, s) === activeTab
  );

  // Truly Live in-progress sessions (active participants or flagged isLive)
  const liveSessionsCount = React.useMemo(() => {
    return sessions.filter((s) => {
      const normalized = getNormalizedStatus(s.status, s);
      if (normalized === "completed" || normalized === "cancelled" || normalized === "deleted") return false;
      if (s.sessionEnded === true || s.isEnded === true || s.meetingEnded === true) return false;
      return s.isLive === true || (Array.isArray(s.liveParticipants) && s.liveParticipants.length > 0);
    }).length;
  }, [sessions]);

  // Active reminder & live call banners (non-completed, non-ended, non-dismissed)
  const activeAlerts = React.useMemo(() => {
    return sessions
      .filter((s) => {
        // Exclude if explicitly dismissed by user in this session/browser
        if (dismissedAlerts[s.id]) return false;

        const normalized = getNormalizedStatus(s.status, s);
        if (normalized !== "upcoming" && s.status !== "accepted") return false;
        if (
          s.sessionEnded === true ||
          s.isEnded === true ||
          s.meetingEnded === true ||
          (s.status || "").toLowerCase() === "completed" ||
          s.status === "deleted" ||
          s.deletedAt
        ) {
          return false;
        }
        return true;
      })
      .map((s) => {
        const schedTime = s.scheduledTime?.seconds ? s.scheduledTime.seconds * 1000 : new Date(s.scheduledTime).getTime();
        const diffMs = schedTime - currentTime.getTime();
        const diffMins = Math.floor(diffMs / 60000);
        const otherName = s.teacherId === currentUserId ? (s.learnerName || s.studentName) : s.teacherName;
        const isLiveRoom = s.isLive === true || (Array.isArray(s.liveParticipants) && s.liveParticipants.length > 0);
        const duration = s.duration || 60;
        const isTimeWindow = diffMins <= 15 && diffMins >= -duration;

        return { 
          session: s, 
          diffMins, 
          otherName: otherName || "Swap Partner",
          isLiveRoom,
          duration,
          isStartingSoon: diffMins > 0 && diffMins <= 15,
          isTimeWindow
        };
      })
      .filter((alert) => {
        // Render if actively live room OR starting soon / within scheduled active window
        return alert.isLiveRoom || alert.isTimeWindow;
      });
  }, [sessions, dismissedAlerts, currentTime, currentUserId]);

  return (
    <div className="flex flex-col min-h-full swapskill-ambient-canvas text-[#15202E] font-sans pb-28 relative w-full overflow-x-clip">
      
      {/* Compact Sticky Header */}
      <header
        className="px-4 sm:px-6 lg:px-8 pb-3.5 border-b border-[#E2E8F0] bg-[#F7F9FC]/85 backdrop-blur-md sticky top-0 z-30 w-full"
        style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 14px)" }}
      >
        <div className="max-w-6xl mx-auto w-full flex items-center justify-between gap-3">
          <div className="flex items-baseline gap-2.5 min-w-0">
            <h1 className="type-page text-[#15202E] whitespace-nowrap">
              Sessions
            </h1>
            <span className="text-[13px] font-medium text-[#526275] tabular-nums whitespace-nowrap">
              {dateFilteredSessions.length} {DATE_RANGE_SHORT[dateRange]}
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {liveSessionsCount > 0 ? (
              <span className="hidden xs:inline-flex text-[12px] font-semibold text-[#15202E] bg-[#EBF1F8] border border-[#E2E8F0] px-2.5 py-1 rounded-lg tabular-nums whitespace-nowrap items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[#1B4370]" />
                <span>{liveSessionsCount} live</span>
              </span>
            ) : upcomingCount > 0 && dateRange === "lifetime" ? (
              <span className="hidden sm:inline text-[12.5px] font-medium text-[#526275] tabular-nums whitespace-nowrap">
                {upcomingCount} upcoming
              </span>
            ) : null}

            {/* Date Range Filter Selector (0 extra quota) */}
            <div className="relative" ref={dateDropdownRef}>
              <button
                id="sessions-date-filter-btn"
                type="button"
                aria-haspopup="listbox"
                aria-expanded={isDateDropdownOpen}
                onClick={() => setIsDateDropdownOpen((prev) => !prev)}
                className={`h-9 px-3 rounded-xl border text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition cursor-pointer active:scale-[0.98] whitespace-nowrap shadow-2xs ${
                  dateRange !== "lifetime"
                    ? "bg-[#EBF1F8] border-[#CBD5E1] text-[#15202E]"
                    : "bg-[#FFFFFF] border-[#CBD5E1] hover:bg-[#EBF1F8] hover:border-[#CBD5E1] text-[#15202E]"
                }`}
              >
                <Calendar
                  className={`w-3.5 h-3.5 shrink-0 ${
                    dateRange !== "lifetime" ? "text-[#15202E]" : "text-[#526275]"
                  }`}
                  strokeWidth={2}
                />
                <span>{DATE_RANGE_LABELS[dateRange]}</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
                    isDateDropdownOpen ? "rotate-180" : ""
                  } ${dateRange !== "lifetime" ? "text-[#15202E]" : "text-[#526275]"}`}
                />
              </button>

              {isDateDropdownOpen && (
                <div
                  role="listbox"
                  aria-label="Filter sessions by date range"
                  className="absolute right-0 mt-1.5 w-44 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] shadow-[0_14px_34px_rgba(27,67,112,0.12)] py-1.5 z-50 animate-fade-in"
                >
                  {(["today", "week", "month", "lifetime"] as DateRangeFilter[]).map((opt) => {
                    const selected = dateRange === opt;
                    const count = dateCounts[opt];
                    return (
                      <button
                        key={opt}
                        id={`sessions-date-opt-${opt}`}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          setDateRange(opt);
                          setIsDateDropdownOpen(false);
                        }}
                        className={`w-full px-3.5 py-2 text-left text-[12.5px] flex items-center justify-between gap-2 transition cursor-pointer ${
                          selected
                            ? "bg-[#EBF1F8] text-[#15202E] font-semibold"
                            : "text-[#526275] hover:bg-[#EBF1F8] hover:text-[#15202E] font-medium"
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span className="w-3.5 flex items-center justify-center shrink-0">
                            {selected && <Check className="w-3.5 h-3.5 text-[#15202E]" strokeWidth={2.4} />}
                          </span>
                          <span className="truncate">{DATE_RANGE_LABELS[opt]}</span>
                        </span>
                        <span className={`text-[11px] tabular-nums shrink-0 ${selected ? "text-[#15202E]" : "text-[#7B8A9C]"}`}>
                          {count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-4 flex-1 flex flex-col">
        
        {/* Active / Starting Soon Alerts Banner */}
        <AnimatePresence initial={false}>
          {activeAlerts.length > 0 && (
            <motion.div 
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              className="flex flex-col gap-2.5 mb-4 overflow-hidden"
            >
              {activeAlerts.map(({ session, diffMins, otherName, isLiveRoom, isStartingSoon, duration }) => {
                return (
                  <motion.div 
                    layout
                    initial={{ opacity: 0, y: -6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, height: 0, marginBottom: 0, scale: 0.95, transition: { duration: 0.2 } }}
                    key={session.id}
                    className={`p-3.5 sm:p-4 rounded-2xl border transition-all duration-200 relative flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#FFFFFF] shadow-[0_2px_10px_rgba(27,67,112,0.04)] ${
                      isLiveRoom 
                        ? "border-[#1B4370]/45 ring-1 ring-[#1B4370]/12"
                        : isStartingSoon
                        ? "border-[#1B4370]/35 ring-1 ring-[#1B4370]/10"
                        : "border-[#CBD5E1]"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 pr-6 sm:pr-0">
                      <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                        isLiveRoom 
                          ? "bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0]" 
                          : isStartingSoon
                          ? "bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0]"
                          : "bg-[#1B4370] text-white"
                      }`}>
                        {isLiveRoom ? (
                          <Video className="w-4 h-4" />
                        ) : (
                          <Clock className="w-4 h-4" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-[12px] text-[#526275]">
                          <span className={`font-semibold ${isLiveRoom ? "text-[#15202E]" : isStartingSoon ? "text-[#15202E]" : "text-[#526275]"}`}>
                            {isLiveRoom ? "Live now" : isStartingSoon ? `Starts in ${diffMins}m` : "Scheduled"}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-[#15202E] truncate">{otherName}</span>
                        </div>
                        <p className="text-[13px] text-[#526275] truncate mt-0.5 tabular-nums">
                          {session.skillName || session.skill} · {duration}m
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-1.5 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-[#E2E8F0]">
                      <div className="flex items-center gap-1.5">
                        <button
                          id={`alert-join-live-swap-btn-${session.id}`}
                          type="button"
                          onClick={() => handleJoinLiveSwap(session)}
                          className="ss-btn ss-btn-primary ss-btn-sm whitespace-nowrap"
                          title="Join Live Video/Audio Call"
                        >
                          <Video className="w-3.5 h-3.5 text-white" />
                          <span>{isLiveRoom ? "Join Live" : "Open Call"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedWorkspaceSession(session)}
                          className="ss-btn ss-btn-secondary ss-btn-sm whitespace-nowrap"
                          title="View Session Workspace"
                        >
                          <FileText className="w-3.5 h-3.5 text-[#526275]" />
                          <span>Workspace</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => handleQuickCompleteAlert(session, e)}
                          className="ss-btn ss-btn-secondary ss-btn-sm hover:!bg-[#EBF1F8] hover:!text-[#15202E] hover:!border-[#E2E8F0] whitespace-nowrap"
                          title="Mark Session as Completed"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span className="hidden xs:inline">Done</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => handleDismissAlert(session.id, e)}
                        className="ss-btn ss-btn-tertiary ss-btn-icon-sm"
                        title="Dismiss notification"
                        aria-label="Dismiss active session notification"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </motion.div>
                );
              })}
            </motion.div>
          )}
        </AnimatePresence>

        {/* One-Tap Segmented Status Tabs (Instant Switch, Zero Extra Dropdown Taps) */}
        <div className="mb-4 w-full" ref={filterDropdownRef}>
          <div
            role="tablist"
            aria-label="Session categories"
            className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] w-full max-w-xl"
          >
            {([
              { id: "pending", label: "Requested", count: pendingCount },
              { id: "upcoming", label: "Upcoming", count: upcomingCount },
              { id: "completed", label: "Completed", count: completedCount },
              { id: "cancelled", label: "Cancelled", count: cancelledCount }
            ] as const).map((tab) => {
              const isSelected = activeTab === tab.id;
              const showDot =
                (tab.id === "upcoming" && hasUnseenUpcoming && activeTab !== "upcoming") ||
                (tab.id === "cancelled" && hasUnseenCancelled && activeTab !== "cancelled");

              return (
                <button
                  key={tab.id}
                  id={`session-filter-option-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => handleSelectTab(tab.id)}
                  className={`relative h-9 px-1.5 sm:px-3 rounded-lg text-[11.5px] sm:text-[12.5px] flex items-center justify-center gap-1 cursor-pointer select-none whitespace-nowrap transition ${
                    isSelected
                      ? "bg-[#FFFFFF] text-[#15202E] font-semibold shadow-2xs"
                      : "text-[#526275] font-medium hover:text-[#15202E]"
                  }`}
                >
                  <span className="truncate">{tab.label}</span>
                  {tab.count > 0 && (
                    <span className={`tabular-nums text-[10.5px] ${isSelected ? "text-[#15202E] font-semibold" : "text-[#7B8A9C]"}`}>
                      {tab.count}
                    </span>
                  )}
                  {showDot && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[#A88348] shrink-0" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Action Toast Feedback */}
        <AnimatePresence>
          {deleteSessionToast && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="mb-4 p-3.5 rounded-2xl bg-[#1B4370] text-white text-xs flex items-center justify-between border border-[#1B4370] shadow-md"
            >
              <div className="flex items-center gap-2">
                <CheckCircle className="w-4 h-4 text-[#8FA882]" />
                <span className="font-medium">{deleteSessionToast}</span>
              </div>
              <span className="text-[11px] text-[#CBD5E1] font-medium">30-day archive</span>
            </motion.div>
          )}
        </AnimatePresence>

        {/* List Content */}
        <LoadingTransition isLoading={loading} type="sessions" count={2}>
          {filteredSessions.length === 0 ? (
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl flex flex-col items-center justify-center text-center py-14 px-6 mt-1 gap-3 shadow-[0_2px_10px_rgba(27,67,112,0.03)]"
            >
              <div className="w-12 h-12 rounded-2xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center text-[#15202E]">
                <Calendar className="w-5 h-5" strokeWidth={1.8} />
              </div>
              <div className="max-w-xs">
                <h3 className="font-display text-[15px] font-semibold text-[#15202E]">
                  {dateRange !== "lifetime"
                    ? `No ${TAB_LABELS[activeTab].toLowerCase()} sessions ${DATE_RANGE_SHORT[dateRange]}`
                    : activeTab === "pending"
                    ? "No pending requests"
                    : activeTab === "upcoming"
                    ? "No upcoming sessions"
                    : activeTab === "completed"
                    ? "No completed sessions yet"
                    : "No cancelled sessions"}
                </h3>
                <p className="text-[#526275] text-[13px] mt-1 leading-relaxed">
                  {dateRange !== "lifetime"
                    ? `Try switching to All Time to see sessions outside ${DATE_RANGE_LABELS[dateRange].toLowerCase()}.`
                    : activeTab === "pending"
                    ? "Incoming and outgoing skill swap requests will show up here."
                    : activeTab === "upcoming"
                    ? "Confirmed sessions with dates and call links will appear here."
                    : activeTab === "completed"
                    ? "Finished exchanges, peer reviews, and certificates are stored here."
                    : "Declined or cancelled session requests are archived here."}
                </p>
                {dateRange !== "lifetime" && (
                  <button
                    type="button"
                    onClick={() => setDateRange("lifetime")}
                    className="mt-3.5 ss-btn ss-btn-secondary ss-btn-sm"
                  >
                    Show All Time
                  </button>
                )}
              </div>
            </motion.div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 pb-8">
              {filteredSessions.map((session) => {
                const isTeacher = session.teacherId === currentUserId;
                const partnerId = isTeacher ? (session.learnerId || session.studentId) : session.teacherId;
                const partnerProfile = partnerId ? profiles[partnerId] : null;

                const scheduledDate = session.scheduledTime?.seconds 
                  ? new Date(session.scheduledTime.seconds * 1000) 
                  : new Date(session.scheduledTime);
                
                const formattedDate = scheduledDate.toLocaleDateString([], {
                  weekday: "short",
                  month: "short",
                  day: "numeric"
                });

                const formattedTime = scheduledDate.toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit"
                });

                const otherName = isTeacher ? (session.learnerName || session.studentName) : session.teacherName;
                const subState = getSessionSubState(session, currentTime);

                const isSender = session.senderId === currentUserId || session.studentId === currentUserId || session.learnerId === currentUserId;
                const isReceiver = session.receiverId === currentUserId || (!isSender && session.teacherId === currentUserId);
                const normalizedStatus = getNormalizedStatus(session.status);

                let statusLabel = "";
                let statusTextClass = "text-[#526275]";

                if (normalizedStatus === "pending") {
                  if (isReceiver) {
                    statusLabel = "Action required";
                    statusTextClass = "text-[#15202E] font-semibold";
                  } else {
                    statusLabel = "Awaiting reply";
                    statusTextClass = "text-[#8C6D3A] font-medium";
                  }
                } else if (normalizedStatus === "upcoming") {
                  if (subState.isMissed) {
                    statusLabel = "Missed";
                    statusTextClass = "text-[#B43C3A] font-semibold";
                  } else if (subState.status === "live") {
                    statusLabel = subState.isPaused ? "Paused · Rejoin" : "Live now";
                    statusTextClass = subState.isPaused ? "text-[#15202E] font-semibold" : "text-[#15202E] font-semibold";
                  } else if (subState.status === "starting_soon") {
                    statusLabel = "Starting soon";
                    statusTextClass = "text-[#15202E] font-semibold";
                  } else {
                    statusLabel = "Upcoming";
                    statusTextClass = "text-[#15202E] font-medium";
                  }
                } else if (normalizedStatus === "completed") {
                  statusLabel = "Completed";
                  statusTextClass = "text-[#15202E] font-medium";
                } else {
                  statusLabel = "Cancelled";
                  statusTextClass = "text-[#7B8A9C] font-medium";
                }

                return (
                  <article
                    id={`session-card-${session.id}`}
                    key={session.id}
                    className="p-4 sm:p-5 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] hover:border-[#CBD5E1] transition-all duration-150 w-full flex flex-col gap-3.5 shadow-[0_2px_10px_rgba(27,67,112,0.03)] hover:shadow-[0_12px_28px_-12px_rgba(27,67,112,0.12)]"
                  >
                    {/* Top Row: Partner Info & Quiet Unboxed Status */}
                    <div className="flex items-center justify-between gap-3 w-full">
                      <div className="flex items-center gap-3 min-w-0">
                        <UserAvatar
                          user={partnerProfile}
                          userId={partnerId}
                          src={isTeacher ? (session.learnerPhoto || session.studentPhoto) : session.teacherPhoto}
                          name={otherName}
                          className="w-11 h-11 border border-[#E2E8F0] shrink-0 select-none"
                        />
                        <div className="min-w-0">
                          <span className="text-[14.5px] font-semibold text-[#15202E] truncate block leading-snug">
                            {otherName}
                          </span>
                          <span className="text-[12px] text-[#526275] flex items-center gap-1.5 mt-0.5 truncate">
                            <span className={isTeacher ? "text-[#8C6D3A] font-medium" : "text-[#15202E] font-medium"}>{isTeacher ? "Learner" : "Mentor"}</span>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#526275] truncate">{session.sessionType || "Video Call"}</span>
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className={`text-[12px] whitespace-nowrap flex items-center gap-1.5 ${statusTextClass}`}>
                          {subState.status === "live" && (
                            <span className={`w-1.5 h-1.5 rounded-full ${subState.isPaused ? "bg-[#7B8A9C]" : "bg-[#1B4370]"}`} />
                          )}
                          {statusLabel}
                        </span>
                        {subState.status !== "live" && (
                          <button
                            id={`delete-session-btn-${session.id}`}
                            type="button"
                            onClick={(e) => handleRequestDelete(session, e)}
                            className="ss-btn ss-btn-tertiary ss-btn-icon-sm hover:!bg-[#FBF3F2] hover:!text-[#B43C3A]"
                            title="Move session to Recently Deleted"
                            aria-label="Delete session"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Topic & Clean Inline Schedule Meta */}
                    <div className="flex flex-col gap-1.5">
                      <h3 className="type-card-title text-[#15202E]">
                        {session.skillName || session.skill}
                      </h3>
                      <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-[12.5px] text-[#526275] tabular-nums">
                        <span className="inline-flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 text-[#15202E] shrink-0" />
                          <span>{formattedDate}</span>
                        </span>
                        <span aria-hidden="true" className="text-[#7B8A9C]">·</span>
                        <span>{formattedTime}</span>
                        <span aria-hidden="true" className="text-[#7B8A9C]">·</span>
                        <span className="text-[#526275]">{session.duration || 60}m</span>
                      </div>
                    </div>

                    {/* Live Progress / Countdown Notice */}
                    {activeTab === "upcoming" && subState.status === "live" && (
                      <div className="flex items-center justify-between text-[12px] bg-[#1B4370] text-white px-3.5 py-2 rounded-xl border border-[#1B4370]">
                        <span className="text-white font-semibold flex items-center gap-1.5">
                          <span className={`w-1.5 h-1.5 rounded-full ${subState.isPaused ? "bg-[#CBD5E1]" : "bg-[#8FA882]"}`} />
                          {subState.isPaused ? "Session paused · Room ready" : "Session is live"}
                        </span>
                        <span className="font-mono text-[11.5px] text-[#E5C992] font-semibold tabular-nums">
                          <SessionCountdownText session={session} isTabActive={isTabActive} fallbackText={subState.countdownText} />
                        </span>
                      </div>
                    )}

                    {activeTab === "upcoming" && subState.status === "starting_soon" && (
                      <div className="flex items-center justify-between text-[12px] bg-[#EBF1F8] border border-[#E2E8F0] px-3.5 py-2 rounded-xl">
                        <span className="text-[#15202E] font-semibold">Starting soon</span>
                        <span className="font-semibold text-[#15202E] tabular-nums">
                          <SessionCountdownText session={session} isTabActive={isTabActive} fallbackText={subState.countdownText} />
                        </span>
                      </div>
                    )}

                    {activeTab === "upcoming" && subState.status === "upcoming" && (
                      <div className="flex items-center justify-between text-[12px] text-[#526275] px-1">
                        <span>Starts in</span>
                        <span className="font-semibold text-[#15202E] tabular-nums">
                          <SessionCountdownText session={session} isTabActive={isTabActive} fallbackText={subState.countdownText} />
                        </span>
                      </div>
                    )}

                    {activeTab === "upcoming" && subState.isMissed && (
                      <div className="flex items-center justify-between text-[12px] bg-[#FBF3F2] border border-[#EED6D5] px-3.5 py-2 rounded-xl">
                        <span className="text-[#B43C3A] font-medium flex items-center gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          Scheduled window passed
                        </span>
                      </div>
                    )}

                    {/* Notes snippet if present */}
                    {session.notes && (
                      <p className="text-[12.5px] text-[#526275] line-clamp-2 leading-relaxed">
                        "{session.notes}"
                      </p>
                    )}

                    {/* Clean Two-Column Exchange Strip */}
                    <div className="px-3.5 py-2.5 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
                      <div className="min-w-0">
                        <span className="block text-[11px] font-semibold text-[#15202E]">
                          Partner teaches
                        </span>
                        <span className="block text-[13px] font-semibold text-[#15202E] truncate mt-0.5">
                          {session.skillName || session.skill || "Main Skill"}
                        </span>
                      </div>

                      <div className="w-7 h-7 rounded-full bg-white border border-[#CBD5E1] flex items-center justify-center shrink-0 shadow-2xs">
                        <ArrowLeftRight className="w-3.5 h-3.5 text-[#15202E]" />
                      </div>

                      <div className="min-w-0 text-right">
                        <span className="block text-[11px] font-semibold text-[#8C6D3A]">
                          You teach
                        </span>
                        <span className="block text-[13px] font-semibold text-[#15202E] truncate mt-0.5">
                          {session.teachSkill || "Exchange Skill"}
                        </span>
                      </div>
                    </div>

                    {/* Action Buttons Row */}
                    <div className="pt-0.5 mt-auto flex items-center gap-2 w-full">
                      
                      {/* PENDING TAB ACTIONS */}
                      {(activeTab === "pending" || normalizedStatus === "pending") && (
                        <div className="grid grid-cols-2 gap-2 w-full">
                          {isReceiver ? (
                            <>
                              <button
                                id={`accept-session-btn-${session.id}`}
                                type="button"
                                onClick={() => handleUpdateStatus(session.id, "accepted")}
                                className="ss-btn ss-btn-primary ss-btn-md whitespace-nowrap"
                              >
                                <Check className="w-3.5 h-3.5 text-white" />
                                <span>Accept</span>
                              </button>
                              <button
                                id={`decline-session-btn-${session.id}`}
                                type="button"
                                onClick={() => setCancellingSession(session)}
                                className="ss-btn ss-btn-secondary ss-btn-md whitespace-nowrap"
                              >
                                Decline
                              </button>
                            </>
                          ) : isSender ? (
                            <button
                              id={`cancel-session-btn-${session.id}`}
                              type="button"
                              onClick={() => setCancellingSession(session)}
                              className="col-span-2 ss-btn ss-btn-secondary ss-btn-md whitespace-nowrap"
                            >
                              Cancel Request
                            </button>
                          ) : null}
                        </div>
                      )}

                      {/* UPCOMING TAB ACTIONS */}
                      {activeTab === "upcoming" && (
                        <div className="w-full flex items-center gap-2">
                          {subState.isMissed ? (
                            <div className="grid grid-cols-2 gap-2 w-full">
                              <button
                                id={`request-again-btn-${session.id}`}
                                type="button"
                                onClick={() => {
                                  setRequestingAnotherSession(session);
                                  setNewSessionSkill(session.skillName || session.skill || "");
                                  setNewSessionTeachSkill(session.teachSkill || "");
                                  setNewSessionDuration(session.duration || 60);
                                }}
                                className="ss-btn ss-btn-primary ss-btn-md whitespace-nowrap"
                              >
                                <RefreshCw className="w-3.5 h-3.5 text-white" />
                                <span>Request Again</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setReschedulingSession(session)}
                                className="ss-btn ss-btn-secondary ss-btn-md whitespace-nowrap"
                              >
                                Reschedule
                              </button>
                            </div>
                          ) : subState.status === "ended" || session.sessionEnded === true || session.isEnded === true || session.meetingEnded === true ? (
                            <div className="grid grid-cols-2 gap-2 w-full">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedWorkspaceSession(session);
                                  setWorkspaceActiveTab("review");
                                }}
                                className="ss-btn ss-btn-secondary ss-btn-md whitespace-nowrap"
                              >
                                <Star className="w-3.5 h-3.5 text-[#A88348] fill-[#A88348]" />
                                <span>Rate</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedWorkspaceSession(session);
                                  setWorkspaceActiveTab("review");
                                }}
                                className="ss-btn ss-btn-primary ss-btn-md whitespace-nowrap"
                              >
                                <CheckCircle className="w-3.5 h-3.5 text-white" />
                                <span>Complete</span>
                              </button>
                            </div>
                          ) : subState.status === "live" ? (
                            <div className="grid grid-cols-3 gap-2 w-full">
                              <button
                                id={`join-live-swap-btn-${session.id}`}
                                type="button"
                                onClick={() => handleJoinLiveSwap(session)}
                                className="col-span-2 ss-btn ss-btn-primary ss-btn-md whitespace-nowrap"
                                title="Join Live Video/Audio Swap"
                              >
                                <Video className="w-4 h-4 text-white" />
                                <span>{subState.isPaused ? "Rejoin Live" : "Join Live"}</span>
                              </button>
                              <button
                                id={`workspace-btn-${session.id}`}
                                type="button"
                                onClick={() => setSelectedWorkspaceSession(session)}
                                className="col-span-1 ss-btn ss-btn-secondary ss-btn-md !px-2 whitespace-nowrap"
                                title="Open Workspace"
                              >
                                <span>Workspace</span>
                              </button>
                            </div>
                          ) : (
                            <div className="grid grid-cols-2 gap-2 w-full">
                              <button
                                id={`workspace-btn-${session.id}`}
                                type="button"
                                onClick={() => setSelectedWorkspaceSession(session)}
                                className="ss-btn ss-btn-secondary ss-btn-md whitespace-nowrap"
                                title="Open Workspace"
                              >
                                <span>Workspace</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setReschedulingSession(session)}
                                className="ss-btn ss-btn-secondary ss-btn-md whitespace-nowrap"
                                title="Reschedule"
                              >
                                Reschedule
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {/* COMPLETED TAB ACTIONS */}
                      {activeTab === "completed" && (
                        <div className="grid grid-cols-3 gap-2 w-full">
                          <button
                            id={`request-another-session-btn-${session.id}`}
                            type="button"
                            onClick={() => {
                              const isTeacher = session.teacherId === currentUserId;
                              const partnerId = isTeacher ? (session.learnerId || session.studentId) : session.teacherId;
                              setRequestingAnotherSession(session);
                              setNewSessionSkill(session.skillName || session.skill || "");
                              setNewSessionTeachSkill(session.teachSkill || "");
                              setNewSessionDuration(session.duration || 30);
                              setNewSessionDateTime("");
                              setNewSessionNotes("");
                              setNewSessionError("");
                              if (partnerId) {
                                fetchProfile(partnerId as string).then(p => {
                                  if (p) setOtherUserProfile(p);
                                });
                              }
                            }}
                            className="col-span-1 ss-btn ss-btn-secondary ss-btn-md !px-2.5 !text-[12.5px] whitespace-nowrap"
                            title="Request Another Session with this partner"
                          >
                            <RefreshCw className="w-3.5 h-3.5 text-[#526275] shrink-0" />
                            <span className="truncate">Book Again</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setSelectedWorkspaceSession(session);
                              setWorkspaceActiveTab("review");
                            }}
                            className="col-span-1 ss-btn ss-btn-secondary ss-btn-md !px-2 !text-[12.5px] whitespace-nowrap"
                          >
                            <Star className="w-3.5 h-3.5 text-[#A88348] fill-[#A88348] shrink-0" />
                            <span className="truncate">Rate</span>
                          </button>
                          
                          <button
                            type="button"
                            onClick={() => {
                              setActiveCertificate(session);
                            }}
                            className="col-span-1 ss-btn ss-btn-secondary ss-btn-md !px-2 !text-[12.5px] whitespace-nowrap"
                          >
                            <Award className="w-3.5 h-3.5 text-[#15202E] shrink-0" />
                            <span className="truncate">Certificate</span>
                          </button>
                        </div>
                      )}

                      {/* CANCELLED TAB ARCHIVE */}
                      {activeTab === "cancelled" && (
                        <div className="w-full flex items-center justify-between text-[12px] text-[#526275] pt-1">
                          <span className="truncate">{session.cancelReason ? `"${session.cancelReason}"` : "Session cancelled"}</span>
                          <span className="text-[11px] text-[#7B8A9C] shrink-0 ml-2">Archived</span>
                        </div>
                      )}

                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </LoadingTransition>
      </main>

      {/* ========================================================================= */}
      {/* 1. COMPREHENSIVE MEETING WORKSPACE DRAWER (CALENDLY / GOOGLE MEET STYLE)  */}
      {/* ========================================================================= */}
      <AnimatePresence>
        {selectedWorkspaceSession && (() => {
          const isTeacher = selectedWorkspaceSession.teacherId === currentUserId;
          const partnerId = isTeacher ? (selectedWorkspaceSession.learnerId || selectedWorkspaceSession.studentId) : selectedWorkspaceSession.teacherId;
          const partnerProfile = partnerId ? profiles[partnerId] : null;
          const subState = getSessionSubState(selectedWorkspaceSession, currentTime);
          const otherName = isTeacher ? (selectedWorkspaceSession.learnerName || selectedWorkspaceSession.studentName) : selectedWorkspaceSession.teacherName;
          
          const scheduledDate = selectedWorkspaceSession.scheduledTime?.seconds 
            ? new Date(selectedWorkspaceSession.scheduledTime.seconds * 1000) 
            : new Date(selectedWorkspaceSession.scheduledTime);

          const formattedTime = scheduledDate.toLocaleString([], {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit"
          });

          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-0 md:p-6 select-none">
              
              {/* Blur backdrop overlay */}
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setSelectedWorkspaceSession(null)}
                className="absolute inset-0 bg-[#1B4370]/45 backdrop-blur-md"
              />

              {/* Drawer Container */}
              <motion.div
                initial={{ opacity: 0, y: 50, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 50, scale: 0.98 }}
                transition={{ type: "spring", damping: 26, stiffness: 220 }}
                className="relative bg-[#FFFFFF] border border-[#E2E8F0] md:rounded-3xl shadow-2xl w-full max-w-4xl h-full md:h-[85vh] flex flex-col overflow-hidden z-10 text-[#15202E]"
              >
                
                {/* Drawer Top Header info */}
                <div className="px-6 py-4 border-b border-[#E2E8F0] bg-[#EBF1F8] flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-[#1B4370] flex items-center justify-center text-white shadow-xs">
                      <Calendar className="w-4 h-4" />
                    </div>
                    <div>
                      <h2 className="font-display text-[15px] font-bold text-[#15202E] tracking-tight">
                        {selectedWorkspaceSession.skillName || selectedWorkspaceSession.skill}
                      </h2>
                      <p className="text-[12px] text-[#526275] mt-0.5">
                        {formattedTime}
                      </p>
                    </div>
                  </div>
                  
                  {/* Action buttons on workspace header */}
                  <div className="flex items-center gap-1.5">
                    {selectedWorkspaceSession && !isSessionActivelyLive(selectedWorkspaceSession) && (
                      <button
                        id="workspace-delete-session-btn"
                        type="button"
                        onClick={() => handleRequestDelete(selectedWorkspaceSession)}
                        className="ss-btn ss-btn-tertiary ss-btn-icon-sm hover:!bg-[#FBF3F2] hover:!text-[#B43C3A]"
                        title="Delete Session"
                        aria-label="Delete Session"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setSelectedWorkspaceSession(null)}
                      className="ss-btn ss-btn-tertiary ss-btn-icon-sm"
                      aria-label="Close Workspace"
                    >
                      <X className="w-4.5 h-4.5" />
                    </button>
                  </div>
                </div>

                {/* Main panel Stage workspace content split columns */}
                <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-12">
                  
                  {/* Left Column (Session details, stepper, timezone info) */}
                  <div className="lg:col-span-7 p-6 border-r border-[#E2E8F0] flex flex-col gap-5">
                    
                    {/* Stepper progress path */}
                    <div className="p-4 bg-[#EBF1F8] border border-[#E2E8F0] rounded-2xl">
                      <div className="flex items-center justify-between mb-3 px-1">
                        <span className="text-[12px] font-semibold text-[#15202E]">Session progress</span>
                      </div>
                      
                      {/* Interactive nodes tracker */}
                      <div className="grid grid-cols-4 text-center relative pt-2">
                        <div className="absolute top-4 left-[12%] right-[12%] h-px bg-[#CBD5E1] z-0" />
                        
                        {([
                          { id: "pending", label: "Requested" },
                          { id: "accepted", label: "Accepted" },
                          { id: "scheduled", label: "Scheduled" },
                          { id: "completed", label: "Completed" }
                        ] as const).map((step, idx) => {
                          const statuses = ["pending", "accepted", "scheduled", "completed"] as const;
                          const currentActiveIdx = activeTab === "completed" ? 3 : statuses.indexOf(subState.status as any);
                          
                          const isDone = idx < currentActiveIdx || activeTab === "completed";
                          const isActive = idx === currentActiveIdx && activeTab !== "completed";
                          
                          return (
                            <div key={step.id} className="flex flex-col items-center gap-1.5 relative z-10">
                              <div className={`w-5 h-5 rounded-full flex items-center justify-center transition-all duration-300 border font-mono text-[10.5px] font-bold
                                ${isDone 
                                  ? "bg-[#1B4370] border-[#1B4370] text-white" 
                                  : isActive 
                                  ? "bg-[#1B4370] border-[#1B4370] text-white ring-2 ring-[#1B4370]/15" 
                                  : "bg-[#FFFFFF] border-[#CBD5E1] text-[#526275]"}`}
                              >
                                {isDone ? "✓" : idx + 1}
                              </div>
                              <span className={`text-[10.5px] font-medium tracking-tight
                                ${isActive ? "text-[#15202E] font-semibold" : isDone ? "text-[#15202E] font-semibold" : "text-[#526275]"}`}
                              >
                                {step.label}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Session Partner & Details Card */}
                    <div className="p-5 bg-[#EBF1F8] border border-[#E2E8F0] rounded-2xl flex flex-col gap-4 shadow-2xs">
                      <div className="flex items-center gap-3.5">
                        <UserAvatar
                          user={partnerProfile}
                          userId={isTeacher ? (selectedWorkspaceSession.learnerId || selectedWorkspaceSession.studentId) : selectedWorkspaceSession.teacherId}
                          src={isTeacher ? (selectedWorkspaceSession.learnerPhoto || selectedWorkspaceSession.studentPhoto) : selectedWorkspaceSession.teacherPhoto}
                          name={otherName}
                          className="w-14 h-14 border border-[#E2E8F0] shrink-0"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="font-display text-sm font-bold text-[#15202E] truncate">{otherName}</h3>
                            <span className={`text-[10.5px] px-2.5 py-0.5 rounded-full font-semibold ${isTeacher ? "bg-[#F7F9FC] text-[#8C6D3A] border border-[#E2E8F0]" : "bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0]"}`}>
                              {isTeacher ? "Learner" : "Mentor"}
                            </span>
                          </div>
                          <p className="text-xs text-[#526275] mt-0.5 truncate">
                            {(partnerProfile as (UserProfile & { title?: string }) | null)?.title || partnerProfile?.bio || "SkillSwap Community Member"}
                          </p>
                          <div className="flex items-center gap-2 mt-1.5 text-[11px] text-[#526275]">
                            <span className="flex items-center gap-1">
                              <Clock className="w-3 h-3 text-[#15202E]" />
                              {selectedWorkspaceSession.duration || 60} min session
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Dual-Timezone scheduling info */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-[#E2E8F0]">
                        <div className="p-2.5 bg-[#FFFFFF] rounded-xl border border-[#E2E8F0] flex flex-col gap-0.5">
                          <span className="text-[10.5px] font-mono font-semibold text-[#15202E] uppercase">Your Time</span>
                          <span className="text-xs font-semibold text-[#15202E]">
                            {scheduledDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true })}
                          </span>
                          <span className="text-[10.5px] text-[#526275]">
                            {scheduledDate.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}
                          </span>
                        </div>
                        <div className="p-2.5 bg-[#FFFFFF] rounded-xl border border-[#E2E8F0] flex flex-col gap-0.5">
                          <span className="text-[10.5px] font-mono font-semibold text-[#15202E] uppercase">Partner Time</span>
                          <span className="text-xs font-semibold text-[#15202E]">
                            {formatInTimezone(scheduledDate, partnerProfile?.timezone || "")}
                          </span>
                          <span className="text-[10.5px] text-[#526275] truncate">
                            {partnerProfile?.timezone || "UTC"}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Dynamic Action Area inside Workspace */}
                    <div className="flex flex-col gap-3">
                      
                      {/* If session is active/upcoming and not ended, show Live Swap WebRTC Launch Hero Button */}
                      {activeTab !== "completed" && getNormalizedStatus(selectedWorkspaceSession.status, selectedWorkspaceSession) === "upcoming" && subState.status !== "ended" && !selectedWorkspaceSession.sessionEnded && !selectedWorkspaceSession.isEnded ? (
                        <button
                          id="workspace-join-live-swap-btn"
                          type="button"
                          onClick={() => handleJoinLiveSwap(selectedWorkspaceSession)}
                          className="w-full ss-btn ss-btn-primary ss-btn-lg"
                        >
                          <Video className="w-4 h-4 text-white" />
                          <span>Join Live Swap</span>
                        </button>
                      ) : (
                        <div className="flex flex-col gap-2">
                          <div className="w-full p-3 bg-[#EBF1F8] border border-[#E2E8F0] rounded-2xl flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <CheckCircle className="w-4 h-4 text-[#15202E]" />
                              <span className="text-xs font-bold text-[#133154]">Session Completed</span>
                            </div>
                            <span className="text-[10.5px] font-mono text-[#15202E] bg-white px-2 py-0.5 rounded-md border border-[#E2E8F0] font-semibold">
                              Verified
                            </span>
                          </div>

                          <button
                            id="workspace-request-again-btn"
                            type="button"
                            onClick={() => {
                              const isTeacher = selectedWorkspaceSession.teacherId === currentUserId;
                              const partnerId = isTeacher ? (selectedWorkspaceSession.learnerId || selectedWorkspaceSession.studentId) : selectedWorkspaceSession.teacherId;
                              setRequestingAnotherSession(selectedWorkspaceSession);
                              setNewSessionSkill(selectedWorkspaceSession.skillName || selectedWorkspaceSession.skill || "");
                              setNewSessionTeachSkill(selectedWorkspaceSession.teachSkill || "");
                              setNewSessionDuration(selectedWorkspaceSession.duration || 30);
                              setNewSessionDateTime("");
                              setNewSessionNotes("");
                              setNewSessionError("");
                              if (partnerId) {
                                fetchProfile(partnerId as string).then(p => {
                                  if (p) setOtherUserProfile(p);
                                });
                              }
                            }}
                            className="w-full ss-btn ss-btn-secondary ss-btn-lg"
                          >
                            <RefreshCw className="w-3.5 h-3.5 text-[#526275]" />
                            <span>Request Another Session</span>
                          </button>
                        </div>
                      )}

                      {/* Scheduled Time Banner */}
                      <div className="w-full p-3.5 bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl flex items-center justify-between shadow-2xs">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-full bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center text-[#15202E]">
                            <Clock className="w-4 h-4" />
                          </div>
                          <div className="text-left">
                            <div className="text-xs font-semibold text-[#15202E]">
                              {getStartsAtLabel(selectedWorkspaceSession.scheduledTime)}
                            </div>
                            <div className="text-[10.5px] text-[#526275]">
                              Scheduled swap session
                            </div>
                          </div>
                        </div>
                        <span className="text-[10.5px] font-mono text-[#15202E] font-semibold bg-[#EBF1F8] px-2.5 py-1 rounded-lg border border-[#E2E8F0]">
                          {activeTab === "completed" || subState.status === "ended" ? (
                            "Completed"
                          ) : (
                            <SessionCountdownText
                              session={selectedWorkspaceSession}
                              isTabActive={isTabActive}
                              fallbackText={subState.countdownText || "Upcoming"}
                            />
                          )}
                        </span>
                      </div>

                    </div>

                  </div>

                  {/* Right Column (Notes, Feedback tabs, live review workspace, goals list) */}
                  <div className="lg:col-span-5 bg-[#F7F9FC]/75 p-6 flex flex-col gap-5">
                    
                    {/* Workspace mini-navigation tabs */}
                    <div className="grid grid-cols-3 gap-1 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl p-1 select-none">
                      {[
                        { id: "notes", label: "Agenda & Notes" },
                        { id: "review", label: "Review & Rate" },
                        { id: "chat", label: "Messages" }
                      ].map((tab) => {
                        const isSel = workspaceActiveTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setWorkspaceActiveTab(tab.id as any)}
                            className={`h-9 px-2 rounded-lg text-[11.5px] transition-all cursor-pointer whitespace-nowrap ${
                              isSel ? "bg-[#FFFFFF] text-[#15202E] font-semibold shadow-2xs" : "text-[#526275] font-medium hover:text-[#15202E]"
                            }`}
                          >
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>

                    {/* Tab panels switcher */}
                    <div className="flex-1 flex flex-col">
                      <AnimatePresence mode="wait">
                        
                        {workspaceActiveTab === "notes" && (
                          <motion.div
                            key="notes-panel"
                            initial={{ opacity: 0, x: 10 }}
                            animate={{ opacity: 1, x: 0 }}
                            exit={{ opacity: 0, x: -10 }}
                            className="flex flex-col gap-4 flex-1"
                          >
                            <div className="flex flex-col gap-1.5">
                              <label className="text-[10.5px] font-semibold text-[#526275] uppercase tracking-wider px-1">Session Agenda</label>
                              <div className="p-3.5 bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl flex flex-col gap-2 shadow-2xs">
                                <div className="flex items-center gap-2.5 text-xs text-[#15202E] font-medium">
                                  <div className="w-4 h-4 rounded border border-[#E2E8F0] bg-[#EBF1F8] flex items-center justify-center text-[10.5px] text-[#15202E] font-mono font-semibold">1</div>
                                  <span>Establish core learning objectives (5m)</span>
                                </div>
                                <div className="flex items-center gap-2.5 text-xs text-[#15202E] font-medium border-t border-[#E2E8F0] pt-2">
                                  <div className="w-4 h-4 rounded border border-[#E2E8F0] bg-[#EBF1F8] flex items-center justify-center text-[10.5px] text-[#15202E] font-mono font-semibold">2</div>
                                  <span>Demonstrate framework logic/live session (25m)</span>
                                </div>
                                <div className="flex items-center gap-2.5 text-xs text-[#15202E] font-medium border-t border-[#E2E8F0] pt-2">
                                  <div className="w-4 h-4 rounded border border-[#E2E8F0] bg-[#EBF1F8] flex items-center justify-center text-[10.5px] text-[#15202E] font-mono font-semibold">3</div>
                                  <span>Peer code review / milestone checking (15m)</span>
                                </div>
                              </div>
                            </div>

                            <div className="flex-1 flex flex-col gap-1.5">
                              <label className="text-[10.5px] font-semibold text-[#526275] uppercase tracking-wider px-1">Session Notes</label>
                              <textarea
                                value={workspaceNotes}
                                onChange={(e) => setWorkspaceNotes(e.target.value)}
                                placeholder="Jot down active links, concepts, or steps shared during the call..."
                                className="w-full flex-1 min-h-[160px] p-3.5 bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl text-xs text-[#15202E] focus:outline-none focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 resize-none leading-relaxed placeholder-[#7B8A9C] shadow-2xs"
                              />
                            </div>
                          </motion.div>
                        )}

                        {workspaceActiveTab === "review" && (() => {
                          const canSubmitVerifiedReview = Boolean(
                            selectedWorkspaceSession?.completionVerified === true
                          );
                          const hasAlreadyReviewed = Boolean(
                            selectedWorkspaceSession?.reviewedBy?.includes(currentUserId)
                          );
                          return (
                          <motion.div
                            key="review-panel"
                            initial={{ opacity: 0, x: 10 }}
                            animate={{ opacity: 1, x: 0 }}
                            exit={{ opacity: 0, x: -10 }}
                            className="flex flex-col gap-4 flex-1 justify-between"
                          >
                            <div className="flex flex-col gap-3.5">
                              <div className="p-3.5 bg-[#EBF1F8] border border-[#E2E8F0] rounded-2xl flex items-start gap-2.5 shadow-2xs">
                                <Award className="w-5 h-5 text-[#15202E] shrink-0 mt-0.5" />
                                <div className="flex-1">
                                  <h4 className="font-display text-xs font-semibold text-[#15202E]">
                                    {canSubmitVerifiedReview ? "Verified Exchange" : "Live Check-In Required for Review"}
                                  </h4>
                                  <p className="text-[11px] text-[#526275] leading-normal mt-0.5">
                                    {hasAlreadyReviewed
                                      ? "You have already submitted your verified review for this session."
                                      : canSubmitVerifiedReview
                                      ? "Completing this verified swap issues ratings and a verified digital certificate."
                                      : "Verified reviews require at least 5 minutes of live mutual participation in the Swap room."}
                                  </p>
                                </div>
                              </div>

                              {reviewError && (
                                <div className="p-3 bg-[#FBF3F2] border border-[#EED6D5] rounded-xl text-xs text-[#B43C3A]">
                                  {reviewError}
                                </div>
                              )}

                              {canSubmitVerifiedReview && !hasAlreadyReviewed && (
                                <>
                              {/* 1. Fair Swap Teaching Quality Question */}
                              <div className="flex flex-col gap-2 bg-[#FFFFFF] p-4 rounded-2xl border border-[#E2E8F0] shadow-2xs">
                                <div className="flex items-center justify-between">
                                  <span className="text-xs font-semibold text-[#15202E]">Did {otherName} teach the agreed topic properly?</span>
                                  <Shield className="w-3.5 h-3.5 text-[#15202E]" />
                                </div>
                                <div className="grid grid-cols-3 gap-2 mt-1">
                                  {[
                                    { id: "yes", label: "✓ Yes, clearly", desc: "+25 Karma" },
                                    { id: "partial", label: "~ Partially", desc: "Fair" },
                                    { id: "no", label: "✕ No, unable", desc: "Swap Credit" }
                                  ].map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() => setTaughtProperlyRating(opt.id as any)}
                                      className={`p-2 rounded-xl border text-[11px] font-medium flex flex-col items-center gap-0.5 transition cursor-pointer ${
                                        taughtProperlyRating === opt.id
                                          ? "border-[#1B4370] bg-[#1B4370] text-white shadow-xs"
                                          : "border-[#E2E8F0] bg-[#EBF1F8] text-[#526275] hover:text-[#15202E] hover:border-[#CBD5E1]"
                                      }`}
                                    >
                                      <span>{opt.label}</span>
                                      <span className="text-[10.5px] opacity-85">{opt.desc}</span>
                                    </button>
                                  ))}
                                </div>
                                {taughtProperlyRating === "no" && (
                                  <div className="p-2.5 rounded-xl bg-[#F7F9FC] border border-[#E2E8F0] text-[#8C6D3A] text-[11px] flex items-center gap-2 mt-1 animate-fade-in">
                                    <Shield className="w-4 h-4 text-[#A88348] shrink-0" />
                                    <span>Fair Swap Protection: You will be credited a Free Swap Credit to practice with another verified mentor.</span>
                                  </div>
                                )}
                              </div>

                              <div className="flex flex-col gap-1.5 items-center bg-[#FFFFFF] p-4 rounded-2xl border border-[#E2E8F0] shadow-2xs">
                                <span className="text-xs font-semibold text-[#15202E]">Rate Teaching Clarity</span>
                                <div className="flex gap-2 mt-1.5">
                                  {[1, 2, 3, 4, 5].map((starValue) => (
                                    <button
                                      id={`star-btn-${starValue}`}
                                      key={starValue}
                                      type="button"
                                      onClick={() => setRating(starValue)}
                                      className="p-1 cursor-pointer transition transform active:scale-90"
                                    >
                                      <Star
                                        className={`w-6 h-6 transition-all ${
                                          starValue <= rating ? "text-[#A88348] fill-[#A88348]" : "text-[#CBD5E1]"
                                        }`}
                                      />
                                    </button>
                                  ))}
                                </div>
                              </div>

                              {/* Endorsement Chips */}
                              <div className="flex flex-col gap-1.5">
                                <span className="text-[10.5px] font-semibold text-[#526275] uppercase tracking-wider px-1">Endorse Teaching Strengths</span>
                                <div className="flex flex-wrap gap-1.5">
                                  {["Clear Explanations", "Patient Mentor", "Practical Exercises", "Well Prepared", "Polite & Respectful"].map((chip) => {
                                    const isSelected = selectedFeedbackChips.includes(chip);
                                    return (
                                      <button
                                        key={chip}
                                        type="button"
                                        onClick={() => {
                                          setSelectedFeedbackChips(prev => 
                                            prev.includes(chip) ? prev.filter(c => c !== chip) : [...prev, chip]
                                          );
                                        }}
                                        className={`px-2.5 py-1 rounded-lg text-[10.5px] font-medium border transition cursor-pointer ${
                                          isSelected 
                                            ? "bg-[#1B4370] border-[#1B4370] text-white" 
                                            : "bg-[#FFFFFF] border-[#E2E8F0] text-[#526275] hover:text-[#15202E] hover:border-[#CBD5E1]"
                                        }`}
                                      >
                                        {isSelected ? "✓ " : "+ "}{chip}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>

                              <div className="flex flex-col gap-1.5">
                                <label className="text-[10.5px] font-semibold text-[#526275] uppercase tracking-wider px-1">Feedback</label>
                                <textarea
                                  id="review-comment-textarea"
                                  rows={3}
                                  maxLength={150}
                                  placeholder="Provide feedback on the knowledge exchange..."
                                  value={comment}
                                  onChange={(e) => setComment(e.target.value)}
                                  className="w-full p-3.5 bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl text-xs text-[#15202E] focus:outline-none focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 resize-none leading-relaxed placeholder-[#7B8A9C] shadow-2xs"
                                  required
                                />
                              </div>
                                </>
                              )}
                            </div>

                            {canSubmitVerifiedReview && !hasAlreadyReviewed && (
                              <button
                                id="submit-review-form-btn"
                                type="button"
                                onClick={() => handleSubmitReview()}
                                disabled={submittingReview}
                                className="w-full ss-btn ss-btn-primary ss-btn-lg mt-3"
                              >
                                <span>{submittingReview ? "Processing..." : "Complete & Verify"}</span>
                              </button>
                            )}
                          </motion.div>
                          );
                        })()}

                        {workspaceActiveTab === "chat" && (
                          <motion.div
                            key="chat-panel"
                            initial={{ opacity: 0, x: 10 }}
                            animate={{ opacity: 1, x: 0 }}
                            exit={{ opacity: 0, x: -10 }}
                            className="flex flex-col gap-3 flex-1 items-center justify-center text-center p-6 bg-[#FFFFFF] rounded-2xl border border-[#E2E8F0] shadow-2xs"
                          >
                            <div className="w-10 h-10 rounded-full bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center">
                              <MessageSquare className="w-5 h-5 text-[#15202E]" />
                            </div>
                            <h4 className="font-display text-xs font-semibold text-[#15202E]">Direct Messages</h4>
                            <p className="text-[11px] text-[#526275] max-w-xs leading-relaxed">
                              Coordinate notes, repository links, or scheduling details directly with {otherName}.
                            </p>
                            
                            <a
                              href="#chats"
                              onClick={() => {
                                setSelectedWorkspaceSession(null);
                                window.location.hash = "chats";
                              }}
                              className="ss-btn ss-btn-secondary ss-btn-md mt-2"
                            >
                              <span>Open Chat</span>
                            </a>
                          </motion.div>
                        )}

                      </AnimatePresence>
                    </div>

                    {/* Session time display */}
                    <div className="p-3.5 bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl text-[11px] text-[#526275] flex flex-col gap-1.5 shadow-2xs">
                      <div className="flex justify-between items-center">
                        <span className="text-[#526275]">Scheduled:</span>
                        <span className="text-[#15202E] font-semibold">
                          {scheduledDate.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                        </span>
                      </div>
                    </div>

                  </div>

                </div>

              </motion.div>

            </div>
          );
        })()}
      </AnimatePresence>

      {/* ========================================================================= */}
      {/* 2. CANCELLATION & DECLINE PREMIUM BOTTOM SHEET                           */}
      {/* ========================================================================= */}
      <AnimatePresence>
        {cancellingSession && (() => {
          const isTeacher = cancellingSession.teacherId === currentUserId;
          const partnerId = isTeacher ? (cancellingSession.learnerId || cancellingSession.studentId) : cancellingSession.teacherId;
          const partnerProfile = partnerId ? profiles[partnerId] : null;
          const otherName = isTeacher ? (cancellingSession.learnerName || cancellingSession.studentName) : cancellingSession.teacherName;
          const isSender = cancellingSession.senderId === currentUserId || cancellingSession.studentId === currentUserId || cancellingSession.learnerId === currentUserId;
          const isReceiver = cancellingSession.receiverId === currentUserId || (!isSender && cancellingSession.teacherId === currentUserId);
          const isPending = cancellingSession.status === "requested" || cancellingSession.status === "Pending";
          
          const title = isPending
            ? (isSender ? "Cancel Swap Request" : "Decline Swap Request")
            : "Cancel Confirmed Session";
            
          const description = isPending
            ? (isSender 
                ? `Cancel your swap request with ${otherName} for ${cancellingSession.skillName || cancellingSession.skill}.` 
                : `Optionally provide a reason to ${otherName} for declining this swap.`)
            : `Cancel your confirmed session with ${otherName} for ${cancellingSession.skillName || cancellingSession.skill}.`;

          const primaryBtnLabel = isPending
            ? (isSender ? (cancellingLoading ? "Cancelling..." : "Cancel Request") : (cancellingLoading ? "Declining..." : "Decline Swap"))
            : (cancellingLoading ? "Cancelling..." : "Cancel Booking");

          const secondaryBtnLabel = isPending
            ? (isSender ? "Keep Request" : "Go Back")
            : "Keep Booking";

          const reasonChips = ["Busy today", "Schedule conflict", "Topic mismatch", "Other"];

          const handlePrimaryActionClick = (e: React.FormEvent) => {
            e.preventDefault();
            let finalReason = cancelReason.trim();
            if (isPending && isSender && !finalReason) {
              setCancelReason("Cancelled by requester");
            }
            
            setTimeout(() => {
              handleCancelSubmit(e);
            }, 50);
          };

          return (
            <div className="fixed inset-0 z-[150] overflow-hidden select-none">
              {/* Backdrop */}
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => {
                  if (!cancellingLoading) {
                    setCancellingSession(null);
                    setCancelReason("");
                  }
                }}
                className="absolute inset-0 bg-[#1B4370]/45 backdrop-blur-sm cursor-pointer"
              />

              {/* Bottom Sheet Modal Container */}
              <div className="absolute inset-x-0 bottom-0 flex justify-center p-4">
                <motion.div
                  initial={{ y: "100%", opacity: 0.5 }}
                  animate={{ y: 0, opacity: 1 }}
                  exit={{ y: "100%", opacity: 0.5 }}
                  transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                  className="w-full max-w-md bg-[#FFFFFF] border border-[#E2E8F0] rounded-3xl shadow-2xl p-5 sm:p-6 pb-8 flex flex-col gap-4 relative text-[#15202E]"
                >
                  {/* Swipe handle */}
                  <div 
                    onClick={() => {
                      if (!cancellingLoading) {
                        setCancellingSession(null);
                        setCancelReason("");
                      }
                    }}
                    className="w-10 h-1 bg-[#CBD5E1] rounded-full mx-auto -mt-1 mb-1 cursor-pointer hover:bg-[#7B8A9C] transition" 
                  />

                  {/* Header Title & Desc */}
                  <div className="flex flex-col gap-1 text-center">
                    <h3 className="font-display font-bold text-base text-[#15202E]">{title}</h3>
                    <p className="text-xs text-[#526275] leading-relaxed max-w-[320px] mx-auto">
                      {description}
                    </p>
                  </div>

                  {/* Partner Detail Card */}
                  <div className="flex items-center gap-3 bg-[#EBF1F8] border border-[#E2E8F0] p-3.5 rounded-2xl">
                    <UserAvatar
                      user={partnerProfile}
                      userId={isTeacher ? (cancellingSession.learnerId || cancellingSession.studentId) : cancellingSession.teacherId}
                      src={isTeacher ? (cancellingSession.learnerPhoto || cancellingSession.studentPhoto) : cancellingSession.teacherPhoto}
                      name={otherName}
                      className="w-10 h-10 border border-[#E2E8F0] shrink-0 select-none"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-[#15202E] truncate">{otherName}</p>
                      <p className="text-[11px] text-[#526275] truncate font-medium">{cancellingSession.skillName || cancellingSession.skill}</p>
                    </div>
                  </div>

                  {/* Custom Form */}
                  <form onSubmit={handleCancelSubmit} className="flex flex-col gap-3.5">
                    {(!isPending || isReceiver) && (
                      <div className="flex flex-col gap-2.5">
                        {/* Reason chips */}
                        <div className="flex flex-wrap gap-1.5">
                          {reasonChips.map((chip) => (
                            <button
                              key={chip}
                              type="button"
                              onClick={() => {
                                if (cancelReason.includes(chip)) return;
                                const prefix = cancelReason.trim() ? `${cancelReason.trim()}, ` : "";
                                setCancelReason((prefix + chip).substring(0, 150));
                              }}
                              className="min-h-[36px] px-3 py-1.5 bg-[#EBF1F8] hover:bg-[#EBF1F8] hover:border-[#CBD5E1] hover:text-[#15202E] text-[#15202E] rounded-xl text-xs font-medium border border-[#E2E8F0] cursor-pointer active:scale-[0.98] transition"
                            >
                              {chip}
                            </button>
                          ))}
                        </div>

                        {/* Reason Input Textarea */}
                        <div className="flex flex-col gap-1">
                          <textarea
                            value={cancelReason}
                            onChange={(e) => setCancelReason(e.target.value.substring(0, 150))}
                            placeholder="Reason for declining or cancelling..."
                            className="w-full h-20 p-3 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-xs text-[#15202E] placeholder-[#7B8A9C] focus:outline-none focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 resize-none leading-relaxed transition"
                            maxLength={150}
                            required={!isPending || isReceiver}
                          />
                        </div>
                      </div>
                    )}

                    {/* Action buttons */}
                    <div className="flex flex-col gap-2 mt-1">
                      <button
                        type="submit"
                        disabled={cancellingLoading || ((!isPending || isReceiver) && !cancelReason.trim())}
                        onClick={handlePrimaryActionClick}
                        className="w-full ss-btn ss-btn-destructive ss-btn-lg"
                      >
                        {cancellingLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-white" />}
                        <span>{primaryBtnLabel}</span>
                      </button>

                      <button
                        type="button"
                        disabled={cancellingLoading}
                        onClick={() => {
                          setCancellingSession(null);
                          setCancelReason("");
                        }}
                        className="w-full ss-btn ss-btn-secondary ss-btn-lg"
                      >
                        {secondaryBtnLabel}
                      </button>
                    </div>
                  </form>

                </motion.div>
              </div>
            </div>
          );
        })()}
      </AnimatePresence>

      {/* ========================================================================= */}
      {/* 3. RESCHEDULING MODAL OVERLAY                                            */}
      {/* ========================================================================= */}
      {reschedulingSession && (() => {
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
        const selectedDateObject = rescheduleDateTime ? new Date(rescheduleDateTime) : null;

        return (
          <div className="fixed inset-0 z-[120] bg-[#1B4370]/45 backdrop-blur-sm flex items-center justify-center p-4 font-sans overflow-y-auto pb-20 sm:pb-6">
            <div className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-3xl p-5 sm:p-6 w-full max-w-sm flex flex-col gap-4 shadow-2xl animate-scale-up text-[#15202E] my-auto">
              <div className="flex justify-between items-center border-b border-[#E2E8F0] pb-3">
                <div>
                  <h3 className="font-display font-bold text-base text-[#15202E]">Reschedule Session</h3>
                  <span className="text-[10.5px] text-[#526275]">Choose a new date and time slot</span>
                </div>
                <button
                  type="button"
                  onClick={() => setReschedulingSession(null)}
                  className="ss-btn ss-btn-tertiary ss-btn-icon-sm"
                  aria-label="Close reschedule modal"
                >
                  <X className="w-4.5 h-4.5" />
                </button>
              </div>

              {rescheduleError && (
                <div className="p-3 bg-[#FBF3F2] border border-[#EED6D5] rounded-xl text-xs text-[#B43C3A]">
                  {rescheduleError}
                </div>
              )}

              <form onSubmit={handleRescheduleSubmit} className="flex flex-col gap-3.5">
                {(() => {
                  const now = new Date();
                  const todayStr = getLocalDateString(now);
                  
                  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
                  const tomorrowStr = getLocalDateString(tomorrow);

                  const curDateStr = rescheduleDateTime ? rescheduleDateTime.split("T")[0] : tomorrowStr;
                  const curTimeStr = rescheduleDateTime && rescheduleDateTime.includes("T") ? rescheduleDateTime.split("T")[1] : "10:00";
                  const isSelectedDateToday = curDateStr === todayStr;

                  const updateRescheduleDateTime = (d: string, t: string) => {
                    setRescheduleError("");
                    setRescheduleDateTime(`${d}T${t}`);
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
                    <div className="flex flex-col gap-3">
                      {/* Date selection with quick presets */}
                      <div className="flex flex-col gap-1.5">
                        <label className="text-[11px] font-medium text-[#526275] flex items-center gap-1">
                          <Calendar className="w-3.5 h-3.5 text-[#15202E]" /> Date:
                        </label>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              if (isPastTimeSlot(todayStr, curTimeStr, now)) {
                                const nextSlot = timePresets.find(p => !isPastTimeSlot(todayStr, p.value, now));
                                const fallbackTime = nextSlot ? nextSlot.value : getLocalTimeString(new Date(now.getTime() + 30 * 60 * 1000));
                                updateRescheduleDateTime(todayStr, fallbackTime);
                              } else {
                                updateRescheduleDateTime(todayStr, curTimeStr);
                              }
                            }}
                            className={`py-1.5 px-2 rounded-xl border text-xs font-medium transition cursor-pointer ${
                              curDateStr === todayStr
                                ? "border-[#1B4370] bg-[#1B4370] text-white shadow-xs"
                                : "border-[#E2E8F0] bg-[#EBF1F8] text-[#526275] hover:text-[#15202E]"
                            }`}
                          >
                            Today
                          </button>
                          <button
                            type="button"
                            onClick={() => updateRescheduleDateTime(tomorrowStr, curTimeStr)}
                            className={`py-1.5 px-2 rounded-xl border text-xs font-medium transition cursor-pointer ${
                              curDateStr === tomorrowStr
                                ? "border-[#1B4370] bg-[#1B4370] text-white shadow-xs"
                                : "border-[#E2E8F0] bg-[#EBF1F8] text-[#526275] hover:text-[#15202E]"
                            }`}
                          >
                            Tomorrow
                          </button>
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
                              updateRescheduleDateTime(newDate, fallbackTime);
                            } else {
                              updateRescheduleDateTime(newDate, curTimeStr);
                            }
                          }}
                          className="w-full h-10 px-3 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-xs text-[#15202E] focus:outline-none focus:border-[#1B4370]"
                          required
                        />
                      </div>

                      {/* Time selection with quick presets */}
                      <div className="flex flex-col gap-1.5">
                        <label className="text-[11px] font-medium text-[#526275] flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 text-[#15202E]" /> Time Slot:
                        </label>
                        <div className="grid grid-cols-3 gap-1.5">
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
                                    updateRescheduleDateTime(curDateStr, preset.value);
                                  }
                                }}
                                title={isPast ? "This time slot has already passed today" : undefined}
                                className={`py-1.5 px-1.5 rounded-xl border text-[11px] transition ${
                                  isPast
                                    ? "opacity-40 bg-[#EBF1F8] border-[#E2E8F0] text-[#7B8A9C] cursor-not-allowed line-through"
                                    : isSelected
                                    ? "border-[#1B4370] bg-[#1B4370] text-white font-medium cursor-pointer shadow-xs"
                                    : "border-[#E2E8F0] bg-[#EBF1F8] text-[#526275] hover:text-[#15202E] cursor-pointer"
                                }`}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex items-center gap-2 mt-1">
                          <span className="text-[10.5px] text-[#526275] shrink-0">Custom:</span>
                          <input
                            type="time"
                            value={curTimeStr}
                            min={isSelectedDateToday ? getLocalTimeString(now) : undefined}
                            onChange={(e) => updateRescheduleDateTime(curDateStr, e.target.value)}
                            className={`flex-1 h-9 px-3 bg-[#EBF1F8] border rounded-xl text-xs text-[#15202E] focus:outline-none ${
                              isCurrentChoicePast ? "border-[#B43C3A] bg-[#FBF3F2]" : "border-[#E2E8F0] focus:border-[#1B4370]"
                            }`}
                            required
                          />
                        </div>

                        {isCurrentChoicePast && (
                          <div className="p-2 bg-[#F7F9FC] border border-[#E2E8F0] rounded-xl text-[11px] text-[#8C6D3A] flex items-center gap-1.5 animate-fade-in">
                            <AlertCircle className="w-3.5 h-3.5 text-[#A88348] shrink-0" />
                            <span>Please select a future time.</span>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {selectedDateObject && (
                  <div className="p-3 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl flex flex-col gap-1 text-xs">
                    <span className="text-[#15202E] font-medium">New Time Slot:</span>
                    <span className="text-[#15202E] font-semibold">
                      {selectedDateObject.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                    </span>
                  </div>
                )}

                <div className="flex justify-end gap-2 mt-1">
                  <button
                    type="button"
                    onClick={() => setReschedulingSession(null)}
                    className="ss-btn ss-btn-secondary ss-btn-md"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={rescheduleLoading || !rescheduleDateTime}
                    className="ss-btn ss-btn-primary ss-btn-md"
                  >
                    {rescheduleLoading ? "Saving..." : "Confirm Schedule"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* ========================================================================= */}
      {/* 4. VERIFIED SWAP CERTIFICATE MODAL (REAL DIPLOMA + VECTOR PDF EXPORT)    */}
      {/* ========================================================================= */}
      {activeCertificate && (
        <React.Suspense fallback={null}>
          <CertificateModal
            session={activeCertificate}
            currentUserId={currentUserId}
            profilesCache={profiles}
            currentUserProfile={currentUserProfile}
            onClose={() => setActiveCertificate(null)}
          />
        </React.Suspense>
      )}

      {/* ========================================================================= */}
      {/* 6. REQUEST ANOTHER SESSION MODAL (NEW UNIQUE SESSION ID & ROOM)           */}
      {/* ========================================================================= */}
      <AnimatePresence>
        {requestingAnotherSession && (() => {
          const isTeacher = requestingAnotherSession.teacherId === currentUserId;
          const partnerId = isTeacher 
            ? (requestingAnotherSession.learnerId || requestingAnotherSession.studentId)
            : requestingAnotherSession.teacherId;
          const partnerName = isTeacher
            ? (requestingAnotherSession.learnerName || requestingAnotherSession.studentName || profiles[partnerId || ""]?.fullName || "Partner")
            : (requestingAnotherSession.teacherName || profiles[partnerId || ""]?.fullName || "Partner");
          const partnerPhoto = resolveUserAvatarUrl(profiles[partnerId || ""], {
            explicitSrc: isTeacher
              ? (requestingAnotherSession.learnerPhoto || requestingAnotherSession.studentPhoto)
              : requestingAnotherSession.teacherPhoto,
          });

          const now = new Date();
          const todayStr = getLocalDateString(now);
          const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
          const tomorrowStr = getLocalDateString(tomorrow);

          const [curDateStr, curTimeStr] = newSessionDateTime.includes("T")
            ? newSessionDateTime.split("T")
            : [tomorrowStr, "14:00"];

          const updateNewSessionDateTime = (dStr: string, tStr: string) => {
            setNewSessionDateTime(`${dStr}T${tStr}`);
            setNewSessionError("");
          };

          const timePresets = [
            { label: "09:00 AM", value: "09:00" },
            { label: "11:00 AM", value: "11:00" },
            { label: "02:00 PM", value: "14:00" },
            { label: "04:00 PM", value: "16:00" },
            { label: "06:00 PM", value: "18:00" },
            { label: "08:00 PM", value: "20:00" },
          ];

          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 select-none">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => {
                  if (!newSessionLoading) {
                    setRequestingAnotherSession(null);
                    setNewSessionError("");
                  }
                }}
                className="absolute inset-0 bg-[#1B4370]/45 backdrop-blur-xs"
              />

              <motion.div
                initial={{ scale: 0.95, opacity: 0, y: 10 }}
                animate={{ scale: 1, opacity: 1, y: 0 }}
                exit={{ scale: 0.95, opacity: 0, y: 10 }}
                className="relative w-full max-w-md bg-[#FFFFFF] rounded-3xl p-6 border border-[#E2E8F0] shadow-2xl flex flex-col gap-5 max-h-[90vh] overflow-y-auto"
              >
                {/* Header */}
                <div className="flex items-center justify-between pb-3 border-b border-[#E2E8F0]">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-full bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center text-[#15202E]">
                      <RefreshCw className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="font-display text-sm font-bold text-[#15202E]">Request Another Session</h3>
                      <p className="text-[11px] text-[#526275]">Schedule a new live skill swap</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (!newSessionLoading) {
                        setRequestingAnotherSession(null);
                        setNewSessionError("");
                      }
                    }}
                    className="ss-btn ss-btn-tertiary ss-btn-icon-sm"
                    aria-label="Close session request modal"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Partner Info Summary */}
                <div className="p-3 bg-[#EBF1F8] border border-[#E2E8F0] rounded-2xl flex items-center gap-3">
                  <UserAvatar
                    user={profiles[partnerId || ""]}
                    userId={partnerId}
                    src={partnerPhoto}
                    name={partnerName}
                    className="w-11 h-11 border border-[#E2E8F0] shrink-0"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-bold text-[#15202E] truncate">{partnerName}</div>
                    <div className="text-[11px] text-[#526275] truncate">{otherUserProfile?.title || "Swap Partner"}</div>
                  </div>
                  <span className="text-[10.5px] font-mono font-semibold text-[#15202E] bg-[#EBF1F8] px-2 py-0.5 rounded-full border border-[#E2E8F0]">
                    New Session
                  </span>
                </div>

                <form onSubmit={handleRequestAnotherSessionSubmit} className="flex flex-col gap-4">
                  
                  {/* Skill / Topic to Learn */}
                  <div className="flex flex-col gap-1.5">
                    <label className="text-[11px] font-semibold text-[#526275] uppercase tracking-wider">
                      Skill to Learn / Practice:
                    </label>
                    <input
                      type="text"
                      value={newSessionSkill}
                      onChange={(e) => setNewSessionSkill(e.target.value)}
                      placeholder="e.g., Advanced React, Spanish Conversation"
                      className="w-full h-10 px-3 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-xs text-[#15202E] focus:outline-hidden focus:border-[#1B4370] focus:bg-[#FFFFFF] transition"
                      required
                    />
                  </div>

                  {/* Date Selection */}
                  <div className="flex flex-col gap-1.5">
                    <label className="text-[11px] font-semibold text-[#526275] uppercase tracking-wider flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5 text-[#15202E]" /> Select Date:
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          if (isPastTimeSlot(todayStr, curTimeStr, now)) {
                            const nextSlot = timePresets.find(p => !isPastTimeSlot(todayStr, p.value, now));
                            const fallbackTime = nextSlot ? nextSlot.value : getLocalTimeString(new Date(now.getTime() + 30 * 60 * 1000));
                            updateNewSessionDateTime(todayStr, fallbackTime);
                          } else {
                            updateNewSessionDateTime(todayStr, curTimeStr);
                          }
                        }}
                        className={`py-1.5 px-2 rounded-xl border text-xs font-medium transition cursor-pointer ${
                          curDateStr === todayStr
                            ? "border-[#1B4370] bg-[#1B4370] text-white shadow-xs"
                            : "border-[#E2E8F0] bg-[#EBF1F8] text-[#526275] hover:text-[#15202E]"
                        }`}
                      >
                        Today
                      </button>
                      <button
                        type="button"
                        onClick={() => updateNewSessionDateTime(tomorrowStr, curTimeStr)}
                        className={`py-1.5 px-2 rounded-xl border text-xs font-medium transition cursor-pointer ${
                          curDateStr === tomorrowStr
                            ? "border-[#1B4370] bg-[#1B4370] text-white shadow-xs"
                            : "border-[#E2E8F0] bg-[#EBF1F8] text-[#526275] hover:text-[#15202E]"
                        }`}
                      >
                        Tomorrow
                      </button>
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
                          updateNewSessionDateTime(newDate, fallbackTime);
                        } else {
                          updateNewSessionDateTime(newDate, curTimeStr);
                        }
                      }}
                      className="w-full h-10 px-3 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-xs text-[#15202E] focus:outline-hidden focus:border-[#1B4370] focus:bg-[#FFFFFF] transition"
                      required
                    />
                  </div>

                  {/* Time Slot Selection */}
                  <div className="flex flex-col gap-1.5">
                    <label className="text-[11px] font-semibold text-[#526275] uppercase tracking-wider flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-[#15202E]" /> Select Time:
                    </label>
                    <div className="grid grid-cols-3 gap-1.5">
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
                                updateNewSessionDateTime(curDateStr, preset.value);
                              }
                            }}
                            className={`py-1.5 px-1.5 rounded-xl border text-[11px] transition ${
                              isPast
                                ? "opacity-40 bg-[#EBF1F8] border-[#E2E8F0] text-[#7B8A9C] cursor-not-allowed line-through"
                                : isSelected
                                ? "border-[#1B4370] bg-[#1B4370] text-white font-medium cursor-pointer shadow-xs"
                                : "border-[#E2E8F0] bg-[#EBF1F8] text-[#526275] hover:text-[#15202E] cursor-pointer"
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                    <input
                      type="time"
                      value={curTimeStr}
                      onChange={(e) => updateNewSessionDateTime(curDateStr, e.target.value)}
                      className="w-full h-10 px-3 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-xs text-[#15202E] focus:outline-hidden focus:border-[#1B4370] focus:bg-[#FFFFFF] transition"
                      required
                    />
                  </div>

                  {/* Duration selector */}
                  <div className="flex flex-col gap-1.5">
                    <label className="text-[11px] font-semibold text-[#526275] uppercase tracking-wider">
                      Session Duration:
                    </label>
                    <div className="grid grid-cols-4 gap-1.5">
                      {[30, 45, 60, 90].map((dur) => (
                        <button
                          key={dur}
                          type="button"
                          onClick={() => setNewSessionDuration(dur)}
                          className={`py-2 px-1 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                            newSessionDuration === dur
                              ? "bg-[#1B4370] text-white border-[#1B4370] shadow-xs"
                              : "bg-[#EBF1F8] text-[#526275] border-[#E2E8F0] hover:text-[#15202E]"
                          }`}
                        >
                          {dur} min
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Optional message / goals */}
                  <div className="flex flex-col gap-1.5">
                    <label className="text-[11px] font-semibold text-[#526275] uppercase tracking-wider">
                      Message / Goals (optional):
                    </label>
                    <textarea
                      value={newSessionNotes}
                      onChange={(e) => setNewSessionNotes(e.target.value)}
                      placeholder="What would you like to cover in this session?"
                      rows={2}
                      maxLength={400}
                      className="w-full px-3 py-2 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-xs text-[#15202E] placeholder-[#7B8A9C] focus:outline-hidden focus:border-[#1B4370] focus:bg-[#FFFFFF] transition resize-none"
                    />
                  </div>

                  {newSessionError && (
                    <div className="p-2.5 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] text-[#B43C3A] text-xs flex items-center gap-1.5">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{newSessionError}</span>
                    </div>
                  )}

                  {newSessionSuccess && (
                    <div className="p-2.5 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E] text-xs flex items-center gap-1.5">
                      <CheckCircle className="w-4 h-4 shrink-0" />
                      <span>Session request sent successfully!</span>
                    </div>
                  )}

                  {/* Action buttons */}
                  <div className="flex gap-2 pt-2">
                    <button
                      type="submit"
                      disabled={newSessionLoading || newSessionSuccess}
                      className="flex-1 ss-btn ss-btn-primary ss-btn-lg"
                    >
                      {newSessionLoading ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Sending Request...</span>
                        </>
                      ) : newSessionSuccess ? (
                        <>
                          <Check className="w-4 h-4 text-white" />
                          <span>Requested!</span>
                        </>
                      ) : (
                        <>
                          <Send className="w-3.5 h-3.5 text-white" />
                          <span>Send Session Request</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (!newSessionLoading) {
                          setRequestingAnotherSession(null);
                          setNewSessionError("");
                        }
                      }}
                      className="ss-btn ss-btn-secondary ss-btn-lg"
                    >
                      Cancel
                    </button>
                  </div>

                </form>
              </motion.div>
            </div>
          );
        })()}
      </AnimatePresence>

      {/* WebRTC Realtime Media Live Swap Modal (Accepted Swap Sessions ONLY) */}
      {activeLiveSwapSession && (
        (() => {
          const { session } = activeLiveSwapSession;
          const isTeacher = session.teacherId === currentUserId;
          const partnerUid = isTeacher ? (session.learnerId || session.studentId) : session.teacherId;
          const partnerName = isTeacher
            ? (session.learnerName || session.studentName || profiles[partnerUid || ""]?.fullName || "Swap Partner")
            : (session.teacherName || profiles[partnerUid || ""]?.fullName || "Swap Partner");
          const partnerPhoto = resolveUserAvatarUrl(profiles[partnerUid || ""], {
            explicitSrc: isTeacher
              ? (session.learnerPhoto || session.studentPhoto)
              : session.teacherPhoto,
          });
          const currentUserName = currentUserProfile?.fullName || currentUserProfile?.displayName || auth.currentUser?.displayName || "You";
          const currentUserPhoto = resolveUserAvatarUrl(currentUserProfile, { fallbackUser: auth.currentUser });

          const activeSessionCallId = (session as any).currentCallId;
          const isUserCaller = !activeSessionCallId;

          return (
            <React.Suspense fallback={null}>
              <LiveSwapCallModal
                isOpen={true}
                onClose={() => {
                  setActiveLiveSwapSession(null);
                }}
                partnerName={partnerName}
                partnerPhoto={partnerPhoto}
                partnerUid={partnerUid || ""}
                sessionId={session.id}
                skillName={session.skillName || session.skill}
                currentUserId={currentUserId}
                currentUserName={currentUserName}
                currentUserPhoto={currentUserPhoto}
                sessionDuration={session.duration || 30}
                scheduledTime={session.scheduledTime}
                sessionEndTime={session.sessionEndTime}
                incomingCallId={activeSessionCallId || undefined}
                isCaller={isUserCaller}
                initialCallType="video"
                onSessionCompleted={(completedSessionId, outcome?: LiveSwapSessionOutcome) => {
                  const targetId = completedSessionId || session.id;
                  if (outcome?.mode !== "pause") {
                    handleDismissAlert(targetId);
                    setActiveTab("completed");
                  }
                  setActiveLiveSwapSession(null);
                  if (outcome) {
                    setFallbackPostOutcome({
                      ...outcome,
                      sessionId: targetId,
                    });
                  }
                }}
              />
            </React.Suspense>
          );
        })()
      )}

      {/* Standalone Fallback Post-Session Summary Modal */}
      <PostSessionSummaryModal
        isOpen={Boolean(fallbackPostOutcome)}
        outcome={fallbackPostOutcome}
        session={sessions.find((s) => s.id === fallbackPostOutcome?.sessionId) || null}
        currentUserId={currentUserId}
        currentUserProfile={currentUserProfile}
        profilesCache={profiles}
        onClose={() => setFallbackPostOutcome(null)}
        onRejoinSession={() => {
          const targetSession = sessions.find((s) => s.id === fallbackPostOutcome?.sessionId);
          setFallbackPostOutcome(null);
          if (targetSession) {
            handleJoinLiveSwap(targetSession);
          }
        }}
        onOpenCertificate={(certSession) => {
          setFallbackPostOutcome(null);
          setActiveCertificate(certSession);
        }}
      />

      {/* ========================================================================= */}
      {/* SOFT DELETE SESSION CONFIRMATION MODAL                                    */}
      {/* ========================================================================= */}
      <AnimatePresence>
        {sessionToDelete && (() => {
          const isTeacher = sessionToDelete.teacherId === currentUserId;
          const partnerId = isTeacher ? (sessionToDelete.learnerId || sessionToDelete.studentId) : sessionToDelete.teacherId;
          const partnerProfile = partnerId ? profiles[partnerId] : null;
          const otherName = isTeacher
            ? (sessionToDelete.learnerName || sessionToDelete.studentName || partnerProfile?.fullName || "Swap Partner")
            : (sessionToDelete.teacherName || partnerProfile?.fullName || "Swap Partner");

          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 select-none">
              
              {/* Backdrop */}
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => {
                  if (!isDeletingSession) setSessionToDelete(null);
                }}
                className="absolute inset-0 bg-[#1B4370]/45 backdrop-blur-xs"
              />

              {/* Modal Card */}
              <motion.div
                initial={{ scale: 0.95, opacity: 0, y: 10 }}
                animate={{ scale: 1, opacity: 1, y: 0 }}
                exit={{ scale: 0.95, opacity: 0, y: 10 }}
                className="relative w-full max-w-sm rounded-3xl bg-[#FFFFFF] border border-[#E2E8F0] p-6 shadow-2xl z-10 flex flex-col gap-4"
              >
                <div className="w-12 h-12 rounded-2xl bg-[#FBF3F2] border border-[#EED6D5] flex items-center justify-center text-[#B43C3A] mx-auto shadow-sm">
                  <Trash2 className="w-6 h-6 stroke-[1.75]" />
                </div>

                <div className="text-center">
                  <h3 className="font-display text-base font-bold text-[#15202E]">Delete Session?</h3>
                  <p className="text-xs text-[#526275] mt-1.5 leading-relaxed">
                    Move <span className="font-semibold text-[#15202E]">"{sessionToDelete.skillName || sessionToDelete.skill || 'Session'}"</span> with <span className="font-semibold text-[#15202E]">{otherName}</span> to Recently Deleted?
                  </p>
                </div>

                {/* 30-Day Retention Notice Card */}
                <div className="p-3.5 rounded-2xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-start gap-2.5 text-left">
                  <Clock className="w-4 h-4 text-[#15202E] shrink-0 mt-0.5" />
                  <p className="text-[11px] text-[#526275] leading-relaxed">
                    This session will be kept in <strong className="text-[#15202E]">Settings → Recently Deleted</strong> for 30 days, where you can restore it anytime before it is permanently removed.
                  </p>
                </div>

                {deleteSessionError && (
                  <div className="p-3 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] text-[#B43C3A] text-xs flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{deleteSessionError}</span>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <button
                    id="cancel-soft-delete-btn"
                    type="button"
                    disabled={isDeletingSession}
                    onClick={() => setSessionToDelete(null)}
                    className="ss-btn ss-btn-secondary ss-btn-lg"
                  >
                    Cancel
                  </button>

                  <button
                    id="confirm-soft-delete-btn"
                    type="button"
                    disabled={isDeletingSession}
                    onClick={handleConfirmSoftDelete}
                    className="ss-btn ss-btn-destructive ss-btn-lg"
                  >
                    {isDeletingSession ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-white" />
                        <span>Deleting...</span>
                      </>
                    ) : (
                      <>
                        <Trash2 className="w-4 h-4 text-white" />
                        <span>Delete Session</span>
                      </>
                    )}
                  </button>
                </div>
              </motion.div>
            </div>
          );
        })()}
      </AnimatePresence>

      <AnimatePresence>
        {actionToast && (
          <PremiumToast
            message={actionToast.message}
            type={actionToast.type}
            onClose={() => setActionToast(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
