import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  X,
  Search,
  Upload,
  Loader2,
  Image as ImageIcon,
  FileText,
  Link2,
  BadgeCheck,
  ChevronRight,
  ChevronDown,
  AlertCircle,
  Check,
} from "lucide-react";
import { UserProfile } from "../../types";
import { searchUsers } from "../../services/userSearchService";
import {
  POPULAR_FACE_OFF_SKILLS,
  createFaceOffBattle,
  uploadFaceOffImage,
  uploadFaceOffVideo,
} from "../../services/faceOffService";
import type {
  FaceOffBattle,
  FaceOffBattleMode,
  FaceOffDifficulty,
  FaceOffJudgingMode,
  FaceOffSubmissionFormat,
} from "../../types/faceOff";
import { UserAvatar } from "../UserAvatar";
import { FaceOffButton, FaceOffSegmentedTabs } from "./FaceOffUI";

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

const DEADLINE_OPTIONS = [
  { value: "6", label: "6 hours" },
  { value: "12", label: "12 hours" },
  { value: "24", label: "24 hours" },
  { value: "48", label: "48 hours" },
  { value: "72", label: "72 hours" },
  { value: "custom", label: "Custom date" },
] as const;

function toLocalDateTimeInputValue(ms: number): string {
  const d = new Date(ms);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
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

  const [deadlineChoice, setDeadlineChoice] = useState<string>("24");
  const [customDeadlineLocal, setCustomDeadlineLocal] = useState(() =>
    toLocalDateTimeInputValue(Date.now() + 24 * 60 * 60 * 1000)
  );

  const [opponentQuery, setOpponentQuery] = useState("");
  const [opponentResults, setOpponentResults] = useState<UserProfile[]>([]);
  const [searchingOpponents, setSearchingOpponents] = useState(false);
  const [selectedOpponent, setSelectedOpponent] = useState<UserProfile | null>(initialOpponent);

  const [referenceImageUrl, setReferenceImageUrl] = useState("");
  const [referenceVideoUrl, setReferenceVideoUrl] = useState("");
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

  const allSkillSuggestions = useMemo(() => {
    const set = new Set<string>(POPULAR_FACE_OFF_SKILLS);
    discoveryUsers.forEach((u) => {
      u.skillsToTeach?.forEach((s) => s?.trim() && set.add(s.trim()));
      u.skillsToLearn?.forEach((s) => s?.trim() && set.add(s.trim()));
    });
    const list = Array.from(set);
    const q = skillName.trim().toLowerCase();
    if (!q) return list.slice(0, 6);
    return list.filter((s) => s.toLowerCase().includes(q)).slice(0, 6);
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
      if (!opponentQuery.trim() && unique.length >= 5) break;
    }
    return unique;
  }, [discoveryUsers, currentUserId, opponentQuery, opponentResults]);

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
      const hits = await searchUsers(trimmed, { currentUserId, limitCount: 10 });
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
      if (file.type.startsWith("video/")) {
        const videoUrl = await uploadFaceOffVideo(file, setRefUploadPct);
        setReferenceVideoUrl(videoUrl);
        setReferenceImageUrl("");
      } else {
        const url = await uploadFaceOffImage(file, "reference", setRefUploadPct);
        setReferenceImageUrl(url);
        setReferenceVideoUrl("");
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to upload reference media.");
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
      setErrorMsg("Select an opponent to challenge.");
      return;
    }
    if (cleanSkill.length < 2) {
      setErrorMsg("Enter a skill name (at least 2 characters).");
      return;
    }
    if (cleanTitle.length < 3) {
      setErrorMsg("Enter a challenge title (at least 3 characters).");
      return;
    }
    if (cleanDesc.length < 5) {
      setErrorMsg("Add a short brief so both competitors know the rules.");
      return;
    }

    const deadlineMs =
      deadlineChoice !== "custom"
        ? Date.now() + Number(deadlineChoice) * 60 * 60 * 1000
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
        ...(referenceVideoUrl ? { referenceVideoUrl } : {}),
      });
      onCreated(created);
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not create Skill Face-Off.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#1B4370]/50 backdrop-blur-[4px] flex items-end sm:items-center justify-center p-0 sm:p-4 font-sans"
      onClick={() => {
        if (!submitting && !uploadingRef) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-[520px] max-h-[92dvh] bg-[#F7F9FC] text-[#15202E] rounded-t-3xl sm:rounded-2xl border-t sm:border border-[#E2E8F0] shadow-[0_24px_80px_rgba(27,67,112,0.22)] flex flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-label="New Skill Face-Off"
      >
        {/* Minimal Header */}
        <div className="bg-white border-b border-[#E2E8F0] shrink-0">
          <div className="w-9 h-1 bg-[#CBD5E1] rounded-full mx-auto mt-2.5 sm:hidden" />
          <div className="px-5 pt-3 sm:pt-4 pb-3 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-[17px] font-display font-semibold tracking-[-0.02em] text-[#15202E]">
                New Skill Face-Off
              </h2>
              <p className="text-[12px] text-[#526275] mt-0.5">
                Set the skill, brief, and format for a 1v1 challenge
              </p>
            </div>
            <button
              type="button"
              disabled={submitting || uploadingRef}
              onClick={onClose}
              className="ss-btn ss-btn-tertiary ss-btn-icon -mr-1.5"
              aria-label="Close"
            >
              <X className="w-[18px] h-[18px]" />
            </button>
          </div>
        </div>

        {/* Focused Creation Form */}
        <form
          ref={formRef}
          onSubmit={handleSubmit}
          className="flex-1 overflow-y-auto overscroll-contain px-5 py-5 space-y-5 mobile-scroll scrollbar-none"
        >
          {errorMsg && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-xl bg-[#FBF3F2] border border-[#EED6D5] text-[#A33634] text-[13px] font-medium flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 text-[#B43C3A] shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Mode Toggle */}
          <FaceOffSegmentedTabs
            fullWidth
            value={battleMode}
            onChange={setBattleMode}
            items={[
              { id: "direct", label: "Direct 1v1" },
              { id: "open", label: "Open Challenge" },
            ]}
          />

          {/* Opponent Selector (Direct 1v1) */}
          {battleMode === "direct" && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[12.5px] font-medium text-[#526275]">Opponent</label>
                {selectedOpponent && (
                  <button
                    type="button"
                    onClick={() => setSelectedOpponent(null)}
                    className="min-h-[32px] px-2 -mr-2 rounded-lg text-[12px] font-semibold text-[#15202E] hover:bg-[#EBF1F8] cursor-pointer transition-colors"
                  >
                    Change
                  </button>
                )}
              </div>

              {selectedOpponent ? (
                <div className="px-3.5 py-3 rounded-xl bg-white border border-[#1B4370]/40 flex items-center justify-between gap-3 shadow-2xs">
                  <div className="flex items-center gap-3 min-w-0">
                    <UserAvatar
                      user={selectedOpponent}
                      userId={selectedOpponent.uid}
                      name={selectedOpponent.fullName}
                      className="w-9 h-9 shrink-0 border border-[#E2E8F0]"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1">
                        <span className="text-[14px] font-semibold text-[#15202E] truncate">
                          {selectedOpponent.fullName}
                        </span>
                        {isVerifiedMember(selectedOpponent) && (
                          <BadgeCheck className="w-3.5 h-3.5 text-[#15202E] shrink-0" />
                        )}
                      </div>
                      <p className="text-[12px] text-[#526275] truncate">
                        @{selectedOpponent.username || "member"}
                      </p>
                    </div>
                  </div>
                  <span className="w-6 h-6 rounded-full bg-[#1B4370] text-white flex items-center justify-center shrink-0">
                    <Check className="w-3.5 h-3.5" />
                  </span>
                </div>
              ) : (
                <div className="rounded-xl bg-white border border-[#E2E8F0] overflow-hidden shadow-[0_1px_2px_rgba(27,67,112,0.03)]">
                  <div className="flex items-center gap-2.5 px-3.5 h-11 border-b border-[#E2E8F0]">
                    <Search className="w-4 h-4 text-[#526275] shrink-0" />
                    <input
                      type="text"
                      value={opponentQuery}
                      onChange={(e) => void handleOpponentSearch(e.target.value)}
                      placeholder="Search by name or @username"
                      aria-label="Search SwapSkill opponents"
                      className="flex-1 min-w-0 h-full bg-transparent text-[15px] sm:text-[13.5px] text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none"
                    />
                    {searchingOpponents && (
                      <Loader2 className="w-4 h-4 animate-spin text-[#15202E] shrink-0" />
                    )}
                  </div>

                  <div className="max-h-[156px] overflow-y-auto overscroll-contain divide-y divide-[#E2E8F0] scrollbar-none">
                    {suggestedOpponents.length === 0 ? (
                      <p className="py-5 px-4 text-center text-[12.5px] text-[#526275]">
                        {opponentQuery.trim().length >= 2
                          ? "No matching creators found."
                          : "Type a name or @username to find an opponent."}
                      </p>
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
                          className="w-full min-h-[52px] px-3.5 py-2 flex items-center justify-between gap-3 hover:bg-[#EBF1F8] text-left cursor-pointer transition-colors"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <UserAvatar
                              user={u}
                              userId={u.uid}
                              name={u.fullName}
                              className="w-8 h-8 shrink-0 border border-[#E2E8F0]"
                            />
                            <div className="min-w-0">
                              <p className="text-[13.5px] font-medium text-[#15202E] truncate">
                                {u.fullName}
                              </p>
                              <p className="text-[11.5px] text-[#526275] truncate">
                                @{u.username || "member"}
                              </p>
                            </div>
                          </div>
                          <ChevronRight className="w-4 h-4 text-[#7B8A9C] shrink-0" />
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Core Challenge Fields */}
          <div className="space-y-4">
            <div className="relative">
              <label className="block text-[12.5px] font-medium text-[#526275] mb-1.5">
                Skill
              </label>
              <input
                type="text"
                maxLength={60}
                value={skillName}
                onFocus={() => setShowSkillSuggestions(true)}
                onBlur={() => setTimeout(() => setShowSkillSuggestions(false), 160)}
                onChange={(e) => {
                  setSkillName(e.target.value);
                  setShowSkillSuggestions(true);
                }}
                placeholder="UI Design, Coding, Photography..."
                className="w-full h-11 px-3.5 rounded-xl bg-white border border-[#CBD5E1] text-[15px] sm:text-[13.5px] text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 transition"
              />
              {showSkillSuggestions && allSkillSuggestions.length > 0 && (
                <div className="absolute z-20 left-0 right-0 mt-1 rounded-xl bg-white border border-[#E2E8F0] shadow-lg divide-y divide-[#E2E8F0] overflow-hidden">
                  {allSkillSuggestions.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onMouseDown={(ev) => {
                        ev.preventDefault();
                        setSkillName(s);
                        setShowSkillSuggestions(false);
                      }}
                      className="w-full px-3.5 py-2.5 text-left text-[13px] text-[#15202E] hover:bg-[#EBF1F8] cursor-pointer"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label className="block text-[12.5px] font-medium text-[#526275] mb-1.5">
                Title
              </label>
              <input
                type="text"
                maxLength={120}
                value={challengeTitle}
                onChange={(e) => setChallengeTitle(e.target.value)}
                placeholder="Design a clean fintech mobile wallet"
                className="w-full h-11 px-3.5 rounded-xl bg-white border border-[#CBD5E1] text-[15px] sm:text-[13.5px] text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 transition"
              />
            </div>

            <div>
              <label className="block text-[12.5px] font-medium text-[#526275] mb-1.5">
                Brief
              </label>
              <textarea
                rows={3}
                maxLength={1500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe deliverables, rules, and what voters should judge..."
                className="w-full p-3.5 rounded-xl bg-white border border-[#CBD5E1] text-[15px] sm:text-[13.5px] leading-relaxed text-[#15202E] placeholder:text-[#7B8A9C] focus:outline-none focus:border-[#1B4370] focus:ring-2 focus:ring-[#1B4370]/10 resize-none transition"
              />
            </div>
          </div>

          {/* Duel Format Selectable Rows */}
          <div>
            <label className="block text-[12.5px] font-medium text-[#526275] mb-1.5">
              Duel format
            </label>
            <div className="rounded-xl bg-white border border-[#E2E8F0] divide-y divide-[#E2E8F0] overflow-hidden shadow-[0_1px_2px_rgba(27,67,112,0.03)]">
              {(
                [
                  {
                    id: "image",
                    title: "Visual Duel",
                    hint: "Images, UI screens & artwork",
                    Icon: ImageIcon,
                  },
                  {
                    id: "text",
                    title: "Written Duel",
                    hint: "Essays, code & copy",
                    Icon: FileText,
                  },
                  {
                    id: "link",
                    title: "Live Build Duel",
                    hint: "Deployed URLs & repositories",
                    Icon: Link2,
                  },
                ] as const
              ).map(({ id, title, hint, Icon }) => {
                const selected = submissionFormat === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSubmissionFormat(id)}
                    className={`w-full px-3.5 py-3 text-left flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                      selected ? "bg-[#EBF1F8]" : "bg-white hover:bg-[#EBF1F8]"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          selected ? "text-[#15202E]" : "text-[#526275]"
                        }`}
                      />
                      <div className="min-w-0">
                        <p className="text-[13.5px] font-medium text-[#15202E] leading-tight">
                          {title}
                        </p>
                        <p className="text-[11.5px] text-[#526275] mt-0.5">{hint}</p>
                      </div>
                    </div>
                    <span
                      className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                        selected
                          ? "border-[#1B4370] bg-[#1B4370] text-[#FFFFFF]"
                          : "border-[#CBD5E1]"
                      }`}
                    >
                      {selected && <Check className="w-2.5 h-2.5" />}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Compact 3-Dropdown Settings Row */}
          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block text-[11.5px] font-medium text-[#526275] mb-1">
                Level
              </label>
              <div className="relative">
                <select
                  aria-label="Skill level"
                  value={difficulty}
                  onChange={(e) => setDifficulty(e.target.value as FaceOffDifficulty)}
                  className="w-full appearance-none h-10 pl-3 pr-7 rounded-xl bg-white border border-[#CBD5E1] text-[12.5px] font-medium text-[#15202E] focus:outline-none focus:border-[#1B4370]"
                >
                  <option value="Beginner">Beginner</option>
                  <option value="Intermediate">Intermediate</option>
                  <option value="Advanced">Advanced</option>
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-[#526275] pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
              </div>
            </div>

            <div>
              <label className="block text-[11.5px] font-medium text-[#526275] mb-1">
                Window
              </label>
              <div className="relative">
                <select
                  aria-label="Submission window"
                  value={deadlineChoice}
                  onChange={(e) => setDeadlineChoice(e.target.value)}
                  className="w-full appearance-none h-10 pl-3 pr-7 rounded-xl bg-white border border-[#CBD5E1] text-[12.5px] font-medium text-[#15202E] focus:outline-none focus:border-[#1B4370]"
                >
                  {DEADLINE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-[#526275] pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
              </div>
            </div>

            <div>
              <label className="block text-[11.5px] font-medium text-[#526275] mb-1">
                Scoring
              </label>
              <div className="relative">
                <select
                  aria-label="Winner scoring"
                  value={judgingMode}
                  onChange={(e) => setJudgingMode(e.target.value as FaceOffJudgingMode)}
                  className="w-full appearance-none h-10 pl-3 pr-7 rounded-xl bg-white border border-[#CBD5E1] text-[12.5px] font-medium text-[#15202E] focus:outline-none focus:border-[#1B4370]"
                >
                  <option value="community_only">Community</option>
                  <option value="community_plus_judges">+ Judges</option>
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-[#526275] pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
              </div>
            </div>
          </div>

          {deadlineChoice === "custom" && (
            <input
              type="datetime-local"
              aria-label="Custom submission deadline"
              min={toLocalDateTimeInputValue(Date.now() + 15 * 60 * 1000)}
              max={toLocalDateTimeInputValue(Date.now() + 14 * 24 * 60 * 60 * 1000)}
              value={customDeadlineLocal}
              onChange={(e) => setCustomDeadlineLocal(e.target.value)}
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-[#CBD5E1] text-[14px] text-[#15202E] focus:outline-none focus:border-[#1B4370] tabular-nums"
            />
          )}

          {/* Optional Reference Image or Challenge Video */}
          <div>
            {referenceVideoUrl ? (
              <div className="relative rounded-xl overflow-hidden border border-[#E2E8F0] bg-black">
                <video
                  src={referenceVideoUrl}
                  controls
                  muted
                  playsInline
                  className="w-full h-36 object-cover"
                />
                <button
                  type="button"
                  onClick={() => setReferenceVideoUrl("")}
                  className="ss-btn ss-btn-glass-dark ss-btn-sm absolute top-2 right-2"
                >
                  Remove
                </button>
              </div>
            ) : referenceImageUrl ? (
              <div className="relative rounded-xl overflow-hidden border border-[#E2E8F0] bg-white">
                <img
                  src={referenceImageUrl}
                  alt="Challenge reference"
                  referrerPolicy="no-referrer"
                  onError={() => {
                    setReferenceImageUrl("");
                    setErrorMsg("Could not preview that image URL. Please try uploading another image.");
                  }}
                  className="w-full h-32 object-cover"
                />
                <button
                  type="button"
                  onClick={() => setReferenceImageUrl("")}
                  className="ss-btn ss-btn-glass-dark ss-btn-sm absolute top-2 right-2"
                >
                  Remove
                </button>
              </div>
            ) : (
              <label className="flex items-center justify-between gap-3 min-h-[44px] px-3.5 py-2 rounded-xl bg-white hover:bg-[#EBF1F8] border border-dashed border-[#CBD5E1] cursor-pointer transition">
                <div className="flex items-center gap-2 min-w-0">
                  {uploadingRef ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#15202E] shrink-0" />
                  ) : (
                    <Upload className="w-4 h-4 text-[#15202E] shrink-0" />
                  )}
                  <span className="text-[12.5px] font-medium text-[#526275] truncate">
                    {uploadingRef
                      ? `Uploading (${refUploadPct}%)...`
                      : "Attach challenge image or video (optional)"}
                  </span>
                </div>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
                  disabled={uploadingRef}
                  onChange={handleReferenceUpload}
                  className="hidden"
                />
              </label>
            )}
          </div>
        </form>

        {/* Single Clear Primary Action Footer */}
        <div
          className="px-5 pt-3 bg-white border-t border-[#E2E8F0] shrink-0"
          style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 14px)" }}
        >
          <FaceOffButton
            variant="primary"
            fullWidth
            disabled={submitting || uploadingRef}
            onClick={(e) => void handleSubmit(e as any)}
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-white" />
                <span>Launching...</span>
              </>
            ) : (
              <span>{battleMode === "direct" ? "Send Challenge" : "Publish Open Battle"}</span>
            )}
          </FaceOffButton>
        </div>
      </div>
    </div>
  );
}
