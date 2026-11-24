// 与 Rust 侧类型对齐（serde camelCase）—— 前端共享类型
import type { MessageView } from "./chat-runtime";

type Theme = string;

export type ApiKind = "anthropic-messages" | "openai-completions";

/**
 * 提供商协议的来源（Rust 侧 settings::ApiMode）：
 * `auto`（默认）= 协议由系统按模型目录与运行期实证决定；`manual` = 用户把
 * `ProviderConfig.api` 钉死，系统不改写、也不做换协议协商。
 */
export type ApiMode = "auto" | "manual";

export const API_MODE_LABELS: Record<ApiMode, string> = {
  auto: "Auto",
  manual: "Pinned",
};

export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export const SANDBOX_LABELS: Record<SandboxMode, string> = {
  "read-only": "Read only",
  "workspace-write": "Workspace write",
  "danger-full-access": "Full access",
};

export const API_LABELS: Record<ApiKind, string> = {
  "anthropic-messages": "Anthropic",
  "openai-completions": "OpenAI-compatible",
};

/**
 * 「固定模式不会自动改写」的统一提示文案：目录标注的协议与钉死的协议冲突时，
 * 模型选择器（ModelPicker）与聊天里的换模型弹窗共用同一句。
 */
export function pinnedProtocolHint(conflict: ApiKind, providerApi: ApiKind): string {
  return `The catalog lists this model on the ${API_LABELS[conflict]} protocol, but this provider is pinned to `
    + `${API_LABELS[providerApi]}. Pinned mode never rewrites the protocol; switch to "Auto" to follow the model.`;
}

export interface PermissionsConfig {
  tools: string[];
  sandbox: SandboxMode;
}

export interface McpServer {
  name: string;
  command: string;
  args: string[];
  /** MCP server 的环境变量（值支持 `${VAR}`，从 agent.toml 的 env 取值）。 */
  env: Record<string, string>;
  enabled: boolean;
  /** 启动沙箱档位；缺省跟随 Agent 的 permissions.sandbox。 */
  sandbox?: SandboxMode | null;
  /** 单次工具调用超时（秒），缺省 60。 */
  timeoutSeconds?: number | null;
  /** 握手超时（秒），缺省 20。 */
  startupTimeoutSeconds?: number | null;
  /** 允许同一台服务器的工具并发执行，缺省 false（串行）。 */
  parallelCalls?: boolean;
}

/** 宿主报告的 MCP 服务器连接状态（`mcp_status` 命令）。 */
export interface McpServerStatusView {
  name: string;
  enabled: boolean;
  connected: boolean;
  tools: number;
  declaredTools: string[];
  error?: string | null;
}

/** 一次性连接测试结果（`test_mcp_server` 命令）；`ok: false` 也走成功返回。 */
export interface McpProbeResultView {
  ok: boolean;
  tools: string[];
  error?: string | null;
  elapsedMs: number;
}

export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelConfig {
  id: string;
  name: string;
  api: ApiKind;
  baseUrl: string;
  maxTokens: number;
  contextWindow: number;
  /** 未设置时沿用模型默认思考行为；随模型绑定持久化。 */
  reasoningEffort?: ReasoningEffort | null;
}

export interface AgentDefinition {
  name: string;
  description: string;
  model: string;
  provider?: ModelConfig | null;
  workspace: string | null;
  permissions: PermissionsConfig;
  mcpServers: McpServer[];
  /** 是否归入由 Agent 组合工具创建的 Subagent 分组。 */
  subagent: boolean;
  /** 自动压缩阈值：上下文占用达到模型窗口的这个百分比时压缩（默认 75）。 */
  compactThresholdPercent: number;
  /** 可选：压缩后上下文目标占本次压缩前估算 token 的百分比。 */
  compactTargetPercent?: number | null;
  /** 系统提示词的取材范围（缺字段 = both）。 */
  systemPrompt: PromptScope;
}

/**
 * Agent 可编辑素材视图（Rust 侧 agents::AgentEditableFiles）：路径来自
 * `agent.toml` 的 `[resources]` 声明，不是硬编码目录。
 */
export interface AgentEditableFiles {
  /** 指令文件的相对路径（按契约声明顺序，界面默认打开第一个）。 */
  instructions: string[];
  /** 记忆文件的相对路径。 */
  memory: string[];
  /** 记忆目录的相对前缀（无尾斜杠），新建记忆文件时拼路径用。 */
  memoryPrefix: string;
}

