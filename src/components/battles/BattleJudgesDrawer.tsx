import React, { useEffect, useState } from "react";
import {
  X,
  Scale,
  ShieldCheck,
  CheckCircle2,
  Clock,
  UserPlus,
  Loader2,
  Award,
  BarChart3,
} from "lucide-react";
import {
  Battle,
  BattleAudiencePollState,
  BattleJudge,
  BattleScore,
} from "../../types/battle";
import { UserAvatar } from "../UserAvatar";
import { JudgeScorecardPanel } from "./JudgeScorecardPanel";
import { fetchActiveVerifiedJudges } from "../../services/battleService";

interface BattleJudgesDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  battle: Battle;
  scores: BattleScore[];
  currentUserId: string;
  isCreator: boolean;
  isCompetitor: boolean;
  isAssignedJudge: boolean;
  isAdmin: boolean;
  canScoreAsJudge: boolean;
  audiencePoll?: BattleAudiencePollState;
  actionBusy?: boolean;
  onToggleAudiencePoll?: (active: boolean) => void;
  onSubmitScore?: (input: {
    competitorAScores: Record<string, number>;
    competitorBScores: Record<string, number>;
    feedbackA: string;
    feedbackB: string;
    overallNote: string;
  }) => Promise<void>;
  onAssignJudge?: (judge: BattleJudge) => Promise<void>;
  onFinalizeResult?: () => void;
  onOpenJudgeApplication?: () => void;
  onViewProfile?: (uid: string) => void;
}

