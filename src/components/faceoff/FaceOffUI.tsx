import React from "react";
import { BadgeCheck, ChevronDown } from "lucide-react";
import { UserAvatar } from "../UserAvatar";
import type { UserProfile } from "../../types";

/**
 * SwapSkill Design Primitives for Skill Face-Off
 * Crisp Neutral Canvas (#FAFAFA), Pure Surfaces (#FFFFFF), Deep Charcoal (#111827),
 * Refined Navy Accent (#163A63), Cool Slate Neutrals (#4B5563 / #6B7280),
 * and Restrained Warm Brass (#A67C33) for championship highlights.
 */

export const FACEOFF_TOKENS = {
  canvas: "#FAFAFA",
  surface: "#FFFFFF",
  surfaceMuted: "#F4F5F7",
  surfaceSubtle: "#EAECEF",
  border: "#E5E7EB",
  borderStrong: "#D1D5DB",
  ink: "#111827",
  inkSecondary: "#4B5563",
  inkMuted: "#6B7280",
  accent: "#163A63",
  accentHover: "#0F2D4F",
  cobalt: "#163A63",
  cobaltSoft: "rgba(22,58,99,0.08)",
  positive: "#111827",
  negative: "#B91C1C",
  warning: "#A67C33",
} as const;

export interface FaceOffCardProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: "default" | "subtle" | "elevated";
  padding?: "none" | "sm" | "md" | "lg";
  interactive?: boolean;
}

export const FaceOffCard: React.FC<FaceOffCardProps> = ({
  variant = "default",
  padding = "md",
  interactive = false,
  className = "",
  children,
  ...rest
}) => {
  const variantClasses = {
    default:
      "bg-[#FFFFFF] border border-black/[0.07] shadow-[0_1px_4px_rgba(17,24,39,0.04)]",
    subtle: "bg-[#F4F5F7] border border-black/[0.06]",
    elevated:
      "bg-[#FFFFFF] border border-black/[0.08] shadow-[0_10px_28px_-12px_rgba(17,24,39,0.14)]",
  }[variant];

  const paddingClasses = {
    none: "",
    sm: "p-3.5",
    md: "p-4 sm:p-5",
    lg: "p-5 sm:p-6",
  }[padding];

  const interactiveClasses = interactive
    ? "transition-all duration-150 hover:border-black/[0.14] hover:shadow-[0_8px_22px_-10px_rgba(17,24,39,0.12)] active:scale-[0.995] active:bg-[#FAFAFA]"
    : "";

  return (
    <div
      className={`rounded-2xl ${variantClasses} ${paddingClasses} ${interactiveClasses} ${className}`}
      {...rest}
    >
      {children}
    </div>
  );
};

export interface FaceOffButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "accent" | "secondary" | "tertiary" | "ghost" | "glass" | "danger" | "destructive";
  size?: "sm" | "md" | "lg";
  fullWidth?: boolean;
}

export const FaceOffButton: React.FC<FaceOffButtonProps> = ({
  variant = "primary",
  size = "md",
  fullWidth = false,
  className = "",
  children,
  type = "button",
  ...rest
}) => {
  const variantClasses = {
    primary:
      "bg-[#163A63] text-[#FFFFFF] hover:bg-[#0F2D4F] border border-[#163A63] shadow-[0_2px_8px_-2px_rgba(22,58,99,0.32)]",
    accent:
      "bg-[#163A63] text-[#FFFFFF] hover:bg-[#0F2D4F] border border-[#163A63] shadow-[0_2px_8px_-2px_rgba(22,58,99,0.32)]",
    secondary:
      "bg-[#F3F4F6] text-[#111827] hover:bg-[#E5E7EB] border border-black/[0.06]",
    tertiary:
      "bg-transparent text-[#4B5563] hover:text-[#111827] hover:bg-[#F3F4F6] border border-transparent",
    ghost:
      "bg-transparent text-[#4B5563] hover:text-[#111827] hover:bg-[#F3F4F6] border border-transparent",
    glass:
      "bg-white/92 backdrop-blur-md text-[#111827] hover:bg-white border border-black/[0.08] shadow-[0_2px_8px_rgba(17,24,39,0.06)]",
    danger:
      "bg-[#FEF2F2] text-[#B91C1C] hover:bg-[#FEE2E2] border border-[#FECACA]",
    destructive:
      "bg-[#B91C1C] text-[#FFFFFF] hover:bg-[#991B1B] border border-[#B91C1C] shadow-[0_2px_8px_rgba(185,28,28,0.22)]",
  }[variant];

  const sizeClasses = {
    sm: "min-h-[38px] h-9.5 px-3.5 text-[12.5px] rounded-xl",
    md: "min-h-[44px] h-11 px-4 text-[13.5px] rounded-xl",
    lg: "min-h-[46px] h-11.5 px-5 text-[14px] rounded-xl",
  }[size];

  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center gap-1.5 font-semibold leading-none tracking-[-0.01em] transition-all duration-150 active:scale-[0.98] disabled:opacity-45 disabled:pointer-events-none whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#163A63]/35 ${
        fullWidth ? "w-full" : ""
      } ${variantClasses} ${sizeClasses} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
};

