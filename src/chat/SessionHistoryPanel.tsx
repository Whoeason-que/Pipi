import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentDefinition, SessionCommitView } from "../types";
import { formatRuntimeError } from "../chat-runtime";
import { useI18n } from "../i18n";
import { invoke } from "../platform";
import { GraphRow } from "../components/GraphRow";
import { layoutGraph } from "../components/graph-layout";
import { IconCaret, IconRefresh } from "../icons";
import { formatCommitTime } from "./session-age";

interface Props {
  agent: AgentDefinition;
  sessionId: string | null;
  /** 运行中低频兜底：一轮结束（running true→false）后重新拉取提交。 */
  running: boolean;
  /** 只有切到这个 tab 时才拉取。 */
  active: boolean;
}

/** 右侧栏的会话 git tree：一轮一个 commit，展开看本轮新增的条目。 */
export default function SessionHistoryPanel({ agent, sessionId, running, active }: Props) {
  const { t } = useI18n();
  const [commits, setCommits] = useState<SessionCommitView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [open, setOpen] = useState(true);
  const request = useRef(0);
  const wasRunning = useRef(running);
  const graph = useMemo(() => layoutGraph(commits.map(commit => ({
    id: commit.id,
    parentIds: commit.parentId ? [commit.parentId] : [],
  }))), [commits]);

  const kindLabels: Record<string, string> = {
    message: t("inspector.historyKindMessage"),
    compaction: t("inspector.historyKindCompaction"),
    context_edit: t("inspector.historyKindContextEdit"),
    model_change: t("inspector.historyKindModelChange"),
    env: t("inspector.historyKindEnv"),
    background_result: t("inspector.historyKindBackground"),
    subagent_run: t("inspector.historyKindSubagent"),
    custom: t("inspector.historyKindCustom"),
  };

  const refresh = useCallback(async () => {
    if (!sessionId) return;
    const id = ++request.current;
    setLoading(true);
    try {
      const history = await invoke("session_history", {
        agentName: agent.name,
        sessionId,
      });
      if (id !== request.current) return;
      setCommits(Array.isArray(history) ? history : []);
      setError(null);
    } catch (errorValue) {
      if (id === request.current) setError(formatRuntimeError(errorValue));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [agent.name, sessionId]);

  // 打开 tab 时拉取；一轮从运行中落到空闲时再拉一次（提交点在轮末）。
  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);
  useEffect(() => {
    if (!active) {
      wasRunning.current = running;
      return;
    }
    if (wasRunning.current && !running) void refresh();
    wasRunning.current = running;
  }, [active, running, refresh]);

  const toggle = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <section className="session-history">
      <div className="workbench-section-header">
        <button
          type="button"
          className="workbench-section-title"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <IconCaret expanded={open} />
          {t("inspector.historyTitle")}
        </button>
        <div className="workbench-actions">
          {commits.length > 0 && <span className="sb-count">{commits.length}</span>}
          <button
            type="button"
            className="icon-btn compact"
            onClick={() => void refresh()}
            disabled={loading || !sessionId}
            title={t("inspector.historyRefresh")}
            aria-label={t("inspector.historyRefresh")}
          >
            <IconRefresh />
          </button>
        </div>
      </div>
      {open && error && (
        <p className="file-error" role="alert">
          {t("inspector.historyLoadFailed", { error })}
        </p>
      )}
      {open && (!sessionId ? (
        <p className="file-notice">{t("inspector.historyNoSession")}</p>
      ) : commits.length === 0 ? (
        loading ? (
          <p className="file-notice" role="status">
            {t("common.loading")}
          </p>
        ) : (
          <p className="file-notice">{t("inspector.historyEmptyHint")}</p>
        )
      ) : (
        <ol className="session-git-list">
          {commits.map((commit, index) => {
            const openEntry = expanded.has(commit.id);
            const title = commit.summary.replace(/^user:\s*/, "");
            const description = [
              title || t("inspector.historyEmptySummary"),
              commit.turn != null ? t("inspector.historyTurn", { turn: commit.turn }) : null,
              formatCommitTime(commit.timestamp),
              commit.id,
            ].filter(Boolean).join("\n");
            return (
              <li key={commit.id}>
                <button
                  type="button"
                  className="sidebar-row scm-history-row"
                  aria-expanded={openEntry}
                  title={description}
                  onClick={() => toggle(commit.id)}
                >
                  <GraphRow row={graph[index]} current={commit.isTip} />
                  <span className="truncate scm-history-subject">
                    {title || t("inspector.historyEmptySummary")}
                  </span>
                  {commit.isTip && (
                    <span className="scm-history-ref">{t("inspector.historyTip")}</span>
                  )}
                  <span className="scm-history-sha">{commit.id.slice(0, 7)}</span>
                </button>
                {openEntry && commit.entries.length > 0 && (
                  <div className="scm-history-files">
                    <GraphRow row={graph[index]} continuation />
                    <div className="scm-history-file-list">
                      {commit.entries.map((entry) => (
                        <div
                          key={`${commit.id}-${entry.seq}-${entry.id}`}
                          className="sidebar-row scm-history-file"
                        >
                          <span
                            className={`badge pill ${entry.kind === "compaction" || entry.kind === "context_edit" ? "accent" : "neutral"}`}
                          >
                            {kindLabels[entry.kind] ?? entry.kind}
                          </span>
                          <span className="truncate session-entry-id">{entry.id}</span>
                          <span className="scm-history-sha">#{entry.seq}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      ))}
    </section>
  );
}
