import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  getResolvedIceServers,
  METERED_DEFAULT_TURN_URLS,
  METERED_STANDARD_TURN_URLS,
  normalizeStunUrl,
  normalizeTurnUrl,
  resolveIceServersWithDynamicFallback,
} from "../api/webrtc/ice-servers";
import { sanitizeFirebaseProjectId } from "../server/securityUtils";
import { isCallDebugEnabled, SHOW_CALL_DEBUG } from "../src/config/featureFlags";
import { buildCallDebugSnapshotText } from "../src/components/CallDebugOverlay";
import { auth } from "../src/firebase";
import {
  callSignalingService,
  generateUniqueCallId,
  generateUniqueSessionId,
  isBusyCallOutcome,
  isPartnerPresenceBusy,
  resolveMutualGlare,
} from "../src/services/callSignalingService";
import { attachCallNetworkMonitor } from "../src/services/mobile/network";
import {
  parseSdpIceUfrags,
  RemoteVideoHealthTracker,
  resolveAnswererMediaWithFallback,
  sanitizeIceServers,
  sanitizeIceUrl,
  WebRTCService,
} from "../src/services/webrtcService";
import {
  DEFAULT_PRODUCTION_BACKEND_URL,
  formatFriendlyApiError,
  getProductionBackendUrl,
  isNetworkFetchError,
  shouldUseSameOriginOnWeb,
} from "../src/utils/apiConfig";

test("isBusyCallOutcome detects busy outcomes without false positives", () => {
  assert.equal(isBusyCallOutcome({ status: "busy" }), true);
  assert.equal(
    isBusyCallOutcome({ status: "rejected", endReason: "user_busy" }),
    true
  );
  assert.equal(
    isBusyCallOutcome({ status: "ended", endReason: "busy" }),
    true
  );

  assert.equal(
    isBusyCallOutcome({ status: "rejected", endReason: "User declined the call" }),
    false
  );
  assert.equal(
    isBusyCallOutcome({ status: "ended", endReason: "glare_merged" }),
    false
  );
  assert.equal(isBusyCallOutcome({ status: "ringing" }), false);
  assert.equal(isBusyCallOutcome(null), false);
});

test("resolveMutualGlare breaks simultaneous dialing ties symmetrically and returns busy when connected", () => {
  const uidA = "alpha_user_1";
  const uidB = "zeta_user_2";

  // Symmetric resolution: exactly one keeps outgoing and one switches to incoming
  assert.equal(resolveMutualGlare(uidA, uidB, false), "keep_outgoing");
  assert.equal(resolveMutualGlare(uidB, uidA, false), "switch_to_incoming");

  // Once connected, any new incoming call triggers busy regardless of UID order
  assert.equal(resolveMutualGlare(uidA, uidB, true), "busy");
  assert.equal(resolveMutualGlare(uidB, uidA, true), "busy");
});

test("isPartnerPresenceBusy never blocks partner in same Live Swap session while still blocking 3rd-party calls", () => {
  const now = Date.now();

  // Partner waiting in the same Live Swap session must NOT be marked busy
  assert.equal(
    isPartnerPresenceBusy(
      {
        inCall: true,
        inCallUpdatedAt: now,
        inCallSessionId: "sess_live_1",
        inCallPartnerUid: "user_A",
        inCallState: "waiting",
      },
      { sessionId: "sess_live_1", currentUserId: "user_A", callId: "call_1" }
    ),
    false
  );

  // Partner actively talking with a DIFFERENT user in a different session MUST be busy
  assert.equal(
    isPartnerPresenceBusy(
      {
        inCall: true,
        inCallUpdatedAt: now,
        inCallSessionId: "sess_other_9",
        inCallPartnerUid: "user_C",
        inCallId: "call_other_9",
        inCallState: "active",
      },
      { sessionId: "sess_live_1", currentUserId: "user_A", callId: "call_1" }
    ),
    true
  );

  // Stale presence older than 2 hours is ignored
  assert.equal(
    isPartnerPresenceBusy(
      {
        inCall: true,
        inCallUpdatedAt: now - 3 * 60 * 60 * 1000,
        inCallSessionId: "sess_other_9",
        inCallPartnerUid: "user_C",
        inCallState: "active",
      },
      { sessionId: "sess_live_1", currentUserId: "user_A", callId: "call_1" }
    ),
    false
  );
});

test("callSignalingService active call context tracks partner, caller role, connected status, and clears cleanly", () => {
  const sessionId = generateUniqueSessionId("test_sess");
  const callId = generateUniqueCallId(sessionId);

  callSignalingService.registerActiveCall(sessionId, callId, {
    partnerUid: "partner_123",
    isCaller: true,
    isConnected: false,
  });

  const beforeConnect = callSignalingService.getActiveCallContext();
  assert.equal(callSignalingService.isUserInCall(), true);
  assert.equal(beforeConnect.sessionId, sessionId);
  assert.equal(beforeConnect.callId, callId);
  assert.equal(beforeConnect.partnerUid, "partner_123");
  assert.equal(beforeConnect.isCaller, true);
  assert.equal(beforeConnect.isConnected, false);

  callSignalingService.setActiveCallConnected(callId);
  const afterConnect = callSignalingService.getActiveCallContext();
  assert.equal(afterConnect.isConnected, true);

  callSignalingService.unregisterActiveCall(sessionId, callId);
  const afterClear = callSignalingService.getActiveCallContext();
  assert.equal(callSignalingService.isUserInCall(), false);
  assert.equal(afterClear.callId, null);
  assert.equal(afterClear.sessionId, null);
  assert.equal(afterClear.partnerUid, null);
  assert.equal(afterClear.isConnected, false);
});

test("ICE URL sanitization and TURN detection identify relay servers accurately", () => {
  assert.equal(sanitizeIceUrl("turn://relay.example.com:3478", true), "turn:relay.example.com:3478");
  assert.equal(sanitizeIceUrl("relay.example.com:5349?transport=tls", true), "turns:relay.example.com:5349?transport=tls");

  const stunOnly = sanitizeIceServers([{ urls: "stun:stun.l.google.com:19302" }]);
  assert.equal(WebRTCService.hasTurnServer(stunOnly), false);

  const withTurn = sanitizeIceServers([
    { urls: "stun:stun.l.google.com:19302" },
    {
      urls: ["turn://global.relay.metered.ca:80", "turns:global.relay.metered.ca:443?transport=tcp"],
      username: "u",
      credential: "p",
    },
  ]);
  assert.equal(WebRTCService.hasTurnServer(withTurn), true);
});

test("Network fetch errors never leak raw 'Failed to fetch' strings to user-facing messages", () => {
  const typeErr = new TypeError("Failed to fetch");
  assert.equal(isNetworkFetchError(typeErr), true);
  assert.equal(
    formatFriendlyApiError(typeErr, "Could not save review right now."),
    "Could not save review right now."
  );

  const iosSafariErr = new Error("Load failed");
  assert.equal(isNetworkFetchError(iosSafariErr), true);
  assert.equal(
    formatFriendlyApiError(iosSafariErr, "Friendly fallback"),
    "Friendly fallback"
  );

  assert.equal(
    formatFriendlyApiError(new Error("Rating must be between 1 and 5."), "Friendly fallback"),
    "Rating must be between 1 and 5."
  );
});

test("Production backend default URL targets deployed Vercel backend (https://swap-skill1.vercel.app)", () => {
  assert.equal(DEFAULT_PRODUCTION_BACKEND_URL, "https://swap-skill1.vercel.app");
  assert.equal(getProductionBackendUrl(), "https://swap-skill1.vercel.app");
});

test("ICE server resolver removes dead stun.relay.metered.ca, removes ExpressTurn, never converts STUN to TURN, and exposes Metered diagnostics", () => {
  // Never coerce STUN URLs into TURN
  assert.equal(normalizeTurnUrl("stun:stun.l.google.com:19302"), "");
  assert.equal(normalizeTurnUrl("stuns://stun.example.com:5349"), "");
  assert.equal(normalizeTurnUrl("turn:free.expressturn.com:3478"), "");
  assert.equal(normalizeTurnUrl("turn://global.relay.metered.ca:80"), "turn:global.relay.metered.ca:80");

  // Dead STUN host rejected
  assert.equal(normalizeStunUrl("stun:stun.relay.metered.ca:80"), "");
  assert.equal(normalizeStunUrl("stun:stun.l.google.com:19302"), "stun:stun.l.google.com:19302");

  // sanitizeIceUrl also drops dead/obsolete hosts and rejects credential-less TURN entries
  assert.equal(sanitizeIceUrl("stun:stun.relay.metered.ca:80"), null);
  assert.equal(sanitizeIceUrl("turn:free.expressturn.com:3478", true), null);
  const droppedMissingCredTurn = sanitizeIceServers([
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "turn:global.relay.metered.ca:80", username: "", credential: "" },
  ]);
  assert.equal(WebRTCService.hasTurnServer(droppedMissingCredTurn), false);

  const envKeys = [
    "EXPRESSTURN_URL",
    "EXPRESSTURN_USERNAME",
    "EXPRESSTURN_CREDENTIAL",
    "METERED_TURN_URL",
    "METERED_TURN_USERNAME",
    "METERED_TURN_CREDENTIAL",
    "TURN_URL",
    "TURN_USERNAME",
    "TURN_CREDENTIAL",
  ];
  const savedEnv: Record<string, string | undefined> = {};
  for (const k of envKeys) savedEnv[k] = process.env[k];

  try {
    for (const k of envKeys) delete process.env[k];
    // Even if stale ExpressTurn vars exist, ExpressTurn must be ignored
    process.env.EXPRESSTURN_URL = "turn:free.expressturn.com:3478";
    process.env.EXPRESSTURN_USERNAME = "stale";
    process.env.EXPRESSTURN_CREDENTIAL = "stale";

    const missingCreds = getResolvedIceServers();
    assert.equal(missingCreds.turnConfigured, false);
    assert.equal(missingCreds.turnEnabled, false);
    assert.equal(missingCreds.turnProvider, null);
    assert.match(missingCreds.diagnostic, /METERED_TURN_USERNAME/);
    assert.match(missingCreds.diagnostic, /METERED_TURN_CREDENTIAL/);
    assert.equal(
      missingCreds.iceServers.some((s) => JSON.stringify(s.urls).includes("expressturn") || JSON.stringify(s.urls).includes("stun.relay.metered.ca")),
      false
    );

    // Configured Metered creds emit all 4 Metered relay endpoints + credentials
    process.env.METERED_TURN_USERNAME = "metered_user_ok";
    process.env.METERED_TURN_CREDENTIAL = "metered_pass_ok";
    const configured = getResolvedIceServers();
    assert.equal(configured.turnConfigured, true);
    assert.equal(configured.turnEnabled, true);
    assert.equal(configured.turnProvider, "metered");
    const meteredEntry = configured.iceServers.find((s) => s.username === "metered_user_ok");
    assert.ok(meteredEntry);
    assert.equal(meteredEntry?.credential, "metered_pass_ok");
    assert.deepEqual(meteredEntry?.urls, METERED_DEFAULT_TURN_URLS);
  } finally {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }
});

test("WebRTCService.fetchIceServers retries transient failures and verifyMediaFlow gates Connected status on real transport/RTP", async () => {
  const prevFetch = globalThis.fetch;
  let calls = 0;

  WebRTCService.resetIceCacheForTests();
  Object.defineProperty(auth, "currentUser", {
    configurable: true,
    get: () => ({ uid: "test_uid_1", getIdToken: async () => "fake_token" }),
  });

  (globalThis as any).fetch = async () => {
    calls++;
    if (calls === 1) {
      return { ok: false, status: 503, json: async () => ({ error: "cold start" }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        iceServers: [
          { urls: "stun:stun.l.google.com:19302" },
          {
            urls: ["turn:global.relay.metered.ca:80", "turns:global.relay.metered.ca:443?transport=tcp"],
            username: "u_retry",
            credential: "p_retry",
          },
        ],
        turnConfigured: true,
        turnProvider: "metered",
        diagnostic: "ok",
      }),
    };
  };

  try {
    const servers = await WebRTCService.fetchIceServers(true);
    assert.equal(calls, 2, "fetchIceServers must retry once after transient 503");
    assert.equal(WebRTCService.hasTurnServer(servers), true);
    assert.equal(WebRTCService.getLastIceBootstrapStatus().turnProvider, "metered");

    // Verify verifyMediaFlow rejects unconnected peerConnections when getStats returns 0 bytes
    const webrtc = new WebRTCService();
    (webrtc as any).peerConnection = {
      signalingState: "stable",
      connectionState: "connecting",
      iceConnectionState: "checking",
      getStats: async () => new Map([["r1", { type: "inbound-rtp", kind: "audio", bytesReceived: 0 }]]),
    };
    const unconnectedFlow = await webrtc.verifyMediaFlow();
    assert.equal(unconnectedFlow.connected, false);
    assert.equal(unconnectedFlow.mediaFlowing, false);

    (webrtc as any).peerConnection.connectionState = "connected";
    (webrtc as any).peerConnection.iceConnectionState = "connected";
    (webrtc as any).peerConnection.getStats = async () =>
      new Map([
        ["r1", { type: "inbound-rtp", kind: "audio", bytesReceived: 1240 }],
        ["r2", { type: "inbound-rtp", kind: "video", bytesReceived: 8420 }],
      ]);
    const connectedFlow = await webrtc.verifyMediaFlow();
    assert.equal(connectedFlow.connected, true);
    assert.equal(connectedFlow.mediaFlowing, true);
    assert.equal(connectedFlow.inboundAudioBytes, 1240);
    assert.equal(connectedFlow.inboundVideoBytes, 8420);
  } finally {
    delete (auth as any).currentUser;
    (globalThis as any).fetch = prevFetch;
    WebRTCService.resetIceCacheForTests();
  }
});

