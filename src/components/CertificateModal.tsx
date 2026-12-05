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

  const cert = useMemo(() => {
    if (!session) return null;
    return buildCertificateData(session, currentUserId, profilesCache, currentUserProfile);
  }, [session, currentUserId, profilesCache, currentUserProfile]);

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
    } catch (_) {}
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
      const pdfFile = buildCertificatePdfFile(cert);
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
    } catch (_) {}
    setSharingPdf(false);
  };

  const linkedInUrl = buildLinkedInAddCertUrl(cert);

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="SwapSkill Certificate"
      onClick={onClose}
      className="fixed inset-0 z-[145] bg-[#0D0D0F]/65 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4 font-sans animate-fade-in"
      style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 12px)" }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-[#FFFFFF] border-t sm:border border-[#E8E4DB] rounded-t-[26px] sm:rounded-[26px] w-full max-w-xl max-h-[calc(100dvh-max(env(safe-area-inset-top,0px),16px))] flex flex-col shadow-2xl overflow-hidden text-[#0D0D0F]"
      >
        {/* Clean Minimal Header */}
        <div className="px-5 py-3.5 border-b border-[#EFECE4] bg-[#FFFFFF] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#0D0D0F] flex items-center justify-center text-[#C9A96E] shrink-0">
              <Award className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-[#0D0D0F] leading-tight truncate">
                Skill Certificate
              </h2>
              <p className="text-[11.5px] font-mono text-[#71717A] truncate tabular-nums mt-0.5">
                {cert.serialCode}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close certificate"
            className="min-w-[40px] min-h-[40px] rounded-full hover:bg-[#F5F3EE] text-[#52525B] hover:text-[#0D0D0F] flex items-center justify-center transition cursor-pointer shrink-0 active:scale-95"
          >
            <X className="w-4.5 h-4.5" />
          </button>
        </div>

        {/* Scrollable Editorial Parchment Diploma Viewport */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-3.5 sm:p-5 bg-[#F4F1EA] mobile-scroll">
          <div className="bg-[#FCF9F2] border border-[#C9A96E]/75 p-1.5 rounded-2xl shadow-xs">
            <div className="border border-[#0D0D0F]/15 rounded-xl bg-[#FFFFFF] px-4 py-4 sm:px-6 sm:py-5 relative overflow-hidden">
              {/* Architectural Corner Accents */}
              <span aria-hidden="true" className="absolute top-2 left-2 w-3.5 h-3.5 border-t border-l border-[#C9A96E]" />
              <span aria-hidden="true" className="absolute top-2 right-2 w-3.5 h-3.5 border-t border-r border-[#C9A96E]" />
              <span aria-hidden="true" className="absolute bottom-2 left-2 w-3.5 h-3.5 border-b border-l border-[#C9A96E]" />
              <span aria-hidden="true" className="absolute bottom-2 right-2 w-3.5 h-3.5 border-b border-r border-[#C9A96E]" />

              {/* Issuer Row */}
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#F2EFE8]">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[11px] font-bold tracking-[0.16em] text-[#0D0D0F] whitespace-nowrap">
                    SWAPSKILL
                  </span>
                  <span aria-hidden="true" className="text-[#D4CFC4]">
                    ·
                  </span>
                  <span className="text-[11px] text-[#71717A] truncate">
                    Verified Exchange Record
                  </span>
                </div>
                <BadgeCheck className="w-4 h-4 text-[#C9A96E] shrink-0" aria-label="Verified record" />
              </div>

              {/* Diploma Title & Recipient */}
              <div className="text-center pt-4 pb-3.5">
                <p className="text-[11px] font-medium text-[#8E6F3A]">
                  Certificate of Skill Exchange
                </p>
                <h3
                  className="text-[22px] sm:text-[26px] font-bold text-[#0D0D0F] tracking-tight leading-tight mt-1 break-words"
                  style={{ fontFamily: "var(--font-serif, Georgia, serif)" }}
                >
                  {cert.holder.name}
                </h3>
                {(cert.holder.username || cert.holder.location || cert.holder.isVerified) && (
                  <div className="flex items-center justify-center flex-wrap gap-1.5 mt-1 text-[11.5px] text-[#71717A]">
                    {cert.holder.isVerified && (
                      <span className="inline-flex items-center gap-1 font-medium text-[#0D0D0F]">
                        <BadgeCheck className="w-3.5 h-3.5 text-[#C9A96E]" />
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

                <p className="text-[12.5px] text-[#52525B] max-w-md mx-auto mt-2.5 leading-relaxed">
                  {cert.holderRole === "mentor"
                    ? `Mentored and led a verified ${cert.durationMinutes}-minute 1-on-1 skill exchange.`
                    : `Completed a verified ${cert.durationMinutes}-minute 1-on-1 mentorship and knowledge exchange.`}
                </p>
              </div>

              {/* Exchange Ledger */}
              <div className="rounded-xl bg-[#FAF8F4] border border-[#ECE8DF] p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="min-w-0">
                  <span className="text-[11px] font-medium text-[#8E6F3A] block">
                    Skill &amp; Topic
                  </span>
                  <p
                    className="text-[16px] font-bold text-[#0D0D0F] leading-snug mt-0.5 break-words"
                    style={{ fontFamily: "var(--font-serif, Georgia, serif)" }}
                  >
                    {cert.skillName}
                  </p>
                  <p className="text-[11.5px] text-[#71717A] mt-0.5 truncate">
                    {cert.reciprocalSkill ? `Mutual swap · ${cert.reciprocalSkill}` : cert.sessionType}
                  </p>
                </div>

                <div className="min-w-0 sm:border-l sm:border-[#E5E0D5] sm:pl-3.5 pt-2.5 sm:pt-0 border-t sm:border-t-0 border-[#E5E0D5]">
                  <span className="text-[11px] font-medium text-[#8E6F3A] block">
                    {cert.holderRole === "mentor" ? "Exchange Learner" : "Mentor & Partner"}
                  </span>
                  <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                    <span
                      className="text-[15.5px] font-bold text-[#0D0D0F] leading-snug truncate"
                      style={{ fontFamily: "var(--font-serif, Georgia, serif)" }}
                    >
                      {cert.partner.name}
                    </span>
                    {cert.partner.isVerified && (
                      <BadgeCheck
                        className="w-4 h-4 text-[#C9A96E] shrink-0"
                        aria-label={cert.partner.verifiedLabel || "Verified partner"}
                      />
                    )}
                  </div>
                  {(cert.partner.username || cert.partner.location) && (
                    <p className="text-[11.5px] text-[#71717A] mt-0.5 truncate">
                      {[cert.partner.username ? `@${cert.partner.username}` : "", cert.partner.location || ""]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                </div>
              </div>

              {/* Authenticity Meta Row */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3.5 mt-3.5 border-t border-[#F2EFE8] text-left">
                <div>
                  <span className="text-[10.5px] text-[#71717A] block">Issued</span>
                  <span className="text-[12px] font-semibold text-[#0D0D0F] mt-0.5 block">
                    {cert.formattedDate}
                  </span>
                </div>
                <div>
                  <span className="text-[10.5px] text-[#71717A] block">Duration</span>
                  <span className="text-[12px] font-semibold text-[#0D0D0F] mt-0.5 block tabular-nums">
                    {cert.durationMinutes} min
                  </span>
                </div>
                <div>
                  <span className="text-[10.5px] text-[#71717A] block">
                    {cert.rating ? "Rating" : "Format"}
                  </span>
                  <span className="text-[12px] font-semibold text-[#0D0D0F] mt-0.5 inline-flex items-center gap-1 tabular-nums">
                    {cert.rating ? (
                      <>
                        <Star className="w-3 h-3 fill-[#C9A96E] text-[#C9A96E]" />
                        <span>{cert.rating.toFixed(1)} / 5.0</span>
                      </>
                    ) : (
                      <span>1:1 Live Swap</span>
                    )}
                  </span>
                </div>
                <div>
                  <span className="text-[10.5px] text-[#71717A] block">Verification</span>
                  <span className="text-[11px] font-mono font-semibold text-[#0D0D0F] mt-0.5 block truncate">
                    {cert.verificationHash}
                  </span>
                </div>
              </div>

              {/* Signature & Embossed Gold Seal Footer */}
              <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2 pt-4 mt-3.5 border-t border-[#F2EFE8]">
                <div className="text-center min-w-0">
                  <svg viewBox="0 0 110 26" className="w-18 h-5 mx-auto text-[#1A1A1D]" fill="none">
                    <path
                      d="M8 20 C18 7, 22 22, 32 10 C39 18, 46 6, 56 15 C66 12, 82 11, 102 12"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                    />
                  </svg>
                  <div className="h-px bg-[#E2DDD2] w-full mb-1" />
                  <p className="text-[10.5px] font-semibold text-[#0D0D0F] truncate">
                    {cert.mentor.name}
                  </p>
                  <p className="text-[9.5px] text-[#71717A] truncate">Session Mentor</p>
                </div>

                {/* Central Gold Medallion Seal */}
                <div className="flex flex-col items-center shrink-0 px-1">
                  <div className="w-11 h-11 rounded-full bg-[#C9A96E] p-[3px] shadow-xs flex items-center justify-center">
                    <div className="w-full h-full rounded-full bg-[#0D0D0F] border border-[#C9A96E]/80 flex flex-col items-center justify-center">
                      <Check className="w-3.5 h-3.5 text-[#F7F4EE]" strokeWidth={2.5} />
                      <span className="text-[6px] font-bold tracking-wider text-[#C9A96E] leading-none mt-0.5">
                        VERIFIED
                      </span>
                    </div>
                  </div>
                </div>

                <div className="text-center min-w-0">
                  <svg viewBox="0 0 110 26" className="w-18 h-5 mx-auto text-[#1A1A1D]" fill="none">
                    <path
                      d="M10 18 C16 6, 26 22, 34 8 C42 20, 50 9, 64 14 C75 17, 86 9, 100 11"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                    />
                  </svg>
                  <div className="h-px bg-[#E2DDD2] w-full mb-1" />
                  <p className="text-[10.5px] font-semibold text-[#0D0D0F] truncate">
                    SwapSkill Board
                  </p>
                  <p className="text-[9.5px] text-[#71717A] truncate">Verification Authority</p>
                </div>
              </div>

              {/* Copyable Immutable Session Reference */}
              <div className="mt-3.5 pt-3 border-t border-[#F2EFE8] flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[10px] text-[#8E6F3A] font-medium block">
                    Credential Reference
                  </span>
                  <span className="text-[10.5px] font-mono text-[#71717A] truncate block">
                    {cert.sessionId}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleCopyId}
                  className="min-h-[36px] px-3 rounded-lg bg-[#F7F4EE] hover:bg-[#EFECE4] border border-[#E8E4DB] text-[11.5px] font-medium text-[#0D0D0F] inline-flex items-center gap-1.5 transition cursor-pointer shrink-0 active:scale-95 whitespace-nowrap"
                >
                  {copiedKey === "id" ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-[#71717A]" />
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
          className="px-4 sm:px-5 pt-3 border-t border-[#EFECE4] bg-[#FFFFFF] flex flex-col gap-2 shrink-0"
          style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 14px)" }}
        >
          {downloadStatus?.detail && (
            <p
              className={`text-[11.5px] text-center font-medium ${
                downloadStatus.type === "error" ? "text-rose-600" : "text-emerald-700"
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
              className="flex-1 min-h-[46px] px-4 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] active:scale-[0.98] text-[#F7F4EE] text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 transition cursor-pointer whitespace-nowrap disabled:opacity-60"
            >
              {downloadingPdf ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#C9A96E]" />
              ) : downloadStatus?.type === "success" ? (
                <Check className="w-4 h-4 text-emerald-400" strokeWidth={2.4} />
              ) : (
                <Download className="w-4 h-4 text-[#C9A96E]" strokeWidth={2.2} />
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
                className="flex-1 sm:flex-initial min-h-[46px] px-3.5 rounded-xl bg-[#FFFFFF] hover:bg-[#FAF8F4] active:scale-[0.98] border border-[#E2DDD2] text-[#0D0D0F] text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 transition whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5 text-[#0A66C2]" strokeWidth={2.2} />
                <span>Add to LinkedIn</span>
              </a>

              <button
                id="share-certificate-btn"
                type="button"
                onClick={handleShareCertificate}
                disabled={sharingPdf}
                className="min-h-[46px] px-3.5 rounded-xl bg-[#F7F4EE] hover:bg-[#EFECE4] active:scale-[0.98] border border-[#E8E4DB] text-[#0D0D0F] text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer whitespace-nowrap disabled:opacity-60"
              >
                {copiedKey === "share" ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-700" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Share2 className="w-3.5 h-3.5 text-[#52525B]" />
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
