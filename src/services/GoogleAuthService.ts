import { SocialLogin } from '@capgo/capacitor-social-login';
import {
  GoogleAuthProvider,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  signInWithCredential,
  signInWithPopup,
} from "firebase/auth";
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from "firebase/firestore";
import { auth, db, legacyDefaultDb, googleProvider } from "../firebase";
import { hasSubstantiveProfileIdentity, mergeUserProfiles, normalizeUserProfile } from "../utils/profileLoader";
import { hasPasswordProvider, normalizeUsername } from "../utils/passwordAndUsername";
import { safeLocalStorage } from "../utils/safeStorage";
import { type UserProfile } from "../types";
import { logWarn } from "../utils/logger";

export interface NativeGoogleAuthResult {
  success: boolean;
  uid?: string;
  email?: string;
  displayName?: string;
  photoURL?: string;
  isNewUser?: boolean;
  needsPasswordSetup?: boolean;
  needsUsernameSetup?: boolean;
  existingUsername?: string;
  existingProfile?: UserProfile | null;
  error?: string;
  isCancelled?: boolean;
}

class GoogleAuthService {
  private initialized = false;

  /**
   * Detects whether the app is running in a native Capacitor environment (Android/iOS).
   */
  private isNativePlatform(): boolean {
    const isCapacitor = Boolean((window as any).Capacitor?.isNativePlatform?.());
    const platform = (window as any).Capacitor?.getPlatform?.() || "web";
    return isCapacitor && (platform === "android" || platform === "ios");
  }

  /**
   * Initializes the SocialLogin Google Auth plugin for native Android/iOS platforms.
   */
  async initialize(): Promise<void> {
    if (this.initialized) return;
    try {
      if (this.isNativePlatform()) {
        console.log("[GoogleAuthService] Initializing Native Capacitor SocialLogin plugin...");
        const webClientId = "101269763520-resmj9eqouol2ldhmainomj0p5lvvu4e.apps.googleusercontent.com";
        const iOSClientId = (import.meta as any).env?.VITE_GOOGLE_IOS_CLIENT_ID || "101269763520-gv667fbua7q3rcc1pd8tir7coca18oq0.apps.googleusercontent.com";
        await SocialLogin.initialize({
          google: {
            webClientId,
            iOSClientId,
            iOSServerClientId: webClientId,
            mode: "online",
          },
        });
        console.log("[GoogleAuthService] Native SocialLogin initialized successfully.");
      }
      this.initialized = true;
    } catch (e: any) {
      console.warn("[GoogleAuthService] Native SocialLogin init warning:", e);
      this.initialized = true;
    }
  }

  /**
   * Re-authenticates the currently signed-in Google user (used when Firebase
   * raises `auth/requires-recent-login` during credential linking).
   */
  async reauthenticateCurrentGoogleUser(): Promise<boolean> {
    const currentUser = auth.currentUser;
    if (!currentUser) return false;

    if (this.isNativePlatform()) {
      await this.initialize();
      const loginResponse = await SocialLogin.login({
        provider: "google",
        options: { scopes: ["profile", "email"] },
      });
      const res = (loginResponse?.result || {}) as any;
      const idToken = res.idToken || res.authentication?.idToken || res.response?.id_token;
      const rawToken = res.accessToken?.token || res.accessToken || res.authentication?.accessToken;
      const accessToken = typeof rawToken === "string" && rawToken.length > 0 ? rawToken : undefined;
      if (!idToken) return false;
      const credential = GoogleAuthProvider.credential(idToken, accessToken);
      await reauthenticateWithCredential(currentUser, credential);
      return true;
    }

    await reauthenticateWithPopup(currentUser, googleProvider);
    return true;
  }

