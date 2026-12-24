import {
  EmailAuthProvider,
  deleteUser,
  reauthenticateWithCredential,
  signOut,
  type User,
} from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
  type DocumentReference,
  type Firestore,
} from "firebase/firestore";
import { ref as dbRef, remove as rtdbRemove, set as rtdbSet, serverTimestamp as rtdbServerTimestamp } from "firebase/database";
import { deleteObject, listAll, ref as storageRef } from "firebase/storage";
import { auth, db, legacyDefaultDb, rtdb, storage } from "../firebase";
import { getApiUrl } from "./apiConfig";
import { hasPasswordProvider } from "./authPolicy";
import { logWarn } from "./logger";
import { safeLocalStorage } from "./safeStorage";
import { pushNotificationService } from "../services/mobile/pushNotificationService";
import { callSignalingService } from "../services/callSignalingService";

export type AccountLifecycleAction = "deactivate" | "delete";

export interface ReauthResult {
  success: boolean;
  error?: string;
  code?: string;
  missingPasswordCredential?: boolean;
}

export interface LifecycleActionResult {
  success: boolean;
  mode?: "server_admin" | "client_cleanup";
  requiresRecentLogin?: boolean;
  error?: string;
  partialFailures?: number;
}

function mapReauthError(err: any): { message: string; code: string } {
  const code = String(err?.code || "").toLowerCase();
  if (
    code === "auth/wrong-password" ||
    code === "auth/invalid-credential" ||
    code === "auth/invalid-login-credentials"
  ) {
    return {
      code,
      message: "Incorrect password. Please enter your SwapSkill password to continue.",
    };
  }
  if (code === "auth/too-many-requests") {
    return {
      code,
      message: "Too many incorrect attempts. Please wait a minute before trying again.",
    };
  }
  if (code === "auth/user-mismatch" || code === "auth/user-not-found") {
    return {
      code,
      message: "This session no longer matches the signed-in account. Please sign in again.",
    };
  }
  if (code === "auth/network-request-failed") {
    return {
      code,
      message: "Network error while verifying your password. Check your connection and try again.",
    };
  }
  return {
    code: code || "auth/reauthentication-failed",
    message: err?.message || "Could not verify your password. Please try again.",
  };
}

export async function reauthenticateWithAccountPassword(
  password: string,
  targetUser?: User | null
): Promise<ReauthResult> {
  const user = targetUser || auth.currentUser;
  if (!user) {
    return {
      success: false,
      code: "auth/no-current-user",
      error: "Your session has expired. Please sign in again.",
    };
  }

  const email = String(user.email || "").trim();
  if (!email) {
    return {
      success: false,
      code: "auth/missing-email",
      error: "No account email was found for this session.",
    };
  }

  if (!hasPasswordProvider(user)) {
    return {
      success: false,
      code: "auth/missing-password-provider",
      missingPasswordCredential: true,
      error:
        "This Google account does not have a linked SwapSkill password yet. Complete password setup first to continue.",
    };
  }

  if (!password) {
    return {
      success: false,
      code: "auth/missing-password",
      error: "Enter your current password to verify your identity.",
    };
  }

  try {
    const credential = EmailAuthProvider.credential(email, password);
    await reauthenticateWithCredential(user, credential);
    try {
      await user.reload();
      await user.getIdToken(true);
    } catch (reloadErr) {
      logWarn("account.reauth.reloadToken", reloadErr);
    }
    return { success: true };
  } catch (err: any) {
    const mapped = mapReauthError(err);
    return {
      success: false,
      code: mapped.code,
      error: mapped.message,
    };
  }
}

export function clearSwapSkillLocalCaches(): void {
  const keysToClear = [
    "swap_cache_user_profile",
    "swap_cache_discovery",
    "swap_cache_chats",
    "swap_cache_sessions",
    "swap_cache_notifications",
    "swap_cache_profiles_map",
    "swap_cache_messages_map",
  ];
  for (const key of keysToClear) {
    try {
      safeLocalStorage.removeItem(key);
    } catch (err) {
      logWarn(`account.cacheClear.${key}`, err);
    }
  }
}

async function callAccountApi(
  action: "deactivate" | "reactivate" | "delete",
  idToken: string,
  body?: Record<string, unknown>
): Promise<{
  ok: boolean;
  status: number;
  data: any;
  networkError?: boolean;
}> {
  try {
    const response = await fetch(getApiUrl(`/api/account/${action}`), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(body || {}),
    });
    const text = await response.text();
    let parsed: any = {};
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch (parseErr) {
        logWarn(`account.api.${action}.parseJson`, parseErr);
        parsed = { raw: text };
      }
    }
    return {
      ok: response.ok,
      status: response.status,
      data: parsed,
    };
  } catch (err) {
    logWarn(`account.api.${action}.network`, err);
    return {
      ok: false,
      status: 0,
      data: {},
      networkError: true,
    };
  }
}

