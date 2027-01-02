#!/usr/bin/env node
/**
 * SwapSkill — Controlled Main-App Fresh-Start Reset Script
 *
 * SAFETY GUARANTEES:
 * - Project allowlist:   ONLY "swapskill-abbe1"
 * - Main DB allowlist:   "(default)" and "ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238"
 * - Campus DB denylist:  "ai-studio-swapskillcampus-812e51c1-3cfd-4974-a434-da3949286e6e" (NEVER TOUCHED)
 * - Dry-run by default:  Requires BOTH --execute AND exact confirmation phrase:
 *                        RESET_MAIN_SWAPSKILL_DATA_AND_AUTH_AND_MEDIA
 * - Preserves system config collections: _serverConfig, countries, languages
 * - Preserves Firestore database infrastructure, rules, indexes, project, and Auth settings
 * - Scopes Firebase Storage deletions strictly to: profiles/, users/, chats/, battles/
 * - Scopes Cloudinary deletions strictly to SwapSkill folders:
 *   swap_skill_profiles/, swap_skill_chat/, swap_skill_verifications/, swap_skill_battles/
 *
 * USAGE (run locally with your own credentials — NEVER commit secrets):
 *   node scripts/reset-main-swapskill.mjs --dry-run
 *   node scripts/reset-main-swapskill.mjs --execute --confirm=RESET_MAIN_SWAPSKILL_DATA_AND_AUTH_AND_MEDIA
 *
 * Optional flags:
 *   --skip-firestore   Skip Firestore reset
 *   --skip-auth        Skip Firebase Auth reset
 *   --skip-storage     Skip Firebase Storage reset
 *   --skip-cloudinary  Skip Cloudinary reset
 *   --max-batches=N    Stop Firestore deletion safely after N batches per DB (default unlimited)
 */

