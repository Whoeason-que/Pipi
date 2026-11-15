import { useContext, useEffect, useMemo, useState } from "react";
import { DropdownMenu } from "radix-ui";
import { getWindowManager } from "./window-manager.ts";
import { NavigationToggle } from "./AppNavigation";
import { LayoutContext } from "./layout-context";
import { isTauriRuntime } from "../platform.ts";
import { useI18n } from "../i18n";
import { IconCheck, IconChevronDown, IconFolder, IconPanelRight, IconSearch } from "../icons";
import { getWorkspaceBasename, type WorkspaceInfo } from "./workspaces";

interface AppTitleBarProps {
  title?: string;
  onOpenPalette?: () => void;
  workspaces?: WorkspaceInfo[];
  activeWorkspace?: string;
  onSelectWorkspace?: (path: string) => void;
  onOpenHome?: () => void;
}

export default function AppTitleBar({
  title,
  onOpenPalette,
  workspaces = [],
  activeWorkspace = "all",
  onSelectWorkspace,
  onOpenHome,
}: AppTitleBarProps) {
  const { t } = useI18n();
  const { rightPanel, navigationOpen } = useContext(LayoutContext);
  const [isMaximized, setIsMaximized] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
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

  // 当前选中工作区标签
  const activeWorkspaceName = useMemo(() => {
    if (activeWorkspace === "all") return t("app.workspaceFilterAll") || "All";
    const found = workspaces.find((w) => w.path === activeWorkspace);
    return found?.name || (activeWorkspace ? getWorkspaceBasename(activeWorkspace) : "");
  }, [activeWorkspace, workspaces, t]);

  const countText = (n: number) =>
    t(n === 1 ? "workspace.groupAgentCountOne" : "workspace.groupAgentCount", { count: n });

  const totalAgentCount = useMemo(
    () => workspaces.reduce((sum, w) => sum + w.agentCount, 0),
    [workspaces],
  );

  return (
    <header className="app-titlebar" data-tauri-drag-region onDoubleClick={handleDoubleClick}>
      {/* 左侧：菜单栏 (Pipi + Workspaces 下拉切换) */}
      <div className="titlebar-menu-bar" data-tauri-drag-region="false">
        {/* Pipi 品牌按钮 */}
        <button
          type="button"
          className="titlebar-menu-item titlebar-brand-item"
          onClick={onOpenHome}
          title={t("workspace.title") || "Pipi Home"}
          aria-label="Pipi Home"
        >
          <span className="titlebar-logo">Pipi</span>
        </button>

        {/* Workspaces 菜单项 (VS Code 风格下拉菜单) */}
        {workspaces && onSelectWorkspace && (
          <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className={`titlebar-menu-item${menuOpen ? " active" : ""}`}
                title={t("app.workspaceFilterLabel") || "Workspaces"}
                aria-label={t("app.workspaceFilterLabel") || "Workspaces"}
              >
                <span className="titlebar-menu-label">Workspaces</span>
                {activeWorkspaceName && (
                  <span className="titlebar-menu-scope-badge">{activeWorkspaceName}</span>
                )}
                <span className="titlebar-menu-chevron">
                  <IconChevronDown />
                </span>
              </button>
            </DropdownMenu.Trigger>

            <DropdownMenu.Portal>
              <DropdownMenu.Content
                className="vs-menu"
                align="start"
                sideOffset={4}
                collisionPadding={8}
              >
                {/* 选项 1: 全部工作区 */}
                <DropdownMenu.Item
                  className={`vs-menu-item${activeWorkspace === "all" ? " is-selected" : ""}`}
                  onSelect={() => onSelectWorkspace("all")}
                >
                  <div className="vs-menu-item-main">
                    <IconFolder />
                    <span className="vs-menu-title">{t("app.workspaceFilterAll") || "All Workspaces"}</span>
                  </div>
                  <div className="vs-menu-item-meta">
                    <span className="vs-menu-desc">{countText(totalAgentCount)}</span>
                    {activeWorkspace === "all" && (
                      <span className="vs-menu-check">
                        <IconCheck />
                      </span>
                    )}
                  </div>
                </DropdownMenu.Item>

                {workspaces.length > 0 && <DropdownMenu.Separator className="vs-menu-separator" />}

                {/* 各工作区列表 */}
                {workspaces.map((ws) => {
                  const isSelected = activeWorkspace === ws.path;
                  const name = ws.name || getWorkspaceBasename(ws.path);
                  return (
                    <DropdownMenu.Item
                      key={ws.path}
                      className={`vs-menu-item${isSelected ? " is-selected" : ""}`}
                      onSelect={() => onSelectWorkspace(ws.path)}
                      title={ws.path}
                    >
                      <div className="vs-menu-item-main">
                        <IconFolder />
                        <div className="vs-menu-item-labels">
                          <span className="vs-menu-title">{name}</span>
                          <span className="vs-menu-subpath">{ws.path}</span>
                        </div>
                      </div>
                      <div className="vs-menu-item-meta">
                        <span className="vs-menu-desc">{countText(ws.agentCount)}</span>
                        {isSelected && (
                          <span className="vs-menu-check">
                            <IconCheck />
                          </span>
                        )}
                      </div>
                    </DropdownMenu.Item>
                  );
                })}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
      </div>

      {/* 中部：左/右栏开关分列 Command Center 两侧（拖拽占位区仍可拖动） */}
      <div className="titlebar-center" data-tauri-drag-region>
        <NavigationToggle />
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
        {rightPanel && !navigationOpen && (
          <button
            type="button"
            className={`icon-btn titlebar-right-toggle${rightPanel.open ? " active" : ""}`}
            onClick={rightPanel.toggle}
            aria-expanded={rightPanel.open}
            aria-label={rightPanel.label}
            title={rightPanel.label}
            data-tauri-drag-region="false"
          >
            <IconPanelRight />
            {rightPanel.badge && !rightPanel.open && <span className="tab-dot" />}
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
