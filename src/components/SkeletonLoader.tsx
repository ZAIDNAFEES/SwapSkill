import React, { useState, useEffect } from "react";
import { motion } from "motion/react";
import logoImg from "../assets/logo.jpg";

interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className = "" }: SkeletonProps) {
  return (
    <div className={`skeleton-shimmer rounded-xl ${className}`} />
  );
}

/**
 * Compact, static SwapSkill-branded shell for full-screen lazy-chunk boundaries
 * (Onboarding, AuthScreen, ProfileSetup) — never re-runs SplashScreen timers.
 */
export function BrandedLoaderShell({ label }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center min-h-[100dvh] w-full bg-[#F7F9FC] text-[#15202E] select-none font-sans animate-fade-in-shimmer">
      <div className="flex flex-col items-center text-center px-6">
        <div className="w-14 h-14 bg-[#1B4370] border border-[#1B4370] rounded-[18px] p-1 flex items-center justify-center shadow-[0_8px_20px_-8px_rgba(27,67,112,0.2)] overflow-hidden">
          <img
            src={logoImg}
            alt="SwapSkill"
            className="w-full h-full object-cover rounded-[14px]"
            referrerPolicy="no-referrer"
          />
        </div>
        <span className="mt-3.5 text-[18px] font-display font-bold tracking-[-0.024em] text-[#15202E]">
          SwapSkill
        </span>
        {label && (
          <span className="mt-1 text-[12px] font-medium text-[#526275]">
            {label}
          </span>
        )}
        <div className="mt-4 w-20 h-[2px] rounded-full bg-[#EBF1F8] overflow-hidden">
          <motion.div
            initial={{ x: "-100%" }}
            animate={{ x: "220%" }}
            transition={{ duration: 1.15, repeat: Infinity, ease: "easeInOut" }}
            className="w-1/2 h-full rounded-full bg-[#1B4370]"
          />
        </div>
      </div>
    </div>
  );
}

export type SkeletonVariant =
  | "feed"
  | "profile"
  | "messages"
  | "sessions"
  | "search"
  | "image"
  | "notifications"
  | "swap"
  | "followers"
  | "comments"
  | "chat-messages"
  | "faceoff"
  | "settings";

/**
 * LoadingTransition renders a subtle layout-matched skeleton immediately when data is
 * genuinely not loaded yet (avoiding a 200ms blank flash), with a smooth fade-in transition.
 */
export function LoadingTransition({
  isLoading,
  type,
  count = 1,
  children,
  delayMs = 0,
}: {
  isLoading: boolean;
  type: SkeletonVariant;
  count?: number;
  children: React.ReactNode;
  delayMs?: number;
}) {
  const [showSkeleton, setShowSkeleton] = useState(isLoading && delayMs === 0);

  useEffect(() => {
    if (!isLoading) {
      setShowSkeleton(false);
      return;
    }
    if (delayMs <= 0) {
      setShowSkeleton(true);
      return;
    }
    setShowSkeleton(false);
    const timer = setTimeout(() => {
      setShowSkeleton(true);
    }, delayMs);
    return () => clearTimeout(timer);
  }, [isLoading, delayMs]);

  if (isLoading) {
    if (!showSkeleton) {
      return <div className="w-full min-h-full bg-[#F7F9FC]" />;
    }
    return (
      <div className="w-full h-full">
        <SkeletonLoader type={type} count={count} />
      </div>
    );
  }

  return (
    <div className="w-full min-h-full flex flex-col">
      {children}
    </div>
  );
}

