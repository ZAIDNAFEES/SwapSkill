import { 
  collection, 
  query, 
  where, 
  limit as firestoreLimit, 
  getDocs 
} from "firebase/firestore";
import { UserProfile } from "../types";
import {
  getCandidateFirestoreDbs,
  isActiveUserProfile,
  isDisplayableUserProfile,
  mergeUserProfiles,
  normalizeUserProfile,
} from "../utils/profileLoader";

export interface UserSearchOptions {
  currentUserId?: string;
  limitCount?: number;
}

/**
 * Normalizes search text for consistent, case-insensitive comparison
 */
export function normalizeSearchTerm(term: string): {
  raw: string;
  clean: string;
  capitalized: string;
} {
  const raw = (term || "").trim();
  const clean = raw.replace(/^@/, "").trim().toLowerCase();
  const capitalized = clean.length > 0 
    ? clean.charAt(0).toUpperCase() + clean.slice(1) 
    : "";

  return { raw, clean, capitalized };
}

/**
 * Deterministic, multi-strategy Firestore user search across primary and legacy databases.
 * Searches across username, full name, skills to teach, skills to learn, city, country, and languages.
 */
const SEARCH_CACHE_TTL_MS = 60 * 1000;
const FALLBACK_POOL_TTL_MS = 120 * 1000;
const searchResultsCache = new Map<string, { results: UserProfile[]; ts: number }>();
let cachedFallbackPool: UserProfile[] | null = null;
let lastFallbackPoolFetchAt = 0;

