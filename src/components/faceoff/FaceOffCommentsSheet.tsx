import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  BadgeCheck,
  ChevronDown,
  ChevronUp,
  Flag,
  Heart,
  Loader2,
  MessageCircle,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { UserAvatar } from "../UserAvatar";
import { isVerificationAdminEmail } from "../../utils/verificationAdmin";
import {
  FACE_OFF_COMMENTS_PAGE_SIZE,
  FACE_OFF_COMMENT_MAX_LENGTH,
  FACE_OFF_REPLIES_PAGE_SIZE,
  FACE_OFF_REPORT_DETAILS_MAX_LENGTH,
  FACE_OFF_REPORT_REASONS,
  deleteFaceOffComment,
  deleteFaceOffReply,
  fetchCommentLikedStates,
  fetchReplyLikedStates,
  formatCommentTimeAgo,
  postFaceOffComment,
  postFaceOffCommentReply,
  reportFaceOffComment,
  reportFaceOffReply,
  subscribeFaceOffCommentReplies,
  subscribeFaceOffComments,
  subscribeFaceOffCommentsAuth,
  toggleFaceOffCommentLike,
  toggleFaceOffReplyLike,
  type CommentAuthorHint,
} from "../../services/faceOffCommentsService";
import type {
  FaceOffComment,
  FaceOffCommentReply,
  FaceOffCommentReportReason,
} from "../../types/faceOff";

interface FaceOffCommentsSheetProps {
  isOpen: boolean;
  onClose: () => void;
  battleId: string;
  commentsCount?: number;
  currentUserId: string;
  currentUserEmail?: string | null;
  currentUserHint?: CommentAuthorHint;
  onSelectUser: (uid: string) => void;
  onCommentsCountChange?: (nextCount: number) => void;
}

interface ReplyTargetState {
  parentCommentId: string;
  replyToUserId?: string;
  replyToName: string;
}

interface ReportTargetState {
  type: "comment" | "reply";
  commentId: string;
  replyId?: string;
  authorName: string;
}

interface CommentThreadProps {
  battleId: string;
  comment: FaceOffComment;
  effectiveUserId: string;
  isAdmin: boolean;
  isLiked: boolean;
  isLiking: boolean;
  isDeleting: boolean;
  confirmDelete: boolean;
  isReported: boolean;
  likedReplyIds: Record<string, boolean>;
  inFlightKeys: Record<string, boolean>;
  confirmDeleteReplyId: string | null;
  reportedReplyIds: Record<string, boolean>;
  onSelectUser: (uid: string) => void;
  onToggleCommentLike: (comment: FaceOffComment) => void;
  onRequestReply: (target: ReplyTargetState) => void;
  onAskDeleteComment: (commentId: string | null) => void;
  onConfirmDeleteComment: (commentId: string) => void;
  onOpenReport: (target: ReportTargetState) => void;
  onToggleReplyLike: (commentId: string, reply: FaceOffCommentReply) => void;
  onSyncReplyLikes: (nextMap: Record<string, boolean>) => void;
  onAskDeleteReply: (replyId: string | null) => void;
  onConfirmDeleteReply: (commentId: string, replyId: string) => void;
}

