import React, { useMemo, useState, useEffect } from "react";
import { Scale, Lock, CheckCircle2, Sparkles } from "lucide-react";
import { Battle, BattleScore } from "../../types/battle";

interface JudgeScorecardPanelProps {
  battle: Battle;
  scores: BattleScore[];
  currentUserId: string;
  canScoreAsJudge: boolean;
  onSubmitScore: (input: {
    competitorAScores: Record<string, number>;
    competitorBScores: Record<string, number>;
    feedbackA: string;
    feedbackB: string;
    overallNote: string;
  }) => Promise<void>;
}

export const JudgeScorecardPanel: React.FC<JudgeScorecardPanelProps> = ({
  battle,
  scores,
  currentUserId,
  canScoreAsJudge,
  onSubmitScore,
}) => {
  const [scoresA, setScoresA] = useState<Record<string, number>>({});
  const [scoresB, setScoresB] = useState<Record<string, number>>({});
  const [feedbackA, setFeedbackA] = useState("");
  const [feedbackB, setFeedbackB] = useState("");
  const [overallNote, setOverallNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!battle?.criteria) return;
    setScoresA((prev) => {
      if (Object.keys(prev).length > 0) return prev;
      const next: Record<string, number> = {};
      battle.criteria.forEach((c) => (next[c.id] = 7));
      return next;
    });
    setScoresB((prev) => {
      if (Object.keys(prev).length > 0) return prev;
      const next: Record<string, number> = {};
      battle.criteria.forEach((c) => (next[c.id] = 7));
      return next;
    });
  }, [battle.id]);

  const alreadySubmitted = useMemo(
    () => scores.some((s) => s.judgeId === currentUserId),
    [scores, currentUserId]
  );

  const liveWeighted = useMemo(() => {
    let totalA = 0;
    let totalB = 0;
    for (const c of battle.criteria || []) {
      const maxS = c.maxScore || 10;
      const a = Math.min(maxS, Math.max(0, Number(scoresA[c.id] ?? 7)));
      const b = Math.min(maxS, Math.max(0, Number(scoresB[c.id] ?? 7)));
      totalA += ((a / maxS) * 100 * c.weight) / 100;
      totalB += ((b / maxS) * 100 * c.weight) / 100;
    }
    return {
      a: Math.round(totalA * 10) / 10,
      b: Math.round(totalB * 10) / 10,
    };
  }, [battle.criteria, scoresA, scoresB]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || alreadySubmitted) return;
    setSubmitting(true);
    try {
      await onSubmitScore({
        competitorAScores: scoresA,
        competitorBScores: scoresB,
        feedbackA,
        feedbackB,
        overallNote,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-3 bg-[#1B4370] text-white">
      {/* Official Judge Panel Header */}
      <div className="p-3 rounded-xl bg-[#133154] border border-white/10 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="font-display flex items-center gap-1.5 text-[12px] font-bold text-[#E8D5B5] uppercase tracking-wider">
            <Scale className="w-3.5 h-3.5" />
            <span>Official Evaluation</span>
          </div>
          <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-white/10 text-[#E2E8F0] capitalize">
            {battle.judgingMethod.replace("_", " ")}
          </span>
        </div>
        <p className="text-[11px] text-[#7B8A9C] leading-relaxed">
          {battle.judges?.length
            ? `Assigned panel: ${battle.judges.map((j) => j.name).join(", ")}.`
            : "Evaluated by verified arena scoring criteria."}{" "}
          Official judge scorecards are weighted separately from audience cheering & polls.
        </p>
      </div>

      {/* Judge Submission Form */}
      {canScoreAsJudge && !alreadySubmitted && battle.status !== "completed" && (
        <form onSubmit={handleSubmit} className="space-y-3">
          {/* Live Calculated Weighted Preview */}
          <div className="p-3 rounded-xl bg-gradient-to-r from-[#253347] via-[#1B4370] to-[#253347] border border-[#E8D5B5]/35 flex items-center justify-between gap-2">
            <div>
              <div className="text-[10.5px] uppercase tracking-wider font-bold text-[#E8D5B5]">
                Live Rubric Total
              </div>
              <div className="font-display text-[13px] font-bold mt-0.5 tabular-nums text-white">
                {battle.competitorA.name}: <span className="text-[#E8D5B5]">{liveWeighted.a}</span>
                {" · "}
                {battle.competitorB?.name || "Opponent"}:{" "}
                <span className="text-[#A3B18A]">{liveWeighted.b}</span>
              </div>
            </div>
            <Sparkles className="w-4 h-4 text-[#E8D5B5] shrink-0" />
          </div>

          {battle.criteria.map((c) => (
            <div
              key={c.id}
              className="p-3 rounded-xl bg-[#133154] border border-white/10 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-white">{c.label}</span>
                <span className="text-[11px] font-bold text-[#7B8A9C] tabular-nums">
                  {c.weight}% weight
                </span>
              </div>

              <div className="space-y-2">
                <div>
                  <div className="flex items-center justify-between text-[11px] mb-1">
                    <span className="text-[#E2E8F0] truncate">{battle.competitorA.name}</span>
                    <span className="font-bold text-[#E8D5B5] tabular-nums">
                      {(scoresA[c.id] ?? 7).toFixed(1)} / {c.maxScore}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={c.maxScore}
                    step={0.5}
                    value={scoresA[c.id] ?? 7}
                    onChange={(e) =>
                      setScoresA((prev) => ({
                        ...prev,
                        [c.id]: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-[#A88348] cursor-pointer"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11px] mb-1">
                    <span className="text-[#E2E8F0] truncate">
                      {battle.competitorB?.name || "Opponent"}
                    </span>
                    <span className="font-bold text-[#A3B18A] tabular-nums">
                      {(scoresB[c.id] ?? 7).toFixed(1)} / {c.maxScore}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={c.maxScore}
                    step={0.5}
                    value={scoresB[c.id] ?? 7}
                    onChange={(e) =>
                      setScoresB((prev) => ({
                        ...prev,
                        [c.id]: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-[#15202E] cursor-pointer"
                  />
                </div>
              </div>
            </div>
          ))}

          <textarea
            rows={2}
            value={feedbackA}
            onChange={(e) => setFeedbackA(e.target.value)}
            placeholder={`Written feedback for ${battle.competitorA.name}...`}
            className="w-full p-2.5 rounded-xl bg-[#133154] border border-white/10 text-[12px] text-white placeholder:text-[#7B8A9C] resize-none focus:outline-none focus:border-[#E8D5B5]"
          />
          <textarea
            rows={2}
            value={feedbackB}
            onChange={(e) => setFeedbackB(e.target.value)}
            placeholder={`Written feedback for ${battle.competitorB?.name || "Opponent"}...`}
            className="w-full p-2.5 rounded-xl bg-[#133154] border border-white/10 text-[12px] text-white placeholder:text-[#7B8A9C] resize-none focus:outline-none focus:border-[#E8D5B5]"
          />
          <input
            type="text"
            value={overallNote}
            onChange={(e) => setOverallNote(e.target.value)}
            placeholder="Overall verdict note (optional)"
            className="w-full min-h-[40px] px-3 rounded-xl bg-[#133154] border border-white/10 text-[12px] text-white placeholder:text-[#7B8A9C] focus:outline-none focus:border-[#E8D5B5]"
          />

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[44px] rounded-xl bg-[#A88348] hover:bg-[#8C6D3A] text-white text-[13px] font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 transition"
          >
            <Lock className="w-4 h-4" />
            <span>{submitting ? "Locking Scorecard..." : "Submit & Lock Official Score"}</span>
          </button>
        </form>
      )}

      {/* Submitted Official Scorecards */}
      <div className="space-y-2">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#7B8A9C]">
          Submitted Official Scorecards ({scores.length})
        </div>

        {scores.length === 0 ? (
          <div className="p-4 rounded-xl bg-[#133154] border border-white/10 text-center text-[12px] text-[#7B8A9C]">
            No official judge scorecards locked yet.
          </div>
        ) : (
          scores.map((sc) => (
            <div
              key={sc.id}
              className="p-3 rounded-xl bg-[#133154] border border-white/10 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-bold text-white">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#A3B18A]" />
                  <span>{sc.judgeName}</span>
                </div>
                <span className="text-[12px] font-bold tabular-nums text-[#E8D5B5]">
                  {sc.weightedTotalA} vs {sc.weightedTotalB}
                </span>
              </div>
              {(sc.feedbackA || sc.feedbackB || sc.overallNote) && (
                <div className="space-y-1 text-[11px] text-[#E2E8F0] border-t border-white/10 pt-2">
                  {sc.overallNote && <p className="font-medium text-white">{sc.overallNote}</p>}
                  {sc.feedbackA && (
                    <p>
                      <strong className="text-[#E8D5B5]">{battle.competitorA.name}:</strong>{" "}
                      {sc.feedbackA}
                    </p>
                  )}
                  {sc.feedbackB && (
                    <p>
                      <strong className="text-[#A3B18A]">
                        {battle.competitorB?.name || "Opponent"}:
                      </strong>{" "}
                      {sc.feedbackB}
                    </p>
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
