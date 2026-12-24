# Security Summary

**Reviewed Files**: 65
**Issues Resolved**: 26

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Hardcoded Private RSA Key | `server/verificationCrypto.ts` | 15 | An RSA-2048 private key used to decrypt verification dossiers was stored directly inside server source code as a fallback constant. | Critical | Fixed | Removed the hardcoded private key fallback and enforced loading exclusively from the `VERIFICATION_RSA_PRIVATE_KEY` server environment variable (Needs Follow-Up: rotate compromised key & set env var). |
| Unrestricted Call Signaling Rules | `firestore.rules` | 363 | The `calls/{callId}` collection and ICE candidate subcollections allowed unauthenticated public reads and writes (`allow read, write: if true;`). | Critical | Fixed | Restricted call and candidate reads/writes strictly to signed-in `callerId` and `receiverId` participants with immutable ownership fields and SDP/ICE size bounds (Needs Follow-Up: manual Firebase rules deploy). |
| Open Chat & Typing Access | `firestore.rules` | 234 | Signed-in users could read or write any `chats`, `conversations`, `messages`, or `typingStatus` document even when not participating in that thread. | Critical | Fixed | Scoped chat, conversation, message, and typing access strictly to verified `participantIds` members while protecting immutable `senderId` values (Needs Follow-Up: manual Firebase rules deploy). |
| Unverified Token Acceptance | `server.ts` | 80 | When Admin credentials were missing or failed verification, the server fell back to base64-decoding JWT payloads without checking cryptographic signatures. | Critical | Fixed | Replaced payload-only decoding with full Google X.509 RSA-SHA256 certificate signature verification and strict Identity Toolkit lookup (`server/securityUtils.ts`). |
| Admin Verification Bypass & Auth Gaps | `api/notifications/auth.ts` | 1 | Push token validation checked an alternative client identifier (`info.azp`), and server/serverless routes skipped auth or accepted forged tokens. | High | Fixed | Enforced strict cryptographic Firebase ID token verification and verified admin email checks across Express and Vercel `/api/*` endpoints. |
| Exposed TURN Credentials | `.env.example`, `src/services/webrtcService.ts`, `api/webrtc/ice-servers.ts` | 1 | Live TURN server credentials were committed in `.env.example`, client code (`DEFAULT_ICE_SERVERS`), and API defaults, and `/api/webrtc/ice-servers` was public. | Critical | Fixed | Stripped hardcoded TURN credentials from `.env.example`, client code, and serverless fallback; restricted `/api/webrtc/ice-servers` to authenticated, rate-limited requests (Needs Follow-Up: rotate Metered TURN password). |
| Missing Server-Side Auth on Chat & Session Routes | `server.ts`, `api/session/leave.ts`, `api/calls/*`, `api/notifications/*` | 1580 | Chat reply, mark-read, push dispatch, and session-leave routes trusted client-supplied `userId`/`senderId` fields or accepted `GET` requests for state changes. | High | Fixed | Enforced authenticated UID matching, conversation/session/call participant membership verification, `POST`-only state mutations, and rate limiting. |
| Untrusted Client Snapshots in Battle APIs | `server/battleApiRoutes.ts`, `server/battleRealtimeServer.ts` | 240 | Battle finalize/surrender accepted client-provided `battleSnapshot` and `scoresSnapshot` fallbacks, and real-time rooms trusted `roleHint` when database lookup failed. | High | Fixed | Removed untrusted client snapshot/role fallbacks so battle state, scores, and room roles always fail closed against authoritative database checks. |
| Spoofable User Notifications & Points | `firestore.rules` | 133 | Any signed-in user could forge `notifications` claiming another sender or mutate another user's `points` / `followersCount` without backing documents. | High | Fixed | Required `senderId`/`callerId` or active Face-Off participation on notification creation, backed `followersCount` changes by `followers` document existence, and restricted Face-Off finalization to participants, judges, and admin. |
| Leaked Backend Bundle in Mobile Apps | `package.json`, `android/`, `ios/` | 8 | Building `server.ts` into `dist/server.cjs` caused Capacitor to copy server code and source maps directly into Android and iOS app assets. | High | Fixed | Changed server build output to `dist-server/server.cjs` and removed `server.cjs` and `server.cjs.map` from Android and iOS public asset directories. |
| Untrusted Push Recipient Tokens & Unchecked Push Results | `api/notifications/send-push.ts`, `api/send-push.ts`, `src/utils/pushDispatch.ts` | 1 | Push dispatch accepted caller-supplied destination push tokens, omitted `calls/{callId}` checks, and treated `ok: true` with zero deliveries as success. | High | Fixed | Consolidated `api/send-push.ts`, restricted push lookups to database-stored recipient tokens, verified active `calls/{callId}` participation, and returned honest delivery flags. |
| Overly Permissive CORS & Unchecked Redirect Targets | `server/securityUtils.ts`, `android/.../ChatActionReceiver.java`, `android/.../IncomingCallManager.java` | 320 | API routes reflected arbitrary origins or returned wildcard CORS headers, while Android background receivers sent Firebase ID tokens to unvalidated `backendUrl` values. | High | Fixed | Applied a strict origin allowlist on all API routes and constrained Android native API requests exclusively to approved HTTPS SwapSkill domains or localhost with redirects disabled. |
| Missing Realtime Database & Storage Rules | `database.rules.json`, `storage.rules` | 1 | Firebase Realtime Database and Storage security policy files were missing from the repository. | High | Fixed | Added `database.rules.json` (authenticated reads, owner-only `/status/$uid` writes) and `storage.rules` (authenticated reads, owner-scoped uploads, size caps, and safe MIME allowlists excluding SVG). |
| File Proxy Memory/XSS Hardening | `server.ts` | 1120 | `/api/download-file` buffered arbitrary proxy responses without streaming byte enforcement and could forward active image/script content types. | Medium | Fixed | Added streaming byte limit abort (`35MB`), per-IP rate limiting, strict SSRF host/protocol blocking, and forced safe `application/octet-stream` downloads for SVG/HTML/script types. |
| Silent Call Acceptance Error Masking | `src/services/callSignalingService.ts` | 810 | Catch blocks inside `acceptCall` marked failed call accepts as succeeded and left stale call tracking state behind. | Medium | Fixed | Rolled back in-memory acceptance flags on error and returned `{ accepted: false, status: "error" }`. |
| Unvalidated Upload Config & MIME Types | `src/utils/cloudinary.ts` | 1 | Upload helpers accepted oversized files, unsafe MIME types, or arbitrary Cloudinary path parameters. | Medium | Fixed | Enforced a 20MB cap, raster-image MIME allowlist, slug validation for cloud name and preset, and folder allowlist validation. |
| Sensitive Log & Deep-Link Hygiene | Android Java classes & `ios/App/App/AppDelegate.swift` | 79 | Native mobile code logged chat reply messages, push token prefixes, and backend URLs, and interpolated unvalidated `callId`/`chatId` values into deep links. | Medium | Fixed | Redacted message contents and tokens from logs, validated `callId`/`chatId` formats before routing, and added release log-stripping rules in ProGuard. |
| Public Profile PII, Push Token & IP Exposure | `src/context/AppContext.tsx`, `src/utils/loginTracker.ts`, `firestore.rules` | 140 | Public `users/{uid}` documents (readable by all signed-in members) stored account `email`, FCM/VoIP push tokens, and client IP/device login telemetry directly on the root document. | High | Fixed | Isolated `email` into `users/{uid}/private/account`, isolated tokens and login stats into `users/{uid}/security/{tokens|stats}`, and locked root PII/token writes in `firestore.rules` (Needs Follow-Up: manual Firebase rules deploy). |
| Missing Non-Call Push Relationship Authorization | `server/notificationsHandlers.ts`, `server.ts` | 21 | Any authenticated user could dispatch non-call push notifications to arbitrary user IDs without verifying a shared chat, battle, face-off, or session relationship. | High | Fixed | Added `verifyNonCallPushRelationship` requiring verified chat, battle, face-off, session, or admin authorization, plus `POST /api/notifications/remove-token` cleanup on logout. |
| Overbroad Firestore & Storage Rules | `firestore.rules`, `storage.rules` | 50 | Storage allowed any signed-in user to access `/chats/*` and `/battles/*` and broad `audio/*` uploads; Firestore had `resource == null` shortcuts, open `skills` create, unrestricted `battles` counters, and unlocked `completionRewardsAwarded`. | High | Fixed | Enforced Storage participant checks across both Firestore DBs, owner-only deletes, narrow audio MIME allowlist, locked `completionRewardsAwarded` and `skills` creator ownership, backed `battles` audience votes by `battleVotes`, and closed `resource == null` bypasses. |
| Untrusted `backendUrl`, Query Token & Battle Vote Sync | `server/securityUtils.ts`, `server/battleApiRoutes.ts` | 217 | Query-string `?idToken=` parameters were accepted by auth extractors, `backendUrl` accepted unvalidated origins, CORS origin rejections did not block handlers uniformly, and `/api/battles/:id/vote-sync` lacked vote backing. | High | Fixed | Removed query-string token acceptance, added HTTPS origin allowlist checks (`resolveSafeBackendUrl`), added rate limits and DB-backed vote/ACL verification on battle routes, sanitized production 500 messages, and added staged Firebase App Check (`src/utils/appCheck.ts`). |
| Unbounded 500 Errors & Release Debug Config | `server/securityUtils.ts`, `android/app/build.gradle` | 570 | Internal exception strings could surface in JSON error bodies and Android release config omitted explicit `debuggable false`. | Medium | Fixed | Added `sanitizeServerError` across server/API error responses and explicitly set `debuggable false` on the Android `release` build type. |
| Canonical Chat ID Bypass in Storage & Messaging Rules | `storage.rules`, `firestore.rules`, `src/utils/conversationUtils.ts` | 31 | `storage.rules` (`isCanonicalChatIdParticipant`) and `firestore.rules` (`typingStatus`, `conversationMembers` using `isCanonicalChatOwner`) trusted `{uid}_{other}` document ID naming conventions without verifying Firestore `participantIds` membership, and shared Storage deletes defaulted missing `ownerId` metadata to the caller. | High | Fixed | Removed canonical regex authorization from `storage.rules`, `typingStatus`, and `conversationMembers`, enforced Firestore `participantIds` lookup across both databases, enforced distinct participants on create, and required explicit `ownerId` metadata on shared deletes (Needs Follow-Up: manual Firebase rules deploy). |
| Overbroad `/users/{userId}/` Storage Read Policy | `storage.rules` | 96 | `match /users/{userId}/{allPaths=**}` granted `allow read: if isSignedIn()`, exposing arbitrary user-scoped Storage objects to any signed-in user. | High | Fixed | Restricted `/users/{userId}/` default and `/private/` paths (plus `/profiles/{userId}/private/`) strictly to `isOwner(userId)` while keeping `/users/{userId}/public/` and scoped `/chats/`, `/battles/`, and `/verification/` subpaths accessible to intended authorized readers (Needs Follow-Up: manual Firebase rules deploy). |
| Unthrottled Battle `viewerCount` & `applauseCount` Spoofing | `firestore.rules`, `src/services/battleService.ts` | 847 | Any signed-in user could repeatedly inflate/decrement `viewerCount` without joining `battleViewers` or spam `applauseCount` (`+5` per call) without viewer/status/cooldown enforcement. | High | Fixed | Bound `viewerCount` `+/- 1` updates atomically to `battleViewers/{battleId}_{uid}` creation/deletion, locked `applauseCount` to `+1` for active `live`/`judging` viewers/participants via a server-clock 2s `battleApplause/{battleId}_{uid}` transaction, and scoped `battles` participant updates by lifecycle role (Needs Follow-Up: manual Firebase rules deploy). |
| Self-Escalation & Unbacked XP Tampering on Battle Profiles | `firestore.rules`, `src/services/faceOffService.ts`, `server/faceOffHandler.ts` | 1010 | `battleProfiles/{uid}` allowed `isOwner(uid)` to overwrite `battleXp`, `wins`, `isVerifiedJudge`, and `suspendedFromBattles`, `faceOffProfiles/{uid}` allowed XP increments without verifying atomic `xpLedger` creation, and `battleComments` lacked private battle read/write scoping. | High | Fixed | Blocked owner/participant escalation on `battleProfiles`, bound both `battleProfiles` and `faceOffProfiles` XP payouts strictly to atomic `battleResults`/`battleRewards` and `xpLedger` transitions, and scoped `battleComments` and `battleParticipants` by battle visibility/membership (Needs Follow-Up: manual Firebase rules deploy). |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Firebase Token Verification | `server/securityUtils.ts` | Cryptographically checks RSA-SHA256 JWT signatures against Google's public x509 keys and validates `aud`, `iss`, `sub`, `iat`, and `exp`. |
| HTML & Download Rendering | `server.ts` | Forces `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`, and downgrades active content types to binary streams. |
| Client-Side Encryption | `src/utils/verificationCrypto.ts` | Ships only the public RSA-OAEP SPKI encryption key to browsers; the private decryption key stays strictly server-side. |
| Mobile Token Freshness & Revocation | `src/services/mobile/pushNotificationService.ts` | Hooks Firebase `onIdTokenChanged` for fresh tokens, stores device tokens strictly in `users/{uid}/security/tokens`, and calls `/api/notifications/remove-token` on logout. |
| Battle Competitive Integrity | `server/battleApiRoutes.ts` | Validates caller authentication, rate-limits all battle endpoints, verifies private battle ACLs, and requires authoritative Firestore records for votes, scores, and finalization. |
| Staged App Check Protection | `src/utils/appCheck.ts`, `server/securityUtils.ts` | Initializes client App Check when configured and provides staged `APP_CHECK_ENFORCEMENT=off|monitor|enforce` validation on push and battle APIs without breaking existing clients. |

