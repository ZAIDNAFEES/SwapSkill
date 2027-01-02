import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

import {
  canTransitionCallStatus,
  INCOMING_CALL_MAX_AGE_MS,
  INCOMING_CALL_MAX_FUTURE_SKEW_MS,
  isValidCallId,
  parseCallTimestampMs,
  validateIncomingCallEvent,
  validateIncomingCallTimestamp,
} from "../src/utils/callValidation";
import {
  callSignalingService,
  isPartnerPresenceBusy,
  resolveMutualGlare,
} from "../src/services/callSignalingService";
import { activeCallSessionService } from "../src/services/activeCallSessionService";
import { soundService } from "../src/services/soundFeedbackService";
import { WebRTCService } from "../src/services/webrtcService";
import {
  handleCallAccept,
  handleCallReject,
  runRestCallTransaction,
} from "../server/callsHandlers";
import { handleSendPush } from "../server/notificationsHandlers";

function base64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: any = null;
  let ended = false;
  const res = {
    setHeader(name: string, val: string) {
      headers[name.toLowerCase()] = val;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(data: any) {
      body = data;
      ended = true;
      return res;
    },
    end() {
      ended = true;
      return res;
    },
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
    get headers() {
      return headers;
    },
    get ended() {
      return ended;
    },
  };
  return res;
}

test("callValidation enforces callId, callerId, receiverId, self-call, and timestamp bounds consistently", () => {
  const now = 1_750_000_000_000;

  assert.equal(isValidCallId("call_abc-123:session.1"), true);
  assert.equal(isValidCallId(""), false);
  assert.equal(isValidCallId("bad/slash"), false);
  assert.equal(isValidCallId("bad space"), false);
  assert.equal(isValidCallId("a".repeat(129)), false);

  assert.equal(parseCallTimestampMs(null), null);
  assert.equal(parseCallTimestampMs(undefined), null);
  assert.equal(parseCallTimestampMs(0), null);
  assert.equal(parseCallTimestampMs(-1000), null);
  assert.equal(parseCallTimestampMs("-500"), null);
  assert.equal(parseCallTimestampMs("not-a-timestamp"), null);
  assert.equal(parseCallTimestampMs(String(now)), now);
  assert.equal(parseCallTimestampMs({ seconds: 1750000000, nanoseconds: 500_000_000 }), 1750000000500);

  assert.equal(validateIncomingCallTimestamp(now - 5000, now).valid, true);
  assert.equal(validateIncomingCallTimestamp(now - INCOMING_CALL_MAX_AGE_MS - 1, now).reason, "expired_timestamp");
  assert.equal(validateIncomingCallTimestamp(now + INCOMING_CALL_MAX_FUTURE_SKEW_MS + 1, now).reason, "future_timestamp");
  assert.equal(validateIncomingCallTimestamp(undefined, now).reason, "missing_or_malformed_timestamp");

  assert.equal(
    validateIncomingCallEvent({
      callId: "call_valid_1",
      callerId: "user_caller",
      receiverId: "user_receiver",
      currentUserId: "user_receiver",
      timestamp: now - 2000,
      now,
    }).valid,
    true
  );

  // Self-call blocked
  assert.equal(
    validateIncomingCallEvent({
      callId: "call_self_1",
      callerId: "user_same",
      receiverId: "user_same",
      currentUserId: "user_same",
      timestamp: now,
      now,
    }).reason,
    "self_call"
  );

  // Wrong receiver blocked
  assert.equal(
    validateIncomingCallEvent({
      callId: "call_wrong_rx",
      callerId: "user_caller",
      receiverId: "user_other",
      currentUserId: "user_receiver",
      timestamp: now,
      now,
    }).reason,
    "wrong_receiver"
  );

  // Placeholder IDs blocked
  assert.equal(
    validateIncomingCallEvent({
      callId: "call_placeholder",
      callerId: "current_user",
      receiverId: "user_receiver",
      currentUserId: "user_receiver",
      timestamp: now,
      now,
    }).reason,
    "invalid_caller_id"
  );
});

test("canTransitionCallStatus prevents terminal resurrection and protects connected calls from late reject/miss/cancel", () => {
  assert.equal(canTransitionCallStatus("ringing", "accepting"), true);
  assert.equal(canTransitionCallStatus("accepting", "connecting"), true);
  assert.equal(canTransitionCallStatus("connecting", "connected"), true);
  assert.equal(canTransitionCallStatus("connected", "ended"), true);
  assert.equal(canTransitionCallStatus("in_call", "ended"), true);

  // Connected calls cannot be overwritten by stale ring/accept/reject/miss/cancel events
  assert.equal(canTransitionCallStatus("connected", "ringing"), false);
  assert.equal(canTransitionCallStatus("connected", "rejected"), false);
  assert.equal(canTransitionCallStatus("connected", "missed"), false);
  assert.equal(canTransitionCallStatus("connected", "cancelled"), false);

  // Terminal states cannot flip or resurrect
  for (const terminal of ["ended", "cancelled", "rejected", "missed", "busy"]) {
    assert.equal(canTransitionCallStatus(terminal, terminal), true);
    assert.equal(canTransitionCallStatus(terminal, "accepting"), false);
    assert.equal(canTransitionCallStatus(terminal, "connected"), false);
    assert.equal(canTransitionCallStatus(terminal, terminal === "ended" ? "cancelled" : "ended"), false);
  }
});

