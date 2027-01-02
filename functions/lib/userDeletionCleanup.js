"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_BATCH_SIZE = exports.DEFAULT_STORAGE_BUCKET = exports.CAMPUS_DB_ID = exports.DEFAULT_DB_ID = exports.PRIMARY_DB_ID = exports.DEFAULT_PROJECT_ID = void 0;
exports.isValidCleanupUid = isValidCleanupUid;
exports.isFirestoreNotFoundError = isFirestoreNotFoundError;
exports.isStorageNotFoundError = isStorageNotFoundError;
exports.extractFirebaseStorageObjectPath = extractFirebaseStorageObjectPath;
exports.deleteQueryInBatches = deleteQueryInBatches;
exports.updateQueryInBatches = updateQueryInBatches;
exports.deleteStorageObjectsByUrls = deleteStorageObjectsByUrls;
exports.cleanupUserStorageFiles = cleanupUserStorageFiles;
exports.anonymizeSharedConversationsForDeletedUser = anonymizeSharedConversationsForDeletedUser;
exports.cleanupUserFirestoreData = cleanupUserFirestoreData;
exports.deleteUserLoginLogs = deleteUserLoginLogs;
exports.cleanupCampusRecordsForDeletedUser = cleanupCampusRecordsForDeletedUser;
exports.runFullUserDeletionCleanup = runFullUserDeletionCleanup;
const firestore_1 = require("firebase-admin/firestore");
exports.DEFAULT_PROJECT_ID = "swapskill-abbe1";
exports.PRIMARY_DB_ID = "ai-studio-swapskill-db6844d4-4c42-40a1-9e12-e79d9b221238";
exports.DEFAULT_DB_ID = "(default)";
exports.CAMPUS_DB_ID = process.env.CAMPUS_FIRESTORE_DATABASE_ID?.trim() ||
    "ai-studio-swapskillcampus-812e51c1-3cfd-4974-a434-da3949286e6e";
exports.DEFAULT_STORAGE_BUCKET = process.env.FIREBASE_STORAGE_BUCKET ||
    process.env.VITE_FIREBASE_STORAGE_BUCKET ||
    `${exports.DEFAULT_PROJECT_ID}.firebasestorage.app`;
