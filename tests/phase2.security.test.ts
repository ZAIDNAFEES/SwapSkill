import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { RETENTION_DAYS, RETENTION_MS, runScheduledRetentionCleanup } from "../server/retentionService.js";
import { handleRetentionCleanup } from "../api/admin/retention-cleanup.js";
import { verifyNonCallPushRelationship } from "../server/notificationsHandlers.js";
import { buildContentSecurityPolicy, buildSecurityHeaders } from "../server/securityUtils.js";

function createFakeRetentionFirestore(initial: Record<string, Array<{ id: string; data: Record<string, any> }>>) {
  const store = new Map<string, Map<string, Record<string, any>>>();
  for (const [coll, docs] of Object.entries(initial)) {
    const map = new Map<string, Record<string, any>>();
    for (const d of docs) {
      map.set(d.id, { ...d.data });
    }
    store.set(coll, map);
  }

  const db: any = {
    collection(name: string) {
      const map = store.get(name) || new Map<string, Record<string, any>>();
      store.set(name, map);
      return {
        async get() {
          return {
            docs: Array.from(map.entries()).map(([id, data]) => ({
              id,
              data: () => data,
              ref: { __coll: name, __id: id },
            })),
          };
        },
      };
    },
    batch() {
      const ops: Array<{ coll: string; id: string }> = [];
      return {
        delete(ref: { __coll: string; __id: string }) {
          ops.push({ coll: ref.__coll, id: ref.__id });
        },
        async commit() {
          for (const op of ops) {
            store.get(op.coll)?.delete(op.id);
          }
        },
      };
    },
  };

  return { db, store };
}

function makeRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: any = null;
  const res: any = {
    setHeader(k: string, v: string) {
      headers[k] = String(v);
      return this;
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
  };
  return { res, headers, getStatus: () => statusCode, getBody: () => body };
}

test("Retention: purges 180d+ loginLogs & resolved reports while preserving open reports, deletedUsers, rewardLedger", async () => {
  assert.equal(RETENTION_DAYS, 180);
  const nowMs = Date.UTC(2026, 11, 27, 0, 0, 0);
  const expiredMs = nowMs - RETENTION_MS - 1_000;
  const freshMs = nowMs - 30 * 24 * 60 * 60 * 1000;

  const { db, store } = createFakeRetentionFirestore({
    loginLogs: [
      { id: "log_old", data: { userId: "u1", timestamp: expiredMs } },
      { id: "log_recent", data: { userId: "u1", createdAt: freshMs } },
    ],
    reports: [
      { id: "rep_resolved_old", data: { status: "resolved", resolvedAt: expiredMs, createdAt: expiredMs } },
      { id: "rep_resolved_recent", data: { status: "closed", resolvedAt: freshMs, createdAt: expiredMs } },
      { id: "rep_open_old", data: { status: "open", createdAt: expiredMs } },
    ],
    deletedUsers: [{ id: "del_1", data: { uid: "u_del", deletedAt: expiredMs } }],
    rewardLedger: [{ id: "sess_1", data: { sessionId: "s1", awardedAt: expiredMs } }],
  });

  const summary = await runScheduledRetentionCleanup({ dbs: [db], nowMs });
  assert.equal(summary.deletedLoginLogs, 1);
  assert.equal(summary.deletedResolvedReports, 1);
  assert.equal(summary.preservedOpenReports, 1);

  assert.equal(store.get("loginLogs")?.has("log_old"), false);
  assert.equal(store.get("loginLogs")?.has("log_recent"), true);
  assert.equal(store.get("reports")?.has("rep_resolved_old"), false);
  assert.equal(store.get("reports")?.has("rep_resolved_recent"), true);
  assert.equal(store.get("reports")?.has("rep_open_old"), true);
  assert.equal(store.get("deletedUsers")?.has("del_1"), true);
  assert.equal(store.get("rewardLedger")?.has("sess_1"), true);
});

test("Retention endpoint: requires CRON_SECRET or verified admin, runs cleanup cleanly", async () => {
  const prevSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "test-cron-secret-value";
  try {
    const unauth = makeRes();
    await handleRetentionCleanup({ method: "POST", headers: {}, body: {} }, unauth.res, {
      dbs: [],
    });
    assert.equal(unauth.getStatus(), 401);

    const { db, store } = createFakeRetentionFirestore({
      loginLogs: [{ id: "expired", data: { timestamp: Date.now() - RETENTION_MS - 5000 } }],
      reports: [],
    });
    const authed = makeRes();
    await handleRetentionCleanup(
      {
        method: "POST",
        headers: { authorization: "Bearer test-cron-secret-value" },
        body: {},
      },
      authed.res,
      { dbs: [db] }
    );
    assert.equal(authed.getStatus(), 200);
    assert.equal(authed.getBody()?.ok, true);
    assert.equal(authed.getBody()?.deletedLoginLogs, 1);
    assert.equal(store.get("loginLogs")?.size, 0);
  } finally {
    if (prevSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevSecret;
  }
});

test("Push notification verifier: blocks canonical chat pushes when no conversation/chat doc exists", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: false, status: 404, json: async () => null })) as any;
  try {
    const res = await verifyNonCallPushRelationship({
      authUser: { uid: "alice", emailVerified: true },
      recipientUserId: "bob",
      pushType: "chat",
      data: { chatId: "alice_bob" },
      oauth: { token: "tok", projectId: "demo-test" },
      candidateDbIds: ["(default)"],
    });
    assert.equal(res.allowed, false);
    assert.equal(res.statusCode, 403);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Security headers & CSP: safe prod script-src, AI Studio frame-ancestors, no inline script in index.html", () => {
  const prodCsp = buildContentSecurityPolicy(true);
  const scriptSrcDirective = prodCsp.split(";").find((d) => d.trim().startsWith("script-src")) || "";
  assert.equal(scriptSrcDirective.includes("'unsafe-inline'"), false);
  assert.equal(scriptSrcDirective.includes("'unsafe-eval'"), false);
  assert.match(prodCsp, /frame-ancestors 'self' https:\/\/aistudio\.google\.com https:\/\/\*\.aistudio\.google\.com https:\/\/\*\.google\.com https:\/\/\*\.googleusercontent\.com/);

  const headers = buildSecurityHeaders(true);
  assert.equal("X-Frame-Options" in headers, false);
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.equal(headers["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.match(headers["Strict-Transport-Security"], /max-age=31536000/);
  assert.equal(headers["Cross-Origin-Opener-Policy"], "same-origin-allow-popups");
  assert.match(headers["Permissions-Policy"], /camera=\(self\)/);

  const indexHtml = fs.readFileSync(path.join(process.cwd(), "index.html"), "utf8");
  const inlineScripts = [...indexHtml.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(
    ([, attrs, body]) => !/\bsrc=/.test(attrs) && body.trim().length > 0
  );
  assert.equal(inlineScripts.length, 0);
  assert.equal(fs.existsSync(path.join(process.cwd(), "public", "boot.js")), true);

  const vercelJson = JSON.parse(fs.readFileSync(path.join(process.cwd(), "vercel.json"), "utf8"));
  assert.ok(Array.isArray(vercelJson.crons) && vercelJson.crons.some((c: any) => c.path === "/api/admin/retention-cleanup"));
  assert.ok(Array.isArray(vercelJson.headers) && vercelJson.headers.length > 0);
});
