import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  handleAccountActionRequest,
  resolveAccountAction,
} from "../server/accountHandlers.ts";
import {
  hasSubstantiveProfileIdentity,
  isActiveUserProfile,
} from "../src/utils/profileLoader";

const readRepoFile = (relPath: string) =>
  fs.readFileSync(path.join(process.cwd(), relPath), "utf8");

function makeMockRes() {
  const headers: Record<string, string | string[]> = {};
  let statusCode = 200;
  let body: any = undefined;
  let ended = false;
  const res: any = {
    statusCode: 200,
    setHeader(k: string, v: string | string[]) {
      headers[k.toLowerCase()] = v;
    },
    getHeader(k: string) {
      return headers[k.toLowerCase()];
    },
    status(code: number) {
      statusCode = code;
      res.statusCode = code;
      return res;
    },
    json(data: any) {
      body = data;
      return res;
    },
    send(data: any) {
      body = data;
      return res;
    },
    end() {
      ended = true;
      return res;
    },
  };
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
    isEnded: () => ended,
  };
}

test("resolveAccountAction accurately parses account lifecycle actions", () => {
  assert.equal(resolveAccountAction({ url: "/api/account/deactivate", params: {} }), "deactivate");
  assert.equal(resolveAccountAction({ url: "/api/account/reactivate", params: {} }), "reactivate");
  assert.equal(resolveAccountAction({ url: "/api/account/delete", params: {} }), "delete");
  assert.equal(resolveAccountAction({ params: { action: "delete" } }), "delete");
  assert.equal(resolveAccountAction({ url: "/api/account/delete?foo=1", params: {} }), "delete");
  assert.equal(resolveAccountAction({ url: "/api/account/unknown", params: {} }), "unknown");
  assert.equal(resolveAccountAction({ url: "/api/account", params: {} }), "account");
  assert.equal(resolveAccountAction({ url: "/", params: {} }), "");
});

test("account lifecycle API enforces strict CORS, POST method, and Bearer authentication", async () => {
  const blockedOriginReq: any = {
    method: "POST",
    url: "/api/account/delete",
    headers: { origin: "https://malicious.example.com" },
    socket: { remoteAddress: "127.0.0.1" },
    body: { confirmText: "DELETE" },
  };
  const blockedRes = makeMockRes();
  await handleAccountActionRequest(blockedOriginReq, blockedRes.res);
  assert.equal(blockedRes.getStatus(), 403);

  const getReq: any = {
    method: "GET",
    url: "/api/account/delete",
    headers: {},
    socket: { remoteAddress: "127.0.0.1" },
  };
  const getRes = makeMockRes();
  await handleAccountActionRequest(getReq, getRes.res);
  assert.equal(getRes.getStatus(), 405);

  const unauthReq: any = {
    method: "POST",
    url: "/api/account/delete",
    headers: {},
    socket: { remoteAddress: "127.0.0.1" },
    body: { confirmText: "DELETE" },
  };
  const unauthRes = makeMockRes();
  await handleAccountActionRequest(unauthReq, unauthRes.res);
  assert.equal(unauthRes.getStatus(), 401);

  const unknownActionReq: any = {
    method: "POST",
    url: "/api/account/drop-everything",
    headers: {},
    socket: { remoteAddress: "127.0.0.1" },
    body: {},
  };
  const unknownActionRes = makeMockRes();
  await handleAccountActionRequest(unknownActionReq, unknownActionRes.res);
  assert.equal(unknownActionRes.getStatus(), 404);
});

