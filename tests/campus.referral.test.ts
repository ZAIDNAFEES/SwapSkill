import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildPlayStoreReferralUrl,
  handleCampusReferralRedirect,
  handleTrackCampusActivity,
  handleVerifyCampusReferral,
  normalizeReferralCode,
} from "../server/campusHandlers.js";

function createInMemoryCampusDb(seed?: {
  ambassadors?: Record<string, Record<string, any>>;
  attributions?: Record<string, Record<string, any>>;
  events?: Record<string, Record<string, any>>;
}) {
  const store: Record<string, Map<string, Record<string, any>>> = {
    campus_ambassadors: new Map(Object.entries(seed?.ambassadors || {})),
    campus_referral_attributions: new Map(Object.entries(seed?.attributions || {})),
    campus_referral_events: new Map(Object.entries(seed?.events || {})),
  };
  let autoId = 1;

  const ensureCol = (name: string) => {
    if (!store[name]) store[name] = new Map();
    return store[name];
  };

  const makeDocRef = (colName: string, docId: string) => ({
    id: docId,
    path: `${colName}/${docId}`,
    async get() {
      const col = ensureCol(colName);
      const data = col.get(docId);
      return {
        id: docId,
        exists: data !== undefined,
        data: () => (data ? { ...data } : undefined),
      };
    },
    async set(data: Record<string, any>) {
      ensureCol(colName).set(docId, { ...data });
    },
  });

  const applyFieldOps = (existing: Record<string, any>, patch: Record<string, any>) => {
    const next = { ...existing };
    for (const [k, v] of Object.entries(patch)) {
      if (v && typeof v === "object" && typeof (v as any).operand === "number") {
        next[k] = Number(next[k] || 0) + Number((v as any).operand);
      } else {
        next[k] = v;
      }
    }
    return next;
  };

  const db: any = {
    store,
    collection(colName: string) {
      const col = ensureCol(colName);
      return {
        doc(id?: string) {
          const finalId = id || `auto_${autoId++}`;
          return makeDocRef(colName, finalId);
        },
        async add(data: Record<string, any>) {
          const finalId = `auto_${autoId++}`;
          col.set(finalId, { ...data });
          return makeDocRef(colName, finalId);
        },
        where(field: string, op: string, value: any) {
          assert.equal(op, "==");
          return {
            limit(max: number) {
              return {
                async get() {
                  const matched = Array.from(col.entries())
                    .filter(([, d]) => d?.[field] === value)
                    .slice(0, max)
                    .map(([id, d]) => ({
                      id,
                      exists: true,
                      data: () => ({ ...d }),
                    }));
                  return {
                    empty: matched.length === 0,
                    docs: matched,
                  };
                },
              };
            },
          };
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const tx = {
        async get(ref: any) {
          return ref.get();
        },
        set(ref: any, data: Record<string, any>) {
          const [colName, docId] = String(ref.path).split("/");
          ensureCol(colName).set(docId, { ...data });
        },
        update(ref: any, patch: Record<string, any>) {
          const [colName, docId] = String(ref.path).split("/");
          const col = ensureCol(colName);
          const current = col.get(docId) || {};
          col.set(docId, applyFieldOps(current, patch));
        },
      };
      return fn(tx);
    },
  };

  return db;
}

function makeMockReq(opts: {
  method?: string;
  body?: any;
  headers?: Record<string, string>;
  params?: Record<string, string>;
  query?: Record<string, string>;
  url?: string;
  path?: string;
}) {
  return {
    method: opts.method || "POST",
    body: opts.body ?? {},
    headers: {
      origin: "https://swap-skill1.vercel.app",
      authorization: "Bearer mock-token",
      ...(opts.headers || {}),
    },
    params: opts.params || {},
    query: opts.query || {},
    url: opts.url || "/api/campus/test",
    path: opts.path || opts.url || "/api/campus/test",
    ip: "127.0.0.1",
  };
}

function makeMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let jsonBody: any = null;
  let redirectLocation: string | null = null;
  let ended = false;

  const res: any = {
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = String(v);
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: any) {
      jsonBody = payload;
      ended = true;
      return res;
    },
    redirect(code: number, target: string) {
      statusCode = code;
      redirectLocation = target;
      headers["location"] = target;
      ended = true;
      return res;
    },
    end() {
      ended = true;
      return res;
    },
    _get: () => ({ statusCode, jsonBody, headers, redirectLocation, ended }),
  };

  return res;
}

