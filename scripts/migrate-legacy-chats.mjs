#!/usr/bin/env node
/**
 * One-time idempotent migration script: copies legacy "(default)" DB chats & conversations
 * and their messages subcollections into the primary SwapSkill Firestore database under canonical
 * sorted participant pair IDs (`[uidA, uidB].sort().join("_")`), without deleting source data.
 *
 * Usage:
 *   node scripts/migrate-legacy-chats.mjs --dry-run
 *   node scripts/migrate-legacy-chats.mjs
 *
 * Auth:
 *   Set GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json
 *   or FIREBASE_SERVICE_ACCOUNT='{"project_id":...}'
 */

import { initializeApp, applicationDefault, cert, getApps, getApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const PRIMARY_DB_ID =
  process.env.VITE_FIREBASE_DATABASE_ID ||
  "ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238";
const PROJECT_ID = process.env.VITE_FIREBASE_PROJECT_ID || "swapskill-abbe1";
const DRY_RUN = process.argv.includes("--dry-run");
const BATCH_LIMIT = 400;

function initFirebaseAdmin() {
  if (getApps().length > 0) return getApp();
  const saRaw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (saRaw && saRaw.trim().startsWith("{")) {
    const parsed = JSON.parse(saRaw);
    return initializeApp({
      credential: cert(parsed),
      projectId: parsed.project_id || PROJECT_ID,
    });
  }
  return initializeApp({
    credential: applicationDefault(),
    projectId: PROJECT_ID,
  });
}

function toMs(val) {
  if (!val) return 0;
  if (typeof val === "number") return val < 1e11 ? val * 1000 : val;
  if (typeof val.toMillis === "function") return val.toMillis();
  if (typeof val.seconds === "number") return val.seconds * 1000;
  if (val instanceof Date) return val.getTime();
  return 0;
}

function extractParticipants(rawData, docId) {
  const candidates = [
    rawData.participantIds,
    rawData.participants,
    rawData.members,
    rawData.userIds,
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

function mergeParentPayload(existingData, sourceData, canonicalId, participantIds) {
  const existingMs = toMs(
    existingData?.lastMessageAt || existingData?.lastMessageTime || existingData?.updatedAt
  );
  const sourceMs = toMs(
    sourceData?.lastMessageAt || sourceData?.lastMessageTime || sourceData?.updatedAt
  );
  const preferSourcePreview =
    !existingData ||
    (sourceMs > existingMs && Boolean(sourceData?.lastMessage));

  const merged = {
    ...(sourceData || {}),
    ...(existingData || {}),
    id: canonicalId,
    participantIds,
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

  // Never downgrade an already accepted conversation
  if (existingData?.requestStatus === "accepted" || sourceData?.requestStatus === "accepted") {
    merged.requestStatus = "accepted";
    merged.isRequest = false;
  }

  return merged;
}

async function run() {
  const app = initFirebaseAdmin();
  const legacyDb = getFirestore(app);
  const primaryDb = getFirestore(app, PRIMARY_DB_ID);

  console.log(
    `[migrate-legacy-chats] Mode=${DRY_RUN ? "DRY-RUN" : "WRITE"} Project=${PROJECT_ID} Source=(default) Target=${PRIMARY_DB_ID}`
  );

  let docsScanned = 0;
  let convsMigrated = 0;
  let messagesMigrated = 0;
  let skippedNoPair = 0;

  for (const sourceColl of ["conversations", "chats"]) {
    const snap = await legacyDb.collection(sourceColl).get();
    console.log(`[migrate-legacy-chats] Scanning (default)/${sourceColl}: ${snap.size} doc(s)`);

    for (const chatDoc of snap.docs) {
      docsScanned++;
      const sourceData = chatDoc.data();
      const participantIds = extractParticipants(sourceData, chatDoc.id);
      if (!participantIds) {
        skippedNoPair++;
        console.warn(`  [skip] Could not derive 2 participants for ${sourceColl}/${chatDoc.id}`);
        continue;
      }

      const canonicalId = participantIds.join("_");
      const targetParentRef = primaryDb.doc(`conversations/${canonicalId}`);
      const msgsSnap = await chatDoc.ref.collection("messages").get();

      if (DRY_RUN) {
        console.log(
          `  [dry-run] ${sourceColl}/${chatDoc.id} -> conversations/${canonicalId} (${msgsSnap.size} message(s))`
        );
        convsMigrated++;
        messagesMigrated += msgsSnap.size;
        continue;
      }

      const existingSnap = await targetParentRef.get();
      const parentPayload = mergeParentPayload(
        existingSnap.exists ? existingSnap.data() : null,
        sourceData,
        canonicalId,
        participantIds
      );
      await targetParentRef.set(parentPayload, { merge: true });
      convsMigrated++;

      if (!msgsSnap.empty) {
        let batch = primaryDb.batch();
        let opsInBatch = 0;

        for (const msgDoc of msgsSnap.docs) {
          const targetMsgRef = targetParentRef.collection("messages").doc(msgDoc.id);
          batch.set(
            targetMsgRef,
            {
              ...msgDoc.data(),
              migratedFromLegacyColl: sourceColl,
              migratedFromLegacyChatId: chatDoc.id,
            },
            { merge: true }
          );
          opsInBatch++;
          messagesMigrated++;

          if (opsInBatch >= BATCH_LIMIT) {
            await batch.commit();
            batch = primaryDb.batch();
            opsInBatch = 0;
          }
        }
        if (opsInBatch > 0) {
          await batch.commit();
        }
      }
    }
  }

  console.log(
    `[migrate-legacy-chats] Done. Scanned=${docsScanned}, Conversations=${convsMigrated}, Messages=${messagesMigrated}, Skipped=${skippedNoPair}`
  );
}

run().catch((err) => {
  console.error("[migrate-legacy-chats] Fatal error:", err);
  process.exit(1);
});
