import type { Firestore } from "firebase-admin/firestore";

export const RETENTION_DAYS = 180;
export const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const RESOLVED_REPORT_STATUSES = new Set(["resolved", "closed", "dismissed"]);

export function toEpochMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 0 && value < 1e11 ? value * 1000 : value;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value && typeof value === "object") {
    const v = value as any;
    if (typeof v.toMillis === "function") {
      const ms = v.toMillis();
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof v.seconds === "number" && Number.isFinite(v.seconds)) {
      return v.seconds * 1000;
    }
  }
  return null;
}

export interface RetentionCleanupResult {
  cutoffIso: string;
  deletedLoginLogs: number;
  deletedResolvedReports: number;
  preservedOpenReports: number;
}

async function deleteExpiredLoginLogs(db: Firestore, cutoffMs: number): Promise<number> {
  let deleted = 0;
  const snap = await db.collection("loginLogs").get();
  let batch = db.batch();
  let ops = 0;

  for (const docSnap of snap.docs) {
    const data = docSnap.data() || {};
    const tsMs = toEpochMs(data.timestamp) ?? toEpochMs(data.createdAt);
    if (tsMs !== null && tsMs <= cutoffMs) {
      batch.delete(docSnap.ref);
      deleted++;
      ops++;
      if (ops >= 400) {
        await batch.commit();
        batch = db.batch();
        ops = 0;
      }
    }
  }

  if (ops > 0) {
    await batch.commit();
  }
  return deleted;
}

async function deleteExpiredResolvedReports(
  db: Firestore,
  cutoffMs: number
): Promise<{ deleted: number; preservedOpen: number }> {
  let deleted = 0;
  let preservedOpen = 0;
  const snap = await db.collection("reports").get();
  let batch = db.batch();
  let ops = 0;

  for (const docSnap of snap.docs) {
    const data = docSnap.data() || {};
    const status = String(data.status || "open").trim().toLowerCase();
    if (!RESOLVED_REPORT_STATUSES.has(status)) {
      preservedOpen++;
      continue;
    }
    const resolvedMs = toEpochMs(data.resolvedAt);
    if (resolvedMs !== null && resolvedMs <= cutoffMs) {
      batch.delete(docSnap.ref);
      deleted++;
      ops++;
      if (ops >= 400) {
        await batch.commit();
        batch = db.batch();
        ops = 0;
      }
    }
  }

  if (ops > 0) {
    await batch.commit();
  }
  return { deleted, preservedOpen };
}

/**
 * Enforces automated retention policy:
 * - loginLogs: deleted 180 days after creation/timestamp
 * - reports: deleted 180 days after resolution; open/unresolved reports are NEVER auto-deleted
 * - deletedUsers & rewardLedger: preserved indefinitely (never deleted here)
 */
export async function runScheduledRetentionCleanup(params: {
  dbs: Firestore[];
  nowMs?: number;
}): Promise<RetentionCleanupResult> {
  const nowMs = typeof params.nowMs === "number" ? params.nowMs : Date.now();
  const cutoffMs = nowMs - RETENTION_MS;
  let deletedLoginLogs = 0;
  let deletedResolvedReports = 0;
  let preservedOpenReports = 0;

  for (const db of params.dbs) {
    deletedLoginLogs += await deleteExpiredLoginLogs(db, cutoffMs);
    const repRes = await deleteExpiredResolvedReports(db, cutoffMs);
    deletedResolvedReports += repRes.deleted;
    preservedOpenReports += repRes.preservedOpen;
  }

  return {
    cutoffIso: new Date(cutoffMs).toISOString(),
    deletedLoginLogs,
    deletedResolvedReports,
    preservedOpenReports,
  };
}
