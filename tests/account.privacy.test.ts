import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("1. SettingsView uses native Firebase Authentication flows with proper reauthentication and preserves privacy/delete handlers", () => {
  const settingsSrc = readSource("src/components/SettingsView.tsx");
  const emailActionsSrc = readSource("src/utils/firebaseEmailActions.ts");

  // Reauthentication and provider-aware credential management
  assert.match(settingsSrc, /reauthenticateWithCredential/);
  assert.match(settingsSrc, /reauthenticateWithPopup/);
  assert.match(settingsSrc, /linkWithCredential/);
  assert.match(settingsSrc, /updatePassword/);

  // Native Firebase verification, change-email, and password reset wrappers
  assert.match(settingsSrc, /sendVerificationLink/);
  assert.match(settingsSrc, /sendEmailChangeLink/);
  assert.match(settingsSrc, /sendPasswordResetLink/);
  assert.match(settingsSrc, /isUserEmailVerifiedOrTrusted/);
  assert.match(emailActionsSrc, /sendEmailVerification/);
  assert.match(emailActionsSrc, /verifyBeforeUpdateEmail/);
  assert.match(emailActionsSrc, /sendPasswordResetEmail/);

  // No Brevo or custom OTP remnants
  assert.doesNotMatch(settingsSrc, /\/api\/auth\//);
  assert.doesNotMatch(settingsSrc, /brevo/i);
  assert.doesNotMatch(settingsSrc, /otp/i);

  // Provider detection inspects real providerData
  assert.match(settingsSrc, /providerData/);
  assert.match(settingsSrc, /google\.com/);
  assert.match(settingsSrc, /Managed by Google Sign-In/);

  // Preserved privacy toggles and account deletion trigger
  assert.match(settingsSrc, /handleToggleStealth/);
  assert.match(settingsSrc, /handleToggleOnlineVisible/);
  assert.match(settingsSrc, /setShowDeleteConfirm\(true\)/);
  assert.match(settingsSrc, /Delete Account Permanently/);
});

test("2. SettingsView keeps password form expanded, preserves scroll position, and highlights/focuses invalid fields without scrolling", () => {
  const settingsSrc = readSource("src/components/SettingsView.tsx");

  // Password form scroll preservation, noValidate, preventScroll focus, and per-field errors
  assert.match(settingsSrc, /scrollContainerRef/);
  assert.match(settingsSrc, /preventScroll:\s*true/);
  assert.match(settingsSrc, /noValidate/);
  assert.match(settingsSrc, /passwordFieldErrors/);
  assert.match(settingsSrc, /passwordSuccessMsg/);
  assert.match(settingsSrc, /currentPasswordRef/);
  assert.match(settingsSrc, /newPasswordRef/);
  assert.match(settingsSrc, /confirmPasswordRef/);

  // Ensure handleChangePassword & handleAddBackupPassword never auto-collapse the form
  const changePwdMatch = settingsSrc.match(/const handleChangePassword = async[\s\S]*?const handleAddBackupPassword/);
  assert.ok(changePwdMatch, "handleChangePassword block must exist");
  assert.doesNotMatch(changePwdMatch[0], /setShowPasswordPanel\(false\)/);

  const backupPwdMatch = settingsSrc.match(/const handleAddBackupPassword = async[\s\S]*?const handleSendPasswordReset/);
  assert.ok(backupPwdMatch, "handleAddBackupPassword block must exist");
  assert.doesNotMatch(backupPwdMatch[0], /setShowPasswordPanel\(false\)/);
});

test("3. Unverified email/password users are blocked from protected app views while preserving Firebase UID and Google Sign-In", () => {
  const appSrc = readSource("src/App.tsx");
  const appCtxSrc = readSource("src/context/AppContext.tsx");
  const authSrc = readSource("src/components/AuthScreen.tsx");

  // App.tsx gates unverified users on AuthScreen verify mode
  assert.match(appSrc, /isUserEmailVerifiedOrTrusted\(firebaseUser\)/);
  assert.match(appSrc, /if \(!isEmailVerified\)[\s\S]*?<AuthScreen initialMode="verify"/);

  // AppContext defers protected Firestore listeners until verified & supports token refresh reload
  assert.match(appCtxSrc, /onIdTokenChanged/);
  assert.match(appCtxSrc, /refreshAuthVerification/);
  assert.match(appCtxSrc, /isUserEmailVerifiedOrTrusted\(user\)/);

  // AuthScreen implements Check your inbox, resend cooldown, refresh check, and verified-success state
  assert.match(authSrc, /Check your inbox/);
  assert.match(authSrc, /createUserWithEmailAndPassword/);
  assert.match(authSrc, /sendVerificationLink/);
  assert.match(authSrc, /resendCooldownSec/);
  assert.match(authSrc, /verifiedSuccess/);
  assert.match(authSrc, /I've verified my email/);
  assert.match(authSrc, /handleGoogleLogin/);
});
