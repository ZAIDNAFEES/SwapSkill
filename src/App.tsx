import React, { useState, useEffect, useMemo, useCallback, Suspense, useRef } from "react";
import { doc, getDoc, getDocs, getDocFromCache, setDoc, updateDoc, serverTimestamp, collection, query, where, onSnapshot } from "firebase/firestore";
import { onAuthStateChanged, signOut } from "firebase/auth";
import { db, auth } from "./firebase";
import {
  peekPendingAge18Confirmation,
  recordUserAge18Confirmation,
} from "./utils/ageConfirmation";
import {
  findUserByFieldWithLegacy,
  getFirestoreDbMeta,
  getUserDocWithLegacyFallback,
  hasSubstantiveProfileIdentity,
  logProfileDiagnostic,
  normalizeUserProfile,
} from "./utils/profileLoader";
import { useSecurityTracker } from "./hooks/useSecurityTracker";
import { useApp } from "./context/AppContext";
import { getProfilesCacheSnapshot } from "./stores/appCacheStore";
import { useAppForeground } from "./hooks/useAppForeground";
import { TabVisibilityProvider } from "./context/TabVisibilityContext";
import { isUserEmailVerifiedOrTrusted } from "./utils/firebaseEmailActions";
import { needsGoogleCredentialSetup } from "./utils/passwordAndUsername";
import {
  applyLegalPageMetadata,
  exitLegalCenterToApp,
  LegalRouteId,
  navigateToLegalRoute,
  resolveLegalRouteFromPath,
  subscribeToLegalNavigation,
} from "./legal/legalRoutes";
import logoImg from "./assets/logo.jpg";
import { Home, Search, MessageSquare, Calendar, User, LogOut, Swords, Clock } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";

// Components & Loaders
import SplashScreen from "./components/SplashScreen";
import Navigation, { TabType } from "./components/Navigation";
import SkeletonLoader, { BrandedLoaderShell } from "./components/SkeletonLoader";
import { LogoutConfirmSheet, DeleteAccountConfirmSheet, PremiumToast } from "./components/PremiumConfirmSheets";
import { CallConnectingPlaceholder } from "./components/CallConnectingPlaceholder";
import { FullScreenAlertPrompt } from "./components/FullScreenAlertPrompt";
import { UserAvatar } from "./components/UserAvatar";
import { resolveUserAvatarUrl } from "./utils/avatar";
import { PullToRefresh } from "./components/PullToRefresh";
import { ENABLE_SKILL_BATTLE } from "./config/featureFlags";
import { lazyWithRetry, safePreload } from "./utils/lazyWithRetry";
import { safeLocalStorage } from "./utils/safeStorage";
import { logWarn } from "./utils/logger";
import { Session } from "./types";
import { 
  syncAndScheduleSessionAlarms, 
  ActiveAlarmState, 
  requestAlarmNotificationPermission,
  registerServiceWorker,
  formatSessionCountdown,
  canScheduleExactSessionAlarms,
  hasPromptedExactAlarm,
  markExactAlarmPrompted,
  openExactAlarmSettings,
} from "./services/sessionReminderService";
import { 
  SessionAlarmReminderModal, 
  NotificationPermissionExplainModal, 
  GlobalStartingSoonBanner 
} from "./components/SessionReminderToast";
import InAppMessageNotification from "./components/InAppMessageNotification";

// Call & Post-Session Components
import IncomingCallPrompt from "./components/IncomingCallPrompt";
const CertificateModal = lazyWithRetry(
  () => import("./components/CertificateModal"),
  "CertificateModal",
  "/src/components/CertificateModal.tsx"
);
import type { LiveSwapSessionOutcome } from "./components/LiveSwapCallModal";
import type { PostSessionOutcomeMeta } from "./components/PostSessionSummaryModal";
import { 
  callSignalingService, 
  CallSignalingData,
  logCallToConversation,
  generateUniqueCallId,
  generateUniqueSessionId,
  resolveMutualGlare,
} from "./services/callSignalingService";
import {
  canCallInConversation,
  getOrCreateConversation,
  getOtherParticipantId,
  isDeclinedOrDeletedRequest,
  isPendingMessageRequestForUser,
  verifyCallEligibility,
} from "./utils/conversationUtils";
import { WebRTCService } from "./services/webrtcService";
import {
  captureWebReferralFromUrl,
  retryPendingReferralAttribution,
  savePendingReferralAttribution,
  trackDailyActiveIfNeeded,
} from "./services/campusReferralService";
import { stopIncomingCallRingtone, stopAllCallSounds, soundService } from "./utils/sound";
import {
  INCOMING_CALL_MAX_AGE_MS,
  INCOMING_CALL_MAX_FUTURE_SKEW_MS,
  isValidCallId,
  parseCallTimestampMs,
  validateIncomingCallEvent,
} from "./utils/callValidation";
import { mobileLifecycleService } from "./services/mobile/lifecycle";
import { mobileNetworkService } from "./services/mobile/network";
import { mobileDeepLinkService } from "./services/mobile/deepLinks";
import { mobileForegroundService } from "./services/mobile/foregroundService";
import { pushNotificationService } from "./services/mobile/pushNotificationService";
import { mobileCallKitService } from "./services/mobile/callKitService";
import { mobilePermissionService } from "./services/mobile/permissions";
import { activeChatTrackingService } from "./services/activeChatTrackingService";
import { activeCallSessionService } from "./services/activeCallSessionService";
import { sendNotificationReply } from "./services/chatReplyService";
import { App as CapApp } from "@capacitor/app";
import { StatusBar, Style } from "@capacitor/status-bar";
import { Capacitor } from "@capacitor/core";
import navigationManager, { useBackHandler } from "./utils/navigationManager";
import { muteChat } from "./utils/mutedChats";

const restoreAndroidLockScreenAfterCall = () => {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") {
    return;
  }
  try {
    void mobileForegroundService.restoreLockScreenAfterCall().catch((err) => {
      logWarn("call.lockScreenRestore", err);
    });
  } catch {
    // Non-fatal
  }
};

