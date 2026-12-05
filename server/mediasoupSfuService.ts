import fs from "fs";
import net from "net";
import path from "path";

export interface MediasoupCapabilityInfo {
  engine: "mediasoup";
  workerBinaryPresent: boolean;
  workerAlive: boolean;
  announcedIpConfigured: boolean;
  listenIp: string;
  portRange: { min: number; max: number } | null;
  externalSfuUrl: string;
  ready: boolean;
  reason?: string;
}

export interface SfuProducerInfo {
  producerId: string;
  connId: string;
  uid: string;
  slot: "A" | "B";
  kind: "audio" | "video";
  source: "camera" | "mic" | "microphone" | "screen";
}

interface PeerSfuState {
  transports: Map<string, any>;
  producers: Map<string, any>;
  consumers: Map<string, any>;
}

interface RoomSfuState {
  router: any;
  peers: Map<string, PeerSfuState>;
  producersMeta: Map<string, SfuProducerInfo>;
}

interface ValidatedMediasoupConfig {
  valid: boolean;
  listenIp: string;
  announcedIp: string;
  minPort: number;
  maxPort: number;
  externalSfuUrl: string;
  reason?: string;
}

let workerInstance: any = null;
let workerInitPromise: Promise<any | null> | null = null;
let workerInitAttempted = false;
let workerInitError: string | null = null;
let warnedExternalSfuUrl = false;
const sfuRooms = new Map<string, RoomSfuState>();

const MEDIA_CODECS = [
  {
    kind: "audio",
    mimeType: "audio/opus",
    clockRate: 48000,
    channels: 2,
  },
  {
    kind: "video",
    mimeType: "video/VP8",
    clockRate: 90000,
    parameters: {
      "x-google-start-bitrate": 900,
    },
  },
  {
    kind: "video",
    mimeType: "video/H264",
    clockRate: 90000,
    parameters: {
      "packetization-mode": 1,
      "profile-level-id": "42e01f",
      "level-asymmetry-allowed": 1,
    },
  },
];

function resolveWorkerBinaryPath(): string {
  if (process.env.MEDIASOUP_WORKER_BIN) {
    return process.env.MEDIASOUP_WORKER_BIN.trim();
  }
  return path.join(
    process.cwd(),
    "node_modules",
    "mediasoup",
    "worker",
    "out",
    "Release",
    "mediasoup-worker"
  );
}

function isLoopbackOrWildcardAddress(value: string): boolean {
  const clean = value.trim().toLowerCase();
  return (
    clean === "127.0.0.1" ||
    clean === "::1" ||
    clean === "localhost" ||
    clean === "0.0.0.0" ||
    clean === "::"
  );
}

function isValidAnnouncedHostOrIp(value: string): boolean {
  if (!value) return false;
  if (net.isIP(value) !== 0) return true;
  // Allow valid public DNS hostname if not an IP literal
  return /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(value);
}

