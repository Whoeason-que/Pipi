export type StatusDotTone =
  | "ok"
  | "warn"
  | "danger"
  | "accent"
  | "suspended"
  | "muted"
  | "unread";

/**
 * 状态点的唯一实现。语义色只允许这几档；运行态的光晕用 `halo`。
 * 状态点本身对辅助技术隐藏，状态文案由宿主提供。
 */
export function StatusDot({
  tone,
  halo = false,
  className,
}: {
  /** 语义色；省略时是默认的中性灰点。 */
  tone?: StatusDotTone;
  halo?: boolean;
  className?: string;
}) {
  const classes = [
    "status-dot",
    tone,
    halo ? "halo" : null,
    className,
  ].filter(Boolean).join(" ");
  return <span className={classes} aria-hidden="true" />;
}
