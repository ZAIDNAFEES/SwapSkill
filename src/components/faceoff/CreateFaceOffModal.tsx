import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  X,
  Search,
  Upload,
  Loader2,
  Swords,
  Users,
  Globe,
  Image as ImageIcon,
  FileText,
  Link2,
  BadgeCheck,
  Clock,
  ChevronRight,
  AlertCircle,
  Check,
} from "lucide-react";
import { DEFAULT_AVATAR, getUserProfilePhoto, UserProfile } from "../../types";
import { searchUsers } from "../../services/userSearchService";
import {
  POPULAR_FACE_OFF_SKILLS,
  createFaceOffBattle,
  uploadFaceOffImage,
} from "../../services/faceOffService";
import type {
  FaceOffBattle,
  FaceOffBattleMode,
  FaceOffDifficulty,
  FaceOffJudgingMode,
  FaceOffSubmissionFormat,
} from "../../types/faceOff";
import SmartImage from "../SmartImage";

interface CreateFaceOffModalProps {
  isOpen: boolean;
  currentUserId: string;
  discoveryUsers: UserProfile[];
  initialOpponent?: UserProfile | null;
  initialSkill?: string | null;
  initialMode?: FaceOffBattleMode;
  initialFormat?: FaceOffSubmissionFormat;
  onClose: () => void;
  onCreated: (battle: FaceOffBattle) => void;
}

const DEADLINE_PRESETS = [
  { label: "6h", hours: 6 },
  { label: "12h", hours: 12 },
  { label: "24h", hours: 24 },
  { label: "48h", hours: 48 },
  { label: "72h", hours: 72 },
];

