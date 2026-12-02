import { useI18n } from "../i18n";
import { IconRefresh } from "../icons";

/** 重试入口的唯一按钮形态：小号 ghost + 刷新图标。 */
export function RetryButton({
  onClick,
  label,
  className,
}: {
  onClick: () => void;
  label?: string;
  className?: string;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className={`btn ghost small${className ? ` ${className}` : ""}`}
      onClick={onClick}
    >
      <IconRefresh /> {label ?? t("common.retry")}
    </button>
  );
}
