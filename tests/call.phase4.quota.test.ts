import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

test("Phase 4: callSignalingService tracks multiple listeners per callId and unsubscribes all on termination", () => {
  const src = read("src/services/callSignalingService.ts");
  assert.match(src, /private activeCallListeners = new Map<string, Set<Unsubscribe>>\(\);/);
  assert.match(src, /this\.trackCallListener\(callId, wrappedUnsub\);/);
  assert.match(src, /this\.trackCallListener\(callId, wrappedIceUnsub\);/);
  assert.match(src, /private cleanupCallListeners\(callId: string\): void/);
  assert.match(src, /this\.cleanupCallListeners\(callId\);/);
});

test("Phase 4: ICE candidate writes coalesce in writeBatch (10 items / 100ms) and candidate fetches are bounded", () => {
  const src = read("src/services/callSignalingService.ts");
  assert.match(src, /if \(entry\.items\.length >= 10\)/);
  assert.match(src, /\}, 100\);/);
  assert.doesNotMatch(src, /if \(isRelay \|\| entry\.items\.length >= 5\)/);

  const limitedGets = src.match(/getDocs\(query\(candidatesCol, limit\(60\)\)\)/g) || [];
  assert.equal(limitedGets.length, 2, "Both getCallerCandidates and getCalleeCandidates must use limit(60)");
});

test("Phase 4: MessagesView bounds blockedUsers listener and live message window", () => {
  const src = read("src/components/MessagesView.tsx");
  assert.match(src, /query\(collection\(db, "users", currentUserId, "blockedUsers"\), limit\(200\)\)/);
  assert.match(src, /const LIVE_MESSAGE_WINDOW = 50;/);
});

test("Phase 4: ChatCallModal contains no Firestore polling intervals", () => {
  const src = read("src/components/ChatCallModal.tsx");
  // The only Firestore-touching interval in ChatCallModal is the 120s presence heartbeat (0 reads)
  const intervalBlocks = src.match(/setInterval\([\s\S]{0,400}?\}/g) || [];
  const firestoreReadIntervals = intervalBlocks.filter((b) =>
    /\b(getDoc|getDocs|onSnapshot)\b/.test(b)
  );
  assert.equal(firestoreReadIntervals.length, 0, "No setInterval should perform Firestore reads");
  assert.match(src, /120000/);
});
