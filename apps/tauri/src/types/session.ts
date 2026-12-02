import type { MessageView } from "../chat-runtime.ts";
import type { ModelConfig } from "./provider.ts";
import type { SessionStatsView } from "./stats.ts";

export interface SessionSummaryView {
  id: string;
  title: string;
  messageCount: number;
  startedAt: number;
  lastActive: number;
  model?: string;
  /** 一次性子运行的父会话 id；顶层会话没有这个字段（不进侧栏列表）。 */
  parentSessionId?: string;
  /** 分叉来源会话 id（压缩分叉 / 手动分叉）；顶层会话没有这个字段。 */
  forkParentId?: string;
}

/** 右栏 git tree 里的一个提交条目（Rust SessionCommitEntry 的序列化）。 */
export interface SessionCommitEntryView {
  /** 条目 id 的 8 位前缀（只做展示）。 */
  id: string;
  seq: number;
  /** message / compaction / context_edit / model_change / ... */
  kind: string;
}

/** 右栏 git tree 的一条会话提交（一轮一个 commit）。 */
export interface SessionCommitView {
  id: string;
  parentId?: string;
  timestamp: number;
  summary: string;
  turn?: number;
  entries: SessionCommitEntryView[];
  isTip: boolean;
}

/** 旧 JSONL 会话导入 git 的结果（逐条校验、幂等；失败逐条回报）。 */
export interface SessionImportReportView {
  imported: string[];
  skipped: string[];
  failed: Array<{ sessionId: string; reason: string }>;
}

/** child Agent 创建持久会话后，宿主要求刷新该 Agent 的列表。 */
export interface SessionChangedPayload {
  agentName: string;
  sessionId: string;
  runId: number;
}

export interface SessionInfoView {
  agentName: string;
  sessionId: string;
  /** 设置工作台的内存测试会话（不落盘，没有 git 分支载体）。 */
  temporary: boolean;
  running: boolean;
  backgroundTasks?: number;
  runId?: number;
  model?: ModelConfig | null;
  isCustomModel?: boolean;
  permissionMode?: PermissionMode | null;
  activePermissionMode?: PermissionMode | null;
  permissionRevision?: number;
  /** 载入时补写过中断终态（强退/崩溃恢复）：提供「继续」入口。 */
  resumeAvailable?: boolean;
}
export type PermissionMode = "plan" | "ask" | "workspace" | "auto-review" | "full-access";

export interface QuestionAnswer { selectedOption: string | null; text: string }
export interface QuestionRecord {
  questionId: string;
  runId: number;
  question: { question: string; options?: string[]; sync: boolean };
  status: { state: "pending" | "cancelled" | "interrupted" } | { state: "answered" | "delivered"; answer: QuestionAnswer };
}
export interface QuestionsEnvelope {
  agentName: string;
  sessionId: string;
  runId: number;
  revision: number;
  questions: QuestionRecord[];
}
export interface ApprovalRequest {
  approvalId: string;
  owner: { agentName: string; sessionId: string; runId: number };
  toolCallId: string;
  toolName: string;
  arguments: unknown;
  reason: string;
}
export interface ApprovalEnvelope {
  agentName: string;
  sessionId: string;
  runId: number;
  approvalId: string;
  request: ApprovalRequest | null;
}
export type ApprovalDecision = "allow_once" | "deny";

export interface UserImage { data: string; mimeType: string }
export interface QueuedPrompt {
  id: string;
  text: string;
  sendAt: number;
  imageCount?: number;
  questionAnswer?: { questionId: string; answer: QuestionAnswer };
  permissionMode?: PermissionMode | null;
  backgroundResult?: {
    jobId: string;
    kind: "shell" | "agent";
    status: "completed" | "failed";
    command: string;
    targetAgent?: string;
    error?: string;
    output: string;
  };
}
export interface PromptQueueSnapshot {
  revision: number;
  paused: boolean;
  error: string | null;
  messages: QueuedPrompt[];
}
export interface PromptQueueEnvelope {
  agentName: string;
  sessionId: string;
  runId: number;
  queue: PromptQueueSnapshot;
}

export interface SessionSnapshotView {
  queue: PromptQueueSnapshot;
  info: SessionInfoView;
  messages: MessageView[];
  stats: SessionStatsView;
  questions: QuestionRecord[];
  questionsRevision: number;
  approvals: ApprovalRequest[];
}

// ---- 技能（av 全局 store 与 Agent 契约；Rust 侧 pipi-prompt）----

