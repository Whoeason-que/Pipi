import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SessionRuntime } from "../session-runtime";
import { formatRuntimeError, type ChatEntry } from "../chat-runtime";
import { useI18n } from "../i18n";
import { invoke } from "../platform";
import { EmptyState } from "../components/EmptyState";
import { LoadingState } from "../components/LoadingState";
import { Notice } from "../components/Notice";
import { WorkbenchSectionHeader } from "../components/WorkbenchSectionHeader";
import { IconSubagent } from "../icons";
import { Markdown } from "../Markdown";
import type { AgentDefinition, SessionSummaryView } from "../types";
import { formatClock } from "../time";

/** 输出块只渲染最近 20 条 assistant 文本（更早的在会话分支里，工具调用由运行行表达）。 */
const OUTPUT_MAX_ROWS = 20;

interface Props {
  agent: AgentDefinition;
  /** 当前查看的父会话；null = 新会话，还没有子运行。 */
  sessionId: string | null;
  entries: ChatEntry[];
  parentRunning: boolean;
  runtime: SessionRuntime;
  /** 只有切到这个 tab 时才拉取与轮询。 */
  active: boolean;
}

/** 右侧栏的 Subagent tab：本会话 run_agent 派生的 child session 列表 + 输出预览。 */
export default function SubagentPanel({ agent, sessionId, entries, parentRunning, runtime, active }: Props) {
  const { t } = useI18n();
  const [runs, setRuns] = useState<SessionSummaryView[]>([]);
  const [runningIds, setRunningIds] = useState<Set<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const messageCount = (count: number) =>
    t(count === 1 ? "inspector.subagentMessageCountOne" : "inspector.subagentMessageCount", { count });

  const refresh = useCallback(async () => {
    if (!sessionId) {
      request.current += 1;
      setRuns([]);
      setLoading(false);
      setError(null);
      return;
    }
    const id = ++request.current;
    setLoading(true);
    try {
      const [sessionsResult, infosResult] = await Promise.allSettled([
        invoke("list_subagent_sessions", { agentName: agent.name, sessionId }),
        invoke("session_infos"),
      ]);
      if (id !== request.current) return;
      if (sessionsResult.status === "rejected") throw sessionsResult.reason;
      const infos = infosResult.status === "fulfilled" ? infosResult.value : [];
      setRuns(sessionsResult.value
        .slice()
        .sort((left, right) => right.lastActive - left.lastActive));
      setRunningIds(new Set(infos
        .filter((info) => info.agentName === agent.name && info.running)
        .map((info) => info.sessionId)));
      setError(null);
    } catch (errorValue) {
      if (id === request.current) setError(formatRuntimeError(errorValue));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [agent.name, sessionId]);

  // 切换父会话时先清掉上一个会话的子运行，避免加载期间串台。
  useEffect(() => {
    setRuns([]);
    setSelectedId(null);
    setError(null);
  }, [sessionId]);

  // 父会话每产生一条新条目（尤其是工具调用/结果）都可能出现新的 child session。
  useEffect(() => { if (active) void refresh(); }, [active, refresh, entries.length]);

  // 子运行的创建（session-changed）与起止（agent_start/agent_end）都走全局事件。
  useEffect(() => {
    if (!active) return;
    return runtime.subscribe((frame) => {
      if (frame.type === "session-changed") {
        void refresh();
      } else if (frame.type === "agent-event"
        && (frame.payload.event.type === "agent_start" || frame.payload.event.type === "agent_end")) {
        void refresh();
      }
    });
  }, [active, runtime, refresh]);

  // 运行中低频兜底轮询；子会话正文由 controller 的实时事件更新。
  useEffect(() => {
    if (!active || !parentRunning) return;
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [active, parentRunning, refresh]);

  useEffect(() => {
    setSelectedId((current) => current && runs.some((run) => run.id === current) ? current : runs[0]?.id ?? null);
  }, [runs]);

  const selected = runs.find((run) => run.id === selectedId) ?? null;

  return <div className="subagent-panel">
    <section className="subagent-runs">
      <WorkbenchSectionHeader
        title={t("inspector.subagentRuns")}
        count={runs.length > 0 ? runs.length : undefined}
      />
      {error && <Notice compact tone="danger" role="status">{t("inspector.subagentLoadFailed", { error })}</Notice>}
      {runs.length === 0 ? (
        loading
          ? <LoadingState label={t("common.loading")} />
          : <EmptyState
            icon={<IconSubagent />}
            title={t("inspector.subagentEmptyTitle")}
            hint={t("inspector.subagentEmptyHint")}
          />
      ) : (
        <ol className="subagent-run-list">
          {runs.map((run) => {
            const running = runningIds.has(run.id) || runtime.isRunning(agent.name, run.id);
            return <li key={run.id}>
              <button
                type="button"
                className={`subagent-run${run.id === selectedId ? " active" : ""}`}
                aria-label={`${run.title || t("chat.newSessionTitle")} · ${running ? t("common.running") : t("chat.statusDone")}`}
                onClick={() => setSelectedId(run.id)}
              >
                <span className={`status-dot subagent-dot${running ? " ok halo" : ""}`} aria-hidden="true" />
                <span className="subagent-run-main">
                  <span className="truncate subagent-run-title">{run.title || t("chat.newSessionTitle")}</span>
                  <span className="meta-row">
                    <span>{messageCount(run.messageCount)}</span>
                    {run.lastActive > 0 && <span>{formatClock(run.lastActive)}</span>}
                  </span>
                </span>
                <span className={`subagent-run-status${running ? " running" : ""}`}>
                  {running ? t("common.running") : t("chat.statusDone")}
                </span>
              </button>
            </li>;
          })}
        </ol>
      )}
    </section>
    {selected && <SubagentOutput
      key={selected.id}
      run={selected}
      agent={agent}
      runtime={runtime}
      running={runningIds.has(selected.id) || runtime.isRunning(agent.name, selected.id)}
    />}
  </div>;
}

/** 选中运行的输出块：只渲染 assistant 文本（Markdown），最近 20 条，圆角浅底可滚动。 */
function SubagentOutput({ run, agent, runtime, running }: {
  run: SessionSummaryView;
  agent: AgentDefinition;
  runtime: SessionRuntime;
  running: boolean;
}) {
  const { t } = useI18n();
  const controller = useMemo(
    () => runtime.get(agent, run.id),
    [runtime, agent, run.id],
  );
  useEffect(() => { void controller.hydrate(); }, [controller]);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const assistantRows = snapshot.chat.entries.filter(
    (entry) => entry.role === "assistant" && entry.text.trim().length > 0,
  );
  const visibleRows = assistantRows.length > OUTPUT_MAX_ROWS
    ? assistantRows.slice(-OUTPUT_MAX_ROWS)
    : assistantRows;
  const hiddenCount = assistantRows.length - visibleRows.length;
  const liveRunning = running || snapshot.chat.running;
  const loadingSession = snapshot.load === "loading" || snapshot.load === "idle";
  const body = useRef<HTMLDivElement>(null);
  const lastKey = visibleRows.at(-1)?.key;
  const lastText = visibleRows.at(-1)?.text;

  // 输出跟随最新内容；用户切回来时也停在底部。
  useEffect(() => {
    const element = body.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [lastKey, lastText, liveRunning]);

  return <section className="subagent-output">
    <div className="subagent-output-head">
      <h4 className="group-label subagent-output-title">{t("inspector.subagentOutput")}</h4>
      <span className={`subagent-output-status${liveRunning ? " running" : ""}`}>
        {liveRunning ? t("common.running") : t("chat.statusDone")}
      </span>
      {hiddenCount > 0 && (
        <span className="subagent-output-hint">
          {t("inspector.subagentRecentRows", { visible: visibleRows.length, total: assistantRows.length })}
        </span>
      )}
    </div>
    {loadingSession && visibleRows.length === 0
      ? <LoadingState label={t("common.loading")} />
      : snapshot.load === "failed"
        ? <Notice compact tone="danger">{t("inspector.subagentLoadFailed", { error: snapshot.error?.message ?? "" })}</Notice>
        : visibleRows.length === 0
          ? <div className="subagent-output-empty">
              {liveRunning ? t("common.loading") : t("inspector.subagentNoOutput")}
            </div>
          : <div className="subagent-output-body" ref={body}>
              {hiddenCount > 0 && (
                <div className="subagent-output-hidden">
                  {t("inspector.subagentRecentRows", { visible: visibleRows.length, total: assistantRows.length })}
                </div>
              )}
              {visibleRows.map((entry) => (
                <div key={entry.key} className="subagent-output-row">
                  <Markdown text={entry.text} />
                </div>
              ))}
            </div>}
  </section>;
}
