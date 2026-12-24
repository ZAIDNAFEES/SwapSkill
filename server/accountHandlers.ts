import { App, cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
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
  getServiceAccountCredentials,
  sanitizeServerError,
  verifyFirebaseIdTokenStrict,
} from "./securityUtils.js";

const DEFAULT_STORAGE_BUCKET =
  process.env.FIREBASE_STORAGE_BUCKET ||
  process.env.VITE_FIREBASE_STORAGE_BUCKET ||
  `${DEFAULT_PROJECT_ID}.firebasestorage.app`;

const RECENT_LOGIN_MAX_AGE_SECONDS = 15 * 60;

const firestoreByDb = new Map<string, Firestore>();
let cachedAdminApp: App | null = null;

function getAccountAdminApp(): App | null {
  if (cachedAdminApp) return cachedAdminApp;
  const existing = getApps();
  if (existing.length > 0 && existing[0]) {
    cachedAdminApp = existing[0];
    return cachedAdminApp;
  }

  const sa = getServiceAccountCredentials();
  if (!sa) {
    return null;
  }

  try {
    cachedAdminApp = initializeApp({
      credential: cert({
        projectId: sa.project_id || DEFAULT_PROJECT_ID,
        clientEmail: sa.client_email,
        privateKey: sa.private_key,
      }),
      projectId: sa.project_id || DEFAULT_PROJECT_ID,
      storageBucket: DEFAULT_STORAGE_BUCKET,
    });
    return cachedAdminApp;
  } catch (err) {
    console.warn("[AccountHandlers] Admin init failed:", err);
    return null;
  }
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
        inst = cleanId !== "(default)" ? getFirestore(adminApp, cleanId) : getFirestore(adminApp);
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
  try {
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
  } catch (err) {
    console.warn("[AccountHandlers] Query cleanup warning:", err);
  }
  return deleted;
}

async function cleanupUserStorageFiles(adminApp: App, uid: string): Promise<number> {
  let deletedFiles = 0;
  try {
    const bucket = getStorage(adminApp).bucket(DEFAULT_STORAGE_BUCKET);
    for (const prefix of [`profiles/${uid}/`, `users/${uid}/`]) {
      try {
        const [files] = await bucket.getFiles({ prefix });
        for (const file of files) {
          await file.delete({ ignoreNotFound: true });
          deletedFiles += 1;
        }
      } catch (prefixErr) {
        console.warn(`[AccountHandlers] Storage prefix cleanup warning (${prefix}):`, prefixErr);
      }
    }
  } catch (storageErr) {
    console.warn("[AccountHandlers] Storage bucket cleanup warning:", storageErr);
  }
  return deletedFiles;
}

async function cleanupUserFirestoreData(adminDb: Firestore, uid: string): Promise<number> {
  let deletedDocs = 0;

  // 1. Delete users/{uid} and ALL nested subcollections atomically via recursiveDelete
  const userRef = adminDb.collection("users").doc(uid);
  if (typeof (adminDb as any).recursiveDelete === "function") {
    await (adminDb as any).recursiveDelete(userRef);
    deletedDocs += 1;
  } else {
    await userRef.delete().catch(() => null);
    deletedDocs += 1;
  }

  // 2. Direct per-user singleton documents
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
      await (adminDb as any).recursiveDelete(docRef).catch(() => null);
    } else {
      await docRef.delete().catch(() => null);
    }
    deletedDocs += 1;
  }

  // 3. Conversations, chats, and active call rooms + subcollections
  deletedDocs += await deleteQueryDocs(
    adminDb,
    adminDb.collection("chats").where("participantIds", "array-contains", uid),
    true
  );
  deletedDocs += await deleteQueryDocs(
    adminDb,
    adminDb.collection("conversations").where("participantIds", "array-contains", uid),
    true
  );
  for (const field of ["callerId", "calleeId", "receiverId"] as const) {
    deletedDocs += await deleteQueryDocs(
      adminDb,
      adminDb.collection("calls").where(field, "==", uid),
      true
    );
  }

  // 4. User-referenced collections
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
    ["callHistory", "callerId", "=="],
    ["callHistory", "calleeId", "=="],
    ["verificationRequests", "userId", "=="],
    ["verificationRequests", "uid", "=="],
    ["loginLogs", "uid", "=="],
    ["reports", "reporterId", "=="],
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

  return deletedDocs;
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

  // Enforce recent password reauthentication on account deactivation, reactivation, and deletion
  if (typeof authUser.authTime === "number") {
    const ageSec = Math.floor(Date.now() / 1000) - authUser.authTime;
    if (ageSec > RECENT_LOGIN_MAX_AGE_SECONDS) {
      return res.status(403).json({
        error: "Recent password verification is required. Please verify your password to continue.",
        code: "RECENT_LOGIN_REQUIRED",
      });
    }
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

  try {
    if (action === "deactivate") {
      for (const adminDb of adminDbs) {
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
      }

      return res.status(200).json({
        deactivated: true,
        uid: authUser.uid,
        mode: "server_admin",
      });
    }

    if (action === "reactivate") {
      for (const adminDb of adminDbs) {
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

    const deletedStorageFiles = await cleanupUserStorageFiles(adminApp, authUser.uid);

    let deletedDocsCount = 0;
    for (const adminDb of adminDbs) {
      deletedDocsCount += await cleanupUserFirestoreData(adminDb, authUser.uid);
    }

    const adminAuth = getAuth(adminApp);
    try {
      await adminAuth.revokeRefreshTokens(authUser.uid);
    } catch (revokeErr: any) {
      if (String(revokeErr?.code || "") !== "auth/user-not-found") {
        console.warn("[AccountHandlers] Token revocation warning:", revokeErr);
      }
    }

    try {
      await adminAuth.deleteUser(authUser.uid);
    } catch (authDelErr: any) {
      if (String(authDelErr?.code || "") !== "auth/user-not-found") {
        throw authDelErr;
      }
    }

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
