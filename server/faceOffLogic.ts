import type {
  FaceOffBattle,
  FaceOffDifficulty,
  FaceOffJudgingMode,
  FaceOffSubmissionFormat,
  FaceOffBattleMode,
  FaceOffFinalScores,
  FaceOffProfile,
  FaceOffRankedEntry,
  FaceOffSkillLeaderboard,
  FaceOffUserSkillRank,
  FaceOffXpLedgerEntry,
} from "../src/types/faceOff.js";

export const FACE_OFF_VOTING_DURATION_MS = 24 * 60 * 60 * 1000;
export const FACE_OFF_REQUIRED_JUDGES = 3;
export const FACE_OFF_MIN_DEADLINE_MS = 15 * 60 * 1000;
export const FACE_OFF_MAX_DEADLINE_MS = 14 * 24 * 60 * 60 * 1000;
export const FACE_OFF_TOP_RANK_LIMIT = 100;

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

export function isFaceOffProfileEligible(
  profile: Partial<FaceOffProfile> | null | undefined,
  excludedUids?: ReadonlySet<string>
): boolean {
  if (!profile || typeof profile.uid !== "string" || !profile.uid.trim()) {
    return false;
  }
  if (excludedUids && excludedUids.has(profile.uid)) {
    return false;
  }
  if (profile.eligible === false || profile.suspended === true || profile.deleted === true) {
    return false;
  }
  return true;
}

/**
 * Deterministic Face-Off ranking comparator:
 * 1. Higher total XP ranks higher
 * 2. More wins breaks XP ties
 * 3. Earlier achievement of current XP (xpAchievedAtMs, fallback updatedAtMs) ranks higher
 * 4. Higher totalBattles ranks higher
 * 5. Lexical uid tie-breaker for strict total order
 */
export function compareFaceOffRankProfiles(
  a: Pick<FaceOffProfile, "uid" | "xp" | "wins" | "totalBattles" | "xpAchievedAtMs" | "updatedAtMs">,
  b: Pick<FaceOffProfile, "uid" | "xp" | "wins" | "totalBattles" | "xpAchievedAtMs" | "updatedAtMs">
): number {
  const xpDiff = Math.floor(Number(b.xp || 0)) - Math.floor(Number(a.xp || 0));
  if (xpDiff !== 0) return xpDiff;

  const winsDiff = Math.floor(Number(b.wins || 0)) - Math.floor(Number(a.wins || 0));
  if (winsDiff !== 0) return winsDiff;

  const aAchieved = Number(a.xpAchievedAtMs ?? a.updatedAtMs ?? Number.MAX_SAFE_INTEGER);
  const bAchieved = Number(b.xpAchievedAtMs ?? b.updatedAtMs ?? Number.MAX_SAFE_INTEGER);
  if (aAchieved !== bAchieved) return aAchieved - bAchieved;

  const battlesDiff =
    Math.floor(Number(b.totalBattles || 0)) - Math.floor(Number(a.totalBattles || 0));
  if (battlesDiff !== 0) return battlesDiff;

  return String(a.uid).localeCompare(String(b.uid));
}

export function buildGlobalLeaderboard(
  profiles: FaceOffProfile[],
  options?: {
    excludedUids?: ReadonlySet<string>;
    includeZeroXp?: boolean;
  }
): FaceOffRankedEntry[] {
  const deduped = new Map<string, FaceOffProfile>();
  for (const raw of profiles) {
    if (!isFaceOffProfileEligible(raw, options?.excludedUids)) continue;
    const normalized: FaceOffProfile = {
      ...raw,
      uid: raw.uid.trim(),
      fullName: raw.fullName?.trim() || "SwapSkill Member",
      wins: Math.max(0, Math.floor(Number(raw.wins || 0))),
      losses: Math.max(0, Math.floor(Number(raw.losses || 0))),
      draws: Math.max(0, Math.floor(Number(raw.draws || 0))),
      totalBattles: Math.max(0, Math.floor(Number(raw.totalBattles || 0))),
      xp: Math.max(0, Math.floor(Number(raw.xp || 0))),
      updatedAtMs: Math.floor(Number(raw.updatedAtMs || 0)),
    };

    if (!options?.includeZeroXp && normalized.xp <= 0) {
      continue;
    }

    const existing = deduped.get(normalized.uid);
    if (!existing || compareFaceOffRankProfiles(normalized, existing) < 0) {
      deduped.set(normalized.uid, normalized);
    }
  }

  const sorted = Array.from(deduped.values()).sort(compareFaceOffRankProfiles);

  return sorted.map((entry, idx) => {
    const rank = idx + 1;
    const winRatePct =
      entry.totalBattles > 0 ? Math.round((entry.wins / entry.totalBattles) * 100) : null;
    const rankDelta =
      typeof entry.previousRank === "number" && entry.previousRank > 0
        ? entry.previousRank - rank
        : null;
    return {
      ...entry,
      rank,
      winRatePct,
      rankDelta,
    };
  });
}