test("CallSignalingService buffers caller ICE candidates before calls/{callId} exists & modals do not blindly mark Connected", async () => {
  const callId = generateUniqueCallId("ice_buffer_test");
  await callSignalingService.addCallerCandidate(callId, {
    candidate: "candidate:1 1 udp 2122260223 192.168.1.10 54321 typ host",
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: "ufrag",
  } as RTCIceCandidate);

  assert.equal(callSignalingService.isCallerCallDocCreated(callId), false);
  const queues = (callSignalingService as any).iceFlushQueues as Map<string, { items: any[] }>;
  assert.equal(queues.get(`caller:${callId}`)?.items.length, 1, "Caller ICE candidate must stay buffered until call doc exists");

  // Attempting manual flush before createdCallDocs must keep item buffered
  callSignalingService.flushIceCandidates("caller", callId);
  assert.equal(queues.get(`caller:${callId}`)?.items.length, 1);
  callSignalingService.markCallTerminated(callId);

  const chatSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/ChatCallModal.tsx"), "utf8");
  const liveSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/LiveSwapCallModal.tsx"), "utf8");
  assert.equal(chatSrc.includes("confirmPeerConnected"), true);
  assert.equal(liveSrc.includes("confirmOffererConnected"), true);
  assert.equal(liveSrc.includes("confirmAnswererConnected"), true);
  assert.equal(chatSrc.includes("checks % 8"), false, "Video srcObject must not be reset every 8th poll check");
});

test("WebRTCService waits for delayed auth restoration, validates TURN creds strictly, and verifies relay via getStats()", async () => {
  const prevFetch = globalThis.fetch;
  let currentUser: any = null;
  let authListener: ((u: any) => void) | null = null;

  WebRTCService.resetIceCacheForTests();
  Object.defineProperty(auth, "currentUser", {
    configurable: true,
    get: () => currentUser,
  });
  const prevOnAuthStateChanged = (auth as any).onAuthStateChanged;
  (auth as any).onAuthStateChanged = (cb: (u: any) => void) => {
    authListener = cb;
    return () => {
      authListener = null;
    };
  };

  let fetchCount = 0;
  (globalThis as any).fetch = async () => {
    fetchCount++;
    // Simulate backend accidentally setting turnEnabled=true but omitting TURN credentials -> must NOT mark turnConfigured=true
    return {
      ok: true,
      status: 200,
      json: async () => ({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
        turnEnabled: true,
        turnProvider: "metered",
      }),
    };
  };

  try {
    const fetchPromise = WebRTCService.fetchIceServers(true);
    setTimeout(() => {
      currentUser = { uid: "delayed_uid", getIdToken: async () => "delayed_tok" };
      authListener?.(currentUser);
    }, 30);

    const servers = await fetchPromise;
    assert.equal(fetchCount, 1, "fetchIceServers must wait for restored auth user before hitting /api/webrtc/ice-servers");
    assert.equal(WebRTCService.hasTurnServer(servers), false);
    assert.equal(WebRTCService.getLastIceBootstrapStatus().turnConfigured, false, "STUN-only response must never be marked turnConfigured=true");

    const webrtc = new WebRTCService();
    (webrtc as any).peerConnection = {
      signalingState: "stable",
      connectionState: "connected",
      iceConnectionState: "connected",
      getStats: async () =>
        new Map<string, any>([
          ["loc1", { id: "loc1", type: "local-candidate", candidateType: "relay" }],
          ["rem1", { id: "rem1", type: "remote-candidate", candidateType: "srflx" }],
          ["pair1", { id: "pair1", type: "candidate-pair", state: "succeeded", nominated: true, localCandidateId: "loc1", remoteCandidateId: "rem1" }],
          ["rtp1", { id: "rtp1", type: "inbound-rtp", kind: "audio", bytesReceived: 512 }],
        ]),
    };
    const relayFlow = await webrtc.verifyMediaFlow();
    assert.equal(relayFlow.connected, true);
    assert.equal(relayFlow.usingRelay, true);
  } finally {
    delete (auth as any).currentUser;
    (auth as any).onAuthStateChanged = prevOnAuthStateChanged;
    (globalThis as any).fetch = prevFetch;
    WebRTCService.resetIceCacheForTests();
  }
});

test("Native accepted-call handling registers listener before pending poll and retains pending call until JS handoff", () => {
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), "src/App.tsx"), "utf8");
  const pluginSrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/CallForegroundPlugin.java"),
    "utf8"
  );

  const listenerIdx = appSrc.indexOf("mobileForegroundService.onCallAcceptedNatively(handleNativeAcceptedCall)");
  const pendingIdx = appSrc.indexOf("mobileForegroundService.getPendingAcceptedCall().then(handleNativeAcceptedCall)");
  assert.ok(listenerIdx > 0 && pendingIdx > 0 && listenerIdx < pendingIdx, "onCallAcceptedNatively must register before getPendingAcceptedCall()");
  assert.equal(appSrc.includes("handledAcceptedCallIdsRef"), true);
  assert.equal(appSrc.includes("waitForAuthReadyBeforeJoin"), true);

  const getPendingBody = pluginSrc.slice(
    pluginSrc.indexOf("public void getPendingAcceptedCall("),
    pluginSrc.indexOf("public void clearPendingAcceptedCall(")
  );
  assert.equal(
    getPendingBody.includes("Resolving getPendingAcceptedCall from memory cache (retained until JS handoff clears)"),
    true
  );
  assert.equal(getPendingBody.includes(".remove(\"pending_accepted_call_id\")\n                        .apply();\n                call.resolve(ret);"), false);
});

test("ICE candidate signatures distinguish ICE restarts by ufrag/generation and resetIceCandidateCounts preserves pending buffers", async () => {
  const candA = "candidate:1 1 udp 2122260223 192.168.1.10 54321 typ host generation 0 ufrag abcd";
  const candB = "candidate:1 1 udp 2122260223 192.168.1.10 54321 typ host generation 1 ufrag efgh";

  const sigA = callSignalingService.getIceSignature(candA, 0, "abcd");
  const sigB = callSignalingService.getIceSignature(candB, 0, "efgh");
  assert.notEqual(sigA, sigB, "ICE candidates from a new restart generation/ufrag must not collide with prior generation");

  const callId = generateUniqueCallId("ice_restart_reset");
  await callSignalingService.addCallerCandidate(callId, {
    candidate: candA,
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: "abcd",
  } as RTCIceCandidate);
  await callSignalingService.addCalleeCandidate(callId, {
    candidate: candA,
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: "abcd",
  } as RTCIceCandidate);

  const seenMap = (callSignalingService as any).seenIceSignatures as Map<string, Set<string>>;
  const queues = (callSignalingService as any).iceFlushQueues as Map<string, { items: any[] }>;
  assert.equal(seenMap.get(`caller:${callId}`)?.has(sigA), true);
  assert.equal(seenMap.get(`callee:${callId}`)?.has(sigA), true);
  assert.equal(queues.get(`caller:${callId}`)?.items.length, 1);

  // Resetting caller counters/signatures must NOT wipe un-flushed buffered caller candidates or callee signatures
  callSignalingService.resetIceCandidateCounts(callId, "caller");
  assert.equal(seenMap.has(`caller:${callId}`), false);
  assert.equal(seenMap.get(`callee:${callId}`)?.has(sigA), true);
  assert.equal(queues.get(`caller:${callId}`)?.items.length, 1);

  callSignalingService.markCallTerminated(callId);
});

test("WebRTCService.verifyMediaFlow attributes usingRelay strictly to transport.selectedCandidatePairId", async () => {
  const webrtc = new WebRTCService();
  (webrtc as any).peerConnection = {
    signalingState: "stable",
    connectionState: "connected",
    iceConnectionState: "connected",
    getStats: async () =>
      new Map<string, any>([
        ["loc_relay", { id: "loc_relay", type: "local-candidate", candidateType: "relay", protocol: "tcp" }],
        ["rem_relay", { id: "rem_relay", type: "remote-candidate", candidateType: "relay", protocol: "tcp" }],
        ["pair_relay_unused", { id: "pair_relay_unused", type: "candidate-pair", state: "succeeded", localCandidateId: "loc_relay", remoteCandidateId: "rem_relay" }],
        ["loc_host", { id: "loc_host", type: "local-candidate", candidateType: "host", protocol: "udp" }],
        ["rem_srflx", { id: "rem_srflx", type: "remote-candidate", candidateType: "srflx", protocol: "udp" }],
        ["pair_selected_direct", { id: "pair_selected_direct", type: "candidate-pair", state: "succeeded", localCandidateId: "loc_host", remoteCandidateId: "rem_srflx" }],
        ["t1", { id: "t1", type: "transport", selectedCandidatePairId: "pair_selected_direct" }],
        ["rtp1", { id: "rtp1", type: "inbound-rtp", kind: "audio", bytesReceived: 2048 }],
      ]),
  };

  const directFlow = await webrtc.verifyMediaFlow();
  assert.equal(directFlow.connected, true);
  assert.equal(directFlow.usingRelay, false, "Unused relay pair must not report usingRelay=true when transport selects host/srflx");
  assert.equal(directFlow.localCandidateType, "host");
  assert.equal(directFlow.remoteCandidateType, "srflx");
  assert.equal(directFlow.selectedProtocol, "udp");
  assert.equal(directFlow.selectedCandidatePairState, "succeeded");

  // Flip transport selection to the relay pair -> must now report usingRelay=true
  (webrtc as any).peerConnection.getStats = async () =>
    new Map<string, any>([
      ["loc_relay", { id: "loc_relay", type: "local-candidate", candidateType: "relay", protocol: "tcp" }],
      ["rem_srflx", { id: "rem_srflx", type: "remote-candidate", candidateType: "srflx", protocol: "udp" }],
      ["pair_relay", { id: "pair_relay", type: "candidate-pair", state: "succeeded", localCandidateId: "loc_relay", remoteCandidateId: "rem_srflx" }],
      ["t1", { id: "t1", type: "transport", selectedCandidatePairId: "pair_relay" }],
      ["rtp1", { id: "rtp1", type: "inbound-rtp", kind: "audio", bytesReceived: 4096 }],
    ]);

  const relayFlow = await webrtc.verifyMediaFlow();
  assert.equal(relayFlow.usingRelay, true);
  assert.equal(relayFlow.localCandidateType, "relay");
  assert.equal(relayFlow.selectedProtocol, "tcp");
});

test("WebRTCService.restartIce preserves pending candidates and modals wire signaled ICE restarts for network/foreground recovery", async () => {
  const webrtc = new WebRTCService();
  let createOfferCalled = false;
  (webrtc as any).peerConnection = {
    signalingState: "have-remote-offer",
    createOffer: async () => {
      createOfferCalled = true;
      return { type: "offer", sdp: "v=0" };
    },
  };
  (webrtc as any).pendingCandidates = [{ candidate: "candidate:1 1 udp 1 10.0.0.1 1234 typ host" }];

  const deferred = await webrtc.restartIce();
  assert.equal(deferred, null, "restartIce must defer when signalingState=have-remote-offer");
  assert.equal(createOfferCalled, false);
  assert.equal((webrtc as any).pendingCandidates.length, 1, "restartIce must not discard buffered pendingCandidates");

  const chatSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/ChatCallModal.tsx"), "utf8");
  const liveSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/LiveSwapCallModal.tsx"), "utf8");
  assert.equal(chatSrc.includes("resetIceCandidateCounts(callId, \"caller\")"), true);
  assert.equal(chatSrc.includes("resetIceCandidateCounts(callId, \"callee\")"), true);
  assert.equal(liveSrc.includes("triggerIceRecoveryRef"), true);
  assert.equal(liveSrc.includes("resetIceCandidateCounts(callId, \"callee\")"), true);
  assert.equal(liveSrc.includes("triggerOffererIceRestart(\"answerer request\", true)"), true);

  // TURN URL hardening checks
  assert.equal(normalizeTurnUrl("turn:user@global.relay.metered.ca:80"), "");
  assert.equal(normalizeTurnUrl("turns:global.relay.metered.ca:443?transport=tcp"), "turns:global.relay.metered.ca:443?transport=tcp");
});

