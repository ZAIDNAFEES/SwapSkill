import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { WebRTCService } from "../src/services/webrtcService";

interface FakeTrack {
  kind: "audio" | "video";
  id: string;
  readyState: "live" | "ended";
  enabled: boolean;
  muted?: boolean;
  listeners: Record<string, Array<() => void>>;
  addEventListener: (ev: string, cb: () => void) => void;
  stop: () => void;
}

function makeFakeTrack(kind: "audio" | "video", id: string, readyState: "live" | "ended" = "live"): FakeTrack {
  const track: FakeTrack = {
    kind,
    id,
    readyState,
    enabled: true,
    muted: false,
    listeners: {},
    addEventListener(ev: string, cb: () => void) {
      if (!track.listeners[ev]) track.listeners[ev] = [];
      track.listeners[ev].push(cb);
    },
    stop() {
      track.readyState = "ended";
    },
  };
  return track;
}

class MockMediaStream {
  private tracks: FakeTrack[];
  constructor(tracks: FakeTrack[] = []) {
    this.tracks = [...tracks];
  }
  getTracks() {
    return [...this.tracks];
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === "video");
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === "audio");
  }
  addTrack(t: FakeTrack) {
    if (!this.tracks.some((x) => x.id === t.id)) {
      this.tracks.push(t);
    }
  }
  removeTrack(t: FakeTrack) {
    this.tracks = this.tracks.filter((x) => x !== t);
  }
  get active() {
    return this.tracks.some((t) => t.readyState !== "ended");
  }
}

class MockRTCSessionDescription {
  type: RTCSdpType;
  sdp: string;
  constructor(init: RTCSessionDescriptionInit) {
    this.type = init.type!;
    this.sdp = init.sdp || "";
  }
}

class MockRTCIceCandidate {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
  constructor(init: RTCIceCandidateInit) {
    this.candidate = init.candidate || "";
    this.sdpMid = init.sdpMid ?? null;
    this.sdpMLineIndex = init.sdpMLineIndex ?? null;
    this.usernameFragment = init.usernameFragment ?? null;
  }
}

interface MockPcConfig {
  replaceTrackDelayMs?: number;
  failReplaceTrack?: boolean;
  initialTransceivers?: Array<{ mid: string | null; kind: "audio" | "video"; direction?: RTCRtpTransceiverDirection }>;
}

