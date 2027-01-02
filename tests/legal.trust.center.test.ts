import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  LEGAL_ROUTES,
  getLegalRouteMeta,
  normalizePathname,
  resolveLegalRouteFromPath,
} from "../src/legal/legalRoutes";
import { LEGAL_DOCUMENTS, OPERATOR_DETAILS } from "../src/legal/legalContent";

const ROOT = path.resolve(import.meta.dirname, "..");

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("SwapSkill Legal & Trust Center", () => {
  it("resolves all 8 required public routes cleanly including trailing slashes and uppercase", () => {
    const expectedPaths = [
      "/privacy",
      "/terms",
      "/community-guidelines",
      "/cookies",
      "/data-deletion",
      "/safety",
      "/intellectual-property",
      "/legal",
    ] as const;

    assert.equal(LEGAL_ROUTES.length, 8);

    for (const expectedPath of expectedPaths) {
      const id = resolveLegalRouteFromPath(expectedPath);
      assert.ok(id, `Expected ${expectedPath} to resolve to a legal route`);
      assert.equal(resolveLegalRouteFromPath(`${expectedPath}/`), id);
      assert.equal(resolveLegalRouteFromPath(expectedPath.toUpperCase()), id);

      const meta = getLegalRouteMeta(id);
      assert.equal(meta.path, expectedPath);
      assert.ok(meta.pageTitle.includes("SwapSkill"));
      assert.ok(meta.description.length > 40);
      assert.ok(LEGAL_DOCUMENTS[id], `Expected document content for ${id}`);
      assert.ok(LEGAL_DOCUMENTS[id].sections.length >= 3);
    }

    assert.equal(resolveLegalRouteFromPath("/"), null);
    assert.equal(resolveLegalRouteFromPath("/chat/abc"), null);
    assert.equal(normalizePathname("/Privacy/"), "/privacy");
  });

  it("grounds legal documentation strictly in actual codebase features and uses verified operator details", () => {
    const privacyText = JSON.stringify(LEGAL_DOCUMENTS.privacy);
    assert.ok(privacyText.includes("Firebase Authentication"));
    assert.ok(privacyText.includes("Firebase Storage"));
    assert.ok(privacyText.includes("Google Sign-In"));
    assert.ok(privacyText.includes("Cloud Firestore"));
    assert.ok(privacyText.includes("Cloudinary"));
    assert.ok(privacyText.includes("WebRTC"));
    assert.ok(privacyText.includes("Message Request"));
    assert.ok(privacyText.includes("call history event"));
    assert.ok(privacyText.includes("comment replies"));
    assert.ok(privacyText.includes("30 days"));
    assert.ok(privacyText.includes("loginLogs"));
    assert.ok(privacyText.includes("DPDP Act, 2023"));
    assert.ok(privacyText.includes("Get Verified"));
    assert.ok(privacyText.includes("Skill Face-Off"));

    const cookiesText = JSON.stringify(LEGAL_DOCUMENTS.cookies);
    assert.ok(cookiesText.includes("localStorage"));
    assert.ok(cookiesText.includes("sessionStorage"));
    assert.ok(cookiesText.includes("IndexedDB"));
    assert.ok(cookiesText.includes("swapskill_geo_cache"));

    const deletionText = JSON.stringify(LEGAL_DOCUMENTS["data-deletion"]);
    assert.ok(deletionText.includes("Deactivate Account"));
    assert.ok(deletionText.includes("Delete Account Permanently"));
    assert.ok(deletionText.includes("Firebase Storage"));
    assert.ok(deletionText.includes("password reauthentication"));
    assert.ok(deletionText.includes("DELETE"));
    assert.ok(deletionText.includes("30 days"));

    const safetyText = JSON.stringify(LEGAL_DOCUMENTS.safety);
    assert.ok(safetyText.includes("Calls Blocked Until Accepted"));

    const termsText = JSON.stringify(LEGAL_DOCUMENTS.terms);
    assert.ok(termsText.includes("non-monetary barter"));
    assert.ok(termsText.includes("Email/Password credential"));

    const legalText = JSON.stringify(LEGAL_DOCUMENTS.legal);
    assert.ok(legalText.includes(OPERATOR_DETAILS.operatorName));
    assert.ok(legalText.includes(OPERATOR_DETAILS.location));
    assert.ok(legalText.includes(OPERATOR_DETAILS.grievanceOfficerName));
    assert.ok(legalText.includes(OPERATOR_DETAILS.contactEmail));
    assert.ok(legalText.includes(OPERATOR_DETAILS.courtCity));
  });

  it("renders public legal routes before splash, onboarding, and Firebase auth gates in App.tsx", () => {
    const appSource = readSource("src/App.tsx");
    const renderFlowIdx = appSource.indexOf("const renderFlow = () =>");
    const activeLegalCheckIdx = appSource.indexOf("if (activeLegalRoute)", renderFlowIdx);
    const splashCheckIdx = appSource.indexOf("if (!isSplashFinished", renderFlowIdx);
    const onboardingCheckIdx = appSource.indexOf("if (!isOnboardingFinished", renderFlowIdx);
    const authCheckIdx = appSource.indexOf("if (!firebaseUser)", renderFlowIdx);

    assert.ok(renderFlowIdx > -1);
    assert.ok(activeLegalCheckIdx > renderFlowIdx);
    assert.ok(activeLegalCheckIdx < splashCheckIdx);
    assert.ok(activeLegalCheckIdx < onboardingCheckIdx);
    assert.ok(activeLegalCheckIdx < authCheckIdx);
    assert.ok(appSource.includes("applyLegalPageMetadata(activeLegalRoute)"));
  });

  it("configures SEO meta tags, OpenGraph/Twitter tags, JSON-LD, and accessible legal links", () => {
    const routesSource = readSource("src/legal/legalRoutes.ts");
    const trustCenterSource = readSource("src/components/legal/LegalTrustCenter.tsx");
    const settingsSource = readSource("src/components/SettingsView.tsx");
    const authSource = readSource("src/components/AuthScreen.tsx");
    const onboardingSource = readSource("src/components/Onboarding.tsx");
    const footerSource = readSource("src/components/legal/LegalFooter.tsx");
    const vercelConfig = JSON.parse(readSource("vercel.json"));

    assert.ok(routesSource.includes("twitter:card"));
    assert.ok(routesSource.includes("og:site_name"));
    assert.ok(routesSource.includes("application/ld+json"));
    assert.ok(trustCenterSource.includes("Policy Directory"));
    assert.ok(trustCenterSource.includes("renderTextWithPolicyLinks"));

    assert.ok(settingsSource.includes("LEGAL_ROUTES.map"));
    assert.ok(settingsSource.includes("/data-deletion"));
    assert.ok(authSource.includes("/privacy"));
    assert.ok(authSource.includes("/terms"));
    assert.ok(authSource.includes("/cookies"));
    assert.ok(authSource.includes("/intellectual-property"));
    assert.ok(authSource.includes("/legal"));
    assert.ok(onboardingSource.includes("/privacy"));
    assert.ok(onboardingSource.includes("/terms"));
    assert.ok(footerSource.includes("privacyAndData"));
    assert.ok(footerSource.includes("rulesAndSafety"));
    assert.ok(footerSource.includes("/legal"));

    const hasSpaRewrite = Array.isArray(vercelConfig.rewrites) &&
      vercelConfig.rewrites.some(
        (rule: { source?: string; destination?: string }) =>
          rule.destination === "/index.html" && String(rule.source).includes("(?!api/|__/)")
      );
    assert.equal(hasSpaRewrite, true);
  });
});