function getCandidateDbs(): Firestore[] {
  const list: Firestore[] = [db];
  if (legacyDefaultDb && legacyDefaultDb !== db) {
    list.push(legacyDefaultDb);
  }
  return list;
}

async function detachRealtimePresence(uid: string): Promise<void> {
  try {
    await callSignalingService.setUserInCallPresence(uid, false);
  } catch (err) {
    logWarn("account.cleanup.callPresence", err);
  }

  try {
    await pushNotificationService.unregisterOrLogout(uid);
  } catch (err) {
    logWarn("account.cleanup.pushUnregister", err);
  }

  if (rtdb) {
    try {
      await rtdbSet(dbRef(rtdb, `/status/${uid}`), {
        state: "offline",
        last_changed: rtdbServerTimestamp(),
      });
    } catch (err) {
      logWarn("account.cleanup.rtdbOffline", err);
    }
  }
}

async function deleteStoragePrefixRecursive(prefixPath: string): Promise<number> {
  if (!storage) return 0;
  let failures = 0;
  try {
    const folderRef = storageRef(storage, prefixPath);
    const listing = await listAll(folderRef);
    const itemResults = await Promise.allSettled(
      listing.items.map((itemRef) => deleteObject(itemRef))
    );
    for (const res of itemResults) {
      if (res.status === "rejected") {
        const code = String((res.reason as any)?.code || "");
        if (code !== "storage/object-not-found") {
          failures += 1;
          logWarn(`account.storage.deleteItem.${prefixPath}`, res.reason);
        }
      }
    }
    for (const subPrefix of listing.prefixes) {
      failures += await deleteStoragePrefixRecursive(subPrefix.fullPath);
    }
  } catch (err: any) {
    const code = String(err?.code || "");
    if (code !== "storage/object-not-found" && code !== "storage/unauthorized") {
      logWarn(`account.storage.listAll.${prefixPath}`, err);
      failures += 1;
    } else if (code === "storage/unauthorized") {
      logWarn(`account.storage.unauthorized.${prefixPath}`, err);
    }
  }
  return failures;
}

async function collectQueryDocs(
  refsByPath: Map<string, DocumentReference>,
  targetDb: Firestore,
  collectionName: string,
  field: string,
  op: "==" | "array-contains",
  value: string
): Promise<DocumentReference[]> {
  const matched: DocumentReference[] = [];
  try {
    const snap = await getDocs(
      query(collection(targetDb, collectionName), where(field, op, value))
    );
    snap.forEach((docSnap) => {
      refsByPath.set(docSnap.ref.path, docSnap.ref);
      matched.push(docSnap.ref);
    });
  } catch (err) {
    logWarn(`account.cleanup.query.${collectionName}.${field}`, err);
  }
  return matched;
}

async function commitDeleteRefsFaultTolerant(
  targetDb: Firestore,
  refs: DocumentReference[],
  label: string
): Promise<{ deleted: number; failed: number }> {
  const uniqueMap = new Map<string, DocumentReference>();
  for (const r of refs) {
    uniqueMap.set(r.path, r);
  }
  const uniqueRefs = Array.from(uniqueMap.values());
  let deleted = 0;
  let failed = 0;

  const CHUNK_SIZE = 250;
  for (let i = 0; i < uniqueRefs.length; i += CHUNK_SIZE) {
    const chunk = uniqueRefs.slice(i, i + CHUNK_SIZE);
    try {
      const batch = writeBatch(targetDb);
      for (const ref of chunk) {
        batch.delete(ref);
      }
      await batch.commit();
      deleted += chunk.length;
    } catch (batchErr) {
      logWarn(`account.cleanup.batchFallback.${label}`, batchErr);
      const individual = await Promise.allSettled(chunk.map((ref) => deleteDoc(ref)));
      for (const res of individual) {
        if (res.status === "fulfilled") {
          deleted += 1;
        } else {
          failed += 1;
          logWarn(`account.cleanup.singleDocDelete.${label}`, res.reason);
        }
      }
    }
  }
  return { deleted, failed };
}

