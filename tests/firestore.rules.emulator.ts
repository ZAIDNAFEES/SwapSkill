import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
} from "firebase/firestore";

const PROJECT_ID = "demo-swapskill-rules-test";
const RULES_PATH = path.join(process.cwd(), "firestore.rules");

function parseEmulatorHost(): { host: string; port: number } {
  const raw = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
  const [host, portStr] = raw.split(":");
  const port = Number(portStr || 8080);
  return { host: host || "127.0.0.1", port: Number.isFinite(port) ? port : 8080 };
}

let testEnv: RulesTestEnvironment;

before(async () => {
  const { host, port } = parseEmulatorHost();
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync(RULES_PATH, "utf8"),
      host,
      port,
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

async function seedUsers(uids: string[]) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const uid of uids) {
      await setDoc(doc(db, "users", uid), {
        uid,
        name: `User ${uid}`,
        followersCount: 0,
        rating: 0,
        reviewCount: 0,
      });
    }
  });
}

test("Emulator 1: followersCount allows +1/-1 only via atomic followers subcollection transitions", async () => {
  await seedUsers(["alice", "bob"]);
  const bobCtx = testEnv.authenticatedContext("bob");
  const bobDb = bobCtx.firestore();

  // Allowed: +1 batched with followers/{bob} doc creation
  const followBatch = writeBatch(bobDb);
  followBatch.set(doc(bobDb, "users", "alice", "followers", "bob"), {
    followerId: "bob",
  });
  followBatch.update(doc(bobDb, "users", "alice"), { followersCount: 1 });
  await assertSucceeds(followBatch.commit());

  // Denied: repeat +1 when followers/{bob} already exists
  await assertFails(updateDoc(doc(bobDb, "users", "alice"), { followersCount: 2 }));

  // Denied: jumping +2 directly even without followers doc
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await deleteDoc(doc(ctx.firestore(), "users", "alice", "followers", "bob"));
    await updateDoc(doc(ctx.firestore(), "users", "alice"), { followersCount: 0 });
  });
  const jumpBatch = writeBatch(bobDb);
  jumpBatch.set(doc(bobDb, "users", "alice", "followers", "bob"), { followerId: "bob" });
  jumpBatch.update(doc(bobDb, "users", "alice"), { followersCount: 2 });
  await assertFails(jumpBatch.commit());

  // Seed legitimate follower state (count = 1, doc exists) for unfollow tests
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "users", "alice", "followers", "bob"), { followerId: "bob" });
    await updateDoc(doc(ctx.firestore(), "users", "alice"), { followersCount: 1 });
  });

  // Denied: -1 without deleting followers/{bob}
  await assertFails(updateDoc(doc(bobDb, "users", "alice"), { followersCount: 0 }));

  // Allowed: -1 batched with followers/{bob} deletion
  const unfollowBatch = writeBatch(bobDb);
  unfollowBatch.delete(doc(bobDb, "users", "alice", "followers", "bob"));
  unfollowBatch.update(doc(bobDb, "users", "alice"), { followersCount: 0 });
  await assertSucceeds(unfollowBatch.commit());

  // Denied: negative followersCount when count is already 0
  await assertFails(updateDoc(doc(bobDb, "users", "alice"), { followersCount: -1 }));
});