export async function searchUsers(
  searchTerm: string, 
  options: UserSearchOptions = {}
): Promise<UserProfile[]> {
  const { currentUserId, limitCount = 40 } = options;
  const { raw, clean, capitalized } = normalizeSearchTerm(searchTerm);

  if (!clean && !raw) {
    return [];
  }

  const cacheKey = `${clean}::${limitCount}`;
  const now = Date.now();
  const cachedEntry = searchResultsCache.get(cacheKey);
  if (cachedEntry && now - cachedEntry.ts < SEARCH_CACHE_TTL_MS) {
    return cachedEntry.results
      .filter((u) => !currentUserId || u.uid !== currentUserId)
      .slice(0, limitCount);
  }

  const candidateDbs = getCandidateFirestoreDbs();
  const resultMap = new Map<string, UserProfile>();

  const addDocToMap = (docSnap: any, isLegacy = false) => {
    if (!docSnap || !docSnap.exists()) return;
    const normalized = normalizeUserProfile(docSnap.data(), docSnap.id);
    if (!isActiveUserProfile(normalized)) return;
    const existing = resultMap.get(normalized.uid);
    resultMap.set(
      normalized.uid,
      existing
        ? mergeUserProfiles(isLegacy ? existing : normalized, isLegacy ? normalized : existing)
        : normalized
    );
  };

  try {
    // 1. Parallel targeted queries across primary + legacy DB for high-speed deterministic resolution
    const queryPromises: Array<Promise<{ isLegacy: boolean; snap: any }>> = [];

    for (let dbIdx = 0; dbIdx < candidateDbs.length; dbIdx++) {
      const targetDb = candidateDbs[dbIdx];
      const isLegacyDb = dbIdx > 0;
      const usersRef = collection(targetDb, "users");
      const wrap = (p: Promise<any>) => p.then((snap) => ({ isLegacy: isLegacyDb, snap }));

      // Query A: Exact username match (e.g. 'john' or 'johndoe')
      queryPromises.push(
        wrap(getDocs(query(usersRef, where("username", "==", clean), firestoreLimit(10))))
      );

      // Query B: Username prefix range (e.g. 'john' matches 'johnathan', 'johndoe')
      queryPromises.push(
        wrap(
          getDocs(
            query(
              usersRef, 
              where("username", ">=", clean), 
              where("username", "<=", clean + "\uf8ff"), 
              firestoreLimit(15)
            )
          )
        )
      );

      // Query C: Full name prefix matching (exact raw & capitalized)
      if (raw.length >= 2) {
        queryPromises.push(
          wrap(
            getDocs(
              query(
                usersRef, 
                where("fullName", ">=", raw), 
                where("fullName", "<=", raw + "\uf8ff"), 
                firestoreLimit(15)
              )
            )
          )
        );
        if (capitalized && capitalized !== raw) {
          queryPromises.push(
            wrap(
              getDocs(
                query(
                  usersRef, 
                  where("fullName", ">=", capitalized), 
                  where("fullName", "<=", capitalized + "\uf8ff"), 
                  firestoreLimit(15)
                )
              )
            )
          );
        }
      }

      // Query D & E: Skills to teach & skills to learn
      if (clean.length >= 2) {
        queryPromises.push(
          wrap(getDocs(query(usersRef, where("skillsToTeach", "array-contains", raw), firestoreLimit(15))))
        );
        if (clean !== raw) {
          queryPromises.push(
            wrap(getDocs(query(usersRef, where("skillsToTeach", "array-contains", clean), firestoreLimit(15))))
          );
        }
        if (capitalized && capitalized !== raw && capitalized !== clean) {
          queryPromises.push(
            wrap(getDocs(query(usersRef, where("skillsToTeach", "array-contains", capitalized), firestoreLimit(15))))
          );
        }

        queryPromises.push(
          wrap(getDocs(query(usersRef, where("skillsToLearn", "array-contains", raw), firestoreLimit(15))))
        );
        if (clean !== raw) {
          queryPromises.push(
            wrap(getDocs(query(usersRef, where("skillsToLearn", "array-contains", clean), firestoreLimit(15))))
          );
        }
      }
    }

    // Execute targeted queries in parallel
    const querySnapshots = await Promise.allSettled(queryPromises);
    let fulfilledCount = 0;
    let firstRejectedReason: any = null;
    querySnapshots.forEach((result) => {
      if (result.status === "fulfilled") {
        fulfilledCount += 1;
        const { isLegacy, snap } = result.value;
        snap.forEach((docSnap: any) => addDocToMap(docSnap, isLegacy));
      } else if (!firstRejectedReason) {
        firstRejectedReason = result.reason;
      }
    });

    if (fulfilledCount === 0 && firstRejectedReason) {
      throw firstRejectedReason;
    }

    // 2. Broad scan fallback (uses 2-minute in-memory pool cache to save Firestore quota)
    if (resultMap.size < 10 && clean.length >= 2) {
      try {
        let poolUsers = cachedFallbackPool;
        if (!poolUsers || Date.now() - lastFallbackPoolFetchAt >= FALLBACK_POOL_TTL_MS) {
          const fallbackSettled = await Promise.allSettled(
            candidateDbs.map((targetDb) =>
              getDocs(query(collection(targetDb, "users"), firestoreLimit(60)))
            )
          );
          const poolMap = new Map<string, UserProfile>();
          fallbackSettled.forEach((res, idx) => {
            if (res.status !== "fulfilled") return;
            const isLegacyDb = idx > 0;
            res.value.forEach((docSnap) => {
              const normalized = normalizeUserProfile(docSnap.data(), docSnap.id);
              if (!isActiveUserProfile(normalized)) return;
              const existing = poolMap.get(normalized.uid);
              poolMap.set(
                normalized.uid,
                existing
                  ? mergeUserProfiles(isLegacyDb ? existing : normalized, isLegacyDb ? normalized : existing)
                  : normalized
              );
            });
          });
          const fetched = Array.from(poolMap.values()).filter((u) => isDisplayableUserProfile(u));
          cachedFallbackPool = fetched;
          lastFallbackPoolFetchAt = Date.now();
          poolUsers = fetched;
        }

        for (const u of poolUsers) {
          const uid = u.uid;
          if (resultMap.has(uid)) continue;

          const uName = (u.fullName || "").toLowerCase();
          const uUser = (u.username || "").toLowerCase();
          const uCity = (u.city || "").toLowerCase();
          const uCountry = (u.country || "").toLowerCase();
          const uBio = (u.bio || "").toLowerCase();
          const teachMatch = u.skillsToTeach?.some((s) => s.toLowerCase().includes(clean));
          const learnMatch = u.skillsToLearn?.some((s) => s.toLowerCase().includes(clean));
          const langMatch = u.languages?.some((l) => l.toLowerCase().includes(clean));

          if (
            uName.includes(clean) ||
            uUser.includes(clean) ||
            uCity.includes(clean) ||
            uCountry.includes(clean) ||
            uBio.includes(clean) ||
            teachMatch ||
            learnMatch ||
            langMatch
          ) {
            resultMap.set(uid, u);
          }
        }
      } catch (fallbackErr) {
        console.warn("[User Search] Fallback partial scan note:", fallbackErr);
      }
    }

    const allMatches = Array.from(resultMap.values()).filter((u) => isDisplayableUserProfile(u));

    // Sort exact matches to the top
    allMatches.sort((a, b) => {
      const aUser = (a.username || "").toLowerCase();
      const bUser = (b.username || "").toLowerCase();
      const aName = (a.fullName || "").toLowerCase();
      const bName = (b.fullName || "").toLowerCase();

      // 1. Exact username match
      if (aUser === clean && bUser !== clean) return -1;
      if (bUser === clean && aUser !== clean) return 1;

      // 2. Username starts with search term
      if (aUser.startsWith(clean) && !bUser.startsWith(clean)) return -1;
      if (bUser.startsWith(clean) && !aUser.startsWith(clean)) return 1;

      // 3. Name starts with search term
      if (aName.startsWith(clean) && !bName.startsWith(clean)) return -1;
      if (bName.startsWith(clean) && !aName.startsWith(clean)) return 1;

      // 4. Rating / reputation (strictly verified reviews)
      const bRating = (b.reviewCount && b.reviewCount > 0) ? (b.rating || 0) : 0;
      const aRating = (a.reviewCount && a.reviewCount > 0) ? (a.rating || 0) : 0;
      return bRating - aRating;
    });

    searchResultsCache.set(cacheKey, { results: allMatches, ts: Date.now() });
    if (searchResultsCache.size > 25) {
      const oldestKey = searchResultsCache.keys().next().value;
      if (oldestKey) searchResultsCache.delete(oldestKey);
    }

    return allMatches
      .filter((u) => !currentUserId || u.uid !== currentUserId)
      .slice(0, limitCount);
  } catch (error) {
    console.error("[User Search] Error querying users collection:", error);
    throw error;
  }
}

