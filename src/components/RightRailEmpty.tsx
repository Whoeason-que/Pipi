import type { ReactNode } from "react";

export function RightRailEmpty({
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
    <div className={`empty-state right-rail-empty${className ? ` ${className}` : ""}`}>
      {icon && <span className="icon-tile right-rail-empty-icon">{icon}</span>}
      <strong>{title}</strong>
      {description ? <p>{description}</p> : null}
    </div>
  );
}
