import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  signOut,
  type User,
} from "firebase/auth";
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
} from "firebase/firestore";
import { ref as dbRef, remove as rtdbRemove, set as rtdbSet, serverTimestamp as rtdbServerTimestamp } from "firebase/database";
import { auth, db, legacyDefaultDb, rtdb } from "../firebase";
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
    if (rtdb) {
      try {
        await rtdbRemove(dbRef(rtdb, `/status/${uid}`));
      } catch (rtdbErr) {
        logWarn("account.delete.rtdbRemove", rtdbErr);
      }
    }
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

  if (
    apiResult.data?.code === "RECENT_LOGIN_REQUIRED" ||
    apiResult.status === 401 ||
    apiResult.status === 403
  ) {
    return {
      success: false,
      requiresRecentLogin: true,
      error:
        apiResult.data?.error ||
        "For your security, please re-enter your password to permanently delete your account.",
    };
  }

  const serviceUnavailable =
    Boolean(apiResult.data?.fallbackRequired) ||
    apiResult.status === 503 ||
    apiResult.status === 404 ||
    Boolean(apiResult.networkError);

  return {
    success: false,
    error: serviceUnavailable
      ? "Permanent account deletion requires the secure deletion service right now. Nothing was deleted — please try again."
      : apiResult.data?.error || "Account deletion failed. Please try again.",
  };
}