// Synchronously detect direct chat deep-link launches before first render so Home/Splash never flashes
const getInitialDeepLinkChatId = (): string | null => {
  if (typeof window === "undefined") return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const paramChatId = params.get("chatId");
    if (paramChatId && paramChatId.trim()) return paramChatId.trim();
    const match = window.location.pathname.match(/^\/chat\/([^/?#]+)/);
    if (match && match[1]) return decodeURIComponent(match[1]);
  } catch {
    // INTENTIONAL: Deep-link query parsing falls back to default home route.
  }
  return null;
};

const INITIAL_DEEP_LINK_CHAT_ID = getInitialDeepLinkChatId();
if (INITIAL_DEEP_LINK_CHAT_ID) {
  safePreload(() => import("./components/MessagesView"));
}

// Synchronously detect cold-start call notification / answered-call launch before first render
const getInitialColdStartCallIntent = (): {
  isCallLaunch: boolean;
  isAutoAccept: boolean;
  callId?: string;
  callerName?: string;
  callerPhoto?: string;
} => {
  if (typeof window === "undefined") return { isCallLaunch: false, isAutoAccept: false };
  try {
    const params = new URLSearchParams(window.location.search);
    const pathMatch = window.location.pathname.match(/^\/call\/([^/?#]+)/);
    const paramCallId =
      params.get("callId")?.trim() ||
      (pathMatch?.[1] ? decodeURIComponent(pathMatch[1]) : "");
    const hasAutoFlag =
      params.get("autoAccept") === "true" ||
      params.get("alreadyAccepted") === "true" ||
      params.get("autoJoinLive") === "true";
    const hash = window.location.hash || "";
    const hashHasCall =
      /callId=|autoAccept=true|alreadyAccepted=true|autoJoinLive=true/i.test(hash);
    if (paramCallId || hasAutoFlag || hashHasCall) {
      return {
        isCallLaunch: true,
        isAutoAccept: hasAutoFlag || /autoAccept=true|alreadyAccepted=true|autoJoinLive=true/i.test(hash),
        callId: paramCallId || undefined,
        callerName: params.get("callerName")?.trim() || undefined,
        callerPhoto: params.get("callerPhoto")?.trim() || undefined,
      };
    }
  } catch {
    // INTENTIONAL: Call-launch query parsing falls back to standard startup.
  }
  return { isCallLaunch: false, isAutoAccept: false };
};

const INITIAL_COLD_CALL_INTENT = getInitialColdStartCallIntent();
if (INITIAL_COLD_CALL_INTENT.isCallLaunch) {
  safePreload(() => import("./components/ChatCallModal"));
  safePreload(() => import("./components/LiveSwapCallModal"));
}

const getInitialDeepLinkFaceOffId = (): string | null => {
  if (typeof window === "undefined") return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const paramFaceOffId = params.get("faceoff");
    if (paramFaceOffId && paramFaceOffId.trim()) return paramFaceOffId.trim();
  } catch {
    // INTENTIONAL: Face-off deep-link parameter parsing is optional.
  }
  return null;
};

const INITIAL_DEEP_LINK_FACEOFF_ID = INITIAL_DEEP_LINK_CHAT_ID
  ? null
  : getInitialDeepLinkFaceOffId();
if (INITIAL_DEEP_LINK_FACEOFF_ID) {
  safeLocalStorage.setItem("swap_pending_faceoff_id", INITIAL_DEEP_LINK_FACEOFF_ID);
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get("openComments") === "true") {
      safeLocalStorage.setItem("swap_pending_faceoff_open_comments", "true");
    }
  } catch {
    // INTENTIONAL: Optional query param lookup.
  }
  safePreload(() => import("./components/SearchView"));
}

// Lazy-loaded Views for splitting and fast initial page load (with retry & recovery)
const HomeView = lazyWithRetry(() => import("./components/HomeView"), "HomeView", "/src/components/HomeView.tsx");
const SearchView = lazyWithRetry(() => import("./components/SearchView"), "SearchView", "/src/components/SearchView.tsx");
const MessagesView = lazyWithRetry(() => import("./components/MessagesView"), "MessagesView", "/src/components/MessagesView.tsx");
const SessionsView = lazyWithRetry(() => import("./components/SessionsView"), "SessionsView", "/src/components/SessionsView.tsx");
const ProfileView = lazyWithRetry(() => import("./components/ProfileView"), "ProfileView", "/src/components/ProfileView.tsx");
const ProfileSetup = lazyWithRetry(() => import("./components/ProfileSetup"), "ProfileSetup", "/src/components/ProfileSetup.tsx");
const Onboarding = lazyWithRetry(() => import("./components/Onboarding"), "Onboarding", "/src/components/Onboarding.tsx");
const AuthScreen = lazyWithRetry(() => import("./components/AuthScreen"), "AuthScreen", "/src/components/AuthScreen.tsx");
const AccountReactivationScreen = lazyWithRetry(() => import("./components/AccountReactivationScreen"), "AccountReactivationScreen", "/src/components/AccountReactivationScreen.tsx");
const ChatCallModal = lazyWithRetry(() => import("./components/ChatCallModal"), "ChatCallModal", "/src/components/ChatCallModal.tsx");
const LiveSwapCallModal = lazyWithRetry(() => import("./components/LiveSwapCallModal"), "LiveSwapCallModal", "/src/components/LiveSwapCallModal.tsx");
const PostSessionSummaryModal = lazyWithRetry(() => import("./components/PostSessionSummaryModal"), "PostSessionSummaryModal", "/src/components/PostSessionSummaryModal.tsx");
const LegalTrustCenter = lazyWithRetry(() => import("./components/legal/LegalTrustCenter"), "LegalTrustCenter", "/src/components/legal/LegalTrustCenter.tsx");
const SkillBattleHub = lazyWithRetry(
  () => import("./components/battles/SkillBattleHub").then((m) => ({ default: m.SkillBattleHub })),
  "SkillBattleHub",
  "/src/components/battles/SkillBattleHub.tsx"
);

export default function App() {
  const {
    firebaseUser,
    authVerificationVersion,
    currentUserProfile,
    loadingAuth,
    isOnline,
    chats,
    sessions,
    setProfileInCache,
    refreshFeed,
    refreshSessions,
    fetchProfile,
    showLogoutConfirm,
    setShowLogoutConfirm,
    showDeleteConfirm,
    setShowDeleteConfirm,
    accountActionMode,
    isAccountDeactivated,
  } = useApp();
  const isEmailVerified = isUserEmailVerifiedOrTrusted(firebaseUser);
  const chatsRef = useRef(chats);
  const sessionsRef = useRef(sessions);
  chatsRef.current = chats;
  sessionsRef.current = sessions;

  // App lifecycle states (skip Splash delay immediately when launched directly from a chat or call notification)
  const [launchProbeDone, setLaunchProbeDone] = useState(() =>
    !Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android" || Boolean(INITIAL_COLD_CALL_INTENT.isCallLaunch)
  );
  const [isSplashFinished, setIsSplashFinished] = useState(() =>
    Boolean(INITIAL_DEEP_LINK_CHAT_ID || INITIAL_COLD_CALL_INTENT.isCallLaunch)
  );
  const [isCallLaunchStartup, setIsCallLaunchStartup] = useState(() =>
    Boolean(INITIAL_COLD_CALL_INTENT.isCallLaunch)
  );
  const [checkingNativeCallLaunch, setCheckingNativeCallLaunch] = useState(() =>
    Capacitor.isNativePlatform() && !INITIAL_COLD_CALL_INTENT.isCallLaunch
  );
  const [isOnboardingFinished, setIsOnboardingFinished] = useState(() => {
    return safeLocalStorage.getItem("swap_onboarding_finished") === "true";
  });
  
  const [userProfileExists, setUserProfileExists] = useState<boolean | null>(null);
  const [loadingProfileCheck, setLoadingProfileCheck] = useState(false);
  const [age18GateChecked, setAge18GateChecked] = useState(false);
  const [age18GateSubmitting, setAge18GateSubmitting] = useState(false);
  const [age18GateError, setAge18GateError] = useState("");
  const [activeLegalRoute, setActiveLegalRoute] = useState<LegalRouteId | null>(() =>
    typeof window !== "undefined" ? resolveLegalRouteFromPath(window.location.pathname) : null
  );

  useEffect(() => {
    applyLegalPageMetadata(activeLegalRoute);
  }, [activeLegalRoute]);

  useEffect(() => {
    return subscribeToLegalNavigation((nextRoute) => {
      setActiveLegalRoute(nextRoute);
    });
  }, []);

  // Platform navigation
  const [currentTab, setCurrentTab] = useState<TabType>(() =>
    INITIAL_DEEP_LINK_CHAT_ID ? "messages" : INITIAL_DEEP_LINK_FACEOFF_ID ? "search" : "home"
  );
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [activeChatId, setActiveChatId] = useState<string | null>(() => INITIAL_DEEP_LINK_CHAT_ID);
  const [isChatOpen, setIsChatOpen] = useState<boolean>(() => Boolean(INITIAL_DEEP_LINK_CHAT_ID));
  const [pendingBattleId, setPendingBattleId] = useState<string | null>(null);
  const isAppForeground = useAppForeground();
  const [visitedTabs, setVisitedTabs] = useState<Set<TabType>>(() =>
    INITIAL_DEEP_LINK_CHAT_ID
      ? new Set(["messages"])
      : INITIAL_DEEP_LINK_FACEOFF_ID
      ? new Set(["search"])
      : new Set(["home"])
  );

  useEffect(() => {
    if (INITIAL_DEEP_LINK_CHAT_ID) {
      activeChatTrackingService.setTab("messages");
      activeChatTrackingService.setActiveChat({ chatId: INITIAL_DEEP_LINK_CHAT_ID });
      navigationManager.resetTo({
        tab: "messages",
        selectedUserId: null,
        activeChatId: INITIAL_DEEP_LINK_CHAT_ID,
      });
      // Clean URL parameter without reloading so future manual refreshes behave normally
      if (typeof window !== "undefined" && window.history?.replaceState) {
        try {
          const cleanUrl = new URL(window.location.href);
          cleanUrl.searchParams.delete("chatId");
          window.history.replaceState({}, "", cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
        } catch {
          // INTENTIONAL: URL query cleanup via history.replaceState is optional.
        }
      }
    } else if (INITIAL_DEEP_LINK_FACEOFF_ID) {
      activeChatTrackingService.setTab("search");
      navigationManager.resetTo({
        tab: "search",
        selectedUserId: null,
        activeChatId: null,
      });
      if (typeof window !== "undefined" && window.history?.replaceState) {
        try {
          const cleanUrl = new URL(window.location.href);
          cleanUrl.searchParams.delete("faceoff");
          window.history.replaceState({}, "", cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
        } catch {
          // INTENTIONAL: Face-off URL query cleanup via history.replaceState is optional.
        }
      }
    }
  }, []);

  // Keep visited tabs rendered in memory for instantaneous 0ms native switching
  useEffect(() => {
    setVisitedTabs((prev) => {
      if (prev.has(currentTab)) return prev;
      const next = new Set(prev);
      next.add(currentTab);
      return next;
    });
  }, [currentTab]);

  // Sync navigation manager state with React state and active chat tracking
  useEffect(() => {
    activeChatTrackingService.setTab(selectedUserId ? "profile" : currentTab);
  }, [currentTab, selectedUserId]);

  useEffect(() => {
    const unsubscribe = navigationManager.onStateChange((state) => {
      const safeTab: TabType =
        !ENABLE_SKILL_BATTLE && state.tab === "battles" ? "home" : state.tab;
      setCurrentTab(safeTab);
      setSelectedUserId(state.selectedUserId || null);
      setActiveChatId(state.activeChatId || null);
      setIsChatOpen(Boolean(state.activeChatId));
      activeChatTrackingService.setTab(state.selectedUserId ? "profile" : safeTab);
      if (!state.activeChatId) {
        activeChatTrackingService.setActiveChat(null);
      }
    });
    return unsubscribe;
  }, []);

  const handleNavigateTab = useCallback((tab: TabType) => {
    const safeTab: TabType = !ENABLE_SKILL_BATTLE && tab === "battles" ? "home" : tab;
    setSelectedUserId(null);
    setCurrentTab(safeTab);
    setIsChatOpen(false);
    setActiveChatId(null);
    activeChatTrackingService.setActiveChat(null);
    activeChatTrackingService.setTab(safeTab);
    navigationManager.pushState({
      tab: safeTab,
      selectedUserId: null,
      activeChatId: null,
    });
  }, []);

  useEffect(() => {
    const onOpenChallenge = () => {
      handleNavigateTab("search");
    };
    window.addEventListener("swapskill:open-challenge", onOpenChallenge);
    window.addEventListener("swapskill:open-faceoff", onOpenChallenge);
    return () => {
      window.removeEventListener("swapskill:open-challenge", onOpenChallenge);
      window.removeEventListener("swapskill:open-faceoff", onOpenChallenge);
    };
  }, [handleNavigateTab]);

  const handleSelectUser = (userId: string) => {
    if (!firebaseUser) return;
    if (userId === firebaseUser.uid) {
      handleNavigateTab("profile");
    } else {
      navigationManager.pushState({
        tab: currentTab,
        selectedUserId: userId,
        activeChatId: null,
      });
    }
  };

  const handleOpenChatRoom = useCallback((chatId: string) => {
    if (!chatId) return;
    safePreload(() => import("./components/MessagesView"));
    setIsSplashFinished(true);
    setSelectedUserId(null);
    setVisitedTabs((prev) => {
      if (prev.has("messages")) return prev;
      const next = new Set(prev);
      next.add("messages");
      return next;
    });
    setCurrentTab("messages");
    setIsChatOpen(true);
    setActiveChatId(chatId);
    activeChatTrackingService.setTab("messages");
    activeChatTrackingService.setActiveChat({ chatId });
    if (Capacitor.isNativePlatform()) {
      void mobileForegroundService.clearChatNotifHistory(chatId);
    }
    navigationManager.pushState({
      tab: "messages",
      selectedUserId: null,
      activeChatId: chatId,
    });
  }, []);

  const handleCloseChat = useCallback(() => {
    setActiveChatId(prev => (prev !== null ? null : prev));
    setIsChatOpen(prev => (prev !== false ? false : prev));
    activeChatTrackingService.setActiveChat(null);
    navigationManager.replaceCurrentState({
      tab: "messages",
      selectedUserId: null,
      activeChatId: null,
    });
  }, []);

  const handleChatSelect = useCallback((chatId: string | null) => {
    setActiveChatId(prev => (prev !== chatId ? chatId : prev));
    setIsChatOpen(prev => (prev !== Boolean(chatId) ? Boolean(chatId) : prev));
    if (chatId) {
      if (Capacitor.isNativePlatform()) {
        void mobileForegroundService.clearChatNotifHistory(chatId);
      }
      navigationManager.pushState({
        tab: "messages",
        selectedUserId: null,
        activeChatId: chatId,
      });
    }
  }, []);

  const handleActiveChatChange = useCallback((hasActive: boolean, chatId: string | null) => {
    setIsChatOpen(prev => (prev !== hasActive ? hasActive : prev));
    setActiveChatId(prev => {
      const nextId = hasActive ? chatId : null;
      return prev !== nextId ? nextId : prev;
    });
  }, []);

  // Initial view preloading is staggered post-auth below to avoid saturating module fetches at startup

  // Global Content & Image Copy/Drag Protection (0 quota impact, preserves editable inputs)
  useEffect(() => {
    const isEditableOrAllowed = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      return Boolean(
        target.closest(
          'input, textarea, [contenteditable="true"], [data-allow-copy="true"]'
        )
      );
    };

    const handleDragStart = (e: DragEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLImageElement ||
        target instanceof HTMLAnchorElement ||
        target instanceof SVGElement ||
        !isEditableOrAllowed(target)
      ) {
        e.preventDefault();
      }
    };

    const handleContextMenu = (e: MouseEvent) => {
      const target = e.target;
      if (target instanceof HTMLImageElement || target instanceof HTMLVideoElement) {
        e.preventDefault();
        return;
      }
      if (!isEditableOrAllowed(target)) {
        e.preventDefault();
      }
    };

    const handleSelectStart = (e: Event) => {
      if (!isEditableOrAllowed(e.target)) {
        e.preventDefault();
      }
    };

    const handleCopyOrCut = (e: ClipboardEvent) => {
      if (!isEditableOrAllowed(e.target) && !isEditableOrAllowed(document.activeElement)) {
        e.preventDefault();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();

      // Always block page save / view-source / print scraping shortcuts
      if (key === "s" || key === "u" || key === "p") {
        e.preventDefault();
        return;
      }

      // Block Ctrl+C / Ctrl+X / Ctrl+A outside actual text inputs or explicit copy zones
      if (key === "c" || key === "x" || key === "a") {
        if (!isEditableOrAllowed(e.target) && !isEditableOrAllowed(document.activeElement)) {
          e.preventDefault();
        }
      }
    };

    document.addEventListener("dragstart", handleDragStart, true);
    document.addEventListener("contextmenu", handleContextMenu, true);
    document.addEventListener("selectstart", handleSelectStart, true);
    document.addEventListener("copy", handleCopyOrCut, true);
    document.addEventListener("cut", handleCopyOrCut, true);
    document.addEventListener("keydown", handleKeyDown, true);

    return () => {
      document.removeEventListener("dragstart", handleDragStart, true);
      document.removeEventListener("contextmenu", handleContextMenu, true);
      document.removeEventListener("selectstart", handleSelectStart, true);
      document.removeEventListener("copy", handleCopyOrCut, true);
      document.removeEventListener("cut", handleCopyOrCut, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, []);

  // Invoke the security and device tracking engine
  useSecurityTracker(firebaseUser);

  const currentUserProfileRef = useRef(currentUserProfile);
  currentUserProfileRef.current = currentUserProfile;
  const userProfileExistsRef = useRef(userProfileExists);
  userProfileExistsRef.current = userProfileExists;
  const checkedProfileUidRef = useRef<string | null>(null);

  // If live profile listener resolves substantive identity, confirm existence without re-running loading gate
  useEffect(() => {
    if (firebaseUser?.uid && currentUserProfile && hasSubstantiveProfileIdentity(currentUserProfile)) {
      checkedProfileUidRef.current = firebaseUser.uid;
      setUserProfileExists(true);
      setLoadingProfileCheck(false);
    }
  }, [firebaseUser?.uid, currentUserProfile]);

  useEffect(() => {
    if (
      firebaseUser?.uid &&
      currentUserProfile &&
      currentUserProfile.uid === firebaseUser.uid &&
      currentUserProfile.ageConfirmed18Plus !== true &&
      peekPendingAge18Confirmation(firebaseUser.uid)
    ) {
      void recordUserAge18Confirmation(firebaseUser.uid).then((saved) => {
        if (saved) {
          setProfileInCache({
            ...currentUserProfile,
            ageConfirmed18Plus: true,
            ageConfirmedAt: new Date(),
          });
        }
      });
    }
  }, [firebaseUser?.uid, currentUserProfile, setProfileInCache]);

  // 1. Check if user document exists in Firestore on authentication (runs once per verified uid)
  useEffect(() => {
    const uid = firebaseUser?.uid;
    if (!uid) {
      checkedProfileUidRef.current = null;
      setUserProfileExists(null);
      setLoadingProfileCheck(false);
      return;
    }

    if (!isEmailVerified || needsGoogleCredentialSetup(firebaseUser) || isAccountDeactivated) {
      setLoadingProfileCheck(false);
      return;
    }

    // Never re-trigger profile existence check or SplashScreen once resolved for this uid
    if (
      checkedProfileUidRef.current === uid &&
      userProfileExistsRef.current !== null
    ) {
      return;
    }

    const cachedSelf = currentUserProfileRef.current;
    if (cachedSelf && hasSubstantiveProfileIdentity(cachedSelf)) {
      checkedProfileUidRef.current = uid;
      setUserProfileExists(true);
      setLoadingProfileCheck(false);
      return;
    }

    let isCancelled = false;

    async function checkProfile() {
      setLoadingProfileCheck(true);
      let timerId: any = null;
      try {
        const userDocRef = doc(db, "users", uid);
        
        // Try reading from cache first for fast load (only short-circuit on substantive profile)
        try {
          const cachedSnap = await getDocFromCache(userDocRef);
          if (!isCancelled && cachedSnap.exists()) {
            const profileData = normalizeUserProfile(cachedSnap.data(), cachedSnap.id);
            if (hasSubstantiveProfileIdentity(profileData)) {
              checkedProfileUidRef.current = uid;
              setProfileInCache(profileData);
              setUserProfileExists(true);
              setLoadingProfileCheck(false);
              return;
            }
          }
        } catch (_) {
          // Cache miss, proceed to server
        }

        const timeoutPromise = new Promise<null>((_, reject) => {
          timerId = setTimeout(() => reject(new Error("Timeout")), 10000);
        });

        const resolved = await Promise.race([
          getUserDocWithLegacyFallback(uid),
          timeoutPromise
        ]);

        if (isCancelled) return;
        
        if (resolved?.data) {
          checkedProfileUidRef.current = uid;
          setProfileInCache(resolved.data);
          setUserProfileExists(true);
        } else {
          // Fallback: Check if an existing profile exists with this user's email in primary or legacy DB
          if (firebaseUser?.email) {
            const cleanEmail = firebaseUser.email.trim().toLowerCase();
            const matchedByEmail = await findUserByFieldWithLegacy("email", cleanEmail).catch((err) => {
              logWarn("auth.legacyProfileLookup", err);
              return null;
            });
            if (isCancelled) return;
            if (matchedByEmail?.data) {
              checkedProfileUidRef.current = uid;
              const existingData = normalizeUserProfile(matchedByEmail.data, uid);
              setProfileInCache(existingData);
              setUserProfileExists(true);
              return;
            }
          }
          // Only if this user genuinely has no existing profile document
          checkedProfileUidRef.current = uid;
          setUserProfileExists(false);
        }
      } catch (err: any) {
        if (isCancelled) return;
        const meta = getFirestoreDbMeta(db);
        logProfileDiagnostic({
          stage: "App:checkProfile:error",
          uid,
          projectId: meta.projectId,
          databaseId: meta.databaseId,
          errorCode: err?.code,
          errorMessage: err?.message,
        });
        if (err?.message === "Timeout") {
          console.warn("[App Profile Check] Profile check timed out, continuing with default state.");
        } else {
          console.error("Error checking Firestore profile:", err);
        }
        // If an error happens, default to true if user already has an auth profile
        checkedProfileUidRef.current = uid;
        setUserProfileExists(Boolean(firebaseUser?.displayName || firebaseUser?.email));
      } finally {
        if (timerId) clearTimeout(timerId);
        if (!isCancelled) {
          setLoadingProfileCheck(false);
        }
      }
    }
    
    void checkProfile();

    return () => {
      isCancelled = true;
    };
  }, [firebaseUser?.uid, isEmailVerified, authVerificationVersion, setProfileInCache]);

  // 2. Compute Badges from Cached Lists - ZERO extra Firestore listeners
  const unreadMessages = useMemo(() => {
    if (!firebaseUser) return 0;
    let unread = 0;
    chats.forEach((chat) => {
      if (chat.requestDeletedBy?.includes(firebaseUser.uid)) return;
      if (isPendingMessageRequestForUser(chat, firebaseUser.uid)) return;
      if (chat.unreadCount && chat.unreadCount[firebaseUser.uid] > 0) {
        unread += chat.unreadCount[firebaseUser.uid];
      }
    });
    return unread;
  }, [chats, firebaseUser]);

  // Session Alarm & Starting Soon Notification State
  const [activeAlarm, setActiveAlarm] = useState<ActiveAlarmState | null>(null);
  const [showPermissionPrompt, setShowPermissionPrompt] = useState(false);
  const [showFullScreenAlertPrompt, setShowFullScreenAlertPrompt] = useState(false);
  const [showExactAlarmPrompt, setShowExactAlarmPrompt] = useState(false);
  const [appToast, setAppToast] = useState<{ message: string; type: "success" | "error" | "info" } | null>(null);
  const awaitingFullScreenResultRef = useRef(false);
  const fsiCheckedSessionRef = useRef(false);
  const [dismissedTopBanners, setDismissedTopBanners] = useState<Record<string, boolean>>({});

  // Real-time Incoming Live Swap Call State
  const [incomingCall, setIncomingCall] = useState<CallSignalingData | null>(null);
  const [pendingCallConnecting, setPendingCallConnecting] = useState<{
    callId?: string;
    partnerName?: string;
    partnerPhoto?: string;
  } | null>(() =>
    INITIAL_COLD_CALL_INTENT.isCallLaunch && INITIAL_COLD_CALL_INTENT.isAutoAccept
      ? {
          callId: INITIAL_COLD_CALL_INTENT.callId,
          partnerName: INITIAL_COLD_CALL_INTENT.callerName || "Swap Partner",
          partnerPhoto: INITIAL_COLD_CALL_INTENT.callerPhoto,
        }
      : null
  );
  const [activeAcceptedCall, setActiveAcceptedCall] = useState<{
    sessionId: string;
    partnerName: string;
    partnerPhoto?: string;
    partnerUid?: string;
    skillName?: string;
    incomingCallId?: string;
    isCaller?: boolean;
    initialCallType?: "video" | "audio";
    conversationId?: string;
    sessionDuration?: number;
    scheduledTime?: any;
    sessionEndTime?: any;
    isLiveSwap?: boolean;
    previewStream?: MediaStream | null;
  } | null>(null);

  const incomingCallRef = useRef(incomingCall);
  incomingCallRef.current = incomingCall;
  const activeAcceptedCallRef = useRef(activeAcceptedCall);
  activeAcceptedCallRef.current = activeAcceptedCall;
  const handledAcceptedCallIdsRef = useRef<Set<string>>(new Set());

  // Evaluates incoming calls while user is in/initiating a call:
  // 1) Mutual simultaneous glare with same partner -> deterministic tie-break seamlessly connects ONE call
  // 2) 3rd-party call while busy -> authoritatively responds with user_busy without disturbing active call
  const handleActiveCallCollision = useCallback(
    (call: Partial<CallSignalingData>, activeUid: string): boolean => {
      const effectiveCallId = call.id || (call as any).callId;
      if (!effectiveCallId) return true;

      const ctx = callSignalingService.getActiveCallContext();
      const currModalCall = activeAcceptedCallRef.current;
      const activeSession = activeCallSessionService.getActiveSession();
      const pendingPromptCall = incomingCallRef.current;

      const currentCallId = ctx.callId || currModalCall?.incomingCallId || activeSession?.callId || null;
      if (
        currentCallId === effectiveCallId ||
        callSignalingService.isCallAccepted(effectiveCallId) ||
        callSignalingService.isCallTerminated(effectiveCallId)
      ) {
        return true;
      }

      const hasOngoingCall = Boolean(
        currModalCall || activeCallSessionService.hasActiveCall() || callSignalingService.isUserInCall()
      );

      // User already has an incoming ring dialog on screen from someone else -> verify prompt is live before marking 3rd party busy
      if (!hasOngoingCall && pendingPromptCall) {
        const promptCallId = pendingPromptCall.id || (pendingPromptCall as any).callId;
        if (promptCallId === effectiveCallId) {
          return true;
        }
        const promptTs =
          parseCallTimestampMs((pendingPromptCall as any).createdTimestamp) ??
          parseCallTimestampMs(pendingPromptCall.createdAt);
        const isPromptStaleOrDead =
          !isValidCallId(promptCallId) ||
          callSignalingService.isCallTerminated(promptCallId) ||
          (promptTs !== null && Date.now() - promptTs > INCOMING_CALL_MAX_AGE_MS);
        if (isPromptStaleOrDead) {
          setIncomingCall(null);
          return false;
        }
        if (call.callerId && pendingPromptCall.callerId !== call.callerId) {
          console.log(`[App] Incoming ring already visible; marking 3rd-party call ${effectiveCallId} busy`);
          callSignalingService.markCallBusy(effectiveCallId, call.sessionId, call.callerId);
          return true;
        }
        return false;
      }

      if (!hasOngoingCall) {
        return false;
      }

      const currentSessionId = ctx.sessionId || currModalCall?.sessionId || activeSession?.sessionId || null;
      const currentPartnerUid = ctx.partnerUid || currModalCall?.partnerUid || activeSession?.partnerUid || "";
      const currentIsCaller = Boolean(
        currModalCall ? currModalCall.isCaller : ctx.isCaller || activeSession?.isCaller
      );
      const isConnected = Boolean(ctx.isConnected || activeSession?.callStage === "connected");

      const isSamePartner = Boolean(
        (call.callerId && currentPartnerUid && call.callerId === currentPartnerUid) ||
        (call.sessionId && currentSessionId && call.sessionId === currentSessionId && call.callerId !== activeUid)
      );

      // Simultaneous mutual glare (both users pressed Call at the same time before connecting)
      if (currentIsCaller && !isConnected && isSamePartner && call.callerId) {
        const decision = resolveMutualGlare(activeUid, call.callerId, isConnected);
        if (decision === "keep_outgoing") {
          console.log(
            `[App] Glare resolution: keeping self outgoing call ${currentCallId} over ${effectiveCallId}`
          );
          callSignalingService.markCallHandled(effectiveCallId);
          return true;
        }

        if (decision === "switch_to_incoming") {
          console.log(
            `[App] Glare resolution: merging redundant outgoing call ${currentCallId} into partner call ${effectiveCallId}`
          );
          if (currentCallId) {
            stopAllCallSounds(currentCallId);
          }
          callSignalingService.markCallAccepted(effectiveCallId);
          setIncomingCall(null);

          if (currentCallId && currentCallId !== effectiveCallId) {
            callSignalingService
              .cancelCallForGlareMerge(currentCallId, currentSessionId || undefined)
              .catch((err) => {
                logWarn("call.glareMerge.cancel", err);
              });
          }

          const isLiveSwap = Boolean(
            currModalCall?.isLiveSwap ||
            (call.sessionId && !call.sessionId.startsWith("chat_") && call.skillName !== "Chat Call")
          );
          const mergedSessionId = call.sessionId || currentSessionId || effectiveCallId;

          setActiveAcceptedCall((prev) => ({
            sessionId: mergedSessionId,
            partnerName: prev?.partnerName || call.callerName || "Partner",
            partnerPhoto: prev?.partnerPhoto || call.callerPhoto,
            partnerUid: prev?.partnerUid || call.callerId || "",
            skillName: prev?.skillName || call.skillName || (isLiveSwap ? "Live Swap Call" : "Chat Call"),
            incomingCallId: effectiveCallId,
            isCaller: false,
            initialCallType: prev?.initialCallType || call.callType || "video",
            conversationId: prev?.conversationId || call.conversationId,
            sessionDuration: prev?.sessionDuration,
            scheduledTime: prev?.scheduledTime,
            sessionEndTime: prev?.sessionEndTime,
            isLiveSwap,
          }));

          callSignalingService
            .acceptCall(effectiveCallId)
            .then((res) => {
              if (!res.accepted) {
                console.log(`[App] Aborting glare-merged call ${effectiveCallId}: status=${res.status}`);
                stopAllCallSounds(effectiveCallId);
                callSignalingService.markCallTerminated(effectiveCallId, mergedSessionId);
                callSignalingService.resetCallState(effectiveCallId);
                activeCallSessionService.endActiveCallExplicitly("Call was cancelled by caller", effectiveCallId);
                mobileForegroundService.stopCallForegroundService(effectiveCallId).catch((err) => {
                  logWarn("call.foregroundService.stop", err);
                });
                setActiveAcceptedCall((curr) =>
                  curr && curr.incomingCallId === effectiveCallId ? null : curr
                );
                restoreAndroidLockScreenAfterCall();
              }
            })
            .catch((err) => {
              logWarn("call.accept", err);
            });
          return true;
        }
      }

      // Third-party caller OR already connected -> return busy cleanly without disturbing live call
      console.log(`[App] User is currently in an active call; marking incoming call ${effectiveCallId} busy`);
      callSignalingService.markCallBusy(effectiveCallId, call.sessionId, call.callerId);
      return true;
    },
    []
  );

  // Post-Session Summary (Paused / Completed + Rating) & Verified Certificate Modals
  const [postSessionOutcome, setPostSessionOutcome] = useState<PostSessionOutcomeMeta | null>(null);
  const [postSessionCert, setPostSessionCert] = useState<Session | null>(null);
  const pauseSessionSkipDismissRef = useRef<string | null>(null);

  // Register top-level back handlers for modals
  useBackHandler(Boolean(incomingCall), () => {
    setIncomingCall(null);
    if (!activeAcceptedCallRef.current) {
      restoreAndroidLockScreenAfterCall();
    }
  });
  useBackHandler(Boolean(activeAlarm), () => {
    setActiveAlarm(null);
  });
  useBackHandler(showPermissionPrompt, () => {
    setShowPermissionPrompt(false);
  });
  useBackHandler(Boolean(postSessionOutcome), () => {
    setPostSessionOutcome(null);
  });
  useBackHandler(Boolean(postSessionCert), () => {
    setPostSessionCert(null);
  });

  // Register background ServiceWorker and native mobile lifecycle on startup
  useEffect(() => {
    registerServiceWorker().catch((err) => {
      logWarn("pwa.serviceWorker.register", err);
    });

    // Initialize mobile core services
    mobileLifecycleService.init();
    mobileNetworkService.init().catch((err) => {
      logWarn("network.init", err);
    });
    captureWebReferralFromUrl();
    const unsubReferralCaptured = mobileForegroundService.onReferralCapturedNatively((pending) => {
      if (pending?.referralCode) {
        const saved = savePendingReferralAttribution(
          pending.referralCode,
          pending.attributionSource === "play_install_referrer" ? "play_install_referrer" : "app_link",
          true
        );
        const activeUser = auth.currentUser;
        if (
          saved &&
          activeUser?.uid &&
          isUserEmailVerifiedOrTrusted(activeUser) &&
          !needsGoogleCredentialSetup(activeUser)
        ) {
          void retryPendingReferralAttribution(activeUser);
        }
      }
    });

    const waitForAuthReadyBeforeJoin = async (maxWaitMs = 8000) => {
      if (auth.currentUser) return auth.currentUser;
      return new Promise<any | null>((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        let unsub: (() => void) | undefined;
        const finish = (u: any | null) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (typeof unsub === "function") {
            try {
              unsub();
            } catch (_) {
              // INTENTIONAL: Auth readiness listener unsubscribe during cleanup.
            }
          }
          resolve(u);
        };
        timer = setTimeout(() => finish(auth.currentUser || null), maxWaitMs);
        if (typeof (auth as any).authStateReady === "function") {
          Promise.resolve((auth as any).authStateReady())
            .then(() => {
              if (auth.currentUser) finish(auth.currentUser);
            })
            .catch((err) => {
              logWarn("auth.stateReady", err);
            });
        }
        try {
          unsub = auth.onAuthStateChanged((u) => {
            if (u) finish(u);
          });
        } catch (_) {
          finish(auth.currentUser || null);
        }
      });
    };

    const attachAcceptedCallDirectly = async (callInfo: {
      callId: string;
      sessionId?: string;
      callerId?: string;
      callerName?: string;
      callerPhoto?: string;
      callType?: "video" | "audio";
      skillName?: string;
      conversationId?: string;
    }) => {
      const targetCallId = typeof callInfo.callId === "string" ? callInfo.callId.trim() : "";
      const targetSessionId = callInfo.sessionId || targetCallId;
      if (!isValidCallId(targetCallId) || targetCallId.startsWith("test_")) {
        return;
      }
      if (callSignalingService.isCallTerminated(targetCallId)) {
        stopAllCallSounds(targetCallId);
        setIncomingCall((curr) => (curr && (curr.id === targetCallId || (curr as any).callId === targetCallId) ? null : curr));
        if (Capacitor.isNativePlatform()) {
          mobileForegroundService.clearPendingAcceptedCall(targetCallId).catch((err) => {
            logWarn("call.pendingClear", err);
          });
        }
        if (!activeAcceptedCallRef.current || activeAcceptedCallRef.current.incomingCallId === targetCallId) {
          restoreAndroidLockScreenAfterCall();
        }
        return;
      }

      // Idempotency guard: prevent native event + getPendingAcceptedCall() + deep link from processing same callId twice
      if (
        handledAcceptedCallIdsRef.current.has(targetCallId) ||
        activeAcceptedCallRef.current?.incomingCallId === targetCallId
      ) {
        setActiveAcceptedCall((prev) => {
          if (!prev || prev.incomingCallId !== targetCallId) return prev;
          return {
            ...prev,
            partnerName:
              (!prev.partnerName || prev.partnerName === "Swap Partner") && callInfo.callerName
                ? callInfo.callerName
                : prev.partnerName,
            partnerPhoto: prev.partnerPhoto || callInfo.callerPhoto,
            partnerUid: prev.partnerUid || callInfo.callerId || "",
            skillName: prev.skillName || callInfo.skillName,
            conversationId: prev.conversationId || callInfo.conversationId,
          };
        });
        return;
      }
      handledAcceptedCallIdsRef.current.add(targetCallId);
      callSignalingService.markCallAccepted(targetCallId);

      console.log(`[CALL_NATIVE_ACCEPT] callId=${targetCallId} sessionId=${targetSessionId}`);

      safePreload(() => import("./components/ChatCallModal"));
      safePreload(() => import("./components/LiveSwapCallModal"));
      setLaunchProbeDone(true);
      setIsSplashFinished(true);
      setIsCallLaunchStartup(true);
      setCheckingNativeCallLaunch(false);
      setPendingCallConnecting({
        callId: targetCallId,
        partnerName: callInfo.callerName || "Swap Partner",
        partnerPhoto: callInfo.callerPhoto,
      });
      stopAllCallSounds(targetCallId);
      setIncomingCall(null);

      // Wait for Firebase Auth restoration before Firestore acceptance transaction or WebRTC call join
      const restoredUser = await waitForAuthReadyBeforeJoin(8000);
      if (!restoredUser) {
        console.warn(`[CALL_NATIVE_ACCEPT] Auth not restored yet for callId=${targetCallId}; keeping pending accepted state intact for retry.`);
        handledAcceptedCallIdsRef.current.delete(targetCallId);
        callSignalingService.resetCallState(targetCallId);
        setPendingCallConnecting((curr) => (curr?.callId === targetCallId ? null : curr));
        setIsCallLaunchStartup(false);
        return;
      }
      if (callSignalingService.isCallTerminated(targetCallId)) {
        stopAllCallSounds(targetCallId);
        setPendingCallConnecting((curr) => (curr?.callId === targetCallId ? null : curr));
        setIsCallLaunchStartup(false);
        if (Capacitor.isNativePlatform()) {
          mobileForegroundService.clearPendingAcceptedCall(targetCallId).catch((err) => {
            logWarn("call.pendingClear", err);
          });
        }
        if (!activeAcceptedCallRef.current || activeAcceptedCallRef.current.incomingCallId === targetCallId) {
          restoreAndroidLockScreenAfterCall();
        }
        return;
      }

      console.log(`[CALL_ATTACH] callId=${targetCallId} sessionId=${targetSessionId}`);

      void WebRTCService.fetchIceServers().catch((err) => {
        logWarn("webrtc.iceServers.callAttach", err);
      });

      callSignalingService.markCallAccepted(targetCallId);
      callSignalingService.registerActiveCall(targetSessionId, targetCallId, {
        partnerUid: callInfo.callerId || "",
        isCaller: false,
      });

      const isLiveSwap = Boolean(
        targetSessionId &&
        !targetSessionId.startsWith("chat_") &&
        callInfo.skillName !== "Chat Call"
      );

      setActiveAcceptedCall({
        sessionId: targetSessionId,
        partnerName: callInfo.callerName || "Swap Partner",
        partnerPhoto: callInfo.callerPhoto,
        partnerUid: callInfo.callerId || "",
        skillName: callInfo.skillName || (isLiveSwap ? "Live Swap Call" : "Chat Call"),
        incomingCallId: targetCallId,
        isCaller: false,
        initialCallType: callInfo.callType || "video",
        conversationId: callInfo.conversationId,
        isLiveSwap,
      });
      setPendingCallConnecting(null);

      // Clear native pending state ONLY after Auth is ready and call has been handed off to joining flow
      if (Capacitor.isNativePlatform()) {
        mobileForegroundService.clearPendingAcceptedCall(targetCallId).catch((err) => {
          logWarn("call.pendingClear", err);
        });
      }

      callSignalingService
        .acceptCall(targetCallId)
        .then((res) => {
          const isTerminalStatus =
            res.status === "ended" ||
            res.status === "cancelled" ||
            res.status === "rejected" ||
            res.status === "missed" ||
            res.status === "not_found" ||
            res.status === "busy";
          if (!res.accepted && isTerminalStatus) {
            console.log(`[App] Aborting direct-accepted call ${targetCallId}: caller already terminated (${res.status})`);
            stopAllCallSounds(targetCallId);
            callSignalingService.markCallTerminated(targetCallId, targetSessionId);
            callSignalingService.resetCallState(targetCallId);
            activeCallSessionService.endActiveCallExplicitly("Call was cancelled by caller", targetCallId);
            mobileForegroundService.stopCallForegroundService(targetCallId).catch((err) => {
              logWarn("call.foregroundService.stop", err);
            });
              setActiveAcceptedCall((curr) =>
                curr && (curr.incomingCallId === targetCallId || curr.sessionId === targetCallId) ? null : curr
              );
              setIsCallLaunchStartup(false);
              restoreAndroidLockScreenAfterCall();
            }
          })
          .catch((err) => {
            logWarn("call.accept", err);
          });

      // Hydrate any missing caller details from Firestore call doc in background
      if (!callInfo.callerId || !callInfo.callerName || !callInfo.callerPhoto || !callInfo.sessionId) {
        callSignalingService.getCall(targetCallId).then((callData) => {
          if (callData) {
            const st = (callData.status || "") as string;
            if (st === "ended" || st === "cancelled" || st === "rejected" || st === "missed") {
              stopAllCallSounds(targetCallId);
              callSignalingService.markCallTerminated(targetCallId, targetSessionId);
              callSignalingService.resetCallState(targetCallId);
              activeCallSessionService.endActiveCallExplicitly("Call was cancelled by caller", targetCallId);
              mobileForegroundService.stopCallForegroundService(targetCallId).catch((err) => {
                logWarn("call.foregroundService.stop", err);
              });
              setActiveAcceptedCall((curr) =>
                curr && (curr.incomingCallId === targetCallId || curr.sessionId === targetCallId) ? null : curr
              );
              setIsCallLaunchStartup(false);
              restoreAndroidLockScreenAfterCall();
              return;
            }
            setActiveAcceptedCall((prev) => {
              if (!prev || prev.incomingCallId !== targetCallId) return prev;
              const resolvedSessionId = prev.sessionId || callData.sessionId || targetCallId;
              const resolvedIsLiveSwap = prev.isLiveSwap ?? Boolean(resolvedSessionId && !resolvedSessionId.startsWith("chat_") && callData.skillName !== "Chat Call");
              return {
                ...prev,
                sessionId: resolvedSessionId,
                partnerName: (!prev.partnerName || prev.partnerName === "Swap Partner") ? (callData.callerName || "Swap Partner") : prev.partnerName,
                partnerPhoto: prev.partnerPhoto || callData.callerPhoto,
                partnerUid: prev.partnerUid || callData.callerId || "",
                skillName: prev.skillName || callData.skillName || (resolvedIsLiveSwap ? "Live Swap Call" : "Chat Call"),
                conversationId: prev.conversationId || callData.conversationId,
                initialCallType: prev.initialCallType || callData.callType || "video",
                isLiveSwap: resolvedIsLiveSwap,
              };
            });
          }
        }).catch((err) => {
          logWarn("call.hydrate.read", err);
        });
      }
    };

    // Initialize native deep link and notification tap routing
    mobileDeepLinkService.init(async (route) => {
      console.log("[App] Deep link received:", route);
      if (route.type === "call" && route.callId) {
        try {
          // If the call was already accepted natively or autoAccept is requested, join immediately!
          if (route.alreadyAccepted || route.autoAccept || route.autoJoinLive) {
            attachAcceptedCallDirectly({
              callId: route.callId,
              sessionId: route.sessionId,
              callerId: route.callerId,
              callerName: route.callerName,
              callerPhoto: route.callerPhoto,
              callType: route.callType,
              skillName: route.skillName,
              conversationId: route.conversationId,
            });
            return;
          }

          let currentUid = auth.currentUser?.uid;
          if (!currentUid) {
            try {
              currentUid = safeLocalStorage.getItem("current_user_id") || undefined;
            } catch (_) {
              // INTENTIONAL: Fallback localStorage user ID lookup is optional.
            }
          }

          const callDoc = await getDoc(doc(db, "calls", route.callId));
          if (callDoc.exists()) {
            const callData = { ...callDoc.data(), id: callDoc.id } as CallSignalingData;

            if (currentUid && callData.receiverId && callData.receiverId !== currentUid) {
              console.warn("[App] Rejected call deep link: current user is not receiver of call:", route.callId);
              return;
            }

            const rawCreatedAt = callData.createdAt as any;
            const callCreatedTime = rawCreatedAt?.toMillis
              ? rawCreatedAt.toMillis()
              : rawCreatedAt?.seconds
              ? rawCreatedAt.seconds * 1000
              : typeof rawCreatedAt === "number"
              ? rawCreatedAt
              : 0;

            if (callCreatedTime > 0 && Date.now() - callCreatedTime > INCOMING_CALL_MAX_AGE_MS) {
              console.warn("[App] Rejected call deep link: call invitation has expired.");
              return;
            }

            const isCallActive =
              callData.status === "calling" ||
              callData.status === "ringing" ||
              callData.status === "accepting" ||
              callData.status === "connecting";

            if (isCallActive) {
              if (route.autoJoinLive || route.autoAccept || route.alreadyAccepted) {
                attachAcceptedCallDirectly({
                  callId: callData.id,
                  sessionId: callData.sessionId || route.sessionId,
                  callerId: callData.callerId || route.callerId,
                  callerName: callData.callerName || route.callerName,
                  callerPhoto: callData.callerPhoto || route.callerPhoto,
                  callType: callData.callType || route.callType,
                  skillName: callData.skillName || route.skillName,
                  conversationId: callData.conversationId || route.conversationId,
                });
              } else {
                setIncomingCall(callData);
              }
            }
          }
        } catch (err) {
          console.warn("[App] Error loading call from deep link:", err);
        }
      } else if (route.type === "faceoff" && route.faceOffBattleId) {
        try {
          safeLocalStorage.setItem("swap_pending_faceoff_id", route.faceOffBattleId);
          if (route.openComments) {
            safeLocalStorage.setItem("swap_pending_faceoff_open_comments", "true");
          } else {
            safeLocalStorage.removeItem("swap_pending_faceoff_open_comments");
          }
          window.dispatchEvent(
            new CustomEvent("swapskill:open-faceoff", {
              detail: {
                battleId: route.faceOffBattleId,
                openComments: Boolean(route.openComments),
              },
            })
          );
        } catch {
          // INTENTIONAL: Fallback storage for deep-linked face-off post is optional.
        }
        handleNavigateTab("search");
      } else if (route.type === "live_call" || route.type === "session") {
        handleNavigateTab("sessions");
      } else if (route.type === "chat" && route.chatId) {
        setSelectedUserId(null);
        handleOpenChatRoom(route.chatId);
      }
    });

    // Check for pending pre-accepted call and direct notification chat launches on Android
    const cleanupNativeBridges: (() => void)[] = [];
    if (Capacitor.isNativePlatform()) {
      const handleNativeAcceptedCall = (pendingCall: any) => {
        if (pendingCall && (pendingCall.hasPendingCall || pendingCall.alreadyAccepted) && pendingCall.callId) {
          void attachAcceptedCallDirectly({
            callId: pendingCall.callId,
            sessionId: pendingCall.sessionId,
            callerId: pendingCall.callerId,
            callerName: pendingCall.callerName,
            callerPhoto: pendingCall.callerPhoto,
            callType: pendingCall.callType,
            skillName: pendingCall.skillName,
            conversationId: pendingCall.conversationId,
          });
        }
        return pendingCall;
      };

      // 1. Register native event listener FIRST so no warm/cold transition event is missed
      cleanupNativeBridges.push(
        mobileForegroundService.onCallAcceptedNatively(handleNativeAcceptedCall)
      );

      // 2. Only AFTER listener registration, check pending pre-accepted call and release startup hold cleanly
      const pendingPromise = mobileForegroundService.getPendingAcceptedCall().then(handleNativeAcceptedCall)
        .catch((err) => {
          console.warn("[App] Failed to check pending pre-accepted call:", err);
          return null;
        });

      const callKitPromise = mobileCallKitService.isSupported()
        ? mobileCallKitService.getPendingCallAction().catch((err) => {
            logWarn("callKit.pendingAction.read", err);
            return null;
          })
        : Promise.resolve(null);

      const launchUrlPromise = CapApp.getLaunchUrl().catch((err) => {
        logWarn("deepLink.launchUrl.read", err);
        return null;
      });

      const launchGuardTimer = setTimeout(() => {
        setCheckingNativeCallLaunch(false);
        setLaunchProbeDone(true);
      }, 600);

      Promise.allSettled([pendingPromise, callKitPromise, launchUrlPromise]).then((results) => {
        clearTimeout(launchGuardTimer);
        const pendingCall = results[0].status === "fulfilled" ? (results[0].value as any) : null;
        const callKitAction = results[1].status === "fulfilled" ? (results[1].value as any) : null;
        const launchUrl = results[2].status === "fulfilled" ? (results[2].value as any) : null;
        const hasNativeCall =
          Boolean(pendingCall && (pendingCall.hasPendingCall || pendingCall.alreadyAccepted) && pendingCall.callId && !String(pendingCall.callId).startsWith("test_")) ||
          Boolean(callKitAction && callKitAction.hasAction && callKitAction.callId) ||
          Boolean(launchUrl?.url && /^swapskill:\/\/call\//i.test(launchUrl.url));
        if (hasNativeCall) {
          safePreload(() => import("./components/ChatCallModal"));
          safePreload(() => import("./components/LiveSwapCallModal"));
          setIsSplashFinished(true);
          setIsCallLaunchStartup(true);
        }
        setCheckingNativeCallLaunch(false);
        setLaunchProbeDone(true);
      });

      // Direct-to-chat open fallback (guarantees opening inside exact chat on cold/warm native notification tap)
      mobileForegroundService.getPendingChatOpen().then((pendingChatId) => {
        if (pendingChatId) {
          handleOpenChatRoom(pendingChatId);
        }
      }).catch((err) => {
        logWarn("deepLink.pendingChat.read", err);
      });

      cleanupNativeBridges.push(
        mobileForegroundService.onChatOpenedNatively((chatId) => {
          handleOpenChatRoom(chatId);
        }),
        mobileForegroundService.onChatMutedNatively((chatId) => {
          if (chatId) muteChat(chatId);
        }),
        mobileForegroundService.onChatMarkedReadNatively((chatId) => {
          if (chatId) {
            window.dispatchEvent(
              new CustomEvent("swapskill_chat_marked_read", { detail: { chatId } })
            );
          }
        })
      );
    }

    // Listen for Service Worker background notification clicks, inline replies, and actions
    let swCleanup: (() => void) | undefined;
    if (typeof window !== "undefined" && "serviceWorker" in navigator) {
      const handleMessage = (event: MessageEvent) => {
        const msg = event.data;
        if (!msg || !msg.type) return;

        if (msg.type === "NAVIGATE_LIVE_SESSION" || msg.type === "NAVIGATE_SESSION") {
          setIsSplashFinished(true);
          setSelectedUserId(null);
          setCurrentTab("sessions");
        } else if (msg.type === "NAVIGATE_NOTIFICATION") {
          if (msg.chatId) {
            const p = msg.data || {};
            const rawBody = p.fullMessage || p.body || p.message || "";
            if (rawBody) {
              window.dispatchEvent(
                new CustomEvent("swapskill_sync_message_from_push", {
                  detail: {
                    chatId: msg.chatId,
                    senderId: p.senderId || "",
                    message: p.body || p.message || rawBody,
                    fullMessage: rawBody,
                    senderName: p.senderName || p.title || "New Message",
                    senderPhoto: p.senderPhoto || p.icon || "",
                    messageId: p.messageId || "",
                    createdAtMs: Number(p.createdAtMs) || Date.now(),
                  },
                })
              );
            }
            handleOpenChatRoom(msg.chatId);
          } else if (msg.callId) {
            mobileDeepLinkService.processDeepLinkUrl(
              `swapskill://call/${msg.callId}?sessionId=${msg.sessionId || ""}${msg.autoAccept ? "&autoAccept=true" : ""}`
            );
          } else if (msg.sessionId) {
            setIsSplashFinished(true);
            setSelectedUserId(null);
            setCurrentTab("sessions");
          }
        } else if (msg.type === "MUTE_CHAT" && msg.chatId) {
          muteChat(msg.chatId);
        } else if (msg.type === "MARK_CHAT_READ" && msg.chatId) {
          window.dispatchEvent(
            new CustomEvent("swapskill_chat_marked_read", { detail: { chatId: msg.chatId } })
          );
        } else if (msg.type === "MESSAGE_REPLIED" && msg.chatId && msg.text) {
          window.dispatchEvent(
            new CustomEvent("swapskill_message_replied", {
              detail: {
                chatId: msg.chatId,
                messageId: msg.messageId,
                text: msg.text,
                timestamp: msg.timestamp,
              },
            })
          );
          if (msg.needsSync) {
            void sendNotificationReply({
              chatId: msg.chatId,
              text: msg.text,
              recipientId: msg.recipientId,
              messageId: msg.messageId,
            });
          }
        } else if (msg.type === "CHAT_PUSH_RECEIVED" && msg.push?.chatId) {
          window.dispatchEvent(
            new CustomEvent("swapskill_sync_message_from_push", { detail: msg.push })
          );
        } else if (msg.type === "CALL_CANCELLED_PUSH" && isValidCallId(msg.callId)) {
          callSignalingService.markCallTerminated(msg.callId);
          window.dispatchEvent(
            new CustomEvent("swapskill_call_cancelled_notif", { detail: { callId: msg.callId } })
          );
        } else if (msg.type === "INCOMING_CALL_PUSH_RECEIVED") {
          void WebRTCService.fetchIceServers().catch((err) => {
            logWarn("webrtc.iceServers.pushWarm", err);
          });
        }
      };
      navigator.serviceWorker.addEventListener("message", handleMessage);
      swCleanup = () => navigator.serviceWorker.removeEventListener("message", handleMessage);
    }

    return () => {
      unsubReferralCaptured();
      cleanupNativeBridges.forEach((fn) => fn());
      swCleanup?.();
    };
  }, [handleOpenChatRoom]);

  // Sessions badge: Pending requests needing attention + Sessions starting soon / Live now
  const pendingSessions = useMemo(() => {
    if (!firebaseUser) return 0;
    const now = Date.now();

    // 1. Pending incoming requests where user is teacher/receiver
    const incomingRequests = (sessions || []).filter(
      (s) => (s.teacherId === firebaseUser.uid || s.receiverId === firebaseUser.uid) &&
             s.senderId !== firebaseUser.uid &&
             (s.status === "requested" || s.status === "pending" || s.status === "Pending")
    ).length;

    // 2. Upcoming sessions starting soon (<= 15 min) or Live Now
    const startingSoonOrLive = (sessions || []).filter((s) => {
      const isParticipant = s.teacherId === firebaseUser.uid || s.learnerId === firebaseUser.uid || s.studentId === firebaseUser.uid;
      if (!isParticipant) return false;
      const sStatus = (s.status || "").toLowerCase();
      if (s.sessionEnded || s.isEnded || s.meetingEnded || sStatus === "completed" || sStatus === "cancelled" || sStatus === "deleted" || s.deletedAt) return false;
      if (sStatus !== "accepted" && sStatus !== "upcoming" && sStatus !== "confirmed") return false;

      if (s.isLive || (Array.isArray(s.liveParticipants) && s.liveParticipants.length > 0)) return true;

      const schedMs = s.scheduledTime?.seconds ? s.scheduledTime.seconds * 1000 : new Date(s.scheduledTime).getTime();
      if (isNaN(schedMs)) return false;
      const diffMins = (schedMs - now) / 60000;
      const duration = s.duration || 60;
      return diffMins <= 15 && diffMins >= -duration;
    }).length;

    return incomingRequests + startingSoonOrLive;
  }, [sessions, firebaseUser]);

  // Find active starting soon or live session for global top banner
  const activeStartingSoonSession = useMemo(() => {
    if (!firebaseUser) return null;
    const now = Date.now();

    return sessions.find((s) => {
      if (dismissedTopBanners[s.id]) return false;
      const isParticipant = s.teacherId === firebaseUser.uid || s.learnerId === firebaseUser.uid || s.studentId === firebaseUser.uid;
      if (!isParticipant) return false;
      const sStatus = (s.status || "").toLowerCase();
      if (s.sessionEnded || s.isEnded || s.meetingEnded || sStatus === "completed" || sStatus === "cancelled" || sStatus === "deleted" || s.deletedAt) return false;
      if (sStatus !== "accepted" && sStatus !== "upcoming" && sStatus !== "confirmed") return false;

      // A session is ONLY live if an active call is actually taking place with real participants
      const isRealLiveCall = s.isLive === true && Array.isArray(s.liveParticipants) && s.liveParticipants.length > 0;

      const schedMs = s.scheduledTime?.seconds ? s.scheduledTime.seconds * 1000 : new Date(s.scheduledTime).getTime();
      if (isNaN(schedMs)) return isRealLiveCall;
      const diffMins = (schedMs - now) / 60000;
      
      // Only show starting soon within 15 mins before start time, OR if a real live call is currently active
      return isRealLiveCall || (diffMins <= 15 && diffMins >= 0);
    }) || null;
  }, [sessions, firebaseUser, dismissedTopBanners]);

  // Native Mobile Hardware Back Button Handling & Dynamic Status Bar styling
  useEffect(() => {
    if (Capacitor.isNativePlatform()) {
      try {
        if (activeStartingSoonSession) {
          StatusBar.setStyle({ style: Style.Dark }).catch(() => {
            // INTENTIONAL: Native StatusBar plugin unavailable on web.
          });
          StatusBar.setBackgroundColor({ color: "#1B4370" }).catch(() => {
            // INTENTIONAL: Native StatusBar plugin unavailable on web.
          });
        } else {
          StatusBar.setStyle({ style: Style.Light }).catch(() => {
            // INTENTIONAL: Native StatusBar plugin unavailable on web.
          });
          StatusBar.setBackgroundColor({ color: "#F7F9FC" }).catch(() => {
            // INTENTIONAL: Native StatusBar plugin unavailable on web.
          });
        }
      } catch {
        // INTENTIONAL: StatusBar updates are optional native UI polish.
      }

      const backListener = CapApp.addListener("backButton", ({ canGoBack }) => {
        const handled = navigationManager.handleBack();
        if (!handled) {
          if (canGoBack) {
            window.history.back();
          } else {
            CapApp.exitApp();
          }
        }
      });

      return () => {
        backListener.then((sub) => sub.remove()).catch(() => {
          // INTENTIONAL: Removing Capacitor backButton listener during unmount is best-effort.
        });
      };
    }
  }, [activeAlarm, showLogoutConfirm, showDeleteConfirm, selectedUserId, currentTab, setShowLogoutConfirm, setShowDeleteConfirm, activeStartingSoonSession]);

  // Automatic 10-Minute Alarm Synchronization Engine
  useEffect(() => {
    if (!firebaseUser || !sessions.length) return;

    // Check if user has upcoming confirmed sessions
    const hasUpcoming = sessions.some((s) => {
      const st = (s.status || "").toLowerCase();
      const isParticipant = s.teacherId === firebaseUser.uid || s.learnerId === firebaseUser.uid || s.studentId === firebaseUser.uid;
      return isParticipant && (st === "accepted" || st === "upcoming" || st === "confirmed") && !s.sessionEnded && !s.isEnded;
    });

    // Check notification permission if we have upcoming sessions
    if (hasUpcoming && typeof window !== "undefined" && "Notification" in window) {
      const dismissedAt = Number(safeLocalStorage.getItem("swap_permissions_dismissed_at") || 0);
      const canShowReminderPrompt = !dismissedAt || Date.now() - dismissedAt > 24 * 60 * 60 * 1000;
      if (Notification.permission === "default" && canShowReminderPrompt) {
        setShowPermissionPrompt(true);
      }
    }

    // Check Android exact alarm capability once when upcoming sessions exist (no spamming)
    if (
      hasUpcoming &&
      Capacitor.isNativePlatform() &&
      Capacitor.getPlatform() === "android" &&
      !hasPromptedExactAlarm()
    ) {
      let cancelled = false;
      void canScheduleExactSessionAlarms().then((granted) => {
        if (!cancelled && !granted && !hasPromptedExactAlarm()) {
          markExactAlarmPrompted();
          setShowExactAlarmPrompt(true);
        }
      });
      // Sync and schedule local alarms (exactly 10 min before start or immediate fallback)
      const runAlarmSync = () => {
        syncAndScheduleSessionAlarms(sessions, firebaseUser.uid, (alarm) => {
          setActiveAlarm(alarm);
        });
      };

      runAlarmSync();
      if (!isAppForeground) {
        return () => {
          cancelled = true;
        };
      }
      const interval = setInterval(runAlarmSync, 30000);
      return () => {
        cancelled = true;
        clearInterval(interval);
      };
    }

    // Sync and schedule local alarms (exactly 10 min before start or immediate fallback)
    const runAlarmSync = () => {
      syncAndScheduleSessionAlarms(sessions, firebaseUser.uid, (alarm) => {
        setActiveAlarm(alarm);
      });
    };

    runAlarmSync();
    if (!hasUpcoming || !isAppForeground) return;
    const interval = setInterval(runAlarmSync, 30000);
    return () => clearInterval(interval);
  }, [sessions, firebaseUser, isAppForeground]);

  // Prompt for App Permissions (Camera, Mic, Push Alerts) on login when browser permission is still unset
  useEffect(() => {
    if (!firebaseUser || loadingAuth) return;
    if (typeof window !== "undefined") {
      const dismissedAt = Number(safeLocalStorage.getItem("swap_permissions_dismissed_at") || 0);
      const inCooldown = dismissedAt > 0 && Date.now() - dismissedAt < 24 * 60 * 60 * 1000;
      const needsPrompt = "Notification" in window && Notification.permission === "default";
      if (!inCooldown && needsPrompt) {
        const timer = setTimeout(() => {
          setShowPermissionPrompt(true);
        }, 1500);
        return () => clearTimeout(timer);
      }
    }
  }, [firebaseUser?.uid, loadingAuth]);

  // Prompt on Android 14+ when Full-Screen Intent permission is not granted (max 3 times, never during calls)
  useEffect(() => {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") return;
    if (!firebaseUser?.uid || loadingAuth || userProfileExists === false) return;
    if (activeAcceptedCall || incomingCall || pendingCallConnecting || isCallLaunchStartup) return;
    if (fsiCheckedSessionRef.current) return;

    const count = Number(safeLocalStorage.getItem("swap_fsi_prompt_count") || 0);
    if (count >= 3) return;

    const timer = setTimeout(async () => {
      if (
        fsiCheckedSessionRef.current ||
        activeAcceptedCallRef.current ||
        incomingCallRef.current
      ) {
        return;
      }
      fsiCheckedSessionRef.current = true;
      try {
        const perms = await mobileForegroundService.checkCallPermissions();
        if (perms && perms.fullScreenIntentGranted === false) {
          if (activeAcceptedCallRef.current || incomingCallRef.current) return;
          safeLocalStorage.setItem("swap_fsi_prompt_count", String(count + 1));
          setShowFullScreenAlertPrompt(true);
        }
      } catch (err) {
        logWarn("permissions.fullScreenCheck", err);
      }
    }, 1800);

    return () => clearTimeout(timer);
  }, [
    firebaseUser?.uid,
    loadingAuth,
    userProfileExists,
    activeAcceptedCall,
    incomingCall,
    pendingCallConnecting,
    isCallLaunchStartup,
  ]);

  // Re-check Android 14+ Full-Screen Intent permission on app resume after tapping "Enable"
  useEffect(() => {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") return;
    return mobileLifecycleService.addAppStateListener(async (isActive) => {
      if (!isActive || !awaitingFullScreenResultRef.current) return;
      awaitingFullScreenResultRef.current = false;
      try {
        const perms = await mobileForegroundService.checkCallPermissions();
        if (perms?.fullScreenIntentGranted) {
          setAppToast({ message: "Full-screen call alerts enabled", type: "success" });
        }
      } catch (err) {
        logWarn("permissions.fullScreenResume", err);
      }
    });
  }, []);

  // Initialize Native / Web Push Notification Token Registration
  useEffect(() => {
    const effectiveUid = firebaseUser?.uid || auth.currentUser?.uid;
    if (effectiveUid) {
      void WebRTCService.fetchIceServers().catch((err) => {
        logWarn("webrtc.iceServers.prefetch", err);
      });
      pushNotificationService.init(effectiveUid).catch((err) => {
        console.warn("[App] Push notification init failed:", err);
      });
      mobileCallKitService.syncVoipTokenToFirestore(effectiveUid).catch((err) => {
        console.warn("[App] CallKit VoIP token sync failed:", err);
      });

      // Sync push status if permission is already granted (never request Web Notification permission without a user gesture)
      if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
        safeLocalStorage.setItem("swap_push_notifications_enabled", "true");
        window.dispatchEvent(new CustomEvent("swap_push_status_changed", { detail: { enabled: true } }));
      }
    } else if (!loadingAuth) {
      pushNotificationService.unregisterOrLogout().catch((err) => {
        logWarn("auth.logout.pushUnregister", err);
      });
    }
  }, [firebaseUser?.uid, auth.currentUser?.uid, loadingAuth]);

  // Retry any pending Campus Ambassador referral attribution first, then sync daily active heartbeat
  useEffect(() => {
    if (loadingAuth) return;
    const activeUser = firebaseUser || auth.currentUser;
    if (!activeUser?.uid || !isEmailVerified || needsGoogleCredentialSetup(activeUser)) return;
    let cancelled = false;
    void (async () => {
      await retryPendingReferralAttribution(activeUser);
      if (!cancelled) {
        await trackDailyActiveIfNeeded(activeUser);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [firebaseUser?.uid, isEmailVerified, loadingAuth, authVerificationVersion]);

  // Prefetch ICE/TURN credentials as soon as an incoming call starts ringing (never opens mic/camera)
  useEffect(() => {
    const incomingId = incomingCall?.id || (incomingCall as any)?.callId;
    if (!incomingId) return;
    void WebRTCService.fetchIceServers().catch((err) => {
      logWarn("webrtc.iceServers.ringWarm", err);
    });
  }, [incomingCall?.id, (incomingCall as any)?.callId]);

  // Keep TURN ICE credentials warm every 60s and on tab/app resume when signed in and visible (0 Firestore reads)
  useEffect(() => {
    if (!firebaseUser?.uid) return;
    const refreshIceIfVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      void WebRTCService.fetchIceServers().catch((err) => {
        logWarn("webrtc.iceServers.keepWarm", err);
      });
    };
    const intervalId = window.setInterval(refreshIceIfVisible, 60_000);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        refreshIceIfVisible();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [firebaseUser?.uid]);

  // Listen for Native and Foreground Push Notification Call Events immediately on mount (never blocked by auth!)
  useEffect(() => {
    const handleNotifCall = (e: any) => {
      const detail = e.detail;
      const callId = detail?.callId || detail?.id;
      const activeUid = firebaseUser?.uid || auth.currentUser?.uid || "";
      if (!activeUid) return;

      const validation = validateIncomingCallEvent({
        callId,
        callerId: detail?.callerId,
        receiverId: detail?.receiverId,
        currentUserId: activeUid,
        timestamp: detail?.timestamp ?? detail?.createdTimestamp,
      });

      if (!validation.valid) {
        console.log(`[App] Suppressing incoming call notification (${validation.reason}):`, callId);
        if (
          isValidCallId(callId) &&
          (validation.reason === "expired_timestamp" || validation.reason === "future_timestamp")
        ) {
          callSignalingService.markCallTerminated(callId, detail?.sessionId || undefined);
          stopAllCallSounds(callId);
        }
        return;
      }

      if (
        callSignalingService.getActiveCallId() === callId ||
        callSignalingService.isCallAccepted(callId) ||
        callSignalingService.isCallTerminated(callId)
      ) {
        console.log("[App] Suppressing duplicate/terminated incoming call notification:", callId);
        return;
      }

      if (
        handleActiveCallCollision(
          {
            id: callId,
            sessionId: detail.sessionId || "",
            conversationId: detail.conversationId || "",
            callerId: detail.callerId || "",
            receiverId: detail.receiverId || activeUid,
            callerName: detail.callerName || detail.title || "Partner",
            callerPhoto: detail.callerPhoto || "",
            callType: detail.callType || "video",
            skillName: detail.skillName || "",
          },
          activeUid
        )
      ) {
        return;
      }

      const immediateCallData: any = {
        id: callId,
        callId: callId,
        sessionId: detail.sessionId || "",
        conversationId: detail.conversationId || "",
        callerId: detail.callerId || "",
        receiverId: detail.receiverId || activeUid,
        callerName: detail.callerName || detail.title || "Skill Swap Partner",
        callerPhoto: detail.callerPhoto || "",
        callType: detail.callType || "video",
        skillName: detail.skillName || "",
        status: "calling",
        createdTimestamp: validation.timestampMs || Date.now(),
        createdAt: new Date(validation.timestampMs || Date.now()).toISOString(),
      };

      const callerId = String(detail.callerId || "").trim();
      const rawSessionId = String(detail.sessionId || "").trim();
      const rawConversationId = String(detail.conversationId || "").trim();
      const canonicalConvId =
        callerId && activeUid ? [callerId, activeUid].sort().join("_") : "";
      const hasVerifiedLocalSession = Boolean(
        rawSessionId &&
        !rawSessionId.startsWith("chat_") &&
        !rawSessionId.startsWith("call_") &&
        (sessionsRef.current || []).some((s: any) => {
          if (!s || s.id !== rawSessionId) return false;
          const st = String(s.status || "").toLowerCase();
          if (st === "cancelled" || st === "declined" || st === "rejected") return false;
          const pIds = new Set<string>(
            [s.teacherId, s.learnerId, s.studentId, ...(Array.isArray(s.participantIds) ? s.participantIds : [])].filter(Boolean)
          );
          return pIds.has(activeUid) && (!callerId || pIds.has(callerId));
        })
      );
      const localChat = (chatsRef.current || []).find(
        (c: any) =>
          c &&
          (c.id === rawConversationId ||
            (canonicalConvId && c.id === canonicalConvId) ||
            (callerId && getOtherParticipantId(c, activeUid) === callerId))
      );

      if (localChat && (isDeclinedOrDeletedRequest(localChat) || isPendingMessageRequestForUser(localChat, activeUid))) {
        console.log("[App] Suppressing incoming call for pending/declined request:", callId);
        callSignalingService.markCallTerminated(callId, rawSessionId || undefined);
        stopAllCallSounds(callId);
        return;
      }

      // Never show incoming call UI or start ringing before fresh Firestore call + eligibility checks pass
      Promise.all([
        callSignalingService
          .getCall(callId, { throwOnError: true })
          .then((data) => ({ data, failed: false }))
          .catch((err) => {
            logWarn("call.bgCheck.getCall", err);
            return { data: null, failed: true };
          }),
        callerId
          ? verifyCallEligibility({
              callerId,
              receiverId: activeUid,
              conversationId: rawConversationId || undefined,
              sessionId: rawSessionId || undefined,
              bypassCache: true,
            })
          : Promise.resolve({ allowed: false, reason: "Missing callerId" }),
      ])
        .then(([getCallResult, eligibility]) => {
          const callData = getCallResult.data;
          const callCreatedMs =
            parseCallTimestampMs((callData as any)?.createdTimestamp) ??
            parseCallTimestampMs(callData?.createdAt) ??
            0;
          const st = (callData?.status || "") as string;
          const isTerminal =
            !getCallResult.failed &&
            (!callData ||
              st === "ended" ||
              st === "cancelled" ||
              st === "rejected" ||
              st === "missed" ||
              st === "busy");
          const isAcceptedOrLive =
            st === "accepting" ||
            st === "connecting" ||
            st === "connected" ||
            st === "in_call";
          const isAlreadyAccepted =
            isAcceptedOrLive ||
            callSignalingService.isCallAccepted(callId) ||
            activeAcceptedCallRef.current?.incomingCallId === callId;
          const isWrongReceiver = Boolean(
            (callData?.receiverId && callData.receiverId !== activeUid) ||
            (callData?.callerId && callData.callerId === activeUid)
          );
          const now = Date.now();
          const isStale =
            (callCreatedMs <= 0 ||
              now - callCreatedMs > INCOMING_CALL_MAX_AGE_MS ||
              callCreatedMs > now + INCOMING_CALL_MAX_FUTURE_SKEW_MS) &&
            !isAlreadyAccepted;
          const isTemporaryEligibilityErr =
            !eligibility.allowed &&
            /unable to verify|quota|network|offline|unavailable|timeout|failed to fetch|resource-exhausted/i.test(
              eligibility.reason || ""
            );

          if (isAlreadyAccepted) {
            if (isTerminal || isWrongReceiver || (!eligibility.allowed && !isTemporaryEligibilityErr)) {
              const reason = isTerminal
                ? st || "missing_doc"
                : isWrongReceiver
                ? "wrong_receiver"
                : eligibility.reason || "ineligible";
              console.warn(`[App] Clearing accepted call in bgCheck: callId=${callId} reason=${reason}`);
              callSignalingService.markCallTerminated(callId, detail.sessionId || undefined);
              setIncomingCall((curr) => (curr && (curr.id === callId || (curr as any).callId === callId) ? null : curr));
              setActiveAcceptedCall((curr) => (curr && curr.incomingCallId === callId ? null : curr));
              stopAllCallSounds(callId);
              mobileForegroundService.stopCallForegroundService(callId).catch((err) => {
                logWarn("call.foregroundService.stop", err);
              });
              if (!activeAcceptedCallRef.current || activeAcceptedCallRef.current.incomingCallId === callId) {
                restoreAndroidLockScreenAfterCall();
              }
              return;
            }
            if (getCallResult.failed || isTemporaryEligibilityErr) {
              console.warn(
                `[App] Keeping already-accepted call alive despite transient bgCheck error: callId=${callId} reason=${
                  getCallResult.failed ? "getCall_failed" : eligibility.reason
                }`
              );
            }
            setIncomingCall((curr) => (curr && (curr.id === callId || (curr as any).callId === callId) ? null : curr));
            return;
          }

          if ((getCallResult.failed || isTemporaryEligibilityErr) && !isTerminal && !isWrongReceiver) {
            const reason = getCallResult.failed
              ? "getCall_failed"
              : eligibility.reason || "temporary_eligibility_error";
            console.warn(
              `[App] Background check: Transient error, leaving call state unchanged: callId=${callId} reason=${reason}`
            );
            return;
          }

          if (isTerminal || isWrongReceiver || isStale || !eligibility.allowed) {
            const reason = isTerminal
              ? st || "missing_doc"
              : isWrongReceiver
              ? "wrong_receiver"
              : eligibility.reason || st || "stale";
            if (
              callSignalingService.isCallAccepted(callId) &&
              !isTerminal &&
              !isWrongReceiver &&
              (eligibility.allowed || isTemporaryEligibilityErr)
            ) {
              console.warn(
                `[App] Background check: Skipping teardown, call accepted meanwhile: callId=${callId} reason=${reason}`
              );
              return;
            }
            console.warn(
              `[App] Background check: Call invalid/unauthorized/expired, dismissing UI: callId=${callId} reason=${reason}`
            );
            callSignalingService.markCallTerminated(callId, detail.sessionId || undefined);
            setIncomingCall((curr) => (curr && (curr.id === callId || (curr as any).callId === callId) ? null : curr));
            stopAllCallSounds(callId);
            mobileForegroundService.stopCallForegroundService(callId).catch((err) => {
              logWarn("call.foregroundService.stop", err);
            });
            if (!activeAcceptedCallRef.current || activeAcceptedCallRef.current.incomingCallId === callId) {
              restoreAndroidLockScreenAfterCall();
            }
            return;
          }
          if (callSignalingService.isCallTerminated(callId)) return;
          console.log(`[TIMING] INCOMING_UI_SHOWN: (via notification after eligibility check) callId=${callId} t=${Date.now()}`);
          setIncomingCall({ ...immediateCallData, ...callData });
        })
        .catch((err) => {
          logWarn("call.bgCheck.read", err);
        });
    };

    const handleNotifCancel = (e: any) => {
      const callId = e.detail?.callId || e.detail?.id;
      if (!isValidCallId(callId)) {
        return;
      }
      console.log("[App] Incoming call cancelled via notification event:", callId);
      // Always blacklist this callId immediately even if React state hasn't mounted the prompt yet
      callSignalingService.markCallTerminated(callId);
      stopAllCallSounds(callId);
      mobileForegroundService.stopCallForegroundService(callId).catch((err) => {
        logWarn("call.foregroundService.stop", err);
      });
      setIncomingCall((curr) => {
        if (curr && (curr.id === callId || (curr as any).callId === callId)) {
          callSignalingService.resetCallState(callId);
          activeCallSessionService.endActiveCallExplicitly("Notification cancel event", callId);
          return null;
        }
        return curr;
      });
      setActiveAcceptedCall((curr) => {
        if (curr && curr.incomingCallId === callId) {
          console.warn(`[App] Clearing accepted call on notif cancel: callId=${callId} reason=notification_cancel`);
          callSignalingService.resetCallState(callId);
          activeCallSessionService.endActiveCallExplicitly("Notification cancel event", callId);
          return null;
        }
        return curr;
      });
      if (!activeAcceptedCallRef.current || activeAcceptedCallRef.current.incomingCallId === callId) {
        restoreAndroidLockScreenAfterCall();
      }
    };

    window.addEventListener("swapskill_incoming_call_notif", handleNotifCall);
    window.addEventListener("swapskill_call_cancelled_notif", handleNotifCancel);

    return () => {
      window.removeEventListener("swapskill_incoming_call_notif", handleNotifCall);
      window.removeEventListener("swapskill_call_cancelled_notif", handleNotifCancel);
    };
  }, [currentUserProfile, firebaseUser, handleActiveCallCollision]);

  // Real-time Incoming Live Swap Calls Listener via Firestore
  useEffect(() => {
    const effectiveUid = firebaseUser?.uid || auth.currentUser?.uid;

    if (!effectiveUid) {
      stopAllCallSounds();
      setIncomingCall(null);
      setActiveAcceptedCall(null);
      callSignalingService.resetAllStateOnSignOut();
      return;
    }

    const unsubCalls = callSignalingService.listenToIncomingCalls(
      effectiveUid,
      (call) => {
        const activeCallId = callSignalingService.getActiveCallId();
        const effectiveCallId = call.id || (call as any).callId;
        if (
          !isValidCallId(effectiveCallId) ||
          activeCallId === effectiveCallId ||
          callSignalingService.isCallAccepted(effectiveCallId) ||
          callSignalingService.isCallTerminated(effectiveCallId)
        ) {
          return;
        }

        if (handleActiveCallCollision(call, effectiveUid)) {
          return;
        }

        // If the call was already accepted natively or by backend, immediately attach it without asking user again!
        if (call.status === "accepting" || call.status === "connected" || (call as any).status === "in_call") {
          console.log("[App] Incoming call is already accepted/connecting, auto-attaching call modal:", effectiveCallId);
          handledAcceptedCallIdsRef.current.add(effectiveCallId);
          const resolvedSessionId = call.sessionId || effectiveCallId;
          callSignalingService.markCallAccepted(effectiveCallId);
          callSignalingService.registerActiveCall(resolvedSessionId, effectiveCallId, {
            partnerUid: call.callerId || "",
            isCaller: false,
          });
          setIsSplashFinished(true);
          stopAllCallSounds(effectiveCallId);
          setIncomingCall(null);

          const isLiveSwap = Boolean(
            call.sessionId &&
            !call.sessionId.startsWith("chat_") &&
            call.skillName !== "Chat Call"
          );

          setActiveAcceptedCall({
            sessionId: resolvedSessionId,
            partnerName: call.callerName || "Swap Partner",
            partnerPhoto: call.callerPhoto,
            partnerUid: call.callerId || "",
            skillName: call.skillName || (isLiveSwap ? "Live Swap Call" : "Chat Call"),
            incomingCallId: effectiveCallId,
            isCaller: false,
            initialCallType: call.callType || "video",
            conversationId: call.conversationId,
            isLiveSwap,
          });
          return;
        }

        console.log(`[TIMING] INCOMING_UI_SHOWN: (via Firestore) callId=${effectiveCallId} t=${Date.now()}`);
        console.log("[App] Incoming Live Swap call detected:", call);
        setIncomingCall(call);
      },
      (err) => {
        console.warn("[App] Error listening to incoming calls:", err);
      },
      (cancelledCallId) => {
        if (!isValidCallId(cancelledCallId)) return;
        console.log("[App] Incoming call cancelled by caller:", cancelledCallId);
        stopAllCallSounds(cancelledCallId);
        mobileForegroundService.stopCallForegroundService(cancelledCallId).catch((err) => {
          logWarn("call.foregroundService.stop", err);
        });
        setIncomingCall((curr) => {
          if (curr && (curr.id === cancelledCallId || (curr as any).callId === cancelledCallId)) {
            callSignalingService.resetCallState(cancelledCallId);
            activeCallSessionService.endActiveCallExplicitly("Incoming call cancelled by caller", cancelledCallId);
            return null;
          }
          return curr;
        });
        setActiveAcceptedCall((curr) => {
          if (curr && curr.incomingCallId === cancelledCallId) {
            console.warn(`[App] Clearing accepted call on caller cancel: callId=${cancelledCallId} reason=caller_cancelled`);
            callSignalingService.resetCallState(cancelledCallId);
            activeCallSessionService.endActiveCallExplicitly("Incoming call cancelled by caller", cancelledCallId);
            return null;
          }
          return curr;
        });
        if (!activeAcceptedCallRef.current || activeAcceptedCallRef.current.incomingCallId === cancelledCallId) {
          restoreAndroidLockScreenAfterCall();
        }
      }
    );

    return () => {
      unsubCalls();
    };
  }, [firebaseUser?.uid, auth.currentUser?.uid, handleActiveCallCollision]);

  const handleAcceptIncomingCall = useCallback(
    (call: CallSignalingData, options?: { previewStream?: MediaStream | null }) => {
      const targetCallId = call.id || (call as any).callId;
      const stopHandedOffPreview = () => {
        try {
          options?.previewStream?.getTracks().forEach((track) => track.stop());
        } catch (err) {
          logWarn("call.previewStream.stop", err);
        }
      };
      if (!isValidCallId(targetCallId) || callSignalingService.isCallTerminated(targetCallId)) {
        stopHandedOffPreview();
        if (isValidCallId(targetCallId)) {
          stopAllCallSounds(targetCallId);
        }
        setIncomingCall(null);
        if (!activeAcceptedCallRef.current || activeAcceptedCallRef.current.incomingCallId === targetCallId) {
          restoreAndroidLockScreenAfterCall();
        }
        return;
      }
      console.log(`[TIMING] T6_CALLEE_ANSWERED: callId=${targetCallId}`);
      setIsSplashFinished(true);
      setIsCallLaunchStartup(true);
      setPendingCallConnecting(null);
      handledAcceptedCallIdsRef.current.add(targetCallId);
      stopAllCallSounds(targetCallId);
      setIncomingCall(null);
      const targetSessionId = call.sessionId || targetCallId;
      callSignalingService.markCallAccepted(targetCallId);
      callSignalingService.registerActiveCall(targetSessionId, targetCallId, {
        partnerUid: call.callerId || "",
        isCaller: false,
      });

      const isLiveSwap = Boolean(
        call.sessionId &&
        !call.sessionId.startsWith("chat_") &&
        call.skillName !== "Chat Call"
      );

      setActiveAcceptedCall({
        sessionId: targetSessionId,
        partnerName: call.callerName || "Swap Partner",
        partnerPhoto: call.callerPhoto,
        partnerUid: call.callerId,
        skillName: call.skillName || (isLiveSwap ? "Live Swap Call" : "Chat Call"),
        incomingCallId: targetCallId,
        isCaller: false,
        initialCallType: call.callType || "video",
        conversationId: call.conversationId,
        isLiveSwap,
        previewStream: !isLiveSwap ? options?.previewStream || null : null,
      });
      if (isLiveSwap && options?.previewStream) {
        stopHandedOffPreview();
      }

      // Validate atomically via Firestore transaction: if caller already cancelled, abort immediately so callee never gets stuck on Connecting
      callSignalingService
        .acceptCall(targetCallId)
        .then((res) => {
          if (!res.accepted) {
            console.warn(`[App] Aborting accepted call: callId=${targetCallId} reason=accept_rejected_${res.status}`);
            stopHandedOffPreview();
            stopAllCallSounds(targetCallId);
            callSignalingService.markCallTerminated(targetCallId, targetSessionId);
            callSignalingService.resetCallState(targetCallId);
            activeCallSessionService.endActiveCallExplicitly("Call was cancelled by caller", targetCallId);
            mobileForegroundService.stopCallForegroundService(targetCallId).catch((err) => {
              logWarn("call.foregroundService.stop", err);
            });
            setActiveAcceptedCall((curr) =>
              curr && (curr.incomingCallId === targetCallId || curr.sessionId === targetCallId) ? null : curr
            );
            setIsCallLaunchStartup(false);
            setIncomingCall((curr) =>
              curr && (curr.id === targetCallId || (curr as any).callId === targetCallId) ? null : curr
            );
            restoreAndroidLockScreenAfterCall();
            return;
          }
          void (async () => {
            try {
              let targetConvId = call.conversationId;
              if (!targetConvId && call.callerId && (call.receiverId || firebaseUser?.uid)) {
                const receiverUid = call.receiverId || firebaseUser!.uid;
                const resolved = await getOrCreateConversation(receiverUid, call.callerId, undefined, undefined, { createIfMissing: true });
                targetConvId = resolved.chatId;
              }
              if (targetConvId) {
                await logCallToConversation({
                  conversationId: targetConvId,
                  callId: targetCallId,
                  callType: call.callType || "video",
                  status: "accepted",
                  durationSeconds: 0,
                  callerId: call.callerId,
                  callerName: call.callerName,
                  receiverId: call.receiverId || firebaseUser?.uid || "",
                  receiverName: call.receiverName,
                  currentUserId: firebaseUser?.uid || call.receiverId || "",
                });
              }
            } catch (err) {
              logWarn("call.history.accepted", err);
            }
          })();
        })
        .catch((err) => {
          logWarn("call.accept", err);
        });
    },
    [firebaseUser?.uid]
  );

  const handleCallerCancelledIncomingCall = useCallback((call: CallSignalingData) => {
    const targetCallId = call.id || (call as any).callId;
    setIncomingCall(null);
    if (isValidCallId(targetCallId)) {
      stopAllCallSounds(targetCallId);
      callSignalingService.markCallTerminated(targetCallId, call.sessionId);
      callSignalingService.resetCallState(targetCallId);
      activeCallSessionService.endActiveCallExplicitly("Call cancelled by caller", targetCallId);
      mobileForegroundService.stopCallForegroundService(targetCallId).catch((err) => {
        logWarn("call.foregroundService.stop", err);
      });
    }
    if (!activeAcceptedCallRef.current || activeAcceptedCallRef.current.incomingCallId === targetCallId) {
      restoreAndroidLockScreenAfterCall();
    }
  }, []);

  const handleDeclineIncomingCall = useCallback((call: CallSignalingData) => {
    const targetCallId = call.id || (call as any).callId;
    setIncomingCall(null);
    if (isValidCallId(targetCallId)) {
      stopAllCallSounds(targetCallId);
      callSignalingService.markCallTerminated(targetCallId, call.sessionId);
      if (call.sessionId) {
        callSignalingService.terminateSession(call.sessionId, targetCallId, "User declined the call");
      }
      callSignalingService.rejectCall(targetCallId, "User declined the call", call.sessionId, call.callerId);
      callSignalingService.resetCallState(targetCallId);
      activeCallSessionService.endActiveCallExplicitly("User declined the call", targetCallId);
      mobileForegroundService.stopCallForegroundService(targetCallId).catch((err) => {
        logWarn("call.foregroundService.stop", err);
      });
    }
    if (!activeAcceptedCallRef.current || activeAcceptedCallRef.current.incomingCallId === targetCallId) {
      restoreAndroidLockScreenAfterCall();
    }
    if (!isValidCallId(targetCallId)) return;

    // Also persist declined call entry to conversation
    const convId = call.conversationId;
    (async () => {
      try {
        let targetConvId = convId;
        if (!targetConvId && call.callerId && call.receiverId) {
          const res = await getOrCreateConversation(call.receiverId, call.callerId, undefined, undefined, { createIfMissing: true });
          targetConvId = res.chatId;
        }
        if (targetConvId) {
          await logCallToConversation({
            conversationId: targetConvId,
            callId: call.id,
            callType: call.callType || "video",
            status: "declined",
            durationSeconds: 0,
            callerId: call.callerId,
            callerName: call.callerName,
            receiverId: call.receiverId,
            receiverName: call.receiverName,
            currentUserId: firebaseUser?.uid || call.receiverId,
          });
        }
      } catch (err) {
        console.warn("[App] Error logging declined call:", err);
      }
    })();
  }, [firebaseUser?.uid]);

  // Connect native iOS CallKit Answer/Decline actions directly to Firestore and WebRTC
  useEffect(() => {
    if (!mobileCallKitService.isSupported()) return;

    // Check if user answered or declined a call from CallKit while app was closed or backgrounded
    const checkPendingCallKitAction = async () => {
      const pending = await mobileCallKitService.getPendingCallAction();
      if (pending && pending.hasAction && pending.callId) {
        console.log(`[App] Processing pending CallKit action: ${pending.action} for callId: ${pending.callId}`);
        try {
          const callDoc = await getDoc(doc(db, "calls", pending.callId));
          if (callDoc.exists()) {
            const callData = { ...callDoc.data(), id: callDoc.id } as CallSignalingData;
            if (pending.action === "answer") {
              handleAcceptIncomingCall(callData);
            } else if (pending.action === "decline") {
              handleDeclineIncomingCall(callData);
            }
          }
        } catch (e) {
          console.warn("[App] Error executing pending CallKit action:", e);
        }
      }
    };
    checkPendingCallKitAction();

    // Listen for live CallKit events while app is open/foregrounded
    const unsubAnswer = mobileCallKitService.onCallAnswered(async ({ callId }) => {
      console.log(`[App] CallKit Answer action event received for callId: ${callId}`);
      try {
        const callDoc = await getDoc(doc(db, "calls", callId));
        if (callDoc.exists()) {
          const callData = { ...callDoc.data(), id: callDoc.id } as CallSignalingData;
          handleAcceptIncomingCall(callData);
        }
      } catch (e) {
        console.warn("[App] Error handling CallKit answer event:", e);
      }
    });

    const unsubDecline = mobileCallKitService.onCallDeclined(async ({ callId }) => {
      console.log(`[App] CallKit Decline action event received for callId: ${callId}`);
      try {
        const callDoc = await getDoc(doc(db, "calls", callId));
        if (callDoc.exists()) {
          const callData = { ...callDoc.data(), id: callDoc.id } as CallSignalingData;
          handleDeclineIncomingCall(callData);
        } else {
          callSignalingService.rejectCall(callId, "Declined via CallKit");
        }
      } catch (e) {
        console.warn("[App] Error handling CallKit decline event:", e);
      }
    });

    return () => {
      unsubAnswer();
      unsubDecline();
    };
  }, [handleAcceptIncomingCall, handleDeclineIncomingCall]);

  const handleStartCallFromChat = useCallback(async (partnerUser: any, callType: "video" | "audio", conversationId: string) => {
    let partnerId = partnerUser?.id || partnerUser?.uid || "";
    const currentUid = firebaseUser?.uid || auth.currentUser?.uid || "";
    if (!partnerId && conversationId) {
      partnerId = getOtherParticipantId({ id: conversationId }, currentUid) || "";
    }
    if (!currentUid || !partnerId) return;

    const eligibility = await verifyCallEligibility({
      callerId: currentUid,
      receiverId: partnerId,
      conversationId,
      bypassCache: true,
    });
    if (!eligibility.allowed) {
      setAppToast({
        message: eligibility.reason || "Calls are disabled until the message request is accepted.",
        type: "info",
      });
      return;
    }

    const partnerName = partnerUser?.name || partnerUser?.fullName || "Partner";
    const partnerPhoto = resolveUserAvatarUrl(partnerUser);

    const freshSessionId = generateUniqueSessionId(`chat_${conversationId || "direct"}`);
    const freshCallId = generateUniqueCallId(`chat_${conversationId || "direct"}`);

    setActiveAcceptedCall({
      sessionId: freshSessionId,
      partnerName,
      partnerPhoto,
      partnerUid: partnerId,
      skillName: "Chat Call",
      isCaller: true,
      initialCallType: callType,
      conversationId: conversationId,
      incomingCallId: freshCallId,
      isLiveSwap: false,
    });
  }, [firebaseUser?.uid]);

  const handleStartCallFromSession = useCallback((callConfig: {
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
  }) => {
    // If incomingCallId is provided or isCaller is false, user is callee answering/joining
    // Otherwise user is initiating as caller and will create WebRTC offer
    const isCaller = callConfig.isCaller !== undefined ? callConfig.isCaller : (!callConfig.incomingCallId);
    const targetIncomingCallId = isCaller ? undefined : callConfig.incomingCallId;

    setActiveAcceptedCall({
      sessionId: callConfig.sessionId,
      partnerName: callConfig.partnerName,
      partnerPhoto: callConfig.partnerPhoto,
      partnerUid: callConfig.partnerUid,
      skillName: callConfig.skillName || "Live Swap Call",
      isCaller,
      initialCallType: callConfig.initialCallType || "video",
      incomingCallId: targetIncomingCallId,
      conversationId: callConfig.conversationId,
      sessionDuration: callConfig.sessionDuration,
      scheduledTime: callConfig.scheduledTime,
      sessionEndTime: callConfig.sessionEndTime,
      isLiveSwap: true,
    });
  }, []);

  const handleFinishSplash = () => {
    setIsSplashFinished(true);
  };

  const handleFinishOnboarding = () => {
    safeLocalStorage.setItem("swap_onboarding_finished", "true");
    setIsOnboardingFinished(true);
  };

  const handleProfileSetupComplete = () => {
    setUserProfileExists(true);
    handleNavigateTab("home");
  };

  // Eagerly preload call modals at startup (not on a delayed timer) so cold-start Answer renders instantly
  useEffect(() => {
    safePreload(() => import("./components/ChatCallModal"));
    safePreload(() => import("./components/LiveSwapCallModal"));
  }, []);

  // Eagerly preload Onboarding / Auth chunks when user is not yet signed in or onboarded
  useEffect(() => {
    if (!isOnboardingFinished) {
      safePreload(() => import("./components/Onboarding"));
    }
    if (!firebaseUser) {
      safePreload(() => import("./components/AuthScreen"));
    }
  }, [isOnboardingFinished, firebaseUser]);

  // Eagerly warm primary tab bundles right after verified auth so tab switches render instantly without Suspense skeletons
  useEffect(() => {
    if (firebaseUser?.uid && isEmailVerified && !needsGoogleCredentialSetup(firebaseUser)) {
      let cancelled = false;
      const immediateLoaders = [
        () => import("./components/HomeView"),
        () => import("./components/SearchView"),
        () => import("./components/MessagesView"),
        () => import("./components/SessionsView"),
        () => import("./components/ProfileView"),
      ];
      immediateLoaders.forEach((loader) => safePreload(loader));

      const timers: ReturnType<typeof setTimeout>[] = [];
      timers.push(setTimeout(() => {
        if (!cancelled) {
          safePreload(() => import("./components/SettingsView"));
          WebRTCService.fetchIceServers().catch((err) => {
            logWarn("webrtc.iceServers.prefetch", err);
          });
        }
      }, 350));
      return () => {
        cancelled = true;
        timers.forEach((t) => clearTimeout(t));
      };
    }
  }, [firebaseUser?.uid, isEmailVerified, authVerificationVersion]);

  // Render main routing flow
  const renderFlow = () => {
    if (activeLegalRoute) {
      return (
        <Suspense fallback={<BrandedLoaderShell label="Loading Legal & Trust Center" />}>
          <LegalTrustCenter
            routeId={activeLegalRoute}
            isAuthenticated={Boolean(firebaseUser)}
            onExitToApp={exitLegalCenterToApp}
          />
        </Suspense>
      );
    }

    if (!launchProbeDone) {
      return null;
    }

    if (!isSplashFinished || loadingAuth || (loadingProfileCheck && !currentUserProfile)) {
      if (activeAcceptedCall || pendingCallConnecting || isCallLaunchStartup || checkingNativeCallLaunch) {
        return (
          <CallConnectingPlaceholder
            partnerName={pendingCallConnecting?.partnerName || activeAcceptedCall?.partnerName}
            partnerPhoto={pendingCallConnecting?.partnerPhoto || activeAcceptedCall?.partnerPhoto}
            partnerUid={activeAcceptedCall?.partnerUid}
          />
        );
      }
      return <SplashScreen onFinish={handleFinishSplash} />;
    }
    
    if (!isOnboardingFinished && !isCallLaunchStartup && !pendingCallConnecting && !activeAcceptedCall) {
      return (
        <Suspense fallback={<BrandedLoaderShell />}>
          <Onboarding onFinish={handleFinishOnboarding} />
        </Suspense>
      );
    }

    if (!firebaseUser) {
      return (
        <Suspense fallback={<BrandedLoaderShell />}>
          <AuthScreen onSuccess={() => {}} />
        </Suspense>
      );
    }

    if (!isEmailVerified) {
      return (
        <Suspense fallback={<BrandedLoaderShell />}>
          <AuthScreen initialMode="verify" onSuccess={() => {}} />
        </Suspense>
      );
    }

    if (needsGoogleCredentialSetup(firebaseUser)) {
      return (
        <Suspense fallback={<BrandedLoaderShell label="Securing your account" />}>
          <AuthScreen initialMode="google_setup" onSuccess={() => {}} />
        </Suspense>
      );
    }

    if (isAccountDeactivated) {
      return (
        <Suspense fallback={<BrandedLoaderShell label="Checking account status" />}>
          <AccountReactivationScreen />
        </Suspense>
      );
    }

    if (userProfileExists === false) {
      return (
        <Suspense fallback={<BrandedLoaderShell label="Preparing profile setup" />}>
          <ProfileSetup
            userId={firebaseUser.uid}
            email={firebaseUser.email || ""}
            onComplete={handleProfileSetupComplete}
          />
        </Suspense>
      );
    }

    if (
      userProfileExists === true &&
      currentUserProfile &&
      currentUserProfile.uid === firebaseUser.uid &&
      currentUserProfile.ageConfirmed18Plus !== true &&
      !peekPendingAge18Confirmation(firebaseUser.uid)
    ) {
      const handleConfirmAge18Gate = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!age18GateChecked) {
          setAge18GateError("Please confirm that you are 18 or older to continue.");
          return;
        }
        setAge18GateError("");
        setAge18GateSubmitting(true);
        try {
          await recordUserAge18Confirmation(firebaseUser.uid);
          setProfileInCache({
            ...currentUserProfile,
            ageConfirmed18Plus: true,
            ageConfirmedAt: new Date(),
          });
          setAge18GateChecked(false);
        } catch (err) {
          logWarn("auth.age18Gate.save", err);
          setAge18GateError("Could not save confirmation. Please try again.");
        } finally {
          setAge18GateSubmitting(false);
        }
      };

      return (
        <div className="h-full h-[100dvh] w-full swapskill-ambient-canvas flex items-center justify-center px-4 py-8 overflow-y-auto">
          <form
            onSubmit={handleConfirmAge18Gate}
            className="w-full max-w-[400px] bg-[#FFFFFF] border border-[#E2E8F0] rounded-3xl p-6 sm:p-8 shadow-[0_12px_36px_-10px_rgba(27,67,112,0.08)] flex flex-col gap-4"
          >
            <div className="text-center flex flex-col items-center">
              <div className="w-12 h-12 border border-[#E2E8F0] rounded-2xl overflow-hidden bg-[#FFFFFF] p-0.5 mb-3">
                <img src={logoImg} alt="SwapSkill Logo" className="w-full h-full object-cover rounded-[14px]" />
              </div>
              <h1 className="font-display font-bold text-[22px] text-[#15202E] tracking-tight">
                18+ Age Confirmation
              </h1>
              <p className="text-[13px] text-[#526275] mt-1.5 leading-relaxed">
                SwapSkill is strictly for adults aged 18 and older. Please confirm once to continue using your account.
              </p>
            </div>

            {age18GateError && (
              <div className="p-3 bg-[#FBF3F2] border border-[#EED6D5] rounded-xl text-xs text-[#B43C3A] font-medium">
                {age18GateError}
              </div>
            )}

            <label
              htmlFor="existing-user-age-18-checkbox"
              className="flex items-start gap-2.5 rounded-xl border border-[#E2E8F0] bg-[#F7F9FC] px-3.5 py-3 cursor-pointer select-none"
            >
              <input
                id="existing-user-age-18-checkbox"
                type="checkbox"
                checked={age18GateChecked}
                onChange={(e) => {
                  setAge18GateChecked(e.target.checked);
                  if (age18GateError) setAge18GateError("");
                }}
                className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] text-[#1B4370] focus:ring-[#1B4370] cursor-pointer"
                required
              />
              <span className="text-[13px] font-medium text-[#15202E] leading-snug">
                I am 18 or older
              </span>
            </label>

            <button
              id="existing-user-age-18-submit-btn"
              type="submit"
              disabled={age18GateSubmitting}
              className="w-full ss-btn ss-btn-primary ss-btn-lg"
            >
              {age18GateSubmitting ? "Saving..." : "Confirm & Continue"}
            </button>

            <p className="text-[11px] text-[#526275] text-center leading-relaxed">
              Review our{" "}
              <a
                href="/terms"
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  e.preventDefault();
                  navigateToLegalRoute("/terms");
                }}
                className="font-medium text-[#1B4370] hover:underline"
              >
                Terms
              </a>{" "}
              and{" "}
              <a
                href="/privacy"
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  e.preventDefault();
                  navigateToLegalRoute("/privacy");
                }}
                className="font-medium text-[#1B4370] hover:underline"
              >
                Privacy Policy
              </a>
              .
            </p>

            <button
              type="button"
              disabled={age18GateSubmitting}
              onClick={() => {
                void signOut(auth).catch((err) => logWarn("auth.age18Gate.signOut", err));
              }}
              className="text-[12px] text-[#526275] hover:text-[#15202E] cursor-pointer"
            >
              Sign out
            </button>
          </form>
        </div>
      );
    }

    if (isCallLaunchStartup && (activeAcceptedCall || pendingCallConnecting)) {
      return (
        <CallConnectingPlaceholder
          partnerName={pendingCallConnecting?.partnerName || activeAcceptedCall?.partnerName}
          partnerPhoto={pendingCallConnecting?.partnerPhoto || activeAcceptedCall?.partnerPhoto}
          partnerUid={activeAcceptedCall?.partnerUid}
        />
      );
    }

    const isMobileChatActive = (
      currentTab === "messages" && (
        Boolean(activeChatId) || 
        isChatOpen || 
        Boolean(activeChatTrackingService.getActiveChatId())
      )
    );

    return (
      <div className="h-full h-[100dvh] w-full swapskill-ambient-canvas text-[#15202E] flex flex-col md:flex-row relative select-none max-w-full overflow-hidden">
        
        {/* Real-time offline warning badge */}
        {!isOnline && (
          <div className="bg-[#1B4370] border-b border-[#1B4370] text-[#FFFFFF] text-xs font-semibold py-1.5 px-3 text-center flex items-center justify-center gap-2 animate-fade-in shrink-0 z-50 absolute top-0 left-0 right-0">
            <span>Offline Mode — Viewing cached data</span>
          </div>
        )}

        {/* Left Sidebar Navigation - Warm Alabaster Anchor on tablet/desktop (>= 768px / md) */}
        <aside className="hidden md:flex flex-col w-60 lg:w-68 border-r border-[#E2E8F0] bg-[#EBF1F8] text-[#15202E] p-5 shrink-0 h-full sticky top-0 justify-between select-none">
          <div className="flex flex-col gap-7">
            {/* Branding Header */}
            <div className="flex items-center gap-3 px-1.5 py-1">
              <div className="w-9 h-9 border border-[#CBD5E1] rounded-xl overflow-hidden bg-[#1B4370] flex-shrink-0 flex items-center justify-center shadow-[0_2px_8px_rgba(27,67,112,0.08)]">
                <img src={logoImg} alt="SwapSkill Logo" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
              </div>
              <div className="flex flex-col">
                <span className="font-display font-bold text-[17px] tracking-[-0.025em] text-[#15202E] leading-none">
                  SwapSkill
                </span>
                <span className="text-[11px] text-[#526275] font-medium mt-1 tracking-tight">Skill Exchange Network</span>
              </div>
            </div>

            {/* Sidebar Navigation Items */}
            <nav className="flex flex-col gap-1">
              {[
                { id: "home", label: "Discover", icon: <Home className="w-[18px] h-[18px]" strokeWidth={1.9} />, badge: 0 },
                { id: "search", label: "Explore", icon: <Search className="w-[18px] h-[18px]" strokeWidth={1.9} />, badge: 0 },
                { id: "messages", label: "Chats", icon: <MessageSquare className="w-[18px] h-[18px]" strokeWidth={1.9} />, badge: unreadMessages },
                { id: "sessions", label: "Sessions", icon: <Calendar className="w-[18px] h-[18px]" strokeWidth={1.9} />, badge: pendingSessions },
                ...(ENABLE_SKILL_BATTLE
                  ? [{ id: "battles", label: "Skill Battles", icon: <Swords className="w-[18px] h-[18px]" strokeWidth={1.9} />, badge: 0 }]
                  : []),
                { id: "profile", label: "Profile", icon: <User className="w-[18px] h-[18px]" strokeWidth={1.9} />, badge: 0 }
              ].map((item) => {
                const isActive = !selectedUserId ? currentTab === item.id : currentTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      handleNavigateTab(item.id as TabType);
                    }}
                    className={`group flex items-center justify-between w-full px-3.5 py-2.5 rounded-xl transition-all duration-150 cursor-pointer text-[13.5px] ${
                      isActive 
                        ? "bg-[#1B4370] text-[#FFFFFF] font-semibold shadow-[0_2px_8px_rgba(27,67,112,0.18)]" 
                        : "text-[#526275] hover:bg-[#EBF1F8] hover:text-[#15202E] font-medium"
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span className={`transition-colors duration-150 ${isActive ? "text-[#FFFFFF]" : "text-[#526275] group-hover:text-[#15202E]"}`}>
                        {item.icon}
                      </span>
                      <span className="tracking-[-0.01em]">{item.label}</span>
                    </div>
                    {item.badge > 0 && (
                      <span className={`px-2 py-0.5 text-[10.5px] font-bold tabular-nums rounded-full ${
                        isActive
                          ? "bg-[#FFFFFF] text-[#235287]"
                          : item.id === "sessions" ? "bg-[#1B4370] text-[#FFFFFF]" : "bg-[#F43F5E] text-[#FFFFFF]"
                      }`}>
                        {item.badge > 99 ? "99+" : item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* User Profile Block at Bottom of Sidebar */}
          {currentUserProfile && (
            <div className="border-t border-[#E2E8F0] pt-4 flex flex-col gap-2">
              <div 
                className="flex items-center gap-3 p-2.5 bg-[#FFFFFF] hover:bg-[#F7F9FC] border border-[#E2E8F0] rounded-xl transition-all duration-150 cursor-pointer group shadow-[0_1px_2px_rgba(27,67,112,0.03)]"
                onClick={() => {
                  handleNavigateTab("profile");
                }}
              >
                <div className="relative shrink-0">
                  <UserAvatar
                    user={currentUserProfile}
                    userId={currentUserProfile.uid}
                    name={currentUserProfile.fullName}
                    className="w-10 h-10 border border-[#E2E8F0]"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-semibold text-[#15202E] truncate leading-snug">
                    {currentUserProfile.fullName}
                  </p>
                  <p className="text-[11.5px] text-[#526275] truncate">@{currentUserProfile.username}</p>
                </div>
              </div>
              <button 
                onClick={() => setShowLogoutConfirm(true)}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 bg-transparent hover:bg-[#EBF1F8] border border-[#E2E8F0] text-[#526275] hover:text-[#15202E] rounded-xl text-xs font-semibold transition-all duration-150 cursor-pointer"
              >
                <LogOut size={13} />
                <span>Log Out</span>
              </button>
              <nav
                aria-label="Legal policies"
                className="pt-1 px-1 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[11px] text-[#526275]"
              >
                {[
                  { label: "Privacy", path: "/privacy" },
                  { label: "Terms", path: "/terms" },
                  { label: "Safety", path: "/safety" },
                  { label: "Legal", path: "/legal" },
                ].map((link) => (
                  <a
                    key={link.path}
                    href={link.path}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                      e.preventDefault();
                      navigateToLegalRoute(link.path);
                    }}
                    className="hover:text-[#15202E] hover:underline transition-colors"
                  >
                    {link.label}
                  </a>
                ))}
              </nav>
            </div>
          )}
        </aside>

        {/* Main Panel */}
        <div className="flex-1 flex flex-col h-full h-[100dvh] min-h-0 relative overflow-hidden bg-theme-bg w-full">
          
          {/* Subtle Starting Soon / Live Now Global Top Banner (across tabs) */}
          <AnimatePresence>
            {activeStartingSoonSession && (
              <GlobalStartingSoonBanner
                session={activeStartingSoonSession}
                currentUserId={firebaseUser.uid}
                onJoinLive={(session) => {
                  handleNavigateTab("sessions");
                }}
                onViewSession={(session) => {
                  handleNavigateTab("sessions");
                }}
                onDismiss={(sessionId) => {
                  setDismissedTopBanners((prev) => ({ ...prev, [sessionId]: true }));
                }}
              />
            )}
          </AnimatePresence>

          <div className="flex-1 flex flex-col relative min-h-0 overflow-hidden w-full">
            {/* 1. Browsing other user profile (overlay style to preserve parent tab state) */}
            <AnimatePresence>
              {selectedUserId && (
                <motion.div
                  initial={{ x: "100%" }}
                  animate={{ x: 0 }}
                  exit={{ x: "100%" }}
                  transition={{ duration: 0.25, ease: "easeInOut" }}
                  className="absolute inset-0 z-20 bg-theme-bg text-theme-text flex flex-col h-full overflow-hidden w-full"
                >
                  <PullToRefresh
                    overlayIndicator
                    onRefresh={() => fetchProfile(selectedUserId, true)}
                    className="flex-1 flex flex-col min-h-0 overflow-y-auto w-full mobile-scroll"
                  >
                    <Suspense fallback={<SkeletonLoader type="profile" />}>
                      <TabVisibilityProvider isActive={isAppForeground}>
                        <ProfileView
                          currentUserId={firebaseUser.uid}
                          selectedUserId={selectedUserId}
                          isActive={isAppForeground}
                          onNavigateToTab={(tab) => {
                            handleNavigateTab(tab);
                          }}
                          onOpenChat={handleOpenChatRoom}
                          onLogOutComplete={() => {
                            setSelectedUserId(null);
                          }}
                          onSelectUser={handleSelectUser}
                          onBack={() => navigationManager.popState()}
                        />
                      </TabVisibilityProvider>
                    </Suspense>
                  </PullToRefresh>
                </motion.div>
              )}
            </AnimatePresence>

            {/* 2. Main Tabs - Native Keep-Alive (Zero Flashing, Instant 0ms Tab Switching) */}
            <div className="flex-1 flex flex-col min-h-0 relative w-full h-full">
              {visitedTabs.has("home") && (
                <TabVisibilityProvider isActive={isAppForeground && !selectedUserId && currentTab === "home"}>
                  <PullToRefresh
                    onRefresh={() => refreshFeed(true)}
                    className={`flex-1 flex-col min-h-0 overflow-y-auto w-full pb-6 mobile-scroll ${
                      !selectedUserId && currentTab === "home" ? "flex" : "hidden"
                    }`}
                  >
                    <Suspense fallback={<SkeletonLoader type="feed" />}>
                      <HomeView
                        currentUserId={firebaseUser.uid}
                        isActive={isAppForeground && !selectedUserId && currentTab === "home"}
                        onSelectUser={handleSelectUser}
                        onNavigateToTab={handleNavigateTab}
                        onOpenChat={handleOpenChatRoom}
                        onOpenBattle={
                          ENABLE_SKILL_BATTLE
                            ? (battleId) => {
                                setPendingBattleId(battleId || null);
                                handleNavigateTab("battles");
                              }
                            : undefined
                        }
                      />
                    </Suspense>
                  </PullToRefresh>
                </TabVisibilityProvider>
              )}

              {visitedTabs.has("search") && (
                <TabVisibilityProvider isActive={isAppForeground && !selectedUserId && currentTab === "search"}>
                  <PullToRefresh
                    onRefresh={() => refreshFeed(true)}
                    className={`flex-1 flex-col min-h-0 overflow-y-auto w-full pb-6 mobile-scroll ${
                      !selectedUserId && currentTab === "search" ? "flex" : "hidden"
                    }`}
                  >
                    <Suspense
                      fallback={
                        <div className="px-4 sm:px-6 lg:px-8 pt-6 max-w-6xl mx-auto w-full">
                          <SkeletonLoader type="search" count={4} />
                        </div>
                      }
                    >
                      <SearchView
                        currentUserId={firebaseUser.uid}
                        isActive={isAppForeground && !selectedUserId && currentTab === "search"}
                        onSelectUser={handleSelectUser}
                      />
                    </Suspense>
                  </PullToRefresh>
                </TabVisibilityProvider>
              )}

              {visitedTabs.has("messages") && (
                <TabVisibilityProvider isActive={isAppForeground && !selectedUserId && currentTab === "messages"}>
                  <div 
                    className={`flex-1 flex-col min-h-0 overflow-hidden w-full ${
                      !selectedUserId && currentTab === "messages" ? "flex" : "hidden"
                    }`}
                  >
                    <Suspense
                      fallback={
                        <div className="p-3 sm:p-4 w-full max-w-md md:max-w-lg">
                          <SkeletonLoader type="messages" count={6} />
                        </div>
                      }
                    >
                      <MessagesView
                        currentUserId={firebaseUser.uid}
                        isActive={isAppForeground && !selectedUserId && currentTab === "messages"}
                        activeChatId={activeChatId}
                        onCloseChat={handleCloseChat}
                        onChatSelect={handleChatSelect}
                        onActiveChatChange={handleActiveChatChange}
                        onSelectUser={handleSelectUser}
                        onStartCall={handleStartCallFromChat}
                      />
                    </Suspense>
                  </div>
                </TabVisibilityProvider>
              )}

              {visitedTabs.has("sessions") && (
                <TabVisibilityProvider isActive={isAppForeground && !selectedUserId && currentTab === "sessions"}>
                  <PullToRefresh
                    onRefresh={refreshSessions}
                    className={`flex-1 flex-col min-h-0 overflow-y-auto w-full pb-6 mobile-scroll ${
                      !selectedUserId && currentTab === "sessions" ? "flex" : "hidden"
                    }`}
                  >
                    <Suspense fallback={<SkeletonLoader type="sessions" />}>
                      <SessionsView
                        currentUserId={firebaseUser.uid}
                        isActive={isAppForeground && !selectedUserId && currentTab === "sessions"}
                        onStartCall={handleStartCallFromSession}
                      />
                    </Suspense>
                  </PullToRefresh>
                </TabVisibilityProvider>
              )}

              {ENABLE_SKILL_BATTLE && visitedTabs.has("battles") && (
                <TabVisibilityProvider isActive={isAppForeground && !selectedUserId && currentTab === "battles"}>
                  <div
                    className={`flex-1 flex-col min-h-0 min-w-0 overflow-y-auto overflow-x-hidden w-full pb-6 mobile-scroll ${
                      !selectedUserId && currentTab === "battles" ? "flex" : "hidden"
                    }`}
                  >
                    <Suspense fallback={<SkeletonLoader type="feed" />}>
                      <SkillBattleHub
                        currentUser={{
                          uid: firebaseUser.uid,
                          email: firebaseUser.email || undefined,
                          fullName:
                            currentUserProfile?.fullName ||
                            firebaseUser.displayName ||
                            "SwapSkill Member",
                          username: currentUserProfile?.username,
                          photoUrl:
                            currentUserProfile?.profilePhotoUrl ||
                            currentUserProfile?.photoUrl ||
                            firebaseUser.photoURL ||
                            "",
                          verified: Boolean(currentUserProfile?.verified),
                        }}
                        isActive={isAppForeground && !selectedUserId && currentTab === "battles"}
                        initialBattleId={pendingBattleId}
                        onClearInitialBattle={() => setPendingBattleId(null)}
                        onViewProfile={handleSelectUser}
                      />
                    </Suspense>
                  </div>
                </TabVisibilityProvider>
              )}

              {visitedTabs.has("profile") && (
                <TabVisibilityProvider isActive={isAppForeground && !selectedUserId && currentTab === "profile"}>
                  <PullToRefresh
                    overlayIndicator
                    onRefresh={() => fetchProfile(firebaseUser.uid, true)}
                    className={`flex-1 flex-col min-h-0 overflow-y-auto w-full pb-6 mobile-scroll ${
                      !selectedUserId && currentTab === "profile" ? "flex" : "hidden"
                    }`}
                  >
                    <Suspense fallback={<SkeletonLoader type="profile" />}>
                      <ProfileView
                        currentUserId={firebaseUser.uid}
                        selectedUserId={firebaseUser.uid}
                        isActive={isAppForeground && !selectedUserId && currentTab === "profile"}
                        onNavigateToTab={handleNavigateTab}
                        onOpenChat={handleOpenChatRoom}
                        onLogOutComplete={() => {}}
                        onSelectUser={handleSelectUser}
                      />
                    </Suspense>
                  </PullToRefresh>
                </TabVisibilityProvider>
              )}
            </div>
          </div>
          
          {/* Navigation bottom bar kept mounted on mobile so fixed chat window overlays seamlessly without flex height jumps */}
          <div
            className={`md:hidden shrink-0 w-full relative z-20 ${isMobileChatActive ? "pointer-events-none" : ""}`}
            aria-hidden={isMobileChatActive}
          >
            <Navigation
              activeTab={currentTab}
              onChangeTab={(tab) => {
                handleNavigateTab(tab);
              }}
              unreadMessagesCount={unreadMessages}
              pendingSessionsCount={pendingSessions}
            />
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="h-full h-[100dvh] w-full max-w-full flex flex-col bg-theme-bg text-theme-text relative select-none overflow-hidden">
      {renderFlow()}

      {/* Global In-App Interactive Message Notification with Mark as Read & Reply */}
      <InAppMessageNotification />

      {/* 10-Minute Alarm Notification Modal */}
      <SessionAlarmReminderModal
        alarm={activeAlarm}
        onClose={() => setActiveAlarm(null)}
        onJoinSession={(session) => {
          handleNavigateTab("sessions");
        }}
      />

      {/* Notification & Call Permission Explanation Dialog */}
      <NotificationPermissionExplainModal
        isOpen={showPermissionPrompt}
        onGrant={async () => {
          soundService.unlockAudio();
          safeLocalStorage.setItem("swap_permissions_prompted", "true");
          safeLocalStorage.setItem("swap_notif_prompted", "true");
          safeLocalStorage.removeItem("swap_permissions_dismissed_at");
          setShowPermissionPrompt(false);
          const effectiveUid = firebaseUser?.uid || auth.currentUser?.uid;
          // Request notification permission FIRST while still inside the active user tap gesture
          if (effectiveUid) {
            const granted = await pushNotificationService.requestPermissionAndRegister(effectiveUid);
            if (granted) {
              safeLocalStorage.setItem("swap_push_notifications_enabled", "true");
              if (typeof window !== "undefined") {
                window.dispatchEvent(new CustomEvent("swap_push_status_changed", { detail: { enabled: true } }));
              }
            }
          } else {
            await requestAlarmNotificationPermission();
          }
          try {
            const streamRes = await mobilePermissionService.acquireCallMediaStream({ video: true, audio: true });
            if (streamRes.stream) {
              mobilePermissionService.releaseActiveStream();
            }
          } catch (_) {
            // INTENTIONAL: Optional eager media permission warm-up can be declined without blocking push setup.
          }
        }}
        onDismiss={() => {
          safeLocalStorage.setItem("swap_permissions_dismissed_at", String(Date.now()));
          setShowPermissionPrompt(false);
        }}
      />

      {/* Premium Confirm Bottom Sheets */}
      <LogoutConfirmSheet 
        isOpen={showLogoutConfirm} 
        onClose={() => setShowLogoutConfirm(false)} 
      />
      <DeleteAccountConfirmSheet 
        isOpen={showDeleteConfirm} 
        onClose={() => setShowDeleteConfirm(false)} 
        initialAction={accountActionMode}
      />

      {/* Real-time Incoming Live Swap Call Prompt */}
      {!activeAcceptedCall &&
        incomingCall &&
        !callSignalingService.isCallAccepted(incomingCall.id || (incomingCall as any).callId) &&
        !callSignalingService.isCallTerminated(incomingCall.id || (incomingCall as any).callId) && (
        <IncomingCallPrompt
          call={incomingCall}
          cachedChats={chats}
          onAccept={handleAcceptIncomingCall}
          onDecline={handleDeclineIncomingCall}
          onCallerCancelled={handleCallerCancelledIncomingCall}
        />
      )}

      {/* Android 14+ Full-Screen Incoming Call Alert Prompt */}
      <FullScreenAlertPrompt
        isOpen={
          showFullScreenAlertPrompt &&
          !activeAcceptedCall &&
          !incomingCall &&
          !pendingCallConnecting
        }
        onEnable={async () => {
          awaitingFullScreenResultRef.current = true;
          setShowFullScreenAlertPrompt(false);
          await mobileForegroundService.openFullScreenIntentSettings();
        }}
        onDismiss={() => {
          setShowFullScreenAlertPrompt(false);
        }}
      />

      {/* One-time Android 12+/14+ Exact Alarm permission prompt for session reminders */}
      {showExactAlarmPrompt &&
        !showFullScreenAlertPrompt &&
        !activeAcceptedCall &&
        !incomingCall &&
        !pendingCallConnecting && (
          <AnimatePresence>
            <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-[#1B4370]/55 backdrop-blur-xs">
              <motion.div
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className="w-full max-w-sm bg-[#FFFFFF] text-[#15202E] border border-[#E2E8F0] rounded-3xl p-5 shadow-2xl relative"
              >
                <div className="w-10 h-10 rounded-2xl bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E] flex items-center justify-center mb-3">
                  <Clock className="w-5 h-5" />
                </div>

                <h3 className="font-display text-base font-bold text-[#15202E]">
                  Allow exact session reminders
                </h3>
                <p className="text-xs text-[#526275] mt-1.5 leading-relaxed">
                  Exact alarms let SwapSkill ring your 10-minute session reminders right on time, even when your phone is idle. Without this, Android may delay reminders slightly.
                </p>

                <div className="flex gap-2 mt-4">
                  <button
                    type="button"
                    onClick={() => {
                      markExactAlarmPrompted();
                      setShowExactAlarmPrompt(false);
                    }}
                    className="ss-btn ss-btn-secondary ss-btn-md flex-1"
                  >
                    Not now
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      markExactAlarmPrompted();
                      setShowExactAlarmPrompt(false);
                      await openExactAlarmSettings();
                    }}
                    className="ss-btn ss-btn-primary ss-btn-md flex-1"
                  >
                    Open Settings
                  </button>
                </div>
              </motion.div>
            </div>
          </AnimatePresence>
        )}

      <AnimatePresence>
        {appToast && (
          <PremiumToast
            message={appToast.message}
            type={appToast.type}
            onClose={() => setAppToast(null)}
          />
        )}
      </AnimatePresence>

      {/* Dark Connecting Fallback while cold-start call auth restores */}
      {!activeAcceptedCall && pendingCallConnecting && (
        <CallConnectingPlaceholder
          partnerName={pendingCallConnecting.partnerName}
          partnerPhoto={pendingCallConnecting.partnerPhoto}
        />
      )}

      {/* App-Level Call Modals */}
      {activeAcceptedCall && (
        <Suspense
          fallback={
            <CallConnectingPlaceholder
              partnerName={activeAcceptedCall.partnerName}
              partnerPhoto={activeAcceptedCall.partnerPhoto}
              partnerUid={activeAcceptedCall.partnerUid}
            />
          }
        >
          {(() => {
            const effectiveUid =
              firebaseUser?.uid ||
              auth.currentUser?.uid ||
              currentUserProfile?.uid ||
              (() => {
                try {
                  const saved = safeLocalStorage.getItem("swap_cache_user_profile");
                  if (saved) return JSON.parse(saved)?.uid || "";
                } catch (_) {
                  // INTENTIONAL: Corrupted cached profile JSON falls back to current_user_id key.
                }
                return safeLocalStorage.getItem("current_user_id") || "";
              })() ||
              "";

            const isSwapMeeting = Boolean(
              activeAcceptedCall.isLiveSwap ||
              (activeAcceptedCall.sessionId &&
                !activeAcceptedCall.sessionId.startsWith("chat_") &&
                activeAcceptedCall.skillName !== "Chat Call")
            );

            if (isSwapMeeting) {
              const matchedSession = sessions.find((s) => s.id === activeAcceptedCall.sessionId);
              return (
                <LiveSwapCallModal
                  isOpen={true}
                  onClose={() => {
                    const resolvedCallId =
                      (isValidCallId(activeAcceptedCall?.incomingCallId) ? activeAcceptedCall.incomingCallId : undefined) ||
                      callSignalingService.getActiveCallId() ||
                      undefined;
                    if (isValidCallId(resolvedCallId)) {
                      stopAllCallSounds(resolvedCallId);
                      callSignalingService.resetCallState(resolvedCallId);
                      activeCallSessionService.endActiveCallExplicitly("Live swap call closed", resolvedCallId);
                      mobileForegroundService.stopCallForegroundService(resolvedCallId).catch((err) => {
                        logWarn("call.foregroundService.stop", err);
                      });
                    }
                    if (effectiveUid && !callSignalingService.hasActiveCall()) {
                      callSignalingService.setUserInCallPresence(effectiveUid, false).catch((err) => {
                        logWarn("call.presence.update", err);
                      });
                    }
                    if (
                      activeAcceptedCall.sessionId &&
                      pauseSessionSkipDismissRef.current !== activeAcceptedCall.sessionId
                    ) {
                      setDismissedTopBanners((prev) => ({ ...prev, [activeAcceptedCall.sessionId]: true }));
                    }
                    pauseSessionSkipDismissRef.current = null;
                    setActiveAcceptedCall(null);
                    setPendingCallConnecting(null);
                    setIsCallLaunchStartup(false);
                    setIncomingCall(null);
                    restoreAndroidLockScreenAfterCall();
                  }}
                  partnerName={activeAcceptedCall.partnerName}
                  partnerPhoto={activeAcceptedCall.partnerPhoto}
                  partnerUid={activeAcceptedCall.partnerUid || ""}
                  sessionId={activeAcceptedCall.sessionId}
                  conversationId={activeAcceptedCall.conversationId}
                  skillName={activeAcceptedCall.skillName || matchedSession?.skillName || matchedSession?.skill || "Live Swap Session"}
                  sessionDuration={activeAcceptedCall.sessionDuration ?? matchedSession?.duration ?? 30}
                  scheduledTime={activeAcceptedCall.scheduledTime ?? matchedSession?.scheduledTime}
                  sessionEndTime={activeAcceptedCall.sessionEndTime ?? matchedSession?.sessionEndTime}
                  currentUserId={effectiveUid || "current_user"}
                  currentUserName={currentUserProfile?.fullName || firebaseUser?.displayName || auth.currentUser?.displayName || "You"}
                  currentUserPhoto={resolveUserAvatarUrl(currentUserProfile, { fallbackUser: firebaseUser || auth.currentUser })}
                  incomingCallId={activeAcceptedCall.incomingCallId}
                  isCaller={activeAcceptedCall.isCaller ?? false}
                  initialCallType={activeAcceptedCall.initialCallType || "video"}
                  onSessionCompleted={(completedSessionId: string, outcome?: LiveSwapSessionOutcome) => {
                    const targetSessionId = completedSessionId || activeAcceptedCall.sessionId;
                    if (outcome?.mode === "pause" && targetSessionId) {
                      pauseSessionSkipDismissRef.current = targetSessionId;
                      setDismissedTopBanners((prev) => {
                        if (!prev[targetSessionId]) return prev;
                        const next = { ...prev };
                        delete next[targetSessionId];
                        return next;
                      });
                    }
                    setActiveAcceptedCall(null);
                    setPendingCallConnecting(null);
                    setIsCallLaunchStartup(false);
                    handleNavigateTab("sessions");
                    if (outcome) {
                      setPostSessionOutcome({
                        ...outcome,
                        sessionId: targetSessionId,
                      });
                    }
                    restoreAndroidLockScreenAfterCall();
                  }}
                />
              );
            }

            return (
              <ChatCallModal
                isOpen={true}
                onClose={() => {
                  const resolvedCallId =
                    (isValidCallId(activeAcceptedCall?.incomingCallId) ? activeAcceptedCall.incomingCallId : undefined) ||
                    callSignalingService.getActiveCallId() ||
                    undefined;
                  if (isValidCallId(resolvedCallId)) {
                    stopAllCallSounds(resolvedCallId);
                    callSignalingService.resetCallState(resolvedCallId);
                    activeCallSessionService.endActiveCallExplicitly("Call modal closed", resolvedCallId);
                    mobileForegroundService.stopCallForegroundService(resolvedCallId).catch((err) => {
                      logWarn("call.foregroundService.stop", err);
                    });
                  }
                    if (effectiveUid && !callSignalingService.hasActiveCall()) {
                      callSignalingService.setUserInCallPresence(effectiveUid, false).catch((err) => {
                        logWarn("call.presence.update", err);
                      });
                    }
                    try {
                      activeAcceptedCall.previewStream?.getTracks().forEach((track) => track.stop());
                    } catch (err) {
                      logWarn("call.previewStream.stop", err);
                    }
                    setActiveAcceptedCall(null);
                    setPendingCallConnecting(null);
                    setIsCallLaunchStartup(false);
                    setIncomingCall(null);
                    restoreAndroidLockScreenAfterCall();
                  }}
                  partnerName={activeAcceptedCall.partnerName}
                  partnerPhoto={activeAcceptedCall.partnerPhoto}
                  partnerUid={activeAcceptedCall.partnerUid}
                  sessionId={activeAcceptedCall.sessionId}
                  skillName={activeAcceptedCall.skillName}
                  sessionDuration={activeAcceptedCall.sessionDuration}
                  currentUserId={effectiveUid || "current_user"}
                  currentUserName={currentUserProfile?.fullName || firebaseUser?.displayName || auth.currentUser?.displayName || "You"}
                  currentUserPhoto={resolveUserAvatarUrl(currentUserProfile, { fallbackUser: firebaseUser || auth.currentUser })}
                  incomingCallId={activeAcceptedCall.incomingCallId}
                  isCaller={activeAcceptedCall.isCaller ?? false}
                  callType={activeAcceptedCall.initialCallType || "video"}
                  conversationId={activeAcceptedCall.conversationId}
                  previewStream={activeAcceptedCall.previewStream}
                  onSessionCompleted={() => {
                    try {
                      activeAcceptedCall.previewStream?.getTracks().forEach((track) => track.stop());
                    } catch (err) {
                      logWarn("call.previewStream.stop", err);
                    }
                    setActiveAcceptedCall(null);
                    setPendingCallConnecting(null);
                    setIsCallLaunchStartup(false);
                    restoreAndroidLockScreenAfterCall();
                    // In-chat calls stay in current chat/messages view; never redirect to sessions
                  }}
                />
              );
          })()}
        </Suspense>
      )}

      {/* Post-Session Summary (Paused Rejoin / Professional Rating & Certificate Unlock) */}
      {postSessionOutcome && (
        <Suspense fallback={null}>
          <PostSessionSummaryModal
            isOpen={Boolean(postSessionOutcome)}
            outcome={postSessionOutcome}
            session={sessions.find((s) => s.id === postSessionOutcome?.sessionId) || null}
            currentUserId={firebaseUser?.uid || auth.currentUser?.uid || currentUserProfile?.uid || ""}
            currentUserProfile={currentUserProfile}
            profilesCache={getProfilesCacheSnapshot()}
            onClose={() => setPostSessionOutcome(null)}
            onNavigateToSessions={() => handleNavigateTab("sessions")}
            onRejoinSession={() => {
              if (!postSessionOutcome) return;
              const matched = sessions.find((s) => s.id === postSessionOutcome.sessionId);
              const existingCallId = (matched as any)?.currentCallId || undefined;
              const targetSessionId = postSessionOutcome.sessionId;
              const partnerName = postSessionOutcome.partnerName;
              const partnerPhoto = postSessionOutcome.partnerPhoto;
              const partnerUid = postSessionOutcome.partnerUid;
              const skillName =
                postSessionOutcome.skillName || matched?.skillName || matched?.skill || "Live Swap Session";
              const sessionDuration = postSessionOutcome.sessionDuration ?? matched?.duration ?? 30;
              const scheduledTime = postSessionOutcome.scheduledTime ?? matched?.scheduledTime;
              const sessionEndTime = postSessionOutcome.sessionEndTime ?? matched?.sessionEndTime;

              setPostSessionOutcome(null);
              handleStartCallFromSession({
                sessionId: targetSessionId,
                partnerName,
                partnerPhoto,
                partnerUid,
                skillName,
                sessionDuration,
                scheduledTime,
                sessionEndTime,
                isCaller: !existingCallId,
                incomingCallId: existingCallId,
                initialCallType: "video",
              });
            }}
            onOpenCertificate={(certSession) => {
              setPostSessionOutcome(null);
              setPostSessionCert(certSession);
            }}
          />
        </Suspense>
      )}

      {/* Verified PDF Certificate Viewer Launched from Post-Session Summary */}
      {postSessionCert && (
        <Suspense fallback={null}>
          <CertificateModal
            session={postSessionCert}
            currentUserId={firebaseUser?.uid || auth.currentUser?.uid || currentUserProfile?.uid || ""}
            profilesCache={getProfilesCacheSnapshot()}
            currentUserProfile={currentUserProfile}
            onClose={() => setPostSessionCert(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