function createMockPeerConnection(cfg: MockPcConfig = {}) {
  const senders: any[] = [];
  const transceivers: any[] = [];
  const addedIceCandidates: any[] = [];
  const operations: string[] = [];

  let offerCount = 0;
  let answerCount = 0;
  let setLocalCount = 0;
  let setRemoteCount = 0;
  let orphanAttemptedBeforeRemoteOffer = false;

  const makeSender = (kind: "audio" | "video") => {
    const sender: any = {
      track: null as FakeTrack | null,
      replaceTrack: async (track: FakeTrack | null) => {
        if (cfg.replaceTrackDelayMs) {
          await new Promise((r) => setTimeout(r, cfg.replaceTrackDelayMs));
        }
        if (cfg.failReplaceTrack && track?.kind === "video") {
          throw new Error("Simulated replaceTrack hardware failure");
        }
        sender.track = track;
        operations.push(`replaceTrack:${kind}:${track?.id ?? "null"}`);
      },
      setStreams: () => {},
      getParameters: () => ({ encodings: [{}] }),
      setParameters: async () => {},
    };
    return sender;
  };

  if (cfg.initialTransceivers) {
    for (const spec of cfg.initialTransceivers) {
      const sender = makeSender(spec.kind);
      const tr = {
        mid: spec.mid,
        direction: spec.direction || "sendrecv",
        currentDirection: "recvonly",
        receiver: { track: makeFakeTrack(spec.kind, `rx_${spec.kind}`) },
        sender,
      };
      senders.push(sender);
      transceivers.push(tr);
    }
  }

  const pc: any = {
    signalingState: "stable" as RTCSignalingState,
    connectionState: "new" as RTCPeerConnectionState,
    iceConnectionState: "new" as RTCIceConnectionState,
    iceGatheringState: "new" as RTCIceGatheringState,
    localDescription: null as RTCSessionDescriptionInit | null,
    remoteDescription: null as RTCSessionDescriptionInit | null,
    ontrack: null as any,
    onicecandidate: null as any,
    onicegatheringstatechange: null as any,
    onsignalingstatechange: null as any,
    onconnectionstatechange: null as any,
    oniceconnectionstatechange: null as any,
    getSenders: () => [...senders],
    getTransceivers: () => [...transceivers],
    addTransceiver(kind: "audio" | "video", init?: RTCRtpTransceiverInit) {
      const sender = makeSender(kind);
      const tr = {
        mid: null as string | null,
        direction: init?.direction || "sendrecv",
        currentDirection: null as any,
        receiver: { track: makeFakeTrack(kind, `rx_${kind}_${transceivers.length}`) },
        sender,
      };
      senders.push(sender);
      transceivers.push(tr);
      operations.push(`addTransceiver:${kind}`);
      return tr;
    },
    addTrack(track: FakeTrack, _stream: any) {
      // Detect if Answerer tried adding a track while orphan (mid=null) before remote offer assigned mids
      if (!pc.remoteDescription && cfg.initialTransceivers?.some((t) => t.mid === null)) {
        orphanAttemptedBeforeRemoteOffer = true;
      }
      const sender = makeSender(track.kind);
      sender.track = track;
      const existingMidNull = transceivers.find((t) => t.mid === null && t.receiver?.track?.kind === track.kind && !t.sender.track);
      if (existingMidNull) {
        existingMidNull.sender.track = track;
        return existingMidNull.sender;
      }
      const tr = {
        mid: String(transceivers.length),
        direction: "sendrecv",
        currentDirection: "sendrecv",
        receiver: { track: makeFakeTrack(track.kind, `rx_${track.kind}_${transceivers.length}`) },
        sender,
      };
      senders.push(sender);
      transceivers.push(tr);
      operations.push(`addTrack:${track.kind}:${track.id}`);
      return sender;
    },
    removeTrack(sender: any) {
      sender.track = null;
    },
    restartIce() {},
    async createOffer(opts?: RTCOfferOptions) {
      offerCount++;
      operations.push(`createOffer#${offerCount}`);
      const videoTr = transceivers.find((t) => t.receiver?.track?.kind === "video" || t.sender?.track?.kind === "video");
      const audioTr = transceivers.find((t) => t.receiver?.track?.kind === "audio" || t.sender?.track?.kind === "audio");
      const vDir = videoTr?.direction || (opts?.offerToReceiveVideo ? "recvonly" : "inactive");
      const aDir = audioTr?.direction || "sendrecv";
      const sdp = [
        "v=0",
        "o=- 1 1 IN IP4 127.0.0.1",
        "s=-",
        `m=audio 9 UDP/TLS/RTP/SAVPF 111`,
        `a=mid:0`,
        `a=${aDir}`,
        ...(opts?.offerToReceiveVideo || videoTr
          ? [
              `m=video 9 UDP/TLS/RTP/SAVPF 96`,
              `a=mid:1`,
              `a=${vDir}`,
              ...(videoTr?.sender?.track ? [`a=ssrc:1001 cname:cam_${videoTr.sender.track.id}`] : []),
            ]
          : []),
      ].join("\r\n");
      return { type: "offer" as const, sdp };
    },
    async createAnswer() {
      answerCount++;
      operations.push(`createAnswer#${answerCount}`);
      const videoTr = transceivers.find((t) => t.receiver?.track?.kind === "video" || t.sender?.track?.kind === "video");
      const audioTr = transceivers.find((t) => t.receiver?.track?.kind === "audio" || t.sender?.track?.kind === "audio");
      const vDir = videoTr?.direction || "recvonly";
      const aDir = audioTr?.direction || "sendrecv";
      const sdp = [
        "v=0",
        "o=- 2 1 IN IP4 127.0.0.1",
        "s=-",
        "m=audio 9 UDP/TLS/RTP/SAVPF 111",
        "a=mid:0",
        `a=${aDir}`,
        "m=video 9 UDP/TLS/RTP/SAVPF 96",
        "a=mid:1",
        `a=${vDir}`,
        ...(videoTr?.sender?.track ? [`a=ssrc:2002 cname:cam_${videoTr.sender.track.id}`] : []),
      ].join("\r\n");
      return { type: "answer" as const, sdp };
    },
    async setLocalDescription(desc: RTCSessionDescriptionInit) {
      setLocalCount++;
      pc.localDescription = desc;
      operations.push(`setLocalDescription:${desc.type}`);
      if (desc.type === "offer") {
        pc.signalingState = "have-local-offer";
      } else if (desc.type === "answer") {
        pc.signalingState = "stable";
      }
      transceivers.forEach((t, idx) => {
        if (t.mid === null) t.mid = String(idx);
      });
      pc.onsignalingstatechange?.();
    },
    async setRemoteDescription(desc: RTCSessionDescriptionInit) {
      setRemoteCount++;
      pc.remoteDescription = desc;
      operations.push(`setRemoteDescription:${desc.type}`);
      if (desc.type === "offer") {
        pc.signalingState = "have-remote-offer";
        // Populate mid-bound transceivers if not already created
        const kinds: Array<{ kind: "audio" | "video"; mid: string }> = [
          { kind: "audio", mid: "0" },
          ...(desc.sdp?.includes("m=video") ? [{ kind: "video" as const, mid: "1" }] : []),
        ];
        for (const item of kinds) {
          let tr = transceivers.find((t) => t.receiver?.track?.kind === item.kind);
          if (!tr) {
            const sender = makeSender(item.kind);
            tr = {
              mid: item.mid,
              direction: "recvonly",
              currentDirection: "recvonly",
              receiver: { track: makeFakeTrack(item.kind, `rx_${item.kind}`) },
              sender,
            };
            senders.push(sender);
            transceivers.push(tr);
          } else {
            tr.mid = item.mid;
          }
        }
      } else if (desc.type === "answer") {
        pc.signalingState = "stable";
      }
      pc.onsignalingstatechange?.();
    },
    async addIceCandidate(c: any) {
      addedIceCandidates.push(c);
    },
    close() {
      pc.signalingState = "closed";
    },
  };

  return {
    pc,
    senders,
    transceivers,
    addedIceCandidates,
    operations,
    stats: () => ({
      offerCount,
      answerCount,
      setLocalCount,
      setRemoteCount,
      orphanAttemptedBeforeRemoteOffer,
    }),
  };
}