test("normalizeReferralCode normalizes uppercase alphanumeric and rejects malformed inputs", () => {
  assert.equal(normalizeReferralCode(" campus2025 "), "CAMPUS2025");
  assert.equal(normalizeReferralCode("ab-c_12!"), "ABC12");
  assert.equal(normalizeReferralCode("ab"), "");
  assert.equal(normalizeReferralCode(""), "");
});

test("handleVerifyCampusReferral creates 1-to-1 lifetime attribution and verified_registration event", async () => {
  const campusDb = createInMemoryCampusDb({
    ambassadors: {
      amb_1: {
        referralCode: "MIT2025",
        status: "active",
        firebaseUid: "amb_uid_1",
        email: "ambassador@mit.edu",
        collegeId: "college_mit",
      },
    },
  });

  const req = makeMockReq({
    method: "POST",
    body: {
      referralCode: "mit2025",
      attributionSource: "app_link",
    },
  });
  const res = makeMockRes();

  await handleVerifyCampusReferral(req, res, {
    campusDb,
    verifyToken: async () => ({
      uid: "student_uid_1",
      email: "student.one@example.com",
      emailVerified: true,
    }),
  });

  const out = res._get();
  assert.equal(out.statusCode, 200);
  assert.equal(out.jsonBody?.attributed, true);
  assert.equal(out.jsonBody?.referralCode, "MIT2025");

  const attr = campusDb.store.campus_referral_attributions.get("student_uid_1");
  assert.ok(attr, "attribution doc must exist keyed by referredUserUid");
  assert.equal(attr.referredUserUid, "student_uid_1");
  assert.equal(attr.ambassadorId, "amb_1");
  assert.equal(attr.ambassadorUid, "amb_uid_1");
  assert.equal(attr.ambassadorEmail, "ambassador@mit.edu");
  assert.equal(attr.collegeId, "college_mit");
  assert.equal(attr.referralCode, "MIT2025");
  assert.equal(attr.attributionSource, "app_link");
  assert.equal(attr.verified, true);
  assert.equal(attr.active7d, true);
  assert.equal(attr.active30d, true);
  assert.equal(attr.completedSessions, 0);
  assert.ok(typeof attr.referredDisplayHandle === "string" && attr.referredDisplayHandle.length <= 64);
  assert.ok(!attr.referredDisplayHandle.includes("@"), "display handle must not expose email PII");

  const evt = campusDb.store.campus_referral_events.get("student_uid_1_verified_registration");
  assert.equal(evt?.eventType, "verified_registration");
  assert.equal(evt?.backendVerified, true);
  assert.equal(evt?.referredUserUid, "student_uid_1");

  // Duplicate attribution attempt for the same user must be rejected with 409
  const dupRes = makeMockRes();
  await handleVerifyCampusReferral(req, dupRes, {
    campusDb,
    verifyToken: async () => ({
      uid: "student_uid_1",
      email: "student.one@example.com",
      emailVerified: true,
    }),
  });
  assert.equal(dupRes._get().statusCode, 409);
  assert.equal(dupRes._get().jsonBody?.code, "ALREADY_ATTRIBUTED");
});

