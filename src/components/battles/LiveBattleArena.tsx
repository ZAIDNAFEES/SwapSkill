import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, X } from "lucide-react";
import {
  doc,
  getDoc,
  increment,
  writeBatch,
} from "firebase/firestore";
import { auth, db } from "../../firebase";
import { formatFriendlyApiError, getApiUrl } from "../../utils/apiConfig";
import { logWarn } from "../../utils/logger";
import {
  Battle,
  BattleAudiencePollState,
  BattleComment,
  BattleCommentReplyRef,
  BattleJudge,
  BattleNetworkQuality,
  BattleReport,
  BattleResult,
  BattleRoundState,
  BattleScore,
  BattleVote,
  DEFAULT_BATTLE_CATEGORIES,
} from "../../types/battle";
import {
  BattleUserActor,
  assignJudgeToBattle,
  castBattleVote,
  finalizeBattleResult,
  getUserBattleVote,
  joinOpenBattle,
  moveBattleToJudging,
  respondToBattleInvite,
  startBattleLive,
  submitBattleReport,
  submitJudgeScore,
  subscribeToBattleArena,
  surrenderBattle,
  updateCompetitorArenaState,
} from "../../services/battleService";
import { isVerificationAdminEmail } from "../../utils/verificationAdmin";
import { useBackHandler } from "../../utils/navigationManager";
import { BattleResultModal } from "./BattleResultModal";
import { CompetitorStageView } from "./CompetitorStageView";
import { AudienceViewerView } from "./AudienceViewerView";
import { JudgeApplicationModal } from "./JudgeApplicationModal";
import {
  ApplauseBurstEvent,
  BattleRealtimeClient,
  RoomPublishersState,
  RoomRole,
  SfuProducerSummary,
} from "../../services/battles/battleRealtimeClient";
import {
  BattleMediaController,
  createBattleMediaController,
  LocalMediaErrorCode,
  SlotVideoMetrics,
  StreamQualitySetting,
  ViewerStreamStatus,
} from "../../services/battles/battleMediaAdapter";
import {
  ActiveScreenShareSession,
  ScreenCaptureUnavailableError,
  startBattleDeviceScreenShare,
} from "../../services/battles/battleScreenShare";

interface LiveBattleArenaProps {
  battleId: string;
  initialBattle?: Battle;
  currentUser: BattleUserActor;
  onClose: () => void;
  onViewProfile: (uid: string) => void;
  onOpenLeaderboard?: () => void;
}

const REPORT_REASONS: Array<{ id: BattleReport["reason"]; label: string }> = [
  { id: "misconduct", label: "Unsportsmanlike Conduct" },
  { id: "cheating", label: "Cheating / Pre-recorded Content" },
  { id: "scoring_dispute", label: "Scoring / Judging Dispute" },
  { id: "inappropriate_content", label: "Inappropriate Content" },
  { id: "spam", label: "Spam or Abuse" },
];

