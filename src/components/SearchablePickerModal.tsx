import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, Search, X } from "lucide-react";
import { useElasticOverscroll } from "../hooks/useElasticOverscroll";

export interface PickerOption {
  value: string;
  label: string;
  prefix?: string;
  hint?: string;
}

interface SearchablePickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  searchPlaceholder?: string;
  options: PickerOption[];
  selectedValue?: string;
  selectedValues?: string[];
  multiSelect?: boolean;
  allOptionLabel?: string;
  onSelectSingle?: (option: PickerOption | null) => void;
  onToggleMulti?: (value: string) => void;
}

export default function SearchablePickerModal({
  isOpen,
  onClose,
  title,
  searchPlaceholder = "Search...",
  options,
  selectedValue = "",
  selectedValues = [],
  multiSelect = false,
  allOptionLabel,
  onSelectSingle,
  onToggleMulti,
}: SearchablePickerModalProps) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const listContentRef = useRef<HTMLDivElement>(null);

  useElasticOverscroll({
    scrollRef: listScrollRef,
    targetRef: listContentRef,
    allowTop: true,
    allowBottom: true,
    disabled: !isOpen,
    reattachKey: isOpen,
  });

  useEffect(() => {
    if (!isOpen) {
      setQuery("");
      return;
    }
    const t = setTimeout(() => {
      inputRef.current?.focus();
    }, 60);
    return () => clearTimeout(t);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.value.toLowerCase().includes(q) ||
        (opt.hint && opt.hint.toLowerCase().includes(q))
    );
  }, [options, query]);

  if (!isOpen) return null;

  const selectedLowerSet = new Set(selectedValues.map((v) => v.toLowerCase()));

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-ptr-ignore="true"
      onClick={onClose}
      className="fixed inset-0 z-[95] bg-[#1B4370]/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in font-sans"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md bg-[#FFFFFF] border border-[#E2E8F0] rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col max-h-[82dvh] overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 pt-4 pb-3 border-b border-[#E2E8F0] flex items-center justify-between gap-3 shrink-0">
          <h3 className="font-display text-[15px] font-bold text-[#15202E] tracking-tight">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="ss-btn ss-btn-tertiary ss-btn-icon-sm !rounded-full shrink-0"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Integrated Search Bar */}
        <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#EBF1F8] shrink-0">
          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-[#526275] absolute left-3.5 pointer-events-none" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              className="w-full h-10 pl-10 pr-9 rounded-xl bg-[#FFFFFF] border border-[#E2E8F0] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/15 text-sm text-[#15202E] placeholder:text-[#7B8A9C] outline-none transition"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="w-6 h-6 rounded-full bg-[#EBF1F8] hover:bg-[#EBF1F8] flex items-center justify-center text-[#526275] hover:text-[#15202E] absolute right-2.5 cursor-pointer transition"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Options List (A-Z) */}
        <div
          ref={listScrollRef}
          className="flex-1 overflow-y-auto mobile-scroll overscroll-y-contain"
          style={{ WebkitOverflowScrolling: "touch" }}
        >
          <div ref={listContentRef} className="divide-y divide-[#E2E8F0] w-full">
          {!multiSelect && allOptionLabel && !query.trim() && (
            <button
              type="button"
              onClick={() => {
                onSelectSingle?.(null);
                onClose();
              }}
              className={`w-full px-5 py-3 min-h-[46px] text-left flex items-center justify-between gap-3 text-[13.5px] transition cursor-pointer ${
                !selectedValue
                  ? "bg-[#EBF1F8] text-[#15202E] font-semibold"
                  : "text-[#15202E] hover:bg-[#EBF1F8]"
              }`}
            >
              <span>{allOptionLabel}</span>
              {!selectedValue && <Check className="w-4 h-4 text-[#15202E] shrink-0" />}
            </button>
          )}

          {filteredOptions.length > 0 ? (
            filteredOptions.map((opt) => {
              const isSelected = multiSelect
                ? selectedLowerSet.has(opt.value.toLowerCase()) || selectedLowerSet.has(opt.label.toLowerCase())
                : selectedValue.toLowerCase() === opt.value.toLowerCase() ||
                  selectedValue.toLowerCase() === opt.label.toLowerCase();

              return (
                <button
                  key={`${opt.value}-${opt.label}`}
                  type="button"
                  onClick={() => {
                    if (multiSelect) {
                      onToggleMulti?.(opt.value);
                    } else {
                      onSelectSingle?.(opt);
                      onClose();
                    }
                  }}
                  className={`w-full px-5 py-3 min-h-[46px] text-left flex items-center justify-between gap-3 text-[13.5px] transition cursor-pointer ${
                    isSelected
                      ? "bg-[#EBF1F8] text-[#15202E] font-semibold"
                      : "text-[#15202E] hover:bg-[#EBF1F8]"
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    {opt.prefix && <span className="text-base leading-none shrink-0 select-none">{opt.prefix}</span>}
                    <span className="truncate">{opt.label}</span>
                  </span>
                  {isSelected && <Check className="w-4 h-4 text-[#15202E] shrink-0" />}
                </button>
              );
            })
          ) : (
            <div className="py-12 px-5 text-center text-[13px] text-[#526275]">
              No matches found for &ldquo;{query.trim()}&rdquo;
            </div>
          )}
          </div>
        </div>

        {/* Multi-select Done Bar */}
        {multiSelect && (
          <div className="px-5 py-3 border-t border-[#E2E8F0] bg-[#FFFFFF] flex items-center justify-between gap-3 shrink-0 pb-safe">
            <span className="text-xs text-[#526275] tabular-nums">
              {selectedValues.length} selected
            </span>
            <button
              type="button"
              onClick={onClose}
              className="ss-btn ss-btn-primary ss-btn-sm !px-5"
            >
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
