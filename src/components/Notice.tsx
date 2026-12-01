import type { ReactNode } from "react";
import { useI18n } from "../i18n";
import { IconClose } from "../icons";

export type NoticeTone = "danger" | "warn" | "ok" | "info";

/**
 * 提示条的唯一实现：tone、紧凑/横幅变体、可选图标与关闭键。
 *
 * 危险/警告默认 `role="alert"`；成功/信息默认 `role="status"`。
 * 页面级只保留一条 owner（不要在全局 banner、页面 banner、侧栏里重复同一条错误）。
 */
export function Notice({
  tone = "danger",
  compact = false,
  banner = false,
  icon,
  action,
  children,
  onDismiss,
  role,
  className,
}: {
  tone?: NoticeTone;
  compact?: boolean;
  banner?: boolean;
  icon?: ReactNode;
  /** 行内操作（如重试）；顺序固定为 内容 → 操作 → 关闭。 */
  action?: ReactNode;
  children: ReactNode;
  onDismiss?: () => void;
  role?: "alert" | "status";
  className?: string;
}) {
  const { t } = useI18n();
  const classes = [
    "notice",
    tone === "danger" ? null : tone,
    compact ? "compact" : null,
    banner ? "banner" : null,
    className,
  ].filter(Boolean).join(" ");
  return (
    <div
      className={classes}
      role={role ?? (tone === "danger" || tone === "warn" ? "alert" : "status")}
    >
      {icon}
      <span>{children}</span>
      {action}
      {onDismiss && (
        <button
          type="button"
          className="error-dismiss"
          aria-label={t("common.close")}
          onClick={onDismiss}
        >
          <IconClose />
        </button>
      )}
    </div>
  );
}
