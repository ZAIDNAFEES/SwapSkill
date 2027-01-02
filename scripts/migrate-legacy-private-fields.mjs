#!/usr/bin/env node
/**
 * SwapSkill — Safe Legacy Private Field Migration Script
 *
 * Moves legacy private/device/token fields OFF public root `users/{uid}` and
 * `profiles/{uid}` documents and preserves them in owner-only subcollections:
 *   - users/{uid}/security/tokens : pushToken, fcmTokens, voipTokens
 *   - users/{uid}/security/stats  : lastIP, lastLocation, lastDevice, lastBrowser
 *
 * SAFETY GUARANTEES:
 * - Project strictly pinned to:  "swapskill-abbe1"
 * - Database allowlist:          "(default)" (default) and optional legacy Enterprise DB
 *                                "ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238"
 * - Campus DB denylist:          "ai-studio-swapskillcampus-812e51c1-3cfd-4974-a434-da3949286e6e" (NEVER TOUCHED)
 * - Dry-run by default:          Requires BOTH --execute AND exact confirmation phrase:
 *                                --confirm=MIGRATE_LEGACY_PRIVATE_FIELDS
 * - Preserves ALL user IDs, user docs, profile docs, and public profile fields
 * - Never deletes any user document or profile document
 * - Never logs raw tokens or raw IP addresses (field names & counts only)
 * - Atomic per user via Firestore WriteBatch (preserve in subcollection + delete legacy root keys)
 *
 * USAGE (run locally with your own Firebase Admin credentials — NEVER commit secrets):
 *   node scripts/migrate-legacy-private-fields.mjs --dry-run
 *   node scripts/migrate-legacy-private-fields.mjs --dry-run --include-legacy-db
 *   node scripts/migrate-legacy-private-fields.mjs --execute --confirm=MIGRATE_LEGACY_PRIVATE_FIELDS
 */

import { fileURLToPath } from "node:url";
import { applicationDefault, cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldPath, FieldValue, getFirestore } from "firebase-admin/firestore";

export const ALLOWED_PROJECT_ID = "swapskill-abbe1";
export const DEFAULT_DB_ID = "(default)";
export const LEGACY_ENTERPRISE_DB_ID = "ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238";
export const CAMPUS_DB_ID = "ai-studio-swapskillcampus-812e51c1-3cfd-4974-a434-da3949286e6e";

export const ALLOWED_MAIN_DB_IDS = Object.freeze([DEFAULT_DB_ID, LEGACY_ENTERPRISE_DB_ID]);
export const DENYLISTED_DB_IDS = new Set([CAMPUS_DB_ID]);

export const CONFIRMATION_PHRASE = "MIGRATE_LEGACY_PRIVATE_FIELDS";
export const SOURCE_COLLECTIONS = Object.freeze(["users", "profiles"]);

export const TOKEN_FIELDS = Object.freeze(["pushToken", "fcmTokens", "voipTokens"]);
export const STATS_FIELDS = Object.freeze(["lastIP", "lastLocation", "lastDevice", "lastBrowser"]);
export const ALL_LEGACY_PRIVATE_FIELDS = Object.freeze([...TOKEN_FIELDS, ...STATS_FIELDS]);

const PAGE_SIZE = 200;

export function assertSafeProjectId(projectId) {
  const clean = String(projectId || "").trim();
  if (clean !== ALLOWED_PROJECT_ID) {
    throw new Error(
      `[SAFETY ABORT] Project ID "${clean}" is not allowed. Strictly pinned to "${ALLOWED_PROJECT_ID}".`
    );
  }
  return clean;
}

export function assertSafeMigrationDatabaseId(dbId) {
  const clean = String(dbId || "").trim();
  if (DENYLISTED_DB_IDS.has(clean)) {
    throw new Error(
      `[SAFETY ABORT] Database "${clean}" is DENYLISTED (Campus database). Refusing all access.`
    );
  }
  if (!ALLOWED_MAIN_DB_IDS.includes(clean)) {
    throw new Error(
      `[SAFETY ABORT] Database "${clean}" is not in the main SwapSkill allowlist.`
    );
  }
  return clean;
}

