import type {
  FaceOffDifficulty,
  FaceOffJudgingMode,
  FaceOffSubmissionFormat,
  FaceOffBattleMode,
  FaceOffFinalScores,
} from "../src/types/faceOff.js";

export const FACE_OFF_VOTING_DURATION_MS = 24 * 60 * 60 * 1000;
export const FACE_OFF_REQUIRED_JUDGES = 3;
export const FACE_OFF_MIN_DEADLINE_MS = 15 * 60 * 1000;
export const FACE_OFF_MAX_DEADLINE_MS = 14 * 24 * 60 * 60 * 1000;

export const ALLOWED_DIFFICULTIES: readonly FaceOffDifficulty[] = [
  "Beginner",
  "Intermediate",
  "Advanced",
];
export const ALLOWED_FORMATS: readonly FaceOffSubmissionFormat[] = [
  "image",
  "text",
  "link",
];
export const ALLOWED_BATTLE_MODES: readonly FaceOffBattleMode[] = [
  "direct",
  "open",
];
export const ALLOWED_JUDGING_MODES: readonly FaceOffJudgingMode[] = [
  "community_only",
  "community_plus_judges",
];

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().trim();
  if (!h) return true;
  if (
    h === "localhost" ||
    h === "0.0.0.0" ||
    h === "::1" ||
    h === "[::1]" ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
  ) {
    return true;
  }

  // IPv4 literal check for private / loopback / link-local ranges
  const ipv4Match = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, aStr, bStr] = ipv4Match;
    const a = Number(aStr);
    const b = Number(bStr);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

/**
 * Validates and normalizes an external project URL (e.g. GitHub, portfolio, deployed site).
 * Strictly permits https:// (or http://) public hosts and rejects local/private/script URIs.
 */
export function sanitizeServerExternalUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1000) return "";
  const withScheme =
    trimmed.startsWith("http://") || trimmed.startsWith("https://")
      ? trimmed
      : `https://${trimmed}`;

  try {
    const parsed = new URL(withScheme);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== "https:" && protocol !== "http:") return "";
    if (!parsed.hostname || !parsed.hostname.includes(".")) return "";
    if (isPrivateOrLocalHostname(parsed.hostname)) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

/**
 * Validates an image URL from Cloudinary or compressed offline preview data URI (bounded length).
 */
export function sanitizeServerImageUrl(rawUrl: unknown, allowDataImage = true): string {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";

  if (trimmed.startsWith("data:image/")) {
    if (!allowDataImage) return "";
    if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
      return "";
    }
    if (trimmed.length > 260_000) return "";
    return trimmed;
  }

  if (trimmed.length > 1200) return "";
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== "https:" && protocol !== "http:") return "";
    if (isPrivateOrLocalHostname(parsed.hostname)) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

