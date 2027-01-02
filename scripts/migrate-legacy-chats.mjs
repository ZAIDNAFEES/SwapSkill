#!/usr/bin/env node
/**
 * Non-destructive, resumable Phase 1 inventory, backup, migration, and verification script
 * for moving legacy "(default)" Firestore data into the named SwapSkill database
 * "ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238".
 *
 * NEVER deletes anything from "(default)".
 * DRY-RUN is the default; pass --execute explicitly to write to the named database.
 *
 * Usage:
 *   node scripts/migrate-legacy-chats.mjs --list
 *   node scripts/migrate-legacy-chats.mjs --backup [--out-dir=firestore-backups/run1]
 *   node scripts/migrate-legacy-chats.mjs --dry-run
 *   node scripts/migrate-legacy-chats.mjs --execute [--max-reads=20000] [--max-writes=10000]
 *   node scripts/migrate-legacy-chats.mjs --verify
 *
 * Auth (never commit keys):
 *   Use `gcloud auth application-default login` or GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json
 *   (or FIREBASE_SERVICE_ACCOUNT env var in your own secure environment).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initializeApp, applicationDefault, cert, getApps, getApp } from "firebase-admin/app";
import {
  getFirestore,
  Timestamp,
  GeoPoint,
  DocumentReference,
} from "firebase-admin/firestore";

const DEFAULT_PRIMARY_DB_ID = "ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238";
const DEFAULT_PROJECT_ID = "swapskill-abbe1";
const USER_SUBCOLLECTIONS = ["following", "followers", "blockedUsers"];
const BATCH_LIMIT = 400;

function parseArgs(argv) {
  const args = {
    list: argv.includes("--list"),
    backup: argv.includes("--backup"),
    verify: argv.includes("--verify"),
    execute: argv.includes("--execute"),
    dryRun: true,
    outDir: "",
    checkpoint: ".migrate-legacy-state.json",
    maxReads: 20000,
    maxWrites: 10000,
    extraUserSubcolls: [],
    primaryDbId: DEFAULT_PRIMARY_DB_ID,
    projectId: process.env.VITE_FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID,
  };
  if (
    process.env.VITE_FIREBASE_DATABASE_ID &&
    process.env.VITE_FIREBASE_DATABASE_ID.trim() !== DEFAULT_PRIMARY_DB_ID
  ) {
    console.warn(
      `[migrate-legacy-chats] Ignoring VITE_FIREBASE_DATABASE_ID override ("${process.env.VITE_FIREBASE_DATABASE_ID.trim()}"). Enforcing canonical target "${DEFAULT_PRIMARY_DB_ID}".`
    );
  }
  if (args.execute && !argv.includes("--dry-run")) {
    args.dryRun = false;
  }
  for (const raw of argv) {
    if (raw.startsWith("--out-dir=")) args.outDir = raw.slice("--out-dir=".length).trim();
    else if (raw.startsWith("--checkpoint=")) args.checkpoint = raw.slice("--checkpoint=".length).trim();
    else if (raw.startsWith("--max-reads=")) args.maxReads = Math.max(100, Number(raw.slice("--max-reads=".length)) || 20000);
    else if (raw.startsWith("--max-writes=")) args.maxWrites = Math.max(100, Number(raw.slice("--max-writes=".length)) || 10000);
    else if (raw.startsWith("--extra-user-subcolls=")) {
      args.extraUserSubcolls = raw
        .slice("--extra-user-subcolls=".length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return args;
}

function initFirebaseAdmin(projectId) {
  if (getApps().length > 0) return getApp();
  const saRaw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (saRaw && saRaw.trim().startsWith("{")) {
    const parsed = JSON.parse(saRaw);
    return initializeApp({
      credential: cert(parsed),
      projectId: parsed.project_id || projectId,
    });
  }
  return initializeApp({
    credential: applicationDefault(),
    projectId,
  });
}

export function toMs(val) {
  if (!val) return 0;
  if (typeof val === "number") return val < 1e11 ? val * 1000 : val;
  if (typeof val.toMillis === "function") return val.toMillis();
  if (typeof val.seconds === "number") return val.seconds * 1000;
  if (typeof val._seconds === "number") return val._seconds * 1000;
  if (val instanceof Date) return val.getTime();
  return 0;
}

export function extractParticipants(rawData, docId) {
  const candidates = [
    rawData?.participantIds,
    rawData?.participants,
    rawData?.members,
    rawData?.userIds,
  ];
  for (const list of candidates) {
    if (Array.isArray(list)) {
      const clean = Array.from(
        new Set(list.filter((id) => typeof id === "string" && id.trim()).map((id) => id.trim()))
      );
      if (clean.length === 2 && clean[0] !== clean[1]) {
        return clean.sort();
      }
    }
  }
  if (docId && docId.includes("_")) {
    const ignored = new Set(["direct", "chat", "legacy", "conv", "call", "sess"]);
    const parts = docId
      .replace(/^legacy_/, "")
      .replace(/^chat_/, "")
      .split("_")
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !ignored.has(s));
    if (parts.length === 2 && parts[0] !== parts[1]) {
      return parts.sort();
    }
  }
  return null;
}

function getDocTimestampMs(data) {
  if (!data || typeof data !== "object") return 0;
  return Math.max(
    toMs(data.updatedAt),
    toMs(data.lastMessageAt),
    toMs(data.lastMessageTime),
    toMs(data.createdAt)
  );
}

/**
 * Merges a source document into target without ever overwriting newer target data.
 * Returns { payload, changed }.
 */
