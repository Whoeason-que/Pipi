import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { formatRuntimeError } from "../chat-runtime";
import { useI18n } from "../i18n";
import { invoke } from "../platform";
import type { AgentDefinition } from "../types";
import type {
  AutomationDefinition,
  AutomationRevisionView,
  AutomationRun,
  AutomationView,
} from "./types";

const POLL_MS = 2_000;

export interface AutomationFocusRequest {
  agentName: string;
  automationId: string;
  runId?: string;
  nonce: number;
}

interface AutomationContextValue {
  agents: AgentDefinition[];
  views: AutomationView[];
  selected: AutomationView | null;
  selectedKey: string | null;
  requestedRunId: string | null;
  consumeRequestedRunId: () => void;
  loading: boolean;
  error: string | null;
  select: (view: AutomationView) => void;
  clearSelection: () => void;
  refresh: () => Promise<void>;
  create: (agentName?: string) => Promise<void>;
  createDefinition: (agentName: string, definition: AutomationDefinition) => Promise<void>;
  duplicate: (view: AutomationView) => Promise<void>;
  save: (
    agentName: string,
    definition: AutomationDefinition,
    expectedRevision: string | null,
  ) => Promise<AutomationRevisionView>;
  setEnabled: (view: AutomationView, enabled: boolean) => Promise<void>;
  remove: (view: AutomationView) => Promise<void>;
  run: (view: AutomationView, input?: string) => Promise<AutomationRun>;
  stop: (view: AutomationView, runId?: string) => Promise<void>;
}

const AutomationContext = createContext<AutomationContextValue | null>(null);

export function useAutomations(): AutomationContextValue {
  const value = useContext(AutomationContext);
  if (!value) throw new Error("useAutomations must be used inside AutomationProvider");
  return value;
}

export function keyOf(agentName: string, id: string): string {
  return `${agentName}\u0000${id}`;
}