export function aggregatePeriodRankingsFromBattles(
  battles: Array<
    Pick<
      FaceOffBattle,
      | "id"
      | "status"
      | "winnerId"
      | "creatorId"
      | "creatorName"
      | "creatorUsername"
      | "creatorPhoto"
      | "opponentId"
      | "opponentName"
      | "opponentUsername"
      | "opponentPhoto"
      | "xpAwardedAtMs"
      | "updatedAtMs"
      | "finalScores"
    >
  >,
  sinceMs: number,
  profileByUid?: ReadonlyMap<string, FaceOffProfile>,
  excludedUids?: ReadonlySet<string>
): FaceOffRankedEntry[] {
  const accMap = new Map<string, FaceOffProfile>();
  const seenBattleIds = new Set<string>();

  for (const battle of battles) {
    if (!battle?.id || seenBattleIds.has(battle.id)) continue;
    if (battle.status !== "completed" || !battle.opponentId || !battle.winnerId) continue;

    const awardedAtMs = Number(
      battle.xpAwardedAtMs ?? battle.finalScores?.calculatedAtMs ?? battle.updatedAtMs ?? 0
    );
    if (!Number.isFinite(awardedAtMs) || awardedAtMs < sinceMs) continue;

    const xpAwarded = battle.finalScores?.xpAwarded;
    if (!xpAwarded) continue;

    seenBattleIds.add(battle.id);

    const sides: Array<{
      uid: string;
      name: string;
      username?: string;
      photo?: string;
      xpDelta: number;
      outcome: "win" | "loss" | "draw";
    }> = [
      {
        uid: battle.creatorId,
        name: battle.creatorName,
        username: battle.creatorUsername,
        photo: battle.creatorPhoto,
        xpDelta: Math.max(0, Math.floor(Number(xpAwarded.creator || 0))),
        outcome:
          battle.winnerId === "draw"
            ? "draw"
            : battle.winnerId === battle.creatorId
            ? "win"
            : "loss",
      },
      {
        uid: battle.opponentId,
        name: battle.opponentName || "Opponent",
        username: battle.opponentUsername || "",
        photo: battle.opponentPhoto || "",
        xpDelta: Math.max(0, Math.floor(Number(xpAwarded.opponent || 0))),
        outcome:
          battle.winnerId === "draw"
            ? "draw"
            : battle.winnerId === battle.opponentId
            ? "win"
            : "loss",
      },
    ];

    for (const side of sides) {
      if (!side.uid || side.xpDelta <= 0) continue;
      const knownProfile = profileByUid?.get(side.uid);
      if (knownProfile && !isFaceOffProfileEligible(knownProfile, excludedUids)) {
        continue;
      }
      if (excludedUids?.has(side.uid)) continue;

      const prev = accMap.get(side.uid);
      const nextXp = (prev?.xp || 0) + side.xpDelta;
      const nextXpAchievedAtMs = Math.max(prev?.xpAchievedAtMs || 0, awardedAtMs);

      accMap.set(side.uid, {
        uid: side.uid,
        fullName: knownProfile?.fullName || side.name || "SwapSkill Member",
        username: knownProfile?.username || side.username || "",
        photoUrl: knownProfile?.photoUrl || side.photo || "",
        wins: (prev?.wins || 0) + (side.outcome === "win" ? 1 : 0),
        losses: (prev?.losses || 0) + (side.outcome === "loss" ? 1 : 0),
        draws: (prev?.draws || 0) + (side.outcome === "draw" ? 1 : 0),
        totalBattles: (prev?.totalBattles || 0) + 1,
        xp: nextXp,
        xpAchievedAtMs: nextXpAchievedAtMs,
        updatedAtMs: Math.max(prev?.updatedAtMs || 0, awardedAtMs),
      });
    }
  }

  return buildGlobalLeaderboard(Array.from(accMap.values()), { excludedUids });
}

