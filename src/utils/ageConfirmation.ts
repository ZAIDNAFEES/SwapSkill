import { doc, getDoc, serverTimestamp, updateDoc } from "firebase/firestore";
import { db, legacyDefaultDb } from "../firebase";
import { safeLocalStorage } from "./safeStorage";
import { logWarn } from "./logger";

const PENDING_AGE_18_PREFIX = "swapskill_age18_pending_";

export function savePendingAge18Confirmation(uid: string, timestampMs = Date.now()): void {
  if (!uid) return;
  safeLocalStorage.setItem(`${PENDING_AGE_18_PREFIX}${uid}`, String(timestampMs));
}

export function peekPendingAge18Confirmation(uid: string): number | null {
  if (!uid) return null;
  const raw = safeLocalStorage.getItem(`${PENDING_AGE_18_PREFIX}${uid}`);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : Date.now();
}

export function clearPendingAge18Confirmation(uid: string): void {
  if (!uid) return;
  safeLocalStorage.removeItem(`${PENDING_AGE_18_PREFIX}${uid}`);
}

export async function recordUserAge18Confirmation(uid: string): Promise<boolean> {
  if (!uid) return false;
  const payload = {
    ageConfirmed18Plus: true,
    ageConfirmedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  let savedPrimary = false;
  try {
    const primarySnap = await getDoc(doc(db, "users", uid));
    if (primarySnap.exists()) {
      await updateDoc(doc(db, "users", uid), payload);
      savedPrimary = true;
    }
  } catch (err) {
    logWarn("auth.age18.updatePrimary", err);
  }

  let savedLegacy = false;
  if (legacyDefaultDb) {
    try {
      const legacySnap = await getDoc(doc(legacyDefaultDb, "users", uid));
      if (legacySnap.exists()) {
        await updateDoc(doc(legacyDefaultDb, "users", uid), payload);
        savedLegacy = true;
      }
    } catch (err) {
      logWarn("auth.age18.updateLegacy", err);
    }
  }

  if (savedPrimary || savedLegacy) {
    clearPendingAge18Confirmation(uid);
    return true;
  }
  return false;
}