export function mergeDocPreserveNewer(existingData, sourceData) {
  if (!sourceData || typeof sourceData !== "object") {
    return { payload: existingData ? { ...existingData } : {}, changed: false };
  }
  if (!existingData || typeof existingData !== "object") {
    return { payload: { ...sourceData }, changed: true };
  }

  const existingMs = getDocTimestampMs(existingData);
  const sourceMs = getDocTimestampMs(sourceData);
  const sourceIsStrictlyNewer = sourceMs > 0 && sourceMs > existingMs;
  const merged = { ...existingData };
  let changed = false;

  for (const [key, value] of Object.entries(sourceData)) {
    if (value === undefined) continue;
    const hasExisting =
      Object.prototype.hasOwnProperty.call(existingData, key) &&
      existingData[key] !== undefined &&
      existingData[key] !== null &&
      existingData[key] !== "";

    if (!hasExisting || sourceIsStrictlyNewer) {
      if (merged[key] !== value) {
        merged[key] = value;
        changed = true;
      }
    }
  }
  return { payload: merged, changed };
}

/**
 * Determines requestStatus & isRequest for a migrated conversation:
 * - Never turns pending, declined, or deleted requests into accepted.
 * - Preserves deletedParticipantIds locks.
 * - An old chat with no requestStatus becomes accepted ONLY if both users sent messages.
 */
