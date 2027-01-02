import type { Server as HttpServer, IncomingMessage } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { randomUUID } from "crypto";
import type { Firestore } from "firebase-admin/firestore";
import { mediasoupSfuService, SfuProducerInfo } from "./mediasoupSfuService.js";
import { checkRateLimit, evaluateAppCheckHeader, getAllowedOriginsSet, getClientIp } from "./securityUtils.js";

export type RoomRole = "competitorA" | "competitorB" | "judge" | "admin" | "spectator";
export type NetworkQuality = "excellent" | "good" | "poor" | "unknown";

export interface PublisherSnapshot {
  connId: string;
  uid: string;
  slot: "A" | "B";
  publishing: boolean;
  micActive: boolean;
  camActive: boolean;
  screenSharing: boolean;
  networkQuality: NetworkQuality;
  updatedAtMs: number;
}

export interface RoomChatMessage {
  id: string;
  clientMsgId?: string;
  battleId: string;
  authorId: string;
  authorName: string;
  authorPhoto?: string;
  authorRole: "competitor" | "judge" | "spectator" | "admin";
  text: string;
  replyTo?: {
    id: string;
    authorName: string;
    text: string;
  };
  reactions: Record<string, string[]>;
  deleted?: boolean;
  createdAtMs: number;
}

export interface RoomRoundState {
  index: number;
  total: number;
  title: string;
  durationSecs?: number;
  startedAtMs?: number;
  countdownTargetMs?: number;
}

export interface RoomVotesSummary {
  audienceVotesA: number;
  audienceVotesB: number;
}

export interface RoomAudiencePollState {
  active: boolean;
  openedByUid?: string;
  openedByName?: string;
  openedAtMs?: number;
}

export interface HttpQueuedEvent {
  seq: number;
  data: any;
}

interface RoomConnection {
  connId: string;
  transport: "ws" | "http";
  ws?: WebSocket;
  httpInbox: HttpQueuedEvent[];
  nextSeq: number;
  battleId: string;
  uid: string;
  email?: string;
  displayName: string;
  photoUrl: string;
  role: RoomRole;
  slot?: "A" | "B";
  joinedAtMs: number;
  lastPongAtMs: number;
  lastActivityAtMs: number;
  msgTimestamps: number[];
  applauseTimestamps: number[];
}

interface BattleRoom {
  battleId: string;
  connections: Map<string, RoomConnection>;
  publishers: {
    A: PublisherSnapshot | null;
    B: PublisherSnapshot | null;
  };
  chatMessages: RoomChatMessage[];
  seenClientMsgIds: Map<string, RoomChatMessage>;
  mutedUids: Map<string, number>;
  roundState: RoomRoundState;
  votesSummary: RoomVotesSummary;
  audiencePoll: RoomAudiencePollState;
  lastViewerSyncAtMs: number;
  lastSyncedViewerCount: number;
  hydratedFromDb: boolean;
}

export interface BattleRealtimeDeps {
  verifyTokenString: (token: string) => Promise<{ uid: string; email?: string; emailVerified?: boolean } | null>;
  getAdminDb: () => Firestore | null;
  getAdminApp?: () => any;
  isAdminEmail: (email?: string) => boolean;
}

export interface BattleRealtimeBridge {
  getChatHistory: (battleId: string) => RoomChatMessage[];
  postChatMessageFromHttp: (params: {
    battleId: string;
    uid: string;
    email?: string;
    displayName: string;
    photoUrl?: string;
    roleHint?: string;
    text: string;
    clientMsgId?: string;
    replyTo?: { id: string; authorName: string; text: string };
  }) => Promise<{ ok: true; msg: RoomChatMessage } | { ok: false; status: number; error: string }>;
  broadcastVoteUpdate: (battleId: string, audienceVotesA: number, audienceVotesB: number) => void;
  broadcastJudgesUpdate: (battleId: string, judges: any[]) => void;
  broadcastBattleResult: (battleId: string, result: any, endReason?: string) => void;
  joinRoomFromHttp: (params: {
    battleId: string;
    uid: string;
    email?: string;
    displayName?: string;
    photoUrl?: string;
    roleHint?: string;
    slotHint?: string;
    prevConnId?: string;
  }) => Promise<
    | { ok: true; snapshot: Record<string, any> }
    | { ok: false; status: number; error: string }
  >;
  pollRoomEventsFromHttp: (params: {
    battleId: string;
    connId: string;
    uid: string;
  }) => { ok: true; events: any[]; serverNowMs: number } | { ok: false; status: number; error: string };
  handleMessageFromHttp: (params: {
    battleId: string;
    connId: string;
    uid: string;
    msg: any;
  }) => Promise<
    | { ok: true; events: any[]; serverNowMs: number }
    | { ok: false; status: number; error: string }
  >;
  leaveRoomFromHttp: (params: { battleId: string; connId: string; uid: string }) => void;
  getStats: () => { activeRooms: number; totalConnections: number };
  close: () => Promise<void>;
}

const ALLOWED_REACTION_EMOJIS = new Set(["🔥", "👏", "❤️", "👍", "😂", "⚡", "🏆"]);
const MAX_CHAT_HISTORY = 200;
const MAX_HTTP_INBOX = 300;
const HEARTBEAT_INTERVAL_MS = 15000;
const CONNECTION_STALE_MS = 45000;
const HTTP_CONNECTION_STALE_MS = 35000;

function sanitizeRealtimeUrl(rawUrl: unknown, maxLen = 500): string {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim().slice(0, maxLen);
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString().slice(0, maxLen);
    }
  } catch {
    return "";
  }
  return "";
}

