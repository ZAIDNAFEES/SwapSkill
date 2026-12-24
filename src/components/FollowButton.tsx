import React from "react";
import { Loader2, UserPlus, UserCheck } from "lucide-react";

export interface FollowButtonProps {
  isFollowing: boolean;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void | Promise<void>;
  isLoading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  className?: string;
  showIcon?: boolean;
  followingText?: string;
  followText?: string;
}

export const FollowButton: React.FC<FollowButtonProps> = ({
  isFollowing,
  onClick,
  isLoading = false,
  disabled = false,
  fullWidth = false,
  className = "",
  showIcon = true,
  followingText = "Connected",
  followText = "Connect",
}) => {
  const isWFull = fullWidth || className.includes("w-full");
  const hasCustomHeight = className.includes("h-");

  if (isFollowing) {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={disabled || isLoading}
        className={`glass-connected-btn rounded-xl font-semibold cursor-pointer inline-flex items-center justify-center gap-1.5 select-none whitespace-nowrap leading-none ${
          isWFull ? "w-full min-w-0" : "min-w-[100px] shrink-0"
        } ${hasCustomHeight ? "" : "h-10"} px-3.5 disabled:opacity-50 disabled:cursor-not-allowed ${className}`}
      >
        {isLoading ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#15202E] shrink-0" />
        ) : (
          <>
            {showIcon && (
              <UserCheck className="w-3.5 h-3.5 text-[#15202E] stroke-[2.1] shrink-0" />
            )}
            <span className="truncate text-[13px] font-semibold text-[#15202E] tracking-[-0.01em]">{followingText}</span>
          </>
        )}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || isLoading}
      className={`glass-connect-btn rounded-xl font-semibold cursor-pointer inline-flex items-center justify-center gap-1.5 select-none whitespace-nowrap leading-none ${
        isWFull ? "w-full min-w-0" : "min-w-[100px] shrink-0"
      } ${hasCustomHeight ? "" : "h-10"} px-3.5 disabled:opacity-50 disabled:cursor-not-allowed ${className}`}
    >
      {isLoading ? (
        <Loader2 className="w-3.5 h-3.5 animate-spin text-current shrink-0" />
      ) : (
        <>
          {showIcon && (
            <UserPlus className="w-3.5 h-3.5 text-current stroke-[2.1] shrink-0 transition-colors" />
          )}
          <span className="truncate text-[13px] font-semibold tracking-[-0.01em]">{followText}</span>
        </>
      )}
    </button>
  );
};

export default FollowButton;
