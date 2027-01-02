import { LegalRouteId } from "./legalRoutes";

export interface LegalTableData {
  headers: string[];
  rows: string[][];
}

export interface LegalCallout {
  tone: "info" | "warning" | "placeholder";
  title: string;
  body: string;
}

export interface LegalSection {
  id: string;
  number: string;
  heading: string;
  paragraphs?: string[];
  bullets?: Array<{
    label?: string;
    text: string;
  }>;
  table?: LegalTableData;
  callout?: LegalCallout;
}

export interface LegalDocument {
  id: LegalRouteId;
  category: string;
  title: string;
  subtitle: string;
  effectiveLabel: string;
  jurisdictionNote: string;
  overviewCallout?: LegalCallout;
  sections: LegalSection[];
}

export const OPERATOR_DETAILS = {
  operatorName: "ZAID NAFEES SIDDIQUI",
  operatorDescription: "ZAID NAFEES SIDDIQUI (an individual), Prayagraj, Uttar Pradesh, India",
  location: "Prayagraj, Uttar Pradesh, India",
  grievanceOfficerName: "Zaid Nafees Siddiqui",
  contactEmail: "swapskillceo@gmail.com",
  courtCity: "Prayagraj",
} as const;

export const LEGAL_DOCUMENTS: Record<LegalRouteId, LegalDocument> = {
  privacy: {
    id: "privacy",
    category: "Privacy & Data Protection",
    title: "Privacy Policy",
    subtitle:
      "This Privacy Policy explains what personal data SwapSkill collects, why it is processed, which third-party infrastructure providers operate behind the app, and how you can exercise control over your information.",
    effectiveLabel: "Updated 2026",
    jurisdictionNote: "India (DPDP Act, 2023 framework) & Global Users",
    overviewCallout: {
      tone: "info",
      title: "Codebase-Grounded Scope & 18+ Eligibility",
      body: "SwapSkill is a peer-to-peer skill-bartering platform strictly for adults aged 18 and older. SwapSkill does not process paid subscriptions, card payments, or third-party ad-network profiling.",
    },
    sections: [
      {
        id: "who-operates-swapskill",
        number: "01",
        heading: "Platform Operator & Contact Details",
        paragraphs: [
          `SwapSkill is operated by ${OPERATOR_DETAILS.operatorDescription}. SwapSkill is an independently operated platform (not a registered company).`,
          `For privacy, grievance redressal, data deletion, intellectual property, or general support inquiries, contact ${OPERATOR_DETAILS.contactEmail}:`,
        ],
        bullets: [
          { label: "Data Fiduciary / Individual Operator", text: OPERATOR_DETAILS.operatorDescription },
          { label: "Operating Location", text: OPERATOR_DETAILS.location },
          { label: "Grievance Officer", text: `${OPERATOR_DETAILS.grievanceOfficerName} (${OPERATOR_DETAILS.contactEmail})` },
          { label: "Privacy, Legal & Support Email", text: OPERATOR_DETAILS.contactEmail },
        ],
      },
      {
        id: "personal-data-we-collect",
        number: "02",
        heading: "Personal Data Processed by SwapSkill",
        paragraphs: [
          "SwapSkill processes only the data required to run user accounts, discovery, chats, live sessions, notifications, and Skill Face-Off participation:",
        ],
        table: {
          headers: ["Feature Area", "Data Collected", "Storage / Service"],
          rows: [
            [
              "Account, Authentication, Username & 18+ Eligibility",
              "Email address, unique @username, password credential (managed exclusively by Firebase Authentication, never stored in Firestore), Google Sign-In OAuth link (with mandatory password linking & unique username setup on the same UID), 18+ age confirmation status and confirmation timestamp (ageConfirmed18Plus / ageConfirmedAt), verification state, and Firebase UID.",
              "Firebase Authentication, Cloud Firestore, Google Sign-In & /api/auth/resolve-username",
            ],
            [
              "Member Profiles & Discovery",
              "Display name, unique username, bio, skills offered to teach and learn, avatar & cover photos, optional Stealth Mode (stealthMode), Online Status visibility (isOnline), account status flags (such as deactivation state), credit/XP balances, and verification badge status.",
              "Cloud Firestore, Firebase Storage & Cloudinary",
            ],
            [
              "Identity & Skill Verification (Get Verified)",
              "Voluntary verification dossier submitted by users seeking a verified badge (identity/skill proof and metadata), client-side encrypted before storage for manual admin review.",
              "Cloud Firestore & Cloudinary (encrypted dossier + media)",
            ],
            [
              "Chats, Message Requests & Call Logs",
              "Direct message text, timestamps, read/unread state, mutual-follow vs Message Request routing status (pending, accepted, or deleted/rejected), chat media/voice uploads, WhatsApp-style persisted call history events (call type, direction, missed/accepted/declined/unanswered/ended status, duration), shared Face-Off previews, wallpaper preferences, and mute/block/report records.",
              "Cloud Firestore, Firebase Storage, Cloudinary & browser IndexedDB cache",
            ],
            [
              "Scheduled Sessions & 30-Day Trash",
              "Session title/skill, participant IDs, date/time, duration, status, reminder triggers, and soft-deleted sessions stored for 30 days in Recently Deleted before automatic purge.",
              "Cloud Firestore (with 30-day auto-cleanup)",
            ],
            [
              "Audio & Video Calls (WebRTC)",
              "User-initiated camera & microphone media streams transmitted peer-to-peer; call signaling state, call-access checks (blocking calls between unaccepted non-mutuals), and IP/ICE candidates needed for NAT traversal via STUN/TURN relays.",
              "WebRTC peer-to-peer, Firestore signaling, Realtime Database presence & STUN/TURN (/api/webrtc/ice-servers)",
            ],
            [
              "Skill Face-Offs & Reels Viewer",
              "Challenge prompts, competition entries (images, videos, text, or links), Reels feed interactions (likes, comments, comment replies, saves, community votes, chat shares), and XP/leaderboard stats.",
              "Cloud Firestore & Cloudinary",
            ],
            [
              "Real-Time & Push Notifications",
              "Device push tokens, notification delivery preferences, real-time in-app & push activity alerts (comment likes, post comments, comment replies, direct messages, incoming calls, and 10-minute session reminders).",
              "Cloud Firestore notifications, Firebase Cloud Messaging (FCM), Apple PushKit / APNs & browser notifications",
            ],
            [
              "Security & Login Telemetry",
              "Login timestamps, browser, OS, device category, screen resolution, timezone, language, and approximate IP geolocation (city, region, country, ISP) saved to loginLogs and security stats.",
              "Cloud Firestore (loginLogs) + ipwho.is / freeipapi.com lookup",
            ],
          ],
        },
      },
      {
        id: "camera-mic-permissions",
        number: "03",
        heading: "Camera, Microphone & Real-Time Calls",
        paragraphs: [
          "SwapSkill requests Camera and Microphone permissions strictly when you initiate, answer, or test a real-time audio or video session via WebRTC, or upload audio/video media to a profile, chat, or Face-Off.",
          "Live call media travels directly peer-to-peer between participants using WebRTC DTLS-SRTP transport encryption (or relayed via configured STUN/TURN servers when firewalls prevent direct peer connections). SwapSkill does not record or store live 1-to-1 audio/video streams on its servers. Every call attempt writes a structured call history event inside the existing conversation thread (audio/video type, direction, timestamp, outcome, and duration) synced across your signed-in devices.",
        ],
      },
      {
        id: "how-we-use-data",
        number: "04",
        heading: "Purposes of Processing",
        bullets: [
          { label: "Authentication & Security", text: "Creating and verifying accounts via native Firebase email links or Google Sign-In, linking Email/Password credentials to Google Sign-In accounts under the same UID, supporting email or username login, enforcing password reauthentication before sensitive actions, and recording login security events." },
          { label: "Skill Matching & Barter Exchange", text: "Displaying public profiles (unless Stealth Mode or Account Deactivation is active), enabling Search/Explore discovery, managing barter credits, and scheduling sessions." },
          { label: "Messaging, Requests & Calls", text: "Routing mutual followers directly to primary chats, routing first-time non-mutual contacts to Message Requests while blocking calls and call notifications until accepted, delivering WebRTC calls and in-chat call logs, and sending 10-minute session reminders." },
          { label: "Face-Offs & Activity Notifications", text: "Powering the vertical Skill Face-Off Reels viewer, votes, saves, comments, replies, likes, and real-time unread notification counters." },
          { label: "Community Integrity & Abuse Prevention", text: "Processing user blocks, rejected message requests, abuse reports, Get Verified applications, and optional Firebase App Check (reCAPTCHA) protection." },
        ],
      },
      {
        id: "third-party-services",
        number: "05",
        heading: "Third-Party Service Providers & Data Sharing",
        paragraphs: [
          "SwapSkill does not sell your personal data. Data is shared only with other members when you choose to interact (public profile fields, messages, sessions, or Face-Off entries) and with essential infrastructure providers:",
        ],
        bullets: [
          { label: "Google Firebase (Auth, Firestore, Realtime Database, Storage, FCM, App Check)", text: "Handles authentication and linked password credentials, primary document persistence, real-time presence/signaling, Firebase Storage media objects, push notifications, and optional bot protection." },
          { label: "Google Sign-In", text: "Authenticates users who choose Google OAuth (web popup or native Capacitor Social Login on Android/iOS), paired with SwapSkill password linking and unique username setup." },
          { label: "Vercel", text: "Hosts and serves the SwapSkill web application, static assets, and serverless API routes." },
          { label: "Apple APNs / PushKit (iOS)", text: "Delivers background call and message notifications on iOS devices." },
          { label: "Cloudinary", text: "Stores and delivers uploaded profile avatars/covers, chat images/voice media, verification attachments, and Face-Off images/videos." },
          { label: "TURN / STUN Relay Providers", text: "Assists WebRTC ICE connection setup across restrictive networks via /api/webrtc/ice-servers." },
          { label: "IP Geolocation Services (ipwho.is / freeipapi.com)", text: "Provides approximate city/region/country and ISP context for sign-in security tracking." },
          { label: "Sentry (Crash Monitoring — when configured)", text: "Receives sanitized JavaScript crash reports and stack traces from the web app and Android WebView only when VITE_SENTRY_DSN is set, with user identifiers, email addresses, chat messages, and authentication tokens stripped before transmission." },
        ],
      },
      {
        id: "security-and-retention",
        number: "06",
        heading: "Security Measures, Deactivation & Data Retention",
        paragraphs: [
          "SwapSkill protects account data using Firebase Authentication tokens, HTTPS/TLS encryption in transit, Firestore Security Rules restricting collection access and call/message request boundaries, client-side encryption for Get Verified verification dossiers, and mandatory password reauthentication before account deactivation or permanent deletion.",
          "If you deactivate your account, your profile is hidden from discovery and active participation is paused while your data is preserved for password-verified reactivation. If you permanently delete your account via the authenticated deletion service (/api/account/delete) or when your Firebase Authentication account is removed, SwapSkill erases your Firebase Authentication record, profile (users/{uid} and profiles/{uid}), presence, tokens, sessions, skills, uploaded Firebase Storage attachments, login security logs (loginLogs) tied to your UID, your campus ambassador/referral records and email references, and local browser caches. Shared chat threads remain open for the other participant showing 'Deleted User' and preserving their own messages, while messages and attachments you sent are scrubbed to 'Message deleted' and future messaging/calling to your deleted account is blocked. For active accounts, scheduled cleanup deletes login security logs (loginLogs) 180 days after sign-in, and deletes abuse reports (reports) 180 days after they are resolved; open/unresolved reports are never auto-deleted. A zero-PII deletedUsers tombstone (UID-only deleted flag and timestamp) and session reward ledger records (rewardLedger) are kept to prevent abuse and double rewards. Soft-deleted individual scheduled sessions are kept in Recently Deleted for 30 days before automatic purge (unless restored or permanently deleted earlier).",
        ],
        callout: {
          tone: "warning",
          title: "No Absolute Security Guarantee",
          body: "No internet service or cloud infrastructure can guarantee complete immunity from risk. You are responsible for safeguarding your login credentials and reviewing unfamiliar sign-ins.",
        },
      },
      {
        id: "india-dpdp-and-user-rights",
        number: "07",
        heading: "Your Rights & Indian DPDP Act Framework",
        paragraphs: [
          "SwapSkill is designed with user-level privacy controls and respects applicable Indian data protection principles, including the Digital Personal Data Protection Act, 2023 (DPDP Act) framework where applicable, alongside general global privacy rights:",
        ],
        bullets: [
          { label: "Access & Correction", text: "View and update your profile details, skills, email address, and visibility toggles (Stealth Mode, Online Status) directly in the app." },
          { label: "Deactivation & Erasure", text: "Temporarily deactivate or permanently delete your account in Settings > Account & Privacy > Danger Zone, or submit a manual erasure request under our Account & Data Deletion Policy (/data-deletion)." },
          { label: "Consent Withdrawal & Toggles", text: "Disable push notifications, sound alerts, online status visibility, or Stealth Mode at any time in Settings." },
          { label: "Grievance Redressal & Nomination", text: "Raise privacy complaints, correction requests, or Data Principal grievance / nominee inquiries via our Legal Support page (/legal)." },
        ],
        callout: {
          tone: "info",
          title: "Statutory Compliance Notice",
          body: `This policy outlines practices aligned with applicable Indian legal principles, including the DPDP Act, 2023 framework, without making any unsupported formal certification claim. Privacy and grievance inquiries can be directed to ${OPERATOR_DETAILS.grievanceOfficerName} at ${OPERATOR_DETAILS.contactEmail}.`,
        },
      },
    ],
  },

  terms: {
    id: "terms",
    category: "Platform Agreement",
    title: "Terms of Service",
    subtitle:
      "These Terms of Service govern your access to and use of the SwapSkill web and mobile applications, including member profiles, chats, message requests, live knowledge swaps, schedules, and Skill Face-Offs.",
    effectiveLabel: "Updated 2026",
    jurisdictionNote: `Governed by applicable laws of India (Courts at ${OPERATOR_DETAILS.courtCity})`,
    sections: [
      {
        id: "acceptance-of-terms",
        number: "01",
        heading: "Acceptance & Nature of SwapSkill",
        paragraphs: [
          `By creating an account or using SwapSkill (operated by ${OPERATOR_DETAILS.operatorDescription}), you agree to these Terms of Service and our Community Guidelines (/community-guidelines).`,
          "SwapSkill is strictly a peer-to-peer skill-bartering network. Members earn and spend non-monetary barter credits by teaching and learning skills with peers. SwapSkill does not facilitate financial payments, paid tutoring marketplaces, escrow, or monetary refunds.",
        ],
      },
      {
        id: "eligibility-and-accounts",
        number: "02",
        heading: "18+ Eligibility, Google Credential Linking & Account Security",
        bullets: [
          { label: "Minimum Age (18+ Only)", text: "SwapSkill is strictly for adults aged 18 and older. You must confirm that you are 18 or older when signing up with email or Google (and existing members must complete a one-time 18+ confirmation). The confirmation time is recorded on your account." },
          { label: "Unique Handle & Linked Password", text: "New accounts require a unique @username and a Firebase Authentication password. Users who sign in with Google must complete password setup (linking an Email/Password credential to the same UID) and select a unique username before accessing core features." },
          { label: "Email Verification", text: "Unverified email/password accounts are restricted from core platform features until email ownership is confirmed." },
          { label: "Get Verified Badge", text: "Submitting a Get Verified application undergoes manual platform review. Submission does not guarantee approval, and verified badges may be revoked for policy violations or misrepresentation." },
          { label: "Credential Security", text: "You are responsible for keeping your password confidential and for all activity occurring under your account. Sensitive actions (deactivation and permanent deletion) require fresh password reauthentication." },
        ],
      },
      {
        id: "acceptable-use-and-faceoffs",
        number: "03",
        heading: "Acceptable Use, Messaging Access & Skill Face-Offs",
        bullets: [
          { label: "Respectful Conduct", text: "All chats, scheduled sessions, and live WebRTC calls must comply with our Community Guidelines (/community-guidelines) and Safety Guidelines (/safety)." },
          { label: "Message Requests & Call Consent", text: "Only mutual followers or accepted conversation partners may message or call directly. Attempting to bypass Message Requests or deleted-request blocks to contact unwilling users is prohibited." },
          { label: "Prohibited Activities", text: "You may not harass members, spam unsolicited commercial ads, scrape profiles, manipulate Face-Off votes, bypass App Check or security rules, or upload unlawful or infringing content." },
          { label: "Skill Face-Offs", text: "Face-Off challenges, Reels viewer likes, comments, replies, saves, votes, and XP scores must reflect genuine participation. Automated voting or stolen media entries are prohibited." },
          { label: "Feature Availability", text: "Certain modules controlled by feature flags (such as optional group battle media modes) may be disabled, modified, or withdrawn without prior notice." },
        ],
      },
      {
        id: "peer-content-disclaimer",
        number: "04",
        heading: "No Professional Advice & Peer Disclaimers",
        paragraphs: [
          "Skills, instructions, feedback, and materials shared on SwapSkill come from independent community members, not from SwapSkill.",
          "SwapSkill does not verify the professional licensing or accuracy of peer-taught advice. Do not rely on peer sessions as a substitute for qualified medical, legal, financial, engineering, or safety-critical professional services.",
        ],
      },
      {
        id: "suspension-and-termination",
        number: "05",
        heading: "Deactivation, Suspension & Account Termination",
        paragraphs: [
          "Members may block other users, temporarily deactivate their account (preserving records while hiding their profile), or permanently delete their account at any time in Settings > Account & Privacy > Danger Zone (/data-deletion). SwapSkill reserves the right to restrict, suspend, or remove content or accounts that violate these Terms, infringe intellectual property, threaten user safety, or abuse platform resources.",
        ],
      },
      {
        id: "liability-and-governing-law",
        number: "06",
        heading: "Limitation of Liability & Governing Law",
        paragraphs: [
          "SwapSkill is provided on an 'as is' and 'as available' basis without warranties of uninterrupted availability or specific learning outcomes. To the fullest extent permitted by applicable law, the individual operator is not liable for indirect, incidental, or consequential damages arising from peer interactions or technical interruptions.",
          `These Terms are governed by the applicable laws of India, including the Information Technology Act, 2000 and rules framed thereunder, subject to the courts at ${OPERATOR_DETAILS.courtCity}, Uttar Pradesh, India.`,
        ],
      },
    ],
  },

  "community-guidelines": {
    id: "community-guidelines",
    category: "Community Standards",
    title: "Community Guidelines",
    subtitle:
      "SwapSkill thrives on mutual respect, honest skill sharing, and fair competition. These guidelines apply to every profile, chat message, message request, live session, and Skill Face-Off post or comment.",
    effectiveLabel: "Updated 2026",
    jurisdictionNote: "Applies to all SwapSkill members",
    sections: [
      {
        id: "core-values",
        number: "01",
        heading: "Mutual Respect & Honest Skill Representation",
        bullets: [
          { label: "Represent Skills Honestly", text: "List only skills you genuinely practice or teach, and set realistic expectations during session scheduling." },
          { label: "Constructive Feedback", text: "Keep critiques in sessions and Face-Off Reels comments or replies supportive, relevant to the craft, and free from personal attacks." },
          { label: "Respect Contact Boundaries", text: "If a member ignores or deletes your Message Request, do not use alternate accounts or external channels to force contact." },
          { label: "Respect Time Commitments", text: "Accept, reschedule, or cancel scheduled sessions promptly so peers can plan reliably." },
        ],
      },
      {
        id: "prohibited-behavior",
        number: "02",
        heading: "Strictly Prohibited Behavior",
        bullets: [
          { label: "Harassment, Hate Speech & Bullying", text: "Abusive language, threats, discrimination, stalking, unwanted sexual remarks, or persistent unwanted contact after being declined or blocked." },
          { label: "Non-Consensual Content & Nudity", text: "Explicit sexual content, non-consensual imagery, or inappropriate camera behavior during live audio/video sessions." },
          { label: "Scams, Spam & Commercial Solicitation", text: "Phishing links, unsolicited sales pitches, deceptive barter schemes, or trying to convert SwapSkill swaps into off-platform fraudulent payments." },
          { label: "Doxxing & Privacy Violations", text: "Sharing another member's private messages, session video/audio recordings, phone numbers, or personal details without consent." },
          { label: "Illegal or Harmful Content", text: "Content promoting violence, self-harm, fraud, malware, or unlawful activity under applicable law." },
        ],
      },
      {
        id: "face-off-fair-play",
        number: "03",
        heading: "Skill Face-Off Fair-Play Rules",
        paragraphs: [
          "Skill Face-Offs highlight real creative and technical work through 1v1 comparisons, Reels viewing, and community voting. To keep competitions fair:",
        ],
        bullets: [
          { label: "Original Entries Only", text: "Upload only images, videos, or work you created or have permission to enter. Do not submit watermarked stock or another creator's project as your own." },
          { label: "No Engagement or Vote Manipulation", text: "Creating duplicate accounts, automated bots, or coordinated vote/like rings to inflate XP or rankings is prohibited." },
          { label: "Relevant Challenges & Comments", text: "Keep challenge titles, descriptions, comments, and replies aligned with the stated skill category." },
        ],
      },
      {
        id: "reporting-and-enforcement",
        number: "04",
        heading: "Blocking, Reporting & Moderation Actions",
        paragraphs: [
          "You can delete unwanted Message Requests, or immediately block any member from their profile or chat screen to prevent them from messaging you, calling you, viewing your availability, or searching your profile. You can also submit confidential abuse reports via the in-app Report workflow or through Legal Support (/legal).",
          "Depending on severity and history, violations may result in content removal, temporary feature restrictions, verification badge revocation, or permanent account suspension.",
        ],
      },
    ],
  },

  cookies: {
    id: "cookies",
    category: "Browser & App Storage",
    title: "Cookie & Browser Storage Policy",
    subtitle:
      "SwapSkill does not use third-party advertising trackers. Instead, the web and mobile apps rely on essential browser storage and Firebase authentication tokens so login state, offline views, and preferences work reliably.",
    effectiveLabel: "Updated 2026",
    jurisdictionNote: "Web Browser & Capacitor App Storage",
    sections: [
      {
        id: "storage-technologies-used",
        number: "01",
        heading: "Cookies & Client-Side Storage Actually Used",
        paragraphs: [
          "An inspection of the SwapSkill codebase shows that SwapSkill uses essential browser storage APIs (localStorage, sessionStorage, IndexedDB, and Cache Storage) alongside Firebase/reCAPTCHA cookies or tokens when enabled:",
        ],
        table: {
          headers: ["Storage Type", "Actual Keys / Purpose in SwapSkill", "Category"],
          rows: [
            [
              "IndexedDB (Firebase & Firestore)",
              "Firebase Auth session persistence (firebaseLocalStorageDb), Firestore persistentLocalCache offline data, and swapskill_chat_cache_v1 local chat/media caching.",
              "Strictly Necessary / Functional",
            ],
            [
              "localStorage (App & UI Caches)",
              "Onboarding completion (swap_onboarding_finished), cached profiles/feeds/sessions/notifications (swap_cache_*), theme, sound & muted-chat preferences, VoIP/push sync state (voip_token_synced_*), optional user-entered Cloudinary override settings, and cached IP geo lookup (swapskill_geo_cache, 1-hour TTL).",
              "Functional / Performance Cache",
            ],
            [
              "sessionStorage",
              "Per-session login telemetry deduplication (swap_tracked_session_<uid>), Face-Off comment-like notification deduplication, and legal return path tracking (swapskill_legal_return_path).",
              "Strictly Necessary / Session & Deduplication",
            ],
            [
              "Service Worker Cache Storage",
              "App-shell & auth helper assets (e.g., swap-auth-cache-v1) managed by service worker for faster startup and notification click handling.",
              "Functional / Offline Readiness",
            ],
            [
              "Third-Party Auth & App Check Tokens",
              "Google Sign-In OAuth session state and Firebase App Check reCAPTCHA tokens (only when VITE_FIREBASE_APP_CHECK_SITE_KEY is configured).",
              "Security & Authentication",
            ],
          ],
        },
      },
      {
        id: "what-we-do-not-use",
        number: "02",
        heading: "No Behavioral Ad Tracking",
        paragraphs: [
          "SwapSkill does not embed third-party ad-tech pixels, retargeting cookies, or cross-site behavioral advertising brokers.",
        ],
      },
      {
        id: "managing-and-clearing-storage",
        number: "03",
        heading: "Managing or Clearing Stored Data",
        bullets: [
          { label: "Browser Controls", text: "You can inspect or clear cookies, localStorage, sessionStorage, IndexedDB, and Service Worker caches through your browser's Privacy & Site Data settings." },
          { label: "Impact of Clearing", text: "Clearing essential Firebase IndexedDB or Auth storage will sign you out and remove locally cached messages or theme/sound settings until you sign back in." },
          { label: "Account Deactivation & Deletion", text: "Deactivating clears cached user feeds on that device, and Delete Account Permanently clears SwapSkill localStorage data in addition to deleting server records." },
        ],
      },
    ],
  },

  "data-deletion": {
    id: "data-deletion",
    category: "Erasure & Account Closure",
    title: "Account & Data Deletion Policy",
    subtitle:
      "You control whether to pause or permanently close your SwapSkill account. SwapSkill offers both reversible Deactivation and irreversible Permanent Deletion protected by password reauthentication.",
    effectiveLabel: "Updated 2026",
    jurisdictionNote: "Aligned with Google Play Data Deletion expectations & DPDP Erasure",
    sections: [
      {
        id: "deactivate-vs-delete",
        number: "01",
        heading: "Deactivate Account vs. Delete Account Permanently",
        table: {
          headers: ["Option", "What Happens", "Reversibility & Requirement"],
          rows: [
            [
              "Deactivate Account",
              "Hides your profile from public discovery (stealthMode enabled, isDeactivated set), marks presence offline, detaches call/push presence, clears local feed caches, and signs you out while preserving your chats, sessions, and Face-Off history.",
              "Reversible by signing back in with your password. Requires password reauthentication first.",
            ],
            [
              "Delete Account Permanently",
              "Executes the authenticated server deletion service (/api/account/delete) to erase your authentication login, Firestore profile & subcollections, presence, uploaded Firebase Storage files & message attachments, and local caches, while keeping shared threads open for the other user with your identity replaced by 'Deleted User' and your messages replaced with 'Message deleted'.",
              "Permanent and irreversible. Requires fresh password reauthentication AND typing DELETE exactly.",
            ],
          ],
        },
      },
      {
        id: "self-serve-deletion-steps",
        number: "02",
        heading: "How to Deactivate or Permanently Delete Your Account In-App",
        paragraphs: [
          "Any signed-in user (including Google Sign-In users using their linked SwapSkill password credential) can run either action directly inside SwapSkill:",
        ],
        bullets: [
          { label: "Step 1", text: "Open Settings (accessible from your Profile screen)." },
          { label: "Step 2", text: "Tap Account & Privacy and scroll to Danger Zone." },
          { label: "Step 3", text: "Choose Deactivate Account or Delete Account Permanently." },
          { label: "Step 4", text: "Complete mandatory Firebase password reauthentication (Google Sign-In users enter their linked SwapSkill password credential)." },
          { label: "Step 5", text: "For Permanent Deletion, review the permanent removal warning, type DELETE in all caps, and confirm." },
        ],
      },
      {
        id: "what-gets-deleted-immediately",
        number: "03",
        heading: "What Permanent Deletion Removes & Anonymizes",
        paragraphs: [
          "Upon confirmation, /api/account/delete completes database and storage cleanup before deleting your login credentials:",
        ],
        bullets: [
          { label: "Profile, Presence & Subcollections", text: "Your primary Firestore profile (users/{uid}), legacy/companion profile records (profiles/{uid}), presence documents (userPresence/{uid} and Realtime Database /status/{uid}), and subcollections including notifications, blockedUsers, followers, following, savedProfiles, savedChallenges, availability, private, security, loginHistory, and device records." },
          { label: "Shared Conversations (Other Participant Preserved)", text: "Existing 1-to-1 threads stay intact for the other user with their own messages preserved, while your name, photo, email, phone, and username metadata are wiped and displayed as 'Deleted User'. Messages you sent are replaced with a 'Message deleted' placeholder and their media URLs and Firebase Storage files are deleted. Messaging and calling the deleted account are permanently blocked." },
          { label: "Sessions & Skills", text: "Your userSkills, bookings, scheduled sessions (as teacher, learner, creator, or participant), active call signaling rooms, conversation memberships, and read receipts are removed." },
          { label: "Firebase Storage Media", text: "Uploaded files under your user paths (profiles/{uid} and users/{uid}) as well as Firebase Storage attachments referenced in your chat messages are deleted." },
          { label: "Firebase Auth Credential", text: "Once Firestore and Storage cleanup succeeds, your Firebase Authentication tokens are revoked and your Auth user record is deleted via the Firebase Admin SDK." },
          { label: "Local Browser Caches", text: "Cached localStorage data on your current browser/device is cleared immediately." },
        ],
      },
      {
        id: "session-trash-30-day-retention",
        number: "04",
        heading: "30-Day Trash Retention for Individual Deleted Sessions",
        paragraphs: [
          "When you delete an individual scheduled session (without deleting your whole account), it is moved to Settings > Recently Deleted for 30 days so you can restore accidental deletions. After 30 days, expired trash items are automatically purged — or you can delete them immediately using the permanent delete action in Recently Deleted.",
        ],
      },
      {
        id: "exceptions-and-manual-erasure",
        number: "05",
        heading: "Retained Security/Abuse Records & Manual Erasure Requests",
        paragraphs: [
          "Certain limited records are retained after account deletion for platform safety, fraud prevention, and audit integrity:",
        ],
        bullets: [
          { label: "Login Security Logs (Deleted on Account Erasure / 180-Day Retention)", text: "Sign-in security logs (loginLogs) tied to your UID are deleted when your account is deleted (whether in-app or via Firebase Authentication deletion). For active accounts, they are retained for security auditing and suspicious-login detection, and are automatically deleted by scheduled cleanup 180 days after creation." },
          { label: "Abuse Reports (180 Days After Resolution)", text: "Submitted abuse reports (reports) remain retained while open or under review so moderators can investigate; open reports are never auto-deleted. Once a report is marked resolved, closed, or dismissed, scheduled cleanup automatically deletes it 180 days after its resolution timestamp." },
          { label: "Reward Deduplication & Deleted-Account Tombstone (Retained)", text: "Atomic session reward ledger entries (rewardLedger) and zero-PII tombstones (deletedUsers/{uid}, containing no personal details) are kept without timed deletion to prevent repeat reward farming and to keep messaging and calling permanently blocked for deleted accounts." },
          { label: "Cloudinary & Public Face-Off Media", text: "Public Face-Off challenge submissions, comments, and Cloudinary-hosted media assets may require manual removal if stored outside Firebase Storage." },
          { label: "Without App Access / Request by Email", text: `If you no longer have access to the SwapSkill app or cannot sign in to run self-serve deletion, you can request account and data deletion by emailing ${OPERATOR_DETAILS.contactEmail} from your registered email address (or with your SwapSkill username and approximate sign-up date).` },
        ],
        callout: {
          tone: "info",
          title: "Email Deletion Verification",
          body: `Manual deletion requests sent to ${OPERATOR_DETAILS.contactEmail} are verified against your account records before permanent erasure is carried out.`,
        },
      },
    ],
  },

  safety: {
    id: "safety",
    category: "Trust & Personal Protection",
    title: "Safety Guidelines",
    subtitle:
      "SwapSkill includes built-in Message Request filtering, call access gating, visibility controls, blocking, and reporting tools so you can teach and learn confidently.",
    effectiveLabel: "Updated 2026",
    jurisdictionNote: "Practical Peer-to-Peer Safety",
    sections: [
      {
        id: "privacy-and-visibility-controls",
        number: "01",
        heading: "Built-In Messaging Access, Call Gating & Visibility Controls",
        bullets: [
          { label: "Message Requests for Non-Mutuals", text: "Mutual followers message directly in Primary DMs. First-time messages from non-mutual followers are routed exclusively into your Message Requests folder." },
          { label: "Calls Blocked Until Accepted", text: "Audio/video calls, WebRTC signaling, and incoming call notifications are strictly blocked between non-mutuals until you explicitly accept the Message Request. Deleting a request rejects contact and blocks further outreach." },
          { label: "Stealth Profile Mode", text: "Enable Stealth Mode in Settings > Account & Privacy to hide your profile from public discovery feeds and search results while keeping existing chats." },
          { label: "Online Status Visibility", text: "Turn off Online Status Indicator in Settings > Account & Privacy if you prefer not to broadcast live availability." },
        ],
      },
      {
        id: "safe-audio-video-sessions",
        number: "02",
        heading: "Safe Live Audio & Video Calls",
        bullets: [
          { label: "Control Camera & Microphone", text: "SwapSkill only activates camera/mic for user-initiated calls. You can mute audio, disable video, or end any call immediately. Call attempts are transparently logged inside the conversation history." },
          { label: "Keep Sensitive Info Private", text: "Never display government IDs, financial details, home addresses, or private passwords on camera or via screen share." },
          { label: "Do Not Record Without Consent", text: "Capturing screenshots or external recordings of a peer's session without clear mutual permission violates our Community Guidelines." },
        ],
      },
      {
        id: "off-platform-and-financial-caution",
        number: "03",
        heading: "Keep Swaps On-Platform & Avoid Payment Scams",
        paragraphs: [
          "SwapSkill operates on free barter credits — no member should ever ask you for money, gift cards, bank transfers, OTP codes, or external payment links to teach a SwapSkill session.",
          "Be cautious before moving conversations to external messaging apps or agreeing to in-person meetings. SwapSkill cannot moderate or protect interactions conducted off-platform.",
        ],
      },
      {
        id: "blocking-reporting-minors",
        number: "04",
        heading: "Blocking, Reporting & Minor Safety",
        bullets: [
          { label: "Instant Blocking", text: "Block any user from their profile or chat header. Blocked users cannot message you, call you, request sessions, or find your profile. Manage your list in Settings > Blocked Users." },
          { label: "Confidential Reporting", text: "Use the in-app Report option on any profile, message, or Face-Off post, or escalate urgent safety concerns via Legal Support (/legal)." },
          { label: "Age & Minor Safety", text: "SwapSkill has zero tolerance for child sexual abuse or exploitation (CSAE/CSAM) or grooming behavior. Suspected violations result in immediate account termination and preservation/reporting as required by applicable law." },
        ],
      },
    ],
  },

  "intellectual-property": {
    id: "intellectual-property",
    category: "Content Ownership & IP",
    title: "Intellectual Property Policy",
    subtitle:
      "You keep ownership of the original portfolios, lesson notes, and Skill Face-Off submissions you create. This policy clarifies content licensing, fair use, and how copyright or trademark complaints are handled.",
    effectiveLabel: "Updated 2026",
    jurisdictionNote: "Indian Copyright Act & Intermediary Notice Framework",
    sections: [
      {
        id: "member-content-ownership",
        number: "01",
        heading: "Your Content Ownership & Platform License",
        paragraphs: [
          "You retain all ownership rights to original text, profile descriptions, images, chat attachments, and Skill Face-Off Reels images, videos, and comments you submit on SwapSkill.",
          "To operate the service, you grant SwapSkill a non-exclusive, worldwide, royalty-free, revocable license strictly limited to hosting, formatting/compressing (including via Cloudinary and Firebase Storage), displaying to intended recipients or public Face-Off feeds, and backing up your content while it remains on SwapSkill.",
        ],
      },
      {
        id: "prohibited-infringement",
        number: "02",
        heading: "Respecting Third-Party Intellectual Property",
        bullets: [
          { label: "No Pirated Courseware", text: "Do not upload paid third-party tutorials, copyrighted textbooks, licensed software keys, or restricted proprietary materials during swaps or in chats." },
          { label: "Original Face-Off Entries", text: "Only enter design, code, photography, video, or craft work into Skill Face-Offs if you own the rights or hold explicit authorization." },
          { label: "SwapSkill Brand Assets", text: "The SwapSkill name, Royal Sapphire logo, interface design, and original source code remain protected under applicable copyright and trademark laws." },
        ],
      },
      {
        id: "takedown-and-counter-notice",
        number: "03",
        heading: "Copyright / IP Takedown Procedure",
        paragraphs: [
          `If you believe content hosted on SwapSkill infringes your copyright or trademark, send a written takedown notice to ${OPERATOR_DETAILS.contactEmail} containing:`,
        ],
        bullets: [
          { label: "1. Rightsholder Details", text: "Your full legal name, organization (if applicable), email address, and authority to act on behalf of the IP owner." },
          { label: "2. Identification of Work", text: "A clear description (and URL or registration reference, if available) of the copyrighted or trademarked work claimed to be infringed." },
          { label: "3. Exact Location on SwapSkill", text: "The specific profile handle, Face-Off post ID/title, or chat/session reference where the disputed material appears." },
          { label: "4. Good-Faith Statement", text: "A statement that you have a good-faith belief the use is unauthorized and that the information provided is accurate." },
        ],
      },
    ],
  },

  legal: {
    id: "legal",
    category: "Legal Support & Grievance Desk",
    title: "Legal Support & Trust Center",
    subtitle:
      "Central directory for all SwapSkill legal policies, data control paths, operator contact details, and grievance escalation procedures.",
    effectiveLabel: "Updated 2026",
    jurisdictionNote: "India (DPDP Act & IT Rules Intermediary Framework)",
    sections: [
      {
        id: "entity-and-grievance-contacts",
        number: "01",
        heading: "Operator & Grievance Officer Information",
        table: {
          headers: ["Role / Purpose", "Details", "Notes"],
          rows: [
            ["Platform Name", "SwapSkill", "Peer-to-peer skill exchange app"],
            ["Operator", OPERATOR_DETAILS.operatorDescription, "Operated by an individual (no company entity)"],
            ["Location", OPERATOR_DETAILS.location, "Operating city & state"],
            ["Grievance Officer (IT Rules / DPDP)", `${OPERATOR_DETAILS.grievanceOfficerName} · ${OPERATOR_DETAILS.contactEmail}`, "Statutory grievance & complaint contact"],
            ["Privacy & Erasure Requests", OPERATOR_DETAILS.contactEmail, "Data access, correction & deletion requests"],
            ["Copyright & IP Notices", OPERATOR_DETAILS.contactEmail, "Takedown & counter-notice filings"],
            ["Support & Legal Notices", OPERATOR_DETAILS.contactEmail, "Support, safety & legal correspondence"],
          ],
        },
      },
      {
        id: "how-to-submit-a-grievance",
        number: "02",
        heading: "Submitting a Complaint, Safety Escalation, or Data Request",
        paragraphs: [
          "To help our team investigate quickly, please include the category of your request, your SwapSkill username or registered email, relevant profile/Face-Off/session references, and any supporting screenshots or timestamps.",
        ],
        bullets: [
          { label: "Urgent Abuse or Safety Violations", text: "Use the in-app Report & Block tools immediately inside Chats or Profiles, then email supporting details referencing the reported username." },
          { label: "Deactivation & Permanent Deletion", text: "Follow our self-serve steps in Settings > Account & Privacy > Danger Zone, or review /data-deletion for assisted erasure." },
          { label: "Privacy, Correction & Consent (DPDP)", text: "Submit Data Principal access, correction, erasure, or grievance requests referencing the Privacy Policy (/privacy)." },
          { label: "Intellectual Property / Takedown", text: "Follow the checklist in the Intellectual Property Policy (/intellectual-property)." },
        ],
      },
      {
        id: "indian-regulatory-framework",
        number: "03",
        heading: "Applicable Indian Legal Framework",
        paragraphs: [
          "SwapSkill structures its public policies and user controls with reference to applicable Indian statutes, including the Digital Personal Data Protection Act, 2023 (DPDP Act) framework for personal data notice, purpose limitation, erasure, and grievance redressal, as well as the Information Technology Act, 2000 and Intermediary Guidelines principles for user-generated content, reporting, and takedown workflows.",
          "SwapSkill makes no unverified certification claim and updates these pages transparently as corporate governance details and legal frameworks evolve.",
        ],
      },
    ],
  },
};
