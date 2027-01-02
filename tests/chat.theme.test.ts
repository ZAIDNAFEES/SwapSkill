import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzePixelBuffer,
  buildPaletteFromColors,
  clearChatWallpaperThemeCacheForTests,
  computeSyncChatWallpaperPalette,
  contrastRatio,
  extractColorsFromCssSpec,
  paletteToCssVariables,
  parseColorToken,
  type RgbColor,
} from "../src/utils/chatWallpaperTheme";

function compositeOver(fg: RgbColor, fgAlpha: number, bg: RgbColor): RgbColor {
  return {
    r: Math.round(fg.r * fgAlpha + bg.r * (1 - fgAlpha)),
    g: Math.round(fg.g * fgAlpha + bg.g * (1 - fgAlpha)),
    b: Math.round(fg.b * fgAlpha + bg.b * (1 - fgAlpha)),
  };
}

function parseRgbOrHexSolid(colorStr: string, backdrop: RgbColor): RgbColor {
  // Handle gradient strings by parsing the first stop color
  const match = colorStr.match(/rgba?\([^)]+\)|#[0-9a-fA-F]{3,8}/);
  assert.ok(match, `Expected color token inside "${colorStr}"`);
  const parsed = parseColorToken(match[0]);
  assert.ok(parsed, `Expected parseable color token from "${match[0]}"`);
  return compositeOver({ r: parsed.r, g: parsed.g, b: parsed.b }, parsed.a, backdrop);
}

test("extractColorsFromCssSpec accurately extracts dark galaxy, beige, blue, green, pink, and gold hues", () => {
  const darkGalaxy = extractColorsFromCssSpec(
    "#0D0A1A",
    "radial-gradient(circle at 20% 25%, rgba(139, 92, 246, 0.35) 0%, transparent 55%)"
  );
  assert.ok(darkGalaxy.rawLuminance < 0.08, "Dark galaxy wallpaper should have low luminance");

  const warmBeige = extractColorsFromCssSpec(
    "#F3EBDD",
    "radial-gradient(circle at 75% 20%, rgba(196, 154, 108, 0.25) 0%, transparent 50%)"
  );
  assert.ok(warmBeige.rawLuminance > 0.65, "Warm beige wallpaper should have high luminance");

  const oceanBlue = extractColorsFromCssSpec(
    "#0F223D",
    "linear-gradient(135deg, rgba(56, 189, 248, 0.28) 0%, transparent 60%)"
  );
  assert.ok(oceanBlue.accent.b > oceanBlue.accent.r, "Blue wallpaper accent should be blue-dominant");

  const sageGreen = extractColorsFromCssSpec(
    "#DCE8DF",
    "radial-gradient(circle at 40% 60%, rgba(74, 124, 89, 0.32) 0%, transparent 60%)"
  );
  assert.ok(sageGreen.accent.g > sageGreen.accent.r, "Sage green wallpaper accent should be green-dominant");

  const blushPink = extractColorsFromCssSpec(
    "#F7DCE2",
    "radial-gradient(circle at 30% 30%, rgba(219, 112, 147, 0.35) 0%, transparent 55%)"
  );
  assert.ok(blushPink.accent.r > blushPink.accent.g, "Pink wallpaper accent should be warm/rose-dominant");

  const gildedGold = extractColorsFromCssSpec(
    "#1C160C",
    "radial-gradient(circle at 50% 40%, rgba(218, 165, 32, 0.4) 0%, transparent 55%)"
  );
  assert.ok(gildedGold.accent.r > gildedGold.accent.b, "Gold wallpaper accent should be amber/gold-dominant");
});

test("distinct wallpapers generate visually distinct coordinated palettes", () => {
  clearChatWallpaperThemeCacheForTests();
  const bluePalette = computeSyncChatWallpaperPalette(
    {
      id: "ocean_test",
      backgroundColor: "#0E223D",
      patternSvg: "radial-gradient(circle, rgba(59,130,246,0.38) 0%, transparent 60%)",
    },
    0.35,
    false
  );
  const sagePalette = computeSyncChatWallpaperPalette(
    {
      id: "sage_test",
      backgroundColor: "#DDE9DF",
      patternSvg: "radial-gradient(circle, rgba(67,118,84,0.35) 0%, transparent 60%)",
    },
    0.35,
    false
  );
  const rosePalette = computeSyncChatWallpaperPalette(
    {
      id: "rose_test",
      backgroundColor: "#F9E2E7",
      patternSvg: "radial-gradient(circle, rgba(214,96,136,0.36) 0%, transparent 60%)",
    },
    0.35,
    false
  );

  assert.equal(bluePalette.isDark, true);
  assert.equal(sagePalette.isDark, false);
  assert.equal(rosePalette.isDark, false);
  assert.notEqual(bluePalette.accentHex, sagePalette.accentHex);
  assert.notEqual(sagePalette.sentSolidHex, rosePalette.sentSolidHex);
  assert.notEqual(bluePalette.sentSolidHex, bluePalette.recvSolidHex);
  assert.notEqual(sagePalette.sentSolidHex, sagePalette.recvSolidHex);
});

