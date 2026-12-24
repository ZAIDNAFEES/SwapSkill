import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Loader2, Trophy } from "lucide-react";
import type { UserProfile } from "../../types";
import type { FaceOffBattle } from "../../types/faceOff";
import { useBackHandler } from "../../utils/navigationManager";
import FaceOffBattleDetailModal from "./FaceOffBattleDetailModal";

export interface ScrollSnapshot {
  windowX: number;
  windowY: number;
  containers: Array<{ el: HTMLElement; scrollTop: number; scrollLeft: number }>;
}

export function captureScrollSnapshot(anchorEl?: HTMLElement | null): ScrollSnapshot {
  const containers: Array<{ el: HTMLElement; scrollTop: number; scrollLeft: number }> = [];
  const seen = new Set<HTMLElement>();

  const record = (el: HTMLElement | null | undefined) => {
    if (!el || seen.has(el)) return;
    if (el.scrollHeight > el.clientHeight + 2 || el.scrollWidth > el.clientWidth + 2) {
      seen.add(el);
      containers.push({
        el,
        scrollTop: el.scrollTop,
        scrollLeft: el.scrollLeft,
      });
    }
  };

  let cur: HTMLElement | null = anchorEl || null;
  while (cur) {
    record(cur);
    cur = cur.parentElement;
  }

  if (typeof document !== "undefined") {
    const tagged = document.querySelectorAll<HTMLElement>('[data-scroll-container="true"]');
    tagged.forEach((el) => record(el));
    if (document.scrollingElement instanceof HTMLElement) {
      record(document.scrollingElement);
    }
  }

  return {
    windowX: typeof window !== "undefined" ? window.scrollX : 0,
    windowY: typeof window !== "undefined" ? window.scrollY : 0,
    containers,
  };
}

export function restoreScrollSnapshot(snapshot: ScrollSnapshot | null): void {
  if (!snapshot) return;

  const apply = () => {
    for (const item of snapshot.containers) {
      if (item.el.isConnected) {
        item.el.scrollTop = item.scrollTop;
        item.el.scrollLeft = item.scrollLeft;
      }
    }
    if (typeof window !== "undefined") {
      window.scrollTo({
        left: snapshot.windowX,
        top: snapshot.windowY,
        behavior: "auto",
      });
    }
  };

  apply();
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(() => {
      apply();
    });
  }
}

interface FaceOffVerticalFeedViewerProps {
  battles: FaceOffBattle[];
  initialBattleId: string;
  initialOpenComments?: boolean;
  onInitialOpenCommentsConsumed?: () => void;
  currentUserId: string;
  currentUserEmail?: string | null;
  currentUserProfile?: UserProfile | null;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onClose: () => void;
  onSelectUser: (uid: string) => void;
  onBattleMutated?: (battle: FaceOffBattle) => void;
  onRematch?: (battle: FaceOffBattle) => void;
  onViewRankings?: () => void;
}

