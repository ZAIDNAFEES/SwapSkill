import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import { auth, db } from "../firebase";
import { useOptionalApp } from "../context/AppContext";
import { googleAuthService } from "../services/GoogleAuthService";
import {
  isUserEmailVerifiedOrTrusted,
  sendPasswordResetLink,
  sendVerificationLink,
} from "../utils/firebaseEmailActions";
import { getApiUrl } from "../utils/apiConfig";
import { getUserDocWithLegacyFallback, hasSubstantiveProfileIdentity } from "../utils/profileLoader";
import { safeLocalStorage } from "../utils/safeStorage";
import { logWarn } from "../utils/logger";
import {
  checkUsernameAvailability,
  evaluatePasswordStrength,
  getPendingGoogleUsernameStorageKey,
  hasPasswordProvider,
  linkEmailPasswordToCurrentUser,
  normalizeUsername,
  validateUsernameFormat,
} from "../utils/passwordAndUsername";
import {
  peekPendingAge18Confirmation,
  recordUserAge18Confirmation,
  savePendingAge18Confirmation,
} from "../utils/ageConfirmation";
import { navigateToLegalRoute } from "../legal/legalRoutes";
import {
  ReferralAttributionSource,
  getPendingReferralAttribution,
  normalizeReferralCode,
  sanitizeReferralInput,
  savePendingReferralAttribution,
  submitReferralAttribution,
} from "../services/campusReferralService";
import { mobileForegroundService } from "../services/mobile/foregroundService";
import {
  Mail,
  Lock,
  Eye,
  EyeOff,
  AlertTriangle,
  ArrowRight,
  RefreshCw,
  Check,
  CheckCircle2,
  User,
  ShieldCheck,
  Loader2,
  LogOut,
  Tag,
} from "lucide-react";
import logoImg from "../assets/logo.jpg";

interface AuthScreenProps {
  onSuccess: (userId: string, isNewUser: boolean) => void;
  initialMode?: Mode;
}

type Mode = "login" | "signup" | "forgot" | "verify" | "google_setup";

const RESEND_COOLDOWN_SECONDS = 45;

