import type { ReactNode } from "react";
import { GraphRow } from "../components/GraphRow";
import type { GraphLayoutRow } from "../components/graph-layout";

/**
 * Git log 行骨架：泳道图 + 主题 + 装饰（分支/会话名牌）+ 短 sha，
 * 以及可选的展开 continuation。装饰内容、展开内容和点击语义归调用方。
 */
export function GitLogRow({
  row,
  lanes,
  current = false,
  active = false,
  ariaExpanded,
  title,
  subject,
  decorations,
  sha,
  graphFallback,
  onClick,
  expandedContent,
}: {
  /** 文件时间线等非拓扑视图没有 graph row，用 `graphFallback` 占位。 */
  row?: GraphLayoutRow;
  lanes?: number;
  /** 泳道图里的当前节点标记。 */
  current?: boolean;
  /** 行选中态（`.active`）；与 `current` 分开，因为两者的语义并不总是一致。 */
  active?: boolean;
  /** 只有点击行为真的是展开/收起时才传；打开 diff 或切换会话的行保持 undefined。 */
  ariaExpanded?: boolean;
  title: string;
  subject: ReactNode;
  decorations?: ReactNode;
  sha: ReactNode;
  graphFallback?: ReactNode;
  onClick: () => void;
  /** 传入了才渲染 continuation 骨架；空内容/未展开由调用方决定。 */
  expandedContent?: ReactNode;
}) {
  return <>
    <button
      type="button"
      className={`sidebar-row scm-history-row${active ? " active" : ""}`}
      aria-expanded={ariaExpanded}
      title={title}
      onClick={onClick}
    >
      {row ? <GraphRow row={row} lanes={lanes} current={current} /> : graphFallback}
      <span className="scm-history-subject truncate">{subject}</span>
      {decorations}
      <span className="scm-history-sha">{sha}</span>
    </button>
    {expandedContent !== undefined && <div className="scm-history-files">
      {row && <GraphRow row={row} lanes={lanes} continuation />}
      <div className="scm-history-file-list">{expandedContent}</div>
    </div>}
  </>;
}