export function classifyLegacyChatStatus(existingData, sourceData, participantIds, messageSenderIds) {
  const existingStatus = typeof existingData?.requestStatus === "string" ? existingData.requestStatus.trim().toLowerCase() : "";
  const sourceStatus = typeof sourceData?.requestStatus === "string" ? sourceData.requestStatus.trim().toLowerCase() : "";

  const deletedSet = new Set([
    ...(Array.isArray(existingData?.deletedParticipantIds) ? existingData.deletedParticipantIds : []),
    ...(Array.isArray(sourceData?.deletedParticipantIds) ? sourceData.deletedParticipantIds : []),
  ].filter((id) => typeof id === "string" && id.trim()));

  if (deletedSet.size > 0 || existingStatus === "deleted" || sourceStatus === "deleted") {
    return {
      requestStatus: "deleted",
      isRequest: false,
      deletedParticipantIds: Array.from(deletedSet),
    };
  }

  if (existingStatus === "declined" || sourceStatus === "declined") {
    return { requestStatus: "declined", isRequest: false };
  }

  const existingPending =
    existingStatus === "pending" || (existingData?.isRequest === true && existingStatus !== "accepted");
  const sourcePending =
    sourceStatus === "pending" || (sourceData?.isRequest === true && sourceStatus !== "accepted");

  if (existingPending || sourcePending) {
    const requestedBy = existingData?.requestedBy || sourceData?.requestedBy || "";
    const requestedTo = existingData?.requestedTo || sourceData?.requestedTo || "";
    return {
      requestStatus: "pending",
      isRequest: true,
      ...(requestedBy ? { requestedBy } : {}),
      ...(requestedTo ? { requestedTo } : {}),
    };
  }

  if (existingStatus === "accepted" || sourceStatus === "accepted") {
    return { requestStatus: "accepted", isRequest: false };
  }

  // No requestStatus on either side: accept ONLY if BOTH users actually sent messages
  const senders = messageSenderIds instanceof Set ? messageSenderIds : new Set(messageSenderIds || []);
  const [uidA, uidB] = participantIds;
  const aSent = senders.has(uidA);
  const bSent = senders.has(uidB);

  if (aSent && bSent) {
    return { requestStatus: "accepted", isRequest: false };
  }

  const soleSender = aSent ? uidA : bSent ? uidB : (sourceData?.lastMessageSenderId || existingData?.lastMessageSenderId || "");
  const recipient = soleSender === uidA ? uidB : soleSender === uidB ? uidA : "";
  return {
    requestStatus: "pending",
    isRequest: true,
    ...(soleSender ? { requestedBy: soleSender } : {}),
    ...(recipient ? { requestedTo: recipient } : {}),
  };
}

export function mergeConversationPayload(existingData, sourceData, canonicalId, participantIds, messageSenderIds) {
  const { payload: baseMerged } = mergeDocPreserveNewer(existingData, sourceData);
  const statusFields = classifyLegacyChatStatus(existingData, sourceData, participantIds, messageSenderIds);

  const existingMs = getDocTimestampMs(existingData);
  const sourceMs = getDocTimestampMs(sourceData);
  const preferSourcePreview =
    !existingData || (sourceMs > existingMs && Boolean(sourceData?.lastMessage));

  const merged = {
    ...baseMerged,
    id: canonicalId,
    participantIds,
    ...statusFields,
    migratedFromLegacyAt: new Date(),
  };

  if (preferSourcePreview && sourceData) {
    merged.lastMessage = sourceData.lastMessage ?? existingData?.lastMessage ?? "";
    merged.lastMessageSenderId =
      sourceData.lastMessageSenderId ?? existingData?.lastMessageSenderId ?? "";
    merged.lastMessageStatus =
      sourceData.lastMessageStatus ?? existingData?.lastMessageStatus ?? "sent";
    merged.lastMessageTime = sourceData.lastMessageTime ?? sourceData.lastMessageAt ?? new Date();
    merged.lastMessageAt = sourceData.lastMessageAt ?? sourceData.lastMessageTime ?? new Date();
    merged.updatedAt = sourceData.updatedAt ?? merged.lastMessageAt;
  }

  return merged;
}

function serializeValue(val) {
  if (val === null || val === undefined) return val;
  if (val instanceof Timestamp) return { __type: "Timestamp", seconds: val.seconds, nanoseconds: val.nanoseconds };
  if (val instanceof GeoPoint) return { __type: "GeoPoint", latitude: val.latitude, longitude: val.longitude };
  if (val instanceof DocumentReference) return { __type: "DocumentReference", path: val.path };
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
    return { __type: "Bytes", base64: Buffer.from(val).toString("base64") };
  }
  if (val instanceof Date) return { __type: "Date", iso: val.toISOString() };
  if (Array.isArray(val)) return val.map(serializeValue);
  if (typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) out[k] = serializeValue(v);
    return out;
  }
  return val;
}

