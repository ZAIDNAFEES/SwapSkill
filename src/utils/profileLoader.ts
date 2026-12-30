import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  where,
  type Firestore,
  type Query,
} from "firebase/firestore";
import { db, legacyDefaultDb } from "../firebase";
import { DEFAULT_AVATAR, type UserProfile } from "../types";
import { isValidAvatarUrl } from "./avatar";

export interface ProfileDiagnosticPayload {
  stage: string;
  uid?: string;
  projectId?: string;
  databaseId?: string;
  collectionName?: string;
  docIds?: string[];
  fieldKeys?: string[];
  status?: string;
  errorCode?: string;
  errorMessage?: string;
}

const isDevEnv = (): boolean => {
  try {
    return Boolean(typeof import.meta !== "undefined" && (import.meta as any).env?.DEV);
  } catch {
    return false;
  }
};

export function getFirestoreDbMeta(targetDb?: Firestore | null): {
  projectId: string;
  databaseId: string;
} {
  if (!targetDb) {
    return { projectId: "unknown", databaseId: "unknown" };
  }
  const appOpts = (targetDb as any)?.app?.options || {};
  const dbIdObj = (targetDb as any)?._databaseId || {};
  return {
    projectId: String(appOpts.projectId || dbIdObj.projectId || "unknown"),
    databaseId: String(dbIdObj.database || "(default)"),
  };
}

/**
 * Development-only structural diagnostic logger.
 * Strictly omits emails, tokens, passwords, IP addresses, or private user content.
 */
export function logProfileDiagnostic(payload: ProfileDiagnosticPayload): void {
  if (!isDevEnv()) return;
  console.debug("[ProfileDiagnostic]", {
    stage: payload.stage,
    uid: payload.uid || undefined,
    projectId: payload.projectId,
    databaseId: payload.databaseId,
    collection: payload.collectionName || "users",
    docIds: payload.docIds,
    fieldKeys: payload.fieldKeys,
    status: payload.status,
    errorCode: payload.errorCode,
    errorMessage: payload.errorMessage,
  });
}

function cleanStr(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function cleanPhotoUrl(value: unknown): string {
  const s = cleanStr(value);
  if (!s || s === DEFAULT_AVATAR || !isValidAvatarUrl(s)) return "";
  return s;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function normalizeStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of value) {
      let text = "";
      if (typeof item === "string") {
        text = item.trim();
      } else if (item && typeof item === "object") {
        text = cleanStr((item as any).name || (item as any).skill || (item as any).label);
      }
      if (text && !seen.has(text)) {
        seen.add(text);
        out.push(text);
      }
    }
    return out;
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeUidList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return Array.from(
    new Set(
      value
        .map((v) => (typeof v === "string" ? v.trim() : ""))
        .filter(Boolean)
    )
  );
}

