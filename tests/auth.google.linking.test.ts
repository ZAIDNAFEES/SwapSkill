import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  evaluatePasswordStrength,
  getPendingGoogleUsernameStorageKey,
  hasGoogleProvider,
  hasPasswordProvider,
  needsGoogleCredentialSetup,
  normalizeUsername,
  validateUsernameFormat,
} from "../src/utils/authPolicy.ts";

const readRepoFile = (relPath: string) =>
  fs.readFileSync(path.join(process.cwd(), relPath), "utf8");

test("Username normalization and validation enforces unique safe handles", () => {
  assert.equal(normalizeUsername("  @@Alex_Dev 99 "), "alex_dev99");
  assert.equal(validateUsernameFormat("  @Alex.Rivera ").valid, true);
  assert.equal(validateUsernameFormat("a1b").valid, true);
  assert.equal(validateUsernameFormat("user_01").valid, true);

  assert.equal(validateUsernameFormat("").valid, false);
  assert.equal(validateUsernameFormat("ab").valid, false);
  assert.equal(validateUsernameFormat("a".repeat(31)).valid, false);
  assert.equal(validateUsernameFormat(".leadingdot").valid, false);
  assert.equal(validateUsernameFormat("trailing_").valid, false);
  assert.equal(validateUsernameFormat("two..dots").valid, false);
  assert.equal(validateUsernameFormat("dot._under").valid, false);
  assert.equal(validateUsernameFormat("bad-char!").valid, false);
  assert.equal(validateUsernameFormat("admin").valid, false);
  assert.equal(validateUsernameFormat("swapskill").valid, false);
});

test("Password strength validation enforces strong credentials cleanly", () => {
  assert.equal(evaluatePasswordStrength("").isAcceptable, false);
  assert.equal(evaluatePasswordStrength("Short1!").isAcceptable, false);
  assert.equal(evaluatePasswordStrength("alllowercase123").isAcceptable, false);
  assert.equal(evaluatePasswordStrength("ALLUPPERCASE123").isAcceptable, false);
  assert.equal(evaluatePasswordStrength("NoNumbersOrSymbols").isAcceptable, false);
  assert.equal(evaluatePasswordStrength("Has Space1!").isAcceptable, false);

  const good = evaluatePasswordStrength("SwapSkill1");
  assert.equal(good.isAcceptable, true);
  assert.ok(good.score >= 3);

  const strong = evaluatePasswordStrength("SwapSkill#2026");
  assert.equal(strong.isAcceptable, true);
  assert.equal(strong.score, 4);
  assert.equal(strong.label, "Strong");
});

test("Google provider and password credential linking gate covers new and legacy accounts", () => {
  assert.equal(needsGoogleCredentialSetup(null), false);
  assert.equal(needsGoogleCredentialSetup(undefined), false);

  const googleOnlyUser = {
    providerData: [{ providerId: "google.com" }] as any,
  };
  assert.equal(hasGoogleProvider(googleOnlyUser), true);
  assert.equal(hasPasswordProvider(googleOnlyUser), false);
  assert.equal(needsGoogleCredentialSetup(googleOnlyUser), true);

  const linkedGooglePasswordUser = {
    providerData: [{ providerId: "google.com" }, { providerId: "password" }] as any,
  };
  assert.equal(hasGoogleProvider(linkedGooglePasswordUser), true);
  assert.equal(hasPasswordProvider(linkedGooglePasswordUser), true);
  assert.equal(needsGoogleCredentialSetup(linkedGooglePasswordUser), false);

  const emailPasswordOnlyUser = {
    providerData: [{ providerId: "password" }] as any,
  };
  assert.equal(hasGoogleProvider(emailPasswordOnlyUser), false);
  assert.equal(hasPasswordProvider(emailPasswordOnlyUser), true);
  assert.equal(needsGoogleCredentialSetup(emailPasswordOnlyUser), false);

  assert.equal(
    getPendingGoogleUsernameStorageKey("uid_abc123"),
    "swap_pending_google_username_uid_abc123"
  );
});

