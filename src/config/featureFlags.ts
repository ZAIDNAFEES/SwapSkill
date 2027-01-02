// Centralized launch feature flags.
// Set VITE_ENABLE_SKILL_BATTLE="true" (or change default to true) to re-enable Skill Battle.
const rawSkillBattleFlag = (import.meta as any).env?.VITE_ENABLE_SKILL_BATTLE;

export const ENABLE_SKILL_BATTLE =
  typeof rawSkillBattleFlag === "string"
    ? rawSkillBattleFlag.trim().toLowerCase() === "true"
    : false;

export const SHOW_CALL_DEBUG = false;

export function isCallDebugEnabled(): boolean {
  if (SHOW_CALL_DEBUG) return true;
  if ((import.meta as any).env?.DEV !== true) return false;
  const envOptIn =
    String((import.meta as any).env?.VITE_SHOW_CALL_DEBUG || "")
      .trim()
      .toLowerCase() === "true";
  if (envOptIn) return true;
  if (typeof window !== "undefined") {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("callDebug") === "1" || params.get("callDebug") === "true") {
        return true;
      }
      if (window.localStorage?.getItem("swap_call_debug") === "true") {
        return true;
      }
    } catch {
      // Ignore storage/URL access errors
    }
  }
  return false;
}

export const FEATURE_FLAGS = {
  ENABLE_SKILL_BATTLE,
  SHOW_CALL_DEBUG,
} as const;
