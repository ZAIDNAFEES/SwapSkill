import React, { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import { 
  X, 
  AlertTriangle, 
  AlertCircle,
  Loader2, 
  Check,
  CheckCircle2, 
  Trash2, 
  LogOut, 
  User 
} from "lucide-react";
import { 
  doc, 
  setDoc,
  serverTimestamp,
} from "firebase/firestore";
import { signOut } from "firebase/auth";
import { db, auth } from "../firebase";
import { useApp } from "../context/AppContext";
import { UserAvatar } from "./UserAvatar";
import { safeLocalStorage } from "../utils/safeStorage";
import { useBackHandler } from "../utils/navigationManager";
import { logWarn } from "../utils/logger";
import { pushNotificationService } from "../services/mobile/pushNotificationService";
import { callSignalingService } from "../services/callSignalingService";

// Sleek Meta/WhatsApp-grade feedback capsule (top-center, non-blocking, unified dark glass)
export function PremiumToast({
  message,
  type = "info",
  onClose,
}: {
  message: string;
  type?: "success" | "error" | "info";
  onClose: () => void;
}) {
  useEffect(() => {
    const duration = type === "error" ? 3800 : 2500;
    const t = setTimeout(onClose, duration);
    return () => clearTimeout(t);
  }, [message, type, onClose]);

  const isError = type === "error";
  const isSuccess = type === "success";

  return (
    <motion.div
      initial={{ opacity: 0, y: -14, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -10, scale: 0.96 }}
      transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
      onClick={onClose}
      role="status"
      aria-live="polite"
      className={`fixed top-[max(env(safe-area-inset-top,0px)+14px,16px)] inset-x-0 mx-auto w-fit max-w-[calc(100vw-2rem)] z-[99995] flex items-center gap-2.5 pl-3 pr-3.5 py-2 rounded-full bg-[#1B4370]/95 text-[#FFFFFF] backdrop-blur-xl shadow-[0_12px_32px_-8px_rgba(27,67,112,0.5)] cursor-pointer select-none border ${
        isError ? "border-[#B43C3A]/50" : "border-white/12"
      }`}
    >
      {isError ? (
        <span className="w-4 h-4 rounded-full bg-[#B43C3A]/25 text-[#F2B8B7] flex items-center justify-center shrink-0">
          <AlertCircle size={12} strokeWidth={2.4} />
        </span>
      ) : isSuccess ? (
        <span className="w-4 h-4 rounded-full bg-[#1B4370]/35 text-[#C8D4BC] flex items-center justify-center shrink-0">
          <Check size={11} strokeWidth={2.75} />
        </span>
      ) : (
        <span className="w-4 h-4 rounded-full bg-[#A88348]/25 text-[#E8D5B5] flex items-center justify-center shrink-0">
          <Check size={11} strokeWidth={2.6} />
        </span>
      )}
      <span className="text-[12.5px] font-medium tracking-[-0.01em] text-[#FFFFFF] leading-snug">
        {message}
      </span>
      {isError && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          className="ml-0.5 w-5 h-5 rounded-full hover:bg-white/10 text-[#7B8A9C] hover:text-white flex items-center justify-center transition cursor-pointer shrink-0"
          aria-label="Dismiss notification"
        >
          <X size={12} />
        </button>
      )}
    </motion.div>
  );
}

// 1. LOGOUT CONFIRMATION BOTTOM SHEET
interface LogoutConfirmSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

