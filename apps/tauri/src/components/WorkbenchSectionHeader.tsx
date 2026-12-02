import type { HTMLAttributes, ReactNode } from "react";
import { IconCaret } from "../icons";

/**
 * 工作台/右栏的可折叠分区头：标题（可带 caret）+ 计数 + 行内操作。
 *
 * - 传 `onToggle` 渲染为按钮（`aria-expanded`），否则是静态标题；
 * - 计数走共享 `.count-badge`；
 * - 需要拖放等额外事件时用 `headerProps`（不要另写一份头）。
 */
export function WorkbenchSectionHeader({
  title,
  count,
  expanded,
  onToggle,
  actions,
  className,
  headerProps,
  titleProps,
}: {
  title: ReactNode;
  count?: number;
  expanded?: boolean;
  onToggle?: () => void;
  actions?: ReactNode;
  className?: string;
  headerProps?: HTMLAttributes<HTMLDivElement>;
  /** 折叠按钮的额外属性（如 `aria-controls`）。 */
  titleProps?: HTMLAttributes<HTMLButtonElement>;
}) {
  const caret = expanded === undefined ? null : <IconCaret expanded={expanded} />;
  return (
    <div
      {...headerProps}
      className={`workbench-section-header${className ? ` ${className}` : ""}`}
    >
      {onToggle ? (
        <button
          type="button"
          className="workbench-section-title"
          aria-expanded={expanded}
          onClick={onToggle}
          {...titleProps}
        >
          {caret}
          {title}
        </button>
      ) : (
        <div className="workbench-section-title">
          {caret}
          {title}
        </div>
      )}
      {(actions || count !== undefined) && (
        <div className="workbench-actions">
          {count !== undefined && <span className="count-badge">{count}</span>}
          {actions}
        </div>
      )}
    </div>
  );
}
