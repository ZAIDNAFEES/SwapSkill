import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  BadgeCheck,
  Bookmark,
  Check,
  ChevronRight,
  ExternalLink,
  FileText,
  Heart,
  Image as ImageIcon,
  Link2,
  Loader2,
  MessageCircle,
  MoreHorizontal,
  Pause,
  Play,
  RefreshCw,
  Share2,
  SlidersHorizontal,
  Swords,
  Trophy,
  Upload,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import type { UserProfile } from "../../types";
import type { FaceOffBattle, FaceOffSubmission } from "../../types/faceOff";
import {
  castFaceOffVote,
  emitFaceOffBattleMutated,
  fetchFaceOffBattleDetail,
  finalizeFaceOffBattle,
  isFaceOffVotingClosed,
  respondToFaceOffBattle,
  toggleSaveFaceOffChallenge,
  type FaceOffBattleDetail,
} from "../../services/faceOffService";
import {
  fetchFaceOffBattleLikedState,
  subscribeFaceOffCommentsAuth,
  toggleFaceOffBattleLike,
} from "../../services/faceOffCommentsService";
import { canViewFaceOffVoteBreakdown } from "../../../server/faceOffLogic";
import { sanitizeExternalLink } from "../../utils/urlSecurity";
import { isVerificationAdminEmail } from "../../utils/verificationAdmin";
import { useBackHandler } from "../../utils/navigationManager";
import { UserAvatar } from "../UserAvatar";
import FaceOffBattleDetailModal from "./FaceOffBattleDetailModal";
import FaceOffCommentsSheet from "./FaceOffCommentsSheet";
import FaceOffShareModal from "./FaceOffShareModal";

interface FaceOffReelSlideProps {
  battle: FaceOffBattle;
  currentUserId: string;
  currentUserEmail?: string | null;
  currentUserProfile?: UserProfile | null;
  isNearViewport: boolean;
  isActivePost: boolean;
  isMuted: boolean;
  isSavedFromParent?: boolean;
  initialOpenComments?: boolean;
  onInitialOpenCommentsConsumed?: () => void;
  onToggleMute: () => void;
  onCloseViewer: () => void;
  onSelectUser: (uid: string) => void;
  onBattleMutated?: (battle: FaceOffBattle) => void;
  onRematch?: (battle: FaceOffBattle) => void;
  onViewRankings?: () => void;
}

