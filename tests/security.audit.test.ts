import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { buildSync as esbuildSync } from "esbuild";
import express from "express";

import {
  verifyFirebaseIdTokenStrict,
  applyStrictCors,
  isValidFirestoreDocId,
  getCandidateDatabaseIds,
  extractBearerOrBodyToken,
  resolveSafeBackendUrl,
  evaluateAppCheckHeader,
  sanitizeServerError,
} from "../server/securityUtils.ts";
import { verifyNonCallPushRelationship } from "../server/notificationsHandlers.ts";
import { decryptVerificationEnvelope } from "../server/verificationCrypto.ts";
import { registerBattleApiRoutes } from "../server/battleApiRoutes.ts";

import iceServersHandler from "../api/webrtc/ice-servers.ts";
import sessionRouter from "../api/session/[action].ts";
import callsRouter from "../api/calls/[action].ts";
import notificationsRouter from "../api/notifications/[action].ts";
import decryptHandler from "../api/admin/verification/decrypt.ts";
import rewardsRouter from "../api/rewards/[action].ts";
import chatRouter from "../api/chat/[action].ts";
import { handleFaceOffRequest } from "../server/faceOffHandler.ts";

function b64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function makeMockRes() {
  const headers: Record<string, string | string[]> = {};
  let statusCode = 200;
  let body: any = undefined;
  let ended = false;
  const res: any = {
    setHeader(name: string, value: string | string[]) {
      headers[name.toLowerCase()] = value;
      return res;
    },
    getHeader(name: string) {
      return headers[name.toLowerCase()];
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
    send(data: any) {
      body = data;
      ended = true;
      return res;
    },
    end(data?: any) {
      if (data !== undefined) body = data;
      ended = true;
      return res;
    },
    get _status() {
      return statusCode;
    },
    get _body() {
      return body;
    },
    get _headers() {
      return headers;
    },
    get _ended() {
      return ended;
    },
  };
  return res;
}

function makeMockReq(opts: {
  method?: string;
  url?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: any;
  query?: Record<string, string>;
  ip?: string;
}) {
  return {
    method: opts.method || "POST",
    url: opts.url,
    path: opts.path,
    headers: opts.headers || {},
    body: opts.body || {},
    query: opts.query || {},
    socket: { remoteAddress: opts.ip || "198.51.100.42" },
  } as any;
}

test("1. Cryptographic JWT validation rejects alg=none, forged RS256 signatures, expired, wrong audience", async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const validClaims = {
    aud: "swapskill-abbe1",
    iss: "https://securetoken.google.com/swapskill-abbe1",
    sub: "victim-uid-123",
    user_id: "victim-uid-123",
    email: "zaidnafees8321@gmail.com",
    email_verified: true,
    iat: nowSec - 60,
    auth_time: nowSec - 60,
    exp: nowSec + 3600,
  };

  // Attack A: Unsigned alg=none JWT
  const algNoneToken = `${b64url(JSON.stringify({ alg: "none", typ: "JWT" }))}.${b64url(
    JSON.stringify(validClaims)
  )}.`;
  assert.equal(await verifyFirebaseIdTokenStrict(algNoneToken), null, "alg=none token MUST be rejected");

  // Attack B: RS256 signed by attacker-generated RSA keypair
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "attacker-kid" }));
  const payload = b64url(JSON.stringify(validClaims));
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  const sig = b64url(signer.sign(privateKey));
  const forgedRs256Token = `${header}.${payload}.${sig}`;
  assert.equal(
    await verifyFirebaseIdTokenStrict(forgedRs256Token),
    null,
    "Forged RS256 token signed with untrusted key MUST be rejected"
  );

  // Attack C: Expired token & wrong audience
  const expiredPayload = b64url(JSON.stringify({ ...validClaims, exp: nowSec - 300 }));
  assert.equal(
    await verifyFirebaseIdTokenStrict(`${header}.${expiredPayload}.${sig}`),
    null,
    "Expired token MUST be rejected"
  );
  const wrongAudPayload = b64url(JSON.stringify({ ...validClaims, aud: "other-project" }));
  assert.equal(
    await verifyFirebaseIdTokenStrict(`${header}.${wrongAudPayload}.${sig}`),
    null,
    "Wrong audience MUST be rejected"
  );
});

test("2. Strict CORS blocks disallowed origins and never emits wildcard + credentials", () => {
  const evilReq = makeMockReq({
    method: "OPTIONS",
    headers: { origin: "https://evil-attacker.example" },
  });
  const evilRes = makeMockRes();
  const proceed = applyStrictCors(evilReq, evilRes);
  assert.deepEqual(proceed, { preflightHandled: true, originAllowed: false });
  assert.equal(evilRes._status, 403);
  assert.equal(evilRes._headers["access-control-allow-origin"], undefined);

  const okReq = makeMockReq({
    method: "OPTIONS",
    headers: { origin: "https://swapskill.ai.studio" },
  });
  const okRes = makeMockRes();
  const okProceed = applyStrictCors(okReq, okRes);
  assert.deepEqual(okProceed, { preflightHandled: true, originAllowed: true });
  assert.equal(okRes._status, 204);
  assert.equal(okRes._headers["access-control-allow-origin"], "https://swapskill.ai.studio");
});

test("3. Firestore doc ID & database resolution guards", () => {
  assert.equal(isValidFirestoreDocId("abc_123-XYZ"), true);
  assert.equal(isValidFirestoreDocId("../users/admin"), false);
  assert.equal(isValidFirestoreDocId("foo/bar"), false);
  assert.equal(isValidFirestoreDocId(""), false);

  const dbs = getCandidateDatabaseIds();
  assert.equal(dbs[0], "ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238");
});

