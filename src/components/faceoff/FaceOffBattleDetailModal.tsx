import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  X,
  ArrowLeft,
  Clock,
  Trophy,
  Check,
  Upload,
  Loader2,
  ExternalLink,
  Award,
  ShieldCheck,
  Search,
  Lock,
  EyeOff,
  FileText,
  Link2,
  BadgeCheck,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  Image as ImageIcon,
  Share2,
  Pencil,
  MessageCircle,
  Heart,
  BarChart2,
  Bookmark,
} from "lucide-react";
import { motion } from "motion/react";
import { UserProfile } from "../../types";
import { resolveUserAvatarUrl } from "../../utils/avatar";
import { searchUsers } from "../../services/userSearchService";
import { isVerificationAdminEmail } from "../../utils/verificationAdmin";
import { sanitizeExternalLink } from "../../utils/urlSecurity";
import { canViewFaceOffVoteBreakdown } from "../../../server/faceOffLogic";
import {
  assignFaceOffJudges,
  cancelFaceOffBattle,
  castFaceOffVote,
  emitFaceOffBattleMutated,
  fetchFaceOffBattleDetail,
  fetchSingleFaceOffSubmission,
  finalizeFaceOffBattle,
  respondToFaceOffBattle,
  submitFaceOffJudgeScore,
  submitFaceOffProject,
  subscribeSavedFaceOffChallenges,
  toggleSaveFaceOffChallenge,
  uploadFaceOffImage,
  type FaceOffBattleDetail,
} from "../../services/faceOffService";
import {
  fetchFaceOffBattleLikedState,
  subscribeFaceOffCommentsAuth,
  toggleFaceOffBattleLike,
} from "../../services/faceOffCommentsService";
import type { FaceOffBattle, FaceOffSubmission } from "../../types/faceOff";
import { UserAvatar } from "../UserAvatar";
import FaceOffCommentsSheet from "./FaceOffCommentsSheet";
import FaceOffShareModal from "./FaceOffShareModal";

interface FaceOffBattleDetailModalProps {
  battleId: string;
  initialBattle?: FaceOffBattle | null;
  initialOpenComments?: boolean;
  onInitialOpenCommentsConsumed?: () => void;
  currentUserId: string;
  currentUserEmail?: string | null;
  currentUserProfile?: UserProfile | null;
  onClose: () => void;
  onSelectUser: (uid: string) => void;
  onBattleMutated?: (battle: FaceOffBattle) => void;
  onRematch?: (battle: FaceOffBattle) => void;
  onViewRankings?: () => void;
  embedded?: boolean;
  isNearViewport?: boolean;
  isActivePost?: boolean;
}