function normalizeTokenList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function mergeTokenArrays(existingVal, legacyVal) {
  // Never truncate or drop existing tokens in security/tokens.
  const existing = normalizeTokenList(existingVal);
  const legacy = normalizeTokenList(legacyVal);
  const seen = new Set(existing);
  const merged = [...existing];
  for (const tok of legacy) {
    if (seen.has(tok)) continue;
    seen.add(tok);
    merged.push(tok);
  }
  return merged;
}

function normalizeUid(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Pure UID resolver: never moves private data to an unverified or conflicting UID.
 * - Rejects conflicting `uid` vs `userId` fields on any doc.
 * - For `users/{docId}`, rejects if explicit `uid`/`userId` disagrees with `docId`.
 * - For `profiles/{profileId}`, allows resolving an explicit `uid`/`userId` that
 *   differs from `profileId` ONLY if BOTH Firebase Auth confirms that UID exists
 *   AND `users/{explicitUid}` exists.
 * - Always requires `authUserExists === true` before migration is permitted.
 */
export function resolveVerifiedMigrationUid({
  collectionName,
  docId,
  rootData = {},
  authUserExists = false,
  userDocExists = false,
}) {
  const cleanDocId = normalizeUid(docId);
  const fieldUid = normalizeUid(rootData.uid);
  const fieldUserId = normalizeUid(rootData.userId);

  if (!cleanDocId) {
    return { allowed: false, targetUid: "", reason: "missing_doc_id", resolvedViaField: false };
  }
  if (fieldUid && fieldUserId && fieldUid !== fieldUserId) {
    return { allowed: false, targetUid: "", reason: "conflicting_uid_fields", resolvedViaField: false };
  }

  const explicitUid = fieldUid || fieldUserId;
  let targetUid = cleanDocId;
  let resolvedViaField = false;

  if (explicitUid && explicitUid !== cleanDocId) {
    if (collectionName === "users") {
      return { allowed: false, targetUid: "", reason: "users_doc_id_uid_mismatch", resolvedViaField: false };
    }
    targetUid = explicitUid;
    resolvedViaField = true;
    if (!userDocExists) {
      return { allowed: false, targetUid: "", reason: "profile_resolved_uid_missing_user_doc", resolvedViaField };
    }
  }

  if (authUserExists !== true) {
    return { allowed: false, targetUid: "", reason: "unverified_auth_uid", resolvedViaField };
  }

  return { allowed: true, targetUid, reason: "verified", resolvedViaField };
}

function isNonEmptyValue(val) {
  if (val === null || val === undefined) return false;
  if (typeof val === "string") return val.trim().length > 0;
  if (Array.isArray(val)) return val.length > 0;
  return true;
}

/**
 * Pure planner: computes destination patches for `users/{uid}/security/tokens`
 * and `users/{uid}/security/stats`, plus the exact legacy keys to delete from
 * the public root document. Never mutates input objects and never drops
 * existing values already stored in owner-only subcollections.
 */
export function buildLegacyPrivateMigrationPlan({
  rootData = {},
  existingTokensData = {},
  existingStatsData = {},
}) {
  const foundFields = [];
  const rootFieldsToDelete = [];
  const tokensPatch = {};
  const statsPatch = {};

  for (const field of ALL_LEGACY_PRIVATE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(rootData, field)) {
      foundFields.push(field);
      rootFieldsToDelete.push(field);
    }
  }

  if (foundFields.length === 0) {
    return {
      hasLegacyFields: false,
      foundFields: [],
      rootFieldsToDelete: [],
      tokensPatch: {},
      statsPatch: {},
    };
  }

  // Token fields -> users/{uid}/security/tokens
  const legacyPushToken =
    typeof rootData.pushToken === "string" ? rootData.pushToken.trim() : "";
  const existingPushToken =
    typeof existingTokensData.pushToken === "string" ? existingTokensData.pushToken.trim() : "";
  if (legacyPushToken && !existingPushToken) {
    tokensPatch.pushToken = legacyPushToken;
  }

  if (
    Object.prototype.hasOwnProperty.call(rootData, "fcmTokens") ||
    legacyPushToken
  ) {
    const legacyFcm = [
      ...normalizeTokenList(rootData.fcmTokens),
      ...(legacyPushToken ? [legacyPushToken] : []),
    ];
    if (legacyFcm.length > 0) {
      const existingFcm = normalizeTokenList(existingTokensData.fcmTokens);
      const mergedFcm = mergeTokenArrays(existingFcm, legacyFcm);
      if (mergedFcm.length > existingFcm.length) {
        tokensPatch.fcmTokens = mergedFcm;
      }
    }
  }

  if (Object.prototype.hasOwnProperty.call(rootData, "voipTokens")) {
    const legacyVoip = normalizeTokenList(rootData.voipTokens);
    if (legacyVoip.length > 0) {
      const existingVoip = normalizeTokenList(existingTokensData.voipTokens);
      const mergedVoip = mergeTokenArrays(existingVoip, legacyVoip);
      if (mergedVoip.length > existingVoip.length) {
        tokensPatch.voipTokens = mergedVoip;
      }
    }
  }

  // Telemetry/device fields -> users/{uid}/security/stats
  for (const field of STATS_FIELDS) {
    if (
      Object.prototype.hasOwnProperty.call(rootData, field) &&
      isNonEmptyValue(rootData[field]) &&
      !isNonEmptyValue(existingStatsData[field])
    ) {
      statsPatch[field] = rootData[field];
    }
  }

  return {
    hasLegacyFields: true,
    foundFields,
    rootFieldsToDelete,
    tokensPatch,
    statsPatch,
  };
}

