import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { WebRTCService } from "../src/services/webrtcService";
import {
  canPreconnectCall,
  consumePreconnectSessionAsync,
  destroyPreconnect,
  isAcceptedConversationForPreconnect,
  isOneToOneChatCallEligibleForPreconnect,
  startCalleePreconnect,
} from "../src/services/callPreconnectService";
import { callSignalingService } from "../src/services/callSignalingService";
import { auditIceServersTurnTransports } from "../api/webrtc/ice-servers";

class FakeTrack {
  id: string;
  kind: "audio" | "video";
  readyState: "live" | "ended" = "live";
  enabled = true;
  muted = false;
  addEventListener() {}
  removeEventListener() {}
  stop() {
    this.readyState = "ended";
  }
  constructor(kind: "audio" | "video", id: string) {
    this.kind = kind;
    this.id = id;
  }
}

class FakeMediaStream {
  private tracks: FakeTrack[];
  constructor(tracks: FakeTrack[] = []) {
    this.tracks = [...tracks];
  }
  getTracks() {
    return [...this.tracks];
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === "audio");
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === "video");
  }
  addTrack(track: FakeTrack) {
    if (!this.tracks.some((t) => t.id === track.id)) {
      this.tracks.push(track);
    }
  }
  removeTrack(track: FakeTrack) {
    this.tracks = this.tracks.filter((t) => t.id !== track.id);
  }
}

test("WebRTCService creates negotiated ctl data channel (id: 0) and delivers bye/accept control messages", () => {
  const prevPc = (globalThis as any).RTCPeerConnection;
  const prevMediaStream = (globalThis as any).MediaStream;

  const createdChannels: Array<{ label: string; opts: any; channel: any }> = [];
  const sentPayloads: string[] = [];

  class MockPeerConnection {
    signalingState: RTCSignalingState = "stable";
    connectionState: RTCPeerConnectionState = "new";
    iceConnectionState: RTCIceConnectionState = "new";
    iceGatheringState: RTCIceGatheringState = "new";
    currentLocalDescription: RTCSessionDescription | null = null;
    currentRemoteDescription: RTCSessionDescription | null = null;
    createDataChannel(label: string, opts: any) {
      const ch: any = {
        label,
        readyState: "open",
        onmessage: null,
        onerror: null,
        send(data: string) {
          sentPayloads.push(data);
        },
        close() {
          ch.readyState = "closed";
        },
      };
      createdChannels.push({ label, opts, channel: ch });
      return ch;
    }
    getSenders() {
      return [];
    }
    getTransceivers() {
      return [];
    }
    close() {
      this.signalingState = "closed";
      this.connectionState = "closed";
    }
  }

  (globalThis as any).RTCPeerConnection = MockPeerConnection;
  (globalThis as any).MediaStream = FakeMediaStream;

  try {
    const receivedMessages: any[] = [];
    const rtc = new WebRTCService({
      onControlMessage: (msg) => {
        receivedMessages.push(msg);
      },
    });
    rtc.initPeerConnection(undefined, null, { enableVideo: true });

    assert.equal(createdChannels.length, 1);
    assert.equal(createdChannels[0].label, "ctl");
    assert.deepEqual(createdChannels[0].opts, { negotiated: true, id: 0 });

    const ok = rtc.sendControlMessage({ type: "bye", callId: "call_ctl_1" });
    assert.equal(ok, true);
    assert.equal(sentPayloads.length, 1);
    assert.deepEqual(JSON.parse(sentPayloads[0]), { type: "bye", callId: "call_ctl_1" });

    // Simulate receiving "bye" over ctl data channel
    createdChannels[0].channel.onmessage({
      data: JSON.stringify({ type: "bye", callId: "call_ctl_1" }),
    });
    assert.equal(receivedMessages.length, 1);
    assert.deepEqual(receivedMessages[0], { type: "bye", callId: "call_ctl_1" });

    rtc.close();
  } finally {
    (globalThis as any).RTCPeerConnection = prevPc;
    (globalThis as any).MediaStream = prevMediaStream;
  }
});

