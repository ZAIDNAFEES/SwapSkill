import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileText,
  Info,
  Mail,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import logoImg from "../../assets/logo.jpg";
import {
  LEGAL_ROUTES,
  LegalRouteId,
  navigateToLegalRoute,
} from "../../legal/legalRoutes";
import { LEGAL_DOCUMENTS, LegalCallout } from "../../legal/legalContent";
import { LegalFooter } from "./LegalFooter";

interface LegalTrustCenterProps {
  routeId: LegalRouteId;
  isAuthenticated: boolean;
  onExitToApp: () => void;
}

const CalloutBox: React.FC<{ callout: LegalCallout }> = ({ callout }) => {
  const toneClasses =
    callout.tone === "warning"
      ? "bg-[#FFF8EB] dark:bg-amber-950/25 border-[#F2D399] dark:border-amber-700/40 text-[#5D4316] dark:text-amber-200"
      : callout.tone === "placeholder"
      ? "bg-[#F5F7FA] dark:bg-slate-900/70 border-[#CBD5E1] dark:border-white/[0.12] text-[#334155] dark:text-slate-300"
      : "bg-[#EBF1F8] dark:bg-[#162231] border-[#C9D8EC] dark:border-[#2A425E] text-[#15202E] dark:text-slate-100";

  const Icon =
    callout.tone === "warning"
      ? ShieldAlert
      : callout.tone === "placeholder"
      ? FileText
      : Info;

  return (
    <aside
      className={`rounded-2xl border p-4 sm:p-5 flex items-start gap-3.5 ${toneClasses}`}
      aria-label={callout.title}
    >
      <Icon className="w-4 h-4 shrink-0 mt-0.5 opacity-85" />
      <div className="min-w-0">
        <h4 className="text-[13.5px] font-semibold tracking-tight leading-snug">
          {callout.title}
        </h4>
        <p className="text-[13px] leading-relaxed mt-1 opacity-90">{callout.body}</p>
      </div>
    </aside>
  );
};

