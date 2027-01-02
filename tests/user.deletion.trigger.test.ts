import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  DEFAULT_DB_ID,
  MAX_BATCH_SIZE,
  LEGACY_ENTERPRISE_DB_ID,
  PRIMARY_DB_ID,
  cleanupCampusRecordsForDeletedUser,
  cleanupUserFirestoreData,
  cleanupUserStorageFiles,
  deleteUserLoginLogs,
  runFullUserDeletionCleanup,
} from "../functions/src/userDeletionCleanup.js";
import {
  findOrphanUsers,
  parseOrphanCliArgs,
} from "../scripts/cleanup-orphan-users.js";

const ROOT = path.resolve(import.meta.dirname, "..");

interface MockDoc {
  id: string;
  path: string;
  data: Record<string, any>;
}

function clone<T>(v: T): T {
  return v === undefined ? v : JSON.parse(JSON.stringify(v));
}

function createMockFirestore(
  seed: Record<string, Record<string, any>> = {},
  options: { failCollection?: string; failWith?: Error; maxTrackedBatchSize?: { value: number } } = {}
) {
  const store = new Map<string, Record<string, any>>();
  for (const [docPath, data] of Object.entries(seed)) {
    store.set(docPath, clone(data));
  }

  let scannedCollections: string[] = [];

  const makeDocRef = (docPath: string): any => {
    const parts = docPath.split("/");
    const id = parts[parts.length - 1];
    return {
      id,
      path: docPath,
      async get() {
        const d = store.get(docPath);
        return {
          id,
          ref: makeDocRef(docPath),
          exists: d !== undefined,
          data: () => (d === undefined ? undefined : clone(d)),
        };
      },
      async set(data: Record<string, any>, opts?: { merge?: boolean }) {
        const current = store.get(docPath);
        if (opts?.merge && current) {
          store.set(docPath, { ...current, ...clone(data) });
        } else {
          store.set(docPath, clone(data));
        }
      },
      async update(data: Record<string, any>) {
        const current = store.get(docPath);
        if (!current) throw new Error(`Doc not found: ${docPath}`);
        const next: Record<string, any> = { ...current };
        for (const [k, v] of Object.entries(data)) {
          if (k.includes(".")) {
            const [parent, child] = k.split(".");
            next[parent] = { ...(next[parent] || {}), [child]: v };
          } else {
            next[k] = v;
          }
        }
        store.set(docPath, next);
      },
      async delete() {
        store.delete(docPath);
      },
      collection(subCol: string) {
        return makeQuery(`${docPath}/${subCol}`);
      },
    };
  };

  const makeQuery = (
    colPath: string,
    filters: Array<{ field: string; op: string; value: any }> = [],
    limitNum?: number,
    orderedById = false,
    afterId?: string
  ): any => {
    const run = async () => {
      const topCol = colPath.split("/")[0];
      if (options.failCollection && topCol === options.failCollection) {
        throw options.failWith || new Error(`Simulated failure on ${colPath}`);
      }
      if (filters.length === 0 && !orderedById) {
        scannedCollections.push(colPath);
      }
      const prefix = `${colPath}/`;
      let matches: MockDoc[] = [];
      for (const [docPath, data] of store.entries()) {
        if (!docPath.startsWith(prefix)) continue;
        const rest = docPath.slice(prefix.length);
        if (rest.includes("/")) continue;

        let ok = true;
        for (const f of filters) {
          const val = data?.[f.field];
          if (f.op === "==") {
            ok = val === f.value;
          } else if (f.op === "array-contains") {
            ok = Array.isArray(val) && val.includes(f.value);
          } else {
            ok = false;
          }
          if (!ok) break;
        }
        if (ok) {
          matches.push({ id: rest, path: docPath, data });
        }
      }
      if (orderedById) {
        matches.sort((a, b) => a.id.localeCompare(b.id));
        if (afterId) {
          matches = matches.filter((m) => m.id > afterId);
        }
      }
      if (typeof limitNum === "number") {
        matches = matches.slice(0, limitNum);
      }

      const docs = matches.map((m) => ({
        id: m.id,
        ref: makeDocRef(m.path),
        exists: true,
        data: () => clone(m.data),
      }));
      return {
        empty: docs.length === 0,
        size: docs.length,
        docs,
      };
    };

    return {
      doc: (id: string) => makeDocRef(`${colPath}/${id}`),
      where: (field: string, op: string, value: any) =>
        makeQuery(colPath, [...filters, { field, op, value }], limitNum, orderedById, afterId),
      orderBy: () => makeQuery(colPath, filters, limitNum, true, afterId),
      select: () => makeQuery(colPath, filters, limitNum, orderedById, afterId),
      limit: (n: number) => makeQuery(colPath, filters, n, orderedById, afterId),
      startAfter: (docSnap: any) =>
        makeQuery(colPath, filters, limitNum, orderedById, docSnap?.id),
      get: run,
    };
  };

  return {
    store,
    getScannedCollections: () => scannedCollections,
    collection: (name: string) => makeQuery(name),
    async recursiveDelete(ref: any) {
      const targetPrefix = `${ref.path}/`;
      store.delete(ref.path);
      for (const k of Array.from(store.keys())) {
        if (k.startsWith(targetPrefix)) {
          store.delete(k);
        }
      }
    },
    batch() {
      const ops: Array<() => Promise<void>> = [];
      return {
        delete(ref: any) {
          ops.push(() => ref.delete());
        },
        update(ref: any, data: Record<string, any>) {
          ops.push(() => ref.update(data));
        },
        async commit() {
          if (options.maxTrackedBatchSize && ops.length > options.maxTrackedBatchSize.value) {
            options.maxTrackedBatchSize.value = ops.length;
          }
          for (const op of ops) {
            await op();
          }
        },
      };
    },
  };
}

