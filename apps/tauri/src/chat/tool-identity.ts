//! 工具名的展示身份：MCP 工具注册名是 `mcp__<server>__<tool>`，直接铺在时间线
//! 和右栏里既长又不可读。这里只做**展示**层面的拆分，不改注册名 —— 会话条目、
//! 统计分组与供应商请求仍使用原始 `toolName`。
//!
//! 注意：宿主在名字含 `__`、首尾下划线或超长时会追加 `_<8 位 hash>`（见
//! `pipi-core/src/mcp/tool.rs` 的 `wire_name`）。那种名字无法无损还原，解析器
//! 直接回退原文，宁可不拆分也不展示错位的信息。

export interface ToolIdentity {
  kind: "mcp" | "builtin";
  /** 原始注册名（`entry.toolName`）。 */
  raw: string;
  /** MCP 服务器名（`kind === "mcp"` 时存在）。 */
  server?: string;
  /** MCP 工具名（`kind === "mcp"` 时存在）。 */
  tool?: string;
  /** 完整展示名：MCP 为 `server / tool`，内置工具为原文。 */
  display: string;
  /** 短展示名：MCP 为工具名，内置工具为原文。 */
  short: string;
}

const MCP_PREFIX = "mcp__";
const HASH_SUFFIX = /_[0-9a-f]{8}$/;

export function parseToolName(name: string): ToolIdentity {
  if (!name.startsWith(MCP_PREFIX)) {
    return { kind: "builtin", raw: name, display: name, short: name };
  }
  const rest = name.slice(MCP_PREFIX.length);
  const delimiter = rest.indexOf("__");
  if (delimiter <= 0) {
    return { kind: "builtin", raw: name, display: name, short: name };
  }
  const server = rest.slice(0, delimiter);
  const tool = rest.slice(delimiter + 2);
  if (
    !tool
    || HASH_SUFFIX.test(name)
    || tool.includes("__")
    || server.endsWith("_")
    || tool.startsWith("_")
  ) {
    return { kind: "builtin", raw: name, display: name, short: name };
  }
  return {
    kind: "mcp",
    raw: name,
    server,
    tool,
    display: `${server} / ${tool}`,
    short: tool,
  };
}