export function validateMediasoupConfig(): ValidatedMediasoupConfig {
  const externalSfuUrl = (process.env.MEDIASOUP_SFU_URL || "").trim();
  const listenIp = (process.env.MEDIASOUP_LISTEN_IP || "0.0.0.0").trim();
  const announcedIp = (process.env.MEDIASOUP_ANNOUNCED_IP || "").trim();
  const rawMinPort = (process.env.MEDIASOUP_MIN_PORT || "40000").trim();
  const rawMaxPort = (process.env.MEDIASOUP_MAX_PORT || "40100").trim();
  const minPort = Number(rawMinPort);
  const maxPort = Number(rawMaxPort);

  if (externalSfuUrl) {
    if (!warnedExternalSfuUrl) {
      warnedExternalSfuUrl = true;
      console.warn(
        "[mediasoup] MEDIASOUP_SFU_URL is set, but remote external SFU gateway mode is not supported in this build. Unset MEDIASOUP_SFU_URL and run the in-process worker on VPS."
      );
    }
    return {
      valid: false,
      listenIp,
      announcedIp,
      minPort: 40000,
      maxPort: 40100,
      externalSfuUrl,
      reason:
        "External MEDIASOUP_SFU_URL mode is unsupported; unset MEDIASOUP_SFU_URL to use the in-process VPS worker.",
    };
  }

  if (net.isIP(listenIp) === 0) {
    return {
      valid: false,
      listenIp,
      announcedIp,
      minPort: 40000,
      maxPort: 40100,
      externalSfuUrl: "",
      reason: `Invalid MEDIASOUP_LISTEN_IP (${listenIp || "empty"}); expected an IPv4/IPv6 bind address such as 0.0.0.0`,
    };
  }

  if (!announcedIp) {
    return {
      valid: false,
      listenIp,
      announcedIp: "",
      minPort: 40000,
      maxPort: 40100,
      externalSfuUrl: "",
      reason: "MEDIASOUP_ANNOUNCED_IP not set (required for remote WebRTC clients on VPS)",
    };
  }

  if (!isValidAnnouncedHostOrIp(announcedIp)) {
    return {
      valid: false,
      listenIp,
      announcedIp,
      minPort: 40000,
      maxPort: 40100,
      externalSfuUrl: "",
      reason: "Invalid MEDIASOUP_ANNOUNCED_IP; must be a valid public IPv4/IPv6 or hostname",
    };
  }

  const allowLoopback =
    process.env.NODE_ENV !== "production" && process.env.MEDIASOUP_ALLOW_LOCALHOST === "true";
  if (isLoopbackOrWildcardAddress(announcedIp) && !allowLoopback) {
    return {
      valid: false,
      listenIp,
      announcedIp,
      minPort: 40000,
      maxPort: 40100,
      externalSfuUrl: "",
      reason:
        "MEDIASOUP_ANNOUNCED_IP cannot be a loopback/wildcard address (127.0.0.1/0.0.0.0/localhost) for production clients",
    };
  }

  if (
    !Number.isInteger(minPort) ||
    !Number.isInteger(maxPort) ||
    minPort < 1024 ||
    maxPort > 65535 ||
    maxPort <= minPort
  ) {
    return {
      valid: false,
      listenIp,
      announcedIp,
      minPort: 40000,
      maxPort: 40100,
      externalSfuUrl: "",
      reason:
        "Invalid MEDIASOUP_MIN_PORT / MEDIASOUP_MAX_PORT; must be integers satisfying 1024 <= minPort < maxPort <= 65535",
    };
  }

  return {
    valid: true,
    listenIp,
    announcedIp,
    minPort,
    maxPort,
    externalSfuUrl: "",
  };
}

export function getMediasoupCapabilityInfo(): MediasoupCapabilityInfo {
  const cfg = validateMediasoupConfig();
  const workerBinaryPath = resolveWorkerBinaryPath();
  const workerBinaryPresent = fs.existsSync(workerBinaryPath);
  const workerAlive = Boolean(workerInstance && !workerInstance.closed);

  if (cfg.externalSfuUrl || !cfg.valid) {
    return {
      engine: "mediasoup",
      workerBinaryPresent,
      workerAlive,
      announcedIpConfigured: Boolean(cfg.announcedIp),
      listenIp: cfg.listenIp,
      portRange: cfg.valid ? { min: cfg.minPort, max: cfg.maxPort } : null,
      externalSfuUrl: "",
      ready: false,
      reason: cfg.reason,
    };
  }

  if (!workerBinaryPresent) {
    return {
      engine: "mediasoup",
      workerBinaryPresent: false,
      workerAlive: false,
      announcedIpConfigured: true,
      listenIp: cfg.listenIp,
      portRange: { min: cfg.minPort, max: cfg.maxPort },
      externalSfuUrl: "",
      ready: false,
      reason: `mediasoup-worker native binary not present at ${workerBinaryPath}`,
    };
  }

  if (workerInitAttempted && !workerAlive && workerInitError) {
    return {
      engine: "mediasoup",
      workerBinaryPresent: true,
      workerAlive: false,
      announcedIpConfigured: true,
      listenIp: cfg.listenIp,
      portRange: { min: cfg.minPort, max: cfg.maxPort },
      externalSfuUrl: "",
      ready: false,
      reason: workerInitError,
    };
  }

  return {
    engine: "mediasoup",
    workerBinaryPresent: true,
    workerAlive,
    announcedIpConfigured: true,
    listenIp: cfg.listenIp,
    portRange: { min: cfg.minPort, max: cfg.maxPort },
    externalSfuUrl: "",
    ready: workerInitAttempted ? workerAlive : true,
    ...(!workerAlive && workerInitAttempted ? { reason: "mediasoup worker is not running" } : {}),
  };
}