test("handleVerifyCampusReferral blocks self-referral by UID or email and rejects inactive/unknown codes", async () => {
  const campusDb = createInMemoryCampusDb({
    ambassadors: {
      amb_1: {
        referralCode: "SELF123",
        status: "active",
        firebaseUid: "amb_uid_1",
        email: "Leader@Campus.org",
        collegeId: "col_1",
      },
      amb_suspended: {
        referralCode: "SUSP123",
        status: "suspended",
        firebaseUid: "amb_uid_2",
        email: "susp@campus.org",
        collegeId: "col_2",
      },
    },
  });

  // Self-referral via UID
  const selfUidRes = makeMockRes();
  await handleVerifyCampusReferral(
    makeMockReq({ body: { referralCode: "SELF123", attributionSource: "manual_code" } }),
    selfUidRes,
    {
      campusDb,
      verifyToken: async () => ({ uid: "amb_uid_1", email: "other@example.com" }),
    }
  );
  assert.equal(selfUidRes._get().statusCode, 400);
  assert.equal(selfUidRes._get().jsonBody?.code, "SELF_REFERRAL_BLOCKED");

  // Self-referral via case-insensitive email match
  const selfEmailRes = makeMockRes();
  await handleVerifyCampusReferral(
    makeMockReq({ body: { referralCode: "SELF123", attributionSource: "manual_code" } }),
    selfEmailRes,
    {
      campusDb,
      verifyToken: async () => ({ uid: "different_uid", email: "leader@campus.org" }),
    }
  );
  assert.equal(selfEmailRes._get().statusCode, 400);
  assert.equal(selfEmailRes._get().jsonBody?.code, "SELF_REFERRAL_BLOCKED");

  // Suspended code
  const suspendedRes = makeMockRes();
  await handleVerifyCampusReferral(
    makeMockReq({ body: { referralCode: "SUSP123", attributionSource: "manual_code" } }),
    suspendedRes,
    {
      campusDb,
      verifyToken: async () => ({ uid: "fresh_uid", email: "fresh@example.com" }),
    }
  );
  assert.equal(suspendedRes._get().statusCode, 400);
  assert.equal(suspendedRes._get().jsonBody?.code, "INACTIVE_REFERRAL_CODE");

  // Unknown code
  const missingRes = makeMockRes();
  await handleVerifyCampusReferral(
    makeMockReq({ body: { referralCode: "UNKNOWN99", attributionSource: "manual_code" } }),
    missingRes,
    {
      campusDb,
      verifyToken: async () => ({ uid: "fresh_uid", email: "fresh@example.com" }),
    }
  );
  assert.equal(missingRes._get().statusCode, 404);
  assert.equal(missingRes._get().jsonBody?.code, "INVALID_REFERRAL_CODE");
});

test("handleTrackCampusActivity handles non-referred users cleanly and dedupes daily/session events", async () => {
  const campusDb = createInMemoryCampusDb({
    attributions: {
      referred_user: {
        referredUserUid: "referred_user",
        ambassadorId: "amb_1",
        ambassadorUid: "amb_uid_1",
        ambassadorEmail: "amb@college.edu",
        collegeId: "col_1",
        referralCode: "CAMPUS1",
        attributionSource: "play_install_referrer",
        verified: true,
        active7d: false,
        active30d: false,
        completedSessions: 0,
        lastActiveAt: "2026-01-01T00:00:00.000Z",
      },
    },
  });

  // Non-referred user exits cleanly
  const unreferredRes = makeMockRes();
  await handleTrackCampusActivity(
    makeMockReq({ body: { eventType: "daily_active" } }),
    unreferredRes,
    {
      campusDb,
      verifyToken: async () => ({ uid: "organic_user" }),
    }
  );
  assert.equal(unreferredRes._get().statusCode, 200);
  assert.equal(unreferredRes._get().jsonBody?.tracked, false);

  // First daily active heartbeat
  const daily1Res = makeMockRes();
  await handleTrackCampusActivity(
    makeMockReq({ body: { eventType: "daily_active" } }),
    daily1Res,
    {
      campusDb,
      verifyToken: async () => ({ uid: "referred_user" }),
    }
  );
  assert.equal(daily1Res._get().statusCode, 200);
  assert.equal(daily1Res._get().jsonBody?.tracked, true);
  assert.equal(daily1Res._get().jsonBody?.eventLogged, true);

  // Second daily active same UTC day does NOT create duplicate active_7d event
  const daily2Res = makeMockRes();
  await handleTrackCampusActivity(
    makeMockReq({ body: { eventType: "daily_active" } }),
    daily2Res,
    {
      campusDb,
      verifyToken: async () => ({ uid: "referred_user" }),
    }
  );
  assert.equal(daily2Res._get().statusCode, 200);
  assert.equal(daily2Res._get().jsonBody?.eventLogged, false);
  assert.equal(daily2Res._get().jsonBody?.duplicateDaily, true);

  // Session completion increments completedSessions once per sessionId
  const sess1Res = makeMockRes();
  await handleTrackCampusActivity(
    makeMockReq({ body: { eventType: "skill_session_completed", sessionId: "sess_abc" } }),
    sess1Res,
    {
      campusDb,
      verifyToken: async () => ({ uid: "referred_user" }),
    }
  );
  assert.equal(sess1Res._get().statusCode, 200);
  assert.equal(sess1Res._get().jsonBody?.eventLogged, true);
  assert.equal(campusDb.store.campus_referral_attributions.get("referred_user")?.completedSessions, 1);

  // Duplicate sessionId does not double increment
  const sessDupRes = makeMockRes();
  await handleTrackCampusActivity(
    makeMockReq({ body: { eventType: "skill_session_completed", sessionId: "sess_abc" } }),
    sessDupRes,
    {
      campusDb,
      verifyToken: async () => ({ uid: "referred_user" }),
    }
  );
  assert.equal(sessDupRes._get().jsonBody?.duplicateSession, true);
  assert.equal(campusDb.store.campus_referral_attributions.get("referred_user")?.completedSessions, 1);
});

