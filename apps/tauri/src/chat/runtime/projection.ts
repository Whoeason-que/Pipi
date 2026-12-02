import { errorMessage } from "../../errors.ts";
import { parseBackgroundResult } from "../background-result.ts";
import { extractCompactionSummary, messageFields } from "./message.ts";
import type { ChatEntry, MessageView, UsageView } from "./types.ts";

export function entryFromMessage(message: MessageView, key: string, transient = false): ChatEntry {
  const summary = extractCompactionSummary(message);
  if (summary !== null) {
    return {
      key,
      role: "assistant",
      kind: "compaction",
      text: "♻ Compacted context",
      summary,
      timestamp: message.timestamp,
      transient,
    };
  }
  // 后台任务通知是宿主注入的 User 消息：解析成通知卡，不冒充用户输入。
  const background = parseBackgroundResult(message);
  if (background !== null) {
    return {
      key,
      role: "assistant",
      kind: "background",
      text: background.output,
      background,
      timestamp: message.timestamp,
      transient,
    };
  }
  return { ...messageFields(message), key, transient };
}

/** 重试退避时长的可读显示（850 ms / 2 s / 1 min 5 s）。 */
export function formatRetryDelay(delayMs: number): string {
  if (delayMs < 1000) return `${Math.round(delayMs)} ms`;
  const seconds = delayMs / 1000;
  if (seconds < 60) return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return rest > 0 ? `${minutes} min ${rest} s` : `${minutes} min`;
}

/** token 数量的紧凑显示（1.2M / 34.5k / 812）。 */
export function formatTokens(value: number | undefined): string {
  if (value == null) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

/** 提示词总量（未命中 + 命中 + 写入）。
 *
 * `usage.input` 只计未命中部分 —— provider 适配层已按 pi 口径归一化
 * （见 Rust 侧 types::Usage 与 provider::from_rig_usage），这里不要再自行相加。 */
function promptTokens(usage: UsageView): number {
  return usage.input + usage.cacheRead + usage.cacheWrite;
}

export function assistantFooter(message: MessageView): string | null {
  if (message.role !== "assistant" || !message.usage) return null;
  const parts: string[] = [];
  if (message.durationMs && message.durationMs > 0 && message.usage.output > 0) {
    const tokensPerSecond = message.usage.output / (message.durationMs / 1000);
    parts.push(`${tokensPerSecond.toFixed(1)} tok/s`);
  }
  const promptTotal = promptTokens(message.usage);
  if (promptTotal > 0 && message.usage.cacheRead > 0) {
    parts.push(`Cache hit ${((message.usage.cacheRead / promptTotal) * 100).toFixed(0)}%`);
  }
  parts.push(`${message.usage.output} tok`);
  return parts.length ? parts.join(" · ") : null;
}

export function formatRuntimeError(error: unknown): string {
  return errorMessage(error);
}

/**
 * 认证类错误的统一静默口径：登录态由 `authStatus` 呈现（Web 宿主会引导登录），
 * 不在错误条里重复。宿主缺 token 时既带 `isAuthError` 标记、消息也是这一句
 * （见 `platform.ts`），两种形状都要认。
 */
export function isAuthSilentError(error: unknown): boolean {
  if (error && typeof error === "object" && (error as { isAuthError?: boolean }).isAuthError) {
    return true;
  }
  return formatRuntimeError(error) === "PIPI_AUTH_TOKEN required";
}
