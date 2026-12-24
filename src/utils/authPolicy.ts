import type { User } from "firebase/auth";

export interface PasswordRequirementCheck {
  id: "minLength" | "uppercase" | "lowercase" | "number" | "special" | "noSpaces";
  label: string;
  met: boolean;
}

export interface PasswordStrengthResult {
  score: 0 | 1 | 2 | 3 | 4;
  label: "Too short" | "Weak" | "Fair" | "Good" | "Strong";
  isAcceptable: boolean;
  requirements: PasswordRequirementCheck[];
  error?: string;
}

export interface UsernameValidationResult {
  valid: boolean;
  normalized: string;
  error?: string;
}

const RESERVED_USERNAMES = new Set([
  "admin",
  "administrator",
  "support",
  "help",
  "swapskill",
  "official",
  "system",
  "root",
  "moderator",
  "mod",
  "staff",
  "legal",
  "privacy",
  "terms",
  "cookies",
  "safety",
  "data-deletion",
  "intellectual-property",
  "api",
  "auth",
  "login",
  "signup",
  "null",
  "undefined",
]);

export function getPendingGoogleUsernameStorageKey(uid: string): string {
  return `swap_pending_google_username_${uid}`;
}

export function normalizeUsername(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/^@+/, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

export function validateUsernameFormat(raw: string): UsernameValidationResult {
  const normalized = normalizeUsername(raw);
  if (!normalized) {
    return { valid: false, normalized, error: "Please choose a username." };
  }
  if (normalized.length < 3) {
    return {
      valid: false,
      normalized,
      error: "Username must be at least 3 characters.",
    };
  }
  if (normalized.length > 30) {
    return {
      valid: false,
      normalized,
      error: "Username cannot exceed 30 characters.",
    };
  }
  if (!/^[a-z0-9][a-z0-9_.]*[a-z0-9]$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error:
        "Use only lowercase letters, numbers, underscores, or dots (start and end with a letter or number).",
    };
  }
  if (/(\.\.|__|\._|_\.)/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: "Username cannot contain consecutive dots or underscores.",
    };
  }
  if (RESERVED_USERNAMES.has(normalized)) {
    return {
      valid: false,
      normalized,
      error: "This username is reserved. Please choose another.",
    };
  }
  return { valid: true, normalized };
}

export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  const value = String(password || "");
  const minLength = value.length >= 8;
  const uppercase = /[A-Z]/.test(value);
  const lowercase = /[a-z]/.test(value);
  const number = /[0-9]/.test(value);
  const special = /[^A-Za-z0-9\s]/.test(value);
  const noSpaces = !/\s/.test(value);

  const requirements: PasswordRequirementCheck[] = [
    { id: "minLength", label: "At least 8 characters", met: minLength },
    { id: "uppercase", label: "One uppercase letter (A-Z)", met: uppercase },
    { id: "lowercase", label: "One lowercase letter (a-z)", met: lowercase },
    { id: "number", label: "One number (0-9)", met: number },
    { id: "special", label: "One special character (!@#$...)", met: special },
    { id: "noSpaces", label: "No spaces", met: value.length > 0 && noSpaces },
  ];

  const varietyCount = [uppercase, lowercase, number, special].filter(Boolean).length;

  let score: 0 | 1 | 2 | 3 | 4 = 0;
  let label: PasswordStrengthResult["label"] = "Too short";

  if (!value) {
    score = 0;
    label = "Too short";
  } else if (value.length < 8) {
    score = 1;
    label = "Too short";
  } else if (varietyCount <= 1) {
    score = 1;
    label = "Weak";
  } else if (varietyCount === 2) {
    score = 2;
    label = "Fair";
  } else if (varietyCount === 3 || (varietyCount === 4 && value.length < 10)) {
    score = 3;
    label = "Good";
  } else {
    score = 4;
    label = "Strong";
  }

  const isAcceptable =
    minLength && noSpaces && uppercase && lowercase && (number || special);

  let error: string | undefined;
  if (!value) {
    error = "Please enter a password.";
  } else if (!noSpaces) {
    error = "Password cannot contain spaces.";
  } else if (!minLength) {
    error = "Password must be at least 8 characters long.";
  } else if (!uppercase || !lowercase) {
    error = "Include both uppercase and lowercase letters.";
  } else if (!number && !special) {
    error = "Include at least one number or special character.";
  }

  return {
    score,
    label,
    isAcceptable,
    requirements,
    error,
  };
}

export function hasGoogleProvider(
  user: Pick<User, "providerData"> | null | undefined
): boolean {
  if (!user || !Array.isArray(user.providerData)) return false;
  return user.providerData.some((p) => p?.providerId === "google.com");
}

export function hasPasswordProvider(
  user: Pick<User, "providerData"> | null | undefined
): boolean {
  if (!user || !Array.isArray(user.providerData)) return false;
  return user.providerData.some((p) => p?.providerId === "password");
}

/**
 * Enforces mandatory Google credential setup whenever a user signed in via Google OAuth
 * does not yet have a linked Email/Password credential on their Firebase Auth account.
 * Covers both new Google signups and legacy Google-only accounts without breaking existing data.
 */
export function needsGoogleCredentialSetup(
  user: Pick<User, "providerData"> | null | undefined
): boolean {
  if (!user) return false;
  return hasGoogleProvider(user) && !hasPasswordProvider(user);
}
