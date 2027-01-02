import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const CANONICAL_DB_ID = "(default)";
const LEGACY_ENTERPRISE_DB_ID = "ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238";

test("1. Strict Firestore database isolation: no getFirestore(app) default fallback or env override in app/server/API/migration", async () => {
  const firebaseTs = fs.readFileSync(path.resolve("src/firebase.ts"), "utf8");
  assert.doesNotMatch(firebaseTs, /\bgetFirestore\s*\(/, "src/firebase.ts must never call getFirestore(app)");
  assert.doesNotMatch(
    firebaseTs,
    /initializeFirestore\s*\(\s*app\s*,\s*[^,)]+\s*\)/,
    "src/firebase.ts must always pass explicit canonical databaseId as 3rd argument"
  );
  assert.ok(firebaseTs.includes('PROVISIONED_FIRESTORE_DATABASE_ID = "(default)"'));
  assert.match(firebaseTs, /throw new Error\(diagnostic\)/);
  assert.match(firebaseTs, /Ignoring custom_firebase_config\.databaseId override/);
  assert.match(firebaseTs, /Ignoring VITE_FIREBASE_DATABASE_ID override/);

  const faceOffTs = fs.readFileSync(path.resolve("server/faceOffHandler.ts"), "utf8");
  assert.match(faceOffTs, /const key = PROVISIONED_DB_ID;/);
  assert.doesNotMatch(faceOffTs, /if \(envDb && envDb !== "\(default\)"/);

  // Runtime check: env vars cannot redirect DEFAULT_PROJECT_ID, DEFAULT_DATABASE_ID, or getCandidateDatabaseIds
  const prevFb = process.env.FIREBASE_DATABASE_ID;
  const prevVite = process.env.VITE_FIREBASE_DATABASE_ID;
  const prevProj = process.env.FIREBASE_PROJECT_ID;
  const prevViteProj = process.env.VITE_FIREBASE_PROJECT_ID;
  const prevClientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const prevPrivateKey = process.env.FIREBASE_PRIVATE_KEY;
  try {
    process.env.FIREBASE_DATABASE_ID = LEGACY_ENTERPRISE_DB_ID;
    process.env.VITE_FIREBASE_DATABASE_ID = "some-other-db";
    process.env.FIREBASE_PROJECT_ID = "attacker-project";
    process.env.VITE_FIREBASE_PROJECT_ID = "other-project";
    const sec = await import("../server/securityUtils");
    assert.equal(sec.DEFAULT_PROJECT_ID, "swapskill-abbe1");
    assert.equal(sec.CANONICAL_FIREBASE_PROJECT_ID, "swapskill-abbe1");
    assert.equal(sec.DEFAULT_DATABASE_ID, CANONICAL_DB_ID);
    assert.deepEqual(sec.getCandidateDatabaseIds(), [CANONICAL_DB_ID]);

    // Verify getServiceAccountCredentials ignores attacker project override
    process.env.FIREBASE_CLIENT_EMAIL = "svc@swapskill-abbe1.iam.gserviceaccount.com";
    process.env.FIREBASE_PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----";
    const sa = sec.getServiceAccountCredentials();
    assert.ok(sa);
    assert.equal(sa.project_id, "swapskill-abbe1");
  } finally {
    if (prevFb === undefined) delete process.env.FIREBASE_DATABASE_ID;
    else process.env.FIREBASE_DATABASE_ID = prevFb;
    if (prevVite === undefined) delete process.env.VITE_FIREBASE_DATABASE_ID;
    else process.env.VITE_FIREBASE_DATABASE_ID = prevVite;
    if (prevProj === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = prevProj;
    if (prevViteProj === undefined) delete process.env.VITE_FIREBASE_PROJECT_ID;
    else process.env.VITE_FIREBASE_PROJECT_ID = prevViteProj;
    if (prevClientEmail === undefined) delete process.env.FIREBASE_CLIENT_EMAIL;
    else process.env.FIREBASE_CLIENT_EMAIL = prevClientEmail;
    if (prevPrivateKey === undefined) delete process.env.FIREBASE_PRIVATE_KEY;
    else process.env.FIREBASE_PRIVATE_KEY = prevPrivateKey;
  }

  assert.match(firebaseTs, /Ignoring VITE_FIREBASE_PROJECT_ID override/);
  assert.match(firebaseTs, /const cleanProjectId = PROVISIONED_FIREBASE_PROJECT_ID;/);

  const serverTs = fs.readFileSync(path.resolve("server.ts"), "utf8");
  assert.match(serverTs, /targetDbId === "\(default\)" \? getFirestore\(adminApp\) : getFirestore\(adminApp, targetDbId\)/);
  assert.doesNotMatch(serverTs, /getAdminFirestoreForDb\(\s*"ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238"\s*\)/);

  const migrateMjs = fs.readFileSync(path.resolve("scripts/migrate-legacy-chats.mjs"), "utf8");
  assert.match(migrateMjs, /primaryDbId:\s*DEFAULT_PRIMARY_DB_ID/);
  assert.match(migrateMjs, /Ignoring VITE_FIREBASE_DATABASE_ID override/);
});

test("2. Legacy migration recursive verification reports missing, duplicate, and conflicting docs and preserves newer messages", async () => {
  const migrate = await import("../scripts/migrate-legacy-chats.mjs");

  const legacyDocs = new Map([
    ["users/u1", { targetPath: "users/u1", data: { updatedAt: 100 } }],
    ["users/u1/following/u2", { targetPath: "users/u1/following/u2", data: { createdAt: 100 } }],
    ["chats/u1_u2", { targetPath: "conversations/u1_u2", data: { requestStatus: "declined", updatedAt: 200 } }],
    ["conversations/u2_u1", { targetPath: "conversations/u1_u2", data: { requestStatus: "pending", updatedAt: 150 } }],
    ["chats/u1_u2/messages/m1", { targetPath: "conversations/u1_u2/messages/m1", data: { text: "old text", updatedAt: 100 } }],
    ["chats/u1_u2/messages/m2", { targetPath: "conversations/u1_u2/messages/m2", data: { text: "newer legacy", updatedAt: 500 } }],
    ["customCol/c1", { targetPath: "customCol/c1", data: { foo: "bar" } }],
  ]);

  const targetDocs = new Map([
    ["users/u1", { data: { updatedAt: 200 } }],
    ["users/u1/following/u2", { data: { createdAt: 100 } }],
    ["conversations/u1_u2", { data: { requestStatus: "accepted", updatedAt: 250 } }],
    ["conversations/u1_u2/messages/m1", { data: { text: "target edited text", updatedAt: 300 } }],
    ["conversations/u1_u2/messages/m2", { data: { text: "older target", updatedAt: 200 } }],
  ]);

  const report = migrate.compareLegacyAndTargetDocs(legacyDocs, targetDocs);
  assert.equal(report.missing.length, 1);
  assert.equal(report.missing[0].legacyPath, "customCol/c1");
  assert.equal(report.duplicate.length, 1);
  assert.equal(report.duplicate[0].targetPath, "conversations/u1_u2");
  assert.deepEqual(report.duplicate[0].sources.sort(), ["chats/u1_u2", "conversations/u2_u1"]);

  const conflictReasons = report.conflicting.map((c: any) => c.reason);
  assert.ok(conflictReasons.includes("status_escalation:declined->accepted"));
  assert.ok(conflictReasons.includes("status_escalation:pending->accepted"));
  assert.ok(conflictReasons.includes("message_text_mismatch"));
  assert.ok(conflictReasons.includes("legacy_newer_than_target"));

  // Message merge preserves newer target message fields
  const merged = migrate.mergeDocPreserveNewer(
    { text: "newer target", updatedAt: 500, senderId: "u1" },
    { text: "older legacy", updatedAt: 100, senderId: "u1", legacyTag: true }
  );
  assert.equal(merged.payload.text, "newer target");
  assert.equal(merged.payload.updatedAt, 500);
  assert.equal(merged.payload.legacyTag, true);
  assert.equal(merged.changed, true);

  // Script inspects target msg before writing and stays recursive
  const scriptSrc = fs.readFileSync(path.resolve("scripts/migrate-legacy-chats.mjs"), "utf8");
  assert.match(scriptSrc, /const existingMsgSnap = await targetMsgRef\.get\(\);/);
  assert.match(scriptSrc, /Recursive Inventory/);
  assert.match(scriptSrc, /Recursive Verify/);
});

test("3. DM Request authorization: rules and helper block recipient writes while pending and allow atomic accept / requester follow-ups", async () => {
  const rules = fs.readFileSync(path.resolve("firestore.rules"), "utf8");
  const fnMatch = rules.match(/function isAllowedToMessageParent\(parentData\) \{[\s\S]*?\n    \}/);
  assert.ok(fnMatch, "isAllowedToMessageParent must exist in firestore.rules");
  const fnBody = fnMatch[0];
  assert.doesNotMatch(fnBody, /in \['pending', 'accepted'\]/, "must not allow both users to message while pending");
  assert.match(fnBody, /requestedBy == request\.auth\.uid/);
  assert.match(fnBody, /!\(reqStatus in \['declined', 'deleted'\]\)/);
  assert.match(fnBody, /!\(delIds is list && delIds\.size\(\) > 0\)/);
  assert.match(fnBody, /!isReq/);

  const { canSendMessageInConversation } = await import("../src/utils/conversationUtils");

  const pendingReq = {
    participantIds: ["alice", "bob"],
    requestStatus: "pending" as const,
    isRequest: true,
    requestedBy: "alice",
    requestedTo: "bob",
  };
  assert.equal(canSendMessageInConversation(pendingReq, "alice"), true);
  assert.equal(canSendMessageInConversation(pendingReq, "bob"), false);
  assert.equal(canSendMessageInConversation(pendingReq, "bob", { acceptingAtomically: true }), true);
  assert.equal(canSendMessageInConversation(pendingReq, "charlie"), false);

  const accepted = {
    participantIds: ["alice", "bob"],
    requestStatus: "accepted" as const,
    isRequest: false,
  };
  assert.equal(canSendMessageInConversation(accepted, "alice"), true);
  assert.equal(canSendMessageInConversation(accepted, "bob"), true);
  assert.equal(canSendMessageInConversation(accepted, "alice", { isBlocked: true }), false);
  assert.equal(canSendMessageInConversation(accepted, "alice", { isDeletedUser: true }), false);

  const declined = { ...pendingReq, requestStatus: "declined" as const, isRequest: false };
  assert.equal(canSendMessageInConversation(declined, "alice"), false);
  assert.equal(canSendMessageInConversation(declined, "bob"), false);

  const deleted = { ...accepted, deletedParticipantIds: ["bob"] };
  assert.equal(canSendMessageInConversation(deleted, "alice"), false);
  assert.equal(canSendMessageInConversation(deleted, "bob"), false);
});

test("4. WebRTC verifyMediaFlow never fakes connected when getStats() is unavailable or throws", async () => {
  const {
    WebRTCService,
    confirmTransportAndMediaConnected,
    classifyCallConnectivityFailure,
  } = await import("../src/services/webrtcService");

  // Case A: getStats() missing on peerConnection even though connectionState === "connected"
  const rtcNoStats = new WebRTCService();
  (rtcNoStats as any).peerConnection = {
    connectionState: "connected",
    iceConnectionState: "connected",
    signalingState: "stable",
  };
  const noStatsFlow = await rtcNoStats.verifyMediaFlow();
  assert.equal(noStatsFlow.connected, false);
  assert.equal(noStatsFlow.mediaFlowing, false);
  assert.equal(noStatsFlow.statsAvailable, false);

  const confirmNoStats = await confirmTransportAndMediaConnected(rtcNoStats, "NoStats");
  assert.equal(confirmNoStats.connected, false);
  assert.equal(confirmNoStats.awaitingFirstRtpPacket, true);

  // Case B: getStats() rejects/throws
  const rtcThrowingStats = new WebRTCService();
  (rtcThrowingStats as any).peerConnection = {
    connectionState: "connected",
    iceConnectionState: "connected",
    signalingState: "stable",
    getStats: async () => {
      throw new Error("stats backend error");
    },
  };
  const errFlow = await rtcThrowingStats.verifyMediaFlow();
  assert.equal(errFlow.connected, false);
  assert.equal(errFlow.mediaFlowing, false);
  assert.equal(errFlow.statsAvailable, false);
  assert.match(String(errFlow.statsError), /stats backend error/);

  // Case C: Real inbound RTP bytes > 0 with connectionState === "connected"
  const rtcRealRtp = new WebRTCService();
  (rtcRealRtp as any).peerConnection = {
    connectionState: "connected",
    iceConnectionState: "connected",
    signalingState: "stable",
    getStats: async () =>
      new Map([["in-audio", { type: "inbound-rtp", kind: "audio", bytesReceived: 1200 }]]),
  };
  const realFlow = await rtcRealRtp.verifyMediaFlow();
  assert.equal(realFlow.connected, true);
  assert.equal(realFlow.mediaFlowing, true);
  assert.equal(realFlow.audioFlowing, true);
  assert.equal(realFlow.statsAvailable, true);

  const confirmReal = await confirmTransportAndMediaConnected(rtcRealRtp, "RealRtp");
  assert.equal(confirmReal.connected, true);

  // Case D: Safe failure classification distinguishes all 5 failure categories + ok
  assert.equal(classifyCallConnectivityFailure({ mediaFlowing: true, connectionState: "connected" }), "ok");
  assert.equal(classifyCallConnectivityFailure({ turnDiagnosticCode: "turn_not_configured" }), "turn_not_configured");
  assert.equal(
    classifyCallConnectivityFailure({ turnDiagnosticCode: "turn_credentials_unavailable" }),
    "turn_credentials_unavailable"
  );
  assert.equal(classifyCallConnectivityFailure({ turnDiagnosticCode: "turn_auth_failed" }), "turn_auth_failed");
  assert.equal(classifyCallConnectivityFailure({ iceAuthError: true }), "turn_auth_failed");
  assert.equal(
    classifyCallConnectivityFailure({ turnConfigured: true, relayCandidateGathered: false, iceConnectionState: "failed" }),
    "relay_gathering_failed"
  );
  assert.equal(
    classifyCallConnectivityFailure({ turnConfigured: true, relayCandidateGathered: true, connectionState: "failed" }),
    "network_connectivity_failed"
  );
});

test("5. TURN /api/webrtc/ice-servers returns safe turnDiagnosticCode and never leaks secrets", async () => {
  const keys = [
    "METERED_APP_NAME",
    "METERED_DOMAIN",
    "METERED_SECRET_KEY",
    "METERED_API_KEY",
    "METERED_APP_API_KEY",
    "METERED_TURN_USERNAME",
    "METERED_TURN_CREDENTIAL",
    "METERED_TURN_URL",
    "METERED_URL",
    "TURN_URL",
    "TURN_USERNAME",
    "TURN_CREDENTIAL",
    "COTURN_URL",
  ];
  const saved: Record<string, string | undefined> = {};
  for (const k of keys) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  const origFetch = globalThis.fetch;
  try {
    const iceMod = await import("../api/webrtc/ice-servers");

    // 1. Not configured
    const unconfigured = await iceMod.resolveIceServersWithDynamicFallback();
    assert.equal(unconfigured.turnConfigured, false);
    assert.equal(unconfigured.turnDiagnosticCode, "turn_not_configured");

    // 2. Dynamic API auth failure (401) — secret must never appear in response
    process.env.METERED_APP_NAME = "test-app";
    process.env.METERED_API_KEY = "super-secret-api-key-12345";
    globalThis.fetch = (async () =>
      new Response("Unauthorized", { status: 401 })) as typeof fetch;

    const authFail = await iceMod.resolveIceServersWithDynamicFallback();
    assert.equal(authFail.turnConfigured, false);
    assert.equal(authFail.turnDiagnosticCode, "turn_auth_failed");
    assert.equal(JSON.stringify(authFail).includes("super-secret-api-key-12345"), false);

    // 3. Dynamic API unavailable (503)
    globalThis.fetch = (async () =>
      new Response("Service Unavailable", { status: 503 })) as typeof fetch;

    const unavailable = await iceMod.resolveIceServersWithDynamicFallback();
    assert.equal(unavailable.turnConfigured, false);
    assert.equal(unavailable.turnDiagnosticCode, "turn_credentials_unavailable");
    assert.equal(JSON.stringify(unavailable).includes("super-secret-api-key-12345"), false);
  } finally {
    globalThis.fetch = origFetch;
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});
