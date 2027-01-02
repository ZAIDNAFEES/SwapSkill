import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider } from "firebase/auth";
import { 
  initializeFirestore, 
  persistentLocalCache, 
  persistentSingleTabManager
} from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { getDatabase } from "firebase/database";
import { safeLocalStorage } from "./utils/safeStorage";
import { initFirebaseAppCheck } from "./utils/appCheck";

const PROVISIONED_FIREBASE_PROJECT_ID = "swapskill-abbe1";
export const CANONICAL_FIREBASE_PROJECT_ID = PROVISIONED_FIREBASE_PROJECT_ID;
const PROVISIONED_FIRESTORE_DATABASE_ID = "(default)";
export const CANONICAL_FIRESTORE_DATABASE_ID = PROVISIONED_FIRESTORE_DATABASE_ID;

const normalizeAuthDomain = (raw?: string | null): string => {
  if (!raw || typeof raw !== "string") return "";
  return raw.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
};

const isAllowedAuthDomain = (domain: string): boolean => {
  if (!domain) return false;
  return (
    domain.endsWith(".firebaseapp.com") ||
    domain === "swapskill.app" ||
    domain === "auth.swapskill.app" ||
    domain.endsWith(".swapskill.app")
  );
};

// Dynamic Configuration Loader: localStorage -> environment variables -> workspace default
const getFirebaseConfig = () => {
  let saved = null;
  try {
    saved = safeLocalStorage.getItem("custom_firebase_config");
  } catch (_) {
    // INTENTIONAL: Custom Firebase override lookup in storage is optional.
  }
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      const savedAuthDomain = normalizeAuthDomain(parsed.authDomain);
      // Pin projectId strictly to the SwapSkill Firebase project to prevent localStorage project hijacking
      if (
        parsed.projectId === PROVISIONED_FIREBASE_PROJECT_ID &&
        parsed.apiKey &&
        typeof parsed.apiKey === "string" &&
        (!savedAuthDomain || isAllowedAuthDomain(savedAuthDomain))
      ) {
        if (savedAuthDomain) {
          parsed.authDomain = savedAuthDomain;
        }
        if (parsed.databaseId && String(parsed.databaseId).trim() !== PROVISIONED_FIRESTORE_DATABASE_ID) {
          console.warn(
            `[Firebase] Ignoring custom_firebase_config.databaseId override ("${String(parsed.databaseId).trim()}"). Enforcing canonical database "${PROVISIONED_FIRESTORE_DATABASE_ID}".`
          );
        }
        parsed.databaseId = PROVISIONED_FIRESTORE_DATABASE_ID;
        return parsed;
      }
    } catch (e) {
      console.error("Failed to parse saved custom_firebase_config", e);
    }
  }

  // Strictly pin Firestore database ID to the canonical named database (never allow env vars to redirect to "(default)" or another DB)
  const envDatabaseId = (import.meta as any).env?.VITE_FIREBASE_DATABASE_ID;
  if (
    envDatabaseId &&
    typeof envDatabaseId === "string" &&
    envDatabaseId.trim().length > 0 &&
    envDatabaseId.trim() !== PROVISIONED_FIRESTORE_DATABASE_ID
  ) {
    console.warn(
      `[Firebase] Ignoring VITE_FIREBASE_DATABASE_ID override ("${envDatabaseId.trim()}"). Enforcing canonical database "${PROVISIONED_FIRESTORE_DATABASE_ID}".`
    );
  }
  const filteredDatabaseId = PROVISIONED_FIRESTORE_DATABASE_ID;

  // Strictly pin projectId to the canonical SwapSkill Firebase project (never allow env vars to redirect to another project)
  const rawProjectId = (import.meta as any).env?.VITE_FIREBASE_PROJECT_ID;
  if (rawProjectId && typeof rawProjectId === "string") {
    const trimmed = rawProjectId.trim();
    let parsedEnvProjectId = "";
    if (trimmed.startsWith("{")) {
      try {
        const parsedJson = JSON.parse(trimmed);
        parsedEnvProjectId = typeof parsedJson?.project_id === "string" ? parsedJson.project_id.trim() : "";
      } catch (_) {
        const match = trimmed.match(/"project_id"\s*:\s*"([^"]+)"/);
        if (match && match[1]) {
          parsedEnvProjectId = match[1].trim();
        }
      }
    } else if (!trimmed.includes("\n") && !trimmed.includes(" ") && !trimmed.includes("/")) {
      parsedEnvProjectId = trimmed.replace(/^["']+|["']+$/g, "").trim();
    }
    if (parsedEnvProjectId && parsedEnvProjectId !== PROVISIONED_FIREBASE_PROJECT_ID) {
      console.warn(
        `[Firebase] Ignoring VITE_FIREBASE_PROJECT_ID override ("${parsedEnvProjectId}"). Enforcing canonical project "${PROVISIONED_FIREBASE_PROJECT_ID}".`
      );
    }
  }
  const cleanProjectId = PROVISIONED_FIREBASE_PROJECT_ID;

  const envAuthDomain = normalizeAuthDomain((import.meta as any).env?.VITE_FIREBASE_AUTH_DOMAIN);
  const resolvedAuthDomain = isAllowedAuthDomain(envAuthDomain)
    ? envAuthDomain
    : "swapskill-abbe1.firebaseapp.com";

  return {
    apiKey: (import.meta as any).env?.VITE_FIREBASE_API_KEY || "AIzaSyBu-YUExO-0QrK_01QOA5-ai8LAe3enIAM",
    authDomain: resolvedAuthDomain,
    projectId: cleanProjectId,
    storageBucket: (import.meta as any).env?.VITE_FIREBASE_STORAGE_BUCKET || "swapskill-abbe1.firebasestorage.app",
    messagingSenderId: (import.meta as any).env?.VITE_FIREBASE_MESSAGING_SENDER_ID || "101269763520",
    appId: (import.meta as any).env?.VITE_FIREBASE_APP_ID || "1:101269763520:web:d70306cc8eb9f467f48425",
    databaseId: filteredDatabaseId,
    measurementId: (import.meta as any).env?.VITE_FIREBASE_MEASUREMENT_ID || "G-0GVRXE9V4Y",
    databaseURL: (import.meta as any).env?.VITE_FIREBASE_DATABASE_URL || "https://swapskill-abbe1-default-rtdb.firebaseio.com"
  };
};

