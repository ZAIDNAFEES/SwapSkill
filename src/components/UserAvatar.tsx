import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { User } from "lucide-react";
import { useOptionalApp } from "../context/AppContext";
import { useCachedProfile } from "../stores/appCacheStore";
import {
  getAvatarInitial,
  getOptimizedImageUrl,
  isEmailLike,
  resolveCleanDisplayName,
  resolveUserAvatarUrl,
} from "../utils/avatar";

// Module-level memory cache of verified loaded avatar URLs so avatars render immediately without flicker across views
const loadedAvatarUrlCache = new Set<string>();

function rememberLoadedAvatarUrl(url: string) {
  if (!url) return;
  if (loadedAvatarUrlCache.size > 500) {
    const oldest = loadedAvatarUrlCache.values().next().value;
    if (oldest) loadedAvatarUrlCache.delete(oldest);
  }
  loadedAvatarUrlCache.add(url);
}

const AVATAR_PALETTES = [
  { bg: "linear-gradient(135deg, #15202E 0%, #314259 100%)", text: "#F7F9FC" },
  { bg: "linear-gradient(135deg, #44513C 0%, #59694F 100%)", text: "#F7F9FC" },
  { bg: "linear-gradient(135deg, #3A3834 0%, #54514B 100%)", text: "#F7F9FC" },
  { bg: "linear-gradient(135deg, #5E5448 0%, #786B5D 100%)", text: "#F7F9FC" },
  { bg: "linear-gradient(135deg, #364552 0%, #4C5F70 100%)", text: "#F7F9FC" },
  { bg: "linear-gradient(135deg, #4B554D 0%, #626E64 100%)", text: "#F7F9FC" },
];

export type UserAvatarSize = "2xs" | "xs" | "sm" | "md" | "lg" | "xl" | "2xl" | "full";

const SIZE_CLASS_MAP: Record<UserAvatarSize, string> = {
  "2xs": "w-6 h-6",
  xs: "w-7 h-7",
  sm: "w-9 h-9",
  md: "w-10 h-10",
  lg: "w-12 h-12",
  xl: "w-14 h-14",
  "2xl": "w-24 h-24 sm:w-28 sm:h-28",
  full: "w-full h-full",
};

const TEXT_SIZE_CLASS_MAP: Record<UserAvatarSize, string> = {
  "2xs": "text-[10.5px]",
  xs: "text-[11px]",
  sm: "text-[12px]",
  md: "text-[13px]",
  lg: "text-[15px]",
  xl: "text-[17px]",
  "2xl": "text-2xl sm:text-3xl",
  full: "text-[13px] sm:text-sm",
};

export interface UserAvatarProps {
  user?: Record<string, any> | null;
  userId?: string | null;
  src?: string | null;
  name?: string | null;
  username?: string | null;
  alt?: string;
  size?: UserAvatarSize;
  sizeType?: "thumbnail" | "standard" | "raw";
  className?: string;
  layoutId?: string;
  onClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
  roundedClassName?: string;
}

