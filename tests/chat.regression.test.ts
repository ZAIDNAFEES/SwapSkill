import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { areMessageRowPropsEqual, type MemoizedMessageRowProps } from "../src/components/chat/MemoizedMessageRow";
import type { CachedChatMessage } from "../src/stores/appCacheStore";

const ROOT = path.resolve(import.meta.dirname, "..");

function readMessagesViewSource(): string {
  return fs.readFileSync(path.join(ROOT, "src", "components", "MessagesView.tsx"), "utf8");
}

function makeMessage(id: string, status: CachedChatMessage["status"] = "sent"): CachedChatMessage {
  return {
    id,
    clientMsgId: id,
    senderId: "user_a",
    text: `Message ${id}`,
    createdAt: 1_700_000_000_000,
    timestamp: 1_700_000_000_000,
    status,
    isRead: status === "seen",
    reactions: {},
    deletedFor: [],
  };
}

function makeRowProps(msg: CachedChatMessage): MemoizedMessageRowProps {
  return {
    msg,
    isSelf: true,
    isDeleted: false,
    isCallLog: false,
    isSameSender: false,
    showDateDivider: false,
    dateLabel: "Today",
    marginClass: "mt-2",
    isSelected: false,
    selectionMode: false,
    isHighlighted: false,
    isSwiping: false,
    swipeOffset: 0,
    showReactionsPalette: false,
    activeReactionEmoji: null,
    downloadingKey: null,
    downloadedKey: null,
    isNewlyArrived: false,
    isLocallyConfirmedSent: true,
    currentUserId: "user_a",
    otherUserId: "user_b",
    otherUserName: "Partner",
    currentUserProfile: null,
    otherUserProfile: null,
    participantIds: ["user_a", "user_b"],
    actionsRef: {
      current: {
        onToggleSelect: () => {},
        onBubbleContextMenu: () => {},
        onBubbleTouchStart: () => {},
        onBubbleTouchMove: () => {},
        onBubbleTouchEnd: () => {},
        onStartReply: () => {},
        onToggleActionsMenu: () => {},
        onReactToMessage: () => {},
        onScrollToMessage: () => {},
        onOpenViewOnce: () => {},
        onOpenFullscreenVideo: () => {},
        onOpenFullscreenImage: () => {},
        onDirectDownload: () => {},
        onRetrySend: () => {},
        onInitiateVideoCall: () => {},
        onInitiateVoiceCall: () => {},
        onTriggerBurst: () => {},
        onSetActiveReactionInfo: () => {},
        isHorizontalSwipeActive: () => false,
      },
    },
    hasOnStartCall: false,
  };
}

test("(a) opening a chat with an empty cache snapshot keeps loading and does not show 'Start a conversation'", () => {
  const src = readMessagesViewSource();

  // Empty cache snapshot before primary server snap must return early with loadingMessages=true
  assert.match(
    src,
    /const confirmedEmptyFromCacheOnly = isFromCache && allLoaded\.length === 0 && !hasPrimaryServerSnap;\s*if \(confirmedEmptyFromCacheOnly\) \{\s*setLoadingMessages\(true\);\s*return;\s*\}/
  );

  // Empty cache snapshot must NOT be added to loadedEmptyChatIdsRef before a confirmed server snapshot
  assert.match(
    src,
    /if \(allLoaded\.length > 0\) \{\s*loadedEmptyChatIdsRef\.current\.delete\(activeChat\.id\);\s*\} else if \(!isFromCache \|\| hasPrimaryServerSnap\) \{\s*loadedEmptyChatIdsRef\.current\.add\(activeChat\.id\);\s*\}/
  );

  // UI empty-state guard prevents showing "Start a conversation" until server confirms or unsaved stub
  assert.match(
    src,
    /\{messages\.length === 0 \?\s*\(\s*\(effectiveChat\?\._isUnsavedStub \|\| \(hasConfirmedServerSnap && !loadingMessages\)\) \?/
  );
  assert.match(src, /Start a conversation with/);
});

test("(b) confirmed empty server snapshot settles loading and unlocks the empty state", () => {
  const src = readMessagesViewSource();

  // Non-cache snapshot sets hasPrimaryServerSnap=true in handleSnapshotDocs before calling updateCombinedMessages
  assert.match(
    src,
    /if \(!snapshot\.metadata\?\.fromCache\) \{\s*hasPrimaryServerSnap = true;\s*\}/
  );

  // Server snapshot marks hasConfirmedServerSnap=true and clears loadingMessages=false
  assert.match(
    src,
    /if \(!isFromCache \|\| hasPrimaryServerSnap\) \{\s*setHasConfirmedServerSnap\(true\);\s*\}\s*setLoadingMessages\(false\);/
  );
});

test("(c) retrying a failed send reuses the same clientMsgId and updates existing bubble without creating duplicates", () => {
  const src = readMessagesViewSource();
  const sendSectionStart = src.indexOf("const handleSendMessage");
  const sendSectionEnd = src.indexOf("const handleTogglePinChat");
  const sendSection = src.slice(sendSectionStart, sendSectionEnd);

  // Retry entry point forwards msg.clientMsgId || msg.id as retryTempId
  assert.match(src, /onRetrySend:[\s\S]*?retryTempId:\s*msg\.clientMsgId \|\| msg\.id/);

  // handleSendMessage reuses retryTempId as tempId & clientMsgId and writes deterministically via doc(messagesRef, tempId)
  assert.match(sendSection, /const tempId = payload\.retryTempId \|\|/);
  assert.match(sendSection, /clientMsgId:\s*tempId/);
  assert.match(sendSection, /batch\.set\(doc\(messagesRef, tempId\), newMsgObj\);/);
  assert.doesNotMatch(sendSection, /addDoc\(messagesRef/);

  // Local optimistic updater replaces matching id/clientMsgId in place instead of appending a duplicate
  assert.match(
    sendSection,
    /const existingIdx = prev\.findIndex\(\(m\) => m\.id === tempId \|\| m\.clientMsgId === tempId\);\s*if \(existingIdx !== -1\) \{\s*return prev\.map\(\(m, i\) =>/
  );
});

test("(d) delivered/seen status update invalidates MemoizedMessageRow only for the updated bubble", () => {
  const beforeMsgs = Array.from({ length: 50 }, (_, idx) => makeMessage(`m_${idx}`, "sent"));
  const beforeProps = beforeMsgs.map((m) => makeRowProps(m));

  const targetIndex = 27;

  // Transition bubble #27 from sent -> delivered -> seen while cloning list references
  for (const nextStatus of ["delivered", "seen"] as const) {
    const afterProps = beforeMsgs.map((m, idx) =>
      makeRowProps(
        idx === targetIndex
          ? { ...m, status: nextStatus, isRead: nextStatus === "seen" }
          : { ...m, reactions: { ...m.reactions } }
      )
    );

    const rerenderedIndices: number[] = [];
    for (let i = 0; i < beforeProps.length; i++) {
      if (!areMessageRowPropsEqual(beforeProps[i], afterProps[i])) {
        rerenderedIndices.push(i);
      }
    }

    assert.deepEqual(
      rerenderedIndices,
      [targetIndex],
      `Expected only bubble ${targetIndex} to re-render on status=${nextStatus}, got ${rerenderedIndices.join(",")}`
    );
  }
});
