import React from "react";
import { isCallDebugEnabled } from "../config/featureFlags";
import type { CallSignalingDebugStats } from "../services/callSignalingService";
import type { IceBootstrapStatus } from "../services/webrtcService";

export interface CallDebugDetails {
  turnConfigured?: boolean;
  relayCandidateGathered?: boolean;
  gatheredCandidateTypes?: string[];
  remoteCandidatesSummary?: string;
  iceConnectionState?: RTCIceConnectionState | null;
  connectionState?: RTCPeerConnectionState | null;
  signalingState?: RTCSignalingState | null;
  iceRestartCount?: number;
  selectedCandidatePair?: {
    localCandidateType?: string;
    remoteCandidateType?: string;
    selectedProtocol?: string;
    usingRelay?: boolean;
  };
}

export function buildCallDebugSnapshotText(params: {
  callId?: string | null;
  stage: string;
  role: "caller" | "callee";
  details: CallDebugDetails | null;
  bootstrap: IceBootstrapStatus;
  signalingStats?: CallSignalingDebugStats | null;
  fallbackRestartCount?: number;
}): string {
  const { callId, stage, role, details, bootstrap, signalingStats, fallbackRestartCount = 0 } = params;
  const stats: CallSignalingDebugStats = signalingStats || {
    callerWriteOk: 0,
    callerWriteFail: 0,
    callerLastWriteErr: null,
    calleeWriteOk: 0,
    calleeWriteFail: 0,
    calleeLastWriteErr: null,
    heardCallerCount: 0,
    heardCalleeCount: 0,
    lastListenCallerErr: null,
    lastListenCalleeErr: null,
  };

  const callerWritePart = `${stats.callerWriteOk}/${stats.callerWriteFail}${
    stats.callerLastWriteErr ? `(${stats.callerLastWriteErr})` : ""
  }`;
  const calleeWritePart = `${stats.calleeWriteOk}/${stats.calleeWriteFail}${
    stats.calleeLastWriteErr ? `(${stats.calleeLastWriteErr})` : ""
  }`;
  const heardCallerPart = `${stats.heardCallerCount}${
    stats.lastListenCallerErr ? `(${stats.lastListenCallerErr})` : ""
  }`;
  const heardCalleePart = `${stats.heardCalleeCount}${
    stats.lastListenCalleeErr ? `(${stats.lastListenCalleeErr})` : ""
  }`;

  const lines = [
    `[CALL DEBUG] stage=${stage} role=${role} id=${callId ? callId.slice(-8) : "-"}`,
    `turn=${bootstrap.turnServerCount ?? 0} stun=${bootstrap.stunServerCount ?? 0} http=${
      bootstrap.httpStatus ?? "-"
    } provider=${bootstrap.turnProvider ?? "none"}${bootstrap.weakNetworkMode ? " | WEAK_NET" : ""}`,
    `turnConfigured=${details?.turnConfigured ?? bootstrap.turnConfigured} relayGathered=${
      details?.relayCandidateGathered ?? false
    } types=[${(details?.gatheredCandidateTypes || []).join(",")}]`,
    `ice=${details?.iceConnectionState ?? "none"} pc=${details?.connectionState ?? "none"} sig=${
      details?.signalingState ?? "none"
    } restarts=${details?.iceRestartCount ?? fallbackRestartCount}`,
    `FS write caller=${callerWritePart} callee=${calleeWritePart}`,
    `FS heard caller=${heardCallerPart} callee=${heardCalleePart}`,
    `REMOTE got: ${details?.remoteCandidatesSummary || "none"}`,
    `pair: local=${details?.selectedCandidatePair?.localCandidateType ?? "-"} remote=${
      details?.selectedCandidatePair?.remoteCandidateType ?? "-"
    } proto=${details?.selectedCandidatePair?.selectedProtocol ?? "-"} usingRelay=${
      details?.selectedCandidatePair?.usingRelay ?? false
    }`,
  ];
  return lines.join("\n");
}

interface CallDebugOverlayProps {
  id?: string;
  text: string;
}

export const CallDebugOverlay: React.FC<CallDebugOverlayProps> = ({
  id = "call-webrtc-debug-overlay",
  text,
}) => {
  if (!isCallDebugEnabled() || !text) {
    return null;
  }

  return (
    <pre
      id={id}
      className="fixed top-2 left-2 z-[100000] max-w-[92vw] sm:max-w-md whitespace-pre-wrap break-words rounded-lg bg-black/85 border border-emerald-400/40 px-2.5 py-2 text-[10px] leading-tight font-mono text-emerald-200 pointer-events-none select-none shadow-lg"
    >
      {text}
    </pre>
  );
};
