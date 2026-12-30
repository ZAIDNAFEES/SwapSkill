import {
  EmailAuthProvider,
  linkWithCredential,
  type User,
} from "firebase/auth";
import {
  collection,
  getDocs,
  limit,
  query,
  where,
  type Firestore,
} from "firebase/firestore";
import { auth, db, legacyDefaultDb } from "../firebase";
import { logWarn } from "./logger";
import {
  evaluatePasswordStrength,
  getPendingGoogleUsernameStorageKey,
  hasGoogleProvider,
  hasPasswordProvider,
  needsGoogleCredentialSetup,
  normalizeUsername,
  validateUsernameFormat,
  type PasswordRequirementCheck,
  type PasswordStrengthResult,
  type UsernameValidationResult,
} from "./authPolicy";

export {
  evaluatePasswordStrength,
  getPendingGoogleUsernameStorageKey,
  hasGoogleProvider,
  hasPasswordProvider,
  needsGoogleCredentialSetup,
  normalizeUsername,
  validateUsernameFormat,
  type PasswordRequirementCheck,
  type PasswordStrengthResult,
  type UsernameValidationResult,
};

export interface UsernameAvailabilityResult {
  available: boolean;
  normalized: string;
  isOwnedBySelf?: boolean;
  error?: string;
}

export interface LinkEmailPasswordResult {
  linked: boolean;
  alreadyLinked?: boolean;
  error?: string;
  code?: string;
}

async function queryUsernameConflictsInDb(
  targetDb: Firestore,
  normalized: string,
  excludeUid?: string
): Promise<boolean> {
  const usersRef = collection(targetDb, "users");
  const candidates = [normalized, `@${normalized}`];
  const fields: Array<"username" | "handle"> = ["username", "handle"];

  for (const field of fields) {
    for (const value of candidates) {
      try {
        const snap = await getDocs(query(usersRef, where(field, "==", value), limit(3)));
        for (const docSnap of snap.docs) {
          const data = docSnap.data() || {};
          const ownerUid = String(data.uid || docSnap.id || "").trim();
          if (excludeUid && (docSnap.id === excludeUid || ownerUid === excludeUid)) {
            continue;
          }
          return true;
        }
      } catch (err) {
        logWarn(`username.lookup.${field}`, err);
      }
    }
  }
  return false;
}

export async function checkUsernameAvailability(
  rawUsername: string,
  excludeUid?: string
): Promise<UsernameAvailabilityResult> {
  const format = validateUsernameFormat(rawUsername);
  if (!format.valid) {
    return {
      available: false,
      normalized: format.normalized,
      error: format.error,
    };
  }

  const normalized = format.normalized;
  const conflictPrimary = await queryUsernameConflictsInDb(db, normalized, excludeUid);
  if (conflictPrimary) {
    return {
      available: false,
      normalized,
      error: `Username "@${normalized}" is already taken.`,
    };
  }

  if (legacyDefaultDb) {
    const conflictLegacy = await queryUsernameConflictsInDb(
      legacyDefaultDb,
      normalized,
      excludeUid
    );
    if (conflictLegacy) {
      return {
        available: false,
        normalized,
        error: `Username "@${normalized}" is already taken.`,
      };
    }
  }

  return {
    available: true,
    normalized,
  };
}

function mapFirebaseLinkError(err: any): string {
  const code = String(err?.code || "").toLowerCase();
  if (code === "auth/provider-already-linked") {
    return "An email and password sign-in method is already linked to this account.";
  }
  if (code === "auth/credential-already-in-use" || code === "auth/email-already-in-use") {
    return "This email credential is already linked to another SwapSkill account. Sign in with that account instead.";
  }
  if (code === "auth/weak-password") {
    return "Please choose a stronger password (at least 8 characters with mixed case and numbers or symbols).";
  }
  if (code === "auth/requires-recent-login") {
    return "Please re-verify your Google session to finish setting your password.";
  }
  if (code === "auth/network-request-failed") {
    return "Network error while securing your account. Check your connection and try again.";
  }
  if (code === "auth/too-many-requests") {
    return "Too many attempts. Please wait a moment and try again.";
  }
  return err?.message || "Could not link your password to this Google account. Please try again.";
}

export async function linkEmailPasswordToCurrentUser(params: {
  user: User;
  email: string;
  password: string;
  reauthenticateGoogle?: () => Promise<boolean>;
}): Promise<LinkEmailPasswordResult> {
  const { user, email, password, reauthenticateGoogle } = params;
  const cleanEmail = String(email || user?.email || "").trim();

  if (!user || !cleanEmail) {
    return {
      linked: false,
      error: "No verified Google email address was found for this account.",
      code: "auth/missing-email",
    };
  }

  if (hasPasswordProvider(user)) {
    return {
      linked: true,
      alreadyLinked: true,
    };
  }

  const credential = EmailAuthProvider.credential(cleanEmail, password);

  const finalizeReload = async (targetUser: User) => {
    try {
      await targetUser.reload();
      await targetUser.getIdToken(true);
    } catch (reloadErr) {
      logWarn("auth.linkPassword.reload", reloadErr);
    }
  };

  try {
    await linkWithCredential(user, credential);
    await finalizeReload(auth.currentUser || user);
    return { linked: true };
  } catch (err: any) {
    const code = String(err?.code || "").toLowerCase();

    if (code === "auth/provider-already-linked") {
      await finalizeReload(auth.currentUser || user);
      if (hasPasswordProvider(auth.currentUser || user)) {
        return { linked: true, alreadyLinked: true };
      }
    }

    if (code === "auth/requires-recent-login" && typeof reauthenticateGoogle === "function") {
      try {
        const reauthed = await reauthenticateGoogle();
        if (!reauthed) {
          return {
            linked: false,
            code: "auth/requires-recent-login",
            error: "Google verification was cancelled. Please confirm your Google account to save your password.",
          };
        }
        const activeUser = auth.currentUser || user;
        if (hasPasswordProvider(activeUser)) {
          await finalizeReload(activeUser);
          return { linked: true, alreadyLinked: true };
        }
        await linkWithCredential(activeUser, credential);
        await finalizeReload(auth.currentUser || activeUser);
        return { linked: true };
      } catch (retryErr: any) {
        return {
          linked: false,
          code: retryErr?.code,
          error: mapFirebaseLinkError(retryErr),
        };
      }
    }

    return {
      linked: false,
      code: err?.code,
      error: mapFirebaseLinkError(err),
    };
  }
}