function loadCheckpoint(checkpointPath) {
  if (!checkpointPath || !fs.existsSync(checkpointPath)) {
    return { completed: new Set() };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(checkpointPath, "utf8"));
    return { completed: new Set(Array.isArray(parsed.completed) ? parsed.completed : []) };
  } catch {
    return { completed: new Set() };
  }
}

function saveCheckpoint(checkpointPath, state) {
  if (!checkpointPath) return;
  fs.writeFileSync(
    checkpointPath,
    JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        completedCount: state.completed.size,
        completed: Array.from(state.completed),
      },
      null,
      2
    )
  );
}

class QuotaGuard {
  constructor(maxReads, maxWrites) {
    this.maxReads = maxReads;
    this.maxWrites = maxWrites;
    this.reads = 0;
    this.writes = 0;
  }
  addReads(n = 1) {
    this.reads += n;
    if (this.reads > this.maxReads) {
      const err = new Error(`Reached safety read cap (${this.reads}/${this.maxReads}). Resume later with --checkpoint.`);
      err.code = "QUOTA_CAP";
      throw err;
    }
  }
  addWrites(n = 1) {
    this.writes += n;
    if (this.writes > this.maxWrites) {
      const err = new Error(`Reached safety write cap (${this.writes}/${this.maxWrites}). Resume later with --checkpoint.`);
      err.code = "QUOTA_CAP";
      throw err;
    }
  }
}

function toPathPattern(docPath) {
  const parts = String(docPath || "").split("/").filter(Boolean);
  return parts.map((segment, idx) => (idx % 2 === 1 ? "*" : segment)).join("/");
}

async function listInventory(db, label, quota) {
  console.log(`\n=== Recursive Inventory: ${label} ===`);
  const rootCols = await db.listCollections();
  quota.addReads(1);
  if (rootCols.length === 0) {
    console.log("  (no root collections found)");
    return { patterns: {}, totalDocs: 0, rootCollections: [] };
  }
  const patterns = {};
  let totalDocs = 0;

  async function walkCollection(colRef, depth = 0) {
    const snap = await colRef.get();
    quota.addReads(Math.max(1, snap.size));
    const colPattern = `${depth === 0 ? colRef.id : toPathPattern(colRef.path)}`;
    patterns[colPattern] = (patterns[colPattern] || 0) + snap.size;
    totalDocs += snap.size;

    for (const docSnap of snap.docs) {
      const subCols = await docSnap.ref.listCollections();
      quota.addReads(1);
      for (const sub of subCols) {
        await walkCollection(sub, depth + 1);
      }
    }
  }

  for (const col of rootCols) {
    await walkCollection(col, 0);
  }

  for (const [pattern, count] of Object.entries(patterns).sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`  ${pattern}: ${count} doc(s)`);
  }
  console.log(`  TOTAL: ${totalDocs} doc(s) across ${rootCols.length} root collection(s)`);
  return {
    patterns,
    totalDocs,
    rootCollections: rootCols.map((c) => c.id).sort(),
  };
}

async function exportDatabaseBackup(db, dbLabel, outFile, quota) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const ws = fs.createWriteStream(outFile, { encoding: "utf8" });
  let exported = 0;

  async function walkCollection(colRef) {
    const snap = await colRef.get();
    quota.addReads(Math.max(1, snap.size));
    for (const docSnap of snap.docs) {
      ws.write(
        JSON.stringify({
          path: docSnap.ref.path,
          data: serializeValue(docSnap.data()),
        }) + "\n"
      );
      exported++;
      const subCols = await docSnap.ref.listCollections();
      quota.addReads(1);
      for (const sub of subCols) {
        await walkCollection(sub);
      }
    }
  }

  const rootCols = await db.listCollections();
  quota.addReads(1);
  for (const col of rootCols) {
    await walkCollection(col);
  }
  await new Promise((resolve, reject) => {
    ws.on("finish", resolve);
    ws.on("error", reject);
    ws.end();
  });
  console.log(`[backup] ${dbLabel}: exported ${exported} doc(s) -> ${outFile}`);
  return exported;
}

