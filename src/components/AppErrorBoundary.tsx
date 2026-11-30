import type { ErrorInfo, ReactNode } from "react";
import { ErrorBoundary, type FallbackProps } from "react-error-boundary";
import { useI18n } from "../i18n";
import { IconAlertTriangle, IconRefresh } from "../icons";

/**
 * React 渲染错误边界。本地优先：错误只写控制台，不上报。
 *
 * - `AppErrorBoundary`：顶层，放在 I18nProvider 内、App 外，兜住整棵界面。
 * - `PaneErrorBoundary`：分区级，包住高风险区域；正常渲染时边界不产生 DOM，
 *   不改变现有布局，失败时回退面板以 `flex: 1` 填满该分区。
 */
export type ErrorBoundaryVariant = "app" | "pane";

interface BoundaryCopy {
  title: string;
  description: string;
  /** 重新加载整个应用（window.location.reload）。 */
  reload: string;
  /** app 变体是重置界面，pane 变体是重试本区域，都走 resetErrorBoundary。 */
  reset: string;
}

const COPY: Record<"en" | "zh", Record<ErrorBoundaryVariant, BoundaryCopy>> = {
  en: {
    app: {
      title: "Pipi ran into an unexpected error",
      description:
        "The interface failed to render. Reload the app, or reset the interface and try again.",
      reload: "Reload App",
      reset: "Reset Interface",
    },
    pane: {
      title: "This panel stopped rendering",
      description:
        "The rest of Pipi is still running. Retry this panel; reload the app if the error persists.",
      reload: "Reload App",
      reset: "Retry Panel",
    },
  },
  zh: {
    app: {
      title: "Pipi 遇到意外错误",
      description: "界面渲染失败。可以重新加载应用，或重置界面后再试。",
      reload: "重新加载应用",
      reset: "重置界面",
    },
    pane: {
      title: "此区域渲染失败",
      description: "其他区域仍在运行。可以重试此区域；若持续出错，请重新加载应用。",
      reload: "重新加载应用",
      reset: "重试此区域",
    },
  },
};

const UNKNOWN_ERROR = { en: "Unknown error", zh: "未知错误" } as const;

/** 只记录到控制台：Pipi 本地优先，不做错误上报。 */
function logBoundaryError(error: unknown, info: ErrorInfo) {
  console.error("[pipi] React render error", error, info.componentStack);
}

/** 展示 `error.message`，绝不展示 stack。 */
function readableMessage(error: unknown, locale: "en" | "zh"): string {
  if (typeof error === "string" && error.trim()) return error.trim();
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return UNKNOWN_ERROR[locale];
}

export function ErrorFallback({
  error,
  resetErrorBoundary,
  variant = "app",
}: FallbackProps & { variant?: ErrorBoundaryVariant }) {
  const { locale } = useI18n();
  const copy = COPY[locale][variant];
  const message = readableMessage(error, locale);
  const reload = () => window.location.reload();
  const reset = () => resetErrorBoundary();

  const reloadButton = (
    <button
      type="button"
      className={`btn${variant === "app" ? " primary" : ""}`}
      onClick={reload}
    >
      <IconRefresh />
      {copy.reload}
    </button>
  );
  const resetButton = (
    <button
      type="button"
      className={`btn${variant === "pane" ? " primary" : ""}`}
      onClick={reset}
    >
      {copy.reset}
    </button>
  );

  return (
    <div className={`error-boundary error-boundary-${variant}`} role="alert">
      <div className="error-boundary-card">
        <span className="icon-tile error-boundary-icon" aria-hidden="true">
          <IconAlertTriangle />
        </span>
        {variant === "app" ? (
          <h1 className="error-boundary-title">{copy.title}</h1>
        ) : (
          <h2 className="error-boundary-title">{copy.title}</h2>
        )}
        <p className="error-boundary-desc">{copy.description}</p>
        <pre className="error-boundary-message">{message}</pre>
        <div className="error-boundary-actions">
          {variant === "app" ? (
            <>
              {reloadButton}
              {resetButton}
            </>
          ) : (
            <>
              {resetButton}
              {reloadButton}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const AppFallback = (props: FallbackProps) => <ErrorFallback {...props} variant="app" />;
const PaneFallback = (props: FallbackProps) => <ErrorFallback {...props} variant="pane" />;

export function AppErrorBoundary({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary FallbackComponent={AppFallback} onError={logBoundaryError}>
      {children}
    </ErrorBoundary>
  );
}

/**
 * 分区边界。`resetKeys` 变化时自动复位（例如切换会话），
 * 让用户不需要手动重试就能从一条坏会话切到另一条。
 */
export function PaneErrorBoundary({
  children,
  resetKeys,
}: {
  children: ReactNode;
  resetKeys?: unknown[];
}) {
  return (
    <ErrorBoundary FallbackComponent={PaneFallback} onError={logBoundaryError} resetKeys={resetKeys}>
      {children}
    </ErrorBoundary>
  );
}