export const BattleJudgesDrawer: React.FC<BattleJudgesDrawerProps> = ({
  isOpen,
  onClose,
  battle,
  scores,
  currentUserId,
  isCreator,
  isCompetitor,
  isAssignedJudge,
  isAdmin,
  canScoreAsJudge,
  audiencePoll,
  actionBusy = false,
  onToggleAudiencePoll,
  onSubmitScore,
  onAssignJudge,
  onFinalizeResult,
  onOpenJudgeApplication,
  onViewProfile,
}) => {
  const [availableJudges, setAvailableJudges] = useState<BattleJudge[]>([]);
  const [loadingJudges, setLoadingJudges] = useState(false);
  const [assigningUid, setAssigningUid] = useState<string | null>(null);
  const [showAssignList, setShowAssignList] = useState(false);

  const canManageJudges =
    (isCreator || isAdmin) &&
    battle.status !== "completed" &&
    battle.status !== "cancelled" &&
    (battle.judges?.length || 0) < 3;

  useEffect(() => {
    if (!isOpen || !showAssignList || !canManageJudges) return;
    let cancelled = false;
    setLoadingJudges(true);
    fetchActiveVerifiedJudges()
      .then((list) => {
        if (!cancelled) {
          const assignedSet = new Set(battle.judgeIds || []);
          setAvailableJudges(
            list.filter(
              (j) =>
                j.uid !== battle.creatorId &&
                j.uid !== battle.opponentId &&
                !assignedSet.has(j.uid)
            )
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingJudges(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, showAssignList, canManageJudges, battle.creatorId, battle.opponentId, battle.judgeIds]);

  if (!isOpen) return null;

  const assignedJudges = battle.judges || [];
  const submittedCount = scores.length;

  return (
      <div
        onClick={onClose}
        className="fixed inset-0 z-[96] bg-[#133154]/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="w-full sm:max-w-lg max-h-[88dvh] rounded-t-[26px] sm:rounded-[26px] bg-[#1B4370] border border-white/15 text-white flex flex-col overflow-hidden shadow-2xl"
        >
          {/* Header */}
          <div className="px-5 py-3.5 border-b border-white/10 flex items-center justify-between gap-2 bg-[#253347] shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[#A88348]/20 border border-[#E8D5B5]/35 flex items-center justify-center text-[#E8D5B5] shrink-0">
                <Scale className="w-4.5 h-4.5" />
              </div>
              <div className="min-w-0">
                <h3 className="font-display text-[15px] font-bold tracking-tight truncate text-white">
                  Official Arena Judges
                </h3>
                <p className="text-[11px] text-[#CBD5E1] truncate">
                  {battle.judgingMethod === "automatic"
                    ? "Automatic Scoring + Audience Polls"
                    : `${assignedJudges.length} Assigned · ${submittedCount} Scorecard${
                        submittedCount === 1 ? "" : "s"
                      } Locked`}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close Judges Drawer"
              className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/15 flex items-center justify-center cursor-pointer shrink-0 transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 min-h-0 overflow-y-auto pb-[max(1rem,env(safe-area-inset-bottom))]">
            {/* Assigned Judges Panel */}
            <div className="p-4 space-y-2.5 border-b border-white/10">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#CBD5E1]">
                  Assigned Verified Judges ({assignedJudges.length}/3)
                </span>
                {canManageJudges && onAssignJudge && (
                  <button
                    type="button"
                    onClick={() => setShowAssignList((v) => !v)}
                    className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 border border-white/15 text-[#E8D5B5] text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>{showAssignList ? "Hide List" : "Assign Judge"}</span>
                  </button>
                )}
              </div>

              {assignedJudges.length === 0 ? (
                <div className="p-3.5 rounded-xl bg-[#133154]/70 border border-white/10 text-[12px] text-[#CBD5E1] flex items-center justify-between gap-2">
                  <span>
                    {battle.judgingMethod === "automatic"
                      ? "This battle uses Automatic Performance + Audience scoring."
                      : "No verified judges assigned yet."}
                  </span>
                </div>
              ) : (
                <div className="space-y-2">
                  {assignedJudges.map((j) => {
                    const hasScored = Boolean(j.submitted || scores.some((s) => s.judgeId === j.uid));
                    return (
                      <div
                        key={j.uid}
                        className="p-2.5 rounded-xl bg-[#133154] border border-white/10 flex items-center justify-between gap-2.5"
                      >
                        <button
                          type="button"
                          onClick={() => onViewProfile?.(j.uid)}
                          className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer"
                        >
                          <UserAvatar
                            userId={j.uid}
                            src={j.photoUrl}
                            name={j.name}
                            alt={j.name}
                            className="w-9 h-9 rounded-full object-cover border border-white/25 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1">
                              <span className="text-[13px] font-semibold text-white truncate">
                                {j.name}
                              </span>
                              <ShieldCheck className="w-3.5 h-3.5 text-[#E8D5B5] shrink-0" />
                            </div>
                            <div className="text-[11px] text-[#7B8A9C] truncate">
                              {j.specialty || "Verified Arena Judge"}
                            </div>
                          </div>
                        </button>

                        <span
                          className={`px-2 py-1 rounded-lg text-[10.5px] font-semibold flex items-center gap-1 shrink-0 ${
                            hasScored
                              ? "bg-[#1B4370]/30 text-[#A3B18A] border border-[#A3B18A]/40"
                              : "bg-white/10 text-[#E2E8F0] border border-white/15"
                          }`}
                        >
                          {hasScored ? (
                            <>
                              <CheckCircle2 className="w-3 h-3" />
                              <span>Scored</span>
                            </>
                          ) : (
                            <>
                              <Clock className="w-3 h-3" />
                              <span>Live Panel</span>
                            </>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Quick Assign Verified Judges Picker (Host/Admin only) */}
              {showAssignList && canManageJudges && onAssignJudge && (
                <div className="mt-2 p-3 rounded-xl bg-[#133154] border border-white/10 space-y-2">
                  <div className="text-[11px] font-semibold text-white">
                    Select a Verified SwapSkill Judge
                  </div>
                  {loadingJudges ? (
                    <div className="py-3 flex items-center justify-center text-[#CBD5E1] text-[12px] gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-[#E8D5B5]" />
                      <span>Loading verified panel...</span>
                    </div>
                  ) : availableJudges.length === 0 ? (
                    <div className="text-[11px] text-[#7B8A9C] py-1">
                      No other active verified judges available right now.
                    </div>
                  ) : (
                    <div className="space-y-1.5 max-h-40 overflow-y-auto">
                      {availableJudges.map((j) => (
                        <div
                          key={j.uid}
                          className="flex items-center justify-between gap-2 p-2 rounded-lg bg-[#1B4370] border border-white/10"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <UserAvatar
                              userId={j.uid}
                              src={j.photoUrl}
                              name={j.name}
                              alt={j.name}
                              className="w-7 h-7 rounded-full object-cover shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="text-[12px] font-semibold truncate text-white">{j.name}</div>
                              <div className="text-[10.5px] text-[#7B8A9C] truncate">
                                {j.categories?.[0] || "All Skills"} · {j.yearsExperience}y exp
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={assigningUid === j.uid}
                            onClick={async () => {
                              setAssigningUid(j.uid);
                              try {
                                await onAssignJudge(j);
                                setAvailableJudges((prev) => prev.filter((x) => x.uid !== j.uid));
                              } finally {
                                setAssigningUid(null);
                              }
                            }}
                            className="px-3 py-1.5 rounded-lg bg-[#A88348] hover:bg-[#8C6D3A] text-white text-[11px] font-semibold cursor-pointer shrink-0 disabled:opacity-50 transition"
                          >
                            {assigningUid === j.uid ? "Adding..." : "Assign"}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

          {/* Interactive Scorecard Panel (or read-only official scorecards) */}
          <JudgeScorecardPanel
            battle={battle}
            scores={scores}
            currentUserId={currentUserId}
            canScoreAsJudge={Boolean(canScoreAsJudge && onSubmitScore)}
            onSubmitScore={onSubmitScore || (async () => {})}
          />

          {/* Judge-Controlled Live Audience Poll */}
          {(canScoreAsJudge || isAdmin) &&
            battle.allowAudienceVoting &&
            battle.competitorB &&
            onToggleAudiencePoll &&
            (battle.status === "live" || battle.status === "judging") && (
            <div className="px-4 pb-3">
                <div className="p-3.5 rounded-2xl bg-[#133154] border border-white/10 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[12px] font-bold text-white flex items-center gap-1.5">
                      <BarChart3 className="w-4 h-4 text-[#E8D5B5] shrink-0" />
                      <span>Audience Poll</span>
                    </div>
                    <p className="text-[11px] text-[#7B8A9C] mt-0.5">
                      {audiencePoll?.active
                        ? "Live voting buttons are visible to all viewers right now."
                        : "Hidden from viewers. Open only when you want audience votes."}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onToggleAudiencePoll(!audiencePoll?.active)}
                    className={`min-h-[38px] px-3.5 rounded-xl text-[12px] font-semibold shrink-0 cursor-pointer transition ${
                      audiencePoll?.active
                        ? "bg-[#B43C3A]/20 border border-[#B43C3A]/45 text-[#EED6D5] hover:bg-[#B43C3A]/30"
                        : "bg-[#A88348] text-white hover:bg-[#8C6D3A]"
                    }`}
                  >
                    {audiencePoll?.active ? "Close Poll" : "Open Poll"}
                  </button>
                </div>
              </div>
            )}

          {/* Finalize Match CTA for Judges/Admin */}
          {(isAssignedJudge || isAdmin) &&
            onFinalizeResult &&
            (battle.status === "judging" ||
              (battle.status === "live" && battle.judgingMethod === "automatic")) && (
              <div className="px-4 pb-3">
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => {
                    onClose();
                    onFinalizeResult();
                  }}
                  className="w-full min-h-[44px] rounded-xl bg-[#1B4370] hover:bg-[#133154] text-white text-[13px] font-bold flex items-center justify-center gap-2 cursor-pointer transition"
                >
                  <Scale className="w-4 h-4" />
                  <span>Finalize Official Result & Award XP</span>
                </button>
              </div>
            )}

          {/* Become a Verified Judge CTA */}
          {!isAssignedJudge && !isCompetitor && onOpenJudgeApplication && (
            <div className="px-4 pb-4">
              <div className="p-3.5 rounded-xl bg-[#133154] border border-white/10 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[12px] font-bold text-[#E8D5B5] flex items-center gap-1.5">
                    <Award className="w-4 h-4 shrink-0 text-[#E8D5B5]" />
                    <span>Verify as an Arena Judge</span>
                  </div>
                  <p className="text-[11px] text-[#7B8A9C] mt-0.5">
                    Evaluate future live Skill Battles and earn Judge XP badges.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenJudgeApplication();
                  }}
                  className="px-3 py-2 rounded-xl bg-[#A88348] hover:bg-[#8C6D3A] text-white text-[11px] font-semibold shrink-0 cursor-pointer transition"
                >
                  Apply
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