test("callSignalingService scopes unregister, clearActiveCall, resetCallState, and terminated tracking strictly by callId", () => {
  callSignalingService.resetAllStateOnSignOut();

  const callA = "call_old_A";
  const sessA = "sess_old_A";
  const callB = "call_new_B";
  const sessB = "sess_new_B";

  callSignalingService.registerActiveCall(sessB, callB, {
    partnerUid: "partner_B",
    isCaller: false,
    isConnected: false,
  });
  callSignalingService.setActiveCallId(callB);

  // Terminating or clearing an old callId or missing callId MUST NOT clear callB
  callSignalingService.markCallTerminated(callA, sessA);
  assert.equal(callSignalingService.isCallTerminated(callA), true);
  assert.equal(callSignalingService.isCallTerminated(callB), false);

  callSignalingService.unregisterActiveCall(sessA, callA);
  callSignalingService.clearActiveCall(callA);
  callSignalingService.clearActiveCall(undefined);
  callSignalingService.resetCallState(callA);

  assert.equal(callSignalingService.isUserInCall(), true);
  assert.equal(callSignalingService.getActiveCallContext().callId, callB);
  assert.equal(callSignalingService.getActiveCallId(), callB);

  // Scoped cleanup with exact callB clears it cleanly
  callSignalingService.resetCallState(callB);
  assert.equal(callSignalingService.isUserInCall(), false);
  assert.equal(callSignalingService.getActiveCallId(), null);

  callSignalingService.resetAllStateOnSignOut();
});

test("soundFeedbackService prevents old call cancellation from silencing a newer incoming or outgoing call", () => {
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = undefined;
  try {
    soundService.stopAllCallSounds();
    soundService.updatePreferences({ callRingtone: true, notificationSounds: true });

    soundService.startIncomingCallRingtone("fcm_call_call_old", "call_old");
    assert.equal((soundService as any).isRingtonePlaying, true);
    assert.equal((soundService as any).activeIncomingCallKey, "call_old");

    // Newer incoming call takes ownership
    soundService.startIncomingCallRingtone("fcm_call_call_new", "call_new");
    assert.equal((soundService as any).activeIncomingCallKey, "call_new");

    // Stale old call cancel MUST NOT silence call_new
    soundService.stopIncomingCallRingtone("call_old");
    assert.equal((soundService as any).isRingtonePlaying, true);
    assert.equal((soundService as any).activeIncomingCallKey, "call_new");

    // Exact new call stop succeeds
    soundService.stopIncomingCallRingtone("call_new");
    assert.equal((soundService as any).isRingtonePlaying, false);

    // Same for outgoing ringback tone
    soundService.startOutgoingRingtone("out_new");
    soundService.stopOutgoingRingtone("out_old");
    assert.equal((soundService as any).isOutgoingTonePlaying, true);
    soundService.stopOutgoingRingtone("out_new");
    assert.equal((soundService as any).isOutgoingTonePlaying, false);
  } finally {
    soundService.stopAllCallSounds();
    (globalThis as any).window = prevWindow;
  }
});

test("activeCallSessionService ignores missing/invalid or mismatched callId on hangup", async () => {
  let stoppedCount = 0;
  let cleanedCount = 0;

  const fakeTrack = {
    kind: "audio",
    id: "t1",
    readyState: "live",
    stop() {
      stoppedCount++;
    },
  };
  const fakeStream = {
    getTracks: () => [fakeTrack],
  } as unknown as MediaStream;
  const fakeWebrtc = {
    cleanup() {
      cleanedCount++;
    },
  } as unknown as WebRTCService;

  activeCallSessionService.registerSession({
    sessionId: "sess_active_1",
    callId: "call_active_1",
    partnerName: "Partner",
    callType: "video",
    isCaller: true,
    localStream: fakeStream,
    webrtcService: fakeWebrtc,
  });

  // Missing, malformed, or mismatched callId must NOT tear down active session
  await activeCallSessionService.endActiveCallExplicitly("Missing callId", undefined);
  await activeCallSessionService.endActiveCallExplicitly("Invalid callId", "bad/id");
  await activeCallSessionService.endActiveCallExplicitly("Wrong old callId", "call_old_999");

  assert.equal(activeCallSessionService.hasActiveCall(), true);
  assert.equal(stoppedCount, 0);
  assert.equal(cleanedCount, 0);

  // Exact callId tears down cleanly and repeated hangup is idempotent
  await activeCallSessionService.endActiveCallExplicitly("User hung up", "call_active_1");
  await activeCallSessionService.endActiveCallExplicitly("Duplicate hangup", "call_active_1");

  assert.equal(activeCallSessionService.hasActiveCall(), false);
  assert.equal(stoppedCount, 1);
  assert.equal(cleanedCount, 1);
});