import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { fileURLToPath } from "node:url";
import { applicationDefault, cert, getApp, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";

export const ALLOWED_PROJECT_ID = "swapskill-abbe1";
export const DEFAULT_DB_ID = "(default)";
export const LEGACY_ENTERPRISE_DB_ID = "ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238";
export const CAMPUS_DB_ID = "ai-studio-swapskillcampus-812e51c1-3cfd-4974-a434-da3949286e6e";

export const ALLOWED_MAIN_DB_IDS = Object.freeze([DEFAULT_DB_ID, LEGACY_ENTERPRISE_DB_ID]);
export const DENYLISTED_DB_IDS = new Set([CAMPUS_DB_ID]);

export const PRESERVED_ROOT_COLLECTIONS = new Set([
  "_serverConfig",
  "countries",
  "languages",
]);

export const ALLOWED_STORAGE_PREFIXES = Object.freeze([
  "profiles/",
  "users/",
  "chats/",
  "battles/",
]);

export const ALLOWED_CLOUDINARY_FOLDERS = Object.freeze([
  "swap_skill_profiles",
  "swap_skill_chat",
  "swap_skill_verifications",
  "swap_skill_battles",
]);

export const DEFAULT_STORAGE_BUCKET = `${ALLOWED_PROJECT_ID}.firebasestorage.app`;
export const CONFIRMATION_PHRASE = "RESET_MAIN_SWAPSKILL_DATA_AND_AUTH_AND_MEDIA";
const FIRESTORE_BATCH_LIMIT = 400;
const AUTH_DELETE_PAGE_SIZE = 1000;
const CLOUDINARY_RESOURCE_TYPES = ["image", "video", "raw"];

export function assertSafeProjectId(projectId) {
  const clean = String(projectId || "").trim();
  if (clean !== ALLOWED_PROJECT_ID) {
    throw new Error(
      `[SAFETY ABORT] Project ID "${clean}" is not allowed. Strictly pinned to "${ALLOWED_PROJECT_ID}".`
    );
  }
  return clean;
}

export function assertSafeMainDatabaseId(dbId) {
  const clean = String(dbId || "").trim();
  if (DENYLISTED_DB_IDS.has(clean)) {
    throw new Error(
      `[SAFETY ABORT] Database "${clean}" is DENYLISTED (Campus database). Refusing all access.`
    );
  }
  if (!ALLOWED_MAIN_DB_IDS.includes(clean)) {
    throw new Error(
      `[SAFETY ABORT] Database "${clean}" is not in the explicit main-app allowlist: ${ALLOWED_MAIN_DB_IDS.join(", ")}.`
    );
  }
  return clean;
}

export function isPreservedCollection(collectionId) {
  return PRESERVED_ROOT_COLLECTIONS.has(String(collectionId || "").trim());
}

export function isAllowedStoragePath(objectName) {
  const clean = String(objectName || "").trim().replace(/^\/+/, "");
  if (!clean || clean.includes("..")) return false;
  return ALLOWED_STORAGE_PREFIXES.some((prefix) => clean.startsWith(prefix));
}

export function isAllowedCloudinaryPublicId(publicId) {
  const clean = String(publicId || "").trim().replace(/^\/+/, "");
  if (!clean || clean.includes("..")) return false;
  return ALLOWED_CLOUDINARY_FOLDERS.some(
    (folder) => clean.startsWith(`${folder}/`) || clean === folder
  );
}

function isQuotaError(err) {
  const code = String(err?.code || "").toLowerCase();
  const msg = String(err?.message || err || "").toLowerCase();
  return (
    code === "8" ||
    code.includes("resource-exhausted") ||
    msg.includes("quota exceeded") ||
    msg.includes("resource_exhausted")
  );
}

function isTransientError(err) {
  if (isQuotaError(err)) return false;
  const code = String(err?.code || "").toLowerCase();
  const msg = String(err?.message || err || "").toLowerCase();
  return (
    code === "4" ||
    code === "10" ||
    code === "14" ||
    code.includes("deadline") ||
    code.includes("aborted") ||
    code.includes("unavailable") ||
    msg.includes("econnreset") ||
    msg.includes("socket hang up") ||
    msg.includes("timeout")
  );
}

async function withRetry(label, fn, maxAttempts = 4) {
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return await fn();
    } catch (err) {
      if (isQuotaError(err)) {
        throw new Error(
          `[QUOTA EXHAUSTED] ${label}: Daily Firestore quota reached. Re-run after midnight PT to resume cleanly. (${err?.message || err})`
        );
      }
      if (!isTransientError(err) || attempt >= maxAttempts) {
        throw err;
      }
      const delayMs = Math.min(10_000, 500 * 2 ** (attempt - 1));
      console.warn(`[retry ${attempt}/${maxAttempts}] ${label} failed transiently, retrying in ${delayMs}ms...`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export function parseArgs(argv) {
  const args = {
    execute: argv.includes("--execute"),
    dryRun: true,
    confirm: "",
    skipFirestore: argv.includes("--skip-firestore"),
    skipAuth: argv.includes("--skip-auth"),
    skipStorage: argv.includes("--skip-storage"),
    skipCloudinary: argv.includes("--skip-cloudinary"),
    maxBatches: Infinity,
    bucketName: (process.env.FIREBASE_STORAGE_BUCKET || process.env.VITE_FIREBASE_STORAGE_BUCKET || DEFAULT_STORAGE_BUCKET).trim(),
  };

  if (args.execute && !argv.includes("--dry-run")) {
    args.dryRun = false;
  }

  for (const raw of argv) {
    if (raw.startsWith("--confirm=")) {
      args.confirm = raw.slice("--confirm=".length).trim();
    } else if (raw.startsWith("--max-batches=")) {
      const n = Number(raw.slice("--max-batches=".length).trim());
      if (Number.isFinite(n) && n > 0) args.maxBatches = Math.floor(n);
    } else if (raw.startsWith("--bucket=")) {
      args.bucketName = raw.slice("--bucket=".length).trim();
    }
  }

  return args;
}

function initAdminApp() {
  if (getApps().length > 0) return getApp();

  const envProject = (process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || "").trim();
  if (envProject && envProject !== ALLOWED_PROJECT_ID) {
    throw new Error(
      `[SAFETY ABORT] Refusing environment project "${envProject}". Expected "${ALLOWED_PROJECT_ID}".`
    );
  }

  const saRaw =
    process.env.FIREBASE_SERVICE_ACCOUNT ||
    process.env.FCM_SERVICE_ACCOUNT_KEY ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON ||
    "";

  if (saRaw && saRaw.trim().startsWith("{")) {
    const parsed = JSON.parse(saRaw);
    const projectId = assertSafeProjectId(parsed.project_id || ALLOWED_PROJECT_ID);
    return initializeApp({
      credential: cert({
        projectId,
        clientEmail: parsed.client_email,
        privateKey: String(parsed.private_key || "").replace(/\\n/g, "\n"),
      }),
      projectId,
      storageBucket: DEFAULT_STORAGE_BUCKET,
    });
  }

  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || "").trim();
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY || "").trim();
  if (clientEmail && privateKey) {
    return initializeApp({
      credential: cert({
        projectId: ALLOWED_PROJECT_ID,
        clientEmail,
        privateKey: privateKey.replace(/\\n/g, "\n"),
      }),
      projectId: ALLOWED_PROJECT_ID,
      storageBucket: DEFAULT_STORAGE_BUCKET,
    });
  }

  return initializeApp({
    credential: applicationDefault(),
    projectId: ALLOWED_PROJECT_ID,
    storageBucket: DEFAULT_STORAGE_BUCKET,
  });
}

function openSafeMainDb(app, dbId) {
  const safeId = assertSafeMainDatabaseId(dbId);
  return safeId === DEFAULT_DB_ID ? getFirestore(app) : getFirestore(app, safeId);
}

async function countCollectionRecursive(colRef, counts, pathPrefix) {
  let lastDoc = null;
  let docCount = 0;

  while (true) {
    let q = colRef.orderBy("__name__").limit(FIRESTORE_BATCH_LIMIT);
    if (lastDoc) q = q.startAfter(lastDoc);
    const snap = await withRetry(`list ${pathPrefix}`, () => q.get());
    if (snap.empty) break;

    for (const docSnap of snap.docs) {
      docCount += 1;
      const subCols = await withRetry(`listCollections ${docSnap.ref.path}`, () =>
        docSnap.ref.listCollections()
      );
      for (const subCol of subCols) {
        await countCollectionRecursive(subCol, counts, `${pathPrefix}/${subCol.id}`);
      }
    }

    lastDoc = snap.docs[snap.docs.length - 1];
    if (snap.size < FIRESTORE_BATCH_LIMIT) break;
  }

  if (docCount > 0) {
    counts[pathPrefix] = (counts[pathPrefix] || 0) + docCount;
  }
}

async function inventoryFirestoreDb(app, dbId) {
  const safeId = assertSafeMainDatabaseId(dbId);
  const db = openSafeMainDb(app, safeId);
  const rootCols = await withRetry(`root listCollections ${safeId}`, () => db.listCollections());

  const deletableCounts = {};
  const preservedCounts = {};
  let totalDeletable = 0;
  let totalPreserved = 0;

  for (const colRef of rootCols) {
    const targetMap = isPreservedCollection(colRef.id) ? preservedCounts : deletableCounts;
    await countCollectionRecursive(colRef, targetMap, colRef.id);
  }

  for (const n of Object.values(deletableCounts)) totalDeletable += n;
  for (const n of Object.values(preservedCounts)) totalPreserved += n;

  return { dbId: safeId, rootCollections: rootCols.map((c) => c.id), deletableCounts, preservedCounts, totalDeletable, totalPreserved };
}

async function deleteCollectionRecursive(db, colRef, state, label) {
  let deleted = 0;

  while (state.batchesUsed < state.maxBatches) {
    const snap = await withRetry(`scan ${label}`, () =>
      colRef.limit(FIRESTORE_BATCH_LIMIT).get()
    );
    if (snap.empty) break;

    // First delete nested subcollections under each doc in this page
    for (const docSnap of snap.docs) {
      const subCols = await withRetry(`listSub ${docSnap.ref.path}`, () =>
        docSnap.ref.listCollections()
      );
      for (const subCol of subCols) {
        deleted += await deleteCollectionRecursive(
          db,
          subCol,
          state,
          `${label}/${subCol.id}`
        );
        if (state.batchesUsed >= state.maxBatches) {
          return deleted;
        }
      }
    }

    const batch = db.batch();
    for (const docSnap of snap.docs) {
      batch.delete(docSnap.ref);
    }
    await withRetry(`delete batch ${label}`, () => batch.commit());
    state.batchesUsed += 1;
    deleted += snap.size;
    console.log(`  [Firestore] Deleted ${snap.size} doc(s) from ${label} (batch ${state.batchesUsed})`);
  }

  return deleted;
}

async function resetFirestoreDb(app, dbId, maxBatches) {
  const safeId = assertSafeMainDatabaseId(dbId);
  const db = openSafeMainDb(app, safeId);
  const rootCols = await withRetry(`root listCollections ${safeId}`, () => db.listCollections());
  const state = { batchesUsed: 0, maxBatches };
  let totalDeleted = 0;
  const skippedPreserved = [];

  for (const colRef of rootCols) {
    if (isPreservedCollection(colRef.id)) {
      skippedPreserved.push(colRef.id);
      continue;
    }
    totalDeleted += await deleteCollectionRecursive(db, colRef, state, `${safeId}:${colRef.id}`);
    if (state.batchesUsed >= state.maxBatches) {
      console.warn(`[Firestore] Reached --max-batches=${maxBatches} on ${safeId}. Re-run to continue.`);
      break;
    }
  }

  return { dbId: safeId, totalDeleted, batchesUsed: state.batchesUsed, skippedPreserved };
}

async function inventoryAuthUsers(app) {
  const auth = getAuth(app);
  let total = 0;
  let pageToken = undefined;
  do {
    const page = await withRetry("auth.listUsers", () => auth.listUsers(AUTH_DELETE_PAGE_SIZE, pageToken));
    total += page.users.length;
    pageToken = page.pageToken;
  } while (pageToken);
  return total;
}

async function deleteAllAuthUsers(app) {
  const auth = getAuth(app);
  let deletedTotal = 0;
  let failedTotal = 0;

  while (true) {
    const page = await withRetry("auth.listUsers", () => auth.listUsers(AUTH_DELETE_PAGE_SIZE));
    if (page.users.length === 0) break;

    const uids = page.users.map((u) => u.uid);
    const result = await withRetry("auth.deleteUsers", () => auth.deleteUsers(uids));
    deletedTotal += result.successCount;
    failedTotal += result.failureCount;
    console.log(
      `  [Auth] Deleted ${result.successCount} user(s) (failures=${result.failureCount}, cumulative=${deletedTotal})`
    );
    if (result.failureCount > 0) {
      for (const err of result.errors.slice(0, 5)) {
        console.warn(`    [Auth] Failed index=${err.index}: ${err.error?.message || err.error}`);
      }
      if (result.successCount === 0) {
        throw new Error("[Auth] Deletion stalled with 0 successes in batch.");
      }
    }
  }

  const remaining = await inventoryAuthUsers(app);
  return { deletedTotal, failedTotal, remaining };
}

async function inventoryStorage(app, bucketName) {
  if (!bucketName.startsWith(ALLOWED_PROJECT_ID)) {
    throw new Error(
      `[SAFETY ABORT] Storage bucket "${bucketName}" does not belong to "${ALLOWED_PROJECT_ID}".`
    );
  }
  const bucket = getStorage(app).bucket(bucketName);
  const byPrefix = {};
  let total = 0;

  for (const prefix of ALLOWED_STORAGE_PREFIXES) {
    const [files] = await withRetry(`storage list ${prefix}`, () =>
      bucket.getFiles({ prefix, autoPaginate: true })
    );
    byPrefix[prefix] = files.length;
    total += files.length;
  }
  return { bucketName, byPrefix, total };
}

async function deleteScopedStorage(app, bucketName) {
  if (!bucketName.startsWith(ALLOWED_PROJECT_ID)) {
    throw new Error(
      `[SAFETY ABORT] Storage bucket "${bucketName}" does not belong to "${ALLOWED_PROJECT_ID}".`
    );
  }
  const bucket = getStorage(app).bucket(bucketName);
  let deleted = 0;

  for (const prefix of ALLOWED_STORAGE_PREFIXES) {
    const [files] = await withRetry(`storage list ${prefix}`, () =>
      bucket.getFiles({ prefix, autoPaginate: true })
    );
    for (const file of files) {
      if (!isAllowedStoragePath(file.name)) {
        throw new Error(`[SAFETY ABORT] Refusing to delete out-of-scope Storage path: ${file.name}`);
      }
      await withRetry(`storage delete ${file.name}`, () => file.delete({ ignoreNotFound: true }));
      deleted += 1;
      if (deleted % 50 === 0) {
        console.log(`  [Storage] Deleted ${deleted} file(s)...`);
      }
    }
    console.log(`  [Storage] Prefix "${prefix}": deleted ${files.length} file(s).`);
  }

  const verify = await inventoryStorage(app, bucketName);
  return { bucketName, deleted, remaining: verify.total };
}

function getCloudinaryCredentials() {
  const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || process.env.VITE_CLOUDINARY_CLOUD_NAME || "").trim();
  const apiKey = (process.env.CLOUDINARY_API_KEY || "").trim();
  const apiSecret = (process.env.CLOUDINARY_API_SECRET || "").trim();
  if (!cloudName || !apiKey || !apiSecret) {
    return null;
  }
  const authHeader = `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString("base64")}`;
  return { cloudName, authHeader };
}

