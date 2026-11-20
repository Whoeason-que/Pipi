import { useEffect, useMemo, useRef } from "react";
import { useI18n } from "../i18n";
import { IconGitBranch } from "../icons";
import type { SessionSummaryView } from "../types";
import { compactAge } from "./session-age";
import {
  buildSessionTree,
  findSessionTree,
  sessionTreeSize,
  type SessionTreeNode,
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
  const forest = useMemo(
    () => buildSessionTree(sessionList.filter((session) => !session.parentSessionId)),
    [sessionList],
  );
  const root = useMemo(
    () => (sessionId ? findSessionTree(forest, sessionId) : null),
    [forest, sessionId],
  );
  const size = root ? sessionTreeSize(root) : 0;

  useEffect(() => {
    if (!active || size <= 1) return;
    const frame = requestAnimationFrame(() => {
      currentRef.current?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [active, sessionId, size]);

  // 没有分叉时树只有当前一行，留在右栏只是噪音。
  if (!root || size <= 1) return null;

  const renderNode = (node: SessionTreeNode) => {
    const session = node.session;
    const current = session.id === sessionId;
    const title = session.title || t("workspace.untitled");
    const age = compactAge(session.lastActive);
    return (
      <div className="session-tree-node" key={session.id}>
        <button
          type="button"
          ref={current ? currentRef : undefined}
          className={`session-tree-row${current ? " current" : ""}`}
          aria-current={current ? "page" : undefined}
          onClick={() => {
            if (!current) onOpenSession(session.id);
          }}
          title={title}
        >
          <span className="session-tree-marker" aria-hidden="true" />
          <span className="session-tree-main">
            <span className="truncate session-tree-title">{title}</span>
            <span className="session-tree-meta">
              <span>
                {t(
                  session.messageCount === 1
                    ? "inspector.sessionTreeMessageCountOne"
                    : "inspector.sessionTreeMessageCount",
                  { count: session.messageCount },
                )}
              </span>
              {age && <span>{age}</span>}
              {node === root && (
                <span className="tag session-tree-root">{t("inspector.sessionTreeRoot")}</span>
              )}
            </span>
          </span>
        </button>
        {node.children.length > 0 && (
          <div className="session-tree-children">
            {node.children.map(renderNode)}
          </div>
        )}
      </div>
    );
  };

  return (
    <section className="ip session-tree">
      <h4>
        <IconGitBranch />
        {t("inspector.sessionTree")}
        <span className="count-badge">{size}</span>
      </h4>
      <p className="session-tree-hint">{t("inspector.sessionTreeHint")}</p>
      <div className="session-tree-list">{renderNode(root)}</div>
    </section>
  );
}