export interface NavTabItem<T extends string> {
  id: T;
  label: string;
  count?: number;
}

export interface FaceOffNavTabsProps<T extends string> {
  items: NavTabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}

export function FaceOffNavTabs<T extends string>({
  items,
  value,
  onChange,
  className = "",
}: FaceOffNavTabsProps<T>) {
  return (
    <nav
      role="tablist"
      aria-label="Skill Face-Off sections"
      className={`grid grid-cols-3 items-center gap-1 p-1 rounded-[14px] bg-[#EFEFF3] max-w-[540px] mx-auto w-full ${className}`}
    >
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.id)}
            className={`relative min-h-[38px] px-3 py-1.5 rounded-[10px] inline-flex items-center justify-center gap-1.5 text-[13px] whitespace-nowrap transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#163A63]/30 ${
              active
                ? "bg-white text-[#111827] font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.09),0_1px_2px_rgba(0,0,0,0.04)]"
                : "text-[#4B5563] font-medium hover:text-[#111827]"
            }`}
          >
            <span>{item.label}</span>
            {typeof item.count === "number" && item.count > 0 && (
              <span
                className={`tabular-nums text-[10.5px] min-w-[18px] h-[18px] px-1 rounded-full inline-flex items-center justify-center font-semibold leading-none ${
                  active
                    ? "bg-[#163A63] text-white"
                    : "bg-white text-[#111827] shadow-2xs"
                }`}
              >
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}

export interface SelectOption<T extends string> {
  id: T;
  label: string;
}

export interface FaceOffSelectProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: SelectOption<T>[];
  ariaLabel: string;
  className?: string;
}

export function FaceOffSelect<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
  className = "",
}: FaceOffSelectProps<T>) {
  return (
    <div className={`relative inline-flex items-center ${className}`}>
      <select
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className="appearance-none min-h-[40px] pl-3.5 pr-9 rounded-xl bg-white border border-black/[0.09] hover:border-black/[0.18] focus:border-[#163A63] focus:ring-2 focus:ring-[#163A63]/15 text-[12.5px] font-semibold text-[#111827] focus:outline-none cursor-pointer transition-all shadow-[0_1px_2px_rgba(17,24,39,0.03)]"
      >
        {options.map((opt) => (
          <option key={opt.id} value={opt.id}>
            {opt.label}
          </option>
        ))}
      </select>
      <ChevronDown
        className="w-3.5 h-3.5 text-[#4B5563] pointer-events-none absolute right-3 top-1/2 -translate-y-1/2"
        aria-hidden="true"
      />
    </div>
  );
}

export interface SegmentedTabItem<T extends string> {
  id: T;
  label: string;
  count?: number;
  icon?: React.ReactNode;
}

export interface FaceOffSegmentedTabsProps<T extends string> {
  items: SegmentedTabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  fullWidth?: boolean;
  size?: "sm" | "md";
  className?: string;
}

