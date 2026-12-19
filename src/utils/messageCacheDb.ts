/**
 * IndexedDB + synchronous in-memory message cache for instant chat open.
 * Keeps up to 100 recent messages per chat scoped by user UID, logs storage warnings,
 * and falls back gracefully to in-memory cache if IndexedDB is unavailable.
 */

const DB_NAME = "swapskill_msg_cache_v1";
const DB_VERSION = 1;
const STORE_NAME = "chat_messages";
export const MAX_CACHED_MESSAGES_PER_CHAT = 100;

interface StoredChatCacheRecord {
  key: string;
  uid: string;
  chatId: string;
  messages: any[];
  updatedAt: number;
}

// Synchronous module-level memory map for 0ms reads before React state flushes
const syncMemoryMap = new Map<string, any[]>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function makeRecordKey(uid: string, chatId: string): string {
  return `${uid || "anon"}::${chatId}`;
}

export function sanitizeSerializableMessage(m: any): any {
  if (!m || typeof m !== "object") return m;
  const parseTs = (val: any): number | undefined => {
    if (val === undefined || val === null) return undefined;
    if (typeof val === "number") return Number.isFinite(val) ? val : undefined;
    if (typeof val.toMillis === "function") return val.toMillis();
    if (typeof val.seconds === "number") return val.seconds * 1000 + Math.floor((val.nanoseconds || 0) / 1e6);
    if (val instanceof Date) return val.getTime();
    if (typeof val === "string") {
      const parsed = Date.parse(val);
      return Number.isNaN(parsed) ? undefined : parsed;
    }
    return undefined;
  };

  const createdMs = parseTs(m.createdAt) ?? parseTs(m.timestamp) ?? m.clientTimestamp;
  const copy: Record<string, any> = { ...m };
  if (createdMs !== undefined) {
    copy.createdAt = createdMs;
    copy.timestamp = createdMs;
    if (!copy.clientTimestamp) copy.clientTimestamp = createdMs;
  }
  const readMs = parseTs(m.readAt);
  if (readMs !== undefined) copy.readAt = readMs;
  const delivMs = parseTs(m.deliveredAt);
  if (delivMs !== undefined) copy.deliveredAt = delivMs;
  const openMs = parseTs(m.openedAt);
  if (openMs !== undefined) copy.openedAt = openMs;
  delete copy._hasPendingWrites;
  return copy;
}

export function haveMessagesChangedForCache(prev: any[] | undefined | null, next: any[]): boolean {
  if (!Array.isArray(prev)) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (!a || !b) return true;
    if (
      a.id !== b.id ||
      a.clientMsgId !== b.clientMsgId ||
      (a.text || "") !== (b.text || "") ||
      a.status !== b.status ||
      Boolean(a.isRead) !== Boolean(b.isRead) ||
      Boolean(a.deleted) !== Boolean(b.deleted) ||
      Boolean(a.isDeleted) !== Boolean(b.isDeleted) ||
      Boolean(a.isEdited) !== Boolean(b.isEdited) ||
      Boolean(a.sendError) !== Boolean(b.sendError) ||
      Boolean(a._optimisticPending) !== Boolean(b._optimisticPending) ||
      (a.openedBy?.length || 0) !== (b.openedBy?.length || 0) ||
      JSON.stringify(a.reactions || null) !== JSON.stringify(b.reactions || null)
    ) {
      return true;
    }
  }
  return false;
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        try {
          const database = req.result;
          if (!database.objectStoreNames.contains(STORE_NAME)) {
            const store = database.createObjectStore(STORE_NAME, { keyPath: "key" });
            store.createIndex("uid", "uid", { unique: false });
          }
        } catch (err) {
          console.warn("IndexedDB upgrade warning (falling back to memory cache):", err);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        console.warn("IndexedDB open failed (falling back to memory cache):", req.error);
        resolve(null);
      };
      req.onblocked = () => {
        console.warn("IndexedDB open blocked (falling back to memory cache)");
        resolve(null);
      };
    } catch (err) {
      console.warn("IndexedDB initialization failed (falling back to memory cache):", err);
      resolve(null);
    }
  });

  return dbPromise;
}

