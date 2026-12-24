import React, { useState } from "react";
import { motion } from "motion/react";
import {
  Eye,
  EyeOff,
  Loader2,
  Lock,
  LogOut,
  RefreshCw,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
} from "lucide-react";
import { signOut } from "firebase/auth";
import { auth } from "../firebase";
import { useApp } from "../context/AppContext";
import { UserAvatar } from "./UserAvatar";
import {
  clearSwapSkillLocalCaches,
  reactivateUserAccount,
  reauthenticateWithAccountPassword,
} from "../utils/accountLifecycle";
import { logWarn } from "../utils/logger";

export default function AccountReactivationScreen() {
  const {
    firebaseUser,
    deactivatedProfileSummary,
    completeAccountReactivation,
  } = useApp();

  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reactivatedSuccess, setReactivatedSuccess] = useState(false);

  const displayName =
    deactivatedProfileSummary?.fullName ||
    firebaseUser?.displayName ||
    "SwapSkill Member";
  const displayUsername = deactivatedProfileSummary?.username
    ? `@${deactivatedProfileSummary.username.replace(/^@+/, "")}`
    : null;
  const displayEmail =
    deactivatedProfileSummary?.email || firebaseUser?.email || "";

  const handleReactivate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || signingOut) return;

    setErrorMsg(null);
    if (!password) {
      setErrorMsg("Enter your password to verify your identity and reactivate.");
      return;
    }

    setLoading(true);
    try {
      const reauth = await reauthenticateWithAccountPassword(
        password,
        auth.currentUser
      );
      if (!reauth.success) {
        setErrorMsg(
          reauth.error || "Incorrect password. Please try again."
        );
        setLoading(false);
        return;
      }

      const result = await reactivateUserAccount();
      if (!result.success) {
        setErrorMsg(
          result.error ||
            "Could not reactivate your account right now. Please try again."
        );
        setLoading(false);
        return;
      }

      setReactivatedSuccess(true);
      setTimeout(() => {
        void completeAccountReactivation();
      }, 650);
    } catch (err: any) {
      logWarn("account.reactivateScreen.submit", err);
      setErrorMsg(
        err?.message || "Unexpected error while reactivating your account."
      );
      setLoading(false);
    }
  };

  const handleSignOut = async () => {
    if (loading || signingOut) return;
    setSigningOut(true);
    try {
      clearSwapSkillLocalCaches();
      await signOut(auth);
      window.location.href = "/";
    } catch (err: any) {
      logWarn("account.reactivateScreen.signOut", err);
      setErrorMsg("Could not sign out cleanly. Please refresh and try again.");
      setSigningOut(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#F7F9FC] text-[#15202E] flex items-center justify-center px-4 py-8">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-md bg-[#FFFFFF] border border-[#E2E8F0] rounded-[24px] shadow-[0_20px_50px_rgba(27,67,112,0.10)] p-6 sm:p-7 flex flex-col gap-5 relative overflow-hidden"
      >
        {reactivatedSuccess && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="absolute inset-0 z-20 bg-[#FFFFFF] flex flex-col items-center justify-center gap-3 p-6 text-center"
          >
            <div className="w-14 h-14 rounded-full bg-[#EBF1F8] text-[#1B4370] flex items-center justify-center">
              <CheckCircle2 size={32} />
            </div>
            <h3 className="font-display text-lg font-bold text-[#15202E]">
              Welcome Back to SwapSkill
            </h3>
            <p className="text-xs text-[#526275] max-w-[280px]">
              Your profile, chats, sessions, and points are restored. Opening your dashboard...
            </p>
          </motion.div>
        )}

        <div className="flex flex-col items-center text-center gap-2">
          <div className="w-12 h-12 rounded-2xl bg-[#EBF1F8] border border-[#E2E8F0] text-[#1B4370] flex items-center justify-center">
            <ShieldCheck size={22} />
          </div>
          <h1 className="font-display text-xl font-bold text-[#15202E]">
            Account Deactivated
          </h1>
          <p className="text-[13px] text-[#526275] leading-relaxed max-w-[330px]">
            Your SwapSkill profile is currently hidden and all app activity is paused. Your chats, sessions, and points are safely preserved.
          </p>
        </div>

        <div className="flex items-center gap-3.5 bg-[#EBF1F8] border border-[#E2E8F0] rounded-2xl p-3.5">
          <UserAvatar
            user={
              deactivatedProfileSummary?.photoUrl
                ? {
                    uid: firebaseUser?.uid || "",
                    fullName: displayName,
                    profilePhotoUrl: deactivatedProfileSummary.photoUrl,
                  }
                : undefined
            }
            userId={firebaseUser?.uid}
            name={displayName}
            className="w-11 h-11 border border-[#FFFFFF] shrink-0"
          />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-[#15202E] truncate leading-snug">
              {displayName}
            </p>
            <p className="text-xs text-[#526275] truncate">
              {displayUsername ? `${displayUsername} · ` : ""}
              {displayEmail}
            </p>
          </div>
        </div>

        <form onSubmit={handleReactivate} className="flex flex-col gap-3.5">
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="reactivate-password-input"
              className="text-xs font-medium text-[#526275]"
            >
              Confirm your password to reactivate
            </label>
            <div className="relative">
              <Lock
                size={15}
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#7B8A9C]"
              />
              <input
                id="reactivate-password-input"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                autoComplete="current-password"
                placeholder="Enter your SwapSkill password"
                disabled={loading || signingOut}
                className="w-full h-11 pl-10 pr-10 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-sm text-[#15202E] placeholder-[#7B8A9C] focus:outline-none focus:border-[#1B4370] focus:bg-[#FFFFFF] transition"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[#526275] hover:text-[#15202E] hover:bg-white/60 transition cursor-pointer"
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] px-3 py-2.5 text-xs text-[#B43C3A]"
            >
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <span className="leading-snug">{errorMsg}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading || signingOut || !password}
            className="w-full ss-btn ss-btn-primary ss-btn-lg !h-12 flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Verifying &amp; Reactivating...</span>
              </>
            ) : (
              <>
                <RefreshCw size={15} />
                <span>Reactivate My Account</span>
              </>
            )}
          </button>
        </form>

        <button
          type="button"
          onClick={handleSignOut}
          disabled={loading || signingOut}
          className="w-full ss-btn ss-btn-secondary ss-btn-lg !h-11 flex items-center justify-center gap-2 text-xs font-medium"
        >
          {signingOut ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Signing out...</span>
            </>
          ) : (
            <>
              <LogOut size={14} />
              <span>Sign out &amp; use another account</span>
            </>
          )}
        </button>
      </motion.div>
    </div>
  );
}