/** 自动化的列表、选择与命令封装；侧栏与画布共用同一份轮询结果。 */
export function AutomationProvider({
  active,
  agents,
  focusRequest,
  children,
}: {
  active: boolean;
  agents: AgentDefinition[];
  focusRequest?: AutomationFocusRequest | null;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const [views, setViews] = useState<AutomationView[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [requestedRunId, setRequestedRunId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agentsRef = useRef(agents);
  const generationRef = useRef(0);
  const pendingFocusKeyRef = useRef<string | null>(null);
  agentsRef.current = agents;
  const agentNames = useMemo(() => new Set(agents.map(agent => agent.name)), [agents]);
  const agentNamesRef = useRef(agentNames);
  agentNamesRef.current = agentNames;

  // 通知深链进入时锁定目标自动化与运行记录，避免首次刷新尚未返回时被默认首项覆盖。
  useEffect(() => {
    if (!focusRequest) return;
    const key = keyOf(focusRequest.agentName, focusRequest.automationId);
    pendingFocusKeyRef.current = key;
    setSelectedKey(key);
    setRequestedRunId(focusRequest.runId ?? null);
  }, [focusRequest]);

  const consumeRequestedRunId = useCallback(() => setRequestedRunId(null), []);

  const refresh = useCallback(async () => {
    const generation = ++generationRef.current;
    setLoading(true);
    try {
      const list = await invoke("automation_list", { agentName: null });
      if (generation !== generationRef.current) return;
      const names = agentNamesRef.current;
      setViews(list.filter(view => names.has(view.agentName)));
      setError(null);
    } catch (cause) {
      if (generation !== generationRef.current) return;
      setError(formatRuntimeError(cause));
    } finally {
      if (generation === generationRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, refresh, agents]);

  // 默认选中第一条；Agent 过滤变化后，选中项不在了就退回列表。
  useEffect(() => {
    if (!active) return;
    if (selectedKey && views.some(view => keyOf(view.agentName, view.id) === selectedKey)) {
      if (pendingFocusKeyRef.current === selectedKey) pendingFocusKeyRef.current = null;
      return;
    }
    if (pendingFocusKeyRef.current && selectedKey === pendingFocusKeyRef.current && loading) {
      return;
    }
    pendingFocusKeyRef.current = null;
    setSelectedKey(views[0] ? keyOf(views[0].agentName, views[0].id) : null);
  }, [active, views, selectedKey, loading]);

  const selected = useMemo(
    () =>
      selectedKey
        ? views.find(view => keyOf(view.agentName, view.id) === selectedKey) ?? null
        : null,
    [views, selectedKey],
  );

  const select = useCallback((view: AutomationView) => {
    setSelectedKey(keyOf(view.agentName, view.id));
  }, []);

  const clearSelection = useCallback(() => setSelectedKey(null), []);

  const createDefinition = useCallback(
    async (agentName: string, definition: AutomationDefinition) => {
      await invoke("automation_save", {
        agentName,
        definition,
        expectedRevision: null,
      });
      await refresh();
      setSelectedKey(keyOf(agentName, definition.id));
    },
    [refresh],
  );

  const create = useCallback(async (agentName?: string) => {
    const target =
      agentName ??
      agentsRef.current.find(agent => !agent.subagent)?.name ??
      agentsRef.current[0]?.name;
    if (!target) throw new Error("No Agent available for a new automation");
    const existing = new Set(views.map(view => `${view.agentName}/${view.id}`));
    let id = `automation-${Date.now().toString(36)}`;
    let suffix = 1;
    while (existing.has(`${target}/${id}`)) {
      id = `automation-${Date.now().toString(36)}-${suffix++}`;
    }
    const definition: AutomationDefinition = {
      version: 1,
      id,
      name: t("automation.untitled"),
      enabled: true,
      trigger: { kind: "manual" },
      steps: [
        {
          id: "step-1",
          type: "agent",
          name: t("automation.agentStep"),
          prompt: t("automation.defaultPrompt"),
          timeoutSeconds: 600,
          continueOnError: false,
        },
      ],
      notifyOn: "failure",
    };
    await createDefinition(target, definition);
  }, [createDefinition, t, views]);

  const duplicate = useCallback(
    async (view: AutomationView) => {
      if (!view.definition) return;
      const existing = new Set(views.map(item => `${item.agentName}/${item.id}`));
      const base = `${view.id}-copy`.slice(0, 56);
      let id = base;
      let suffix = 2;
      while (existing.has(`${view.agentName}/${id}`)) {
        id = `${base}-${suffix++}`.slice(0, 64);
      }
      const copyName = `${view.definition.name} (${t("automation.duplicateSuffix")})`.slice(0, 80);
      await createDefinition(view.agentName, {
        ...view.definition,
        id,
        name: copyName,
        enabled: false,
      });
    },
    [createDefinition, t, views],
  );

  const save = useCallback(
    async (
      agentName: string,
      definition: AutomationDefinition,
      expectedRevision: string | null,
    ) => {
      const result = await invoke("automation_save", {
        agentName,
        definition,
        expectedRevision,
      });
      await refresh();
      return result;
    },
    [refresh],
  );

  const setEnabled = useCallback(
    async (view: AutomationView, enabled: boolean) => {
      if (!view.definition) return;
      await invoke("automation_set_enabled", {
        agentName: view.agentName,
        id: view.id,
        enabled,
        expectedRevision: view.revision ?? null,
      });
      await refresh();
    },
    [refresh],
  );

  const remove = useCallback(
    async (view: AutomationView) => {
      await invoke("automation_delete", { agentName: view.agentName, id: view.id });
      if (selectedKey === keyOf(view.agentName, view.id)) setSelectedKey(null);
      await refresh();
    },
    [refresh, selectedKey],
  );

  const run = useCallback(
    async (view: AutomationView, input?: string) => {
      const result = await invoke("automation_run", {
        agentName: view.agentName,
        id: view.id,
        input: input ?? null,
      });
      await refresh();
      return result;
    },
    [refresh],
  );

  const stop = useCallback(
    async (view: AutomationView, runId?: string) => {
      await invoke("automation_stop", {
        agentName: view.agentName,
        id: view.id,
        runId: runId ?? null,
      });
      await refresh();
    },
    [refresh],
  );

  const value: AutomationContextValue = {
    agents,
    views,
    selected,
    selectedKey,
    requestedRunId,
    consumeRequestedRunId,
    loading,
    error,
    select,
    clearSelection,
    refresh,
    create,
    createDefinition,
    duplicate,
    save,
    setEnabled,
    remove,
    run,
    stop,
  };

  return <AutomationContext.Provider value={value}>{children}</AutomationContext.Provider>;
}
