import type React from "react";
import type { WallpaperPreset } from "../components/chat/ChatWallpaperModal";

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface HslColor {
  h: number; // 0..360
  s: number; // 0..1
  l: number; // 0..1
}

export interface ChatWallpaperThemePalette {
  version: number;
  key: string;
  isDark: boolean;
  dominantHex: string;
  accentHex: string;
  secondaryHex: string;

  // Header
  headerBg: string;
  headerBorder: string;
  headerText: string;
  headerSubtext: string;
  headerIcon: string;
  headerIconHover: string;
  headerAccent: string;

  // Sent Bubble
  sentBg: string;
  sentSolidHex: string;
  sentText: string;
  sentBorder: string;
  sentShadow: string;
  sentMeta: string;
  sentTick: string;
  sentTickRead: string;
  sentReplyBg: string;

  // Received Bubble
  recvBg: string;
  recvSolidHex: string;
  recvText: string;
  recvBorder: string;
  recvShadow: string;
  recvMeta: string;
  recvReplyBg: string;

  // Shared Accent & Call Cards
  accent: string;
  accentSoft: string;
  accentContrast: string;
  callIconSentBg: string;
  callIconSentText: string;
  callIconRecvBg: string;
  callIconRecvText: string;
  callMissedSentBg: string;
  callMissedSentText: string;
  callMissedRecvBg: string;
  callMissedRecvText: string;

  // File Cards & Audio / Link Cards
  fileSentBg: string;
  fileSentBorder: string;
  fileRecvBg: string;
  fileRecvBorder: string;
  fileIconSentBg: string;
  fileIconSentText: string;
  fileIconRecvBg: string;
  fileIconRecvText: string;
  downloadIconSent: string;
  downloadIconRecv: string;
  audioPlayBg: string;
  audioPlayText: string;

  // Date Separators & Typing Pill
  dateBg: string;
  dateText: string;
  dateBorder: string;
  typingBg: string;
  typingText: string;

  // Composer, Icons & Send Button
  composerBg: string;
  composerBorder: string;
  composerFocusBorder: string;
  composerShadow: string;
  composerText: string;
  composerPlaceholder: string;
  composerIcon: string;
  composerIconHoverBg: string;
  composerIconActive: string;
  sendBg: string;
  sendHoverBg: string;
  sendText: string;
  sendBorder: string;

  // Elevated Surfaces, Banners, Reactions, Scroll Button & Dividers
  surfaceElevated: string;
  surfaceBorder: string;
  surfaceText: string;
  surfaceSubtext: string;
  divider: string;
  scrollBtnBg: string;
  scrollBtnText: string;
  scrollBtnBorder: string;
  reactionBg: string;
  reactionText: string;
  reactionBorder: string;
  reactionActiveBg: string;
  reactionActiveBorder: string;
}

const PALETTE_VERSION = 1;
const MAX_CACHE_ENTRIES = 120;
const extractedPaletteCache = new Map<string, ChatWallpaperThemePalette>();
const imageColorSampleCache = new Map<
  string,
  { dominant: RgbColor; accent: RgbColor; secondary: RgbColor; rawLuminance: number }
>();

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function clampByte(val: number): number {
  return Math.round(clamp(val, 0, 255));
}

export function rgbToHex({ r, g, b }: RgbColor): string {
  const toHex = (n: number) => clampByte(n).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function rgbaString({ r, g, b }: RgbColor, alpha: number): string {
  const a = Number(clamp(alpha, 0, 1).toFixed(3));
  return `rgba(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)}, ${a})`;
}

export function parseColorToken(token: string): (RgbColor & { a: number }) | null {
  const cleaned = token.trim();
  if (!cleaned || cleaned === "transparent") return null;

  // #RGB or #RRGGBB or #RRGGBBAA
  if (cleaned.startsWith("#")) {
    const hex = cleaned.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if ([r, g, b].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }
    return null;
  }

  // rgb(...) or rgba(...)
  const rgbMatch = cleaned.match(
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9.]+%?))?\s*\)$/i
  );
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    let a = 1;
    if (rgbMatch[4] !== undefined) {
      a = rgbMatch[4].endsWith("%")
        ? parseFloat(rgbMatch[4]) / 100
        : parseFloat(rgbMatch[4]);
    }
    if ([r, g, b, a].some(Number.isNaN)) return null;
    return { r: clampByte(r), g: clampByte(g), b: clampByte(b), a: clamp(a, 0, 1) };
  }

  return null;
}

export function rgbToHsl({ r, g, b }: RgbColor): HslColor {
  const rn = clamp(r / 255, 0, 1);
  const gn = clamp(g / 255, 0, 1);
  const bn = clamp(b / 255, 0, 1);

  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h *= 60;
  }

  return { h, s, l };
}

export function hslToRgb({ h, s, l }: HslColor): RgbColor {
  const hn = (((h % 360) + 360) % 360) / 360;
  const sn = clamp(s, 0, 1);
  const ln = clamp(l, 0, 1);

  if (sn === 0) {
    const gray = clampByte(ln * 255);
    return { r: gray, g: gray, b: gray };
  }

  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };

  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;

  return {
    r: clampByte(hue2rgb(p, q, hn + 1 / 3) * 255),
    g: clampByte(hue2rgb(p, q, hn) * 255),
    b: clampByte(hue2rgb(p, q, hn - 1 / 3) * 255),
  };
}

export function mixRgb(a: RgbColor, b: RgbColor, weightB: number): RgbColor {
  const t = clamp(weightB, 0, 1);
  return {
    r: clampByte(a.r * (1 - t) + b.r * t),
    g: clampByte(a.g * (1 - t) + b.g * t),
    b: clampByte(a.b * (1 - t) + b.b * t),
  };
}

/**
 * WCAG 2.1 relative luminance (0..1)
 */