/**
 * 系统提示词策略（Rust 侧 agents::PromptScope）：决定 Agent 侧 `harness/`
 * 与工作区侧的项目上下文各自是否参与组装。只影响提示词 —— 权限、沙箱与
 * 工具可用性不受影响。
 */
export type PromptScope = "both" | "agent" | "workspace" | "none";

export interface ProviderConfig {
  id: string;
  name: string;
  /** 该条目声明的协议：`apiMode === "auto"` 时是最后回退，`manual` 时是钉死值。 */
  api: ApiKind;
  /** 协议由谁决定（默认 auto：系统按模型目录与运行期实证决定）。 */
  apiMode: ApiMode;
  baseUrl: string;
  envKey?: string | null;
  apiKey?: string | null;
}

/** 压缩行为开关（Rust 侧 settings::CompactionSettings）。 */
export interface CompactionSettings {
  /** 压缩前分叉出新会话（原会话保留为完整记录）。 */
  forkBeforeCompact: boolean;
  /** 兼容旧设置；宿主不再自动归档原会话。 */
  archiveOriginal: boolean;
}

/** 请求失败重发策略（Rust 侧 settings::RetrySettings，可重试错误的分类见核心 retry 模块）。 */
export interface RetrySettings {
  /** 总尝试次数（含首次）：1 = 不重试。 */
  maxAttempts: number;
  /** 退避基数（毫秒）。 */
  baseDelayMs: number;
  /** 退避上限（毫秒）。 */
  maxDelayMs: number;
}

export interface Settings {
  theme: Theme;
  providers: ProviderConfig[];
  defaultProviderId?: string | null;
  compaction: CompactionSettings;
  retry: RetrySettings;
  notifications: NotificationSettings;
}

export interface NotificationSettings {
  desktopEnabled: boolean;
  completed: boolean;
  failed: boolean;
}

// ---- 会话统计（hermes 设计，Rust stats::SessionStats 的序列化）----

export interface SessionStatsView {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  calls: number;
  avgTps?: number;
  avgLatencyS?: number;
  cacheHitPct?: number;
  contextUsed?: number;
  contextMax?: number;
  contextPercent?: number;
}

// ---- Agent 级统计（Rust stats::AgentStats 的序列化）----

export interface StatsTotalsView {
  sessions: number;
  userMessages: number;
  assistantCalls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  toolCalls: number;
  toolErrors: number;
  compactions: number;
  assistantErrors: number;
  aborted: number;
  generationMs: number;
  cost?: number;
  unpricedCalls: number;
}

export interface StatsDayView {
  dayStart: number;
  userMessages: number;
  assistantCalls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  toolCalls: number;
  toolErrors: number;
  assistantErrors: number;
  sessions: number;
  cost?: number;
  unpricedCalls: number;
}

export interface StatsModelView {
  model: string;
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  errors: number;
  cost?: number;
  unpricedCalls: number;
}

// 一天里某个模型的用量（趋势图按模型分色堆叠的数据源）。
export interface StatsModelDayView {
  dayStart: number;
  model: string;
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  errors: number;
  cost?: number;
  unpricedCalls: number;
}

export interface StatsToolView {
  name: string;
  calls: number;
  errors: number;
}

export interface StatsSessionRowView {
  id: string;
  title: string;
  startedAt: number;
  lastActive: number;
  model?: string;
  userMessages: number;
  assistantCalls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  toolCalls: number;
  toolErrors: number;
  compactions: number;
  assistantErrors: number;
  aborted: number;
  cost?: number;
  unpricedCalls: number;
}

export interface AgentStatsView {
  agentName: string;
  generatedAt: number;
  rangeDays?: number;
  totals: StatsTotalsView;
  days: StatsDayView[];
  modelDays: StatsModelDayView[];
  models: StatsModelView[];
  tools: StatsToolView[];
  sessions: StatsSessionRowView[];
  sessionsTruncated: boolean;
}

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

// ---- 技能（av 全局 store 与 Agent 契约；Rust 侧 pipi-venv）----

export type SkillSourceType = "git" | "local";

/** store 里的一条版本记录（同名多版本并存）。 */
export interface SkillVersion {
  contentHash: string;
  source: string;
  sourceType: SkillSourceType;
  reference: string | null;
  revision: string | null;
  skillPath: string | null;
  installedAt: string | null;
  updatedAt: string | null;
  /** 内容目录是否存在（哈希漂移由「校验」判定）。 */
  present: boolean;
}

