import { useContext, useEffect, useMemo, useState, type FormEvent } from "react";
import { Popover } from "radix-ui";
import { getWindowManager } from "./window-manager.ts";
import { NavigationToggle } from "./AppNavigation";
import { LayoutContext } from "./layout-context";
import { isTauriRuntime } from "../platform.ts";
import { useI18n } from "../i18n";
import {
  IconBack,
  IconCheck,
  IconChevronDown,
  IconClose,
  IconFolder,
  IconGear,
  IconLayers,
  IconPanelRight,
  IconSearch,
} from "../icons";
import { getWorkspaceBasename, normalizeWorkspacePath, type WorkspaceInfo } from "./workspaces";

/** 工作区首字母块：比重复的 folder 图标更容易在列表里扫读。 */
const workspaceInitial = (name: string) => name.trim().charAt(0).toUpperCase() || "?";

interface AppTitleBarProps {
  title?: string;
  onOpenPalette?: () => void;
  workspaces?: WorkspaceInfo[];
  activeWorkspace?: string;
  /** 正在运行的主 Agent 所属工作区（归一化路径）。 */
  runningWorkspaces?: Set<string>;
  onSelectWorkspace?: (path: string) => void;
  onAddWorkspace?: (path: string) => void;
  onRemoveWorkspace?: (path: string) => void;
}