let cachedVerifiedPool: UserProfile[] | null = null;
let lastVerifiedPoolFetchAt = 0;
let inFlightVerifiedFetch: Promise<UserProfile[]> | null = null;
const VERIFIED_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Fetches verified user profiles once on demand and caches them in memory
 * so toggling the Verified filter consumes minimal Firestore quota.
 */
export async function fetchVerifiedUsers(currentUserId?: string): Promise<UserProfile[]> {
  const now = Date.now();
  if (cachedVerifiedPool && now - lastVerifiedPoolFetchAt < VERIFIED_CACHE_TTL_MS) {
    return cachedVerifiedPool.filter((u) => !currentUserId || u.uid !== currentUserId);
  }

  if (inFlightVerifiedFetch) {
    const res = await inFlightVerifiedFetch;
    return res.filter((u) => !currentUserId || u.uid !== currentUserId);
  }

  inFlightVerifiedFetch = (async () => {
    try {
      const candidateDbs = getCandidateFirestoreDbs();
      const settled = await Promise.allSettled(
        candidateDbs.map((targetDb) =>
          getDocs(query(collection(targetDb, "users"), where("verified", "==", true), firestoreLimit(30)))
        )
      );

      const verifiedMap = new Map<string, UserProfile>();
      settled.forEach((res, idx) => {
        if (res.status !== "fulfilled") return;
        const isLegacyDb = idx > 0;
        res.value.forEach((docSnap) => {
          const normalized = normalizeUserProfile(docSnap.data(), docSnap.id);
          if (!isActiveUserProfile(normalized)) return;
          const existing = verifiedMap.get(normalized.uid);
          const merged = existing
            ? mergeUserProfiles(isLegacyDb ? existing : normalized, isLegacyDb ? normalized : existing)
            : normalized;
          verifiedMap.set(normalized.uid, { ...merged, verified: true });
        });
      });

      const verifiedList = Array.from(verifiedMap.values()).filter((u) => isDisplayableUserProfile(u));
      cachedVerifiedPool = verifiedList;
      lastVerifiedPoolFetchAt = Date.now();
      return verifiedList;
    } catch (err) {
      console.warn("[User Search] Failed to fetch verified users:", err);
      return cachedVerifiedPool || [];
    } finally {
      inFlightVerifiedFetch = null;
    }
  })();

  const results = await inFlightVerifiedFetch;
  return results.filter((u) => !currentUserId || u.uid !== currentUserId);
}

