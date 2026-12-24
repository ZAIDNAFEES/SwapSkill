import {
  ActionCodeSettings,
  Auth,
  User,
  sendEmailVerification,
  sendPasswordResetEmail,
  verifyBeforeUpdateEmail,
} from "firebase/auth";

const DEFAULT_PUBLIC_APP_ORIGIN = "https://swap-skill1.vercel.app";

const AUTHORIZED_CONTINUE_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "swap-skill1.vercel.app",
  "swapskill.app",
  "www.swapskill.app",
  "auth.swapskill.app",
  "swapskill-abbe1.firebaseapp.com",
  "swapskill-abbe1.web.app",
]);

function isAuthorizedContinueHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  if (AUTHORIZED_CONTINUE_HOSTS.has(host)) return true;
  return host.endsWith(".swapskill.app");
}

function getConfiguredPublicOrigin(): string | null {
  const raw =
    (typeof import.meta !== "undefined" && (import.meta as any).env?.VITE_PUBLIC_APP_URL) ||
    "";
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol === "https:" || parsed.protocol === "http:") && isAuthorizedContinueHostname(parsed.hostname)) {
      return parsed.origin;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Builds Firebase ActionCodeSettings with an authorized SwapSkill continue URL.
 * Falls back safely to the production SwapSkill origin when running on ephemeral preview URLs.
 */
export function buildEmailActionCodeSettings(
  pathSuffix = "/?authAction=verified",
  explicitOrigin?: string
): ActionCodeSettings {
  const normalizedPath = pathSuffix.startsWith("/") ? pathSuffix : `/${pathSuffix}`;
  let resolvedOrigin = getConfiguredPublicOrigin() || DEFAULT_PUBLIC_APP_ORIGIN;

  const candidateOrigin =
    explicitOrigin ??
    (typeof window !== "undefined" && window.location?.origin ? window.location.origin : "");

  if (candidateOrigin) {
    try {
      const parsed = new URL(candidateOrigin);
      if (isAuthorizedContinueHostname(parsed.hostname)) {
        resolvedOrigin = parsed.origin;
      }
    } catch {
      // Fall back to default SwapSkill origin
    }
  }

  return {
    url: `${resolvedOrigin}${normalizedPath}`,
    handleCodeInApp: false,
  };
}

function isContinueUrlRejectedError(err: any): boolean {
  const code = String(err?.code || "").toLowerCase();
  return (
    code === "auth/unauthorized-continue-uri" ||
    code === "auth/invalid-continue-uri" ||
    code === "auth/missing-continue-uri"
  );
}

/**
 * Determines whether a Firebase user has a verified email or signed in through a trusted
 * federated provider (Google Sign-In). Password accounts strictly require Firebase emailVerified === true.
 */
export function isUserEmailVerifiedOrTrusted(
  user: Pick<User, "emailVerified" | "providerData"> | null | undefined
): boolean {
  if (!user) return false;
  if (user.emailVerified) return true;
  return Boolean(user.providerData?.some((p) => p?.providerId === "google.com"));
}

export async function sendVerificationLink(
  user: User,
  actionCodeSettings: ActionCodeSettings = buildEmailActionCodeSettings("/?authAction=verified")
): Promise<void> {
  try {
    await sendEmailVerification(user, actionCodeSettings);
  } catch (err: any) {
    if (isContinueUrlRejectedError(err)) {
      await sendEmailVerification(user);
      return;
    }
    throw err;
  }
}

export async function sendEmailChangeLink(
  user: User,
  newEmail: string,
  actionCodeSettings: ActionCodeSettings = buildEmailActionCodeSettings("/?authAction=emailChanged")
): Promise<void> {
  try {
    await verifyBeforeUpdateEmail(user, newEmail, actionCodeSettings);
  } catch (err: any) {
    if (isContinueUrlRejectedError(err)) {
      await verifyBeforeUpdateEmail(user, newEmail);
      return;
    }
    throw err;
  }
}

export async function sendPasswordResetLink(
  authInstance: Auth,
  email: string,
  actionCodeSettings: ActionCodeSettings = buildEmailActionCodeSettings("/?authAction=passwordReset")
): Promise<void> {
  try {
    await sendPasswordResetEmail(authInstance, email, actionCodeSettings);
  } catch (err: any) {
    if (isContinueUrlRejectedError(err)) {
      await sendPasswordResetEmail(authInstance, email);
      return;
    }
    throw err;
  }
}