export default function FaceOffVerticalFeedViewer({
  battles,
  initialBattleId,
  initialOpenComments = false,
  onInitialOpenCommentsConsumed,
  currentUserId,
  currentUserEmail,
  currentUserProfile,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  onClose,
  onSelectUser,
  onBattleMutated,
  onRematch,
  onViewRankings,
}: FaceOffVerticalFeedViewerProps) {
  const initialIndex = useMemo(() => {
    const idx = battles.findIndex((b) => b.id === initialBattleId);
    return idx >= 0 ? idx : 0;
  }, [battles, initialBattleId]);

  const [activeIndex, setActiveIndex] = useState<number>(initialIndex);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const didInitialScrollRef = useRef<string | null>(null);
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;

  useBackHandler(true, onClose);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useLayoutEffect(() => {
    if (didInitialScrollRef.current === initialBattleId) return;
    const container = scrollContainerRef.current;
    const targetEl = itemRefs.current.get(initialIndex);
    if (!container || !targetEl) return;

    didInitialScrollRef.current = initialBattleId;
    setActiveIndex(initialIndex);
    if (initialIndex > 0) {
      container.scrollTop = targetEl.offsetTop;
    } else {
      container.scrollTop = 0;
    }
  }, [initialBattleId, initialIndex]);

  useEffect(() => {
    const root = scrollContainerRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;

    const ratios = new Map<number, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const rawIdx = (entry.target as HTMLElement).dataset.feedIndex;
          const idx = rawIdx ? Number(rawIdx) : NaN;
          if (!Number.isNaN(idx)) {
            ratios.set(idx, entry.intersectionRatio);
          }
        }
        let bestIdx = -1;
        let bestRatio = 0;
        ratios.forEach((ratio, idx) => {
          if (ratio > bestRatio) {
            bestRatio = ratio;
            bestIdx = idx;
          }
        });
        if (bestIdx >= 0) {
          setActiveIndex((prev) => (prev === bestIdx ? prev : bestIdx));
        }
      },
      {
        root,
        threshold: [0.25, 0.5, 0.75],
      }
    );

    itemRefs.current.forEach((el) => {
      observer.observe(el);
    });

    return () => observer.disconnect();
  }, [battles.length]);

  useEffect(() => {
    if (!hasMore || loadingMore) return;
    if (activeIndex >= Math.max(0, battles.length - 4)) {
      onLoadMoreRef.current?.();
    }
  }, [activeIndex, battles.length, hasMore, loadingMore]);

  useEffect(() => {
    const root = scrollContainerRef.current;
    const sentinel = sentinelRef.current;
    if (!root || !sentinel || !hasMore || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !loadingMore) {
          onLoadMoreRef.current?.();
        }
      },
      { root, rootMargin: "420px 0px" }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, loadingMore, battles.length]);

  const activeBattle = battles[activeIndex] || battles[0] || null;

  return (
    <div
      className="fixed inset-0 z-[55] bg-[#F2F4F7] flex flex-col font-sans antialiased text-[#111827]"
      role="dialog"
      aria-modal="true"
      aria-label="Face-Off Feed"
    >
      {/* Top Bar */}
      <header
        className="px-2.5 sm:px-4 py-1.5 bg-white/95 backdrop-blur-md border-b border-black/[0.06] flex items-center justify-between gap-2 shrink-0"
        style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 8px)" }}
      >
        <button
          type="button"
          onClick={onClose}
          className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[#111827] hover:bg-black/[0.05] active:scale-95 transition-all cursor-pointer shrink-0"
          aria-label="Back to Face-Off"
        >
          <ArrowLeft className="w-5 h-5" strokeWidth={1.9} />
        </button>

        <div className="min-w-0 flex-1 text-center">
          <h2 className="text-[15px] font-semibold text-[#111827] tracking-[-0.015em] truncate leading-tight">
            {activeBattle ? activeBattle.skillName : "Skill Face-Off"}
          </h2>
          {activeBattle && (
            <p className="text-[11.5px] text-[#6B7280] font-medium truncate tabular-nums">
              {activeBattle.difficulty} · {Math.min(activeIndex + 1, battles.length)} of{" "}
              {battles.length}
              {hasMore ? "+" : ""}
            </p>
          )}
        </div>

        {onViewRankings ? (
          <button
            type="button"
            onClick={onViewRankings}
            className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[#4B5563] hover:text-[#163A63] hover:bg-black/[0.05] active:scale-95 transition-all cursor-pointer shrink-0"
            aria-label="View Rankings"
            title="Rankings"
          >
            <Trophy className="w-[18px] h-[18px]" strokeWidth={1.85} />
          </button>
        ) : (
          <div className="w-[44px] shrink-0" aria-hidden="true" />
        )}
      </header>

      {/* Vertical Snap Scroll Feed */}
      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-y-auto overscroll-y-contain snap-y snap-proximity py-3.5 px-2.5 sm:py-6 sm:px-4 space-y-4 sm:space-y-6"
        style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 28px)" }}
      >
        {battles.map((battle, idx) => {
          const isNearViewport = Math.abs(idx - activeIndex) <= 1;
          const shouldMount = Math.abs(idx - activeIndex) <= 2;
          const isActivePost = idx === activeIndex;

          return (
            <div
              key={battle.id}
              data-feed-index={idx}
              ref={(el) => {
                if (el) {
                  itemRefs.current.set(idx, el);
                } else {
                  itemRefs.current.delete(idx);
                }
              }}
              className="snap-start scroll-mt-0 sm:scroll-mt-4"
            >
              {shouldMount ? (
                <FaceOffBattleDetailModal
                  battleId={battle.id}
                  initialBattle={battle}
                  initialOpenComments={initialOpenComments && battle.id === initialBattleId}
                  onInitialOpenCommentsConsumed={onInitialOpenCommentsConsumed}
                  currentUserId={currentUserId}
                  currentUserEmail={currentUserEmail}
                  currentUserProfile={currentUserProfile}
                  onClose={onClose}
                  onSelectUser={onSelectUser}
                  onBattleMutated={onBattleMutated}
                  onRematch={onRematch}
                  onViewRankings={onViewRankings}
                  embedded
                  isNearViewport={isNearViewport}
                  isActivePost={isActivePost}
                />
              ) : (
                <div
                  className="w-full max-w-[540px] mx-auto h-[560px] bg-white rounded-2xl sm:rounded-3xl border border-black/[0.08] shadow-[0_2px_12px_-4px_rgba(17,24,39,0.06)] flex flex-col overflow-hidden"
                  aria-hidden="true"
                >
                  <div className="px-4 py-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-full bg-[#F3F4F6]" />
                      <div className="w-24 h-3 rounded bg-[#F3F4F6]" />
                    </div>
                    <div className="w-12 h-3 rounded bg-[#F3F4F6]" />
                  </div>
                  <div className="flex-1 bg-[#0B0F17]" />
                  <div className="px-4 py-4 space-y-2">
                    <div className="w-40 h-3.5 rounded bg-[#F3F4F6]" />
                    <div className="w-64 h-3 rounded bg-[#F3F4F6]" />
                  </div>
                </div>
              )}
            </div>
          );
        })}

        <div ref={sentinelRef} className="w-full max-w-[540px] mx-auto py-5 flex justify-center">
          {loadingMore ? (
            <div className="inline-flex items-center gap-2 text-[12.5px] font-medium text-[#6B7280]">
              <Loader2 className="w-4 h-4 animate-spin text-[#163A63]" />
              <span>Loading more Face-Offs...</span>
            </div>
          ) : !hasMore && battles.length > 0 ? (
            <span className="text-[12px] text-[#9CA3AF] font-medium">
              You&apos;re all caught up
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
