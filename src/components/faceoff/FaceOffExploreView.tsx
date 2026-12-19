import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
} from "lucide-react";
import { UserProfile } from "../../types";
import { resolveUserAvatarUrl } from "../../utils/avatar";
import { groupMyFaceOffBattles, normalizeFaceOffSkillKey } from "../../../server/faceOffLogic";
import {
  cancelFaceOffBattle,
  fetchExploreFaceOffBattles,
  fetchFaceOffProfile,
  fetchFaceOffRankingsSnapshot,
  fetchFaceOffSkillCatalog,
  fetchFollowingUserIds,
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
import CreateFaceOffModal from "./CreateFaceOffModal";
import FaceOffBattleDetailModal from "./FaceOffBattleDetailModal";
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
  initialOpponent?: UserProfile | null;
  initialRankingsSkill?: { skillKey: string; skillName: string } | null;
  createTriggerCount?: number;
  searchFilter?: string;
  onClearInitialBattleId?: () => void;
  onClearInitialOpponent?: () => void;
  onClearInitialRankingsSkill?: () => void;
  onSelectUser: (uid: string) => void;
}

type FaceOffSection = "explore" | "open" | "my_battles" | "rankings";
type ExploreFilter =
  | "for_you"
  | "voting_live"
  | "trending"
  | "following"
  | "ending_soon"
  | "completed";
type OpenFormatFilter = "all" | FaceOffSubmissionFormat;
type RankingsSortMode = "xp" | "win_rate" | "wins";

const EXPLORE_FILTER_OPTIONS: Array<{ id: ExploreFilter; label: string }> = [
  { id: "for_you", label: "For You" },
  { id: "voting_live", label: "Voting Live" },
  { id: "trending", label: "Trending" },
  { id: "following", label: "Following" },
  { id: "ending_soon", label: "Ending Soon" },
  { id: "completed", label: "Completed" },
];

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

function getExploreEmptyCopy(filter: ExploreFilter, hasSearch: boolean): {
  title: string;
  body: string;
} {
  if (hasSearch) {
    return {
      title: "No matching matchups",
      body: "Try another keyword or clear your search to browse all Skill Face-Offs.",
    };
  }
  switch (filter) {
    case "voting_live":
      return {
        title: "No live polls right now",
        body: "When two competitors upload their entries, 24-hour public voting appears here.",
      };
    case "trending":
      return {
        title: "No trending matchups yet",
        body: "Completed and active battles ranked by community vote volume will surface here.",
      };
    case "following":
      return {
        title: "Nothing from creators you follow",
        body: "Follow fellow SwapSkill members or start a 1v1 challenge directly.",
      };
    case "ending_soon":
      return {
        title: "No polls closing in the next 6h",
        body: "Check back later or explore open community challenges.",
      };
    case "completed":
      return {
        title: "No finished face-offs yet",
        body: "Once a 24-hour vote wraps up, official winners and final scores live here.",
      };
    default:
      return {
        title: "No battles in this view",
        body: "Try another feed filter or start a new Face-Off.",
      };
  }
}