export function parseMigrationArgs(argv) {
  const args = argv.slice(2);
  let execute = false;
  let confirm = "";
  let includeLegacyDb = false;
  let explicitDb = "";
  let maxDocs = 0;

  for (const arg of args) {
    if (arg === "--execute") execute = true;
    else if (arg === "--dry-run") execute = false;
    else if (arg === "--include-legacy-db") includeLegacyDb = true;
    else if (arg.startsWith("--confirm=")) confirm = arg.slice("--confirm=".length).trim();
    else if (arg.startsWith("--db=")) explicitDb = arg.slice("--db=".length).trim();
    else if (arg.startsWith("--max-docs=")) {
      const parsed = Number.parseInt(arg.slice("--max-docs=".length), 10);
      if (Number.isFinite(parsed) && parsed > 0) maxDocs = parsed;
    }
  }

  if (execute && confirm !== CONFIRMATION_PHRASE) {
    throw new Error(
      `[SAFETY ABORT] --execute requires exact --confirm=${CONFIRMATION_PHRASE}`
    );
  }

  const targetDbs = explicitDb
    ? [assertSafeMigrationDatabaseId(explicitDb)]
    : includeLegacyDb
      ? [...ALLOWED_MAIN_DB_IDS]
      : [DEFAULT_DB_ID];

  return {
    dryRun: !execute,
    targetDbs,
    maxDocs,
  };
}

function initAdminApp() {
  if (getApps().length > 0) {
    const existing = getApps()[0];
    assertSafeProjectId(existing.options.projectId || process.env.FIREBASE_PROJECT_ID || ALLOWED_PROJECT_ID);
    return existing;
  }

  const projectId = assertSafeProjectId(
    process.env.FIREBASE_PROJECT_ID ||
      process.env.GCLOUD_PROJECT ||
      process.env.GOOGLE_CLOUD_PROJECT ||
      ALLOWED_PROJECT_ID
  );

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim();
  if (serviceAccountJson) {
    const parsed = JSON.parse(serviceAccountJson);
    assertSafeProjectId(parsed.project_id || projectId);
    return initializeApp({
      credential: cert(parsed),
      projectId,
    });
  }

  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n").trim();
  if (clientEmail && privateKey) {
    return initializeApp({
      credential: cert({ projectId, clientEmail, privateKey }),
      projectId,
    });
  }

  return initializeApp({
    credential: applicationDefault(),
    projectId,
  });
}