/**
 * Pure comparison helper for recursive verification.
 * Maps each legacy doc path to its canonical target path and reports:
 * - missing: present in legacy but absent in target
 * - duplicate: multiple legacy paths map to the same canonical target path
 * - conflicting: present in both legacy and target with incompatible status/timestamp/content
 */
export function compareLegacyAndTargetDocs(legacyDocs, targetDocs) {
  const missing = [];
  const duplicate = [];
  const conflicting = [];
  const mappedLegacySources = new Map();

  for (const [legacyPath, legacyEntry] of legacyDocs.entries()) {
    const targetPath = legacyEntry.targetPath || legacyPath;
    if (!mappedLegacySources.has(targetPath)) {
      mappedLegacySources.set(targetPath, []);
    }
    mappedLegacySources.get(targetPath).push(legacyPath);

    if (!targetDocs.has(targetPath)) {
      missing.push({ legacyPath, targetPath });
      continue;
    }

    const targetData = targetDocs.get(targetPath)?.data || {};
    const sourceData = legacyEntry.data || {};
    const isConvDoc = /^conversations\/[^/]+$/.test(targetPath);

    if (isConvDoc) {
      const targetStatus = String(targetData.requestStatus || "").toLowerCase();
      const sourceStatus = String(sourceData.requestStatus || "").toLowerCase();
      if (
        (sourceStatus === "declined" || sourceStatus === "deleted" || sourceStatus === "pending") &&
        targetStatus === "accepted"
      ) {
        conflicting.push({
          legacyPath,
          targetPath,
          reason: `status_escalation:${sourceStatus}->${targetStatus}`,
        });
        continue;
      }
    }

    const legacyMs = getDocTimestampMs(sourceData);
    const targetMs = getDocTimestampMs(targetData);
    if (legacyMs > 0 && targetMs > 0 && legacyMs > targetMs) {
      conflicting.push({
        legacyPath,
        targetPath,
        reason: "legacy_newer_than_target",
      });
    } else if (
      typeof sourceData.text === "string" &&
      typeof targetData.text === "string" &&
      sourceData.text !== targetData.text
    ) {
      conflicting.push({
        legacyPath,
        targetPath,
        reason: "message_text_mismatch",
      });
    }
  }

  for (const [targetPath, sources] of mappedLegacySources.entries()) {
    if (sources.length > 1) {
      duplicate.push({ targetPath, sources });
    }
  }

  return { missing, duplicate, conflicting };
}

async function collectRecursiveDocs(db, quota, mapTargetPathFn) {
  const docs = new Map();
  const rootCols = await db.listCollections();
  quota.addReads(1);

  async function walkCollection(colRef) {
    const snap = await colRef.get();
    quota.addReads(Math.max(1, snap.size));
    for (const docSnap of snap.docs) {
      const data = docSnap.data() || {};
      const targetPath = mapTargetPathFn ? mapTargetPathFn(docSnap.ref.path, data) : docSnap.ref.path;
      docs.set(docSnap.ref.path, { data, targetPath });
      const subCols = await docSnap.ref.listCollections();
      quota.addReads(1);
      for (const sub of subCols) {
        await walkCollection(sub);
      }
    }
  }

  for (const col of rootCols) {
    await walkCollection(col);
  }
  return docs;
}

function mapLegacyPathToCanonical(docPath, data) {
  const segments = docPath.split("/").filter(Boolean);
  if (segments.length >= 2 && (segments[0] === "chats" || segments[0] === "conversations")) {
    const pair = extractParticipants(data, segments[1]);
    if (pair) {
      const canonicalConv = `conversations/${pair.join("_")}`;
      if (segments.length === 2) return canonicalConv;
      return `${canonicalConv}/${segments.slice(2).join("/")}`;
    }
  }
  return docPath;
}