## PoC Verification

### 1. Forged `alg: "none"` and Attacker-Signed JWT Rejection
#### Summary
| Field | Value |
|---|---|
| Issue Type | Signature Verification Bypass |
| Impact | Critical |
| Affected File | `server/securityUtils.ts:15` & `server.ts:80` |
| Test Scenario | Send an unsigned `alg: "none"` JWT and an RSA-SHA256 JWT signed by an attacker-generated private key claiming valid project `aud`, `iss`, `sub`, and future `exp` to `verifyFirebaseIdTokenStrict` and `POST /api/chat/send-reply`. |

#### How It Was Fixed
Replaced payload-only base64 decoding with full cryptographic signature validation against Google's official public certificates and verified Identity Toolkit token lookup.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Forged token arrives at `verifyFirebaseIdTokenStrict` (`POST /api/chat/send-reply` -> `verifyAuthToken` -> `verifyFirebaseIdTokenString`). | Enters strict token verification |
| 2 | `verifyFirebaseJwtSignature` (`server/securityUtils.ts:105`) rejects `header.alg !== "RS256"` (`alg: "none"`) and rejects RSA signatures that fail verification against Google's x509 certificate for `header.kid`. | Signature rejected (`null`) |
| 3 | HTTP route receives `null` from `verifyAuthToken(req)` (`server.ts:1572`). | **Blocked with HTTP 401** |

