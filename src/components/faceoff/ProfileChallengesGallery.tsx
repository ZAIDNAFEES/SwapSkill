import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Bookmark, LayoutGrid, Plus, RefreshCw, Swords, Trophy } from "lucide-react";
import type { UserProfile } from "../../types";
import type { FaceOffBattle } from "../../types/faceOff";
import {
  isFaceOffVotingClosed,
  subscribeSavedFaceOffChallenges,
  subscribeUserProfileFaceOffChallenges,
} from "../../services/faceOffService";
import { UserAvatar } from "../UserAvatar";
import FaceOffVerticalFeedViewer, {
  captureScrollSnapshot,
  restoreScrollSnapshot,
  type ScrollSnapshot,
} from "./FaceOffVerticalFeedViewer";

export type ProfileChallengeSubTab = "uploaded" | "completed" | "saved";

interface ProfileChallengesGalleryProps {
  targetUserId: string;
  currentUserId: string;
  currentUserEmail?: string | null;
  currentUserProfile?: UserProfile | null;
  isMe: boolean;
  isActive?: boolean;
  onSelectUser?: (uid: string) => void;
  onCreateChallenge?: () => void;
  onCountChange?: (count: number) => void;
}

export default function ProfileChallengesGallery({
  targetUserId,
  currentUserId,
  currentUserEmail,
  currentUserProfile,
  isMe,
  isActive = true,
  onSelectUser,
  onCreateChallenge,
  onCountChange,
}: ProfileChallengesGalleryProps) {
  const [challenges, setChallenges] = useState<FaceOffBattle[]>([]);
  const [savedChallenges, setSavedChallenges] = useState<FaceOffBattle[]>([]);
  const [challengeTab, setChallengeTab] = useState<ProfileChallengeSubTab>("uploaded");
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [activeBattleId, setActiveBattleId] = useState<string | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const galleryRef = useRef<HTMLElement | null>(null);
  const savedScrollRef = useRef<ScrollSnapshot | null>(null);

  const openBattleFeed = useCallback((battleId: string) => {
    savedScrollRef.current = captureScrollSnapshot(galleryRef.current);
    setActiveBattleId(battleId);
  }, []);

  const closeBattleFeed = useCallback(() => {
    setActiveBattleId(null);
    restoreScrollSnapshot(savedScrollRef.current);
    savedScrollRef.current = null;
  }, []);

  useEffect(() => {
    setChallenges([]);
    setChallengeTab("uploaded");
    setLoading(Boolean(targetUserId));
    setErrorMsg(null);
    setActiveBattleId(null);
    setBrokenImages({});
  }, [targetUserId]);

  useEffect(() => {
    if (!targetUserId || !isActive) {
      return;
    }

    let cancelled = false;
    setErrorMsg(null);
    setChallenges((prev) => {
      if (prev.length === 0) setLoading(true);
      return prev;
    });

    const unsubscribe = subscribeUserProfileFaceOffChallenges(targetUserId, currentUserId, {
      onData: (items) => {
        if (cancelled) return;
        setChallenges(items);
        setLoading(false);
        setErrorMsg(null);
        onCountChange?.(items.length);
      },
      onError: (msg) => {
        if (cancelled) return;
        setLoading(false);
        setErrorMsg(msg || "Could not load challenges.");
      },
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [targetUserId, currentUserId, isActive, retryNonce, onCountChange]);

  useEffect(() => {
    if (!isMe || !currentUserId || !isActive) {
      setSavedChallenges([]);
      return;
    }
    const unsubSaved = subscribeSavedFaceOffChallenges(currentUserId, {
      onData: ({ battles }) => {
        setSavedChallenges(battles);
      },
    });
    return () => unsubSaved();
  }, [isMe, currentUserId, isActive]);

  const markBrokenImage = useCallback((key: string) => {
    setBrokenImages((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  }, []);

  const handleBattleMutated = useCallback(
    (updated: FaceOffBattle) => {
      const removed = ["cancelled", "declined", "expired"].includes(updated.status);
      setChallenges((prev) => {
        const next = removed
          ? prev.filter((item) => item.id !== updated.id)
          : prev.some((item) => item.id === updated.id)
          ? prev.map((item) => (item.id === updated.id ? updated : item))
          : prev;
        onCountChange?.(next.length);
        return next;
      });
      setSavedChallenges((prev) =>
        removed
          ? prev.filter((item) => item.id !== updated.id)
          : prev.some((item) => item.id === updated.id)
          ? prev.map((item) => (item.id === updated.id ? updated : item))
          : prev
      );
    },
    [onCountChange]
  );

  const uploadedChallenges = useMemo(
    () => challenges.filter((b) => b.status !== "completed"),
    [challenges]
  );

  const completedChallenges = useMemo(
    () => challenges.filter((b) => b.status === "completed"),
    [challenges]
  );

  const visibleChallenges =
    challengeTab === "uploaded"
      ? uploadedChallenges
      : challengeTab === "completed"
      ? completedChallenges
      : savedChallenges;

  const savedIds = useMemo(
    () => new Set(savedChallenges.map((b) => b.id)),
    [savedChallenges]
  );

  const activeBattle = useMemo(
    () =>
      activeBattleId
        ? challenges.find((b) => b.id === activeBattleId) ||
          savedChallenges.find((b) => b.id === activeBattleId) ||
          null
        : null,
    [activeBattleId, challenges, savedChallenges]
  );

  const renderChallengeTile = (battle: FaceOffBattle, index: number) => {
    const closed = isFaceOffVotingClosed(battle);
    const isLive = battle.status === "voting" && !closed;
    const isFinal = battle.status === "completed";
    const isOpen = battle.status === "open";
    const hasSplitEntries = Boolean(battle.opponentId || battle.thumbnailA || battle.thumbnailB);
    const creatorFirst = (battle.creatorName || "Creator").split(" ")[0];
    const opponentFirst = (battle.opponentName || "Challenger").split(" ")[0];
    const eager = index < 6;

    return (
      <button
        key={battle.id}
        type="button"
        onClick={() => openBattleFeed(battle.id)}
        aria-label={
          isOpen
            ? `Open challenge ${battle.challengeTitle}`
            : `Open ${battle.challengeTitle}: ${creatorFirst} vs ${opponentFirst}`
        }
        className="group relative aspect-square w-full overflow-hidden rounded-[10px] sm:rounded-xl bg-[#111827] shadow-[0_1px_4px_rgba(17,24,39,0.08)] hover:shadow-[0_10px_24px_-10px_rgba(17,24,39,0.3)] transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#163A63] cursor-pointer text-left"
      >
        {hasSplitEntries ? (
          <>
            {/* Side-by-side uploaded competitor thumbnails */}
            <div className="w-full h-full grid grid-cols-2 gap-px bg-black/35">
              <div className="relative w-full h-full bg-[#1C2331] overflow-hidden">
                {battle.thumbnailA && !brokenImages[`a-${battle.id}`] ? (
                  <img
                    src={battle.thumbnailA}
                    alt={`${battle.creatorName} submission`}
                    referrerPolicy="no-referrer"
                    loading={eager ? "eager" : "lazy"}
                    onError={() => markBrokenImage(`a-${battle.id}`)}
                    className="w-full h-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.04]"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center bg-[#F3F4F6]">
                    <UserAvatar
                      userId={battle.creatorId}
                      src={battle.creatorPhoto}
                      name={battle.creatorName}
                      className="w-8 h-8 sm:w-10 sm:h-10 border border-black/[0.08]"
                    />
                  </div>
                )}
              </div>

              <div className="relative w-full h-full bg-[#1C2331] overflow-hidden">
                {battle.thumbnailB && !brokenImages[`b-${battle.id}`] ? (
                  <img
                    src={battle.thumbnailB}
                    alt={`${battle.opponentName || "Challenger"} submission`}
                    referrerPolicy="no-referrer"
                    loading={eager ? "eager" : "lazy"}
                    onError={() => markBrokenImage(`b-${battle.id}`)}
                    className="w-full h-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.04]"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center bg-[#F3F4F6]">
                    <UserAvatar
                      userId={battle.opponentId}
                      src={battle.opponentPhoto}
                      name={battle.opponentName || "Challenger"}
                      className="w-8 h-8 sm:w-10 sm:h-10 border border-black/[0.08]"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Subtle Center VS Badge */}
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-[#111827]/86 backdrop-blur-md text-white ring-1 ring-white/30 text-[7.5px] sm:text-[8.5px] font-bold tracking-[0.06em] flex items-center justify-center shadow-[0_4px_12px_rgba(0,0,0,0.38)] transition-transform duration-200 group-hover:scale-105">
                VS
              </span>
            </div>
          </>
        ) : battle.referenceImageUrl && !brokenImages[`ref-${battle.id}`] ? (
          <img
            src={battle.referenceImageUrl}
            alt={battle.challengeTitle}
            referrerPolicy="no-referrer"
            loading={eager ? "eager" : "lazy"}
            onError={() => markBrokenImage(`ref-${battle.id}`)}
            className="w-full h-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.04]"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[#163A63] via-[#15253B] to-[#0F172A] flex flex-col items-center justify-center p-2.5 text-center">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-white/10 border border-white/15 flex items-center justify-center text-white mb-1.5">
              <Swords className="w-4 h-4" />
            </div>
            <span className="text-[10px] sm:text-[11px] font-medium text-white/80 truncate max-w-full">
              {battle.skillName}
            </span>
          </div>
        )}

        {/* Top-Right LIVE / FINAL / OPEN Indicator */}
        <div className="pointer-events-none absolute top-1.5 right-1.5 sm:top-2 sm:right-2 flex items-center">
          {isLive ? (
            <span className="px-1.5 py-[3px] rounded-md bg-black/68 backdrop-blur-md text-white text-[9px] sm:text-[10px] font-semibold tracking-[0.03em] leading-none">
              LIVE
            </span>
          ) : isFinal ? (
            <span className="px-1.5 py-[3px] rounded-md bg-black/68 backdrop-blur-md text-white text-[9px] sm:text-[10px] font-semibold tracking-[0.03em] leading-none inline-flex items-center gap-0.5">
              <Trophy className="w-2.5 h-2.5 shrink-0 hidden sm:block" strokeWidth={2.2} />
              <span>FINAL</span>
            </span>
          ) : isOpen ? (
            <span className="px-1.5 py-[3px] rounded-md bg-[#163A63]/88 backdrop-blur-md text-white text-[9px] sm:text-[10px] font-semibold tracking-[0.03em] leading-none">
              OPEN
            </span>
          ) : (
            <span className="px-1.5 py-[3px] rounded-md bg-black/60 backdrop-blur-md text-white/90 text-[9px] sm:text-[10px] font-medium tracking-[0.02em] leading-none">
              {battle.status === "judging" ? "JUDGING" : "ENDED"}
            </span>
          )}
        </div>

        {/* Measured Bottom Caption Scrim */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-11 sm:h-13 bg-gradient-to-t from-black/78 via-black/32 to-transparent"
        />
        <div className="pointer-events-none absolute inset-x-1.5 sm:inset-x-2 bottom-1.5 sm:bottom-2 flex items-end justify-between gap-1">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-[11px] font-semibold text-white truncate leading-tight">
              {hasSplitEntries ? `${creatorFirst} vs ${opponentFirst}` : battle.challengeTitle}
            </p>
            <p className="hidden sm:block text-[10px] text-white/75 truncate leading-tight mt-0.5">
              {battle.skillName}
            </p>
          </div>
          {(battle.commentsCount || 0) > 0 && (
            <span className="hidden sm:inline-flex text-[10px] font-medium text-white/85 tabular-nums shrink-0 leading-none">
              {battle.commentsCount}
            </span>
          )}
        </div>
      </button>
    );
  };

  return (
    <>
      <section
        ref={galleryRef}
        aria-label="Challenges Gallery"
        className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl p-4 sm:p-5 flex flex-col gap-3.5 shadow-xs font-sans antialiased"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-baseline gap-2 min-w-0">
            <h3 className="text-[15px] font-semibold tracking-[-0.015em] text-[#15202E]">
              Challenges
            </h3>
            {!loading && !errorMsg && challenges.length > 0 && (
              <span className="text-[12.5px] font-medium text-[#526275] tabular-nums">
                · {challenges.length}
              </span>
            )}
          </div>

          {isMe && onCreateChallenge && !loading && (
            <button
              type="button"
              onClick={onCreateChallenge}
              className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-[#163A63] hover:text-[#111827] transition-colors whitespace-nowrap shrink-0 cursor-pointer py-1 px-1.5 -mr-1.5 rounded-lg"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" strokeWidth={2.2} />
              <span>New</span>
            </button>
          )}
        </div>

        {/* Uploaded, Completed & Saved Segmented Tabs */}
        <div
          role="tablist"
          aria-label="Challenge status filter"
          className={`grid ${isMe ? "grid-cols-3" : "grid-cols-2"} gap-1 p-1 rounded-xl bg-[#F1F5F9] border border-[#E2E8F0]/80`}
        >
          <button
            type="button"
            role="tab"
            aria-selected={challengeTab === "uploaded"}
            onClick={() => setChallengeTab("uploaded")}
            className={`min-h-[38px] px-3 rounded-[9px] text-[12.5px] font-semibold transition-all duration-150 flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer ${
              challengeTab === "uploaded"
                ? "bg-[#FFFFFF] text-[#15202E] shadow-[0_1px_3px_rgba(15,23,42,0.08)]"
                : "text-[#526275] hover:text-[#15202E]"
            }`}
          >
            <span>Uploaded</span>
            {!loading && uploadedChallenges.length > 0 && (
              <span className="text-[11px] font-medium text-[#64748B] tabular-nums">
                {uploadedChallenges.length}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={challengeTab === "completed"}
            onClick={() => setChallengeTab("completed")}
            className={`min-h-[38px] px-3 rounded-[9px] text-[12.5px] font-semibold transition-all duration-150 flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer ${
              challengeTab === "completed"
                ? "bg-[#FFFFFF] text-[#15202E] shadow-[0_1px_3px_rgba(15,23,42,0.08)]"
                : "text-[#526275] hover:text-[#15202E]"
            }`}
          >
            <span>Completed</span>
            {!loading && completedChallenges.length > 0 && (
              <span className="text-[11px] font-medium text-[#64748B] tabular-nums">
                {completedChallenges.length}
              </span>
            )}
          </button>

          {isMe && (
            <button
              type="button"
              role="tab"
              aria-selected={challengeTab === "saved"}
              onClick={() => setChallengeTab("saved")}
              className={`min-h-[38px] px-3 rounded-[9px] text-[12.5px] font-semibold transition-all duration-150 flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer ${
                challengeTab === "saved"
                  ? "bg-[#FFFFFF] text-[#15202E] shadow-[0_1px_3px_rgba(15,23,42,0.08)]"
                  : "text-[#526275] hover:text-[#15202E]"
              }`}
            >
              <span>Saved</span>
              {savedChallenges.length > 0 && (
                <span className="text-[11px] font-medium text-[#64748B] tabular-nums">
                  {savedChallenges.length}
                </span>
              )}
            </button>
          )}
        </div>

        {loading && challenges.length === 0 ? (
          <div
            aria-label="Loading challenges"
            className="grid grid-cols-3 gap-1 sm:gap-1.5"
          >
            {Array.from({ length: 6 }).map((_, idx) => (
              <div
                key={`challenge-skeleton-${idx}`}
                className="aspect-square w-full rounded-[10px] sm:rounded-xl bg-[#EDF2F7] overflow-hidden relative"
              >
                <div className="w-full h-full bg-gradient-to-br from-[#EDF2F7] via-[#F7FAFC] to-[#E5ECF4]" />
              </div>
            ))}
          </div>
        ) : errorMsg && challenges.length === 0 ? (
          <div className="py-7 px-4 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] flex flex-col items-center text-center gap-2.5">
            <div className="w-10 h-10 rounded-full bg-[#FBF3F2] border border-[#EED6D5] text-[#B43C3A] flex items-center justify-center">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div className="space-y-1 max-w-xs">
              <h4 className="text-[13.5px] font-semibold text-[#15202E]">
                Could not load challenges
              </h4>
              <p className="text-[12px] text-[#526275] leading-relaxed">
                {errorMsg}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                setLoading(true);
                setRetryNonce((n) => n + 1);
              }}
              className="mt-1 inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-[#163A63] hover:bg-[#111827] text-white text-[12.5px] font-semibold transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
          </div>
        ) : challenges.length === 0 && savedChallenges.length === 0 ? (
          <div className="py-9 px-4 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] flex flex-col items-center text-center gap-2">
            <div className="w-10 h-10 rounded-full bg-[#EEF3FA] border border-[#D8E3F0] text-[#163A63] flex items-center justify-center">
              <LayoutGrid className="w-4.5 h-4.5" strokeWidth={1.9} />
            </div>
            <div className="space-y-1 max-w-xs">
              <h4 className="text-[13.5px] font-semibold text-[#15202E]">
                No challenges yet
              </h4>
              <p className="text-[12px] text-[#526275] leading-relaxed">
                {isMe
                  ? "Face-Off battles you create or upload entries to will appear here."
                  : "Public Face-Off challenges from this creator will appear here."}
              </p>
            </div>
            {isMe && onCreateChallenge && (
              <button
                type="button"
                onClick={onCreateChallenge}
                className="mt-1.5 inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-[#163A63] hover:bg-[#111827] text-white text-[12.5px] font-semibold transition-colors cursor-pointer"
              >
                <Swords className="w-3.5 h-3.5" />
                <span>Start a Challenge</span>
              </button>
            )}
          </div>
        ) : visibleChallenges.length === 0 ? (
          <div className="py-9 px-4 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] flex flex-col items-center text-center gap-2">
            <div className="w-10 h-10 rounded-full bg-[#EEF3FA] border border-[#D8E3F0] text-[#163A63] flex items-center justify-center">
              {challengeTab === "completed" ? (
                <Trophy className="w-4.5 h-4.5" strokeWidth={1.9} />
              ) : challengeTab === "saved" ? (
                <Bookmark className="w-4.5 h-4.5" strokeWidth={1.9} />
              ) : (
                <LayoutGrid className="w-4.5 h-4.5" strokeWidth={1.9} />
              )}
            </div>
            <div className="space-y-1 max-w-xs">
              <h4 className="text-[13.5px] font-semibold text-[#15202E]">
                {challengeTab === "uploaded"
                  ? "No active uploaded challenges"
                  : challengeTab === "completed"
                  ? "No completed challenges yet"
                  : "No saved challenges yet"}
              </h4>
              <p className="text-[12px] text-[#526275] leading-relaxed">
                {challengeTab === "uploaded"
                  ? "Live and open challenges will show here while in progress."
                  : challengeTab === "completed"
                  ? "Finished Face-Off battles and final results will appear here."
                  : "Tap the bookmark icon on any Skill Face-Off challenge to save it here."}
              </p>
            </div>
            {challengeTab === "uploaded" && completedChallenges.length > 0 ? (
              <button
                type="button"
                onClick={() => setChallengeTab("completed")}
                className="mt-1.5 inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-[#EBF1F8] hover:bg-[#DCE6F3] text-[#163A63] text-[12.5px] font-semibold transition-colors cursor-pointer"
              >
                <span>View Completed ({completedChallenges.length})</span>
              </button>
            ) : challengeTab === "completed" && uploadedChallenges.length > 0 ? (
              <button
                type="button"
                onClick={() => setChallengeTab("uploaded")}
                className="mt-1.5 inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-[#EBF1F8] hover:bg-[#DCE6F3] text-[#163A63] text-[12.5px] font-semibold transition-colors cursor-pointer"
              >
                <span>View Uploaded ({uploadedChallenges.length})</span>
              </button>
            ) : null}
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-1 sm:gap-1.5">
            {visibleChallenges.map((battle, index) => renderChallengeTile(battle, index))}
          </div>
        )}
      </section>

      {activeBattleId && (
        <FaceOffVerticalFeedViewer
          battles={
            visibleChallenges.some((b) => b.id === activeBattleId)
              ? visibleChallenges
              : challenges.some((b) => b.id === activeBattleId)
              ? challenges
              : savedChallenges.some((b) => b.id === activeBattleId)
              ? savedChallenges
              : activeBattle
              ? [activeBattle]
              : visibleChallenges
          }
          initialBattleId={activeBattleId}
          currentUserId={currentUserId}
          currentUserEmail={currentUserEmail}
          currentUserProfile={currentUserProfile}
          savedIds={savedIds}
          feedLabel={
            challengeTab === "completed"
              ? "Completed Challenges"
              : challengeTab === "saved"
              ? "Saved Challenges"
              : "Uploaded Challenges"
          }
          onClose={closeBattleFeed}
          onSelectUser={(uid) => {
            closeBattleFeed();
            if (uid && uid !== targetUserId) {
              onSelectUser?.(uid);
            }
          }}
          onBattleMutated={handleBattleMutated}
        />
      )}
    </>
  );
}
