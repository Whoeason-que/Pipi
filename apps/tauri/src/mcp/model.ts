//! MCP 配置页的表单模型：`McpServer` ⇄ 草稿 + 客户端校验。
//!
//! 草稿只存在于前端：保存仍然走 `save_agent`（整份 agent.json），校验的最终
//! 权威在宿主（名称非空唯一）。这里先挡住明显的输入错误，让「测试连接」不必
//! 先保存一份坏配置。

import type { McpServer, SandboxMode } from "../types";

export interface EnvRow {
  key: string;
  value: string;
}

export interface McpServerDraft {
  name: string;
  command: string;
  /** 一行一个参数（空行忽略）。 */
  argsText: string;
  envRows: EnvRow[];
  enabled: boolean;
  /** 是否覆盖 Agent 的沙箱档位；关闭时 `sandbox` 为 null（跟随 Agent）。 */
  sandboxOverride: boolean;
  sandbox: SandboxMode;
  /** 秒；空串 = 缺省（宿主默认 60s / 20s）。 */
  timeoutSeconds: string;
  startupTimeoutSeconds: string;
  parallelCalls: boolean;
}

export type DraftProblem =
  | "name"
  | "command"
  | "envKey"
  | "envDuplicate"
  | "timeout";

export function emptyServerDraft(agentSandbox: SandboxMode): McpServerDraft {
  return {
    name: "",
    command: "",
    argsText: "",
    envRows: [],
    enabled: true,
    sandboxOverride: false,
    sandbox: agentSandbox,
    timeoutSeconds: "",
    startupTimeoutSeconds: "",
    parallelCalls: false,
  };
}

export function draftFromServer(
  server: McpServer,
  agentSandbox: SandboxMode,
): McpServerDraft {
  return {
    name: server.name,
    command: server.command,
    argsText: server.args.join("\n"),
    envRows: Object.entries(server.env)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => ({ key, value })),
    enabled: server.enabled,
    sandboxOverride: server.sandbox != null,
    sandbox: server.sandbox ?? agentSandbox,
    timeoutSeconds: server.timeoutSeconds != null ? String(server.timeoutSeconds) : "",
    startupTimeoutSeconds:
      server.startupTimeoutSeconds != null ? String(server.startupTimeoutSeconds) : "",
    parallelCalls: Boolean(server.parallelCalls),
  };
}

export function validateDraft(draft: McpServerDraft): DraftProblem | null {
  if (!draft.name.trim()) return "name";
  if (!draft.command.trim()) return "command";
  const seen = new Set<string>();
  for (const row of draft.envRows) {
    const key = row.key.trim();
    if (!key) {
      if (row.value.trim()) return "envKey";
      continue;
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return "envKey";
    if (seen.has(key)) return "envDuplicate";
    seen.add(key);
  }
  for (const value of [draft.timeoutSeconds, draft.startupTimeoutSeconds]) {
    const text = value.trim();
    if (!text) continue;
    const seconds = Number(text);
    if (!Number.isInteger(seconds) || seconds <= 0 || seconds > 3600) return "timeout";
  }
  return null;
}

export function draftToServer(draft: McpServerDraft): McpServer {
  const env: Record<string, string> = {};
  for (const row of draft.envRows) {
    const key = row.key.trim();
    if (key) env[key] = row.value;
  }
  const timeout = draft.timeoutSeconds.trim();
  const startup = draft.startupTimeoutSeconds.trim();
  return {
    name: draft.name.trim(),
    command: draft.command.trim(),
    args: draft.argsText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
    env,
    enabled: draft.enabled,
    sandbox: draft.sandboxOverride ? draft.sandbox : null,
    timeoutSeconds: timeout ? Number(timeout) : undefined,
    startupTimeoutSeconds: startup ? Number(startup) : undefined,
    parallelCalls: draft.parallelCalls,
  };
}

/** 判断两份服务器配置是否一致（用于「有未保存改动」）。 */
export function sameServer(left: McpServer, right: McpServer): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
