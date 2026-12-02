import type { ReactNode } from "react";

/**
 * 时间线系统事件卡的统一卡壳（压缩 / 后台任务通知）：
 * 边框 + 条纹底 + 头部行（圆形图标 + 标题 + 可选 meta + 可选操作）。
 * 只拥有壳与头部行；正文（Markdown / pre / 嵌套 details）由调用方作为 children 传入。
 *
 * - `collapsible` 时整卡是 `<details>`，头部行是 `<summary>`（点击展开/收起，
 *   附 chevron）；否则是静态卡，调用方用 `role` 决定通知语义（一般是 status）。
 * - `tone` 只影响图标配色与失败描边：ok = 完成绿、danger = 失败红、running = 旋转动画。
 */
export default function SystemEventCard({
  tone,
  icon,
  title,
  meta,
  metaTitle,
  actions,
  collapsible = false,
  defaultOpen = false,
  role,
  className,
  children,
}: {
  tone?: "ok" | "danger" | "running";
  icon: ReactNode;
  title: ReactNode;
  /** 标题右侧的等宽弱化信息（任务标签 / exit code），单行截断。 */
  meta?: ReactNode;
  /** meta 的悬浮提示（完整 job id 等）。 */
  metaTitle?: string;
  actions?: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  role?: string;
  className?: string;
  children?: ReactNode;
}) {
  const classes = `system-event${tone ? ` system-event-${tone}` : ""}${className ? ` ${className}` : ""}`;
  const head = (
    <>
      <span className="system-event-icon" aria-hidden="true">{icon}</span>
      <span className="system-event-title">{title}</span>
      {meta != null && (
        <span className="system-event-meta" title={metaTitle}>{meta}</span>
      )}
      {actions}
      {collapsible && <span className="system-event-chevron" aria-hidden="true">⌄</span>}
    </>
  );
  if (collapsible) {
    return (
      <details className={classes} open={defaultOpen}>
        <summary className="system-event-head">{head}</summary>
        {children}
      </details>
    );
  }
  return (
    <div className={classes} role={role}>
      <div className="system-event-head">{head}</div>
      {children}
    </div>
  );
}
