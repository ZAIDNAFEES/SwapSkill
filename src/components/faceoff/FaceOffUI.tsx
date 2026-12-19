import React from "react";
import { BadgeCheck, ChevronDown } from "lucide-react";
import { UserAvatar } from "../UserAvatar";
import type { UserProfile } from "../../types";

/**
 * SwapSkill Luxury Design System Primitives for Skill Face-Off
 * Warm Ivory Canvas (#F7F9FC), Clean White surfaces (#FFFFFF), Charcoal (#15202E),
 * Restrained Deep Navy primary (#15202E), Warm Stone secondary (#E2E8F0),
 * Muted Olive positive (#15202E), and Warm Brass gold (#A88348).
 */

export const FACEOFF_TOKENS = {
  canvas: "#F7F9FC",
  surface: "#FFFFFF",
  surfaceMuted: "#EBF1F8",
  surfaceSubtle: "#E2E8F0",
  border: "#E2E8F0",
  borderStrong: "#CBD5E1",
  ink: "#15202E",
  inkSecondary: "#526275",
  inkMuted: "#526275",
  accent: "#15202E",
  accentHover: "#133154",
  cobalt: "#15202E",
  cobaltSoft: "rgba(27,67,112, 0.08)",
  positive: "#15202E",
  negative: "#B43C3A",
  warning: "#A88348",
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
      "bg-[#FFFFFF] border border-[#E3E9F2] shadow-[0_2px_10px_-3px_rgba(27,67,112,0.06),0_1px_2px_rgba(27,67,112,0.03)]",
    subtle: "bg-[#EDF2F9] border border-[#DCE5F0]",
    elevated:
      "bg-[#FFFFFF] border border-[#DCE5F0] shadow-[0_12px_28px_-12px_rgba(27,67,112,0.14),0_2px_6px_rgba(27,67,112,0.04)]",
  }[variant];

  const paddingClasses = {
    none: "",
    sm: "p-3.5",
    md: "p-4 sm:p-5",
    lg: "p-5 sm:p-6",
  }[padding];

  const interactiveClasses = interactive
    ? "transition-all duration-200 hover:-translate-y-[1px] hover:border-[#C9D6E6] hover:shadow-[0_12px_28px_-12px_rgba(27,67,112,0.14)] active:translate-y-0 active:bg-[#F8FAFD]"
    : "";

  return (
    <div
      className={`rounded-3xl ${variantClasses} ${paddingClasses} ${interactiveClasses} ${className}`}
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
      "bg-[#1B4370] text-[#FFFFFF] hover:bg-[#14355A] border border-[#1B4370] shadow-[0_4px_12px_-3px_rgba(27,67,112,0.32),inset_0_1px_0_rgba(255,255,255,0.14)] hover:-translate-y-[0.5px]",
    accent:
      "bg-[#1B4370] text-[#FFFFFF] hover:bg-[#14355A] border border-[#1B4370] shadow-[0_4px_12px_-3px_rgba(27,67,112,0.32),inset_0_1px_0_rgba(255,255,255,0.14)] hover:-translate-y-[0.5px]",
    secondary:
      "bg-[#EDF2F9] text-[#15202E] hover:bg-[#E2EAF4] border border-[#D4DFEC] hover:border-[#BFCFE2] shadow-[0_1px_2px_rgba(27,67,112,0.04)]",
    tertiary:
      "bg-transparent text-[#526275] hover:text-[#15202E] hover:bg-[#EBF1F8] border border-transparent",
    ghost:
      "bg-transparent text-[#526275] hover:text-[#15202E] hover:bg-[#EBF1F8] border border-transparent",
    glass:
      "bg-white/90 backdrop-blur-md text-[#15202E] hover:bg-white border border-[#D4DFEC] shadow-[0_2px_8px_rgba(27,67,112,0.06)]",
    danger:
      "bg-[#FBF3F2] text-[#A33634] hover:bg-[#F7E7E5] border border-[#EED6D5]",
    destructive:
      "bg-[#B43C3A] text-[#FFFFFF] hover:bg-[#99302E] border border-[#B43C3A] shadow-[0_2px_8px_rgba(180,60,58,0.22)]",
  }[variant];

  const sizeClasses = {
    sm: "min-h-[38px] h-9 px-3.5 text-[12.5px] rounded-xl",
    md: "min-h-[42px] h-10.5 px-4 text-[13px] rounded-xl",
    lg: "min-h-[46px] h-11.5 px-5 text-[13.5px] rounded-2xl",
  }[size];

  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center gap-1.5 font-semibold leading-none tracking-[-0.01em] transition-all duration-200 active:scale-[0.98] active:translate-y-0 disabled:opacity-45 disabled:pointer-events-none whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B4370]/30 ${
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
      className={`flex items-center gap-1.5 p-1.5 rounded-2xl bg-[#EBF1F8]/90 border border-[#DCE5F0] overflow-x-auto no-scrollbar shadow-[inset_0_1px_2px_rgba(27,67,112,0.04)] ${className}`}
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
            className={`relative min-h-[40px] flex-1 sm:flex-initial px-3.5 sm:px-5 py-2 rounded-xl inline-flex items-center justify-center gap-1.5 text-[13px] whitespace-nowrap shrink-0 transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B4370]/30 ${
              active
                ? "bg-white text-[#15202E] font-semibold shadow-[0_2px_8px_-2px_rgba(27,67,112,0.12),0_1px_2px_rgba(27,67,112,0.04)] border border-[#E2E8F0]"
                : "text-[#526275] font-medium hover:text-[#15202E] hover:bg-white/60 border border-transparent"
            }`}
          >
            <span>{item.label}</span>
            {typeof item.count === "number" && item.count > 0 && (
              <span
                className={`tabular-nums text-[10.5px] px-1.5 py-0.5 rounded-full font-semibold leading-none ${
                  active
                    ? "bg-[#1B4370] text-white"
                    : "bg-white text-[#526275] border border-[#DCE5F0]"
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
        className="appearance-none min-h-[40px] pl-3.5 pr-9 rounded-xl bg-white border border-[#D4DFEC] hover:border-[#BFCFE2] focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/12 text-[12.5px] font-semibold text-[#15202E] focus:outline-none cursor-pointer transition-all shadow-[0_1px_2px_rgba(27,67,112,0.04)]"
      >
        {options.map((opt) => (
          <option key={opt.id} value={opt.id}>
            {opt.label}
          </option>
        ))}
      </select>
      <ChevronDown
        className="w-3.5 h-3.5 text-[#526275] pointer-events-none absolute right-3 top-1/2 -translate-y-1/2"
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
      className={`inline-flex items-center gap-1 rounded-xl bg-[#EBF1F8] p-1 border border-[#E2E8F0] ${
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
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold leading-none transition-all duration-150 whitespace-nowrap cursor-pointer ${
              fullWidth ? "flex-1" : ""
            } ${
              size === "sm"
                ? "min-h-[36px] px-2.5 py-1 text-[12px]"
                : "min-h-[38px] px-3 py-1.5 text-[12.5px]"
            } ${
              active
                ? "bg-white text-[#15202E] border border-[#E2E8F0] shadow-[0_1px_2px_rgba(27,67,112,0.06)]"
                : "text-[#526275] hover:text-[#15202E] border border-transparent"
            }`}
          >
            {item.icon}
            <span>{item.label}</span>
            {typeof item.count === "number" && item.count > 0 && (
              <span
                className={`tabular-nums text-[11px] font-semibold ${
                  active ? "text-[#15202E]" : "text-[#526275]"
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
    none: "border border-[#E2E8F0]",
    gold: "border-2 border-[#A88348]",
    silver: "border-2 border-[#7B8A9C]",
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
          <BadgeCheck className="w-3.5 h-3.5 text-[#15202E]" />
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
    neutral: "text-[#526275]",
    accent: "text-[#15202E]",
    positive: "text-[#15202E]",
    negative: "text-[#B43C3A]",
    warning: "text-[#A88348]",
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
    default: "text-[#15202E]",
    accent: "text-[#15202E]",
    positive: "text-[#15202E]",
    negative: "text-[#B43C3A]",
  }[tone];

  const alignClass =
    align === "left" ? "text-left" : align === "right" ? "text-right" : "text-center";

  return (
    <div className={`min-w-0 ${alignClass} ${className}`}>
      <p className="text-[11px] font-medium text-[#526275] truncate">{label}</p>
      <p
        className={`mt-0.5 text-[17px] sm:text-[19px] font-display font-semibold tracking-[-0.02em] tabular-nums leading-tight ${valueTone}`}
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
      <h3 className="text-[15.5px] font-display font-semibold tracking-[-0.015em] text-[#15202E]">{title}</h3>
      <p className="mt-1.5 text-[13px] text-[#526275] leading-relaxed max-w-sm">{description}</p>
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
        <div className="h-20 px-4 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] flex items-center justify-between gap-4 shadow-[0_1px_2px_rgba(27,67,112,0.03)]">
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
        <div className="rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] divide-y divide-[#E2E8F0] overflow-hidden shadow-[0_1px_2px_rgba(27,67,112,0.03)]">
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
            className="p-4 rounded-2xl bg-[#FFFFFF] border border-[#E2E8F0] shadow-[0_1px_2px_rgba(27,67,112,0.03)] flex flex-col gap-3"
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
            <div className="flex items-center justify-between pt-2 border-t border-[#E2E8F0]">
              <div className="w-24 h-3 rounded skeleton-shimmer" />
              <div className="w-20 h-7 rounded-xl skeleton-shimmer" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-3 gap-1.5 sm:gap-3 animate-fade-in-shimmer">
      {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
        <div
          key={i}
          className="aspect-square rounded-xl sm:rounded-2xl bg-[#FFFFFF] border border-[#E3E9F2] overflow-hidden p-0.5 shadow-[0_2px_8px_-3px_rgba(27,67,112,0.05)]"
        >
          <div className="w-full h-full grid grid-cols-2 gap-[2px] rounded-[10px] sm:rounded-[14px] overflow-hidden">
            <div className="h-full skeleton-shimmer" />
            <div className="h-full skeleton-shimmer" />
          </div>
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
  const rankBadgeClass =
    rank === 1
      ? "bg-[#FDF6E7] text-[#9A722A] border border-[#EEDBB3]"
      : rank === 2
        ? "bg-[#EDF2F8] text-[#1B4370] border border-[#CFDCEB]"
        : rank === 3
          ? "bg-[#F7EFE8] text-[#8A5F3E] border border-[#E5D3C2]"
          : "bg-transparent text-[#526275] border border-transparent";
  const avatarRing =
    rank === 1 ? "gold" : rank === 2 ? "silver" : rank === 3 ? "bronze" : "none";

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors duration-150 cursor-pointer ${
        isMe
          ? "bg-[#EDF3FA] hover:bg-[#E5EEF8]"
          : isTopThree
            ? "bg-[#FAFCFF] hover:bg-[#F2F6FC]"
            : "bg-white hover:bg-[#F4F8FC]"
      }`}
    >
      <div className="min-w-0 flex-1 flex items-center gap-3">
        <span
          className={`w-8 h-7 rounded-lg shrink-0 inline-flex items-center justify-center text-[12px] font-bold tabular-nums ${rankBadgeClass}`}
        >
          #{rank}
        </span>

        <FaceOffAvatar userId={userId} src={avatar} name={name} size="sm" ring={avatarRing} />

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`text-[14px] truncate ${
                isTopThree || isMe ? "font-semibold text-[#15202E]" : "font-medium text-[#15202E]"
              }`}
            >
              {name}
            </span>
            {isMe && (
              <span className="shrink-0 px-2 py-0.5 rounded-full bg-[#1B4370]/10 text-[10.5px] font-semibold text-[#1B4370]">
                You
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11.5px] text-[#526275] tabular-nums truncate">
            {username ? `@${username} · ` : ""}
            {wins}W · {losses}L{winRate !== null ? ` · ${winRate}% win` : ""}
          </p>
        </div>
      </div>

      <div className="shrink-0 text-right tabular-nums">
        <p className={`text-[14.5px] font-bold ${rank === 1 ? "text-[#9A722A]" : "text-[#15202E]"}`}>
          {xp.toLocaleString()}
          <span className="ml-1 text-[11px] font-medium text-[#526275]">XP</span>
        </p>
      </div>
    </button>
  );
};
