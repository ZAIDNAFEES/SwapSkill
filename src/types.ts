export interface UserNote {
  text: string;
  moodEmoji?: string;
  moodLabel?: string;
  createdAt: number;
  expiresAt: number;
}

export interface UserProfile {
  uid: string;
  email: string;
  fullName: string;
  username: string;
  country: string;
  countryCode: string;
  city: string;
  languages: string[];
  skillsToTeach: string[];
  skillsToLearn: string[];
  bio: string;
  availability: string;
  timezone: string;
  createdAt: any; // Firestore Timestamp
  photoUrl: string;
  profilePhotoUrl?: string;
  coverUrl?: string;
  coverPhotoUrl?: string;
  photoRemoved?: boolean;
  coverRemoved?: boolean;
  followersCount: number;
  followingCount: number;
  points: number;
  sessionsCount: number;
  rating: number;
  reviewCount?: number;
  instagram?: string;
  linkedin?: string;
  github?: string;
  portfolio?: string;
  website?: string;
  followingList?: string[];
  followers?: string[];
  following?: string[];
  blockedUsers?: string[];
  verified?: boolean;
  verificationStatus?: "none" | "pending" | "approved" | "rejected" | "revoked";
  verificationTier?: "notable" | "mentor" | "creator" | "verified";
  verificationBadgeLabel?: string;
  verifiedAt?: any;
  verifiedBy?: string;
  displayName?: string;
  photoURL?: string;
  matchScore?: number;
  isStealthMode?: boolean;
  isOnlineVisible?: boolean;
  isDeleted?: boolean;
  deleted?: boolean;
  status?: string;
  ageConfirmed18Plus?: boolean;
  ageConfirmedAt?: any;
  activeNote?: UserNote | null;
  // Skill Quality & Verification
  skillProficiencies?: Record<string, "Beginner" | "Intermediate" | "Advanced" | "Expert">;
  learnSkillLevels?: Record<string, "Beginner" | "Intermediate" | "Advanced" | "Expert" | "Any Level">;
  skillCredentials?: Record<string, string>;
  skillRatings?: Record<string, { rating: number; count: number }>;
  swapCredits?: number;
  notificationSettings?: {
    // Sound & Haptic switches
    notificationSounds?: boolean;
    callRingtone?: boolean;
    chatSounds?: boolean;
    sessionReminderSounds?: boolean;
    vibrationFeedback?: boolean;
    
    // Notification Delivery switches
    directMessages?: boolean;
    bookingRequests?: boolean;
    newFollowers?: boolean;
    completedReviews?: boolean;
  };
}

export type ChatDbSource = "primary" | "legacyDefault";

export interface ChatSourceRef {
  id: string;
  collection: "conversations" | "chats";
  dbSource: ChatDbSource;
}

export interface Chat {
  id: string;
  participantIds: string[];
  lastMessage: string;
  lastMessageSenderId: string;
  lastMessageTime: any; // Firestore Timestamp
  lastMessageAt?: any; // Firestore Timestamp
  lastMessageStatus?: 'sent' | 'delivered' | 'seen';
  lastMessageId?: string;
  updatedAt?: any;
  createdAt?: any;
  unreadCount: { [userId: string]: number };
  unreadMentionCount?: { [userId: string]: number };
  lastMessageHasMention?: boolean;
  mutedUsers?: string[];
  pinnedUsers?: string[];
  archivedUsers?: string[];
  typingUsers?: { [userId: string]: boolean };
  isLegacy?: boolean;
  sourceDb?: ChatDbSource;
  sourceCollection?: "conversations" | "chats";
  mergedChatIds?: string[];
  mergedSources?: ChatSourceRef[];
  // Instagram-style Message Request System:
  requestStatus?: "pending" | "accepted" | "declined" | "deleted";
  requestedBy?: string; // UID of sender who initiated the request
  requestedTo?: string; // UID of recipient who received the request
  requestDeletedBy?: string[]; // UIDs of users who deleted/dismissed the request
  hiddenBy?: { [userId: string]: boolean };
  deletedBy?: { [userId: string]: boolean };
  isRequest?: boolean;
  deletedParticipantIds?: string[];
}

export interface Message {
  id: string;
  senderId: string;
  text: string;
  timestamp: any; // Firestore Timestamp
  imageUrl?: string;
  videoUrl?: string;
  mediaType?: "image" | "video";
  audioUrl?: string;
  fileUrl?: string;
  fileType?: string;
  fileName?: string;
  fileSize?: number;
  isDeleted?: boolean;
  replyToId?: string;
  replyToText?: string;
  isEdited?: boolean;
  status?: 'sent' | 'delivered' | 'seen';
  isRead?: boolean;
  readAt?: any;
  isViewOnce?: boolean;
  viewMode?: "view_once" | "allow_replay" | "keep_in_chat";
  openedBy?: string[];
  openedAt?: any;
  replayCount?: Record<string, number>;
}

