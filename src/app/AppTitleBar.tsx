import { useEffect, useState } from "react";
import { getWindowManager } from "./window-manager";
import { isTauriRuntime } from "../platform";
import { useI18n } from "../i18n";
import { IconSearch } from "../icons";

interface AppTitleBarProps {
  title?: string;
  onOpenPalette?: () => void;
}

export default function AppTitleBar({ title, onOpenPalette }: AppTitleBarProps) {
  const { t } = useI18n();
  const [isMaximized, setIsMaximized] = useState(false);
  const isDesktop = isTauriRuntime();
  const wm = getWindowManager();

  useEffect(() => {
    if (!wm) return;
    let mounted = true;

    wm.isMaximized().then((max) => {
      if (mounted) setIsMaximized(max);
    });

    const cleanup = wm.onResized(async () => {
      const max = await wm.isMaximized();
      if (mounted) setIsMaximized(max);
    });

    return () => {
      mounted = false;
      cleanup.then((fn) => fn());
    };
  }, [wm]);

  const handleDoubleClick = () => {
    if (wm) {
      void wm.toggleMaximize();
    }
  };

  return (
    <header className="app-titlebar" data-tauri-drag-region onDoubleClick={handleDoubleClick}>
      {/* 左侧：Logo 标识与应用标题 */}
      <div className="titlebar-leading" data-tauri-drag-region>
        <span className="titlebar-logo">Pipi</span>
        <span className="titlebar-divider" />
        <span className="titlebar-title truncate">{title || "Pipi"}</span>
      </div>

      {/* 中部：拖拽占位区与 Command Center 快捷搜索 */}
      <div className="titlebar-center" data-tauri-drag-region>
        {onOpenPalette && (
          <button
            type="button"
            className="titlebar-command-center"
            onClick={onOpenPalette}
            title={t("app.quickActionsShortcut")}
            aria-label={t("app.openQuickActions")}
            data-tauri-drag-region="false"
          >
            <IconSearch />
            <span className="titlebar-command-label truncate">
              {title ? `Pipi · ${title}` : t("nav.quickSearch")}
            </span>
            <kbd className="titlebar-command-shortcut">⌘ K</kbd>
          </button>
        )}
      </div>

      {/* 右侧：窗口控制三键 (仅在桌面端显示) */}
      <div className="titlebar-trailing" data-tauri-drag-region>
        {isDesktop && wm && (
          <div className="window-controls" data-tauri-drag-region="false">
            <button
              type="button"
              className="win-btn win-minimize"
              title={t("app.minimizeWindow") || "Minimize"}
              aria-label={t("app.minimizeWindow") || "Minimize"}
              onClick={() => void wm.minimize()}
            >
              <svg width="10" height="1" viewBox="0 0 10 1" aria-hidden="true">
                <path d="M0 0h10v1H0z" fill="currentColor" />
              </svg>
            </button>

            <button
              type="button"
              className="win-btn win-maximize"
              title={isMaximized ? (t("app.restoreWindow") || "Restore") : (t("app.maximizeWindow") || "Maximize")}
              aria-label={isMaximized ? (t("app.restoreWindow") || "Restore") : (t("app.maximizeWindow") || "Maximize")}
              onClick={() => void wm.toggleMaximize()}
            >
              {isMaximized ? (
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                  <path
                    d="M2 0h8v8H8v2H0V2h2V0zm1 1v1h5v5h1V1H3zm-2 2v6h6V3H1z"
                    fill="currentColor"
                  />
                </svg>
              ) : (
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                  <path d="M0 0h10v10H0V0zm1 1v8h8V1H1z" fill="currentColor" />
                </svg>
              )}
            </button>

            <button
              type="button"
              className="win-btn win-close"
              title={t("app.closeWindow") || "Close"}
              aria-label={t("app.closeWindow") || "Close"}
              onClick={() => void wm.close()}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <path
                  d="m1 0 4 4 4-4 1 1-4 4 4 4-1 1-4-4-4 4-1-1 4-4-4-4 1-1z"
                  fill="currentColor"
                />
              </svg>
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