export function normalizeUserProfile(rawData: any, docId: string): UserProfile {
  const safe = rawData && typeof rawData === "object" ? rawData : {};
  const uid = cleanStr(safe.uid) || cleanStr(safe.userId) || cleanStr(docId);

  const fullName =
    cleanStr(safe.fullName) ||
    cleanStr(safe.displayName) ||
    cleanStr(safe.name) ||
    "";

  const rawUsername =
    cleanStr(safe.username) ||
    cleanStr(safe.handle) ||
    cleanStr(safe.userName) ||
    "";
  const username = rawUsername.replace(/^@+/, "").trim();

  const photoRemoved = safe.photoRemoved === true;
  const coverRemoved = safe.coverRemoved === true;

  const explicitProfilePhoto = photoRemoved ? "" : cleanPhotoUrl(safe.profilePhotoUrl);
  const resolvedPhoto = photoRemoved
    ? ""
    : explicitProfilePhoto ||
      cleanPhotoUrl(safe.photoUrl) ||
      cleanPhotoUrl(safe.profileImage) ||
      cleanPhotoUrl(safe.profileImageUrl) ||
      cleanPhotoUrl(safe.profilePhoto) ||
      cleanPhotoUrl(safe.profilePic) ||
      cleanPhotoUrl(safe.avatar_url) ||
      cleanPhotoUrl(safe.avatarUrl) ||
      cleanPhotoUrl(safe.avatarURL) ||
      cleanPhotoUrl(safe.avatar) ||
      cleanPhotoUrl(safe.photo) ||
      cleanPhotoUrl(safe.photoURL);

  const resolvedCover = coverRemoved
    ? ""
    : cleanStr(safe.coverPhotoUrl) ||
      cleanStr(safe.coverUrl) ||
      cleanStr(safe.bannerUrl) ||
      cleanStr(safe.cover);

  const bio = cleanStr(safe.bio) || cleanStr(safe.about) || "";
  const city = cleanStr(safe.city);
  const country = cleanStr(safe.country);
  const countryCode = cleanStr(safe.countryCode);
  const availability = cleanStr(safe.availability);
  const timezone = cleanStr(safe.timezone);

  const skillsToTeach = normalizeStringList(
    safe.skillsToTeach ?? safe.teachSkills ?? safe.teachingSkills
  );
  const skillsToLearn = normalizeStringList(
    safe.skillsToLearn ?? safe.learnSkills ?? safe.learningSkills
  );
  const languages = normalizeStringList(safe.languages);

  const followers = normalizeUidList(safe.followers);
  const following = normalizeUidList(safe.following);
  const followingList = normalizeUidList(safe.followingList) ?? following;

  const followersCount = Math.max(
    0,
    toFiniteNumber(safe.followersCount) ?? (followers ? followers.length : 0)
  );
  const followingCount = Math.max(
    0,
    toFiniteNumber(safe.followingCount) ??
      (followingList ? followingList.length : following ? following.length : 0)
  );
  const swapsTotal = Math.max(
    0,
    toFiniteNumber(safe.sessionsCount) ?? 0,
    toFiniteNumber(safe.swapsCompleted) ?? 0,
    toFiniteNumber(safe.swapsCount) ?? 0
  );
  const points = Math.max(0, toFiniteNumber(safe.points) ?? 0);
  const rating = Math.max(0, toFiniteNumber(safe.rating) ?? 0);
  const reviewCount = Math.max(0, toFiniteNumber(safe.reviewCount) ?? 0);

  const verified = Boolean(
    safe.verified === true ||
      safe.verified === "true" ||
      safe.verificationStatus === "approved"
  );

  const normalized: any = {
    ...safe,
    uid,
    email: cleanStr(safe.email),
    fullName,
    username,
    country,
    countryCode,
    city,
    languages,
    skillsToTeach,
    skillsToLearn,
    bio,
    availability,
    timezone,
    photoUrl: resolvedPhoto,
    followersCount,
    followingCount,
    points,
    sessionsCount: swapsTotal,
    swapsCompleted: swapsTotal,
    rating,
    reviewCount,
    verified,
    ageConfirmed18Plus: safe.ageConfirmed18Plus === true,
    ...(safe.ageConfirmedAt !== undefined ? { ageConfirmedAt: safe.ageConfirmedAt } : {}),
  };

  if (resolvedPhoto) {
    normalized.profilePhotoUrl = explicitProfilePhoto || resolvedPhoto;
    if (cleanPhotoUrl(safe.photoURL)) {
      normalized.photoURL = cleanPhotoUrl(safe.photoURL);
    }
    normalized.photoRemoved = false;
  } else {
    delete normalized.profilePhotoUrl;
    delete normalized.photoURL;
    delete normalized.profileImage;
    delete normalized.profileImageUrl;
    delete normalized.profilePhoto;
    delete normalized.profilePic;
    delete normalized.avatar_url;
    delete normalized.avatarUrl;
    delete normalized.avatarURL;
    delete normalized.avatar;
    delete normalized.photo;
    if (photoRemoved) {
      normalized.photoRemoved = true;
    }
  }

  if (resolvedCover) {
    normalized.coverUrl = resolvedCover;
    normalized.coverPhotoUrl = resolvedCover;
    normalized.coverRemoved = false;
  } else {
    delete normalized.coverUrl;
    delete normalized.coverPhotoUrl;
    delete normalized.bannerUrl;
    delete normalized.cover;
    if (coverRemoved) {
      normalized.coverRemoved = true;
    }
  }

  if (followers) normalized.followers = followers;
  if (following) normalized.following = following;
  if (followingList) normalized.followingList = followingList;

  return normalized as UserProfile;
}

