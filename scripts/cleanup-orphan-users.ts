import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldPath, getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import {
  CAMPUS_DB_ID,
  DEFAULT_DB_ID,
  DEFAULT_PROJECT_ID,
  DEFAULT_STORAGE_BUCKET,
  PRIMARY_DB_ID,
  isFirestoreNotFoundError,
  isValidCleanupUid,
  runFullUserDeletionCleanup,
} from "../functions/src/userDeletionCleanup.js";
import { getServiceAccountCredentials } from "../server/securityUtils.js";

const AUTH_GET_USERS_BATCH_SIZE = 100;
const DEFAULT_ORPHAN_LIMIT = 50;

export interface OrphanCliOptions {
  apply: boolean;
  limit: number;
  serviceAccountPath: string;
}

export function parseOrphanCliArgs(argv: string[]): OrphanCliOptions {
  let apply = false;
  let limit = DEFAULT_ORPHAN_LIMIT;
  let serviceAccountPath = "";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") {
      apply = true;
    } else if (arg.startsWith("--limit=")) {
      const parsed = Number.parseInt(arg.slice("--limit=".length).trim(), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        limit = parsed;
      } else {
        throw new Error(`Invalid --limit value: ${arg}`);
      }
    } else if (arg === "--limit" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1].trim(), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        limit = parsed;
      } else {
        throw new Error(`Invalid --limit value: ${argv[i + 1]}`);
      }
      i += 1;
    } else if (arg.startsWith("--service-account=")) {
      serviceAccountPath = arg.slice("--service-account=".length).trim();
    } else if (arg === "--service-account" && argv[i + 1]) {
      serviceAccountPath = argv[i + 1].trim();
      i += 1;
    }
  }

  return { apply, limit, serviceAccountPath };
}

function loadServiceAccountFromFile(filePath: string): {
  project_id?: string;
  client_email: string;
  private_key: string;
} | null {
  const resolved = path.resolve(filePath);
  const raw = fs.readFileSync(resolved, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed?.client_email || !parsed?.private_key) {
    throw new Error("Service account JSON must contain client_email and private_key.");
  }
  return {
    project_id: parsed.project_id,
    client_email: String(parsed.client_email),
    private_key: String(parsed.private_key).replace(/\\n/g, "\n"),
  };
}

function initAdminApp(serviceAccountPath?: string) {
  const existing = getApps();
  if (existing.length > 0 && existing[0]) return existing[0];

  const fileSa = serviceAccountPath
    ? loadServiceAccountFromFile(serviceAccountPath)
    : process.env.GOOGLE_APPLICATION_CREDENTIALS
      ? loadServiceAccountFromFile(process.env.GOOGLE_APPLICATION_CREDENTIALS)
      : null;

  const sa = fileSa || getServiceAccountCredentials();
  if (sa) {
    return initializeApp({
      credential: cert({
        projectId: sa.project_id || DEFAULT_PROJECT_ID,
        clientEmail: sa.client_email,
        privateKey: sa.private_key,
      }),
      projectId: sa.project_id || DEFAULT_PROJECT_ID,
      storageBucket: DEFAULT_STORAGE_BUCKET,
    });
  }

  return initializeApp({
    projectId: DEFAULT_PROJECT_ID,
    storageBucket: DEFAULT_STORAGE_BUCKET,
  });
}

export interface OrphanDiscoveryResult {
  checkedUsers: number;
  orphanUids: string[];
  skippedDatabases: string[];
}

