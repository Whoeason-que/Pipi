import type { ReactNode } from "react";

/** 侧栏列头：标题、可选数量与右侧操作按钮的共用 DOM。 */
export function SidebarSectionHeader({
  title,
  count,
  children,
}: {
  title: ReactNode;
  count?: number;
  children?: ReactNode;
}) {
  return (
    <div className="caption group-label column-header sb-sec">
      <span>{title}</span>
      <span className="spacer" />
      {count !== undefined && <span className="count-badge">{count}</span>}
      {children}
    </div>
  );
}