export default function AppTitleBar({
  title,
  onOpenPalette,
  workspaces = [],
  activeWorkspace = "all",
  runningWorkspaces,
  onSelectWorkspace,
  onAddWorkspace,
  onRemoveWorkspace,
}: AppTitleBarProps) {
  const { t } = useI18n();
  const { rightPanel, navigationOpen } = useContext(LayoutContext);
  const [isMaximized, setIsMaximized] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [managing, setManaging] = useState(false);
  const [newPath, setNewPath] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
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

  const normalizedActive = normalizeWorkspacePath(activeWorkspace);

  const activeWorkspaceName = useMemo(() => {
    if (activeWorkspace === "all") return t("app.workspaceFilterAll");
    const found = workspaces.find((w) => normalizeWorkspacePath(w.path) === normalizedActive);
    return found?.name || (activeWorkspace ? getWorkspaceBasename(activeWorkspace) : "");
  }, [activeWorkspace, normalizedActive, workspaces, t]);

  const countText = (n: number) =>
    t(n === 1 ? "workspace.groupAgentCountOne" : "workspace.groupAgentCount", { count: n });

  const totalAgentCount = useMemo(
    () => workspaces.reduce((sum, w) => sum + w.agentCount, 0),
    [workspaces],
  );

  const visibleWorkspaces = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return workspaces;
    return workspaces.filter((ws) =>
      ws.name.toLowerCase().includes(needle) || ws.path.toLowerCase().includes(needle),
    );
  }, [query, workspaces]);

  const customWorkspaces = useMemo(
    () => workspaces.filter((ws) => ws.custom),
    [workspaces],
  );

  const resetMenuState = () => {
    setManaging(false);
    setQuery("");
    setNewPath("");
    setAddError(null);
  };

  const handleMenuOpenChange = (open: boolean) => {
    setMenuOpen(open);
    if (!open) resetMenuState();
  };

  const chooseWorkspace = (path: string) => {
    onSelectWorkspace?.(path);
    setMenuOpen(false);
    resetMenuState();
  };

  const openManage = () => {
    setManaging(true);
    setQuery("");
    setAddError(null);
  };

  const submitAdd = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const norm = normalizeWorkspacePath(newPath);
    if (!norm) {
      setAddError(t("app.workspaceAddEmpty"));
      return;
    }
    if (workspaces.some((ws) => normalizeWorkspacePath(ws.path) === norm)) {
      setAddError(t("app.workspaceAddDuplicate"));
      return;
    }
    onAddWorkspace?.(norm);
    setNewPath("");
    setAddError(null);
  };

  return (
    <header className="app-titlebar" data-tauri-drag-region onDoubleClick={handleDoubleClick}>
      {/* 左侧：菜单栏（Workspaces 下拉切换） */}
      <div className="titlebar-menu-bar" data-tauri-drag-region="false">
        {/* Workspaces：触发器显示当前作用域，菜单可搜索、管理自定义工作区。 */}
        {workspaces && onSelectWorkspace && (
          <Popover.Root open={menuOpen} onOpenChange={handleMenuOpenChange}>
            <Popover.Trigger asChild>
              <button
                type="button"
                className={`titlebar-menu-item${menuOpen ? " active" : ""}`}
                title={t("app.workspaceFilterLabel")}
                aria-label={t("app.workspaceFilterLabel")}
              >
                <span className="titlebar-menu-icon">
                  {activeWorkspace === "all" ? <IconLayers size={14} /> : <IconFolder />}
                </span>
                <span className="titlebar-menu-label" title={activeWorkspaceName}>{activeWorkspaceName}</span>
                <span className="titlebar-menu-chevron">
                  <IconChevronDown />
                </span>
              </button>
            </Popover.Trigger>

            <Popover.Portal>
              <Popover.Content
                className="action-menu vs-menu"
                align="start"
                sideOffset={4}
                collisionPadding={8}
                aria-label={t("app.workspaceFilterLabel")}
              >
                {managing ? (
                  <>
                    <div className="vs-manage-head">
                      <button
                        type="button"
                        className="icon-btn compact"
                        title={t("app.workspaceManageBack")}
                        aria-label={t("app.workspaceManageBack")}
                        onClick={() => { setManaging(false); setAddError(null); }}
                      >
                        <IconBack />
                      </button>
                      <strong>{t("app.workspaceManage")}</strong>
                    </div>
                    <form className="vs-add-form" onSubmit={submitAdd}>
                      <input
                        className="text-input"
                        value={newPath}
                        onChange={(event) => { setNewPath(event.target.value); setAddError(null); }}
                        placeholder={t("app.workspaceAddPlaceholder")}
                        aria-label={t("app.workspaceAddPath")}
                        autoFocus
                      />
                      <button type="submit" className="btn primary small" disabled={!newPath.trim() || !onAddWorkspace}>
                        {t("app.workspaceAddAction")}
                      </button>
                    </form>
                    {addError && <p className="vs-add-error" role="alert">{addError}</p>}
                    <p className="vs-add-hint">{t("app.workspaceAddHint")}</p>
                    <div className="group-label vs-menu-section">{t("app.workspaceCustomSection")}</div>
                    {customWorkspaces.length === 0 ? (
                      <div className="list-status">{t("app.workspaceCustomEmpty")}</div>
                    ) : customWorkspaces.map((ws) => {
                      const name = ws.name || getWorkspaceBasename(ws.path);
                      return (
                        <div className="vs-custom-row" key={ws.path}>
                          <span className="vs-workspace-tile">{workspaceInitial(name)}</span>
                          <span className="vs-workspace-main">
                            <span className="vs-workspace-name">{name}</span>
                            <span className="vs-workspace-path" title={ws.path}>{ws.path}</span>
                          </span>
                          {onRemoveWorkspace && (
                            <button
                              type="button"
                              className="icon-btn compact vs-custom-remove"
                              title={t("app.workspaceRemove")}
                              aria-label={t("app.workspaceRemove")}
                              onClick={() => onRemoveWorkspace(ws.path)}
                            >
                              <IconClose />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </>
                ) : (
                  <>
                    <label className="vs-search">
                      <IconSearch />
                      <input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("app.workspaceFilterSearch")}
                        aria-label={t("app.workspaceFilterSearch")}
                        autoFocus
                      />
                    </label>

                    <button
                      type="button"
                      className={`vs-workspace-row${activeWorkspace === "all" ? " is-selected" : ""}`}
                      onClick={() => chooseWorkspace("all")}
                    >
                      <span className="vs-workspace-tile all"><IconLayers size={14} /></span>
                      <span className="vs-workspace-main">
                        <span className="vs-workspace-name">{t("app.workspaceFilterAll")}</span>
                        <span className="vs-workspace-path">{t("app.workspaceFilterAllHint")}</span>
                      </span>
                      <span className="vs-workspace-meta">
                        <span>{countText(totalAgentCount)}</span>
                        {activeWorkspace === "all" && <span className="vs-check"><IconCheck /></span>}
                      </span>
                    </button>

                    <div className="group-label vs-menu-section">{t("app.workspaceSection")}</div>

                    {visibleWorkspaces.map((ws) => {
                      const name = ws.name || getWorkspaceBasename(ws.path);
                      const selected = activeWorkspace !== "all" && normalizeWorkspacePath(ws.path) === normalizedActive;
                      const running = runningWorkspaces?.has(normalizeWorkspacePath(ws.path));
                      return (
                        <button
                          key={ws.path}
                          type="button"
                          className={`vs-workspace-row${selected ? " is-selected" : ""}`}
                          title={ws.path}
                          onClick={() => chooseWorkspace(ws.path)}
                        >
                          <span className="vs-workspace-tile">{workspaceInitial(name)}</span>
                          <span className="vs-workspace-main">
                            <span className="vs-workspace-name">{name}</span>
                            <span className="vs-workspace-path">{ws.path}</span>
                          </span>
                          <span className="vs-workspace-meta">
                            {running && <span className="status-dot ok halo" title={t("common.running")} />}
                            <span>{countText(ws.agentCount)}</span>
                            {selected && <span className="vs-check"><IconCheck /></span>}
                          </span>
                        </button>
                      );
                    })}

                    {visibleWorkspaces.length === 0 && (
                      <div className="list-status">
                        {query.trim() ? t("app.workspaceFilterEmpty") : t("app.workspaceEmpty")}
                      </div>
                    )}

                    {(onAddWorkspace || onRemoveWorkspace) && (
                      <button type="button" className="vs-manage-entry" onClick={openManage}>
                        <IconGear />
                        {t("app.workspaceManage")}
                      </button>
                    )}
                  </>
                )}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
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
