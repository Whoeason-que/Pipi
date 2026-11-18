import type { SessionStatsView } from "./types";
import type { UserImage } from "./types";
import { errorMessage } from "./errors.ts";
import { parseBackgroundResult, type BackgroundResultView } from "./chat/background-result.ts";
import { parseToolName } from "./chat/tool-identity.ts";

export interface UsageView {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
}

export type MessageContentView =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; thinkingSignature?: string | null }
  | { type: "toolCall"; id: string; name: string; arguments?: unknown }
  | { type: "image"; data: string; mimeType: string }
  | { type: "toolResultText"; text: string };

export type AssistantErrorKind = "auth" | "rateLimit" | "quota" | "contextOverflow" | "network" | "protocol" | "generic";

export interface MessageView {
  role: "user" | "assistant" | "toolResult";
  content: string | MessageContentView[];
  api?: string;
  provider?: string;
  model?: string;
  details?: unknown;
  usage?: UsageView;
  stopReason?: string;
  errorMessage?: string | null;
  errorKind?: AssistantErrorKind | null;
  durationMs?: number | null;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  /** 消息创建时间（毫秒时间戳，Rust 侧 Message::timestamp）。 */
  timestamp?: number;
}

export type ToolResultContentView =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface ToolOutputView {
  content: ToolResultContentView[];
  details?: unknown;
  terminate?: boolean;
}

export type AgentEvent =
  | { type: "agent_start" }
  | { type: "agent_end"; messages?: MessageView[] }
  | { type: "turn_start" }
  | { type: "turn_end" }
  | { type: "message_start"; message: MessageView }
  | { type: "message_update"; message: MessageView }
  | { type: "message_end"; message: MessageView }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args?: unknown }
  | { type: "tool_execution_update"; toolCallId: string; toolName: string; partial: ToolOutputView }
  | {
      type: "tool_execution_end";
      toolCallId: string;
      toolName: string;
      result: ToolOutputView;
      isError: boolean;
    }
  | {
      type: "retry_start";
      /** 第几次尝试（从 1 起，含首次）。 */
      attempt: number;
      /** 策略允许的总尝试次数（含首次）。 */
      maxAttempts: number;
      /** 即将等待的退避时长（毫秒）。 */
      delayMs: number;
      /** 触发重发的原因（核心侧的错误文案）。 */
      cause: string;
    }
  | { type: "compaction_start" }
  | { type: "compaction_failed"; message: string }
  | {
      type: "compaction_end";
      summary: string;
      replaced: number;
      /** 产出它的压缩策略名（诊断用，如 "llm-summarize"）。 */
      strategy?: string;
      /** 压缩前后整段历史的 token 估算（显示省了多少）。 */
      tokensBefore?: number;
      tokensAfter?: number;
    };

export interface SessionEventMeta {
  agentName: string;
  sessionId: string;
  runId: number;
}

/**
 * 宿主事件载荷。**所有**事件都带身份 envelope（agentName / sessionId / runId）——
 * 曾经容忍过「裸事件」的旧宿主形状，2026-10-05 随兼容层一起删除；两个宿主
 * （Tauri / Web）与演示模式都只发 envelope。
 */
export interface AgentEventPayload extends SessionEventMeta {
  event: AgentEvent;
}

export type SessionStatsPayload = SessionEventMeta & { stats: SessionStatsView };

export interface SessionErrorPayload extends SessionEventMeta {
  message: string;
}

/** 压缩换会话（RuntimeEvent::SessionSwitched）。
 *
 * envelope 的 `sessionId` 是**切换前**的 id（前端此刻的身份还是旧的）；新 id 在
 * `toSessionId` 里，收到后应把身份切过去。 */
export interface SessionSwitchedPayload extends SessionEventMeta {
  toSessionId: string;
  /** 原会话是否已移入归档。 */
  archived: boolean;
}

export function eventMatchesSession(
  meta: SessionEventMeta,
  agentName: string,
  identity: { sessionId: string; runId?: number } | null,
): boolean {
  if (meta.agentName !== agentName) return false;
  if (!identity) return true;
  if (meta.sessionId !== identity.sessionId) return false;
  return identity.runId == null || meta.runId >= identity.runId;
}