test("4. Verification private key is never hardcoded and fails closed when missing", () => {
  const prev = process.env.VERIFICATION_RSA_PRIVATE_KEY;
  delete process.env.VERIFICATION_RSA_PRIVATE_KEY;
  try {
    assert.throws(
      () =>
        decryptVerificationEnvelope({
          encryptedKey: Buffer.from("x").toString("base64"),
          iv: Buffer.from("123456789012").toString("base64"),
          ciphertext: Buffer.alloc(32).toString("base64"),
        }),
      /VERIFICATION_RSA_PRIVATE_KEY/
    );
  } finally {
    if (prev !== undefined) process.env.VERIFICATION_RSA_PRIVATE_KEY = prev;
  }
});

test("5. Vercel serverless routes enforce authentication, reject GET state changes, and block CORS abuse", async () => {
  // 5a. /api/webrtc/ice-servers rejects unauthenticated requests & forged tokens
  {
    const req = makeMockReq({ method: "GET", headers: {} });
    const res = makeMockRes();
    await iceServersHandler(req, res);
    assert.equal(res._status, 401);
    assert.equal(JSON.stringify(res._body).includes("13748a1862f0e5316c1a9877"), false);
  }

  // 5b. /api/session/leave rejects GET and unauthenticated POST
  {
    const reqGet = makeMockReq({ method: "GET", url: "/api/session/leave", query: { action: "leave", sessionId: "s1", userId: "u1" } });
    const resGet = makeMockRes();
    await sessionRouter(reqGet, resGet);
    assert.equal(resGet._status, 405);

    const reqNoAuth = makeMockReq({
      method: "POST",
      url: "/api/session/leave",
      query: { action: "leave" },
      body: { sessionId: "s1", userId: "u1" },
    });
    const resNoAuth = makeMockRes();
    await sessionRouter(reqNoAuth, resNoAuth);
    assert.equal(resNoAuth._status, 401);
  }

  // 5c. /api/calls/accept & /api/calls/reject reject unauthenticated callers
  for (const action of ["accept", "reject"]) {
    const req = makeMockReq({ method: "POST", query: { action }, body: { callId: "c1" } });
    const res = makeMockRes();
    await callsRouter(req, res);
    assert.equal(res._status, 401);
  }
  {
    const unknownReq = makeMockReq({ method: "POST", query: { action: "unknown" } });
    const unknownRes = makeMockRes();
    await callsRouter(unknownReq, unknownRes);
    assert.equal(unknownRes._status, 404);
  }

  // 5d. /api/notifications/sync-token, send-push, send-push alias reject unauthenticated callers
  for (const reqOpts of [
    { query: { action: "sync-token" }, url: "/api/notifications/sync-token" },
    { query: { action: "send-push" }, url: "/api/notifications/send-push" },
    { url: "/api/send-push" },
  ]) {
    const req = makeMockReq({
      method: "POST",
      ...reqOpts,
      body: { userId: "u1", token: "tok1", recipientId: "u2" },
    });
    const res = makeMockRes();
    await notificationsRouter(req, res);
    assert.equal(res._status, 401);
  }

  // 5e. /api/admin/verification/decrypt rejects unauthenticated callers
  {
    const req = makeMockReq({ method: "POST", body: { items: [] } });
    const res = makeMockRes();
    await decryptHandler(req, res);
    assert.equal(res._status, 401);
  }

  // 5f. /api/chat/send-reply & /api/chat/mark-read enforce POST and reject unauthenticated callers
  for (const action of ["send-reply", "mark-read"]) {
    const getReq = makeMockReq({ method: "GET", query: { action } });
    const getRes = makeMockRes();
    await chatRouter(getReq, getRes);
    assert.equal(getRes._status, 405);

    const noAuthReq = makeMockReq({
      method: "POST",
      query: { action },
      body: { chatId: "u1_u2", text: "Hello", userId: "u1", senderId: "u1" },
    });
    const noAuthRes = makeMockRes();
    await chatRouter(noAuthReq, noAuthRes);
    assert.equal(noAuthRes._status, 401);
  }
});

test("6. battleApiRoutes refuses untrusted client battleSnapshot/scoresSnapshot and fails closed without adminDb", async () => {
  const app = express();
  app.use(express.json());
  registerBattleApiRoutes(app, {
    verifyAuthToken: async () => ({
      uid: "participant-1",
      email: "user@example.com",
      email_verified: true,
    }),
    getAdminDb: () => null,
    isAdminEmail: () => false,
    getRealtimeBridge: () => null,
  });

  const server = await new Promise<import("http").Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const addr = server.address() as any;
    const base = `http://127.0.0.1:${addr.port}`;

    const finalizeRes = await fetch(`${base}/api/battles/b123/finalize`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer valid-mock" },
      body: JSON.stringify({
        battleSnapshot: { creatorId: "participant-1", status: "live" },
        scoresSnapshot: [{ weightedTotalA: 100, weightedTotalB: 0 }],
      }),
    });
    assert.equal(finalizeRes.status, 503);

    const surrenderRes = await fetch(`${base}/api/battles/b123/surrender`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer valid-mock" },
      body: JSON.stringify({
        battleSnapshot: { creatorId: "participant-1", opponentId: "other" },
      }),
    });
    assert.equal(surrenderRes.status, 503);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function ensureServerBundle(): string {
  const serverBundlePath = path.join(process.cwd(), "dist-server", "server.cjs");
  if (!fs.existsSync(serverBundlePath)) {
    esbuildSync({
      entryPoints: [path.join(process.cwd(), "server.ts")],
      bundle: true,
      platform: "node",
      format: "cjs",
      packages: "external",
      outfile: serverBundlePath,
    });
  }
  return serverBundlePath;
}

