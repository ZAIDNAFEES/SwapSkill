// Fails (exit 1) if the web bundle inside the Android project is stale or still
// has debug UI enabled. Run automatically by `npm run android:build`.
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const assetsDir = path.join(root, "android", "app", "src", "main", "assets", "public", "assets");
const allowDebug = process.argv.includes("--allow-debug");

// Strings that only exist in the fixed call code (they survive minification).
const REQUIRED_MARKERS = [
  ["Connect watchdog armed", "connect watchdog (8s/16s/25s)"],
  ["Connection failed, tap to retry", "retry button"],
  ["callDocCreatedWaiters", "candidate-listener race fix"],
  ["waitForIceGatheringComplete", "callee non-trickle answer"],
];

let failed = false;
const fail = (msg) => { console.error("\u274C " + msg); failed = true; };

if (!fs.existsSync(assetsDir)) {
  fail(`Android web assets not found: ${assetsDir}\n   Run: npx cap sync android`);
} else {
  const files = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
  const blob = files.map((f) => fs.readFileSync(path.join(assetsDir, f), "utf8")).join("\n");
  for (const [marker, label] of REQUIRED_MARKERS) {
    if (blob.includes(marker)) console.log(`\u2705 ${label}`);
    else fail(`MISSING in Android bundle: ${label}  ("${marker}")`);
  }
}

// Debug overlay must be off for release builds.
try {
  const flags = fs.readFileSync(path.join(root, "src", "config", "featureFlags.ts"), "utf8");
  const m = /export const SHOW_CALL_DEBUG\s*=\s*(true|false)/.exec(flags);
  if (m && m[1] === "true" && !allowDebug) {
    fail("SHOW_CALL_DEBUG is true in src/config/featureFlags.ts (debug text would show). Set it to false, or pass --allow-debug for a test build.");
  } else if (m) {
    console.log(`\u2705 SHOW_CALL_DEBUG = ${m[1]}`);
  }
} catch {
  console.warn("\u26A0\uFE0F  Could not read src/config/featureFlags.ts");
}

if (failed) {
  console.error("\n\u274C Android bundle is NOT ready. Do NOT build the APK yet.");
  console.error("   Run:  npm install  &&  npm run android:build");
  process.exit(1);
}
console.log("\n\u2705 Android bundle is up to date. Safe to build the APK in Android Studio.");
