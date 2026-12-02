import type { ReactNode } from "react";

/**
 * 中栏页头模板：每个界面（登录页除外）都用它渲染中栏最上方那一行。
 * 几何由 .column-header 统一（40px、左右 16px、底边线），这里只负责槽位：
 * leading 放返回键/状态点，icon 放图标块，subtitle 放第二行小字。
 */
export function ScreenHeader({
  leading,
  icon,
  title,
  subtitle,
  actions,
  className,
  ariaLabel,
}: {
  leading?: ReactNode;
  icon?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <header
      className={`column-header screen-header${className ? ` ${className}` : ""}`}
      aria-label={ariaLabel}
    >
      {leading}
      {icon && <span className="icon-tile screen-header-icon">{icon}</span>}
      <div className="screen-header-heading">
        <span className="screen-header-title">{title}</span>
        {subtitle && <span className="caption screen-header-subtitle">{subtitle}</span>}
      </div>
      <span className="spacer" />
      {actions && <div className="screen-header-actions">{actions}</div>}
    </header>
  );
}