async function performClientAuthorizedDatabaseCleanup(
  uid: string,
  onProgress?: (stage: string) => void
): Promise<{ partialFailures: number }> {
  let partialFailures = 0;

  const subcollections = [
    "notifications",
    "blockedUsers",
    "followers",
    "following",
    "savedProfiles",
    "savedChallenges",
    "availability",
    "private",
    "security",
    "loginHistory",
    "activeDevices",
    "trustedDevices",
  ];

  const candidateDbs = getCandidateDbs();

  for (let idx = 0; idx < candidateDbs.length; idx++) {
    const targetDb = candidateDbs[idx];
    const dbLabel = idx === 0 ? "primary" : "legacy";

    onProgress?.("Removing messages & conversations...");
    const refsByPath = new Map<string, DocumentReference>();

    const chatRefs = await collectQueryDocs(
      refsByPath,
      targetDb,
      "chats",
      "participantIds",
      "array-contains",
      uid
    );
    const convRefsA = await collectQueryDocs(
      refsByPath,
      targetDb,
      "conversations",
      "participants",
      "array-contains",
      uid
    );
    const convRefsB = await collectQueryDocs(
      refsByPath,
      targetDb,
      "conversations",
      "participantIds",
      "array-contains",
      uid
    );

    const ownMessageRefs: DocumentReference[] = [];
    const seenParentChatPaths = new Set<string>();
    for (const parentRef of [...chatRefs, ...convRefsA, ...convRefsB]) {
      if (seenParentChatPaths.has(parentRef.path)) continue;
      seenParentChatPaths.add(parentRef.path);
      try {
        const msgSnap = await getDocs(
          query(collection(parentRef, "messages"), where("senderId", "==", uid))
        );
        msgSnap.forEach((m) => ownMessageRefs.push(m.ref));
      } catch (err) {
        logWarn(`account.cleanup.messages.${parentRef.path}`, err);
      }
    }

    if (ownMessageRefs.length > 0) {
      const msgRes = await commitDeleteRefsFaultTolerant(
        targetDb,
        ownMessageRefs,
        `${dbLabel}_own_messages`
      );
      partialFailures += msgRes.failed;
    }

    onProgress?.("Removing sessions, bookings & skills...");
    await collectQueryDocs(refsByPath, targetDb, "userSkills", "userId", "==", uid);
    await collectQueryDocs(refsByPath, targetDb, "bookings", "teacherId", "==", uid);
    await collectQueryDocs(refsByPath, targetDb, "bookings", "learnerId", "==", uid);
    await collectQueryDocs(refsByPath, targetDb, "bookings", "userId", "==", uid);
    await collectQueryDocs(refsByPath, targetDb, "bookings", "studentId", "==", uid);
    await collectQueryDocs(refsByPath, targetDb, "sessions", "teacherId", "==", uid);
    await collectQueryDocs(refsByPath, targetDb, "sessions", "learnerId", "==", uid);
    await collectQueryDocs(refsByPath, targetDb, "sessions", "createdBy", "==", uid);
    await collectQueryDocs(refsByPath, targetDb, "sessions", "participantIds", "array-contains", uid);
    await collectQueryDocs(refsByPath, targetDb, "conversationMembers", "userId", "==", uid);
    await collectQueryDocs(refsByPath, targetDb, "readReceipts", "userId", "==", uid);

    onProgress?.("Cleaning account history & subcollections...");
    for (const subName of subcollections) {
      try {
        const subSnap = await getDocs(collection(targetDb, "users", uid, subName));
        subSnap.forEach((s) => refsByPath.set(s.ref.path, s.ref));
      } catch (err) {
        logWarn(`account.cleanup.sub.${subName}`, err);
      }
    }

    const preUserRefs = Array.from(refsByPath.values());
    if (preUserRefs.length > 0) {
      const preRes = await commitDeleteRefsFaultTolerant(
        targetDb,
        preUserRefs,
        `${dbLabel}_records`
      );
      partialFailures += preRes.failed;
    }

    const singletonRefs: DocumentReference[] = [
      doc(targetDb, "profiles", uid),
      doc(targetDb, "userPresence", uid),
    ];
    const singletonRes = await commitDeleteRefsFaultTolerant(
      targetDb,
      singletonRefs,
      `${dbLabel}_singletons`
    );
    partialFailures += singletonRes.failed;

    onProgress?.("Removing user profile record...");
    try {
      await deleteDoc(doc(targetDb, "users", uid));
    } catch (userDocErr: any) {
      logWarn(`account.cleanup.userDoc.${dbLabel}`, userDocErr);
      if (dbLabel === "primary") {
        throw new Error(
          userDocErr?.message ||
            "Could not remove your profile document. Please verify your connection and retry."
        );
      }
      partialFailures += 1;
    }
  }

  return { partialFailures };
}

