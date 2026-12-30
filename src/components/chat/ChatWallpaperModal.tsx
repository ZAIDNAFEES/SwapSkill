import React, { useState, useMemo, useRef, useEffect } from "react";
import {
  Check,
  X,
  Image as ImageIcon,
  RotateCcw,
  ChevronRight,
  SlidersHorizontal,
} from "lucide-react";
import { safeLocalStorage } from "../../utils/safeStorage";
import { optimizeImage } from "../../utils/imageCompressor";
import {
  ChatWallpaperThemePalette,
  computeSyncChatWallpaperPalette,
  extractPaletteFromWallpaperImage,
} from "../../utils/chatWallpaperTheme";

import { WALLPAPER_PRESETS, type WallpaperPreset } from "./wallpaperPresets";
export { WALLPAPER_PRESETS, type WallpaperPreset };


export interface ChatWallpaperModalProps {
  isOpen: boolean;
  chatId: string;
  currentUserId?: string;
  currentWallpaperId: string;
  currentCustomUrl?: string | null;
  currentDim?: number;
  currentBlur?: boolean;
  onSelectWallpaper: (presetId: string, customUrl?: string, dim?: number, blur?: boolean) => void;
  onClose: () => void;
}

export const ChatWallpaperModal: React.FC<ChatWallpaperModalProps> = ({
  isOpen,
  chatId,
  currentWallpaperId,
  currentCustomUrl,
  currentDim = 0.35,
  currentBlur = false,
  onSelectWallpaper,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [selectedId, setSelectedId] = useState<string>(currentWallpaperId || "default");
  const [customImageUrl, setCustomImageUrl] = useState<string | null>(() => {
    return currentCustomUrl || safeLocalStorage.getItem(`swapskill_custom_wallpaper_${chatId}`) || null;
  });
  const [dimming, setDimming] = useState<number>(() => {
    const saved = safeLocalStorage.getItem(`swapskill_wallpaper_dim_${chatId}`);
    return saved ? parseFloat(saved) : typeof currentDim === "number" ? currentDim : 0.35;
  });
  const [isBlur, setIsBlur] = useState<boolean>(() => {
    const saved = safeLocalStorage.getItem(`swapskill_wallpaper_blur_${chatId}`);
    return saved ? saved === "true" : Boolean(currentBlur);
  });
  const [activeCategory, setActiveCategory] = useState<string>("all");
  const [showAdjustments, setShowAdjustments] = useState<boolean>(false);
  const [uploadError, setUploadError] = useState<string>("");
  const [isProcessing, setIsProcessing] = useState<boolean>(false);

  useEffect(() => {
    if (isOpen) {
      if (currentWallpaperId) setSelectedId(currentWallpaperId);
      if (currentCustomUrl) setCustomImageUrl(currentCustomUrl);
      if (typeof currentDim === "number") setDimming(currentDim);
      if (typeof currentBlur === "boolean") setIsBlur(currentBlur);
    }
  }, [isOpen, currentWallpaperId, currentCustomUrl, currentDim, currentBlur]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  const activePreset = useMemo(() => {
    if (selectedId === "custom" && customImageUrl) {
      return {
        id: "custom",
        name: "Custom Photo",
        category: "minimal" as const,
        description: "From your gallery",
        previewBg: "bg-[#0D0D0F]",
        imageUrl: customImageUrl,
        backgroundColor: "#0D0D10",
        textColor: "text-zinc-100",
        backgroundSize: "cover",
        backgroundPosition: "center",
        backgroundRepeat: "no-repeat",
      };
    }
    return WALLPAPER_PRESETS.find((p) => p.id === selectedId) || WALLPAPER_PRESETS[0];
  }, [selectedId, customImageUrl]);

  const isPreviewAppDark =
    typeof document !== "undefined" && document.documentElement.classList.contains("dark");
  const syncPreviewPalette = useMemo(
    () => computeSyncChatWallpaperPalette(activePreset, dimming, isPreviewAppDark),
    [activePreset, dimming, isPreviewAppDark]
  );
  const [asyncPreviewPalette, setAsyncPreviewPalette] =
    useState<ChatWallpaperThemePalette | null>(null);

  useEffect(() => {
    if (!isOpen || !activePreset?.imageUrl) {
      setAsyncPreviewPalette(null);
      return;
    }
    let cancelled = false;
    extractPaletteFromWallpaperImage(activePreset, dimming, isPreviewAppDark).then((res) => {
      if (!cancelled) setAsyncPreviewPalette(res);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, activePreset, dimming, isPreviewAppDark]);

  const previewPalette =
    asyncPreviewPalette && asyncPreviewPalette.key === syncPreviewPalette.key
      ? asyncPreviewPalette
      : syncPreviewPalette;

  const filteredPresets = useMemo(() => {
    if (activeCategory === "all") return WALLPAPER_PRESETS;
    return WALLPAPER_PRESETS.filter((p) => p.category === activeCategory);
  }, [activeCategory]);

  if (!isOpen) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadError("");
    setIsProcessing(true);

    try {
      if (!file.type.startsWith("image/")) {
        setUploadError("Please select a valid image file (JPG, PNG, or WebP).");
        setIsProcessing(false);
        return;
      }

      const optimizedBlob = await optimizeImage(file, {
        maxWidth: 1280,
        maxHeight: 1280,
        quality: 0.82,
        outputFormat: "image/webp",
      });

      const reader = new FileReader();
      reader.onload = () => {
        const resultUrl = reader.result as string;
        setCustomImageUrl(resultUrl);
        setSelectedId("custom");
        setIsProcessing(false);
      };
      reader.onerror = () => {
        setUploadError("Could not read image file. Please try another photo.");
        setIsProcessing(false);
      };
      reader.readAsDataURL(optimizedBlob);
    } catch (err) {
      console.error("Gallery wallpaper upload error:", err);
      setUploadError("Failed to process photo from gallery.");
      setIsProcessing(false);
    }
  };

  const handleApply = () => {
    onSelectWallpaper(selectedId, customImageUrl || undefined, dimming, isBlur);

    safeLocalStorage.setItem(`swapskill_wallpaper_${chatId}`, selectedId);
    safeLocalStorage.setItem(`swapskill_wallpaper_dim_${chatId}`, dimming.toString());
    safeLocalStorage.setItem(`swapskill_wallpaper_blur_${chatId}`, isBlur ? "true" : "false");

    if (selectedId === "custom" && customImageUrl) {
      safeLocalStorage.setItem(`swapskill_custom_wallpaper_${chatId}`, customImageUrl);
    }

    onClose();
  };

  const handleResetToDefault = () => {
    setSelectedId("default");
    setDimming(0.35);
    setIsBlur(false);
  };

  const categories = [
    { id: "all", label: "All" },
    { id: "pinterest", label: "Pinterest" },
    { id: "auras", label: "Auras" },
    { id: "coquette", label: "Coquette" },
    { id: "celestial", label: "Celestial" },
    { id: "minimal", label: "Minimal" },
  ];

  const isDefaultSelected = selectedId === "default" && dimming === 0.35 && !isBlur;
  const hasPhotoDim = Boolean(activePreset.imageUrl);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Chat Wallpaper"
      className="fixed inset-0 z-[125] bg-[#1B4370]/60 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4 select-none font-sans animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-[440px] bg-[#F7F9FC] dark:bg-[#1C1D1B] text-[#15202E] dark:text-[#F4F6FB] border-t sm:border border-[#E2E8F0] dark:border-neutral-800 rounded-t-[28px] sm:rounded-[28px] overflow-hidden shadow-[0_24px_70px_rgba(27,67,112,0.24)] flex flex-col h-[88dvh] sm:h-[85vh] max-h-[760px]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Hidden Gallery Input */}
        <input
          type="file"
          ref={fileInputRef}
          onChange={handleFileChange}
          accept="image/*"
          className="hidden"
        />

        {/* Mobile Sheet Handle */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-1 bg-[#FFFFFF] dark:bg-[#222320]">
          <div className="w-9 h-1 rounded-full bg-[#CBD5E1] dark:bg-neutral-700" />
        </div>

        {/* Clean Sheet Header */}
        <div className="px-4 pt-1.5 sm:pt-3.5 pb-3 bg-[#FFFFFF] dark:bg-[#222320] border-b border-[#E2E8F0] dark:border-neutral-800 grid grid-cols-[1fr_auto_1fr] items-center shrink-0">
          <div className="justify-self-start">
            <button
              type="button"
              onClick={handleResetToDefault}
              disabled={isDefaultSelected}
              className="ss-btn ss-btn-tertiary ss-btn-sm -ml-1"
              title="Reset to default wallpaper"
            >
              <RotateCcw size={13.5} />
              <span>Reset</span>
            </button>
          </div>

          <h3 className="font-display text-[16px] font-bold text-[#15202E] dark:text-white tracking-tight text-center">
            Wallpaper
          </h3>

          <div className="justify-self-end">
            <button
              type="button"
              onClick={onClose}
              className="ss-btn ss-btn-tertiary ss-btn-icon -mr-1"
              aria-label="Close wallpaper picker"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-4 pt-3.5 pb-4 space-y-3.5 scrollbar-none">
          {/* Sleek Compact Live Preview + Split Action Toolbar */}
          <div className="bg-[#FFFFFF] dark:bg-[#222320] border border-[#E2E8F0] dark:border-neutral-800 rounded-2xl overflow-hidden shadow-2xs">
            <div className="relative h-[120px] flex flex-col justify-end p-3.5 overflow-hidden">
              <div
                className={`absolute inset-0 transition-all duration-300 ${activePreset.previewBg}`}
                style={{
                  backgroundImage: activePreset.imageUrl
                    ? `url("${activePreset.imageUrl}")`
                    : activePreset.patternSvg
                    ? activePreset.patternSvg
                    : activePreset.id === "default"
                    ? `url("data:image/svg+xml,%3Csvg width='120' height='120' viewBox='0 0 120 120' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%239C8A6E' stroke-width='1.1' stroke-opacity='0.18' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 25h16a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4h-8l-5 4v-4h-3a4 4 0 0 1-4-4v-8a4 4 0 0 1 4-4z'/%3E%3Cpath d='M75 20l25 8-12 12-13-20zm13 8l-8 7'/%3E%3Cpath d='M20 75a6 6 0 0 0 6 6h12a6 6 0 0 0 6-6v-12h-24v12zm18-6a3 3 0 0 1 3-3h1a3 3 0 0 1 3 3v2a3 3 0 0 1-3 3h-1a3 3 0 0 1-3-3z'/%3E%3Cpath d='M55 45l3 7 7 3-7 3-3 7-3-7-7-3 7-3z'/%3E%3C/g%3E%3C/svg%3E")`
                    : undefined,
                  backgroundSize:
                    activePreset.id === "default"
                      ? "120px 120px"
                      : activePreset.backgroundSize || (activePreset.imageUrl ? "cover" : undefined),
                  backgroundRepeat:
                    activePreset.id === "default"
                      ? "repeat"
                      : activePreset.backgroundRepeat || (activePreset.imageUrl ? "no-repeat" : "repeat"),
                  backgroundPosition: activePreset.backgroundPosition || "center",
                  backgroundColor:
                    activePreset.id === "default"
                      ? undefined
                      : activePreset.backgroundColor !== "transparent"
                      ? activePreset.backgroundColor
                      : undefined,
                  filter: isBlur ? "blur(6px)" : "none",
                  transform: isBlur ? "scale(1.06)" : "scale(1)",
                }}
              />

              {hasPhotoDim && (
                <div
                  className="absolute inset-0 bg-[#1B4370] transition-opacity duration-200"
                  style={{ opacity: dimming }}
                />
              )}

              {/* Realistic Minimal Conversation Snippet using Live Adaptive Palette */}
              <div className="relative z-10 flex flex-col gap-1.5 w-full">
                <div
                  style={{
                    background: previewPalette.recvBg,
                    color: previewPalette.recvText,
                    borderColor: previewPalette.recvBorder,
                    boxShadow: previewPalette.recvShadow,
                  }}
                  className="self-start max-w-[75%] px-3 py-1.5 rounded-2xl rounded-bl-sm backdrop-blur-md border text-[12px] leading-snug transition-all duration-200"
                >
                  Ready for our swap session?
                </div>
                <div
                  style={{
                    background: previewPalette.sentBg,
                    color: previewPalette.sentText,
                    borderColor: previewPalette.sentBorder,
                    boxShadow: previewPalette.sentShadow,
                  }}
                  className="self-end max-w-[75%] px-3 py-1.5 rounded-2xl rounded-br-sm backdrop-blur-md border text-[12px] leading-snug transition-all duration-200 flex items-center gap-1.5"
                >
                  <span>Joining right now.</span>
                  <span
                    style={{ color: previewPalette.sentTickRead }}
                    className="text-[10px] font-bold leading-none"
                  >
                    ✓✓
                  </span>
                </div>
              </div>
            </div>

            {/* Clean Split Action Bar */}
            <div className="grid grid-cols-2 border-t border-[#E2E8F0] dark:border-neutral-800 divide-x divide-[#E2E8F0] dark:divide-neutral-800">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isProcessing}
                className="min-h-[44px] px-3 flex items-center justify-center gap-2 hover:bg-[#EBF1F8] dark:hover:bg-white/[0.03] transition cursor-pointer text-[12.5px] font-medium text-[#15202E] dark:text-zinc-100"
              >
                {customImageUrl ? (
                  <img
                    src={customImageUrl}
                    alt="Uploaded"
                    className="w-5 h-5 rounded-md object-cover border border-[#E2E8F0] dark:border-neutral-700 shrink-0"
                  />
                ) : (
                  <ImageIcon size={15} className="text-[#15202E] dark:text-zinc-200 shrink-0" />
                )}
                <span className="truncate">
                  {isProcessing ? "Preparing..." : "Gallery photo"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setShowAdjustments((v) => !v)}
                className={`min-h-[44px] px-3 flex items-center justify-center gap-1.5 transition cursor-pointer text-[12.5px] font-medium ${
                  showAdjustments
                    ? "bg-[#EBF1F8] dark:bg-white/[0.04] text-[#15202E] dark:text-white"
                    : "hover:bg-[#EBF1F8] dark:hover:bg-white/[0.03] text-[#526275] dark:text-zinc-300"
                }`}
              >
                <SlidersHorizontal size={14} className="shrink-0" />
                <span>Adjust</span>
                <span className="text-[11px] text-[#526275] dark:text-zinc-400 tabular-nums">
                  {hasPhotoDim ? `${Math.round(dimming * 100)}%` : "Auto"}
                  {isBlur ? " · Blur" : ""}
                </span>
              </button>
            </div>

            {customImageUrl && selectedId !== "custom" && (
              <button
                type="button"
                onClick={() => setSelectedId("custom")}
                className="w-full min-h-[40px] px-3.5 border-t border-[#E2E8F0] dark:border-neutral-800 flex items-center justify-between text-[12px] font-medium text-[#15202E] dark:text-white hover:bg-[#EBF1F8] dark:hover:bg-white/[0.03] transition cursor-pointer"
              >
                <span>Use previously uploaded photo</span>
                <ChevronRight size={14} />
              </button>
            )}

            {showAdjustments && (
              <div className="px-3.5 py-3 border-t border-[#E2E8F0] dark:border-neutral-800 bg-[#EBF1F8] dark:bg-black/20 flex items-center gap-3">
                <span className="text-[12px] font-medium text-[#526275] dark:text-zinc-400 shrink-0">
                  Dim
                </span>
                <input
                  type="range"
                  min="0.10"
                  max="0.80"
                  step="0.05"
                  value={dimming}
                  disabled={!hasPhotoDim}
                  onChange={(e) => setDimming(parseFloat(e.target.value))}
                  className="flex-1 h-1.5 bg-[#EBF1F8] dark:bg-neutral-700 rounded-lg appearance-none cursor-pointer disabled:opacity-40 accent-[#15202E] dark:accent-white"
                />
                <span className="text-[11.5px] font-semibold tabular-nums text-[#15202E] dark:text-white w-9 text-right">
                  {hasPhotoDim ? `${Math.round(dimming * 100)}%` : "Auto"}
                </span>
                <button
                  type="button"
                  onClick={() => setIsBlur(!isBlur)}
                  className={`ss-btn ss-btn-sm shrink-0 ${
                    isBlur
                      ? "ss-btn-primary"
                      : "ss-btn-secondary"
                  }`}
                >
                  Blur
                </button>
              </div>
            )}
          </div>

          {uploadError && (
            <p className="text-[12px] text-[#B43C3A] dark:text-rose-400 px-3.5 py-2 rounded-xl bg-[#FBF3F2] dark:bg-rose-500/10 border border-[#EED6D5] dark:border-rose-500/20">
              {uploadError}
            </p>
          )}

          {/* Clean Full-Bleed Category Tabs (Zero Clipped Labels) */}
          <div className="-mx-4 px-4 flex items-center justify-between sm:justify-start sm:gap-5 overflow-x-auto border-b border-[#E2E8F0] dark:border-neutral-800 scrollbar-none">
            {categories.map((cat) => {
              const active = activeCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setActiveCategory(cat.id)}
                  className={`min-h-[40px] pb-2 pt-1 px-1 text-[13px] font-semibold whitespace-nowrap border-b-2 transition cursor-pointer shrink-0 ${
                    active
                      ? "border-[#1B4370] dark:border-[#E8D5B5] text-[#15202E] dark:text-white"
                      : "border-transparent text-[#526275] dark:text-zinc-400 hover:text-[#15202E] dark:hover:text-white"
                  }`}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>

          {/* Clean 3-Column Artwork Grid (Unobstructed Pure Wallpapers) */}
          <div className="grid grid-cols-3 gap-2.5 pb-1">
            {filteredPresets.map((preset) => {
              const isSelected = selectedId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setSelectedId(preset.id)}
                  className="group flex flex-col items-center text-center cursor-pointer focus:outline-none"
                >
                  <div
                    className={`relative w-full aspect-[4/5] rounded-2xl overflow-hidden transition-all duration-150 ${
                      isSelected
                        ? "ring-2 ring-[#1B4370] ring-offset-2 ring-offset-[#F7F9FC] dark:ring-[#E8D5B5] dark:ring-offset-[#1C1D1B]"
                        : "border border-[#E2E8F0] dark:border-neutral-800 group-hover:border-[#CBD5E1]"
                    }`}
                  >
                    <div
                      className={`absolute inset-0 ${preset.previewBg}`}
                      style={{
                        backgroundImage: preset.imageUrl
                          ? `url("${preset.imageUrl}")`
                          : preset.patternSvg
                          ? preset.patternSvg
                          : preset.id === "default"
                          ? `url("data:image/svg+xml,%3Csvg width='90' height='90' viewBox='0 0 120 120' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%239C8A6E' stroke-width='1.2' stroke-opacity='0.22' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 25h16a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4h-8l-5 4v-4h-3a4 4 0 0 1-4-4v-8a4 4 0 0 1 4-4z'/%3E%3Cpath d='M75 20l25 8-12 12-13-20zm13 8l-8 7'/%3E%3Cpath d='M55 45l3 7 7 3-7 3-3 7-3-7-7-3 7-3z'/%3E%3C/g%3E%3C/svg%3E")`
                          : undefined,
                        backgroundSize:
                          preset.id === "default"
                            ? "90px 90px"
                            : preset.backgroundSize || (preset.imageUrl ? "cover" : undefined),
                        backgroundRepeat:
                          preset.id === "default"
                            ? "repeat"
                            : preset.backgroundRepeat || (preset.imageUrl ? "no-repeat" : "repeat"),
                        backgroundPosition: preset.backgroundPosition || "center",
                        backgroundColor:
                          preset.id === "default"
                            ? undefined
                            : preset.backgroundColor !== "transparent"
                            ? preset.backgroundColor
                            : undefined,
                      }}
                    />

                    {isSelected && (
                      <div className="absolute top-2 right-2 w-5 h-5 rounded-full bg-[#1B4370] text-white flex items-center justify-center shadow-sm">
                        <Check size={11} strokeWidth={3} />
                      </div>
                    )}
                  </div>

                  <span
                    className={`mt-1.5 text-[11.5px] leading-tight line-clamp-1 w-full px-0.5 ${
                      isSelected
                        ? "font-semibold text-[#15202E] dark:text-white"
                        : "font-medium text-[#526275] dark:text-zinc-400"
                    }`}
                  >
                    {preset.name}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Clean Bottom Apply Bar */}
        <div
          className="px-4 pt-3 bg-[#FFFFFF] dark:bg-[#222320] border-t border-[#E2E8F0] dark:border-neutral-800 shrink-0"
          style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 14px)" }}
        >
          <button
            type="button"
            onClick={handleApply}
            className="w-full ss-btn ss-btn-primary ss-btn-lg !h-12 !rounded-2xl"
          >
            <span>Apply Wallpaper</span>
          </button>
          <p className="text-[11px] text-[#526275] dark:text-zinc-500 text-center mt-1.5">
            Synced for both participants in this chat
          </p>
        </div>
      </div>
    </div>
  );
};

export default ChatWallpaperModal;