test("WCAG AA readability and distinct sent/received separation hold across varied wallpapers", () => {
  clearChatWallpaperThemeCacheForTests();
  const scenarios = [
    { id: "dark_galaxy", backgroundColor: "#0B0A16", patternSvg: "radial-gradient(circle, #7C3AED 0%, transparent 65%)" },
    { id: "warm_beige", backgroundColor: "#F2E9DB", patternSvg: "radial-gradient(circle, #B68D5E 0%, transparent 65%)" },
    { id: "midnight_teal", backgroundColor: "#092124", patternSvg: "radial-gradient(circle, #14B8A6 0%, transparent 65%)" },
    { id: "pastel_lavender", backgroundColor: "#EBE4F7", patternSvg: "radial-gradient(circle, #9333EA 0%, transparent 65%)" },
    { id: "monochrome_slate", backgroundColor: "#1B1C20", patternSvg: "" },
    { id: "pure_ivory", backgroundColor: "#FAF8F3", patternSvg: "" },
  ];

  for (const preset of scenarios) {
    const palette = computeSyncChatWallpaperPalette(preset, 0.35, false);
    const canvasRef: RgbColor = palette.isDark ? { r: 14, g: 14, b: 18 } : { r: 245, g: 242, b: 236 };

    const sentBgRgb = parseRgbOrHexSolid(palette.sentSolidHex, canvasRef);
    const sentTextRgb = parseRgbOrHexSolid(palette.sentText, sentBgRgb);
    assert.ok(
      contrastRatio(sentTextRgb, sentBgRgb) >= 4.5,
      `${preset.id}: sent text contrast too low (${contrastRatio(sentTextRgb, sentBgRgb).toFixed(2)})`
    );

    const recvBgRgb = parseRgbOrHexSolid(palette.recvBg, canvasRef);
    const recvTextRgb = parseRgbOrHexSolid(palette.recvText, recvBgRgb);
    assert.ok(
      contrastRatio(recvTextRgb, recvBgRgb) >= 4.5,
      `${preset.id}: received text contrast too low (${contrastRatio(recvTextRgb, recvBgRgb).toFixed(2)})`
    );

    const composerBgRgb = parseRgbOrHexSolid(palette.composerBg, canvasRef);
    const composerTextRgb = parseRgbOrHexSolid(palette.composerText, composerBgRgb);
    assert.ok(
      contrastRatio(composerTextRgb, composerBgRgb) >= 4.5,
      `${preset.id}: composer text contrast too low`
    );

    const headerBgRgb = parseRgbOrHexSolid(palette.headerBg, canvasRef);
    const headerTextRgb = parseRgbOrHexSolid(palette.headerText, headerBgRgb);
    assert.ok(
      contrastRatio(headerTextRgb, headerBgRgb) >= 4.5,
      `${preset.id}: header text contrast too low`
    );

    const sendBgRgb = parseRgbOrHexSolid(palette.sendBg, canvasRef);
    const sendTextRgb = parseRgbOrHexSolid(palette.sendText, sendBgRgb);
    assert.ok(
      contrastRatio(sendTextRgb, sendBgRgb) >= 4.5,
      `${preset.id}: send CTA icon contrast too low`
    );

    // Ensure clear separation between sent and received bubbles
    assert.ok(
      contrastRatio(sentBgRgb, recvBgRgb) >= 1.5,
      `${preset.id}: sent and received bubbles must look visually separated`
    );
  }
});

test("heavy dim overlay converts bright image background into dark-mode-adapted palette", () => {
  clearChatWallpaperThemeCacheForTests();
  const brightUndimmed = buildPaletteFromColors({
    key: "img_undimmed",
    dominant: { r: 242, g: 224, b: 230 },
    accent: { r: 210, g: 105, b: 145 },
    dim: 0.1,
    hasDimOverlay: true,
  });
  const heavilyDimmed = buildPaletteFromColors({
    key: "img_dimmed",
    dominant: { r: 242, g: 224, b: 230 },
    accent: { r: 210, g: 105, b: 145 },
    dim: 0.75,
    hasDimOverlay: true,
  });

  assert.equal(brightUndimmed.isDark, false);
  assert.equal(heavilyDimmed.isDark, true);
});

test("analyzePixelBuffer identifies dominant and vibrant accent hues from pixel samples", () => {
  // 4x4 buffer: mostly dark navy (12, 22, 48) + 4 bright gold pixels (224, 178, 72)
  const pixels = new Uint8ClampedArray(16 * 4);
  for (let i = 0; i < 16; i++) {
    const isGold = i >= 12;
    pixels[i * 4] = isGold ? 224 : 12;
    pixels[i * 4 + 1] = isGold ? 178 : 22;
    pixels[i * 4 + 2] = isGold ? 72 : 48;
    pixels[i * 4 + 3] = 255;
  }

  const sample = analyzePixelBuffer(pixels);
  assert.ok(sample.rawLuminance < 0.25, "Mostly navy buffer should have low luminance");
  assert.ok(sample.dominant.b > sample.dominant.r, "Dominant tone should reflect navy background");
});

test("palette cache and CSS variable mapping work reliably including adaptive default", () => {
  clearChatWallpaperThemeCacheForTests();
  const lightDefault = computeSyncChatWallpaperPalette(
    { id: "default", backgroundColor: "transparent" },
    0.35,
    false
  );
  const darkDefault = computeSyncChatWallpaperPalette(
    { id: "default", backgroundColor: "transparent" },
    0.35,
    true
  );

  assert.equal(lightDefault.isDark, false);
  assert.equal(darkDefault.isDark, true);

  const cachedAgain = computeSyncChatWallpaperPalette(
    { id: "default", backgroundColor: "transparent" },
    0.35,
    false
  );
  assert.equal(cachedAgain, lightDefault, "Repeated lookup should hit in-memory cache");

  const cssVars = paletteToCssVariables(lightDefault) as Record<string, string>;
  assert.ok(cssVars["--chat-sent-bg"]);
  assert.ok(cssVars["--chat-recv-bg"]);
  assert.ok(cssVars["--chat-composer-bg"]);
  assert.ok(cssVars["--chat-header-bg"]);
  assert.ok(cssVars["--chat-date-bg"]);
  assert.ok(cssVars["--chat-sent-tick-read"]);
});
