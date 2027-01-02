import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  checkRateLimit,
  MAX_RATE_BUCKETS,
  __resetRateBucketsForTests,
  __getRateBucketCountForTests,
  getAppCheckEnforcementMode,
  evaluateAppCheckHeader,
  __resetAppCheckWarningsForTests,
} from "../server/securityUtils.ts";

function readFirestoreRules(): string {
  return fs.readFileSync(path.join(process.cwd(), "firestore.rules"), "utf8");
}

function withEnv(vars: Record<string, string | undefined>, fn: () => void | Promise<void>) {
  const prev: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) {
    prev[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  const restore = () => {
    for (const k of Object.keys(vars)) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  };
  try {
    const out = fn();
    if (out && typeof (out as Promise<void>).then === "function") {
      return (out as Promise<void>).finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

test("1. Firestore Privacy: all 7 sensitive fields blocked on users/profiles create+update and owner-only subcollections", () => {
  const rules = readFirestoreRules();
  const sensitiveFields = [
    "pushToken",
    "fcmTokens",
    "voipTokens",
    "lastIP",
    "lastLocation",
    "lastDevice",
    "lastBrowser",
  ];

  const createFn = rules.match(/function hasNoRestrictedUserRootPiiOrTokenCreate\(\)\s*\{[\s\S]*?\n\s*\}/)?.[0] || "";
  const updateFn = rules.match(/function hasNoRestrictedUserRootPiiOrTokenUpdate\(\)\s*\{[\s\S]*?\n\s*\}/)?.[0] || "";
  assert.ok(createFn.length > 0, "hasNoRestrictedUserRootPiiOrTokenCreate must exist");
  assert.ok(updateFn.length > 0, "hasNoRestrictedUserRootPiiOrTokenUpdate must exist");

  for (const field of sensitiveFields) {
    assert.ok(createFn.includes(`'${field}'`), `create rule must restrict ${field}`);
    assert.ok(updateFn.includes(`isUnmodifiedOrRemovedUserKey('${field}')`), `update rule must restrict ${field}`);
  }

  const usersMatch = rules.match(/match \/users\/\{userId\}\s*\{[\s\S]*?match \/followers\/\{followerId\}/)?.[0] || "";
  assert.ok(usersMatch.includes("hasNoRestrictedUserRootPiiOrTokenCreate()"));
  assert.ok(usersMatch.includes("hasNoRestrictedUserRootPiiOrTokenUpdate()"));

  const profilesMatch = rules.match(/match \/profiles\/\{profileId\}\s*\{[\s\S]*?\n\s*\}/)?.[0] || "";
  assert.ok(profilesMatch.includes("hasNoRestrictedUserRootPiiOrTokenCreate()"));
  assert.ok(profilesMatch.includes("hasNoRestrictedUserRootPiiOrTokenUpdate()"));
  assert.equal(profilesMatch.includes("allow write: if isOwner(profileId);"), false);

  const securitySub = rules.match(/match \/security\/\{secId\}\s*\{[\s\S]*?\n\s*\}/)?.[0] || "";
  assert.ok(securitySub.includes("allow read: if isOwner(userId);"));

  const privateSub = rules.match(/match \/private\/\{docId\}\s*\{[\s\S]*?\n\s*\}/)?.[0] || "";
  assert.ok(privateSub.includes("allow read: if isOwner(userId) || isVerificationAdmin();"));
});

test("2. App Check: production never defaults silently to off; local dev stays off; enforce rejects missing/invalid", async () => {
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: any[]) => {
    warnings.push(args.map(String).join(" "));
  };

  try {
    __resetAppCheckWarningsForTests();
    await withEnv({ NODE_ENV: "development", VERCEL: undefined, VERCEL_ENV: undefined, APP_CHECK_ENFORCEMENT: undefined }, () => {
      assert.equal(getAppCheckEnforcementMode(), "off");
    });

    __resetAppCheckWarningsForTests();
    warnings.length = 0;
    await withEnv({ NODE_ENV: "production", VERCEL: undefined, VERCEL_ENV: undefined, APP_CHECK_ENFORCEMENT: undefined }, async () => {
      assert.equal(getAppCheckEnforcementMode(), "monitor");
      const res = await evaluateAppCheckHeader({ headers: {} });
      assert.equal(res.mode, "monitor");
      assert.equal(res.allowed, true);
    });
    assert.ok(warnings.some((w) => w.includes("[AppCheck]") && w.includes("monitor")));

    __resetAppCheckWarningsForTests();
    warnings.length = 0;
    await withEnv({ NODE_ENV: "development", VERCEL: "1", VERCEL_ENV: "production", APP_CHECK_ENFORCEMENT: "bogus" }, () => {
      assert.equal(getAppCheckEnforcementMode(), "monitor");
    });
    assert.ok(warnings.some((w) => w.includes("Invalid APP_CHECK_ENFORCEMENT")));

    __resetAppCheckWarningsForTests();
    warnings.length = 0;
    await withEnv({ NODE_ENV: "production", APP_CHECK_ENFORCEMENT: "off" }, () => {
      assert.equal(getAppCheckEnforcementMode(), "off");
    });
    assert.ok(warnings.some((w) => w.includes("explicitly configured in production")));

    __resetAppCheckWarningsForTests();
    await withEnv({ NODE_ENV: "production", APP_CHECK_ENFORCEMENT: "enforce" }, async () => {
      const missing = await evaluateAppCheckHeader({ headers: {} });
      assert.equal(missing.allowed, false);
      assert.equal(missing.statusCode, 401);

      const noVerifier = await evaluateAppCheckHeader({ headers: { "x-firebase-appcheck": "fake-token" } });
      assert.equal(noVerifier.allowed, false);
      assert.equal(noVerifier.statusCode, 503);

      const fakeAdmin = { name: "invalid-admin-app" };
      const invalidTok = await evaluateAppCheckHeader({ headers: { "x-firebase-appcheck": "bad.jwt.token" } }, fakeAdmin);
      assert.equal(invalidTok.allowed, false);
      assert.equal(invalidTok.statusCode, 401);
    });
  } finally {
    console.warn = origWarn;
    __resetAppCheckWarningsForTests();
  }
});

test("3. Rate Limiter: sliding window resists boundary burst, stays bounded with LRU eviction, resets cleanly", async () => {
  __resetRateBucketsForTests();

  // Basic countdown & block
  const r1 = checkRateLimit("user:basic", 3, 200);
  const r2 = checkRateLimit("user:basic", 3, 200);
  const r3 = checkRateLimit("user:basic", 3, 200);
  const r4 = checkRateLimit("user:basic", 3, 200);
  assert.equal(r1.allowed, true);
  assert.equal(r1.remaining, 2);
  assert.equal(r2.allowed, true);
  assert.equal(r2.remaining, 1);
  assert.equal(r3.allowed, true);
  assert.equal(r3.remaining, 0);
  assert.equal(r4.allowed, false);
  assert.ok(r4.retryAfterSeconds >= 1);

  // Sliding-window boundary check: wait slightly over 1 window (prevCount still weighted > 0)
  __resetRateBucketsForTests();
  assert.equal(checkRateLimit("user:burst", 4, 120).allowed, true);
  assert.equal(checkRateLimit("user:burst", 4, 120).allowed, true);
  assert.equal(checkRateLimit("user:burst", 4, 120).allowed, true);
  assert.equal(checkRateLimit("user:burst", 4, 120).allowed, true);
  await new Promise((r) => setTimeout(r, 135));
  // Immediately after rollover, full 4-request burst must NOT be allowed (prevCount ~3.5 weighted)
  assert.equal(checkRateLimit("user:burst", 4, 120).allowed, false);

  // After 2 full windows, allowance resets completely
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(checkRateLimit("user:burst", 4, 120).allowed, true);

  // Bounded LRU memory cap
  __resetRateBucketsForTests();
  for (let i = 0; i < MAX_RATE_BUCKETS + 500; i += 1) {
    checkRateLimit(`flood:${i}`, 5, 60_000);
  }
  assert.ok(__getRateBucketCountForTests() <= MAX_RATE_BUCKETS);

  // Defensive inputs
  const denied = checkRateLimit("k", 0, 1000);
  assert.equal(denied.allowed, false);
  const longKey = "x".repeat(1000);
  assert.equal(checkRateLimit(longKey, 2, 1000).allowed, true);

  __resetRateBucketsForTests();
});

test("4. DM Message Update Rules: strict allowlists, immutable fields, and type/size validation on both chats and conversations", () => {
  const rules = readFirestoreRules();

  const commonFn = rules.match(/function isValidMessageCommonUpdateValues\(oldData, newData\)\s*\{[\s\S]*?\n\s*\}/)?.[0] || "";
  const senderFn = rules.match(/function isValidSenderMessageUpdate\(oldData, newData\)\s*\{[\s\S]*?\n\s*\}/)?.[0] || "";
  const participantFn = rules.match(/function isValidParticipantMessageUpdate\(oldData, newData\)\s*\{[\s\S]*?\n\s*\}/)?.[0] || "";

  assert.ok(commonFn.length > 0);
  assert.ok(senderFn.length > 0);
  assert.ok(participantFn.length > 0);

  // Type & size validations present
  assert.ok(commonFn.includes("newData.text.size() <= 10000"));
  assert.ok(commonFn.includes("newData.reactions.size() <= 50"));
  assert.ok(commonFn.includes("newData.deletedFor.size() <= 10"));
  assert.ok(commonFn.includes("newData.seenBy.size() <= 10"));
  assert.ok(commonFn.includes("newData.deliveredTo.size() <= 10"));
  assert.ok(commonFn.includes("newData.starredBy.size() <= 10"));
  assert.ok(commonFn.includes("newData.openedBy.size() <= 10"));
  assert.ok(commonFn.includes("newData.replayCount.size() <= 10"));
  assert.ok(commonFn.includes("isValidMessageStatus(newData.status)"));

  // Immutable fields must NOT appear in sender or participant update allowlists
  const immutableFields = [
    "senderId",
    "createdAt",
    "timestamp",
    "clientTimestamp",
    "chatId",
    "conversationId",
    "participantIds",
    "participants",
    "replyTo",
    "callData",
  ];
  for (const field of immutableFields) {
    assert.equal(senderFn.includes(`'${field}'`), false, `sender allowlist must not allow ${field}`);
    assert.equal(participantFn.includes(`'${field}'`), false, `participant allowlist must not allow ${field}`);
  }

  // Legitimate sender/participant fields preserved
  for (const field of ["text", "isEdited", "deleted", "isDeleted", "reactions", "pinned", "deletedFor"]) {
    assert.ok(senderFn.includes(`'${field}'`), `sender allowlist must include ${field}`);
  }
  assert.ok(senderFn.includes("clearsMediaOnDelete"), "sender media clearing must only happen when deleting");
  for (const field of ["isRead", "status", "readAt", "deliveredAt", "reactions", "deletedFor", "seenBy", "deliveredTo", "starredBy", "pinned", "openedBy", "replayCount", "isOpened", "openedAt"]) {
    assert.ok(participantFn.includes(`'${field}'`), `participant allowlist must include ${field}`);
  }

  // Verify BOTH chats/{chatId}/messages and conversations/{conversationId}/messages use the hardened helpers
  const senderHelperUsages = rules.match(/isValidSenderMessageUpdate\(resource\.data, request\.resource\.data\)/g) || [];
  const participantHelperUsages = rules.match(/isValidParticipantMessageUpdate\(resource\.data, request\.resource\.data\)/g) || [];
  assert.equal(senderHelperUsages.length, 2, "Both chats and conversations message updates must use isValidSenderMessageUpdate");
  assert.equal(participantHelperUsages.length, 2, "Both chats and conversations message updates must use isValidParticipantMessageUpdate");

  // No unrestricted sender update bypass remains
  assert.equal(/resource\.data\.senderId == request\.auth\.uid &&\s*request\.resource\.data\.get\('type', ''\) != 'call_log'/.test(rules), false);
});

test("5. Legacy private field migration script: dry-run default, confirmation guard, Campus denylist, and safe merge planner", async () => {
  const mod = await import("../scripts/migrate-legacy-private-fields.mjs");
  const {
    ALLOWED_PROJECT_ID,
    CAMPUS_DB_ID,
    CONFIRMATION_PHRASE,
    DEFAULT_DB_ID,
    LEGACY_ENTERPRISE_DB_ID,
    assertSafeMigrationDatabaseId,
    assertSafeProjectId,
    buildLegacyPrivateMigrationPlan,
    mergeTokenArrays,
    parseMigrationArgs,
    resolveVerifiedMigrationUid,
  } = mod;

  // Project and DB isolation guards
  assert.equal(assertSafeProjectId(ALLOWED_PROJECT_ID), ALLOWED_PROJECT_ID);
  assert.throws(() => assertSafeProjectId("other-project"), /SAFETY ABORT/);
  assert.equal(assertSafeMigrationDatabaseId(DEFAULT_DB_ID), DEFAULT_DB_ID);
  assert.equal(assertSafeMigrationDatabaseId(LEGACY_ENTERPRISE_DB_ID), LEGACY_ENTERPRISE_DB_ID);
  assert.throws(() => assertSafeMigrationDatabaseId(CAMPUS_DB_ID), /DENYLISTED/);
  assert.throws(() => assertSafeMigrationDatabaseId("random-db"), /allowlist/);

  // Dry-run by default and explicit confirmation required for --execute
  assert.deepEqual(parseMigrationArgs(["node", "script"]), {
    dryRun: true,
    targetDbs: [DEFAULT_DB_ID],
    maxDocs: 0,
  });
  assert.throws(() => parseMigrationArgs(["node", "script", "--execute"]), /requires exact --confirm=/);
  assert.throws(
    () => parseMigrationArgs(["node", "script", "--execute", "--confirm=WRONG"]),
    /requires exact --confirm=/
  );
  assert.equal(
    parseMigrationArgs(["node", "script", "--execute", `--confirm=${CONFIRMATION_PHRASE}`]).dryRun,
    false
  );

  // Strict UID verification rules (never migrate to unverified or conflicting UID)
  assert.equal(
    resolveVerifiedMigrationUid({
      collectionName: "users",
      docId: "u1",
      rootData: { uid: "u1" },
      authUserExists: false,
    }).allowed,
    false
  );
  assert.equal(
    resolveVerifiedMigrationUid({
      collectionName: "users",
      docId: "u1",
      rootData: { uid: "u2" },
      authUserExists: true,
    }).reason,
    "users_doc_id_uid_mismatch"
  );
  assert.equal(
    resolveVerifiedMigrationUid({
      collectionName: "profiles",
      docId: "p1",
      rootData: { uid: "u1", userId: "u2" },
      authUserExists: true,
      userDocExists: true,
    }).reason,
    "conflicting_uid_fields"
  );
  assert.equal(
    resolveVerifiedMigrationUid({
      collectionName: "profiles",
      docId: "legacy_profile_doc",
      rootData: { uid: "real_uid" },
      authUserExists: true,
      userDocExists: false,
    }).reason,
    "profile_resolved_uid_missing_user_doc"
  );
  assert.deepEqual(
    resolveVerifiedMigrationUid({
      collectionName: "profiles",
      docId: "legacy_profile_doc",
      rootData: { uid: "real_uid" },
      authUserExists: true,
      userDocExists: true,
    }),
    { allowed: true, targetUid: "real_uid", reason: "verified", resolvedViaField: true }
  );

  // Token array preservation: never truncate existing tokens even beyond 25 entries
  const existing30 = Array.from({ length: 30 }, (_, i) => `tok_existing_${i}`);
  const merged = mergeTokenArrays(existing30, ["tok_existing_0", "tok_legacy_new"]);
  assert.equal(merged.length, 31);
  assert.equal(merged[0], "tok_existing_0");
  assert.equal(merged[30], "tok_legacy_new");

  // Merge planner preserves existing subcollection fields, dedupes tokens, and deletes only the 7 legacy root keys
  const plan = buildLegacyPrivateMigrationPlan({
    rootData: {
      uid: "u1",
      fullName: "Public Name",
      pushToken: "tok_legacy",
      fcmTokens: ["tok_existing", "tok_legacy", "tok_new"],
      voipTokens: ["voip_legacy"],
      lastIP: "203.0.113.9",
      lastLocation: "Delhi, IN",
      lastDevice: "Android",
      lastBrowser: "Chrome",
    },
    existingTokensData: {
      pushToken: "tok_existing",
      fcmTokens: ["tok_existing"],
      voipTokens: ["voip_existing"],
    },
    existingStatsData: {
      lastIP: "198.51.100.1",
    },
  });

  assert.equal(plan.hasLegacyFields, true);
  assert.equal(plan.rootFieldsToDelete.length, 7);
  assert.equal(plan.rootFieldsToDelete.includes("fullName"), false);
  assert.equal(plan.rootFieldsToDelete.includes("uid"), false);
  // Existing pushToken preserved (not overwritten)
  assert.equal("pushToken" in plan.tokensPatch, false);
  assert.deepEqual(plan.tokensPatch.fcmTokens, ["tok_existing", "tok_legacy", "tok_new"]);
  assert.deepEqual(plan.tokensPatch.voipTokens, ["voip_existing", "voip_legacy"]);
  // Existing lastIP preserved; missing telemetry fields copied
  assert.equal("lastIP" in plan.statsPatch, false);
  assert.equal(plan.statsPatch.lastLocation, "Delhi, IN");
  assert.equal(plan.statsPatch.lastDevice, "Android");
  assert.equal(plan.statsPatch.lastBrowser, "Chrome");

  // No-op when legacy tokens already exist in subcollection
  const noOpTokensPlan = buildLegacyPrivateMigrationPlan({
    rootData: {
      uid: "u3",
      fcmTokens: ["tok_existing"],
      voipTokens: ["voip_existing"],
    },
    existingTokensData: {
      fcmTokens: ["tok_existing", "tok_other"],
      voipTokens: ["voip_existing"],
    },
  });
  assert.deepEqual(noOpTokensPlan.tokensPatch, {});
  assert.deepEqual(noOpTokensPlan.rootFieldsToDelete, ["fcmTokens", "voipTokens"]);

  // Clean public doc produces no-op plan
  const cleanPlan = buildLegacyPrivateMigrationPlan({
    rootData: { uid: "u2", fullName: "Clean User", username: "clean" },
  });
  assert.equal(cleanPlan.hasLegacyFields, false);
  assert.equal(cleanPlan.rootFieldsToDelete.length, 0);
});

test("6. App Check gate is consistently wired across server.ts and Vercel api/ routes (Campus untouched)", () => {
  const serverSrc = fs.readFileSync(path.join(process.cwd(), "server.ts"), "utf8");
  const gateCalls = serverSrc.match(/enforceAppCheckGate\(req, res\)/g) || [];
  assert.ok(gateCalls.length >= 12, `Expected >= 12 enforceAppCheckGate calls in server.ts, got ${gateCalls.length}`);
  assert.ok(serverSrc.includes("evaluateAppCheckHeader(req, getFirebaseAdmin())"));

  const vercelRoutes = [
    "api/notifications/[action].ts",
    "api/calls/[action].ts",
    "api/chat/[action].ts",
    "api/rewards/[action].ts",
    "api/account/[action].ts",
    "api/session/[action].ts",
    "api/face-off/[...route].ts",
    "api/admin/verification/decrypt.ts",
    "api/auth/resolve-username.ts",
    "api/webrtc/ice-servers.ts",
  ];
  for (const rel of vercelRoutes) {
    const src = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
    assert.ok(src.includes("evaluateAppCheckHeader"), `${rel} must invoke evaluateAppCheckHeader`);
  }

  // Ensure Campus referral/activity routes inside api/rewards/[action].ts are NOT gated by our change
  const rewardsSrc = fs.readFileSync(path.join(process.cwd(), "api/rewards/[action].ts"), "utf8");
  const campusBlockIdx = rewardsSrc.indexOf('action === "campus-verify-referral"');
  const appCheckIdx = rewardsSrc.indexOf("evaluateAppCheckHeader(req)");
  assert.ok(appCheckIdx > 0 && campusBlockIdx > appCheckIdx, "App Check in rewards route must stay scoped before campus-* handlers");
});

test("7. App Check protects all 10 battleApiRoutes, WS upgrade handshake, and retention-cleanup admin (CRON_SECRET preserved)", async () => {
  const http = await import("node:http");
  const expressMod = await import("express");
  const express = expressMod.default;
  const { WebSocket } = await import("ws");
  const { registerBattleApiRoutes } = await import("../server/battleApiRoutes.ts");
  const { attachBattleRealtimeServer } = await import("../server/battleRealtimeServer.ts");
  const { handleRetentionCleanup } = await import("../api/admin/retention-cleanup.ts");

  // Confirm all 10 battleApiRoutes invoke enforceAppCheck
  const battleSrc = fs.readFileSync(path.join(process.cwd(), "server/battleApiRoutes.ts"), "utf8");
  const battleGateCalls = battleSrc.match(/enforceAppCheck\(req, res\)/g) || [];
  assert.equal(battleGateCalls.length, 10, `Expected 10 enforceAppCheck calls in battleApiRoutes.ts, got ${battleGateCalls.length}`);

  const app = express();
  app.use(express.json());
  const verifiedAppCheckTokens = new Set(["valid-appcheck-token-abc"]);
  const fakeAdminApp = {
    name: "test-appcheck-admin",
    getOrInitService(name: string) {
      if (name === "appCheck") {
        return {
          async verifyToken(tok: string) {
            if (!verifiedAppCheckTokens.has(tok)) {
              throw new Error("Invalid App Check token");
            }
            return { appId: "test-app", token: { sub: "test-app" } };
          },
        };
      }
      throw new Error(`Unexpected service ${name}`);
    },
  };
  const fakeUser = { uid: "u_battle", email: "user@example.com", emailVerified: true };
  registerBattleApiRoutes(app, {
    verifyAuthToken: async () => fakeUser,
    getAdminDb: () => null,
    getAdminApp: () => fakeAdminApp,
    isAdminEmail: () => false,
    getRealtimeBridge: () => null,
  });

  const server = http.createServer(app);
  const bridge = attachBattleRealtimeServer(server, {
    verifyTokenString: async () => fakeUser,
    getAdminDb: () => null,
    getAdminApp: () => fakeAdminApp,
    isAdminEmail: () => true,
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws/battles`;

  const attemptWs = (
    headers: Record<string, string>,
    inBandMessages: Record<string, any>[] = []
  ) =>
    new Promise<{
      opened: boolean;
      statusCode?: number;
      closeCode?: number;
      messages: any[];
    }>((resolve) => {
      const ws = new WebSocket(wsUrl, { headers });
      const messages: any[] = [];
      let settled = false;
      const done = (payload: { opened: boolean; statusCode?: number; closeCode?: number }) => {
        if (settled) return;
        settled = true;
        resolve({ ...payload, messages });
      };

      ws.once("open", () => {
        if (inBandMessages.length === 0) {
          ws.close();
          done({ opened: true });
          return;
        }
        for (const msg of inBandMessages) {
          ws.send(JSON.stringify(msg));
        }
        setTimeout(() => {
          if (!settled) {
            try { ws.close(); } catch {}
            done({ opened: true });
          }
        }, 250);
      });
      ws.on("message", (raw) => {
        try {
          const parsed = JSON.parse(raw.toString());
          messages.push(parsed);
          if (parsed?.type === "room_snapshot") {
            ws.close();
            done({ opened: true });
          }
        } catch {}
      });
      ws.once("close", (code) => {
        done({ opened: true, closeCode: code });
      });
      ws.once("unexpected-response", (_req, res) => {
        res.resume();
        done({ opened: false, statusCode: res.statusCode });
      });
      ws.once("error", () => {
        done({ opened: false });
      });
    });

  try {
    await withEnv({ NODE_ENV: "production", APP_CHECK_ENFORCEMENT: "enforce" }, async () => {
      // Battle HTTP routes reject missing & invalid App Check tokens in enforce mode, allow valid token
      const battleMissing = await fetch(`${baseUrl}/api/battles/b1/media-config`);
      assert.equal(battleMissing.status, 401);

      const battleInvalid = await fetch(`${baseUrl}/api/battles/b1/realtime/leave`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-firebase-appcheck": "invalid.token.sig" },
        body: JSON.stringify({ connId: "c1" }),
      });
      assert.equal(battleInvalid.status, 401);

      const battleValid = await fetch(`${baseUrl}/api/battles/b1/media-config`, {
        headers: { "x-firebase-appcheck": "valid-appcheck-token-abc" },
      });
      assert.equal(battleValid.status, 200);

      // Native client passing invalid header on upgrade is rejected immediately with HTTP 401
      const wsInvalidHeader = await attemptWs({ "x-firebase-appcheck": "invalid.token.sig" });
      assert.equal(wsInvalidHeader.opened, false);
      assert.equal(wsInvalidHeader.statusCode, 401);

      // Native client passing valid header on upgrade succeeds and joins room with Firebase ID token
      const wsValidHeader = await attemptWs(
        { "x-firebase-appcheck": "valid-appcheck-token-abc" },
        [{ type: "auth", token: "valid-id-token", battleId: "b1" }]
      );
      assert.equal(wsValidHeader.opened, true);
      assert.ok(wsValidHeader.messages.some((m) => m.type === "room_snapshot"));

      // Browser socket (no upgrade header) cannot send room messages before auth/App Check
      const wsBeforeAuth = await attemptWs({}, [{ type: "chat_send", text: "sneaky" }]);
      assert.ok(wsBeforeAuth.messages.some((m) => m.code === "UNAUTHENTICATED"));
      assert.equal(wsBeforeAuth.messages.some((m) => m.type === "room_snapshot"), false);

      // Browser socket missing in-band App Check token is rejected with APP_CHECK_FAILED (4004)
      const wsMissingInBand = await attemptWs({}, [
        { type: "auth", token: "valid-id-token", battleId: "b1" },
      ]);
      assert.equal(wsMissingInBand.closeCode, 4004);
      assert.ok(wsMissingInBand.messages.some((m) => m.code === "APP_CHECK_FAILED"));
      assert.equal(wsMissingInBand.messages.some((m) => m.type === "room_snapshot"), false);

      // Client-provided boolean cannot spoof App Check verification
      const wsBoolSpoof = await attemptWs({}, [
        { type: "auth", token: "valid-id-token", battleId: "b1", appCheckToken: true, appCheckVerified: true },
      ]);
      assert.equal(wsBoolSpoof.closeCode, 4004);
      assert.ok(wsBoolSpoof.messages.some((m) => m.code === "APP_CHECK_FAILED"));

      // Browser socket with invalid in-band App Check token is rejected with APP_CHECK_FAILED (4004)
      const wsInvalidInBand = await attemptWs({}, [
        { type: "auth", token: "valid-id-token", battleId: "b1", appCheckToken: "forged.token" },
      ]);
      assert.equal(wsInvalidInBand.closeCode, 4004);
      assert.ok(wsInvalidInBand.messages.some((m) => m.code === "APP_CHECK_FAILED"));

      // Browser socket with valid in-band App Check token + Firebase ID token succeeds
      const wsValidInBand = await attemptWs({}, [
        { type: "auth", token: "valid-id-token", battleId: "b1", appCheckToken: "valid-appcheck-token-abc" },
      ]);
      assert.equal(wsValidInBand.opened, true);
      assert.ok(wsValidInBand.messages.some((m) => m.type === "room_snapshot"));
    });

    await withEnv({ NODE_ENV: "production", APP_CHECK_ENFORCEMENT: "monitor" }, async () => {
      // Monitor mode preserves Web/Android HTTP & WS reconnect compatibility without tokens
      const battleMonitor = await fetch(`${baseUrl}/api/battles/b1/media-config`);
      assert.equal(battleMonitor.status, 200);

      const wsMonitor = await attemptWs({}, [
        { type: "auth", token: "valid-id-token", battleId: "b1" },
      ]);
      assert.equal(wsMonitor.opened, true);
      assert.ok(wsMonitor.messages.some((m) => m.type === "room_snapshot"));
    });

    // Scheduled CRON_SECRET execution on retention-cleanup is NOT blocked by App Check enforce mode
    await withEnv({ NODE_ENV: "production", APP_CHECK_ENFORCEMENT: "enforce", CRON_SECRET: "test-cron-secret-123" }, async () => {
      let statusCode = 0;
      let body: any = null;
      const mockRes = {
        setHeader() {},
        getHeader() { return undefined; },
        status(code: number) { statusCode = code; return this; },
        json(payload: any) { body = payload; return this; },
        end() { return this; },
      };
      const mockReq = {
        method: "POST",
        headers: { authorization: "Bearer test-cron-secret-123" },
        socket: { remoteAddress: "127.0.0.1" },
      };
      await handleRetentionCleanup(mockReq, mockRes, { dbs: [] });
      // Passes cron auth & skips App Check (reaches 503 missing admin DB, NOT 401 App Check required)
      assert.equal(statusCode, 503);
      assert.match(String(body?.error || ""), /Admin credentials/i);
    });
  } finally {
    await bridge.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});


