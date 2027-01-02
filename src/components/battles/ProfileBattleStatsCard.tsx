import React, { useEffect, useState } from "react";
import { Swords, Trophy, Award, Flame, Scale, ChevronRight } from "lucide-react";
import { BATTLE_BADGE_CATALOG, BattleProfile } from "../../types/battle";
import { fetchBattleProfile } from "../../services/battleService";
import { logWarn } from "../../utils/logger";

interface ProfileBattleStatsCardProps {
  userId: string;
  userName?: string;
  userPhoto?: string;
  onOpenBattlesHub?: () => void;
}

export const ProfileBattleStatsCard: React.FC<ProfileBattleStatsCardProps> = ({
  userId,
  userName,
  userPhoto,
  onOpenBattlesHub,
}) => {
  const [profile, setProfile] = useState<BattleProfile | null>(null);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    fetchBattleProfile(userId, { fullName: userName, photoUrl: userPhoto })
      .then((res) => {
        if (active) setProfile(res);
      })
      .catch((err) => {
        logWarn("battle.profileStats.read", err);
      });
    return () => {
      active = false;
    };
  }, [userId, userName, userPhoto]);

  if (!profile) return null;

  return (
    <section className="w-full min-w-0 rounded-2xl bg-white border border-[#E2E8F0] p-4 sm:p-5 space-y-4 shadow-[0_2px_10px_rgba(27,67,112,0.03)]">
      <div className="flex items-center justify-between gap-2.5 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#1B4370] text-white flex items-center justify-center shrink-0 shadow-xs">
            <Swords className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-display text-[15px] font-bold text-[#15202E] tracking-tight">
                Skill Battles
              </h3>
              {profile.isVerifiedJudge && (
                <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold px-2 py-0.5 rounded bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E]">
                  <Scale className="w-3 h-3" />
                  Verified Judge
                </span>
              )}
            </div>
            <p className="text-[12px] text-[#526275] truncate">
              Competitive Arena Record & Achievements
            </p>
          </div>
        </div>

        {onOpenBattlesHub && (
          <button
            type="button"
            onClick={onOpenBattlesHub}
            className="ss-btn ss-btn-secondary ss-btn-sm whitespace-nowrap shrink-0"
          >
            <span>Open Arena</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Stat Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="p-2.5 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] text-center min-w-0">
          <div className="font-display text-[17px] font-bold tabular-nums text-[#15202E]">
            {profile.totalBattles}
          </div>
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#526275]">
            Battles
          </div>
        </div>
        <div className="p-2.5 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] text-center min-w-0">
          <div className="font-display text-[17px] font-bold tabular-nums text-[#15202E]">
            {profile.wins}
          </div>
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#15202E]/80">
            Wins
          </div>
        </div>
        <div className="p-2.5 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] text-center min-w-0">
          <div className="font-display text-[17px] font-bold tabular-nums text-[#15202E]">
            {profile.winRate}%
          </div>
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#15202E]/75">
            Win Rate
          </div>
        </div>
        <div className="p-2.5 rounded-xl bg-[#F7F9FC] border border-[#E2E8F0] text-center min-w-0">
          <div className="font-display text-[17px] font-bold tabular-nums text-[#A88348]">
            {profile.battleXp}
          </div>
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8C6D3A]">
            Battle XP
          </div>
        </div>
      </div>

      {/* Badges */}
      {profile.badges?.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {profile.badges.map((bId) => (
            <span
              key={bId}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E] text-[11px] font-semibold"
            >
              <Award className="w-3.5 h-3.5 text-[#15202E]" />
              {BATTLE_BADGE_CATALOG[bId]?.label || bId}
            </span>
          ))}
          {profile.currentStreak >= 2 && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F7F9FC] border border-[#E2E8F0] text-[#8C6D3A] text-[11px] font-semibold">
              <Flame className="w-3.5 h-3.5 text-[#A88348]" />
              {profile.currentStreak} Win Streak
            </span>
          )}
        </div>
      )}

      {/* Recent Battle History */}
      {profile.recentBattles?.length > 0 ? (
        <div className="space-y-1.5 pt-2 border-t border-[#E2E8F0]">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#526275]">
            Recent Battles
          </div>
          {profile.recentBattles.slice(0, 3).map((item) => (
            <div
              key={item.battleId}
              className="flex items-center justify-between gap-2 text-[12px] py-1 min-w-0"
            >
              <div className="min-w-0 truncate">
                <span className="font-semibold text-[#15202E]">
                  {item.title}
                </span>
                <span className="text-[#526275]">
                  {" "}
                  vs {item.opponentName}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0 tabular-nums">
                <span
                  className={`text-[11px] font-semibold uppercase px-1.5 py-0.5 rounded ${
                    item.outcome === "win"
                      ? "bg-[#EBF1F8] text-[#15202E]"
                      : item.outcome === "draw"
                      ? "bg-[#EBF1F8] text-[#15202E]"
                      : "bg-[#F7F9FC] text-[#526275]"
                  }`}
                >
                  {item.outcome}
                </span>
                <span className="text-[#8C6D3A] font-semibold">+{item.xpEarned} XP</span>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-[12px] text-[#526275] flex items-center gap-2 pt-1">
          <Trophy className="w-4 h-4 text-[#A88348] shrink-0" />
          <span>No completed battles yet. Challenge a peer in Skill Battles!</span>
        </div>
      )}
    </section>
  );
};