test("Service Worker rejects stale/missing-caller incoming calls and executes decline_call with Bearer auth and cache", async () => {
  const swPath = path.resolve(process.cwd(), "public/sw.js");
  const swCode = fs.readFileSync(swPath, "utf8");

  const listeners = new Map<string, (evt: any) => void>();
  const cacheStore = new Map<string, Map<string, { text: string }>>();
  const shownNotifications: Array<{ title: string; options: any }> = [];
  const closedNotificationTags: string[] = [];
  const postedToClients: any[] = [];
  const fetchCalls: Array<{ url: string; init: any }> = [];

  cacheStore.set(
    "swap-auth-cache",
    new Map([["/swap-id-token", { text: "firebase_id_token_abc" }]])
  );

  const makeCacheObj = (name: string) => {
    if (!cacheStore.has(name)) cacheStore.set(name, new Map());
    const map = cacheStore.get(name)!;
    return {
      async match(key: string) {
        const entry = map.get(key);
        if (!entry) return undefined;
        return {
          async text() {
            return entry.text;
          },
          async json() {
            return JSON.parse(entry.text);
          },
        };
      },
      async put(key: string, responseObj: any) {
        const txt = await responseObj.text();
        map.set(key, { text: txt });
      },
      async delete(key: string) {
        return map.delete(key);
      },
    };
  };

  class MockResponse {
    private bodyText: string;
    constructor(body: string) {
      this.bodyText = body;
    }
    async text() {
      return this.bodyText;
    }
  }

  const sandbox: any = {
    URL,
    Response: MockResponse,
    caches: {
      async open(name: string) {
        return makeCacheObj(name);
      },
    },
    fetch: async (url: string, init: any) => {
      fetchCalls.push({ url, init });
      return { ok: true, status: 200 };
    },
    self: {
      location: { origin: "https://swapskill.app" },
      skipWaiting() {},
      clients: {
        claim() {},
        async matchAll() {
          return [
            {
              postMessage(msg: any) {
                postedToClients.push(msg);
              },
            },
          ];
        },
        async openWindow() {},
      },
      registration: {
        scope: "https://swapskill.app/",
        async showNotification(title: string, options: any) {
          shownNotifications.push({ title, options });
        },
        async getNotifications() {
          return shownNotifications.map((n) => ({
            tag: n.options.tag,
            data: n.options.data,
            close() {
              closedNotificationTags.push(n.options.tag);
            },
          }));
        },
      },
      addEventListener(type: string, fn: (evt: any) => void) {
        listeners.set(type, fn);
      },
    },
  };

  vm.runInNewContext(swCode, sandbox);
  const pushListener = listeners.get("push")!;
  const clickListener = listeners.get("notificationclick")!;
  assert.ok(pushListener && clickListener);

  const runPush = async (payload: any) => {
    const promises: Promise<any>[] = [];
    pushListener({
      data: {
        json: () => payload,
        text: () => JSON.stringify(payload),
      },
      waitUntil: (p: Promise<any>) => promises.push(p),
    });
    await Promise.all(promises);
  };

  // 1. Reject incoming call missing callerId
  await runPush({
    data: { type: "incoming_call", callId: "call_no_caller", timestamp: String(Date.now()) },
  });
  assert.equal(shownNotifications.length, 0);

  // 2. Reject stale incoming call (>90s per INCOMING_CALL_MAX_AGE_MS)
  await runPush({
    data: {
      type: "incoming_call",
      callId: "call_stale_1",
      callerId: "u1",
      timestamp: String(Date.now() - 95_000),
    },
  });
  assert.equal(shownNotifications.length, 0);

  // 3. Accept fresh valid incoming call
  await runPush({
    data: {
      type: "incoming_call",
      callId: "call_fresh_1",
      sessionId: "sess_fresh_1",
      callerId: "u1",
      callerName: "Alice",
      timestamp: String(Date.now() - 1000),
    },
  });
  assert.equal(shownNotifications.length, 1);
  assert.equal(shownNotifications[0].options.tag, "call_call_fresh_1");

  // 4. Terminal cancellation for old call_stale_1 must NOT close call_fresh_1 notification
  await runPush({
    data: { type: "call_cancelled", callId: "call_stale_1" },
  });
  assert.deepEqual(closedNotificationTags, []);

  // 5. Decline button click calls /api/calls/reject with Bearer auth, broadcasts cancellation, and suppresses duplicate replay
  const clickPromises: Promise<any>[] = [];
  let notifClosed = false;
  clickListener({
    action: "decline_call",
    notification: {
      data: { type: "incoming_call", callId: "call_fresh_1", sessionId: "sess_fresh_1" },
      close() {
        notifClosed = true;
      },
    },
    waitUntil: (p: Promise<any>) => clickPromises.push(p),
  });
  await Promise.all(clickPromises);

  assert.equal(notifClosed, true);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, "/api/calls/reject");
  assert.equal(fetchCalls[0].init.headers.Authorization, "Bearer firebase_id_token_abc");
  assert.equal(JSON.parse(fetchCalls[0].init.body).callId, "call_fresh_1");
  assert.ok(postedToClients.some((m) => m.type === "CALL_CANCELLED_PUSH" && m.callId === "call_fresh_1"));

  // Duplicate incoming push for declined call_fresh_1 must be suppressed
  await runPush({
    data: {
      type: "incoming_call",
      callId: "call_fresh_1",
      callerId: "u1",
      timestamp: String(Date.now()),
    },
  });
  assert.equal(shownNotifications.length, 1);
});

