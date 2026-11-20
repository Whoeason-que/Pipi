import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { IconCaret } from "../icons";
import { GraphRow } from "../components/GraphRow";
import { graphLaneCount, layoutGraph } from "../components/graph-layout";
import type { SessionSummaryView } from "../types";
import { formatCommitTime } from "./session-age";
import {
  buildSessionTree,
  findSessionTree,
  sessionTreeLogRows,
  sessionTreeSize,
} from "./session-tree";

interface Props {
  /** 当前 Agent 的顶层会话；一次性子运行（parentSessionId）不进入这棵树。 */
  sessionList: SessionSummaryView[];
  sessionId: string | null;
  onOpenSession: (sessionId: string) => void;
  /** 只有切到 history tab 时才把当前节点滚进视野。 */
  active: boolean;
}

/** 右栏的会话树：当前会话所在的首次会话 + 它的分叉；Subagent runs 另有面板。 */
export default function SessionTreePanel({
  sessionList,
  sessionId,
  onOpenSession,
  active,
}: Props) {
  const { t } = useI18n();
  const currentRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(true);
  const forest = useMemo(
    () => buildSessionTree(sessionList.filter((session) => !session.parentSessionId)),
    [sessionList],
  );
  const root = useMemo(
    () => (sessionId ? findSessionTree(forest, sessionId) : null),
    [forest, sessionId],
  );
  const size = root ? sessionTreeSize(root) : 0;
  // git log 顺序：新分叉在上、首次会话在最后；泳道图与 Commits 面板同一个组件。
  const logRows = useMemo(
    () => (root ? sessionTreeLogRows(root) : []),
    [root],
  );
  const graph = useMemo(
    () =>
      layoutGraph(
        logRows.map((row) => ({
          id: row.node.session.id,
          parentIds: row.parentIds,
        })),
      ),
    [logRows],
  );
  // 全树统一图列宽度：否则每行按自己的泳道数定宽，标题列会错位。
  const lanes = Math.max(1, ...graph.map(graphLaneCount));

  useEffect(() => {
    if (!active || !open || size <= 1) return;
    const frame = requestAnimationFrame(() => {
      currentRef.current?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [active, open, sessionId, size]);

  // 没有分叉时树只有当前一行，留在右栏只是噪音。
  if (!root || size <= 1) return null;

  return (
    <section className="session-tree">
      <div className="workbench-section-header">
        <button
          type="button"
          className="workbench-section-title"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <IconCaret expanded={open} />
          {t("inspector.sessionTree")}
        </button>
        <div className="workbench-actions">
          <span className="sb-count">{size}</span>
        </div>
      </div>
      {open && (
        <>
          <p className="session-tree-hint">{t("inspector.sessionTreeHint")}</p>
          <ol className="session-git-list">
            {logRows.map((row, index) => {
              const session = row.node.session;
              const current = session.id === sessionId;
              const title = session.title || t("workspace.untitled");
              const hash = (session.id.split("-").pop() ?? session.id).slice(0, 7);
              const description = [
                title,
                t(
                  session.messageCount === 1
                    ? "inspector.sessionTreeMessageCountOne"
                    : "inspector.sessionTreeMessageCount",
                  { count: session.messageCount },
                ),
                formatCommitTime(session.lastActive),
                hash,
              ].join("\n");
              return (
                <li key={session.id}>
                  <button
                    type="button"
                    ref={current ? currentRef : undefined}
                    className={`sidebar-row scm-history-row${current ? " active" : ""}`}
                    aria-current={current ? "page" : undefined}
                    onClick={() => {
                      if (!current) onOpenSession(session.id);
                    }}
                    title={description}
                  >
                    <GraphRow row={graph[index]} current={current} lanes={lanes} />
                    <span className="truncate scm-history-subject">{title}</span>
                    {current ? (
                      <span className="scm-history-ref">
                        {t("inspector.sessionTreeCurrent")}
                      </span>
                    ) : row.node === root ? (
                      <span className="scm-history-ref">
                        {t("inspector.sessionTreeRoot")}
                      </span>
                    ) : null}
                    <span className="scm-history-sha">{session.messageCount}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}