test("Google credential linking connects on same UID and never stores passwords in Firestore", () => {
  const linkHelperSrc = readRepoFile("src/utils/passwordAndUsername.ts");
  assert.match(linkHelperSrc, /EmailAuthProvider\.credential/);
  assert.match(linkHelperSrc, /linkWithCredential/);
  assert.match(linkHelperSrc, /auth\/requires-recent-login/);

  const googleSvcSrc = readRepoFile("src/services/GoogleAuthService.ts");
  // Must NOT auto-generate random usernames or dummy profile docs for new Google users
  assert.ok(!googleSvcSrc.includes("Math.random() * 9000"));
  assert.ok(!googleSvcSrc.includes("setDoc(userDocRef"));
  assert.match(googleSvcSrc, /needsPasswordSetup/);
  assert.match(googleSvcSrc, /needsUsernameSetup/);
  assert.match(googleSvcSrc, /reauthenticateCurrentGoogleUser/);

  const authScreenSrc = readRepoFile("src/components/AuthScreen.tsx");
  assert.match(authScreenSrc, /mode === "google_setup"/);
  assert.match(authScreenSrc, /linkEmailPasswordToCurrentUser/);
  assert.match(authScreenSrc, /checkUsernameAvailability/);
  assert.match(authScreenSrc, /\/api\/auth\/resolve-username/);
  // Password fields must never be persisted to Firestore anywhere in auth components
  assert.ok(!/setDoc\([\s\S]*password\s*:/.test(authScreenSrc));
  assert.ok(!/updateDoc\([\s\S]*password\s*:/.test(authScreenSrc));
  assert.ok(!/setDoc\([\s\S]*password\s*:/.test(googleSvcSrc));
});

test("App routing and AppContext gate unlinked Google users before ProfileSetup or main app", () => {
  const appSrc = readRepoFile("src/App.tsx");
  const idxEmail = appSrc.indexOf("if (!isEmailVerified)");
  const idxGoogleSetup = appSrc.indexOf("if (needsGoogleCredentialSetup(firebaseUser))");
  const idxProfileSetup = appSrc.indexOf("if (userProfileExists === false)");

  assert.ok(idxEmail > 0);
  assert.ok(idxGoogleSetup > idxEmail, "Google credential setup must run after verification check");
  assert.ok(
    idxProfileSetup > idxGoogleSetup,
    "Google credential setup must gate before ProfileSetup and main tabs"
  );

  const appCtxSrc = readRepoFile("src/context/AppContext.tsx");
  assert.match(
    appCtxSrc,
    /isUserEmailVerifiedOrTrusted\(user\)\s*&&\s*!needsGoogleCredentialSetup\(user\)/
  );
  assert.match(
    appCtxSrc,
    /isUserEmailVerifiedOrTrusted\(tokenUser\)\s*&&\s*!needsGoogleCredentialSetup\(tokenUser\)/
  );

  const profileSetupSrc = readRepoFile("src/components/ProfileSetup.tsx");
  assert.match(profileSetupSrc, /getPendingGoogleUsernameStorageKey/);
  assert.match(profileSetupSrc, /validateUsernameFormat/);
  assert.match(profileSetupSrc, /checkUsernameAvailability/);
});

test("Username resolution backend route handles rate limiting, normalization, and private email lookup", () => {
  const serverSrc = readRepoFile("server.ts");
  assert.match(serverSrc, /\/api\/auth\/resolve-username/);
  assert.match(serverSrc, /collection\("private"\)/);

  const vercelEndpointSrc = readRepoFile("api/auth/resolve-username.ts");
  assert.match(vercelEndpointSrc, /checkRateLimit/);
  assert.match(vercelEndpointSrc, /\/private\/account/);
});