function toLocalDateTimeInputValue(ms: number): string {
  const d = new Date(ms);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

function formatDeadlinePreview(ms: number): string {
  if (!Number.isFinite(ms)) return "";
  try {
    return new Date(ms).toLocaleString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function isVerifiedMember(u: UserProfile | null | undefined): boolean {
  if (!u) return false;
  const raw = u as unknown as { verified?: unknown; verificationStatus?: unknown };
  return raw.verified === true || raw.verified === "true" || raw.verificationStatus === "approved";
}

export default function CreateFaceOffModal({
  isOpen,
  currentUserId,
  discoveryUsers,
  initialOpponent = null,
  initialSkill = null,
  initialMode,
  initialFormat,
  onClose,
  onCreated,
}: CreateFaceOffModalProps) {
  const formRef = useRef<HTMLFormElement>(null);

  const [battleMode, setBattleMode] = useState<FaceOffBattleMode>(
    initialMode || "direct"
  );
  const [skillName, setSkillName] = useState(initialSkill || "");
  const [showSkillSuggestions, setShowSkillSuggestions] = useState(false);
  const [challengeTitle, setChallengeTitle] = useState("");
  const [description, setDescription] = useState("");
  const [difficulty, setDifficulty] = useState<FaceOffDifficulty>("Intermediate");
  const [submissionFormat, setSubmissionFormat] = useState<FaceOffSubmissionFormat>(
    initialFormat || "image"
  );
  const [judgingMode, setJudgingMode] = useState<FaceOffJudgingMode>("community_only");

  // Submission deadline
  const [deadlineMode, setDeadlineMode] = useState<"preset" | "custom">("preset");
  const [presetHours, setPresetHours] = useState<number>(24);
  const [customDeadlineLocal, setCustomDeadlineLocal] = useState(() =>
    toLocalDateTimeInputValue(Date.now() + 24 * 60 * 60 * 1000)
  );

  // Direct opponent search
  const [opponentQuery, setOpponentQuery] = useState("");
  const [opponentResults, setOpponentResults] = useState<UserProfile[]>([]);
  const [searchingOpponents, setSearchingOpponents] = useState(false);
  const [selectedOpponent, setSelectedOpponent] = useState<UserProfile | null>(initialOpponent);

  // Optional reference image
  const [referenceImageUrl, setReferenceImageUrl] = useState("");
  const [uploadingRef, setUploadingRef] = useState(false);
  const [refUploadPct, setRefUploadPct] = useState(0);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (initialOpponent && initialOpponent.uid !== currentUserId) {
      setSelectedOpponent(initialOpponent);
      setBattleMode("direct");
    } else if (initialMode) {
      setBattleMode(initialMode);
    } else {
      setBattleMode("direct");
    }
    if (initialSkill) {
      setSkillName(initialSkill);
    }
    if (initialFormat) {
      setSubmissionFormat(initialFormat);
    }
  }, [isOpen, initialOpponent, initialSkill, initialMode, initialFormat, currentUserId]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting && !uploadingRef) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, submitting, uploadingRef, onClose]);

  useEffect(() => {
    if (errorMsg && formRef.current) {
      formRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [errorMsg]);

  // Merge user-network skills + popular skills cleanly
  const allSkillSuggestions = useMemo(() => {
    const set = new Set<string>(POPULAR_FACE_OFF_SKILLS);
    discoveryUsers.forEach((u) => {
      u.skillsToTeach?.forEach((s) => s?.trim() && set.add(s.trim()));
      u.skillsToLearn?.forEach((s) => s?.trim() && set.add(s.trim()));
    });
    const list = Array.from(set);
    const q = skillName.trim().toLowerCase();
    if (!q) return list.slice(0, 10);
    return list.filter((s) => s.toLowerCase().includes(q)).slice(0, 10);
  }, [discoveryUsers, skillName]);

  const suggestedOpponents = useMemo(() => {
    const source = opponentQuery.trim()
      ? opponentResults
      : discoveryUsers.filter((u) => u.uid !== currentUserId);
    const seen = new Set<string>();
    const unique: UserProfile[] = [];
    for (const u of source) {
      if (!u?.uid || u.uid === currentUserId || seen.has(u.uid)) continue;
      seen.add(u.uid);
      unique.push(u);
      if (!opponentQuery.trim() && unique.length >= 6) break;
    }
    return unique;
  }, [discoveryUsers, currentUserId, opponentQuery, opponentResults]);

  const deadlinePreviewText = useMemo(() => {
    const ms =
      deadlineMode === "preset"
        ? Date.now() + presetHours * 60 * 60 * 1000
        : new Date(customDeadlineLocal).getTime();
    return formatDeadlinePreview(ms);
  }, [deadlineMode, presetHours, customDeadlineLocal]);

  if (!isOpen) return null;

  const handleOpponentSearch = async (value: string) => {
    setOpponentQuery(value);
    const trimmed = value.trim();
    if (trimmed.length < 2) {
      setOpponentResults([]);
      return;
    }
    setSearchingOpponents(true);
    try {
      const hits = await searchUsers(trimmed, { currentUserId, limitCount: 12 });
      setOpponentResults(hits);
    } catch {
      // Keep cached suggestions silently on transient error
    } finally {
      setSearchingOpponents(false);
    }
  };

  const handleReferenceUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setUploadingRef(true);
    setRefUploadPct(10);
    try {
      const url = await uploadFaceOffImage(file, "reference", setRefUploadPct);
      setReferenceImageUrl(url);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to upload reference image.");
    } finally {
      setUploadingRef(false);
      e.target.value = "";
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const cleanSkill = skillName.trim();
    const cleanTitle = challengeTitle.trim();
    const cleanDesc = description.trim();

    if (battleMode === "direct" && !selectedOpponent) {
      setErrorMsg("Select a SwapSkill opponent to challenge.");
      return;
    }
    if (cleanSkill.length < 2) {
      setErrorMsg("Enter any skill name (at least 2 characters).");
      return;
    }
    if (cleanTitle.length < 3) {
      setErrorMsg("Enter a challenge title (at least 3 characters).");
      return;
    }
    if (cleanDesc.length < 5) {
      setErrorMsg("Add a short challenge brief so both competitors know the rules.");
      return;
    }

    const deadlineMs =
      deadlineMode === "preset"
        ? Date.now() + presetHours * 60 * 60 * 1000
        : new Date(customDeadlineLocal).getTime();

    if (
      !Number.isFinite(deadlineMs) ||
      deadlineMs < Date.now() + 15 * 60 * 1000 ||
      deadlineMs > Date.now() + 14 * 24 * 60 * 60 * 1000
    ) {
      setErrorMsg("Submission deadline must be between 15 minutes and 14 days from now.");
      return;
    }

    setSubmitting(true);
    try {
      const created = await createFaceOffBattle({
        skillName: cleanSkill,
        challengeTitle: cleanTitle,
        description: cleanDesc,
        difficulty,
        submissionFormat,
        battleMode,
        judgingMode,
        submissionDeadlineMs: deadlineMs,
        ...(battleMode === "direct" && selectedOpponent ? { opponentId: selectedOpponent.uid } : {}),
        ...(referenceImageUrl ? { referenceImageUrl } : {}),
      });
      onCreated(created);
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not create Skill Face-Off.");
    } finally {
      setSubmitting(false);
    }
  };

  const formatSummaryLabel =
    submissionFormat === "image" ? "Image" : submissionFormat === "text" ? "Written" : "Live Link";
  const durationSummaryLabel = deadlineMode === "preset" ? `${presetHours}h window` : "Custom window";

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0D0D0F]/60 backdrop-blur-[4px] flex items-end sm:items-center justify-center p-0 sm:p-4 font-sans"
      onClick={() => {
        if (!submitting && !uploadingRef) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-[540px] max-h-[93dvh] bg-[#FFFFFF] text-[#0D0D0F] rounded-t-[26px] sm:rounded-[24px] border-t sm:border border-[#E5E0D5] shadow-[0_24px_80px_rgba(13,13,15,0.28)] flex flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-label="New Skill Face-Off"
      >
        {/* Crisp Editorial Sheet Header */}
        <div className="bg-[#FFFFFF] border-b border-[#EFECE4] shrink-0">
          <div className="w-10 h-1 bg-[#DED8CA] rounded-full mx-auto mt-2.5 sm:hidden" />
          <div className="px-5 sm:px-6 pt-3 sm:pt-5 pb-3.5 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-[18px] font-bold tracking-[-0.02em] text-[#0D0D0F] truncate">
                New Skill Face-Off
              </h2>
              <p className="text-[12.5px] text-[#71717A] mt-0.5 truncate">
                {battleMode === "direct"
                  ? "Direct 1v1 duel · blind entries until voting opens"
                  : "Public brief · first creator joins as your opponent"}
              </p>
            </div>

            <button
              type="button"
              disabled={submitting || uploadingRef}
              onClick={onClose}
              className="min-w-[40px] min-h-[40px] -mr-2 -mt-1 rounded-full hover:bg-[#F5F2EB] active:scale-95 flex items-center justify-center text-[#71717A] hover:text-[#0D0D0F] transition cursor-pointer shrink-0 disabled:opacity-50"
              aria-label="Close create dialog"
            >
              <X className="w-[18px] h-[18px]" />
            </button>
          </div>
        </div>

        {/* Scrollable Creation Canvas */}
        <form
          ref={formRef}
          onSubmit={handleSubmit}
          className="flex-1 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 sm:py-5 space-y-5 mobile-scroll scrollbar-none"
        >
          {errorMsg && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-[13px] font-medium flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Segmented Duel Mode Switch */}
          <div className="bg-[#F2EFE8] p-1 rounded-xl grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() => setBattleMode("direct")}
              className={`min-h-[42px] px-3 rounded-[10px] text-[13.5px] font-semibold flex items-center justify-center gap-2 transition cursor-pointer whitespace-nowrap ${
                battleMode === "direct"
                  ? "bg-[#FFFFFF] text-[#0D0D0F] shadow-[0_1px_3px_rgba(13,13,15,0.08)]"
                  : "text-[#6B6B73] hover:text-[#0D0D0F]"
              }`}
            >
              <Users
                className={`w-4 h-4 shrink-0 ${
                  battleMode === "direct" ? "text-[#9A7A42]" : "opacity-70"
                }`}
              />
              <span>Private 1v1</span>
            </button>

            <button
              type="button"
              onClick={() => setBattleMode("open")}
              className={`min-h-[42px] px-3 rounded-[10px] text-[13.5px] font-semibold flex items-center justify-center gap-2 transition cursor-pointer whitespace-nowrap ${
                battleMode === "open"
                  ? "bg-[#FFFFFF] text-[#0D0D0F] shadow-[0_1px_3px_rgba(13,13,15,0.08)]"
                  : "text-[#6B6B73] hover:text-[#0D0D0F]"
              }`}
            >
              <Globe
                className={`w-4 h-4 shrink-0 ${
                  battleMode === "open" ? "text-[#9A7A42]" : "opacity-70"
                }`}
              />
              <span>Open Battle</span>
            </button>
          </div>

          {/* Opponent Selector (Private 1v1) */}
          {battleMode === "direct" ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[12.5px] font-semibold text-[#27272A]">
                  Opponent
                </label>
                {selectedOpponent && (
                  <button
                    type="button"
                    onClick={() => setSelectedOpponent(null)}
                    className="text-[12px] font-semibold text-[#9A7A42] hover:text-[#0D0D0F] cursor-pointer transition"
                  >
                    Change opponent
                  </button>
                )}
              </div>

              {selectedOpponent ? (
                <div className="px-3.5 py-3 rounded-2xl bg-[#FDFBF7] border border-[#C9A96E] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <SmartImage
                      src={getUserProfilePhoto(selectedOpponent) || DEFAULT_AVATAR}
                      alt={selectedOpponent.fullName}
                      fallbackType="profile"
                      fullName={selectedOpponent.fullName}
                      className="w-10 h-10 rounded-full object-cover shrink-0 border border-[#E6E1D6]"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1">
                        <span className="text-[14px] font-semibold text-[#0D0D0F] truncate">
                          {selectedOpponent.fullName}
                        </span>
                        {isVerifiedMember(selectedOpponent) && (
                          <BadgeCheck className="w-3.5 h-3.5 text-[#9A7A42] shrink-0" />
                        )}
                      </div>
                      <p className="text-[12px] text-[#71717A] truncate">
                        @{selectedOpponent.username || "member"}
                        {selectedOpponent.skillsToTeach?.[0]
                          ? ` · ${selectedOpponent.skillsToTeach[0]}`
                          : ""}
                      </p>
                    </div>
                  </div>
                  <span className="w-6 h-6 rounded-full bg-[#0D0D0F] text-[#C9A96E] flex items-center justify-center shrink-0">
                    <Check className="w-3.5 h-3.5" />
                  </span>
                </div>
              ) : (
                <div className="rounded-2xl bg-[#FAF8F4] border border-[#E6E1D6] overflow-hidden">
                  <div className="flex items-center gap-2.5 px-3.5 h-11 border-b border-[#ECE8DF]">
                    <Search className="w-4 h-4 text-[#71717A] shrink-0" />
                    <input
                      type="text"
                      value={opponentQuery}
                      onChange={(e) => void handleOpponentSearch(e.target.value)}
                      placeholder="Search creator by name or @username"
                      aria-label="Search SwapSkill opponents"
                      className="flex-1 min-w-0 h-full bg-transparent text-[16px] sm:text-[13.5px] text-[#0D0D0F] placeholder:text-[#8E8E95] focus:outline-none"
                    />
                    {searchingOpponents ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#9A7A42] shrink-0" />
                    ) : opponentQuery.trim().length > 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          setOpponentQuery("");
                          setOpponentResults([]);
                        }}
                        className="w-8 h-8 rounded-full hover:bg-[#ECE8DF] flex items-center justify-center text-[#71717A] cursor-pointer shrink-0"
                        aria-label="Clear search"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    ) : null}
                  </div>

                  <div className="max-h-[168px] overflow-y-auto overscroll-contain divide-y divide-[#F0ECE3] bg-[#FFFFFF] scrollbar-none">
                    {suggestedOpponents.length === 0 ? (
                      <div className="py-5 px-4 text-center">
                        <p className="text-[12.5px] text-[#71717A]">
                          {opponentQuery.trim().length >= 2
                            ? "No matching creators found."
                            : "Type a name or @username to find an opponent."}
                        </p>
                      </div>
                    ) : (
                      suggestedOpponents.map((u) => (
                        <button
                          key={u.uid}
                          type="button"
                          onClick={() => {
                            setSelectedOpponent(u);
                            setErrorMsg(null);
                            if (!skillName.trim() && u.skillsToTeach?.[0]) {
                              setSkillName(u.skillsToTeach[0]);
                            }
                          }}
                          className="group w-full min-h-[54px] px-3.5 py-2 flex items-center justify-between gap-3 hover:bg-[#FAF8F4] active:bg-[#F3F0EA] text-left cursor-pointer transition-colors"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <SmartImage
                              src={getUserProfilePhoto(u) || DEFAULT_AVATAR}
                              alt={u.fullName}
                              fallbackType="profile"
                              fullName={u.fullName}
                              className="w-9 h-9 rounded-full object-cover shrink-0 border border-[#E6E1D6]"
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1">
                                <p className="text-[13.5px] font-semibold text-[#0D0D0F] truncate">
                                  {u.fullName}
                                </p>
                                {isVerifiedMember(u) && (
                                  <BadgeCheck className="w-3.5 h-3.5 text-[#9A7A42] shrink-0" />
                                )}
                              </div>
                              <p className="text-[11.5px] text-[#71717A] truncate">
                                @{u.username || "member"}
                                {u.skillsToTeach?.[0] ? ` · ${u.skillsToTeach[0]}` : ""}
                              </p>
                            </div>
                          </div>
                          <ChevronRight className="w-4 h-4 text-[#A1A1AA] group-hover:text-[#0D0D0F] group-hover:translate-x-0.5 transition shrink-0" />
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="px-3.5 py-3 rounded-2xl bg-[#FAF8F4] border border-[#E6E1D6] flex items-center gap-2.5 text-[12.5px] text-[#52525B]">
              <Globe className="w-4 h-4 text-[#9A7A42] shrink-0" />
              <span>Listed in the Open Arena — the first creator to accept steps into Slot B.</span>
            </div>
          )}

          {/* Challenge Definition */}
          <div className="space-y-4 pt-4 border-t border-[#EFECE4]">
            <div>
              <label className="block text-[12.5px] font-semibold text-[#27272A] mb-1.5">
                Skill discipline
              </label>
              <div className="relative flex items-center h-11 rounded-xl bg-[#FAF8F4] border border-[#E6E1D6] focus-within:bg-[#FFFFFF] focus-within:border-[#0D0D0F] transition">
                <input
                  type="text"
                  maxLength={60}
                  value={skillName}
                  onFocus={() => setShowSkillSuggestions(true)}
                  onBlur={() => setTimeout(() => setShowSkillSuggestions(false), 180)}
                  onChange={(e) => {
                    setSkillName(e.target.value);
                    setShowSkillSuggestions(true);
                  }}
                  placeholder="UI Design, Python, Photography, Chess..."
                  className="flex-1 min-w-0 h-full px-3.5 bg-transparent text-[16px] sm:text-[14px] text-[#0D0D0F] placeholder:text-[#A1A1AA] focus:outline-none"
                />
                {skillName.length > 0 && (
                  <button
                    type="button"
                    onMouseDown={(ev) => ev.preventDefault()}
                    onClick={() => setSkillName("")}
                    className="w-8 h-8 mr-1.5 rounded-lg hover:bg-[#ECE8DF] flex items-center justify-center text-[#71717A] cursor-pointer shrink-0"
                    aria-label="Clear skill"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {(showSkillSuggestions || !skillName.trim()) && allSkillSuggestions.length > 0 && (
                <div className="mt-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                  {allSkillSuggestions.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onMouseDown={(ev) => {
                        ev.preventDefault();
                        setSkillName(s);
                        setShowSkillSuggestions(false);
                      }}
                      className={`h-8 px-3 rounded-lg text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        skillName.toLowerCase() === s.toLowerCase()
                          ? "bg-[#0D0D0F] text-[#FFFFFF]"
                          : "bg-[#FAF8F4] text-[#3F3F46] border border-[#E6E1D6] hover:border-[#9A7A42] hover:text-[#0D0D0F]"
                      }`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label className="block text-[12.5px] font-semibold text-[#27272A] mb-1.5">
                Matchup title
              </label>
              <input
                type="text"
                maxLength={120}
                value={challengeTitle}
                onChange={(e) => setChallengeTitle(e.target.value)}
                placeholder="Design a clean fintech mobile wallet"
                className="w-full h-11 px-3.5 rounded-xl bg-[#FAF8F4] border border-[#E6E1D6] text-[16px] sm:text-[14px] text-[#0D0D0F] placeholder:text-[#A1A1AA] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#0D0D0F] transition"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[12.5px] font-semibold text-[#27272A]">
                  Brief & judging criteria
                </label>
                <span className="text-[11px] text-[#8E8E95] tabular-nums">
                  {description.length}/1500
                </span>
              </div>
              <textarea
                rows={3}
                maxLength={1500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Specify deliverable constraints, scope, and what wins votes..."
                className="w-full p-3.5 rounded-xl bg-[#FAF8F4] border border-[#E6E1D6] text-[16px] sm:text-[14px] leading-relaxed text-[#0D0D0F] placeholder:text-[#A1A1AA] focus:outline-none focus:bg-[#FFFFFF] focus:border-[#0D0D0F] resize-none transition"
              />
            </div>
          </div>

          {/* Matchup Parameters Panel */}
          <div className="rounded-2xl bg-[#FAF8F4] border border-[#E8E4DB] p-4 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-[12px] font-semibold text-[#3F3F46] mb-1.5">
                  Submission format
                </label>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#EFECE4]">
                  {(
                    [
                      { id: "image", label: "Image", Icon: ImageIcon },
                      { id: "text", label: "Text", Icon: FileText },
                      { id: "link", label: "Link", Icon: Link2 },
                    ] as const
                  ).map(({ id, label, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setSubmissionFormat(id)}
                      className={`min-h-[38px] px-1.5 rounded-[9px] text-[12px] font-semibold transition cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap ${
                        submissionFormat === id
                          ? "bg-[#FFFFFF] text-[#0D0D0F] shadow-[0_1px_2px_rgba(13,13,15,0.08)]"
                          : "text-[#6B6B73] hover:text-[#0D0D0F]"
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-[12px] font-semibold text-[#3F3F46] mb-1.5">
                  Skill level
                </label>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#EFECE4]">
                  {(["Beginner", "Intermediate", "Advanced"] as const).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setDifficulty(lvl)}
                      className={`min-h-[38px] px-1 rounded-[9px] text-[11.5px] font-semibold transition cursor-pointer whitespace-nowrap ${
                        difficulty === lvl
                          ? "bg-[#FFFFFF] text-[#0D0D0F] shadow-[0_1px_2px_rgba(13,13,15,0.08)]"
                          : "text-[#6B6B73] hover:text-[#0D0D0F]"
                      }`}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[12px] font-semibold text-[#3F3F46]">
                  Submission window
                </label>
                <button
                  type="button"
                  onClick={() => setDeadlineMode(deadlineMode === "preset" ? "custom" : "preset")}
                  className="text-[12px] font-semibold text-[#9A7A42] hover:text-[#0D0D0F] cursor-pointer whitespace-nowrap transition"
                >
                  {deadlineMode === "preset" ? "Custom date" : "Use presets"}
                </button>
              </div>

              {deadlineMode === "preset" ? (
                <div className="grid grid-cols-5 gap-1 p-1 rounded-xl bg-[#EFECE4]">
                  {DEADLINE_PRESETS.map((p) => (
                    <button
                      key={p.hours}
                      type="button"
                      onClick={() => setPresetHours(p.hours)}
                      className={`min-h-[38px] px-1 rounded-[9px] text-[12.5px] font-semibold transition cursor-pointer whitespace-nowrap tabular-nums ${
                        presetHours === p.hours
                          ? "bg-[#FFFFFF] text-[#0D0D0F] shadow-[0_1px_2px_rgba(13,13,15,0.08)]"
                          : "text-[#6B6B73] hover:text-[#0D0D0F]"
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              ) : (
                <input
                  type="datetime-local"
                  min={toLocalDateTimeInputValue(Date.now() + 15 * 60 * 1000)}
                  max={toLocalDateTimeInputValue(Date.now() + 14 * 24 * 60 * 60 * 1000)}
                  value={customDeadlineLocal}
                  onChange={(e) => setCustomDeadlineLocal(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-xl bg-[#FFFFFF] border border-[#E6E1D6] text-[15px] sm:text-[13.5px] text-[#0D0D0F] focus:outline-none focus:border-[#0D0D0F] tabular-nums"
                />
              )}

              {deadlinePreviewText && (
                <p className="flex items-center gap-1.5 text-[11.5px] text-[#71717A] mt-2 tabular-nums">
                  <Clock className="w-3.5 h-3.5 text-[#9A7A42] shrink-0" />
                  <span>Closes {deadlinePreviewText}</span>
                </p>
              )}
            </div>

            <div>
              <label className="block text-[12px] font-semibold text-[#3F3F46] mb-1.5">
                Winner scoring
              </label>
              <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#EFECE4]">
                <button
                  type="button"
                  onClick={() => setJudgingMode("community_only")}
                  className={`min-h-[38px] px-2 rounded-[9px] text-[12px] font-semibold transition cursor-pointer whitespace-nowrap flex items-center justify-center gap-1.5 ${
                    judgingMode === "community_only"
                      ? "bg-[#FFFFFF] text-[#0D0D0F] shadow-[0_1px_2px_rgba(13,13,15,0.08)]"
                      : "text-[#6B6B73] hover:text-[#0D0D0F]"
                  }`}
                >
                  <span>Community Votes</span>
                </button>
                <button
                  type="button"
                  onClick={() => setJudgingMode("community_plus_judges")}
                  className={`min-h-[38px] px-2 rounded-[9px] text-[12px] font-semibold transition cursor-pointer whitespace-nowrap flex items-center justify-center gap-1.5 ${
                    judgingMode === "community_plus_judges"
                      ? "bg-[#FFFFFF] text-[#0D0D0F] shadow-[0_1px_2px_rgba(13,13,15,0.08)]"
                      : "text-[#6B6B73] hover:text-[#0D0D0F]"
                  }`}
                >
                  <span>+ Expert Judges</span>
                </button>
              </div>
              <p className="text-[11.5px] text-[#71717A] mt-1.5">
                {judgingMode === "community_only"
                  ? "Decided 100% by 24-hour blind community voting."
                  : "70% community vote split + 30% up to 3 assigned judges."}
              </p>
            </div>
          </div>

          {/* Optional Reference Visual */}
          <div>
            {referenceImageUrl ? (
              <div className="relative rounded-2xl overflow-hidden border border-[#E6E1D6] bg-[#FAF8F4]">
                <img
                  src={referenceImageUrl}
                  alt="Challenge reference"
                  referrerPolicy="no-referrer"
                  onError={() => {
                    setReferenceImageUrl("");
                    setErrorMsg("Could not preview that image URL. Please try uploading another image.");
                  }}
                  className="w-full h-36 object-cover"
                />
                <button
                  type="button"
                  onClick={() => setReferenceImageUrl("")}
                  className="absolute top-2.5 right-2.5 min-h-[32px] px-3 rounded-lg bg-[#0D0D0F]/85 hover:bg-[#0D0D0F] text-white text-[12px] font-semibold cursor-pointer backdrop-blur-sm transition"
                >
                  Remove
                </button>
              </div>
            ) : (
              <label className="flex items-center justify-between gap-3 min-h-[46px] px-3.5 py-2.5 rounded-xl bg-[#FAF8F4] hover:bg-[#F2EFE8] border border-dashed border-[#DAD3C4] cursor-pointer transition">
                <div className="flex items-center gap-2.5 min-w-0">
                  {uploadingRef ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#9A7A42] shrink-0" />
                  ) : (
                    <Upload className="w-4 h-4 text-[#71717A] shrink-0" />
                  )}
                  <span className="text-[13px] font-medium text-[#52525B] truncate">
                    {uploadingRef
                      ? `Uploading reference (${refUploadPct}%)...`
                      : "Attach reference image (optional)"}
                  </span>
                </div>
                {!uploadingRef && (
                  <span className="text-[12px] font-semibold text-[#9A7A42] shrink-0">
                    Browse
                  </span>
                )}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  disabled={uploadingRef}
                  onChange={handleReferenceUpload}
                  className="hidden"
                />
              </label>
            )}
          </div>
        </form>

        {/* Sticky Footer with Live Matchup Config Summary */}
        <div
          className="px-5 sm:px-6 pt-3 bg-[#FFFFFF] border-t border-[#EFECE4] space-y-2.5 shrink-0"
          style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 14px)" }}
        >
          <div className="flex items-center justify-between text-[11.5px] text-[#71717A] tabular-nums">
            <span className="truncate">
              {formatSummaryLabel} · {difficulty} · {durationSummaryLabel}
            </span>
            <span className="font-medium text-[#9A7A42] shrink-0">
              {judgingMode === "community_only" ? "100% Public Vote" : "70/30 Split"}
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={submitting || uploadingRef}
              onClick={onClose}
              className="h-11 px-4 rounded-xl border border-[#E6E1D6] hover:bg-[#FAF8F4] text-[13.5px] font-medium text-[#52525B] hover:text-[#0D0D0F] cursor-pointer disabled:opacity-50 whitespace-nowrap transition"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={submitting || uploadingRef}
              onClick={(e) => void handleSubmit(e as any)}
              className="h-11 flex-1 px-5 rounded-xl bg-[#0D0D0F] hover:bg-[#1C1C20] text-[#F7F4EE] text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 whitespace-nowrap transition active:scale-[0.99]"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-[#C9A96E]" />
                  <span>Launching...</span>
                </>
              ) : (
                <>
                  <Swords className="w-4 h-4 text-[#C9A96E]" />
                  <span>{battleMode === "direct" ? "Send Challenge" : "Publish Open Battle"}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
