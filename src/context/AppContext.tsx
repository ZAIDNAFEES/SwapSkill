import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from "react";
import { onAuthStateChanged, onIdTokenChanged, User } from "firebase/auth";
import { 
  doc, 
  getDoc, 
  getDocFromCache,
  getDocs, 
  setDoc, 
  updateDoc,
  collection, 
  query, 
  where, 
  limit, 
  limitToLast,
  onSnapshot, 
  orderBy,
  runTransaction,
  addDoc,
  writeBatch,
  startAfter,
  serverTimestamp,
  arrayUnion,
  arrayRemove,
  increment,
  disableNetwork,
  enableNetwork,
  waitForPendingWrites
} from "firebase/firestore";
import { Capacitor } from "@capacitor/core";
import { auth, db, legacyDefaultDb } from "../firebase";
import {
  getFirestoreDbMeta,
  getUserDocWithLegacyFallback,
  hasSubstantiveProfileIdentity,
  isActiveUserProfile,
  isDisplayableUserProfile,
  logProfileDiagnostic,
  mergeUserProfiles,
  normalizeUserProfile,
  queryUsersMergedWithLegacy,
} from "../utils/profileLoader";
import { mobileLifecycleService } from "../services/mobile/lifecycle";
import { callSignalingService } from "../services/callSignalingService";
import { activeCallSessionService } from "../services/activeCallSessionService";
import { isUserEmailVerifiedOrTrusted } from "../utils/firebaseEmailActions";
import { needsGoogleCredentialSetup } from "../utils/passwordAndUsername";
import type { AccountLifecycleAction } from "../utils/accountLifecycle";
import { UserProfile, Chat, Session, Message } from "../types";
import { trackLoginSession } from "../utils/loginTracker";
import { isCallActivityNotification, isExcludedFromActivityCenter } from "../utils/activityNotifications";
import { safeLocalStorage } from "../utils/safeStorage";
import { logWarn } from "../utils/logger";
import { writeRateLimitedNotification } from "../utils/verifiedNotificationClient";
import { 
  soundService, 
  SoundPreferences, 
  playNotificationSound, 
  playSessionRequestReceived, 
  playSessionAccepted, 
  playNewChatMessage 
} from "../utils/sound";
import { crossPlatformNotificationManager } from "../services/notificationAdapter";
import { activeChatTrackingService } from "../services/activeChatTrackingService";
import { isChatMuted } from "../utils/mutedChats";
import { 
  consolidateConversations, 
  getFirestoreForChatSource,
  getParticipantKeyFromChat, 
  getTimestampSeconds,
  invalidateMutualFollowCache,
  invalidateResolvedConversationCache,
  normalizeLegacyChatDoc
} from "../utils/conversationUtils";
import {
  haveMessagesChangedForCache,
  hydrateAllUserMessagesFromIdb,
  hydrateTopRecentMessagesFromIdb,
  MAX_CACHED_MESSAGES_PER_CHAT,
  readChatMessagesFromIdb,
  setSyncMemoryCachedMessages,
  writeChatMessagesToIdb,
} from "../utils/messageCacheDb";
import {
  CachedChatMessage,
  clearAllCachedMessages,
  getCachedChatMessages,
  getCachedProfile,
  getMessagesCacheSnapshot,
  getProfilesCacheSnapshot,
  patchCachedChatMessagesBatch,
  replaceAllCachedProfiles,
  setCachedChatMessages,
  setCachedProfile,
  setCachedProfilesBatch,
} from "../stores/appCacheStore";

export interface Notification {
  id: string;
  type: "follower" | "booking" | "review" | "chat" | "call" | "incoming_call";
  senderId: string;
  senderName: string;
  senderPhoto: string;
  referenceId: string;
  message: string;
  read: boolean;
  createdAt: any;
}

interface AppContextType {
  firebaseUser: User | null;
  authVerificationVersion: number;
  refreshAuthVerification: () => Promise<boolean>;
  currentUserProfile: UserProfile | null;
  loadingAuth: boolean;
  isOnline: boolean;
  discoveryUsers: UserProfile[];
  loadingDiscovery: boolean;
  discoveryError: string | null;
  chats: Chat[];
  loadingChats: boolean;
  chatsConnectionHint: string | null;
  sessions: Session[];
  loadingSessions: boolean;
  notifications: Notification[];
  profilesCache: Record<string, UserProfile>;
  hasMoreFeed: boolean;
  loadMoreFeed: () => Promise<void>;
  
  // Sound & Notification Preferences
  soundPreferences: SoundPreferences;
  updateSoundPreferences: (partial: Partial<SoundPreferences>) => void;
  
  // Cache & Background update operations
  fetchProfile: (uid: string, force?: boolean) => Promise<UserProfile | null>;
  updateProfile: (data: Partial<UserProfile>, options?: { skipFirestore?: boolean }) => Promise<void>;
  toggleFollow: (targetUserId: string) => Promise<void>;
  bookSessionOptimistic: (sessionData: Omit<Session, "id" | "createdAt" | "status">) => Promise<Session>;
  
