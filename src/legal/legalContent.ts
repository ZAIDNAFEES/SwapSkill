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

export const PLACEHOLDER_NOTICES = {
  legalEntity: "[Legal Entity Name — Placeholder]",
  registeredAddress: "[Registered Office Address — Placeholder]",
  grievanceOfficerName: "[Grievance Officer Name — Placeholder]",
  grievanceOfficerEmail: "[grievance-officer@placeholder.swapskill]",
  privacyEmail: "[privacy@placeholder.swapskill]",
  legalEmail: "[legal@placeholder.swapskill]",
  ipEmail: "[dmca-ip@placeholder.swapskill]",
  existingSupportEmail: "swapskillceo@gmail.com",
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
      title: "Codebase-Grounded Scope",
      body: "SwapSkill is a peer-to-peer skill-bartering platform. SwapSkill does not process paid subscriptions, card payments, or third-party ad-network profiling.",
    },
    sections: [
      {
        id: "who-operates-swapskill",
        number: "01",
        heading: "Platform Operator & Contact Details",
        paragraphs: [
          `SwapSkill is operated by ${PLACEHOLDER_NOTICES.legalEntity}, with registered office at ${PLACEHOLDER_NOTICES.registeredAddress}.`,
          `For general in-app help, SwapSkill currently lists ${PLACEHOLDER_NOTICES.existingSupportEmail} in Settings > Help & FAQs. Formal Data Protection, Grievance Officer, and Legal entity identifiers are shown as placeholders below until finalized corporate details are published:`,
        ],
        bullets: [
          { label: "Data Fiduciary / Operator", text: PLACEHOLDER_NOTICES.legalEntity },
          { label: "Registered Address", text: PLACEHOLDER_NOTICES.registeredAddress },
          { label: "Dedicated Privacy Contact", text: PLACEHOLDER_NOTICES.privacyEmail },
          { label: "Grievance Officer", text: `${PLACEHOLDER_NOTICES.grievanceOfficerName} (${PLACEHOLDER_NOTICES.grievanceOfficerEmail})` },
          { label: "Existing General Support", text: PLACEHOLDER_NOTICES.existingSupportEmail },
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
              "Account & Authentication",
              "Email address, password hash (handled by Firebase Auth), Google Sign-In profile identifiers, verification state, Firebase UID.",
              "Firebase Authentication & Google Sign-In",
            ],
            [
              "Member Profiles & Discovery",
              "Display name, username, bio, skills offered to teach and learn, avatar & cover photos, optional Stealth Mode (isStealthMode) and Online Status (isOnlineVisible) preferences, credit/XP balances, verification badge status.",
              "Cloud Firestore & Cloudinary",
            ],
            [
              "Identity & Skill Verification (Get Verified)",
              "Voluntary verification dossier submitted by users seeking a verified badge (identity/skill proof and metadata), client-side encrypted before storage for manual admin review.",
              "Cloud Firestore & Cloudinary (encrypted dossier + media)",
            ],
            [
              "Chats & Message Requests",
              "Direct message text, timestamps, read/unread state, message request status, chat media uploads, shared Face-Off post previews, wallpaper preferences, mute/block/report records.",
              "Cloud Firestore, Cloudinary & browser IndexedDB cache",
            ],
            [
              "Scheduled Sessions & 30-Day Trash",
              "Session title/skill, participant IDs, date/time, duration, status, reminder triggers, and soft-deleted sessions stored for 30 days in Recently Deleted before automatic purge.",
              "Cloud Firestore (with 30-day auto-cleanup)",
            ],
            [
              "Audio & Video Calls (WebRTC)",
              "User-initiated camera & microphone media streams transmitted peer-to-peer; call signaling state, call history log in chat, and IP/ICE candidates needed for NAT traversal via STUN/TURN relays.",
              "WebRTC peer-to-peer, Firestore signaling, Realtime Database / WebSocket relay & TURN/STUN (/api/webrtc/ice-servers)",
            ],
            [
              "Skill Face-Offs",
              "Challenge prompts, competition entries, image/video media uploads, likes, comments, saves, community votes, chat shares, and XP/leaderboard stats.",
              "Cloud Firestore & Cloudinary",
            ],
            [
              "Push & Local Notifications",
              "Device push tokens, notification delivery preferences, incoming call alerts, message & session reminders.",
              "Firebase Cloud Messaging (FCM), Apple PushKit / APNs, local browser/device notifications",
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
          "SwapSkill requests Camera and Microphone permissions strictly when you initiate, answer, or test a real-time audio or video session via WebRTC, or upload media to a profile, chat, or Face-Off.",
          "Live call media travels directly peer-to-peer between participants using WebRTC DTLS-SRTP transport encryption (or relayed via configured STUN/TURN servers when firewalls prevent direct peer connections). SwapSkill does not record or store live 1-to-1 audio/video streams on its servers. Note that optional group battle media relay (SFU) is disabled by default unless explicitly enabled by deployment configuration.",
        ],
      },
      {
        id: "how-we-use-data",
        number: "04",
        heading: "Purposes of Processing",
        bullets: [
          { label: "Authentication & Security", text: "Creating and verifying accounts via native Firebase email links or Google Sign-In, enforcing email verification before protected access, and recording login security events." },
          { label: "Skill Matching & Barter Exchange", text: "Displaying public profiles (unless Stealth Mode is enabled), enabling Search/Explore discovery, managing barter credits, and scheduling sessions." },
          { label: "Communication & Sessions", text: "Delivering direct chats, message requests, WebRTC calls, incoming call ringing, and 10-minute session reminders." },
          { label: "Community Integrity", text: "Processing user blocks, abuse reports, verification applications, and Skill Face-Off voting/fair-play enforcement." },
          { label: "Abuse Prevention", text: "Running Firebase App Check (reCAPTCHA v3 / Enterprise when configured on web) to protect backend endpoints from automated abuse." },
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
          { label: "Google Firebase (Auth, Firestore, Realtime Database, FCM, App Check)", text: "Handles authentication, primary document persistence, real-time presence/signaling, push notifications, and optional bot protection." },
          { label: "Google Sign-In", text: "Authenticates users who choose Google OAuth (web popup or native Capacitor Social Login on Android/iOS)." },
          { label: "Apple APNs / PushKit (iOS)", text: "Delivers background call and message notifications on iOS devices." },
          { label: "Cloudinary", text: "Stores and delivers uploaded profile avatars/covers, chat images, verification attachments, and Face-Off images/videos." },
          { label: "TURN / STUN Relay Providers", text: "Assists WebRTC ICE connection setup across restrictive networks via /api/webrtc/ice-servers." },
          { label: "IP Geolocation Services (ipwho.is / freeipapi.com)", text: "Provides approximate city/region/country and ISP context for sign-in security tracking." },
        ],
      },
      {
        id: "security-and-retention",
        number: "06",
        heading: "Security Measures & Data Retention",
        paragraphs: [
          "SwapSkill protects account data using Firebase Authentication tokens, HTTPS/TLS encryption in transit, Firestore Security Rules restricting collection access, client-side encryption for Get Verified verification dossiers, and mandatory reauthentication before sensitive password, email, or account-deletion actions.",
          "Data is retained while your account remains active. Soft-deleted scheduled sessions are kept in Recently Deleted for 30 days before automatic purge (unless restored or permanently deleted earlier). Browser localStorage caches can be cleared from your browser or are wiped on full account deletion.",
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
          { label: "Erasure & Account Deletion", text: "Permanently delete your account in Settings > Account & Privacy > Danger Zone > Delete Account Permanently, or submit a manual erasure request under our Account & Data Deletion Policy (/data-deletion)." },
          { label: "Consent Withdrawal & Toggles", text: "Disable push notifications, sound alerts, online status visibility, or Stealth Mode at any time in Settings." },
          { label: "Grievance Redressal & Nomination", text: "Raise privacy complaints, correction requests, or Data Principal grievance / nominee inquiries via our Legal Support page (/legal)." },
        ],
        callout: {
          tone: "placeholder",
          title: "Statutory Compliance Notice",
          body: "This policy outlines practices aligned with applicable Indian legal principles, including the DPDP Act, 2023 framework, without making any unsupported formal certification claim. Statutory entity, Grievance Officer, and dedicated privacy inbox fields remain placeholders until corporate registration details are published.",
        },
      },
    ],
  },

  terms: {
    id: "terms",
    category: "Platform Agreement",
    title: "Terms of Service",
    subtitle:
      "These Terms of Service govern your access to and use of the SwapSkill web and mobile applications, including member profiles, chats, live knowledge swaps, schedules, and Skill Face-Offs.",
    effectiveLabel: "Updated 2026",
    jurisdictionNote: "Governed by applicable laws of India ([Jurisdiction City — Placeholder])",
    sections: [
      {
        id: "acceptance-of-terms",
        number: "01",
        heading: "Acceptance & Nature of SwapSkill",
        paragraphs: [
          `By creating an account or using SwapSkill (operated by ${PLACEHOLDER_NOTICES.legalEntity}), you agree to these Terms of Service and our Community Guidelines (/community-guidelines).`,
          "SwapSkill is strictly a peer-to-peer skill-bartering network. Members earn and spend non-monetary barter credits by teaching and learning skills with peers. SwapSkill does not facilitate financial payments, paid tutoring marketplaces, escrow, or monetary refunds.",
        ],
      },
      {
        id: "eligibility-and-accounts",
        number: "02",
        heading: "Eligibility, Verification & Account Security",
        bullets: [
          { label: "Accurate Information", text: "You must provide accurate registration details and keep your email verified through Firebase Authentication or Google Sign-In." },
          { label: "Account Access", text: "Unverified email/password accounts are restricted from core platform features until email ownership is confirmed." },
          { label: "Get Verified Badge", text: "Submitting a Get Verified application undergoes manual platform review. Submission does not guarantee approval, and verified badges may be revoked for policy violations or misrepresentation." },
          { label: "Credential Security", text: "You are responsible for all activity occurring under your account and must notify us promptly of unauthorized access." },
        ],
      },
      {
        id: "acceptable-use-and-faceoffs",
        number: "03",
        heading: "Acceptable Use, Sessions & Skill Face-Offs",
        bullets: [
          { label: "Respectful Conduct", text: "All chats, scheduled sessions, and live WebRTC calls must comply with our Community Guidelines (/community-guidelines) and Safety Guidelines (/safety)." },
          { label: "Prohibited Activities", text: "You may not harass members, spam unsolicited commercial ads, scrape profiles, manipulate Face-Off votes, bypass App Check or security controls, or upload unlawful or infringing content." },
          { label: "Skill Face-Offs", text: "Face-Off challenges, community votes, likes, comments, and XP scores must reflect genuine participation. Automated voting or stolen media entries are prohibited." },
          { label: "Feature Availability", text: "Certain experimental modules (such as Skill Battle group features controlled by deployment flags) may be unavailable or adjusted without notice." },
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
        heading: "Suspension, Blocking & Account Termination",
        paragraphs: [
          "Members may block other users or delete their own accounts at any time through Settings. SwapSkill reserves the right to restrict, suspend, or remove content or accounts that violate these Terms, infringe intellectual property, threaten user safety, or abuse platform resources.",
        ],
      },
      {
        id: "liability-and-governing-law",
        number: "06",
        heading: "Limitation of Liability & Governing Law",
        paragraphs: [
          "SwapSkill is provided on an 'as is' and 'as available' basis without warranties of uninterrupted availability or specific learning outcomes. To the fullest extent permitted by applicable law, the platform operator is not liable for indirect, incidental, or consequential damages arising from peer interactions or technical interruptions.",
          "These Terms are intended to be interpreted under the applicable laws of India, including the Information Technology Act, 2000 and rules framed thereunder, subject to courts at [Competent Court Location — Placeholder].",
        ],
        callout: {
          tone: "placeholder",
          title: "Corporate & Jurisdiction Placeholders",
          body: `Legal entity name (${PLACEHOLDER_NOTICES.legalEntity}), registered office (${PLACEHOLDER_NOTICES.registeredAddress}), and formal legal inbox (${PLACEHOLDER_NOTICES.legalEmail}) are placeholders until official entity details are finalized.`,
        },
      },
    ],
  },

  "community-guidelines": {
    id: "community-guidelines",
    category: "Community Standards",
    title: "Community Guidelines",
    subtitle:
      "SwapSkill thrives on mutual respect, honest skill sharing, and fair competition. These guidelines apply to every profile, chat message, session, and Skill Face-Off post.",
    effectiveLabel: "Updated 2026",
    jurisdictionNote: "Applies to all SwapSkill members",
    sections: [
      {
        id: "core-values",
        number: "01",
        heading: "Mutual Respect & Honest Skill Representation",
        bullets: [
          { label: "Represent Skills Honestly", text: "List only skills you genuinely practice or teach, and set realistic expectations during session scheduling." },
          { label: "Constructive Feedback", text: "Keep critiques in sessions and Face-Off comments supportive, relevant to the craft, and free from personal attacks." },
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
          "Skill Face-Offs highlight real creative and technical work through 1v1 comparisons and community voting. To keep competitions fair:",
        ],
        bullets: [
          { label: "Original Entries Only", text: "Upload only images, videos, or work you created or have permission to enter. Do not submit watermarked stock or another creator's project as your own." },
          { label: "No Vote Manipulation", text: "Creating duplicate accounts, automated bots, or coordinated vote-trading rings to inflate XP or rankings is prohibited." },
          { label: "Relevant Challenges", text: "Keep challenge titles, descriptions, and comments aligned with the stated skill category." },
        ],
      },
      {
        id: "reporting-and-enforcement",
        number: "04",
        heading: "Blocking, Reporting & Moderation Actions",
        paragraphs: [
          "You can immediately block any member from their profile or chat screen, preventing them from messaging you, viewing your schedule availability, or searching your profile. You can also submit confidential abuse reports via the in-app Report workflow or through Legal Support (/legal).",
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
              "Onboarding completion (swap_onboarding_finished), cached profiles/feeds/sessions/notifications (swap_cache_*), theme & sound preferences, muted chats, notification prompt cooldowns, push status, and cached IP geo lookup (swapskill_geo_cache, 1-hour TTL).",
              "Functional / Performance Cache",
            ],
            [
              "sessionStorage",
              "Per-session login telemetry deduplication (swap_tracked_session_<uid>) and legal return path tracking (swapskill_legal_return_path).",
              "Strictly Necessary / Session Security",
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
          { label: "Account Deletion", text: "Using Delete Account Permanently automatically wipes SwapSkill localStorage keys on that device in addition to deleting server records." },
        ],
      },
    ],
  },

  "data-deletion": {
    id: "data-deletion",
    category: "Erasure & Account Closure",
    title: "Account & Data Deletion Policy",
    subtitle:
      "You are in control of your account and personal records. Follow this policy to permanently delete your SwapSkill account in-app or understand how deleted sessions and residual data are handled.",
    effectiveLabel: "Updated 2026",
    jurisdictionNote: "Aligned with Google Play Data Deletion expectations & DPDP Erasure",
    sections: [
      {
        id: "self-serve-deletion-steps",
        number: "01",
        heading: "How to Delete Your Account In-App (Self-Serve)",
        paragraphs: [
          "Any signed-in user can initiate immediate account deletion directly inside SwapSkill:",
        ],
        bullets: [
          { label: "Step 1", text: "Open Settings (accessible from your Profile screen)." },
          { label: "Step 2", text: "Tap Account & Privacy." },
          { label: "Step 3", text: "Scroll to Danger Zone and tap Delete Account Permanently." },
          { label: "Step 4", text: "Type DELETE to confirm. If your session is older, Firebase requires you to sign in again recently before finalizing deletion." },
        ],
      },
      {
        id: "what-gets-deleted-immediately",
        number: "02",
        heading: "What Is Deleted Immediately on Confirmation",
        paragraphs: [
          "Upon confirmation, SwapSkill executes a deep account deletion workflow that removes:",
        ],
        bullets: [
          { label: "Profile & Presence", text: "Your primary Firestore profile document (users/{uid}) and online presence document (userPresence/{uid})." },
          { label: "Notifications & Block Lists", text: "Your user notifications and your blocked-users subcollection." },
          { label: "Sessions & Chats", text: "Scheduled sessions where you appear as teacher or learner, and conversations where you are listed as a participant." },
          { label: "Firebase Auth Credential", text: "Your Firebase Authentication user record is deleted via Firebase deleteUser(), revoking sign-in access for that UID." },
          { label: "Local Browser Caches", text: "Cached localStorage keys on your current device are cleared." },
        ],
      },
      {
        id: "session-trash-30-day-retention",
        number: "03",
        heading: "30-Day Trash Retention for Deleted Sessions",
        paragraphs: [
          "When you delete an individual scheduled session (without deleting your whole account), it is moved to Settings > Recently Deleted for 30 days so you can restore accidental deletions. After 30 days, expired trash items are automatically purged — or you can delete them immediately using the permanent delete action in Recently Deleted.",
        ],
      },
      {
        id: "exceptions-and-manual-erasure",
        number: "04",
        heading: "Residual Copies, Shared Records & Manual Erasure Requests",
        paragraphs: [
          "In certain cases, full erasure cannot occur instantaneously across every distributed system without an explicit follow-up request:",
        ],
        bullets: [
          { label: "Public Face-Off Media & Votes", text: "Public Face-Off challenge submissions, comments, and Cloudinary-hosted media assets may require manual removal if uploaded outside direct profile deletion." },
          { label: "Partner Copies & Security Logs", text: "Messages already received by another participant or security audit records needed to investigate abuse or enforce platform bans may persist in limited form." },
          { label: "Cannot Sign In?", text: `If you no longer have access to your account to run self-serve deletion, email ${PLACEHOLDER_NOTICES.privacyEmail} (or ${PLACEHOLDER_NOTICES.existingSupportEmail} for current support triage) from your registered email or with your username and approximate sign-up date.` },
        ],
        callout: {
          tone: "placeholder",
          title: "Target Processing Notice",
          body: "Manual deletion verification & processing timelines are subject to identity confirmation. Dedicated privacy inbox ([privacy@placeholder.swapskill]) is marked as a placeholder until published.",
        },
      },
    ],
  },

  safety: {
    id: "safety",
    category: "Trust & Personal Protection",
    title: "Safety Guidelines",
    subtitle:
      "SwapSkill includes built-in visibility controls, blocking, and reporting tools so you can teach and learn confidently across text chats and live audio/video sessions.",
    effectiveLabel: "Updated 2026",
    jurisdictionNote: "Practical Peer-to-Peer Safety",
    sections: [
      {
        id: "privacy-and-visibility-controls",
        number: "01",
        heading: "Built-In Privacy & Visibility Controls",
        bullets: [
          { label: "Stealth Profile Mode", text: "Enable Stealth Mode in Settings > Account & Privacy to hide your profile from public discovery feeds and search results while keeping existing chats." },
          { label: "Online Status Visibility", text: "Turn off Online Status Indicator in Settings > Account & Privacy if you prefer not to broadcast live availability." },
          { label: "Message Requests", text: "Review incoming message requests from unfamiliar members before engaging in ongoing conversation." },
        ],
      },
      {
        id: "safe-audio-video-sessions",
        number: "02",
        heading: "Safe Live Audio & Video Calls",
        bullets: [
          { label: "Control Camera & Microphone", text: "SwapSkill only activates camera/mic for user-initiated calls. You can mute audio, disable video, or end any call immediately." },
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
          { label: "Instant Blocking", text: "Block any user from their profile or chat header. Blocked users cannot message you, request sessions, or find your profile. Manage your list in Settings > Blocked Users." },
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
          "You retain all ownership rights to original text, profile descriptions, images, chat attachments, and Skill Face-Off images or videos you submit on SwapSkill.",
          "To operate the service, you grant SwapSkill a non-exclusive, worldwide, royalty-free, revocable license strictly limited to hosting, formatting/compressing (including via Cloudinary), displaying to intended recipients or public Face-Off feeds, and backing up your content while it remains on SwapSkill.",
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
          `If you believe content hosted on SwapSkill infringes your copyright or trademark, send a written takedown notice to our designated IP contact (${PLACEHOLDER_NOTICES.ipEmail}; general interim routing via ${PLACEHOLDER_NOTICES.existingSupportEmail}) containing:`,
        ],
        bullets: [
          { label: "1. Rightsholder Details", text: "Your full legal name, organization (if applicable), email address, and authority to act on behalf of the IP owner." },
          { label: "2. Identification of Work", text: "A clear description (and URL or registration reference, if available) of the copyrighted or trademarked work claimed to be infringed." },
          { label: "3. Exact Location on SwapSkill", text: "The specific profile handle, Face-Off post ID/title, or chat/session reference where the disputed material appears." },
          { label: "4. Good-Faith Statement", text: "A statement that you have a good-faith belief the use is unauthorized and that the information provided is accurate." },
        ],
        callout: {
          tone: "placeholder",
          title: "Designated IP Contact Placeholder",
          body: `Designated copyright/IP agent inbox (${PLACEHOLDER_NOTICES.ipEmail}) and registered notice address (${PLACEHOLDER_NOTICES.registeredAddress}) are placeholders pending publication of formal corporate registration details.`,
        },
      },
    ],
  },

  legal: {
    id: "legal",
    category: "Legal Support & Grievance Desk",
    title: "Legal Support & Trust Center",
    subtitle:
      "Central directory for all SwapSkill legal policies, data control paths, statutory placeholder disclosures, and grievance escalation procedures.",
    effectiveLabel: "Updated 2026",
    jurisdictionNote: "India (DPDP Act & IT Rules Intermediary Framework)",
    overviewCallout: {
      tone: "placeholder",
      title: "Transparent Placeholder Disclosure",
      body: "Per our accuracy policy, corporate registration details, physical office address, Grievance Officer name, and role-specific legal inboxes below are marked as placeholders rather than fabricated. Existing in-app general support uses swapskillceo@gmail.com.",
    },
    sections: [
      {
        id: "entity-and-grievance-contacts",
        number: "01",
        heading: "Legal Entity & Grievance Officer Information",
        table: {
          headers: ["Role / Purpose", "Current Value / Placeholder", "Notes"],
          rows: [
            ["Platform Name", "SwapSkill", "Peer-to-peer skill exchange app"],
            ["General App Support (Verified in App)", PLACEHOLDER_NOTICES.existingSupportEmail, "Currently linked in Settings > Help & FAQs"],
            ["Legal Entity Name", PLACEHOLDER_NOTICES.legalEntity, "To be updated upon entity disclosure"],
            ["Registered Office Address", PLACEHOLDER_NOTICES.registeredAddress, "Physical corporate correspondence address"],
            ["Grievance Officer (IT Rules / DPDP)", `${PLACEHOLDER_NOTICES.grievanceOfficerName} · ${PLACEHOLDER_NOTICES.grievanceOfficerEmail}`, "Statutory grievance & complaint contact placeholder"],
            ["Privacy & Erasure Requests", PLACEHOLDER_NOTICES.privacyEmail, "Data access, correction & deletion requests"],
            ["Copyright & IP Notices", PLACEHOLDER_NOTICES.ipEmail, "Takedown & counter-notice filings"],
            ["General Legal Notices", PLACEHOLDER_NOTICES.legalEmail, "Formal legal & law enforcement correspondence"],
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
          { label: "Account & Data Deletion", text: "Follow our self-serve steps in Settings > Account & Privacy > Danger Zone, or review /data-deletion for assisted erasure." },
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
