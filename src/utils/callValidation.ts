export const CALL_ID_REGEX = /^[A-Za-z0-9_.:-]{1,128}$/;
export const INCOMING_CALL_MAX_AGE_MS = 90_000;
export const INCOMING_CALL_MAX_FUTURE_SKEW_MS = 180_000;

export type CanonicalCallStatus =
  | "calling"
  | "ringing"
  | "accepting"
  | "connecting"
  | "connected"
  | "in_call"
  | "ended"
  | "cancelled"
  | "rejected"
  | "missed"
  | "busy";

export const TERMINAL_CALL_STATUSES = new Set<string>([
  "ended",
  "cancelled",
  "rejected",
  "missed",
  "busy",
]);

export const CONNECTED_CALL_STATUSES = new Set<string>(["connected", "in_call"]);

export const ACTIVE_CALL_STATUSES = new Set<string>([
  "calling",
  "ringing",
  "accepting",
  "connecting",
  "connected",
  "in_call",
]);

export function isValidCallId(callId: unknown): callId is string {
  if (typeof callId !== "string") return false;
  const trimmed = callId.trim();
  return CALL_ID_REGEX.test(trimmed);
}

export function isValidParticipantId(uid: unknown): uid is string {
  if (typeof uid !== "string") return false;
  const trimmed = uid.trim();
  if (!trimmed || trimmed === "current_user" || trimmed === "null" || trimmed === "undefined") {
    return false;
  }
  return CALL_ID_REGEX.test(trimmed);
}

export function isTerminalCallStatus(status: unknown): boolean {
  return typeof status === "string" && TERMINAL_CALL_STATUSES.has(status.trim().toLowerCase());
}

export function isConnectedCallStatus(status: unknown): boolean {
  return typeof status === "string" && CONNECTED_CALL_STATUSES.has(status.trim().toLowerCase());
}

export function isActiveCallStatus(status: unknown): boolean {
  return typeof status === "string" && ACTIVE_CALL_STATUSES.has(status.trim().toLowerCase());
}

export function parseCallTimestampMs(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;

  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const numeric = Number(trimmed);
      return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
    }
    // Reject bare negative numbers or partial garbage strings
    if (/^-/.test(trimmed)) return null;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }

  if (typeof raw === "object") {
    const obj = raw as { toMillis?: () => number; seconds?: number; nanoseconds?: number };
    if (typeof obj.toMillis === "function") {
      try {
        const ms = obj.toMillis();
        return Number.isFinite(ms) && ms > 0 ? ms : null;
      } catch {
        return null;
      }
    }
    if (typeof obj.seconds === "number" && Number.isFinite(obj.seconds) && obj.seconds > 0) {
      const nanos = typeof obj.nanoseconds === "number" && Number.isFinite(obj.nanoseconds) ? obj.nanoseconds : 0;
      const ms = obj.seconds * 1000 + Math.floor(nanos / 1_000_000);
      return Number.isFinite(ms) && ms > 0 ? ms : null;
    }
  }

  return null;
}

export interface TimestampValidationResult {
  valid: boolean;
  timestampMs: number | null;
  reason?: "missing_or_malformed_timestamp" | "expired_timestamp" | "future_timestamp";
}

export function validateIncomingCallTimestamp(
  rawTimestamp: unknown,
  now: number = Date.now(),
  maxAgeMs: number = INCOMING_CALL_MAX_AGE_MS,
  maxFutureSkewMs: number = INCOMING_CALL_MAX_FUTURE_SKEW_MS
): TimestampValidationResult {
  const ts = parseCallTimestampMs(rawTimestamp);
  if (ts === null) {
    return { valid: false, timestampMs: null, reason: "missing_or_malformed_timestamp" };
  }
  if (ts > now + maxFutureSkewMs) {
    return { valid: false, timestampMs: ts, reason: "future_timestamp" };
  }
  if (now - ts > maxAgeMs) {
    return { valid: false, timestampMs: ts, reason: "expired_timestamp" };
  }
  return { valid: true, timestampMs: ts };
}

