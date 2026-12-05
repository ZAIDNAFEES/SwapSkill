import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Swords,
  Globe,
  Plus,
  RefreshCw,
  Loader2,
  BadgeCheck,
  Inbox,
  Award,
  ArrowRight,
  Check,
  X,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Trophy,
  Image as ImageIcon,
  FileText,
  Link2,
  Clock,
} from "lucide-react";
import { DEFAULT_AVATAR, getUserProfilePhoto, UserProfile } from "../../types";
import { groupMyFaceOffBattles } from "../../../server/faceOffLogic";
import {
  cancelFaceOffBattle,
  fetchExploreFaceOffBattles,
  fetchFaceOffProfile,
  fetchFaceOffRankings,
  fetchFollowingUserIds,
  fetchMyFaceOffBattles,
  fetchOpenFaceOffBattles,
  isFaceOffVotingClosed,
  respondToFaceOffBattle,
  subscribeFaceOffMutated,
} from "../../services/faceOffService";
import type {
  FaceOffBattle,
  FaceOffProfile,
  FaceOffSubmissionFormat,
} from "../../types/faceOff";
import SmartImage from "../SmartImage";
import CreateFaceOffModal from "./CreateFaceOffModal";
import FaceOffBattleDetailModal from "./FaceOffBattleDetailModal";

