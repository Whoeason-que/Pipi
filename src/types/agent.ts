import type { ModelConfig } from "./provider.ts";

export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export const SANDBOX_LABELS: Record<SandboxMode, string> = {
  "read-only": "Read only",
  "workspace-write": "Workspace write",
  "danger-full-access": "Full access",
};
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