test("attachCallNetworkMonitor initializes baseline type, detects first cellular<->wifi switch, and skips initial/unknown healthy restarts", async () => {
  // 1. Initial cellular -> first Wi-Fi transition MUST trigger recovery
  let listener1: ((s: { connected: boolean; connectionType: string }) => void) | null = null;
  const recoveries1: Array<{ reason: string; force: boolean }> = [];
  const stop1 = attachCallNetworkMonitor({
    getCurrentStatus: async () => ({ connected: true, connectionType: "cellular" }),
    onNetworkStatusChange: (cb) => {
      listener1 = cb;
      return () => { listener1 = null; };
    },
    getConnectionState: () => "connected",
    getIceConnectionState: () => "connected",
    settleDelayMs: 5,
    onRecover: (reason, force) => recoveries1.push({ reason, force }),
  });
  await new Promise((r) => setTimeout(r, 10));
  listener1!({ connected: true, connectionType: "wifi" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(recoveries1.length, 1, "First cellular -> wifi event must be detected when initial status seeded cellular");
  assert.equal(recoveries1[0].force, true);
  stop1();

  // 2. Wi-Fi -> cellular transition MUST trigger recovery
  let listener2: ((s: { connected: boolean; connectionType: string }) => void) | null = null;
  const recoveries2: Array<{ reason: string; force: boolean }> = [];
  const stop2 = attachCallNetworkMonitor({
    getCurrentStatus: async () => ({ connected: true, connectionType: "wifi" }),
    onNetworkStatusChange: (cb) => {
      listener2 = cb;
      return () => { listener2 = null; };
    },
    getConnectionState: () => "connected",
    getIceConnectionState: () => "connected",
    settleDelayMs: 5,
    onRecover: (reason, force) => recoveries2.push({ reason, force }),
  });
  await new Promise((r) => setTimeout(r, 10));
  listener2!({ connected: true, connectionType: "cellular" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(recoveries2.length, 1, "Wi-Fi -> cellular transition must trigger recovery");
  stop2();

  // 3. Initial event (without prior baseline) & "unknown" healthy event must NOT trigger unnecessary restarts
  let listener3: ((s: { connected: boolean; connectionType: string }) => void) | null = null;
  const recoveries3: Array<{ reason: string; force: boolean }> = [];
  const stop3 = attachCallNetworkMonitor({
    getCurrentStatus: () => new Promise(() => {}),
    onNetworkStatusChange: (cb) => {
      listener3 = cb;
      return () => { listener3 = null; };
    },
    getConnectionState: () => "connected",
    getIceConnectionState: () => "connected",
    settleDelayMs: 5,
    onRecover: (reason, force) => recoveries3.push({ reason, force }),
  });
  listener3!({ connected: true, connectionType: "wifi" });
  listener3!({ connected: true, connectionType: "unknown" });
  listener3!({ connected: true, connectionType: "wifi" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(recoveries3.length, 0, "Initial and healthy unknown/same-interface events must not trigger restarts");
  stop3();
});

test("Answerer ICE deduplication handles same candidate string across generations without usernameFragment and buffers restart candidates", async () => {
  const sharedCandStr = "candidate:1 1 udp 2122260223 192.168.1.50 54321 typ host";
  const callId = generateUniqueCallId("ufragless_gen");

  // 4. CallSignalingService: same candidate string without usernameFragment across two ICE generations
  await callSignalingService.addCalleeCandidate(callId, {
    candidate: sharedCandStr,
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: null,
  } as RTCIceCandidate);
  const queues = (callSignalingService as any).iceFlushQueues as Map<string, { items: any[] }>;
  assert.equal(queues.get(`callee:${callId}`)?.items.length, 1);

  // Duplicate in same generation is dropped
  await callSignalingService.addCalleeCandidate(callId, {
    candidate: sharedCandStr,
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: null,
  } as RTCIceCandidate);
  assert.equal(queues.get(`callee:${callId}`)?.items.length, 1);

  // Resetting callee counts bumps callee ICE generation so same string in new generation is accepted while queue is preserved
  callSignalingService.resetIceCandidateCounts(callId, "callee");
  await callSignalingService.addCalleeCandidate(callId, {
    candidate: sharedCandStr,
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: null,
  } as RTCIceCandidate);
  assert.equal(queues.get(`callee:${callId}`)?.items.length, 2);
  callSignalingService.markCallTerminated(callId);

  // 5 & 6. WebRTCService Answerer: new remote ICE restart offer, missing usernameFragment, and buffered pending candidates
  const addedCandidates: any[] = [];
  let currentRemoteDesc: any = null;
  const fakePc: any = {
    signalingState: "stable",
    connectionState: "connected",
    iceConnectionState: "connected",
    get remoteDescription() {
      return currentRemoteDesc;
    },
    async setRemoteDescription(desc: any) {
      currentRemoteDesc = desc;
    },
    async setLocalDescription() {},
    async createAnswer() {
      return { type: "answer", sdp: "v=0\r\na=ice-ufrag:ans1\r\n" };
    },
    async addIceCandidate(cand: any) {
      addedCandidates.push(cand);
    },
    getSenders() { return []; },
    getTransceivers() { return []; },
    close() {},
  };

  const prevGlobals = {
    RTCPeerConnection: (globalThis as any).RTCPeerConnection,
    RTCSessionDescription: (globalThis as any).RTCSessionDescription,
    RTCIceCandidate: (globalThis as any).RTCIceCandidate,
    MediaStream: (globalThis as any).MediaStream,
  };
  (globalThis as any).RTCPeerConnection = function () { return fakePc; };
  (globalThis as any).RTCSessionDescription = class { constructor(init: any) { Object.assign(this, init); } };
  (globalThis as any).RTCIceCandidate = class { constructor(init: any) { Object.assign(this, init); } };
  (globalThis as any).MediaStream = class { getTracks() { return []; } getVideoTracks() { return []; } getAudioTracks() { return []; } };

  try {
    const answerer = new WebRTCService();
    answerer.initPeerConnection(undefined, null, { enableVideo: true, isAnswerer: true });

    await answerer.createAnswer("v=0\r\na=ice-ufrag:offerGen1\r\n");
    await answerer.addIceCandidate({ candidate: sharedCandStr, sdpMid: "0", sdpMLineIndex: 0 });
    await answerer.addIceCandidate({ candidate: sharedCandStr, sdpMid: "0", sdpMLineIndex: 0 }); // same-gen dup -> rejected
    assert.equal(addedCandidates.length, 1);

    // Future generation candidate with new usernameFragment arrives before offerGen2 -> buffered, not lost
    await answerer.addIceCandidate({
      candidate: "candidate:2 1 udp 2122260223 10.0.0.2 54322 typ host",
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "offerGen2",
    });
    assert.equal(addedCandidates.length, 1);
    assert.equal((answerer as any).pendingCandidates.length, 1);

    // Answerer processes new remote ICE restart offer -> flushes buffered candidate
    await answerer.createAnswer("v=0\r\na=ice-ufrag:offerGen2\r\n");
    assert.equal(addedCandidates.length, 2);

    // Same candidate string WITHOUT usernameFragment in new generation -> MUST NOT be suppressed by Gen 1
    await answerer.addIceCandidate({ candidate: sharedCandStr, sdpMid: "0", sdpMLineIndex: 0 });
    assert.equal(addedCandidates.length, 3);
    // Duplicate within Gen 2 -> still rejected
    await answerer.addIceCandidate({ candidate: sharedCandStr, sdpMid: "0", sdpMLineIndex: 0 });
    assert.equal(addedCandidates.length, 3);
  } finally {
    (globalThis as any).RTCPeerConnection = prevGlobals.RTCPeerConnection;
    (globalThis as any).RTCSessionDescription = prevGlobals.RTCSessionDescription;
    (globalThis as any).RTCIceCandidate = prevGlobals.RTCIceCandidate;
    (globalThis as any).MediaStream = prevGlobals.MediaStream;
  }
});

test("Video stall detection distinguishes sustained video RTP stall, intentional camera disable, and detached rendering element", async () => {
  // 7. Video RTP bytes stop increasing while audio RTP continues -> triggers recovery only after sustained threshold
  let audioBytes = 1000;
  let videoBytes = 5000;
  const liveVideoTrack = { kind: "video", id: "rv1", readyState: "live", enabled: true, muted: false };
  const rtc = new WebRTCService();
  (rtc as any).remoteStream = {
    getAudioTracks: () => [{ kind: "audio", id: "ra1", readyState: "live", enabled: true, muted: false }],
    getVideoTracks: () => [liveVideoTrack],
  };
  (rtc as any).peerConnection = {
    signalingState: "stable",
    connectionState: "connected",
    iceConnectionState: "connected",
    getTransceivers: () => [],
    getStats: async () =>
      new Map<string, any>([
        ["ra", { type: "inbound-rtp", kind: "audio", bytesReceived: audioBytes }],
        ["rv", { type: "inbound-rtp", kind: "video", bytesReceived: videoBytes, framesDecoded: 10 }],
      ]),
  };

  const flowInitial = await rtc.verifyMediaFlow();
  assert.equal(flowInitial.audioFlowing, true);
  assert.equal(flowInitial.videoFlowing, true);

  // Audio keeps increasing while video bytes freeze at 5000 (cumulative > 0, delta == 0)
  const tracker = new RemoteVideoHealthTracker({ minConsecutiveSamples: 3, minStallDurationMs: 5000 });
  audioBytes += 400;
  const stall1 = await rtc.verifyMediaFlow();
  assert.equal(stall1.audioFlowing, true);
  assert.equal(stall1.videoFlowing, false);
  const d1 = tracker.evaluate({ flow: stall1, nowMs: 1000 });
  assert.equal(d1.status, "pending_stall_confirmation");
  assert.equal(d1.shouldRequestIceRestart, false);

  audioBytes += 400;
  const d2 = tracker.evaluate({ flow: await rtc.verifyMediaFlow(), nowMs: 4000 });
  assert.equal(d2.shouldRequestIceRestart, false);

  audioBytes += 400;
  const d3 = tracker.evaluate({ flow: await rtc.verifyMediaFlow(), nowMs: 7000 });
  assert.equal(d3.status, "video_stalled_recover");
  assert.equal(d3.shouldRequestIceRestart, true);

  // 8. Receiver track.enabled=false alone does not prove remote camera off; explicit remoteCameraDisabled=true disables recovery
  liveVideoTrack.enabled = false;
  const disabledFlow = await rtc.verifyMediaFlow();
  assert.equal(disabledFlow.remoteVideoTrackState, "disabled");
  assert.equal(disabledFlow.remoteVideoExpected, true);
  const dDisabled = tracker.evaluate({ flow: disabledFlow, remoteCameraDisabled: true, nowMs: 25000 });
  assert.equal(dDisabled.status, "camera_disabled");
  assert.equal(dDisabled.shouldRequestIceRestart, false);

  // 9. Video RTP arriving (videoFlowing=true) while rendering element is detached/paused -> reattaches WITHOUT ICE restart
  liveVideoTrack.enabled = true;
  videoBytes += 3500;
  const flowingAgain = await rtc.verifyMediaFlow();
  assert.equal(flowingAgain.videoFlowing, true);
  const dDetached = tracker.evaluate({
    flow: flowingAgain,
    videoElementStatus: {
      attached: false,
      matchingTrack: false,
      paused: true,
      readyState: 0,
      videoWidth: 0,
      videoHeight: 0,
    },
    nowMs: 28000,
  });
  assert.equal(dDetached.status, "element_detached_or_paused");
  assert.equal(dDetached.shouldReattachVideoElement, true);
  assert.equal(dDetached.shouldRequestIceRestart, false);
});

test("WebRTCService.verifyMediaFlow reports unknown and usingRelay=false when selected candidate pair is missing despite unrelated succeeded relay pair", async () => {
  const rtc = new WebRTCService();
  (rtc as any).peerConnection = {
    signalingState: "stable",
    connectionState: "connected",
    iceConnectionState: "connected",
    getStats: async () =>
      new Map<string, any>([
        ["loc_relay", { id: "loc_relay", type: "local-candidate", candidateType: "relay", protocol: "tcp" }],
        ["rem_relay", { id: "rem_relay", type: "remote-candidate", candidateType: "relay", protocol: "tcp" }],
        // Unrelated succeeded relay pair WITHOUT transport.selectedCandidatePairId, selected=true, or nominated=true
        ["pair_unselected_relay", { id: "pair_unselected_relay", type: "candidate-pair", state: "succeeded", localCandidateId: "loc_relay", remoteCandidateId: "rem_relay" }],
        ["rtp1", { id: "rtp1", type: "inbound-rtp", kind: "audio", bytesReceived: 1024 }],
      ]),
  };

  const flow = await rtc.verifyMediaFlow();
  assert.equal(flow.usingRelay, false);
  assert.equal(flow.localCandidateType, "unknown");
  assert.equal(flow.remoteCandidateType, "unknown");
  assert.equal(flow.selectedProtocol, "unknown");
  assert.equal(flow.selectedCandidatePairState, "unknown");
});

test("Remote ICE candidate queue preserves future ufrags, discards retired ufrags, retries recoverable failures, and parses per-media ufrags", async () => {
  const mixedSdp = [
    "v=0",
    "a=ice-ufrag:sessFallback",
    "m=audio 9 UDP/TLS/RTP/SAVPF 111",
    "a=mid:audio0",
    "a=ice-ufrag:ufragAudio",
    "m=video 9 UDP/TLS/RTP/SAVPF 96",
    "a=ice-ufrag:ufragVideo",
    "a=mid:video1",
  ].join("\r\n");
  const parsed = parseSdpIceUfrags(mixedSdp);
  assert.equal(parsed.sessionUfrag, "sessFallback");
  assert.equal(parsed.mediaUfrags.get("audio0"), "ufragAudio");
  assert.equal(parsed.mediaUfrags.get("video1"), "ufragVideo");
  assert.equal(parsed.byMlineIndex.get(0), "ufragAudio");
  assert.equal(parsed.byMlineIndex.get(1), "ufragVideo");

  const added: any[] = [];
  let currentRemoteDesc: any = null;
  let failNextAdd = false;
  const fakePc: any = {
    signalingState: "have-local-offer",
    connectionState: "connecting",
    iceConnectionState: "checking",
    get remoteDescription() {
      return currentRemoteDesc;
    },
    async setRemoteDescription(desc: any) {
      currentRemoteDesc = desc;
      fakePc.signalingState = "stable";
    },
    async setLocalDescription() {},
    async createAnswer() {
      return { type: "answer", sdp: "v=0\r\na=ice-ufrag:ansGen\r\n" };
    },
    async addIceCandidate(cand: any) {
      if (failNextAdd) {
        failNextAdd = false;
        const err = new Error("Transient ICE state");
        err.name = "OperationError";
        throw err;
      }
      added.push(cand);
    },
    getSenders() { return []; },
    getTransceivers() { return []; },
    close() {},
  };

  const prevGlobals = {
    RTCPeerConnection: (globalThis as any).RTCPeerConnection,
    RTCSessionDescription: (globalThis as any).RTCSessionDescription,
    RTCIceCandidate: (globalThis as any).RTCIceCandidate,
    MediaStream: (globalThis as any).MediaStream,
  };
  (globalThis as any).RTCPeerConnection = function () { return fakePc; };
  (globalThis as any).RTCSessionDescription = class { constructor(init: any) { Object.assign(this, init); } };
  (globalThis as any).RTCIceCandidate = class { constructor(init: any) { Object.assign(this, init); } };
  (globalThis as any).MediaStream = class {
    tracks: any[] = [];
    getTracks() { return this.tracks; }
    getVideoTracks() { return this.tracks.filter((t) => t.kind === "video"); }
    getAudioTracks() { return this.tracks.filter((t) => t.kind === "audio"); }
    addTrack(t: any) { this.tracks.push(t); }
    removeTrack(t: any) { this.tracks = this.tracks.filter((x) => x !== t); }
  };

  try {
    const caller = new WebRTCService();
    caller.initPeerConnection(undefined, null, { enableVideo: true, isAnswerer: false });

    // Apply gen1 remote answer with per-media ufrags
    await caller.setRemoteAnswer([
      "v=0",
      "m=audio 9 UDP/TLS/RTP/SAVPF 111",
      "a=mid:0",
      "a=ice-ufrag:g1Audio",
      "m=video 9 UDP/TLS/RTP/SAVPF 96",
      "a=mid:1",
      "a=ice-ufrag:g1Video",
    ].join("\r\n"));

    // 1. Future-ufrag candidate remains queued while g1 is active
    const futureCand = {
      candidate: "candidate:10 1 udp 2122260223 10.0.1.10 5000 typ host",
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "g2Audio",
    };
    await caller.addIceCandidate(futureCand);
    assert.equal(added.length, 0);
    assert.equal((caller as any).pendingCandidates.length, 1);

    // 6. Active per-media ufrag (mid:1 -> g1Video) matches immediately
    await caller.addIceCandidate({
      candidate: "candidate:11 1 udp 2122260223 10.0.1.11 5001 typ host",
      sdpMid: "1",
      sdpMLineIndex: 1,
      usernameFragment: "g1Video",
    });
    assert.equal(added.length, 1);
    assert.equal((caller as any).pendingCandidates.length, 1, "Future candidate must still remain queued");

    // 4. Recoverable failure on current-gen addIceCandidate preserves candidate and succeeds on retry/flush
    failNextAdd = true;
    const retryCand = {
      candidate: "candidate:12 1 udp 2122260223 10.0.1.12 5002 typ host",
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "g1Audio",
    };
    await caller.addIceCandidate(retryCand);
    assert.equal((caller as any).pendingCandidates.length, 2);
    await (caller as any).flushPendingCandidates();
    assert.equal(added.length, 2, "Recoverable current-gen candidate succeeds on flush");
    assert.equal((caller as any).pendingCandidates.length, 1, "Future g2Audio candidate preserved across g1 flush");

    // 5. Candidate without usernameFragment applies under current generation & again after restart
    const noUfragCand = { candidate: "candidate:13 1 udp 2122260223 10.0.1.13 5003 typ host", sdpMid: "0", sdpMLineIndex: 0 };
    await caller.addIceCandidate(noUfragCand);
    assert.equal(added.length, 3);

    // 2. Move to g2 remote answer -> future g2Audio candidate flushes automatically
    fakePc.signalingState = "have-local-offer";
    await caller.setRemoteAnswer([
      "v=0",
      "m=audio 9 UDP/TLS/RTP/SAVPF 111",
      "a=mid:0",
      "a=ice-ufrag:g2Audio",
      "m=video 9 UDP/TLS/RTP/SAVPF 96",
      "a=mid:1",
      "a=ice-ufrag:g2Video",
    ].join("\r\n"));
    assert.equal(added.length, 4, "Queued future g2 candidate must flush after matching g2 remote SDP");
    assert.equal((caller as any).pendingCandidates.length, 0);

    // 3. Stale/retired g1Audio candidate is discarded and not added to g2
    await caller.addIceCandidate({
      candidate: "candidate:14 1 udp 2122260223 10.0.1.14 5004 typ host",
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "g1Audio",
    });
    assert.equal(added.length, 4, "Retired g1 candidate must be discarded");

    // 5b. Candidate without usernameFragment in g2 applies cleanly
    await caller.addIceCandidate(noUfragCand);
    assert.equal(added.length, 5);
    caller.cleanup();
  } finally {
    (globalThis as any).RTCPeerConnection = prevGlobals.RTCPeerConnection;
    (globalThis as any).RTCSessionDescription = prevGlobals.RTCSessionDescription;
    (globalThis as any).RTCIceCandidate = prevGlobals.RTCIceCandidate;
    (globalThis as any).MediaStream = prevGlobals.MediaStream;
  }
});

test("Temporary remote video mute is separated from explicit camera disable and cleans up track listeners", async () => {
  const listeners = new Map<string, Set<() => void>>();
  const remoteTrack: any = {
    kind: "video",
    id: "rv_mute_test",
    readyState: "live",
    enabled: true,
    muted: true,
    stop() {},
    addEventListener(ev: string, fn: () => void) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
    },
    removeEventListener(ev: string, fn: () => void) {
      listeners.get(ev)?.delete(fn);
    },
  };

  let videoBytes = 1000;
  let audioBytes = 1000;
  const fakePc: any = {
    signalingState: "stable",
    connectionState: "connected",
    iceConnectionState: "connected",
    getSenders() { return []; },
    getTransceivers() { return [{ receiver: { track: remoteTrack }, direction: "sendrecv", currentDirection: "sendrecv" }]; },
    getStats: async () =>
      new Map<string, any>([
        ["ra", { type: "inbound-rtp", kind: "audio", bytesReceived: audioBytes }],
        ["rv", { type: "inbound-rtp", kind: "video", bytesReceived: videoBytes, framesDecoded: 5 }],
      ]),
    close() {},
  };

  const prevGlobals = {
    RTCPeerConnection: (globalThis as any).RTCPeerConnection,
    MediaStream: (globalThis as any).MediaStream,
  };
  (globalThis as any).RTCPeerConnection = function () { return fakePc; };
  (globalThis as any).MediaStream = class {
    tracks: any[];
    constructor(init: any[] = []) { this.tracks = [...init]; }
    getTracks() { return this.tracks; }
    getVideoTracks() { return this.tracks.filter((t) => t.kind === "video"); }
    getAudioTracks() { return this.tracks.filter((t) => t.kind === "audio"); }
    addTrack(t: any) { this.tracks.push(t); }
    removeTrack(t: any) { this.tracks = this.tracks.filter((x) => x !== t); }
  };

  try {
    const rtc = new WebRTCService();
    rtc.initPeerConnection(undefined, null, { enableVideo: true, isAnswerer: false });
    fakePc.ontrack({ track: remoteTrack, streams: [] });
    assert.equal(listeners.get("mute")?.size, 1);
    assert.equal(listeners.get("unmute")?.size, 1);
    assert.equal(listeners.get("ended")?.size, 1);

    const tracker = new RemoteVideoHealthTracker({
      minConsecutiveSamples: 3,
      minStallDurationMs: 5000,
      tempMutedGraceMs: 4000,
      cooldownMs: 10000,
      maxRecoveries: 1,
    });

    // Baseline sample then stall while muted
    await rtc.verifyMediaFlow();
    audioBytes += 200;
    const mutedFlow1 = await rtc.verifyMediaFlow();
    assert.equal(mutedFlow1.remoteVideoTrackState, "muted");
    assert.equal(mutedFlow1.remoteVideoExpected, true);

    // 7. Temporary muted returns temporary_muted (not camera_disabled) within grace period
    const dTemp1 = tracker.evaluate({ flow: mutedFlow1, nowMs: 1000 });
    assert.equal(dTemp1.status, "temporary_muted");
    assert.equal(dTemp1.shouldRequestIceRestart, false);

    // 8. Unmute / live RTP resets temporary-muted condition
    remoteTrack.muted = false;
    videoBytes += 2000;
    listeners.get("unmute")?.forEach((fn) => fn());
    const unmutedFlow = await rtc.verifyMediaFlow();
    assert.equal(unmutedFlow.videoFlowing, true);
    const dHealthy = tracker.evaluate({ flow: unmutedFlow, nowMs: 3000 });
    assert.equal(dHealthy.status, "healthy");

    // 9. Explicit remoteCameraDisabled: true returns camera_disabled and never triggers ICE restart
    const dExplicitOff = tracker.evaluate({ flow: unmutedFlow, remoteCameraDisabled: true, nowMs: 4000 });
    assert.equal(dExplicitOff.status, "camera_disabled");
    assert.equal(dExplicitOff.shouldRequestIceRestart, false);

    // 10. Sustained temporary mute past tempMutedGraceMs triggers bounded recovery
    remoteTrack.muted = true;
    audioBytes += 200;
    const mutedFlow2 = await rtc.verifyMediaFlow();
    assert.equal(tracker.evaluate({ flow: mutedFlow2, nowMs: 10000 }).status, "temporary_muted");
    const dRecover = tracker.evaluate({ flow: mutedFlow2, nowMs: 14500 });
    assert.equal(dRecover.status, "video_stalled_recover");
    assert.equal(dRecover.shouldRequestIceRestart, true);
    assert.equal(tracker.evaluate({ flow: mutedFlow2, nowMs: 19000 }).status, "temporary_muted");
    const dBounded = tracker.evaluate({ flow: mutedFlow2, nowMs: 23500 });
    assert.equal(dBounded.status, "cooldown_or_bounded");
    assert.equal(dBounded.shouldRequestIceRestart, false);

    rtc.cleanup();
    assert.equal(listeners.get("mute")?.size, 0);
    assert.equal(listeners.get("unmute")?.size, 0);
    assert.equal(listeners.get("ended")?.size, 0);
  } finally {
    (globalThis as any).RTCPeerConnection = prevGlobals.RTCPeerConnection;
    (globalThis as any).MediaStream = prevGlobals.MediaStream;
  }
});

test("attachCallNetworkMonitor preserves last active network across unknown gaps and ignores initial unknown status", async () => {
  // 11. wifi -> unknown -> cellular transition detected
  let cb1: ((s: { connected: boolean; connectionType: string }) => void) | null = null;
  const rec1: Array<{ reason: string; force: boolean }> = [];
  const stop1 = attachCallNetworkMonitor({
    getCurrentStatus: async () => ({ connected: true, connectionType: "wifi" }),
    onNetworkStatusChange: (fn) => { cb1 = fn; return () => { cb1 = null; }; },
    getConnectionState: () => "connected",
    getIceConnectionState: () => "connected",
    settleDelayMs: 5,
    onRecover: (reason, force) => rec1.push({ reason, force }),
  });
  await new Promise((r) => setTimeout(r, 10));
  cb1!({ connected: true, connectionType: "unknown" });
  cb1!({ connected: true, connectionType: "cellular" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(rec1.length, 1, "wifi -> unknown -> cellular must still detect interface switch");
  assert.equal(rec1[0].force, true);
  stop1();

  // 12. cellular -> unknown -> wifi transition detected
  let cb2: ((s: { connected: boolean; connectionType: string }) => void) | null = null;
  const rec2: Array<{ reason: string; force: boolean }> = [];
  const stop2 = attachCallNetworkMonitor({
    getCurrentStatus: async () => ({ connected: true, connectionType: "cellular" }),
    onNetworkStatusChange: (fn) => { cb2 = fn; return () => { cb2 = null; }; },
    getConnectionState: () => "connected",
    getIceConnectionState: () => "connected",
    settleDelayMs: 5,
    onRecover: (reason, force) => rec2.push({ reason, force }),
  });
  await new Promise((r) => setTimeout(r, 10));
  cb2!({ connected: true, connectionType: "unknown" });
  cb2!({ connected: true, connectionType: "wifi" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(rec2.length, 1, "cellular -> unknown -> wifi must still detect interface switch");
  assert.equal(rec2[0].force, true);
  stop2();

  // 13. Initial unknown status followed by first known wifi does not trigger unnecessary restart
  let cb3: ((s: { connected: boolean; connectionType: string }) => void) | null = null;
  const rec3: Array<{ reason: string; force: boolean }> = [];
  const stop3 = attachCallNetworkMonitor({
    getCurrentStatus: async () => ({ connected: true, connectionType: "unknown" }),
    onNetworkStatusChange: (fn) => { cb3 = fn; return () => { cb3 = null; }; },
    getConnectionState: () => "connected",
    getIceConnectionState: () => "connected",
    settleDelayMs: 5,
    onRecover: (reason, force) => rec3.push({ reason, force }),
  });
  await new Promise((r) => setTimeout(r, 10));
  cb3!({ connected: true, connectionType: "wifi" });
  cb3!({ connected: true, connectionType: "unknown" });
  cb3!({ connected: true, connectionType: "wifi" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(rec3.length, 0, "Initial unknown -> wifi -> unknown -> wifi must not trigger unnecessary restart");
  stop3();
});

test("End-of-candidates respects generation/ufrag matching, deduplication, bounded recoverable retries, and permanent error discard", async () => {
  const added: any[] = [];
  let currentRemoteDesc: any = null;
  let errorToThrow: Error | null = null;
  let addAttempts = 0;

  const fakePc: any = {
    signalingState: "have-local-offer",
    connectionState: "connecting",
    iceConnectionState: "checking",
    get remoteDescription() {
      return currentRemoteDesc;
    },
    async setRemoteDescription(desc: any) {
      currentRemoteDesc = desc;
      fakePc.signalingState = "stable";
    },
    async setLocalDescription() {},
    async addIceCandidate(cand: any) {
      addAttempts += 1;
      if (errorToThrow) {
        throw errorToThrow;
      }
      added.push(cand);
    },
    getSenders() { return []; },
    getTransceivers() { return []; },
    close() {},
  };

  const prevGlobals = {
    RTCPeerConnection: (globalThis as any).RTCPeerConnection,
    RTCSessionDescription: (globalThis as any).RTCSessionDescription,
    RTCIceCandidate: (globalThis as any).RTCIceCandidate,
    MediaStream: (globalThis as any).MediaStream,
  };
  (globalThis as any).RTCPeerConnection = function () { return fakePc; };
  (globalThis as any).RTCSessionDescription = class { constructor(init: any) { Object.assign(this, init); } };
  (globalThis as any).RTCIceCandidate = class { constructor(init: any) { Object.assign(this, init); } };
  (globalThis as any).MediaStream = class {
    getTracks() { return []; }
    getVideoTracks() { return []; }
    getAudioTracks() { return []; }
  };

  try {
    const rtc = new WebRTCService();
    rtc.initPeerConnection(undefined, null, { enableVideo: true, isAnswerer: false });

    // Pre-SDP ufragless EOC queues, flushes on gen1 SDP, and suppresses duplicate in same generation
    const eocPre = { candidate: "", sdpMid: "0", sdpMLineIndex: 0 };
    await rtc.addIceCandidate(eocPre);
    assert.equal((rtc as any).pendingCandidates.length, 1);

    await rtc.setRemoteAnswer("v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=ice-ufrag:eocGen1\r\n");
    assert.equal(added.length, 1);
    assert.equal((rtc as any).pendingCandidates.length, 0);

    // Same-generation duplicate is ignored
    await rtc.addIceCandidate({ candidate: "", sdpMid: "0", sdpMLineIndex: 0 });
    assert.equal(added.length, 1);

    // Future-ufrag EOC queues until gen2 SDP arrives
    await rtc.addIceCandidate({ candidate: "", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "eocGen2" });
    assert.equal((rtc as any).pendingCandidates.length, 1);
    assert.equal(added.length, 1);

    fakePc.signalingState = "have-local-offer";
    await rtc.setRemoteAnswer("v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=ice-ufrag:eocGen2\r\n");
    assert.equal(added.length, 2);
    assert.equal((rtc as any).pendingCandidates.length, 0);

    // Retired gen1 EOC is discarded
    await rtc.addIceCandidate({ candidate: "", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "eocGen1" });
    assert.equal(added.length, 2);
    assert.equal((rtc as any).pendingCandidates.length, 0);

    // Recoverable failure on EOC retries up to 2 times and succeeds when error clears
    const eocRecoverable = { candidate: "", sdpMid: "1", sdpMLineIndex: 1, usernameFragment: "eocGen2" };
    const opErr = new Error("Transient EOC failure");
    opErr.name = "OperationError";
    errorToThrow = opErr;
    await rtc.addIceCandidate(eocRecoverable);
    assert.equal((rtc as any).pendingCandidates.length, 1);

    // Duplicate call while queued does not grow queue
    await rtc.addIceCandidate({ candidate: "", sdpMid: "1", sdpMLineIndex: 1, usernameFragment: "eocGen2" });
    assert.equal((rtc as any).pendingCandidates.length, 1);

    errorToThrow = null;
    await (rtc as any).flushPendingCandidates();
    assert.equal(added.length, 3);
    assert.equal((rtc as any).pendingCandidates.length, 0);

    // Bounded retries: continuous recoverable error stops after max 2 retries (initial + 2 flushes = 3 calls)
    addAttempts = 0;
    errorToThrow = opErr;
    const eocExhaust = { candidate: "", sdpMid: "2", sdpMLineIndex: 2, usernameFragment: "eocGen2" };
    await rtc.addIceCandidate(eocExhaust);
    assert.equal((rtc as any).pendingCandidates.length, 1);
    await (rtc as any).flushPendingCandidates(); // retry #1
    assert.equal((rtc as any).pendingCandidates.length, 1);
    await (rtc as any).flushPendingCandidates(); // retry #2 -> exhausted and discarded
    assert.equal(addAttempts, 3);
    assert.equal((rtc as any).pendingCandidates.length, 0);

    // Permanent failure (InvalidAccessError) is discarded immediately without queuing
    const permErr = new Error("Bad mline");
    permErr.name = "InvalidAccessError";
    errorToThrow = permErr;
    await rtc.addIceCandidate({ candidate: "", sdpMid: "3", sdpMLineIndex: 3, usernameFragment: "eocGen2" });
    assert.equal((rtc as any).pendingCandidates.length, 0);

    rtc.cleanup();
  } finally {
    (globalThis as any).RTCPeerConnection = prevGlobals.RTCPeerConnection;
    (globalThis as any).RTCSessionDescription = prevGlobals.RTCSessionDescription;
    (globalThis as any).RTCIceCandidate = prevGlobals.RTCIceCandidate;
    (globalThis as any).MediaStream = prevGlobals.MediaStream;
  }
});

test("Boot commit marker, web same-origin API routing, projectId sanitization, and dynamic Metered fallback behave safely", async () => {
  // 1. Boot flag must only be set inside React useEffect (not top-level synchronous main.tsx)
  const mainSrc = fs.readFileSync(path.resolve(process.cwd(), "src/main.tsx"), "utf8");
  assert.equal(mainSrc.includes("BootCommitMarker"), true);
  assert.equal(/useEffect\([\s\S]*__SWAPSKILL_BOOTED__\s*=\s*true/.test(mainSrc), true);

  // 2. Web same-origin routing ignores stale preview VITE_API_URL while keeping native APK external URL
  assert.equal(
    shouldUseSameOriginOnWeb("https://ais-pre-old123.us-west2.run.app", "https://swap-skill1.vercel.app", false),
    true
  );
  assert.equal(
    shouldUseSameOriginOnWeb("https://swap-skill1.vercel.app", "https://swap-skill1-preview.vercel.app", false),
    true
  );
  assert.equal(
    shouldUseSameOriginOnWeb("https://swap-skill1.vercel.app", "https://swapskill-abbe1.web.app", false),
    false
  );
  assert.equal(
    shouldUseSameOriginOnWeb("https://swap-skill1.vercel.app", "https://localhost", true),
    false
  );

  // 3. Project ID sanitizer handles JSON/whitespace safely
  assert.equal(sanitizeFirebaseProjectId("  swapskill-abbe1 \n"), "swapskill-abbe1");
  assert.equal(sanitizeFirebaseProjectId('{"project_id":"swapskill-abbe1"}'), "swapskill-abbe1");
  assert.equal(sanitizeFirebaseProjectId("bad/project id"), "swapskill-abbe1");

  // 4. normalizeTurnUrl ignores HTTPS credential URLs & resolveIceServersWithDynamicFallback fetches Metered API key
  assert.equal(normalizeTurnUrl("https://swapskill.metered.live/api/v1/turn/credentials?apiKey=abc"), "");

  const keys = [
    "METERED_TURN_URL",
    "METERED_TURN_USERNAME",
    "METERED_TURN_CREDENTIAL",
    "METERED_API_KEY",
    "METERED_APP_NAME",
  ];
  const saved: Record<string, string | undefined> = {};
  for (const k of keys) saved[k] = process.env[k];
  const prevFetch = globalThis.fetch;

  try {
    for (const k of keys) delete process.env[k];
    process.env.METERED_API_KEY = "dyn_test_key";
    process.env.METERED_APP_NAME = "swapskill";
    let requestedUrl = "";
    (globalThis as any).fetch = async (url: string) => {
      requestedUrl = String(url);
      return {
        ok: true,
        status: 200,
        json: async () => [
          { urls: "stun:stun.relay.metered.ca:80" },
          { urls: "turn:global.relay.metered.ca:80", username: "dyn_u", credential: "dyn_p" },
          { urls: "turns:global.relay.metered.ca:443?transport=tcp", username: "dyn_u", credential: "dyn_p" },
        ],
      };
    };
    const resolved = await resolveIceServersWithDynamicFallback();
    assert.ok(requestedUrl.includes("swapskill.metered.live/api/v1/turn/credentials?apiKey=dyn_test_key"));
    assert.equal(resolved.turnConfigured, true);
    assert.equal(resolved.turnProvider, "metered");
    assert.equal(
      resolved.iceServers.some((s) => s.username === "dyn_u" && s.credential === "dyn_p"),
      true
    );
  } finally {
    globalThis.fetch = prevFetch;
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

function createInMemoryTurnFirestore(initialDoc?: Record<string, any> | null, failWithError?: Error) {
  let storedData: Record<string, any> | null = initialDoc ? JSON.parse(JSON.stringify(initialDoc)) : null;

  const docRef: any = {
    async get() {
      return {
        exists: storedData !== null,
        data: () => (storedData ? JSON.parse(JSON.stringify(storedData)) : undefined),
      };
    },
    async set(data: Record<string, any>, options?: { merge?: boolean }) {
      if (failWithError) throw failWithError;
      if (options?.merge && storedData) {
        storedData = { ...storedData, ...JSON.parse(JSON.stringify(data)) };
      } else {
        storedData = JSON.parse(JSON.stringify(data));
      }
    },
  };

  return {
    _getState: () => (storedData ? JSON.parse(JSON.stringify(storedData)) : null),
    collection(colName: string) {
      assert.equal(colName, "_serverConfig");
      return {
        doc(docId: string) {
          assert.equal(docId, "turnCredential");
          return docRef;
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      if (failWithError) throw failWithError;
      let pendingWrite: { data: Record<string, any>; merge: boolean } | null = null;
      const tx = {
        async get(ref: any) {
          assert.equal(ref, docRef);
          return docRef.get();
        },
        set(ref: any, data: Record<string, any>, options?: { merge?: boolean }) {
          assert.equal(ref, docRef);
          pendingWrite = { data: JSON.parse(JSON.stringify(data)), merge: Boolean(options?.merge) };
        },
      };
      const result = await fn(tx);
      if (pendingWrite) {
        if ((pendingWrite as any).merge && storedData) {
          storedData = { ...storedData, ...(pendingWrite as any).data };
        } else {
          storedData = (pendingWrite as any).data;
        }
      }
      return result;
    },
  } as any;
}

test("Expiring Metered TURN credentials: 48h TTL in Firestore, lease lock, 180s promotion, zero DELETEs, and static fallbacks", async () => {
  const keys = [
    "METERED_APP_NAME",
    "METERED_DOMAIN",
    "METERED_SECRET_KEY",
    "METERED_API_KEY",
    "METERED_TURN_URL",
    "METERED_TURN_USERNAME",
    "METERED_TURN_CREDENTIAL",
  ];
  const saved: Record<string, string | undefined> = {};
  for (const k of keys) saved[k] = process.env[k];
  const prevFetch = globalThis.fetch;

  try {
    for (const k of keys) delete process.env[k];
    process.env.METERED_APP_NAME = "expiring-test-app";
    process.env.METERED_SECRET_KEY = "super_secret_key_123";
    process.env.METERED_TURN_USERNAME = "static_u";
    process.env.METERED_TURN_CREDENTIAL = "static_p";

    let nowMs = 1_700_000_000_000;
    let createCalls = 0;
    let listCalls = 0;
    let lastCreateBody: any = null;
    const requestedApiKeys: string[] = [];
    const seenMethods: string[] = [];
    let nextIssuedKeySeq = 0;

    (globalThis as any).fetch = async (url: string, init?: any) => {
      const urlStr = String(url);
      const method = (init?.method || "GET").toUpperCase();
      seenMethods.push(method);

      if (urlStr.includes("/api/v1/turn/credential?")) {
        createCalls += 1;
        nextIssuedKeySeq += 1;
        lastCreateBody = init?.body ? JSON.parse(String(init.body)) : null;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            username: `exp_u_${nextIssuedKeySeq}`,
            password: `exp_p_${nextIssuedKeySeq}`,
            apiKey: `exp_api_key_${nextIssuedKeySeq}`,
            expiryInSeconds: 172800,
          }),
        };
      }

      listCalls += 1;
      const parsed = new URL(urlStr);
      const key = parsed.searchParams.get("apiKey") || "";
      requestedApiKeys.push(key);
      const idx = key.endsWith("_2") ? 2 : 1;
      return {
        ok: true,
        status: 200,
        json: async () => [
          { urls: "turns:global.relay.metered.ca:443?transport=tcp", username: `exp_u_${idx}`, credential: `exp_p_${idx}` },
          { urls: "turn:global.relay.metered.ca:3478", username: `exp_u_${idx}`, credential: `exp_p_${idx}` },
        ],
      };
    };

    const mockDb = createInMemoryTurnFirestore();

    // 1. Initial call creates 48h credential with label "swapskill-turn" and stores current
    const first = await resolveIceServersWithDynamicFallback({
      firestore: mockDb,
      nowFn: () => nowMs,
    });
    assert.equal(createCalls, 1);
    assert.equal(listCalls, 1);
    assert.equal(lastCreateBody?.expiryInSeconds, 172800);
    assert.equal(lastCreateBody?.label, "swapskill-turn");
    assert.equal(requestedApiKeys[0], "exp_api_key_1");
    assert.equal(first.turnEnabled, true);
    assert.equal(first.turnProvider, "metered");
    assert.equal(
      first.iceServers.some((s) => s.username === "exp_u_1" && s.credential === "exp_p_1"),
      true
    );
    assert.equal(
      first.iceServers.some((s) => s.username === "static_u" || s.credential === "static_p"),
      false
    );
    const firstTurn = first.iceServers.find((s) => s.username === "exp_u_1");
    assert.ok(Array.isArray(firstTurn?.urls) && firstTurn.urls.length > 1);
    assert.ok(firstTurn!.urls[0].startsWith("turn:") && firstTurn!.urls[0].includes(":3478") && !firstTurn!.urls[0].includes("transport=tcp"));
    assert.equal(firstTurn!.urls[firstTurn!.urls.length - 1], "turns:global.relay.metered.ca:443?transport=tcp");
    const serialized = JSON.stringify(first);
    assert.equal(serialized.includes("super_secret_key_123"), false);
    assert.equal(serialized.includes("exp_api_key_1"), false);

    // 2. Subsequent call with > 24h left reuses stored current without another POST
    nowMs += 60 * 60 * 1000; // +1h
    const second = await resolveIceServersWithDynamicFallback({
      firestore: mockDb,
      nowFn: () => nowMs,
    });
    assert.equal(createCalls, 1);
    assert.equal(listCalls, 2);
    assert.equal(requestedApiKeys[1], "exp_api_key_1");
    assert.equal(second.turnEnabled, true);

    // 3. When < 24h remains, creates `next`, still serves `current` for < 180s
    nowMs += 25 * 60 * 60 * 1000; // total +26h elapsed (22h remaining < 24h)
    const duringOverlap = await resolveIceServersWithDynamicFallback({
      firestore: mockDb,
      nowFn: () => nowMs,
    });
    assert.equal(createCalls, 2);
    assert.equal(requestedApiKeys[2], "exp_api_key_1");
    assert.equal(duringOverlap.iceServers.some((s) => s.username === "exp_u_1"), true);
    assert.ok(mockDb._getState()?.next?.apiKey === "exp_api_key_2");

    // Still < 180s old (+60s): does NOT create a third key and continues serving current
    nowMs += 60 * 1000;
    await resolveIceServersWithDynamicFallback({
      firestore: mockDb,
      nowFn: () => nowMs,
    });
    assert.equal(createCalls, 2);
    assert.equal(requestedApiKeys[3], "exp_api_key_1");

    // 4. Once next is >= 180s old, promotes next -> current cleanly
    nowMs += 130 * 1000; // now 190s after next creation
    const promoted = await resolveIceServersWithDynamicFallback({
      firestore: mockDb,
      nowFn: () => nowMs,
    });
    assert.equal(createCalls, 2);
    assert.equal(requestedApiKeys[4], "exp_api_key_2");
    assert.equal(promoted.iceServers.some((s) => s.username === "exp_u_2"), true);
    assert.equal(mockDb._getState()?.current?.apiKey, "exp_api_key_2");
    assert.equal(mockDb._getState()?.next, null);
    assert.equal(seenMethods.includes("DELETE"), false, "Must never delete credentials by label");

    // 5. Lease lock prevents duplicate POST when another instance holds active leaseUntil
    const leasedDb = createInMemoryTurnFirestore({
      current: {
        apiKey: "leased_current_key",
        createdAt: nowMs - 30 * 60 * 60 * 1000,
        expiresAt: nowMs + 18 * 60 * 60 * 1000,
      },
      next: null,
      leaseUntil: nowMs + 45_000,
    });
    await resolveIceServersWithDynamicFallback({
      firestore: leasedDb,
      nowFn: () => nowMs,
    });
    assert.equal(createCalls, 2, "Must not issue duplicate POST while leaseUntil is active");

    // 6. Falls back to static credentials on Admin SDK unavailable or PERMISSION_DENIED or HTTP 500
    const noAdminFallback = await resolveIceServersWithDynamicFallback({
      firestore: null,
      nowFn: () => nowMs,
    });
    assert.equal(
      noAdminFallback.iceServers.some((s) => s.username === "static_u" && s.credential === "static_p"),
      true
    );

    const permDeniedDb = createInMemoryTurnFirestore(null, new Error("7 PERMISSION_DENIED: Missing permissions"));
    const permDeniedFallback = await resolveIceServersWithDynamicFallback({
      firestore: permDeniedDb,
      nowFn: () => nowMs,
    });
    assert.equal(
      permDeniedFallback.iceServers.some((s) => s.username === "static_u" && s.credential === "static_p"),
      true
    );

    (globalThis as any).fetch = async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: "upstream error" }),
    });
    const httpErrorFallback = await resolveIceServersWithDynamicFallback({
      firestore: createInMemoryTurnFirestore(),
      nowFn: () => nowMs,
    });
    assert.equal(httpErrorFallback.turnEnabled, true);
    assert.equal(
      httpErrorFallback.iceServers.some((s) => s.username === "static_u" && s.credential === "static_p"),
      true
    );
  } finally {
    globalThis.fetch = prevFetch;
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

test("Worldwide Wi-Fi/CGNAT compatibility: TURN covers 80/443/3478 UDP+TCP+TLS, host floods never starve srflx, and restartIce escalates to relay safely", async () => {
  // 1. Metered TURN URLs cover UDP/TCP/TLS across ports 80, 443, and 3478 for both global and standard endpoints
  assert.ok(METERED_DEFAULT_TURN_URLS.includes("turn:global.relay.metered.ca:3478"));
  assert.ok(METERED_DEFAULT_TURN_URLS.includes("turn:global.relay.metered.ca:443?transport=tcp"));
  assert.ok(METERED_DEFAULT_TURN_URLS.includes("turns:global.relay.metered.ca:443?transport=tcp"));
  assert.ok(METERED_STANDARD_TURN_URLS.includes("turn:standard.relay.metered.ca:3478"));
  assert.ok(METERED_STANDARD_TURN_URLS.includes("turns:standard.relay.metered.ca:443?transport=tcp"));

  // 2. Host/mDNS/fe80 flood must NEVER starve srflx or relay candidates
  const testCallId = generateUniqueCallId("wifi_host_flood");
  for (let i = 0; i < 6; i++) {
    await callSignalingService.addCallerCandidate(testCallId, {
      candidate: `candidate:${i} 1 udp 2122260223 host-${i}.local ${5000 + i} typ host ufrag abc`,
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "abc",
    } as any);
  }
  for (let i = 0; i < 12; i++) {
    await callSignalingService.addCallerCandidate(testCallId, {
      candidate: `candidate:${20 + i} 1 udp 2122260223 192.168.1.${10 + i} ${6000 + i} typ host ufrag abc`,
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "abc",
    } as any);
  }
  await callSignalingService.addCallerCandidate(testCallId, {
    candidate: "candidate:99 1 udp 1686052607 203.0.113.5 41000 typ srflx raddr 192.168.1.10 rport 6000 ufrag abc",
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: "abc",
  } as any);
  await callSignalingService.addCallerCandidate(testCallId, {
    candidate: "candidate:100 1 udp 41885439 34.120.10.2 52000 typ relay raddr 203.0.113.5 rport 41000 ufrag abc",
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: "abc",
  } as any);

  const queued = ((callSignalingService as any).iceFlushQueues.get(`caller:${testCallId}`)?.items || []) as Array<{
    candidate: string;
  }>;
  assert.ok(queued.some((c) => c.candidate.includes("typ srflx")), "srflx candidate must survive Wi-Fi host flood");
  assert.ok(queued.some((c) => c.candidate.includes("typ relay")), "relay candidate must survive Wi-Fi host flood");
  callSignalingService.resetIceCandidateCounts(testCallId);
  callSignalingService.markCallTerminated(testCallId);

  // 3. restartIce escalates to relay whenever configuredTurnPresent is true (even if relay gathering hasn't finished yet); keeps 'all' when TURN is absent
  const appliedPolicies: string[] = [];
  const makeMockPc = () => ({
    signalingState: "stable",
    iceConnectionState: "checking",
    connectionState: "connecting",
    getConfiguration: () => ({ iceTransportPolicy: "all" }),
    setConfiguration: (cfg: any) => {
      appliedPolicies.push(String(cfg.iceTransportPolicy));
    },
    restartIce: () => {},
    getTransceivers: () => [],
    getSenders: () => [],
    createOffer: async () => ({ type: "offer" as const, sdp: "v=0\r\na=ice-ufrag:re1\r\n" }),
    setLocalDescription: async () => {},
  });

  const rtcWithRelay = new WebRTCService();
  (rtcWithRelay as any).peerConnection = makeMockPc();
  (rtcWithRelay as any).configuredTurnPresent = true;
  (rtcWithRelay as any).gatheredCandidateTypes = new Set(["host", "srflx", "relay"]);
  await rtcWithRelay.restartIce();
  assert.deepEqual(appliedPolicies, ["relay"]);

  const appliedNoRelayYet: string[] = [];
  const rtcPendingRelay = new WebRTCService();
  (rtcPendingRelay as any).peerConnection = {
    ...makeMockPc(),
    setConfiguration: (cfg: any) => appliedNoRelayYet.push(String(cfg.iceTransportPolicy)),
  };
  (rtcPendingRelay as any).configuredTurnPresent = true;
  (rtcPendingRelay as any).gatheredCandidateTypes = new Set(["host", "srflx"]);
  await rtcPendingRelay.restartIce();
  assert.deepEqual(appliedNoRelayYet, ["relay"], "must still escalate to relay when configuredTurnPresent=true even before relay gathering completes");

  const appliedWithoutTurn: string[] = [];
  const rtcWithoutTurn = new WebRTCService();
  (rtcWithoutTurn as any).peerConnection = {
    ...makeMockPc(),
    setConfiguration: (cfg: any) => appliedWithoutTurn.push(String(cfg.iceTransportPolicy)),
  };
  (rtcWithoutTurn as any).configuredTurnPresent = false;
  (rtcWithoutTurn as any).gatheredCandidateTypes = new Set(["host", "srflx"]);
  await rtcWithoutTurn.restartIce();
  assert.deepEqual(appliedWithoutTurn, [], "must not switch to relay-only when no TURN server is configured");
});

test("WebRTCService signalingState guards protect unanswered offers from premature ICE restarts and recover Answerer glare", async () => {
  const prevGlobals = {
    RTCPeerConnection: (globalThis as any).RTCPeerConnection,
    RTCSessionDescription: (globalThis as any).RTCSessionDescription,
    RTCIceCandidate: (globalThis as any).RTCIceCandidate,
    MediaStream: (globalThis as any).MediaStream,
  };

  let setLocalCalls: any[] = [];
  let setRemoteCalls: any[] = [];
  const fakePc: any = {
    signalingState: "have-local-offer",
    iceConnectionState: "new",
    connectionState: "new",
    remoteDescription: null,
    getConfiguration: () => ({ iceTransportPolicy: "all" }),
    setConfiguration: () => {},
    restartIce: () => {},
    getTransceivers: () => [],
    getSenders: () => [],
    createOffer: async () => ({ type: "offer" as const, sdp: "v=0\r\na=ice-ufrag:restart1\r\n" }),
    createAnswer: async () => ({ type: "answer" as const, sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:ans1\r\n" }),
    setLocalDescription: async (desc: any) => {
      setLocalCalls.push(desc);
      if (desc?.type === "rollback") {
        fakePc.signalingState = "stable";
      } else if (desc?.type === "answer") {
        fakePc.signalingState = "stable";
      }
    },
    setRemoteDescription: async (desc: any) => {
      setRemoteCalls.push(desc);
      fakePc.remoteDescription = desc;
      if (desc?.type === "offer") {
        fakePc.signalingState = "have-remote-offer";
      } else if (desc?.type === "answer") {
        fakePc.signalingState = "stable";
      }
    },
    addIceCandidate: async () => {},
    close: () => {},
  };

  (globalThis as any).RTCPeerConnection = function () { return fakePc; };
  (globalThis as any).RTCSessionDescription = class { constructor(init: any) { Object.assign(this, init); } };
  (globalThis as any).RTCIceCandidate = class { constructor(init: any) { Object.assign(this, init); } };
  (globalThis as any).MediaStream = class {
    getTracks() { return []; }
    getVideoTracks() { return []; }
    getAudioTracks() { return []; }
  };

  try {
    const rtc = new WebRTCService();
    rtc.initPeerConnection(undefined, null, { enableVideo: true, isAnswerer: false });

    // 1. While signalingState === "have-local-offer" (Caller waiting for Answerer to wake/answer),
    // isReadyForIceRestart() MUST be false and restartIce() MUST defer without mutating attempts or seenCandidates.
    (rtc as any).seenCandidates.add("cand_initial_offer_1");
    assert.equal(rtc.isReadyForIceRestart(), false);
    const deferredRestart = await rtc.restartIce();
    assert.equal(deferredRestart, null);
    assert.equal((rtc as any).iceRestartAttempts, 0);
    assert.equal((rtc as any).seenCandidates.has("cand_initial_offer_1"), true);

    // 2. setRemoteAnswer ignores non-have-local-offer states safely
    fakePc.signalingState = "stable";
    await rtc.setRemoteAnswer("v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:staleAns\r\n");
    assert.equal(setRemoteCalls.length, 0);

    // 3. createAnswer safely rolls back an unexpected local offer before applying remote offer
    fakePc.signalingState = "have-local-offer";
    const answer = await rtc.createAnswer(
      "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=ice-ufrag:offerGlare\r\n",
      { requireVideoTrack: false }
    );
    assert.equal(answer.type, "answer");
    assert.equal(setLocalCalls[0]?.type, "rollback");
    assert.equal(setRemoteCalls[0]?.type, "offer");
    assert.equal(rtc.getSignalingState(), "stable");
    assert.equal(rtc.isReadyForIceRestart(), true);

    // 4. Once signalingState === "stable", restartIce succeeds and increments iceRestartAttempts
    const activeRestart = await rtc.restartIce();
    assert.equal(activeRestart?.type, "offer");
    assert.equal((rtc as any).iceRestartAttempts, 1);

    rtc.cleanup();
  } finally {
    (globalThis as any).RTCPeerConnection = prevGlobals.RTCPeerConnection;
    (globalThis as any).RTCSessionDescription = prevGlobals.RTCSessionDescription;
    (globalThis as any).RTCIceCandidate = prevGlobals.RTCIceCandidate;
    (globalThis as any).MediaStream = prevGlobals.MediaStream;
  }
});

test("resolveAnswererMediaWithFallback prevents silent Answerer stalls across video, audio-only, transient lock, and OS denial", async () => {
  const makeFakeStream = (hasVideo: boolean) =>
    ({
      active: true,
      getVideoTracks: () => (hasVideo ? [{ kind: "video", readyState: "live" }] : []),
      getAudioTracks: () => [{ kind: "audio", readyState: "live" }],
      getTracks: () =>
        hasVideo
          ? [{ kind: "video", readyState: "live" }, { kind: "audio", readyState: "live" }]
          : [{ kind: "audio", readyState: "live" }],
    }) as unknown as MediaStream;

  // 1. Primary video+audio succeeds cleanly
  const primaryVideo = await resolveAnswererMediaWithFallback({
    primaryStream: makeFakeStream(true),
    wantVideo: true,
  });
  assert.equal(primaryVideo.ready, true);
  assert.equal(primaryVideo.hasLiveVideo, true);
  assert.equal(primaryVideo.isAudioOnly, false);
  assert.equal(primaryVideo.receiveOnlyFallback, false);
  assert.equal(primaryVideo.permissionDenied, false);

  // 2. Camera busy/unavailable falls back to audio-only stream without stalling Answerer
  const audioFallback = await resolveAnswererMediaWithFallback({
    primaryStream: null,
    primaryError: "Camera busy",
    primaryErrorType: "in-use",
    wantVideo: true,
    tryAudioFallback: async () => ({ stream: makeFakeStream(false) }),
  });
  assert.equal(audioFallback.ready, true);
  assert.equal(audioFallback.hasLiveVideo, false);
  assert.equal(audioFallback.isAudioOnly, true);
  assert.equal(audioFallback.receiveOnlyFallback, false);
  assert.equal(audioFallback.permissionDenied, false);

  // 3. Transient both-fail (camera & mic temporarily locked/unavailable) -> receive-only answerer fallback
  const receiveOnly = await resolveAnswererMediaWithFallback({
    primaryStream: null,
    primaryError: "Device busy",
    primaryErrorType: "in-use",
    wantVideo: true,
    tryAudioFallback: async () => ({
      stream: null,
      error: "Mic busy",
      errorType: "in-use",
    }),
  });
  assert.equal(receiveOnly.ready, true);
  assert.equal(receiveOnly.stream, null);
  assert.equal(receiveOnly.receiveOnlyFallback, true);
  assert.equal(receiveOnly.permissionDenied, false);

  // 4. Explicit OS/browser permission denial -> aborts cleanly with permissionDenied=true
  const deniedPrimary = await resolveAnswererMediaWithFallback({
    primaryStream: null,
    primaryError: "Microphone permission denied",
    primaryErrorType: "denied",
    wantVideo: false,
  });
  assert.equal(deniedPrimary.ready, false);
  assert.equal(deniedPrimary.permissionDenied, true);

  const deniedFallback = await resolveAnswererMediaWithFallback({
    primaryStream: null,
    primaryError: "Camera unavailable",
    primaryErrorType: "unavailable",
    wantVideo: true,
    tryAudioFallback: async () => ({
      stream: null,
      error: "Microphone denied",
      errorType: "denied",
    }),
  });
  assert.equal(deniedFallback.ready, false);
  assert.equal(deniedFallback.permissionDenied, true);
});

test("Android incoming-call notification parity, native permissions, Camera2 release, and App/Modal coordination stay intact", () => {
  const mainActivitySrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/MainActivity.java"),
    "utf8"
  );
  assert.equal(
    mainActivitySrc.includes("IncomingCallManager.getInstance(this).acceptCall("),
    true,
    "MainActivity.handleCallIntent must delegate alreadyAccepted notifications through IncomingCallManager.acceptCall"
  );

  const pluginSrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/CallForegroundPlugin.java"),
    "utf8"
  );
  assert.equal(pluginSrc.includes("android.Manifest.permission.CAMERA"), true);
  assert.equal(pluginSrc.includes("android.Manifest.permission.RECORD_AUDIO"), true);
  assert.equal(pluginSrc.includes("public void ensureCallPermissions(PluginCall call)"), true);

  const incomingActivitySrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/IncomingCallActivity.java"),
    "utf8"
  );
  assert.equal(incomingActivitySrc.includes("closeCameraPreviewAndWait("), true);

  const promptSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/IncomingCallPrompt.tsx"),
    "utf8"
  );
  assert.equal(promptSrc.includes("notifyPreviewCameraReleased()"), true);

  const chatModalSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/ChatCallModal.tsx"),
    "utf8"
  );
  assert.equal(chatModalSrc.includes("resolveAnswererMediaWithFallback("), true);
  assert.equal(chatModalSrc.includes("isReadyForIceRestart()"), true);

  const liveModalSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/LiveSwapCallModal.tsx"),
    "utf8"
  );
  assert.equal(liveModalSrc.includes("resolveAnswererMediaWithFallback("), true);
  assert.equal(liveModalSrc.includes("isReadyForIceRestart()"), true);
});

test("TURN port 3478 TCP, symmetric Answerer relay escalation, STUN-to-TURN upgrade, and RTP-gated Connected parity", async () => {
  // 1. Verify Metered TURN lists include port 3478 TCP and accurate non-secret server counts
  assert.equal(METERED_DEFAULT_TURN_URLS.includes("turn:global.relay.metered.ca:3478?transport=tcp"), true);
  const envKeys = [
    "METERED_TURN_USERNAME",
    "METERED_TURN_CREDENTIAL",
    "TURN_URL",
    "TURN_USERNAME",
    "TURN_CREDENTIAL",
  ];
  const saved: Record<string, string | undefined> = {};
  for (const k of envKeys) saved[k] = process.env[k];
  try {
    for (const k of envKeys) delete process.env[k];
    process.env.METERED_TURN_USERNAME = "test_u";
    process.env.METERED_TURN_CREDENTIAL = "test_p_secret";
    const resolved = getResolvedIceServers();
    assert.equal(resolved.turnConfigured, true);
    assert.ok((resolved.stunServerCount ?? 0) >= 1);
    assert.ok((resolved.turnServerCount ?? 0) >= 2);
  } finally {
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }

  // 2. Verify verifyMediaFlow gates connected=true strictly on mediaFlowing (RTP bytes > 0)
  const { confirmTransportAndMediaConnected } = await import("../src/services/webrtcService");
  const rtcZeroRtp = new WebRTCService();
  (rtcZeroRtp as any).peerConnection = {
    signalingState: "stable",
    connectionState: "connected",
    iceConnectionState: "connected",
    getStats: async () =>
      new Map<string, any>([
        ["r1", { type: "inbound-rtp", kind: "audio", bytesReceived: 0 }],
        ["loc1", { id: "loc1", type: "local-candidate", candidateType: "relay", protocol: "tcp" }],
        ["rem1", { id: "rem1", type: "remote-candidate", candidateType: "srflx", protocol: "udp" }],
        ["pair1", { id: "pair1", type: "candidate-pair", state: "succeeded", localCandidateId: "loc1", remoteCandidateId: "rem1" }],
        ["t1", { id: "t1", type: "transport", selectedCandidatePairId: "pair1" }],
      ]),
  };
  const pendingRtp = await confirmTransportAndMediaConnected(rtcZeroRtp, "TestZeroRtp");
  assert.equal(pendingRtp.connected, false, "Must NOT mark Connected when DTLS is connected but 0 RTP bytes flowed");
  assert.equal(pendingRtp.awaitingFirstRtpPacket, true);

  // 3. Verify Answerer symmetrically escalates to relay on ICE-restart Offer AND refreshes STUN-only -> TURN
  const prevGlobals = {
    RTCSessionDescription: (globalThis as any).RTCSessionDescription,
    RTCIceCandidate: (globalThis as any).RTCIceCandidate,
    fetch: globalThis.fetch,
    currentUser: Object.getOwnPropertyDescriptor(auth, "currentUser"),
  };
  (globalThis as any).RTCSessionDescription = class { constructor(init: any) { Object.assign(this, init); } };
  (globalThis as any).RTCIceCandidate = class { constructor(init: any) { Object.assign(this, init); } };
  WebRTCService.resetIceCacheForTests();
  Object.defineProperty(auth, "currentUser", {
    configurable: true,
    get: () => ({ uid: "ans_uid", getIdToken: async () => "ans_tok" }),
  });
  (globalThis as any).fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: ["turn:global.relay.metered.ca:3478?transport=tcp"], username: "u_dyn", credential: "p_dyn_secret" },
      ],
      turnConfigured: true,
      turnProvider: "metered",
      stunServerCount: 1,
      turnServerCount: 1,
    }),
  });

  try {
    const appliedConfigs: any[] = [];
    let currentCfg: any = { iceTransportPolicy: "all", iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };
    const rtcAns = new WebRTCService();
    (rtcAns as any).configuredTurnPresent = false;
    (rtcAns as any).gatheredCandidateTypes = new Set(["host", "srflx", "relay"]);
    (rtcAns as any).lastAnsweredOfferSdp = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:u1\r\n";
    (rtcAns as any).peerConnection = {
      signalingState: "stable",
      connectionState: "connecting",
      iceConnectionState: "checking",
      getConfiguration: () => currentCfg,
      setConfiguration: (cfg: any) => {
        currentCfg = cfg;
        appliedConfigs.push(cfg);
      },
      getTransceivers: () => [],
      getSenders: () => [],
      setRemoteDescription: async () => {},
      createAnswer: async () => ({ type: "answer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:a2\r\n" }),
      setLocalDescription: async () => {},
    };

    await rtcAns.createAnswer("v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:u2\r\n", { requireVideoTrack: false });
    assert.equal(rtcAns.hasConfiguredTurn(), true, "STUN-only Answerer must hot-upgrade to TURN when available");
    assert.ok(appliedConfigs.some((c) => Array.isArray(c.iceServers) && c.iceServers.length >= 2));
    assert.equal(currentCfg.iceTransportPolicy, "relay", "Answerer must symmetrically escalate to relay on restart offer");

    // 4. Diagnostics include reason + server counts without exposing secrets
    const loggedLines: string[] = [];
    const origLog = console.log;
    console.log = (...args: any[]) => loggedLines.push(args.map(String).join(" "));
    try {
      await rtcAns.logIceDiagnosticsSnapshot("ParityCheck");
    } finally {
      console.log = origLog;
    }
    const diagLine = loggedLines.find((l) => l.includes("[WebRTC:DIAG]")) || "";
    assert.ok(diagLine.includes("stunServers=1") && diagLine.includes("turnServers=1"));
    assert.equal(diagLine.includes("p_dyn_secret"), false, "Diagnostics must never leak TURN credentials");
  } finally {
    if (prevGlobals.currentUser) Object.defineProperty(auth, "currentUser", prevGlobals.currentUser);
    else delete (auth as any).currentUser;
    (globalThis as any).fetch = prevGlobals.fetch;
    (globalThis as any).RTCSessionDescription = prevGlobals.RTCSessionDescription;
    (globalThis as any).RTCIceCandidate = prevGlobals.RTCIceCandidate;
    WebRTCService.resetIceCacheForTests();
  }

  // 5. Verify both modals reset caller counts BEFORE restartIce() and use shared confirmation + staggered timers
  const chatSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/ChatCallModal.tsx"), "utf8");
  const liveSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/LiveSwapCallModal.tsx"), "utf8");

  const chatResetIdx = chatSrc.indexOf('callSignalingService.resetIceCandidateCounts(callId, "caller")');
  const chatRestartIdx = chatSrc.indexOf("webrtcRef.current.restartIce(");
  assert.ok(chatResetIdx > 0 && chatRestartIdx > 0 && chatResetIdx < chatRestartIdx, "ChatCallModal must reset caller ICE counts BEFORE restartIce()");

  const liveResetIdx = liveSrc.indexOf('callSignalingService.resetIceCandidateCounts(callId, "caller")');
  const liveRestartIdx = liveSrc.indexOf("webrtc.restartIce(");
  assert.ok(liveResetIdx > 0 && liveRestartIdx > 0 && liveResetIdx < liveRestartIdx, "LiveSwapCallModal must reset caller ICE counts BEFORE restartIce()");

  assert.equal(chatSrc.includes("confirmTransportAndMediaConnected("), true);
  assert.equal(liveSrc.includes("confirmTransportAndMediaConnected("), true);
  assert.equal(liveSrc.includes("scheduleOffererPostAnswerRecovery"), true);
});

test("TURN URL priority orders UDP 3478 first and TLS 443 last; ensureTurnIceServers retries with token refresh and sets weakNetworkMode; Answerer restartIce delegates cleanly", async () => {
  // 1. Server default TURN list puts UDP 3478 first and TLS 443 last
  assert.equal(METERED_DEFAULT_TURN_URLS[0], "turn:global.relay.metered.ca:3478");
  assert.equal(METERED_DEFAULT_TURN_URLS[METERED_DEFAULT_TURN_URLS.length - 1], "turns:global.relay.metered.ca:443?transport=tcp");
  assert.equal(METERED_STANDARD_TURN_URLS[0], "turn:standard.relay.metered.ca:3478");
  assert.equal(METERED_STANDARD_TURN_URLS[METERED_STANDARD_TURN_URLS.length - 1], "turns:standard.relay.metered.ca:443?transport=tcp");

  // 2. ensureTurnIceServers retries with forced token refresh until TURN arrives, or marks weakNetworkMode
  const prevFetch = globalThis.fetch;
  const prevUserDesc = Object.getOwnPropertyDescriptor(auth, "currentUser");
  let tokenRefreshFlags: boolean[] = [];
  let fetchCalls = 0;

  WebRTCService.resetIceCacheForTests();
  Object.defineProperty(auth, "currentUser", {
    configurable: true,
    get: () => ({
      uid: "turn_retry_uid",
      getIdToken: async (force?: boolean) => {
        tokenRefreshFlags.push(Boolean(force));
        return force ? "fresh_tok" : "cached_tok";
      },
    }),
  });

  (globalThis as any).fetch = async () => {
    fetchCalls++;
    if (fetchCalls < 3) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
          turnConfigured: false,
          diagnostic: "transient_stun_only",
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        iceServers: [
          { urls: "stun:stun.l.google.com:19302" },
          {
            urls: [
              "turns:global.relay.metered.ca:443?transport=tcp",
              "turn:global.relay.metered.ca:80",
              "turn:global.relay.metered.ca:3478",
            ],
            username: "retry_u",
            credential: "retry_secret_p",
          },
        ],
        turnConfigured: true,
        turnProvider: "metered",
      }),
    };
  };

  try {
    const servers = await WebRTCService.ensureTurnIceServers({ maxRetries: 3, maxTotalMs: 5000 });
    assert.equal(WebRTCService.hasTurnServer(servers), true);
    assert.equal(WebRTCService.getLastIceBootstrapStatus().weakNetworkMode, false);
    assert.ok(tokenRefreshFlags.some((f) => f === true), "Retries must force getIdToken(true)");

    // Verify client sanitizeIceServers keeps STUN first and orders TURN UDP 3478 before TLS 443
    const turnEntry = servers.find((s) => Boolean(s.username));
    const turnUrls = Array.isArray(turnEntry?.urls) ? turnEntry!.urls : [];
    assert.equal(turnUrls[0], "turn:global.relay.metered.ca:3478");
    assert.equal(turnUrls[turnUrls.length - 1], "turns:global.relay.metered.ca:443?transport=tcp");

    // Exhaust retries with STUN-only -> weakNetworkMode must become true
    WebRTCService.resetIceCacheForTests();
    (globalThis as any).fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
        turnConfigured: false,
        diagnostic: "no_turn_reachable",
      }),
    });
    const weakServers = await WebRTCService.ensureTurnIceServers({ maxRetries: 2, maxTotalMs: 2500 });
    assert.equal(WebRTCService.hasTurnServer(weakServers), false);
    assert.equal(WebRTCService.getLastIceBootstrapStatus().weakNetworkMode, true);

    // 3. Answerer guard in restartIce() returns null and notifies onIceRestartNeeded cleanly; getDetailedIceDiagnostics omits credentials
    let delegatedRestarts = 0;
    const rtcAns = new WebRTCService({
      onIceRestartNeeded: () => {
        delegatedRestarts++;
      },
    });
    (rtcAns as any).isAnswerer = true;
    (rtcAns as any).configuredTurnPresent = true;
    (rtcAns as any).gatheredCandidateTypes = new Set(["host", "relay"]);
    (rtcAns as any).peerConnection = {
      signalingState: "stable",
      iceConnectionState: "connected",
      connectionState: "connected",
      getStats: async () =>
        new Map<string, any>([
          ["loc1", { id: "loc1", type: "local-candidate", candidateType: "relay", protocol: "udp" }],
          ["rem1", { id: "rem1", type: "remote-candidate", candidateType: "srflx", protocol: "udp" }],
          ["p1", { id: "p1", type: "candidate-pair", state: "succeeded", localCandidateId: "loc1", remoteCandidateId: "rem1" }],
          ["t1", { id: "t1", type: "transport", selectedCandidatePairId: "p1" }],
        ]),
    };

    const resGuard = await rtcAns.restartIce({ reason: "watchdog" });
    assert.equal(resGuard, null, "Answerer must never generate a unilateral restart Offer");
    assert.equal(delegatedRestarts, 1, "Answerer restartIce must delegate to onIceRestartNeeded once");

    const diag = await rtcAns.getDetailedIceDiagnostics();
    assert.equal(diag.turnConfigured, true);
    assert.equal(diag.relayCandidateGathered, true);
    assert.equal(diag.selectedCandidatePair.usingRelay, true);
    assert.equal(diag.selectedCandidatePair.selectedProtocol, "udp");
    assert.equal(JSON.stringify(diag).includes("retry_secret_p"), false, "Detailed diagnostics must never include TURN credentials");
  } finally {
    if (prevUserDesc) Object.defineProperty(auth, "currentUser", prevUserDesc);
    else delete (auth as any).currentUser;
    (globalThis as any).fetch = prevFetch;
    WebRTCService.resetIceCacheForTests();
  }
});