async function verifyCounts(legacyDb, primaryDb, primaryDbId, userSubcolls, quota) {
  console.log(`\n=== Recursive Verify: (default) vs ${primaryDbId} ===`);
  const legacyParentPairs = new Map();

  const legacyDocs = await collectRecursiveDocs(legacyDb, quota, (docPath, data) => {
    const segments = docPath.split("/").filter(Boolean);
    if (segments.length === 2 && (segments[0] === "chats" || segments[0] === "conversations")) {
      const pair = extractParticipants(data, segments[1]);
      if (pair) legacyParentPairs.set(`${segments[0]}/${segments[1]}`, pair.join("_"));
      return mapLegacyPathToCanonical(docPath, data);
    }
    if (segments.length > 2 && (segments[0] === "chats" || segments[0] === "conversations")) {
      const parentKey = `${segments[0]}/${segments[1]}`;
      const mappedId = legacyParentPairs.get(parentKey);
      if (mappedId) {
        return `conversations/${mappedId}/${segments.slice(2).join("/")}`;
      }
    }
    return docPath;
  });
  const targetDocs = await collectRecursiveDocs(primaryDb, quota, null);

  const countByPattern = (docsMap) => {
    const counts = {};
    for (const docPath of docsMap.keys()) {
      const pattern = toPathPattern(docPath);
      counts[pattern] = (counts[pattern] || 0) + 1;
    }
    return counts;
  };

  const legacyPatterns = countByPattern(legacyDocs);
  const targetPatterns = countByPattern(targetDocs);
  const allPatterns = Array.from(
    new Set([...Object.keys(legacyPatterns), ...Object.keys(targetPatterns), ...userSubcolls.map((s) => `users/*/${s}`)])
  ).sort();

  for (const pattern of allPatterns) {
    console.log(`  ${pattern}: (default)=${legacyPatterns[pattern] || 0} | primary=${targetPatterns[pattern] || 0}`);
  }

  const report = compareLegacyAndTargetDocs(legacyDocs, targetDocs);
  console.log(`\n  missing=${report.missing.length} | duplicate=${report.duplicate.length} | conflicting=${report.conflicting.length}`);
  if (report.missing.length > 0) {
    console.log("  Sample missing:", report.missing.slice(0, 10));
  }
  if (report.duplicate.length > 0) {
    console.log("  Sample duplicate:", report.duplicate.slice(0, 10));
  }
  if (report.conflicting.length > 0) {
    console.log("  Sample conflicting:", report.conflicting.slice(0, 10));
  }
  return report;
}

