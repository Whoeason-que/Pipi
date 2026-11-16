import type { ReactNode } from "react";

/** 侧栏分区标题：标题、数量与右侧操作按钮的共用 DOM。 */
export function SidebarSectionHeader({
  title,
  count,
  className,
  children,
}: {
  title: ReactNode;
  count: number;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={`caption sb-sec${className ? ` ${className}` : ""}`}>
      <span>{title}</span>
      <span className="spacer" />
      <span className="caption sb-count">{count}</span>
      {children}
    </div>
  );
}
