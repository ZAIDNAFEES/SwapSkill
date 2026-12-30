import React, { useState, useEffect } from "react";
import { motion } from "motion/react";
import { UserAvatar } from "./UserAvatar";
import { getOptimizedImageUrl, isValidAvatarUrl } from "../utils/avatar";

export { getOptimizedImageUrl };

interface SmartImageProps {
  src: string | null | undefined;
  alt: string;
  className?: string;
  fallbackType: "profile" | "cover";
  fullName?: string;
  userId?: string | null;
  user?: Record<string, any> | null;
  onClick?: () => void;
  layoutId?: string;
  sizeType?: "thumbnail" | "standard" | "raw";
}

export function SmartImage({
  src,
  alt,
  className = "",
  fallbackType,
  fullName,
  userId,
  user,
  onClick,
  layoutId,
  sizeType = "standard",
}: SmartImageProps) {
  // All profile avatars delegate directly to the unified UserAvatar component
  // so URL resolution, caching, referrerPolicy, zero-shift sizing, and email-safe initials are identical everywhere.
  if (fallbackType === "profile") {
    return (
      <UserAvatar
        user={user}
        userId={userId}
        src={src}
        name={fullName}
        alt={alt}
        className={className}
        layoutId={layoutId}
        sizeType={sizeType === "raw" ? "raw" : sizeType === "standard" ? "standard" : "thumbnail"}
        onClick={onClick ? () => onClick() : undefined}
      />
    );
  }

  // Cover banner path
  return (
    <CoverSmartImage
      src={src}
      alt={alt}
      className={className}
      onClick={onClick}
      layoutId={layoutId}
      sizeType={sizeType}
    />
  );
}

function CoverSmartImage({
  src,
  alt,
  className = "",
  onClick,
  layoutId,
  sizeType = "standard",
}: Pick<SmartImageProps, "src" | "alt" | "className" | "onClick" | "layoutId" | "sizeType">) {
  const hasValidSrc = isValidAvatarUrl(src);
  const optimizedSrc = hasValidSrc ? getOptimizedImageUrl(src!.trim(), sizeType) : "";
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    setError(false);
    setLoaded(false);
  }, [optimizedSrc]);

  if (!hasValidSrc || error) {
    return (
      <div className={`relative ${className} overflow-hidden`} onClick={onClick}>
        <div
          className="w-full h-full relative overflow-hidden flex items-center justify-center select-none"
          style={{
            background: "linear-gradient(135deg, #E2E8F0 0%, #E2E8F0 52%, #DCD4C5 100%)",
          }}
        >
          <div
            className="absolute inset-0 opacity-45 pointer-events-none"
            style={{
              backgroundImage:
                "radial-gradient(circle at 82% 28%, rgba(168, 131, 72, 0.16) 0%, transparent 48%), radial-gradient(circle at 18% 75%, rgba(79, 93, 70, 0.10) 0%, transparent 45%)",
            }}
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#DCD4C5]/40 via-transparent to-transparent pointer-events-none" />
        </div>
      </div>
    );
  }

  return (
    <div
      className={`relative ${className} overflow-hidden select-none`}
      onClick={onClick}
      onDragStart={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {!loaded && (
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background: "linear-gradient(135deg, #E2E8F0 0%, #E2E8F0 52%, #DCD4C5 100%)",
          }}
        />
      )}

      {layoutId ? (
        <motion.img
          layoutId={layoutId}
          src={optimizedSrc}
          alt={alt}
          referrerPolicy="no-referrer"
          loading="lazy"
          draggable={false}
          onLoad={() => {
            setLoaded(true);
            setError(false);
          }}
          onError={() => {
            setLoaded(false);
            setError(true);
          }}
          className={`w-full h-full object-cover transition-opacity duration-200 pointer-events-none select-none ${
            loaded ? "opacity-100" : "opacity-0"
          }`}
        />
      ) : (
        <img
          src={optimizedSrc}
          alt={alt}
          referrerPolicy="no-referrer"
          loading="lazy"
          draggable={false}
          onLoad={() => {
            setLoaded(true);
            setError(false);
          }}
          onError={() => {
            setLoaded(false);
            setError(true);
          }}
          className={`w-full h-full object-cover transition-opacity duration-200 pointer-events-none select-none ${
            loaded ? "opacity-100" : "opacity-0"
          }`}
        />
      )}
    </div>
  );
}

export default SmartImage;
