import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  Copy,
  Film,
  MessageSquare,
  RotateCcw,
  Search,
  Send,
  Share2,
  Swords,
  X,
} from "lucide-react";
import { useApp } from "../../context/AppContext";
import {
  shareFaceOffChallengeToChats,
  type ShareFaceOffChatTarget,
  type ShareFaceOffUserTarget,
} from "../../services/faceOffService";
import {
  getCachedChatMessages,
  setCachedChatMessages,
  type CachedChatMessage,
} from "../../stores/appCacheStore";
import type { FaceOffBattle } from "../../types/faceOff";
import type { Chat, UserProfile } from "../../types";
import { resolveUserAvatarUrl } from "../../utils/avatar";
import { UserAvatar } from "../UserAvatar";

interface FaceOffShareModalProps {
  isOpen: boolean;
  battle: FaceOffBattle | null;
  currentUserId: string;
  onClose: () => void;
  onShared?: (message: string) => void;
}

interface ShareRecipientOption {
  key: string;
  uid?: string;
  chatId: string;
  chat?: Chat;
  profile?: UserProfile | null;
  displayName: string;
  username?: string;
  avatarUrl?: string;
  target: ShareFaceOffChatTarget | ShareFaceOffUserTarget;
}

type SendPhase = "idle" | "sent" | "error";

