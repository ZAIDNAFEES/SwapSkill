import React, { useState, useEffect } from "react";
import { Star, X, ChevronRight, FileText, Image as ImageIcon, Mic, Search } from "lucide-react";

export interface StarredMessageItem {
  id: string;
  senderId: string;
  senderName?: string;
  text?: string;
  imageUrl?: string;
  audioUrl?: string;
  fileUrl?: string;
  fileName?: string;
  timestamp?: any;
}

interface StarredMessagesModalProps {
  isOpen: boolean;
  starredMessages: StarredMessageItem[];
  currentUserId: string;
  partnerName?: string;
  onSelectMessage: (msgId: string) => void;
  onUnstarMessage: (msgId: string) => void;
  onClose: () => void;
}

export const StarredMessagesModal: React.FC<StarredMessagesModalProps> = ({
  isOpen,
  starredMessages,
  currentUserId,
  partnerName = "Contact",
  onSelectMessage,
  onUnstarMessage,
  onClose,
}) => {
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const formatMsgTime = (timestamp: any) => {
    if (!timestamp) return "";
    try {
      let date: Date | null = null;
      if (typeof timestamp === "number") date = new Date(timestamp);
      else if (timestamp?.toDate) date = timestamp.toDate();
      else if (timestamp?.seconds !== undefined) date = new Date(timestamp.seconds * 1000);
      else if (timestamp instanceof Date) date = timestamp;
      else if (typeof timestamp === "string") {
        const p = Date.parse(timestamp);
        if (!isNaN(p)) date = new Date(p);
      }
      if (!date || isNaN(date.getTime())) return "";
      return (
        date.toLocaleDateString([], { month: "short", day: "numeric" }) +
        " · " +
        date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      );
    } catch {
      return "";
    }
  };

  const filteredMessages = starredMessages.filter((msg) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      msg.text?.toLowerCase().includes(q) ||
      msg.fileName?.toLowerCase().includes(q) ||
      msg.senderName?.toLowerCase().includes(q)
    );
  });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Starred Messages"
      className="fixed inset-0 z-[120] bg-[#0D0D0F]/55 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4 select-none font-sans animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-[480px] bg-[#F7F4EE] dark:bg-[#121316] text-[#0D0D0F] dark:text-[#F7F4EE] border-t sm:border border-[#E8E4DB] dark:border-neutral-800 rounded-t-[28px] sm:rounded-[28px] overflow-hidden shadow-[0_24px_70px_rgba(13,13,15,0.22)] flex flex-col max-h-[85dvh] sm:max-h-[82vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile Sheet Grabber */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-1 bg-[#FFFFFF] dark:bg-[#17181C]">
          <div className="w-9 h-1 rounded-full bg-[#D8D2C5] dark:bg-neutral-700" />
        </div>

        {/* Header */}
        <div className="px-5 pt-2 sm:pt-4 pb-3.5 bg-[#FFFFFF] dark:bg-[#17181C] border-b border-[#E8E4DB] dark:border-neutral-800 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h3 className="text-[17px] font-semibold text-[#0D0D0F] dark:text-white tracking-tight leading-snug">
              Starred Messages
            </h3>
            <p className="text-[12px] text-[#71717A] dark:text-zinc-400 tabular-nums mt-0.5">
              {starredMessages.length} saved message{starredMessages.length === 1 ? "" : "s"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-10 h-10 -mr-1 rounded-full hover:bg-[#F7F4EE] dark:hover:bg-neutral-800 active:scale-95 text-[#52525B] dark:text-zinc-300 hover:text-[#0D0D0F] dark:hover:text-white flex items-center justify-center transition cursor-pointer shrink-0"
            aria-label="Close starred messages modal"
          >
            <X size={18} />
          </button>
        </div>

        {/* Search Bar (when list has items) */}
        {starredMessages.length > 2 && (
          <div className="px-4 pt-3 pb-1 shrink-0">
            <div className="relative flex items-center">
              <Search size={14} className="absolute left-3.5 text-[#71717A] dark:text-zinc-500 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search starred messages..."
                className="w-full h-10 pl-9 pr-9 rounded-xl bg-[#FFFFFF] dark:bg-[#1A1B20] border border-[#E8E4DB] dark:border-neutral-800 text-[13px] text-[#0D0D0F] dark:text-white placeholder-[#71717A] dark:placeholder-zinc-500 focus:outline-none focus:border-[#0D0D0F] dark:focus:border-[#C9A96E] transition"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 w-7 h-7 rounded-full bg-[#F2EFE8] dark:bg-neutral-800 flex items-center justify-center text-[#71717A] hover:text-[#0D0D0F] dark:hover:text-white transition cursor-pointer"
                  aria-label="Clear search"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Content List */}
        <div
          className="p-4 overflow-y-auto space-y-2.5 flex-1 scrollbar-none"
          style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 20px)" }}
        >
          {filteredMessages.length === 0 ? (
            <div className="bg-[#FFFFFF] dark:bg-[#17181C] border border-[#E8E4DB] dark:border-neutral-800 rounded-2xl flex flex-col items-center justify-center py-14 px-6 text-center">
              <Star size={24} className="text-[#9A7A42] dark:text-[#C9A96E] mb-3 opacity-80" />
              <p className="text-[14px] font-semibold text-[#0D0D0F] dark:text-white">
                {searchQuery ? "No matching messages" : "No starred messages"}
              </p>
              <p className="text-[12.5px] text-[#71717A] dark:text-zinc-400 max-w-xs mt-1 leading-relaxed">
                {searchQuery
                  ? "Try searching for a different keyword."
                  : "Press and hold any message in this chat and tap Star to keep it handy here."}
              </p>
            </div>
          ) : (
            filteredMessages.map((msg) => {
              const isSelf = msg.senderId === currentUserId;
              const senderDisplayName = isSelf ? "You" : msg.senderName || partnerName;

              return (
                <div
                  key={msg.id}
                  onClick={() => onSelectMessage(msg.id)}
                  className="group relative p-3.5 rounded-2xl bg-[#FFFFFF] dark:bg-[#17181C] hover:bg-[#FAF8F4] dark:hover:bg-[#1D1F25] border border-[#E8E4DB] dark:border-neutral-800 hover:border-[#D8D2C5] dark:hover:border-neutral-700 transition cursor-pointer flex items-start gap-3 shadow-2xs"
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-[12.5px] font-semibold text-[#9A7A42] dark:text-[#C9A96E] truncate">
                        {senderDisplayName}
                      </span>
                      <span className="text-[11px] text-[#71717A] dark:text-zinc-400 tabular-nums shrink-0">
                        {formatMsgTime(msg.timestamp)}
                      </span>
                    </div>

                    {/* Image Attachment Preview */}
                    {msg.imageUrl && (
                      <div className="relative w-24 h-20 rounded-xl overflow-hidden mb-1.5 border border-[#E8E4DB] dark:border-neutral-700 bg-[#EFEAE0] dark:bg-black/40">
                        <img src={msg.imageUrl} alt="attachment" className="w-full h-full object-cover" />
                        <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded-sm bg-[#0D0D0F]/75 text-[9.5px] text-white inline-flex items-center gap-1">
                          <ImageIcon size={9} /> Photo
                        </span>
                      </div>
                    )}

                    {/* Voice Attachment */}
                    {msg.audioUrl && (
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#F7F4EE] dark:bg-white/[0.05] text-[12px] text-[#52525B] dark:text-zinc-300 mb-1">
                        <Mic size={12} className="text-[#9A7A42] dark:text-[#C9A96E]" />
                        <span>Voice message</span>
                      </div>
                    )}

                    {/* Document Attachment */}
                    {msg.fileUrl && (
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#F7F4EE] dark:bg-white/[0.05] text-[12px] text-[#52525B] dark:text-zinc-300 mb-1 truncate max-w-full">
                        <FileText size={12} className="text-[#9A7A42] dark:text-[#C9A96E] shrink-0" />
                        <span className="truncate">{msg.fileName || "Document"}</span>
                      </div>
                    )}

                    {/* Text Preview */}
                    {msg.text && (
                      <p className="text-[13.5px] text-[#0D0D0F] dark:text-zinc-200 line-clamp-3 leading-relaxed">
                        {msg.text}
                      </p>
                    )}
                  </div>

                  {/* Actions: Unstar & Jump */}
                  <div className="flex items-center gap-0.5 shrink-0 -mr-1">
                    <button
                      type="button"
                      title="Unstar message"
                      aria-label="Unstar message"
                      onClick={(e) => {
                        e.stopPropagation();
                        onUnstarMessage(msg.id);
                      }}
                      className="w-9 h-9 rounded-full text-[#9A7A42] dark:text-[#C9A96E] hover:bg-[#F7F4EE] dark:hover:bg-white/[0.06] active:scale-90 flex items-center justify-center transition cursor-pointer"
                    >
                      <Star size={15} fill="currentColor" />
                    </button>
                    <ChevronRight size={15} className="text-[#A1A1AA] dark:text-zinc-500 group-hover:translate-x-0.5 transition-transform" />
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

export default StarredMessagesModal;