  // Force refreshes
  refreshFeed: (force?: boolean) => Promise<void>;
  refreshSessions: () => Promise<void>;
  refreshChats: () => Promise<void>;
  setProfileInCache: (profile: UserProfile) => void;
  messagesCache: Record<string, CachedChatMessage[]>;
  setMessagesInCache: (chatId: string, messages: CachedChatMessage[]) => void;
  showLogoutConfirm: boolean;
  setShowLogoutConfirm: (show: boolean) => void;
  showDeleteConfirm: boolean;
  setShowDeleteConfirm: (show: boolean) => void;
  accountActionMode: AccountLifecycleAction;
  setAccountActionMode: (mode: AccountLifecycleAction) => void;
  isAccountDeactivated: boolean;
  deactivatedProfileSummary: {
    fullName?: string;
    username?: string;
    photoUrl?: string;
    email?: string;
    deactivatedAt?: any;
  } | null;
  completeAccountReactivation: () => Promise<void>;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export function AppContextProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authVerificationVersion, setAuthVerificationVersion] = useState(0);
  const [currentUserProfile, setCurrentUserProfile] = useState<UserProfile | null>(() => {
    try {
      const saved = safeLocalStorage.getItem("swap_cache_user_profile");
      if (!saved) return null;
      const parsed = JSON.parse(saved);
      const normalized = normalizeUserProfile(parsed, parsed?.uid || "");
      if (hasSubstantiveProfileIdentity(normalized)) {
        return normalized;
      }
      safeLocalStorage.removeItem("swap_cache_user_profile");
      return null;
    } catch (_) {
      return null;
    }
  });
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [isOnline, setIsOnline] = useState(typeof navigator !== "undefined" ? navigator.onLine : true);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [accountActionMode, setAccountActionMode] = useState<AccountLifecycleAction>("delete");
  const [isAccountDeactivated, setIsAccountDeactivated] = useState(false);
  const [deactivatedProfileSummary, setDeactivatedProfileSummary] = useState<{
    fullName?: string;
    username?: string;
    photoUrl?: string;
    email?: string;
    deactivatedAt?: any;
  } | null>(null);
  const [reactivationNonce, setReactivationNonce] = useState(0);
  
  // Sound and Haptic Preferences State
  const [soundPreferences, setSoundPreferences] = useState<SoundPreferences>(() => {
    return soundService.loadPreferences();
  });

  const updateSoundPreferences = useCallback((partial: Partial<SoundPreferences>) => {
    const updated = soundService.updatePreferences(partial);
    setSoundPreferences(updated);

    // Synchronize to Firestore user profile if logged in
    if (currentUserProfile?.uid) {
      const uid = currentUserProfile.uid;
      const existingSettings = currentUserProfile.notificationSettings || {};
      const newSettings = { ...existingSettings, ...partial };
      setCurrentUserProfile(prev => prev ? { ...prev, notificationSettings: newSettings } : null);
      updateDoc(doc(db, "users", uid), {
        notificationSettings: newSettings
      }).catch(async (err: any) => {
        if (err?.code === "not-found" && legacyDefaultDb) {
          try {
            const legacyRef = doc(legacyDefaultDb, "users", uid);
            const snap = await getDoc(legacyRef);
            if (snap.exists()) {
              await updateDoc(legacyRef, { notificationSettings: newSettings });
              return;
            }
          } catch (legacyErr) {
            logWarn("profile.soundSettings.legacySync", legacyErr);
          }
        }
        console.warn("Failed to sync sound settings to Firestore:", err);
      });
    }
  }, [currentUserProfile?.uid, currentUserProfile?.notificationSettings]);

  // Synchronize Firestore userProfile sound preferences when loaded
  useEffect(() => {
    if (currentUserProfile?.notificationSettings) {
      const settings = currentUserProfile.notificationSettings;
      const partial: Partial<SoundPreferences> = {};
      if (typeof settings.notificationSounds === "boolean") partial.notificationSounds = settings.notificationSounds;
      if (typeof settings.callRingtone === "boolean") partial.callRingtone = settings.callRingtone;
      if (typeof settings.chatSounds === "boolean") partial.chatSounds = settings.chatSounds;
      if (typeof settings.sessionReminderSounds === "boolean") partial.sessionReminderSounds = settings.sessionReminderSounds;
      if (typeof settings.sessionStartSounds === "boolean") partial.sessionStartSounds = settings.sessionStartSounds;
      if (typeof settings.vibrationFeedback === "boolean") partial.vibrationFeedback = settings.vibrationFeedback;
      
      if (Object.keys(partial).length > 0) {
        const updated = soundService.updatePreferences(partial);
        setSoundPreferences(updated);
      }
    }
  }, [currentUserProfile?.uid]);
  
  // External cache hydration for profiles (never triggers global AppContext re-renders)
  const initialProfilesHydratedRef = useRef(false);
  if (!initialProfilesHydratedRef.current) {
    initialProfilesHydratedRef.current = true;
    try {
      const saved = safeLocalStorage.getItem("swap_cache_profiles_map");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === "object") {
          const sanitized: Record<string, UserProfile> = {};
          for (const [k, raw] of Object.entries(parsed)) {
            const normalized = normalizeUserProfile(raw, k);
            if (isActiveUserProfile(normalized) && hasSubstantiveProfileIdentity(normalized)) {
              sanitized[normalized.uid] = normalized;
            }
          }
          if (Object.keys(sanitized).length > 0) {
            replaceAllCachedProfiles(sanitized);
          }
        }
      }
    } catch (_) {
      // INTENTIONAL: Corrupt cached profiles JSON falls back to empty external cache.
    }
  }

  const prewarmedChatSigRef = useRef<Map<string, number>>(new Map());
  const prewarmInFlightRef = useRef<Set<string>>(new Set());
  const idbWriteTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const setMessagesInCache = useCallback((chatId: string, messages: CachedChatMessage[]) => {
    const uid = auth.currentUser?.uid || currentUserProfileRef.current?.uid || "";
    const prevList = getCachedChatMessages(chatId);
    const limitedMessages = setSyncMemoryCachedMessages(uid, chatId, messages) as CachedChatMessage[];
    if (!haveMessagesChangedForCache(prevList, limitedMessages)) {
      return;
    }
    if (uid) {
      if (idbWriteTimersRef.current[chatId]) {
        clearTimeout(idbWriteTimersRef.current[chatId]);
      }
      idbWriteTimersRef.current[chatId] = setTimeout(() => {
        delete idbWriteTimersRef.current[chatId];
        void writeChatMessagesToIdb(uid, chatId, limitedMessages);
      }, 300);
    }
    setCachedChatMessages(chatId, limitedMessages);
  }, []);
  
  // Lists
  const [discoveryUsers, setDiscoveryUsers] = useState<UserProfile[]>(() => {
    try {
      const saved = safeLocalStorage.getItem("swap_cache_discovery");
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map((raw) => normalizeUserProfile(raw, raw?.uid || ""))
        .filter((u) => isActiveUserProfile(u) && isDisplayableUserProfile(u));
    } catch (_) {
      return [];
    }
  });
  const [loadingDiscovery, setLoadingDiscovery] = useState<boolean>(() => {
    try {
      const saved = safeLocalStorage.getItem("swap_cache_discovery");
      if (!saved) return true;
      const parsed = JSON.parse(saved);
      if (!Array.isArray(parsed)) return true;
      const validCount = parsed
        .map((raw) => normalizeUserProfile(raw, raw?.uid || ""))
        .filter((u) => isActiveUserProfile(u) && isDisplayableUserProfile(u)).length;
      return validCount === 0;
    } catch (_) {
      return true;
    }
  });
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  
  const [chats, setChats] = useState<Chat[]>(() => {
    try {
      const saved = safeLocalStorage.getItem("swap_cache_chats");
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  });
  const [loadingChats, setLoadingChats] = useState<boolean>(true);
  const [chatsConnectionHint, setChatsConnectionHint] = useState<string | null>(null);
  
  const [sessions, setSessions] = useState<Session[]>(() => {
    try {
      const saved = safeLocalStorage.getItem("swap_cache_sessions");
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  });
  const [loadingSessions, setLoadingSessions] = useState<boolean>(() => {
    try {
      const saved = safeLocalStorage.getItem("swap_cache_sessions");
      if (!saved) return true;
      const parsed = JSON.parse(saved);
      return !Array.isArray(parsed) || parsed.length === 0;
    } catch (_) {
      return true;
    }
  });

  const [notifications, setNotifications] = useState<Notification[]>(() => {
    try {
      const saved = safeLocalStorage.getItem("swap_cache_notifications");
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      return Array.isArray(parsed)
        ? parsed.filter((n) => !isExcludedFromActivityCenter(n))
        : [];
    } catch (_) {
      return [];
    }
  });

  // Track active real-time listeners for easy teardown
  const listenersRef = React.useRef<Array<() => void>>([]);
  const backgroundTimersRef = useRef<any[]>([]);
  const hasLoadedDiscoveryRef = useRef<boolean>(discoveryUsers.length > 0);
  const hasLoadedChatsRef = useRef<boolean>(chats.length > 0);
  const hasLoadedSessionsRef = useRef<boolean>(sessions.length > 0);

  // Throttle references for background and manual feed refreshes
  const lastFeedFetchRef = useRef<number>(0);
  const feedFetchPromiseRef = useRef<Promise<void> | null>(null);

  const lastSessionsFetchRef = useRef<number>(0);
  const sessionsFetchPromiseRef = useRef<Promise<void> | null>(null);

  const lastChatsFetchRef = useRef<number>(0);
  const chatsFetchPromiseRef = useRef<Promise<void> | null>(null);

  // Discovery pagination state
  const [hasMoreFeed, setHasMoreFeed] = useState(true);
  const lastFeedDocRef = useRef<any>(null);
  const lastLegacyFeedDocRef = useRef<any>(null);
  const inFlightFollowsRef = useRef<Set<string>>(new Set());

  const discoveryUsersRef = useRef<UserProfile[]>(discoveryUsers);
  useEffect(() => {
    discoveryUsersRef.current = discoveryUsers;
  }, [discoveryUsers]);

  const chatsRef = useRef<Chat[]>(chats);
  useEffect(() => {
    chatsRef.current = chats;
  }, [chats]);

  // 1a. Fast resume recovery for stalled Firestore WatchChange long-polling streams on Android Doze/Background
  // Uses local resume tokens (0 reads of unchanged docs) and guards offline writes with a short waitForPendingWrites race.
  const lastBackgroundAtRef = useRef<number>(0);
  const lastResumeReconnectRef = useRef<number>(0);
  useEffect(() => {
    const unsubLifecycle = mobileLifecycleService.addAppStateListener((isActive) => {
      const now = Date.now();
      if (!isActive) {
        lastBackgroundAtRef.current = now;
        return;
      }
      if (!auth.currentUser) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      const sleptMs = lastBackgroundAtRef.current > 0 ? now - lastBackgroundAtRef.current : 0;
      if (sleptMs < 3500) return;
      if (now - lastResumeReconnectRef.current < 6000) return;
      lastResumeReconnectRef.current = now;

      void (async () => {
        try {
          await Promise.race([
            waitForPendingWrites(db).catch((err) => {
              logWarn("firestore.pendingWrites", err);
            }),
            new Promise((resolve) => setTimeout(resolve, 700)),
          ]);
          await disableNetwork(db);
        } catch (err) {
          logWarn("firestore.disableNetwork", err);
        } finally {
          try {
            await enableNetwork(db);
          } catch (err) {
            logWarn("firestore.enableNetwork", err);
          }
        }
      })();
    });
    return () => unsubLifecycle();
  }, []);

  // 1. Sync online/offline status (Do NOT tear down active Firestore listeners on reconnect;
  // Firestore SDK auto-resumes incremental delta sync cleanly without re-reading collections)
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (firebaseUser && listenersRef.current.length === 0) {
        preloadData(firebaseUser.uid);
      }
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [firebaseUser]);

  // 1b. Real-time User Presence Heartbeat (Active/Idle/Offline status sync)
  useEffect(() => {
    const uid = firebaseUser?.uid;
    if (!uid) return;

    const presenceRef = doc(db, "userPresence", uid);
    let isEffectActive = true;

    let lastActivity = Date.now();
    const handleActivity = () => {
      lastActivity = Date.now();
    };

    window.addEventListener("mousemove", handleActivity);
    window.addEventListener("keydown", handleActivity);
    window.addEventListener("click", handleActivity);
    window.addEventListener("scroll", handleActivity);

    let lastRecordedStatus: "online" | "offline" | null = null;
    let lastPresenceWriteTime = 0;

    const updatePresence = async (status: "online" | "offline", force = false) => {
      if (auth.currentUser?.uid !== uid) {
        return;
      }
      const now = Date.now();
      const hasLiveCall = callSignalingService.hasActiveCall() || activeCallSessionService.hasActiveCall();
      // Quota protector: Only write to Firestore if status actually changed or at least 5 minutes elapsed
      if (!force && lastRecordedStatus === status && now - lastPresenceWriteTime < 300000) {
        return;
      }
      lastRecordedStatus = status;
      lastPresenceWriteTime = now;

      const presencePayload: Record<string, any> = {
        id: uid,
        userId: uid,
        status,
        lastSeen: serverTimestamp(),
      };
      if (!hasLiveCall) {
        presencePayload.inCall = false;
        presencePayload.inCallUpdatedAt = now;
        presencePayload.inCallSessionId = null;
        presencePayload.inCallPartnerUid = null;
        presencePayload.inCallId = null;
        presencePayload.inCallState = null;
      }

      try {
        await setDoc(presenceRef, presencePayload, { merge: true });
      } catch (err: any) {
        const isPermissionDenied =
          err?.code === "permission-denied" ||
          String(err?.message || "").toLowerCase().includes("missing or insufficient permissions");

        // Sign-out or account teardown can invalidate auth mid-flight; skip quietly.
        if (isPermissionDenied && auth.currentUser?.uid !== uid) {
          return;
        }

        if (isPermissionDenied && auth.currentUser?.uid === uid && isEffectActive) {
          try {
            await auth.currentUser.getIdToken(true);
            if (auth.currentUser?.uid === uid) {
              await setDoc(presenceRef, presencePayload, { merge: true });
              return;
            }
            return;
          } catch (retryErr: any) {
            if (auth.currentUser?.uid !== uid) return;
            lastRecordedStatus = null;
            console.warn("Presence sync skipped after token refresh:", retryErr?.code || retryErr?.message || retryErr);
            return;
          }
        }

        lastRecordedStatus = null;
        console.warn("Error updating presence:", err);
      }
    };

    const handleVisibilityChange = () => {
      const hasLiveCall = callSignalingService.hasActiveCall() || activeCallSessionService.hasActiveCall();
      if (document.visibilityState === "hidden") {
        if (!hasLiveCall) {
          void updatePresence("offline");
        }
      } else {
        void updatePresence("online");
      }
    };

    const handleBeforeUnload = () => {
      void updatePresence("offline", true);
    };

    const handleOnline = () => void updatePresence("online");
    const handleOffline = () => void updatePresence("offline");

    window.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("pagehide", handleBeforeUnload);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    // Initial online state - defer to background so startup render is immediate
    const presenceInitTimer = setTimeout(() => {
      if (isEffectActive && auth.currentUser?.uid === uid) {
        void updatePresence("online", true);
      }
    }, 2000);

    // Heartbeat check every 2 minutes (only writes if state changed or 5 minutes passed)
    const interval = setInterval(() => {
      const hasLiveCall = callSignalingService.hasActiveCall() || activeCallSessionService.hasActiveCall();
      const idleTimeMins = (Date.now() - lastActivity) / 1000 / 60;
      if (!hasLiveCall && (document.visibilityState === "hidden" || idleTimeMins > 5)) {
        void updatePresence("offline");
      } else {
        void updatePresence("online");
      }
    }, 120000);

    return () => {
      isEffectActive = false;
      clearTimeout(presenceInitTimer);
      clearInterval(interval);
      window.removeEventListener("mousemove", handleActivity);
      window.removeEventListener("keydown", handleActivity);
      window.removeEventListener("click", handleActivity);
      window.removeEventListener("scroll", handleActivity);
      window.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("pagehide", handleBeforeUnload);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      if (auth.currentUser?.uid === uid) {
        void updatePresence("offline");
      }
    };
  }, [firebaseUser?.uid]);

  // Save key caches to safeLocalStorage
  const saveToCache = (key: string, data: any) => {
    try {
      safeLocalStorage.setItem(key, JSON.stringify(data));
    } catch (e) {
      logWarn("cache.storage.write", e, { key });
    }
  };

  const debounceCacheTimersRef = useRef<Record<string, any>>({});
  const saveToCacheDebounced = (key: string, data: any, delay = 500) => {
    if (debounceCacheTimersRef.current[key]) {
      clearTimeout(debounceCacheTimersRef.current[key]);
    }
    debounceCacheTimersRef.current[key] = setTimeout(() => {
      saveToCache(key, data);
      delete debounceCacheTimersRef.current[key];
    }, delay);
  };

  const setProfileInCache = useCallback((rawProfile: UserProfile) => {
    if (!rawProfile?.uid) return;
    const profile = normalizeUserProfile(rawProfile, rawProfile.uid);
    const existing = getCachedProfile(profile.uid);
    if (existing && !hasSubstantiveProfileIdentity(profile) && hasSubstantiveProfileIdentity(existing)) {
      return;
    }
    const nextProfile = existing ? mergeUserProfiles(profile, existing) : profile;
    if (
      existing &&
      existing.fullName === nextProfile.fullName &&
      existing.username === nextProfile.username &&
      (existing.profilePhotoUrl || existing.photoUrl || existing.photoURL) ===
        (nextProfile.profilePhotoUrl || nextProfile.photoUrl || nextProfile.photoURL) &&
      (existing.coverPhotoUrl || existing.coverUrl) ===
        (nextProfile.coverPhotoUrl || nextProfile.coverUrl) &&
      Boolean(existing.photoRemoved) === Boolean(nextProfile.photoRemoved) &&
      Boolean(existing.coverRemoved) === Boolean(nextProfile.coverRemoved) &&
      existing.bio === nextProfile.bio &&
      (existing.followersCount || 0) === (nextProfile.followersCount || 0) &&
      (existing.followingCount || 0) === (nextProfile.followingCount || 0) &&
      (existing.sessionsCount || 0) === (nextProfile.sessionsCount || 0) &&
      (existing.skillsToTeach?.length || 0) === (nextProfile.skillsToTeach?.length || 0) &&
      (existing.skillsToLearn?.length || 0) === (nextProfile.skillsToLearn?.length || 0) &&
      Boolean(existing.verified) === Boolean(nextProfile.verified)
    ) {
      return;
    }
    if (setCachedProfile(profile.uid, nextProfile)) {
      saveToCacheDebounced("swap_cache_profiles_map", getProfilesCacheSnapshot(), 800);
    }
  }, []);

  // 2. Fetch/Check Profile helper (instant cache-first, non-destructive dual-DB lookup)
  const fetchProfile = useCallback(async (uid: string, force = false): Promise<UserProfile | null> => {
    if (!uid) return null;
    const cached = getCachedProfile(uid);

    const fetchPromise = async () => {
      let timerId: any = null;
      try {
        const docRef = doc(db, "users", uid);

        // Try reading from local cache first for instant UI response (only if substantive)
        if (!force) {
          try {
            const cachedSnap = await getDocFromCache(docRef);
            if (cachedSnap.exists()) {
              const cachedData = normalizeUserProfile(cachedSnap.data(), cachedSnap.id);
              if (hasSubstantiveProfileIdentity(cachedData)) {
                setProfileInCache(cachedData);
                if (uid === auth.currentUser?.uid) {
                  setCurrentUserProfile((prev) => {
                    const next = prev ? mergeUserProfiles(cachedData, prev) : cachedData;
                    return next;
                  });
                }
              }
            }
          } catch (_) {
            // Cache miss or disabled
          }
        }

        const timeoutPromise = new Promise<null>((_, reject) => {
          timerId = setTimeout(() => reject(new Error("Timeout")), 10000);
        });

        const resolved = await Promise.race([
          getUserDocWithLegacyFallback(uid),
          timeoutPromise
        ]);

        if (resolved?.data) {
          const freshData = resolved.data;
          if (uid === auth.currentUser?.uid && !freshData.email && auth.currentUser?.email) {
            freshData.email = auth.currentUser.email;
          }
          setProfileInCache(freshData);
          if (uid === auth.currentUser?.uid) {
            setCurrentUserProfile(freshData);
            saveToCache("swap_cache_user_profile", freshData);
          }
          return freshData;
        }
      } catch (err: any) {
        const meta = getFirestoreDbMeta(db);
        logProfileDiagnostic({
          stage: "fetchProfile:error",
          uid,
          projectId: meta.projectId,
          databaseId: meta.databaseId,
          errorCode: err?.code,
          errorMessage: err?.message,
        });
        if (err?.message === "Timeout") {
          console.warn(`[Profile Fetch] Background update timed out for ${uid}. Using cached state.`);
        } else {
          console.warn("[Profile Fetch] Silent profile background fetch note:", uid, err?.message || err);
        }
      } finally {
        if (timerId) clearTimeout(timerId);
      }
      return null;
    };

    if (cached && hasSubstantiveProfileIdentity(cached) && !force) {
      fetchPromise();
      return cached;
    }

    const fetched = await fetchPromise();
    return fetched || (cached && hasSubstantiveProfileIdentity(cached) ? cached : null);
  }, [setProfileInCache]);

  // Feed/Discovery Refresh (Merges primary + legacy "(default)" profiles non-destructively)
  const refreshFeed = useCallback(async (force = false) => {
    const now = Date.now();
    // Throttle if fetched recently or already populated from cache unless forced
    if (!force && discoveryUsersRef.current.length > 0 && now - lastFeedFetchRef.current < 60000) {
      hasLoadedDiscoveryRef.current = true;
      setLoadingDiscovery(false);
      return Promise.resolve();
    }
    if (!force && now - lastFeedFetchRef.current < 15000) {
      if (feedFetchPromiseRef.current) {
        return feedFetchPromiseRef.current;
      }
      if (hasLoadedDiscoveryRef.current || discoveryUsersRef.current.length > 0) {
        setLoadingDiscovery(false);
      }
      return Promise.resolve();
    }

    if (feedFetchPromiseRef.current) {
      return feedFetchPromiseRef.current;
    }

    // Only activate full-page skeleton on true initial load with zero cached profiles
    if (!hasLoadedDiscoveryRef.current && discoveryUsersRef.current.length === 0) {
      setLoadingDiscovery(true);
    }
    setDiscoveryError(null);

    feedFetchPromiseRef.current = (async () => {
      try {
        const { users, primaryDocs, legacyDocs } = await queryUsersMergedWithLegacy((targetDb) =>
          query(collection(targetDb, "users"), limit(12))
        );

        lastFeedFetchRef.current = Date.now();
        const currentUid = auth.currentUser?.uid;
        const loadedUsers: UserProfile[] = [];
        const newProfilesMap: Record<string, UserProfile> = {};

        users.forEach((user) => {
          newProfilesMap[user.uid] = user;
          if (user.uid !== currentUid) {
            loadedUsers.push(user);
          }
        });

        if (Object.keys(newProfilesMap).length > 0) {
          if (setCachedProfilesBatch(newProfilesMap).length > 0) {
            saveToCacheDebounced("swap_cache_profiles_map", getProfilesCacheSnapshot(), 800);
          }
        }

        lastFeedDocRef.current = primaryDocs.length > 0 ? primaryDocs[primaryDocs.length - 1] : null;
        lastLegacyFeedDocRef.current = legacyDocs.length > 0 ? legacyDocs[legacyDocs.length - 1] : null;
        setHasMoreFeed(primaryDocs.length === 12 || legacyDocs.length === 12);

        setDiscoveryUsers(loadedUsers);
        setDiscoveryError(null);
        saveToCache("swap_cache_discovery", loadedUsers);
      } catch (err: any) {
        lastFeedFetchRef.current = 0;
        console.error("Error loading feed:", err);
        setDiscoveryError(err?.message || "Unable to load community profiles.");
      } finally {
        hasLoadedDiscoveryRef.current = true;
        setLoadingDiscovery(false);
        feedFetchPromiseRef.current = null;
      }
    })();

    return feedFetchPromiseRef.current;
  }, []);

  // Load More Feed for Pagination across primary and legacy DB cursors
  const loadMoreFeed = useCallback(async () => {
    if (!hasMoreFeed || (!lastFeedDocRef.current && !lastLegacyFeedDocRef.current) || feedFetchPromiseRef.current) return;

    feedFetchPromiseRef.current = (async () => {
      try {
        const queries: Array<Promise<{ source: "primary" | "legacy"; docs: any[] }>> = [];
        if (lastFeedDocRef.current) {
          const qPrimary = query(collection(db, "users"), startAfter(lastFeedDocRef.current), limit(12));
          queries.push(getDocs(qPrimary).then((s) => ({ source: "primary" as const, docs: s.docs })));
        }
        if (legacyDefaultDb && lastLegacyFeedDocRef.current) {
          const qLegacy = query(collection(legacyDefaultDb, "users"), startAfter(lastLegacyFeedDocRef.current), limit(12));
          queries.push(getDocs(qLegacy).then((s) => ({ source: "legacy" as const, docs: s.docs })));
        }

        const settled = await Promise.allSettled(queries);
        let primaryMore = false;
        let legacyMore = false;
        const currentUid = auth.currentUser?.uid;
        const mergedMap = new Map<string, UserProfile>();
        const legacySeenIds = new Set<string>();

        for (const res of settled) {
          if (res.status !== "fulfilled") continue;
          const { source, docs } = res.value;
          if (source === "primary") {
            lastFeedDocRef.current = docs.length > 0 ? docs[docs.length - 1] : null;
            primaryMore = docs.length === 12;
          } else {
            lastLegacyFeedDocRef.current = docs.length > 0 ? docs[docs.length - 1] : null;
            legacyMore = docs.length === 12;
          }
          for (const d of docs) {
            const normalized = normalizeUserProfile(d.data(), d.id);
            if (source === "legacy") legacySeenIds.add(normalized.uid);
            if (!isActiveUserProfile(normalized)) continue;
            const existing = mergedMap.get(normalized.uid);
            mergedMap.set(
              normalized.uid,
              existing ? mergeUserProfiles(source === "primary" ? normalized : existing, source === "legacy" ? normalized : existing) : normalized
            );
          }
        }

        if (legacyDefaultDb && legacyDefaultDb !== db) {
          const stubUids = Array.from(mergedMap.values())
            .filter((u) => !isDisplayableUserProfile(u) && !legacySeenIds.has(u.uid))
            .map((u) => u.uid)
            .slice(0, 12);
          if (stubUids.length > 0) {
            const legacyHydrations = await Promise.allSettled(
              stubUids.map((uid) => getDoc(doc(legacyDefaultDb!, "users", uid)))
            );
            legacyHydrations.forEach((res) => {
              if (res.status !== "fulfilled" || !res.value.exists()) return;
              const legacyProfile = normalizeUserProfile(res.value.data(), res.value.id);
              if (!isActiveUserProfile(legacyProfile)) return;
              const existing = mergedMap.get(legacyProfile.uid);
              mergedMap.set(
                legacyProfile.uid,
                existing ? mergeUserProfiles(existing, legacyProfile) : legacyProfile
              );
            });
          }
        }

        const loadedUsers: UserProfile[] = [];
        const newProfilesMap: Record<string, UserProfile> = {};
        mergedMap.forEach((user) => {
          if (!isDisplayableUserProfile(user)) return;
          newProfilesMap[user.uid] = user;
          if (user.uid !== currentUid) {
            loadedUsers.push(user);
          }
        });

        setHasMoreFeed(primaryMore || legacyMore);

        if (Object.keys(newProfilesMap).length > 0) {
          if (setCachedProfilesBatch(newProfilesMap).length > 0) {
            saveToCacheDebounced("swap_cache_profiles_map", getProfilesCacheSnapshot(), 800);
          }
        }

        if (loadedUsers.length > 0) {
          setDiscoveryUsers((prev) => {
            const byUid = new Map<string, UserProfile>();
            prev.forEach((u) => {
              if (isDisplayableUserProfile(u)) byUid.set(u.uid, u);
            });
            loadedUsers.forEach((u) => {
              const existing = byUid.get(u.uid);
              byUid.set(u.uid, existing ? mergeUserProfiles(u, existing) : u);
            });
            const merged = Array.from(byUid.values());
            saveToCache("swap_cache_discovery", merged);
            return merged;
          });
        }
      } catch (err) {
        console.error("Error loading more feed:", err);
      } finally {
        feedFetchPromiseRef.current = null;
      }
    })();

    return feedFetchPromiseRef.current;
  }, [hasMoreFeed]);

  // Sessions Refresh (Throttled fallback/manual pull refresh)
  const refreshSessions = useCallback(async () => {
    if (!auth.currentUser) return;
    const uid = auth.currentUser.uid;
    const now = Date.now();
    if (now - lastSessionsFetchRef.current < 15000) {
      if (sessionsFetchPromiseRef.current) {
        return sessionsFetchPromiseRef.current;
      }
      return Promise.resolve();
    }

    sessionsFetchPromiseRef.current = (async () => {
      try {
        lastSessionsFetchRef.current = Date.now();
        const sessRef = collection(db, "sessions");
        const qTeacher = query(sessRef, where("teacherId", "==", uid), limit(100));
        const qLearner = query(sessRef, where("learnerId", "==", uid), limit(100));
        
        const [snapTeacher, snapLearner] = await Promise.all([
          getDocs(qTeacher),
          getDocs(qLearner)
        ]);

        const loaded: Session[] = [];
        const seen = new Set<string>();

        const addSessions = (snap: any) => {
          snap.forEach((docSnap: any) => {
            if (!seen.has(docSnap.id)) {
              seen.add(docSnap.id);
              loaded.push({ ...docSnap.data(), id: docSnap.id } as Session);
            }
          });
        };

        addSessions(snapTeacher);
        addSessions(snapLearner);

        loaded.sort((a, b) => {
          const timeA = a.scheduledTime?.seconds || 0;
          const timeB = b.scheduledTime?.seconds || 0;
          return timeB - timeA;
        });

        setSessions(loaded);
        saveToCache("swap_cache_sessions", loaded);
      } catch (err) {
        console.error("Error refreshing sessions:", err);
      } finally {
        sessionsFetchPromiseRef.current = null;
      }
    })();

    return sessionsFetchPromiseRef.current;
  }, []);

  // Helper to extract timestamp value safely for real-time descending activity sorting
  const getChatTimestampValue = (c: Partial<Chat> | null | undefined): number => {
    if (!c) return 0;
    const timeVal = c.lastMessageAt || c.lastMessageTime || c.updatedAt || c.createdAt;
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

  const chatLiveStateRef = useRef<Record<string, { sig: string; timeMs: number; liveUnread: number; liveMention: boolean }>>({});
  const chatLiveHydratedUidRef = useRef<string | null>(null);
  const lastSeenNotifTsRef = useRef<number>(0);
  const currentUserProfileRef = useRef<UserProfile | null>(null);
  currentUserProfileRef.current = currentUserProfile;

  const ensureChatLiveStateLoaded = useCallback((uid: string) => {
    if (!uid || chatLiveHydratedUidRef.current === uid) return;
    chatLiveHydratedUidRef.current = uid;
    try {
      const raw = safeLocalStorage.getItem(`swap_live_unread_${uid}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          chatLiveStateRef.current = parsed;
          return;
        }
      }
    } catch {
      // Corrupted live unread JSON in localStorage: safe to ignore and reset to empty
    }
    chatLiveStateRef.current = {};
  }, []);

  const persistChatLiveState = useCallback((uid: string) => {
    if (!uid) return;
    try {
      safeLocalStorage.setItem(`swap_live_unread_${uid}`, JSON.stringify(chatLiveStateRef.current));
    } catch (err) {
      logWarn("chat.cache.liveUnreadWrite", err);
    }
  }, []);

  // Immediately clear local unread & mention state the instant user opens a chat
  useEffect(() => {
    const unsub = activeChatTrackingService.onActiveChatChange((openedChatId) => {
      const uid = auth.currentUser?.uid || "";
      if (!uid || !openedChatId) return;
      ensureChatLiveStateLoaded(uid);
      let didChange = false;

      setChats((prev) => {
        let stateMutated = false;
        const next = prev.map((c) => {
          const matches = c.id === openedChatId || Boolean(c.mergedChatIds?.includes(openedChatId));
          if (!matches) return c;

          const msgTimeMs = getChatTimestampValue(c);
          const sig = `${c.lastMessageSenderId || ""}::${c.lastMessage || ""}::${msgTimeMs}`;
          const prevEntry = chatLiveStateRef.current[c.id];
          if (!prevEntry || prevEntry.liveUnread > 0 || prevEntry.liveMention || prevEntry.sig !== sig) {
            chatLiveStateRef.current[c.id] = { sig, timeMs: msgTimeMs, liveUnread: 0, liveMention: false };
            didChange = true;
          }

          const hadUnread = (c.unreadCount?.[uid] || 0) > 0;
          const hadMention = (c.unreadMentionCount?.[uid] || 0) > 0;
          if (!hadUnread && !hadMention) return c;

          stateMutated = true;
          return {
            ...c,
            unreadCount: { ...(c.unreadCount || {}), [uid]: 0 },
            unreadMentionCount: c.unreadMentionCount ? { ...c.unreadMentionCount, [uid]: 0 } : c.unreadMentionCount,
          };
        });
        if (didChange) persistChatLiveState(uid);
        if (stateMutated) {
          saveToCacheDebounced("swap_cache_chats", next, 400);
          return next;
        }
        return prev;
      });
    });
    return () => unsub();
  }, [ensureChatLiveStateLoaded, persistChatLiveState]);

  const recentChatPatchRef = useRef<Map<string, {
    lastMessage: string;
    lastMessageSenderId: string;
    lastMessageAtMs: number;
    lastMessageStatus?: "sent" | "delivered" | "seen";
    requestStatus?: "pending" | "accepted" | "declined" | "deleted";
    isRequest?: boolean;
    requestedBy?: string;
    requestedTo?: string;
    patchedAt: number;
  }>>(new Map());
  const pendingSyntheticChatsRef = useRef<Map<string, { chat: Chat; createdAt: number }>>(new Map());
  const deliveredAckRef = useRef<Set<string>>(new Set());
  const processedIncomingEventsRef = useRef<Map<string, number>>(new Map());
  const legacyDefaultChatsRef = useRef<Chat[]>([]);
  const legacyChatsFetchMetaRef = useRef<{ uid: string; fetchedAt: number }>({ uid: "", fetchedAt: 0 });
  const legacyChatsPromiseRef = useRef<Promise<Chat[]> | null>(null);

  const hydrateLegacyChatsFromStorage = useCallback((uid: string): Chat[] => {
    if (!uid) return [];
    try {
      const raw = safeLocalStorage.getItem(`swap_cache_legacy_chats_${uid}`);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.chats) ? parsed.chats : Array.isArray(parsed) ? parsed : [];
      const sanitized = list
        .map((c: any) =>
          normalizeLegacyChatDoc(
            c,
            c?.id || "",
            { isLegacyCollection: Boolean(c?.isLegacy || c?.sourceCollection === "chats"), dbSource: "legacyDefault" },
            uid
          )
        )
        .filter((c: Chat | null): c is Chat => Boolean(c));
      if (sanitized.length > 0) {
        legacyDefaultChatsRef.current = sanitized;
      }
      return sanitized;
    } catch {
      return [];
    }
  }, []);

  const persistLegacyChatsToStorage = useCallback((uid: string, list: Chat[]) => {
    if (!uid) return;
    try {
      safeLocalStorage.setItem(
        `swap_cache_legacy_chats_${uid}`,
        JSON.stringify({ savedAt: Date.now(), chats: list })
      );
    } catch (err) {
      logWarn("chat.cache.legacyWrite", err);
    }
  }, []);

  const loadLegacyDefaultChats = useCallback(async (uid: string, force = false): Promise<Chat[]> => {
    if (!uid || !legacyDefaultDb || legacyDefaultDb === db) return [];

    // Hydrate local cache immediately if memory ref doesn't belong to this uid yet
    if (legacyChatsFetchMetaRef.current.uid !== uid) {
      hydrateLegacyChatsFromStorage(uid);
    }

    // Read TTL cache metadata so rapid reloads / view switches don't burn repeated quota
    if (!force) {
      const memFresh =
        legacyChatsFetchMetaRef.current.uid === uid &&
        Date.now() - legacyChatsFetchMetaRef.current.fetchedAt < 180_000;
      if (memFresh) {
        return legacyDefaultChatsRef.current;
      }
      try {
        const raw = safeLocalStorage.getItem(`swap_cache_legacy_chats_${uid}`);
        if (raw) {
          const parsed = JSON.parse(raw);
          const savedAt = typeof parsed?.savedAt === "number" ? parsed.savedAt : 0;
          if (savedAt > 0 && Date.now() - savedAt < 180_000 && legacyDefaultChatsRef.current.length > 0) {
            legacyChatsFetchMetaRef.current = { uid, fetchedAt: savedAt };
            return legacyDefaultChatsRef.current;
          }
        }
      } catch {
        // Malformed legacy chats TTL cache JSON: safe to ignore and re-fetch from Firestore
      }
    }

    if (legacyChatsPromiseRef.current && !force) {
      return legacyChatsPromiseRef.current;
    }

    const fetchPromise = (async () => {
      try {
        const [legacyConvsSnap, legacyChatsSnap] = await Promise.all([
          getDocs(query(collection(legacyDefaultDb!, "conversations"), where("participantIds", "array-contains", uid))).catch((err) => {
            logWarn("chat.legacyConversations.read", err);
            return null;
          }),
          getDocs(query(collection(legacyDefaultDb!, "chats"), where("participantIds", "array-contains", uid))).catch((err) => {
            logWarn("chat.legacyChats.read", err);
            return null;
          }),
        ]);

        // If both queries failed (e.g. offline), keep hydrated cache intact
        if (!legacyConvsSnap && !legacyChatsSnap) {
          return legacyDefaultChatsRef.current;
        }

        const loaded: Chat[] = [];
        if (legacyConvsSnap) {
          legacyConvsSnap.forEach((docSnap) => {
            const normalized = normalizeLegacyChatDoc(
              docSnap.data({ serverTimestamps: "estimate" }),
              docSnap.id,
              { isLegacyCollection: false, dbSource: "legacyDefault" },
              uid
            );
            if (normalized) loaded.push(normalized);
          });
        }
        if (legacyChatsSnap) {
          legacyChatsSnap.forEach((docSnap) => {
            const normalized = normalizeLegacyChatDoc(
              docSnap.data({ serverTimestamps: "estimate" }),
              docSnap.id,
              { isLegacyCollection: true, dbSource: "legacyDefault" },
              uid
            );
            if (normalized) loaded.push(normalized);
          });
        }

        legacyDefaultChatsRef.current = loaded;
        legacyChatsFetchMetaRef.current = { uid, fetchedAt: Date.now() };
        persistLegacyChatsToStorage(uid, loaded);
        return loaded;
      } catch (err) {
        console.warn("Legacy default DB chat lookup warning:", err);
        return legacyDefaultChatsRef.current;
      } finally {
        legacyChatsPromiseRef.current = null;
      }
    })();

    legacyChatsPromiseRef.current = fetchPromise;
    return fetchPromise;
  }, [hydrateLegacyChatsFromStorage, persistLegacyChatsToStorage]);

  const isGenericPreviewText = (txt: string): boolean => {
    const t = (txt || "").trim();
    if (!t) return true;
    const lower = t.toLowerCase();
    return (
      lower.startsWith("sent a photo") ||
      lower.startsWith("sent a video") ||
      lower.startsWith("sent a view once") ||
      lower.startsWith("sent a replayable") ||
      lower.startsWith("sent a voice note") ||
      lower.startsWith("sent a file") ||
      lower.startsWith("shared a ") ||
      lower === "started a conversation" ||
      lower === "conversation initiated" ||
      lower === "this message was deleted" ||
      lower === "missed video call" ||
      lower === "missed voice call"
    );
  };

  // Zero-quota instant chat & message cache bridge from FCM pushes, foreground notifications, or inline replies
  const applyRealtimeIncomingMessage = useCallback((payload: {
    chatId: string;
    senderId?: string;
    senderName?: string;
    senderPhoto?: string;
    type?: string;
    isRequest?: boolean;
    requestStatus?: "pending" | "accepted" | "declined" | "deleted";
    message?: string;
    fullMessage?: string;
    messageId?: string;
    createdAtMs?: number;
  }) => {
    const uid = auth.currentUser?.uid || "";
    const rawChatId = payload.chatId?.trim();
    if (!uid || !rawChatId) return;

    const rawText = (payload.fullMessage || payload.message || "").trim();
    if (!rawText) return;

    const senderId = (payload.senderId || "").trim();
    const isFromMe = senderId === uid;
    const eventTimeMs =
      typeof payload.createdAtMs === "number" && Number.isFinite(payload.createdAtMs) && payload.createdAtMs > 0
        ? payload.createdAtMs
        : Date.now();

    // Unwrap message-request wrapper if present
    const reqMatch = rawText.match(/^sent you a message request:\s*"([\s\S]*)"$/i);
    const cleanText = reqMatch ? reqMatch[1] : rawText;
    const normalizedType = (payload.type || "").toLowerCase();
    const isIncomingRequest = Boolean(
      !isFromMe &&
      (payload.isRequest === true ||
        normalizedType === "message_request" ||
        payload.requestStatus === "pending" ||
        reqMatch)
    );

    // Deduplicate across unsubNotif + FCM foreground/tap listeners so unread never double-counts
    const dedupeKey = payload.messageId
      ? `msg:${rawChatId}:${payload.messageId}`
      : `txt:${rawChatId}:${senderId}:${cleanText}`;
    const now = Date.now();
    const lastProcessed = processedIncomingEventsRef.current.get(dedupeKey);
    if (lastProcessed && now - lastProcessed < 20000) {
      return;
    }
    processedIncomingEventsRef.current.set(dedupeKey, now);
    if (processedIncomingEventsRef.current.size > 120) {
      processedIncomingEventsRef.current.forEach((ts, k) => {
        if (now - ts > 30000) processedIncomingEventsRef.current.delete(k);
      });
    }

    ensureChatLiveStateLoaded(uid);
    const isOpenNow = !isFromMe && Boolean(
      activeChatTrackingService.isChatCurrentlyOpenAndVisible(rawChatId, senderId || undefined)
    );
    const canonicalPairId = senderId && senderId !== uid ? [uid, senderId].sort().join("_") : "";

    let resolvedChatIds = [rawChatId];
    if (canonicalPairId && canonicalPairId !== rawChatId) {
      resolvedChatIds.push(canonicalPairId);
    }

    const patchKeys = new Set<string>(resolvedChatIds);
    let maxPatchedTs = eventTimeMs;

    // Synchronously collect all matching consolidated/merged keys & max timestamp from latest ref
    // so React 19 batched state updaters never leave patchKeys or messagesCache incomplete
    (chatsRef.current || []).forEach((c) => {
      const isMatch =
        c.id === rawChatId ||
        Boolean(c.mergedChatIds?.includes(rawChatId)) ||
        (canonicalPairId && (c.id === canonicalPairId || Boolean(c.mergedChatIds?.includes(canonicalPairId)) || getParticipantKeyFromChat(c, uid) === canonicalPairId));
      if (!isMatch) return;
      patchKeys.add(c.id);
      c.mergedChatIds?.forEach((mid) => patchKeys.add(mid));
      const existingTs = getChatTimestampValue(c);
      const effectiveTs = Math.max(existingTs + 1, eventTimeMs);
      if (effectiveTs > maxPatchedTs) maxPatchedTs = effectiveTs;
    });

    // 1. Update chats list immediately (0ms) so Chats / Message Requests shows latest preview & order
    setChats((prev) => {
      let matched = false;
      const updatedList = prev.map((c) => {
        const isMatch =
          c.id === rawChatId ||
          Boolean(c.mergedChatIds?.includes(rawChatId)) ||
          (canonicalPairId && (c.id === canonicalPairId || Boolean(c.mergedChatIds?.includes(canonicalPairId)) || getParticipantKeyFromChat(c, uid) === canonicalPairId));

        if (!isMatch) return c;
        matched = true;
        patchKeys.add(c.id);
        c.mergedChatIds?.forEach((mid) => patchKeys.add(mid));

        const existingTs = getChatTimestampValue(c);
        const effectiveTs = Math.max(existingTs + 1, eventTimeMs);
        if (effectiveTs > maxPatchedTs) maxPatchedTs = effectiveTs;
        const currentUnread = c.unreadCount?.[uid] || 0;
        const nextUnread = isFromMe || isOpenNow ? 0 : currentUnread + 1;
        const newSig = `${senderId || c.lastMessageSenderId || ""}::${cleanText}::${effectiveTs}`;

        chatLiveStateRef.current[c.id] = {
          sig: newSig,
          timeMs: effectiveTs,
          liveUnread: nextUnread,
          liveMention: Boolean(c.unreadMentionCount?.[uid] || 0),
        };
        persistChatLiveState(uid);

        const requestMetaPatch: Partial<Chat> =
          isIncomingRequest && c.requestStatus !== "accepted"
            ? {
                requestStatus: "pending",
                isRequest: true,
                requestedBy: c.requestedBy || senderId,
                requestedTo: c.requestedTo || uid,
              }
            : {};

        return {
          ...c,
          ...requestMetaPatch,
          lastMessage: cleanText,
          lastMessageSenderId: senderId || c.lastMessageSenderId || "",
          lastMessageAt: effectiveTs,
          lastMessageTime: effectiveTs,
          updatedAt: effectiveTs,
          unreadCount: {
            ...(c.unreadCount || {}),
            [uid]: nextUnread,
          },
        };
      });

      if (!matched && senderId && senderId !== uid) {
        const syntheticId = canonicalPairId || rawChatId;
        patchKeys.add(syntheticId);
        const nextUnread = isOpenNow ? 0 : 1;
        const newSig = `${senderId}::${cleanText}::${eventTimeMs}`;
        chatLiveStateRef.current[syntheticId] = {
          sig: newSig,
          timeMs: eventTimeMs,
          liveUnread: nextUnread,
          liveMention: false,
        };
        persistChatLiveState(uid);

        const syntheticRequestMeta: Partial<Chat> = isIncomingRequest
          ? {
              requestStatus: "pending",
              isRequest: true,
              requestedBy: senderId,
              requestedTo: uid,
            }
          : normalizedType === "chat"
          ? {
              requestStatus: "accepted",
              isRequest: false,
            }
          : {};

        const syntheticChat: Chat = {
          id: syntheticId,
          participantIds: [uid, senderId].sort(),
          otherUserId: senderId,
          otherUserName: payload.senderName || "New Message",
          otherUserPhoto: payload.senderPhoto || "",
          lastMessage: cleanText,
          lastMessageSenderId: senderId,
          lastMessageAt: eventTimeMs,
          lastMessageTime: eventTimeMs,
          updatedAt: eventTimeMs,
          createdAt: eventTimeMs,
          unreadCount: { [uid]: nextUnread, [senderId]: 0 },
          mergedChatIds: Array.from(new Set([syntheticId, rawChatId])),
          ...syntheticRequestMeta,
        } as Chat;

        pendingSyntheticChatsRef.current.set(syntheticId, { chat: syntheticChat, createdAt: now });
        updatedList.unshift(syntheticChat);
      }

      const sortedNext = [...updatedList].sort((a, b) => {
        const timeA = getChatTimestampValue(a);
        const timeB = getChatTimestampValue(b);
        if (timeB !== timeA) return timeB - timeA;
        return String(a.id || "").localeCompare(String(b.id || ""));
      });

      saveToCacheDebounced("swap_cache_chats", sortedNext, 120);
      return sortedNext;
    });

    // Record monotonic patch guard so stale IndexedDB fromCache snapshots never revert preview backward across clock skew
    const patchEntry = {
      lastMessage: cleanText,
      lastMessageSenderId: senderId || "",
      lastMessageAtMs: maxPatchedTs,
      ...(isIncomingRequest
        ? {
            requestStatus: "pending" as const,
            isRequest: true,
            requestedBy: senderId,
            requestedTo: uid,
          }
        : {}),
      patchedAt: now,
    };
    patchKeys.forEach((k) => {
      recentChatPatchRef.current.set(k, patchEntry);
    });

    // 2. Also pre-populate messagesCache immediately across all matching conversation IDs (0 extra reads!)
    if (!reqMatch && !isGenericPreviewText(cleanText) && senderId) {
      const targetCacheIds = Array.from(patchKeys);
      const getLocalMsgTs = (m: any) =>
        m?.clientTimestamp ||
        (typeof m?.createdAt === "number" ? m.createdAt : m?.createdAt?.seconds ? m.createdAt.seconds * 1000 : 0) ||
        (typeof m?.timestamp === "number" ? m.timestamp : 0);

      const batchPatch: Record<string, CachedChatMessage[]> = {};
      for (const cKey of targetCacheIds) {
        const existingList = getCachedChatMessages(cKey);

        const msgClientId = payload.messageId || `push_${eventTimeMs}_${Math.random().toString(36).slice(2, 6)}`;
        const alreadyExists = existingList.some((m) => {
          if (payload.messageId && (m.id === payload.messageId || m.clientMsgId === payload.messageId || m.id === `push_${payload.messageId}`)) return true;
          const sameSender = m.senderId === senderId;
          const sameText = (m.text || "").trim() === cleanText;
          const ts = getLocalMsgTs(m);
          return sameSender && sameText && Math.abs((ts || eventTimeMs) - eventTimeMs) < 30000;
        });

        if (!alreadyExists) {
          const syntheticMsg: CachedChatMessage = {
            id: payload.messageId ? `push_${payload.messageId}` : msgClientId,
            clientMsgId: msgClientId,
            _fromPush: true,
            _receivedLocallyAt: now,
            senderId,
            text: cleanText,
            createdAt: eventTimeMs,
            timestamp: eventTimeMs,
            clientTimestamp: eventTimeMs,
            status: isFromMe ? "sent" : "delivered",
            isRead: false,
            deleted: false,
            reactions: {},
            deletedFor: [],
          };
          const merged = [...existingList, syntheticMsg]
            .sort((a, b) => getLocalMsgTs(a) - getLocalMsgTs(b))
            .slice(-MAX_CACHED_MESSAGES_PER_CHAT);
          const sanitized = setSyncMemoryCachedMessages(uid, cKey, merged) as CachedChatMessage[];
          void writeChatMessagesToIdb(uid, cKey, sanitized);
          batchPatch[cKey] = sanitized;
        }
      }
      if (Object.keys(batchPatch).length > 0) {
        patchCachedChatMessagesBatch(batchPatch);
      }
    }
  }, [ensureChatLiveStateLoaded, persistChatLiveState]);

  // Listen to push notification events, inline replies, and mark-as-read actions for instant 0ms UI sync
  useEffect(() => {
    const handleSyncFromPush = (e: Event) => {
      const detail = (e as CustomEvent<any>).detail;
      if (!detail || !detail.chatId) return;
      applyRealtimeIncomingMessage({
        chatId: detail.chatId,
        senderId: detail.senderId,
        senderName: detail.senderName,
        senderPhoto: detail.senderPhoto,
        type: detail.type,
        isRequest: detail.isRequest,
        requestStatus: detail.requestStatus,
        message: detail.message,
        fullMessage: detail.fullMessage,
        messageId: detail.messageId,
        createdAtMs: detail.createdAtMs,
      });
    };

    const handleInlineReplied = (e: Event) => {
      const detail = (e as CustomEvent<any>).detail;
      const uid = auth.currentUser?.uid || "";
      if (!detail || !detail.chatId || !detail.text || !uid) return;
      applyRealtimeIncomingMessage({
        chatId: detail.chatId,
        senderId: uid,
        message: detail.text,
        messageId: detail.messageId,
        createdAtMs: typeof detail.timestamp === "number" && detail.timestamp > 0 ? detail.timestamp : Date.now(),
      });
    };

    const handleMarkedRead = (e: Event) => {
      const detail = (e as CustomEvent<any>).detail;
      const uid = auth.currentUser?.uid || "";
      const targetChatId = detail?.chatId;
      if (!uid || !targetChatId) return;
      ensureChatLiveStateLoaded(uid);
      setChats((prev) => {
        let changed = false;
        const next = prev.map((c) => {
          const matches = c.id === targetChatId || Boolean(c.mergedChatIds?.includes(targetChatId));
          if (!matches) return c;
          const msgTimeMs = getChatTimestampValue(c);
          const sig = `${c.lastMessageSenderId || ""}::${c.lastMessage || ""}::${msgTimeMs}`;
          chatLiveStateRef.current[c.id] = { sig, timeMs: msgTimeMs, liveUnread: 0, liveMention: false };
          if ((c.unreadCount?.[uid] || 0) === 0 && (c.unreadMentionCount?.[uid] || 0) === 0) return c;
          changed = true;
          return {
            ...c,
            unreadCount: { ...(c.unreadCount || {}), [uid]: 0 },
            unreadMentionCount: c.unreadMentionCount ? { ...c.unreadMentionCount, [uid]: 0 } : c.unreadMentionCount,
          };
        });
        if (changed) {
          persistChatLiveState(uid);
          saveToCacheDebounced("swap_cache_chats", next, 120);
          return next;
        }
        return prev;
      });
    };

    const handlePatchChatLocal = (e: Event) => {
      const detail = (e as CustomEvent<any>).detail;
      const uid = auth.currentUser?.uid || "";
      const targetId = detail?.chatId;
      const patch = detail?.patch;
      if (!uid || !targetId || !patch || typeof patch !== "object") return;

      if (legacyDefaultChatsRef.current.length > 0) {
        let legChanged = false;
        const nextLegacy = legacyDefaultChatsRef.current.map((c) => {
          if (c.id !== targetId && !c.mergedChatIds?.includes(targetId)) return c;
          legChanged = true;
          return { ...c, ...patch };
        });
        if (legChanged) {
          legacyDefaultChatsRef.current = nextLegacy;
          persistLegacyChatsToStorage(uid, nextLegacy);
        }
      }

      const hasActivityPatch =
        patch.lastMessage !== undefined ||
        patch.lastMessageAt !== undefined ||
        patch.lastMessageTime !== undefined;
      const patchTsMs = hasActivityPatch
        ? getChatTimestampValue({
            lastMessageAt: patch.lastMessageAt,
            lastMessageTime: patch.lastMessageTime,
            updatedAt: patch.updatedAt,
          }) || Date.now()
        : 0;

      setChats((prev) => {
        let changed = false;
        const next = prev.map((c) => {
          if (c.id !== targetId && !c.mergedChatIds?.includes(targetId)) return c;
          changed = true;
          if (hasActivityPatch) {
            const existingTs = getChatTimestampValue(c);
            const effectiveTs = Math.max(existingTs, patchTsMs);
            const entry = {
              lastMessage: typeof patch.lastMessage === "string" ? patch.lastMessage : (c.lastMessage || ""),
              lastMessageSenderId: patch.lastMessageSenderId || c.lastMessageSenderId || "",
              lastMessageAtMs: effectiveTs,
              lastMessageStatus: patch.lastMessageStatus || c.lastMessageStatus,
              patchedAt: Date.now(),
            };
            const keys = new Set<string>([c.id, targetId, ...(c.mergedChatIds || [])]);
            const pairKey = getParticipantKeyFromChat(c, uid);
            if (pairKey) keys.add(pairKey);
            keys.forEach((k) => recentChatPatchRef.current.set(k, entry));
          }
          return { ...c, ...patch };
        });
        if (!changed) return prev;
        const sorted = [...next].sort((a, b) => {
          const timeA = getChatTimestampValue(a);
          const timeB = getChatTimestampValue(b);
          if (timeB !== timeA) return timeB - timeA;
          return String(a.id || "").localeCompare(String(b.id || ""));
        });
        saveToCacheDebounced("swap_cache_chats", sorted, 150);
        return sorted;
      });
    };

    window.addEventListener("swapskill_sync_message_from_push", handleSyncFromPush);
    window.addEventListener("swapskill_new_message_notif", handleSyncFromPush);
    window.addEventListener("swapskill_message_replied", handleInlineReplied);
    window.addEventListener("swapskill_chat_marked_read", handleMarkedRead);
    window.addEventListener("swapskill_patch_chat_local", handlePatchChatLocal);

    return () => {
      window.removeEventListener("swapskill_sync_message_from_push", handleSyncFromPush);
      window.removeEventListener("swapskill_new_message_notif", handleSyncFromPush);
      window.removeEventListener("swapskill_message_replied", handleInlineReplied);
      window.removeEventListener("swapskill_chat_marked_read", handleMarkedRead);
      window.removeEventListener("swapskill_patch_chat_local", handlePatchChatLocal);
    };
  }, [applyRealtimeIncomingMessage, ensureChatLiveStateLoaded, persistChatLiveState, persistLegacyChatsToStorage]);

  // Real-time Chat updater: Always sorts conversations by latest activity/message timestamp (lastMessageAt / lastMessageTime) descending
  // Consolidates multiple Firestore docs for the same two Firebase UIDs into one logical chat
  const updateChatsStably = useCallback((loadedChats: Chat[], isFromCache = false) => {
    const currentUid = auth.currentUser?.uid || "";
    const participantScopedChats = currentUid
      ? loadedChats.filter((c) => {
          if (!c || !c.id) return false;
          if (c.hiddenBy?.[currentUid] === true || c.deletedBy?.[currentUid] === true) {
            return false;
          }
          if (Array.isArray(c.participantIds) && c.participantIds.length > 0) {
            return c.participantIds.includes(currentUid);
          }
          return true;
        })
      : loadedChats;
    const consolidated = consolidateConversations(participantScopedChats, currentUid);

    if (!consolidated || consolidated.length === 0) {
      // Never wipe cached chats on an initial fromCache empty snapshot
      if (isFromCache && chatsRef.current.length > 0) return;
      setChats((prev) => {
        if (prev.length === 0) return prev;
        saveToCacheDebounced("swap_cache_chats", [], 150);
        return [];
      });
      return;
    }

    const now = Date.now();
    const consolidatedKeys = new Set<string>();
    consolidated.forEach((c) => {
      consolidatedKeys.add(c.id);
      c.mergedChatIds?.forEach((mid) => consolidatedKeys.add(mid));
      if (currentUid) {
        const pairKey = getParticipantKeyFromChat(c, currentUid);
        if (pairKey) consolidatedKeys.add(pairKey);
      }
    });

    // Preserve newly received synthetic chats/requests during intermediate cache snapshots until Firestore snapshot includes them
    const augmentedConsolidated = [...consolidated];
    pendingSyntheticChatsRef.current.forEach((entry, sKey) => {
      if (now - entry.createdAt > 25000) {
        pendingSyntheticChatsRef.current.delete(sKey);
        return;
      }
      const pairKey = currentUid ? getParticipantKeyFromChat(entry.chat, currentUid) : sKey;
      const alreadyInFirestore =
        consolidatedKeys.has(sKey) ||
        consolidatedKeys.has(entry.chat.id) ||
        (pairKey && consolidatedKeys.has(pairKey));
      if (alreadyInFirestore) {
        pendingSyntheticChatsRef.current.delete(sKey);
        return;
      }
      if (isFromCache) {
        augmentedConsolidated.push(entry.chat);
      }
    });

    const monotonicConsolidated = augmentedConsolidated.map((c) => {
      const candidateKeys = [c.id, ...(c.mergedChatIds || [])];
      if (currentUid) {
        const pairKey = getParticipantKeyFromChat(c, currentUid);
        if (pairKey) candidateKeys.push(pairKey);
      }
      const docTimeMs = getChatTimestampValue(c);
      for (const key of candidateKeys) {
        const patch = recentChatPatchRef.current.get(key);
        if (!patch) continue;
        if (now - patch.patchedAt > 25000 || docTimeMs >= patch.lastMessageAtMs) {
          recentChatPatchRef.current.delete(key);
          continue;
        }
        return {
          ...c,
          lastMessage: patch.lastMessage,
          lastMessageSenderId: patch.lastMessageSenderId || c.lastMessageSenderId,
          ...(patch.lastMessageStatus ? { lastMessageStatus: patch.lastMessageStatus } : {}),
          ...(patch.requestStatus && c.requestStatus !== "accepted"
            ? {
                requestStatus: patch.requestStatus,
                isRequest: patch.isRequest ?? (patch.requestStatus === "pending"),
                requestedBy: patch.requestedBy || c.requestedBy,
                requestedTo: patch.requestedTo || c.requestedTo,
              }
            : {}),
          lastMessageAt: patch.lastMessageAtMs,
          lastMessageTime: patch.lastMessageAtMs,
          updatedAt: patch.lastMessageAtMs,
        };
      }
      return c;
    });

    if (currentUid) {
      ensureChatLiveStateLoaded(currentUid);
    }

    const myProf = currentUserProfileRef.current;
    const myUserLower = (myProf?.username || "").toLowerCase();
    const myFullHandleLower = (myProf?.fullName?.replace(/\s+/g, "") || "").toLowerCase();
    const myFirstLower = (myProf?.fullName?.split(" ")[0] || "").toLowerCase();
    let liveStateDirty = false;

    const enriched: Chat[] = currentUid
      ? monotonicConsolidated.map((c) => {
          const msgTimeMs = getChatTimestampValue(c);
          const msgText = c.lastMessage || "";
          const sig = `${c.lastMessageSenderId || ""}::${msgText}::${msgTimeMs}`;
          const fsUnread = c.unreadCount?.[currentUid] || 0;
          const fsMention = c.unreadMentionCount?.[currentUid] || 0;
          const isOpenNow = Boolean(
            activeChatTrackingService.isChatCurrentlyOpenAndVisible(c.id) ||
            (c.mergedChatIds && c.mergedChatIds.some((mid) => activeChatTrackingService.isChatCurrentlyOpenAndVisible(mid)))
          );
          const isIncoming = Boolean(c.lastMessageSenderId && c.lastMessageSenderId !== currentUid && msgText);

          // Automatically confirm "delivered" (double grey tick) when recipient's live snapshot receives a "sent" message
          // Covers both primary and legacyDefault sources and updates subcollection message docs so sender immediately gets 2 grey ticks
          if (
            !isFromCache &&
            isIncoming &&
            !isOpenNow &&
            c.lastMessageStatus === "sent" &&
            c.requestStatus !== "declined" &&
            c.requestStatus !== "deleted"
          ) {
            const ackKey = `${c.id}::${msgTimeMs}::${msgText}`;
            if (!deliveredAckRef.current.has(ackKey)) {
              deliveredAckRef.current.add(ackKey);
              if (deliveredAckRef.current.size > 300) {
                const firstKey = deliveredAckRef.current.values().next().value;
                if (firstKey) deliveredAckRef.current.delete(firstKey);
              }
              const ackSources =
                Array.isArray(c.mergedSources) && c.mergedSources.length > 0
                  ? c.mergedSources
                  : [
                      {
                        id: c.id,
                        collection: c.sourceCollection || (c.isLegacy ? "chats" : "conversations"),
                        dbSource: c.sourceDb || "primary",
                      },
                    ];

              ackSources.forEach((src) => {
                const targetDb = getFirestoreForChatSource(src.dbSource);
                const msgColRef = collection(targetDb, src.collection, src.id, "messages");
                const parentDocRef = doc(targetDb, src.collection, src.id);

                getDocs(query(msgColRef, orderBy("createdAt", "desc"), limit(8)))
                  .catch(() => getDocs(query(msgColRef, limit(8))))
                  .then((msgSnap) => {
                    const batch = writeBatch(targetDb);
                    batch.update(parentDocRef, { lastMessageStatus: "delivered" });
                    msgSnap.forEach((mDoc) => {
                      const md = mDoc.data();
                      if (
                        md &&
                        md.senderId !== currentUid &&
                        !md.isRead &&
                        (!md.status || md.status === "sent")
                      ) {
                        batch.update(mDoc.ref, { status: "delivered" });
                      }
                    });
                    return batch.commit();
                  })
                  .catch(() => {
                    updateDoc(parentDocRef, { lastMessageStatus: "delivered" }).catch(() => {
                      deliveredAckRef.current.delete(ackKey);
                    });
                  });
              });
            }
          }
          const msgLower = msgText.toLowerCase();
          const textMentionsMe = Boolean(
            c.lastMessageHasMention ||
            (myUserLower && msgLower.includes(`@${myUserLower}`)) ||
            (myFullHandleLower && msgLower.includes(`@${myFullHandleLower}`)) ||
            (myFirstLower && msgLower.includes(`@${myFirstLower}`))
          );

          const prevEntry = chatLiveStateRef.current[c.id];
          let liveUnread = 0;
          let liveMention = false;

          if (isOpenNow) {
            liveUnread = 0;
            liveMention = false;
            if (!prevEntry || prevEntry.sig !== sig || prevEntry.liveUnread !== 0 || prevEntry.liveMention) {
              chatLiveStateRef.current[c.id] = { sig, timeMs: msgTimeMs, liveUnread: 0, liveMention: false };
              liveStateDirty = true;
            }
          } else if (prevEntry) {
            if (prevEntry.sig !== sig && isIncoming) {
              liveUnread = Math.max(prevEntry.liveUnread + 1, fsUnread);
              liveMention = prevEntry.liveMention || fsMention > 0 || textMentionsMe;
            } else {
              liveUnread = Math.max(prevEntry.liveUnread, fsUnread);
              liveMention = prevEntry.liveMention || fsMention > 0 || (liveUnread > 0 && textMentionsMe);
            }
            if (
              prevEntry.sig !== sig ||
              prevEntry.liveUnread !== liveUnread ||
              prevEntry.liveMention !== liveMention
            ) {
              chatLiveStateRef.current[c.id] = { sig, timeMs: msgTimeMs, liveUnread, liveMention };
              liveStateDirty = true;
            }
          } else {
            const baselineTs = lastSeenNotifTsRef.current;
            const isRecentLiveNewChat = Boolean(
              isIncoming &&
              msgTimeMs > 0 &&
              (baselineTs > 0 ? msgTimeMs > baselineTs : Date.now() - msgTimeMs < 60000)
            );
            liveUnread = isRecentLiveNewChat ? Math.max(1, fsUnread) : fsUnread;
            liveMention = fsMention > 0 || (liveUnread > 0 && textMentionsMe);
            chatLiveStateRef.current[c.id] = { sig, timeMs: msgTimeMs, liveUnread, liveMention };
            liveStateDirty = true;
          }

          const finalUnread = isOpenNow ? 0 : Math.max(fsUnread, liveUnread);
          const finalMention = isOpenNow ? 0 : Math.max(fsMention, liveMention ? 1 : 0);

          if (finalUnread === fsUnread && finalMention === fsMention) {
            return c;
          }

          return {
            ...c,
            unreadCount: { ...(c.unreadCount || {}), [currentUid]: finalUnread },
            ...(finalMention > 0
              ? { unreadMentionCount: { ...(c.unreadMentionCount || {}), [currentUid]: finalMention } }
              : {}),
          };
        })
      : monotonicConsolidated;

    if (currentUid && liveStateDirty) {
      persistChatLiveState(currentUid);
    }

    // Always sort conversations by latest activity/message timestamp descending (newest on top #1)
    // with a deterministic ID tie-breaker so rows never swap position unexpectedly.
    const sorted = [...enriched].sort((a, b) => {
      const timeA = getChatTimestampValue(a);
      const timeB = getChatTimestampValue(b);
      if (timeB !== timeA) return timeB - timeA;
      return String(a.id || "").localeCompare(String(b.id || ""));
    });

    setChats((prev) => {
      if (prev.length === sorted.length) {
        let isSame = true;
        for (let i = 0; i < prev.length; i++) {
          const p = prev[i];
          const s = sorted[i];
          if (
            p.id !== s.id ||
            p.lastMessage !== s.lastMessage ||
            p.lastMessageSenderId !== s.lastMessageSenderId ||
            p.lastMessageStatus !== s.lastMessageStatus ||
            getChatTimestampValue(p) !== getChatTimestampValue(s) ||
            p.requestStatus !== s.requestStatus ||
            p.isRequest !== s.isRequest ||
            p.requestedBy !== s.requestedBy ||
            p.requestedTo !== s.requestedTo ||
            (p.requestDeletedBy?.length || 0) !== (s.requestDeletedBy?.length || 0) ||
            (p.pinnedUsers?.join(",") || "") !== (s.pinnedUsers?.join(",") || "") ||
            (p.archivedUsers?.join(",") || "") !== (s.archivedUsers?.join(",") || "") ||
            (p.mutedUsers?.join(",") || "") !== (s.mutedUsers?.join(",") || "") ||
            (p.unreadCount?.[currentUid] || 0) !== (s.unreadCount?.[currentUid] || 0) ||
            (p.unreadMentionCount?.[currentUid] || 0) !== (s.unreadMentionCount?.[currentUid] || 0)
          ) {
            isSame = false;
            break;
          }
        }
        if (isSame) return prev;
      }
      saveToCacheDebounced("swap_cache_chats", sorted, 150);
      return sorted;
    });

    // Background cache pre-warm for top 10 recent chats (bounded, quota-guarded)
    if (currentUid && !isFromCache) {
      const topRecent = sorted.slice(0, 10);
      const getMsgTsLocal = (m: any) =>
        m?.clientTimestamp ||
        (typeof m?.createdAt === "number" ? m.createdAt : m?.createdAt?.seconds ? m.createdAt.seconds * 1000 : 0) ||
        (typeof m?.timestamp === "number" ? m.timestamp : 0);

      setTimeout(() => {
        if (auth.currentUser?.uid !== currentUid) return;
        const toWarm = topRecent.filter((chat) => {
          if (!chat?.id) return false;
          const parentTs = getChatTimestampValue(chat);
          if (prewarmedChatSigRef.current.get(chat.id) === parentTs) return false;
          if (prewarmInFlightRef.current.has(chat.id)) return false;

          const memCached = getCachedChatMessages(chat.id);
          if (Array.isArray(memCached) && memCached.length > 0) {
            const latestCached = memCached[memCached.length - 1];
            const latestTs = getMsgTsLocal(latestCached);
            const hasRealTail = !latestCached?._syntheticPreview && !latestCached?._fromPush;
            if (hasRealTail && latestTs >= parentTs - 1500) {
              prewarmedChatSigRef.current.set(chat.id, parentTs);
              return false;
            }
          }
          return true;
        });

        // Warm in small batches of 3 to avoid saturating bandwidth on startup
        const runPrewarmQueue = async () => {
          for (let i = 0; i < toWarm.length; i += 3) {
            if (auth.currentUser?.uid !== currentUid) return;
            const chunk = toWarm.slice(i, i + 3);
            await Promise.all(
              chunk.map(async (chat) => {
                if (prewarmInFlightRef.current.has(chat.id)) return;
                prewarmInFlightRef.current.add(chat.id);
                const parentTs = getChatTimestampValue(chat);
                try {
                  // Check IndexedDB before hitting Firestore
                  const idbCached = (await readChatMessagesFromIdb(currentUid, chat.id)) as CachedChatMessage[];
                  if (Array.isArray(idbCached) && idbCached.length > 0) {
                    const latestIdb = idbCached[idbCached.length - 1];
                    const latestTs = getMsgTsLocal(latestIdb);
                    const hasRealTail = !latestIdb?._syntheticPreview && !latestIdb?._fromPush;
                    if (getCachedChatMessages(chat.id).length === 0) {
                      setCachedChatMessages(chat.id, idbCached);
                    }
                    if (hasRealTail && latestTs >= parentTs - 1500) {
                      prewarmedChatSigRef.current.set(chat.id, parentTs);
                      return;
                    }
                  }

                  const primaryColl = chat.sourceCollection || (chat.isLegacy ? "chats" : "conversations");
                  const targetDb = getFirestoreForChatSource(chat.sourceDb);
                  const colRef = collection(targetDb, primaryColl, chat.id, "messages");
                  const qWarm = query(colRef, orderBy("createdAt", "asc"), limitToLast(50));
                  const snap = await getDocs(qWarm).catch(() => getDocs(query(colRef, limit(50))));
                  const fetched: CachedChatMessage[] = [];
                  snap.forEach((docSnap) => {
                    const data = docSnap.data({ serverTimestamps: "estimate" }) as Record<string, any>;
                    if (data.deletedFor?.includes(currentUid)) return;
                    const isRead = Boolean(data.isRead || data.status === "seen");
                    fetched.push({
                      ...data,
                      id: docSnap.id,
                      sourceDb: chat.sourceDb || "primary",
                      sourceCollection: primaryColl,
                      sourceChatId: chat.id,
                      isRead,
                      status: isRead ? "seen" : data.status,
                    } as CachedChatMessage);
                  });
                  fetched.sort((a, b) => getMsgTsLocal(a) - getMsgTsLocal(b));
                  if (fetched.length > 0) {
                    const limited = setSyncMemoryCachedMessages(currentUid, chat.id, fetched) as CachedChatMessage[];
                    await writeChatMessagesToIdb(currentUid, chat.id, limited);
                    setCachedChatMessages(chat.id, limited);
                  }
                  prewarmedChatSigRef.current.set(chat.id, parentTs);
                } catch (_) {
                  // Non-fatal background cache warm
                } finally {
                  prewarmInFlightRef.current.delete(chat.id);
                }
              })
            );
          }
        };

        void runPrewarmQueue();
      }, 250);
    }
  }, [ensureChatLiveStateLoaded, persistChatLiveState]);

  // Chats Refresh (Throttled fallback/manual pull refresh)
  const refreshChats = useCallback(async () => {
    if (!auth.currentUser) return;
    const uid = auth.currentUser.uid;
    const now = Date.now();
    if (now - lastChatsFetchRef.current < 15000) {
      if (chatsFetchPromiseRef.current) {
        return chatsFetchPromiseRef.current;
      }
      return Promise.resolve();
    }

    chatsFetchPromiseRef.current = (async () => {
      try {
        lastChatsFetchRef.current = Date.now();
        const chatsRef = collection(db, "chats");
        const q = query(chatsRef, where("participantIds", "array-contains", uid));
        
        const convsRef = collection(db, "conversations");
        const qC = query(convsRef, where("participantIds", "array-contains", uid));

        const [snapChats, snapConvs, legacyLoaded] = await Promise.all([
          getDocs(q),
          getDocs(qC),
          loadLegacyDefaultChats(uid, true)
        ]);
        
        const loaded: Chat[] = [];

        snapConvs.forEach((docSnap) => {
          const normalized = normalizeLegacyChatDoc(
            docSnap.data({ serverTimestamps: "estimate" }),
            docSnap.id,
            { isLegacyCollection: false, dbSource: "primary" },
            uid
          );
          if (normalized) loaded.push(normalized);
        });

        snapChats.forEach((docSnap) => {
          const normalized = normalizeLegacyChatDoc(
            docSnap.data({ serverTimestamps: "estimate" }),
            docSnap.id,
            { isLegacyCollection: true, dbSource: "primary" },
            uid
          );
          if (normalized) loaded.push(normalized);
        });

        updateChatsStably([...loaded, ...legacyLoaded], false);
      } catch (err) {
        console.error("Error refreshing chats:", err);
      } finally {
        chatsFetchPromiseRef.current = null;
      }
    })();

    return chatsFetchPromiseRef.current;
  }, [loadLegacyDefaultChats, updateChatsStably]);

  // Set up real-time preloading and active listeners in stages
  const preloadData = useCallback((uid: string) => {
    const lastSeenNotifTsKey = `swap_last_seen_notif_ts_${uid}`;
    const readPersistedLastSeenNotifTs = (): number => {
      try {
        const raw = safeLocalStorage.getItem(lastSeenNotifTsKey);
        const parsed = raw ? Number(raw) : 0;
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
      } catch (err) {
        console.warn("Could not read persisted lastSeenNotifTs:", err);
        return 0;
      }
    };
    const updatePersistedLastSeenNotifTs = (ts: number) => {
      if (!Number.isFinite(ts) || ts <= 0) return;
      if (ts <= lastSeenNotifTsRef.current) return;
      lastSeenNotifTsRef.current = ts;
      try {
        safeLocalStorage.setItem(lastSeenNotifTsKey, String(ts));
      } catch (err) {
        console.warn("Could not persist lastSeenNotifTs:", err);
      }
    };

    const prevSessionLastSeenNotifTs = readPersistedLastSeenNotifTs();
    lastSeenNotifTsRef.current = prevSessionLastSeenNotifTs;
    ensureChatLiveStateLoaded(uid);

    // Hydrate top 10 recent chats immediately, then full IndexedDB store & remove legacy localStorage key
    const topRecentChatIds = (chatsRef.current || []).slice(0, 10).map((c) => c?.id).filter(Boolean) as string[];
    if (topRecentChatIds.length > 0) {
      void hydrateTopRecentMessagesFromIdb(uid, topRecentChatIds)
        .then((topMap) => {
          if (Object.keys(topMap).length > 0) {
            patchCachedChatMessagesBatch(topMap as Record<string, CachedChatMessage[]>, { preserveExisting: true });
          }
        })
        .catch((err) => {
          console.warn("Top recent IDB hydration warning:", err);
        });
    }

    void hydrateAllUserMessagesFromIdb(uid)
      .then((idbMap) => {
        const mergedMap = { ...idbMap };
        try {
          const legacyRaw = safeLocalStorage.getItem("swap_cache_messages_map");
          if (legacyRaw) {
            const parsed = JSON.parse(legacyRaw);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              for (const [cId, list] of Object.entries(parsed)) {
                if (Array.isArray(list) && list.length > 0 && (!mergedMap[cId] || mergedMap[cId].length < list.length)) {
                  const sanitized = setSyncMemoryCachedMessages(uid, cId, list);
                  mergedMap[cId] = sanitized;
                  void writeChatMessagesToIdb(uid, cId, sanitized);
                }
              }
            }
            safeLocalStorage.removeItem("swap_cache_messages_map");
          }
        } catch (err) {
          console.warn("Legacy localStorage message cache cleanup warning:", err);
        }

        if (Object.keys(mergedMap).length > 0) {
          patchCachedChatMessagesBatch(mergedMap as Record<string, CachedChatMessage[]>, { preserveExisting: true });
        }
      })
      .catch((err) => {
        console.warn("IndexedDB full cache hydration warning (using memory-only):", err);
      });

    // Ensure cached chats in memory strictly belong to the active user
    setChats((prev) => {
      const filtered = prev.filter((c) => !Array.isArray(c?.participantIds) || c.participantIds.length === 0 || c.participantIds.includes(uid));
      return filtered.length === prev.length ? prev : filtered;
    });
    setLoadingChats(true);
    setChatsConnectionHint(null);

    // 1. Silent preloads: refresh feed if cached discovery feed is empty or contains incomplete stubs
    if (
      discoveryUsersRef.current.length === 0 ||
      discoveryUsersRef.current.some((u) => !isDisplayableUserProfile(u))
    ) {
      refreshFeed(discoveryUsersRef.current.length > 0);
    }

    // Clean existing background timers & listeners
    backgroundTimersRef.current.forEach((t) => clearTimeout(t));
    backgroundTimersRef.current = [];
    listenersRef.current.forEach((unsub) => unsub());
    listenersRef.current = [];

    let isPreloadActive = true;
    listenersRef.current.push(() => {
      isPreloadActive = false;
    });

    // 2. Real-time 3-source chats listener: primary/conversations, primary/chats, and legacyDefault (realtime onSnapshot)
    try {
      const chatsRefCol = collection(db, "chats");
      const qChats = query(chatsRefCol, where("participantIds", "array-contains", uid), limit(100));

      const convsRef = collection(db, "conversations");
      const qConvs = query(convsRef, where("participantIds", "array-contains", uid), limit(100));

      const hasLegacyDefaultDb = Boolean(legacyDefaultDb && legacyDefaultDb !== db);
      let legacyChatsList: Chat[] = [];
      let newConversationsList: Chat[] = [];
      let legacyDefaultConvsList: Chat[] = [];
      let legacyDefaultChatsList: Chat[] = [];
      const cachedLegacyDefaultList: Chat[] = hydrateLegacyChatsFromStorage(uid);

      let hasChatsSnap = false;
      let hasConvsSnap = false;
      let hasLegacyDefaultConvsSnap = !hasLegacyDefaultDb;
      let hasLegacyDefaultChatsSnap = !hasLegacyDefaultDb;
      let hasChatsServerSnap = false;
      let hasConvsServerSnap = false;
      let initialBarrierTimer: any = null;

      // 8s hard timeout so slow/offline devices never hang forever on skeleton and show honest connecting/offline hint
      const hardLoadingTimer = setTimeout(() => {
        if (!isPreloadActive) return;
        hasLoadedChatsRef.current = true;
        setLoadingChats(false);
        if (!hasChatsServerSnap || !hasConvsServerSnap) {
          const offlineNow = typeof navigator !== "undefined" && navigator.onLine === false;
          setChatsConnectionHint(
            offlineNow
              ? "You appear to be offline — waiting for connection"
              : "Connecting to chat server..."
          );
        }
      }, 8000);
      backgroundTimersRef.current.push(hardLoadingTimer);

      const mergeAndSetChats = () => {
        if (!isPreloadActive) return;
        if (initialBarrierTimer) {
          clearTimeout(initialBarrierTimer);
          initialBarrierTimer = null;
        }

        const preservedConvs = hasConvsSnap
          ? newConversationsList
          : (chatsRef.current || []).filter((c) => !c.isLegacy && (c.sourceDb || "primary") === "primary");
        const preservedLegacy = hasChatsSnap
          ? legacyChatsList
          : (chatsRef.current || []).filter((c) => c.isLegacy && (c.sourceDb || "primary") === "primary");

        let preservedDefaultLegacy: Chat[] = [];
        if (hasLegacyDefaultDb) {
          const liveLegacyCombined = [
            ...(hasLegacyDefaultConvsSnap ? legacyDefaultConvsList : []),
            ...(hasLegacyDefaultChatsSnap ? legacyDefaultChatsList : []),
          ];
          if (hasLegacyDefaultConvsSnap && hasLegacyDefaultChatsSnap) {
            preservedDefaultLegacy = liveLegacyCombined;
            legacyDefaultChatsRef.current = liveLegacyCombined;
            legacyChatsFetchMetaRef.current = { uid, fetchedAt: Date.now() };
            persistLegacyChatsToStorage(uid, liveLegacyCombined);
          } else {
            preservedDefaultLegacy =
              liveLegacyCombined.length > 0
                ? liveLegacyCombined
                : cachedLegacyDefaultList.length > 0
                ? cachedLegacyDefaultList
                : (chatsRef.current || []).filter((c) => c.sourceDb === "legacyDefault");
          }
        }

        const mergedRaw: Chat[] = [...preservedConvs, ...preservedLegacy, ...preservedDefaultLegacy];
        const primaryServerConfirmed = hasChatsServerSnap && hasConvsServerSnap;
        const stillWaitingForCache =
          !primaryServerConfirmed || !hasChatsSnap || !hasConvsSnap || !hasLegacyDefaultConvsSnap || !hasLegacyDefaultChatsSnap;

        updateChatsStably(mergedRaw, stillWaitingForCache);

        if (primaryServerConfirmed) {
          clearTimeout(hardLoadingTimer);
          hasLoadedChatsRef.current = true;
          setLoadingChats(false);
          setChatsConnectionHint(null);
        }
      };

      const scheduleMerge = () => {
        if (hasChatsSnap && hasConvsSnap) {
          mergeAndSetChats();
        } else if (!initialBarrierTimer) {
          initialBarrierTimer = setTimeout(() => {
            mergeAndSetChats();
          }, 120);
          backgroundTimersRef.current.push(initialBarrierTimer);
        }
      };

      const unsubChats = onSnapshot(qChats, (snapshot) => {
        hasChatsSnap = true;
        if (!snapshot.metadata?.fromCache) {
          hasChatsServerSnap = true;
        }
        legacyChatsList = [];
        snapshot.forEach((docSnap) => {
          const normalized = normalizeLegacyChatDoc(
            docSnap.data({ serverTimestamps: "estimate" }),
            docSnap.id,
            { isLegacyCollection: true, dbSource: "primary" },
            uid
          );
          if (normalized) legacyChatsList.push(normalized);
        });
        scheduleMerge();
      }, (err) => {
        hasChatsSnap = true;
        hasChatsServerSnap = true;
        console.warn("Chats listener error:", err);
        scheduleMerge();
      });

      const unsubConvs = onSnapshot(qConvs, (snapshot) => {
        hasConvsSnap = true;
        if (!snapshot.metadata?.fromCache) {
          hasConvsServerSnap = true;
        }
        newConversationsList = [];
        snapshot.forEach((docSnap) => {
          const normalized = normalizeLegacyChatDoc(
            docSnap.data({ serverTimestamps: "estimate" }),
            docSnap.id,
            { isLegacyCollection: false, dbSource: "primary" },
            uid
          );
          if (normalized) newConversationsList.push(normalized);
        });
        scheduleMerge();
      }, (err) => {
        hasConvsSnap = true;
        hasConvsServerSnap = true;
        console.warn("Conversations listener error:", err);
        scheduleMerge();
      });

      listenersRef.current.push(unsubChats);
      listenersRef.current.push(unsubConvs);

      // Realtime legacy "(default)" DB listeners (conversations + chats)
      if (hasLegacyDefaultDb && legacyDefaultDb) {
        const qLegacyDefaultConvs = query(
          collection(legacyDefaultDb, "conversations"),
          where("participantIds", "array-contains", uid),
          limit(60)
        );
        const qLegacyDefaultChats = query(
          collection(legacyDefaultDb, "chats"),
          where("participantIds", "array-contains", uid),
          limit(60)
        );

        const unsubLegacyDefaultConvs = onSnapshot(qLegacyDefaultConvs, (snapshot) => {
          hasLegacyDefaultConvsSnap = true;
          legacyDefaultConvsList = [];
          snapshot.forEach((docSnap) => {
            const normalized = normalizeLegacyChatDoc(
              docSnap.data({ serverTimestamps: "estimate" }),
              docSnap.id,
              { isLegacyCollection: false, dbSource: "legacyDefault" },
              uid
            );
            if (normalized) legacyDefaultConvsList.push(normalized);
          });
          scheduleMerge();
        }, (err) => {
          hasLegacyDefaultConvsSnap = true;
          console.warn("Legacy default conversations listener warning:", err);
          scheduleMerge();
        });

        const unsubLegacyDefaultChats = onSnapshot(qLegacyDefaultChats, (snapshot) => {
          hasLegacyDefaultChatsSnap = true;
          legacyDefaultChatsList = [];
          snapshot.forEach((docSnap) => {
            const normalized = normalizeLegacyChatDoc(
              docSnap.data({ serverTimestamps: "estimate" }),
              docSnap.id,
              { isLegacyCollection: true, dbSource: "legacyDefault" },
              uid
            );
            if (normalized) legacyDefaultChatsList.push(normalized);
          });
          scheduleMerge();
        }, (err) => {
          hasLegacyDefaultChatsSnap = true;
          console.warn("Legacy default chats listener warning:", err);
          scheduleMerge();
        });

        listenersRef.current.push(unsubLegacyDefaultConvs);
        listenersRef.current.push(unsubLegacyDefaultChats);
      }
    } catch (e) {
      console.warn("Could not start chats/conversations list listener:", e);
      setLoadingChats(false);
    }

    // 3. Real-time notifications listener (persisted per-user lastSeenNotifTs baseline, alerts even at t=0..1500ms after launch)
    try {
      const seenStorageKey = `swap_seen_notif_ids_${uid}`;
      const persistedSeenList: string[] = (() => {
        try {
          const raw = safeLocalStorage.getItem(seenStorageKey);
          const parsed = raw ? JSON.parse(raw) : [];
          return Array.isArray(parsed) ? parsed.slice(-150) : [];
        } catch (err) {
          console.warn("Could not load seen notification IDs:", err);
          return [];
        }
      })();
      const persistedSeenIds = new Set<string>(persistedSeenList);
      const seenNotifAlertIds = new Set<string>(persistedSeenList);

      const rememberNotifAlertId = (key: string) => {
        if (!key) return;
        seenNotifAlertIds.add(key);
        persistedSeenIds.add(key);
        if (seenNotifAlertIds.size > 200) {
          const firstKey = seenNotifAlertIds.values().next().value;
          if (firstKey) seenNotifAlertIds.delete(firstKey);
        }
        try {
          const arr = Array.from(persistedSeenIds).slice(-150);
          safeLocalStorage.setItem(seenStorageKey, JSON.stringify(arr));
        } catch (err) {
          console.warn("Could not persist seen notification IDs:", err);
        }
      };

      const extractNotifTimeMs = (n: any): number => {
        if (!n) return 0;
        if (typeof n.createdTimestamp === "number" && Number.isFinite(n.createdTimestamp) && n.createdTimestamp > 0) {
          return n.createdTimestamp;
        }
        const nestedTs = Number(n?.data?.createdAtMs || 0);
        if (Number.isFinite(nestedTs) && nestedTs > 0) return nestedTs;
        if (n.createdAt?.toMillis) return n.createdAt.toMillis();
        if (n.createdAt?.seconds) return n.createdAt.seconds * 1000;
        if (typeof n.createdAt === "number") return n.createdAt;
        if (typeof n.createdAt === "string") {
          const parsed = new Date(n.createdAt).getTime();
          if (!isNaN(parsed)) return parsed;
        }
        return 0;
      };

      const notificationsRef = collection(db, "users", uid, "notifications");
      const qNotifOrdered = query(notificationsRef, orderBy("createdAt", "desc"), limit(50));

      const attachNotifListener = (qTarget: any, fallbackStage: number) => {
        let isFirstNotifLoad = true;
        return onSnapshot(qTarget, (snapshot: any) => {
          const loaded: Notification[] = [];
          let maxLoadedTs = 0;
          snapshot.forEach((docSnap: any) => {
            const item = { ...docSnap.data({ serverTimestamps: "estimate" }), id: docSnap.id } as Notification;
            const ts = extractNotifTimeMs(item);
            if (ts > maxLoadedTs) maxLoadedTs = ts;
            if (!isExcludedFromActivityCenter(item)) {
              loaded.push(item);
            }
          });

          // Robust in-memory timestamp sort
          loaded.sort((a: any, b: any) => extractNotifTimeMs(b) - extractNotifTimeMs(a));

          // Trigger events for changes
          const processNotification = (rawNotifData: Notification, docId: string) => {
            const nestedData = (rawNotifData as any).data || {};
            const notifData = rawNotifData;
            const notifType = (notifData.type || nestedData.type || "").toLowerCase();
            const notifMsg = (notifData.message || (notifData as any).body || "").toLowerCase();
            const sessId = (notifData as any).sessionId || nestedData.sessionId || docId;
            const alertDedupeKey = (notifData as any).messageId || nestedData.messageId || docId;
            if (seenNotifAlertIds.has(alertDedupeKey)) return;
            rememberNotifAlertId(alertDedupeKey);

            if (
              notifType === "typing" ||
              notifType === "typing_indicator" ||
              notifType === "read_receipt" ||
              notifType === "delivery_receipt" ||
              notifType === "message_read" ||
              notifType === "message_delivered" ||
              notifType === "receipt" ||
              notifType === "presence"
            ) {
              return;
            }

            if (
              notifType === "booking" ||
              notifType === "session_request" ||
              ((notifMsg.includes("request") && !notifType.includes("message") && !notifMsg.includes("message request")) || notifMsg.includes("booked"))
            ) {
              crossPlatformNotificationManager.notifySessionRequestReceived({
                sessionId: sessId,
                partnerName: notifData.senderName || (notifData as any).fromUserName || (notifData as any).title || "A partner",
                skillName: (notifData as any).skillName || nestedData.skillName || "Skill Swap",
              });
            } else if (notifType === "booking_accepted" || notifType === "session_accepted" || notifMsg.includes("accepted") || notifMsg.includes("confirmed")) {
              crossPlatformNotificationManager.notifySessionAccepted({
                sessionId: sessId,
                partnerName: notifData.senderName || (notifData as any).fromUserName || "Your partner",
                skillName: (notifData as any).skillName || nestedData.skillName || "Skill Swap",
              });
            } else if (notifType === "chat" || notifType === "message" || notifType === "message_request" || (!notifType && Boolean((notifData as any).chatId || nestedData.chatId))) {
              const incomingChatId = (notifData as any).chatId || nestedData.chatId || (notifData as any).referenceId || docId;
              const senderId = notifData.senderId || nestedData.senderId || (notifData as any).fromUserId;
              if (senderId && senderId === uid) {
                return;
              }
              const rawNotifMsg = notifData.message || nestedData.fullMessage || (notifData as any).body || "Sent you a message";
              const senderDisplayName = notifData.senderName || nestedData.senderName || (notifData as any).fromUserName || (notifData as any).title || "New message";
              const senderAvatar = (notifData as any).senderPhoto || nestedData.senderPhoto || (notifData as any).fromUserPhoto || "";
              const resolvedMsgId = (notifData as any).messageId || nestedData.messageId || docId;
              const createdTs = extractNotifTimeMs(notifData) || Date.now();

              // Always sync chats list & local message cache immediately at 0ms (0 extra reads!)
              applyRealtimeIncomingMessage({
                chatId: incomingChatId,
                senderId,
                senderName: senderDisplayName,
                senderPhoto: senderAvatar,
                type: notifType,
                isRequest: notifType === "message_request",
                message: rawNotifMsg,
                fullMessage: nestedData.fullMessage,
                messageId: resolvedMsgId,
                createdAtMs: createdTs,
              });

              // If user is currently inside this chat or muted it, suppress notification banner and sound
              if (activeChatTrackingService.isChatCurrentlyOpenAndVisible(incomingChatId, senderId) || isChatMuted(incomingChatId)) {
                console.log(`[Notification] Suppressed chat notification (open or muted) for chat: ${incomingChatId}`);
              } else {
                crossPlatformNotificationManager.notifyNewChatMessage({
                  chatId: incomingChatId,
                  senderName: senderDisplayName,
                  messageText: rawNotifMsg,
                  messageId: resolvedMsgId,
                  senderId,
                  senderPhoto: senderAvatar,
                });
                const isBackgroundedNativeAndroid =
                  Capacitor.isNativePlatform() &&
                  Capacitor.getPlatform() === "android" &&
                  typeof document !== "undefined" &&
                  document.visibilityState !== "visible";
                if (typeof window !== "undefined" && !isBackgroundedNativeAndroid) {
                  window.dispatchEvent(
                    new CustomEvent("swapskill_new_message_notif", {
                      detail: {
                        chatId: incomingChatId,
                        senderId,
                        type: notifType,
                        isRequest: notifType === "message_request",
                        senderName: senderDisplayName,
                        senderPhoto: senderAvatar,
                        message: rawNotifMsg,
                        fullMessage: nestedData.fullMessage,
                        messageId: resolvedMsgId,
                        createdAtMs: createdTs,
                      },
                    })
                  );
                }
              }
            } else if (notifType === "incoming_call" || notifType === "call") {
              // Live incoming calls are exclusively handled in real time via callSignalingService.listenToIncomingCalls
              // and FCM push notifications. Do not trigger incoming call popups from the notifications collection.
            } else if (notifType === "call_cancelled" || notifType === "call_ended") {
              const callId = (notifData as any).callId || nestedData.callId || (notifData as any).referenceId;
              crossPlatformNotificationManager.notifyCallEnded({ callId });
              window.dispatchEvent(new CustomEvent("swapskill_call_cancelled_notif", { detail: { callId } }));
            } else if (isCallActivityNotification(notifData)) {
              // Calls belong strictly to native OS call notifications and in-chat call logs, never Activity alerts/sounds.
              return;
            } else if (
              notifType === "faceoff_comment" ||
              notifType === "faceoff_comment_reply" ||
              notifType === "faceoff_comment_like" ||
              notifType === "faceoff_reply_like"
            ) {
              const senderId = notifData.senderId || nestedData.senderId || "";
              if (senderId && senderId === uid) {
                return;
              }
              playNotificationSound(`notif_${docId}`);
              const isBackgroundedNativeAndroid =
                Capacitor.isNativePlatform() &&
                Capacitor.getPlatform() === "android" &&
                typeof document !== "undefined" &&
                document.visibilityState !== "visible";
              if (typeof window !== "undefined" && !isBackgroundedNativeAndroid) {
                const senderName =
                  notifData.senderName || nestedData.senderName || "SwapSkill Member";
                const senderUsername =
                  (notifData as any).senderUsername || nestedData.senderUsername || "";
                const senderPhoto =
                  (notifData as any).senderPhoto || nestedData.senderPhoto || "";
                const faceOffBattleId =
                  (notifData as any).faceOffBattleId ||
                  nestedData.faceOffBattleId ||
                  (notifData as any).referenceId ||
                  "";
                const commentId = (notifData as any).commentId || nestedData.commentId || "";
                const replyId = (notifData as any).replyId || nestedData.replyId || "";
                const rawActivityMsg =
                  notifData.message || (notifData as any).body || "interacted with your comment";
                window.dispatchEvent(
                  new CustomEvent("swapskill_new_activity_notif", {
                    detail: {
                      id: docId,
                      type: notifType,
                      senderId,
                      senderName,
                      senderUsername,
                      senderPhoto,
                      message: rawActivityMsg,
                      faceOffBattleId,
                      commentId,
                      replyId,
                      openComments: true,
                      createdAtMs: extractNotifTimeMs(notifData) || Date.now(),
                    },
                  })
                );
              }
            } else {
              playNotificationSound(`notif_${docId}`);
            }
          };

          const isFromCache = Boolean(snapshot.metadata?.fromCache);
          snapshot.docChanges().forEach((change: any) => {
            if (change.type !== "added") return;
            const rawData = change.doc.data({ serverTimestamps: "estimate" }) as Notification;
            const nested = (rawData as any).data || {};
            const alertKey = (rawData as any).messageId || nested.messageId || change.doc.id;
            const createdMs = extractNotifTimeMs(rawData);

            if (!isFirstNotifLoad) {
              processNotification(rawData, change.doc.id);
              if (!isFromCache && createdMs > 0) {
                updatePersistedLastSeenNotifTs(createdMs);
              }
              return;
            }
            // On initial snapshot: alert immediately for any unread notification newer than the previous session's
            // lastSeenNotifTs (and not yet in persistedSeenIds), including events arriving in the first 0-1500ms.
            const isNewerThanLastSession =
              prevSessionLastSeenNotifTs > 0
                ? createdMs > prevSessionLastSeenNotifTs
                : createdMs > 0 && Date.now() - createdMs < 120_000;
            const isFreshLiveNotif = !rawData.read && isNewerThanLastSession;
            if (isFreshLiveNotif && !persistedSeenIds.has(alertKey)) {
              processNotification(rawData, change.doc.id);
            } else {
              rememberNotifAlertId(alertKey);
            }
          });
          isFirstNotifLoad = false;

          if (!isFromCache) {
            updatePersistedLastSeenNotifTs(maxLoadedTs > 0 ? maxLoadedTs : Date.now());
          }

          setNotifications((prev) => {
            if (prev.length === loaded.length) {
              let isSame = true;
              for (let i = 0; i < prev.length; i++) {
                if (prev[i].id !== loaded[i].id || prev[i].read !== loaded[i].read) {
                  isSame = false;
                  break;
                }
              }
              if (isSame) return prev;
            }
            saveToCacheDebounced("swap_cache_notifications", loaded, 500);
            return loaded;
          });
        }, (err: any) => {
          console.warn("Notifications listener offline or index fallback:", err);
          const errCode = err?.code;
          const shouldRetryFallback =
            isPreloadActive &&
            auth.currentUser?.uid === uid &&
            (errCode === "failed-precondition" || errCode === "invalid-argument");
          if (!shouldRetryFallback) return;

          if (fallbackStage === 1) {
            try {
              const qFallbackOrdered = query(notificationsRef, orderBy("createdTimestamp", "desc"), limit(50));
              const unsubFallback = attachNotifListener(qFallbackOrdered, 2);
              listenersRef.current.push(unsubFallback);
            } catch (fallbackErr) {
              logWarn("notifications.listener.fallback2", fallbackErr);
            }
          } else if (fallbackStage === 2) {
            try {
              const qFallbackUnordered = query(notificationsRef, limit(50));
              const unsubFallback = attachNotifListener(qFallbackUnordered, 0);
              listenersRef.current.push(unsubFallback);
            } catch (fallbackErr) {
              logWarn("notifications.listener.fallback0", fallbackErr);
            }
          }
        });
      };

      const unsubNotif = attachNotifListener(qNotifOrdered, 1);
      listenersRef.current.push(unsubNotif);
    } catch (e) {
      console.warn("Could not start real-time notifications listener:", e);
    }

    // 4. Real-time sessions listener (Immediate startup)
    try {
      const sessRef = collection(db, "sessions");
      const qSessT = query(sessRef, where("teacherId", "==", uid), limit(100));
      const qSessL = query(sessRef, where("learnerId", "==", uid), limit(100));

        let teacherSessions: Session[] = [];
        let learnerSessions: Session[] = [];
        let hasTeacherSessSnap = false;
        let hasLearnerSessSnap = false;

        const sessionsFallbackTimer = setTimeout(() => {
          hasLoadedSessionsRef.current = true;
          setLoadingSessions(false);
        }, 3500);
        backgroundTimersRef.current.push(sessionsFallbackTimer);

        const settleSessionsLoading = () => {
          if (hasTeacherSessSnap && hasLearnerSessSnap) {
            clearTimeout(sessionsFallbackTimer);
            hasLoadedSessionsRef.current = true;
            setLoadingSessions(false);
          }
        };

        const mergeAndSetSessions = () => {
          const loaded: Session[] = [];
          const seen = new Set<string>();

          teacherSessions.forEach((s) => {
            seen.add(s.id);
            loaded.push(s);
          });
          learnerSessions.forEach((s) => {
            if (!seen.has(s.id)) {
              seen.add(s.id);
              loaded.push(s);
            }
          });

          // Sort by scheduledTime (newest first)
          loaded.sort((a, b) => {
            const timeA = a.scheduledTime?.seconds || 0;
            const timeB = b.scheduledTime?.seconds || 0;
            return timeB - timeA;
          });

          setSessions((prev) => {
            if (prev.length === loaded.length) {
              let isSame = true;
              for (let i = 0; i < prev.length; i++) {
                if (prev[i].id !== loaded[i].id || prev[i].status !== loaded[i].status || prev[i].isLive !== loaded[i].isLive) {
                  isSame = false;
                  break;
                }
              }
              if (isSame) return prev;
            }
            saveToCacheDebounced("swap_cache_sessions", loaded, 500);
            return loaded;
          });
        };

        let isFirstTeacherSessLoad = true;
        const unsubSessT = onSnapshot(qSessT, (snapshot) => {
          hasTeacherSessSnap = true;
          if (!isFirstTeacherSessLoad) {
            snapshot.docChanges().forEach((change) => {
              if (change.type === "added") {
                const sess = change.doc.data() as Session;
                if (sess.status === "pending" || sess.status === "requested") {
                  crossPlatformNotificationManager.notifySessionRequestReceived({
                    sessionId: change.doc.id,
                    partnerName: sess.learnerName || sess.studentName || "A partner",
                    skillName: sess.skillName || sess.skill || "Skill Swap",
                  });
                }
              }
            });
          }
          isFirstTeacherSessLoad = false;
          teacherSessions = snapshot.docs.map((d) => ({ ...(d.data() as Session), id: d.id }));
          mergeAndSetSessions();
          settleSessionsLoading();
        }, (err) => {
          hasTeacherSessSnap = true;
          settleSessionsLoading();
          console.warn("Sessions teacher listener error:", err);
        });

        let isFirstLearnerSessLoad = true;
        const unsubSessL = onSnapshot(qSessL, (snapshot) => {
          hasLearnerSessSnap = true;
          if (!isFirstLearnerSessLoad) {
            snapshot.docChanges().forEach((change) => {
              if (change.type === "modified") {
                const sess = change.doc.data() as Session;
                if (sess.status === "accepted" || sess.status === "confirmed") {
                  crossPlatformNotificationManager.notifySessionAccepted({
                    sessionId: change.doc.id,
                    partnerName: sess.teacherName || "Your partner",
                    skillName: sess.skillName || sess.skill || "Skill Swap",
                  });
                }
              }
            });
          }
          isFirstLearnerSessLoad = false;
          learnerSessions = snapshot.docs.map((d) => ({ ...(d.data() as Session), id: d.id }));
          mergeAndSetSessions();
          settleSessionsLoading();
        }, (err) => {
          hasLearnerSessSnap = true;
          settleSessionsLoading();
          console.warn("Sessions learner listener error:", err);
        });

        listenersRef.current.push(unsubSessT);
        listenersRef.current.push(unsubSessL);
      } catch (e) {
        hasLoadedSessionsRef.current = true;
        setLoadingSessions(false);
        console.warn("Could not start sessions listeners:", e);
      }
  }, [ensureChatLiveStateLoaded, hydrateLegacyChatsFromStorage, loadLegacyDefaultChats, refreshFeed, updateChatsStably]);

  const refreshAuthVerification = useCallback(async (): Promise<boolean> => {
    const current = auth.currentUser;
    if (!current) return false;
    await current.reload();
    const freshUser = auth.currentUser || current;
    const verified = isUserEmailVerifiedOrTrusted(freshUser);
    const credentialReady = verified && !needsGoogleCredentialSetup(freshUser);
    if (credentialReady) {
      await freshUser.getIdToken(true);
    }
    setFirebaseUser(freshUser);
    setAuthVerificationVersion((v) => v + 1);
    return verified;
  }, []);

  // 3. Auth Listener (single onAuthStateChanged + verification-aware token listener across app)
  useEffect(() => {
    let authSettled = false;
    let isAuthEffectActive = true;
    let activeVerifiedSessionUid: string | null = null;

    const isDocMarkedDeactivated = (raw: any): boolean => {
      if (!raw || typeof raw !== "object") return false;
      const acctStatus = String(raw.accountStatus || "").toLowerCase();
      if (raw.isDeleted || raw.deleted || raw.inTrash || acctStatus === "deleted") {
        return false;
      }
      return raw.isDeactivated === true || acctStatus === "deactivated";
    };

    const clearSignedOutState = () => {
      activeVerifiedSessionUid = null;
      backgroundTimersRef.current.forEach((t) => clearTimeout(t));
      backgroundTimersRef.current = [];

      setIsAccountDeactivated(false);
      setDeactivatedProfileSummary(null);
      setCurrentUserProfile(null);
      setDiscoveryUsers([]);
      setChats([]);
      setSessions([]);
      setNotifications([]);
      replaceAllCachedProfiles({});
      clearAllCachedMessages();
      hasLoadedDiscoveryRef.current = false;
      hasLoadedChatsRef.current = false;
      hasLoadedSessionsRef.current = false;
      lastFeedFetchRef.current = 0;
      setLoadingDiscovery(true);
      setLoadingChats(true);
      setLoadingSessions(true);
      legacyDefaultChatsRef.current = [];
      legacyChatsFetchMetaRef.current = { uid: "", fetchedAt: 0 };

      listenersRef.current.forEach((unsub) => unsub());
      listenersRef.current = [];

      safeLocalStorage.removeItem("swap_cache_user_profile");
      safeLocalStorage.removeItem("swap_cache_discovery");
      safeLocalStorage.removeItem("swap_cache_chats");
      safeLocalStorage.removeItem("swap_cache_sessions");
      safeLocalStorage.removeItem("swap_cache_notifications");
      safeLocalStorage.removeItem("swap_cache_profiles_map");
    };

    const applyDeactivatedGate = (user: User, rawDoc: any) => {
      backgroundTimersRef.current.forEach((t) => clearTimeout(t));
      backgroundTimersRef.current = [];
      listenersRef.current.forEach((unsub) => unsub());
      listenersRef.current = [];
      setCurrentUserProfile(null);
      safeLocalStorage.removeItem("swap_cache_user_profile");
      setDeactivatedProfileSummary({
        fullName: rawDoc?.fullName || rawDoc?.displayName || user.displayName || "",
        username: rawDoc?.username || rawDoc?.handle || "",
        photoUrl:
          rawDoc?.profilePhotoUrl ||
          rawDoc?.photoUrl ||
          rawDoc?.avatarUrl ||
          user.photoURL ||
          "",
        email: rawDoc?.email || user.email || "",
        deactivatedAt: rawDoc?.deactivatedAt || null,
      });
      setIsAccountDeactivated(true);
    };

    const startVerifiedUserSession = async (user: User) => {
      if (!isAuthEffectActive) return;
      if (activeVerifiedSessionUid === user.uid) return;
      activeVerifiedSessionUid = user.uid;

      // Inspect account deactivation state BEFORE loading protected feeds, presence, or activity listeners
      try {
        let rawAccountDoc: any = null;
        const primarySnap = await getDoc(doc(db, "users", user.uid));
        if (primarySnap.exists()) {
          rawAccountDoc = primarySnap.data();
        } else if (legacyDefaultDb && legacyDefaultDb !== db) {
          const legacySnap = await getDoc(doc(legacyDefaultDb, "users", user.uid));
          if (legacySnap.exists()) {
            rawAccountDoc = legacySnap.data();
          }
        }
        if (!isAuthEffectActive || auth.currentUser?.uid !== user.uid || activeVerifiedSessionUid !== user.uid) {
          return;
        }
        if (isDocMarkedDeactivated(rawAccountDoc)) {
          applyDeactivatedGate(user, rawAccountDoc);
          return;
        }
        setIsAccountDeactivated(false);
        setDeactivatedProfileSummary(null);
      } catch (statusErr) {
        logWarn("auth.checkDeactivationStatus", statusErr);
      }

      // Trigger profile fetching asynchronously in the background, without blocking loadingAuth
      fetchProfile(user.uid).then((p) => {
        if (!isAuthEffectActive || auth.currentUser?.uid !== user.uid) return;
        if (p) {
          setCurrentUserProfile(p);
          saveToCache("swap_cache_user_profile", p);
        }
        // Securely and silently track successful login session in the background
        const trackTimer = setTimeout(() => {
          trackLoginSession(user, p?.fullName).catch((err) => {
            console.error("Failed to track login session:", err);
          });
        }, 2500);
        backgroundTimersRef.current.push(trackTimer);
      }).catch((err) => {
        console.error("Error fetching user profile in auth handler:", err);
      });

      // Start preloading and setting up real-time listener chains first (clears prior listenersRef)
      preloadData(user.uid);

      // Real-time synchronization of current user profile doc (merges primary + legacy "(default)" DB
      // safely so auxiliary stubs in primary DB never overwrite the user's real profile)
      let latestPrimaryProfile: UserProfile | null = null;
      let latestLegacyProfile: UserProfile | null = null;
      let legacyFetchAttempted = false;

      const emitMergedCurrentUserProfile = () => {
        if (!latestPrimaryProfile && !latestLegacyProfile) return;
        const merged = mergeUserProfiles(latestPrimaryProfile, latestLegacyProfile);
        if (!hasSubstantiveProfileIdentity(merged)) return;
        setCurrentUserProfile(merged);
        setProfileInCache(merged);
        saveToCache("swap_cache_user_profile", merged);
      };

      const loadLegacyProfileOnce = () => {
        if (legacyFetchAttempted || !legacyDefaultDb || legacyDefaultDb === db) return;
        legacyFetchAttempted = true;
        getDoc(doc(legacyDefaultDb, "users", user.uid))
          .then((legacySnap) => {
            if (!isAuthEffectActive || auth.currentUser?.uid !== user.uid) return;
            if (legacySnap.exists()) {
              const rawLegacy = legacySnap.data();
              if (isDocMarkedDeactivated(rawLegacy)) {
                applyDeactivatedGate(user, rawLegacy);
                return;
              }
              latestLegacyProfile = normalizeUserProfile(rawLegacy, legacySnap.id);
              emitMergedCurrentUserProfile();
            }
          })
          .catch((err) => {
            console.warn("Legacy user profile fallback warning:", err);
          });
      };

      const unsubUserProfile = onSnapshot(doc(db, "users", user.uid), (docSnap) => {
        if (docSnap.exists()) {
          const rawPrimary = docSnap.data();
          if (isDocMarkedDeactivated(rawPrimary)) {
            applyDeactivatedGate(user, rawPrimary);
            return;
          }
          latestPrimaryProfile = normalizeUserProfile(rawPrimary, docSnap.id);
          const needsLegacy =
            !latestPrimaryProfile.fullName ||
            !latestPrimaryProfile.username ||
            (!(latestPrimaryProfile.skillsToTeach?.length) && !(latestPrimaryProfile.skillsToLearn?.length));
          if (needsLegacy) {
            loadLegacyProfileOnce();
          }
          emitMergedCurrentUserProfile();
        } else {
          loadLegacyProfileOnce();
        }
      }, (err: any) => {
        const meta = getFirestoreDbMeta(db);
        logProfileDiagnostic({
          stage: "auth:onSnapshot",
          uid: user.uid,
          projectId: meta.projectId,
          databaseId: meta.databaseId,
          errorCode: err?.code,
          errorMessage: err?.message,
        });
        console.warn("User profile realtime listener warning:", err);
      });
      listenersRef.current.push(unsubUserProfile);
    };

    const handleUserSnapshot = (user: User | null) => {
      authSettled = true;
      setFirebaseUser(user);
      if (user) {
        if (isUserEmailVerifiedOrTrusted(user) && !needsGoogleCredentialSetup(user)) {
          void startVerifiedUserSession(user);
        } else {
          // Keep Firebase UID intact so user can finish verification or Google password/username setup,
          // while tearing down protected app listeners until credentials are complete.
          activeVerifiedSessionUid = null;
          setIsAccountDeactivated(false);
          setDeactivatedProfileSummary(null);
          backgroundTimersRef.current.forEach((t) => clearTimeout(t));
          backgroundTimersRef.current = [];
          listenersRef.current.forEach((unsub) => unsub());
          listenersRef.current = [];
        }
      } else {
        clearSignedOutState();
      }
      setLoadingAuth(false);
    };

    const unsubscribe = onAuthStateChanged(
      auth,
      handleUserSnapshot,
      (err) => {
        authSettled = true;
        console.warn("Firebase Auth state listener warning:", err);
        setLoadingAuth(false);
      }
    );

    const unsubscribeToken = onIdTokenChanged(
      auth,
      (tokenUser) => {
        if (!isAuthEffectActive) return;
        if (
          tokenUser &&
          isUserEmailVerifiedOrTrusted(tokenUser) &&
          !needsGoogleCredentialSetup(tokenUser) &&
          activeVerifiedSessionUid !== tokenUser.uid
        ) {
          setFirebaseUser(tokenUser);
          setAuthVerificationVersion((v) => v + 1);
          void startVerifiedUserSession(tokenUser);
        }
      },
      (err) => {
        console.warn("Firebase ID token listener warning:", err);
      }
    );

    const authFallbackTimer = setTimeout(() => {
      if (!authSettled) {
        console.warn("[AppContext] Auth initialization timed out; releasing splash gate cleanly.");
        if (auth.currentUser) {
          setFirebaseUser(auth.currentUser);
        }
        setLoadingAuth(false);
      }
    }, 4000);

    return () => {
      isAuthEffectActive = false;
      clearTimeout(authFallbackTimer);
      unsubscribe();
      unsubscribeToken();
      backgroundTimersRef.current.forEach(t => clearTimeout(t));
      backgroundTimersRef.current = [];
      listenersRef.current.forEach(unsub => unsub());
    };
  }, [fetchProfile, preloadData, reactivationNonce]);

  const completeAccountReactivation = useCallback(async () => {
    const activeUser = auth.currentUser;
    if (activeUser) {
      try {
        await activeUser.reload();
        await activeUser.getIdToken(true);
      } catch (err) {
        logWarn("account.reactivate.tokenRefresh", err);
      }
      setFirebaseUser(activeUser);
    }
    setIsAccountDeactivated(false);
    setDeactivatedProfileSummary(null);
    setAuthVerificationVersion((v) => v + 1);
    setReactivationNonce((n) => n + 1);
  }, []);

  // 4. Update Current User Profile (optimistic write, merge updates)
  const updateProfile = useCallback(async (data: Partial<UserProfile>, options?: { skipFirestore?: boolean }) => {
    if (!firebaseUser) return;
    const uid = firebaseUser.uid;

    // Never allow client self-updates to overwrite admin-controlled verification, server-managed stats, or leak private PII/tokens onto public profile doc
    const {
      verified: _v,
      verificationStatus: _vs,
      verificationTier: _vt,
      verificationBadgeLabel: _vbl,
      verifiedAt: _va,
      verifiedBy: _vb,
      points: _pts,
      sessionsCount: _sc,
      swapsCompleted: _swc,
      swapCredits: _scr,
      rating: _rt,
      reviewCount: _rc,
      followersCount: _fc,
      uid: _uid,
      createdAt: _ca,
      email: privateEmail,
      pushToken: _pt,
      fcmTokens: _ft,
      voipToken: _vt2,
      voipTokens: _vts,
      lastInvalidVoipToken: _livt,
      lastIP: _lip,
      lastDevice: _ld,
      lastBrowser: _lb,
      lastLocation: _ll,
      lastLogin: _llg,
      lastLoginAt: _lla,
      loginCount: _lc,
      ...firestoreSafeData
    } = data as any;
    const {
      verified: _v2,
      verificationStatus: _vs2,
      verificationTier: _vt3,
      verificationBadgeLabel: _vbl2,
      verifiedAt: _va2,
      verifiedBy: _vb2,
      ...safeData
    } = data as any;
    if (Object.keys(safeData).length === 0) return;

    // Normalize photo field mutations so stale profilePhotoUrl/avatarUrl never shadows a newly uploaded photo
    const hasPhotoMutation =
      "photoUrl" in safeData ||
      "profilePhotoUrl" in safeData ||
      "photoURL" in safeData ||
      "photoRemoved" in safeData;
    const applyNormalizedUpdate = (base: UserProfile | null | undefined): UserProfile => {
      const merged = { ...(base || {}), ...safeData } as any;
      if (hasPhotoMutation) {
        if (safeData.photoRemoved === true && !safeData.profilePhotoUrl && !safeData.photoUrl) {
          merged.photoUrl = "";
          merged.profilePhotoUrl = "";
          merged.photoURL = "";
          merged.avatarUrl = "";
          merged.avatar = "";
          merged.photoRemoved = true;
        } else {
          const nextPhoto = safeData.profilePhotoUrl || safeData.photoUrl || safeData.photoURL || "";
          if (nextPhoto) {
            merged.profilePhotoUrl = nextPhoto;
            merged.photoUrl = nextPhoto;
            merged.photoRemoved = false;
          }
        }
      }
      return merged as UserProfile;
    };

    // Optimistic Update
    setCurrentUserProfile((prev) => {
      if (!prev) return null;
      const updated = applyNormalizedUpdate(prev);
      saveToCache("swap_cache_user_profile", updated);
      return updated;
    });

    const nextCachedSelf = applyNormalizedUpdate(getCachedProfile(uid));
    if (setCachedProfile(uid, nextCachedSelf)) {
      saveToCache("swap_cache_profiles_map", getProfilesCacheSnapshot());
    }

    if (options?.skipFirestore) return;

    // Persist private email changes strictly to owner/admin-only private/account document
    if (typeof privateEmail === "string" && privateEmail.trim()) {
      setDoc(
        doc(db, "users", uid, "private", "account"),
        { uid, email: privateEmail.trim(), updatedAt: new Date() },
        { merge: true }
      ).catch((err) => {
        logWarn("profile.privateEmail.write", err);
      });
    }

    if (Object.keys(firestoreSafeData).length === 0) return;

    // Write to Firestore in background (preserving original DB location if stored in legacy DB)
    try {
      const userRef = doc(db, "users", uid);
      try {
        await updateDoc(userRef, firestoreSafeData);
      } catch (innerErr: any) {
        if (innerErr?.code === "not-found") {
          if (legacyDefaultDb) {
            const legacyRef = doc(legacyDefaultDb, "users", uid);
            const legacySnap = await getDoc(legacyRef).catch((legacyErr) => {
              logWarn("profile.legacy.read", legacyErr);
              return null;
            });
            if (legacySnap && legacySnap.exists()) {
              await updateDoc(legacyRef, firestoreSafeData);
              return;
            }
          }
          await setDoc(userRef, { uid, ...firestoreSafeData }, { merge: true });
        } else {
          throw innerErr;
        }
      }
    } catch (err) {
      console.error("Failed to persist updated profile. Rolling back.", err);
      // Re-fetch correct state from server
      try {
        const resolved = await getUserDocWithLegacyFallback(uid);
        if (resolved?.data) {
          setCurrentUserProfile(resolved.data);
          setProfileInCache(resolved.data);
        }
      } catch (rollbackErr) {
        logWarn("profile.rollback.fetch", rollbackErr);
      }
    }
  }, [firebaseUser, setProfileInCache]);

  // 5. Follow / Unfollow Transaction Optimistic Updates
  const toggleFollow = useCallback(async (targetUserId: string) => {
    if (!firebaseUser || !targetUserId || targetUserId === firebaseUser.uid) return;
    const currentUserId = firebaseUser.uid;

    // Prevent duplicate rapid clicks on the same user
    if (inFlightFollowsRef.current.has(targetUserId)) {
      return;
    }
    inFlightFollowsRef.current.add(targetUserId);
    invalidateMutualFollowCache(currentUserId, targetUserId);
    invalidateResolvedConversationCache(currentUserId, targetUserId);

    const currentFollowingList = currentUserProfile?.followingList || [];
    const isCurrentlyFollowing = currentFollowingList.includes(targetUserId);

    // Optimistic values
    const nextFollowingList = isCurrentlyFollowing 
      ? currentFollowingList.filter(id => id !== targetUserId)
      : [...currentFollowingList, targetUserId];

    const nextFollowingCount = nextFollowingList.length;

    // Update current user state immediately (0ms)
    setCurrentUserProfile((prev) => {
      if (!prev) return null;
      const updated = {
        ...prev,
        followingList: nextFollowingList,
        followingCount: nextFollowingCount
      };
      saveToCache("swap_cache_user_profile", updated);
      return updated;
    });

    // Update target user in cache immediately (0ms)
    const targetCached = getCachedProfile(targetUserId);
    if (targetCached) {
      const newFollowersCount = isCurrentlyFollowing
        ? Math.max(0, (targetCached.followersCount || 1) - 1)
        : (targetCached.followersCount || 0) + 1;

      const batchUpdates: Record<string, UserProfile> = {
        [targetUserId]: {
          ...targetCached,
          followersCount: newFollowersCount,
        },
      };
      const selfCached = getCachedProfile(currentUserId);
      if (selfCached) {
        batchUpdates[currentUserId] = {
          ...selfCached,
          followingList: nextFollowingList,
          followingCount: nextFollowingCount,
        };
      }
      if (setCachedProfilesBatch(batchUpdates).length > 0) {
        saveToCache("swap_cache_profiles_map", getProfilesCacheSnapshot());
      }
    }

    // Update discovery users immediately (0ms)
    setDiscoveryUsers((prev) => {
      return prev.map((u) => {
        if (u.uid === targetUserId) {
          return {
            ...u,
            followersCount: isCurrentlyFollowing ? Math.max(0, (u.followersCount || 1) - 1) : (u.followersCount || 0) + 1
          };
        }
        return u;
      });
    });

    // Sync to Firestore using fast atomic batch / parallel operations
    try {
      const currentUserRef = doc(db, "users", currentUserId);
      const targetUserRef = doc(db, "users", targetUserId);
      const followingDocRef = doc(db, "users", currentUserId, "following", targetUserId);
      const followerDocRef = doc(db, "users", targetUserId, "followers", currentUserId);

      const batch = writeBatch(db);

      // Fast atomic field updates without preliminary read round-trips
      batch.update(currentUserRef, {
        followingList: isCurrentlyFollowing ? arrayRemove(targetUserId) : arrayUnion(targetUserId),
        followingCount: increment(isCurrentlyFollowing ? -1 : 1)
      });

      // Firestore security rules permit non-owners to update ONLY followersCount (+/- 1)
      batch.update(targetUserRef, {
        followersCount: increment(isCurrentlyFollowing ? -1 : 1)
      });

      if (isCurrentlyFollowing) {
        batch.delete(followingDocRef);
        batch.delete(followerDocRef);
      } else {
        batch.set(followingDocRef, { followedAt: new Date() });
        batch.set(followerDocRef, { followerAt: new Date() });
      }

      await batch.commit();
      invalidateMutualFollowCache(currentUserId, targetUserId);
      invalidateResolvedConversationCache(currentUserId, targetUserId);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("swapskill_follow_changed", { detail: { targetUserId } }));
      }

      // Send follower notification asynchronously in background
      if (!isCurrentlyFollowing) {
        writeRateLimitedNotification({
          recipientId: targetUserId,
          firestore: db,
          payload: {
            type: "follower",
            senderId: currentUserId,
            senderName: currentUserProfile?.fullName || "A member",
            senderPhoto: currentUserProfile?.photoUrl || "",
            referenceId: currentUserId,
            message: "started following your skills craft! ✦",
            read: false,
            createdAt: new Date(),
          },
        }).catch((e) => console.warn("Could not create notification doc:", e));
      }
    } catch (err) {
      console.warn("Fast batch follow sync failed, retrying with transaction fallback...", err);
      try {
        const currentUserRef = doc(db, "users", currentUserId);
        const targetUserRef = doc(db, "users", targetUserId);
        const followingDocRef = doc(db, "users", currentUserId, "following", targetUserId);
        const followerDocRef = doc(db, "users", targetUserId, "followers", currentUserId);

        await runTransaction(db, async (transaction) => {
          const curSnap = await transaction.get(currentUserRef);
          const tarSnap = await transaction.get(targetUserRef);
          if (curSnap.exists()) {
            const curData = curSnap.data();
            let curFollowing = curData.followingList || [];
            if (isCurrentlyFollowing) {
              curFollowing = curFollowing.filter((id: string) => id !== targetUserId);
            } else if (!curFollowing.includes(targetUserId)) {
              curFollowing.push(targetUserId);
            }
            transaction.update(currentUserRef, {
              followingList: curFollowing,
              followingCount: curFollowing.length
            });
          }
          if (tarSnap.exists()) {
            const tarData = tarSnap.data();
            const currentCount = typeof tarData.followersCount === "number" ? tarData.followersCount : 0;
            const nextCount = isCurrentlyFollowing ? Math.max(0, currentCount - 1) : currentCount + 1;
            if (nextCount !== currentCount) {
              transaction.update(targetUserRef, {
                followersCount: nextCount
              });
            }
          }
          if (isCurrentlyFollowing) {
            transaction.delete(followingDocRef);
            transaction.delete(followerDocRef);
          } else {
            transaction.set(followingDocRef, { followedAt: new Date() });
            transaction.set(followerDocRef, { followerAt: new Date() });
          }
        });
        invalidateMutualFollowCache(currentUserId, targetUserId);
        invalidateResolvedConversationCache(currentUserId, targetUserId);
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("swapskill_follow_changed", { detail: { targetUserId } }));
        }
      } catch (retryErr) {
        console.error("Firestore follow sync failed, rolling back optimistic follow state", retryErr);
        fetchProfile(currentUserId);
        fetchProfile(targetUserId);
        throw retryErr;
      }
    } finally {
      inFlightFollowsRef.current.delete(targetUserId);
    }
  }, [firebaseUser, currentUserProfile, fetchProfile]);

  // 6. Optimistic Booking
  const bookSessionOptimistic = useCallback(async (sessionData: Omit<Session, "id" | "createdAt" | "status">): Promise<Session> => {
    const tempId = `temp_${Date.now()}`;
    const newSession: Session = {
      ...sessionData,
      id: tempId,
      status: "requested",
      createdAt: { seconds: Math.floor(Date.now() / 1000), nanoseconds: 0 }
    };

    // Optimistically update sessions list
    setSessions((prev) => {
      const updated = [newSession, ...prev];
      saveToCache("swap_cache_sessions", updated);
      return updated;
    });

    // Write to Firestore in background
    try {
      const sessRef = collection(db, "sessions");
      const docRef = doc(sessRef);
      const creatorUid = firebaseUser?.uid || sessionData.learnerId;
      const participants = Array.from(
        new Set([sessionData.teacherId, sessionData.learnerId, creatorUid].filter(Boolean))
      );
      const serverDoc = {
        ...sessionData,
        id: docRef.id,
        sessionId: docRef.id,
        createdBy: creatorUid,
        participantIds: participants,
        status: "requested",
        createdAt: new Date()
      };

      await setDoc(docRef, serverDoc);

      // Replace temporary ID with actual server ID
      setSessions((prev) => {
        const updated = prev.map((s) => s.id === tempId ? { ...s, id: docRef.id } : s);
        saveToCache("swap_cache_sessions", updated);
        return updated;
      });

      // Send a notification to the teacher in background
      try {
        await writeRateLimitedNotification({
          recipientId: sessionData.teacherId,
          firestore: db,
          payload: {
            type: "booking",
            senderId: sessionData.learnerId,
            senderName: sessionData.learnerName,
            senderPhoto: currentUserProfile?.photoUrl || "",
            referenceId: docRef.id,
            sessionId: docRef.id,
            message: `requested a swap session for "${sessionData.skillName}"! 📅`,
            read: false,
            createdAt: new Date(),
          },
        });
      } catch (e) {
        console.warn("Could not send booking notification to teacher", e);
      }

      return { ...newSession, id: docRef.id };
    } catch (err) {
      console.error("Failed to sync session booking with Firestore:", err);
      // Rollback optimistic state
      setSessions((prev) => {
        const updated = prev.filter((s) => s.id !== tempId);
        saveToCache("swap_cache_sessions", updated);
        return updated;
      });
      throw err;
    }
  }, [currentUserProfile]);

  const value = useMemo(() => ({
    firebaseUser,
    authVerificationVersion,
    refreshAuthVerification,
    currentUserProfile,
    loadingAuth,
    isOnline,
    discoveryUsers,
    loadingDiscovery,
    discoveryError,
    chats,
    loadingChats,
    chatsConnectionHint,
    sessions,
    loadingSessions,
    notifications,
    profilesCache: getProfilesCacheSnapshot(),
    hasMoreFeed,
    loadMoreFeed,
    soundPreferences,
    updateSoundPreferences,
    fetchProfile,
    updateProfile,
    toggleFollow,
    bookSessionOptimistic,
    refreshFeed,
    refreshSessions,
    refreshChats,
    setProfileInCache,
    messagesCache: getMessagesCacheSnapshot(),
    setMessagesInCache,
    showLogoutConfirm,
    setShowLogoutConfirm,
    showDeleteConfirm,
    setShowDeleteConfirm,
    accountActionMode,
    setAccountActionMode,
    isAccountDeactivated,
    deactivatedProfileSummary,
    completeAccountReactivation
  }), [
    firebaseUser,
    authVerificationVersion,
    refreshAuthVerification,
    currentUserProfile,
    loadingAuth,
    isOnline,
    discoveryUsers,
    loadingDiscovery,
    discoveryError,
    chats,
    loadingChats,
    chatsConnectionHint,
    sessions,
    loadingSessions,
    notifications,
    hasMoreFeed,
    loadMoreFeed,
    soundPreferences,
    updateSoundPreferences,
    fetchProfile,
    updateProfile,
    toggleFollow,
    bookSessionOptimistic,
    refreshFeed,
    refreshSessions,
    refreshChats,
    setProfileInCache,
    setMessagesInCache,
    showLogoutConfirm,
    setShowLogoutConfirm,
    showDeleteConfirm,
    setShowDeleteConfirm,
    accountActionMode,
    isAccountDeactivated,
    deactivatedProfileSummary,
    completeAccountReactivation
  ]);

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error("useApp must be used inside an AppContextProvider");
  }
  return context;
}

export function useOptionalApp() {
  return useContext(AppContext);
}