export async function deactivateUserAccount(): Promise<LifecycleActionResult> {
  const user = auth.currentUser;
  if (!user) {
    return {
      success: false,
      error: "No active session found. Please sign in again.",
    };
  }
  const uid = user.uid;

  let idToken = "";
  try {
    idToken = await user.getIdToken(true);
  } catch (err: any) {
    logWarn("account.deactivate.idToken", err);
    return {
      success: false,
      error: "Could not refresh your security token. Please verify your password again.",
      requiresRecentLogin: true,
    };
  }

  await detachRealtimePresence(uid);

  const apiResult = await callAccountApi("deactivate", idToken);
  if (apiResult.ok && apiResult.data?.deactivated) {
    clearSwapSkillLocalCaches();
    await signOut(auth);
    return { success: true, mode: "server_admin" };
  }

  if (apiResult.data?.code === "RECENT_LOGIN_REQUIRED" || apiResult.status === 401 || apiResult.status === 403) {
    return {
      success: false,
      requiresRecentLogin: true,
      error:
        apiResult.data?.error ||
        "For security, please re-enter your password to deactivate your account.",
    };
  }

  const shouldFallbackToClient =
    Boolean(apiResult.data?.fallbackRequired) ||
    apiResult.status === 503 ||
    apiResult.status === 404 ||
    Boolean(apiResult.networkError);

  if (!shouldFallbackToClient) {
    return {
      success: false,
      error: apiResult.data?.error || "Could not deactivate account right now. Please try again.",
    };
  }

  try {
    const deactivationPayload = {
      isDeactivated: true,
      accountStatus: "deactivated",
      stealthMode: true,
      isOnline: false,
      deactivatedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    await setDoc(doc(db, "users", uid), deactivationPayload, { merge: true });

    if (legacyDefaultDb && legacyDefaultDb !== db) {
      try {
        const legacySnap = await getDoc(doc(legacyDefaultDb, "users", uid));
        if (legacySnap.exists()) {
          await setDoc(doc(legacyDefaultDb, "users", uid), deactivationPayload, { merge: true });
        }
      } catch (legacyErr) {
        logWarn("account.deactivate.legacyDb", legacyErr);
      }
    }

    try {
      await setDoc(
        doc(db, "users", uid, "private", "account"),
        {
          isDeactivated: true,
          accountStatus: "deactivated",
          deactivatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    } catch (privErr) {
      logWarn("account.deactivate.privateDoc", privErr);
    }

    try {
      await setDoc(
        doc(db, "userPresence", uid),
        {
          id: uid,
          userId: uid,
          status: "offline",
          lastSeen: serverTimestamp(),
        },
        { merge: true }
      );
    } catch (presenceErr) {
      logWarn("account.deactivate.presence", presenceErr);
    }

    clearSwapSkillLocalCaches();
    await signOut(auth);
    return { success: true, mode: "client_cleanup" };
  } catch (err: any) {
    logWarn("account.deactivate.clientFallback", err);
    return {
      success: false,
      error: err?.message || "Could not deactivate your account. Please try again.",
    };
  }
}

export async function reactivateUserAccount(): Promise<LifecycleActionResult> {
  const user = auth.currentUser;
  if (!user) {
    return {
      success: false,
      error: "No active session found. Please sign in again.",
    };
  }
  const uid = user.uid;

  let idToken = "";
  try {
    idToken = await user.getIdToken(true);
  } catch (err: any) {
    logWarn("account.reactivate.idToken", err);
    return {
      success: false,
      requiresRecentLogin: true,
      error: "Please verify your password again to reactivate your account.",
    };
  }

  const apiResult = await callAccountApi("reactivate", idToken);
  if (apiResult.data?.code === "RECENT_LOGIN_REQUIRED" || apiResult.status === 401 || apiResult.status === 403) {
    return {
      success: false,
      requiresRecentLogin: true,
      error:
        apiResult.data?.error ||
        "Please re-enter your password to reactivate your account.",
    };
  }

  if (apiResult.ok && apiResult.data?.reactivated) {
    return { success: true, mode: "server_admin" };
  }

  const shouldFallbackToClient =
    Boolean(apiResult.data?.fallbackRequired) ||
    apiResult.status === 503 ||
    apiResult.status === 404 ||
    Boolean(apiResult.networkError);

  if (!shouldFallbackToClient) {
    return {
      success: false,
      error: apiResult.data?.error || "Could not reactivate your account. Please try again.",
    };
  }

  try {
    const reactivationPayload = {
      isDeactivated: false,
      accountStatus: "active",
      deleted: false,
      isDeleted: false,
      inTrash: false,
      stealthMode: false,
      reactivatedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    await setDoc(doc(db, "users", uid), reactivationPayload, { merge: true });

    if (legacyDefaultDb && legacyDefaultDb !== db) {
      try {
        const legacySnap = await getDoc(doc(legacyDefaultDb, "users", uid));
        if (legacySnap.exists()) {
          await setDoc(doc(legacyDefaultDb, "users", uid), reactivationPayload, { merge: true });
        }
      } catch (legacyErr) {
        logWarn("account.reactivate.legacyDb", legacyErr);
      }
    }

    try {
      await setDoc(
        doc(db, "users", uid, "private", "account"),
        {
          isDeactivated: false,
          accountStatus: "active",
          reactivatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    } catch (privErr) {
      logWarn("account.reactivate.privateDoc", privErr);
    }

    return { success: true, mode: "client_cleanup" };
  } catch (err: any) {
    logWarn("account.reactivate.clientFallback", err);
    return {
      success: false,
      error: err?.message || "Could not reactivate your account. Please try again.",
    };
  }
}

export async function permanentlyDeleteUserAccount(
  confirmText: string,
  onProgress?: (stage: string) => void
): Promise<LifecycleActionResult> {
  if (confirmText !== "DELETE") {
    return {
      success: false,
      error: "Please type DELETE in all caps to confirm permanent deletion.",
    };
  }

  const user = auth.currentUser;
  if (!user) {
    return {
      success: false,
      error: "No authenticated user session found. Please sign in again.",
    };
  }
  const uid = user.uid;

  onProgress?.("Verifying security session...");
  let idToken = "";
  try {
    idToken = await user.getIdToken(true);
  } catch (err: any) {
    logWarn("account.delete.idToken", err);
    return {
      success: false,
      requiresRecentLogin: true,
      error: "Please re-enter your password to authorize account deletion.",
    };
  }

  await detachRealtimePresence(uid);

  onProgress?.("Contacting deletion service...");
  const apiResult = await callAccountApi("delete", idToken, { confirmText: "DELETE" });

  if (apiResult.ok && apiResult.data?.deleted) {
    clearSwapSkillLocalCaches();
    safeLocalStorage.clear();
    try {
      await signOut(auth);
    } catch (signOutErr) {
      logWarn("account.delete.postServerSignOut", signOutErr);
    }
    return {
      success: true,
      mode: "server_admin",
      partialFailures: Number(apiResult.data?.partialFailures || 0),
    };
  }

  if (apiResult.data?.code === "RECENT_LOGIN_REQUIRED" || apiResult.status === 401 || apiResult.status === 403) {
    return {
      success: false,
      requiresRecentLogin: true,
      error:
        apiResult.data?.error ||
        "For your security, please re-enter your password to permanently delete your account.",
    };
  }

  const shouldFallbackToClient =
    Boolean(apiResult.data?.fallbackRequired) ||
    apiResult.status === 503 ||
    apiResult.status === 404 ||
    Boolean(apiResult.networkError);

  if (!shouldFallbackToClient) {
    return {
      success: false,
      error: apiResult.data?.error || "Account deletion failed. Please try again.",
    };
  }

  let partialFailures = 0;

  try {
    onProgress?.("Deleting uploaded photos & media...");
    partialFailures += await deleteStoragePrefixRecursive(`profiles/${uid}`);
    partialFailures += await deleteStoragePrefixRecursive(`users/${uid}`);

    if (rtdb) {
      try {
        await rtdbRemove(dbRef(rtdb, `/status/${uid}`));
      } catch (rtdbErr) {
        logWarn("account.delete.rtdbRemove", rtdbErr);
      }
    }

    const dbCleanup = await performClientAuthorizedDatabaseCleanup(uid, onProgress);
    partialFailures += dbCleanup.partialFailures;

    onProgress?.("Removing authentication credentials...");
    await deleteUser(user);

    clearSwapSkillLocalCaches();
    safeLocalStorage.clear();
    return {
      success: true,
      mode: "client_cleanup",
      partialFailures,
    };
  } catch (err: any) {
    logWarn("account.delete.clientCleanupError", err);
    const code = String(err?.code || "").toLowerCase();
    if (code === "auth/requires-recent-login") {
      return {
        success: false,
        requiresRecentLogin: true,
        error: "Your security confirmation expired. Re-enter your password to finish deleting your account.",
      };
    }
    return {
      success: false,
      partialFailures,
      error:
        err?.message ||
        "Could not complete account deletion cleanly. Please check your connection and try again.",
    };
  }
}
