import React, { useEffect, useMemo, useState } from "react";
import {
  Swords,
  Search,
  Plus,
  Trophy,
  Scale,
  ShieldAlert,
  Clock,
  Eye,
  Lock,
  Check,
  X,
  Loader2,
  Flame,
  RefreshCw,
} from "lucide-react";
import {
  Battle,
  BattleCategoryItem,
  BattleProfile,
  BattleResult,
  DEFAULT_BATTLE_CATEGORIES,
} from "../../types/battle";
import {
  BattleUserActor,
  fetchBattleProfile,
  fetchBattleResult,
  fetchBattleSettings,
  fetchBattlesFeed,
  joinOpenBattle,
  respondToBattleInvite,
} from "../../services/battleService";
import { isVerificationAdminEmail } from "../../utils/verificationAdmin";
import { UserAvatar } from "../UserAvatar";
import { useBackHandler } from "../../utils/navigationManager";
import { CreateBattleModal } from "./CreateBattleModal";
import { LiveBattleArena } from "./LiveBattleArena";
import { BattleResultModal } from "./BattleResultModal";
import { JudgeApplicationModal } from "./JudgeApplicationModal";
import { JudgeDashboardView } from "./JudgeDashboardView";
import { BattleLeaderboardView } from "./BattleLeaderboardView";
import { BattleAdminPanel } from "./BattleAdminPanel";

interface SkillBattleHubProps {
  currentUser: BattleUserActor;
  isActive?: boolean;
  initialBattleId?: string | null;
  onClearInitialBattle?: () => void;
  onViewProfile: (uid: string) => void;
}

type HubView = "home" | "leaderboard" | "judge" | "admin";
type BattleFilter = "all" | "live" | "upcoming" | "open" | "completed" | "public" | "private";

function formatBattleStatusLabel(status: Battle["status"]): string {
  switch (status) {
    case "live":
      return "Live";
    case "judging":
      return "Judging";
    case "open":
      return "Open Slot";
    case "upcoming":
      return "Upcoming";
    case "pending_invite":
      return "Invited";
    case "completed":
      return "Completed";
    case "cancelled":
      return "Cancelled";
    default:
      return "Scheduled";
  }
}

