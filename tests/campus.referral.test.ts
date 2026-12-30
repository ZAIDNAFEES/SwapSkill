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
