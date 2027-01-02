import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Mic,
  MicOff,
  Video,
  VideoOff,
  RefreshCw,
  MonitorUp,
  MonitorOff,
  MessageSquare,
  MessageSquareOff,
  MoreHorizontal,
  Play,
  Trophy,
  Eye,
  Clock,
  Sparkles,
  Flag,
  Share2,
  Scale,
  BookOpen,
  PenTool,
  Maximize2,
  Minimize2,
  Pin,
  Wifi,
  WifiOff,
  X,
  Check,
  AlertTriangle,
  Swords,
  VolumeX,
  Square,
  ShieldOff,
  BarChart3,
} from "lucide-react";
import {
  Battle,
  BattleComment,
  BattleCommentReplyRef,
  BattleJudge,
  BattleNetworkQuality,
  BattleResult,
  BattleRoundState,
  BattleScore,
} from "../../types/battle";
import { UserAvatar } from "../UserAvatar";
import { LiveScreenShareStudio } from "../LiveScreenShareStudio";
import { BattleChatPanel } from "./BattleChatPanel";
import { JudgeScorecardPanel } from "./JudgeScorecardPanel";
import { BattleJudgesDrawer } from "./BattleJudgesDrawer";
import {
  LocalMediaErrorCode,
  SlotVideoMetrics,
  ViewerStreamStatus,
} from "../../services/battles/battleMediaAdapter";
import { ApplauseBurstEvent, RoomPublishersState } from "../../services/battles/battleRealtimeClient";
import { getBattleScreenShareCapabilities } from "../../services/battles/battleScreenShare";

const BLACK_POSTER =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='9'%3E%3Crect width='100%25' height='100%25' fill='%23090A0F'/%3E%3C/svg%3E";

interface CompetitorStageViewProps {
  battle: Battle;
  currentUserId: string;
  mySlot: "A" | "B";
  isCreator: boolean;
  isOpponent: boolean;
  isAdmin: boolean;
  viewerCount: number;
  secondsRemaining: number;
  overtimeSeconds?: number;
  roundState: BattleRoundState;
  countdownSecs: number;
  wsConnected: boolean;
  networkQuality: BattleNetworkQuality;
  publishers: RoomPublishersState;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  remoteStatus?: ViewerStreamStatus;
  slotMetrics?: Record<"A" | "B", SlotVideoMetrics | null>;
  applauseBursts?: ApplauseBurstEvent[];
  localMediaError: LocalMediaErrorCode;
  localMediaErrorMsg: string | null;
  isStageActive: boolean;
  isMicOn: boolean;
  isCamOn: boolean;
  isScreenSharing: boolean;
  showStudio: boolean;
  comments: BattleComment[];
  mutedUntilMs: number;
  scores: BattleScore[];
  result: BattleResult | null;
  actionBusy: boolean;
  onLeave: () => void;
  onRetryMedia: (audioOnly?: boolean) => void;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onFlipCam: () => void;
  onStartDeviceScreenShare: () => void;
  onStopScreenShare: () => void;
  onToggleStudio: (open: boolean) => void;
  onStudioStreamReady: (stream: MediaStream) => void;
  onStartLiveWithCountdown: () => void;
  onMoveToJudging: () => void;
  onFinalizeResult: () => void;
  onSurrender: () => void;
  onOpenResult: () => void;
  onAssignJudge?: (judge: BattleJudge) => Promise<void>;
  onSyncDeliverable: (summary: string, link: string) => Promise<void>;
  onRespondInvite: (accept: boolean) => void;
  onSendMessage: (text: string, replyTo?: BattleCommentReplyRef) => void;
  onRetryMessage: (msg: BattleComment) => void;
  onReactMessage: (messageId: string, emoji: string) => void;
  onDeleteMessage: (messageId: string) => void;
  onMuteUser: (targetUid: string) => void;
  onShare: () => void;
  onReport: () => void;
  onViewProfile: (uid: string) => void;
}

