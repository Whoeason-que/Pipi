import type { ReactNode } from "react";

/**
 * 输入区干预卡片的统一卡壳（提问 / 审批）：与输入框同宽的居中卡片 +
 * 标题行 + 正文槽位 + 可选底部操作行。业务逻辑（选项、输入、busy）留在各卡片里。
 *
 * - `tone` = neutral（软描边，提问）/ warn（警告描边，审批）；
 * - `className` 保留各卡自己的钩子类（question-card / approval-card），
 *   供正文细节样式（选项行、pre、actions）继续挂载。
 */
export default function ComposerInterventionCard({
  tone = "neutral",
  title,
  actions,
  ariaLabel,
  className,
  children,
}: {
  tone?: "neutral" | "warn";
  title: ReactNode;
  actions?: ReactNode;
  ariaLabel: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <section
      className={`intervention-card${tone === "warn" ? " intervention-warn" : ""}${className ? ` ${className}` : ""}`}
      aria-label={ariaLabel}
    >
      <div className="intervention-title">{title}</div>
      {children}
      {actions && <div className="intervention-actions">{actions}</div>}
    </section>
  );
}