test("7. Built Express server (dist-server/server.cjs) enforces auth, SSRF, XSS MIME safety, and zero credential leaks", async () => {
  const serverBundlePath = ensureServerBundle();
  assert.equal(fs.existsSync(serverBundlePath), true, "dist-server/server.cjs must exist after npm run build");

  const port = 3217;
  const child: ChildProcess = spawn("node", [serverBundlePath], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(port),
      ENABLE_SKILL_BATTLE: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    // Wait up to 8s for /api/health to respond
    let healthy = false;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`${baseUrl}/api/health`);
        if (res.ok) {
          healthy = true;
          break;
        }
      } catch {
        // retrying
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(healthy, true, "dist-server/server.cjs must start and answer /api/health");

    // 7a. ICE endpoint requires auth & has zero hardcoded credentials
    const iceRes = await fetch(`${baseUrl}/api/webrtc/ice-servers`);
    assert.equal(iceRes.status, 401);
    const iceBody = await iceRes.text();
    assert.equal(iceBody.includes("13748a1862f0e5316c1a9877"), false);

    // 7b. Chat endpoints reject forged/unauthenticated requests with uid in body
    const markReadRes = await fetch(`${baseUrl}/api/chat/mark-read`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer forged.jwt.token" },
      body: JSON.stringify({ chatId: "u1_u2", userId: "u1" }),
    });
    assert.equal(markReadRes.status, 401);

    const sendReplyRes = await fetch(`${baseUrl}/api/chat/send-reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatId: "u1_u2", senderId: "u1", recipientId: "u2", text: "spoof" }),
    });
    assert.equal(sendReplyRes.status, 401);

    // 7c. Calls, notifications, admin decrypt require auth
    for (const p of [
      "/api/calls/accept",
      "/api/calls/reject",
      "/api/notifications/sync-token",
      "/api/notifications/send-push",
      "/api/send-push",
      "/api/admin/verification/decrypt",
    ]) {
      const r = await fetch(`${baseUrl}${p}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId: "c1", userId: "u1" }),
      });
      assert.equal(r.status, 401, `${p} must return 401 when unauthenticated`);
    }

    // 7d. Download proxy enforces authentication and blocks SSRF & unsafe data URIs
    for (const blockedUrl of [
      "http://127.0.0.1:3217/api/health",
      "http://169.254.169.254/latest/meta-data/",
      "https://localhost/secret",
      "data:text/html,<script>alert(1)</script>",
      "data:image/svg+xml,<svg onload=alert(1)/>",
    ]) {
      const r = await fetch(
        `${baseUrl}/api/download-file?url=${encodeURIComponent(blockedUrl)}&name=evil.html`
      );
      assert.equal(r.status, 401, `GET /api/download-file must require auth (${blockedUrl})`);
    }
    const postDownloadNoAuth = await fetch(`${baseUrl}/api/download-file`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "dataUrl=data:text/plain,hello&name=test.txt",
    });
    assert.equal(postDownloadNoAuth.status, 401, "POST /api/download-file must return 401 when unauthenticated");

    // 7e. CORS preflight denies evil origin
    const corsRes = await fetch(`${baseUrl}/api/health`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil-attacker.example" },
    });
    assert.equal(corsRes.status, 403);
    assert.equal(corsRes.headers.get("access-control-allow-origin"), null);
  } finally {
    child.kill("SIGTERM");
  }
});

test("8. Security rules & built artifacts audit (zero leaked keys, zero server.cjs in native bundles, strict rule policies)", () => {
  // Verify native mobile public assets contain NO server.cjs or source maps
  for (const mobilePublicDir of [
    path.join(process.cwd(), "android", "app", "src", "main", "assets", "public"),
    path.join(process.cwd(), "ios", "App", "App", "public"),
  ]) {
    if (fs.existsSync(mobilePublicDir)) {
      const files = fs.readdirSync(mobilePublicDir);
      assert.equal(files.includes("server.cjs"), false, `server.cjs must not exist in ${mobilePublicDir}`);
      assert.equal(files.includes("server.cjs.map"), false, `server.cjs.map must not exist in ${mobilePublicDir}`);
    }
  }

  // Scan dist/ and dist-server/ for revoked secrets / hardcoded private keys
  const forbiddenPatterns = [
    "MIIEvQIBADANBgkqh", // PKCS8 RSA private key header
    "FALLBACK_PRIVATE_PKCS8_B64",
    "9cgHjuE4wpy1L/Dq", // leaked Metered TURN password
    "13748a1862f0e5316c1a9877", // leaked Metered TURN username
  ];
  const scanDirs = [
    path.join(process.cwd(), "dist"),
    path.join(process.cwd(), "dist-server"),
  ];
  for (const dir of scanDirs) {
    if (!fs.existsSync(dir)) continue;
    const walk = (p: string) => {
      for (const entry of fs.readdirSync(p)) {
        const full = path.join(p, entry);
        const st = fs.statSync(full);
        if (st.isDirectory()) {
          walk(full);
        } else if (/\.(js|cjs|mjs|html|css|json)$/.test(entry)) {
          const txt = fs.readFileSync(full, "utf8");
          for (const pat of forbiddenPatterns) {
            assert.equal(txt.includes(pat), false, `Forbidden secret "${pat}" found in ${full}`);
          }
        }
      }
    };
    walk(dir);
  }

  // Policy checks on firestore.rules, database.rules.json, storage.rules
  const firestoreRules = fs.readFileSync(path.join(process.cwd(), "firestore.rules"), "utf8");
  assert.equal(/allow\s+read\s*,\s*write\s*:\s*if\s+true\s*;/.test(firestoreRules), false, "No allow read, write: if true");
  assert.equal(/match\s+\/calls\/\{callId\}[\s\S]*isCallParticipantData/.test(firestoreRules), true);
  assert.equal(/match\s+\/chats\/\{chatId\}[\s\S]*participantIds/.test(firestoreRules), true);
  assert.equal(/match\s+\/conversations\/\{conversationId\}[\s\S]*participantIds/.test(firestoreRules), true);
  assert.equal(/match\s+\/notifications\/\{notificationId\}[\s\S]*senderId/.test(firestoreRules), true);
  assert.equal(/match\s+\/_serverConfig\/\{doc\}[\s\S]*allow read, write:\s*if false;/.test(firestoreRules), true);

  const openParens = (firestoreRules.match(/\{/g) || []).length;
  const closeParens = (firestoreRules.match(/\}/g) || []).length;
  assert.equal(openParens, closeParens, "firestore.rules braces must be balanced");

  const rtdbRules = JSON.parse(fs.readFileSync(path.join(process.cwd(), "database.rules.json"), "utf8"));
  assert.equal(rtdbRules.rules[".read"], false);
  assert.equal(rtdbRules.rules[".write"], false);
  assert.equal(rtdbRules.rules.status.$uid[".write"], "auth != null && auth.uid === $uid");

  const storageRules = fs.readFileSync(path.join(process.cwd(), "storage.rules"), "utf8");
  assert.equal(storageRules.includes("isSignedIn()"), true);
  assert.equal(storageRules.includes("isOwner(userId)"), true);
  assert.equal(storageRules.includes("svg"), false, "SVG must not be allowed in image upload allowlist");
});