export function isActiveUserProfile(profile: any): boolean {
  if (!profile || typeof profile !== "object") return false;
  const accountStatus = String(profile.accountStatus || "").toLowerCase();
  return !(
    profile.isDeleted ||
    profile.deleted ||
    profile.status === "deleted" ||
    accountStatus === "deleted" ||
    accountStatus === "deactivated" ||
    profile.inTrash ||
    profile.isDeactivated
  );
}

/**
 * Returns true if the document carries real user profile fields rather than
 * being an auxiliary stub (e.g., push tokens / lastLogin only).
 */
export function hasSubstantiveProfileIdentity(profile: any): boolean {
  if (!isActiveUserProfile(profile)) return false;
  const fullName = cleanStr(profile.fullName || profile.displayName || profile.name);
  const username = cleanStr(profile.username || profile.handle || profile.userName).replace(/^@+/, "");
  const bio = cleanStr(profile.bio || profile.about);
  const city = cleanStr(profile.city);
  const country = cleanStr(profile.country);
  const photo = cleanPhotoUrl(
    profile.profilePhotoUrl ||
      profile.photoUrl ||
      profile.profileImage ||
      profile.profileImageUrl ||
      profile.profilePhoto ||
      profile.profilePic ||
      profile.avatar_url ||
      profile.avatarUrl ||
      profile.avatarURL ||
      profile.avatar ||
      profile.photo ||
      profile.photoURL
  );
  const hasSkills =
    (Array.isArray(profile.skillsToTeach) && profile.skillsToTeach.length > 0) ||
    (Array.isArray(profile.skillsToLearn) && profile.skillsToLearn.length > 0);

  return Boolean(fullName || username || bio || city || country || photo || hasSkills);
}

/**
 * Returns true when a profile is rich enough to satisfy direct lookup
 * without needing an extra cross-DB read from the legacy "(default)" database.
 */
function isCompletePrimaryProfile(profile: any): boolean {
  if (!hasSubstantiveProfileIdentity(profile)) return false;
  const fullName = cleanStr(profile.fullName);
  const username = cleanStr(profile.username);
  const hasSkills =
    (Array.isArray(profile.skillsToTeach) && profile.skillsToTeach.length > 0) ||
    (Array.isArray(profile.skillsToLearn) && profile.skillsToLearn.length > 0);
  return Boolean(fullName && username && hasSkills);
}

/**
 * Returns true for active profiles that have at least a name or username so
 * Discover / Search never renders empty "U" / "@" stub cards.
 */
export function isDisplayableUserProfile(profile: any): boolean {
  if (!isActiveUserProfile(profile)) return false;
  const fullName = cleanStr(profile.fullName || profile.displayName || profile.name);
  const username = cleanStr(profile.username || profile.handle || profile.userName).replace(/^@+/, "");
  return Boolean(fullName || username);
}

function pickNonEmptyStr(...values: unknown[]): string {
  for (const v of values) {
    const s = cleanStr(v);
    if (s) return s;
  }
  return "";
}

function pickNonEmptyPhoto(...values: unknown[]): string {
  for (const v of values) {
    const s = cleanPhotoUrl(v);
    if (s) return s;
  }
  return "";
}

function pickNonEmptyArray(primary?: unknown, legacy?: unknown): string[] {
  const p = Array.isArray(primary) ? primary.filter(Boolean) : [];
  if (p.length > 0) return p as string[];
  const l = Array.isArray(legacy) ? legacy.filter(Boolean) : [];
  return l as string[];
}