test("Emulator 2: sessions lock server-owned fields, acceptance, and client reward tampering", async () => {
  await seedUsers(["alice", "bob"]);
  const aliceDb = testEnv.authenticatedContext("alice").firestore();
  const bobDb = testEnv.authenticatedContext("bob").firestore();

  // Allowed: valid pending session created by participant
  await assertSucceeds(
    setDoc(doc(aliceDb, "sessions", "sess_valid_1"), {
      teacherId: "alice",
      learnerId: "bob",
      createdBy: "alice",
      status: "Pending",
      skillName: "TypeScript",
    })
  );

  // Denied: client attempting to create session with server-owned verification/reward/presence fields
  await assertFails(
    setDoc(doc(aliceDb, "sessions", "sess_forged_create"), {
      teacherId: "alice",
      learnerId: "bob",
      createdBy: "alice",
      status: "Pending",
      completionVerified: true,
      completionRewardsAwarded: true,
      acceptedBy: "bob",
      verifiedOverlapSeconds: 600,
    })
  );

  // Denied: client creating self-session (teacherId == learnerId)
  await assertFails(
    setDoc(doc(aliceDb, "sessions", "sess_self"), {
      teacherId: "alice",
      learnerId: "alice",
      createdBy: "alice",
      status: "Pending",
    })
  );

  // Denied: client directly accepting session Pending -> accepted via Firestore SDK
  await assertFails(
    updateDoc(doc(bobDb, "sessions", "sess_valid_1"), {
      status: "accepted",
    })
  );

  // Denied: client tampering with server-owned fields during update
  await assertFails(
    updateDoc(doc(aliceDb, "sessions", "sess_valid_1"), {
      completionRewardsAwarded: true,
    })
  );
  await assertFails(
    updateDoc(doc(aliceDb, "sessions", "sess_valid_1"), {
      liveParticipants: ["alice", "bob"],
      verifiedOverlapSeconds: 400,
    })
  );

  // Allowed: participant cleanly closing a session without touching server-owned fields
  await assertSucceeds(
    updateDoc(doc(aliceDb, "sessions", "sess_valid_1"), {
      status: "Completed",
      sessionEnded: true,
      isEnded: true,
    })
  );

  // Allowed: restoring a previously server-accepted session from trash ('deleted' + acceptedBy set)
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "sessions", "sess_trashed"), {
      teacherId: "alice",
      learnerId: "bob",
      createdBy: "alice",
      acceptedBy: "bob",
      status: "deleted",
    });
  });
  await assertSucceeds(
    updateDoc(doc(aliceDb, "sessions", "sess_trashed"), {
      status: "accepted",
    })
  );
});

test("Emulator 3: reviews enforce deterministic ID, verified completed sessions, immutability, and non-spoofable verified flag", async () => {
  await seedUsers(["alice", "bob", "charlie"]);

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "sessions", "sess_verified"), {
      teacherId: "alice",
      learnerId: "bob",
      createdBy: "alice",
      acceptedBy: "bob",
      status: "Completed",
      completionVerified: true,
      completionRewardsAwarded: true,
    });
    await setDoc(doc(db, "sessions", "sess_unverified"), {
      teacherId: "alice",
      learnerId: "bob",
      createdBy: "alice",
      status: "Completed",
      completionVerified: false,
      completionRewardsAwarded: false,
    });
  });

  const bobDb = testEnv.authenticatedContext("bob").firestore();
  const charlieDb = testEnv.authenticatedContext("charlie").firestore();

  // Denied: review on unverified completed session
  await assertFails(
    setDoc(doc(bobDb, "reviews", "review_sess_unverified_bob"), {
      sessionId: "sess_unverified",
      reviewerId: "bob",
      revieweeId: "alice",
      rating: 5,
      comment: "Fake rating",
    })
  );

  // Denied: non-deterministic review doc ID
  await assertFails(
    setDoc(doc(bobDb, "reviews", "arbitrary_review_id"), {
      sessionId: "sess_verified",
      reviewerId: "bob",
      revieweeId: "alice",
      rating: 5,
      comment: "Wrong doc ID",
    })
  );

  // Denied: non-participant reviewing a verified session
  await assertFails(
    setDoc(doc(charlieDb, "reviews", "review_sess_verified_charlie"), {
      sessionId: "sess_verified",
      reviewerId: "charlie",
      revieweeId: "alice",
      rating: 5,
      comment: "Outsider",
    })
  );

  // Denied: client attempting to set verified: true directly
  await assertFails(
    setDoc(doc(bobDb, "reviews", "review_sess_verified_bob"), {
      sessionId: "sess_verified",
      reviewerId: "bob",
      revieweeId: "alice",
      rating: 5,
      comment: "Spoofed verified flag",
      verified: true,
    })
  );

  // Allowed: participant creating deterministic unverified client review on verified completed session
  await assertSucceeds(
    setDoc(doc(bobDb, "reviews", "review_sess_verified_bob"), {
      sessionId: "sess_verified",
      reviewerId: "bob",
      revieweeId: "alice",
      rating: 5,
      comment: "Great mentorship!",
    })
  );

  // Denied: updating or deleting immutable review
  await assertFails(updateDoc(doc(bobDb, "reviews", "review_sess_verified_bob"), { rating: 1 }));
  await assertFails(deleteDoc(doc(bobDb, "reviews", "review_sess_verified_bob")));
});