exports.MAX_BATCH_SIZE = 400;
const MAX_QUERY_ITERATIONS = 250;
const defaultLogger = {
    info: (msg, meta) => (meta ? console.log(msg, meta) : console.log(msg)),
    warn: (msg, meta) => (meta ? console.warn(msg, meta) : console.warn(msg)),
    error: (msg, meta) => (meta ? console.error(msg, meta) : console.error(msg)),
};
function isValidCleanupUid(uid) {
    if (typeof uid !== "string")
        return false;
    const trimmed = uid.trim();
    if (!trimmed || trimmed.length > 128)
        return false;
    if (trimmed.includes("/") || trimmed === "." || trimmed === "..")
        return false;
    return true;
}
function isFirestoreNotFoundError(err) {
    const code = String(err?.code ?? "").toLowerCase();
    const msg = String(err?.message ?? "").toLowerCase();
    return (code === "5" ||
        code.includes("not-found") ||
        msg.includes("database (default) does not exist") ||
        msg.includes("does not exist") ||
        msg.includes("not_found"));
}
function isStorageNotFoundError(err) {
    const code = String(err?.code ?? "").toLowerCase();
    const msg = String(err?.message ?? "").toLowerCase();
    return (code === "404" ||
        code.includes("not-found") ||
        code.includes("no such object") ||
        msg.includes("no such object") ||
        msg.includes("not found") ||
        msg.includes("bucket does not exist"));
}
function extractFirebaseStorageObjectPath(urlOrPath, defaultBucket = exports.DEFAULT_STORAGE_BUCKET) {
    const raw = String(urlOrPath || "").trim();
    if (!raw)
        return null;
    if (raw.startsWith("gs://")) {
        const withoutScheme = raw.slice(5);
        const slashIdx = withoutScheme.indexOf("/");
        if (slashIdx <= 0)
            return null;
        const bucket = withoutScheme.slice(0, slashIdx).trim();
        const objectPath = withoutScheme.slice(slashIdx + 1).trim();
        if (!bucket || !objectPath)
            return null;
        return { bucket, path: decodeURIComponent(objectPath) };
    }
    try {
        const parsed = new URL(raw);
        if (parsed.hostname === "firebasestorage.googleapis.com" ||
            parsed.hostname.endsWith(".firebasestorage.app")) {
            const match = parsed.pathname.match(/\/v0\/b\/([^/]+)\/o\/(.+)/);
            if (match && match[1] && match[2]) {
                return {
                    bucket: decodeURIComponent(match[1]),
                    path: decodeURIComponent(match[2]),
                };
            }
        }
        if (parsed.hostname === "storage.googleapis.com") {
            const parts = parsed.pathname.replace(/^\/+/, "").split("/");
            if (parts.length >= 2 && parts[0]) {
                return {
                    bucket: decodeURIComponent(parts[0]),
                    path: decodeURIComponent(parts.slice(1).join("/")),
                };
            }
        }
    }
    catch {
        // Not a URL; ignore external/non-Storage strings
    }
    if (!raw.includes("://") &&
        (raw.startsWith("profiles/") || raw.startsWith("users/") || raw.startsWith("chats/"))) {
        return { bucket: defaultBucket, path: raw };
    }
    return null;
}
function getBatchCap(batchSize) {
    if (!batchSize || !Number.isFinite(batchSize) || batchSize <= 0) {
        return exports.MAX_BATCH_SIZE;
    }
    return Math.min(Math.floor(batchSize), exports.MAX_BATCH_SIZE);
}
async function deleteDocRefsInBatches(db, refs, batchSize = exports.MAX_BATCH_SIZE) {
    const cap = getBatchCap(batchSize);
    let deleted = 0;
    if (typeof db.batch === "function") {
        for (let i = 0; i < refs.length; i += cap) {
            const chunk = refs.slice(i, i + cap);
            const batch = db.batch();
            for (const ref of chunk) {
                batch.delete(ref);
            }
            await batch.commit();
            deleted += chunk.length;
        }
        return deleted;
    }
    for (const ref of refs) {
        await ref.delete();
        deleted += 1;
    }
    return deleted;
}
async function deleteQueryInBatches(db, baseQuery, options = {}) {
    const cap = getBatchCap(options.batchSize);
    const recursive = Boolean(options.recursive);
    let totalDeleted = 0;
    const seenPaths = new Set();
    for (let iter = 0; iter < MAX_QUERY_ITERATIONS; iter += 1) {
        const q = typeof baseQuery.limit === "function" ? baseQuery.limit(cap) : baseQuery;
        const snap = await q.get();
        if (!snap || snap.empty || !Array.isArray(snap.docs) || snap.docs.length === 0) {
            break;
        }
        const freshDocs = snap.docs.filter((d) => {
            const p = String(d?.ref?.path || d?.id || "");
            return !p || !seenPaths.has(p);
        });
        if (freshDocs.length === 0) {
            break;
        }
        for (const d of freshDocs) {
            const p = String(d?.ref?.path || d?.id || "");
            if (p)
                seenPaths.add(p);
        }
        if (recursive && typeof db.recursiveDelete === "function") {
            for (const d of freshDocs) {
                await db.recursiveDelete(d.ref);
                totalDeleted += 1;
            }
        }
        else {
            totalDeleted += await deleteDocRefsInBatches(db, freshDocs.map((d) => d.ref), cap);
        }
        if (typeof baseQuery.limit !== "function" || snap.docs.length < cap) {
            break;
        }
    }
    return totalDeleted;
}
async function updateQueryInBatches(db, baseQuery, updatePayload, options = {}) {
    const cap = getBatchCap(options.batchSize);
    let totalUpdated = 0;
    let lastDoc = null;
    const supportsCursor = typeof baseQuery.orderBy === "function" &&
        typeof baseQuery.startAfter === "function" &&
        typeof baseQuery.limit === "function";
    const orderedQuery = supportsCursor
        ? baseQuery.orderBy(firestore_1.FieldPath.documentId())
        : baseQuery;
    for (let iter = 0; iter < MAX_QUERY_ITERATIONS; iter += 1) {
        let q = orderedQuery;
        if (supportsCursor) {
            q = q.limit(cap);
            if (lastDoc) {
                q = q.startAfter(lastDoc);
            }
        }
        const snap = await q.get();
        if (!snap || snap.empty || !Array.isArray(snap.docs) || snap.docs.length === 0) {
            break;
        }
        if (typeof db.batch === "function") {
            for (let i = 0; i < snap.docs.length; i += cap) {
                const chunk = snap.docs.slice(i, i + cap);
                const batch = db.batch();
                for (const d of chunk) {
                    batch.update(d.ref, updatePayload);
                }
                await batch.commit();
                totalUpdated += chunk.length;
            }
        }
        else {
            for (const d of snap.docs) {
                await d.ref.update(updatePayload);
                totalUpdated += 1;
            }
        }
        if (!supportsCursor || snap.docs.length < cap) {
            break;
        }
        lastDoc = snap.docs[snap.docs.length - 1];
    }
    return totalUpdated;
}
async function deleteStorageObjectsByUrls(storage, urls, defaultBucket = exports.DEFAULT_STORAGE_BUCKET, logger = defaultLogger) {
    const seen = new Set();
    let deletedCount = 0;
    for (const rawUrl of urls) {
        const extracted = extractFirebaseStorageObjectPath(rawUrl, defaultBucket);
        if (!extracted)
            continue;
        const key = `${extracted.bucket}::${extracted.path}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        try {
            await storage
                .bucket(extracted.bucket)
                .file(extracted.path)
                .delete({ ignoreNotFound: true });
            deletedCount += 1;
        }
        catch (err) {
            if (!isStorageNotFoundError(err)) {
                logger.warn("[UserDeletion] Failed deleting storage attachment", {
                    bucket: extracted.bucket,
                    path: extracted.path,
                    error: String(err?.message || err),
                });
            }
        }
    }
    return deletedCount;
}
async function cleanupUserStorageFiles(storage, uid, bucketName = exports.DEFAULT_STORAGE_BUCKET, logger = defaultLogger) {
    if (!isValidCleanupUid(uid)) {
        throw new Error("Invalid uid for Storage cleanup");
    }
    let deletedFiles = 0;
    const bucket = storage.bucket(bucketName);
    for (const prefix of [`profiles/${uid}/`, `users/${uid}/`]) {
        try {
            let pageToken;
            for (let page = 0; page < MAX_QUERY_ITERATIONS; page += 1) {
                const res = await bucket.getFiles({
                    prefix,
                    maxResults: exports.MAX_BATCH_SIZE,
                    autoPaginate: false,
                    ...(pageToken ? { pageToken } : {}),
                });
                const files = Array.isArray(res?.[0]) ? res[0] : [];
                const nextQuery = res?.[1];
                for (const file of files) {
                    try {
                        await file.delete({ ignoreNotFound: true });
                        deletedFiles += 1;
                    }
                    catch (fileErr) {
                        if (!isStorageNotFoundError(fileErr)) {
                            logger.warn("[UserDeletion] Failed deleting Storage object", {
                                prefix,
                                error: String(fileErr?.message || fileErr),
                            });
                        }
                    }
                }
                pageToken = typeof nextQuery?.pageToken === "string" ? nextQuery.pageToken : undefined;
                if (!pageToken || files.length === 0)
                    break;
            }
        }
        catch (prefixErr) {
            if (!isStorageNotFoundError(prefixErr)) {
                throw prefixErr;
            }
        }
    }
    return deletedFiles;
}
async function anonymizeSharedConversationsForDeletedUser(db, storage, uid, bucketName = exports.DEFAULT_STORAGE_BUCKET, logger = defaultLogger) {
    const chatSnaps = new Map();
    const queries = [
        db.collection("chats").where("participantIds", "array-contains", uid),
        db.collection("conversations").where("participantIds", "array-contains", uid),
        db.collection("conversations").where("participants", "array-contains", uid),
    ];
    for (const q of queries) {
        const snap = await q.get();
        for (const d of snap.docs) {
            chatSnaps.set(d.ref.path, d);
        }
    }
    let anonymizedChats = 0;
    let scrubbedMessages = 0;
    let deletedAttachments = 0;
    for (const chatDoc of chatSnaps.values()) {
        const chatData = chatDoc.data() || {};
        const sentMessagesSnap = await chatDoc.ref
            .collection("messages")
            .where("senderId", "==", uid)
            .get();
        const attachmentUrls = [];
        for (const msgDoc of sentMessagesSnap.docs) {
            const msgData = msgDoc.data() || {};
            for (const field of [
                "imageUrl",
                "videoUrl",
                "audioUrl",
                "mediaUrl",
                "attachmentUrl",
                "fileUrl",
            ]) {
                const val = msgData[field];
                if (typeof val === "string" && val.trim()) {
                    attachmentUrls.push(val.trim());
                }
            }
        }
        if (storage && attachmentUrls.length > 0) {
            deletedAttachments += await deleteStorageObjectsByUrls(storage, attachmentUrls, bucketName, logger);
        }
        const scrubPayload = {
            text: "Message deleted",
            deleted: true,
            isDeleted: true,
            deletedByAccount: true,
            imageUrl: "",
            videoUrl: "",
            audioUrl: "",
            mediaUrl: "",
            attachmentUrl: "",
            fileUrl: "",
            fileName: "",
            fileSize: 0,
            fileType: "",
            replyToText: "",
            replyToImageUrl: "",
            faceOffShare: firestore_1.FieldValue.delete(),
            reactions: {},
            updatedAt: firestore_1.FieldValue.serverTimestamp(),
        };
        if (typeof db.batch === "function") {
            for (let i = 0; i < sentMessagesSnap.docs.length; i += exports.MAX_BATCH_SIZE) {
                const chunk = sentMessagesSnap.docs.slice(i, i + exports.MAX_BATCH_SIZE);
                const batch = db.batch();
                for (const msgDoc of chunk) {
                    batch.update(msgDoc.ref, scrubPayload);
                }
                await batch.commit();
                scrubbedMessages += chunk.length;
            }
        }
        else {
            for (const msgDoc of sentMessagesSnap.docs) {
                await msgDoc.ref.update(scrubPayload);
                scrubbedMessages += 1;
            }
        }
        const parentUpdate = {
            deletedParticipantIds: firestore_1.FieldValue.arrayUnion(uid),
            [`typingUsers.${uid}`]: false,
            updatedAt: firestore_1.FieldValue.serverTimestamp(),
        };
        if (chatData.participantNames && typeof chatData.participantNames === "object") {
            parentUpdate[`participantNames.${uid}`] = "Deleted User";
        }
        if (chatData.participantPhotos && typeof chatData.participantPhotos === "object") {
            parentUpdate[`participantPhotos.${uid}`] = "";
        }
        if (chatData.participantUsernames && typeof chatData.participantUsernames === "object") {
            parentUpdate[`participantUsernames.${uid}`] = "";
        }
        if (chatData.otherUserId === uid) {
            parentUpdate.otherUserName = "Deleted User";
            parentUpdate.otherUserPhoto = "";
            parentUpdate.otherUserEmail = "";
            parentUpdate.otherUserPhone = "";
        }
        if (chatData.lastMessageSenderId === uid) {
            parentUpdate.lastMessage = "Message deleted";
            parentUpdate.lastMessageHasMention = false;
            parentUpdate.lastMessageImageUrl = "";
            parentUpdate.lastMessageMediaUrl = "";
            parentUpdate.lastMessageFileUrl = "";
        }
        await chatDoc.ref.update(parentUpdate);
        anonymizedChats += 1;
    }
    return { anonymizedChats, scrubbedMessages, deletedAttachments };
}
async function cleanupUserFirestoreData(db, storage, uid, bucketName = exports.DEFAULT_STORAGE_BUCKET, logger = defaultLogger) {
    let deletedDocs = 0;
    // 0. Write zero-PII deletedUsers tombstone immediately so calls/messages stay blocked
    await db
        .collection("deletedUsers")
        .doc(uid)
        .set({
        deleted: true,
        deletedAt: firestore_1.FieldValue.serverTimestamp(),
    }, { merge: true });
    // 1. Delete users/{uid} and ALL nested subcollections
    const userRef = db.collection("users").doc(uid);
    if (typeof db.recursiveDelete === "function") {
        await db.recursiveDelete(userRef);
    }
    else {
        await userRef.delete();
    }
    deletedDocs += 1;
    // 2. Direct per-user singleton documents (profile, presence, battle status)
    const singletons = [
        { col: "profiles" },
        { col: "userPresence" },
        { col: "battleProfiles" },
        { col: "battleSuspensions" },
        { col: "faceOffProfiles", recursive: true },
    ];
    for (const s of singletons) {
        const docRef = db.collection(s.col).doc(uid);
        if (s.recursive && typeof db.recursiveDelete === "function") {
            await db.recursiveDelete(docRef);
        }
        else {
            await docRef.delete();
        }
        deletedDocs += 1;
    }
    // 3. Shared chats: preserve thread & partner messages, anonymize user & scrub sent messages + Storage attachments
    const chatResult = await anonymizeSharedConversationsForDeletedUser(db, storage, uid, bucketName, logger);
    deletedDocs += chatResult.anonymizedChats;
    // 4. Delete active WebRTC signaling call rooms + subcollections
    for (const field of ["callerId", "calleeId", "receiverId"]) {
        deletedDocs += await deleteQueryInBatches(db, db.collection("calls").where(field, "==", uid), { recursive: true });
    }
    // 5. User-referenced collections queried strictly by uid (rewardLedger and reports are preserved)
    const queryDeletes = [
        ["userSkills", "userId"],
        ["conversationMembers", "userId"],
        ["readReceipts", "userId"],
        ["bookings", "learnerId"],
        ["bookings", "teacherId"],
        ["bookings", "userId"],
        ["sessions", "teacherId"],
        ["sessions", "learnerId"],
        ["sessions", "createdBy"],
        ["reviews", "reviewerId"],
        ["verificationRequests", "userId"],
        ["verificationRequests", "uid"],
        ["battleParticipants", "userId"],
        ["battleViewers", "userId"],
        ["battleApplause", "userId"],
        ["battleJudges", "userId"],
        ["battleJudgeApplications", "userId"],
        ["battleComments", "userId"],
        ["battleScores", "userId"],
        ["battleRewards", "userId"],
    ];
    for (const [col, field] of queryDeletes) {
        deletedDocs += await deleteQueryInBatches(db, db.collection(col).where(field, "==", uid), { recursive: false });
    }
    return {
        deletedDocs,
        deletedAttachments: chatResult.deletedAttachments,
    };
}
async function deleteUserLoginLogs(db, uid) {
    if (!isValidCleanupUid(uid)) {
        throw new Error("Invalid uid for loginLogs cleanup");
    }
    return deleteQueryInBatches(db, db.collection("loginLogs").where("uid", "==", uid), { recursive: false });
}
async function cleanupCampusRecordsForDeletedUser(campusDb, uid) {
    if (!isValidCleanupUid(uid)) {
        throw new Error("Invalid uid for campus cleanup");
    }
    const ambassadorDocRefs = new Map();
    const ambassadorIds = new Set();
    // 1. Direct lookup + uid-indexed queries on campus_ambassadors
    const directAmbRef = campusDb.collection("campus_ambassadors").doc(uid);
    const directAmbSnap = await directAmbRef.get();
    if (directAmbSnap?.exists) {
        const refPath = String(directAmbRef.path || `campus_ambassadors/${uid}`);
        ambassadorDocRefs.set(refPath, directAmbRef);
        ambassadorIds.add(String(directAmbSnap.id || uid));
    }
    for (const field of ["firebaseUid", "uid"]) {
        const snap = await campusDb
            .collection("campus_ambassadors")
            .where(field, "==", uid)
            .get();
        for (const d of snap.docs) {
            const refPath = String(d?.ref?.path || `campus_ambassadors/${d.id}`);
            ambassadorDocRefs.set(refPath, d.ref);
            if (d.id)
                ambassadorIds.add(String(d.id));
        }
    }
    const deletedAmbassadors = await deleteDocRefsInBatches(campusDb, Array.from(ambassadorDocRefs.values()));
    // 2. Delete this user's own attribution records
    let deletedAttributions = 0;
    const directAttrRef = campusDb.collection("campus_referral_attributions").doc(uid);
    const directAttrSnap = await directAttrRef.get();
    if (directAttrSnap?.exists) {
        await directAttrRef.delete();
        deletedAttributions += 1;
    }
    deletedAttributions += await deleteQueryInBatches(campusDb, campusDb.collection("campus_referral_attributions").where("referredUserUid", "==", uid));
    // 3. Delete this user's own referral events
    const deletedEvents = await deleteQueryInBatches(campusDb, campusDb.collection("campus_referral_events").where("referredUserUid", "==", uid));
    // 4. Scrub ambassador email & uid from other users' attribution and event docs
    const scrubAmbassadorPayload = {
        ambassadorEmail: "",
        ambassadorUid: "",
    };
    let scrubbedAttributions = await updateQueryInBatches(campusDb, campusDb.collection("campus_referral_attributions").where("ambassadorUid", "==", uid), scrubAmbassadorPayload);
    let scrubbedEvents = await updateQueryInBatches(campusDb, campusDb.collection("campus_referral_events").where("ambassadorUid", "==", uid), scrubAmbassadorPayload);
    for (const ambId of ambassadorIds) {
        scrubbedAttributions += await updateQueryInBatches(campusDb, campusDb.collection("campus_referral_attributions").where("ambassadorId", "==", ambId), scrubAmbassadorPayload);
        scrubbedEvents += await updateQueryInBatches(campusDb, campusDb.collection("campus_referral_events").where("ambassadorId", "==", ambId), scrubAmbassadorPayload);
    }
    return {
        deletedAmbassadors,
        deletedAttributions,
        deletedEvents,
        scrubbedAttributions,
        scrubbedEvents,
    };
}
async function runFullUserDeletionCleanup(uid, options) {
    if (!isValidCleanupUid(uid)) {
        throw new Error("Invalid uid passed to runFullUserDeletionCleanup");
    }
    const logger = options.logger ?? defaultLogger;
    const bucketName = options.bucketName ?? exports.DEFAULT_STORAGE_BUCKET;
    const errors = [];
    const result = {
        uid,
        ok: true,
        errors,
        deletedStorageFiles: 0,
        databases: {},
        campus: {
            deletedAmbassadors: 0,
            deletedAttributions: 0,
            deletedEvents: 0,
            scrubbedAttributions: 0,
            scrubbedEvents: 0,
        },
    };
    const recordError = (step, err) => {
        const message = String(err?.message || err);
        errors.push({ step, message });
        result.ok = false;
        logger.error(`[UserDeletion] Step failed: ${step}`, { uid, error: message });
    };
    // Step 1: Delete user Storage files under profiles/{uid}/ and users/{uid}/
    if (options.storage) {
        try {
            result.deletedStorageFiles = await cleanupUserStorageFiles(options.storage, uid, bucketName, logger);
        }
        catch (err) {
            recordError("storage_prefix_cleanup", err);
        }
    }
    // Step 2: Clean each app Firestore database independently
    for (const target of options.databases) {
        const dbEntry = {
            skippedMissingDb: false,
            deletedDocs: 0,
            deletedAttachments: 0,
            deletedLoginLogs: 0,
        };
        result.databases[target.databaseId] = dbEntry;
        try {
            const fsRes = await cleanupUserFirestoreData(target.db, options.storage ?? null, uid, bucketName, logger);
            dbEntry.deletedDocs = fsRes.deletedDocs;
            dbEntry.deletedAttachments = fsRes.deletedAttachments;
        }
        catch (err) {
            if (target.databaseId !== exports.PRIMARY_DB_ID && isFirestoreNotFoundError(err)) {
                dbEntry.skippedMissingDb = true;
                continue;
            }
            recordError(`firestore_cleanup:${target.databaseId}`, err);
        }
        if (!dbEntry.skippedMissingDb) {
            try {
                dbEntry.deletedLoginLogs = await deleteUserLoginLogs(target.db, uid);
            }
            catch (err) {
                if (target.databaseId !== exports.PRIMARY_DB_ID && isFirestoreNotFoundError(err)) {
                    dbEntry.skippedMissingDb = true;
                    continue;
                }
                recordError(`login_logs_cleanup:${target.databaseId}`, err);
            }
        }
    }
    // Step 3: Clean campus_ambassadors & campus_referral_* records/email
    if (options.campusDb) {
        try {
            const campusRes = await cleanupCampusRecordsForDeletedUser(options.campusDb, uid);
            result.campus = campusRes;
        }
        catch (err) {
            if (isFirestoreNotFoundError(err)) {
                result.campus.skippedMissingDb = true;
            }
            else {
                recordError(`campus_cleanup:${options.campusDatabaseId || exports.CAMPUS_DB_ID}`, err);
            }
        }
    }
    if (errors.length > 0 && options.throwOnError) {
        const summary = errors.map((e) => `${e.step}: ${e.message}`).join("; ");
        throw new Error(`User deletion cleanup incomplete for ${uid}: ${summary}`);
    }
    return result;
}
//# sourceMappingURL=userDeletionCleanup.js.map