test("server runRestCallTransaction retries 409 conflicts, commits atomic state transitions, and avoids spurious writes on idempotency", async () => {
  const originalFetch = globalThis.fetch;
  let commitAttempts = 0;
  let rollbackCalls = 0;
  let callStatus = "ringing";

  globalThis.fetch = (async (url: string | URL | Request, init?: any) => {
    const u = String(url);
    if (u.endsWith(":beginTransaction")) {
      return new Response(JSON.stringify({ transaction: `tx_${commitAttempts}` }), { status: 200 });
    }
    if (u.includes("/documents/calls/")) {
      return new Response(
        JSON.stringify({
          name: "projects/p/databases/(default)/documents/calls/call_tx_1",
          updateTime: "2026-01-01T00:00:00Z",
          fields: { status: { stringValue: callStatus } },
        }),
        { status: 200 }
      );
    }
    if (u.endsWith(":commit")) {
      commitAttempts++;
      if (commitAttempts === 1) {
        return new Response(JSON.stringify({ error: "ABORTED" }), { status: 409 });
      }
      const parsed = JSON.parse(init.body);
      callStatus = parsed.writes[0].update.fields.status.stringValue;
      return new Response(JSON.stringify({ commitTime: "2026-01-01T00:00:01Z" }), { status: 200 });
    }
    if (u.endsWith(":rollback")) {
      rollbackCalls++;
      return new Response("{}", { status: 200 });
    }
    throw new Error(`Unexpected fetch URL: ${u}`);
  }) as any;

  try {
    const res1 = await runRestCallTransaction({
      projectId: "p",
      dbId: "(default)",
      token: "oauth_tok",
      callId: "call_tx_1",
      mutate: async (docJson) => {
        const st = docJson.fields.status.stringValue;
        if (st === "accepting") {
          return { ok: true, statusCode: 200, payload: { idempotent: true } };
        }
        return {
          ok: true,
          statusCode: 200,
          payload: { idempotent: false },
          updateMask: ["status"],
          writeFields: { status: { stringValue: "accepting" } },
        };
      },
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.payload.idempotent, false);
    assert.equal(commitAttempts, 2);
    assert.equal(callStatus, "accepting");

    // Second run sees status=accepting and rolls back read-only tx without issuing :commit
    const res2 = await runRestCallTransaction({
      projectId: "p",
      dbId: "(default)",
      token: "oauth_tok",
      callId: "call_tx_1",
      mutate: async (docJson) => {
        if (docJson.fields.status.stringValue === "accepting") {
          return { ok: true, statusCode: 200, payload: { idempotent: true } };
        }
        return { ok: false, statusCode: 409, payload: { error: "bad" } };
      },
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.payload.idempotent, true);
    assert.equal(commitAttempts, 2);
    assert.equal(rollbackCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("handleCallAccept & handleCallReject enforce JWT participant auth, connected protection, idempotency without duplicate pushes, and caller cancel semantics", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const certSelfSigned = crypto
    .createSign("RSA-SHA256")
    .update("dummy")
    .end();
  void certSelfSigned;
  // Use publicKey PEM directly — Node crypto.verify accepts SPKI public keys too!
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();

  const saPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const saPrivPem = saPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  process.env.FIREBASE_CLIENT_EMAIL = "test-sa@swapskill-abbe1.iam.gserviceaccount.com";
  process.env.FIREBASE_PRIVATE_KEY = saPrivPem;

  const signJwt = (uid: string) => {
    const now = Math.floor(Date.now() / 1000);
    const hdr = base64Url(JSON.stringify({ alg: "RS256", kid: "kid_test_1" }));
    const payload = base64Url(
      JSON.stringify({
        aud: "swapskill-abbe1",
        iss: "https://securetoken.google.com/swapskill-abbe1",
        sub: uid,
        iat: now - 10,
        exp: now + 3600,
      })
    );
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(`${hdr}.${payload}`);
    const sig = base64Url(signer.sign(privateKey));
    return `${hdr}.${payload}.${sig}`;
  };

  const callerToken = signJwt("caller_uid_1");
  const receiverToken = signJwt("receiver_uid_2");
  const intruderToken = signJwt("intruder_uid_9");

  let callState: Record<string, string> = {
    status: "ringing",
    callerId: "caller_uid_1",
    receiverId: "receiver_uid_2",
    sessionId: "sess_call_100",
  };
  const sentFcmPayloads: any[] = [];

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: any) => {
    const u = String(url);
    if (u.includes("securetoken@system.gserviceaccount.com")) {
      return new Response(JSON.stringify({ kid_test_1: pubPem }), {
        status: 200,
        headers: { "cache-control": "max-age=3600" },
      });
    }
    if (u === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "sa_access_token", expires_in: 3600 }), { status: 200 });
    }
    if (u.endsWith(":beginTransaction")) {
      return new Response(JSON.stringify({ transaction: "tx_mock" }), { status: 200 });
    }
    if (u.endsWith(":rollback")) {
      return new Response("{}", { status: 200 });
    }
    if (u.includes("/documents/calls/call_auth_1")) {
      return new Response(
        JSON.stringify({
          name: "projects/swapskill-abbe1/databases/(default)/documents/calls/call_auth_1",
          updateTime: "2026-01-01T00:00:00Z",
          fields: {
            status: { stringValue: callState.status },
            callerId: { stringValue: callState.callerId },
            receiverId: { stringValue: callState.receiverId },
            sessionId: { stringValue: callState.sessionId },
          },
        }),
        { status: 200 }
      );
    }
    if (u.endsWith(":commit")) {
      const body = JSON.parse(init.body);
      const fields = body.writes[0].update.fields;
      if (fields.status?.stringValue) {
        callState.status = fields.status.stringValue;
      }
      return new Response(JSON.stringify({ commitTime: "2026-01-01T00:00:01Z" }), { status: 200 });
    }
    if (u.includes("/blockedUsers/") || u.includes("/deletedUsers/")) {
      return new Response("{}", { status: 404 });
    }
    if (u.includes("/documents/users/")) {
      return new Response(
        JSON.stringify({ fields: { pushToken: { stringValue: "fcm_device_token_123456" } } }),
        { status: 200 }
      );
    }
    if (u.includes("fcm.googleapis.com/v1/")) {
      sentFcmPayloads.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ name: "msg_1" }), { status: 200 });
    }
    throw new Error(`Unexpected fetch in auth test: ${u}`);
  }) as any;

  try {
    // 1. Missing/invalid callId -> 400
    const badIdRes = createMockRes();
    await handleCallAccept(
      { method: "POST", headers: { authorization: `Bearer ${receiverToken}` }, body: { callId: "../bad" } },
      badIdRes
    );
    assert.equal(badIdRes.statusCode, 400);

    // 2. Non-participant -> 403
    const intruderRes = createMockRes();
    await handleCallAccept(
      { method: "POST", headers: { authorization: `Bearer ${intruderToken}` }, body: { callId: "call_auth_1" } },
      intruderRes
    );
    assert.equal(intruderRes.statusCode, 403);

    // 3. First receiver accept -> 200, non-idempotent, sends 1 FCM push
    const acc1 = createMockRes();
    await handleCallAccept(
      {
        method: "POST",
        headers: { authorization: `Bearer ${receiverToken}` },
        body: { callId: "call_auth_1", sessionId: "sess_call_100" },
      },
      acc1
    );
    assert.equal(acc1.statusCode, 200);
    assert.equal(acc1.body.status, "accepting");
    assert.equal(acc1.body.idempotent, false);
    assert.equal(sentFcmPayloads.length, 1);
    assert.equal(sentFcmPayloads[0].message.data.type, "call_accepted");

    // 4. Double answer -> 200 idempotent, NO duplicate FCM push
    const acc2 = createMockRes();
    await handleCallAccept(
      { method: "POST", headers: { authorization: `Bearer ${receiverToken}` }, body: { callId: "call_auth_1" } },
      acc2
    );
    assert.equal(acc2.statusCode, 200);
    assert.equal(acc2.body.idempotent, true);
    assert.equal(sentFcmPayloads.length, 1);

    // 5. Late reject when call is already connected -> 409 conflict
    callState.status = "connected";
    const rejConnected = createMockRes();
    await handleCallReject(
      { method: "POST", headers: { authorization: `Bearer ${receiverToken}` }, body: { callId: "call_auth_1" } },
      rejConnected
    );
    assert.equal(rejConnected.statusCode, 409);
    assert.equal(callState.status, "connected");

    // 6. Accept-versus-cancel race: once cancelled, accept returns 409 cancelled
    callState.status = "cancelled";
    const lateAccept = createMockRes();
    await handleCallAccept(
      { method: "POST", headers: { authorization: `Bearer ${receiverToken}` }, body: { callId: "call_auth_1" } },
      lateAccept
    );
    assert.equal(lateAccept.statusCode, 409);
    assert.equal(lateAccept.body.cancelled, true);

    // 7. Caller cancel maps to "cancelled" while receiver miss maps to "missed"
    callState.status = "ringing";
    const callerCancel = createMockRes();
    await handleCallReject(
      {
        method: "POST",
        headers: { authorization: `Bearer ${callerToken}` },
        body: { callId: "call_auth_1", reason: "Cancelled by caller" },
      },
      callerCancel
    );
    assert.equal(callerCancel.statusCode, 200);
    assert.equal(callerCancel.body.status, "cancelled");

    // Duplicate cancel is idempotent with no extra push
    const pushCountBeforeDupCancel = sentFcmPayloads.length;
    const dupCancel = createMockRes();
    await handleCallReject(
      { method: "POST", headers: { authorization: `Bearer ${callerToken}` }, body: { callId: "call_auth_1" } },
      dupCancel
    );
    assert.equal(dupCancel.statusCode, 200);
    assert.equal(dupCancel.body.idempotent, true);
    assert.equal(sentFcmPayloads.length, pushCountBeforeDupCancel);

    callState.status = "ringing";
    const missRes = createMockRes();
    await handleCallReject(
      {
        method: "POST",
        headers: { authorization: `Bearer ${receiverToken}` },
        body: { callId: "call_auth_1", action: "miss", reason: "No answer" },
      },
      missRes
    );
    assert.equal(missRes.statusCode, 200);
    assert.equal(missRes.body.status, "missed");
    assert.equal(sentFcmPayloads[sentFcmPayloads.length - 1].message.data.type, "call_missed");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("WebRTCService queues/flushes ICE candidates with composite keys, resets on restartIce, and stops screenStream synchronously on cleanup", async () => {
  const addedCandidates: any[] = [];
  let closed = false;
  let restartIceCalled = false;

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

  const fakePc: any = {
    signalingState: "have-local-offer",
    connectionState: "connecting",
    iceConnectionState: "checking",
    iceGatheringState: "gathering",
    remoteDescription: null,
    getSenders: () => [],
    getTransceivers: () => [],
    addTransceiver: () => ({}),
    removeTrack: () => {},
    restartIce: () => {
      restartIceCalled = true;
    },
    createOffer: async () => ({ type: "offer", sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n" }),
    setLocalDescription: async () => {},
    setRemoteDescription: async (desc: any) => {
      fakePc.remoteDescription = desc;
      fakePc.signalingState = "stable";
    },
    addIceCandidate: async (c: any) => {
      addedCandidates.push(c);
    },
    close: () => {
      closed = true;
      fakePc.signalingState = "closed";
    },
  };

  class MockMediaStream {
    private tracks: any[];
    constructor(tracks: any[] = []) {
      this.tracks = tracks;
    }
    getTracks() {
      return this.tracks;
    }
    getVideoTracks() {
      return this.tracks.filter((t) => t.kind === "video");
    }
    getAudioTracks() {
      return this.tracks.filter((t) => t.kind === "audio");
    }
    addTrack(t: any) {
      this.tracks.push(t);
    }
    removeTrack(t: any) {
      this.tracks = this.tracks.filter((x) => x !== t);
    }
  }

  const prevGlobals = {
    RTCPeerConnection: (globalThis as any).RTCPeerConnection,
    RTCSessionDescription: (globalThis as any).RTCSessionDescription,
    RTCIceCandidate: (globalThis as any).RTCIceCandidate,
    MediaStream: (globalThis as any).MediaStream,
  };

  (globalThis as any).RTCPeerConnection = function () {
    return fakePc;
  };
  (globalThis as any).RTCSessionDescription = MockRTCSessionDescription;
  (globalThis as any).RTCIceCandidate = MockRTCIceCandidate;
  (globalThis as any).MediaStream = MockMediaStream;

  try {
    const rtc = new WebRTCService();
    rtc.initPeerConnection(undefined, null, { enableVideo: true, isAnswerer: false });

    // Queue same candidate string for audio mLine=0 and video mLine=1 (must NOT collide), plus exact duplicate (must dedup)
    await rtc.addIceCandidate({ candidate: "candidate:1 1 udp 2122 10.0.0.1 5000 typ host", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "u1" });
    await rtc.addIceCandidate({ candidate: "candidate:1 1 udp 2122 10.0.0.1 5000 typ host", sdpMid: "1", sdpMLineIndex: 1, usernameFragment: "u1" });
    await rtc.addIceCandidate({ candidate: "candidate:1 1 udp 2122 10.0.0.1 5000 typ host", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "u1" });
    assert.equal(addedCandidates.length, 0);

    // Setting remote answer flushes the 2 unique queued candidates
    await rtc.setRemoteAnswer("v=0\r\n");
    assert.equal(addedCandidates.length, 2);

    // restartIce clears seenCandidates so post-restart candidate with same string can be added again
    const restartOffer = await rtc.restartIce();
    assert.equal(restartIceCalled, true);
    assert.ok(restartOffer?.sdp);
    await rtc.addIceCandidate({ candidate: "candidate:1 1 udp 2122 10.0.0.1 5000 typ host", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "u1" });
    assert.equal(addedCandidates.length, 3);

    // Simulate active screenShare stream and verify synchronous cleanup stops screen tracks and closes PC
    let screenTrackStopped = false;
    const screenTrack = {
      kind: "video",
      id: "scr_1",
      readyState: "live",
      onended: null as any,
      stop() {
        screenTrackStopped = true;
      },
    };
    (rtc as any).screenStream = new MockMediaStream([screenTrack]);

    rtc.cleanup();
    assert.equal(screenTrackStopped, true);
    assert.equal(closed, true);
    assert.equal(rtc.getScreenStream(), null);
  } finally {
    (globalThis as any).RTCPeerConnection = prevGlobals.RTCPeerConnection;
    (globalThis as any).RTCSessionDescription = prevGlobals.RTCSessionDescription;
    (globalThis as any).RTCIceCandidate = prevGlobals.RTCIceCandidate;
    (globalThis as any).MediaStream = prevGlobals.MediaStream;
  }
});

test("glare and busy presence continue protecting simultaneous dialing and active 3rd-party calls", () => {
  assert.equal(resolveMutualGlare("u_a", "u_b", false), "keep_outgoing");
  assert.equal(resolveMutualGlare("u_b", "u_a", false), "switch_to_incoming");
  assert.equal(resolveMutualGlare("u_a", "u_b", true), "busy");
  assert.equal(
    isPartnerPresenceBusy(
      { inCall: true, inCallUpdatedAt: Date.now(), inCallSessionId: "s_other", inCallPartnerUid: "u_c", inCallState: "active" },
      { sessionId: "s_mine", currentUserId: "u_a", callId: "c_mine" }
    ),
    true
  );
});

test("WebRTCService fires onRenegotiationNeeded and builds createRenegotiationOffer when video resolves after initial SDP", async () => {
  let renegotiations = 0;
  let iceRestartCalls = 0;

  class MockRTCSessionDescription {
    type: RTCSdpType;
    sdp: string;
    constructor(init: RTCSessionDescriptionInit) {
      this.type = init.type!;
      this.sdp = init.sdp || "";
    }
  }
  class MockMediaStream {
    private tracks: any[];
    constructor(tracks: any[] = []) {
      this.tracks = tracks;
    }
    getTracks() { return this.tracks; }
    getVideoTracks() { return this.tracks.filter((t) => t.kind === "video"); }
    getAudioTracks() { return this.tracks.filter((t) => t.kind === "audio"); }
    addTrack(t: any) { this.tracks.push(t); }
    removeTrack(t: any) { this.tracks = this.tracks.filter((x) => x !== t); }
  }

  const senders: any[] = [
    {
      track: null,
      replaceTrack: async (t: any) => {
        senders[0].track = t;
      },
      getParameters: () => ({ encodings: [{}] }),
      setParameters: async () => {},
    },
    {
      track: null,
      replaceTrack: async (t: any) => {
        senders[1].track = t;
      },
      getParameters: () => ({ encodings: [{}] }),
      setParameters: async () => {},
    },
  ];
  const transceivers: any[] = [
    { mid: "0", direction: "sendrecv", currentDirection: "recvonly", receiver: { track: { kind: "audio" } }, sender: senders[0] },
    { mid: "1", direction: "sendrecv", currentDirection: "recvonly", receiver: { track: { kind: "video" } }, sender: senders[1] },
  ];

  const fakePc: any = {
    signalingState: "stable",
    connectionState: "connected",
    iceConnectionState: "connected",
    iceGatheringState: "complete",
    localDescription: null,
    remoteDescription: null,
    getSenders: () => senders,
    getTransceivers: () => transceivers,
    addTransceiver: () => ({}),
    removeTrack: () => {},
    restartIce: () => { iceRestartCalls++; },
    createOffer: async () => ({ type: "offer", sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendrecv\r\n" }),
    setLocalDescription: async (desc: any) => { fakePc.localDescription = desc; },
    setRemoteDescription: async () => {},
    close: () => { fakePc.signalingState = "closed"; },
  };

  const prevGlobals = {
    RTCPeerConnection: (globalThis as any).RTCPeerConnection,
    RTCSessionDescription: (globalThis as any).RTCSessionDescription,
    MediaStream: (globalThis as any).MediaStream,
  };
  (globalThis as any).RTCPeerConnection = function () { return fakePc; };
  (globalThis as any).RTCSessionDescription = MockRTCSessionDescription;
  (globalThis as any).MediaStream = MockMediaStream;

  try {
    const rtc = new WebRTCService({
      onRenegotiationNeeded: () => {
        renegotiations++;
      },
    });
    rtc.initPeerConnection(undefined, null, { enableVideo: true, isAnswerer: false });

    // Initial offer happens while localStream is null (simulating cold-start fallback)
    await rtc.createOffer();
    assert.equal(renegotiations, 0);

    // Camera/mic stream resolves late -> attachLocalStream MUST fire onRenegotiationNeeded
    const lateStream = new MockMediaStream([
      { kind: "audio", id: "aud_1", readyState: "live", stop() {} },
      { kind: "video", id: "vid_1", readyState: "live", stop() {} },
    ]);
    rtc.attachLocalStream(lateStream as unknown as MediaStream);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(renegotiations, 1);

    const reOffer = await rtc.createRenegotiationOffer();
    assert.ok(reOffer?.sdp?.includes("a=sendrecv"));
    assert.equal(iceRestartCalls, 0);
  } finally {
    (globalThis as any).RTCPeerConnection = prevGlobals.RTCPeerConnection;
    (globalThis as any).RTCSessionDescription = prevGlobals.RTCSessionDescription;
    (globalThis as any).MediaStream = prevGlobals.MediaStream;
  }
});

test("handleSendPush stamps authoritative server UTC timestamp on incoming_call pushes and IncomingCallManager keeps heads-up alerts non-silent", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const saPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.FIREBASE_CLIENT_EMAIL = "test-sa@swapskill-abbe1.iam.gserviceaccount.com";
  process.env.FIREBASE_PRIVATE_KEY = saPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  const nowSec = Math.floor(Date.now() / 1000);
  const hdr = base64Url(JSON.stringify({ alg: "RS256", kid: "kid_push_1" }));
  const payload = base64Url(
    JSON.stringify({
      aud: "swapskill-abbe1",
      iss: "https://securetoken.google.com/swapskill-abbe1",
      sub: "caller_push_1",
      iat: nowSec - 5,
      exp: nowSec + 3600,
    })
  );
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${hdr}.${payload}`);
  const callerJwt = `${hdr}.${payload}.${base64Url(signer.sign(privateKey))}`;

  const sentPayloads: any[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: any) => {
    const u = String(url);
    if (u.includes("securetoken@system.gserviceaccount.com")) {
      return new Response(JSON.stringify({ kid_push_1: pubPem }), {
        status: 200,
        headers: { "cache-control": "max-age=3600" },
      });
    }
    if (u === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "sa_tok", expires_in: 3600 }), { status: 200 });
    }
    if (u.includes("/documents/conversations/caller_push_1_receiver_push_2")) {
      return new Response(
        JSON.stringify({
          fields: {
            requestStatus: { stringValue: "accepted" },
            isRequest: { booleanValue: false },
          },
        }),
        { status: 200 }
      );
    }
    if (u.includes("/blockedUsers/") || u.includes("/deletedUsers/") || u.includes("/documents/chats/")) {
      return new Response(JSON.stringify({ error: { code: 404, status: "NOT_FOUND" } }), { status: 404 });
    }
    if (u.includes("/documents/calls/call_push_1")) {
      return new Response(
        JSON.stringify({
          fields: {
            callerId: { stringValue: "caller_push_1" },
            receiverId: { stringValue: "receiver_push_2" },
            status: { stringValue: "calling" },
          },
        }),
        { status: 200 }
      );
    }
    if (u.includes("/documents/users/receiver_push_2/security/tokens")) {
      return new Response(JSON.stringify({ fields: {} }), { status: 200 });
    }
    if (u.includes("/documents/users/receiver_push_2")) {
      return new Response(
        JSON.stringify({ fields: { pushToken: { stringValue: "fcm_tok_receiver_123456" } } }),
        { status: 200 }
      );
    }
    if (u.includes("fcm.googleapis.com/v1/")) {
      sentPayloads.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ name: "msg_push_1" }), { status: 200 });
    }
    throw new Error(`Unexpected fetch in handleSendPush test: ${u}`);
  }) as any;

  try {
    const skewedPast = Date.now() - 120_000;
    const beforeMs = Date.now();
    const res = createMockRes();
    await handleSendPush(
      {
        method: "POST",
        headers: { authorization: `Bearer ${callerJwt}` },
        body: {
          recipientUserId: "receiver_push_2",
          title: "Incoming SwapSkill Call",
          body: "Caller is calling",
          channelId: "swapskill_calls",
          data: {
            type: "incoming_call",
            callId: "call_push_1",
            callerId: "caller_push_1",
            receiverId: "receiver_push_2",
            timestamp: String(skewedPast),
          },
        },
      },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.sent, true);
    assert.equal(sentPayloads.length, 1);
    const stampedTs = Number(sentPayloads[0].message.data.timestamp);
    assert.ok(stampedTs >= beforeMs - 5 && stampedTs <= Date.now() + 50);

    // Ensure IncomingCallManager.java keeps heads-up alerts enabled (never .setSilent(true))
    const javaPath = path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/IncomingCallManager.java");
    const javaSrc = fs.readFileSync(javaPath, "utf8");
    assert.equal(javaSrc.includes(".setSilent(true)"), false);
    assert.equal(javaSrc.includes(".setSilent(false)"), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("handleSendPush and server.ts prune unregistered tokens from pushToken, fcmTokens, and userTokenCache across candidate databases", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const saPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.FIREBASE_CLIENT_EMAIL = "test-sa@swapskill-abbe1.iam.gserviceaccount.com";
  process.env.FIREBASE_PRIVATE_KEY = saPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  const nowSec = Math.floor(Date.now() / 1000);
  const hdr = base64Url(JSON.stringify({ alg: "RS256", kid: "kid_prune_1" }));
  const payload = base64Url(
    JSON.stringify({
      aud: "swapskill-abbe1",
      iss: "https://securetoken.google.com/swapskill-abbe1",
      sub: "caller_prune_1",
      iat: nowSec - 5,
      exp: nowSec + 3600,
    })
  );
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${hdr}.${payload}`);
  const callerJwt = `${hdr}.${payload}.${base64Url(signer.sign(privateKey))}`;

  const deadTok = "dead_fcm_token_00001";
  const liveTok = "live_fcm_token_00002";
  const patchCalls: Array<{ url: string; body: any }> = [];

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: any) => {
    const u = String(url);
    const method = String(init?.method || "GET").toUpperCase();
    if (u.includes("securetoken@system.gserviceaccount.com")) {
      return new Response(JSON.stringify({ kid_prune_1: pubPem }), {
        status: 200,
        headers: { "cache-control": "max-age=3600" },
      });
    }
    if (u === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "sa_tok", expires_in: 3600 }), { status: 200 });
    }
    // Use the canonical Standard (default) database only (no fallback to deprecated Enterprise DB)
    const namedDbPrefix = "/databases/(default)/";
    if (u.includes("/databases/ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238/")) {
      throw new Error(`Unexpected query to deprecated Enterprise database: ${u}`);
    }
    if (u.includes(`${namedDbPrefix}documents/conversations/caller_prune_1_receiver_prune_2`)) {
      return new Response(
        JSON.stringify({
          fields: {
            requestStatus: { stringValue: "accepted" },
            isRequest: { booleanValue: false },
          },
        }),
        { status: 200 }
      );
    }
    if (u.includes("/blockedUsers/") || u.includes("/deletedUsers/") || u.includes(`${namedDbPrefix}documents/chats/`)) {
      return new Response(JSON.stringify({ error: { code: 404, status: "NOT_FOUND" } }), { status: 404 });
    }
    if (u.includes(`${namedDbPrefix}documents/calls/call_prune_1`)) {
      return new Response(
        JSON.stringify({
          fields: {
            callerId: { stringValue: "caller_prune_1" },
            receiverId: { stringValue: "receiver_prune_2" },
            status: { stringValue: "calling" },
          },
        }),
        { status: 200 }
      );
    }
    if (u.includes(`${namedDbPrefix}documents/users/receiver_prune_2/security/tokens`)) {
      if (method === "PATCH") {
        patchCalls.push({ url: u, body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ fields: {} }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          fields: {
            pushToken: { stringValue: deadTok },
            fcmTokens: {
              arrayValue: {
                values: [{ stringValue: deadTok }, { stringValue: liveTok }],
              },
            },
          },
        }),
        { status: 200 }
      );
    }
    if (u.includes(`${namedDbPrefix}documents/users/receiver_prune_2`)) {
      return new Response(JSON.stringify({ error: { code: 404, status: "NOT_FOUND" } }), { status: 404 });
    }
    if (u.includes("fcm.googleapis.com/v1/")) {
      const parsed = JSON.parse(init.body);
      if (parsed.message?.token === deadTok) {
        return new Response(
          JSON.stringify({
            error: {
              code: 404,
              message: "Requested entity was not found.",
              status: "NOT_FOUND",
              details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED" }],
            },
          }),
          { status: 404 }
        );
      }
      return new Response(JSON.stringify({ name: "msg_live_ok" }), { status: 200 });
    }
    throw new Error(`Unexpected fetch in prune test: ${method} ${u}`);
  }) as any;

  try {
    const res = createMockRes();
    await handleSendPush(
      {
        method: "POST",
        headers: { authorization: `Bearer ${callerJwt}` },
        body: {
          recipientUserId: "receiver_prune_2",
          title: "Incoming SwapSkill Call",
          body: "Caller is calling",
          channelId: "swapskill_calls",
          data: {
            type: "incoming_call",
            callId: "call_prune_1",
            callerId: "caller_prune_1",
            receiverId: "receiver_prune_2",
          },
        },
      },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.sent, true);
    assert.equal(res.body.successCount, 1);
    assert.equal(res.body.failureCount, 1);
    assert.equal(patchCalls.length, 1);
    assert.ok(patchCalls[0].url.includes("/databases/(default)/documents/users/receiver_prune_2/security/tokens"));
    assert.deepEqual(patchCalls[0].body.fields.fcmTokens.arrayValue.values, [{ stringValue: liveTok }]);
    assert.equal(patchCalls[0].body.fields.pushToken.stringValue, liveTok);

    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), "server.ts"), "utf8");
    assert.equal(serverSrc.includes("async function pruneStaleFcmTokens"), true);
    assert.equal(serverSrc.includes("mem.delete(bad)"), true);
    assert.equal(serverSrc.includes("isFirestoreNotFoundError(err)"), true);
    assert.equal(serverSrc.includes("!isCallCancellation && data?.hasClientNotif !== \"true\""), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Android lock-screen flags are restricted to incoming call launches and restored safely on call end/decline/cancel/miss", async () => {
  const { mobileForegroundService } = await import("../src/services/mobile/foregroundService");
  // On non-Android / web environments restoreLockScreenAfterCall safely resolves to false without throwing
  assert.equal(await mobileForegroundService.restoreLockScreenAfterCall(), false);

  const mainActivitySrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/MainActivity.java"),
    "utf8"
  );
  const pluginSrc = fs.readFileSync(
    path.resolve(process.cwd(), "android/app/src/main/java/com/swapskill/app/CallForegroundPlugin.java"),
    "utf8"
  );
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), "src/App.tsx"), "utf8");
  const sessionSvcSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/services/activeCallSessionService.ts"),
    "utf8"
  );

  // 1. MainActivity restricts show-over-lock-screen flags to incoming call launch intents only (never outgoing calls or normal launches)
  assert.equal(mainActivitySrc.includes("isIncomingCallLaunchIntent(Intent intent)"), true);
  assert.equal(mainActivitySrc.includes("applyLockScreenFlags(callActive)"), false);
  assert.equal(mainActivitySrc.includes("return CallForegroundService.isCallActive;"), false);

  // 2. MainActivity & CallForegroundPlugin implement restoreLockScreenAfterCall, clearing all 4 window flags + API 27+ setters and checking isKeyguardLocked()
  assert.equal(mainActivitySrc.includes("restoreLockScreenAfterCall()"), true);
  assert.equal(mainActivitySrc.includes("setShowWhenLocked(enableForCall)"), true);
  assert.equal(mainActivitySrc.includes("setTurnScreenOn(enableForCall)"), true);
  assert.equal(mainActivitySrc.includes("FLAG_SHOW_WHEN_LOCKED"), true);
  assert.equal(mainActivitySrc.includes("FLAG_TURN_SCREEN_ON"), true);
  assert.equal(mainActivitySrc.includes("FLAG_KEEP_SCREEN_ON"), true);
  assert.equal(mainActivitySrc.includes("FLAG_DISMISS_KEYGUARD"), true);
  assert.equal(mainActivitySrc.includes("km.isKeyguardLocked()"), true);
  assert.equal(mainActivitySrc.includes("moveTaskToBack(true)"), true);

  assert.equal(pluginSrc.includes("import android.view.WindowManager;"), true);
  assert.equal(pluginSrc.includes("public void restoreLockScreenAfterCall(PluginCall call)"), true);

  // 3. JS call-end, decline, caller-cancelled, and notification hangup paths invoke lock-screen restoration
  assert.ok((appSrc.match(/restoreAndroidLockScreenAfterCall\(\)/g) || []).length >= 12);
  assert.equal(sessionSvcSrc.includes("restoreLockScreenAfterCall()"), true);
});

