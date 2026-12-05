import assert from "node:assert/strict";
import test from "node:test";
import {
  groupMyFaceOffBattles,
  isFaceOffBattleDeadlineExpired,
  shouldFallbackFromFaceOffHttpStatus,
} from "../server/faceOffLogic.ts";
import { mapAdminDbError, resolveAction } from "../server/faceOffHandler.ts";

test("shouldFallbackFromFaceOffHttpStatus falls back for 404, 405, 500-505+, and ADMIN_DB_UNAVAILABLE", () => {
  for (const status of [404, 405, 500, 502, 503, 504, 505, 520]) {
    assert.equal(
      shouldFallbackFromFaceOffHttpStatus(status),
      true,
      `Expected status ${status} to trigger Firestore fallback`
    );
  }

  assert.equal(shouldFallbackFromFaceOffHttpStatus(400, "ADMIN_DB_UNAVAILABLE"), true);

  for (const status of [200, 201, 400, 401, 403, 409, 429]) {
    assert.equal(
      shouldFallbackFromFaceOffHttpStatus(status),
      false,
      `Expected status ${status} NOT to trigger Firestore fallback`
    );
  }
});

test("groupMyFaceOffBattles separates deadline-expired pending_invite & open battles from active battles", () => {
  const now = 1_800_000_000_000;
  const battles = [
    {
      id: "expired-invite-to-me",
      status: "pending_invite",
      opponentId: "user-1",
      submissionDeadlineMs: now - 60_000,
    },
    {
      id: "expired-open-spot",
      status: "open",
      opponentId: null,
      submissionDeadlineMs: now - 5_000,
    },
    {
      id: "live-invite-to-me",
      status: "pending_invite",
      opponentId: "user-1",
      submissionDeadlineMs: now + 3_600_000,
    },
    {
      id: "live-submitting",
      status: "submitting",
      opponentId: "user-2",
      submissionDeadlineMs: now + 3_600_000,
    },
    {
      id: "live-voting",
      status: "voting",
      opponentId: "user-2",
      submissionDeadlineMs: now - 10_000,
    },
    {
      id: "finished",
      status: "completed",
      opponentId: "user-2",
      submissionDeadlineMs: now - 86_400_000,
    },
  ];

  const grouped = groupMyFaceOffBattles(battles, "user-1", now);

  assert.deepEqual(
    grouped.pendingInvites.map((b) => b.id),
    ["live-invite-to-me"]
  );
  assert.deepEqual(
    grouped.active.map((b) => b.id),
    ["live-submitting", "live-voting"]
  );
  assert.deepEqual(
    grouped.completed.map((b) => b.id),
    ["finished"]
  );
  assert.deepEqual(
    grouped.archived.map((b) => b.id),
    ["expired-invite-to-me", "expired-open-spot"]
  );

  assert.equal(isFaceOffBattleDeadlineExpired(battles[0], now), true);
  assert.equal(isFaceOffBattleDeadlineExpired(battles[4], now), false);
});

test("resolveAction reads Express params.route, Vercel query.route, or request path", () => {
  assert.equal(resolveAction({ params: { route: "create" } }), "create");
  assert.equal(resolveAction({ query: { route: ["respond"] } }), "respond");
  assert.equal(resolveAction({ path: "/api/face-off/submit/" }), "submit");
  assert.equal(resolveAction({ url: "/api/face-off/vote?foo=1" }), "vote");
});

test("mapAdminDbError returns 503 ADMIN_DB_UNAVAILABLE for credential/metadata lookup failures", () => {
  const metadataErr = mapAdminDbError(new Error("Unable to detect a Project Id in the current environment."));
  assert.equal(metadataErr.status, 503);
  assert.equal(metadataErr.code, "ADMIN_DB_UNAVAILABLE");

  const tokenErr = mapAdminDbError(new Error("Could not refresh access token: ENOTFOUND metadata.google.internal"));
  assert.equal(tokenErr.status, 503);
  assert.equal(tokenErr.code, "ADMIN_DB_UNAVAILABLE");

  const validationErr = mapAdminDbError({ statusCode: 400, code: "BAD_REQUEST", message: "Invalid input" });
  assert.equal(validationErr.status, 400);
});