export function eventMatchesRun(
  meta: SessionEventMeta,
  agentName: string,
  identity: { sessionId: string; runId?: number } | null,
  settledRunId: number | null,
  ignoreEvents = false,
): boolean {
  if (ignoreEvents || !eventMatchesSession(meta, agentName, identity)) return false;
  if (identity?.runId != null && meta.runId < identity.runId) return false;
  return meta.runId !== settledRunId;
}

export type EntryStatus = "error" | "aborted" | "tool-error";

export interface ChatEntry {
  key: string;
  role: MessageView["role"];
  text: string;
  images?: UserImage[];
  /** 工具结果里的图片（MCP / browser 等），与用户附件分开存放。 */
  toolImages?: UserImage[];
  thinking?: string;
  toolName?: string;
  toolCallId?: string;
  toolArgs?: unknown;
  toolDetails?: unknown;
  isError?: boolean;
  status?: EntryStatus;
  errorMessage?: string;
  errorKind?: AssistantErrorKind;
  stopReason?: string;
  usage?: UsageView;
  durationMs?: number;
  streaming?: boolean;
  toolRunning?: boolean;
  /** 消息创建时间（毫秒），实时条目取本地接收时间。 */
  timestamp?: number;
  /** 尚未被后端历史快照确认的本地/实时条目。 */
  transient?: boolean;
  /** 系统级条目（上下文压缩 / 请求重试 / 后台任务通知），不走常规 assistant 渲染。 */
  kind?: "compaction" | "retry" | "background";
  /** compaction 摘要正文（折叠展示）。 */
  summary?: string;
  /** 后台任务通知的结构化视图（kind === "background" 时存在）。 */
  background?: BackgroundResultView;
}


export interface ChatState {
  entries: ChatEntry[];
  stats: SessionStatsView | null;
  running: boolean;
  activeAssistantKey: string | null;
  hydrated: boolean;
  liveEventSeen: boolean;
  /** 进行中的压缩条目 key（compaction_start → compaction_end 之间）。 */
  activeCompactionKey: string | null;
}

export type ChatAction =
  | {
      type: "hydrate";
      messages: MessageView[];
      stats: SessionStatsView | null;
      running: boolean;
    }
  | { type: "submit_user"; key: string; text: string; images?: UserImage[] }
  | { type: "event"; event: AgentEvent; key: string }
  | { type: "stats"; stats: SessionStatsView }
  | { type: "running"; running: boolean }
  | { type: "reject_user"; key: string; running?: boolean };

export const INITIAL_CHAT_STATE: ChatState = {
  entries: [],
  stats: null,
  running: false,
  activeAssistantKey: null,
  hydrated: false,
  liveEventSeen: false,
  activeCompactionKey: null,
};

/** 显示判空时忽略 U+200B 占位符；不改写原始正文中的字符。 */
export function hasVisibleText(text: string): boolean {
  return text.replace(/\u200b/g, "").trim().length > 0;
}

/** 最新用户消息之后尚无有效响应；空的 message_start 不代表模型已经开始输出。 */
export function isAwaitingResponse(state: ChatState): boolean {
  if (!state.running) return false;
  for (let index = state.entries.length - 1; index >= 0; index--) {
    const entry = state.entries[index];
    if (entry.role === "user") return true;
    if (entry.kind || entry.role === "toolResult" || entry.toolCallId
      || hasVisibleText(entry.text) || entry.thinking?.trim()
      || entry.status || entry.stopReason || entry.errorMessage) return false;
  }
  return false;
}

export function messageStatus(message: MessageView): EntryStatus | undefined {
  if (message.role === "toolResult" && message.isError) return "tool-error";
  if (message.role !== "assistant") return undefined;
  if (message.stopReason === "aborted") return "aborted";
  if (message.errorMessage || message.stopReason === "error") return "error";
  return undefined;
}

export function messageText(message: MessageView): string {
  let text = "";
  if (typeof message.content === "string") {
    text = message.content;
  } else if (Array.isArray(message.content)) {
    // toolCall 块不产出正文占位符：工具调用由正文的标签行与右栏详情承载
    text = message.content
      .map((content) => {
        if (content.type === "text" || content.type === "toolResultText") return content.text;
        return "";
      })
      .join("");
  }
  if (text) return text;
  if (message.errorMessage) return `⚠ ${message.errorMessage}`;
  if (message.stopReason === "aborted") return "■ Aborted";
  if (message.stopReason === "error") return "⚠ Agent returned an error";
  return "";
}

