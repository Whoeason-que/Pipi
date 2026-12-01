import { IconCheck, IconCopy } from "../icons";
import { useCopyFeedback } from "./use-copy";

/**
 * 复制按钮的唯一实现：真实成功才显示「已复制」，失败停留更久。
 *
 * - `variant="icon"`：图标按钮，提示走 title / aria-label；
 * - `variant="label"`：共享 ghost 按钮（文件内容、路径等）；
 * - `variant="bare"`：自有点击样式的裸按钮，只借用复制状态与图标（代码块、错误卡）。
 */
export function CopyButton({
  text,
  label,
  title,
  ariaLabel,
  variant = "icon",
  className,
  disabled = false,
  showFailNote = false,
}: {
  text: string;
  /** 按钮文案（label / bare 变体）；默认跟随复制状态。 */
  label?: string;
  /** icon 变体的悬浮提示；默认同样跟随复制状态。 */
  title?: string;
  /** icon 变体的无障碍名；默认与 title 一致。 */
  ariaLabel?: string;
  variant?: "icon" | "label" | "bare";
  className?: string;
  disabled?: boolean;
  /** 复制失败时在按钮内浮出说明（消息复制这类紧凑场景）。 */
  showFailNote?: boolean;
}) {
  const { state, copy, label: feedbackLabel } = useCopyFeedback();
  const copied = state === "copied";
  const failed = state === "failed";
  const icon = copied ? <IconCheck /> : <IconCopy />;
  const onClick = () => void copy(text);
  const stateClasses = `${copied ? " copied" : ""}${failed ? " copy-failed" : ""}`;

  if (variant === "bare") {
    return (
      <button
        type="button"
        className={`${className ?? ""}${stateClasses}`.trim()}
        onClick={onClick}
        title={title ?? feedbackLabel}
        aria-label={ariaLabel ?? title ?? feedbackLabel}
        disabled={disabled}
      >
        {icon}
        <span className="copy-label">{label ?? feedbackLabel}</span>
      </button>
    );
  }

  if (variant === "label") {
    return (
      <button
        type="button"
        className={`btn ghost small${stateClasses}${className ? ` ${className}` : ""}`}
        onClick={onClick}
        title={title}
        aria-label={ariaLabel ?? title}
        disabled={disabled}
      >
        {icon}
        {label ?? feedbackLabel}
      </button>
    );
  }

  return (
    <button
      type="button"
      className={`icon-btn${stateClasses}${className ? ` ${className}` : ""}`}
      onClick={onClick}
      title={title ?? feedbackLabel}
      aria-label={copied || failed ? feedbackLabel : ariaLabel ?? title ?? feedbackLabel}
      disabled={disabled}
    >
      {icon}
      {showFailNote && failed && <span className="copy-error-note" role="status">{feedbackLabel}</span>}
    </button>
  );
}
