import { App, cert, getApp, getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, Firestore, getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import {
  applyStrictCors,
  checkRateLimit,
  DEFAULT_DATABASE_ID,
  DEFAULT_PROJECT_ID,
  extractBearerOrBodyToken,
  getCandidateDatabaseIds,
  getClientIp,
  getGoogleIdentityToolkitAccessToken,
  getServiceAccountCredentials,
  sanitizeServerError,
  verifyFirebaseIdTokenStrict,
} from "./securityUtils.js";

const DEFAULT_STORAGE_BUCKET =
  process.env.FIREBASE_STORAGE_BUCKET ||
  process.env.VITE_FIREBASE_STORAGE_BUCKET ||
  `${DEFAULT_PROJECT_ID}.firebasestorage.app`;

const RECENT_LOGIN_MAX_AGE_SECONDS = 15 * 60;

const ACCOUNT_APP_NAME = "swapskill-account-admin";
const firestoreByDb = new Map<string, Firestore>();
let cachedAdminApp: App | null = null;

function getAccountAdminApp(): App | null {
  if (cachedAdminApp) return cachedAdminApp;

  const existingNamed = getApps().find((a) => a.name === ACCOUNT_APP_NAME);
  if (existingNamed) {
    cachedAdminApp = existingNamed;
    return cachedAdminApp;
  }

  const sa = getServiceAccountCredentials();
  if (sa) {
    try {
      cachedAdminApp = initializeApp(
        {
          credential: cert({
            projectId: sa.project_id || DEFAULT_PROJECT_ID,
            clientEmail: sa.client_email,
            privateKey: sa.private_key,
          }),
          projectId: sa.project_id || DEFAULT_PROJECT_ID,
          storageBucket: DEFAULT_STORAGE_BUCKET,
        },
        ACCOUNT_APP_NAME
      );
      return cachedAdminApp;
    } catch (err: any) {
      if (err?.code === "app/duplicate-app") {
        try {
          cachedAdminApp = getApp(ACCOUNT_APP_NAME);
          return cachedAdminApp;
        } catch {
          // fall through
        }
      }
      console.warn("[AccountHandlers] Admin init failed:", err);
      return null;
    }
  }

  const hasAdcRuntime = Boolean(
    process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.K_SERVICE
  );
  if (process.env.VERCEL || !hasAdcRuntime) {
    return null;
  }

  const existingDefault = getApps().find((a) => a.name === "[DEFAULT]");
  if (existingDefault) {
    cachedAdminApp = existingDefault;
    return cachedAdminApp;
  }

  try {
    cachedAdminApp = initializeApp(
      {
        projectId: DEFAULT_PROJECT_ID,
        storageBucket: DEFAULT_STORAGE_BUCKET,
      },
      ACCOUNT_APP_NAME
    );
    return cachedAdminApp;
  } catch (err: any) {
    if (err?.code === "app/duplicate-app") {
      try {
        cachedAdminApp = getApp(ACCOUNT_APP_NAME);
        return cachedAdminApp;
      } catch {
        // ignore
      }
    }
    console.warn("[AccountHandlers] Fallback Admin init failed:", err);
    return null;
  }
}

async function getIdentityToolkitAuthContext(
  adminApp: App
): Promise<{ token: string; projectId: string }> {
  const saToken = await getGoogleIdentityToolkitAccessToken();
  if (saToken?.token) {
    return saToken;
  }
  const cred = adminApp.options?.credential;
  if (cred && typeof cred.getAccessToken === "function") {
    const tokenInfo = await cred.getAccessToken();
    if (tokenInfo?.access_token) {
      return {
        token: tokenInfo.access_token,
        projectId: String(adminApp.options?.projectId || DEFAULT_PROJECT_ID),
      };
    }
  }
  throw Object.assign(
    new Error("Could not load credentials for Firebase Auth deletion."),
    { code: "unauthenticated" }
  );
}

async function callIdentityToolkitAdmin(
  adminApp: App,
  endpoint: "accounts:update" | "accounts:delete",
  payload: Record<string, any>
): Promise<{ ok: boolean; errorCode: string; status: number }> {
  const { token, projectId } = await getIdentityToolkitAuthContext(adminApp);
  const url = `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/${endpoint}`;

  const resp = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (resp.ok) {
    return { ok: true, errorCode: "", status: resp.status };
  }

  const errBody: any = await resp.json().catch(() => ({}));
  const rawMessage = String(errBody?.error?.message || `HTTP_${resp.status}`);
  const errorCode = rawMessage.split(":")[0].trim().toUpperCase();
  return { ok: false, errorCode, status: resp.status };
}

export async function revokeFirebaseAuthRefreshTokensRest(
  adminApp: App,
  uid: string
): Promise<void> {
  const result = await callIdentityToolkitAdmin(adminApp, "accounts:update", {
    localId: uid,
    validSince: String(Math.floor(Date.now() / 1000)),
  });
  if (!result.ok && result.errorCode !== "USER_NOT_FOUND") {
    const err: any = new Error(`Failed to revoke refresh tokens (${result.errorCode})`);
    if (result.status === 401 || result.status === 403) {
      err.code = "permission-denied";
    }
    throw err;
  }
}

export async function deleteFirebaseAuthUserRest(
  adminApp: App,
  uid: string
): Promise<void> {
  const result = await callIdentityToolkitAdmin(adminApp, "accounts:delete", {
    localId: uid,
  });
  if (!result.ok && result.errorCode !== "USER_NOT_FOUND") {
    const err: any = new Error(`Failed to delete Firebase Auth user (${result.errorCode})`);
    if (result.status === 401 || result.status === 403) {
      err.code = "permission-denied";
    }
    throw err;
  }
}

function isFirestoreNotFoundError(err: any): boolean {
  const code = String(err?.code || "").toLowerCase();
  const msg = String(err?.message || "").toLowerCase();
  return (
    code === "5" ||
    code.includes("not-found") ||
    msg.includes("database (default) does not exist") ||
    msg.includes("not_found")
  );
}

function getAccountAdminDbs(req?: any): Firestore[] {
  const adminApp = getAccountAdminApp();
  if (!adminApp) return [];

  const candidateIds = getCandidateDatabaseIds(req);
  const dbs: Firestore[] = [];

  for (const dbId of candidateIds) {
    const cleanId = dbId || DEFAULT_DATABASE_ID || "(default)";
    let inst = firestoreByDb.get(cleanId);
    if (!inst) {
      try {
        inst = cleanId === "(default)" ? getFirestore(adminApp) : getFirestore(adminApp, cleanId);
        firestoreByDb.set(cleanId, inst);
      } catch (err) {
        console.warn(`[AccountHandlers] Could not open Firestore ${cleanId}:`, err);
        continue;
      }
    }
    dbs.push(inst);
  }
  return dbs;
}

function isAdminUnavailableError(err: any): boolean {
  const code = String(err?.code || "").toLowerCase();
  const msg = String(err?.message || "").toLowerCase();
  return (
    code === "7" ||
    code.includes("permission-denied") ||
    code.includes("unauthenticated") ||
    msg.includes("permission_denied") ||
    msg.includes("could not load the default credentials") ||
    msg.includes("missing or insufficient permissions") ||
    msg.includes("insufficient authentication scopes")
  );
}

function parseJsonBody(req: any): Record<string, any> {
  if (!req?.body) return {};
  if (typeof req.body === "string") {
    try {
      const parsed = JSON.parse(req.body);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof req.body === "object" ? req.body : {};
}

export function resolveAccountAction(req: any): string {
  const paramAction = req?.params?.action || req?.query?.action;
  if (Array.isArray(paramAction) && paramAction.length > 0) {
    return String(paramAction[paramAction.length - 1] || "").trim().toLowerCase();
  }
  if (typeof paramAction === "string" && paramAction.trim()) {
    return paramAction.trim().toLowerCase();
  }
  const urlPath = String(req?.path || req?.url || "").split("?")[0];
  const segments = urlPath.split("/").filter(Boolean);
  return (segments[segments.length - 1] || "").trim().toLowerCase();
}

async function deleteQueryDocs(
  adminDb: Firestore,
  q: FirebaseFirestore.Query,
  recursive = false
): Promise<number> {
  let deleted = 0;
  const snap = await q.get();
  if (snap.empty) return 0;
  for (const d of snap.docs) {
    if (recursive && typeof (adminDb as any).recursiveDelete === "function") {
      await (adminDb as any).recursiveDelete(d.ref);
    } else {
      await d.ref.delete();
    }
    deleted += 1;
  }
  return deleted;
}

function isStorageNotFoundError(err: any): boolean {
  const code = String(err?.code || "").toLowerCase();
  const msg = String(err?.message || "").toLowerCase();
  return (
    code === "404" ||
    code.includes("not-found") ||
    code.includes("no such object") ||
    msg.includes("no such object") ||
    msg.includes("not found")
  );
}

export function extractFirebaseStorageObjectPath(
  urlOrPath: string,
  defaultBucket: string = DEFAULT_STORAGE_BUCKET
): { bucket: string; path: string } | null {
  const raw = String(urlOrPath || "").trim();
  if (!raw) return null;

  if (raw.startsWith("gs://")) {
    const withoutScheme = raw.slice(5);
    const slashIdx = withoutScheme.indexOf("/");
    if (slashIdx <= 0) return null;
    const bucket = withoutScheme.slice(0, slashIdx).trim();
    const objectPath = withoutScheme.slice(slashIdx + 1).trim();
    if (!bucket || !objectPath) return null;
    return { bucket, path: decodeURIComponent(objectPath) };
  }

  try {
    const parsed = new URL(raw);
    if (
      parsed.hostname === "firebasestorage.googleapis.com" ||
      parsed.hostname.endsWith(".firebasestorage.app")
    ) {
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
  } catch {
    // Not a URL; ignore external/non-Storage strings
  }

  if (
    !raw.includes("://") &&
    (raw.startsWith("profiles/") || raw.startsWith("users/") || raw.startsWith("chats/"))
  ) {
    return { bucket: defaultBucket, path: raw };
  }

  return null;
}

async function deleteStorageObjectsByUrls(
  adminApp: App,
  urls: string[]
): Promise<number> {
  const storage = getStorage(adminApp);
  const seen = new Set<string>();
  let deletedCount = 0;

  for (const rawUrl of urls) {
    const extracted = extractFirebaseStorageObjectPath(rawUrl);
    if (!extracted) continue;
    const key = `${extracted.bucket}::${extracted.path}`;
    if (seen.has(key)) continue;
    seen.add(key);

    try {
      await storage
        .bucket(extracted.bucket)
        .file(extracted.path)
        .delete({ ignoreNotFound: true });
      deletedCount += 1;
    } catch (err) {
      if (!isStorageNotFoundError(err)) {
        throw err;
      }
    }
  }

  return deletedCount;
}

async function cleanupUserStorageFiles(adminApp: App, uid: string): Promise<number> {
  let deletedFiles = 0;
  const bucket = getStorage(adminApp).bucket(DEFAULT_STORAGE_BUCKET);
  for (const prefix of [`profiles/${uid}/`, `users/${uid}/`]) {
    try {
      const [files] = await bucket.getFiles({ prefix });
      for (const file of files) {
        await file.delete({ ignoreNotFound: true });
        deletedFiles += 1;
      }
    } catch (prefixErr) {
      if (!isStorageNotFoundError(prefixErr)) {
        throw prefixErr;
      }
    }
  }
  return deletedFiles;
}

export async function anonymizeSharedConversationsForDeletedUser(
  adminDb: Firestore,
  adminApp: App | null,
  uid: string
): Promise<{ anonymizedChats: number; scrubbedMessages: number; deletedAttachments: number }> {
  const chatSnaps = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();

  const queries = [
    adminDb.collection("chats").where("participantIds", "array-contains", uid),
    adminDb.collection("conversations").where("participantIds", "array-contains", uid),
    adminDb.collection("conversations").where("participants", "array-contains", uid),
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

    const attachmentUrls: string[] = [];
    for (const msgDoc of sentMessagesSnap.docs) {
      const msgData = msgDoc.data() || {};
      for (const field of [
        "imageUrl",
        "videoUrl",
        "audioUrl",
        "mediaUrl",
        "attachmentUrl",
        "fileUrl",
      ] as const) {
        const val = msgData[field];
        if (typeof val === "string" && val.trim()) {
          attachmentUrls.push(val.trim());
        }
      }
    }

    if (adminApp && attachmentUrls.length > 0) {
      deletedAttachments += await deleteStorageObjectsByUrls(adminApp, attachmentUrls);
    }

    for (const msgDoc of sentMessagesSnap.docs) {
      await msgDoc.ref.update({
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
        faceOffShare: FieldValue.delete(),
        reactions: {},
        updatedAt: FieldValue.serverTimestamp(),
      });
      scrubbedMessages += 1;
    }

    const parentUpdate: Record<string, any> = {
      deletedParticipantIds: FieldValue.arrayUnion(uid),
      [`typingUsers.${uid}`]: false,
      updatedAt: FieldValue.serverTimestamp(),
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

export async function cleanupUserFirestoreData(
  adminDb: Firestore,
  adminApp: App | null,
  uid: string
): Promise<{ deletedDocs: number; deletedAttachments: number }> {
  let deletedDocs = 0;

  // 0. Write zero-PII deletedUsers tombstone immediately so calls/messages are blocked
  await adminDb
    .collection("deletedUsers")
    .doc(uid)
    .set(
      {
        deleted: true,
        deletedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

  // 1. Delete users/{uid} and ALL nested subcollections atomically via recursiveDelete
  const userRef = adminDb.collection("users").doc(uid);
  if (typeof (adminDb as any).recursiveDelete === "function") {
    await (adminDb as any).recursiveDelete(userRef);
    deletedDocs += 1;
  } else {
    await userRef.delete();
    deletedDocs += 1;
  }

  // 2. Direct per-user singleton documents (profile, presence, tokens, battle status)
  const singletons: Array<{ col: string; recursive?: boolean }> = [
    { col: "profiles" },
    { col: "userPresence" },
    { col: "battleProfiles" },
    { col: "battleSuspensions" },
    { col: "faceOffProfiles", recursive: true },
  ];
  for (const s of singletons) {
    const docRef = adminDb.collection(s.col).doc(uid);
    if (s.recursive && typeof (adminDb as any).recursiveDelete === "function") {
      await (adminDb as any).recursiveDelete(docRef);
    } else {
      await docRef.delete();
    }
    deletedDocs += 1;
  }

  // 3. Shared Chats Option A: preserve thread & partner's messages, anonymize user & scrub sent messages + Storage files
  const chatResult = await anonymizeSharedConversationsForDeletedUser(adminDb, adminApp, uid);
  deletedDocs += chatResult.anonymizedChats;

  // 4. Delete active WebRTC signaling call rooms + subcollections
  for (const field of ["callerId", "calleeId", "receiverId"] as const) {
    deletedDocs += await deleteQueryDocs(
      adminDb,
      adminDb.collection("calls").where(field, "==", uid),
      true
    );
  }

  // 5. User-referenced collections (keep loginLogs, reports, and rewardLedger intact for security & audit integrity)
  const queryDeletes: Array<[string, string, "==" | "array-contains"]> = [
    ["userSkills", "userId", "=="],
    ["conversationMembers", "userId", "=="],
    ["readReceipts", "userId", "=="],
    ["bookings", "learnerId", "=="],
    ["bookings", "teacherId", "=="],
    ["bookings", "userId", "=="],
    ["sessions", "teacherId", "=="],
    ["sessions", "learnerId", "=="],
    ["sessions", "createdBy", "=="],
    ["reviews", "reviewerId", "=="],
    ["verificationRequests", "userId", "=="],
    ["verificationRequests", "uid", "=="],
    ["battleParticipants", "userId", "=="],
    ["battleViewers", "userId", "=="],
    ["battleApplause", "userId", "=="],
    ["battleJudges", "userId", "=="],
    ["battleJudgeApplications", "userId", "=="],
    ["battleComments", "userId", "=="],
    ["battleScores", "userId", "=="],
    ["battleRewards", "userId", "=="],
  ];

  for (const [col, field, op] of queryDeletes) {
    deletedDocs += await deleteQueryDocs(
      adminDb,
      adminDb.collection(col).where(field, op, uid),
      false
    );
  }

  return {
    deletedDocs,
    deletedAttachments: chatResult.deletedAttachments,
  };
}

export async function handleAccountActionRequest(req: any, res: any) {
  const { preflightHandled, originAllowed } = applyStrictCors(req, res, "POST,OPTIONS");
  if (preflightHandled) return;
  if (!originAllowed) {
    return res.status(403).json({ error: "CORS origin not allowed" });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  const action = resolveAccountAction(req);
  if (action !== "deactivate" && action !== "reactivate" && action !== "delete") {
    return res.status(404).json({ error: "Account action not found." });
  }

  try {
    const ipRate = checkRateLimit(`account-${action}:ip:${getClientIp(req)}`, 10, 60_000);
    if (!ipRate.allowed) {
      res.setHeader("Retry-After", String(ipRate.retryAfterSeconds));
      return res.status(429).json({ error: "Too many account requests. Please wait a moment." });
    }

    const token = extractBearerOrBodyToken(req);
    if (!token) {
      return res.status(401).json({ error: "Missing authorization token." });
    }

    const authUser = await verifyFirebaseIdTokenStrict(token);
    if (!authUser) {
      return res.status(401).json({ error: "Invalid or expired session token." });
    }

    const uidRate = checkRateLimit(`account-${action}:uid:${authUser.uid}`, 8, 60_000);
    if (!uidRate.allowed) {
      res.setHeader("Retry-After", String(uidRate.retryAfterSeconds));
      return res.status(429).json({ error: "Too many requests for this account. Please wait a moment." });
    }

    // Strictly enforce recent password reauthentication (reject both missing and stale authTime)
    if (
      typeof authUser.authTime !== "number" ||
      Math.floor(Date.now() / 1000) - authUser.authTime > RECENT_LOGIN_MAX_AGE_SECONDS
    ) {
      return res.status(403).json({
        error: "Recent password verification is required. Please verify your password to continue.",
        code: "RECENT_LOGIN_REQUIRED",
      });
    }

    const body = parseJsonBody(req);
    const adminApp = getAccountAdminApp();
    const adminDbs = getAccountAdminDbs(req);

    if (!adminApp || adminDbs.length === 0) {
      return res.status(503).json({
        error: "Server admin privileges are not configured on this instance.",
        code: "ADMIN_UNAVAILABLE",
        fallbackRequired: true,
      });
    }

    if (action === "deactivate") {
      for (let i = 0; i < adminDbs.length; i++) {
        const adminDb = adminDbs[i];
        try {
          const userRef = adminDb.collection("users").doc(uidPlaceholder(authUser.uid));
          await userRef.set(
            {
              uid: authUser.uid,
              accountStatus: "deactivated",
              isDeactivated: true,
              deactivatedAt: FieldValue.serverTimestamp(),
              isOnline: false,
              stealthMode: true,
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );

          await userRef
            .collection("private")
            .doc("account")
            .set(
              {
                uid: authUser.uid,
                accountStatus: "deactivated",
                isDeactivated: true,
                deactivatedAt: FieldValue.serverTimestamp(),
                fcmTokens: [],
                voipTokens: [],
                pushToken: "",
                voipToken: "",
                updatedAt: FieldValue.serverTimestamp(),
              },
              { merge: true }
            );

          await adminDb
            .collection("userPresence")
            .doc(authUser.uid)
            .set(
              {
                id: authUser.uid,
                userId: authUser.uid,
                status: "offline",
                isDeactivated: true,
                lastSeen: FieldValue.serverTimestamp(),
              },
              { merge: true }
            );

          for (const profileCol of ["battleProfiles", "faceOffProfiles"] as const) {
            const pRef = adminDb.collection(profileCol).doc(authUser.uid);
            const pSnap = await pRef.get().catch(() => null);
            if (pSnap?.exists) {
              await pRef.update({
                isDeactivated: true,
                updatedAt: FieldValue.serverTimestamp(),
              });
            }
          }
        } catch (dbErr: any) {
          if (i > 0 && isFirestoreNotFoundError(dbErr)) {
            continue;
          }
          throw dbErr;
        }
      }

      return res.status(200).json({
        deactivated: true,
        uid: authUser.uid,
        mode: "server_admin",
      });
    }

    if (action === "reactivate") {
      for (let i = 0; i < adminDbs.length; i++) {
        const adminDb = adminDbs[i];
        try {
          const userRef = adminDb.collection("users").doc(authUser.uid);
          await userRef.set(
            {
              uid: authUser.uid,
              accountStatus: "active",
              isDeactivated: false,
              deleted: false,
              isDeleted: false,
              inTrash: false,
              stealthMode: false,
              reactivatedAt: FieldValue.serverTimestamp(),
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );

          await userRef
            .collection("private")
            .doc("account")
            .set(
              {
                uid: authUser.uid,
                accountStatus: "active",
                isDeactivated: false,
                reactivatedAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp(),
              },
              { merge: true }
            );

          await adminDb
            .collection("userPresence")
            .doc(authUser.uid)
            .set(
              {
                id: authUser.uid,
                userId: authUser.uid,
                isDeactivated: false,
                status: "online",
                lastSeen: FieldValue.serverTimestamp(),
              },
              { merge: true }
            );

          for (const profileCol of ["battleProfiles", "faceOffProfiles"] as const) {
            const pRef = adminDb.collection(profileCol).doc(authUser.uid);
            const pSnap = await pRef.get().catch(() => null);
            if (pSnap?.exists) {
              await pRef.update({
                isDeactivated: false,
                updatedAt: FieldValue.serverTimestamp(),
              });
            }
          }
        } catch (dbErr: any) {
          if (i > 0 && isFirestoreNotFoundError(dbErr)) {
            continue;
          }
          throw dbErr;
        }
      }

      return res.status(200).json({
        reactivated: true,
        uid: authUser.uid,
        mode: "server_admin",
      });
    }

    // action === "delete"
    if (body?.confirmText !== "DELETE") {
      return res.status(400).json({
        error: "Confirmation phrase DELETE is required to permanently delete an account.",
        code: "CONFIRMATION_REQUIRED",
      });
    }

    // Verify admin permissions on Firestore before irreversible mutations
    await adminDbs[0].collection("users").doc(authUser.uid).get();

    let deletedStorageFiles = await cleanupUserStorageFiles(adminApp, authUser.uid);

    let deletedDocsCount = 0;
    for (let i = 0; i < adminDbs.length; i++) {
      const adminDb = adminDbs[i];
      try {
        const cleanupRes = await cleanupUserFirestoreData(adminDb, adminApp, authUser.uid);
        deletedDocsCount += cleanupRes.deletedDocs;
        deletedStorageFiles += cleanupRes.deletedAttachments;
      } catch (dbErr: any) {
        if (i > 0 && isFirestoreNotFoundError(dbErr)) {
          continue;
        }
        throw dbErr;
      }
    }

    try {
      await revokeFirebaseAuthRefreshTokensRest(adminApp, authUser.uid);
    } catch (revokeErr: any) {
      console.warn("[AccountHandlers] Token revocation warning:", revokeErr);
    }

    await deleteFirebaseAuthUserRest(adminApp, authUser.uid);

    return res.status(200).json({
      deleted: true,
      uid: authUser.uid,
      mode: "server_admin",
      deletedDocsCount,
      deletedStorageFiles,
    });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) {
      return res.status(503).json({
        error: "Server admin privileges are not available for this action.",
        code: "ADMIN_UNAVAILABLE",
        fallbackRequired: true,
      });
    }

    console.error(`[AccountHandlers /api/account/${action}] Error:`, err);
    return res.status(500).json({
      error: sanitizeServerError(err, `Failed to ${action} account. Please try again.`),
    });
  }
}

function uidPlaceholder(uid: string): string {
  return String(uid || "").trim();
}
