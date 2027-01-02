export type FaceOffDifficulty = "Beginner" | "Intermediate" | "Advanced";
export type FaceOffSubmissionFormat = "image" | "text" | "link";
export type FaceOffBattleMode = "direct" | "open";
export type FaceOffJudgingMode = "community_only" | "community_plus_judges";

export type FaceOffStatus =
  | "pending_invite"
  | "open"
  | "submitting"
  | "voting"
  | "judging"
  | "completed"
  | "declined"
  | "cancelled"
  | "expired";

export interface FaceOffFinalScores {
  votesA: number;
  votesB: number;
  totalVotes: number;
  communityPctA: number;
  communityPctB: number;
  judgeAvgA: number | null;
  judgeAvgB: number | null;
  judgeCount: number;
  finalScoreA: number;
  finalScoreB: number;
  judgingMode: FaceOffJudgingMode;
  calculatedAtMs: number;
  xpAwarded: {
    creator: number;
    opponent: number;
  };
}

export interface FaceOffBattle {
  id: string;
  creatorId: string;
  creatorName: string;
  creatorUsername: string;
  creatorPhoto: string;
  creatorVerified?: boolean;
  opponentId: string | null;
  opponentName?: string;
  opponentUsername?: string;
  opponentPhoto?: string;
  opponentVerified?: boolean;
  participantIds: string[];
  skillName: string;
  skillNameLower: string;
  challengeTitle: string;
  challengeTitleLower: string;
  description: string;
  difficulty: FaceOffDifficulty;
  submissionFormat: FaceOffSubmissionFormat;
  referenceImageUrl?: string;
  referenceVideoUrl?: string;
  battleMode: FaceOffBattleMode;
  judgingMode: FaceOffJudgingMode;
  status: FaceOffStatus;
  isPublic: boolean;
  submittedUserIds: string[];
  thumbnailA?: string;
  thumbnailB?: string;
  votesCountA: number;
  votesCountB: number;
  totalVotes: number;
  likesCount?: number;
  commentsCount?: number;
  judgeIds: string[];
  judgeSubmittedIds: string[];
  createdAtMs: number;
  updatedAtMs: number;
  submissionDeadlineMs: number;
  votingStartedAtMs?: number | null;
  votingEndsAtMs?: number | null;
  winnerId?: string | null; // creatorId | opponentId | "draw" | null
  finalScores?: FaceOffFinalScores | null;
  xpAwardedAtMs?: number | null;
}

export type FaceOffCommentReportReason =
  | "spam"
  | "harassment"
  | "inappropriate"
  | "misinformation"
  | "other";

export interface FaceOffComment {
  id: string;
  battleId: string;
  authorId: string;
  authorName: string;
  authorUsername?: string;
  authorPhoto?: string;
  authorVerified?: boolean;
  text: string;
  likesCount: number;
  replyCount: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface FaceOffCommentReply {
  id: string;
  battleId: string;
  parentCommentId: string;
  replyToUserId?: string;
  replyToName?: string;
  authorId: string;
  authorName: string;
  authorUsername?: string;
  authorPhoto?: string;
  authorVerified?: boolean;
  text: string;
  likesCount: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface FaceOffSubmission {
  userId: string;
  battleId: string;
  projectTitle: string;
  projectDescription: string;
  submissionType: FaceOffSubmissionFormat;
  projectUrl: string;
  projectText?: string;
  thumbnailUrl: string;
  submittedAtMs: number;
  updatedAtMs: number;
  locked: boolean;
}

export interface FaceOffVote {
  voterId: string;
  selectedCompetitorId: string;
  createdAtMs: number;
}

export interface FaceOffJudgeAssignment {
  judgeId: string;
  judgeName: string;
  judgeUsername?: string;
  judgePhoto?: string;
  assignedBy: string;
  assignedAtMs: number;
  scored?: boolean;
}

export interface FaceOffJudgeScore {
  judgeId: string;
  judgeName: string;
  scoreA: number;
  scoreB: number;
  feedback?: string;
  submittedAtMs: number;
}

export interface FaceOffProfile {
  uid: string;
  fullName: string;
  username?: string;
  photoUrl?: string;
  wins: number;
  losses: number;
  draws: number;
  totalBattles: number;
  xp: number;
  lastRewardDateKey?: string;
  lastBattleId?: string;
  xpAchievedAtMs?: number;
  previousRank?: number;
  eligible?: boolean;
  suspended?: boolean;
  deleted?: boolean;
  updatedAtMs: number;
}

export interface FaceOffXpLedgerEntry {
  battleId: string;
  uid: string;
  xpDelta: number;
  outcome: "win" | "loss" | "draw";
  dateKey: string;
  awardedAtMs: number;
}

export type FaceOffRankingsPeriod = "all" | "weekly" | "monthly";

export interface FaceOffRankedEntry extends FaceOffProfile {
  rank: number;
  winRatePct: number | null;
  rankDelta: number | null;
}

export interface FaceOffSkillLeaderboard {
  skillSlug: string;
  skillKey: string;
  skillName: string;
  top100Uids: string[];
  entries: FaceOffRankedEntry[];
  totalRankedCount: number;
  lastBattleId: string;
  updatedAtMs: number;
}

export interface FaceOffUserSkillRank {
  skillSlug: string;
  skillKey: string;
  skillName: string;
  rank: number;
  xp: number;
  wins: number;
  losses: number;
  draws: number;
  totalBattles: number;
  winRatePct: number | null;
  totalRankedCount: number;
  updatedAtMs: number;
}

export interface FaceOffSavedChallenge {
  battleId: string;
  userId: string;
  savedAtMs: number;
  challengeTitle: string;
  skillName: string;
  creatorId: string;
  creatorName: string;
  creatorPhoto?: string;
  referenceImageUrl?: string;
  referenceVideoUrl?: string;
  thumbnailA?: string;
  thumbnailB?: string;
  status: string;
}

export interface FaceOffChatSharePayload {
  battleId: string;
  challengeTitle: string;
  skillName: string;
  creatorId?: string;
  creatorName: string;
  creatorPhoto?: string;
  opponentName?: string;
  status: string;
  battleMode?: FaceOffBattleMode;
  thumbnailUrl?: string;
  videoUrl?: string;
}