export default function FaceOffExploreView({
  currentUserId,
  currentUserEmail,
  currentUserProfile,
  discoveryUsers,
  initialBattleId,
  initialOpponent = null,
  initialRankingsSkill = null,
  createTriggerCount = 0,
  searchFilter = "",
  onClearInitialBattleId,
  onClearInitialOpponent,
  onClearInitialRankingsSkill,
  onSelectUser,
}: FaceOffExploreViewProps) {
  const [section, setSection] = useState<FaceOffSection>("explore");
  const [exploreFilter, setExploreFilter] = useState<ExploreFilter>("for_you");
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
  const [followingIds, setFollowingIds] = useState<Set<string>>(new Set());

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

  useEffect(() => {
    if (initialBattleId) {
      setActiveBattleId(initialBattleId);
      onClearInitialBattleId?.();
    }
  }, [initialBattleId, onClearInitialBattleId]);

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
          const battles = await fetchExploreFaceOffBattles(force);
          setExploreBattles(battles);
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
    [currentUserId]
  );

  const isSectionLoading = loadingSections[section];
  const isSectionInitialLoading =
    isSectionLoading &&
    (section === "rankings" ? !rankingsSnapshot && !loadedSections.rankings : !loadedSections[section]);
  const isSectionRefreshing = isSectionLoading && !isSectionInitialLoading;

  useEffect(() => {
    void loadSectionData(section, false);
  }, [section, loadSectionData]);

  useEffect(() => {
    if (section !== "rankings" || rankingsPeriod !== "all" || rankingsSkill === "all") {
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
  }, [section, rankingsPeriod, rankingsSkill, currentUserId]);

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
    if (section === "explore" && exploreFilter === "following" && followingIds.size === 0) {
      void fetchFollowingUserIds(currentUserId).then(setFollowingIds);
    }
  }, [section, exploreFilter, currentUserId, followingIds.size]);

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
    const sixHoursMs = 6 * 60 * 60 * 1000;

    let list = exploreBattles.filter((b) => {
      if (q) {
        const hay = `${b.skillName} ${b.challengeTitle} ${b.creatorName} ${b.creatorUsername} ${b.opponentName || ""} ${b.opponentUsername || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }

      if (exploreFilter === "voting_live") {
        return b.status === "voting" && (!b.votingEndsAtMs || b.votingEndsAtMs > now);
      }
      if (exploreFilter === "ending_soon") {
        return (
          b.status === "voting" &&
          Boolean(b.votingEndsAtMs && b.votingEndsAtMs > now && b.votingEndsAtMs - now <= sixHoursMs)
        );
      }
      if (exploreFilter === "completed") {
        return b.status === "completed";
      }
      if (exploreFilter === "following") {
        return (
          followingIds.has(b.creatorId) ||
          Boolean(b.opponentId && followingIds.has(b.opponentId))
        );
      }
      return true;
    });

    if (exploreFilter === "trending") {
      list = [...list].sort((a, b) => (b.totalVotes || 0) - (a.totalVotes || 0));
    } else if (exploreFilter === "ending_soon") {
      list = [...list].sort((a, b) => (a.votingEndsAtMs || 0) - (b.votingEndsAtMs || 0));
    } else if (exploreFilter === "for_you") {
      list = [...list].sort((a, b) => {
        const aMatch = mySkillSet.has(a.skillNameLower) ? 1 : 0;
        const bMatch = mySkillSet.has(b.skillNameLower) ? 1 : 0;
        if (aMatch !== bMatch) return bMatch - aMatch;
        const aLive = a.status === "voting" && !isFaceOffVotingClosed(a, now) ? 1 : 0;
        const bLive = b.status === "voting" && !isFaceOffVotingClosed(b, now) ? 1 : 0;
        if (aLive !== bLive) return bLive - aLive;
        return (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
      });
    }

    return list;
  }, [exploreBattles, searchFilter, exploreFilter, followingIds, mySkillSet]);

  const filteredOpenBattles = useMemo(() => {
    if (openFormatFilter === "all") return openBattles;
    return openBattles.filter((b) => b.submissionFormat === openFormatFilter);
  }, [openBattles, openFormatFilter]);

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
      null
    );
  }, [activeBattleId, exploreBattles, openBattles, myBattles]);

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
      setActiveBattleId(battleId);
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
        setActiveBattleId(battleId);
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

  const renderExploreTile = (battle: FaceOffBattle, index: number) => {
    const closed = isFaceOffVotingClosed(battle);
    const isLive = battle.status === "voting" && !closed;
    const isDone = battle.status === "completed";
    const timeRemaining =
      isLive && battle.votingEndsAtMs ? formatTimeRemaining(battle.votingEndsAtMs) : "";
    const creatorFirst = (battle.creatorName || "Creator").split(" ")[0];
    const opponentFirst = (battle.opponentName || "Challenger").split(" ")[0];
    const eager = index < 6;

    return (
      <button
        key={battle.id}
        type="button"
        onClick={() => setActiveBattleId(battle.id)}
        aria-label={`${battle.skillName}: ${battle.challengeTitle} (${creatorFirst} vs ${opponentFirst})`}
        className="group relative w-full aspect-square rounded-xl sm:rounded-2xl bg-white border border-[#E3E9F2] p-0.5 hover:border-[#BFCFE2] hover:-translate-y-0.5 hover:shadow-[0_14px_28px_-12px_rgba(27,67,112,0.22)] active:scale-[0.98] active:translate-y-0 transition-all duration-200 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1B4370] shadow-[0_2px_8px_-3px_rgba(27,67,112,0.08)] overflow-hidden text-left"
      >
        <div className="relative w-full h-full rounded-[10px] sm:rounded-[14px] overflow-hidden grid grid-cols-2 gap-[1.5px] sm:gap-[2px] bg-white">
          {/* Entry A Image */}
          <div className="relative w-full h-full bg-gradient-to-br from-[#F1F5FA] to-[#E4EDF7] overflow-hidden">
            {battle.thumbnailA && !brokenImages[`card-a-${battle.id}`] ? (
              <img
                src={battle.thumbnailA}
                alt={`${battle.creatorName} entry`}
                referrerPolicy="no-referrer"
                loading={eager ? "eager" : "lazy"}
                onError={() => markBrokenImage(`card-a-${battle.id}`)}
                className="w-full h-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.05]"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center gap-1 px-1">
                <UserAvatar
                  userId={battle.creatorId}
                  src={battle.creatorPhoto}
                  name={battle.creatorName}
                  className="w-7 h-7 sm:w-11 sm:h-11 border-2 border-white shadow-xs"
                />
                <span className="hidden sm:inline text-[10.5px] font-medium text-[#526275] truncate max-w-full">
                  {creatorFirst}
                </span>
              </div>
            )}
          </div>

          {/* Entry B Image */}
          <div className="relative w-full h-full bg-gradient-to-br from-[#F1F5FA] to-[#E4EDF7] overflow-hidden">
            {battle.thumbnailB && !brokenImages[`card-b-${battle.id}`] ? (
              <img
                src={battle.thumbnailB}
                alt={`${battle.opponentName || "Challenger"} entry`}
                referrerPolicy="no-referrer"
                loading={eager ? "eager" : "lazy"}
                onError={() => markBrokenImage(`card-b-${battle.id}`)}
                className="w-full h-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.05]"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center gap-1 px-1">
                <UserAvatar
                  userId={battle.opponentId}
                  src={battle.opponentPhoto}
                  name={battle.opponentName || "Challenger"}
                  className="w-7 h-7 sm:w-11 sm:h-11 border-2 border-white shadow-xs"
                />
                <span className="hidden sm:inline text-[10.5px] font-medium text-[#526275] truncate max-w-full">
                  {opponentFirst}
                </span>
              </div>
            )}
          </div>

          {/* Subtle Centered VS Indicator */}
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="w-6 h-6 sm:w-8 sm:h-8 rounded-full bg-[#1B4370]/92 backdrop-blur-xs text-[#FFFFFF] border-[1.5px] sm:border-2 border-white/95 text-[8px] sm:text-[10px] font-extrabold tracking-[0.06em] flex items-center justify-center shadow-[0_3px_10px_rgba(14,26,43,0.3)] group-hover:scale-110 transition-transform duration-200">
              VS
            </span>
          </div>

          {/* Subtle Top Status Indicator */}
          {(isLive || isDone) && (
            <div className="absolute top-1.5 left-1.5 sm:top-2 sm:left-2 pointer-events-none">
              {isLive ? (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 sm:px-2 sm:py-0.5 rounded-full bg-[#0E1A2B]/65 backdrop-blur-md text-white text-[9px] sm:text-[10.5px] font-semibold leading-none tracking-tight">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#78B7FF]" />
                  <span>Live</span>
                  {timeRemaining && (
                    <span className="hidden sm:inline text-white/80 tabular-nums">
                      · {timeRemaining}
                    </span>
                  )}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 sm:px-2 sm:py-0.5 rounded-full bg-[#0E1A2B]/65 backdrop-blur-md text-[#F4D58D] text-[9px] sm:text-[10.5px] font-semibold leading-none">
                  <Trophy className="w-2.5 h-2.5 sm:w-3 sm:h-3 shrink-0" strokeWidth={2.1} />
                  <span className="hidden sm:inline">Done</span>
                </span>
              )}
            </div>
          )}

          {/* Bottom Scrim & Skill Label */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-11 sm:h-16 bg-gradient-to-t from-[#0B1524]/82 via-[#0B1524]/28 to-transparent"
          />
          <div className="absolute inset-x-1.5 sm:inset-x-2.5 bottom-1.5 sm:bottom-2.5 pointer-events-none min-w-0">
            <p className="text-[10.5px] sm:text-[12.5px] font-semibold text-white leading-tight truncate drop-shadow-xs">
              {battle.skillName || battle.challengeTitle}
            </p>
            <div className="hidden sm:flex items-center justify-between gap-1.5 mt-0.5 text-[10.5px] text-white/85 tabular-nums">
              <span className="truncate">
                {creatorFirst} vs {opponentFirst}
              </span>
              {(battle.totalVotes || 0) > 0 && (
                <span className="shrink-0 font-medium text-white/90">
                  {battle.totalVotes} {battle.totalVotes === 1 ? "vote" : "votes"}
                </span>
              )}
            </div>
          </div>
        </div>
      </button>
    );
  };

  return (
    <div className="max-w-6xl mx-auto w-full px-3 sm:px-6 lg:px-8 pb-24 space-y-4 sm:space-y-5">
      {/* Single Clean Primary Navigation */}
      <FaceOffNavTabs
        value={section}
        onChange={setSection}
        items={[
          { id: "explore", label: "Explore" },
          {
            id: "open",
            label: "Open",
            count: openBattles.length > 0 ? openBattles.length : undefined,
          },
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

      {errorMsg && (
        <div className="px-4 py-3 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] text-[#A33634] text-[13px] font-medium flex items-center justify-between gap-3">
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

      {/* SECTION 1: INSTAGRAM EXPLORE-STYLE 3-COLUMN GRID */}
      {section === "explore" && (
        <div className="space-y-3 sm:space-y-4">
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 flex-1 min-w-0">
              {EXPLORE_FILTER_OPTIONS.map((opt) => {
                const active = exploreFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setExploreFilter(opt.id)}
                    className={`min-h-[34px] px-3 sm:px-3.5 rounded-full text-[12px] font-semibold whitespace-nowrap shrink-0 transition-all duration-150 cursor-pointer ${
                      active
                        ? "bg-[#1B4370] text-white shadow-[0_2px_8px_-2px_rgba(27,67,112,0.35)]"
                        : "bg-white text-[#526275] border border-[#E2E8F0] hover:border-[#C9D6E6] hover:text-[#15202E]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {(isSectionRefreshing || filteredExploreBattles.length > 0) && (
              <span className="hidden sm:inline-block text-[12px] font-medium text-[#526275] tabular-nums shrink-0">
                {isSectionRefreshing
                  ? "Updating…"
                  : `${filteredExploreBattles.length} ${
                      filteredExploreBattles.length === 1 ? "duel" : "duels"
                    }`}
              </span>
            )}
          </div>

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
            exploreFilter !== "for_you" || searchFilter.trim() ? (
              (() => {
                const emptyCopy = getExploreEmptyCopy(
                  exploreFilter,
                  Boolean(searchFilter.trim())
                );
                return (
                  <FaceOffEmptyState
                    title={emptyCopy.title}
                    description={emptyCopy.body}
                    className="max-w-lg mx-auto"
                    primaryAction={
                      exploreFilter !== "for_you" ? (
                        <FaceOffButton variant="primary" onClick={() => setExploreFilter("for_you")}>
                          Show For You
                        </FaceOffButton>
                      ) : undefined
                    }
                  />
                );
              })()
            ) : (
              <div className="space-y-6">
                <FaceOffCard padding="lg" className="max-w-2xl">
                  <div className="space-y-3">
                    <h2 className="text-[21px] sm:text-[24px] font-display font-semibold tracking-[-0.02em] leading-tight text-[#15202E]">
                      Stage a 1v1 skill duel
                    </h2>
                    <p className="text-[13.5px] text-[#526275] leading-relaxed max-w-md">
                      Entries stay blind until both creators upload, then the community votes for 24 hours to award Arena XP.
                    </p>
                    <div className="pt-2">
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
                            className="w-full min-h-[58px] px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[#EBF1F8] text-left cursor-pointer transition-colors group"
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
            <div className="grid grid-cols-3 gap-1.5 sm:gap-3">
              {filteredExploreBattles.map((battle, idx) => renderExploreTile(battle, idx))}
            </div>
          )}
        </div>
      )}

      {/* SECTION 2: OPEN BATTLES */}
      {section === "open" && (
        <div className="space-y-4">
          {openBattles.length > 0 && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px] font-medium text-[#526275] tabular-nums">
                {filteredOpenBattles.length} open{" "}
                {filteredOpenBattles.length === 1 ? "challenge" : "challenges"}
              </span>
              <FaceOffSelect
                ariaLabel="Filter open challenges by format"
                value={openFormatFilter}
                onChange={setOpenFormatFilter}
                options={OPEN_FORMAT_OPTIONS}
              />
            </div>
          )}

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
                    onClick={() => setActiveBattleId(b.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setActiveBattleId(b.id);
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
                      {b.referenceImageUrl && !brokenImages[`open-ref-${b.id}`] && (
                        <img
                          src={b.referenceImageUrl}
                          alt="Challenge reference"
                          referrerPolicy="no-referrer"
                          onError={() => markBrokenImage(`open-ref-${b.id}`)}
                          className="w-16 h-16 rounded-2xl object-cover border border-[#E2E8F0] shrink-0 bg-[#EDF2F8]"
                        />
                      )}
                    </div>

                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="pt-3 border-t border-[#EAEFF6] flex items-center justify-between gap-2 mt-auto"
                    >
                      {isMine ? (
                        isConfirmingCancel ? (
                          <div className="flex items-center justify-between gap-2 w-full">
                            <span className="text-[12px] text-[#526275]">Cancel challenge?</span>
                            <div className="flex items-center gap-2 shrink-0">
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
                          </div>
                        ) : (
                          <>
                            <span className="text-[12px] text-[#526275] truncate">
                              Your open brief
                            </span>
                            <button
                              type="button"
                              onClick={() => setConfirmCancelId(b.id)}
                              className="ss-btn ss-btn-destructive-soft ss-btn-sm"
                            >
                              Cancel
                            </button>
                          </>
                        )
                      ) : (
                        <>
                          <span className="text-[12px] text-[#526275] truncate">
                            Slot B open
                          </span>
                          <FaceOffButton
                            variant="primary"
                            size="sm"
                            disabled={busyBattleId === b.id}
                            onClick={() => void handleJoinOpenBattle(b.id)}
                          >
                            {busyBattleId === b.id ? "Joining..." : "Accept Challenge"}
                          </FaceOffButton>
                        </>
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
                    <h3 className="font-display text-[13px] font-semibold text-[#526275]">
                      Pending invitations ({groupedMyBattles.pendingInvites.length})
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {groupedMyBattles.pendingInvites.map((b) => (
                        <FaceOffCard
                          key={b.id}
                          interactive
                          role="button"
                          tabIndex={0}
                          onClick={() => setActiveBattleId(b.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setActiveBattleId(b.id);
                            }
                          }}
                          className="border-[#D4DFEC] bg-[#F4F8FD] space-y-3 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <p className="text-[12px] font-semibold text-[#1B4370]">
                              Challenge from {b.creatorName}
                            </p>
                            <h4 className="text-[15.5px] font-display font-semibold text-[#15202E] line-clamp-2 mt-0.5">
                              {b.challengeTitle}
                            </h4>
                            <p className="text-[12px] text-[#526275] mt-0.5 capitalize">
                              {b.skillName} · {b.difficulty} · {b.submissionFormat}
                            </p>
                          </div>

                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="flex items-center justify-between gap-3 pt-2.5 border-t border-[#DCE5F0]"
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
                        <h3 className="font-display text-[13px] font-semibold text-[#526275]">
                          {group.title} ({group.items.length})
                        </h3>
                        <div className="rounded-3xl bg-white border border-[#E3E9F2] divide-y divide-[#EAEFF6] overflow-hidden shadow-[0_2px_10px_-3px_rgba(27,67,112,0.06)]">
                          {group.items.map((b) => {
                            const { label, isActionable } = renderBattleStatusLabel(b);
                            return (
                              <button
                                key={b.id}
                                type="button"
                                onClick={() => setActiveBattleId(b.id)}
                                className="w-full px-4 py-3.5 text-left flex items-center gap-3.5 cursor-pointer hover:bg-[#EBF1F8] transition-colors"
                              >
                                {b.thumbnailA &&
                                b.thumbnailB &&
                                !brokenImages[`my-a-${b.id}`] &&
                                !brokenImages[`my-b-${b.id}`] ? (
                                  <div className="w-12 h-12 rounded-xl overflow-hidden grid grid-cols-2 shrink-0 bg-[#EBF1F8] border border-[#E2E8F0]">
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
                                      className="w-full h-full object-cover border-l border-white/60"
                                    />
                                  </div>
                                ) : (
                                  <div className="w-12 h-12 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center shrink-0">
                                    <Swords className="w-4 h-4 text-[#15202E]" />
                                  </div>
                                )}

                                <div className="min-w-0 flex-1">
                                  <p className="text-[14.5px] font-semibold text-[#15202E] line-clamp-1">
                                    {b.challengeTitle}
                                  </p>
                                  <p className="text-[12px] text-[#526275] truncate mt-0.5">
                                    {b.skillName} · {b.creatorName.split(" ")[0]} vs{" "}
                                    {(b.opponentName || "Open Spot").split(" ")[0]}
                                  </p>
                                  <p
                                    className={`text-[12px] font-semibold mt-0.5 truncate ${
                                      isActionable
                                        ? "text-[#15202E]"
                                        : b.winnerId === currentUserId
                                        ? "text-[#15202E]"
                                        : "text-[#526275]"
                                    }`}
                                  >
                                    {label}
                                  </p>
                                </div>

                                <ChevronRight className="w-4 h-4 text-[#7B8A9C] shrink-0" />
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
                              onClick={() => setActiveBattleId(b.id)}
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
                  <div className="rounded-3xl bg-white border border-[#E3E9F2] divide-y divide-[#EAEFF6] overflow-hidden shadow-[0_2px_10px_-3px_rgba(27,67,112,0.06)]">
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
                    <div className="rounded-3xl border border-[#C9D6E6] overflow-hidden shadow-[0_4px_14px_-6px_rgba(27,67,112,0.1)]">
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
            setActiveBattleId(created.id);
          }}
        />
      )}

      {activeBattleId && (
        <FaceOffBattleDetailModal
          battleId={activeBattleId}
          initialBattle={activeBattle}
          currentUserId={currentUserId}
          currentUserEmail={currentUserEmail}
          onClose={() => setActiveBattleId(null)}
          onSelectUser={onSelectUser}
          onBattleMutated={upsertBattleInState}
          onRematch={handleRematchFromBattle}
          onViewRankings={() => {
            setActiveBattleId(null);
            setSection("rankings");
          }}
        />
      )}
    </div>
  );
}