export interface IncomingCallValidationInput {
  callId: unknown;
  callerId: unknown;
  receiverId?: unknown;
  currentUserId: unknown;
  timestamp: unknown;
  now?: number;
  maxAgeMs?: number;
  maxFutureSkewMs?: number;
}

export interface IncomingCallValidationResult {
  valid: boolean;
  reason?:
    | "invalid_call_id"
    | "invalid_caller_id"
    | "invalid_current_user"
    | "self_call"
    | "wrong_receiver"
    | "missing_or_malformed_timestamp"
    | "expired_timestamp"
    | "future_timestamp";
  timestampMs: number | null;
}

export function validateIncomingCallEvent(
  input: IncomingCallValidationInput
): IncomingCallValidationResult {
  if (!isValidCallId(input.callId)) {
    return { valid: false, reason: "invalid_call_id", timestampMs: null };
  }
  if (!isValidParticipantId(input.callerId)) {
    return { valid: false, reason: "invalid_caller_id", timestampMs: null };
  }
  if (!isValidParticipantId(input.currentUserId)) {
    return { valid: false, reason: "invalid_current_user", timestampMs: null };
  }

  const normalizedCaller = String(input.callerId).trim();
  const normalizedCurrentUser = String(input.currentUserId).trim();
  if (normalizedCaller === normalizedCurrentUser) {
    return { valid: false, reason: "self_call", timestampMs: null };
  }

  if (input.receiverId !== undefined && input.receiverId !== null && String(input.receiverId).trim() !== "") {
    if (String(input.receiverId).trim() !== normalizedCurrentUser) {
      return { valid: false, reason: "wrong_receiver", timestampMs: null };
    }
  }

  const tsRes = validateIncomingCallTimestamp(
    input.timestamp,
    input.now ?? Date.now(),
    input.maxAgeMs ?? INCOMING_CALL_MAX_AGE_MS,
    input.maxFutureSkewMs ?? INCOMING_CALL_MAX_FUTURE_SKEW_MS
  );
  if (!tsRes.valid) {
    return { valid: false, reason: tsRes.reason, timestampMs: tsRes.timestampMs };
  }

  return { valid: true, timestampMs: tsRes.timestampMs };
}

/**
 * Validates whether transitioning a Firestore call status from `fromStatus` to `toStatus` is permitted.
 * Terminal statuses cannot resurrect or flip to a different terminal status.
 * Connected calls can only transition to `ended` (never regressed to `calling`/`ringing`/`accepting`/`connecting`
 * and never overwritten as `rejected`/`missed`/`cancelled`).
 */
export function canTransitionCallStatus(fromStatus: string | null | undefined, toStatus: string): boolean {
  const from = (fromStatus || "").trim().toLowerCase();
  const to = (toStatus || "").trim().toLowerCase();
  if (!to) return false;
  if (!from) {
    return to === "calling" || to === "ringing";
  }
  if (from === to) {
    return true;
  }
  if (TERMINAL_CALL_STATUSES.has(from)) {
    return false;
  }
  if (CONNECTED_CALL_STATUSES.has(from)) {
    return to === "ended" || (from === "connected" && to === "in_call") || (from === "in_call" && to === "connected");
  }
  if (from === "connecting") {
    return to === "connected" || to === "in_call" || TERMINAL_CALL_STATUSES.has(to);
  }
  if (from === "accepting") {
    return to === "connecting" || to === "connected" || to === "in_call" || TERMINAL_CALL_STATUSES.has(to);
  }
  if (from === "ringing") {
    return to === "accepting" || to === "connecting" || to === "connected" || to === "in_call" || TERMINAL_CALL_STATUSES.has(to);
  }
  if (from === "calling") {
    return to === "ringing" || to === "accepting" || to === "connecting" || to === "connected" || to === "in_call" || TERMINAL_CALL_STATUSES.has(to);
  }
  return false;
}
