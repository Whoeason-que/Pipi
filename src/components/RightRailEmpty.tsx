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
    <div className={`empty-state compact${className ? ` ${className}` : ""}`}>
      {icon && <span className="icon-tile">{icon}</span>}
      <strong>{title}</strong>
      {description ? <p>{description}</p> : null}
    </div>
  );
}
