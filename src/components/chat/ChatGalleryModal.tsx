import React, { useState, useMemo, useEffect } from "react";
import {
  X,
  Image as ImageIcon,
  FileText,
  Link2,
  Download,
  ExternalLink,
  Search,
  Play,
  ArrowUpRight,
  Loader2,
  Check,
} from "lucide-react";
import { sanitizeUrl } from "../../utils/urlSecurity";
import {
  sanitizeDownloadFilename,
  triggerDirectFileDownload,
} from "../../utils/fileDownload";
import { extractAllUrls, getLinkMetadata } from "../../utils/linkPreview";

export interface GalleryMessageItem {
  id: string;
  senderId: string;
  text?: string;
  imageUrl?: string;
  videoUrl?: string;
  fileUrl?: string;
  fileName?: string;
  fileSize?: number;
  timestamp?: any;
  isViewOnce?: boolean;
  viewMode?: "view_once" | "allow_replay" | "keep_in_chat";
}

interface ChatGalleryModalProps {
  isOpen: boolean;
  messages: GalleryMessageItem[];
  partnerName?: string;
  onSelectMessage?: (msgId: string) => void;
  onClose: () => void;
}

export const ChatGalleryModal: React.FC<ChatGalleryModalProps> = ({
  isOpen,
  messages,
  partnerName = "Contact",
  onSelectMessage,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<"media" | "docs" | "links">("media");
  const [searchQuery, setSearchQuery] = useState("");
  const [previewItem, setPreviewItem] = useState<{
    id: string;
    url: string;
    type: "image" | "video";
    timestamp?: any;
  } | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [downloadedKey, setDownloadedKey] = useState<string | null>(null);

  const handleDirectDownload = (key: string, url?: string | null, fileName?: string | null) => {
    if (!url) return;
    void triggerDirectFileDownload(url, fileName, {
      onStart: () => setDownloadingKey(key),
      onSuccess: () => {
        setDownloadingKey((curr) => (curr === key ? null : curr));
        setDownloadedKey(key);
        setTimeout(() => {
          setDownloadedKey((curr) => (curr === key ? null : curr));
        }, 2200);
      },
      onError: () => {
        setDownloadingKey((curr) => (curr === key ? null : curr));
      },
    });
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (previewItem) setPreviewItem(null);
        else onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen, previewItem, onClose]);

  // 1. Media List (ONLY permanent Keep-in-Chat Photos & Videos — strictly exclude View Once & Allow Replay)
  const mediaItems = useMemo(() => {
    return messages
      .filter(
        (m) =>
          !m.isViewOnce &&
          m.viewMode !== "view_once" &&
          m.viewMode !== "allow_replay" &&
          Boolean(m.imageUrl || m.videoUrl)
      )
      .map((m) => ({
        id: m.id,
        url: (m.videoUrl || m.imageUrl)!,
        type: (m.videoUrl ? "video" : "image") as "image" | "video",
        timestamp: m.timestamp,
      }));
  }, [messages]);

  // 2. Documents List
  const docItems = useMemo(() => {
    return messages
      .filter((m) => Boolean(m.fileUrl))
      .map((m) => ({
        id: m.id,
        url: m.fileUrl!,
        name: m.fileName || "document",
        size: m.fileSize || 0,
        timestamp: m.timestamp,
      }));
  }, [messages]);

  // 3. Links List
  const linkItems = useMemo(() => {
    const list: { id: string; url: string; timestamp: any }[] = [];
    messages.forEach((m) => {
      if (m.text) {
        const urls = extractAllUrls(m.text);
        urls.forEach((u) => {
          list.push({ id: m.id, url: u, timestamp: m.timestamp });
        });
      }
    });
    return list;
  }, [messages]);

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return docItems;
    return docItems.filter((d) => d.name.toLowerCase().includes(q));
  }, [docItems, searchQuery]);

  const filteredLinks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return linkItems;
    return linkItems.filter((l) => l.url.toLowerCase().includes(q));
  }, [linkItems, searchQuery]);

  if (!isOpen) return null;

  const formatItemDate = (ts: any) => {
    if (!ts) return "";
    try {
      let d: Date | null = null;
      if (typeof ts === "number") d = new Date(ts);
      else if (ts?.toDate) d = ts.toDate();
      else if (ts?.seconds !== undefined) d = new Date(ts.seconds * 1000);
      else if (ts instanceof Date) d = ts;
      else if (typeof ts === "string") {
        const p = Date.parse(ts);
        if (!isNaN(p)) d = new Date(p);
      }
      if (!d || isNaN(d.getTime())) return "";
      return d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
    } catch {
      return "";
    }
  };

  const formatFileSize = (bytes: number) => {
    if (!bytes) return "Document";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const getFileExtensionLabel = (name: string) => {
    const clean = name.trim();
    const dot = clean.lastIndexOf(".");
    if (dot > 0 && dot < clean.length - 1) {
      return clean.slice(dot + 1, dot + 5).toUpperCase();
    }
    return "FILE";
  };

  const showSearchInput =
    (activeTab === "docs" && docItems.length > 0) ||
    (activeTab === "links" && linkItems.length > 0);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Shared Content"
      className="fixed inset-0 z-[120] bg-[#0D0D0F]/55 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4 select-none animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-xl bg-[#F7F4EE] dark:bg-[#121316] text-[#0D0D0F] dark:text-[#F7F4EE] border-t sm:border border-[#E8E4DB] dark:border-neutral-800 rounded-t-[28px] sm:rounded-[28px] overflow-hidden shadow-[0_24px_70px_rgba(13,13,15,0.22)] flex flex-col h-[86dvh] sm:h-[82vh] max-h-[720px]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile Sheet Grabber */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-1 bg-[#FFFFFF] dark:bg-[#17181C]">
          <div className="w-9 h-1 rounded-full bg-[#D8D2C5] dark:bg-neutral-700" />
        </div>

        {/* Header */}
        <div className="px-5 pt-2.5 sm:pt-4 pb-3 bg-[#FFFFFF] dark:bg-[#17181C] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h3 className="text-[17px] font-bold text-[#0D0D0F] dark:text-white tracking-tight leading-snug">
              Shared Content
            </h3>
            <p className="text-[12px] text-[#71717A] dark:text-zinc-400 truncate mt-0.5">
              Media, docs & links with {partnerName}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-10 h-10 -mr-1 rounded-full hover:bg-[#F7F4EE] dark:hover:bg-neutral-800 active:scale-95 text-[#52525B] dark:text-zinc-300 hover:text-[#0D0D0F] dark:hover:text-white flex items-center justify-center transition cursor-pointer shrink-0"
            aria-label="Close shared content"
          >
            <X size={18} />
          </button>
        </div>

        {/* Editorial Underline Tab Switcher */}
        <nav
          aria-label="Shared content categories"
          className="grid grid-cols-3 bg-[#FFFFFF] dark:bg-[#17181C] border-b border-[#E8E4DB] dark:border-neutral-800 px-3 shrink-0"
        >
          {(
            [
              { key: "media", label: "Media", count: mediaItems.length, Icon: ImageIcon },
              { key: "docs", label: "Docs", count: docItems.length, Icon: FileText },
              { key: "links", label: "Links", count: linkItems.length, Icon: Link2 },
            ] as const
          ).map(({ key, label, count, Icon }) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setActiveTab(key);
                  setSearchQuery("");
                }}
                className={`min-h-[44px] flex items-center justify-center gap-1.5 text-[13px] font-semibold border-b-2 transition cursor-pointer ${
                  active
                    ? "border-[#0D0D0F] dark:border-[#C9A96E] text-[#0D0D0F] dark:text-white"
                    : "border-transparent text-[#71717A] dark:text-zinc-400 hover:text-[#0D0D0F] dark:hover:text-white"
                }`}
              >
                <Icon
                  size={15}
                  className={active ? "text-[#9A7A42] dark:text-[#C9A96E]" : "opacity-80"}
                />
                <span>{label}</span>
                <span
                  className={`text-[11.5px] font-medium tabular-nums ${
                    active ? "text-[#71717A] dark:text-zinc-300" : "text-[#A1A1AA] dark:text-zinc-500"
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </nav>

        {/* Clean Search Input for Docs & Links */}
        {showSearchInput && (
          <div className="px-4 pt-3 pb-1 shrink-0">
            <div className="relative flex items-center">
              <Search
                size={14}
                className="absolute left-3.5 text-[#71717A] dark:text-zinc-500 pointer-events-none"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={activeTab === "docs" ? "Search documents..." : "Search shared links..."}
                className="w-full h-10 pl-9 pr-9 rounded-xl bg-[#FFFFFF] dark:bg-[#1A1B20] border border-[#E8E4DB] dark:border-neutral-800 text-[13px] text-[#0D0D0F] dark:text-white placeholder-[#71717A] dark:placeholder-zinc-500 focus:outline-none focus:border-[#0D0D0F] dark:focus:border-[#C9A96E] transition"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 w-7 h-7 rounded-full bg-[#F2EFE8] dark:bg-neutral-800 flex items-center justify-center text-[#71717A] hover:text-[#0D0D0F] dark:hover:text-white transition cursor-pointer"
                  aria-label="Clear search"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Tab Content Panels */}
        <div
          className="p-4 overflow-y-auto flex-1 scrollbar-none"
          style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 20px)" }}
        >
          {/* 1. MEDIA TAB */}
          {activeTab === "media" &&
            (mediaItems.length === 0 ? (
              <div className="bg-[#FFFFFF] dark:bg-[#17181C] border border-[#E8E4DB] dark:border-neutral-800 rounded-2xl py-14 px-6 flex flex-col items-center justify-center text-center mt-1">
                <div className="w-12 h-12 rounded-full bg-[#F7F4EE] dark:bg-neutral-800 border border-[#E8E4DB] dark:border-neutral-700 flex items-center justify-center mb-3">
                  <ImageIcon size={20} className="text-[#9A7A42] dark:text-[#C9A96E]" />
                </div>
                <p className="text-[14px] font-semibold text-[#0D0D0F] dark:text-white">
                  No shared media yet
                </p>
                <p className="text-[12.5px] text-[#71717A] dark:text-zinc-400 mt-1 max-w-xs">
                  Photos and videos shared in this conversation will appear here.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                {mediaItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setPreviewItem(item)}
                    className="group relative aspect-square rounded-xl overflow-hidden bg-[#EAE5DA] dark:bg-neutral-900 border border-[#E8E4DB] dark:border-neutral-800 hover:border-[#C9A96E] transition cursor-pointer active:scale-[0.98]"
                  >
                    {item.type === "video" ? (
                      <>
                        <video
                          src={item.url}
                          muted
                          playsInline
                          preload="metadata"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                        />
                        <div className="absolute inset-0 flex items-center justify-center bg-[#0D0D0F]/25">
                          <div className="w-9 h-9 rounded-full bg-[#0D0D0F]/75 backdrop-blur-sm border border-white/25 flex items-center justify-center text-[#F7F4EE] shadow-sm">
                            <Play size={14} className="fill-current ml-0.5" />
                          </div>
                        </div>
                      </>
                    ) : (
                      <>
                        <img
                          src={item.url}
                          alt="Shared media"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                          loading="lazy"
                        />
                        <div className="absolute inset-0 bg-[#0D0D0F]/20 opacity-0 group-hover:opacity-100 transition-opacity" />
                      </>
                    )}
                  </button>
                ))}
              </div>
            ))}

          {/* 2. DOCS TAB */}
          {activeTab === "docs" &&
            (docItems.length === 0 ? (
              <div className="bg-[#FFFFFF] dark:bg-[#17181C] border border-[#E8E4DB] dark:border-neutral-800 rounded-2xl py-14 px-6 flex flex-col items-center justify-center text-center mt-1">
                <div className="w-12 h-12 rounded-full bg-[#F7F4EE] dark:bg-neutral-800 border border-[#E8E4DB] dark:border-neutral-700 flex items-center justify-center mb-3">
                  <FileText size={20} className="text-[#9A7A42] dark:text-[#C9A96E]" />
                </div>
                <p className="text-[14px] font-semibold text-[#0D0D0F] dark:text-white">
                  No documents shared yet
                </p>
                <p className="text-[12.5px] text-[#71717A] dark:text-zinc-400 mt-1 max-w-xs">
                  PDFs, code files, and documents sent in chat will show up here for quick download.
                </p>
              </div>
            ) : filteredDocs.length === 0 ? (
              <div className="bg-[#FFFFFF] dark:bg-[#17181C] border border-[#E8E4DB] dark:border-neutral-800 rounded-2xl py-10 px-6 text-center">
                <p className="text-[13.5px] font-semibold text-[#0D0D0F] dark:text-white">
                  No matching documents
                </p>
                <p className="text-[12px] text-[#71717A] dark:text-zinc-400 mt-1">
                  Try a different filename.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredDocs.map((doc) => {
                  const safeName = sanitizeDownloadFilename(doc.name, "document");
                  const docKey = `gallery_doc_${doc.id}`;
                  const isDownloading = downloadingKey === docKey;
                  const isDownloaded = downloadedKey === docKey;
                  const dateLabel = formatItemDate(doc.timestamp);
                  const extLabel = getFileExtensionLabel(doc.name);

                  return (
                    <button
                      type="button"
                      key={doc.id}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        handleDirectDownload(docKey, doc.url, safeName);
                      }}
                      disabled={isDownloading}
                      className="group w-full p-3.5 rounded-2xl bg-[#FFFFFF] dark:bg-[#17181C] hover:bg-[#FAF8F4] dark:hover:bg-[#1D1F25] border border-[#E8E4DB] dark:border-neutral-800 hover:border-[#D8D2C5] dark:hover:border-neutral-700 flex items-center justify-between gap-3 transition shadow-2xs active:scale-[0.99] text-left cursor-pointer"
                      title={`Download ${safeName}`}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="w-11 h-11 rounded-xl bg-[#F7F4EE] dark:bg-[#C9A96E]/12 border border-[#E8E4DB] dark:border-[#C9A96E]/25 flex flex-col items-center justify-center shrink-0">
                          <FileText size={16} className="text-[#9A7A42] dark:text-[#C9A96E]" />
                          <span className="text-[8.5px] font-bold tracking-wider text-[#71717A] dark:text-[#C9A96E] mt-0.5 leading-none">
                            {extLabel}
                          </span>
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-[13.5px] font-semibold text-[#0D0D0F] dark:text-white group-hover:text-[#9A7A42] dark:group-hover:text-[#C9A96E] transition-colors truncate">
                            {doc.name}
                          </p>
                          <p className="text-[11.5px] text-[#71717A] dark:text-zinc-400 tabular-nums mt-0.5 truncate">
                            {isDownloading
                              ? "Downloading..."
                              : isDownloaded
                              ? "Saved to Downloads"
                              : `${formatFileSize(doc.size)}${dateLabel ? ` · ${dateLabel}` : ""}`}
                          </p>
                        </div>
                      </div>

                      <span className="w-9 h-9 rounded-full group-hover:bg-[#F7F4EE] dark:group-hover:bg-neutral-800 text-[#71717A] dark:text-zinc-400 group-hover:text-[#0D0D0F] dark:group-hover:text-white flex items-center justify-center transition shrink-0">
                        {isDownloading ? (
                          <Loader2 size={16} className="animate-spin" />
                        ) : isDownloaded ? (
                          <Check size={16} className="text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Download size={16} />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}

          {/* 3. LINKS TAB */}
          {activeTab === "links" &&
            (linkItems.length === 0 ? (
              <div className="bg-[#FFFFFF] dark:bg-[#17181C] border border-[#E8E4DB] dark:border-neutral-800 rounded-2xl py-14 px-6 flex flex-col items-center justify-center text-center mt-1">
                <div className="w-12 h-12 rounded-full bg-[#F7F4EE] dark:bg-neutral-800 border border-[#E8E4DB] dark:border-neutral-700 flex items-center justify-center mb-3">
                  <Link2 size={20} className="text-[#9A7A42] dark:text-[#C9A96E]" />
                </div>
                <p className="text-[14px] font-semibold text-[#0D0D0F] dark:text-white">
                  No links shared yet
                </p>
                <p className="text-[12.5px] text-[#71717A] dark:text-zinc-400 mt-1 max-w-xs">
                  Websites, GitHub repos, and portfolio links shared in chat will appear here.
                </p>
              </div>
            ) : filteredLinks.length === 0 ? (
              <div className="bg-[#FFFFFF] dark:bg-[#17181C] border border-[#E8E4DB] dark:border-neutral-800 rounded-2xl py-10 px-6 text-center">
                <p className="text-[13.5px] font-semibold text-[#0D0D0F] dark:text-white">
                  No matching links
                </p>
                <p className="text-[12px] text-[#71717A] dark:text-zinc-400 mt-1">
                  Try searching another domain or keyword.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredLinks.map((item, idx) => {
                  const meta = getLinkMetadata(item.url);
                  const dateLabel = formatItemDate(item.timestamp);
                  const safeLink = sanitizeUrl(meta.url);

                  return (
                    <a
                      key={`${item.id}_${idx}`}
                      href={safeLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="group p-3.5 rounded-2xl bg-[#FFFFFF] dark:bg-[#17181C] hover:bg-[#FAF8F4] dark:hover:bg-[#1D1F25] border border-[#E8E4DB] dark:border-neutral-800 hover:border-[#D8D2C5] dark:hover:border-neutral-700 flex items-center justify-between gap-3 transition shadow-2xs no-underline"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="w-10 h-10 rounded-xl bg-[#F7F4EE] dark:bg-[#C9A96E]/12 border border-[#E8E4DB] dark:border-[#C9A96E]/25 flex items-center justify-center shrink-0">
                          <Link2 size={16} className="text-[#9A7A42] dark:text-[#C9A96E]" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-[11.5px] font-medium text-[#9A7A42] dark:text-[#C9A96E] truncate">
                            {meta.domain}
                            {dateLabel ? (
                              <span className="text-[#71717A] dark:text-zinc-500"> · {dateLabel}</span>
                            ) : null}
                          </p>
                          <p className="text-[13.5px] font-semibold text-[#0D0D0F] dark:text-white group-hover:text-[#9A7A42] dark:group-hover:text-[#C9A96E] transition-colors truncate mt-0.5">
                            {meta.title}
                          </p>
                          <p className="text-[11.5px] text-[#71717A] dark:text-zinc-400 truncate mt-0.5">
                            {meta.url}
                          </p>
                        </div>
                      </div>

                      <span className="w-9 h-9 rounded-full group-hover:bg-[#F7F4EE] dark:group-hover:bg-neutral-800 text-[#71717A] dark:text-zinc-400 group-hover:text-[#0D0D0F] dark:group-hover:text-white flex items-center justify-center shrink-0 transition">
                        <ExternalLink size={15} />
                      </span>
                    </a>
                  );
                })}
              </div>
            ))}
        </div>

        {/* Fullscreen Photo/Video Preview Overlay with Mobile Download */}
        {previewItem && (
          <div
            className="fixed inset-0 z-[130] bg-[#0D0D0F]/95 flex flex-col items-center justify-center p-4 animate-fade-in select-none"
            onClick={() => setPreviewItem(null)}
          >
            <button
              type="button"
              onClick={() => setPreviewItem(null)}
              className="absolute top-5 right-5 w-11 h-11 rounded-full bg-white/10 hover:bg-white/20 active:scale-95 text-white flex items-center justify-center transition cursor-pointer z-10"
              aria-label="Close fullscreen preview"
            >
              <X size={20} />
            </button>

            <div className="max-w-4xl w-full flex items-center justify-center" onClick={(e) => e.stopPropagation()}>
              {previewItem.type === "video" ? (
                <video
                  src={previewItem.url}
                  controls
                  autoPlay
                  playsInline
                  className="max-w-full max-h-[75vh] rounded-2xl shadow-2xl border border-white/10"
                />
              ) : (
                <img
                  src={previewItem.url}
                  alt="Full preview"
                  className="max-w-full max-h-[75vh] rounded-2xl object-contain shadow-2xl border border-white/10"
                />
              )}
            </div>

            <div
              className="mt-5 flex items-center gap-2.5"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  handleDirectDownload(
                    `gallery_preview_${previewItem.id}`,
                    previewItem.url,
                    previewItem.type === "video" ? "shared_video.mp4" : "shared_photo"
                  );
                }}
                disabled={downloadingKey === `gallery_preview_${previewItem.id}`}
                className="h-11 px-4 rounded-xl bg-[#FFFFFF] text-[#0D0D0F] text-[13px] font-semibold inline-flex items-center gap-2 shadow-lg hover:bg-[#F7F4EE] transition cursor-pointer disabled:opacity-75"
              >
                {downloadingKey === `gallery_preview_${previewItem.id}` ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : downloadedKey === `gallery_preview_${previewItem.id}` ? (
                  <Check size={15} className="text-[#9A7A42]" />
                ) : (
                  <Download size={15} />
                )}
                <span>
                  {downloadingKey === `gallery_preview_${previewItem.id}`
                    ? "Downloading..."
                    : downloadedKey === `gallery_preview_${previewItem.id}`
                    ? "Saved"
                    : `Download ${previewItem.type === "video" ? "Video" : "Photo"}`}
                </span>
              </button>

              {onSelectMessage && (
                <button
                  type="button"
                  onClick={() => {
                    const targetId = previewItem.id;
                    setPreviewItem(null);
                    onClose();
                    onSelectMessage(targetId);
                  }}
                  className="h-11 px-4 rounded-xl bg-white/12 hover:bg-white/20 border border-white/15 text-white text-[13px] font-medium inline-flex items-center gap-1.5 transition cursor-pointer"
                >
                  <span>View in chat</span>
                  <ArrowUpRight size={15} />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default ChatGalleryModal;
