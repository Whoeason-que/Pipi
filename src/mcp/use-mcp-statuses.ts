// MCP 状态加载：`mcp_status` 是只读的（不会主动拉起服务器），所以进入页面时
// 对声明了服务器的 Agent 并发拉一次。连接状态本身只会在会话启动/运行后变化，
// 页面提供手动刷新；保存配置后由 Agent 列表变化触发重载。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatRuntimeError } from "../chat-runtime";
import { invoke } from "../platform";
import type { AgentDefinition, McpServerStatusView } from "../types";

export function useMcpStatuses(
  agents: AgentDefinition[],
  active: boolean,
  onError: (message: string) => void,
) {
  const [statuses, setStatuses] = useState<Record<string, McpServerStatusView[]>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const agentsRef = useRef(agents);
  agentsRef.current = agents;

  const load = useCallback(async (only?: string) => {
    const targets = agentsRef.current.filter(
      (agent) => agent.mcpServers.length > 0 && (!only || agent.name === only),
    );
    if (!only && targets.length === 0) {
      setStatuses({});
      setError(null);
      return;
    }
    const requestId = ++requestRef.current;
    setLoading(true);
    try {
      const rows = await Promise.all(
        targets.map(async (agent) => {
          try {
            const values = await invoke("mcp_status", { agentName: agent.name });
            return [agent.name, values, null] as const;
          } catch (errorValue) {
            return [agent.name, null, formatRuntimeError(errorValue)] as const;
          }
        }),
      );
      if (requestId !== requestRef.current) return;
      setStatuses((previous) => {
        const next = only ? { ...previous } : {};
        for (const [name, values] of rows) {
          if (values) next[name] = values;
        }
        return next;
      });
      const failure = rows.find(([, , message]) => message)?.[2] ?? null;
      setError(failure);
      if (failure) onError(failure);
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }, [onError]);

  // Agent 列表每次 refresh 都是新数组；只有「谁声明了哪些服务器」变了才重载，
  // 避免会话列表刷新顺带打一遍 mcp_status。
  const agentSignature = useMemo(
    () => agents
      .map((agent) => `${agent.name}\u0000${JSON.stringify(agent.mcpServers)}`)
      .join("\u0001"),
    [agents],
  );

  useEffect(() => {
    if (active) void load();
    // load 通过 agentsRef 读取最新列表；签名变化才是重载信号。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, agentSignature, load]);

  return { statuses, loading, error, refresh: load };
}
