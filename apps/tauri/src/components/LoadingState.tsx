import type { ReactNode } from "react";
import { useI18n } from "../i18n";

/**
 * 加载态的唯一呈现：spinner + 文案。
 *
 * - 侧栏/列表：默认（`.list-status` 密度）；
 * - 页面主区：`block`（居中留白）。
 */
export function LoadingState({
  label,
  block = false,
  className,
}: {
  /** 默认「加载中…」。 */
  label?: ReactNode;
  block?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  const classes = [
    block ? "loading-state" : "list-status",
    className,
  ].filter(Boolean).join(" ");
  return (
    <div className={classes} role="status">
      <span className="spinner" aria-hidden="true" />
      <span>{label ?? t("common.loading")}</span>
    </div>
  );
}
