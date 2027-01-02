export type LegalRouteId =
  | "privacy"
  | "terms"
  | "community-guidelines"
  | "cookies"
  | "data-deletion"
  | "safety"
  | "intellectual-property"
  | "legal";

export interface LegalRouteMeta {
  id: LegalRouteId;
  path: `/${LegalRouteId}`;
  shortTitle: string;
  title: string;
  pageTitle: string;
  description: string;
  category: string;
  lastUpdated: string;
  summary: string;
}

export const DEFAULT_APP_TITLE = "SwapSkill — Peer-to-Peer Skill Exchange";
export const DEFAULT_APP_DESCRIPTION =
  "SwapSkill is a peer-to-peer skill-bartering network where people teach, learn, schedule live sessions, and connect without financial barriers.";

export const LEGAL_ROUTES: readonly LegalRouteMeta[] = [
  {
    id: "legal",
    path: "/legal",
    shortTitle: "Legal Support",
    title: "Legal Support & Trust Center",
    pageTitle: "Legal Support & Trust Center — SwapSkill",
    description:
      "SwapSkill Legal & Trust Center overview, policy directory, third-party infrastructure summary, Indian DPDP & IT Rules grievance workflow, and operator contact details.",
    category: "Trust Center",
    lastUpdated: "2026",
    summary:
      "Central directory for SwapSkill policies, user rights, grievance escalation, and verified platform practices.",
  },
  {
    id: "privacy",
    path: "/privacy",
    shortTitle: "Privacy Policy",
    title: "Privacy Policy",
    pageTitle: "Privacy Policy — SwapSkill",
    description:
      "How SwapSkill collects, uses, stores, secures, and deletes personal data across Firebase Auth, Google Sign-In, Firestore, Firebase Storage, Cloudinary, WebRTC calls, and notifications.",
    category: "Privacy & Data",
    lastUpdated: "2026",
    summary:
      "Clear breakdown of personal data processed in SwapSkill, third-party processors, retention, security controls, and Data Principal rights.",
  },
  {
    id: "terms",
    path: "/terms",
    shortTitle: "Terms of Service",
    title: "Terms of Service",
    pageTitle: "Terms of Service — SwapSkill",
    description:
      "Terms governing access to and use of SwapSkill's peer-to-peer skill-bartering platform, schedules, live calls, Face-Offs, and account responsibilities.",
    category: "Agreements",
    lastUpdated: "2026",
    summary:
      "Rules and conditions for using SwapSkill's non-monetary peer-to-peer skill exchange network.",
  },
  {
    id: "community-guidelines",
    path: "/community-guidelines",
    shortTitle: "Community Guidelines",
    title: "Community Guidelines",
    pageTitle: "Community Guidelines — SwapSkill",
    description:
      "Community conduct expectations for SwapSkill profiles, direct chats, message requests, live swap sessions, and Skill Face-Off challenges.",
    category: "Community Standards",
    lastUpdated: "2026",
    summary:
      "Behavioral standards, fair-play rules for Face-Offs, prohibited conduct, and reporting workflows.",
  },
  {
    id: "cookies",
    path: "/cookies",
    shortTitle: "Cookie Policy",
    title: "Cookie & Browser Storage Policy",
    pageTitle: "Cookie & Browser Storage Policy — SwapSkill",
    description:
      "Accurate disclosure of cookies, localStorage, sessionStorage, IndexedDB, and Cache Storage used by SwapSkill and Firebase services.",
    category: "Browser Storage",
    lastUpdated: "2026",
    summary:
      "Exact browser storage technologies used for authentication, offline Firestore caching, theme/sound preferences, and security session deduplication.",
  },
  {
    id: "data-deletion",
    path: "/data-deletion",
    shortTitle: "Account & Data Deletion",
    title: "Account & Data Deletion Policy",
    pageTitle: "Account & Data Deletion Policy — SwapSkill",
    description:
      "Step-by-step guide to deactivating or permanently deleting your SwapSkill account, password reauthentication requirements, purged records, and retention exceptions.",
    category: "Data Control",
    lastUpdated: "2026",
    summary:
      "How reversible deactivation and permanent account deletion work inside SwapSkill, purged records, 30-day session trash rules, and manual erasure assistance.",
  },
  {
    id: "safety",
    path: "/safety",
    shortTitle: "Safety Guidelines",
    title: "Safety Guidelines",
    pageTitle: "Safety Guidelines — SwapSkill",
    description:
      "Practical safety guidance for Message Requests, call gating, peer-to-peer audio/video calls, stealth visibility mode, blocking, and reporting abuse on SwapSkill.",
    category: "User Safety",
    lastUpdated: "2026",
    summary:
      "Privacy toggles, message request & call controls, blocking, reporting tools, and guidance for safe peer-to-peer sessions.",
  },
  {
    id: "intellectual-property",
    path: "/intellectual-property",
    shortTitle: "Intellectual Property",
    title: "Intellectual Property Policy",
    pageTitle: "Intellectual Property Policy — SwapSkill",
    description:
      "Content ownership for member profiles, skill materials, and Skill Face-Off media, platform license terms, and copyright/IP takedown procedures.",
    category: "IP & Content",
    lastUpdated: "2026",
    summary:
      "Ownership of your uploaded projects, platform hosting license, prohibited infringement, and takedown notice instructions.",
  },
] as const;