#### Conclusion
**Fix Verified** - Neither unsigned nor attacker-signed tokens can impersonate another user on backend routes.

---

### 2. Unauthenticated `calls/{callId}` Read/Write & Chat Access
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Database Access Control |
| Impact | Critical |
| Affected File | `firestore.rules:235` & `firestore.rules:364` |
| Test Scenario | Non-participant authenticated or unauthenticated user attempts to read, create, or overwrite `calls/{callId}`, `calls/{callId}/callerCandidates/{candId}`, or `conversations/{conversationId}/messages/{messageId}`. |

#### How It Was Fixed
Removed unrestricted `allow read, write: if true` rules on calls and candidates, and tightened chats, conversations, messages, and typing status to `participantIds` members.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request targets `/calls/{callId}` or `/conversations/{id}/messages/{msgId}` in Firestore rules. | Enters collection rule |
| 2 | `isCallParticipantData(resource.data)` (`firestore.rules:38`) and `isChatDocParticipant(...)` (`firestore.rules:24`) check `request.auth != null` and verify UID membership in `callerId`/`receiverId` or parent `participantIds`. | Non-participant evaluates to `false` |
| 3 | Firestore rules engine denies read/write before touching document data. | **Blocked by Security Rules** |

#### Conclusion
**Fix Verified** - Third parties can no longer eavesdrop on WebRTC signaling, inject ICE candidates, or tamper with private DM conversations.