async function listCloudinaryFolder(creds, folder, resourceType) {
  const ids = [];
  let nextCursor = "";

  do {
    const url = new URL(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(creds.cloudName)}/resources/${resourceType}/upload`
    );
    url.searchParams.set("prefix", `${folder}/`);
    url.searchParams.set("max_results", "100");
    if (nextCursor) url.searchParams.set("next_cursor", nextCursor);

    const res = await fetch(url.toString(), {
      headers: { Authorization: creds.authHeader },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Cloudinary list failed (${resourceType}/${folder}): HTTP ${res.status} ${body.slice(0, 120)}`);
    }
    const json = await res.json();
    for (const r of json.resources || []) {
      const pid = String(r.public_id || "").trim();
      if (pid && isAllowedCloudinaryPublicId(pid)) {
        ids.push(pid);
      }
    }
    nextCursor = String(json.next_cursor || "");
  } while (nextCursor);

  return ids;
}

async function inventoryCloudinary() {
  const creds = getCloudinaryCredentials();
  if (!creds) {
    return { configured: false, byFolder: {}, total: 0 };
  }

  const byFolder = {};
  let total = 0;

  for (const folder of ALLOWED_CLOUDINARY_FOLDERS) {
    let folderTotal = 0;
    for (const rt of CLOUDINARY_RESOURCE_TYPES) {
      const ids = await listCloudinaryFolder(creds, folder, rt);
      folderTotal += ids.length;
    }
    byFolder[folder] = folderTotal;
    total += folderTotal;
  }

  return { configured: true, cloudName: creds.cloudName, byFolder, total };
}