function installWebRtcGlobals(factory: () => any) {
  const prev = {
    RTCPeerConnection: (globalThis as any).RTCPeerConnection,
    RTCSessionDescription: (globalThis as any).RTCSessionDescription,
    RTCIceCandidate: (globalThis as any).RTCIceCandidate,
    MediaStream: (globalThis as any).MediaStream,
  };
  (globalThis as any).RTCPeerConnection = factory;
  (globalThis as any).RTCSessionDescription = MockRTCSessionDescription;
  (globalThis as any).RTCIceCandidate = MockRTCIceCandidate;
  (globalThis as any).MediaStream = MockMediaStream;
  return () => {
    (globalThis as any).RTCPeerConnection = prev.RTCPeerConnection;
    (globalThis as any).RTCSessionDescription = prev.RTCSessionDescription;
    (globalThis as any).RTCIceCandidate = prev.RTCIceCandidate;
    (globalThis as any).MediaStream = prev.MediaStream;
  };
}

test("Req 1 & 3: createOffer and createAnswer refuse video SDP without a bound live video track and serialize behind async replaceTrack", async () => {
  let mock = createMockPeerConnection({ replaceTrackDelayMs: 30 });
  const restore = installWebRtcGlobals(function () {
    return mock.pc;
  });

  try {
    // Offerer case A: requireVideoTrack=true with no local video track MUST throw instead of silently creating video SDP
    const rtcFailOffer = new WebRTCService();
    rtcFailOffer.initPeerConnection(undefined, null, {
      enableVideo: true,
      isAnswerer: false,
      requireVideoTrack: true,
    });
    await assert.rejects(
      () => rtcFailOffer.createOffer({ requireVideoTrack: true }),
      /without an attached live local video track/i
    );

    // Offerer case B: delayed replaceTrack queued via attachLocalStream + concurrent createOffer MUST wait and bind first
    mock = createMockPeerConnection({ replaceTrackDelayMs: 35 });
    const rtcOfferer = new WebRTCService();
    rtcOfferer.initPeerConnection(undefined, null, {
      enableVideo: true,
      isAnswerer: false,
      requireVideoTrack: true,
    });

    const callerStream = new MockMediaStream([
      makeFakeTrack("audio", "aud_caller_1"),
      makeFakeTrack("video", "vid_caller_1"),
    ]);

    const attachPromise = rtcOfferer.attachLocalStream(callerStream as unknown as MediaStream);
    const offerPromise = rtcOfferer.createOffer({ requireVideoTrack: true });

    const [, offer] = await Promise.all([attachPromise, offerPromise]);
    assert.equal(rtcOfferer.hasLiveLocalVideoTrack(), true);
    assert.ok(offer.sdp.includes("a=ssrc:1001 cname:cam_vid_caller_1"), "Offer SDP must contain bound camera track SSRC");

    const replaceIdx = mock.operations.indexOf("replaceTrack:video:vid_caller_1");
    const createOfferIdx = mock.operations.indexOf("createOffer#1");
    assert.ok(replaceIdx >= 0 && createOfferIdx > replaceIdx, "replaceTrack MUST finish before createOffer runs");

    // Answerer case: requireVideoTrack=true with audio-only / missing video track MUST throw before mutating remoteDescription
    mock = createMockPeerConnection({ replaceTrackDelayMs: 15 });
    const rtcFailAnswer = new WebRTCService();
    rtcFailAnswer.initPeerConnection(undefined, null, {
      enableVideo: true,
      isAnswerer: true,
      requireVideoTrack: true,
    });
    const audioOnlyStream = new MockMediaStream([makeFakeTrack("audio", "aud_only_1")]);
    await rtcFailAnswer.attachLocalStream(audioOnlyStream as unknown as MediaStream);
    await assert.rejects(
      () => rtcFailAnswer.createAnswer(offer.sdp, { requireVideoTrack: true }),
      /without an active local video track/i
    );
    assert.equal(mock.stats().setRemoteCount, 0, "Should reject before setting remote description if required video is missing");
  } finally {
    restore();
  }
});