test("WebRTCService supports trackless sendrecv preAnswer, suspendOutboundMedia, and restoreOutboundMedia without renegotiation", async () => {
  const prevPc = (globalThis as any).RTCPeerConnection;
  const prevMediaStream = (globalThis as any).MediaStream;
  const prevSessionDesc = (globalThis as any).RTCSessionDescription;

  const transceivers: Array<{
    mid: string;
    kind: "audio" | "video";
    direction: RTCRtpTransceiverDirection;
    currentDirection: RTCRtpTransceiverDirection | null;
    sender: any;
    receiver: { track: FakeTrack };
  }> = [];
  const replaceTrackCalls: Array<{ kind: string; trackId: string | null }> = [];
  let negotiationNeededCount = 0;

  class MockPreconnectPeerConnection {
    signalingState: RTCSignalingState = "stable";
    connectionState: RTCPeerConnectionState = "new";
    iceConnectionState: RTCIceConnectionState = "new";
    iceGatheringState: RTCIceGatheringState = "complete";
    currentLocalDescription: RTCSessionDescription | null = null;
    currentRemoteDescription: RTCSessionDescription | null = null;
    localDescription: RTCSessionDescription | null = null;
    remoteDescription: RTCSessionDescription | null = null;
    onnegotiationneeded: any = null;

    private ensureDefaultTransceivers() {
      if (transceivers.length > 0) return;
      (["audio", "video"] as const).forEach((kind, idx) => {
        const sender: any = {
          track: null as FakeTrack | null,
          async replaceTrack(newTrack: FakeTrack | null) {
            replaceTrackCalls.push({ kind, trackId: newTrack ? newTrack.id : null });
            sender.track = newTrack;
          },
          getParameters() {
            return { encodings: [{ active: true }] };
          },
          setParameters: async () => {},
          setStreams() {},
        };
        transceivers.push({
          mid: String(idx),
          kind,
          direction: "recvonly",
          currentDirection: null,
          sender,
          receiver: { track: new FakeTrack(kind, `remote_${kind}`) },
        });
      });
    }

    async setRemoteDescription(desc: any) {
      this.remoteDescription = desc;
      this.currentRemoteDescription = desc;
      this.signalingState = "have-remote-offer";
      this.ensureDefaultTransceivers();
    }
    createDataChannel() {
      return { readyState: "open", send() {}, close() {} };
    }
    getSenders() {
      return transceivers.map((t) => t.sender);
    }
    getTransceivers() {
      return transceivers;
    }
    async createAnswer() {
      return {
        type: "answer" as RTCSdpType,
        sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendrecv\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendrecv\r\n",
      };
    }
    async setLocalDescription(desc: any) {
      this.localDescription = desc;
      this.currentLocalDescription = desc;
      this.signalingState = "stable";
      transceivers.forEach((t) => {
        t.currentDirection = t.direction;
      });
    }
    addTrack() {
      negotiationNeededCount += 1;
      throw new Error("addTrack should NOT be called when transceivers exist");
    }
    close() {
      this.signalingState = "closed";
    }
  }

  (globalThis as any).RTCPeerConnection = MockPreconnectPeerConnection;
  (globalThis as any).MediaStream = FakeMediaStream;
  (globalThis as any).RTCSessionDescription = class {
    type: RTCSdpType;
    sdp: string;
    constructor(init: { type: RTCSdpType; sdp: string }) {
      this.type = init.type;
      this.sdp = init.sdp;
    }
  };

  try {
    const rtc = new WebRTCService();
    rtc.initPeerConnection(undefined, null, { enableVideo: true, isAnswerer: true });

    const preAnswer = await rtc.createAnswer(
      "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:abcd\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n",
      { iceGatheringTimeoutMs: 0, allowTracklessSendRecv: true }
    );
    assert.equal(preAnswer.type, "answer");
    assert.equal(transceivers.length, 2);
    assert.equal(transceivers[0].direction, "sendrecv");
    assert.equal(transceivers[1].direction, "sendrecv");
    assert.equal(transceivers[0].sender.track, null);
    assert.equal(transceivers[1].sender.track, null);

    // On Accept, bind real camera/mic via replaceTrack without addTrack/renegotiation
    const mic = new FakeTrack("audio", "mic_1");
    const cam = new FakeTrack("video", "cam_1");
    const realStream = new FakeMediaStream([mic, cam]) as unknown as MediaStream;
    await rtc.restoreOutboundMedia(realStream);

    assert.equal(negotiationNeededCount, 0);
    assert.equal(transceivers[0].sender.track?.id, "mic_1");
    assert.equal(transceivers[1].sender.track?.id, "cam_1");

    // Verify suspendOutboundMedia detaches tracks with replaceTrack(null)
    await rtc.suspendOutboundMedia();
    assert.equal(transceivers[0].sender.track, null);
    assert.equal(transceivers[1].sender.track, null);
    assert.ok(replaceTrackCalls.some((c) => c.trackId === null));

    rtc.close();
  } finally {
    (globalThis as any).RTCPeerConnection = prevPc;
    (globalThis as any).MediaStream = prevMediaStream;
    (globalThis as any).RTCSessionDescription = prevSessionDesc;
  }
});

