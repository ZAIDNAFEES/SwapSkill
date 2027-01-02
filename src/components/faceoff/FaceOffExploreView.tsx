import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Swords,
  Loader2,
  BadgeCheck,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Clock,
  TrendingUp,
  TrendingDown,
  Trophy,
  Plus,
  ArrowLeft,
  Bookmark,
  Share2,
  Film,
  Sparkles,
} from "lucide-react";
import { UserProfile } from "../../types";
import { resolveUserAvatarUrl } from "../../utils/avatar";
import { groupMyFaceOffBattles, normalizeFaceOffSkillKey } from "../../../server/faceOffLogic";
import {
  cancelFaceOffBattle,
  fetchExploreFaceOffBattlesPage,
  fetchFaceOffProfile,
  fetchFaceOffRankingsSnapshot,
  fetchFaceOffSkillCatalog,
  fetchMyFaceOffBattles,
  fetchMyXpLedger,
  fetchOpenFaceOffBattles,
  getCachedExploreFaceOffBattles,
  getCachedFaceOffProfile,
  getCachedFaceOffRankingsSnapshot,
  getCachedFaceOffSkillCatalog,
  getCachedMyFaceOffBattles,
  getCachedOpenFaceOffBattles,
  isFaceOffVotingClosed,
  respondToFaceOffBattle,
  subscribeFaceOffMutated,
  subscribeFaceOffSkillLeaderboard,
  subscribeOpenFaceOffBattles,
  subscribeSavedFaceOffChallenges,
  toggleSaveFaceOffChallenge,
  type FaceOffRankingsSnapshot,
} from "../../services/faceOffService";
import type {
  FaceOffBattle,
  FaceOffProfile,
  FaceOffRankedEntry,
  FaceOffRankingsPeriod,
  FaceOffSubmissionFormat,
  FaceOffXpLedgerEntry,
} from "../../types/faceOff";
import { UserAvatar } from "../UserAvatar";
import { useTabActive } from "../../context/TabVisibilityContext";
import CreateFaceOffModal from "./CreateFaceOffModal";
import FaceOffShareModal from "./FaceOffShareModal";
import FaceOffVerticalFeedViewer, {
  captureScrollSnapshot,
  restoreScrollSnapshot,
  type ScrollSnapshot,
} from "./FaceOffVerticalFeedViewer";
import {
  FaceOffButton,
  FaceOffCard,
  FaceOffEmptyState,
  FaceOffLeaderboardRow,
  FaceOffNavTabs,
  FaceOffSelect,
  FaceOffSkeleton,
  FaceOffStatCell,
} from "./FaceOffUI";

interface FaceOffExploreViewProps {
  currentUserId: string;
  currentUserEmail?: string | null;
  currentUserProfile: UserProfile | null;
  discoveryUsers: UserProfile[];
  initialBattleId?: string | null;
  initialOpenComments?: boolean;
  initialOpponent?: UserProfile | null;
  initialRankingsSkill?: { skillKey: string; skillName: string } | null;
  createTriggerCount?: number;
  searchFilter?: string;
  isHubVisible?: boolean;
  onClearInitialBattleId?: () => void;
  onClearInitialOpponent?: () => void;
  onClearInitialRankingsSkill?: () => void;
  onSelectUser: (uid: string) => void;
}

type FaceOffSection = "explore" | "open" | "my_battles" | "rankings";
type FaceOffTopTab = "explore" | "my_battles" | "rankings";
type OpenFormatFilter = "all" | FaceOffSubmissionFormat;
type RankingsSortMode = "xp" | "win_rate" | "wins";

const OPEN_FORMAT_OPTIONS: Array<{ id: OpenFormatFilter; label: string }> = [
  { id: "all", label: "All Formats" },
  { id: "image", label: "Visual" },
  { id: "text", label: "Written" },
  { id: "link", label: "Live Build" },
];

const RANKINGS_PERIOD_OPTIONS: Array<{ id: FaceOffRankingsPeriod; label: string }> = [
  { id: "all", label: "All Time" },
  { id: "monthly", label: "30 Days" },
  { id: "weekly", label: "7 Days" },
];

const RANKINGS_SORT_OPTIONS: Array<{ id: RankingsSortMode; label: string }> = [
  { id: "xp", label: "By XP" },
  { id: "win_rate", label: "Win Rate" },
  { id: "wins", label: "Wins" },
];

function formatTimeRemaining(targetMs?: number | null): string {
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
  return `${Math.max(1, mins)}m left`;
}

function getWinRateNumber(wins: number, totalBattles: number): number | null {
  if (!totalBattles || totalBattles <= 0) return null;
  return Math.round((wins / totalBattles) * 100);
}

function getWinRateLabel(wins: number, totalBattles: number): string {
  const rate = getWinRateNumber(wins, totalBattles);
  return rate === null ? "—" : `${rate}%`;
}

function isUserVerified(u: UserProfile | null | undefined): boolean {
  if (!u) return false;
  const raw = u as unknown as { verified?: unknown; verificationStatus?: unknown };
  return raw.verified === true || raw.verified === "true" || raw.verificationStatus === "approved";
}

