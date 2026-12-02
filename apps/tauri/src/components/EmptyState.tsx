import type { ReactNode } from "react";

/**
 * 空态的唯一结构：`.icon-tile` + 标题 + 说明（+ 可选操作）。
 *
 * - 页面/主区：默认密度，`fill` 撑满滚动容器；
 * - 侧栏/右栏/检查器：`compact`；
 * - `variant="card"` 使用带边框的 `.empty-card`，标题默认 `<h3>`；
 * - 其余场景标题默认 `<strong>`；页面级空态需要文档大纲时传 `heading="h2"`。
 */
export function EmptyState({
  icon,
  iconTone,
  title,
  hint,
  action,
  compact = false,
  fill = false,
  variant = "default",
  heading,
  className,
}: {
  icon?: ReactNode;
  /** 图标底色：默认 accent；成功/错误场景可指定。 */
  iconTone?: "ok" | "danger";
  title: ReactNode;
  hint?: ReactNode;
  /** 标题下方的操作（按钮链）；不要再在空态里自拼布局。 */
  action?: ReactNode;
  compact?: boolean;
  fill?: boolean;
  /** default 是无边框空态；card 是带边框的卡片空态。 */
  variant?: "default" | "card";
  heading?: "strong" | "h2" | "h3";
  className?: string;
}) {
  const card = variant === "card";
  const headingKind = heading ?? (card ? "h3" : "strong");
  const classes = [
    card ? "empty-card" : "empty-state",
    compact ? "compact" : null,
    fill ? "fill" : null,
    className,
  ].filter(Boolean).join(" ");
  const tileClasses = `icon-tile${iconTone ? ` ${iconTone}` : ""}`;
  return (
    <div className={classes}>
      {icon ? <span className={tileClasses}>{icon}</span> : null}
      {headingKind === "h2" ? <h2>{title}</h2> : headingKind === "h3" ? <h3>{title}</h3> : <strong>{title}</strong>}
      {hint ? <div className="empty-state-hint">{hint}</div> : null}
      {action}
    </div>
  );
}