test("handleCampusReferralRedirect logs link_click and redirects to Play Store with encoded referrer", async () => {
  const campusDb = createInMemoryCampusDb({
    ambassadors: {
      amb_1: {
        referralCode: "STANFORD9",
        status: "active",
        firebaseUid: "amb_uid_1",
        email: "lead@stanford.edu",
        collegeId: "stanford",
      },
    },
  });

  const req = makeMockReq({
    method: "GET",
    params: { code: "stanford9" },
    url: "/ref/stanford9",
    path: "/ref/stanford9",
  });
  const res = makeMockRes();

  await handleCampusReferralRedirect(req, res, { campusDb });
  const out = res._get();
  assert.equal(out.statusCode, 302);
  assert.equal(
    out.redirectLocation,
    buildPlayStoreReferralUrl("STANFORD9")
  );
  assert.equal(
    out.redirectLocation,
    "https://play.google.com/store/apps/details?id=com.swapskill.app&referrer=referral_code%3DSTANFORD9"
  );

  const clickEvents = (
    Array.from(campusDb.store.campus_referral_events.values()) as Array<Record<string, any>>
  ).filter((e) => e.eventType === "link_click");
  assert.equal(clickEvents.length, 1);
  assert.equal(clickEvents[0].referralCode, "STANFORD9");
  assert.equal(clickEvents[0].referredUserUid, null);
});

test("vercel.json places /api/campus/* and /ref/:code rewrites before /index.html fallback", () => {
  const vercelConfig = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "vercel.json"), "utf8")
  );
  const rewrites: Array<{ source: string; destination: string }> = vercelConfig.rewrites || [];
  const spaIdx = rewrites.findIndex((r) => r.destination === "/index.html");
  const verifyIdx = rewrites.findIndex((r) => r.source === "/api/campus/verify-referral");
  const trackIdx = rewrites.findIndex((r) => r.source === "/api/campus/track-activity");
  const refIdx = rewrites.findIndex((r) => r.source === "/ref/:code");

  assert.ok(spaIdx > 0);
  assert.ok(verifyIdx >= 0 && verifyIdx < spaIdx);
  assert.ok(trackIdx >= 0 && trackIdx < spaIdx);
  assert.ok(refIdx >= 0 && refIdx < spaIdx);
});

test("api/rewards/[action] imports cleanly in Node ESM without firebase-admin/auth or jwks-rsa and handles OPTIONS preflight (204)", async () => {
  const checkedFiles = [
    "api/rewards/[action].ts",
    "server/campusHandlers.ts",
    "server/rewardsService.ts",
    "server/securityUtils.ts",
  ];
  for (const relPath of checkedFiles) {
    const content = fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
    assert.ok(
      !content.includes("firebase-admin/auth"),
      `${relPath} must not import firebase-admin/auth (breaks Vercel Node runtime via jwks-rsa -> jose ERR_REQUIRE_ESM)`
    );
    assert.ok(
      !content.includes("jwks-rsa"),
      `${relPath} must not import jwks-rsa`
    );
  }

  const rewardsModule = await import("../api/rewards/[action].js");
  assert.equal(typeof rewardsModule.default, "function");

  for (const action of ["campus-verify-referral", "campus-track-activity", "campus-ref"]) {
    const req = makeMockReq({
      method: "OPTIONS",
      query: { action },
      url: `/api/rewards/${action}`,
      path: `/api/rewards/${action}`,
      headers: {
        origin: "https://swap-skill1.vercel.app",
      },
    });
    const res = makeMockRes();
    await rewardsModule.default(req, res);
    const out = res._get();
    assert.equal(out.statusCode, 204, `OPTIONS ${action} must return 204 without auth`);
    assert.equal(out.headers["access-control-allow-origin"], "https://swap-skill1.vercel.app");
  }
});

