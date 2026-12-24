import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Eye,
  Clock,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  Sliders,
  Share2,
  Flag,
  UserPlus,
  Swords,
  Scale,
  MessageSquare,
  MessageSquareOff,
  Info,
  Trophy,
  Heart,
  ExternalLink,
  Loader2,
  Pin,
  Mic,
  MicOff,
  Check,
  Send,
  MoreVertical,
  X,
  AlertCircle,
  BarChart3,
  ShieldCheck,
} from "lucide-react";
import {
  Battle,
  BattleAudiencePollState,
  BattleComment,
  BattleCommentReplyRef,
  BattleJudge,
  BattleResult,
  BattleRoundState,
  BattleScore,
  BattleVote,
} from "../../types/battle";
import { UserAvatar } from "../UserAvatar";
import { BattleChatPanel } from "./BattleChatPanel";
import { BattleJudgesDrawer } from "./BattleJudgesDrawer";
import {
  SlotVideoMetrics,
  StreamQualitySetting,
  ViewerStreamStatus,
} from "../../services/battles/battleMediaAdapter";
import {
  ApplauseBurstEvent,
  RoomPublishersState,
} from "../../services/battles/battleRealtimeClient";
import { mobileForegroundService } from "../../services/mobile/foregroundService";

const BLACK_POSTER =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='9'%3E%3Crect width='100%25' height='100%25' fill='%23090A0F'/%3E%3C/svg%3E";

interface AudienceViewerViewProps {
  battle: Battle;
  currentUserId: string;
  isAdmin: boolean;
  isAssignedJudge: boolean;
  canScoreAsJudge: boolean;
  audiencePoll: BattleAudiencePollState;
  viewerCount: number;
  secondsRemaining: number;
  overtimeSeconds?: number;
  roundState: BattleRoundState;
  countdownSecs: number;
  wsConnected: boolean;
  publishers: RoomPublishersState;
  slotStreams: Record<"A" | "B", MediaStream | null>;
  slotStatuses: Record<"A" | "B", ViewerStreamStatus>;
  slotMetrics?: Record<"A" | "B", SlotVideoMetrics | null>;
  quality: StreamQualitySetting;
  sfuMode: "mediasoup_sfu" | "ws_webrtc_relay";
  comments: BattleComment[];
  mutedUntilMs: number;
  scores: BattleScore[];
  myVote: BattleVote | null;
  result: BattleResult | null;
  applauseBursts: ApplauseBurstEvent[];
  followedUids: Record<string, boolean>;
  actionBusy: boolean;
  onLeave: () => void;
  onClaimOpenBattle: () => void;
  onVote: (slot: "A" | "B", uid: string) => void;
  onToggleAudiencePoll?: (active: boolean) => void;
  onApplause: (emoji?: string) => void;
  onFollow: (uid: string) => void;
  onChangeQuality: (q: StreamQualitySetting) => void;
  onSendMessage: (text: string, replyTo?: BattleCommentReplyRef) => void;
  onRetryMessage: (msg: BattleComment) => void;
  onReactMessage: (messageId: string, emoji: string) => void;
  onDeleteMessage: (messageId: string) => void;
  onMuteUser: (targetUid: string) => void;
  onSubmitJudgeScore: (input: {
    competitorAScores: Record<string, number>;
    competitorBScores: Record<string, number>;
    feedbackA: string;
    feedbackB: string;
    overallNote: string;
  }) => Promise<void>;
  onAssignJudge?: (judge: BattleJudge) => Promise<void>;
  onOpenJudgeApplication?: () => void;
  onFinalizeResult: () => void;
  onOpenResult: () => void;
  onShare: () => void;
  onReport: () => void;
  onViewProfile: (uid: string) => void;
}