export default function AuthScreen({ onSuccess, initialMode = "login" }: AuthScreenProps) {
  const appCtx = useOptionalApp();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [email, setEmail] = useState(() => auth.currentUser?.email || "");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [resendCooldownSec, setResendCooldownSec] = useState(0);
  const [verifiedSuccess, setVerifiedSuccess] = useState(false);
  const [isNewSignupSession, setIsNewSignupSession] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const [googleUsername, setGoogleUsername] = useState("");
  const [googleUsernameStatus, setGoogleUsernameStatus] = useState<
    "idle" | "checking" | "available" | "unavailable"
  >("idle");
  const [googleUsernameFeedback, setGoogleUsernameFeedback] = useState("");
  const [googleNeedsUsername, setGoogleNeedsUsername] = useState(true);
  const [googleExistingUsername, setGoogleExistingUsername] = useState("");
  const [googleIsNewUser, setGoogleIsNewUser] = useState(false);
  const [googleContextLoading, setGoogleContextLoading] = useState(false);
  const [googleSetupCompleted, setGoogleSetupCompleted] = useState(false);
  const [ageConfirmed18, setAgeConfirmed18] = useState(false);
  const [googleAgeConfirmed18, setGoogleAgeConfirmed18] = useState(false);
  const [googleHasAgeConfirmed18, setGoogleHasAgeConfirmed18] = useState(false);
  const [referralCode, setReferralCode] = useState("");
  const [referralSource, setReferralSource] = useState<ReferralAttributionSource>("manual_code");
  const referralEditedManuallyRef = useRef(false);
  const successRedirectTimerRef = useRef<number | null>(null);
  const usernameCheckSeqRef = useRef(0);

  const passwordStrength = useMemo(() => evaluatePasswordStrength(password), [password]);

  const hydrateGoogleSetupContext = useCallback(
    async (uid: string, hintIsNewUser?: boolean, hintExistingUsername?: string) => {
      setGoogleContextLoading(true);
      try {
        let resolvedAgeConfirmed = false;
        const cleanHint = normalizeUsername(hintExistingUsername || "");
        if (cleanHint) {
          const hintLoaded = await getUserDocWithLegacyFallback(uid).catch((err) => {
            logWarn("auth.googleSetup.loadProfileHint", err);
            return null;
          });
          resolvedAgeConfirmed = hintLoaded?.data?.ageConfirmed18Plus === true;
          setGoogleHasAgeConfirmed18(resolvedAgeConfirmed);
          setGoogleAgeConfirmed18(false);
          setGoogleExistingUsername(cleanHint);
          setGoogleNeedsUsername(false);
          setGoogleUsername("");
          setGoogleIsNewUser(Boolean(hintIsNewUser));
          return;
        }

        const loaded = await getUserDocWithLegacyFallback(uid).catch((err) => {
          logWarn("auth.googleSetup.loadProfile", err);
          return null;
        });

        resolvedAgeConfirmed = loaded?.data?.ageConfirmed18Plus === true;
        setGoogleHasAgeConfirmed18(resolvedAgeConfirmed);
        setGoogleAgeConfirmed18(false);

        const existingName = normalizeUsername(loaded?.data?.username || "");
        if (existingName) {
          setGoogleExistingUsername(existingName);
          setGoogleNeedsUsername(false);
          setGoogleUsername("");
          setGoogleIsNewUser(false);
          return;
        }

        let pendingUsername = normalizeUsername(
          safeLocalStorage.getItem(getPendingGoogleUsernameStorageKey(uid)) || ""
        );
        if (!pendingUsername) {
          const privSnap = await getDoc(doc(db, "users", uid, "private", "account")).catch((err) => {
            logWarn("auth.googleSetup.pendingAccountRead", err);
            return null;
          });
          if (privSnap?.exists()) {
            pendingUsername = normalizeUsername(privSnap.data()?.pendingUsername || "");
          }
        }

        setGoogleExistingUsername("");
        setGoogleNeedsUsername(true);
        setGoogleUsername(pendingUsername);
        setGoogleIsNewUser(
          typeof hintIsNewUser === "boolean"
            ? hintIsNewUser
            : !loaded?.data || !hasSubstantiveProfileIdentity(loaded.data)
        );
      } finally {
        setGoogleContextLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (initialMode === "verify") {
      setMode("verify");
      if (auth.currentUser?.email) {
        setEmail(auth.currentUser.email);
      }
    } else if (initialMode === "google_setup") {
      setMode("google_setup");
      const current = auth.currentUser;
      if (current?.email) {
        setEmail(current.email);
      }
      if (current?.uid) {
        void hydrateGoogleSetupContext(current.uid);
      }
    }
  }, [initialMode, hydrateGoogleSetupContext]);

  // Live debounced username uniqueness & format validation in google_setup mode
  useEffect(() => {
    if (mode !== "google_setup" || !googleNeedsUsername || googleSetupCompleted) {
      return;
    }

    const raw = googleUsername;
    const normalized = normalizeUsername(raw);
    if (!normalized) {
      setGoogleUsernameStatus("idle");
      setGoogleUsernameFeedback("");
      return;
    }

    const format = validateUsernameFormat(normalized);
    if (!format.valid) {
      setGoogleUsernameStatus("unavailable");
      setGoogleUsernameFeedback(format.error || "Invalid username format.");
      return;
    }

    const seq = ++usernameCheckSeqRef.current;
    setGoogleUsernameStatus("checking");
    setGoogleUsernameFeedback("Checking username availability...");

    const timer = window.setTimeout(() => {
      void checkUsernameAvailability(format.normalized, auth.currentUser?.uid)
        .then((res) => {
          if (seq !== usernameCheckSeqRef.current) return;
          if (res.available) {
            setGoogleUsernameStatus("available");
            setGoogleUsernameFeedback(`@${res.normalized} is available`);
          } else {
            setGoogleUsernameStatus("unavailable");
            setGoogleUsernameFeedback(res.error || `Username "@${res.normalized}" is already taken.`);
          }
        })
        .catch((err) => {
          if (seq !== usernameCheckSeqRef.current) return;
          logWarn("auth.googleSetup.usernameCheck", err);
          setGoogleUsernameStatus("idle");
          setGoogleUsernameFeedback("");
        });
    }, 320);

    return () => window.clearTimeout(timer);
  }, [mode, googleNeedsUsername, googleUsername, googleSetupCompleted]);

  useEffect(() => {
    let cancelled = false;
    void getPendingReferralAttribution().then((pending) => {
      if (cancelled || referralEditedManuallyRef.current || !pending?.referralCode) return;
      setReferralCode(pending.referralCode);
      setReferralSource(pending.attributionSource);
    });
    const unsubNativeReferral = mobileForegroundService.onReferralCapturedNatively((pending) => {
      if (referralEditedManuallyRef.current || !pending?.referralCode) return;
      const clean = normalizeReferralCode(pending.referralCode);
      if (!clean) return;
      setReferralCode(clean);
      setReferralSource(
        pending.attributionSource === "play_install_referrer" ? "play_install_referrer" : "app_link"
      );
    });
    return () => {
      cancelled = true;
      unsubNativeReferral();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (successRedirectTimerRef.current !== null) {
        window.clearTimeout(successRedirectTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (resendCooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldownSec]);

  const resetAuthFields = () => {
    setPassword("");
    setConfirmPassword("");
    setShowPassword(false);
    setShowConfirmPassword(false);
    setVerifiedSuccess(false);
    setAgeConfirmed18(false);
    setGoogleAgeConfirmed18(false);
  };

  const completeVerifiedTransition = useCallback(
    async (userId: string, isNewUser: boolean) => {
      setVerifiedSuccess(true);
      setIsSuccess(true);
      setError("");
      setInfo("");
      if (successRedirectTimerRef.current !== null) {
        window.clearTimeout(successRedirectTimerRef.current);
      }
      successRedirectTimerRef.current = window.setTimeout(() => {
        void (async () => {
          if (appCtx?.refreshAuthVerification) {
            await appCtx.refreshAuthVerification();
          } else if (auth.currentUser) {
            await auth.currentUser.getIdToken(true);
          }
          onSuccess(userId, isNewUser);
        })().catch((err) => {
          console.warn("[AuthScreen] Post-verification refresh warning:", err);
          onSuccess(userId, isNewUser);
        });
      }, 750);
    },
    [appCtx, onSuccess]
  );

  const checkVerificationStatus = useCallback(
    async (silent = false) => {
      if (!silent) {
        setError("");
        setInfo("");
        setLoading(true);
      }

      try {
        const user = auth.currentUser;
        if (!user) {
          if (!silent) {
            setError("No active user session. Please sign in again.");
            setMode("login");
          }
          return;
        }

        await user.reload();
        const refreshedUser = auth.currentUser || user;

        if (isUserEmailVerifiedOrTrusted(refreshedUser)) {
          await completeVerifiedTransition(refreshedUser.uid, isNewSignupSession);
        } else if (!silent) {
          setError(
            "Your email is not verified yet. Open the verification link sent to your inbox (and check Spam/Promotions), then try again."
          );
        }
      } catch (err: any) {
        console.error("Verification status refresh failed:", err);
        if (!silent) {
          setError("Could not refresh verification status. Please try again.");
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [completeVerifiedTransition, isNewSignupSession]
  );

  // Automatically re-check verification status when returning from email client
  useEffect(() => {
    if (mode !== "verify" || verifiedSuccess) return;

    void checkVerificationStatus(true);

    const onWindowFocus = () => {
      void checkVerificationStatus(true);
    };
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        void checkVerificationStatus(true);
      }
    };

    window.addEventListener("focus", onWindowFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("focus", onWindowFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [mode, verifiedSuccess, checkVerificationStatus]);

  const handleFirebaseSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError("Please enter a valid email address.");
      return;
    }
    if (!password || !confirmPassword) {
      setError("Please enter and confirm your password.");
      return;
    }
    if (!passwordStrength.isAcceptable) {
      setError(passwordStrength.error || "Please choose a stronger password.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    if (!ageConfirmed18) {
      setError("You must confirm that you are 18 or older to create a SwapSkill account.");
      return;
    }

    setError("");
    setInfo("");
    setLoading(true);

    try {
      const credential = await createUserWithEmailAndPassword(auth, cleanEmail, password);
      savePendingAge18Confirmation(credential.user.uid);
      let effectiveRefCode = normalizeReferralCode(referralCode);
      let effectiveRefSource: ReferralAttributionSource = referralSource;
      if (!effectiveRefCode) {
        const storedPending = await getPendingReferralAttribution();
        if (storedPending?.referralCode) {
          effectiveRefCode = storedPending.referralCode;
          effectiveRefSource = storedPending.attributionSource;
        }
      }
      let referralNote = "";
      if (effectiveRefCode) {
        savePendingReferralAttribution(effectiveRefCode, effectiveRefSource, true);
        const refResult = await submitReferralAttribution({
          referralCode: effectiveRefCode,
          attributionSource: effectiveRefSource,
          user: credential.user,
        });
        if (!refResult.ok && refResult.error) {
          if (refResult.retryable) {
            referralNote = " Your referral code was saved and will finish syncing automatically.";
          } else if (effectiveRefSource === "manual_code") {
            referralNote = ` Referral code note: ${refResult.error}`;
          }
        }
      }

      setEmail(cleanEmail);
      setIsNewSignupSession(true);
      setVerifiedSuccess(false);
      resetAuthFields();

      try {
        await sendVerificationLink(credential.user);
        setResendCooldownSec(RESEND_COOLDOWN_SECONDS);
        setInfo(`Verification link sent to ${cleanEmail}.${referralNote}`);
      } catch (sendErr: any) {
        console.warn("[AuthScreen] Initial verification email send warning:", sendErr);
        if (sendErr?.code === "auth/too-many-requests") {
          setResendCooldownSec(RESEND_COOLDOWN_SECONDS);
          setError("Account created, but too many verification emails were requested. Wait a moment and tap Resend.");
        } else {
          setError("Account created, but we couldn't deliver the email right now. Tap Resend below to retry.");
        }
      }

      setMode("verify");
    } catch (err: any) {
      console.error(err);
      let friendlyMessage = "Could not create your account. Please try again.";
      if (err?.code === "auth/email-already-in-use") {
        friendlyMessage = "This email is already in use. Please sign in instead.";
      } else if (err?.code === "auth/invalid-email") {
        friendlyMessage = "Please enter a valid email address.";
      } else if (err?.code === "auth/weak-password") {
        friendlyMessage = "Password should be at least 6 characters.";
      } else if (err?.code === "auth/too-many-requests") {
        friendlyMessage = "Too many attempts. Please wait a moment and try again.";
      }
      setError(friendlyMessage);
    } finally {
      setLoading(false);
    }
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === "signup") {
      await handleFirebaseSignup(e);
      return;
    }

    if (!email || !password) {
      setError("Please fill out all fields.");
      return;
    }
    setError("");
    setInfo("");
    setLoading(true);

    try {
      let targetEmail = email.trim();

      // Resolve username to email if input doesn't look like a standard email address
      if (!targetEmail.includes("@") || !targetEmail.includes(".")) {
        const cleanUsername = targetEmail.replace(/^@+/, "").replace(/\s+/g, "").toLowerCase();
        if (!cleanUsername) {
          setError("Please enter a valid email address or username.");
          setLoading(false);
          return;
        }

        let resolvedViaServer = false;
        let shouldFallbackClientLookup = false;
        try {
          const resolveResp = await fetch(getApiUrl("/api/auth/resolve-username"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: cleanUsername }),
          });
          const resolvePayload = await resolveResp.json().catch((err) => {
            logWarn("auth.login.resolveUsernameJson", err);
            return null;
          });
          if (resolveResp.ok && resolvePayload?.email) {
            targetEmail = String(resolvePayload.email).trim();
            resolvedViaServer = true;
          } else if (
            resolveResp.status === 404 ||
            resolveResp.status === 400 ||
            resolveResp.status === 429
          ) {
            setError(
              resolvePayload?.error || `No account found matching username "@${cleanUsername}".`
            );
            setLoading(false);
            return;
          } else {
            shouldFallbackClientLookup = true;
          }
        } catch (serverLookupErr) {
          logWarn("auth.login.resolveUsernameApi", serverLookupErr);
          shouldFallbackClientLookup = true;
        }

        if (!resolvedViaServer && shouldFallbackClientLookup) {
          const rawHandle = targetEmail.trim().replace(/^@+/, "");
          const lookupInDb = async (targetDb: any) => {
            const usersRef = collection(targetDb, "users");
            let userSnap = await getDocs(query(usersRef, where("username", "==", cleanUsername), limit(1)));
            if (userSnap.empty) {
              userSnap = await getDocs(query(usersRef, where("handle", "==", cleanUsername), limit(1)));
            }
            if (userSnap.empty && rawHandle !== cleanUsername) {
              userSnap = await getDocs(query(usersRef, where("username", "==", rawHandle), limit(1)));
            }
            if (userSnap.empty) {
              userSnap = await getDocs(query(usersRef, where("username", "==", `@${cleanUsername}`), limit(1)));
            }
            return userSnap;
          };

          let userSnap: any = null;
          let lookupPermissionDenied = false;
          try {
            userSnap = await lookupInDb(db);
          } catch (lookupErr: any) {
            const code = String(lookupErr?.code || "").toLowerCase();
            const msg = String(lookupErr?.message || "").toLowerCase();
            if (code.includes("permission-denied") || msg.includes("insufficient permissions")) {
              lookupPermissionDenied = true;
            }
          }



          if ((!userSnap || userSnap.empty) && lookupPermissionDenied) {
            setError("For account security, please sign in using your registered email address or Google.");
            setLoading(false);
            return;
          }

          if (!userSnap || userSnap.empty) {
            setError(`No account found matching username "@${cleanUsername}"`);
            setLoading(false);
            return;
          } else {
            const matchedEmail = userSnap.docs[0].data().email;
            if (matchedEmail) {
              targetEmail = matchedEmail;
            } else {
              setError(`Account found for "@${cleanUsername}", but no email address is linked.`);
              setLoading(false);
              return;
            }
          }
        }
      }

      const credential = await signInWithEmailAndPassword(auth, targetEmail, password);
      try {
        await credential.user.reload();
      } catch (reloadErr) {
        console.warn("[AuthScreen] Post-signin reload warning:", reloadErr);
      }

      const signedInUser = auth.currentUser || credential.user;
      if (!isUserEmailVerifiedOrTrusted(signedInUser)) {
        setEmail(signedInUser.email || targetEmail);
        setIsNewSignupSession(false);
        setVerifiedSuccess(false);
        setMode("verify");
        setInfo("Verify your email address before continuing. Check your inbox or request a fresh link below.");
        return;
      }

      setIsSuccess(true);
      onSuccess(signedInUser.uid, false);
    } catch (err: any) {
      console.error(err);
      let friendlyMessage = "Authentication failed. Please verify your credentials.";
      if (err.code === "auth/invalid-credential") {
        friendlyMessage = "Invalid email/username or password.";
      } else if (err.code === "auth/email-already-in-use") {
        friendlyMessage = "This email is already in use.";
      } else if (err.code === "auth/weak-password") {
        friendlyMessage = "Password should be at least 6 characters.";
      } else if (err.code === "auth/too-many-requests") {
        friendlyMessage = "Too many login attempts. Please try again later.";
      }
      setError(friendlyMessage);
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async (e?: React.MouseEvent | React.TouchEvent) => {
    if (e) {
      e.stopPropagation();
    }
    if (isGoogleLoading) return;

    if (mode === "signup" && !ageConfirmed18) {
      setError("Please confirm that you are 18 or older before creating a SwapSkill account.");
      return;
    }

    setError("");
    setInfo("");
    setIsGoogleLoading(true);
    setLoading(true);

    try {
      const signupAgeConfirmed = mode === "signup" && ageConfirmed18;
      const res = await googleAuthService.signIn();
      if (res.success && res.uid) {
        if (signupAgeConfirmed) {
          savePendingAge18Confirmation(res.uid);
        }
        if (res.needsPasswordSetup || res.needsUsernameSetup) {
          resetAuthFields();
          setGoogleSetupCompleted(false);
          setEmail(res.email || auth.currentUser?.email || "");
          setMode("google_setup");
          await hydrateGoogleSetupContext(
            res.uid,
            res.isNewUser,
            res.existingUsername
          );
          return;
        }
        if (signupAgeConfirmed || peekPendingAge18Confirmation(res.uid)) {
          await recordUserAge18Confirmation(res.uid);
        }
        let effectiveRefCode = normalizeReferralCode(referralCode);
        let effectiveRefSource: ReferralAttributionSource = referralSource;
        if (!effectiveRefCode) {
          const storedPending = await getPendingReferralAttribution();
          if (storedPending?.referralCode) {
            effectiveRefCode = storedPending.referralCode;
            effectiveRefSource = storedPending.attributionSource;
          }
        }
        if (res.isNewUser && effectiveRefCode) {
          savePendingReferralAttribution(effectiveRefCode, effectiveRefSource, true);
          await submitReferralAttribution({
            referralCode: effectiveRefCode,
            attributionSource: effectiveRefSource,
          });
        }
        setIsSuccess(true);
        onSuccess(res.uid, res.isNewUser || false);
      } else {
        if (!res.isCancelled && res.error) {
          setError(res.error);
        }
      }
    } catch (err: any) {
      console.error("Google Sign-In Exception:", err);
      setError(err?.message || "Google sign-in failed. Please try again.");
    } finally {
      setIsGoogleLoading(false);
      setLoading(false);
    }
  };

  const handleGoogleCredentialSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || googleContextLoading) return;

    const currentUser = auth.currentUser;
    if (!currentUser) {
      setError("Your Google sign-in session expired. Please sign in with Google again.");
      setMode("login");
      return;
    }

    const accountEmail = (currentUser.email || email || "").trim();
    if (!accountEmail) {
      setError("No email address was returned from Google. Please try another account.");
      return;
    }

    const needsPasswordLink = !hasPasswordProvider(currentUser);
    let finalUsername = googleExistingUsername;

    if (googleNeedsUsername) {
      const format = validateUsernameFormat(googleUsername);
      if (!format.valid) {
        setError(format.error || "Please choose a valid username.");
        setGoogleUsernameStatus("unavailable");
        setGoogleUsernameFeedback(format.error || "Invalid username.");
        return;
      }
      finalUsername = format.normalized;
    }

    if (needsPasswordLink) {
      if (!password || !confirmPassword) {
        setError("Please create and confirm a password for your account.");
        return;
      }
      if (!passwordStrength.isAcceptable) {
        setError(passwordStrength.error || "Please choose a stronger password.");
        return;
      }
      if (password !== confirmPassword) {
        setError("Passwords do not match.");
        return;
      }
    }

    if (!googleHasAgeConfirmed18 && !googleAgeConfirmed18) {
      setError("You must confirm that you are 18 or older to use SwapSkill.");
      return;
    }

    setError("");
    setInfo("");
    setLoading(true);

    try {
      if (googleNeedsUsername) {
        const availability = await checkUsernameAvailability(finalUsername, currentUser.uid);
        if (!availability.available) {
          setGoogleUsernameStatus("unavailable");
          const msg = availability.error || `Username "@${finalUsername}" is already taken.`;
          setGoogleUsernameFeedback(msg);
          setError(msg);
          return;
        }
        finalUsername = availability.normalized;
      }

      if (needsPasswordLink) {
        const linkResult = await linkEmailPasswordToCurrentUser({
          user: currentUser,
          email: accountEmail,
          password,
          reauthenticateGoogle: () => googleAuthService.reauthenticateCurrentGoogleUser(),
        });

        if (!linkResult.linked) {
          setError(linkResult.error || "Could not link password to your Google account.");
          return;
        }
      }

      const activeUid = (auth.currentUser || currentUser).uid;

      // Never store passwords or hashes in Firestore; store only public handle / non-secret metadata
      if (googleNeedsUsername && finalUsername) {
        safeLocalStorage.setItem(getPendingGoogleUsernameStorageKey(activeUid), finalUsername);
        let updatedExistingDoc = false;

        try {
          const primarySnap = await getDoc(doc(db, "users", activeUid));
          if (primarySnap.exists()) {
            await updateDoc(doc(db, "users", activeUid), {
              username: finalUsername,
              updatedAt: serverTimestamp(),
            });
            updatedExistingDoc = true;
          }
        } catch (err) {
          logWarn("auth.googleSetup.updatePrimaryUsername", err);
        }



        if (updatedExistingDoc) {
          safeLocalStorage.removeItem(getPendingGoogleUsernameStorageKey(activeUid));
          if (appCtx?.currentUserProfile && appCtx?.updateProfile) {
            void appCtx.updateProfile({ username: finalUsername });
          }
        }
      }

      await setDoc(
        doc(db, "users", activeUid, "private", "account"),
        {
          uid: activeUid,
          email: accountEmail,
          authProvider: "google+password",
          ...(googleNeedsUsername && finalUsername ? { pendingUsername: finalUsername } : {}),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      ).catch((err) => {
        logWarn("auth.googleSetup.privateAccountWrite", err);
      });

      if (!googleHasAgeConfirmed18 && googleAgeConfirmed18) {
        savePendingAge18Confirmation(activeUid);
        await recordUserAge18Confirmation(activeUid);
      }

      let effectiveRefCode = normalizeReferralCode(referralCode);
      let effectiveRefSource: ReferralAttributionSource = referralSource;
      if (!effectiveRefCode) {
        const storedPending = await getPendingReferralAttribution();
        if (storedPending?.referralCode) {
          effectiveRefCode = storedPending.referralCode;
          effectiveRefSource = storedPending.attributionSource;
        }
      }
      if (googleIsNewUser && effectiveRefCode) {
        savePendingReferralAttribution(effectiveRefCode, effectiveRefSource, true);
        const refResult = await submitReferralAttribution({
          referralCode: effectiveRefCode,
          attributionSource: effectiveRefSource,
          user: auth.currentUser || currentUser,
        });
        if (!refResult.ok && !refResult.retryable && effectiveRefSource === "manual_code") {
          setError(refResult.error || "Referral code could not be verified. Clear it or enter a valid code.");
          return;
        }
      }

      resetAuthFields();
      setGoogleSetupCompleted(true);
      setIsSuccess(true);

      if (appCtx?.refreshAuthVerification) {
        await appCtx.refreshAuthVerification();
      } else if (auth.currentUser) {
        await auth.currentUser.getIdToken(true);
      }

      onSuccess(activeUid, googleIsNewUser);
    } catch (err: any) {
      console.error("[AuthScreen] Google credential setup failed:", err);
      setError(err?.message || "Could not finish setting up your account. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setError("Please enter your email address.");
      return;
    }
    setError("");
    setInfo("");
    setLoading(true);

    try {
      await sendPasswordResetLink(auth, cleanEmail);
      setInfo(`Password reset link has been sent to ${cleanEmail}`);
      setMode("login");
    } catch (err: any) {
      console.error("Forgot password failed:", err);
      if (err?.code === "auth/invalid-email") {
        setError("Please enter a valid email address.");
      } else if (err?.code === "auth/too-many-requests") {
        setError("Too many reset requests. Please wait a moment and try again.");
      } else {
        setError("Failed to send password reset email. Please verify your address and try again.");
      }
    } finally {
      setLoading(false);
    }
  };

  const handleResendVerification = async () => {
    if (resending || resendCooldownSec > 0) return;
    setError("");
    setInfo("");
    setResending(true);
    try {
      const user = auth.currentUser;
      if (!user) {
        setError("No active user session. Please sign in again.");
        setMode("login");
        return;
      }
      await sendVerificationLink(user);
      setResendCooldownSec(RESEND_COOLDOWN_SECONDS);
      setInfo(`Verification email re-sent to ${user.email || email}.`);
    } catch (err: any) {
      console.error("Resend verification failed:", err);
      if (err?.code === "auth/too-many-requests") {
        setResendCooldownSec(RESEND_COOLDOWN_SECONDS);
        setError("Too many requests. Please wait a moment before sending another verification link.");
      } else {
        setError("Could not send verification email right now. Please try again shortly.");
      }
    } finally {
      setResending(false);
    }
  };

  const formContainerVariants = {
    hidden: { opacity: 0 },
    visible: {
      opacity: 1,
      transition: {
        staggerChildren: 0.04,
        delayChildren: 0.08,
      },
    },
  };

  const formItemVariants = {
    hidden: { opacity: 0, y: 10 },
    visible: {
      opacity: 1,
      y: 0,
      transition: { duration: 0.2, ease: "easeOut" },
    },
  };

  const displayEmail = auth.currentUser?.email || email;

  return (
    <div
      className="h-full w-full flex-1 flex flex-col justify-start sm:justify-center items-center px-4 sm:px-6 py-8 sm:py-12 swapskill-ambient-canvas text-[#15202E] font-sans overflow-y-auto overscroll-y-contain mobile-scroll relative touch-pan-y"
      style={{ WebkitOverflowScrolling: "touch", touchAction: "pan-y" }}
    >
      {/* Container Card */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-[400px] mx-auto my-auto flex flex-col bg-[#FFFFFF] border border-[#E2E8F0] rounded-3xl p-6 sm:p-8 shadow-[0_12px_36px_-10px_rgba(27,67,112,0.08)] relative z-10"
      >
        {/* Centered Logo & Header */}
        <div className="text-center mb-7 flex flex-col items-center">
          <div className="w-12 h-12 border border-[#E2E8F0] rounded-2xl overflow-hidden bg-[#FFFFFF] p-0.5 mb-3.5 shadow-[0_4px_12px_rgba(27,67,112,0.10)] ring-2 ring-[#E2E8F0]">
            <img
              src={logoImg}
              alt="SwapSkill Logo"
              className="w-full h-full object-cover rounded-[14px]"
              referrerPolicy="no-referrer"
            />
          </div>

          <h1 className="font-display font-bold text-[24px] text-[#15202E] tracking-[-0.025em] leading-tight">
            {mode === "signup"
              ? "Join SwapSkill"
              : mode === "forgot"
              ? "Reset password"
              : mode === "google_setup"
              ? "Secure your account"
              : mode === "verify"
              ? verifiedSuccess
                ? "Email verified"
                : "Check your inbox"
              : "Welcome back"}
          </h1>

          <p className="text-[13px] text-[#526275] mt-1 font-normal">
            {mode === "signup"
              ? "Create your account to start exchanging skills."
              : mode === "forgot"
              ? "We'll send a password reset link to your inbox."
              : mode === "google_setup"
              ? googleNeedsUsername
                ? "Choose a unique username and set a password for your Google account."
                : "Set a password so you can also sign in directly with email or username."
              : mode === "verify"
              ? verifiedSuccess
                ? "Your SwapSkill email has been confirmed."
                : "Verify your email address to unlock your SwapSkill account."
              : "Sign in to continue your skill exchanges."}
          </p>
        </div>

        {/* Error / Info Banners */}
        {error && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            className="mb-4 p-3 bg-[#FBF3F2] border border-[#EED6D5] rounded-xl flex items-start gap-2.5 text-xs text-[#B43C3A] font-medium"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#B43C3A]" />
            <span className="break-words text-[12px] leading-relaxed">{error}</span>
          </motion.div>
        )}
        {info && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            className="mb-4 p-3 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl flex items-start gap-2.5 text-xs text-[#15202E] font-medium"
          >
            <Check className="w-4 h-4 shrink-0 mt-0.5 text-[#15202E]" />
            <span className="text-[12px] leading-relaxed">{info}</span>
          </motion.div>
        )}

        {/* Google Post-OAuth Password + Unique Username Setup View */}
        {mode === "google_setup" ? (
          googleSetupCompleted ? (
            <motion.div
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              className="flex flex-col items-center text-center gap-4 py-3"
            >
              <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <p className="text-[14px] font-semibold text-[#15202E]">Account secured</p>
                <p className="text-[12.5px] text-[#526275]">
                  Your Google account and password are now linked to the same SwapSkill profile.
                </p>
              </div>
            </motion.div>
          ) : (
            <motion.form
              key="google-credential-setup"
              variants={formContainerVariants}
              initial="hidden"
              animate="visible"
              onSubmit={handleGoogleCredentialSetup}
              className="flex flex-col gap-4"
            >
              {/* Verified Google Email Summary */}
              <motion.div
                variants={formItemVariants}
                className="p-3 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl flex items-center justify-between gap-2.5"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#FFFFFF] border border-[#E2E8F0] flex items-center justify-center shrink-0 text-[#1B4370]">
                    <ShieldCheck className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-[#526275]">
                      Google account
                    </p>
                    <p className="text-[13px] font-semibold text-[#15202E] truncate">
                      {displayEmail}
                    </p>
                  </div>
                </div>
                {!googleNeedsUsername && googleExistingUsername && (
                  <span className="text-[11.5px] font-semibold text-[#1B4370] bg-[#FFFFFF] border border-[#E2E8F0] px-2.5 py-1 rounded-lg shrink-0">
                    @{googleExistingUsername}
                  </span>
                )}
              </motion.div>

              {googleContextLoading ? (
                <div className="py-6 flex flex-col items-center justify-center gap-2 text-[#526275] text-xs">
                  <Loader2 className="w-5 h-5 animate-spin text-[#1B4370]" />
                  <span>Checking account details...</span>
                </div>
              ) : (
                <>
                  {googleNeedsUsername && (
                    <motion.div variants={formItemVariants} className="flex flex-col gap-1.5">
                      <label htmlFor="google-setup-username" className="text-[12.5px] font-semibold text-[#15202E]">
                        Choose a unique username
                      </label>
                      <div className="relative">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#526275] text-[14px] font-semibold pointer-events-none">
                          @
                        </span>
                        <input
                          id="google-setup-username"
                          type="text"
                          autoComplete="username"
                          placeholder="yourhandle"
                          value={googleUsername}
                          onChange={(e) => {
                            const cleaned = e.target.value
                              .toLowerCase()
                              .replace(/^@+/, "")
                              .replace(/\s+/g, "");
                            setGoogleUsername(cleaned);
                            if (error) setError("");
                          }}
                          maxLength={30}
                          className="w-full h-11 pl-8 pr-10 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[14px] text-[#15202E] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 placeholder-[#7B8A9C] transition-all"
                          required
                        />
                        <div className="absolute right-3 top-1/2 -translate-y-1/2">
                          {googleUsernameStatus === "checking" && (
                            <Loader2 className="w-4 h-4 animate-spin text-[#1B4370]" />
                          )}
                          {googleUsernameStatus === "available" && (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          )}
                          {googleUsernameStatus === "unavailable" && (
                            <AlertTriangle className="w-4 h-4 text-[#B43C3A]" />
                          )}
                        </div>
                      </div>
                      {googleUsernameFeedback ? (
                        <p
                          className={`text-[11.5px] font-medium ${
                            googleUsernameStatus === "available"
                              ? "text-emerald-700"
                              : googleUsernameStatus === "unavailable"
                              ? "text-[#B43C3A]"
                              : "text-[#526275]"
                          }`}
                        >
                          {googleUsernameFeedback}
                        </p>
                      ) : (
                        <p className="text-[11px] text-[#7B8A9C]">
                          3–30 characters: lowercase letters, numbers, dots, or underscores.
                        </p>
                      )}
                    </motion.div>
                  )}

                  {!hasPasswordProvider(auth.currentUser) && (
                    <>
                      <motion.div variants={formItemVariants} className="flex flex-col gap-1.5">
                        <label htmlFor="google-setup-password" className="text-[12.5px] font-semibold text-[#15202E]">
                          Create password
                        </label>
                        <div className="relative">
                          <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526275]" />
                          <input
                            id="google-setup-password"
                            type={showPassword ? "text" : "password"}
                            autoComplete="new-password"
                            placeholder="At least 8 characters"
                            value={password}
                            onChange={(e) => {
                              setPassword(e.target.value);
                              if (error) setError("");
                            }}
                            className="w-full h-11 pl-10 pr-10 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[14px] text-[#15202E] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 placeholder-[#7B8A9C] transition-all"
                            required
                          />
                          <button
                            id="google-setup-password-toggle"
                            type="button"
                            onClick={() => setShowPassword(!showPassword)}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[#526275] hover:text-[#15202E] hover:bg-[#EBF1F8] cursor-pointer transition"
                            aria-label={showPassword ? "Hide password" : "Show password"}
                          >
                            {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>

                        {password.length > 0 && (
                          <div className="mt-1 space-y-2 p-2.5 bg-[#F7F9FC] border border-[#E2E8F0] rounded-xl">
                            <div className="flex items-center justify-between text-[11px] font-semibold">
                              <span className="text-[#526275]">Password strength</span>
                              <span
                                className={
                                  passwordStrength.score >= 3
                                    ? "text-emerald-700"
                                    : passwordStrength.score === 2
                                    ? "text-amber-700"
                                    : "text-[#B43C3A]"
                                }
                              >
                                {passwordStrength.label}
                              </span>
                            </div>
                            <div className="grid grid-cols-4 gap-1.5">
                              {[1, 2, 3, 4].map((seg) => (
                                <div
                                  key={seg}
                                  className={`h-1.5 rounded-full transition-colors ${
                                    passwordStrength.score >= seg
                                      ? passwordStrength.score >= 3
                                        ? "bg-emerald-600"
                                        : passwordStrength.score === 2
                                        ? "bg-amber-500"
                                        : "bg-[#B43C3A]"
                                      : "bg-[#E2E8F0]"
                                  }`}
                                />
                              ))}
                            </div>
                            <div className="grid grid-cols-2 gap-x-2 gap-y-1 pt-0.5">
                              {passwordStrength.requirements.slice(0, 4).map((req) => (
                                <div
                                  key={req.id}
                                  className={`flex items-center gap-1.5 text-[11px] ${
                                    req.met ? "text-emerald-700 font-medium" : "text-[#526275]"
                                  }`}
                                >
                                  <Check className={`w-3 h-3 shrink-0 ${req.met ? "opacity-100" : "opacity-30"}`} />
                                  <span className="truncate">{req.label}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </motion.div>

                      <motion.div variants={formItemVariants} className="flex flex-col gap-1.5">
                        <label htmlFor="google-setup-confirm-password" className="text-[12.5px] font-semibold text-[#15202E]">
                          Confirm password
                        </label>
                        <div className="relative">
                          <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526275]" />
                          <input
                            id="google-setup-confirm-password"
                            type={showConfirmPassword ? "text" : "password"}
                            autoComplete="new-password"
                            placeholder="Re-enter your password"
                            value={confirmPassword}
                            onChange={(e) => {
                              setConfirmPassword(e.target.value);
                              if (error) setError("");
                            }}
                            className="w-full h-11 pl-10 pr-10 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[14px] text-[#15202E] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 placeholder-[#7B8A9C] transition-all"
                            required
                          />
                          <button
                            id="google-setup-confirm-password-toggle"
                            type="button"
                            onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[#526275] hover:text-[#15202E] hover:bg-[#EBF1F8] cursor-pointer transition"
                            aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                          >
                            {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                        {confirmPassword.length > 0 && confirmPassword !== password && (
                          <p className="text-[11.5px] text-[#B43C3A] font-medium">
                            Passwords do not match yet.
                          </p>
                        )}
                      </motion.div>
                    </>
                  )}

                  {googleIsNewUser && (
                    <motion.div variants={formItemVariants} className="flex flex-col gap-1.5">
                      <label className="text-[12.5px] font-semibold text-[#15202E]">
                        Referral Code (Optional)
                      </label>
                      <div className="relative">
                        <Tag className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526275]" />
                        <input
                          id="google-setup-referral-input"
                          type="text"
                          autoCapitalize="characters"
                          autoComplete="off"
                          maxLength={32}
                          placeholder="e.g. CAMPUS2025"
                          value={referralCode}
                          onChange={(e) => {
                            referralEditedManuallyRef.current = true;
                            setReferralCode(sanitizeReferralInput(e.target.value));
                            setReferralSource("manual_code");
                          }}
                          className="w-full h-11 pl-10 pr-4 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[14px] uppercase tracking-wider text-[#15202E] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 placeholder-[#7B8A9C] transition-all"
                        />
                      </div>
                    </motion.div>
                  )}

                  {!googleHasAgeConfirmed18 && (
                    <motion.label
                      variants={formItemVariants}
                      htmlFor="auth-google-age-18-checkbox"
                      className="flex items-start gap-2.5 rounded-xl border border-[#E2E8F0] bg-[#F7F9FC] px-3 py-2.5 cursor-pointer select-none"
                    >
                      <input
                        id="auth-google-age-18-checkbox"
                        type="checkbox"
                        checked={googleAgeConfirmed18}
                        onChange={(e) => {
                          setGoogleAgeConfirmed18(e.target.checked);
                          if (error) setError("");
                        }}
                        className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] text-[#1B4370] focus:ring-[#1B4370] cursor-pointer"
                        required
                      />
                      <span className="text-[12.5px] font-medium text-[#15202E] leading-snug">
                        I am 18 or older
                      </span>
                    </motion.label>
                  )}

                  <motion.div variants={formItemVariants} className="mt-1 flex flex-col gap-2">
                    <button
                      id="google-setup-submit-btn"
                      type="submit"
                      disabled={loading || (googleNeedsUsername && googleUsernameStatus === "checking")}
                      className="w-full ss-btn ss-btn-primary ss-btn-lg"
                    >
                      {loading ? (
                        <span className="flex items-center gap-2">
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Securing account...</span>
                        </span>
                      ) : (
                        <span className="flex items-center gap-1.5">
                          <span>Save & continue</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </span>
                      )}
                    </button>

                    <button
                      id="google-setup-switch-account-btn"
                      type="button"
                      disabled={loading}
                      onClick={() => {
                        void googleAuthService.signOut();
                        void signOut(auth).catch((signOutErr) => {
                          logWarn("auth.googleSetup.signOut", signOutErr);
                        });
                        resetAuthFields();
                        setGoogleUsername("");
                        setGoogleUsernameStatus("idle");
                        setGoogleUsernameFeedback("");
                        setError("");
                        setInfo("");
                        setMode("login");
                      }}
                      className="min-h-[38px] inline-flex items-center justify-center gap-1.5 rounded-xl hover:bg-[#EBF1F8] px-3 text-[12px] text-[#526275] hover:text-[#15202E] transition cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Use a different account</span>
                    </button>
                  </motion.div>
                </>
              )}
            </motion.form>
          )
        ) : mode === "verify" ? (
          verifiedSuccess ? (
            <motion.div
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              className="flex flex-col items-center text-center gap-4 py-2"
            >
              <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <p className="text-[14px] font-semibold text-[#15202E]">
                  {displayEmail || "Your email"} is confirmed
                </p>
                <p className="text-[12.5px] text-[#526275]">
                  Taking you into SwapSkill now...
                </p>
              </div>
              <button
                id="auth-verify-continue-btn"
                type="button"
                onClick={() => {
                  if (auth.currentUser) {
                    if (appCtx?.refreshAuthVerification) {
                      void appCtx.refreshAuthVerification();
                    }
                    onSuccess(auth.currentUser.uid, isNewSignupSession);
                  }
                }}
                className="w-full ss-btn ss-btn-primary ss-btn-lg"
              >
                <span>Continue to SwapSkill</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </motion.div>
          ) : (
            <div className="flex flex-col gap-4 text-center">
              <div className="mx-auto w-12 h-12 rounded-2xl bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center text-[#1B4370]">
                <Mail className="w-5 h-5" />
              </div>

              <p className="text-[#526275] text-[13px] leading-relaxed">
                We sent a verification link to{" "}
                <span className="text-[#15202E] font-semibold break-all">
                  {displayEmail}
                </span>
                . Open the link in your inbox, then return here to continue.
              </p>

              <button
                id="auth-verify-refresh-btn"
                type="button"
                onClick={() => void checkVerificationStatus(false)}
                disabled={loading}
                className="w-full ss-btn ss-btn-primary ss-btn-lg"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                <span>{loading ? "Checking status..." : "I've verified my email"}</span>
              </button>

              <div className="flex flex-col gap-2 mt-1">
                <button
                  id="auth-resend-email-btn"
                  type="button"
                  onClick={() => void handleResendVerification()}
                  disabled={resending || resendCooldownSec > 0}
                  className="min-h-[38px] inline-flex items-center justify-center rounded-xl hover:bg-[#EBF1F8] px-3 text-[13px] text-[#1B4370] hover:text-[#133154] disabled:text-[#7B8A9C] disabled:hover:bg-transparent transition font-semibold cursor-pointer disabled:cursor-not-allowed"
                >
                  {resending
                    ? "Sending verification link..."
                    : resendCooldownSec > 0
                    ? `Resend verification email in ${resendCooldownSec}s`
                    : "Resend verification email"}
                </button>
                <button
                  id="auth-verify-cancel-btn"
                  type="button"
                  onClick={() => {
                    void signOut(auth).catch((signOutErr) => {
                      console.warn("[AuthScreen] Sign-out while leaving verify screen failed:", signOutErr);
                    });
                    resetAuthFields();
                    setError("");
                    setInfo("");
                    setResendCooldownSec(0);
                    setMode("login");
                  }}
                  className="min-h-[36px] inline-flex items-center justify-center rounded-xl hover:bg-[#EBF1F8] px-3 text-xs text-[#526275] hover:text-[#15202E] transition border-t border-[#E2E8F0] pt-3.5 cursor-pointer"
                >
                  Sign in with another account
                </button>
              </div>
            </div>
          )
        ) : mode === "forgot" ? (
          /* Forgot Password */
          <form onSubmit={handleForgotPassword} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <label className="text-[12.5px] font-semibold text-[#15202E]">Email address</label>
              <div className="relative">
                <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526275]" />
                <input
                  id="forgot-email-input"
                  type="email"
                  placeholder="name@domain.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full h-11 pl-10 pr-4 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[14px] text-[#15202E] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 placeholder-[#7B8A9C] transition-all"
                  required
                />
              </div>
            </div>

            <button
              id="auth-forgot-send-btn"
              type="submit"
              disabled={loading}
              className="w-full ss-btn ss-btn-primary ss-btn-lg mt-1"
            >
              {loading ? "Sending..." : "Send reset link"}
            </button>

            <button
              id="auth-forgot-back-btn"
              type="button"
              onClick={() => {
                setError("");
                setInfo("");
                setMode("login");
              }}
              className="w-full ss-btn ss-btn-tertiary ss-btn-md text-[#15202E] hover:text-[#133154]"
            >
              Back to sign in
            </button>
          </form>
        ) : mode === "signup" ? (
          /* Native Firebase Email Link Signup Flow */
          <motion.form
            key="firebase-signup"
            variants={formContainerVariants}
            initial="hidden"
            animate="visible"
            onSubmit={handleEmailAuth}
            className="flex flex-col gap-4"
          >
            <motion.div variants={formItemVariants} className="flex flex-col gap-1.5">
              <label className="text-[12.5px] font-semibold text-[#15202E]">Email address</label>
              <div className="relative">
                <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526275]" />
                <input
                  id="auth-email-input"
                  type="email"
                  autoComplete="email"
                  placeholder="name@domain.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full h-11 pl-10 pr-4 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[14px] text-[#15202E] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 placeholder-[#7B8A9C] transition-all"
                  required
                />
              </div>
            </motion.div>

            <motion.div variants={formItemVariants} className="flex flex-col gap-1.5">
              <label className="text-[12.5px] font-semibold text-[#15202E]">Password</label>
              <div className="relative">
                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526275]" />
                <input
                  id="auth-password-input"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  minLength={8}
                  className="w-full h-11 pl-10 pr-10 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[14px] text-[#15202E] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 placeholder-[#7B8A9C] transition-all"
                  required
                />
                <button
                  id="auth-password-toggle"
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[#526275] hover:text-[#15202E] hover:bg-[#EBF1F8] cursor-pointer transition"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {password.length > 0 && (
                <div className="mt-1 space-y-2 p-2.5 bg-[#F7F9FC] border border-[#E2E8F0] rounded-xl">
                  <div className="flex items-center justify-between text-[11px] font-semibold">
                    <span className="text-[#526275]">Password strength</span>
                    <span
                      className={
                        passwordStrength.score >= 3
                          ? "text-emerald-700"
                          : passwordStrength.score === 2
                          ? "text-amber-700"
                          : "text-[#B43C3A]"
                      }
                    >
                      {passwordStrength.label}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    {[1, 2, 3, 4].map((seg) => (
                      <div
                        key={seg}
                        className={`h-1.5 rounded-full transition-colors ${
                          passwordStrength.score >= seg
                            ? passwordStrength.score >= 3
                              ? "bg-emerald-600"
                              : passwordStrength.score === 2
                              ? "bg-amber-500"
                              : "bg-[#B43C3A]"
                            : "bg-[#E2E8F0]"
                        }`}
                      />
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-x-2 gap-y-1 pt-0.5">
                    {passwordStrength.requirements.slice(0, 4).map((req) => (
                      <div
                        key={req.id}
                        className={`flex items-center gap-1.5 text-[11px] ${
                          req.met ? "text-emerald-700 font-medium" : "text-[#526275]"
                        }`}
                      >
                        <Check className={`w-3 h-3 shrink-0 ${req.met ? "opacity-100" : "opacity-30"}`} />
                        <span className="truncate">{req.label}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </motion.div>

            <motion.div variants={formItemVariants} className="flex flex-col gap-1.5">
              <label className="text-[12.5px] font-semibold text-[#15202E]">Confirm password</label>
              <div className="relative">
                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526275]" />
                <input
                  id="auth-confirm-password-input"
                  type={showConfirmPassword ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder="Re-enter your password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  minLength={8}
                  className="w-full h-11 pl-10 pr-10 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[14px] text-[#15202E] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 placeholder-[#7B8A9C] transition-all"
                  required
                />
                <button
                  id="auth-confirm-password-toggle"
                  type="button"
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[#526275] hover:text-[#15202E] hover:bg-[#EBF1F8] cursor-pointer transition"
                  aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                >
                  {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {confirmPassword.length > 0 && confirmPassword !== password && (
                <p className="text-[11.5px] text-[#B43C3A] font-medium">
                  Passwords do not match yet.
                </p>
              )}
            </motion.div>

            <motion.div variants={formItemVariants} className="flex flex-col gap-1.5">
              <label className="text-[12.5px] font-semibold text-[#15202E]">
                Referral Code (Optional)
              </label>
              <div className="relative">
                <Tag className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526275]" />
                <input
                  id="auth-referral-code-input"
                  type="text"
                  autoCapitalize="characters"
                  autoComplete="off"
                  maxLength={32}
                  placeholder="e.g. CAMPUS2025"
                  value={referralCode}
                  onChange={(e) => {
                    referralEditedManuallyRef.current = true;
                    setReferralCode(sanitizeReferralInput(e.target.value));
                    setReferralSource("manual_code");
                  }}
                  className="w-full h-11 pl-10 pr-4 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[14px] uppercase tracking-wider text-[#15202E] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 placeholder-[#7B8A9C] transition-all"
                />
              </div>
            </motion.div>

            <motion.label
              variants={formItemVariants}
              htmlFor="auth-signup-age-18-checkbox"
              className="flex items-start gap-2.5 rounded-xl border border-[#E2E8F0] bg-[#F7F9FC] px-3 py-2.5 cursor-pointer select-none"
            >
              <input
                id="auth-signup-age-18-checkbox"
                type="checkbox"
                checked={ageConfirmed18}
                onChange={(e) => {
                  setAgeConfirmed18(e.target.checked);
                  if (error) setError("");
                }}
                className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] text-[#1B4370] focus:ring-[#1B4370] cursor-pointer"
                required
              />
              <span className="text-[12.5px] font-medium text-[#15202E] leading-snug">
                I am 18 or older
              </span>
            </motion.label>

            <motion.div variants={formItemVariants} className="mt-1">
              <button
                id="auth-submit-btn"
                type="submit"
                disabled={loading || isSuccess}
                className="w-full ss-btn ss-btn-primary ss-btn-lg"
              >
                {loading ? (
                  <span className="opacity-80 font-medium">Creating account...</span>
                ) : (
                  <span className="flex items-center gap-1.5">
                    Create account
                    <ArrowRight className="w-3.5 h-3.5" />
                  </span>
                )}
              </button>
              <p className="text-[11px] text-[#526275] text-center leading-relaxed mt-2">
                By creating an account, you agree to SwapSkill&apos;s{" "}
                <a
                  href="/terms"
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    navigateToLegalRoute("/terms");
                  }}
                  className="font-medium text-[#1B4370] hover:underline"
                >
                  Terms
                </a>
                ,{" "}
                <a
                  href="/privacy"
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    navigateToLegalRoute("/privacy");
                  }}
                  className="font-medium text-[#1B4370] hover:underline"
                >
                  Privacy Policy
                </a>
                , and{" "}
                <a
                  href="/community-guidelines"
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    navigateToLegalRoute("/community-guidelines");
                  }}
                  className="font-medium text-[#1B4370] hover:underline"
                >
                  Community Guidelines
                </a>
                .
              </p>
            </motion.div>

            {/* Divider */}
            <motion.div variants={formItemVariants} className="relative my-1.5 flex items-center justify-center select-none">
              <span className="absolute inset-x-0 h-px bg-[#EBF1F8]"></span>
              <span className="relative px-3 bg-[#FFFFFF] text-[11.5px] font-medium text-[#7B8A9C]">
                or continue with
              </span>
            </motion.div>

            {/* Google Button */}
            <motion.div variants={formItemVariants}>
              <button
                id="auth-google-btn"
                type="button"
                onClick={handleGoogleLogin}
                disabled={isGoogleLoading || isSuccess}
                className="w-full ss-btn ss-btn-secondary ss-btn-lg !bg-[#FFFFFF] hover:!bg-[#EBF1F8] gap-2.5"
              >
                {isGoogleLoading ? (
                  <div className="flex items-center gap-2 text-[#526275]">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Connecting...</span>
                  </div>
                ) : (
                  <>
                    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24">
                      <path
                        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                        fill="#4285F4"
                      />
                      <path
                        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                        fill="#34A853"
                      />
                      <path
                        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                        fill="#FBBC05"
                      />
                      <path
                        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                        fill="#EA4335"
                      />
                    </svg>
                    <span>Continue with Google</span>
                  </>
                )}
              </button>
            </motion.div>

            {/* Mode Switch */}
            <motion.div variants={formItemVariants} className="text-center mt-2">
              <button
                id="auth-mode-switch-btn"
                type="button"
                onClick={() => {
                  setMode("login");
                  resetAuthFields();
                  setError("");
                  setInfo("");
                }}
                className="text-[12.5px] text-[#526275] hover:text-[#15202E] transition font-normal cursor-pointer"
              >
                <span>
                  Already have an account? <span className="text-[#15202E] font-semibold ml-1">Sign in</span>
                </span>
              </button>
            </motion.div>
          </motion.form>
        ) : (
          /* Login */
          <motion.form
            variants={formContainerVariants}
            initial="hidden"
            animate="visible"
            onSubmit={handleEmailAuth}
            className="flex flex-col gap-4"
          >
            {/* Email or Username Field */}
            <motion.div variants={formItemVariants} className="flex flex-col gap-1.5">
              <label className="text-[12.5px] font-semibold text-[#15202E]">
                Email or username
              </label>
              <div className="relative">
                {!email.includes("@") && email.length > 0 ? (
                  <User className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526275]" />
                ) : (
                  <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526275]" />
                )}
                <input
                  id="auth-email-input"
                  type="text"
                  placeholder="name@domain.com or username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full h-11 pl-10 pr-4 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[14px] text-[#15202E] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 placeholder-[#7B8A9C] transition-all"
                  required
                />
              </div>
            </motion.div>

            {/* Password Field */}
            <motion.div variants={formItemVariants} className="flex flex-col gap-1.5">
              <div className="flex justify-between items-center">
                <label className="text-[12.5px] font-semibold text-[#15202E]">Password</label>
                <button
                  id="auth-to-forgot-btn"
                  type="button"
                  onClick={() => {
                    setError("");
                    setInfo("");
                    setMode("forgot");
                  }}
                  className="text-[12px] text-[#15202E] hover:text-[#133154] font-medium cursor-pointer transition-colors"
                >
                  Forgot password?
                </button>
              </div>
              <div className="relative">
                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526275]" />
                <input
                  id="auth-password-input"
                  type={showPassword ? "text" : "password"}
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full h-11 pl-10 pr-10 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-[14px] text-[#15202E] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 placeholder-[#7B8A9C] transition-all"
                  required
                />
                <button
                  id="auth-password-toggle"
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[#526275] hover:text-[#15202E] hover:bg-[#EBF1F8] cursor-pointer transition"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </motion.div>

            {/* Submit Button */}
            <motion.div variants={formItemVariants} className="mt-1">
              <button
                id="auth-submit-btn"
                type="submit"
                disabled={loading || isSuccess}
                className="w-full ss-btn ss-btn-primary ss-btn-lg"
              >
                {isSuccess ? (
                  <span className="flex items-center gap-2">
                    <Check className="w-4 h-4" />
                    <span>Signed in</span>
                  </span>
                ) : loading ? (
                  <span className="opacity-80 font-medium">Signing in...</span>
                ) : (
                  <span className="flex items-center gap-1.5">
                    Sign in
                    <ArrowRight className="w-3.5 h-3.5" />
                  </span>
                )}
              </button>
            </motion.div>

            {/* Divider */}
            <motion.div variants={formItemVariants} className="relative my-1.5 flex items-center justify-center select-none">
              <span className="absolute inset-x-0 h-px bg-[#EBF1F8]"></span>
              <span className="relative px-3 bg-[#FFFFFF] text-[11.5px] font-medium text-[#7B8A9C]">
                or continue with
              </span>
            </motion.div>

            {/* Google Button */}
            <motion.div variants={formItemVariants}>
              <button
                id="auth-google-btn"
                type="button"
                onClick={handleGoogleLogin}
                disabled={isGoogleLoading || isSuccess}
                className="w-full ss-btn ss-btn-secondary ss-btn-lg !bg-[#FFFFFF] hover:!bg-[#EBF1F8] gap-2.5"
              >
                {isGoogleLoading ? (
                  <div className="flex items-center gap-2 text-[#526275]">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Connecting...</span>
                  </div>
                ) : (
                  <>
                    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24">
                      <path
                        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                        fill="#4285F4"
                      />
                      <path
                        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                        fill="#34A853"
                      />
                      <path
                        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                        fill="#FBBC05"
                      />
                      <path
                        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                        fill="#EA4335"
                      />
                    </svg>
                    <span>Continue with Google</span>
                  </>
                )}
              </button>
            </motion.div>

            {/* Mode Switch */}
            <motion.div variants={formItemVariants} className="text-center mt-2">
              <button
                id="auth-mode-switch-btn"
                type="button"
                onClick={() => {
                  setMode("signup");
                  resetAuthFields();
                  setError("");
                  setInfo("");
                }}
                className="text-[12.5px] text-[#526275] hover:text-[#15202E] transition font-normal cursor-pointer"
              >
                <span>
                  New to SwapSkill? <span className="text-[#15202E] font-semibold ml-1">Create account</span>
                </span>
              </button>
            </motion.div>
          </motion.form>
        )}

        {/* Legal & Trust Center Public Links */}
        <nav
          aria-label="SwapSkill legal and safety links"
          className="mt-6 pt-4 border-t border-[#E2E8F0] flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-[11.5px] text-[#526275]"
        >
          {[
            { label: "Terms", path: "/terms" },
            { label: "Privacy", path: "/privacy" },
            { label: "Community Guidelines", path: "/community-guidelines" },
            { label: "Cookies", path: "/cookies" },
            { label: "Safety", path: "/safety" },
            { label: "Data Deletion", path: "/data-deletion" },
            { label: "IP Policy", path: "/intellectual-property" },
            { label: "Legal Support", path: "/legal" },
          ].map((link) => (
            <a
              key={link.path}
              href={link.path}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                navigateToLegalRoute(link.path);
              }}
              className="hover:text-[#1B4370] hover:underline transition-colors py-0.5"
            >
              {link.label}
            </a>
          ))}
        </nav>
      </motion.div>
    </div>
  );
}