export async function findOrphanUsers(
  databases: Array<{ databaseId: string; db: any }>,
  auth: {
    getUsers: (
      identifiers: Array<{ uid: string }>
    ) => Promise<{ users?: any[]; notFound: Array<{ uid?: string } | Record<string, any>> }>;
  },
  options: { limit?: number } = {}
): Promise<OrphanDiscoveryResult> {
  const limit =
    options.limit && Number.isFinite(options.limit) && options.limit > 0
      ? Math.floor(options.limit)
      : DEFAULT_ORPHAN_LIMIT;

  const seenUids = new Set<string>();
  const orphanUids: string[] = [];
  const skippedDatabases: string[] = [];

  for (const target of databases) {
    if (orphanUids.length >= limit) break;
    let lastDoc: any = null;

    while (orphanUids.length < limit) {
      let query = target.db.collection("users").orderBy(FieldPath.documentId()).limit(AUTH_GET_USERS_BATCH_SIZE);
      if (typeof query.select === "function") {
        query = query.select();
      }
      if (lastDoc) {
        query = query.startAfter(lastDoc);
      }

      let snap: any;
      try {
        snap = await query.get();
      } catch (err) {
        if (target.databaseId !== PRIMARY_DB_ID && isFirestoreNotFoundError(err)) {
          skippedDatabases.push(target.databaseId);
          break;
        }
        throw err;
      }

      if (!snap || snap.empty || !Array.isArray(snap.docs) || snap.docs.length === 0) {
        break;
      }

      const candidateUids: string[] = [];
      for (const d of snap.docs) {
        const uid = String(d?.id || "").trim();
        if (!isValidCleanupUid(uid) || seenUids.has(uid)) continue;
        seenUids.add(uid);
        candidateUids.push(uid);
      }

      if (candidateUids.length > 0) {
        const authRes = await auth.getUsers(candidateUids.map((uid) => ({ uid })));
        for (const missing of authRes.notFound || []) {
          const missingUid =
            missing && "uid" in missing && typeof missing.uid === "string"
              ? missing.uid.trim()
              : "";
          if (missingUid && orphanUids.length < limit) {
            orphanUids.push(missingUid);
          }
        }
      }

      if (snap.docs.length < AUTH_GET_USERS_BATCH_SIZE) break;
      lastDoc = snap.docs[snap.docs.length - 1];
    }
  }

  return {
    checkedUsers: seenUids.size,
    orphanUids,
    skippedDatabases,
  };
}

async function main() {
  const opts = parseOrphanCliArgs(process.argv.slice(2));
  const app = initAdminApp(opts.serviceAccountPath);

  const auth = getAuth(app);
  const storage = getStorage(app);
  const databases = [
    { databaseId: PRIMARY_DB_ID, db: PRIMARY_DB_ID === "(default)" ? getFirestore(app) : getFirestore(app, PRIMARY_DB_ID) },
  ];
  const campusDb = getFirestore(app, CAMPUS_DB_ID);

  console.log(
    `\n[OrphanCleanup] Mode: ${opts.apply ? "APPLY (DELETE)" : "DRY-RUN (no changes)"} | Limit: ${opts.limit}\n`
  );

  const discovery = await findOrphanUsers(databases, auth, { limit: opts.limit });
  console.log(
    `[OrphanCleanup] Checked ${discovery.checkedUsers} unique users/{uid} docs. Found ${discovery.orphanUids.length} orphan user(s).`
  );
  if (discovery.skippedDatabases.length > 0) {
    console.log(
      `[OrphanCleanup] Skipped missing databases: ${discovery.skippedDatabases.join(", ")}`
    );
  }

  if (discovery.orphanUids.length === 0) {
    console.log("[OrphanCleanup] Nothing to clean up.");
    return;
  }

  if (!opts.apply) {
    console.log("\n[OrphanCleanup] Orphan UIDs (DRY-RUN — nothing deleted):");
    for (const uid of discovery.orphanUids) {
      console.log(`  - ${uid}`);
    }
    console.log("\nRe-run with --apply to delete Firestore, Storage, loginLogs, and campus records for these UIDs.");
    return;
  }

  let succeeded = 0;
  let failed = 0;

  for (const uid of discovery.orphanUids) {
    const res = await runFullUserDeletionCleanup(uid, {
      databases,
      campusDb,
      campusDatabaseId: CAMPUS_DB_ID,
      storage,
      bucketName: DEFAULT_STORAGE_BUCKET,
      throwOnError: false,
    });

    if (res.ok) {
      succeeded += 1;
      console.log(`[OrphanCleanup] Cleaned ${uid}`, {
        deletedStorageFiles: res.deletedStorageFiles,
        databases: res.databases,
        campus: res.campus,
      });
    } else {
      failed += 1;
      console.error(`[OrphanCleanup] Partial errors for ${uid}`, res.errors);
    }
  }

  console.log(
    `\n[OrphanCleanup] Done. Succeeded: ${succeeded} | With errors: ${failed}\n`
  );
  if (failed > 0) {
    process.exitCode = 1;
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  main().catch((err) => {
    console.error("[OrphanCleanup] Fatal error:", err);
    process.exit(1);
  });
}
