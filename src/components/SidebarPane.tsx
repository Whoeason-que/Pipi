import type { ReactNode } from "react";
import { SidebarSectionHeader } from "./SidebarSectionHeader";

/**
 * 左栏模板：列头固定在顶部，body 只负责纵向布局，滚动仍归 .sidebar-list
 * 或功能自己的滚动容器。每个 sidebar 都用它，列头不再跟列表一起滚走。
 */
export function SidebarPane({
  title,
  count,
  actions,
  className,
  children,
}: {
  title: ReactNode;
  count?: number;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`sidebar-pane${className ? ` ${className}` : ""}`}>
      <SidebarSectionHeader title={title} count={count}>
        {actions}
      </SidebarSectionHeader>
      <div className="sidebar-pane-body">{children}</div>
    </div>
  );
}