test("Req 2: Camera permission denial & audio-only fallback switches video transceiver to recvonly while keeping audio sendrecv", async () => {
  const mock = createMockPeerConnection();
  const restore = installWebRtcGlobals(function () {
    return mock.pc;
  });

  try {
    const offerer = new WebRTCService();
    offerer.initPeerConnection(undefined, null, {
      enableVideo: true,
      isAnswerer: false,
      requireVideoTrack: true,
    });

    // Camera denied -> fallback to mic-only stream
    offerer.markAudioOnlyFallback();
    const micOnlyStream = new MockMediaStream([makeFakeTrack("audio", "mic_fallback_1")]);
    await offerer.attachLocalStream(micOnlyStream as unknown as MediaStream, { audioOnlyFallback: true });

    const offer = await offerer.createOffer({ requireVideoTrack: false });
    const videoTr = mock.transceivers.find((t) => t.receiver.track.kind === "video");
    const audioTr = mock.transceivers.find((t) => t.receiver.track.kind === "audio");

    assert.equal(audioTr.direction, "sendrecv", "Audio transceiver must remain sendrecv");
    assert.equal(videoTr.direction, "recvonly", "Video transceiver must switch to recvonly in audio-only fallback so remote video still arrives");
    assert.ok(offer.sdp.includes("m=video"), "Video m-line kept as recvonly so remote user can still send video");
  } finally {
    restore();
  }
});

