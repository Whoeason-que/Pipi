import type { ReactNode } from "react";

/** 检查器空态：统一 `.inspector-empty > .icon-tile + strong + p` 的既有 DOM。 */
export function InspectorEmpty({
  icon,
  title,
  description,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`inspector-empty${className ? ` ${className}` : ""}`}>
      {icon ? <span className="icon-tile inspector-empty-icon">{icon}</span> : null}
      <strong>{title}</strong>
      {description ? <p>{description}</p> : null}
    </div>
  );
}
