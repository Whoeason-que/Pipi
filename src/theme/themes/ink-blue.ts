import type { ThemeDefinition } from "../types.ts";

export const inkBlueTheme: ThemeDefinition = {
  id: "ink-blue",
  label: "Ink Blue",
  description: "Pipi's default dark workspace with deep ink-blue tones and a soft cool accent.",
  mode: "dark",
  preview: {
    bg: "#0f141b",
    nav: "#0b0f15",
    rail: "#090d12",
    card: "#151a23",
    line: "#1b212a",
    accent: "#8fa9ff",
  },
  tokens: {}, // 全量使用 BASE_DARK_TOKENS
};
