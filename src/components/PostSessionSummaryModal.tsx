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
import { DEFAULT_AVATAR, Session, UserProfile, getUserProfilePhoto } from "../types";
import SmartImage from "./SmartImage";
import { completeSessionWithServerRewards, submitSessionReviewWithServerRewards } from "../services/rewardsClient";
import { formatFriendlyApiError } from "../utils/apiConfig";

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
    } catch (_) {}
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
  const [mode, setMode] = useState<"complete" | "pause">(outcome?.mode || "complete");
  const [rating, setRating] = useState<number>(5);
  const [taughtProperly, setTaughtProperly] = useState<"yes" | "partial" | "no">("yes");
  const [selectedChips, setSelectedChips] = useState<string[]>([]);
  const [feedbackText, setFeedbackText] = useState<string>("");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [completingPause, setCompletingPause] = useState<boolean>(false);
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
    void import("./CertificateModal").catch(() => {});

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

  const partnerProfile = partnerUid ? profilesCache[partnerUid] : undefined;
  const partnerName =
    partnerProfile?.fullName ||
    outcome?.partnerName ||
    (session
      ? session.teacherId === currentUserId
        ? session.learnerName || session.studentName
        : session.teacherName
      : "") ||
    "Swap Partner";

  const partnerPhoto =
    outcome?.partnerPhoto ||
    (partnerProfile ? getUserProfilePhoto(partnerProfile) : DEFAULT_AVATAR);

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
      learnerPhoto: getUserProfilePhoto(currentUserProfile),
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
      await completeSessionWithServerRewards(outcome.sessionId, outcome.durationSeconds);
    } catch (err) {
      console.warn("[PostSessionSummary] Server complete sync fallback:", err);
      try {
        await updateDoc(doc(db, "sessions", outcome.sessionId), {
          status: "Completed",
          sessionEnded: true,
          isEnded: true,
          meetingEnded: true,
          isLive: false,
          currentCallId: null,
          currentCallCallerId: null,
          actualEndTime: serverTimestamp(),
          completedAt: serverTimestamp(),
          actualDurationSeconds: outcome.durationSeconds,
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

  const showCertificateStage = mode === "complete" && (reviewSubmitted || skippedToCert);

  const modalContent = (
    <AnimatePresence>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={mode === "pause" ? "Session paused" : "Swap completed"}
        onClick={onClose}
        className="fixed inset-0 z-[140] bg-[#0D0D0F]/65 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4 font-sans"
        style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 12px)" }}
      >
        <motion.div
          initial={{ opacity: 0, y: 24, scale: 0.985 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 18, scale: 0.985 }}
          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          onClick={(e) => e.stopPropagation()}
          className="w-full sm:max-w-[460px] max-h-[calc(100dvh-max(env(safe-area-inset-top,0px),16px))] flex flex-col rounded-t-[28px] sm:rounded-[28px] bg-[#FFFFFF] border-t sm:border border-[#E8E4DB] shadow-2xl overflow-hidden text-[#0D0D0F]"
        >
          {/* Clean Editorial Header */}
          <div className="px-5 pt-3 pb-4 border-b border-[#EFECE4] shrink-0 bg-[#FFFFFF]">
            <div className="w-9 h-1 rounded-full bg-[#E4E1D8] mx-auto mb-3 sm:hidden" />

            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <SmartImage
                  src={partnerPhoto}
                  alt={partnerName}
                  fallbackType="profile"
                  fullName={partnerName}
                  sizeType="thumbnail"
                  className="w-12 h-12 rounded-2xl object-cover border border-[#E8E4DB] bg-[#F5F3EE] shrink-0"
                />

                <div className="min-w-0">
                  <h2 className="text-[18px] font-bold tracking-tight text-[#0D0D0F] leading-tight truncate">
                    {mode === "pause" ? "Session paused" : "Swap completed"}
                  </h2>
                  <div className="flex items-center gap-1.5 text-[12.5px] text-[#71717A] mt-0.5 truncate tabular-nums">
                    <span className="font-medium text-[#0D0D0F] truncate">{partnerName}</span>
                    {partnerProfile?.verified && (
                      <BadgeCheck
                        className="w-3.5 h-3.5 text-[#C9A96E] shrink-0"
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
                className="min-w-[44px] min-h-[44px] -mr-2 rounded-full hover:bg-[#F5F3EE] flex items-center justify-center text-[#71717A] hover:text-[#0D0D0F] transition cursor-pointer shrink-0 active:scale-95"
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
                <div className="w-10 h-10 rounded-xl bg-[#FAF6ED] border border-[#EAE0C8] flex items-center justify-center text-[#8E6F3A] shrink-0 mt-0.5">
                  <RefreshCw className="w-4.5 h-4.5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-[15px] font-semibold text-[#0D0D0F]">
                    Room stays open
                  </h3>
                  <p className="text-[13px] text-[#52525B] leading-relaxed mt-1 tabular-nums">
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
                  className="w-full min-h-[48px] rounded-2xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] font-semibold text-[14px] flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer"
                >
                  <Play className="w-4 h-4 text-[#C9A96E] fill-[#C9A96E]" />
                  <span>Rejoin Session</span>
                </button>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    id="post-session-finalize-btn"
                    type="button"
                    disabled={completingPause}
                    onClick={handleCompleteFromPause}
                    className="min-h-[44px] rounded-xl bg-[#FFFFFF] border border-[#E5E2D9] hover:bg-[#FAF8F4] text-[#0D0D0F] font-semibold text-[13px] flex items-center justify-center gap-1.5 transition active:scale-[0.98] cursor-pointer whitespace-nowrap"
                  >
                    {completingPause ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#8E6F3A]" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-[#8E6F3A]" />
                    )}
                    <span>End &amp; Rate</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onNavigateToSessions?.();
                      onClose();
                    }}
                    className="min-h-[44px] rounded-xl bg-[#FFFFFF] border border-[#E5E2D9] hover:bg-[#FAF8F4] text-[#52525B] font-semibold text-[13px] flex items-center justify-center gap-1.5 transition active:scale-[0.98] cursor-pointer whitespace-nowrap"
                  >
                    <Calendar className="w-4 h-4 text-[#71717A]" />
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
                className="flex-1 overflow-y-auto overscroll-contain px-5 divide-y divide-[#F0EDE6] mobile-scroll"
              >
                {reviewError && (
                  <div className="py-3">
                    <p className="px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-[12.5px] font-medium">
                      {reviewError}
                    </p>
                  </div>
                )}

                {/* 1. Star Rating */}
                <div className="py-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13.5px] font-semibold text-[#0D0D0F]">
                      How was your session?
                    </span>
                    <span className="text-[12.5px] font-semibold text-[#8E6F3A] tabular-nums">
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
                          className="min-w-[48px] min-h-[48px] rounded-xl flex items-center justify-center hover:bg-[#FAF7F0] transition active:scale-90 cursor-pointer"
                        >
                          <Star
                            className={`w-7 h-7 transition-colors ${
                              active
                                ? "text-[#C9A96E] fill-[#C9A96E]"
                                : "text-[#E2DDD2]"
                            }`}
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 2. Teaching Clarity Segmented Selector */}
                <div className="py-4 space-y-2.5">
                  <span className="block text-[13.5px] font-semibold text-[#0D0D0F]">
                    Did {partnerName} teach {skillName} clearly?
                  </span>

                  <div className="bg-[#F4F2EC] p-1 rounded-xl grid grid-cols-3 gap-1">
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
                              ? "bg-[#FFFFFF] text-[#0D0D0F] shadow-xs"
                              : "text-[#52525B] hover:text-[#0D0D0F]"
                          }`}
                        >
                          <span className="block text-[12px] font-semibold leading-tight whitespace-nowrap">
                            {opt.label}
                          </span>
                          <span
                            className={`block text-[10.5px] mt-0.5 leading-tight ${
                              active ? "text-[#8E6F3A] font-medium" : "text-[#8A8478]"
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
                    <span className="text-[13.5px] font-semibold text-[#0D0D0F]">
                      What stood out?
                    </span>
                    <span className="text-[11.5px] text-[#8A8478]">Optional</span>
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
                              ? "bg-[#0D0D0F] border-[#0D0D0F] text-[#F7F4EE]"
                              : "bg-[#FFFFFF] border-[#E5E2D9] text-[#3F3F46] hover:border-[#C9C3B5]"
                          }`}
                        >
                          {selected && <Check className="w-3.5 h-3.5 text-[#C9A96E] shrink-0" />}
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
                    className="w-full p-3.5 bg-[#F9F8F5] border border-[#E5E2D9] rounded-2xl text-[13px] text-[#0D0D0F] placeholder-[#A1A1AA] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#0D0D0F] transition resize-none leading-relaxed"
                  />
                </div>
              </div>

              {/* Pinned Thumb-Zone Footer */}
              <div
                className="px-5 pt-3 border-t border-[#EFECE4] bg-[#FFFFFF] flex flex-col gap-1.5 shrink-0"
                style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 14px)" }}
              >
                <button
                  id="post-session-submit-review-btn"
                  type="submit"
                  disabled={submitting}
                  className="w-full min-h-[48px] rounded-2xl bg-[#0D0D0F] hover:bg-[#1C1C20] disabled:opacity-60 text-[#F7F4EE] font-semibold text-[14px] flex items-center justify-center gap-2 transition active:scale-[0.985] cursor-pointer"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-[#C9A96E]" />
                      <span>Saving review...</span>
                    </>
                  ) : (
                    <>
                      <Award className="w-4 h-4 text-[#C9A96E]" />
                      <span>Submit &amp; Unlock Certificate</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setSkippedToCert(true)}
                  className="min-h-[38px] text-[12.5px] font-medium text-[#71717A] hover:text-[#0D0D0F] transition cursor-pointer"
                >
                  Skip review &amp; view certificate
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
                <div className="flex items-center gap-2.5 text-[13px] text-[#0D0D0F]">
                  <CheckCircle2 className="w-4.5 h-4.5 text-emerald-600 shrink-0" />
                  <span>Review saved. Thank you for strengthening SwapSkill.</span>
                </div>
              )}

              <div className="bg-[#0D0D0F] text-[#F7F4EE] rounded-2xl p-5 border border-[#242429] space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[11.5px] font-medium text-[#C9A96E]">
                      Verified Certificate
                    </p>
                    <h3 className="text-[19px] font-bold text-[#F7F4EE] truncate mt-0.5">
                      {skillName}
                    </h3>
                    <p className="text-[12.5px] text-[#A1A1AA] mt-1 truncate tabular-nums">
                      {partnerName} · {formatDurationClock(outcome.durationSeconds)}
                    </p>
                  </div>
                  <div className="w-10 h-10 rounded-xl bg-[#1A1A1D] border border-[#C9A96E]/35 flex items-center justify-center text-[#C9A96E] shrink-0">
                    <Award className="w-5 h-5" />
                  </div>
                </div>

                <button
                  id="post-session-view-cert-btn"
                  type="button"
                  onClick={() => onOpenCertificate(effectiveSession)}
                  className="w-full min-h-[46px] rounded-xl bg-[#C9A96E] hover:bg-[#D5B87F] text-[#0D0D0F] font-semibold text-[13.5px] flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer"
                >
                  <Award className="w-4 h-4" />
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
                  className="min-h-[44px] rounded-xl bg-[#FFFFFF] border border-[#E5E2D9] hover:bg-[#FAF8F4] text-[#0D0D0F] font-semibold text-[13px] flex items-center justify-center gap-1.5 transition active:scale-[0.98] cursor-pointer whitespace-nowrap"
                >
                  <Calendar className="w-4 h-4 text-[#8E6F3A]" />
                  <span>View Sessions</span>
                </button>

                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[44px] rounded-xl bg-[#F4F2EC] hover:bg-[#ECE8DF] text-[#0D0D0F] font-semibold text-[13px] flex items-center justify-center transition active:scale-[0.98] cursor-pointer"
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