function createAuthUidVerifier(auth) {
  const cache = new Map();
  return async function verifyAuthUid(uid) {
    const clean = normalizeUid(uid);
    if (!clean) return { exists: false, error: null };
    if (cache.has(clean)) return cache.get(clean);
    try {
      await auth.getUser(clean);
      const ok = { exists: true, error: null };
      cache.set(clean, ok);
      return ok;
    } catch (err) {
      const code = String(err?.code || "");
      if (code === "auth/user-not-found") {
        const missing = { exists: false, error: null };
        cache.set(clean, missing);
        return missing;
      }
      // Fail closed on unexpected Auth lookup errors (never guess verified).
      return { exists: false, error: code || "auth_lookup_failed" };
    }
  };
}

async function migrateCollection(db, collectionName, { dryRun, maxDocs, verifyAuthUid }) {
  const summary = {
    collection: collectionName,
    scannedDocs: 0,
    affectedDocs: 0,
    migratedDocs: 0,
    skippedDocs: 0,
    skipReasons: {},
    resolvedViaProfileField: 0,
    tokensDocsToUpdate: 0,
    statsDocsToUpdate: 0,
    fieldCounts: Object.fromEntries(ALL_LEGACY_PRIVATE_FIELDS.map((f) => [f, 0])),
  };

  const recordSkip = (reason) => {
    summary.skippedDocs += 1;
    summary.skipReasons[reason] = (summary.skipReasons[reason] || 0) + 1;
  };

  let lastDoc = null;
  while (true) {
    let q = db
      .collection(collectionName)
      .orderBy(FieldPath.documentId())
      .limit(PAGE_SIZE);
    if (lastDoc) q = q.startAfter(lastDoc);

    const snap = await q.get();
    if (snap.empty) break;

    for (const docSnap of snap.docs) {
      summary.scannedDocs += 1;
      const rootData = docSnap.data() || {};
      const hasAnyCandidate = ALL_LEGACY_PRIVATE_FIELDS.some((f) =>
        Object.prototype.hasOwnProperty.call(rootData, f)
      );

      if (hasAnyCandidate) {
        const fieldUid = normalizeUid(rootData.uid);
        const fieldUserId = normalizeUid(rootData.userId);
        const explicitUid =
          fieldUid && fieldUserId && fieldUid !== fieldUserId ? "" : fieldUid || fieldUserId;
        const candidateUid =
          collectionName === "profiles" && explicitUid && explicitUid !== docSnap.id
            ? explicitUid
            : docSnap.id;

        const [authCheck, userDocSnap] = await Promise.all([
          verifyAuthUid(candidateUid),
          collectionName === "profiles" && explicitUid && explicitUid !== docSnap.id
            ? db.collection("users").doc(explicitUid).get().catch(() => null)
            : Promise.resolve(null),
        ]);

        if (authCheck.error) {
          recordSkip(`auth_lookup_error:${authCheck.error}`);
          if (maxDocs > 0 && summary.scannedDocs >= maxDocs) return summary;
          continue;
        }

        const uidResolution = resolveVerifiedMigrationUid({
          collectionName,
          docId: docSnap.id,
          rootData,
          authUserExists: authCheck.exists,
          userDocExists: Boolean(userDocSnap?.exists),
        });

        if (!uidResolution.allowed) {
          recordSkip(uidResolution.reason);
          if (maxDocs > 0 && summary.scannedDocs >= maxDocs) return summary;
          continue;
        }

        const uid = uidResolution.targetUid;
        if (uidResolution.resolvedViaField) {
          summary.resolvedViaProfileField += 1;
        }

        const tokensRef = db.collection("users").doc(uid).collection("security").doc("tokens");
        const statsRef = db.collection("users").doc(uid).collection("security").doc("stats");
        const [tokensSnap, statsSnap] = await Promise.all([
          tokensRef.get().catch(() => null),
          statsRef.get().catch(() => null),
        ]);

        if (!tokensSnap || !statsSnap) {
          recordSkip("subcollection_read_error");
          if (maxDocs > 0 && summary.scannedDocs >= maxDocs) return summary;
          continue;
        }

        const plan = buildLegacyPrivateMigrationPlan({
          rootData,
          existingTokensData: tokensSnap.exists ? tokensSnap.data() || {} : {},
          existingStatsData: statsSnap.exists ? statsSnap.data() || {} : {},
        });

        if (plan.hasLegacyFields) {
          summary.affectedDocs += 1;
          for (const field of plan.foundFields) {
            summary.fieldCounts[field] = (summary.fieldCounts[field] || 0) + 1;
          }
          const hasTokensPatch = Object.keys(plan.tokensPatch).length > 0;
          const hasStatsPatch = Object.keys(plan.statsPatch).length > 0;
          if (hasTokensPatch) summary.tokensDocsToUpdate += 1;
          if (hasStatsPatch) summary.statsDocsToUpdate += 1;

          if (!dryRun) {
            const batch = db.batch();
            if (hasTokensPatch) {
              batch.set(
                tokensRef,
                {
                  ...plan.tokensPatch,
                  migratedFromLegacyAt: FieldValue.serverTimestamp(),
                },
                { merge: true }
              );
            }
            if (hasStatsPatch) {
              batch.set(
                statsRef,
                {
                  ...plan.statsPatch,
                  migratedFromLegacyAt: FieldValue.serverTimestamp(),
                },
                { merge: true }
              );
            }
            const deleteUpdate = {};
            for (const field of plan.rootFieldsToDelete) {
              deleteUpdate[field] = FieldValue.delete();
            }
            batch.update(docSnap.ref, deleteUpdate);
            await batch.commit();
            summary.migratedDocs += 1;
          }
        }
      }

      if (maxDocs > 0 && summary.scannedDocs >= maxDocs) {
        return summary;
      }
    }

    lastDoc = snap.docs[snap.docs.length - 1];
    if (snap.size < PAGE_SIZE) break;
  }

  return summary;
}

