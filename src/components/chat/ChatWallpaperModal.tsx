import React, { useState, useMemo, useRef, useEffect } from "react";
import {
  Check,
  X,
  Image as ImageIcon,
  RotateCcw,
  ChevronRight,
  SlidersHorizontal,
} from "lucide-react";
import { safeLocalStorage } from "../../utils/safeStorage";
import { optimizeImage } from "../../utils/imageCompressor";
import {
  ChatWallpaperThemePalette,
  computeSyncChatWallpaperPalette,
  extractPaletteFromWallpaperImage,
} from "../../utils/chatWallpaperTheme";

import wpSakuraMoonNight from "../../assets/images/wp_sakura_moon_night_1796129004830.jpg";
import wpCoquetteSilkRibbons from "../../assets/images/wp_coquette_silk_ribbons_1796129005298.jpg";
import wpLavenderCloudDream from "../../assets/images/wp_lavender_cloud_dream_1796129006230.jpg";
import wpSageBotanicalPress from "../../assets/images/wp_sage_botanical_press_1796129006223.jpg";
import wpAuraSilkPrism from "../../assets/images/wp_aura_silk_prism_1796129007106.jpg";
import wpCelestialMothVelvet from "../../assets/images/wp_celestial_moth_velvet_1796129008309.jpg";
import wpJadeForestMist from "../../assets/images/wp_jade_forest_mist_1796993592566.jpg";
import wpPeonyBlushVelvet from "../../assets/images/wp_peony_blush_velvet_1796993592961.jpg";
import wpCobaltTidePearl from "../../assets/images/wp_cobalt_tide_pearl_1796993593028.jpg";
import wpTerracottaSunArch from "../../assets/images/wp_terracotta_sun_arch_1796993593175.jpg";
import wpVioletLotusDusk from "../../assets/images/wp_violet_lotus_dusk_1796993592100.jpg";
import wpMatchaLinenDew from "../../assets/images/wp_matcha_linen_dew_1796993594219.jpg";

export interface WallpaperPreset {
  id: string;
  name: string;
  category: "pinterest" | "auras" | "coquette" | "celestial" | "minimal";
  description: string;
  previewBg: string;
  imageUrl?: string;
  patternSvg?: string;
  backgroundColor: string;
  textColor: string;
  backgroundSize?: string;
  backgroundRepeat?: string;
  backgroundPosition?: string;
}

