import React, { useRef, useEffect } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Trash2 } from "lucide-react";

export interface MessageDeleteTarget {
  id: string;
  senderId: string;
  text?: string;
  deleted?: boolean;
  isDeleted?: boolean;
  deletedFor?: string[];
}

interface DeleteMessageConfirmModalProps {
  isOpen: boolean;
  targetMessages: MessageDeleteTarget[];
  currentUserId: string;
  onDeleteForEveryone: () => void;
  onDeleteForMe: () => void;
  onClose: () => void;
}

export const isMessageDeleted = (m?: MessageDeleteTarget | null): boolean => {
  if (!m) return false;
  return Boolean(m.deleted || m.isDeleted || m.text === "This message was deleted");
};

export const DeleteMessageConfirmModal: React.FC<DeleteMessageConfirmModalProps> = ({
  isOpen,
  targetMessages,
  currentUserId,
  onDeleteForEveryone,
  onDeleteForMe,
  onClose
}) => {
  const hasTriggeredRef = useRef(false);

  // Reset trigger lock whenever modal opens
  useEffect(() => {
    if (isOpen) {
      hasTriggeredRef.current = false;
    }
  }, [isOpen]);

  if (!isOpen || targetMessages.length === 0) return null;

  const count = targetMessages.length;
  const isMultiple = count > 1;

  // Can only delete for everyone if all target messages are sent by current user and none are already deleted
  const canDeleteForEveryone = targetMessages.every(
    (m) => m.senderId === currentUserId && !isMessageDeleted(m)
  );

  const handleAction = (action: "everyone" | "me") => {
    if (hasTriggeredRef.current) return;
    hasTriggeredRef.current = true;
    onClose();
    
    if (action === "everyone") {
      onDeleteForEveryone();
    } else {
      onDeleteForMe();
    }
  };

  return (
    <AnimatePresence>
      <div 
        id="delete-message-modal-overlay"
        role="dialog"
        aria-modal="true"
        aria-label="Delete message confirmation"
        className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center p-2.5 sm:p-4 overflow-hidden select-none"
      >
        {/* Subtle, non-intrusive backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
          className="fixed inset-0 bg-[#1B4370]/55 backdrop-blur-[3px] cursor-pointer"
        />

        {/* Compact Clean sheet */}
        <motion.div
          initial={{ opacity: 0, y: 16, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 12, scale: 0.98 }}
          transition={{ type: "spring", stiffness: 460, damping: 32 }}
          className="relative z-10 w-full max-w-[340px] sm:max-w-[320px] bg-[#FFFFFF] dark:bg-[#1C1D1B] text-[#15202E] dark:text-[#F4F6FB] border border-[#E2E8F0] dark:border-neutral-800 rounded-2xl shadow-[0_20px_50px_rgba(27,67,112,0.22)] p-4 overflow-hidden flex flex-col font-sans"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Subtle mobile sheet drag indicator */}
          <div className="w-9 h-1 rounded-full bg-[#CBD5E1] dark:bg-neutral-700 mx-auto -mt-1 mb-3 sm:hidden" />

          {/* Compact Header */}
          <div className="flex items-center gap-3 px-0.5 pb-3">
            <div className="w-8 h-8 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] flex items-center justify-center text-[#B43C3A] dark:text-rose-400 shrink-0">
              <Trash2 size={15} strokeWidth={2.2} />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="font-display text-[15px] font-bold text-[#15202E] dark:text-white tracking-tight leading-tight">
                {isMultiple ? `Delete ${count} messages?` : "Delete message?"}
              </h3>
            </div>
          </div>

          {/* Action List */}
          <div className="flex flex-col gap-2 pt-1">
            {canDeleteForEveryone && (
              <button
                id="btn-delete-for-everyone"
                type="button"
                onClick={() => handleAction("everyone")}
                className="w-full ss-btn ss-btn-destructive ss-btn-lg touch-manipulation"
              >
                <Trash2 size={14} className="opacity-90 shrink-0" />
                <span>Delete for everyone</span>
              </button>
            )}

            <button
              id="btn-delete-for-me"
              type="button"
              onClick={() => handleAction("me")}
              className="w-full ss-btn ss-btn-secondary ss-btn-lg touch-manipulation"
            >
              <span>Delete for me</span>
            </button>

            <button
              id="btn-delete-cancel"
              type="button"
              onClick={onClose}
              className="w-full ss-btn ss-btn-tertiary ss-btn-md touch-manipulation"
            >
              Cancel
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};

export default DeleteMessageConfirmModal;
