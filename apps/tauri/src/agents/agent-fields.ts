import type { PermissionsConfig, PromptScope, SandboxMode } from "../types";

/** systemPrompt 四档在 UI 里的文案键（配置页与概览右栏共用）。 */
export const PROMPT_SCOPE_KEYS: Record<PromptScope, string> = {
  both: "agents.promptScopeBoth",
  agent: "agents.promptScopeAgent",
  workspace: "agents.promptScopeWorkspace",
  none: "agents.promptScopeNone",
};

export const DEFAULT_TOOLS = ["read", "write", "edit", "bash", "memory", "notebook"] as const;

/**
 * 2026-10-31 退役：搜索统一走 bash（`rg` 优先，`grep -rn` 兜底）。
 * 旧 agent.json 的 `permissions.tools` 里可能还留着这两个名字；它们在 UI 里
 * 没有开关，保存时由 `permissionsFromFields` 剔除（一次性迁移）。
 *
 * 2026-11-21 退役：`create_agent`（模型创建持久 Agent）——配置只由用户创建，
 * 模型只能 inline 派生或引用既有 Agent（run_agent）。旧白名单残留名字同样
 * 在保存时剔除。
 *
 * 2026-12-02 退役：forum 工具（论坛已从宿主剥离）。旧 Agent 白名单里可能
 * 还留着它们，保存时一次性剔除；服务端 `KNOWN_TOOLS` 已不再接受这些名字。
 */
const RETIRED_TOOLS = ["glob", "grep", "create_agent", "forum_list", "forum_read", "forum_post", "forum_reply"] as const;

export const KNOWN_TOOLS = [
  ...DEFAULT_TOOLS,
  "run_agent",
  "read_agent",
  "submit_background_task",
  "query_background_tasks",
  "manage_background_task",
  "session_search",
  "browser",
] as const;


export function permissionsFromFields(tools: string[], sandbox: SandboxMode): PermissionsConfig {
  return {
    tools: tools.filter(
      (tool) => !(RETIRED_TOOLS as readonly string[]).includes(tool),
    ),
    sandbox,
  };
}
