import React, { useState, useEffect, useMemo, useCallback, useRef, Suspense } from "react";
import { UserProfile } from "../types";
import { useApp } from "../context/AppContext";
import { useProfilesCacheMap } from "../stores/appCacheStore";
import SkeletonLoader, { LoadingTransition } from "./SkeletonLoader";
import { UserAvatar } from "./UserAvatar";
import { resolveCleanDisplayName, resolveUserAvatarUrl } from "../utils/avatar";
import { safeLocalStorage } from "../utils/safeStorage";
import { lazyWithRetry } from "../utils/lazyWithRetry";
import { useUserPresence } from "../hooks/useUserPresence";
import { searchUsers, normalizeSearchTerm } from "../services/userSearchService";
import {
  fetchUnifiedExploreFaceOffFeed,
  isFaceOffVotingClosed,
  subscribeFaceOffMutated,
} from "../services/faceOffService";
import type { FaceOffBattle } from "../types/faceOff";
import {
  Search,
  X,
  Star,
  UserPlus,
  UserCheck,
  RefreshCw,
  AlertCircle,
  BadgeCheck,
  Loader2,
  Users,
  Swords,
  ChevronRight,
  Trophy,
  Clock,
} from "lucide-react";

import FaceOffExploreView from "./faceoff/FaceOffExploreView";
import {
  captureScrollSnapshot,
  restoreScrollSnapshot,
  type ScrollSnapshot,
} from "./faceoff/FaceOffVerticalFeedViewer";

const FaceOffVerticalFeedViewer = lazyWithRetry(
  () => import("./faceoff/FaceOffVerticalFeedViewer"),
  "FaceOffVerticalFeedViewer",
  "/src/components/faceoff/FaceOffVerticalFeedViewer.tsx"
);

type SearchTab = "people" | "faceoffs";
type FaceOffSearchFilter = "all" | "voting" | "open";

function formatSearchBattleTimeLeft(targetMs?: number | null): string {
  if (!targetMs) return "";
  const diff = targetMs - Date.now();
  if (diff <= 0) return "Ended";
  const hrs = Math.floor(diff / (1000 * 60 * 60));
  const mins = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    return `${days}d ${hrs % 24}h left`;
  }
  if (hrs > 0) return `${hrs}h ${mins}m left`;
  return `${mins}m left`;
}

function getBattleStatusPriority(status: FaceOffBattle["status"]): number {
  if (status === "voting") return 5;
  if (status === "open") return 4;
  if (status === "submitting" || status === "pending_invite") return 3;
  if (status === "judging") return 2;
  if (status === "completed") return 1;
  return 0;
}

function normalizeCountryKey(val?: string): string {
  const c = (val || "").toLowerCase().trim();
  if (!c) return "";
  if (c === "usa" || c === "us" || c === "united states" || c === "united states of america") {
    return "united states of america";
  }
  if (c === "uk" || c === "gb" || c === "great britain" || c === "united kingdom") {
    return "united kingdom";
  }
  if (c === "uae" || c === "ae" || c === "united arab emirates") {
    return "united arab emirates";
  }
  return c;
}

function skillsOverlap(a: string, b: string): boolean {
  const s1 = a.toLowerCase().trim();
  const s2 = b.toLowerCase().trim();
  if (!s1 || !s2) return false;
  if (s1 === s2) return true;
  if (s1.length >= 2 && s2.includes(s1)) return true;
  if (s2.length >= 2 && s1.includes(s2)) return true;
  return false;
}

function isProfileVerified(u: any): boolean {
  return u?.verified === true || u?.verified === "true" || u?.verificationStatus === "approved";
}

interface SearchViewProps {
  currentUserId: string;
  isActive?: boolean;
  onSelectUser: (userId: string) => void;
}

