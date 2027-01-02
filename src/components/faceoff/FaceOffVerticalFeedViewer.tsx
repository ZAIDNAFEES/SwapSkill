import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Loader2,
  RefreshCw,
  Swords,
  Trophy,
} from "lucide-react";
import type { UserProfile } from "../../types";
import type { FaceOffBattle } from "../../types/faceOff";
import {
  fetchFaceOffBattleDetail,
  subscribeSavedFaceOffChallenges,
} from "../../services/faceOffService";
import { isVerificationAdminEmail } from "../../utils/verificationAdmin";
import { useBackHandler } from "../../utils/navigationManager";
import FaceOffReelSlide from "./FaceOffReelSlide";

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
      window.requestAnimationFrame(() => {
        apply();
      });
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
  savedIds?: Set<string>;
  feedLabel?: string;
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
  savedIds: externalSavedIds,
  feedLabel,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  onClose,
  onSelectUser,
  onBattleMutated,
  onRematch,
  onViewRankings,
}: FaceOffVerticalFeedViewerProps) {
  const isAdmin = isVerificationAdminEmail(currentUserEmail);

  const [fetchedInitialBattle, setFetchedInitialBattle] = useState<FaceOffBattle | null>(null);
  const [fetchingInitial, setFetchingInitial] = useState<boolean>(false);
  const [initialFetchError, setInitialFetchError] = useState<string | null>(null);
  const [retryInitialNonce, setRetryInitialNonce] = useState<number>(0);

  const [internalSavedIds, setInternalSavedIds] = useState<Set<string>>(new Set());

  const hasInitialInList = useMemo(
    () => Boolean(initialBattleId && battles.some((b) => b.id === initialBattleId)),
    [battles, initialBattleId]
  );

  // If initialBattleId isn't present in the passed list (e.g. deep link, DM card, notification),
  // fetch it directly so the Reels viewer never opens the wrong challenge or fails silently.
  useEffect(() => {
    if (!initialBattleId || hasInitialInList) {
      setFetchingInitial(false);
      setInitialFetchError(null);
      return;
    }

    let cancelled = false;
    setFetchingInitial(true);
    setInitialFetchError(null);

    void fetchFaceOffBattleDetail(initialBattleId, currentUserId, isAdmin)
      .then((res) => {
        if (cancelled) return;
        setFetchedInitialBattle(res.battle);
        setFetchingInitial(false);
      })
      .catch((err: any) => {
        if (cancelled) return;
        setInitialFetchError(err?.message || "Challenge could not be loaded.");
        setFetchingInitial(false);
      });

    return () => {
      cancelled = true;
    };
  }, [initialBattleId, hasInitialInList, currentUserId, isAdmin, retryInitialNonce]);

  // Subscribe to saved IDs only when parent did not supply savedIds
  useEffect(() => {
    if (externalSavedIds || !currentUserId) return;
    const unsub = subscribeSavedFaceOffChallenges(currentUserId, {
      onData: ({ savedIds }) => {
        setInternalSavedIds(savedIds);
      },
    });
    return () => unsub();
  }, [externalSavedIds, currentUserId]);

  const effectiveSavedIds = externalSavedIds ?? internalSavedIds;

  const resolvedBattles = useMemo(() => {
    const out: FaceOffBattle[] = [];
    const seen = new Set<string>();
    if (fetchedInitialBattle && fetchedInitialBattle.id === initialBattleId && !hasInitialInList) {
      seen.add(fetchedInitialBattle.id);
      out.push(fetchedInitialBattle);
    }
    for (const b of battles) {
      if (!b || !b.id || seen.has(b.id)) continue;
      seen.add(b.id);
      out.push(b);
    }
    return out;
  }, [battles, fetchedInitialBattle, initialBattleId, hasInitialInList]);

  const targetBattleIndex = useMemo(() => {
    if (!initialBattleId) return 0;
    const idx = resolvedBattles.findIndex((b) => b.id === initialBattleId);
    return idx;
  }, [resolvedBattles, initialBattleId]);

  const initialIndex = targetBattleIndex >= 0 ? targetBattleIndex : 0;

  const [activeIndex, setActiveIndex] = useState<number>(initialIndex);
  const [isMuted, setIsMuted] = useState<boolean>(true);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const didInitialScrollRef = useRef<string | null>(null);
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;

  useBackHandler(true, onClose);

  // Reset initial scroll latch when target challenge changes
  useEffect(() => {
    didInitialScrollRef.current = null;
  }, [initialBattleId]);

  // Lock background document scroll while full-screen viewer is open
  useEffect(() => {
    if (typeof document === "undefined") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  const stepToIndex = useCallback(
    (nextIdx: number) => {
      const container = scrollContainerRef.current;
      if (!container || resolvedBattles.length === 0) return;
      const clamped = Math.max(0, Math.min(resolvedBattles.length - 1, nextIdx));
      const slideEl = itemRefs.current.get(clamped);
      const targetTop = slideEl ? slideEl.offsetTop : clamped * container.clientHeight;
      container.scrollTo({
        top: targetTop,
        behavior: "smooth",
      });
      setActiveIndex(clamped);
    },
    [resolvedBattles.length]
  );

  // Keyboard navigation: Escape closes, Up/Down steps smoothly between Reels
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      if (isEditable) return;

      if (e.key === "Escape") {
        onClose();
      } else if (e.key === "ArrowDown" || e.key === "PageDown") {
        e.preventDefault();
        stepToIndex(activeIndex + 1);
      } else if (e.key === "ArrowUp" || e.key === "PageUp") {
        e.preventDefault();
        stepToIndex(activeIndex - 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, stepToIndex, activeIndex]);

  // Align viewport reliably to the tapped challenge index on open
  useLayoutEffect(() => {
    if (targetBattleIndex < 0) return;
    if (didInitialScrollRef.current === initialBattleId) return;
    const container = scrollContainerRef.current;
    const targetEl = itemRefs.current.get(targetBattleIndex);
    if (!container || !targetEl) return;

    const align = () => {
      const top = targetEl.offsetTop;
      if (container.clientHeight <= 0) return false;
      container.scrollTop = targetBattleIndex > 0 ? top : 0;
      setActiveIndex(targetBattleIndex);
      return true;
    };

    if (align()) {
      didInitialScrollRef.current = initialBattleId;
    } else if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      const raf = window.requestAnimationFrame(() => {
        if (align()) {
          didInitialScrollRef.current = initialBattleId;
        }
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [initialBattleId, targetBattleIndex, resolvedBattles.length]);

  // Track active slide via IntersectionObserver
  useEffect(() => {
    const root = scrollContainerRef.current;
    if (!root || typeof IntersectionObserver === "undefined" || resolvedBattles.length === 0) return;

    const ratios = new Map<number, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const rawIdx = (entry.target as HTMLElement).dataset.feedIndex;
          const idx = rawIdx !== undefined ? Number(rawIdx) : NaN;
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
        if (bestIdx >= 0 && bestRatio >= 0.45) {
          setActiveIndex((prev) => (prev === bestIdx ? prev : bestIdx));
        }
      },
      {
        root,
        threshold: [0.25, 0.5, 0.75, 0.9],
      }
    );

    itemRefs.current.forEach((el) => {
      observer.observe(el);
    });

    return () => observer.disconnect();
  }, [resolvedBattles.length]);

  // Scroll fallback sync (in case rapid wheel/drag skips observer tick)
  const handleScrollSync = useCallback(() => {
    const root = scrollContainerRef.current;
    if (!root || root.clientHeight <= 0 || resolvedBattles.length === 0) return;
    const approx = Math.round(root.scrollTop / root.clientHeight);
    const clamped = Math.max(0, Math.min(resolvedBattles.length - 1, approx));
    if (clamped !== activeIndex && Math.abs(root.scrollTop - clamped * root.clientHeight) < root.clientHeight * 0.25) {
      setActiveIndex(clamped);
    }
  }, [activeIndex, resolvedBattles.length]);

  // Progressive pagination trigger
  useEffect(() => {
    if (!hasMore || loadingMore) return;
    if (activeIndex >= Math.max(0, resolvedBattles.length - 3)) {
      onLoadMoreRef.current?.();
    }
  }, [activeIndex, resolvedBattles.length, hasMore, loadingMore]);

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
      { root, rootMargin: "320px 0px" }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, loadingMore, resolvedBattles.length]);

  const handleBattleMutatedInternal = useCallback(
    (updated: FaceOffBattle) => {
      if (fetchedInitialBattle && updated.id === fetchedInitialBattle.id) {
        setFetchedInitialBattle(updated);
      }
      onBattleMutated?.(updated);
    },
    [fetchedInitialBattle, onBattleMutated]
  );

  const activeBattle = resolvedBattles[activeIndex] || resolvedBattles[0] || null;
  const isWaitingForInitial = Boolean(initialBattleId && !hasInitialInList && fetchingInitial && resolvedBattles.length === 0);

  const viewerContent = (
    <div
      className="fixed inset-0 z-[55] bg-[#07090E] text-white font-sans antialiased flex items-center justify-center select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Challenges Reels Viewer"
    >
      {/* Subtle Desktop Ambient Depth Backdrop */}
      <div
        aria-hidden="true"
        className="hidden md:block pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_42%,rgba(22,58,99,0.22),rgba(7,9,14,0.98)_70%)]"
      />

      {/* Desktop Side Back Button for Effortless Pointer Exit */}
      <button
        type="button"
        onClick={onClose}
        aria-label="Close Reels viewer"
        className="hidden md:inline-flex fixed top-5 left-5 z-20 min-h-[44px] px-3.5 rounded-full bg-white/[0.08] hover:bg-white/[0.15] border border-white/[0.12] text-white/95 text-[13px] font-medium items-center gap-2 backdrop-blur-md transition-colors cursor-pointer"
      >
        <ArrowLeft className="w-4 h-4" strokeWidth={2} />
        <span>Back</span>
      </button>

      {/* Main Centered Reels Frame (Full-Bleed on Mobile, Refined 9:16 Stage on Desktop/Tablet) */}
      <div className="relative w-full h-[100dvh] md:h-[min(91dvh,860px)] md:w-[min(450px,calc(91dvh*0.5625))] md:max-w-[460px] md:rounded-[28px] overflow-hidden bg-[#0A0D13] md:ring-1 md:ring-white/[0.12] md:shadow-[0_32px_90px_-18px_rgba(0,0,0,0.9)] flex flex-col">
        {/* Minimal Floating Header */}
        <header
          className="pointer-events-none absolute inset-x-0 top-0 z-20 px-3 sm:px-3.5 pb-6 bg-gradient-to-b from-black/65 via-black/22 to-transparent flex items-center justify-between gap-2"
          style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 10px)" }}
        >
          <button
            type="button"
            onClick={onClose}
            className="pointer-events-auto min-h-[44px] min-w-[44px] rounded-full hover:bg-white/10 flex items-center justify-center text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.7)] active:scale-90 transition-all cursor-pointer shrink-0"
            aria-label="Back"
          >
            <ArrowLeft className="w-[22px] h-[22px]" strokeWidth={2.1} />
          </button>

          <p className="min-w-0 flex-1 text-center text-[15px] font-semibold text-white tracking-[-0.015em] truncate drop-shadow-[0_2px_8px_rgba(0,0,0,0.75)] px-2">
            {feedLabel || "Challenges"}
          </p>

          {onViewRankings ? (
            <button
              type="button"
              onClick={onViewRankings}
              className="pointer-events-auto min-h-[44px] min-w-[44px] rounded-full hover:bg-white/10 flex items-center justify-center text-white/95 hover:text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.7)] active:scale-90 transition-all cursor-pointer shrink-0"
              aria-label="View Rankings"
              title="Rankings"
            >
              <Trophy className="w-[19px] h-[19px]" strokeWidth={2} />
            </button>
          ) : (
            <div className="w-[44px] shrink-0" aria-hidden="true" />
          )}
        </header>

        {/* Loading State */}
        {isWaitingForInitial ? (
          <div className="relative flex-1 bg-[#0D1118] flex flex-col justify-end p-4 pb-8">
            <div className="absolute inset-0 bg-gradient-to-b from-[#131A26] via-[#0D1118] to-[#080B10] animate-pulse" />
            <div className="relative z-10 flex items-end justify-between gap-4">
              <div className="flex-1 space-y-2.5">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-full bg-white/15 animate-pulse" />
                  <div className="w-28 h-3.5 rounded bg-white/15 animate-pulse" />
                </div>
                <div className="w-48 h-4 rounded bg-white/15 animate-pulse" />
                <div className="w-60 h-3 rounded bg-white/10 animate-pulse" />
              </div>
              <div className="flex flex-col items-center gap-4">
                <div className="w-10 h-10 rounded-full bg-white/15 animate-pulse" />
                <div className="w-10 h-10 rounded-full bg-white/15 animate-pulse" />
                <div className="w-10 h-10 rounded-full bg-white/15 animate-pulse" />
              </div>
            </div>
          </div>
        ) : initialFetchError && resolvedBattles.length === 0 ? (
          /* Error State */
          <div className="flex-1 flex flex-col items-center justify-center px-6 text-center gap-3.5 bg-[#0A0D13]">
            <div className="w-12 h-12 rounded-full bg-white/[0.08] border border-white/[0.12] flex items-center justify-center text-[#F87171]">
              <AlertCircle className="w-6 h-6" />
            </div>
            <div className="space-y-1 max-w-xs">
              <h3 className="text-[15.5px] font-semibold text-white">Could not open challenge</h3>
              <p className="text-[13px] text-white/70 leading-relaxed">{initialFetchError}</p>
            </div>
            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setRetryInitialNonce((n) => n + 1)}
                className="min-h-[44px] px-5 rounded-xl bg-white text-[#111827] text-[13px] font-semibold inline-flex items-center gap-2 hover:bg-white/90 transition-colors cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Retry</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-4 rounded-xl bg-white/[0.1] hover:bg-white/[0.16] text-white text-[13px] font-semibold transition-colors cursor-pointer"
              >
                Back
              </button>
            </div>
          </div>
        ) : resolvedBattles.length === 0 ? (
          /* Empty State */
          <div className="flex-1 flex flex-col items-center justify-center px-6 text-center gap-3.5 bg-[#0A0D13]">
            <div className="w-12 h-12 rounded-full bg-white/[0.08] border border-white/[0.12] flex items-center justify-center text-white/85">
              <Swords className="w-5 h-5" />
            </div>
            <div className="space-y-1 max-w-xs">
              <h3 className="text-[15.5px] font-semibold text-white">No challenges available</h3>
              <p className="text-[13px] text-white/70 leading-relaxed">
                This challenge may have been removed or is no longer public.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-5 rounded-xl bg-white text-[#111827] text-[13px] font-semibold hover:bg-white/90 transition-colors cursor-pointer"
            >
              Go back
            </button>
          </div>
        ) : (
          /* Vertical Snap Reels Scroll Container */
          <div
            ref={scrollContainerRef}
            onScroll={handleScrollSync}
            className="relative flex-1 h-full w-full overflow-y-auto overscroll-y-contain snap-y snap-mandatory [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {resolvedBattles.map((battle, idx) => {
              const isNearViewport = Math.abs(idx - activeIndex) <= 1;
              const shouldMount = Math.abs(idx - activeIndex) <= 2;
              const isActivePost = idx === activeIndex;

              return (
                <div
                  key={battle.id}
                  data-feed-index={idx}
                  data-reel-battle-id={battle.id}
                  ref={(el) => {
                    if (el) {
                      itemRefs.current.set(idx, el);
                    } else {
                      itemRefs.current.delete(idx);
                    }
                  }}
                  className="relative h-full w-full shrink-0 snap-start snap-always overflow-hidden bg-[#0A0D13]"
                >
                  {shouldMount ? (
                    <FaceOffReelSlide
                      battle={battle}
                      currentUserId={currentUserId}
                      currentUserEmail={currentUserEmail}
                      currentUserProfile={currentUserProfile}
                      isNearViewport={isNearViewport}
                      isActivePost={isActivePost}
                      isMuted={isMuted}
                      isSavedFromParent={effectiveSavedIds.has(battle.id)}
                      initialOpenComments={initialOpenComments && battle.id === initialBattleId}
                      onInitialOpenCommentsConsumed={onInitialOpenCommentsConsumed}
                      onToggleMute={() => setIsMuted((prev) => !prev)}
                      onCloseViewer={onClose}
                      onSelectUser={onSelectUser}
                      onBattleMutated={handleBattleMutatedInternal}
                      onRematch={onRematch}
                      onViewRankings={onViewRankings}
                    />
                  ) : (
                    <div className="w-full h-full bg-[#0A0D13]" aria-hidden="true" />
                  )}
                </div>
              );
            })}

            {/* Non-snapping Pagination Trigger & Subtle Loading Footer */}
            {hasMore && (
              <div
                ref={sentinelRef}
                className="w-full py-3 flex justify-center items-center bg-[#07090E]"
              >
                {loadingMore && (
                  <div className="inline-flex items-center gap-2 text-[12px] font-medium text-white/75">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Loading more challenges...</span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Desktop Previous / Next Reels Steppers */}
      {resolvedBattles.length > 1 && (
        <div className="hidden md:flex flex-col gap-2.5 ml-4 z-20">
          <button
            type="button"
            disabled={activeIndex <= 0}
            onClick={() => stepToIndex(activeIndex - 1)}
            aria-label="Previous challenge"
            className="w-11 h-11 rounded-full bg-white/[0.1] hover:bg-white/[0.18] disabled:opacity-30 disabled:pointer-events-none border border-white/[0.12] flex items-center justify-center text-white backdrop-blur-md transition-all cursor-pointer"
          >
            <ChevronUp className="w-5 h-5" />
          </button>
          <button
            type="button"
            disabled={activeIndex >= resolvedBattles.length - 1}
            onClick={() => stepToIndex(activeIndex + 1)}
            aria-label="Next challenge"
            className="w-11 h-11 rounded-full bg-white/[0.1] hover:bg-white/[0.18] disabled:opacity-30 disabled:pointer-events-none border border-white/[0.12] flex items-center justify-center text-white backdrop-blur-md transition-all cursor-pointer"
          >
            <ChevronDown className="w-5 h-5" />
          </button>
        </div>
      )}
    </div>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(viewerContent, document.body);
  }
  return viewerContent;
}
