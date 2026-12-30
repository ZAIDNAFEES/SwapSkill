import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  updateDoc,
  doc,
  deleteDoc,
  writeBatch,
} from "firebase/firestore";
import { db } from "../firebase";
import { UserProfile } from "../types";
import { useApp } from "../context/AppContext";
import { useProfilesCacheMap } from "../stores/appCacheStore";
import { LoadingTransition } from "./SkeletonLoader";
import { UserAvatar } from "./UserAvatar";
import { resolveCleanDisplayName } from "../utils/avatar";
import NotificationsDrawer, { RawNotificationItem } from "./NotificationsDrawer";
import logoImg from "../assets/logo.jpg";
import { safeLocalStorage } from "../utils/safeStorage";
import { ENABLE_SKILL_BATTLE } from "../config/featureFlags";
import { useBackHandler } from "../utils/navigationManager";
import { isDisplayableUserProfile } from "../utils/profileLoader";
import { isExcludedFromActivityCenter } from "../utils/activityNotifications";
import {
  Search,
  ChevronRight,
  Bell,
  X,
  Share2,
  Check,
  UserCheck,
  UserPlus,
  Repeat,
  Star,
  Clock,
  Plus,
  RefreshCw,
  Send,
  SlidersHorizontal,
  ArrowLeftRight,
  BadgeCheck,
  Loader2,
  Swords,
  AlertCircle,
} from "lucide-react";

interface HomeViewProps {
  currentUserId: string;
  isActive?: boolean;
  onSelectUser: (userId: string) => void;
  onNavigateToTab: (tab: "search" | "messages" | "sessions" | "battles" | "profile") => void;
  onOpenBattle?: (battleId?: string) => void;
  onOpenChat?: (chatId: string) => void;
}

type Notification = RawNotificationItem;

interface CommunitySwapRequest {
  id: string;
  userId: string;
  userName: string;
  userPhoto?: string;
  userLocation?: string;
  seekingSkill: string;
  offeringSkill: string;
  duration: number;
  note: string;
  timeAgo: string;
  isCurrentUser?: boolean;
}

function getHomeTimestampMs(val: any): number {
  if (!val) return 0;
  if (typeof val === "number") return val < 1e12 ? val * 1000 : val;
  if (typeof val?.toDate === "function") {
    const d = val.toDate();
    return d instanceof Date && !isNaN(d.getTime()) ? d.getTime() : 0;
  }
  if (typeof val?.seconds === "number") return val.seconds * 1000;
  if (typeof val?._seconds === "number") return val._seconds * 1000;
  const parsed = new Date(val).getTime();
  return isNaN(parsed) ? 0 : parsed;
}

function skillsFlexMatch(a: string, b: string): boolean {
  const s1 = a.toLowerCase().trim();
  const s2 = b.toLowerCase().trim();
  if (!s1 || !s2) return false;
  if (s1 === s2) return true;
  if (s1.length >= 2 && s2.includes(s1)) return true;
  if (s2.length >= 2 && s1.includes(s2)) return true;
  return false;
}