test("handleVerifyCampusReferral & handleTrackCampusActivity return structured JSON 503 when credentials are missing, 401 on invalid token, and 500 on Firestore transaction failure", async () => {
  const prevVercel = process.env.VERCEL;
  const prevSa = process.env.FIREBASE_SERVICE_ACCOUNT;
  const prevEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const prevKey = process.env.FIREBASE_PRIVATE_KEY;

  try {
    process.env.VERCEL = "1";
    delete process.env.FIREBASE_SERVICE_ACCOUNT;
    delete process.env.FIREBASE_CLIENT_EMAIL;
    delete process.env.FIREBASE_PRIVATE_KEY;

    // Missing credentials when no injected campusDb -> clean 503 JSON, never throws
    const missingCredsVerifyRes = makeMockRes();
    await handleVerifyCampusReferral(
      makeMockReq({ body: { referralCode: "MIT2025", attributionSource: "manual_code" } }),
      missingCredsVerifyRes,
      { verifyToken: async () => ({ uid: "u1", email: "u1@example.com" }) }
    );
    assert.equal(missingCredsVerifyRes._get().statusCode, 503);
    assert.equal(missingCredsVerifyRes._get().jsonBody?.code, "CAMPUS_DB_UNAVAILABLE");

    const missingCredsTrackRes = makeMockRes();
    await handleTrackCampusActivity(
      makeMockReq({ body: { eventType: "daily_active" } }),
      missingCredsTrackRes,
      { verifyToken: async () => ({ uid: "u1" }) }
    );
    assert.equal(missingCredsTrackRes._get().statusCode, 503);
    assert.equal(missingCredsTrackRes._get().jsonBody?.code, "CAMPUS_DB_UNAVAILABLE");

    // Invalid / expired token -> clean 401 JSON
    const campusDb = createInMemoryCampusDb({
      ambassadors: {
        amb_1: {
          referralCode: "VALID25",
          status: "active",
          firebaseUid: "amb_uid_1",
          email: "amb@mit.edu",
        },
      },
    });
    const invalidTokenRes = makeMockRes();
    await handleVerifyCampusReferral(
      makeMockReq({
        body: { referralCode: "VALID25", attributionSource: "manual_code" },
        headers: { authorization: "Bearer expired-token" },
      }),
      invalidTokenRes,
      {
        campusDb,
        verifyToken: async () => null,
      }
    );
    assert.equal(invalidTokenRes._get().statusCode, 401);
    assert.equal(invalidTokenRes._get().jsonBody?.code, "UNAUTHORIZED");

    // Firestore transaction failure -> clean 500 JSON, never throws unhandled exception
    const failingDb: any = {
      collection: campusDb.collection.bind(campusDb),
      async runTransaction() {
        throw new Error("Simulated Firestore transaction write failure");
      },
    };
    const txFailRes = makeMockRes();
    await handleVerifyCampusReferral(
      makeMockReq({ body: { referralCode: "VALID25", attributionSource: "manual_code" } }),
      txFailRes,
      {
        campusDb: failingDb,
        verifyToken: async () => ({ uid: "student_tx_fail", email: "txfail@example.com" }),
      }
    );
    assert.equal(txFailRes._get().statusCode, 500);
    assert.equal(txFailRes._get().jsonBody?.code, "INTERNAL_ERROR");
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevSa === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT;
    else process.env.FIREBASE_SERVICE_ACCOUNT = prevSa;
    if (prevEmail === undefined) delete process.env.FIREBASE_CLIENT_EMAIL;
    else process.env.FIREBASE_CLIENT_EMAIL = prevEmail;
    if (prevKey === undefined) delete process.env.FIREBASE_PRIVATE_KEY;
    else process.env.FIREBASE_PRIVATE_KEY = prevKey;
  }
});