const ROUTE_MAP = new Map<string, LegalRouteMeta>(
  LEGAL_ROUTES.map((route) => [route.path, route])
);

export function getLegalRouteMeta(routeId: LegalRouteId): LegalRouteMeta {
  return (
    LEGAL_ROUTES.find((r) => r.id === routeId) || LEGAL_ROUTES[0]
  );
}

export function normalizePathname(pathname: string): string {
  if (!pathname) return "/";
  const trimmed = pathname.trim().split("?")[0].split("#")[0].toLowerCase();
  if (trimmed.length > 1 && trimmed.endsWith("/")) {
    return trimmed.slice(0, -1);
  }
  return trimmed || "/";
}

export function resolveLegalRouteFromPath(pathname: string): LegalRouteId | null {
  const normalized = normalizePathname(pathname);
  const match = ROUTE_MAP.get(normalized);
  return match ? match.id : null;
}

const LEGAL_EVENT_NAME = "swapskill:legal-route-change";
const ENTRY_RETURN_STORAGE_KEY = "swapskill_legal_return_path";

export function navigateToLegalRoute(
  path: string,
  options?: { replace?: boolean; hash?: string }
): void {
  if (typeof window === "undefined") return;
  const currentNorm = normalizePathname(window.location.pathname);
  const isLeavingMainApp = !resolveLegalRouteFromPath(currentNorm);

  if (isLeavingMainApp) {
    try {
      const returnTarget = `${window.location.pathname}${window.location.search}` || "/";
      window.sessionStorage.setItem(ENTRY_RETURN_STORAGE_KEY, returnTarget);
    } catch {
      // INTENTIONAL: sessionStorage may be blocked in restricted browser contexts.
    }
  }

  const normalizedTarget = normalizePathname(path);
  const hashPart = options?.hash
    ? options.hash.startsWith("#")
      ? options.hash
      : `#${options.hash}`
    : "";
  const fullUrl = `${normalizedTarget}${hashPart}`;

  if (options?.replace) {
    window.history.replaceState({ swapLegalRoute: normalizedTarget }, "", fullUrl);
  } else if (`${currentNorm}${window.location.hash}` !== fullUrl) {
    window.history.pushState({ swapLegalRoute: normalizedTarget }, "", fullUrl);
  }

  window.dispatchEvent(
    new CustomEvent(LEGAL_EVENT_NAME, { detail: { path: normalizedTarget, hash: hashPart } })
  );
}