export function messageThinking(message: MessageView): string | undefined {
  if (Array.isArray(message.content)) {
    const thinking = message.content
      .map((content) => (content.type === "thinking" ? content.thinking : ""))
      .join("");
    return thinking || undefined;
  }
  return undefined;
}

export function toolOutputText(result: ToolOutputView | undefined, fallback: string): string {
  const text = result?.content
    .map((content) => (content.type === "text" ? content.text : ""))
    .filter(Boolean)
    .join("\n");
  return text || fallback;
}

/** 工具结果里的图片（data URI 由渲染层拼）。 */
export function toolOutputImages(result: ToolOutputView | undefined): UserImage[] | undefined {
  const images = result?.content
    .filter((content): content is Extract<ToolResultContentView, { type: "image" }> => content.type === "image")
    .map(({ data, mimeType }) => ({ data, mimeType }));
  return images?.length ? images : undefined;
}

function firstToolCallId(message: MessageView): string | undefined {
  if (Array.isArray(message.content)) {
    for (const block of message.content) {
      if (block.type === "toolCall") return block.id;
    }
  }
  return undefined;
}

/** 历史里的「压缩摘要」消息：回放出的首条 User 消息就是它（见 Rust 侧
 * `session::summary_message`）。重开会话时把它还原成折叠条目，而不是一条
 * 裸露的用户气泡。 */
function extractCompactionSummary(message: MessageView): string | null {
  if (message.role !== "user" || typeof message.content !== "string") return null;
  const match = /^<compaction summary>\n([\s\S]*?)\n<\/compaction summary>\s*$/.exec(
    message.content,
  );
  const summary = match?.[1]?.trim();
  return summary ? summary : null;
}

/** 消息到界面的基础字段投影；流式与终态更新共用。 */
function messageFields(message: MessageView) {
  const status = messageStatus(message);
  return {
    role: message.role,
    text: messageText(message),
    images: message.role === "user" && Array.isArray(message.content) ? message.content.filter((part): part is Extract<MessageContentView, { type: "image" }> => part.type === "image").map(({ data, mimeType }) => ({ data, mimeType })) : undefined,
    toolImages: message.role === "toolResult" && Array.isArray(message.content) ? message.content.filter((part): part is Extract<MessageContentView, { type: "image" }> => part.type === "image").map(({ data, mimeType }) => ({ data, mimeType })) : undefined,
    thinking: messageThinking(message),
    toolName: message.toolName,
    toolDetails: message.role === "toolResult" ? message.details : undefined,
    // 纯工具调用的助手消息正文为空，用首个调用 ID 充当去重/水合匹配的判别符
    toolCallId: message.toolCallId ?? firstToolCallId(message),
    isError: message.isError || status !== undefined,
    status,
    errorMessage: message.errorMessage ?? undefined,
    errorKind: message.errorKind ?? undefined,
    stopReason: message.stopReason,
    usage: message.usage,
    durationMs: message.durationMs ?? undefined,
    timestamp: message.timestamp,
  };
}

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

function sameImages(left: UserImage[] = [], right: UserImage[] = []): boolean {
  return left.length === right.length && left.every((image, index) => image.data === right[index].data && image.mimeType === right[index].mimeType);
}

/** 消息投影：同一条消息在去重比较中只计算一次，避免逐条目重建文本与图片。 */
type MessageProjection = ReturnType<typeof messageFields>;

function sameMessage(left: ChatEntry, expected: MessageProjection): boolean {
  return left.role === expected.role
    && (expected.role !== "assistant" || left.timestamp == null || expected.timestamp == null
      || left.timestamp === expected.timestamp)
    && left.toolCallId === expected.toolCallId
    && left.text === expected.text
    && sameImages(left.images, expected.images)
    && left.thinking === expected.thinking
    && left.stopReason === expected.stopReason
    && left.errorMessage === expected.errorMessage
    && left.errorKind === expected.errorKind;
}

function updateAssistantEntry(entry: ChatEntry, message: MessageView, streaming: boolean): ChatEntry {
  const fields = messageFields(message);
  return {
    ...entry,
    ...fields,
    // 完成消息是权威快照，不能把已丢弃的 thinking / 半截工具身份带进终态。
    thinking: fields.thinking ?? (streaming ? entry.thinking : undefined),
    toolCallId: fields.toolCallId ?? (streaming ? entry.toolCallId : undefined),
    timestamp: streaming ? entry.timestamp ?? fields.timestamp : fields.timestamp ?? entry.timestamp,
    streaming,
    transient: true,
  };
}