test("Req 3 & 4: Answerer binds tracks AFTER setRemoteDescription onto mid-matched transceivers and flushes queued ICE candidates cleanly", async () => {
  const mock = createMockPeerConnection({
    replaceTrackDelayMs: 20,
    initialTransceivers: [
      { mid: null, kind: "audio", direction: "recvonly" },
      { mid: null, kind: "video", direction: "recvonly" },
    ],
  });
  const restore = installWebRtcGlobals(function () {
    return mock.pc;
  });

  try {
    const answerer = new WebRTCService();
    answerer.initPeerConnection(undefined, null, {
      enableVideo: true,
      isAnswerer: true,
      requireVideoTrack: true,
    });

    // Simulate ICE candidates arriving BEFORE offer/answer completes
    await answerer.addIceCandidate({
      candidate: "candidate:2 1 udp 100 1.2.3.4 4000 typ relay",
      sdpMid: "0",
      sdpMLineIndex: 0,
    });
    await answerer.addIceCandidate({
      candidate: "candidate:1 1 udp 2122 192.168.1.5 5000 typ host",
      sdpMid: "0",
      sdpMLineIndex: 0,
    });
    assert.equal(mock.addedIceCandidates.length, 0, "Candidates before remoteDescription must be queued");

    // Attach Answerer stream before Offer arrives (first-call race scenario)
    const answererStream = new MockMediaStream([
      makeFakeTrack("audio", "aud_ans_1"),
      makeFakeTrack("video", "vid_ans_1"),
    ]);
    await answerer.attachLocalStream(answererStream as unknown as MediaStream);
    assert.equal(mock.stats().orphanAttemptedBeforeRemoteOffer, false, "Answerer must defer binding until setRemoteDescription assigns mids");

    // Offer arrives -> Answerer runs setRemoteDescription, binds tracks to mid-matched transceivers, creates Answer, flushes ICE
    const answer = await answerer.createAnswer(
      "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:1\r\n",
      { requireVideoTrack: true }
    );

    assert.ok(answer.sdp.includes("a=ssrc:2002 cname:cam_vid_ans_1"), "Answer SDP must carry Answerer's bound video track");
    assert.equal(mock.addedIceCandidates.length, 2, "Queued ICE candidates must flush on createAnswer");
    assert.ok(
      mock.addedIceCandidates[0].candidate.includes("typ host"),
      "Host UDP ICE candidates should flush ahead of relay candidates"
    );

    const setRemoteIdx = mock.operations.indexOf("setRemoteDescription:offer");
    const replaceVidIdx = mock.operations.indexOf("replaceTrack:video:vid_ans_1");
    const createAnsIdx = mock.operations.indexOf("createAnswer#1");
    assert.ok(setRemoteIdx >= 0 && replaceVidIdx > setRemoteIdx && createAnsIdx > replaceVidIdx);
  } finally {
    restore();
  }
});

