import React, { useEffect, useRef, useState } from "react";
import { ChevronRight, Trophy } from "lucide-react";
import type { FaceOffUserSkillRank } from "../../types/faceOff";

interface FaceOffTopRankBadgeProps {
  ranks: FaceOffUserSkillRank[];
  onViewSkillLeaderboard?: (skillKey: string, skillName: string) => void;
  className?: string;
}

export const FaceOffTopRankBadge: React.FC<FaceOffTopRankBadgeProps> = ({
  ranks,
  onViewSkillLeaderboard,
  className = "",
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const hasMultiple = ranks.length > 1;

  useEffect(() => {
    if (!open || !hasMultiple) return;

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (containerRef.current && target && !containerRef.current.contains(target)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("touchstart", handlePointerDown, { passive: true });
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("touchstart", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, hasMultiple]);

  if (!Array.isArray(ranks) || ranks.length === 0) {
    return null;
  }

  const primary = ranks[0];
  if (!primary || primary.rank < 1 || primary.rank > 100) {
    return null;
  }

  const extraCount = ranks.length - 1;

  const handlePrimaryClick = () => {
    if (hasMultiple) {
      setOpen((v) => !v);
      return;
    }
    onViewSkillLeaderboard?.(primary.skillKey, primary.skillName);
  };

  return (
    <div ref={containerRef} className={`relative inline-flex flex-col items-center ${className}`}>
      <button
        type="button"
        onClick={handlePrimaryClick}
        aria-expanded={hasMultiple ? open : undefined}
        aria-haspopup={hasMultiple ? "menu" : undefined}
        aria-label={`Global Face-Off Rank: #${primary.rank} ${primary.skillName}${
          extraCount > 0 ? `, plus ${extraCount} more ranked skill${extraCount > 1 ? "s" : ""}` : ""
        }`}
        title={
          hasMultiple
            ? `#${primary.rank} · ${primary.skillName} (+${extraCount} more)`
            : `#${primary.rank} · ${primary.skillName} — View leaderboard`
        }
        className="inline-flex items-center gap-1.5 h-[26px] max-w-full rounded-lg bg-[#272729] hover:bg-[#2F2F32] text-[#E2E8F0] border border-[#3B3832] px-2.5 shadow-[0_1px_2px_rgba(27,67,112,0.08)] transition-colors duration-150 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A45C]/50"
      >
        <Trophy className="w-3 h-3 text-[#D6B46C] shrink-0" strokeWidth={2} />

        <span className="min-w-0 inline-flex items-center gap-1 text-[11.5px] font-medium leading-none tracking-[-0.01em]">
          <span className="text-[#E2C27D] tabular-nums shrink-0">#{primary.rank}</span>
          <span aria-hidden="true" className="text-[#7B8A9C] shrink-0">
            ·
          </span>
          <span className="text-[#E2E8F0] truncate max-w-[136px] sm:max-w-[164px]">
            {primary.skillName}
          </span>
        </span>

        {extraCount > 0 && (
          <span className="text-[11px] font-medium text-[#A9A297] tabular-nums leading-none shrink-0 pl-0.5">
            +{extraCount}
          </span>
        )}
      </button>

      {open && hasMultiple && (
        <div
          role="menu"
          aria-label="All Global Top 100 Skill Rankings"
          className="absolute top-full mt-1.5 left-1/2 -translate-x-1/2 z-40 min-w-[216px] max-w-[260px] rounded-xl bg-[#FFFFFF] border border-[#E2E8F0] shadow-[0_8px_20px_-6px_rgba(27,67,112,0.16)] py-1 text-left animate-fade-in"
        >
          <div className="px-3 py-1.5 text-[10.5px] font-medium text-[#7B8A9C] border-b border-[#E2E8F0]">
            Global Rankings
          </div>
          <div className="max-h-52 overflow-y-auto py-0.5">
            {ranks.map((item) => {
              const rowContent = (
                <>
                  <span className="inline-flex items-center gap-1.5 min-w-0 text-[12px] font-medium text-[#15202E]">
                    <Trophy className="w-3 h-3 text-[#B69043] shrink-0" strokeWidth={2} />
                    <span className="text-[#8E6B23] tabular-nums shrink-0">#{item.rank}</span>
                    <span aria-hidden="true" className="text-[#7B8A9C] shrink-0">
                      ·
                    </span>
                    <span className="truncate">{item.skillName}</span>
                  </span>
                  {onViewSkillLeaderboard && (
                    <ChevronRight className="w-3.5 h-3.5 text-[#A49E93] group-hover:text-[#15202E] shrink-0 transition-colors" />
                  )}
                </>
              );

              if (onViewSkillLeaderboard) {
                return (
                  <button
                    key={item.skillSlug || item.skillKey}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false);
                      onViewSkillLeaderboard(item.skillKey, item.skillName);
                    }}
                    className="group w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-[#F7F9FC] transition-colors cursor-pointer"
                  >
                    {rowContent}
                  </button>
                );
              }

              return (
                <div
                  key={item.skillSlug || item.skillKey}
                  className="px-3 py-1.5 flex items-center justify-between gap-2"
                >
                  {rowContent}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export default FaceOffTopRankBadge;