export default function SkeletonLoader({
  type = "feed",
  count = 4,
}: {
  type?: SkeletonVariant;
  count?: number;
}) {
  const items = Array.from({ length: count });

  if (type === "profile") {
    return (
      <div className="min-h-full bg-[#F7F9FC] pb-24 w-full animate-fade-in-shimmer">
        {/* Cover Banner matching ProfileView */}
        <div className="w-full h-36 sm:h-44 bg-[#EBF1F8] relative overflow-hidden">
          <Skeleton className="w-full h-full rounded-none" />
        </div>

        {/* Overlapping Main Identity Card matching ProfileView (-mt-8 sm:-mt-10 md:max-w-4xl) */}
        <div className="px-4 sm:px-6 -mt-8 sm:-mt-10 relative z-10 flex flex-col gap-4 md:max-w-4xl md:mx-auto w-full">
          <div className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl px-5 pb-6 pt-0 sm:px-6 flex flex-col items-center text-center shadow-[0_1px_3px_rgba(27,67,112,0.03)]">
            <div className="-mt-12 sm:-mt-14 w-24 h-24 sm:w-28 sm:h-28 rounded-full border-4 border-[#FFFFFF] bg-[#EBF1F8] overflow-hidden">
              <Skeleton className="w-full h-full rounded-full" />
            </div>

            <div className="mt-3 flex flex-col items-center gap-2 w-full">
              <Skeleton className="h-5 w-40 rounded-lg" />
              <Skeleton className="h-3.5 w-24 rounded-md" />
              <Skeleton className="h-3 w-48 rounded-md mt-0.5" />
            </div>

            {/* Stats Bar */}
            <div className="mt-4 pt-4 border-t border-[#E2E8F0] w-full max-w-md grid grid-cols-3 gap-3">
              {[0, 1, 2].map((stat) => (
                <div key={stat} className="flex flex-col items-center gap-1.5">
                  <Skeleton className="h-4 w-8 rounded-md" />
                  <Skeleton className="h-2.5 w-14 rounded" />
                </div>
              ))}
            </div>

            {/* Action Buttons */}
            <div className="mt-4 flex gap-2.5 w-full max-w-xs">
              <Skeleton className="h-10 flex-1 rounded-xl" />
              <Skeleton className="h-10 flex-1 rounded-xl" />
            </div>
          </div>

          {/* Teach & Learn Skill Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {[0, 1].map((panel) => (
              <div
                key={panel}
                className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl p-4 sm:p-5 flex flex-col gap-3 shadow-[0_1px_2px_rgba(27,67,112,0.03)]"
              >
                <div className="flex items-center justify-between">
                  <Skeleton className="h-4 w-28 rounded-md" />
                  <Skeleton className="h-3.5 w-12 rounded" />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Skeleton className="h-7 w-24 rounded-lg" />
                  <Skeleton className="h-7 w-28 rounded-lg" />
                  <Skeleton className="h-7 w-20 rounded-lg" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (type === "messages") {
    return (
      <div className="flex flex-col w-full bg-[#F7F9FC] animate-fade-in-shimmer">
        <div className="rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] divide-y divide-[#E2E8F0] overflow-hidden shadow-[0_1px_2px_rgba(27,67,112,0.03)]">
          {items.map((_, i) => (
            <div key={i} className="px-3.5 py-3 flex items-center gap-3 w-full">
              <Skeleton className="w-11 h-11 rounded-full shrink-0" />
              <div className="flex flex-col gap-1.5 flex-1 min-w-0">
                <div className="flex justify-between items-center gap-2">
                  <Skeleton className="h-3.5 w-28 rounded" />
                  <Skeleton className="h-2.5 w-10 rounded shrink-0" />
                </div>
                <Skeleton className="h-3 w-3/4 rounded" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (type === "chat-messages") {
    return (
      <div className="flex flex-col p-4 gap-3.5 animate-fade-in-shimmer w-full">
        {items.map((_, i) => {
          const isSelf = i % 2 === 1;
          return (
            <div
              key={i}
              className={`flex items-end gap-2 max-w-[75%] ${
                isSelf ? "self-end flex-row-reverse" : "self-start"
              }`}
            >
              {!isSelf && <Skeleton className="w-7 h-7 rounded-full shrink-0" />}
              <div className="flex flex-col gap-1">
                <Skeleton
                  className={`h-9 rounded-2xl ${
                    isSelf
                      ? "w-44 sm:w-52 rounded-br-sm"
                      : "w-52 sm:w-60 rounded-bl-sm"
                  }`}
                />
                <Skeleton className={`h-2 w-10 rounded ${isSelf ? "self-end" : "self-start"}`} />
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  if (type === "sessions") {
    return (
      <div className="flex flex-col p-4 sm:p-6 gap-4 animate-fade-in-shimmer max-w-5xl mx-auto w-full">
        <div className="flex items-center justify-between gap-3">
          <Skeleton className="h-7 w-36 rounded-lg" />
          <Skeleton className="h-9 w-28 rounded-xl" />
        </div>
        <div className="grid grid-cols-3 gap-2 p-1 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] max-w-md">
          <Skeleton className="h-8 rounded-lg" />
          <Skeleton className="h-8 rounded-lg" />
          <Skeleton className="h-8 rounded-lg" />
        </div>
        {items.map((_, i) => (
          <div
            key={i}
            className="p-5 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] shadow-[0_1px_3px_rgba(27,67,112,0.03)] flex flex-col gap-3.5"
          >
            <div className="flex justify-between items-center gap-3">
              <div className="flex gap-2">
                <Skeleton className="h-5 w-20 rounded-lg" />
                <Skeleton className="h-5 w-16 rounded-lg" />
              </div>
              <Skeleton className="h-4 w-16 rounded-md" />
            </div>

            <div className="flex gap-3 items-center">
              <Skeleton className="w-10 h-10 rounded-full shrink-0" />
              <div className="flex-1 flex flex-col gap-1.5 min-w-0">
                <Skeleton className="h-4 w-44 rounded" />
                <Skeleton className="h-3 w-28 rounded" />
              </div>
            </div>

            <div className="border-t border-[#E2E8F0] pt-3 flex justify-between items-center">
              <Skeleton className="h-3.5 w-32 rounded" />
              <Skeleton className="h-8 w-24 rounded-xl" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (type === "search") {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 animate-fade-in-shimmer max-w-6xl mx-auto w-full">
        {items.map((_, i) => (
          <div
            key={i}
            className="p-4 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] shadow-[0_1px_3px_rgba(27,67,112,0.03)] flex flex-col gap-3.5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Skeleton className="w-11 h-11 rounded-full shrink-0" />
                <div className="flex flex-col gap-1.5">
                  <Skeleton className="h-4 w-28 rounded" />
                  <Skeleton className="h-3 w-20 rounded" />
                </div>
              </div>
              <Skeleton className="h-8 w-20 rounded-xl shrink-0" />
            </div>
            <div className="flex items-center gap-2 pt-2 border-t border-[#E2E8F0]">
              <Skeleton className="h-6 w-20 rounded-lg" />
              <Skeleton className="h-6 w-24 rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (type === "faceoff") {
    return (
      <div className="space-y-4 animate-fade-in-shimmer w-full">
        {/* Section Switcher Bar */}
        <div className="flex items-center gap-2">
          <Skeleton className="h-9 w-24 rounded-xl" />
          <Skeleton className="h-9 w-24 rounded-xl" />
          <Skeleton className="h-9 w-24 rounded-xl" />
          <Skeleton className="h-9 w-24 rounded-xl" />
        </div>

        {/* Featured 2-Competitor Duel Card */}
        <div className="p-5 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] shadow-[0_1px_3px_rgba(27,67,112,0.03)] flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="h-4 w-36 rounded-md" />
            <Skeleton className="h-5 w-20 rounded-lg" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Skeleton className="h-36 rounded-xl" />
            <Skeleton className="h-36 rounded-xl" />
          </div>
          <div className="flex items-center justify-between pt-2 border-t border-[#E2E8F0]">
            <Skeleton className="h-3.5 w-28 rounded" />
            <Skeleton className="h-8 w-24 rounded-xl" />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {[0, 1].map((card) => (
            <div
              key={card}
              className="p-4 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] shadow-[0_1px_3px_rgba(27,67,112,0.03)] flex flex-col gap-3"
            >
              <div className="flex items-center justify-between">
                <Skeleton className="h-4 w-32 rounded" />
                <Skeleton className="h-4 w-16 rounded" />
              </div>
              <Skeleton className="h-24 w-full rounded-xl" />
              <div className="flex items-center justify-between">
                <Skeleton className="h-3 w-20 rounded" />
                <Skeleton className="h-7 w-20 rounded-lg" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (type === "settings") {
    return (
      <div className="min-h-full bg-[#F7F9FC] w-full animate-fade-in-shimmer">
        {/* Top Bar */}
        <div className="px-4 h-14 bg-[#F7F9FC] border-b border-[#E2E8F0] flex items-center justify-between">
          <Skeleton className="h-5 w-20 rounded-md" />
          <Skeleton className="h-5 w-12 rounded-md" />
        </div>

        <div className="flex flex-col gap-5 px-4 pt-4 pb-20 max-w-xl mx-auto w-full">
          {/* Profile Summary Card */}
          <div className="p-4 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] flex items-center gap-4">
            <Skeleton className="w-14 h-14 rounded-full shrink-0" />
            <div className="flex-1 flex flex-col gap-2">
              <Skeleton className="h-4 w-36 rounded" />
              <Skeleton className="h-3 w-44 rounded" />
            </div>
          </div>

          {/* Grouped Rows */}
          {[0, 1].map((group) => (
            <div key={group} className="flex flex-col gap-2">
              <Skeleton className="h-3 w-24 rounded ml-1" />
              <div className="rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] divide-y divide-[#E2E8F0] overflow-hidden">
                {[0, 1, 2].map((row) => (
                  <div key={row} className="px-4 py-3.5 flex items-center gap-3.5">
                    <Skeleton className="w-8 h-8 rounded-xl shrink-0" />
                    <div className="flex-1 flex flex-col gap-1.5">
                      <Skeleton className="h-3.5 w-32 rounded" />
                      <Skeleton className="h-2.5 w-44 rounded" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (type === "notifications") {
    return (
      <div className="mx-4 sm:mx-5 mt-4 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] divide-y divide-[#E2E8F0] overflow-hidden animate-fade-in-shimmer shadow-[0_1px_4px_rgba(27,67,112,0.035)]">
        {items.map((_, i) => (
          <div key={i} className="px-4 py-3.5 flex gap-3.5 items-start">
            <Skeleton className="w-11 h-11 rounded-full shrink-0" />
            <div className="flex flex-col gap-2 flex-1 min-w-0 pt-0.5">
              <Skeleton className="h-3.5 w-[78%] rounded" />
              <Skeleton className="h-3 w-32 rounded" />
            </div>
            <div className="flex items-center gap-1.5 pt-0.5 shrink-0">
              <Skeleton className="h-3 w-7 rounded" />
              <Skeleton className="w-2 h-2 rounded-full" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (type === "swap") {
    return (
      <div className="p-5 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] shadow-[0_1px_3px_rgba(27,67,112,0.03)] flex flex-col gap-4 animate-fade-in-shimmer">
        <Skeleton className="h-5 w-40 rounded" />
        <Skeleton className="h-10 w-full rounded-xl" />
        <div className="grid grid-cols-2 gap-3">
          <Skeleton className="h-9 rounded-lg" />
          <Skeleton className="h-9 rounded-lg" />
        </div>
        <Skeleton className="h-20 w-full rounded-xl" />
        <Skeleton className="h-10 w-full rounded-xl mt-1" />
      </div>
    );
  }

  if (type === "followers") {
    return (
      <div className="flex flex-col gap-2.5 animate-fade-in-shimmer w-full">
        {items.map((_, i) => (
          <div
            key={i}
            className="p-3.5 bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <Skeleton className="w-11 h-11 rounded-full shrink-0" />
              <div className="flex-1 flex flex-col gap-1.5 min-w-0">
                <Skeleton className="h-3.5 w-28 rounded" />
                <Skeleton className="h-2.5 w-20 rounded" />
              </div>
            </div>
            <Skeleton className="h-8 w-20 rounded-xl shrink-0" />
          </div>
        ))}
      </div>
    );
  }

  if (type === "comments") {
    return (
      <div className="flex flex-col gap-3.5 animate-fade-in-shimmer">
        {items.map((_, i) => (
          <div key={i} className="flex items-start gap-3">
            <Skeleton className="w-7 h-7 rounded-full shrink-0" />
            <div className="flex-1 flex flex-col gap-1.5">
              <div className="flex gap-2 items-center">
                <Skeleton className="h-3 w-16 rounded" />
                <Skeleton className="h-2.5 w-10 rounded" />
              </div>
              <Skeleton className="h-3 w-full max-w-sm rounded" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (type === "image") {
    return (
      <div className="relative w-full h-full min-h-[180px] rounded-2xl overflow-hidden bg-[#EBF1F8]">
        <Skeleton className="absolute inset-0 w-full h-full rounded-2xl" />
      </div>
    );
  }

  // Default: Feed cards skeleton matching HomeView (Search bar + Skill Battle banner + lg:grid-cols-12 peer cards & right rail)
  return (
    <div className="flex flex-col px-4 sm:px-6 lg:px-8 pt-4 pb-8 gap-5 animate-fade-in-shimmer max-w-6xl mx-auto w-full">
      {/* Search Promo Bar */}
      <div className="h-11.5 px-4 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 flex-1">
          <Skeleton className="w-4 h-4 rounded-md shrink-0" />
          <Skeleton className="h-3.5 w-48 rounded" />
        </div>
        <Skeleton className="w-8 h-8 rounded-xl shrink-0" />
      </div>

      {/* Arena Entry Banner Placeholder */}
      <div className="h-16 px-4 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Skeleton className="w-10 h-10 rounded-xl shrink-0" />
          <div className="flex flex-col gap-1.5">
            <Skeleton className="h-3.5 w-32 rounded" />
            <Skeleton className="h-2.5 w-48 rounded hidden sm:block" />
          </div>
        </div>
        <Skeleton className="h-8 w-24 rounded-xl shrink-0" />
      </div>

      {/* Main Grid: 8 cols Suggested Peers + 4 cols Side Rail */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-8 flex flex-col gap-3.5">
          <div className="flex items-center justify-between">
            <Skeleton className="h-5 w-36 rounded-md" />
            <Skeleton className="h-4 w-16 rounded-md" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {items.map((_, i) => (
              <div
                key={i}
                className="bg-[#FFFFFF] p-4 rounded-2xl border border-[#E2E8F0] shadow-[0_1px_3px_rgba(27,67,112,0.03)] flex flex-col justify-between gap-3.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <Skeleton className="w-11 h-11 rounded-full shrink-0" />
                    <div className="flex flex-col gap-1.5">
                      <Skeleton className="h-4 w-28 rounded-md" />
                      <Skeleton className="h-3 w-20 rounded-md" />
                    </div>
                  </div>
                  <Skeleton className="h-8 w-20 rounded-xl shrink-0" />
                </div>

                <div className="flex flex-col gap-2">
                  <Skeleton className="h-3 w-full rounded" />
                  <Skeleton className="h-3 w-4/5 rounded" />
                </div>

                <div className="flex items-center gap-2 pt-2 border-t border-[#E2E8F0]">
                  <Skeleton className="h-6 w-20 rounded-lg" />
                  <Skeleton className="h-6 w-24 rounded-lg" />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right Side Rail on Desktop */}
        <div className="hidden lg:flex lg:col-span-4 flex-col gap-3.5">
          <div className="bg-[#FFFFFF] p-4 rounded-2xl border border-[#E2E8F0] flex flex-col gap-3">
            <Skeleton className="h-4 w-32 rounded" />
            <Skeleton className="h-14 w-full rounded-xl" />
            <Skeleton className="h-14 w-full rounded-xl" />
          </div>
        </div>
      </div>
    </div>
  );
}
