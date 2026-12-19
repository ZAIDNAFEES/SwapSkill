import React, { useState, useEffect } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Ban, Unlock, Loader2, X, AlertTriangle } from "lucide-react";
import { UserAvatar } from "./UserAvatar";

export interface BlockTargetUser {
  uid: string;
  username?: string;
  fullName?: string;
  photoUrl?: string;
}

interface BlockUserConfirmModalProps {
  isOpen: boolean;
  mode: "block" | "unblock";
  targetUser: BlockTargetUser | null;
  onConfirm: () => Promise<void> | void;
  onClose: () => void;
}

export default function BlockUserConfirmModal({
  isOpen,
  mode,
  targetUser,
  onConfirm,
  onClose
}: BlockUserConfirmModalProps) {
  const [isProcessing, setIsProcessing] = useState(false);

  // Reset state when opening/closing
  useEffect(() => {
    if (!isOpen) {
      setIsProcessing(false);
    }
  }, [isOpen]);

  // Handle escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isProcessing) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, isProcessing, onClose]);

  if (!isOpen || !targetUser) return null;

  const handleAction = async () => {
    if (isProcessing) return;
    setIsProcessing(true);
    try {
      await onConfirm();
    } catch (err) {
      console.error("Error executing block/unblock action:", err);
      setIsProcessing(false);
    }
  };

  const usernameText = targetUser.username 
    ? `@${targetUser.username}` 
    : targetUser.fullName 
      ? targetUser.fullName 
      : "this user";

  const isBlockMode = mode === "block";

  return (
    <AnimatePresence>
      <div 
        className="fixed inset-0 z-[250] flex items-center justify-center p-4 select-none"
        role="dialog"
        aria-modal="true"
        aria-labelledby="block-dialog-title"
      >
        {/* Backdrop - Tapping backdrop CANCELS, never confirms */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={() => {
            if (!isProcessing) onClose();
          }}
          className="absolute inset-0 bg-[#1B4370]/55 backdrop-blur-sm"
        />

        {/* Modal Container */}
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 12 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 12 }}
          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          className="relative w-full max-w-sm bg-[#FFFFFF] dark:bg-[#18181B] text-[#15202E] dark:text-[#FFFFFF] border border-[#E2E8F0] dark:border-white/10 rounded-[24px] p-6 shadow-[0_24px_60px_rgba(27,67,112,0.20)] overflow-hidden z-10"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Top Close Icon */}
          <button
            onClick={() => {
              if (!isProcessing) onClose();
            }}
            disabled={isProcessing}
            className="absolute top-3 right-3 ss-btn ss-btn-tertiary ss-btn-icon !rounded-full"
            title="Cancel"
            aria-label="Close modal"
          >
            <X size={18} />
          </button>

          {/* User Icon / Avatar Block */}
          <div className="flex flex-col items-center text-center mt-2 mb-4">
            <div className="relative mb-3.5">
              <UserAvatar
                userId={targetUser.uid}
                src={targetUser.photoUrl}
                name={targetUser.fullName || targetUser.username || "User"}
                className="w-16 h-16 border-2 border-[#E2E8F0] dark:border-white/15 shadow-sm"
              />
              <div className={`absolute -bottom-1 -right-1 w-6 h-6 rounded-full flex items-center justify-center border-2 border-[#FFFFFF] dark:border-[#27272A] shadow-sm ${
                isBlockMode ? "bg-[#B43C3A] text-white" : "bg-[#1B4370] text-[#FFFFFF]"
              }`}>
                {isBlockMode ? <Ban size={12} strokeWidth={2.5} /> : <Unlock size={12} strokeWidth={2.5} />}
              </div>
            </div>

            {/* Title */}
            <h3 id="block-dialog-title" className="font-display text-lg font-bold text-[#15202E] dark:text-[#FFFFFF] tracking-tight">
              {isBlockMode ? "Block this user?" : "Unblock this user?"}
            </h3>

            {/* Body Text */}
            <p className="text-[13px] text-[#526275] dark:text-[#7B8A9C] mt-2 leading-relaxed max-w-xs">
              {isBlockMode
                ? `Are you sure you want to block ${usernameText}? They won't be able to message, connect with, or interact with you.`
                : `Are you sure you want to unblock ${usernameText}?`}
            </p>
          </div>

          {/* Actions: Cancel | Confirm */}
          <div className="flex items-center gap-3 mt-6">
            <button
              type="button"
              id="block-modal-cancel-btn"
              onClick={onClose}
              disabled={isProcessing}
              className="flex-1 ss-btn ss-btn-secondary ss-btn-lg"
            >
              Cancel
            </button>

            <button
              type="button"
              id="block-modal-confirm-btn"
              onClick={handleAction}
              disabled={isProcessing}
              className={`flex-1 ss-btn ss-btn-lg ${
                isBlockMode ? "ss-btn-destructive" : "ss-btn-primary"
              }`}
            >
              {isProcessing ? (
                <>
                  <Loader2 size={15} className="animate-spin" />
                  <span>{isBlockMode ? "Blocking..." : "Unblocking..."}</span>
                </>
              ) : (
                <span>{isBlockMode ? "Block" : "Unblock"}</span>
              )}
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