test("Pre-connect privacy check permits only accepted 1:1 conversations and rejects pending, declined, mutual-follow without chat, or LiveSwap", async () => {
  assert.equal(isAcceptedConversationForPreconnect({ requestStatus: "pending" }), false);
  assert.equal(isAcceptedConversationForPreconnect({ requestStatus: "declined" }), false);
  assert.equal(isAcceptedConversationForPreconnect({ isRequest: true, requestStatus: "accepted" }), false);
  assert.equal(isAcceptedConversationForPreconnect({ requestStatus: "accepted" }), true);
  assert.equal(
    isAcceptedConversationForPreconnect({ lastMessageSenderId: "user_a", lastMessage: "Hey!" }),
    true
  );
  // Mutual follow with placeholder/no real accepted message must NOT pre-connect
  assert.equal(
    isAcceptedConversationForPreconnect({ lastMessageSenderId: "user_a", lastMessage: "Conversation initiated" }),
    false
  );

  // Reject LiveSwap calls even if offer is present
  assert.equal(
    isOneToOneChatCallEligibleForPreconnect({
      id: "call_liveswap_1",
      sessionId: "session_abc_123",
      skillName: "Piano Swap",
      offer: { type: "offer", sdp: "v=0..." },
    }),
    false
  );
  assert.equal(
    isOneToOneChatCallEligibleForPreconnect({
      id: "call_chat_1",
      sessionId: "chat_usera_userb",
      skillName: "Chat Call",
      offer: { type: "offer", sdp: "v=0..." },
    }),
    true
  );

  const baseCall = {
    id: "call_priv_test_1",
    callerId: "caller_1",
    receiverId: "receiver_1",
    conversationId: "caller_1_receiver_1",
    sessionId: "chat_caller_1_receiver_1",
    skillName: "Chat Call",
    status: "ringing" as const,
    offer: { type: "offer" as const, sdp: "v=0\r\nm=audio 9...\r\n" },
  };

  // Pending request in cachedChats -> BLOCKED
  assert.equal(
    await canPreconnectCall(baseCall, "receiver_1", {
      cachedChats: [
        {
          id: "caller_1_receiver_1",
          participantIds: ["caller_1", "receiver_1"],
          requestStatus: "pending",
          isRequest: true,
        },
      ],
    }),
    false
  );

  // Declined request in cachedChats -> BLOCKED
  assert.equal(
    await canPreconnectCall(baseCall, "receiver_1", {
      cachedChats: [
        {
          id: "caller_1_receiver_1",
          participantIds: ["caller_1", "receiver_1"],
          requestStatus: "declined",
        },
      ],
    }),
    false
  );

  // Accepted 1:1 conversation -> ALLOWED
  assert.equal(
    await canPreconnectCall(baseCall, "receiver_1", {
      cachedChats: [
        {
          id: "caller_1_receiver_1",
          participantIds: ["caller_1", "receiver_1"],
          requestStatus: "accepted",
        },
      ],
    }),
    true
  );
});

test("TURN transport audit verifies UDP 3478, TCP 443, and TLS 443 coverage on both client and backend", () => {
  const fullServers = [
    { urls: "stun:stun.l.google.com:19302" },
    {
      urls: [
        "turn:global.relay.metered.ca:3478",
        "turn:global.relay.metered.ca:443?transport=tcp",
        "turns:global.relay.metered.ca:443?transport=tcp",
      ],
      username: "u",
      credential: "p",
    },
  ];

  const clientAudit = WebRTCService.auditTurnTransports(fullServers);
  assert.equal(clientAudit.hasAnyTurn, true);
  assert.equal(clientAudit.hasUdp3478, true);
  assert.equal(clientAudit.hasTcp443, true);
  assert.equal(clientAudit.hasTls443, true);
  assert.deepEqual(clientAudit.missingTransports, []);

  const serverAudit = auditIceServersTurnTransports(fullServers);
  assert.equal(serverAudit.hasAnyTurn, true);
  assert.deepEqual(serverAudit.missingTransports, []);

  // Missing TLS 443 & TCP 443 flagged clearly
  const partialAudit = auditIceServersTurnTransports([
    { urls: "turn:global.relay.metered.ca:3478", username: "u", credential: "p" },
  ]);
  assert.equal(partialAudit.hasUdp3478, true);
  assert.equal(partialAudit.hasTcp443, false);
  assert.equal(partialAudit.hasTls443, false);
  assert.deepEqual(partialAudit.missingTransports, ["TURN TCP 443", "TURN TLS 443"]);

  // STUN-only flagged as no TURN
  const stunOnlyAudit = WebRTCService.auditTurnTransports([{ urls: "stun:stun.l.google.com:19302" }]);
  assert.equal(stunOnlyAudit.hasAnyTurn, false);
});