function formatCountdown(targetMs: number, nowMs: number): string {
  const diff = Math.max(0, targetMs - nowMs);
  if (diff <= 0) return "Ended";
  const totalSec = Math.floor(diff / 1000);
  const days = Math.floor(totalSec / 86400);
  const hrs = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (days > 0) return `${days}d ${hrs}h`;
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, "0")}m`;
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

function getLinkHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return "External Project";
  }
}

export default function FaceOffBattleDetailModal({
  battleId,
  initialBattle,
  initialOpenComments = false,
  onInitialOpenCommentsConsumed,
  currentUserId,
  currentUserEmail,
  currentUserProfile,
  onClose,
  onSelectUser,
  onBattleMutated,
  onRematch: _onRematch,
  onViewRankings: _onViewRankings,
  embedded = false,
  isNearViewport = true,
  isActivePost = true,
}: FaceOffBattleDetailModalProps) {
  const isAdmin = isVerificationAdminEmail(currentUserEmail);

  const [detail, setDetail] = useState<FaceOffBattleDetail | null>(() =>
    initialBattle && initialBattle.id === battleId
      ? {
          battle: initialBattle,
          submissionA: null,
          submissionB: null,
          myVote: null,
          judgeAssignments: [],
          judgeScores: [],
        }
      : null
  );
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [briefExpanded, setBriefExpanded] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [editingSubmittedEntry, setEditingSubmittedEntry] = useState(false);
  const [brokenMedia, setBrokenMedia] = useState<Record<string, boolean>>({});
  const [loadedMedia, setLoadedMedia] = useState<Record<string, boolean>>({});
  const [commentsSheetOpen, setCommentsSheetOpen] = useState(false);
  const [votesSheetOpen, setVotesSheetOpen] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [authUid, setAuthUid] = useState<string | null>(null);
  const [battleLiked, setBattleLiked] = useState(false);
  const [likeBusy, setLikeBusy] = useState(false);
  const [battleSaved, setBattleSaved] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);

  // Lightbox / Full Text Reader state
  const [zoomSlot, setZoomSlot] = useState<"A" | "B" | "REF" | "COVER_A" | "COVER_B" | null>(null);
  const [expandedTextSub, setExpandedTextSub] = useState<{
    authorName: string;
    title: string;
    description: string;
    text: string;
  } | null>(null);
  const [expandedBriefSub, setExpandedBriefSub] = useState<{
    authorName: string;
    title: string;
    description: string;
  } | null>(null);

  // Competitor Submission Form State
  const [projectTitle, setProjectTitle] = useState("");
  const [projectDescription, setProjectDescription] = useState("");
  const [projectUrl, setProjectUrl] = useState("");
  const [projectText, setProjectText] = useState("");
  const [thumbnailUrl, setThumbnailUrl] = useState("");
  const [uploadingThumb, setUploadingThumb] = useState(false);
  const [thumbPct, setThumbPct] = useState(0);
  const [uploadingProjectImg, setUploadingProjectImg] = useState(false);
  const [projImgPct, setProjImgPct] = useState(0);

  // Admin Judge Assignment State
  const [judgeSearch, setJudgeSearch] = useState("");
  const [judgeCandidates, setJudgeCandidates] = useState<UserProfile[]>([]);
  const [selectedJudges, setSelectedJudges] = useState<UserProfile[]>([]);
  const [searchingJudges, setSearchingJudges] = useState(false);

  // Judge Scorecard State
  const [judgeScoreA, setJudgeScoreA] = useState(8);
  const [judgeScoreB, setJudgeScoreB] = useState(8);
  const [judgeFeedback, setJudgeFeedback] = useState("");

  const submissionInitializedRef = useRef(false);
  const initialBattleRef = useRef(initialBattle);
  initialBattleRef.current = initialBattle;

  useEffect(() => {
    submissionInitializedRef.current = false;
    setEditingSubmittedEntry(false);
    setConfirmingCancel(false);
    setShareCopied(false);
    setBriefExpanded(false);
    setCommentsSheetOpen(false);
    setVotesSheetOpen(false);
    setBattleLiked(false);
  }, [battleId]);

  useEffect(() => {
    const unsub = subscribeFaceOffCommentsAuth((uid) => {
      setAuthUid(uid);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!isNearViewport || !battleId || !authUid || (currentUserId && authUid !== currentUserId)) {
      if (!authUid || (currentUserId && authUid !== currentUserId)) {
        setBattleLiked(false);
      }
      return;
    }
    let cancelled = false;
    void fetchFaceOffBattleLikedState(battleId, authUid).then((liked) => {
      if (!cancelled) setBattleLiked(liked);
    });
    return () => {
      cancelled = true;
    };
  }, [battleId, authUid, currentUserId, isNearViewport]);

  useEffect(() => {
    const uid = authUid || currentUserId;
    if (!isNearViewport || !uid || !battleId) {
      if (!uid || !battleId) setBattleSaved(false);
      return;
    }
    return subscribeSavedFaceOffChallenges(uid, {
      onData: ({ savedIds }) => {
        setBattleSaved(savedIds.has(battleId));
      },
    });
  }, [battleId, authUid, currentUserId, isNearViewport]);

  const loadDetail = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetchFaceOffBattleDetail(
          battleId,
          currentUserId,
          isAdmin,
          initialBattleRef.current
        );
        setDetail(res);
        if (!submissionInitializedRef.current) {
          const mySub =
            res.battle.creatorId === currentUserId
              ? res.submissionA
              : res.battle.opponentId === currentUserId
              ? res.submissionB
              : null;
          if (mySub) {
            setProjectTitle(mySub.projectTitle || "");
            setProjectDescription(mySub.projectDescription || "");
            setProjectUrl(mySub.projectUrl || "");
            setProjectText(mySub.projectText || "");
            setThumbnailUrl(mySub.thumbnailUrl || "");
            setEditingSubmittedEntry(false);
          }
          submissionInitializedRef.current = true;
        }
        if (res.judgeAssignments.length > 0) {
          setSelectedJudges(
            res.judgeAssignments.map((j) => ({
              uid: j.judgeId,
              fullName: j.judgeName,
              username: j.judgeUsername || "",
              photoUrl: j.judgePhoto || "",
            })) as UserProfile[]
          );
        }
      } catch (err: any) {
        setErrorMsg(err?.message || "Could not load Skill Face-Off.");
      } finally {
        setLoading(false);
      }
    },
    [battleId, currentUserId, isAdmin]
  );

  useEffect(() => {
    if (!isNearViewport) return;
    void loadDetail(false);
  }, [loadDetail, isNearViewport]);

  const didAutoOpenCommentsRef = useRef(false);
  useEffect(() => {
    if (!initialOpenComments || didAutoOpenCommentsRef.current) return;
    if (!detail?.battle || detail.battle.id !== battleId) return;
    const status = detail.battle.status;
    if (status === "voting" || status === "judging" || status === "completed") {
      didAutoOpenCommentsRef.current = true;
      setCommentsSheetOpen(true);
      onInitialOpenCommentsConsumed?.();
    }
  }, [initialOpenComments, detail?.battle, battleId, onInitialOpenCommentsConsumed]);

  // 1s ticker strictly for live deadline/voting countdown on the active post
  useEffect(() => {
    if (!isActivePost) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isActivePost]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (shareModalOpen) {
          e.stopImmediatePropagation();
          setShareModalOpen(false);
        } else if (votesSheetOpen) {
          e.stopImmediatePropagation();
          setVotesSheetOpen(false);
        } else if (commentsSheetOpen) {
          e.stopImmediatePropagation();
          setCommentsSheetOpen(false);
        } else if (zoomSlot) {
          e.stopImmediatePropagation();
          setZoomSlot(null);
        } else if (expandedTextSub) {
          e.stopImmediatePropagation();
          setExpandedTextSub(null);
        } else if (expandedBriefSub) {
          e.stopImmediatePropagation();
          setExpandedBriefSub(null);
        } else if (!embedded) {
          onClose();
        }
      } else if (zoomSlot === "A" && e.key === "ArrowRight") {
        setZoomSlot("B");
      } else if (zoomSlot === "B" && e.key === "ArrowLeft") {
        setZoomSlot("A");
      } else if (zoomSlot === "COVER_A" && e.key === "ArrowRight") {
        setZoomSlot("COVER_B");
      } else if (zoomSlot === "COVER_B" && e.key === "ArrowLeft") {
        setZoomSlot("COVER_A");
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    embedded,
    shareModalOpen,
    votesSheetOpen,
    commentsSheetOpen,
    zoomSlot,
    expandedTextSub,
    expandedBriefSub,
    onClose,
  ]);

  const battle = detail?.battle;
  const isCreator = battle?.creatorId === currentUserId;
  const isOpponent = battle?.opponentId === currentUserId;
  const isCompetitor = Boolean(isCreator || isOpponent);
  const isAssignedJudge = Boolean(battle?.judgeIds?.includes(currentUserId));
  const canFinalize = Boolean(isCompetitor || isAssignedJudge || isAdmin);
  const myJudgeScore = detail?.judgeScores?.find((s) => s.judgeId === currentUserId);
  const myExistingSubmission = isCreator
    ? detail?.submissionA || null
    : isOpponent
    ? detail?.submissionB || null
    : null;
  const busyAction = busyKey !== null;

  const votingEnded = Boolean(
    battle &&
      (battle.status === "completed" ||
        battle.status === "judging" ||
        (battle.votingEndsAtMs && nowMs >= battle.votingEndsAtMs))
  );

  const deadlinePassed = Boolean(
    battle &&
      ["open", "pending_invite", "submitting"].includes(battle.status) &&
      nowMs > battle.submissionDeadlineMs
  );

  // Blind vote privacy: hide vote counts & percentages until user voted (non-competitor) OR voting ended
  const canSeeVoteBreakdown = canViewFaceOffVoteBreakdown({
    isCompetitor,
    hasVoted: Boolean(detail?.myVote),
    votingEnded,
    status: battle?.status,
  });

  const communityPercentages = useMemo(() => {
    if (!battle) return { pctA: 50, pctB: 50 };
    const total = battle.totalVotes || 0;
    if (total === 0) return { pctA: 50, pctB: 50 };
    const pctA = Math.round((battle.votesCountA / total) * 100);
    return { pctA, pctB: 100 - pctA };
  }, [battle]);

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

  const handleCommentsCountChange = useCallback(
    (nextCount: number) => {
      setDetail((prev) => {
        if (!prev) return prev;
        if (prev.battle.commentsCount === nextCount) return prev;
        const nextBattle: FaceOffBattle = {
          ...prev.battle,
          commentsCount: nextCount,
        };
        emitFaceOffBattleMutated(nextBattle);
        onBattleMutated?.(nextBattle);
        return { ...prev, battle: nextBattle };
      });
    },
    [onBattleMutated]
  );

  const canAccessComments = Boolean(
    battle &&
      (battle.isPublic ||
        battle.status === "open" ||
        isCompetitor ||
        isAssignedJudge ||
        isAdmin)
  );

  const handleShareBattle = () => {
    if (!battle) return;
    setShareModalOpen(true);
  };

  const handleToggleBattleSave = async () => {
    if (!battle || saveBusy) return;
    const uid = authUid || currentUserId;
    if (!uid) {
      setErrorMsg("Please sign in to save challenges.");
      return;
    }
    const prevSaved = battleSaved;
    setSaveBusy(true);
    setErrorMsg(null);
    setBattleSaved(!prevSaved);
    try {
      const nextSaved = await toggleSaveFaceOffChallenge(uid, battle, prevSaved);
      setBattleSaved(nextSaved);
      setActionMsg(nextSaved ? "Saved to your Saved challenges." : "Removed from Saved challenges.");
    } catch (err: any) {
      setBattleSaved(prevSaved);
      setErrorMsg(err?.message || "Could not update saved state.");
    } finally {
      setSaveBusy(false);
    }
  };

  const handleToggleBattleLike = async () => {
    if (!battle || likeBusy) return;
    if (!authUid) {
      setErrorMsg("Please sign in to like this battle.");
      return;
    }

    const wasLiked = battleLiked;
    const prevLikes = Math.max(0, Math.floor(Number(battle.likesCount || 0)));
    const optimisticLikes = Math.max(0, prevLikes + (wasLiked ? -1 : 1));

    setLikeBusy(true);
    setErrorMsg(null);
    setBattleLiked(!wasLiked);
    setDetail((prev) =>
      prev
        ? {
            ...prev,
            battle: { ...prev.battle, likesCount: optimisticLikes },
          }
        : prev
    );

    try {
      const res = await toggleFaceOffBattleLike(battle.id);
      setBattleLiked(res.liked);
      setDetail((prev) => {
        if (!prev) return prev;
        const nextBattle: FaceOffBattle = {
          ...prev.battle,
          likesCount: res.likesCount,
        };
        emitFaceOffBattleMutated(nextBattle);
        onBattleMutated?.(nextBattle);
        return { ...prev, battle: nextBattle };
      });
    } catch (err: any) {
      setBattleLiked(wasLiked);
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              battle: { ...prev.battle, likesCount: prevLikes },
            }
          : prev
      );
      setErrorMsg(err?.message || "Could not update like.");
    } finally {
      setLikeBusy(false);
    }
  };

  const handleRespond = async (action: "accept" | "decline" | "join") => {
    if (!battle || busyAction) return;
    setBusyKey(action);
    setErrorMsg(null);
    try {
      const updated = await respondToFaceOffBattle(battle.id, action);
      setDetail((prev) => (prev ? { ...prev, battle: updated } : prev));
      onBattleMutated?.(updated);
      setActionMsg(
        action === "decline"
          ? "Challenge declined."
          : "You're in! Upload your project and cover thumbnail below."
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Action failed.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleCancel = async () => {
    if (!battle || busyAction) return;
    setBusyKey("cancel");
    setErrorMsg(null);
    try {
      const updated = await cancelFaceOffBattle(battle.id);
      onBattleMutated?.(updated);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not cancel battle.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleThumbUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setUploadingThumb(true);
    setThumbPct(10);
    try {
      const url = await uploadFaceOffImage(file, "thumbnail", setThumbPct);
      setThumbnailUrl(url);
    } catch (err: any) {
      setErrorMsg(err?.message || "Thumbnail upload failed.");
    } finally {
      setUploadingThumb(false);
      e.target.value = "";
    }
  };

  const handleProjectImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setUploadingProjectImg(true);
    setProjImgPct(10);
    try {
      const url = await uploadFaceOffImage(file, "submission", setProjImgPct);
      setProjectUrl(url);
    } catch (err: any) {
      setErrorMsg(err?.message || "Project image upload failed.");
    } finally {
      setUploadingProjectImg(false);
      e.target.value = "";
    }
  };

  const handleSubmitEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!battle || busyAction) return;
    setErrorMsg(null);
    setActionMsg(null);

    if (projectTitle.trim().length < 2) {
      setErrorMsg("Enter your project title.");
      return;
    }
    if (projectDescription.trim().length < 5) {
      setErrorMsg("Describe what you built or created.");
      return;
    }
    if (!thumbnailUrl) {
      setErrorMsg("A separate cover thumbnail is required for the Explore card.");
      return;
    }
    if (battle.submissionFormat === "image" && !projectUrl) {
      setErrorMsg("Please upload your actual project image.");
      return;
    }
    if (battle.submissionFormat === "link") {
      const clean = sanitizeExternalLink(projectUrl);
      if (!clean) {
        setErrorMsg("Please enter a valid GitHub, live demo, or external URL.");
        return;
      }
    }
    if (battle.submissionFormat === "text" && projectText.trim().length < 20) {
      setErrorMsg("Written submission must be at least 20 characters.");
      return;
    }

    setBusyKey("submit");
    try {
      const res = await submitFaceOffProject({
        battleId: battle.id,
        projectTitle: projectTitle.trim(),
        projectDescription: projectDescription.trim(),
        projectUrl: projectUrl.trim(),
        projectText: projectText.trim(),
        thumbnailUrl,
      });

      setDetail((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          battle: res.battle,
          submissionA: battle.creatorId === currentUserId ? res.submission : prev.submissionA,
          submissionB: battle.opponentId === currentUserId ? res.submission : prev.submissionB,
        };
      });
      setEditingSubmittedEntry(false);
      onBattleMutated?.(res.battle);
      setActionMsg(
        res.votingJustStarted
          ? "Both projects are live! 24h community voting has started."
          : "Project saved! Waiting for your opponent to submit."
      );

      if (res.votingJustStarted) {
        const otherUid =
          res.battle.creatorId === currentUserId ? res.battle.opponentId : res.battle.creatorId;
        if (otherUid) {
          void fetchSingleFaceOffSubmission(res.battle.id, otherUid).then((otherSub) => {
            if (!otherSub) return;
            setDetail((prev) =>
              prev
                ? {
                    ...prev,
                    submissionA:
                      res.battle.creatorId === otherUid ? otherSub : prev.submissionA,
                    submissionB:
                      res.battle.opponentId === otherUid ? otherSub : prev.submissionB,
                  }
                : prev
            );
          });
        }
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Submission failed.");
    } finally {
      setBusyKey(null);
    }
  };

  // Optimistic instant vote: UI updates immediately in <16ms, commits cleanly to Firestore
  const handleVote = async (targetCompetitorId: string) => {
    if (!battle || busyAction || detail?.myVote) return;
    const prevDetail = detail;
    const isA = targetCompetitorId === battle.creatorId;
    const optimisticBattle: FaceOffBattle = {
      ...battle,
      votesCountA: (battle.votesCountA || 0) + (isA ? 1 : 0),
      votesCountB: (battle.votesCountB || 0) + (isA ? 0 : 1),
      totalVotes: (battle.totalVotes || 0) + 1,
    };

    setBusyKey(`vote:${targetCompetitorId}`);
    setErrorMsg(null);
    setDetail((prev) =>
      prev ? { ...prev, battle: optimisticBattle, myVote: targetCompetitorId } : prev
    );
    setActionMsg("Vote recorded.");

    try {
      const res = await castFaceOffVote(battle.id, targetCompetitorId);
      setDetail((prev) => (prev ? { ...prev, battle: res.battle, myVote: res.myVote } : prev));
      onBattleMutated?.(res.battle);
    } catch (err: any) {
      setDetail(prevDetail);
      setActionMsg(null);
      setErrorMsg(err?.message || "Could not submit vote.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleFinalize = async () => {
    if (!battle || busyAction) return;
    setBusyKey("finalize");
    setErrorMsg(null);
    try {
      const res = await finalizeFaceOffBattle(battle.id);
      setDetail((prev) => (prev ? { ...prev, battle: res.battle } : prev));
      onBattleMutated?.(res.battle);
      if (res.awaitingJudges) {
        setActionMsg(
          `Voting closed. Waiting for ${3 - (res.judgeScoresCount || 0)} more approved judge(s).`
        );
      } else {
        setActionMsg("Official result & XP calculated.");
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not finalize battle.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleJudgeSearch = async (term: string) => {
    setJudgeSearch(term);
    if (term.trim().length < 2) {
      setJudgeCandidates([]);
      return;
    }
    setSearchingJudges(true);
    try {
      const users = await searchUsers(term.trim(), { limitCount: 10 });
      setJudgeCandidates(
        users.filter((u) => u.uid !== battle?.creatorId && u.uid !== battle?.opponentId)
      );
    } catch {
      // ignore
    } finally {
      setSearchingJudges(false);
    }
  };

  const handleAssignJudges = async () => {
    if (!battle || selectedJudges.length === 0 || busyAction) return;
    setBusyKey("assign-judges");
    setErrorMsg(null);
    try {
      const updated = await assignFaceOffJudges(
        battle.id,
        selectedJudges.map((j) => j.uid)
      );
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              battle: updated,
              judgeAssignments: selectedJudges.map((j) => ({
                judgeId: j.uid,
                judgeName: j.fullName,
                judgeUsername: j.username,
                judgePhoto: resolveUserAvatarUrl(j),
                assignedBy: currentUserId,
                assignedAtMs: Date.now(),
                scored: updated.judgeSubmittedIds?.includes(j.uid) || false,
              })),
            }
          : prev
      );
      onBattleMutated?.(updated);
      setActionMsg("Expert judges assigned.");
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not assign judges.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSubmitJudgeScore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!battle || busyAction) return;
    setBusyKey("judge-score");
    setErrorMsg(null);
    try {
      const res = await submitFaceOffJudgeScore(battle.id, judgeScoreA, judgeScoreB, judgeFeedback);
      setDetail((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          battle: res.battle,
          judgeScores: [
            ...prev.judgeScores.filter((s) => s.judgeId !== currentUserId),
            {
              judgeId: currentUserId,
              judgeName: "Your Scorecard",
              scoreA: Math.round(judgeScoreA * 10) / 10,
              scoreB: Math.round(judgeScoreB * 10) / 10,
              ...(judgeFeedback.trim() ? { feedback: judgeFeedback.trim() } : {}),
              submittedAtMs: Date.now(),
            },
          ],
          judgeAssignments: prev.judgeAssignments.map((a) =>
            a.judgeId === currentUserId ? { ...a, scored: true } : a
          ),
        };
      });
      onBattleMutated?.(res.battle);
      setActionMsg(
        res.finalized
          ? "Final judge score submitted — winner & XP calculated!"
          : "Judge scorecard recorded."
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not record judge scorecard.");
    } finally {
      setBusyKey(null);
    }
  };

  const renderPostMediaPane = (
    slot: "A" | "B",
    uid: string,
    name: string,
    sub: FaceOffSubmission | null
  ) => {
    const safeProjectLink = sub?.projectUrl ? sanitizeExternalLink(sub.projectUrl) : "";
    const displayImageUrl =
      sub?.submissionType === "image" ? sub.projectUrl || sub.thumbnailUrl : "";
    const subMediaKey = `sub-${slot}-${battle?.id}`;
    const linkMediaKey = `link-cover-${slot}-${battle?.id}`;
    const isSubMediaLoaded = Boolean(loadedMedia[subMediaKey]);
    const isLinkMediaLoaded = Boolean(loadedMedia[linkMediaKey]);

    return (
      <div className="relative bg-[#0E131B] aspect-[3/4] sm:aspect-[4/5] overflow-hidden select-none group">
        {sub ? (
          <>
            {sub.submissionType === "image" && displayImageUrl && (
              <button
                type="button"
                onClick={() => setZoomSlot(slot)}
                aria-label={`Inspect ${name}'s entry`}
                className="w-full h-full block relative cursor-zoom-in focus:outline-none"
              >
                {!isSubMediaLoaded && !brokenMedia[subMediaKey] && (
                  <div className="absolute inset-0 skeleton-shimmer" />
                )}
                {!brokenMedia[subMediaKey] ? (
                  <img
                    src={displayImageUrl}
                    alt={sub.projectTitle}
                    referrerPolicy="no-referrer"
                    onLoad={() =>
                      setLoadedMedia((prev) => ({ ...prev, [subMediaKey]: true }))
                    }
                    onError={() =>
                      setBrokenMedia((prev) => ({ ...prev, [subMediaKey]: true }))
                    }
                    className={`w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.015] ${
                      isSubMediaLoaded ? "opacity-100" : "opacity-0"
                    }`}
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 text-[#9CA3AF] text-[12px] px-3 text-center">
                    <ImageIcon className="w-5 h-5 text-[#9CA3AF]" strokeWidth={1.6} />
                    <span>Preview unavailable</span>
                  </div>
                )}
              </button>
            )}

            {sub.submissionType === "text" && sub.projectText && (
              <div className="w-full h-full bg-[#F9FAFB] p-3.5 sm:p-4 flex flex-col justify-between overflow-hidden">
                <div className="flex items-center justify-between gap-1 text-[11px] font-semibold text-[#163A63]">
                  <span className="inline-flex items-center gap-1">
                    <FileText className="w-3 h-3" strokeWidth={2} />
                    <span>Written</span>
                  </span>
                  {sub.thumbnailUrl && (
                    <button
                      type="button"
                      onClick={() => setZoomSlot(slot === "A" ? "COVER_A" : "COVER_B")}
                      className="text-[#4B5563] hover:text-[#111827] underline cursor-pointer"
                    >
                      Cover
                    </button>
                  )}
                </div>
                <p className="text-[12.5px] sm:text-[13px] text-[#111827] leading-[1.55] line-clamp-6 whitespace-pre-wrap my-1">
                  {sub.projectText}
                </p>
                <button
                  type="button"
                  onClick={() =>
                    setExpandedTextSub({
                      authorName: name,
                      title: sub.projectTitle,
                      description: sub.projectDescription,
                      text: sub.projectText || "",
                    })
                  }
                  className="text-[12px] font-semibold text-[#163A63] hover:underline text-left cursor-pointer"
                >
                  Read full entry →
                </button>
              </div>
            )}

            {sub.submissionType === "link" && (
              <div className="w-full h-full relative bg-[#161E29]">
                <button
                  type="button"
                  onClick={() => {
                    if (sub.thumbnailUrl) setZoomSlot(slot === "A" ? "COVER_A" : "COVER_B");
                  }}
                  className={`w-full h-full block ${sub.thumbnailUrl ? "cursor-zoom-in" : ""}`}
                >
                  {sub.thumbnailUrl && !isLinkMediaLoaded && !brokenMedia[linkMediaKey] && (
                    <div className="absolute inset-0 skeleton-shimmer" />
                  )}
                  {sub.thumbnailUrl && !brokenMedia[linkMediaKey] ? (
                    <img
                      src={sub.thumbnailUrl}
                      alt={`${sub.projectTitle} cover`}
                      referrerPolicy="no-referrer"
                      onLoad={() =>
                        setLoadedMedia((prev) => ({ ...prev, [linkMediaKey]: true }))
                      }
                      onError={() =>
                        setBrokenMedia((prev) => ({ ...prev, [linkMediaKey]: true }))
                      }
                      className={`w-full h-full object-cover ${
                        isLinkMediaLoaded ? "opacity-100" : "opacity-0"
                      }`}
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-white/80">
                      <Link2 className="w-6 h-6" strokeWidth={1.75} />
                    </div>
                  )}
                </button>

                {safeProjectLink && (
                  <a
                    href={safeProjectLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="absolute top-2.5 right-2.5 z-10 px-2.5 py-1 rounded-full bg-white/94 backdrop-blur-md text-[#111827] text-[11px] font-semibold inline-flex items-center gap-1 shadow-sm hover:bg-white"
                  >
                    <span className="max-w-[85px] truncate">{getLinkHostname(safeProjectLink)}</span>
                    <ExternalLink className="w-3 h-3 shrink-0" />
                  </a>
                )}
              </div>
            )}

            {/* Minimal Bottom Title Whisper */}
            {sub.submissionType !== "text" && sub.projectTitle && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 px-3 pb-2 pt-7 bg-gradient-to-t from-black/55 via-black/15 to-transparent">
                <p className="text-[11.5px] font-medium text-white/95 tracking-[-0.005em] truncate">
                  {sub.projectTitle}
                </p>
              </div>
            )}
          </>
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-center gap-1.5 px-3 text-[12px] text-[#9CA3AF]">
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin text-white/80" />
            ) : (
              <span>Hidden until both submit</span>
            )}
          </div>
        )}
      </div>
    );
  };

  const isShowcaseVisible =
    battle &&
    (battle.status === "voting" || battle.status === "judging" || battle.status === "completed");

  const statusText = battle
    ? battle.status === "voting"
      ? votingEnded
        ? "Ended"
        : "LIVE"
      : battle.status === "completed"
      ? "FINAL"
      : battle.status === "judging"
      ? "Judging"
      : battle.status === "submitting"
      ? deadlinePassed
        ? "Closed"
        : "Submitting"
      : battle.status === "pending_invite"
      ? deadlinePassed
        ? "Expired"
        : "Invited"
      : deadlinePassed
      ? "Expired"
      : "Open"
    : "";

  const headerTimerText = battle
    ? battle.status === "voting" && battle.votingEndsAtMs
      ? votingEnded
        ? ""
        : formatCountdown(battle.votingEndsAtMs, nowMs)
      : battle.status === "open" ||
        battle.status === "pending_invite" ||
        battle.status === "submitting"
      ? formatCountdown(battle.submissionDeadlineMs, nowMs)
      : ""
    : "";

  const renderBodyContent = () => (
    <>
      {loading && !battle ? (
        <div className="py-16 flex flex-col items-center justify-center gap-2.5 text-[#4B5563]">
          <Loader2 className="w-6 h-6 animate-spin text-[#111827]" />
          <span className="text-[13.5px]">Loading battle...</span>
        </div>
      ) : errorMsg && !battle ? (
        <div className="m-4 p-4 rounded-2xl bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[13.5px]">
          {errorMsg}
        </div>
      ) : battle ? (
        <>
              {errorMsg && (
                <div className="mx-3.5 mt-3 p-3 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[13px] font-medium">
                  {errorMsg}
                </div>
              )}
              {actionMsg && (
                <div className="mx-3.5 mt-3 px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] border border-black/[0.06] text-[#111827] text-[13px] font-medium flex items-center justify-between gap-2">
                  <span>{actionMsg}</span>
                  <button
                    type="button"
                    onClick={() => setActionMsg(null)}
                    className="w-7 h-7 rounded-lg hover:bg-black/[0.05] flex items-center justify-center text-[#4B5563] hover:text-[#111827] cursor-pointer shrink-0"
                    aria-label="Dismiss message"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* UNIFIED INSTAGRAM SOCIAL POST (LIVE / JUDGING / FINAL) */}
              {isShowcaseVisible && (() => {
                const isCompleted = battle.status === "completed" && Boolean(battle.finalScores);
                const isLiveVoting = battle.status === "voting" && !votingEnded;
                const isDraw = battle.winnerId === "draw";
                const isCreatorWinner = battle.winnerId === battle.creatorId;
                const isOpponentWinner = Boolean(battle.opponentId && battle.winnerId === battle.opponentId);

                const creatorFirst = battle.creatorName.split(" ")[0] || "Entry A";
                const opponentFirst = (battle.opponentName || "Opponent").split(" ")[0] || "Entry B";

                const likeCount = Math.max(0, Math.floor(Number(battle.likesCount || 0)));
                const commentCount = Math.max(0, Math.floor(Number(battle.commentsCount || 0)));

                const needsVoteControls =
                  !isCompleted &&
                  ((isLiveVoting && !isCompetitor && Boolean(battle.opponentId)) ||
                    (isLiveVoting && isCompetitor) ||
                    (battle.status === "voting" && votingEnded) ||
                    battle.status === "judging");

                return (
                  <article className="bg-white">
                    {/* 1. Post Header: Competitor Identities + Compact Consistent Status Indicators */}
                    <header className="px-4 py-3 border-b border-black/[0.05] flex items-center justify-between gap-2.5">
                      <div className="flex items-center gap-1.5 min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onSelectUser(battle.creatorId);
                          }}
                          className="flex items-center gap-1.5 min-w-0 group cursor-pointer"
                        >
                          <UserAvatar
                            userId={battle.creatorId}
                            src={battle.creatorPhoto}
                            name={battle.creatorName}
                            className={`w-8 h-8 shrink-0 ${
                              isCompleted && isCreatorWinner
                                ? "ring-2 ring-[#163A63]"
                                : "ring-1 ring-black/[0.08]"
                            }`}
                          />
                          <span className="text-[13.5px] font-semibold tracking-[-0.01em] text-[#111827] group-hover:underline truncate">
                            {creatorFirst}
                          </span>
                          {battle.creatorVerified && (
                            <BadgeCheck className="w-3.5 h-3.5 text-[#163A63] shrink-0" />
                          )}
                          {isCompleted && isCreatorWinner && (
                            <span className="inline-flex items-center px-1.5 py-[2px] rounded-md bg-[#EEF3FA] text-[#163A63] ring-1 ring-[#163A63]/15 text-[10px] font-semibold tracking-[0.02em] uppercase leading-none shrink-0">
                              <span>Winner</span>
                            </span>
                          )}
                        </button>

                        <span className="text-[11.5px] font-medium text-[#9CA3AF] shrink-0 px-0.5">
                          vs
                        </span>

                        {battle.opponentId && (
                          <button
                            type="button"
                            onClick={() => {
                              if (!battle.opponentId) return;
                              onClose();
                              onSelectUser(battle.opponentId);
                            }}
                            className="flex items-center gap-1.5 min-w-0 group cursor-pointer"
                          >
                            <UserAvatar
                              userId={battle.opponentId}
                              src={battle.opponentPhoto}
                              name={battle.opponentName || "Opponent"}
                              className={`w-8 h-8 shrink-0 ${
                                isCompleted && isOpponentWinner
                                  ? "ring-2 ring-[#163A63]"
                                  : "ring-1 ring-black/[0.08]"
                              }`}
                            />
                            <span className="text-[13.5px] font-semibold tracking-[-0.01em] text-[#111827] group-hover:underline truncate">
                              {opponentFirst}
                            </span>
                            {battle.opponentVerified && (
                              <BadgeCheck className="w-3.5 h-3.5 text-[#163A63] shrink-0" />
                            )}
                            {isCompleted && isOpponentWinner && (
                              <span className="inline-flex items-center px-1.5 py-[2px] rounded-md bg-[#EEF3FA] text-[#163A63] ring-1 ring-[#163A63]/15 text-[10px] font-semibold tracking-[0.02em] uppercase leading-none shrink-0">
                                <span>Winner</span>
                              </span>
                            )}
                          </button>
                        )}
                      </div>

                      {/* Compact & Consistent LIVE / FINAL Status */}
                      <div className="shrink-0 flex items-center gap-1.5 tabular-nums">
                        {isLiveVoting ? (
                          <div className="inline-flex items-center gap-1.5">
                            <span className="inline-flex items-center px-1.5 py-[3px] rounded-md bg-[#FEF2F2] text-[#DC2626] ring-1 ring-[#FECACA]/70 text-[10px] font-semibold tracking-[0.04em] leading-none">
                              <span>LIVE</span>
                            </span>
                            {headerTimerText && (
                              <span className="text-[11px] text-[#6B7280] font-medium">
                                {headerTimerText}
                              </span>
                            )}
                          </div>
                        ) : isCompleted ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-[3px] rounded-md bg-[#EEF3FA] text-[#163A63] ring-1 ring-[#163A63]/15 text-[10px] font-semibold tracking-[0.04em] leading-none">
                            <Trophy className="w-3 h-3 text-[#163A63]" strokeWidth={2.1} />
                            <span>{isDraw ? "DRAW" : "FINAL"}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-1.5 py-[3px] rounded-md bg-[#F3F4F6] text-[#4B5563] text-[10px] font-semibold tracking-[0.03em] uppercase leading-none">
                            <Clock className="w-3 h-3" />
                            <span>{statusText}</span>
                          </span>
                        )}
                      </div>
                    </header>

                    {/* 2. Visual Hero: Edge-to-Edge VS Comparison Given Maximum Priority */}
                    <div className="relative grid grid-cols-2 gap-[1.5px] bg-white">
                      {renderPostMediaPane("A", battle.creatorId, battle.creatorName, detail?.submissionA || null)}
                      {battle.opponentId
                        ? renderPostMediaPane(
                            "B",
                            battle.opponentId,
                            battle.opponentName || "Opponent",
                            detail?.submissionB || null
                          )
                        : null}

                      {battle.opponentId && (
                        <div className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10">
                          <span className="w-7 h-7 rounded-full bg-[#111827]/90 backdrop-blur-md ring-1 ring-white/30 text-white text-[9px] font-bold tracking-[0.08em] flex items-center justify-center shadow-[0_6px_16px_rgba(0,0,0,0.34)]">
                            VS
                          </span>
                        </div>
                      )}
                    </div>

                    {/* 3. Clean Action Row: Only Essential Actions (Like, Comment, Share, Save) */}
                    <div className="px-4 pt-2.5 pb-1 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-4">
                        <button
                          type="button"
                          disabled={likeBusy}
                          onClick={() => void handleToggleBattleLike()}
                          aria-label={battleLiked ? "Unlike battle" : "Like battle"}
                          className={`min-h-[36px] inline-flex items-center gap-1.5 text-[13px] font-semibold tabular-nums transition-transform active:scale-90 cursor-pointer disabled:opacity-60 ${
                            battleLiked
                              ? "text-[#ED4956]"
                              : "text-[#111827] hover:text-[#4B5563]"
                          }`}
                        >
                          <Heart
                            className="w-[21px] h-[21px]"
                            strokeWidth={1.75}
                            fill={battleLiked ? "currentColor" : "none"}
                          />
                          {likeCount > 0 && <span>{likeCount}</span>}
                        </button>

                        {canAccessComments && (
                          <button
                            type="button"
                            onClick={() => setCommentsSheetOpen(true)}
                            aria-label="Open battle comments"
                            className="min-h-[36px] inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#111827] hover:text-[#4B5563] tabular-nums transition-colors cursor-pointer"
                          >
                            <MessageCircle className="w-[21px] h-[21px]" strokeWidth={1.75} />
                            {commentCount > 0 && <span>{commentCount}</span>}
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={handleShareBattle}
                          aria-label="Share battle link"
                          className="min-h-[36px] inline-flex items-center justify-center text-[#111827] hover:text-[#4B5563] transition-colors cursor-pointer"
                        >
                          {shareCopied ? (
                            <Check className="w-[20px] h-[20px] text-[#163A63]" strokeWidth={2.1} />
                          ) : (
                            <Share2 className="w-[20px] h-[20px]" strokeWidth={1.75} />
                          )}
                        </button>
                      </div>

                      <button
                        type="button"
                        disabled={saveBusy}
                        onClick={() => void handleToggleBattleSave()}
                        aria-label={battleSaved ? "Remove from saved challenges" : "Save challenge"}
                        className={`min-h-[36px] min-w-[36px] inline-flex items-center justify-end transition-colors cursor-pointer ${
                          battleSaved ? "text-[#163A63]" : "text-[#111827] hover:text-[#4B5563]"
                        }`}
                      >
                        <Bookmark
                          className="w-[20px] h-[20px]"
                          strokeWidth={1.75}
                          fill={battleSaved ? "currentColor" : "none"}
                        />
                      </button>
                    </div>

                    {/* 4. Caption: Refined Typography & Hierarchy */}
                    <div className="px-4 pt-0.5 pb-3 space-y-1">
                      <p className="text-[13.5px] leading-[1.48] tracking-[-0.01em] text-[#111827]">
                        <span className="font-semibold text-[#111827] mr-1.5">
                          {battle.challengeTitle}
                        </span>
                        {battle.description && (
                          <span
                            className={`text-[#4B5563] font-normal ${
                              !briefExpanded ? "line-clamp-2 inline" : "whitespace-pre-wrap"
                            }`}
                          >
                            {battle.description}
                          </span>
                        )}
                      </p>

                      {(battle.referenceImageUrl || battle.description.length > 90) && (
                        <button
                          type="button"
                          onClick={() => setBriefExpanded((v) => !v)}
                          className="text-[12px] font-medium text-[#6B7280] hover:text-[#111827] cursor-pointer"
                        >
                          {briefExpanded ? "less" : "more"}
                        </button>
                      )}

                      {briefExpanded && battle.referenceImageUrl && !brokenMedia[`ref-brief-${battle.id}`] && (
                        <div className="mt-2 rounded-xl overflow-hidden border border-black/[0.07] max-w-[220px] bg-[#F4F5F7]">
                          <img
                            src={battle.referenceImageUrl}
                            alt="Challenge reference"
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setBrokenMedia((prev) => ({
                                ...prev,
                                [`ref-brief-${battle.id}`]: true,
                              }))
                            }
                            onClick={() => setZoomSlot("REF")}
                            className="w-full h-28 object-contain cursor-zoom-in"
                          />
                        </div>
                      )}
                    </div>

                    {/* 5. Live Voting / Finalize Controls (Only When Actionable) */}
                    {needsVoteControls && (
                      <div className="px-4 pb-3 pt-2.5 border-t border-black/[0.05] space-y-2">
                        {isLiveVoting && !isCompetitor && battle.opponentId ? (
                          <div className="grid grid-cols-2 gap-2.5">
                            {[
                              { uid: battle.creatorId, first: creatorFirst },
                              { uid: battle.opponentId, first: opponentFirst },
                            ].map((side) => {
                              const myVoted = detail?.myVote === side.uid;
                              const votedOther = Boolean(detail?.myVote && detail.myVote !== side.uid);
                              const votingThis = busyKey === `vote:${side.uid}`;
                              return (
                                <button
                                  key={side.uid}
                                  type="button"
                                  disabled={Boolean(detail?.myVote) || busyAction}
                                  onClick={() => void handleVote(side.uid)}
                                  className={`min-h-[42px] h-10.5 px-3 rounded-xl text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer disabled:cursor-default ${
                                    myVoted
                                      ? "bg-[#EEF3FA] text-[#163A63] ring-1 ring-[#163A63]/30"
                                      : votedOther
                                      ? "bg-[#F3F4F6] text-[#9CA3AF]"
                                      : "bg-[#163A63] hover:bg-[#0F2D4F] text-white shadow-[0_2px_8px_-2px_rgba(22,58,99,0.28)] active:scale-[0.98]"
                                  }`}
                                >
                                  {votingThis ? (
                                    <Loader2 className="w-4 h-4 animate-spin text-white" />
                                  ) : myVoted ? (
                                    <>
                                      <Check className="w-4 h-4 text-[#163A63]" strokeWidth={2.2} />
                                      <span className="truncate">Voted · {side.first}</span>
                                    </>
                                  ) : votedOther ? (
                                    <span className="truncate">{side.first}</span>
                                  ) : (
                                    <span className="truncate">Vote {side.first}</span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        ) : isLiveVoting && isCompetitor ? (
                          <p className="text-[12px] text-[#6B7280] text-center py-0.5 tabular-nums">
                            Voting ends in {formatCountdown(battle.votingEndsAtMs || 0, nowMs)}
                          </p>
                        ) : ((battle.status === "voting" && votingEnded) ||
                            (battle.status === "judging" && (detail?.judgeScores.length || 0) >= 3)) ? (
                          canFinalize ? (
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={() => void handleFinalize()}
                              className="w-full min-h-[42px] h-10.5 rounded-xl bg-[#163A63] hover:bg-[#0F2D4F] text-white text-[13px] font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                            >
                              {busyAction && <Loader2 className="w-4 h-4 animate-spin text-white" />}
                              <span>Finalize Official Result & Award XP</span>
                            </button>
                          ) : (
                            <p className="text-[12px] text-[#6B7280] text-center py-0.5">
                              Voting closed · Results finalizing shortly.
                            </p>
                          )
                        ) : battle.status === "judging" ? (
                          <p className="text-[12px] text-[#6B7280] text-center py-0.5">
                            Awaiting {3 - (detail?.judgeScores.length || 0)} more judge scorecard(s).
                          </p>
                        ) : null}
                      </div>
                    )}

                    {/* 6. Subtle Organized Secondary Details: Votes & Comments */}
                    <div className="px-4 py-2.5 bg-[#FAFAFB] border-t border-black/[0.05] flex items-center justify-between gap-3 text-[12px]">
                      <button
                        type="button"
                        onClick={() => setVotesSheetOpen(true)}
                        aria-label="View votes"
                        className="inline-flex items-center gap-1.5 font-medium text-[#163A63] hover:text-[#0F2D4F] transition-colors cursor-pointer tabular-nums"
                      >
                        <BarChart2 className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
                        <span>View votes</span>
                        <span className="text-[#9CA3AF]">·</span>
                        {canSeeVoteBreakdown ? (
                          <span className="text-[#6B7280] font-normal">
                            {battle.totalVotes} {battle.totalVotes === 1 ? "vote" : "votes"}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[#6B7280] font-normal">
                            <Lock className="w-3 h-3" strokeWidth={2} />
                            <span>Blind</span>
                          </span>
                        )}
                      </button>

                      {canAccessComments && (
                        <button
                          type="button"
                          onClick={() => setCommentsSheetOpen(true)}
                          className="font-medium text-[#6B7280] hover:text-[#111827] transition-colors cursor-pointer truncate tabular-nums"
                        >
                          {commentCount > 0
                            ? `View ${commentCount} ${commentCount === 1 ? "comment" : "comments"}`
                            : "Add comment"}
                        </button>
                      )}
                    </div>
                  </article>
                );
              })()}

              {/* PRE-VOTING UNIFIED MATCHUP SHEET */}
              {!isShowcaseVisible && (
                <div className="rounded-3xl bg-white border border-[#E3E9F2] divide-y divide-[#EAEFF6] overflow-hidden shadow-[0_2px_10px_-3px_rgba(27,67,112,0.06)]">
                  {/* 1. Clean Two-Column Matchup Stage */}
                  <div className="bg-[#F4F7FB] px-4 py-6 sm:p-7 space-y-5">
                    <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-2.5 sm:gap-5">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onSelectUser(battle.creatorId);
                        }}
                        className="flex flex-col items-center text-center min-w-0 cursor-pointer group"
                      >
                        <UserAvatar
                          userId={battle.creatorId}
                          src={battle.creatorPhoto}
                          name={battle.creatorName}
                          className="w-15 h-15 border-2 border-white shadow-[0_6px_16px_-6px_rgba(27,67,112,0.22)] shrink-0 transition-transform duration-200 group-hover:scale-[1.03]"
                        />
                        <div className="flex items-center justify-center gap-1 min-w-0 w-full mt-2.5">
                          <span className="text-[14px] font-semibold text-[#15202E] truncate transition-colors">
                            {battle.creatorName}
                          </span>
                          {battle.creatorVerified && (
                            <BadgeCheck className="w-3.5 h-3.5 text-[#1B4370] shrink-0" />
                          )}
                        </div>
                        <span className="text-[11.5px] text-[#526275] truncate max-w-full mt-0.5">
                          {battle.creatorUsername ? `@${battle.creatorUsername}` : "Challenger"}
                        </span>
                      </button>

                      <div className="pt-3.5 shrink-0 px-1">
                        <span className="w-10 h-10 rounded-full bg-[#1B4370] border-[2.5px] border-white text-white text-[11px] font-extrabold tracking-[0.07em] flex items-center justify-center shadow-[0_6px_18px_rgba(27,67,112,0.26)]">
                          VS
                        </span>
                      </div>

                      {battle.opponentId ? (
                        <button
                          type="button"
                          onClick={() => {
                            if (!battle.opponentId) return;
                            onClose();
                            onSelectUser(battle.opponentId);
                          }}
                          className="flex flex-col items-center text-center min-w-0 cursor-pointer group"
                        >
                          <UserAvatar
                            userId={battle.opponentId}
                            src={battle.opponentPhoto}
                            name={battle.opponentName || "Opponent"}
                            className="w-14 h-14 border-2 border-white shadow-xs shrink-0"
                          />
                          <div className="flex items-center justify-center gap-1 min-w-0 w-full mt-2.5">
                            <span className="text-[14px] font-semibold text-[#15202E] truncate transition-colors">
                              {battle.opponentName || "Opponent"}
                            </span>
                            {battle.opponentVerified && (
                              <BadgeCheck className="w-3.5 h-3.5 text-[#15202E] shrink-0" />
                            )}
                          </div>
                          <span className="text-[11.5px] text-[#526275] truncate max-w-full mt-0.5">
                            {battle.opponentUsername ? `@${battle.opponentUsername}` : "Opponent"}
                          </span>
                        </button>
                      ) : (
                        <div className="flex flex-col items-center text-center min-w-0">
                          <div className="w-14 h-14 rounded-full border border-dashed border-[#CBD5E1] bg-[#EBF1F8] flex items-center justify-center text-[#15202E] text-[16px] font-semibold shrink-0">
                            ?
                          </div>
                          <span className="text-[14px] font-semibold text-[#15202E] truncate max-w-full mt-2.5">
                            Open Spot
                          </span>
                          <span className="text-[11.5px] text-[#526275] truncate max-w-full mt-0.5">
                            Awaiting opponent
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Clean 3-Stage Duel Cadence */}
                    <div className="pt-3.5 border-t border-[#E2E8F0] flex items-center justify-between gap-2 text-[11px] sm:text-[11.5px]">
                      <span
                        className={
                          battle.status === "open" || battle.status === "pending_invite"
                            ? "font-semibold text-[#15202E]"
                            : "text-[#526275]"
                        }
                      >
                        1. {battle.status === "open" ? "Open Spot" : "Invite"}
                      </span>
                      <span className="text-[#CBD5E1]">·</span>
                      <span
                        className={
                          battle.status === "submitting"
                            ? "font-semibold text-[#15202E]"
                            : "text-[#526275]"
                        }
                      >
                        2. Blind Upload
                      </span>
                      <span className="text-[#CBD5E1]">·</span>
                      <span className="text-[#526275]">3. 24h Public Vote</span>
                    </div>
                  </div>

                  {/* 2. Challenge Brief & Specs */}
                  <div className="p-4 sm:p-5 space-y-3.5">
                    <div>
                      <p className="text-[12px] font-medium text-[#526275]">Brief</p>
                      <p className="text-[14px] text-[#15202E] leading-relaxed mt-1 whitespace-pre-wrap">
                        {battle.description}
                      </p>
                    </div>

                    {battle.referenceImageUrl && !brokenMedia[`ref-pre-${battle.id}`] && (
                      <div className="rounded-xl overflow-hidden border border-[#E2E8F0] max-w-xs bg-[#EBF1F8]">
                        <img
                          src={battle.referenceImageUrl}
                          alt="Challenge reference"
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setBrokenMedia((prev) => ({ ...prev, [`ref-pre-${battle.id}`]: true }))
                          }
                          onClick={() => setZoomSlot("REF")}
                          className="w-full h-36 object-contain cursor-zoom-in"
                        />
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[#526275] pt-2 border-t border-[#E2E8F0]">
                      <span>
                        Format:{" "}
                        <span className="font-medium text-[#15202E] capitalize">
                          {battle.submissionFormat}
                        </span>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Judging:{" "}
                        <span className="font-medium text-[#15202E]">
                          {battle.judgingMode === "community_plus_judges"
                            ? "Community + Judges"
                            : "Community Votes"}
                        </span>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        Closes in{" "}
                        <span className="font-medium text-[#15202E]">
                          {formatCountdown(battle.submissionDeadlineMs, nowMs)}
                        </span>
                      </span>
                    </div>
                  </div>

                  {/* 3. Balanced Action Footer */}
                  {battle.status === "pending_invite" && isOpponent && (
                    <div className="p-4 sm:px-5 space-y-3 bg-[#EBF1F8]">
                      <p className="text-[12.5px] text-[#526275]">
                        {deadlinePassed
                          ? "This invitation's submission window has expired."
                          : "Accept to unlock submissions and upload your entry."}
                      </p>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void handleRespond("decline")}
                          className="flex-1 ss-btn ss-btn-secondary ss-btn-lg"
                        >
                          {busyKey === "decline" ? "Declining..." : "Decline"}
                        </button>
                        {!deadlinePassed && (
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void handleRespond("accept")}
                            className="flex-[1.5] ss-btn ss-btn-primary ss-btn-lg"
                          >
                            {busyKey === "accept" ? "Accepting..." : "Accept Challenge"}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {battle.status === "open" && !isCreator && (
                    <div className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#EBF1F8]">
                      <p className="text-[12.5px] text-[#526275]">
                        {deadlinePassed
                          ? "The submission deadline for this open challenge has passed."
                          : `Step in as ${battle.creatorName}'s 1v1 opponent and upload your work.`}
                      </p>
                      {!deadlinePassed && (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void handleRespond("join")}
                          className="ss-btn ss-btn-primary ss-btn-lg shrink-0"
                        >
                          {busyKey === "join" ? "Joining..." : "Accept Challenge"}
                        </button>
                      )}
                    </div>
                  )}

                  {(battle.status === "pending_invite" || battle.status === "open") && isCreator && (
                    <div className="p-4 sm:px-5 space-y-3 bg-[#EBF1F8]">
                      <p className="text-[12.5px] text-[#526275]">
                        {deadlinePassed
                          ? "Submission window closed without an opponent."
                          : battle.status === "pending_invite"
                          ? `Waiting for ${battle.opponentName || "opponent"} to accept`
                          : "Share this invite link or wait for an open challenger"}
                      </p>
                      {confirmingCancel ? (
                        <div className="grid grid-cols-2 gap-2.5">
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => setConfirmingCancel(false)}
                            className="ss-btn ss-btn-secondary ss-btn-lg"
                          >
                            Keep
                          </button>
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void handleCancel()}
                            className="ss-btn ss-btn-destructive ss-btn-lg"
                          >
                            {busyKey === "cancel" ? "Cancelling..." : "Confirm Cancel"}
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => void handleShareBattle()}
                            className="flex-1 ss-btn ss-btn-primary ss-btn-lg"
                          >
                            {shareCopied ? (
                              <>
                                <Check className="w-4 h-4 text-white" />
                                <span>Link Copied</span>
                              </>
                            ) : (
                              <>
                                <Share2 className="w-4 h-4 text-white" />
                                <span>Invite Link</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => setConfirmingCancel(true)}
                            className="ss-btn ss-btn-destructive-soft ss-btn-lg shrink-0"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* SUBMISSION STUDIO (When status === "submitting") */}
              {battle.status === "submitting" && (
                <div className="space-y-3.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    {[
                      { name: battle.creatorName, uid: battle.creatorId, label: "Competitor A" },
                      {
                        name: battle.opponentName || "Opponent",
                        uid: battle.opponentId || "",
                        label: "Competitor B",
                      },
                    ].map((c) => {
                      const hasSub = battle.submittedUserIds.includes(c.uid);
                      return (
                        <div
                          key={c.uid}
                          className="p-3.5 rounded-2xl bg-white border border-[#E2E8F0] flex items-center justify-between gap-2 shadow-[0_1px_3px_rgba(27,67,112,0.04)]"
                        >
                          <div className="min-w-0">
                            <p className="text-[11px] text-[#526275]">{c.label}</p>
                            <p className="text-[13px] font-semibold text-[#15202E] truncate">
                              {c.name}
                            </p>
                          </div>
                          <span
                            className={`text-[11.5px] font-semibold shrink-0 ${
                              hasSub ? "text-[#15202E]" : "text-[#526275]"
                            }`}
                          >
                            {hasSub ? "Uploaded" : "Pending"}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {isCompetitor ? (
                    deadlinePassed ? (
                      <div className="p-5 rounded-2xl bg-white border border-[#E2E8F0] text-center space-y-1.5">
                        <Clock className="w-5 h-5 text-[#526275] mx-auto" />
                        <p className="text-[14px] font-display font-semibold text-[#15202E]">
                          Submission Deadline Passed
                        </p>
                        <p className="text-[12.5px] text-[#526275] max-w-md mx-auto">
                          {myExistingSubmission
                            ? "Your entry was saved, but the submission window closed before both competitors submitted."
                            : "The submission window for this battle has closed."}
                        </p>
                      </div>
                    ) : myExistingSubmission && !editingSubmittedEntry ? (
                      <div className="p-4 rounded-2xl bg-white border border-[#E2E8F0] space-y-3 shadow-[0_1px_3px_rgba(27,67,112,0.04)]">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-start gap-2.5 min-w-0">
                            <span className="w-8 h-8 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E] flex items-center justify-center shrink-0">
                              <Check className="w-4 h-4" />
                            </span>
                            <div className="min-w-0">
                              <h3 className="text-[14px] font-display font-semibold text-[#15202E]">
                                Your Entry Is Saved & Sealed
                              </h3>
                              <p className="text-[12px] text-[#526275] mt-0.5">
                                Waiting for {isCreator ? battle.opponentName || "your opponent" : battle.creatorName} to upload. Both entries reveal together for 24h voting.
                              </p>
                            </div>
                          </div>

                          {!myExistingSubmission.locked && (
                            <button
                              type="button"
                              onClick={() => setEditingSubmittedEntry(true)}
                              className="ss-btn ss-btn-secondary ss-btn-sm shrink-0"
                            >
                              <Pencil className="w-3.5 h-3.5 text-[#15202E]" />
                              <span>Edit</span>
                            </button>
                          )}
                        </div>

                        <div className="p-3 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center gap-3">
                          {myExistingSubmission.thumbnailUrl && !brokenMedia[`my-sub-${battle.id}`] ? (
                            <img
                              src={myExistingSubmission.thumbnailUrl}
                              alt="Your cover thumbnail"
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setBrokenMedia((prev) => ({ ...prev, [`my-sub-${battle.id}`]: true }))
                              }
                              className="w-14 h-14 rounded-lg object-cover border border-[#E2E8F0] shrink-0"
                            />
                          ) : (
                            <div className="w-14 h-14 rounded-lg bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center shrink-0">
                              <ImageIcon className="w-4 h-4 text-[#15202E]" />
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="text-[13px] font-semibold text-[#15202E] truncate">
                              {myExistingSubmission.projectTitle}
                            </p>
                            <p className="text-[12px] text-[#526275] line-clamp-2 mt-0.5">
                              {myExistingSubmission.projectDescription}
                            </p>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <form
                        onSubmit={handleSubmitEntry}
                        className="p-4 rounded-2xl bg-white border border-[#E2E8F0] space-y-4 shadow-[0_1px_3px_rgba(27,67,112,0.04)]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <h3 className="text-[14.5px] font-display font-semibold text-[#15202E]">
                              {myExistingSubmission ? "Update Your Project" : "Submit Your Project"}
                            </h3>
                            <p className="text-[12px] text-[#526275] mt-0.5">
                              Both entries remain private until both sides submit.
                            </p>
                          </div>
                          {myExistingSubmission ? (
                            <button
                              type="button"
                              onClick={() => setEditingSubmittedEntry(false)}
                              className="ss-btn ss-btn-secondary ss-btn-sm"
                            >
                              Cancel Edit
                            </button>
                          ) : (
                            <Lock className="w-4 h-4 text-[#526275] shrink-0" />
                          )}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-[12px] font-semibold text-[#15202E] mb-1">
                              Project Title
                            </label>
                            <input
                              type="text"
                              maxLength={120}
                              value={projectTitle}
                              onChange={(e) => setProjectTitle(e.target.value)}
                              placeholder="Name your creation..."
                              className="w-full h-11 px-3.5 rounded-xl bg-[#EBF1F8] border border-[#CBD5E1] text-[16px] sm:text-[13.5px] text-[#15202E] focus:outline-none focus:bg-white focus:border-[#1B4370]"
                            />
                          </div>

                          <div>
                            <label className="block text-[12px] font-semibold text-[#15202E] mb-1">
                              Short Description
                            </label>
                            <input
                              type="text"
                              maxLength={2000}
                              value={projectDescription}
                              onChange={(e) => setProjectDescription(e.target.value)}
                              placeholder="Approach, tools, and concept..."
                              className="w-full h-11 px-3.5 rounded-xl bg-[#EBF1F8] border border-[#CBD5E1] text-[16px] sm:text-[13.5px] text-[#15202E] focus:outline-none focus:bg-white focus:border-[#1B4370]"
                            />
                          </div>
                        </div>

                        {/* Project Entry & Cover Upload */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div className="space-y-2">
                            <label className="block text-[12px] font-semibold text-[#15202E]">
                              {battle.submissionFormat === "image"
                                ? "Project Image"
                                : battle.submissionFormat === "link"
                                ? "Project Link"
                                : "Written Entry"}
                            </label>

                            {battle.submissionFormat === "image" && (
                              <div className="space-y-2">
                                {projectUrl && !brokenMedia[`proj-preview-${projectUrl}`] && (
                                  <img
                                    src={projectUrl}
                                    alt="Project preview"
                                    referrerPolicy="no-referrer"
                                    onError={() =>
                                      setBrokenMedia((prev) => ({
                                        ...prev,
                                        [`proj-preview-${projectUrl}`]: true,
                                      }))
                                    }
                                    className="w-full h-28 object-cover rounded-xl border border-[#E2E8F0]"
                                  />
                                )}
                                <label className="flex items-center justify-center gap-2 h-11 rounded-xl border border-dashed border-[#CBD5E1] bg-[#EBF1F8] hover:bg-[#EBF1F8] text-[12.5px] font-semibold text-[#15202E] cursor-pointer transition">
                                  {uploadingProjectImg ? (
                                    <>
                                      <Loader2 className="w-4 h-4 animate-spin text-[#15202E]" />
                                      <span>Uploading ({projImgPct}%)...</span>
                                    </>
                                  ) : (
                                    <>
                                      <ImageIcon className="w-4 h-4 text-[#15202E]" />
                                      <span>{projectUrl ? "Replace Image" : "Upload Project"}</span>
                                    </>
                                  )}
                                  <input
                                    type="file"
                                    accept="image/png,image/jpeg,image/webp,image/gif"
                                    disabled={uploadingProjectImg}
                                    onChange={handleProjectImageUpload}
                                    className="hidden"
                                  />
                                </label>
                              </div>
                            )}

                            {battle.submissionFormat === "link" && (
                              <input
                                type="url"
                                value={projectUrl}
                                onChange={(e) => setProjectUrl(e.target.value)}
                                placeholder="https://github.com/..."
                                className="w-full h-11 px-3 rounded-xl bg-[#EBF1F8] border border-[#CBD5E1] text-[16px] sm:text-[13px] text-[#15202E] focus:outline-none focus:bg-white focus:border-[#1B4370]"
                              />
                            )}

                            {battle.submissionFormat === "text" && (
                              <textarea
                                rows={4}
                                maxLength={12000}
                                value={projectText}
                                onChange={(e) => setProjectText(e.target.value)}
                                placeholder="Write or paste your full creative entry..."
                                className="w-full p-2.5 rounded-xl bg-[#EBF1F8] border border-[#CBD5E1] text-[16px] sm:text-[13px] text-[#15202E] focus:outline-none focus:bg-white focus:border-[#1B4370] resize-none"
                              />
                            )}
                          </div>

                          <div className="space-y-2">
                            <div className="flex items-center justify-between">
                              <label className="text-[12px] font-semibold text-[#15202E]">
                                Cover Preview
                              </label>
                              <span className="text-[11px] text-[#526275]">Explore feed</span>
                            </div>
                            {thumbnailUrl && !brokenMedia[`thumb-preview-${thumbnailUrl}`] && (
                              <img
                                src={thumbnailUrl}
                                alt="Cover thumbnail preview"
                                referrerPolicy="no-referrer"
                                onError={() =>
                                  setBrokenMedia((prev) => ({
                                    ...prev,
                                    [`thumb-preview-${thumbnailUrl}`]: true,
                                  }))
                                }
                                className="w-full h-28 object-cover rounded-lg border border-[#E2E8F0]"
                              />
                            )}
                            <label className="flex items-center justify-center gap-2 h-11 rounded-xl border border-dashed border-[#CBD5E1] bg-white hover:bg-[#EBF1F8] text-[12.5px] font-semibold text-[#15202E] cursor-pointer">
                              {uploadingThumb ? (
                                <>
                                  <Loader2 className="w-4 h-4 animate-spin text-[#15202E]" />
                                  <span>Uploading ({thumbPct}%)...</span>
                                </>
                              ) : (
                                <>
                                  <Upload className="w-4 h-4 text-[#15202E]" />
                                  <span>{thumbnailUrl ? "Change Cover" : "Upload Cover"}</span>
                                </>
                              )}
                              <input
                                type="file"
                                accept="image/png,image/jpeg,image/webp,image/gif"
                                disabled={uploadingThumb}
                                onChange={handleThumbUpload}
                                className="hidden"
                              />
                            </label>
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={busyAction || uploadingThumb || uploadingProjectImg}
                          className="w-full ss-btn ss-btn-primary ss-btn-lg"
                        >
                          {busyKey === "submit" ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin text-white" />
                              <span>Saving Entry...</span>
                            </>
                          ) : (
                            <>
                              <Check className="w-4 h-4 text-white" />
                              <span>{myExistingSubmission ? "Save Changes" : "Submit Entry"}</span>
                            </>
                          )}
                        </button>
                      </form>
                    )
                  ) : (
                    <div className="p-5 rounded-2xl bg-white border border-[#E2E8F0] text-center text-[13px] text-[#526275]">
                      {deadlinePassed
                        ? "The submission window for this battle has closed."
                        : "Both competitors are preparing their submissions. Voting launches once both upload."}
                    </div>
                  )}
                </div>
              )}

              {/* OPTIONAL EXPERT JUDGES PANEL */}
              {battle.judgingMode === "community_plus_judges" && (
                <div className="p-4 sm:p-5 rounded-2xl bg-white border border-[#E2E8F0] space-y-3 shadow-[0_1px_3px_rgba(27,67,112,0.04)]">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-[#15202E]" />
                      <h3 className="text-[13.5px] font-display font-semibold text-[#15202E]">
                        Expert Judges ({detail?.judgeScores.length || 0}/3 Scored)
                      </h3>
                    </div>
                    <span className="text-[11.5px] text-[#526275]">30% Weight</span>
                  </div>

                  {detail?.judgeAssignments.length ? (
                    <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12px]">
                      {detail.judgeAssignments.map((j) => (
                        <span key={j.judgeId} className="text-[#15202E] font-medium">
                          {j.judgeName}{" "}
                          <span className={j.scored ? "text-[#15202E]" : "text-[#526275]"}>
                            ({j.scored ? "Scored" : "Pending"})
                          </span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[12px] text-[#526275]">No approved judges assigned yet.</p>
                  )}

                  {isAdmin && battle.status !== "completed" && (
                    <div className="p-3.5 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] space-y-2.5">
                      <p className="text-[12px] font-semibold text-[#15202E]">
                        Assign Approved Judges (Max 3)
                      </p>
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-[#526275] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={judgeSearch}
                          onChange={(e) => void handleJudgeSearch(e.target.value)}
                          placeholder="Search user to assign as judge..."
                          className="w-full h-9 pl-9 pr-8 rounded-lg bg-white border border-[#CBD5E1] text-[12.5px] text-[#15202E] focus:outline-none focus:border-[#1B4370]"
                        />
                        {searchingJudges && (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#15202E] absolute right-3 top-1/2 -translate-y-1/2" />
                        )}
                      </div>

                      {judgeCandidates.length > 0 && (
                        <div className="max-h-32 overflow-y-auto divide-y divide-[#E2E8F0] bg-white rounded-lg border border-[#E2E8F0]">
                          {judgeCandidates.map((u) => {
                            const already = selectedJudges.some((s) => s.uid === u.uid);
                            return (
                              <button
                                key={u.uid}
                                type="button"
                                onClick={() => {
                                  if (already || selectedJudges.length >= 3) return;
                                  setSelectedJudges((prev) => [...prev, u]);
                                  setJudgeCandidates([]);
                                  setJudgeSearch("");
                                }}
                                className="w-full py-2 px-3 flex items-center justify-between text-left hover:bg-[#EBF1F8] text-[12px] cursor-pointer"
                              >
                                <span className="text-[#15202E] font-medium">
                                  {u.fullName}{" "}
                                  <span className="text-[#526275]">@{u.username}</span>
                                </span>
                                <span className="text-[#15202E] font-semibold">
                                  {already ? "Added" : "Add"}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {selectedJudges.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {selectedJudges.map((j) => (
                            <span
                              key={j.uid}
                              className="px-2.5 py-1 rounded-lg bg-white border border-[#CBD5E1] text-[#15202E] text-[11.5px] inline-flex items-center gap-1.5"
                            >
                              {j.fullName}
                              <button
                                type="button"
                                onClick={() =>
                                  setSelectedJudges((prev) => prev.filter((x) => x.uid !== j.uid))
                                }
                                className="text-[#526275] hover:text-[#15202E] cursor-pointer"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}

                      <button
                        type="button"
                        disabled={busyAction || selectedJudges.length === 0}
                        onClick={() => void handleAssignJudges()}
                        className="ss-btn ss-btn-secondary ss-btn-sm"
                      >
                        {busyKey === "assign-judges" ? "Saving..." : "Save Judges"}
                      </button>
                    </div>
                  )}

                  {isAssignedJudge &&
                    !myJudgeScore &&
                    ["voting", "judging"].includes(battle.status) && (
                      <form
                        onSubmit={handleSubmitJudgeScore}
                        className="p-3.5 rounded-xl bg-[#EBF1F8] border border-[#CBD5E1] space-y-3"
                      >
                        <div className="flex items-center gap-2">
                          <Award className="w-4 h-4 text-[#15202E]" />
                          <span className="text-[13px] font-semibold text-[#15202E]">
                            Submit Official Judge Scorecard (0–10)
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-[11.5px] text-[#526275] mb-1 truncate">
                              {battle.creatorName} ({judgeScoreA}/10)
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={10}
                              step={0.5}
                              value={judgeScoreA}
                              onChange={(e) => setJudgeScoreA(Number(e.target.value))}
                              className="w-full h-10 px-3 rounded-lg bg-white border border-[#CBD5E1] text-[#15202E] text-[13.5px] tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="block text-[11.5px] text-[#526275] mb-1 truncate">
                              {battle.opponentName || "Opponent"} ({judgeScoreB}/10)
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={10}
                              step={0.5}
                              value={judgeScoreB}
                              onChange={(e) => setJudgeScoreB(Number(e.target.value))}
                              className="w-full h-10 px-3 rounded-lg bg-white border border-[#CBD5E1] text-[#15202E] text-[13.5px] tabular-nums"
                            />
                          </div>
                        </div>

                        <textarea
                          rows={2}
                          maxLength={500}
                          value={judgeFeedback}
                          onChange={(e) => setJudgeFeedback(e.target.value)}
                          placeholder="Optional judge critique..."
                          className="w-full p-2.5 rounded-lg bg-white border border-[#CBD5E1] text-[12.5px] text-[#15202E] resize-none"
                        />

                        <button
                          type="submit"
                          disabled={busyAction}
                          className="ss-btn ss-btn-primary ss-btn-md"
                        >
                          {busyKey === "judge-score" ? "Submitting..." : "Submit Scorecard"}
                        </button>
                      </form>
                    )}

                  {detail?.judgeScores.length ? (
                    <div className="space-y-2">
                      {detail.judgeScores.map((s) => (
                        <div
                          key={s.judgeId}
                          className="p-2.5 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] text-[12px] space-y-1"
                        >
                          <div className="flex items-center justify-between font-semibold text-[#15202E]">
                            <span>{s.judgeName}</span>
                            <span className="text-[#15202E] tabular-nums">
                              A: {s.scoreA}/10 · B: {s.scoreB}/10
                            </span>
                          </div>
                          {s.feedback && <p className="text-[#526275]">{s.feedback}</p>}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}

              {!isShowcaseVisible && canAccessComments && (
                <button
                  type="button"
                  onClick={() => setCommentsSheetOpen(true)}
                  className="w-full rounded-2xl bg-white border border-[#E5E8EE] hover:border-[#CBD5E1] px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <MessageCircle className="w-4.5 h-4.5 text-[#1B4370] shrink-0" strokeWidth={1.9} />
                    <span className="text-[13px] font-semibold text-[#15202E]">
                      Comments ({Math.max(0, Math.floor(Number(battle.commentsCount || 0)))})
                    </span>
                  </div>
                  <span className="text-[12px] font-semibold text-[#1B4370] shrink-0">Open</span>
                </button>
              )}
            </>
          ) : null}
    </>
  );

  const modalTree = (
    <>
      {embedded ? (
        <div
          className={`w-full max-w-[540px] mx-auto ${
            isShowcaseVisible ? "bg-white" : "bg-[#FAFAFA]"
          } font-sans antialiased text-[#111827] rounded-2xl sm:rounded-3xl border border-black/[0.08] shadow-[0_2px_12px_-4px_rgba(17,24,39,0.08)] overflow-hidden`}
          data-embedded-battle-id={battleId}
        >
          {!isShowcaseVisible && battle && (
            <div className="px-4 pt-3.5 pb-1 flex items-center justify-between gap-2 bg-white border-b border-black/[0.06]">
              <div className="min-w-0 flex items-center gap-2">
                <span className="text-[13.5px] font-semibold text-[#111827] truncate">
                  {battle.skillName}
                </span>
                <span className="text-[11.5px] text-[#6B7280] font-medium shrink-0">
                  · {battle.difficulty}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void loadDetail(false)}
                className="min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center text-[#4B5563] hover:text-[#111827] hover:bg-black/[0.05] transition-colors cursor-pointer shrink-0"
                aria-label="Refresh battle"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin text-[#111827]" : ""}`} />
              </button>
            </div>
          )}
          <div className={isShowcaseVisible ? "p-0" : "px-3.5 sm:px-5 py-3.5 space-y-3.5"}>
            {renderBodyContent()}
          </div>
        </div>
      ) : (
        <div
          className="fixed inset-0 z-[62] bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={onClose}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full h-full sm:h-auto sm:max-h-[92dvh] sm:max-w-[540px] ${
              isShowcaseVisible ? "bg-white" : "bg-[#FAFAFA]"
            } font-sans antialiased text-[#111827] sm:rounded-3xl border border-black/[0.08] shadow-2xl flex flex-col overflow-hidden`}
            role="dialog"
            aria-modal="true"
            aria-label="Skill Face-Off Battle Detail"
          >
            {/* Clean Apple × Instagram Top Bar */}
            <div
              className="px-2.5 sm:px-3.5 py-1.5 bg-white/95 backdrop-blur-md border-b border-black/[0.06] flex items-center justify-between gap-2 shrink-0"
              style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 8px)" }}
            >
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[#111827] hover:bg-black/[0.05] active:scale-95 transition-all cursor-pointer shrink-0"
                aria-label="Back to Explore"
              >
                <ArrowLeft className="w-5 h-5" strokeWidth={1.9} />
              </button>

              <div className="min-w-0 flex-1 text-center">
                <h2 className="text-[15px] font-semibold text-[#111827] tracking-[-0.015em] truncate leading-tight">
                  {battle ? battle.skillName : "Skill Face-Off"}
                </h2>
                {battle && (
                  <p className="text-[11.5px] text-[#6B7280] font-medium truncate">
                    {battle.difficulty}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={() => void loadDetail(false)}
                className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[#4B5563] hover:text-[#111827] hover:bg-black/[0.05] active:scale-95 transition-all cursor-pointer shrink-0"
                aria-label="Refresh battle"
              >
                <RefreshCw
                  className={`w-[18px] h-[18px] ${loading ? "animate-spin text-[#111827]" : ""}`}
                  strokeWidth={1.85}
                />
              </button>
            </div>

            {/* Main Scroll Area */}
            <div
              className={`flex-1 overflow-y-auto ${
                isShowcaseVisible ? "p-0" : "px-3.5 sm:px-5 py-3.5 space-y-3.5"
              }`}
            >
              {renderBodyContent()}
            </div>
          </div>
        </div>
      )}

      {battle && canAccessComments && (
        <FaceOffCommentsSheet
          isOpen={commentsSheetOpen}
          onClose={() => setCommentsSheetOpen(false)}
          battleId={battle.id}
          commentsCount={battle.commentsCount}
          currentUserId={currentUserId}
          currentUserEmail={currentUserEmail}
          currentUserHint={currentUserHint}
          onSelectUser={(uid) => {
            onClose();
            onSelectUser(uid);
          }}
          onCommentsCountChange={handleCommentsCountChange}
        />
      )}

      {/* Compact Vote Breakdown Bottom Sheet */}
      {battle && votesSheetOpen && (() => {
        const isCompleted = battle.status === "completed" && Boolean(battle.finalScores);
        const isDraw = battle.winnerId === "draw";
        const isCreatorWinner = isCompleted && battle.winnerId === battle.creatorId;
        const isOpponentWinner = isCompleted && Boolean(battle.opponentId && battle.winnerId === battle.opponentId);
        const creatorFirst = battle.creatorName.split(" ")[0] || "Entry A";
        const opponentFirst = (battle.opponentName || "Opponent").split(" ")[0] || "Entry B";
        const pctA = isCompleted && battle.finalScores
          ? battle.finalScores.finalScoreA
          : communityPercentages.pctA;
        const pctB = isCompleted && battle.finalScores
          ? battle.finalScores.finalScoreB
          : communityPercentages.pctB;
        const xpA = battle.finalScores?.xpAwarded.creator ?? 0;
        const xpB = battle.finalScores?.xpAwarded.opponent ?? 0;

        return (
          <div
            className="fixed inset-0 z-[64] bg-black/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
            onClick={() => setVotesSheetOpen(false)}
          >
            <motion.div
              initial={{ y: 28, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-md bg-white text-[#111827] font-sans antialiased rounded-t-3xl sm:rounded-3xl border border-black/[0.08] shadow-2xl overflow-hidden"
              style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 18px)" }}
              role="dialog"
              aria-modal="true"
              aria-label="Vote breakdown"
            >
              <div className="pt-2.5 pb-1 flex justify-center sm:hidden">
                <span className="w-9 h-1 rounded-full bg-black/15" />
              </div>

              <div className="px-5 py-3 border-b border-black/[0.06] flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-[15px] font-semibold text-[#111827] tracking-[-0.015em]">
                    Vote Breakdown
                  </h3>
                  <p className="text-[12px] text-[#6B7280] tabular-nums">
                    {battle.totalVotes} total {battle.totalVotes === 1 ? "vote" : "votes"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setVotesSheetOpen(false)}
                  aria-label="Close votes"
                  className="min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-[#4B5563] hover:text-[#111827] hover:bg-black/[0.05] transition-colors cursor-pointer"
                >
                  <X className="w-4.5 h-4.5" />
                </button>
              </div>

              <div className="px-5 py-4 space-y-4">
                {canSeeVoteBreakdown ? (
                  <>
                    <div className="h-2 w-full rounded-full bg-[#EAECEF] overflow-hidden flex gap-0.5">
                      <motion.div
                        initial={{ width: 0 }}
                        animate={{ width: `${pctA}%` }}
                        transition={{ duration: 0.45, ease: "easeOut" }}
                        className={`h-full rounded-full ${
                          isCreatorWinner || isDraw || !isCompleted ? "bg-[#163A63]" : "bg-[#9CA3AF]"
                        }`}
                      />
                      <motion.div
                        initial={{ width: 0 }}
                        animate={{ width: `${pctB}%` }}
                        transition={{ duration: 0.45, ease: "easeOut" }}
                        className={`h-full rounded-full ${
                          isOpponentWinner || isDraw ? "bg-[#163A63]" : "bg-[#CBD5E1]"
                        }`}
                      />
                    </div>

                    <div className="divide-y divide-black/[0.06]">
                      {[
                        {
                          uid: battle.creatorId,
                          name: battle.creatorName,
                          first: creatorFirst,
                          photo: battle.creatorPhoto,
                          votes: battle.votesCountA || 0,
                          pct: pctA,
                          isWinner: isCreatorWinner,
                          xp: xpA,
                        },
                        ...(battle.opponentId
                          ? [
                              {
                                uid: battle.opponentId,
                                name: battle.opponentName || "Opponent",
                                first: opponentFirst,
                                photo: battle.opponentPhoto,
                                votes: battle.votesCountB || 0,
                                pct: pctB,
                                isWinner: isOpponentWinner,
                                xp: xpB,
                              },
                            ]
                          : []),
                      ].map((row) => (
                        <div
                          key={row.uid}
                          className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <UserAvatar
                              userId={row.uid}
                              src={row.photo}
                              name={row.name}
                              className={`w-9 h-9 shrink-0 ${
                                row.isWinner ? "ring-2 ring-[#163A63]" : "ring-1 ring-black/[0.08]"
                              }`}
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-[13.5px] font-semibold text-[#111827] truncate">
                                  {row.name}
                                </span>
                                {row.isWinner && (
                                  <span className="px-1.5 py-[1px] rounded-md bg-[#EEF3FA] text-[#163A63] text-[10px] font-semibold shrink-0">
                                    Winner
                                  </span>
                                )}
                              </div>
                              <p className="text-[12px] text-[#6B7280] tabular-nums">
                                {row.votes} {row.votes === 1 ? "vote" : "votes"}
                                {isCompleted && row.xp > 0 ? ` · +${row.xp} XP` : ""}
                              </p>
                            </div>
                          </div>

                          <span
                            className={`text-[17px] font-semibold tabular-nums shrink-0 ${
                              row.isWinner || !isCompleted ? "text-[#163A63]" : "text-[#6B7280]"
                            }`}
                          >
                            {row.pct}%
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="py-4 text-center space-y-1.5">
                    <div className="w-9 h-9 rounded-full bg-[#F3F4F6] text-[#163A63] flex items-center justify-center mx-auto">
                      <Lock className="w-4 h-4" />
                    </div>
                    <p className="text-[13.5px] font-semibold text-[#111827]">
                      Blind voting active
                    </p>
                    <p className="text-[12.5px] text-[#6B7280]">
                      {isCompetitor
                        ? "Vote counts unlock when the 24-hour voting window closes."
                        : "Cast your vote on the post to reveal live counts and percentages."}
                    </p>
                  </div>
                )}
              </div>
            </motion.div>
          </div>
        );
      })()}

      {/* Fullscreen Project Image Lightbox (with quick Entry A / Entry B switcher & Vote action) */}
      {zoomSlot && (() => {
        const subAUrl =
          detail?.submissionA?.submissionType === "image"
            ? detail.submissionA.projectUrl || detail.submissionA.thumbnailUrl
            : "";
        const subBUrl =
          detail?.submissionB?.submissionType === "image"
            ? detail.submissionB.projectUrl || detail.submissionB.thumbnailUrl
            : "";
        const activeZoomUrl =
          zoomSlot === "REF"
            ? battle?.referenceImageUrl || ""
            : zoomSlot === "COVER_A"
            ? detail?.submissionA?.thumbnailUrl || ""
            : zoomSlot === "COVER_B"
            ? detail?.submissionB?.thumbnailUrl || ""
            : zoomSlot === "A"
            ? subAUrl
            : subBUrl;
        if (!activeZoomUrl) return null;

        const isSlotA = zoomSlot === "A" || zoomSlot === "COVER_A";
        const isSlotB = zoomSlot === "B" || zoomSlot === "COVER_B";
        const activeCompetitorId = isSlotA ? battle?.creatorId : isSlotB ? battle?.opponentId : null;
        const activeFirstName = isSlotA
          ? (battle?.creatorName || "Entry A").split(" ")[0]
          : (battle?.opponentName || "Entry B").split(" ")[0];

        const activeAuthor =
          zoomSlot === "REF"
            ? "Challenge Reference"
            : isSlotA
            ? battle?.creatorName || "Entry A"
            : battle?.opponentName || "Entry B";
        const activeTitle =
          zoomSlot === "REF"
            ? battle?.challengeTitle || ""
            : isSlotA
            ? detail?.submissionA?.projectTitle || ""
            : detail?.submissionB?.projectTitle || "";

        const canVoteFromLightbox = Boolean(
          battle?.status === "voting" &&
            !votingEnded &&
            !isCompetitor &&
            activeCompetitorId &&
            !detail?.myVote
        );

        return (
          <div
            className="fixed inset-0 z-[66] bg-[#1B4370]/95 flex flex-col justify-between p-4 select-none"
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
                <p className="text-[13.5px] font-semibold text-white truncate">{activeTitle}</p>
                <p className="text-[11.5px] text-[#CBD5E1] truncate">{activeAuthor}</p>
              </div>
              <button
                type="button"
                onClick={() => setZoomSlot(null)}
                className="ss-btn ss-btn-glass-dark ss-btn-icon shrink-0"
                aria-label="Close full view"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 flex items-center justify-center min-h-0 py-3">
              {brokenMedia[`zoom-${activeZoomUrl}`] ? (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="px-6 py-8 rounded-2xl bg-white/10 border border-white/15 text-center text-[#EBF1F8] text-[13px] flex flex-col items-center gap-2"
                >
                  <ImageIcon className="w-6 h-6 text-white" />
                  <span>Full preview could not be loaded</span>
                </div>
              ) : (
                <img
                  src={activeZoomUrl}
                  alt={activeTitle || "Full project preview"}
                  referrerPolicy="no-referrer"
                  onError={() =>
                    setBrokenMedia((prev) => ({ ...prev, [`zoom-${activeZoomUrl}`]: true }))
                  }
                  onClick={(e) => e.stopPropagation()}
                  className="max-w-full max-h-full object-contain rounded-xl"
                />
              )}
            </div>

            <div
              className="flex flex-col items-center gap-2.5 max-w-sm w-full mx-auto"
              onClick={(e) => e.stopPropagation()}
            >
              {canVoteFromLightbox && activeCompetitorId && (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handleVote(activeCompetitorId)}
                  className="w-full ss-btn ss-btn-glass ss-btn-lg"
                >
                  <Check className="w-4 h-4 text-[#15202E]" />
                  <span>Vote for {activeFirstName}</span>
                </button>
              )}

              {(zoomSlot === "A" || zoomSlot === "B") && (subAUrl || subBUrl) && (
                <div className="flex items-center justify-center gap-2 w-full">
                  {subAUrl && (
                    <button
                      type="button"
                      onClick={() => setZoomSlot("A")}
                      className={`flex-1 ss-btn ss-btn-md px-3 text-[12px] truncate ${
                        zoomSlot === "A"
                          ? "ss-btn-glass"
                          : "ss-btn-glass-dark"
                      }`}
                    >
                      A · {(battle?.creatorName || "Entry A").split(" ")[0]}
                    </button>
                  )}
                  {subBUrl && (
                    <button
                      type="button"
                      onClick={() => setZoomSlot("B")}
                      className={`flex-1 ss-btn ss-btn-md px-3 text-[12px] truncate ${
                        zoomSlot === "B"
                          ? "ss-btn-glass"
                          : "ss-btn-glass-dark"
                      }`}
                    >
                      B · {(battle?.opponentName || "Entry B").split(" ")[0]}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Full Text Reader Modal */}
      {expandedTextSub && (
        <div
          className="fixed inset-0 z-[66] bg-[#1B4370]/55 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setExpandedTextSub(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[85dvh] bg-white text-[#15202E] rounded-2xl border border-[#E2E8F0] shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
              <div className="min-w-0">
                <h4 className="font-display font-semibold text-[15px] text-[#15202E] truncate">{expandedTextSub.title}</h4>
                <p className="text-[12px] text-[#526275]">By {expandedTextSub.authorName}</p>
              </div>
              <button
                type="button"
                onClick={() => setExpandedTextSub(null)}
                className="ss-btn ss-btn-tertiary ss-btn-icon-sm shrink-0"
                aria-label="Close"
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
        </div>
      )}

      {/* Full Description Reader Modal */}
      {expandedBriefSub && (
        <div
          className="fixed inset-0 z-[66] bg-[#1B4370]/55 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setExpandedBriefSub(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white text-[#15202E] rounded-2xl border border-[#E2E8F0] shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
              <div className="min-w-0">
                <h4 className="font-display font-semibold text-[15px] text-[#15202E] truncate">{expandedBriefSub.title}</h4>
                <p className="text-[12px] text-[#526275]">By {expandedBriefSub.authorName}</p>
              </div>
              <button
                type="button"
                onClick={() => setExpandedBriefSub(null)}
                className="ss-btn ss-btn-tertiary ss-btn-icon-sm shrink-0"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 text-[13.5px] leading-relaxed text-[#15202E]">
              {expandedBriefSub.description}
            </div>
          </div>
        </div>
      )}

      {battle && (
        <FaceOffShareModal
          isOpen={shareModalOpen}
          battle={battle}
          currentUserId={currentUserId}
          onClose={() => setShareModalOpen(false)}
          onShared={(msg) => setActionMsg(msg)}
        />
      )}
    </>
  );

  if (!embedded && typeof document !== "undefined" && document.body) {
    return createPortal(modalTree, document.body);
  }
  return modalTree;
}
