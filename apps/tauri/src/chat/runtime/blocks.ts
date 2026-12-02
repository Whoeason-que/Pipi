import { parseToolName } from "../tool-identity.ts";
import { hasVisibleText } from "./message.ts";
import type { ChatEntry } from "./types.ts";

export type ChipStatus = "running" | "error" | "ok";

/** 正文标签行里的一枚标签：一次工具调用或一段 thinking（不合并，按出现顺序）。 */
export interface Chip {
  /** 稳定身份（= 成员条目 key）：条目的原地更新不会改变它。 */
  id: string;
  /** 标签名：工具名或 "thinking"。 */
  name: string;
  kind: "tool" | "thinking";
  /** 成员条目 key（正文条目原地更新，详情面板按 key 取最新值）。 */
  entryKey: string;
  /** thinking 成员的正文（工具成员为 undefined）。 */
  thinking?: string;
  status: ChipStatus;
}

export type ChatBlock =
  | { kind: "user"; key: string; entry: ChatEntry }
  | { kind: "body"; key: string; entry: ChatEntry }
  | { kind: "system"; key: string; entry: ChatEntry }
  | { kind: "chips"; key: string; chips: Chip[] };

function toolChipStatus(entry: ChatEntry): ChipStatus {
  if (entry.toolRunning) return "running";
  if (entry.isError || entry.status === "tool-error") return "error";
  return "ok";
}

/**
 * 把条目序列折叠为渲染块：
 * - 连续的工具调用 / thinking 累积为一行标签，**保持出现顺序、不做同名合并**；
 * - 正文（assistant 文本）、用户消息、压缩系统行都会断开标签行；
 * - 空正文且无 thinking 的助手条目（纯工具调用消息）不产出正文块。
 */
export function groupChatBlocks(entries: ChatEntry[]): ChatBlock[] {
  const blocks: ChatBlock[] = [];
  let run: Chip[] = [];
  let runKey = "";

  const flushChips = () => {
    if (run.length === 0) return;
    blocks.push({ kind: "chips", key: runKey, chips: run });
    run = [];
  };

  const pushChip = (chip: Chip) => {
    if (run.length === 0) runKey = `chips-${chip.id}`;
    run.push(chip);
  };

  for (const entry of entries) {
    if (entry.kind === "compaction" || entry.kind === "retry" || entry.kind === "background") {
      flushChips();
      blocks.push({ kind: "system", key: entry.key, entry });
      continue;
    }
    if (entry.role === "user") {
      flushChips();
      blocks.push({ kind: "user", key: entry.key, entry });
      continue;
    }
    if (entry.role === "toolResult") {
      pushChip({
        id: entry.key,
        name: parseToolName(entry.toolName ?? "tool").display,
        kind: "tool",
        entryKey: entry.key,
        status: toolChipStatus(entry),
      });
      continue;
    }
    // assistant：thinking 进标签行，正文单独成块（正文出现即断开标签行）
    if (entry.thinking && entry.thinking.trim()) {
      pushChip({
        id: entry.key,
        name: "thinking",
        kind: "thinking",
        entryKey: entry.key,
        thinking: entry.thinking,
        status: entry.streaming ? "running" : "ok",
      });
    }
    const hasError =
      entry.status === "error" ||
      entry.status === "aborted" ||
      entry.stopReason === "error" ||
      entry.stopReason === "aborted" ||
      Boolean(entry.errorMessage);
    if (hasVisibleText(entry.text) || hasError) {
      flushChips();
      blocks.push({ kind: "body", key: entry.key, entry });
    }
  }
  flushChips();
  return blocks;
}