test("WhatsApp call flow structural invariants hold across signaling, rules, modals, App shell, and SW", () => {
  const signalingSrc = fs.readFileSync(path.resolve(process.cwd(), "src/services/callSignalingService.ts"), "utf8");
  const endCallStart = signalingSrc.indexOf("public async endCall(");
  const endCallEnd = signalingSrc.indexOf("\n  public ", endCallStart + 20);
  const endCallSection = signalingSrc.slice(endCallStart, endCallEnd);
  assert.equal(endCallSection.includes("runTransaction("), false, "endCall must not block on runTransaction");
  assert.ok(endCallSection.includes("updateDoc("));

  const rulesSrc = fs.readFileSync(path.resolve(process.cwd(), "firestore.rules"), "utf8");
  const callsMatch = rulesSrc.slice(
    rulesSrc.indexOf("match /calls/{callId}"),
    rulesSrc.indexOf("// 13. Call History")
  );
  assert.ok(callsMatch.includes("preAnswer"), "firestore.rules must permit preAnswer in /calls/{callId}");
  assert.ok(
    callsMatch.includes("resource.data.receiverId == request.auth.uid"),
    "firestore.rules must restrict preAnswer writes exclusively to receiverId"
  );

  const chatCallSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/ChatCallModal.tsx"), "utf8");
  assert.ok(chatCallSrc.includes('sendControlMessage({ type: "bye"'));
  assert.ok(chatCallSrc.includes("hasMarkedConnectedRef.current"));
  assert.ok(chatCallSrc.includes('setStatusText("Reconnecting...")'));
  assert.ok(chatCallSrc.includes("scheduleDelayedConnectingStatus"));
  assert.ok(chatCallSrc.includes("[TIMING] PC_CONNECTED"));
  assert.ok(chatCallSrc.includes("[TIMING] FIRST_AUDIO"));

  const incomingPromptSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/IncomingCallPrompt.tsx"), "utf8");
  assert.ok(incomingPromptSrc.includes("[TIMING] RING_SHOWN"));
  assert.ok(incomingPromptSrc.includes("[TIMING] ACCEPT_TAPPED"));
  assert.ok(incomingPromptSrc.includes("startCalleePreconnect"));
  assert.ok(incomingPromptSrc.includes("sendByeAndDestroyPreconnect"));

  const appSrc = fs.readFileSync(path.resolve(process.cwd(), "src/App.tsx"), "utf8");
  assert.ok(appSrc.includes("if (isCallLaunchStartup && (activeAcceptedCall || pendingCallConnecting))"));
  assert.ok(appSrc.includes("INCOMING_CALL_PUSH_RECEIVED"));
  assert.ok(appSrc.includes("previewStream={activeAcceptedCall.previewStream}"));

  const swSrc = fs.readFileSync(path.resolve(process.cwd(), "public/sw.js"), "utf8");
  assert.ok(swSrc.includes("INCOMING_CALL_PUSH_RECEIVED"));
});