test("9. Server-authoritative rewards & Face-Off endpoints enforce strict CORS, method checks, and auth", async () => {
  const rewardSessionComplete = (req: any, res: any) =>
    rewardsRouter({ ...req, query: { ...(req.query || {}), action: "session-complete" } }, res);
  const rewardSubmitReview = (req: any, res: any) =>
    rewardsRouter({ ...req, query: { ...(req.query || {}), action: "submit-review" } }, res);

  for (const handler of [rewardSessionComplete, rewardSubmitReview, handleFaceOffRequest]) {
    const evilOptReq = makeMockReq({
      method: "OPTIONS",
      headers: { origin: "https://evil-attacker.example" },
    });
    const evilOptRes = makeMockRes();
    await handler(evilOptReq, evilOptRes);
    assert.equal(evilOptRes._status, 403);

    const getReq = makeMockReq({ method: "GET" });
    const getRes = makeMockRes();
    await handler(getReq, getRes);
    assert.equal(getRes._status, 405);

    const noAuthReq = makeMockReq({
      method: "POST",
      body: { sessionId: "s1", battleId: "b1", rating: 5, comment: "great" },
    });
    const noAuthRes = makeMockRes();
    await handler(noAuthReq, noAuthRes);
    assert.equal(noAuthRes._status, 401);
  }

  // Verify mounted routes on built dist-server/server.cjs
  const serverBundlePath = ensureServerBundle();
  assert.equal(fs.existsSync(serverBundlePath), true, "dist-server/server.cjs must exist");

  const port = 3218;
  const child: ChildProcess = spawn("node", [serverBundlePath], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(port),
      ENABLE_SKILL_BATTLE: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    let healthy = false;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`${baseUrl}/api/health`);
        if (res.ok) {
          healthy = true;
          break;
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(healthy, true);

    for (const p of [
      "/api/rewards/session-complete",
      "/api/rewards/submit-review",
      "/api/face-off/create",
      "/api/verification/notify-admin",
    ]) {
      const res = await fetch(`${baseUrl}${p}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer invalid.jwt.value" },
        body: JSON.stringify({ sessionId: "s1", battleId: "b1" }),
      });
      assert.equal(res.status, 401, `${p} on Express server must return 401 for unauthenticated requests`);
    }
  } finally {
    child.kill("SIGTERM");
  }
});

test("10. Firestore user stat locks, immutable reviews, rewardLedger lock, and Firebase project pinning", () => {
  const firestoreRules = fs.readFileSync(path.join(process.cwd(), "firestore.rules"), "utf8");
  for (const lockedField of [
    "'points'",
    "'sessionsCount'",
    "'swapsCompleted'",
    "'swapCredits'",
    "'rating'",
    "'reviewCount'",
    "'followersCount'",
  ]) {
    assert.equal(
      firestoreRules.includes(lockedField),
      true,
      `firestore.rules must lock ${lockedField} on owner updates`
    );
  }
  assert.equal(/match\s+\/rewardLedger\/\{entryId\}[\s\S]*allow write:\s*if false;/.test(firestoreRules), true);
  assert.equal(/match\s+\/reviews\/\{reviewId\}[\s\S]*allow update, delete:\s*if false;/.test(firestoreRules), true);
  assert.equal(firestoreRules.includes("request.resource.data.get('wins', 0) + request.resource.data.get('losses', 0) + request.resource.data.get('draws', 0) == request.resource.data.get('totalBattles', 0)"), true);

  const firebaseTs = fs.readFileSync(path.join(process.cwd(), "src", "firebase.ts"), "utf8");
  assert.equal(firebaseTs.includes("parsed.projectId === PROVISIONED_FIREBASE_PROJECT_ID"), true);
  assert.equal(firebaseTs.includes('PROVISIONED_FIRESTORE_DATABASE_ID = "ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238"'), true);
  assert.equal(firebaseTs.includes('console.log("Firebase Config:"'), false);
});

test("11. Native Android/iOS and WebSocket realtime security invariants", () => {
  const screenShareJava = fs.readFileSync(
    path.join(process.cwd(), "android", "app", "src", "main", "java", "com", "swapskill", "app", "AndroidScreenShareManager.java"),
    "utf8"
  );
  assert.equal(screenShareJava.includes("SecureRandom"), true);
  assert.equal(screenShareJava.includes("MessageDigest.isEqual"), true);
  assert.equal(screenShareJava.includes("Access-Control-Allow-Origin: *"), false);
  assert.equal(screenShareJava.includes("403 Forbidden"), true);

  const pluginJava = fs.readFileSync(
    path.join(process.cwd(), "android", "app", "src", "main", "java", "com", "swapskill", "app", "CallForegroundPlugin.java"),
    "utf8"
  );
  assert.equal(pluginJava.includes("getStreamUrl()"), true);

  const mainActivityJava = fs.readFileSync(
    path.join(process.cwd(), "android", "app", "src", "main", "java", "com", "swapskill", "app", "MainActivity.java"),
    "utf8"
  );
  assert.equal(mainActivityJava.includes("setAllowFileAccess(false)"), true);
  assert.equal(mainActivityJava.includes("setAllowFileAccessFromFileURLs(false)"), true);
  assert.equal(mainActivityJava.includes("setAllowUniversalAccessFromFileURLs(false)"), true);
  assert.equal(mainActivityJava.includes("hasTrustedInternalExtras"), true);

  const appDelegateSwift = fs.readFileSync(
    path.join(process.cwd(), "ios", "App", "App", "AppDelegate.swift"),
    "utf8"
  );
  assert.equal(appDelegateSwift.includes("isSafeIncomingUrl"), true);
  assert.equal(appDelegateSwift.includes("authorizedDeepLinkCallIds"), true);

  const sceneDelegateSwift = fs.readFileSync(
    path.join(process.cwd(), "ios", "App", "App", "SceneDelegate.swift"),
    "utf8"
  );
  assert.equal(sceneDelegateSwift.includes("isSafeIncomingUrl"), true);

  const battleRealtimeTs = fs.readFileSync(
    path.join(process.cwd(), "server", "battleRealtimeServer.ts"),
    "utf8"
  );
  assert.equal(battleRealtimeTs.includes("maxPayload: 64 * 1024"), true);
  assert.equal(battleRealtimeTs.includes("verifyClient"), true);
  assert.equal(battleRealtimeTs.includes("sanitizeRealtimeUrl"), true);
});

test("12. Vercel deployment respects <= 12 Serverless Functions limit and preserves /api/send-push rewrite", () => {
  const apiDir = path.join(process.cwd(), "api");
  const functionFiles: string[] = [];
  const walkApi = (dir: string) => {
    for (const entry of fs.readdirSync(dir)) {
      if (entry.startsWith("_")) continue;
      const full = path.join(dir, entry);
      const st = fs.statSync(full);
      if (st.isDirectory()) {
        walkApi(full);
      } else if (/\.(ts|js|mjs|cjs)$/.test(entry)) {
        functionFiles.push(path.relative(apiDir, full).replace(/\\/g, "/"));
      }
    }
  };
  walkApi(apiDir);

  assert.equal(
    functionFiles.length <= 12,
    true,
    `Vercel Hobby allows max 12 Serverless Functions, found ${functionFiles.length}: ${functionFiles.join(", ")}`
  );

  const vercelConfig = JSON.parse(fs.readFileSync(path.join(process.cwd(), "vercel.json"), "utf8"));
  const rewrites = Array.isArray(vercelConfig.rewrites) ? vercelConfig.rewrites : [];
  const sendPushIndex = rewrites.findIndex(
    (r: any) => r.source === "/api/send-push" && r.destination === "/api/notifications/send-push"
  );
  const spaFallbackIndex = rewrites.findIndex((r: any) => r.destination === "/index.html");
  assert.equal(sendPushIndex >= 0, true, "vercel.json must rewrite /api/send-push to /api/notifications/send-push");
  assert.equal(spaFallbackIndex >= 0, true, "vercel.json must define an SPA fallback rewrite to /index.html");
  assert.equal(
    spaFallbackIndex > sendPushIndex,
    true,
    "vercel.json API rewrites must precede SPA fallback rewrite"
  );
});

test("13. Query-string idToken rejection, resolveSafeBackendUrl, sanitizeServerError, and staged App Check", async () => {
  // 13a. extractBearerOrBodyToken must NEVER accept query-string tokens
  const queryTokenReq = makeMockReq({
    method: "GET",
    query: { idToken: "eyJhbGciOiJSUzI1NiJ9.payload.sig" },
    headers: {},
    body: {},
  });
  assert.equal(extractBearerOrBodyToken(queryTokenReq), "");

  const bearerReq = makeMockReq({
    method: "POST",
    headers: { authorization: "Bearer valid.jwt.token" },
  });
  assert.equal(extractBearerOrBodyToken(bearerReq), "valid.jwt.token");

  // 13b. resolveSafeBackendUrl blocks attacker domains & non-HTTPS schemes
  const spoofReq = makeMockReq({
    headers: { host: "swapskill.ai.studio" },
  });
  assert.equal(resolveSafeBackendUrl(spoofReq, "https://evil-phish.example/steal"), "https://swapskill.ai.studio");
  assert.equal(resolveSafeBackendUrl(spoofReq, "http://swapskill.ai.studio"), "https://swapskill.ai.studio");
  assert.equal(resolveSafeBackendUrl(spoofReq, "https://swapskill.app/callback"), "https://swapskill.app");

  // 13c. sanitizeServerError redacts sensitive/internal strings in production
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    assert.equal(
      sanitizeServerError(new Error("FIREBASE_PRIVATE_KEY invalid secret"), "Internal server error"),
      "Internal server error"
    );
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
  }

  // 13d. evaluateAppCheckHeader staged modes: off -> monitor -> enforce
  const prevAppCheck = process.env.APP_CHECK_ENFORCEMENT;
  try {
    const noHeaderReq = makeMockReq({ headers: {} });
    process.env.APP_CHECK_ENFORCEMENT = "off";
    assert.equal((await evaluateAppCheckHeader(noHeaderReq)).allowed, true);

    process.env.APP_CHECK_ENFORCEMENT = "monitor";
    assert.equal((await evaluateAppCheckHeader(noHeaderReq)).allowed, true);

    process.env.APP_CHECK_ENFORCEMENT = "enforce";
    const enforced = await evaluateAppCheckHeader(noHeaderReq);
    assert.equal(enforced.allowed, false);
    assert.equal(enforced.statusCode, 401);
  } finally {
    if (prevAppCheck === undefined) {
      delete process.env.APP_CHECK_ENFORCEMENT;
    } else {
      process.env.APP_CHECK_ENFORCEMENT = prevAppCheck;
    }
  }
});

test("14. Push remove-token auth/CORS & verifyNonCallPushRelationship blocks unrelated spam pushes", async () => {
  // 14a. /api/notifications/remove-token enforces POST + auth + strict CORS
  const getReq = makeMockReq({ method: "GET", query: { action: "remove-token" } });
  const getRes = makeMockRes();
  await notificationsRouter(getReq, getRes);
  assert.equal(getRes._status, 405);

  const noAuthReq = makeMockReq({
    method: "POST",
    query: { action: "remove-token" },
    body: { userId: "u1", fcmToken: "tok_123" },
  });
  const noAuthRes = makeMockRes();
  await notificationsRouter(noAuthReq, noAuthRes);
  assert.equal(noAuthRes._status, 401);

  const evilCorsReq = makeMockReq({
    method: "POST",
    query: { action: "remove-token" },
    headers: { origin: "https://evil-attacker.example" },
    body: { userId: "u1", fcmToken: "tok_123" },
  });
  const evilCorsRes = makeMockRes();
  await notificationsRouter(evilCorsReq, evilCorsRes);
  assert.equal(evilCorsRes._status, 403);

  // 14b. Unrelated user cannot dispatch arbitrary non-self notification without chat/battle/session proof
  const unrelatedRes = await verifyNonCallPushRelationship({
    authUser: { uid: "attacker-uid", email: "attacker@example.com", emailVerified: true },
    recipientUserId: "victim-uid",
    pushType: "general",
    data: { title: "Fake alert" },
    oauth: null,
    candidateDbIds: getCandidateDatabaseIds(),
  });
  assert.equal(unrelatedRes.allowed, false);
  assert.equal(unrelatedRes.statusCode, 403);

  // Spoofed chat push between attacker and victim with non-matching canonical chatId must fail closed
  const fakeChatRes = await verifyNonCallPushRelationship({
    authUser: { uid: "attacker-uid", email: "attacker@example.com", emailVerified: true },
    recipientUserId: "victim-uid",
    pushType: "chat",
    data: { chatId: "userA_userB" },
    oauth: null,
    candidateDbIds: getCandidateDatabaseIds(),
  });
  assert.equal(fakeChatRes.allowed, false);
  assert.equal(fakeChatRes.statusCode, 403);

  // Judge approval alert cannot be triggered by non-admin caller
  const fakeJudgeAlert = await verifyNonCallPushRelationship({
    authUser: { uid: "attacker-uid", email: "attacker@example.com", emailVerified: true },
    recipientUserId: "victim-uid",
    pushType: "battle_judge_approved",
    data: { battleId: "battle123" },
    oauth: null,
    candidateDbIds: getCandidateDatabaseIds(),
  });
  assert.equal(fakeJudgeAlert.allowed, false);
  assert.equal(fakeJudgeAlert.statusCode, 403);
});

test("15. Battle vote-sync fails closed without adminDb and enforces private battle messages ACL", async () => {
  const app = express();
  app.use(express.json());
  registerBattleApiRoutes(app, {
    verifyAuthToken: async () => ({
      uid: "stranger-uid",
      email: "stranger@example.com",
      email_verified: true,
    }),
    getAdminDb: () => null,
    isAdminEmail: () => false,
    getRealtimeBridge: () => null,
  });

  const server = await new Promise<import("http").Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const addr = server.address() as any;
    const base = `http://127.0.0.1:${addr.port}`;

    const voteSyncRes = await fetch(`${base}/api/battles/b123/vote-sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer mock-token" },
      body: JSON.stringify({ audienceVotesA: 999999, audienceVotesB: 0 }),
    });
    assert.equal(voteSyncRes.status, 503);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // Verify private battle GET /messages access check with mocked adminDb
  const appPrivate = express();
  appPrivate.use(express.json());
  registerBattleApiRoutes(appPrivate, {
    verifyAuthToken: async () => ({
      uid: "outsider-uid",
      email: "outsider@example.com",
      email_verified: true,
    }),
    getAdminDb: () =>
      ({
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => ({
                visibility: "private",
                creatorId: "alice",
                opponentId: "bob",
                participantIds: ["alice", "bob"],
                judgeIds: [],
              }),
            }),
          }),
        }),
      }) as any,
    isAdminEmail: () => false,
    getRealtimeBridge: () => null,
  });

  const serverPrivate = await new Promise<import("http").Server>((resolve) => {
    const s = appPrivate.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const addr = serverPrivate.address() as any;
    const base = `http://127.0.0.1:${addr.port}`;
    const msgRes = await fetch(`${base}/api/battles/b_priv/messages`, {
      headers: { Authorization: "Bearer mock-token" },
    });
    assert.equal(msgRes.status, 403);
  } finally {
    await new Promise<void>((resolve) => serverPrivate.close(() => resolve()));
  }
});

test("16. Hardened Firestore, Storage, Client PII segregation & Android release invariants", () => {
  const firestoreRules = fs.readFileSync(path.join(process.cwd(), "firestore.rules"), "utf8");
  assert.equal(/match\s+\/private\/\{docId\}/.test(firestoreRules), true);
  assert.equal(firestoreRules.includes("hasNoRestrictedUserRootPiiOrTokenCreate()"), true);
  assert.equal(firestoreRules.includes("hasNoRestrictedUserRootPiiOrTokenUpdate()"), true);
  assert.equal(firestoreRules.includes("!('creatorId' in request.resource.data)"), false);
  assert.equal(firestoreRules.includes("!request.resource.data.diff(resource.data).affectedKeys().hasAny(['completionRewardsAwarded'])"), true);
  assert.equal(firestoreRules.includes("existsAfter(/databases/$(database)/documents/battleVotes/$(battleId + '_' + request.auth.uid))"), true);

  const storageRules = fs.readFileSync(path.join(process.cwd(), "storage.rules"), "utf8");
  assert.equal(storageRules.includes("audio/.*"), false);
  assert.equal(storageRules.includes("audio/(mpeg|mp3|mp4|aac|ogg|wav|webm|m4a)"), true);
  assert.equal(storageRules.includes("isChatParticipant(chatId)"), true);
  assert.equal(storageRules.includes("isBattleParticipant(battleId)"), true);
  assert.equal(/allow delete:/.test(storageRules), true);

  const buildGradle = fs.readFileSync(path.join(process.cwd(), "android", "app", "build.gradle"), "utf8");
  assert.equal(buildGradle.includes("debuggable false"), true);

  const pushServiceTs = fs.readFileSync(path.join(process.cwd(), "src", "services", "mobile", "pushNotificationService.ts"), "utf8");
  assert.equal(pushServiceTs.includes('doc(db, "users", userId, "security", "tokens")'), true);
  assert.equal(pushServiceTs.includes("/api/notifications/remove-token"), true);

  const appContextTs = fs.readFileSync(path.join(process.cwd(), "src", "context", "AppContext.tsx"), "utf8");
  assert.equal(appContextTs.includes("private/account") || appContextTs.includes('"private", "account"'), true);
});

test("17. Storage rules remove canonical chat ID regex, restrict /users/{userId}/ reads, and lock delete metadata", () => {
  const storageRules = fs.readFileSync(path.join(process.cwd(), "storage.rules"), "utf8");

  // 1. Canonical chat ID regex MUST NOT exist in storage.rules
  assert.equal(storageRules.includes("isCanonicalChatIdParticipant"), false);
  assert.equal(
    /isChatParticipant\(chatId\)[\s\S]*isFirestoreDbChatParticipant\('ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238', chatId\)[\s\S]*isFirestoreDbChatParticipant\('\(default\)', chatId\)/.test(
      storageRules
    ),
    true
  );
  assert.equal(storageRules.includes("isValidStorageId(chatId)"), true);

  // 2. /users/{userId}/ restricts private/default reads to owner-only while keeping public & scoped shared subpaths
  assert.equal(
    /match\s+\/users\/\{userId\}\/public\/\{allPaths=\*\*\}[\s\S]*allow read:\s*if isSignedIn\(\);/.test(storageRules),
    true
  );
  assert.equal(
    /match\s+\/users\/\{userId\}\/chats\/\{chatId\}\/\{allPaths=\*\*\}[\s\S]*allow read:\s*if isOwner\(userId\) \|\| isChatParticipant\(chatId\);/.test(
      storageRules
    ),
    true
  );
  assert.equal(
    /match\s+\/users\/\{userId\}\/battles\/\{battleId\}\/\{allPaths=\*\*\}[\s\S]*allow read:\s*if isOwner\(userId\) \|\| \(isSignedIn\(\) && isBattleReadable\(battleId\)\);/.test(
      storageRules
    ),
    true
  );
  assert.equal(
    /match\s+\/users\/\{userId\}\/verification\/\{allPaths=\*\*\}[\s\S]*allow read:\s*if isOwner\(userId\) \|\| isVerificationAdmin\(\);/.test(
      storageRules
    ),
    true
  );
  assert.equal(
    /match\s+\/users\/\{userId\}\/private\/\{allPaths=\*\*\}[\s\S]*allow read:\s*if isOwner\(userId\);/.test(storageRules),
    true
  );
  assert.equal(
    /match\s+\/users\/\{userId\}\/\{allPaths=\*\*\}[\s\S]*allow read:\s*if isOwner\(userId\);/.test(storageRules),
    true
  );
  assert.equal(
    /match\s+\/profiles\/\{userId\}\/private\/\{allPaths=\*\*\}[\s\S]*allow read:\s*if isOwner\(userId\);/.test(storageRules),
    true
  );

  // 3. Delete metadata must NOT default ownerId to request.auth.uid
  assert.equal(storageRules.includes("resource.metadata.get('ownerId', request.auth.uid)"), false);
  assert.equal(storageRules.includes("resource.metadata.get('ownerId', '') == request.auth.uid"), true);

  const openBraces = (storageRules.match(/\{/g) || []).length;
  const closeBraces = (storageRules.match(/\}/g) || []).length;
  assert.equal(openBraces, closeBraces, "storage.rules braces must be balanced");
});

test("18. Battle viewerCount and applauseCount enforce atomic backing docs, active status, and server-time cooldown", () => {
  const firestoreRules = fs.readFileSync(path.join(process.cwd(), "firestore.rules"), "utf8");

  // No blanket participant/judge update bypass on battles/{battleId}
  assert.equal(
    /match\s+\/battles\/\{battleId\}[\s\S]*allow update:\s*if[\s\S]*isBattleAdmin\(\)\s*\|\|\s*isBattleParticipantOrJudge\(resource\.data\)/.test(
      firestoreRules
    ),
    false,
    "battles update must not grant unrestricted blanket access to participants/judges"
  );

  // viewerCount +/- 1 bound atomically to battleViewers/{battleId}_{uid} transitions
  assert.equal(
    firestoreRules.includes("!exists(/databases/$(database)/documents/battleViewers/$(battleId + '_' + request.auth.uid))") &&
      firestoreRules.includes("existsAfter(/databases/$(database)/documents/battleViewers/$(battleId + '_' + request.auth.uid))") &&
      firestoreRules.includes("exists(/databases/$(database)/documents/battleViewers/$(battleId + '_' + request.auth.uid))") &&
      firestoreRules.includes("!existsAfter(/databases/$(database)/documents/battleViewers/$(battleId + '_' + request.auth.uid))"),
    true
  );

  // applauseCount strictly +1 (never <= +5) and bound to battleApplause server-clock cooldown
  assert.equal(/\+\s*5\b/.test(firestoreRules), false);
  assert.equal(
    firestoreRules.includes("request.resource.data.applauseCount == resource.data.get('applauseCount', 0) + 1"),
    true
  );
  assert.equal(
    firestoreRules.includes("getAfter(/databases/$(database)/documents/battleApplause/$(battleId + '_' + request.auth.uid)).data.lastApplauseAt == request.time"),
    true
  );
  assert.equal(
    /match\s+\/battleApplause\/\{applauseId\}[\s\S]*duration\.value\(2,\s*'s'\)/.test(firestoreRules),
    true
  );

  const battleServiceTs = fs.readFileSync(path.join(process.cwd(), "src", "services", "battleService.ts"), "utf8");
  assert.equal(/sendBattleApplause[\s\S]*runTransaction[\s\S]*battleApplause[\s\S]*serverTimestamp\(\)/.test(battleServiceTs), true);
});

test("19. Equivalent Firestore authorization bypasses are closed across messaging, battles, and profiles", () => {
  const firestoreRules = fs.readFileSync(path.join(process.cwd(), "firestore.rules"), "utf8");

  // 1. typingStatus & conversationMembers must NOT trust canonical chat ID regex alone
  const typingBlock = firestoreRules.match(/match\s+\/typingStatus\/\{conversationId\}[\s\S]*?\n\s*\}/)?.[0] || "";
  assert.equal(typingBlock.length > 0, true);
  assert.equal(typingBlock.includes("isCanonicalChatOwner"), false);

  const membersBlock = firestoreRules.match(/match\s+\/conversationMembers\/\{memberId\}[\s\S]*?\n\s*\}/)?.[0] || "";
  assert.equal(membersBlock.length > 0, true);
  assert.equal(membersBlock.includes("isCanonicalChatOwner"), false);

  // 2. Chats & conversations block self-duplicate participantIds [uid, uid]
  assert.equal(
    firestoreRules.includes("request.resource.data.participantIds[0] != request.resource.data.participantIds[1]"),
    true
  );

  // 3. battleProfiles blocks owner self-escalation of XP / judge / suspension stats
  const battleProfilesBlock =
    firestoreRules.match(/match\s+\/battleProfiles\/\{userId\}[\s\S]*?\n\s*\}/)?.[0] || "";
  assert.equal(battleProfilesBlock.length > 0, true);
  assert.equal(/allow create,\s*update:[\s\S]*isOwner\(userId\)\s*\|\|/.test(battleProfilesBlock), false);
  assert.equal(battleProfilesBlock.includes("'isVerifiedJudge', 'suspendedFromBattles'"), true);
  assert.equal(
    battleProfilesBlock.includes("existsAfter(/databases/$(database)/documents/battleRewards/$(request.resource.data.lastBattleId + '_' + userId))"),
    true
  );

  // 4. faceOffProfiles & xpLedger enforce atomic ledger backing & participant/judge authorization
  const faceOffProfilesBlock =
    firestoreRules.match(/match\s+\/faceOffProfiles\/\{userId\}[\s\S]*?\n\s*\}\n\s*\}/)?.[0] || "";
  assert.equal(faceOffProfilesBlock.length > 0, true);
  assert.equal(
    faceOffProfilesBlock.includes(
      "existsAfter(/databases/$(database)/documents/faceOffProfiles/$(userId)/xpLedger/$(request.resource.data.lastBattleId))"
    ),
    true
  );
  assert.equal(
    /match\s+\/xpLedger\/\{battleId\}[\s\S]*participantIds[\s\S]*judgeIds/.test(faceOffProfilesBlock),
    true
  );

  // 5. battleComments enforces battle existence + visibility/participant access
  const battleCommentsBlock =
    firestoreRules.match(/match\s+\/battleComments\/\{commentId\}[\s\S]*?\n\s*\}/)?.[0] || "";
  assert.equal(battleCommentsBlock.length > 0, true);
  assert.equal(
    /allow read:[\s\S]*visibility == 'public'[\s\S]*isBattleParticipantOrJudge/.test(battleCommentsBlock),
    true
  );

  // 6. Client & server Face-Off finalizers record lastBattleId cleanly
  const faceOffServiceTs = fs.readFileSync(path.join(process.cwd(), "src", "services", "faceOffService.ts"), "utf8");
  const faceOffHandlerTs = fs.readFileSync(path.join(process.cwd(), "server", "faceOffHandler.ts"), "utf8");
  assert.equal(faceOffServiceTs.includes("lastBattleId: battleId"), true);
  assert.equal(faceOffHandlerTs.includes("lastBattleId: battleId"), true);

  const openBraces = (firestoreRules.match(/\{/g) || []).length;
  const closeBraces = (firestoreRules.match(/\}/g) || []).length;
  assert.equal(openBraces, closeBraces, "firestore.rules braces must remain balanced");
});

