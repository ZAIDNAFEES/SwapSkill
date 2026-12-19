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
import { UserAvatar } from "../UserAvatar";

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
  const [loadedMedia, setLoadedMedia] = useState<Record<string, boolean>>({});
  const [mobileCompareMode, setMobileCompareMode] = useState<"stacked" | "split">("stacked");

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

  const renderCompetitorShowcase = (
    slot: "A" | "B",
    uid: string,
    name: string,
    username: string,
    photo: string,
    verified: boolean | undefined,
    sub: FaceOffSubmission | null,
    compactMobileSplit = false
  ) => {
    const isWinner = battle?.status === "completed" && battle.winnerId === uid;
    const isMine = uid === currentUserId;
    const myVoted = detail?.myVote === uid;
    const hasVotedOther = Boolean(detail?.myVote && detail.myVote !== uid);
    const isVotingThis = busyKey === `vote:${uid}`;
    const safeProjectLink = sub?.projectUrl ? sanitizeExternalLink(sub.projectUrl) : "";
    const firstName = name.split(" ")[0] || `Entry ${slot}`;
    const displayImageUrl =
      sub?.submissionType === "image" ? sub.projectUrl || sub.thumbnailUrl : "";
    const subMediaKey = `sub-${slot}-${battle?.id}`;
    const linkMediaKey = `link-cover-${slot}-${battle?.id}`;
    const isSubMediaLoaded = Boolean(loadedMedia[subMediaKey]);
    const isLinkMediaLoaded = Boolean(loadedMedia[linkMediaKey]);

    return (
      <article
        className={`rounded-3xl bg-white border flex flex-col overflow-hidden transition-all duration-200 ${
          isWinner
            ? "border-[#D7BE8B] shadow-[0_12px_30px_-12px_rgba(168,131,72,0.22)]"
            : myVoted
            ? "border-[#1B4370]/45 ring-2 ring-[#1B4370]/12 bg-[#F8FBFF] shadow-[0_10px_28px_-12px_rgba(27,67,112,0.16)]"
            : "border-[#E3E9F2] shadow-[0_2px_10px_-3px_rgba(27,67,112,0.06)] hover:border-[#C9D6E6] hover:shadow-[0_10px_24px_-12px_rgba(27,67,112,0.12)]"
        }`}
      >
        {/* Competitor Header */}
        <button
          type="button"
          onClick={() => {
            onClose();
            onSelectUser(uid);
          }}
          className={`${
            compactMobileSplit ? "px-2.5 py-2.5" : "px-4 py-3.5"
          } flex items-center justify-between gap-2.5 border-b border-[#EAEFF6] transition-colors duration-150 text-left cursor-pointer min-h-[56px] ${
            isWinner
              ? "bg-[#FDFBF6] hover:bg-[#FAF6EC]"
              : myVoted
              ? "bg-[#EDF3FA] hover:bg-[#E5EEF8]"
              : "bg-white hover:bg-[#F5F8FC]"
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <UserAvatar
              userId={uid}
              src={photo}
              name={name}
              className={`${
                compactMobileSplit ? "w-7 h-7" : "w-9 h-9"
              } ${
                isWinner
                  ? "ring-2 ring-[#A88348]/45"
                  : myVoted
                  ? "ring-2 ring-[#1B4370]/30"
                  : "ring-1 ring-[#D4DFEC]"
              } shrink-0`}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1 min-w-0">
                <span
                  className={`${
                    compactMobileSplit ? "text-[12.5px]" : "text-[14px]"
                  } font-semibold tracking-[-0.01em] text-[#15202E] truncate`}
                >
                  {name}
                </span>
                {verified && (
                  <BadgeCheck className="w-3.5 h-3.5 text-[#1B4370] shrink-0" strokeWidth={2} />
                )}
              </div>
              <span className="text-[11.5px] text-[#526275] truncate block leading-tight mt-0.5">
                {username ? `@${username}` : isMine ? "Your entry" : `Entry ${slot}`}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isWinner ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FDF6E7] border border-[#EEDBB3] text-[11px] font-semibold text-[#9A722A] whitespace-nowrap">
                <Trophy className="w-3 h-3 text-[#A88348]" strokeWidth={2} />
                {!compactMobileSplit && <span>Winner</span>}
              </span>
            ) : myVoted ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#1B4370]/10 text-[11px] font-semibold text-[#1B4370] whitespace-nowrap">
                <Check className="w-3 h-3 text-[#1B4370]" strokeWidth={2.2} />
                {!compactMobileSplit && <span>Your Vote</span>}
              </span>
            ) : (
              <span className="text-[11.5px] font-medium text-[#526275] tabular-nums whitespace-nowrap">
                {compactMobileSplit ? `#${slot}` : `Entry ${slot}`}
              </span>
            )}
          </div>
        </button>

        {/* Submission Preview Stage */}
        {sub ? (
          <div
            className={`${
              compactMobileSplit ? "p-2.5 gap-2.5" : "p-4 gap-3.5"
            } flex-1 flex flex-col`}
          >
            {sub.submissionType === "image" && displayImageUrl && (
              <div
                onClick={() => setZoomSlot(slot)}
                className="relative rounded-2xl overflow-hidden bg-gradient-to-br from-[#F2F6FB] to-[#E6EEF7] border border-[#E2E8F0] aspect-[4/3] flex items-center justify-center group cursor-zoom-in"
              >
                {!isSubMediaLoaded && !brokenMedia[subMediaKey] && (
                  <div className="absolute inset-0 skeleton-shimmer" />
                )}
                {!brokenMedia[subMediaKey] ? (
                  <>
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
                      className={`w-full h-full object-contain transition-transform duration-200 ease-out group-hover:scale-[1.02] ${
                        isSubMediaLoaded ? "opacity-100" : "opacity-0"
                      }`}
                    />
                    {!compactMobileSplit && isSubMediaLoaded && (
                      <span className="absolute bottom-2.5 right-2.5 w-8 h-8 rounded-xl bg-white/95 backdrop-blur-xs text-[#15202E] border border-[#D4DFEC] flex items-center justify-center shadow-xs opacity-85 group-hover:opacity-100 transition-all duration-150 pointer-events-none">
                        <Maximize2 className="w-3.5 h-3.5" strokeWidth={1.85} />
                      </span>
                    )}
                  </>
                ) : (
                  <div className="flex flex-col items-center justify-center gap-1.5 text-[#526275] text-[12px] px-3 text-center">
                    <ImageIcon className="w-5 h-5 text-[#526275]" strokeWidth={1.6} />
                    <span>Preview unavailable</span>
                  </div>
                )}
              </div>
            )}

            {sub.submissionType === "text" && sub.projectText && (
              <div className="rounded-2xl bg-[#F6F9FD] border border-[#E2E8F0] p-3.5 sm:p-4 aspect-[4/3] flex flex-col justify-between overflow-hidden">
                <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#15202E] font-semibold">
                  <span className="inline-flex items-center gap-1.5 text-[#1B4370]">
                    <FileText className="w-3.5 h-3.5" strokeWidth={1.85} />
                    <span>Written Entry</span>
                  </span>
                  {sub.thumbnailUrl && (
                    <button
                      type="button"
                      onClick={() => setZoomSlot(slot === "A" ? "COVER_A" : "COVER_B")}
                      className="text-[11.5px] font-medium text-[#526275] hover:text-[#15202E] underline underline-offset-2 cursor-pointer transition-colors"
                    >
                      View Cover
                    </button>
                  )}
                </div>
                <p
                  className={`${
                    compactMobileSplit ? "text-[11.5px] line-clamp-4" : "text-[13px] line-clamp-6"
                  } text-[#15202E] whitespace-pre-wrap leading-[1.6] my-1.5`}
                >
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
                  className="text-[12px] font-semibold text-[#1B4370] hover:text-[#14355A] text-left cursor-pointer whitespace-nowrap transition-colors"
                >
                  Read Full Entry →
                </button>
              </div>
            )}

            {sub.submissionType === "link" && (
              <div className="rounded-2xl bg-[#EDF2F8] border border-[#E2E8F0] overflow-hidden aspect-[4/3] flex flex-col">
                <div
                  onClick={() => {
                    if (sub.thumbnailUrl) setZoomSlot(slot === "A" ? "COVER_A" : "COVER_B");
                  }}
                  className={`relative flex-1 min-h-0 bg-[#EBF1F8] overflow-hidden flex items-center justify-center ${
                    sub.thumbnailUrl ? "cursor-zoom-in group" : ""
                  }`}
                >
                  {sub.thumbnailUrl && !isLinkMediaLoaded && !brokenMedia[linkMediaKey] && (
                    <div className="absolute inset-0 skeleton-shimmer" />
                  )}
                  {sub.thumbnailUrl && !brokenMedia[linkMediaKey] ? (
                    <>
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
                        className={`w-full h-full object-cover transition-transform duration-200 ease-out group-hover:scale-[1.02] ${
                          isLinkMediaLoaded ? "opacity-100" : "opacity-0"
                        }`}
                      />
                      <span className="absolute top-2.5 right-2.5 w-7 h-7 rounded-lg bg-white/95 text-[#15202E] border border-[#CBD5E1] flex items-center justify-center shadow-xs">
                        <Maximize2 className="w-3 h-3" strokeWidth={1.75} />
                      </span>
                    </>
                  ) : (
                    <div className="w-10 h-10 rounded-xl bg-white border border-[#CBD5E1] flex items-center justify-center text-[#15202E]">
                      <Link2 className="w-4 h-4" strokeWidth={1.75} />
                    </div>
                  )}
                </div>

                <div className="px-3 py-2 bg-white border-t border-[#E2E8F0] flex items-center justify-between gap-2 shrink-0">
                  <p className="text-[11.5px] font-medium text-[#15202E] truncate min-w-0">
                    {safeProjectLink ? getLinkHostname(safeProjectLink) : "Live Project"}
                  </p>
                  {safeProjectLink && (
                    <a
                      href={safeProjectLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ss-btn ss-btn-secondary h-8 min-h-[32px] px-2.5 text-[11.5px] shrink-0"
                    >
                      <span>Open</span>
                      <ExternalLink className="w-3 h-3 text-[#15202E]" strokeWidth={1.85} />
                    </a>
                  )}
                </div>
              </div>
            )}

            {/* Project Title & Approach Notes */}
            <div className="min-w-0">
              <h4
                className={`font-display ${
                  compactMobileSplit ? "text-[13px]" : "text-[15px]"
                } font-display font-semibold tracking-[-0.015em] text-[#15202E] leading-snug line-clamp-2`}
              >
                {sub.projectTitle}
              </h4>
              <p
                className={`${
                  compactMobileSplit ? "text-[11.5px] line-clamp-2" : "text-[13px] line-clamp-2"
                } text-[#526275] mt-1 leading-[1.55]`}
              >
                {sub.projectDescription}
              </p>
              {sub.projectDescription.length > 85 && (
                <button
                  type="button"
                  onClick={() =>
                    setExpandedBriefSub({
                      authorName: name,
                      title: sub.projectTitle,
                      description: sub.projectDescription,
                    })
                  }
                  className="text-[12px] font-medium text-[#15202E] hover:text-[#133154] hover:underline underline-offset-2 mt-1.5 cursor-pointer"
                >
                  Read full notes
                </button>
              )}
            </div>

            {/* Clear Community Vote Control */}
            {battle?.status === "voting" && !votingEnded && !isCompetitor && (
              <button
                type="button"
                disabled={Boolean(detail?.myVote) || busyAction}
                onClick={() => void handleVote(uid)}
                className={`mt-auto w-full min-h-[46px] px-4 rounded-2xl text-[13px] font-semibold inline-flex items-center justify-center gap-2 transition-all duration-200 cursor-pointer disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B4370]/35 ${
                  myVoted
                    ? "bg-[#EBF1F8] text-[#1B4370] border border-[#1B4370]/30 shadow-[0_2px_8px_-3px_rgba(27,67,112,0.14)]"
                    : hasVotedOther
                    ? "bg-[#F4F7FB] text-[#7B8A9C] border border-[#E2E8F0]"
                    : "bg-[#1B4370] hover:bg-[#14355A] text-white border border-[#1B4370] shadow-[0_4px_14px_-4px_rgba(27,67,112,0.38)] hover:-translate-y-[0.5px] active:scale-[0.98]"
                }`}
              >
                {isVotingThis ? (
                  <Loader2 className="w-4 h-4 animate-spin text-white" />
                ) : myVoted ? (
                  <>
                    <Check className="w-4 h-4 text-[#1B4370] shrink-0" strokeWidth={2.3} />
                    <span>{compactMobileSplit ? "Your Vote" : `Your Vote · ${firstName}`}</span>
                  </>
                ) : hasVotedOther ? (
                  <span>{compactMobileSplit ? "Locked" : "Vote Cast Elsewhere"}</span>
                ) : (
                  <>
                    <Check className="w-4 h-4 text-white/90 shrink-0" strokeWidth={2.2} />
                    <span>{compactMobileSplit ? `Vote ${firstName}` : `Vote for ${firstName}`}</span>
                  </>
                )}
              </button>
            )}
          </div>
        ) : (
          <div className="p-6 sm:p-8 flex-1 flex flex-col items-center justify-center text-center gap-2 text-[12.5px] text-[#526275]">
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-[#15202E]" />
                <span>Loading submission...</span>
              </>
            ) : (
              <span>Submission hidden until both competitors upload.</span>
            )}
          </div>
        )}
      </article>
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

  const headerTimerText = battle
    ? battle.status === "voting" && battle.votingEndsAtMs
      ? votingEnded
        ? "Ended"
        : formatCountdown(battle.votingEndsAtMs, nowMs)
      : battle.status === "open" ||
        battle.status === "pending_invite" ||
        battle.status === "submitting"
      ? formatCountdown(battle.submissionDeadlineMs, nowMs)
      : ""
    : "";

  return (
    <div
      className="fixed inset-0 z-50 bg-[#1B4370]/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full h-full sm:h-auto sm:max-h-[92dvh] sm:max-w-4xl bg-[#F7F9FC] text-[#15202E] sm:rounded-3xl border border-[#E2E8F0] shadow-2xl flex flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-label="Skill Face-Off Battle Detail"
      >
        {/* Editorial Top Bar */}
        <div
          className="px-3 sm:px-6 py-3 bg-white/95 backdrop-blur-md border-b border-[#E2E8F0] flex items-center justify-between gap-2.5 shrink-0"
          style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 10px)" }}
        >
          <button
            type="button"
            onClick={onClose}
            className="ss-btn ss-btn-tertiary ss-btn-icon text-[#15202E] shrink-0"
            aria-label="Back to Explore"
          >
            <ArrowLeft className="w-[18px] h-[18px]" strokeWidth={1.85} />
          </button>

          <div className="min-w-0 flex-1">
            <h2 className="text-[16px] sm:text-[18px] font-display font-semibold text-[#15202E] tracking-[-0.02em] line-clamp-1 leading-tight">
              {battle ? battle.challengeTitle : "Skill Face-Off"}
            </h2>
            {battle && (
              <div className="flex items-center gap-1.5 text-[12px] text-[#526275] font-medium mt-0.5 tabular-nums min-w-0">
                <span className="truncate max-w-[130px] sm:max-w-none">{battle.skillName}</span>
                <span aria-hidden="true" className="text-[#CBD5E1] shrink-0">
                  ·
                </span>
                <span className="hidden sm:inline shrink-0">{battle.difficulty}</span>
                <span aria-hidden="true" className="hidden sm:inline text-[#CBD5E1] shrink-0">
                  ·
                </span>
                <span
                  className={`font-semibold whitespace-nowrap shrink-0 ${
                    battle.status === "voting" && !votingEnded
                      ? "text-[#15202E]"
                      : battle.status === "completed"
                      ? "text-[#15202E]"
                      : deadlinePassed
                      ? "text-[#526275]"
                      : "text-[#15202E]"
                  }`}
                >
                  {statusText}
                </span>
                {headerTimerText && (
                  <>
                    <span aria-hidden="true" className="text-[#CBD5E1] shrink-0">
                      ·
                    </span>
                    <span className="whitespace-nowrap shrink-0">{headerTimerText}</span>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {battle && (
              <button
                type="button"
                onClick={() => void handleShareBattle()}
                className="ss-btn ss-btn-tertiary ss-btn-icon"
                aria-label="Share battle link"
              >
                {shareCopied ? (
                  <Check className="w-4 h-4 text-[#15202E]" strokeWidth={2} />
                ) : (
                  <Share2 className="w-4 h-4" strokeWidth={1.75} />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadDetail(false)}
              className="ss-btn ss-btn-tertiary ss-btn-icon"
              aria-label="Refresh battle"
            >
              <RefreshCw
                className={`w-4 h-4 ${loading ? "animate-spin text-[#15202E]" : ""}`}
                strokeWidth={1.75}
              />
            </button>
          </div>
        </div>

        {/* Main Scroll Area */}
        <div className="flex-1 overflow-y-auto px-3.5 sm:px-5 py-4 space-y-4">
          {loading && !battle ? (
            <div className="py-20 flex flex-col items-center justify-center gap-2.5 text-[#526275]">
              <Loader2 className="w-6 h-6 animate-spin text-[#15202E]" />
              <span className="text-[13px]">Loading battle...</span>
            </div>
          ) : errorMsg && !battle ? (
            <div className="p-4 rounded-2xl bg-[#FBF3F2] border border-[#EED6D5] text-[#B43C3A] text-[13px]">
              {errorMsg}
            </div>
          ) : battle ? (
            <>
              {errorMsg && (
                <div className="p-3.5 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] text-[#B43C3A] text-[12.5px] font-medium">
                  {errorMsg}
                </div>
              )}
              {actionMsg && (
                <div className="px-3.5 py-2.5 rounded-xl bg-white border border-[#CBD5E1] text-[#15202E] text-[12.5px] font-medium flex items-center justify-between gap-2 shadow-[0_1px_3px_rgba(27,67,112,0.04)]">
                  <span>{actionMsg}</span>
                  <button
                    type="button"
                    onClick={() => setActionMsg(null)}
                    className="w-7 h-7 rounded-lg hover:bg-[#EBF1F8] flex items-center justify-center text-[#526275] hover:text-[#15202E] cursor-pointer shrink-0"
                    aria-label="Dismiss message"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Integrated Challenge Brief Bar (shown at top only during active voting/judging) */}
              {isShowcaseVisible && !(battle.status === "completed" && battle.finalScores) && (
                <div className="px-4 sm:px-5 py-3.5 rounded-3xl bg-white border border-[#E3E9F2] shadow-[0_2px_10px_-3px_rgba(27,67,112,0.05)]">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-[12px]">
                        <span className="font-semibold text-[#15202E]">Competition Brief</span>
                        <span aria-hidden="true" className="text-[#CBD5E1]">
                          ·
                        </span>
                        <span className="text-[#526275] capitalize">{battle.submissionFormat}</span>
                        <span aria-hidden="true" className="text-[#CBD5E1] sm:hidden">
                          ·
                        </span>
                        <span className="text-[#526275] sm:hidden">{battle.difficulty}</span>
                      </div>
                      <p
                        className={`text-[13px] text-[#526275] leading-[1.6] mt-1 ${
                          !briefExpanded ? "line-clamp-2" : "whitespace-pre-wrap"
                        }`}
                      >
                        {battle.description}
                      </p>
                    </div>
                    {(battle.referenceImageUrl || battle.description.length > 90) && (
                      <button
                        type="button"
                        onClick={() => setBriefExpanded((v) => !v)}
                        className="text-[12px] font-semibold text-[#15202E] hover:text-[#133154] inline-flex items-center gap-0.5 shrink-0 cursor-pointer whitespace-nowrap mt-0.5 transition-colors"
                      >
                        <span>{briefExpanded ? "Less" : "Full Brief"}</span>
                        {briefExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" strokeWidth={1.75} />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.75} />
                        )}
                      </button>
                    )}
                  </div>

                  {briefExpanded && battle.referenceImageUrl && !brokenMedia[`ref-brief-${battle.id}`] && (
                    <div className="mt-3 rounded-xl overflow-hidden border border-[#E2E8F0] max-w-xs bg-[#EBF1F8]">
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

              {/* Minimal Winner Showcase & Voting Results (Completed Battles) */}
              {battle.status === "completed" && battle.finalScores && (() => {
                const isDraw = battle.winnerId === "draw";
                const isCreatorWinner = battle.winnerId === battle.creatorId;
                const winnerUid = isDraw
                  ? ""
                  : isCreatorWinner
                  ? battle.creatorId
                  : battle.opponentId || "";
                const winnerName = isDraw
                  ? "Competition Draw"
                  : isCreatorWinner
                  ? battle.creatorName
                  : battle.opponentName || "Competitor B";
                const winnerUsername = isDraw
                  ? ""
                  : isCreatorWinner
                  ? battle.creatorUsername
                  : battle.opponentUsername || "";
                const winnerPhoto = isDraw
                  ? ""
                  : isCreatorWinner
                  ? battle.creatorPhoto
                  : battle.opponentPhoto || "";
                const winnerVerified = isDraw
                  ? false
                  : isCreatorWinner
                  ? battle.creatorVerified
                  : battle.opponentVerified;

                const scoreA = battle.finalScores.finalScoreA;
                const scoreB = battle.finalScores.finalScoreB;
                const xpA = battle.finalScores.xpAwarded.creator;
                const xpB = battle.finalScores.xpAwarded.opponent;

                const primaryXpValue = isDraw ? xpA : isCreatorWinner ? xpA : xpB;
                const secondaryXpValue = isDraw ? xpB : isCreatorWinner ? xpB : xpA;

                const competitorRows = [
                  {
                    uid: battle.creatorId,
                    name: battle.creatorName,
                    photo: battle.creatorPhoto,
                    score: scoreA,
                    won: isCreatorWinner,
                  },
                  {
                    uid: battle.opponentId || "opponent",
                    name: battle.opponentName || "Opponent",
                    photo: battle.opponentPhoto || "",
                    score: scoreB,
                    won: battle.winnerId === battle.opponentId,
                  },
                ];

                const hasRematch = Boolean(isCompetitor && onRematch && battle.opponentId);

                return (
                  <div className="space-y-4">
                    {/* 1. Editorial Winner Showcase */}
                    <section
                      aria-label="Winner Announcement"
                      className="relative -mx-3.5 sm:mx-0 -mt-4 sm:mt-0 sm:rounded-3xl bg-gradient-to-b from-white via-[#EBF1F8] to-[#E2E8F0] border-b sm:border border-[#E2E8F0] px-6 sm:px-8 pt-8 pb-7 shadow-[0_12px_32px_-16px_rgba(27,67,112,0.12)] overflow-hidden"
                    >
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 w-64 h-40 rounded-full bg-[radial-gradient(circle,rgba(168,131,72,0.1)_0%,rgba(245,242,235,0)_72%)]"
                      />

                      <div className="relative flex flex-col items-center text-center">
                        {isDraw ? (
                          <div className="flex flex-col items-center">
                            <div className="flex items-center -space-x-3">
                              <UserAvatar
                                userId={battle.creatorId}
                                src={battle.creatorPhoto}
                                name={battle.creatorName}
                                className="w-16 h-16 sm:w-20 sm:h-20 ring-[3px] ring-white shadow-[0_10px_28px_-10px_rgba(27,67,112,0.14)]"
                              />
                              <UserAvatar
                                userId={battle.opponentId || "opponent"}
                                src={battle.opponentPhoto}
                                name={battle.opponentName || "Opponent"}
                                className="w-16 h-16 sm:w-20 sm:h-20 ring-[3px] ring-white shadow-[0_10px_28px_-10px_rgba(27,67,112,0.14)]"
                              />
                            </div>
                            <span className="mt-4 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#EBF1F8] text-[#15202E] border border-[#CBD5E1] text-[11.5px] font-semibold tracking-[-0.01em]">
                              <Trophy className="w-3 h-3 text-[#A88348]" strokeWidth={2} />
                              <span>Draw</span>
                            </span>
                            <h3 className="mt-2.5 text-[24px] sm:text-[28px] font-display font-semibold tracking-[-0.03em] text-[#15202E] leading-[1.15]">
                              {winnerName}
                            </h3>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              if (!winnerUid) return;
                              onClose();
                              onSelectUser(winnerUid);
                            }}
                            className="flex flex-col items-center group cursor-pointer"
                          >
                            <UserAvatar
                              userId={winnerUid}
                              src={winnerPhoto}
                              name={winnerName}
                              className="w-20 h-20 sm:w-24 sm:h-24 ring-[3px] ring-white shadow-[0_14px_34px_-12px_rgba(27,67,112,0.2),0_2px_8px_rgba(27,67,112,0.06)] transition-transform duration-200 ease-out group-hover:scale-[1.03]"
                            />

                            <span className="mt-4 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#EBF1F8] text-[#15202E] border border-[#E2E8F0] text-[11.5px] font-semibold tracking-[-0.01em]">
                              <Trophy className="w-3 h-3 text-[#A88348]" strokeWidth={2} />
                              <span>Winner</span>
                            </span>

                            <div className="mt-2.5 flex items-center justify-center gap-1.5 max-w-full">
                              <h3 className="text-[24px] sm:text-[28px] font-display font-semibold tracking-[-0.03em] text-[#15202E] group-hover:text-[#15202E] leading-[1.15] truncate transition-colors">
                                {winnerName}
                              </h3>
                              {winnerVerified && (
                                <BadgeCheck
                                  className="w-[18px] h-[18px] text-[#15202E] shrink-0"
                                  strokeWidth={1.9}
                                />
                              )}
                            </div>

                            {winnerUsername && (
                              <p className="mt-1 text-[13px] font-normal text-[#526275] truncate max-w-full">
                                @{winnerUsername}
                              </p>
                            )}
                          </button>
                        )}

                        {/* 2. Minimal Two-Column XP Strip */}
                        <div className="mt-6 w-full max-w-[340px] rounded-2xl bg-white border border-[#E2E8F0] px-4 py-3 shadow-[0_2px_10px_-4px_rgba(27,67,112,0.06)] grid grid-cols-2 divide-x divide-[#E2E8F0] tabular-nums">
                          <div className="pr-3 text-center">
                            <p className="text-[11.5px] font-medium text-[#526275] truncate">
                              {isDraw ? battle.creatorName.split(" ")[0] : "Winner"}
                            </p>
                            <p
                              className={`text-[17px] font-display font-semibold tracking-[-0.02em] mt-0.5 ${
                                isDraw ? "text-[#15202E]" : "text-[#15202E]"
                              }`}
                            >
                              +{primaryXpValue} XP
                            </p>
                          </div>
                          <div className="pl-3 text-center">
                            <p className="text-[11.5px] font-medium text-[#526275] truncate">
                              {isDraw ? (battle.opponentName || "Opponent").split(" ")[0] : "Runner-up"}
                            </p>
                            <p className="text-[17px] font-display font-semibold tracking-[-0.02em] text-[#15202E] mt-0.5">
                              +{secondaryXpValue} XP
                            </p>
                          </div>
                        </div>

                        {/* 3. Compact Balanced Action Buttons */}
                        {(onViewRankings || hasRematch) && (
                          <div
                            className={`mt-4 w-full max-w-[340px] grid gap-2.5 ${
                              onViewRankings && hasRematch ? "grid-cols-2" : "grid-cols-1"
                            }`}
                          >
                            {onViewRankings && (
                              <button
                                type="button"
                                onClick={onViewRankings}
                                className="ss-btn ss-btn-secondary ss-btn-lg"
                              >
                                <Award className="w-3.5 h-3.5 text-[#15202E]" strokeWidth={1.75} />
                                <span>Rankings</span>
                              </button>
                            )}
                            {hasRematch && onRematch && (
                              <button
                                type="button"
                                onClick={() => onRematch(battle)}
                                className="ss-btn ss-btn-primary ss-btn-lg"
                              >
                                <Swords className="w-3.5 h-3.5 text-white" strokeWidth={1.75} />
                                <span>Rematch</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </section>

                    {/* 4. Simplified Voting Results */}
                    <section
                      aria-label="Voting Results"
                      className="rounded-2xl bg-white border border-[#E2E8F0] px-5 py-4 sm:px-6 sm:py-5 shadow-[0_2px_12px_-6px_rgba(27,67,112,0.05)]"
                    >
                      <h4 className="text-[14px] font-display font-semibold tracking-[-0.015em] text-[#15202E] pb-3 border-b border-[#E2E8F0]">
                        Voting Results
                      </h4>

                      <div className="divide-y divide-[#E2E8F0]">
                        {competitorRows.map((row) => (
                          <div key={row.uid} className="py-3.5 last:pb-0.5 space-y-2.5">
                            <div className="flex items-center justify-between gap-3">
                              <div className="flex items-center gap-3 min-w-0">
                                <UserAvatar
                                  userId={row.uid}
                                  src={row.photo}
                                  name={row.name}
                                  className="w-9 h-9 ring-1 ring-[#CBD5E1] shrink-0"
                                />
                                <div className="min-w-0">
                                  <p className="text-[14px] font-semibold text-[#15202E] truncate">
                                    {row.name}
                                  </p>
                                  <p
                                    className={`text-[12px] mt-0.5 ${
                                      row.won
                                        ? "font-semibold text-[#15202E]"
                                        : "font-normal text-[#526275]"
                                    }`}
                                  >
                                    {isDraw ? "Tied" : row.won ? "Winner" : "Runner-up"}
                                  </p>
                                </div>
                              </div>

                              <span
                                className={`text-[22px] sm:text-[24px] font-display font-semibold tracking-[-0.03em] leading-none tabular-nums shrink-0 ${
                                  row.won || row.score > 0 ? "text-[#15202E]" : "text-[#7B8A9C]"
                                }`}
                              >
                                {row.score}%
                              </span>
                            </div>

                            <div className="h-2 w-full rounded-full bg-[#EBF1F8] overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all duration-500 ease-out ${
                                  row.won ? "bg-[#1B4370]" : isDraw ? "bg-[#1B4370]" : "bg-[#B5AFA5]"
                                }`}
                                style={{ width: `${row.score}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>

                    {/* 5. Minimal Collapsed Competition Brief */}
                    <div className="px-4 sm:px-5 py-3 rounded-2xl bg-white border border-[#E2E8F0]">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[13px] font-medium text-[#15202E]">
                          Competition Brief
                        </span>
                        <button
                          type="button"
                          onClick={() => setBriefExpanded((v) => !v)}
                          className="text-[12.5px] font-medium text-[#15202E] hover:text-[#133154] inline-flex items-center gap-1 shrink-0 cursor-pointer whitespace-nowrap transition-colors"
                        >
                          <span>{briefExpanded ? "Hide" : "View"}</span>
                          {briefExpanded ? (
                            <ChevronUp className="w-3.5 h-3.5" strokeWidth={1.75} />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.75} />
                          )}
                        </button>
                      </div>
                      {briefExpanded && (
                        <div className="mt-2.5 pt-2.5 border-t border-[#E2E8F0] space-y-2.5">
                          <p className="text-[13px] text-[#526275] leading-[1.6] whitespace-pre-wrap">
                            {battle.description}
                          </p>
                          {battle.referenceImageUrl &&
                            !brokenMedia[`ref-brief-${battle.id}`] && (
                              <div className="rounded-xl overflow-hidden border border-[#E2E8F0] max-w-xs bg-[#EBF1F8]">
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
                                  className="w-full h-32 object-contain cursor-zoom-in"
                                />
                              </div>
                            )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* PUBLISHED SUBMISSION COMPARISON */}
              {isShowcaseVisible && (
                <>
                  {/* Submitted Entries Header & Mobile View Toggle */}
                  <div className="flex items-center justify-between gap-3 pt-1 px-0.5">
                    <div className="min-w-0">
                      <h3 className="text-[15px] font-display font-semibold tracking-[-0.015em] text-[#15202E] truncate">
                        {battle.status === "completed" ? "Submitted Entries" : "Battle Entries"}
                      </h3>
                      {battle.status !== "completed" && (
                        <p className="text-[12px] text-[#526275] min-w-0 truncate mt-0.5">
                          {battle.status === "voting" && !votingEnded
                            ? detail?.myVote
                              ? `Voted for ${
                                  detail.myVote === battle.creatorId
                                    ? battle.creatorName.split(" ")[0]
                                    : (battle.opponentName || "Opponent").split(" ")[0]
                                }`
                              : isCompetitor
                              ? "Blind voting in progress"
                              : "Inspect both entries and cast your vote"
                            : "Voting window closed"}
                        </p>
                      )}
                    </div>

                    {battle.opponentId && (
                      <div
                        role="group"
                        aria-label="Entry layout view"
                        className="md:hidden inline-flex items-center gap-0.5 p-1 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] shrink-0"
                      >
                        <button
                          type="button"
                          onClick={() => setMobileCompareMode("stacked")}
                          className={`min-h-[36px] px-3 rounded-lg text-[12px] font-medium transition-all duration-150 cursor-pointer whitespace-nowrap ${
                            mobileCompareMode === "stacked"
                              ? "bg-white text-[#15202E] border border-[#CBD5E1] font-semibold shadow-2xs"
                              : "text-[#526275] hover:text-[#15202E] border border-transparent"
                          }`}
                        >
                          Full
                        </button>
                        <button
                          type="button"
                          onClick={() => setMobileCompareMode("split")}
                          className={`min-h-[36px] px-3 rounded-lg text-[12px] font-medium transition-all duration-150 cursor-pointer whitespace-nowrap ${
                            mobileCompareMode === "split"
                              ? "bg-white text-[#15202E] border border-[#CBD5E1] font-semibold shadow-2xs"
                              : "text-[#526275] hover:text-[#15202E] border border-transparent"
                          }`}
                        >
                          Side-by-Side
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Desktop Side-by-Side OR Mobile Full / Side-by-Side with VS Connector */}
                  <div className="relative">
                    {battle.opponentId && (
                      <div
                        className={`${
                          mobileCompareMode === "split" ? "flex" : "hidden md:flex"
                        } pointer-events-none absolute top-3.5 left-1/2 -translate-x-1/2 z-10 items-center justify-center`}
                      >
                        <span className="w-8 h-8 rounded-full bg-[#1B4370] text-white border-[2.5px] border-[#F7F9FC] text-[10px] font-extrabold tracking-[0.07em] flex items-center justify-center shadow-[0_6px_16px_rgba(27,67,112,0.26)]">
                          VS
                        </span>
                      </div>
                    )}

                    <div
                      className={`grid items-stretch ${
                        mobileCompareMode === "split"
                          ? "grid-cols-2 gap-2.5 md:gap-4"
                          : "grid-cols-1 md:grid-cols-2 gap-3.5 md:gap-4"
                      }`}
                    >
                      {renderCompetitorShowcase(
                        "A",
                        battle.creatorId,
                        battle.creatorName,
                        battle.creatorUsername,
                        battle.creatorPhoto,
                        battle.creatorVerified,
                        detail?.submissionA || null,
                        mobileCompareMode === "split"
                      )}
                      {battle.opponentId && mobileCompareMode === "stacked" && (
                        <div className="md:hidden flex items-center justify-center gap-3 -my-1 pointer-events-none">
                          <span className="h-px flex-1 bg-[#DCE5F0]" />
                          <span className="w-8 h-8 rounded-full bg-[#1B4370] text-white border-2 border-white text-[10px] font-extrabold tracking-[0.07em] flex items-center justify-center shadow-[0_4px_12px_rgba(27,67,112,0.24)]">
                            VS
                          </span>
                          <span className="h-px flex-1 bg-[#DCE5F0]" />
                        </div>
                      )}
                      {battle.opponentId &&
                        renderCompetitorShowcase(
                          "B",
                          battle.opponentId,
                          battle.opponentName || "Opponent",
                          battle.opponentUsername || "",
                          battle.opponentPhoto || "",
                          battle.opponentVerified,
                          detail?.submissionB || null,
                          mobileCompareMode === "split"
                        )}
                    </div>
                  </div>

                  {/* Community Standings & Battle Timeline (Active Voting / Judging only) */}
                  {!(battle.status === "completed" && battle.finalScores) && (
                    <div className="p-4 sm:p-5 rounded-3xl bg-white border border-[#E3E9F2] space-y-3.5 shadow-[0_2px_10px_-3px_rgba(27,67,112,0.05)]">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="text-[14px] font-display font-semibold tracking-[-0.01em] text-[#15202E]">
                            Community Standings
                          </h3>
                          {!canSeeVoteBreakdown && (
                            <p className="text-[12.5px] text-[#526275] mt-0.5 leading-relaxed">
                              {isCompetitor
                                ? "Blind voting stays sealed until the 24h window closes."
                                : "Vote on Entry A or B above to unlock live community standings."}
                            </p>
                          )}
                        </div>

                        {canSeeVoteBreakdown ? (
                          <span className="text-[12px] text-[#15202E] font-semibold tabular-nums shrink-0 whitespace-nowrap">
                            {battle.totalVotes} {battle.totalVotes === 1 ? "vote" : "votes"} ·{" "}
                            {battle.judgingMode === "community_plus_judges"
                              ? "70/30 Split"
                              : "Community"}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#526275] shrink-0 whitespace-nowrap">
                            <Lock className="w-3.5 h-3.5 text-[#526275]" strokeWidth={1.75} />
                            <span>Sealed</span>
                          </span>
                        )}
                      </div>

                      {!canSeeVoteBreakdown ? (
                        <div className="rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] p-3 flex items-center gap-3">
                          <div className="w-8 h-8 rounded-lg bg-white border border-[#CBD5E1] flex items-center justify-center shrink-0">
                            <EyeOff className="w-4 h-4 text-[#15202E]" strokeWidth={1.75} />
                          </div>
                          <div className="min-w-0">
                            <p className="text-[12.5px] font-semibold text-[#15202E]">
                              Standings hidden during blind voting
                            </p>
                            <p className="text-[11.5px] text-[#526275] mt-0.5">
                              Prevents bandwagon voting until{" "}
                              {isCompetitor ? "voting closes" : "you submit your vote"}.
                            </p>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <div className="flex items-baseline justify-between gap-2 text-[12.5px] font-semibold tabular-nums">
                            <span className="text-[#15202E] truncate">
                              {battle.creatorName.split(" ")[0]} · {communityPercentages.pctA}% (
                              {battle.votesCountA})
                            </span>
                            <span className="text-[#526275] truncate text-right">
                              {(battle.opponentName || "Opponent").split(" ")[0]} ·{" "}
                              {communityPercentages.pctB}% ({battle.votesCountB})
                            </span>
                          </div>
                          <div className="h-2 rounded-full bg-[#EBF1F8] overflow-hidden flex gap-0.5">
                            {communityPercentages.pctA > 0 && (
                              <div
                                className="h-full rounded-full bg-[#1B4370] transition-all duration-300"
                                style={{ width: `${communityPercentages.pctA}%` }}
                              />
                            )}
                            {communityPercentages.pctB > 0 && (
                              <div
                                className="h-full rounded-full bg-[#B5AFA5] transition-all duration-300"
                                style={{ width: `${communityPercentages.pctB}%` }}
                              />
                            )}
                          </div>
                        </div>
                      )}

                      {/* Clean 3-Stage Battle Progress Stepper */}
                      <div className="pt-3 border-t border-[#E2E8F0] grid grid-cols-3 gap-2 text-[12px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="w-4 h-4 rounded-full bg-[#1B4370] text-white flex items-center justify-center shrink-0">
                            <Check className="w-2.5 h-2.5" strokeWidth={2.2} />
                          </span>
                          <span className="text-[#15202E] font-medium truncate">
                            Entries Live
                          </span>
                        </div>

                        <div className="flex items-center justify-center gap-1.5 min-w-0">
                          <span
                            className={`w-4 h-4 rounded-full flex items-center justify-center shrink-0 text-[10.5px] font-bold ${
                              votingEnded
                                ? "bg-[#1B4370] text-white"
                                : "bg-[#EBF1F8] border border-[#1B4370] text-[#15202E]"
                            }`}
                          >
                            {votingEnded ? (
                              <Check className="w-2.5 h-2.5" strokeWidth={2.2} />
                            ) : (
                              "2"
                            )}
                          </span>
                          <span
                            className={`truncate font-medium ${
                              votingEnded
                                ? "text-[#15202E]"
                                : "text-[#15202E] font-semibold"
                            }`}
                          >
                            {votingEnded ? "Voting Closed" : "24h Voting"}
                          </span>
                        </div>

                        <div className="flex items-center justify-end gap-1.5 min-w-0">
                          <span className="w-4 h-4 rounded-full flex items-center justify-center shrink-0 text-[10.5px] font-bold bg-[#EBF1F8] text-[#526275]">
                            3
                          </span>
                          <span className="truncate font-medium text-[#526275]">
                            Winner & XP
                          </span>
                        </div>
                      </div>

                      {((battle.status === "voting" && votingEnded) ||
                        (battle.status === "judging" && (detail?.judgeScores.length || 0) >= 3)) &&
                        (canFinalize ? (
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void handleFinalize()}
                            className="w-full ss-btn ss-btn-primary ss-btn-lg"
                          >
                            {busyAction && <Loader2 className="w-4 h-4 animate-spin text-white" />}
                            <span>Finalize Official Result & Award XP</span>
                          </button>
                        ) : (
                          <p className="text-[12px] text-[#526275] text-center pt-1">
                            Voting closed · Official results finalizing shortly.
                          </p>
                        ))}

                      {battle.status === "judging" && (detail?.judgeScores.length || 0) < 3 && (
                        <p className="text-[12px] text-[#526275] font-medium pt-1">
                          Awaiting {3 - (detail?.judgeScores.length || 0)} more approved judge scorecard(s) before final calculation.
                        </p>
                      )}
                    </div>
                  )}
                </>
              )}

              {/* PRE-VOTING UNIFIED MATCHUP SHEET */}
              {!isShowcaseVisible && (
                <div className="rounded-3xl bg-white border border-[#E3E9F2] divide-y divide-[#EAEFF6] overflow-hidden shadow-[0_2px_10px_-3px_rgba(27,67,112,0.06)]">
                  {/* 1. Light Two-Column Matchup Stage */}
                  <div className="bg-gradient-to-b from-[#EDF3FA] to-[#F5F8FC] px-4 py-6 sm:p-7 space-y-5">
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
            className="fixed inset-0 z-[60] bg-[#1B4370]/95 flex flex-col justify-between p-4 select-none"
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
          className="fixed inset-0 z-[60] bg-[#1B4370]/55 backdrop-blur-xs flex items-center justify-center p-4"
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
          className="fixed inset-0 z-[60] bg-[#1B4370]/55 backdrop-blur-xs flex items-center justify-center p-4"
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
    </div>
  );
}