test("Req 5: Late media attachment triggers safe renegotiation once signaling is stable", async () => {
  const mock = createMockPeerConnection();
  const restore = installWebRtcGlobals(function () {
    return mock.pc;
  });

  try {
    let renegotiations = 0;
    const peer = new WebRTCService({
      onRenegotiationNeeded: () => {
        renegotiations++;
      },
    });
    peer.initPeerConnection(undefined, null, {
      enableVideo: true,
      isAnswerer: false,
      requireVideoTrack: false,
    });

    // Initial audio-only offer (camera not granted yet)
    peer.markAudioOnlyFallback();
    const micStream = new MockMediaStream([makeFakeTrack("audio", "aud_init_1")]);
    await peer.attachLocalStream(micStream as unknown as MediaStream, { audioOnlyFallback: true });
    await peer.createOffer({ requireVideoTrack: false });
    assert.equal(mock.pc.signalingState, "have-local-offer");

    // User grants camera mid-handshake before answer arrives -> queued until stable
    const lateCamStream = new MockMediaStream([
      makeFakeTrack("audio", "aud_init_1"),
      makeFakeTrack("video", "vid_late_1"),
    ]);
    await peer.attachLocalStream(lateCamStream as unknown as MediaStream);
    assert.equal(renegotiations, 0, "Must wait until signaling returns to stable before renegotiating");

    // Answer arrives -> setRemoteAnswer returns to stable and triggers deferred onRenegotiationNeeded
    await peer.setRemoteAnswer("v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(renegotiations, 1, "Deferred late-media renegotiation must trigger once signaling becomes stable");

    const reOffer = await peer.createRenegotiationOffer();
    assert.ok(reOffer?.sdp.includes("a=ssrc:1001 cname:cam_vid_late_1"));
    assert.ok(reOffer?.sdp.includes("a=sendrecv"));
  } finally {
    restore();
  }
});

test("Req 6: Both Offerer and Answerer receive remote video on Call #1 even with cold camera delay", async () => {
  const mocks: Record<string, ReturnType<typeof createMockPeerConnection>> = {};
  let nextRole = "offerer";
  const restore = installWebRtcGlobals(function () {
    const m = createMockPeerConnection({ replaceTrackDelayMs: nextRole === "offerer" ? 25 : 35 });
    mocks[nextRole] = m;
    return m.pc;
  });

  try {
    let offererRemoteStream: MediaStream | null = null;
    let answererRemoteStream: MediaStream | null = null;

    nextRole = "offerer";
    const offerer = new WebRTCService({
      onRemoteStream: (s) => {
        offererRemoteStream = s;
      },
    });
    offerer.initPeerConnection(undefined, null, { enableVideo: true, isAnswerer: false, requireVideoTrack: true });

    nextRole = "answerer";
    const answerer = new WebRTCService({
      onRemoteStream: (s) => {
        answererRemoteStream = s;
      },
    });
    answerer.initPeerConnection(undefined, null, { enableVideo: true, isAnswerer: true, requireVideoTrack: true });

    // Simulate both users granting permissions asynchronously on first call
    const offererStream = new MockMediaStream([
      makeFakeTrack("audio", "a_offerer"),
      makeFakeTrack("video", "v_offerer"),
    ]);
    const answererStream = new MockMediaStream([
      makeFakeTrack("audio", "a_answerer"),
      makeFakeTrack("video", "v_answerer"),
    ]);

    await offerer.attachLocalStream(offererStream as unknown as MediaStream);
    const offer = await offerer.createOffer({ requireVideoTrack: true });

    await answerer.attachLocalStream(answererStream as unknown as MediaStream);
    const answer = await answerer.createAnswer(offer.sdp, { requireVideoTrack: true });

    await offerer.setRemoteAnswer(answer.sdp);

    assert.equal(offerer.hasLiveLocalVideoTrack(), true);
    assert.equal(answerer.hasLiveLocalVideoTrack(), true);

    // Simulate WebRTC remote track delivery to both peers based on negotiated sendrecv transceivers
    const ansVTrack = makeFakeTrack("video", "remote_v_from_ans");
    const ansATrack = makeFakeTrack("audio", "remote_a_from_ans");
    mocks.offerer.pc.ontrack?.({ track: ansATrack, streams: [new MockMediaStream([ansATrack])] });
    mocks.offerer.pc.ontrack?.({ track: ansVTrack, streams: [new MockMediaStream([ansATrack, ansVTrack])] });

    const offVTrack = makeFakeTrack("video", "remote_v_from_off");
    const offATrack = makeFakeTrack("audio", "remote_a_from_off");
    mocks.answerer.pc.ontrack?.({ track: offATrack, streams: [new MockMediaStream([offATrack])] });
    mocks.answerer.pc.ontrack?.({ track: offVTrack, streams: [new MockMediaStream([offATrack, offVTrack])] });

    assert.equal(offererRemoteStream?.getVideoTracks().length, 1, "Offerer must receive remote video on Call #1");
    assert.equal(offererRemoteStream?.getAudioTracks().length, 1, "Offerer must receive remote audio on Call #1");
    assert.equal(answererRemoteStream?.getVideoTracks().length, 1, "Answerer must receive remote video on Call #1");
    assert.equal(answererRemoteStream?.getAudioTracks().length, 1, "Answerer must receive remote audio on Call #1");
  } finally {
    restore();
  }
});

test("Req 7 & 8: Prevents duplicate initial offers/answers AND preserves clean Call #2 initialization", async () => {
  const createdMocks: Array<ReturnType<typeof createMockPeerConnection>> = [];
  const restore = installWebRtcGlobals(function () {
    const m = createMockPeerConnection({ replaceTrackDelayMs: 5 });
    createdMocks.push(m);
    return m.pc;
  });

  try {
    // --- Call #1 ---
    const offerer = new WebRTCService();
    offerer.initPeerConnection(undefined, null, { enableVideo: true, isAnswerer: false, requireVideoTrack: true });
    await offerer.attachLocalStream(
      new MockMediaStream([makeFakeTrack("audio", "a1"), makeFakeTrack("video", "v1")]) as unknown as MediaStream
    );

    const o1 = await offerer.createOffer({ requireVideoTrack: true });
    const o2 = await offerer.createOffer({ requireVideoTrack: true });
    assert.equal(o1.sdp, o2.sdp);
    assert.equal(createdMocks[0].stats().offerCount, 1, "Duplicate createOffer must NOT regenerate offer");

    const answerer = new WebRTCService();
    answerer.initPeerConnection(undefined, null, { enableVideo: true, isAnswerer: true, requireVideoTrack: true });
    await answerer.attachLocalStream(
      new MockMediaStream([makeFakeTrack("audio", "a2"), makeFakeTrack("video", "v2")]) as unknown as MediaStream
    );

    const ans1 = await answerer.createAnswer(o1.sdp, { requireVideoTrack: true });
    const ans2 = await answerer.createAnswer(o1.sdp, { requireVideoTrack: true });
    assert.equal(ans1.sdp, ans2.sdp);
    assert.equal(createdMocks[1].stats().answerCount, 1, "Duplicate createAnswer for identical offer must NOT run twice");

    // Different SDP (e.g., renegotiation / ICE restart offer) MUST be answered normally
    const renegotiationOfferSdp = `${o1.sdp}\r\na=ice-ufrag:restarted`;
    const ansRe = await answerer.createAnswer(renegotiationOfferSdp, { requireVideoTrack: true });
    assert.ok(ansRe.sdp);
    assert.equal(createdMocks[1].stats().answerCount, 2, "Distinct renegotiation offer SDP must generate a fresh answer");

    // --- Cleanup after Call #1 & start Call #2 ---
    offerer.cleanup();
    answerer.cleanup();

    offerer.initPeerConnection(undefined, null, { enableVideo: true, isAnswerer: false, requireVideoTrack: true });
    await offerer.attachLocalStream(
      new MockMediaStream([makeFakeTrack("audio", "a1_call2"), makeFakeTrack("video", "v1_call2")]) as unknown as MediaStream
    );
    const call2Offer = await offerer.createOffer({ requireVideoTrack: true });
    assert.ok(call2Offer.sdp.includes("cam_v1_call2"), "Call #2 offer must bind Call #2's video track");
    assert.equal(createdMocks[2].stats().offerCount, 1, "Call #2 duplicate guard must be freshly reset");

    answerer.initPeerConnection(undefined, null, { enableVideo: true, isAnswerer: true, requireVideoTrack: true });
    await answerer.attachLocalStream(
      new MockMediaStream([makeFakeTrack("audio", "a2_call2"), makeFakeTrack("video", "v2_call2")]) as unknown as MediaStream
    );
    const call2Answer = await answerer.createAnswer(call2Offer.sdp, { requireVideoTrack: true });
    assert.ok(call2Answer.sdp.includes("cam_v2_call2"), "Call #2 answer must bind Call #2's video track");
    assert.equal(createdMocks[3].stats().answerCount, 1);
  } finally {
    restore();
  }
});

test("Modal regression guard: LiveSwapCallModal and ChatCallModal remove blind media timeouts and serialize media attachment before SDP", () => {
  const liveModalPath = path.resolve(process.cwd(), "src/components/LiveSwapCallModal.tsx");
  const chatModalPath = path.resolve(process.cwd(), "src/components/ChatCallModal.tsx");
  const liveSrc = fs.readFileSync(liveModalPath, "utf8");
  const chatSrc = fs.readFileSync(chatModalPath, "utf8");

  // Bounded bypass helpers must stay removed
  assert.equal(liveSrc.includes("waitForOffererMediaReady"), false);
  assert.equal(liveSrc.includes("waitForAnswererMediaReady"), false);
  assert.equal(chatSrc.includes("waitForLocalMediaReady"), false);

  // Both modals must await attachLocalStream & markAudioOnlyFallback and pass requireVideoTrack
  assert.equal(liveSrc.includes("await webrtc.attachLocalStream("), true);
  assert.equal(liveSrc.includes("webrtc.markAudioOnlyFallback()"), true);
  assert.equal(liveSrc.includes("requireVideoTrack: shouldRequireVideoOnOffer"), true);
  assert.equal(liveSrc.includes("requireVideoTrack: shouldRequireVideoOnAnswer"), true);

  assert.equal(chatSrc.includes("await webrtc.attachLocalStream("), true);
  assert.equal(chatSrc.includes("webrtc.markAudioOnlyFallback()"), true);
  assert.equal(chatSrc.includes("requireVideoTrack: callerMediaStatus.hasLiveVideo"), true);
  assert.equal(chatSrc.includes("requireVideoTrack: calleeMediaStatus.hasLiveVideo"), true);
});