---

### 3. Client-Supplied Battle Snapshot & Admin Key Isolation
#### Summary
| Field | Value |
|---|---|
| Issue Type | Untrusted Client Authority & Missing Key Guard |
| Impact | High |
| Affected File | `server/battleApiRoutes.ts:255` & `server/verificationCrypto.ts:15` |
| Test Scenario | Authenticated caller sends forged `battleSnapshot`/`scoresSnapshot` to `POST /api/battles/b123/finalize` when server Admin DB is unavailable, or attempts decryption when `VERIFICATION_RSA_PRIVATE_KEY` is unset. |

#### How It Was Fixed
Removed fallback acceptance of `req.body.battleSnapshot` / `req.body.scoresSnapshot` and removed the hardcoded fallback RSA private key.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/battles/b123/finalize` enters `registerBattleApiRoutes` with forged body snapshots. | Enters route handler |
| 2 | Handler invokes `getAdminDb()` and refuses request immediately when authoritative Firestore Admin access is absent rather than reading client-supplied battle/score data. | Returns `503 Service Unavailable` |
| 3 | `decryptVerificationEnvelope` checks `process.env.VERIFICATION_RSA_PRIVATE_KEY` (`server/verificationCrypto.ts:16`). | **Fails Closed with Configuration Error** |

#### Conclusion
**Fix Verified** - Clients cannot forge battle outcomes or trigger decryption against a publicly known source-code private key.

---

### 4. SSRF, Unsafe Data URI, and Disallowed CORS Origin Blocking
#### Summary
| Field | Value |
|---|---|
| Issue Type | Server-Side Request Forgery & Permissive CORS |
| Impact | High |
| Affected File | `server/securityUtils.ts:321` & `server.ts:1120` |
| Test Scenario | Attacker sends `OPTIONS` preflight with `Origin: https://evil-attacker.example`, or requests `GET /api/download-file?url=http://169.254.169.254/latest/meta-data/` or `data:image/svg+xml,...`. |