export default function FaceOffShareModal({
  isOpen,
  battle,
  currentUserId,
  onClose,
  onShared,
}: FaceOffShareModalProps) {
  const { chats, profilesCache, discoveryUsers, currentUserProfile } = useApp();
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("");
  const [sendPhase, setSendPhase] = useState<SendPhase>("idle");
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Deduplication guards: prevent duplicate sends per (battle, recipient) and reuse idempotent clientMsgIds across retries
  const sendLockRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);
  const clientMsgIdMapRef = useRef<Map<string, string>>(new Map());
  const sentKeysForBattleRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setSendPhase("idle");
    setErrorMsg(null);
    setSelectedKeys(new Set());
    setNote("");
    clientMsgIdMapRef.current.clear();
    sentKeysForBattleRef.current.clear();
    sendLockRef.current = false;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, [battle?.id, isOpen]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  // Show ONLY recipient's profile picture and name — no last-message previews, snippets, timestamps, or subtitles
  const recipients = useMemo<ShareRecipientOption[]>(() => {
    const list: ShareRecipientOption[] = [];
    const coveredUserIds = new Set<string>();

    (chats || []).forEach((chat) => {
      if (!chat?.id) return;
      if (chat.requestStatus === "declined" || chat.requestStatus === "deleted") return;
      const otherUid =
        chat.otherUserId || chat.participantIds?.find((id) => id && id !== currentUserId) || "";
      if (otherUid) coveredUserIds.add(otherUid);
      const profile = (otherUid ? profilesCache[otherUid] : null) || null;
      const displayName =
        profile?.fullName ||
        profile?.displayName ||
        chat.otherUserName ||
        (profile?.username ? `@${profile.username}` : "SwapSkill Member");
      const avatarUrl = resolveUserAvatarUrl(profile, {
        explicitSrc: chat.otherUserPhoto,
      });

      list.push({
        key: `chat:${chat.id}`,
        uid: otherUid || undefined,
        chatId: chat.id,
        chat,
        profile,
        displayName,
        username: profile?.username,
        avatarUrl,
        target: {
          type: "chat",
          chatId: chat.id,
          sourceCollection: chat.sourceCollection || (chat.isLegacy ? "chats" : "conversations"),
          sourceDb: chat.sourceDb === "legacyDefault" ? "legacyDefault" : "primary",
          otherUserId: otherUid || undefined,
          targetKey: `chat:${chat.id}`,
        },
      });
    });

    (discoveryUsers || []).forEach((user) => {
      if (!user?.uid || user.uid === currentUserId || coveredUserIds.has(user.uid)) return;
      coveredUserIds.add(user.uid);
      const displayName =
        user.fullName || user.displayName || (user.username ? `@${user.username}` : "SwapSkill Member");
      const avatarUrl = resolveUserAvatarUrl(user);
      const sortedIds = [currentUserId, user.uid].sort();
      list.push({
        key: `user:${user.uid}`,
        uid: user.uid,
        chatId: `${sortedIds[0]}_${sortedIds[1]}`,
        profile: user,
        displayName,
        username: user.username,
        avatarUrl,
        target: {
          type: "user",
          userId: user.uid,
          targetKey: `user:${user.uid}`,
        },
      });
    });

    return list;
  }, [chats, profilesCache, discoveryUsers, currentUserId]);

  const filteredRecipients = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return recipients;
    return recipients.filter((r) => {
      const handle = r.username?.toLowerCase() || "";
      return r.displayName.toLowerCase().includes(q) || handle.includes(q);
    });
  }, [recipients, searchQuery]);

  if (!isOpen || !battle) return null;

  const shareUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}${window.location.pathname}?faceoff=${encodeURIComponent(battle.id)}`
      : `?faceoff=${encodeURIComponent(battle.id)}`;

  const previewThumb = battle.referenceImageUrl || battle.thumbnailA || battle.thumbnailB || "";

  const toggleSelect = (key: string) => {
    if (sendPhase === "sent") return;
    setErrorMsg(null);
    if (sendPhase === "error") setSendPhase("idle");
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const getStableClientMsgId = (recipientKey: string): string => {
    const mapKey = `${battle.id}:${recipientKey}`;
    const existing = clientMsgIdMapRef.current.get(mapKey);
    if (existing) return existing;
    const generated = `fo_${battle.id}_${currentUserId}_${recipientKey}_${Date.now()}`.replace(
      /[^A-Za-z0-9_-]/g,
      "_"
    );
    clientMsgIdMapRef.current.set(mapKey, generated);
    return generated;
  };

  const applyOptimisticMessages = (chosen: ShareRecipientOption[], noteText: string) => {
    const nowMs = Date.now();
    const trimmedNote = noteText.trim().slice(0, 400);
    // Keep only optional user note in text; challenge renders as one clean Instagram-style card
    const msgText = trimmedNote;
    const previewText = `Shared challenge: ${battle.challengeTitle}`.slice(0, 240);

    const sharePayload = {
      battleId: battle.id,
      challengeTitle: String(battle.challengeTitle || "Skill Face-Off").slice(0, 140),
      skillName: String(battle.skillName || "Skill").slice(0, 80),
      ...(battle.creatorId ? { creatorId: String(battle.creatorId).slice(0, 128) } : {}),
      creatorName: String(battle.creatorName || "Creator").slice(0, 100),
      ...(battle.creatorPhoto ? { creatorPhoto: String(battle.creatorPhoto).slice(0, 1000) } : {}),
      ...(battle.opponentName ? { opponentName: String(battle.opponentName).slice(0, 100) } : {}),
      status: String(battle.status || "open").slice(0, 32),
      battleMode: battle.battleMode,
      ...(battle.referenceImageUrl || battle.thumbnailA
        ? { thumbnailUrl: String(battle.referenceImageUrl || battle.thumbnailA).slice(0, 1000) }
        : {}),
      ...(battle.referenceVideoUrl
        ? { videoUrl: String(battle.referenceVideoUrl).slice(0, 1000) }
        : {}),
    };

    chosen.forEach((recipient) => {
      const clientMsgId = getStableClientMsgId(recipient.key);
      const chatId = recipient.chatId;
      if (!chatId) return;

      const existing = getCachedChatMessages(chatId);
      const alreadyPresent = existing.some(
        (m) => m.id === clientMsgId || m.clientMsgId === clientMsgId
      );

      if (alreadyPresent) {
        setCachedChatMessages(
          chatId,
          existing.map((m) =>
            m.id === clientMsgId || m.clientMsgId === clientMsgId
              ? { ...m, sendError: false, _optimisticPending: true }
              : m
          )
        );
      } else {
        const optimisticMsg: CachedChatMessage = {
          id: clientMsgId,
          clientMsgId,
          senderId: currentUserId,
          text: msgText,
          faceOffShare: sharePayload,
          createdAt: nowMs,
          timestamp: nowMs,
          clientTimestamp: nowMs,
          status: "sent",
          _optimisticPending: true,
          sendError: false,
        };
        setCachedChatMessages(chatId, [...existing, optimisticMsg]);
      }

      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("swapskill_patch_chat_local", {
            detail: {
              chatId,
              patch: {
                lastMessage: previewText,
                lastMessageTime: nowMs,
                lastMessageAt: nowMs,
                lastMessageSenderId: currentUserId,
              },
            },
          })
        );
      }
    });
  };

  const markOptimisticOutcome = (
    chosen: ShareRecipientOption[],
    failedKeySet: Set<string>
  ) => {
    chosen.forEach((recipient) => {
      const clientMsgId = clientMsgIdMapRef.current.get(`${battle.id}:${recipient.key}`);
      if (!clientMsgId || !recipient.chatId) return;
      const isFailed = failedKeySet.has(recipient.key);
      const existing = getCachedChatMessages(recipient.chatId);
      if (!existing.length) return;
      setCachedChatMessages(
        recipient.chatId,
        existing.map((m) =>
          m.id === clientMsgId || m.clientMsgId === clientMsgId
            ? {
                ...m,
                _optimisticPending: false,
                sendError: isFailed,
              }
            : m
        )
      );
    });
  };

  const handleSendToChats = async () => {
    if (selectedKeys.size === 0 || sendLockRef.current || sendPhase === "sent") return;

    const candidateRecipients = recipients.filter(
      (r) => selectedKeys.has(r.key) && !sentKeysForBattleRef.current.has(r.key)
    );
    if (candidateRecipients.length === 0) {
      setSendPhase("sent");
      onShared?.("Already sent to selected chats.");
      closeTimerRef.current = window.setTimeout(() => onClose(), 320);
      return;
    }

    sendLockRef.current = true;
    setErrorMsg(null);

    // 1. Apply 0ms optimistic message & chat list updates, and show immediate "Sent" feedback
    applyOptimisticMessages(candidateRecipients, note);
    setSendPhase("sent");

    const targetsWithIds = candidateRecipients.map((r) => ({
      ...r.target,
      targetKey: r.key,
      clientMsgId: getStableClientMsgId(r.key),
    }));

    // 2. Auto-close shortly like Instagram Reels unless an error surfaces first
    let modalClosed = false;
    closeTimerRef.current = window.setTimeout(() => {
      modalClosed = true;
      onShared?.(
        `Challenge sent to ${candidateRecipients.length} ${
          candidateRecipients.length === 1 ? "chat" : "chats"
        }.`
      );
      onClose();
    }, 420);

    try {
      const res = await shareFaceOffChallengeToChats({
        currentUserId,
        battle,
        targets: targetsWithIds,
        note,
        selfFollowingList: currentUserProfile?.followingList,
      });

      const failedSet = new Set(res.failedKeys);
      candidateRecipients.forEach((r) => {
        if (!failedSet.has(r.key)) {
          sentKeysForBattleRef.current.add(r.key);
        }
      });
      markOptimisticOutcome(candidateRecipients, failedSet);

      if (res.failedKeys.length > 0) {
        if (closeTimerRef.current !== null) {
          window.clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
        if (!modalClosed) {
          setSelectedKeys(new Set(res.failedKeys));
          setSendPhase("error");
          setErrorMsg(
            `Sent ${res.sentCount}/${candidateRecipients.length}. Tap Retry to resend the remaining ${res.failedKeys.length}.`
          );
        } else {
          onShared?.(
            `Could not send to ${res.failedKeys.length} chat(s). Open chat to tap Retry.`
          );
        }
      }
    } catch (err: any) {
      const allFailed = new Set<string>(candidateRecipients.map((r) => r.key));
      markOptimisticOutcome(candidateRecipients, allFailed);
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (!modalClosed) {
        setSendPhase("error");
        setErrorMsg(err?.message || "Could not send challenge. Tap Retry.");
      } else {
        onShared?.("Send failed. Open the chat and tap Retry.");
      }
    } finally {
      sendLockRef.current = false;
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      onShared?.("Challenge link copied to clipboard.");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setErrorMsg("Could not copy challenge link.");
    }
  };

  const handleNativeShare = async () => {
    if (typeof navigator === "undefined" || typeof navigator.share !== "function") {
      await handleCopyLink();
      return;
    }
    try {
      await navigator.share({
        title: `${battle.challengeTitle} · Skill Face-Off`,
        text: `Check out "${battle.challengeTitle}" (${battle.skillName}) on SwapSkill.`,
        url: shareUrl,
      });
    } catch {
      // User dismissed share sheet
    }
  };

  return (
    <AnimatePresence>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Share Skill Face-Off"
        className="fixed inset-0 z-[130] flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-hidden select-none font-sans"
      >
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
          className="fixed inset-0 bg-[#0F172A]/55 backdrop-blur-sm cursor-pointer"
        />

        <motion.div
          initial={{ opacity: 0, y: 24, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 18, scale: 0.97 }}
          transition={{ type: "spring", stiffness: 420, damping: 32 }}
          onClick={(e) => e.stopPropagation()}
          className="relative z-10 w-full sm:max-w-md bg-[#F7F9FC] text-[#111827] border border-black/[0.08] rounded-t-[26px] sm:rounded-[26px] shadow-[0_24px_64px_rgba(17,24,39,0.24)] overflow-hidden flex flex-col max-h-[84vh] sm:max-h-[620px]"
        >
          {/* Header */}
          <div className="px-5 py-3.5 bg-white border-b border-black/[0.07] flex items-center justify-between shrink-0">
            <div className="min-w-0">
              <h3 className="text-[15.5px] font-semibold text-[#111827] tracking-[-0.01em] truncate">
                Share Challenge
              </h3>
              <p className="text-[11.5px] text-[#6B7280] truncate">
                Tap people to send right away
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close share sheet"
              className="w-8 h-8 rounded-full bg-[#F3F4F6] hover:bg-[#E5E7EB] text-[#4B5563] flex items-center justify-center transition cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Challenge Compact Preview */}
          <div className="px-4 py-2.5 bg-white border-b border-black/[0.06] flex items-center gap-3 shrink-0">
            <div className="w-10 h-10 rounded-xl overflow-hidden bg-[#111827] shrink-0 flex items-center justify-center">
              {battle.referenceVideoUrl ? (
                <div className="relative w-full h-full flex items-center justify-center bg-gradient-to-br from-[#163A63] to-[#111827] text-white">
                  <Film className="w-4 h-4" />
                </div>
              ) : previewThumb ? (
                <img
                  src={previewThumb}
                  alt={battle.challengeTitle}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <Swords className="w-4 h-4 text-white" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold text-[#111827] truncate">
                {battle.challengeTitle}
              </p>
              <p className="text-[11.5px] text-[#6B7280] truncate">{battle.skillName}</p>
            </div>
          </div>

          {/* Search Bar */}
          <div className="px-3.5 py-2.5 bg-white border-b border-black/[0.06] shrink-0">
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 absolute left-3 text-[#6B7280] pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search people..."
                className="w-full h-9.5 pl-8.5 pr-8 bg-[#F3F4F6] border border-transparent focus:border-[#163A63] focus:bg-white rounded-xl text-[13px] text-[#111827] placeholder-[#6B7280] focus:outline-none transition"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear search"
                  className="absolute right-2.5 text-[#6B7280] hover:text-[#111827] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {errorMsg && (
            <div className="mx-3.5 mt-2.5 px-3 py-2 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] text-[#A33634] text-[12px] font-medium flex items-center justify-between gap-2 shrink-0">
              <span className="min-w-0 flex-1">{errorMsg}</span>
              <button
                type="button"
                onClick={() => void handleSendToChats()}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#A33634] text-white text-[11.5px] font-semibold cursor-pointer hover:opacity-90"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Retry</span>
              </button>
            </div>
          )}

          {/* Recipients List: Profile Picture & Name ONLY */}
          <div className="flex-1 overflow-y-auto px-3 py-2.5 space-y-1.5">
            {filteredRecipients.length === 0 ? (
              <div className="py-10 flex flex-col items-center text-center px-4">
                <MessageSquare className="w-7 h-7 text-[#9CA3AF] mb-2" />
                <p className="text-[13px] font-medium text-[#4B5563]">No people found</p>
                <p className="text-[11.5px] text-[#6B7280] mt-0.5">
                  Copy the link below to share this challenge anywhere.
                </p>
              </div>
            ) : (
              filteredRecipients.map((item) => {
                const isSelected = selectedKeys.has(item.key);
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => toggleSelect(item.key)}
                    className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-2xl border text-left transition cursor-pointer ${
                      isSelected
                        ? "bg-[#EBF1F8] border-[#163A63]/40"
                        : "bg-white hover:bg-[#F3F4F6]/80 border-black/[0.06]"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <UserAvatar
                        user={item.profile}
                        userId={item.uid}
                        src={item.avatarUrl}
                        name={item.displayName}
                        className="w-10 h-10 border border-black/[0.08] shrink-0"
                      />
                      <p className="text-[13.5px] font-semibold text-[#111827] truncate min-w-0 flex-1">
                        {item.displayName}
                      </p>
                    </div>

                    <span
                      className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 transition ${
                        isSelected
                          ? "bg-[#163A63] border-[#163A63] text-white"
                          : "border-[#CBD5E1] bg-white"
                      }`}
                    >
                      {isSelected && <Check className="w-3 h-3" strokeWidth={3} />}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {/* Optional Note + Instant Send + Quick Copy/External Share */}
          <div
            className="px-4 pt-3 bg-white border-t border-black/[0.07] space-y-2.5 shrink-0"
            style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 14px)" }}
          >
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={240}
              placeholder="Write a message (optional)..."
              className="w-full h-9.5 px-3 rounded-xl bg-[#F3F4F6] border border-transparent focus:border-[#163A63] focus:bg-white text-[13px] text-[#111827] placeholder-[#6B7280] focus:outline-none transition"
            />

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyLink()}
                className="h-10 px-3 rounded-xl border border-black/[0.1] bg-white hover:bg-[#F3F4F6] text-[12.5px] font-semibold text-[#111827] inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-[#163A63]" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? "Copied" : "Copy link"}</span>
              </button>

              {typeof navigator !== "undefined" && typeof navigator.share === "function" && (
                <button
                  type="button"
                  onClick={() => void handleNativeShare()}
                  aria-label="Share outside SwapSkill"
                  className="h-10 w-10 rounded-xl border border-black/[0.1] bg-white hover:bg-[#F3F4F6] text-[#111827] inline-flex items-center justify-center cursor-pointer shrink-0 transition"
                >
                  <Share2 className="w-4 h-4" />
                </button>
              )}

              <button
                type="button"
                disabled={selectedKeys.size === 0 || sendPhase === "sent"}
                onClick={() => void handleSendToChats()}
                className={`flex-1 h-10 px-4 rounded-xl text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  sendPhase === "sent"
                    ? "bg-[#163A63] text-white"
                    : sendPhase === "error"
                    ? "bg-[#A33634] hover:opacity-95 text-white"
                    : selectedKeys.size > 0
                    ? "bg-[#111827] hover:bg-[#163A63] text-white"
                    : "bg-[#E5E7EB] text-[#6B7280] cursor-not-allowed"
                }`}
              >
                {sendPhase === "sent" ? (
                  <>
                    <Check className="w-4 h-4" strokeWidth={2.5} />
                    <span>Sent</span>
                  </>
                ) : sendPhase === "error" ? (
                  <>
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Retry</span>
                  </>
                ) : (
                  <>
                    <Send className="w-3.5 h-3.5" />
                    <span>
                      {selectedKeys.size > 0
                        ? `Send to ${selectedKeys.size}`
                        : "Select chat"}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