function mergeToolMessageEntry(entry: ChatEntry, message: MessageView): ChatEntry {
  const next = entryFromMessage(message, entry.key, true);
  return {
    ...entry,
    ...next,
    toolName: next.toolName ?? entry.toolName,
    toolCallId: next.toolCallId ?? entry.toolCallId,
    toolArgs: entry.toolArgs,
    toolDetails: next.toolDetails ?? entry.toolDetails,
    toolRunning: false,
    transient: true,
  };
}

/** 把 toolResult 消息并入已有的 `tool-<id>` 条目；没有对应条目时返回 null。 */
function mergeToolResultEntry(state: ChatState, message: MessageView): ChatState | null {
  if (message.role !== "toolResult" || !message.toolCallId) return null;
  const toolKey = `tool-${message.toolCallId}`;
  if (!state.entries.some((entry) => entry.key === toolKey)) return null;
  return {
    ...state,
    entries: state.entries.map((entry) => (
      entry.key === toolKey ? mergeToolMessageEntry(entry, message) : entry
    )),
  };
}

/** 工具事件按 key 替换已有条目，缺失时追加；只扫描一次。 */
function upsertToolEntry(
  state: ChatState,
  key: string,
  build: (existing: ChatEntry | undefined) => ChatEntry,
): ChatState {
  const index = state.entries.findIndex((entry) => entry.key === key);
  const entry = build(index < 0 ? undefined : state.entries[index]);
  const entries = state.entries.slice();
  if (index < 0) entries.push(entry);
  else entries[index] = { ...entries[index], ...entry };
  return { ...state, entries };
}

function mergeHydratedEntries(state: ChatState, messages: MessageView[]): ChatEntry[] {
  const calls = new Map<string, { name: string; args: unknown }>();
  const merged = messages.map((message, index) => {
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block.type === "toolCall") calls.set(block.id, { name: block.name, args: block.arguments });
      }
    }
    const entry = entryFromMessage(message, `restored-${index}`);
    const call = message.toolCallId ? calls.get(message.toolCallId) : undefined;
    if (entry.role === "toolResult" && call && call.name === message.toolName) entry.toolArgs = call.args;
    return entry;
  });
  const established = state.entries.filter((entry) => !entry.transient);
  const anchors = new Map<string, number>();
  function acknowledge(index: number, entry: ChatEntry): void {
    merged[index] = {
      ...merged[index],
      key: entry.key,
      toolArgs: merged[index].toolArgs ?? entry.toolArgs,
      toolDetails: merged[index].toolDetails ?? entry.toolDetails,
      toolImages: merged[index].toolImages ?? entry.toolImages,
    };
  }
  // 原有持久化前缀仍相同时，保留 key 与工具详情；变化的历史由新快照决定。
  established.forEach((entry, index) => {
    if (merged[index] && hydratedEntryMatches(merged[index], entry)) {
      acknowledge(index, entry);
      anchors.set(entry.key, index);
    }
  });
  const earliestMatch = state.hydrated
    ? state.entries.filter((entry) => !entry.transient && !entry.kind).length
    : 0;
  let searchEnd = merged.length - 1;
  let before = merged.length;
  const unmatched = new Map<number, ChatEntry[]>();

  for (let index = state.entries.length - 1; index >= 0; index -= 1) {
    const liveEntry = state.entries[index];
    if (!liveEntry.transient) {
      before = anchors.get(liveEntry.key) ?? before;
      continue;
    }
    let match = -1;
    for (let candidate = Math.min(searchEnd, before - 1); candidate >= earliestMatch; candidate -= 1) {
      if (hydratedEntryMatches(merged[candidate], liveEntry)) {
        match = candidate;
        break;
      }
    }
    if (match >= 0) {
      acknowledge(match, liveEntry);
      searchEnd = match - 1;
      before = match;
    } else {
      const entries = unmatched.get(before) ?? [];
      entries.push(liveEntry);
      unmatched.set(before, entries);
    }
  }

  // 瞬时提示留在后续已确认消息之前，不能在水合后全部挪到时间线末尾。
  const result: ChatEntry[] = [];
  for (let index = 0; index <= merged.length; index += 1) {
    result.push(...(unmatched.get(index)?.reverse() ?? []));
    if (index < merged.length) result.push(merged[index]);
  }
  return result;
}

