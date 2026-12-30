import crypto from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { SESSION_REWARD_CONFIG, advanceOverlapState } from "../server/sessionHandlers.js";
import { handleSessionCompleteReward, handleSubmitReviewReward } from "../server/rewardsService.js";
import { handleCallAccept, handleCallReject } from "../server/callsHandlers.js";
import { handleSendPush } from "../server/notificationsHandlers.js";
import { handleChatSendReply } from "../server/chatHandlers.js";
import {
  anonymizeSharedConversationsForDeletedUser,
  cleanupUserFirestoreData,
  extractFirebaseStorageObjectPath,
  handleAccountActionRequest,
} from "../server/accountHandlers.js";
import { DEFAULT_PROJECT_ID } from "../server/securityUtils.js";

const { publicKey: TEST_PUBLIC_PEM, privateKey: TEST_PRIVATE_PEM } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

function b64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function createSignedFirebaseJwt(claims: { sub: string; auth_time?: number; email?: string }) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-phase1-kid", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({
      aud: DEFAULT_PROJECT_ID,
      iss: `https://securetoken.google.com/${DEFAULT_PROJECT_ID}`,
      iat: nowSec - 10,
      exp: nowSec + 3600,
      sub: claims.sub,
      ...(typeof claims.auth_time === "number" ? { auth_time: claims.auth_time } : {}),
      ...(claims.email ? { email: claims.email, email_verified: true } : {}),
    })
  );
  const signingInput = `${header}.${payload}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const sig = b64url(signer.sign(TEST_PRIVATE_PEM));
  return `${signingInput}.${sig}`;
}

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: any = null;
  return {
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    getHeader(k: string) {
      return headers[k.toLowerCase()];
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: any) {
      body = payload;
      return this;
    },
    end() {
      return this;
    },
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

class InMemoryDocRef {
  path: string;
  id: string;
  parent: InMemoryCollectionRef;
  private store: Map<string, any>;

  constructor(store: Map<string, any>, collPath: string, id: string, parent: InMemoryCollectionRef) {
    this.store = store;
    this.id = id;
    this.path = `${collPath}/${id}`;
    this.parent = parent;
  }

  collection(subName: string) {
    return new InMemoryCollectionRef(this.store, `${this.path}/${subName}`);
  }

  async get() {
    const data = this.store.get(this.path);
    return {
      id: this.id,
      exists: data !== undefined,
      ref: this,
      data: () => (data === undefined ? undefined : { ...data }),
    };
  }

  async set(data: Record<string, any>, options?: { merge?: boolean }) {
    if (options?.merge && this.store.has(this.path)) {
      this.store.set(this.path, { ...this.store.get(this.path), ...data });
    } else {
      this.store.set(this.path, { ...data });
    }
  }

  async update(data: Record<string, any>) {
    const existing = this.store.get(this.path);
    if (!existing) throw new Error(`Doc does not exist: ${this.path}`);
    const merged: Record<string, any> = { ...existing };
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === "object" && v.constructor?.name === "ArrayUnionTransform" && Array.isArray((v as any).elements)) {
        const cur = Array.isArray(merged[k]) ? [...merged[k]] : [];
        for (const el of (v as any).elements) {
          if (!cur.includes(el)) cur.push(el);
        }
        merged[k] = cur;
      } else if (v && typeof v === "object" && v.constructor?.name === "DeleteTransform") {
        delete merged[k];
      } else if (k.includes(".")) {
        const [topKey, subKey] = k.split(".");
        const nested = merged[topKey] && typeof merged[topKey] === "object" ? { ...merged[topKey] } : {};
        nested[subKey] = v;
        merged[topKey] = nested;
      } else {
        merged[k] = v;
      }
    }
    this.store.set(this.path, merged);
  }

  async delete() {
    this.store.delete(this.path);
  }
}

class InMemoryCollectionRef {
  path: string;
  private store: Map<string, any>;
  private filters: Array<{ field: string; op: string; value: any }> = [];
  private limitCount: number | null = null;

  constructor(
    store: Map<string, any>,
    collPath: string,
    filters: Array<{ field: string; op: string; value: any }> = [],
    limitCount: number | null = null
  ) {
    this.store = store;
    this.path = collPath;
    this.filters = filters;
    this.limitCount = limitCount;
  }

  doc(id?: string) {
    const docId = id || `auto_${Math.random().toString(36).slice(2, 10)}`;
    return new InMemoryDocRef(this.store, this.path, docId, this);
  }

  where(field: string, op: string, value: any) {
    return new InMemoryCollectionRef(
      this.store,
      this.path,
      [...this.filters, { field, op, value }],
      this.limitCount
    );
  }

  limit(n: number) {
    return new InMemoryCollectionRef(this.store, this.path, this.filters, n);
  }

  async add(data: Record<string, any>) {
    const ref = this.doc();
    await ref.set(data);
    return ref;
  }

  async get() {
    const prefix = `${this.path}/`;
    const docs: any[] = [];
    for (const [docPath, rawData] of this.store.entries()) {
      if (!docPath.startsWith(prefix)) continue;
      const remainder = docPath.slice(prefix.length);
      if (remainder.includes("/")) continue;
      let match = true;
      for (const f of this.filters) {
        const val = rawData?.[f.field];
        if (f.op === "==" && val !== f.value) match = false;
        if (f.op === "array-contains" && (!Array.isArray(val) || !val.includes(f.value))) match = false;
      }
      if (!match) continue;
      const ref = new InMemoryDocRef(this.store, this.path, remainder, this);
      docs.push({
        id: remainder,
        exists: true,
        ref,
        data: () => ({ ...rawData }),
      });
      if (typeof this.limitCount === "number" && docs.length >= this.limitCount) {
        break;
      }
    }
    return {
      empty: docs.length === 0,
      size: docs.length,
      docs,
      forEach: (cb: (d: any) => void) => docs.forEach(cb),
    };
  }
}

function createInMemoryFirestore(seed: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, any>();
  for (const [k, v] of Object.entries(seed)) {
    store.set(k, { ...v });
  }
  const db: any = {
    _store: store,
    collection(collPath: string) {
      return new InMemoryCollectionRef(store, collPath);
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const tx = {
        get: async (target: any) => target.get(),
        set: (ref: InMemoryDocRef, data: any, opts?: any) => ref.set(data, opts),
        update: (ref: InMemoryDocRef, data: any) => ref.update(data),
        delete: (ref: InMemoryDocRef) => ref.delete(),
      };
      return fn(tx);
    },
    async recursiveDelete(docRef: InMemoryDocRef) {
      const prefix = `${docRef.path}/`;
      for (const key of [...store.keys()]) {
        if (key === docRef.path || key.startsWith(prefix)) {
          store.delete(key);
        }
      }
    },
  };
  return db;
}

const savedFetch = globalThis.fetch;

async function withMockedNetwork<T>(
  mockFetch: (url: string, init?: RequestInit) => Promise<Response>,
  fn: () => Promise<T>
): Promise<T> {
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input?.url || "");
    if (url.includes("securetoken@system.gserviceaccount.com")) {
      return new Response(JSON.stringify({ "test-phase1-kid": TEST_PUBLIC_PEM }), {
        status: 200,
        headers: { "cache-control": "max-age=3600", "content-type": "application/json" },
      });
    }
    if (url.includes("oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({ access_token: "mock-oauth-token", expires_in: 3600 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return mockFetch(url, init);
  }) as any;
  try {
    return await fn();
  } finally {
    globalThis.fetch = savedFetch;
  }
}

test("1. Strict Live Dual Check-In overlap accrues only concurrent heartbeats, stops on stale >45s or leave, and rejects now-max formula", () => {
  assert.equal(SESSION_REWARD_CONFIG.MIN_OVERLAP_SECONDS, 300);
  assert.equal(SESSION_REWARD_CONFIG.HEARTBEAT_INTERVAL_SECONDS, 30);
  assert.equal(SESSION_REWARD_CONFIG.HEARTBEAT_STALE_SECONDS, 45);

  const t0 = 1_700_000_000_000;
  let res = advanceOverlapState({
    currentState: undefined,
    participantA: "teacher_1",
    participantB: "learner_1",
    actingUid: "teacher_1",
    event: "join",
    nowMs: t0,
  });
  assert.equal(res.verifiedOverlapSeconds, 0);

  res = advanceOverlapState({
    currentState: res.serverPresence,
    participantA: "teacher_1",
    participantB: "learner_1",
    actingUid: "learner_1",
    event: "join",
    nowMs: t0 + 10_000,
  });
  assert.equal(res.verifiedOverlapSeconds, 0);

  res = advanceOverlapState({
    currentState: res.serverPresence,
    participantA: "teacher_1",
    participantB: "learner_1",
    actingUid: "teacher_1",
    event: "heartbeat",
    nowMs: t0 + 40_000,
  });
  res = advanceOverlapState({
    currentState: res.serverPresence,
    participantA: "teacher_1",
    participantB: "learner_1",
    actingUid: "learner_1",
    event: "heartbeat",
    nowMs: t0 + 40_000,
  });
  assert.equal(res.verifiedOverlapSeconds, 30);

  // Missed heartbeats for 300s must NOT accrue 300s (caps at stale threshold)
  const staleRes = advanceOverlapState({
    currentState: res.serverPresence,
    participantA: "teacher_1",
    participantB: "learner_1",
    actingUid: "teacher_1",
    event: "finalize",
    nowMs: t0 + 340_000,
  });
  assert.ok(staleRes.verifiedOverlapSeconds < 80, `Expected <80s after missed heartbeats, got ${staleRes.verifiedOverlapSeconds}`);

  const afterLeave = advanceOverlapState({
    currentState: res.serverPresence,
    participantA: "teacher_1",
    participantB: "learner_1",
    actingUid: "learner_1",
    event: "leave",
    nowMs: t0 + 50_000,
  });
  const laterTeacherHb = advanceOverlapState({
    currentState: afterLeave.serverPresence,
    participantA: "teacher_1",
    participantB: "learner_1",
    actingUid: "teacher_1",
    event: "heartbeat",
    nowMs: t0 + 110_000,
  });
  assert.equal(laterTeacherHb.verifiedOverlapSeconds, afterLeave.verifiedOverlapSeconds);
});

test("2. Rewards reject self-created sessions, ignore client duration, allow Mark Completed without rewards, and cap pair to 1/day", async () => {
  await withMockedNetwork(
    async () => new Response(JSON.stringify({}), { status: 404 }),
    async () => {
      const nowMs = Date.now();
      const db = createInMemoryFirestore({
        "users/t1": { uid: "t1", points: 0, sessionsCount: 0, swapsCompleted: 0 },
        "users/l1": { uid: "l1", points: 0 },
        "sessions/s_self": {
          teacherId: "t1",
          learnerId: "l1",
          createdBy: "t1",
          acceptedBy: "t1",
          status: "accepted",
          verifiedOverlapSeconds: 360,
          serverPresence: {
            users: {
              t1: { active: true, joinedAtMs: nowMs - 360_000, lastHeartbeatMs: nowMs },
              l1: { active: true, joinedAtMs: nowMs - 360_000, lastHeartbeatMs: nowMs },
            },
            lastTickMs: nowMs,
            verifiedOverlapMs: 360_000,
            verifiedOverlapSeconds: 360,
          },
        },
        "sessions/s_mark_completed": {
          teacherId: "t1",
          learnerId: "l1",
          createdBy: "l1",
          acceptedBy: "t1",
          status: "accepted",
          verifiedOverlapSeconds: 20,
          serverPresence: {
            users: {
              t1: { active: true, joinedAtMs: nowMs - 20_000, lastHeartbeatMs: nowMs },
              l1: { active: true, joinedAtMs: nowMs - 20_000, lastHeartbeatMs: nowMs },
            },
            lastTickMs: nowMs,
            verifiedOverlapMs: 20_000,
            verifiedOverlapSeconds: 20,
          },
        },
        "sessions/s_good_1": {
          teacherId: "t1",
          learnerId: "l1",
          createdBy: "l1",
          acceptedBy: "t1",
          status: "accepted",
          verifiedOverlapSeconds: 320,
          serverPresence: {
            users: {
              t1: { active: true, joinedAtMs: nowMs - 320_000, lastHeartbeatMs: nowMs },
              l1: { active: true, joinedAtMs: nowMs - 320_000, lastHeartbeatMs: nowMs },
            },
            lastTickMs: nowMs,
            verifiedOverlapMs: 320_000,
            verifiedOverlapSeconds: 320,
          },
        },
        "sessions/s_good_2": {
          teacherId: "t1",
          learnerId: "l1",
          createdBy: "l1",
          acceptedBy: "t1",
          status: "accepted",
          verifiedOverlapSeconds: 350,
          serverPresence: {
            users: {
              t1: { active: true, joinedAtMs: nowMs - 350_000, lastHeartbeatMs: nowMs },
              l1: { active: true, joinedAtMs: nowMs - 350_000, lastHeartbeatMs: nowMs },
            },
            lastTickMs: nowMs,
            verifiedOverlapMs: 350_000,
            verifiedOverlapSeconds: 350,
          },
        },
      });

      const tok = createSignedFirebaseJwt({ sub: "t1", auth_time: Math.floor(nowMs / 1000) });

      const rSelf = createMockRes();
      await handleSessionCompleteReward(
        { method: "POST", headers: { authorization: `Bearer ${tok}` }, body: { sessionId: "s_self" } },
        rSelf,
        db
      );
      assert.equal(rSelf.getStatus(), 200);
      assert.equal(rSelf.getBody().rewarded, false);
      assert.equal(rSelf.getBody().completionVerified, false);

      const rMark = createMockRes();
      await handleSessionCompleteReward(
        {
          method: "POST",
          headers: { authorization: `Bearer ${tok}` },
          body: { sessionId: "s_mark_completed", actualDurationSeconds: 99999 },
        },
        rMark,
        db
      );
      assert.equal(rMark.getStatus(), 200);
      assert.equal(rMark.getBody().rewarded, false);
      assert.equal(rMark.getBody().completionVerified, false);

      const rGood1 = createMockRes();
      await handleSessionCompleteReward(
        { method: "POST", headers: { authorization: `Bearer ${tok}` }, body: { sessionId: "s_good_1" } },
        rGood1,
        db
      );
      assert.equal(rGood1.getStatus(), 200);
      assert.equal(rGood1.getBody().rewarded, true);
      assert.equal(rGood1.getBody().completionVerified, true);
      assert.equal(rGood1.getBody().teacherPointsAdded, 50);

      const rRepeat = createMockRes();
      await handleSessionCompleteReward(
        { method: "POST", headers: { authorization: `Bearer ${tok}` }, body: { sessionId: "s_good_1" } },
        rRepeat,
        db
      );
      assert.equal(rRepeat.getBody().alreadyAwarded, true);
      assert.equal(rRepeat.getBody().teacherPointsAdded, 0);

      const rGood2 = createMockRes();
      await handleSessionCompleteReward(
        { method: "POST", headers: { authorization: `Bearer ${tok}` }, body: { sessionId: "s_good_2" } },
        rGood2,
        db
      );
      assert.equal(rGood2.getStatus(), 200);
      assert.equal(rGood2.getBody().rewarded, false);
      assert.equal(rGood2.getBody().reason, "DAILY_PAIR_LIMIT_REACHED");
    }
  );
});

test("3. Reviews reject unverified completed sessions, enforce 1 review/session, and exclude unverified reviews from ratings", async () => {
  await withMockedNetwork(
    async () => new Response(JSON.stringify({}), { status: 404 }),
    async () => {
      const db = createInMemoryFirestore({
        "users/t1": { uid: "t1", points: 50, rating: 0, reviewCount: 0 },
        "users/l1": { uid: "l1", points: 20 },
        "sessions/s_unverified": {
          teacherId: "t1",
          learnerId: "l1",
          status: "Completed",
          completionVerified: false,
          completionRewardsAwarded: false,
        },
        "sessions/s_verified": {
          teacherId: "t1",
          learnerId: "l1",
          status: "Completed",
          completionVerified: true,
          completionRewardsAwarded: true,
        },
        "rewardLedger/session_complete_s_verified": { sessionId: "s_verified" },
        "reviews/legacy_unverified": {
          sessionId: "s_unverified",
          reviewerId: "fake_uid",
          revieweeId: "t1",
          rating: 1,
          verified: false,
        },
      });

      const tokL1 = createSignedFirebaseJwt({ sub: "l1", auth_time: Math.floor(Date.now() / 1000) });

      const rUnv = createMockRes();
      await handleSubmitReviewReward(
        {
          method: "POST",
          headers: { authorization: `Bearer ${tokL1}` },
          body: { sessionId: "s_unverified", rating: 5, comment: "Nice" },
        },
        rUnv,
        db
      );
      assert.equal(rUnv.getStatus(), 403);

      const rVer = createMockRes();
      await handleSubmitReviewReward(
        {
          method: "POST",
          headers: { authorization: `Bearer ${tokL1}` },
          body: { sessionId: "s_verified", rating: 5, comment: "Awesome session!" },
        },
        rVer,
        db
      );
      assert.equal(rVer.getStatus(), 200);
      assert.equal(rVer.getBody().ok, true);
      const t1After = await db.collection("users").doc("t1").get();
      assert.equal(t1After.data().rating, 5);
      assert.equal(t1After.data().reviewCount, 1);

      const rDup = createMockRes();
      await handleSubmitReviewReward(
        {
          method: "POST",
          headers: { authorization: `Bearer ${tokL1}` },
          body: { sessionId: "s_verified", rating: 1, comment: "Second attempt" },
        },
        rDup,
        db
      );
      assert.equal(rDup.getStatus(), 409);
      assert.equal(rDup.getBody().code, "ALREADY_REVIEWED");
      assert.equal((await db.collection("users").doc("t1").get()).data().rating, 5);
    }
  );
});

test("4. Calls, push notifications (incl. call_cancelled), and chat send-reply enforce blockedUsers and deletedUsers with 403 before mutating", async () => {
  let mutatedOrPushed = false;
  const savedEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const savedKey = process.env.FIREBASE_PRIVATE_KEY;
  process.env.FIREBASE_CLIENT_EMAIL = "test@demo-project.iam.gserviceaccount.com";
  process.env.FIREBASE_PRIVATE_KEY = TEST_PRIVATE_PEM;

  try {
    await withMockedNetwork(
      async (url) => {
        if (url.includes("fcm.googleapis.com") || url.includes(":commit")) {
          mutatedOrPushed = true;
          return new Response(JSON.stringify({}), { status: 200 });
        }
        if (url.includes("/documents/deletedUsers/deleted_u")) {
          return new Response(JSON.stringify({ name: "deleted_u", fields: {} }), { status: 200 });
        }
        if (url.includes("/users/caller_u/blockedUsers/blocked_u")) {
          return new Response(JSON.stringify({ name: "blocked_u", fields: {} }), { status: 200 });
        }
        if (url.includes("/documents/calls/call_deleted")) {
          return new Response(
            JSON.stringify({
              name: "call_deleted",
              fields: {
                callerId: { stringValue: "deleted_u" },
                receiverId: { stringValue: "caller_u" },
                status: { stringValue: "ringing" },
              },
            }),
            { status: 200 }
          );
        }
        if (url.includes("/documents/calls/call_blocked")) {
          return new Response(
            JSON.stringify({
              name: "call_blocked",
              fields: {
                callerId: { stringValue: "blocked_u" },
                receiverId: { stringValue: "caller_u" },
                status: { stringValue: "ringing" },
              },
            }),
            { status: 200 }
          );
        }
        if (url.includes("/documents/conversations/caller_u_deleted_u")) {
          return new Response(
            JSON.stringify({
              name: "caller_u_deleted_u",
              fields: {
                participantIds: {
                  arrayValue: { values: [{ stringValue: "caller_u" }, { stringValue: "deleted_u" }] },
                },
                requestStatus: { stringValue: "accepted" },
              },
            }),
            { status: 200 }
          );
        }
        if (url.includes(":beginTransaction")) {
          return new Response(JSON.stringify({ transaction: "tx-1" }), { status: 200 });
        }
        if (url.includes(":rollback")) {
          return new Response(JSON.stringify({}), { status: 200 });
        }
        return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
      },
      async () => {
        const tok = createSignedFirebaseJwt({ sub: "caller_u", auth_time: Math.floor(Date.now() / 1000) });

        const rCallAccDel = createMockRes();
        await handleCallAccept(
          { method: "POST", headers: { authorization: `Bearer ${tok}` }, body: { callId: "call_deleted" } },
          rCallAccDel
        );
        assert.equal(rCallAccDel.getStatus(), 403);
        assert.equal(mutatedOrPushed, false);

        const rCallRejBlocked = createMockRes();
        await handleCallReject(
          { method: "POST", headers: { authorization: `Bearer ${tok}` }, body: { callId: "call_blocked" } },
          rCallRejBlocked
        );
        assert.equal(rCallRejBlocked.getStatus(), 403);
        assert.equal(mutatedOrPushed, false);

        const rPushDel = createMockRes();
        await handleSendPush(
          {
            method: "POST",
            headers: { authorization: `Bearer ${tok}` },
            body: { recipientUserId: "deleted_u", type: "call_cancelled", callId: "c1" },
          },
          rPushDel
        );
        assert.equal(rPushDel.getStatus(), 403);
        assert.equal(mutatedOrPushed, false);

        const rPushBlocked = createMockRes();
        await handleSendPush(
          {
            method: "POST",
            headers: { authorization: `Bearer ${tok}` },
            body: { recipientUserId: "blocked_u", type: "incoming_call", callId: "c2" },
          },
          rPushBlocked
        );
        assert.equal(rPushBlocked.getStatus(), 403);
        assert.equal(mutatedOrPushed, false);

        const rChatDel = createMockRes();
        await handleChatSendReply(
          {
            method: "POST",
            headers: { authorization: `Bearer ${tok}` },
            body: { chatId: "caller_u_deleted_u", recipientId: "deleted_u", text: "Hi" },
          },
          rChatDel
        );
        assert.equal(rChatDel.getStatus(), 403);
        assert.equal(mutatedOrPushed, false);
      }
    );
  } finally {
    if (savedEmail === undefined) delete process.env.FIREBASE_CLIENT_EMAIL;
    else process.env.FIREBASE_CLIENT_EMAIL = savedEmail;
    if (savedKey === undefined) delete process.env.FIREBASE_PRIVATE_KEY;
    else process.env.FIREBASE_PRIVATE_KEY = savedKey;
  }
});

test("5. Account deletion enforces recent authTime, scrubs only deleted user messages under Option A, keeps shared thread & security logs, and writes deletedUsers tombstone", async () => {
  await withMockedNetwork(
    async () => new Response(JSON.stringify({}), { status: 404 }),
    async () => {
      const staleTok = createSignedFirebaseJwt({
        sub: "u_del",
        auth_time: Math.floor(Date.now() / 1000) - 2000,
      });
      const rStale = createMockRes();
      await handleAccountActionRequest(
        {
          method: "POST",
          params: { action: "delete" },
          headers: { authorization: `Bearer ${staleTok}` },
          body: { confirmText: "DELETE" },
        },
        rStale
      );
      assert.equal(rStale.getStatus(), 403);
      assert.equal(rStale.getBody().code, "RECENT_LOGIN_REQUIRED");

      const missingAuthTimeTok = createSignedFirebaseJwt({ sub: "u_del" });
      const rMissing = createMockRes();
      await handleAccountActionRequest(
        {
          method: "POST",
          params: { action: "delete" },
          headers: { authorization: `Bearer ${missingAuthTimeTok}` },
          body: { confirmText: "DELETE" },
        },
        rMissing
      );
      assert.equal(rMissing.getStatus(), 403);
      assert.equal(rMissing.getBody().code, "RECENT_LOGIN_REQUIRED");

      const extracted = extractFirebaseStorageObjectPath(
        "https://firebasestorage.googleapis.com/v0/b/my-bucket.appspot.com/o/chats%2Fc1%2Fphoto.jpg?alt=media&token=abc"
      );
      assert.deepEqual(extracted, { bucket: "my-bucket.appspot.com", path: "chats/c1/photo.jpg" });

      const db = createInMemoryFirestore({
        "users/u_del": { uid: "u_del", name: "Alice", email: "alice@example.com" },
        "users/u_del/private/account": { email: "alice@example.com" },
        "loginLogs/log1": { uid: "u_del", at: 123 },
        "reports/rep1": { reporterId: "u_del", reason: "spam" },
        "rewardLedger/rl1": { teacherId: "u_del", points: 50 },
        "chats/u_del_u_partner": {
          participantIds: ["u_del", "u_partner"],
          requestStatus: "accepted",
          lastMessage: "Here is my secret file",
          lastMessageSenderId: "u_del",
          participantNames: { u_del: "Alice", u_partner: "Bob" },
          participantPhotos: { u_del: "https://example.com/a.jpg", u_partner: "https://example.com/b.jpg" },
        },
        "chats/u_del_u_partner/messages/m_del": {
          senderId: "u_del",
          text: "Here is my secret file",
          mediaUrl:
            "https://firebasestorage.googleapis.com/v0/b/my-bucket.appspot.com/o/chats%2Fu_del_u_partner%2Fvoice.webm?alt=media",
          mediaType: "audio",
        },
        "chats/u_del_u_partner/messages/m_partner": {
          senderId: "u_partner",
          text: "Thanks, got it!",
        },
      });

      await anonymizeSharedConversationsForDeletedUser(db as any, null, "u_del");

      const convSnap = await db.collection("chats").doc("u_del_u_partner").get();
      assert.equal(convSnap.exists, true);
      assert.deepEqual(convSnap.data().deletedParticipantIds, ["u_del"]);
      assert.equal(convSnap.data().lastMessage, "Message deleted");
      assert.equal(convSnap.data().participantNames.u_del, "Deleted User");
      assert.equal(convSnap.data().participantPhotos.u_del, "");

      const mDelSnap = await db.collection("chats").doc("u_del_u_partner").collection("messages").doc("m_del").get();
      assert.equal(mDelSnap.data().text, "Message deleted");
      assert.equal(mDelSnap.data().deletedByAccount, true);
      assert.equal(mDelSnap.data().mediaUrl, "");

      const mPartnerSnap = await db
        .collection("chats")
        .doc("u_del_u_partner")
        .collection("messages")
        .doc("m_partner")
        .get();
      assert.equal(mPartnerSnap.data().text, "Thanks, got it!");

      await cleanupUserFirestoreData(db as any, null, "u_del");
      assert.equal((await db.collection("users").doc("u_del").get()).exists, false);
      assert.equal((await db.collection("loginLogs").doc("log1").get()).exists, true);
      assert.equal((await db.collection("reports").doc("rep1").get()).exists, true);
      assert.equal((await db.collection("rewardLedger").doc("rl1").get()).exists, true);

      const tombstoneSnap = await db.collection("deletedUsers").doc("u_del").get();
      assert.equal(tombstoneSnap.exists, true);
      assert.equal(tombstoneSnap.data().deleted, true);
      assert.equal(tombstoneSnap.data().email, undefined);
      assert.equal(tombstoneSnap.data().name, undefined);
    }
  );
});