export const UserAvatar: React.FC<UserAvatarProps> = ({
  user,
  userId,
  src,
  name,
  username,
  alt,
  size = "full",
  sizeType = "thumbnail",
  className = "",
  layoutId,
  onClick,
  roundedClassName = "rounded-full",
}) => {
  const appCtx = useOptionalApp();
  const effectiveUid = (userId || user?.uid || "").trim();
  const isSelfAvatar = Boolean(effectiveUid && appCtx?.currentUserProfile?.uid === effectiveUid);
  const cachedOtherProfile = useCachedProfile(!isSelfAvatar && effectiveUid ? effectiveUid : null);

  const liveProfile = effectiveUid
    ? isSelfAvatar
      ? appCtx?.currentUserProfile
      : cachedOtherProfile
    : undefined;

  const resolvedRawUrl = resolveUserAvatarUrl(user || null, {
    liveProfile,
    explicitSrc: src,
  });

  const optimizedSrc = resolvedRawUrl
    ? getOptimizedImageUrl(
        resolvedRawUrl,
        (sizeType as "thumbnail" | "standard" | "raw") || "thumbnail"
      )
    : "";

  const displayName =
    resolveCleanDisplayName(user || liveProfile || null, name || (!isEmailLike(alt) ? alt : "")) ||
    resolveCleanDisplayName(liveProfile || null, name) ||
    "";

  const resolvedUsername =
    username ||
    (typeof user?.username === "string" ? user.username : "") ||
    (typeof liveProfile?.username === "string" ? liveProfile.username : "");

  const initial = getAvatarInitial(displayName, resolvedUsername);
  const safeAlt = displayName || (alt && !isEmailLike(alt) ? alt : "User");

  const imgRef = useRef<HTMLImageElement | null>(null);
  const [loaded, setLoaded] = useState<boolean>(() =>
    Boolean(optimizedSrc && loadedAvatarUrlCache.has(optimizedSrc))
  );
  const [failed, setFailed] = useState<boolean>(false);

  useEffect(() => {
    setFailed(false);
    if (!optimizedSrc) {
      setLoaded(false);
      return;
    }
    setLoaded(loadedAvatarUrlCache.has(optimizedSrc));
  }, [optimizedSrc]);

  useLayoutEffect(() => {
    const el = imgRef.current;
    if (el && optimizedSrc && el.complete && el.naturalWidth > 0) {
      rememberLoadedAvatarUrl(optimizedSrc);
      setLoaded(true);
      setFailed(false);
    }
  }, [optimizedSrc]);

  const paletteSeed = displayName || resolvedUsername || effectiveUid || "SwapSkill";
  let hash = 0;
  for (let i = 0; i < paletteSeed.length; i++) {
    hash = (hash << 5) - hash + paletteSeed.charCodeAt(i);
  }
  const palette = AVATAR_PALETTES[Math.abs(hash) % AVATAR_PALETTES.length];

  const hasExplicitDimClass = /\b(w-|h-|size-)/.test(className);
  const dimensionClasses = hasExplicitDimClass ? "" : SIZE_CLASS_MAP[size];
  const initialSizeClass = TEXT_SIZE_CLASS_MAP[size];
  const showImage = Boolean(optimizedSrc) && !failed;

  return (
    <div
      onClick={onClick}
      onDragStart={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
      className={`relative ${dimensionClasses} ${roundedClassName} overflow-hidden shrink-0 select-none ${className}`}
    >
      {/* Always-present fallback underneath prevents layout shift during image load or error */}
      <div
        aria-hidden={showImage && loaded ? true : undefined}
        aria-label={!showImage ? safeAlt : undefined}
        className="w-full h-full flex items-center justify-center font-sans font-semibold select-none text-center"
        style={{
          background: palette.bg,
          color: palette.text,
          boxShadow: "inset 0 1px 1px rgba(255, 255, 255, 0.14)",
        }}
      >
        {initial ? (
          <span className={`${initialSizeClass} font-semibold leading-none tracking-wide`}>
            {initial}
          </span>
        ) : (
          <User className="w-[46%] h-[46%] opacity-85" strokeWidth={2} />
        )}
      </div>

      {showImage &&
        (layoutId ? (
          <motion.img
            ref={imgRef}
            layoutId={layoutId}
            src={optimizedSrc}
            alt={safeAlt}
            referrerPolicy="no-referrer"
            loading="eager"
            decoding="async"
            draggable={false}
            onLoad={() => {
              rememberLoadedAvatarUrl(optimizedSrc);
              setLoaded(true);
              setFailed(false);
            }}
            onError={() => {
              setLoaded(false);
              setFailed(true);
            }}
            className={`absolute inset-0 w-full h-full object-cover pointer-events-none select-none transition-opacity duration-150 ${
              loaded ? "opacity-100" : "opacity-0"
            }`}
          />
        ) : (
          <img
            ref={imgRef}
            src={optimizedSrc}
            alt={safeAlt}
            referrerPolicy="no-referrer"
            loading="eager"
            decoding="async"
            draggable={false}
            onLoad={() => {
              rememberLoadedAvatarUrl(optimizedSrc);
              setLoaded(true);
              setFailed(false);
            }}
            onError={() => {
              setLoaded(false);
              setFailed(true);
            }}
            className={`absolute inset-0 w-full h-full object-cover pointer-events-none select-none transition-opacity duration-150 ${
              loaded ? "opacity-100" : "opacity-0"
            }`}
          />
        ))}
    </div>
  );
};

export default UserAvatar;
