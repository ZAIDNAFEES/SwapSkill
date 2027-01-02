import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildContentSecurityPolicy } from "../server/securityUtils";
import {
  getConfiguredSentryDsn,
  initCrashMonitoring,
  isCrashMonitoringEnabled,
  sanitizeSentryBreadcrumb,
  sanitizeSentryEvent,
} from "../src/services/crashMonitoring";

test("Phase 3 (1): Android release signing reads env vars or untracked keystore.properties and ignores keystores", () => {
  const gradle = fs.readFileSync(path.join(process.cwd(), "android", "app", "build.gradle"), "utf8");
  assert.equal(gradle.includes("keystore.properties"), true);
  assert.equal(gradle.includes("ANDROID_KEYSTORE_FILE"), true);
  assert.equal(gradle.includes("ANDROID_KEYSTORE_PASSWORD"), true);
  assert.equal(gradle.includes("ANDROID_KEY_ALIAS"), true);
  assert.equal(gradle.includes("ANDROID_KEY_PASSWORD"), true);
  assert.equal(gradle.includes("signingConfig signingConfigs.release"), true);
  assert.equal(gradle.includes("debuggable false"), true);

  const rootIgnore = fs.readFileSync(path.join(process.cwd(), ".gitignore"), "utf8");
  const androidIgnore = fs.readFileSync(path.join(process.cwd(), "android", ".gitignore"), "utf8");
  for (const pattern of ["keystore.properties", "*.keystore", "*.jks"]) {
    assert.equal(rootIgnore.includes(pattern), true, `.gitignore missing ${pattern}`);
    assert.equal(androidIgnore.includes(pattern), true, `android/.gitignore missing ${pattern}`);
  }

  assert.equal(fs.existsSync(path.join(process.cwd(), "android", "keystore.properties")), false);
  assert.equal(fs.existsSync(path.join(process.cwd(), "android", "app", "keystore.properties")), false);
});

test("Phase 3 (2): index.html removes user-scalable=no and maximum-scale zoom block", () => {
  const html = fs.readFileSync(path.join(process.cwd(), "index.html"), "utf8");
  assert.equal(/user-scalable\s*=\s*no/i.test(html), false);
  assert.equal(/maximum-scale\s*=/i.test(html), false);
  assert.equal(/<meta\s+name="viewport"\s+content="[^"]*width=device-width,\s*initial-scale=1\.0/i.test(html), true);
});