export const LiveBattleArena: React.FC<LiveBattleArenaProps> = ({
  battleId,
  initialBattle,
  currentUser,
  onClose,
  onViewProfile,
  onOpenLeaderboard,
}) => {
  const [battle, setBattle] = useState<Battle | null>(initialBattle || null);
  const [firestoreComments, setFirestoreComments] = useState<BattleComment[]>([]);
  const [wsComments, setWsComments] = useState<BattleComment[]>([]);
  const [scores, setScores] = useState<BattleScore[]>([]);
  const [result, setResult] = useState<BattleResult | null>(null);
  const [myVote, setMyVote] = useState<BattleVote | null>(null);

  const wsClientRef = useRef<BattleRealtimeClient | null>(null);
  const mediaCtrlRef = useRef<BattleMediaController | null>(null);
  const activeScreenShareRef = useRef<ActiveScreenShareSession | null>(null);
  const wsCommentsRef = useRef<BattleComment[]>([]);
  const latestPublishersRef = useRef<RoomPublishersState>({ A: null, B: null });
  const latestSfuProducersRef = useRef<SfuProducerSummary[]>([]);
  const latestIsReconnectRef = useRef<boolean>(false);
  const pendingRtcEventsRef = useRef<Array<(ctrl: BattleMediaController) => void>>([]);

  const [wsConnected, setWsConnected] = useState(false);
  const [viewerCount, setViewerCount] = useState<number>(initialBattle?.viewerCount || 1);
  const [publishers, setPublishers] = useState<RoomPublishersState>({ A: null, B: null });
  const [roundState, setRoundState] = useState<BattleRoundState>({
    index: 1,
    total: 1,
    title: "Main Arena Round",
  });
  const [audiencePoll, setAudiencePoll] = useState<BattleAudiencePollState>({ active: false });
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState<number>(0);
  const [countdownSecs, setCountdownSecs] = useState<number>(0);
  const [mutedUntilMs, setMutedUntilMs] = useState<number>(0);
  const [applauseBursts, setApplauseBursts] = useState<ApplauseBurstEvent[]>([]);

  // Media Streams & Telemetry
  const [sfuMode, setSfuMode] = useState<"mediasoup_sfu" | "ws_webrtc_relay">("ws_webrtc_relay");
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [slotStreams, setSlotStreams] = useState<Record<"A" | "B", MediaStream | null>>({
    A: null,
    B: null,
  });
  const [slotStatuses, setSlotStatuses] = useState<Record<"A" | "B", ViewerStreamStatus>>({
    A: "offline",
    B: "offline",
  });
  const [slotMetrics, setSlotMetrics] = useState<Record<"A" | "B", SlotVideoMetrics | null>>({
    A: null,
    B: null,
  });
  const [localMediaError, setLocalMediaError] = useState<LocalMediaErrorCode>("none");
  const [localMediaErrorMsg, setLocalMediaErrorMsg] = useState<string | null>(null);
  const [isStageActive, setIsStageActive] = useState(false);
  const [isMicOn, setIsMicOn] = useState(true);
  const [isCamOn, setIsCamOn] = useState(true);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [showStudio, setShowStudio] = useState(false);
  const [networkQuality, setNetworkQuality] = useState<BattleNetworkQuality>("unknown");
  const [viewerQuality, setViewerQuality] = useState<StreamQualitySetting>("auto");

  const [secondsRemaining, setSecondsRemaining] = useState<number>(
    (initialBattle?.durationMinutes || 15) * 60
  );
  const [overtimeSeconds, setOvertimeSeconds] = useState<number>(0);

  // Modals & UI
  const [showReportModal, setShowReportModal] = useState(false);
  const [showJudgeAppModal, setShowJudgeAppModal] = useState(false);
  const [reportReason, setReportReason] = useState<BattleReport["reason"]>("misconduct");
  const [reportDetails, setReportDetails] = useState("");
  const [submittingReport, setSubmittingReport] = useState(false);
  const [showResultModal, setShowResultModal] = useState(false);
  const [followedUids, setFollowedUids] = useState<Record<string, boolean>>({});
  const [actionBusy, setActionBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "err" } | null>(null);

  useEffect(() => {
    wsCommentsRef.current = wsComments;
  }, [wsComments]);

  const showToast = useCallback((text: string, tone: "ok" | "err" = "ok") => {
    setToast({ text, tone });
    setTimeout(() => setToast(null), 3000);
  }, []);

  useBackHandler(true, () => {
    if (showJudgeAppModal) {
      setShowJudgeAppModal(false);
      return;
    }
    if (showReportModal) {
      setShowReportModal(false);
      return;
    }
    if (showResultModal) {
      setShowResultModal(false);
      return;
    }
    onClose();
  });

  // Subscribe to battle document, scores, and result in Firestore
  useEffect(() => {
    const unsub = subscribeToBattleArena(battleId, {
      onBattle: (b) => {
        if (b) setBattle(b);
      },
      onComments: setFirestoreComments,
      onScores: setScores,
      onResult: (res) => {
        setResult(res);
        if (res) setShowResultModal(true);
      },
    });

    getUserBattleVote(battleId, currentUser.uid)
      .then(setMyVote)
      .catch((err) => {
        logWarn("battle.vote.read", err);
      });

    // Hydrate recent room messages over HTTP right away as safety net
    void (async () => {
      try {
        const token = await auth.currentUser?.getIdToken().catch(() => "");
        if (!token) return;
        const res = await fetch(getApiUrl(`/api/battles/${encodeURIComponent(battleId)}/messages`), {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data?.messages) && data.messages.length > 0) {
            setWsComments((prev) => {
              const map = new Map<string, BattleComment>();
              for (const m of data.messages) map.set(m.id, { ...m, deliveryStatus: "sent" });
              for (const m of prev) map.set(m.id, m);
              return Array.from(map.values());
            });
          }
        }
      } catch (err) {
        logWarn("battle.messages.hydrate", err);
      }
    })();

    return () => {
      unsub();
    };
  }, [battleId, currentUser.uid]);

  // Derived Role
  const isCreator = battle?.creatorId === currentUser.uid;
  const isOpponent = battle?.opponentId === currentUser.uid;
  const isCompetitor = Boolean(isCreator || isOpponent);
  const mySlot: "A" | "B" | undefined = isCreator ? "A" : isOpponent ? "B" : undefined;
  const isAdmin = isVerificationAdminEmail(currentUser.email);
  const isAssignedJudge = Boolean(battle?.judgeIds?.includes(currentUser.uid));
  const canScoreAsJudge = (isAssignedJudge || isAdmin) && !isCompetitor;

  const resolvedRoomRole: RoomRole = isCreator
    ? "competitorA"
    : isOpponent
    ? "competitorB"
    : isAssignedJudge
    ? "judge"
    : isAdmin
    ? "admin"
    : "spectator";

  // Synchronized Match Countdown Clock (server-aligned clock, zero updatedAtMs clock-skew jumps)
  useEffect(() => {
    if (!battle) return;
    const totalSecs = (battle.durationMinutes || 15) * 60;
    const tick = () => {
      const effectiveStartedAt =
        battle.startedAtMs || roundState.startedAtMs || (battle.status === "live" ? battle.updatedAtMs : undefined);
      const syncedNow = Date.now() + serverClockOffsetMs;
      if (battle.status === "live" && effectiveStartedAt) {
        const elapsed = Math.max(0, Math.floor((syncedNow - effectiveStartedAt) / 1000));
        if (elapsed > totalSecs) {
          setSecondsRemaining(0);
          setOvertimeSeconds(elapsed - totalSecs);
        } else {
          setSecondsRemaining(totalSecs - elapsed);
          setOvertimeSeconds(0);
        }
      } else if (battle.status === "completed" || battle.status === "judging") {
        setSecondsRemaining(0);
        setOvertimeSeconds(0);
      } else {
        setSecondsRemaining(totalSecs);
        setOvertimeSeconds(0);
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [battle?.status, battle?.startedAtMs, battle?.updatedAtMs, battle?.durationMinutes, roundState.startedAtMs, serverClockOffsetMs]);

  // Synchronized 3-2-1 Go-Live Countdown Effect
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const triggerVisualCountdown = useCallback((targetMs: number) => {
    if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
    const update = () => {
      const rem = Math.ceil((targetMs - Date.now()) / 1000);
      if (rem <= 0) {
        setCountdownSecs(0);
        if (countdownTimerRef.current) {
          clearInterval(countdownTimerRef.current);
          countdownTimerRef.current = null;
        }
      } else {
        setCountdownSecs(rem);
      }
    };
    update();
    countdownTimerRef.current = setInterval(update, 250);
  }, []);

  useEffect(() => {
    return () => {
      if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
    };
  }, []);

  // Merge WS live messages cleanly with Firestore comment history (deduplicated)
  const mergedComments = useMemo(() => {
    const map = new Map<string, BattleComment>();
    for (const c of firestoreComments) {
      map.set(c.id, c);
    }
    for (const c of wsComments) {
      if (c.clientMsgId && map.has(c.clientMsgId)) {
        map.delete(c.clientMsgId);
      }
      map.set(c.id, c);
    }
    return Array.from(map.values()).sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
  }, [firestoreComments, wsComments]);

  // HTTP fallback helper for guaranteed live chat delivery
  const sendChatViaHttpFallback = useCallback(
    async (text: string, clientMsgId: string, replyTo?: BattleCommentReplyRef): Promise<boolean> => {
      if (!battle) return false;
      const attemptPost = async (forceRefresh: boolean) => {
        const token = (await auth.currentUser?.getIdToken(forceRefresh).catch(() => "")) || "";
        if (!token) return null;
        return fetch(getApiUrl(`/api/battles/${encodeURIComponent(battle.id)}/messages`), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            text,
            clientMsgId,
            displayName: currentUser.fullName,
            photoUrl: currentUser.photoUrl || "",
            roleHint: resolvedRoomRole,
            replyTo,
          }),
        });
      };

      try {
        let res = await attemptPost(false);
        if (res && res.status === 401) {
          res = await attemptPost(true);
        }
        if (res && res.ok) {
          const data = await res.json();
          if (data?.msg) {
            setWsComments((prev) => {
              const filtered = prev.filter(
                (m) => m.id !== clientMsgId && m.id !== data.msg.id && m.clientMsgId !== clientMsgId
              );
              return [...filtered, { ...data.msg, deliveryStatus: "sent" }];
            });
            return true;
          }
        } else if (res) {
          const errJson = await res.json().catch(() => ({}));
          if (res.status === 403 && errJson?.error) {
            showToast(errJson.error, "err");
          }
        }
      } catch (err) {
        logWarn("battle.messages.httpFallback", err);
      }
      return false;
    },
    [battle, currentUser.fullName, currentUser.photoUrl, resolvedRoomRole, showToast]
  );

  // Connect WebSocket Room & Pluggable Media Session (mediasoup SFU or zero-glare TURN WebRTC Relay)
  useEffect(() => {
    if (!battle?.id) return;
    let disposed = false;

    const wsClient = new BattleRealtimeClient(
      {
        battleId: battle.id,
        displayName: currentUser.fullName || "SwapSkill Member",
        photoUrl: currentUser.photoUrl,
        roleHint: resolvedRoomRole,
        slot: mySlot,
      },
      {
        onConnectionState: (st) => {
          if (!disposed) setWsConnected(st === "connected");
        },
        onSnapshot: (snap) => {
          if (disposed) return;
          setViewerCount(snap.viewerCount);
          latestPublishersRef.current = snap.publishers;
          setPublishers(snap.publishers);
          if (snap.roundState) setRoundState(snap.roundState);
          if (snap.audiencePoll) setAudiencePoll(snap.audiencePoll);
          if (typeof snap.serverNowMs === "number") {
            setServerClockOffsetMs(snap.serverNowMs - Date.now());
          }
          setMutedUntilMs(snap.mutedUntilMs || 0);
          if (snap.votesSummary) {
            setBattle((prev) =>
              prev
                ? {
                    ...prev,
                    audienceVotesA: Math.max(prev.audienceVotesA || 0, snap.votesSummary.audienceVotesA || 0),
                    audienceVotesB: Math.max(prev.audienceVotesB || 0, snap.votesSummary.audienceVotesB || 0),
                  }
                : prev
            );
          }
          if (snap.chatHistory?.length) {
            setWsComments((prev) => {
              const map = new Map<string, BattleComment>();
              for (const m of snap.chatHistory) map.set(m.id, { ...m, deliveryStatus: "sent" });
              for (const m of prev) {
                if (m.deliveryStatus === "sending" || m.deliveryStatus === "failed") {
                  map.set(m.id, m);
                }
              }
              return Array.from(map.values());
            });
          }
          latestIsReconnectRef.current = Boolean(snap.isReconnect);
          latestSfuProducersRef.current = snap.sfuProducers || [];
          if (mediaCtrlRef.current) {
            if (snap.isReconnect) {
              mediaCtrlRef.current.onRealtimeReconnected(snap.publishers);
            } else {
              mediaCtrlRef.current.handlePublishersSnapshot(snap.publishers);
            }
            mediaCtrlRef.current.handleSfuProducersUpdate(snap.sfuProducers || []);
          }
        },
        onViewerCount: (cnt) => {
          if (!disposed) setViewerCount(cnt);
        },
        onPublishersUpdate: (pubs) => {
          if (disposed) return;
          latestPublishersRef.current = pubs;
          setPublishers(pubs);
          mediaCtrlRef.current?.handlePublishersSnapshot(pubs);
        },
        onSfuProducersUpdate: (producers) => {
          if (disposed) return;
          latestSfuProducersRef.current = producers;
          mediaCtrlRef.current?.handleSfuProducersUpdate(producers);
        },
        onVoteUpdate: (votes) => {
          if (disposed) return;
          setBattle((prev) =>
            prev
              ? {
                  ...prev,
                  audienceVotesA: Math.max(prev.audienceVotesA || 0, votes.audienceVotesA),
                  audienceVotesB: Math.max(prev.audienceVotesB || 0, votes.audienceVotesB),
                }
              : prev
          );
        },
        onJudgesUpdate: (judges) => {
          if (disposed) return;
          setBattle((prev) =>
            prev
              ? {
                  ...prev,
                  judges,
                  judgeIds: judges.map((j) => j.uid),
                }
              : prev
          );
        },
        onChatMessage: (msg) => {
          if (disposed) return;
          setWsComments((prev) => {
            const filtered = prev.filter(
              (m) => m.id !== msg.id && (!msg.clientMsgId || m.clientMsgId !== msg.clientMsgId)
            );
            return [...filtered, { ...msg, deliveryStatus: "sent" }];
          });
        },
        onChatAck: (clientMsgId, msg) => {
          if (disposed) return;
          setWsComments((prev) => {
            const filtered = prev.filter(
              (m) => m.id !== clientMsgId && m.id !== msg.id && m.clientMsgId !== clientMsgId
            );
            return [...filtered, { ...msg, deliveryStatus: "sent" }];
          });
        },
        onChatError: (clientMsgId, error) => {
          if (disposed) return;
          if (clientMsgId) {
            setWsComments((prev) =>
              prev.map((m) =>
                m.id === clientMsgId || m.clientMsgId === clientMsgId
                  ? { ...m, deliveryStatus: "failed" }
                  : m
              )
            );
          }
          showToast(error, "err");
        },
        onChatReactionUpdate: (messageId, reactions) => {
          if (disposed) return;
          setWsComments((prev) =>
            prev.map((m) => (m.id === messageId ? { ...m, reactions } : m))
          );
        },
        onChatDeleted: (messageId) => {
          if (disposed) return;
          setWsComments((prev) =>
            prev.map((m) => (m.id === messageId ? { ...m, deleted: true } : m))
          );
        },
        onUserMuted: (targetUid, untilMs) => {
          if (!disposed && targetUid === currentUser.uid) {
            setMutedUntilMs(untilMs);
            showToast("You were temporarily muted by a moderator", "err");
          }
        },
        onApplauseBurst: (evt) => {
          if (disposed) return;
          setApplauseBursts((prev) => [...prev.slice(-8), evt]);
          setTimeout(() => {
            setApplauseBursts((prev) => prev.filter((item) => item.atMs !== evt.atMs));
          }, 2600);
        },
        onStageEvent: (evt) => {
          if (disposed) return;
          if (evt.event === "countdown_start" && evt.targetStartAtMs) {
            triggerVisualCountdown(evt.targetStartAtMs);
          } else if (evt.event === "round_change" && evt.roundState) {
            setRoundState(evt.roundState);
          } else if (evt.event === "battle_started") {
            const startedAt = Number(
              evt.roundState?.startedAtMs || evt.startedAtMs || Date.now()
            );
            setRoundState((prev) => ({
              ...(evt.roundState || prev),
              startedAtMs: startedAt,
            }));
            setBattle((prev) =>
              prev && prev.status === "upcoming"
                ? { ...prev, status: "live", startedAtMs: prev.startedAtMs || startedAt }
                : prev
            );
          } else if (evt.event === "audience_poll_state" && evt.audiencePoll) {
            setAudiencePoll(evt.audiencePoll);
            showToast(
              evt.audiencePoll.active
                ? "Judges opened the Live Audience Poll!"
                : "Audience Poll closed by Judges"
            );
          } else if (evt.event === "battle_ended" && evt.result) {
            setAudiencePoll({ active: false });
            setResult(evt.result);
            setShowResultModal(true);
            setBattle((prev) =>
              prev ? { ...prev, status: "completed", winnerId: evt.result.winnerId, winnerName: evt.result.winnerName } : prev
            );
          }
        },
        onRtcPublisherUnavailable: ({ targetSlot }) => {
          if (disposed) return;
          if (!latestPublishersRef.current[targetSlot]?.publishing) {
            setSlotStatuses((prev) => ({ ...prev, [targetSlot]: "offline" }));
          }
          if (mediaCtrlRef.current) {
            mediaCtrlRef.current.handleRtcPublisherUnavailable(targetSlot);
          } else if (pendingRtcEventsRef.current.length < 150) {
            pendingRtcEventsRef.current.push((ctrl) => ctrl.handleRtcPublisherUnavailable(targetSlot));
          }
        },
        onRtcViewerJoin: (evt) => {
          if (disposed) return;
          if (mediaCtrlRef.current) {
            mediaCtrlRef.current.handleRtcViewerJoin(evt);
          } else if (pendingRtcEventsRef.current.length < 150) {
            pendingRtcEventsRef.current.push((ctrl) => ctrl.handleRtcViewerJoin(evt));
          }
        },
        onRtcViewerLeave: (evt) => {
          if (disposed) return;
          if (mediaCtrlRef.current) {
            mediaCtrlRef.current.handleRtcViewerLeave(evt);
          } else if (pendingRtcEventsRef.current.length < 150) {
            pendingRtcEventsRef.current.push((ctrl) => ctrl.handleRtcViewerLeave(evt));
          }
        },
        onRtcSignal: (evt) => {
          if (disposed) return;
          if (mediaCtrlRef.current) {
            mediaCtrlRef.current.handleRtcSignal(evt);
          } else if (pendingRtcEventsRef.current.length < 250) {
            pendingRtcEventsRef.current.push((ctrl) => ctrl.handleRtcSignal(evt));
          }
        },
        onPeerDisconnected: (evt) => {
          if (disposed) return;
          if (mediaCtrlRef.current) {
            mediaCtrlRef.current.handlePeerDisconnected(evt);
          } else if (pendingRtcEventsRef.current.length < 150) {
            pendingRtcEventsRef.current.push((ctrl) => ctrl.handlePeerDisconnected(evt));
          }
        },
      }
    );

    wsClientRef.current = wsClient;

    const bootArena = async () => {
      // Connect WS room and fetch ICE/media config concurrently so neither blocks the other
      const wsPromise = wsClient.connect();
      const mediaCtrl = await createBattleMediaController({
        battleId: battle.id,
        role: resolvedRoomRole,
        mySlot,
        displayName: currentUser.fullName || "SwapSkill Member",
        wsClient,
        callbacks: {
          onModeResolved: (cfg) => {
            if (!disposed) {
              setSfuMode(cfg.mode);
              if (cfg.mode !== "mediasoup_sfu") {
                const reason = cfg.capabilities?.sfuReason || cfg.capabilities?.reason;
                if (reason) {
                  console.warn(`[BattleArena][${battle.id}] Running in ${cfg.mode}: ${reason}`);
                }
              }
            }
          },
          onLocalStream: (stream) => {
            if (!disposed) setLocalStream(stream);
          },
          onLocalMediaError: (code, msg) => {
            if (!disposed) {
              setLocalMediaError(code);
              setLocalMediaErrorMsg(msg || null);
            }
          },
          onSlotStream: (slot, stream) => {
            if (!disposed) {
              setSlotStreams((prev) => ({ ...prev, [slot]: stream }));
            }
          },
          onSlotStatus: (slot, status) => {
            if (!disposed) {
              setSlotStatuses((prev) => ({ ...prev, [slot]: status }));
            }
          },
          onSlotMetrics: (slot, metrics) => {
            if (!disposed) {
              setSlotMetrics((prev) => ({ ...prev, [slot]: metrics }));
            }
          },
          onNetworkQuality: (q) => {
            if (!disposed) setNetworkQuality(q);
          },
        },
      });

      if (disposed) {
        await mediaCtrl.cleanup();
        return;
      }

      mediaCtrlRef.current = mediaCtrl;
      await wsPromise;

      if (disposed) return;

      // Flush buffered snapshots, SFU producers, and ordered RTC signaling events captured during async boot
      if (latestIsReconnectRef.current) {
        mediaCtrl.onRealtimeReconnected(latestPublishersRef.current);
      } else {
        mediaCtrl.handlePublishersSnapshot(latestPublishersRef.current);
      }
      mediaCtrl.handleSfuProducersUpdate(latestSfuProducersRef.current);
      const queuedEvents = pendingRtcEventsRef.current.splice(0);
      for (const replay of queuedEvents) {
        replay(mediaCtrl);
      }

      if (isCompetitor && mySlot) {
        const res = await mediaCtrl.startStageMedia(false);
        if (!disposed) {
          setIsStageActive(res.ok);
          setIsCamOn(res.camActive);
          setIsMicOn(res.micActive);
        }
      } else {
        await mediaCtrl.subscribeAsViewer();
      }
    };

    void bootArena();

    return () => {
      disposed = true;
      pendingRtcEventsRef.current = [];
      latestSfuProducersRef.current = [];
      latestIsReconnectRef.current = false;
      latestPublishersRef.current = { A: null, B: null };
      if (activeScreenShareRef.current) {
        void activeScreenShareRef.current.stop();
        activeScreenShareRef.current = null;
      }
      if (mediaCtrlRef.current) {
        void mediaCtrlRef.current.cleanup();
        mediaCtrlRef.current = null;
      }
      wsClient.disconnect();
      wsClientRef.current = null;
      setLocalStream(null);
      setSlotStreams({ A: null, B: null });
      setIsStageActive(false);
      setIsScreenSharing(false);
    };
  }, [battle?.id, resolvedRoomRole, mySlot]);

  // Automatically release camera, microphone, screen share, and active publishing once a battle ends
  useEffect(() => {
    if (!battle) return;
    if (battle.status === "completed" || battle.status === "cancelled") {
      if (activeScreenShareRef.current) {
        void activeScreenShareRef.current.stop();
        activeScreenShareRef.current = null;
      }
      setShowStudio(false);
      setIsScreenSharing(false);
      if (mediaCtrlRef.current) {
        void mediaCtrlRef.current.stopStageMedia();
      }
      setIsStageActive(false);
    }
  }, [battle?.status]);

  // Competitor Media Handlers
  const handleRetryMedia = async (audioOnly = false) => {
    if (!mediaCtrlRef.current) return;
    const res = await mediaCtrlRef.current.startStageMedia(audioOnly);
    setIsStageActive(res.ok);
    setIsCamOn(res.camActive);
    setIsMicOn(res.micActive);
  };

  const handleToggleMic = async () => {
    const next = !isMicOn;
    setIsMicOn(next);
    if (!mediaCtrlRef.current) return;
    const actual = await mediaCtrlRef.current.setMicEnabled(next);
    if (typeof actual === "boolean") {
      setIsMicOn(actual);
      if (next && !actual) {
        showToast("Microphone permission or device unavailable", "err");
      }
    }
  };

  const handleToggleCam = async () => {
    const next = !isCamOn;
    setIsCamOn(next);
    if (!mediaCtrlRef.current) return;
    const actual = await mediaCtrlRef.current.setCamEnabled(next);
    if (typeof actual === "boolean") {
      setIsCamOn(actual);
      if (next && !actual) {
        showToast("Camera permission or device unavailable", "err");
      }
    }
  };

  const handleFlipCam = async () => {
    const ok = await mediaCtrlRef.current?.flipCamera();
    if (!ok) showToast("Secondary camera unavailable on this device", "err");
  };

  const handleStartDeviceScreenShare = async () => {
    if (!battle || !mediaCtrlRef.current) return;
    try {
      const session = await startBattleDeviceScreenShare(battle.id, async () => {
        activeScreenShareRef.current = null;
        await mediaCtrlRef.current?.setScreenShareTrack(null);
        setIsScreenSharing(false);
        void updateCompetitorArenaState(battle.id, currentUser.uid, { screenSharing: false });
      });

      activeScreenShareRef.current = session;
      const track = session.stream.getVideoTracks()[0] || null;
      await mediaCtrlRef.current.setScreenShareTrack(track);
      setIsScreenSharing(true);
      void updateCompetitorArenaState(battle.id, currentUser.uid, { screenSharing: true });
    } catch (err: any) {
      if (err instanceof ScreenCaptureUnavailableError) {
        setShowStudio(true);
        showToast("Switched to Live Interactive Whiteboard & Code Studio");
      } else {
        showToast(err?.message || "Could not start screen share", "err");
      }
    }
  };

  const handleStopScreenShare = async () => {
    if (activeScreenShareRef.current) {
      await activeScreenShareRef.current.stop();
      activeScreenShareRef.current = null;
    }
    await mediaCtrlRef.current?.setScreenShareTrack(null);
    setIsScreenSharing(false);
    if (battle) {
      void updateCompetitorArenaState(battle.id, currentUser.uid, { screenSharing: false });
    }
  };

  const handleStudioStreamReady = async (canvasStream: MediaStream) => {
    if (!mediaCtrlRef.current || !battle) return;
    const track = canvasStream.getVideoTracks()[0] || null;
    await mediaCtrlRef.current.setScreenShareTrack(track);
    setIsScreenSharing(true);
    void updateCompetitorArenaState(battle.id, currentUser.uid, { screenSharing: true });
  };

  // Chat Handlers (Optimistic send + WS ACK + HTTP Fallback Guard)
  const dispatchChatWithFallback = (
    text: string,
    clientMsgId: string,
    replyTo?: BattleCommentReplyRef
  ) => {
    const wsReady = Boolean(wsClientRef.current?.isReady());
    if (wsReady) {
      wsClientRef.current?.sendChat(text, clientMsgId, replyTo);
      // Fallback guard if WS ACK doesn't arrive within 2.5s
      setTimeout(async () => {
        const pending = wsCommentsRef.current.find(
          (m) => (m.id === clientMsgId || m.clientMsgId === clientMsgId) && m.deliveryStatus === "sending"
        );
        if (!pending) return;
        const delivered = await sendChatViaHttpFallback(text, clientMsgId, replyTo);
        if (!delivered) {
          setWsComments((prev) =>
            prev.map((m) =>
              (m.id === clientMsgId || m.clientMsgId === clientMsgId) && m.deliveryStatus === "sending"
                ? { ...m, deliveryStatus: "failed" }
                : m
            )
          );
        }
      }, 2500);
    } else {
      void sendChatViaHttpFallback(text, clientMsgId, replyTo).then((delivered) => {
        if (!delivered) {
          setWsComments((prev) =>
            prev.map((m) =>
              m.id === clientMsgId && m.deliveryStatus === "sending"
                ? { ...m, deliveryStatus: "failed" }
                : m
            )
          );
        }
      });
    }
  };

  const handleSendMessage = (text: string, replyTo?: BattleCommentReplyRef) => {
    if (!battle) return;
    const clientMsgId = `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const optimisticMsg: BattleComment = {
      id: clientMsgId,
      clientMsgId,
      battleId: battle.id,
      authorId: currentUser.uid,
      authorName: currentUser.fullName,
      authorPhoto: currentUser.photoUrl || "",
      authorRole: isCompetitor
        ? "competitor"
        : isAssignedJudge
        ? "judge"
        : isAdmin
        ? "admin"
        : "spectator",
      text,
      ...(replyTo ? { replyTo } : {}),
      reactions: {},
      deliveryStatus: "sending",
      createdAtMs: Date.now(),
    };

    setWsComments((prev) => [...prev, optimisticMsg]);
    dispatchChatWithFallback(text, clientMsgId, replyTo);
  };

  const handleRetryMessage = (msg: BattleComment) => {
    setWsComments((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, deliveryStatus: "sending" } : m))
    );
    const key = msg.clientMsgId || msg.id;
    dispatchChatWithFallback(msg.text, key, msg.replyTo);
  };

  // Battle Lifecycle & Engagement Handlers
  const handleStartLiveWithCountdown = async () => {
    if (!battle) return;
    setActionBusy(true);
    try {
      wsClientRef.current?.sendStageEvent("countdown_start", { delayMs: 3200 });
      triggerVisualCountdown(Date.now() + 3200);
      setTimeout(async () => {
        try {
          const startedAtMs = Date.now();
          await startBattleLive(battle.id, currentUser);
          wsClientRef.current?.sendStageEvent("battle_started", {
            startedAtMs,
            durationSecs: (battle.durationMinutes || 15) * 60,
          });
          showToast("Battle is now LIVE!");
        } catch (err: any) {
          showToast(err?.message || "Could not start live battle", "err");
        } finally {
          setActionBusy(false);
        }
      }, 3100);
    } catch (err: any) {
      setActionBusy(false);
      showToast(err?.message || "Could not start live battle", "err");
    }
  };

  const handleMoveToJudging = async () => {
    if (!battle) return;
    setActionBusy(true);
    try {
      await moveBattleToJudging(battle.id, currentUser);
      showToast("Round ended — Judging phase active");
    } catch (err: any) {
      showToast(err?.message || "Could not move to judging", "err");
    } finally {
      setActionBusy(false);
    }
  };

  const handleFinalizeResult = async () => {
    if (!battle) return;
    setActionBusy(true);
    try {
      const res = await finalizeBattleResult(battle.id, currentUser);
      wsClientRef.current?.sendStageEvent("battle_ended", {
        result: res,
        endReason: res.endReason || "completed",
      });
      setResult(res);
      setShowResultModal(true);
    } catch (err: any) {
      showToast(err?.message || "Could not finalize battle results", "err");
    } finally {
      setActionBusy(false);
    }
  };

  const handleSurrenderBattle = async () => {
    if (!battle) return;
    setActionBusy(true);
    try {
      const res = await surrenderBattle(battle.id, currentUser);
      wsClientRef.current?.sendStageEvent("battle_ended", {
        result: res,
        endReason: "surrender",
      });
      setResult(res);
      setShowResultModal(true);
      showToast("Match forfeited — Winner announced");
    } catch (err: any) {
      showToast(err?.message || "Could not surrender battle", "err");
    } finally {
      setActionBusy(false);
    }
  };

  const handleToggleAudiencePoll = (active: boolean) => {
    if (!canScoreAsJudge && !isAdmin) return;
    const nextPoll: BattleAudiencePollState = {
      active,
      openedByUid: active ? currentUser.uid : undefined,
      openedByName: active ? currentUser.fullName : undefined,
      openedAtMs: active ? Date.now() : undefined,
    };
    setAudiencePoll(nextPoll);
    wsClientRef.current?.sendStageEvent("toggle_audience_poll", { active });
  };

  const handleAssignJudge = async (judge: BattleJudge) => {
    if (!battle) return;
    const nextJudges = await assignJudgeToBattle(battle.id, currentUser, judge);
    setBattle((prev) =>
      prev
        ? {
            ...prev,
            judges: nextJudges,
            judgeIds: nextJudges.map((j) => j.uid),
          }
        : prev
    );
    showToast(`${judge.name} assigned to Official Judging Panel`);
  };

  const handleSyncDeliverable = async (summary: string, link: string) => {
    if (!battle || !isCompetitor) return;
    await updateCompetitorArenaState(battle.id, currentUser.uid, {
      ready: true,
      stageSummary: summary.trim(),
      submissionLink: link.trim(),
    });
    wsClientRef.current?.sendStageEvent("deliverable_sync", {
      stageSummary: summary.trim(),
      submissionLink: link.trim(),
    });
    showToast("Live submission published to Judges & Audience");
  };

  const handleVote = async (slot: "A" | "B", targetUid: string) => {
    if (!battle) return;
    setActionBusy(true);
    try {
      const vote = await castBattleVote(battle.id, currentUser, slot, targetUid);
      setMyVote(vote);
      const nextVotesA = (battle.audienceVotesA || 0) + (slot === "A" ? 1 : 0);
      const nextVotesB = (battle.audienceVotesB || 0) + (slot === "B" ? 1 : 0);
      setBattle((prev) =>
        prev
          ? {
              ...prev,
              audienceVotesA: nextVotesA,
              audienceVotesB: nextVotesB,
            }
          : prev
      );
      wsClientRef.current?.syncVotes(nextVotesA, nextVotesB);
      void (async () => {
        try {
          const token = await auth.currentUser?.getIdToken().catch(() => "");
          if (!token) return;
          await fetch(getApiUrl(`/api/battles/${encodeURIComponent(battle.id)}/vote-sync`), {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ audienceVotesA: nextVotesA, audienceVotesB: nextVotesB }),
          });
        } catch (err) {
          logWarn("battle.vote.sync", err);
        }
      })();
      showToast("Official audience vote recorded!");
    } catch (err: any) {
      showToast(formatFriendlyApiError(err, "Vote could not be submitted"), "err");
    } finally {
      setActionBusy(false);
    }
  };

  const handleApplause = async (emoji = "🔥") => {
    if (!battle) return;
    wsClientRef.current?.sendApplause(emoji);
  };

  const handleFollowUser = async (targetUid: string) => {
    if (!targetUid || targetUid === currentUser.uid) return;
    try {
      const followerRef = doc(db, "users", targetUid, "followers", currentUser.uid);
      const existing = await getDoc(followerRef);
      if (existing.exists()) {
        setFollowedUids((prev) => ({ ...prev, [targetUid]: true }));
        return;
      }
      const batch = writeBatch(db);
      batch.set(followerRef, {
        followerId: currentUser.uid,
        followerName: currentUser.fullName,
        timestamp: Date.now(),
      });
      batch.set(doc(db, "users", currentUser.uid, "following", targetUid), {
        followingId: targetUid,
        timestamp: Date.now(),
      });
      batch.update(doc(db, "users", targetUid), {
        followersCount: increment(1),
      });
      await batch.commit();
      setFollowedUids((prev) => ({ ...prev, [targetUid]: true }));
      showToast("Following competitor!");
    } catch (err) {
      logWarn("battle.follow.batchCommit", err);
      showToast("Unable to follow user right now", "err");
    }
  };

  const handleShareBattle = async () => {
    if (!battle) return;
    const shareText = `Watch "${battle.title}" (${battle.customSkill}) LIVE on SwapSkill Arena! Battle ID: ${battle.id}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: battle.title, text: shareText });
      } else {
        await navigator.clipboard.writeText(shareText);
        showToast("Battle invite copied to clipboard!");
      }
    } catch (_) {
      // INTENTIONAL: Web Share cancellation or clipboard block requires no extra handling.
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!battle || reportDetails.trim().length < 5) return;
    setSubmittingReport(true);
    try {
      await submitBattleReport({
        battleId: battle.id,
        battleTitle: battle.title,
        reporter: currentUser,
        reason: reportReason,
        details: reportDetails,
      });
      setShowReportModal(false);
      setReportDetails("");
      showToast("Report submitted to SwapSkill moderation");
    } catch {
      showToast("Failed to submit report", "err");
    } finally {
      setSubmittingReport(false);
    }
  };

  if (!battle) {
    return (
      <div className="fixed inset-0 z-[85] bg-[#133154] text-[#E2E8F0] flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-[#CBD5E1]" />
      </div>
    );
  }

  return (
    <>
      {isCompetitor && mySlot ? (
        <CompetitorStageView
          battle={battle}
          currentUserId={currentUser.uid}
          mySlot={mySlot}
          isCreator={isCreator}
          isOpponent={isOpponent}
          isAdmin={isAdmin}
          viewerCount={viewerCount}
          secondsRemaining={secondsRemaining}
          overtimeSeconds={overtimeSeconds}
          roundState={roundState}
          countdownSecs={countdownSecs}
          wsConnected={wsConnected}
          networkQuality={networkQuality}
          publishers={publishers}
          localStream={localStream}
          remoteStream={slotStreams[mySlot === "A" ? "B" : "A"]}
          remoteStatus={slotStatuses[mySlot === "A" ? "B" : "A"]}
          slotMetrics={slotMetrics}
          applauseBursts={applauseBursts}
          localMediaError={localMediaError}
          localMediaErrorMsg={localMediaErrorMsg}
          isStageActive={isStageActive}
          isMicOn={isMicOn}
          isCamOn={isCamOn}
          isScreenSharing={isScreenSharing}
          showStudio={showStudio}
          comments={mergedComments}
          mutedUntilMs={mutedUntilMs}
          scores={scores}
          result={result}
          actionBusy={actionBusy}
          onLeave={onClose}
          onRetryMedia={handleRetryMedia}
          onToggleMic={handleToggleMic}
          onToggleCam={handleToggleCam}
          onFlipCam={handleFlipCam}
          onStartDeviceScreenShare={handleStartDeviceScreenShare}
          onStopScreenShare={handleStopScreenShare}
          onToggleStudio={setShowStudio}
          onStudioStreamReady={handleStudioStreamReady}
          onStartLiveWithCountdown={handleStartLiveWithCountdown}
          onMoveToJudging={handleMoveToJudging}
          onFinalizeResult={handleFinalizeResult}
          onSurrender={handleSurrenderBattle}
          onOpenResult={() => setShowResultModal(true)}
          onAssignJudge={handleAssignJudge}
          onSyncDeliverable={handleSyncDeliverable}
          onRespondInvite={async (accept) => {
            setActionBusy(true);
            try {
              await respondToBattleInvite(battle.id, currentUser, accept);
              showToast(accept ? "Challenge accepted!" : "Challenge declined");
              if (!accept) onClose();
            } finally {
              setActionBusy(false);
            }
          }}
          onSendMessage={handleSendMessage}
          onRetryMessage={handleRetryMessage}
          onReactMessage={(messageId, emoji) =>
            wsClientRef.current?.reactToChat(messageId, emoji)
          }
          onDeleteMessage={(messageId) => wsClientRef.current?.deleteChat(messageId)}
          onMuteUser={(uid) => wsClientRef.current?.muteUser(uid)}
          onShare={handleShareBattle}
          onReport={() => setShowReportModal(true)}
          onViewProfile={onViewProfile}
        />
      ) : (
        <AudienceViewerView
          battle={battle}
          currentUserId={currentUser.uid}
          isAdmin={isAdmin}
          isAssignedJudge={isAssignedJudge}
          canScoreAsJudge={canScoreAsJudge}
          audiencePoll={audiencePoll}
          viewerCount={viewerCount}
          secondsRemaining={secondsRemaining}
          overtimeSeconds={overtimeSeconds}
          roundState={roundState}
          countdownSecs={countdownSecs}
          wsConnected={wsConnected}
          publishers={publishers}
          slotStreams={slotStreams}
          slotStatuses={slotStatuses}
          slotMetrics={slotMetrics}
          quality={viewerQuality}
          sfuMode={sfuMode}
          comments={mergedComments}
          mutedUntilMs={mutedUntilMs}
          scores={scores}
          myVote={myVote}
          result={result}
          applauseBursts={applauseBursts}
          followedUids={followedUids}
          actionBusy={actionBusy}
          onLeave={onClose}
          onClaimOpenBattle={async () => {
            setActionBusy(true);
            try {
              await joinOpenBattle(battle.id, currentUser);
              showToast("You claimed the Challenger seat!");
            } catch (err: any) {
              showToast(err?.message || "Could not join open battle", "err");
            } finally {
              setActionBusy(false);
            }
          }}
          onVote={handleVote}
          onToggleAudiencePoll={handleToggleAudiencePoll}
          onApplause={handleApplause}
          onFollow={handleFollowUser}
          onChangeQuality={(q) => {
            setViewerQuality(q);
            mediaCtrlRef.current?.setViewerQuality(q);
          }}
          onSendMessage={handleSendMessage}
          onRetryMessage={handleRetryMessage}
          onReactMessage={(messageId, emoji) =>
            wsClientRef.current?.reactToChat(messageId, emoji)
          }
          onDeleteMessage={(messageId) => wsClientRef.current?.deleteChat(messageId)}
          onMuteUser={(uid) => wsClientRef.current?.muteUser(uid)}
          onSubmitJudgeScore={async (input) => {
            await submitJudgeScore({
              battle,
              judge: currentUser,
              ...input,
            });
            showToast("Official judge scorecard locked!");
          }}
          onAssignJudge={handleAssignJudge}
          onOpenJudgeApplication={() => setShowJudgeAppModal(true)}
          onFinalizeResult={handleFinalizeResult}
          onOpenResult={() => setShowResultModal(true)}
          onShare={handleShareBattle}
          onReport={() => setShowReportModal(true)}
          onViewProfile={onViewProfile}
        />
      )}

      {/* Floating Arena Toast */}
      {toast && (
        <div
          className={`fixed top-16 left-1/2 -translate-x-1/2 z-[105] px-4 py-2 rounded-full text-[12px] font-bold shadow-2xl border backdrop-blur-md ${
            toast.tone === "ok"
              ? "bg-[#133154]/95 border-[#E8D5B5]/40 text-[#E2E8F0]"
              : "bg-[#4A1C1B]/95 border-[#B43C3A]/60 text-[#EED6D5]"
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Report Misconduct Modal */}
      {showReportModal && (
        <div
          onClick={() => setShowReportModal(false)}
          className="fixed inset-0 z-[100] bg-[#133154]/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmitReport}
            className="w-full sm:max-w-md rounded-t-[24px] sm:rounded-[24px] bg-[#1B4370] border border-white/15 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-3 text-[#E2E8F0]"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-[16px] font-bold">Report Battle Issue</h3>
              <button
                type="button"
                onClick={() => setShowReportModal(false)}
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/15 flex items-center justify-center cursor-pointer transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              {REPORT_REASONS.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setReportReason(r.id)}
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-left text-[13px] font-medium cursor-pointer transition ${
                    reportReason === r.id
                      ? "bg-[#253347] border-[#E8D5B5]/45 text-[#E2E8F0]"
                      : "bg-[#133154] border-white/10 text-[#CBD5E1]"
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>

            <textarea
              rows={3}
              required
              value={reportDetails}
              onChange={(e) => setReportDetails(e.target.value)}
              placeholder="Describe details for SwapSkill moderation review..."
              className="w-full p-3 rounded-xl bg-[#133154] border border-white/10 text-[13px] text-[#E2E8F0] placeholder:text-[#7B8A9C] resize-none focus:outline-none focus:border-[#E8D5B5]/50"
            />

            <button
              type="submit"
              disabled={submittingReport || reportDetails.trim().length < 5}
              className="w-full min-h-[44px] rounded-xl bg-[#B43C3A] hover:bg-[#96302E] text-white text-[13px] font-bold cursor-pointer disabled:opacity-50 transition"
            >
              {submittingReport ? "Submitting..." : "Submit Report"}
            </button>
          </form>
        </div>
      )}

      {/* Official Result Reveal */}
      <BattleResultModal
        isOpen={showResultModal}
        result={result}
        currentUserId={currentUser.uid}
        onClose={() => setShowResultModal(false)}
        onOpenLeaderboard={onOpenLeaderboard}
      />

      {/* Verified Judge Application Modal */}
      <JudgeApplicationModal
        isOpen={showJudgeAppModal}
        onClose={() => setShowJudgeAppModal(false)}
        currentUser={currentUser}
        categories={DEFAULT_BATTLE_CATEGORIES}
        onSubmitted={() => {
          showToast("Judge application submitted for review!");
        }}
      />
    </>
  );
};
