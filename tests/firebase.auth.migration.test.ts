import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildEmailActionCodeSettings,
  isUserEmailVerifiedOrTrusted,
} from "../src/utils/firebaseEmailActions.ts";

const ROOT = process.cwd();

function listFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === "dist-server" ||
      entry.name === ".git"
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full));
    } else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

test("1. buildEmailActionCodeSettings uses authorized SwapSkill origins and safe production fallback", () => {
  const prodSettings = buildEmailActionCodeSettings("/?authAction=verified", "https://swap-skill1.vercel.app");
  assert.equal(prodSettings.url, "https://swap-skill1.vercel.app/?authAction=verified");
  assert.equal(prodSettings.handleCodeInApp, false);

  const customDomainSettings = buildEmailActionCodeSettings("?authAction=emailChanged", "https://swapskill.app");
  assert.equal(customDomainSettings.url, "https://swapskill.app/?authAction=emailChanged");

  const localSettings = buildEmailActionCodeSettings("/?authAction=verified", "http://localhost:3000");
  assert.equal(localSettings.url, "http://localhost:3000/?authAction=verified");

  const ephemeralPreviewSettings = buildEmailActionCodeSettings(
    "/?authAction=verified",
    "https://ais-dev-example.asia-east1.run.app"
  );
  assert.equal(ephemeralPreviewSettings.url, "https://swap-skill1.vercel.app/?authAction=verified");
});

test("2. isUserEmailVerifiedOrTrusted strictly requires emailVerified for password users while preserving Google Sign-In", () => {
  assert.equal(isUserEmailVerifiedOrTrusted(null), false);
  assert.equal(isUserEmailVerifiedOrTrusted(undefined), false);

  assert.equal(
    isUserEmailVerifiedOrTrusted({
      emailVerified: false,
      providerData: [{ providerId: "password" } as any],
    }),
    false
  );

  assert.equal(
    isUserEmailVerifiedOrTrusted({
      emailVerified: true,
      providerData: [{ providerId: "password" } as any],
    }),
    true
  );

  assert.equal(
    isUserEmailVerifiedOrTrusted({
      emailVerified: false,
      providerData: [{ providerId: "google.com" } as any],
    }),
    true
  );
});

test("3. Obsolete Brevo OTP files, endpoints, env vars, and code references are completely removed", () => {
  assert.equal(fs.existsSync(path.join(ROOT, "server/authOtpHandlers.ts")), false);
  assert.equal(fs.existsSync(path.join(ROOT, "api/auth/[action].ts")), false);
  assert.equal(fs.existsSync(path.join(ROOT, "tests/signup.otp.test.ts")), false);

  const envExample = fs.readFileSync(path.join(ROOT, ".env.example"), "utf8");
  assert.doesNotMatch(envExample, /BREVO_/i);

  const serverTs = fs.readFileSync(path.join(ROOT, "server.ts"), "utf8");
  assert.doesNotMatch(serverTs, /authOtpHandlers/i);
  assert.doesNotMatch(serverTs, /\/api\/auth\/:action/);
  assert.doesNotMatch(serverTs, /hasBrevoConfig/i);

  const codeFiles = [
    ...listFilesRecursive(path.join(ROOT, "src")),
    ...listFilesRecursive(path.join(ROOT, "server")),
    ...listFilesRecursive(path.join(ROOT, "api")),
    ...listFilesRecursive(path.join(ROOT, "tests")),
  ];

  const bannedPatterns = [
    /brevo/i,
    /authOtpHandlers/i,
    /\/api\/auth\/(?!resolve-username\b)/i,
    /signup_otp_challenges/i,
    /signup_otp_proofs/i,
    /signup_proofs/i,
    /brevoOtpVerified/i,
  ];

  for (const filePath of codeFiles) {
    const base = path.basename(filePath);
    if (base === "firebase.auth.migration.test.ts" || base === "account.privacy.test.ts") continue;
    const content = fs.readFileSync(filePath, "utf8");
    for (const pattern of bannedPatterns) {
      assert.doesNotMatch(
        content,
        pattern,
        `Found obsolete reference (${pattern}) in ${path.relative(ROOT, filePath)}`
      );
    }
  }
});
