import type { ChatBlock } from "../chat-runtime";

/** 回复预览的种类：正文 / 运行中 / 本轮没有文本。 */
export type TurnAssistantPreviewKind = "text" | "running" | "empty";

/** 会话左侧回合导航的一项：一个用户提问 + 该轮回复的预览。 */
export interface TurnNavigatorItem {
  /** 用户条目的稳定 key（= ChatBlock key）。 */
  key: string;
  /** 跳转目标：用户块在 blocks 里的下标。 */
  blockIndex: number;
  userPreview: string;
  assistantPreview: string;
  assistantPreviewKind: TurnAssistantPreviewKind;
  running: boolean;
}

export interface TurnNavigatorFallbacks {
  /** 用户消息没有文本（只有附件）时的占位。 */
  user: string;
  /** 本轮没有文本回复时的占位。 */
  emptyAssistant: string;
  /** 本轮仍在运行、还没有正文时的提示。 */
  runningAssistant: string;
}

export interface TurnNavigatorVirtualItem {
  index: number;
  start: number;
  size: number;
}

export interface TurnNavigatorBarVisual {
  opacity: number;
  scaleX: number;
  /** 距离为 0：当前悬停 / 当前阅读的回合，用前景色。 */
  focused: boolean;
}

const MAX_PREVIEW_CHARS = 220;
const MAX_PREVIEW_PARAGRAPHS = 2;
/** 最后的助手正文可能就是中止标记，不能拿它当预览。 */
const ABORT_MARKER = "■ Aborted";

/**
 * 预览是纯文本：去掉 markdown 的结构标记，避免卡片里出现 `**`、反引号和标题井号。
 * 只处理无歧义的标记，单星号 / 下划线保持原样。
 */
function stripMarkdown(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}[ \t]+/gm, "")
    .replace(/^>[ \t]?/gm, "")
    .replace(/^[ \t]*[-*+][ \t]+/gm, "")
    .replace(/^[ \t]*\d+\.[ \t]+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1");
}

/**
 * 预览文本：折叠空白、最多保留两段、截断到固定长度。
 * 与 ZCode 的 turn navigator 同口径（空行分段、单换行折成空格）。
 */
export function previewText(text: string, maxChars = MAX_PREVIEW_CHARS): string {
  const paragraphs = stripMarkdown(text)
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, MAX_PREVIEW_PARAGRAPHS);
  if (paragraphs.length === 0) return "";
  const joined = paragraphs.join("\n");
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, Math.max(8, maxChars - 1)).trimEnd()}…`;
}

function assistantText(text: string): string {
  const lines = text
    .split("\n")
    .filter((line) => line.trim() !== ABORT_MARKER);
  return lines.join("\n").trim();
}

/**
 * 把渲染块折叠成「每轮提问一条」的导航目录。
 *
 * 只把用户块当轮界；正文块属于它之前最近的用户块，标签行 / 系统行不产生预览。
 * `running` 是会话级运行态：最后一轮还没有任何正文时显示「运行中」，有正文则照常预览。
 */
export function buildTurnNavigatorItems(
  blocks: ChatBlock[],
  fallbacks: TurnNavigatorFallbacks,
  options: { running?: boolean } = {},
): TurnNavigatorItem[] {
  const items: TurnNavigatorItem[] = [];
  let user: { key: string; blockIndex: number; text: string } | null = null;
  let assistantParts: string[] = [];
  let streaming = false;

  const flush = () => {
    if (!user) return;
    const assistant = previewText(assistantParts.join("\n\n"));
    const running = streaming;
    items.push({
      key: user.key,
      blockIndex: user.blockIndex,
      userPreview: previewText(user.text) || fallbacks.user,
      assistantPreview: assistant || (running ? fallbacks.runningAssistant : fallbacks.emptyAssistant),
      assistantPreviewKind: assistant ? "text" : running ? "running" : "empty",
      running,
    });
    user = null;
    assistantParts = [];
    streaming = false;
  };

  blocks.forEach((block, index) => {
    if (block.kind === "user") {
      flush();
      user = { key: block.key, blockIndex: index, text: block.entry.text ?? "" };
      return;
    }
    if (!user) return;
    if (block.kind !== "body") return;
    const text = assistantText(block.entry.text ?? "");
    if (text) assistantParts.push(text);
    if (block.entry.streaming) streaming = true;
  });
  flush();

  const last = items.at(-1);
  if (last && options.running && last.assistantPreviewKind === "empty") {
    last.assistantPreview = fallbacks.runningAssistant;
    last.assistantPreviewKind = "running";
    last.running = true;
  }
  return items;
}

/** 某个块下标属于哪一轮（取它之前最近的用户块；在首轮之前时归入第一轮）。 */
export function turnIndexAtBlock(
  items: readonly TurnNavigatorItem[],
  blockIndex: number,
): number | undefined {
  if (items.length === 0) return undefined;
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (items[middle]!.blockIndex <= blockIndex) low = middle + 1;
    else high = middle;
  }
  return low === 0 ? 0 : low - 1;
}

/**
 * 当前阅读的回合：取视口顶部附近的虚拟行，映射回它所属的用户块。
 * 用户块已经滚出视口时，靠它下面的回复行仍能定位到同一轮。
 */
export function resolveActiveTurnIndex(
  items: readonly TurnNavigatorItem[],
  virtualItems: readonly TurnNavigatorVirtualItem[],
  scrollOffset: number,
  viewportHeight: number,
): number | undefined {
  if (items.length === 0) return undefined;
  const top = Number.isFinite(scrollOffset) ? Math.max(0, scrollOffset) : 0;
  const height = Number.isFinite(viewportHeight) ? Math.max(1, viewportHeight) : 1;
  const bottom = top + height;

  let anchor = -1;
  for (const item of virtualItems) {
    if (item.start + item.size < top || item.start > bottom) continue;
    if (item.start <= top + 2) {
      anchor = item.index;
      break;
    }
    if (anchor < 0) anchor = item.index;
  }
  if (anchor < 0) anchor = virtualItems[0]?.index ?? 0;
  return turnIndexAtBlock(items, anchor);
}

/** 悬停时以被指向的一根为中心，邻近的几根逐渐抬高（ZCode 的「山峰」）。 */
export function barVisual(distance: number | undefined): TurnNavigatorBarVisual {
  if (distance === undefined) return { opacity: 0.55, scaleX: 1, focused: false };
  if (distance === 0) return { opacity: 1, scaleX: 2.6, focused: true };
  if (distance === 1) return { opacity: 0.86, scaleX: 1.7, focused: false };
  if (distance === 2) return { opacity: 0.72, scaleX: 1.25, focused: false };
  return { opacity: 0.55, scaleX: 1, focused: false };
}
