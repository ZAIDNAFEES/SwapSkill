import React, { useState, useEffect, useMemo, useCallback, useRef, Suspense } from "react";
import { UserProfile, DEFAULT_AVATAR, getUserProfilePhoto } from "../types";
import { useApp } from "../context/AppContext";
import { LoadingTransition } from "./SkeletonLoader";
import SmartImage from "./SmartImage";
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
  ArrowLeftRight,
  Loader2,
  Plus,
  Users,
  Swords,
  ChevronRight,
  Trophy,
  Clock,
} from "lucide-react";

const FaceOffExploreView = lazyWithRetry(
  () => import("./faceoff/FaceOffExploreView"),
  "FaceOffExploreView",
  "/src/components/faceoff/FaceOffExploreView.tsx"
);

const FaceOffBattleDetailModal = lazyWithRetry(
  () => import("./faceoff/FaceOffBattleDetailModal"),
  "FaceOffBattleDetailModal",
  "/src/components/faceoff/FaceOffBattleDetailModal.tsx"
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
  onSelectUser: (userId: string) => void;
}

export default function SearchView({ currentUserId, onSelectUser }: SearchViewProps) {
  const {
    firebaseUser,
    discoveryUsers,
    currentUserProfile,
    toggleFollow,
    setProfileInCache,
    profilesCache,
  } = useApp();

  const [pendingFaceOffId, setPendingFaceOffId] = useState<string | null>(() => {
    try {
      const id = safeLocalStorage.getItem("swap_pending_faceoff_id");
      return id && id.trim() ? id.trim() : null;
    } catch {
      return null;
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

  useEffect(() => {
    const syncPendingFaceOff = () => {
      try {
        const id = safeLocalStorage.getItem("swap_pending_faceoff_id");
        if (id && id.trim()) {
          setPendingFaceOffId(id.trim());
          setSearchQuery("");
          safeLocalStorage.removeItem("swap_pending_faceoff_id");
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
    syncPendingFaceOff();
    syncPendingChallenge();
    window.addEventListener("swapskill:open-faceoff", syncPendingFaceOff);
    window.addEventListener("swapskill:open-challenge", syncPendingChallenge);
    return () => {
      window.removeEventListener("swapskill:open-faceoff", syncPendingFaceOff);
      window.removeEventListener("swapskill:open-challenge", syncPendingChallenge);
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
    } catch (_) {}
  }, []);

  // Debounce the search query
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

    if (searchTab === "people") {
      setIsSearching(true);
    }
    const handler = setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 250);

    return () => clearTimeout(handler);
  }, [searchQuery, searchTab]);

  const saveSearch = useCallback((term: string) => {
    const cleanTerm = term.trim();
    if (!cleanTerm) return;
    setRecentSearches((prev) => {
      const filtered = prev.filter((t) => t.toLowerCase() !== cleanTerm.toLowerCase());
      const updated = [cleanTerm, ...filtered].slice(0, 5);
      try {
        safeLocalStorage.setItem("swap_recent_searches", JSON.stringify(updated));
      } catch (_) {}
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
    isSearchMode && searchTab === "people" && isSearching && processedUsers.length === 0;
  const isFaceOffLoading =
    isSearchMode && searchTab === "faceoffs" && loadingFaceOffSearch && faceOffPool.length === 0;

  const activeResultCount =
    searchTab === "people" ? processedUsers.length : displayedFaceOffs.length;
  const activeIsLoading = searchTab === "people" ? isPeopleLoading : isFaceOffLoading;

  return (
    <div className="flex flex-col min-h-full bg-[#F7F4EE] text-[#0D0D0F] font-sans pb-28 relative w-full overflow-x-clip">
      {/* Seamless Sticky Header + Spotlight Search Bar */}
      <header
        className={`px-4 sm:px-6 lg:px-8 bg-[#F7F4EE]/92 backdrop-blur-md sticky top-0 z-20 flex flex-col gap-2.5 w-full ${
          isSearchMode ? "border-b border-[#E6E1D6] pb-0" : "pb-2"
        }`}
        style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 12px)" }}
      >
        <div className="max-w-6xl mx-auto w-full flex justify-between items-center gap-3">
          <div className="flex items-baseline gap-2.5 min-w-0">
            <h1 className="text-[21px] sm:text-[22px] font-bold text-[#0D0D0F] tracking-[-0.025em] whitespace-nowrap leading-none">
              {isSearchMode ? "Search" : "Skill Face-Off"}
            </h1>
            {isSearchMode && !activeIsLoading && (
              <span className="text-[12.5px] font-medium text-[#71717A] tabular-nums whitespace-nowrap">
                {activeResultCount} {activeResultCount === 1 ? "result" : "results"}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              if (isSearchMode) setSearchQuery("");
              setCreateTriggerCount((c) => c + 1);
            }}
            className="h-9 px-3.5 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13px] font-semibold inline-flex items-center gap-1.5 shadow-[0_1px_2px_rgba(13,13,15,0.12)] transition cursor-pointer whitespace-nowrap shrink-0 active:scale-[0.98]"
          >
            <Plus className="w-3.5 h-3.5 text-[#C9A96E] shrink-0" />
            <span>Create</span>
          </button>
        </div>

        {/* Crisp Elevated Search Input */}
        <div className="max-w-6xl mx-auto w-full relative">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#71717A] pointer-events-none" />
          <input
            id="search-input-field"
            type="text"
            placeholder="Search people, skills, or face-offs..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full h-10 pl-10 pr-11 bg-[#FFFFFF] border border-[#E5E0D5] hover:border-[#D6CFC0] focus:border-[#0D0D0F] rounded-xl text-[13.5px] focus:outline-none text-[#0D0D0F] placeholder-[#8A8A93] shadow-[0_1px_2px_rgba(13,13,15,0.03)] transition"
          />
          {searchQuery && (
            <button
              id="search-clear-btn"
              type="button"
              onClick={() => setSearchQuery("")}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-lg bg-[#F2EFE8] hover:bg-[#E8E2D5] flex items-center justify-center text-[#52525B] hover:text-[#0D0D0F] transition cursor-pointer"
              title="Clear search"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Two Clean Search Options: People | Face-Offs */}
        {isSearchMode && (
          <nav
            aria-label="Search categories"
            className="max-w-6xl mx-auto w-full grid grid-cols-2 -mb-px"
          >
            <button
              id="search-tab-people"
              type="button"
              onClick={() => setSearchTab("people")}
              className={`min-h-[44px] flex items-center justify-center gap-2 text-[13.5px] font-semibold border-b-2 transition cursor-pointer ${
                searchTab === "people"
                  ? "border-[#0D0D0F] text-[#0D0D0F]"
                  : "border-transparent text-[#71717A] hover:text-[#0D0D0F]"
              }`}
            >
              <Users className="w-4 h-4 shrink-0" />
              <span>People</span>
              {!isPeopleLoading && (
                <span
                  className={`text-[11.5px] font-medium tabular-nums ${
                    searchTab === "people" ? "text-[#71717A]" : "text-[#A1A1AA]"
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
              className={`min-h-[44px] flex items-center justify-center gap-2 text-[13.5px] font-semibold border-b-2 transition cursor-pointer ${
                searchTab === "faceoffs"
                  ? "border-[#0D0D0F] text-[#0D0D0F]"
                  : "border-transparent text-[#71717A] hover:text-[#0D0D0F]"
              }`}
            >
              <Swords
                className={`w-4 h-4 shrink-0 ${
                  searchTab === "faceoffs" ? "text-[#9A7A42]" : ""
                }`}
              />
              <span>Face-Offs</span>
              {faceOffPoolLoadedAt > 0 && !isFaceOffLoading && (
                <span
                  className={`text-[11.5px] font-medium tabular-nums ${
                    searchTab === "faceoffs" ? "text-[#71717A]" : "text-[#A1A1AA]"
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
                  <div className="w-12 h-12 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center mb-4 text-rose-600">
                    <AlertCircle className="w-5 h-5" />
                  </div>
                  <h3 className="text-[15px] font-semibold text-[#0D0D0F] mb-1">
                    Couldn't load results
                  </h3>
                  <p className="text-[#71717A] text-[13px] leading-relaxed mb-4">{searchError}</p>
                  <button
                    type="button"
                    onClick={retrySearch}
                    className="h-11 px-4 rounded-xl bg-[#0D0D0F] text-[#F7F4EE] text-[13px] font-medium flex items-center gap-2 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Try again</span>
                  </button>
                </div>
              ) : processedUsers.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center py-14 px-6 max-w-md mx-auto bg-[#FFFFFF] border border-[#E8E4DB] rounded-2xl mt-2">
                  <div className="w-11 h-11 rounded-full bg-[#F7F4EE] flex items-center justify-center mb-3.5">
                    <Users className="w-5 h-5 text-[#71717A]" strokeWidth={1.8} />
                  </div>
                  <h3 className="text-[15px] font-semibold text-[#0D0D0F] mb-1">
                    No matching people
                  </h3>
                  <p className="text-[#71717A] text-[13px] leading-relaxed mb-4">
                    No profiles matched "{searchQuery.trim()}". Try another name, @username, or check live competitions.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSearchTab("faceoffs")}
                      className="h-11 px-4 rounded-xl bg-[#0D0D0F] text-[#F7F4EE] text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Swords className="w-3.5 h-3.5 text-[#C9A96E]" />
                      <span>Search Face-Offs</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      className="h-11 px-4 rounded-xl bg-[#F7F4EE] border border-[#E2DDD2] text-[#0D0D0F] text-[13px] font-medium cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-3.5 pb-12">
                  {isSearching && (
                    <div className="flex items-center gap-2 text-[12px] text-[#71717A]">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#C9A96E]" />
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
                  <div className="w-12 h-12 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center mb-4 text-rose-600">
                    <AlertCircle className="w-5 h-5" />
                  </div>
                  <h3 className="text-[15px] font-semibold text-[#0D0D0F] mb-1">
                    Couldn't load competitions
                  </h3>
                  <p className="text-[#71717A] text-[13px] leading-relaxed mb-4">
                    {faceOffSearchError}
                  </p>
                  <button
                    type="button"
                    onClick={retrySearch}
                    className="h-11 px-4 rounded-xl bg-[#0D0D0F] text-[#F7F4EE] text-[13px] font-medium flex items-center gap-2 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Try again</span>
                  </button>
                </div>
              ) : matchedFaceOffsAll.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center py-14 px-6 max-w-md mx-auto bg-[#FFFFFF] border border-[#E8E4DB] rounded-2xl mt-2">
                  <div className="w-11 h-11 rounded-full bg-[#F7F4EE] flex items-center justify-center mb-3.5">
                    <Swords className="w-5 h-5 text-[#9A7A42]" strokeWidth={1.8} />
                  </div>
                  <h3 className="text-[15px] font-semibold text-[#0D0D0F] mb-1">
                    No matching Face-Offs
                  </h3>
                  <p className="text-[#71717A] text-[13px] leading-relaxed mb-4">
                    No active or past competitions matched "{searchQuery.trim()}". Try another skill or search people instead.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSearchTab("people")}
                      className="h-11 px-4 rounded-xl bg-[#0D0D0F] text-[#F7F4EE] text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Users className="w-3.5 h-3.5 text-[#C9A96E]" />
                      <span>Search People</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      className="h-11 px-4 rounded-xl bg-[#F7F4EE] border border-[#E2DDD2] text-[#0D0D0F] text-[13px] font-medium cursor-pointer"
                    >
                      Back to Arena
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-3.5 pb-12">
                  {/* Minimal Filter Strip to narrow Live Voting or Open Spots with 0 extra reads */}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-4">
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
                            className={`py-1 text-[12.5px] transition cursor-pointer inline-flex items-center gap-1.5 ${
                              active
                                ? "text-[#0D0D0F] font-semibold"
                                : "text-[#71717A] font-medium hover:text-[#0D0D0F]"
                            }`}
                          >
                            <span>{opt.label}</span>
                            <span className="tabular-nums text-[11.5px] text-[#71717A]">
                              {opt.count}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {loadingFaceOffSearch && (
                      <div className="flex items-center gap-1.5 text-[12px] text-[#71717A]">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#C9A96E]" />
                        <span>Refreshing...</span>
                      </div>
                    )}
                  </div>

                  {displayedFaceOffs.length === 0 ? (
                    <div className="bg-[#FFFFFF] border border-[#E8E4DB] rounded-2xl p-8 text-center">
                      <p className="text-[14px] font-semibold text-[#0D0D0F] mb-1">
                        No {faceOffSubFilter === "voting" ? "live voting" : "open"} competitions for "{searchQuery.trim()}"
                      </p>
                      <button
                        type="button"
                        onClick={() => setFaceOffSubFilter("all")}
                        className="mt-2 h-9 px-3.5 rounded-lg bg-[#F7F4EE] border border-[#E2DDD2] text-[12.5px] font-semibold text-[#0D0D0F] cursor-pointer"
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
                          onOpen={() => setActiveSearchBattle(battle)}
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
        <Suspense
          fallback={
            <div className="flex-1 flex items-center justify-center py-20">
              <Loader2 className="w-6 h-6 animate-spin text-[#9A7A42]" />
            </div>
          }
        >
          <FaceOffExploreView
            currentUserId={currentUserId}
            currentUserEmail={firebaseUser?.email}
            currentUserProfile={me}
            discoveryUsers={discoveryUsers}
            initialBattleId={pendingFaceOffId}
            initialOpponent={pendingChallengeOpponent}
            createTriggerCount={createTriggerCount}
            onClearInitialBattleId={() => setPendingFaceOffId(null)}
            onClearInitialOpponent={() => setPendingChallengeOpponent(null)}
            onSelectUser={onSelectUser}
          />
        </Suspense>
      </div>

      {/* Battle Detail Modal opened directly from Face-Off Search Results */}
      {activeSearchBattle && (
        <Suspense fallback={null}>
          <FaceOffBattleDetailModal
            battleId={activeSearchBattle.id}
            initialBattle={activeSearchBattle}
            currentUserId={currentUserId}
            currentUserEmail={firebaseUser?.email}
            onClose={() => setActiveSearchBattle(null)}
            onSelectUser={(uid) => {
              setActiveSearchBattle(null);
              onSelectUser(uid);
            }}
            onBattleMutated={handleSearchBattleMutated}
            onRematch={(b) => {
              const otherUid = b.creatorId === currentUserId ? b.opponentId : b.creatorId;
              const otherName = b.creatorId === currentUserId ? b.opponentName : b.creatorName;
              const otherPhoto = b.creatorId === currentUserId ? b.opponentPhoto : b.creatorPhoto;
              setActiveSearchBattle(null);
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
          text: "text-[#71717A]",
          time: "Ended",
          cta: "Results",
        }
      : {
          label: "Voting Live",
          text: "text-emerald-700",
          time: formatSearchBattleTimeLeft(battle.votingEndsAtMs),
          cta: "Vote",
        }
    : isOpen
    ? {
        label: "Open Spot",
        text: "text-[#9A7A42]",
        time: formatSearchBattleTimeLeft(battle.submissionDeadlineMs),
        cta: "Join 1v1",
      }
    : isCompleted
    ? {
        label: "Completed",
        text: "text-[#52525B]",
        time: "",
        cta: "Results",
      }
    : {
        label: battle.status === "judging" ? "Judging" : "In Progress",
        text: "text-[#71717A]",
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
      className="bg-[#FFFFFF] rounded-2xl border border-[#E8E4DB] hover:border-[#D8D2C5] p-3.5 sm:p-4 flex items-center gap-3.5 cursor-pointer transition shadow-2xs group"
    >
      {/* Split Thumbnail Preview for Live/Completed OR Clean Avatar Matchup for Open/Active */}
      {hasCoverPair ? (
        <div className="relative w-20 h-20 rounded-xl overflow-hidden grid grid-cols-2 gap-px bg-[#E8E4DB] border border-[#E8E4DB] shrink-0">
          <img
            src={battle.thumbnailA}
            alt={battle.creatorName}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={(e) => {
              e.currentTarget.src = battle.creatorPhoto || DEFAULT_AVATAR;
            }}
            className="w-full h-full object-cover bg-[#F2EFE8]"
          />
          <img
            src={battle.thumbnailB}
            alt={battle.opponentName || "Opponent"}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={(e) => {
              e.currentTarget.src = battle.opponentPhoto || DEFAULT_AVATAR;
            }}
            className="w-full h-full object-cover bg-[#F2EFE8]"
          />
          <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 px-1 py-0.5 rounded bg-[#0D0D0F]/85 text-[#F7F4EE] text-[9px] font-bold tracking-wider">
            VS
          </span>
        </div>
      ) : (
        <div className="w-20 h-20 rounded-xl bg-[#F7F4EE] border border-[#E8E4DB] flex flex-col items-center justify-center gap-1.5 shrink-0 px-1.5">
          <div className="flex items-center -space-x-2">
            <img
              src={battle.creatorPhoto || DEFAULT_AVATAR}
              alt={battle.creatorName}
              referrerPolicy="no-referrer"
              onError={(e) => {
                e.currentTarget.src = DEFAULT_AVATAR;
              }}
              className="w-8 h-8 rounded-full object-cover border-2 border-[#FFFFFF] bg-[#F2EFE8]"
            />
            {battle.opponentId ? (
              <img
                src={battle.opponentPhoto || DEFAULT_AVATAR}
                alt={battle.opponentName || "Opponent"}
                referrerPolicy="no-referrer"
                onError={(e) => {
                  e.currentTarget.src = DEFAULT_AVATAR;
                }}
                className="w-8 h-8 rounded-full object-cover border-2 border-[#FFFFFF] bg-[#F2EFE8]"
              />
            ) : (
              <div className="w-8 h-8 rounded-full border-2 border-dashed border-[#C9A96E] bg-[#FFFFFF] flex items-center justify-center text-[12px] font-semibold text-[#9A7A42]">
                +
              </div>
            )}
          </div>
          <span className="text-[10px] font-semibold text-[#71717A] tracking-tight truncate max-w-full">
            {isOpen ? "1v1 Open" : "Face-Off"}
          </span>
        </div>
      )}

      {/* Content */}
      <div className="min-w-0 flex-1 flex flex-col gap-1">
        <div className="flex items-center gap-1.5 text-[11.5px] font-semibold">
          <span className={statusConfig.text}>{statusConfig.label}</span>
          {statusConfig.time && (
            <span className="text-[#71717A] font-medium tabular-nums inline-flex items-center gap-1 truncate">
              <span>·</span>
              <Clock className="w-3 h-3 shrink-0" />
              <span>{statusConfig.time}</span>
            </span>
          )}
        </div>

        <h3 className="text-[14.5px] font-semibold text-[#0D0D0F] group-hover:text-[#9A7A42] transition-colors truncate leading-snug">
          {battle.challengeTitle}
        </h3>

        <p className="text-[12px] text-[#71717A] truncate">
          {battle.skillName} · <span className="capitalize">{battle.difficulty}</span> · {formatLabel}
        </p>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="text-[12px] font-medium text-[#52525B] truncate">
            {creatorFirst} vs {opponentFirst || "Open Challenger"}
          </span>

          {(isVoting || isCompleted) ? (
            <span className="text-[11.5px] font-semibold text-[#0D0D0F] tabular-nums shrink-0 inline-flex items-center gap-1">
              {isCompleted && battle.winnerId && <Trophy className="w-3 h-3 text-[#C9A96E]" />}
              {battle.totalVotes || 0} {(battle.totalVotes || 0) === 1 ? "vote" : "votes"}
            </span>
          ) : null}
        </div>
      </div>

      {/* Action Cue */}
      <div className="shrink-0 flex items-center">
        <span className="h-8 px-2.5 rounded-lg bg-[#F7F4EE] group-hover:bg-[#0D0D0F] border border-[#E8E4DB] group-hover:border-[#0D0D0F] text-[#0D0D0F] group-hover:text-[#F7F4EE] text-[12px] font-semibold inline-flex items-center gap-0.5 transition whitespace-nowrap">
          <span>{statusConfig.cta}</span>
          <ChevronRight className="w-3.5 h-3.5" />
        </span>
      </div>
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

  const displayName =
    user.fullName ||
    user.displayName ||
    (user as any).name ||
    (user.username ? `@${user.username}` : "SwapSkill Member");
  const photoSrc = getUserProfilePhoto(user);

  return (
    <article
      id={`search-user-row-${user.uid}`}
      onClick={() => onSelectUser(user.uid)}
      className="bg-[#FFFFFF] rounded-2xl border border-[#E8E4DB] hover:border-[#D8D2C5] p-4 sm:p-5 flex flex-col justify-between gap-3.5 cursor-pointer transition shadow-2xs group"
    >
      {/* Identity & Unboxed Rating Row */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <SmartImage
            src={photoSrc}
            alt={displayName}
            fallbackType="profile"
            fullName={displayName}
            sizeType="thumbnail"
            className="w-12 h-12 rounded-full border border-[#E8E4DB] bg-[#F2EFE8] object-cover shrink-0"
          />

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1 min-w-0">
              <h3 className="font-semibold text-[15px] text-[#0D0D0F] group-hover:text-[#9A7A42] transition-colors truncate leading-snug">
                {displayName}
              </h3>
              {isProfileVerified(user) && (
                <BadgeCheck className="w-4 h-4 text-[#C9A96E] shrink-0" />
              )}
            </div>

            {metaLine && (
              <p className="text-[12px] text-[#71717A] truncate mt-0.5">
                {metaLine}
              </p>
            )}
          </div>
        </div>

        {hasRealRating ? (
          <div className="flex items-center gap-1 text-[12px] font-semibold text-[#0D0D0F] shrink-0 tabular-nums pt-0.5">
            <Star className="w-3.5 h-3.5 fill-[#C9A96E] text-[#C9A96E]" />
            <span>{user.rating!.toFixed(1)}</span>
            <span className="text-[#71717A] font-normal">({user.reviewCount})</span>
          </div>
        ) : (user.sessionsCount || 0) > 0 ? (
          <span className="text-[12px] text-[#71717A] font-medium shrink-0 tabular-nums pt-0.5">
            {user.sessionsCount} {user.sessionsCount === 1 ? "swap" : "swaps"}
          </span>
        ) : null}
      </div>

      {/* Bio snippet */}
      {user.bio && (
        <p className="text-[13px] text-[#52525B] line-clamp-2 leading-relaxed font-normal">
          {user.bio}
        </p>
      )}

      {/* Clean Zero-Pill Exchange Strip */}
      {(primaryTeach || primaryLearn) && (
        <div className="rounded-xl bg-[#F7F4EE] px-3.5 py-2.5 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
          <div className="min-w-0">
            <span className="block text-[11px] font-medium text-[#71717A]">
              Teaches
            </span>
            <p className="text-[13px] font-semibold text-[#0D0D0F] truncate mt-0.5">
              {primaryTeach || "Open to share"}
              {extraTeachCount > 0 && (
                <span className="text-[#71717A] font-normal"> +{extraTeachCount}</span>
              )}
            </p>
          </div>

          <ArrowLeftRight className="w-3.5 h-3.5 text-[#C9A96E] shrink-0" />

          <div className="min-w-0 text-right">
            <span className="block text-[11px] font-medium text-[#71717A]">
              Learns
            </span>
            <p className="text-[13px] font-semibold text-[#0D0D0F] truncate mt-0.5">
              {primaryLearn || "Open"}
              {extraLearnCount > 0 && (
                <span className="text-[#71717A] font-normal"> +{extraLearnCount}</span>
              )}
            </p>
          </div>
        </div>
      )}

      {/* Clear Hierarchy Action Footer */}
      <div className="flex items-center gap-2 pt-0.5 mt-auto">
        <button
          type="button"
          onClick={handleFollowClick}
          disabled={followLoading}
          className={`flex-1 h-10 px-4 rounded-xl text-[13px] font-semibold transition active:scale-[0.98] cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-60 ${
            isFollowingLocal
              ? "bg-[#F2EFE8] hover:bg-[#EAE5DA] text-[#0D0D0F] border border-[#E2DDD2]"
              : "bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] border border-[#0D0D0F]"
          }`}
        >
          {followLoading ? (
            <Loader2 className={`w-3.5 h-3.5 animate-spin ${isFollowingLocal ? "text-[#52525B]" : "text-[#F7F4EE]"}`} />
          ) : isFollowingLocal ? (
            <>
              <UserCheck className="w-3.5 h-3.5 text-[#52525B]" strokeWidth={2.1} />
              <span>Connected</span>
            </>
          ) : (
            <>
              <UserPlus className="w-3.5 h-3.5 text-[#F7F4EE]" strokeWidth={2.1} />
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
          className="h-10 px-4 rounded-xl text-[13px] font-semibold bg-[#FFFFFF] border border-[#E2DDD2] text-[#0D0D0F] hover:bg-[#FAF8F4] transition active:scale-[0.98] cursor-pointer flex items-center justify-center shrink-0 whitespace-nowrap"
        >
          Profile
        </button>
      </div>
    </article>
  );
}
