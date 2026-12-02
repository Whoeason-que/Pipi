import type { BrowserBounds } from "../../ipc";

/**
 * 响应式预览的尺寸语义：这里全部是网页的 CSS px，与宿主原生 viewport 共用
 * 一组安全边界（zcode 的 BROWSER_VIEWPORT_LIMITS 同口径）。
 */
export const VIEWPORT_LIMITS = {
  minWidth: 320,
  maxWidth: 3840,
  minHeight: 320,
  maxHeight: 2160,
} as const;

/** 设备预设只是宽高输入的快捷方式，不改变缩放档位。 */
export const VIEWPORT_PRESETS = [
  { id: "phone", width: 390, height: 844 },
  { id: "tablet", width: 834, height: 1112 },
  { id: "desktop", width: 1440, height: 900 },
  { id: "slide", width: 1920, height: 1080 },
] as const;

export type ViewportPresetId = (typeof VIEWPORT_PRESETS)[number]["id"];
export type ViewportPresetChoice = ViewportPresetId | "custom";

export const ZOOM_OPTIONS = ["fit", "50", "75", "100", "125", "150", "200"] as const;
export type ViewportZoom = (typeof ZOOM_OPTIONS)[number];

export const DEFAULT_VIEWPORT = { width: 390, height: 844 } as const;

export interface ViewportSize {
  width: number;
  height: number;
}

export interface ViewportPanel {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ViewportLayout {
  bounds: BrowserBounds;
  /** 原生 webview 的 page zoom；1 = 100%。 */
  scale: number;
}

export function isValidViewportDimension(
  dimension: "width" | "height",
  value: number,
): boolean {
  if (!Number.isInteger(value)) return false;
  if (dimension === "width") {
    return value >= VIEWPORT_LIMITS.minWidth && value <= VIEWPORT_LIMITS.maxWidth;
  }
  return value >= VIEWPORT_LIMITS.minHeight && value <= VIEWPORT_LIMITS.maxHeight;
}

export function clampViewportSize(size: ViewportSize): ViewportSize {
  const width = Number.isFinite(size.width) ? Math.round(size.width) : DEFAULT_VIEWPORT.width;
  const height = Number.isFinite(size.height) ? Math.round(size.height) : DEFAULT_VIEWPORT.height;
  return {
    width: Math.min(VIEWPORT_LIMITS.maxWidth, Math.max(VIEWPORT_LIMITS.minWidth, width)),
    height: Math.min(VIEWPORT_LIMITS.maxHeight, Math.max(VIEWPORT_LIMITS.minHeight, height)),
  };
}

export function presetIdFor(size: ViewportSize): ViewportPresetChoice {
  return (
    VIEWPORT_PRESETS.find(
      (preset) => preset.width === size.width && preset.height === size.height,
    )?.id ?? "custom"
  );
}

/** 完整显示 viewport 所需的缩放；不放大超过 100%，太小的面板保底 10%。 */
export function fitScale(panel: ViewportPanel, size: ViewportSize): number {
  if (
    panel.width < 1 ||
    panel.height < 1 ||
    size.width < 1 ||
    size.height < 1
  ) {
    return 1;
  }
  const ratio = Math.min(panel.width / size.width, panel.height / size.height, 1);
  return Math.max(0.1, Number(ratio.toFixed(4)));
}

export function viewportLayout(
  panel: ViewportPanel,
  size: ViewportSize,
  zoom: ViewportZoom,
): ViewportLayout {
  const scale = zoom === "fit" ? fitScale(panel, size) : Number(zoom) / 100;
  const width = Math.max(1, Math.round(size.width * scale));
  const height = Math.max(1, Math.round(size.height * scale));
  // 原生子 webview 不会被 CSS 裁剪；把原点限制在面板内，避免 200% 缩放时
  // 覆盖上方的工具栏或左侧聊天列。超出部分落到窗口外，由窗口自然裁掉。
  const x = Math.max(Math.round(panel.left), Math.round(panel.left + (panel.width - width) / 2));
  const y = Math.max(Math.round(panel.top), Math.round(panel.top + (panel.height - height) / 2));
  return { bounds: { x, y, width, height }, scale: Number(scale.toFixed(4)) };
}