const CommentThreadItem: React.FC<CommentThreadProps> = ({
  battleId,
  comment,
  effectiveUserId,
  isAdmin,
  isLiked,
  isLiking,
  isDeleting,
  confirmDelete,
  isReported,
  likedReplyIds,
  inFlightKeys,
  confirmDeleteReplyId,
  reportedReplyIds,
  onSelectUser,
  onToggleCommentLike,
  onRequestReply,
  onAskDeleteComment,
  onConfirmDeleteComment,
  onOpenReport,
  onToggleReplyLike,
  onSyncReplyLikes,
  onAskDeleteReply,
  onConfirmDeleteReply,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [replyLimit, setReplyLimit] = useState(FACE_OFF_REPLIES_PAGE_SIZE);
  const [replies, setReplies] = useState<FaceOffCommentReply[]>([]);
  const [hasMoreReplies, setHasMoreReplies] = useState(false);
  const [loadingReplies, setLoadingReplies] = useState(false);
  const [repliesError, setRepliesError] = useState<string | null>(null);
  const [repliesNonce, setRepliesNonce] = useState(0);

  const fetchedReplyLikeIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!expanded || !effectiveUserId) return;
    setLoadingReplies(true);
    setRepliesError(null);
    const unsub = subscribeFaceOffCommentReplies(
      battleId,
      comment.id,
      replyLimit,
      (snap) => {
        setReplies(snap.replies);
        setHasMoreReplies(snap.hasMore);
        setLoadingReplies(false);

        const missingIds = snap.replies
          .map((r) => r.id)
          .filter((id) => !fetchedReplyLikeIdsRef.current.has(id));
        if (missingIds.length > 0) {
          missingIds.forEach((id) => fetchedReplyLikeIdsRef.current.add(id));
          void fetchReplyLikedStates(battleId, comment.id, missingIds, effectiveUserId).then(
            (states) => {
              onSyncReplyLikes(states);
            }
          );
        }
      },
      (err) => {
        setRepliesError(err.message || "Could not load replies.");
        setLoadingReplies(false);
      }
    );
    return () => unsub();
  }, [battleId, comment.id, expanded, replyLimit, repliesNonce, effectiveUserId, onSyncReplyLikes]);

  const canDeleteComment = Boolean(
    effectiveUserId && (comment.authorId === effectiveUserId || isAdmin)
  );
  const replyCountDisplay = Math.max(comment.replyCount, expanded ? replies.length : 0);

  return (
    <div className="py-3.5 first:pt-2 last:pb-2">
      <div className="flex items-start gap-2.5">
        <button
          type="button"
          onClick={() => onSelectUser(comment.authorId)}
          className="shrink-0 rounded-full cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1B4370]"
          aria-label={`View ${comment.authorName}'s profile`}
        >
          <UserAvatar
            userId={comment.authorId}
            src={comment.authorPhoto}
            name={comment.authorName}
            className="w-8.5 h-8.5 border border-[#E5E8EE]"
          />
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1 min-w-0">
            <button
              type="button"
              onClick={() => onSelectUser(comment.authorId)}
              className="text-[13px] font-semibold text-[#15202E] hover:underline truncate cursor-pointer"
            >
              {comment.authorName}
            </button>
            {comment.authorVerified && (
              <BadgeCheck className="w-3.5 h-3.5 text-[#1B4370] shrink-0" strokeWidth={2} />
            )}
            <span className="text-[11.5px] text-[#7B8A9C] tabular-nums shrink-0">
              · {formatCommentTimeAgo(comment.createdAtMs)}
            </span>
          </div>

          <p className="mt-0.5 text-[13.5px] text-[#15202E] leading-[1.42] whitespace-pre-wrap break-words">
            {comment.text}
          </p>

          <div className="mt-1.5 flex items-center flex-wrap gap-x-3.5 gap-y-1">
            {effectiveUserId && (
              <button
                type="button"
                onClick={() => {
                  setExpanded(true);
                  onRequestReply({
                    parentCommentId: comment.id,
                    replyToUserId: comment.authorId,
                    replyToName: comment.authorName,
                  });
                }}
                className="min-h-[26px] text-[12px] font-semibold text-[#526275] hover:text-[#15202E] transition-colors cursor-pointer"
              >
                Reply
              </button>
            )}

            {canDeleteComment && (
              confirmDelete ? (
                <div className="inline-flex items-center gap-2 text-[11.5px]">
                  <button
                    type="button"
                    disabled={isDeleting}
                    onClick={() => onConfirmDeleteComment(comment.id)}
                    className="min-h-[26px] px-2 rounded-lg bg-[#FBF3F2] text-[#B43C3A] border border-[#EED6D5] font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {isDeleting ? "Deleting..." : "Delete"}
                  </button>
                  <button
                    type="button"
                    disabled={isDeleting}
                    onClick={() => onAskDeleteComment(null)}
                    className="min-h-[26px] px-1 text-[#526275] hover:text-[#15202E] font-medium cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => onAskDeleteComment(comment.id)}
                  aria-label="Delete comment"
                  className="min-h-[26px] inline-flex items-center gap-1 text-[12px] font-medium text-[#7B8A9C] hover:text-[#B43C3A] transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" strokeWidth={1.85} />
                  <span>Delete</span>
                </button>
              )
            )}

            {effectiveUserId && comment.authorId !== effectiveUserId && (
              isReported ? (
                <span className="min-h-[26px] inline-flex items-center gap-1 text-[11.5px] font-medium text-[#7B8A9C]">
                  <Flag className="w-3 h-3" strokeWidth={1.8} />
                  <span>Reported</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    onOpenReport({
                      type: "comment",
                      commentId: comment.id,
                      authorName: comment.authorName,
                    })
                  }
                  aria-label="Report comment"
                  className="min-h-[26px] inline-flex items-center gap-1 text-[12px] font-medium text-[#7B8A9C] hover:text-[#B43C3A] transition-colors cursor-pointer"
                >
                  <Flag className="w-3 h-3" strokeWidth={1.8} />
                  <span>Report</span>
                </button>
              )
            )}
          </div>

          {(replyCountDisplay > 0 || expanded) && (
            <div className="mt-1.5">
              <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                className="min-h-[28px] inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#526275] hover:text-[#1B4370] cursor-pointer transition-colors"
              >
                <span className="w-5 h-px bg-[#D5DCE6]" aria-hidden="true" />
                {expanded ? (
                  <>
                    <span>Hide replies</span>
                    <ChevronUp className="w-3.5 h-3.5" />
                  </>
                ) : (
                  <>
                    <span className="tabular-nums">
                      View {replyCountDisplay} {replyCountDisplay === 1 ? "reply" : "replies"}
                    </span>
                    <ChevronDown className="w-3.5 h-3.5" />
                  </>
                )}
              </button>

              {expanded && (
                <div className="mt-2 pl-2.5 border-l border-[#E5E8EE] space-y-3">
                  {loadingReplies && replies.length === 0 ? (
                    <div className="flex items-center gap-2 py-1 text-[12px] text-[#526275]">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1B4370]" />
                      <span>Loading replies...</span>
                    </div>
                  ) : repliesError ? (
                    <div className="flex items-center gap-2 text-[12px] text-[#A33634]">
                      <span>{repliesError}</span>
                      <button
                        type="button"
                        onClick={() => setRepliesNonce((n) => n + 1)}
                        className="underline font-semibold cursor-pointer"
                      >
                        Retry
                      </button>
                    </div>
                  ) : replies.length === 0 ? (
                    <p className="text-[12px] text-[#7B8A9C]">No replies yet.</p>
                  ) : (
                    <>
                      {replies.map((reply) => {
                        const rLikeKey = `reply-like-${reply.id}`;
                        const rDelKey = `reply-del-${reply.id}`;
                        const isReplyLiked = Boolean(likedReplyIds[reply.id]);
                        const canDeleteReply = Boolean(
                          effectiveUserId && (reply.authorId === effectiveUserId || isAdmin)
                        );
                        const isReplyReported = Boolean(reportedReplyIds[reply.id]);

                        return (
                          <div key={reply.id} className="flex items-start gap-2">
                            <button
                              type="button"
                              onClick={() => onSelectUser(reply.authorId)}
                              className="shrink-0 rounded-full cursor-pointer"
                              aria-label={`View ${reply.authorName}'s profile`}
                            >
                              <UserAvatar
                                userId={reply.authorId}
                                src={reply.authorPhoto}
                                name={reply.authorName}
                                className="w-6.5 h-6.5 border border-[#E5E8EE]"
                              />
                            </button>

                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1 min-w-0">
                                <button
                                  type="button"
                                  onClick={() => onSelectUser(reply.authorId)}
                                  className="text-[12.5px] font-semibold text-[#15202E] hover:underline truncate cursor-pointer"
                                >
                                  {reply.authorName}
                                </button>
                                {reply.authorVerified && (
                                  <BadgeCheck className="w-3 h-3 text-[#1B4370] shrink-0" />
                                )}
                                <span className="text-[11px] text-[#7B8A9C] tabular-nums shrink-0">
                                  · {formatCommentTimeAgo(reply.createdAtMs)}
                                </span>
                              </div>

                              <p className="mt-0.5 text-[13px] text-[#15202E] leading-[1.4] whitespace-pre-wrap break-words">
                                {reply.replyToName && (
                                  <span className="font-semibold text-[#1B4370] mr-1">
                                    @{reply.replyToName.split(" ")[0]}
                                  </span>
                                )}
                                {reply.text}
                              </p>

                              <div className="mt-1 flex items-center flex-wrap gap-x-3 gap-y-1">
                                {effectiveUserId && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onRequestReply({
                                        parentCommentId: comment.id,
                                        replyToUserId: reply.authorId,
                                        replyToName: reply.authorName,
                                      })
                                    }
                                    className="min-h-[24px] text-[11.5px] font-semibold text-[#526275] hover:text-[#15202E] cursor-pointer"
                                  >
                                    Reply
                                  </button>
                                )}

                                {canDeleteReply && (
                                  confirmDeleteReplyId === reply.id ? (
                                    <div className="inline-flex items-center gap-1.5 text-[11px]">
                                      <button
                                        type="button"
                                        disabled={Boolean(inFlightKeys[rDelKey])}
                                        onClick={() => onConfirmDeleteReply(comment.id, reply.id)}
                                        className="min-h-[24px] px-2 rounded-md bg-[#FBF3F2] text-[#B43C3A] border border-[#EED6D5] font-semibold cursor-pointer"
                                      >
                                        {inFlightKeys[rDelKey] ? "Deleting..." : "Delete"}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => onAskDeleteReply(null)}
                                        className="text-[#526275] font-medium cursor-pointer"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => onAskDeleteReply(reply.id)}
                                      className="min-h-[24px] inline-flex items-center gap-1 text-[11.5px] font-medium text-[#7B8A9C] hover:text-[#B43C3A] cursor-pointer"
                                    >
                                      <Trash2 className="w-2.5 h-2.5" strokeWidth={1.85} />
                                      <span>Delete</span>
                                    </button>
                                  )
                                )}

                                {effectiveUserId && reply.authorId !== effectiveUserId && (
                                  isReplyReported ? (
                                    <span className="min-h-[24px] inline-flex items-center gap-1 text-[11px] text-[#7B8A9C]">
                                      <Flag className="w-2.5 h-2.5" />
                                      <span>Reported</span>
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onOpenReport({
                                          type: "reply",
                                          commentId: comment.id,
                                          replyId: reply.id,
                                          authorName: reply.authorName,
                                        })
                                      }
                                      className="min-h-[24px] inline-flex items-center gap-1 text-[11.5px] text-[#7B8A9C] hover:text-[#B43C3A] cursor-pointer"
                                    >
                                      <Flag className="w-2.5 h-2.5" />
                                      <span>Report</span>
                                    </button>
                                  )
                                )}
                              </div>
                            </div>

                            {/* Instagram-style right-side heart reaction on reply */}
                            <button
                              type="button"
                              disabled={!effectiveUserId || Boolean(inFlightKeys[rLikeKey])}
                              onClick={() => onToggleReplyLike(comment.id, reply)}
                              aria-label={isReplyLiked ? "Unlike reply" : "Like reply"}
                              className={`shrink-0 pt-0.5 min-w-[28px] flex flex-col items-center gap-0.5 cursor-pointer disabled:opacity-50 transition-transform active:scale-90 ${
                                isReplyLiked ? "text-[#D93848]" : "text-[#8A97A8] hover:text-[#15202E]"
                              }`}
                            >
                              <Heart
                                className="w-3.5 h-3.5"
                                strokeWidth={2}
                                fill={isReplyLiked ? "currentColor" : "none"}
                              />
                              {reply.likesCount > 0 && (
                                <span className="text-[10.5px] font-medium tabular-nums leading-none">
                                  {reply.likesCount}
                                </span>
                              )}
                            </button>
                          </div>
                        );
                      })}

                      {hasMoreReplies && (
                        <button
                          type="button"
                          onClick={() => setReplyLimit((prev) => prev + FACE_OFF_REPLIES_PAGE_SIZE)}
                          className="text-[12px] font-semibold text-[#1B4370] hover:text-[#14355A] cursor-pointer py-1"
                        >
                          Load more replies
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Instagram-style right-side heart reaction on comment */}
        <button
          type="button"
          disabled={!effectiveUserId || isLiking}
          onClick={() => onToggleCommentLike(comment)}
          aria-label={isLiked ? "Unlike comment" : "Like comment"}
          className={`shrink-0 pt-1 min-w-[32px] flex flex-col items-center gap-0.5 cursor-pointer disabled:opacity-50 transition-transform active:scale-90 ${
            isLiked ? "text-[#D93848]" : "text-[#8A97A8] hover:text-[#15202E]"
          }`}
        >
          <Heart
            className="w-4 h-4"
            strokeWidth={1.9}
            fill={isLiked ? "currentColor" : "none"}
          />
          {comment.likesCount > 0 && (
            <span className="text-[11px] font-medium tabular-nums leading-none">
              {comment.likesCount}
            </span>
          )}
        </button>
      </div>
    </div>
  );
};

