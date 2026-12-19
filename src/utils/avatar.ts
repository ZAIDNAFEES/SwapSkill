export function getOptimizedImageUrl(
  url: string | null | undefined,
  type: "thumbnail" | "standard" | "raw" = "standard"
): string {
  if (!url) return "";

  if (url.includes("res.cloudinary.com")) {
    const uploadIndex = url.indexOf("/upload/");
    if (uploadIndex !== -1) {
      const part1 = url.substring(0, uploadIndex + 8);
      let part2 = url.substring(uploadIndex + 8);

      const firstSlash = part2.indexOf("/");
      if (firstSlash !== -1) {
        const firstSegment = part2.substring(0, firstSlash);
        if (
          !/^v\d+$/.test(firstSegment) &&
          (firstSegment.includes("f_auto") ||
            firstSegment.includes("q_auto") ||
            firstSegment.includes("w_") ||
            firstSegment.includes("c_"))
        ) {
          part2 = part2.substring(firstSlash + 1);
        }
      }

      let transformation = "f_auto,q_auto:good";
      if (type === "thumbnail") {
        transformation += ",w_200,h_200,c_fill,g_face";
      } else if (type === "standard") {
        transformation += ",w_1080,c_limit";
      }
      return `${part1}${transformation}/${part2}`;
    }
  }
  return url;
}

export const AVATAR_FIELD_KEYS = [
  "profilePhotoUrl",
  "photoUrl",
  "profileImage",
  "profileImageUrl",
  "profilePhoto",
  "profilePic",
  "avatar_url",
  "avatarUrl",
  "avatarURL",
  "avatar",
  "photo",
  "photoURL",
] as const;

export const SNAPSHOT_PHOTO_KEYS = [
  "userPhoto",
  "authorPhoto",
  "partnerPhoto",
  "otherUserPhoto",
  "creatorPhoto",
  "opponentPhoto",
  "teacherPhoto",
  "teacherPhotoUrl",
  "learnerPhoto",
  "learnerPhotoUrl",
  "senderPhoto",
  "callerPhoto",
  "fromUserPhoto",
  "judgePhoto",
] as const;

const EMAIL_LIKE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmailLike(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return EMAIL_LIKE_RE.test(trimmed);
}

export function isValidAvatarUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower === "null" ||
    lower === "undefined" ||
    lower === "nan" ||
    lower === "[object object]" ||
    lower.startsWith("data:image/svg") ||
    isEmailLike(trimmed)
  ) {
    return false;
  }
  return (
    lower.startsWith("https://") ||
    lower.startsWith("http://") ||
    lower.startsWith("data:image/") ||
    lower.startsWith("blob:") ||
    trimmed.startsWith("/")
  );
}

/**
 * Extracts a clean, non-email display name from a user-like object or string.
 * Never returns an email address.
 */
export function resolveCleanDisplayName(
  source?: Record<string, any> | string | null,
  fallbackName?: string | null
): string {
  const candidates: unknown[] = [];

  if (typeof source === "string") {
    candidates.push(source);
  } else if (source && typeof source === "object") {
    candidates.push(
      source.fullName,
      source.displayName,
      source.name,
      source.userName,
      source.senderName,
      source.callerName,
      source.authorName,
      source.partnerName,
      source.otherUserName,
      source.creatorName,
      source.opponentName,
      source.teacherName,
      source.learnerName,
      source.username,
      source.handle
    );
  }

  if (fallbackName) {
    candidates.push(fallbackName);
  }

  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (isEmailLike(trimmed)) continue;
    const strippedAt = trimmed.replace(/^@+/, "").trim();
    if (!strippedAt || isEmailLike(strippedAt)) continue;
    return strippedAt;
  }

  return "";
}

/**
 * Extracts a single clean uppercase initial from a user's real name or username.
 * Strictly ignores email strings and generic placeholders ("Member", "User", "SwapSkill Member", "Partner", etc.).
 */
const GENERIC_PLACEHOLDER_NAMES = new Set([
  "user",
  "member",
  "participant",
  "partner",
  "swap partner",
  "swapskill member",
  "swapskill user",
  "community member",
  "player",
  "you",
]);

export function getAvatarInitial(
  name?: string | null,
  username?: string | null
): string {
  const tryExtract = (raw: unknown): string => {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed || isEmailLike(trimmed)) return "";
    const clean = trimmed.replace(/^@+/, "").trim();
    if (!clean || isEmailLike(clean)) return "";
    if (GENERIC_PLACEHOLDER_NAMES.has(clean.toLowerCase())) return "";
    const match = clean.match(/[A-Za-z0-9\p{L}]/u);
    return match ? match[0].toUpperCase() : "";
  };

  return tryExtract(name) || tryExtract(username) || "";
}

function readPhotoFromObject(
  obj: Record<string, any> | null | undefined,
  keys: readonly string[]
): string {
  if (!obj || typeof obj !== "object") return "";
  if (obj.photoRemoved === true) {
    const customStillPresent =
      isValidAvatarUrl(obj.profilePhotoUrl) || isValidAvatarUrl(obj.photoUrl);
    if (!customStillPresent) return "";
  }
  for (const key of keys) {
    const val = obj[key];
    if (isValidAvatarUrl(val)) return val.trim();
  }
  return "";
}

export interface ResolveAvatarOptions {
  liveProfile?: Record<string, any> | null;
  explicitSrc?: string | null;
  fallbackUser?: { photoURL?: string | null; photoUrl?: string | null } | null;
}

/**
 * Resolves the best valid avatar image URL across all legacy and modern SwapSkill Firestore fields.
 * Priority:
 * 1. Live cached/authoritative user profile (unless photoRemoved === true)
 * 2. Explicit src passed by caller
 * 3. Direct profile fields on `source` (`profilePhotoUrl`, `photoUrl`, `profileImage`, `avatarUrl`, `photoURL`, ...)
 * 4. Snapshot photo fields on `source` (`senderPhoto`, `creatorPhoto`, `partnerPhoto`, ...)
 * 5. Firebase Auth fallbackUser
 * Returns "" if no valid uploaded/auth photo exists (never returns DEFAULT_AVATAR SVG).
 */
export function resolveUserAvatarUrl(
  source?: Record<string, any> | null,
  options: ResolveAvatarOptions = {}
): string {
  const { liveProfile, explicitSrc, fallbackUser } = options;

  if (liveProfile) {
    if (liveProfile.photoRemoved === true) {
      return "";
    }
    const livePhoto = readPhotoFromObject(liveProfile, [
      ...AVATAR_FIELD_KEYS,
      ...SNAPSHOT_PHOTO_KEYS,
    ]);
    if (livePhoto) return livePhoto;
  }

  if (source?.photoRemoved === true) {
    const customStillPresent =
      isValidAvatarUrl(source.profilePhotoUrl) || isValidAvatarUrl(source.photoUrl);
    if (!customStillPresent) return "";
  }

  if (isValidAvatarUrl(explicitSrc)) {
    return explicitSrc.trim();
  }

  if (source && typeof source === "object") {
    const primaryPhoto = readPhotoFromObject(source, AVATAR_FIELD_KEYS);
    if (primaryPhoto) return primaryPhoto;

    const snapshotPhoto = readPhotoFromObject(source, SNAPSHOT_PHOTO_KEYS);
    if (snapshotPhoto) return snapshotPhoto;
  }

  if (fallbackUser) {
    if (isValidAvatarUrl(fallbackUser.photoUrl)) return fallbackUser.photoUrl.trim();
    if (isValidAvatarUrl(fallbackUser.photoURL)) return fallbackUser.photoURL.trim();
  }

  return "";
}
