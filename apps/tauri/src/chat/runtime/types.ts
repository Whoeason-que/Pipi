import type { SessionStatsView, UserImage } from "../../types.ts";
import type { BackgroundResultView } from "../background-result.ts";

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