export function exitLegalCenterToApp(): void {
  if (typeof window === "undefined") return;
  let returnUrl = "/";
  try {
    const stored = window.sessionStorage.getItem(ENTRY_RETURN_STORAGE_KEY);
    if (stored && !resolveLegalRouteFromPath(stored)) {
      returnUrl = stored;
    }
    window.sessionStorage.removeItem(ENTRY_RETURN_STORAGE_KEY);
  } catch {
    // INTENTIONAL: Fallback to root URL if sessionStorage is unavailable.
  }

  window.history.pushState({}, "", returnUrl);
  window.dispatchEvent(new CustomEvent(LEGAL_EVENT_NAME, { detail: { path: returnUrl } }));
}

export function subscribeToLegalNavigation(listener: (route: LegalRouteId | null) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const notify = () => {
    listener(resolveLegalRouteFromPath(window.location.pathname));
  };
  window.addEventListener("popstate", notify);
  window.addEventListener(LEGAL_EVENT_NAME, notify);
  return () => {
    window.removeEventListener("popstate", notify);
    window.removeEventListener(LEGAL_EVENT_NAME, notify);
  };
}

function upsertMetaTag(attr: "name" | "property", key: string, content: string): void {
  if (typeof document === "undefined") return;
  let el = document.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
}

function upsertCanonicalLink(href: string): void {
  if (typeof document === "undefined") return;
  let el = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!el) {
    el = document.createElement("link");
    el.setAttribute("rel", "canonical");
    document.head.appendChild(el);
  }
  el.setAttribute("href", href);
}

function upsertStructuredData(payload: Record<string, unknown>): void {
  if (typeof document === "undefined") return;
  const id = "swapskill-structured-data";
  let script = document.getElementById(id) as HTMLScriptElement | null;
  if (!script) {
    script = document.createElement("script");
    script.id = id;
    script.type = "application/ld+json";
    document.head.appendChild(script);
  }
  script.textContent = JSON.stringify(payload);
}

export function applyLegalPageMetadata(routeId: LegalRouteId | null): void {
  if (typeof document === "undefined") return;
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  if (!routeId) {
    document.title = DEFAULT_APP_TITLE;
    upsertMetaTag("name", "description", DEFAULT_APP_DESCRIPTION);
    upsertMetaTag("property", "og:type", "website");
    upsertMetaTag("property", "og:site_name", "SwapSkill");
    upsertMetaTag("property", "og:title", DEFAULT_APP_TITLE);
    upsertMetaTag("property", "og:description", DEFAULT_APP_DESCRIPTION);
    upsertMetaTag("name", "twitter:card", "summary");
    upsertMetaTag("name", "twitter:title", DEFAULT_APP_TITLE);
    upsertMetaTag("name", "twitter:description", DEFAULT_APP_DESCRIPTION);
    if (origin) {
      upsertMetaTag("property", "og:url", `${origin}/`);
      upsertCanonicalLink(`${origin}/`);
    }
    upsertStructuredData({
      "@context": "https://schema.org",
      "@type": "WebApplication",
      name: "SwapSkill",
      description: DEFAULT_APP_DESCRIPTION,
      applicationCategory: "EducationalApplication",
      operatingSystem: "Web, iOS, Android",
      ...(origin ? { url: `${origin}/` } : {}),
    });
    return;
  }

  const meta = getLegalRouteMeta(routeId);
  const url = origin ? `${origin}${meta.path}` : undefined;
  document.title = meta.pageTitle;
  upsertMetaTag("name", "description", meta.description);
  upsertMetaTag("property", "og:type", "article");
  upsertMetaTag("property", "og:site_name", "SwapSkill");
  upsertMetaTag("property", "og:title", meta.pageTitle);
  upsertMetaTag("property", "og:description", meta.description);
  upsertMetaTag("name", "twitter:card", "summary");
  upsertMetaTag("name", "twitter:title", meta.pageTitle);
  upsertMetaTag("name", "twitter:description", meta.description);
  if (url) {
    upsertMetaTag("property", "og:url", url);
    upsertCanonicalLink(url);
  }
  upsertStructuredData({
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: meta.pageTitle,
    description: meta.description,
    isPartOf: {
      "@type": "WebSite",
      name: "SwapSkill Legal & Trust Center",
      ...(origin ? { url: `${origin}/legal` } : {}),
    },
    ...(url ? { url } : {}),
  });
}