test("Emulator 4: blocking and deletedUsers restrict calls, chats, notifications, callHistory, while preserving shared chat reads", async () => {
  await seedUsers(["alice", "bob", "charlie", "dave"]);

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    // Alice & Bob are mutual followers (eligible to chat/call normally)
    await setDoc(doc(db, "users", "alice", "following", "bob"), { uid: "bob" });
    await setDoc(doc(db, "users", "bob", "following", "alice"), { uid: "alice" });

    // Alice & Charlie have an accepted shared chat; Charlie later gets deleted
    await setDoc(doc(db, "chats", "alice_charlie"), {
      participantIds: ["alice", "charlie"],
      requestStatus: "accepted",
      isRequest: false,
      lastMessage: "Partner note",
      lastMessageSenderId: "alice",
      deletedParticipantIds: ["charlie"],
    });
    await setDoc(doc(db, "chats", "alice_charlie", "messages", "msg_alice_1"), {
      senderId: "alice",
      text: "Partner note",
    });
    await setDoc(doc(db, "deletedUsers", "charlie"), { deletedAt: Date.now() });

    // Alice & Dave have a block relationship
    await setDoc(doc(db, "users", "alice", "following", "dave"), { uid: "dave" });
    await setDoc(doc(db, "users", "dave", "following", "alice"), { uid: "alice" });
    await setDoc(doc(db, "users", "dave", "blockedUsers", "alice"), { blockedAt: Date.now() });

    // Existing call docs for block/delete candidate & update tests
    await setDoc(doc(db, "calls", "call_alice_bob"), {
      id: "call_alice_bob",
      callerId: "alice",
      receiverId: "bob",
      status: "ringing",
    });
    await setDoc(doc(db, "calls", "call_alice_dave"), {
      id: "call_alice_dave",
      callerId: "alice",
      receiverId: "dave",
      status: "ringing",
    });
    await setDoc(doc(db, "calls", "call_alice_charlie"), {
      id: "call_alice_charlie",
      callerId: "alice",
      receiverId: "charlie",
      status: "ringing",
    });
  });

  const aliceDb = testEnv.authenticatedContext("alice").firestore();
  const bobDb = testEnv.authenticatedContext("bob").firestore();

  // Allowed: mutual unblocked active users can create chat, send message, create call & candidates, record callHistory, and get deletedUsers/{uid}
  await assertSucceeds(
    setDoc(doc(aliceDb, "chats", "alice_bob"), {
      participantIds: ["alice", "bob"],
      requestStatus: "accepted",
      isRequest: false,
      lastMessage: "Hey Bob",
      lastMessageSenderId: "alice",
    })
  );
  await assertSucceeds(
    setDoc(doc(aliceDb, "chats", "alice_bob", "messages", "m1"), {
      senderId: "alice",
      text: "Hey Bob",
    })
  );
  await assertSucceeds(
    setDoc(doc(aliceDb, "calls", "call_new_ab"), {
      id: "call_new_ab",
      callerId: "alice",
      receiverId: "bob",
      status: "calling",
    })
  );
  await assertSucceeds(
    setDoc(doc(aliceDb, "calls", "call_alice_bob", "callerCandidates", "cand1"), {
      candidate: "candidate:1 1 udp 2122260223 192.168.1.2 54400 typ host",
    })
  );
  await assertSucceeds(
    setDoc(doc(aliceDb, "callHistory", "hist_ab_1"), {
      callId: "call_alice_bob",
      callerId: "alice",
      receiverId: "bob",
      userId: "alice",
      status: "ended",
    })
  );

  // Allowed: signed-in point lookup on deletedUsers/{uid}; existing shared chat & partner message stay readable under Option A
  await assertSucceeds(getDoc(doc(aliceDb, "deletedUsers", "charlie")));
  await assertSucceeds(getDoc(doc(aliceDb, "chats", "alice_charlie")));
  await assertSucceeds(getDoc(doc(aliceDb, "chats", "alice_charlie", "messages", "msg_alice_1")));

  // Denied: listing or writing deletedUsers from client
  await assertFails(getDocs(collection(aliceDb, "deletedUsers")));
  await assertFails(setDoc(doc(bobDb, "deletedUsers", "alice"), { deletedAt: 1 }));

  // Denied: messaging, calling, notifications, callHistory, ICE candidates against deleted user (charlie)
  await assertFails(
    setDoc(doc(aliceDb, "chats", "alice_charlie", "messages", "msg_blocked"), {
      senderId: "alice",
      text: "Are you there?",
    })
  );
  await assertFails(
    setDoc(doc(aliceDb, "calls", "call_new_ac"), {
      id: "call_new_ac",
      callerId: "alice",
      receiverId: "charlie",
      status: "calling",
    })
  );
  await assertFails(
    updateDoc(doc(aliceDb, "calls", "call_alice_charlie"), { status: "cancelled" })
  );
  await assertFails(
    setDoc(doc(aliceDb, "calls", "call_alice_charlie", "callerCandidates", "cand_c"), {
      candidate: "candidate:1 1 udp 2122260223 192.168.1.2 54400 typ host",
    })
  );
  await assertFails(
    setDoc(doc(aliceDb, "users", "charlie", "notifications", "n_ac"), {
      senderId: "alice",
      type: "message",
    })
  );
  await assertFails(
    setDoc(doc(aliceDb, "callHistory", "hist_ac_1"), {
      callerId: "alice",
      receiverId: "charlie",
      userId: "alice",
      status: "missed",
    })
  );

  // Denied: messaging, calling, ICE candidates, call updates, callHistory against blocked user (dave)
  await assertFails(
    setDoc(doc(aliceDb, "chats", "alice_dave"), {
      participantIds: ["alice", "dave"],
      requestStatus: "accepted",
      isRequest: false,
      lastMessage: "Ping",
      lastMessageSenderId: "alice",
    })
  );
  await assertFails(
    setDoc(doc(aliceDb, "calls", "call_new_ad"), {
      id: "call_new_ad",
      callerId: "alice",
      receiverId: "dave",
      status: "calling",
    })
  );
  await assertFails(
    updateDoc(doc(aliceDb, "calls", "call_alice_dave"), { status: "ended" })
  );
  await assertFails(
    setDoc(doc(aliceDb, "calls", "call_alice_dave", "callerCandidates", "cand_d"), {
      candidate: "candidate:1 1 udp 2122260223 192.168.1.2 54400 typ host",
    })
  );
  await assertFails(
    setDoc(doc(aliceDb, "callHistory", "hist_ad_1"), {
      callerId: "alice",
      receiverId: "dave",
      userId: "alice",
      status: "ended",
    })
  );
});