export const CompetitorStageView: React.FC<CompetitorStageViewProps> = ({
  battle,
  currentUserId,
  mySlot,
  isCreator,
  isOpponent,
  isAdmin,
  viewerCount,
  secondsRemaining,
  overtimeSeconds = 0,
  roundState,
  countdownSecs,
  wsConnected,
  networkQuality,
  publishers,
  localStream,
  remoteStream,
  remoteStatus = "offline",
  slotMetrics,
  applauseBursts = [],
  localMediaError,
  localMediaErrorMsg,
  isStageActive,
  isMicOn,
  isCamOn,
  isScreenSharing,
  showStudio,
  comments,
  mutedUntilMs,
  scores,
  result,
  actionBusy,
  onLeave,
  onRetryMedia,
  onToggleMic,
  onToggleCam,
  onFlipCam,
  onStartDeviceScreenShare,
  onStopScreenShare,
  onToggleStudio,
  onStudioStreamReady,
  onStartLiveWithCountdown,
  onMoveToJudging,
  onFinalizeResult,
  onSurrender,
  onOpenResult,
  onAssignJudge,
  onSyncDeliverable,
  onRespondInvite,
  onSendMessage,
  onRetryMessage,
  onReactMessage,
  onDeleteMessage,
  onMuteUser,
  onShare,
  onReport,
  onViewProfile,
}) => {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);

  const [pinnedSlot, setPinnedSlot] = useState<"A" | "B" | null>(null);
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [chatHidden, setChatHidden] = useState(false);
  const [remoteAudioMuted, setRemoteAudioMuted] = useState(false);
  const [judgesDrawerOpen, setJudgesDrawerOpen] = useState(false);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);
  const [sharePickerOpen, setSharePickerOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"end" | "surrender" | null>(null);
  const [desktopTab, setDesktopTab] = useState<"chat" | "judge" | "rules">("chat");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);

  const myComp = mySlot === "A" ? battle.competitorA : battle.competitorB;
  const [stageSummaryInput, setStageSummaryInput] = useState(myComp?.stageSummary || "");
  const [submissionLinkInput, setSubmissionLinkInput] = useState(myComp?.submissionLink || "");
  const [savingWork, setSavingWork] = useState(false);

  const prevMsgLenRef = useRef(comments.length);
  useEffect(() => {
    if (comments.length > prevMsgLenRef.current && !mobileChatOpen) {
      setUnreadChatCount((c) => c + (comments.length - prevMsgLenRef.current));
    }
    prevMsgLenRef.current = comments.length;
  }, [comments.length, mobileChatOpen]);

  useEffect(() => {
    if (mobileChatOpen) setUnreadChatCount(0);
  }, [mobileChatOpen]);

  const streamsHaveSameTracks = (a: MediaStream | null, b: MediaStream | null) => {
    if (a === b) return true;
    if (!a || !b) return false;
    const at = a.getTracks().map((t) => `${t.id}:${t.readyState}`).join(",");
    const bt = b.getTracks().map((t) => `${t.id}:${t.readyState}`).join(",");
    return at === bt;
  };

  const attachLocalStream = useCallback((el: HTMLVideoElement | null, stream: MediaStream | null) => {
    if (!el) return;
    if (!streamsHaveSameTracks(el.srcObject as MediaStream | null, stream)) {
      el.srcObject = stream;
    }
    el.muted = true;
    if (stream) {
      el.play?.().catch(() => {
        // INTENTIONAL: Muted local preview autoplay is best-effort.
      });
    }
  }, []);

  const [remoteTrackRev, setRemoteTrackRev] = useState(0);
  const [decodedSlots, setDecodedSlots] = useState<Record<"A" | "B", boolean>>({ A: false, B: false });

  const markSlotDecoded = useCallback((slot: "A" | "B", el: HTMLVideoElement | null) => {
    if (el && el.videoWidth > 0) {
      setDecodedSlots((prev) => (prev[slot] ? prev : { ...prev, [slot]: true }));
    }
  }, []);

  useEffect(() => {
    if (!localStream || (!isCamOn && !isScreenSharing)) {
      setDecodedSlots((prev) => (prev[mySlot] ? { ...prev, [mySlot]: false } : prev));
    } else if (localVideoRef.current && localVideoRef.current.videoWidth > 0) {
      setDecodedSlots((prev) => (prev[mySlot] ? prev : { ...prev, [mySlot]: true }));
    }
  }, [localStream, isCamOn, isScreenSharing, mySlot]);

  useEffect(() => {
    const partner: "A" | "B" = mySlot === "A" ? "B" : "A";
    const pub = publishers[partner];
    const hasVideo = Boolean(
      remoteStream && remoteStream.getVideoTracks().some((t) => t.readyState === "live" && t.enabled)
    );
    const partnerCamOff = pub ? !pub.camActive && !pub.screenSharing : false;
    if (!hasVideo || partnerCamOff) {
      setDecodedSlots((prev) => (prev[partner] ? { ...prev, [partner]: false } : prev));
    } else if (remoteVideoRef.current && remoteVideoRef.current.videoWidth > 0) {
      setDecodedSlots((prev) => (prev[partner] ? prev : { ...prev, [partner]: true }));
    }
  }, [remoteStream, publishers.A?.camActive, publishers.A?.screenSharing, publishers.B?.camActive, publishers.B?.screenSharing, mySlot]);

  const attachRemoteStream = useCallback(
    (el: HTMLVideoElement | null, stream: MediaStream | null) => {
      if (!el) return;
      if (!streamsHaveSameTracks(el.srcObject as MediaStream | null, stream)) {
        el.srcObject = stream;
      }
      el.muted = remoteAudioMuted;
      if (stream) {
        const p = el.play?.();
        if (p && typeof p.catch === "function") {
          p.catch(() => {
            el.muted = true;
            setRemoteAudioMuted(true);
            el.play?.().catch(() => {
              // INTENTIONAL: Muted fallback autoplay is best-effort.
            });
          });
        }
      }
    },
    [remoteAudioMuted]
  );

  const setLocalVideoEl = useCallback(
    (el: HTMLVideoElement | null) => {
      localVideoRef.current = el;
      attachLocalStream(el, localStream);
    },
    [attachLocalStream, localStream]
  );

  const setRemoteVideoEl = useCallback(
    (el: HTMLVideoElement | null) => {
      remoteVideoRef.current = el;
      attachRemoteStream(el, remoteStream);
    },
    [attachRemoteStream, remoteStream]
  );

  useEffect(() => {
    attachLocalStream(localVideoRef.current, localStream);
  }, [attachLocalStream, localStream, pinnedSlot, mobileChatOpen, isCamOn, isScreenSharing, showStudio]);

  useEffect(() => {
    attachRemoteStream(remoteVideoRef.current, remoteStream);
  }, [
    attachRemoteStream,
    remoteStream,
    remoteTrackRev,
    pinnedSlot,
    mobileChatOpen,
    showStudio,
    publishers.A?.camActive,
    publishers.B?.camActive,
  ]);

  useEffect(() => {
    if (!remoteStream) return;
    const tracks = remoteStream.getTracks();
    const bump = () => {
      setRemoteTrackRev((n) => n + 1);
      attachRemoteStream(remoteVideoRef.current, remoteStream);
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
  }, [remoteStream, attachRemoteStream]);

  useEffect(() => {
    return () => {
      if (localVideoRef.current) localVideoRef.current.srcObject = null;
      if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    };
  }, []);

  useEffect(() => {
    if (isScreenSharing) {
      setPinnedSlot(mySlot);
    } else if (publishers[mySlot === "A" ? "B" : "A"]?.screenSharing) {
      setPinnedSlot(mySlot === "A" ? "B" : "A");
    }
  }, [isScreenSharing, publishers.A?.screenSharing, publishers.B?.screenSharing, mySlot]);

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

  const screenCaps = getBattleScreenShareCapabilities();
  const partnerSlot: "A" | "B" = mySlot === "A" ? "B" : "A";
  const partnerComp = partnerSlot === "A" ? battle.competitorA : battle.competitorB;

  const votesA = battle.audienceVotesA || 0;
  const votesB = battle.audienceVotesB || 0;
  const totalVotes = votesA + votesB;
  const audienceLeadText = useMemo(() => {
    if (totalVotes === 0 || !battle.competitorB) return null;
    if (votesA === votesB) return `Audience tied (${totalVotes})`;
    const leaderName = votesA > votesB ? battle.competitorA.name : battle.competitorB.name;
    const pct = Math.round(((votesA > votesB ? votesA : votesB) / totalVotes) * 100);
    return `Audience lead: ${leaderName} (${pct}%)`;
  }, [totalVotes, votesA, votesB, battle.competitorA.name, battle.competitorB]);

  const handleToggleFullscreen = () => {
    if (!document.fullscreenElement && stageContainerRef.current) {
      stageContainerRef.current.requestFullscreen?.().catch(() => {
        // INTENTIONAL: Fullscreen request may reject outside user gesture or on unsupported WebViews.
      });
      setIsFullscreen(true);
    } else if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {
        // INTENTIONAL: Exiting fullscreen is best-effort.
      });
      setIsFullscreen(false);
    }
  };

  const handleSaveWork = async () => {
    setSavingWork(true);
    try {
      await onSyncDeliverable(stageSummaryInput, submissionLinkInput);
      setMoreSheetOpen(false);
    } finally {
      setSavingWork(false);
    }
  };

  const renderCompetitorTile = (slot: "A" | "B") => {
    const isSelf = slot === mySlot;
    const comp = slot === "A" ? battle.competitorA : battle.competitorB;
    const pub = publishers[slot];
    const metrics = slotMetrics?.[slot];
    const stream = isSelf ? localStream : remoteStream;
    const setVideoRef = isSelf ? setLocalVideoEl : setRemoteVideoEl;

    const videoTracks = stream ? stream.getVideoTracks() : [];
    const hasVideoTrack = videoTracks.some((t) => t.readyState === "live" && t.enabled);
    const camActive = isSelf
      ? isCamOn || isScreenSharing
      : pub
      ? pub.camActive || pub.screenSharing
      : true;
    const micActive = isSelf ? isMicOn : pub ? pub.micActive : comp?.micActive !== false;
    const sharingNow = isSelf ? isScreenSharing : Boolean(pub?.screenSharing || comp?.screenSharing);
    const isPinned = pinnedSlot === slot;
    const showVideo = Boolean(stream && hasVideoTrack && (camActive || sharingNow));
    const hasDecodedFrame = showVideo && decodedSlots[slot];

    return (
      <div
        key={slot}
        className={`relative rounded-2xl bg-[#1B4370] border overflow-hidden flex items-center justify-center transition-all ${
          isPinned
            ? "border-[#A88348] shadow-xl shadow-[#A88348]/15"
            : "border-white/15"
        } ${
          pinnedSlot
            ? isPinned
              ? "flex-1 min-h-0"
              : "h-28 sm:h-36 shrink-0"
            : "flex-1 min-h-0"
        }`}
      >
        <video
          ref={setVideoRef}
          autoPlay
          playsInline
          muted={isSelf ? true : remoteAudioMuted}
          poster={BLACK_POSTER}
          onLoadedMetadata={(e) => {
            if (isSelf) attachLocalStream(e.currentTarget, stream);
            else attachRemoteStream(e.currentTarget, stream);
            markSlotDecoded(slot, e.currentTarget);
          }}
          onLoadedData={(e) => markSlotDecoded(slot, e.currentTarget)}
          onPlaying={(e) => markSlotDecoded(slot, e.currentTarget)}
          onResize={(e) => markSlotDecoded(slot, e.currentTarget)}
          onCanPlay={(e) => {
            if (isSelf) attachLocalStream(e.currentTarget, stream);
            else attachRemoteStream(e.currentTarget, stream);
            markSlotDecoded(slot, e.currentTarget);
          }}
          className={`w-full h-full bg-[#090A0F] transition-opacity duration-200 ${
            sharingNow ? "object-contain" : "object-cover"
          } ${isSelf && !sharingNow ? "scale-x-[-1]" : ""} ${
            showVideo ? "opacity-100" : "opacity-0 pointer-events-none"
          }`}
        />

        {!hasDecodedFrame && (
          <div className="absolute inset-0 z-[2] flex items-center justify-center bg-[#133154]">
            {!comp ? (
              <div className="flex flex-col items-center justify-center text-center p-4">
                <Swords className="w-6 h-6 text-[#E8D5B5] mb-2" />
                <p className="text-[13px] font-bold text-[#E2E8F0]">Open Challenger Slot</p>
                <p className="text-[11px] text-[#7B8A9C] mt-0.5">
                  Waiting for opponent to join
                </p>
              </div>
            ) : isSelf && localMediaError !== "none" && localMediaError !== "camera-denied-audio-only" && !isStageActive ? (
              <div className="flex flex-col items-center justify-center text-center p-4 max-w-xs space-y-2.5">
                <div className="w-11 h-11 rounded-2xl bg-[#B43C3A]/15 border border-[#B43C3A]/35 flex items-center justify-center text-[#EED6D5]">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-[13px] font-bold text-[#E2E8F0]">Camera / Mic Access Needed</p>
                  <p className="text-[11px] text-[#CBD5E1] mt-0.5 leading-snug">
                    {localMediaErrorMsg || "Grant camera and microphone access to go live."}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onRetryMedia(false)}
                    className="min-h-[38px] px-3.5 rounded-xl bg-[#A88348] hover:bg-[#8C6D3A] text-white text-[12px] font-bold cursor-pointer transition"
                  >
                    Enable Camera
                  </button>
                  <button
                    type="button"
                    onClick={() => onRetryMedia(true)}
                    className="min-h-[38px] px-3 rounded-xl bg-white/10 hover:bg-white/15 text-[#E2E8F0] text-[12px] font-semibold cursor-pointer transition"
                  >
                    Audio Only
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center text-center p-4">
                <UserAvatar
                  userId={comp.uid}
                  src={comp.photoUrl}
                  name={comp.name}
                  alt={comp.name}
                  className="w-14 h-14 sm:w-16 sm:h-16 rounded-full object-cover border-2 border-[#E8D5B5]/45 mb-2"
                />
                <p className="text-[13px] font-bold text-[#E2E8F0]">{comp.name}</p>
                <span className="mt-0.5 text-[11px] text-[#7B8A9C] font-medium">
                  {isSelf
                    ? !isCamOn
                      ? "Camera Off · Mic Active"
                      : "Initializing camera..."
                    : remoteStatus === "reconnecting" || remoteStatus === "buffering"
                    ? "Reconnecting opponent stream..."
                    : pub?.publishing
                    ? pub.camActive || remoteStatus === "connecting"
                      ? "Connecting opponent video..."
                      : "Camera Off · Audio Live"
                    : "Waiting for opponent to join stage..."}
                </span>
              </div>
            )}
          </div>
        )}

        {comp && (
          <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5 z-10">
            <button
              type="button"
              onClick={() => setPinnedSlot((prev) => (prev === slot ? null : slot))}
              aria-label={isPinned ? "Unpin Spotlight" : "Spotlight Stream"}
              className={`w-8 h-8 rounded-full backdrop-blur-md flex items-center justify-center cursor-pointer transition ${
                isPinned
                  ? "bg-[#A88348] text-white"
                  : "bg-[#133154]/70 text-[#E2E8F0] hover:bg-[#133154]/90"
              }`}
            >
              <Pin className="w-3.5 h-3.5" />
            </button>
            <span
              className={`w-8 h-8 rounded-full backdrop-blur-md flex items-center justify-center ${
                micActive ? "bg-[#133154]/70 text-[#A3B18A]" : "bg-[#B43C3A]/90 text-white"
              }`}
            >
              {micActive ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
            </span>
          </div>
        )}

        {comp && (
          <div className="absolute inset-x-0 bottom-0 px-3 py-2 bg-gradient-to-t from-[#133154]/90 via-[#133154]/40 to-transparent flex items-center justify-between gap-2 z-10">
            <button
              type="button"
              onClick={() => onViewProfile(comp.uid)}
              className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer"
            >
              <span
                className={`text-[10.5px] font-bold shrink-0 ${
                  slot === "A" ? "text-[#E8D5B5]" : "text-[#A3B18A]"
                }`}
              >
                {slot}
              </span>
              <span className="text-[12px] sm:text-[13px] font-semibold text-[#E2E8F0] truncate">
                {comp.name} {isSelf ? "(You)" : ""}
              </span>
              {sharingNow && (
                <span className="text-[10.5px] font-semibold text-[#E8D5B5] shrink-0">· Screen</span>
              )}
              {metrics && metrics.height >= 720 && (
                <span className="hidden sm:inline text-[10.5px] font-semibold text-[#A3B18A] tabular-nums shrink-0">
                  · {metrics.height >= 1080 ? "1080p" : "720p"}
                </span>
              )}
            </button>
            {totalVotes > 0 && (
              <span className="text-[11px] font-medium text-[#CBD5E1] tabular-nums shrink-0">
                {slot === "A" ? votesA : votesB} votes
              </span>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      ref={stageContainerRef}
      className="fixed inset-0 z-[80] h-[100dvh] w-full bg-[#133154] text-[#E2E8F0] flex flex-col overflow-hidden"
    >
      {/* Minimal Broadcast Header */}
      <header className="px-3 sm:px-5 pt-[max(0.45rem,env(safe-area-inset-top))] pb-2 bg-[#133154]/95 backdrop-blur-md border-b border-white/10 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <button
            type="button"
            onClick={onLeave}
            aria-label="Leave Stage"
            className="w-9 h-9 rounded-full hover:bg-white/10 flex items-center justify-center cursor-pointer shrink-0 transition"
          >
            <ArrowLeft className="w-4.5 h-4.5" />
          </button>

          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px]">
              {battle.status === "live" && isStageActive ? (
                <span className="inline-flex items-center gap-1 text-rose-400 font-bold uppercase tracking-wider shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
                  Live
                </span>
              ) : (
                <span className="font-semibold uppercase tracking-wide text-[#CBD5E1] shrink-0">
                  {battle.status === "live" ? "Connecting" : battle.status.replace("_", " ")}
                </span>
              )}
              <span className="hidden sm:inline text-[#7B8A9C]">·</span>
              <span className="hidden sm:inline text-[#7B8A9C] truncate">
                R{roundState.index}/{roundState.total} · {battle.customSkill}
              </span>
            </div>
            <h1 className="font-display text-[14px] sm:text-[15px] font-semibold truncate leading-tight">
              {battle.title}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <div
            className={`flex items-center gap-1.5 tabular-nums text-[12px] sm:text-[13px] font-semibold ${
              isOvertime
                ? "text-[#E2E8F0]"
                : secondsRemaining > 0 && secondsRemaining <= 60 && battle.status === "live"
                ? "text-rose-400"
                : "text-[#E2E8F0]"
            }`}
          >
            <Clock className="w-3.5 h-3.5 text-[#CBD5E1] shrink-0" />
            <span>{timerDisplay}</span>
          </div>

          <div className="flex items-center gap-1 text-[12px] font-medium tabular-nums text-[#CBD5E1]">
            <Eye className="w-3.5 h-3.5 text-[#7B8A9C]" />
            <span>{viewerCount}</span>
          </div>

          <button
            type="button"
            onClick={() => setJudgesDrawerOpen(true)}
            className="h-9 px-2.5 rounded-full hover:bg-white/10 text-[#E8D5B5] text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer shrink-0 transition"
          >
            <Scale className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Judges</span>
            <span className="tabular-nums text-[#E2E8F0]">{battle.judges?.length || 0}</span>
          </button>

          {/* Hide / Show Chat Toggle */}
          <button
            type="button"
            onClick={() => {
              setChatHidden((v) => !v);
              setMobileChatOpen(false);
            }}
            aria-label={chatHidden ? "Show Live Chat" : "Hide Live Chat"}
            title={chatHidden ? "Show Live Chat" : "Hide Live Chat"}
            className={`w-9 h-9 rounded-full flex items-center justify-center cursor-pointer transition ${
              chatHidden
                ? "bg-[#A88348] text-white"
                : "hover:bg-white/10 text-[#E2E8F0]"
            }`}
          >
            {chatHidden ? (
              <MessageSquareOff className="w-4 h-4" />
            ) : (
              <MessageSquare className="w-4 h-4" />
            )}
          </button>

          <div
            title={wsConnected ? `Signal: ${networkQuality}` : "Connecting realtime room..."}
            className="hidden sm:flex w-8 h-8 items-center justify-center"
          >
            {wsConnected ? (
              <Wifi
                className={`w-4 h-4 ${
                  networkQuality === "excellent"
                    ? "text-[#A3B18A]"
                    : networkQuality === "poor"
                    ? "text-rose-400"
                    : "text-[#CBD5E1]"
                }`}
              />
            ) : (
              <WifiOff className="w-4 h-4 text-[#7B8A9C] animate-pulse" />
            )}
          </div>

          <button
            type="button"
            onClick={handleToggleFullscreen}
            aria-label="Fullscreen Stage"
            className="hidden sm:flex w-9 h-9 rounded-full hover:bg-white/10 items-center justify-center cursor-pointer text-[#CBD5E1] transition"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Autoplay Remote Audio Unblock Banner */}
      {remoteAudioMuted && remoteStream && (
        <button
          type="button"
          onClick={() => {
            setRemoteAudioMuted(false);
            if (remoteVideoRef.current) {
              remoteVideoRef.current.muted = false;
              remoteVideoRef.current.play?.().catch(() => {
                // INTENTIONAL: Unmuted remote video playback requires prior user interaction on strict WebViews.
              });
            }
          }}
          className="mx-3 mt-2 px-3 py-1.5 rounded-xl bg-[#A88348] hover:bg-[#8C6D3A] text-white text-[12px] font-bold flex items-center justify-center gap-1.5 cursor-pointer shrink-0 transition"
        >
          <VolumeX className="w-4 h-4" />
          <span>Opponent audio muted by browser — Tap to hear competitor</span>
        </button>
      )}

      {/* Pending Invite Banner */}
      {battle.status === "pending_invite" && isOpponent && (
        <div className="mx-3 mt-2 p-3 rounded-2xl bg-[#1B4370] border border-white/15 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="text-[12px]">
            <strong className="text-[#E8D5B5]">{battle.creatorName}</strong> invited you to this
            battle ({battle.durationMinutes}m).
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => onRespondInvite(true)}
              className="min-h-[38px] px-3.5 rounded-xl bg-[#1B4370] hover:bg-[#133154] text-white text-[12px] font-bold cursor-pointer transition"
            >
              Accept
            </button>
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => onRespondInvite(false)}
              className="min-h-[38px] px-3.5 rounded-xl bg-white/10 hover:bg-white/15 text-[#E2E8F0] text-[12px] font-semibold cursor-pointer transition"
            >
              Decline
            </button>
          </div>
        </div>
      )}

      {/* Main Stage Workspace */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden relative">
        <div className="flex-1 min-h-0 flex flex-col p-1.5 sm:p-2.5 gap-2 relative">
          {showStudio && (
            <div className="relative flex-1 min-h-0 rounded-2xl overflow-hidden border border-white/25">
              <LiveScreenShareStudio
                onStreamReady={onStudioStreamReady}
                onStopSharing={() => {
                  onStopScreenShare();
                  onToggleStudio(false);
                }}
                partnerName={partnerComp?.name || "Arena"}
                skillName={battle.customSkill}
              />
            </div>
          )}

          {!showStudio && (
            <div
              className={`flex-1 min-h-0 flex flex-col ${
                pinnedSlot ? "" : "sm:grid sm:grid-cols-2"
              } gap-1.5 sm:gap-2.5`}
            >
              {pinnedSlot ? (
                <>
                  {renderCompetitorTile(pinnedSlot)}
                  {renderCompetitorTile(pinnedSlot === "A" ? "B" : "A")}
                </>
              ) : (
                <>
                  {renderCompetitorTile("A")}
                  {renderCompetitorTile("B")}
                </>
              )}
            </div>
          )}

          {/* Floating Cheers */}
          {applauseBursts.length > 0 && (
            <div className="pointer-events-none absolute right-4 bottom-4 z-20 flex flex-col items-end gap-1">
              {applauseBursts.slice(-3).map((b, idx) => (
                <span
                  key={`${b.uid}_${b.atMs}_${idx}`}
                  className="px-2.5 py-0.5 rounded-full bg-black/55 backdrop-blur-sm text-[13px] animate-bounce"
                >
                  {b.emoji}
                </span>
              ))}
            </div>
          )}

          {/* Mobile Live Chat Ticker (Respects Hide Chat!) */}
          {!chatHidden &&
            !mobileChatOpen &&
            !showStudio &&
            comments.filter((c) => !c.deleted).length > 0 && (
              <button
                type="button"
                onClick={() => setMobileChatOpen(true)}
                className="lg:hidden absolute left-3 bottom-3 z-20 max-w-[75%] text-left space-y-1 cursor-pointer"
              >
                {comments
                  .filter((c) => !c.deleted)
                  .slice(-2)
                  .map((m) => (
                    <div
                      key={m.id}
                      className="px-2.5 py-1 rounded-xl bg-[#133154]/80 backdrop-blur-md text-[11px] text-[#E2E8F0] truncate"
                    >
                      <strong className="text-[#E8D5B5] mr-1">{m.authorName}:</strong>
                      <span>{m.text}</span>
                    </div>
                  ))}
              </button>
            )}

          {countdownSecs > 0 && (
            <div className="absolute inset-0 z-30 bg-[#133154]/75 backdrop-blur-sm flex flex-col items-center justify-center pointer-events-none">
              <div className="text-[12px] font-bold uppercase tracking-[0.25em] text-[#E8D5B5] mb-2">
                Battle Starting
              </div>
              <div className="w-24 h-24 rounded-full bg-[#A88348] text-white flex items-center justify-center text-[44px] font-bold shadow-2xl animate-bounce">
                {countdownSecs}
              </div>
            </div>
          )}

          {/* Mobile Slide-up Live Chat Drawer */}
          {mobileChatOpen && !chatHidden && (
            <div className="lg:hidden h-[46dvh] min-h-[240px] rounded-2xl border border-white/15 overflow-hidden flex flex-col shrink-0 shadow-2xl">
              <div className="px-3 py-2 bg-[#1B4370] border-b border-white/10 flex items-center justify-between">
                <span className="text-[12px] font-bold text-[#E8D5B5]">Live Arena Chat</span>
                <button
                  type="button"
                  onClick={() => setMobileChatOpen(false)}
                  className="w-7 h-7 rounded-lg bg-white/10 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <BattleChatPanel
                compactHeader
                messages={comments}
                currentUserId={currentUserId}
                isModerator={isCreator || isOpponent || isAdmin}
                mutedUntilMs={mutedUntilMs}
                wsConnected={wsConnected}
                onSendMessage={onSendMessage}
                onRetryMessage={onRetryMessage}
                onReactMessage={onReactMessage}
                onDeleteMessage={onDeleteMessage}
                onMuteUser={onMuteUser}
              />
            </div>
          )}
        </div>

        {/* Desktop Right Sidebar — Clean Underlined Tabs */}
        {!chatHidden && (
          <aside className="hidden lg:flex w-[348px] bg-[#133154] border-l border-white/10 flex-col shrink-0 min-h-0">
            <div className="px-4 pt-3 border-b border-white/10 flex items-center gap-6 shrink-0">
              {[
                { id: "chat" as const, label: "Live Chat" },
                {
                  id: "judge" as const,
                  label: scores.length > 0 ? `Scores (${scores.length})` : "Scorecard",
                },
                { id: "rules" as const, label: "Brief" },
              ].map((t) => {
                const active = desktopTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setDesktopTab(t.id)}
                    className={`pb-2.5 text-[12px] cursor-pointer border-b-2 transition whitespace-nowrap ${
                      active
                        ? "border-[#A88348] text-[#E2E8F0] font-bold"
                        : "border-transparent text-[#7B8A9C] hover:text-[#E2E8F0] font-medium"
                    }`}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>

            {desktopTab === "chat" && (
              <BattleChatPanel
                compactHeader
                messages={comments}
                currentUserId={currentUserId}
                isModerator={isCreator || isOpponent || isAdmin}
                mutedUntilMs={mutedUntilMs}
                wsConnected={wsConnected}
                onSendMessage={onSendMessage}
                onRetryMessage={onRetryMessage}
                onReactMessage={onReactMessage}
                onDeleteMessage={onDeleteMessage}
                onMuteUser={onMuteUser}
              />
            )}

            {desktopTab === "judge" && (
              <JudgeScorecardPanel
                battle={battle}
                scores={scores}
                currentUserId={currentUserId}
                canScoreAsJudge={false}
                onSubmitScore={async () => {}}
              />
            )}

            {desktopTab === "rules" && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-[12px]">
                <p className="text-[#CBD5E1] leading-relaxed">{battle.description}</p>
                <div className="space-y-1.5">
                  <div className="text-[11px] font-bold text-[#E8D5B5] uppercase">Rules</div>
                  {battle.rules.map((r, i) => (
                    <div key={i} className="p-2.5 rounded-lg bg-[#1B4370] border border-white/10 text-[#E2E8F0]">
                      {i + 1}. {r}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Unified Sleek Bottom Stage Dock (Media Controls + Clean Contextual Match Actions) */}
      <footer className="px-3 sm:px-5 pt-2 pb-[max(0.65rem,env(safe-area-inset-bottom))] bg-[#133154]/95 backdrop-blur-md border-t border-white/10 shrink-0">
        <div className="max-w-4xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2.5">
          {/* Media Controls Row */}
          <div className="w-full sm:w-auto flex items-center justify-around sm:justify-start gap-2 sm:gap-3">
            <button
              type="button"
              onClick={onToggleMic}
              className="flex flex-col items-center gap-0.5 cursor-pointer group"
            >
              <span
                className={`w-11 h-11 rounded-full flex items-center justify-center transition ${
                  isMicOn
                    ? "bg-white/10 text-white group-hover:bg-white/15"
                    : "bg-rose-600 text-white"
                }`}
              >
                {isMicOn ? <Mic className="w-5 h-5" /> : <MicOff className="w-5 h-5" />}
              </span>
              <span className="text-[10.5px] font-medium text-neutral-400">
                {isMicOn ? "Mic" : "Muted"}
              </span>
            </button>

            <button
              type="button"
              onClick={onToggleCam}
              className="flex flex-col items-center gap-0.5 cursor-pointer group"
            >
              <span
                className={`w-11 h-11 rounded-full flex items-center justify-center transition ${
                  isCamOn
                    ? "bg-white/10 text-white group-hover:bg-white/15"
                    : "bg-rose-600 text-white"
                }`}
              >
                {isCamOn ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
              </span>
              <span className="text-[10.5px] font-medium text-neutral-400">
                {isCamOn ? "Cam" : "Cam Off"}
              </span>
            </button>

            <button
              type="button"
              onClick={onFlipCam}
              className="flex flex-col items-center gap-0.5 cursor-pointer group"
            >
              <span className="w-11 h-11 rounded-full bg-white/10 group-hover:bg-white/15 text-white flex items-center justify-center transition">
                <RefreshCw className="w-5 h-5" />
              </span>
              <span className="text-[10.5px] font-medium text-neutral-400">Flip</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (isScreenSharing || showStudio) {
                  onStopScreenShare();
                  onToggleStudio(false);
                } else {
                  setSharePickerOpen(true);
                }
              }}
              className="flex flex-col items-center gap-0.5 cursor-pointer group"
            >
              <span
                className={`w-11 h-11 rounded-full flex items-center justify-center transition ${
                  isScreenSharing || showStudio
                    ? "bg-[#A88348] text-white"
                    : "bg-white/10 text-white group-hover:bg-white/15"
                }`}
              >
                {isScreenSharing || showStudio ? (
                  <MonitorOff className="w-5 h-5" />
                ) : (
                  <MonitorUp className="w-5 h-5" />
                )}
              </span>
              <span className="text-[10.5px] font-medium text-[#7B8A9C]">
                {isScreenSharing || showStudio ? "Stop" : "Share"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (chatHidden) {
                  setChatHidden(false);
                  setMobileChatOpen(true);
                } else {
                  setMobileChatOpen((v) => !v);
                }
              }}
              className="lg:hidden flex flex-col items-center gap-0.5 cursor-pointer relative"
            >
              <span
                className={`w-11 h-11 rounded-full flex items-center justify-center transition ${
                  mobileChatOpen && !chatHidden
                    ? "bg-[#A88348] text-white"
                    : "bg-white/10 text-white"
                }`}
              >
                <MessageSquare className="w-5 h-5" />
              </span>
              {unreadChatCount > 0 && (!mobileChatOpen || chatHidden) && (
                <span className="absolute -top-0.5 right-0 min-w-[17px] h-[17px] px-1 rounded-full bg-[#B43C3A] text-white text-[10.5px] font-bold flex items-center justify-center">
                  {unreadChatCount > 9 ? "9+" : unreadChatCount}
                </span>
              )}
              <span className="text-[10.5px] font-medium text-[#7B8A9C]">Chat</span>
            </button>

            <button
              type="button"
              onClick={() => setMoreSheetOpen(true)}
              className="flex flex-col items-center gap-0.5 cursor-pointer"
            >
              <span className="w-11 h-11 rounded-full bg-white/10 hover:bg-white/15 text-white flex items-center justify-center transition">
                <MoreHorizontal className="w-5 h-5" />
              </span>
              <span className="text-[10.5px] font-medium text-[#7B8A9C]">More</span>
            </button>
          </div>

          {/* Match Lifecycle Controls */}
          {(battle.status === "upcoming" ||
            battle.status === "live" ||
            battle.status === "judging" ||
            audienceLeadText) && (
            <div className="w-full sm:w-auto flex items-center justify-between sm:justify-end gap-2 pt-1 sm:pt-0 border-t border-white/10 sm:border-t-0">
              {audienceLeadText && (
                <span className="text-[11px] text-[#CBD5E1] inline-flex items-center gap-1 truncate mr-1">
                  <BarChart3 className="w-3.5 h-3.5 text-[#E8D5B5] shrink-0" />
                  <span className="truncate">{audienceLeadText}</span>
                </span>
              )}

              {battle.status === "upcoming" && !battle.opponentId && (
                <span className="text-[11px] text-[#7B8A9C]">Waiting for challenger…</span>
              )}

              {battle.status === "upcoming" && battle.opponentId && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={onStartLiveWithCountdown}
                  className="flex-1 sm:flex-initial min-h-[40px] px-4 rounded-full bg-[#A88348] hover:bg-[#8C6D3A] text-white text-[12px] font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Go Live</span>
                </button>
              )}

              {battle.status === "live" && battle.opponentId && (
                <div className="w-full sm:w-auto flex items-center gap-2">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setConfirmAction("end")}
                    className="flex-1 sm:flex-initial min-h-[40px] px-4 rounded-full bg-white/12 hover:bg-white/20 text-[#E2E8F0] text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                  >
                    <Square className="w-3 h-3 fill-current text-[#CBD5E1]" />
                    <span>End Battle</span>
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setConfirmAction("surrender")}
                    className="flex-1 sm:flex-initial min-h-[40px] px-4 rounded-full bg-[#B43C3A]/20 hover:bg-[#B43C3A]/35 text-[#EED6D5] text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                  >
                    <ShieldOff className="w-3.5 h-3.5" />
                    <span>Surrender</span>
                  </button>
                </div>
              )}

              {battle.status === "judging" && (
                <div className="w-full sm:w-auto flex items-center gap-2">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={onFinalizeResult}
                    className="flex-1 sm:flex-initial min-h-[40px] px-4 rounded-full bg-[#1B4370] hover:bg-[#133154] text-white text-[12px] font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
                  >
                    <Trophy className="w-3.5 h-3.5" />
                    <span>Finalize</span>
                  </button>
                  {battle.opponentId && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => setConfirmAction("surrender")}
                      className="flex-1 sm:flex-initial min-h-[40px] px-4 rounded-full bg-[#B43C3A]/20 hover:bg-[#B43C3A]/35 text-[#EED6D5] text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                    >
                      <ShieldOff className="w-3.5 h-3.5" />
                      <span>Surrender</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </footer>

      {/* Confirmation Modal for End Battle / Surrender */}
      {confirmAction && (
        <div
          onClick={() => setConfirmAction(null)}
          className="fixed inset-0 z-[98] bg-[#133154]/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-sm rounded-t-[24px] sm:rounded-[24px] bg-[#1B4370] border border-white/15 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4"
          >
            <div className="space-y-1.5">
              <h3 className="font-display text-[16px] font-bold text-[#E2E8F0]">
                {confirmAction === "surrender" ? "Surrender This Battle?" : "End Live Battle Round?"}
              </h3>
              <p className="text-[13px] text-[#CBD5E1] leading-relaxed">
                {confirmAction === "surrender"
                  ? `If you surrender now, ${
                      partnerComp?.name || "your opponent"
                    } will be declared the immediate winner and receive winner Battle XP.`
                  : "Ending the round moves this match to official Judging & Result finalization."}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="flex-1 min-h-[42px] rounded-xl bg-white/10 hover:bg-white/15 text-[#E2E8F0] text-[13px] font-semibold cursor-pointer transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => {
                  const act = confirmAction;
                  setConfirmAction(null);
                  if (act === "surrender") onSurrender();
                  else onMoveToJudging();
                }}
                className={`flex-1 min-h-[42px] rounded-xl text-[13px] font-bold cursor-pointer transition ${
                  confirmAction === "surrender"
                    ? "bg-[#B43C3A] hover:bg-[#96302E] text-white"
                    : "bg-[#A88348] hover:bg-[#8C6D3A] text-white"
                }`}
              >
                {confirmAction === "surrender" ? "Confirm Surrender" : "End Round"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Share Mode Picker Sheet */}
      {sharePickerOpen && (
        <div
          onClick={() => setSharePickerOpen(false)}
          className="fixed inset-0 z-[95] bg-[#133154]/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md rounded-t-[24px] sm:rounded-[24px] bg-[#1B4370] border border-white/15 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-[16px] font-bold text-[#E2E8F0]">Share on Live Stage</h3>
              <button
                type="button"
                onClick={() => setSharePickerOpen(false)}
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/15 flex items-center justify-center cursor-pointer transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {screenCaps.supportsDeviceCapture ? (
              <button
                type="button"
                onClick={() => {
                  setSharePickerOpen(false);
                  onStartDeviceScreenShare();
                }}
                className="w-full p-3.5 rounded-2xl bg-[#133154] hover:bg-[#253347] border border-white/10 flex items-center gap-3 text-left cursor-pointer transition"
              >
                <div className="w-10 h-10 rounded-xl bg-[#1B4370]/25 text-[#A3B18A] flex items-center justify-center shrink-0">
                  <MonitorUp className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-[14px] font-bold text-[#E2E8F0]">
                    {screenCaps.isAndroidNative
                      ? "Share Full Android Screen"
                      : "Share Screen / Window"}
                  </div>
                  <div className="text-[11px] text-[#7B8A9C]">
                    Broadcasts live HD screen feed to opponent and audience
                  </div>
                </div>
              </button>
            ) : (
              <div className="p-3 rounded-xl bg-white/10 border border-white/15 text-[12px] text-[#CBD5E1]">
                Mobile browsers restrict OS screen capture. Use the Interactive Studio below to
                present code, whiteboard drawings, notes, or slides live.
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                setSharePickerOpen(false);
                onToggleStudio(true);
              }}
              className="w-full p-3.5 rounded-2xl bg-[#133154] hover:bg-[#253347] border border-white/10 flex items-center gap-3 text-left cursor-pointer transition"
            >
              <div className="w-10 h-10 rounded-xl bg-[#A88348]/20 text-[#E8D5B5] flex items-center justify-center shrink-0">
                <PenTool className="w-5 h-5" />
              </div>
              <div>
                <div className="text-[14px] font-bold text-[#E2E8F0]">
                  Interactive Whiteboard & Code Studio
                </div>
                <div className="text-[11px] text-[#7B8A9C]">
                  Draw diagrams, present code, or share slides live
                </div>
              </div>
            </button>
          </div>
        </div>
      )}

      {/* Stage More Bottom Sheet */}
      {moreSheetOpen && (
        <div
          onClick={() => setMoreSheetOpen(false)}
          className="fixed inset-0 z-[95] bg-[#133154]/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg max-h-[85dvh] rounded-t-[24px] sm:rounded-[24px] bg-[#1B4370] border border-white/15 flex flex-col overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-white/10 flex items-center justify-between">
              <h3 className="font-display text-[15px] font-bold text-[#E2E8F0]">Stage Tools & Battle Actions</h3>
              <button
                type="button"
                onClick={() => setMoreSheetOpen(false)}
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/15 flex items-center justify-center cursor-pointer transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4">
              <div className="space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[#7B8A9C]">
                  Match Controls
                </div>
                <div className="flex flex-wrap gap-2">
                  {battle.status === "upcoming" && battle.opponentId && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => {
                        setMoreSheetOpen(false);
                        onStartLiveWithCountdown();
                      }}
                      className="min-h-[42px] px-4 rounded-xl bg-[#A88348] hover:bg-[#8C6D3A] text-white text-[12px] font-bold flex items-center gap-1.5 cursor-pointer transition"
                    >
                      <Play className="w-4 h-4" />
                      <span>Go LIVE Now</span>
                    </button>
                  )}

                  {battle.status === "live" && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => {
                        setMoreSheetOpen(false);
                        setConfirmAction("end");
                      }}
                      className="min-h-[42px] px-4 rounded-xl bg-[#A88348] hover:bg-[#8C6D3A] text-white text-[12px] font-bold cursor-pointer transition"
                    >
                      End Battle & Move to Judging
                    </button>
                  )}

                  {(battle.status === "live" || battle.status === "judging") && battle.opponentId && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => {
                        setMoreSheetOpen(false);
                        setConfirmAction("surrender");
                      }}
                      className="min-h-[42px] px-4 rounded-xl bg-[#B43C3A]/20 border border-[#B43C3A]/45 text-[#EED6D5] text-[12px] font-bold flex items-center gap-1.5 cursor-pointer transition"
                    >
                      <ShieldOff className="w-4 h-4" />
                      <span>Surrender Match</span>
                    </button>
                  )}

                  {(battle.status === "judging" ||
                    (battle.status === "live" && battle.judgingMethod === "automatic")) && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => {
                        setMoreSheetOpen(false);
                        onFinalizeResult();
                      }}
                      className="min-h-[42px] px-4 rounded-xl bg-[#1B4370] hover:bg-[#133154] text-white text-[12px] font-bold flex items-center gap-1.5 cursor-pointer transition"
                    >
                      <Trophy className="w-4 h-4" />
                      <span>Finalize & Award XP</span>
                    </button>
                  )}

                  {result && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreSheetOpen(false);
                        onOpenResult();
                      }}
                      className="min-h-[42px] px-4 rounded-xl bg-[#A88348] hover:bg-[#8C6D3A] text-white text-[12px] font-bold flex items-center gap-1.5 cursor-pointer transition"
                    >
                      <Trophy className="w-4 h-4" />
                      <span>View Official Result</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="p-3.5 rounded-2xl bg-[#133154] border border-white/10 space-y-2.5">
                <div className="text-[12px] font-bold text-[#E8D5B5] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#E8D5B5]" />
                  <span>Live Stage Submission & Notes</span>
                </div>
                <input
                  type="text"
                  value={stageSummaryInput}
                  onChange={(e) => setStageSummaryInput(e.target.value)}
                  placeholder="Describe your live work or progress..."
                  className="w-full min-h-[42px] px-3 rounded-xl bg-[#1B4370] border border-white/15 text-[13px] text-[#E2E8F0] placeholder:text-[#7B8A9C] focus:outline-none focus:border-[#A88348]"
                />
                <input
                  type="url"
                  value={submissionLinkInput}
                  onChange={(e) => setSubmissionLinkInput(e.target.value)}
                  placeholder="Demo / GitHub / Figma URL (optional)"
                  className="w-full min-h-[42px] px-3 rounded-xl bg-[#1B4370] border border-white/15 text-[13px] text-[#E2E8F0] placeholder:text-[#7B8A9C] focus:outline-none focus:border-[#A88348]"
                />
                <button
                  type="button"
                  disabled={savingWork}
                  onClick={handleSaveWork}
                  className="min-h-[40px] px-4 rounded-xl bg-[#A88348] hover:bg-[#8C6D3A] text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer transition"
                >
                  <Check className="w-3.5 h-3.5 text-[#E2E8F0]" />
                  <span>{savingWork ? "Syncing..." : "Publish to Audience & Judges"}</span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMoreSheetOpen(false);
                    onShare();
                  }}
                  className="flex-1 min-h-[42px] rounded-xl bg-white/10 hover:bg-white/15 text-[#E2E8F0] text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  <Share2 className="w-4 h-4 text-[#E8D5B5]" />
                  <span>Share Battle</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreSheetOpen(false);
                    onReport();
                  }}
                  className="flex-1 min-h-[42px] rounded-xl bg-[#B43C3A]/20 hover:bg-[#B43C3A]/30 text-[#EED6D5] text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  <Flag className="w-4 h-4" />
                  <span>Report Issue</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Judges Drawer */}
      <BattleJudgesDrawer
        isOpen={judgesDrawerOpen}
        onClose={() => setJudgesDrawerOpen(false)}
        battle={battle}
        scores={scores}
        currentUserId={currentUserId}
        isCreator={isCreator}
        isCompetitor
        isAssignedJudge={false}
        isAdmin={isAdmin}
        canScoreAsJudge={false}
        actionBusy={actionBusy}
        onAssignJudge={onAssignJudge}
        onFinalizeResult={onFinalizeResult}
        onViewProfile={onViewProfile}
      />
    </div>
  );
};
