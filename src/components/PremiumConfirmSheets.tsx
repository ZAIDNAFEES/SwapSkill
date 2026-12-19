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
  deleteDoc, 
  setDoc,
  serverTimestamp,
  collection, 
  getDocs, 
  query, 
  where, 
  writeBatch 
} from "firebase/firestore";
import { deleteUser, signOut } from "firebase/auth";
import { db, auth } from "../firebase";
import { useApp } from "../context/AppContext";
import { UserAvatar } from "./UserAvatar";
import { safeLocalStorage } from "../utils/safeStorage";
import { useBackHandler } from "../utils/navigationManager";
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
        ).catch(() => {});
      }
      await callSignalingService.setUserInCallPresence(signingOutUid, false).catch(() => {});
      await pushNotificationService.unregisterOrLogout(signingOutUid).catch(() => {});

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


// 2. DELETE ACCOUNT CONFIRMATION BOTTOM SHEET
interface DeleteAccountConfirmSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

export function DeleteAccountConfirmSheet({ isOpen, onClose }: DeleteAccountConfirmSheetProps) {
  const { currentUserId, setShowDeleteConfirm } = useApp();
  const [confirmText, setConfirmText] = useState("");
  const [loading, setLoading] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Back button interception
  useBackHandler(isOpen, () => {
    onClose();
  });

  // Focus management
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (isOpen) {
      setTimeout(() => {
        inputRef.current?.focus();
      }, 50);
    }
  }, [isOpen]);

  // Keyboard Escape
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

  // Deep deletion cleanup logic
  const performDeepDeletion = async () => {
    const batch = writeBatch(db);
    
    // 1. Delete Firestore User document
    const userRef = doc(db, "users", currentUserId);
    batch.delete(userRef);

    // 2. Delete User Presence document
    const presenceRef = doc(db, "userPresence", currentUserId);
    batch.delete(presenceRef);

    // 3. Delete user subcollection (notifications, blocked users)
    try {
      const notifsSnap = await getDocs(collection(db, "users", currentUserId, "notifications"));
      notifsSnap.forEach((doc) => batch.delete(doc.ref));

      const blockedSnap = await getDocs(collection(db, "users", currentUserId, "blockedUsers"));
      blockedSnap.forEach((doc) => batch.delete(doc.ref));
    } catch (e) {
      console.warn("Could not retrieve notifications subcollection for delete:", e);
    }

    // 4. Update/Delete related Sessions
    try {
      const sessionsTeacherQuery = query(collection(db, "sessions"), where("teacherId", "==", currentUserId));
      const sessionsLearnerQuery = query(collection(db, "sessions"), where("learnerId", "==", currentUserId));

      const [teacherSnap, learnerSnap] = await Promise.all([
        getDocs(sessionsTeacherQuery),
        getDocs(sessionsLearnerQuery)
      ]);

      teacherSnap.forEach((doc) => batch.delete(doc.ref));
      learnerSnap.forEach((doc) => batch.delete(doc.ref));
    } catch (e) {
      console.warn("Could not clean up related sessions:", e);
    }

    // 5. Update/Delete related Chats
    try {
      const chatsQuery = query(collection(db, "chats"), where("participantIds", "array-contains", currentUserId));
      const chatsSnap = await getDocs(chatsQuery);
      chatsSnap.forEach((doc) => batch.delete(doc.ref));
    } catch (e) {
      console.warn("Could not clean up related chats:", e);
    }

    // Commit batch
    await batch.commit();
  };

  const handleDeleteAccount = async () => {
    if (confirmText !== "DELETE" || loading) return;
    setLoading(true);

    try {
      const user = auth.currentUser;
      if (!user) {
        throw new Error("No authenticated user session found.");
      }

      // 1. Perform database cleanups
      await performDeepDeletion();

      // 2. Delete user in Firebase Authentication
      await deleteUser(user);

      // Show success animation
      setIsSuccess(true);
      
      // Delay navigation to let animation play
      setTimeout(() => {
        // Clear all localized caches
        safeLocalStorage.clear();

        // Redirect to initial login
        window.location.href = "/";
      }, 1500);

    } catch (err: any) {
      console.error("Account deletion failed:", err);
      if (err.code === "auth/requires-recent-login") {
        setToastMsg("Requires fresh login. Please log out and sign back in to delete.");
      } else {
        setToastMsg("Couldn't delete account. Please try again.");
      }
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
              if (!loading && !isSuccess) onClose();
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
              className="w-full max-w-md bg-[#FFFFFF] border border-[#E2E8F0] rounded-[24px] shadow-[0_24px_60px_rgba(27,67,112,0.20)] p-6 pb-7 flex flex-col gap-5 relative overflow-hidden"
            >
              {/* Success Screen Overlay */}
              <AnimatePresence>
                {isSuccess && (
                  <motion.div 
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="absolute inset-0 bg-[#FFFFFF] z-10 flex flex-col items-center justify-center gap-4 p-6"
                  >
                    <motion.div
                      initial={{ scale: 0.5, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      transition={{ type: "spring", stiffness: 300, damping: 20 }}
                    >
                      <CheckCircle2 size={56} className="text-[#15202E]" />
                    </motion.div>
                    <div className="text-center flex flex-col gap-1">
                      <h4 className="font-display text-base font-bold text-[#15202E]">Account Deleted</h4>
                      <p className="text-xs text-[#526275]">All data wiped successfully.</p>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Swipe handle */}
              <div 
                onClick={onClose}
                className="w-10 h-1 bg-[#CBD5E1] rounded-full mx-auto -mt-1.5 mb-1 cursor-pointer hover:bg-[#7B8A9C] transition" 
              />

              {/* Title & Description */}
              <div className="flex flex-col gap-1 text-center">
                <div className="w-10 h-10 rounded-full bg-[#FBF3F2] border border-[#EED6D5] flex items-center justify-center text-[#B43C3A] mx-auto mb-1">
                  <AlertTriangle size={18} />
                </div>
                <h3 className="font-display font-bold text-lg text-[#15202E]">Delete Account?</h3>
                <p className="text-[13px] text-[#526275] leading-relaxed max-w-[320px] mx-auto">
                  This action is permanent and cannot be undone. All your details will be removed.
                </p>
              </div>

              {/* Details of items deleted */}
              <div className="bg-[#FBF3F2]/70 border border-[#EED6D5] rounded-2xl p-4 flex flex-col gap-2.5">
                <span className="text-xs font-medium text-[#526275]">The following will be permanently removed:</span>
                <ul className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs text-[#15202E]">
                  <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#B43C3A]" />
                    <span>User Profile</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#B43C3A]" />
                    <span>All Chats & Logs</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#B43C3A]" />
                    <span>Learning History</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#B43C3A]" />
                    <span>Reviews & Ratings</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#B43C3A]" />
                    <span>Uploaded Media</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#B43C3A]" />
                    <span>Presence Tokens</span>
                  </li>
                </ul>
              </div>

              {/* Confirmation Input Step */}
              <div className="flex flex-col gap-2 mt-0.5">
                <label className="text-xs font-medium text-[#526275]">
                  Type <strong className="text-[#B43C3A] font-semibold">DELETE</strong> to confirm:
                </label>
                <input
                  ref={inputRef}
                  type="text"
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  placeholder="Type DELETE..."
                  className="w-full h-11 px-4 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-sm text-[#15202E] placeholder-[#7B8A9C] focus:outline-none focus:border-[#B43C3A] focus:bg-[#FFFFFF] font-semibold transition"
                />
              </div>

              {/* Buttons */}
              <div className="flex flex-col gap-2.5 mt-1">
                <motion.button
                  whileTap={{ scale: 0.98 }}
                  disabled={confirmText !== "DELETE" || loading}
                  onClick={handleDeleteAccount}
                  className="w-full ss-btn ss-btn-destructive ss-btn-lg !h-12 disabled:!bg-[#EBF1F8] disabled:!border-[#E2E8F0] disabled:!text-[#7B8A9C] disabled:!opacity-100"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Deleting account...</span>
                    </>
                  ) : (
                    <>
                      <Trash2 size={15} />
                      <span>Delete Account</span>
                    </>
                  )}
                </motion.button>

                <motion.button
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
