import type { Express, Request, Response } from "express";
import type { Firestore } from "firebase-admin/firestore";
import { getResolvedIceServers } from "../api/webrtc/ice-servers.js";
import { mediasoupSfuService } from "./mediasoupSfuService.js";
import type { BattleRealtimeBridge } from "./battleRealtimeServer.js";
import { checkRateLimit, evaluateAppCheckHeader, getClientIp, sanitizeServerError } from "./securityUtils.js";

export interface BattleApiDeps {
  verifyAuthToken: (req: Request) => Promise<{ uid: string; email?: string; emailVerified?: boolean } | null>;
  getAdminDb: () => Firestore | null;
  getAdminApp?: () => any;
  isAdminEmail: (email?: string) => boolean;
  getRealtimeBridge: () => BattleRealtimeBridge | null;
}

const DEFAULT_REWARDS = {
  winnerBaseXp: 250,
  participantBaseXp: 90,
  drawXp: 140,
  judgeBonusXp: 60,
  streakBonusXp: 40,
  allowAudienceVotingDefault: true,
  audienceWeightInHybridPercent: 20,
};

function computeWeightedCriteriaScore(
  criteria: Array<{ id: string; maxScore?: number; weight: number }>,
  scoreMap: Record<string, number>
): number {
  if (!criteria || criteria.length === 0) return 0;
  const totalWeight = criteria.reduce((sum, c) => sum + (Number(c.weight) || 0), 0) || 100;
  let total = 0;
  for (const c of criteria) {
    const raw = Number(scoreMap?.[c.id] ?? 0);
    const maxS = Math.max(1, Number(c.maxScore) || 10);
    const clamped = Math.max(0, Math.min(maxS, raw));
    const normalized100 = (clamped / maxS) * 100;
    total += normalized100 * ((Number(c.weight) || 0) / totalWeight);
  }
  return Math.round(total * 10) / 10;
}

function computeAutomaticBattleMetrics(battle: any, audienceWeightPercent = 20) {
  const votesA = battle.audienceVotesA || 0;
  const votesB = battle.audienceVotesB || 0;
  const totalVotes = votesA + votesB;

  const scoreCompetitor = (comp: any, votes: number): number => {
    if (!comp) return 0;
    let base = 40;
    if (comp.ready) base += 12;
    if (comp.micActive || comp.camActive || comp.screenSharing) base += 14;
    if (comp.stageSummary && String(comp.stageSummary).trim().length > 10) base += 12;
    if (comp.submissionLink && String(comp.submissionLink).trim().length > 4) base += 12;
    if (comp.codeSnippet && String(comp.codeSnippet).trim().length > 10) base += 10;
    const clampedBase = Math.min(100, base);

    if (!battle.allowAudienceVoting || totalVotes === 0) {
      return Math.round(clampedBase * 10) / 10;
    }

    const audRatio = (votes / totalVotes) * 100;
    const audWeight = Math.min(35, Math.max(10, audienceWeightPercent)) / 100;
    const combined = clampedBase * (1 - audWeight) + audRatio * audWeight;
    return Math.round(combined * 10) / 10;
  };

  return {
    autoScoreA: scoreCompetitor(battle.competitorA, votesA),
    autoScoreB: scoreCompetitor(battle.competitorB, votesB),
  };
}

function buildEmptyServerProfile(uid: string, fullName?: string, username?: string, photoUrl?: string) {
  return {
    uid,
    fullName: fullName || "SwapSkill Competitor",
    username: username || "",
    photoUrl: photoUrl || "",
    battleXp: 0,
    totalBattles: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    winRate: 0,
    currentStreak: 0,
    bestStreak: 0,
    topCategories: [] as string[],
    badges: [] as string[],
    isVerifiedJudge: false,
    suspendedFromBattles: false,
    recentBattles: [] as any[],
    updatedAtMs: Date.now(),
  };
}