function hydratedEntryMatches(left: ChatEntry, right: ChatEntry): boolean {
  if (left.role !== right.role) return false;
  if (left.role === "assistant" && left.timestamp != null && right.timestamp != null
    && left.timestamp !== right.timestamp) return false;
  if (left.toolCallId !== undefined || right.toolCallId !== undefined) {
    return left.toolCallId !== undefined && left.toolCallId === right.toolCallId;
  }
  return sameEntryContent(left, right);
}
function sameEntryContent(left: ChatEntry, right: ChatEntry): boolean {
  return left.role === right.role
    && left.text === right.text
    && sameImages(left.images, right.images)
    && left.stopReason === right.stopReason
    && left.errorMessage === right.errorMessage
    && left.errorKind === right.errorKind;
}

// ============ 渲染分组：连续的工具调用 / thinking 折叠为一行标签 ============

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
function finishRunningEntries(entries: ChatEntry[]): ChatEntry[] {
  return entries.flatMap((entry) => {
    if (entry.role === "assistant" && entry.streaming) {
      return [{
        ...entry,
        text: entry.text ? `${entry.text}\n■ Aborted` : "■ Aborted",
        isError: true,
        status: entry.status ?? "aborted",
        streaming: false,
        transient: true,
      }];
    }
    if (entry.toolRunning) {
      return [{
        ...entry,
        text: `✕ ${entry.toolName ?? "Tool"} aborted`,
        isError: true,
        status: "aborted",
        toolRunning: false,
        transient: true,
      }];
    }
    return [entry];
  });
}

/**
 * 把一条已经完成的消息并入当前时间线。
 *
 * `agent_end.messages` 是切换视图期间丢失流事件时的最后兜底；正常收到
 * `message_end` 时也走同一条路径，保证两种入口的去重与工具条目合并规则一致。
 */
function applyCompletedMessage(state: ChatState, message: MessageView, key: string): ChatState {
  if (message.role === "assistant") {
    const expected = messageFields(message);
    if (state.entries.some((entry) => entry.key !== state.activeAssistantKey && sameMessage(entry, expected))) {
      return state;
    }
    const assistantKey = state.activeAssistantKey ?? key;
    const exists = state.entries.some((entry) => entry.key === assistantKey);
    return {
      ...state,
      entries: exists
        ? state.entries.map((entry) => (
          entry.key === assistantKey ? updateAssistantEntry(entry, message, false) : entry
        ))
        : [...state.entries, {
          ...entryFromMessage(message, assistantKey, true),
          streaming: false,
        }],
      activeAssistantKey: null,
    };
  }

  return appendMessage(state, message, key);
}

/** Append a completed non-assistant message unless it is already present. */
function appendMessage(state: ChatState, message: MessageView, key: string): ChatState {
  const merged = mergeToolResultEntry(state, message);
  if (merged) return merged;
  const expected = messageFields(message);
  if (state.entries.some((entry) => sameMessage(entry, expected))) return state;
  return {
    ...state,
    entries: [...state.entries, entryFromMessage(message, key, true)],
  };
}