export function round2(num: number): number {
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

export function getUtcDateKey(timestampMs: number): string {
  return new Date(timestampMs).toISOString().slice(0, 10);
}

export interface CalculateResultInput {
  creatorId: string;
  opponentId: string;
  judgingMode: FaceOffJudgingMode;
  votesCountA: number;
  votesCountB: number;
  judgeScores: Array<{ scoreA: number; scoreB: number }>;
  calculatedAtMs: number;
  creatorLastRewardDateKey?: string;
  opponentLastRewardDateKey?: string;
}

export interface CalculateResultOutput {
  winnerId: string; // creatorId | opponentId | "draw"
  finalScores: FaceOffFinalScores;
  creatorXpDelta: number;
  opponentXpDelta: number;
  dateKey: string;
}

/**
 * Pure deterministic finalization & XP calculation for Skill Face-Off.
 * - Community Only: 100% community votes (draw if equal).
 * - Community + Judges: 70% community vote percentage + 30% judge score percentage.
 *   Tie-breaker: higher judge average score, else "draw".
 * - XP: +10 completion each, +30 win (+15 draw), +5 first completed battle of UTC day.
 */
export function calculateFaceOffResult(input: CalculateResultInput): CalculateResultOutput {
  const votesA = Math.max(0, Math.floor(Number(input.votesCountA) || 0));
  const votesB = Math.max(0, Math.floor(Number(input.votesCountB) || 0));
  const totalVotes = votesA + votesB;

  const communityPctA = totalVotes > 0 ? round2((votesA / totalVotes) * 100) : 50;
  const communityPctB = totalVotes > 0 ? round2((votesB / totalVotes) * 100) : 50;

  let judgeAvgA: number | null = null;
  let judgeAvgB: number | null = null;
  const judgeCount = input.judgeScores.length;

  if (judgeCount > 0) {
    const sumA = input.judgeScores.reduce((acc, s) => acc + Number(s.scoreA || 0), 0);
    const sumB = input.judgeScores.reduce((acc, s) => acc + Number(s.scoreB || 0), 0);
    judgeAvgA = round2(sumA / judgeCount);
    judgeAvgB = round2(sumB / judgeCount);
  }

  let finalScoreA = communityPctA;
  let finalScoreB = communityPctB;
  let winnerId = "draw";

  if (input.judgingMode === "community_plus_judges" && judgeAvgA !== null && judgeAvgB !== null) {
    const judgePctA = (judgeAvgA / 10) * 100;
    const judgePctB = (judgeAvgB / 10) * 100;
    finalScoreA = round2(communityPctA * 0.7 + judgePctA * 0.3);
    finalScoreB = round2(communityPctB * 0.7 + judgePctB * 0.3);

    if (finalScoreA > finalScoreB) {
      winnerId = input.creatorId;
    } else if (finalScoreB > finalScoreA) {
      winnerId = input.opponentId;
    } else if (judgeAvgA > judgeAvgB) {
      winnerId = input.creatorId;
    } else if (judgeAvgB > judgeAvgA) {
      winnerId = input.opponentId;
    } else {
      winnerId = "draw";
    }
  } else {
    if (votesA > votesB) {
      winnerId = input.creatorId;
    } else if (votesB > votesA) {
      winnerId = input.opponentId;
    } else {
      winnerId = "draw";
    }
  }

  const dateKey = getUtcDateKey(input.calculatedAtMs);
  const creatorDailyBonus = input.creatorLastRewardDateKey !== dateKey ? 5 : 0;
  const opponentDailyBonus = input.opponentLastRewardDateKey !== dateKey ? 5 : 0;

  let creatorOutcomeBonus = 0;
  let opponentOutcomeBonus = 0;
  if (winnerId === "draw") {
    creatorOutcomeBonus = 15;
    opponentOutcomeBonus = 15;
  } else if (winnerId === input.creatorId) {
    creatorOutcomeBonus = 30;
  } else if (winnerId === input.opponentId) {
    opponentOutcomeBonus = 30;
  }

  const creatorXpDelta = 10 + creatorOutcomeBonus + creatorDailyBonus;
  const opponentXpDelta = 10 + opponentOutcomeBonus + opponentDailyBonus;

  const finalScores: FaceOffFinalScores = {
    votesA,
    votesB,
    totalVotes,
    communityPctA,
    communityPctB,
    judgeAvgA,
    judgeAvgB,
    judgeCount,
    finalScoreA,
    finalScoreB,
    judgingMode: input.judgingMode,
    calculatedAtMs: input.calculatedAtMs,
    xpAwarded: {
      creator: creatorXpDelta,
      opponent: opponentXpDelta,
    },
  };

  return {
    winnerId,
    finalScores,
    creatorXpDelta,
    opponentXpDelta,
    dateKey,
  };
}

export function shouldFallbackFromFaceOffHttpStatus(status: number, code?: string): boolean {
  return (
    status === 404 ||
    status === 405 ||
    status >= 500 ||
    code === "ADMIN_DB_UNAVAILABLE"
  );
}

export function isFaceOffBattleDeadlineExpired(
  battle: { status: string; submissionDeadlineMs?: number | null },
  nowMs = Date.now()
): boolean {
  if (["declined", "cancelled", "expired"].includes(battle.status)) {
    return true;
  }
  if (
    ["pending_invite", "open", "submitting"].includes(battle.status) &&
    typeof battle.submissionDeadlineMs === "number" &&
    battle.submissionDeadlineMs > 0 &&
    battle.submissionDeadlineMs <= nowMs
  ) {
    return true;
  }
  return false;
}

export function groupMyFaceOffBattles<
  T extends {
    status: string;
    opponentId?: string | null;
    submissionDeadlineMs?: number | null;
  }
>(
  battles: T[],
  currentUserId: string,
  nowMs = Date.now()
): {
  pendingInvites: T[];
  active: T[];
  completed: T[];
  archived: T[];
} {
  const pendingInvites: T[] = [];
  const active: T[] = [];
  const completed: T[] = [];
  const archived: T[] = [];

  for (const b of battles) {
    if (b.status === "completed") {
      completed.push(b);
      continue;
    }

    if (isFaceOffBattleDeadlineExpired(b, nowMs)) {
      archived.push(b);
      continue;
    }

    if (b.status === "pending_invite" && b.opponentId === currentUserId) {
      pendingInvites.push(b);
      continue;
    }

    active.push(b);
  }

  return { pendingInvites, active, completed, archived };
}
