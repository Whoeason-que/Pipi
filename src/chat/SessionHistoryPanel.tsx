import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentDefinition, SessionCommitView, SessionSummaryView } from "../types";
import { formatRuntimeError } from "../chat-runtime";
import { useI18n } from "../i18n";
import { invoke } from "../platform";
import { GraphRow } from "../components/GraphRow";
import { graphLaneCount, layoutGraph } from "../components/graph-layout";
import { IconCaret, IconRefresh } from "../icons";
import { formatCommitTime } from "./session-age";
import { buildSessionTree, findSessionTree, sessionTreeNodes } from "./session-tree";

/** 合并视图里的一条提交：fork 分支共享历史，同一个 commit 可能同时是多条会话的 tip。 */
interface MergedCommit extends SessionCommitView {
  tipSessions: string[];
}

interface Props {
  agent: AgentDefinition;
  /** 当前 Agent 的顶层会话列表，用来定位当前会话所在的分叉树。 */
  sessionList: SessionSummaryView[];
  sessionId: string | null;
  onOpenSession: (sessionId: string) => void;
  /** 运行中低频兜底：一轮结束（running true→false）后重新拉取提交。 */
  running: boolean;
  /** 只有切到这个 tab 时才拉取。 */
  active: boolean;
}

/** 多条分支各自的 git log（新→旧）合成 `git log --all` 的拓扑序：子提交总在父提交前，可并行时按时间新→旧。 */
function mergeCommitOrder(byId: Map<string, MergedCommit>): MergedCommit[] {
  const childrenOf = new Map<string, string[]>();
  for (const commit of byId.values()) {
    if (!commit.parentId || !byId.has(commit.parentId)) continue;
    const children = childrenOf.get(commit.parentId);
    if (children) children.push(commit.id);
    else childrenOf.set(commit.parentId, [commit.id]);
  }
  const emitted = new Set<string>();
  const pending = [...byId.values()];
  const ordered: MergedCommit[] = [];
  while (pending.length > 0) {
    let choice = -1;
    for (let index = 0; index < pending.length; index++) {
      const children = childrenOf.get(pending[index].id);
      if (children?.some((child) => !emitted.has(child))) continue;
      if (choice < 0 || pending[index].timestamp > pending[choice].timestamp) choice = index;
    }
    // 环只可能来自坏数据：兜底按输入序出队，保证不挂死。
    const index = choice >= 0 ? choice : 0;
    const [commit] = pending.splice(index, 1);
    emitted.add(commit.id);
    ordered.push(commit);
  }
  return ordered;
}

/** 右侧栏的会话 git log：整棵分叉树合并成一个 `git log --all` —— tree 与 commits 同一张泳道图。
 *  每条会话分支的 tip 挂会话名牌（current / Root / 会话标题），点击切换会话；其余行点击展开本轮条目。 */
export default function SessionHistoryPanel({
  agent,
  sessionList,
  sessionId,
  onOpenSession,
  running,
  active,
}: Props) {
  const { t } = useI18n();
  const [commits, setCommits] = useState<MergedCommit[]>([]);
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
  // 全树统一图列宽度：否则每行按自己的泳道数定宽，标题列会错位。
  const lanes = Math.max(1, ...graph.map(graphLaneCount));

  // 当前会话所在的分叉树（根节点在前）；一次性子运行不进树，退回只看当前会话这条线。
  const treeSessions = useMemo(() => {
    if (!sessionId) return [];
    const forest = buildSessionTree(sessionList.filter((session) => !session.parentSessionId));
    const root = findSessionTree(forest, sessionId);
    return root ? sessionTreeNodes(root).map((node) => node.session) : [];
  }, [sessionList, sessionId]);
  const targetsRef = useRef<string[]>([]);
  targetsRef.current = treeSessions.length > 0
    ? treeSessions.map((session) => session.id)
    : sessionId ? [sessionId] : [];
  const rootId = treeSessions[0]?.id ?? null;
  const sessionById = useMemo(
    () => new Map(treeSessions.map((session) => [session.id, session])),
    [treeSessions],
  );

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
      const targets = targetsRef.current;
      const settled = await Promise.allSettled(
        targets.map((target) => invoke("session_history", {
          agentName: agent.name,
          sessionId: target,
        })),
      );
      if (id !== request.current) return;
      // fork 分支共享历史：按 commit id 去重合并，谁的第一条就给谁记一笔 tip。
      const byId = new Map<string, MergedCommit>();
      let firstError: unknown = null;
      settled.forEach((result, index) => {
        if (result.status === "rejected") {
          firstError ??= result.reason;
          return;
        }
        const history = result.value;
        if (!Array.isArray(history)) return;
        const tip = targets[index];
        history.forEach((commit, commitIndex) => {
          const existing = byId.get(commit.id);
          if (!existing) {
            byId.set(commit.id, { ...commit, tipSessions: commitIndex === 0 ? [tip] : [] });
          } else if (commitIndex === 0) {
            existing.tipSessions.push(tip);
          }
        });
      });
      setCommits(mergeCommitOrder(byId));
      setError(firstError ? formatRuntimeError(firstError) : null);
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
          {commits.length > 0 && <span className="count-badge">{commits.length}</span>}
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
            const currentTip = sessionId != null && commit.tipSessions.includes(sessionId);
            const otherTip = commit.tipSessions.find((id) => id !== sessionId);
            const title = commit.summary.replace(/^user:\s*/, "");
            // 会话名牌：current 优先，其次 Root，其余分支显示会话标题（一个 commit 可以同时是几条分支的 tip）。
            const decorations: Array<{ key: string; label: string; hint?: string }> = [];
            if (currentTip) {
              decorations.push({ key: "current", label: t("inspector.sessionTreeCurrent") });
            } else if (rootId != null && commit.tipSessions.includes(rootId)) {
              decorations.push({ key: rootId, label: t("inspector.sessionTreeRoot") });
            }
            for (const id of commit.tipSessions) {
              if (id === sessionId || id === rootId) continue;
              const session = sessionById.get(id);
              decorations.push({
                key: id,
                label: session?.title || id.slice(0, 7),
                hint: session?.title,
              });
            }
            const description = [
              ...commit.tipSessions
                .map((id) => sessionById.get(id)?.title)
                .filter((value): value is string => Boolean(value)),
              title || t("inspector.historyEmptySummary"),
              commit.turn != null ? t("inspector.historyTurn", { turn: commit.turn }) : null,
              formatCommitTime(commit.timestamp),
              commit.id,
            ].filter(Boolean).join("\n");
            return (
              <li key={commit.id}>
                <button
                  type="button"
                  className={`sidebar-row scm-history-row${currentTip ? " active" : ""}`}
                  aria-expanded={currentTip || !otherTip ? openEntry : undefined}
                  title={description}
                  onClick={() => {
                    if (!currentTip && otherTip) onOpenSession(otherTip);
                    else toggle(commit.id);
                  }}
                >
                  <GraphRow row={graph[index]} current={currentTip} lanes={lanes} />
                  <span className="truncate scm-history-subject">
                    {title || t("inspector.historyEmptySummary")}
                  </span>
                  {decorations.map((decoration) => (
                    <span key={decoration.key} className="scm-history-ref" title={decoration.hint}>
                      {decoration.label}
                    </span>
                  ))}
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