export function getSyncMemoryCachedMessages(uid: string, chatId: string): any[] | null {
  if (!chatId) return null;
  return syncMemoryMap.get(makeRecordKey(uid, chatId)) || null;
}

export function setSyncMemoryCachedMessages(uid: string, chatId: string, messages: any[]): any[] {
  const limited = messages
    .filter((m) => m && !m._syntheticPreview)
    .slice(-MAX_CACHED_MESSAGES_PER_CHAT)
    .map(sanitizeSerializableMessage);
  syncMemoryMap.set(makeRecordKey(uid, chatId), limited);
  return limited;
}

export async function writeChatMessagesToIdb(uid: string, chatId: string, messages: any[]): Promise<void> {
  if (!uid || !chatId) return;
  const key = makeRecordKey(uid, chatId);
  const limited = messages
    .filter((m) => m && !m._syntheticPreview)
    .slice(-MAX_CACHED_MESSAGES_PER_CHAT)
    .map(sanitizeSerializableMessage);
  syncMemoryMap.set(key, limited);

  const database = await openCacheDb();
  if (!database) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = database.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const record: StoredChatCacheRecord = {
        key,
        uid,
        chatId,
        messages: limited,
        updatedAt: Date.now(),
      };
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => {
        console.warn("IndexedDB write transaction error:", tx.error);
        resolve();
      };
      tx.onabort = () => {
        console.warn("IndexedDB write transaction aborted:", tx.error);
        resolve();
      };
    } catch (err) {
      console.warn("IndexedDB write failed (memory cache preserved):", err);
      resolve();
    }
  });
}

export async function readChatMessagesFromIdb(uid: string, chatId: string): Promise<any[] | null> {
  if (!uid || !chatId) return null;
  const key = makeRecordKey(uid, chatId);
  const inMem = syncMemoryMap.get(key);
  if (inMem && inMem.length > 0) return inMem;

  const database = await openCacheDb();
  if (!database) return null;

  return new Promise((resolve) => {
    try {
      const tx = database.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const res = req.result as StoredChatCacheRecord | undefined;
        if (res && Array.isArray(res.messages)) {
          syncMemoryMap.set(key, res.messages);
          resolve(res.messages);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        console.warn("IndexedDB read error:", req.error);
        resolve(null);
      };
    } catch (err) {
      console.warn("IndexedDB read failed (using memory fallback):", err);
      resolve(null);
    }
  });
}

export async function hydrateTopRecentMessagesFromIdb(uid: string, chatIds: string[]): Promise<Record<string, any[]>> {
  const result: Record<string, any[]> = {};
  if (!uid || !Array.isArray(chatIds) || chatIds.length === 0) return result;
  const topIds = chatIds.slice(0, 10);
  await Promise.all(
    topIds.map(async (chatId) => {
      const msgs = await readChatMessagesFromIdb(uid, chatId);
      if (msgs && msgs.length > 0) {
        result[chatId] = msgs.slice(-MAX_CACHED_MESSAGES_PER_CHAT);
      }
    })
  );
  return result;
}

export async function hydrateAllUserMessagesFromIdb(uid: string): Promise<Record<string, any[]>> {
  if (!uid) return {};
  const database = await openCacheDb();
  const result: Record<string, any[]> = {};
  if (!database) return result;

  await new Promise<void>((resolve) => {
    try {
      const tx = database.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const idx = store.index("uid");
      const req = idx.getAll(uid);
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as StoredChatCacheRecord[]) : [];
        rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        for (const row of rows) {
          if (row && row.chatId && Array.isArray(row.messages) && row.messages.length > 0) {
            const limited = row.messages.slice(-MAX_CACHED_MESSAGES_PER_CHAT);
            result[row.chatId] = limited;
            syncMemoryMap.set(makeRecordKey(uid, row.chatId), limited);
          }
        }
        resolve();
      };
      req.onerror = () => {
        console.warn("IndexedDB hydrateAll error:", req.error);
        resolve();
      };
    } catch (err) {
      console.warn("IndexedDB hydrateAll failed (using memory fallback):", err);
      resolve();
    }
  });

  return result;
}
