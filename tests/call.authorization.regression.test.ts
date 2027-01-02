import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { verifyCallAuthorizationRest } from "../server/notificationsHandlers";
import { handleCallAccept } from "../server/callsHandlers";

function read(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function makeSignedJwt(
  payload: Record<string, any>,
  privateKey: crypto.KeyObject,
  kid: string
): string {
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
  const body = base64Url(JSON.stringify(payload));
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${body}`);
  signer.end();
  return `${header}.${body}.${base64Url(signer.sign(privateKey))}`;
}

function createMockRes() {
  return {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: null as any,
    setHeader(k: string, v: string) {
      this.headers[k.toLowerCase()] = String(v);
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: any) {
      this.body = data;
      return this;
    },
    end() {
      return this;
    },
  };
}

function installFirestoreMock(
  docs: Record<string, { status?: number; fields?: Record<string, any> }>
): () => void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    const marker = "/documents/";
    const idx = url.indexOf(marker);
    if (idx === -1) {
      return new Response(JSON.stringify({ error: "unexpected_url" }), { status: 404 });
    }
    const rawPath = url.slice(idx + marker.length).split("?")[0];
    const docPath = decodeURIComponent(rawPath);
    const entry = docs[docPath];
    if (!entry) {
      return new Response(JSON.stringify({ error: { status: "NOT_FOUND" } }), { status: 404 });
    }
    const status = entry.status ?? 200;
    if (status >= 400) {
      return new Response(JSON.stringify({ error: { status: "ERROR" } }), { status });
    }
    return new Response(JSON.stringify({ name: docPath, fields: entry.fields || {} }), { status });
  }) as any;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

const PROJECT_ID = "swapskill-abbe1";
const DB_IDS = ["(default)"];
const OAUTH = { token: "mock-oauth-token", projectId: PROJECT_ID };

test("verifyCallAuthorizationRest: non-mutual first-time users are rejected (403)", async () => {
  const restore = installFirestoreMock({});
  try {
    const res = await verifyCallAuthorizationRest({
      callerId: "alice",
      recipientUserId: "bob",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(res.allowed, false);
    assert.equal(res.statusCode, 403);
  } finally {
    restore();
  }
});

test("verifyCallAuthorizationRest: pending message request is rejected (403)", async () => {
  const restore = installFirestoreMock({
    "conversations/alice_bob": {
      fields: {
        participantIds: {
          arrayValue: {
            values: [{ stringValue: "alice" }, { stringValue: "bob" }],
          },
        },
        requestStatus: { stringValue: "pending" },
        isRequest: { booleanValue: true },
        hasMessageRequest: { booleanValue: true },
      },
    },
  });
  try {
    const res = await verifyCallAuthorizationRest({
      callerId: "alice",
      recipientUserId: "bob",
      conversationId: "alice_bob",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(res.allowed, false);
    assert.equal(res.statusCode, 403);
  } finally {
    restore();
  }
});

test("verifyCallAuthorizationRest: spoofed accepted conversationId with unrelated participantIds is rejected", async () => {
  const restore = installFirestoreMock({
    "conversations/eve_bob": {
      fields: {
        participantIds: {
          arrayValue: {
            values: [{ stringValue: "eve" }, { stringValue: "bob" }],
          },
        },
        requestStatus: { stringValue: "accepted" },
        isRequest: { booleanValue: false },
      },
    },
  });
  try {
    const res = await verifyCallAuthorizationRest({
      callerId: "alice",
      recipientUserId: "bob",
      conversationId: "eve_bob",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(res.allowed, false);
    assert.equal(res.statusCode, 403);
  } finally {
    restore();
  }
});

test("verifyCallAuthorizationRest: deleted participant conversation is rejected (403)", async () => {
  const restore = installFirestoreMock({
    "conversations/alice_bob": {
      fields: {
        participantIds: {
          arrayValue: {
            values: [{ stringValue: "alice" }, { stringValue: "bob" }],
          },
        },
        requestStatus: { stringValue: "accepted" },
        deletedParticipantIds: {
          arrayValue: { values: [{ stringValue: "bob" }] },
        },
      },
    },
  });
  try {
    const res = await verifyCallAuthorizationRest({
      callerId: "alice",
      recipientUserId: "bob",
      conversationId: "alice_bob",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(res.allowed, false);
    assert.equal(res.statusCode, 403);
  } finally {
    restore();
  }
});

test("verifyCallAuthorizationRest: unilateral follow does not authorize calling", async () => {
  const restore = installFirestoreMock({
    "users/alice/following/bob": { fields: { createdAt: { integerValue: "1000" } } },
  });
  try {
    const res = await verifyCallAuthorizationRest({
      callerId: "alice",
      recipientUserId: "bob",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(res.allowed, false);
    assert.equal(res.statusCode, 403);
  } finally {
    restore();
  }
});

test("verifyCallAuthorizationRest: mutual followers can call each other", async () => {
  const restore = installFirestoreMock({
    "users/alice/following/bob": { fields: { createdAt: { integerValue: "1000" } } },
    "users/bob/following/alice": { fields: { createdAt: { integerValue: "1000" } } },
  });
  try {
    const res = await verifyCallAuthorizationRest({
      callerId: "alice",
      recipientUserId: "bob",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(res.allowed, true);
  } finally {
    restore();
  }
});

test("verifyCallAuthorizationRest: accepted DM with valid participantIds can call", async () => {
  const restore = installFirestoreMock({
    "conversations/alice_bob": {
      fields: {
        participantIds: {
          arrayValue: {
            values: [{ stringValue: "alice" }, { stringValue: "bob" }],
          },
        },
        requestStatus: { stringValue: "accepted" },
        isRequest: { booleanValue: false },
      },
    },
  });
  try {
    const res = await verifyCallAuthorizationRest({
      callerId: "alice",
      recipientUserId: "bob",
      conversationId: "alice_bob",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(res.allowed, true);
  } finally {
    restore();
  }
});

test("verifyCallAuthorizationRest: confirmed/accepted Swap Session allows actual participants only", async () => {
  const restore = installFirestoreMock({
    "sessions/sess_confirmed": {
      fields: {
        teacherId: { stringValue: "alice" },
        learnerId: { stringValue: "bob" },
        status: { stringValue: "confirmed" },
      },
    },
    "sessions/sess_pending": {
      fields: {
        teacherId: { stringValue: "alice" },
        learnerId: { stringValue: "bob" },
        status: { stringValue: "Pending" },
      },
    },
    "sessions/sess_spoofed_live": {
      fields: {
        teacherId: { stringValue: "alice" },
        learnerId: { stringValue: "bob" },
        status: { stringValue: "live" },
      },
    },
  });
  try {
    const ok = await verifyCallAuthorizationRest({
      callerId: "alice",
      recipientUserId: "bob",
      sessionId: "sess_confirmed",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(ok.allowed, true);

    const outsider = await verifyCallAuthorizationRest({
      callerId: "eve",
      recipientUserId: "bob",
      sessionId: "sess_confirmed",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(outsider.allowed, false);
    assert.equal(outsider.statusCode, 403);

    const pending = await verifyCallAuthorizationRest({
      callerId: "alice",
      recipientUserId: "bob",
      sessionId: "sess_pending",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(pending.allowed, false);
    assert.equal(pending.statusCode, 403);

    const spoofedLive = await verifyCallAuthorizationRest({
      callerId: "alice",
      recipientUserId: "bob",
      sessionId: "sess_spoofed_live",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(spoofedLive.allowed, false);
    assert.equal(spoofedLive.statusCode, 403);
  } finally {
    restore();
  }
});

test("verifyCallAuthorizationRest: blocked user, deleted user, and safety read error fail closed", async () => {
  // Blocked even when mutual followers
  let restore = installFirestoreMock({
    "users/bob/blockedUsers/alice": { fields: { createdAt: { integerValue: "1000" } } },
    "users/alice/following/bob": { fields: { createdAt: { integerValue: "1000" } } },
    "users/bob/following/alice": { fields: { createdAt: { integerValue: "1000" } } },
  });
  try {
    const blocked = await verifyCallAuthorizationRest({
      callerId: "alice",
      recipientUserId: "bob",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.statusCode, 403);
  } finally {
    restore();
  }

  // Deleted account
  restore = installFirestoreMock({
    "deletedUsers/bob": { fields: { deletedAt: { integerValue: "1000" } } },
    "users/alice/following/bob": { fields: { createdAt: { integerValue: "1000" } } },
    "users/bob/following/alice": { fields: { createdAt: { integerValue: "1000" } } },
  });
  try {
    const deleted = await verifyCallAuthorizationRest({
      callerId: "alice",
      recipientUserId: "bob",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(deleted.allowed, false);
    assert.equal(deleted.statusCode, 403);
  } finally {
    restore();
  }

  // Safety read error (HTTP 500) must fail closed (503) instead of allowing
  restore = installFirestoreMock({
    "users/bob/blockedUsers/alice": { status: 500 },
    "users/alice/following/bob": { fields: { createdAt: { integerValue: "1000" } } },
    "users/bob/following/alice": { fields: { createdAt: { integerValue: "1000" } } },
  });
  try {
    const errored = await verifyCallAuthorizationRest({
      callerId: "alice",
      recipientUserId: "bob",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(errored.allowed, false);
    assert.equal(errored.statusCode, 503);
  } finally {
    restore();
  }
});

test("handleCallAccept rejects caller attempting to self-accept their own outgoing call (403)", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const saPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const saPrivPem = saPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const prevEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const prevKey = process.env.FIREBASE_PRIVATE_KEY;
  process.env.FIREBASE_CLIENT_EMAIL = "test-sa@swapskill-abbe1.iam.gserviceaccount.com";
  process.env.FIREBASE_PRIVATE_KEY = saPrivPem;

  const kid = "test-kid-self-accept";
  const nowSec = Math.floor(Date.now() / 1000);
  const callerToken = makeSignedJwt(
    {
      sub: "caller_self",
      user_id: "caller_self",
      aud: PROJECT_ID,
      iss: `https://securetoken.google.com/${PROJECT_ID}`,
      iat: nowSec - 10,
      exp: nowSec + 3600,
    },
    privateKey,
    kid
  );

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const u = typeof input === "string" ? input : input.toString();
    if (u.includes("securetoken@system.gserviceaccount.com")) {
      return new Response(JSON.stringify({ [kid]: pubPem }), {
        status: 200,
        headers: { "cache-control": "max-age=3600" },
      });
    }
    if (u === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "sa_access_token", expires_in: 3600 }), {
        status: 200,
      });
    }
    if (u.endsWith(":beginTransaction")) {
      return new Response(JSON.stringify({ transaction: "tx_mock" }), { status: 200 });
    }
    if (u.endsWith(":rollback")) {
      return new Response(JSON.stringify({}), { status: 200 });
    }
    if (u.includes("/documents/calls/call_self_test")) {
      return new Response(
        JSON.stringify({
          name: "calls/call_self_test",
          fields: {
            callerId: { stringValue: "caller_self" },
            receiverId: { stringValue: "receiver_target" },
            status: { stringValue: "ringing" },
          },
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  }) as any;

  try {
    const res = createMockRes();
    await handleCallAccept(
      {
        method: "POST",
        headers: { authorization: `Bearer ${callerToken}` },
        body: { callId: "call_self_test" },
      },
      res
    );
    assert.equal(res.statusCode, 403);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevEmail === undefined) delete process.env.FIREBASE_CLIENT_EMAIL;
    else process.env.FIREBASE_CLIENT_EMAIL = prevEmail;
    if (prevKey === undefined) delete process.env.FIREBASE_PRIVATE_KEY;
    else process.env.FIREBASE_PRIVATE_KEY = prevKey;
  }
});

