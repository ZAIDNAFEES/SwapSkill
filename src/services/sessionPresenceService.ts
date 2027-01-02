import { auth, firebaseConfig } from "../firebase";
import { formatFriendlyApiError, getApiUrl } from "../utils/apiConfig";
import { logWarn } from "../utils/logger";

export interface SessionLeaveResult {
  remainingCount: number;
  sessionEnded: boolean;
  verifiedOverlapSeconds?: number;
}

export interface SessionPresenceResponse {
  ok: boolean;
  action: string;
  sessionId: string;
  sessionEnded?: boolean;
  remainingCount?: number;
  liveParticipants?: string[];
  verifiedOverlapSeconds?: number;
  minOverlapRequiredSeconds?: number;
  bothJoined?: boolean;
  status?: string;
  acceptedBy?: string;
  alreadyAccepted?: boolean;
}

async function postSessionApi(
  action: "accept" | "join" | "heartbeat" | "leave",
  payload: Record<string, unknown>
): Promise<SessionPresenceResponse | null> {
  const user = auth.currentUser;
  if (!user) return null;

  const token = await user.getIdToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };
  if (firebaseConfig.databaseId && firebaseConfig.databaseId !== "(default)") {
    headers["X-SwapSkill-Db-Id"] = firebaseConfig.databaseId;
  }

  const res = await fetch(getApiUrl(`/api/session/${action}`), {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: any = new Error(
      formatFriendlyApiError(data?.error, `Session ${action} could not be completed (${res.status}).`)
    );
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }

  return data as SessionPresenceResponse;
}

/**
 * Authoritatively accepts a swap session via server verification (blocks self-accept, blocks/deleted accounts).
 */
export async function acceptSessionAuthoritative(sessionId: string): Promise<SessionPresenceResponse> {
  if (!sessionId) {
    throw new Error("Valid sessionId is required.");
  }
  const user = auth.currentUser;
  if (!user) {
    throw new Error("Please sign in to accept this session.");
  }
  const result = await postSessionApi("accept", { sessionId, userId: user.uid });
  if (!result) {
    throw new Error("Unable to accept session right now.");
  }
  return result;
}

/**
 * Registers user check-in in a confirmed live session via the authoritative server endpoint.
 */
export async function joinLiveSession(
  sessionId: string,
  userId: string
): Promise<SessionPresenceResponse | null> {
  if (!sessionId || !userId) return null;

  try {
    const result = await postSessionApi("join", { sessionId, userId });
    console.log(`[SessionPresence] User "${userId}" checked into live session "${sessionId}"`);
    return result;
  } catch (err) {
    console.warn(`[SessionPresence] Non-blocking join notice for session "${sessionId}":`, err);
    return null;
  }
}

/**
 * Sends a 30s authenticated live-presence heartbeat to advance verified dual check-in overlap.
 */
export async function sendSessionHeartbeat(
  sessionId: string,
  userId: string
): Promise<SessionPresenceResponse | null> {
  if (!sessionId || !userId) return null;

  try {
    return await postSessionApi("heartbeat", { sessionId, userId });
  } catch (err) {
    logWarn("session.presence.heartbeat", err);
    return null;
  }
}

/**
 * Notifies the server that a participant left live session presence.
 */
export async function leaveLiveSession(
  sessionId: string,
  userId: string,
  _forceEnd: boolean = false
): Promise<SessionLeaveResult> {
  if (!sessionId || !userId) {
    return { remainingCount: 0, sessionEnded: false };
  }

  try {
    const res = await postSessionApi("leave", { sessionId, userId });
    return {
      remainingCount: Number(res?.remainingCount || 0),
      sessionEnded: Boolean(res?.sessionEnded),
      verifiedOverlapSeconds:
        typeof res?.verifiedOverlapSeconds === "number" ? res.verifiedOverlapSeconds : undefined,
    };
  } catch (err) {
    console.warn(`[SessionPresence] Error handling leave for "${sessionId}":`, err);
    return { remainingCount: 0, sessionEnded: false };
  }
}

/**
 * Fires a guaranteed background beacon/keepalive to /api/session/leave for tab closes & unloads.
 */
export function recordSessionLeaveBeacon(sessionId: string, userId: string, forceEnd: boolean = false): void {
  if (!sessionId || !userId) return;

  const currentToken = (auth.currentUser as any)?.accessToken || "";
  const send = (idToken: string) => {
    const payload = JSON.stringify({ sessionId, userId, forceEnd, idToken });

    try {
      const leaveApiUrl = getApiUrl("/api/session/leave");
      if (typeof navigator !== "undefined" && navigator.sendBeacon) {
        const blob = new Blob([payload], { type: "application/json" });
        const sent = navigator.sendBeacon(leaveApiUrl, blob);
        if (sent) return;
      }
    } catch (err) {
      logWarn("session.presence.sendBeacon", err);
    }

    try {
      const leaveApiUrl = getApiUrl("/api/session/leave");
      fetch(leaveApiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: payload,
        keepalive: true,
      }).catch((err) => {
        logWarn("session.presence.leaveFetch", err);
      });
    } catch (err) {
      logWarn("session.presence.leaveFetchSetup", err);
    }
  };

  if (auth.currentUser) {
    auth.currentUser.getIdToken().then(send).catch(() => send(currentToken));
  } else {
    send(currentToken);
  }
}
