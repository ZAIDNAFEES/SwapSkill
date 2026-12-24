import React, { useMemo, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import {
  Award,
  BadgeCheck,
  Check,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Share2,
  Star,
  X,
} from "lucide-react";
import { Session, UserProfile } from "../types";
import {
  buildCertificateData,
  buildCertificatePdfFile,
  buildLinkedInAddCertUrl,
  downloadCertificatePdf,
} from "../utils/certificatePdfGenerator";
import { useProfilesCacheMap } from "../stores/appCacheStore";

interface CertificateModalProps {
  session: Session | null;
  currentUserId: string;
  profilesCache: Record<string, UserProfile>;
  currentUserProfile: UserProfile | null;
  onClose: () => void;
}

export default function CertificateModal({
  session,
  currentUserId,
  profilesCache,
  currentUserProfile,
  onClose,
}: CertificateModalProps) {
  const [copiedKey, setCopiedKey] = useState<"id" | "share" | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState<{
    type: "success" | "error";
    label: string;
    detail?: string;
  } | null>(null);
  const [sharingPdf, setSharingPdf] = useState(false);
  const storeProfilesCache = useProfilesCacheMap();
  const resolvedProfilesCache = Object.keys(storeProfilesCache).length > 0 ? storeProfilesCache : profilesCache;

  const cert = useMemo(() => {
    if (!session) return null;
    return buildCertificateData(session, currentUserId, resolvedProfilesCache, currentUserProfile);
  }, [session, currentUserId, resolvedProfilesCache, currentUserProfile]);

  useEffect(() => {
    if (!session) return;
    setDownloadStatus(null);
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [session, onClose]);

  if (!session || !cert) return null;

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(`${cert.serialCode} (${cert.sessionId})`);
      setCopiedKey("id");
      setTimeout(() => setCopiedKey((prev) => (prev === "id" ? null : prev)), 2200);
    } catch (_) {
      // INTENTIONAL: Clipboard API may be blocked in restricted iframe/WebView contexts.
    }
  };

  const handleDownloadPdf = async () => {
    if (downloadingPdf) return;
    setDownloadingPdf(true);
    setDownloadStatus(null);
    try {
      const result = await downloadCertificatePdf(cert);
      if (result.success) {
        const isDeviceDownload = result.method === "android_mediastore";
        setDownloadStatus({
          type: "success",
          label: isDeviceDownload ? "Saved to Downloads" : "PDF Downloaded",
          detail: isDeviceDownload
            ? `Saved in your Downloads folder (${result.fileName})`
            : undefined,
        });
        setTimeout(() => {
          setDownloadStatus((prev) => (prev?.type === "success" ? null : prev));
        }, 4000);
      }
    } catch (err: any) {
      console.error("Certificate PDF generation failed:", err);
      setDownloadStatus({
        type: "error",
        label: "Download failed",
        detail: err?.message || "Could not save certificate PDF. Try Share instead.",
      });
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleShareCertificate = async () => {
    if (sharingPdf) return;
    setSharingPdf(true);
    const partnerQualifier = cert.partner.isVerified
      ? `${cert.partner.name} (${cert.partner.verifiedLabel || "Verified"})`
      : cert.partner.name;

    const shareText = `Completed a verified ${cert.durationMinutes}-minute 1:1 skill exchange in ${cert.skillName} with ${partnerQualifier} on SwapSkill. Credential ID: ${cert.serialCode}`;

    try {
      const pdfFile = await buildCertificatePdfFile(cert);
      if (
        typeof navigator !== "undefined" &&
        typeof navigator.share === "function" &&
        typeof navigator.canShare === "function" &&
        navigator.canShare({ files: [pdfFile] })
      ) {
        await navigator.share({
          title: `SwapSkill Certificate — ${cert.skillName}`,
          text: shareText,
          files: [pdfFile],
        });
        setSharingPdf(false);
        return;
      }

      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        await navigator.share({
          title: `SwapSkill Certificate — ${cert.skillName}`,
          text: shareText,
        });
        setSharingPdf(false);
        return;
      }
    } catch (err: any) {
      if (err?.name === "AbortError") {
        setSharingPdf(false);
        return;
      }
    }

    try {
      await navigator.clipboard.writeText(shareText);
      setCopiedKey("share");
      setTimeout(() => setCopiedKey((prev) => (prev === "share" ? null : prev)), 2400);
    } catch (_) {
      // INTENTIONAL: Clipboard API fallback after Web Share may be blocked in restricted WebViews.
    }
    setSharingPdf(false);
  };

  const linkedInUrl = buildLinkedInAddCertUrl(cert);

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="SwapSkill Certificate"
      onClick={onClose}
      className="fixed inset-0 z-[145] bg-[#1B4370]/45 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4 font-sans animate-fade-in"
      style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 12px)" }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-[#FFFFFF] border-t sm:border border-[#E2E8F0] rounded-t-[26px] sm:rounded-[26px] w-full max-w-xl max-h-[calc(100dvh-max(env(safe-area-inset-top,0px),16px))] flex flex-col shadow-2xl overflow-hidden text-[#15202E]"
      >
        {/* Clean Minimal Header */}
        <div className="px-5 py-3.5 border-b border-[#E2E8F0] bg-[#FFFFFF] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#1B4370] flex items-center justify-center text-[#E5C992] shrink-0">
              <Award className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-[15px] font-semibold text-[#15202E] leading-tight truncate">
                Skill Certificate
              </h2>
              <p className="text-[11.5px] font-mono text-[#526275] truncate tabular-nums mt-0.5">
                {cert.serialCode}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close certificate"
            className="ss-btn ss-btn-tertiary ss-btn-icon !rounded-full shrink-0"
          >
            <X className="w-4.5 h-4.5" />
          </button>
        </div>

        {/* Scrollable Editorial Diploma Viewport */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-3.5 sm:p-5 bg-[#F7F9FC] mobile-scroll">
          <div className="bg-[#EBF1F8] border border-[#CBD5E1] p-1.5 rounded-2xl shadow-xs">
            <div className="border border-[#A88348]/35 rounded-xl bg-[#FFFFFF] px-4 py-4 sm:px-6 sm:py-5 relative overflow-hidden">
              {/* Architectural Corner Accents */}
              <span aria-hidden="true" className="absolute top-2 left-2 w-3.5 h-3.5 border-t border-l border-[#A88348]/55" />
              <span aria-hidden="true" className="absolute top-2 right-2 w-3.5 h-3.5 border-t border-r border-[#A88348]/55" />
              <span aria-hidden="true" className="absolute bottom-2 left-2 w-3.5 h-3.5 border-b border-l border-[#A88348]/55" />
              <span aria-hidden="true" className="absolute bottom-2 right-2 w-3.5 h-3.5 border-b border-r border-[#A88348]/55" />

              {/* Issuer Row */}
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#E2E8F0]">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[11px] font-bold tracking-[0.16em] text-[#15202E] whitespace-nowrap">
                    SWAPSKILL
                  </span>
                  <span aria-hidden="true" className="text-[#CBD5E1]">
                    ·
                  </span>
                  <span className="text-[11px] text-[#526275] truncate">
                    Verified Exchange Record
                  </span>
                </div>
                <BadgeCheck className="w-4 h-4 text-[#15202E] shrink-0" aria-label="Verified record" />
              </div>

              {/* Diploma Title & Recipient */}
              <div className="text-center pt-4 pb-3.5">
                <p className="text-[11px] font-semibold text-[#8C6D3A] uppercase tracking-wider">
                  Certificate of Skill Exchange
                </p>
                <h3
                  className="font-display text-[22px] sm:text-[26px] font-bold text-[#15202E] tracking-tight leading-tight mt-1 break-words"
                >
                  {cert.holder.name}
                </h3>
                {(cert.holder.username || cert.holder.location || cert.holder.isVerified) && (
                  <div className="flex items-center justify-center flex-wrap gap-1.5 mt-1 text-[11.5px] text-[#526275]">
                    {cert.holder.isVerified && (
                      <span className="inline-flex items-center gap-1 font-medium text-[#15202E]">
                        <BadgeCheck className="w-3.5 h-3.5 text-[#15202E]" />
                        <span>{cert.holder.verifiedLabel || "Verified"}</span>
                      </span>
                    )}
                    {cert.holder.isVerified && (cert.holder.username || cert.holder.location) && (
                      <span aria-hidden="true">·</span>
                    )}
                    {cert.holder.username && <span>@{cert.holder.username}</span>}
                    {cert.holder.username && cert.holder.location && <span aria-hidden="true">·</span>}
                    {cert.holder.location && <span>{cert.holder.location}</span>}
                  </div>
                )}

                <p className="text-[12.5px] text-[#526275] max-w-md mx-auto mt-2.5 leading-relaxed">
                  {cert.holderRole === "mentor"
                    ? `Mentored and led a verified ${cert.durationMinutes}-minute 1-on-1 skill exchange.`
                    : `Completed a verified ${cert.durationMinutes}-minute 1-on-1 mentorship and knowledge exchange.`}
                </p>
              </div>

              {/* Exchange Ledger */}
              <div className="rounded-xl bg-[#EBF1F8] border border-[#E2E8F0] p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="min-w-0">
                  <span className="text-[11px] font-medium text-[#526275] block">
                    Skill &amp; Topic
                  </span>
                  <p className="font-display text-[16px] font-bold text-[#15202E] leading-snug mt-0.5 break-words">
                    {cert.skillName}
                  </p>
                  <p className="text-[11.5px] text-[#526275] mt-0.5 truncate">
                    {cert.reciprocalSkill ? `Mutual swap · ${cert.reciprocalSkill}` : cert.sessionType}
                  </p>
                </div>

                <div className="min-w-0 sm:border-l sm:border-[#E2E8F0] sm:pl-3.5 pt-2.5 sm:pt-0 border-t sm:border-t-0 border-[#E2E8F0]">
                  <span className="text-[11px] font-medium text-[#526275] block">
                    {cert.holderRole === "mentor" ? "Exchange Learner" : "Mentor & Partner"}
                  </span>
                  <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                    <span className="font-display text-[15.5px] font-bold text-[#15202E] leading-snug truncate">
                      {cert.partner.name}
                    </span>
                    {cert.partner.isVerified && (
                      <BadgeCheck
                        className="w-4 h-4 text-[#15202E] shrink-0"
                        aria-label={cert.partner.verifiedLabel || "Verified partner"}
                      />
                    )}
                  </div>
                  {(cert.partner.username || cert.partner.location) && (
                    <p className="text-[11.5px] text-[#526275] mt-0.5 truncate">
                      {[cert.partner.username ? `@${cert.partner.username}` : "", cert.partner.location || ""]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                </div>
              </div>

              {/* Authenticity Meta Row */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3.5 mt-3.5 border-t border-[#E2E8F0] text-left">
                <div>
                  <span className="text-[10.5px] text-[#526275] block">Issued</span>
                  <span className="text-[12px] font-semibold text-[#15202E] mt-0.5 block">
                    {cert.formattedDate}
                  </span>
                </div>
                <div>
                  <span className="text-[10.5px] text-[#526275] block">Duration</span>
                  <span className="text-[12px] font-semibold text-[#15202E] mt-0.5 block tabular-nums">
                    {cert.durationMinutes} min
                  </span>
                </div>
                <div>
                  <span className="text-[10.5px] text-[#526275] block">
                    {cert.rating ? "Rating" : "Format"}
                  </span>
                  <span className="text-[12px] font-semibold text-[#15202E] mt-0.5 inline-flex items-center gap-1 tabular-nums">
                    {cert.rating ? (
                      <>
                        <Star className="w-3 h-3 fill-[#A88348] text-[#A88348]" />
                        <span>{cert.rating.toFixed(1)} / 5.0</span>
                      </>
                    ) : (
                      <span>1:1 Live Swap</span>
                    )}
                  </span>
                </div>
                <div>
                  <span className="text-[10.5px] text-[#526275] block">Verification</span>
                  <span className="text-[11px] font-mono font-semibold text-[#15202E] mt-0.5 block truncate">
                    {cert.verificationHash}
                  </span>
                </div>
              </div>

              {/* Signature & Embossed Navy/Gold Seal Footer */}
              <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2 pt-4 mt-3.5 border-t border-[#E2E8F0]">
                <div className="text-center min-w-0">
                  <svg viewBox="0 0 110 26" className="w-18 h-5 mx-auto text-[#15202E]" fill="none">
                    <path
                      d="M8 20 C18 7, 22 22, 32 10 C39 18, 46 6, 56 15 C66 12, 82 11, 102 12"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                    />
                  </svg>
                  <div className="h-px bg-[#CBD5E1] w-full mb-1" />
                  <p className="text-[10.5px] font-semibold text-[#15202E] truncate">
                    {cert.mentor.name}
                  </p>
                  <p className="text-[11px] text-[#526275] truncate">Session Mentor</p>
                </div>

                {/* Central Embossed Seal */}
                <div className="flex flex-col items-center shrink-0 px-1">
                  <div className="w-11 h-11 rounded-full bg-[#A88348]/20 p-[3px] shadow-xs flex items-center justify-center">
                    <div className="w-full h-full rounded-full bg-[#1B4370] border border-[#E5C992]/60 flex flex-col items-center justify-center">
                      <Check className="w-3.5 h-3.5 text-[#E5C992]" strokeWidth={2.5} />
                      <span className="text-[6.5px] font-bold tracking-normal text-white leading-none mt-0.5">
                        VERIFIED
                      </span>
                    </div>
                  </div>
                </div>

                <div className="text-center min-w-0">
                  <svg viewBox="0 0 110 26" className="w-18 h-5 mx-auto text-[#15202E]" fill="none">
                    <path
                      d="M10 18 C16 6, 26 22, 34 8 C42 20, 50 9, 64 14 C75 17, 86 9, 100 11"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                    />
                  </svg>
                  <div className="h-px bg-[#CBD5E1] w-full mb-1" />
                  <p className="text-[10.5px] font-semibold text-[#15202E] truncate">
                    SwapSkill Board
                  </p>
                  <p className="text-[11px] text-[#526275] truncate">Verification Authority</p>
                </div>
              </div>

              {/* Copyable Immutable Session Reference */}
              <div className="mt-3.5 pt-3 border-t border-[#E2E8F0] flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[10px] text-[#526275] font-medium block">
                    Credential Reference
                  </span>
                  <span className="text-[10.5px] font-mono text-[#526275] truncate block">
                    {cert.sessionId}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleCopyId}
                  className="ss-btn ss-btn-secondary ss-btn-sm shrink-0 whitespace-nowrap"
                >
                  {copiedKey === "id" ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#15202E]" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-[#526275]" />
                      <span>Copy ID</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Action Footer: Download PDF + Add to LinkedIn + Share */}
        <div
          className="px-4 sm:px-5 pt-3 border-t border-[#E2E8F0] bg-[#FFFFFF] flex flex-col gap-2 shrink-0"
          style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 14px)" }}
        >
          {downloadStatus?.detail && (
            <p
              className={`text-[11.5px] text-center font-medium ${
                downloadStatus.type === "error" ? "text-[#B43C3A]" : "text-[#15202E]"
              }`}
            >
              {downloadStatus.detail}
            </p>
          )}

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <button
              id="download-certificate-pdf-btn"
              type="button"
              onClick={handleDownloadPdf}
              disabled={downloadingPdf}
              className="flex-1 ss-btn ss-btn-primary ss-btn-lg !min-h-[46px] whitespace-nowrap"
            >
              {downloadingPdf ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : downloadStatus?.type === "success" ? (
                <Check className="w-4 h-4 text-[#CBD5E1]" strokeWidth={2.4} />
              ) : (
                <Download className="w-4 h-4" strokeWidth={2.2} />
              )}
              <span>
                {downloadingPdf
                  ? "Saving PDF..."
                  : downloadStatus?.type === "success"
                  ? downloadStatus.label
                  : "Download PDF"}
              </span>
            </button>

            <div className="flex items-center gap-2">
              <a
                id="add-certificate-linkedin-btn"
                href={linkedInUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 sm:flex-initial ss-btn ss-btn-secondary ss-btn-lg !min-h-[46px] !bg-[#FFFFFF] hover:!bg-[#EBF1F8] whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5 text-[#15202E]" strokeWidth={2.2} />
                <span>Add to LinkedIn</span>
              </a>

              <button
                id="share-certificate-btn"
                type="button"
                onClick={handleShareCertificate}
                disabled={sharingPdf}
                className="ss-btn ss-btn-secondary ss-btn-lg !min-h-[46px] whitespace-nowrap"
              >
                {copiedKey === "share" ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#15202E]" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Share2 className="w-3.5 h-3.5 text-[#526275]" />
                    <span>Share</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document !== "undefined") {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
}
