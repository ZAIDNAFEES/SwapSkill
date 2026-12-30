export interface CallLogMessageLike {
  type?: string;
  text?: string;
  senderId?: string;
  createdAt?: any;
  timestamp?: any;
  clientTimestamp?: any;
  callData?: {
    callId?: string;
    callType?: "video" | "audio" | string;
    status?:
      | "accepted"
      | "completed"
      | "ended"
      | "missed"
      | "unanswered"
      | "declined"
      | "failed"
      | string;
    durationSeconds?: number;
    callerId?: string;
    callerName?: string;
    receiverId?: string;
    receiverName?: string;
  };
}

export interface FormattedCallHistoryEvent {
  title: string;
  subtitle: string;
  durationStr: string;
  statusLabel: string;
  isVideo: boolean;
  isAccepted: boolean;
  isMissed: boolean;
  isUnanswered: boolean;
  isDeclined: boolean;
  isFailed: boolean;
  isOutgoing: boolean;
}

const EXPLICIT_NON_CALL_CHAT_TYPES = new Set([
  "chat",
  "message",
  "message_request",
  "chat_message",
  "note_reply",
]);

/**
 * Returns true if an Activity / users/{uid}/notifications item represents any call event
 * (incoming call, missed call, declined/rejected call, cancelled/ended call, or outgoing call).
 * Used across AppContext, HomeView, and NotificationsDrawer so calls never leak into in-app Activity.
 */
export function isCallActivityNotification(n: any): boolean {
  if (!n || typeof n !== "object") return false;
  const nested = n.data && typeof n.data === "object" ? n.data : {};
  const rawType = String(n.type || nested.type || "")
    .toLowerCase()
    .trim();

  if (rawType.startsWith("faceoff") || rawType.includes("comment")) {
    return false;
  }

  if (
    rawType === "incoming_call" ||
    rawType === "call" ||
    rawType === "missed_call" ||
    rawType === "rejected_call" ||
    rawType === "call_missed" ||
    rawType === "call_rejected" ||
    rawType === "call_declined" ||
    rawType === "call_cancelled" ||
    rawType === "call_ended" ||
    rawType === "outgoing_call" ||
    rawType.includes("call")
  ) {
    return true;
  }

  if (Boolean(n.callId || nested.callId || n.callType || nested.callType)) {
    return true;
  }

  const rawMsg = String(n.message || n.body || nested.fullMessage || "")
    .toLowerCase()
    .trim();
  const rawTitle = String(n.title || nested.title || "")
    .toLowerCase()
    .trim();

  if (rawTitle.includes("incoming swapskill call") || rawTitle.includes("missed call")) {
    return true;
  }

  if (!EXPLICIT_NON_CALL_CHAT_TYPES.has(rawType)) {
    if (
      rawMsg.includes("is calling") ||
      rawMsg.includes("missed call") ||
      rawMsg.includes("missed video call") ||
      rawMsg.includes("missed voice call") ||
      rawMsg.includes("rejected call") ||
      rawMsg.includes("declined call") ||
      rawMsg.includes("voice call") ||
      rawMsg.includes("video call")
    ) {
      return true;
    }
  }

  return false;
}

const EXPLICIT_SESSION_OR_CONNECTION_PREFIXES = [
  "booking",
  "session",
  "follower",
  "follow_request",
  "connection",
  "review",
  "faceoff",
  "battle",
];

/**
 * Returns true if a notification item represents a DM / chat message / message request / note reply.
 * Messages are handled natively by the Chats tab and push notifications, never in-app Activity Center.
 */
export function isMessageActivityNotification(n: any): boolean {
  if (!n || typeof n !== "object") return false;
  const nested = n.data && typeof n.data === "object" ? n.data : {};
  const rawType = String(n.type || nested.type || "")
    .toLowerCase()
    .trim();

  if (rawType.startsWith("faceoff") || rawType.includes("comment")) {
    return false;
  }

  if (
    rawType === "chat" ||
    rawType === "message" ||
    rawType === "message_request" ||
    rawType === "chat_message" ||
    rawType === "note_reply" ||
    rawType === "direct_message" ||
    rawType === "dm"
  ) {
    return true;
  }

  const isSessionOrConnection = EXPLICIT_SESSION_OR_CONNECTION_PREFIXES.some((prefix) =>
    rawType.includes(prefix)
  );
  if (isSessionOrConnection) {
    return false;
  }

  if (Boolean(n.chatId || nested.chatId || n.messageId || nested.messageId)) {
    return true;
  }

  const rawMsg = String(n.message || n.body || nested.fullMessage || "")
    .toLowerCase()
    .trim();
  if (
    rawMsg.includes("sent you a message") ||
    rawMsg.includes("message request") ||
    rawMsg.includes("replied to your note")
  ) {
    return true;
  }

  return false;
}

/**
 * Returns true if a notification must be excluded from the in-app Activity Center
 * (both calls and messages are excluded at the data/filtering level).
 */