export default function HomeView({ currentUserId, onSelectUser, onNavigateToTab, onOpenBattle, onOpenChat }: HomeViewProps) {
  const {
    discoveryUsers,
    loadingDiscovery,
    discoveryError,
    notifications,
    refreshFeed,
    currentUserProfile,
    toggleFollow,
    hasMoreFeed,
    loadMoreFeed,
  } = useApp();
  const profilesCache = useProfilesCacheMap();

  const [copied, setCopied] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [optimisticReadIds, setOptimisticReadIds] = useState<Set<string>>(() => new Set());
  const [optimisticDismissedIds, setOptimisticDismissedIds] = useState<Set<string>>(() => new Set());
  const [followingStates, setFollowingStates] = useState<Record<string, boolean>>({});
  const [connectingUserIds, setConnectingUserIds] = useState<Record<string, boolean>>({});
  const [connectModalUser, setConnectModalUser] = useState<UserProfile | null>(null);
  const [disconnectModalUser, setDisconnectModalUser] = useState<UserProfile | null>(null);
  const [connectToast, setConnectToast] = useState<{
    message: string;
    userId?: string;
    variant: "connected" | "disconnected" | "error";
  } | null>(null);
  const connectToastTimerRef = useRef<number | null>(null);

  // Feed Filtering & Discovery states
  const [activeFeedTab, setActiveFeedTab] = useState<"all" | "match" | "top" | "recent">("all");
  const [shuffleKey, setShuffleKey] = useState<number>(0);

  // Live Swap Request Modal & Local State
  const [showPostRequestModal, setShowPostRequestModal] = useState(false);
  const [requestSeeking, setRequestSeeking] = useState("");
  const [requestOffering, setRequestOffering] = useState("");
  const [requestDuration, setRequestDuration] = useState<number>(30);
  const [requestNote, setRequestNote] = useState("");
  const [postRequestError, setPostRequestError] = useState<string | null>(null);
  const [userCreatedRequests, setUserCreatedRequests] = useState<CommunitySwapRequest[]>(() => {
    try {
      const saved = safeLocalStorage.getItem("swap_user_posted_requests");
      return saved ? JSON.parse(saved) : [];
    } catch (_) {
      return [];
    }
  });

  // Infinite scroll observer
  const observerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!hasMoreFeed) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          loadMoreFeed();
        }
      },
      { threshold: 0.3 }
    );

    const currentRef = observerRef.current;
    if (currentRef) {
      observer.observe(currentRef);
    }

    return () => {
      if (currentRef) {
        observer.unobserve(currentRef);
      }
    };
  }, [hasMoreFeed, loadMoreFeed]);

  const loading = loadingDiscovery && discoveryUsers.length === 0;

  // Unique notifications with guaranteed distinct ids and instant optimistic read/dismiss state
  const uniqueNotifications = useMemo(() => {
    const seen = new Set<string>();
    const list: Notification[] = [];
    (notifications || []).forEach((notif: any, idx: number) => {
      if (isExcludedFromActivityCenter(notif)) {
        return;
      }
      if (!ENABLE_SKILL_BATTLE) {
        const rawType = String(notif.type || notif.data?.type || "").toLowerCase();
        if (rawType.includes("battle") || Boolean(notif.battleId || notif.data?.battleId)) {
          return;
        }
      }
      const id = notif.id || `notif-${idx}`;
      if (!seen.has(id) && !optimisticDismissedIds.has(id)) {
        seen.add(id);
        const isRead = Boolean(notif.read) || optimisticReadIds.has(id);
        list.push({ ...notif, id, read: isRead });
      }
    });
    return list;
  }, [notifications, optimisticReadIds, optimisticDismissedIds]);

  const unreadCount = useMemo(() => {
    return (uniqueNotifications || []).filter((n) => !n.read).length;
  }, [uniqueNotifications]);

  const initialFeedRequestedForUidRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      discoveryUsers.length === 0 &&
      !discoveryError &&
      initialFeedRequestedForUidRef.current !== currentUserId
    ) {
      initialFeedRequestedForUidRef.current = currentUserId;
      void refreshFeed(false);
    }
  }, [refreshFeed, discoveryUsers.length, discoveryError, currentUserId]);

  const handleSkillClick = (skill: string) => {
    try {
      safeLocalStorage.setItem("swap_pending_search", skill);
    } catch (_) {
      // INTENTIONAL: Persisting pending search query in localStorage is optional navigation state.
    }
    onNavigateToTab("search");
  };

  useBackHandler(Boolean(connectModalUser), () => {
    setConnectModalUser(null);
  });
  useBackHandler(Boolean(disconnectModalUser), () => {
    setDisconnectModalUser(null);
  });
  useBackHandler(showPostRequestModal, () => {
    setShowPostRequestModal(false);
  });
  useBackHandler(showNotifications, () => {
    setShowNotifications(false);
  });

  useEffect(() => {
    setFollowingStates({});
  }, [currentUserProfile?.followingList]);

  useEffect(() => {
    return () => {
      if (connectToastTimerRef.current) {
        window.clearTimeout(connectToastTimerRef.current);
      }
    };
  }, []);

  const showTimedToast = (
    message: string,
    variant: "connected" | "disconnected" | "error",
    userId?: string
  ) => {
    if (connectToastTimerRef.current) {
      window.clearTimeout(connectToastTimerRef.current);
    }
    setConnectToast({ message, variant, userId });
    connectToastTimerRef.current = window.setTimeout(() => {
      setConnectToast(null);
    }, 3000);
  };

  const isUserConnected = (userId: string) =>
    followingStates[userId] !== undefined
      ? followingStates[userId]
      : (currentUserProfile?.followingList || []).includes(userId);

  const handleConnectButtonClick = (user: UserProfile, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!user?.uid || connectingUserIds[user.uid]) return;
    if (isUserConnected(user.uid)) {
      setDisconnectModalUser(user);
    } else {
      setConnectModalUser(user);
    }
  };

  const executeConnectionChange = async (user: UserProfile, action: "connect" | "disconnect") => {
    const userId = user.uid;
    if (!userId || connectingUserIds[userId]) return;

    const currentlyConnected = isUserConnected(userId);
    const shouldBeConnected = action === "connect";
    if (currentlyConnected === shouldBeConnected) {
      setConnectModalUser(null);
      setDisconnectModalUser(null);
      return;
    }

    setConnectingUserIds((prev) => ({ ...prev, [userId]: true }));
    setFollowingStates((prev) => ({ ...prev, [userId]: shouldBeConnected }));
    setConnectModalUser(null);
    setDisconnectModalUser(null);

    try {
      await toggleFollow(userId);
      const firstName = (user.fullName || "Member").trim().split(/\s+/)[0];
      if (action === "connect") {
        showTimedToast(`Connected with ${firstName}`, "connected", userId);
      } else {
        showTimedToast(`Removed connection with ${firstName}`, "disconnected");
      }
    } catch (err) {
      console.error("Connection update failed:", err);
      setFollowingStates((prev) => ({ ...prev, [userId]: currentlyConnected }));
      showTimedToast("Couldn't update connection. Please try again.", "error");
    } finally {
      setConnectingUserIds((prev) => {
        const next = { ...prev };
        delete next[userId];
        return next;
      });
    }
  };

  // 1. All other users (excluding self, filtering out non-displayable stubs, and deduplicating by unique uid)
  const otherUsers = useMemo(() => {
    const seen = new Set<string>();
    const list: UserProfile[] = [];
    (discoveryUsers || []).forEach((u, idx) => {
      if (!isDisplayableUserProfile(u)) return;
      const uid = u?.uid || `user-${idx}`;
      if (uid && uid !== currentUserId && !seen.has(uid)) {
        seen.add(uid);
        list.push({ ...u, uid });
      }
    });
    return list;
  }, [discoveryUsers, currentUserId]);

  // 2. Recommended Peers (Spotlight)
  const recommendedUsers = useMemo(() => {
    const myLearnSkills = (currentUserProfile?.skillsToLearn || []).map((s) => s.toLowerCase().trim());
    const matches = (otherUsers || []).filter((u) =>
      u.skillsToTeach?.some((s) => myLearnSkills.some((myS) => myS && s.toLowerCase().trim().includes(myS)))
    );
    const combined =
      matches.length > 0 ? [...matches, ...otherUsers.filter((u) => !matches.some((m) => m.uid === u.uid))] : otherUsers;
    const seen = new Set<string>();
    const uniqueList: UserProfile[] = [];
    combined.forEach((u) => {
      if (u.uid && !seen.has(u.uid)) {
        seen.add(u.uid);
        uniqueList.push(u);
      }
    });
    return uniqueList.slice(0, 4);
  }, [otherUsers, currentUserProfile]);

  const recommendedUserIds = useMemo(() => {
    return new Set(recommendedUsers.map((u) => u.uid));
  }, [recommendedUsers]);

  // 3. Community Directory Stream
  const endlessPeers = useMemo(() => {
    let pool = otherUsers;

    if (activeFeedTab === "match") {
      const me = currentUserProfile;
      const computeCompatibility = (u: UserProfile): number => {
        let score = 0;
        if (me) {
          const teachesWhatILearn = (u.skillsToTeach || []).some((s) =>
            (me.skillsToLearn || []).some((myS) => skillsFlexMatch(s, myS))
          );
          const learnsWhatITeach = (u.skillsToLearn || []).some((s) =>
            (me.skillsToTeach || []).some((myS) => skillsFlexMatch(s, myS))
          );
          if (teachesWhatILearn && learnsWhatITeach) score += 55;
          else if (teachesWhatILearn || learnsWhatITeach) score += 30;

          const sharedLang = (u.languages || []).some((l) =>
            (me.languages || []).some((myL) => skillsFlexMatch(l, myL))
          );
          if (sharedLang) score += 15;

          if (
            u.country &&
            me.country &&
            u.country.toLowerCase().trim() === me.country.toLowerCase().trim()
          ) {
            score += 10;
          }
          if (u.city && me.city && u.city.toLowerCase().trim() === me.city.toLowerCase().trim()) {
            score += 5;
          }
          if (
            u.availability &&
            me.availability &&
            u.availability.toLowerCase().trim() === me.availability.toLowerCase().trim()
          ) {
            score += 5;
          }
        }
        if (u.verified) score += 4;
        if ((u.reviewCount || 0) > 0 && (u.rating || 0) >= 4) score += 4;
        if ((u.sessionsCount || 0) > 0) score += Math.min(4, u.sessionsCount || 0);
        return score;
      };
      pool = [...pool].sort((a, b) => computeCompatibility(b) - computeCompatibility(a));
    } else if (activeFeedTab === "top") {
      pool = [...pool].sort((a, b) => {
        const scoreB =
          ((b.reviewCount || 0) > 0 ? (b.rating || 0) * 100 + (b.reviewCount || 0) * 5 : 0) +
          (b.sessionsCount || 0) * 2 +
          (b.verified ? 1.5 : 0) +
          (b.followersCount || 0) * 0.05;
        const scoreA =
          ((a.reviewCount || 0) > 0 ? (a.rating || 0) * 100 + (a.reviewCount || 0) * 5 : 0) +
          (a.sessionsCount || 0) * 2 +
          (a.verified ? 1.5 : 0) +
          (a.followersCount || 0) * 0.05;
        return scoreB - scoreA;
      });
    } else if (activeFeedTab === "recent") {
      pool = [...pool].sort((a, b) => {
        const msB = getHomeTimestampMs(b.createdAt) || getHomeTimestampMs((b as any).updatedAt);
        const msA = getHomeTimestampMs(a.createdAt) || getHomeTimestampMs((a as any).updatedAt);
        return msB - msA;
      });
    }

    if (shuffleKey > 0) {
      const shuffled = [...pool];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = (i * 7 + shuffleKey) % (i + 1);
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      return shuffled;
    }

    return pool;
  }, [otherUsers, activeFeedTab, shuffleKey, currentUserProfile]);

  const communitySwapRequests = useMemo(() => {
    return userCreatedRequests;
  }, [userCreatedRequests]);

  const handleCreateSwapRequest = (e: React.FormEvent) => {
    e.preventDefault();
    if (!requestSeeking.trim()) {
      setPostRequestError("Enter a skill you want to learn.");
      return;
    }
    if (!requestOffering.trim()) {
      setPostRequestError("Enter a skill you can teach in return.");
      return;
    }
    setPostRequestError(null);

    const newReq: CommunitySwapRequest = {
      id: `my-req-${Date.now()}`,
      userId: currentUserId,
      userName: currentUserProfile?.fullName || "You",
      userPhoto: currentUserProfile?.photoUrl || currentUserProfile?.photoURL,
      userLocation: currentUserProfile?.city || "",
      seekingSkill: requestSeeking.trim(),
      offeringSkill: requestOffering.trim(),
      duration: requestDuration,
      note:
        requestNote.trim() ||
        `Looking to learn ${requestSeeking.trim()} and happy to help with ${requestOffering.trim()}.`,
      timeAgo: "Just now",
      isCurrentUser: true,
    };

    const updated = [newReq, ...userCreatedRequests];
    setUserCreatedRequests(updated);
    try {
      safeLocalStorage.setItem("swap_user_posted_requests", JSON.stringify(updated));
    } catch (_) {
      // INTENTIONAL: Caching posted requests in localStorage is optional.
    }

    setRequestSeeking("");
    setRequestOffering("");
    setRequestNote("");
    setPostRequestError(null);
    setShowPostRequestModal(false);
  };

  const handleDeleteUserRequest = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const updated = userCreatedRequests.filter((r) => r.id !== id);
    setUserCreatedRequests(updated);
    try {
      safeLocalStorage.setItem("swap_user_posted_requests", JSON.stringify(updated));
    } catch (_) {
      // INTENTIONAL: Caching posted requests in localStorage is optional.
    }
  };

  const handleMarkIdsAsRead = async (ids: string[]) => {
    const validIds = ids.filter(Boolean);
    if (validIds.length === 0) return;

    setOptimisticReadIds((prev) => {
      const next = new Set(prev);
      validIds.forEach((id) => next.add(id));
      return next;
    });

    try {
      if (validIds.length === 1) {
        const notifDocRef = doc(db, "users", currentUserId, "notifications", validIds[0]);
        await updateDoc(notifDocRef, { read: true });
      } else {
        for (let i = 0; i < validIds.length; i += 450) {
          const batch = writeBatch(db);
          validIds.slice(i, i + 450).forEach((id) => {
            batch.update(doc(db, "users", currentUserId, "notifications", id), { read: true });
          });
          await batch.commit();
        }
      }
    } catch (err) {
      console.error("Error marking notification as read:", err);
    }
  };

  const handleMarkAllAsRead = async () => {
    const unreadIds = (uniqueNotifications || [])
      .filter((n) => !n.read && Boolean(n.id))
      .map((n) => n.id);
    await handleMarkIdsAsRead(unreadIds);
  };

  const handleClearNotifications = async (ids: string[], e: React.MouseEvent) => {
    e.stopPropagation();
    const validIds = ids.filter(Boolean);
    if (validIds.length === 0) return;

    setOptimisticDismissedIds((prev) => {
      const next = new Set(prev);
      validIds.forEach((id) => next.add(id));
      return next;
    });

    try {
      if (validIds.length === 1) {
        await deleteDoc(doc(db, "users", currentUserId, "notifications", validIds[0]));
      } else {
        for (let i = 0; i < validIds.length; i += 450) {
          const batch = writeBatch(db);
          validIds.slice(i, i + 450).forEach((id) => {
            batch.delete(doc(db, "users", currentUserId, "notifications", id));
          });
          await batch.commit();
        }
      }
    } catch (err) {
      console.error("Error clearing notification:", err);
    }
  };

  const handleNotificationClick = (notif: Notification, idsToMarkRead: string[]) => {
    const toMark = idsToMarkRead.length > 0 ? idsToMarkRead : !notif.read && notif.id ? [notif.id] : [];
    if (toMark.length > 0) {
      void handleMarkIdsAsRead(toMark);
    }
    setShowNotifications(false);

    const rawType = String(notif.type || notif.data?.type || "").toLowerCase().trim();
    const actorId = String(
      notif.senderId ||
        notif.callerId ||
        notif.fromUserId ||
        notif.data?.senderId ||
        notif.data?.callerId ||
        ""
    ).trim();
    const fallbackRefId = String(notif.referenceId || "").trim();
    const targetChatId = String(
      notif.chatId ||
        notif.conversationId ||
        notif.data?.chatId ||
        notif.data?.conversationId ||
        ""
    ).trim();
    const targetSessionId = String(
      notif.sessionId || notif.data?.sessionId || ""
    ).trim();

    const faceOffId = String(
      (notif as any).faceOffBattleId || notif.data?.faceOffBattleId || ""
    ).trim();
    const shouldOpenFaceOffComments = Boolean(
      rawType.includes("comment") ||
        rawType.includes("reply") ||
        (notif as any).openComments ||
        notif.data?.openComments ||
        (notif as any).commentId ||
        notif.data?.commentId
    );
    if (rawType === "faceoff" || rawType.startsWith("faceoff_") || Boolean(faceOffId)) {
      if (faceOffId) {
        try {
          safeLocalStorage.setItem("swap_pending_faceoff_id", faceOffId);
          if (shouldOpenFaceOffComments) {
            safeLocalStorage.setItem("swap_pending_faceoff_open_comments", "true");
          } else {
            safeLocalStorage.removeItem("swap_pending_faceoff_open_comments");
          }
          window.dispatchEvent(
            new CustomEvent("swapskill:open-faceoff", {
              detail: { battleId: faceOffId, openComments: shouldOpenFaceOffComments },
            })
          );
        } catch {
          // INTENTIONAL: Storing pending face-off deep link in localStorage is optional.
        }
      }
      onNavigateToTab("search");
    } else if (ENABLE_SKILL_BATTLE && (rawType.includes("battle") || Boolean(notif.battleId || notif.data?.battleId))) {
      const targetBattleId = String(notif.battleId || notif.data?.battleId || "").trim() || undefined;
      if (onOpenBattle) onOpenBattle(targetBattleId);
      else onNavigateToTab("battles");
    } else if (rawType.includes("battle") || Boolean(notif.battleId || notif.data?.battleId)) {
      if (actorId) onSelectUser(actorId);
    } else if (
      rawType === "chat" ||
      rawType === "message" ||
      rawType === "message_request" ||
      rawType === "chat_message" ||
      rawType === "note_reply" ||
      Boolean(targetChatId)
    ) {
      const resolvedChatId = targetChatId || fallbackRefId;
      if (resolvedChatId && onOpenChat) {
        onOpenChat(resolvedChatId);
      } else {
        onNavigateToTab("messages");
      }
    } else if (rawType.includes("booking") || rawType.includes("session") || Boolean(targetSessionId)) {
      onNavigateToTab("sessions");
    } else if (
      rawType === "follower" ||
      rawType === "follow_request" ||
      rawType === "connection" ||
      rawType === "connection_accepted"
    ) {
      if (actorId || fallbackRefId) onSelectUser(actorId || fallbackRefId);
    } else if (rawType === "review") {
      onNavigateToTab("profile");
    } else if (actorId || fallbackRefId) {
      onSelectUser(actorId || fallbackRefId);
    }
  };

  const handleInvite = async () => {
    const inviteUrl = window.location.href;
    const inviteText = "Connect with me on SwapSkill, the peer skill exchange network.";

    if (navigator.share) {
      try {
        await navigator.share({
          title: "SwapSkill - Skill Exchange",
          text: inviteText,
          url: inviteUrl,
        });
      } catch (e) {
        console.log("Share cancelled");
      }
    } else {
      try {
        await navigator.clipboard.writeText(`${inviteText}\n${inviteUrl}`);
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
      } catch (err) {
        console.error("Failed to copy", err);
      }
    }
  };

  const quickTopics = useMemo(() => {
    if (currentUserProfile?.skillsToLearn && currentUserProfile.skillsToLearn.length > 0) {
      return currentUserProfile.skillsToLearn;
    }
    return ["Python", "UI Design", "Spoken English", "React", "Public Speaking"];
  }, [currentUserProfile?.skillsToLearn]);

  return (
    <div className="flex flex-col min-h-full swapskill-ambient-canvas text-[#15202E] font-sans pb-32 relative w-full overflow-x-clip">
      {/* Crisp Translucent Top Bar */}
      <header
        className="border-b border-[#E2E8F0] bg-white/90 backdrop-blur-md sticky top-0 z-20 pt-safe"
        style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 0px)" }}
      >
        <div className="px-4 sm:px-6 lg:px-8 h-[56px] w-full flex justify-between items-center max-w-6xl mx-auto">
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="w-8 h-8 rounded-xl overflow-hidden bg-[#1B4370] border border-[#CBD5E1] shadow-[0_1px_2px_rgba(27,67,112,0.08)] shrink-0">
              <img src={logoImg} alt="SwapSkill" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
            </div>
            <span className="font-display font-bold text-[18.5px] tracking-[-0.024em] text-[#15202E] whitespace-nowrap">
              SwapSkill
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {ENABLE_SKILL_BATTLE && (
              <button
                id="home-skill-battles-btn"
                type="button"
                onClick={() => (onOpenBattle ? onOpenBattle() : onNavigateToTab("battles"))}
                className="ss-btn ss-btn-secondary ss-btn-sm sm:h-10 sm:px-3.5 text-[12.5px] whitespace-nowrap"
                aria-label="Open Skill Battles"
              >
                <Swords className="w-4 h-4 text-[#15202E]" strokeWidth={1.9} />
                <span>Battles</span>
              </button>
            )}

            <button
              id="home-notif-bell-btn"
              type="button"
              onClick={() => setShowNotifications(!showNotifications)}
              className="w-10 h-10 rounded-xl bg-white border border-[#E2E8F0] hover:border-[#CBD5E1] hover:bg-[#FFFFFF] shadow-[0_1px_2px_rgba(27,67,112,0.04)] flex items-center justify-center relative cursor-pointer transition-colors"
              aria-label="Notifications"
            >
              <Bell className="w-[18px] h-[18px] text-[#15202E]" strokeWidth={1.85} />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-[#1B4370] text-[#FFFFFF] text-[10px] font-bold tabular-nums flex items-center justify-center ring-2 ring-[#F7F9FC]">
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 px-4 sm:px-6 lg:px-8 pt-3.5 sm:pt-4 w-full max-w-6xl mx-auto">
        <LoadingTransition isLoading={loading} type="feed" count={4}>
          {discoveryUsers.length === 0 ? (
            discoveryError ? (
              <div className="flex flex-col items-center justify-center text-center py-24 px-4 max-w-sm mx-auto">
                <div className="w-14 h-14 rounded-2xl bg-[#FBF3F2] border border-[#EED6D5] flex items-center justify-center mb-4 shadow-2xs">
                  <AlertCircle className="w-6 h-6 text-[#B43C3A]" strokeWidth={1.8} />
                </div>

                <h3 className="font-display text-base font-semibold text-[#15202E] mb-1.5 tracking-tight">
                  Couldn&apos;t load community profiles
                </h3>
                <p className="text-[#526275] text-[13px] leading-relaxed mb-6">
                  {discoveryError}
                </p>

                <button
                  type="button"
                  onClick={() => refreshFeed(true)}
                  className="ss-btn ss-btn-primary ss-btn-lg"
                >
                  <RefreshCw className="w-4 h-4 text-white" />
                  <span>Try again</span>
                </button>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center text-center py-24 px-4 max-w-sm mx-auto">
                <div className="w-14 h-14 rounded-2xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center mb-4 shadow-2xs">
                  <Share2 className="w-6 h-6 text-[#15202E]" strokeWidth={1.8} />
                </div>

                <h3 className="font-display text-base font-semibold text-[#15202E] mb-1.5 tracking-tight">
                  No people nearby yet
                </h3>
                <p className="text-[#526275] text-[13px] leading-relaxed mb-6">
                  Invite friends or classmates to start exchanging skills together.
                </p>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => refreshFeed(true)}
                    className="ss-btn ss-btn-secondary ss-btn-lg"
                  >
                    <RefreshCw className="w-4 h-4 text-[#526275]" />
                    <span>Refresh</span>
                  </button>

                  <button
                    id="invite-friends-btn"
                    type="button"
                    onClick={handleInvite}
                    className="ss-btn ss-btn-primary ss-btn-lg"
                  >
                    {copied ? (
                      <>
                        <Check className="w-4 h-4 text-white" />
                        <span>Link copied</span>
                      </>
                    ) : (
                      <>
                        <Share2 className="w-4 h-4 text-white" />
                        <span>Invite friends</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )
          ) : (
            <div className="flex flex-col gap-5 pb-8 w-full">
              {/* Elegant Search Bar */}
              <div className="w-full">
                <button
                  id="home-search-promo"
                  type="button"
                  onClick={() => onNavigateToTab("search")}
                  className="w-full h-11.5 pl-4 pr-2 rounded-2xl bg-white border border-[#DCE5F0] hover:border-[#C5D3E4] hover:shadow-[0_4px_14px_-6px_rgba(27,67,112,0.1)] active:scale-[0.996] flex items-center justify-between gap-3 transition-all duration-150 cursor-pointer text-left shadow-[0_2px_8px_-4px_rgba(27,67,112,0.05)]"
                >
                  <span className="flex items-center gap-3 min-w-0 flex-1">
                    <Search className="w-[17px] h-[17px] text-[#526275] shrink-0" strokeWidth={1.9} />
                    <span className="text-[14px] text-[#7B8A9C] font-normal truncate">
                      Search skills, people, or cities...
                    </span>
                  </span>
                  <span className="w-8 h-8 rounded-xl bg-[#F4F7FB] border border-[#E2E8F0] text-[#15202E] flex items-center justify-center shrink-0">
                    <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.9} />
                  </span>
                </button>
              </div>

              {/* Competitive Skill Battles Arena Entry Card — Sophisticated Deep Navy Anchor */}
              {ENABLE_SKILL_BATTLE && (
                <div className="rounded-3xl bg-[#1B4370] border border-[#1B4370] px-5 py-4 flex items-center justify-between gap-3.5 shadow-[0_10px_28px_-14px_rgba(27,67,112,0.34)] text-[#FFFFFF]">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-10 h-10 rounded-2xl bg-white/12 border border-white/15 flex items-center justify-center text-[#FFFFFF] shrink-0">
                      <Swords className="w-4.5 h-4.5" strokeWidth={1.9} />
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-display text-[15px] font-semibold tracking-[-0.015em] truncate text-white">
                        Skill Battle Arena
                      </h3>
                      <p className="text-[12.5px] text-[#D7E2EF] truncate mt-0.5">
                        Live 1v1 duels, verified judges, Battle XP &amp; leaderboards
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => (onOpenBattle ? onOpenBattle() : onNavigateToTab("battles"))}
                    className="ss-btn ss-btn-secondary ss-btn-sm px-4 shrink-0 border-transparent font-semibold"
                  >
                    Enter Arena
                  </button>
                </div>
              )}

              {/* Primary Discovery Grid: Main Feed Left, Sidebar Right on Desktop */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                <div className="lg:col-span-8 flex flex-col gap-5 min-w-0">
                  {/* SECTION 1: Suggested for you Carousel (Clean Mobile Scroll with Proper Margin, Balanced 2-Col Grid on Tablet/Desktop) */}
                  <section aria-label="Suggested matches" className="flex flex-col gap-3.5">
                    <div className="flex items-center justify-between">
                      <h2 className="type-section text-[#15202E] editorial-heading">
                        Suggested for you
                      </h2>
                      <button
                        type="button"
                        onClick={() => onNavigateToTab("search")}
                        className="ss-btn ss-btn-tertiary ss-btn-sm -mr-2 text-[#15202E] hover:text-[#15202E]"
                      >
                        <span>See all</span>
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="-mx-4 px-4 py-1.5 -my-1.5 sm:mx-0 sm:px-0 overflow-x-auto no-scrollbar snap-x snap-mandatory scroll-px-4 touch-auto sm:overflow-visible">
                      <div className="flex sm:grid sm:grid-cols-2 gap-3.5 w-max sm:w-full pr-4 sm:pr-0">
                        {recommendedUsers.map((user, uIdx) => {
                          const followingList = currentUserProfile?.followingList || [];
                          const isFollowing =
                            followingStates[user.uid] !== undefined
                              ? followingStates[user.uid]
                              : followingList.includes(user.uid);

                          const primaryTeach = user.skillsToTeach?.[0];
                          const teachLevel = primaryTeach ? user.skillProficiencies?.[primaryTeach] : undefined;
                          const extraTeachCount = Math.max(0, (user.skillsToTeach?.length || 0) - 1);

                          const primaryLearn = user.skillsToLearn?.[0];
                          const learnLevel = primaryLearn ? (user as any).learnSkillLevels?.[primaryLearn] : undefined;
                          const extraLearnCount = Math.max(0, (user.skillsToLearn?.length || 0) - 1);

                          const hasRealRating = Boolean(
                            user.reviewCount && user.reviewCount > 0 && user.rating && user.rating > 0
                          );
                          const locationOrHandle = user.city || (user.username ? `@${user.username}` : "");

                          const cardDisplayName = resolveCleanDisplayName(user, "SwapSkill Member");

                          return (
                            <article
                              key={user.uid ? `rec-user-${user.uid}` : `rec-user-idx-${uIdx}`}
                              onClick={() => onSelectUser(user.uid)}
                              className="w-[calc(100vw-2.25rem)] max-w-[368px] sm:w-auto sm:max-w-none shrink-0 snap-start bg-white rounded-3xl border border-[#E3E9F2] hover:border-[#C9D6E6] hover:shadow-[0_14px_30px_-14px_rgba(27,67,112,0.12)] p-5 flex flex-col justify-between gap-3.5 transition-all duration-150 cursor-pointer shadow-[0_2px_10px_-4px_rgba(27,67,112,0.05)] group"
                            >
                              {/* Identity Row */}
                              <div className="flex items-center gap-3.5 min-w-0">
                                <UserAvatar
                                  user={user}
                                  userId={user.uid}
                                  name={cardDisplayName}
                                  className="w-13 h-13 ring-1 ring-[#E2E8F0] border border-[#F7F9FC] shrink-0"
                                />

                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <h3 className="type-card-title text-[#15202E] group-hover:text-[#1B4370] transition-colors truncate">
                                      {cardDisplayName}
                                    </h3>
                                    {user.verified && (
                                      <BadgeCheck className="w-4 h-4 text-[#1B4370] shrink-0" />
                                    )}
                                  </div>

                                  <div className="flex items-center gap-1.5 text-[12.5px] text-[#526275] mt-0.5 truncate tabular-nums">
                                    {locationOrHandle && <span className="truncate">{locationOrHandle}</span>}
                                    {hasRealRating && (
                                      <>
                                        {locationOrHandle && <span aria-hidden="true">·</span>}
                                        <span className="inline-flex items-center gap-1 text-[#15202E] font-medium shrink-0">
                                          <Star className="w-3 h-3 fill-[#A88348] stroke-[#A88348]" />
                                          {user.rating!.toFixed(1)}
                                          <span className="text-[#526275] font-normal">({user.reviewCount})</span>
                                        </span>
                                      </>
                                    )}
                                    {!hasRealRating && user.sessionsCount && user.sessionsCount > 0 ? (
                                      <>
                                        {locationOrHandle && <span aria-hidden="true">·</span>}
                                        <span className="shrink-0">
                                          {user.sessionsCount} {user.sessionsCount === 1 ? "swap" : "swaps"}
                                        </span>
                                      </>
                                    ) : null}
                                  </div>
                                </div>
                              </div>

                              {/* Clean Hairline Skill Exchange Rows */}
                              {(primaryTeach || primaryLearn) && (
                                <div className="border-t border-[#EAEFF6] pt-3 space-y-1.5">
                                  {primaryTeach && (
                                    <div className="flex items-baseline justify-between gap-3 text-[13px]">
                                      <span className="text-[#7B8A9C] font-medium shrink-0">Teaches</span>
                                      <span className="font-semibold text-[#15202E] truncate text-right">
                                        {primaryTeach}
                                        {extraTeachCount > 0 && (
                                          <span className="text-[#526275] font-medium"> +{extraTeachCount}</span>
                                        )}
                                        {teachLevel && (
                                          <span className="text-[#7B8A9C] font-normal"> · {teachLevel}</span>
                                        )}
                                      </span>
                                    </div>
                                  )}
                                  {primaryLearn && (
                                    <div className="flex items-baseline justify-between gap-3 text-[13px]">
                                      <span className="text-[#7B8A9C] font-medium shrink-0">Learns</span>
                                      <span className="font-medium text-[#15202E] truncate text-right">
                                        {primaryLearn}
                                        {extraLearnCount > 0 && (
                                          <span className="text-[#526275] font-normal"> +{extraLearnCount}</span>
                                        )}
                                        {learnLevel && learnLevel !== "Any Level" && (
                                          <span className="text-[#7B8A9C] font-normal"> · {learnLevel}</span>
                                        )}
                                      </span>
                                    </div>
                                  )}
                                </div>
                              )}

                              {/* Bio snippet if present */}
                              {user.bio && (
                                <p className="text-[13px] text-[#526275] line-clamp-2 leading-[1.52] tracking-[-0.006em]">
                                  {user.bio}
                                </p>
                              )}

                              {/* Action Footer */}
                              <div className="flex items-center gap-2 pt-0.5 mt-auto">
                                <button
                                  id={`connect-btn-${user.uid}`}
                                  type="button"
                                  disabled={Boolean(connectingUserIds[user.uid])}
                                  onClick={(e) => handleConnectButtonClick(user, e)}
                                  className={`ss-btn h-10 px-4 flex-1 text-[13px] disabled:opacity-60 disabled:cursor-not-allowed ${
                                    isFollowing ? "glass-connected-btn" : "glass-connect-btn"
                                  }`}
                                >
                                  {connectingUserIds[user.uid] ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin text-current" />
                                  ) : isFollowing ? (
                                    <>
                                      <UserCheck className="w-3.5 h-3.5 text-[#15202E]" strokeWidth={2.1} />
                                      <span>Connected</span>
                                    </>
                                  ) : (
                                    <>
                                      <UserPlus className="w-3.5 h-3.5 text-current" strokeWidth={2.1} />
                                      <span>Connect</span>
                                    </>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSelectUser(user.uid);
                                  }}
                                  className="ss-btn ss-btn-secondary h-10 px-3.5 text-[13px] shrink-0"
                                >
                                  Profile
                                </button>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  </section>

                  {/* SECTION 2: Swap Requests (Clean Ivory Architectural Banner or Request Cards) */}
                  <section aria-label="Swap requests" className="flex flex-col gap-3.5">
                    {communitySwapRequests.length > 0 ? (
                      <>
                        <div className="flex items-center justify-between gap-2">
                          <h2 className="type-section text-[#15202E] editorial-heading">
                            Your swap requests
                          </h2>
                          <button
                            type="button"
                            onClick={() => {
                              setPostRequestError(null);
                              setShowPostRequestModal(true);
                            }}
                            className="ss-btn ss-btn-primary ss-btn-sm shrink-0"
                          >
                            <Plus className="w-3.5 h-3.5 text-white" strokeWidth={2.2} />
                            <span>New request</span>
                          </button>
                        </div>

                        <div className="-mx-4 px-4 py-2 -my-2 sm:mx-0 sm:px-0 overflow-x-auto no-scrollbar touch-auto">
                          <div className="flex items-stretch gap-3.5 w-max pr-4 sm:pr-0">
                            {communitySwapRequests.map((req) => (
                              <div
                                key={req.id}
                                onClick={() => {
                                  if (!req.isCurrentUser) onSelectUser(req.userId);
                                }}
                                className="w-[286px] sm:w-[308px] rounded-3xl p-4.5 bg-white border border-[#E3E9F2] hover:border-[#C9D6E6] flex flex-col justify-between gap-3.5 cursor-pointer relative shrink-0 shadow-[0_2px_10px_-4px_rgba(27,67,112,0.05)] transition"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    <UserAvatar
                                      userId={req.userId}
                                      src={req.userPhoto}
                                      name={req.userName}
                                      className="w-9 h-9 border border-[#E2E8F0] shrink-0"
                                    />
                                    <div className="min-w-0">
                                      <span className="font-semibold text-[13.5px] text-[#15202E] block truncate">
                                        {req.userName}
                                      </span>
                                      <div className="flex items-center gap-1.5 text-[11.5px] text-[#526275] tabular-nums">
                                        {req.userLocation && <span>{req.userLocation}</span>}
                                        {req.userLocation && <span aria-hidden="true">·</span>}
                                        <span className="inline-flex items-center gap-1">
                                          <Clock className="w-3 h-3 text-[#7B8A9C]" /> {req.duration}m
                                        </span>
                                      </div>
                                    </div>
                                  </div>

                                  {req.isCurrentUser && (
                                    <button
                                      type="button"
                                      onClick={(e) => handleDeleteUserRequest(req.id, e)}
                                      className="w-9 h-9 rounded-full hover:bg-[#FBF3F2] text-[#526275] hover:text-[#B43C3A] flex items-center justify-center transition cursor-pointer shrink-0"
                                      title="Delete request"
                                    >
                                      <X className="w-4 h-4" />
                                    </button>
                                  )}
                                </div>

                                <div className="border-t border-[#EAEFF6] pt-2.5 space-y-1.5 text-[12.5px]">
                                  <div className="flex items-baseline justify-between gap-3">
                                    <span className="text-[#7B8A9C] font-medium shrink-0">Learning</span>
                                    <span className="font-semibold text-[#15202E] truncate text-right">
                                      {req.seekingSkill}
                                    </span>
                                  </div>
                                  <div className="flex items-baseline justify-between gap-3">
                                    <span className="text-[#7B8A9C] font-medium shrink-0">Teaching</span>
                                    <span className="font-medium text-[#15202E] truncate text-right">
                                      {req.offeringSkill}
                                    </span>
                                  </div>
                                </div>

                                <p className="text-[12.5px] text-[#526275] line-clamp-2 leading-relaxed">
                                  {req.note}
                                </p>

                                <div className="flex items-center justify-between text-[11.5px] text-[#526275] pt-2 border-t border-[#E2E8F0]">
                                  <span>{req.timeAgo}</span>
                                  {!req.isCurrentUser ? (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onSelectUser(req.userId);
                                      }}
                                      className="ss-btn ss-btn-secondary ss-btn-sm h-8 min-h-[32px] px-2.5 text-[11.5px]"
                                    >
                                      Propose swap
                                    </button>
                                  ) : (
                                    <span className="text-[#15202E] font-semibold">Posted</span>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      </>
                    ) : (
                      <div className="rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] px-5 py-4 flex items-center justify-between gap-3.5 shadow-[0_1px_3px_rgba(27,67,112,0.03)]">
                        <div className="flex items-center gap-3.5 min-w-0">
                          <div className="w-10 h-10 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center text-[#15202E] shrink-0">
                            <Repeat className="w-4 h-4" strokeWidth={1.9} />
                          </div>
                          <div className="min-w-0">
                            <h3 className="font-display text-[14.5px] font-semibold text-[#15202E] truncate tracking-[-0.01em]">
                              Looking for a skill swap?
                            </h3>
                            <p className="text-[12.5px] text-[#526275] truncate mt-0.5">
                              Post what you want to learn &amp; teach
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setPostRequestError(null);
                            setShowPostRequestModal(true);
                          }}
                          className="ss-btn ss-btn-primary ss-btn-sm px-3.5 shrink-0"
                        >
                          <Plus className="w-3.5 h-3.5 text-white" strokeWidth={2.2} />
                          <span>Post</span>
                        </button>
                      </div>
                    )}
                  </section>

                  {/* SECTION 3: Community Feed */}
                  <section aria-label="Community directory" className="flex flex-col gap-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-baseline gap-2.5">
                        <h2 className="type-section text-[#15202E] editorial-heading">
                          Community
                        </h2>
                        <span className="text-[12.5px] font-medium text-[#526275] tabular-nums">
                          {endlessPeers.length} {endlessPeers.length === 1 ? "person" : "people"}
                        </span>
                      </div>

                      {/* Warm Stone Segmented Filter Control */}
                      <div className="flex items-center gap-1 p-1 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] w-full sm:w-auto">
                        {(
                          [
                            { id: "all", label: "All" },
                            { id: "match", label: "Best match" },
                            { id: "top", label: "Top rated" },
                            { id: "recent", label: "Newest" },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setActiveFeedTab(tab.id)}
                            className={`flex-1 sm:flex-initial min-h-[36px] px-3.5 rounded-lg text-[12.5px] whitespace-nowrap transition cursor-pointer ${
                              activeFeedTab === tab.id
                                ? "bg-white text-[#15202E] border border-[#E2E8F0] font-semibold shadow-[0_1px_2px_rgba(27,67,112,0.06)]"
                                : "text-[#526275] font-medium hover:text-[#15202E] border border-transparent"
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Clean Editorial Community Cards */}
                    <div className="bg-white rounded-3xl border border-[#E3E9F2] divide-y divide-[#EAEFF6] overflow-hidden shadow-[0_2px_10px_-4px_rgba(27,67,112,0.05)]">
                      {endlessPeers.map((user, idx) => {
                        const followingList = currentUserProfile?.followingList || [];
                        const isFollowing =
                          followingStates[user.uid] !== undefined
                            ? followingStates[user.uid]
                            : followingList.includes(user.uid);

                        const teaches = user.skillsToTeach || [];
                        const learns = user.skillsToLearn || [];
                        const hasRealRating = Boolean(
                          user.reviewCount && user.reviewCount > 0 && user.rating && user.rating > 0
                        );
                        const metaParts: string[] = [];
                        if (user.city) metaParts.push(user.city);
                        else if (user.username) metaParts.push(`@${user.username}`);
                        if (hasRealRating) metaParts.push(`★ ${user.rating!.toFixed(1)} (${user.reviewCount})`);
                        else if (user.sessionsCount && user.sessionsCount > 0) {
                          metaParts.push(`${user.sessionsCount} ${user.sessionsCount === 1 ? "swap" : "swaps"}`);
                        }

                        const peerDisplayName = resolveCleanDisplayName(user, "SwapSkill Member");

                        return (
                          <div
                            key={`endless-${user.uid}-${idx}`}
                            onClick={() => onSelectUser(user.uid)}
                            className="p-4 sm:p-5 hover:bg-[#FAFBFD] active:bg-[#F4F7FB] transition-colors cursor-pointer flex flex-col gap-2.5"
                          >
                            {/* Top Row */}
                            <div className="flex items-center justify-between gap-3">
                              <div className="flex items-center gap-3 min-w-0">
                                <UserAvatar
                                  user={user}
                                  userId={user.uid}
                                  name={peerDisplayName}
                                  className="w-11 h-11 ring-1 ring-[#E2E8F0] border border-[#F7F9FC] shrink-0"
                                />

                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <h3 className="type-card-title text-[#15202E] truncate">
                                      {peerDisplayName}
                                    </h3>
                                    {user.verified && (
                                      <BadgeCheck className="w-4 h-4 text-[#1B4370] shrink-0" />
                                    )}
                                  </div>
                                  {metaParts.length > 0 && (
                                    <p className="text-[12.5px] text-[#526275] truncate mt-0.5 tabular-nums">
                                      {metaParts.join(" · ")}
                                    </p>
                                  )}
                                </div>
                              </div>

                              <button
                                id={`community-connect-btn-${user.uid}`}
                                type="button"
                                disabled={Boolean(connectingUserIds[user.uid])}
                                onClick={(e) => handleConnectButtonClick(user, e)}
                                className={`ss-btn ss-btn-sm min-w-[104px] px-3.5 shrink-0 disabled:opacity-60 disabled:cursor-not-allowed ${
                                  isFollowing ? "glass-connected-btn" : "glass-connect-btn"
                                }`}
                              >
                                {connectingUserIds[user.uid] ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-current" />
                                ) : isFollowing ? (
                                  <>
                                    <UserCheck className="w-3.5 h-3.5 text-[#15202E]" strokeWidth={2.1} />
                                    <span>Connected</span>
                                  </>
                                ) : (
                                  <>
                                    <UserPlus className="w-3.5 h-3.5 text-current" strokeWidth={2.1} />
                                    <span>Connect</span>
                                  </>
                                )}
                              </button>
                            </div>

                            {/* Bio */}
                            {user.bio && (
                              <p className="text-[13px] text-[#526275] line-clamp-2 leading-relaxed pl-14">
                                {user.bio}
                              </p>
                            )}

                            {/* Clean Hairline Skill Exchange Lines */}
                            {(teaches.length > 0 || learns.length > 0) && (
                              <div className="pl-14 flex flex-col gap-1 text-[12.5px]">
                                {teaches.length > 0 && (
                                  <div className="flex items-baseline gap-2 min-w-0">
                                    <span className="text-[#7B8A9C] font-medium shrink-0">Teaches</span>
                                    <span className="font-semibold text-[#15202E] truncate">
                                      {teaches.slice(0, 2).join(", ")}
                                      {teaches.length > 2 ? ` +${teaches.length - 2}` : ""}
                                    </span>
                                  </div>
                                )}
                                {learns.length > 0 && (
                                  <div className="flex items-baseline gap-2 min-w-0">
                                    <span className="text-[#7B8A9C] font-medium shrink-0">Learns</span>
                                    <span className="text-[#15202E] font-medium truncate">
                                      {learns.slice(0, 2).join(", ")}
                                      {learns.length > 2 ? ` +${learns.length - 2}` : ""}
                                    </span>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {/* Footer Actions & Pagination Loader */}
                    <div className="flex flex-col items-center justify-center gap-3 py-4">
                      {hasMoreFeed && (
                        <div ref={observerRef} className="flex items-center justify-center py-3 gap-2 text-[#526275]">
                          <Loader2 className="w-4 h-4 animate-spin text-[#15202E]" />
                          <span className="text-[12.5px]">Loading more people...</span>
                        </div>
                      )}

                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => setShuffleKey((prev) => prev + 1)}
                          className="ss-btn ss-btn-secondary ss-btn-md"
                        >
                          <RefreshCw className="w-3.5 h-3.5 text-[#526275]" />
                          <span>Shuffle feed</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onNavigateToTab("search")}
                          className="ss-btn ss-btn-primary ss-btn-md"
                        >
                          <span>Browse all</span>
                          <ChevronRight className="w-3.5 h-3.5 text-white" />
                        </button>
                      </div>
                    </div>
                  </section>
                </div>

                {/* Desktop Complementary Sidebar */}
                <aside className="hidden lg:flex lg:col-span-4 flex-col gap-5 sticky top-20">
                  <div className="bg-white border border-[#E2E8F0] rounded-2xl p-5 flex flex-col gap-3.5 shadow-[0_1px_3px_rgba(27,67,112,0.03),0_8px_22px_-10px_rgba(27,67,112,0.05)]">
                    <h3 className="font-display text-[15px] font-semibold text-[#15202E] tracking-[-0.015em]">
                      Topics you follow
                    </h3>
                    <div className="flex flex-wrap gap-2">
                      {quickTopics.map((skill, sIdx) => (
                        <button
                          key={`learn-path-${skill}-${sIdx}`}
                          type="button"
                          onClick={() => handleSkillClick(skill)}
                          className="px-3 py-1.5 bg-[#EBF1F8] hover:bg-[#1B4370] hover:text-white border border-[#E2E8F0] hover:border-[#1B4370] text-[12.5px] font-medium text-[#15202E] rounded-lg transition-colors cursor-pointer"
                        >
                          {skill}
                        </button>
                      ))}
                    </div>
                  </div>

                  {otherUsers.filter((u) => !recommendedUserIds.has(u.uid)).length > 0 && (
                    <div className="bg-white border border-[#E2E8F0] rounded-2xl p-5 flex flex-col gap-4 shadow-[0_1px_3px_rgba(27,67,112,0.03),0_8px_22px_-10px_rgba(27,67,112,0.05)]">
                      <div className="flex items-center justify-between">
                        <h3 className="font-display text-[15px] font-semibold text-[#15202E] tracking-[-0.015em]">
                          More people
                        </h3>
                        <button
                          type="button"
                          onClick={() => onNavigateToTab("search")}
                          className="ss-btn ss-btn-tertiary ss-btn-sm -mr-2 text-[12px] text-[#15202E] hover:text-[#15202E]"
                        >
                          View all
                        </button>
                      </div>

                      <div className="flex flex-col gap-3.5">
                        {otherUsers
                          .filter((u) => !recommendedUserIds.has(u.uid))
                          .slice(0, 4)
                          .map((user, pIdx) => {
                            const followingList = currentUserProfile?.followingList || [];
                            const isFollowing =
                              followingStates[user.uid] !== undefined
                                ? followingStates[user.uid]
                                : followingList.includes(user.uid);

                            return (
                              <div
                                key={user.uid ? `peer-user-${user.uid}` : `peer-user-idx-${pIdx}`}
                                onClick={() => onSelectUser(user.uid)}
                                className="flex items-center justify-between gap-3 cursor-pointer group"
                              >
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <UserAvatar
                                    user={user}
                                    userId={user.uid}
                                    name={user.fullName}
                                    className="w-9 h-9 border border-[#E2E8F0] shrink-0"
                                  />
                                  <div className="min-w-0">
                                    <span className="font-semibold text-[13px] text-[#15202E] group-hover:text-[#15202E] transition-colors block truncate">
                                      {user.fullName}
                                    </span>
                                    <span className="text-[11.5px] text-[#526275] block truncate">
                                      {user.skillsToTeach?.[0] || user.city || "Member"}
                                    </span>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  disabled={Boolean(connectingUserIds[user.uid])}
                                  onClick={(e) => handleConnectButtonClick(user, e)}
                                  className={`ss-btn ss-btn-sm min-w-[96px] px-3 text-[12px] shrink-0 disabled:opacity-60 disabled:cursor-not-allowed ${
                                    isFollowing ? "glass-connected-btn" : "glass-connect-btn"
                                  }`}
                                >
                                  {connectingUserIds[user.uid] ? (
                                    <Loader2 className="w-3 h-3 animate-spin text-current" />
                                  ) : isFollowing ? (
                                    <>
                                      <UserCheck className="w-3 h-3 text-[#15202E]" strokeWidth={2.1} />
                                      <span>Connected</span>
                                    </>
                                  ) : (
                                    <>
                                      <UserPlus className="w-3 h-3 text-current" strokeWidth={2.1} />
                                      <span>Connect</span>
                                    </>
                                  )}
                                </button>
                              </div>
                            );
                          })}
                      </div>
                    </div>
                  )}
                </aside>
              </div>
            </div>
          )}
        </LoadingTransition>
      </main>

      {/* POST COMMUNITY SWAP REQUEST MODAL */}
      {showPostRequestModal && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => {
            setPostRequestError(null);
            setShowPostRequestModal(false);
          }}
          className="fixed inset-0 z-50 bg-[#1B4370]/45 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in font-sans"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl flex flex-col gap-5 relative"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-[17px] font-semibold text-[#15202E] tracking-tight">Post a swap request</h3>
                <p className="text-[12.5px] text-[#526275] mt-0.5 leading-snug">
                  Share what you want to learn and what you can teach in return.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => {
                  setPostRequestError(null);
                  setShowPostRequestModal(false);
                }}
                className="ss-btn ss-btn-tertiary ss-btn-icon shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {postRequestError && (
              <div className="px-3.5 py-2.5 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] text-[#A33634] text-[12.5px] font-medium">
                {postRequestError}
              </div>
            )}

            <form noValidate onSubmit={handleCreateSwapRequest} className="flex flex-col gap-4">
              <div>
                <label className="text-[12.5px] font-semibold text-[#15202E] mb-1.5 block">
                  Skill you want to learn
                </label>
                <input
                  type="text"
                  placeholder="e.g. Spoken English, Python, Figma"
                  value={requestSeeking}
                  onChange={(e) => {
                    setRequestSeeking(e.target.value);
                    if (postRequestError) setPostRequestError(null);
                  }}
                  className={`w-full h-11 px-3.5 rounded-xl border bg-[#EBF1F8] text-[14px] text-[#15202E] placeholder:text-[#7B8A9C] focus:bg-white outline-none transition ${
                    postRequestError && !requestSeeking.trim()
                      ? "border-[#D17B79] focus:border-[#B43C3A]"
                      : "border-[#CBD5E1] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10"
                  }`}
                />
              </div>

              <div>
                <label className="text-[12.5px] font-semibold text-[#15202E] mb-1.5 block">
                  Skill you can teach
                </label>
                <input
                  type="text"
                  placeholder="e.g. Hindi, React, Resume review"
                  value={requestOffering}
                  onChange={(e) => {
                    setRequestOffering(e.target.value);
                    if (postRequestError) setPostRequestError(null);
                  }}
                  className={`w-full h-11 px-3.5 rounded-xl border bg-[#EBF1F8] text-[14px] text-[#15202E] placeholder:text-[#7B8A9C] focus:bg-white outline-none transition ${
                    postRequestError && !requestOffering.trim()
                      ? "border-[#D17B79] focus:border-[#B43C3A]"
                      : "border-[#CBD5E1] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10"
                  }`}
                />
              </div>

              <div>
                <label className="text-[12.5px] font-semibold text-[#15202E] mb-1.5 block">
                  Session duration
                </label>
                <div className="grid grid-cols-4 gap-2">
                  {[15, 30, 45, 60].map((mins) => {
                    const selected = requestDuration === mins;
                    return (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => setRequestDuration(mins)}
                        className={`h-10 rounded-xl border text-[13px] font-semibold transition active:scale-[0.98] cursor-pointer tabular-nums ${
                          selected
                            ? "bg-[#1B4370] border-[#1B4370] text-white shadow-xs"
                            : "bg-[#F7F9FC] border-[#E2E8F0] text-[#526275] hover:bg-[#EBF1F8] hover:text-[#15202E]"
                        }`}
                      >
                        {mins}m
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="text-[12.5px] font-semibold text-[#15202E] mb-1.5 block">
                  Note (optional)
                </label>
                <textarea
                  rows={2}
                  placeholder="Briefly describe what you'd like to cover..."
                  value={requestNote}
                  onChange={(e) => setRequestNote(e.target.value)}
                  className="w-full p-3.5 rounded-xl border border-[#CBD5E1] bg-[#EBF1F8] focus:bg-white text-[13px] text-[#15202E] placeholder:text-[#7B8A9C] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 outline-none transition resize-none leading-relaxed"
                />
              </div>

              <div className="pt-1 flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setPostRequestError(null);
                    setShowPostRequestModal(false);
                  }}
                  className="flex-1 ss-btn ss-btn-secondary ss-btn-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-[1.5] ss-btn ss-btn-primary ss-btn-lg"
                >
                  <Send className="w-3.5 h-3.5 text-white" />
                  <span>Publish</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Notifications Drawer */}
      <NotificationsDrawer
        isOpen={showNotifications}
        notifications={uniqueNotifications}
        profilesCache={profilesCache}
        loading={loading}
        unreadCount={unreadCount}
        onClose={() => setShowNotifications(false)}
        onSelectNotification={handleNotificationClick}
        onDismissNotification={handleClearNotifications}
        onMarkAllAsRead={handleMarkAllAsRead}
      />
      {/* Connect Confirmation Sheet */}
      {connectModalUser && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="connect-modal-title"
          onClick={() => setConnectModalUser(null)}
          className="fixed inset-0 z-50 bg-[#1B4370]/45 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4 animate-fade-in font-sans"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-[410px] rounded-t-3xl sm:rounded-2xl bg-white border-t sm:border border-[#E2E8F0] p-5 pb-7 sm:pb-5 shadow-2xl flex flex-col gap-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <UserAvatar
                  user={connectModalUser}
                  userId={connectModalUser.uid}
                  name={connectModalUser.fullName}
                  className="w-12 h-12 border border-[#E2E8F0] shrink-0"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <h3
                      id="connect-modal-title"
                      className="font-display text-[15.5px] font-semibold text-[#15202E] truncate"
                    >
                      Connect with {connectModalUser.fullName}
                    </h3>
                    {connectModalUser.verified && (
                      <BadgeCheck className="w-4 h-4 text-[#15202E] shrink-0" />
                    )}
                  </div>
                  <p className="text-[12px] text-[#526275] truncate mt-0.5 tabular-nums">
                    {[
                      connectModalUser.city || (connectModalUser.username ? `@${connectModalUser.username}` : ""),
                      connectModalUser.reviewCount && connectModalUser.reviewCount > 0 && connectModalUser.rating
                        ? `★ ${connectModalUser.rating.toFixed(1)} (${connectModalUser.reviewCount})`
                        : connectModalUser.sessionsCount && connectModalUser.sessionsCount > 0
                        ? `${connectModalUser.sessionsCount} ${connectModalUser.sessionsCount === 1 ? "swap" : "swaps"}`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setConnectModalUser(null)}
                aria-label="Close"
                className="ss-btn ss-btn-tertiary ss-btn-icon shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {((connectModalUser.skillsToTeach || []).length > 0 ||
              (connectModalUser.skillsToLearn || []).length > 0) && (
              <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2.5">
                <div className="min-w-0 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] p-2.5">
                  <span className="block text-[11px] font-medium text-[#15202E]">
                    Offers to teach
                  </span>
                  <p className="text-[13px] font-semibold text-[#15202E] truncate mt-0.5">
                    {connectModalUser.skillsToTeach?.[0] || "Open to share"}
                    {(connectModalUser.skillsToTeach?.length || 0) > 1 && (
                      <span className="text-[#15202E] font-medium">
                        {" "}+{(connectModalUser.skillsToTeach?.length || 0) - 1}
                      </span>
                    )}
                  </p>
                </div>

                <ArrowLeftRight className="w-4 h-4 text-[#7B8A9C] shrink-0" />

                <div className="min-w-0 rounded-xl bg-[#F7F9FC] border border-[#E2E8F0] p-2.5 text-right">
                  <span className="block text-[11px] font-medium text-[#4B5565]">
                    Wants to learn
                  </span>
                  <p className="text-[13px] font-semibold text-[#15202E] truncate mt-0.5">
                    {connectModalUser.skillsToLearn?.[0] || "Open"}
                    {(connectModalUser.skillsToLearn?.length || 0) > 1 && (
                      <span className="text-[#526275] font-medium">
                        {" "}+{(connectModalUser.skillsToLearn?.length || 0) - 1}
                      </span>
                    )}
                  </p>
                </div>
              </div>
            )}

            <p className="text-[12.5px] text-[#526275] leading-relaxed">
              {(connectModalUser.skillsToTeach || []).some((s) =>
                (currentUserProfile?.skillsToLearn || []).some((my) => skillsFlexMatch(my, s))
              )
                ? "Mutual skill overlap found. Connecting adds them to your network to coordinate 1:1 skill swaps."
                : `Connecting adds ${(connectModalUser.fullName || "this member").trim().split(/\s+/)[0]} to your network so you can coordinate skill swaps and stay updated.`}
            </p>

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setConnectModalUser(null)}
                className="flex-1 ss-btn ss-btn-secondary ss-btn-lg"
              >
                Cancel
              </button>
              <button
                id="confirm-connect-btn"
                type="button"
                disabled={Boolean(connectingUserIds[connectModalUser.uid])}
                onClick={() => executeConnectionChange(connectModalUser, "connect")}
                className="flex-[1.5] ss-btn ss-btn-primary ss-btn-lg disabled:opacity-60"
              >
                {connectingUserIds[connectModalUser.uid] ? (
                  <Loader2 className="w-4 h-4 animate-spin text-white" />
                ) : (
                  <UserPlus className="w-4 h-4 text-white" strokeWidth={2} />
                )}
                <span>Confirm &amp; Connect</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Disconnect Confirmation Sheet */}
      {disconnectModalUser && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="disconnect-modal-title"
          onClick={() => setDisconnectModalUser(null)}
          className="fixed inset-0 z-50 bg-[#1B4370]/45 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4 animate-fade-in font-sans"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-[380px] rounded-t-3xl sm:rounded-2xl bg-white border-t sm:border border-[#E2E8F0] p-5 pb-7 sm:pb-5 shadow-2xl flex flex-col gap-4"
          >
            <div className="flex flex-col items-center text-center gap-2.5 pt-1">
              <UserAvatar
                user={disconnectModalUser}
                userId={disconnectModalUser.uid}
                name={disconnectModalUser.fullName}
                className="w-14 h-14 border border-[#E2E8F0]"
              />
              <div>
                <h3
                  id="disconnect-modal-title"
                  className="font-display text-[15.5px] font-semibold text-[#15202E]"
                >
                  Remove connection with {(disconnectModalUser.fullName || "Member").trim().split(/\s+/)[0]}?
                </h3>
                <p className="text-[12.5px] text-[#526275] leading-relaxed mt-1 max-w-[300px]">
                  They will be removed from your connections list. You can reconnect anytime from Discover or their profile.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setDisconnectModalUser(null)}
                className="flex-1 ss-btn ss-btn-secondary ss-btn-lg"
              >
                Keep Connected
              </button>
              <button
                id="confirm-disconnect-btn"
                type="button"
                disabled={Boolean(connectingUserIds[disconnectModalUser.uid])}
                onClick={() => executeConnectionChange(disconnectModalUser, "disconnect")}
                className="flex-1 ss-btn ss-btn-destructive ss-btn-lg disabled:opacity-60"
              >
                {connectingUserIds[disconnectModalUser.uid] && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                )}
                <span>Disconnect</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Subtle Action Toast */}
      {connectToast && (
        <div className="fixed top-[max(env(safe-area-inset-top,0px)+14px,16px)] inset-x-0 mx-auto w-fit max-w-[calc(100vw-2rem)] z-[99995] animate-fade-in">
          <div className={`rounded-full bg-[#1B4370]/95 text-[#FFFFFF] border backdrop-blur-xl shadow-[0_12px_32px_-8px_rgba(27,67,112,0.45)] px-3.5 py-2 flex items-center gap-2.5 ${
            connectToast.variant === "error" ? "border-[#D17B79]/50" : "border-[#1B4370]"
          }`}>
            {connectToast.variant === "connected" ? (
              <span className="w-4 h-4 rounded-full bg-[#1B4370]/35 text-[#CBD5E1] flex items-center justify-center shrink-0">
                <Check className="w-2.5 h-2.5" strokeWidth={2.75} />
              </span>
            ) : connectToast.variant === "error" ? (
              <span className="w-4 h-4 rounded-full bg-[#B43C3A]/25 text-[#F2A6A4] flex items-center justify-center shrink-0">
                <X className="w-2.5 h-2.5" strokeWidth={2.5} />
              </span>
            ) : (
              <UserCheck className="w-3.5 h-3.5 text-[#CBD5E1] shrink-0" />
            )}
            <span className="text-[12.5px] font-medium tracking-[-0.01em] whitespace-nowrap">
              {connectToast.message}
            </span>
            {connectToast.userId && (
              <button
                type="button"
                onClick={() => {
                  const uid = connectToast.userId!;
                  setConnectToast(null);
                  onSelectUser(uid);
                }}
                className="text-[12px] font-semibold text-[#E2E8F0] hover:underline whitespace-nowrap cursor-pointer pl-2 border-l border-white/15"
              >
                View profile
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
