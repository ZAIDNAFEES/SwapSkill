import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Award,
  BadgeCheck,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Loader2,
  Play,
  RefreshCw,
  Star,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { doc, serverTimestamp, updateDoc } from "firebase/firestore";
import { db } from "../firebase";
import { Session, UserProfile } from "../types";
import { UserAvatar } from "./UserAvatar";
import { resolveUserAvatarUrl } from "../utils/avatar";
import { completeSessionWithServerRewards, submitSessionReviewWithServerRewards } from "../services/rewardsClient";
import { formatFriendlyApiError } from "../utils/apiConfig";
import { logWarn } from "../utils/logger";
import { useProfilesCacheMap } from "../stores/appCacheStore";

export interface PostSessionOutcomeMeta {
  sessionId: string;
  mode: "complete" | "pause";
  durationSeconds: number;
  remainingSeconds: number;
  partnerUid: string;
  partnerName: string;
  partnerPhoto?: string;
  skillName?: string;
  sessionDuration?: number;
  scheduledTime?: any;
  sessionEndTime?: any;
  completionVerified?: boolean;
  verifiedOverlapSeconds?: number;
}

interface PostSessionSummaryModalProps {
  isOpen: boolean;
  outcome: PostSessionOutcomeMeta | null;
  session: Session | null;
  currentUserId: string;
  currentUserProfile: UserProfile | null;
  profilesCache: Record<string, UserProfile>;
  onClose: () => void;
  onRejoinSession: () => void;
  onOpenCertificate: (session: Session) => void;
  onNavigateToSessions?: () => void;
}

const ENDORSEMENT_STRENGTHS = [
  "Clear Explanations",
  "Patient Mentor",
  "Practical Examples",
  "Well Prepared",
  "Respectful",
];

const RATING_LABELS: Record<number, string> = {
  1: "Needs work",
  2: "Fair",
  3: "Good",
  4: "Great",
  5: "Exceptional",
};

function formatDurationClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}h ${mins}m`;
  }
  if (mins > 0) {
    return `${mins}m ${secs.toString().padStart(2, "0")}s`;
  }
  return `${secs}s`;
}

function parseTimestampMs(val: any): number | null {
  if (!val) return null;
  if (typeof val === "number" && !Number.isNaN(val)) return val;
  if (typeof val?.toMillis === "function") {
    try {
      return val.toMillis();
    } catch (_) {
      // INTENTIONAL: Non-Timestamp objects fall back to other timestamp parsers below.
    }
  }
  if (typeof val?.seconds === "number") return val.seconds * 1000;
  if (val instanceof Date) return val.getTime();
  const parsed = Date.parse(String(val));
  return Number.isNaN(parsed) ? null : parsed;
}

export default function PostSessionSummaryModal({
  isOpen,
  outcome,
  session,
  currentUserId,
  currentUserProfile,
  profilesCache,
  onClose,
  onRejoinSession,
  onOpenCertificate,
  onNavigateToSessions,
}: PostSessionSummaryModalProps) {
  const storeProfilesCache = useProfilesCacheMap();
  const resolvedProfilesCache = Object.keys(storeProfilesCache).length > 0 ? storeProfilesCache : profilesCache;
  const [mode, setMode] = useState<"complete" | "pause">(outcome?.mode || "complete");
  const [rating, setRating] = useState<number>(5);
  const [taughtProperly, setTaughtProperly] = useState<"yes" | "partial" | "no">("yes");
  const [selectedChips, setSelectedChips] = useState<string[]>([]);
  const [feedbackText, setFeedbackText] = useState<string>("");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [completingPause, setCompletingPause] = useState<boolean>(false);
  const [pausedCompletionVerified, setPausedCompletionVerified] = useState<boolean>(false);
  const [reviewError, setReviewError] = useState<string>("");
  const [reviewSubmitted, setReviewSubmitted] = useState<boolean>(false);
  const [skippedToCert, setSkippedToCert] = useState<boolean>(false);
  const [submittedRatingValue, setSubmittedRatingValue] = useState<number | null>(null);
  const [liveRemainingSeconds, setLiveRemainingSeconds] = useState<number>(
    outcome?.remainingSeconds ?? 0
  );

  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const feedbackInputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!isOpen || !outcome) return;
    setMode(outcome.mode);
    setPausedCompletionVerified(Boolean(outcome.completionVerified));
    setRating(5);
    setTaughtProperly("yes");
    setSelectedChips([]);
    setFeedbackText("");
    setReviewError("");
    setSkippedToCert(false);
    setSubmittedRatingValue(null);
    const alreadyReviewed =
      Array.isArray(session?.reviewedBy) && session.reviewedBy.includes(currentUserId);
    setReviewSubmitted(alreadyReviewed);
    setLiveRemainingSeconds(outcome.remainingSeconds ?? 0);

    // Preload CertificateModal chunk so switching to certificate view is instantaneous
    void import("./CertificateModal").catch((err) => {
      logWarn("chunk.preload", err);
    });

    // Always anchor scroll at the very top when opening
    requestAnimationFrame(() => {
      if (scrollBodyRef.current) {
        scrollBodyRef.current.scrollTop = 0;
      }
    });
  }, [isOpen, outcome?.sessionId, outcome?.mode]);

  // Live countdown ticker while paused so user sees exact time left to rejoin
  useEffect(() => {
    if (!isOpen || mode !== "pause" || !outcome) return;
    const deadlineMs = (() => {
      const explicitEnd = parseTimestampMs(session?.sessionEndTime ?? outcome.sessionEndTime);
      if (explicitEnd) return explicitEnd;
      const startMs = parseTimestampMs(session?.scheduledTime ?? outcome.scheduledTime);
      const mins = session?.duration || outcome.sessionDuration || 30;
      if (startMs) return startMs + mins * 60_000;
      return Date.now() + (outcome.remainingSeconds ?? 0) * 1000;
    })();

    const tick = () => {
      const rem = Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000));
      setLiveRemainingSeconds(rem);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [isOpen, mode, outcome, session?.sessionEndTime, session?.scheduledTime, session?.duration]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen, onClose]);

  const partnerUid = useMemo(() => {
    if (outcome?.partnerUid) return outcome.partnerUid;
    if (!session) return "";
    const isTeacher = session.teacherId === currentUserId;
    return isTeacher
      ? session.learnerId || session.studentId || ""
      : session.teacherId || "";
  }, [outcome?.partnerUid, session, currentUserId]);

  const partnerProfile = partnerUid ? resolvedProfilesCache[partnerUid] : undefined;
  const partnerName =
    partnerProfile?.fullName ||
    outcome?.partnerName ||
    (session
      ? session.teacherId === currentUserId
        ? session.learnerName || session.studentName
        : session.teacherName
      : "") ||
    "Swap Partner";

  const partnerPhoto = resolveUserAvatarUrl(partnerProfile, {
    explicitSrc: outcome?.partnerPhoto,
  });

  const skillName =
    outcome?.skillName || session?.skillName || session?.skill || "Skill Exchange";

  const effectiveSession: Session = useMemo(() => {
    if (session) {
      return {
        ...session,
        status: mode === "complete" ? "Completed" : session.status,
        rating: submittedRatingValue ?? session.rating,
        actualDuration:
          session.actualDuration ||
          Math.max(1, Math.round((outcome?.durationSeconds || 0) / 60)) ||
          session.duration ||
          30,
      };
    }

    const myName = currentUserProfile?.fullName || "SwapSkill Member";
    return {
      id: outcome?.sessionId || `session_${Date.now()}`,
      teacherId: partnerUid || "partner",
      learnerId: currentUserId,
      teacherName: partnerName,
      learnerName: myName,
      teacherPhoto: partnerPhoto,
      learnerPhoto: resolveUserAvatarUrl(currentUserProfile),
      skillName,
      status: mode === "complete" ? "Completed" : "confirmed",
      scheduledTime: outcome?.scheduledTime || new Date(),
      sessionEndTime: outcome?.sessionEndTime,
      createdAt: new Date(),
      duration: outcome?.sessionDuration || 30,
      actualDuration: Math.max(1, Math.round((outcome?.durationSeconds || 0) / 60)),
      completedAt: new Date(),
      rating: submittedRatingValue ?? undefined,
    };
  }, [
    session,
    mode,
    submittedRatingValue,
    outcome,
    currentUserProfile,
    partnerUid,
    partnerName,
    partnerPhoto,
    currentUserId,
    skillName,
  ]);

  if (!isOpen || !outcome) return null;

  const handleCompleteFromPause = async () => {
    if (completingPause) return;
    setCompletingPause(true);
    try {
      const res = await completeSessionWithServerRewards(outcome.sessionId);
      setPausedCompletionVerified(Boolean(res?.completionVerified));
    } catch (err) {
      console.warn("[PostSessionSummary] Server complete sync fallback:", err);
      try {
        await updateDoc(doc(db, "sessions", outcome.sessionId), {
          status: "Completed",
          sessionEnded: true,
          isEnded: true,
          meetingEnded: true,
          currentCallId: null,
          currentCallCallerId: null,
          actualEndTime: serverTimestamp(),
          completedAt: serverTimestamp(),
        });
      } catch (innerErr) {
        console.warn("[PostSessionSummary] Non-fatal session finalize error:", innerErr);
      }
    } finally {
      setCompletingPause(false);
      setMode("complete");
    }
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const trimmedComment = feedbackText.trim();
    const resolvedComment =
      trimmedComment || (selectedChips.length > 0 ? selectedChips.join(" · ") : "");

    if (!resolvedComment) {
      setReviewError("Add a brief note or select a highlight above.");
      feedbackInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setReviewError("");

    try {
      await submitSessionReviewWithServerRewards({
        sessionId: outcome.sessionId,
        rating,
        comment: resolvedComment,
        taughtProperly,
        feedbackChips: selectedChips,
        partnerUid,
        skillName,
        reviewerName: currentUserProfile?.fullName,
      });

      setSubmittedRatingValue(rating);
      setReviewSubmitted(true);
    } catch (err: any) {
      console.error("[PostSessionSummary] Review submission failed:", err);
      setReviewError(
        formatFriendlyApiError(err, "Could not save review right now. Please try again.")
      );
    } finally {
      setSubmitting(false);
    }
  };

  const isVerifiedCompletion = Boolean(
    outcome?.completionVerified || pausedCompletionVerified || session?.completionVerified
  );
  const showCertificateStage = mode === "complete" && (reviewSubmitted || skippedToCert);

  const modalContent = (
    <AnimatePresence>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={mode === "pause" ? "Session paused" : "Swap completed"}
        onClick={onClose}
        className="fixed inset-0 z-[140] bg-[#1B4370]/45 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4 font-sans"
        style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 12px)" }}
      >
        <motion.div
          initial={{ opacity: 0, y: 24, scale: 0.985 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 18, scale: 0.985 }}
          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          onClick={(e) => e.stopPropagation()}
          className="w-full sm:max-w-[460px] max-h-[calc(100dvh-max(env(safe-area-inset-top,0px),16px))] flex flex-col rounded-t-[28px] sm:rounded-[28px] bg-[#FFFFFF] border-t sm:border border-[#E2E8F0] shadow-2xl overflow-hidden text-[#15202E]"
        >
          {/* Clean Editorial Header */}
          <div className="px-5 pt-3 pb-4 border-b border-[#E2E8F0] shrink-0 bg-[#FFFFFF]">
            <div className="w-9 h-1 rounded-full bg-[#CBD5E1] mx-auto mb-3 sm:hidden" />

            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <UserAvatar
                  user={partnerProfile}
                  userId={partnerUid}
                  src={partnerPhoto}
                  name={partnerName}
                  className="w-12 h-12 border border-[#E2E8F0] shrink-0"
                />

                <div className="min-w-0">
                  <h2 className="font-display text-[18px] font-bold tracking-tight text-[#15202E] leading-tight truncate">
                    {mode === "pause" ? "Session paused" : "Swap completed"}
                  </h2>
                  <div className="flex items-center gap-1.5 text-[12.5px] text-[#526275] mt-0.5 truncate tabular-nums">
                    <span className="font-medium text-[#15202E] truncate">{partnerName}</span>
                    {partnerProfile?.verified && (
                      <BadgeCheck
                        className="w-3.5 h-3.5 text-[#15202E] shrink-0"
                        aria-label="Verified member"
                      />
                    )}
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{skillName}</span>
                    <span aria-hidden="true">·</span>
                    <span className="shrink-0">{formatDurationClock(outcome.durationSeconds)}</span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close summary"
                className="ss-btn ss-btn-tertiary ss-btn-icon !rounded-full -mr-1.5 shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {mode === "pause" ? (
            <div
              ref={scrollBodyRef}
              className="flex-1 overflow-y-auto overscroll-contain p-5 space-y-5"
              style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 20px)" }}
            >
              <div className="flex items-start gap-3.5 pt-1">
                <div className="w-10 h-10 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center text-[#15202E] shrink-0 mt-0.5">
                  <RefreshCw className="w-4.5 h-4.5" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-display text-[15px] font-semibold text-[#15202E]">
                    Room stays open
                  </h3>
                  <p className="text-[13px] text-[#526275] leading-relaxed mt-1 tabular-nums">
                    {liveRemainingSeconds > 0
                      ? `${formatDurationClock(liveRemainingSeconds)} left in this session window. Rejoin anytime or finalize now to view your certificate.`
                      : "You stepped out without ending the session. Rejoin anytime or mark it complete to issue your certificate."}
                  </p>
                </div>
              </div>

              <div className="space-y-2.5 pt-1">
                <button
                  id="post-session-rejoin-btn"
                  type="button"
                  onClick={onRejoinSession}
                  className="w-full ss-btn ss-btn-primary ss-btn-lg !min-h-[48px] !rounded-2xl"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>Rejoin Session</span>
                </button>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    id="post-session-finalize-btn"
                    type="button"
                    disabled={completingPause}
                    onClick={handleCompleteFromPause}
                    className="ss-btn ss-btn-secondary ss-btn-lg whitespace-nowrap"
                  >
                    {completingPause ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#526275]" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-[#15202E]" />
                    )}
                    <span>End &amp; Rate</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onNavigateToSessions?.();
                      onClose();
                    }}
                    className="ss-btn ss-btn-secondary ss-btn-lg whitespace-nowrap"
                  >
                    <Calendar className="w-4 h-4 text-[#15202E]" />
                    <span>Sessions</span>
                  </button>
                </div>
              </div>
            </div>
          ) : !showCertificateStage ? (
            <form onSubmit={handleSubmitReview} className="flex flex-col flex-1 min-h-0">
              {/* Clean Scrollable Sections Separated by Hairline Dividers */}
              <div
                ref={scrollBodyRef}
                className="flex-1 overflow-y-auto overscroll-contain px-5 divide-y divide-[#E2E8F0] mobile-scroll"
              >
                {reviewError && (
                  <div className="py-3">
                    <p className="px-3.5 py-2.5 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] text-[#B43C3A] text-[12.5px] font-medium">
                      {reviewError}
                    </p>
                  </div>
                )}

                {/* 1. Star Rating */}
                <div className="py-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13.5px] font-semibold text-[#15202E]">
                      How was your session?
                    </span>
                    <span className="text-[12.5px] font-semibold text-[#8C6D3A] tabular-nums">
                      {RATING_LABELS[rating]}
                    </span>
                  </div>

                  <div className="flex items-center justify-between max-w-[300px] mx-auto pt-1">
                    {[1, 2, 3, 4, 5].map((starVal) => {
                      const active = starVal <= rating;
                      return (
                        <button
                          key={starVal}
                          id={`post-session-star-${starVal}`}
                          type="button"
                          onClick={() => setRating(starVal)}
                          aria-label={`Rate ${starVal} out of 5`}
                          className="min-w-[48px] min-h-[48px] rounded-xl flex items-center justify-center hover:bg-[#F7F9FC] transition active:scale-90 cursor-pointer"
                        >
                          <Star
                            className={`w-7 h-7 transition-colors ${
                              active
                                ? "text-[#A88348] fill-[#A88348]"
                                : "text-[#CBD5E1]"
                            }`}
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 2. Teaching Clarity Segmented Selector */}
                <div className="py-4 space-y-2.5">
                  <span className="block text-[13.5px] font-semibold text-[#15202E]">
                    Did {partnerName} teach {skillName} clearly?
                  </span>

                  <div className="bg-[#EBF1F8] border border-[#E2E8F0] p-1 rounded-xl grid grid-cols-3 gap-1">
                    {[
                      { id: "yes", label: "Yes, clearly", sub: "+25 Karma" },
                      { id: "partial", label: "Partially", sub: "Fair" },
                      { id: "no", label: "Unable", sub: "Swap credit" },
                    ].map((opt) => {
                      const active = taughtProperly === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setTaughtProperly(opt.id as "yes" | "partial" | "no")}
                          className={`min-h-[46px] px-2 py-1.5 rounded-lg text-center transition cursor-pointer ${
                            active
                              ? "bg-[#FFFFFF] text-[#15202E] shadow-xs"
                              : "text-[#526275] hover:text-[#15202E]"
                          }`}
                        >
                          <span className="block text-[12px] font-semibold leading-tight whitespace-nowrap">
                            {opt.label}
                          </span>
                          <span
                            className={`block text-[10.5px] mt-0.5 leading-tight ${
                              active ? "text-[#15202E] font-semibold" : "text-[#526275]"
                            }`}
                          >
                            {opt.sub}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 3. Strengths & Written Note */}
                <div className="py-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13.5px] font-semibold text-[#15202E]">
                      What stood out?
                    </span>
                    <span className="text-[11.5px] text-[#526275]">Optional</span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {ENDORSEMENT_STRENGTHS.map((label) => {
                      const selected = selectedChips.includes(label);
                      return (
                        <button
                          key={label}
                          type="button"
                          onClick={() => {
                            setReviewError("");
                            setSelectedChips((prev) =>
                              prev.includes(label)
                                ? prev.filter((item) => item !== label)
                                : [...prev, label]
                            );
                          }}
                          className={`min-h-[36px] px-3 rounded-xl border text-[12px] font-medium inline-flex items-center gap-1.5 transition cursor-pointer active:scale-[0.98] ${
                            selected
                              ? "bg-[#1B4370] border-[#1B4370] text-white shadow-xs"
                              : "bg-[#FFFFFF] border-[#E2E8F0] text-[#15202E] hover:border-[#CBD5E1] hover:bg-[#EBF1F8]"
                          }`}
                        >
                          {selected && <Check className="w-3.5 h-3.5 text-white shrink-0" />}
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <textarea
                    ref={feedbackInputRef}
                    id="post-session-feedback-input"
                    rows={2}
                    maxLength={180}
                    value={feedbackText}
                    onChange={(e) => {
                      setFeedbackText(e.target.value);
                      if (reviewError) setReviewError("");
                    }}
                    placeholder={`Write a quick note for ${partnerName}...`}
                    className="w-full p-3.5 bg-[#EBF1F8] border border-[#E2E8F0] rounded-2xl text-[13px] text-[#15202E] placeholder-[#7B8A9C] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] transition resize-none leading-relaxed"
                  />
                </div>
              </div>

              {/* Pinned Thumb-Zone Footer */}
              <div
                className="px-5 pt-3 border-t border-[#E2E8F0] bg-[#FFFFFF] flex flex-col gap-1.5 shrink-0"
                style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 14px)" }}
              >
                {!isVerifiedCompletion && (
                  <p className="text-[11px] text-[#526275] text-center px-2 pb-1">
                    Verified ratings unlock after 5+ minutes of mutual live check-in.
                  </p>
                )}
                <button
                  id="post-session-submit-review-btn"
                  type="submit"
                  disabled={submitting || !isVerifiedCompletion}
                  className="w-full ss-btn ss-btn-primary ss-btn-lg !min-h-[48px] !rounded-2xl disabled:opacity-50"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Saving review...</span>
                    </>
                  ) : (
                    <>
                      <Award className="w-4 h-4" />
                      <span>Submit &amp; Unlock Certificate</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setSkippedToCert(true)}
                  className="w-full ss-btn ss-btn-tertiary ss-btn-md"
                >
                  {isVerifiedCompletion ? "Skip review & view certificate" : "Continue to session summary"}
                </button>
              </div>
            </form>
          ) : (
            /* Certificate Ready Stage */
            <div
              className="flex-1 overflow-y-auto overscroll-contain p-5 space-y-4"
              style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 18px)" }}
            >
              {reviewSubmitted && (
                <div className="flex items-center gap-2.5 text-[13px] text-[#15202E] bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl px-3.5 py-2.5">
                  <CheckCircle2 className="w-4.5 h-4.5 text-[#15202E] shrink-0" />
                  <span className="font-medium">Review saved. Thank you for strengthening SwapSkill.</span>
                </div>
              )}

              <div className="bg-gradient-to-br from-[#235287] via-[#1B4370] to-[#1B4370] text-white rounded-2xl p-5 border border-[#44546B] space-y-4 shadow-lg">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[11.5px] font-semibold text-[#E5C992] uppercase tracking-wider">
                      Verified Certificate
                    </p>
                    <h3 className="font-display text-[19px] font-bold text-white truncate mt-0.5">
                      {skillName}
                    </h3>
                    <p className="text-[12.5px] text-[#CBD5E1] mt-1 truncate tabular-nums">
                      {partnerName} · {formatDurationClock(outcome.durationSeconds)}
                    </p>
                  </div>
                  <div className="w-10 h-10 rounded-xl bg-white/10 border border-[#E5C992]/35 flex items-center justify-center text-[#E5C992] shrink-0">
                    <Award className="w-5 h-5" />
                  </div>
                </div>

                <button
                  id="post-session-view-cert-btn"
                  type="button"
                  onClick={() => onOpenCertificate(effectiveSession)}
                  className="w-full min-h-[46px] rounded-xl bg-[#FFFFFF] hover:bg-[#EBF1F8] text-[#15202E] font-semibold text-[13.5px] flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer shadow-sm"
                >
                  <Award className="w-4 h-4 text-[#15202E]" />
                  <span>View &amp; Download Certificate</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    onNavigateToSessions?.();
                    onClose();
                  }}
                  className="ss-btn ss-btn-secondary ss-btn-lg whitespace-nowrap"
                >
                  <Calendar className="w-4 h-4 text-[#526275]" />
                  <span>View Sessions</span>
                </button>

                <button
                  type="button"
                  onClick={onClose}
                  className="ss-btn ss-btn-primary ss-btn-lg"
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </motion.div>
      </div>
    </AnimatePresence>
  );

  if (typeof document !== "undefined") {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
}