async function deleteScopedCloudinary() {
  const creds = getCloudinaryCredentials();
  if (!creds) {
    return { configured: false, deleted: 0, remaining: 0 };
  }

  let deleted = 0;
  for (const folder of ALLOWED_CLOUDINARY_FOLDERS) {
    for (const rt of CLOUDINARY_RESOURCE_TYPES) {
      const ids = await listCloudinaryFolder(creds, folder, rt);
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100);
        for (const pid of chunk) {
          if (!isAllowedCloudinaryPublicId(pid)) {
            throw new Error(`[SAFETY ABORT] Refusing out-of-scope Cloudinary asset: ${pid}`);
          }
        }
        const url = new URL(
          `https://api.cloudinary.com/v1_1/${encodeURIComponent(creds.cloudName)}/resources/${rt}/upload`
        );
        for (const pid of chunk) {
          url.searchParams.append("public_ids[]", pid);
        }
        url.searchParams.set("invalidate", "true");

        const res = await fetch(url.toString(), {
          method: "DELETE",
          headers: { Authorization: creds.authHeader },
        });
        if (!res.ok) {
          const body = await res.text().catch(() => "");
          throw new Error(`Cloudinary delete failed (${rt}/${folder}): HTTP ${res.status} ${body.slice(0, 120)}`);
        }
        const json = await res.json();
        const batchDeleted = Object.values(json.deleted || {}).filter((v) => v === "deleted").length;
        deleted += batchDeleted;
        console.log(`  [Cloudinary] Deleted ${batchDeleted} ${rt} asset(s) from ${folder}/`);
      }
    }
  }

  const verify = await inventoryCloudinary();
  return { configured: true, cloudName: creds.cloudName, deleted, remaining: verify.total };
}