export const LegalTrustCenter: React.FC<LegalTrustCenterProps> = ({
  routeId,
  isAuthenticated,
  onExitToApp,
}) => {
  const doc = LEGAL_DOCUMENTS[routeId] || LEGAL_DOCUMENTS.legal;
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [copiedAnchorId, setCopiedAnchorId] = useState<string | null>(null);

  const routeIndex = useMemo(
    () => LEGAL_ROUTES.findIndex((r) => r.id === doc.id),
    [doc.id]
  );
  const prevRoute = routeIndex > 0 ? LEGAL_ROUTES[routeIndex - 1] : null;
  const nextRoute =
    routeIndex >= 0 && routeIndex < LEGAL_ROUTES.length - 1
      ? LEGAL_ROUTES[routeIndex + 1]
      : null;

  useEffect(() => {
    setMobileMenuOpen(false);
    if (typeof window === "undefined") return;
    const container = document.getElementById("swapskill-legal-scroll-root");
    if (window.location.hash) {
      const targetId = window.location.hash.slice(1);
      const targetEl = document.getElementById(targetId);
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
    }
    container?.scrollTo({ top: 0, behavior: "auto" });
  }, [routeId]);

  const handleCopySectionLink = async (sectionId: string) => {
    if (typeof window === "undefined") return;
    const url = `${window.location.origin}${window.location.pathname}#${sectionId}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedAnchorId(sectionId);
      window.setTimeout(() => {
        setCopiedAnchorId((prev) => (prev === sectionId ? null : prev));
      }, 1800);
    } catch {
      window.history.replaceState(null, "", `#${sectionId}`);
    }
  };

  const handlePolicyNav = (
    e: React.MouseEvent<HTMLAnchorElement>,
    path: string
  ) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigateToLegalRoute(path);
  };

  const renderTextWithPolicyLinks = (text: string) => {
    const routePattern =
      /(\/(?:privacy|terms|community-guidelines|cookies|data-deletion|safety|intellectual-property|legal)\b)/g;
    const parts = text.split(routePattern);
    if (parts.length <= 1) return text;
    return parts.map((part, idx) => {
      const matchedRoute = LEGAL_ROUTES.find((r) => r.path === part);
      if (!matchedRoute) return <React.Fragment key={idx}>{part}</React.Fragment>;
      return (
        <a
          key={`${matchedRoute.id}-${idx}`}
          href={matchedRoute.path}
          onClick={(e) => handlePolicyNav(e, matchedRoute.path)}
          className="font-medium text-[#1B4370] dark:text-[#93C5FD] underline decoration-[#1B4370]/35 hover:decoration-[#1B4370] underline-offset-2"
        >
          {matchedRoute.path}
        </a>
      );
    });
  };

  const directoryRoutes = useMemo(
    () => LEGAL_ROUTES.filter((r) => r.id !== "legal"),
    []
  );

  return (
    <div
      id="swapskill-legal-scroll-root"
      className="h-full w-full overflow-y-auto overscroll-y-contain mobile-scroll select-text bg-[#F7F9FC] dark:bg-[#0D1117] text-[#15202E] dark:text-[#F1F5F9]"
    >
      {/* Top Sticky Header */}
      <header className="sticky top-0 z-30 pt-[env(safe-area-inset-top,0px)] border-b border-[#E2E8F0] dark:border-white/[0.08] bg-[#FFFFFF]/95 dark:bg-[#111418]/95 backdrop-blur-md">
        <div className="max-w-[1160px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <a
              href="/legal"
              onClick={(e) => handlePolicyNav(e, "/legal")}
              className="flex items-center gap-2.5 min-w-0 group"
            >
              <img
                src={logoImg}
                alt="SwapSkill"
                className="w-8 h-8 rounded-lg object-cover border border-[#CBD5E1] dark:border-white/10 shrink-0"
              />
              <div className="min-w-0">
                <span className="font-display font-bold text-[15px] tracking-tight text-[#15202E] dark:text-white block leading-none truncate">
                  SwapSkill
                </span>
                <span className="text-[11.5px] font-medium text-[#526275] dark:text-neutral-400 block mt-0.5 truncate">
                  Legal &amp; Trust Center
                </span>
              </div>
            </a>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="lg:hidden min-h-[44px] px-3 rounded-xl border border-[#E2E8F0] dark:border-white/[0.12] bg-[#F7F9FC] dark:bg-white/[0.04] text-[13px] font-medium text-[#15202E] dark:text-white inline-flex items-center gap-1.5 cursor-pointer"
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-legal-policy-nav"
            >
              <span>Policies</span>
              {mobileMenuOpen ? (
                <ChevronUp className="w-4 h-4 text-[#526275]" />
              ) : (
                <ChevronDown className="w-4 h-4 text-[#526275]" />
              )}
            </button>

            <button
              type="button"
              onClick={onExitToApp}
              className="min-h-[44px] px-3.5 sm:px-4 rounded-xl bg-[#1B4370] hover:bg-[#16365B] text-white text-[13px] font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{isAuthenticated ? "Back to App" : "Open SwapSkill"}</span>
            </button>
          </div>
        </div>

        {/* Mobile Expandable Policy Switcher */}
        {mobileMenuOpen && (
          <nav
            id="mobile-legal-policy-nav"
            aria-label="Legal policies navigation"
            className="lg:hidden border-t border-[#E2E8F0] dark:border-white/[0.08] bg-[#FFFFFF] dark:bg-[#111418] px-4 py-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
              {LEGAL_ROUTES.map((item) => {
                const isActive = item.id === doc.id;
                return (
                  <a
                    key={item.id}
                    href={item.path}
                    onClick={(e) => handlePolicyNav(e, item.path)}
                    aria-current={isActive ? "page" : undefined}
                    className={`min-h-[44px] px-3 rounded-xl flex items-center justify-between text-[13.5px] transition-colors ${
                      isActive
                        ? "bg-[#EBF1F8] dark:bg-[#1B4370]/35 text-[#1B4370] dark:text-[#93C5FD] font-semibold"
                        : "text-[#526275] dark:text-neutral-300 hover:bg-[#F7F9FC] dark:hover:bg-white/[0.04]"
                    }`}
                  >
                    <span>{item.shortTitle}</span>
                    {isActive && <ShieldCheck className="w-4 h-4 shrink-0" />}
                  </a>
                );
              })}
            </div>
          </nav>
        )}
      </header>

      {/* Main Content Grid */}
      <main className="max-w-[1160px] mx-auto px-4 sm:px-6 lg:px-8 pt-8 sm:pt-12">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
          {/* Desktop Sticky Left Rail */}
          <aside className="hidden lg:block lg:col-span-4 xl:col-span-3 sticky top-24">
            <nav aria-label="Trust Center Policies" className="flex flex-col gap-6">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#526275] dark:text-neutral-400 px-3 mb-2">
                  Policies &amp; Standards
                </div>
                <ul className="flex flex-col gap-0.5">
                  {LEGAL_ROUTES.map((item) => {
                    const isActive = item.id === doc.id;
                    return (
                      <li key={item.id}>
                        <a
                          href={item.path}
                          onClick={(e) => handlePolicyNav(e, item.path)}
                          aria-current={isActive ? "page" : undefined}
                          className={`min-h-[40px] px-3 rounded-xl flex items-center text-[13.5px] transition-colors ${
                            isActive
                              ? "bg-[#FFFFFF] dark:bg-[#161B22] text-[#1B4370] dark:text-[#93C5FD] font-semibold border border-[#E2E8F0] dark:border-white/[0.1] shadow-[0_1px_2px_rgba(27,67,112,0.04)]"
                              : "text-[#526275] dark:text-neutral-400 hover:text-[#15202E] dark:hover:text-white hover:bg-[#FFFFFF]/60 dark:hover:bg-white/[0.03]"
                          }`}
                        >
                          {item.shortTitle}
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </div>

              <div className="border-t border-[#E2E8F0] dark:border-white/[0.08] pt-5">
                <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#526275] dark:text-neutral-400 px-3 mb-2">
                  On This Page
                </div>
                <ul className="flex flex-col gap-1">
                  {doc.sections.map((section) => (
                    <li key={section.id}>
                      <a
                        href={`#${section.id}`}
                        onClick={(e) => {
                          e.preventDefault();
                          const target = document.getElementById(section.id);
                          target?.scrollIntoView({ behavior: "smooth", block: "start" });
                          window.history.replaceState(null, "", `#${section.id}`);
                        }}
                        className="px-3 py-1.5 rounded-lg text-[12.5px] text-[#526275] dark:text-neutral-400 hover:text-[#15202E] dark:hover:text-white block leading-snug transition-colors"
                      >
                        <span className="font-mono text-[11px] text-[#7B8A9C] mr-1.5">
                          {section.number}
                        </span>
                        {section.heading}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            </nav>
          </aside>

          {/* Editorial Policy Document */}
          <article className="lg:col-span-8 xl:col-span-9 max-w-[780px] w-full">
            {/* Document Header (Clean Typography, Zero Pill Clutter) */}
            <div className="pb-8 border-b border-[#E2E8F0] dark:border-white/[0.08]">
              <p className="text-[12px] font-medium text-[#526275] dark:text-neutral-400 tracking-[0.01em]">
                {doc.category} · {doc.effectiveLabel} · {doc.jurisdictionNote}
              </p>

              <h1 className="font-display text-[30px] sm:text-[38px] font-bold tracking-[-0.028em] text-[#15202E] dark:text-white mt-2.5 leading-[1.15]">
                {doc.title}
              </h1>

              <p className="text-[15.5px] sm:text-[16.5px] text-[#475569] dark:text-neutral-300 leading-[1.65] mt-4">
                {doc.subtitle}
              </p>

              {doc.overviewCallout && (
                <div className="mt-6">
                  <CalloutBox callout={doc.overviewCallout} />
                </div>
              )}
            </div>

            {doc.id === "legal" && (
              <section
                aria-label="SwapSkill Policy Directory"
                className="py-8 border-b border-[#E2E8F0] dark:border-white/[0.08]"
              >
                <div className="flex items-baseline justify-between gap-3 mb-4">
                  <h2 className="font-display text-[19px] sm:text-[21px] font-bold tracking-[-0.02em] text-[#15202E] dark:text-white">
                    Policy Directory
                  </h2>
                  <span className="text-[12px] text-[#526275] dark:text-neutral-400">
                    7 public documents
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {directoryRoutes.map((policy) => (
                    <a
                      key={policy.id}
                      href={policy.path}
                      onClick={(e) => handlePolicyNav(e, policy.path)}
                      className="rounded-2xl border border-[#E2E8F0] dark:border-white/[0.1] bg-[#FFFFFF] dark:bg-[#111418] p-4 hover:border-[#1B4370]/45 transition-colors flex items-start justify-between gap-3 group"
                    >
                      <div className="min-w-0">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#1B4370] dark:text-[#93C5FD] block">
                          {policy.category}
                        </span>
                        <span className="text-[14.5px] font-semibold text-[#15202E] dark:text-white block mt-1">
                          {policy.title}
                        </span>
                        <span className="text-[12.5px] text-[#526275] dark:text-neutral-400 leading-relaxed mt-1 block">
                          {policy.summary}
                        </span>
                      </div>
                      <ArrowRight className="w-4 h-4 text-[#7B8A9C] group-hover:text-[#1B4370] dark:group-hover:text-[#93C5FD] shrink-0 mt-1 transition-colors" />
                    </a>
                  ))}
                </div>
              </section>
            )}

            {/* Sections */}
            <div className="divide-y divide-[#E2E8F0] dark:divide-white/[0.08]">
              {doc.sections.map((section) => (
                <section
                  key={section.id}
                  id={section.id}
                  aria-labelledby={`${section.id}-heading`}
                  className="py-8 sm:py-9 scroll-mt-24"
                >
                  <div className="flex items-start justify-between gap-3">
                    <h2
                      id={`${section.id}-heading`}
                      className="font-display text-[20px] sm:text-[22px] font-bold tracking-[-0.02em] text-[#15202E] dark:text-white leading-snug"
                    >
                      <span className="text-[#1B4370] dark:text-[#93C5FD] font-semibold mr-2.5 tabular-nums">
                        {section.number}.
                      </span>
                      {section.heading}
                    </h2>

                    <button
                      type="button"
                      onClick={() => void handleCopySectionLink(section.id)}
                      aria-label={`Copy link to ${section.heading}`}
                      className="min-w-[36px] min-h-[36px] px-2 rounded-lg text-[#7B8A9C] hover:text-[#15202E] dark:hover:text-white hover:bg-[#EBF1F8] dark:hover:bg-white/[0.06] inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                    >
                      {copiedAnchorId === section.id ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>

                  {section.paragraphs && section.paragraphs.length > 0 && (
                    <div className="mt-4 flex flex-col gap-3.5">
                      {section.paragraphs.map((p, idx) => (
                        <p
                          key={idx}
                          className="text-[15px] leading-[1.72] text-[#334155] dark:text-neutral-300"
                        >
                          {renderTextWithPolicyLinks(p)}
                        </p>
                      ))}
                    </div>
                  )}

                  {section.bullets && section.bullets.length > 0 && (
                    <ul className="mt-4 flex flex-col gap-2.5">
                      {section.bullets.map((bullet, idx) => (
                        <li
                          key={idx}
                          className="text-[15px] leading-[1.68] text-[#334155] dark:text-neutral-300 pl-4 relative before:content-[''] before:w-1.5 before:h-1.5 before:rounded-full before:bg-[#1B4370] dark:before:bg-[#93C5FD] before:absolute before:left-0 before:top-[10px]"
                        >
                          {bullet.label && (
                            <span className="font-semibold text-[#15202E] dark:text-white mr-1.5">
                              {bullet.label}:
                            </span>
                          )}
                          <span>{renderTextWithPolicyLinks(bullet.text)}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {section.table && (
                    <div className="mt-5 overflow-x-auto rounded-2xl border border-[#E2E8F0] dark:border-white/[0.1] bg-[#FFFFFF] dark:bg-[#111418]">
                      <table className="w-full text-left border-collapse min-w-[540px]">
                        <thead>
                          <tr className="border-b border-[#E2E8F0] dark:border-white/[0.08] bg-[#F7F9FC] dark:bg-white/[0.03]">
                            {section.table.headers.map((header) => (
                              <th
                                key={header}
                                className="py-3 px-4 text-[12px] font-semibold uppercase tracking-[0.04em] text-[#526275] dark:text-neutral-400"
                              >
                                {header}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0] dark:divide-white/[0.06]">
                          {section.table.rows.map((row, rowIdx) => (
                            <tr
                              key={rowIdx}
                              className="align-top hover:bg-[#F7F9FC]/60 dark:hover:bg-white/[0.02]"
                            >
                              {row.map((cell, cellIdx) => (
                                <td
                                  key={cellIdx}
                                  className={`py-3.5 px-4 text-[13.5px] leading-relaxed ${
                                    cellIdx === 0
                                      ? "font-semibold text-[#15202E] dark:text-white sm:whitespace-nowrap"
                                      : "text-[#475569] dark:text-neutral-300"
                                  }`}
                                >
                                  {renderTextWithPolicyLinks(cell)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {section.callout && (
                    <div className="mt-5">
                      <CalloutBox callout={section.callout} />
                    </div>
                  )}
                </section>
              ))}
            </div>

            {/* Direct Contact Strip */}
            <div className="mt-4 rounded-2xl border border-[#E2E8F0] dark:border-white/[0.1] bg-[#FFFFFF] dark:bg-[#111418] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-[#EBF1F8] dark:bg-[#1B4370]/35 text-[#1B4370] dark:text-[#93C5FD] flex items-center justify-center shrink-0">
                  <Mail className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-[14.5px] font-semibold text-[#15202E] dark:text-white">
                    Questions, Privacy Requests, or Reports?
                  </h3>
                  <p className="text-[13px] text-[#526275] dark:text-neutral-400 mt-0.5 leading-relaxed">
                    Visit{" "}
                    <a
                      href="/legal"
                      onClick={(e) => handlePolicyNav(e, "/legal")}
                      className="font-semibold text-[#1B4370] dark:text-[#93C5FD] hover:underline"
                    >
                      Legal Support
                    </a>{" "}
                    for grievance procedures or reach current general support at{" "}
                    <a
                      href="mailto:swapskillceo@gmail.com"
                      className="font-medium text-[#15202E] dark:text-white hover:underline"
                    >
                      swapskillceo@gmail.com
                    </a>
                    .
                  </p>
                </div>
              </div>
              {doc.id !== "data-deletion" && (
                <a
                  href="/data-deletion"
                  onClick={(e) => handlePolicyNav(e, "/data-deletion")}
                  className="min-h-[44px] px-4 rounded-xl border border-[#E2E8F0] dark:border-white/[0.12] hover:bg-[#F7F9FC] dark:hover:bg-white/[0.04] text-[13px] font-semibold text-[#15202E] dark:text-white inline-flex items-center justify-center shrink-0"
                >
                  Deletion Guide
                </a>
              )}
            </div>

            {/* Previous / Next Policy Navigation */}
            <nav
              aria-label="Adjacent Legal Policies"
              className="mt-8 grid grid-cols-1 sm:grid-cols-2 gap-3"
            >
              {prevRoute ? (
                <a
                  href={prevRoute.path}
                  onClick={(e) => handlePolicyNav(e, prevRoute.path)}
                  className="rounded-2xl border border-[#E2E8F0] dark:border-white/[0.1] bg-[#FFFFFF] dark:bg-[#111418] p-4 hover:border-[#1B4370]/40 transition-colors flex items-center justify-between gap-3 min-h-[64px]"
                >
                  <div className="min-w-0">
                    <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#526275] dark:text-neutral-400 block">
                      Previous Policy
                    </span>
                    <span className="text-[14px] font-semibold text-[#15202E] dark:text-white truncate block mt-0.5">
                      {prevRoute.title}
                    </span>
                  </div>
                  <ArrowLeft className="w-4 h-4 text-[#526275] shrink-0" />
                </a>
              ) : (
                <div className="hidden sm:block" />
              )}

              {nextRoute && (
                <a
                  href={nextRoute.path}
                  onClick={(e) => handlePolicyNav(e, nextRoute.path)}
                  className="rounded-2xl border border-[#E2E8F0] dark:border-white/[0.1] bg-[#FFFFFF] dark:bg-[#111418] p-4 hover:border-[#1B4370]/40 transition-colors flex items-center justify-between gap-3 min-h-[64px] text-left"
                >
                  <div className="min-w-0">
                    <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#526275] dark:text-neutral-400 block">
                      Next Policy
                    </span>
                    <span className="text-[14px] font-semibold text-[#15202E] dark:text-white truncate block mt-0.5">
                      {nextRoute.title}
                    </span>
                  </div>
                  <ArrowRight className="w-4 h-4 text-[#526275] shrink-0" />
                </a>
              )}
            </nav>
          </article>
        </div>
      </main>

      <LegalFooter
        activeRoute={doc.id}
        onExitToApp={onExitToApp}
        isAuthenticated={isAuthenticated}
      />
    </div>
  );
};

export default LegalTrustCenter;