function formatCompactCountdown(targetMs?: number | null, nowMs = Date.now()): string {
  if (!targetMs) return "";
  const diff = Math.max(0, targetMs - nowMs);
  if (diff <= 0) return "Ended";
  const totalSec = Math.floor(diff / 1000);
  const days = Math.floor(totalSec / 86400);
  const hrs = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (days > 0) return `${days}d ${hrs}h left`;
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, "0")}m left`;
  return `${Math.max(1, mins)}m left`;
}

function formatCompactCount(val?: number): string {
  const n = Math.max(0, Math.floor(Number(val || 0)));
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

function getLinkHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return "External Project";
  }
}

export default function FaceOffReelSlide({
  battle: propBattle,
  currentUserId,
  currentUserEmail,
  currentUserProfile,
  isNearViewport,
  isActivePost,
  isMuted,
  isSavedFromParent,
  initialOpenComments = false,
  onInitialOpenCommentsConsumed,
  onToggleMute,
  onCloseViewer,
  onSelectUser,
  onBattleMutated,
  onRematch,
  onViewRankings,
}: FaceOffReelSlideProps) {
  const isAdmin = isVerificationAdminEmail(currentUserEmail);

  const [detail, setDetail] = useState<FaceOffBattleDetail | null>(() => ({
    battle: propBattle,
    submissionA: null,
    submissionB: null,
    myVote: null,
    judgeAssignments: [],
    judgeScores: [],
  }));
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [authUid, setAuthUid] = useState<string | null>(null);

  // Engagement state
  const [battleLiked, setBattleLiked] = useState(false);
  const [likeBusy, setLikeBusy] = useState(false);
  const [localSaved, setLocalSaved] = useState(Boolean(isSavedFromParent));
  const [saveBusy, setSaveBusy] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Media & video interaction state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isPausedByTap, setIsPausedByTap] = useState(false);
  const [tapFeedback, setTapFeedback] = useState<"play" | "pause" | "heart" | null>(null);
  const tapTimerRef = useRef<number | null>(null);
  const lastTapAtRef = useRef<number>(0);
  const singleTapTimeoutRef = useRef<number | null>(null);
  const [loadedMedia, setLoadedMedia] = useState<Record<string, boolean>>({});
  const [brokenMedia, setBrokenMedia] = useState<Record<string, boolean>>({});

  // Bottom sheets & overlays
  const [commentsSheetOpen, setCommentsSheetOpen] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [detailsSheetOpen, setDetailsSheetOpen] = useState(false);
  const [studioModalOpen, setStudioModalOpen] = useState(false);
  const [zoomSlot, setZoomSlot] = useState<"A" | "B" | "REF" | "COVER_A" | "COVER_B" | null>(null);
  const [expandedTextSub, setExpandedTextSub] = useState<{
    authorName: string;
    title: string;
    description: string;
    text: string;
  } | null>(null);

  const propBattleRef = useRef(propBattle);
  propBattleRef.current = propBattle;

  useEffect(() => {
    setDetail((prev) => {
      if (!prev || prev.battle.id !== propBattle.id) {
        return {
          battle: propBattle,
          submissionA: null,
          submissionB: null,
          myVote: null,
          judgeAssignments: [],
          judgeScores: [],
        };
      }
      if ((propBattle.updatedAtMs || 0) >= (prev.battle.updatedAtMs || 0)) {
        return { ...prev, battle: { ...prev.battle, ...propBattle } };
      }
      return prev;
    });
  }, [propBattle]);

  useEffect(() => {
    if (typeof isSavedFromParent === "boolean") {
      setLocalSaved(isSavedFromParent);
    }
  }, [isSavedFromParent]);

  useEffect(() => {
    setIsPausedByTap(false);
    setDetailsSheetOpen(false);
    setDetailError(null);
  }, [propBattle.id]);

  useEffect(() => {
    return subscribeFaceOffCommentsAuth((uid) => {
      setAuthUid(uid);
    });
  }, []);

  const battle = detail?.battle || propBattle;
  const effectiveSaved = typeof isSavedFromParent === "boolean" ? isSavedFromParent : localSaved;

  const hydrateDetail = useCallback(
    async (silent = true) => {
      if (!battle.id) return;
      if (!silent) setLoadingDetail(true);
      setDetailError(null);
      try {
        const res = await fetchFaceOffBattleDetail(
          battle.id,
          currentUserId,
          isAdmin,
          propBattleRef.current
        );
        setDetail(res);
      } catch (err: any) {
        setDetailError(err?.message || "Could not load challenge details.");
      } finally {
        setLoadingDetail(false);
      }
    },
    [battle.id, currentUserId, isAdmin]
  );

  useEffect(() => {
    if (!isNearViewport) return;
    void hydrateDetail(true);
  }, [isNearViewport, hydrateDetail]);

  useEffect(() => {
    if (!isNearViewport || !battle.id || !authUid || (currentUserId && authUid !== currentUserId)) {
      if (!authUid || (currentUserId && authUid !== currentUserId)) {
        setBattleLiked(false);
      }
      return;
    }
    let cancelled = false;
    void fetchFaceOffBattleLikedState(battle.id, authUid).then((liked) => {
      if (!cancelled) setBattleLiked(liked);
    });
    return () => {
      cancelled = true;
    };
  }, [battle.id, authUid, currentUserId, isNearViewport]);

  const didAutoOpenCommentsRef = useRef(false);
  useEffect(() => {
    if (!initialOpenComments || !isActivePost || didAutoOpenCommentsRef.current) return;
    didAutoOpenCommentsRef.current = true;
    setCommentsSheetOpen(true);
    onInitialOpenCommentsConsumed?.();
  }, [initialOpenComments, isActivePost, onInitialOpenCommentsConsumed]);

  useEffect(() => {
    if (!isActivePost) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isActivePost]);

  const anySheetOpen = Boolean(
    commentsSheetOpen ||
      shareModalOpen ||
      detailsSheetOpen ||
      studioModalOpen ||
      zoomSlot ||
      expandedTextSub
  );

  // Pause inactive or obscured videos automatically
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.muted = isMuted;
    if (isActivePost && !isPausedByTap && !anySheetOpen) {
      const playPromise = vid.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {
          // Autoplay may be blocked by browser policy until user gesture
        });
      }
    } else {
      vid.pause();
      if (!isActivePost) {
        try {
          vid.currentTime = 0;
        } catch {
          // Ignore seek errors before metadata is loaded
        }
      }
    }
  }, [isActivePost, isPausedByTap, isMuted, anySheetOpen]);

  useBackHandler(Boolean(zoomSlot), () => setZoomSlot(null));
  useBackHandler(Boolean(expandedTextSub), () => setExpandedTextSub(null));
  useBackHandler(detailsSheetOpen, () => setDetailsSheetOpen(false));
  useBackHandler(commentsSheetOpen, () => setCommentsSheetOpen(false));
  useBackHandler(shareModalOpen, () => setShareModalOpen(false));
  useBackHandler(studioModalOpen, () => setStudioModalOpen(false));

  useEffect(() => {
    if (!isActivePost || !anySheetOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      if (zoomSlot) setZoomSlot(null);
      else if (expandedTextSub) setExpandedTextSub(null);
      else if (shareModalOpen) setShareModalOpen(false);
      else if (commentsSheetOpen) setCommentsSheetOpen(false);
      else if (detailsSheetOpen) setDetailsSheetOpen(false);
      else if (studioModalOpen) setStudioModalOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    isActivePost,
    anySheetOpen,
    shareModalOpen,
    commentsSheetOpen,
    detailsSheetOpen,
    studioModalOpen,
    zoomSlot,
    expandedTextSub,
  ]);

  useEffect(() => {
    return () => {
      if (tapTimerRef.current) window.clearTimeout(tapTimerRef.current);
      if (singleTapTimeoutRef.current) window.clearTimeout(singleTapTimeoutRef.current);
    };
  }, []);

  const showQuickToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 2200);
  }, []);

  const flashTapFeedback = useCallback((kind: "play" | "pause" | "heart") => {
    if (tapTimerRef.current) window.clearTimeout(tapTimerRef.current);
    setTapFeedback(kind);
    tapTimerRef.current = window.setTimeout(() => {
      setTapFeedback(null);
    }, kind === "heart" ? 720 : 520);
  }, []);

  const isCreator = battle.creatorId === currentUserId;
  const isOpponent = battle.opponentId === currentUserId;
  const isCompetitor = Boolean(isCreator || isOpponent);
  const isAssignedJudge = Boolean(battle.judgeIds?.includes(currentUserId));
  const canFinalize = Boolean(isCompetitor || isAssignedJudge || isAdmin);
  const canAccessComments = Boolean(
    battle.isPublic || battle.status === "open" || isCompetitor || isAssignedJudge || isAdmin
  );

  const votingClosed = isFaceOffVotingClosed(battle, nowMs);
  const votingEnded = Boolean(
    battle.status === "completed" ||
      battle.status === "judging" ||
      (battle.votingEndsAtMs && nowMs >= battle.votingEndsAtMs)
  );
  const deadlinePassed = Boolean(
    ["open", "pending_invite", "submitting"].includes(battle.status) &&
      nowMs > battle.submissionDeadlineMs
  );

  const isShowcaseVisible =
    battle.status === "voting" || battle.status === "judging" || battle.status === "completed";

  const hasDuelSubmissions = Boolean(
    isShowcaseVisible ||
      detail?.submissionA ||
      detail?.submissionB ||
      (battle.thumbnailA && battle.thumbnailB)
  );

  const canSeeVoteBreakdown = canViewFaceOffVoteBreakdown({
    isCompetitor,
    hasVoted: Boolean(detail?.myVote),
    votingEnded,
    status: battle.status,
  });

  const communityPercentages = useMemo(() => {
    const total = battle.totalVotes || 0;
    if (total === 0) return { pctA: 50, pctB: 50 };
    const pctA = Math.round(((battle.votesCountA || 0) / total) * 100);
    return { pctA, pctB: 100 - pctA };
  }, [battle.totalVotes, battle.votesCountA]);

  const currentUserHint = useMemo(() => {
    if (!currentUserProfile) return undefined;
    const raw = currentUserProfile as unknown as {
      verified?: unknown;
      verificationStatus?: unknown;
    };
    return {
      fullName: currentUserProfile.fullName,
      displayName: currentUserProfile.displayName,
      username: currentUserProfile.username,
      photoUrl: currentUserProfile.photoUrl,
      verified: raw.verified === true || raw.verificationStatus === "approved",
    };
  }, [currentUserProfile]);

  const handleToggleLike = useCallback(
    async (forceLikeOnly = false) => {
      if (likeBusy) return;
      if (!authUid) {
        showQuickToast("Sign in to like challenges.");
        return;
      }
      if (forceLikeOnly && battleLiked) {
        flashTapFeedback("heart");
        return;
      }
      const wasLiked = battleLiked;
      const prevLikes = Math.max(0, Math.floor(Number(battle.likesCount || 0)));
      const optimisticLikes = Math.max(0, prevLikes + (wasLiked ? -1 : 1));

      setLikeBusy(true);
      setBattleLiked(!wasLiked);
      if (!wasLiked) flashTapFeedback("heart");
      setDetail((prev) =>
        prev ? { ...prev, battle: { ...prev.battle, likesCount: optimisticLikes } } : prev
      );
      try {
        const res = await toggleFaceOffBattleLike(battle.id);
        setBattleLiked(res.liked);
        setDetail((prev) => {
          if (!prev) return prev;
          const nextBattle: FaceOffBattle = { ...prev.battle, likesCount: res.likesCount };
          emitFaceOffBattleMutated(nextBattle);
          onBattleMutated?.(nextBattle);
          return { ...prev, battle: nextBattle };
        });
      } catch (err: any) {
        setBattleLiked(wasLiked);
        setDetail((prev) =>
          prev ? { ...prev, battle: { ...prev.battle, likesCount: prevLikes } } : prev
        );
        showQuickToast(err?.message || "Could not update like.");
      } finally {
        setLikeBusy(false);
      }
    },
    [likeBusy, authUid, battleLiked, battle.id, battle.likesCount, flashTapFeedback, onBattleMutated, showQuickToast]
  );

  const handleToggleSave = useCallback(async () => {
    if (saveBusy) return;
    const uid = authUid || currentUserId;
    if (!uid) {
      showQuickToast("Sign in to save challenges.");
      return;
    }
    const prevSaved = effectiveSaved;
    setSaveBusy(true);
    setLocalSaved(!prevSaved);
    try {
      const nextSaved = await toggleSaveFaceOffChallenge(uid, battle, prevSaved);
      setLocalSaved(nextSaved);
      showQuickToast(nextSaved ? "Saved" : "Removed from Saved");
    } catch (err: any) {
      setLocalSaved(prevSaved);
      showQuickToast(err?.message || "Could not update saved state.");
    } finally {
      setSaveBusy(false);
    }
  }, [saveBusy, authUid, currentUserId, effectiveSaved, battle, showQuickToast]);

  const handleVote = useCallback(
    async (targetCompetitorId: string) => {
      if (busyKey || detail?.myVote) return;
      const prevDetail = detail;
      const isA = targetCompetitorId === battle.creatorId;
      const optimisticBattle: FaceOffBattle = {
        ...battle,
        votesCountA: (battle.votesCountA || 0) + (isA ? 1 : 0),
        votesCountB: (battle.votesCountB || 0) + (isA ? 0 : 1),
        totalVotes: (battle.totalVotes || 0) + 1,
      };
      setBusyKey(`vote:${targetCompetitorId}`);
      setDetail((prev) =>
        prev ? { ...prev, battle: optimisticBattle, myVote: targetCompetitorId } : prev
      );
      showQuickToast("Vote recorded");

      try {
        const res = await castFaceOffVote(battle.id, targetCompetitorId);
        setDetail((prev) => (prev ? { ...prev, battle: res.battle, myVote: res.myVote } : prev));
        onBattleMutated?.(res.battle);
      } catch (err: any) {
        setDetail(prevDetail);
        showQuickToast(err?.message || "Could not submit vote.");
      } finally {
        setBusyKey(null);
      }
    },
    [busyKey, detail, battle, onBattleMutated, showQuickToast]
  );

  const handleRespond = useCallback(
    async (action: "accept" | "decline" | "join") => {
      if (busyKey) return;
      setBusyKey(action);
      try {
        const updated = await respondToFaceOffBattle(battle.id, action);
        setDetail((prev) => (prev ? { ...prev, battle: updated } : prev));
        onBattleMutated?.(updated);
        if (action === "decline") {
          showQuickToast("Challenge declined.");
        } else {
          showQuickToast("You're in! Upload your entry.");
          setStudioModalOpen(true);
        }
      } catch (err: any) {
        showQuickToast(err?.message || "Action failed.");
      } finally {
        setBusyKey(null);
      }
    },
    [busyKey, battle.id, onBattleMutated, showQuickToast]
  );

  const handleFinalize = useCallback(async () => {
    if (busyKey) return;
    setBusyKey("finalize");
    try {
      const res = await finalizeFaceOffBattle(battle.id);
      setDetail((prev) => (prev ? { ...prev, battle: res.battle } : prev));
      onBattleMutated?.(res.battle);
      showQuickToast(
        res.awaitingJudges
          ? `Waiting for ${3 - (res.judgeScoresCount || 0)} judge(s).`
          : "Result & XP finalized"
      );
    } catch (err: any) {
      showQuickToast(err?.message || "Could not finalize battle.");
    } finally {
      setBusyKey(null);
    }
  }, [busyKey, battle.id, onBattleMutated, showQuickToast]);

  const handleCommentsCountChange = useCallback(
    (nextCount: number) => {
      setDetail((prev) => {
        if (!prev || prev.battle.commentsCount === nextCount) return prev;
        const nextBattle: FaceOffBattle = { ...prev.battle, commentsCount: nextCount };
        emitFaceOffBattleMutated(nextBattle);
        onBattleMutated?.(nextBattle);
        return { ...prev, battle: nextBattle };
      });
    },
    [onBattleMutated]
  );

  const handleStageTap = useCallback(
    (onSingleTapFallback?: () => void) => {
      const now = Date.now();
      if (now - lastTapAtRef.current < 260) {
        if (singleTapTimeoutRef.current) {
          window.clearTimeout(singleTapTimeoutRef.current);
          singleTapTimeoutRef.current = null;
        }
        lastTapAtRef.current = 0;
        void handleToggleLike(true);
        return;
      }
      lastTapAtRef.current = now;
      if (singleTapTimeoutRef.current) window.clearTimeout(singleTapTimeoutRef.current);
      singleTapTimeoutRef.current = window.setTimeout(() => {
        singleTapTimeoutRef.current = null;
        onSingleTapFallback?.();
      }, 240);
    },
    [handleToggleLike]
  );

  const creatorFirst = (battle.creatorName || "Creator").split(" ")[0];
  const opponentFirst = (battle.opponentName || "Challenger").split(" ")[0];
  const creatorHandle = battle.creatorUsername ? `@${battle.creatorUsername}` : battle.creatorName;
  const opponentHandle = battle.opponentUsername
    ? `@${battle.opponentUsername}`
    : battle.opponentName || "Challenger";

  const isCompleted = battle.status === "completed";
  const isLiveVoting = battle.status === "voting" && !votingClosed;
  const isDraw = battle.winnerId === "draw";
  const isCreatorWinner = Boolean(isCompleted && battle.winnerId === battle.creatorId);
  const isOpponentWinner = Boolean(
    isCompleted && battle.opponentId && battle.winnerId === battle.opponentId
  );

  // One concise status whisper (zero clutter / zero duplicate skill chips)
  const minimalStatusLine = useMemo(() => {
    if (isLiveVoting) return `Live · ${formatCompactCountdown(battle.votingEndsAtMs, nowMs)}`;
    if (isCompleted) {
      if (isCreatorWinner) return `Winner: ${creatorFirst}`;
      if (isOpponentWinner) return `Winner: ${opponentFirst}`;
      if (isDraw) return "Draw";
      return "Final";
    }
    if (battle.status === "open") {
      return deadlinePassed
        ? "Ended"
        : `Open · ${formatCompactCountdown(battle.submissionDeadlineMs, nowMs)}`;
    }
    if (battle.status === "submitting") {
      return deadlinePassed
        ? "Closed"
        : `Submitting · ${formatCompactCountdown(battle.submissionDeadlineMs, nowMs)}`;
    }
    if (battle.status === "judging") return "Judging";
    if (battle.status === "pending_invite") return "Invited";
    return battle.skillName;
  }, [
    isLiveVoting,
    isCompleted,
    isCreatorWinner,
    isOpponentWinner,
    isDraw,
    creatorFirst,
    opponentFirst,
    battle.votingEndsAtMs,
    battle.submissionDeadlineMs,
    battle.status,
    battle.skillName,
    deadlinePassed,
    nowMs,
  ]);

  const renderDuelPane = (
    slot: "A" | "B",
    uid: string,
    name: string,
    photo: string | undefined,
    sub: FaceOffSubmission | null,
    fallbackThumb: string | undefined,
    isWinner: boolean
  ) => {
    const imageUrl =
      sub?.submissionType === "image"
        ? sub.projectUrl || sub.thumbnailUrl
        : sub?.thumbnailUrl || fallbackThumb || "";
    const mediaKey = `reel-pane-${slot}-${battle.id}`;
    const isLoaded = Boolean(loadedMedia[mediaKey]);
    const isBroken = Boolean(brokenMedia[mediaKey]);
    const votedThis = detail?.myVote === uid;

    return (
      <div
        onClick={() =>
          handleStageTap(() => {
            if (sub?.submissionType === "text" && sub.projectText) {
              setExpandedTextSub({
                authorName: name,
                title: sub.projectTitle,
                description: sub.projectDescription,
                text: sub.projectText,
              });
            } else if (imageUrl && !isBroken) {
              setZoomSlot(
                slot === "A"
                  ? sub?.submissionType === "link"
                    ? "COVER_A"
                    : "A"
                  : sub?.submissionType === "link"
                  ? "COVER_B"
                  : "B"
              );
            }
          })
        }
        className={`relative w-full h-full overflow-hidden bg-[#0D1119] cursor-pointer group ${
          votedThis ? "ring-1 ring-inset ring-white/55" : ""
        }`}
      >
        {sub?.submissionType === "text" && sub.projectText ? (
          <div className="w-full h-full bg-gradient-to-br from-[#131B29] via-[#0E1420] to-[#0A0E16] px-6 py-8 flex flex-col justify-center">
            <div className="max-w-sm mx-auto w-full space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-white/55">
                <FileText className="w-3.5 h-3.5" />
                <span>Written Entry</span>
              </div>
              {sub.projectTitle && (
                <h4 className="text-[15px] font-semibold text-white leading-snug line-clamp-1">
                  {sub.projectTitle}
                </h4>
              )}
              <p className="text-[13px] text-white/80 leading-relaxed line-clamp-3 whitespace-pre-wrap">
                {sub.projectText}
              </p>
            </div>
          </div>
        ) : imageUrl && !isBroken ? (
          <>
            {!isLoaded && <div className="absolute inset-0 bg-[#121824] animate-pulse" />}
            <img
              src={imageUrl}
              alt={sub?.projectTitle || `${name} submission`}
              referrerPolicy="no-referrer"
              loading={isNearViewport ? "eager" : "lazy"}
              onLoad={() => setLoadedMedia((prev) => ({ ...prev, [mediaKey]: true }))}
              onError={() => setBrokenMedia((prev) => ({ ...prev, [mediaKey]: true }))}
              className={`w-full h-full object-cover object-center transition-all duration-300 group-hover:scale-[1.015] ${
                isLoaded ? "opacity-100" : "opacity-0"
              }`}
            />
          </>
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[#131B28] to-[#0A0E16] flex flex-col items-center justify-center gap-2 px-4 text-center">
            {loadingDetail ? (
              <Loader2 className="w-5 h-5 animate-spin text-white/65" />
            ) : (
              <>
                <UserAvatar
                  userId={uid}
                  src={photo}
                  name={name}
                  className="w-12 h-12 border border-white/20"
                />
                <span className="text-[12px] font-medium text-white/60">
                  {sub ? sub.projectTitle || "Submitted" : "Preview unavailable"}
                </span>
              </>
            )}
          </div>
        )}

        {/* Whisper-Minimal Participant Identifier (Unboxed, Subtle Shadow) */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-black/55 via-black/15 to-transparent" />
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onCloseViewer();
            onSelectUser(uid);
          }}
          className={`absolute left-3.5 ${
            slot === "A" ? "top-[max(env(safe-area-inset-top,0px),54px)]" : "top-3"
          } z-10 inline-flex items-center gap-1.5 max-w-[68%] text-white hover:opacity-85 transition cursor-pointer drop-shadow-[0_2px_8px_rgba(0,0,0,0.85)]`}
        >
          <UserAvatar
            userId={uid}
            src={photo}
            name={name}
            className="w-5 h-5 border border-white/40 shrink-0"
          />
          <span className="text-[12.5px] font-semibold tracking-[-0.01em] truncate">
            {name.split(" ")[0]}
          </span>
          {isWinner && <Trophy className="w-3.5 h-3.5 text-[#FBBF24] shrink-0" strokeWidth={2.3} />}
          {votedThis && <Check className="w-3.5 h-3.5 text-emerald-300 shrink-0" strokeWidth={2.5} />}
        </button>
      </div>
    );
  };

  const hasSingleVideo = Boolean(battle.referenceVideoUrl && !hasDuelSubmissions);
  const hasSingleImage = Boolean(
    battle.referenceImageUrl &&
      !brokenMedia[`reel-ref-${battle.id}`] &&
      !hasDuelSubmissions &&
      !hasSingleVideo
  );

  const hasSecondaryContext = Boolean(
    battle.description ||
      battle.referenceImageUrl ||
      detail?.submissionA ||
      detail?.submissionB ||
      isShowcaseVisible ||
      isCompetitor ||
      isAssignedJudge ||
      isAdmin
  );

  const canVoteFromReel = Boolean(isLiveVoting && !isCompetitor && battle.opponentId);
  const showJoinCta = Boolean(battle.status === "open" && !isCreator && !deadlinePassed);
  const showInviteCta = Boolean(battle.status === "pending_invite" && isOpponent && !deadlinePassed);
  const showSubmitCta = Boolean(battle.status === "submitting" && isCompetitor && !deadlinePassed);
  const showFinalizeCta = Boolean(
    ((battle.status === "voting" && votingEnded) ||
      (battle.status === "judging" && (detail?.judgeScores.length || 0) >= 3)) &&
      canFinalize
  );

  return (
    <article
      aria-label={battle.challengeTitle}
      className="relative w-full h-full bg-[#07090E] text-white overflow-hidden select-none"
    >
      {/* 1. MEDIA-FIRST FULLSCREEN STAGE */}
      {hasDuelSubmissions ? (
        <div className="relative w-full h-full grid grid-rows-2 gap-[1.5px] bg-black">
          {renderDuelPane(
            "A",
            battle.creatorId,
            battle.creatorName,
            battle.creatorPhoto,
            detail?.submissionA || null,
            battle.thumbnailA,
            isCreatorWinner
          )}
          {battle.opponentId ? (
            renderDuelPane(
              "B",
              battle.opponentId,
              battle.opponentName || "Opponent",
              battle.opponentPhoto,
              detail?.submissionB || null,
              battle.thumbnailB,
              isOpponentWinner
            )
          ) : (
            <div className="w-full h-full bg-[#0B0F17] flex items-center justify-center text-white/55 text-[13px]">
              Awaiting challenger
            </div>
          )}

          {/* Compact Centered VS Marker */}
          {battle.opponentId && (
            <div className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10">
              <span className="w-8 h-8 rounded-full bg-[#090D15]/90 backdrop-blur-md ring-1 ring-white/25 text-white text-[9.5px] font-extrabold tracking-[0.08em] flex items-center justify-center shadow-[0_6px_20px_rgba(0,0,0,0.65)]">
                VS
              </span>
            </div>
          )}
        </div>
      ) : hasSingleVideo ? (
        <div
          onClick={() =>
            handleStageTap(() => {
              setIsPausedByTap((p) => {
                const next = !p;
                flashTapFeedback(next ? "pause" : "play");
                return next;
              });
            })
          }
          className="relative w-full h-full bg-black cursor-pointer"
        >
          <video
            ref={videoRef}
            src={battle.referenceVideoUrl}
            poster={battle.referenceImageUrl || undefined}
            playsInline
            loop
            muted={isMuted}
            preload={isNearViewport ? "auto" : "metadata"}
            className="w-full h-full object-cover object-center"
          />

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleMute();
            }}
            aria-label={isMuted ? "Unmute video" : "Mute video"}
            className="absolute right-3.5 top-[max(env(safe-area-inset-top,0px),56px)] z-20 w-9 h-9 rounded-full bg-black/38 hover:bg-black/60 backdrop-blur-md flex items-center justify-center text-white transition cursor-pointer"
          >
            {isMuted ? (
              <VolumeX className="w-4 h-4" strokeWidth={2} />
            ) : (
              <Volume2 className="w-4 h-4" strokeWidth={2} />
            )}
          </button>
        </div>
      ) : hasSingleImage ? (
        <div
          onClick={() => handleStageTap(() => setZoomSlot("REF"))}
          className="relative w-full h-full bg-[#090D14] cursor-pointer"
        >
          {!loadedMedia[`reel-ref-${battle.id}`] && (
            <div className="absolute inset-0 bg-[#121824] animate-pulse" />
          )}
          <img
            src={battle.referenceImageUrl}
            alt={battle.challengeTitle}
            referrerPolicy="no-referrer"
            loading={isNearViewport ? "eager" : "lazy"}
            onLoad={() =>
              setLoadedMedia((prev) => ({ ...prev, [`reel-ref-${battle.id}`]: true }))
            }
            onError={() =>
              setBrokenMedia((prev) => ({ ...prev, [`reel-ref-${battle.id}`]: true }))
            }
            className={`w-full h-full object-cover object-center transition-opacity duration-300 ${
              loadedMedia[`reel-ref-${battle.id}`] ? "opacity-100" : "opacity-0"
            }`}
          />
        </div>
      ) : (
        /* Clean Minimal VS Stage (for media-less challenge prompts) */
        <div
          onClick={() => handleStageTap()}
          className="relative w-full h-full bg-[#0A0E16] flex flex-col items-center justify-center px-6 pb-36 pt-16 cursor-pointer"
          style={{
            backgroundImage:
              "radial-gradient(circle at 50% 38%, rgba(22, 58, 99, 0.28) 0%, rgba(7, 9, 14, 0.98) 70%)",
          }}
        >
          <div className="w-full max-w-xs flex flex-col items-center text-center space-y-5">
            <div className="flex items-center justify-center gap-4">
              <div className="flex flex-col items-center gap-1.5 min-w-0 max-w-[100px]">
                <UserAvatar
                  userId={battle.creatorId}
                  src={battle.creatorPhoto}
                  name={battle.creatorName}
                  className="w-14 h-14 border border-white/25 shadow-xl"
                />
                <span className="text-[12px] font-medium text-white/90 truncate max-w-full">
                  {creatorFirst}
                </span>
              </div>

              <span className="w-8 h-8 rounded-full bg-white/10 border border-white/20 text-white text-[10px] font-extrabold tracking-[0.08em] flex items-center justify-center shrink-0">
                VS
              </span>

              <div className="flex flex-col items-center gap-1.5 min-w-0 max-w-[100px]">
                {battle.opponentId ? (
                  <>
                    <UserAvatar
                      userId={battle.opponentId}
                      src={battle.opponentPhoto}
                      name={battle.opponentName || "Opponent"}
                      className="w-14 h-14 border border-white/25 shadow-xl"
                    />
                    <span className="text-[12px] font-medium text-white/90 truncate max-w-full">
                      {opponentFirst}
                    </span>
                  </>
                ) : (
                  <>
                    <div className="w-14 h-14 rounded-full border border-dashed border-white/25 bg-white/[0.04] flex items-center justify-center text-white/70">
                      <Swords className="w-5 h-5" strokeWidth={1.75} />
                    </div>
                    <span className="text-[12px] font-medium text-white/60">Open Spot</span>
                  </>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <h3 className="text-[19px] font-semibold text-white leading-snug tracking-[-0.02em] line-clamp-2">
                {battle.challengeTitle}
              </h3>
              <p className="text-[12.5px] font-medium text-white/55">{battle.skillName}</p>
            </div>
          </div>
        </div>
      )}

      {/* Center Tap Micro-Feedback */}
      <AnimatePresence>
        {tapFeedback && (
          <motion.div
            key={tapFeedback}
            initial={{ scale: 0.65, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 1.15, opacity: 0 }}
            transition={{ duration: 0.22, ease: "easeOut" }}
            className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center"
          >
            {tapFeedback === "heart" ? (
              <Heart className="w-20 h-20 text-[#FF3B5C] fill-[#FF3B5C] drop-shadow-[0_8px_24px_rgba(0,0,0,0.45)]" />
            ) : (
              <div className="w-14 h-14 rounded-full bg-black/50 backdrop-blur-md flex items-center justify-center">
                {tapFeedback === "pause" ? (
                  <Pause className="w-6 h-6 text-white" />
                ) : (
                  <Play className="w-6 h-6 text-white ml-0.5" />
                )}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Bottom Readability Gradient Overlay */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-[42%] z-[5] bg-gradient-to-t from-black/92 via-black/48 to-transparent"
      />

      {/* Minimal Toast */}
      <AnimatePresence>
        {toastMsg && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="pointer-events-none absolute top-[max(env(safe-area-inset-top,0px),58px)] left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-full bg-white/95 text-[#111827] text-[12px] font-semibold shadow-xl whitespace-nowrap"
          >
            {toastMsg}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Detail Load Error Notice */}
      {detailError && (
        <div className="absolute top-[max(env(safe-area-inset-top,0px),58px)] inset-x-4 z-20 px-3.5 py-2 rounded-xl bg-black/78 backdrop-blur-md flex items-center justify-between gap-3 text-[12px] text-white/90">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span className="truncate">{detailError}</span>
          </div>
          <button
            type="button"
            onClick={() => void hydrateDetail(false)}
            className="inline-flex items-center gap-1 font-semibold text-white underline shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {/* 2. FLOATING RIGHT ACTION RAIL (Unboxed Instagram Reels Icon Stack) */}
      <div
        className="absolute right-2.5 sm:right-3.5 bottom-5 z-20 flex flex-col items-center gap-3.5"
        style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
      >
        {/* Like */}
        <button
          type="button"
          disabled={likeBusy}
          onClick={() => void handleToggleLike(false)}
          aria-label={battleLiked ? "Unlike challenge" : "Like challenge"}
          className="flex flex-col items-center gap-0.5 min-w-[44px] min-h-[44px] justify-center cursor-pointer active:scale-90 transition-transform disabled:opacity-70"
        >
          <Heart
            className={`w-[26px] h-[26px] drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)] transition-colors ${
              battleLiked ? "text-[#FF3B5C] fill-[#FF3B5C]" : "text-white"
            }`}
            strokeWidth={1.9}
          />
          <span className="text-[11.5px] font-semibold text-white tabular-nums drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]">
            {formatCompactCount(battle.likesCount)}
          </span>
        </button>

        {/* Comment */}
        {canAccessComments && (
          <button
            type="button"
            onClick={() => setCommentsSheetOpen(true)}
            aria-label="Comments"
            className="flex flex-col items-center gap-0.5 min-w-[44px] min-h-[44px] justify-center cursor-pointer active:scale-90 transition-transform"
          >
            <MessageCircle
              className="w-[26px] h-[26px] text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]"
              strokeWidth={1.9}
            />
            <span className="text-[11.5px] font-semibold text-white tabular-nums drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]">
              {formatCompactCount(battle.commentsCount)}
            </span>
          </button>
        )}

        {/* Share */}
        <button
          type="button"
          onClick={() => setShareModalOpen(true)}
          aria-label="Share challenge"
          className="flex items-center justify-center min-w-[44px] min-h-[44px] cursor-pointer active:scale-90 transition-transform"
        >
          <Share2
            className="w-[24px] h-[24px] text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]"
            strokeWidth={1.9}
          />
        </button>

        {/* Save */}
        <button
          type="button"
          disabled={saveBusy}
          onClick={() => void handleToggleSave()}
          aria-label={effectiveSaved ? "Unsave challenge" : "Save challenge"}
          className="flex items-center justify-center min-w-[44px] min-h-[44px] cursor-pointer active:scale-90 transition-transform disabled:opacity-70"
        >
          <Bookmark
            className="w-[24px] h-[24px] text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]"
            strokeWidth={1.9}
            fill={effectiveSaved ? "currentColor" : "none"}
          />
        </button>

        {/* Expand Details & Votes Sheet */}
        {hasSecondaryContext && (
          <button
            type="button"
            onClick={() => setDetailsSheetOpen(true)}
            aria-label="Challenge details and votes"
            className="flex items-center justify-center min-w-[44px] min-h-[44px] cursor-pointer active:scale-90 transition-transform"
          >
            <MoreHorizontal
              className="w-[24px] h-[24px] text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]"
              strokeWidth={2}
            />
          </button>
        )}
      </div>

      {/* 3. BOTTOM-LEFT ESSENTIAL CONTEXT (Creator + Title + Action) */}
      <div
        className="absolute left-3.5 sm:left-5 right-[68px] bottom-5 z-20 flex flex-col gap-2"
        style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
      >
        {/* Creator Profile + Compact VS Opponent */}
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => {
              onCloseViewer();
              onSelectUser(battle.creatorId);
            }}
            className="flex items-center gap-2 min-w-0 group cursor-pointer text-left"
          >
            <UserAvatar
              userId={battle.creatorId}
              src={battle.creatorPhoto}
              name={battle.creatorName}
              className="w-8 h-8 border border-white/40 shrink-0"
            />
            <span className="text-[13.5px] font-semibold text-white group-hover:underline truncate drop-shadow-sm">
              {creatorHandle}
            </span>
            {battle.creatorVerified && (
              <BadgeCheck className="w-3.5 h-3.5 text-sky-300 shrink-0" />
            )}
          </button>

          {battle.opponentId && (
            <div className="flex items-center gap-1.5 min-w-0 text-[12.5px] text-white/75 shrink-1">
              <span>vs</span>
              <button
                type="button"
                onClick={() => {
                  if (!battle.opponentId) return;
                  onCloseViewer();
                  onSelectUser(battle.opponentId);
                }}
                className="font-semibold text-white/95 hover:underline truncate cursor-pointer"
              >
                {opponentHandle}
              </button>
            </div>
          )}
        </div>

        {/* Clean Title + Single Tap-to-Expand Summary */}
        <button
          type="button"
          onClick={() => setDetailsSheetOpen(true)}
          className="text-left space-y-0.5 cursor-pointer group focus:outline-none"
        >
          <h2 className="text-[15px] sm:text-[15.5px] font-semibold text-white tracking-[-0.015em] leading-snug line-clamp-1 drop-shadow-sm">
            {battle.challengeTitle}
          </h2>

          <p className="text-[12px] text-white/75 leading-snug line-clamp-1">
            {minimalStatusLine}
            {battle.description ? ` · ${battle.description}` : ""}
          </p>
        </button>

        {/* Actionable Control (Strictly Shown Only When User Can Act Now) */}
        {canVoteFromReel ? (
          <div className="grid grid-cols-2 gap-2 pt-0.5 max-w-[300px]">
            {[
              { uid: battle.creatorId, first: creatorFirst },
              { uid: battle.opponentId!, first: opponentFirst },
            ].map((side) => {
              const myVoted = detail?.myVote === side.uid;
              const votedOther = Boolean(detail?.myVote && detail.myVote !== side.uid);
              const votingThis = busyKey === `vote:${side.uid}`;
              return (
                <button
                  key={side.uid}
                  type="button"
                  disabled={Boolean(detail?.myVote) || Boolean(busyKey)}
                  onClick={() => void handleVote(side.uid)}
                  className={`min-h-[38px] px-3 rounded-xl text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer disabled:cursor-default ${
                    myVoted
                      ? "bg-white text-[#111827] shadow-md"
                      : votedOther
                      ? "bg-white/10 text-white/50"
                      : "bg-white/18 hover:bg-white/28 backdrop-blur-md text-white border border-white/20 active:scale-[0.98]"
                  }`}
                >
                  {votingThis ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : myVoted ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#163A63]" strokeWidth={2.4} />
                      <span className="truncate">Voted {side.first}</span>
                    </>
                  ) : (
                    <span className="truncate">Vote {side.first}</span>
                  )}
                </button>
              );
            })}
          </div>
        ) : showJoinCta ? (
          <div className="pt-0.5">
            <button
              type="button"
              disabled={Boolean(busyKey)}
              onClick={() => void handleRespond("join")}
              className="min-h-[38px] px-4 rounded-xl bg-white hover:bg-[#F3F4F6] text-[#111827] text-[12.5px] font-semibold inline-flex items-center gap-1.5 shadow-lg active:scale-[0.98] transition cursor-pointer disabled:opacity-60"
            >
              {busyKey === "join" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Swords className="w-3.5 h-3.5" />
              )}
              <span>{busyKey === "join" ? "Joining..." : "Join Challenge"}</span>
            </button>
          </div>
        ) : showInviteCta ? (
          <div className="flex items-center gap-2 pt-0.5 max-w-[300px]">
            <button
              type="button"
              disabled={Boolean(busyKey)}
              onClick={() => void handleRespond("decline")}
              className="flex-1 min-h-[38px] px-3 rounded-xl bg-white/16 hover:bg-white/24 backdrop-blur-md text-white text-[12.5px] font-semibold cursor-pointer disabled:opacity-60"
            >
              {busyKey === "decline" ? "Declining..." : "Decline"}
            </button>
            <button
              type="button"
              disabled={Boolean(busyKey)}
              onClick={() => void handleRespond("accept")}
              className="flex-[1.4] min-h-[38px] px-3 rounded-xl bg-white hover:bg-[#F3F4F6] text-[#111827] text-[12.5px] font-semibold cursor-pointer disabled:opacity-60"
            >
              {busyKey === "accept" ? "Accepting..." : "Accept"}
            </button>
          </div>
        ) : showSubmitCta ? (
          <div className="pt-0.5">
            <button
              type="button"
              onClick={() => setStudioModalOpen(true)}
              className="min-h-[38px] px-4 rounded-xl bg-white hover:bg-[#F3F4F6] text-[#111827] text-[12.5px] font-semibold inline-flex items-center gap-1.5 shadow-lg cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>
                {battle.submittedUserIds.includes(currentUserId)
                  ? "Edit Entry"
                  : "Upload Entry"}
              </span>
            </button>
          </div>
        ) : showFinalizeCta ? (
          <div className="pt-0.5">
            <button
              type="button"
              disabled={Boolean(busyKey)}
              onClick={() => void handleFinalize()}
              className="min-h-[38px] px-4 rounded-xl bg-white hover:bg-[#F3F4F6] text-[#111827] text-[12.5px] font-semibold inline-flex items-center gap-1.5 shadow-lg cursor-pointer disabled:opacity-60"
            >
              {busyKey === "finalize" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trophy className="w-3.5 h-3.5 text-[#163A63]" />
              )}
              <span>Finalize Result</span>
            </button>
          </div>
        ) : null}
      </div>

      {/* COMMENTS SHEET */}
      {canAccessComments && (
        <FaceOffCommentsSheet
          isOpen={commentsSheetOpen}
          onClose={() => setCommentsSheetOpen(false)}
          battleId={battle.id}
          commentsCount={battle.commentsCount}
          currentUserId={currentUserId}
          currentUserEmail={currentUserEmail}
          currentUserHint={currentUserHint}
          onSelectUser={(uid) => {
            setCommentsSheetOpen(false);
            onCloseViewer();
            onSelectUser(uid);
          }}
          onCommentsCountChange={handleCommentsCountChange}
        />
      )}

      {/* SHARE MODAL */}
      <FaceOffShareModal
        isOpen={shareModalOpen}
        battle={battle}
        currentUserId={currentUserId}
        onClose={() => setShareModalOpen(false)}
        onShared={(msg) => showQuickToast(msg)}
      />

      {/* CLEAN EXPANDABLE CHALLENGE DETAILS & VOTES BOTTOM SHEET */}
      {detailsSheetOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-[72] bg-black/60 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4 font-sans antialiased"
            onClick={() => setDetailsSheetOpen(false)}
          >
            <motion.div
              initial={{ y: 28, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-md max-h-[84dvh] bg-white text-[#111827] rounded-t-3xl sm:rounded-3xl border border-black/[0.08] shadow-2xl flex flex-col overflow-hidden"
              style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 16px)" }}
              role="dialog"
              aria-modal="true"
              aria-label="Challenge details"
            >
              {/* Drag handle (mobile) */}
              <div className="pt-2.5 pb-1 flex justify-center sm:hidden shrink-0">
                <span className="w-9 h-1 rounded-full bg-black/15" />
              </div>

              {/* Sheet Header */}
              <div className="px-5 py-3 border-b border-black/[0.06] flex items-start justify-between gap-3 shrink-0">
                <div className="min-w-0">
                  <h3 className="text-[15.5px] font-semibold text-[#111827] tracking-[-0.015em] leading-snug">
                    {battle.challengeTitle}
                  </h3>
                  <p className="text-[12px] text-[#6B7280] font-medium mt-0.5 capitalize tabular-nums">
                    {battle.skillName} · {battle.difficulty} · {battle.submissionFormat} · {minimalStatusLine}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDetailsSheetOpen(false)}
                  aria-label="Close details"
                  className="min-h-[38px] min-w-[38px] rounded-full flex items-center justify-center text-[#4B5563] hover:text-[#111827] hover:bg-black/[0.05] cursor-pointer shrink-0 -mr-1.5"
                >
                  <X className="w-4.5 h-4.5" />
                </button>
              </div>

              {/* Scrollable Sheet Body */}
              <div className="px-5 py-4 overflow-y-auto space-y-5">
                {/* Brief / Description */}
                {(battle.description || battle.referenceImageUrl) && (
                  <div className="space-y-2.5">
                    {battle.description && (
                      <p className="text-[13.5px] text-[#374151] leading-relaxed whitespace-pre-wrap">
                        {battle.description}
                      </p>
                    )}
                    {battle.referenceImageUrl && !brokenMedia[`sheet-ref-${battle.id}`] && (
                      <button
                        type="button"
                        onClick={() => {
                          setDetailsSheetOpen(false);
                          setZoomSlot("REF");
                        }}
                        className="block rounded-xl overflow-hidden border border-black/[0.08] bg-[#F3F4F6] max-w-[200px] cursor-zoom-in"
                      >
                        <img
                          src={battle.referenceImageUrl}
                          alt="Reference"
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setBrokenMedia((prev) => ({
                              ...prev,
                              [`sheet-ref-${battle.id}`]: true,
                            }))
                          }
                          className="w-full h-24 object-cover"
                        />
                      </button>
                    )}
                  </div>
                )}

                {/* Compact VS Participants & Submissions */}
                <div className="space-y-2">
                  <h4 className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#6B7280]">
                    Matchup
                  </h4>
                  <div className="divide-y divide-black/[0.06] rounded-2xl border border-black/[0.07] bg-[#FAFAFB] px-3.5">
                    {[
                      {
                        uid: battle.creatorId,
                        name: battle.creatorName,
                        handle: creatorHandle,
                        photo: battle.creatorPhoto,
                        sub: detail?.submissionA || null,
                        slot: "A" as const,
                        isWinner: isCreatorWinner,
                      },
                      ...(battle.opponentId
                        ? [
                            {
                              uid: battle.opponentId,
                              name: battle.opponentName || "Opponent",
                              handle: opponentHandle,
                              photo: battle.opponentPhoto,
                              sub: detail?.submissionB || null,
                              slot: "B" as const,
                              isWinner: isOpponentWinner,
                            },
                          ]
                        : []),
                    ].map((side) => {
                      const safeUrl = side.sub?.projectUrl
                        ? sanitizeExternalLink(side.sub.projectUrl)
                        : "";
                      return (
                        <div key={side.uid} className="py-3 space-y-1.5">
                          <div className="flex items-center justify-between gap-2.5">
                            <button
                              type="button"
                              onClick={() => {
                                setDetailsSheetOpen(false);
                                onCloseViewer();
                                onSelectUser(side.uid);
                              }}
                              className="flex items-center gap-2.5 min-w-0 text-left hover:opacity-80 cursor-pointer"
                            >
                              <UserAvatar
                                userId={side.uid}
                                src={side.photo}
                                name={side.name}
                                className="w-8 h-8 shrink-0 ring-1 ring-black/[0.08]"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[13px] font-semibold text-[#111827] truncate">
                                    {side.name}
                                  </span>
                                  {side.isWinner && (
                                    <span className="text-[11px] font-semibold text-[#163A63]">
                                      · Winner
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11.5px] text-[#6B7280] truncate">{side.handle}</p>
                              </div>
                            </button>

                            {side.sub?.submissionType === "text" && side.sub.projectText ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setDetailsSheetOpen(false);
                                  setExpandedTextSub({
                                    authorName: side.name,
                                    title: side.sub!.projectTitle,
                                    description: side.sub!.projectDescription,
                                    text: side.sub!.projectText || "",
                                  });
                                }}
                                className="text-[12px] font-semibold text-[#163A63] hover:underline inline-flex items-center gap-1 shrink-0 cursor-pointer"
                              >
                                <span>Read entry</span>
                                <ChevronRight className="w-3.5 h-3.5" />
                              </button>
                            ) : safeUrl ? (
                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[12px] font-semibold text-[#163A63] hover:underline inline-flex items-center gap-1 shrink-0"
                              >
                                <Link2 className="w-3 h-3" />
                                <span className="max-w-[96px] truncate">
                                  {getLinkHostname(safeUrl)}
                                </span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            ) : null}
                          </div>

                          {side.sub?.projectTitle && (
                            <p className="text-[12.5px] text-[#374151] pl-[42px] truncate">
                              {side.sub.projectTitle}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Vote Breakdown (for Voting / Judging / Completed Battles) */}
                {isShowcaseVisible && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h4 className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#6B7280]">
                        Votes
                      </h4>
                      <span className="text-[12px] font-medium text-[#6B7280] tabular-nums">
                        {battle.totalVotes} total
                      </span>
                    </div>

                    {canSeeVoteBreakdown ? (
                      <div className="space-y-2.5 rounded-2xl border border-black/[0.07] bg-[#FAFAFB] p-3.5">
                        <div className="h-2 w-full rounded-full bg-[#E5E7EB] overflow-hidden flex gap-0.5">
                          <div
                            style={{
                              width: `${
                                isCompleted && battle.finalScores
                                  ? battle.finalScores.finalScoreA
                                  : communityPercentages.pctA
                              }%`,
                            }}
                            className="h-full rounded-full bg-[#163A63] transition-all duration-300"
                          />
                          <div
                            style={{
                              width: `${
                                isCompleted && battle.finalScores
                                  ? battle.finalScores.finalScoreB
                                  : communityPercentages.pctB
                              }%`,
                            }}
                            className="h-full rounded-full bg-[#CBD5E1] transition-all duration-300"
                          />
                        </div>

                        <div className="flex items-center justify-between text-[12.5px] tabular-nums">
                          <span className="font-semibold text-[#111827]">
                            {creatorFirst} ·{" "}
                            {isCompleted && battle.finalScores
                              ? battle.finalScores.finalScoreA
                              : communityPercentages.pctA}
                            % ({battle.votesCountA || 0})
                          </span>
                          {battle.opponentId && (
                            <span className="font-semibold text-[#4B5563]">
                              {opponentFirst} ·{" "}
                              {isCompleted && battle.finalScores
                                ? battle.finalScores.finalScoreB
                                : communityPercentages.pctB}
                              % ({battle.votesCountB || 0})
                            </span>
                          )}
                        </div>
                      </div>
                    ) : (
                      <p className="text-[12.5px] text-[#6B7280] rounded-2xl border border-black/[0.07] bg-[#FAFAFB] px-3.5 py-3">
                        {isCompetitor
                          ? "Vote counts unlock when the 24-hour voting window closes."
                          : "Cast your vote on the challenge to reveal live counts."}
                      </p>
                    )}
                  </div>
                )}

                {/* Open Battle Studio for Submissions, Judging, or Management */}
                {(isCompetitor || isAssignedJudge || isAdmin || !isShowcaseVisible) && (
                  <button
                    type="button"
                    onClick={() => {
                      setDetailsSheetOpen(false);
                      setStudioModalOpen(true);
                    }}
                    className="w-full min-h-[42px] px-4 rounded-xl bg-[#F3F4F6] hover:bg-[#E5E7EB] text-[#111827] text-[13px] font-semibold inline-flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    <SlidersHorizontal className="w-4 h-4 text-[#163A63]" />
                    <span>Open Battle Studio & Controls</span>
                  </button>
                )}
              </div>
            </motion.div>
          </div>,
          document.body
        )}

      {/* FULL IMAGE LIGHTBOX */}
      {zoomSlot &&
        typeof document !== "undefined" &&
        (() => {
          const subAUrl =
            detail?.submissionA?.submissionType === "image"
              ? detail.submissionA.projectUrl || detail.submissionA.thumbnailUrl
              : battle.thumbnailA || "";
          const subBUrl =
            detail?.submissionB?.submissionType === "image"
              ? detail.submissionB.projectUrl || detail.submissionB.thumbnailUrl
              : battle.thumbnailB || "";
          const activeUrl =
            zoomSlot === "REF"
              ? battle.referenceImageUrl || ""
              : zoomSlot === "COVER_A"
              ? detail?.submissionA?.thumbnailUrl || battle.thumbnailA || ""
              : zoomSlot === "COVER_B"
              ? detail?.submissionB?.thumbnailUrl || battle.thumbnailB || ""
              : zoomSlot === "A"
              ? subAUrl
              : subBUrl;
          if (!activeUrl) return null;

          return createPortal(
            <div
              className="fixed inset-0 z-[75] bg-black/95 flex flex-col justify-between p-4 select-none"
              style={{
                paddingTop: "max(env(safe-area-inset-top, 0px), 16px)",
                paddingBottom: "max(env(safe-area-inset-bottom, 0px), 20px)",
              }}
              onClick={() => setZoomSlot(null)}
            >
              <div
                className="flex items-center justify-between gap-3 max-w-4xl w-full mx-auto"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-white truncate">
                    {battle.challengeTitle}
                  </p>
                  <p className="text-[12px] text-white/70 truncate">
                    {zoomSlot === "REF" || zoomSlot === "A" || zoomSlot === "COVER_A"
                      ? battle.creatorName
                      : battle.opponentName || "Opponent"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setZoomSlot(null)}
                  aria-label="Close full image"
                  className="w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="flex-1 flex items-center justify-center min-h-0 py-3">
                {brokenMedia[`zoom-${activeUrl}`] ? (
                  <div className="flex flex-col items-center gap-2 text-white/75 text-[13px]">
                    <ImageIcon className="w-6 h-6" />
                    <span>Preview could not be loaded</span>
                  </div>
                ) : (
                  <img
                    src={activeUrl}
                    alt={battle.challengeTitle}
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setBrokenMedia((prev) => ({ ...prev, [`zoom-${activeUrl}`]: true }))
                    }
                    onClick={(e) => e.stopPropagation()}
                    className="max-w-full max-h-full object-contain rounded-xl"
                  />
                )}
              </div>

              {(zoomSlot === "A" || zoomSlot === "B") && (subAUrl || subBUrl) && (
                <div
                  className="flex items-center justify-center gap-2 max-w-xs w-full mx-auto"
                  onClick={(e) => e.stopPropagation()}
                >
                  {subAUrl && (
                    <button
                      type="button"
                      onClick={() => setZoomSlot("A")}
                      className={`flex-1 min-h-[40px] rounded-xl px-3 text-[12.5px] font-semibold cursor-pointer transition ${
                        zoomSlot === "A"
                          ? "bg-white text-[#111827]"
                          : "bg-white/15 text-white hover:bg-white/25"
                      }`}
                    >
                      A · {creatorFirst}
                    </button>
                  )}
                  {subBUrl && (
                    <button
                      type="button"
                      onClick={() => setZoomSlot("B")}
                      className={`flex-1 min-h-[40px] rounded-xl px-3 text-[12.5px] font-semibold cursor-pointer transition ${
                        zoomSlot === "B"
                          ? "bg-white text-[#111827]"
                          : "bg-white/15 text-white hover:bg-white/25"
                      }`}
                    >
                      B · {opponentFirst}
                    </button>
                  )}
                </div>
              )}
            </div>,
            document.body
          );
        })()}

      {/* FULL WRITTEN ENTRY READER */}
      {expandedTextSub &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-[75] bg-black/65 backdrop-blur-xs flex items-center justify-center p-4 font-sans"
            onClick={() => setExpandedTextSub(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-2xl max-h-[85dvh] bg-white text-[#15202E] rounded-2xl border border-[#E2E8F0] shadow-2xl flex flex-col overflow-hidden"
            >
              <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h4 className="font-semibold text-[15px] text-[#15202E] truncate">
                    {expandedTextSub.title}
                  </h4>
                  <p className="text-[12px] text-[#526275]">By {expandedTextSub.authorName}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setExpandedTextSub(null)}
                  aria-label="Close"
                  className="w-9 h-9 rounded-full hover:bg-black/5 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-5 overflow-y-auto space-y-3">
                {expandedTextSub.description && (
                  <p className="text-[13px] text-[#526275] pb-3 border-b border-[#E2E8F0]">
                    {expandedTextSub.description}
                  </p>
                )}
                <div className="whitespace-pre-wrap text-[14px] leading-relaxed text-[#15202E]">
                  {expandedTextSub.text}
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* FULL BATTLE STUDIO / SUBMISSION / JUDGE SHEET */}
      {studioModalOpen && (
        <FaceOffBattleDetailModal
          battleId={battle.id}
          initialBattle={battle}
          currentUserId={currentUserId}
          currentUserEmail={currentUserEmail}
          currentUserProfile={currentUserProfile}
          onClose={() => setStudioModalOpen(false)}
          onSelectUser={(uid) => {
            setStudioModalOpen(false);
            onCloseViewer();
            onSelectUser(uid);
          }}
          onBattleMutated={(updated) => {
            setDetail((prev) => (prev ? { ...prev, battle: updated } : prev));
            onBattleMutated?.(updated);
          }}
          onRematch={onRematch}
          onViewRankings={onViewRankings}
        />
      )}
    </article>
  );
}