test("Callee ICE candidate writes retry up to 3 times with backoff and log console.error; listenToCalleeCandidates recovers from permission-denied and waits on createdCallDocs", async () => {
  const callId = generateUniqueCallId("callee_retry_test");
  const sessionId = generateUniqueSessionId("callee_retry_sess");
  const errorLogs: string[] = [];
  const origConsoleError = console.error;
  console.error = (...args: any[]) => errorLogs.push(args.map(String).join(" "));

  try {
    // 1. Transient addDoc failure recovers on retry #2 and increments calleeWriteOk
    let addAttempts = 0;
    callSignalingService.setFirestoreOpsForTests({
      addDoc: (async () => {
        addAttempts++;
        if (addAttempts <= 2) {
          const err: any = new Error("Transient unavailable");
          err.code = "unavailable";
          throw err;
        }
        return { id: "cand_doc_ok" } as any;
      }) as any,
    });

    await callSignalingService.addCalleeCandidate(callId, {
      candidate: "candidate:10 1 udp 16777295 198.51.100.10 49152 typ relay raddr 0.0.0.0 rport 0",
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "u1",
    } as RTCIceCandidate);

    await callSignalingService.flushIceCandidates("callee", callId);
    assert.equal(addAttempts, 3, "Should fail twice and succeed on attempt 3");
    let stats = callSignalingService.getCallSignalingDebugStats(callId);
    assert.equal(stats.calleeWriteOk, 1);
    assert.equal(stats.calleeWriteFail, 0);
    assert.equal(stats.calleeLastWriteErr, null);
    assert.ok(errorLogs.some((l) => l.includes("[SIGNALING]") && l.includes("unavailable")));

    // 2. Permanent failure exhausts 3 retries (4 total attempts) and records calleeWriteFail + error
    let permAttempts = 0;
    callSignalingService.setFirestoreOpsForTests({
      addDoc: (async () => {
        permAttempts++;
        const err: any = new Error("Missing permissions");
        err.code = "permission-denied";
        throw err;
      }) as any,
    });

    await callSignalingService.addCalleeCandidate(callId, {
      candidate: "candidate:11 1 udp 16777295 198.51.100.11 49153 typ relay raddr 0.0.0.0 rport 0",
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "u1",
    } as RTCIceCandidate);
    await callSignalingService.flushIceCandidates("callee", callId);
    assert.equal(permAttempts, 4, "Should try once + 3 retries = 4 attempts");
    stats = callSignalingService.getCallSignalingDebugStats(callId);
    assert.equal(stats.calleeWriteFail, 1);
    assert.equal(stats.calleeLastWriteErr, "permission-denied");

    // 3. listenToCalleeCandidates waits for createdCallDocs when activeIsCaller=true, recovers from initial permission-denied, and preserves processedIds
    const callIdListen = generateUniqueCallId("callee_listen_recover");
    callSignalingService.registerActiveCall(sessionId, callIdListen, {
      partnerUid: "partner_u2",
      isCaller: true,
    });

    let snapSubCount = 0;
    const receivedCands: RTCIceCandidateInit[] = [];
    callSignalingService.setFirestoreOpsForTests({
      onSnapshot: ((_ref: any, onNext: any, onErr: any) => {
        snapSubCount++;
        if (snapSubCount === 1) {
          queueMicrotask(() => {
            onErr({ code: "permission-denied", message: "Parent doc not yet visible" });
          });
        } else {
          queueMicrotask(() => {
            onNext({
              docChanges: () => [
                {
                  type: "added",
                  doc: {
                    id: "cand_1",
                    data: () => ({
                      candidate: "candidate:20 1 udp 16777295 198.51.100.20 50000 typ relay",
                      sdpMid: "0",
                      sdpMLineIndex: 0,
                      usernameFragment: "ansUfrag",
                    }),
                  },
                },
              ],
            });
          });
        }
        return () => {};
      }) as any,
    });

    const unsub = callSignalingService.listenToCalleeCandidates(callIdListen, (cand) => {
      receivedCands.push(cand);
    });
    // Because activeIsCaller=true and calls/{callIdListen} is not yet in createdCallDocs, onSnapshot must NOT fire prematurely
    assert.equal(snapSubCount, 0, "listenToCalleeCandidates must wait until calls/{callId} is created");

    // Simulate initiateCall creating the call doc and waking waiters
    (callSignalingService as any).createdCallDocs.add(callIdListen);
    (callSignalingService as any).notifyCallDocCreatedWaiters(callIdListen);
    assert.equal(snapSubCount, 1, "onSnapshot should attach once calls/{callId} exists");

    // Wait for 300ms backoff retry after permission-denied
    await new Promise((r) => setTimeout(r, 450));
    assert.equal(snapSubCount, 2, "listenToCalleeCandidates must auto-retry after permission-denied");
    assert.equal(receivedCands.length, 1, "Recovered listener must deliver callee relay candidate");
    const listenStats = callSignalingService.getCallSignalingDebugStats(callIdListen);
    assert.equal(listenStats.heardCalleeCount, 1);
    assert.equal(listenStats.lastListenCalleeErr, null);

    unsub();
    callSignalingService.markCallTerminated(callId, sessionId);
    callSignalingService.markCallTerminated(callIdListen, sessionId);
  } finally {
    console.error = origConsoleError;
    callSignalingService.setFirestoreOpsForTests();
  }
});