export const AudienceViewerView: React.FC<AudienceViewerViewProps> = ({
  battle,
  currentUserId,
  isAdmin,
  isAssignedJudge,
  canScoreAsJudge,
  audiencePoll,
  viewerCount,
  secondsRemaining,
  overtimeSeconds = 0,
  roundState,
  countdownSecs,
  wsConnected,
  publishers,
  slotStreams,
  slotStatuses,
  slotMetrics,
  quality,
  sfuMode,
  comments,
  mutedUntilMs,
  scores,
  myVote,
  result,
  applauseBursts,
  followedUids,
  actionBusy,
  onLeave,
  onClaimOpenBattle,
  onVote,
  onToggleAudiencePoll,
  onApplause,
  onFollow,
  onChangeQuality,
  onSendMessage,
  onRetryMessage,
  onReactMessage,
  onDeleteMessage,
  onMuteUser,
  onSubmitJudgeScore,
  onAssignJudge,
  onOpenJudgeApplication,
  onFinalizeResult,
  onOpenResult,
  onShare,
  onReport,
  onViewProfile,
}) => {
  const videoARef = useRef<HTMLVideoElement | null>(null);
  const videoBRef = useRef<HTMLVideoElement | null>(null);
  const stageWrapperRef = useRef<HTMLDivElement | null>(null);

  const [streamMuted, setStreamMuted] = useState(true);
  const [spotlightSlot, setSpotlightSlot] = useState<"A" | "B" | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [nativePipSupported, setNativePipSupported] = useState(false);
  const [chatHidden, setChatHidden] = useState(false);

  // Drawers & Sheets
  const [judgesDrawerOpen, setJudgesDrawerOpen] = useState(false);
  const [fullChatOpen, setFullChatOpen] = useState(false);
  const [optionsSheetOpen, setOptionsSheetOpen] = useState(false);
  const [cheerMenuOpen, setCheerMenuOpen] = useState(false);
  const [quickInput, setQuickInput] = useState("");

  useEffect(() => {
    mobileForegroundService.isPipSupported().then(setNativePipSupported).catch(() => {
      // INTENTIONAL: Optional native PiP support check defaults to unsupported.
    });
  }, []);

  const streamsHaveSameTracks = (a: MediaStream | null, b: MediaStream | null) => {
    if (a === b) return true;
    if (!a || !b) return false;
    const at = a.getTracks().map((t) => `${t.id}:${t.readyState}`).join(",");
    const bt = b.getTracks().map((t) => `${t.id}:${t.readyState}`).join(",");
    return at === bt;
  };

  const [slotTrackRev, setSlotTrackRev] = useState(0);
  const [decodedSlots, setDecodedSlots] = useState<Record<"A" | "B", boolean>>({ A: false, B: false });

  const markSlotDecoded = useCallback((slot: "A" | "B", el: HTMLVideoElement | null) => {
    if (el && el.videoWidth > 0) {
      setDecodedSlots((prev) => (prev[slot] ? prev : { ...prev, [slot]: true }));
    }
  }, []);

  useEffect(() => {
    (["A", "B"] as const).forEach((slot) => {
      const s = slotStreams[slot];
      const pub = publishers[slot];
      const el = slot === "A" ? videoARef.current : videoBRef.current;
      const hasVideo = Boolean(s && s.getVideoTracks().some((t) => t.readyState === "live" && t.enabled));
      const camOff = pub ? !pub.camActive && !pub.screenSharing : false;
      if (!hasVideo || camOff) {
        setDecodedSlots((prev) => (prev[slot] ? { ...prev, [slot]: false } : prev));
      } else if (el && el.videoWidth > 0) {
        setDecodedSlots((prev) => (prev[slot] ? prev : { ...prev, [slot]: true }));
      }
    });
  }, [slotStreams.A, slotStreams.B, publishers.A?.camActive, publishers.A?.screenSharing, publishers.B?.camActive, publishers.B?.screenSharing]);

  const handleSetStreamMuted = useCallback((nextMuted: boolean) => {
    setStreamMuted(nextMuted);
    [videoARef.current, videoBRef.current].forEach((el) => {
      if (!el) return;
      el.muted = nextMuted;
      if (!nextMuted && el.srcObject) {
        el.play?.().catch(() => {
          // INTENTIONAL: Unmuted playback resume may reject without user gesture.
        });
      }
    });
  }, []);

  const attachAndPlay = useCallback(
    (el: HTMLVideoElement | null, stream: MediaStream | null) => {
      if (!el) return;
      if (!streamsHaveSameTracks(el.srcObject as MediaStream | null, stream)) {
        el.srcObject = stream;
      }
      el.muted = streamMuted;
      if (stream) {
        const p = el.play?.();
        if (p && typeof p.catch === "function") {
          p.catch(() => {
            el.muted = true;
            setStreamMuted(true);
            el.play?.().catch(() => {
              // INTENTIONAL: Muted autoplay fallback is best-effort.
            });
          });
        }
      }
    },
    [streamMuted]
  );

  const setVideoAEl = useCallback(
    (el: HTMLVideoElement | null) => {
      videoARef.current = el;
      attachAndPlay(el, slotStreams.A);
    },
    [attachAndPlay, slotStreams.A]
  );

  const setVideoBEl = useCallback(
    (el: HTMLVideoElement | null) => {
      videoBRef.current = el;
      attachAndPlay(el, slotStreams.B);
    },
    [attachAndPlay, slotStreams.B]
  );

  useEffect(() => {
    attachAndPlay(videoARef.current, slotStreams.A);
  }, [attachAndPlay, slotStreams.A, slotTrackRev, spotlightSlot, publishers.A?.camActive]);

  useEffect(() => {
    attachAndPlay(videoBRef.current, slotStreams.B);
  }, [attachAndPlay, slotStreams.B, slotTrackRev, spotlightSlot, publishers.B?.camActive]);

  useEffect(() => {
    const tracks = [
      ...(slotStreams.A?.getTracks() || []),
      ...(slotStreams.B?.getTracks() || []),
    ];
    if (tracks.length === 0) return;
    const bump = () => {
      setSlotTrackRev((n) => n + 1);
      attachAndPlay(videoARef.current, slotStreams.A);
      attachAndPlay(videoBRef.current, slotStreams.B);
    };
    tracks.forEach((t) => {
      t.addEventListener("unmute", bump);
      t.addEventListener("mute", bump);
      t.addEventListener("ended", bump);
    });
    return () => {
      tracks.forEach((t) => {
        t.removeEventListener("unmute", bump);
        t.removeEventListener("mute", bump);
        t.removeEventListener("ended", bump);
      });
    };
  }, [slotStreams.A, slotStreams.B, attachAndPlay]);

  useEffect(() => {
    return () => {
      if (videoARef.current) videoARef.current.srcObject = null;
      if (videoBRef.current) videoBRef.current.srcObject = null;
    };
  }, []);

  useEffect(() => {
    if (publishers.A?.screenSharing && !publishers.B?.screenSharing) {
      setSpotlightSlot("A");
    } else if (publishers.B?.screenSharing && !publishers.A?.screenSharing) {
      setSpotlightSlot("B");
    }
  }, [publishers.A?.screenSharing, publishers.B?.screenSharing]);

  const handleToggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && stageWrapperRef.current) {
        await stageWrapperRef.current.requestFullscreen?.();
        setIsFullscreen(true);
      } else if (document.fullscreenElement) {
        await document.exitFullscreen?.();
        setIsFullscreen(false);
      }
    } catch (_) {
      // INTENTIONAL: Fullscreen toggle is optional browser capability.
    }
  };

  const handleEnterPip = async () => {
    if (nativePipSupported) {
      await mobileForegroundService.enterPipMode();
      return;
    }
    const targetVideo =
      (spotlightSlot === "B" ? videoBRef.current : videoARef.current) || videoBRef.current;
    if (targetVideo && (targetVideo as any).requestPictureInPicture) {
      try {
        await (targetVideo as any).requestPictureInPicture();
      } catch (_) {
        // INTENTIONAL: Browser Picture-in-Picture request may reject outside gesture or on unsupported WebViews.
      }
    }
  };

  const formatTimer = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };

  const isOvertime = battle.status === "live" && overtimeSeconds > 0;
  const timerDisplay =
    battle.status === "judging"
      ? "Judging"
      : battle.status === "completed"
      ? "Ended"
      : isOvertime
      ? `+${formatTimer(overtimeSeconds)}`
      : formatTimer(secondsRemaining);

  const visibleComments = useMemo(
    () => comments.filter((m) => !m.deleted),
    [comments]
  );
  const recentOverlayComments = useMemo(
    () => visibleComments.slice(-3),
    [visibleComments]
  );

  const isStreamActivelyBroadcasting = Boolean(
    publishers.A?.publishing ||
      publishers.B?.publishing ||
      slotStatuses.A === "live" ||
      slotStatuses.B === "live" ||
      slotStreams.A ||
      slotStreams.B
  );
  const showGenuineLiveBadge = battle.status === "live" && isStreamActivelyBroadcasting;

  const votesA = battle.audienceVotesA || 0;
  const votesB = battle.audienceVotesB || 0;
  const totalVotes = votesA + votesB;
  const votePctA = totalVotes > 0 ? Math.round((votesA / totalVotes) * 100) : 50;
  const votePctB = totalVotes > 0 ? 100 - votePctA : 50;

  const audienceLeadText = useMemo(() => {
    if (totalVotes === 0 || !battle.competitorB) return null;
    if (votesA === votesB) return `Audience tied 50–50 · ${totalVotes} votes`;
    const leaderName = votesA > votesB ? battle.competitorA.name : battle.competitorB.name;
    const leaderPct = votesA > votesB ? votePctA : votePctB;
    return `Audience favors ${leaderName} (${leaderPct}%) · ${totalVotes} votes`;
  }, [totalVotes, votesA, votesB, votePctA, votePctB, battle.competitorA.name, battle.competitorB]);

  const showInteractivePoll = Boolean(
    audiencePoll.active &&
      battle.allowAudienceVoting &&
      battle.competitorB &&
      (battle.status === "live" || battle.status === "judging")
  );

  const canJoinOpen =
    battle.status === "open" &&
    battle.creatorId !== currentUserId &&
    !battle.opponentId;

  const canPip =
    nativePipSupported ||
    (typeof document !== "undefined" && Boolean((document as any).pictureInPictureEnabled));

  const isMutedInChat = mutedUntilMs > Date.now();
  const judgeCount = battle.judges?.length || 0;

  const handleQuickSend = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = quickInput.trim();
    if (!clean || isMutedInChat) return;
    onSendMessage(clean);
    setQuickInput("");
  };

  const renderHostTile = (slot: "A" | "B") => {
    const comp = slot === "A" ? battle.competitorA : battle.competitorB;
    const stream = slotStreams[slot];
    const status = slotStatuses[slot];
    const pub = publishers[slot];
    const metrics = slotMetrics?.[slot];
    const setVideoEl = slot === "A" ? setVideoAEl : setVideoBEl;

    const hasVideoTrack = Boolean(
      stream && stream.getVideoTracks().some((t) => t.readyState === "live" && t.enabled)
    );
    const isSharing = Boolean(pub?.screenSharing || comp?.screenSharing);
    const explicitlyCamOff = pub ? !pub.camActive && !pub.screenSharing : false;
    const showVideo = Boolean(stream && hasVideoTrack && !explicitlyCamOff);
    const hasDecodedFrame = showVideo && decodedSlots[slot];
    const isSpotlighted = spotlightSlot === slot;
    const isMiniPip = Boolean(spotlightSlot && spotlightSlot !== slot);

    const labelPositionClass =
      !spotlightSlot && slot === "B"
        ? "top-2.5 md:top-auto md:bottom-3"
        : "bottom-2.5 md:bottom-3";

    const pinPositionClass =
      slot === "A" || spotlightSlot === slot
        ? "top-[max(3.6rem,calc(env(safe-area-inset-top)+3.1rem))]"
        : "top-2.5 md:top-[max(3.6rem,calc(env(safe-area-inset-top)+3.1rem))]";

    return (
      <div
        key={slot}
        className={
          isMiniPip
            ? "absolute top-[max(4.25rem,calc(env(safe-area-inset-top)+3.75rem))] right-3 z-25 w-26 sm:w-34 aspect-[3/4] rounded-2xl border border-white/20 bg-[#090A0F] shadow-2xl overflow-hidden cursor-pointer"
            : "relative flex-1 min-w-0 min-h-0 w-full h-full bg-[#090A0F] flex items-center justify-center overflow-hidden"
        }
        onClick={isMiniPip ? () => setSpotlightSlot(slot) : undefined}
      >
        <video
          ref={setVideoEl}
          autoPlay
          playsInline
          muted={streamMuted}
          poster={BLACK_POSTER}
          onLoadedMetadata={(e) => {
            attachAndPlay(e.currentTarget, stream);
            markSlotDecoded(slot, e.currentTarget);
          }}
          onLoadedData={(e) => markSlotDecoded(slot, e.currentTarget)}
          onPlaying={(e) => markSlotDecoded(slot, e.currentTarget)}
          onResize={(e) => markSlotDecoded(slot, e.currentTarget)}
          onCanPlay={(e) => {
            attachAndPlay(e.currentTarget, stream);
            markSlotDecoded(slot, e.currentTarget);
          }}
          className={`w-full h-full transition-opacity duration-200 ${
            isSharing ? "object-contain bg-black" : "object-cover"
          } ${showVideo ? "opacity-100" : "opacity-0 pointer-events-none"}`}
        />

        {!hasDecodedFrame && (
          <div className="absolute inset-0 z-[2] flex items-center justify-center bg-[#090A0F]">
            {!comp ? (
              <div className="flex flex-col items-center text-center p-4">
                <Swords className="w-6 h-6 text-[#E8D5B5] mb-2" />
                <span className="text-[13px] font-semibold text-[#E2E8F0]">Open Challenger Seat</span>
                {canJoinOpen && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={onClaimOpenBattle}
                    className="mt-2.5 min-h-[40px] px-4 rounded-full bg-[#A88348] hover:bg-[#8C6D3A] text-white text-[12px] font-bold cursor-pointer transition-colors shadow-sm"
                  >
                    Join & Compete Live
                  </button>
                )}
              </div>
            ) : (
              <div className="flex flex-col items-center text-center p-3">
                <UserAvatar
                  userId={comp.uid}
                  src={comp.photoUrl}
                  name={comp.name}
                  alt={comp.name}
                  className={`${
                    isMiniPip ? "w-11 h-11" : "w-16 h-16 sm:w-20 sm:h-20"
                  } rounded-full object-cover border-2 ${
                    slot === "A" ? "border-[#E8D5B5]/75" : "border-[#A3B18A]/75"
                  } mb-2`}
                />
                <span className="text-[13px] font-semibold text-[#E2E8F0] truncate max-w-[180px]">
                  {comp.name}
                </span>
                <span className="text-[11px] text-[#7B8A9C] mt-0.5 flex items-center gap-1.5">
                  {(status === "connecting" || status === "buffering" || status === "reconnecting") && (
                    <Loader2 className="w-3 h-3 animate-spin text-[#E8D5B5]" />
                  )}
                  {status === "connecting"
                    ? "Connecting stream..."
                    : status === "buffering" || status === "reconnecting"
                    ? "Reconnecting..."
                    : pub?.publishing
                    ? "Camera Off · Audio Live"
                    : "Waiting to go live"}
                </span>
              </div>
            )}
          </div>
        )}

        {comp && !isMiniPip && (
          <>
            <div
              className={`absolute left-3 ${labelPositionClass} z-10 flex items-center gap-2 max-w-[78%] pointer-events-auto`}
            >
              <button
                type="button"
                onClick={() => onViewProfile(comp.uid)}
                className="flex items-center gap-1.5 min-w-0 px-2.5 py-1 rounded-lg bg-[#133154]/75 border border-white/10 backdrop-blur-sm text-left cursor-pointer"
              >
                <span
                  className={`text-[10.5px] font-bold ${
                    slot === "A" ? "text-[#E8D5B5]" : "text-[#A3B18A]"
                  }`}
                >
                  {slot}
                </span>
                <span className="text-[12px] font-semibold text-[#E2E8F0] truncate">
                  {comp.name}
                </span>
                {pub?.micActive === false ? (
                  <MicOff className="w-3 h-3 text-rose-400 shrink-0" />
                ) : pub?.publishing ? (
                  <Mic className="w-3 h-3 text-[#A3B18A] shrink-0" />
                ) : null}
                {metrics && metrics.height >= 720 && (
                  <span className="text-[10.5px] font-semibold text-[#A3B18A] tabular-nums shrink-0">
                    · {metrics.height >= 1080 ? "1080p" : "720p"}
                  </span>
                )}
              </button>

              {comp.uid !== currentUserId && !followedUids[comp.uid] && (
                <button
                  type="button"
                  onClick={() => onFollow(comp.uid)}
                  aria-label={`Follow ${comp.name}`}
                  className="h-7 px-2.5 rounded-lg bg-[#A88348] hover:bg-[#8C6D3A] text-white text-[10.5px] font-bold flex items-center gap-1 shrink-0 cursor-pointer transition-colors"
                >
                  <UserPlus className="w-3 h-3" />
                  <span>Follow</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setSpotlightSlot((prev) => (prev === slot ? null : slot))}
              aria-label={isSpotlighted ? "Exit Spotlight" : "Spotlight Host"}
              className={`absolute right-3 ${pinPositionClass} z-10 w-8 h-8 rounded-full backdrop-blur-md flex items-center justify-center cursor-pointer transition ${
                isSpotlighted
                  ? "bg-[#A88348] text-white shadow"
                  : "bg-[#133154]/70 text-[#E2E8F0] hover:bg-[#133154]/90"
              }`}
            >
              <Pin className="w-3.5 h-3.5" />
            </button>
          </>
        )}
      </div>
    );
  };

  return (
    <div
      ref={stageWrapperRef}
      className="fixed inset-0 z-[80] h-[100dvh] w-full bg-[#133154] text-[#E2E8F0] flex flex-col lg:flex-row overflow-hidden select-none"
    >
      {/* LIVE BROADCAST STAGE */}
      <div className="relative flex-1 min-w-0 min-h-0 flex flex-col bg-[#090A0F] overflow-hidden">
        <div
          className={`flex-1 min-h-0 w-full h-full flex ${
            spotlightSlot
              ? "relative"
              : "flex-col md:flex-row divide-y md:divide-y-0 md:divide-x divide-white/10"
          }`}
        >
          {renderHostTile("A")}
          {renderHostTile("B")}
        </div>

        {/* Clean Minimal Broadcast Header */}
        <header className="absolute inset-x-0 top-0 z-30 px-3 sm:px-4 pt-[max(0.55rem,env(safe-area-inset-top))] pb-7 bg-gradient-to-b from-[#133154]/90 via-[#133154]/45 to-transparent flex items-center justify-between gap-2 pointer-events-none">
          <div className="pointer-events-auto flex items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              onClick={onLeave}
              aria-label="Leave Live Battle"
              className="w-9 h-9 rounded-full bg-[#133154]/70 hover:bg-[#133154]/90 backdrop-blur-md flex items-center justify-center cursor-pointer shrink-0 transition"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>

            <div className="hidden sm:flex items-center -space-x-2 shrink-0">
              <UserAvatar
                userId={battle.competitorA.uid}
                src={battle.competitorA.photoUrl}
                name={battle.competitorA.name}
                alt={battle.competitorA.name}
                className="w-7 h-7 rounded-full object-cover border border-[#E8D5B5]"
              />
              {battle.competitorB && (
                <UserAvatar
                  userId={battle.competitorB.uid}
                  src={battle.competitorB.photoUrl}
                  name={battle.competitorB.name}
                  alt={battle.competitorB.name}
                  className="w-7 h-7 rounded-full object-cover border border-[#A3B18A]"
                />
              )}
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                {showGenuineLiveBadge ? (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10.5px] font-bold uppercase tracking-wider shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                    LIVE
                  </span>
                ) : (
                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#E8D5B5] shrink-0">
                    {battle.status === "live" ? "Live" : battle.status.replace("_", " ")}
                  </span>
                )}
                <h1 className="font-display text-[13px] font-semibold text-[#E2E8F0] truncate leading-tight">
                  {battle.title}
                </h1>
              </div>
              <p className="text-[11px] text-[#CBD5E1] truncate leading-tight">
                {battle.competitorA.name}
                {battle.competitorB ? ` vs ${battle.competitorB.name}` : " · Open"}
              </p>
            </div>
          </div>

          <div className="pointer-events-auto flex items-center gap-1.5 sm:gap-2 shrink-0">
            <span
              className={`px-2 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 tabular-nums ${
                isOvertime
                  ? "text-[#E2E8F0] bg-white/15"
                  : secondsRemaining > 0 && secondsRemaining <= 60 && battle.status === "live"
                  ? "text-white bg-rose-600/85"
                  : "text-[#E2E8F0] bg-[#133154]/70 backdrop-blur-sm"
              }`}
              title={isOvertime ? "Overtime elapsed" : "Time remaining"}
            >
              <Clock className="w-3 h-3 text-[#CBD5E1] shrink-0" />
              <span>{timerDisplay}</span>
            </span>

            <span className="px-1.5 py-1 text-[11px] font-medium text-[#E2E8F0] flex items-center gap-1 tabular-nums drop-shadow">
              <Eye className="w-3.5 h-3.5 text-[#CBD5E1]" />
              <span>{viewerCount}</span>
            </span>

            <button
              type="button"
              onClick={() => setJudgesDrawerOpen(true)}
              aria-label="Open Battle Judges & Scoring"
              className={`h-8 px-2.5 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer transition ${
                canScoreAsJudge
                  ? "bg-[#A88348] hover:bg-[#8C6D3A] text-white"
                  : "bg-[#133154]/70 hover:bg-[#133154]/90 text-[#E2E8F0] backdrop-blur-sm"
              }`}
            >
              <Scale className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">{canScoreAsJudge ? "Judge" : "Judges"}</span>
              <span className="tabular-nums">{judgeCount}</span>
            </button>

            <button
              type="button"
              onClick={() => setChatHidden((v) => !v)}
              aria-label={chatHidden ? "Show Live Chat" : "Hide Live Chat"}
              title={chatHidden ? "Show Live Chat" : "Hide Live Chat"}
              className={`w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer transition ${
                chatHidden
                  ? "bg-[#A88348] text-white"
                  : "bg-[#133154]/70 hover:bg-[#133154]/90 text-[#E2E8F0] backdrop-blur-sm"
              }`}
            >
              {chatHidden ? (
                <MessageSquareOff className="w-3.5 h-3.5" />
              ) : (
                <MessageSquare className="w-3.5 h-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setOptionsSheetOpen(true)}
              aria-label="Stream Options & Info"
              className="w-8 h-8 rounded-lg bg-[#133154]/70 hover:bg-[#133154]/90 backdrop-blur-sm flex items-center justify-center cursor-pointer transition"
            >
              <MoreVertical className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Judge-Gated Audience Poll Toggle (Shown strictly to Judges / Admin) */}
        {(canScoreAsJudge || isAdmin) &&
          onToggleAudiencePoll &&
          battle.allowAudienceVoting &&
          battle.competitorB &&
          (battle.status === "live" || battle.status === "judging") && (
            <div className="absolute top-[max(3.35rem,calc(env(safe-area-inset-top)+2.85rem))] right-3 z-30">
              <button
                type="button"
                onClick={() => onToggleAudiencePoll(!audiencePoll.active)}
                className={`h-8 px-3 rounded-lg text-[11px] font-bold backdrop-blur-md flex items-center gap-1.5 cursor-pointer shadow-lg transition ${
                  audiencePoll.active
                    ? "bg-[#B43C3A]/90 text-white hover:bg-[#96302E]"
                    : "bg-[#A88348] text-white hover:bg-[#8C6D3A]"
                }`}
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>{audiencePoll.active ? "Close Audience Poll" : "Open Audience Poll"}</span>
              </button>
            </div>
          )}

        {/* Synchronized 3-2-1 Countdown Overlay */}
        {countdownSecs > 0 && (
          <div className="absolute inset-0 z-35 bg-[#133154]/75 backdrop-blur-sm flex flex-col items-center justify-center pointer-events-none">
            <span className="text-[11px] font-bold uppercase tracking-[0.25em] text-[#E8D5B5] mb-2">
              Battle Starting
            </span>
            <div className="w-24 h-24 rounded-full bg-[#A88348] text-white flex items-center justify-center text-[44px] font-bold shadow-2xl animate-bounce">
              {countdownSecs}
            </div>
          </div>
        )}

        {/* Tap for Audio Pill */}
        {streamMuted && (slotStreams.A || slotStreams.B) && (
          <button
            type="button"
            onClick={() => handleSetStreamMuted(false)}
            className="absolute top-[max(3.6rem,calc(env(safe-area-inset-top)+3.1rem))] left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-full bg-[#A88348] hover:bg-[#8C6D3A] text-white text-[11px] font-bold shadow-xl flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <VolumeX className="w-3.5 h-3.5" />
            <span>Tap for Audio</span>
          </button>
        )}

        {/* Floating Applause Bursts */}
        <div className="absolute right-3 bottom-36 z-25 pointer-events-none flex flex-col items-end gap-1.5">
          {applauseBursts.slice(-4).map((b, idx) => (
            <div
              key={`${b.uid}_${b.atMs}_${idx}`}
              className="px-2.5 py-1 rounded-full bg-[#133154]/80 border border-white/10 backdrop-blur-sm text-[13px] flex items-center gap-1 animate-bounce shadow"
            >
              <span>{b.emoji}</span>
              <span className="text-[10.5px] font-medium text-[#CBD5E1] max-w-[72px] truncate">
                {b.name}
              </span>
            </div>
          ))}
        </div>

        {/* BOTTOM OVERLAY */}
        <div className="absolute inset-x-0 bottom-0 z-30 pt-8 px-3 pb-[max(0.6rem,env(safe-area-inset-bottom))] bg-gradient-to-t from-[#133154]/95 via-[#133154]/50 to-transparent flex flex-col gap-2 pointer-events-none">
          {/* Lightweight Floating Comments (Hidden cleanly if user toggled Hide Chat) */}
          {!chatHidden && recentOverlayComments.length > 0 && (
            <div
              onClick={() => setFullChatOpen(true)}
              className="pointer-events-auto flex flex-col gap-1 max-w-[82%] sm:max-w-md cursor-pointer"
            >
              {recentOverlayComments.map((msg) => {
                const isOwn = msg.authorId === currentUserId;
                return (
                  <div
                    key={msg.id}
                    onClick={(e) => {
                      if (isOwn && msg.deliveryStatus === "failed") {
                        e.stopPropagation();
                        onRetryMessage(msg);
                      }
                    }}
                    className="px-2.5 py-1 rounded-xl bg-[#133154]/70 backdrop-blur-sm text-[12px] leading-snug flex items-center gap-1.5 max-w-full"
                  >
                    <span
                      className={`font-semibold shrink-0 ${
                        msg.authorRole === "competitor"
                          ? "text-[#E8D5B5]"
                          : msg.authorRole === "judge"
                          ? "text-[#A3B18A]"
                          : msg.authorRole === "admin"
                          ? "text-rose-400"
                          : "text-[#CBD5E1]"
                      }`}
                    >
                      {msg.authorName}
                    </span>
                    <span className="text-[#E2E8F0] truncate">{msg.text}</span>
                    {isOwn && msg.deliveryStatus === "sending" && (
                      <span className="text-[10.5px] text-[#7B8A9C] shrink-0">· Sending</span>
                    )}
                    {isOwn && msg.deliveryStatus === "failed" && (
                      <span className="inline-flex items-center gap-0.5 text-[10.5px] font-bold text-rose-400 shrink-0">
                        <AlertCircle className="w-3 h-3" /> Retry
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Judge-Gated Interactive Poll OR Quiet Leader Line */}
          {showInteractivePoll ? (
            <div className="pointer-events-auto flex items-center gap-2 p-1 rounded-full bg-[#133154]/85 backdrop-blur-md border border-white/15 max-w-lg">
              <button
                type="button"
                disabled={Boolean(myVote) || actionBusy}
                onClick={() => onVote("A", battle.competitorA.uid)}
                className={`min-h-[34px] px-3 rounded-full text-[11px] font-bold cursor-pointer shrink-0 transition whitespace-nowrap ${
                  myVote?.votedForSlot === "A"
                    ? "bg-[#A88348] text-white"
                    : myVote
                    ? "bg-white/10 text-[#7B8A9C]"
                    : "bg-[#A88348]/25 hover:bg-[#A88348] text-[#E8D5B5] hover:text-white"
                }`}
              >
                {myVote?.votedForSlot === "A" ? "Voted A" : `Vote A · ${votePctA}%`}
              </button>

              <div className="flex-1 min-w-0 flex flex-col gap-1 px-1">
                <div className="flex items-center justify-between text-[10.5px] font-semibold text-[#E2E8F0] tabular-nums">
                  <span>{votesA}</span>
                  <span className="text-[10.5px] text-[#CBD5E1] uppercase tracking-wider">
                    {myVote ? "Locked" : "Live Poll"}
                  </span>
                  <span>{votesB}</span>
                </div>
                <div className="h-1.5 rounded-full bg-white/15 overflow-hidden flex">
                  <div
                    className="bg-[#A88348] transition-all duration-300"
                    style={{ width: `${votePctA}%` }}
                  />
                  <div
                    className="bg-[#1B4370] transition-all duration-300"
                    style={{ width: `${votePctB}%` }}
                  />
                </div>
              </div>

              <button
                type="button"
                disabled={Boolean(myVote) || actionBusy}
                onClick={() => onVote("B", battle.competitorB!.uid)}
                className={`min-h-[34px] px-3 rounded-full text-[11px] font-bold cursor-pointer shrink-0 transition whitespace-nowrap ${
                  myVote?.votedForSlot === "B"
                    ? "bg-[#1B4370] text-white"
                    : myVote
                    ? "bg-white/10 text-[#7B8A9C]"
                    : "bg-[#1B4370]/30 hover:bg-[#1B4370] text-[#A3B18A] hover:text-white"
                }`}
              >
                {myVote?.votedForSlot === "B" ? "Voted B" : `Vote B · ${votePctB}%`}
              </button>
            </div>
          ) : (
            audienceLeadText && (
              <div className="pointer-events-auto w-fit px-3 py-1 rounded-full bg-[#133154]/80 border border-white/10 backdrop-blur-sm text-[11px] font-medium text-[#E2E8F0] flex items-center gap-1.5">
                <BarChart3 className="w-3 h-3 text-[#E8D5B5] shrink-0" />
                <span>{audienceLeadText}</span>
              </div>
            )
          )}

          {/* Judge / Admin Finalize CTA */}
          {(isAssignedJudge || isAdmin) &&
            (battle.status === "judging" ||
              (battle.status === "live" && battle.judgingMethod === "automatic")) && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={onFinalizeResult}
                className="pointer-events-auto max-w-lg min-h-[38px] rounded-full bg-[#1B4370] hover:bg-[#133154] text-white text-[12px] font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-lg transition-colors"
              >
                <Trophy className="w-4 h-4" />
                <span>Finalize Official Result</span>
              </button>
            )}

          {result && (
            <button
              type="button"
              onClick={onOpenResult}
              className="pointer-events-auto w-fit px-3.5 py-1.5 rounded-full bg-[#A88348] hover:bg-[#8C6D3A] text-white text-[11px] font-bold flex items-center gap-1.5 cursor-pointer shadow transition-colors"
            >
              <Trophy className="w-3.5 h-3.5 text-[#E2E8F0]" />
              <span>View Official Result</span>
            </button>
          )}

          {/* Bottom Composer & Quick Controls */}
          <div className="pointer-events-auto flex items-center gap-1.5 max-w-2xl">
            {!chatHidden ? (
              <form
                onSubmit={handleQuickSend}
                className="flex-1 min-w-0 flex items-center gap-1.5 rounded-full bg-[#133154]/85 backdrop-blur-md border border-white/15 pl-3.5 pr-1.5 py-1"
              >
                <input
                  type="text"
                  value={quickInput}
                  disabled={isMutedInChat}
                  onChange={(e) => setQuickInput(e.target.value)}
                  maxLength={320}
                  placeholder={isMutedInChat ? "Muted in chat..." : "Comment live..."}
                  className="flex-1 min-w-0 bg-transparent text-[13px] text-[#E2E8F0] placeholder:text-[#7B8A9C] focus:outline-none py-1.5"
                />
                <button
                  type="submit"
                  disabled={!quickInput.trim() || isMutedInChat}
                  aria-label="Send live comment"
                  className="w-8 h-8 rounded-full bg-[#A88348] hover:bg-[#8C6D3A] text-white flex items-center justify-center cursor-pointer disabled:opacity-40 shrink-0 transition-colors"
                >
                  <Send className="w-3.5 h-3.5" />
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setChatHidden(false)}
                className="h-10 px-3.5 rounded-full bg-[#133154]/80 hover:bg-[#133154] backdrop-blur-md border border-white/15 text-[12px] font-medium text-[#E2E8F0] flex items-center gap-1.5 cursor-pointer transition"
              >
                <MessageSquare className="w-3.5 h-3.5 text-[#E8D5B5]" />
                <span>Show Chat</span>
              </button>
            )}

            {!chatHidden && (
              <button
                type="button"
                onClick={() => setFullChatOpen(true)}
                aria-label="Open Full Live Chat"
                className="lg:hidden w-10 h-10 rounded-full bg-[#133154]/80 hover:bg-[#133154] backdrop-blur-md flex items-center justify-center cursor-pointer shrink-0 relative transition"
              >
                <MessageSquare className="w-4 h-4 text-[#E2E8F0]" />
                {visibleComments.length > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#A88348] text-white text-[10.5px] font-bold flex items-center justify-center tabular-nums">
                    {visibleComments.length > 99 ? "99" : visibleComments.length}
                  </span>
                )}
              </button>
            )}

            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setCheerMenuOpen((o) => !o)}
                aria-label="Send Cheer"
                className="w-10 h-10 rounded-full bg-[#133154]/80 hover:bg-[#133154] backdrop-blur-md text-[16px] flex items-center justify-center cursor-pointer active:scale-90 transition"
              >
                🔥
              </button>
              {cheerMenuOpen && (
                <div className="absolute bottom-12 right-0 flex items-center gap-1 p-1.5 rounded-full bg-[#1B4370]/95 border border-white/15 shadow-2xl">
                  {["🔥", "👏", "⚡", "🏆"].map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() => {
                        onApplause(em);
                        setCheerMenuOpen(false);
                      }}
                      className="w-9 h-9 rounded-full hover:bg-white/15 text-[17px] flex items-center justify-center cursor-pointer active:scale-90"
                    >
                      {em}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => onApplause("❤️")}
              aria-label="Send Heart"
              className="w-10 h-10 rounded-full bg-rose-500/20 hover:bg-rose-500/35 text-rose-400 flex items-center justify-center cursor-pointer active:scale-90 transition shrink-0"
            >
              <Heart className="w-4.5 h-4.5 fill-rose-500 text-rose-500" />
            </button>

            <button
              type="button"
              onClick={() => handleSetStreamMuted(!streamMuted)}
              aria-label={streamMuted ? "Unmute Stream" : "Mute Stream"}
              className="w-10 h-10 rounded-full bg-[#133154]/80 hover:bg-[#133154] backdrop-blur-md flex items-center justify-center cursor-pointer shrink-0 transition"
            >
              {streamMuted ? (
                <VolumeX className="w-4.5 h-4.5 text-rose-400" />
              ) : (
                <Volume2 className="w-4.5 h-4.5 text-[#A3B18A]" />
              )}
            </button>

            <button
              type="button"
              onClick={onShare}
              aria-label="Share Battle"
              className="hidden sm:flex w-10 h-10 rounded-full bg-[#133154]/80 hover:bg-[#133154] backdrop-blur-md items-center justify-center cursor-pointer shrink-0 transition"
            >
              <Share2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* DESKTOP CHAT SIDEBAR (Collapsible via Hide Chat) */}
      {!chatHidden && (
        <aside className="hidden lg:flex w-[360px] bg-[#133154] border-l border-white/10 flex-col shrink-0 min-h-0">
          <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-[#E8D5B5]" />
              <span className="text-[13px] font-semibold text-[#E2E8F0]">Live Chat</span>
            </div>
            <button
              type="button"
              onClick={() => setJudgesDrawerOpen(true)}
              className="text-[12px] font-medium text-[#CBD5E1] hover:text-[#E2E8F0] flex items-center gap-1 cursor-pointer transition"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[#E8D5B5]" />
              <span>Judges ({judgeCount})</span>
            </button>
          </div>

          <BattleChatPanel
            compactHeader
            messages={comments}
            currentUserId={currentUserId}
            isModerator={isAdmin || isAssignedJudge}
            mutedUntilMs={mutedUntilMs}
            wsConnected={wsConnected}
            onSendMessage={onSendMessage}
            onRetryMessage={onRetryMessage}
            onReactMessage={onReactMessage}
            onDeleteMessage={onDeleteMessage}
            onMuteUser={onMuteUser}
          />
        </aside>
      )}

      {/* FULL CHAT DRAWER (MOBILE) */}
      {fullChatOpen && !chatHidden && (
        <div
          onClick={() => setFullChatOpen(false)}
          className="fixed inset-0 z-[92] bg-[#133154]/75 backdrop-blur-sm flex items-end justify-center lg:hidden"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full h-[64dvh] rounded-t-[26px] bg-[#133154] border-t border-white/15 flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between bg-[#1B4370] shrink-0">
              <div className="flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-[#E8D5B5]" />
                <span className="text-[14px] font-bold text-[#E2E8F0]">Live Arena Chat</span>
                <span
                  className={`w-2 h-2 rounded-full ${
                    wsConnected ? "bg-[#A3B18A]" : "bg-[#7B8A9C] animate-pulse"
                  }`}
                />
              </div>
              <button
                type="button"
                onClick={() => setFullChatOpen(false)}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center cursor-pointer transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <BattleChatPanel
              compactHeader
              messages={comments}
              currentUserId={currentUserId}
              isModerator={isAdmin || isAssignedJudge}
              mutedUntilMs={mutedUntilMs}
              wsConnected={wsConnected}
              onSendMessage={onSendMessage}
              onRetryMessage={onRetryMessage}
              onReactMessage={onReactMessage}
              onDeleteMessage={onDeleteMessage}
              onMuteUser={onMuteUser}
            />
          </div>
        </div>
      )}

      {/* JUDGES DRAWER */}
      <BattleJudgesDrawer
        isOpen={judgesDrawerOpen}
        onClose={() => setJudgesDrawerOpen(false)}
        battle={battle}
        scores={scores}
        currentUserId={currentUserId}
        isCreator={battle.creatorId === currentUserId}
        isCompetitor={false}
        isAssignedJudge={isAssignedJudge}
        isAdmin={isAdmin}
        canScoreAsJudge={canScoreAsJudge}
        audiencePoll={audiencePoll}
        actionBusy={actionBusy}
        onToggleAudiencePoll={onToggleAudiencePoll}
        onSubmitScore={onSubmitJudgeScore}
        onAssignJudge={onAssignJudge}
        onFinalizeResult={onFinalizeResult}
        onOpenJudgeApplication={onOpenJudgeApplication}
        onViewProfile={onViewProfile}
      />

      {/* STREAM OPTIONS SHEET */}
      {optionsSheetOpen && (
        <div
          onClick={() => setOptionsSheetOpen(false)}
          className="fixed inset-0 z-[94] bg-[#133154]/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md max-h-[85dvh] rounded-t-[26px] sm:rounded-[26px] bg-[#1B4370] border border-white/15 flex flex-col overflow-hidden text-[#E2E8F0] shadow-2xl"
          >
            <div className="px-5 py-3.5 border-b border-white/10 flex items-center justify-between bg-[#133154] shrink-0">
              <div className="flex items-center gap-2">
                <Info className="w-4 h-4 text-[#E8D5B5]" />
                <span className="text-[15px] font-bold">Battle Info & Settings</span>
              </div>
              <button
                type="button"
                onClick={() => setOptionsSheetOpen(false)}
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center cursor-pointer transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 text-[12px]">
              <div className="p-3 rounded-xl bg-[#133154] border border-white/10 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase text-[#E8D5B5] flex items-center gap-1.5">
                    <Sliders className="w-3.5 h-3.5" /> Stream Quality
                  </span>
                  <span className="text-[10.5px] text-[#7B8A9C]">
                    {sfuMode === "mediasoup_sfu" ? "HD SFU" : "Direct HD"} · R{roundState.index}/
                    {roundState.total}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {(["auto", "1080p", "720p", "480p"] as StreamQualitySetting[]).map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => onChangeQuality(q)}
                      className={`min-h-[36px] rounded-lg text-[11px] font-bold uppercase flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                        quality === q
                          ? "bg-[#A88348] text-white"
                          : "bg-white/5 text-[#CBD5E1] hover:bg-white/10"
                      }`}
                    >
                      <span>{q}</span>
                      {quality === q && <Check className="w-3 h-3" />}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {canPip && (
                  <button
                    type="button"
                    onClick={() => {
                      setOptionsSheetOpen(false);
                      void handleEnterPip();
                    }}
                    className="min-h-[42px] rounded-xl bg-white/10 hover:bg-white/15 font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                  >
                    <PictureInPicture2 className="w-4 h-4 text-[#E8D5B5]" />
                    <span>Picture-in-Picture</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setOptionsSheetOpen(false);
                    void handleToggleFullscreen();
                  }}
                  className="min-h-[42px] rounded-xl bg-white/10 hover:bg-white/15 font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  {isFullscreen ? (
                    <Minimize2 className="w-4 h-4 text-[#E8D5B5]" />
                  ) : (
                    <Maximize2 className="w-4 h-4 text-[#E8D5B5]" />
                  )}
                  <span>{isFullscreen ? "Exit Fullscreen" : "Fullscreen"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOptionsSheetOpen(false);
                    onShare();
                  }}
                  className="min-h-[42px] rounded-xl bg-white/10 hover:bg-white/15 font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  <Share2 className="w-4 h-4 text-[#E8D5B5]" />
                  <span>Share Battle</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOptionsSheetOpen(false);
                    onReport();
                  }}
                  className="min-h-[42px] rounded-xl bg-[#B43C3A]/20 hover:bg-[#B43C3A]/30 text-[#EED6D5] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  <Flag className="w-4 h-4" />
                  <span>Report Issue</span>
                </button>
              </div>

              <div className="p-3 rounded-xl bg-[#133154] border border-white/10 space-y-1">
                <div className="text-[11px] font-bold uppercase text-[#E8D5B5]">
                  Challenge Brief · {battle.customSkill}
                </div>
                <p className="text-[#CBD5E1] leading-relaxed">{battle.description}</p>
              </div>

              {[battle.competitorA, battle.competitorB]
                .filter(Boolean)
                .map((comp) =>
                  comp && (comp.stageSummary || comp.submissionLink) ? (
                    <div
                      key={comp.uid}
                      className="p-3 rounded-xl bg-[#133154] border border-white/10 space-y-1"
                    >
                      <div className="text-[11px] font-bold text-[#E8D5B5]">
                        {comp.name}'s Live Work
                      </div>
                      {comp.stageSummary && <p className="text-[#CBD5E1]">{comp.stageSummary}</p>}
                      {comp.submissionLink && (
                        <a
                          href={comp.submissionLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[#E8D5B5] hover:underline font-medium"
                        >
                          <span>Open Submission Link</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  ) : null
                )}

              {battle.rules.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-bold uppercase text-[#E8D5B5]">Arena Rules</div>
                  {battle.rules.map((r, i) => (
                    <div key={i} className="p-2.5 rounded-lg bg-[#133154] border border-white/10 text-[#E2E8F0]">
                      {i + 1}. {r}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