test("Case 1 (Notification accept): attachAcceptedCallDirectly and IncomingCallPrompt preserve pre-connect session for ChatCallModal reuse", async () => {
  const prevPc = (globalThis as any).RTCPeerConnection;
  const prevMediaStream = (globalThis as any).MediaStream;
  const prevSessionDesc = (globalThis as any).RTCSessionDescription;

  let pcCloseCount = 0;
  let preAnswerWrites = 0;

  class MockNotifyAcceptPeerConnection {
    signalingState: RTCSignalingState = "stable";
    connectionState: RTCPeerConnectionState = "new";
    iceConnectionState: RTCIceConnectionState = "new";
    iceGatheringState: RTCIceGatheringState = "complete";
    currentLocalDescription: RTCSessionDescription | null = null;
    currentRemoteDescription: RTCSessionDescription | null = null;
    localDescription: RTCSessionDescription | null = null;
    remoteDescription: RTCSessionDescription | null = null;

    async setRemoteDescription(desc: any) {
      this.remoteDescription = desc;
      this.currentRemoteDescription = desc;
      this.signalingState = "have-remote-offer";
    }
    createDataChannel() {
      return { readyState: "open", send() {}, close() {} };
    }
    getSenders() {
      return [];
    }
    getTransceivers() {
      return [];
    }
    async createAnswer() {
      return {
        type: "answer" as RTCSdpType,
        sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:pre_notify\r\na=sendrecv\r\n",
      };
    }
    async setLocalDescription(desc: any) {
      this.localDescription = desc;
      this.currentLocalDescription = desc;
      this.signalingState = "stable";
    }
    close() {
      pcCloseCount += 1;
      this.signalingState = "closed";
    }
  }

  (globalThis as any).RTCPeerConnection = MockNotifyAcceptPeerConnection;
  (globalThis as any).MediaStream = FakeMediaStream;
  (globalThis as any).RTCSessionDescription = class {
    type: RTCSdpType;
    sdp: string;
    constructor(init: { type: RTCSdpType; sdp: string }) {
      this.type = init.type;
      this.sdp = init.sdp;
    }
  };

  const origSetCallPreAnswer = callSignalingService.setCallPreAnswer.bind(callSignalingService);
  const origListenToCallerCandidates = callSignalingService.listenToCallerCandidates.bind(callSignalingService);
  const origAddCalleeCandidate = callSignalingService.addCalleeCandidate.bind(callSignalingService);
  const origFlushIceCandidates = callSignalingService.flushIceCandidates.bind(callSignalingService);

  const callId = `call_notify_accept_${Date.now()}`;
  try {
    (callSignalingService as any).listenToCallerCandidates = () => () => {};
    (callSignalingService as any).addCalleeCandidate = () => {};
    (callSignalingService as any).flushIceCandidates = async () => {};
    (callSignalingService as any).setCallPreAnswer = async () => {
      preAnswerWrites += 1;
    };

    const startedSession = await startCalleePreconnect(
      {
        id: callId,
        sessionId: `chat_caller_receiver_${Date.now()}`,
        conversationId: "caller_1_receiver_1",
        callerId: "caller_1",
        callerName: "Caller",
        receiverId: "receiver_1",
        receiverName: "Receiver",
        status: "ringing",
        callType: "audio",
        skillName: "Chat Call",
        offer: {
          type: "offer",
          sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:offer_notify\r\n",
        },
      },
      {
        currentUid: "receiver_1",
        cachedChats: [
          {
            id: "caller_1_receiver_1",
            participantIds: ["caller_1", "receiver_1"],
            requestStatus: "accepted",
          },
        ],
        ensureIceServers: async () => [{ urls: "stun:stun.l.google.com:19302" }],
      }
    );

    assert.ok(startedSession, "pre-connect session must be created for eligible ringing call");
    assert.equal(preAnswerWrites, 1);

    // Notification / native screen / deep-link accept marks the call accepted before clearing IncomingCallPrompt
    callSignalingService.markCallAccepted(callId);
    const shouldDestroyOnPromptUnmount = !callSignalingService.isCallAccepted(callId);
    assert.equal(shouldDestroyOnPromptUnmount, false);
    if (shouldDestroyOnPromptUnmount) {
      destroyPreconnect(callId, "Unmount after accept");
    }

    // ChatCallModal mounts and consumes the preserved session
    const reused = await consumePreconnectSessionAsync(callId);
    assert.ok(reused, "ChatCallModal must reuse the preserved pre-connect session after notification accept");
    assert.equal(reused!.webrtc, startedSession!.webrtc);
    assert.equal(pcCloseCount, 0, "PeerConnection must not be destroyed during notification accept transition");

    reused!.webrtc.close();
  } finally {
    (callSignalingService as any).setCallPreAnswer = origSetCallPreAnswer;
    (callSignalingService as any).listenToCallerCandidates = origListenToCallerCandidates;
    (callSignalingService as any).addCalleeCandidate = origAddCalleeCandidate;
    (callSignalingService as any).flushIceCandidates = origFlushIceCandidates;
    destroyPreconnect(callId, "test cleanup");
    (globalThis as any).RTCPeerConnection = prevPc;
    (globalThis as any).MediaStream = prevMediaStream;
    (globalThis as any).RTCSessionDescription = prevSessionDesc;
  }

  // Structural verification of IncomingCallPrompt, App.tsx, and ChatCallModal.tsx
  const incomingPromptSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/IncomingCallPrompt.tsx"), "utf8");
  const cleanupIdx = incomingPromptSrc.indexOf("const wasAcceptedThroughAnyPath");
  const cleanupEnd = incomingPromptSrc.indexOf("}, [callId", cleanupIdx);
  const cleanupBlock = incomingPromptSrc.slice(cleanupIdx, cleanupEnd);
  assert.ok(
    cleanupBlock.includes("acceptedRef.current || callSignalingService.isCallAccepted(capturedCallId)") &&
      cleanupBlock.includes("if (!wasAcceptedThroughAnyPath)"),
    "IncomingCallPrompt unmount cleanup must check acceptedRef || isCallAccepted across ALL accept paths"
  );

  const appSrc = fs.readFileSync(path.resolve(process.cwd(), "src/App.tsx"), "utf8");
  const attachIdx = appSrc.indexOf("const attachAcceptedCallDirectly");
  const attachEnd = appSrc.indexOf("const handleAcceptIncomingCall", attachIdx);
  const attachBlock = appSrc.slice(attachIdx, attachEnd);
  assert.ok(attachBlock.includes("callSignalingService.markCallAccepted(targetCallId)"));
  assert.ok(attachBlock.includes("setIncomingCall(null)"));
  assert.ok(
    attachBlock.indexOf("callSignalingService.markCallAccepted(targetCallId)") < attachBlock.indexOf("setIncomingCall(null)"),
    "attachAcceptedCallDirectly must call markCallAccepted before unmounting IncomingCallPrompt"
  );
  assert.ok(attachBlock.includes("setActiveAcceptedCall("));

  const chatCallSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/ChatCallModal.tsx"), "utf8");
  assert.ok(chatCallSrc.includes("consumePreconnectSessionAsync(callId)"));
});