test("isActiveUserProfile and hasSubstantiveProfileIdentity hide deactivated and deleted accounts and restore active ones", () => {
  const baseProfile = {
    uid: "uid-life-1",
    fullName: "Neha Sharma",
    username: "nehasharma",
    skillsToTeach: ["UI Design"],
  };

  assert.equal(isActiveUserProfile(baseProfile), true);
  assert.equal(hasSubstantiveProfileIdentity(baseProfile), true);

  assert.equal(isActiveUserProfile({ ...baseProfile, isDeactivated: true }), false);
  assert.equal(hasSubstantiveProfileIdentity({ ...baseProfile, isDeactivated: true }), false);

  assert.equal(isActiveUserProfile({ ...baseProfile, accountStatus: "deactivated" }), false);
  assert.equal(isActiveUserProfile({ ...baseProfile, accountStatus: "deleted" }), false);

  assert.equal(
    isActiveUserProfile({
      ...baseProfile,
      isDeactivated: false,
      accountStatus: "active",
      deleted: false,
      isDeleted: false,
    }),
    true
  );
});

test("SettingsView exposes both Deactivate Account and Permanently Delete Account options", () => {
  const settings = readRepoFile("src/components/SettingsView.tsx");
  assert.match(settings, /setAccountActionMode\("deactivate"\)/);
  assert.match(settings, /setAccountActionMode\("delete"\)/);
  assert.match(settings, /Deactivate Account/);
  assert.match(settings, /Delete Account Permanently/);
});

test("DeleteAccountConfirmSheet enforces password reauthentication before Deactivate and typed DELETE before Permanent Delete", () => {
  const sheets = readRepoFile("src/components/PremiumConfirmSheets.tsx");
  assert.match(sheets, /reauthenticateWithAccountPassword/);
  assert.match(sheets, /deactivateUserAccount/);
  assert.match(sheets, /permanentlyDeleteUserAccount/);
  assert.match(sheets, /confirmText !== "DELETE"/);
  assert.match(sheets, /step === "reauth"/);
  assert.match(sheets, /requiresRecentLogin/);
});

test("accountLifecycle enforces strictly server-only permanent deletion without client wipe or deleteUser fallback", () => {
  const lifecycle = readRepoFile("src/utils/accountLifecycle.ts");
  assert.match(lifecycle, /callAccountApi\("delete",\s*idToken,\s*\{\s*confirmText:\s*"DELETE"\s*\}\)/);
  assert.equal(lifecycle.includes("performClientAuthorizedDatabaseCleanup"), false);
  assert.equal(lifecycle.includes("deleteUser("), false);

  const serverHandlers = readRepoFile("server/accountHandlers.ts");
  const firestoreIdx = serverHandlers.indexOf("cleanupUserFirestoreData(adminDb, adminApp, authUser.uid)");
  const authDeleteIdx = serverHandlers.indexOf("await adminAuth.deleteUser(authUser.uid)");
  assert.ok(firestoreIdx > 0, "Expected server Firestore cleanup call");
  assert.ok(authDeleteIdx > firestoreIdx, "Must complete Firestore & Storage cleanup before deleting Firebase Auth user");
});

test("AppContext and App gate deactivated accounts to AccountReactivationScreen before preloading feeds", () => {
  const appContext = readRepoFile("src/context/AppContext.tsx");
  const checkDeactivatedIdx = appContext.indexOf("isDocMarkedDeactivated(rawAccountDoc)");
  const preloadIdx = appContext.indexOf("preloadData(user.uid)");
  assert.ok(checkDeactivatedIdx > 0, "AppContext must inspect deactivation state on session start");
  assert.ok(preloadIdx > checkDeactivatedIdx, "Deactivation gate must run before preloadData");

  const appTsx = readRepoFile("src/App.tsx");
  const googleGateIdx = appTsx.indexOf("if (needsGoogleCredentialSetup(firebaseUser))");
  const deactivatedGateIdx = appTsx.indexOf("if (isAccountDeactivated)");
  const profileSetupGateIdx = appTsx.indexOf("if (userProfileExists === false)");
  assert.ok(googleGateIdx > 0 && deactivatedGateIdx > googleGateIdx && profileSetupGateIdx > deactivatedGateIdx);
  assert.match(appTsx, /AccountReactivationScreen/);
});