test("Phase 3 (3): Sentry crash monitoring stays off without DSN, strips PII/messages/tokens, and updates CSP + Privacy Policy", () => {
  assert.equal(getConfiguredSentryDsn({ VITE_SENTRY_DSN: "" }), "");
  assert.equal(initCrashMonitoring({ VITE_SENTRY_DSN: "" }), false);
  assert.equal(isCrashMonitoringEnabled(), false);

  const scrubbedEvent = sanitizeSentryEvent({
    user: { id: "u1", email: "user@example.com", ip_address: "1.2.3.4" },
    message: "Auth failed for user@example.com with Bearer secret_abc_123",
    request: {
      url: "https://swapskill.app/api/call?idToken=eyJhbGciOiJSUzI1NiJ9.payload123.sig456&room=1",
      query_string: "idToken=secret_token&foo=bar",
      headers: {
        authorization: "Bearer eyJhbGciOiJSUzI1NiJ9.payload123.sig456",
        cookie: "session=xyz",
        "x-firebase-appcheck": "appcheck-secret",
        "content-type": "application/json",
      },
      cookies: { session: "xyz" },
      data: { message: "private chat", email: "user@example.com" },
    },
    extra: {
      email: "user@example.com",
      message: "Hello private message",
      text: "Secret chat text",
      token: "tok_123",
      safeCount: 3,
    },
    exception: {
      values: [
        {
          type: "Error",
          value: "Failed for alice@example.com token eyJhbGciOiJSUzI1NiJ9.payload123.sig456",
        },
      ],
    },
  });

  assert.ok(scrubbedEvent);
  assert.equal("user" in scrubbedEvent, false);
  assert.equal(scrubbedEvent.request?.cookies, undefined);
  assert.equal(scrubbedEvent.request?.data, undefined);
  assert.equal(scrubbedEvent.request?.headers?.authorization, undefined);
  assert.equal(scrubbedEvent.request?.headers?.cookie, undefined);
  assert.equal(scrubbedEvent.request?.headers?.["x-firebase-appcheck"], undefined);
  assert.equal(scrubbedEvent.request?.url?.includes("payload123"), false);
  assert.equal(scrubbedEvent.request?.query_string?.toString().includes("secret_token"), false);
  assert.equal(scrubbedEvent.extra?.email, "[redacted]");
  assert.equal(scrubbedEvent.extra?.message, "[redacted]");
  assert.equal(scrubbedEvent.extra?.text, "[redacted]");
  assert.equal(scrubbedEvent.extra?.token, "[redacted]");
  assert.equal(scrubbedEvent.extra?.safeCount, 3);
  assert.equal(scrubbedEvent.message?.includes("user@example.com"), false);
  assert.equal(scrubbedEvent.message?.includes("secret_abc_123"), false);
  assert.equal(scrubbedEvent.exception?.values?.[0]?.value?.includes("alice@example.com"), false);
  assert.equal(scrubbedEvent.exception?.values?.[0]?.value?.includes("payload123"), false);

  assert.equal(sanitizeSentryBreadcrumb({ category: "ui.input", message: "typed secret" }), null);
  const cleanCrumb = sanitizeSentryBreadcrumb({
    category: "fetch",
    message: "GET https://api.example.com?idToken=abc123&email=bob@example.com",
    data: { url: "https://api.example.com?token=secret", body: "chat text" },
  });
  assert.ok(cleanCrumb);
  assert.equal(cleanCrumb.message?.includes("abc123"), false);
  assert.equal(cleanCrumb.message?.includes("bob@example.com"), false);
  assert.equal(cleanCrumb.data?.body, "[redacted]");
  assert.equal(String(cleanCrumb.data?.url).includes("secret"), false);

  const csp = buildContentSecurityPolicy(true);
  assert.equal(csp.includes("https://*.ingest.sentry.io"), true);
  assert.equal(csp.includes("https://*.ingest.us.sentry.io"), true);

  const vercelJson = fs.readFileSync(path.join(process.cwd(), "vercel.json"), "utf8");
  assert.equal(vercelJson.includes("https://*.ingest.sentry.io"), true);

  const legal = fs.readFileSync(path.join(process.cwd(), "src", "legal", "legalContent.ts"), "utf8");
  assert.equal(legal.includes("Sentry (Crash Monitoring"), true);
});

test("Phase 3 (4): boot.js shows the failed file on Unable to load app modules screen", () => {
  const bootJs = fs.readFileSync(path.join(process.cwd(), "public", "boot.js"), "utf8");
  const listeners: Record<string, Array<(ev: any) => void>> = {};
  const msgEl = { textContent: "" };
  const boxEl = { style: { display: "none" } };
  const store: Record<string, string> = { swapskill_boot_retry_at: String(Date.now()) };

  const sandbox: any = {
    window: {
      location: { origin: "https://swapskill.app", reload: () => {} },
      __SWAPSKILL_BOOTED__: false,
      __SWAPSKILL_MODULES_LOADED__: false,
      addEventListener: (name: string, fn: (ev: any) => void) => {
        listeners[name] = listeners[name] || [];
        listeners[name].push(fn);
      },
    },
    document: {
      documentElement: { style: {} },
      body: { style: {} },
      getElementById: (id: string) => {
        if (id === "boot-fallback-action") return boxEl;
        if (id === "boot-fallback-msg") return msgEl;
        return null;
      },
    },
    sessionStorage: {
      getItem: (k: string) => store[k] || null,
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
      removeItem: (k: string) => {
        delete store[k];
      },
    },
    URL,
    ErrorEvent: class MockErrorEvent {
      message: string;
      filename: string;
      constructor(message: string, filename = "") {
        this.message = message;
        this.filename = filename;
      }
    },
    setTimeout: () => 0,
  };
  sandbox.window.sessionStorage = sandbox.sessionStorage;

  vm.runInNewContext(bootJs, sandbox);
  const errorHandlers = listeners.error || [];
  assert.equal(errorHandlers.length > 0, true);

  errorHandlers[0]({
    target: { tagName: "SCRIPT", src: "https://swapskill.app/assets/HomeView-abc123.js" },
  });

  assert.equal(boxEl.style.display, "flex");
  assert.equal(msgEl.textContent.includes("Unable to load app modules"), true);
  assert.equal(msgEl.textContent.includes("/assets/HomeView-abc123.js"), true);
});