export interface Session {
  id: string;
  teacherId: string;
  learnerId: string;
  studentId?: string;
  senderId?: string;
  receiverId?: string;
  teacherName: string;
  learnerName: string;
  studentName?: string;
  teacherPhoto?: string;
  learnerPhoto?: string;
  teacherPhotoUrl?: string;
  learnerPhotoUrl?: string;
  skillName: string;
  skill?: string;
  teachSkill?: string;
  status: string;
  previousStatus?: string;
  deletedAt?: any; // Firestore Timestamp
  deletedBy?: string; // User UID who moved to trash
  scheduledTime: any; // Firestore Timestamp or Date or string
  sessionEndTime?: any; // Firestore Timestamp or Date or string
  meetingId?: string;
  callId?: string;
  livekitRoom?: string;
  createdAt: any; // Firestore Timestamp
  duration?: number; // duration in minutes (e.g. 30, 45, 60)
  sessionType?: string;
  notes?: string;
  timezone?: string;
  cancelReason?: string;
  cancelledBy?: string;
  // Post-session tracking & feedback
  liveParticipants?: string[];
  hasStartedLive?: boolean;
  sessionEnded?: boolean;
  isEnded?: boolean;
  meetingEnded?: boolean;
  isLive?: boolean;
  lastLeaveTime?: any;
  actualStartTime?: any;
  actualEndTime?: any;
  actualDuration?: string | number;
  completedAt?: any;
  rating?: number;
  feedbackText?: string;
  feedbackChips?: string[];
  reviewedBy?: string[];
  // Mutual Swap Agreement & Micro-Agenda
  agendaTeacherA?: string;
  agendaTeacherB?: string;
  agreedByTeacherA?: boolean;
  agreedByTeacherB?: boolean;
  activeTeachingPhase?: "teacher" | "learner";
  swapProtectionCreditUsed?: boolean;
  taughtProperlyRating?: "yes" | "partial" | "no";
  specificSkillRating?: number;
  createdBy?: string;
  participantIds?: string[];
  acceptedBy?: string;
  acceptedAt?: any;
  completionVerified?: boolean;
  completionRewardsAwarded?: boolean;
  verifiedOverlapSeconds?: number;
}

export interface Review {
  id: string;
  sessionId: string;
  reviewerId: string;
  revieweeId: string;
  reviewerName: string;
  rating: number; // 1-5
  comment: string;
  createdAt: any; // Firestore Timestamp;
  verified?: boolean;
}

export const DEFAULT_AVATAR = "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 240'%3E%3Cdefs%3E%3ClinearGradient id='bg' x1='0%25' y1='0%25' x2='100%25' y2='100%25'%3E%3Cstop offset='0%25' stop-color='%231A1A1D'/%3E%3Cstop offset='100%25' stop-color='%230D0D0F'/%3E%3C/linearGradient%3E%3ClinearGradient id='glyph' x1='0%25' y1='0%25' x2='100%25' y2='100%25'%3E%3Cstop offset='0%25' stop-color='%23F7F4EE'/%3E%3Cstop offset='100%25' stop-color='%23C9A96E'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='240' height='240' rx='120' fill='url(%23bg)'/%3E%3Ccircle cx='120' cy='82' r='42' fill='url(%23glyph)'/%3E%3Cpath d='M46 206 C46 154 80 142 120 142 C160 142 194 154 194 206 Z' fill='url(%23glyph)'/%3E%3C/svg%3E";

import { resolveUserAvatarUrl } from "./utils/avatar";

/**
 * Resolves the canonical SwapSkill profile photo URL with strict priority:
 * 1. Explicitly uploaded custom SwapSkill profile picture (`profilePhotoUrl`)
 * 2. Standard SwapSkill profile photo field (`photoUrl`) & compatible aliases (`profileImage`, `avatarUrl`, `profilePic`, etc.)
 * 3. Fallback to Google / Firebase Auth avatar only if no custom photo exists (`photoURL`)
 * 4. DEFAULT_AVATAR svg (legacy fallback string for non-component callers)
 */
export function getUserProfilePhoto(
  profile?: Partial<UserProfile> | null,
  fallbackUser?: { photoURL?: string | null; photoUrl?: string | null } | null
): string {
  const resolved = resolveUserAvatarUrl(profile as Record<string, any> | null, {
    fallbackUser,
  });
  return resolved || DEFAULT_AVATAR;
}