export function LogoutConfirmSheet({ isOpen, onClose }: LogoutConfirmSheetProps) {
  const { currentUserProfile, setShowLogoutConfirm } = useApp();
  const [loading, setLoading] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Back button interception
  useBackHandler(isOpen, () => {
    onClose();
  });

  // Focus management
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isOpen) {
      setTimeout(() => {
        cancelButtonRef.current?.focus();
      }, 50);
    }
  }, [isOpen]);

  // Keyboard navigation
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  // Handle Sign Out Process
  const handleSignOut = async () => {
    if (loading) return;
    setLoading(true);
    try {
      // 1. Clear cached user session & local storage
      safeLocalStorage.removeItem("swap_cache_user_profile");
      safeLocalStorage.removeItem("swap_cache_profiles_map");
      safeLocalStorage.removeItem("swap_cache_messages_map");
      
      // 2. Clear call/online presence & detach device push token while auth credentials are still valid
      const signingOutUid = auth.currentUser?.uid;
      if (signingOutUid) {
        await setDoc(
          doc(db, "userPresence", signingOutUid),
          {
            id: signingOutUid,
            userId: signingOutUid,
            status: "offline",
            lastSeen: serverTimestamp(),
          },
          { merge: true }
        ).catch((err) => {
          logWarn("auth.logout.presenceWrite", err);
        });
      }
      await callSignalingService.setUserInCallPresence(signingOutUid, false).catch((err) => {
        logWarn("auth.logout.callPresence", err);
      });
      await pushNotificationService.unregisterOrLogout(signingOutUid).catch((err) => {
        logWarn("auth.logout.pushUnregister", err);
      });

      // 3. Clear temporary states and navigate
      // Firebase auth signout
      await signOut(auth);

      // Force-reload the browser state to clear memory structures
      window.location.href = "/";
    } catch (err) {
      console.error("Logout failed:", err);
      setToastMsg("Couldn't sign out. Please try again.");
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <>
      <AnimatePresence>
        <div className="fixed inset-0 z-[150] overflow-hidden select-none">
          {/* Backdrop blur glassmorphism */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={() => {
              if (!loading) onClose();
            }}
            className="absolute inset-0 bg-[#1B4370]/50 backdrop-blur-[4px] cursor-pointer"
          />

          {/* Bottom Sheet Modal Container */}
          <div className="absolute inset-x-0 bottom-0 flex justify-center p-4" style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 16px)" }}>
            <motion.div
              initial={{ y: "100%", opacity: 0.5 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: "100%", opacity: 0.5 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="w-full max-w-md bg-[#FFFFFF] border border-[#E2E8F0] rounded-[24px] shadow-[0_24px_60px_rgba(27,67,112,0.20)] p-6 pb-7 flex flex-col gap-5 relative"
            >
              {/* Swipe handle */}
              <div 
                onClick={onClose}
                className="w-10 h-1 bg-[#CBD5E1] rounded-full mx-auto -mt-1.5 mb-1 cursor-pointer hover:bg-[#7B8A9C] transition" 
              />

              {/* Title & Description */}
              <div className="flex flex-col gap-1.5 text-center">
                <h3 className="font-display font-bold text-lg text-[#15202E]">Sign out?</h3>
                <p className="text-[13px] text-[#526275] leading-relaxed max-w-[300px] mx-auto">
                  You'll need to sign in again to access your SwapSkill account.
                </p>
              </div>

              {/* Current Account Profile Info Card */}
              {currentUserProfile && (
                <div className="flex items-center gap-3.5 bg-[#EBF1F8] border border-[#E2E8F0] p-3.5 rounded-2xl">
                  <UserAvatar
                    user={currentUserProfile}
                    userId={currentUserProfile.uid}
                    name={currentUserProfile.fullName}
                    className="w-11 h-11 border border-[#FFFFFF]"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-[#15202E] truncate leading-snug">{currentUserProfile.fullName}</p>
                    <p className="text-xs text-[#526275] truncate">@{currentUserProfile.username}</p>
                  </div>
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex flex-col gap-2.5">
                <motion.button
                  whileTap={{ scale: 0.98 }}
                  disabled={loading}
                  onClick={handleSignOut}
                  className="w-full ss-btn ss-btn-destructive ss-btn-lg !h-12"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-white" />
                      <span>Signing out...</span>
                    </>
                  ) : (
                    <>
                      <LogOut size={15} />
                      <span>Sign Out</span>
                    </>
                  )}
                </motion.button>

                <motion.button
                  ref={cancelButtonRef}
                  whileTap={{ scale: 0.98 }}
                  disabled={loading}
                  onClick={onClose}
                  className="w-full ss-btn ss-btn-secondary ss-btn-lg !h-12"
                >
                  Cancel
                </motion.button>
              </div>
            </motion.div>
          </div>
        </div>
      </AnimatePresence>

      {/* Premium Failure Toast */}
      <AnimatePresence>
        {toastMsg && (
          <PremiumToast message={toastMsg} type="error" onClose={() => setToastMsg(null)} />
        )}
      </AnimatePresence>
    </>
  );
}


// 2. ACCOUNT LIFECYCLE BOTTOM SHEET (DEACTIVATE OR PERMANENTLY DELETE)
interface DeleteAccountConfirmSheetProps {
  isOpen: boolean;
  onClose: () => void;
  initialAction?: import("../utils/accountLifecycle").AccountLifecycleAction;
}

export function DeleteAccountConfirmSheet({
  isOpen,
  onClose,
  initialAction = "delete",
}: DeleteAccountConfirmSheetProps) {
  const { currentUserProfile } = useApp();
  const [actionMode, setActionMode] = useState<
    import("../utils/accountLifecycle").AccountLifecycleAction
  >(initialAction);
  const [step, setStep] = useState<"reauth" | "confirm">("reauth");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [reauthLoading, setReauthLoading] = useState(false);
  const [reauthError, setReauthError] = useState<string | null>(null);

  const [confirmText, setConfirmText] = useState("");
  const [loading, setLoading] = useState(false);
  const [progressStage, setProgressStage] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [isSuccess, setIsSuccess] = useState<
    false | "deactivated" | "deleted"
  >(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const passwordInputRef = useRef<HTMLInputElement>(null);
  const confirmInputRef = useRef<HTMLInputElement>(null);

  useBackHandler(isOpen, () => {
    if (!loading && !reauthLoading && !isSuccess) onClose();
  });

  useEffect(() => {
    if (isOpen) {
      setActionMode(initialAction);
      setStep("reauth");
      setPassword("");
      setShowPassword(false);
      setReauthLoading(false);
      setReauthError(null);
      setConfirmText("");
      setLoading(false);
      setProgressStage("");
      setActionError(null);
      setIsSuccess(false);
      setToastMsg(null);
      setTimeout(() => {
        passwordInputRef.current?.focus();
      }, 80);
    }
  }, [isOpen, initialAction]);

  useEffect(() => {
    if (isOpen && step === "confirm" && actionMode === "delete") {
      setTimeout(() => {
        confirmInputRef.current?.focus();
      }, 80);
    }
  }, [isOpen, step, actionMode]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !loading && !reauthLoading && !isSuccess) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, loading, reauthLoading, isSuccess, onClose]);

  const handleSwitchMode = (
    nextMode: import("../utils/accountLifecycle").AccountLifecycleAction
  ) => {
    if (loading || reauthLoading || isSuccess) return;
    setActionMode(nextMode);
    setActionError(null);
    setConfirmText("");
  };

  const handleVerifyPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (reauthLoading || loading) return;

    setReauthError(null);
    if (!password) {
      setReauthError("Enter your current SwapSkill password to continue.");
      return;
    }

    setReauthLoading(true);
    try {
      const { reauthenticateWithAccountPassword } = await import(
        "../utils/accountLifecycle"
      );
      const res = await reauthenticateWithAccountPassword(
        password,
        auth.currentUser
      );
      if (!res.success) {
        setReauthError(
          res.error || "Incorrect password. Please check and try again."
        );
        setReauthLoading(false);
        return;
      }
      setPassword("");
      setReauthError(null);
      setActionError(null);
      setStep("confirm");
    } catch (err: any) {
      logWarn("account.sheet.reauth", err);
      setReauthError(
        err?.message || "Could not verify your password. Please try again."
      );
    } finally {
      setReauthLoading(false);
    }
  };

  const handleDeactivateAccount = async () => {
    if (loading || isSuccess) return;
    setLoading(true);
    setActionError(null);
    setProgressStage("Pausing account & clearing active presence...");

    try {
      const { deactivateUserAccount } = await import(
        "../utils/accountLifecycle"
      );
      const result = await deactivateUserAccount();
      if (!result.success) {
        if (result.requiresRecentLogin) {
          setStep("reauth");
          setReauthError(
            result.error ||
              "For your security, verify your password again before deactivating."
          );
        } else {
          const msg =
            result.error || "Couldn't deactivate account. Please try again.";
          setActionError(msg);
          setToastMsg(msg);
        }
        setLoading(false);
        setProgressStage("");
        return;
      }

      setIsSuccess("deactivated");
      setTimeout(() => {
        window.location.href = "/";
      }, 1500);
    } catch (err: any) {
      logWarn("account.sheet.deactivate", err);
      const msg =
        err?.message || "Couldn't deactivate account. Please try again.";
      setActionError(msg);
      setToastMsg(msg);
      setLoading(false);
      setProgressStage("");
    }
  };

  const handleDeleteAccount = async () => {
    if (confirmText !== "DELETE" || loading || isSuccess) return;
    setLoading(true);
    setActionError(null);
    setProgressStage("Preparing permanent deletion...");

    try {
      const { permanentlyDeleteUserAccount } = await import(
        "../utils/accountLifecycle"
      );
      const result = await permanentlyDeleteUserAccount("DELETE", (stage) =>
        setProgressStage(stage)
      );

      if (!result.success) {
        if (result.requiresRecentLogin) {
          setStep("reauth");
          setConfirmText("");
          setReauthError(
            result.error ||
              "Security confirmation expired. Re-enter your password to finish deletion."
          );
        } else {
          const msg =
            result.error || "Couldn't delete account. Please try again.";
          setActionError(msg);
          setToastMsg(msg);
        }
        setLoading(false);
        setProgressStage("");
        return;
      }

      setIsSuccess("deleted");
      setTimeout(() => {
        safeLocalStorage.clear();
        window.location.href = "/";
      }, 1500);
    } catch (err: any) {
      logWarn("account.sheet.delete", err);
      const msg =
        err?.message || "Couldn't delete account. Please try again.";
      setActionError(msg);
      setToastMsg(msg);
      setLoading(false);
      setProgressStage("");
    }
  };

  if (!isOpen) return null;

  const signedInEmail =
    auth.currentUser?.email || currentUserProfile?.email || "";
  const isDeactivateMode = actionMode === "deactivate";

  return (
    <>
      <AnimatePresence>
        <div className="fixed inset-0 z-[150] overflow-hidden select-none">
          {/* Backdrop blur glassmorphism */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={() => {
              if (!loading && !reauthLoading && !isSuccess) onClose();
            }}
            className="absolute inset-0 bg-[#1B4370]/50 backdrop-blur-[4px] cursor-pointer"
          />

          {/* Bottom Sheet Modal Container */}
          <div
            className="absolute inset-x-0 bottom-0 flex justify-center p-4"
            style={{
              paddingBottom: "max(env(safe-area-inset-bottom, 0px), 16px)",
            }}
          >
            <motion.div
              initial={{ y: "100%", opacity: 0.5 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: "100%", opacity: 0.5 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="w-full max-w-md bg-[#FFFFFF] border border-[#E2E8F0] rounded-[24px] shadow-[0_24px_60px_rgba(27,67,112,0.20)] p-6 pb-7 flex flex-col gap-4 relative overflow-hidden"
            >
              {/* Success Screen Overlay */}
              <AnimatePresence>
                {isSuccess && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="absolute inset-0 bg-[#FFFFFF] z-20 flex flex-col items-center justify-center gap-4 p-6 text-center"
                  >
                    <motion.div
                      initial={{ scale: 0.5, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      transition={{
                        type: "spring",
                        stiffness: 300,
                        damping: 20,
                      }}
                    >
                      <CheckCircle2 size={56} className="text-[#1B4370]" />
                    </motion.div>
                    <div className="text-center flex flex-col gap-1">
                      <h4 className="font-display text-base font-bold text-[#15202E]">
                        {isSuccess === "deactivated"
                          ? "Account Deactivated"
                          : "Account Deleted"}
                      </h4>
                      <p className="text-xs text-[#526275] max-w-[260px]">
                        {isSuccess === "deactivated"
                          ? "Your profile is hidden and your data is safely preserved. Sign back in anytime to reactivate."
                          : "Your authentication credentials and personal records have been removed."}
                      </p>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Swipe handle */}
              <div
                onClick={() => {
                  if (!loading && !reauthLoading && !isSuccess) onClose();
                }}
                className="w-10 h-1 bg-[#CBD5E1] rounded-full mx-auto -mt-1.5 mb-0.5 cursor-pointer hover:bg-[#7B8A9C] transition"
              />

              {/* Mode Switcher */}
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#EBF1F8] border border-[#E2E8F0] rounded-2xl">
                <button
                  type="button"
                  disabled={loading || reauthLoading}
                  onClick={() => handleSwitchMode("deactivate")}
                  className={`h-9 rounded-xl text-xs font-semibold transition cursor-pointer ${
                    isDeactivateMode
                      ? "bg-[#FFFFFF] text-[#1B4370] shadow-xs border border-[#E2E8F0]"
                      : "text-[#526275] hover:text-[#15202E]"
                  }`}
                >
                  Deactivate Account
                </button>
                <button
                  type="button"
                  disabled={loading || reauthLoading}
                  onClick={() => handleSwitchMode("delete")}
                  className={`h-9 rounded-xl text-xs font-semibold transition cursor-pointer ${
                    !isDeactivateMode
                      ? "bg-[#FFFFFF] text-[#B43C3A] shadow-xs border border-[#EED6D5]"
                      : "text-[#526275] hover:text-[#15202E]"
                  }`}
                >
                  Permanently Delete
                </button>
              </div>

              {step === "reauth" ? (
                <form
                  onSubmit={handleVerifyPassword}
                  className="flex flex-col gap-4"
                >
                  <div className="flex flex-col gap-1 text-center">
                    <div
                      className={`w-10 h-10 rounded-full flex items-center justify-center mx-auto mb-1 border ${
                        isDeactivateMode
                          ? "bg-[#EBF1F8] border-[#E2E8F0] text-[#1B4370]"
                          : "bg-[#FBF3F2] border-[#EED6D5] text-[#B43C3A]"
                      }`}
                    >
                      <AlertTriangle size={18} />
                    </div>
                    <h3 className="font-display font-bold text-lg text-[#15202E]">
                      {isDeactivateMode
                        ? "Verify Password to Deactivate"
                        : "Verify Password to Delete"}
                    </h3>
                    <p className="text-[13px] text-[#526275] leading-relaxed max-w-[330px] mx-auto">
                      {isDeactivateMode
                        ? "Confirm your SwapSkill password before temporarily hiding your profile."
                        : "For your security, re-enter your SwapSkill password before accessing permanent deletion."}
                    </p>
                  </div>

                  {signedInEmail && (
                    <div className="rounded-xl bg-[#F7F9FC] border border-[#E2E8F0] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                      <span className="text-[#526275]">Account</span>
                      <span className="font-semibold text-[#15202E] truncate">
                        {signedInEmail}
                      </span>
                    </div>
                  )}

                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="account-reauth-password"
                      className="text-xs font-medium text-[#526275]"
                    >
                      Current password
                    </label>
                    <div className="relative">
                      <input
                        id="account-reauth-password"
                        ref={passwordInputRef}
                        type={showPassword ? "text" : "password"}
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          if (reauthError) setReauthError(null);
                        }}
                        autoComplete="current-password"
                        placeholder="Enter your password"
                        disabled={reauthLoading}
                        className="w-full h-11 px-4 pr-11 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-sm text-[#15202E] placeholder-[#7B8A9C] focus:outline-none focus:border-[#1B4370] focus:bg-[#FFFFFF] transition"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={
                          showPassword ? "Hide password" : "Show password"
                        }
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[#526275] hover:text-[#15202E] cursor-pointer"
                      >
                        {showPassword ? (
                          <span className="text-[11px] font-semibold">Hide</span>
                        ) : (
                          <span className="text-[11px] font-semibold">Show</span>
                        )}
                      </button>
                    </div>
                  </div>

                  {reauthError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] px-3 py-2.5 text-xs text-[#B43C3A]"
                    >
                      <AlertCircle size={15} className="shrink-0 mt-0.5" />
                      <span className="leading-snug">{reauthError}</span>
                    </div>
                  )}

                  <div className="flex flex-col gap-2.5 mt-1">
                    <motion.button
                      whileTap={{ scale: 0.98 }}
                      type="submit"
                      disabled={reauthLoading || !password}
                      className="w-full ss-btn ss-btn-primary ss-btn-lg !h-12 disabled:opacity-50"
                    >
                      {reauthLoading ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Verifying password...</span>
                        </>
                      ) : (
                        <span>Verify Password &amp; Continue</span>
                      )}
                    </motion.button>

                    <motion.button
                      whileTap={{ scale: 0.98 }}
                      type="button"
                      disabled={reauthLoading}
                      onClick={onClose}
                      className="w-full ss-btn ss-btn-secondary ss-btn-lg !h-12"
                    >
                      Cancel
                    </motion.button>
                  </div>
                </form>
              ) : isDeactivateMode ? (
                <div className="flex flex-col gap-4">
                  <div className="flex flex-col gap-1 text-center">
                    <div className="w-10 h-10 rounded-full bg-[#EBF1F8] border border-[#E2E8F0] flex items-center justify-center text-[#1B4370] mx-auto mb-1">
                      <User size={18} />
                    </div>
                    <h3 className="font-display font-bold text-lg text-[#15202E]">
                      Deactivate Account?
                    </h3>
                    <p className="text-[13px] text-[#526275] leading-relaxed max-w-[330px] mx-auto">
                      Take a break without losing your profile, skills, chats, sessions, or barter history.
                    </p>
                  </div>

                  <div className="bg-[#EBF1F8]/70 border border-[#E2E8F0] rounded-2xl p-4 flex flex-col gap-2 text-xs text-[#15202E]">
                    <div className="flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#1B4370]" />
                      <span>Your profile is hidden from search and discovery</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#1B4370]" />
                      <span>Online presence, calls, and push alerts are paused</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#1B4370]" />
                      <span>Sign back in with your password anytime to restore everything</span>
                    </div>
                  </div>

                  {actionError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] px-3 py-2.5 text-xs text-[#B43C3A]"
                    >
                      <AlertCircle size={15} className="shrink-0 mt-0.5" />
                      <span className="leading-snug">{actionError}</span>
                    </div>
                  )}

                  <div className="flex flex-col gap-2.5 mt-1">
                    <motion.button
                      whileTap={{ scale: 0.98 }}
                      type="button"
                      disabled={loading}
                      onClick={handleDeactivateAccount}
                      className="w-full ss-btn ss-btn-primary ss-btn-lg !h-12"
                    >
                      {loading ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>
                            {progressStage || "Deactivating account..."}
                          </span>
                        </>
                      ) : (
                        <span>
                          {actionError
                            ? "Retry Deactivation"
                            : "Deactivate Account"}
                        </span>
                      )}
                    </motion.button>

                    <motion.button
                      whileTap={{ scale: 0.98 }}
                      type="button"
                      disabled={loading}
                      onClick={onClose}
                      className="w-full ss-btn ss-btn-secondary ss-btn-lg !h-12"
                    >
                      Cancel
                    </motion.button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-4">
                  <div className="flex flex-col gap-1 text-center">
                    <div className="w-10 h-10 rounded-full bg-[#FBF3F2] border border-[#EED6D5] flex items-center justify-center text-[#B43C3A] mx-auto mb-1">
                      <AlertTriangle size={18} />
                    </div>
                    <h3 className="font-display font-bold text-lg text-[#15202E]">
                      Permanently Delete Account?
                    </h3>
                    <p className="text-[13px] text-[#526275] leading-relaxed max-w-[320px] mx-auto">
                      This action is permanent and cannot be undone. Your profile and login will be erased, while shared chat threads stay visible to the other user as &ldquo;Deleted User&rdquo; with your sent messages replaced by &ldquo;Message deleted&rdquo;.
                    </p>
                  </div>

                  {/* Details of items deleted */}
                  <div className="bg-[#FBF3F2]/70 border border-[#EED6D5] rounded-2xl p-4 flex flex-col gap-2.5">
                    <span className="text-xs font-medium text-[#526275]">
                      What happens when you confirm:
                    </span>
                    <ul className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs text-[#15202E]">
                      <li className="flex items-center gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#B43C3A]" />
                        <span>Profile, Auth &amp; Tokens Wiped</span>
                      </li>
                      <li className="flex items-center gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#B43C3A]" />
                        <span>Your Messages Scrubbed</span>
                      </li>
                      <li className="flex items-center gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#B43C3A]" />
                        <span>Sessions &amp; Skills Removed</span>
                      </li>
                      <li className="flex items-center gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#B43C3A]" />
                        <span>Attachments Deleted</span>
                      </li>
                      <li className="flex items-center gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#B43C3A]" />
                        <span>Thread Shows Deleted User</span>
                      </li>
                      <li className="flex items-center gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#B43C3A]" />
                        <span>Safety Logs &amp; Reports Kept</span>
                      </li>
                    </ul>
                  </div>

                  {/* Confirmation Input Step */}
                  <div className="flex flex-col gap-2 mt-0.5">
                    <label
                      htmlFor="delete-confirm-phrase"
                      className="text-xs font-medium text-[#526275]"
                    >
                      Type{" "}
                      <strong className="text-[#B43C3A] font-semibold">
                        DELETE
                      </strong>{" "}
                      to confirm:
                    </label>
                    <input
                      id="delete-confirm-phrase"
                      ref={confirmInputRef}
                      type="text"
                      value={confirmText}
                      onChange={(e) => setConfirmText(e.target.value)}
                      placeholder="Type DELETE..."
                      disabled={loading}
                      className="w-full h-11 px-4 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-sm text-[#15202E] placeholder-[#7B8A9C] focus:outline-none focus:border-[#B43C3A] focus:bg-[#FFFFFF] font-semibold transition"
                    />
                  </div>

                  {actionError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] px-3 py-2.5 text-xs text-[#B43C3A]"
                    >
                      <AlertCircle size={15} className="shrink-0 mt-0.5" />
                      <span className="leading-snug">{actionError}</span>
                    </div>
                  )}

                  {/* Buttons */}
                  <div className="flex flex-col gap-2.5 mt-1">
                    <motion.button
                      whileTap={{ scale: 0.98 }}
                      type="button"
                      disabled={confirmText !== "DELETE" || loading}
                      onClick={handleDeleteAccount}
                      className="w-full ss-btn ss-btn-destructive ss-btn-lg !h-12 disabled:!bg-[#EBF1F8] disabled:!border-[#E2E8F0] disabled:!text-[#7B8A9C] disabled:!opacity-100"
                    >
                      {loading ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>{progressStage || "Deleting account..."}</span>
                        </>
                      ) : (
                        <>
                          <Trash2 size={15} />
                          <span>
                            {actionError
                              ? "Retry Permanent Deletion"
                              : "Permanently Delete Account"}
                          </span>
                        </>
                      )}
                    </motion.button>

                    <motion.button
                      whileTap={{ scale: 0.98 }}
                      type="button"
                      disabled={loading}
                      onClick={onClose}
                      className="w-full ss-btn ss-btn-secondary ss-btn-lg !h-12"
                    >
                      Cancel
                    </motion.button>
                  </div>
                </div>
              )}
            </motion.div>
          </div>
        </div>
      </AnimatePresence>

      {/* Premium Failure Toast */}
      <AnimatePresence>
        {toastMsg && (
          <PremiumToast
            message={toastMsg}
            type="error"
            onClose={() => setToastMsg(null)}
          />
        )}
      </AnimatePresence>
    </>
  );
}
