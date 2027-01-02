import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { LEGAL_DOCUMENTS, OPERATOR_DETAILS } from "../src/legal/legalContent";

test("Legal (1 & 5): legalContent uses real individual operator details with zero placeholders and lists Vercel", () => {
  const raw = fs.readFileSync(path.join(process.cwd(), "src", "legal", "legalContent.ts"), "utf8");

  assert.equal(raw.includes("PLACEHOLDER_NOTICES"), false);
  assert.equal(raw.includes("placeholder.swapskill"), false);
  assert.equal(raw.includes("— Placeholder]"), false);
  assert.equal(raw.includes('tone: "placeholder"'), false);

  assert.equal(OPERATOR_DETAILS.operatorName, "ZAID NAFEES SIDDIQUI");
  assert.equal(OPERATOR_DETAILS.grievanceOfficerName, "Zaid Nafees Siddiqui");
  assert.equal(OPERATOR_DETAILS.contactEmail, "swapskillceo@gmail.com");
  assert.equal(OPERATOR_DETAILS.courtCity, "Prayagraj");

  assert.equal(raw.includes("ZAID NAFEES SIDDIQUI"), true);
  assert.equal(raw.includes("Zaid Nafees Siddiqui"), true);
  assert.equal(raw.includes("swapskillceo@gmail.com"), true);
  assert.equal(raw.includes("Prayagraj, Uttar Pradesh, India"), true);

  const providersSection = LEGAL_DOCUMENTS.privacy.sections.find((s) => s.id === "third-party-services");
  assert.ok(providersSection?.bullets?.some((b) => b.label === "Vercel"));
});

test("Legal (2): /data-deletion explains email deletion request for users without app access", () => {
  const erasureSection = LEGAL_DOCUMENTS["data-deletion"].sections.find(
    (s) => s.id === "exceptions-and-manual-erasure"
  );
  const bullet = erasureSection?.bullets?.find((b) => /email/i.test(b.label || "") || /app access/i.test(b.label || ""));
  assert.ok(bullet);
  assert.equal(bullet.text.includes("swapskillceo@gmail.com"), true);
  assert.equal(/without app access|no longer have access/i.test(bullet.text), true);
});

test("Legal (3): 18+ requirement is stated in Terms & Privacy Policy and enforced with unchecked checkboxes + timestamp", () => {
  const termsText = JSON.stringify(LEGAL_DOCUMENTS.terms);
  const privacyText = JSON.stringify(LEGAL_DOCUMENTS.privacy);
  assert.equal(/18/.test(termsText), true);
  assert.equal(/18/.test(privacyText), true);

  const authScreen = fs.readFileSync(path.join(process.cwd(), "src", "components", "AuthScreen.tsx"), "utf8");
  assert.equal(authScreen.includes("useState(false)"), true);
  assert.equal(authScreen.includes("auth-signup-age-18-checkbox"), true);
  assert.equal(authScreen.includes("auth-google-age-18-checkbox"), true);
  assert.equal(authScreen.includes("I am 18 or older"), true);

  const appTsx = fs.readFileSync(path.join(process.cwd(), "src", "App.tsx"), "utf8");
  assert.equal(appTsx.includes("existing-user-age-18-checkbox"), true);
  assert.equal(appTsx.includes("recordUserAge18Confirmation"), true);

  const ageHelper = fs.readFileSync(path.join(process.cwd(), "src", "utils", "ageConfirmation.ts"), "utf8");
  assert.equal(ageHelper.includes("ageConfirmed18Plus: true"), true);
  assert.equal(ageHelper.includes("ageConfirmedAt: serverTimestamp()"), true);
});

test("Legal (4): security.ts removes ipapi.co and uses ipwho.is / freeipapi.com", () => {
  const securityTs = fs.readFileSync(path.join(process.cwd(), "src", "utils", "security.ts"), "utf8");
  assert.equal(/\bipapi\.co\b/i.test(securityTs), false);
  assert.equal(securityTs.includes("https://ipwho.is/"), true);
  assert.equal(securityTs.includes("https://freeipapi.com/api/json"), true);
});