async function migrateAll(legacyDb, primaryDb, args, quota) {
  const checkpoint = loadCheckpoint(args.checkpoint);
  const userSubcolls = Array.from(new Set([...USER_SUBCOLLECTIONS, ...args.extraUserSubcolls]));
  const stats = {
    usersScanned: 0,
    usersWritten: 0,
    userSubDocsScanned: 0,
    userSubDocsWritten: 0,
    chatsScanned: 0,
    convsWritten: 0,
    convsKeptPending: 0,
    convsAcceptedBothSent: 0,
    convsKeptRestrictive: 0,
    messagesScanned: 0,
    messagesWritten: 0,
    skippedNoPair: 0,
    skippedCheckpointed: 0,
  };

  let batch = args.dryRun ? null : primaryDb.batch();
  let opsInBatch = 0;
  let pendingCheckpoints = [];

  async function flushBatch() {
    if (args.dryRun || opsInBatch === 0) return;
    quota.addWrites(opsInBatch);
    await batch.commit();
    for (const key of pendingCheckpoints) checkpoint.completed.add(key);
    saveCheckpoint(args.checkpoint, checkpoint);
    batch = primaryDb.batch();
    opsInBatch = 0;
    pendingCheckpoints = [];
  }

  async function queueSet(ref, payload, opts, checkpointKey) {
    if (args.dryRun) {
      if (checkpointKey) checkpoint.completed.add(checkpointKey);
      return;
    }
    if (opsInBatch >= BATCH_LIMIT) await flushBatch();
    batch.set(ref, payload, opts);
    opsInBatch++;
    if (checkpointKey) pendingCheckpoints.push(checkpointKey);
  }

  // 1. Users + following / followers / blockedUsers (+ any extra subcollections)
  const usersSnap = await legacyDb.collection("users").get();
  quota.addReads(Math.max(1, usersSnap.size));
  console.log(`[migrate] (default)/users: ${usersSnap.size} doc(s)`);

  for (const userDoc of usersSnap.docs) {
    stats.usersScanned++;
    const userKey = `user:${userDoc.id}`;
    if (!checkpoint.completed.has(userKey)) {
      const targetUserRef = primaryDb.doc(`users/${userDoc.id}`);
      const targetUserSnap = await targetUserRef.get();
      quota.addReads(1);
      const { payload, changed } = mergeDocPreserveNewer(
        targetUserSnap.exists ? targetUserSnap.data() : null,
        userDoc.data()
      );
      if (changed) {
        await queueSet(targetUserRef, payload, { merge: true }, userKey);
        stats.usersWritten++;
      } else if (!args.dryRun) {
        checkpoint.completed.add(userKey);
      }
    } else {
      stats.skippedCheckpointed++;
    }

    for (const sub of userSubcolls) {
      const subSnap = await userDoc.ref.collection(sub).get();
      quota.addReads(Math.max(1, subSnap.size));
      for (const subDoc of subSnap.docs) {
        stats.userSubDocsScanned++;
        const subKey = `usersub:${userDoc.id}:${sub}:${subDoc.id}`;
        if (checkpoint.completed.has(subKey)) {
          stats.skippedCheckpointed++;
          continue;
        }
        const targetSubRef = primaryDb.doc(`users/${userDoc.id}/${sub}/${subDoc.id}`);
        const targetSubSnap = await targetSubRef.get();
        quota.addReads(1);
        if (!targetSubSnap.exists) {
          await queueSet(targetSubRef, subDoc.data(), { merge: true }, subKey);
          stats.userSubDocsWritten++;
        } else if (!args.dryRun) {
          checkpoint.completed.add(subKey);
        }
      }
    }
  }
  await flushBatch();

  // 2. Conversations & chats -> canonical conversations/{sortedPairId} + messages
  for (const sourceColl of ["conversations", "chats"]) {
    const snap = await legacyDb.collection(sourceColl).get();
    quota.addReads(Math.max(1, snap.size));
    console.log(`[migrate] (default)/${sourceColl}: ${snap.size} doc(s)`);

    for (const chatDoc of snap.docs) {
      stats.chatsScanned++;
      const sourceData = chatDoc.data();
      const participantIds = extractParticipants(sourceData, chatDoc.id);
      if (!participantIds) {
        stats.skippedNoPair++;
        console.warn(`  [skip] Could not derive 2 participants for ${sourceColl}/${chatDoc.id}`);
        continue;
      }

      const canonicalId = participantIds.join("_");
      const targetParentRef = primaryDb.doc(`conversations/${canonicalId}`);
      const msgsSnap = await chatDoc.ref.collection("messages").get();
      quota.addReads(Math.max(1, msgsSnap.size));

      const senderIds = new Set();
      for (const m of msgsSnap.docs) {
        const md = m.data();
        const sender = md?.senderId || md?.from || md?.authorId || "";
        if (typeof sender === "string" && sender.trim()) senderIds.add(sender.trim());
      }

      const convKey = `conv:${sourceColl}:${chatDoc.id}`;
      const existingSnap = await targetParentRef.get();
      quota.addReads(1);
      const existingData = existingSnap.exists ? existingSnap.data() : null;
      const mergedParent = mergeConversationPayload(
        existingData,
        sourceData,
        canonicalId,
        participantIds,
        senderIds
      );

      const hadExplicitStatus = Boolean(
        (typeof existingData?.requestStatus === "string" && existingData.requestStatus) ||
          (typeof sourceData?.requestStatus === "string" && sourceData.requestStatus)
      );
      if (["pending", "declined", "deleted"].includes(mergedParent.requestStatus)) {
        if (hadExplicitStatus) stats.convsKeptRestrictive++;
        else stats.convsKeptPending++;
      } else if (!hadExplicitStatus && mergedParent.requestStatus === "accepted") {
        stats.convsAcceptedBothSent++;
      }

      if (!checkpoint.completed.has(convKey)) {
        await queueSet(targetParentRef, mergedParent, { merge: true }, convKey);
        stats.convsWritten++;
        if (args.dryRun) {
          console.log(
            `  [dry-run] ${sourceColl}/${chatDoc.id} -> conversations/${canonicalId} | status=${mergedParent.requestStatus} | msgs=${msgsSnap.size}`
          );
        }
      } else {
        stats.skippedCheckpointed++;
      }

      for (const msgDoc of msgsSnap.docs) {
        stats.messagesScanned++;
        const msgKey = `msg:${sourceColl}:${chatDoc.id}:${msgDoc.id}`;
        if (checkpoint.completed.has(msgKey)) {
          stats.skippedCheckpointed++;
          continue;
        }
        const targetMsgRef = targetParentRef.collection("messages").doc(msgDoc.id);
        const existingMsgSnap = await targetMsgRef.get();
        quota.addReads(1);
        const { payload: mergedMsg, changed: msgChanged } = mergeDocPreserveNewer(
          existingMsgSnap.exists ? existingMsgSnap.data() : null,
          {
            ...msgDoc.data(),
            migratedFromLegacyColl: sourceColl,
            migratedFromLegacyChatId: chatDoc.id,
          }
        );
        if (msgChanged) {
          await queueSet(targetMsgRef, mergedMsg, { merge: true }, msgKey);
          stats.messagesWritten++;
        } else if (!args.dryRun) {
          checkpoint.completed.add(msgKey);
        }
      }
    }
  }
  await flushBatch();
  if (!args.dryRun) saveCheckpoint(args.checkpoint, checkpoint);

  console.log("\n=== Migration Summary ===");
  console.log(JSON.stringify({ mode: args.dryRun ? "DRY-RUN" : "EXECUTE", ...stats, reads: quota.reads, writes: quota.writes }, null, 2));
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  const app = initFirebaseAdmin(args.projectId);
  const legacyDb = getFirestore(app);
  const primaryDb = getFirestore(app, args.primaryDbId);
  const quota = new QuotaGuard(args.maxReads, args.maxWrites);

  console.log(
    `[migrate-legacy-chats] Project=${args.projectId} Source=(default) Target=${args.primaryDbId} maxReads=${args.maxReads} maxWrites=${args.maxWrites}`
  );

  try {
    if (args.list) {
      await listInventory(legacyDb, "(default)", quota);
      return;
    }
    if (args.backup) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const outDir = args.outDir || path.join("firestore-backups", stamp);
      await exportDatabaseBackup(legacyDb, "(default)", path.join(outDir, "default-db.jsonl"), quota);
      await exportDatabaseBackup(primaryDb, args.primaryDbId, path.join(outDir, "named-db.jsonl"), quota);
      console.log(`[backup] Complete. Reads used=${quota.reads}`);
      return;
    }
    if (args.verify) {
      const userSubcolls = Array.from(new Set([...USER_SUBCOLLECTIONS, ...args.extraUserSubcolls]));
      await verifyCounts(legacyDb, primaryDb, args.primaryDbId, userSubcolls, quota);
      console.log(`[verify] Complete. Reads used=${quota.reads}`);
      return;
    }
    await migrateAll(legacyDb, primaryDb, args, quota);
  } catch (err) {
    if (err?.code === "QUOTA_CAP") {
      console.warn(`\n[PAUSED] ${err.message}`);
      console.warn(`Progress saved to ${args.checkpoint}. Re-run the same command after daily quota resets.`);
      process.exit(0);
    }
    throw err;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  run().catch((err) => {
    console.error("[migrate-legacy-chats] Fatal error:", err);
    process.exit(1);
  });
}