export function reconcileProfileWithXpLedger(
  profile: Pick<FaceOffProfile, "xp" | "totalBattles"> | null | undefined,
  ledgerEntries: FaceOffXpLedgerEntry[]
): {
  ledgerXpSum: number;
  ledgerBattleCount: number;
  matchesProfile: boolean;
  entries: FaceOffXpLedgerEntry[];
} {
  const uniqueByBattle = new Map<string, FaceOffXpLedgerEntry>();
  for (const entry of ledgerEntries) {
    if (!entry?.battleId) continue;
    if (!uniqueByBattle.has(entry.battleId)) {
      uniqueByBattle.set(entry.battleId, entry);
    }
  }
  const entries = Array.from(uniqueByBattle.values()).sort(
    (a, b) => (b.awardedAtMs || 0) - (a.awardedAtMs || 0)
  );
  const ledgerXpSum = entries.reduce((sum, e) => sum + Math.max(0, Math.floor(Number(e.xpDelta || 0))), 0);
  const ledgerBattleCount = entries.length;
  const profileXp = Math.max(0, Math.floor(Number(profile?.xp || 0)));
  const profileBattles = Math.max(0, Math.floor(Number(profile?.totalBattles || 0)));

  return {
    ledgerXpSum,
    ledgerBattleCount,
    matchesProfile: ledgerXpSum === profileXp && ledgerBattleCount === profileBattles,
    entries,
  };
}

export function canViewFaceOffVoteBreakdown(params: {
  isCompetitor: boolean;
  hasVoted: boolean;
  votingEnded: boolean;
  status?: string;
}): boolean {
  if (params.votingEnded || params.status === "completed" || params.status === "judging") {
    return true;
  }
  if (!params.isCompetitor && params.hasVoted) {
    return true;
  }
  return false;
}