async function main() {
  const options = parseMigrationArgs(process.argv);
  const modeLabel = options.dryRun ? "DRY-RUN (no writes)" : "EXECUTE (live migration)";
  console.log(`[LegacyPrivateMigration] Mode: ${modeLabel}`);
  console.log(`[LegacyPrivateMigration] Project: ${ALLOWED_PROJECT_ID}`);
  console.log(`[LegacyPrivateMigration] Databases: ${options.targetDbs.join(", ")}`);
  console.log(`[LegacyPrivateMigration] Campus DB (${CAMPUS_DB_ID}): DENYLISTED`);

  const app = initAdminApp();
  const verifyAuthUid = createAuthUidVerifier(getAuth(app));
  const report = [];

  for (const dbId of options.targetDbs) {
    assertSafeMigrationDatabaseId(dbId);
    const db = dbId === DEFAULT_DB_ID ? getFirestore(app) : getFirestore(app, dbId);
    for (const coll of SOURCE_COLLECTIONS) {
      const result = await migrateCollection(db, coll, { ...options, verifyAuthUid });
      report.push({ databaseId: dbId, ...result });
    }
  }

  console.log(JSON.stringify({ mode: options.dryRun ? "dry-run" : "execute", report }, null, 2));
}

const isDirectRun =
  typeof process.argv[1] === "string" &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectRun) {
  main().catch((err) => {
    console.error("[LegacyPrivateMigration] Failed:", err?.message || err);
    process.exit(1);
  });
}