  /**
   * Executes Google Sign-In with automatic platform detection.
   * - Native Android/iOS: Uses native Capacitor SocialLogin + Firebase signInWithCredential
   * - Web: Uses Firebase signInWithPopup
   *
   * Brand-new Google users are NOT auto-provisioned with placeholder `_XXXX` usernames;
   * they must complete unique username selection + Email/Password linking on the same UID.
   */
  async signIn(): Promise<NativeGoogleAuthResult> {
    const isNative = this.isNativePlatform();
    console.log(`[GoogleAuthService] Starting Google Sign-In flow. Platform isNative: ${isNative}`);

    try {
      let userCredential;

      if (isNative) {
        // NATIVE ANDROID / IOS FLOW
        await this.initialize();
        console.log("[GoogleAuthService] Triggering native SocialLogin.login({ provider: 'google' })...");
        const loginResponse = await SocialLogin.login({
          provider: "google",
          options: {
            scopes: ["profile", "email"],
          },
        });

        if (!loginResponse || !loginResponse.result) {
          return { success: false, error: "Google sign-in returned no account details.", isCancelled: true };
        }

        const res = loginResponse.result as any;
        const idToken = res.idToken || res.authentication?.idToken || res.response?.id_token;
        const rawToken = res.accessToken?.token || res.accessToken || res.authentication?.accessToken;
        const accessToken = typeof rawToken === "string" && rawToken.length > 0 ? rawToken : undefined;

        if (!idToken) {
          return {
            success: false,
            error: "Failed to obtain ID token from Google Sign-In. Please verify Google Play Services and SHA configuration."
          };
        }

        const credential = GoogleAuthProvider.credential(idToken, accessToken);
        userCredential = await signInWithCredential(auth, credential);
      } else {
        // WEB FLOW (Popup login)
        console.log("[GoogleAuthService] Triggering Web Firebase signInWithPopup...");
        userCredential = await signInWithPopup(auth, googleProvider);
      }

      const user = userCredential.user;
      console.log(`[GoogleAuthService] Firebase authentication successful for UID: ${user.uid}`);

      let isNewUser = false;
      let existingProfile: UserProfile | null = null;
      let existingUsername = "";

      try {
        const userDocRef = doc(db, "users", user.uid);
        const userSnap = await getDoc(userDocRef);
        const primaryProfile = userSnap.exists()
          ? normalizeUserProfile(userSnap.data(), userSnap.id)
          : null;
        const primaryHasIdentity = Boolean(
          primaryProfile &&
            hasSubstantiveProfileIdentity(primaryProfile) &&
            (primaryProfile.username || primaryProfile.skillsToTeach?.length || primaryProfile.skillsToLearn?.length)
        );

        if (userSnap.exists() && primaryHasIdentity && primaryProfile) {
          existingProfile = primaryProfile;
          existingUsername = normalizeUsername(primaryProfile.username || "");
          await updateDoc(userDocRef, {
            updatedAt: serverTimestamp(),
            isOnline: true,
          });
          await setDoc(
            doc(db, "users", user.uid, "security", "stats"),
            { lastLoginAt: serverTimestamp() },
            { merge: true }
          ).catch((err) => {
            logWarn("auth.stats.write", err);
          });
          console.log("[GoogleAuthService] Updated existing Firestore user profile document.");
        } else {
          let foundInLegacy = false;
          if (legacyDefaultDb) {
            try {
              const legacyRef = doc(legacyDefaultDb, "users", user.uid);
              const legacySnap = await getDoc(legacyRef);
              if (legacySnap.exists()) {
                foundInLegacy = true;
                const normalizedLegacy = mergeUserProfiles(
                  primaryProfile,
                  normalizeUserProfile(legacySnap.data(), legacySnap.id)
                );
                existingProfile = normalizedLegacy;
                existingUsername = normalizeUsername(normalizedLegacy.username || "");
                safeLocalStorage.setItem("swap_cache_user_profile", JSON.stringify(normalizedLegacy));
                await updateDoc(legacyRef, {
                  updatedAt: serverTimestamp(),
                  isOnline: true,
                }).catch((err) => {
                  logWarn("auth.legacyProfile.update", err);
                });
                console.log("[GoogleAuthService] Found existing profile in legacy (default) Firestore database.");
              }
            } catch (err) {
              logWarn("auth.legacyProfile.read", err);
            }
          }

          if (!foundInLegacy && !primaryHasIdentity) {
            isNewUser = true;
            // Persist non-password private account metadata only; never create a dummy username
            // or partial profile before the user completes password linking and username selection.
            await setDoc(
              doc(db, "users", user.uid, "private", "account"),
              {
                uid: user.uid,
                email: user.email || "",
                authProvider: hasPasswordProvider(user) ? "google+password" : "google",
                updatedAt: serverTimestamp(),
              },
              { merge: true }
            ).catch((err) => {
              logWarn("auth.privateAccount.write", err);
            });
          }
        }
      } catch (dbErr: any) {
        console.warn("[GoogleAuthService] Firestore user profile sync warning:", dbErr);
      }

      const needsPasswordSetup = !hasPasswordProvider(user);
      const needsUsernameSetup = isNewUser || !existingUsername;

      return {
        success: true,
        uid: user.uid,
        email: user.email || "",
        displayName: user.displayName || "",
        photoURL: user.photoURL || "",
        isNewUser,
        needsPasswordSetup,
        needsUsernameSetup,
        existingUsername,
        existingProfile,
      };
    } catch (err: any) {
      // Print FULL native exception and stack to console for complete engineering transparency
      console.error("[GoogleAuthService] Full Unhandled Google Sign-In Exception:", {
        message: err?.message,
        code: err?.code,
        statusCode: err?.statusCode,
        status: err?.status,
        developerError: err?.code === "10" || err?.statusCode === 10 || err?.message?.includes("DEVELOPER_ERROR"),
        canceled: err?.code === "12501" || err?.statusCode === 12501 || err?.message?.includes("12501"),
        rawError: JSON.stringify(err, Object.getOwnPropertyNames(err)),
        stack: err?.stack,
        cause: err?.cause
      });

      const errorMessage = String(err?.message || err || "").toLowerCase();
      const errorCode = String(err?.code || err?.statusCode || "");

      // Handle user cancellation specifically
      if (
        errorMessage.includes("cancel") ||
        errorMessage.includes("dismiss") ||
        errorMessage.includes("closed") ||
        errorMessage.includes("popup-closed-by-user") ||
        errorMessage.includes("12501") ||
        errorCode === "12501" ||
        errorCode === "auth/popup-closed-by-user"
      ) {
        return {
          success: false,
          isCancelled: true,
          error: "Sign in was cancelled."
        };
      }

      // Return full detailed diagnostic error string containing code and message
      const detailedErrorString = `[Google Auth Error] ${err?.code || err?.statusCode ? `(Code ${err.code || err.statusCode}) ` : ""}${err?.message || String(err)}`;

      return {
        success: false,
        error: detailedErrorString
      };
    }
  }

  /**
   * Signs out from Google Auth natively if on native platform.
   */
  async signOut(): Promise<void> {
    try {
      if (this.isNativePlatform()) {
        await SocialLogin.logout({ provider: 'google' });
      }
    } catch (err) {
      logWarn("auth.googleSignOut", err);
    }
  }
}

export const googleAuthService = new GoogleAuthService();