function mergeRecord(primary: unknown, legacy: unknown): Record<string, any> | undefined {
  const p = primary && typeof primary === "object" && !Array.isArray(primary) ? (primary as Record<string, any>) : {};
  const l = legacy && typeof legacy === "object" && !Array.isArray(legacy) ? (legacy as Record<string, any>) : {};
  const merged = { ...l, ...p };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * Non-destructively merges a primary named-DB profile with a legacy "(default)"-DB profile
 * so auxiliary stubs (e.g. fcmTokens/lastLogin in primary DB) never blank out real profile data.
 */
export function mergeUserProfiles(
  primary?: UserProfile | null,
  legacy?: UserProfile | null
): UserProfile {
  if (!primary && !legacy) {
    return normalizeUserProfile({}, "");
  }
  if (!primary) return normalizeUserProfile(legacy, legacy?.uid || "");
  if (!legacy) return normalizeUserProfile(primary, primary?.uid || "");

  const p = normalizeUserProfile(primary, primary.uid || legacy.uid || "");
  const l = normalizeUserProfile(legacy, legacy.uid || primary.uid || "");

  const isPhotoExplicitlyRemoved =
    p.photoRemoved === true && !cleanPhotoUrl(p.profilePhotoUrl || p.photoUrl || p.photoURL);
  const isCoverExplicitlyRemoved =
    p.coverRemoved === true && !cleanStr(p.coverPhotoUrl || p.coverUrl);

  const mergedPhoto = isPhotoExplicitlyRemoved
    ? ""
    : pickNonEmptyPhoto(
        p.profilePhotoUrl,
        p.photoUrl,
        p.photoURL,
        l.profilePhotoUrl,
        l.photoUrl,
        l.photoURL
      );
  const mergedCover = isCoverExplicitlyRemoved
    ? ""
    : pickNonEmptyStr(
        p.coverPhotoUrl,
        p.coverUrl,
        l.coverPhotoUrl,
        l.coverUrl
      );

  const followersCount = Math.max(p.followersCount || 0, l.followersCount || 0);
  const followingList = pickNonEmptyArray(p.followingList, l.followingList);
  const followingCount = Math.max(
    p.followingCount || 0,
    l.followingCount || 0,
    followingList.length
  );
  const sessionsCount = Math.max(
    p.sessionsCount || 0,
    (p as any).swapsCompleted || 0,
    l.sessionsCount || 0,
    (l as any).swapsCompleted || 0
  );
  const reviewCount = Math.max(p.reviewCount || 0, l.reviewCount || 0);
  const rating =
    (p.reviewCount || 0) > 0 && (p.rating || 0) > 0
      ? p.rating
      : (l.reviewCount || 0) > 0 && (l.rating || 0) > 0
      ? l.rating
      : Math.max(p.rating || 0, l.rating || 0);

  const verified = Boolean(p.verified || l.verified);

  const merged: any = {
    ...l,
    ...p,
    uid: p.uid || l.uid,
    email: pickNonEmptyStr(p.email, l.email),
    fullName: pickNonEmptyStr(p.fullName, l.fullName),
    username: pickNonEmptyStr(p.username, l.username),
    country: pickNonEmptyStr(p.country, l.country),
    countryCode: pickNonEmptyStr(p.countryCode, l.countryCode),
    city: pickNonEmptyStr(p.city, l.city),
    bio: pickNonEmptyStr(p.bio, l.bio),
    availability: pickNonEmptyStr(p.availability, l.availability),
    timezone: pickNonEmptyStr(p.timezone, l.timezone),
    instagram: pickNonEmptyStr(p.instagram, l.instagram) || undefined,
    linkedin: pickNonEmptyStr(p.linkedin, l.linkedin) || undefined,
    github: pickNonEmptyStr(p.github, l.github) || undefined,
    portfolio: pickNonEmptyStr(p.portfolio, l.portfolio) || undefined,
    website: pickNonEmptyStr(p.website, l.website) || undefined,
    photoUrl: mergedPhoto,
    languages: pickNonEmptyArray(p.languages, l.languages),
    skillsToTeach: pickNonEmptyArray(p.skillsToTeach, l.skillsToTeach),
    skillsToLearn: pickNonEmptyArray(p.skillsToLearn, l.skillsToLearn),
    followingList,
    followers: pickNonEmptyArray(p.followers, l.followers),
    following: pickNonEmptyArray(p.following, l.following),
    blockedUsers: pickNonEmptyArray(p.blockedUsers, l.blockedUsers),
    followersCount,
    followingCount,
    points: Math.max(p.points || 0, l.points || 0),
    sessionsCount,
    swapsCompleted: sessionsCount,
    rating,
    reviewCount,
    verified,
    verificationStatus:
      p.verified || p.verificationStatus === "approved"
        ? p.verificationStatus
        : l.verificationStatus || p.verificationStatus,
    verificationTier: p.verified ? p.verificationTier || l.verificationTier : l.verificationTier || p.verificationTier,
    verificationBadgeLabel: p.verified
      ? p.verificationBadgeLabel || l.verificationBadgeLabel
      : l.verificationBadgeLabel || p.verificationBadgeLabel,
    verifiedAt: p.verifiedAt || l.verifiedAt,
    verifiedBy: p.verifiedBy || l.verifiedBy,
    createdAt: p.createdAt || l.createdAt,
    skillProficiencies: mergeRecord(p.skillProficiencies, l.skillProficiencies),
    learnSkillLevels: mergeRecord(p.learnSkillLevels, l.learnSkillLevels),
    notificationSettings: mergeRecord(p.notificationSettings, l.notificationSettings),
  };

  if (mergedPhoto) {
    merged.profilePhotoUrl = mergedPhoto;
    merged.photoUrl = mergedPhoto;
    merged.photoRemoved = false;
  } else {
    delete merged.profilePhotoUrl;
    delete merged.photoURL;
    delete merged.profileImage;
    delete merged.profileImageUrl;
    delete merged.profilePhoto;
    delete merged.profilePic;
    delete merged.avatar_url;
    delete merged.avatarUrl;
    delete merged.avatarURL;
    delete merged.avatar;
    delete merged.photo;
    if (isPhotoExplicitlyRemoved) {
      merged.photoRemoved = true;
    }
  }

  if (mergedCover) {
    merged.coverUrl = mergedCover;
    merged.coverPhotoUrl = mergedCover;
    merged.coverRemoved = false;
  } else {
    delete merged.coverUrl;
    delete merged.coverPhotoUrl;
    delete merged.bannerUrl;
    delete merged.cover;
    if (isCoverExplicitlyRemoved) {
      merged.coverRemoved = true;
    }
  }

  return merged as UserProfile;
}

export function getCandidateFirestoreDbs(): Firestore[] {
  const dbs: Firestore[] = [db];
  if (legacyDefaultDb && legacyDefaultDb !== db) {
    dbs.push(legacyDefaultDb);
  }
  return dbs;
}

export async function getUserDocWithLegacyFallback(uid: string): Promise<{
  data: UserProfile;
  sourceDb: Firestore;
  isLegacy: boolean;
} | null> {
  if (!uid) return null;

  const primaryMeta = getFirestoreDbMeta(db);
  let primaryError: any = null;
  let primaryProfile: UserProfile | null = null;

  try {
    const snap = await getDoc(doc(db, "users", uid));
    if (snap.exists()) {
      const raw = snap.data();
      primaryProfile = normalizeUserProfile(raw, snap.id);
      logProfileDiagnostic({
        stage: "getUserDoc:primary",
        uid,
        projectId: primaryMeta.projectId,
        databaseId: primaryMeta.databaseId,
        docIds: [snap.id],
        fieldKeys: raw ? Object.keys(raw) : [],
        status: isCompletePrimaryProfile(primaryProfile)
          ? "complete"
          : hasSubstantiveProfileIdentity(primaryProfile)
          ? "partial"
          : "stub_without_profile_identity",
      });

      if (isCompletePrimaryProfile(primaryProfile)) {
        return {
          data: primaryProfile,
          sourceDb: db,
          isLegacy: false,
        };
      }
    } else {
      logProfileDiagnostic({
        stage: "getUserDoc:primary",
        uid,
        projectId: primaryMeta.projectId,
        databaseId: primaryMeta.databaseId,
        status: "not_found",
      });
    }
  } catch (err: any) {
    primaryError = err;
    logProfileDiagnostic({
      stage: "getUserDoc:primary",
      uid,
      projectId: primaryMeta.projectId,
      databaseId: primaryMeta.databaseId,
      status: "error",
      errorCode: err?.code,
      errorMessage: err?.message,
    });
  }

  if (legacyDefaultDb && legacyDefaultDb !== db) {
    const legacyMeta = getFirestoreDbMeta(legacyDefaultDb);
    try {
      const legacySnap = await getDoc(doc(legacyDefaultDb, "users", uid));
      if (legacySnap.exists()) {
        const rawLegacy = legacySnap.data();
        const legacyProfile = normalizeUserProfile(rawLegacy, legacySnap.id);
        logProfileDiagnostic({
          stage: "getUserDoc:legacy",
          uid,
          projectId: legacyMeta.projectId,
          databaseId: legacyMeta.databaseId,
          docIds: [legacySnap.id],
          fieldKeys: rawLegacy ? Object.keys(rawLegacy) : [],
          status: hasSubstantiveProfileIdentity(legacyProfile) ? "found" : "stub",
        });

        const merged = mergeUserProfiles(primaryProfile, legacyProfile);
        return {
          data: merged,
          sourceDb: legacyDefaultDb,
          isLegacy: true,
        };
      } else {
        logProfileDiagnostic({
          stage: "getUserDoc:legacy",
          uid,
          projectId: legacyMeta.projectId,
          databaseId: legacyMeta.databaseId,
          status: "not_found",
        });
      }
    } catch (legacyErr: any) {
      logProfileDiagnostic({
        stage: "getUserDoc:legacy",
        uid,
        projectId: legacyMeta.projectId,
        databaseId: legacyMeta.databaseId,
        status: "error",
        errorCode: legacyErr?.code,
        errorMessage: legacyErr?.message,
      });
      if (primaryProfile && hasSubstantiveProfileIdentity(primaryProfile)) {
        return {
          data: primaryProfile,
          sourceDb: db,
          isLegacy: false,
        };
      }
      if (primaryError) throw primaryError;
      throw legacyErr;
    }
  }

  if (primaryProfile && hasSubstantiveProfileIdentity(primaryProfile)) {
    return {
      data: primaryProfile,
      sourceDb: db,
      isLegacy: false,
    };
  }

  if (primaryError) {
    throw primaryError;
  }

  // If primary had only an auxiliary stub and legacy didn't exist, still avoid silently
  // returning an empty non-substantive stub as a real profile unless caller expects null.
  return null;
}

export async function findUserByFieldWithLegacy(
  field: string,
  value: string
): Promise<{
  data: UserProfile;
  docId: string;
  sourceDb: Firestore;
  isLegacy: boolean;
} | null> {
  if (!field || !value) return null;

  let primaryError: any = null;
  let primaryResult: { data: UserProfile; docId: string } | null = null;

  try {
    const q = query(collection(db, "users"), where(field, "==", value), limit(1));
    const snap = await getDocs(q);
    if (!snap.empty) {
      const found = snap.docs[0];
      const normalized = normalizeUserProfile(found.data(), found.id);
      primaryResult = { data: normalized, docId: found.id };
      if (isCompletePrimaryProfile(normalized)) {
        return {
          data: normalized,
          docId: found.id,
          sourceDb: db,
          isLegacy: false,
        };
      }
    }
  } catch (err) {
    primaryError = err;
  }

  if (legacyDefaultDb && legacyDefaultDb !== db) {
    try {
      const qLegacy = query(collection(legacyDefaultDb, "users"), where(field, "==", value), limit(1));
      const legacySnap = await getDocs(qLegacy);
      if (!legacySnap.empty) {
        const found = legacySnap.docs[0];
        const legacyNormalized = normalizeUserProfile(found.data(), found.id);
        const merged = mergeUserProfiles(primaryResult?.data, legacyNormalized);
        return {
          data: merged,
          docId: primaryResult?.docId || found.id,
          sourceDb: legacyDefaultDb,
          isLegacy: true,
        };
      }
    } catch (legacyErr) {
      if (primaryResult && hasSubstantiveProfileIdentity(primaryResult.data)) {
        return {
          data: primaryResult.data,
          docId: primaryResult.docId,
          sourceDb: db,
          isLegacy: false,
        };
      }
      if (primaryError) throw primaryError;
      throw legacyErr;
    }
  }

  if (primaryResult && hasSubstantiveProfileIdentity(primaryResult.data)) {
    return {
      data: primaryResult.data,
      docId: primaryResult.docId,
      sourceDb: db,
      isLegacy: false,
    };
  }

  if (primaryError) {
    throw primaryError;
  }
  return null;
}

export async function queryUsersMergedWithLegacy(
  buildQuery: (targetDb: Firestore) => Query
): Promise<{
  users: UserProfile[];
  primaryDocs: any[];
  legacyDocs: any[];
}> {
  const candidates = getCandidateFirestoreDbs();
  const settled = await Promise.allSettled(
    candidates.map((targetDb) => getDocs(buildQuery(targetDb)))
  );

  const primaryRes = settled[0];
  const legacyRes = settled.length > 1 ? settled[1] : null;

  const primaryOk = primaryRes.status === "fulfilled";
  const legacyOk = legacyRes ? legacyRes.status === "fulfilled" : false;

  if (!primaryOk && !legacyOk) {
    const err: any =
      primaryRes.status === "rejected"
        ? primaryRes.reason
        : legacyRes && legacyRes.status === "rejected"
        ? legacyRes.reason
        : new Error("Failed to query users");
    logProfileDiagnostic({
      stage: "queryUsersMergedWithLegacy",
      status: "error",
      errorCode: err?.code,
      errorMessage: err?.message,
    });
    throw err;
  }

  const mergedMap = new Map<string, UserProfile>();
  const primaryDocs = primaryOk ? primaryRes.value.docs : [];
  const legacyDocs = legacyOk && legacyRes?.status === "fulfilled" ? legacyRes.value.docs : [];
  const legacySeenIds = new Set<string>();

  for (const docSnap of primaryDocs) {
    const normalized = normalizeUserProfile(docSnap.data(), docSnap.id);
    if (isActiveUserProfile(normalized)) {
      mergedMap.set(normalized.uid, normalized);
    }
  }

  for (const docSnap of legacyDocs) {
    const normalized = normalizeUserProfile(docSnap.data(), docSnap.id);
    legacySeenIds.add(normalized.uid);
    if (!isActiveUserProfile(normalized)) continue;
    const existing = mergedMap.get(normalized.uid);
    mergedMap.set(normalized.uid, existing ? mergeUserProfiles(existing, normalized) : normalized);
  }

  // Hydrate any stub docs returned from primary DB whose full profile lives in legacy "(default)" DB
  // (e.g. due to push-token stubs in primary DB and differing doc ordering under limit(12)).
  if (legacyDefaultDb && legacyDefaultDb !== db) {
    const stubUids = Array.from(mergedMap.values())
      .filter((u) => !isDisplayableUserProfile(u) && !legacySeenIds.has(u.uid))
      .map((u) => u.uid)
      .slice(0, 12);

    if (stubUids.length > 0) {
      const legacyHydrations = await Promise.allSettled(
        stubUids.map((uid) => getDoc(doc(legacyDefaultDb!, "users", uid)))
      );
      legacyHydrations.forEach((res) => {
        if (res.status !== "fulfilled" || !res.value.exists()) return;
        const legacyProfile = normalizeUserProfile(res.value.data(), res.value.id);
        if (!isActiveUserProfile(legacyProfile)) return;
        const existing = mergedMap.get(legacyProfile.uid);
        mergedMap.set(
          legacyProfile.uid,
          existing ? mergeUserProfiles(existing, legacyProfile) : legacyProfile
        );
      });
    }
  }

  const displayableUsers = Array.from(mergedMap.values()).filter(
    (u) => isActiveUserProfile(u) && isDisplayableUserProfile(u)
  );

  const primaryMeta = getFirestoreDbMeta(db);
  logProfileDiagnostic({
    stage: "queryUsersMergedWithLegacy",
    projectId: primaryMeta.projectId,
    databaseId: primaryMeta.databaseId,
    docIds: displayableUsers.slice(0, 5).map((u) => u.uid),
    fieldKeys: displayableUsers[0] ? Object.keys(displayableUsers[0]).slice(0, 15) : [],
    status: `primary=${primaryDocs.length},legacy=${legacyDocs.length},mergedDisplayable=${displayableUsers.length}`,
  });

  return {
    users: displayableUsers,
    primaryDocs,
    legacyDocs,
  };
}

