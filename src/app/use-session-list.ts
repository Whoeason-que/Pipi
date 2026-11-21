import { useCallback, useEffect, useRef, useState } from "react";
import { formatRuntimeError, isAuthSilentError } from "../chat-runtime";
import { useI18n } from "../i18n";
import { invoke } from "../platform";
import type { AgentDefinition, SessionSummaryView } from "../types";

type SessionsByAgent = Record<string, SessionSummaryView[]>;

interface SessionLists {
  sessionsByAgent: SessionsByAgent;
  archivedSessionsByAgent: SessionsByAgent;
}

export interface SessionListState extends SessionLists {
  agents: AgentDefinition[];
  archivedAgents: AgentDefinition[];
  refresh: () => Promise<void>;
  refreshSessions: (names: string[]) => Promise<void>;
  refreshArchived: () => Promise<void>;
  /** 删除 / 归档一个 Agent 后清掉它的会话缓存（避免同名重建后残留旧数据）。 */
  removeAgentSessions: (agentName: string) => void;
  sessionsFor: (agent: AgentDefinition) => SessionSummaryView[];
}

/**
 * Agent 列表、每个 Agent 的会话列表与归档 Agent 的加载。
 *
 * 每个请求带自增编号：旧响应回来时编号已不是最新就丢弃，并发刷新不会把
 * 新数据覆盖回旧状态。`setError` 由调用方传入 safeSetError（对核心的
 * 「运行中」拒绝做可执行化改写）。
 */
export function useSessionList(
  setError: (message: string | null) => void,
): SessionListState {
  const { locale, t } = useI18n();
  const [agents, setAgents] = useState<AgentDefinition[]>([]);
  const [archivedAgents, setArchivedAgents] = useState<AgentDefinition[]>([]);
  const [{ sessionsByAgent, archivedSessionsByAgent }, setSessionLists] = useState<SessionLists>({
    sessionsByAgent: {},
    archivedSessionsByAgent: {},
  });
  // 供 refreshSessions 读取最新 Agent 名单；refresh 同步写入，不等重渲染。
  const agentsRef = useRef<AgentDefinition[]>([]);
  const sessionListRequestRef = useRef(new Map<string, number>());
  const agentRequestRef = useRef(0);
  agentsRef.current = agents;

  const refreshSessions = useCallback(async (names: string[]) => {
    const results = await Promise.all(names.map(async (name) => {
      const requestId = (sessionListRequestRef.current.get(name) ?? 0) + 1;
      sessionListRequestRef.current.set(name, requestId);
      try {
        const [sessions, archived] = await Promise.all([
          invoke("list_sessions", { agentName: name }),
          invoke("list_sessions", { agentName: name, archived: true }),
        ]);
        // 一次性子运行（run_agent inline）是父会话的实现细节，不进侧栏的
        // 顶层会话列表；它们仍可按 sessionId 续跑 / 由 read_agent 读取。
        return {
          name,
          requestId,
          lists: {
            active: sessions.filter((session) => !session.parentSessionId),
            archived: archived.filter((session) => !session.parentSessionId),
          },
        };
      } catch {
        return { name, requestId, lists: null };
      }
    }));
    setSessionLists((previous) => {
      const known = new Set(agentsRef.current.map((agent) => agent.name));
      const keepKnown = (lists: SessionsByAgent): SessionsByAgent =>
        Object.fromEntries(Object.entries(lists).filter(([name]) => known.has(name)));
      const next = {
        sessionsByAgent: keepKnown(previous.sessionsByAgent),
        archivedSessionsByAgent: keepKnown(previous.archivedSessionsByAgent),
      };
      for (const { name, requestId, lists } of results) {
        if (lists && known.has(name) && requestId === sessionListRequestRef.current.get(name)) {
          next.sessionsByAgent[name] = lists.active;
          next.archivedSessionsByAgent[name] = lists.archived;
        }
      }
      return next;
    });
    const failedNames = results
      .filter((result) => result.lists === null
        && result.requestId === sessionListRequestRef.current.get(result.name))
      .map((result) => result.name);
    if (failedNames.length) setError(t("app.sessionListFailed", {
      names: failedNames.join(locale === "zh" ? "、" : ", "),
    }));
  }, [locale, setError, t]);

  const refresh = useCallback(async () => {
    const requestId = ++agentRequestRef.current;
    try {
      const nextAgents = await invoke("list_agents");
      if (requestId !== agentRequestRef.current) return;
      agentsRef.current = nextAgents;
      setAgents(nextAgents);
      setError(null);
    } catch (errorValue) {
      if (requestId === agentRequestRef.current) {
        if (isAuthSilentError(errorValue)) return;
        setError(formatRuntimeError(errorValue));
      }
    }
  }, [setError]);

  const refreshArchived = useCallback(async () => {
    try {
      const next = await invoke("list_agents", { archived: true });
      setArchivedAgents(next);
    } catch (errorValue) {
      if (isAuthSilentError(errorValue)) return;
      setError(formatRuntimeError(errorValue));
    }
  }, [setError]);

  const removeAgentSessions = useCallback((agentName: string) => {
    setSessionLists(({ sessionsByAgent, archivedSessionsByAgent }) => {
      const active = { ...sessionsByAgent };
      const archived = { ...archivedSessionsByAgent };
      delete active[agentName];
      delete archived[agentName];
      return { sessionsByAgent: active, archivedSessionsByAgent: archived };
    });
  }, []);

  // agents 变化后拉取各 Agent 的会话列表；空列表也要清理旧数据。
  useEffect(() => {
    if (agents.length === 0) {
      setSessionLists({ sessionsByAgent: {}, archivedSessionsByAgent: {} });
      return;
    }
    void refreshSessions(agents.map((agent) => agent.name));
  }, [agents, refreshSessions]);

  const sessionsFor = useCallback((agent: AgentDefinition): SessionSummaryView[] =>
    sessionsByAgent[agent.name] ?? [], [sessionsByAgent]);

  return {
    agents,
    archivedAgents,
    sessionsByAgent,
    archivedSessionsByAgent,
    refresh,
    refreshSessions,
    refreshArchived,
    removeAgentSessions,
    sessionsFor,
  };
}