#### How It Was Fixed
Added strict allowlist CORS verification and enforced public HTTPS host validation plus active MIME blocking on the file download proxy.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Disallowed `Origin` reaches `applyStrictCors` (`server/securityUtils.ts:321`). | Origin not in allowlist; returns HTTP `403` without `Access-Control-Allow-Origin` |
| 2 | Internal/metadata URL or active SVG data URI reaches `/api/download-file` (`server.ts:1120`). | Rejected before network fetch / stream write |
| 3 | Final response returns `400`/`403`. | **Blocked Safely** |

#### Conclusion
**Fix Verified** - Cross-origin API abuse, internal metadata SSRF probes, and active SVG script downloads are denied.

---

### 5. Public Profile PII Segregation & Storage Participant Isolation
#### Summary
| Field | Value |
|---|---|
| Issue Type | Sensitive Data Exposure & Overbroad Storage ACL |
| Impact | High |
| Affected File | `firestore.rules:140`, `storage.rules:50`, `src/context/AppContext.tsx` |
| Test Scenario | Signed-in user attempts to store or modify `email`, `fcmTokens`, `voipToken`, or `lastIP` on public `users/{uid}`, or read/overwrite another conversation's `/chats/{chatId}` media in Storage. |

#### How It Was Fixed
Moved account email to `users/{uid}/private/account`, moved push tokens and IP/device stats to `users/{uid}/security/{tokens|stats}`, blocked client writes of those keys on root `/users/{uid}`, and enforced Firestore-backed chat/battle participant membership in `storage.rules`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Signed-in attacker sends a root `users/{uid}` update containing `email` or `fcmTokens`, or requests Storage `/chats/otherA_otherB/file.png`. | Enters rule evaluation |
| 2 | `hasNoRestrictedUserRootPiiOrTokenUpdate()` in `firestore.rules` rejects new or modified PII/token fields on public docs, and `isChatParticipant(chatId)` in `storage.rules` verifies UID membership across primary and default Firestore databases. | Evaluates to `false` |
| 3 | Firestore and Storage rules engines reject both operations before reading/writing data. | **Blocked by Security Rules** |

#### Conclusion
**Fix Verified** - User emails, push device tokens, login telemetry, and private chat media remain strictly scoped to authorized owners and participants.

---

### 6. Unrelated Push Notification Spam & Spoofed `backendUrl` Rejection
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Relationship Check & Origin Reflection |
| Impact | High |
| Affected File | `server/notificationsHandlers.ts:21`, `server/securityUtils.ts:537` |
| Test Scenario | Authenticated attacker calls `POST /api/notifications/send-push` targeting an unrelated user without shared chat/battle/session records, or supplies `backendUrl: "https://evil-phish.example"` in a chat push payload. |