export function relativeLuminance({ r, g, b }: RgbColor): number {
  const toLinear = (c: number) => {
    const s = clamp(c / 255, 0, 1);
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/**
 * WCAG 2.1 contrast ratio between two RGB colors (1..21)
 */
export function contrastRatio(a: RgbColor, b: RgbColor): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Ensures `foreground` achieves at least `minRatio` against `background`
 * by nudging luminance toward dark or light ink if needed.
 */
export function ensureReadableContrast(
  foreground: RgbColor,
  background: RgbColor,
  minRatio = 4.5
): RgbColor {
  if (contrastRatio(foreground, background) >= minRatio) {
    return foreground;
  }

  const bgLum = relativeLuminance(background);
  const darkInk: RgbColor = { r: 15, g: 16, b: 20 };
  const lightInk: RgbColor = { r: 248, g: 246, b: 242 };
  const target = bgLum > 0.36 ? darkInk : lightInk;

  // Binary search blend toward target ink
  let low = 0;
  let high = 1;
  let best = target;
  for (let i = 0; i < 12; i++) {
    const mid = (low + high) / 2;
    const candidate = mixRgb(foreground, target, mid);
    if (contrastRatio(candidate, background) >= minRatio) {
      best = candidate;
      high = mid;
    } else {
      low = mid;
    }
  }

  if (contrastRatio(best, background) >= minRatio) {
    return best;
  }

  return contrastRatio(lightInk, background) > contrastRatio(darkInk, background)
    ? lightInk
    : darkInk;
}

/**
 * Extracts dominant, accent, and secondary colors from CSS patternSvg + backgroundColor.
 */
export function extractColorsFromCssSpec(
  backgroundColor?: string,
  patternSvg?: string
): { dominant: RgbColor; accent: RgbColor; secondary: RgbColor; rawLuminance: number } {
  const fallbackBase: RgbColor = { r: 24, g: 24, b: 30 };
  const baseParsed = backgroundColor ? parseColorToken(backgroundColor) : null;
  const baseRgb: RgbColor = baseParsed
    ? { r: baseParsed.r, g: baseParsed.g, b: baseParsed.b }
    : fallbackBase;

  const candidates: Array<{ rgb: RgbColor; weight: number; hsl: HslColor }> = [];

  if (baseParsed && baseParsed.a > 0.1) {
    candidates.push({
      rgb: baseRgb,
      weight: 2.2,
      hsl: rgbToHsl(baseRgb),
    });
  }

  if (patternSvg) {
    // Strip data:image/svg+xml encoded blocks so tiny SVG pattern stroke colors don't outweigh gradient stops,
    // while still reading non-data-uri tokens & radial/linear gradient stops.
    const gradientSection = patternSvg.replace(/url\(["']?data:image\/svg\+xml[^)]*\)/gi, "");
    const colorMatches =
      gradientSection.match(/#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)/g) || [];

    colorMatches.forEach((token, idx) => {
      const parsed = parseColorToken(token);
      if (!parsed || parsed.a < 0.08) return;
      const rgb = { r: parsed.r, g: parsed.g, b: parsed.b };
      const hsl = rgbToHsl(rgb);
      const weight = parsed.a * (idx === 0 ? 1.25 : 1.0);
      candidates.push({ rgb, weight, hsl });
    });

    // If no gradient stops existed (pure SVG pattern on backgroundColor), also inspect encoded hex fills/strokes
    if (candidates.length <= 1) {
      let decodedSvg = patternSvg;
      try {
        decodedSvg = decodeURIComponent(patternSvg);
      } catch {
        // Keep raw string when literal `%` appears in CSS percentage stops
      }
      const svgMatches = decodedSvg.match(/#[0-9a-fA-F]{3,6}|rgba?\([^)]+\)/g) || [];
      svgMatches.forEach((token) => {
        const parsed = parseColorToken(token);
        if (!parsed || parsed.a < 0.08) return;
        const rgb = { r: parsed.r, g: parsed.g, b: parsed.b };
        candidates.push({ rgb, weight: 0.85, hsl: rgbToHsl(rgb) });
      });
    }
  }

  if (candidates.length === 0) {
    return {
      dominant: baseRgb,
      accent: { r: 201, g: 169, b: 110 },
      secondary: baseRgb,
      rawLuminance: relativeLuminance(baseRgb),
    };
  }

  // Weighted average for dominant background impression (heavier bias toward backgroundColor)
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let totalW = 0;
  for (const item of candidates) {
    sumR += item.rgb.r * item.weight;
    sumG += item.rgb.g * item.weight;
    sumB += item.rgb.b * item.weight;
    totalW += item.weight;
  }
  const blendedCenter: RgbColor = {
    r: clampByte(sumR / totalW),
    g: clampByte(sumG / totalW),
    b: clampByte(sumB / totalW),
  };

  // Dominant keeps base ground integrity while incorporating rich gradient wash
  const dominant = baseParsed
    ? mixRgb(baseRgb, blendedCenter, 0.38)
    : blendedCenter;

  // Score accent candidate by chroma/saturation * balance in pleasant mid-lightness range
  let bestAccent = candidates[0].rgb;
  let bestAccentScore = -1;
  let secondAccent = dominant;
  let secondScore = -1;

  for (const item of candidates) {
    const chroma = item.hsl.s * (1 - Math.abs(item.hsl.l - 0.52) * 0.75);
    const score = chroma * Math.min(item.weight, 1.4) + (item.hsl.s > 0.16 ? 0.1 : 0);
    if (score > bestAccentScore) {
      secondScore = bestAccentScore;
      secondAccent = bestAccent;
      bestAccentScore = score;
      bestAccent = item.rgb;
    } else if (score > secondScore) {
      secondScore = score;
      secondAccent = item.rgb;
    }
  }

  // If the wallpaper is strictly neutral/monochrome, synthesize a tasteful slate/champagne accent
  const bestHsl = rgbToHsl(bestAccent);
  if (bestHsl.s < 0.11) {
    const isLightDom = relativeLuminance(dominant) > 0.42;
    bestAccent = isLightDom
      ? hslToRgb({ h: 36, s: 0.34, l: 0.44 })
      : hslToRgb({ h: 38, s: 0.42, l: 0.62 });
  }

  return {
    dominant,
    accent: bestAccent,
    secondary: secondAccent,
    rawLuminance: relativeLuminance(dominant),
  };
}

/**
 * Generates a cohesive, WCAG AA readable ChatWallpaperThemePalette
 * from extracted dominant/accent colors + effective dim + light/dark mode.
 */
export function buildPaletteFromColors(options: {
  key: string;
  dominant: RgbColor;
  accent: RgbColor;
  secondary?: RgbColor;
  dim?: number;
  hasDimOverlay?: boolean;
  forceIsDark?: boolean;
}): ChatWallpaperThemePalette {
  const {
    key,
    dominant,
    accent,
    secondary = dominant,
    dim = 0,
    hasDimOverlay = false,
    forceIsDark,
  } = options;

  // Factor the dark scrim `rgba(13, 13, 16, dim)` rendered over raster wallpapers
  const effectiveDim = hasDimOverlay ? clamp(dim, 0, 0.85) : 0;
  const dimBackdrop: RgbColor = { r: 13, g: 13, b: 16 };
  const effectiveDominant =
    effectiveDim > 0 ? mixRgb(dominant, dimBackdrop, effectiveDim) : dominant;
  const effectiveAccentRaw =
    effectiveDim > 0 ? mixRgb(accent, dimBackdrop, effectiveDim * 0.35) : accent;

  const effLum = relativeLuminance(effectiveDominant);
  const isDark = forceIsDark !== undefined ? forceIsDark : effLum < 0.33;

  const domHsl = rgbToHsl(effectiveDominant);
  const accHslRaw = rgbToHsl(effectiveAccentRaw);

  // Normalize accent so it feels refined & harmonious (never neon, never dead grey)
  const useHue =
    accHslRaw.s >= 0.1
      ? accHslRaw.h
      : domHsl.s >= 0.08
      ? domHsl.h
      : 38;
  const refinedSat =
    accHslRaw.s >= 0.1
      ? clamp(accHslRaw.s, 0.28, 0.68)
      : domHsl.s >= 0.08
      ? clamp(domHsl.s, 0.22, 0.48)
      : 0.36;

  // Complementary accent for highlights, ticks, icons, send CTA
  const accentHsl: HslColor = {
    h: useHue,
    s: refinedSat,
    l: isDark ? clamp(accHslRaw.l, 0.56, 0.72) : clamp(accHslRaw.l, 0.34, 0.48),
  };
  const accentRgb = hslToRgb(accentHsl);
  const accentSoftRgb = hslToRgb({
    h: useHue,
    s: clamp(refinedSat * 0.85, 0.2, 0.6),
    l: isDark ? 0.66 : 0.42,
  });

  // Neutral-tinted charcoal & pearl anchors harmonized with wallpaper hue
  const tintHue = domHsl.s > 0.06 ? domHsl.h : useHue;
  const tintSat = clamp(domHsl.s * 0.35, 0.04, 0.22);

  if (isDark) {
    // ================= DARK / MOODY WALLPAPER PALETTE =================
    // Received bubble: calm smoked-charcoal glass anchored darker so sent bubble leads visually
    const recvBase = hslToRgb({
      h: tintHue,
      s: clamp(tintSat * 0.6, 0.03, 0.14),
      l: 0.115,
    });
    const recvText = ensureReadableContrast({ r: 244, g: 243, b: 240 }, recvBase, 6.0);
    const recvMeta = ensureReadableContrast(
      mixRgb(recvText, recvBase, 0.38),
      recvBase,
      3.8
    );

    // Sent bubble: rich elevated accent-tinted gradient that stands out clearly from dark background & received bubble
    let sentLightTop = clamp(0.32 + (effLum < 0.05 ? 0.02 : 0.03), 0.3, 0.37);
    let sentLightBottom = clamp(sentLightTop - 0.06, 0.24, 0.31);
    let sentTop = hslToRgb({
      h: useHue,
      s: clamp(refinedSat * 0.72, 0.22, 0.56),
      l: sentLightTop,
    });
    let sentBottom = hslToRgb({
      h: useHue,
      s: clamp(refinedSat * 0.66, 0.18, 0.52),
      l: sentLightBottom,
    });
    let sentMid = mixRgb(sentTop, sentBottom, 0.5);

    // Step sent elevation smoothly on deep blue/violet/indigo hues if luminance sits close to received glass
    let sepSteps = 0;
    while (contrastRatio(sentMid, recvBase) < 1.6 && sepSteps < 5) {
      sentLightTop = clamp(sentLightTop + 0.03, 0.3, 0.46);
      sentLightBottom = clamp(sentLightBottom + 0.03, 0.24, 0.4);
      sentTop = hslToRgb({
        h: useHue,
        s: clamp(refinedSat * 0.72, 0.22, 0.56),
        l: sentLightTop,
      });
      sentBottom = hslToRgb({
        h: useHue,
        s: clamp(refinedSat * 0.66, 0.18, 0.52),
        l: sentLightBottom,
      });
      sentMid = mixRgb(sentTop, sentBottom, 0.5);
      sepSteps++;
    }

    const sentText = ensureReadableContrast({ r: 249, g: 247, b: 244 }, sentMid, 5.5);
    const sentMeta = ensureReadableContrast(
      mixRgb(sentText, sentMid, 0.32),
      sentMid,
      3.8
    );
    const sentBorderRgb = hslToRgb({
      h: useHue,
      s: clamp(refinedSat * 0.8, 0.2, 0.6),
      l: 0.72,
    });
    const sentTickRead = ensureReadableContrast(
      { r: 56, g: 189, b: 248 },
      sentMid,
      3.8
    );

    // Header: frosted dark glass tinted softly toward wallpaper
    const headerBase = hslToRgb({
      h: tintHue,
      s: clamp(tintSat * 0.85, 0.04, 0.2),
      l: 0.09,
    });
    const headerText = ensureReadableContrast({ r: 247, g: 245, b: 240 }, headerBase, 6.0);
    const headerSubtext = ensureReadableContrast(
      mixRgb(headerText, headerBase, 0.38),
      headerBase,
      4.2
    );
    const headerAccent = ensureReadableContrast(accentRgb, headerBase, 4.5);

    // Composer & Send CTA
    const composerBase = hslToRgb({
      h: tintHue,
      s: clamp(tintSat * 0.75, 0.04, 0.18),
      l: 0.115,
    });
    const composerText = ensureReadableContrast({ r: 247, g: 245, b: 240 }, composerBase, 6.0);
    const composerPlaceholder = ensureReadableContrast(
      mixRgb(composerText, composerBase, 0.44),
      composerBase,
      3.5
    );
    const composerIcon = ensureReadableContrast(
      mixRgb(composerText, accentRgb, 0.22),
      composerBase,
      4.2
    );

    let sendBase = hslToRgb({
      h: useHue,
      s: clamp(refinedSat * 0.92, 0.28, 0.68),
      l: 0.68,
    });
    const darkSendInk: RgbColor = { r: 14, g: 15, b: 18 };
    // Lift lightness cleanly on blue/violet/indigo hues where mid lightness has lower luminance
    let guardSteps = 0;
    while (contrastRatio(darkSendInk, sendBase) < 5.2 && guardSteps < 8) {
      const cur = rgbToHsl(sendBase);
      sendBase = hslToRgb({
        h: cur.h,
        s: clamp(cur.s * 0.94, 0.2, 0.68),
        l: clamp(cur.l + 0.04, 0.6, 0.86),
      });
      guardSteps++;
    }
    const sendBaseHsl = rgbToHsl(sendBase);
    const sendHover = hslToRgb({
      h: sendBaseHsl.h,
      s: sendBaseHsl.s,
      l: clamp(sendBaseHsl.l - 0.06, 0.5, 0.82),
    });
    const sendText = ensureReadableContrast(darkSendInk, sendBase, 4.8);

    // Date pill & elevated surfaces
    const dateBase = hslToRgb({
      h: tintHue,
      s: clamp(tintSat * 0.8, 0.05, 0.2),
      l: 0.125,
    });
    const dateText = ensureReadableContrast(
      mixRgb({ r: 236, g: 234, b: 229 }, accentRgb, 0.18),
      dateBase,
      4.6
    );

    const surfaceElevated = hslToRgb({
      h: tintHue,
      s: clamp(tintSat * 0.7, 0.04, 0.18),
      l: 0.12,
    });
    const surfaceText = ensureReadableContrast({ r: 245, g: 244, b: 240 }, surfaceElevated, 5.5);
    const surfaceSubtext = ensureReadableContrast(
      mixRgb(surfaceText, surfaceElevated, 0.4),
      surfaceElevated,
      4.0
    );

    const missedSent = ensureReadableContrast({ r: 253, g: 164, b: 175 }, sentMid, 4.5);
    const missedRecv = ensureReadableContrast({ r: 253, g: 164, b: 175 }, recvBase, 4.5);

    const accentContrast = ensureReadableContrast({ r: 14, g: 15, b: 18 }, accentRgb, 4.6);
    const callIconSentText = ensureReadableContrast(accentRgb, sentMid, 4.5);
    const callIconRecvText = ensureReadableContrast(accentRgb, recvBase, 4.5);

    return {
      version: PALETTE_VERSION,
      key,
      isDark: true,
      dominantHex: rgbToHex(effectiveDominant),
      accentHex: rgbToHex(accentRgb),
      secondaryHex: rgbToHex(secondary),

      headerBg: rgbaString(headerBase, 0.84),
      headerBorder: rgbaString(sentBorderRgb, 0.16),
      headerText: rgbToHex(headerText),
      headerSubtext: rgbToHex(headerSubtext),
      headerIcon: rgbToHex(headerText),
      headerIconHover: rgbaString(accentRgb, 0.16),
      headerAccent: rgbToHex(headerAccent),

      sentBg: `linear-gradient(135deg, ${rgbaString(sentTop, 0.92)} 0%, ${rgbaString(sentBottom, 0.95)} 100%)`,
      sentSolidHex: rgbToHex(sentMid),
      sentText: rgbToHex(sentText),
      sentBorder: rgbaString(sentBorderRgb, 0.28),
      sentShadow: `0 2px 10px ${rgbaString({ r: 6, g: 7, b: 10 }, 0.34)}`,
      sentMeta: rgbToHex(sentMeta),
      sentTick: rgbToHex(sentMeta),
      sentTickRead: rgbToHex(sentTickRead),
      sentReplyBg: rgbaString({ r: 255, g: 255, b: 255 }, 0.09),

      recvBg: rgbaString(recvBase, 0.88),
      recvSolidHex: rgbToHex(recvBase),
      recvText: rgbToHex(recvText),
      recvBorder: "rgba(255, 255, 255, 0.11)",
      recvShadow: "0 2px 8px rgba(0, 0, 0, 0.24)",
      recvMeta: rgbToHex(recvMeta),
      recvReplyBg: rgbaString({ r: 255, g: 255, b: 255 }, 0.07),

      accent: rgbToHex(accentRgb),
      accentSoft: rgbaString(accentSoftRgb, 0.18),
      accentContrast: rgbToHex(accentContrast),
      callIconSentBg: rgbaString(callIconSentText, 0.18),
      callIconSentText: rgbToHex(callIconSentText),
      callIconRecvBg: rgbaString(callIconRecvText, 0.16),
      callIconRecvText: rgbToHex(callIconRecvText),
      callMissedSentBg: "rgba(244, 63, 94, 0.20)",
      callMissedSentText: rgbToHex(missedSent),
      callMissedRecvBg: "rgba(244, 63, 94, 0.18)",
      callMissedRecvText: rgbToHex(missedRecv),

      fileSentBg: "rgba(0, 0, 0, 0.24)",
      fileSentBorder: "rgba(255, 255, 255, 0.12)",
      fileRecvBg: "rgba(255, 255, 255, 0.06)",
      fileRecvBorder: "rgba(255, 255, 255, 0.11)",
      fileIconSentBg: rgbaString(callIconSentText, 0.2),
      fileIconSentText: rgbToHex(callIconSentText),
      fileIconRecvBg: rgbaString(callIconRecvText, 0.18),
      fileIconRecvText: rgbToHex(callIconRecvText),
      downloadIconSent: rgbToHex(sentMeta),
      downloadIconRecv: rgbToHex(recvMeta),
      audioPlayBg: rgbToHex(accentRgb),
      audioPlayText: rgbToHex(accentContrast),

      dateBg: rgbaString(dateBase, 0.84),
      dateText: rgbToHex(dateText),
      dateBorder: rgbaString(sentBorderRgb, 0.2),
      typingBg: rgbaString(dateBase, 0.9),
      typingText: rgbToHex(ensureReadableContrast(accentRgb, dateBase, 4.5)),

      composerBg: rgbaString(composerBase, 0.86),
      composerBorder: rgbaString(sentBorderRgb, 0.24),
      composerFocusBorder: rgbToHex(accentRgb),
      composerShadow: "0 4px 16px rgba(0, 0, 0, 0.34)",
      composerText: rgbToHex(composerText),
      composerPlaceholder: rgbToHex(composerPlaceholder),
      composerIcon: rgbToHex(composerIcon),
      composerIconHoverBg: "rgba(255, 255, 255, 0.10)",
      composerIconActive: rgbToHex(ensureReadableContrast(accentRgb, composerBase, 4.5)),
      sendBg: rgbToHex(sendBase),
      sendHoverBg: rgbToHex(sendHover),
      sendText: rgbToHex(sendText),
      sendBorder: rgbaString(sendBase, 0.45),

      surfaceElevated: rgbaString(surfaceElevated, 0.92),
      surfaceBorder: rgbaString(sentBorderRgb, 0.22),
      surfaceText: rgbToHex(surfaceText),
      surfaceSubtext: rgbToHex(surfaceSubtext),
      divider: "rgba(255, 255, 255, 0.09)",
      scrollBtnBg: rgbaString(surfaceElevated, 0.92),
      scrollBtnText: rgbToHex(surfaceText),
      scrollBtnBorder: rgbaString(sentBorderRgb, 0.28),
      reactionBg: rgbaString(surfaceElevated, 0.94),
      reactionText: rgbToHex(surfaceText),
      reactionBorder: "rgba(255, 255, 255, 0.15)",
      reactionActiveBg: rgbaString(accentRgb, 0.24),
      reactionActiveBorder: rgbaString(accentRgb, 0.65),
    };
  }

  // ================= LIGHT / PASTEL / WARM WALLPAPER PALETTE =================
  // Sent bubble: rich curated deeper editorial tone of the wallpaper's accent hue
  // (e.g., sage -> forest sage; blush -> dusty rosewood; cream -> warm espresso; blue -> ocean navy)
  const sentTop = hslToRgb({
    h: useHue,
    s: clamp(refinedSat * 0.72, 0.22, 0.56),
    l: 0.26,
  });
  const sentBottom = hslToRgb({
    h: useHue,
    s: clamp(refinedSat * 0.68, 0.2, 0.52),
    l: 0.2,
  });
  const sentMid = mixRgb(sentTop, sentBottom, 0.5);
  const sentText = ensureReadableContrast({ r: 250, g: 248, b: 244 }, sentMid, 6.5);
  const sentMeta = ensureReadableContrast(mixRgb(sentText, sentMid, 0.28), sentMid, 4.0);
  const sentBorderRgb = hslToRgb({
    h: useHue,
    s: clamp(refinedSat * 0.65, 0.2, 0.55),
    l: 0.42,
  });
  const sentTickRead = ensureReadableContrast(
    relativeLuminance(sentMid) > 0.38 ? { r: 37, g: 99, b: 235 } : { r: 56, g: 189, b: 248 },
    sentMid,
    3.8
  );

  // Received bubble: crisp frosted ivory/pearl glass subtly tinted toward the wallpaper
  const recvBase = mixRgb(
    { r: 255, g: 254, b: 252 },
    hslToRgb({ h: tintHue, s: clamp(tintSat * 0.9, 0.08, 0.28), l: 0.95 }),
    0.45
  );
  const recvText = ensureReadableContrast({ r: 18, g: 19, b: 24 }, recvBase, 7.0);
  const recvMeta = ensureReadableContrast(mixRgb(recvText, recvBase, 0.44), recvBase, 4.2);

  // Header: frosted pearl-glass subtly harmonized with wallpaper tint
  const headerBase = mixRgb(
    { r: 252, g: 250, b: 247 },
    hslToRgb({ h: tintHue, s: clamp(tintSat * 0.9, 0.08, 0.28), l: 0.96 }),
    0.48
  );
  const headerText = ensureReadableContrast({ r: 16, g: 17, b: 22 }, headerBase, 7.0);
  const headerSubtext = ensureReadableContrast(
    mixRgb(headerText, headerBase, 0.42),
    headerBase,
    4.4
  );
  const headerAccent = ensureReadableContrast(
    hslToRgb({ h: useHue, s: clamp(refinedSat * 0.9, 0.28, 0.66), l: 0.36 }),
    headerBase,
    4.6
  );

  // Composer: crisp frosted glass pill + rich accent-matched Send CTA
  const composerBase = mixRgb(
    { r: 255, g: 254, b: 252 },
    hslToRgb({ h: tintHue, s: clamp(tintSat * 0.8, 0.06, 0.24), l: 0.96 }),
    0.4
  );
  const composerText = ensureReadableContrast({ r: 16, g: 17, b: 22 }, composerBase, 7.0);
  const composerPlaceholder = ensureReadableContrast(
    mixRgb(composerText, composerBase, 0.48),
    composerBase,
    3.8
  );
  const composerIcon = ensureReadableContrast(
    mixRgb(composerText, sentMid, 0.3),
    composerBase,
    4.5
  );

  const sendBase = hslToRgb({
    h: useHue,
    s: clamp(refinedSat * 0.78, 0.24, 0.58),
    l: 0.25,
  });
  const sendHover = hslToRgb({
    h: useHue,
    s: clamp(refinedSat * 0.78, 0.24, 0.58),
    l: 0.2,
  });
  const sendText = ensureReadableContrast({ r: 250, g: 248, b: 244 }, sendBase, 6.0);

  // Date pill & elevated surfaces
  const dateBase = mixRgb(
    { r: 252, g: 250, b: 247 },
    hslToRgb({ h: tintHue, s: clamp(tintSat * 0.85, 0.08, 0.25), l: 0.94 }),
    0.5
  );
  const dateText = ensureReadableContrast(
    mixRgb({ r: 30, g: 31, b: 36 }, sentMid, 0.32),
    dateBase,
    5.2
  );

  const surfaceElevated = mixRgb(
    { r: 253, g: 251, b: 248 },
    hslToRgb({ h: tintHue, s: clamp(tintSat * 0.75, 0.06, 0.22), l: 0.95 }),
    0.42
  );
  const surfaceText = ensureReadableContrast({ r: 18, g: 19, b: 24 }, surfaceElevated, 6.5);
  const surfaceSubtext = ensureReadableContrast(
    mixRgb(surfaceText, surfaceElevated, 0.42),
    surfaceElevated,
    4.2
  );

  const missedSent = ensureReadableContrast({ r: 253, g: 164, b: 175 }, sentMid, 4.5);
  const missedRecv = ensureReadableContrast({ r: 190, g: 18, b: 60 }, recvBase, 4.6);

  const callIconSentText = ensureReadableContrast(
    hslToRgb({ h: useHue, s: clamp(refinedSat * 0.85, 0.28, 0.7), l: 0.76 }),
    sentMid,
    4.5
  );
  const callIconRecvText = ensureReadableContrast(accentRgb, recvBase, 4.6);
  const accentContrast = ensureReadableContrast({ r: 250, g: 248, b: 244 }, accentRgb, 4.5);

  return {
    version: PALETTE_VERSION,
    key,
    isDark: false,
    dominantHex: rgbToHex(effectiveDominant),
    accentHex: rgbToHex(headerAccent),
    secondaryHex: rgbToHex(secondary),

    headerBg: rgbaString(headerBase, 0.86),
    headerBorder: rgbaString(sentBorderRgb, 0.16),
    headerText: rgbToHex(headerText),
    headerSubtext: rgbToHex(headerSubtext),
    headerIcon: rgbToHex(headerText),
    headerIconHover: rgbaString(sentMid, 0.09),
    headerAccent: rgbToHex(headerAccent),

    sentBg: `linear-gradient(135deg, ${rgbaString(sentTop, 0.95)} 0%, ${rgbaString(sentBottom, 0.97)} 100%)`,
    sentSolidHex: rgbToHex(sentMid),
    sentText: rgbToHex(sentText),
    sentBorder: rgbaString(sentBorderRgb, 0.35),
    sentShadow: `0 3px 10px ${rgbaString(sentBottom, 0.22)}`,
    sentMeta: rgbToHex(sentMeta),
    sentTick: rgbToHex(sentMeta),
    sentTickRead: rgbToHex(sentTickRead),
    sentReplyBg: "rgba(255, 255, 255, 0.11)",

    recvBg: rgbaString(recvBase, 0.91),
    recvSolidHex: rgbToHex(recvBase),
    recvText: rgbToHex(recvText),
    recvBorder: rgbaString(sentBorderRgb, 0.18),
    recvShadow: `0 2px 8px ${rgbaString(sentBottom, 0.09)}`,
    recvMeta: rgbToHex(recvMeta),
    recvReplyBg: rgbaString(sentMid, 0.07),

    accent: rgbToHex(headerAccent),
    accentSoft: rgbaString(headerAccent, 0.13),
    accentContrast: rgbToHex(accentContrast),
    callIconSentBg: rgbaString(callIconSentText, 0.18),
    callIconSentText: rgbToHex(callIconSentText),
    callIconRecvBg: rgbaString(callIconRecvText, 0.14),
    callIconRecvText: rgbToHex(callIconRecvText),
    callMissedSentBg: "rgba(244, 63, 94, 0.20)",
    callMissedSentText: rgbToHex(missedSent),
    callMissedRecvBg: "rgba(225, 29, 72, 0.12)",
    callMissedRecvText: rgbToHex(missedRecv),

    fileSentBg: "rgba(255, 255, 255, 0.10)",
    fileSentBorder: "rgba(255, 255, 255, 0.16)",
    fileRecvBg: rgbaString(sentMid, 0.05),
    fileRecvBorder: rgbaString(sentBorderRgb, 0.18),
    fileIconSentBg: rgbaString(callIconSentText, 0.2),
    fileIconSentText: rgbToHex(callIconSentText),
    fileIconRecvBg: rgbaString(callIconRecvText, 0.14),
    fileIconRecvText: rgbToHex(callIconRecvText),
    downloadIconSent: rgbToHex(sentMeta),
    downloadIconRecv: rgbToHex(recvMeta),
    audioPlayBg: rgbToHex(headerAccent),
    audioPlayText: rgbToHex(ensureReadableContrast({ r: 255, g: 255, b: 255 }, headerAccent, 4.5)),

    dateBg: rgbaString(dateBase, 0.88),
    dateText: rgbToHex(dateText),
    dateBorder: rgbaString(sentBorderRgb, 0.18),
    typingBg: rgbaString(dateBase, 0.92),
    typingText: rgbToHex(headerAccent),

    composerBg: rgbaString(composerBase, 0.9),
    composerBorder: rgbaString(sentBorderRgb, 0.22),
    composerFocusBorder: rgbToHex(headerAccent),
    composerShadow: `0 3px 12px ${rgbaString(sentBottom, 0.12)}`,
    composerText: rgbToHex(composerText),
    composerPlaceholder: rgbToHex(composerPlaceholder),
    composerIcon: rgbToHex(composerIcon),
    composerIconHoverBg: rgbaString(sentMid, 0.08),
    composerIconActive: rgbToHex(headerAccent),
    sendBg: rgbToHex(sendBase),
    sendHoverBg: rgbToHex(sendHover),
    sendText: rgbToHex(sendText),
    sendBorder: rgbaString(sentBorderRgb, 0.4),

    surfaceElevated: rgbaString(surfaceElevated, 0.94),
    surfaceBorder: rgbaString(sentBorderRgb, 0.2),
    surfaceText: rgbToHex(surfaceText),
    surfaceSubtext: rgbToHex(surfaceSubtext),
    divider: rgbaString(sentMid, 0.1),
    scrollBtnBg: rgbaString(surfaceElevated, 0.94),
    scrollBtnText: rgbToHex(surfaceText),
    scrollBtnBorder: rgbaString(sentBorderRgb, 0.26),
    reactionBg: rgbaString(surfaceElevated, 0.95),
    reactionText: rgbToHex(surfaceText),
    reactionBorder: rgbaString(sentBorderRgb, 0.22),
    reactionActiveBg: rgbaString(headerAccent, 0.16),
    reactionActiveBorder: rgbaString(headerAccent, 0.55),
  };
}

export function buildDefaultChatPalette(isAppDark: boolean): ChatWallpaperThemePalette {
  const key = `default:mode=${isAppDark ? "dark" : "light"}`;
  const cached = extractedPaletteCache.get(key);
  if (cached) return cached;

  const palette = buildPaletteFromColors({
    key,
    dominant: isAppDark ? { r: 16, g: 16, b: 20 } : { r: 244, g: 239, b: 230 },
    accent: { r: 201, g: 169, b: 110 },
    secondary: isAppDark ? { r: 26, g: 24, b: 22 } : { r: 232, g: 228, b: 219 },
    forceIsDark: isAppDark,
  });

  rememberPalette(key, palette);
  return palette;
}

function rememberPalette(key: string, palette: ChatWallpaperThemePalette) {
  if (extractedPaletteCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = extractedPaletteCache.keys().next().value;
    if (oldestKey) extractedPaletteCache.delete(oldestKey);
  }
  extractedPaletteCache.set(key, palette);
}

export function getWallpaperThemeCacheKey(
  preset: Pick<WallpaperPreset, "id" | "imageUrl" | "patternSvg" | "backgroundColor"> | null | undefined,
  dim: number,
  isAppDark: boolean
): string {
  if (!preset || preset.id === "default") {
    return `default:mode=${isAppDark ? "dark" : "light"}`;
  }
  const sourceSig = preset.imageUrl
    ? `img:${preset.imageUrl.slice(0, 128)}:${preset.imageUrl.length}`
    : `css:${preset.backgroundColor}:${(preset.patternSvg || "").length}`;
  const dimRounded = Number(clamp(dim, 0, 1).toFixed(2));
  return `${preset.id}:${sourceSig}:dim=${dimRounded}`;
}

/**
 * Synchronous palette computation (instant, zero flicker).
 * Uses cached <canvas> pixel sample for raster images when available,
 * CSS color extraction for procedural wallpapers, or adaptive default.
 */
export function computeSyncChatWallpaperPalette(
  preset: Pick<WallpaperPreset, "id" | "imageUrl" | "patternSvg" | "backgroundColor"> | null | undefined,
  dim = 0.35,
  isAppDark = false,
  savedRemotePalette?: Partial<ChatWallpaperThemePalette> | null
): ChatWallpaperThemePalette {
  if (!preset || preset.id === "default") {
    return buildDefaultChatPalette(isAppDark);
  }

  const key = getWallpaperThemeCacheKey(preset, dim, isAppDark);
  const cached = extractedPaletteCache.get(key);
  if (cached) return cached;

  // If Firestore/cache carried a valid palette with matching key, hydrate immediately
  if (
    savedRemotePalette &&
    savedRemotePalette.version === PALETTE_VERSION &&
    savedRemotePalette.key === key &&
    savedRemotePalette.sentBg &&
    savedRemotePalette.recvBg &&
    savedRemotePalette.composerBg
  ) {
    const hydrated = savedRemotePalette as ChatWallpaperThemePalette;
    rememberPalette(key, hydrated);
    return hydrated;
  }

  // If raster image already sampled in memory, build accurately with current dim
  if (preset.imageUrl) {
    const imgSample = imageColorSampleCache.get(preset.imageUrl);
    if (imgSample) {
      const palette = buildPaletteFromColors({
        key,
        dominant: imgSample.dominant,
        accent: imgSample.accent,
        secondary: imgSample.secondary,
        dim,
        hasDimOverlay: true,
      });
      rememberPalette(key, palette);
      return palette;
    }
  }

  // Fallback synchronous extraction from backgroundColor + patternSvg
  const extracted = extractColorsFromCssSpec(preset.backgroundColor, preset.patternSvg);
  const palette = buildPaletteFromColors({
    key,
    dominant: extracted.dominant,
    accent: extracted.accent,
    secondary: extracted.secondary,
    dim,
    hasDimOverlay: Boolean(preset.imageUrl),
  });

  // Only permanently cache CSS-only wallpapers here so raster image async sampling can refine
  if (!preset.imageUrl) {
    rememberPalette(key, palette);
  }
  return palette;
}

/**
 * Asynchronous `<canvas>` dominant + accent pixel clustering for image wallpapers.
 * Respects `dim` overlay luminance, prevents CORS taints cleanly, and caches results.
 */
export async function extractPaletteFromWallpaperImage(
  preset: Pick<WallpaperPreset, "id" | "imageUrl" | "patternSvg" | "backgroundColor">,
  dim = 0.35,
  isAppDark = false
): Promise<ChatWallpaperThemePalette> {
  if (!preset.imageUrl || typeof window === "undefined" || typeof document === "undefined") {
    return computeSyncChatWallpaperPalette(preset, dim, isAppDark);
  }

  const key = getWallpaperThemeCacheKey(preset, dim, isAppDark);
  const cached = extractedPaletteCache.get(key);
  if (cached) return cached;

  const existingSample = imageColorSampleCache.get(preset.imageUrl);
  if (existingSample) {
    const palette = buildPaletteFromColors({
      key,
      dominant: existingSample.dominant,
      accent: existingSample.accent,
      secondary: existingSample.secondary,
      dim,
      hasDimOverlay: true,
    });
    rememberPalette(key, palette);
    return palette;
  }

  try {
    const img = await loadImageElement(preset.imageUrl);
    const sampleSize = 48;
    const canvas = document.createElement("canvas");
    canvas.width = sampleSize;
    canvas.height = sampleSize;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      return computeSyncChatWallpaperPalette(preset, dim, isAppDark);
    }

    ctx.drawImage(img, 0, 0, sampleSize, sampleSize);
    const { data } = ctx.getImageData(0, 0, sampleSize, sampleSize);
    const sample = analyzePixelBuffer(data);

    imageColorSampleCache.set(preset.imageUrl, sample);
    const palette = buildPaletteFromColors({
      key,
      dominant: sample.dominant,
      accent: sample.accent,
      secondary: sample.secondary,
      dim,
      hasDimOverlay: true,
    });
    rememberPalette(key, palette);
    return palette;
  } catch {
    return computeSyncChatWallpaperPalette(preset, dim, isAppDark);
  }
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (/^https?:\/\//i.test(src) && !src.startsWith(window.location.origin)) {
      img.crossOrigin = "anonymous";
    }
    img.referrerPolicy = "no-referrer";
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

/**
 * Hue-bucketed pixel analyzer returning dominant average, most expressive accent,
 * and secondary hue without hardcoding any wallpaper filenames.
 */
export function analyzePixelBuffer(data: Uint8ClampedArray | number[]): {
  dominant: RgbColor;
  accent: RgbColor;
  secondary: RgbColor;
  rawLuminance: number;
} {
  const hueBuckets = Array.from({ length: 12 }, () => ({
    count: 0,
    satSum: 0,
    rSum: 0,
    gSum: 0,
    bSum: 0,
  }));
  const spatialClusters = new Map<
    string,
    { count: number; rSum: number; gSum: number; bSum: number }
  >();

  let lumSum = 0;
  let domCount = 0;

  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3] ?? 255;
    if (alpha < 128) continue;

    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];

    lumSum += relativeLuminance({ r, g, b });
    domCount++;

    // Coarse 5-bit color quantization to find true dominant backdrop without highlight pollution
    const qr = r >> 5;
    const qg = g >> 5;
    const qb = b >> 5;
    const qKey = `${qr}_${qg}_${qb}`;
    const cluster = spatialClusters.get(qKey);
    if (cluster) {
      cluster.count += 1;
      cluster.rSum += r;
      cluster.gSum += g;
      cluster.bSum += b;
    } else {
      spatialClusters.set(qKey, { count: 1, rSum: r, gSum: g, bSum: b });
    }

    const hsl = rgbToHsl({ r, g, b });
    if (hsl.s < 0.09 || hsl.l < 0.05 || hsl.l > 0.96) continue;

    const bucketIdx = Math.floor((hsl.h % 360) / 30);
    const bucket = hueBuckets[bucketIdx];
    bucket.count += 1;
    bucket.satSum += hsl.s;
    bucket.rSum += r;
    bucket.gSum += g;
    bucket.bSum += b;
  }

  let topCluster: { count: number; rSum: number; gSum: number; bSum: number } | null = null;
  for (const c of spatialClusters.values()) {
    if (!topCluster || c.count > topCluster.count) {
      topCluster = c;
    }
  }

  const dominant: RgbColor =
    topCluster && topCluster.count > 0
      ? {
          r: clampByte(topCluster.rSum / topCluster.count),
          g: clampByte(topCluster.gSum / topCluster.count),
          b: clampByte(topCluster.bSum / topCluster.count),
        }
      : { r: 24, g: 24, b: 30 };

  let bestIdx = -1;
  let bestScore = -1;
  let secondIdx = -1;
  let secondScore = -1;

  for (let i = 0; i < hueBuckets.length; i++) {
    const b = hueBuckets[i];
    if (b.count === 0) continue;
    const avgSat = b.satSum / b.count;
    // Balance pixel prevalence + color richness so tiny artifacts don't hijack the theme
    const score = Math.sqrt(b.count) * (0.4 + avgSat * 1.4);
    if (score > bestScore) {
      secondScore = bestScore;
      secondIdx = bestIdx;
      bestScore = score;
      bestIdx = i;
    } else if (score > secondScore) {
      secondScore = score;
      secondIdx = i;
    }
  }

  const bucketToRgb = (idx: number, fallback: RgbColor): RgbColor => {
    if (idx < 0 || hueBuckets[idx].count === 0) return fallback;
    const b = hueBuckets[idx];
    return {
      r: clampByte(b.rSum / b.count),
      g: clampByte(b.gSum / b.count),
      b: clampByte(b.bSum / b.count),
    };
  };

  const domLum = domCount > 0 ? lumSum / domCount : relativeLuminance(dominant);
  const neutralAccentFallback = domLum > 0.42
    ? hslToRgb({ h: 36, s: 0.34, l: 0.44 })
    : hslToRgb({ h: 38, s: 0.42, l: 0.62 });

  const accent = bucketToRgb(bestIdx, neutralAccentFallback);
  const secondary = bucketToRgb(secondIdx, dominant);

  return {
    dominant,
    accent,
    secondary,
    rawLuminance: domLum,
  };
}

/**
 * Converts a ChatWallpaperThemePalette into CSS custom properties (`--chat-*`)
 * ready to spread onto `#chat-area-window`.
 */
export function paletteToCssVariables(palette: ChatWallpaperThemePalette): React.CSSProperties {
  return {
    "--chat-header-bg": palette.headerBg,
    "--chat-header-border": palette.headerBorder,
    "--chat-header-text": palette.headerText,
    "--chat-header-subtext": palette.headerSubtext,
    "--chat-header-icon": palette.headerIcon,
    "--chat-header-icon-hover": palette.headerIconHover,
    "--chat-header-accent": palette.headerAccent,

    "--chat-sent-bg": palette.sentBg,
    "--chat-sent-solid": palette.sentSolidHex,
    "--chat-sent-text": palette.sentText,
    "--chat-sent-border": palette.sentBorder,
    "--chat-sent-shadow": palette.sentShadow,
    "--chat-sent-meta": palette.sentMeta,
    "--chat-sent-tick": palette.sentTick,
    "--chat-sent-tick-read": palette.sentTickRead,
    "--chat-sent-reply-bg": palette.sentReplyBg,

    "--chat-recv-bg": palette.recvBg,
    "--chat-recv-solid": palette.recvSolidHex,
    "--chat-recv-text": palette.recvText,
    "--chat-recv-border": palette.recvBorder,
    "--chat-recv-shadow": palette.recvShadow,
    "--chat-recv-meta": palette.recvMeta,
    "--chat-recv-reply-bg": palette.recvReplyBg,

    "--chat-accent": palette.accent,
    "--chat-accent-soft": palette.accentSoft,
    "--chat-accent-contrast": palette.accentContrast,
    "--chat-call-icon-sent-bg": palette.callIconSentBg,
    "--chat-call-icon-sent-text": palette.callIconSentText,
    "--chat-call-icon-recv-bg": palette.callIconRecvBg,
    "--chat-call-icon-recv-text": palette.callIconRecvText,
    "--chat-call-missed-sent-bg": palette.callMissedSentBg,
    "--chat-call-missed-sent-text": palette.callMissedSentText,
    "--chat-call-missed-recv-bg": palette.callMissedRecvBg,
    "--chat-call-missed-recv-text": palette.callMissedRecvText,

    "--chat-file-sent-bg": palette.fileSentBg,
    "--chat-file-sent-border": palette.fileSentBorder,
    "--chat-file-recv-bg": palette.fileRecvBg,
    "--chat-file-recv-border": palette.fileRecvBorder,
    "--chat-file-icon-sent-bg": palette.fileIconSentBg,
    "--chat-file-icon-sent-text": palette.fileIconSentText,
    "--chat-file-icon-recv-bg": palette.fileIconRecvBg,
    "--chat-file-icon-recv-text": palette.fileIconRecvText,
    "--chat-download-icon-sent": palette.downloadIconSent,
    "--chat-download-icon-recv": palette.downloadIconRecv,
    "--chat-audio-play-bg": palette.audioPlayBg,
    "--chat-audio-play-text": palette.audioPlayText,

    "--chat-date-bg": palette.dateBg,
    "--chat-date-text": palette.dateText,
    "--chat-date-border": palette.dateBorder,
    "--chat-typing-bg": palette.typingBg,
    "--chat-typing-text": palette.typingText,

    "--chat-composer-bg": palette.composerBg,
    "--chat-composer-border": palette.composerBorder,
    "--chat-composer-focus-border": palette.composerFocusBorder,
    "--chat-composer-shadow": palette.composerShadow,
    "--chat-composer-text": palette.composerText,
    "--chat-composer-placeholder": palette.composerPlaceholder,
    "--chat-composer-icon": palette.composerIcon,
    "--chat-composer-icon-hover": palette.composerIconHoverBg,
    "--chat-composer-icon-active": palette.composerIconActive,
    "--chat-send-bg": palette.sendBg,
    "--chat-send-hover-bg": palette.sendHoverBg,
    "--chat-send-text": palette.sendText,
    "--chat-send-border": palette.sendBorder,

    "--chat-surface-elevated": palette.surfaceElevated,
    "--chat-surface-border": palette.surfaceBorder,
    "--chat-surface-text": palette.surfaceText,
    "--chat-surface-subtext": palette.surfaceSubtext,
    "--chat-divider": palette.divider,
    "--chat-scroll-btn-bg": palette.scrollBtnBg,
    "--chat-scroll-btn-text": palette.scrollBtnText,
    "--chat-scroll-btn-border": palette.scrollBtnBorder,
    "--chat-reaction-bg": palette.reactionBg,
    "--chat-reaction-text": palette.reactionText,
    "--chat-reaction-border": palette.reactionBorder,
    "--chat-reaction-active-bg": palette.reactionActiveBg,
    "--chat-reaction-active-border": palette.reactionActiveBorder,
  } as React.CSSProperties;
}

export function clearChatWallpaperThemeCacheForTests(): void {
  extractedPaletteCache.clear();
  imageColorSampleCache.clear();
}