export function isExcludedFromActivityCenter(n: any): boolean {
  return isCallActivityNotification(n) || isMessageActivityNotification(n);
}

/**
 * Returns true if a chat message document represents an in-DM call history log.
 */
export function isCallLogMessage(m: CallLogMessageLike | null | undefined): boolean {
  if (!m) return false;
  if (m.type === "call_log" || Boolean(m.callData)) return true;
  const text = typeof m.text === "string" ? m.text.trim() : "";
  if (!text) return false;
  return (
    text.startsWith("📞") ||
    text.startsWith("Voice call") ||
    text.startsWith("Video call") ||
    text.startsWith("Outgoing voice call") ||
    text.startsWith("Outgoing video call") ||
    text.startsWith("Incoming voice call") ||
    text.startsWith("Incoming video call") ||
    text.startsWith("Missed video call") ||
    text.startsWith("Missed voice call") ||
    text.startsWith("Missed call") ||
    text.startsWith("Declined ") ||
    text === "Call declined" ||
    text === "Unable to connect"
  );
}

export function formatCallDuration(durationSeconds?: number): string {
  if (!durationSeconds || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return "";
  }
  const totalSecs = Math.floor(durationSeconds);
  const hours = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;
  if (hours > 0) {
    return `${hours}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

/**
 * Formats a WhatsApp-style DM call history event distinctly for caller vs callee,
 * including call type, direction, status (accepted, missed, unanswered, declined, ended), timestamp, and duration.
 */
export function formatCallHistoryEvent(
  m: CallLogMessageLike,
  currentUserId: string,
  formattedTime: string = ""
): FormattedCallHistoryEvent {
  const text = typeof m.text === "string" ? m.text : "";
  const lowerText = text.toLowerCase();

  const isVideo =
    m.callData?.callType === "video" ||
    (!m.callData?.callType && lowerText.includes("video"));

  const statusRaw = String(m.callData?.status || "").toLowerCase();
  const isUnanswered =
    statusRaw === "unanswered" ||
    (!statusRaw && (lowerText.includes("no answer") || lowerText.includes("unanswered")));
  const isMissed =
    statusRaw === "missed" || (!statusRaw && lowerText.includes("missed"));
  const isDeclined =
    statusRaw === "declined" || (!statusRaw && lowerText.includes("declined"));
  const isFailed =
    statusRaw === "failed" || (!statusRaw && lowerText.includes("unable to connect"));
  const isAccepted = statusRaw === "accepted";

  const isOutgoing = m.callData?.callerId
    ? m.callData.callerId === currentUserId
    : Boolean(m.senderId && m.senderId === currentUserId);

  let durationStr = formatCallDuration(m.callData?.durationSeconds);
  if (!durationStr && text.includes("·")) {
    const candidate = text.split("·")[1]?.trim() || "";
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(candidate)) {
      durationStr = candidate;
    }
  }

  const noun = isVideo ? "video call" : "voice call";
  let title = "";
  let statusLabel = "Ended";
  const subParts: string[] = [];

  if (isFailed) {
    title = isOutgoing
      ? `Outgoing ${noun}`
      : isVideo
      ? "Video call couldn't connect"
      : "Voice call couldn't connect";
    statusLabel = "Failed";
    subParts.push("Unable to connect");
  } else if (isUnanswered) {
    if (isOutgoing) {
      title = `Outgoing ${noun}`;
      statusLabel = "Unanswered";
      subParts.push("Unanswered");
    } else {
      title = `Missed ${noun}`;
      statusLabel = "Missed";
      subParts.push("Unanswered");
    }
  } else if (isMissed) {
    if (isOutgoing) {
      title = `Outgoing ${noun}`;
      statusLabel = "Unanswered";
      subParts.push("No answer");
    } else {
      title = `Missed ${noun}`;
      statusLabel = "Missed";
    }
  } else if (isDeclined) {
    if (isOutgoing) {
      title = `Outgoing ${noun}`;
      statusLabel = "Declined";
      subParts.push("Declined");
    } else {
      title = `Declined ${noun}`;
      statusLabel = "Declined";
    }
  } else if (isAccepted) {
    title = isOutgoing ? `Outgoing ${noun}` : `Incoming ${noun}`;
    statusLabel = "Accepted";
    subParts.push("Accepted");
  } else {
    title = isOutgoing ? `Outgoing ${noun}` : `Incoming ${noun}`;
    statusLabel = durationStr ? durationStr : "Ended";
    subParts.push(durationStr || "Ended");
  }

  if (formattedTime) {
    subParts.push(formattedTime);
  }

  return {
    title,
    subtitle: subParts.join(" · "),
    durationStr,
    statusLabel,
    isVideo,
    isAccepted,
    isMissed: isMissed || isUnanswered,
    isUnanswered,
    isDeclined,
    isFailed,
    isOutgoing,
  };
}