// 56 Original Zero-Copyright Pinterest & Instagram-Style Aesthetic Chat Wallpapers (+ Adaptive Default)
export const WALLPAPER_PRESETS: WallpaperPreset[] = [
  // ============================================================================
  // 0. ADAPTIVE DEFAULT
  // ============================================================================
  {
    id: "default",
    name: "Default",
    category: "minimal",
    description: "Classic adaptive SwapSkill chat canvas",
    previewBg: "bg-[#F4EFE6] dark:bg-[#0D0D10]",
    backgroundColor: "transparent",
    textColor: "text-zinc-200",
  },

  // ============================================================================
  // 1. PINTEREST CURATED ART & ILLUSTRATIONS (16 Wallpapers)
  // ============================================================================
  {
    id: "pin_burgundy_moon",
    name: "Moonlit Velvet",
    category: "pinterest",
    description: "Deep burgundy nebula mist with crescent moon & delicate blossoms",
    previewBg: "bg-[#1A0D12]",
    imageUrl: "/assets/aistudio/WhatsApp_Image_2026-12-01_at_6.07.27_PM_99a952fd.jpeg",
    backgroundColor: "#1A0D12",
    textColor: "text-zinc-100",
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "pin_blush_kisses",
    name: "Blush Kisses",
    category: "pinterest",
    description: "Soft Pinterest watercolor blush & crimson kiss aesthetic",
    previewBg: "bg-[#F7DCE2]",
    imageUrl: "/assets/aistudio/WhatsApp_Image_2026-12-01_at_6.07.28_PM_c1ad7bc6.jpeg",
    backgroundColor: "#F7DCE2",
    textColor: "text-zinc-900",
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "pin_sakura_moon",
    name: "Sakura Moonrise",
    category: "pinterest",
    description: "Dreamy indigo night sky framed by glowing cherry blossoms & stars",
    previewBg: "bg-[#131224]",
    imageUrl: wpSakuraMoonNight,
    backgroundColor: "#131224",
    textColor: "text-zinc-100",
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "pin_coquette_silk",
    name: "Silk & Ribbons",
    category: "pinterest",
    description: "Cream & pastel rose silk draped with delicate satin ribbon bows",
    previewBg: "bg-[#F7E6EA]",
    imageUrl: wpCoquetteSilkRibbons,
    backgroundColor: "#F7E6EA",
    textColor: "text-zinc-900",
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "pin_lavender_clouds",
    name: "Lilac Twilight",
    category: "pinterest",
    description: "Soft pastel lavender & peach clouds beneath a thin crescent moon",
    previewBg: "bg-[#7C6F9E]",
    imageUrl: wpLavenderCloudDream,
    backgroundColor: "#5C517A",
    textColor: "text-zinc-100",
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "pin_sage_botanical",
    name: "Pressed Wildflowers",
    category: "pinterest",
    description: "Moody sage-charcoal backdrop with pressed eucalyptus & daisies",
    previewBg: "bg-[#343B37]",
    imageUrl: wpSageBotanicalPress,
    backgroundColor: "#2C332F",
    textColor: "text-zinc-100",
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "pin_aura_silk",
    name: "Champagne Prism",
    category: "pinterest",
    description: "Iridescent champagne, rose quartz & plum silk waves",
    previewBg: "bg-[#6C465A]",
    imageUrl: wpAuraSilkPrism,
    backgroundColor: "#3D2535",
    textColor: "text-zinc-100",
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "pin_celestial_moths",
    name: "Gilded Butterflies",
    category: "pinterest",
    description: "Espresso plum cosmos with luminous gold celestial butterflies",
    previewBg: "bg-[#160D12]",
    imageUrl: wpCelestialMothVelvet,
    backgroundColor: "#160D12",
    textColor: "text-zinc-100",
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "pin_jade_forest",
    name: "Misty Jade Ferns",
    category: "pinterest",
    description: "Emerald woodland ferns bathed in golden dawn mist",
    previewBg: "bg-[#14261D]",
    imageUrl: wpJadeForestMist,
    backgroundColor: "#14261D",
    textColor: "text-zinc-100",
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "pin_peony_silk",
    name: "Peony Silk",
    category: "pinterest",
    description: "Soft blush peony petals resting on warm ivory silk",
    previewBg: "bg-[#F5E1E4]",
    imageUrl: wpPeonyBlushVelvet,
    backgroundColor: "#F5E1E4",
    textColor: "text-zinc-900",
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "pin_cobalt_tide",
    name: "Sapphire Tide",
    category: "pinterest",
    description: "Deep midnight sapphire ripples kissed by silver moonlight",
    previewBg: "bg-[#0B1C36]",
    imageUrl: wpCobaltTidePearl,
    backgroundColor: "#0B1C36",
    textColor: "text-zinc-100",
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "pin_terracotta_arch",
    name: "Sunlit Terracotta",
    category: "pinterest",
    description: "Warm clay & sandstone plaster bathed in golden hour palm shadows",
    previewBg: "bg-[#C87D55]",
    imageUrl: wpTerracottaSunArch,
    backgroundColor: "#9E5B3A",
    textColor: "text-zinc-100",
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "pin_violet_dusk",
    name: "Amethyst Dusk",
    category: "pinterest",
    description: "Dreamy violet twilight clouds with rose-gold horizon glow",
    previewBg: "bg-[#2C1E3E]",
    imageUrl: wpVioletLotusDusk,
    backgroundColor: "#261936",
    textColor: "text-zinc-100",
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "pin_matcha_linen",
    name: "Matcha Prism",
    category: "pinterest",
    description: "Warm cream linen with soft pistachio sunlight refraction",
    previewBg: "bg-[#EAEFE2]",
    imageUrl: wpMatchaLinenDew,
    backgroundColor: "#E5ECDC",
    textColor: "text-zinc-900",
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "pin_cherry_blossom_cream",
    name: "Sakura Petals",
    category: "pinterest",
    description: "Soft blush sky with drifting pastel sakura blossoms & stardust",
    previewBg: "bg-[#2A1822]",
    backgroundColor: "#21121A",
    textColor: "text-zinc-100",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='160' height='160' viewBox='0 0 160 160' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='%23FBCFE8'%3E%3Cpath d='M36 28c4-5 10-3 10 2-4 5-10 3-10-2z' fill-opacity='0.24'/%3E%3Cpath d='M118 46c5-4 11 0 9 5-5 4-11 0-9-5z' fill-opacity='0.22'/%3E%3Cpath d='M74 96c4-6 11-4 10 2-5 5-11 3-10-2z' fill-opacity='0.20'/%3E%3Cpath d='M132 126c5-5 11-1 9 5-5 4-11 0-9-5z' fill-opacity='0.22'/%3E%3Cpath d='M26 128c5-4 10 0 8 5-5 4-10 0-8-5z' fill-opacity='0.18'/%3E%3Cpath d='M88 26l1.5 4.5 4.5 1.5-4.5 1.5-1.5 4.5-1.5-4.5-4.5-1.5 4.5-1.5z' fill='%23FDE68A' fill-opacity='0.34'/%3E%3Cpath d='M44 74l1.2 3.5 3.5 1.2-3.5 1.2-1.2 3.5-1.2-3.5-3.5-1.2 3.5-1.2z' fill='%23FDE68A' fill-opacity='0.28'/%3E%3Ccircle cx='126' cy='86' r='1.3' fill='%23FDE68A' fill-opacity='0.35'/%3E%3Ccircle cx='62' cy='142' r='1.1' fill='%23FBCFE8' fill-opacity='0.32'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 18% 18%, rgba(244,114,182,0.28), transparent 55%), radial-gradient(circle at 84% 82%, rgba(251,207,232,0.18), transparent 56%), linear-gradient(160deg, #2D1623 0%, #1C0E17 55%, #12090F 100%)`,
    backgroundSize: "160px 160px, cover, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat, no-repeat",
  },
  {
    id: "pin_disco_stardust",
    name: "Silver Stardust",
    category: "pinterest",
    description: "Velvet midnight canvas dusted with delicate shimmering star flares",
    previewBg: "bg-[#12131F]",
    backgroundColor: "#0E0F19",
    textColor: "text-zinc-100",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='180' height='180' viewBox='0 0 180 180' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='%23F8FAFC'%3E%3Cpath d='M36 30l2 9 9 2-9 2-2 9-2-9-9-2 9-2z' fill-opacity='0.34'/%3E%3Cpath d='M138 56l1.5 6.5 6.5 1.5-6.5 1.5-1.5 6.5-1.5-6.5-6.5-1.5 6.5-1.5z' fill-opacity='0.28'/%3E%3Cpath d='M86 122l2 8 8 2-8 2-2 8-2-8-8-2 8-2z' fill-opacity='0.30'/%3E%3Cpath d='M28 144l1.2 4.5 4.5 1.2-4.5 1.2-1.2 4.5-1.2-4.5-4.5-1.2 4.5-1.2z' fill-opacity='0.24'/%3E%3Cpath d='M148 148l1.2 4.5 4.5 1.2-4.5 1.2-1.2 4.5-1.2-4.5-4.5-1.2 4.5-1.2z' fill-opacity='0.22'/%3E%3Ccircle cx='92' cy='42' r='1.3' fill-opacity='0.35'/%3E%3Ccircle cx='54' cy='86' r='1' fill-opacity='0.26'/%3E%3Ccircle cx='120' cy='100' r='1.2' fill-opacity='0.30'/%3E%3Ccircle cx='16' cy='72' r='1' fill-opacity='0.24'/%3E%3Ccircle cx='164' cy='22' r='1.2' fill-opacity='0.28'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 22% 20%, rgba(129,140,248,0.22), transparent 55%), radial-gradient(circle at 80% 78%, rgba(196,181,253,0.18), transparent 56%), linear-gradient(155deg, #171829 0%, #0F101B 58%, #090A12 100%)`,
    backgroundSize: "180px 180px, cover, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat, no-repeat",
  },

  // ============================================================================
  // 2. INSTAGRAM-STYLE GLOWING AURAS (13 Wallpapers)
  // ============================================================================
  {
    id: "aura_ig_love",
    name: "Rose Aura",
    category: "auras",
    description: "Instagram-inspired warm pink, coral rose & plum gradient halo",
    previewBg: "bg-[#2C1124]",
    backgroundColor: "#1E0B18",
    textColor: "text-zinc-100",
    patternSvg: `radial-gradient(circle at 16% 18%, rgba(244,63,94,0.42), transparent 52%), radial-gradient(circle at 86% 28%, rgba(236,72,153,0.34), transparent 50%), radial-gradient(circle at 42% 88%, rgba(168,85,247,0.30), transparent 56%), linear-gradient(160deg, #2D1125 0%, #1A0B17 58%, #0F070E 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "aura_ig_berry",
    name: "Berry Velvet",
    category: "auras",
    description: "Rich blackberry, orchid violet & soft magenta twilight aura",
    previewBg: "bg-[#220F2B]",
    backgroundColor: "#160A1D",
    textColor: "text-zinc-100",
    patternSvg: `radial-gradient(circle at 20% 22%, rgba(217,70,239,0.36), transparent 54%), radial-gradient(circle at 84% 78%, rgba(124,58,237,0.38), transparent 56%), radial-gradient(circle at 18% 85%, rgba(244,114,182,0.20), transparent 48%), linear-gradient(155deg, #251030 0%, #160A1E 56%, #0D0712 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "aura_ig_chill",
    name: "Chill Lavender",
    category: "auras",
    description: "Soothing pastel lilac, periwinkle & twilight blue haze",
    previewBg: "bg-[#1C1A33]",
    backgroundColor: "#131124",
    textColor: "text-zinc-100",
    patternSvg: `radial-gradient(circle at 22% 20%, rgba(196,181,253,0.36), transparent 54%), radial-gradient(circle at 82% 76%, rgba(99,102,241,0.30), transparent 56%), radial-gradient(circle at 75% 20%, rgba(244,180,212,0.18), transparent 48%), linear-gradient(155deg, #23203E 0%, #151329 56%, #0C0B18 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "aura_ig_citrus",
    name: "Golden Hour",
    category: "auras",
    description: "Sun-kissed honey amber, tangerine & warm espresso glow",
    previewBg: "bg-[#2B1710]",
    backgroundColor: "#1C0F0B",
    textColor: "text-zinc-100",
    patternSvg: `radial-gradient(circle at 78% 18%, rgba(251,146,60,0.40), transparent 52%), radial-gradient(circle at 18% 76%, rgba(245,158,11,0.28), transparent 54%), radial-gradient(circle at 50% 45%, rgba(244,63,94,0.16), transparent 58%), linear-gradient(160deg, #2F1911 0%, #1C100C 56%, #110A08 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "aura_ig_matcha",
    name: "Iced Matcha",
    category: "auras",
    description: "Calming pistachio sage, soft cream & forest emerald aura",
    previewBg: "bg-[#13221A]",
    backgroundColor: "#0D1712",
    textColor: "text-zinc-100",
    patternSvg: `radial-gradient(circle at 22% 18%, rgba(134,239,172,0.26), transparent 54%), radial-gradient(circle at 82% 82%, rgba(16,185,129,0.22), transparent 56%), radial-gradient(circle at 76% 24%, rgba(253,230,138,0.12), transparent 45%), linear-gradient(160deg, #172A20 0%, #0F1C15 56%, #09110D 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "aura_ig_ocean",
    name: "Deep Lagoon",
    category: "auras",
    description: "Luminous seafoam aqua fading into midnight sapphire waters",
    previewBg: "bg-[#0B1E26]",
    backgroundColor: "#08141A",
    textColor: "text-zinc-100",
    patternSvg: `radial-gradient(circle at 80% 18%, rgba(45,212,191,0.32), transparent 52%), radial-gradient(circle at 20% 82%, rgba(59,130,246,0.30), transparent 56%), radial-gradient(circle at 18% 24%, rgba(56,189,248,0.18), transparent 46%), linear-gradient(155deg, #0D242E 0%, #091720 56%, #060E14 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "aura_ig_cotton_candy",
    name: "Cotton Candy",
    category: "auras",
    description: "Dreamy pastel rosewater & powder sky blue gradient",
    previewBg: "bg-[#E9DFF0]",
    backgroundColor: "#E8DEEE",
    textColor: "text-zinc-900",
    patternSvg: `radial-gradient(circle at 18% 20%, rgba(249,168,212,0.65), transparent 56%), radial-gradient(circle at 84% 24%, rgba(147,197,253,0.62), transparent 55%), radial-gradient(circle at 52% 84%, rgba(253,230,138,0.35), transparent 58%), linear-gradient(155deg, #F8E8F2 0%, #EBE3F5 52%, #E2EDF9 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "aura_ig_sunset_peach",
    name: "Peach Fizz",
    category: "auras",
    description: "Soft pastel nectarine, warm vanilla & rose blush blend",
    previewBg: "bg-[#F5E1D8]",
    backgroundColor: "#F2DDD4",
    textColor: "text-zinc-900",
    patternSvg: `radial-gradient(circle at 20% 18%, rgba(253,186,116,0.60), transparent 56%), radial-gradient(circle at 82% 80%, rgba(244,114,182,0.36), transparent 58%), radial-gradient(circle at 80% 20%, rgba(254,240,138,0.42), transparent 48%), linear-gradient(155deg, #FDF2EB 0%, #F7DFD6 55%, #F2D2CF 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "aura_ig_lofi",
    name: "Lo-Fi Haze",
    category: "auras",
    description: "Warm sunset plum, dusty neon indigo & late-night vibes",
    previewBg: "bg-[#1A1426]",
    backgroundColor: "#120E1B",
    textColor: "text-zinc-100",
    patternSvg: `radial-gradient(circle at 24% 20%, rgba(232,121,249,0.28), transparent 52%), radial-gradient(circle at 80% 76%, rgba(56,189,248,0.26), transparent 54%), radial-gradient(circle at 18% 82%, rgba(251,146,60,0.20), transparent 50%), linear-gradient(160deg, #1E162E 0%, #130E20 56%, #0B0914 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "aura_ig_crimson",
    name: "Velvet Cherry",
    category: "auras",
    description: "Deep cherry wine & warm champagne ember glow",
    previewBg: "bg-[#260D14]",
    backgroundColor: "#1A090E",
    textColor: "text-zinc-100",
    patternSvg: `radial-gradient(circle at 22% 20%, rgba(225,29,72,0.38), transparent 54%), radial-gradient(circle at 82% 80%, rgba(201,169,110,0.22), transparent 54%), linear-gradient(160deg, #2C0F18 0%, #1B090F 56%, #0F0508 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "aura_ig_prism",
    name: "Opal Shimmer",
    category: "auras",
    description: "Soft pastel mint, blush rose & pearl iridescent glow",
    previewBg: "bg-[#EAEBE8]",
    backgroundColor: "#E8EAE6",
    textColor: "text-zinc-900",
    patternSvg: `radial-gradient(circle at 18% 22%, rgba(167,243,208,0.58), transparent 54%), radial-gradient(circle at 84% 28%, rgba(251,207,232,0.58), transparent 54%), radial-gradient(circle at 46% 85%, rgba(199,210,254,0.58), transparent 56%), linear-gradient(155deg, #F5F7F4 0%, #ECEFF4 55%, #F4ECEF 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "aura_ig_emerald",
    name: "Emerald Silk",
    category: "auras",
    description: "Deep jewel jade & glowing mint morning light",
    previewBg: "bg-[#0B1F1B]",
    backgroundColor: "#081613",
    textColor: "text-zinc-100",
    patternSvg: `radial-gradient(circle at 20% 20%, rgba(52,211,153,0.30), transparent 52%), radial-gradient(circle at 82% 82%, rgba(20,184,166,0.24), transparent 56%), linear-gradient(160deg, #0E2923 0%, #091A16 56%, #05100D 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "aura_ig_midnight_gold",
    name: "Champagne Noir",
    category: "auras",
    description: "Rich matte black illuminated by warm champagne aura",
    previewBg: "bg-[#14120E]",
    backgroundColor: "#0D0C0A",
    textColor: "text-zinc-100",
    patternSvg: `radial-gradient(circle at 24% 20%, rgba(212,175,55,0.26), transparent 52%), radial-gradient(circle at 82% 80%, rgba(201,169,110,0.18), transparent 56%), linear-gradient(160deg, #191611 0%, #100E0B 56%, #090807 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },

  // ============================================================================
  // 3. COQUETTE, CUTE & SOFT ROMANTIC AESTHETICS (10 Wallpapers)
  // ============================================================================
  {
    id: "coq_cream_bows",
    name: "Balletcore Bows",
    category: "coquette",
    description: "Warm cream linen adorned with dainty blush satin bows & pearls",
    previewBg: "bg-[#F9EFF2]",
    backgroundColor: "#F9EFF2",
    textColor: "text-zinc-900",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='140' height='140' viewBox='0 0 140 140' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%23D47A92' stroke-width='1.35' stroke-opacity='0.34' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M42 36c-7-6-16-4-16 3s9 9 16 3zm0 0c7-6 16-4 16 3s-9 9-16 3z' fill='%23F472B6' fill-opacity='0.14'/%3E%3Cpath d='M42 41l-6 14M42 41l6 14'/%3E%3Cpath d='M104 96c-6-5-14-3-14 3s8 8 14 3zm0 0c6-5 14-3 14 3s-8 8-14 3z' fill='%23F472B6' fill-opacity='0.14'/%3E%3Cpath d='M104 101l-5 12M104 101l5 12'/%3E%3Ccircle cx='104' cy='38' r='2.2' fill='%23E19CB0' fill-opacity='0.28' stroke='none'/%3E%3Ccircle cx='34' cy='104' r='2' fill='%23E19CB0' fill-opacity='0.28' stroke='none'/%3E%3Cpath d='M74 68l1.2 3.5 3.5 1.2-3.5 1.2-1.2 3.5-1.2-3.5-3.5-1.2 3.5-1.2z' fill='%23D4AF37' fill-opacity='0.35' stroke='none'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 20% 18%, rgba(251,207,232,0.52), transparent 55%), linear-gradient(155deg, #FDF6F8 0%, #F8EAEF 100%)`,
    backgroundSize: "140px 140px, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat",
  },
  {
    id: "coq_velvet_hearts",
    name: "Velvet Hearts",
    category: "coquette",
    description: "Moody plum-rose canvas with delicate hand-drawn blush hearts",
    previewBg: "bg-[#24111B]",
    backgroundColor: "#1B0D14",
    textColor: "text-zinc-100",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='130' height='130' viewBox='0 0 130 130' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%23F9A8D4' stroke-width='1.15' stroke-opacity='0.26' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M36 30c-3-4-9-3-10 2-1 6 10 12 10 12s11-6 10-12c-1-5-7-6-10-2z' fill='%23F472B6' fill-opacity='0.09'/%3E%3Cpath d='M98 84c-2.5-3.5-7.5-2.5-8.5 1.8-.8 5 8.5 10 8.5 10s9.3-5 8.5-10c-1-4.3-6-5.3-8.5-1.8z'/%3E%3Cpath d='M94 32l1.2 3.5 3.5 1.2-3.5 1.2-1.2 3.5-1.2-3.5-3.5-1.2 3.5-1.2z' fill='%23FDE68A' fill-opacity='0.34' stroke='none'/%3E%3Ccircle cx='34' cy='96' r='1.4' fill='%23F9A8D4' fill-opacity='0.30' stroke='none'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 22% 20%, rgba(219,39,119,0.28), transparent 54%), linear-gradient(155deg, #27121D 0%, #190B13 100%)`,
    backgroundSize: "130px 130px, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat",
  },
  {
    id: "coq_cherry_milk",
    name: "Cherry Cream",
    category: "coquette",
    description: "Soft vanilla cream with dainty cherry pairs & tiny sparkles",
    previewBg: "bg-[#F9F2EC]",
    backgroundColor: "#F9F2EC",
    textColor: "text-zinc-900",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='140' height='140' viewBox='0 0 140 140' xmlns='http://www.w3.org/2000/svg'%3E%3Cg stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M36 44c2-11 9-17 15-20M50 46c-1-10-1-16 1-22' fill='none' stroke='%236B8E6E' stroke-width='1.2' stroke-opacity='0.45'/%3E%3Ccircle cx='35' cy='48' r='5.5' fill='%23E11D48' fill-opacity='0.28'/%3E%3Ccircle cx='50' cy='50' r='5.5' fill='%23E11D48' fill-opacity='0.24'/%3E%3Cpath d='M98 106c2-10 8-15 14-18M110 108c-1-9-1-14 1-20' fill='none' stroke='%236B8E6E' stroke-width='1.2' stroke-opacity='0.45'/%3E%3Ccircle cx='97' cy='110' r='5' fill='%23E11D48' fill-opacity='0.26'/%3E%3Ccircle cx='111' cy='112' r='5' fill='%23E11D48' fill-opacity='0.22'/%3E%3Cpath d='M104 34l1.2 3.5 3.5 1.2-3.5 1.2-1.2 3.5-1.2-3.5-3.5-1.2 3.5-1.2z' fill='%23D4AF37' fill-opacity='0.34'/%3E%3Ccircle cx='38' cy='106' r='1.5' fill='%23F43F5E' fill-opacity='0.25'/%3E%3C/g%3E%3C/svg%3E"), linear-gradient(160deg, #FCF7F2 0%, #F5EBE4 100%)`,
    backgroundSize: "140px 140px, cover",
    backgroundRepeat: "repeat, no-repeat",
  },
  {
    id: "coq_pink_sparkles",
    name: "Fairy Sparkles",
    category: "coquette",
    description: "Dreamy rosewater pastel wash sprinkled with dainty fairy stars",
    previewBg: "bg-[#F5E4EB]",
    backgroundColor: "#F5E4EB",
    textColor: "text-zinc-900",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='150' height='150' viewBox='0 0 150 150' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='%23FFFFFF'%3E%3Cpath d='M36 32l1.8 6.5 6.5 1.8-6.5 1.8-1.8 6.5-1.8-6.5-6.5-1.8 6.5-1.8z' fill-opacity='0.65'/%3E%3Cpath d='M110 88l1.6 5.5 5.5 1.6-5.5 1.6-1.6 5.5-1.6-5.5-5.5-1.6 5.5-1.6z' fill-opacity='0.60'/%3E%3Cpath d='M102 36l1 3.5 3.5 1-3.5 1-1 3.5-1-3.5-3.5-1 3.5-1z' fill='%23C9A96E' fill-opacity='0.45'/%3E%3Cpath d='M42 114l1 3.5 3.5 1-3.5 1-1 3.5-1-3.5-3.5-1 3.5-1z' fill='%23C9A96E' fill-opacity='0.40'/%3E%3Ccircle cx='72' cy='68' r='1.5' fill-opacity='0.55'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 20% 20%, rgba(251,207,232,0.70), transparent 56%), radial-gradient(circle at 82% 82%, rgba(253,230,138,0.34), transparent 56%), linear-gradient(155deg, #FCEEF4 0%, #F4DFEA 100%)`,
    backgroundSize: "150px 150px, cover, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat, no-repeat",
  },
  {
    id: "coq_pearl_check",
    name: "Blush Gingham",
    category: "coquette",
    description: "Classic Pinterest pastel pink & warm ivory picnic weave",
    previewBg: "bg-[#F9E8EE]",
    backgroundColor: "#FAF0F3",
    textColor: "text-zinc-900",
    patternSvg: `repeating-linear-gradient(90deg, rgba(244,114,182,0.14) 0px, rgba(244,114,182,0.14) 22px, transparent 22px, transparent 44px), repeating-linear-gradient(0deg, rgba(244,114,182,0.14) 0px, rgba(244,114,182,0.14) 22px, transparent 22px, transparent 44px), linear-gradient(180deg, #FDF7F9 0%, #F8E8EE 100%)`,
    backgroundSize: "44px 44px, 44px 44px, cover",
    backgroundRepeat: "repeat, repeat, no-repeat",
  },
  {
    id: "coq_rose_petals",
    name: "Rosewater Silk",
    category: "coquette",
    description: "Soft blushing rose silk folds with warm champagne glow",
    previewBg: "bg-[#4A2533]",
    backgroundColor: "#3A1C28",
    textColor: "text-zinc-100",
    patternSvg: `radial-gradient(ellipse at 25% 22%, rgba(251,207,232,0.34), transparent 52%), radial-gradient(ellipse at 78% 76%, rgba(244,114,182,0.28), transparent 54%), radial-gradient(ellipse at 50% 50%, rgba(253,230,138,0.12), transparent 60%), linear-gradient(150deg, #4E2736 0%, #371B27 56%, #241019 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "coq_angel_clouds",
    name: "Cloud Nine",
    category: "coquette",
    description: "Soft pastel daydream clouds over blush & sky horizon",
    previewBg: "bg-[#E7E9F4]",
    backgroundColor: "#E7E9F4",
    textColor: "text-zinc-900",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='180' height='140' viewBox='0 0 180 140' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='%23FFFFFF' fill-opacity='0.52'%3E%3Cpath d='M26 54c0-7 6-12 13-11 3-6 11-8 17-3 5-2 12 2 12 9 5 1 8 6 6 11H24c-4-2-2-6 2-6z'/%3E%3Cpath d='M104 108c0-6 5-10 11-9 3-5 9-7 15-3 4-1 10 2 10 8 4 1 7 5 5 9h-43c-3-1-1-5 2-5z' fill-opacity='0.44'/%3E%3Cpath d='M132 32l1 3.5 3.5 1-3.5 1-1 3.5-1-3.5-3.5-1 3.5-1z' fill='%23D4AF37' fill-opacity='0.35'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 20% 20%, rgba(191,219,254,0.65), transparent 56%), radial-gradient(circle at 84% 78%, rgba(251,207,232,0.58), transparent 56%), linear-gradient(160deg, #EEF2FC 0%, #F7EAEF 100%)`,
    backgroundSize: "180px 140px, cover, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat, no-repeat",
  },
  {
    id: "coq_butterflies_cream",
    name: "Pastel Butterflies",
    category: "coquette",
    description: "Soft ivory paper with delicate line-art pastel butterflies",
    previewBg: "bg-[#F6F0E8]",
    backgroundColor: "#F6F0E8",
    textColor: "text-zinc-900",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='150' height='150' viewBox='0 0 150 150' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='%23C9A96E' fill-opacity='0.14' stroke='%239A7B56' stroke-width='1.05' stroke-opacity='0.30' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M42 42c-8-10-18-6-15 3 2 6 10 6 15 3zm0 0c8-10 18-6 15 3-2 6-10 6-15 3zm0 4c-5 2-9 9-4 12 4 3 6-4 4-12zm0 0c5 2 9 9 4 12-4 3-6-4-4-12z'/%3E%3Cpath d='M108 98c-7-9-16-5-13 3 2 5 9 5 13 2zm0 0c7-9 16-5 13 3-2 5-9 5-13 2zm0 3c-4 2-8 8-3 11 3 2 5-4 3-11zm0 0c4 2 8 8 3 11-3 2-5-4-3-11z'/%3E%3Ccircle cx='110' cy='38' r='1.3' stroke='none' fill-opacity='0.35'/%3E%3Ccircle cx='38' cy='112' r='1.3' stroke='none' fill-opacity='0.35'/%3E%3C/g%3E%3C/svg%3E"), linear-gradient(160deg, #FAF5EE 0%, #EFE6D9 100%)`,
    backgroundSize: "150px 150px, cover",
    backgroundRepeat: "repeat, no-repeat",
  },
  {
    id: "coq_strawberry_bloom",
    name: "Strawberry Milk",
    category: "coquette",
    description: "Creamy strawberry milkshake gradient with dainty star dots",
    previewBg: "bg-[#F8DCE4]",
    backgroundColor: "#F8DCE4",
    textColor: "text-zinc-900",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='120' height='120' viewBox='0 0 120 120' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='%23FFFFFF' fill-opacity='0.58'%3E%3Ccircle cx='28' cy='32' r='2'/%3E%3Ccircle cx='88' cy='76' r='2'/%3E%3Cpath d='M86 24l1.2 3.5 3.5 1.2-3.5 1.2-1.2 3.5-1.2-3.5-3.5-1.2 3.5-1.2z'/%3E%3Cpath d='M32 88l1 3 3 1-3 1-1 3-1-3-3-1 3-1z'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 22% 20%, rgba(251,182,206,0.68), transparent 56%), radial-gradient(circle at 80% 80%, rgba(254,205,211,0.72), transparent 58%), linear-gradient(155deg, #FDE8EE 0%, #F7D3DE 100%)`,
    backgroundSize: "120px 120px, cover, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat, no-repeat",
  },
  {
    id: "coq_plum_romance",
    name: "Noir Coquette",
    category: "coquette",
    description: "Dark espresso plum velvet with fine rose-gold bows & stars",
    previewBg: "bg-[#1A0E14]",
    backgroundColor: "#140B10",
    textColor: "text-zinc-100",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='140' height='140' viewBox='0 0 140 140' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%23E8B4B8' stroke-width='1.15' stroke-opacity='0.24' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M42 36c-6-5-14-3-14 3s8 8 14 3zm0 0c6-5 14-3 14 3s-8 8-14 3z' fill='%23E8B4B8' fill-opacity='0.08'/%3E%3Cpath d='M42 41l-5 12M42 41l5 12'/%3E%3Cpath d='M104 96c-6-5-13-3-13 3s7 7 13 2zm0 0c6-5 13-3 13 3s-7 7-13 2z' fill='%23E8B4B8' fill-opacity='0.08'/%3E%3Cpath d='M104 100l-4 11M104 100l4 11'/%3E%3Cpath d='M106 34l1.2 3.5 3.5 1.2-3.5 1.2-1.2 3.5-1.2-3.5-3.5-1.2 3.5-1.2z' fill='%23FDE68A' fill-opacity='0.34' stroke='none'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 22% 20%, rgba(190,24,93,0.24), transparent 54%), linear-gradient(155deg, #211019 0%, #140A10 100%)`,
    backgroundSize: "140px 140px, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat",
  },

  // ============================================================================
  // 4. CELESTIAL, MOON & NIGHT SKY AESTHETICS (9 Wallpapers)
  // ============================================================================
  {
    id: "cel_moon_phases",
    name: "Lunar Phases",
    category: "celestial",
    description: "Deep midnight sky with champagne gold crescent moons & stars",
    previewBg: "bg-[#0D101D]",
    backgroundColor: "#090B15",
    textColor: "text-zinc-100",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='150' height='150' viewBox='0 0 150 150' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%23E5C483' stroke-width='1.05' stroke-opacity='0.26'%3E%3Cpath d='M38 28a10 10 0 1 0 11 13 8 8 0 0 1-11-13z' fill='%23E5C483' fill-opacity='0.10'/%3E%3Ccircle cx='106' cy='42' r='7'/%3E%3Cpath d='M106 35a7 7 0 0 1 0 14z' fill='%23E5C483' fill-opacity='0.14' stroke='none'/%3E%3Cpath d='M98 106a9 9 0 1 1-10-12 7 7 0 0 0 10 12z' fill='%23E5C483' fill-opacity='0.10'/%3E%3Cpath d='M38 108l1.4 4.2 4.2 1.4-4.2 1.4-1.4 4.2-1.4-4.2-4.2-1.4 4.2-1.4z' fill='%23FDE68A' fill-opacity='0.38' stroke='none'/%3E%3Ccircle cx='74' cy='74' r='1.3' fill='%23FDE68A' fill-opacity='0.34' stroke='none'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 22% 20%, rgba(99,102,241,0.22), transparent 56%), linear-gradient(160deg, #12172B 0%, #090C16 100%)`,
    backgroundSize: "150px 150px, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat",
  },
  {
    id: "cel_starry_velvet",
    name: "Starry Espresso",
    category: "celestial",
    description: "Warm obsidian-espresso night speckled with fine gold constellations",
    previewBg: "bg-[#120F0E]",
    backgroundColor: "#0D0B0A",
    textColor: "text-zinc-100",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='140' height='140' viewBox='0 0 140 140' xmlns='http://www.w3.org/2000/svg'%3E%3Cg stroke='%23D4AF37' stroke-opacity='0.16' stroke-width='0.7'%3E%3Cpath d='M26 32L58 52L96 28M58 52L76 98L116 82' fill='none'/%3E%3Ccircle cx='26' cy='32' r='1.8' fill='%23FDE68A' fill-opacity='0.42' stroke='none'/%3E%3Ccircle cx='58' cy='52' r='2.1' fill='%23FDE68A' fill-opacity='0.45' stroke='none'/%3E%3Ccircle cx='96' cy='28' r='1.5' fill='%23FDE68A' fill-opacity='0.36' stroke='none'/%3E%3Ccircle cx='76' cy='98' r='1.8' fill='%23FDE68A' fill-opacity='0.40' stroke='none'/%3E%3Ccircle cx='116' cy='82' r='1.4' fill='%23FDE68A' fill-opacity='0.36' stroke='none'/%3E%3Cpath d='M30 108l1.2 3.8 3.8 1.2-3.8 1.2-1.2 3.8-1.2-3.8-3.8-1.2 3.8-1.2z' fill='%23FDE68A' fill-opacity='0.35' stroke='none'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 50% 35%, rgba(201,169,110,0.16), transparent 60%), linear-gradient(160deg, #171311 0%, #0B0908 100%)`,
    backgroundSize: "140px 140px, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat",
  },
  {
    id: "cel_northern_lights",
    name: "Polar Aurora",
    category: "celestial",
    description: "Arctic midnight sky glowing with emerald & violet aurora ribbons",
    previewBg: "bg-[#09161B]",
    backgroundColor: "#061014",
    textColor: "text-zinc-100",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='160' height='160' viewBox='0 0 160 160' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='%23E2E8F0'%3E%3Ccircle cx='28' cy='34' r='1.1' fill-opacity='0.38'/%3E%3Ccircle cx='112' cy='26' r='1.3' fill-opacity='0.42'/%3E%3Ccircle cx='66' cy='94' r='1' fill-opacity='0.32'/%3E%3Ccircle cx='138' cy='118' r='1.2' fill-opacity='0.38'/%3E%3Cpath d='M92 56l1.2 3.5 3.5 1.2-3.5 1.2-1.2 3.5-1.2-3.5-3.5-1.2 3.5-1.2z' fill-opacity='0.40'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(ellipse at 25% 18%, rgba(52,211,153,0.34), transparent 52%), radial-gradient(ellipse at 78% 58%, rgba(56,189,248,0.24), transparent 54%), radial-gradient(ellipse at 20% 84%, rgba(167,139,250,0.22), transparent 52%), linear-gradient(165deg, #0D2028 0%, #08131A 56%, #050B10 100%)`,
    backgroundSize: "160px 160px, cover, cover, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat, no-repeat, no-repeat",
  },
  {
    id: "cel_violet_nebula",
    name: "Cosmic Plum",
    category: "celestial",
    description: "Swirling amethyst & deep indigo stardust nebula haze",
    previewBg: "bg-[#150E24]",
    backgroundColor: "#0E091A",
    textColor: "text-zinc-100",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='150' height='150' viewBox='0 0 150 150' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='%23F3E8FF'%3E%3Cpath d='M40 34l1.4 4.5 4.5 1.4-4.5 1.4-1.4 4.5-1.4-4.5-4.5-1.4 4.5-1.4z' fill-opacity='0.36'/%3E%3Cpath d='M110 98l1.2 3.8 3.8 1.2-3.8 1.2-1.2 3.8-1.2-3.8-3.8-1.2 3.8-1.2z' fill-opacity='0.32'/%3E%3Ccircle cx='106' cy='38' r='1.3' fill-opacity='0.38'/%3E%3Ccircle cx='34' cy='106' r='1.1' fill-opacity='0.32'/%3E%3Ccircle cx='78' cy='72' r='1' fill-opacity='0.26'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 24% 24%, rgba(168,85,247,0.34), transparent 54%), radial-gradient(circle at 80% 78%, rgba(236,72,153,0.22), transparent 56%), linear-gradient(155deg, #1B1030 0%, #100A1F 56%, #080512 100%)`,
    backgroundSize: "150px 150px, cover, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat, no-repeat",
  },
  {
    id: "cel_golden_eclipse",
    name: "Solar Eclipse",
    category: "celestial",
    description: "Minimalist warm golden eclipse halo floating in dark velvet",
    previewBg: "bg-[#110F10]",
    backgroundColor: "#0B0A0B",
    textColor: "text-zinc-100",
    patternSvg: `radial-gradient(circle at 50% 42%, rgba(11,10,11,0.98) 16%, rgba(229,196,131,0.36) 17.5%, rgba(201,169,110,0.16) 24%, transparent 52%), radial-gradient(circle at 50% 42%, rgba(251,191,36,0.14), transparent 62%), linear-gradient(180deg, #141215 0%, #09080A 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "cel_ocean_starlight",
    name: "Moonlit Tide",
    category: "celestial",
    description: "Deep midnight ocean shimmer beneath cool silver stars",
    previewBg: "bg-[#091322]",
    backgroundColor: "#060E1A",
    textColor: "text-zinc-100",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='160' height='160' viewBox='0 0 160 160' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='%23BAE6FD'%3E%3Cpath d='M36 30l1.4 4.5 4.5 1.4-4.5 1.4-1.4 4.5-1.4-4.5-4.5-1.4 4.5-1.4z' fill-opacity='0.34'/%3E%3Ccircle cx='120' cy='46' r='1.3' fill-opacity='0.36'/%3E%3Ccircle cx='66' cy='112' r='1.1' fill-opacity='0.28'/%3E%3Cpath d='M118 118l1 3.5 3.5 1-3.5 1-1 3.5-1-3.5-3.5-1 3.5-1z' fill-opacity='0.28'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 72% 22%, rgba(125,211,252,0.24), transparent 52%), radial-gradient(circle at 22% 82%, rgba(37,99,235,0.28), transparent 56%), linear-gradient(160deg, #0D1B30 0%, #081220 56%, #050B14 100%)`,
    backgroundSize: "160px 160px, cover, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat, no-repeat",
  },
  {
    id: "cel_rose_constellation",
    name: "Rose Gold Sky",
    category: "celestial",
    description: "Dusky mauve twilight laced with rose-gold orbital lines & stars",
    previewBg: "bg-[#1D1219]",
    backgroundColor: "#150D12",
    textColor: "text-zinc-100",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='180' height='180' viewBox='0 0 180 180' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%23F3C4C8' stroke-opacity='0.18' stroke-width='0.8'%3E%3Cpath d='M0 60 Q90 10 180 60'/%3E%3Cpath d='M20 180 Q110 90 180 20'/%3E%3Cpath d='M48 36l1.4 4.2 4.2 1.4-4.2 1.4-1.4 4.2-1.4-4.2-4.2-1.4 4.2-1.4z' fill='%23FCE7F3' fill-opacity='0.36' stroke='none'/%3E%3Cpath d='M132 108l1.2 3.8 3.8 1.2-3.8 1.2-1.2 3.8-1.2-3.8-3.8-1.2 3.8-1.2z' fill='%23FDE68A' fill-opacity='0.34' stroke='none'/%3E%3Ccircle cx='120' cy='46' r='2' fill='%23F3C4C8' fill-opacity='0.34' stroke='none'/%3E%3Ccircle cx='62' cy='128' r='1.6' fill='%23F3C4C8' fill-opacity='0.30' stroke='none'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 22% 18%, rgba(244,114,182,0.24), transparent 54%), linear-gradient(155deg, #24151E 0%, #150C12 100%)`,
    backgroundSize: "180px 180px, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat",
  },
  {
    id: "cel_angel_number",
    name: "Astral Halo",
    category: "celestial",
    description: "Twilight slate with delicate concentric celestial rings & dust",
    previewBg: "bg-[#121521]",
    backgroundColor: "#0E1019",
    textColor: "text-zinc-100",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='180' height='180' viewBox='0 0 180 180' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%23E2E8F0' stroke-opacity='0.11' stroke-width='0.8'%3E%3Ccircle cx='90' cy='90' r='54' stroke-dasharray='4 6'/%3E%3Ccircle cx='90' cy='90' r='34'/%3E%3Cpath d='M90 28l1.4 4.2 4.2 1.4-4.2 1.4-1.4 4.2-1.4-4.2-4.2-1.4 4.2-1.4z' fill='%23E2E8F0' fill-opacity='0.32' stroke='none'/%3E%3Cpath d='M36 136l1.2 3.5 3.5 1.2-3.5 1.2-1.2 3.5-1.2-3.5-3.5-1.2 3.5-1.2z' fill='%23FDE68A' fill-opacity='0.28' stroke='none'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 50% 35%, rgba(148,163,184,0.16), transparent 60%), linear-gradient(160deg, #161A29 0%, #0C0E17 100%)`,
    backgroundSize: "180px 180px, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat",
  },
  {
    id: "cel_midnight_butterflies",
    name: "Starlight Moths",
    category: "celestial",
    description: "Deep indigo dusk with glowing silver silhouettes & stardust",
    previewBg: "bg-[#0D111E]",
    backgroundColor: "#0A0D18",
    textColor: "text-zinc-100",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='160' height='160' viewBox='0 0 160 160' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='%23E0E7FF' fill-opacity='0.10' stroke='%23C7D2FE' stroke-width='1' stroke-opacity='0.26' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M44 44c-8-10-18-6-15 3 2 6 10 6 15 3zm0 0c8-10 18-6 15 3-2 6-10 6-15 3zm0 4c-5 2-9 9-4 12 4 3 6-4 4-12zm0 0c5 2 9 9 4 12-4 3-6-4-4-12z'/%3E%3Cpath d='M116 104c-7-9-16-5-13 3 2 5 9 5 13 2zm0 0c7-9 16-5 13 3-2 5-9 5-13 2zm0 3c-4 2-8 8-3 11 3 2 5-4 3-11zm0 0c4 2 8 8 3 11-3 2-5-4-3-11z'/%3E%3Cpath d='M118 36l1.3 4 4 1.3-4 1.3-1.3 4-1.3-4-4-1.3 4-1.3z' fill='%23FDE68A' fill-opacity='0.36' stroke='none'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 22% 20%, rgba(129,140,248,0.22), transparent 54%), linear-gradient(155deg, #13192E 0%, #090C16 100%)`,
    backgroundSize: "160px 160px, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat",
  },

  // ============================================================================
  // 5. MINIMAL EDITORIAL & AESTHETIC TEXTURES (8 Wallpapers)
  // ============================================================================
  {
    id: "min_warm_matcha",
    name: "Matcha Latte",
    category: "minimal",
    description: "Soft creamy sage & warm oat minimalist botanical backdrop",
    previewBg: "bg-[#E4EAD9]",
    backgroundColor: "#E4EAD9",
    textColor: "text-zinc-900",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='150' height='150' viewBox='0 0 150 150' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%236B8260' stroke-width='1.05' stroke-opacity='0.24' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M36 54c0-18 18-26 18-26s0 18-18 26zm0 0v12'/%3E%3Cpath d='M114 112c-14-4-18-20-18-20s16-2 18 20zm0 0l5 7'/%3E%3Ccircle cx='110' cy='38' r='1.5' fill='%236B8260' fill-opacity='0.24' stroke='none'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 20% 20%, rgba(190,227,176,0.45), transparent 56%), linear-gradient(160deg, #F1F5EA 0%, #DCE4CE 100%)`,
    backgroundSize: "150px 150px, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat",
  },
  {
    id: "min_espresso_silk",
    name: "Roasted Espresso",
    category: "minimal",
    description: "Warm dark coffee silk sheen with subtle ambient light",
    previewBg: "bg-[#1A1411]",
    backgroundColor: "#140F0D",
    textColor: "text-zinc-100",
    patternSvg: `radial-gradient(ellipse at 25% 20%, rgba(180,130,90,0.22), transparent 54%), radial-gradient(ellipse at 80% 80%, rgba(120,85,60,0.16), transparent 56%), linear-gradient(160deg, #211915 0%, #140F0D 56%, #0C0908 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "min_obsidian_flute",
    name: "Fluted Obsidian",
    category: "minimal",
    description: "Sleek architectural ribbed glass shadows on matte obsidian",
    previewBg: "bg-[#0F1014]",
    backgroundColor: "#0D0E12",
    textColor: "text-zinc-100",
    patternSvg: `repeating-linear-gradient(90deg, rgba(255,255,255,0.045) 0px, rgba(255,255,255,0.01) 7px, rgba(0,0,0,0.34) 16px, rgba(201,169,110,0.04) 22px, rgba(255,255,255,0.045) 26px), radial-gradient(circle at 24% 22%, rgba(201,169,110,0.20), transparent 56%), linear-gradient(160deg, #16171D 0%, #0B0C0F 100%)`,
    backgroundSize: "26px 100%, cover, cover",
    backgroundRepeat: "repeat-x, no-repeat, no-repeat",
  },
  {
    id: "min_ivory_linen",
    name: "Ivory Paper",
    category: "minimal",
    description: "Warm sun-washed cream linen paper for ultra-clean daytime chats",
    previewBg: "bg-[#F4EEE4]",
    backgroundColor: "#F4EEE4",
    textColor: "text-zinc-900",
    patternSvg: `radial-gradient(circle at 80% 18%, rgba(235,212,175,0.48), transparent 56%), radial-gradient(circle at 20% 82%, rgba(244,218,210,0.36), transparent 56%), linear-gradient(160deg, #FAF6EF 0%, #EFE7DA 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
  {
    id: "min_terracotta_arch",
    name: "Sunlit Terracotta",
    category: "minimal",
    description: "Warm desert clay & soft sand curves with minimalist sunbeams",
    previewBg: "bg-[#2C1B15]",
    backgroundColor: "#221510",
    textColor: "text-zinc-100",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='160' height='160' viewBox='0 0 160 160' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%23E7B89C' stroke-width='0.9' stroke-opacity='0.18'%3E%3Cpath d='M0 44 Q40 16 80 44 T160 44'/%3E%3Cpath d='M0 84 Q40 56 80 84 T160 84'/%3E%3Cpath d='M0 124 Q40 96 80 124 T160 124'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 24% 20%, rgba(234,88,12,0.26), transparent 54%), linear-gradient(160deg, #321E17 0%, #1F120E 100%)`,
    backgroundSize: "160px 160px, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat",
  },
  {
    id: "min_botanical_slate",
    name: "Eucalyptus Slate",
    category: "minimal",
    description: "Dark charcoal moss with fine golden-sage botanical sprigs",
    previewBg: "bg-[#151D19]",
    backgroundColor: "#111714",
    textColor: "text-zinc-100",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='150' height='150' viewBox='0 0 150 150' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%23C7D9CC' stroke-width='1.05' stroke-opacity='0.18' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M32 62c0-20 18-32 18-32s2 20-18 32zm0 0v14'/%3E%3Cpath d='M114 114c-16-4-22-22-22-22s18-2 22 22zm0 0l6 8'/%3E%3Cpath d='M104 34c8 0 14 6 14 14-8 0-14-6-14-14z'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(circle at 20% 20%, rgba(110,231,183,0.16), transparent 54%), linear-gradient(160deg, #19241E 0%, #0E1411 100%)`,
    backgroundSize: "150px 150px, cover, cover",
    backgroundRepeat: "repeat, no-repeat, no-repeat",
  },
  {
    id: "min_sage_checker",
    name: "Sage Checkered",
    category: "minimal",
    description: "Aesthetic muted pistachio & cream retro minimalist checker",
    previewBg: "bg-[#E9EFE5]",
    backgroundColor: "#EEF3EB",
    textColor: "text-zinc-900",
    patternSvg: `url("data:image/svg+xml,%3Csvg width='48' height='48' viewBox='0 0 48 48' xmlns='http://www.w3.org/2000/svg'%3E%3Crect width='24' height='24' fill='%23A3B899' fill-opacity='0.18'/%3E%3Crect x='24' y='24' width='24' height='24' fill='%23A3B899' fill-opacity='0.18'/%3E%3C/svg%3E"), linear-gradient(180deg, #F5F8F2 0%, #EAEFE6 100%)`,
    backgroundSize: "48px 48px, cover",
    backgroundRepeat: "repeat, no-repeat",
  },
  {
    id: "min_monochrome_halo",
    name: "Charcoal Halo",
    category: "minimal",
    description: "Smooth matte graphite gradient with soft studio silver glow",
    previewBg: "bg-[#161619]",
    backgroundColor: "#111114",
    textColor: "text-zinc-100",
    patternSvg: `radial-gradient(circle at 24% 20%, rgba(255,255,255,0.12), transparent 54%), radial-gradient(circle at 80% 84%, rgba(161,161,170,0.09), transparent 56%), linear-gradient(160deg, #1E1E23 0%, #121215 56%, #0B0B0D 100%)`,
    backgroundSize: "cover",
    backgroundRepeat: "no-repeat",
  },
];

export interface ChatWallpaperModalProps {
  isOpen: boolean;
  chatId: string;
  currentUserId?: string;
  currentWallpaperId: string;
  currentCustomUrl?: string | null;
  currentDim?: number;
  currentBlur?: boolean;
  onSelectWallpaper: (presetId: string, customUrl?: string, dim?: number, blur?: boolean) => void;
  onClose: () => void;
}

export const ChatWallpaperModal: React.FC<ChatWallpaperModalProps> = ({
  isOpen,
  chatId,
  currentWallpaperId,
  currentCustomUrl,
  currentDim = 0.35,
  currentBlur = false,
  onSelectWallpaper,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [selectedId, setSelectedId] = useState<string>(currentWallpaperId || "default");
  const [customImageUrl, setCustomImageUrl] = useState<string | null>(() => {
    return currentCustomUrl || safeLocalStorage.getItem(`swapskill_custom_wallpaper_${chatId}`) || null;
  });
  const [dimming, setDimming] = useState<number>(() => {
    const saved = safeLocalStorage.getItem(`swapskill_wallpaper_dim_${chatId}`);
    return saved ? parseFloat(saved) : typeof currentDim === "number" ? currentDim : 0.35;
  });
  const [isBlur, setIsBlur] = useState<boolean>(() => {
    const saved = safeLocalStorage.getItem(`swapskill_wallpaper_blur_${chatId}`);
    return saved ? saved === "true" : Boolean(currentBlur);
  });
  const [activeCategory, setActiveCategory] = useState<string>("all");
  const [showAdjustments, setShowAdjustments] = useState<boolean>(false);
  const [uploadError, setUploadError] = useState<string>("");
  const [isProcessing, setIsProcessing] = useState<boolean>(false);

  useEffect(() => {
    if (isOpen) {
      if (currentWallpaperId) setSelectedId(currentWallpaperId);
      if (currentCustomUrl) setCustomImageUrl(currentCustomUrl);
      if (typeof currentDim === "number") setDimming(currentDim);
      if (typeof currentBlur === "boolean") setIsBlur(currentBlur);
    }
  }, [isOpen, currentWallpaperId, currentCustomUrl, currentDim, currentBlur]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  const activePreset = useMemo(() => {
    if (selectedId === "custom" && customImageUrl) {
      return {
        id: "custom",
        name: "Custom Photo",
        category: "minimal" as const,
        description: "From your gallery",
        previewBg: "bg-[#0D0D0F]",
        imageUrl: customImageUrl,
        backgroundColor: "#0D0D10",
        textColor: "text-zinc-100",
        backgroundSize: "cover",
        backgroundPosition: "center",
        backgroundRepeat: "no-repeat",
      };
    }
    return WALLPAPER_PRESETS.find((p) => p.id === selectedId) || WALLPAPER_PRESETS[0];
  }, [selectedId, customImageUrl]);

  const isPreviewAppDark =
    typeof document !== "undefined" && document.documentElement.classList.contains("dark");
  const syncPreviewPalette = useMemo(
    () => computeSyncChatWallpaperPalette(activePreset, dimming, isPreviewAppDark),
    [activePreset, dimming, isPreviewAppDark]
  );
  const [asyncPreviewPalette, setAsyncPreviewPalette] =
    useState<ChatWallpaperThemePalette | null>(null);

  useEffect(() => {
    if (!isOpen || !activePreset?.imageUrl) {
      setAsyncPreviewPalette(null);
      return;
    }
    let cancelled = false;
    extractPaletteFromWallpaperImage(activePreset, dimming, isPreviewAppDark).then((res) => {
      if (!cancelled) setAsyncPreviewPalette(res);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, activePreset, dimming, isPreviewAppDark]);

  const previewPalette =
    asyncPreviewPalette && asyncPreviewPalette.key === syncPreviewPalette.key
      ? asyncPreviewPalette
      : syncPreviewPalette;

  const filteredPresets = useMemo(() => {
    if (activeCategory === "all") return WALLPAPER_PRESETS;
    return WALLPAPER_PRESETS.filter((p) => p.category === activeCategory);
  }, [activeCategory]);

  if (!isOpen) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadError("");
    setIsProcessing(true);

    try {
      if (!file.type.startsWith("image/")) {
        setUploadError("Please select a valid image file (JPG, PNG, or WebP).");
        setIsProcessing(false);
        return;
      }

      const optimizedBlob = await optimizeImage(file, {
        maxWidth: 1280,
        maxHeight: 1280,
        quality: 0.82,
        outputFormat: "image/webp",
      });

      const reader = new FileReader();
      reader.onload = () => {
        const resultUrl = reader.result as string;
        setCustomImageUrl(resultUrl);
        setSelectedId("custom");
        setIsProcessing(false);
      };
      reader.onerror = () => {
        setUploadError("Could not read image file. Please try another photo.");
        setIsProcessing(false);
      };
      reader.readAsDataURL(optimizedBlob);
    } catch (err) {
      console.error("Gallery wallpaper upload error:", err);
      setUploadError("Failed to process photo from gallery.");
      setIsProcessing(false);
    }
  };

  const handleApply = () => {
    onSelectWallpaper(selectedId, customImageUrl || undefined, dimming, isBlur);

    safeLocalStorage.setItem(`swapskill_wallpaper_${chatId}`, selectedId);
    safeLocalStorage.setItem(`swapskill_wallpaper_dim_${chatId}`, dimming.toString());
    safeLocalStorage.setItem(`swapskill_wallpaper_blur_${chatId}`, isBlur ? "true" : "false");

    if (selectedId === "custom" && customImageUrl) {
      safeLocalStorage.setItem(`swapskill_custom_wallpaper_${chatId}`, customImageUrl);
    }

    onClose();
  };

  const handleResetToDefault = () => {
    setSelectedId("default");
    setDimming(0.35);
    setIsBlur(false);
  };

  const categories = [
    { id: "all", label: "All" },
    { id: "pinterest", label: "Pinterest" },
    { id: "auras", label: "Auras" },
    { id: "coquette", label: "Coquette" },
    { id: "celestial", label: "Celestial" },
    { id: "minimal", label: "Minimal" },
  ];

  const isDefaultSelected = selectedId === "default" && dimming === 0.35 && !isBlur;
  const hasPhotoDim = Boolean(activePreset.imageUrl);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Chat Wallpaper"
      className="fixed inset-0 z-[125] bg-[#1B4370]/60 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4 select-none font-sans animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-[440px] bg-[#F7F9FC] dark:bg-[#1C1D1B] text-[#15202E] dark:text-[#F4F6FB] border-t sm:border border-[#E2E8F0] dark:border-neutral-800 rounded-t-[28px] sm:rounded-[28px] overflow-hidden shadow-[0_24px_70px_rgba(27,67,112,0.24)] flex flex-col h-[88dvh] sm:h-[85vh] max-h-[760px]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Hidden Gallery Input */}
        <input
          type="file"
          ref={fileInputRef}
          onChange={handleFileChange}
          accept="image/*"
          className="hidden"
        />

        {/* Mobile Sheet Handle */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-1 bg-[#FFFFFF] dark:bg-[#222320]">
          <div className="w-9 h-1 rounded-full bg-[#CBD5E1] dark:bg-neutral-700" />
        </div>

        {/* Clean Sheet Header */}
        <div className="px-4 pt-1.5 sm:pt-3.5 pb-3 bg-[#FFFFFF] dark:bg-[#222320] border-b border-[#E2E8F0] dark:border-neutral-800 grid grid-cols-[1fr_auto_1fr] items-center shrink-0">
          <div className="justify-self-start">
            <button
              type="button"
              onClick={handleResetToDefault}
              disabled={isDefaultSelected}
              className="ss-btn ss-btn-tertiary ss-btn-sm -ml-1"
              title="Reset to default wallpaper"
            >
              <RotateCcw size={13.5} />
              <span>Reset</span>
            </button>
          </div>

          <h3 className="font-display text-[16px] font-bold text-[#15202E] dark:text-white tracking-tight text-center">
            Wallpaper
          </h3>

          <div className="justify-self-end">
            <button
              type="button"
              onClick={onClose}
              className="ss-btn ss-btn-tertiary ss-btn-icon -mr-1"
              aria-label="Close wallpaper picker"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-4 pt-3.5 pb-4 space-y-3.5 scrollbar-none">
          {/* Sleek Compact Live Preview + Split Action Toolbar */}
          <div className="bg-[#FFFFFF] dark:bg-[#222320] border border-[#E2E8F0] dark:border-neutral-800 rounded-2xl overflow-hidden shadow-2xs">
            <div className="relative h-[120px] flex flex-col justify-end p-3.5 overflow-hidden">
              <div
                className={`absolute inset-0 transition-all duration-300 ${activePreset.previewBg}`}
                style={{
                  backgroundImage: activePreset.imageUrl
                    ? `url("${activePreset.imageUrl}")`
                    : activePreset.patternSvg
                    ? activePreset.patternSvg
                    : activePreset.id === "default"
                    ? `url("data:image/svg+xml,%3Csvg width='120' height='120' viewBox='0 0 120 120' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%239C8A6E' stroke-width='1.1' stroke-opacity='0.18' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 25h16a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4h-8l-5 4v-4h-3a4 4 0 0 1-4-4v-8a4 4 0 0 1 4-4z'/%3E%3Cpath d='M75 20l25 8-12 12-13-20zm13 8l-8 7'/%3E%3Cpath d='M20 75a6 6 0 0 0 6 6h12a6 6 0 0 0 6-6v-12h-24v12zm18-6a3 3 0 0 1 3-3h1a3 3 0 0 1 3 3v2a3 3 0 0 1-3 3h-1a3 3 0 0 1-3-3z'/%3E%3Cpath d='M55 45l3 7 7 3-7 3-3 7-3-7-7-3 7-3z'/%3E%3C/g%3E%3C/svg%3E")`
                    : undefined,
                  backgroundSize:
                    activePreset.id === "default"
                      ? "120px 120px"
                      : activePreset.backgroundSize || (activePreset.imageUrl ? "cover" : undefined),
                  backgroundRepeat:
                    activePreset.id === "default"
                      ? "repeat"
                      : activePreset.backgroundRepeat || (activePreset.imageUrl ? "no-repeat" : "repeat"),
                  backgroundPosition: activePreset.backgroundPosition || "center",
                  backgroundColor:
                    activePreset.id === "default"
                      ? undefined
                      : activePreset.backgroundColor !== "transparent"
                      ? activePreset.backgroundColor
                      : undefined,
                  filter: isBlur ? "blur(6px)" : "none",
                  transform: isBlur ? "scale(1.06)" : "scale(1)",
                }}
              />

              {hasPhotoDim && (
                <div
                  className="absolute inset-0 bg-[#1B4370] transition-opacity duration-200"
                  style={{ opacity: dimming }}
                />
              )}

              {/* Realistic Minimal Conversation Snippet using Live Adaptive Palette */}
              <div className="relative z-10 flex flex-col gap-1.5 w-full">
                <div
                  style={{
                    background: previewPalette.recvBg,
                    color: previewPalette.recvText,
                    borderColor: previewPalette.recvBorder,
                    boxShadow: previewPalette.recvShadow,
                  }}
                  className="self-start max-w-[75%] px-3 py-1.5 rounded-2xl rounded-bl-sm backdrop-blur-md border text-[12px] leading-snug transition-all duration-200"
                >
                  Ready for our swap session?
                </div>
                <div
                  style={{
                    background: previewPalette.sentBg,
                    color: previewPalette.sentText,
                    borderColor: previewPalette.sentBorder,
                    boxShadow: previewPalette.sentShadow,
                  }}
                  className="self-end max-w-[75%] px-3 py-1.5 rounded-2xl rounded-br-sm backdrop-blur-md border text-[12px] leading-snug transition-all duration-200 flex items-center gap-1.5"
                >
                  <span>Joining right now.</span>
                  <span
                    style={{ color: previewPalette.sentTickRead }}
                    className="text-[10px] font-bold leading-none"
                  >
                    ✓✓
                  </span>
                </div>
              </div>
            </div>

            {/* Clean Split Action Bar */}
            <div className="grid grid-cols-2 border-t border-[#E2E8F0] dark:border-neutral-800 divide-x divide-[#E2E8F0] dark:divide-neutral-800">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isProcessing}
                className="min-h-[44px] px-3 flex items-center justify-center gap-2 hover:bg-[#EBF1F8] dark:hover:bg-white/[0.03] transition cursor-pointer text-[12.5px] font-medium text-[#15202E] dark:text-zinc-100"
              >
                {customImageUrl ? (
                  <img
                    src={customImageUrl}
                    alt="Uploaded"
                    className="w-5 h-5 rounded-md object-cover border border-[#E2E8F0] dark:border-neutral-700 shrink-0"
                  />
                ) : (
                  <ImageIcon size={15} className="text-[#15202E] dark:text-zinc-200 shrink-0" />
                )}
                <span className="truncate">
                  {isProcessing ? "Preparing..." : "Gallery photo"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setShowAdjustments((v) => !v)}
                className={`min-h-[44px] px-3 flex items-center justify-center gap-1.5 transition cursor-pointer text-[12.5px] font-medium ${
                  showAdjustments
                    ? "bg-[#EBF1F8] dark:bg-white/[0.04] text-[#15202E] dark:text-white"
                    : "hover:bg-[#EBF1F8] dark:hover:bg-white/[0.03] text-[#526275] dark:text-zinc-300"
                }`}
              >
                <SlidersHorizontal size={14} className="shrink-0" />
                <span>Adjust</span>
                <span className="text-[11px] text-[#526275] dark:text-zinc-400 tabular-nums">
                  {hasPhotoDim ? `${Math.round(dimming * 100)}%` : "Auto"}
                  {isBlur ? " · Blur" : ""}
                </span>
              </button>
            </div>

            {customImageUrl && selectedId !== "custom" && (
              <button
                type="button"
                onClick={() => setSelectedId("custom")}
                className="w-full min-h-[40px] px-3.5 border-t border-[#E2E8F0] dark:border-neutral-800 flex items-center justify-between text-[12px] font-medium text-[#15202E] dark:text-white hover:bg-[#EBF1F8] dark:hover:bg-white/[0.03] transition cursor-pointer"
              >
                <span>Use previously uploaded photo</span>
                <ChevronRight size={14} />
              </button>
            )}

            {showAdjustments && (
              <div className="px-3.5 py-3 border-t border-[#E2E8F0] dark:border-neutral-800 bg-[#EBF1F8] dark:bg-black/20 flex items-center gap-3">
                <span className="text-[12px] font-medium text-[#526275] dark:text-zinc-400 shrink-0">
                  Dim
                </span>
                <input
                  type="range"
                  min="0.10"
                  max="0.80"
                  step="0.05"
                  value={dimming}
                  disabled={!hasPhotoDim}
                  onChange={(e) => setDimming(parseFloat(e.target.value))}
                  className="flex-1 h-1.5 bg-[#EBF1F8] dark:bg-neutral-700 rounded-lg appearance-none cursor-pointer disabled:opacity-40 accent-[#15202E] dark:accent-white"
                />
                <span className="text-[11.5px] font-semibold tabular-nums text-[#15202E] dark:text-white w-9 text-right">
                  {hasPhotoDim ? `${Math.round(dimming * 100)}%` : "Auto"}
                </span>
                <button
                  type="button"
                  onClick={() => setIsBlur(!isBlur)}
                  className={`ss-btn ss-btn-sm shrink-0 ${
                    isBlur
                      ? "ss-btn-primary"
                      : "ss-btn-secondary"
                  }`}
                >
                  Blur
                </button>
              </div>
            )}
          </div>

          {uploadError && (
            <p className="text-[12px] text-[#B43C3A] dark:text-rose-400 px-3.5 py-2 rounded-xl bg-[#FBF3F2] dark:bg-rose-500/10 border border-[#EED6D5] dark:border-rose-500/20">
              {uploadError}
            </p>
          )}

          {/* Clean Full-Bleed Category Tabs (Zero Clipped Labels) */}
          <div className="-mx-4 px-4 flex items-center justify-between sm:justify-start sm:gap-5 overflow-x-auto border-b border-[#E2E8F0] dark:border-neutral-800 scrollbar-none">
            {categories.map((cat) => {
              const active = activeCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setActiveCategory(cat.id)}
                  className={`min-h-[40px] pb-2 pt-1 px-1 text-[13px] font-semibold whitespace-nowrap border-b-2 transition cursor-pointer shrink-0 ${
                    active
                      ? "border-[#1B4370] dark:border-[#E8D5B5] text-[#15202E] dark:text-white"
                      : "border-transparent text-[#526275] dark:text-zinc-400 hover:text-[#15202E] dark:hover:text-white"
                  }`}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>

          {/* Clean 3-Column Artwork Grid (Unobstructed Pure Wallpapers) */}
          <div className="grid grid-cols-3 gap-2.5 pb-1">
            {filteredPresets.map((preset) => {
              const isSelected = selectedId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setSelectedId(preset.id)}
                  className="group flex flex-col items-center text-center cursor-pointer focus:outline-none"
                >
                  <div
                    className={`relative w-full aspect-[4/5] rounded-2xl overflow-hidden transition-all duration-150 ${
                      isSelected
                        ? "ring-2 ring-[#1B4370] ring-offset-2 ring-offset-[#F7F9FC] dark:ring-[#E8D5B5] dark:ring-offset-[#1C1D1B]"
                        : "border border-[#E2E8F0] dark:border-neutral-800 group-hover:border-[#CBD5E1]"
                    }`}
                  >
                    <div
                      className={`absolute inset-0 ${preset.previewBg}`}
                      style={{
                        backgroundImage: preset.imageUrl
                          ? `url("${preset.imageUrl}")`
                          : preset.patternSvg
                          ? preset.patternSvg
                          : preset.id === "default"
                          ? `url("data:image/svg+xml,%3Csvg width='90' height='90' viewBox='0 0 120 120' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%239C8A6E' stroke-width='1.2' stroke-opacity='0.22' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 25h16a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4h-8l-5 4v-4h-3a4 4 0 0 1-4-4v-8a4 4 0 0 1 4-4z'/%3E%3Cpath d='M75 20l25 8-12 12-13-20zm13 8l-8 7'/%3E%3Cpath d='M55 45l3 7 7 3-7 3-3 7-3-7-7-3 7-3z'/%3E%3C/g%3E%3C/svg%3E")`
                          : undefined,
                        backgroundSize:
                          preset.id === "default"
                            ? "90px 90px"
                            : preset.backgroundSize || (preset.imageUrl ? "cover" : undefined),
                        backgroundRepeat:
                          preset.id === "default"
                            ? "repeat"
                            : preset.backgroundRepeat || (preset.imageUrl ? "no-repeat" : "repeat"),
                        backgroundPosition: preset.backgroundPosition || "center",
                        backgroundColor:
                          preset.id === "default"
                            ? undefined
                            : preset.backgroundColor !== "transparent"
                            ? preset.backgroundColor
                            : undefined,
                      }}
                    />

                    {isSelected && (
                      <div className="absolute top-2 right-2 w-5 h-5 rounded-full bg-[#1B4370] text-white flex items-center justify-center shadow-sm">
                        <Check size={11} strokeWidth={3} />
                      </div>
                    )}
                  </div>

                  <span
                    className={`mt-1.5 text-[11.5px] leading-tight line-clamp-1 w-full px-0.5 ${
                      isSelected
                        ? "font-semibold text-[#15202E] dark:text-white"
                        : "font-medium text-[#526275] dark:text-zinc-400"
                    }`}
                  >
                    {preset.name}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Clean Bottom Apply Bar */}
        <div
          className="px-4 pt-3 bg-[#FFFFFF] dark:bg-[#222320] border-t border-[#E2E8F0] dark:border-neutral-800 shrink-0"
          style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 14px)" }}
        >
          <button
            type="button"
            onClick={handleApply}
            className="w-full ss-btn ss-btn-primary ss-btn-lg !h-12 !rounded-2xl"
          >
            <span>Apply Wallpaper</span>
          </button>
          <p className="text-[11px] text-[#526275] dark:text-zinc-500 text-center mt-1.5">
            Synced for both participants in this chat
          </p>
        </div>
      </div>
    </div>
  );
};

export default ChatWallpaperModal;
