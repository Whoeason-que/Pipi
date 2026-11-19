import type { ThemeDefinition } from "../types.ts";

export const lightTheme: ThemeDefinition = {
  id: "light",
  label: "Minimal Light",
  description: "Pure white content areas with soft grays for focused reading and conversation.",
  mode: "light",
  preview: {
    bg: "#fbfbfc",
    nav: "#f7f7f9",
    rail: "#f1f1f3",
    card: "#ffffff",
    line: "#e2e2e5",
    accent: "#3b5bdb",
  },
  tokens: {}, // 全量使用 BASE_LIGHT_TOKENS
};
