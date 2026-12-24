import React, { useState } from "react";
import {
  Trophy,
  X,
  Sparkles,
  Award,
  Share2,
  Check,
  Scale,
  BarChart3,
  MessageSquare,
} from "lucide-react";
import { motion } from "motion/react";
import { BATTLE_BADGE_CATALOG, BattleResult } from "../../types/battle";
import { UserAvatar } from "../UserAvatar";
import { useBackHandler } from "../../utils/navigationManager";

interface BattleResultModalProps {
  isOpen: boolean;
  result: BattleResult | null;
  currentUserId: string;
  onClose: () => void;
  onOpenLeaderboard?: () => void;
}

export const BattleResultModal: React.FC<BattleResultModalProps> = ({
  isOpen,
  result,
  currentUserId,
  onClose,
  onOpenLeaderboard,
}) => {
  const [copied, setCopied] = useState(false);

  useBackHandler(Boolean(isOpen && result), onClose);

  if (!isOpen || !result) return null;

  const isWinner = !result.isDraw && result.winnerId === currentUserId;
  const myUnlockedBadges = result.badgesUnlocked?.[currentUserId] || [];

  const handleShare = async () => {
    const text = result.isDraw
      ? `Skill Battle Draw in "${result.battleTitle}" (${result.finalScoreA} vs ${result.finalScoreB}) on SwapSkill Arena!`
      : `${result.winnerName} won "${result.battleTitle}" (${result.finalScoreA} vs ${result.finalScoreB}) on SwapSkill Arena!`;
    try {
      if (navigator.share) {
        await navigator.share({ title: result.battleTitle, text });
      } else {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch (_) {
      // INTENTIONAL: Share or clipboard action may be cancelled or blocked in restricted WebViews.
    }
  };

  const isParticipant =
    currentUserId === result.creatorId || currentUserId === result.opponentId;
  const myXpEarned = isWinner
    ? result.xpAwardedWinner
    : isParticipant
    ? result.xpAwardedParticipant
    : null;
  const totalVotes = Math.max(0, result.audienceVotesA + result.audienceVotesB);
  const scoreMax = Math.max(100, result.finalScoreA, result.finalScoreB);

  return (
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-[#15202E]/45 backdrop-blur-md">
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 20 }}
        transition={{ type: "spring", stiffness: 320, damping: 28 }}
        className="w-full sm:max-w-xl max-h-[92dvh] flex flex-col rounded-t-[28px] sm:rounded-[28px] bg-[#F7F9FC] text-[#15202E] border border-[#E3E9F2] shadow-[0_28px_70px_-18px_rgba(21,32,46,0.28)] overflow-hidden"
      >
        {/* Top Luminous Winner Showcase */}
        <div className="relative px-6 pt-7 pb-6 bg-white border-b border-[#EAEFF6] text-center overflow-hidden shrink-0">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-6 left-1/2 -translate-x-1/2 w-72 h-40 rounded-full bg-[radial-gradient(circle,rgba(168,131,72,0.14)_0%,rgba(255,255,255,0)_72%)]"
          />

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Result"
            className="absolute right-4 top-4 w-10 h-10 rounded-full bg-[#F4F7FB] hover:bg-[#EAEFF6] border border-[#E3E9F2] flex items-center justify-center text-[#526275] hover:text-[#15202E] cursor-pointer transition"
          >
            <X className="w-4.5 h-4.5" />
          </button>

          <motion.div
            initial={{ scale: 0.65, rotate: -10, opacity: 0 }}
            animate={{ scale: 1, rotate: 0, opacity: 1 }}
            transition={{ type: "spring", stiffness: 280, damping: 18, delay: 0.05 }}
            className="relative w-16 h-16 mx-auto rounded-2xl bg-[#FDF6E7] border border-[#EEDBB3] flex items-center justify-center text-[#A88348] shadow-[0_10px_28px_-10px_rgba(168,131,72,0.35)] mb-3.5"
          >
            <Trophy className="w-8 h-8" strokeWidth={1.9} />
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25, delay: 0.1 }}
          >
            <div className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold tracking-tight text-[#A88348] bg-[#FDF6E7] border border-[#EEDBB3] px-3 py-1 rounded-full">
              <span>
                {result.endReason === "surrender"
                  ? "Victory by Forfeit"
                  : result.isDraw
                  ? "Official Draw Verdict"
                  : isWinner
                  ? "Victory Claimed"
                  : "Official Battle Result"}
              </span>
            </div>

            <h2 className="font-display text-[24px] sm:text-[26px] font-bold tracking-[-0.025em] mt-2.5 text-[#15202E] leading-tight">
              {result.isDraw ? "Deadlocked Match" : `${result.winnerName} Wins`}
            </h2>

            <p className="text-[13px] text-[#526275] mt-1">
              {result.battleTitle} · {result.customSkill}
              {result.endReason === "surrender" && result.surrenderedByName
                ? ` · ${result.surrenderedByName} surrendered`
                : ""}
            </p>
          </motion.div>
        </div>

        {/* Scrollable Breakdown */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-3.5">
          {/* Scoreboard Face-Off */}
          <div className="grid grid-cols-2 gap-3">
            {[
              {
                uid: result.creatorId,
                name: result.competitorAName,
                photo: result.competitorAPhoto,
                score: result.finalScoreA,
                votes: result.audienceVotesA,
                won: result.winnerId === result.creatorId,
              },
              {
                uid: result.opponentId,
                name: result.competitorBName,
                photo: result.competitorBPhoto,
                score: result.finalScoreB,
                votes: result.audienceVotesB,
                won: result.winnerId === result.opponentId,
              },
            ].map((comp, idx) => {
              const barPct = Math.max(4, Math.min(100, Math.round((comp.score / scoreMax) * 100)));
              return (
                <motion.div
                  key={comp.uid}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.28, delay: 0.12 + idx * 0.06 }}
                  className={`p-4 rounded-3xl border bg-white ${
                    comp.won
                      ? "border-[#EEDBB3] ring-1 ring-[#EEDBB3]/60 shadow-[0_8px_24px_-12px_rgba(168,131,72,0.22)]"
                      : "border-[#E3E9F2] shadow-[0_2px_10px_-4px_rgba(27,67,112,0.05)]"
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <UserAvatar
                      userId={comp.uid}
                      src={comp.photo}
                      name={comp.name}
                      alt={comp.name}
                      className={`w-10 h-10 rounded-full object-cover shrink-0 ${
                        comp.won
                          ? "ring-2 ring-[#A88348] ring-offset-2 ring-offset-white"
                          : "border border-[#E2E8F0]"
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-semibold truncate text-[#15202E]">
                        {comp.name}
                      </div>
                      <div
                        className={`text-[11.5px] font-semibold ${
                          comp.won ? "text-[#A88348]" : "text-[#7B8A9C]"
                        }`}
                      >
                        {result.isDraw ? "Draw" : comp.won ? "Winner" : "Runner-Up"}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3.5 flex items-baseline justify-between">
                    <span className="font-display text-[28px] font-bold tabular-nums text-[#15202E] leading-none">
                      {comp.score}
                    </span>
                    <span className="text-[11.5px] text-[#526275] tabular-nums font-medium">
                      {comp.votes} {comp.votes === 1 ? "vote" : "votes"}
                    </span>
                  </div>

                  <div className="mt-2.5 h-1.5 w-full rounded-full bg-[#EDF2F8] overflow-hidden">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${barPct}%` }}
                      transition={{ duration: 0.65, ease: "easeOut", delay: 0.22 }}
                      className={`h-full rounded-full ${
                        comp.won ? "bg-[#1B4370]" : "bg-[#CBD5E1]"
                      }`}
                    />
                  </div>
                </motion.div>
              );
            })}
          </div>

          {/* XP & Unlocked Badges */}
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, delay: 0.22 }}
            className="p-4 rounded-3xl bg-white border border-[#E3E9F2] shadow-[0_2px_10px_-4px_rgba(27,67,112,0.05)] space-y-3"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-2xl bg-[#FDF6E7] border border-[#EEDBB3] flex items-center justify-center text-[#A88348] shrink-0">
                  <Sparkles className="w-4.5 h-4.5" />
                </div>
                <div className="min-w-0">
                  <div className="text-[13.5px] font-semibold text-[#15202E]">
                    {myXpEarned !== null ? `You earned +${myXpEarned} XP` : "XP Rewards Awarded"}
                  </div>
                  <div className="text-[12px] text-[#526275] tabular-nums truncate">
                    Winner +{result.xpAwardedWinner} XP · Competitor +{result.xpAwardedParticipant} XP
                  </div>
                </div>
              </div>

              {totalVotes > 0 && (
                <span className="text-[12px] font-semibold text-[#526275] tabular-nums shrink-0">
                  {totalVotes} {totalVotes === 1 ? "fan vote" : "fan votes"}
                </span>
              )}
            </div>

            {myUnlockedBadges.length > 0 && (
              <div className="pt-2.5 border-t border-[#EAEFF6] flex flex-wrap gap-1.5">
                {myUnlockedBadges.map((bId) => (
                  <span
                    key={bId}
                    className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold px-2.5 py-1 rounded-xl bg-[#FDF6E7] border border-[#EEDBB3] text-[#8F6A30]"
                  >
                    <Award className="w-3.5 h-3.5 text-[#A88348]" />
                    {BATTLE_BADGE_CATALOG[bId]?.label || bId}
                  </span>
                ))}
              </div>
            )}
          </motion.div>

          {/* Criteria Breakdown */}
          {result.criteriaBreakdown.length > 0 && (
            <div className="p-4 sm:p-5 rounded-3xl bg-white border border-[#E3E9F2] shadow-[0_2px_10px_-4px_rgba(27,67,112,0.05)] space-y-3.5">
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#EAEFF6]">
                <span className="font-display text-[13.5px] font-semibold text-[#15202E] flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-[#1B4370]" />
                  Criteria Breakdown
                </span>
                <span className="text-[11.5px] font-medium text-[#7B8A9C] flex items-center gap-1 capitalize">
                  <Scale className="w-3.5 h-3.5" />
                  {result.judgingMethod.replace("_", " ")}
                </span>
              </div>

              <div className="space-y-3">
                {result.criteriaBreakdown.map((c, idx) => (
                  <div key={c.criterionId} className="space-y-1.5">
                    <div className="flex items-center justify-between text-[12.5px]">
                      <span className="font-medium text-[#15202E]">
                        {c.label} <span className="text-[#7B8A9C] font-normal">({c.weight}%)</span>
                      </span>
                      <span className="font-semibold tabular-nums text-[#15202E]">
                        {c.scoreA} <span className="text-[#7B8A9C] font-normal">vs</span> {c.scoreB}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 h-1.5">
                      <div className="bg-[#EDF2F8] rounded-full overflow-hidden flex justify-end">
                        <motion.div
                          initial={{ width: 0 }}
                          animate={{ width: `${Math.min(100, c.scoreA * 10)}%` }}
                          transition={{ duration: 0.55, ease: "easeOut", delay: 0.18 + idx * 0.04 }}
                          className="bg-[#1B4370] h-full rounded-full"
                        />
                      </div>
                      <div className="bg-[#EDF2F8] rounded-full overflow-hidden">
                        <motion.div
                          initial={{ width: 0 }}
                          animate={{ width: `${Math.min(100, c.scoreB * 10)}%` }}
                          transition={{ duration: 0.55, ease: "easeOut", delay: 0.18 + idx * 0.04 }}
                          className="bg-[#94A3B8] h-full rounded-full"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Judge Feedbacks */}
          {result.judgeFeedbacks.length > 0 && (
            <div className="p-4 sm:p-5 rounded-3xl bg-white border border-[#E3E9F2] shadow-[0_2px_10px_-4px_rgba(27,67,112,0.05)] space-y-3">
              <div className="font-display text-[13.5px] font-semibold text-[#15202E] flex items-center gap-2 pb-2.5 border-b border-[#EAEFF6]">
                <MessageSquare className="w-4 h-4 text-[#1B4370]" />
                Judge Evaluations
              </div>
              {result.judgeFeedbacks.map((jf) => (
                <div
                  key={jf.judgeId}
                  className="p-3.5 rounded-2xl bg-[#F7F9FC] border border-[#EAEFF6] space-y-1.5 text-[12.5px]"
                >
                  <div className="font-semibold text-[#1B4370]">Judge {jf.judgeName}</div>
                  {jf.feedbackA && (
                    <p className="text-[#526275] leading-relaxed">
                      <span className="font-semibold text-[#15202E]">{result.competitorAName}: </span>
                      {jf.feedbackA}
                    </p>
                  )}
                  {jf.feedbackB && (
                    <p className="text-[#526275] leading-relaxed">
                      <span className="font-semibold text-[#15202E]">{result.competitorBName}: </span>
                      {jf.feedbackB}
                    </p>
                  )}
                  {jf.overallNote && <p className="text-[#7B8A9C] italic">{jf.overallNote}</p>}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Sticky White Footer Actions */}
        <div className="px-4 sm:px-5 pt-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] bg-white border-t border-[#EAEFF6] flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleShare}
            className="ss-btn ss-btn-secondary ss-btn-md px-4 cursor-pointer whitespace-nowrap"
          >
            {copied ? <Check className="w-4 h-4 text-[#1B4370]" /> : <Share2 className="w-4 h-4" />}
            <span>{copied ? "Copied" : "Share Result"}</span>
          </button>

          <div className="flex items-center gap-2">
            {onOpenLeaderboard && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenLeaderboard();
                }}
                className="ss-btn ss-btn-secondary ss-btn-md px-4 cursor-pointer whitespace-nowrap"
              >
                Leaderboard
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="ss-btn ss-btn-primary ss-btn-md !px-6"
            >
              Done
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
};