export function FaceOffSegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  fullWidth = false,
  size = "md",
  className = "",
}: FaceOffSegmentedTabsProps<T>) {
  return (
    <div
      role="tablist"
      className={`inline-flex items-center gap-1 rounded-xl bg-[#EFEFF3] p-1 ${
        fullWidth ? "w-full" : ""
      } ${className}`}
    >
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.id)}
            className={`inline-flex items-center justify-center gap-1.5 rounded-[9px] font-semibold leading-none transition-all duration-150 whitespace-nowrap cursor-pointer ${
              fullWidth ? "flex-1" : ""
            } ${
              size === "sm"
                ? "min-h-[36px] px-2.5 py-1 text-[12px]"
                : "min-h-[38px] px-3 py-1.5 text-[12.5px]"
            } ${
              active
                ? "bg-white text-[#111827] shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
                : "text-[#4B5563] hover:text-[#111827]"
            }`}
          >
            {item.icon}
            <span>{item.label}</span>
            {typeof item.count === "number" && item.count > 0 && (
              <span
                className={`tabular-nums text-[11px] font-semibold ${
                  active ? "text-[#111827]" : "text-[#6B7280]"
                }`}
              >
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export interface FaceOffAvatarProps {
  userId?: string | null;
  user?: UserProfile | null;
  src?: string;
  name?: string;
  verified?: boolean;
  size?: "xs" | "sm" | "md" | "lg";
  ring?: "none" | "gold" | "silver" | "bronze";
  className?: string;
}

export const FaceOffAvatar: React.FC<FaceOffAvatarProps> = ({
  userId,
  user,
  src,
  name = "Player",
  verified = false,
  size = "md",
  ring = "none",
  className = "",
}) => {
  const dimClasses = {
    xs: "w-7 h-7 text-[11px]",
    sm: "w-9 h-9 text-[12px]",
    md: "w-10 h-10 text-[13px]",
    lg: "w-12 h-12 text-[15px]",
  }[size];

  const ringClasses = {
    none: "border border-black/[0.08]",
    gold: "border-2 border-[#C4963C]",
    silver: "border-2 border-[#6B7280]",
    bronze: "border-2 border-[#8C6D46]",
  }[ring];

  return (
    <div className={`relative inline-flex shrink-0 ${className}`}>
      <UserAvatar
        user={user}
        userId={userId}
        src={src}
        name={name}
        className={`${dimClasses} ${ringClasses}`}
      />
      {verified && (
        <span
          className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-white flex items-center justify-center shadow-xs"
          title="Verified"
        >
          <BadgeCheck className="w-3.5 h-3.5 text-[#163A63]" />
        </span>
      )}
    </div>
  );
};

export interface FaceOffStatusTextProps {
  tone?: "neutral" | "accent" | "positive" | "negative" | "warning";
  children: React.ReactNode;
  className?: string;
}

export const FaceOffStatusText: React.FC<FaceOffStatusTextProps> = ({
  tone = "neutral",
  children,
  className = "",
}) => {
  const toneClasses = {
    neutral: "text-[#4B5563]",
    accent: "text-[#163A63]",
    positive: "text-[#111827]",
    negative: "text-[#B91C1C]",
    warning: "text-[#A67C33]",
  }[tone];

  return (
    <span className={`inline-flex items-center text-[12px] font-semibold ${toneClasses} ${className}`}>
      {children}
    </span>
  );
};

export interface FaceOffStatCellProps {
  label: string;
  value: React.ReactNode;
  tone?: "default" | "accent" | "positive" | "negative";
  align?: "left" | "center" | "right";
  className?: string;
}

export const FaceOffStatCell: React.FC<FaceOffStatCellProps> = ({
  label,
  value,
  tone = "default",
  align = "center",
  className = "",
}) => {
  const valueTone = {
    default: "text-[#111827]",
    accent: "text-[#163A63]",
    positive: "text-[#111827]",
    negative: "text-[#B91C1C]",
  }[tone];

  const alignClass =
    align === "left" ? "text-left" : align === "right" ? "text-right" : "text-center";

  return (
    <div className={`min-w-0 ${alignClass} ${className}`}>
      <p className="text-[11.5px] font-medium text-[#6B7280] truncate">{label}</p>
      <p
        className={`mt-0.5 text-[18px] sm:text-[20px] font-display font-semibold tracking-[-0.02em] tabular-nums leading-tight ${valueTone}`}
      >
        {value}
      </p>
    </div>
  );
};

export interface FaceOffEmptyStateProps {
  title: string;
  description: string;
  primaryAction?: React.ReactNode;
  className?: string;
}

export const FaceOffEmptyState: React.FC<FaceOffEmptyStateProps> = ({
  title,
  description,
  primaryAction,
  className = "",
}) => {
  return (
    <FaceOffCard
      padding="lg"
      className={`text-center flex flex-col items-center justify-center py-10 ${className}`}
    >
      <h3 className="text-[16px] font-display font-semibold tracking-[-0.015em] text-[#111827]">{title}</h3>
      <p className="mt-1.5 text-[13.5px] text-[#4B5563] leading-relaxed max-w-sm">{description}</p>
      {primaryAction && <div className="mt-5">{primaryAction}</div>}
    </FaceOffCard>
  );
};

export interface FaceOffSkeletonProps {
  variant: "explore" | "open" | "my-battles" | "rankings";
}

export const FaceOffSkeleton: React.FC<FaceOffSkeletonProps> = ({ variant }) => {
  if (variant === "rankings") {
    return (
      <div className="space-y-4 animate-fade-in-shimmer">
        <div className="h-20 px-4 rounded-2xl bg-[#FFFFFF] border border-black/[0.07] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-full skeleton-shimmer shrink-0" />
            <div className="space-y-1.5">
              <div className="w-28 h-3.5 rounded skeleton-shimmer" />
              <div className="w-20 h-2.5 rounded skeleton-shimmer" />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="w-14 h-8 rounded-lg skeleton-shimmer" />
            <div className="w-14 h-8 rounded-lg skeleton-shimmer" />
          </div>
        </div>
        <div className="rounded-2xl bg-[#FFFFFF] border border-black/[0.07] divide-y divide-black/[0.05] overflow-hidden">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="h-16 px-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-6 h-4 rounded skeleton-shimmer" />
                <div className="w-9 h-9 rounded-full skeleton-shimmer" />
                <div className="space-y-1.5">
                  <div className="w-28 h-3.5 rounded skeleton-shimmer" />
                  <div className="w-20 h-2.5 rounded skeleton-shimmer" />
                </div>
              </div>
              <div className="w-14 h-4 rounded skeleton-shimmer" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (variant === "open" || variant === "my-battles") {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 animate-fade-in-shimmer">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="p-4 rounded-2xl bg-[#FFFFFF] border border-black/[0.07] flex flex-col gap-3"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-full skeleton-shimmer shrink-0" />
                <div className="space-y-1.5">
                  <div className="w-28 h-3.5 rounded skeleton-shimmer" />
                  <div className="w-20 h-2.5 rounded skeleton-shimmer" />
                </div>
              </div>
              <div className="w-16 h-5 rounded-lg skeleton-shimmer" />
            </div>
            <div className="w-full h-3.5 rounded skeleton-shimmer" />
            <div className="flex items-center justify-between pt-2 border-t border-black/[0.05]">
              <div className="w-24 h-3 rounded skeleton-shimmer" />
              <div className="w-20 h-7 rounded-xl skeleton-shimmer" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-3 sm:grid-cols-4 gap-0.5 sm:gap-2 animate-fade-in-shimmer">
      {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => (
        <div
          key={i}
          className="aspect-square rounded-[10px] sm:rounded-2xl bg-[#EAECEF] overflow-hidden grid grid-cols-2 gap-px"
        >
          <div className="h-full skeleton-shimmer" />
          <div className="h-full skeleton-shimmer" />
        </div>
      ))}
    </div>
  );
};

export interface FaceOffLeaderboardRowProps {
  rank: number;
  userId?: string | null;
  name: string;
  username?: string;
  avatar?: string;
  xp: number;
  wins: number;
  losses: number;
  winRate: number | null;
  isMe?: boolean;
  onSelect?: () => void;
}

export const FaceOffLeaderboardRow: React.FC<FaceOffLeaderboardRowProps> = ({
  rank,
  userId,
  name,
  username,
  avatar,
  xp,
  wins,
  losses,
  winRate,
  isMe = false,
  onSelect,
}) => {
  const isTopThree = rank >= 1 && rank <= 3;
  const rankColorClass =
    rank === 1
      ? "text-[#9A6F22]"
      : rank === 2
        ? "text-[#163A63]"
        : rank === 3
          ? "text-[#7C583B]"
          : "text-[#6B7280]";
  const avatarRing =
    rank === 1 ? "gold" : rank === 2 ? "silver" : rank === 3 ? "bronze" : "none";

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors duration-150 cursor-pointer ${
        isMe
          ? "bg-[#F1F5FA] hover:bg-[#E7EFF8]"
          : "bg-white hover:bg-[#FAFAFA]"
      }`}
    >
      <div className="min-w-0 flex-1 flex items-center gap-3">
        <span
          className={`w-7 shrink-0 text-[13px] font-bold tabular-nums text-center ${rankColorClass}`}
        >
          #{rank}
        </span>

        <FaceOffAvatar userId={userId} src={avatar} name={name} size="sm" ring={avatarRing} />

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`text-[14px] truncate ${
                isTopThree || isMe ? "font-semibold text-[#111827]" : "font-medium text-[#111827]"
              }`}
            >
              {name}
            </span>
            {isMe && (
              <span className="shrink-0 text-[11px] font-semibold text-[#163A63]">
                · You
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[12px] text-[#6B7280] tabular-nums truncate">
            {username ? `@${username} · ` : ""}
            {wins}W · {losses}L{winRate !== null ? ` · ${winRate}% win` : ""}
          </p>
        </div>
      </div>

      <div className="shrink-0 text-right tabular-nums">
        <p className={`text-[14.5px] font-semibold ${rank === 1 ? "text-[#9A6F22]" : "text-[#111827]"}`}>
          {xp.toLocaleString()}
          <span className="ml-1 text-[11px] font-medium text-[#6B7280]">XP</span>
        </p>
      </div>
    </button>
  );
};
