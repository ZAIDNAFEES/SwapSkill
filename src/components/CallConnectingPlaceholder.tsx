import React from "react";
import { UserAvatar } from "./UserAvatar";

interface CallConnectingPlaceholderProps {
  partnerName?: string;
  partnerPhoto?: string;
  partnerUid?: string;
}

export const CallConnectingPlaceholder: React.FC<CallConnectingPlaceholderProps> = ({
  partnerName,
  partnerPhoto,
  partnerUid,
}) => {
  const displayName = partnerName?.trim() || "Swap Partner";

  return (
    <div
      id="call-connecting-fallback"
      className="fixed inset-0 z-[99999] w-screen h-screen min-h-[100dvh] bg-[#0B0C10] text-white flex flex-col items-center justify-center px-6 text-center select-none"
    >
      <div className="relative mb-6 flex items-center justify-center">
        <div
          className="absolute w-36 h-36 sm:w-44 sm:h-44 rounded-full border border-white/15 animate-ping pointer-events-none"
          style={{ animationDuration: "2.4s" }}
        />
        <UserAvatar
          userId={partnerUid}
          src={partnerPhoto || ""}
          name={displayName}
          className="w-28 h-28 sm:w-36 sm:h-36 ring-1 ring-white/15 shadow-[0_20px_50px_rgba(0,0,0,0.6)] relative z-10"
        />
      </div>
      <h1 className="font-display text-2xl sm:text-3xl font-semibold text-white tracking-tight truncate max-w-[280px]">
        {displayName}
      </h1>
      <div className="mt-3.5 flex items-center justify-center gap-2 text-[13px] font-medium text-white/75">
        <span className="w-1.5 h-1.5 rounded-full bg-sky-400 animate-pulse shrink-0" />
        <span>Connecting...</span>
      </div>
    </div>
  );
};

export default CallConnectingPlaceholder;