export const firebaseConfig = getFirebaseConfig();

// Initialize Firebase
export const app = initializeApp(firebaseConfig);

// Staged App Check initialization (activates automatically when site key is configured)
export const appCheck = initFirebaseAppCheck(app);

// Initialize Firestore strictly on the canonical named database with local persistent cache enabled
// and in-memory fallback on the SAME canonical database for older WebViews/sandboxed iframes.
// Never silently falls back to "(default)" or any other database.
const getDbInstance = () => {
  const dbId = PROVISIONED_FIRESTORE_DATABASE_ID;
  let persistentError: unknown = null;
  try {
    const hasIndexedDb = typeof window !== "undefined" && typeof indexedDB !== "undefined";

    if (hasIndexedDb) {
      const cacheSettings = {
        localCache: persistentLocalCache({
          tabManager: persistentSingleTabManager({ forceOwnership: true })
        }),
        experimentalAutoDetectLongPolling: true,
      };
      return initializeFirestore(app, cacheSettings, dbId);
    }
  } catch (e) {
    persistentError = e;
    console.warn(
      `[Firebase] persistentLocalCache failed on canonical database "${dbId}" (common in older WebViews/sandboxed iframes). Falling back to in-memory client on the same canonical database:`,
      e
    );
  }
  try {
    return initializeFirestore(app, { experimentalAutoDetectLongPolling: true }, dbId);
  } catch (innerErr) {
    const errMsg = innerErr instanceof Error ? innerErr.message : String(innerErr);
    const persistentMsg =
      persistentError instanceof Error ? ` (persistent cache error: ${persistentError.message})` : "";
    const diagnostic = `[Firebase] CRITICAL: Failed to initialize canonical Firestore database "${dbId}" for project "${firebaseConfig.projectId}". Refusing to fall back to another database. Root cause: ${errMsg}${persistentMsg}`;
    console.error(diagnostic, innerErr);
    throw new Error(diagnostic);
  }
};

export const db = getDbInstance();

// Initialize Storage
export const storage = getStorage(app);

// Initialize Auth
export const auth = getAuth(app);

// Initialize Realtime Database
export const rtdb = getDatabase(app);

// Auth Provider
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: "select_account"
});