async function ensureWorker(): Promise<any | null> {
  const cfg = validateMediasoupConfig();
  const workerBinaryPath = resolveWorkerBinaryPath();
  const workerBinaryPresent = fs.existsSync(workerBinaryPath);
  if (!cfg.valid || !workerBinaryPresent) {
    workerInitAttempted = true;
    workerInitError = cfg.valid
      ? `mediasoup-worker native binary not present at ${workerBinaryPath}`
      : cfg.reason || "Invalid mediasoup config";
    return null;
  }

  if (workerInstance && !workerInstance.closed) return workerInstance;
  if (workerInitPromise) return workerInitPromise;

  workerInitPromise = (async () => {
    workerInitAttempted = true;
    try {
      const mediasoup: any = await import("mediasoup");
      const worker = await mediasoup.createWorker({
        logLevel: "warn",
        rtcMinPort: cfg.minPort,
        rtcMaxPort: cfg.maxPort,
      });
      worker.on("died", (err?: any) => {
        console.error("[mediasoup] Worker exited unexpectedly; resetting rooms:", err?.message || err || "unknown");
        workerInstance = null;
        workerInitError = "mediasoup worker exited unexpectedly";
        sfuRooms.clear();
      });
      workerInstance = worker;
      workerInitError = null;
      console.log(
        `[mediasoup] Worker ready (pid=${worker.pid ?? "unknown"}, listenIp=${cfg.listenIp}, announcedIp=${cfg.announcedIp}, ports=${cfg.minPort}-${cfg.maxPort})`
      );
      return worker;
    } catch (err: any) {
      workerInitError = err?.message || String(err);
      console.error("[mediasoup] Worker initialization failed:", workerInitError);
      return null;
    } finally {
      workerInitPromise = null;
    }
  })();

  return workerInitPromise;
}

async function ensureRoom(battleId: string): Promise<RoomSfuState | null> {
  const existing = sfuRooms.get(battleId);
  if (existing) return existing;

  const worker = await ensureWorker();
  if (!worker) return null;

  const router = await worker.createRouter({ mediaCodecs: MEDIA_CODECS });
  const state: RoomSfuState = {
    router,
    peers: new Map(),
    producersMeta: new Map(),
  };
  sfuRooms.set(battleId, state);
  return state;
}

function getOrCreatePeer(room: RoomSfuState, connId: string): PeerSfuState {
  let peer = room.peers.get(connId);
  if (!peer) {
    peer = {
      transports: new Map(),
      producers: new Map(),
      consumers: new Map(),
    };
    room.peers.set(connId, peer);
  }
  return peer;
}