test("handleVerifyCampusReferral supports play_install_referrer and manual_code attribution sources with full Dashboard fields", async () => {
  const campusDb = createInMemoryCampusDb({
    ambassadors: {
      amb_play: {
        referralCode: "PLAY2026",
        status: "active",
        firebaseUid: "amb_play_uid",
        email: "playamb@college.edu",
        collegeId: "college_alpha",
      },
    },
  });

  for (const [uid, source] of [
    ["google_user_play", "play_install_referrer"],
    ["email_user_manual", "manual_code"],
  ] as const) {
    const res = makeMockRes();
    await handleVerifyCampusReferral(
      makeMockReq({ body: { referralCode: "PLAY2026", attributionSource: source } }),
      res,
      {
        campusDb,
        verifyToken: async () => ({ uid, email: `${uid}@example.com`, emailVerified: true }),
      }
    );
    assert.equal(res._get().statusCode, 200);
    const attr = campusDb.store.campus_referral_attributions.get(uid);
    assert.ok(attr);
    assert.equal(attr.ambassadorId, "amb_play");
    assert.equal(attr.ambassadorUid, "amb_play_uid");
    assert.equal(attr.ambassadorEmail, "playamb@college.edu");
    assert.equal(attr.referralCode, "PLAY2026");
    assert.equal(attr.referredUserUid, uid);
    assert.equal(attr.attributionSource, source);
    assert.equal(attr.verified, true);
    assert.ok(typeof attr.registeredAt === "string" && attr.registeredAt.length > 0);
    assert.ok(typeof attr.createdAt === "string" && attr.createdAt.length > 0);
    assert.ok(typeof attr.lastActiveAt === "string" && attr.lastActiveAt.length > 0);
  }
});

