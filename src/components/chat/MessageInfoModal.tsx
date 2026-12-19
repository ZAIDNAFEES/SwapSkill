import React, { useEffect } from "react";
import { motion, AnimatePresence } from "motion/react";
import { X, Check, CheckCheck, Clock, FileText, Mic, Image as ImageIcon } from "lucide-react";

export interface MessageInfoData {
  id: string;
  text?: string;
  imageUrl?: string;
  audioUrl?: string;
  fileUrl?: string;
  fileName?: string;
  status?: "sent" | "delivered" | "seen";
  isRead?: boolean;
  timestamp?: any;
  deliveredAt?: any;
  readAt?: any;
}

interface MessageInfoModalProps {
  isOpen: boolean;
  message: MessageInfoData | null;
  onClose: () => void;
}

export const MessageInfoModal: React.FC<MessageInfoModalProps> = ({ isOpen, message, onClose }) => {
  // Dismiss on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !message) return null;

  const formatExactTime = (val: any) => {
    if (!val) return null;
    try {
      let date: Date | null = null;
      if (typeof val === "number") date = new Date(val);
      else if (val?.toDate) date = val.toDate();
      else if (val?.seconds !== undefined) date = new Date(val.seconds * 1000);
      else if (val instanceof Date) date = val;
      else if (typeof val === "string") {
        const p = Date.parse(val);
        if (!isNaN(p)) date = new Date(p);
      }
      if (!date || isNaN(date.getTime())) return null;

      const dateStr = date.toLocaleDateString([], {
        month: "short",
        day: "numeric",
      });
      const timeStr = date.toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
      });
      return `${dateStr} · ${timeStr}`;
    } catch {
      return null;
    }
  };

  const isMessageRead = Boolean(message.isRead || message.status === "seen");
  const sentTime = formatExactTime(message.timestamp) || "Just now";
  const deliveredTime = formatExactTime(message.deliveredAt) || (message.status === "delivered" || isMessageRead ? sentTime : "Pending");
  const readTime = formatExactTime(message.readAt) || (isMessageRead ? (formatExactTime(message.timestamp) || "Read") : null);

  return (
    <AnimatePresence>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Message Info"
        className="fixed inset-0 z-[120] flex items-center justify-center p-4 select-none"
      >
        {/* Soft luxury backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 bg-[#1B4370]/55 backdrop-blur-sm cursor-pointer"
          onClick={onClose}
        />

        {/* Minimalist Clean Card */}
        <motion.div
          initial={{ opacity: 0, scale: 0.94, y: 10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.94, y: 8 }}
          transition={{ type: "spring", stiffness: 440, damping: 30 }}
          className="relative z-10 w-full max-w-[340px] bg-[#FFFFFF] dark:bg-[#1C1D1B] text-[#15202E] dark:text-[#F4F6FB] border border-[#E2E8F0] dark:border-neutral-800 rounded-2xl shadow-[0_24px_64px_rgba(27,67,112,0.22)] p-4 overflow-hidden flex flex-col font-sans"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center justify-between pb-3 border-b border-[#E2E8F0] dark:border-neutral-800">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-[#1B4370] dark:bg-[#E8D5B5]" />
              <h4 className="font-display text-[14px] font-bold text-[#15202E] dark:text-white tracking-tight">
                Message Info
              </h4>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="ss-btn ss-btn-tertiary ss-btn-icon-sm !rounded-full"
              aria-label="Close message info"
            >
              <X size={15} />
            </button>
          </div>

          {/* Minimal Content Preview Inset */}
          <div className="my-3.5 p-3 rounded-xl bg-[#EBF1F8] dark:bg-[#222320] border border-[#E2E8F0] dark:border-neutral-800 text-xs text-[#15202E] dark:text-zinc-200">
            {message.imageUrl && (
              <div className="relative w-full h-24 rounded-lg overflow-hidden mb-2 bg-[#EBF1F8] dark:bg-black/40 border border-[#E2E8F0] dark:border-white/5">
                <img
                  src={message.imageUrl}
                  alt="Message attachment"
                  className="w-full h-full object-cover"
                />
              </div>
            )}
            {message.audioUrl && (
              <div className="flex items-center gap-2.5 py-0.5 text-[#15202E] dark:text-zinc-300">
                <div className="w-6 h-6 rounded-lg bg-[#EBF1F8] dark:bg-white/10 border border-[#E2E8F0] dark:border-transparent text-[#15202E] dark:text-[#E8D5B5] flex items-center justify-center shrink-0">
                  <Mic size={12} />
                </div>
                <span className="text-[11.5px] font-medium">Voice note</span>
              </div>
            )}
            {message.fileUrl && (
              <div className="flex items-center gap-2.5 py-0.5 text-[#15202E] dark:text-zinc-300 min-w-0">
                <div className="w-6 h-6 rounded-lg bg-[#EBF1F8] dark:bg-white/10 border border-[#E2E8F0] dark:border-transparent text-[#A88348] flex items-center justify-center shrink-0">
                  <FileText size={12} />
                </div>
                <span className="text-[11.5px] font-medium truncate flex-1">
                  {message.fileName || "Document"}
                </span>
              </div>
            )}
            {message.text && (
              <p className="line-clamp-3 leading-relaxed text-[#15202E] dark:text-zinc-300 [overflow-wrap:anywhere] break-words text-[12.5px]">
                &ldquo;{message.text}&rdquo;
              </p>
            )}
          </div>

          {/* Status Timeline Ledger */}
          <div className="space-y-1 pt-0.5">
            {/* Read */}
            <div className="flex items-center justify-between py-2 px-2.5 rounded-xl hover:bg-[#EBF1F8] dark:hover:bg-white/[0.03] transition-colors">
              <div className="flex items-center gap-2.5">
                <div className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 ${isMessageRead ? "bg-[#EBF1F8] text-[#15202E] dark:text-emerald-400" : "bg-[#EBF1F8] dark:bg-white/[0.06] text-[#7B8A9C]"}`}>
                  <CheckCheck size={13} strokeWidth={2.4} />
                </div>
                <span className="text-xs font-semibold text-[#15202E] dark:text-zinc-200">Read</span>
              </div>
              <span className={`text-[11px] font-mono tabular-nums ${isMessageRead ? "text-[#15202E] dark:text-emerald-400 font-semibold" : "text-[#7B8A9C] dark:text-zinc-500"}`}>
                {readTime || "Not yet read"}
              </span>
            </div>

            {/* Delivered */}
            <div className="flex items-center justify-between py-2 px-2.5 rounded-xl hover:bg-[#EBF1F8] dark:hover:bg-white/[0.03] transition-colors">
              <div className="flex items-center gap-2.5">
                <div className="w-6 h-6 rounded-lg bg-[#EBF1F8] dark:bg-white/[0.06] text-[#526275] dark:text-zinc-400 flex items-center justify-center shrink-0">
                  <CheckCheck size={13} strokeWidth={2.4} />
                </div>
                <span className="text-xs font-semibold text-[#15202E] dark:text-zinc-200">Delivered</span>
              </div>
              <span className="text-[11px] font-mono tabular-nums text-[#526275] dark:text-zinc-400">
                {deliveredTime}
              </span>
            </div>

            {/* Sent */}
            <div className="flex items-center justify-between py-2 px-2.5 rounded-xl hover:bg-[#EBF1F8] dark:hover:bg-white/[0.03] transition-colors">
              <div className="flex items-center gap-2.5">
                <div className="w-6 h-6 rounded-lg bg-[#EBF1F8] dark:bg-white/[0.06] text-[#526275] dark:text-zinc-400 flex items-center justify-center shrink-0">
                  <Check size={13} strokeWidth={2.4} />
                </div>
                <span className="text-xs font-semibold text-[#15202E] dark:text-zinc-200">Sent</span>
              </div>
              <span className="text-[11px] font-mono tabular-nums text-[#526275] dark:text-zinc-400">
                {sentTime}
              </span>
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};

export default MessageInfoModal;