interface FaceOffExploreViewProps {
  currentUserId: string;
  currentUserEmail?: string | null;
  currentUserProfile: UserProfile | null;
  discoveryUsers: UserProfile[];
  initialBattleId?: string | null;
  initialOpponent?: UserProfile | null;
  createTriggerCount?: number;
  searchFilter?: string;
  onClearInitialBattleId?: () => void;
  onClearInitialOpponent?: () => void;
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

const QUICK_LAUNCH_SKILLS = [
  "UI Design",
  "Coding",
  "Photography",
  "Digital Art",
  "Video Editing",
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

function getWinRateNumber(wins: number, totalBattles: number): number {
  if (!totalBattles || totalBattles <= 0) return 0;
  return Math.round((wins / totalBattles) * 100);
}

function getWinRateLabel(wins: number, totalBattles: number): string {
  return `${getWinRateNumber(wins, totalBattles)}%`;
}

type RankingsSortMode = "xp" | "win_rate" | "wins";

function getArenaTierInfo(xp: number): {
  label: string;
  nextMilestone: number;
  progressPct: number;
} {
  if (xp >= 600) {
    return {
      label: "Grandmaster",
      nextMilestone: 1000,
      progressPct: Math.min(100, Math.round((xp / 1000) * 100)),
    };
  }
  if (xp >= 300) {
    return {
      label: "Specialist",
      nextMilestone: 600,
      progressPct: Math.round(((xp - 300) / 300) * 100),
    };
  }
  if (xp >= 100) {
    return {
      label: "Contender",
      nextMilestone: 300,
      progressPct: Math.round(((xp - 100) / 200) * 100),
    };
  }
  return {
    label: "Starter",
    nextMilestone: 100,
    progressPct: Math.max(0, Math.min(100, Math.round((xp / 100) * 100))),
  };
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
        body: "Check back later or explore open community challenges ready for a challenger.",
      };
    case "completed":
      return {
        title: "No finished face-offs yet",
        body: "Once a 24-hour vote wraps up, official winners and final breakdowns live here.",
      };
    default:
      return {
        title: "No battles in this view",
        body: "Try another feed filter or check open community prompts.",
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
  createTriggerCount = 0,
  searchFilter = "",
  onClearInitialBattleId,
  onClearInitialOpponent,
  onSelectUser,
}: FaceOffExploreViewProps) {
  const [section, setSection] = useState<FaceOffSection>("explore");
  const [exploreFilter, setExploreFilter] = useState<ExploreFilter>("for_you");
  const [openFormatFilter, setOpenFormatFilter] = useState<OpenFormatFilter>("all");
  const [showArchivedHistory, setShowArchivedHistory] = useState(false);

  const [exploreBattles, setExploreBattles] = useState<FaceOffBattle[]>([]);
  const [openBattles, setOpenBattles] = useState<FaceOffBattle[]>([]);
  const [myBattles, setMyBattles] = useState<FaceOffBattle[]>([]);
  const [rankings, setRankings] = useState<FaceOffProfile[]>([]);
  const [myFaceOffProfile, setMyFaceOffProfile] = useState<FaceOffProfile | null>(null);
  const [followingIds, setFollowingIds] = useState<Set<string>>(new Set());

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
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
    if (createTriggerCount > 0) {
      setPrefillOpponent(null);
      setPrefillSkill(null);
      setPrefillMode(section === "open" ? "open" : undefined);
      setPrefillFormat(undefined);
      setShowCreateModal(true);
    }
  }, [createTriggerCount, section]);

  const loadSectionData = useCallback(
    async (targetSection: FaceOffSection, force = false) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        if (targetSection === "explore") {
          const battles = await fetchExploreFaceOffBattles(force);
          setExploreBattles(battles);
        } else if (targetSection === "open") {
          const list = await fetchOpenFaceOffBattles(force);
          setOpenBattles(list);
        } else if (targetSection === "my_battles") {
          const [list, profile] = await Promise.all([
            fetchMyFaceOffBattles(currentUserId, force),
            fetchFaceOffProfile(currentUserId),
          ]);
          setMyBattles(list);
          setMyFaceOffProfile(profile);
        } else if (targetSection === "rankings") {
          const [board, mine] = await Promise.all([
            fetchFaceOffRankings(force),
            fetchFaceOffProfile(currentUserId),
          ]);
          setRankings(board);
          setMyFaceOffProfile(mine);
        }
      } catch (err: any) {
        setErrorMsg(err?.message || "Could not load Skill Face-Off.");
      } finally {
        setLoading(false);
      }
    },
    [currentUserId]
  );

  useEffect(() => {
    void loadSectionData(section, false);
  }, [section, loadSectionData]);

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
      if (list.length >= 8) break;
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

  // Spotlight the top live or most recent battle when browsing Explore (never duplicate in grid)
  const spotlightBattle = useMemo(() => {
    if (section !== "explore" || filteredExploreBattles.length === 0) return null;
    const now = Date.now();
    const live = filteredExploreBattles.find(
      (b) => b.status === "voting" && !isFaceOffVotingClosed(b, now)
    );
    return live || filteredExploreBattles[0];
  }, [section, filteredExploreBattles]);

  const gridBattles = useMemo(() => {
    if (!spotlightBattle) return filteredExploreBattles;
    return filteredExploreBattles.filter((b) => b.id !== spotlightBattle.id);
  }, [filteredExploreBattles, spotlightBattle]);

  const filteredOpenBattles = useMemo(() => {
    if (openFormatFilter === "all") return openBattles;
    return openBattles.filter((b) => b.submissionFormat === openFormatFilter);
  }, [openBattles, openFormatFilter]);

  const groupedMyBattles = useMemo(
    () => groupMyFaceOffBattles(myBattles, currentUserId),
    [myBattles, currentUserId]
  );

  const myRankingPosition = useMemo(() => {
    const idx = rankings.findIndex((r) => r.uid === currentUserId);
    return idx >= 0 ? idx + 1 : null;
  }, [rankings, currentUserId]);

  const sortedRankings = useMemo(() => {
    if (rankings.length === 0) return [];
    const copy = [...rankings];
    if (rankingsSort === "win_rate") {
      copy.sort((a, b) => {
        const rateDiff =
          getWinRateNumber(b.wins, b.totalBattles) - getWinRateNumber(a.wins, a.totalBattles);
        if (rateDiff !== 0) return rateDiff;
        if (b.wins !== a.wins) return b.wins - a.wins;
        return (b.xp || 0) - (a.xp || 0);
      });
    } else if (rankingsSort === "wins") {
      copy.sort((a, b) => {
        if ((b.wins || 0) !== (a.wins || 0)) return (b.wins || 0) - (a.wins || 0);
        return (b.xp || 0) - (a.xp || 0);
      });
    } else {
      copy.sort((a, b) => (b.xp || 0) - (a.xp || 0));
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

  const handleChallengeFromLeaderboard = (entry: FaceOffProfile) => {
    if (entry.uid === currentUserId) return;
    const matched = discoveryUsers.find((u) => u.uid === entry.uid);
    const target: UserProfile =
      matched ||
      ({
        uid: entry.uid,
        fullName: entry.fullName,
        username: entry.username || "",
        photoUrl: entry.photoUrl || "",
        bio: "",
        skillsToTeach: [],
        skillsToLearn: [],
      } as UserProfile);
    openCreateFlow({ opponent: target, skill: matched?.skillsToTeach?.[0] || null });
  };

  const markBrokenImage = (key: string) => {
    setBrokenImages((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  const renderBattleStatusLabel = (b: FaceOffBattle): { label: string; isActionable: boolean } => {
    const now = Date.now();
    if (b.judgeIds?.includes(currentUserId) && !b.judgeSubmittedIds?.includes(currentUserId)) {
      if (b.status === "voting" || b.status === "judging") {
        return { label: "Judge Scorecard Needed", isActionable: true };
      }
    }
    if (b.status === "pending_invite") {
      return b.submissionDeadlineMs <= now
        ? { label: "Invite Expired", isActionable: false }
        : { label: `Awaiting ${b.opponentName || "Opponent"}`, isActionable: false };
    }
    if (b.status === "open") {
      return b.submissionDeadlineMs <= now
        ? { label: "Open Spot Expired", isActionable: false }
        : { label: "Open Spot · Awaiting Challenger", isActionable: false };
    }
    if (b.status === "submitting") {
      if (b.submissionDeadlineMs <= now) {
        return { label: "Submission Window Closed", isActionable: false };
      }
      return b.submittedUserIds.includes(currentUserId)
        ? { label: "Entry Saved · Waiting Opponent", isActionable: false }
        : { label: "Action Required · Upload Entry", isActionable: true };
    }
    if (b.status === "voting") {
      if (isFaceOffVotingClosed(b, now)) {
        return { label: "Ready to Finalize Result", isActionable: true };
      }
      return {
        label: `Voting Live · ${formatTimeRemaining(b.votingEndsAtMs)}`,
        isActionable: false,
      };
    }
    if (b.status === "judging") {
      return { label: "In Expert Judging", isActionable: false };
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
          ? "You Won"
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

  return (
    <div className="max-w-6xl mx-auto w-full px-4 sm:px-6 lg:px-8 pb-28 space-y-5">
      {/* Crisp Section Navigation Bar */}
      <div className="flex items-center justify-between gap-2 border-b border-[#E5E0D5]">
        <nav
          aria-label="Skill Face-Off sections"
          className="flex items-center gap-5 sm:gap-8 overflow-x-auto no-scrollbar"
        >
          {(
            [
              { id: "explore", label: "Explore" },
              {
                id: "open",
                label: "Open",
                badge: openBattles.length > 0 ? openBattles.length : undefined,
              },
              {
                id: "my_battles",
                label: "My Battles",
                badge:
                  groupedMyBattles.pendingInvites.length > 0
                    ? groupedMyBattles.pendingInvites.length
                    : undefined,
              },
              { id: "rankings", label: "Rankings" },
            ] as Array<{ id: FaceOffSection; label: string; badge?: number }>
          ).map((tab) => {
            const active = section === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSection(tab.id)}
                className={`min-h-[46px] py-2.5 text-[14px] whitespace-nowrap shrink-0 relative transition-colors duration-150 cursor-pointer inline-flex items-center gap-1.5 ${
                  active
                    ? "text-[#0D0D0F] font-semibold"
                    : "text-[#71717A] font-medium hover:text-[#0D0D0F]"
                }`}
              >
                <span>{tab.label}</span>
                {typeof tab.badge === "number" && (
                  <span className="text-[11.5px] font-bold text-[#9A7A42] tabular-nums">
                    {tab.badge}
                  </span>
                )}
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-[2px] bg-[#0D0D0F] rounded-full"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <button
          type="button"
          onClick={() => void loadSectionData(section, true)}
          className="min-w-[44px] min-h-[44px] -mr-2 flex items-center justify-center text-[#71717A] hover:text-[#0D0D0F] transition cursor-pointer shrink-0 active:scale-[0.95]"
          aria-label="Refresh Skill Face-Off"
        >
          <span className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-[#EAE5DA]/75 transition-colors">
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin text-[#9A7A42]" : ""}`} />
          </span>
        </button>
      </div>

      {/* Tactile Explore Filter Strip */}
      {section === "explore" && (
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar p-1 rounded-xl bg-[#EFECE4]/80 sm:w-fit">
          {(
            [
              { id: "for_you", label: "For You" },
              { id: "voting_live", label: "Voting Live" },
              { id: "trending", label: "Trending" },
              { id: "following", label: "Following" },
              { id: "ending_soon", label: "Ending Soon" },
              { id: "completed", label: "Completed" },
            ] as const
          ).map((chip) => {
            const active = exploreFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => setExploreFilter(chip.id)}
                className={`h-8 px-3 rounded-[9px] text-[12.5px] whitespace-nowrap transition-all duration-150 cursor-pointer shrink-0 ${
                  active
                    ? "bg-[#FFFFFF] text-[#0D0D0F] font-semibold shadow-[0_1px_2px_rgba(13,13,15,0.08)]"
                    : "text-[#6B6B73] font-medium hover:text-[#0D0D0F]"
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      )}

      {errorMsg && (
        <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-[13px] font-medium">
          {errorMsg}
        </div>
      )}

      {/* SECTION 1: EXPLORE FEED */}
      {section === "explore" && (
        <>
          {loading ? (
            <div className="space-y-4">
              <div className="h-56 sm:h-64 rounded-[22px] bg-[#E8E4DB]/60 animate-pulse" />
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="aspect-[4/5] rounded-2xl bg-[#E8E4DB]/60 animate-pulse"
                  />
                ))}
              </div>
            </div>
          ) : filteredExploreBattles.length === 0 ? (
            exploreFilter !== "for_you" || searchFilter.trim() ? (
              (() => {
                const emptyCopy = getExploreEmptyCopy(
                  exploreFilter,
                  Boolean(searchFilter.trim())
                );
                return (
                  <div className="rounded-[22px] bg-[#FFFFFF] border border-[#E5E0D5] px-6 py-10 sm:py-12 text-center max-w-lg mx-auto my-2 shadow-[0_1px_2px_rgba(13,13,15,0.04),0_8px_24px_rgba(13,13,15,0.03)]">
                    <div className="w-11 h-11 rounded-2xl bg-[#F7F4EE] border border-[#E6E1D6] mx-auto flex items-center justify-center mb-4">
                      <Swords className="w-5 h-5 text-[#9A7A42]" strokeWidth={1.75} />
                    </div>
                    <h2 className="text-[17px] font-bold text-[#0D0D0F] tracking-[-0.02em]">
                      {emptyCopy.title}
                    </h2>
                    <p className="text-[13.5px] text-[#71717A] max-w-xs mx-auto mt-1.5 leading-relaxed">
                      {emptyCopy.body}
                    </p>
                    <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setExploreFilter("for_you")}
                        className="h-10 px-5 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13px] font-semibold cursor-pointer transition active:scale-[0.98]"
                      >
                        Show For You
                      </button>
                      <button
                        type="button"
                        onClick={() => setSection("open")}
                        className="h-10 px-5 rounded-xl bg-[#F7F4EE] hover:bg-[#EFEBE2] border border-[#E2DDD2] text-[#0D0D0F] text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition active:scale-[0.98]"
                      >
                        <span>Browse Open</span>
                        <ArrowRight className="w-3.5 h-3.5 text-[#71717A]" />
                      </button>
                    </div>
                  </div>
                );
              })()
            ) : (
              <div className="space-y-6 pt-0.5">
                {/* Flagship Editorial Arena Launch Stage */}
                <div className="rounded-[22px] overflow-hidden border border-[#E2DDD2] bg-[#FFFFFF] shadow-[0_2px_10px_rgba(13,13,15,0.04),0_12px_32px_rgba(13,13,15,0.03)]">
                  <div className="bg-[#0D0D0F] text-[#F7F4EE] p-5 sm:p-7 grid grid-cols-1 md:grid-cols-[1.35fr_1fr] gap-6 items-center">
                    <div className="space-y-4">
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#C9A96E]">
                          1v1 Skill Arena
                        </p>
                        <h2 className="text-[22px] sm:text-[26px] font-bold tracking-[-0.025em] leading-[1.16] text-[#F7F4EE]">
                          Stage a head-to-head skill duel
                        </h2>
                        <p className="text-[13.5px] text-[#A1A1AA] leading-relaxed max-w-md">
                          Both creators upload blindly before reveal. The community votes for 24 hours to crown the winner and award XP.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5 pt-1">
                        <button
                          type="button"
                          onClick={() => openCreateFlow({ mode: "direct" })}
                          className="h-11 px-5 rounded-xl bg-[#C9A96E] hover:bg-[#D4B780] text-[#0D0D0F] text-[13.5px] font-semibold inline-flex items-center gap-2 cursor-pointer transition active:scale-[0.98] whitespace-nowrap"
                        >
                          <Swords className="w-4 h-4 shrink-0" />
                          <span>Challenge 1v1</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => openCreateFlow({ mode: "open" })}
                          className="h-11 px-4 rounded-xl bg-white/10 hover:bg-white/15 border border-white/12 text-[#F7F4EE] text-[13.5px] font-semibold inline-flex items-center gap-2 cursor-pointer transition active:scale-[0.98] whitespace-nowrap"
                        >
                          <Globe className="w-4 h-4 text-[#C9A96E] shrink-0" />
                          <span>Post Open Brief</span>
                        </button>
                      </div>
                    </div>

                    {/* Architectural Matchup Schematic Preview (Clean Visual Storytelling) */}
                    <div className="hidden sm:block rounded-2xl bg-[#16161A] border border-white/10 p-4 space-y-3">
                      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2.5">
                        <div className="rounded-xl bg-[#1F1F24] border border-white/8 p-3 space-y-1.5">
                          <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#A1A1AA] block">
                            Slot A
                          </span>
                          <p className="text-[12.5px] font-semibold text-[#F7F4EE]">
                            Your Entry
                          </p>
                          <p className="text-[11px] text-[#71717A]">Sealed until reveal</p>
                        </div>

                        <span className="w-7 h-7 rounded-full bg-[#C9A96E] text-[#0D0D0F] text-[10px] font-bold flex items-center justify-center shrink-0">
                          VS
                        </span>

                        <div className="rounded-xl bg-[#1F1F24] border border-white/8 p-3 space-y-1.5">
                          <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#C9A96E] block">
                            Slot B
                          </span>
                          <p className="text-[12.5px] font-semibold text-[#F7F4EE]">
                            Challenger
                          </p>
                          <p className="text-[11px] text-[#71717A]">1v1 or Open Spot</p>
                        </div>
                      </div>

                      <div className="pt-2.5 border-t border-white/8 flex items-center justify-between text-[11.5px] text-[#A1A1AA]">
                        <span>1. Brief</span>
                        <span className="text-white/25">·</span>
                        <span>2. Blind Upload</span>
                        <span className="text-white/25">·</span>
                        <span className="text-[#C9A96E] font-medium">3. 24h Public Vote</span>
                      </div>
                    </div>
                  </div>

                  {/* Quick-Launch Skill Strip */}
                  <div className="px-5 py-3.5 bg-[#FFFFFF] flex items-center justify-between gap-3 flex-wrap sm:flex-nowrap">
                    <div className="flex items-center gap-2 overflow-x-auto no-scrollbar min-w-0 flex-1">
                      <span className="text-[11.5px] font-semibold text-[#71717A] shrink-0">
                        Quick start:
                      </span>
                      {QUICK_LAUNCH_SKILLS.map((skill) => (
                        <button
                          key={skill}
                          type="button"
                          onClick={() => openCreateFlow({ skill, mode: "open" })}
                          className="h-8 px-3 rounded-lg bg-[#F7F4EE] hover:bg-[#0D0D0F] text-[#0D0D0F] hover:text-[#F7F4EE] border border-[#E6E1D6] hover:border-[#0D0D0F] text-[12px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                        >
                          {skill}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => setSection("open")}
                      className="text-[12.5px] font-semibold text-[#0D0D0F] hover:text-[#9A7A42] inline-flex items-center gap-1 cursor-pointer transition shrink-0 whitespace-nowrap py-1"
                    >
                      <span>Open prompts</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Quick-Challenge Network Roster */}
                {suggestedChallengers.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex items-baseline justify-between px-0.5">
                      <h3 className="text-[14px] font-bold text-[#0D0D0F] tracking-[-0.01em]">
                        Challenge Someone
                      </h3>
                      <span className="text-[12px] text-[#71717A]">
                        Instant 1v1 invite
                      </span>
                    </div>

                    <div className="flex gap-3 overflow-x-auto no-scrollbar pb-1 sm:grid sm:grid-cols-3 lg:grid-cols-4 sm:overflow-visible">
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
                          <div
                            key={person.uid}
                            className="min-w-[168px] max-w-[180px] sm:min-w-0 sm:max-w-none p-3.5 rounded-2xl bg-[#FFFFFF] border border-[#E6E1D6] hover:border-[#D0C8B8] shadow-[0_1px_2px_rgba(13,13,15,0.03)] flex flex-col gap-3.5 transition shrink-0"
                          >
                            <button
                              type="button"
                              onClick={() => onSelectUser(person.uid)}
                              className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer group/person"
                            >
                              <SmartImage
                                src={getUserProfilePhoto(person) || DEFAULT_AVATAR}
                                alt={displayName}
                                fallbackType="profile"
                                fullName={displayName}
                                sizeType="thumbnail"
                                className="w-11 h-11 rounded-full object-cover border border-[#E8E4DB] shrink-0"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1 min-w-0">
                                  <span className="text-[13.5px] font-semibold text-[#0D0D0F] group-hover/person:text-[#9A7A42] truncate transition-colors">
                                    {displayName}
                                  </span>
                                  {isUserVerified(person) && (
                                    <BadgeCheck className="w-3.5 h-3.5 text-[#C9A96E] shrink-0" />
                                  )}
                                </div>
                                <span className="text-[11.5px] text-[#71717A] truncate block">
                                  {primarySkill}
                                </span>
                              </div>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                openCreateFlow({
                                  opponent: person,
                                  skill: person.skillsToTeach?.[0] || null,
                                  mode: "direct",
                                })
                              }
                              className="mt-auto h-10 w-full rounded-xl bg-[#F7F4EE] hover:bg-[#0D0D0F] text-[#0D0D0F] hover:text-[#F7F4EE] border border-[#E5E0D5] hover:border-[#0D0D0F] text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.98]"
                            >
                              <Swords className="w-3.5 h-3.5 text-[#9A7A42]" />
                              <span>Challenge</span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )
          ) : (
            <div className="space-y-5">
              {/* Featured Matchup Card */}
              {spotlightBattle &&
                (() => {
                  const spotClosed = isFaceOffVotingClosed(spotlightBattle);
                  const spotStatusLabel =
                    spotlightBattle.status === "voting"
                      ? spotClosed
                        ? "Voting Ended"
                        : "Voting Live"
                      : spotlightBattle.status === "completed"
                      ? "Completed"
                      : "In Judging";
                  const showSpotVotes =
                    spotlightBattle.status === "completed" ||
                    (spotlightBattle.status === "voting" && spotClosed);

                  return (
                    <button
                      type="button"
                      onClick={() => setActiveBattleId(spotlightBattle.id)}
                      className="group w-full rounded-[22px] bg-[#FFFFFF] border border-[#E5E0D5] hover:border-[#D0C8B8] overflow-hidden text-left shadow-[0_2px_10px_rgba(13,13,15,0.04),0_10px_28px_rgba(13,13,15,0.03)] cursor-pointer transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0D0D0F]"
                    >
                      <div className="relative h-48 sm:h-60 w-full grid grid-cols-2 gap-[1px] bg-[#E8E4DB]">
                        <div className="relative h-full bg-[#1C1C20] overflow-hidden">
                          {spotlightBattle.thumbnailA &&
                          !brokenImages[`spot-a-${spotlightBattle.id}`] ? (
                            <img
                              src={spotlightBattle.thumbnailA}
                              alt={`${spotlightBattle.creatorName} submission cover`}
                              referrerPolicy="no-referrer"
                              onError={() => markBrokenImage(`spot-a-${spotlightBattle.id}`)}
                              className="w-full h-full object-cover transition duration-300 group-hover:scale-[1.03]"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center bg-[#F2EFE8]">
                              <Swords className="w-6 h-6 text-[#9A7A42]/60" />
                            </div>
                          )}
                        </div>

                        <div className="relative h-full bg-[#1C1C20] overflow-hidden">
                          {spotlightBattle.thumbnailB &&
                          !brokenImages[`spot-b-${spotlightBattle.id}`] ? (
                            <img
                              src={spotlightBattle.thumbnailB}
                              alt={`${spotlightBattle.opponentName || "Opponent"} submission cover`}
                              referrerPolicy="no-referrer"
                              onError={() => markBrokenImage(`spot-b-${spotlightBattle.id}`)}
                              className="w-full h-full object-cover transition duration-300 group-hover:scale-[1.03]"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center bg-[#F2EFE8]">
                              <Swords className="w-6 h-6 text-[#9A7A42]/60" />
                            </div>
                          )}
                        </div>

                        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                          <span className="w-8 h-8 rounded-full bg-[#0D0D0F]/90 border border-white/15 text-[#F7F4EE] text-[10px] font-bold flex items-center justify-center shadow-md">
                            VS
                          </span>
                        </div>
                      </div>

                      <div className="p-4 sm:p-5 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-[12px] text-[#71717A] font-medium truncate">
                              <span
                                className={
                                  spotlightBattle.status === "voting" && !spotClosed
                                    ? "text-[#9A7A42] font-semibold"
                                    : "text-[#52525B] font-semibold"
                                }
                              >
                                {spotStatusLabel}
                              </span>
                              {spotlightBattle.status === "voting" &&
                                !spotClosed &&
                                spotlightBattle.votingEndsAtMs && (
                                  <span className="tabular-nums">
                                    {" "}
                                    · {formatTimeRemaining(spotlightBattle.votingEndsAtMs)}
                                  </span>
                                )}{" "}
                              · {spotlightBattle.skillName} · {spotlightBattle.difficulty}
                            </p>
                            <h2 className="text-[17px] sm:text-[18.5px] font-bold text-[#0D0D0F] tracking-[-0.015em] leading-snug line-clamp-1 mt-1 group-hover:text-[#9A7A42] transition-colors">
                              {spotlightBattle.challengeTitle}
                            </h2>
                          </div>
                          {showSpotVotes && (
                            <span className="text-[12px] font-semibold text-[#52525B] tabular-nums shrink-0 mt-0.5">
                              {spotlightBattle.totalVotes}{" "}
                              {spotlightBattle.totalVotes === 1 ? "vote" : "votes"}
                            </span>
                          )}
                        </div>

                        <div className="pt-2.5 border-t border-[#F0ECE3] flex items-center justify-between gap-2 text-[12.5px]">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <SmartImage
                              src={spotlightBattle.creatorPhoto || DEFAULT_AVATAR}
                              alt={spotlightBattle.creatorName}
                              fallbackType="profile"
                              fullName={spotlightBattle.creatorName}
                              className="w-5 h-5 rounded-full object-cover shrink-0 border border-[#E8E4DB]"
                            />
                            <span className="font-medium text-[#0D0D0F] truncate max-w-[100px] sm:max-w-none">
                              {spotlightBattle.creatorName}
                            </span>
                            <span className="text-[#71717A] shrink-0">vs</span>
                            <SmartImage
                              src={spotlightBattle.opponentPhoto || DEFAULT_AVATAR}
                              alt={spotlightBattle.opponentName || "Opponent"}
                              fallbackType="profile"
                              fullName={spotlightBattle.opponentName || "Challenger"}
                              className="w-5 h-5 rounded-full object-cover shrink-0 border border-[#E8E4DB]"
                            />
                            <span className="font-medium text-[#0D0D0F] truncate max-w-[100px] sm:max-w-none">
                              {spotlightBattle.opponentName || "Challenger"}
                            </span>
                          </div>

                          <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#9A7A42] shrink-0">
                            <span>
                              {spotlightBattle.status === "voting" && !spotClosed
                                ? "Inspect & Vote"
                                : "View"}
                            </span>
                            <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })()}

              {/* Artwork-First Responsive Matchup Grid */}
              {gridBattles.length > 0 && (
                <div className="space-y-3">
                  <div className="flex items-baseline justify-between px-0.5">
                    <h3 className="text-[14px] font-bold text-[#0D0D0F] tracking-[-0.01em]">
                      More Matchups
                    </h3>
                    <span className="text-[12px] text-[#71717A] tabular-nums">
                      {gridBattles.length} {gridBattles.length === 1 ? "battle" : "battles"}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                    {gridBattles.map((battle) => {
                      const closed = isFaceOffVotingClosed(battle);
                      const isLive = battle.status === "voting" && !closed;
                      const isDone = battle.status === "completed";
                      const statusNote = isLive
                        ? "Live"
                        : isDone
                        ? "Final"
                        : battle.status === "voting"
                        ? "Ended"
                        : "Judging";
                      return (
                        <button
                          key={battle.id}
                          type="button"
                          onClick={() => setActiveBattleId(battle.id)}
                          className="group relative aspect-[4/5] w-full rounded-xl sm:rounded-2xl overflow-hidden bg-[#EAE5DA] border border-[#E6E1D6] text-left cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0D0D0F]"
                        >
                          <div className="absolute inset-0 grid grid-cols-2 gap-[1px] bg-white/40">
                            <div className="relative h-full bg-[#1C1C20] overflow-hidden">
                              {battle.thumbnailA && !brokenImages[`a-${battle.id}`] ? (
                                <img
                                  src={battle.thumbnailA}
                                  alt={`${battle.creatorName} cover`}
                                  referrerPolicy="no-referrer"
                                  loading="lazy"
                                  onError={() => markBrokenImage(`a-${battle.id}`)}
                                  className="w-full h-full object-cover transition duration-200 group-hover:scale-[1.03]"
                                />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center bg-[#EFECE4]">
                                  <Swords className="w-4 h-4 text-[#9A7A42]/50" />
                                </div>
                              )}
                            </div>
                            <div className="relative h-full bg-[#1C1C20] overflow-hidden">
                              {battle.thumbnailB && !brokenImages[`b-${battle.id}`] ? (
                                <img
                                  src={battle.thumbnailB}
                                  alt={`${battle.opponentName || "Opponent"} cover`}
                                  referrerPolicy="no-referrer"
                                  loading="lazy"
                                  onError={() => markBrokenImage(`b-${battle.id}`)}
                                  className="w-full h-full object-cover transition duration-200 group-hover:scale-[1.03]"
                                />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center bg-[#EFECE4]">
                                  <Swords className="w-4 h-4 text-[#9A7A42]/50" />
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="absolute inset-x-0 bottom-0 p-2.5 sm:p-3 bg-gradient-to-t from-black/88 via-black/45 to-transparent pointer-events-none">
                            <p className="text-[11.5px] sm:text-[13px] font-semibold text-white line-clamp-1 leading-tight">
                              {battle.challengeTitle}
                            </p>
                            <p className="text-[10.5px] text-white/80 truncate mt-0.5">
                              {battle.skillName} · {statusNote}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* SECTION 2: OPEN BATTLES */}
      {section === "open" && (
        <div className="space-y-4">
          {openBattles.length > 0 && (
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 p-1 rounded-xl bg-[#EFECE4]/80 overflow-x-auto no-scrollbar">
                {(
                  [
                    { id: "all", label: "All Formats" },
                    { id: "image", label: "Image" },
                    { id: "text", label: "Text" },
                    { id: "link", label: "Link" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setOpenFormatFilter(opt.id)}
                    className={`h-8 px-3 rounded-[9px] text-[12.5px] whitespace-nowrap cursor-pointer transition-all duration-150 ${
                      openFormatFilter === opt.id
                        ? "bg-[#FFFFFF] text-[#0D0D0F] font-semibold shadow-[0_1px_2px_rgba(13,13,15,0.08)]"
                        : "text-[#6B6B73] font-medium hover:text-[#0D0D0F]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <span className="text-[12px] text-[#71717A] tabular-nums shrink-0">
                {filteredOpenBattles.length} open
              </span>
            </div>
          )}

          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-44 rounded-[22px] bg-[#E8E4DB]/60 animate-pulse" />
              ))}
            </div>
          ) : filteredOpenBattles.length === 0 ? (
            openBattles.length > 0 && openFormatFilter !== "all" ? (
              <div className="rounded-[22px] bg-[#FFFFFF] border border-[#E5E0D5] px-6 py-10 sm:py-12 text-center max-w-lg mx-auto my-2 shadow-[0_1px_2px_rgba(13,13,15,0.04)]">
                <div className="w-11 h-11 rounded-2xl bg-[#F7F4EE] border border-[#E6E1D6] mx-auto flex items-center justify-center mb-4">
                  <Globe className="w-5 h-5 text-[#9A7A42]" strokeWidth={1.75} />
                </div>
                <h3 className="text-[17px] font-bold text-[#0D0D0F] tracking-[-0.02em]">
                  No open {openFormatFilter} battles
                </h3>
                <p className="text-[13.5px] text-[#71717A] mt-1.5 max-w-xs mx-auto leading-relaxed">
                  Switch back to all formats or publish a new {openFormatFilter} challenge.
                </p>
                <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setOpenFormatFilter("all")}
                    className="h-10 px-5 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13px] font-semibold cursor-pointer transition active:scale-[0.98]"
                  >
                    Show All Formats
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      openCreateFlow({ mode: "open", format: openFormatFilter })
                    }
                    className="h-10 px-5 rounded-xl bg-[#F7F4EE] hover:bg-[#EFEBE2] border border-[#E2DDD2] text-[#0D0D0F] text-[13px] font-semibold cursor-pointer transition active:scale-[0.98]"
                  >
                    New Open Prompt
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded-[22px] bg-[#FFFFFF] border border-[#E5E0D5] overflow-hidden shadow-[0_2px_10px_rgba(13,13,15,0.04)]">
                <div className="p-6 sm:p-7 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#F0ECE3]">
                  <div className="space-y-1.5 max-w-lg">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#9A7A42]">
                      Open Arena
                    </p>
                    <h3 className="text-[19px] sm:text-[21px] font-bold text-[#0D0D0F] tracking-[-0.02em]">
                      No open prompts waiting right now
                    </h3>
                    <p className="text-[13.5px] text-[#71717A] leading-relaxed">
                      Publish a challenge brief in any format — the first creator to step up fills Slot B and locks in the duel.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openCreateFlow({ mode: "open" })}
                    className="h-11 px-5 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition active:scale-[0.98] shrink-0 whitespace-nowrap"
                  >
                    <Plus className="w-4 h-4 text-[#C9A96E]" />
                    <span>Create Open Prompt</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#F0ECE3] bg-[#FAF8F4]/70">
                  {(
                    [
                      {
                        format: "image",
                        title: "Visual Duel",
                        subtitle: "UI screens, photography, art",
                        Icon: ImageIcon,
                      },
                      {
                        format: "text",
                        title: "Written Duel",
                        subtitle: "Copywriting, essays, scripts",
                        Icon: FileText,
                      },
                      {
                        format: "link",
                        title: "Live Build Duel",
                        subtitle: "Code repos, demos, prototypes",
                        Icon: Link2,
                      },
                    ] as const
                  ).map(({ format, title, subtitle, Icon }) => (
                    <button
                      key={format}
                      type="button"
                      onClick={() => openCreateFlow({ mode: "open", format })}
                      className="p-4 sm:p-5 text-left hover:bg-[#FFFFFF] transition flex items-center justify-between gap-3 cursor-pointer group"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-9 h-9 rounded-xl bg-[#FFFFFF] border border-[#E6E1D6] flex items-center justify-center shrink-0 text-[#9A7A42]">
                          <Icon className="w-4 h-4" />
                        </span>
                        <div className="min-w-0">
                          <p className="text-[13.5px] font-semibold text-[#0D0D0F] group-hover:text-[#9A7A42] transition-colors truncate">
                            {title}
                          </p>
                          <p className="text-[11.5px] text-[#71717A] truncate">{subtitle}</p>
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-[#A1A1AA] group-hover:text-[#0D0D0F] shrink-0 transition" />
                    </button>
                  ))}
                </div>
              </div>
            )
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {filteredOpenBattles.map((b) => {
                const isMine = b.creatorId === currentUserId;
                const isConfirmingCancel = confirmCancelId === b.id;
                return (
                  <div
                    key={b.id}
                    className="p-4 sm:p-5 rounded-[22px] bg-[#FFFFFF] border border-[#E5E0D5] hover:border-[#D0C8B8] flex flex-col gap-3.5 shadow-[0_1px_2px_rgba(13,13,15,0.04)] transition"
                  >
                    <div className="flex items-start justify-between gap-2.5">
                      <button
                        type="button"
                        onClick={() => onSelectUser(b.creatorId)}
                        className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer"
                      >
                        <SmartImage
                          src={b.creatorPhoto || DEFAULT_AVATAR}
                          alt={b.creatorName}
                          fallbackType="profile"
                          fullName={b.creatorName}
                          className="w-9 h-9 rounded-full object-cover shrink-0 border border-[#E8E4DB]"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1">
                            <span className="text-[13.5px] font-semibold text-[#0D0D0F] truncate">
                              {b.creatorName}
                            </span>
                            {b.creatorVerified && (
                              <BadgeCheck className="w-3.5 h-3.5 text-[#C9A96E] shrink-0" />
                            )}
                          </div>
                          <span className="text-[12px] text-[#71717A] truncate block">
                            {b.skillName} · {b.difficulty} ·{" "}
                            <span className="capitalize">{b.submissionFormat}</span>
                          </span>
                        </div>
                      </button>

                      <span className="text-[11.5px] font-medium text-[#71717A] tabular-nums shrink-0">
                        {formatTimeRemaining(b.submissionDeadlineMs)}
                      </span>
                    </div>

                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <h3 className="text-[15.5px] font-bold text-[#0D0D0F] leading-snug">
                          {b.challengeTitle}
                        </h3>
                        <p className="text-[13px] text-[#52525B] line-clamp-2 mt-1 leading-relaxed">
                          {b.description}
                        </p>
                      </div>
                      {b.referenceImageUrl && !brokenImages[`open-ref-${b.id}`] && (
                        <img
                          src={b.referenceImageUrl}
                          alt="Challenge reference"
                          referrerPolicy="no-referrer"
                          onError={() => markBrokenImage(`open-ref-${b.id}`)}
                          className="w-14 h-14 rounded-xl object-cover border border-[#E8E4DB] shrink-0 bg-[#F4F1EA]"
                        />
                      )}
                    </div>

                    <div className="pt-3 border-t border-[#F0ECE3] flex items-center justify-between gap-2 mt-auto">
                      {isMine ? (
                        isConfirmingCancel ? (
                          <div className="flex items-center justify-between gap-2 w-full">
                            <span className="text-[12px] text-[#71717A]">Cancel this prompt?</span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={busyBattleId === b.id}
                                onClick={() => setConfirmCancelId(null)}
                                className="h-9 px-3 rounded-xl border border-[#E8E4DB] text-[12px] font-semibold text-[#52525B] cursor-pointer"
                              >
                                Keep
                              </button>
                              <button
                                type="button"
                                disabled={busyBattleId === b.id}
                                onClick={() => void handleCancelOpenBattle(b.id)}
                                className="h-9 px-3.5 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[12px] font-semibold cursor-pointer"
                              >
                                {busyBattleId === b.id ? "Cancelling..." : "Confirm"}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <span className="text-[12px] text-[#71717A] truncate">
                              Waiting for challenger
                            </span>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => setConfirmCancelId(b.id)}
                                className="h-9 px-3 rounded-xl text-[12.5px] font-medium text-[#71717A] hover:text-rose-600 hover:bg-[#FAF8F4] cursor-pointer transition"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => setActiveBattleId(b.id)}
                                className="h-9 px-3.5 rounded-xl border border-[#E8E4DB] bg-[#FFFFFF] hover:bg-[#FAF8F4] text-[12.5px] font-semibold text-[#0D0D0F] cursor-pointer transition"
                              >
                                View
                              </button>
                            </div>
                          </>
                        )
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => setActiveBattleId(b.id)}
                            className="h-10 px-4 rounded-xl border border-[#E8E4DB] bg-[#FFFFFF] hover:bg-[#FAF8F4] text-[13px] font-semibold text-[#0D0D0F] cursor-pointer transition"
                          >
                            Details
                          </button>
                          <button
                            type="button"
                            disabled={busyBattleId === b.id}
                            onClick={() => void handleJoinOpenBattle(b.id)}
                            className="flex-1 h-10 px-4 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13px] font-semibold cursor-pointer disabled:opacity-60 transition active:scale-[0.98]"
                          >
                            {busyBattleId === b.id ? "Joining..." : "Accept Challenge"}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SECTION 3: MY BATTLES & STATS */}
      {section === "my_battles" && (() => {
        const hasOngoingOrCompleted =
          groupedMyBattles.pendingInvites.length > 0 ||
          groupedMyBattles.active.length > 0 ||
          groupedMyBattles.completed.length > 0;
        const myXp = myFaceOffProfile?.xp || 0;
        const myTier = getArenaTierInfo(myXp);

        return (
          <div className="space-y-5">
            {/* Editorial Record Bar */}
            <div className="rounded-[22px] bg-[#FFFFFF] border border-[#E5E0D5] overflow-hidden shadow-[0_1px_2px_rgba(13,13,15,0.04)]">
              <div className="px-4 sm:px-5 py-3 bg-[#0D0D0F] text-[#F7F4EE] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[13px] font-semibold tracking-[-0.01em] truncate">
                    Your Record
                  </span>
                  <span className="text-[11.5px] font-medium text-[#A1A1AA]">·</span>
                  <span className="text-[12px] font-semibold text-[#C9A96E] truncate">
                    {myTier.label}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSection("rankings")}
                  className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#C9A96E] hover:text-[#F7F4EE] transition cursor-pointer whitespace-nowrap shrink-0"
                >
                  <span>Rankings</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="py-4 px-2 sm:px-4 grid grid-cols-5 divide-x divide-[#F0ECE3] text-center">
                <div>
                  <p className="text-[18px] sm:text-[20px] font-bold text-[#9A7A42] tabular-nums leading-none">
                    {myXp}
                  </p>
                  <p className="text-[11px] font-medium text-[#71717A] mt-1.5">XP</p>
                </div>
                <div>
                  <p className="text-[18px] sm:text-[20px] font-bold text-[#0D0D0F] tabular-nums leading-none">
                    {myFaceOffProfile?.wins || 0}
                  </p>
                  <p className="text-[11px] font-medium text-[#71717A] mt-1.5">Wins</p>
                </div>
                <div>
                  <p className="text-[18px] sm:text-[20px] font-bold text-[#0D0D0F] tabular-nums leading-none">
                    {myFaceOffProfile?.losses || 0}
                  </p>
                  <p className="text-[11px] font-medium text-[#71717A] mt-1.5">Losses</p>
                </div>
                <div>
                  <p className="text-[18px] sm:text-[20px] font-bold text-[#0D0D0F] tabular-nums leading-none">
                    {myFaceOffProfile?.draws || 0}
                  </p>
                  <p className="text-[11px] font-medium text-[#71717A] mt-1.5">Draws</p>
                </div>
                <div>
                  <p className="text-[18px] sm:text-[20px] font-bold text-[#0D0D0F] tabular-nums leading-none">
                    {getWinRateLabel(
                      myFaceOffProfile?.wins || 0,
                      myFaceOffProfile?.totalBattles || 0
                    )}
                  </p>
                  <p className="text-[11px] font-medium text-[#71717A] mt-1.5">Win %</p>
                </div>
              </div>
            </div>

            {loading ? (
              <div className="py-10 flex justify-center">
                <Loader2 className="w-6 h-6 animate-spin text-[#9A7A42]" />
              </div>
            ) : myBattles.length === 0 ? (
              <div className="rounded-[22px] bg-[#FFFFFF] border border-[#E5E0D5] px-6 py-10 sm:py-12 text-center max-w-lg mx-auto shadow-[0_1px_2px_rgba(13,13,15,0.04)]">
                <div className="w-11 h-11 rounded-2xl bg-[#F7F4EE] border border-[#E6E1D6] mx-auto flex items-center justify-center mb-4">
                  <Inbox className="w-5 h-5 text-[#9A7A42]" strokeWidth={1.75} />
                </div>
                <h3 className="text-[17px] font-bold text-[#0D0D0F] tracking-[-0.02em]">
                  No battles yet
                </h3>
                <p className="text-[13.5px] text-[#71717A] mt-1.5 max-w-xs mx-auto leading-relaxed">
                  Challenge someone directly or step into an open community prompt.
                </p>
                <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => openCreateFlow({ mode: "direct" })}
                    className="h-10 px-5 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition active:scale-[0.98]"
                  >
                    <Plus className="w-4 h-4 text-[#C9A96E]" />
                    <span>Start 1v1</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSection("open")}
                    className="h-10 px-5 rounded-xl bg-[#F7F4EE] hover:bg-[#EFEBE2] border border-[#E2DDD2] text-[#0D0D0F] text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition active:scale-[0.98]"
                  >
                    <span>Browse Open</span>
                    <ArrowRight className="w-3.5 h-3.5 text-[#71717A]" />
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-5">
                {groupedMyBattles.pendingInvites.length > 0 && (
                  <div className="space-y-2.5">
                    <h3 className="text-[13.5px] font-bold text-[#0D0D0F] tracking-tight">
                      Pending Invitations ({groupedMyBattles.pendingInvites.length})
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {groupedMyBattles.pendingInvites.map((b) => (
                        <div
                          key={b.id}
                          className="p-4 rounded-[20px] bg-[#FFFFFF] border border-[#C9A96E] space-y-3 shadow-[0_2px_12px_rgba(201,169,110,0.1)]"
                        >
                          <div className="min-w-0">
                            <p className="text-[11.5px] font-semibold text-[#9A7A42]">
                              Challenge from {b.creatorName}
                            </p>
                            <h4 className="text-[15px] font-bold text-[#0D0D0F] truncate mt-0.5">
                              {b.challengeTitle}
                            </h4>
                            <p className="text-[12px] text-[#71717A] mt-0.5">
                              {b.skillName} · {b.difficulty} ·{" "}
                              <span className="capitalize">{b.submissionFormat}</span>
                            </p>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={busyBattleId === b.id}
                              onClick={() => void handleInviteDecision(b.id, "accept")}
                              className="flex-1 h-10 px-3.5 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[12.5px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                            >
                              <Check className="w-3.5 h-3.5 text-[#C9A96E]" />
                              <span>Accept</span>
                            </button>
                            <button
                              type="button"
                              disabled={busyBattleId === b.id}
                              onClick={() => void handleInviteDecision(b.id, "decline")}
                              className="h-10 px-3.5 rounded-xl border border-[#E6E1D6] text-[#52525B] hover:text-[#0D0D0F] text-[12.5px] font-semibold flex items-center justify-center gap-1 cursor-pointer transition"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Decline</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setActiveBattleId(b.id)}
                              className="h-10 px-3.5 rounded-xl border border-[#E6E1D6] text-[#0D0D0F] text-[12.5px] font-semibold cursor-pointer transition"
                            >
                              View
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {!hasOngoingOrCompleted && (
                  <div className="rounded-[20px] bg-[#FFFFFF] border border-[#E5E0D5] px-5 py-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-[0_1px_2px_rgba(13,13,15,0.03)]">
                    <div className="space-y-1">
                      <h3 className="text-[15.5px] font-bold text-[#0D0D0F] tracking-[-0.01em]">
                        No active battles right now
                      </h3>
                      <p className="text-[13px] text-[#71717A]">
                        Launch a fresh 1v1 challenge or join an open community brief.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => openCreateFlow({ mode: "direct" })}
                        className="h-10 px-4 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition whitespace-nowrap"
                      >
                        <Plus className="w-4 h-4 text-[#C9A96E]" />
                        <span>New 1v1</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSection("open")}
                        className="h-10 px-4 rounded-xl bg-[#F7F4EE] hover:bg-[#EFEBE2] border border-[#E2DDD2] text-[#0D0D0F] text-[13px] font-semibold cursor-pointer transition whitespace-nowrap"
                      >
                        Browse Open
                      </button>
                    </div>
                  </div>
                )}

                {(
                  [
                    { title: "Active Battles", items: groupedMyBattles.active },
                    { title: "Completed Battles", items: groupedMyBattles.completed },
                  ] as const
                ).map(
                  (group) =>
                    group.items.length > 0 && (
                      <div key={group.title} className="space-y-2.5">
                        <h3 className="text-[13.5px] font-bold text-[#0D0D0F] tracking-tight">
                          {group.title} ({group.items.length})
                        </h3>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          {group.items.map((b) => {
                            const { label, isActionable } = renderBattleStatusLabel(b);
                            return (
                              <button
                                key={b.id}
                                type="button"
                                onClick={() => setActiveBattleId(b.id)}
                                className={`p-3.5 rounded-[20px] bg-[#FFFFFF] border text-left flex items-center gap-3.5 cursor-pointer transition shadow-[0_1px_2px_rgba(13,13,15,0.03)] ${
                                  isActionable
                                    ? "border-[#C9A96E] hover:border-[#9A7A42]"
                                    : "border-[#E5E0D5] hover:border-[#D0C8B8]"
                                }`}
                              >
                                {b.thumbnailA &&
                                b.thumbnailB &&
                                !brokenImages[`my-a-${b.id}`] &&
                                !brokenImages[`my-b-${b.id}`] ? (
                                  <div className="w-14 h-14 rounded-xl overflow-hidden grid grid-cols-2 shrink-0 bg-[#1C1C20] border border-[#E8E4DB]">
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
                                      className="w-full h-full object-cover border-l border-white/25"
                                    />
                                  </div>
                                ) : (
                                  <div className="w-14 h-14 rounded-xl bg-[#F7F4EE] border border-[#E6E1D6] flex items-center justify-center shrink-0">
                                    <Swords className="w-5 h-5 text-[#9A7A42]" />
                                  </div>
                                )}

                                <div className="min-w-0 flex-1">
                                  <p className="text-[14.5px] font-semibold text-[#0D0D0F] truncate">
                                    {b.challengeTitle}
                                  </p>
                                  <p className="text-[12px] text-[#71717A] truncate mt-0.5">
                                    {b.skillName} · {b.creatorName} vs {b.opponentName || "Open Spot"}
                                  </p>
                                  <p
                                    className={`text-[12px] font-semibold mt-1 truncate ${
                                      isActionable ? "text-[#9A7A42]" : "text-[#52525B]"
                                    }`}
                                  >
                                    {label}
                                  </p>
                                </div>

                                <ChevronRight className="w-4 h-4 text-[#A1A1AA] shrink-0" />
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )
                )}

                {groupedMyBattles.archived.length > 0 && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setShowArchivedHistory((v) => !v)}
                      className="min-h-[38px] inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[#71717A] hover:text-[#0D0D0F] cursor-pointer transition"
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>
                        Past, Expired & Declined ({groupedMyBattles.archived.length})
                      </span>
                      {showArchivedHistory ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>

                    {showArchivedHistory && (
                      <div className="mt-2 rounded-2xl bg-[#FFFFFF] border border-[#E5E0D5] divide-y divide-[#F0ECE3] overflow-hidden">
                        {groupedMyBattles.archived.map((b) => {
                          const { label } = renderBattleStatusLabel(b);
                          return (
                            <button
                              key={b.id}
                              type="button"
                              onClick={() => setActiveBattleId(b.id)}
                              className="w-full px-4 py-3 text-left flex items-center justify-between gap-3 cursor-pointer hover:bg-[#FAF8F4] transition"
                            >
                              <div className="min-w-0">
                                <p className="text-[13.5px] font-semibold text-[#0D0D0F] truncate">
                                  {b.challengeTitle}
                                </p>
                                <p className="text-[11.5px] text-[#71717A] truncate mt-0.5">
                                  {b.skillName} · {b.opponentName || "Open Spot"}
                                </p>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className="text-[11.5px] font-medium text-[#71717A]">
                                  {label}
                                </span>
                                <ChevronRight className="w-3.5 h-3.5 text-[#A1A1AA]" />
                              </div>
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

      {/* SECTION 4: RANKINGS LEADERBOARD */}
      {section === "rankings" &&
        (() => {
          const myXp = myFaceOffProfile?.xp || 0;
          const myWins = myFaceOffProfile?.wins || 0;
          const myLosses = myFaceOffProfile?.losses || 0;
          const myDraws = myFaceOffProfile?.draws || 0;
          const myTotal = myFaceOffProfile?.totalBattles || 0;
          const myTier = getArenaTierInfo(myXp);
          const myStandingLabel = myRankingPosition
            ? `Rank #${myRankingPosition}`
            : myTotal > 0 || myXp > 0
            ? "Top 25+"
            : "Unranked";
          const myDisplayName =
            currentUserProfile?.fullName ||
            currentUserProfile?.displayName ||
            "Your Profile";
          const myPhoto = getUserProfilePhoto(currentUserProfile) || DEFAULT_AVATAR;
          const showPodium = rankingsSort === "xp" && sortedRankings.length >= 3;
          const podiumEntries = showPodium ? sortedRankings.slice(0, 3) : [];
          const listEntries = showPodium ? sortedRankings.slice(3) : sortedRankings;

          return (
            <div className="space-y-4">
              {/* Flagship Dark-Obsidian Standing Card */}
              <div className="p-4 sm:p-5 rounded-[22px] bg-[#0D0D0F] text-[#F7F4EE] border border-[#232329] shadow-[0_4px_20px_rgba(13,13,15,0.12)] space-y-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <SmartImage
                      src={myPhoto}
                      alt={myDisplayName}
                      fallbackType="profile"
                      fullName={myDisplayName}
                      className="w-11 h-11 rounded-full object-cover border border-white/20 shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1 min-w-0">
                        <span className="text-[11.5px] font-medium text-[#A1A1AA] truncate">
                          Your Standing
                        </span>
                        {isUserVerified(currentUserProfile) && (
                          <BadgeCheck className="w-3.5 h-3.5 text-[#C9A96E] shrink-0" />
                        )}
                      </div>
                      <p className="text-[16.5px] font-bold text-[#F7F4EE] mt-0.5 tabular-nums truncate">
                        {myStandingLabel} ·{" "}
                        <span className="text-[#C9A96E]">{myXp} XP</span>
                      </p>
                    </div>
                  </div>

                  <div className="text-right tabular-nums shrink-0">
                    <p className="text-[13.5px] font-semibold text-[#F7F4EE]">
                      {myWins}W · {myLosses}L · {myDraws}D
                    </p>
                    <p className="text-[11.5px] text-[#A1A1AA] mt-0.5">
                      {getWinRateLabel(myWins, myTotal)} win rate
                    </p>
                  </div>
                </div>

                <div className="space-y-1.5 pt-3 border-t border-white/10">
                  <div className="flex items-center justify-between text-[11.5px] text-[#A1A1AA] tabular-nums">
                    <span className="font-semibold text-[#C9A96E]">{myTier.label} Tier</span>
                    <span>
                      {myXp} / {myTier.nextMilestone} XP
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#C9A96E] transition-all duration-300"
                      style={{ width: `${myTier.progressPct}%` }}
                    />
                  </div>
                </div>
              </div>

              {loading ? (
                <div className="space-y-2.5">
                  {Array.from({ length: 4 }).map((_, idx) => (
                    <div key={idx} className="h-16 rounded-2xl bg-[#E8E4DB]/60 animate-pulse" />
                  ))}
                </div>
              ) : sortedRankings.length === 0 ? (
                <div className="rounded-[22px] bg-[#FFFFFF] border border-[#E5E0D5] overflow-hidden shadow-[0_1px_2px_rgba(13,13,15,0.04)]">
                  <div className="px-6 py-10 text-center max-w-md mx-auto">
                    <div className="w-11 h-11 rounded-2xl bg-[#F7F4EE] border border-[#E6E1D6] mx-auto flex items-center justify-center mb-4">
                      <Award className="w-5 h-5 text-[#9A7A42]" strokeWidth={1.75} />
                    </div>
                    <h2 className="text-[17px] font-bold text-[#0D0D0F] tracking-[-0.02em]">
                      No ranked competitors yet
                    </h2>
                    <p className="text-[13.5px] text-[#71717A] mt-1.5 leading-relaxed">
                      Finish a 1v1 battle to earn official Arena XP and claim the #1 spot on the leaderboard.
                    </p>
                    <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => openCreateFlow()}
                        className="h-10 px-5 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition active:scale-[0.98]"
                      >
                        <Plus className="w-4 h-4 text-[#C9A96E]" />
                        <span>Create Face-Off</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSection("open")}
                        className="h-10 px-5 rounded-xl bg-[#F7F4EE] hover:bg-[#EFEBE2] border border-[#E2DDD2] text-[#0D0D0F] text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition active:scale-[0.98]"
                      >
                        <span>Browse Open</span>
                        <ArrowRight className="w-3.5 h-3.5 text-[#71717A]" />
                      </button>
                    </div>
                  </div>

                  {/* Clean 3-Column Official XP Rubric */}
                  <div className="grid grid-cols-3 divide-x divide-[#F0ECE3] border-t border-[#F0ECE3] bg-[#FAF8F4]/70 text-center py-3.5 px-2">
                    <div>
                      <p className="text-[14px] font-bold text-[#9A7A42] tabular-nums">+40 XP</p>
                      <p className="text-[11px] text-[#71717A] mt-0.5">Match Win</p>
                    </div>
                    <div>
                      <p className="text-[14px] font-bold text-[#0D0D0F] tabular-nums">+25 XP</p>
                      <p className="text-[11px] text-[#71717A] mt-0.5">Tie / Draw</p>
                    </div>
                    <div>
                      <p className="text-[14px] font-bold text-[#0D0D0F] tabular-nums">+10 XP</p>
                      <p className="text-[11px] text-[#71717A] mt-0.5">Participation</p>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1 p-1 rounded-xl bg-[#EFECE4]/80 overflow-x-auto no-scrollbar">
                      {(
                        [
                          { id: "xp", label: "Top XP" },
                          { id: "win_rate", label: "Win Rate" },
                          { id: "wins", label: "Most Wins" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setRankingsSort(opt.id)}
                          className={`h-8 px-3 rounded-[9px] text-[12.5px] whitespace-nowrap cursor-pointer transition-all duration-150 ${
                            rankingsSort === opt.id
                              ? "bg-[#FFFFFF] text-[#0D0D0F] font-semibold shadow-[0_1px_2px_rgba(13,13,15,0.08)]"
                              : "text-[#6B6B73] font-medium hover:text-[#0D0D0F]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <span className="text-[12px] text-[#71717A] tabular-nums shrink-0">
                      {sortedRankings.length}{" "}
                      {sortedRankings.length === 1 ? "competitor" : "competitors"}
                    </span>
                  </div>

                  {/* Top 3 Leaders Showcase */}
                  {podiumEntries.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {podiumEntries.map((entry, idx) => {
                        const isSelf = entry.uid === currentUserId;
                        const winRatePct = getWinRateNumber(entry.wins, entry.totalBattles);
                        return (
                          <div
                            key={entry.uid}
                            onClick={() => onSelectUser(entry.uid)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                onSelectUser(entry.uid);
                              }
                            }}
                            className={`p-4 rounded-[20px] border flex flex-col gap-3 cursor-pointer transition shadow-[0_1px_2px_rgba(13,13,15,0.03)] ${
                              idx === 0
                                ? "bg-[#FDF9F0] border-[#C9A96E] hover:border-[#9A7A42]"
                                : "bg-[#FFFFFF] border-[#E5E0D5] hover:border-[#D0C8B8]"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`inline-flex items-center gap-1 text-[12px] font-bold tabular-nums ${
                                  idx === 0 ? "text-[#9A7A42]" : "text-[#52525B]"
                                }`}
                              >
                                {idx === 0 && <Trophy className="w-3.5 h-3.5 text-[#9A7A42]" />}
                                <span>Rank #{idx + 1}</span>
                              </span>
                              <span className="text-[13px] font-bold text-[#0D0D0F] tabular-nums">
                                {entry.xp} XP
                              </span>
                            </div>

                            <div className="flex items-center gap-2.5 min-w-0">
                              <SmartImage
                                src={entry.photoUrl || DEFAULT_AVATAR}
                                alt={entry.fullName}
                                fallbackType="profile"
                                fullName={entry.fullName}
                                className="w-11 h-11 rounded-full object-cover border border-[#E8E4DB] shrink-0"
                              />
                              <div className="min-w-0">
                                <p className="text-[14px] font-semibold text-[#0D0D0F] truncate">
                                  {entry.fullName}
                                  {isSelf && (
                                    <span className="text-[11px] font-semibold text-[#9A7A42] ml-1.5">
                                      You
                                    </span>
                                  )}
                                </p>
                                <p className="text-[11.5px] text-[#71717A] truncate tabular-nums">
                                  {entry.wins}W · {entry.losses}L · {entry.draws}D · {winRatePct}%
                                </p>
                              </div>
                            </div>

                            {!isSelf ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleChallengeFromLeaderboard(entry);
                                }}
                                className="mt-auto w-full h-10 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition active:scale-[0.98]"
                              >
                                <Swords className="w-3.5 h-3.5 text-[#C9A96E]" />
                                <span>Challenge</span>
                              </button>
                            ) : (
                              <div className="mt-auto h-10 rounded-xl border border-[#E6E1D6] bg-[#FFFFFF]/80 text-[#71717A] text-[12px] font-medium flex items-center justify-center">
                                Your Rank
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Ranked Leaderboard Rows */}
                  {listEntries.length > 0 && (
                    <div className="rounded-[20px] bg-[#FFFFFF] border border-[#E5E0D5] divide-y divide-[#F0ECE3] overflow-hidden shadow-[0_1px_2px_rgba(13,13,15,0.03)]">
                      {listEntries.map((entry, idx) => {
                        const rankNumber = showPodium ? idx + 4 : idx + 1;
                        const isSelf = entry.uid === currentUserId;
                        const winRatePct = getWinRateNumber(entry.wins, entry.totalBattles);
                        return (
                          <div
                            key={entry.uid}
                            onClick={() => onSelectUser(entry.uid)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                onSelectUser(entry.uid);
                              }
                            }}
                            className={`w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer transition min-h-[64px] ${
                              rankNumber === 1
                                ? "bg-[#FDF9F0] hover:bg-[#FAF2E1]"
                                : "hover:bg-[#FAF8F4]"
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <span
                                className={`w-6 text-center text-[13px] font-bold shrink-0 tabular-nums ${
                                  rankNumber === 1
                                    ? "text-[#9A7A42]"
                                    : rankNumber <= 3
                                    ? "text-[#0D0D0F]"
                                    : "text-[#71717A]"
                                }`}
                              >
                                {rankNumber}
                              </span>
                              <SmartImage
                                src={entry.photoUrl || DEFAULT_AVATAR}
                                alt={entry.fullName}
                                fallbackType="profile"
                                fullName={entry.fullName}
                                className="w-10 h-10 rounded-full object-cover shrink-0 border border-[#E8E4DB]"
                              />
                              <div className="min-w-0 flex-1">
                                <p className="text-[13.5px] font-semibold text-[#0D0D0F] truncate">
                                  {entry.fullName}
                                  {isSelf && (
                                    <span className="text-[11px] font-semibold text-[#9A7A42] ml-1.5">
                                      You
                                    </span>
                                  )}
                                </p>
                                <div className="flex items-center gap-2 mt-0.5">
                                  <span className="text-[11.5px] text-[#71717A] truncate tabular-nums">
                                    {entry.wins}W · {entry.losses}L · {entry.draws}D · {winRatePct}%
                                  </span>
                                  <div className="hidden sm:block w-16 h-1 rounded-full bg-[#EFECE4] overflow-hidden shrink-0">
                                    <div
                                      className="h-full bg-[#C9A96E] rounded-full"
                                      style={{ width: `${winRatePct}%` }}
                                    />
                                  </div>
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
                              <span className="text-[13px] font-semibold text-[#0D0D0F] tabular-nums">
                                {entry.xp} XP
                              </span>
                              {!isSelf && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleChallengeFromLeaderboard(entry);
                                  }}
                                  className="min-h-[40px] px-3.5 rounded-xl border border-[#E5E0D5] bg-[#FFFFFF] hover:bg-[#0D0D0F] hover:text-[#F7F4EE] hover:border-[#0D0D0F] text-[#0D0D0F] text-[12px] font-semibold cursor-pointer transition whitespace-nowrap"
                                >
                                  Challenge
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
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