test("Case 2 (Fast accept): Accept while preAnswer write is in flight awaits and reuses session without destroying it", async () => {
  const prevPc = (globalThis as any).RTCPeerConnection;
  const prevMediaStream = (globalThis as any).MediaStream;
  const prevSessionDesc = (globalThis as any).RTCSessionDescription;

  let pcCloseCount = 0;

  class MockFastAcceptPeerConnection {
    signalingState: RTCSignalingState = "stable";
    connectionState: RTCPeerConnectionState = "new";
    iceConnectionState: RTCIceConnectionState = "new";
    iceGatheringState: RTCIceGatheringState = "complete";
    currentLocalDescription: RTCSessionDescription | null = null;
    currentRemoteDescription: RTCSessionDescription | null = null;
    localDescription: RTCSessionDescription | null = null;
    remoteDescription: RTCSessionDescription | null = null;

    async setRemoteDescription(desc: any) {
      this.remoteDescription = desc;
      this.currentRemoteDescription = desc;
      this.signalingState = "have-remote-offer";
    }
    createDataChannel() {
      return { readyState: "open", send() {}, close() {} };
    }
    getSenders() {
      return [];
    }
    getTransceivers() {
      return [];
    }
    async createAnswer() {
      return {
        type: "answer" as RTCSdpType,
        sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:pre_fast\r\na=sendrecv\r\n",
      };
    }
    async setLocalDescription(desc: any) {
      this.localDescription = desc;
      this.currentLocalDescription = desc;
      this.signalingState = "stable";
    }
    close() {
      pcCloseCount += 1;
      this.signalingState = "closed";
    }
  }

  (globalThis as any).RTCPeerConnection = MockFastAcceptPeerConnection;
  (globalThis as any).MediaStream = FakeMediaStream;
  (globalThis as any).RTCSessionDescription = class {
    type: RTCSdpType;
    sdp: string;
    constructor(init: { type: RTCSdpType; sdp: string }) {
      this.type = init.type;
      this.sdp = init.sdp;
    }
  };

  const origSetCallPreAnswer = callSignalingService.setCallPreAnswer.bind(callSignalingService);
  const origListenToCallerCandidates = callSignalingService.listenToCallerCandidates.bind(callSignalingService);
  const origAddCalleeCandidate = callSignalingService.addCalleeCandidate.bind(callSignalingService);
  const origFlushIceCandidates = callSignalingService.flushIceCandidates.bind(callSignalingService);

  const callId = `call_fast_accept_${Date.now()}`;
  try {
    let signalWriteStarted!: () => void;
    const writeStartedPromise = new Promise<void>((resolve) => {
      signalWriteStarted = resolve;
    });
    let resolvePreAnswerWrite!: () => void;
    const preAnswerWriteDeferred = new Promise<void>((resolve) => {
      resolvePreAnswerWrite = resolve;
    });

    (callSignalingService as any).listenToCallerCandidates = () => () => {};
    (callSignalingService as any).addCalleeCandidate = () => {};
    (callSignalingService as any).flushIceCandidates = async () => {};
    (callSignalingService as any).setCallPreAnswer = async () => {
      signalWriteStarted();
      await preAnswerWriteDeferred;
    };

    const preconnectPromise = startCalleePreconnect(
      {
        id: callId,
        sessionId: `chat_fast_${Date.now()}`,
        conversationId: "caller_fast_receiver_fast",
        callerId: "caller_fast",
        callerName: "Caller",
        receiverId: "receiver_fast",
        receiverName: "Receiver",
        status: "ringing",
        callType: "audio",
        skillName: "Chat Call",
        offer: {
          type: "offer",
          sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:offer_fast\r\n",
        },
      },
      {
        currentUid: "receiver_fast",
        cachedChats: [
          {
            id: "caller_fast_receiver_fast",
            participantIds: ["caller_fast", "receiver_fast"],
            requestStatus: "accepted",
          },
        ],
        ensureIceServers: async () => [{ urls: "stun:stun.l.google.com:19302" }],
      }
    );

    // Wait until setCallPreAnswer write is actively in flight
    await writeStartedPromise;

    // Simulate fast Accept right while preAnswer write is still in flight
    callSignalingService.markCallAccepted(callId);
    let reuseSettledEarly = false;
    const reusePromise = consumePreconnectSessionAsync(callId).then((res) => {
      reuseSettledEarly = true;
      return res;
    });

    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(reuseSettledEarly, false, "consumePreconnectSessionAsync must await in-flight preAnswer write");
    assert.equal(pcCloseCount, 0, "PeerConnection must NOT be closed while awaiting in-flight preAnswer write");

    // Finish Firestore preAnswer write
    resolvePreAnswerWrite();

    const [startedSession, reusedSession] = await Promise.all([preconnectPromise, reusePromise]);
    assert.ok(startedSession, "startCalleePreconnect must finish cleanly after fast accept");
    assert.ok(reusedSession, "consumePreconnectSessionAsync must reuse session after awaiting preAnswer write");
    assert.equal(reusedSession!.preAnswerWritten, true);
    assert.equal(reusedSession!.webrtc, startedSession!.webrtc);
    assert.equal(pcCloseCount, 0, "Session PeerConnection must survive fast accept without recreation");

    reusedSession!.webrtc.close();
  } finally {
    (callSignalingService as any).setCallPreAnswer = origSetCallPreAnswer;
    (callSignalingService as any).listenToCallerCandidates = origListenToCallerCandidates;
    (callSignalingService as any).addCalleeCandidate = origAddCalleeCandidate;
    (callSignalingService as any).flushIceCandidates = origFlushIceCandidates;
    destroyPreconnect(callId, "test cleanup");
    (globalThis as any).RTCPeerConnection = prevPc;
    (globalThis as any).MediaStream = prevMediaStream;
    (globalThis as any).RTCSessionDescription = prevSessionDesc;
  }
});

