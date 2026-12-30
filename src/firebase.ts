import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider } from "firebase/auth";
import { 
  initializeFirestore, 
  getFirestore, 
  Firestore,
  persistentLocalCache, 
  persistentSingleTabManager
} from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { getDatabase } from "firebase/database";
import { safeLocalStorage } from "./utils/safeStorage";
import { initFirebaseAppCheck } from "./utils/appCheck";

const PROVISIONED_FIREBASE_PROJECT_ID = "swapskill-abbe1";
const PROVISIONED_FIRESTORE_DATABASE_ID = "ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238";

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
        if (parsed.databaseId && (parsed.databaseId === "G-0GVRXE9V4Y" || String(parsed.databaseId).startsWith("G-"))) {
          parsed.databaseId = PROVISIONED_FIRESTORE_DATABASE_ID;
        }
        return parsed;
      }
    } catch (e) {
      console.error("Failed to parse saved custom_firebase_config", e);
    }
  }

  // Ensure VITE_FIREBASE_DATABASE_ID from env is not incorrectly equal to measurement ID
  const envDatabaseId = (import.meta as any).env?.VITE_FIREBASE_DATABASE_ID;
  const filteredDatabaseId =
    envDatabaseId &&
    typeof envDatabaseId === "string" &&
    envDatabaseId.trim().length > 0 &&
    envDatabaseId !== "G-0GVRXE9V4Y" &&
    !envDatabaseId.startsWith("G-")
      ? envDatabaseId.trim()
      : PROVISIONED_FIRESTORE_DATABASE_ID;

  // Extract clean projectId if service account JSON or malformed string was provided
  const rawProjectId = (import.meta as any).env?.VITE_FIREBASE_PROJECT_ID;
  let cleanProjectId = PROVISIONED_FIREBASE_PROJECT_ID;
  if (rawProjectId && typeof rawProjectId === "string") {
    const trimmed = rawProjectId.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsedJson = JSON.parse(trimmed);
        cleanProjectId = parsedJson.project_id || cleanProjectId;
      } catch (_) {
        const match = trimmed.match(/"project_id"\s*:\s*"([^"]+)"/);
        if (match && match[1]) {
          cleanProjectId = match[1];
        }
      }
    } else if (!trimmed.includes("\n") && !trimmed.includes(" ") && !trimmed.includes("/")) {
      cleanProjectId = trimmed;
    }
  }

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

// Initialize Firestore with local persistent cache enabled and robust fallback for older WebViews/browsers
const getDbInstance = () => {
  const dbId = firebaseConfig.databaseId;
  try {
    const hasIndexedDb = typeof window !== "undefined" && typeof indexedDB !== "undefined";

    if (hasIndexedDb) {
      const cacheSettings = {
        localCache: persistentLocalCache({
          tabManager: persistentSingleTabManager({ forceOwnership: true })
        }),
        experimentalAutoDetectLongPolling: true,
      };

      if (dbId && dbId !== "(default)" && dbId !== "G-0GVRXE9V4Y" && !dbId.startsWith("G-")) {
        return initializeFirestore(app, cacheSettings, dbId);
      }
      return initializeFirestore(app, cacheSettings);
    }
  } catch (e) {
    console.warn("Firestore persistentLocalCache not supported or failed to initialize (common in older WebViews/sandboxed iframes). Falling back to standard client:", e);
  }
  try {
    if (dbId && dbId !== "(default)" && dbId !== "G-0GVRXE9V4Y" && !dbId.startsWith("G-")) {
      return initializeFirestore(app, { experimentalAutoDetectLongPolling: true }, dbId);
    }
    return initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
  } catch (innerErr) {
    console.error("Fallback initializeFirestore with databaseId failed:", innerErr);
  }
  return getFirestore(app);
};

export const db = getDbInstance();

// Non-destructive read fallback client for pre-hardening profiles stored in "(default)"
const getLegacyDefaultDbInstance = (): Firestore | null => {
  const dbId = firebaseConfig.databaseId;
  if (!dbId || dbId === "(default)") {
    return null;
  }
  try {
    return initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
  } catch {
    try {
      return getFirestore(app);
    } catch (err) {
      console.warn("Legacy (default) Firestore fallback unavailable:", err);
      return null;
    }
  }
};

export const legacyDefaultDb: Firestore | null = getLegacyDefaultDbInstance();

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

