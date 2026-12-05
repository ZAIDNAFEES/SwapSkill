// Centralized launch feature flags.
// Set VITE_ENABLE_SKILL_BATTLE="true" (or change default to true) to re-enable Skill Battle.
const rawSkillBattleFlag = (import.meta as any).env?.VITE_ENABLE_SKILL_BATTLE;

export const ENABLE_SKILL_BATTLE =
  typeof rawSkillBattleFlag === "string"
    ? rawSkillBattleFlag.trim().toLowerCase() === "true"
    : false;

export const FEATURE_FLAGS = {
  ENABLE_SKILL_BATTLE,
} as const;