export function registerBattleApiRoutes(app: Express, deps: BattleApiDeps) {
  const enforceAppCheck = async (req: Request, res: Response): Promise<boolean> => {
    const outcome = await evaluateAppCheckHeader(req, deps.getAdminApp?.());
    if (!outcome.allowed) {
      res.status(outcome.statusCode || 401).json({
        error: outcome.error || "App Check verification failed.",
      });
      return false;
    }
    return true;
  };

  // 1. Media configuration & pluggable mediasoup SFU / TURN WebRTC negotiation details
  app.get("/api/battles/:battleId/media-config", async (req: Request, res: Response) => {
    try {
      const authUser = await deps.verifyAuthToken(req);
      if (!authUser) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      const rate = checkRateLimit(`battle-media:${authUser.uid}:${getClientIp(req)}`, 40, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many media config requests." });
      }
      if (!(await enforceAppCheck(req, res))) return;

      const battleId = String(req.params.battleId || "").trim();
      if (!battleId || !/^[a-zA-Z0-9_-]+$/.test(battleId)) {
        return res.status(400).json({ error: "Invalid battleId" });
      }

      const iceResolution = getResolvedIceServers();
      let sfuCap = mediasoupSfuService.getCapabilityInfo();
      if (sfuCap.ready && !sfuCap.workerAlive) {
        await mediasoupSfuService.initWorker();
        sfuCap = mediasoupSfuService.getCapabilityInfo();
      }
      const sfuOperational = Boolean(sfuCap.ready && sfuCap.workerAlive);

      let roleHint = String(req.query.role || "spectator");
      let isCompetitor = roleHint === "competitorA" || roleHint === "competitorB";

      const adminDb = deps.getAdminDb();
      if (adminDb) {
        try {
          const snap = await Promise.race([
            adminDb.collection("battles").doc(battleId).get(),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
          ]);
          if (snap && snap.exists) {
            const b = snap.data() as any;
            if (b.creatorId === authUser.uid) {
              roleHint = "competitorA";
              isCompetitor = true;
            } else if (b.opponentId === authUser.uid) {
              roleHint = "competitorB";
              isCompetitor = true;
            } else if (Array.isArray(b.judgeIds) && b.judgeIds.includes(authUser.uid)) {
              roleHint = "judge";
              isCompetitor = false;
            } else if (deps.isAdminEmail(authUser.email)) {
              roleHint = "admin";
              isCompetitor = false;
            } else if (b.visibility === "private") {
              return res.status(403).json({ error: "Forbidden: private Skill Battle access restricted." });
            } else {
              roleHint = "spectator";
              isCompetitor = false;
            }
          }
        } catch (_) {}
      }

      if (sfuOperational) {
        return res.status(200).json({
          mode: "mediasoup_sfu",
          wsPath: "/ws/battles",
          role: roleHint,
          canPublish: isCompetitor,
          iceServers: iceResolution.iceServers,
          capabilities: {
            sfuEngine: "mediasoup",
            sfuConfigured: true,
            mediasoupWorkerPresent: sfuCap.workerBinaryPresent,
            workerAlive: sfuCap.workerAlive,
            portRange: sfuCap.portRange,
            simulcast: true,
            adaptiveBitrate: true,
            turnEnabled: iceResolution.turnEnabled,
          },
        });
      }

      return res.status(200).json({
        mode: "ws_webrtc_relay",
        wsPath: "/ws/battles",
        role: roleHint,
        canPublish: isCompetitor,
        maxDirectPeers: 25,
        iceServers: iceResolution.iceServers,
        capabilities: {
          sfuEngine: "mediasoup",
          sfuConfigured: false,
          mediasoupWorkerPresent: sfuCap.workerBinaryPresent,
          workerAlive: sfuCap.workerAlive,
          sfuReason: sfuCap.reason || "MEDIASOUP_ANNOUNCED_IP not configured",
          reason: sfuCap.reason || "MEDIASOUP_ANNOUNCED_IP not configured",
          simulcast: false,
          adaptiveBitrate: true,
          turnEnabled: iceResolution.turnEnabled,
          sfuEnvHints: [
            "MEDIASOUP_LISTEN_IP",
            "MEDIASOUP_ANNOUNCED_IP",
            "MEDIASOUP_MIN_PORT",
            "MEDIASOUP_MAX_PORT",
          ],
        },
      });
    } catch (err: any) {
      console.error("[/api/battles/:battleId/media-config Error]:", err);
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to load battle media config") });
    }
  });

  // 2. Reliable Battle Chat History Fetch (Room + DB fallback)
  app.get("/api/battles/:battleId/messages", async (req: Request, res: Response) => {
    try {
      const authUser = await deps.verifyAuthToken(req);
      if (!authUser) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      const rate = checkRateLimit(`battle-msgs-get:${authUser.uid}:${getClientIp(req)}`, 60, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many message history requests." });
      }
      if (!(await enforceAppCheck(req, res))) return;
      const battleId = String(req.params.battleId || "").trim();
      if (!battleId || !/^[a-zA-Z0-9_-]+$/.test(battleId)) {
        return res.status(400).json({ error: "Invalid battleId" });
      }

      const adminDb = deps.getAdminDb();
      if (adminDb) {
        const bSnap = await adminDb.collection("battles").doc(battleId).get().catch(() => null);
        if (bSnap && bSnap.exists) {
          const b = bSnap.data() as any;
          if (b.visibility === "private") {
            const allowed =
              deps.isAdminEmail(authUser.email) ||
              b.creatorId === authUser.uid ||
              b.opponentId === authUser.uid ||
              (Array.isArray(b.judgeIds) && b.judgeIds.includes(authUser.uid)) ||
              (Array.isArray(b.participantIds) && b.participantIds.includes(authUser.uid));
            if (!allowed) {
              return res.status(403).json({ error: "Forbidden: private Skill Battle messages restricted." });
            }
          }
        }
      }

      const bridge = deps.getRealtimeBridge();
      const messages = bridge ? bridge.getChatHistory(battleId) : [];

      return res.status(200).json({ ok: true, messages });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to load messages") });
    }
  });

  // 3. Reliable HTTP Chat Post Fallback (Persists & broadcasts into WS room immediately)
  app.post("/api/battles/:battleId/messages", async (req: Request, res: Response) => {
    try {
      const authUser = await deps.verifyAuthToken(req);
      if (!authUser) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      const rate = checkRateLimit(`battle-msgs-post:${authUser.uid}:${getClientIp(req)}`, 60, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many battle messages sent." });
      }
      if (!(await enforceAppCheck(req, res))) return;
      const battleId = String(req.params.battleId || "").trim();
      if (!battleId || !/^[a-zA-Z0-9_-]+$/.test(battleId)) {
        return res.status(400).json({ error: "Invalid battleId" });
      }
      const bridge = deps.getRealtimeBridge();
      if (!bridge) {
        return res.status(503).json({ error: "Realtime bridge initializing" });
      }

      const result = await bridge.postChatMessageFromHttp({
        battleId,
        uid: authUser.uid,
        email: authUser.email,
        displayName: String(req.body?.displayName || "SwapSkill Member"),
        photoUrl: typeof req.body?.photoUrl === "string" ? req.body.photoUrl : "",
        roleHint: typeof req.body?.roleHint === "string" ? req.body.roleHint : undefined,
        text: String(req.body?.text || ""),
        clientMsgId: typeof req.body?.clientMsgId === "string" ? req.body.clientMsgId : undefined,
        replyTo: req.body?.replyTo,
      });

      if (!result.ok) {
        const errRes = result as { ok: false; status: number; error: string };
        return res.status(errRes.status).json({ error: errRes.error });
      }

      return res.status(200).json({ ok: true, msg: result.msg });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to post chat message") });
    }
  });

  // 4. Live Vote Sync Broadcast Helper (reads authoritative vote counts from Firestore)
  app.post("/api/battles/:battleId/vote-sync", async (req: Request, res: Response) => {
    try {
      const authUser = await deps.verifyAuthToken(req);
      if (!authUser) return res.status(401).json({ error: "Unauthorized" });
      const rate = checkRateLimit(`battle-vote-sync:${authUser.uid}:${getClientIp(req)}`, 40, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many vote sync requests." });
      }
      if (!(await enforceAppCheck(req, res))) return;
      const battleId = String(req.params.battleId || "").trim();
      if (!battleId || !/^[a-zA-Z0-9_-]+$/.test(battleId)) {
        return res.status(400).json({ error: "Invalid battleId" });
      }

      const adminDb = deps.getAdminDb();
      if (!adminDb) {
        return res.status(503).json({ error: "Authoritative database required for vote sync." });
      }

      const [bSnap, voteSnap] = await Promise.all([
        adminDb.collection("battles").doc(battleId).get(),
        adminDb.collection("battleVotes").doc(`${battleId}_${authUser.uid}`).get(),
      ]);
      if (!bSnap.exists) {
        return res.status(404).json({ error: "Battle record not found." });
      }

      const b = bSnap.data() as any;
      const isParticipantOrAdmin =
        deps.isAdminEmail(authUser.email) ||
        b.creatorId === authUser.uid ||
        b.opponentId === authUser.uid ||
        (Array.isArray(b.judgeIds) && b.judgeIds.includes(authUser.uid));

      if (!voteSnap.exists && !isParticipantOrAdmin) {
        return res.status(403).json({ error: "Forbidden: valid vote or participant role required." });
      }

      const authVotesA = Number(b.audienceVotesA ?? 0);
      const authVotesB = Number(b.audienceVotesB ?? 0);
      const bridge = deps.getRealtimeBridge();
      if (bridge && Number.isFinite(authVotesA) && Number.isFinite(authVotesB)) {
        bridge.broadcastVoteUpdate(battleId, authVotesA, authVotesB);
      }
      return res.status(200).json({ ok: true, audienceVotesA: authVotesA, audienceVotesB: authVotesB });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeServerError(err, "Vote sync error") });
    }
  });

  // 4b. Zero-Quota HTTP Realtime Signaling Bridge (Fallback when WS upgrade is blocked/dropped)
  app.post("/api/battles/:battleId/realtime/join", async (req: Request, res: Response) => {
    try {
      const authUser = await deps.verifyAuthToken(req);
      if (!authUser) return res.status(401).json({ error: "Unauthorized" });
      const rate = checkRateLimit(`battle-rt-join:${authUser.uid}:${getClientIp(req)}`, 40, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many realtime join requests." });
      }
      if (!(await enforceAppCheck(req, res))) return;
      const battleId = String(req.params.battleId || "").trim();
      const bridge = deps.getRealtimeBridge();
      if (!bridge) return res.status(503).json({ error: "Realtime bridge initializing" });

      const result = await bridge.joinRoomFromHttp({
        battleId,
        uid: authUser.uid,
        email: authUser.email,
        displayName: typeof req.body?.displayName === "string" ? req.body.displayName : undefined,
        photoUrl: typeof req.body?.photoUrl === "string" ? req.body.photoUrl : undefined,
        roleHint: typeof req.body?.roleHint === "string" ? req.body.roleHint : undefined,
        slotHint: typeof req.body?.slot === "string" ? req.body.slot : undefined,
        prevConnId: typeof req.body?.prevConnId === "string" ? req.body.prevConnId : undefined,
      });

      if (!result.ok) {
        const errRes = result as { ok: false; status: number; error: string };
        return res.status(errRes.status).json({ error: errRes.error });
      }
      return res.status(200).json({ ok: true, snapshot: result.snapshot });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to join realtime room") });
    }
  });

  app.get("/api/battles/:battleId/realtime/events", async (req: Request, res: Response) => {
    try {
      const authUser = await deps.verifyAuthToken(req);
      if (!authUser) return res.status(401).json({ error: "Unauthorized" });
      const rate = checkRateLimit(`battle-rt-events:${authUser.uid}:${getClientIp(req)}`, 240, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many realtime poll requests." });
      }
      if (!(await enforceAppCheck(req, res))) return;
      const battleId = String(req.params.battleId || "").trim();
      const connId = String(req.query.connId || "").trim();
      if (!connId) return res.status(400).json({ error: "Missing connId" });

      const bridge = deps.getRealtimeBridge();
      if (!bridge) return res.status(503).json({ error: "Realtime bridge initializing" });

      const result = bridge.pollRoomEventsFromHttp({
        battleId,
        connId,
        uid: authUser.uid,
      });
      if (!result.ok) {
        const errRes = result as { ok: false; status: number; error: string };
        return res.status(errRes.status).json({ error: errRes.error, expired: true });
      }
      return res.status(200).json(result);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to poll events") });
    }
  });

  app.post("/api/battles/:battleId/realtime/send", async (req: Request, res: Response) => {
    try {
      const authUser = await deps.verifyAuthToken(req);
      if (!authUser) return res.status(401).json({ error: "Unauthorized" });
      const rate = checkRateLimit(`battle-rt-send:${authUser.uid}:${getClientIp(req)}`, 240, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many realtime send requests." });
      }
      if (!(await enforceAppCheck(req, res))) return;
      const battleId = String(req.params.battleId || "").trim();
      const connId = String(req.body?.connId || "").trim();
      if (!connId) return res.status(400).json({ error: "Missing connId" });

      const bridge = deps.getRealtimeBridge();
      if (!bridge) return res.status(503).json({ error: "Realtime bridge initializing" });

      const payload = req.body?.messages ?? req.body?.msg;
      if (!payload) return res.status(400).json({ error: "Missing message payload" });

      const result = await bridge.handleMessageFromHttp({
        battleId,
        connId,
        uid: authUser.uid,
        msg: payload,
      });
      if (!result.ok) {
        const errRes = result as { ok: false; status: number; error: string };
        return res.status(errRes.status).json({ error: errRes.error, expired: true });
      }
      return res.status(200).json(result);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to transmit room event") });
    }
  });

  app.post("/api/battles/:battleId/realtime/leave", async (req: Request, res: Response) => {
    try {
      const authUser = await deps.verifyAuthToken(req);
      if (!authUser) return res.status(401).json({ error: "Unauthorized" });
      const rate = checkRateLimit(`battle-rt-leave:${authUser.uid}:${getClientIp(req)}`, 40, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many realtime leave requests." });
      }
      if (!(await enforceAppCheck(req, res))) return;
      const battleId = String(req.params.battleId || "").trim();
      const connId = String(req.body?.connId || "").trim();
      const bridge = deps.getRealtimeBridge();
      if (bridge && connId) {
        bridge.leaveRoomFromHttp({ battleId, connId, uid: authUser.uid });
      }
      return res.status(200).json({ ok: true });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to leave room") });
    }
  });

  // 5. Server-authoritative battle score calculation & finalization
  app.post("/api/battles/:battleId/finalize", async (req: Request, res: Response) => {
    try {
      const authUser = await deps.verifyAuthToken(req);
      if (!authUser) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      const rate = checkRateLimit(`battle-finalize:${authUser.uid}:${getClientIp(req)}`, 20, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many battle finalize requests." });
      }
      if (!(await enforceAppCheck(req, res))) return;

      const battleId = String(req.params.battleId || "").trim();
      if (!battleId || !/^[a-zA-Z0-9_-]+$/.test(battleId)) {
        return res.status(400).json({ error: "Invalid battleId" });
      }

      const adminDb = deps.getAdminDb();
      if (!adminDb) {
        return res.status(503).json({
          error: "Service unavailable: Authoritative database required for battle finalization.",
        });
      }

      let battle: any = null;
      let judgeScores: any[] = [];
      let rewardCfg: any = DEFAULT_REWARDS;

      const [bSnap, sSnap, cfgSnap] = await Promise.all([
        adminDb.collection("battles").doc(battleId).get(),
        adminDb.collection("battleScores").where("battleId", "==", battleId).get(),
        adminDb.collection("battleSettings").doc("config").get(),
      ]);
      if (bSnap.exists) {
        battle = { ...(bSnap.data() as any), id: bSnap.id };
      }
      if (!sSnap.empty) {
        judgeScores = sSnap.docs.map((d) => ({ ...(d.data() as any), id: d.id }));
      }
      if (cfgSnap.exists) {
        rewardCfg = { ...DEFAULT_REWARDS, ...((cfgSnap.data() as any)?.rewards || {}) };
      }

      if (!battle) {
        return res.status(404).json({ error: "Battle record not found." });
      }

      const isAdmin = deps.isAdminEmail(authUser.email);
      const isAuthorized =
        isAdmin ||
        battle.creatorId === authUser.uid ||
        battle.opponentId === authUser.uid ||
        (Array.isArray(battle.judgeIds) && battle.judgeIds.includes(authUser.uid));

      if (!isAuthorized) {
        return res.status(403).json({ error: "Forbidden: only battle judges, competitors, or admin can finalize." });
      }

      if (!battle.opponentId || !battle.competitorB) {
        return res.status(400).json({ error: "Cannot finalize a battle without an opponent." });
      }

      if (
        battle.judgingMethod === "human_judges" &&
        Array.isArray(battle.judgeIds) &&
        battle.judgeIds.length > 0 &&
        judgeScores.length === 0 &&
        !isAdmin
      ) {
        return res.status(400).json({
          error: "At least one assigned judge must submit their scorecard before finalizing.",
        });
      }

      const criteria = Array.isArray(battle.criteria) ? battle.criteria : [];
      const { autoScoreA, autoScoreB } = computeAutomaticBattleMetrics(
        battle,
        rewardCfg.audienceWeightInHybridPercent
      );

      let judgeScoreA = 0;
      let judgeScoreB = 0;

      if (judgeScores.length > 0) {
        const totalsA = judgeScores.map((s) =>
          typeof s.weightedTotalA === "number"
            ? s.weightedTotalA
            : computeWeightedCriteriaScore(criteria, s.competitorAScores || {})
        );
        const totalsB = judgeScores.map((s) =>
          typeof s.weightedTotalB === "number"
            ? s.weightedTotalB
            : computeWeightedCriteriaScore(criteria, s.competitorBScores || {})
        );
        judgeScoreA =
          Math.round((totalsA.reduce((a, b) => a + b, 0) / totalsA.length) * 10) / 10;
        judgeScoreB =
          Math.round((totalsB.reduce((a, b) => a + b, 0) / totalsB.length) * 10) / 10;
      }

      let finalScoreA = autoScoreA;
      let finalScoreB = autoScoreB;
      if (battle.judgingMethod === "human_judges" && judgeScores.length > 0) {
        finalScoreA = judgeScoreA;
        finalScoreB = judgeScoreB;
      } else if (battle.judgingMethod === "hybrid" && judgeScores.length > 0) {
        finalScoreA = Math.round((judgeScoreA * 0.65 + autoScoreA * 0.35) * 10) / 10;
        finalScoreB = Math.round((judgeScoreB * 0.65 + autoScoreB * 0.35) * 10) / 10;
      }

      const criteriaBreakdown = criteria.map((c: any) => {
        const sA =
          judgeScores.length > 0
            ? Math.round(
                (judgeScores.reduce(
                  (acc, sc) => acc + Number(sc.competitorAScores?.[c.id] ?? 0),
                  0
                ) /
                  judgeScores.length) *
                  10
              ) / 10
            : Math.round((autoScoreA / 10) * 10) / 10;
        const sB =
          judgeScores.length > 0
            ? Math.round(
                (judgeScores.reduce(
                  (acc, sc) => acc + Number(sc.competitorBScores?.[c.id] ?? 0),
                  0
                ) /
                  judgeScores.length) *
                  10
              ) / 10
            : Math.round((autoScoreB / 10) * 10) / 10;
        return {
          criterionId: c.id,
          label: c.label,
          weight: c.weight,
          scoreA: sA,
          scoreB: sB,
        };
      });

      const isDraw = Math.abs(finalScoreA - finalScoreB) < 0.05;
      const slotAWins = !isDraw && finalScoreA > finalScoreB;
      const winnerId = isDraw ? null : slotAWins ? battle.creatorId : battle.opponentId;
      const compAName = battle.competitorA?.name || battle.creatorName || "Competitor A";
      const compBName = battle.competitorB?.name || battle.opponentName || "Opponent";
      const winnerName = isDraw ? "Draw Match" : slotAWins ? compAName : compBName;
      const runnerUpId = isDraw ? null : slotAWins ? battle.opponentId : battle.creatorId;
      const runnerUpName = isDraw ? "" : slotAWins ? compBName : compAName;

      const now = Date.now();
      const baseComputedResult = {
        id: battleId,
        battleId,
        battleTitle: battle.title,
        category: battle.category,
        customSkill: battle.customSkill,
        judgingMethod: battle.judgingMethod,
        creatorId: battle.creatorId,
        opponentId: battle.opponentId,
        competitorAName: compAName,
        competitorAPhoto: battle.competitorA?.photoUrl || "",
        competitorBName: compBName,
        competitorBPhoto: battle.competitorB?.photoUrl || "",
        winnerId,
        winnerName,
        runnerUpId,
        runnerUpName,
        isDraw,
        finalScoreA,
        finalScoreB,
        judgeScoreA,
        judgeScoreB,
        autoScoreA,
        autoScoreB,
        audienceVotesA: battle.audienceVotesA || 0,
        audienceVotesB: battle.audienceVotesB || 0,
        criteriaBreakdown,
        judgeFeedbacks: judgeScores.map((s) => ({
          judgeId: s.judgeId,
          judgeName: s.judgeName,
          feedbackA: s.feedbackA || "",
          feedbackB: s.feedbackB || "",
          ...(s.overallNote ? { overallNote: s.overallNote } : {}),
        })),
        xpAwardedWinner: isDraw ? rewardCfg.drawXp : rewardCfg.winnerBaseXp,
        xpAwardedParticipant: rewardCfg.participantBaseXp,
        badgesUnlocked: {} as Record<string, string[]>,
        publishedBy: authUser.uid,
        publishedAtMs: now,
      };

      const computeProfileOutcome = (
        profile: any,
        outcome: "win" | "loss" | "draw",
        myScore: number,
        oppScore: number,
        oppName: string
      ) => {
        const nextTotal = (profile.totalBattles || 0) + 1;
        const nextWins = (profile.wins || 0) + (outcome === "win" ? 1 : 0);
        const nextLosses = (profile.losses || 0) + (outcome === "loss" ? 1 : 0);
        const nextDraws = (profile.draws || 0) + (outcome === "draw" ? 1 : 0);
        const nextStreak = outcome === "win" ? (profile.currentStreak || 0) + 1 : 0;
        const nextBestStreak = Math.max(profile.bestStreak || 0, nextStreak);
        const xpEarned =
          outcome === "draw"
            ? rewardCfg.drawXp
            : outcome === "win"
            ? rewardCfg.winnerBaseXp + (nextStreak >= 2 ? rewardCfg.streakBonusXp : 0)
            : rewardCfg.participantBaseXp;
        const nextXp = (profile.battleXp || 0) + xpEarned;

        const badgesSet = new Set<string>(profile.badges || []);
        const unlockedHere: string[] = [];
        const awardBadge = (id: string) => {
          if (!badgesSet.has(id)) {
            badgesSet.add(id);
            unlockedHere.push(id);
          }
        };
        if (nextWins >= 1) awardBadge("first_victory");
        if (nextStreak >= 3) awardBadge("win_streak_3");
        if (nextTotal >= 5) awardBadge("veteran_5");
        if (nextXp >= 1000) awardBadge("grandmaster_1000xp");

        const topCats = Array.from(new Set([battle.category, ...(profile.topCategories || [])])).slice(
          0,
          5
        );
        const historyEntry = {
          battleId: battle.id,
          title: battle.title,
          category: battle.category,
          opponentName: oppName,
          outcome,
          score: myScore,
          opponentScore: oppScore,
          xpEarned,
          completedAtMs: now,
        };

        return {
          xpEarned,
          unlockedHere,
          updatedProfile: {
            ...profile,
            battleXp: nextXp,
            totalBattles: nextTotal,
            wins: nextWins,
            losses: nextLosses,
            draws: nextDraws,
            winRate: nextTotal > 0 ? Math.round((nextWins / nextTotal) * 100) : 0,
            currentStreak: nextStreak,
            bestStreak: nextBestStreak,
            topCategories: topCats,
            badges: Array.from(badgesSet),
            recentBattles: [historyEntry, ...(profile.recentBattles || [])].slice(0, 12),
            lastBattleId: battle.id,
            updatedAtMs: now,
          },
        };
      };

      let adminPersisted = false;
      let persistedResult = baseComputedResult;
      if (adminDb) {
        try {
          const outcome = await adminDb.runTransaction(async (tx) => {
            const resultRef = adminDb.collection("battleResults").doc(battleId);
            const battleRef = adminDb.collection("battles").doc(battleId);
            const profARef = adminDb.collection("battleProfiles").doc(battle.creatorId);
            const profBRef = adminDb.collection("battleProfiles").doc(battle.opponentId);

            const [existingRes, profASnap, profBSnap] = await Promise.all([
              tx.get(resultRef),
              tx.get(profARef),
              tx.get(profBRef),
            ]);

            if (existingRes.exists) {
              return { alreadyFinalized: true, result: existingRes.data() };
            }

            const profA = profASnap.exists
              ? profASnap.data()
              : buildEmptyServerProfile(
                  battle.creatorId,
                  battle.creatorName,
                  battle.creatorUsername,
                  battle.creatorPhoto
                );
            const profB = profBSnap.exists
              ? profBSnap.data()
              : buildEmptyServerProfile(
                  battle.opponentId,
                  battle.opponentName || "Challenger",
                  battle.opponentUsername,
                  battle.opponentPhoto
                );

            const resA = computeProfileOutcome(
              profA,
              isDraw ? "draw" : slotAWins ? "win" : "loss",
              finalScoreA,
              finalScoreB,
              compBName
            );
            const resB = computeProfileOutcome(
              profB,
              isDraw ? "draw" : slotAWins ? "loss" : "win",
              finalScoreB,
              finalScoreA,
              compAName
            );

            const finalResult = {
              ...baseComputedResult,
              xpAwardedWinner: isDraw
                ? rewardCfg.drawXp
                : Math.max(resA.xpEarned, resB.xpEarned),
              badgesUnlocked: {
                [battle.creatorId]: resA.unlockedHere,
                [battle.opponentId]: resB.unlockedHere,
              },
            };

            tx.set(resultRef, finalResult);
            tx.update(battleRef, {
              status: "completed",
              endedAtMs: battle.endedAtMs || now,
              winnerId,
              winnerName,
              isDraw,
              finalScoreA,
              finalScoreB,
              updatedAtMs: now,
            });
            tx.set(profARef, resA.updatedProfile);
            tx.set(profBRef, resB.updatedProfile);
            tx.set(adminDb.collection("battleRewards").doc(`${battleId}_${battle.creatorId}`), {
              id: `${battleId}_${battle.creatorId}`,
              battleId,
              battleTitle: battle.title,
              userId: battle.creatorId,
              role: isDraw ? "draw" : slotAWins ? "winner" : "runner_up",
              xpEarned: resA.xpEarned,
              badgesGranted: resA.unlockedHere,
              category: battle.category,
              createdAtMs: now,
            });
            tx.set(adminDb.collection("battleRewards").doc(`${battleId}_${battle.opponentId}`), {
              id: `${battleId}_${battle.opponentId}`,
              battleId,
              battleTitle: battle.title,
              userId: battle.opponentId,
              role: isDraw ? "draw" : slotAWins ? "runner_up" : "winner",
              xpEarned: resB.xpEarned,
              badgesGranted: resB.unlockedHere,
              category: battle.category,
              createdAtMs: now,
            });

            return { alreadyFinalized: false, result: finalResult };
          });

          if (outcome.alreadyFinalized) {
            return res.status(200).json({
              ok: true,
              result: outcome.result,
              adminPersisted: true,
              alreadyFinalized: true,
            });
          }
          persistedResult = outcome.result as any;
          adminPersisted = true;
        } catch (err: any) {
          console.warn("[BattleFinalize] Admin SDK persist skipped:", err?.message || err);
        }
      }

      const bridge = deps.getRealtimeBridge();
      if (bridge && adminPersisted) {
        bridge.broadcastBattleResult(battleId, persistedResult, "completed");
      }

      return res.status(200).json({
        ok: true,
        result: persistedResult,
        adminPersisted,
        requiresClientCommit: !adminPersisted,
      });
    } catch (err: any) {
      console.error("[/api/battles/:battleId/finalize Error]:", err);
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to finalize battle") });
    }
  });

  // 6. Competitor Surrender / Forfeit Endpoint (Awards opponent automatic victory)
  app.post("/api/battles/:battleId/surrender", async (req: Request, res: Response) => {
    try {
      const authUser = await deps.verifyAuthToken(req);
      if (!authUser) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      const rate = checkRateLimit(`battle-surrender:${authUser.uid}:${getClientIp(req)}`, 20, 60_000);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSeconds));
        return res.status(429).json({ error: "Too many battle surrender requests." });
      }
      if (!(await enforceAppCheck(req, res))) return;

      const battleId = String(req.params.battleId || "").trim();
      if (!battleId || !/^[a-zA-Z0-9_-]+$/.test(battleId)) {
        return res.status(400).json({ error: "Invalid battleId" });
      }

      const adminDb = deps.getAdminDb();
      if (!adminDb) {
        return res.status(503).json({
          error: "Service unavailable: Authoritative database required for battle surrender.",
        });
      }

      let battle: any = null;
      let rewardCfg: any = DEFAULT_REWARDS;

      const [bSnap, cfgSnap] = await Promise.all([
        adminDb.collection("battles").doc(battleId).get(),
        adminDb.collection("battleSettings").doc("config").get(),
      ]);
      if (bSnap.exists) {
        battle = { ...(bSnap.data() as any), id: bSnap.id };
      }
      if (cfgSnap.exists) {
        rewardCfg = { ...DEFAULT_REWARDS, ...((cfgSnap.data() as any)?.rewards || {}) };
      }

      if (!battle) {
        return res.status(404).json({ error: "Battle record not found." });
      }

      const isCreator = battle.creatorId === authUser.uid;
      const isOpponent = battle.opponentId === authUser.uid;
      if (!isCreator && !isOpponent) {
        return res.status(403).json({ error: "Only an active competitor can surrender this battle." });
      }

      if (!battle.opponentId || !battle.competitorB) {
        return res.status(400).json({ error: "Cannot surrender before an opponent joins." });
      }

      if (battle.status === "completed" || battle.status === "cancelled") {
        return res.status(400).json({ error: "This battle has already ended." });
      }

      const slotAWins = !isCreator; // Opponent wins when creator surrenders
      const winnerId = slotAWins ? battle.creatorId : battle.opponentId;
      const compAName = battle.competitorA?.name || battle.creatorName || "Competitor A";
      const compBName = battle.competitorB?.name || battle.opponentName || "Opponent";
      const winnerName = slotAWins ? compAName : compBName;
      const runnerUpId = isCreator ? battle.creatorId : battle.opponentId;
      const runnerUpName = isCreator ? compAName : compBName;

      const finalScoreA = slotAWins ? 100 : 0;
      const finalScoreB = slotAWins ? 0 : 100;
      const now = Date.now();

      const baseSurrenderResult = {
        id: battleId,
        battleId,
        battleTitle: battle.title,
        category: battle.category,
        customSkill: battle.customSkill,
        judgingMethod: battle.judgingMethod,
        creatorId: battle.creatorId,
        opponentId: battle.opponentId,
        competitorAName: compAName,
        competitorAPhoto: battle.competitorA?.photoUrl || "",
        competitorBName: compBName,
        competitorBPhoto: battle.competitorB?.photoUrl || "",
        winnerId,
        winnerName,
        runnerUpId,
        runnerUpName,
        isDraw: false,
        finalScoreA,
        finalScoreB,
        judgeScoreA: finalScoreA,
        judgeScoreB: finalScoreB,
        autoScoreA: finalScoreA,
        autoScoreB: finalScoreB,
        audienceVotesA: battle.audienceVotesA || 0,
        audienceVotesB: battle.audienceVotesB || 0,
        criteriaBreakdown: [],
        judgeFeedbacks: [
          {
            judgeId: "system",
            judgeName: "Arena Referee",
            feedbackA: isCreator ? "Forfeited the match." : "Awarded victory by opponent surrender.",
            feedbackB: isOpponent ? "Forfeited the match." : "Awarded victory by opponent surrender.",
            overallNote: `${runnerUpName} surrendered. ${winnerName} wins by forfeit.`,
          },
        ],
        xpAwardedWinner: rewardCfg.winnerBaseXp,
        xpAwardedParticipant: Math.round(rewardCfg.participantBaseXp * 0.5),
        badgesUnlocked: {} as Record<string, string[]>,
        endReason: "surrender" as const,
        surrenderedByUid: authUser.uid,
        surrenderedByName: runnerUpName,
        publishedBy: authUser.uid,
        publishedAtMs: now,
      };

      let adminPersisted = false;
      let persistedResult = baseSurrenderResult;

      if (adminDb) {
        try {
          const outcome = await adminDb.runTransaction(async (tx) => {
            const resultRef = adminDb.collection("battleResults").doc(battleId);
            const battleRef = adminDb.collection("battles").doc(battleId);
            const profARef = adminDb.collection("battleProfiles").doc(battle.creatorId);
            const profBRef = adminDb.collection("battleProfiles").doc(battle.opponentId);

            const [existingRes, profASnap, profBSnap] = await Promise.all([
              tx.get(resultRef),
              tx.get(profARef),
              tx.get(profBRef),
            ]);

            if (existingRes.exists) {
              return { alreadyFinalized: true, result: existingRes.data() };
            }

            const profA = profASnap.exists
              ? profASnap.data()
              : buildEmptyServerProfile(
                  battle.creatorId,
                  battle.creatorName,
                  battle.creatorUsername,
                  battle.creatorPhoto
                );
            const profB = profBSnap.exists
              ? profBSnap.data()
              : buildEmptyServerProfile(
                  battle.opponentId,
                  battle.opponentName || "Challenger",
                  battle.opponentUsername,
                  battle.opponentPhoto
                );

            const applySurrenderStats = (profile: any, won: boolean, oppName: string) => {
              const nextTotal = (profile.totalBattles || 0) + 1;
              const nextWins = (profile.wins || 0) + (won ? 1 : 0);
              const nextLosses = (profile.losses || 0) + (won ? 0 : 1);
              const nextStreak = won ? (profile.currentStreak || 0) + 1 : 0;
              const nextBestStreak = Math.max(profile.bestStreak || 0, nextStreak);
              const xpEarned = won
                ? rewardCfg.winnerBaseXp + (nextStreak >= 2 ? rewardCfg.streakBonusXp : 0)
                : Math.round(rewardCfg.participantBaseXp * 0.5);
              const nextXp = (profile.battleXp || 0) + xpEarned;

              const badgesSet = new Set<string>(profile.badges || []);
              const unlockedHere: string[] = [];
              const awardBadge = (id: string) => {
                if (!badgesSet.has(id)) {
                  badgesSet.add(id);
                  unlockedHere.push(id);
                }
              };
              if (nextWins >= 1) awardBadge("first_victory");
              if (nextStreak >= 3) awardBadge("win_streak_3");
              if (nextTotal >= 5) awardBadge("veteran_5");
              if (nextXp >= 1000) awardBadge("grandmaster_1000xp");

              const topCats = Array.from(
                new Set([battle.category, ...(profile.topCategories || [])])
              ).slice(0, 5);

              return {
                xpEarned,
                unlockedHere,
                updatedProfile: {
                  ...profile,
                  battleXp: nextXp,
                  totalBattles: nextTotal,
                  wins: nextWins,
                  losses: nextLosses,
                  winRate: nextTotal > 0 ? Math.round((nextWins / nextTotal) * 100) : 0,
                  currentStreak: nextStreak,
                  bestStreak: nextBestStreak,
                  topCategories: topCats,
                  badges: Array.from(badgesSet),
                  recentBattles: [
                    {
                      battleId: battle.id,
                      title: battle.title,
                      category: battle.category,
                      opponentName: oppName,
                      outcome: won ? "win" : "loss",
                      score: won ? 100 : 0,
                      opponentScore: won ? 0 : 100,
                      xpEarned,
                      completedAtMs: now,
                    },
                    ...(profile.recentBattles || []),
                  ].slice(0, 12),
                  lastBattleId: battle.id,
                  updatedAtMs: now,
                },
              };
            };

            const resA = applySurrenderStats(profA, slotAWins, compBName);
            const resB = applySurrenderStats(profB, !slotAWins, compAName);

            const finalResult = {
              ...baseSurrenderResult,
              xpAwardedWinner: slotAWins ? resA.xpEarned : resB.xpEarned,
              badgesUnlocked: {
                [battle.creatorId]: resA.unlockedHere,
                [battle.opponentId]: resB.unlockedHere,
              },
            };

            tx.set(resultRef, finalResult);
            tx.update(battleRef, {
              status: "completed",
              endedAtMs: now,
              winnerId,
              winnerName,
              isDraw: false,
              finalScoreA,
              finalScoreB,
              endReason: "surrender",
              surrenderedByUid: authUser.uid,
              surrenderedByName: runnerUpName,
              updatedAtMs: now,
            });
            tx.set(profARef, resA.updatedProfile);
            tx.set(profBRef, resB.updatedProfile);
            tx.set(adminDb.collection("battleRewards").doc(`${battleId}_${battle.creatorId}`), {
              id: `${battleId}_${battle.creatorId}`,
              battleId,
              battleTitle: battle.title,
              userId: battle.creatorId,
              role: slotAWins ? "winner" : "runner_up",
              xpEarned: resA.xpEarned,
              badgesGranted: resA.unlockedHere,
              category: battle.category,
              createdAtMs: now,
            });
            tx.set(adminDb.collection("battleRewards").doc(`${battleId}_${battle.opponentId}`), {
              id: `${battleId}_${battle.opponentId}`,
              battleId,
              battleTitle: battle.title,
              userId: battle.opponentId,
              role: slotAWins ? "runner_up" : "winner",
              xpEarned: resB.xpEarned,
              badgesGranted: resB.unlockedHere,
              category: battle.category,
              createdAtMs: now,
            });

            return { alreadyFinalized: false, result: finalResult };
          });

          if (outcome.alreadyFinalized) {
            return res.status(200).json({
              ok: true,
              result: outcome.result,
              adminPersisted: true,
              alreadyFinalized: true,
            });
          }
          persistedResult = outcome.result as any;
          adminPersisted = true;
        } catch (err: any) {
          console.warn("[BattleSurrender] Admin SDK persist skipped:", err?.message || err);
        }
      }

      const bridge = deps.getRealtimeBridge();
      if (bridge && adminPersisted) {
        bridge.broadcastBattleResult(battleId, persistedResult, "surrender");
      }

      return res.status(200).json({
        ok: true,
        result: persistedResult,
        adminPersisted,
        requiresClientCommit: !adminPersisted,
      });
    } catch (err: any) {
      console.error("[/api/battles/:battleId/surrender Error]:", err);
      return res.status(500).json({ error: sanitizeServerError(err, "Failed to surrender battle") });
    }
  });
}