async function requireExactConfirmation(cliConfirm) {
  if (cliConfirm === CONFIRMATION_PHRASE) {
    return true;
  }
  if (!process.stdin.isTTY) {
    throw new Error(
      `[SAFETY ABORT] Missing exact confirmation phrase. Pass --confirm=${CONFIRMATION_PHRASE}`
    );
  }
  const rl = readline.createInterface({ input, output });
  try {
    const answer = await rl.question(
      `\nType EXACTLY "${CONFIRMATION_PHRASE}" to proceed with destructive reset: `
    );
    if (answer.trim() !== CONFIRMATION_PHRASE) {
      throw new Error("[SAFETY ABORT] Confirmation phrase did not match. Zero deletions performed.");
    }
    return true;
  } finally {
    rl.close();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  assertSafeProjectId(ALLOWED_PROJECT_ID);

  // Double-check Campus is never in allowlist
  for (const dbId of ALLOWED_MAIN_DB_IDS) {
    assertSafeMainDatabaseId(dbId);
  }

  console.log("================================================================");
  console.log(" SwapSkill MAIN APP Controlled Fresh-Start Reset");
  console.log(` Project:            ${ALLOWED_PROJECT_ID}`);
  console.log(` Main DB Allowlist:  ${ALLOWED_MAIN_DB_IDS.join(", ")}`);
  console.log(` Campus DENYLIST:    ${CAMPUS_DB_ID} (NEVER TOUCHED)`);
  console.log(` Preserved Config:   ${Array.from(PRESERVED_ROOT_COLLECTIONS).join(", ")}`);
  console.log(` Storage Prefixes:   ${ALLOWED_STORAGE_PREFIXES.join(", ")}`);
  console.log(` Cloudinary Folders: ${ALLOWED_CLOUDINARY_FOLDERS.join(", ")}`);
  console.log(` Mode:               ${args.dryRun ? "DRY-RUN (read-only inventory)" : "EXECUTE (DESTRUCTIVE)"}`);
  console.log("================================================================\n");

  const app = initAdminApp();

  // Step 1: Inventory report (always runs before any destructive action)
  if (!args.skipFirestore) {
    console.log("=== Firestore Inventory ===");
    for (const dbId of ALLOWED_MAIN_DB_IDS) {
      const inv = await inventoryFirestoreDb(app, dbId);
      console.log(`\nDatabase: ${inv.dbId}`);
      console.log(`  Deletable docs: ${inv.totalDeletable}`);
      for (const [k, v] of Object.entries(inv.deletableCounts).sort()) {
        console.log(`    - ${k}: ${v}`);
      }
      console.log(`  Preserved config docs: ${inv.totalPreserved}`);
      for (const [k, v] of Object.entries(inv.preservedCounts).sort()) {
        console.log(`    - ${k}: ${v} (KEEP)`);
      }
    }
  }

  if (!args.skipAuth) {
    const authCount = await inventoryAuthUsers(app);
    console.log(`\n=== Firebase Auth Inventory ===\n  Total accounts: ${authCount}`);
  }

  if (!args.skipStorage) {
    const stInv = await inventoryStorage(app, args.bucketName);
    console.log(`\n=== Firebase Storage Inventory (${stInv.bucketName}) ===`);
    console.log(`  Scoped user-generated files: ${stInv.total}`);
    for (const [p, c] of Object.entries(stInv.byPrefix)) {
      console.log(`    - ${p}: ${c}`);
    }
  }

  if (!args.skipCloudinary) {
    const clInv = await inventoryCloudinary();
    console.log("\n=== Cloudinary Inventory ===");
    if (!clInv.configured) {
      console.log("  Skipped: CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET not set.");
    } else {
      console.log(`  Cloud: ${clInv.cloudName} | Scoped assets: ${clInv.total}`);
      for (const [f, c] of Object.entries(clInv.byFolder)) {
        console.log(`    - ${f}/: ${c}`);
      }
    }
  }

  if (args.dryRun) {
    console.log("\n[DRY-RUN COMPLETE] Zero data was deleted.");
    console.log(`To execute after reviewing counts above, run:\n  node scripts/reset-main-swapskill.mjs --execute --confirm=${CONFIRMATION_PHRASE}`);
    return;
  }

  // Step 2: Require exact confirmation phrase before executing ANY deletion
  await requireExactConfirmation(args.confirm);
  console.log("\nConfirmation accepted. Starting scoped reset...\n");

  const summary = {
    firestore: [],
    auth: null,
    storage: null,
    cloudinary: null,
  };

  if (!args.skipFirestore) {
    for (const dbId of ALLOWED_MAIN_DB_IDS) {
      console.log(`[Firestore] Resetting ${dbId}...`);
      const res = await resetFirestoreDb(app, dbId, args.maxBatches);
      summary.firestore.push(res);
    }
  }

  if (!args.skipAuth) {
    console.log("\n[Auth] Deleting all main-app Auth accounts...");
    summary.auth = await deleteAllAuthUsers(app);
  }

  if (!args.skipStorage) {
    console.log(`\n[Storage] Deleting scoped prefixes in ${args.bucketName}...`);
    summary.storage = await deleteScopedStorage(app, args.bucketName);
  }

  if (!args.skipCloudinary) {
    console.log("\n[Cloudinary] Deleting scoped SwapSkill folders...");
    summary.cloudinary = await deleteScopedCloudinary();
  }

  // Step 3: Post-deletion verification
  console.log("\n================================================================");
  console.log(" FINAL RESET & VERIFICATION SUMMARY");
  console.log("================================================================");
  if (!args.skipFirestore) {
    for (const dbId of ALLOWED_MAIN_DB_IDS) {
      const verify = await inventoryFirestoreDb(app, dbId);
      const runInfo = summary.firestore.find((r) => r.dbId === dbId);
      console.log(
        `Firestore ${dbId}: deleted=${runInfo?.totalDeleted ?? 0}, remaining_deletable=${verify.totalDeletable}, preserved_config=${verify.totalPreserved}`
      );
    }
  }
  if (summary.auth) {
    console.log(
      `Firebase Auth: deleted=${summary.auth.deletedTotal}, failed=${summary.auth.failedTotal}, remaining=${summary.auth.remaining}`
    );
  }
  if (summary.storage) {
    console.log(
      `Firebase Storage (${summary.storage.bucketName}): deleted=${summary.storage.deleted}, remaining_in_scope=${summary.storage.remaining}`
    );
  }
  if (summary.cloudinary) {
    if (!summary.cloudinary.configured) {
      console.log("Cloudinary: NOT EXECUTED (missing API credentials in env).");
    } else {
      console.log(
        `Cloudinary (${summary.cloudinary.cloudName}): deleted=${summary.cloudinary.deleted}, remaining_in_scope=${summary.cloudinary.remaining}`
      );
    }
  }
  console.log(`Campus DB (${CAMPUS_DB_ID}): UNTOUCHED`);
}

const isDirectExecution =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectExecution) {
  main().catch((err) => {
    console.error("\n[RESET ERROR]", err?.message || err);
    process.exit(1);
  });
}