export function normalizeFaceOffSkillKey(skillName: string): string {
  return String(skillName || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function toFaceOffSkillSlug(skillName: string): string {
  const normalized = normalizeFaceOffSkillKey(skillName);
  if (!normalized) return "skill";
  const readable = normalized
    .replace(/\+/g, "_plus_")
    .replace(/#/g, "_sharp_")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
  let hash = 0;
  for (let i = 0; i < normalized.length; i++) {
    hash = ((hash << 5) - hash + normalized.charCodeAt(i)) | 0;
  }
  const suffix = Math.abs(hash).toString(36).slice(0, 5) || "0";
  return `${readable || "skill"}_${suffix}`.slice(0, 80);
}

export type FaceOffSkillBattleInput = Pick<
  FaceOffBattle,
  | "id"
  | "status"
  | "skillName"
  | "skillNameLower"
  | "winnerId"
  | "creatorId"
  | "creatorName"
  | "creatorUsername"
  | "creatorPhoto"
  | "opponentId"
  | "opponentName"
  | "opponentUsername"
  | "opponentPhoto"
  | "xpAwardedAtMs"
  | "updatedAtMs"
  | "finalScores"
>;

/**
 * Builds the authoritative Global Top 100 leaderboard snapshot for a single skill
 * using the exact same verified Face-Off scoring & tie-breaking rules.
 */
export function buildSkillLeaderboardSnapshot(params: {
  skillName: string;
  battles: FaceOffSkillBattleInput[];
  profileByUid?: ReadonlyMap<string, FaceOffProfile>;
  excludedUids?: ReadonlySet<string>;
  lastBattleId?: string;
  nowMs?: number;
}): FaceOffSkillLeaderboard | null {
  const cleanSkillName = String(params.skillName || "").trim().replace(/\s+/g, " ");
  const skillKey = normalizeFaceOffSkillKey(cleanSkillName);
  if (!skillKey) return null;

  const matchingCompleted = params.battles.filter((b) => {
    if (!b?.id || b.status !== "completed" || !b.opponentId || !b.winnerId) return false;
    if (!b.finalScores?.xpAwarded) return false;
    const battleSkillKey = normalizeFaceOffSkillKey(b.skillNameLower || b.skillName || "");
    return battleSkillKey === skillKey;
  });

  if (matchingCompleted.length === 0) {
    return null;
  }

  // Pick canonical display name from latest completed battle if caller passed lowercase
  let latestBattle = matchingCompleted[0];
  let latestAwardedMs = Number(
    latestBattle.xpAwardedAtMs ?? latestBattle.finalScores?.calculatedAtMs ?? latestBattle.updatedAtMs ?? 0
  );
  for (let i = 1; i < matchingCompleted.length; i++) {
    const candidate = matchingCompleted[i];
    const ts = Number(
      candidate.xpAwardedAtMs ?? candidate.finalScores?.calculatedAtMs ?? candidate.updatedAtMs ?? 0
    );
    if (ts >= latestAwardedMs) {
      latestBattle = candidate;
      latestAwardedMs = ts;
    }
  }

  const displaySkillName =
    String(latestBattle.skillName || cleanSkillName).trim().slice(0, 80) || cleanSkillName.slice(0, 80);

  const allRanked = aggregatePeriodRankingsFromBattles(
    matchingCompleted,
    0,
    params.profileByUid,
    params.excludedUids
  ).filter((entry) => entry.xp > 0 && entry.totalBattles > 0);

  const topEntries = allRanked.slice(0, FACE_OFF_TOP_RANK_LIMIT);
  const top100Uids = topEntries.map((entry) => entry.uid);

  return {
    skillSlug: toFaceOffSkillSlug(skillKey),
    skillKey: skillKey.slice(0, 80),
    skillName: displaySkillName,
    top100Uids,
    entries: topEntries,
    totalRankedCount: allRanked.length,
    lastBattleId: params.lastBattleId || latestBattle.id,
    updatedAtMs: Math.floor(Number(params.nowMs ?? Date.now())),
  };
}

/**
 * Extracts verified Global Top 100 skill rankings for a specific user directly
 * from authoritative skill leaderboard snapshots, ordered by highest rank first (#1 before #12).
 */
export function extractUserTopSkillRanks(
  uid: string,
  skillLeaderboards: ReadonlyArray<FaceOffSkillLeaderboard>
): FaceOffUserSkillRank[] {
  const cleanUid = String(uid || "").trim();
  if (!cleanUid || !Array.isArray(skillLeaderboards) || skillLeaderboards.length === 0) {
    return [];
  }

  const bySkillKey = new Map<string, FaceOffUserSkillRank>();

  for (const lb of skillLeaderboards) {
    if (!lb || !Array.isArray(lb.entries) || lb.entries.length === 0) continue;
    const skillKey = normalizeFaceOffSkillKey(lb.skillKey || lb.skillName || "");
    if (!skillKey) continue;

    // Derive verified rank strictly from the ordered entries list (never trust stale arrays blindly)
    const idx = lb.entries.findIndex((e) => e && e.uid === cleanUid);
    if (idx === -1) continue;

    const entry = lb.entries[idx];
    const verifiedRank = typeof entry.rank === "number" && entry.rank >= 1 ? Math.floor(entry.rank) : idx + 1;
    if (verifiedRank < 1 || verifiedRank > FACE_OFF_TOP_RANK_LIMIT) continue;
    if (Math.floor(Number(entry.xp || 0)) <= 0 || Math.floor(Number(entry.totalBattles || 0)) <= 0) {
      continue;
    }

    const candidate: FaceOffUserSkillRank = {
      skillSlug: lb.skillSlug || toFaceOffSkillSlug(skillKey),
      skillKey,
      skillName: String(lb.skillName || skillKey).trim(),
      rank: verifiedRank,
      xp: Math.floor(Number(entry.xp || 0)),
      wins: Math.max(0, Math.floor(Number(entry.wins || 0))),
      losses: Math.max(0, Math.floor(Number(entry.losses || 0))),
      draws: Math.max(0, Math.floor(Number(entry.draws || 0))),
      totalBattles: Math.max(0, Math.floor(Number(entry.totalBattles || 0))),
      winRatePct:
        typeof entry.winRatePct === "number"
          ? entry.winRatePct
          : entry.totalBattles > 0
          ? Math.round((entry.wins / entry.totalBattles) * 100)
          : null,
      totalRankedCount: Math.max(verifiedRank, Math.floor(Number(lb.totalRankedCount || lb.entries.length))),
      updatedAtMs: Math.floor(Number(lb.updatedAtMs || 0)),
    };

    const existing = bySkillKey.get(skillKey);
    if (!existing || candidate.updatedAtMs >= existing.updatedAtMs) {
      bySkillKey.set(skillKey, candidate);
    }
  }

  return Array.from(bySkillKey.values()).sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (b.xp !== a.xp) return b.xp - a.xp;
    if (b.wins !== a.wins) return b.wins - a.wins;
    if (b.totalBattles !== a.totalBattles) return b.totalBattles - a.totalBattles;
    return a.skillName.localeCompare(b.skillName);
  });
}
