import React, { useState, useMemo } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Forward, Search, X, Check, Loader2, MessageSquare, Send } from "lucide-react";
import { UserAvatar } from "../UserAvatar";
import { resolveUserAvatarUrl } from "../../utils/avatar";
import { UserProfile, ChatDbSource } from "../../types";

export interface AvailableChat {
  id: string;
  name: string;
  avatarUrl?: string | null;
  isOnline?: boolean;
  isLegacy?: boolean;
  sourceDb?: ChatDbSource;
  sourceCollection?: "conversations" | "chats";
  participantIds?: string[];
  otherUserId?: string;
  otherUser?: UserProfile | null;
  lastMessage?: string;
}

export type ForwardTargetChat = AvailableChat;

export interface ForwardMessageModalProps {
  isOpen: boolean;
  currentUserId?: string;
  availableChats?: AvailableChat[];
  chats?: ForwardTargetChat[];
  forwardMessages?: any[];
  messagesCount?: number;
  profilesCache?: Record<string, UserProfile>;
  onForward?: (targetChatIds: string[]) => Promise<void> | void;
  onForwardToChat?: (targetChat: ForwardTargetChat) => Promise<void>;
  onClose: () => void;
}

export const ForwardMessageModal: React.FC<ForwardMessageModalProps> = ({
  isOpen,
  currentUserId = "",
  availableChats,
  chats,
  forwardMessages,
  messagesCount,
  profilesCache = {},
  onForward,
  onForwardToChat,
  onClose,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedChatIds, setSelectedChatIds] = useState<Set<string>>(new Set());
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Normalize chats list safely
  const rawList: AvailableChat[] = useMemo(() => {
    return availableChats || chats || [];
  }, [availableChats, chats]);

  // Compute number of messages being forwarded
  const totalMessagesCount = useMemo(() => {
    if (forwardMessages && Array.isArray(forwardMessages)) {
      return forwardMessages.length;
    }
    if (typeof messagesCount === "number") {
      return messagesCount;
    }
    return 1;
  }, [forwardMessages, messagesCount]);

  // Filter conversations based on query
  const filteredChats = useMemo(() => {
    const list = rawList || [];
    const q = searchQuery.toLowerCase().trim();
    if (!q) return list;

    return list.filter((c) => {
      if (!c) return false;
      const otherId = c.otherUserId || c.participantIds?.find((id) => id && id !== currentUserId);
      const profile = (otherId ? profilesCache[otherId] : null) || c.otherUser;

      const chatName = c.name?.toLowerCase() || "";
      const profileName = profile?.fullName?.toLowerCase() || "";
      const username = profile?.username?.toLowerCase() || "";
      const lastMsg = c.lastMessage?.toLowerCase() || "";

      return (
        chatName.includes(q) ||
        profileName.includes(q) ||
        username.includes(q) ||
        lastMsg.includes(q)
      );
    });
  }, [rawList, searchQuery, currentUserId, profilesCache]);

  const handleToggleSelectChat = (chatId: string) => {
    setSelectedChatIds((prev) => {
      const next = new Set(prev);
      if (next.has(chatId)) {
        next.delete(chatId);
      } else {
        next.add(chatId);
      }
      return next;
    });
  };

  const handleExecuteSend = async (targetIds: string[]) => {
    if (targetIds.length === 0 || isSubmitting) return;
    setIsSubmitting(true);
    try {
      if (onForward) {
        await onForward(targetIds);
      } else if (onForwardToChat) {
        for (const id of targetIds) {
          const target = rawList.find((c) => c.id === id);
          if (target) {
            await onForwardToChat(target);
          }
        }
      }
      setSelectedChatIds(new Set());
      onClose();
    } catch (err) {
      console.error("Forward execution failed:", err);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <AnimatePresence>
      <div 
        id="forward-message-modal-overlay"
        role="dialog"
        aria-modal="true"
        aria-label="Forward message"
        className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-hidden select-none font-sans"
      >
        {/* Backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={onClose}
          className="fixed inset-0 bg-[#1B4370]/55 backdrop-blur-sm cursor-pointer"
        />

        {/* Modal Card */}
        <motion.div
          initial={{ opacity: 0, y: 24, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 18, scale: 0.96 }}
          transition={{ type: "spring", stiffness: 420, damping: 32 }}
          className="relative z-10 w-full sm:max-w-md bg-[#F7F9FC] text-[#15202E] border border-[#E2E8F0] rounded-t-[28px] sm:rounded-[28px] shadow-[0_24px_64px_rgba(27,67,112,0.22)] overflow-hidden flex flex-col max-h-[85vh] sm:max-h-[600px]"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="px-5 py-4 bg-[#FFFFFF] border-b border-[#E2E8F0] flex items-center justify-between shrink-0">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] text-[#15202E] flex items-center justify-center shrink-0">
                <Forward size={17} />
              </div>
              <div>
                <h3 className="font-display text-[15px] font-bold text-[#15202E] tracking-tight">
                  Forward {totalMessagesCount > 1 ? `${totalMessagesCount} messages` : "message"}
                </h3>
                <p className="text-[11.5px] text-[#526275]">
                  {selectedChatIds.size > 0 
                    ? `${selectedChatIds.size} recipient${selectedChatIds.size > 1 ? "s" : ""} selected` 
                    : "Select a conversation to forward to"}
                </p>
              </div>
            </div>
            <button
              id="forward-modal-close-btn"
              onClick={onClose}
              className="ss-btn ss-btn-tertiary ss-btn-icon-sm !rounded-full shrink-0"
              title="Close"
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>

          {/* Search Input */}
          <div className="p-3 border-b border-[#E2E8F0] bg-[#FFFFFF] shrink-0">
            <div className="relative flex items-center">
              <Search size={14} className="absolute left-3.5 text-[#526275] pointer-events-none" />
              <input
                id="forward-search-input"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search conversations..."
                className="w-full h-10 pl-9 pr-9 bg-[#EBF1F8] border border-[#E2E8F0] rounded-xl text-xs sm:text-sm text-[#15202E] placeholder-[#7B8A9C] focus:outline-none focus:border-[#1B4370] transition"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2.5 w-6 h-6 rounded-full bg-[#EBF1F8] hover:bg-[#EBF1F8] text-[#526275] hover:text-[#15202E] flex items-center justify-center transition cursor-pointer"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>

          {/* Conversations List */}
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5 scrollbar-none">
            {filteredChats.length === 0 ? (
              <div className="py-12 flex flex-col items-center justify-center text-center px-4">
                <MessageSquare size={32} className="text-[#7B8A9C] mb-2" />
                <p className="text-xs sm:text-sm text-[#526275]">No conversations found</p>
              </div>
            ) : (
              filteredChats.map((chat) => {
                const otherId = chat.otherUserId || chat.participantIds?.find((id) => id && id !== currentUserId);
                const profile = (otherId ? profilesCache[otherId] : null) || chat.otherUser;
                const displayName = chat.name || profile?.fullName || profile?.username || "Conversation";
                const displayPhoto = resolveUserAvatarUrl(profile, { explicitSrc: chat.avatarUrl });
                const isSelected = selectedChatIds.has(chat.id);

                return (
                  <div
                    key={chat.id}
                    id={`forward-item-${chat.id}`}
                    onClick={() => handleToggleSelectChat(chat.id)}
                    className={`flex items-center justify-between p-2.5 rounded-2xl cursor-pointer transition select-none border ${
                      isSelected 
                        ? "bg-[#EBF1F8] border-[#1B4370]/45 shadow-2xs" 
                        : "bg-[#FFFFFF] hover:bg-[#EBF1F8] border-[#E2E8F0]"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1 mr-3">
                      <div className="relative shrink-0">
                        <UserAvatar
                          user={profile}
                          userId={otherId}
                          src={displayPhoto}
                          name={displayName}
                          className="w-10 h-10 border border-[#E2E8F0]"
                        />
                        {chat.isOnline && (
                          <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-[#1B4370] ring-2 ring-[#FFFFFF]" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs sm:text-sm font-semibold text-[#15202E] truncate">
                          {displayName}
                        </div>
                        <div className="text-[11px] text-[#526275] truncate">
                          {chat.lastMessage || (profile?.username ? `@${profile.username}` : "SwapSkill chat")}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <div
                        className={`w-5 h-5 rounded-full flex items-center justify-center border transition ${
                          isSelected
                            ? "bg-[#1B4370] border-[#1B4370] text-white"
                            : "border-[#CBD5E1] bg-[#EBF1F8]"
                        }`}
                      >
                        {isSelected && <Check size={12} strokeWidth={3} />}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Bottom Send Action Toolbar */}
          <div className="p-3.5 border-t border-[#E2E8F0] bg-[#FFFFFF] flex items-center justify-between gap-3 shrink-0">
            <div className="text-xs text-[#526275] truncate">
              {selectedChatIds.size === 0 ? (
                <span>Select at least 1 chat</span>
              ) : (
                <span className="text-[#15202E] font-medium">
                  {selectedChatIds.size} recipient{selectedChatIds.size > 1 ? "s" : ""} selected
                </span>
              )}
            </div>

            <button
              id="forward-modal-send-btn"
              type="button"
              disabled={selectedChatIds.size === 0 || isSubmitting}
              onClick={() => handleExecuteSend(Array.from(selectedChatIds))}
              className={`ss-btn ss-btn-md shrink-0 ${
                selectedChatIds.size > 0 && !isSubmitting
                  ? "ss-btn-primary"
                  : "ss-btn-secondary"
              }`}
            >
              {isSubmitting ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>Forwarding...</span>
                </>
              ) : (
                <>
                  <Send size={13} />
                  <span>Forward</span>
                </>
              )}
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};

export default ForwardMessageModal;