function createMockStorage(initialObjects: string[]) {
  const objects = new Set(initialObjects);
  return {
    objects,
    bucket(_name?: string) {
      return {
        async getFiles(opts: { prefix: string; maxResults?: number; pageToken?: string }) {
          const matching = Array.from(objects)
            .filter((k) => k.startsWith(opts.prefix))
            .sort();
          const start = opts.pageToken ? Number(opts.pageToken) : 0;
          const max = opts.maxResults || matching.length;
          const slice = matching.slice(start, start + max);
          const nextIdx = start + slice.length;
          const files = slice.map((key) => ({
            name: key,
            async delete() {
              objects.delete(key);
            },
          }));
          const nextQuery = nextIdx < matching.length ? { pageToken: String(nextIdx) } : undefined;
          return [files, nextQuery];
        },
        file(objPath: string) {
          return {
            async delete() {
              objects.delete(objPath);
            },
          };
        },
      };
    },
  };
}

describe("Auth onDelete cleanup & orphan script", () => {
  it("functions/src/index.ts exports 1st-gen auth.user().onDelete with retry policy", () => {
    const src = fs.readFileSync(path.join(ROOT, "functions/src/index.ts"), "utf8");
    assert.ok(src.includes('from "firebase-functions/v1"'));
    assert.ok(src.includes(".auth.user()"));
    assert.ok(src.includes(".onDelete("));
    assert.ok(src.includes("failurePolicy: true"));
    assert.ok(src.includes("runFullUserDeletionCleanup"));
  });

  it("cleanupUserFirestoreData cleans user data, keeps tombstone/rewardLedger/reports, and anonymizes chats", async () => {
    const db = createMockFirestore({
      "users/u1": { uid: "u1", email: "u1@example.com" },
      "users/u1/private/account": { email: "u1@example.com" },
      "profiles/u1": { uid: "u1", fullName: "Test" },
      "userSkills/s1": { userId: "u1", skill: "TS" },
      "calls/c1": { callerId: "u1", calleeId: "u2" },
      "calls/c1/candidates/cand1": { sdp: "x" },
      "rewardLedger/rl1": { teacherId: "u1", points: 10 },
      "reports/r1": { reporterId: "u1", reason: "spam" },
      "chats/u1_u2": {
        participantIds: ["u1", "u2"],
        lastMessageSenderId: "u1",
        lastMessage: "hi",
        participantNames: { u1: "Alice", u2: "Bob" },
      },
      "chats/u1_u2/messages/m1": {
        senderId: "u1",
        text: "secret",
        imageUrl:
          "https://firebasestorage.googleapis.com/v0/b/swapskill-abbe1.firebasestorage.app/o/chats%2Fu1_u2%2Fpic.jpg?alt=media",
      },
      "chats/u1_u2/messages/m2": { senderId: "u2", text: "hey" },
    });
    const storage = createMockStorage(["chats/u1_u2/pic.jpg", "chats/other/keep.jpg"]);

    await cleanupUserFirestoreData(db, storage, "u1");

    assert.equal(db.store.has("users/u1"), false);
    assert.equal(db.store.has("users/u1/private/account"), false);
    assert.equal(db.store.has("profiles/u1"), false);
    assert.equal(db.store.has("userSkills/s1"), false);
    assert.equal(db.store.has("calls/c1"), false);
    assert.equal(db.store.has("calls/c1/candidates/cand1"), false);
    assert.equal(storage.objects.has("chats/u1_u2/pic.jpg"), false);
    assert.equal(storage.objects.has("chats/other/keep.jpg"), true);

    assert.equal(db.store.get("chats/u1_u2/messages/m1")?.text, "Message deleted");
    assert.equal(db.store.get("chats/u1_u2/messages/m2")?.text, "hey");
    assert.equal(db.store.get("chats/u1_u2")?.participantNames?.u1, "Deleted User");

    assert.equal(db.store.has("deletedUsers/u1"), true);
    assert.equal(db.store.get("deletedUsers/u1")?.deleted, true);
    assert.equal(db.store.get("deletedUsers/u1")?.email, undefined);
    assert.equal(db.store.has("rewardLedger/rl1"), true);
    assert.equal(db.store.has("reports/r1"), true);
  });

  it("deleteUserLoginLogs deletes only matching uid in batches of at most 400", async () => {
    const seed: Record<string, Record<string, any>> = {
      "loginLogs/other_user_log": { uid: "u_other", email: "other@example.com" },
    };
    for (let i = 0; i < 450; i += 1) {
      seed[`loginLogs/log_${i}`] = { uid: "u_del", email: "del@example.com" };
    }
    const maxBatch = { value: 0 };
    const db = createMockFirestore(seed, { maxTrackedBatchSize: maxBatch });

    const deleted = await deleteUserLoginLogs(db, "u_del");
    assert.equal(deleted, 450);
    assert.ok(maxBatch.value <= MAX_BATCH_SIZE, `Batch size ${maxBatch.value} exceeded ${MAX_BATCH_SIZE}`);
    assert.equal(db.store.size, 1);
    assert.equal(db.store.has("loginLogs/other_user_log"), true);
    assert.deepEqual(db.getScannedCollections(), []);
  });

  it("cleanupCampusRecordsForDeletedUser removes records & scrubs ambassador email without full scans", async () => {
    const campusDb = createMockFirestore({
      "campus_ambassadors/amb_1": {
        firebaseUid: "u_amb",
        email: "amb@example.com",
        referralCode: "AMB1",
      },
      "campus_ambassadors/amb_other": {
        firebaseUid: "u_other_amb",
        email: "other@example.com",
      },
      "campus_referral_attributions/u_amb": {
        referredUserUid: "u_amb",
        ambassadorId: "amb_other",
        ambassadorUid: "u_other_amb",
        ambassadorEmail: "other@example.com",
      },
      "campus_referral_attributions/u_student": {
        referredUserUid: "u_student",
        ambassadorId: "amb_1",
        ambassadorUid: "u_amb",
        ambassadorEmail: "amb@example.com",
      },
      "campus_referral_events/ev_own": {
        referredUserUid: "u_amb",
        ambassadorId: "amb_other",
        ambassadorEmail: "other@example.com",
      },
      "campus_referral_events/ev_referred": {
        referredUserUid: "u_student",
        ambassadorId: "amb_1",
        ambassadorUid: "u_amb",
        ambassadorEmail: "amb@example.com",
      },
    });

    const res = await cleanupCampusRecordsForDeletedUser(campusDb, "u_amb");
    assert.equal(res.deletedAmbassadors, 1);
    assert.equal(res.deletedAttributions, 1);
    assert.equal(res.deletedEvents, 1);
    assert.equal(campusDb.store.has("campus_ambassadors/amb_1"), false);
    assert.equal(campusDb.store.has("campus_ambassadors/amb_other"), true);
    assert.equal(campusDb.store.has("campus_referral_attributions/u_amb"), false);
    assert.equal(campusDb.store.get("campus_referral_attributions/u_student")?.ambassadorEmail, "");
    assert.equal(campusDb.store.get("campus_referral_attributions/u_student")?.ambassadorUid, "");
    assert.equal(campusDb.store.has("campus_referral_events/ev_own"), false);
    assert.equal(campusDb.store.get("campus_referral_events/ev_referred")?.ambassadorEmail, "");
    assert.equal(campusDb.store.get("campus_referral_events/ev_referred")?.ambassadorUid, "");
    assert.deepEqual(campusDb.getScannedCollections(), []);
  });

  it("cleanupUserStorageFiles removes profiles/{uid}/ and users/{uid}/ files only", async () => {
    const storage = createMockStorage([
      "profiles/u1/avatar.jpg",
      "profiles/u1/cover.jpg",
      "users/u1/doc.pdf",
      "profiles/u2/avatar.jpg",
    ]);
    const deleted = await cleanupUserStorageFiles(storage, "u1");
    assert.equal(deleted, 3);
    assert.equal(storage.objects.size, 1);
    assert.equal(storage.objects.has("profiles/u2/avatar.jpg"), true);
  });

  it("runFullUserDeletionCleanup runs on both DBs, continues after one failing step, and is idempotent", async () => {
    const primaryDb = createMockFirestore(
      {
        "users/u1": { uid: "u1" },
        "loginLogs/l1": { uid: "u1", email: "u1@example.com" },
        "rewardLedger/rl1": { teacherId: "u1" },
      },
      { failCollection: "userSkills", failWith: new Error("transient failure") }
    );
    const defaultDb = createMockFirestore({
      "users/u1": { uid: "u1" },
      "loginLogs/l2": { uid: "u1", email: "u1@example.com" },
    });
    const campusDb = createMockFirestore({
      "campus_referral_attributions/u1": { referredUserUid: "u1" },
    });
    const storage = createMockStorage(["profiles/u1/a.png"]);
    const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

    const res1 = await runFullUserDeletionCleanup("u1", {
      databases: [
        { databaseId: PRIMARY_DB_ID, db: primaryDb },
        { databaseId: LEGACY_ENTERPRISE_DB_ID, db: defaultDb },
      ],
      campusDb,
      storage,
      logger: silentLogger,
      throwOnError: false,
    });

    // Failed step on primary DB did NOT stop default DB, Storage, or Campus cleanup
    assert.equal(res1.ok, false);
    assert.equal(res1.errors.length, 1);
    assert.equal(res1.errors[0].step, `firestore_cleanup:${PRIMARY_DB_ID}`);
    assert.equal(defaultDb.store.has("users/u1"), false);
    assert.equal(defaultDb.store.has("loginLogs/l2"), false);
    assert.equal(primaryDb.store.has("loginLogs/l1"), false);
    assert.equal(primaryDb.store.has("rewardLedger/rl1"), true);
    assert.equal(campusDb.store.has("campus_referral_attributions/u1"), false);
    assert.equal(storage.objects.size, 0);

    // Retry with throwOnError: true rejects so Cloud Functions can retry
    await assert.rejects(
      () =>
        runFullUserDeletionCleanup("u1", {
          databases: [{ databaseId: PRIMARY_DB_ID, db: primaryDb }],
          logger: silentLogger,
          throwOnError: true,
        }),
      /User deletion cleanup incomplete/
    );

    // Once healthy, re-running is idempotent
    const healthyPrimary = createMockFirestore({ "deletedUsers/u1": { deleted: true } });
    const res2 = await runFullUserDeletionCleanup("u1", {
      databases: [
        { databaseId: PRIMARY_DB_ID, db: healthyPrimary },
        { databaseId: LEGACY_ENTERPRISE_DB_ID, db: defaultDb },
      ],
      campusDb,
      storage,
      logger: silentLogger,
      throwOnError: true,
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.errors.length, 0);
  });

  it("orphan script defaults to dry-run with limit 50 and batches auth.getUsers at 100", async () => {
    const defaults = parseOrphanCliArgs([]);
    assert.equal(defaults.apply, false);
    assert.equal(defaults.limit, 50);

    const parsed = parseOrphanCliArgs(["--apply", "--limit=12", "--service-account=key.json"]);
    assert.equal(parsed.apply, true);
    assert.equal(parsed.limit, 12);
    assert.equal(parsed.serviceAccountPath, "key.json");

    const seed: Record<string, Record<string, any>> = {};
    for (let i = 0; i < 120; i += 1) {
      seed[`users/u_${String(i).padStart(3, "0")}`] = { uid: `u_${i}` };
    }
    const db1 = createMockFirestore(seed);
    const db2 = createMockFirestore({ "users/u_005": { uid: "u_5" } }); // duplicate UID across DBs

    const batchSizes: number[] = [];
    const mockAuth = {
      async getUsers(ids: Array<{ uid: string }>) {
        batchSizes.push(ids.length);
        const notFound = ids.filter((x) => x.uid === "u_005" || x.uid === "u_110");
        return { users: [], notFound };
      },
    };

    const discovery = await findOrphanUsers(
      [
        { databaseId: PRIMARY_DB_ID, db: db1 },
        { databaseId: LEGACY_ENTERPRISE_DB_ID, db: db2 },
      ],
      mockAuth,
      { limit: 50 }
    );

    assert.deepEqual(batchSizes, [100, 20]);
    assert.deepEqual(discovery.orphanUids, ["u_005", "u_110"]);
    assert.equal(discovery.checkedUsers, 120);
  });

  it("privacy policy matches loginLogs deletion on account deletion and 180-day retention", () => {
    const legal = fs.readFileSync(path.join(ROOT, "src/legal/legalContent.ts"), "utf8");
    assert.ok(legal.includes("login security logs (loginLogs) tied to your UID"));
    assert.ok(legal.includes("180 days"));
  });
});