test("Case 3 (App restart): Caller rebuilds stable PC for cleared preAnswer and Callee skips stale offer to answer NEW offer", async () => {
  const prevPc = (globalThis as any).RTCPeerConnection;
  const prevMediaStream = (globalThis as any).MediaStream;
  const prevSessionDesc = (globalThis as any).RTCSessionDescription;
  const prevIceCand = (globalThis as any).RTCIceCandidate;

  let offerCounter = 0;
  let pcInstances = 0;
  const rejectedRemoteSets: string[] = [];
  const acceptedCandidates: Array<{ candidate: string; ufrag?: string | null }> = [];

  class MockRestartRecoveryPeerConnection {
    signalingState: RTCSignalingState = "stable";
    connectionState: RTCPeerConnectionState = "new";
    iceConnectionState: RTCIceConnectionState = "new";
    iceGatheringState: RTCIceGatheringState = "complete";
    currentLocalDescription: RTCSessionDescription | null = null;
    currentRemoteDescription: RTCSessionDescription | null = null;
    localDescription: RTCSessionDescription | null = null;
    remoteDescription: RTCSessionDescription | null = null;
    private isAnswerer = false;

    constructor() {
      pcInstances += 1;
    }

    createDataChannel() {
      return { readyState: "open", send() {}, close() {} };
    }
    getSenders() {
      return [];
    }
    getTransceivers() {
      return [];
    }
    async createOffer() {
      offerCounter += 1;
      const ufrag = offerCounter === 1 ? "caller_ufrag_1" : "caller_ufrag_2";
      return {
        type: "offer" as RTCSdpType,
        sdp: `v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:${ufrag}\r\n`,
      };
    }
    async createAnswer() {
      return {
        type: "answer" as RTCSdpType,
        sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:callee_restart_ufrag_2\r\n",
      };
    }
    async setLocalDescription(desc: any) {
      this.localDescription = desc;
      this.currentLocalDescription = desc;
      if (desc.type === "offer") {
        this.signalingState = "have-local-offer";
      } else {
        this.signalingState = "stable";
      }
    }
    async setRemoteDescription(desc: any) {
      if (desc.type === "answer" && this.signalingState !== "have-local-offer") {
        rejectedRemoteSets.push(`ignored_${this.signalingState}`);
        throw new Error(`InvalidStateError: signalingState is ${this.signalingState}`);
      }
      this.remoteDescription = desc;
      this.currentRemoteDescription = desc;
      if (desc.type === "offer") {
        this.isAnswerer = true;
        this.signalingState = "have-remote-offer";
      } else {
        this.signalingState = "stable";
      }
    }
    addTransceiver() {
      return { direction: "sendrecv", sender: { track: null }, receiver: { track: null } };
    }
    async addIceCandidate(cand: any) {
      acceptedCandidates.push({
        candidate: cand.candidate,
        ufrag: cand.usernameFragment,
      });
    }
    close() {
      this.signalingState = "closed";
    }
  }

  (globalThis as any).RTCPeerConnection = MockRestartRecoveryPeerConnection;
  (globalThis as any).MediaStream = FakeMediaStream;
  (globalThis as any).RTCSessionDescription = class {
    type: RTCSdpType;
    sdp: string;
    constructor(init: { type: RTCSdpType; sdp: string }) {
      this.type = init.type;
      this.sdp = init.sdp;
    }
  };
  (globalThis as any).RTCIceCandidate = class {
    candidate: string;
    sdpMid: string | null;
    sdpMLineIndex: number | null;
    usernameFragment: string | null;
    constructor(init: RTCIceCandidateInit) {
      this.candidate = init.candidate || "";
      this.sdpMid = init.sdpMid ?? null;
      this.sdpMLineIndex = init.sdpMLineIndex ?? null;
      this.usernameFragment = init.usernameFragment ?? null;
    }
  };

  try {
    const callerRtc = new WebRTCService();
    callerRtc.initPeerConnection(undefined, null, { enableVideo: false, isAnswerer: false });

    // 1. Caller creates Offer 1 and applies stale preAnswer -> Caller PC is now "stable"
    const offer1 = await callerRtc.createOffer();
    assert.ok(offer1.sdp?.includes("caller_ufrag_1"));
    assert.equal(callerRtc.getSignalingState(), "have-local-offer");

    const stalePreAnswerSdp =
      "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:stale_pre_ufrag_1\r\n";
    await callerRtc.setRemoteAnswer(stalePreAnswerSdp);
    assert.equal(callerRtc.getSignalingState(), "stable");

    // Without rebuild, a new answer from a restarted callee is silently ignored in "stable" state
    const answerBeforeRebuildSdp =
      "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:callee_restart_ufrag_2\r\n";
    await callerRtc.setRemoteAnswer(answerBeforeRebuildSdp);
    assert.equal(callerRtc.getPeerConnection()?.remoteDescription?.sdp, stalePreAnswerSdp);

    // 2. Callee restarted (no local pre-connect PC) while call doc has preAnswer -> clears preAnswer to null, waits for NEW offer.
    // Caller detects preAnswer became null -> rebuilds PC, retires dead preAnswer ufrags, creates NEW Offer 2.
    callerRtc.initPeerConnection(undefined, null, { enableVideo: false, isAnswerer: false });
    callerRtc.retireRemoteSdpUfrags(stalePreAnswerSdp);

    // Any late candidate from the dead preAnswer ufrag arriving before Answer 2 must be dropped immediately
    await callerRtc.addIceCandidate({
      candidate: "candidate:1 1 UDP 2122252543 192.0.2.1 50000 typ host ufrag stale_pre_ufrag_1",
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "stale_pre_ufrag_1",
    });
    assert.equal(acceptedCandidates.length, 0, "Stale candidate from cleared preAnswer ufrag must be discarded");

    const offer2 = await callerRtc.createOffer();
    assert.ok(offer2.sdp?.includes("caller_ufrag_2"));
    assert.equal(callerRtc.getSignalingState(), "have-local-offer");

    // 3. Restarted Callee creates fresh Answer 2 against NEW Offer 2, and rebuilt Caller applies it cleanly
    const restartedCalleeRtc = new WebRTCService();
    restartedCalleeRtc.initPeerConnection(undefined, null, { enableVideo: false, isAnswerer: true });
    const answer2 = await restartedCalleeRtc.createAnswer(offer2.sdp!, { iceGatheringTimeoutMs: 0 });

    await callerRtc.setRemoteAnswer(answer2.sdp);
    assert.equal(callerRtc.getSignalingState(), "stable");
    assert.equal(callerRtc.getPeerConnection()?.remoteDescription?.sdp, answer2.sdp);
    assert.equal(pcInstances, 3);
    assert.equal(rejectedRemoteSets.length, 0);

    // Fresh candidate matching Answer 2's ufrag is accepted normally
    await callerRtc.addIceCandidate({
      candidate: "candidate:2 1 UDP 2122252543 192.0.2.2 50001 typ host ufrag callee_restart_ufrag_2",
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "callee_restart_ufrag_2",
    });
    assert.equal(acceptedCandidates.length, 1);
    assert.equal(acceptedCandidates[0].ufrag, "callee_restart_ufrag_2");

    callerRtc.close();
    restartedCalleeRtc.close();
  } finally {
    (globalThis as any).RTCPeerConnection = prevPc;
    (globalThis as any).MediaStream = prevMediaStream;
    (globalThis as any).RTCSessionDescription = prevSessionDesc;
    (globalThis as any).RTCIceCandidate = prevIceCand;
  }

  // Structural verification of ChatCallModal & callSignalingService recovery wiring
  const chatCallSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/ChatCallModal.tsx"), "utf8");
  assert.ok(chatCallSrc.includes("rebuildCallerForClearedPreAnswer"), "Caller must rebuild PC when preAnswer is cleared");
  assert.ok(chatCallSrc.includes("deferAcceptMediaUntilRebuild"), "Caller must defer accept media check until rebuild completes");
  assert.ok(chatCallSrc.includes("callSignalingService.clearCallPreAnswer(callId)"), "Callee must set preAnswer=null on app restart");
  assert.ok(chatCallSrc.includes("stalePreAnswerOfferSdp"), "Callee must skip stale offer and wait for NEW offer");
  assert.ok(chatCallSrc.includes("callSignalingService.setCallOffer(callId, newOffer)"), "Caller must write NEW offer after rebuild");
  assert.ok(chatCallSrc.includes('callSignalingService.resetIceCandidateCounts(callId, "caller")'));
  assert.ok(chatCallSrc.includes('callSignalingService.resetIceCandidateCounts(callId, "callee")'));

  const signalingSrc = fs.readFileSync(path.resolve(process.cwd(), "src/services/callSignalingService.ts"), "utf8");
  assert.ok(signalingSrc.includes("public async clearCallPreAnswer(callId: string)"));
  assert.ok(signalingSrc.includes("preAnswer: null"));
});