export default function FaceOffCommentsSheet({
  isOpen,
  onClose,
  battleId,
  commentsCount,
  currentUserId,
  currentUserEmail,
  currentUserHint,
  onSelectUser,
  onCommentsCountChange,
}: FaceOffCommentsSheetProps) {
  const isAdmin = isVerificationAdminEmail(currentUserEmail);

  const [authReady, setAuthReady] = useState(false);
  const [confirmedAuthUid, setConfirmedAuthUid] = useState<string | null>(null);

  const [commentLimit, setCommentLimit] = useState(FACE_OFF_COMMENTS_PAGE_SIZE);
  const [comments, setComments] = useState<FaceOffComment[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [listenerError, setListenerError] = useState<string | null>(null);
  const [subNonce, setSubNonce] = useState(0);

  const [draftText, setDraftText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [replyTarget, setReplyTarget] = useState<ReplyTargetState | null>(null);

  const [likedCommentIds, setLikedCommentIds] = useState<Record<string, boolean>>({});
  const [likedReplyIds, setLikedReplyIds] = useState<Record<string, boolean>>({});
  const [reportedCommentIds, setReportedCommentIds] = useState<Record<string, boolean>>({});
  const [reportedReplyIds, setReportedReplyIds] = useState<Record<string, boolean>>({});
  const [confirmDeleteCommentId, setConfirmDeleteCommentId] = useState<string | null>(null);
  const [confirmDeleteReplyId, setConfirmDeleteReplyId] = useState<string | null>(null);
  const [inFlightKeys, setInFlightKeys] = useState<Record<string, boolean>>({});
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);

  const [reportTarget, setReportTarget] = useState<ReportTargetState | null>(null);
  const [reportReason, setReportReason] = useState<FaceOffCommentReportReason>("spam");
  const [reportDetails, setReportDetails] = useState("");
  const [reportingBusy, setReportingBusy] = useState(false);

  // Mobile soft-keyboard tracking via visualViewport (Android WebView + iOS Safari)
  const [viewportMetrics, setViewportMetrics] = useState<{
    maxHeightPx: number | null;
    keyboardInsetPx: number;
  }>({ maxHeightPx: null, keyboardInsetPx: 0 });

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const fetchedCommentLikeIdsRef = useRef<Set<string>>(new Set());

  const effectiveUserId =
    confirmedAuthUid && (!currentUserId || confirmedAuthUid === currentUserId)
      ? confirmedAuthUid
      : "";

  useEffect(() => {
    const unsub = subscribeFaceOffCommentsAuth((uid) => {
      setConfirmedAuthUid(uid);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    setCommentLimit(FACE_OFF_COMMENTS_PAGE_SIZE);
    setComments([]);
    setHasMore(false);
    setLoading(true);
    setListenerError(null);
    setReplyTarget(null);
    setSubmitError(null);
    setActionFeedback(null);
    setConfirmDeleteCommentId(null);
    setConfirmDeleteReplyId(null);
    setReportTarget(null);
    fetchedCommentLikeIdsRef.current = new Set();
  }, [battleId]);

  useEffect(() => {
    if (!isOpen) return;

    const updateViewport = () => {
      const vv = window.visualViewport;
      const fullHeight = window.innerHeight || 0;
      if (!vv) {
        setViewportMetrics({
          maxHeightPx: fullHeight > 0 ? Math.round(fullHeight * 0.88) : null,
          keyboardInsetPx: 0,
        });
        return;
      }
      const inset = Math.max(0, Math.round(fullHeight - (vv.height + vv.offsetTop)));
      const available = Math.max(280, Math.round(vv.height - 12));
      setViewportMetrics({
        maxHeightPx: available,
        keyboardInsetPx: inset,
      });
    };

    updateViewport();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", updateViewport);
    vv?.addEventListener("scroll", updateViewport);
    window.addEventListener("resize", updateViewport);

    return () => {
      vv?.removeEventListener("resize", updateViewport);
      vv?.removeEventListener("scroll", updateViewport);
      window.removeEventListener("resize", updateViewport);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (reportTarget && !reportingBusy) {
          e.stopPropagation();
          setReportTarget(null);
        } else {
          e.stopPropagation();
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isOpen, reportTarget, reportingBusy, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    if (!authReady) {
      setLoading(true);
      return;
    }
    if (!battleId || !effectiveUserId) {
      setLoading(false);
      return;
    }
    setListenerError(null);
    const unsub = subscribeFaceOffComments(
      battleId,
      commentLimit,
      (snap) => {
        setComments(snap.comments);
        setHasMore(snap.hasMore);
        setLoading(false);

        const missingIds = snap.comments
          .map((c) => c.id)
          .filter((id) => !fetchedCommentLikeIdsRef.current.has(id));
        if (missingIds.length > 0) {
          missingIds.forEach((id) => fetchedCommentLikeIdsRef.current.add(id));
          void fetchCommentLikedStates(battleId, missingIds, effectiveUserId).then((states) => {
            setLikedCommentIds((prev) => ({ ...prev, ...states }));
          });
        }
      },
      (err) => {
        setListenerError(err.message || "Could not load comments.");
        setLoading(false);
      }
    );

    return () => unsub();
  }, [isOpen, authReady, battleId, commentLimit, effectiveUserId, subNonce]);

  const syncReplyLikes = useCallback((nextMap: Record<string, boolean>) => {
    setLikedReplyIds((prev) => ({ ...prev, ...nextMap }));
  }, []);

  const setKeyBusy = (key: string, busy: boolean) => {
    setInFlightKeys((prev) => {
      if (busy) return { ...prev, [key]: true };
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleRequestReply = useCallback((target: ReplyTargetState) => {
    setReplyTarget(target);
    setSubmitError(null);
    window.setTimeout(() => {
      inputRef.current?.focus();
    }, 40);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !effectiveUserId) return;
    const trimmed = draftText.trim();
    if (!trimmed) {
      setSubmitError("Please write a comment before posting.");
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    setActionFeedback(null);
    try {
      if (replyTarget) {
        await postFaceOffCommentReply(
          battleId,
          replyTarget.parentCommentId,
          trimmed,
          {
            userId: replyTarget.replyToUserId,
            name: replyTarget.replyToName,
          },
          currentUserHint
        );
        setDraftText("");
        setReplyTarget(null);
      } else {
        const res = await postFaceOffComment(battleId, trimmed, currentUserHint);
        setDraftText("");
        onCommentsCountChange?.(res.nextCommentsCount);
        scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      }
    } catch (err: any) {
      setSubmitError(err?.message || "Could not post comment.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleCommentLike = async (comment: FaceOffComment) => {
    if (!effectiveUserId) return;
    const key = `comment-like-${comment.id}`;
    if (inFlightKeys[key]) return;

    const wasLiked = Boolean(likedCommentIds[comment.id]);
    setKeyBusy(key, true);
    setActionFeedback(null);
    setLikedCommentIds((prev) => ({ ...prev, [comment.id]: !wasLiked }));
    setComments((prev) =>
      prev.map((c) =>
        c.id === comment.id
          ? { ...c, likesCount: Math.max(0, c.likesCount + (wasLiked ? -1 : 1)) }
          : c
      )
    );

    try {
      const res = await toggleFaceOffCommentLike(battleId, comment.id, currentUserHint);
      setLikedCommentIds((prev) => ({ ...prev, [comment.id]: res.liked }));
      setComments((prev) =>
        prev.map((c) => (c.id === comment.id ? { ...c, likesCount: res.likesCount } : c))
      );
    } catch (err: any) {
      setLikedCommentIds((prev) => ({ ...prev, [comment.id]: wasLiked }));
      setComments((prev) =>
        prev.map((c) => (c.id === comment.id ? { ...c, likesCount: comment.likesCount } : c))
      );
      setActionFeedback(err?.message || "Could not update like.");
    } finally {
      setKeyBusy(key, false);
    }
  };

  const handleToggleReplyLike = async (commentId: string, reply: FaceOffCommentReply) => {
    if (!effectiveUserId) return;
    const key = `reply-like-${reply.id}`;
    if (inFlightKeys[key]) return;

    const wasLiked = Boolean(likedReplyIds[reply.id]);
    setKeyBusy(key, true);
    setActionFeedback(null);
    setLikedReplyIds((prev) => ({ ...prev, [reply.id]: !wasLiked }));

    try {
      const res = await toggleFaceOffReplyLike(battleId, commentId, reply.id, currentUserHint);
      setLikedReplyIds((prev) => ({ ...prev, [reply.id]: res.liked }));
    } catch (err: any) {
      setLikedReplyIds((prev) => ({ ...prev, [reply.id]: wasLiked }));
      setActionFeedback(err?.message || "Could not update reply like.");
    } finally {
      setKeyBusy(key, false);
    }
  };

  const handleConfirmDeleteComment = async (commentId: string) => {
    const key = `comment-del-${commentId}`;
    if (inFlightKeys[key]) return;
    setKeyBusy(key, true);
    setActionFeedback(null);

    try {
      const res = await deleteFaceOffComment(battleId, commentId);
      setConfirmDeleteCommentId(null);
      if (replyTarget?.parentCommentId === commentId) {
        setReplyTarget(null);
      }
      onCommentsCountChange?.(res.nextCommentsCount);
    } catch (err: any) {
      setActionFeedback(err?.message || "Could not delete comment.");
    } finally {
      setKeyBusy(key, false);
    }
  };

  const handleConfirmDeleteReply = async (commentId: string, replyId: string) => {
    const key = `reply-del-${replyId}`;
    if (inFlightKeys[key]) return;
    setKeyBusy(key, true);
    setActionFeedback(null);

    try {
      await deleteFaceOffReply(battleId, commentId, replyId);
      setConfirmDeleteReplyId(null);
    } catch (err: any) {
      setActionFeedback(err?.message || "Could not delete reply.");
    } finally {
      setKeyBusy(key, false);
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportTarget || reportingBusy) return;
    setReportingBusy(true);
    setActionFeedback(null);

    try {
      if (reportTarget.type === "reply" && reportTarget.replyId) {
        await reportFaceOffReply(
          battleId,
          reportTarget.commentId,
          reportTarget.replyId,
          reportReason,
          reportDetails
        );
        setReportedReplyIds((prev) => ({ ...prev, [reportTarget.replyId!]: true }));
      } else {
        await reportFaceOffComment(battleId, reportTarget.commentId, reportReason, reportDetails);
        setReportedCommentIds((prev) => ({ ...prev, [reportTarget.commentId]: true }));
      }
      setActionFeedback("Report submitted. Thank you for helping keep Face-Off constructive.");
      setReportTarget(null);
      setReportDetails("");
      setReportReason("spam");
    } catch (err: any) {
      const msg = String(err?.message || "Could not submit report.");
      if (msg.toLowerCase().includes("already reported")) {
        if (reportTarget.type === "reply" && reportTarget.replyId) {
          setReportedReplyIds((prev) => ({ ...prev, [reportTarget.replyId!]: true }));
        } else {
          setReportedCommentIds((prev) => ({ ...prev, [reportTarget.commentId]: true }));
        }
        setReportTarget(null);
      }
      setActionFeedback(msg);
    } finally {
      setReportingBusy(false);
    }
  };

  const displayCount = Math.max(comments.length, Math.floor(Number(commentsCount || 0)));
  const remainingChars = FACE_OFF_COMMENT_MAX_LENGTH - draftText.length;

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="faceoff-comments-sheet-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-[70] bg-[#15202E]/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center sm:p-4"
          style={
            viewportMetrics.keyboardInsetPx > 0
              ? { paddingBottom: `${viewportMetrics.keyboardInsetPx}px` }
              : undefined
          }
          onClick={onClose}
        >
          <motion.div
            key="faceoff-comments-sheet-panel"
            role="dialog"
            aria-modal="true"
            aria-label="Battle comments"
            initial={{ y: "100%", opacity: 0.96 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: "100%", opacity: 0.92 }}
            transition={{ type: "spring", stiffness: 360, damping: 34, mass: 0.9 }}
            onClick={(e) => e.stopPropagation()}
            style={
              viewportMetrics.maxHeightPx
                ? { maxHeight: `${viewportMetrics.maxHeightPx}px` }
                : undefined
            }
            className="w-full h-[84dvh] sm:h-[78dvh] max-h-[88dvh] sm:max-w-lg rounded-t-[24px] sm:rounded-3xl bg-white border-t sm:border border-[#E5E8EE] shadow-[0_-12px_40px_-10px_rgba(21,32,46,0.24)] flex flex-col overflow-hidden"
          >
            {/* Bottom Sheet Handle + Header */}
            <div className="shrink-0 bg-white border-b border-[#EEF2F6]">
              <div className="pt-2.5 pb-1 flex justify-center sm:hidden">
                <span className="w-9 h-1 rounded-full bg-[#D5DCE6]" aria-hidden="true" />
              </div>
              <div className="px-4 py-2.5 sm:py-3 flex items-center justify-between gap-2">
                <span className="w-9 shrink-0" aria-hidden="true" />
                <div className="flex items-center justify-center gap-1.5 min-w-0">
                  <h3 className="text-[15px] font-display font-semibold tracking-[-0.015em] text-[#15202E]">
                    Comments
                  </h3>
                  <span className="text-[13px] font-medium text-[#7B8A9C] tabular-nums">
                    {displayCount}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close comments"
                  className="w-9 h-9 rounded-full hover:bg-[#F3F5F8] text-[#526275] hover:text-[#15202E] flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                >
                  <X className="w-4.5 h-4.5" strokeWidth={2} />
                </button>
              </div>
            </div>

            {actionFeedback && (
              <div className="mx-4 mt-2.5 px-3 py-2 rounded-xl bg-[#F4F7FB] border border-[#DCE5F0] flex items-center justify-between gap-2 text-[12px] text-[#15202E] shrink-0">
                <span>{actionFeedback}</span>
                <button
                  type="button"
                  onClick={() => setActionFeedback(null)}
                  className="text-[#526275] hover:text-[#15202E] shrink-0 cursor-pointer"
                  aria-label="Dismiss message"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Scrollable Comments Thread */}
            <div
              ref={scrollContainerRef}
              className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4"
            >
              {!authReady || (loading && comments.length === 0) ? (
                <div className="space-y-4 py-4 animate-fade-in-shimmer">
                  {[0, 1, 2, 3].map((idx) => (
                    <div key={idx} className="flex items-start gap-2.5">
                      <div className="w-8.5 h-8.5 rounded-full skeleton-shimmer shrink-0" />
                      <div className="flex-1 space-y-2 pt-0.5">
                        <div className="w-28 h-3 rounded skeleton-shimmer" />
                        <div className="w-4/5 h-3.5 rounded skeleton-shimmer" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : !effectiveUserId ? (
                <div className="py-12 px-4 text-center space-y-2">
                  <MessageCircle className="w-8 h-8 text-[#94A3B8] mx-auto" strokeWidth={1.6} />
                  <p className="text-[14px] font-semibold text-[#15202E]">
                    Sign in to view comments
                  </p>
                  <p className="text-[12.5px] text-[#526275]">
                    Your Firebase session is required to load and participate in battle discussions.
                  </p>
                </div>
              ) : listenerError ? (
                <div className="my-4 p-4 rounded-2xl bg-[#FBF3F2] border border-[#EED6D5] flex items-center justify-between gap-3 text-[12.5px] text-[#A33634]">
                  <span>{listenerError}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setLoading(true);
                      setSubNonce((n) => n + 1);
                    }}
                    className="font-semibold underline shrink-0 cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              ) : comments.length === 0 ? (
                <div className="py-14 px-4 text-center space-y-1.5">
                  <MessageCircle className="w-8 h-8 text-[#CBD5E1] mx-auto mb-1" strokeWidth={1.5} />
                  <p className="text-[14.5px] font-display font-semibold text-[#15202E]">
                    No comments yet
                  </p>
                  <p className="text-[12.5px] text-[#526275]">
                    Start the conversation with thoughtful feedback.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-[#F1F4F8] pb-2">
                  {comments.map((comment) => (
                    <CommentThreadItem
                      key={comment.id}
                      battleId={battleId}
                      comment={comment}
                      effectiveUserId={effectiveUserId}
                      isAdmin={isAdmin}
                      isLiked={Boolean(likedCommentIds[comment.id])}
                      isLiking={Boolean(inFlightKeys[`comment-like-${comment.id}`])}
                      isDeleting={Boolean(inFlightKeys[`comment-del-${comment.id}`])}
                      confirmDelete={confirmDeleteCommentId === comment.id}
                      isReported={Boolean(reportedCommentIds[comment.id])}
                      likedReplyIds={likedReplyIds}
                      inFlightKeys={inFlightKeys}
                      confirmDeleteReplyId={confirmDeleteReplyId}
                      reportedReplyIds={reportedReplyIds}
                      onSelectUser={(uid) => {
                        onClose();
                        onSelectUser(uid);
                      }}
                      onToggleCommentLike={handleToggleCommentLike}
                      onRequestReply={handleRequestReply}
                      onAskDeleteComment={setConfirmDeleteCommentId}
                      onConfirmDeleteComment={handleConfirmDeleteComment}
                      onOpenReport={(target) => {
                        setReportTarget(target);
                        setReportReason("spam");
                        setReportDetails("");
                      }}
                      onToggleReplyLike={handleToggleReplyLike}
                      onSyncReplyLikes={syncReplyLikes}
                      onAskDeleteReply={setConfirmDeleteReplyId}
                      onConfirmDeleteReply={handleConfirmDeleteReply}
                    />
                  ))}
                </div>
              )}

              {hasMore && !loading && (
                <div className="py-3 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setCommentLimit((prev) => prev + FACE_OFF_COMMENTS_PAGE_SIZE)}
                    className="min-h-[38px] px-4 rounded-full bg-[#F4F7FB] hover:bg-[#EBF1F8] border border-[#DCE5F0] text-[12.5px] font-semibold text-[#1B4370] transition-colors cursor-pointer"
                  >
                    Load more comments
                  </button>
                </div>
              )}
            </div>

            {/* Fixed Bottom Input & Send Area */}
            {effectiveUserId ? (
              <form
                onSubmit={handleSubmit}
                className="shrink-0 border-t border-[#EEF2F6] bg-white px-3.5 pt-2.5 space-y-2"
                style={{
                  paddingBottom:
                    viewportMetrics.keyboardInsetPx > 0
                      ? "10px"
                      : "max(env(safe-area-inset-bottom, 0px), 12px)",
                }}
              >
                {replyTarget && (
                  <div className="px-3 py-1.5 rounded-xl bg-[#F4F7FB] border border-[#E2E8F0] flex items-center justify-between gap-2 text-[12px]">
                    <span className="text-[#526275] truncate">
                      Replying to{" "}
                      <span className="font-semibold text-[#15202E]">
                        {replyTarget.replyToName}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setReplyTarget(null)}
                      aria-label="Cancel reply"
                      className="text-[#526275] hover:text-[#15202E] shrink-0 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <div className="flex items-end gap-2.5">
                  <UserAvatar
                    userId={effectiveUserId}
                    src={currentUserHint?.photoUrl || ""}
                    name={currentUserHint?.fullName || currentUserHint?.displayName || "You"}
                    className="w-8 h-8 border border-[#E5E8EE] shrink-0 mb-0.5"
                  />

                  <div className="flex-1 min-w-0 rounded-2xl bg-[#F3F5F8] border border-transparent focus-within:border-[#CBD5E1] focus-within:bg-white transition-colors px-3.5 py-2 flex items-end gap-2">
                    <textarea
                      ref={inputRef}
                      rows={1}
                      maxLength={FACE_OFF_COMMENT_MAX_LENGTH}
                      value={draftText}
                      disabled={submitting}
                      onFocus={() => {
                        window.setTimeout(() => {
                          inputRef.current?.scrollIntoView({ block: "nearest" });
                        }, 120);
                      }}
                      onChange={(e) => {
                        setDraftText(e.target.value);
                        if (submitError) setSubmitError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void handleSubmit(e);
                        }
                      }}
                      placeholder={
                        replyTarget
                          ? `Reply to ${replyTarget.replyToName.split(" ")[0]}...`
                          : "Add a comment..."
                      }
                      className="w-full bg-transparent text-[16px] sm:text-[13.5px] text-[#15202E] placeholder:text-[#7B8A9C] resize-none focus:outline-none leading-snug max-h-24"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={submitting || !draftText.trim()}
                    aria-label={replyTarget ? "Post reply" : "Post comment"}
                    className="w-10 h-10 rounded-full bg-[#1B4370] hover:bg-[#14355A] text-white inline-flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    {submitting ? (
                      <Loader2 className="w-4 h-4 animate-spin text-white" />
                    ) : (
                      <Send className="w-4 h-4 text-white" />
                    )}
                  </button>
                </div>

                {(submitError || remainingChars <= 80) && (
                  <div className="flex items-center justify-between gap-2 text-[11.5px] px-1">
                    <span className="text-[#B43C3A] font-medium">{submitError || ""}</span>
                    {remainingChars <= 80 && (
                      <span
                        className={`tabular-nums ${
                          remainingChars <= 20 ? "text-[#B43C3A] font-semibold" : "text-[#7B8A9C]"
                        }`}
                      >
                        {remainingChars} left
                      </span>
                    )}
                  </div>
                )}
              </form>
            ) : (
              <div
                className="shrink-0 border-t border-[#EEF2F6] bg-[#F9FAFB] px-4 py-3 text-[12.5px] text-[#526275] text-center"
                style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 12px)" }}
              >
                Sign in to comment, reply, or like.
              </div>
            )}

            {/* Report Dialog */}
            {reportTarget && (
              <div
                className="fixed inset-0 z-[80] bg-[#15202E]/45 backdrop-blur-xs flex items-center justify-center p-4"
                onClick={() => !reportingBusy && setReportTarget(null)}
              >
                <form
                  onClick={(e) => e.stopPropagation()}
                  onSubmit={handleSubmitReport}
                  className="w-full max-w-sm rounded-3xl bg-white border border-[#E2E8F0] p-5 space-y-4 shadow-2xl"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h4 className="font-display font-semibold text-[15px] text-[#15202E]">
                        Report {reportTarget.type === "reply" ? "reply" : "comment"}
                      </h4>
                      <p className="text-[12px] text-[#526275] mt-0.5">
                        Flag {reportTarget.authorName}&apos;s message for moderation review.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={reportingBusy}
                      onClick={() => setReportTarget(null)}
                      className="text-[#526275] hover:text-[#15202E] cursor-pointer"
                      aria-label="Close report dialog"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {FACE_OFF_REPORT_REASONS.map((option) => (
                      <label
                        key={option.id}
                        className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl border text-[13px] cursor-pointer transition-colors ${
                          reportReason === option.id
                            ? "bg-[#EBF1F8] border-[#1B4370] text-[#15202E] font-semibold"
                            : "bg-[#F8FAFC] border-[#E2E8F0] text-[#526275] hover:text-[#15202E]"
                        }`}
                      >
                        <input
                          type="radio"
                          name="reportReason"
                          value={option.id}
                          checked={reportReason === option.id}
                          onChange={() => setReportReason(option.id)}
                          className="accent-[#1B4370]"
                        />
                        <span>{option.label}</span>
                      </label>
                    ))}
                  </div>

                  <textarea
                    rows={2}
                    maxLength={FACE_OFF_REPORT_DETAILS_MAX_LENGTH}
                    value={reportDetails}
                    onChange={(e) => setReportDetails(e.target.value)}
                    placeholder="Optional context..."
                    className="w-full p-2.5 rounded-xl bg-[#F8FAFC] border border-[#DCE5F0] text-[12.5px] text-[#15202E] placeholder:text-[#7B8A9C] resize-none focus:outline-none focus:border-[#1B4370]"
                  />

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={reportingBusy}
                      onClick={() => setReportTarget(null)}
                      className="flex-1 ss-btn ss-btn-secondary ss-btn-md"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={reportingBusy}
                      className="flex-1 ss-btn ss-btn-primary ss-btn-md"
                    >
                      {reportingBusy ? "Submitting..." : "Submit Report"}
                    </button>
                  </div>
                </form>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