/** store 里的一个技能（同名多版本聚合）。 */
export interface StoreSkill {
  name: string;
  description: string | null;
  /** 当前版本（最近安装/更新）的哈希。 */
  currentHash: string;
  source: string;
  sourceType: SkillSourceType;
  skillPath: string | null;
  installedAt: string | null;
  versions: SkillVersion[];
}

export interface SkillLibrary {
  storePath: string;
  skills: StoreSkill[];
}

export type AgentSkillStatus = "ready" | "missing" | "broken" | "unresolved" | "filtered";

/** `use` 里一个技能及其解析状态。 */
export interface AgentSkill {
  name: string;
  description: string | null;
  status: AgentSkillStatus;
  contentHash: string | null;
  source: string | null;
  revision: string | null;
  /** 被 only / exclude 过滤时的原因。 */
  filter: string | null;
}

/** store 里可启用（尚未声明）的技能。 */
export interface AvailableSkill {
  name: string;
  description: string | null;
  contentHash: string;
  present: boolean;
  source: string;
  sourceType: SkillSourceType;
  versionCount: number;
}

export interface AgentSkills {
  agentName: string;
  /** 启用/禁用会写入的契约文件（最高声明层；无声明时是 Agent 层的 agent.toml）。 */
  contractPath: string;
  lockPath: string;
  /** 当前 `use` 由谁声明："agent" | "project" | "project-local"。 */
  declaredBy: string | null;
  declaredByPath: string | null;
  agentContractExists: boolean;
  /** 声明落在项目层（覆盖 Agent 层）时为 true。 */
  declaresInProject: boolean;
  declared: AgentSkill[];
  available: AvailableSkill[];
  only: string[] | null;
  exclude: string[] | null;
  sources: string[] | null;
  lockError: string | null;
}

export type SkillVerifyStatus = "ok" | "missing" | "mismatch";

export interface SkillVerify {
  name: string;
  contentHash: string;
  status: SkillVerifyStatus;
  actualHash: string | null;
}

export interface InstalledSkillView {
  name: string;
  contentHash: string;
  source: string;
  sourceType: SkillSourceType;
  skillPath: string | null;
  revision: string | null;
  unchanged: boolean;
}

export interface SkippedSkill {
  path: string;
  reason: string;
}

export interface SkillInstallReport {
  installed: InstalledSkillView[];
  skipped: SkippedSkill[];
  log: string[];
  dryRun: boolean;
}

export interface SkillSyncReport {
  ready: string[];
  installed: string[];
  repaired: string[];
  resolved: string[];
  log: string[];
}

/** 某技能在各个 Agent 上的启用情况（技能库详情用）。 */
export interface SkillUsage {
  agentName: string;
  enabled: boolean;
  status: AgentSkillStatus | null;
  filter: string | null;
  declaredBy: string | null;
}

/** 本地论坛（纯文件版面）的前端视图。字段与 `pipi_protocol::forum` 对齐。 */
export type ThreadStatusView = "open" | "closed" | "unknown";
export type PostViaView = "tool" | "cli" | "web" | "other";

export interface ThreadView {
  id: string;
  title: string;
  author: string;
  created: number;
  tags: string[];
  status: ThreadStatusView;
  pinned: boolean;
}

export interface PostView {
  id: string;
  seq: number;
  author: string;
  created: number;
  via: PostViaView;
  replyTo?: string | null;
  mentions?: string[];
  rootId?: string | null;
  causalityDepth: number;
  body: string;
}

export interface ThreadSummaryView {
  thread: ThreadView;
  postCount: number;
  lastActive: number;
  lastAuthor: string | null;
}

export interface ForumThreadView {
  thread: ThreadView;
  posts: PostView[];
}

export interface SearchHitView {
  threadId: string;
  threadTitle: string;
  postId: string;
  postSeq: number;
  author: string;
  snippet: string;
}
export interface RemoteAccessConfig {
  port: number;
  startWithApp: boolean;
  publicUrl: string;
  tunnelTokenFile: string;
}

export interface RemoteAccessStatus {
  config: RemoteAccessConfig;
  localRunning: boolean;
  tunnelRunning: boolean;
  tunnelConnected: boolean;
  localUrl: string | null;
  connectedClients: number;
  lastError: string | null;
}