export const mediasoupSfuService = {
  getCapabilityInfo: getMediasoupCapabilityInfo,

  async initWorker(): Promise<boolean> {
    const cap = getMediasoupCapabilityInfo();
    const cfg = validateMediasoupConfig();
    if (!cfg.valid) {
      workerInitAttempted = true;
      workerInitError = cfg.reason || "Invalid mediasoup config";
      console.warn(`[mediasoup] SFU disabled: ${workerInitError}`);
      return false;
    }
    if (!cap.workerBinaryPresent) {
      workerInitAttempted = true;
      workerInitError = cap.reason || "mediasoup-worker binary not found";
      console.warn(`[mediasoup] SFU disabled: ${workerInitError}`);
      return false;
    }
    const worker = await ensureWorker();
    return Boolean(worker && !worker.closed);
  },

  async shutdown(): Promise<void> {
    for (const [battleId, room] of sfuRooms.entries()) {
      for (const peer of room.peers.values()) {
        for (const consumer of peer.consumers.values()) {
          try {
            consumer.close();
          } catch (_) {}
        }
        for (const producer of peer.producers.values()) {
          try {
            producer.close();
          } catch (_) {}
        }
        for (const transport of peer.transports.values()) {
          try {
            transport.close();
          } catch (_) {}
        }
      }
      try {
        room.router.close();
      } catch (_) {}
      sfuRooms.delete(battleId);
    }

    if (workerInstance && !workerInstance.closed) {
      try {
        workerInstance.close();
      } catch (_) {}
    }
    workerInstance = null;
    workerInitPromise = null;
  },

  async getRouterRtpCapabilities(battleId: string): Promise<any> {
    const room = await ensureRoom(battleId);
    if (!room) {
      throw new Error(workerInitError || "mediasoup SFU worker is unavailable");
    }
    return room.router.rtpCapabilities;
  },

  listProducers(battleId: string): SfuProducerInfo[] {
    const room = sfuRooms.get(battleId);
    if (!room) return [];
    return Array.from(room.producersMeta.values());
  },

  async createWebRtcTransport(
    battleId: string,
    connId: string,
    direction: "send" | "recv"
  ): Promise<any> {
    const cfg = validateMediasoupConfig();
    if (!cfg.valid) {
      throw new Error(cfg.reason || "mediasoup SFU configuration is invalid");
    }

    const room = await ensureRoom(battleId);
    if (!room) throw new Error(workerInitError || "mediasoup SFU worker is unavailable");

    const transport = await room.router.createWebRtcTransport({
      listenInfos: [
        { protocol: "udp", ip: cfg.listenIp, announcedAddress: cfg.announcedIp },
        { protocol: "tcp", ip: cfg.listenIp, announcedAddress: cfg.announcedIp },
      ],
      enableUdp: true,
      enableTcp: true,
      preferUdp: true,
      initialAvailableOutgoingBitrate: 1_200_000,
      appData: { connId, direction },
    });

    transport.on("icestatechange", (iceState: string) => {
      if (iceState === "disconnected" || iceState === "closed") {
        console.warn("[mediasoup] transport ICE state:", {
          battleId,
          connId,
          transportId: transport.id,
          direction,
          iceState,
        });
      }
    });

    transport.on("dtlsstatechange", (dtlsState: string) => {
      if (dtlsState === "failed" || dtlsState === "closed") {
        console.warn("[mediasoup] transport DTLS state:", {
          battleId,
          connId,
          transportId: transport.id,
          direction,
          dtlsState,
        });
      }
    });

    const peer = getOrCreatePeer(room, connId);
    peer.transports.set(transport.id, transport);

    return {
      id: transport.id,
      iceParameters: transport.iceParameters,
      iceCandidates: transport.iceCandidates,
      dtlsParameters: transport.dtlsParameters,
      sctpParameters: transport.sctpParameters,
    };
  },

  async connectWebRtcTransport(
    battleId: string,
    connId: string,
    transportId: string,
    dtlsParameters: any
  ): Promise<void> {
    const room = sfuRooms.get(battleId);
    const peer = room?.peers.get(connId);
    const transport = peer?.transports.get(transportId);
    if (!transport) throw new Error("Transport not found");
    try {
      await transport.connect({ dtlsParameters });
    } catch (err: any) {
      console.error("[mediasoup] connectWebRtcTransport failed:", {
        battleId,
        connId,
        transportId,
        error: err?.message || String(err),
      });
      throw err;
    }
  },

  async produce(params: {
    battleId: string;
    connId: string;
    uid: string;
    slot: "A" | "B";
    transportId: string;
    kind: "audio" | "video";
    rtpParameters: any;
    source?: "camera" | "mic" | "microphone" | "screen";
  }): Promise<{ producerId: string; producers: SfuProducerInfo[] }> {
    const room = sfuRooms.get(params.battleId);
    const peer = room?.peers.get(params.connId);
    const transport = peer?.transports.get(params.transportId);
    if (!room || !peer || !transport) throw new Error("Send transport not found");

    const source =
      params.source || (params.kind === "audio" ? "microphone" : "camera");
    try {
      // Deduplicate: close any existing producer for the same (slot, kind) before producing replacement track
      for (const [oldPid, oldMeta] of Array.from(room.producersMeta.entries())) {
        if (oldMeta.slot === params.slot && oldMeta.kind === params.kind) {
          room.producersMeta.delete(oldPid);
          const ownerPeer = room.peers.get(oldMeta.connId);
          const oldProducer = ownerPeer?.producers.get(oldPid);
          if (oldProducer) {
            try {
              oldProducer.close();
            } catch (_) {}
            ownerPeer?.producers.delete(oldPid);
          }
        }
      }

      const producer = await transport.produce({
        kind: params.kind,
        rtpParameters: params.rtpParameters,
        appData: {
          connId: params.connId,
          uid: params.uid,
          slot: params.slot,
          source,
        },
      });

      const info: SfuProducerInfo = {
        producerId: producer.id,
        connId: params.connId,
        uid: params.uid,
        slot: params.slot,
        kind: params.kind,
        source,
      };

      peer.producers.set(producer.id, producer);
      room.producersMeta.set(producer.id, info);

      const cleanupMeta = () => {
        peer.producers.delete(producer.id);
        room.producersMeta.delete(producer.id);
      };
      producer.on("transportclose", cleanupMeta);
      producer.on("@close", cleanupMeta);

      return {
        producerId: producer.id,
        producers: Array.from(room.producersMeta.values()),
      };
    } catch (err: any) {
      console.error("[mediasoup] produce failed:", {
        battleId: params.battleId,
        connId: params.connId,
        slot: params.slot,
        kind: params.kind,
        source,
        error: err?.message || String(err),
      });
      throw err;
    }
  },

  async pauseProducer(
    battleId: string,
    connId: string,
    producerId: string
  ): Promise<void> {
    const room = sfuRooms.get(battleId);
    const producer = room?.peers.get(connId)?.producers.get(producerId);
    if (producer && !producer.closed) {
      await producer.pause();
    }
  },

  async resumeProducer(
    battleId: string,
    connId: string,
    producerId: string
  ): Promise<void> {
    const room = sfuRooms.get(battleId);
    const producer = room?.peers.get(connId)?.producers.get(producerId);
    if (producer && !producer.closed) {
      await producer.resume();
    }
  },

  async closeProducer(
    battleId: string,
    connId: string,
    producerId: string
  ): Promise<SfuProducerInfo[]> {
    const room = sfuRooms.get(battleId);
    if (!room) return [];
    const peer = room.peers.get(connId);
    const producer = peer?.producers.get(producerId);
    if (producer) {
      try {
        producer.close();
      } catch (_) {}
      peer?.producers.delete(producerId);
    }
    room.producersMeta.delete(producerId);
    return Array.from(room.producersMeta.values());
  },

  async consume(params: {
    battleId: string;
    viewerConnId: string;
    transportId: string;
    producerId: string;
    rtpCapabilities: any;
  }): Promise<any> {
    const room = sfuRooms.get(params.battleId);
    if (!room) throw new Error("Battle SFU room not found");
    const peer = room.peers.get(params.viewerConnId);
    const transport = peer?.transports.get(params.transportId);
    if (!peer || !transport) throw new Error("Receive transport not found");

    if (!room.producersMeta.has(params.producerId)) {
      throw new Error("Producer not found or already closed");
    }

    if (
      !room.router.canConsume({
        producerId: params.producerId,
        rtpCapabilities: params.rtpCapabilities,
      })
    ) {
      throw new Error("Client RTP capabilities cannot consume producer");
    }

    try {
      // Prevent duplicate consumers for the same (viewerConnId, producerId)
      for (const [existingCid, existingConsumer] of Array.from(peer.consumers.entries())) {
        if (existingConsumer.producerId === params.producerId) {
          try {
            existingConsumer.close();
          } catch (_) {}
          peer.consumers.delete(existingCid);
        }
      }

      const consumer = await transport.consume({
        producerId: params.producerId,
        rtpCapabilities: params.rtpCapabilities,
        paused: true,
      });

      peer.consumers.set(consumer.id, consumer);
      consumer.on("transportclose", () => peer.consumers.delete(consumer.id));
      consumer.on("producerclose", () => peer.consumers.delete(consumer.id));

      const meta = room.producersMeta.get(params.producerId);

      return {
        id: consumer.id,
        producerId: params.producerId,
        kind: consumer.kind,
        rtpParameters: consumer.rtpParameters,
        type: consumer.type,
        producerPaused: consumer.producerPaused,
        slot: meta?.slot,
        source: meta?.source,
      };
    } catch (err: any) {
      console.error("[mediasoup] consume failed:", {
        battleId: params.battleId,
        viewerConnId: params.viewerConnId,
        producerId: params.producerId,
        error: err?.message || String(err),
      });
      throw err;
    }
  },

  async resumeConsumer(
    battleId: string,
    connId: string,
    consumerId: string
  ): Promise<void> {
    const room = sfuRooms.get(battleId);
    const consumer = room?.peers.get(connId)?.consumers.get(consumerId);
    if (consumer) {
      await consumer.resume();
    }
  },

  async setPreferredLayers(
    battleId: string,
    connId: string,
    consumerId: string,
    spatialLayer: number,
    temporalLayer?: number
  ): Promise<void> {
    const room = sfuRooms.get(battleId);
    const consumer = room?.peers.get(connId)?.consumers.get(consumerId);
    if (consumer && consumer.kind === "video") {
      await consumer.setPreferredLayers({
        spatialLayer,
        temporalLayer: temporalLayer ?? 2,
      });
    }
  },

  closePeer(battleId: string, connId: string): { removedProducerIds: string[]; remainingProducers: SfuProducerInfo[] } {
    const room = sfuRooms.get(battleId);
    if (!room) return { removedProducerIds: [], remainingProducers: [] };

    const peer = room.peers.get(connId);
    const removedProducerIds: string[] = [];

    if (peer) {
      for (const [pid, producer] of peer.producers) {
        removedProducerIds.push(pid);
        room.producersMeta.delete(pid);
        try {
          producer.close();
        } catch (_) {}
      }
      for (const consumer of peer.consumers.values()) {
        try {
          consumer.close();
        } catch (_) {}
      }
      for (const transport of peer.transports.values()) {
        try {
          transport.close();
        } catch (_) {}
      }
      room.peers.delete(connId);
    }

    const remainingProducers = Array.from(room.producersMeta.values());
    if (room.peers.size === 0) {
      try {
        room.router.close();
      } catch (_) {}
      sfuRooms.delete(battleId);
    }

    return { removedProducerIds, remainingProducers };
  },

  closeRoom(battleId: string): void {
    const room = sfuRooms.get(battleId);
    if (!room) return;
    for (const peer of room.peers.values()) {
      for (const consumer of peer.consumers.values()) {
        try {
          consumer.close();
        } catch (_) {}
      }
      for (const producer of peer.producers.values()) {
        try {
          producer.close();
        } catch (_) {}
      }
      for (const transport of peer.transports.values()) {
        try {
          transport.close();
        } catch (_) {}
      }
    }
    room.producersMeta.clear();
    room.peers.clear();
    try {
      room.router.close();
    } catch (_) {}
    sfuRooms.delete(battleId);
  },
};

