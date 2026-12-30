import React, { useEffect, useState } from "react";
import { ArrowLeft, Trophy, Award, Flame, ShieldCheck, Loader2 } from "lucide-react";
import { BattleCategoryItem, BattleProfile } from "../../types/battle";
import { fetchBattleLeaderboard } from "../../services/battleService";
import { UserAvatar } from "../UserAvatar";

interface BattleLeaderboardViewProps {
  categories: BattleCategoryItem[];
  currentUserId: string;
  onBack: () => void;
  onViewProfile: (uid: string) => void;
}

export const BattleLeaderboardView: React.FC<BattleLeaderboardViewProps> = ({
  categories,
  currentUserId,
  onBack,
  onViewProfile,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [entries, setEntries] = useState<BattleProfile[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchBattleLeaderboard(selectedCategory, 25)
      .then((res) => {
        if (active) setEntries(res);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedCategory]);

  return (
    <div className="w-full min-w-0 space-y-4 sm:space-y-5">
      <div className="flex items-center justify-between gap-3 min-w-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to Skill Battles"
            className="w-11 h-11 rounded-xl bg-white border border-[#E2E8F0] hover:border-[#1B4370] flex items-center justify-center text-[#15202E] cursor-pointer shrink-0 transition"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <h2 className="font-display text-[18px] sm:text-[20px] font-bold text-[#15202E] tracking-tight flex items-center gap-2">
              <Trophy className="w-5 h-5 text-[#A88348] shrink-0" />
              <span className="truncate">Arena Leaderboard</span>
            </h2>
            <p className="text-[12px] text-[#526275] truncate">
              Top Skill Battle competitors ranked by Battle XP
            </p>
          </div>
        </div>
      </div>

      {/* Category Filter Row */}
      <div className="w-full max-w-full min-w-0 flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar touch-pan-x">
        <button
          type="button"
          onClick={() => setSelectedCategory("all")}
          className={`min-h-[40px] px-3.5 rounded-xl text-[12px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition ${
            selectedCategory === "all"
              ? "bg-[#1B4370] text-white shadow-xs"
              : "bg-white border border-[#E2E8F0] text-[#526275] hover:bg-[#EBF1F8] hover:text-[#15202E] hover:border-[#E2E8F0]"
          }`}
        >
          Global Top 25
        </button>
        {categories
          .filter((c) => c.enabled)
          .map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setSelectedCategory(cat.id)}
              className={`min-h-[40px] px-3.5 rounded-xl text-[12px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition ${
                selectedCategory === cat.id
                  ? "bg-[#1B4370] text-white shadow-xs"
                  : "bg-white border border-[#E2E8F0] text-[#526275] hover:bg-[#EBF1F8] hover:text-[#15202E] hover:border-[#E2E8F0]"
              }`}
            >
              {cat.name}
            </button>
          ))}
      </div>

      {loading ? (
        <div className="py-16 flex justify-center">
          <Loader2 className="w-7 h-7 animate-spin text-[#15202E]" />
        </div>
      ) : entries.length === 0 ? (
        <div className="w-full min-w-0 p-6 sm:p-8 rounded-2xl bg-white border border-[#E2E8F0] text-center space-y-2 shadow-xs">
          <Trophy className="w-8 h-8 text-[#A88348] mx-auto opacity-90" />
          <div className="font-display text-[15px] font-bold text-[#15202E]">
            No Ranked Competitors Yet
          </div>
          <p className="text-[13px] text-[#526275] max-w-md mx-auto leading-relaxed">
            Complete an official Skill Battle in this category to claim Rank #1 on the leaderboard.
          </p>
        </div>
      ) : (
        <div className="w-full min-w-0 rounded-2xl bg-white border border-[#E2E8F0] overflow-hidden divide-y divide-[#E2E8F0]/80 shadow-xs">
          {entries.map((entry, idx) => {
            const rank = idx + 1;
            const isMe = entry.uid === currentUserId;
            return (
              <button
                key={entry.uid}
                type="button"
                onClick={() => onViewProfile(entry.uid)}
                className={`w-full px-3 sm:px-4 py-3 flex items-center justify-between gap-2.5 sm:gap-3 text-left transition hover:bg-[#EBF1F8] cursor-pointer min-w-0 ${
                  isMe ? "bg-[#EBF1F8]" : ""
                }`}
              >
                <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center text-[12px] font-bold tabular-nums shrink-0 ${
                      rank === 1
                        ? "bg-[#A88348] text-white shadow-xs"
                        : rank === 2
                        ? "bg-[#1B4370] text-white"
                        : rank === 3
                        ? "bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0]"
                        : "bg-[#EBF1F8] text-[#526275] border border-[#E2E8F0]"
                    }`}
                  >
                    #{rank}
                  </div>

                  <UserAvatar
                    userId={entry.uid}
                    src={entry.photoUrl}
                    name={entry.fullName}
                    alt={entry.fullName}
                    className="w-9 h-9 sm:w-10 sm:h-10 rounded-full object-cover border border-[#E2E8F0] shrink-0"
                  />

                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] sm:text-[14px] font-bold text-[#15202E] truncate flex items-center gap-1.5">
                      <span className="truncate">{entry.fullName}</span>
                      {isMe && (
                        <span className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E] shrink-0">
                          YOU
                        </span>
                      )}
                      {entry.isVerifiedJudge && (
                        <ShieldCheck className="w-3.5 h-3.5 text-[#15202E] shrink-0" />
                      )}
                    </div>
                    <div className="text-[11px] sm:text-[12px] text-[#526275] flex items-center gap-2 tabular-nums">
                      <span>
                        {entry.wins}W – {entry.losses}L
                      </span>
                      <span>·</span>
                      <span>{entry.winRate}% WR</span>
                      {entry.currentStreak >= 2 && (
                        <span className="inline-flex items-center gap-0.5 text-[#A88348] font-semibold">
                          <Flame className="w-3 h-3" />
                          {entry.currentStreak}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <div className="font-display text-[14px] sm:text-[15px] font-bold tabular-nums text-[#15202E]">
                    {entry.battleXp.toLocaleString()} XP
                  </div>
                  <div className="text-[11px] text-[#526275] flex items-center justify-end gap-1 tabular-nums">
                    <Award className="w-3 h-3 text-[#A88348]" />
                    <span>{entry.badges?.length || 0}</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
