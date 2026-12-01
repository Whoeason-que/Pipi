import type { ReactNode } from "react";
import { useI18n } from "../i18n";
import { IconAlertTriangle } from "../icons";
import { EmptyState } from "./EmptyState";

/**
 * 页面/分区级加载失败的统一呈现：错误图标 + 标题 + 详情 + 重试。
 * 刷新类失败（不影响已展示内容）仍用 `Notice`，不要挤掉整块内容。
 */
export function ErrorState({
  title,
  message,
  onRetry,
  retryLabel,
  compact = false,
  fill = false,
  className,
}: {
  title: ReactNode;
  message?: ReactNode;
  onRetry?: () => void;
  retryLabel?: ReactNode;
  compact?: boolean;
  fill?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  return (
    <div role="alert" className={className}>
      <EmptyState
        icon={<IconAlertTriangle />}
        iconTone="danger"
        title={title}
        hint={message}
        compact={compact}
        fill={fill}
        action={
          onRetry ? (
            <button type="button" className="btn ghost" onClick={onRetry}>
              {retryLabel ?? t("common.retry")}
            </button>
          ) : undefined
        }
      />
    </div>
  );
}