test("Emulator 5 (Phase 2): notifications, call logs/history, chat hiding, and reports enforce rules", async () => {
  await seedUsers(["alice", "bob", "charlie", "eve"]);
  const aliceDb = testEnv.authenticatedContext("alice").firestore();
  const bobDb = testEnv.authenticatedContext("bob").firestore();
  const eveDb = testEnv.authenticatedContext("eve").firestore();

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const adminDb = ctx.firestore();
    await setDoc(doc(adminDb, "conversations", "alice_bob"), {
      participantIds: ["alice", "bob"],
      requestStatus: "accepted",
      isRequest: false,
      lastMessage: "Hello",
      lastMessageSenderId: "alice",
    });
    await setDoc(doc(adminDb, "chats", "alice_bob"), {
      participantIds: ["alice", "bob"],
      requestStatus: "accepted",
      isRequest: false,
      lastMessage: "Hello",
      lastMessageSenderId: "alice",
    });
    await setDoc(doc(adminDb, "calls", "call_valid_ab"), {
      id: "call_valid_ab",
      callerId: "alice",
      receiverId: "bob",
      status: "calling",
    });
    await setDoc(doc(adminDb, "battles", "b1"), {
      creatorId: "alice",
      opponentId: "bob",
      participantIds: ["alice", "bob"],
    });
  });

  // 1. Notifications: denied without verified event or rate-limit ledger
  await assertFails(
    setDoc(doc(aliceDb, "users", "bob", "notifications", "n_fake"), {
      type: "chat",
      senderId: "alice",
      referenceId: "nonexistent_chat",
      chatId: "nonexistent_chat",
      read: false,
    })
  );
  await assertFails(
    setDoc(doc(aliceDb, "users", "bob", "notifications", "n_no_limit"), {
      type: "chat",
      senderId: "alice",
      referenceId: "alice_bob",
      chatId: "alice_bob",
      read: false,
    })
  );
  await assertFails(
    (() => {
      const b = writeBatch(aliceDb);
      b.set(doc(aliceDb, "users", "bob", "notifLimits", "alice"), {
        senderId: "alice",
        windowStart: serverTimestamp(),
        lastSentAt: serverTimestamp(),
        count: 1,
      });
      b.set(doc(aliceDb, "users", "bob", "notifications", "n_judge_spoof"), {
        type: "battle_judge_approved",
        senderId: "alice",
        battleId: "b1",
        read: false,
      });
      return b.commit();
    })()
  );

  // Allowed: real chat event + atomic notifLimits doc
  {
    const okNotif = writeBatch(aliceDb);
    okNotif.set(doc(aliceDb, "users", "bob", "notifLimits", "alice"), {
      senderId: "alice",
      windowStart: serverTimestamp(),
      lastSentAt: serverTimestamp(),
      count: 1,
    });
    okNotif.set(doc(aliceDb, "users", "bob", "notifications", "n_ok_1"), {
      type: "chat",
      senderId: "alice",
      referenceId: "alice_bob",
      chatId: "alice_bob",
      read: false,
    });
    await assertSucceeds(okNotif.commit());
  }

  // Denied: exceeding 15 notifications in the 60s window
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const now = Timestamp.now();
    await setDoc(doc(ctx.firestore(), "users", "bob", "notifLimits", "alice"), {
      senderId: "alice",
      windowStart: now,
      lastSentAt: now,
      count: 15,
    });
  });
  {
    const overLimit = writeBatch(aliceDb);
    overLimit.update(doc(aliceDb, "users", "bob", "notifLimits", "alice"), {
      senderId: "alice",
      lastSentAt: serverTimestamp(),
      count: 16,
    });
    overLimit.set(doc(aliceDb, "users", "bob", "notifications", "n_over_16"), {
      type: "chat",
      senderId: "alice",
      referenceId: "alice_bob",
      chatId: "alice_bob",
      read: false,
    });
    await assertFails(overLimit.commit());
  }

  // 2. Call history & call_log messages: no fake calls or spoofing
  await assertFails(
    setDoc(doc(aliceDb, "callHistory", "hist_fake"), {
      callId: "call_does_not_exist",
      callerId: "alice",
      receiverId: "bob",
      userId: "alice",
      status: "ended",
    })
  );
  await assertFails(
    setDoc(doc(aliceDb, "callHistory", "hist_spoof_user"), {
      callId: "call_valid_ab",
      callerId: "alice",
      receiverId: "bob",
      userId: "bob",
      status: "ended",
    })
  );
  await assertFails(
    setDoc(doc(eveDb, "callHistory", "hist_eve"), {
      callId: "call_valid_ab",
      callerId: "alice",
      receiverId: "bob",
      userId: "eve",
      status: "ended",
    })
  );
  await assertSucceeds(
    setDoc(doc(aliceDb, "callHistory", "hist_valid"), {
      callId: "call_valid_ab",
      callerId: "alice",
      receiverId: "bob",
      userId: "alice",
      status: "ended",
    })
  );

  await assertFails(
    setDoc(doc(aliceDb, "conversations", "alice_bob", "messages", "call_fake"), {
      senderId: "alice",
      type: "call_log",
      text: "Fake call",
      callData: { callId: "call_fake", callerId: "alice", receiverId: "bob" },
    })
  );
  await assertSucceeds(
    setDoc(doc(aliceDb, "conversations", "alice_bob", "messages", "call_call_valid_ab"), {
      senderId: "alice",
      type: "call_log",
      text: "Video call",
      callData: { callId: "call_valid_ab", callerId: "alice", receiverId: "bob" },
    })
  );

  // 3. Chat delete denied; hiding is strictly per-user
  await assertFails(deleteDoc(doc(aliceDb, "chats", "alice_bob")));
  await assertFails(deleteDoc(doc(aliceDb, "conversations", "alice_bob")));
  await assertFails(
    updateDoc(doc(aliceDb, "conversations", "alice_bob"), {
      hiddenBy: { alice: true, bob: true },
    })
  );
  await assertSucceeds(
    updateDoc(doc(aliceDb, "conversations", "alice_bob"), {
      hiddenBy: { alice: true },
    })
  );
  await assertFails(
    updateDoc(doc(bobDb, "conversations", "alice_bob"), {
      hiddenBy: { alice: false, bob: true },
    })
  );
  await assertSucceeds(
    updateDoc(doc(bobDb, "conversations", "alice_bob"), {
      hiddenBy: { alice: true, bob: true },
    })
  );

  // 4. Reports: deterministic ID (no duplicates) + 60s server-clock rate limit
  await assertFails(
    setDoc(doc(aliceDb, "reports", "random_report_id"), {
      reporterId: "alice",
      reportedUserId: "bob",
      reason: "Spam",
      status: "open",
      createdAt: serverTimestamp(),
    })
  );
  {
    const rep1 = writeBatch(aliceDb);
    rep1.set(doc(aliceDb, "reports", "report_alice_bob"), {
      reporterId: "alice",
      reportedUserId: "bob",
      reason: "Abusive conduct",
      status: "open",
      createdAt: serverTimestamp(),
    });
    rep1.set(doc(aliceDb, "users", "alice", "security", "reportCooldown"), {
      lastReportAt: serverTimestamp(),
    });
    await assertSucceeds(rep1.commit());
  }
  // Duplicate report against Bob denied
  await assertFails(
    (() => {
      const dup = writeBatch(aliceDb);
      dup.set(doc(aliceDb, "reports", "report_alice_bob"), {
        reporterId: "alice",
        reportedUserId: "bob",
        reason: "Duplicate attempt",
        status: "open",
        createdAt: serverTimestamp(),
      });
      dup.set(doc(aliceDb, "users", "alice", "security", "reportCooldown"), {
        lastReportAt: serverTimestamp(),
      });
      return dup.commit();
    })()
  );
  // Rapid report against Charlie within 60s cooldown denied
  await assertFails(
    (() => {
      const cool = writeBatch(aliceDb);
      cool.set(doc(aliceDb, "reports", "report_alice_charlie"), {
        reporterId: "alice",
        reportedUserId: "charlie",
        reason: "Too fast",
        status: "open",
        createdAt: serverTimestamp(),
      });
      cool.set(doc(aliceDb, "users", "alice", "security", "reportCooldown"), {
        lastReportAt: serverTimestamp(),
      });
      return cool.commit();
    })()
  );
});