export const SkillBattleHub: React.FC<SkillBattleHubProps> = ({
  currentUser,
  initialBattleId,
  onClearInitialBattle,
  onViewProfile,
}) => {
  const [view, setView] = useState<HubView>("home");
  const [battles, setBattles] = useState<Battle[]>([]);
  const [categories, setCategories] = useState<BattleCategoryItem[]>(DEFAULT_BATTLE_CATEGORIES);
  const [myBattleProfile, setMyBattleProfile] = useState<BattleProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<BattleFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showJudgeAppModal, setShowJudgeAppModal] = useState(false);
  const [activeArenaBattle, setActiveArenaBattle] = useState<Battle | null>(null);
  const [selectedResult, setSelectedResult] = useState<BattleResult | null>(null);
  const [showResultModal, setShowResultModal] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(12);
  const [busyBattleId, setBusyBattleId] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);

  const isAdmin = isVerificationAdminEmail(currentUser.email);

  useBackHandler(
    view !== "home" &&
      !activeArenaBattle &&
      !showCreateModal &&
      !showJudgeAppModal &&
      !showResultModal,
    () => {
      setView("home");
    }
  );

  const loadHub = async (silent = false) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      const [feed, settings, profile] = await Promise.all([
        fetchBattlesFeed({
          currentUserId: currentUser.uid,
          isAdmin,
          pageSize: 45,
        }),
        fetchBattleSettings(),
        fetchBattleProfile(currentUser.uid, currentUser),
      ]);
      setBattles(feed);
      setCategories(settings.categories);
      setMyBattleProfile(profile);

      if (initialBattleId) {
        const match = feed.find((b) => b.id === initialBattleId);
        if (match) {
          setActiveArenaBattle(match);
          onClearInitialBattle?.();
        }
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (!currentUser.uid) return;
    loadHub();
  }, [currentUser.uid]);

  useEffect(() => {
    if (!initialBattleId || battles.length === 0) return;
    const match = battles.find((b) => b.id === initialBattleId);
    if (match) {
      setActiveArenaBattle(match);
      onClearInitialBattle?.();
    }
  }, [initialBattleId, battles]);

  const showNotice = (msg: string) => {
    setBannerMsg(msg);
    setTimeout(() => setBannerMsg(null), 2800);
  };

  const pendingInvitesForMe = useMemo(
    () =>
      battles.filter(
        (b) => b.status === "pending_invite" && b.opponentId === currentUser.uid
      ),
    [battles, currentUser.uid]
  );

  const featuredBattles = useMemo(
    () => battles.filter((b) => b.featured && b.status !== "cancelled"),
    [battles]
  );

  const filteredBattles = useMemo(() => {
    const term = searchQuery.trim().toLowerCase();
    return battles.filter((b) => {
      if (b.status === "cancelled" && !isAdmin) return false;
      if (categoryFilter !== "all" && b.category !== categoryFilter) return false;
      if (statusFilter === "live" && b.status !== "live" && b.status !== "judging") return false;
      if (statusFilter === "upcoming" && b.status !== "upcoming" && b.status !== "pending_invite")
        return false;
      if (statusFilter === "open" && b.status !== "open") return false;
      if (statusFilter === "completed" && b.status !== "completed") return false;
      if (statusFilter === "public" && b.visibility !== "public") return false;
      if (statusFilter === "private" && b.visibility !== "private") return false;

      if (!term) return true;
      return (
        b.title.toLowerCase().includes(term) ||
        b.customSkill.toLowerCase().includes(term) ||
        b.category.toLowerCase().includes(term) ||
        b.creatorName.toLowerCase().includes(term) ||
        (b.creatorUsername || "").toLowerCase().includes(term) ||
        (b.opponentName || "").toLowerCase().includes(term)
      );
    });
  }, [battles, searchQuery, statusFilter, categoryFilter, isAdmin]);

  const liveBattles = useMemo(
    () => filteredBattles.filter((b) => b.status === "live" || b.status === "judging"),
    [filteredBattles]
  );
  const upcomingAndOpenBattles = useMemo(
    () =>
      filteredBattles.filter(
        (b) => b.status === "upcoming" || b.status === "open" || b.status === "pending_invite"
      ),
    [filteredBattles]
  );
  const completedBattles = useMemo(
    () => filteredBattles.filter((b) => b.status === "completed"),
    [filteredBattles]
  );

  const handleOpenResult = async (battle: Battle) => {
    setBusyBattleId(battle.id);
    try {
      const res = await fetchBattleResult(battle.id);
      if (res) {
        setSelectedResult(res);
        setShowResultModal(true);
      } else {
        setActiveArenaBattle(battle);
      }
    } finally {
      setBusyBattleId(null);
    }
  };

  const handleAcceptDecline = async (battle: Battle, accept: boolean) => {
    setBusyBattleId(battle.id);
    try {
      const updated = await respondToBattleInvite(battle.id, currentUser, accept);
      setBattles((prev) => prev.map((b) => (b.id === battle.id ? updated : b)));
      showNotice(accept ? `Challenge accepted! "${battle.title}" is now Upcoming.` : "Invite declined.");
    } catch (err: any) {
      showNotice(err?.message || "Could not update challenge invite");
    } finally {
      setBusyBattleId(null);
    }
  };

  const handleClaimOpenBattle = async (battle: Battle) => {
    setBusyBattleId(battle.id);
    try {
      const updated = await joinOpenBattle(battle.id, currentUser);
      setBattles((prev) => prev.map((b) => (b.id === battle.id ? updated : b)));
      setActiveArenaBattle(updated);
    } catch (err: any) {
      showNotice(err?.message || "Could not join open battle");
    } finally {
      setBusyBattleId(null);
    }
  };

  const renderBattleCard = (battle: Battle) => {
    const isLive = battle.status === "live";
    const canJoinOpen =
      battle.status === "open" &&
      battle.creatorId !== currentUser.uid &&
      !battle.opponentId;

    return (
      <article
        key={battle.id}
        className="w-full min-w-0 rounded-2xl bg-white border border-[#E2E8F0] overflow-hidden hover:border-[#CBD5E1] transition-all shadow-xs hover:shadow-md flex flex-col justify-between"
      >
        <div>
          {battle.thumbnailUrl && (
            <div className="h-32 w-full relative overflow-hidden bg-[#1B4370]">
              <img
                src={battle.thumbnailUrl}
                alt={battle.title}
                className="w-full h-full object-cover opacity-90"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#235287]/75 via-transparent to-transparent" />
            </div>
          )}

          <div className="p-4 space-y-3">
            {/* Status & Skill Header */}
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-2 min-w-0">
                {isLive ? (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[#F7F9FC] border border-[#E2E8F0] text-[#8C6D3A] font-bold uppercase tracking-wider shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#A88348]" />
                    Live
                  </span>
                ) : battle.status === "open" ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#EBF1F8] border border-[#E2E8F0] font-semibold text-[#133154] shrink-0">
                    {formatBattleStatusLabel(battle.status)}
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#EBF1F8] border border-[#E2E8F0] font-semibold text-[#15202E] shrink-0">
                    {formatBattleStatusLabel(battle.status)}
                  </span>
                )}
                <span className="font-semibold text-[#15202E] truncate">
                  {battle.customSkill}
                </span>
              </div>

              {battle.visibility === "private" && (
                <span className="text-[#526275] flex items-center gap-1 shrink-0">
                  <Lock className="w-3 h-3 text-[#526275]" />
                  <span>Private</span>
                </span>
              )}
            </div>

            <div className="min-w-0">
              <h3 className="font-display text-[16px] font-bold text-[#15202E] leading-snug line-clamp-2 break-words">
                {battle.title}
              </h3>
              {battle.description && (
                <p className="text-[12px] text-[#526275] mt-1 line-clamp-2 leading-relaxed break-words">
                  {battle.description}
                </p>
              )}
            </div>

            {/* Competitor Faceoff */}
            <div className="pt-2.5 pb-1 border-t border-[#E2E8F0] flex items-center justify-between gap-2 min-w-0">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <UserAvatar
                  userId={battle.competitorA.uid}
                  src={battle.competitorA.photoUrl}
                  name={battle.competitorA.name}
                  alt={battle.competitorA.name}
                  className="w-7 h-7 rounded-full object-cover shrink-0 border border-[#E2E8F0]"
                />
                <span className="text-[12px] font-semibold text-[#15202E] truncate">
                  {battle.competitorA.name}
                </span>
              </div>

              <span className="text-[10.5px] font-extrabold text-[#8C6D3A] bg-[#F7F9FC] border border-[#E2E8F0] px-1.5 py-0.5 rounded tracking-widest shrink-0">
                VS
              </span>

              <div className="flex items-center justify-end gap-2 min-w-0 flex-1">
                <span className="text-[12px] font-semibold text-[#15202E] truncate">
                  {battle.competitorB?.name || "Open"}
                </span>
                {battle.competitorB ? (
                  <UserAvatar
                    userId={battle.competitorB.uid}
                    src={battle.competitorB.photoUrl}
                    name={battle.competitorB.name}
                    alt={battle.competitorB.name}
                    className="w-7 h-7 rounded-full object-cover shrink-0 border border-[#E2E8F0]"
                  />
                ) : (
                  <div className="w-7 h-7 rounded-full border border-dashed border-[#E2E8F0] bg-[#EBF1F8] text-[#15202E] flex items-center justify-center shrink-0">
                    <Swords className="w-3.5 h-3.5" />
                  </div>
                )}
              </div>
            </div>

            {/* Metadata Row */}
            <div className="flex items-center justify-between gap-2 text-[11px] text-[#526275] tabular-nums">
              <span className="flex items-center gap-1 shrink-0">
                <Clock className="w-3.5 h-3.5 text-[#526275]" />
                {battle.durationMinutes} min
              </span>
              <span className="flex items-center gap-1 shrink-0">
                <Eye className="w-3.5 h-3.5 text-[#526275]" />
                {battle.viewerCount || 0} watching
              </span>
              <span className="capitalize truncate">{battle.judgingMethod.replace("_", " ")}</span>
            </div>
          </div>
        </div>

        {/* Clean Action Footer */}
        <div className="px-4 pb-4 flex items-center gap-2">
          {battle.status === "completed" ? (
            <>
              <button
                type="button"
                disabled={busyBattleId === battle.id}
                onClick={() => handleOpenResult(battle)}
                className="flex-1 ss-btn ss-btn-primary ss-btn-md"
              >
                <Trophy className="w-4 h-4 text-[#E8D5B5]" />
                <span>View Result</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveArenaBattle(battle)}
                className="ss-btn ss-btn-secondary ss-btn-md shrink-0"
              >
                Room
              </button>
            </>
          ) : canJoinOpen ? (
            <>
              <button
                type="button"
                disabled={busyBattleId === battle.id}
                onClick={() => handleClaimOpenBattle(battle)}
                className="flex-1 min-h-[42px] rounded-xl bg-[#1B4370] hover:bg-[#133154] text-white text-[12px] font-semibold cursor-pointer transition"
              >
                Accept Challenge
              </button>
              <button
                type="button"
                onClick={() => setActiveArenaBattle(battle)}
                className="ss-btn ss-btn-secondary ss-btn-md shrink-0"
              >
                Watch
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setActiveArenaBattle(battle)}
              className={`w-full min-h-[42px] rounded-xl text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition ${
                isLive
                  ? "bg-[#A88348] hover:bg-[#8C6D3A] text-white shadow-sm"
                  : "bg-[#1B4370] hover:bg-[#133154] text-white shadow-sm"
              }`}
            >
              <Swords className="w-4 h-4 text-white" />
              <span>{isLive ? "Watch Live Battle" : "Enter Battle Room"}</span>
            </button>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className="w-full min-w-0 min-h-full bg-[#F7F9FC] text-[#15202E] px-3.5 sm:px-6 pt-3 sm:pt-5 pb-24 max-w-6xl mx-auto overflow-x-hidden">
      {view === "leaderboard" && (
        <BattleLeaderboardView
          categories={categories}
          currentUserId={currentUser.uid}
          onBack={() => setView("home")}
          onViewProfile={onViewProfile}
        />
      )}

      {view === "judge" && (
        <JudgeDashboardView
          currentUser={currentUser}
          isVerifiedJudge={Boolean(myBattleProfile?.isVerifiedJudge)}
          onBack={() => setView("home")}
          onOpenBattle={(b) => setActiveArenaBattle(b)}
          onApplyJudge={() => setShowJudgeAppModal(true)}
        />
      )}

      {view === "admin" && isAdmin && (
        <BattleAdminPanel
          adminEmail={currentUser.email || "zaidnafees8321@gmail.com"}
          onBack={() => {
            setView("home");
            loadHub(true);
          }}
          onOpenBattle={(b) => setActiveArenaBattle(b)}
          onSettingsUpdated={() => loadHub(true)}
        />
      )}

      {view === "home" && (
        <div className="w-full min-w-0 space-y-4">
          {/* Header */}
          <header className="w-full min-w-0 flex items-center justify-between gap-3 pt-1">
            <div className="min-w-0">
              <h1 className="font-display text-[23px] sm:text-[26px] font-bold tracking-tight text-[#15202E] leading-tight">
                Skill Battles
              </h1>
              {myBattleProfile ? (
                <div className="flex items-center gap-2 text-[12px] text-[#526275] tabular-nums mt-0.5 truncate">
                  <span className="font-semibold text-[#15202E]">
                    {myBattleProfile.wins}W–{myBattleProfile.losses}L
                  </span>
                  <span>·</span>
                  <span className="text-[#15202E] font-semibold">{myBattleProfile.battleXp} XP</span>
                  {myBattleProfile.currentStreak >= 2 && (
                    <>
                      <span>·</span>
                      <span className="inline-flex items-center gap-0.5 text-[#A88348] font-semibold">
                        <Flame className="w-3 h-3" />
                        {myBattleProfile.currentStreak}
                      </span>
                    </>
                  )}
                </div>
              ) : (
                <p className="text-[12px] text-[#526275] mt-0.5">Live 1v1 skill arena</p>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setView("leaderboard")}
                aria-label="Rankings"
                title="Rankings"
                className="w-10 h-10 rounded-xl bg-white border border-[#E2E8F0] hover:border-[#A88348] text-[#15202E] flex items-center justify-center cursor-pointer transition shadow-2xs"
              >
                <Trophy className="w-4 h-4 text-[#A88348]" />
              </button>
              <button
                type="button"
                onClick={() =>
                  myBattleProfile?.isVerifiedJudge
                    ? setView("judge")
                    : setShowJudgeAppModal(true)
                }
                aria-label={myBattleProfile?.isVerifiedJudge ? "Judge Desk" : "Become Judge"}
                title={myBattleProfile?.isVerifiedJudge ? "Judge Desk" : "Become Judge"}
                className="h-10 px-3 rounded-xl bg-white border border-[#E2E8F0] hover:border-[#1B4370] text-[#15202E] text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer transition shadow-2xs"
              >
                <Scale className="w-4 h-4 text-[#15202E] shrink-0" />
                <span className="hidden sm:inline">
                  {myBattleProfile?.isVerifiedJudge ? "Judge Desk" : "Judge"}
                </span>
              </button>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setView("admin")}
                  aria-label="Battle Admin"
                  title="Battle Admin"
                  className="w-10 h-10 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] text-[#B43C3A] flex items-center justify-center cursor-pointer transition"
                >
                  <ShieldAlert className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="ss-btn ss-btn-primary ss-btn-md whitespace-nowrap"
              >
                <Plus className="w-4 h-4 text-white shrink-0" />
                <span>Create</span>
              </button>
            </div>
          </header>

          {bannerMsg && (
            <div className="p-3 rounded-xl bg-[#1B4370] text-white text-[13px] font-semibold break-words shadow-sm">
              {bannerMsg}
            </div>
          )}

          {/* Direct Invites */}
          {pendingInvitesForMe.length > 0 && (
            <div className="w-full min-w-0 space-y-2">
              <h2 className="font-display text-[11px] font-semibold uppercase tracking-wider text-[#526275]">
                Incoming Challenges ({pendingInvitesForMe.length})
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {pendingInvitesForMe.map((b) => (
                  <div
                    key={b.id}
                    className="p-3.5 rounded-2xl bg-white border border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3 min-w-0 shadow-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-semibold text-[#15202E] truncate">
                        From {b.creatorName} · {b.customSkill}
                      </div>
                      <div className="font-display text-[14px] font-bold text-[#15202E] truncate">{b.title}</div>
                      <div className="text-[11px] text-[#526275] truncate">
                        {b.durationMinutes} min match
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={busyBattleId === b.id}
                        onClick={() => handleAcceptDecline(b, true)}
                        className="min-h-[38px] px-3.5 rounded-xl bg-[#1B4370] hover:bg-[#133154] text-white text-[12px] font-semibold flex items-center gap-1 cursor-pointer transition"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Accept</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyBattleId === b.id}
                        onClick={() => handleAcceptDecline(b, false)}
                        className="min-h-[38px] px-3 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] text-[#B43C3A] text-[12px] font-semibold flex items-center gap-1 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Decline</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Search & Filters */}
          <div className="w-full min-w-0 space-y-2.5">
            <div className="flex items-center gap-2 w-full min-w-0">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-[#526275] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search battles, skill, or competitor..."
                  className="w-full min-h-[42px] pl-10 pr-4 rounded-xl bg-white border border-[#E2E8F0] text-[13px] text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15"
                />
              </div>
              <button
                type="button"
                onClick={() => loadHub(true)}
                aria-label="Refresh Battles"
                className="w-[42px] h-[42px] rounded-xl bg-white border border-[#E2E8F0] hover:border-[#1B4370] text-[#15202E] flex items-center justify-center cursor-pointer shrink-0 transition"
              >
                <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin text-[#15202E]" : ""}`} />
              </button>
            </div>

            <div className="w-full max-w-full min-w-0 border-b border-[#E2E8F0] flex items-center gap-5 overflow-x-auto no-scrollbar touch-pan-x">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "live", label: "Live Now" },
                  { id: "open", label: "Open" },
                  { id: "upcoming", label: "Upcoming" },
                  { id: "completed", label: "Completed" },
                  { id: "public", label: "Public" },
                  { id: "private", label: "Private" },
                ] as const
              ).map((f) => {
                const active = statusFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setStatusFilter(f.id)}
                    className={`pb-2 text-[13px] whitespace-nowrap shrink-0 cursor-pointer border-b-2 transition ${
                      active
                        ? "border-[#1B4370] font-semibold text-[#15202E]"
                        : "border-transparent font-medium text-[#526275] hover:text-[#15202E]"
                    }`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>

            <div className="w-full max-w-full min-w-0 flex items-center gap-2 overflow-x-auto pb-0.5 no-scrollbar touch-pan-x">
              <button
                type="button"
                onClick={() => setCategoryFilter("all")}
                className={`min-h-[32px] px-3 rounded-lg text-[12px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition ${
                  categoryFilter === "all"
                    ? "bg-[#1B4370] text-white shadow-2xs"
                    : "bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E] hover:bg-[#EBF1F8]"
                }`}
              >
                All Skills
              </button>
              {categories
                .filter((c) => c.enabled)
                .map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setCategoryFilter(c.id)}
                    className={`min-h-[32px] px-3 rounded-lg text-[12px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition ${
                      categoryFilter === c.id
                        ? "bg-[#1B4370] text-white shadow-2xs"
                        : "bg-white border border-[#E2E8F0] text-[#526275] hover:border-[#CBD5E1] hover:text-[#15202E]"
                    }`}
                  >
                    {c.name}
                  </button>
                ))}
            </div>
          </div>

          {loading ? (
            <div className="py-20 flex justify-center">
              <Loader2 className="w-8 h-8 animate-spin text-[#15202E]" />
            </div>
          ) : filteredBattles.length === 0 ? (
            <div className="w-full min-w-0 p-8 sm:p-12 rounded-2xl bg-white border border-[#E2E8F0] text-center space-y-3 shadow-xs">
              <div className="w-12 h-12 rounded-2xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center mx-auto">
                <Swords className="w-6 h-6 text-[#15202E]" />
              </div>
              <div className="font-display text-[16px] font-bold text-[#15202E]">No Matching Skill Battles</div>
              <p className="text-[13px] text-[#526275] max-w-md mx-auto leading-relaxed">
                No active battles match your current search or filters. Start a new duel to challenge the community.
              </p>
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="ss-btn ss-btn-primary ss-btn-md mx-auto"
              >
                Create Battle
              </button>
            </div>
          ) : (
            <div className="space-y-7">
              {featuredBattles.length > 0 && statusFilter === "all" && !searchQuery && (
                <section className="space-y-3">
                  <h2 className="font-display text-[15px] font-bold tracking-tight text-[#15202E]">
                    Featured Matches
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {featuredBattles.slice(0, 3).map(renderBattleCard)}
                  </div>
                </section>
              )}

              {liveBattles.length > 0 && (
                <section className="space-y-3">
                  <h2 className="font-display text-[15px] font-bold tracking-tight text-[#15202E] flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-[#A88348]" />
                    <span>Live & Judging ({liveBattles.length})</span>
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {liveBattles.slice(0, visibleLimit).map(renderBattleCard)}
                  </div>
                </section>
              )}

              {upcomingAndOpenBattles.length > 0 && (
                <section className="space-y-3">
                  <h2 className="font-display text-[15px] font-bold tracking-tight text-[#15202E]">
                    Open & Upcoming ({upcomingAndOpenBattles.length})
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {upcomingAndOpenBattles.slice(0, visibleLimit).map(renderBattleCard)}
                  </div>
                </section>
              )}

              {completedBattles.length > 0 && (
                <section className="space-y-3">
                  <h2 className="font-display text-[15px] font-bold tracking-tight text-[#15202E]">
                    Recently Completed ({completedBattles.length})
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {completedBattles.slice(0, visibleLimit).map(renderBattleCard)}
                  </div>
                </section>
              )}

              {filteredBattles.length > visibleLimit && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((v) => v + 12)}
                    className="ss-btn ss-btn-secondary ss-btn-md"
                  >
                    Load More Battles
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <CreateBattleModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        currentUser={currentUser}
        categories={categories}
        onCreated={(battle) => {
          setBattles((prev) => [battle, ...prev]);
          setActiveArenaBattle(battle);
        }}
      />

      <JudgeApplicationModal
        isOpen={showJudgeAppModal}
        onClose={() => setShowJudgeAppModal(false)}
        currentUser={currentUser}
        categories={categories}
        onSubmitted={() => showNotice("Judge application submitted for admin review.")}
      />

      {activeArenaBattle && (
        <LiveBattleArena
          battleId={activeArenaBattle.id}
          initialBattle={activeArenaBattle}
          currentUser={currentUser}
          onClose={() => {
            setActiveArenaBattle(null);
            loadHub(true);
          }}
          onViewProfile={(uid) => {
            setActiveArenaBattle(null);
            onViewProfile(uid);
          }}
          onOpenLeaderboard={() => {
            setActiveArenaBattle(null);
            setView("leaderboard");
          }}
        />
      )}

      <BattleResultModal
        isOpen={showResultModal}
        result={selectedResult}
        currentUserId={currentUser.uid}
        onClose={() => setShowResultModal(false)}
        onOpenLeaderboard={() => setView("leaderboard")}
      />
    </div>
  );
};