test("Non-trickle Answer SDP waits for iceGatheringState complete (bounded by timeout), embeds candidates cleanly, and CallDebugOverlay renders FS write/heard/REMOTE got", async () => {
  const prevGlobals = {
    RTCPeerConnection: (globalThis as any).RTCPeerConnection,
    RTCSessionDescription: (globalThis as any).RTCSessionDescription,
    RTCIceCandidate: (globalThis as any).RTCIceCandidate,
    MediaStream: (globalThis as any).MediaStream,
  };

  let currentIceGatheringState: RTCIceGatheringState = "gathering";
  let localDesc: any = null;
  let remoteDesc: any = null;
  const addedTrickle: any[] = [];

  const fakeAnswererPc: any = {
    signalingState: "stable",
    connectionState: "connecting",
    iceConnectionState: "checking",
    get iceGatheringState() {
      return currentIceGatheringState;
    },
    get localDescription() {
      return localDesc;
    },
    get remoteDescription() {
      return remoteDesc;
    },
    async setRemoteDescription(desc: any) {
      remoteDesc = desc;
    },
    async createAnswer() {
      return {
        type: "answer" as const,
        sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=ice-ufrag:ans1\r\n",
      };
    },
    async setLocalDescription(desc: any) {
      localDesc = desc;
      // Simulate Callee gathering relay + host candidates into pc.localDescription before complete (~35ms)
      setTimeout(() => {
        localDesc = {
          type: "answer",
          sdp:
            "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=ice-ufrag:ans1\r\n" +
            "a=candidate:1 1 udp 2122260223 192.168.1.5 50001 typ host\r\n" +
            "a=candidate:2 1 udp 16777295 198.51.100.44 49152 typ relay raddr 0.0.0.0 rport 0\r\n",
        };
        currentIceGatheringState = "complete";
        fakeAnswererPc.onicegatheringstatechange?.();
      }, 35);
    },
    async addIceCandidate(c: any) {
      addedTrickle.push(c);
    },
    getSenders: () => [],
    getTransceivers: () => [],
    close: () => {},
  };

  (globalThis as any).RTCPeerConnection = function () {
    return fakeAnswererPc;
  };
  (globalThis as any).RTCSessionDescription = class {
    constructor(init: any) {
      Object.assign(this, init);
    }
  };
  (globalThis as any).RTCIceCandidate = class {
    constructor(init: any) {
      Object.assign(this, init);
    }
  };
  (globalThis as any).MediaStream = class {
    getTracks() {
      return [];
    }
    getVideoTracks() {
      return [];
    }
    getAudioTracks() {
      return [];
    }
  };

  try {
    const answerer = new WebRTCService();
    answerer.initPeerConnection(
      [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "turn:global.relay.metered.ca:3478", username: "u", credential: "p" },
      ],
      null,
      { enableVideo: false, isAnswerer: true }
    );
    const answer = await answerer.createAnswer("v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:off1\r\n", {
      requireVideoTrack: false,
      iceGatheringTimeoutMs: 2500,
    });
    assert.ok(answer.sdp.includes("typ relay"), "Answer SDP must include Callee relay candidate after waiting for gathering complete");
    assert.ok(answer.sdp.includes("typ host"), "Answer SDP must include Callee host candidate");

    // Verify bounded timeout returns cleanly when iceGatheringState never reaches complete
    currentIceGatheringState = "gathering";
    fakeAnswererPc.setLocalDescription = async (desc: any) => {
      localDesc = {
        type: "answer",
        sdp: `${desc.sdp}a=candidate:3 1 udp 16777295 198.51.100.55 49153 typ relay\r\n`,
      };
    };
    const startedAt = Date.now();
    const restartAns = await answerer.createAnswer("v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:off2\r\n", {
      requireVideoTrack: false,
      iceGatheringTimeoutMs: 120,
    });
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed >= 100 && elapsed < 1000, `Expected bounded wait around 120ms, got ${elapsed}ms`);
    assert.ok(restartAns.sdp.includes("198.51.100.55"), "ICE-restart Answer SDP must also read localDescription.sdp");

    // Verify Caller setRemoteAnswer + duplicate Firestore trickle candidate tracking ("REMOTE got:")
    const caller = new WebRTCService();
    let callerRemoteDesc: any = null;
    const callerAdded: any[] = [];
    (caller as any).peerConnection = {
      signalingState: "have-local-offer",
      connectionState: "connecting",
      iceConnectionState: "checking",
      get remoteDescription() {
        return callerRemoteDesc;
      },
      async setRemoteDescription(d: any) {
        callerRemoteDesc = d;
        (this as any).signalingState = "stable";
      },
      async addIceCandidate(c: any) {
        callerAdded.push(c);
      },
      getSenders: () => [],
      getTransceivers: () => [],
    };
    await caller.setRemoteAnswer(answer.sdp);
    assert.ok(caller.getRemoteCandidatesSummary().includes("relay:1"));

    await caller.addIceCandidate({
      candidate: "candidate:2 1 udp 16777295 198.51.100.44 49152 typ relay raddr 0.0.0.0 rport 0",
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "ans1",
    });
    await caller.addIceCandidate({
      candidate: "candidate:2 1 udp 16777295 198.51.100.44 49152 typ relay raddr 0.0.0.0 rport 0",
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "ans1",
    });
    assert.equal(callerAdded.length, 1, "Duplicate trickle relay candidate must be deduplicated cleanly");

    const callerDiag = caller.getIceDiagnostics();
    assert.ok(callerDiag.remoteCandidatesSummary.includes("relay:1"));

    // Verify release feature flag gating (disabled by default & ignores localStorage override)
    assert.equal(SHOW_CALL_DEBUG, false, "SHOW_CALL_DEBUG must be false for public release");
    const prevWindow = (globalThis as any).window;
    try {
      (globalThis as any).window = {
        localStorage: { getItem: (k: string) => (k === "ss_call_debug" ? "1" : null) },
      };
      assert.equal(isCallDebugEnabled(), false, "localStorage ss_call_debug must never enable debug overlay in non-DEV builds");
    } finally {
      if (prevWindow === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = prevWindow;
    }

    const debugText = buildCallDebugSnapshotText({
      callId: "call_12345678",
      stage: "connecting",
      role: "caller",
      details: {
        ...callerDiag,
        selectedCandidatePair: { localCandidateType: "host", remoteCandidateType: "relay", selectedProtocol: "udp", usingRelay: true },
      },
      bootstrap: WebRTCService.getLastIceBootstrapStatus(),
      signalingStats: {
        callerWriteOk: 4,
        callerWriteFail: 0,
        callerLastWriteErr: null,
        calleeWriteOk: 3,
        calleeWriteFail: 1,
        calleeLastWriteErr: "unavailable",
        heardCallerCount: 4,
        heardCalleeCount: 3,
        lastListenCallerErr: null,
        lastListenCalleeErr: null,
      },
    });
    assert.ok(debugText.includes("FS write caller=4/0 callee=3/1(unavailable)"));
    assert.ok(debugText.includes("FS heard caller=4 callee=3"));
    assert.ok(debugText.includes("REMOTE got: relay:1"));

    // Verify both modals attach listenToCalleeCandidates AFTER await callSignalingService.initiateCall(...)
    const chatSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/ChatCallModal.tsx"), "utf8");
    const liveSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/LiveSwapCallModal.tsx"), "utf8");
    const chatInitIdx = chatSrc.indexOf("await callSignalingService.initiateCall(");
    const chatListenCalleeIdx = chatSrc.indexOf("callSignalingService.listenToCalleeCandidates(");
    assert.ok(chatInitIdx > 0 && chatListenCalleeIdx > chatInitIdx, "ChatCallModal must attach listenToCalleeCandidates AFTER initiateCall");

    const liveInitIdx = liveSrc.indexOf("await callSignalingService.initiateCall(");
    const liveListenCalleeIdx = liveSrc.indexOf("callSignalingService.listenToCalleeCandidates(");
    assert.ok(liveInitIdx > 0 && liveListenCalleeIdx > liveInitIdx, "LiveSwapCallModal must attach listenToCalleeCandidates AFTER initiateCall");
  } finally {
    (globalThis as any).RTCPeerConnection = prevGlobals.RTCPeerConnection;
    (globalThis as any).RTCSessionDescription = prevGlobals.RTCSessionDescription;
    (globalThis as any).RTCIceCandidate = prevGlobals.RTCIceCandidate;
    (globalThis as any).MediaStream = prevGlobals.MediaStream;
  }
});



