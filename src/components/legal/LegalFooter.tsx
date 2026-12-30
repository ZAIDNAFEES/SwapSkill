import React from "react";
import {
  LEGAL_ROUTES,
  LegalRouteId,
  navigateToLegalRoute,
} from "../../legal/legalRoutes";
import logoImg from "../../assets/logo.jpg";

interface LegalFooterProps {
  activeRoute: LegalRouteId;
  onExitToApp: () => void;
  isAuthenticated: boolean;
}

export const LegalFooter: React.FC<LegalFooterProps> = ({
  activeRoute,
  onExitToApp,
  isAuthenticated,
}) => {
  const privacyAndData = LEGAL_ROUTES.filter((r) =>
    ["privacy", "cookies", "data-deletion"].includes(r.id)
  );
  const rulesAndSafety = LEGAL_ROUTES.filter((r) =>
    ["terms", "community-guidelines", "safety", "intellectual-property"].includes(r.id)
  );

  const handleLinkClick = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigateToLegalRoute(path);
  };

  return (
    <footer
      aria-label="SwapSkill Legal & Trust Center Footer"
      className="border-t border-[#E2E8F0] dark:border-white/[0.08] bg-[#FFFFFF] dark:bg-[#111418] text-[#15202E] dark:text-[#F1F5F9] mt-16"
    >
      <div className="max-w-[1160px] mx-auto px-4 sm:px-6 lg:px-8 pt-12 pb-[calc(3rem+env(safe-area-inset-bottom,0px))]">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-10 pb-10 border-b border-[#E2E8F0] dark:border-white/[0.08]">
          {/* Brand summary */}
          <div className="md:col-span-5 flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <img
                src={logoImg}
                alt="SwapSkill"
                className="w-8 h-8 rounded-lg object-cover border border-[#CBD5E1] dark:border-white/10"
              />
              <div>
                <div className="font-display font-bold text-[15px] tracking-tight text-[#15202E] dark:text-white">
                  SwapSkill Legal &amp; Trust Center
                </div>
                <div className="text-[12px] text-[#526275] dark:text-neutral-400">
                  Public policy &amp; safety documentation
                </div>
              </div>
            </div>
            <p className="text-[13px] text-[#526275] dark:text-neutral-400 leading-relaxed max-w-sm">
              Transparent documentation covering how SwapSkill handles accounts, peer-to-peer knowledge swaps, chats, audio/video sessions, and Skill Face-Off submissions.
            </p>
            <div className="pt-1 flex flex-wrap items-center gap-4 text-[13px]">
              <button
                type="button"
                onClick={onExitToApp}
                className="font-semibold text-[#1B4370] dark:text-[#93C5FD] hover:underline cursor-pointer min-h-[44px] inline-flex items-center"
              >
                {isAuthenticated ? "Return to SwapSkill" : "Open SwapSkill App"}
              </button>
              <a
                href="mailto:swapskillceo@gmail.com"
                className="text-[#526275] dark:text-neutral-400 hover:text-[#15202E] dark:hover:text-white hover:underline min-h-[44px] inline-flex items-center"
              >
                swapskillceo@gmail.com
              </a>
            </div>
          </div>

          {/* Privacy & Data Controls */}
          <div className="md:col-span-3">
            <h3 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#526275] dark:text-neutral-400 mb-3">
              Privacy &amp; Data
            </h3>
            <ul className="flex flex-col gap-1">
              {privacyAndData.map((item) => {
                const isActive = activeRoute === item.id;
                return (
                  <li key={item.id}>
                    <a
                      href={item.path}
                      onClick={(e) => handleLinkClick(e, item.path)}
                      aria-current={isActive ? "page" : undefined}
                      className={`inline-flex items-center min-h-[40px] text-[13.5px] transition-colors ${
                        isActive
                          ? "font-semibold text-[#1B4370] dark:text-[#93C5FD]"
                          : "text-[#526275] dark:text-neutral-300 hover:text-[#15202E] dark:hover:text-white"
                      }`}
                    >
                      {item.title}
                    </a>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Terms, Safety & IP */}
          <div className="md:col-span-4">
            <h3 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#526275] dark:text-neutral-400 mb-3">
              Terms, Safety &amp; Governance
            </h3>
            <ul className="flex flex-col gap-1">
              {rulesAndSafety.map((item) => {
                const isActive = activeRoute === item.id;
                return (
                  <li key={item.id}>
                    <a
                      href={item.path}
                      onClick={(e) => handleLinkClick(e, item.path)}
                      aria-current={isActive ? "page" : undefined}
                      className={`inline-flex items-center min-h-[40px] text-[13.5px] transition-colors ${
                        isActive
                          ? "font-semibold text-[#1B4370] dark:text-[#93C5FD]"
                          : "text-[#526275] dark:text-neutral-300 hover:text-[#15202E] dark:hover:text-white"
                      }`}
                    >
                      {item.title}
                    </a>
                  </li>
                );
              })}
              <li>
                <a
                  href="/legal"
                  onClick={(e) => handleLinkClick(e, "/legal")}
                  aria-current={activeRoute === "legal" ? "page" : undefined}
                  className={`inline-flex items-center min-h-[40px] text-[13.5px] transition-colors ${
                    activeRoute === "legal"
                      ? "font-semibold text-[#1B4370] dark:text-[#93C5FD]"
                      : "text-[#526275] dark:text-neutral-300 hover:text-[#15202E] dark:hover:text-white"
                  }`}
                >
                  Legal Support &amp; Grievance Desk
                </a>
              </li>
            </ul>
          </div>
        </div>

        {/* Bottom Legal Line */}
        <div className="pt-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-[12px] text-[#526275] dark:text-neutral-400">
          <p>
            © {new Date().getFullYear()} SwapSkill ([Legal Entity Name — Placeholder]). All rights reserved.
          </p>
          <p>
            Registered office &amp; statutory officer fields marked as placeholders pending entity publication.
          </p>
        </div>
      </div>
    </footer>
  );
};
