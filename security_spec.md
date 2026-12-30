# Security Specification: Realtime Messaging System

## 1. Data Invariants
- **Conversation Integrity:** A conversation can only exist if its document ID contains a sorted, valid join pattern of exactly two active platform user IDs (e.g. `userId1_userId2`), and its `participantIds` list contains both members.
- **Message Confidentiality:** Messages inside `conversations/{conversationId}/messages` are strictly peer-to-peer. They can only be read or written by authenticated users who are verified participants of that specific conversation.
- **Presence Validation:** A user can only modify their own `userPresence/{userId}` document. Spoofing another user's online or offline state is mathematically impossible.
- **Typing Integrity:** Users can only declare their own typing status under `typingStatus/{conversationId}`.

## 2. The "Dirty Dozen" Threat Payloads (Verification Cases)
1. **Malicious Join Request:** Attacker attempts to create a conversation document where they are NOT in the `participantIds` list.
2. **Conversation Update Impersonation:** Attacker tries to modify `unreadCount` of another user to keep them from receiving updates.
3. **Foreign Message Injection:** Authenticated User A tries to insert a message into a conversation between User B and User C.
4. **Message Modification Spoofing:** Attacker attempts to update a message sent by someone else to change its text contents.
5. **Seen Receipt Tampering:** User B attempts to change the body text of User A's message under the guise of sending a "seen" read receipt.
6. **Presence Hijacking:** Attacker attempts to write or update a document in `userPresence/someOtherUserId` to mark them as online/offline.
7. **Typing Status Spoofing:** Attacker attempts to mark another member as typing inside a conversation.
8. **Malicious Notification Injector:** Attacker tries to inject notification objects directly into another user's profile with unvalidated, malicious payload fields.
9. **Relational Sync Orphan:** Attacker tries to write a message under a non-existent conversation or bypassing the `conversations` parent existence check.
10. **Denial of Wallet Payload:** Attacker attempts to send a message containing a 2MB string.
11. **Immortality Field Bypass:** Attacker attempts to modify the `createdAt` or `senderId` of an existing message.
12. **Unverified Account Access:** User with `email_verified == false` attempts to write messages to verified provider channels.

# Security Specification: Skill Battle Competitive System

## 3. Skill Battle Data Invariants
- **Single-Vote Enforcement:** `battleVotes/{voteId}` uses deterministic document ID `${battleId}_${auth.uid}` and allows `create` only once when `!exists(...)` and the target battle has `allowAudienceVoting == true` and `status in ['live', 'judging']`. Updates and deletes by users are forbidden.
- **Judge Evaluation Authority:** Only verified judges listed in `battles/{battleId}.judgeIds` (backed by active `battleJudges/{uid}`) or the verified admin can submit scores to `battleScores/{battleId}_${uid}`, and scores lock after submission.
- **Admin Governance:** Only verified platform admin (`zaidnafees8321@gmail.com` with `email_verified == true`) can approve/revoke judges (`battleJudges`), resolve reports (`battleReports`), suspend users (`battleSuspensions`), configure reward rules/categories (`battleSettings`), or override battle results.
- **Anti-Tamper Results & Rewards:** `battleResults/{battleId}` and `battleRewards/{battleId}_${uid}` are strictly create-once during battle finalization by authorized battle participants/judges/admin, immutable thereafter unless overridden by admin.

# Security Specification: Calls, Notifications, RTDB & Storage Hardening

## 4. Call Signaling & Push Notification Invariants
- **Call Participant Isolation:** `calls/{callId}` and candidate subcollections (`callerCandidates`, `calleeCandidates`, `receiverCandidates`) allow access strictly to signed-in `callerId` or `receiverId` participants with immutable call ownership, restricted update keysets, and bounded SDP/ICE payloads.
- **Verified Notifications & Push Relationships:** `users/{userId}/notifications/{notificationId}` rejects unauthenticated or spoofed `senderId`/`callerId` writes, and server-side `/api/notifications/send-push` enforces active call, shared conversation, shared battle/face-off, or shared session membership before dispatching FCM/VoIP alerts.
- **Strict Chat Isolation:** `chats/{chatId}`, `conversations/{conversationId}`, `/messages/*`, `conversationMembers`, `readReceipts`, and `typingStatus/{conversationId}` require verified Firestore `participantIds` membership (no canonical ID regex bypasses on `typingStatus` or `conversationMembers`) and distinct participant UIDs.
- **RTDB & Storage:** `database.rules.json` restricts `/status/$uid` writes strictly to `auth.uid === $uid`; `storage.rules` verifies Firestore `participantIds` membership across primary and default Firestore databases for `/chats/{chatId}` (no canonical chat ID regex bypass), restricts `/users/{userId}/` default and `/private/` reads strictly to owner-only while permitting explicit `/public/`, `/chats/{chatId}/`, `/battles/{battleId}/`, and `/verification/` scopes, enforces explicit `ownerId` metadata matching on shared deletes, and restricts MIME/size bounds (excluding SVG/HTML/JS).

## 5. Private PII Isolation, Token Hygiene, Competitive Counters & Staged App Check
- **Private Data Segregation:** Account `email`, FCM/VoIP device tokens (`pushToken`, `fcmTokens`, `voipToken`, `voipTokens`), and login IP/device telemetry (`lastIP`, `lastDevice`, `lastBrowser`, `lastLocation`, `loginCount`) are stored strictly in `users/{userId}/private/account` and `users/{userId}/security/tokens|stats`, blocked from new writes or mutations on public `/users/{userId}`.
- **Session & Battle Integrity:** `sessions/{sessionId}` and `bookings/{bookingId}` lock immutable participant fields and reserve `completionRewardsAwarded` writes exclusively for the server Admin SDK. On `battles/{battleId}`, participant/judge updates are strictly scoped by role and lifecycle state, `viewerCount` `+/- 1` updates are atomically bound to `battleViewers/{battleId}_{uid}` document creation/deletion, `applauseCount` `+1` updates require active `live`/`judging` status, viewer/participant status, and a server-clock 2-second rate gate backed by `battleApplause/{battleId}_{uid}`, `battleComments` enforces battle visibility/participation, and `battleProfiles`/`faceOffProfiles` XP/rank increments are bound to atomic `battleResults`/`battleRewards` and `xpLedger` transitions.
- **Token Transport & Staged App Check:** Backend endpoints reject query-string ID tokens (`?idToken=`), validate `backendUrl` against allowlisted HTTPS SwapSkill origins (`resolveSafeBackendUrl`), support token revocation via `POST /api/notifications/remove-token`, sanitize internal 500 errors, and wire staged Firebase App Check verification (`APP_CHECK_ENFORCEMENT=off|monitor|enforce`).