export function attachBattleRealtimeServer(
  server: HttpServer,
  deps: BattleRealtimeDeps
): BattleRealtimeBridge {
  const wss = new WebSocketServer({
    server,
    path: "/ws/battles",
    maxPayload: 64 * 1024,
    verifyClient: (info, callback) => {
      try {
        const ip = getClientIp(info.req);
        const rate = checkRateLimit(`ws-handshake:${ip}`, 60, 60_000);
        if (!rate.allowed) {
          callback(false, 429, "Too many WebSocket connections");
          return;
        }
        const hasUpgradeAppCheckHeader =
          typeof info.req.headers["x-firebase-appcheck"] === "string" &&
          info.req.headers["x-firebase-appcheck"].trim().length > 0;

        const finishHandshake = () => {
          // Browsers cannot attach custom HTTP headers to new WebSocket(url).
          // When x-firebase-appcheck IS supplied on upgrade (native clients / proxies),
          // validate it immediately; otherwise defer verification strictly to the
          // in-band auth frame while keeping the socket completely unauthenticated.
          if (!hasUpgradeAppCheckHeader) {
            callback(true);
            return;
          }
          void evaluateAppCheckHeader(info.req, deps.getAdminApp?.())
            .then((outcome) => {
              if (!outcome.allowed) {
                callback(false, outcome.statusCode || 401, outcome.error || "App Check verification failed");
                return;
              }
              callback(true);
            })
            .catch(() => {
              callback(false, 401, "App Check verification failed");
            });
        };

        const rawOrigin = typeof info.origin === "string" ? info.origin.trim() : "";
        if (!rawOrigin) {
          // Allow native/non-browser clients without Origin header
          finishHandshake();
          return;
        }
        const normalizedOrigin = rawOrigin.replace(/\/+$/, "").toLowerCase();
        const reqHost = typeof info.req.headers.host === "string" ? info.req.headers.host.trim().toLowerCase() : "";
        const forwardedHostRaw = typeof info.req.headers["x-forwarded-host"] === "string" ? info.req.headers["x-forwarded-host"] : "";
        const forwardedHost = forwardedHostRaw.split(",")[0]?.trim().toLowerCase() || "";
        const isSameHost =
          (Boolean(reqHost) && (normalizedOrigin === `https://${reqHost}` || normalizedOrigin === `http://${reqHost}`)) ||
          (Boolean(forwardedHost) && (normalizedOrigin === `https://${forwardedHost}` || normalizedOrigin === `http://${forwardedHost}`));

        if (getAllowedOriginsSet().has(normalizedOrigin) || isSameHost) {
          finishHandshake();
          return;
        }
        callback(false, 403, "WebSocket origin not allowed");
      } catch {
        callback(false, 403, "WebSocket verification failed");
      }
    },
  });
  const rooms = new Map<string, BattleRoom>();

  function getOrCreateRoom(battleId: string): BattleRoom {
    let room = rooms.get(battleId);
    if (!room) {
      room = {
        battleId,
        connections: new Map(),
        publishers: { A: null, B: null },
        chatMessages: [],
        seenClientMsgIds: new Map(),
        mutedUids: new Map(),
        roundState: { index: 1, total: 1, title: "Main Arena Round" },
        votesSummary: { audienceVotesA: 0, audienceVotesB: 0 },
        audiencePoll: { active: false },
        lastViewerSyncAtMs: 0,
        lastSyncedViewerCount: -1,
        hydratedFromDb: false,
      };
      rooms.set(battleId, room);
    }
    return room;
  }

  function sendJson(ws: WebSocket | undefined, payload: unknown) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(payload));
      } catch (_) {}
    }
  }

  function deliverToConn(conn: RoomConnection, payload: any) {
    if (conn.transport === "ws") {
      sendJson(conn.ws, payload);
      return;
    }
    conn.httpInbox.push({ seq: ++conn.nextSeq, data: payload });
    if (conn.httpInbox.length > MAX_HTTP_INBOX) {
      conn.httpInbox.splice(0, conn.httpInbox.length - MAX_HTTP_INBOX);
    }
  }

  function pruneDeadConnections(room: BattleRoom) {
    const now = Date.now();
    for (const [, existingConn] of room.connections) {
      if (existingConn.transport === "ws") {
        if (!existingConn.ws || existingConn.ws.readyState !== WebSocket.OPEN) {
          cleanupConnection(existingConn);
        }
      } else if (now - existingConn.lastActivityAtMs > HTTP_CONNECTION_STALE_MS) {
        cleanupConnection(existingConn);
      }
    }
  }

  function broadcastRoom(room: BattleRoom, payload: unknown, excludeConnId?: string) {
    const serialized = JSON.stringify(payload);
    for (const [cid, conn] of room.connections) {
      if (excludeConnId && cid === excludeConnId) continue;
      if (conn.transport === "ws") {
        if (conn.ws && conn.ws.readyState === WebSocket.OPEN) {
          try {
            conn.ws.send(serialized);
          } catch (_) {}
        }
      } else {
        conn.httpInbox.push({ seq: ++conn.nextSeq, data: payload });
        if (conn.httpInbox.length > MAX_HTTP_INBOX) {
          conn.httpInbox.splice(0, conn.httpInbox.length - MAX_HTTP_INBOX);
        }
      }
    }
  }

  function computeUniqueViewerCount(room: BattleRoom): number {
    const uids = new Set<string>();
    for (const conn of room.connections.values()) {
      if (conn.uid) uids.add(conn.uid);
    }
    return uids.size;
  }

  function broadcastPresence(room: BattleRoom) {
    const viewerCount = computeUniqueViewerCount(room);
    broadcastRoom(room, {
      type: "viewer_count_update",
      battleId: room.battleId,
      viewerCount,
      timestampMs: Date.now(),
    });

    const now = Date.now();
    if (
      viewerCount !== room.lastSyncedViewerCount &&
      now - room.lastViewerSyncAtMs >= 8000
    ) {
      room.lastSyncedViewerCount = viewerCount;
      room.lastViewerSyncAtMs = now;
      const adminDb = deps.getAdminDb();
      if (adminDb) {
        adminDb
          .collection("battles")
          .doc(room.battleId)
          .update({ viewerCount, updatedAtMs: now })
          .catch(() => {});
      }
    }
  }

  function broadcastPublishers(room: BattleRoom) {
    broadcastRoom(room, {
      type: "publishers_update",
      battleId: room.battleId,
      publishers: room.publishers,
      timestampMs: Date.now(),
    });
  }

  function broadcastSfuProducers(room: BattleRoom, producers: SfuProducerInfo[]) {
    broadcastRoom(room, {
      type: "sfu_producers_update",
      battleId: room.battleId,
      producers,
      timestampMs: Date.now(),
    });
  }

  async function hydrateChatHistoryFromDb(room: BattleRoom): Promise<void> {
    if (room.hydratedFromDb || room.chatMessages.length > 0) return;
    room.hydratedFromDb = true;
    const adminDb = deps.getAdminDb();
    if (!adminDb) return;
    try {
      const snap = await Promise.race([
        adminDb
          .collection("battleComments")
          .where("battleId", "==", room.battleId)
          .limit(60)
          .get(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200)),
      ]);
      if (!snap || snap.empty) return;
      const fetched = snap.docs
        .map((d) => {
          const data = d.data() as any;
          return {
            id: d.id,
            battleId: room.battleId,
            authorId: data.authorId || "",
            authorName: data.authorName || "Member",
            authorPhoto: data.authorPhoto || "",
            authorRole: data.authorRole || "spectator",
            text: data.text || "",
            ...(data.replyTo ? { replyTo: data.replyTo } : {}),
            reactions: data.reactions || {},
            deleted: Boolean(data.deleted),
            createdAtMs: Number(data.createdAtMs || 0),
          } as RoomChatMessage;
        })
        .sort((a, b) => a.createdAtMs - b.createdAtMs);
      const existingIds = new Set(room.chatMessages.map((m) => m.id));
      for (const m of fetched) {
        if (!existingIds.has(m.id)) {
          room.chatMessages.push(m);
        }
      }
      room.chatMessages.sort((a, b) => a.createdAtMs - b.createdAtMs);
      if (room.chatMessages.length > MAX_CHAT_HISTORY) {
        room.chatMessages.splice(0, room.chatMessages.length - MAX_CHAT_HISTORY);
      }
    } catch (_) {
      // Starter Tier IAM may forbid Admin SDK Firestore reads cleanly
    }
  }

  async function resolveVerifiedRole(
    battleId: string,
    uid: string,
    email: string | undefined,
    roleHint?: string,
    slotHint?: string
  ): Promise<{
    role: RoomRole;
    slot?: "A" | "B";
    denied?: boolean;
    votesSummary?: RoomVotesSummary;
    battleTiming?: { status?: string; startedAtMs?: number; durationMinutes?: number };
  }> {
    const isAdmin = deps.isAdminEmail(email);
    const adminDb = deps.getAdminDb();

    if (adminDb) {
      try {
        const snap = await Promise.race([
          adminDb.collection("battles").doc(battleId).get(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200)),
        ]);
        if (snap && snap.exists) {
          const b = snap.data() as any;
          const votesSummary: RoomVotesSummary = {
            audienceVotesA: Number(b?.audienceVotesA || 0),
            audienceVotesB: Number(b?.audienceVotesB || 0),
          };
          const battleTiming = {
            status: typeof b?.status === "string" ? b.status : undefined,
            startedAtMs: typeof b?.startedAtMs === "number" ? b.startedAtMs : undefined,
            durationMinutes: typeof b?.durationMinutes === "number" ? b.durationMinutes : undefined,
          };
          if (b?.creatorId === uid) return { role: "competitorA", slot: "A", votesSummary, battleTiming };
          if (b?.opponentId === uid) return { role: "competitorB", slot: "B", votesSummary, battleTiming };
          if (Array.isArray(b?.judgeIds) && b.judgeIds.includes(uid)) {
            return { role: "judge", votesSummary, battleTiming };
          }
          if (isAdmin) return { role: "admin", votesSummary, battleTiming };
          if (b?.visibility === "private") {
            return { role: "spectator", denied: true, votesSummary, battleTiming };
          }
          return { role: "spectator", votesSummary, battleTiming };
        }
      } catch (err) {
        console.warn("[BattleRealtime] Failed authoritative battle role resolution:", err);
        return { role: "spectator", denied: true };
      }
    }

    if (isAdmin) {
      return { role: "admin" };
    }
    return { role: "spectator", denied: true };
  }

  function recordAndBroadcastChatMessage(params: {
    room: BattleRoom;
    uid: string;
    displayName: string;
    photoUrl: string;
    authorRole: RoomChatMessage["authorRole"];
    text: string;
    clientMsgId?: string;
    replyTo?: { id: string; authorName: string; text: string };
  }): RoomChatMessage {
    const { room, uid, displayName, photoUrl, authorRole, text, clientMsgId, replyTo } = params;
    const now = Date.now();
    const cleanMsgId = clientMsgId ? clientMsgId.slice(0, 64) : undefined;
    if (cleanMsgId && room.seenClientMsgIds.has(cleanMsgId)) {
      return room.seenClientMsgIds.get(cleanMsgId)!;
    }

    const chatMsg: RoomChatMessage = {
      id: randomUUID(),
      clientMsgId: cleanMsgId,
      battleId: room.battleId,
      authorId: uid,
      authorName: displayName,
      authorPhoto: photoUrl,
      authorRole,
      text,
      ...(replyTo ? { replyTo } : {}),
      reactions: {},
      createdAtMs: now,
    };

    room.chatMessages.push(chatMsg);
    if (room.chatMessages.length > MAX_CHAT_HISTORY) {
      room.chatMessages.shift();
    }
    if (cleanMsgId) {
      room.seenClientMsgIds.set(cleanMsgId, chatMsg);
      if (room.seenClientMsgIds.size > 500) {
        const firstKey = room.seenClientMsgIds.keys().next().value;
        if (firstKey) room.seenClientMsgIds.delete(firstKey);
      }
    }

    broadcastRoom(room, { type: "chat_message", battleId: room.battleId, msg: chatMsg });

    const adminDb = deps.getAdminDb();
    if (adminDb) {
      adminDb
        .collection("battleComments")
        .doc(chatMsg.id)
        .set({
          id: chatMsg.id,
          battleId: chatMsg.battleId,
          authorId: chatMsg.authorId,
          authorName: chatMsg.authorName,
          authorPhoto: chatMsg.authorPhoto || "",
          authorRole: chatMsg.authorRole,
          text: chatMsg.text,
          ...(chatMsg.replyTo ? { replyTo: chatMsg.replyTo } : {}),
          createdAtMs: chatMsg.createdAtMs,
        })
        .catch(() => {});
    }

    return chatMsg;
  }

  function cleanupConnection(conn: RoomConnection | null) {
    if (!conn) return;
    const room = rooms.get(conn.battleId);
    if (!room) return;

    room.connections.delete(conn.connId);

    const sfuClose = mediasoupSfuService.closePeer(room.battleId, conn.connId);
    if (sfuClose.removedProducerIds.length > 0) {
      broadcastSfuProducers(room, sfuClose.remainingProducers);
    }

    let publisherChanged = false;
    if (room.publishers.A?.connId === conn.connId) {
      room.publishers.A = null;
      publisherChanged = true;
    }
    if (room.publishers.B?.connId === conn.connId) {
      room.publishers.B = null;
      publisherChanged = true;
    }

    broadcastRoom(room, {
      type: "peer_disconnected",
      battleId: room.battleId,
      connId: conn.connId,
      uid: conn.uid,
      slot: conn.slot,
    });

    if (publisherChanged) {
      broadcastPublishers(room);
    }

    if (room.connections.size === 0) {
      // Retain chatMessages for 5 minutes if room briefly empties so reconnect keeps history
      setTimeout(() => {
        const check = rooms.get(conn.battleId);
        if (check && check.connections.size === 0) {
          rooms.delete(conn.battleId);
        }
      }, 300_000);
    } else {
      broadcastPresence(room);
    }
  }

  wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
    let activeConn: RoomConnection | null = null;
    let isAuthing = false;

    const authTimeout = setTimeout(() => {
      if (!activeConn && ws.readyState === WebSocket.OPEN) {
        sendJson(ws, { type: "error", code: "AUTH_TIMEOUT", message: "Authentication timed out" });
        ws.close(4001, "Authentication timeout");
      }
    }, 9000);

    async function completeAuth(params: {
      token: string;
      battleId: string;
      appCheckToken?: unknown;
      displayName?: string;
      photoUrl?: string;
      roleHint?: string;
      slot?: string;
    }) {
      if (activeConn || isAuthing) return;
      isAuthing = true;

      try {
        const cleanBattleId = String(params.battleId || "").trim().slice(0, 128);
        if (!cleanBattleId || !/^[a-zA-Z0-9_-]+$/.test(cleanBattleId)) {
          sendJson(ws, { type: "error", code: "INVALID_BATTLE", message: "Invalid battleId" });
          ws.close(4002, "Invalid battleId");
          return;
        }

        // Verify App Check strictly server-side using either the native upgrade header
        // or the in-band string token (never accept client-provided booleans).
        const headerAppCheck =
          typeof req.headers["x-firebase-appcheck"] === "string"
            ? req.headers["x-firebase-appcheck"].trim()
            : "";
        const inBandAppCheck =
          typeof params.appCheckToken === "string" ? params.appCheckToken.trim() : "";
        const candidateAppCheckToken = headerAppCheck || inBandAppCheck;
        if (candidateAppCheckToken.length > 8192) {
          sendJson(ws, { type: "error", code: "APP_CHECK_FAILED", message: "Invalid Firebase App Check token." });
          ws.close(4004, "App Check verification failed");
          return;
        }
        const appCheckOutcome = await evaluateAppCheckHeader(
          {
            headers: candidateAppCheckToken
              ? { "x-firebase-appcheck": candidateAppCheckToken }
              : {},
          },
          deps.getAdminApp?.()
        );
        if (!appCheckOutcome.allowed) {
          sendJson(ws, {
            type: "error",
            code: "APP_CHECK_FAILED",
            message: appCheckOutcome.error || "App Check verification failed.",
          });
          ws.close(4004, "App Check verification failed");
          return;
        }

        const verified = await deps.verifyTokenString(params.token);
        if (!verified?.uid) {
          sendJson(ws, { type: "error", code: "UNAUTHORIZED", message: "Invalid or expired Firebase ID token" });
          ws.close(4001, "Unauthorized");
          return;
        }

        const resolvedRole = await resolveVerifiedRole(
          cleanBattleId,
          verified.uid,
          verified.email,
          params.roleHint,
          params.slot
        );
        if (resolvedRole.denied) {
          sendJson(ws, {
            type: "error",
            code: "FORBIDDEN",
            message: "This private Skill Battle is restricted to invited participants and judges.",
          });
          ws.close(4003, "Forbidden");
          return;
        }

        const room = getOrCreateRoom(cleanBattleId);
        // Prune dead sockets & superseded same-slot competitor sessions before computing presence
        pruneDeadConnections(room);
        const nowCheck = Date.now();
        for (const [, oldConn] of room.connections) {
          if (
            oldConn.uid === verified.uid &&
            ((resolvedRole.slot && oldConn.slot === resolvedRole.slot) ||
              nowCheck - oldConn.lastActivityAtMs > 12000)
          ) {
            if (oldConn.ws && oldConn.ws.readyState === WebSocket.OPEN) {
              try {
                oldConn.ws.close(4000, "Superseded by newer session");
              } catch (_) {}
            }
            cleanupConnection(oldConn);
          }
        }

        if (resolvedRole.votesSummary) {
          room.votesSummary = {
            audienceVotesA: Math.max(room.votesSummary.audienceVotesA, resolvedRole.votesSummary.audienceVotesA),
            audienceVotesB: Math.max(room.votesSummary.audienceVotesB, resolvedRole.votesSummary.audienceVotesB),
          };
        }
        if (resolvedRole.battleTiming?.status === "live" && resolvedRole.battleTiming.startedAtMs) {
          room.roundState = {
            ...room.roundState,
            startedAtMs: resolvedRole.battleTiming.startedAtMs,
            durationSecs: (resolvedRole.battleTiming.durationMinutes || 15) * 60,
          };
        }
        await hydrateChatHistoryFromDb(room);

        const now = Date.now();
        const connId = randomUUID();
        const conn: RoomConnection = {
          connId,
          transport: "ws",
          ws,
          httpInbox: [],
          nextSeq: 0,
          battleId: cleanBattleId,
          uid: verified.uid,
          email: verified.email,
          displayName: String(params.displayName || "SwapSkill Member").trim().slice(0, 80),
          photoUrl: sanitizeRealtimeUrl(params.photoUrl, 500),
          role: resolvedRole.role,
          slot: resolvedRole.slot,
          joinedAtMs: now,
          lastPongAtMs: now,
          lastActivityAtMs: now,
          msgTimestamps: [],
          applauseTimestamps: [],
        };

        activeConn = conn;
        clearTimeout(authTimeout);
        room.connections.set(connId, conn);

        const viewerCount = computeUniqueViewerCount(room);
        const sfuCap = mediasoupSfuService.getCapabilityInfo();

        sendJson(ws, {
          type: "room_snapshot",
          battleId: cleanBattleId,
          connId,
          uid: verified.uid,
          role: conn.role,
          slot: conn.slot,
          serverNowMs: Date.now(),
          viewerCount,
          publishers: room.publishers,
          sfuEnabled: sfuCap.ready,
          sfuProducers: sfuCap.ready ? mediasoupSfuService.listProducers(cleanBattleId) : [],
          roundState: room.roundState,
          votesSummary: room.votesSummary,
          audiencePoll: room.audiencePoll,
          chatHistory: room.chatMessages.filter((m) => !m.deleted).slice(-100),
          mutedUntilMs: room.mutedUids.get(verified.uid) || 0,
        });

        broadcastPresence(room);
      } catch (err: any) {
        sendJson(ws, { type: "error", code: "AUTH_ERROR", message: err?.message || "Auth error" });
        ws.close(4001, "Auth failure");
      } finally {
        isAuthing = false;
      }
    }

    try {
      const reqUrl = new URL(req.url || "/ws/battles", "http://localhost");
      const queryToken = reqUrl.searchParams.get("token");
      const queryBattleId = reqUrl.searchParams.get("battleId");
      if (queryToken && queryBattleId) {
        void completeAuth({
          token: queryToken,
          battleId: queryBattleId,
          displayName: reqUrl.searchParams.get("name") || undefined,
          photoUrl: reqUrl.searchParams.get("photo") || undefined,
          roleHint: reqUrl.searchParams.get("role") || undefined,
          slot: reqUrl.searchParams.get("slot") || undefined,
        });
      }
    } catch (_) {}

    ws.on("pong", () => {
      if (activeConn) activeConn.lastPongAtMs = Date.now();
    });

    ws.on("message", async (rawData) => {
      let msg: any;
      try {
        msg = JSON.parse(rawData.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== "string") return;

      if (msg.type === "auth") {
        await completeAuth({
          token: String(msg.token || ""),
          battleId: String(msg.battleId || ""),
          appCheckToken: msg.appCheckToken,
          displayName: msg.displayName,
          photoUrl: msg.photoUrl,
          roleHint: msg.roleHint,
          slot: msg.slot,
        });
        return;
      }

      if (!activeConn) {
        sendJson(ws, {
          type: "error",
          code: "UNAUTHENTICATED",
          message: "Authenticate first before sending room events.",
          clientMsgId: typeof msg.clientMsgId === "string" ? msg.clientMsgId : undefined,
        });
        return;
      }

      const conn = activeConn;
      conn.lastPongAtMs = Date.now();
      conn.lastActivityAtMs = Date.now();
      const room = rooms.get(conn.battleId);
      if (!room) return;

      await processRoomClientMessage(room, conn, msg);
    });

    ws.on("close", () => {
      clearTimeout(authTimeout);
      cleanupConnection(activeConn);
      activeConn = null;
    });

    ws.on("error", () => {
      clearTimeout(authTimeout);
      cleanupConnection(activeConn);
      activeConn = null;
    });
  });

  async function processRoomClientMessage(room: BattleRoom, conn: RoomConnection, msg: any) {
    if (!msg || typeof msg.type !== "string") return;

    switch (msg.type) {
      case "ping": {
        deliverToConn(conn, { type: "pong", t: Date.now() });
        break;
      }

      case "room_sync": {
        pruneDeadConnections(room);
        deliverToConn(conn, {
          type: "publishers_update",
          battleId: room.battleId,
          publishers: room.publishers,
          timestampMs: Date.now(),
        });
        const sfuCapSync = mediasoupSfuService.getCapabilityInfo();
        if (sfuCapSync.ready) {
          deliverToConn(conn, {
            type: "sfu_producers_update",
            battleId: room.battleId,
            producers: mediasoupSfuService.listProducers(room.battleId),
            timestampMs: Date.now(),
          });
        }
        deliverToConn(conn, {
          type: "viewer_count_update",
          battleId: room.battleId,
          viewerCount: computeUniqueViewerCount(room),
          timestampMs: Date.now(),
        });
        break;
      }

      case "publisher_state": {
        if (!conn.slot) return;
        const publishing = Boolean(msg.publishing);
        if (!publishing) {
          if (room.publishers[conn.slot]?.connId === conn.connId) {
            room.publishers[conn.slot] = null;
            broadcastPublishers(room);
          }
          deliverToConn(conn, { type: "publisher_ack", slot: conn.slot, publishing: false });
          return;
        }
        const quality: NetworkQuality =
          msg.networkQuality === "excellent" ||
          msg.networkQuality === "good" ||
          msg.networkQuality === "poor"
            ? msg.networkQuality
            : "unknown";
        room.publishers[conn.slot] = {
          connId: conn.connId,
          uid: conn.uid,
          slot: conn.slot,
          publishing: true,
          micActive: msg.micActive !== false,
          camActive: msg.camActive !== false,
          screenSharing: Boolean(msg.screenSharing),
          networkQuality: quality,
          updatedAtMs: Date.now(),
        };
        deliverToConn(conn, { type: "publisher_ack", slot: conn.slot, publishing: true });
        broadcastPublishers(room);
        break;
      }

      case "rtc_subscribe": {
        const targetSlot = msg.targetSlot === "A" || msg.targetSlot === "B" ? msg.targetSlot : null;
        if (!targetSlot) return;
        const pub = room.publishers[targetSlot];
        if (!pub || !pub.publishing) {
          deliverToConn(conn, {
            type: "rtc_publisher_unavailable",
            battleId: room.battleId,
            targetSlot,
          });
          return;
        }
        const pubConn = room.connections.get(pub.connId);
        const pubAlive =
          pubConn &&
          (pubConn.transport === "http" ||
            (pubConn.ws && pubConn.ws.readyState === WebSocket.OPEN));
        if (!pubConn || !pubAlive) {
          if (pubConn) cleanupConnection(pubConn);
          deliverToConn(conn, {
            type: "rtc_publisher_unavailable",
            battleId: room.battleId,
            targetSlot,
          });
          return;
        }
        const preferredQuality =
          msg.preferredQuality === "low" || msg.preferredQuality === "medium" || msg.preferredQuality === "high"
            ? msg.preferredQuality
            : "high";

        deliverToConn(pubConn, {
          type: "rtc_viewer_join",
          battleId: room.battleId,
          viewerConnId: conn.connId,
          viewerUid: conn.uid,
          viewerRole: conn.role,
          targetSlot,
          preferredQuality,
        });
        break;
      }

      case "rtc_unsubscribe": {
        const targetSlot = msg.targetSlot === "A" || msg.targetSlot === "B" ? msg.targetSlot : null;
        if (!targetSlot) return;
        const pub = room.publishers[targetSlot];
        if (!pub) return;
        const pubConn = room.connections.get(pub.connId);
        if (pubConn) {
          deliverToConn(pubConn, {
            type: "rtc_viewer_leave",
            battleId: room.battleId,
            viewerConnId: conn.connId,
            targetSlot,
          });
        }
        break;
      }

      case "rtc_signal": {
        const toConnId = typeof msg.toConnId === "string" ? msg.toConnId : "";
        const targetConn = room.connections.get(toConnId);
        if (!targetConn) return;
        deliverToConn(targetConn, {
          type: "rtc_signal",
          battleId: room.battleId,
          fromConnId: conn.connId,
          fromUid: conn.uid,
          fromSlot: conn.slot,
          targetSlot: msg.targetSlot,
          signalType: msg.signalType,
          direction: msg.direction,
          payload: msg.payload,
        });
        break;
      }

      case "sfu_request": {
        const reqId = String(msg.reqId || "");
        const action = String(msg.action || "");
        try {
          let result: any = null;
          if (action === "getRouterRtpCapabilities") {
            result = await mediasoupSfuService.getRouterRtpCapabilities(room.battleId);
          } else if (action === "createTransport") {
            result = await mediasoupSfuService.createWebRtcTransport(
              room.battleId,
              conn.connId,
              msg.direction === "send" ? "send" : "recv"
            );
          } else if (action === "connectTransport") {
            await mediasoupSfuService.connectWebRtcTransport(
              room.battleId,
              conn.connId,
              String(msg.transportId || ""),
              msg.dtlsParameters
            );
            result = { connected: true };
          } else if (action === "produce") {
            if (!conn.slot) throw new Error("Only assigned competitors can publish to SFU");
            const res = await mediasoupSfuService.produce({
              battleId: room.battleId,
              connId: conn.connId,
              uid: conn.uid,
              slot: conn.slot,
              transportId: String(msg.transportId || ""),
              kind: msg.kind === "audio" ? "audio" : "video",
              rtpParameters: msg.rtpParameters,
              source: msg.source,
            });
            result = { id: res.producerId };
            broadcastSfuProducers(room, res.producers);
          } else if (action === "pauseProducer") {
            if (!conn.slot) throw new Error("Only assigned competitors can pause producers");
            await mediasoupSfuService.pauseProducer(
              room.battleId,
              conn.connId,
              String(msg.producerId || "")
            );
            result = { paused: true };
          } else if (action === "resumeProducer") {
            if (!conn.slot) throw new Error("Only assigned competitors can resume producers");
            await mediasoupSfuService.resumeProducer(
              room.battleId,
              conn.connId,
              String(msg.producerId || "")
            );
            result = { resumed: true };
          } else if (action === "closeProducer") {
            const producers = await mediasoupSfuService.closeProducer(
              room.battleId,
              conn.connId,
              String(msg.producerId || "")
            );
            result = { closed: true };
            broadcastSfuProducers(room, producers);
          } else if (action === "consume") {
            result = await mediasoupSfuService.consume({
              battleId: room.battleId,
              viewerConnId: conn.connId,
              transportId: String(msg.transportId || ""),
              producerId: String(msg.producerId || ""),
              rtpCapabilities: msg.rtpCapabilities,
            });
          } else if (action === "resumeConsumer") {
            await mediasoupSfuService.resumeConsumer(
              room.battleId,
              conn.connId,
              String(msg.consumerId || "")
            );
            result = { resumed: true };
          } else if (action === "setPreferredLayers") {
            await mediasoupSfuService.setPreferredLayers(
              room.battleId,
              conn.connId,
              String(msg.consumerId || ""),
              Number(msg.spatialLayer ?? 2),
              Number(msg.temporalLayer ?? 2)
            );
            result = { updated: true };
          } else {
            throw new Error(`Unknown SFU action: ${action}`);
          }

          deliverToConn(conn, { type: "sfu_response", reqId, ok: true, data: result });
        } catch (err: any) {
          console.error("[BattleRealtime][SFU] request failed:", {
            battleId: room.battleId,
            connId: conn.connId,
            slot: conn.slot || conn.role,
            action,
            error: err?.message || String(err),
          });
          deliverToConn(conn, {
            type: "sfu_response",
            reqId,
            ok: false,
            error: err?.message || "SFU operation failed",
          });
        }
        break;
      }

      case "chat_send": {
        const now = Date.now();
        const clientMsgId =
          typeof msg.clientMsgId === "string" ? msg.clientMsgId.slice(0, 64) : undefined;
        const mutedUntil = room.mutedUids.get(conn.uid) || 0;
        if (mutedUntil > now) {
          deliverToConn(conn, {
            type: "chat_error",
            clientMsgId,
            message: `You are temporarily muted for ${Math.ceil((mutedUntil - now) / 1000)}s.`,
          });
          return;
        }

        conn.msgTimestamps = conn.msgTimestamps.filter((ts) => now - ts < 10000);
        if (conn.msgTimestamps.length >= 10) {
          deliverToConn(conn, {
            type: "chat_error",
            clientMsgId,
            message: "Slow down slightly — rate limit reached.",
          });
          return;
        }

        const cleanText = String(msg.text || "").trim().slice(0, 400);
        if (!cleanText) {
          deliverToConn(conn, {
            type: "chat_error",
            clientMsgId,
            message: "Message cannot be empty.",
          });
          return;
        }

        const authorRole: RoomChatMessage["authorRole"] =
          conn.role === "competitorA" || conn.role === "competitorB"
            ? "competitor"
            : conn.role;

        let replyTo: RoomChatMessage["replyTo"];
        if (msg.replyTo && typeof msg.replyTo.id === "string") {
          replyTo = {
            id: String(msg.replyTo.id).slice(0, 80),
            authorName: String(msg.replyTo.authorName || "Member").slice(0, 60),
            text: String(msg.replyTo.text || "").slice(0, 140),
          };
        }

        conn.msgTimestamps.push(now);
        const chatMsg = recordAndBroadcastChatMessage({
          room,
          uid: conn.uid,
          displayName: conn.displayName,
          photoUrl: conn.photoUrl,
          authorRole,
          text: cleanText,
          clientMsgId,
          replyTo,
        });
        deliverToConn(conn, { type: "chat_ack", clientMsgId, msg: chatMsg });
        break;
      }

      case "chat_react": {
        const messageId = String(msg.messageId || "");
        const emoji = String(msg.emoji || "");
        if (!ALLOWED_REACTION_EMOJIS.has(emoji)) return;
        const target = room.chatMessages.find((m) => m.id === messageId && !m.deleted);
        if (!target) return;

        const current = new Set(target.reactions[emoji] || []);
        if (current.has(conn.uid)) current.delete(conn.uid);
        else current.add(conn.uid);

        if (current.size === 0) delete target.reactions[emoji];
        else target.reactions[emoji] = Array.from(current);

        broadcastRoom(room, {
          type: "chat_reaction_update",
          battleId: room.battleId,
          messageId: target.id,
          reactions: target.reactions,
        });
        break;
      }

      case "chat_delete": {
        const messageId = String(msg.messageId || "");
        const target = room.chatMessages.find((m) => m.id === messageId);
        if (!target) return;
        const isModerator =
          conn.role === "admin" ||
          conn.role === "judge" ||
          conn.role === "competitorA" ||
          conn.role === "competitorB";
        if (!isModerator && target.authorId !== conn.uid) return;
        target.deleted = true;
        broadcastRoom(room, {
          type: "chat_deleted",
          battleId: room.battleId,
          messageId: target.id,
        });
        break;
      }

      case "moderate_mute": {
        const isModerator =
          conn.role === "admin" ||
          conn.role === "judge" ||
          conn.role === "competitorA" ||
          conn.role === "competitorB";
        if (!isModerator) return;
        const targetUid = String(msg.targetUid || "").trim();
        if (!targetUid || targetUid === conn.uid) return;
        const durationMs = Math.min(3600_000, Math.max(30_000, Number(msg.durationMs) || 300_000));
        const untilMs = Date.now() + durationMs;
        room.mutedUids.set(targetUid, untilMs);
        broadcastRoom(room, {
          type: "user_muted",
          battleId: room.battleId,
          targetUid,
          untilMs,
        });
        break;
      }

      case "applause_burst": {
        const now = Date.now();
        conn.applauseTimestamps = conn.applauseTimestamps.filter((ts) => now - ts < 5000);
        if (conn.applauseTimestamps.length >= 16) return;
        conn.applauseTimestamps.push(now);
        const emoji = ALLOWED_REACTION_EMOJIS.has(String(msg.emoji)) ? String(msg.emoji) : "🔥";
        broadcastRoom(room, {
          type: "applause_burst",
          battleId: room.battleId,
          uid: conn.uid,
          name: conn.displayName,
          emoji,
          atMs: now,
        });
        break;
      }

      case "vote_sync": {
        if (conn.role !== "judge" && conn.role !== "admin") {
          return;
        }
        const votesA = Number(msg.audienceVotesA);
        const votesB = Number(msg.audienceVotesB);
        if (Number.isFinite(votesA) && Number.isFinite(votesB) && votesA >= 0 && votesB >= 0) {
          room.votesSummary = {
            audienceVotesA: Math.max(room.votesSummary.audienceVotesA, votesA),
            audienceVotesB: Math.max(room.votesSummary.audienceVotesB, votesB),
          };
          broadcastRoom(room, {
            type: "vote_update",
            battleId: room.battleId,
            audienceVotesA: room.votesSummary.audienceVotesA,
            audienceVotesB: room.votesSummary.audienceVotesB,
          });
        }
        break;
      }

      case "stage_event": {
        const isJudgeOrAdmin = conn.role === "judge" || conn.role === "admin";
        const canControl =
          conn.role === "competitorA" ||
          conn.role === "competitorB" ||
          isJudgeOrAdmin;
        if (!canControl) return;

        if (msg.event === "countdown_start") {
          const targetStartAtMs = Date.now() + Math.min(5000, Math.max(2000, Number(msg.delayMs) || 3400));
          room.roundState.countdownTargetMs = targetStartAtMs;
          broadcastRoom(room, {
            type: "stage_event",
            battleId: room.battleId,
            event: "countdown_start",
            targetStartAtMs,
            serverNowMs: Date.now(),
            byUid: conn.uid,
          });
        } else if (msg.event === "battle_started") {
          const startedAtMs = Number(msg.startedAtMs) || Date.now();
          room.roundState = {
            ...room.roundState,
            startedAtMs,
            durationSecs: Number(msg.durationSecs) || room.roundState.durationSecs,
            countdownTargetMs: 0,
          };
          broadcastRoom(room, {
            type: "stage_event",
            battleId: room.battleId,
            event: "battle_started",
            roundState: room.roundState,
            serverNowMs: Date.now(),
            byUid: conn.uid,
          });
        } else if (msg.event === "round_change") {
          room.roundState = {
            index: Math.max(1, Number(msg.index) || 1),
            total: Math.max(1, Number(msg.total) || 1),
            title: String(msg.title || "Live Round").slice(0, 60),
            durationSecs: Number(msg.durationSecs) || undefined,
            startedAtMs: Date.now(),
            countdownTargetMs: 0,
          };
          broadcastRoom(room, {
            type: "stage_event",
            battleId: room.battleId,
            event: "round_change",
            roundState: room.roundState,
            serverNowMs: Date.now(),
            byUid: conn.uid,
          });
        } else if (msg.event === "deliverable_sync") {
          broadcastRoom(room, {
            type: "stage_event",
            battleId: room.battleId,
            event: "deliverable_sync",
            slot: conn.slot,
            uid: conn.uid,
            stageSummary: String(msg.stageSummary || "").slice(0, 300),
            submissionLink: sanitizeRealtimeUrl(msg.submissionLink, 300),
          });
        } else if (msg.event === "toggle_audience_poll") {
          if (!isJudgeOrAdmin) return;
          const active = Boolean(msg.active);
          room.audiencePoll = active
            ? {
                active: true,
                openedByUid: conn.uid,
                openedByName: conn.displayName,
                openedAtMs: Date.now(),
              }
            : {
                active: false,
              };
          broadcastRoom(room, {
            type: "stage_event",
            battleId: room.battleId,
            event: "audience_poll_state",
            audiencePoll: room.audiencePoll,
            byUid: conn.uid,
          });
        } else if (msg.event === "battle_ended") {
          if (!isJudgeOrAdmin) return;
          room.audiencePoll = { active: false };
          room.publishers = { A: null, B: null };
          mediasoupSfuService.closeRoom(room.battleId);
          broadcastSfuProducers(room, []);
          broadcastPublishers(room);
          broadcastRoom(room, {
            type: "stage_event",
            battleId: room.battleId,
            event: "battle_ended",
            endReason: String(msg.endReason || "completed"),
            result: msg.result || null,
            byUid: conn.uid,
          });
        }
        break;
      }
    }
  }

  const heartbeat = setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      for (const conn of room.connections.values()) {
        if (conn.transport === "ws") {
          if (now - conn.lastPongAtMs > CONNECTION_STALE_MS) {
            try {
              conn.ws?.terminate();
            } catch (_) {}
            cleanupConnection(conn);
            continue;
          }
          if (conn.ws && conn.ws.readyState === WebSocket.OPEN) {
            try {
              conn.ws.ping();
            } catch (_) {}
          }
        } else if (now - conn.lastActivityAtMs > HTTP_CONNECTION_STALE_MS) {
          cleanupConnection(conn);
        }
      }
    }
  }, HEARTBEAT_INTERVAL_MS);

  wss.on("error", (err) => {
    console.error("[BattleRealtime][WSS] server error:", err?.message || err);
  });

  wss.on("close", () => {
    clearInterval(heartbeat);
  });

  return {
    getChatHistory(battleId: string): RoomChatMessage[] {
      const room = rooms.get(battleId);
      if (!room) return [];
      return room.chatMessages.filter((m) => !m.deleted).slice(-100);
    },

    async postChatMessageFromHttp(params) {
      const cleanBattleId = String(params.battleId || "").trim().slice(0, 128);
      if (!cleanBattleId || !/^[a-zA-Z0-9_-]+$/.test(cleanBattleId)) {
        return { ok: false, status: 400, error: "Invalid battleId" };
      }
      const cleanText = String(params.text || "").trim().slice(0, 400);
      if (!cleanText) {
        return { ok: false, status: 400, error: "Message text cannot be empty." };
      }
      const room = getOrCreateRoom(cleanBattleId);
      const mutedUntil = room.mutedUids.get(params.uid) || 0;
      const now = Date.now();
      if (mutedUntil > now) {
        return {
          ok: false,
          status: 403,
          error: `You are temporarily muted for ${Math.ceil((mutedUntil - now) / 1000)}s.`,
        };
      }
      const resolved = await resolveVerifiedRole(
        cleanBattleId,
        params.uid,
        params.email,
        params.roleHint
      );
      if (resolved.denied) {
        return { ok: false, status: 403, error: "Private battle chat is restricted to participants and judges." };
      }
      const authorRole: RoomChatMessage["authorRole"] =
        resolved.role === "competitorA" || resolved.role === "competitorB"
          ? "competitor"
          : resolved.role;

      const msg = recordAndBroadcastChatMessage({
        room,
        uid: params.uid,
        displayName: String(params.displayName || "SwapSkill Member").trim().slice(0, 80),
        photoUrl: String(params.photoUrl || "").trim().slice(0, 500),
        authorRole,
        text: cleanText,
        clientMsgId: params.clientMsgId,
        replyTo: params.replyTo,
      });

      return { ok: true, msg };
    },

    broadcastVoteUpdate(battleId: string, audienceVotesA: number, audienceVotesB: number) {
      const room = rooms.get(battleId);
      if (!room) return;
      room.votesSummary = { audienceVotesA, audienceVotesB };
      broadcastRoom(room, {
        type: "vote_update",
        battleId,
        audienceVotesA,
        audienceVotesB,
      });
    },

    broadcastJudgesUpdate(battleId: string, judges: any[]) {
      const room = rooms.get(battleId);
      if (!room) return;
      broadcastRoom(room, {
        type: "judges_update",
        battleId,
        judges,
      });
    },

    broadcastBattleResult(battleId: string, result: any, endReason = "completed") {
      mediasoupSfuService.closeRoom(battleId);
      const room = rooms.get(battleId);
      if (!room) return;
      room.audiencePoll = { active: false };
      room.publishers = { A: null, B: null };
      broadcastSfuProducers(room, []);
      broadcastPublishers(room);
      broadcastRoom(room, {
        type: "stage_event",
        battleId,
        event: "battle_ended",
        endReason,
        result,
      });
    },

    async joinRoomFromHttp(params) {
      const cleanBattleId = String(params.battleId || "").trim().slice(0, 128);
      if (!cleanBattleId || !/^[a-zA-Z0-9_-]+$/.test(cleanBattleId)) {
        return { ok: false, status: 400, error: "Invalid battleId" };
      }

      const resolvedRole = await resolveVerifiedRole(
        cleanBattleId,
        params.uid,
        params.email,
        params.roleHint,
        params.slotHint
      );
      if (resolvedRole.denied) {
        return { ok: false, status: 403, error: "This private Skill Battle is restricted to invited participants and judges." };
      }

      const room = getOrCreateRoom(cleanBattleId);
      if (params.prevConnId) {
        const oldConn = room.connections.get(params.prevConnId);
        if (oldConn && oldConn.uid === params.uid) {
          cleanupConnection(oldConn);
        }
      }
      pruneDeadConnections(room);
      const nowCheck = Date.now();
      for (const [, oldConn] of room.connections) {
        if (
          oldConn.uid === params.uid &&
          ((resolvedRole.slot && oldConn.slot === resolvedRole.slot) ||
            nowCheck - oldConn.lastActivityAtMs > 12000)
        ) {
          if (oldConn.ws && oldConn.ws.readyState === WebSocket.OPEN) {
            try {
              oldConn.ws.close(4000, "Superseded by newer session");
            } catch (_) {}
          }
          cleanupConnection(oldConn);
        }
      }

      if (resolvedRole.votesSummary) {
        room.votesSummary = {
          audienceVotesA: Math.max(room.votesSummary.audienceVotesA, resolvedRole.votesSummary.audienceVotesA),
          audienceVotesB: Math.max(room.votesSummary.audienceVotesB, resolvedRole.votesSummary.audienceVotesB),
        };
      }
      if (resolvedRole.battleTiming?.status === "live" && resolvedRole.battleTiming.startedAtMs) {
        room.roundState = {
          ...room.roundState,
          startedAtMs: resolvedRole.battleTiming.startedAtMs,
          durationSecs: (resolvedRole.battleTiming.durationMinutes || 15) * 60,
        };
      }
      await hydrateChatHistoryFromDb(room);

      const now = Date.now();
      const connId = randomUUID();
      const conn: RoomConnection = {
        connId,
        transport: "http",
        httpInbox: [],
        nextSeq: 0,
        battleId: cleanBattleId,
        uid: params.uid,
        email: params.email,
        displayName: String(params.displayName || "SwapSkill Member").trim().slice(0, 80),
        photoUrl: sanitizeRealtimeUrl(params.photoUrl, 500),
        role: resolvedRole.role,
        slot: resolvedRole.slot,
        joinedAtMs: now,
        lastPongAtMs: now,
        lastActivityAtMs: now,
        msgTimestamps: [],
        applauseTimestamps: [],
      };

      room.connections.set(connId, conn);
      const viewerCount = computeUniqueViewerCount(room);
      const sfuCap = mediasoupSfuService.getCapabilityInfo();

      const snapshot = {
        type: "room_snapshot",
        battleId: cleanBattleId,
        connId,
        uid: params.uid,
        role: conn.role,
        slot: conn.slot,
        serverNowMs: Date.now(),
        viewerCount,
        publishers: room.publishers,
        sfuEnabled: sfuCap.ready,
        sfuProducers: sfuCap.ready ? mediasoupSfuService.listProducers(cleanBattleId) : [],
        roundState: room.roundState,
        votesSummary: room.votesSummary,
        audiencePoll: room.audiencePoll,
        chatHistory: room.chatMessages.filter((m) => !m.deleted).slice(-100),
        mutedUntilMs: room.mutedUids.get(params.uid) || 0,
      };

      broadcastPresence(room);
      return { ok: true, snapshot };
    },

    pollRoomEventsFromHttp({ battleId, connId, uid }) {
      const room = rooms.get(battleId);
      const conn = room?.connections.get(connId);
      if (!room || !conn || conn.uid !== uid) {
        return { ok: false, status: 404, error: "Realtime session expired" };
      }
      conn.lastActivityAtMs = Date.now();
      conn.lastPongAtMs = Date.now();
      const events = conn.httpInbox.splice(0).map((e) => e.data);
      return { ok: true, events, serverNowMs: Date.now() };
    },

    async handleMessageFromHttp({ battleId, connId, uid, msg }) {
      const room = rooms.get(battleId);
      const conn = room?.connections.get(connId);
      if (!room || !conn || conn.uid !== uid) {
        return { ok: false, status: 404, error: "Realtime session expired" };
      }
      conn.lastActivityAtMs = Date.now();
      conn.lastPongAtMs = Date.now();

      const batch = Array.isArray(msg) ? msg : [msg];
      for (const item of batch) {
        if (item && typeof item === "object") {
          await processRoomClientMessage(room, conn, item);
        }
      }
      const events = conn.httpInbox.splice(0).map((e) => e.data);
      return { ok: true, events, serverNowMs: Date.now() };
    },

    leaveRoomFromHttp({ battleId, connId, uid }) {
      const room = rooms.get(battleId);
      const conn = room?.connections.get(connId);
      if (room && conn && conn.uid === uid) {
        cleanupConnection(conn);
      }
    },

    getStats() {
      let totalConnections = 0;
      for (const room of rooms.values()) {
        totalConnections += room.connections.size;
      }
      return {
        activeRooms: rooms.size,
        totalConnections,
      };
    },

    async close() {
      clearInterval(heartbeat);
      for (const room of rooms.values()) {
        for (const conn of room.connections.values()) {
          if (conn.ws && conn.ws.readyState === WebSocket.OPEN) {
            try {
              conn.ws.close(1001, "Server shutting down");
            } catch (_) {}
          }
          mediasoupSfuService.closePeer(room.battleId, conn.connId);
        }
        room.connections.clear();
      }
      rooms.clear();
      await new Promise<void>((resolve) => {
        try {
          wss.close(() => resolve());
        } catch (_) {
          resolve();
        }
      });
    },
  };
}