export default function SearchView({ currentUserId, isActive: _isActive, onSelectUser }: SearchViewProps) {
  const {
    firebaseUser,
    discoveryUsers,
    currentUserProfile,
    toggleFollow,
    setProfileInCache,
  } = useApp();
  const profilesCache = useProfilesCacheMap();

  const [pendingFaceOffId, setPendingFaceOffId] = useState<string | null>(() => {
    try {
      const id = safeLocalStorage.getItem("swap_pending_faceoff_id");
      return id && id.trim() ? id.trim() : null;
    } catch {
      return null;
    }
  });
  const [pendingFaceOffOpenComments, setPendingFaceOffOpenComments] = useState<boolean>(() => {
    try {
      return safeLocalStorage.getItem("swap_pending_faceoff_open_comments") === "true";
    } catch {
      return false;
    }
  });
  const [createTriggerCount, setCreateTriggerCount] = useState(0);
  const [pendingChallengeOpponent, setPendingChallengeOpponent] = useState<UserProfile | null>(() => {
    try {
      const raw = safeLocalStorage.getItem("swap_pending_faceoff_challenge");
      if (!raw) return null;
      const parsed = JSON.parse(raw) as UserProfile;
      return parsed?.uid ? parsed : null;
    } catch {
      return null;
    }
  });
  const [pendingRankingsSkill, setPendingRankingsSkill] = useState<{
    skillKey: string;
    skillName: string;
  } | null>(() => {
    try {
      const raw = safeLocalStorage.getItem("swap_pending_faceoff_rankings_skill");
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { skillKey?: string; skillName?: string };
      return parsed?.skillKey ? { skillKey: parsed.skillKey, skillName: parsed.skillName || parsed.skillKey } : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    const syncPendingFaceOff = (evt?: Event) => {
      try {
        const detail = (evt as CustomEvent<{ battleId?: string; openComments?: boolean } | undefined>)?.detail;
        const id = detail?.battleId || safeLocalStorage.getItem("swap_pending_faceoff_id");
        const openComments =
          Boolean(detail?.openComments) ||
          safeLocalStorage.getItem("swap_pending_faceoff_open_comments") === "true";
        if (id && id.trim()) {
          setPendingFaceOffId(id.trim());
          setPendingFaceOffOpenComments(openComments);
          setSearchQuery("");
          safeLocalStorage.removeItem("swap_pending_faceoff_id");
          safeLocalStorage.removeItem("swap_pending_faceoff_open_comments");
        }
      } catch {
        // ignore storage errors
      }
    };
    const syncPendingChallenge = (evt?: Event) => {
      try {
        const customDetail = (evt as CustomEvent<UserProfile | undefined>)?.detail;
        if (customDetail?.uid) {
          setPendingChallengeOpponent(customDetail);
          setSearchQuery("");
          safeLocalStorage.removeItem("swap_pending_faceoff_challenge");
          return;
        }
        const raw = safeLocalStorage.getItem("swap_pending_faceoff_challenge");
        if (raw) {
          const parsed = JSON.parse(raw) as UserProfile;
          if (parsed?.uid) {
            setPendingChallengeOpponent(parsed);
            setSearchQuery("");
          }
          safeLocalStorage.removeItem("swap_pending_faceoff_challenge");
        }
      } catch {
        // ignore storage errors
      }
    };
    const syncPendingRankingsSkill = (evt?: Event) => {
      try {
        const customDetail = (evt as CustomEvent<{ skillKey?: string; skillName?: string } | undefined>)?.detail;
        if (customDetail?.skillKey) {
          setPendingRankingsSkill({
            skillKey: customDetail.skillKey,
            skillName: customDetail.skillName || customDetail.skillKey,
          });
          setSearchQuery("");
          safeLocalStorage.removeItem("swap_pending_faceoff_rankings_skill");
          return;
        }
        const raw = safeLocalStorage.getItem("swap_pending_faceoff_rankings_skill");
        if (raw) {
          const parsed = JSON.parse(raw) as { skillKey?: string; skillName?: string };
          if (parsed?.skillKey) {
            setPendingRankingsSkill({
              skillKey: parsed.skillKey,
              skillName: parsed.skillName || parsed.skillKey,
            });
            setSearchQuery("");
          }
          safeLocalStorage.removeItem("swap_pending_faceoff_rankings_skill");
        }
      } catch {
        // ignore storage errors
      }
    };
    syncPendingFaceOff();
    syncPendingChallenge();
    syncPendingRankingsSkill();
    window.addEventListener("swapskill:open-faceoff", syncPendingFaceOff);
    window.addEventListener("swapskill:open-challenge", syncPendingChallenge);
    window.addEventListener("swapskill:open-faceoff-rankings", syncPendingRankingsSkill);
    return () => {
      window.removeEventListener("swapskill:open-faceoff", syncPendingFaceOff);
      window.removeEventListener("swapskill:open-challenge", syncPendingChallenge);
      window.removeEventListener("swapskill:open-faceoff-rankings", syncPendingRankingsSkill);
    };
  }, []);

  const [followingStates, setFollowingStates] = useState<Record<string, boolean>>({});

  const [, setRecentSearches] = useState<string[]>(() => {
    try {
      const saved = safeLocalStorage.getItem("swap_recent_searches");
      return saved ? JSON.parse(saved) : [];
    } catch (_) {
      return [];
    }
  });

  const me = currentUserProfile;

  // Search input & tab state
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [searchTab, setSearchTab] = useState<SearchTab>("people");
  const [faceOffSubFilter, setFaceOffSubFilter] = useState<FaceOffSearchFilter>("all");

  // Server user search state (runs ONLY when searchTab === "people" to conserve Firestore quota)
  const [serverSearchResults, setServerSearchResults] = useState<UserProfile[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const currentSearchRequestIdRef = useRef<number>(0);
  const lastFetchedPeopleQueryRef = useRef<string>("");

  // Cached Face-Off search pool (reuses 60s in-memory feed cache — 0 extra reads when already loaded)
  const [faceOffPool, setFaceOffPool] = useState<FaceOffBattle[]>([]);
  const [faceOffPoolLoadedAt, setFaceOffPoolLoadedAt] = useState<number>(0);
  const [loadingFaceOffSearch, setLoadingFaceOffSearch] = useState(false);
  const [faceOffSearchError, setFaceOffSearchError] = useState<string | null>(null);
  const [activeSearchBattle, setActiveSearchBattle] = useState<FaceOffBattle | null>(null);
  const searchRootRef = useRef<HTMLDivElement | null>(null);
  const savedSearchScrollRef = useRef<ScrollSnapshot | null>(null);

  const openSearchBattle = useCallback((battle: FaceOffBattle) => {
    savedSearchScrollRef.current = captureScrollSnapshot(searchRootRef.current);
    setActiveSearchBattle(battle);
  }, []);

  const closeSearchBattle = useCallback(() => {
    setActiveSearchBattle(null);
    restoreScrollSnapshot(savedSearchScrollRef.current);
    savedSearchScrollRef.current = null;
  }, []);

  const sortBy = "match";

  // Check for deep-linked search skill from Home dashboard
  useEffect(() => {
    try {
      const pending = safeLocalStorage.getItem("swap_pending_search");
      if (pending) {
        setSearchQuery(pending);
        setSearchTab("people");
        safeLocalStorage.removeItem("swap_pending_search");
      }
    } catch (_) {
      // INTENTIONAL: Pending deep-linked search storage lookup is optional.
    }
  }, []);

  // Debounce the search query without triggering a full-page skeleton before debounce completes
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setDebouncedQuery("");
      setServerSearchResults([]);
      setIsSearching(false);
      setSearchError(null);
      lastFetchedPeopleQueryRef.current = "";
      return;
    }

    const handler = setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 250);

    return () => clearTimeout(handler);
  }, [searchQuery]);

  const saveSearch = useCallback((term: string) => {
    const cleanTerm = term.trim();
    if (!cleanTerm) return;
    setRecentSearches((prev) => {
      const filtered = prev.filter((t) => t.toLowerCase() !== cleanTerm.toLowerCase());
      const updated = [cleanTerm, ...filtered].slice(0, 5);
      try {
        safeLocalStorage.setItem("swap_recent_searches", JSON.stringify(updated));
      } catch (_) {
        // INTENTIONAL: Persisting recent searches to localStorage is optional UX state.
      }
      return updated;
    });
  }, []);

  // Execute Firestore user search ONLY when People tab is active and query actually changed
  useEffect(() => {
    const cleanTerm = debouncedQuery.trim();
    if (!cleanTerm) {
      setServerSearchResults([]);
      setIsSearching(false);
      setSearchError(null);
      return;
    }

    if (searchTab !== "people") {
      setIsSearching(false);
      return;
    }

    const normalizedKey = cleanTerm.toLowerCase();
    if (lastFetchedPeopleQueryRef.current === normalizedKey) {
      setIsSearching(false);
      return;
    }

    const requestId = ++currentSearchRequestIdRef.current;
    setIsSearching(true);
    setSearchError(null);

    let isMounted = true;

    searchUsers(cleanTerm, { currentUserId, limitCount: 40 })
      .then((results) => {
        if (!isMounted || requestId !== currentSearchRequestIdRef.current) return;

        lastFetchedPeopleQueryRef.current = normalizedKey;
        results.forEach((p) => {
          if (setProfileInCache) setProfileInCache(p);
        });

        setServerSearchResults(results);
        setIsSearching(false);
        setSearchError(null);

        if (results.length > 0) {
          saveSearch(cleanTerm);
        }
      })
      .catch((err) => {
        if (!isMounted || requestId !== currentSearchRequestIdRef.current) return;
        console.error("Firestore user search error:", err);
        setSearchError("Unable to load search results. Please try again.");
        setIsSearching(false);
      });

    return () => {
      isMounted = false;
    };
  }, [debouncedQuery, searchTab, currentUserId, setProfileInCache, saveSearch]);

  const loadFaceOffSearchPool = useCallback(
    async (forceRefresh = false) => {
      setLoadingFaceOffSearch(true);
      setFaceOffSearchError(null);
      try {
        const { feed } = await fetchUnifiedExploreFaceOffFeed(currentUserId, forceRefresh);
        setFaceOffPool(feed);
        setFaceOffPoolLoadedAt(Date.now());
      } catch (err: any) {
        console.error("Face-Off search pool load error:", err);
        setFaceOffSearchError(err?.message || "Unable to load Face-Off competitions.");
      } finally {
        setLoadingFaceOffSearch(false);
      }
    },
    [currentUserId]
  );

  // Lazily warm Face-Off search pool ONLY when switching to Face-Offs search tab (reuses 60s cache in faceOffService)
  const isSearchModeActive = Boolean(searchQuery.trim());
  useEffect(() => {
    if (isSearchModeActive && searchTab === "faceoffs") {
      void loadFaceOffSearchPool(false);
    }
  }, [isSearchModeActive, searchTab, loadFaceOffSearchPool]);

  const retrySearch = useCallback(() => {
    if (searchTab === "faceoffs") {
      void loadFaceOffSearchPool(true);
      return;
    }

    if (!debouncedQuery.trim()) return;
    const cleanTerm = debouncedQuery.trim();
    const requestId = ++currentSearchRequestIdRef.current;
    setIsSearching(true);
    setSearchError(null);

    searchUsers(cleanTerm, { currentUserId, limitCount: 40 })
      .then((results) => {
        if (requestId !== currentSearchRequestIdRef.current) return;
        lastFetchedPeopleQueryRef.current = cleanTerm.toLowerCase();
        results.forEach((p) => {
          if (setProfileInCache) setProfileInCache(p);
        });
        setServerSearchResults(results);
        setIsSearching(false);
      })
      .catch((err) => {
        if (requestId !== currentSearchRequestIdRef.current) return;
        console.error("Retry search error:", err);
        setSearchError("Unable to load search results. Please check your connection.");
        setIsSearching(false);
      });
  }, [searchTab, loadFaceOffSearchPool, debouncedQuery, currentUserId, setProfileInCache]);

  // Dynamic Matching Score Engine (flexible bidirectional matching)
  const calculateMatchScore = useCallback(
    (other: UserProfile): number => {
      let score = 0;

      if (me) {
        const otherTeachesMyLearn = other.skillsToTeach?.some((skill) =>
          me.skillsToLearn?.some((mySkill) => skillsOverlap(skill, mySkill))
        );
        const otherLearnsMyTeach = other.skillsToLearn?.some((skill) =>
          me.skillsToTeach?.some((mySkill) => skillsOverlap(skill, mySkill))
        );

        if (otherTeachesMyLearn && otherLearnsMyTeach) {
          score += 55;
        } else if (otherTeachesMyLearn || otherLearnsMyTeach) {
          score += 30;
        }

        const commonLanguages = other.languages?.filter((lang) =>
          me.languages?.some((myLang) => skillsOverlap(lang, myLang))
        );
        if (commonLanguages && commonLanguages.length > 0) {
          score += 15;
        }

        if (
          other.country &&
          me.country &&
          normalizeCountryKey(other.country) === normalizeCountryKey(me.country)
        ) {
          score += 10;
        }

        if (other.city && me.city && other.city.toLowerCase().trim() === me.city.toLowerCase().trim()) {
          score += 5;
        }

        if (
          other.availability &&
          me.availability &&
          other.availability.toLowerCase().trim() === me.availability.toLowerCase().trim()
        ) {
          score += 5;
        }
      }

      if (other.verified) score += 5;
      if (other.rating && other.rating >= 4.5 && (other.reviewCount || 0) > 0) score += 5;
      if ((other.sessionsCount || 0) > 0) score += Math.min(5, other.sessionsCount || 0);

      return Math.min(100, score);
    },
    [me]
  );

  // Search Profiles Result List (used on People tab)
  const processedUsers = useMemo(() => {
    const { clean: queryTerm } = normalizeSearchTerm(debouncedQuery || searchQuery);
    if (!queryTerm) return [];

    const candidateMap = new Map<string, UserProfile>();

    // 1. Authoritative Firestore search results
    serverSearchResults.forEach((u) => {
      if (u && u.uid && u.uid !== currentUserId) {
        candidateMap.set(u.uid, u);
      }
    });

    // 2. Instant 0ms match from in-memory discoveryUsers & profilesCache
    const memorySources: UserProfile[] = [
      ...discoveryUsers,
      ...(profilesCache ? (Object.values(profilesCache) as UserProfile[]) : []),
    ];

    memorySources.forEach((user) => {
      if (!user || !user.uid || user.uid === currentUserId || candidateMap.has(user.uid)) return;

      const nameMatch = user.fullName?.toLowerCase().includes(queryTerm);
      const usernameMatch = user.username?.toLowerCase().includes(queryTerm);
      const cityMatch = user.city?.toLowerCase().includes(queryTerm);
      const countryMatch = user.country?.toLowerCase().includes(queryTerm);
      const teachMatch = user.skillsToTeach?.some((s) => s.toLowerCase().includes(queryTerm));
      const learnMatch = user.skillsToLearn?.some((s) => s.toLowerCase().includes(queryTerm));
      const langMatch = user.languages?.some((l) => l.toLowerCase().includes(queryTerm));

      if (nameMatch || usernameMatch || cityMatch || countryMatch || teachMatch || learnMatch || langMatch) {
        candidateMap.set(user.uid, user);
      }
    });

    const scoredUsers = Array.from(candidateMap.values()).map((u) => ({
      ...u,
      matchScore: calculateMatchScore(u),
    }));

    scoredUsers.sort((a, b) => {
      const aUser = (a.username || "").toLowerCase();
      const bUser = (b.username || "").toLowerCase();
      const aName = (a.fullName || "").toLowerCase();
      const bName = (b.fullName || "").toLowerCase();
      if (aUser === queryTerm && bUser !== queryTerm) return -1;
      if (bUser === queryTerm && aUser !== queryTerm) return 1;
      if (aUser.startsWith(queryTerm) && !bUser.startsWith(queryTerm)) return -1;
      if (bUser.startsWith(queryTerm) && !aUser.startsWith(queryTerm)) return 1;
      if (aName.startsWith(queryTerm) && !bName.startsWith(queryTerm)) return -1;
      if (bName.startsWith(queryTerm) && !aName.startsWith(queryTerm)) return 1;
      if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
      return (b.sessionsCount || 0) - (a.sessionsCount || 0);
    });

    return scoredUsers;
  }, [
    searchQuery,
    debouncedQuery,
    serverSearchResults,
    discoveryUsers,
    profilesCache,
    currentUserId,
    calculateMatchScore,
  ]);

  // Face-Off Competitions Search Result List (0ms client filter over cached pool, live & open prioritized first)
  const matchedFaceOffsAll = useMemo(() => {
    const cleanQ = (debouncedQuery || searchQuery).trim().toLowerCase().replace(/^@+/, "");
    if (!cleanQ) return [];

    const matches = faceOffPool.filter((b) => {
      if (["cancelled", "declined", "expired"].includes(b.status)) return false;
      const hay = [
        b.skillName,
        b.challengeTitle,
        b.description,
        b.difficulty,
        b.submissionFormat,
        b.creatorName,
        b.creatorUsername,
        b.opponentName || "",
        b.opponentUsername || "",
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(cleanQ);
    });

    return [...matches].sort((a, b) => {
      const aPri = getBattleStatusPriority(a.status);
      const bPri = getBattleStatusPriority(b.status);
      if (aPri !== bPri) return bPri - aPri;
      const aExactSkill = a.skillNameLower === cleanQ ? 1 : 0;
      const bExactSkill = b.skillNameLower === cleanQ ? 1 : 0;
      if (aExactSkill !== bExactSkill) return bExactSkill - aExactSkill;
      return (b.updatedAtMs || b.createdAtMs || 0) - (a.updatedAtMs || a.createdAtMs || 0);
    });
  }, [faceOffPool, debouncedQuery, searchQuery]);

  const faceOffCounts = useMemo(() => {
    let voting = 0;
    let open = 0;
    for (const b of matchedFaceOffsAll) {
      if (b.status === "voting") voting++;
      else if (b.status === "open") open++;
    }
    return { all: matchedFaceOffsAll.length, voting, open };
  }, [matchedFaceOffsAll]);

  const displayedFaceOffs = useMemo(() => {
    if (faceOffSubFilter === "voting") {
      return matchedFaceOffsAll.filter((b) => b.status === "voting");
    }
    if (faceOffSubFilter === "open") {
      return matchedFaceOffsAll.filter((b) => b.status === "open");
    }
    return matchedFaceOffsAll;
  }, [matchedFaceOffsAll, faceOffSubFilter]);

  const handleSearchBattleMutated = useCallback((updated: FaceOffBattle) => {
    setFaceOffPool((prev) => {
      const exists = prev.some((b) => b.id === updated.id);
      if (["cancelled", "declined", "expired"].includes(updated.status)) {
        return exists ? prev.filter((b) => b.id !== updated.id) : prev;
      }
      return exists ? prev.map((b) => (b.id === updated.id ? updated : b)) : [updated, ...prev];
    });
    setActiveSearchBattle((prev) => (prev && prev.id === updated.id ? updated : prev));
  }, []);

  useEffect(() => {
    return subscribeFaceOffMutated(handleSearchBattleMutated);
  }, [handleSearchBattleMutated]);

  const isSearchMode = Boolean(searchQuery.trim());
  const isPeopleLoading =
    isSearchMode &&
    searchTab === "people" &&
    isSearching &&
    processedUsers.length === 0 &&
    Boolean(debouncedQuery.trim());
  const isFaceOffLoading =
    isSearchMode && searchTab === "faceoffs" && loadingFaceOffSearch && faceOffPool.length === 0;

  const activeResultCount =
    searchTab === "people" ? processedUsers.length : displayedFaceOffs.length;
  const activeIsLoading = searchTab === "people" ? isPeopleLoading : isFaceOffLoading;

  return (
    <div
      ref={searchRootRef}
      className="flex flex-col min-h-full swapskill-ambient-canvas text-[#15202E] font-sans pb-24 relative w-full overflow-x-clip"
    >
      {/* Crisp Sticky Header & Search */}
      <header
        className={`px-4 sm:px-6 lg:px-8 bg-white/90 backdrop-blur-md sticky top-0 z-20 flex flex-col gap-2.5 w-full ${
          isSearchMode ? "border-b border-[#E2E8F0] pb-0" : "border-b border-[#E2E8F0]/80 pb-3"
        }`}
        style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 12px)" }}
      >
        <div className="max-w-6xl mx-auto w-full flex items-center justify-between gap-3 min-h-[38px]">
          <div className="flex items-baseline gap-2 min-w-0">
            <h1 className="type-page text-[#15202E] whitespace-nowrap leading-none">
              {isSearchMode ? "Search" : "Skill Face-Off"}
            </h1>
            {isSearchMode && !activeIsLoading && (
              <span className="text-[12px] font-medium text-[#526275] tabular-nums whitespace-nowrap">
                · {activeResultCount} {activeResultCount === 1 ? "result" : "results"}
              </span>
            )}
          </div>
        </div>

        {/* Clean Search Input */}
        <div className="max-w-6xl mx-auto w-full relative">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-[15px] h-[15px] text-[#526275] pointer-events-none" strokeWidth={2} />
          <input
            id="search-input-field"
            type="text"
            placeholder="Search people, skills, or face-offs..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full h-11 pl-10 pr-10 bg-[#F7F9FC] focus:bg-white border border-[#DCE5F0] hover:border-[#C5D3E4] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/12 rounded-2xl text-[13.5px] focus:outline-none text-[#15202E] placeholder-[#7B8A9C] transition-all"
          />
          {searchQuery && (
            <button
              id="search-clear-btn"
              type="button"
              onClick={() => setSearchQuery("")}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-xl bg-[#EDF2F9] hover:bg-[#E2EAF4] flex items-center justify-center text-[#526275] hover:text-[#15202E] transition-colors cursor-pointer"
              title="Clear search"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Clean Search Category Tabs: People | Face-Offs */}
        {isSearchMode && (
          <nav
            aria-label="Search categories"
            className="max-w-6xl mx-auto w-full grid grid-cols-2 -mb-px"
          >
            <button
              id="search-tab-people"
              type="button"
              onClick={() => setSearchTab("people")}
              className={`min-h-[44px] flex items-center justify-center gap-2 text-[13.5px] font-medium border-b-2 transition cursor-pointer ${
                searchTab === "people"
                  ? "border-[#1B4370] text-[#15202E] font-semibold"
                  : "border-transparent text-[#526275] hover:text-[#15202E]"
              }`}
            >
              <Users className={`w-4 h-4 shrink-0 ${searchTab === "people" ? "text-[#15202E]" : ""}`} />
              <span>People</span>
              {!isPeopleLoading && (
                <span
                  className={`text-[11.5px] font-semibold tabular-nums ${
                    searchTab === "people" ? "text-[#15202E]" : "text-[#526275]"
                  }`}
                >
                  {processedUsers.length}
                </span>
              )}
            </button>

            <button
              id="search-tab-faceoffs"
              type="button"
              onClick={() => setSearchTab("faceoffs")}
              className={`min-h-[44px] flex items-center justify-center gap-2 text-[13.5px] font-medium border-b-2 transition cursor-pointer ${
                searchTab === "faceoffs"
                  ? "border-[#1B4370] text-[#15202E] font-semibold"
                  : "border-transparent text-[#526275] hover:text-[#15202E]"
              }`}
            >
              <Swords
                className={`w-4 h-4 shrink-0 ${
                  searchTab === "faceoffs" ? "text-[#15202E]" : ""
                }`}
              />
              <span>Face-Offs</span>
              {faceOffPoolLoadedAt > 0 && !isFaceOffLoading && (
                <span
                  className={`text-[11.5px] font-semibold tabular-nums ${
                    searchTab === "faceoffs" ? "text-[#15202E]" : "text-[#526275]"
                  }`}
                >
                  {matchedFaceOffsAll.length}
                </span>
              )}
            </button>
          </nav>
        )}
      </header>

      {/* Search Results Body */}
      {isSearchMode && (
        <main className="flex-1 px-4 sm:px-6 lg:px-8 pt-4 w-full max-w-6xl mx-auto">
          {searchTab === "people" ? (
            <LoadingTransition isLoading={isPeopleLoading} type="search" count={4}>
              {searchError && processedUsers.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center py-16 px-4 max-w-sm mx-auto">
                  <div className="w-12 h-12 rounded-2xl bg-[#FBF3F2] border border-[#EED6D5] flex items-center justify-center mb-4 text-[#B43C3A]">
                    <AlertCircle className="w-5 h-5" />
                  </div>
                  <h3 className="font-display text-[15px] font-semibold text-[#15202E] mb-1">
                    Couldn't load results
                  </h3>
                  <p className="text-[#526275] text-[13px] leading-relaxed mb-4">{searchError}</p>
                  <button
                    type="button"
                    onClick={retrySearch}
                    className="ss-btn ss-btn-primary ss-btn-lg"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Try again</span>
                  </button>
                </div>
              ) : processedUsers.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center py-14 px-6 max-w-md mx-auto bg-white border border-[#E2E8F0] rounded-2xl mt-2 shadow-[0_1px_3px_rgba(27,67,112,0.03)]">
                  <div className="w-11 h-11 rounded-2xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center mb-3.5">
                    <Users className="w-5 h-5 text-[#15202E]" strokeWidth={1.8} />
                  </div>
                  <h3 className="font-display text-[15px] font-semibold text-[#15202E] mb-1">
                    No matching people
                  </h3>
                  <p className="text-[#526275] text-[13px] leading-relaxed mb-4">
                    No profiles matched "{searchQuery.trim()}". Try another name, @username, or check live competitions.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSearchTab("faceoffs")}
                      className="ss-btn ss-btn-primary ss-btn-lg"
                    >
                      <Swords className="w-3.5 h-3.5 text-white" />
                      <span>Search Face-Offs</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      className="ss-btn ss-btn-secondary ss-btn-lg"
                    >
                      Clear
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-3.5 pb-12">
                  {isSearching && (
                    <div className="flex items-center gap-2 text-[12px] text-[#526275]">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#15202E]" />
                      <span>Searching profiles...</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {processedUsers.map((user, index) => {
                      const cardKey =
                        user.uid || (user as any).id || `search-user-${user.username || index}`;
                      return (
                        <SearchUserCard
                          key={cardKey}
                          user={user}
                          me={me}
                          toggleFollow={toggleFollow}
                          onSelectUser={onSelectUser}
                          followingStates={followingStates}
                          setFollowingStates={setFollowingStates}
                          sortBy={sortBy}
                        />
                      );
                    })}
                  </div>
                </div>
              )}
            </LoadingTransition>
          ) : (
            <LoadingTransition isLoading={isFaceOffLoading} type="search" count={4}>
              {faceOffSearchError && matchedFaceOffsAll.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center py-16 px-4 max-w-sm mx-auto">
                  <div className="w-12 h-12 rounded-2xl bg-[#FBF3F2] border border-[#EED6D5] flex items-center justify-center mb-4 text-[#B43C3A]">
                    <AlertCircle className="w-5 h-5" />
                  </div>
                  <h3 className="font-display text-[15px] font-semibold text-[#15202E] mb-1">
                    Couldn't load competitions
                  </h3>
                  <p className="text-[#526275] text-[13px] leading-relaxed mb-4">
                    {faceOffSearchError}
                  </p>
                  <button
                    type="button"
                    onClick={retrySearch}
                    className="ss-btn ss-btn-primary ss-btn-lg"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Try again</span>
                  </button>
                </div>
              ) : matchedFaceOffsAll.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center py-14 px-6 max-w-md mx-auto bg-white border border-[#E2E8F0] rounded-2xl mt-2 shadow-[0_1px_3px_rgba(27,67,112,0.03)]">
                  <div className="w-11 h-11 rounded-2xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center mb-3.5">
                    <Swords className="w-5 h-5 text-[#15202E]" strokeWidth={1.8} />
                  </div>
                  <h3 className="font-display text-[15px] font-semibold text-[#15202E] mb-1">
                    No matching Face-Offs
                  </h3>
                  <p className="text-[#526275] text-[13px] leading-relaxed mb-4">
                    No active or past competitions matched "{searchQuery.trim()}". Try another skill or search people instead.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSearchTab("people")}
                      className="ss-btn ss-btn-primary ss-btn-lg"
                    >
                      <Users className="w-3.5 h-3.5 text-white" />
                      <span>Search People</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      className="ss-btn ss-btn-secondary ss-btn-lg"
                    >
                      Back to Arena
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-3.5 pb-12">
                  {/* Minimal Filter Strip to narrow Live Voting or Open Spots with 0 extra reads */}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1 p-1 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0]">
                      {(
                        [
                          { key: "all", label: "All", count: faceOffCounts.all },
                          { key: "voting", label: "Voting Live", count: faceOffCounts.voting },
                          { key: "open", label: "Open Spot", count: faceOffCounts.open },
                        ] as const
                      ).map((opt) => {
                        const active = faceOffSubFilter === opt.key;
                        return (
                          <button
                            key={opt.key}
                            type="button"
                            onClick={() => setFaceOffSubFilter(opt.key)}
                            className={`min-h-[34px] px-3 rounded-lg border text-[12.5px] transition cursor-pointer inline-flex items-center gap-1.5 ${
                              active
                                ? "bg-white border-[#E2E8F0] text-[#15202E] font-semibold shadow-[0_1px_2px_rgba(27,67,112,0.06)]"
                                : "border-transparent text-[#526275] font-medium hover:text-[#15202E]"
                            }`}
                          >
                            <span>{opt.label}</span>
                            <span className={`tabular-nums text-[11.5px] ${active ? "text-[#15202E]" : "text-[#526275]"}`}>
                              {opt.count}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {loadingFaceOffSearch && (
                      <div className="flex items-center gap-1.5 text-[12px] text-[#526275]">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#15202E]" />
                        <span>Refreshing...</span>
                      </div>
                    )}
                  </div>

                  {displayedFaceOffs.length === 0 ? (
                    <div className="bg-white border border-[#E2E8F0] rounded-2xl p-8 text-center">
                      <p className="text-[14px] font-semibold text-[#15202E] mb-1">
                        No {faceOffSubFilter === "voting" ? "live voting" : "open"} competitions for "{searchQuery.trim()}"
                      </p>
                      <button
                        type="button"
                        onClick={() => setFaceOffSubFilter("all")}
                        className="mt-2 ss-btn ss-btn-secondary ss-btn-sm"
                      >
                        Show all {faceOffCounts.all} matches
                      </button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {displayedFaceOffs.map((battle) => (
                        <SearchFaceOffCard
                          key={battle.id}
                          battle={battle}
                          onOpen={() => openSearchBattle(battle)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </LoadingTransition>
          )}
        </main>
      )}

      {/* Skill Face-Off Hub (kept mounted so clearing search restores instantly with 0 extra reads) */}
      <div className={isSearchMode ? "hidden" : "flex-1 flex flex-col"}>
        <FaceOffExploreView
          currentUserId={currentUserId}
          currentUserEmail={firebaseUser?.email}
          currentUserProfile={me}
          discoveryUsers={discoveryUsers}
          initialBattleId={pendingFaceOffId}
          initialOpenComments={pendingFaceOffOpenComments}
          initialOpponent={pendingChallengeOpponent}
          initialRankingsSkill={pendingRankingsSkill}
          createTriggerCount={createTriggerCount}
          isHubVisible={!isSearchMode}
          onClearInitialBattleId={() => {
            setPendingFaceOffId(null);
            setPendingFaceOffOpenComments(false);
          }}
          onClearInitialOpponent={() => setPendingChallengeOpponent(null)}
          onClearInitialRankingsSkill={() => setPendingRankingsSkill(null)}
          onSelectUser={onSelectUser}
        />
      </div>

      {/* Reels Viewer opened directly from Face-Off Search Results */}
      {activeSearchBattle && (
        <Suspense fallback={null}>
          <FaceOffVerticalFeedViewer
            battles={displayedFaceOffs}
            initialBattleId={activeSearchBattle.id}
            currentUserId={currentUserId}
            currentUserEmail={firebaseUser?.email}
            currentUserProfile={me}
            feedLabel="Search Challenges"
            onClose={closeSearchBattle}
            onSelectUser={(uid) => {
              closeSearchBattle();
              onSelectUser(uid);
            }}
            onBattleMutated={handleSearchBattleMutated}
            onRematch={(b) => {
              const otherUid = b.creatorId === currentUserId ? b.opponentId : b.creatorId;
              const otherName = b.creatorId === currentUserId ? b.opponentName : b.creatorName;
              const otherPhoto = b.creatorId === currentUserId ? b.opponentPhoto : b.creatorPhoto;
              closeSearchBattle();
              if (otherUid) {
                const matched =
                  discoveryUsers.find((u) => u.uid === otherUid) ||
                  ({
                    uid: otherUid,
                    fullName: otherName || "SwapSkill Member",
                    photoUrl: otherPhoto || "",
                    skillsToTeach: b.skillName ? [b.skillName] : [],
                    skillsToLearn: [],
                  } as unknown as UserProfile);
                setPendingChallengeOpponent(matched);
                setSearchQuery("");
              } else {
                setSearchQuery("");
                setCreateTriggerCount((c) => c + 1);
              }
            }}
          />
        </Suspense>
      )}
    </div>
  );
}

function SearchFaceOffCard({
  battle,
  onOpen,
}: {
  key?: React.Key;
  battle: FaceOffBattle;
  onOpen: () => void;
}) {
  const isVoting = battle.status === "voting";
  const votingClosed = isFaceOffVotingClosed(battle);
  const isOpen = battle.status === "open";
  const isCompleted = battle.status === "completed";

  const statusConfig = isVoting
    ? votingClosed
      ? {
          label: "Voting Ended",
          text: "text-[#526275]",
          time: "Ended",
          cta: "Results",
        }
      : {
          label: "Voting Live",
          text: "text-[#15202E]",
          time: formatSearchBattleTimeLeft(battle.votingEndsAtMs),
          cta: "Vote",
        }
    : isOpen
    ? {
        label: "Open Spot",
        text: "text-[#15202E]",
        time: formatSearchBattleTimeLeft(battle.submissionDeadlineMs),
        cta: "Join 1v1",
      }
    : isCompleted
    ? {
        label: "Completed",
        text: "text-[#526275]",
        time: "",
        cta: "Results",
      }
    : {
        label: battle.status === "judging" ? "Judging" : "In Progress",
        text: "text-[#A88348]",
        time: formatSearchBattleTimeLeft(battle.submissionDeadlineMs),
        cta: "View",
      };

  const hasCoverPair = Boolean(battle.thumbnailA && battle.thumbnailB && (isVoting || isCompleted));
  const creatorFirst = (battle.creatorName || "Creator").split(" ")[0];
  const opponentFirst = battle.opponentName ? battle.opponentName.split(" ")[0] : null;
  const formatLabel =
    battle.submissionFormat === "link"
      ? "Link"
      : battle.submissionFormat === "text"
      ? "Text"
      : "Image";

  return (
    <article
      id={`search-faceoff-row-${battle.id}`}
      onClick={onOpen}
      className="bg-white rounded-3xl border border-[#E3E9F2] hover:border-[#C9D6E6] hover:-translate-y-0.5 hover:shadow-[0_12px_28px_-12px_rgba(27,67,112,0.14)] p-3.5 sm:p-4 flex items-center gap-3.5 cursor-pointer transition-all duration-200 shadow-[0_2px_10px_-3px_rgba(27,67,112,0.06)] group"
    >
      {/* Split Thumbnail Preview for Live/Completed OR Clean Avatar Matchup for Open/Active */}
      {hasCoverPair ? (
        <div className="relative w-21 h-21 rounded-2xl overflow-hidden grid grid-cols-2 gap-0.5 bg-[#EDF2F8] border border-[#D4DFEC] shrink-0">
          <img
            src={battle.thumbnailA}
            alt={battle.creatorName}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={(e) => {
              const fallback = resolveUserAvatarUrl(null, { explicitSrc: battle.creatorPhoto });
              if (fallback && e.currentTarget.src !== fallback) {
                e.currentTarget.src = fallback;
              } else {
                e.currentTarget.style.display = "none";
              }
            }}
            className="w-full h-full object-cover bg-[#EDF2F8]"
          />
          <img
            src={battle.thumbnailB}
            alt={battle.opponentName || "Opponent"}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={(e) => {
              const fallback = resolveUserAvatarUrl(null, { explicitSrc: battle.opponentPhoto });
              if (fallback && e.currentTarget.src !== fallback) {
                e.currentTarget.src = fallback;
              } else {
                e.currentTarget.style.display = "none";
              }
            }}
            className="w-full h-full object-cover bg-[#EDF2F8]"
          />
          <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-[#1B4370] border-[1.5px] border-white text-[#FFFFFF] text-[9px] font-extrabold tracking-wider flex items-center justify-center shadow-sm">
            VS
          </span>
        </div>
      ) : (
        <div className="w-20 h-20 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] flex flex-col items-center justify-center gap-1.5 shrink-0 px-1.5">
          <div className="flex items-center -space-x-2">
            <UserAvatar
              userId={battle.creatorId}
              src={battle.creatorPhoto}
              name={battle.creatorName}
              className="w-8 h-8 border-2 border-white"
            />
            {battle.opponentId ? (
              <UserAvatar
                userId={battle.opponentId}
                src={battle.opponentPhoto}
                name={battle.opponentName || "Opponent"}
                className="w-8 h-8 border-2 border-white"
              />
            ) : (
              <div className="w-8 h-8 rounded-full border border-dashed border-[#CBD5E1] bg-white flex items-center justify-center text-[12px] font-bold text-[#15202E]">
                +
              </div>
            )}
          </div>
          <span className="text-[11px] font-semibold text-[#526275] tracking-tight truncate max-w-full">
            {isOpen ? "1v1 Open" : "Face-Off"}
          </span>
        </div>
      )}

      {/* Content */}
      <div className="min-w-0 flex-1 flex flex-col gap-1">
        <div className="flex items-center gap-1.5 text-[11.5px] font-semibold">
          <span className={statusConfig.text}>{statusConfig.label}</span>
          {statusConfig.time && (
            <span className="text-[#526275] font-medium tabular-nums inline-flex items-center gap-1 truncate">
              <span>·</span>
              <Clock className="w-3 h-3 shrink-0" />
              <span>{statusConfig.time}</span>
            </span>
          )}
        </div>

        <h3 className="font-display text-[14.5px] font-semibold text-[#15202E] group-hover:text-[#15202E] transition-colors line-clamp-2 leading-snug">
          {battle.challengeTitle}
        </h3>

        <p className="text-[12px] text-[#526275] truncate">
          {battle.skillName} · <span className="capitalize">{battle.difficulty}</span> · {formatLabel}
        </p>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="text-[12px] font-medium text-[#526275] truncate">
            {creatorFirst} vs {opponentFirst || "Open Challenger"}
          </span>

          {(isCompleted || (isVoting && votingClosed)) ? (
            <span className="text-[11.5px] font-semibold text-[#15202E] tabular-nums shrink-0 inline-flex items-center gap-1">
              {isCompleted && battle.winnerId && <Trophy className="w-3 h-3 text-[#A88348]" />}
              {battle.totalVotes || 0} {(battle.totalVotes || 0) === 1 ? "vote" : "votes"}
            </span>
          ) : isVoting ? (
            <span className="text-[11.5px] font-semibold text-[#15202E] shrink-0">
              Blind vote
            </span>
          ) : null}
        </div>
      </div>

      {/* Minimal Disclosure Affordance */}
      <ChevronRight className="w-4 h-4 text-[#7B8A9C] group-hover:text-[#15202E] shrink-0 transition-colors" />
    </article>
  );
}

interface SearchUserCardProps {
  key?: React.Key;
  user: UserProfile;
  me: UserProfile | null;
  toggleFollow: (uid: string) => Promise<any>;
  onSelectUser: (uid: string) => void;
  followingStates: Record<string, boolean>;
  setFollowingStates: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  sortBy: string;
}

function SearchUserCard({
  user,
  me,
  toggleFollow,
  onSelectUser,
  followingStates,
  setFollowingStates,
  sortBy
}: SearchUserCardProps) {
  const presence = useUserPresence(user.uid);

  const [followLoading, setFollowLoading] = useState(false);

  const followingList = me?.followingList || [];
  const isFollowingLocal = followingStates[user.uid] !== undefined 
    ? followingStates[user.uid] 
    : followingList.includes(user.uid);

  const handleFollowClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (followLoading) return;
    setFollowLoading(true);
    setFollowingStates(prev => ({ ...prev, [user.uid]: !isFollowingLocal }));
    try {
      await toggleFollow(user.uid);
    } catch (err) {
      console.error("Follow toggling failed:", err);
      setFollowingStates(prev => ({ ...prev, [user.uid]: isFollowingLocal }));
    } finally {
      setFollowLoading(false);
    }
  };

  const hasRealRating = Boolean(
    user.rating && user.rating > 0 && (user.reviewCount || 0) > 0
  );
  const locationText = user.city ? (user.country ? `${user.city}, ${user.country}` : user.city) : (user.country || "");
  const metaLine = [user.username ? `@${user.username}` : "", locationText].filter(Boolean).join(" · ");

  const teaches = (user.skillsToTeach || []).filter(Boolean);
  const learns = (user.skillsToLearn || []).filter(Boolean);
  const primaryTeach = teaches[0];
  const extraTeachCount = Math.max(0, teaches.length - 1);
  const primaryLearn = learns[0];
  const extraLearnCount = Math.max(0, learns.length - 1);

  const displayName = resolveCleanDisplayName(user, "SwapSkill Member");

  return (
    <article
      id={`search-user-row-${user.uid}`}
      onClick={() => onSelectUser(user.uid)}
      className="bg-white rounded-3xl border border-[#E3E9F2] hover:border-[#C9D6E6] hover:shadow-[0_12px_28px_-12px_rgba(27,67,112,0.12)] p-5 flex flex-col justify-between gap-3.5 cursor-pointer transition-all duration-150 shadow-[0_2px_10px_-3px_rgba(27,67,112,0.05)] group"
    >
      {/* Identity & Rating Row */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <UserAvatar
            user={user}
            userId={user.uid}
            name={displayName}
            className="w-12 h-12 ring-1 ring-[#E2E8F0] border border-[#F7F9FC] shrink-0"
          />

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1 min-w-0">
              <h3 className="font-display font-semibold text-[15px] text-[#15202E] group-hover:text-[#1B4370] transition-colors truncate leading-snug">
                {displayName}
              </h3>
              {isProfileVerified(user) && (
                <BadgeCheck className="w-4 h-4 text-[#1B4370] shrink-0" />
              )}
            </div>

            {metaLine && (
              <p className="text-[12px] text-[#526275] truncate mt-0.5">
                {metaLine}
              </p>
            )}
          </div>
        </div>

        {hasRealRating ? (
          <div className="flex items-center gap-1 text-[12px] font-semibold text-[#15202E] shrink-0 tabular-nums pt-0.5">
            <Star className="w-3.5 h-3.5 fill-[#A88348] text-[#A88348]" />
            <span>{user.rating!.toFixed(1)}</span>
            <span className="text-[#526275] font-normal">({user.reviewCount})</span>
          </div>
        ) : (user.sessionsCount || 0) > 0 ? (
          <span className="text-[12px] text-[#526275] font-medium shrink-0 tabular-nums pt-0.5">
            {user.sessionsCount} {user.sessionsCount === 1 ? "swap" : "swaps"}
          </span>
        ) : null}
      </div>

      {/* Bio snippet */}
      {user.bio && (
        <p className="text-[13px] text-[#526275] line-clamp-2 leading-relaxed font-normal">
          {user.bio}
        </p>
      )}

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
              </span>
            </div>
          )}
        </div>
      )}

      {/* Clear Hierarchy Action Footer */}
      <div className="flex items-center gap-2 pt-0.5 mt-auto">
        <button
          type="button"
          onClick={handleFollowClick}
          disabled={followLoading}
          className={`flex-1 ss-btn h-10 px-4 text-[13px] disabled:opacity-60 ${
            isFollowingLocal ? "glass-connected-btn" : "glass-connect-btn"
          }`}
        >
          {followLoading ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-current" />
          ) : isFollowingLocal ? (
            <>
              <UserCheck className="w-3.5 h-3.5 text-[#15202E]" strokeWidth={2.2} />
              <span>Connected</span>
            </>
          ) : (
            <>
              <UserPlus className="w-3.5 h-3.5 text-current" strokeWidth={2.2} />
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
}