test("Client, Firestore rules, Android, and iOS enforce pre-ring call authorization guards", () => {
  const pushService = read("src/services/mobile/pushNotificationService.ts");
  assert.doesNotMatch(
    pushService,
    /startIncomingCallRingtone\s*\(\s*`fcm_call_/,
    "Foreground FCM push must not start ringtone before call doc and eligibility verification"
  );

  const appTsx = read("src/App.tsx");
  assert.doesNotMatch(
    appTsx,
    /isKnownAuthorizedLocally/,
    "App.tsx must not display incoming call UI optimistically before fresh authorization check"
  );
  assert.match(appTsx, /verifyCallEligibility\([^)]*bypassCache:\s*true/s);

  const callSignaling = read("src/services/callSignalingService.ts");
  assert.match(callSignaling, /verifyCallEligibility\([\s\S]*?bypassCache:\s*true/);

  const convUtils = read("src/utils/conversationUtils.ts");
  assert.match(convUtils, /const isUserPairBlockedStrict\s*=/);
  assert.match(convUtils, /const isUserDeletedStrict\s*=/);
  assert.match(convUtils, /const isVerifiedActiveSwapSession\s*=/);
  assert.match(convUtils, /const resolveMutualFollowProof\s*=/);
  assert.match(convUtils, /await resolveMutualFollowProof\(callerId, receiverId\)/);

  const rules = read("firestore.rules");
  assert.match(rules, /function convDataMatchesCallPair\(d, callerId, receiverId\)/);
  assert.match(rules, /sStatus in \['accepted', 'confirmed'\]/);
  assert.match(rules, /deletedParticipantIds/);

  const fcmJava = read("android/app/src/main/java/com/swapskill/app/SwapSkillMessagingService.java");
  assert.match(fcmJava, /missing receiverId/);

  const mgrJava = read("android/app/src/main/java/com/swapskill/app/IncomingCallManager.java");
  assert.match(mgrJava, /Rejecting showIncomingCall missing callerId/);
  assert.match(mgrJava, /Rejecting self showIncomingCall/);

  const actJava = read("android/app/src/main/java/com/swapskill/app/IncomingCallActivity.java");
  assert.match(actJava, /Rejecting IncomingCallActivity missing callerId/);
  assert.match(actJava, /Rejecting self IncomingCallActivity/);

  const appDelegate = read("ios/App/App/AppDelegate.swift");
  assert.match(appDelegate, /pushType != "incoming_call"/);
  assert.match(appDelegate, /missing callerId/);
  assert.match(appDelegate, /missing valid timestamp/);
});

test("Call setup permission-denied fixes: null-safe rules, <=10 doc reads split, chats alignment, auth UID check, and path logging", async () => {
  // 1. Accepted DM living in chats/{explicitId} without legacy_ prefix is allowed on server too
  const restore = installFirestoreMock({
    "chats/bob_alice": {
      fields: {
        participantIds: {
          arrayValue: {
            values: [{ stringValue: "alice" }, { stringValue: "bob" }],
          },
        },
        requestStatus: { stringValue: "accepted" },
        isRequest: { booleanValue: false },
      },
    },
  });
  try {
    const res = await verifyCallAuthorizationRest({
      callerId: "alice",
      recipientUserId: "bob",
      conversationId: "bob_alice",
      oauth: OAUTH,
      candidateDbIds: DB_IDS,
    });
    assert.equal(res.allowed, true);
  } finally {
    restore();
  }

  // 2. Rules null-safety & explicit/canonical split & max 10 doc-access guarantee
  const rules = read("firestore.rules");
  assert.match(rules, /rawStatus is string\)\s*\?\s*rawStatus\.lower\(\)\s*:\s*''/);
  assert.match(rules, /rawAcceptedBy is string && rawAcceptedBy\.size\(\) > 0/);
  assert.match(rules, /data\.get\('followingList', \[\]\) is list/);
  assert.match(rules, /d\.get\('isRequest', false\) != true/);
  assert.match(rules, /function isMutualFollowersByHint\(uidA, uidB, hint\)/);
  assert.match(rules, /function isCanonicalCallAuthorized\(callerId, receiverId, pairId, allowUsersFallback, hint\)/);
  assert.match(rules, /function isExplicitCallAuthorized\(callerId, receiverId, pairId, conversationId, allowAltColl, hint\)/);
  assert.match(rules, /let altExplicitColl = explicitColl == 'chats' \? 'conversations' : 'chats'/);
  assert.match(rules, /request\.resource\.data\.get\('followProofHint', ''\)/);

  // 3. Client auth UID check, followProofHint propagation & non-PII operation/path logging
  const signaling = read("src/services/callSignalingService.ts");
  assert.match(signaling, /operation:\s*"auth_identity_check"/);
  assert.match(signaling, /callPayload\.followProofHint = callEligibility\.followProofHint/);
  assert.match(signaling, /operation:\s*"create",\s*path:\s*`calls\/\$\{callId\}`/);
  assert.match(signaling, /operation=create, path=calls\/\$\{callId\}\/\$\{colName\}/);

  const chatModal = read("src/components/ChatCallModal.tsx");
  assert.match(chatModal, /err\?\.callErrorContext/);
  assert.match(chatModal, /err\.name\.trim\(\) !== "Error"/);
  assert.match(chatModal, /op:\$\{opLabel\}/);

  const convUtils = read("src/utils/conversationUtils.ts");
  assert.doesNotMatch(convUtils, /legacyDefaultDb/);
  assert.match(convUtils, /export const getFirestoreForChatSource = \(_sourceDb\?: ChatDbSource\): Firestore => \{\s*return db;\s*\};/);

  const liveModal = read("src/components/LiveSwapCallModal.tsx");
  assert.match(liveModal, /import \{ auth, db \} from "\.\.\/firebase"/);
  assert.match(liveModal, /callerId:\s*auth\.currentUser\?\.uid \|\| currentUserId/);
});

// Faithful local evaluator of firestore.rules match /calls/{callId} allow create,
// enforcing Firestore's hard 10-unique-document-access limit and CEL type checks.
function evaluateCallsCreateRule(params: {
  db: Record<string, Record<string, any>>;
  authUid: string | null;
  callId: string;
  data: Record<string, any>;
}): { allowed: boolean; uniqueDocReads: number; pathsRead: string[]; error?: string } {
  const accessed = new Set<string>();
  const touch = (docPath: string) => {
    accessed.add(docPath);
    if (accessed.size > 10) {
      throw new Error(`Exceeded Firestore 10-unique-doc-access limit (${accessed.size}): ${Array.from(accessed).join(", ")}`);
    }
  };
  const exists = (docPath: string): boolean => {
    touch(docPath);
    return Object.prototype.hasOwnProperty.call(params.db, docPath);
  };
  const get = (docPath: string): { data: Record<string, any> } => {
    touch(docPath);
    const doc = params.db[docPath];
    if (!doc) throw new Error(`get() on missing document: ${docPath}`);
    return { data: doc };
  };
  const getField = (obj: Record<string, any>, key: string, fallback: any) =>
    Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : fallback;

  try {
    const { authUid, callId, data } = params;
    const isValidId =
      typeof callId === "string" &&
      callId.length > 0 &&
      callId.length <= 128 &&
      /^[a-zA-Z0-9_-]+$/.test(callId);
    if (!isValidId || !authUid) return { allowed: false, uniqueDocReads: accessed.size, pathsRead: Array.from(accessed) };
    if (data.id !== callId || data.callerId !== authUid) return { allowed: false, uniqueDocReads: accessed.size, pathsRead: Array.from(accessed) };
    if (typeof data.receiverId !== "string" || data.receiverId.length === 0 || data.receiverId === authUid) {
      return { allowed: false, uniqueDocReads: accessed.size, pathsRead: Array.from(accessed) };
    }
    if (!["calling", "ringing"].includes(data.status)) return { allowed: false, uniqueDocReads: accessed.size, pathsRead: Array.from(accessed) };
    if ("answer" in data && data.answer !== null) return { allowed: false, uniqueDocReads: accessed.size, pathsRead: Array.from(accessed) };
    if ("preAnswer" in data && data.preAnswer !== null) return { allowed: false, uniqueDocReads: accessed.size, pathsRead: Array.from(accessed) };
    if ("offer" in data && data.offer !== null) {
      if (
        typeof data.offer !== "object" ||
        typeof data.offer.sdp !== "string" ||
        data.offer.sdp.length > 65536
      ) {
        return { allowed: false, uniqueDocReads: accessed.size, pathsRead: Array.from(accessed) };
      }
    }

    const callerId = authUid;
    const receiverId = data.receiverId;
    const sessionId = getField(data, "sessionId", "");
    const conversationId = getField(data, "conversationId", "");
    const rawFollowHint = getField(data, "followProofHint", "");
    const followHint = typeof rawFollowHint === "string" ? rawFollowHint : "";

    const isBlockedBetween = (a: string, b: string) =>
      exists(`users/${a}/blockedUsers/${b}`) || exists(`users/${b}/blockedUsers/${a}`);
    const isNotDeleted = (uid: string) =>
      typeof uid === "string" && uid.length > 0 && !exists(`deletedUsers/${uid}`);

    const canonicalPairId = (a: string, b: string) => (a < b ? `${a}_${b}` : `${b}_${a}`);

    const isCallSubcollectionMutualFollowers = (a: string, b: string) =>
      exists(`users/${a}/following/${b}`) && exists(`users/${b}/following/${a}`);

    const isUsersListFollowing = (follower: string, target: string) => {
      if (!exists(`users/${follower}`)) return false;
      const fList = getField(get(`users/${follower}`).data, "followingList", []);
      return Array.isArray(fList) && fList.includes(target);
    };

    const isUsersListMutualFollowers = (a: string, b: string) =>
      isUsersListFollowing(a, b) && isUsersListFollowing(b, a);

    const isUserFollowing = (follower: string, target: string) =>
      exists(`users/${follower}/following/${target}`) || isUsersListFollowing(follower, target);

    const isMutualFollowers = (a: string, b: string) =>
      isUserFollowing(a, b) && isUserFollowing(b, a);

    const isMutualFollowersByHint = (a: string, b: string, hint: string) =>
      hint === "users_list"
        ? isUsersListMutualFollowers(a, b)
        : hint === "subcol_a_list_b"
        ? exists(`users/${a}/following/${b}`) && isUsersListFollowing(b, a)
        : hint === "list_a_subcol_b"
        ? isUsersListFollowing(a, b) && exists(`users/${b}/following/${a}`)
        : isCallSubcollectionMutualFollowers(a, b);

    const docHasSessionParticipants = (d: Record<string, any>, cId: string, rId: string) => {
      const pIds = getField(d, "participantIds", []);
      const hasCaller =
        d.teacherId === cId ||
        d.learnerId === cId ||
        d.studentId === cId ||
        (Array.isArray(pIds) && pIds.includes(cId));
      const hasReceiver =
        d.teacherId === rId ||
        d.learnerId === rId ||
        d.studentId === rId ||
        (Array.isArray(pIds) && pIds.includes(rId));
      const rawStatus = getField(d, "status", "");
      const sStatus = typeof rawStatus === "string" ? rawStatus.toLowerCase() : "";
      const rawAcceptedBy = getField(d, "acceptedBy", "");
      const isActive =
        ["accepted", "confirmed"].includes(sStatus) ||
        (typeof rawAcceptedBy === "string" &&
          rawAcceptedBy.length > 0 &&
          !["cancelled", "declined", "rejected", "deleted", "completed", "pending", "requested"].includes(sStatus));
      return hasCaller && hasReceiver && isActive;
    };

    const isSwapSessionCallAuthorized = (sId: string, cId: string, rId: string) =>
      exists(`sessions/${sId}`) && docHasSessionParticipants(get(`sessions/${sId}`).data, cId, rId);

    const convDataMatchesCallPair = (d: Record<string, any>, cId: string, rId: string) => {
      const pIds = getField(d, "participantIds", []);
      return !Array.isArray(pIds) || pIds.length === 0 || (pIds.includes(cId) && pIds.includes(rId));
    };

    const convDataIsDeclinedOrPending = (d: Record<string, any>) => {
      const delIds = getField(d, "deletedParticipantIds", []);
      const rawReqStatus = getField(d, "requestStatus", "");
      const reqStatus = typeof rawReqStatus === "string" ? rawReqStatus : "";
      return (
        (Array.isArray(delIds) && delIds.length > 0) ||
        ["pending", "declined", "deleted"].includes(reqStatus) ||
        (getField(d, "isRequest", false) === true && reqStatus !== "accepted")
      );
    };

    const convDataAllowsCall = (d: Record<string, any>, cId: string) => {
      const rawReqStatus = getField(d, "requestStatus", "");
      const reqStatus = typeof rawReqStatus === "string" ? rawReqStatus : "";
      const rawLastSender = getField(d, "lastMessageSenderId", "");
      const lastSender = typeof rawLastSender === "string" ? rawLastSender : "";
      return (
        reqStatus === "accepted" ||
        (reqStatus === "" && getField(d, "isRequest", false) !== true && lastSender !== "" && lastSender !== cId)
      );
    };

    const evalConvCallData = (d: Record<string, any>, cId: string, rId: string) =>
      !convDataMatchesCallPair(d, cId, rId)
        ? "missing"
        : convDataIsDeclinedOrPending(d)
        ? "blocked"
        : convDataAllowsCall(d, cId)
        ? "allowed"
        : "neutral";

    const getConvCallStatus = (coll: string, docId: string, cId: string, rId: string) =>
      typeof docId === "string" && docId !== "" && exists(`${coll}/${docId}`)
        ? evalConvCallData(get(`${coll}/${docId}`).data, cId, rId)
        : "missing";

    const isCanonicalCallAuthorized = (
      cId: string,
      rId: string,
      pairId: string,
      allowUsersFallback: boolean,
      hint: string
    ) => {
      const pairConvStatus = getConvCallStatus("conversations", pairId, cId, rId);
      const pairChatStatus = getConvCallStatus("chats", pairId, cId, rId);
      return (
        pairConvStatus !== "blocked" &&
        pairChatStatus !== "blocked" &&
        (pairConvStatus === "allowed" ||
          pairChatStatus === "allowed" ||
          (hint !== "" && isMutualFollowersByHint(cId, rId, hint)) ||
          (hint === "" && allowUsersFallback && isMutualFollowers(cId, rId)) ||
          (hint === "" && !allowUsersFallback && isCallSubcollectionMutualFollowers(cId, rId)))
      );
    };

    const isExplicitCallAuthorized = (
      cId: string,
      rId: string,
      pairId: string,
      convId: string,
      allowAltColl: boolean,
      hint: string
    ) => {
      const explicitColl = /^legacy_.*$/.test(convId) ? "chats" : "conversations";
      const altExplicitColl = explicitColl === "chats" ? "conversations" : "chats";
      const pairConvStatus = getConvCallStatus("conversations", pairId, cId, rId);
      const pairChatStatus = getConvCallStatus("chats", pairId, cId, rId);
      const explicitConvStatus = getConvCallStatus(explicitColl, convId, cId, rId);
      const altExplicitStatus = allowAltColl
        ? getConvCallStatus(altExplicitColl, convId, cId, rId)
        : "missing";
      return (
        pairConvStatus !== "blocked" &&
        pairChatStatus !== "blocked" &&
        explicitConvStatus !== "blocked" &&
        altExplicitStatus !== "blocked" &&
        (pairConvStatus === "allowed" ||
          pairChatStatus === "allowed" ||
          explicitConvStatus === "allowed" ||
          altExplicitStatus === "allowed" ||
          isMutualFollowersByHint(cId, rId, hint))
      );
    };

    const isDmOrMutualFollowerCallAuthorized = (
      cId: string,
      rId: string,
      convId: string,
      allowUsersFallback: boolean,
      hint: string
    ) => {
      const pairId = canonicalPairId(cId, rId);
      const hasExplicitConv = typeof convId === "string" && convId !== "" && convId !== pairId;
      return hasExplicitConv
        ? isExplicitCallAuthorized(cId, rId, pairId, convId, allowUsersFallback, hint)
        : isCanonicalCallAuthorized(cId, rId, pairId, allowUsersFallback, hint);
    };

    const isRealSwapSessionId =
      typeof sessionId === "string" &&
      sessionId.length > 0 &&
      !/^chat_.*$/.test(sessionId) &&
      !/^call_.*$/.test(sessionId) &&
      !/^sess_chat_.*$/.test(sessionId) &&
      !/^sess_call_.*$/.test(sessionId);

    const allowed =
      !isBlockedBetween(callerId, receiverId) &&
      isNotDeleted(callerId) &&
      isNotDeleted(receiverId) &&
      ((isRealSwapSessionId && isSwapSessionCallAuthorized(sessionId, callerId, receiverId)) ||
        isDmOrMutualFollowerCallAuthorized(callerId, receiverId, conversationId, !isRealSwapSessionId, followHint));

    return { allowed, uniqueDocReads: accessed.size, pathsRead: Array.from(accessed) };
  } catch (err: any) {
    return {
      allowed: false,
      uniqueDocReads: accessed.size,
      pathsRead: Array.from(accessed),
      error: err?.message,
    };
  }
}

function makeCallPayload(overrides: Record<string, any> = {}) {
  const id = overrides.id || "call_chat_alice_bob_1700000000000_1234_abcdefg";
  return {
    id,
    sessionId: "sess_chat_alice_bob_1700000000000_1234_abcdefg",
    callerId: "alice",
    receiverId: "bob",
    callType: "video",
    status: "calling",
    offer: { type: "offer", sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n" },
    answer: null,
    ...overrides,
  };
}

test("Firestore rules evaluator matrix: canonical and explicit IDs with subcollection, followingList, and mixed follow (audio & video)", () => {
  const subcolDb = {
    "users/alice/following/bob": { createdAt: 1 },
    "users/bob/following/alice": { createdAt: 1 },
  };
  const listDb = {
    "users/alice": { followingList: ["bob"] },
    "users/bob": { followingList: ["alice"] },
  };
  const mixedAListBSubcol = {
    "users/alice": { followingList: ["bob"] },
    "users/bob/following/alice": { createdAt: 1 },
  };
  const mixedASubcolBList = {
    "users/alice/following/bob": { createdAt: 1 },
    "users/bob": { followingList: ["alice"] },
  };

  for (const callType of ["audio", "video"] as const) {
    // 1. Canonical ID (hinted and unhinted)
    for (const [label, db, hint] of [
      ["canonical + subcol + unhinted", subcolDb, undefined],
      ["canonical + subcol + hinted", subcolDb, "subcollection"],
      ["canonical + list + unhinted", listDb, undefined],
      ["canonical + list + hinted", listDb, "users_list"],
      ["canonical + mixed(A sub, B list) + unhinted", mixedASubcolBList, undefined],
      ["canonical + mixed(A sub, B list) + hinted", mixedASubcolBList, "subcol_a_list_b"],
      ["canonical + mixed(A list, B sub) + unhinted", mixedAListBSubcol, undefined],
      ["canonical + mixed(A list, B sub) + hinted", mixedAListBSubcol, "list_a_subcol_b"],
    ] as const) {
      const data = makeCallPayload({
        callType,
        conversationId: "alice_bob",
        ...(hint ? { followProofHint: hint } : {}),
      });
      const res = evaluateCallsCreateRule({ db, authUid: "alice", callId: data.id, data });
      assert.equal(res.error, undefined, `${callType} ${label}: unexpected error ${res.error}`);
      assert.equal(res.allowed, true, `${callType} ${label}: expected ALLOW`);
      assert.ok(res.uniqueDocReads <= 10, `${callType} ${label}: exceeded 10 reads (${res.uniqueDocReads})`);
    }

    // 2. Explicit IDs (reversed bob_alice, legacy_bob_alice, custom chat_xyz)
    for (const convId of ["bob_alice", "legacy_bob_alice", "chat_custom_123"]) {
      for (const [label, db, hint] of [
        ["subcol", subcolDb, "subcollection"],
        ["users_list", listDb, "users_list"],
        ["mixed(A sub, B list)", mixedASubcolBList, "subcol_a_list_b"],
        ["mixed(A list, B sub)", mixedAListBSubcol, "list_a_subcol_b"],
      ] as const) {
        const data = makeCallPayload({ callType, conversationId: convId, followProofHint: hint });
        const res = evaluateCallsCreateRule({ db, authUid: "alice", callId: data.id, data });
        assert.equal(res.error, undefined, `${callType} ${convId} ${label}: unexpected error ${res.error}`);
        assert.equal(res.allowed, true, `${callType} ${convId} ${label}: expected ALLOW`);
        assert.ok(res.uniqueDocReads <= 10, `${callType} ${convId} ${label}: exceeded 10 reads (${res.uniqueDocReads})`);
      }
    }

    // 3. Accepted DM in chats/ without legacy_ prefix
    const chatsAccepted = evaluateCallsCreateRule({
      db: {
        "chats/bob_alice": { participantIds: ["alice", "bob"], requestStatus: "accepted", isRequest: false },
      },
      authUid: "alice",
      callId: "call_chat_1",
      data: makeCallPayload({ id: "call_chat_1", callType, conversationId: "bob_alice" }),
    });
    assert.equal(chatsAccepted.error, undefined);
    assert.equal(chatsAccepted.allowed, true);
    assert.ok(chatsAccepted.uniqueDocReads <= 10);

    // 4. Legacy conversation doc with isRequest: null and requestStatus: null, reply from receiver
    const nullLegacyConv = evaluateCallsCreateRule({
      db: {
        "conversations/alice_bob": {
          participantIds: ["alice", "bob"],
          requestStatus: null,
          isRequest: null,
          lastMessageSenderId: "bob",
        },
      },
      authUid: "alice",
      callId: "call_chat_null_legacy",
      data: makeCallPayload({ id: "call_chat_null_legacy", callType, conversationId: "alice_bob" }),
    });
    assert.equal(nullLegacyConv.error, undefined);
    assert.equal(nullLegacyConv.allowed, true);
  }
});

test("Firestore rules evaluator security: spoofing, pending requests, blocks, deletions, null followingList, sessionId classification, and failed session fallback", () => {
  // 1. Spoofed followProofHint when users do not mutually follow
  for (const hint of ["subcollection", "users_list", "subcol_a_list_b", "list_a_subcol_b", "anything_else"]) {
    const res = evaluateCallsCreateRule({
      db: {
        "users/alice": { followingList: ["bob"] }, // one-sided only!
        "users/bob": { followingList: [] },
      },
      authUid: "alice",
      callId: "call_spoof",
      data: makeCallPayload({ id: "call_spoof", conversationId: "bob_alice", followProofHint: hint }),
    });
    assert.equal(res.error, undefined);
    assert.equal(res.allowed, false, `Spoofed hint ${hint} must be denied`);
  }

  // 2. Pending message request overrides mutual follow + followProofHint in all 4 conv/chat locations
  const mutualListDb = {
    "users/alice": { followingList: ["bob"] },
    "users/bob": { followingList: ["alice"] },
  };
  for (const pendingPath of [
    "conversations/alice_bob",
    "chats/alice_bob",
    "conversations/bob_alice",
    "chats/bob_alice",
  ]) {
    const res = evaluateCallsCreateRule({
      db: {
        ...mutualListDb,
        [pendingPath]: { participantIds: ["alice", "bob"], requestStatus: "pending", isRequest: true },
      },
      authUid: "alice",
      callId: "call_pending_override",
      data: makeCallPayload({ id: "call_pending_override", conversationId: "bob_alice", followProofHint: "users_list" }),
    });
    assert.equal(res.error, undefined);
    assert.equal(res.allowed, false, `Pending request at ${pendingPath} must block call`);
  }

  // 3. Blocked user (either direction) or deleted user denied even with accepted DM and valid Swap Session
  for (const blockPath of ["users/alice/blockedUsers/bob", "users/bob/blockedUsers/alice", "deletedUsers/alice", "deletedUsers/bob"]) {
    const res = evaluateCallsCreateRule({
      db: {
        [blockPath]: { createdAt: 1 },
        "sessions/real_sess_1": { teacherId: "alice", learnerId: "bob", status: "confirmed" },
        "conversations/alice_bob": { participantIds: ["alice", "bob"], requestStatus: "accepted" },
        ...mutualListDb,
      },
      authUid: "alice",
      callId: "call_blocked",
      data: makeCallPayload({ id: "call_blocked", sessionId: "real_sess_1", conversationId: "alice_bob", followProofHint: "users_list" }),
    });
    assert.equal(res.error, undefined);
    assert.equal(res.allowed, false, `Safety doc ${blockPath} must deny call`);
  }

  // 4. Null / non-list followingList never crashes and cleanly denies
  const nullListRes = evaluateCallsCreateRule({
    db: {
      "users/alice": { followingList: null },
      "users/bob": { followingList: "not-a-list" },
    },
    authUid: "alice",
    callId: "call_null_list",
    data: makeCallPayload({ id: "call_null_list", conversationId: "bob_alice", followProofHint: "users_list" }),
  });
  assert.equal(nullListRes.error, undefined);
  assert.equal(nullListRes.allowed, false);

  // 5. Chat sessionId (sess_chat_...) is NOT misclassified as a real Swap Session
  const fakeChatSessionRes = evaluateCallsCreateRule({
    db: {
      "sessions/sess_chat_alice_bob_1": { teacherId: "alice", learnerId: "bob", status: "confirmed" },
    },
    authUid: "alice",
    callId: "call_chat_fake_sess",
    data: makeCallPayload({ id: "call_chat_fake_sess", sessionId: "sess_chat_alice_bob_1" }),
  });
  assert.equal(fakeChatSessionRes.error, undefined);
  assert.equal(fakeChatSessionRes.allowed, false, "sess_chat_ prefix must not be treated as a real Swap Session");

  // 6. Valid real Swap Session succeeds in 5 doc reads
  const validSwapRes = evaluateCallsCreateRule({
    db: {
      "sessions/real_sess_ok": { teacherId: "alice", learnerId: "bob", status: "confirmed" },
    },
    authUid: "alice",
    callId: "call_real_swap",
    data: makeCallPayload({ id: "call_real_swap", sessionId: "real_sess_ok" }),
  });
  assert.equal(validSwapRes.error, undefined);
  assert.equal(validSwapRes.allowed, true);
  assert.equal(validSwapRes.uniqueDocReads, 5);

  // 7. Failed real Swap Session falling back to explicit conversationId + users_list hint stays at <= 10 reads
  const failedSwapFallback = evaluateCallsCreateRule({
    db: {
      "sessions/missing_or_pending": { teacherId: "alice", learnerId: "bob", status: "pending" },
      ...mutualListDb,
    },
    authUid: "alice",
    callId: "call_swap_fallback",
    data: makeCallPayload({
      id: "call_swap_fallback",
      sessionId: "missing_or_pending",
      conversationId: "bob_alice",
      followProofHint: "users_list",
    }),
  });
  assert.equal(failedSwapFallback.error, undefined);
  assert.equal(failedSwapFallback.allowed, true);
  assert.ok(failedSwapFallback.uniqueDocReads <= 10, `Expected <=10 reads, got ${failedSwapFallback.uniqueDocReads}`);

  // 8. Invalid callPayload fields are rejected
  assert.equal(
    evaluateCallsCreateRule({ db: mutualListDb, authUid: "alice", callId: "a".repeat(129), data: makeCallPayload({ id: "a".repeat(129) }) }).allowed,
    false
  );
  assert.equal(
    evaluateCallsCreateRule({ db: mutualListDb, authUid: "mallory", callId: "call_impersonate", data: makeCallPayload({ id: "call_impersonate", callerId: "alice" }) }).allowed,
    false
  );
  assert.equal(
    evaluateCallsCreateRule({ db: mutualListDb, authUid: "alice", callId: "call_bad_status", data: makeCallPayload({ id: "call_bad_status", status: "accepted" }) }).allowed,
    false
  );
  assert.equal(
    evaluateCallsCreateRule({ db: mutualListDb, authUid: "alice", callId: "call_huge_sdp", data: makeCallPayload({ id: "call_huge_sdp", offer: { type: "offer", sdp: "x".repeat(65537) } }) }).allowed,
    false
  );
});