test("getServiceAccountCredentials parses JSON, double-escaped newlines, double-stringified JSON, base64 JSON, and individual env vars", async () => {
  const { getServiceAccountCredentials } = await import("../server/securityUtils.js");
  const envBackup = {
    FIREBASE_SERVICE_ACCOUNT: process.env.FIREBASE_SERVICE_ACCOUNT,
    FIREBASE_CLIENT_EMAIL: process.env.FIREBASE_CLIENT_EMAIL,
    FIREBASE_PRIVATE_KEY: process.env.FIREBASE_PRIVATE_KEY,
    FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID,
  };

  const samplePemWithEscapes =
    '"-----BEGIN PRIVATE KEY-----\\\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC\\\\n-----END PRIVATE KEY-----\\\\n"';
  const rawKey = "-----BEGIN PRIVATE KEY-----\nTESTBODY\n-----END PRIVATE KEY-----";

  try {
    // 1. Individual FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY with wrapping quotes & \\\\n
    delete process.env.FIREBASE_SERVICE_ACCOUNT;
    process.env.FIREBASE_PROJECT_ID = '"swapskill-abbe1"';
    process.env.FIREBASE_CLIENT_EMAIL = '"firebase-adminsdk@swapskill-abbe1.iam.gserviceaccount.com"';
    process.env.FIREBASE_PRIVATE_KEY = samplePemWithEscapes;

    const fromIndividual = getServiceAccountCredentials();
    assert.ok(fromIndividual);
    assert.equal(fromIndividual.project_id, "swapskill-abbe1");
    assert.equal(
      fromIndividual.client_email,
      "firebase-adminsdk@swapskill-abbe1.iam.gserviceaccount.com"
    );
    assert.ok(fromIndividual.private_key.includes("\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC\n"));
    assert.ok(!fromIndividual.private_key.includes("\\n"));

    // 2. Double-stringified FIREBASE_SERVICE_ACCOUNT JSON
    delete process.env.FIREBASE_CLIENT_EMAIL;
    delete process.env.FIREBASE_PRIVATE_KEY;
    const saObj = {
      project_id: "swapskill-abbe1",
      client_email: "firebase-adminsdk@swapskill-abbe1.iam.gserviceaccount.com",
      private_key: rawKey,
    };
    process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify(JSON.stringify(saObj));
    const fromDoubleJson = getServiceAccountCredentials();
    assert.ok(fromDoubleJson);
    assert.equal(fromDoubleJson.client_email, saObj.client_email);
    assert.equal(fromDoubleJson.private_key, rawKey);

    // 3. Base64-encoded FIREBASE_SERVICE_ACCOUNT
    process.env.FIREBASE_SERVICE_ACCOUNT = Buffer.from(JSON.stringify(saObj), "utf8").toString("base64");
    const fromBase64 = getServiceAccountCredentials();
    assert.ok(fromBase64);
    assert.equal(fromBase64.project_id, "swapskill-abbe1");
    assert.equal(fromBase64.private_key, rawKey);
  } finally {
    for (const [k, v] of Object.entries(envBackup)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("campusReferralService preserves pending attribution on transient 503/network error and retries successfully on app load", async () => {
  const {
    clearPendingReferralAttribution,
    getPendingReferralAttribution,
    retryPendingReferralAttribution,
    savePendingReferralAttribution,
    submitReferralAttribution,
  } = await import("../src/services/campusReferralService.js");
  const { safeLocalStorage } = await import("../src/utils/safeStorage.js");

  const prevFetch = globalThis.fetch;
  await clearPendingReferralAttribution();

  const mockUser: any = {
    uid: "retry_student_uid",
    async getIdToken() {
      return "fresh-mock-id-token";
    },
  };

  try {
    // 1. Simulate transient 503 failure during signup (manual or play_install_referrer)
    let callCount = 0;
    globalThis.fetch = (async () => {
      callCount++;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({ code: "CAMPUS_DB_UNAVAILABLE", error: "Temporarily unavailable" }),
          { status: 503, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ ok: true, attributed: true, referralCode: "RETRY99" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const firstAttempt = await submitReferralAttribution({
      referralCode: "RETRY99",
      attributionSource: "play_install_referrer",
      user: mockUser,
    });
    assert.equal(firstAttempt.ok, false);
    assert.equal(firstAttempt.retryable, true);

    // Pending referral MUST remain stored so App.tsx retry can recover it
    const stillPending = await getPendingReferralAttribution();
    assert.equal(stillPending?.referralCode, "RETRY99");
    assert.equal(stillPending?.attributionSource, "play_install_referrer");

    // Even if user was temporarily cached not-referred, retry clears it and succeeds
    safeLocalStorage.setItem(`swapskill_campus_unreferred_v1_${mockUser.uid}`, String(Date.now()));
    const retryResult = await retryPendingReferralAttribution(mockUser);
    assert.equal(retryResult.attempted, true);
    assert.equal(retryResult.ok, true);
    assert.equal(retryResult.attributed, true);
    assert.equal(callCount, 2);

    // Pending storage MUST be cleared after successful attribution
    const afterSuccess = await getPendingReferralAttribution();
    assert.equal(afterSuccess, null);
    assert.equal(safeLocalStorage.getItem(`swapskill_campus_unreferred_v1_${mockUser.uid}`), null);

    // 2. Permanent 404 INVALID_REFERRAL_CODE clears pending attribution so it won't loop forever
    savePendingReferralAttribution("BADCODE1", "manual_code", true);
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ code: "INVALID_REFERRAL_CODE", error: "Referral code not found." }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      )) as typeof fetch;

    const permanentFail = await retryPendingReferralAttribution(mockUser);
    assert.equal(permanentFail.attempted, true);
    assert.equal(permanentFail.ok, false);
    assert.equal(permanentFail.retryable, false);
    assert.equal(await getPendingReferralAttribution(), null);
  } finally {
    globalThis.fetch = prevFetch;
    await clearPendingReferralAttribution();
  }
});

test("AuthScreen & App.tsx wire Email, Google, and post-verification retry flows cleanly", () => {
  const authScreenSrc = fs.readFileSync(path.join(process.cwd(), "src/components/AuthScreen.tsx"), "utf8");
  const appSrc = fs.readFileSync(path.join(process.cwd(), "src/App.tsx"), "utf8");

  assert.ok(authScreenSrc.includes("savePendingReferralAttribution("));
  assert.ok(authScreenSrc.includes("submitReferralAttribution("));
  assert.ok(authScreenSrc.includes("google-setup-referral-input"));
  assert.ok(authScreenSrc.includes("auth-referral-code-input"));

  const retryIdx = appSrc.indexOf("await retryPendingReferralAttribution(activeUser)");
  const dailyIdx = appSrc.indexOf("await trackDailyActiveIfNeeded(activeUser)");
  assert.ok(retryIdx > 0, "App.tsx must call retryPendingReferralAttribution");
  assert.ok(dailyIdx > retryIdx, "App.tsx must run retryPendingReferralAttribution before trackDailyActiveIfNeeded");
});