#### How It Was Fixed
Implemented `verifyNonCallPushRelationship` to confirm shared conversation, battle, face-off, session, or admin authority before sending pushes, and `resolveSafeBackendUrl` to clamp `backendUrl` strictly to allowlisted HTTPS SwapSkill origins.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Unrelated caller invokes `POST /api/notifications/send-push` with target `recipientUserId` and spoofed `backendUrl`. | Enters push handler |
| 2 | `verifyNonCallPushRelationship` (`server/notificationsHandlers.ts:330`) checks conversation/battle/session membership for both UIDs. | Returns `{ allowed: false, statusCode: 403 }` |
| 3 | `resolveSafeBackendUrl` discards non-allowlisted `backendUrl` values in favor of trusted HTTPS host origins. | **Blocked with HTTP 403 / Safe Origin Applied** |

#### Conclusion
**Fix Verified** - Cross-user push spamming and untrusted `backendUrl` reflection into mobile notification payloads are prevented.

---

### 7. Query-String Token Rejection & Battle Vote-Sync Tampering
#### Summary
| Field | Value |
|---|---|
| Issue Type | Token Leakage Transport & Missing Vote Backing |
| Impact | High |
| Affected File | `server/securityUtils.ts:217`, `server/battleApiRoutes.ts:298` |
| Test Scenario | Caller supplies Firebase ID token via `?idToken=` URL query parameter, or sends fabricated vote counts to `POST /api/battles/:id/vote-sync` when Admin DB is unavailable or without voting/participant rights. |

#### How It Was Fixed
Removed `req.query.idToken` support from `extractBearerOrBodyToken` and updated `/api/battles/:id/vote-sync` to fail closed without `adminDb`, verify voter/participant/judge authorization, and broadcast database-backed totals.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request arrives with `?idToken=...` query param only or forged vote counts against `/api/battles/b123/vote-sync`. | Enters auth extractor / battle route |
| 2 | `extractBearerOrBodyToken` returns empty string for query-only tokens; `/vote-sync` rejects missing `adminDb` (`503`) or missing vote/participant backing (`403`). | Rejected deterministically |
| 3 | Protected handlers deny request before returning data or broadcasting room state. | **Blocked Safely** |

#### Conclusion
**Fix Verified** - Tokens cannot leak via URL logs/Referrers and battle vote broadcasts reflect authoritative server records only.

---

### 8. Storage Chat/User Isolation & Battle Counter / Profile Tamper Resistance
#### Summary
| Field | Value |
|---|---|
| Issue Type | Pattern-Based Authorization Bypass & Counter/XP Escalation |
| Impact | High |
| Affected File | `storage.rules:30`, `firestore.rules:426`, `firestore.rules:820`, `firestore.rules:1264` |
| Test Scenario | Attacker crafts `/chats/{attacker_victim}/file.jpg` without a Firestore chat doc, reads `/users/{victim}/private/id.pdf`, spams `viewerCount` / `applauseCount` without `battleViewers` or cooldown, or increments `battleProfiles` / `faceOffProfiles` XP directly. |

#### How It Was Fixed
Removed canonical ID regex shortcuts from `storage.rules`, `typingStatus`, and `conversationMembers`; locked `/users/{userId}/` default and private reads to owner-only; bound `viewerCount` to `battleViewers` transitions and `applauseCount` to server-clock `battleApplause` cooldowns; and bound `battleProfiles` and `faceOffProfiles` XP updates to atomic settlement ledgers.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Unauthorized read/write hits Storage `/chats/{uid1_uid2}/...` or `/users/{victim}/secret.pdf`. | `isChatParticipant` checks Firestore `participantIds`; `/users/{userId}/{allPaths=**}` evaluates `isOwner(userId)`. | **Denied** |
| 2 | Attacker calls `updateDoc` on `battles/{id}` to inflate `viewerCount` or `applauseCount`, or writes `battleProfiles/{uid}` / `faceOffProfiles/{uid}` XP directly. | Rules require matching `battleViewers`/`battleApplause` (`request.time`) transitions and atomic `battleResults`+`battleRewards` / `xpLedger` creation. | **Denied** |

#### Conclusion
**Fix Verified** - All canonical ID shortcuts, broad user storage reads, counter spoofing, and profile XP self-escalation paths are closed while keeping legitimate messaging, battles, and profile flows intact.

