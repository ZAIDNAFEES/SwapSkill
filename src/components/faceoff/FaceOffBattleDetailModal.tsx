import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  X,
  ArrowLeft,
  Clock,
  Trophy,
  Check,
  Upload,
  Loader2,
  ExternalLink,
  Maximize2,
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
  Swords,
  Pencil,
} from "lucide-react";
import { DEFAULT_AVATAR, UserProfile, getUserProfilePhoto } from "../../types";
import { searchUsers } from "../../services/userSearchService";
import { isVerificationAdminEmail } from "../../utils/verificationAdmin";
import { sanitizeExternalLink } from "../../utils/urlSecurity";
import {
  assignFaceOffJudges,
  cancelFaceOffBattle,
  castFaceOffVote,
  fetchFaceOffBattleDetail,
  fetchSingleFaceOffSubmission,
  finalizeFaceOffBattle,
  respondToFaceOffBattle,
  submitFaceOffJudgeScore,
  submitFaceOffProject,
  uploadFaceOffImage,
  type FaceOffBattleDetail,
} from "../../services/faceOffService";
import type { FaceOffBattle, FaceOffSubmission } from "../../types/faceOff";
import SmartImage from "../SmartImage";

interface FaceOffBattleDetailModalProps {
  battleId: string;
  initialBattle?: FaceOffBattle | null;
  currentUserId: string;
  currentUserEmail?: string | null;
  onClose: () => void;
  onSelectUser: (uid: string) => void;
  onBattleMutated?: (battle: FaceOffBattle) => void;
  onRematch?: (battle: FaceOffBattle) => void;
  onViewRankings?: () => void;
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
  currentUserId,
  currentUserEmail,
  onClose,
  onSelectUser,
  onBattleMutated,
  onRematch,
  onViewRankings,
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
  }, [battleId]);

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
    void loadDetail(false);
  }, [loadDetail]);

  // 1s ticker strictly for live deadline/voting countdown inside this open modal
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (zoomSlot) setZoomSlot(null);
        else if (expandedTextSub) setExpandedTextSub(null);
        else if (expandedBriefSub) setExpandedBriefSub(null);
        else onClose();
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
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [zoomSlot, expandedTextSub, expandedBriefSub, onClose]);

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

  // Blind vote privacy: hide vote counts & percentages until user voted OR voting ended
  const canSeeVoteBreakdown = Boolean(detail?.myVote || votingEnded);

  const communityPercentages = useMemo(() => {
    if (!battle) return { pctA: 50, pctB: 50 };
    const total = battle.totalVotes || 0;
    if (total === 0) return { pctA: 50, pctB: 50 };
    const pctA = Math.round((battle.votesCountA / total) * 100);
    return { pctA, pctB: 100 - pctA };
  }, [battle]);

  const handleShareBattle = async () => {
    if (!battle) return;
    const shareUrl = `${window.location.origin}${window.location.pathname}?faceoff=${encodeURIComponent(battle.id)}`;
    const shareTitle = `${battle.challengeTitle} · Skill Face-Off`;
    const shareText = `Watch and vote in "${battle.challengeTitle}" (${battle.skillName}) on SwapSkill.`;

    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({ title: shareTitle, text: shareText, url: shareUrl });
        return;
      } catch {
        // Fallback to clipboard copy when share cancelled or unsupported
      }
    }

    try {
      await navigator.clipboard.writeText(shareUrl);
      setShareCopied(true);
      setActionMsg("Challenge link copied to clipboard.");
      window.setTimeout(() => setShareCopied(false), 2200);
    } catch {
      setErrorMsg("Could not copy challenge link.");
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
                judgePhoto: getUserProfilePhoto(j) || "",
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

  const renderCompetitorShowcase = (
    slot: "A" | "B",
    uid: string,
    name: string,
    username: string,
    photo: string,
    verified: boolean | undefined,
    sub: FaceOffSubmission | null
  ) => {
    const isWinner = battle?.status === "completed" && battle.winnerId === uid;
    const isMine = uid === currentUserId;
    const myVoted = detail?.myVote === uid;
    const isVotingThis = busyKey === `vote:${uid}`;
    const safeProjectLink = sub?.projectUrl ? sanitizeExternalLink(sub.projectUrl) : "";
    const firstName = name.split(" ")[0] || `Player ${slot}`;
    const displayImageUrl =
      sub?.submissionType === "image" ? sub.projectUrl || sub.thumbnailUrl : "";

    return (
      <div
        className={`rounded-2xl bg-[#FFFFFF] border flex flex-col overflow-hidden transition-all duration-150 ${
          isWinner
            ? "border-[#C9A96E] ring-1 ring-[#C9A96E]/45 shadow-[0_6px_24px_rgba(201,169,110,0.12)]"
            : myVoted
            ? "border-[#0D0D0F] ring-1 ring-[#0D0D0F]/15 shadow-xs"
            : "border-[#E6E1D6] shadow-[0_2px_10px_rgba(13,13,15,0.03)]"
        }`}
      >
        {/* Clean Competitor Header */}
        <button
          type="button"
          onClick={() => {
            onClose();
            onSelectUser(uid);
          }}
          className="px-2.5 sm:px-3.5 py-2.5 flex items-center justify-between gap-1.5 border-b border-[#F2EFE8] hover:bg-[#FAF8F4] transition text-left cursor-pointer min-h-[48px]"
        >
          <div className="flex items-center gap-2 min-w-0">
            <SmartImage
              src={photo || DEFAULT_AVATAR}
              alt={name}
              fallbackType="profile"
              fullName={name}
              className="w-7 h-7 sm:w-8 sm:h-8 rounded-full object-cover border border-[#E8E4DB] shrink-0"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1 min-w-0">
                <span className="text-[12.5px] sm:text-[13.5px] font-semibold text-[#0D0D0F] truncate">
                  {name}
                </span>
                {verified && <BadgeCheck className="w-3.5 h-3.5 text-[#C9A96E] shrink-0" />}
              </div>
              <span className="text-[10.5px] sm:text-[11px] text-[#71717A] truncate block">
                {username ? `@${username}` : isMine ? "Your entry" : "Competitor"}
              </span>
            </div>
          </div>

          {isWinner && (
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#9A7A42] shrink-0 whitespace-nowrap">
              <Trophy className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Winner</span>
            </span>
          )}
        </button>

        {/* Un-cropped Gallery Frame for Actual Project */}
        {sub ? (
          <div className="p-2.5 sm:p-3.5 flex-1 flex flex-col gap-2.5">
            {sub.submissionType === "image" && displayImageUrl && (
              <div
                onClick={() => setZoomSlot(slot)}
                className="relative rounded-xl overflow-hidden bg-[#F4F1EA] border border-[#EAE5DA] aspect-[4/3] flex items-center justify-center p-1.5 group cursor-zoom-in"
              >
                {!brokenMedia[`sub-${slot}-${battle?.id}`] ? (
                  <img
                    src={displayImageUrl}
                    alt={sub.projectTitle}
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setBrokenMedia((prev) => ({ ...prev, [`sub-${slot}-${battle?.id}`]: true }))
                    }
                    className="max-w-full max-h-full w-full h-full object-contain rounded-lg transition duration-200 group-hover:scale-[1.02]"
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center gap-1 text-[#71717A] text-[11px]">
                    <ImageIcon className="w-5 h-5 text-[#9A7A42]" />
                    <span>Preview unavailable</span>
                  </div>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setZoomSlot(slot);
                  }}
                  className="absolute bottom-2 right-2 w-7 h-7 rounded-full bg-white/90 hover:bg-white text-[#0D0D0F] border border-[#E6E1D6] shadow-sm flex items-center justify-center cursor-pointer transition"
                  aria-label="Inspect full project"
                >
                  <Maximize2 className="w-3 h-3" />
                </button>
              </div>
            )}

            {sub.submissionType === "text" && sub.projectText && (
              <div className="rounded-xl bg-[#F9F7F2] border border-[#EAE5DA] p-2.5 sm:p-3 aspect-[4/3] flex flex-col justify-between overflow-hidden">
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#9A7A42] font-semibold">
                  <span className="inline-flex items-center gap-1">
                    <FileText className="w-3.5 h-3.5" />
                    <span>Written Work</span>
                  </span>
                  {sub.thumbnailUrl && (
                    <button
                      type="button"
                      onClick={() => setZoomSlot(slot === "A" ? "COVER_A" : "COVER_B")}
                      className="text-[10.5px] text-[#52525B] hover:text-[#0D0D0F] underline cursor-pointer"
                    >
                      Cover
                    </button>
                  )}
                </div>
                <p className="text-[11.5px] sm:text-[12.5px] text-[#27272A] whitespace-pre-wrap line-clamp-4 leading-relaxed my-1">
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
                  className="text-[11.5px] font-semibold text-[#0D0D0F] hover:text-[#9A7A42] text-left cursor-pointer whitespace-nowrap"
                >
                  Read Full Entry →
                </button>
              </div>
            )}

            {sub.submissionType === "link" && (
              <div className="rounded-xl bg-[#F9F7F2] border border-[#EAE5DA] overflow-hidden aspect-[4/3] flex flex-col">
                <div
                  onClick={() => {
                    if (sub.thumbnailUrl) setZoomSlot(slot === "A" ? "COVER_A" : "COVER_B");
                  }}
                  className={`relative flex-1 min-h-0 bg-[#EFECE4] overflow-hidden flex items-center justify-center ${
                    sub.thumbnailUrl ? "cursor-zoom-in group" : ""
                  }`}
                >
                  {sub.thumbnailUrl && !brokenMedia[`link-cover-${slot}-${battle?.id}`] ? (
                    <>
                      <img
                        src={sub.thumbnailUrl}
                        alt={`${sub.projectTitle} cover`}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setBrokenMedia((prev) => ({
                            ...prev,
                            [`link-cover-${slot}-${battle?.id}`]: true,
                          }))
                        }
                        className="w-full h-full object-cover transition duration-200 group-hover:scale-[1.02]"
                      />
                      <span className="absolute top-2 right-2 w-6 h-6 rounded-full bg-white/90 text-[#0D0D0F] flex items-center justify-center shadow-xs">
                        <Maximize2 className="w-3 h-3" />
                      </span>
                    </>
                  ) : (
                    <div className="w-9 h-9 rounded-xl bg-[#FFFFFF] border border-[#E8E4DB] flex items-center justify-center text-[#9A7A42]">
                      <Link2 className="w-4 h-4" />
                    </div>
                  )}
                </div>

                <div className="px-2.5 py-2 bg-[#FFFFFF] border-t border-[#EAE5DA] flex items-center justify-between gap-2 shrink-0">
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold text-[#0D0D0F] truncate">
                      {safeProjectLink ? getLinkHostname(safeProjectLink) : "Live Project"}
                    </p>
                  </div>
                  {safeProjectLink && (
                    <a
                      href={safeProjectLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-7 px-2.5 rounded-lg bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[10.5px] font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition"
                    >
                      <span>Open</span>
                      <ExternalLink className="w-2.5 h-2.5 text-[#C9A96E]" />
                    </a>
                  )}
                </div>
              </div>
            )}

            {/* Clean Project Title & Compact Notes */}
            <div className="min-w-0 pt-0.5">
              <h4 className="text-[13.5px] sm:text-[14.5px] font-bold text-[#0D0D0F] leading-snug line-clamp-1">
                {sub.projectTitle}
              </h4>
              <p className="text-[11.5px] sm:text-[12.5px] text-[#52525B] mt-0.5 line-clamp-2 leading-relaxed">
                {sub.projectDescription}
              </p>
              {sub.projectDescription.length > 75 && (
                <button
                  type="button"
                  onClick={() =>
                    setExpandedBriefSub({
                      authorName: name,
                      title: sub.projectTitle,
                      description: sub.projectDescription,
                    })
                  }
                  className="text-[11px] font-semibold text-[#9A7A42] hover:underline mt-0.5 cursor-pointer"
                >
                  Read notes
                </button>
              )}
            </div>

            {/* One-Tap Community Vote Action */}
            {battle?.status === "voting" && !votingEnded && !isCompetitor && (
              <button
                type="button"
                disabled={Boolean(detail?.myVote) || busyAction}
                onClick={() => void handleVote(uid)}
                className={`mt-auto h-11 px-3 rounded-xl text-[12.5px] sm:text-[13px] font-semibold flex items-center justify-center gap-1.5 transition duration-150 cursor-pointer disabled:cursor-default whitespace-nowrap active:scale-[0.98] ${
                  myVoted
                    ? "bg-[#C9A96E] text-[#0D0D0F]"
                    : detail?.myVote
                    ? "bg-[#F7F4EE] text-[#71717A] border border-[#E8E4DB]"
                    : "bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE]"
                }`}
              >
                {isVotingThis ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[#C9A96E]" />
                ) : myVoted ? (
                  <>
                    <Check className="w-4 h-4 shrink-0" />
                    <span>Voted {firstName}</span>
                  </>
                ) : detail?.myVote ? (
                  <span>Voted</span>
                ) : (
                  <span>Vote {firstName}</span>
                )}
              </button>
            )}
          </div>
        ) : (
          <div className="p-4 sm:p-6 flex-1 flex flex-col items-center justify-center text-center gap-1.5 text-[12px] text-[#71717A]">
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-[#9A7A42]" />
                <span>Loading project...</span>
              </>
            ) : (
              <span>Submission hidden until both upload.</span>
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
        ? "Voting Ended"
        : "Voting Live"
      : battle.status === "completed"
      ? "Completed"
      : battle.status === "judging"
      ? "In Judging"
      : battle.status === "submitting"
      ? deadlinePassed
        ? "Deadline Passed"
        : "Submitting"
      : battle.status === "pending_invite"
      ? deadlinePassed
        ? "Invite Expired"
        : "Invite Pending"
      : deadlinePassed
      ? "Expired"
      : "Open Spot"
    : "";

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0D0D0F]/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full h-full sm:h-auto sm:max-h-[92dvh] sm:max-w-4xl bg-[#F7F4EE] text-[#0D0D0F] sm:rounded-3xl border border-[#E8E4DB] shadow-2xl flex flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-label="Skill Face-Off Battle Detail"
      >
        {/* Clean Single-Row Top Header */}
        <div
          className="px-3 sm:px-5 py-2.5 bg-[#FFFFFF] border-b border-[#E8E4DB] flex items-center justify-between gap-2 shrink-0"
          style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 10px)" }}
        >
          <button
            type="button"
            onClick={onClose}
            className="w-10 h-10 rounded-full hover:bg-[#F2EFE8] flex items-center justify-center text-[#0D0D0F] cursor-pointer shrink-0 transition active:scale-[0.95]"
            aria-label="Back to Explore"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div className="min-w-0 flex-1">
            <h2 className="text-[16px] sm:text-[17.5px] font-bold text-[#0D0D0F] tracking-[-0.015em] truncate leading-tight">
              {battle ? battle.challengeTitle : "Skill Face-Off"}
            </h2>
            {battle && (
              <p className="text-[11.5px] text-[#71717A] truncate mt-0.5 tabular-nums">
                <span>{battle.skillName}</span>
                <span> · {battle.difficulty}</span>
                <span> · </span>
                <span
                  className={`font-semibold ${
                    battle.status === "voting" && !votingEnded
                      ? "text-[#9A7A42]"
                      : deadlinePassed
                      ? "text-[#71717A]"
                      : "text-[#0D0D0F]"
                  }`}
                >
                  {statusText}
                </span>
                {battle.status === "voting" && battle.votingEndsAtMs && (
                  <span>
                    {" "}
                    · {votingEnded ? "Ended" : formatCountdown(battle.votingEndsAtMs, nowMs)}
                  </span>
                )}
                {(battle.status === "open" ||
                  battle.status === "pending_invite" ||
                  battle.status === "submitting") && (
                  <span> · {formatCountdown(battle.submissionDeadlineMs, nowMs)}</span>
                )}
              </p>
            )}
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            {battle && (
              <button
                type="button"
                onClick={() => void handleShareBattle()}
                className="w-10 h-10 rounded-full hover:bg-[#F2EFE8] flex items-center justify-center text-[#71717A] hover:text-[#0D0D0F] cursor-pointer shrink-0 transition active:scale-[0.95]"
                aria-label="Share battle link"
              >
                {shareCopied ? (
                  <Check className="w-4 h-4 text-emerald-700" />
                ) : (
                  <Share2 className="w-4 h-4" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadDetail(false)}
              className="w-10 h-10 rounded-full hover:bg-[#F2EFE8] flex items-center justify-center text-[#71717A] hover:text-[#0D0D0F] cursor-pointer shrink-0 transition active:scale-[0.95]"
              aria-label="Refresh battle"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin text-[#9A7A42]" : ""}`} />
            </button>
          </div>
        </div>

        {/* Main Scroll Area */}
        <div className="flex-1 overflow-y-auto px-3.5 sm:px-5 py-3.5 sm:py-4 space-y-3.5">
          {loading && !battle ? (
            <div className="py-20 flex flex-col items-center justify-center gap-2.5 text-[#71717A]">
              <Loader2 className="w-6 h-6 animate-spin text-[#9A7A42]" />
              <span className="text-[13px]">Loading battle...</span>
            </div>
          ) : errorMsg && !battle ? (
            <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-[13px]">
              {errorMsg}
            </div>
          ) : battle ? (
            <>
              {errorMsg && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-[12.5px] font-medium">
                  {errorMsg}
                </div>
              )}
              {actionMsg && (
                <div className="px-3.5 py-2.5 rounded-xl bg-[#FFFFFF] border border-[#C9A96E] text-[#0D0D0F] text-[12.5px] font-medium flex items-center justify-between gap-2">
                  <span>{actionMsg}</span>
                  <button
                    type="button"
                    onClick={() => setActionMsg(null)}
                    className="text-[#71717A] hover:text-[#0D0D0F] cursor-pointer"
                    aria-label="Dismiss message"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Integrated Challenge Brief Bar (shown compactly once submissions are live) */}
              {isShowcaseVisible && (
                <div className="px-3.5 py-2.5 rounded-2xl bg-[#FFFFFF] border border-[#E6E1D6]">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                      <span className="text-[11.5px] font-semibold text-[#9A7A42] block">
                        Brief
                      </span>
                      <p
                        className={`text-[12.5px] sm:text-[13px] text-[#27272A] leading-relaxed mt-0.5 ${
                          !briefExpanded ? "line-clamp-1" : ""
                        }`}
                      >
                        {battle.description}
                      </p>
                    </div>
                    {(battle.referenceImageUrl || battle.description.length > 90) && (
                      <button
                        type="button"
                        onClick={() => setBriefExpanded((v) => !v)}
                        className="text-[11.5px] font-semibold text-[#9A7A42] hover:text-[#0D0D0F] inline-flex items-center gap-0.5 shrink-0 cursor-pointer whitespace-nowrap mt-0.5"
                      >
                        <span>{briefExpanded ? "Hide" : "View Brief"}</span>
                        {briefExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </div>

                  {briefExpanded && battle.referenceImageUrl && !brokenMedia[`ref-brief-${battle.id}`] && (
                    <div className="mt-2.5 rounded-xl overflow-hidden border border-[#E8E4DB] max-w-xs bg-[#F4F1EA]">
                      <img
                        src={battle.referenceImageUrl}
                        alt="Challenge reference"
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setBrokenMedia((prev) => ({ ...prev, [`ref-brief-${battle.id}`]: true }))
                        }
                        onClick={() => setZoomSlot("REF")}
                        className="w-full h-32 object-contain cursor-zoom-in"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Final Results & XP Summary (Shown cleanly at top when completed) */}
              {battle.status === "completed" && battle.finalScores && (
                <div className="p-3.5 sm:p-4 rounded-2xl bg-[#FFFFFF] border border-[#C9A96E] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-xl bg-[#FDF9F0] border border-[#E8DEC8] flex items-center justify-center text-[#9A7A42] shrink-0">
                        <Trophy className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-[14.5px] font-bold text-[#0D0D0F] truncate">
                          {battle.winnerId === "draw"
                            ? "Official Result: Draw"
                            : battle.winnerId === battle.creatorId
                            ? `${battle.creatorName} Won`
                            : `${battle.opponentName || "Competitor B"} Won`}
                        </h3>
                        <p className="text-[11.5px] text-[#71717A] tabular-nums truncate">
                          {battle.creatorName} +{battle.finalScores.xpAwarded.creator} XP ·{" "}
                          {battle.opponentName || "Opponent"} +{battle.finalScores.xpAwarded.opponent} XP
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {onViewRankings && (
                        <button
                          type="button"
                          onClick={onViewRankings}
                          className="h-9 px-3 rounded-xl border border-[#E8E4DB] bg-[#FAF8F4] hover:bg-[#F2EFE8] text-[#0D0D0F] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap transition"
                        >
                          <Award className="w-3.5 h-3.5 text-[#9A7A42]" />
                          <span>Rankings</span>
                        </button>
                      )}
                      {isCompetitor && onRematch && battle.opponentId && (
                        <button
                          type="button"
                          onClick={() => onRematch(battle)}
                          className="h-9 px-3.5 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap transition"
                        >
                          <Swords className="w-3.5 h-3.5 text-[#C9A96E]" />
                          <span>Rematch</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="p-2.5 rounded-xl bg-[#FAF8F4] border border-[#E8E4DB]">
                      <p className="text-[11px] text-[#71717A] truncate">{battle.creatorName}</p>
                      <p className="text-[17px] font-bold text-[#0D0D0F] tabular-nums">
                        {battle.finalScores.finalScoreA}%
                      </p>
                      <p className="text-[11px] text-[#52525B] tabular-nums">
                        {battle.finalScores.votesA} votes ({battle.finalScores.communityPctA}%)
                        {battle.finalScores.judgeAvgA !== null
                          ? ` · Judges ${battle.finalScores.judgeAvgA}/10`
                          : ""}
                      </p>
                    </div>
                    <div className="p-2.5 rounded-xl bg-[#FAF8F4] border border-[#E8E4DB]">
                      <p className="text-[11px] text-[#71717A] truncate">
                        {battle.opponentName || "Opponent"}
                      </p>
                      <p className="text-[17px] font-bold text-[#9A7A42] tabular-nums">
                        {battle.finalScores.finalScoreB}%
                      </p>
                      <p className="text-[11px] text-[#52525B] tabular-nums">
                        {battle.finalScores.votesB} votes ({battle.finalScores.communityPctB}%)
                        {battle.finalScores.judgeAvgB !== null
                          ? ` · Judges ${battle.finalScores.judgeAvgB}/10`
                          : ""}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* PUBLISHED SIDE-BY-SIDE ARENA */}
              {isShowcaseVisible && (
                <>
                  <div className="grid grid-cols-2 gap-2.5 sm:gap-4 items-stretch">
                    {renderCompetitorShowcase(
                      "A",
                      battle.creatorId,
                      battle.creatorName,
                      battle.creatorUsername,
                      battle.creatorPhoto,
                      battle.creatorVerified,
                      detail?.submissionA || null
                    )}
                    {battle.opponentId &&
                      renderCompetitorShowcase(
                        "B",
                        battle.opponentId,
                        battle.opponentName || "Opponent",
                        battle.opponentUsername || "",
                        battle.opponentPhoto || "",
                        battle.opponentVerified,
                        detail?.submissionB || null
                      )}
                  </div>

                  {/* Structured Community Standings & Battle Progress Card */}
                  <div className="p-3.5 sm:p-4 rounded-2xl bg-[#FFFFFF] border border-[#E6E1D6] space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <span className="text-[13px] font-bold text-[#0D0D0F] block">
                          Community Standings
                        </span>
                        {!canSeeVoteBreakdown && (
                          <span className="text-[11.5px] text-[#71717A] block mt-0.5">
                            {isCompetitor
                              ? "Blind voting stays sealed until the 24h window closes."
                              : "Cast your vote on Entry A or B above to unlock live totals."}
                          </span>
                        )}
                      </div>

                      {canSeeVoteBreakdown ? (
                        <span className="text-[12px] text-[#9A7A42] font-semibold tabular-nums shrink-0">
                          {battle.totalVotes} {battle.totalVotes === 1 ? "vote" : "votes"} ·{" "}
                          {battle.judgingMode === "community_plus_judges"
                            ? "70/30 Split"
                            : "100% Community"}
                        </span>
                      ) : (
                        <span className="text-[11.5px] font-medium text-[#71717A] inline-flex items-center gap-1 shrink-0">
                          <EyeOff className="w-3.5 h-3.5" />
                          <span>Sealed</span>
                        </span>
                      )}
                    </div>

                    {canSeeVoteBreakdown && (
                      <div className="space-y-1.5">
                        <div className="flex justify-between text-[11.5px] font-semibold tabular-nums text-[#0D0D0F]">
                          <span className="truncate pr-2">
                            {battle.creatorName.split(" ")[0]} · {communityPercentages.pctA}% (
                            {battle.votesCountA})
                          </span>
                          <span className="truncate pl-2 text-[#9A7A42]">
                            {(battle.opponentName || "Opponent").split(" ")[0]} ·{" "}
                            {communityPercentages.pctB}% ({battle.votesCountB})
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-[#EFECE4] overflow-hidden flex">
                          <div
                            className="bg-[#0D0D0F] transition-all duration-300"
                            style={{ width: `${communityPercentages.pctA}%` }}
                          />
                          <div
                            className="bg-[#C9A96E] transition-all duration-300"
                            style={{ width: `${communityPercentages.pctB}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {/* Clean Unboxed Battle Progress Line */}
                    <div className="pt-2.5 border-t border-[#F2EFE8] flex items-center justify-between gap-2 text-[11.5px]">
                      <span className="text-[#0D0D0F] font-medium truncate">
                        1. Entries Live
                      </span>
                      <span
                        className={`truncate font-semibold ${
                          votingEnded || battle.status === "completed"
                            ? "text-[#0D0D0F]"
                            : "text-[#9A7A42]"
                        }`}
                      >
                        2. {votingEnded || battle.status === "completed" ? "Voting Closed" : "24h Voting"}
                      </span>
                      <span
                        className={`truncate ${
                          battle.status === "completed"
                            ? "font-semibold text-[#9A7A42]"
                            : "text-[#71717A]"
                        }`}
                      >
                        3. Winner & XP
                      </span>
                    </div>

                    {((battle.status === "voting" && votingEnded) ||
                      (battle.status === "judging" && (detail?.judgeScores.length || 0) >= 3)) &&
                      (canFinalize ? (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void handleFinalize()}
                          className="w-full mt-1 h-11 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13px] font-semibold flex items-center justify-center gap-2 cursor-pointer transition active:scale-[0.99]"
                        >
                          {busyAction && <Loader2 className="w-4 h-4 animate-spin text-[#C9A96E]" />}
                          <span>Finalize Official Result & Award XP</span>
                        </button>
                      ) : (
                        <p className="text-[12px] text-[#71717A] text-center pt-1">
                          Voting closed · Official results finalizing shortly.
                        </p>
                      ))}

                    {battle.status === "judging" && (detail?.judgeScores.length || 0) < 3 && (
                      <p className="text-[12px] text-[#9A7A42] font-medium pt-1">
                        Awaiting {3 - (detail?.judgeScores.length || 0)} more approved judge scorecard(s) before final calculation.
                      </p>
                    )}
                  </div>
                </>
              )}

              {/* PRE-VOTING UNIFIED MATCHUP SHEET */}
              {!isShowcaseVisible && (
                <div className="rounded-[22px] bg-[#FFFFFF] border border-[#E5E0D5] divide-y divide-[#F0ECE3] overflow-hidden shadow-[0_2px_10px_rgba(13,13,15,0.04)]">
                  {/* 1. Obsidian Two-Column Matchup Stage */}
                  <div className="bg-[#0D0D0F] text-[#F7F4EE] px-4 py-6 sm:p-7 space-y-5">
                    <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-2.5 sm:gap-5">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onSelectUser(battle.creatorId);
                        }}
                        className="flex flex-col items-center text-center min-w-0 cursor-pointer group"
                      >
                        <SmartImage
                          src={battle.creatorPhoto || DEFAULT_AVATAR}
                          alt={battle.creatorName}
                          fallbackType="profile"
                          fullName={battle.creatorName}
                          className="w-14 h-14 rounded-full object-cover border-2 border-white/15 shrink-0"
                        />
                        <div className="flex items-center justify-center gap-1 min-w-0 w-full mt-2.5">
                          <span className="text-[14px] font-semibold text-[#F7F4EE] group-hover:text-[#C9A96E] truncate transition-colors">
                            {battle.creatorName}
                          </span>
                          {battle.creatorVerified && (
                            <BadgeCheck className="w-3.5 h-3.5 text-[#C9A96E] shrink-0" />
                          )}
                        </div>
                        <span className="text-[11.5px] text-[#A1A1AA] truncate max-w-full mt-0.5">
                          {battle.creatorUsername ? `@${battle.creatorUsername}` : "Challenger"}
                        </span>
                      </button>

                      <div className="pt-3.5 shrink-0 px-1">
                        <span className="w-8 h-8 rounded-full bg-[#C9A96E] text-[#0D0D0F] text-[10.5px] font-bold flex items-center justify-center shadow-sm">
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
                          <SmartImage
                            src={battle.opponentPhoto || DEFAULT_AVATAR}
                            alt={battle.opponentName || "Opponent"}
                            fallbackType="profile"
                            fullName={battle.opponentName || "Opponent"}
                            className="w-14 h-14 rounded-full object-cover border-2 border-white/15 shrink-0"
                          />
                          <div className="flex items-center justify-center gap-1 min-w-0 w-full mt-2.5">
                            <span className="text-[14px] font-semibold text-[#F7F4EE] group-hover:text-[#C9A96E] truncate transition-colors">
                              {battle.opponentName || "Opponent"}
                            </span>
                            {battle.opponentVerified && (
                              <BadgeCheck className="w-3.5 h-3.5 text-[#C9A96E] shrink-0" />
                            )}
                          </div>
                          <span className="text-[11.5px] text-[#A1A1AA] truncate max-w-full mt-0.5">
                            {battle.opponentUsername ? `@${battle.opponentUsername}` : "Opponent"}
                          </span>
                        </button>
                      ) : (
                        <div className="flex flex-col items-center text-center min-w-0">
                          <div className="w-14 h-14 rounded-full border border-dashed border-[#C9A96E]/70 bg-white/5 flex items-center justify-center text-[#C9A96E] text-[16px] font-semibold shrink-0">
                            ?
                          </div>
                          <span className="text-[14px] font-semibold text-[#E4E4E7] truncate max-w-full mt-2.5">
                            Open Spot
                          </span>
                          <span className="text-[11.5px] text-[#A1A1AA] truncate max-w-full mt-0.5">
                            Awaiting opponent
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Clean 3-Stage Duel Cadence */}
                    <div className="pt-3.5 border-t border-white/10 flex items-center justify-between gap-2 text-[11px] sm:text-[11.5px]">
                      <span
                        className={
                          battle.status === "open" || battle.status === "pending_invite"
                            ? "font-semibold text-[#C9A96E]"
                            : "text-[#A1A1AA]"
                        }
                      >
                        1. {battle.status === "open" ? "Open Spot" : "Invite"}
                      </span>
                      <span className="text-white/25">·</span>
                      <span
                        className={
                          battle.status === "submitting"
                            ? "font-semibold text-[#C9A96E]"
                            : "text-[#A1A1AA]"
                        }
                      >
                        2. Blind Upload
                      </span>
                      <span className="text-white/25">·</span>
                      <span className="text-[#A1A1AA]">3. 24h Public Vote</span>
                    </div>
                  </div>

                  {/* 2. Challenge Brief & Specs */}
                  <div className="p-4 sm:p-5 space-y-3.5">
                    <div>
                      <p className="text-[12px] font-medium text-[#71717A]">Brief</p>
                      <p className="text-[14px] text-[#0D0D0F] leading-relaxed mt-1 whitespace-pre-wrap">
                        {battle.description}
                      </p>
                    </div>

                    {battle.referenceImageUrl && !brokenMedia[`ref-pre-${battle.id}`] && (
                      <div className="rounded-xl overflow-hidden border border-[#E8E4DB] max-w-xs bg-[#F4F1EA]">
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

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[#71717A] pt-2 border-t border-[#F4F1EA]">
                      <span>
                        Format:{" "}
                        <span className="font-medium text-[#0D0D0F] capitalize">
                          {battle.submissionFormat}
                        </span>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Judging:{" "}
                        <span className="font-medium text-[#0D0D0F]">
                          {battle.judgingMode === "community_plus_judges"
                            ? "Community + Judges"
                            : "Community Votes"}
                        </span>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        Closes in{" "}
                        <span className="font-medium text-[#0D0D0F]">
                          {formatCountdown(battle.submissionDeadlineMs, nowMs)}
                        </span>
                      </span>
                    </div>
                  </div>

                  {/* 3. Balanced Action Footer */}
                  {battle.status === "pending_invite" && isOpponent && (
                    <div className="p-4 sm:px-5 space-y-3 bg-[#FAF8F4]/70">
                      <p className="text-[12.5px] text-[#71717A]">
                        {deadlinePassed
                          ? "This invitation's submission window has expired."
                          : "Accept to unlock submissions and upload your entry."}
                      </p>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void handleRespond("decline")}
                          className="flex-1 h-11 px-4 rounded-xl border border-[#E8E4DB] bg-[#FFFFFF] hover:bg-[#FAF8F4] text-[13px] font-semibold text-[#52525B] cursor-pointer transition"
                        >
                          {busyKey === "decline" ? "Declining..." : "Decline"}
                        </button>
                        {!deadlinePassed && (
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void handleRespond("accept")}
                            className="flex-[1.5] h-11 px-5 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13px] font-semibold cursor-pointer transition active:scale-[0.98]"
                          >
                            {busyKey === "accept" ? "Accepting..." : "Accept Challenge"}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {battle.status === "open" && !isCreator && (
                    <div className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#FAF8F4]/70">
                      <p className="text-[12.5px] text-[#71717A]">
                        {deadlinePassed
                          ? "The submission deadline for this open challenge has passed."
                          : `Step in as ${battle.creatorName}'s 1v1 opponent and upload your work.`}
                      </p>
                      {!deadlinePassed && (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void handleRespond("join")}
                          className="h-11 px-5 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13px] font-semibold cursor-pointer shrink-0 transition active:scale-[0.98]"
                        >
                          {busyKey === "join" ? "Joining..." : "Accept Challenge"}
                        </button>
                      )}
                    </div>
                  )}

                  {(battle.status === "pending_invite" || battle.status === "open") && isCreator && (
                    <div className="p-4 sm:px-5 space-y-3 bg-[#FAF8F4]/70">
                      <p className="text-[12.5px] text-[#71717A]">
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
                            className="h-11 px-4 rounded-xl border border-[#E8E4DB] bg-[#FFFFFF] hover:bg-[#FAF8F4] text-[#0D0D0F] text-[13px] font-semibold cursor-pointer transition"
                          >
                            Keep
                          </button>
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void handleCancel()}
                            className="h-11 px-4 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13px] font-semibold cursor-pointer transition"
                          >
                            {busyKey === "cancel" ? "Cancelling..." : "Confirm Cancel"}
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => void handleShareBattle()}
                            className="flex-1 h-11 px-4 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition active:scale-[0.98]"
                          >
                            {shareCopied ? (
                              <>
                                <Check className="w-4 h-4 text-[#C9A96E]" />
                                <span>Link Copied</span>
                              </>
                            ) : (
                              <>
                                <Share2 className="w-4 h-4 text-[#C9A96E]" />
                                <span>Invite Link</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => setConfirmingCancel(true)}
                            className="h-11 px-4 rounded-xl border border-[#E8E4DB] bg-[#FFFFFF] hover:bg-[#FAF8F4] text-[#71717A] hover:text-red-600 text-[13px] font-medium cursor-pointer shrink-0 transition"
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
                          className="p-3 rounded-2xl bg-[#FFFFFF] border border-[#E8E4DB] flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p className="text-[11px] text-[#71717A]">{c.label}</p>
                            <p className="text-[13px] font-semibold text-[#0D0D0F] truncate">
                              {c.name}
                            </p>
                          </div>
                          <span
                            className={`text-[11.5px] font-semibold shrink-0 ${
                              hasSub ? "text-emerald-700" : "text-[#9A7A42]"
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
                      <div className="p-5 rounded-2xl bg-[#FFFFFF] border border-[#E8E4DB] text-center space-y-1.5">
                        <Clock className="w-5 h-5 text-[#9A7A42] mx-auto" />
                        <p className="text-[14px] font-bold text-[#0D0D0F]">
                          Submission Deadline Passed
                        </p>
                        <p className="text-[12.5px] text-[#71717A] max-w-md mx-auto">
                          {myExistingSubmission
                            ? "Your entry was saved, but the submission window closed before both competitors submitted."
                            : "The submission window for this battle has closed."}
                        </p>
                      </div>
                    ) : myExistingSubmission && !editingSubmittedEntry ? (
                      <div className="p-4 rounded-2xl bg-[#FFFFFF] border border-[#C9A96E] space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-start gap-2.5 min-w-0">
                            <span className="w-8 h-8 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
                              <Check className="w-4 h-4" />
                            </span>
                            <div className="min-w-0">
                              <h3 className="text-[14px] font-bold text-[#0D0D0F]">
                                Your Entry Is Saved & Sealed
                              </h3>
                              <p className="text-[12px] text-[#71717A] mt-0.5">
                                Waiting for {isCreator ? battle.opponentName || "your opponent" : battle.creatorName} to upload. Both entries reveal together for 24h voting.
                              </p>
                            </div>
                          </div>

                          {!myExistingSubmission.locked && (
                            <button
                              type="button"
                              onClick={() => setEditingSubmittedEntry(true)}
                              className="h-9 px-3 rounded-xl border border-[#E8E4DB] bg-[#FAF8F4] hover:bg-[#F2EFE8] text-[12px] font-semibold text-[#0D0D0F] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                            >
                              <Pencil className="w-3.5 h-3.5 text-[#9A7A42]" />
                              <span>Edit</span>
                            </button>
                          )}
                        </div>

                        <div className="p-3 rounded-xl bg-[#FAF8F4] border border-[#E8E4DB] flex items-center gap-3">
                          {myExistingSubmission.thumbnailUrl && !brokenMedia[`my-sub-${battle.id}`] ? (
                            <img
                              src={myExistingSubmission.thumbnailUrl}
                              alt="Your cover thumbnail"
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setBrokenMedia((prev) => ({ ...prev, [`my-sub-${battle.id}`]: true }))
                              }
                              className="w-14 h-14 rounded-lg object-cover border border-[#E8E4DB] shrink-0"
                            />
                          ) : (
                            <div className="w-14 h-14 rounded-lg bg-[#F2EFE8] border border-[#E8E4DB] flex items-center justify-center shrink-0">
                              <ImageIcon className="w-4 h-4 text-[#9A7A42]" />
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="text-[13px] font-semibold text-[#0D0D0F] truncate">
                              {myExistingSubmission.projectTitle}
                            </p>
                            <p className="text-[12px] text-[#52525B] line-clamp-2 mt-0.5">
                              {myExistingSubmission.projectDescription}
                            </p>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <form
                        onSubmit={handleSubmitEntry}
                        className="p-4 rounded-2xl bg-[#FFFFFF] border border-[#E8E4DB] space-y-4"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <h3 className="text-[14.5px] font-bold text-[#0D0D0F]">
                              {myExistingSubmission ? "Update Your Project" : "Submit Your Project"}
                            </h3>
                            <p className="text-[12px] text-[#71717A] mt-0.5">
                              Both entries remain private until both sides submit.
                            </p>
                          </div>
                          {myExistingSubmission ? (
                            <button
                              type="button"
                              onClick={() => setEditingSubmittedEntry(false)}
                              className="h-8 px-3 rounded-lg border border-[#E8E4DB] text-[12px] font-semibold text-[#52525B] cursor-pointer"
                            >
                              Cancel Edit
                            </button>
                          ) : (
                            <Lock className="w-4 h-4 text-[#9A7A42] shrink-0" />
                          )}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-[12px] font-semibold text-[#0D0D0F] mb-1">
                              Project Title
                            </label>
                            <input
                              type="text"
                              maxLength={120}
                              value={projectTitle}
                              onChange={(e) => setProjectTitle(e.target.value)}
                              placeholder="Name your creation..."
                              className="w-full h-11 px-3.5 rounded-xl bg-[#FAF8F4] border border-[#E8E4DB] text-[16px] sm:text-[13.5px] text-[#0D0D0F] focus:outline-none focus:border-[#0D0D0F]"
                            />
                          </div>

                          <div>
                            <label className="block text-[12px] font-semibold text-[#0D0D0F] mb-1">
                              Short Description
                            </label>
                            <input
                              type="text"
                              maxLength={2000}
                              value={projectDescription}
                              onChange={(e) => setProjectDescription(e.target.value)}
                              placeholder="Approach, tools, and concept..."
                              className="w-full h-11 px-3.5 rounded-xl bg-[#FAF8F4] border border-[#E8E4DB] text-[16px] sm:text-[13.5px] text-[#0D0D0F] focus:outline-none focus:border-[#0D0D0F]"
                            />
                          </div>
                        </div>

                        {/* Project Entry & Cover Upload */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div className="space-y-2">
                            <label className="block text-[12px] font-semibold text-[#0D0D0F]">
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
                                    className="w-full h-28 object-cover rounded-xl border border-[#E8E4DB]"
                                  />
                                )}
                                <label className="flex items-center justify-center gap-2 h-11 rounded-xl border border-dashed border-[#D6CFC0] bg-[#FAF8F4] hover:bg-[#F2EFE8] text-[12.5px] font-semibold text-[#0D0D0F] cursor-pointer transition">
                                  {uploadingProjectImg ? (
                                    <>
                                      <Loader2 className="w-4 h-4 animate-spin text-[#9A7A42]" />
                                      <span>Uploading ({projImgPct}%)...</span>
                                    </>
                                  ) : (
                                    <>
                                      <ImageIcon className="w-4 h-4 text-[#9A7A42]" />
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
                                className="w-full h-11 px-3 rounded-xl bg-[#FAF8F4] border border-[#E8E4DB] text-[16px] sm:text-[13px] text-[#0D0D0F] focus:outline-none focus:border-[#0D0D0F]"
                              />
                            )}

                            {battle.submissionFormat === "text" && (
                              <textarea
                                rows={4}
                                maxLength={12000}
                                value={projectText}
                                onChange={(e) => setProjectText(e.target.value)}
                                placeholder="Write or paste your full creative entry..."
                                className="w-full p-2.5 rounded-xl bg-[#FAF8F4] border border-[#E8E4DB] text-[16px] sm:text-[13px] text-[#0D0D0F] focus:outline-none focus:border-[#0D0D0F] resize-none"
                              />
                            )}
                          </div>

                          <div className="space-y-2">
                            <div className="flex items-center justify-between">
                              <label className="text-[12px] font-semibold text-[#0D0D0F]">
                                Cover Preview
                              </label>
                              <span className="text-[11px] text-[#71717A]">Explore feed</span>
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
                                className="w-full h-28 object-cover rounded-lg border border-[#C9A96E]"
                              />
                            )}
                            <label className="flex items-center justify-center gap-2 h-11 rounded-xl border border-dashed border-[#C9A96E] bg-[#FFFFFF] hover:bg-[#FDF9F0] text-[12.5px] font-semibold text-[#0D0D0F] cursor-pointer">
                              {uploadingThumb ? (
                                <>
                                  <Loader2 className="w-4 h-4 animate-spin text-[#9A7A42]" />
                                  <span>Uploading ({thumbPct}%)...</span>
                                </>
                              ) : (
                                <>
                                  <Upload className="w-4 h-4 text-[#9A7A42]" />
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
                          className="w-full h-11 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 transition active:scale-[0.99]"
                        >
                          {busyKey === "submit" ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin text-[#C9A96E]" />
                              <span>Saving Entry...</span>
                            </>
                          ) : (
                            <>
                              <Check className="w-4 h-4 text-[#C9A96E]" />
                              <span>{myExistingSubmission ? "Save Changes" : "Submit Entry"}</span>
                            </>
                          )}
                        </button>
                      </form>
                    )
                  ) : (
                    <div className="p-5 rounded-2xl bg-[#FFFFFF] border border-[#E8E4DB] text-center text-[13px] text-[#71717A]">
                      {deadlinePassed
                        ? "The submission window for this battle has closed."
                        : "Both competitors are preparing their submissions. Voting launches once both upload."}
                    </div>
                  )}
                </div>
              )}

              {/* OPTIONAL EXPERT JUDGES PANEL */}
              {battle.judgingMode === "community_plus_judges" && (
                <div className="p-3.5 sm:p-4 rounded-2xl bg-[#FFFFFF] border border-[#E8E4DB] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-[#9A7A42]" />
                      <h3 className="text-[13.5px] font-bold text-[#0D0D0F]">
                        Expert Judges ({detail?.judgeScores.length || 0}/3 Scored)
                      </h3>
                    </div>
                    <span className="text-[11.5px] text-[#71717A]">30% Weight</span>
                  </div>

                  {detail?.judgeAssignments.length ? (
                    <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12px]">
                      {detail.judgeAssignments.map((j) => (
                        <span key={j.judgeId} className="text-[#0D0D0F] font-medium">
                          {j.judgeName}{" "}
                          <span className={j.scored ? "text-emerald-700" : "text-[#9A7A42]"}>
                            ({j.scored ? "Scored" : "Pending"})
                          </span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[12px] text-[#71717A]">No approved judges assigned yet.</p>
                  )}

                  {isAdmin && battle.status !== "completed" && (
                    <div className="p-3 rounded-xl bg-[#FAF8F4] border border-[#E8E4DB] space-y-2.5">
                      <p className="text-[12px] font-semibold text-[#0D0D0F]">
                        Assign Approved Judges (Max 3)
                      </p>
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={judgeSearch}
                          onChange={(e) => void handleJudgeSearch(e.target.value)}
                          placeholder="Search user to assign as judge..."
                          className="w-full h-9 pl-9 pr-8 rounded-lg bg-[#FFFFFF] border border-[#E8E4DB] text-[12.5px] text-[#0D0D0F]"
                        />
                        {searchingJudges && (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#9A7A42] absolute right-3 top-1/2 -translate-y-1/2" />
                        )}
                      </div>

                      {judgeCandidates.length > 0 && (
                        <div className="max-h-32 overflow-y-auto divide-y divide-[#EFECE4] bg-[#FFFFFF] rounded-lg border border-[#E8E4DB]">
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
                                className="w-full py-2 px-3 flex items-center justify-between text-left hover:bg-[#FAF8F4] text-[12px] cursor-pointer"
                              >
                                <span className="text-[#0D0D0F] font-medium">
                                  {u.fullName}{" "}
                                  <span className="text-[#71717A]">@{u.username}</span>
                                </span>
                                <span className="text-[#9A7A42] font-semibold">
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
                              className="px-2.5 py-1 rounded-lg bg-[#FFFFFF] border border-[#E8E4DB] text-[#0D0D0F] text-[11.5px] inline-flex items-center gap-1.5"
                            >
                              {j.fullName}
                              <button
                                type="button"
                                onClick={() =>
                                  setSelectedJudges((prev) => prev.filter((x) => x.uid !== j.uid))
                                }
                                className="text-[#71717A] hover:text-[#0D0D0F] cursor-pointer"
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
                        className="h-9 px-4 rounded-lg bg-[#0D0D0F] text-[#F7F4EE] text-[12px] font-semibold cursor-pointer disabled:opacity-50"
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
                        className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#C9A96E] space-y-3"
                      >
                        <div className="flex items-center gap-2">
                          <Award className="w-4 h-4 text-[#9A7A42]" />
                          <span className="text-[13px] font-bold text-[#0D0D0F]">
                            Submit Official Judge Scorecard (0–10)
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-[11.5px] text-[#52525B] mb-1 truncate">
                              {battle.creatorName} ({judgeScoreA}/10)
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={10}
                              step={0.5}
                              value={judgeScoreA}
                              onChange={(e) => setJudgeScoreA(Number(e.target.value))}
                              className="w-full h-10 px-3 rounded-lg bg-[#FFFFFF] border border-[#E8E4DB] text-[#0D0D0F] text-[13.5px] tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="block text-[11.5px] text-[#52525B] mb-1 truncate">
                              {battle.opponentName || "Opponent"} ({judgeScoreB}/10)
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={10}
                              step={0.5}
                              value={judgeScoreB}
                              onChange={(e) => setJudgeScoreB(Number(e.target.value))}
                              className="w-full h-10 px-3 rounded-lg bg-[#FFFFFF] border border-[#E8E4DB] text-[#0D0D0F] text-[13.5px] tabular-nums"
                            />
                          </div>
                        </div>

                        <textarea
                          rows={2}
                          maxLength={500}
                          value={judgeFeedback}
                          onChange={(e) => setJudgeFeedback(e.target.value)}
                          placeholder="Optional judge critique..."
                          className="w-full p-2.5 rounded-lg bg-[#FFFFFF] border border-[#E8E4DB] text-[12.5px] text-[#0D0D0F] resize-none"
                        />

                        <button
                          type="submit"
                          disabled={busyAction}
                          className="h-10 px-5 rounded-xl bg-[#0D0D0F] text-[#F7F4EE] text-[13px] font-semibold cursor-pointer"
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
                          className="p-2.5 rounded-xl bg-[#FAF8F4] border border-[#E8E4DB] text-[12px] space-y-1"
                        >
                          <div className="flex items-center justify-between font-semibold text-[#0D0D0F]">
                            <span>{s.judgeName}</span>
                            <span className="text-[#9A7A42] tabular-nums">
                              A: {s.scoreA}/10 · B: {s.scoreB}/10
                            </span>
                          </div>
                          {s.feedback && <p className="text-[#52525B]">{s.feedback}</p>}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>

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
            className="fixed inset-0 z-[60] bg-black/94 flex flex-col justify-between p-4 select-none"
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
                <p className="text-[11.5px] text-white/65 truncate">{activeAuthor}</p>
              </div>
              <button
                type="button"
                onClick={() => setZoomSlot(null)}
                className="w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer shrink-0 transition"
                aria-label="Close full view"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 flex items-center justify-center min-h-0 py-3">
              {brokenMedia[`zoom-${activeZoomUrl}`] ? (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="px-6 py-8 rounded-2xl bg-white/10 border border-white/15 text-center text-white/80 text-[13px] flex flex-col items-center gap-2"
                >
                  <ImageIcon className="w-6 h-6 text-[#C9A96E]" />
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
                  className="w-full h-10 px-4 rounded-xl bg-[#C9A96E] hover:bg-[#D4B880] text-[#0D0D0F] text-[13px] font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  <Check className="w-4 h-4" />
                  <span>Vote for {activeFirstName}</span>
                </button>
              )}

              {(zoomSlot === "A" || zoomSlot === "B") && (subAUrl || subBUrl) && (
                <div className="flex items-center justify-center gap-2 w-full">
                  {subAUrl && (
                    <button
                      type="button"
                      onClick={() => setZoomSlot("A")}
                      className={`flex-1 h-9 px-3 rounded-xl text-[12px] font-semibold transition cursor-pointer truncate ${
                        zoomSlot === "A"
                          ? "bg-[#FFFFFF] text-[#0D0D0F]"
                          : "bg-white/12 text-white/80 hover:bg-white/20"
                      }`}
                    >
                      A · {(battle?.creatorName || "Entry A").split(" ")[0]}
                    </button>
                  )}
                  {subBUrl && (
                    <button
                      type="button"
                      onClick={() => setZoomSlot("B")}
                      className={`flex-1 h-9 px-3 rounded-xl text-[12px] font-semibold transition cursor-pointer truncate ${
                        zoomSlot === "B"
                          ? "bg-[#FFFFFF] text-[#0D0D0F]"
                          : "bg-white/12 text-white/80 hover:bg-white/20"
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
          className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setExpandedTextSub(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[85dvh] bg-[#FFFFFF] text-[#0D0D0F] rounded-2xl border border-[#E8E4DB] shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-[#E8E4DB] flex items-center justify-between">
              <div className="min-w-0">
                <h4 className="font-bold text-[15px] truncate">{expandedTextSub.title}</h4>
                <p className="text-[12px] text-[#71717A]">By {expandedTextSub.authorName}</p>
              </div>
              <button
                type="button"
                onClick={() => setExpandedTextSub(null)}
                className="w-9 h-9 rounded-full bg-[#F7F4EE] hover:bg-[#E8E4DB] flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-3">
              {expandedTextSub.description && (
                <p className="text-[13px] text-[#52525B] pb-3 border-b border-[#F0ECE3]">
                  {expandedTextSub.description}
                </p>
              )}
              <div className="whitespace-pre-wrap text-[14px] leading-relaxed text-[#0D0D0F]">
                {expandedTextSub.text}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Full Description Reader Modal */}
      {expandedBriefSub && (
        <div
          className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setExpandedBriefSub(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-[#FFFFFF] text-[#0D0D0F] rounded-2xl border border-[#E8E4DB] shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-[#E8E4DB] flex items-center justify-between">
              <div className="min-w-0">
                <h4 className="font-bold text-[15px] truncate">{expandedBriefSub.title}</h4>
                <p className="text-[12px] text-[#71717A]">By {expandedBriefSub.authorName}</p>
              </div>
              <button
                type="button"
                onClick={() => setExpandedBriefSub(null)}
                className="w-9 h-9 rounded-full bg-[#F7F4EE] hover:bg-[#E8E4DB] flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 text-[13.5px] leading-relaxed text-[#27272A]">
              {expandedBriefSub.description}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