/** Close an interrupted compaction without claiming it succeeded. */
function finishCompaction(entries: ChatEntry[], key: string | null, message?: string): ChatEntry[] {
  if (!key) return entries;
  return entries.map(entry => entry.key === key && entry.kind === "compaction"
    ? { ...entry, text: message ? "Context compaction failed" : "Compaction incomplete", errorMessage: message, status: "error" as const, transient: false }
    : entry);
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "hydrate":
      return {
        ...state,
        entries: finishCompaction(mergeHydratedEntries(state, action.messages), action.running ? null : state.activeCompactionKey),
        stats: state.stats ?? action.stats,
        running: state.liveEventSeen ? state.running : action.running,
        hydrated: true,
        activeCompactionKey: action.running ? state.activeCompactionKey : null,
      };
    case "submit_user":
      return {
        ...state,
        entries: [...state.entries, {
          key: action.key,
          role: "user",
          text: action.text,
          images: action.images,
          timestamp: Date.now(),
          transient: true,
        }],
        running: true,
        liveEventSeen: true,
      };
    case "event": {
      state = state.liveEventSeen ? state : { ...state, liveEventSeen: true };
      const event = action.event;
      switch (event.type) {
        case "agent_start":
          return { ...state, running: true };
        case "agent_end": {
          // 切换会话期间可能只收到 agent_end，不能让它把一个空时间线直接
          // 结算掉；把运行循环带回来的完整消息先合并，再结束 transient 状态。
          const messages = event.messages ?? [];
          const lastAssistant = messages.map(message => message.role).lastIndexOf("assistant");
          // active 槽位只在补回早期消息时悬挂；索引随键变化局部维护，避免每条
          // 消息都对全表 findIndex。
          let activeKey = state.activeAssistantKey;
          let activeIndex = activeKey == null ? -1 : state.entries.findIndex(entry => entry.key === activeKey);
          const recovered = messages.reduce((current, message, index) => {
            if (current.activeAssistantKey !== activeKey) {
              activeKey = current.activeAssistantKey;
              activeIndex = activeKey == null ? -1 : current.entries.findIndex(entry => entry.key === activeKey);
            }
            const active = activeIndex >= 0 ? current.entries[activeIndex] : undefined;
            // 补回漏掉的早期消息时，不能把正在流式显示的末条回复槽位消耗掉。
            // 新宿主时间戳贯穿消息生命周期；旧宿主无稳定时间戳时由末条助手兜底。
            if (active && index !== lastAssistant
              && (active.timestamp == null || message.timestamp !== active.timestamp)) {
              const next = applyCompletedMessage({ ...current, activeAssistantKey: null }, message, `${action.key}-rec-${index}`);
              const added = next.entries.length - current.entries.length;
              if (added > 0) {
                const entries = [...next.entries.slice(0, activeIndex), ...next.entries.slice(current.entries.length),
                  ...next.entries.slice(activeIndex, current.entries.length)];
                // 新条目插在 active 槽位之前，active 条目整体后移。
                activeIndex += added;
                return { ...next, entries, activeAssistantKey: current.activeAssistantKey };
              }
              return { ...next, entries: next.entries, activeAssistantKey: current.activeAssistantKey };
            }
            return applyCompletedMessage(current, message, `${action.key}-rec-${index}`);
          }, state);
          return {
            ...recovered,
            entries: finishCompaction(finishRunningEntries(recovered.entries), recovered.activeCompactionKey),
            running: false,
            activeAssistantKey: null,
            activeCompactionKey: null,
          };
        }
        case "message_start": {
          const message = event.message;
          if (message.role !== "assistant") {
            return appendMessage(state, message, action.key);
          }
          const active = state.activeAssistantKey
            ? state.entries.find((entry) => entry.key === state.activeAssistantKey)
            : undefined;
          if (active?.streaming) {
            return {
              ...state,
              entries: state.entries.map((entry) => (
                entry.key === active.key ? updateAssistantEntry(entry, message, true) : entry
              )),
              running: true,
            };
          }
          return {
            ...state,
            entries: [...state.entries, {
              ...entryFromMessage(message, action.key, true),
              text: "",
              streaming: true,
            }],
            activeAssistantKey: action.key,
            running: true,
          };
        }
        case "message_update": {
          const message = event.message;
          if (message.role !== "assistant") return state;
          const key = state.activeAssistantKey ?? action.key;
          const exists = state.entries.some((entry) => entry.key === key);
          return {
            ...state,
            entries: exists
              ? state.entries.map((entry) => (
                entry.key === key ? updateAssistantEntry(entry, message, true) : entry
              ))
              : [...state.entries, {
                ...entryFromMessage(message, key, true),
                streaming: true,
              }],
            activeAssistantKey: key,
            running: true,
          };
        }
        case "message_end": {
          const message = event.message;
          return applyCompletedMessage(state, message, action.key);
        }
        case "tool_execution_start": {
          const key = `tool-${event.toolCallId}`;
          return {
            ...upsertToolEntry(state, key, (existing) => ({
              key,
              role: "toolResult",
              text: `⚙ ${event.toolName} running…`,
              toolName: event.toolName,
              toolCallId: event.toolCallId,
              toolArgs: event.args ?? existing?.toolArgs,
              timestamp: existing?.timestamp ?? Date.now(),
              toolRunning: true,
              transient: true,
            })),
            running: true,
          };
        }
        case "tool_execution_update": {
          const key = `tool-${event.toolCallId}`;
          const partialText = toolOutputText(event.partial, "");
          if (!partialText) return state;
          return upsertToolEntry(state, key, (existing) => ({
            key,
            role: "toolResult",
            text: `⚙ ${event.toolName}\n${partialText}`,
            toolName: event.toolName,
            toolCallId: event.toolCallId,
            toolArgs: existing?.toolArgs,
            toolDetails: event.partial.details ?? existing?.toolDetails,
            toolImages: toolOutputImages(event.partial) ?? existing?.toolImages,
            toolRunning: true,
            transient: true,
          }));
        }
        case "tool_execution_end": {
          const key = `tool-${event.toolCallId}`;
          return upsertToolEntry(state, key, (existing) => ({
            key,
            role: "toolResult",
            text: event.isError
              ? `✕ ${toolOutputText(event.result, "Tool execution failed")}`
              : `⚙ ${event.toolName}`,
            toolName: event.toolName,
            toolCallId: event.toolCallId,
            toolArgs: existing?.toolArgs,
            toolDetails: event.result.details ?? existing?.toolDetails,
            toolImages: toolOutputImages(event.result) ?? existing?.toolImages,
            isError: event.isError,
            status: event.isError ? "tool-error" : undefined,
            toolRunning: false,
            transient: true,
          }));
        }

        case "retry_start": {
          // 失败的那次尝试只会渲染出工具调用块（正文一旦出现核心侧就不会重发），
          // 所以这里把流式条目整条丢掉，再补一行「重试中」提示。
          const dropped = state.activeAssistantKey;
          const retries = Math.max(0, event.maxAttempts - 1);
          return {
            ...state,
            entries: [
              ...state.entries.filter((entry) => entry.key !== dropped),
              {
                key: action.key,
                role: "assistant",
                kind: "retry",
                transient: true,
                text: `↻ Retrying in ${formatRetryDelay(event.delayMs)} (${event.attempt}/${retries}) · ${event.cause}`,
                timestamp: Date.now(),
              },
            ],
            activeAssistantKey: null,
            activeCompactionKey: state.activeCompactionKey,
            running: true,
          };
        }

        case "compaction_start":
          return {
            ...state,
            entries: [
              ...state.entries,
              {
                key: action.key,
                role: "assistant",
                kind: "compaction",
                text: "♻ Compacting context…",
                timestamp: Date.now(),
                transient: true,
              },
            ],
            running: true,
            activeCompactionKey: action.key,
          };
        case "compaction_failed": {
          const key = state.activeCompactionKey;
          return {
            ...state,
            entries: key ? finishCompaction(state.entries, key, event.message)
              : [...state.entries, { key: action.key, role: "assistant", kind: "compaction", text: "Context compaction failed", status: "error", errorMessage: event.message, timestamp: Date.now() }],
            activeCompactionKey: null,
          };
        }
        case "compaction_end": {
          const pendingKey = state.activeCompactionKey;
          // 正文说清「做了什么、省了多少」：压缩是最容易被误认为「丢消息」的动作，
          // 把策略与前后 token 摆出来，用户能判断要不要继续。
          const saved =
            event.tokensBefore != null && event.tokensAfter != null
              ? `: ${formatTokens(event.tokensBefore)} → ${formatTokens(event.tokensAfter)} tok`
                + (event.tokensBefore > 0
                  ? ` (about ${Math.round(event.tokensAfter / event.tokensBefore * 100)}% retained)`
                  : "")
              : "";
          const edited = event.strategy === "agent-edit";
          const nextEntry: ChatEntry = {
            key: pendingKey ?? action.key,
            role: "assistant",
            kind: "compaction",
            text: edited
              ? event.replaced > 0
                ? `✂ Edited context: ${event.replaced} item(s) cleared or removed${saved}`
                : `✂ Edited context${saved}`
              : event.replaced > 0
                ? `♻ Compacted context: ${event.replaced} older messages merged into the summary${saved}`
                : `♻ Compacted context${saved}`,
            summary: event.summary,
            timestamp: Date.now(),
          };
          return {
            ...state,
            entries: pendingKey
              ? state.entries.map((entry) => (entry.key === pendingKey ? nextEntry : entry))
              : [...state.entries, nextEntry],
            activeCompactionKey: null,
          };
        }

        case "turn_start":
        case "turn_end":
          return state;
      }
    }
    case "stats":
      return { ...state, stats: action.stats };
    case "running":
      return { ...state, running: action.running };
    case "reject_user":
      return {
        ...state,
        entries: state.entries.filter((entry) => entry.key !== action.key),
        running: action.running ?? false,
      };
  }
}

let fallbackId = 0;

export function createEntryKey(prefix: string): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `${prefix}-${uuid}`;
  fallbackId += 1;
  return `${prefix}-${fallbackId}`;
}