export default function FaceOffExploreView({
  currentUserId,
  currentUserEmail,
  currentUserProfile,
  discoveryUsers,
  initialBattleId,
  initialOpenComments = false,
  initialOpponent = null,
  initialRankingsSkill = null,
  createTriggerCount = 0,
  searchFilter = "",
  isHubVisible = true,
  onClearInitialBattleId,
  onClearInitialOpponent,
  onClearInitialRankingsSkill,
  onSelectUser,
}: FaceOffExploreViewProps) {
  const [section, setSection] = useState<FaceOffSection>("explore");
  const [openFormatFilter, setOpenFormatFilter] = useState<OpenFormatFilter>("all");
  const [showArchivedHistory, setShowArchivedHistory] = useState(false);

  const [exploreBattles, setExploreBattles] = useState<FaceOffBattle[]>(
    () => getCachedExploreFaceOffBattles() || []
  );
  const [openBattles, setOpenBattles] = useState<FaceOffBattle[]>(
    () => getCachedOpenFaceOffBattles() || []
  );
  const [myBattles, setMyBattles] = useState<FaceOffBattle[]>(
    () => getCachedMyFaceOffBattles(currentUserId) || []
  );
  const [rankingsPeriod, setRankingsPeriod] = useState<FaceOffRankingsPeriod>("all");
  const [rankingsSkill, setRankingsSkill] = useState<string>("all");
  const [skillCatalog, setSkillCatalog] = useState<
    Array<{ skillSlug: string; skillKey: string; skillName: string; totalRankedCount: number }>
  >(() => getCachedFaceOffSkillCatalog() || []);
  const [rankingsSnapshot, setRankingsSnapshot] = useState<FaceOffRankingsSnapshot | null>(
    () => getCachedFaceOffRankingsSnapshot(currentUserId, { period: "all" })
  );
  const [rankingsError, setRankingsError] = useState<string | null>(null);
  const [myFaceOffProfile, setMyFaceOffProfile] = useState<FaceOffProfile | null>(
    () => getCachedFaceOffProfile(currentUserId)
  );
  const [myXpLedger, setMyXpLedger] = useState<{
    entries: FaceOffXpLedgerEntry[];
    ledgerXpSum: number;
    ledgerBattleCount: number;
    matchesProfile: boolean;
  } | null>(null);
  const [showXpHistory, setShowXpHistory] = useState(false);
  const [loadingXpLedger, setLoadingXpLedger] = useState(false);

  const [loadingSections, setLoadingSections] = useState<Record<FaceOffSection, boolean>>(() => ({
    explore: !getCachedExploreFaceOffBattles(),
    open: !getCachedOpenFaceOffBattles(),
    my_battles: !getCachedMyFaceOffBattles(currentUserId),
    rankings: !getCachedFaceOffRankingsSnapshot(currentUserId, { period: "all" }),
  }));
  const [loadedSections, setLoadedSections] = useState<Record<FaceOffSection, boolean>>(() => ({
    explore: Boolean(getCachedExploreFaceOffBattles()),
    open: Boolean(getCachedOpenFaceOffBattles()),
    my_battles: Boolean(getCachedMyFaceOffBattles(currentUserId)),
    rankings: Boolean(getCachedFaceOffRankingsSnapshot(currentUserId, { period: "all" })),
  }));
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const rankingsPeriodRef = useRef<FaceOffRankingsPeriod>(rankingsPeriod);
  rankingsPeriodRef.current = rankingsPeriod;
  const rankingsSkillRef = useRef<string>(rankingsSkill);
  rankingsSkillRef.current = rankingsSkill;
  const [busyBattleId, setBusyBattleId] = useState<string | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [prefillOpponent, setPrefillOpponent] = useState<UserProfile | null>(null);
  const [prefillSkill, setPrefillSkill] = useState<string | null>(null);
  const [prefillMode, setPrefillMode] = useState<"direct" | "open" | undefined>(undefined);
  const [prefillFormat, setPrefillFormat] = useState<FaceOffSubmissionFormat | undefined>(undefined);
  const [rankingsSort, setRankingsSort] = useState<RankingsSortMode>("xp");
  const [activeBattleId, setActiveBattleId] = useState<string | null>(initialBattleId || null);
  const [openCommentsTargetId, setOpenCommentsTargetId] = useState<string | null>(
    initialBattleId && initialOpenComments ? initialBattleId : null
  );
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  const [savedBattles, setSavedBattles] = useState<FaceOffBattle[]>([]);
  const [savingBattleIds, setSavingBattleIds] = useState<Record<string, boolean>>({});
  const [showSavedOnly, setShowSavedOnly] = useState(false);
  const [shareBattle, setShareBattle] = useState<FaceOffBattle | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [exploreFeedLimit, setExploreFeedLimit] = useState<number>(40);
  const [hasMoreExploreFeed, setHasMoreExploreFeed] = useState<boolean>(true);
  const [loadingMoreExploreFeed, setLoadingMoreExploreFeed] = useState<boolean>(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const savedScrollRef = useRef<ScrollSnapshot | null>(null);

  const openBattleFeed = useCallback((battleId: string) => {
    savedScrollRef.current = captureScrollSnapshot(rootRef.current);
    setActiveBattleId(battleId);
  }, []);

  const closeBattleFeed = useCallback(() => {
    setActiveBattleId(null);
    setOpenCommentsTargetId(null);
    restoreScrollSnapshot(savedScrollRef.current);
    savedScrollRef.current = null;
  }, []);

  useEffect(() => {
    if (initialBattleId) {
      setOpenCommentsTargetId(initialOpenComments ? initialBattleId : null);
      openBattleFeed(initialBattleId);
      onClearInitialBattleId?.();
    }
  }, [initialBattleId, initialOpenComments, onClearInitialBattleId, openBattleFeed]);

  useEffect(() => {
    if (initialOpponent && initialOpponent.uid !== currentUserId) {
      setPrefillOpponent(initialOpponent);
      setPrefillSkill(initialOpponent.skillsToTeach?.[0] || null);
      setPrefillMode("direct");
      setPrefillFormat(undefined);
      setShowCreateModal(true);
      onClearInitialOpponent?.();
    }
  }, [initialOpponent, currentUserId, onClearInitialOpponent]);

  useEffect(() => {
    if (initialRankingsSkill?.skillKey) {
      const normalized = normalizeFaceOffSkillKey(initialRankingsSkill.skillKey);
      if (normalized) {
        setRankingsPeriod("all");
        setRankingsSkill(normalized);
        setSkillCatalog((prev) => {
          if (prev.some((s) => s.skillKey === normalized)) return prev;
          return [
            {
              skillSlug: normalized,
              skillKey: normalized,
              skillName: initialRankingsSkill.skillName || initialRankingsSkill.skillKey,
              totalRankedCount: 0,
            },
            ...prev,
          ];
        });
        setSection("rankings");
      }
      onClearInitialRankingsSkill?.();
    }
  }, [initialRankingsSkill, onClearInitialRankingsSkill]);

  useEffect(() => {
    if (createTriggerCount > 0) {
      setPrefillOpponent(null);
      setPrefillSkill(null);
      setPrefillMode(section === "open" ? "open" : undefined);
      setPrefillFormat(undefined);
      setShowCreateModal(true);
    }
  }, [createTriggerCount, section]);

  const loadSectionData = useCallback(
    async (
      targetSection: FaceOffSection,
      force = false,
      periodOverride?: FaceOffRankingsPeriod,
      skillOverride?: string
    ) => {
      setLoadingSections((prev) => (prev[targetSection] ? prev : { ...prev, [targetSection]: true }));
      setErrorMsg(null);
      if (targetSection === "rankings") {
        setRankingsError(null);
      }
      try {
        if (targetSection === "explore") {
          const targetLimit = force ? 40 : exploreFeedLimit;
          const page = await fetchExploreFaceOffBattlesPage({
            limitCount: targetLimit,
            forceRefresh: force,
          });
          setExploreBattles(page.items);
          setHasMoreExploreFeed(page.hasMore);
          if (force) setExploreFeedLimit(40);
          setLoadedSections((prev) => (prev.explore ? prev : { ...prev, explore: true }));
        } else if (targetSection === "open") {
          const list = await fetchOpenFaceOffBattles(force);
          setOpenBattles(list);
          setLoadedSections((prev) => (prev.open ? prev : { ...prev, open: true }));
        } else if (targetSection === "my_battles") {
          const [list, profile] = await Promise.all([
            fetchMyFaceOffBattles(currentUserId, force),
            fetchFaceOffProfile(currentUserId),
          ]);
          setMyBattles(list);
          setMyFaceOffProfile(profile);
          setLoadedSections((prev) => (prev.my_battles ? prev : { ...prev, my_battles: true }));
        } else if (targetSection === "rankings") {
          const targetPeriod = periodOverride || rankingsPeriodRef.current;
          const targetSkill = skillOverride !== undefined ? skillOverride : rankingsSkillRef.current;
          const [snapshot, catalog] = await Promise.all([
            fetchFaceOffRankingsSnapshot(currentUserId, {
              period: targetPeriod,
              skillKey: targetSkill === "all" ? undefined : targetSkill,
              forceRefresh: force,
            }),
            fetchFaceOffSkillCatalog(force),
          ]);
          setSkillCatalog((prev) => {
            if (targetSkill === "all" || catalog.some((c) => c.skillKey === targetSkill)) {
              return catalog;
            }
            const existingCustom = prev.find((c) => c.skillKey === targetSkill);
            return existingCustom ? [existingCustom, ...catalog] : catalog;
          });
          setRankingsSnapshot(snapshot);
          setLoadedSections((prev) => (prev.rankings ? prev : { ...prev, rankings: true }));
          if (snapshot.myProfile) {
            setMyFaceOffProfile(snapshot.myProfile);
          }
        }
      } catch (err: any) {
        const message = err?.message || "Could not load Skill Face-Off.";
        if (targetSection === "rankings") {
          setRankingsError(message);
        } else {
          setErrorMsg(message);
        }
      } finally {
        setLoadingSections((prev) =>
          !prev[targetSection] ? prev : { ...prev, [targetSection]: false }
        );
      }
    },
    [currentUserId, exploreFeedLimit]
  );

  const handleLoadMoreFeed = useCallback(async () => {
    if (loadingMoreExploreFeed || !hasMoreExploreFeed) return;
    setLoadingMoreExploreFeed(true);
    try {
      const nextCount = Math.min(240, Math.max(exploreFeedLimit + 25, exploreBattles.length + 25));
      const page = await fetchExploreFaceOffBattlesPage({
        limitCount: nextCount,
        forceRefresh: true,
      });
      setExploreBattles(page.items);
      setExploreFeedLimit(nextCount);
      setHasMoreExploreFeed(page.hasMore);
    } catch (err) {
      console.warn("Could not load additional Face-Off posts:", err);
    } finally {
      setLoadingMoreExploreFeed(false);
    }
  }, [loadingMoreExploreFeed, hasMoreExploreFeed, exploreFeedLimit, exploreBattles.length]);

  const isSectionLoading = loadingSections[section];
  const isSectionInitialLoading =
    isSectionLoading &&
    (section === "rankings" ? !rankingsSnapshot && !loadedSections.rankings : !loadedSections[section]);
  const isSectionRefreshing = isSectionLoading && !isSectionInitialLoading;

  useEffect(() => {
    void loadSectionData(section, false);
  }, [section, loadSectionData]);

  useEffect(() => {
    if (activeBattleId && !loadedSections.explore && !loadingSections.explore) {
      void loadSectionData("explore", false);
    }
  }, [activeBattleId, loadedSections.explore, loadingSections.explore, loadSectionData]);

  const isTabActive = useTabActive();

  useEffect(() => {
    if (!isTabActive || section !== "rankings" || rankingsPeriod !== "all" || rankingsSkill === "all") {
      return;
    }
    return subscribeFaceOffSkillLeaderboard(rankingsSkill, (lb) => {
      if (!lb) return;
      setRankingsSnapshot((prev) => {
        const entries = prev?.isMyAccountSuspended
          ? lb.entries.filter((e) => e.uid !== currentUserId)
          : lb.entries;
        const myEntry = currentUserId
          ? entries.find((e) => e.uid === currentUserId) || null
          : null;
        return {
          period: "all",
          skillKey: lb.skillKey,
          skillName: lb.skillName,
          entries,
          myProfile: prev?.myProfile || null,
          myEntry,
          myRank: myEntry?.rank ?? null,
          totalRankedCount: lb.totalRankedCount ?? entries.length,
          isMyAccountSuspended: Boolean(prev?.isMyAccountSuspended),
        };
      });
    });
  }, [isTabActive, section, rankingsPeriod, rankingsSkill, currentUserId]);

  useEffect(() => {
    if (section === "rankings" && showXpHistory && !myXpLedger && !loadingXpLedger && currentUserId) {
      setLoadingXpLedger(true);
      void fetchMyXpLedger(currentUserId)
        .then(setMyXpLedger)
        .catch(() => {
          setMyXpLedger({ entries: [], ledgerXpSum: 0, ledgerBattleCount: 0, matchesProfile: true });
        })
        .finally(() => setLoadingXpLedger(false));
    }
  }, [section, showXpHistory, myXpLedger, loadingXpLedger, currentUserId]);

  useEffect(() => {
    if (!isTabActive) return;
    return subscribeOpenFaceOffBattles({
      onData: (list) => {
        setOpenBattles(list);
        setLoadedSections((prev) => (prev.open ? prev : { ...prev, open: true }));
        setLoadingSections((prev) => (prev.open ? { ...prev, open: false } : prev));
      },
      onError: () => {
        // Best-effort real-time open challenges stream
      },
    });
  }, [isTabActive]);

  useEffect(() => {
    if (!currentUserId || !isTabActive) return;
    return subscribeSavedFaceOffChallenges(currentUserId, {
      onData: ({ savedIds: nextIds, battles: nextSavedBattles }) => {
        setSavedIds(nextIds);
        setSavedBattles(nextSavedBattles);
      },
    });
  }, [currentUserId, isTabActive]);

  const upsertBattleInState = useCallback(
    (updated: FaceOffBattle) => {
      setExploreBattles((prev) => {
        const exists = prev.some((b) => b.id === updated.id);
        if (updated.isPublic) {
          return exists
            ? prev.map((b) => (b.id === updated.id ? updated : b))
            : [updated, ...prev];
        }
        return exists ? prev.filter((b) => b.id !== updated.id) : prev;
      });

      setOpenBattles((prev) => {
        const exists = prev.some((b) => b.id === updated.id);
        if (updated.status === "open" && !updated.opponentId) {
          return exists
            ? prev.map((b) => (b.id === updated.id ? updated : b))
            : [updated, ...prev];
        }
        return exists ? prev.filter((b) => b.id !== updated.id) : prev;
      });

      setMyBattles((prev) => {
        const isParticipantOrJudge =
          updated.participantIds?.includes(currentUserId) ||
          updated.judgeIds?.includes(currentUserId);
        const exists = prev.some((b) => b.id === updated.id);
        if (isParticipantOrJudge) {
          return exists
            ? prev.map((b) => (b.id === updated.id ? updated : b))
            : [updated, ...prev];
        }
        return exists ? prev.filter((b) => b.id !== updated.id) : prev;
      });
    },
    [currentUserId]
  );

  useEffect(() => {
    return subscribeFaceOffMutated(upsertBattleInState);
  }, [upsertBattleInState]);

  const mySkillSet = useMemo(() => {
    const set = new Set<string>();
    currentUserProfile?.skillsToTeach?.forEach((s) => set.add(s.toLowerCase()));
    currentUserProfile?.skillsToLearn?.forEach((s) => set.add(s.toLowerCase()));
    return set;
  }, [currentUserProfile]);

  const suggestedChallengers = useMemo(() => {
    const seen = new Set<string>();
    const list: UserProfile[] = [];
    for (const u of discoveryUsers) {
      if (!u?.uid || u.uid === currentUserId || seen.has(u.uid)) continue;
      seen.add(u.uid);
      list.push(u);
      if (list.length >= 6) break;
    }
    return list;
  }, [discoveryUsers, currentUserId]);

  const filteredExploreBattles = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    const now = Date.now();

    const list = exploreBattles.filter((b) => {
      if (!q) return true;
      const hay = `${b.skillName} ${b.challengeTitle} ${b.creatorName} ${b.creatorUsername} ${b.opponentName || ""} ${b.opponentUsername || ""}`.toLowerCase();
      return hay.includes(q);
    });

    return [...list].sort((a, b) => {
      const aMatch = mySkillSet.has(a.skillNameLower) ? 1 : 0;
      const bMatch = mySkillSet.has(b.skillNameLower) ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      const aLive = a.status === "voting" && !isFaceOffVotingClosed(a, now) ? 1 : 0;
      const bLive = b.status === "voting" && !isFaceOffVotingClosed(b, now) ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;
      return (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
    });
  }, [exploreBattles, searchFilter, mySkillSet]);

  const filteredOpenBattles = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    return openBattles.filter((b) => {
      if (section === "open" && openFormatFilter !== "all" && b.submissionFormat !== openFormatFilter) {
        return false;
      }
      if (!q) return true;
      const hay = `${b.skillName} ${b.challengeTitle} ${b.description || ""} ${b.creatorName} ${b.creatorUsername || ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [openBattles, section, openFormatFilter, searchFilter]);

  const groupedMyBattles = useMemo(
    () => groupMyFaceOffBattles(myBattles, currentUserId),
    [myBattles, currentUserId]
  );

  const rankings: FaceOffRankedEntry[] = useMemo(
    () => rankingsSnapshot?.entries || [],
    [rankingsSnapshot]
  );

  const sortedRankings = useMemo(() => {
    if (rankings.length === 0) return [];
    const copy = [...rankings];
    if (rankingsSort === "win_rate") {
      copy.sort((a, b) => {
        const rateA = a.winRatePct ?? -1;
        const rateB = b.winRatePct ?? -1;
        if (rateB !== rateA) return rateB - rateA;
        if ((b.wins || 0) !== (a.wins || 0)) return (b.wins || 0) - (a.wins || 0);
        return a.rank - b.rank;
      });
    } else if (rankingsSort === "wins") {
      copy.sort((a, b) => {
        if ((b.wins || 0) !== (a.wins || 0)) return (b.wins || 0) - (a.wins || 0);
        return a.rank - b.rank;
      });
    } else {
      copy.sort((a, b) => a.rank - b.rank);
    }
    return copy;
  }, [rankings, rankingsSort]);

  const activeBattle = useMemo(() => {
    if (!activeBattleId) return null;
    return (
      exploreBattles.find((b) => b.id === activeBattleId) ||
      openBattles.find((b) => b.id === activeBattleId) ||
      myBattles.find((b) => b.id === activeBattleId) ||
      savedBattles.find((b) => b.id === activeBattleId) ||
      null
    );
  }, [activeBattleId, exploreBattles, openBattles, myBattles, savedBattles]);

  const feedBattles = useMemo(() => {
    const ordered: FaceOffBattle[] = [];
    const seen = new Set<string>();
    const pushUnique = (item: FaceOffBattle | null | undefined) => {
      if (!item || !item.id || seen.has(item.id)) return;
      seen.add(item.id);
      ordered.push(item);
    };

    const inPrimaryList =
      Boolean(activeBattle) &&
      (showSavedOnly
        ? savedBattles.some((b) => b.id === activeBattle!.id)
        : section === "my_battles"
        ? myBattles.some((b) => b.id === activeBattle!.id)
        : section === "open"
        ? filteredOpenBattles.some((b) => b.id === activeBattle!.id)
        : filteredExploreBattles.some((b) => b.id === activeBattle!.id));

    if (activeBattle && !inPrimaryList) {
      pushUnique(activeBattle);
    }

    if (showSavedOnly) {
      savedBattles.forEach(pushUnique);
    } else if (section === "my_battles") {
      myBattles.forEach(pushUnique);
    } else if (section === "open") {
      filteredOpenBattles.forEach(pushUnique);
    }

    filteredExploreBattles.forEach(pushUnique);
    openBattles.forEach(pushUnique);

    return ordered;
  }, [
    activeBattle,
    showSavedOnly,
    section,
    savedBattles,
    myBattles,
    filteredOpenBattles,
    filteredExploreBattles,
    openBattles,
  ]);

  const showQuickToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 2600);
  }, []);

  const handleToggleSaveBattle = useCallback(
    async (e: React.MouseEvent, battle: FaceOffBattle) => {
      e.stopPropagation();
      if (!currentUserId || savingBattleIds[battle.id]) return;
      const wasSaved = savedIds.has(battle.id);
      setSavingBattleIds((prev) => ({ ...prev, [battle.id]: true }));
      setSavedIds((prev) => {
        const next = new Set(prev);
        if (wasSaved) next.delete(battle.id);
        else next.add(battle.id);
        return next;
      });
      try {
        const nextSaved = await toggleSaveFaceOffChallenge(currentUserId, battle, wasSaved);
        showQuickToast(nextSaved ? "Saved to your Saved challenges." : "Removed from Saved.");
      } catch (err: any) {
        setSavedIds((prev) => {
          const next = new Set(prev);
          if (wasSaved) next.add(battle.id);
          else next.delete(battle.id);
          return next;
        });
        setErrorMsg(err?.message || "Could not update saved challenges.");
      } finally {
        setSavingBattleIds((prev) => ({ ...prev, [battle.id]: false }));
      }
    },
    [currentUserId, savedIds, savingBattleIds, showQuickToast]
  );

  const handleOpenShareBattle = useCallback((e: React.MouseEvent, battle: FaceOffBattle) => {
    e.stopPropagation();
    setShareBattle(battle);
  }, []);

  const openCreateFlow = (opts?: {
    opponent?: UserProfile | null;
    skill?: string | null;
    mode?: "direct" | "open";
    format?: FaceOffSubmissionFormat;
  }) => {
    setPrefillOpponent(opts?.opponent || null);
    setPrefillSkill(opts?.skill || null);
    setPrefillMode(opts?.mode);
    setPrefillFormat(opts?.format);
    setShowCreateModal(true);
  };

  const handleJoinOpenBattle = async (battleId: string) => {
    setBusyBattleId(battleId);
    setErrorMsg(null);
    try {
      const updated = await respondToFaceOffBattle(battleId, "join");
      upsertBattleInState(updated);
      openBattleFeed(battleId);
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not join open battle.");
    } finally {
      setBusyBattleId(null);
    }
  };

  const handleCancelOpenBattle = async (battleId: string) => {
    setBusyBattleId(battleId);
    setErrorMsg(null);
    try {
      const cancelled = await cancelFaceOffBattle(battleId);
      upsertBattleInState(cancelled);
      setConfirmCancelId(null);
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not cancel open battle.");
    } finally {
      setBusyBattleId(null);
    }
  };

  const handleInviteDecision = async (battleId: string, decision: "accept" | "decline") => {
    setBusyBattleId(battleId);
    setErrorMsg(null);
    try {
      const updated = await respondToFaceOffBattle(battleId, decision);
      upsertBattleInState(updated);
      if (decision === "accept") {
        openBattleFeed(battleId);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not respond to invitation.");
    } finally {
      setBusyBattleId(null);
    }
  };

  const handleRematchFromBattle = (battle: FaceOffBattle) => {
    const rivalId = battle.creatorId === currentUserId ? battle.opponentId : battle.creatorId;
    if (!rivalId) {
      setActiveBattleId(null);
      openCreateFlow({ skill: battle.skillName });
      return;
    }

    const fromCache = discoveryUsers.find((u) => u.uid === rivalId);
    const fallbackProfile: UserProfile =
      fromCache ||
      ({
        uid: rivalId,
        fullName:
          battle.creatorId === rivalId
            ? battle.creatorName
            : battle.opponentName || "Opponent",
        username:
          battle.creatorId === rivalId
            ? battle.creatorUsername
            : battle.opponentUsername || "",
        photoUrl:
          battle.creatorId === rivalId ? battle.creatorPhoto : battle.opponentPhoto || "",
        verified:
          battle.creatorId === rivalId
            ? Boolean(battle.creatorVerified)
            : Boolean(battle.opponentVerified),
        bio: "",
        skillsToTeach: [],
        skillsToLearn: [],
      } as UserProfile);

    setActiveBattleId(null);
    openCreateFlow({ opponent: fallbackProfile, skill: battle.skillName });
  };

  const markBrokenImage = (key: string) => {
    setBrokenImages((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  const renderBattleStatusLabel = (b: FaceOffBattle): { label: string; isActionable: boolean } => {
    const now = Date.now();
    if (b.judgeIds?.includes(currentUserId) && !b.judgeSubmittedIds?.includes(currentUserId)) {
      if (b.status === "voting" || b.status === "judging") {
        return { label: "Judge scorecard needed", isActionable: true };
      }
    }
    if (b.status === "pending_invite") {
      return b.submissionDeadlineMs <= now
        ? { label: "Invite expired", isActionable: false }
        : { label: `Awaiting ${b.opponentName || "opponent"}`, isActionable: false };
    }
    if (b.status === "open") {
      return b.submissionDeadlineMs <= now
        ? { label: "Open spot expired", isActionable: false }
        : { label: "Awaiting challenger", isActionable: false };
    }
    if (b.status === "submitting") {
      if (b.submissionDeadlineMs <= now) {
        return { label: "Submission closed", isActionable: false };
      }
      return b.submittedUserIds.includes(currentUserId)
        ? { label: "Entry saved · Waiting", isActionable: false }
        : { label: "Upload your entry", isActionable: true };
    }
    if (b.status === "voting") {
      if (isFaceOffVotingClosed(b, now)) {
        return { label: "Ready to finalize", isActionable: true };
      }
      return {
        label: `Voting live · ${formatTimeRemaining(b.votingEndsAtMs)}`,
        isActionable: false,
      };
    }
    if (b.status === "judging") {
      return { label: "In judging", isActionable: false };
    }
    if (b.status === "completed") {
      const xpMine =
        b.creatorId === currentUserId
          ? b.finalScores?.xpAwarded.creator
          : b.finalScores?.xpAwarded.opponent;
      const outcome =
        b.winnerId === "draw"
          ? "Draw"
          : b.winnerId === currentUserId
          ? "You won"
          : "Completed";
      return {
        label: xpMine ? `${outcome} · +${xpMine} XP` : outcome,
        isActionable: false,
      };
    }
    if (b.status === "cancelled") {
      return { label: "Cancelled", isActionable: false };
    }
    if (b.status === "declined") {
      return { label: "Declined", isActionable: false };
    }
    return { label: "Expired", isActionable: false };
  };

  const renderExploreBattleTile = (battle: FaceOffBattle, index: number) => {
    const closed = isFaceOffVotingClosed(battle);
    const isLive = battle.status === "voting" && !closed;
    const isDone = battle.status === "completed";
    const creatorFirst = (battle.creatorName || "Creator").split(" ")[0];
    const opponentFirst = (battle.opponentName || "Challenger").split(" ")[0];
    const eager = index < 6;
    const isSaved = savedIds.has(battle.id);

    return (
      <div
        key={battle.id}
        role="button"
        tabIndex={0}
        onClick={() => openBattleFeed(battle.id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openBattleFeed(battle.id);
          }
        }}
        aria-label={`Open ${battle.challengeTitle}: ${creatorFirst} vs ${opponentFirst}`}
        className="group relative aspect-square w-full overflow-hidden rounded-[10px] sm:rounded-2xl bg-[#111827] shadow-[0_1px_4px_rgba(17,24,39,0.08)] hover:shadow-[0_12px_28px_-10px_rgba(17,24,39,0.28)] transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#163A63] cursor-pointer text-left"
      >
        {/* Split Competitor Thumbnails on Deep Obsidian Seam */}
        {battle.status === "open" && !battle.thumbnailA && !battle.thumbnailB ? (
          battle.referenceVideoUrl ? (
            <video
              src={battle.referenceVideoUrl}
              poster={battle.referenceImageUrl || undefined}
              muted
              loop
              playsInline
              autoPlay
              className="w-full h-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.04]"
            />
          ) : battle.referenceImageUrl && !brokenImages[`card-ref-${battle.id}`] ? (
            <img
              src={battle.referenceImageUrl}
              alt={battle.challengeTitle}
              referrerPolicy="no-referrer"
              loading={eager ? "eager" : "lazy"}
              onError={() => markBrokenImage(`card-ref-${battle.id}`)}
              className="w-full h-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.04]"
            />
          ) : (
            <div className="w-full h-full bg-gradient-to-br from-[#163A63] via-[#15253B] to-[#0F172A] flex flex-col items-center justify-center p-2.5 text-center">
              <Swords className="w-5 h-5 text-white/85 mb-1" />
              <span className="text-[10.5px] font-medium text-white/85 truncate max-w-full">
                {battle.skillName}
              </span>
            </div>
          )
        ) : (
          <div className="w-full h-full grid grid-cols-2 gap-px bg-black/35">
            {/* Competitor A */}
            <div className="relative w-full h-full bg-[#1C2331] overflow-hidden">
              {battle.thumbnailA && !brokenImages[`card-a-${battle.id}`] ? (
                <img
                  src={battle.thumbnailA}
                  alt={`${battle.creatorName} submission`}
                  referrerPolicy="no-referrer"
                  loading={eager ? "eager" : "lazy"}
                  onError={() => markBrokenImage(`card-a-${battle.id}`)}
                  className="w-full h-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.04]"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center bg-[#F3F4F6]">
                  <UserAvatar
                    userId={battle.creatorId}
                    src={battle.creatorPhoto}
                    name={battle.creatorName}
                    className="w-9 h-9 sm:w-11 sm:h-11 border border-black/[0.08]"
                  />
                </div>
              )}
            </div>

            {/* Competitor B */}
            <div className="relative w-full h-full bg-[#1C2331] overflow-hidden">
              {battle.thumbnailB && !brokenImages[`card-b-${battle.id}`] ? (
                <img
                  src={battle.thumbnailB}
                  alt={`${battle.opponentName || "Challenger"} submission`}
                  referrerPolicy="no-referrer"
                  loading={eager ? "eager" : "lazy"}
                  onError={() => markBrokenImage(`card-b-${battle.id}`)}
                  className="w-full h-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.04]"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center bg-[#F3F4F6]">
                  <UserAvatar
                    userId={battle.opponentId}
                    src={battle.opponentPhoto}
                    name={battle.opponentName || "Challenger"}
                    className="w-9 h-9 sm:w-11 sm:h-11 border border-black/[0.08]"
                  />
                </div>
              )}
            </div>
          </div>
        )}

        {/* Top-Left Share & Save Actions */}
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute top-1.5 left-1.5 sm:top-2 sm:left-2 z-10 flex items-center gap-1"
        >
          <button
            type="button"
            onClick={(e) => handleOpenShareBattle(e, battle)}
            aria-label={`Share ${battle.challengeTitle}`}
            className="w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-black/55 hover:bg-black/75 backdrop-blur-md text-white flex items-center justify-center transition cursor-pointer"
          >
            <Share2 className="w-3 h-3 sm:w-3.5 sm:h-3.5" strokeWidth={2} />
          </button>
          <button
            type="button"
            disabled={Boolean(savingBattleIds[battle.id])}
            onClick={(e) => void handleToggleSaveBattle(e, battle)}
            aria-label={isSaved ? `Unsave ${battle.challengeTitle}` : `Save ${battle.challengeTitle}`}
            className={`w-6 h-6 sm:w-7 sm:h-7 rounded-full backdrop-blur-md flex items-center justify-center transition cursor-pointer ${
              isSaved
                ? "bg-[#163A63]/95 text-white"
                : "bg-black/55 hover:bg-black/75 text-white"
            }`}
          >
            <Bookmark
              className="w-3 h-3 sm:w-3.5 sm:h-3.5"
              strokeWidth={2}
              fill={isSaved ? "currentColor" : "none"}
            />
          </button>
        </div>

        {/* Clean Top-Right Status Indicator (Live / Final / Open) */}
        <div className="pointer-events-none absolute top-1.5 right-1.5 sm:top-2 sm:right-2 flex items-center">
          {isLive ? (
            <span className="px-1.5 py-[3px] rounded-md bg-black/68 backdrop-blur-md text-white text-[9.5px] sm:text-[10.5px] font-semibold tracking-[0.01em] leading-none">
              Live
            </span>
          ) : isDone ? (
            <span className="px-1.5 py-[3px] rounded-md bg-black/68 backdrop-blur-md text-white text-[9.5px] sm:text-[10.5px] font-semibold tracking-[0.01em] leading-none inline-flex items-center gap-0.5">
              <Trophy className="w-2.5 h-2.5 shrink-0 hidden sm:block" strokeWidth={2.2} />
              <span>Final</span>
            </span>
          ) : battle.status === "open" ? (
            <span className="px-1.5 py-[3px] rounded-md bg-[#163A63]/88 backdrop-blur-md text-white text-[9.5px] sm:text-[10.5px] font-semibold tracking-[0.01em] leading-none">
              Open
            </span>
          ) : (
            <span className="px-1.5 py-[3px] rounded-md bg-black/60 backdrop-blur-md text-white/90 text-[9.5px] sm:text-[10.5px] font-medium leading-none">
              {battle.status === "judging" ? "Judging" : "Closed"}
            </span>
          )}
        </div>

        {/* Refined Center VS Overlay (for 2-competitor battles) */}
        {!(battle.status === "open" && !battle.thumbnailA && !battle.thumbnailB) && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="w-6 h-6 sm:w-7.5 sm:h-7.5 rounded-full bg-[#111827]/86 backdrop-blur-md text-white ring-1 ring-white/30 text-[8.5px] sm:text-[9.5px] font-bold tracking-[0.06em] flex items-center justify-center shadow-[0_4px_14px_rgba(0,0,0,0.38)] transition-transform duration-200 group-hover:scale-105">
              VS
            </span>
          </div>
        )}

        {/* Measured Bottom Caption Scrim */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-11 sm:h-14 bg-gradient-to-t from-black/78 via-black/32 to-transparent"
        />
        <div className="pointer-events-none absolute inset-x-1.5 sm:inset-x-2.5 bottom-1.5 sm:bottom-2 flex items-end justify-between gap-1">
          <div className="min-w-0">
            <p className="text-[10.5px] sm:text-[11.5px] font-semibold text-white truncate leading-tight">
              {battle.status === "open" && !battle.opponentId
                ? battle.challengeTitle
                : `${creatorFirst} vs ${opponentFirst}`}
            </p>
            <p className="hidden sm:block text-[10.5px] text-white/75 truncate leading-tight mt-0.5">
              {battle.skillName}
            </p>
          </div>
          {(battle.commentsCount || 0) > 0 && (
            <span className="hidden sm:inline-flex text-[10px] font-medium text-white/85 tabular-nums shrink-0 leading-none">
              {battle.commentsCount}
            </span>
          )}
        </div>
      </div>
    );
  };

  const renderOpenChallengeReelCard = (b: FaceOffBattle) => {
    const isMine = b.creatorId === currentUserId;
    const isSaved = savedIds.has(b.id);
    const hasVideo = Boolean(b.referenceVideoUrl);
    const hasImage = Boolean(b.referenceImageUrl && !brokenImages[`reel-ref-${b.id}`]);
    const creatorDisplay = b.creatorUsername ? `@${b.creatorUsername}` : b.creatorName;

    return (
      <div
        key={`reel-${b.id}`}
        role="button"
        tabIndex={0}
        onClick={() => openBattleFeed(b.id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openBattleFeed(b.id);
          }
        }}
        aria-label={`Open challenge ${b.challengeTitle} by ${b.creatorName}`}
        className="group relative w-[154px] sm:w-[172px] h-[206px] sm:h-[222px] shrink-0 snap-start rounded-2xl overflow-hidden bg-[#111827] shadow-[0_6px_18px_-8px_rgba(17,24,39,0.3)] hover:shadow-[0_10px_24px_-8px_rgba(17,24,39,0.42)] transition-all duration-200 cursor-pointer text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[#163A63]"
      >
        {/* Compact Media / Video Backdrop */}
        {hasVideo ? (
          <video
            src={b.referenceVideoUrl}
            poster={b.referenceImageUrl || undefined}
            muted
            loop
            playsInline
            autoPlay
            className="absolute inset-0 w-full h-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.03]"
          />
        ) : hasImage ? (
          <img
            src={b.referenceImageUrl}
            alt={b.challengeTitle}
            referrerPolicy="no-referrer"
            loading="lazy"
            onError={() => markBrokenImage(`reel-ref-${b.id}`)}
            className="absolute inset-0 w-full h-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.04]"
          />
        ) : (
          <div className="absolute inset-0 w-full h-full bg-gradient-to-br from-[#163A63] via-[#15253B] to-[#0B111E] flex flex-col items-center justify-center p-3.5 text-center">
            <div className="w-9 h-9 rounded-full bg-white/10 border border-white/15 flex items-center justify-center text-white mb-1.5">
              <Swords className="w-4 h-4" />
            </div>
            <p className="text-[11px] text-white/75 line-clamp-2 leading-snug max-w-[132px]">
              {b.description}
            </p>
          </div>
        )}

        {/* Top Gradient + Creator Header + Share & Save Controls */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-black/72 via-black/30 to-transparent"
        />
        <div className="absolute inset-x-2 top-2 z-10 flex items-center justify-between gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectUser(b.creatorId);
            }}
            className="flex items-center gap-1.5 min-w-0 cursor-pointer text-left"
          >
            <UserAvatar
              userId={b.creatorId}
              src={b.creatorPhoto}
              name={b.creatorName}
              className="w-6 h-6 border border-white/30 shrink-0"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-0.5 min-w-0">
                <span className="text-[11px] font-semibold text-white truncate drop-shadow-xs">
                  {creatorDisplay}
                </span>
                {b.creatorVerified && (
                  <BadgeCheck className="w-3 h-3 text-white shrink-0" />
                )}
              </div>
              {hasVideo && (
                <span className="inline-flex items-center gap-0.5 text-[9.5px] text-white/80 leading-none">
                  <Film className="w-2.5 h-2.5" />
                  <span>Clip</span>
                </span>
              )}
            </div>
          </button>

          <div
            onClick={(e) => e.stopPropagation()}
            className="flex items-center gap-1 shrink-0"
          >
            <button
              type="button"
              onClick={(e) => handleOpenShareBattle(e, b)}
              aria-label={`Share ${b.challengeTitle}`}
              className="w-6.5 h-6.5 rounded-full bg-black/50 hover:bg-black/75 backdrop-blur-md text-white flex items-center justify-center transition cursor-pointer"
            >
              <Share2 className="w-3 h-3" strokeWidth={2} />
            </button>
            <button
              type="button"
              disabled={Boolean(savingBattleIds[b.id])}
              onClick={(e) => void handleToggleSaveBattle(e, b)}
              aria-label={isSaved ? `Unsave ${b.challengeTitle}` : `Save ${b.challengeTitle}`}
              className={`w-6.5 h-6.5 rounded-full backdrop-blur-md flex items-center justify-center transition cursor-pointer ${
                isSaved
                  ? "bg-[#163A63]/95 text-white"
                  : "bg-black/50 hover:bg-black/75 text-white"
              }`}
            >
              <Bookmark
                className="w-3 h-3"
                strokeWidth={2}
                fill={isSaved ? "currentColor" : "none"}
              />
            </button>
          </div>
        </div>

        {/* Bottom Scrim + Skill Name + Challenge Title + Join Challenge CTA */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-black/92 via-black/62 to-transparent"
        />
        <div className="absolute inset-x-2 bottom-2 z-10 flex flex-col gap-1.5">
          <div className="space-y-0.5">
            <div className="flex items-center justify-between gap-1 text-[10px] font-medium text-white/85">
              <span className="truncate font-semibold text-white/95">{b.skillName}</span>
              <span className="shrink-0 tabular-nums text-white/75">
                {formatTimeRemaining(b.submissionDeadlineMs)}
              </span>
            </div>
            <h4 className="text-[12.5px] font-semibold text-white leading-tight line-clamp-2 drop-shadow-xs">
              {b.challengeTitle}
            </h4>
          </div>

          <div onClick={(e) => e.stopPropagation()}>
            {isMine ? (
              <button
                type="button"
                onClick={() => openBattleFeed(b.id)}
                className="w-full h-7.5 rounded-lg bg-white/18 hover:bg-white/28 backdrop-blur-md border border-white/20 text-white text-[11.5px] font-semibold transition cursor-pointer"
              >
                View Brief
              </button>
            ) : (
              <button
                type="button"
                disabled={busyBattleId === b.id}
                onClick={() => void handleJoinOpenBattle(b.id)}
                className="w-full h-7.5 rounded-lg bg-white hover:bg-[#F3F4F6] text-[#111827] text-[11.5px] font-semibold shadow-sm transition cursor-pointer disabled:opacity-60"
              >
                {busyBattleId === b.id ? "Joining..." : "Join Challenge"}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const activeTopTab: FaceOffTopTab = section === "open" ? "explore" : section;

  return (
    <div ref={rootRef} className="max-w-5xl mx-auto w-full px-3.5 sm:px-6 lg:px-8 pb-28 space-y-4 sm:space-y-5 relative">
      {/* Compact 3-Tab Top Navigation: Battles | My Battles | Rankings */}
      <FaceOffNavTabs
        value={activeTopTab}
        onChange={(next) => {
          setShowSavedOnly(false);
          setSection(next);
        }}
        items={[
          { id: "explore", label: "Battles" },
          {
            id: "my_battles",
            label: "My Battles",
            count:
              groupedMyBattles.pendingInvites.length > 0
                ? groupedMyBattles.pendingInvites.length
                : undefined,
          },
          { id: "rankings", label: "Rankings" },
        ]}
      />

      {toastMsg && (
        <div className="px-4 py-2.5 rounded-2xl bg-[#111827] text-white text-[12.5px] font-medium flex items-center justify-between gap-3 shadow-md">
          <span>{toastMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="px-4 py-3 rounded-2xl bg-[#FBF3F2] border border-[#EED6D5] text-[#A33634] text-[13px] font-medium flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => void loadSectionData(section, true)}
            className="text-[12px] font-semibold underline shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* SECTION 1: OPEN CHALLENGES REELS FEED + INSTAGRAM-STYLE BATTLES GRID */}
      {section === "explore" && (
        <div className="space-y-5">
          {/* Compact Sub-bar for Saved Challenges Toggle */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[13px] font-semibold text-[#111827] truncate">
                {showSavedOnly ? `Saved Challenges (${savedBattles.length})` : "Open Challenges"}
              </span>
              {!showSavedOnly && filteredOpenBattles.length > 0 && (
                <span className="text-[12px] font-medium text-[#6B7280] tabular-nums">
                  · {filteredOpenBattles.length}
                </span>
              )}
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setShowSavedOnly((v) => !v)}
                className={`inline-flex items-center gap-1.5 text-[12.5px] font-semibold transition cursor-pointer px-2.5 py-1 rounded-xl border ${
                  showSavedOnly
                    ? "bg-[#111827] text-white border-[#111827]"
                    : "bg-white text-[#111827] border-black/[0.08] hover:border-black/[0.18]"
                }`}
              >
                <Bookmark
                  className="w-3.5 h-3.5"
                  strokeWidth={2}
                  fill={showSavedOnly || savedBattles.length > 0 ? "currentColor" : "none"}
                />
                <span>Saved{savedBattles.length > 0 ? ` (${savedBattles.length})` : ""}</span>
              </button>

              {!showSavedOnly && openBattles.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSection("open")}
                  className="text-[12.5px] font-semibold text-[#163A63] hover:text-[#111827] inline-flex items-center gap-0.5 cursor-pointer"
                >
                  <span>View all</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {showSavedOnly ? (
            savedBattles.length === 0 ? (
              <FaceOffEmptyState
                title="No saved challenges yet"
                description="Tap the bookmark icon on any Open Challenge or Battle card to save it here."
                className="max-w-md mx-auto"
                primaryAction={
                  <FaceOffButton variant="primary" onClick={() => setShowSavedOnly(false)}>
                    Browse Face-Offs
                  </FaceOffButton>
                }
              />
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-1 sm:gap-2">
                {savedBattles.map((battle, idx) => renderExploreBattleTile(battle, idx))}
              </div>
            )
          ) : (
            <>
              {/* Instagram-Reels-Style Horizontal Open Challenges Feed */}
              {filteredOpenBattles.length > 0 ? (
                <div
                  aria-label="Open Challenges Reels feed"
                  className="flex gap-3 overflow-x-auto snap-x snap-mandatory pb-1.5 -mx-3.5 px-3.5 sm:mx-0 sm:px-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                  {filteredOpenBattles.map((b) => renderOpenChallengeReelCard(b))}
                </div>
              ) : !searchFilter.trim() ? (
                <div className="rounded-2xl bg-white border border-black/[0.07] px-4 py-3.5 flex items-center justify-between gap-3 shadow-[0_1px_3px_rgba(17,24,39,0.03)]">
                  <div className="min-w-0">
                    <p className="text-[13px] font-semibold text-[#111827] truncate">
                      No open challenges right now
                    </p>
                    <p className="text-[12px] text-[#6B7280] truncate">
                      Publish an open challenge and appear live in the Reels feed.
                    </p>
                  </div>
                  <FaceOffButton
                    variant="secondary"
                    size="sm"
                    onClick={() => openCreateFlow({ mode: "open" })}
                    className="shrink-0"
                  >
                    Post Challenge
                  </FaceOffButton>
                </div>
              ) : null}

              {/* Existing Battles Grid */}
              {filteredExploreBattles.length > 0 && filteredOpenBattles.length > 0 && (
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[13px] font-semibold text-[#111827]">
                    Active &amp; Completed Battles
                  </span>
                  <span className="text-[12px] font-medium text-[#6B7280] tabular-nums">
                    {filteredExploreBattles.length}
                  </span>
                </div>
              )}

              {isSectionInitialLoading ? (
                <FaceOffSkeleton variant="explore" />
              ) : errorMsg && exploreBattles.length === 0 ? (
                <FaceOffEmptyState
                  title="Could not load Face-Offs"
                  description={errorMsg}
                  className="max-w-md mx-auto"
                  primaryAction={
                    <FaceOffButton variant="primary" onClick={() => void loadSectionData("explore", true)}>
                      Retry
                    </FaceOffButton>
                  }
                />
              ) : filteredExploreBattles.length === 0 ? (
                searchFilter.trim() ? (
                  filteredOpenBattles.length === 0 ? (
                    <FaceOffEmptyState
                      title="No matching matchups"
                      description="Try another keyword or clear your search to browse all Skill Face-Offs."
                      className="max-w-lg mx-auto"
                    />
                  ) : null
                ) : (
              <div className="space-y-5">
                <FaceOffCard padding="lg">
                  <div className="space-y-3">
                    <h2 className="text-[20px] sm:text-[22px] font-display font-semibold tracking-[-0.02em] leading-tight text-[#15202E]">
                      Stage a 1v1 skill duel
                    </h2>
                    <p className="text-[13.5px] text-[#526275] leading-relaxed max-w-md">
                      Entries stay blind until both creators upload, then the community votes for 24 hours to award Arena XP.
                    </p>
                    <div className="pt-1">
                      <FaceOffButton
                        variant="primary"
                        onClick={() => openCreateFlow({ mode: "direct" })}
                      >
                        Start a Face-Off
                      </FaceOffButton>
                    </div>
                  </div>
                </FaceOffCard>

                {suggestedChallengers.length > 0 && (
                  <div className="space-y-2.5">
                    <h3 className="font-display text-[13px] font-semibold text-[#526275]">
                      Suggested opponents
                    </h3>
                    <div className="rounded-2xl bg-white border border-[#E2E8F0] divide-y divide-[#E2E8F0] overflow-hidden shadow-[0_1px_3px_rgba(27,67,112,0.03)]">
                      {suggestedChallengers.map((person) => {
                        const displayName =
                          person.fullName ||
                          person.displayName ||
                          (person.username ? `@${person.username}` : "Member");
                        const primarySkill =
                          person.skillsToTeach?.[0] ||
                          person.skillsToLearn?.[0] ||
                          "Skill Swap";
                        return (
                          <button
                            key={person.uid}
                            type="button"
                            onClick={() =>
                              openCreateFlow({
                                opponent: person,
                                skill: person.skillsToTeach?.[0] || null,
                                mode: "direct",
                              })
                            }
                            className="w-full min-h-[58px] px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[#F7F9FC] text-left cursor-pointer transition-colors group"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <UserAvatar
                                user={person}
                                userId={person.uid}
                                name={displayName}
                                className="w-9 h-9 border border-[#E2E8F0] shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1 min-w-0">
                                  <span className="text-[14px] font-semibold text-[#15202E] truncate transition-colors">
                                    {displayName}
                                  </span>
                                  {isUserVerified(person) && (
                                    <BadgeCheck className="w-3.5 h-3.5 text-[#15202E] shrink-0" />
                                  )}
                                </div>
                                <span className="text-[12px] text-[#526275] truncate block">
                                  {primarySkill}
                                </span>
                              </div>
                            </div>
                            <ChevronRight className="w-4 h-4 text-[#7B8A9C] group-hover:text-[#15202E] shrink-0 transition-colors" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-1 sm:gap-2">
              {filteredExploreBattles.map((battle, idx) => renderExploreBattleTile(battle, idx))}
            </div>
          )}
            </>
          )}
        </div>
      )}

      {/* SECTION 2: OPEN BATTLES (Accessed cleanly via Battles feed prompt) */}
      {section === "open" && (
        <div className="max-w-3xl mx-auto space-y-4">
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setSection("explore")}
              className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#1B4370] hover:text-[#14355A] cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to Battles</span>
            </button>
            {openBattles.length > 0 && (
              <FaceOffSelect
                ariaLabel="Filter open challenges by format"
                value={openFormatFilter}
                onChange={setOpenFormatFilter}
                options={OPEN_FORMAT_OPTIONS}
              />
            )}
          </div>

          {isSectionInitialLoading ? (
            <FaceOffSkeleton variant="open" />
          ) : errorMsg && openBattles.length === 0 ? (
            <FaceOffEmptyState
              title="Could not load open challenges"
              description={errorMsg}
              className="max-w-md mx-auto"
              primaryAction={
                <FaceOffButton variant="primary" onClick={() => void loadSectionData("open", true)}>
                  Retry
                </FaceOffButton>
              }
            />
          ) : filteredOpenBattles.length === 0 ? (
            openBattles.length > 0 && openFormatFilter !== "all" ? (
              <FaceOffEmptyState
                title={`No open ${openFormatFilter} challenges`}
                description="Switch back to all formats or publish a new challenge."
                className="max-w-lg mx-auto"
                primaryAction={
                  <FaceOffButton variant="primary" onClick={() => setOpenFormatFilter("all")}>
                    Show All Formats
                  </FaceOffButton>
                }
              />
            ) : (
              <FaceOffEmptyState
                title="No open challenges right now"
                description="Publish a public challenge brief and the first creator to step in becomes your opponent."
                className="max-w-lg mx-auto"
                primaryAction={
                  <FaceOffButton
                    variant="primary"
                    onClick={() => openCreateFlow({ mode: "open" })}
                  >
                    Create Open Battle
                  </FaceOffButton>
                }
              />
            )
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {filteredOpenBattles.map((b) => {
                const isMine = b.creatorId === currentUserId;
                const isConfirmingCancel = confirmCancelId === b.id;
                const formatDisplay =
                  b.submissionFormat === "link"
                    ? "Live Build"
                    : b.submissionFormat === "text"
                    ? "Written"
                    : "Visual";
                return (
                  <FaceOffCard
                    key={b.id}
                    interactive
                    role="button"
                    tabIndex={0}
                    onClick={() => openBattleFeed(b.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openBattleFeed(b.id);
                      }
                    }}
                    className="flex flex-col gap-3.5 cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectUser(b.creatorId);
                        }}
                        className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer"
                      >
                        <UserAvatar
                          userId={b.creatorId}
                          src={b.creatorPhoto}
                          name={b.creatorName}
                          className="w-9 h-9 shrink-0 border border-[#E2E8F0]"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1">
                            <span className="text-[13.5px] font-semibold text-[#15202E] truncate">
                              {b.creatorName}
                            </span>
                            {b.creatorVerified && (
                              <BadgeCheck className="w-3.5 h-3.5 text-[#15202E] shrink-0" />
                            )}
                          </div>
                          <span className="text-[12px] text-[#526275] truncate block">
                            {b.skillName} · {b.difficulty} · {formatDisplay}
                          </span>
                        </div>
                      </button>

                      <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#526275] tabular-nums shrink-0">
                        <Clock className="w-3 h-3 text-[#7B8A9C]" />
                        <span>{formatTimeRemaining(b.submissionDeadlineMs)}</span>
                      </span>
                    </div>

                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <h3 className="text-[16px] font-display font-semibold text-[#15202E] tracking-[-0.015em] leading-snug line-clamp-2">
                          {b.challengeTitle}
                        </h3>
                        <p className="text-[13px] text-[#526275] line-clamp-2 mt-1 leading-relaxed">
                          {b.description}
                        </p>
                      </div>
                      {b.referenceVideoUrl ? (
                        <video
                          src={b.referenceVideoUrl}
                          poster={b.referenceImageUrl || undefined}
                          muted
                          loop
                          playsInline
                          autoPlay
                          className="w-16 h-20 rounded-2xl object-cover border border-[#E2E8F0] shrink-0 bg-[#111827]"
                        />
                      ) : (
                        b.referenceImageUrl &&
                        !brokenImages[`open-ref-${b.id}`] && (
                          <img
                            src={b.referenceImageUrl}
                            alt="Challenge reference"
                            referrerPolicy="no-referrer"
                            onError={() => markBrokenImage(`open-ref-${b.id}`)}
                            className="w-16 h-16 rounded-2xl object-cover border border-[#E2E8F0] shrink-0 bg-[#EDF2F8]"
                          />
                        )
                      )}
                    </div>

                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="pt-3 border-t border-[#EAEFF6] flex items-center justify-between gap-2 mt-auto"
                    >
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => handleOpenShareBattle(e, b)}
                          aria-label={`Share ${b.challengeTitle}`}
                          className="w-8 h-8 rounded-xl border border-black/[0.08] bg-[#F8FAFC] hover:bg-[#EBF1F8] text-[#15202E] flex items-center justify-center transition cursor-pointer"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(savingBattleIds[b.id])}
                          onClick={(e) => void handleToggleSaveBattle(e, b)}
                          aria-label={savedIds.has(b.id) ? `Unsave ${b.challengeTitle}` : `Save ${b.challengeTitle}`}
                          className={`w-8 h-8 rounded-xl border flex items-center justify-center transition cursor-pointer ${
                            savedIds.has(b.id)
                              ? "border-[#163A63] bg-[#163A63] text-white"
                              : "border-black/[0.08] bg-[#F8FAFC] hover:bg-[#EBF1F8] text-[#15202E]"
                          }`}
                        >
                          <Bookmark
                            className="w-3.5 h-3.5"
                            fill={savedIds.has(b.id) ? "currentColor" : "none"}
                          />
                        </button>
                      </div>

                      {isMine ? (
                        isConfirmingCancel ? (
                          <div className="flex items-center justify-end gap-2 flex-1">
                            <button
                              type="button"
                              disabled={busyBattleId === b.id}
                              onClick={() => setConfirmCancelId(null)}
                              className="ss-btn ss-btn-tertiary ss-btn-sm"
                            >
                              Keep
                            </button>
                            <FaceOffButton
                              size="sm"
                              variant="destructive"
                              disabled={busyBattleId === b.id}
                              onClick={() => void handleCancelOpenBattle(b.id)}
                            >
                              {busyBattleId === b.id ? "Cancelling..." : "Confirm"}
                            </FaceOffButton>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2">
                            <span className="text-[12px] text-[#526275] truncate hidden sm:inline">
                              Your open brief
                            </span>
                            <button
                              type="button"
                              onClick={() => setConfirmCancelId(b.id)}
                              className="ss-btn ss-btn-destructive-soft ss-btn-sm"
                            >
                              Cancel
                            </button>
                          </div>
                        )
                      ) : (
                        <FaceOffButton
                          variant="primary"
                          size="sm"
                          disabled={busyBattleId === b.id}
                          onClick={() => void handleJoinOpenBattle(b.id)}
                        >
                          {busyBattleId === b.id ? "Joining..." : "Join Challenge"}
                        </FaceOffButton>
                      )}
                    </div>
                  </FaceOffCard>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SECTION 3: MY BATTLES & RECORD */}
      {section === "my_battles" && (() => {
        const hasOngoingOrCompleted =
          groupedMyBattles.pendingInvites.length > 0 ||
          groupedMyBattles.active.length > 0 ||
          groupedMyBattles.completed.length > 0;
        const myXp = myFaceOffProfile?.xp || 0;

        return (
          <div className="space-y-5">
            {/* Compact 4-Column Record Summary */}
            <FaceOffCard padding="none" className="overflow-hidden">
              <div className="py-4 px-2 sm:px-4 grid grid-cols-4 divide-x divide-[#E2E8F0]">
                <FaceOffStatCell label="XP" value={myXp.toLocaleString()} tone="accent" />
                <FaceOffStatCell label="Wins" value={myFaceOffProfile?.wins || 0} tone="positive" />
                <FaceOffStatCell label="Losses" value={myFaceOffProfile?.losses || 0} tone="negative" />
                <FaceOffStatCell
                  label="Win Rate"
                  value={getWinRateLabel(
                    myFaceOffProfile?.wins || 0,
                    myFaceOffProfile?.totalBattles || 0
                  )}
                />
              </div>
            </FaceOffCard>

            {isSectionInitialLoading ? (
              <FaceOffSkeleton variant="my-battles" />
            ) : errorMsg && myBattles.length === 0 ? (
              <FaceOffEmptyState
                title="Could not load your battles"
                description={errorMsg}
                className="max-w-md mx-auto"
                primaryAction={
                  <FaceOffButton variant="primary" onClick={() => void loadSectionData("my_battles", true)}>
                    Retry
                  </FaceOffButton>
                }
              />
            ) : myBattles.length === 0 ? (
              <FaceOffEmptyState
                title="No battles yet"
                description="Challenge someone directly or step into an open community brief."
                className="max-w-lg mx-auto"
                primaryAction={
                  <FaceOffButton
                    variant="primary"
                    onClick={() => openCreateFlow({ mode: "direct" })}
                  >
                    Start a Face-Off
                  </FaceOffButton>
                }
              />
            ) : (
              <div className="space-y-5">
                {groupedMyBattles.pendingInvites.length > 0 && (
                  <div className="space-y-2.5">
                    <h3 className="font-display text-[13px] font-semibold text-[#4B5563]">
                      Pending invitations · {groupedMyBattles.pendingInvites.length}
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {groupedMyBattles.pendingInvites.map((b) => (
                        <FaceOffCard
                          key={b.id}
                          interactive
                          role="button"
                          tabIndex={0}
                          onClick={() => openBattleFeed(b.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openBattleFeed(b.id);
                            }
                          }}
                          className="space-y-3 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <p className="text-[12px] font-semibold text-[#163A63]">
                              Challenge from {b.creatorName}
                            </p>
                            <h4 className="text-[15.5px] font-display font-semibold text-[#111827] line-clamp-2 mt-0.5">
                              {b.challengeTitle}
                            </h4>
                            <p className="text-[12px] text-[#6B7280] mt-0.5 capitalize">
                              {b.skillName} · {b.difficulty} · {b.submissionFormat}
                            </p>
                          </div>

                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="flex items-center justify-between gap-2.5 pt-2.5 border-t border-black/[0.06]"
                          >
                            <FaceOffButton
                              variant="secondary"
                              size="sm"
                              disabled={busyBattleId === b.id}
                              onClick={() => void handleInviteDecision(b.id, "decline")}
                            >
                              Decline
                            </FaceOffButton>
                            <FaceOffButton
                              variant="primary"
                              size="sm"
                              disabled={busyBattleId === b.id}
                              onClick={() => void handleInviteDecision(b.id, "accept")}
                            >
                              Accept Challenge
                            </FaceOffButton>
                          </div>
                        </FaceOffCard>
                      ))}
                    </div>
                  </div>
                )}

                {!hasOngoingOrCompleted && (
                  <FaceOffEmptyState
                    title="No active battles right now"
                    description="Start a new 1v1 duel or accept an open challenge."
                    primaryAction={
                      <FaceOffButton
                        variant="primary"
                        onClick={() => openCreateFlow({ mode: "direct" })}
                      >
                        New Face-Off
                      </FaceOffButton>
                    }
                  />
                )}

                {(
                  [
                    { title: "Active", items: groupedMyBattles.active },
                    { title: "Completed", items: groupedMyBattles.completed },
                  ] as const
                ).map(
                  (group) =>
                    group.items.length > 0 && (
                      <div key={group.title} className="space-y-2.5">
                        <h3 className="font-display text-[13px] font-semibold text-[#4B5563]">
                          {group.title} · {group.items.length}
                        </h3>
                        <div className="rounded-2xl bg-white border border-black/[0.07] divide-y divide-black/[0.05] overflow-hidden shadow-[0_1px_4px_rgba(17,24,39,0.04)]">
                          {group.items.map((b) => {
                            const { label, isActionable } = renderBattleStatusLabel(b);
                            return (
                              <button
                                key={b.id}
                                type="button"
                                onClick={() => openBattleFeed(b.id)}
                                className="w-full min-h-[68px] px-4 py-3.5 text-left flex items-center gap-3.5 cursor-pointer hover:bg-[#FAFAFA] transition-colors"
                              >
                                {b.thumbnailA &&
                                b.thumbnailB &&
                                !brokenImages[`my-a-${b.id}`] &&
                                !brokenImages[`my-b-${b.id}`] ? (
                                  <div className="w-12 h-12 rounded-xl overflow-hidden grid grid-cols-2 shrink-0 bg-[#111827] gap-px">
                                    <img
                                      src={b.thumbnailA}
                                      alt=""
                                      referrerPolicy="no-referrer"
                                      onError={() => markBrokenImage(`my-a-${b.id}`)}
                                      className="w-full h-full object-cover"
                                    />
                                    <img
                                      src={b.thumbnailB}
                                      alt=""
                                      referrerPolicy="no-referrer"
                                      onError={() => markBrokenImage(`my-b-${b.id}`)}
                                      className="w-full h-full object-cover"
                                    />
                                  </div>
                                ) : (
                                  <div className="w-12 h-12 rounded-xl bg-[#F3F4F6] flex items-center justify-center shrink-0">
                                    <Swords className="w-4 h-4 text-[#111827]" />
                                  </div>
                                )}

                                <div className="min-w-0 flex-1">
                                  <p className="text-[14.5px] font-semibold text-[#111827] line-clamp-1">
                                    {b.challengeTitle}
                                  </p>
                                  <p className="text-[12px] text-[#6B7280] truncate mt-0.5">
                                    {b.skillName} · {b.creatorName.split(" ")[0]} vs{" "}
                                    {(b.opponentName || "Open Spot").split(" ")[0]}
                                  </p>
                                  <p
                                    className={`text-[12px] font-semibold mt-0.5 truncate ${
                                      isActionable
                                        ? "text-[#163A63]"
                                        : b.winnerId === currentUserId
                                        ? "text-[#111827]"
                                        : "text-[#6B7280]"
                                    }`}
                                  >
                                    {label}
                                  </p>
                                </div>

                                <ChevronRight className="w-4 h-4 text-[#9CA3AF] shrink-0" />
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )
                )}

                {groupedMyBattles.archived.length > 0 && (
                  <div>
                    <button
                      type="button"
                      onClick={() => setShowArchivedHistory((v) => !v)}
                      className="ss-btn ss-btn-tertiary ss-btn-sm -ml-2"
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>Archived ({groupedMyBattles.archived.length})</span>
                      {showArchivedHistory ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>

                    {showArchivedHistory && (
                      <div className="mt-2 rounded-2xl bg-white border border-[#E2E8F0] divide-y divide-[#E2E8F0] overflow-hidden">
                        {groupedMyBattles.archived.map((b) => {
                          const { label } = renderBattleStatusLabel(b);
                          return (
                            <button
                              key={b.id}
                              type="button"
                              onClick={() => openBattleFeed(b.id)}
                              className="w-full px-4 py-3 text-left flex items-center justify-between gap-3 cursor-pointer hover:bg-[#EBF1F8] transition"
                            >
                              <div className="min-w-0">
                                <p className="text-[13.5px] font-medium text-[#15202E] truncate">
                                  {b.challengeTitle}
                                </p>
                                <p className="text-[11.5px] text-[#526275] truncate mt-0.5">
                                  {b.skillName} · {b.opponentName || "Open Spot"}
                                </p>
                              </div>
                              <span className="text-[11.5px] text-[#526275] shrink-0">{label}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* SECTION 4: RANKINGS */}
      {section === "rankings" &&
        (() => {
          const effectiveProfile =
            rankingsPeriod === "all"
              ? rankingsSnapshot?.myEntry || rankingsSnapshot?.myProfile || myFaceOffProfile
              : rankingsSnapshot?.myEntry || null;

          const myXp = effectiveProfile?.xp || 0;
          const myWins = effectiveProfile?.wins || 0;
          const myLosses = effectiveProfile?.losses || 0;
          const myTotal = effectiveProfile?.totalBattles || 0;
          const myWinRateStr = getWinRateLabel(myWins, myTotal);
          const myRank = rankingsSnapshot?.myRank ?? null;
          const totalRankedCount = rankingsSnapshot?.totalRankedCount || rankings.length;
          const myRankDelta = rankingsSnapshot?.myEntry?.rankDelta ?? null;
          const isSuspended = Boolean(rankingsSnapshot?.isMyAccountSuspended);

          const myStandingLabel = isSuspended
            ? "Account ineligible"
            : myRank
            ? `Rank #${myRank}${totalRankedCount > 0 ? ` of ${totalRankedCount}` : ""}`
            : myXp > 0
            ? "Ranked"
            : "Unranked";

          const myDisplayName =
            currentUserProfile?.fullName ||
            currentUserProfile?.displayName ||
            myFaceOffProfile?.fullName ||
            "Your Profile";
          const myPhoto = resolveUserAvatarUrl(currentUserProfile);

          const myInDisplayedTop = sortedRankings.some((e) => e.uid === currentUserId);
          const showPinnedMyRow =
            !isSectionInitialLoading &&
            !rankingsError &&
            Boolean(rankingsSnapshot?.myEntry) &&
            !myInDisplayedTop &&
            !isSuspended;

          return (
            <div className="space-y-4">
              {/* Compact User Standing Summary */}
              <FaceOffCard padding="sm" className="sm:p-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <UserAvatar
                      user={currentUserProfile}
                      userId={currentUserId}
                      src={myPhoto}
                      name={myDisplayName}
                      className="w-10 h-10 border border-[#E2E8F0] shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[14px] font-semibold text-[#15202E] truncate">
                          {myDisplayName}
                        </span>
                        {typeof myRankDelta === "number" && myRankDelta !== 0 && (
                          <span
                            className={`inline-flex items-center gap-0.5 text-[11px] font-semibold tabular-nums ${
                              myRankDelta > 0 ? "text-[#15202E]" : "text-[#B43C3A]"
                            }`}
                          >
                            {myRankDelta > 0 ? (
                              <TrendingUp className="w-3 h-3" />
                            ) : (
                              <TrendingDown className="w-3 h-3" />
                            )}
                            {myRankDelta > 0 ? `+${myRankDelta}` : myRankDelta}
                          </span>
                        )}
                      </div>
                      <p className="text-[12px] text-[#526275] tabular-nums mt-0.5">
                        {myStandingLabel} · {myWins}W · {myLosses}L · {myWinRateStr}
                      </p>
                    </div>
                  </div>

                  <div className="text-right shrink-0 tabular-nums">
                    <p className="text-[17px] font-display font-semibold text-[#15202E] tracking-[-0.02em]">
                      {myXp.toLocaleString()} XP
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowXpHistory((v) => !v)}
                      className="mt-0.5 px-2 py-1 -mr-2 rounded-lg text-[11.5px] font-medium text-[#526275] hover:text-[#15202E] hover:bg-[#EBF1F8] cursor-pointer transition-colors"
                    >
                      {showXpHistory ? "Hide log" : "XP log"}
                    </button>
                  </div>
                </div>

                {showXpHistory && (
                  <div className="mt-3 pt-3 border-t border-[#E2E8F0]">
                    {loadingXpLedger ? (
                      <div className="flex items-center gap-2 text-[12px] text-[#526275] py-1">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#15202E]" />
                        <span>Loading XP history...</span>
                      </div>
                    ) : !myXpLedger || myXpLedger.entries.length === 0 ? (
                      <p className="text-[12px] text-[#526275]">
                        Complete a Face-Off battle to start your verified XP log.
                      </p>
                    ) : (
                      <div className="divide-y divide-[#E2E8F0] max-h-40 overflow-y-auto">
                        {myXpLedger.entries.slice(0, 10).map((item) => (
                          <div
                            key={item.battleId}
                            className="py-2 flex items-center justify-between gap-2 text-[12px]"
                          >
                            <span className="text-[#526275] capitalize">
                              {item.outcome} · <span className="text-[#526275] tabular-nums">{item.dateKey}</span>
                            </span>
                            <span className="font-semibold text-[#15202E] tabular-nums">
                              +{item.xpDelta} XP
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </FaceOffCard>

              {/* Minimal Skill, Period & Sort Dropdown Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[13px] font-medium text-[#526275] tabular-nums truncate">
                    {!isSectionInitialLoading && !rankingsError && sortedRankings.length > 0
                      ? `${rankingsSnapshot?.skillName ? `${rankingsSnapshot.skillName} · ` : ""}${totalRankedCount} ranked`
                      : rankingsSnapshot?.skillName
                      ? `${rankingsSnapshot.skillName} Leaderboard`
                      : "Leaderboard"}
                  </span>
                  {isSectionRefreshing && (
                    <span className="text-[11.5px] font-medium text-[#7B8A9C] shrink-0">
                      Updating…
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {skillCatalog.length > 0 && (
                    <FaceOffSelect
                      ariaLabel="Filter leaderboard by skill"
                      value={rankingsSkill}
                      onChange={(skill) => {
                        setRankingsSkill(skill);
                        void loadSectionData("rankings", false, rankingsPeriod, skill);
                      }}
                      options={[
                        { id: "all", label: "All Skills" },
                        ...skillCatalog.map((s) => ({
                          id: s.skillKey,
                          label: s.skillName,
                        })),
                      ]}
                    />
                  )}
                  <FaceOffSelect
                    ariaLabel="Ranking period"
                    value={rankingsPeriod}
                    onChange={(p) => {
                      setRankingsPeriod(p);
                      void loadSectionData("rankings", false, p, rankingsSkill);
                    }}
                    options={RANKINGS_PERIOD_OPTIONS}
                  />
                  <FaceOffSelect
                    ariaLabel="Sort leaderboard"
                    value={rankingsSort}
                    onChange={setRankingsSort}
                    options={RANKINGS_SORT_OPTIONS}
                  />
                </div>
              </div>

              {isSectionInitialLoading ? (
                <FaceOffSkeleton variant="rankings" />
              ) : rankingsError ? (
                <FaceOffEmptyState
                  title="Could not load leaderboard"
                  description={rankingsError}
                  className="max-w-md mx-auto"
                  primaryAction={
                    <FaceOffButton
                      variant="primary"
                      onClick={() => void loadSectionData("rankings", true)}
                    >
                      Retry
                    </FaceOffButton>
                  }
                />
              ) : sortedRankings.length === 0 ? (
                <FaceOffEmptyState
                  title={
                    rankingsPeriod === "all"
                      ? "No ranked competitors yet"
                      : `No completed duels in the last ${rankingsPeriod === "weekly" ? "7 days" : "30 days"}`
                  }
                  description={
                    rankingsPeriod === "all"
                      ? "Complete a 1v1 Skill Face-Off to earn Arena XP and appear on the leaderboard."
                      : "Switch back to All Time to view overall standings."
                  }
                  primaryAction={
                    rankingsPeriod !== "all" ? (
                      <button
                        type="button"
                        onClick={() => {
                          setRankingsPeriod("all");
                          void loadSectionData("rankings", false, "all");
                        }}
                        className="ss-btn ss-btn-secondary ss-btn-md"
                      >
                        View All Time
                      </button>
                    ) : undefined
                  }
                />
              ) : (
                <div className="space-y-3">
                  <div className="rounded-2xl bg-white border border-black/[0.07] divide-y divide-black/[0.05] overflow-hidden shadow-[0_1px_4px_rgba(17,24,39,0.04)]">
                    {sortedRankings.map((entry) => {
                      const isSelf = entry.uid === currentUserId;
                      return (
                        <FaceOffLeaderboardRow
                          key={entry.uid}
                          userId={entry.uid}
                          rank={entry.rank}
                          name={entry.fullName}
                          username={entry.username}
                          avatar={entry.photoUrl}
                          xp={entry.xp}
                          wins={entry.wins}
                          losses={entry.losses}
                          winRate={entry.winRatePct}
                          isMe={isSelf}
                          onSelect={() => onSelectUser(entry.uid)}
                        />
                      );
                    })}
                  </div>

                  {showPinnedMyRow && rankingsSnapshot?.myEntry && (
                    <div className="rounded-2xl border border-black/[0.1] overflow-hidden shadow-[0_4px_14px_-6px_rgba(17,24,39,0.1)]">
                      <FaceOffLeaderboardRow
                        userId={currentUserId}
                        rank={rankingsSnapshot.myEntry.rank}
                        name={myDisplayName}
                        username={currentUserProfile?.username}
                        avatar={myPhoto}
                        xp={rankingsSnapshot.myEntry.xp}
                        wins={rankingsSnapshot.myEntry.wins}
                        losses={rankingsSnapshot.myEntry.losses}
                        winRate={getWinRateNumber(
                          rankingsSnapshot.myEntry.wins,
                          rankingsSnapshot.myEntry.totalBattles
                        )}
                        isMe
                        onSelect={() => onSelectUser(currentUserId)}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })()}

      {/* Viewport-Pinned Floating Action for Create (portaled outside transformed PullToRefresh) */}
      {isTabActive &&
        isHubVisible &&
        !showCreateModal &&
        !activeBattleId &&
        !shareBattle &&
        !searchFilter.trim() &&
        (() => {
          const createFab = (
            <button
              type="button"
              onClick={() => openCreateFlow({ mode: section === "open" ? "open" : undefined })}
              aria-label="Create Skill Face-Off"
              className="fixed bottom-[calc(72px+max(env(safe-area-inset-bottom,0px),8px))] md:bottom-[max(1.75rem,env(safe-area-inset-bottom,0px))] right-[max(1rem,env(safe-area-inset-right,0px))] sm:right-[max(1.75rem,env(safe-area-inset-right,0px))] z-30 min-h-[44px] h-11.5 px-4.5 rounded-full bg-[#111827] hover:bg-[#163A63] text-white ring-1 ring-white/15 shadow-[0_10px_28px_-6px_rgba(17,24,39,0.42)] inline-flex items-center gap-2 text-[13.5px] font-semibold tracking-[-0.01em] transition-[transform,background-color] duration-150 active:scale-95 touch-manipulation cursor-pointer"
            >
              <Plus className="w-4 h-4 shrink-0" strokeWidth={2.4} />
              <span>Create</span>
            </button>
          );
          if (typeof document !== "undefined" && document.body) {
            return createPortal(createFab, document.body);
          }
          return createFab;
        })()}

      {/* Modals */}
      {showCreateModal && (
        <CreateFaceOffModal
          isOpen={showCreateModal}
          currentUserId={currentUserId}
          discoveryUsers={discoveryUsers}
          initialOpponent={prefillOpponent}
          initialSkill={prefillSkill}
          initialMode={prefillMode}
          initialFormat={prefillFormat}
          onClose={() => {
            setShowCreateModal(false);
            setPrefillOpponent(null);
            setPrefillSkill(null);
            setPrefillMode(undefined);
            setPrefillFormat(undefined);
          }}
          onCreated={(created) => {
            setShowCreateModal(false);
            setPrefillOpponent(null);
            setPrefillSkill(null);
            setPrefillMode(undefined);
            setPrefillFormat(undefined);
            upsertBattleInState(created);
            openBattleFeed(created.id);
          }}
        />
      )}

      {activeBattleId && (
        <FaceOffVerticalFeedViewer
          battles={feedBattles}
          initialBattleId={activeBattleId}
          initialOpenComments={openCommentsTargetId === activeBattleId}
          onInitialOpenCommentsConsumed={() => setOpenCommentsTargetId(null)}
          currentUserId={currentUserId}
          currentUserEmail={currentUserEmail}
          currentUserProfile={currentUserProfile}
          savedIds={savedIds}
          feedLabel={
            showSavedOnly
              ? "Saved Challenges"
              : section === "my_battles"
              ? "My Battles"
              : section === "open"
              ? "Open Challenges"
              : "Challenges"
          }
          hasMore={hasMoreExploreFeed}
          loadingMore={loadingMoreExploreFeed}
          onLoadMore={handleLoadMoreFeed}
          onClose={closeBattleFeed}
          onSelectUser={onSelectUser}
          onBattleMutated={upsertBattleInState}
          onRematch={handleRematchFromBattle}
          onViewRankings={() => {
            closeBattleFeed();
            setSection("rankings");
          }}
        />
      )}

      <FaceOffShareModal
        isOpen={Boolean(shareBattle)}
        battle={shareBattle}
        currentUserId={currentUserId}
        onClose={() => setShareBattle(null)}
        onShared={(msg) => showQuickToast(msg)}
      />
    </div>
  );
}
