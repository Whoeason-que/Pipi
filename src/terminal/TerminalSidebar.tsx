// 终端分区侧栏：列出当前工作区的终端标签，新建/切换/关闭都在这里，
// 主区只保留终端工具栏与画面（聊天右栏的终端仍有自己的标签行）。

import { useContext } from "react";
import { LayoutContext } from "../app/layout-context";
import { SidebarSectionHeader } from "../components/SidebarSectionHeader";
import { useI18n } from "../i18n";
import { IconClose, IconPlus } from "../icons";
import { useTerminalTabs } from "./terminal-tabs";

export function TerminalSidebar() {
  const { t } = useI18n();
  const { closeNavigation } = useContext(LayoutContext);
  const view = useTerminalTabs();
  const tabs = view?.tabs ?? [];
  const maxed = view !== null && !view.canCreate;

  return (
    <>
      <SidebarSectionHeader title={t("terminal.title")} count={tabs.length}>
        <button
          type="button"
          className="icon-btn"
          title={maxed && !view?.busy ? t("terminal.maxTabs") : t("terminal.new")}
          aria-label={t("terminal.new")}
          disabled={!view?.canCreate}
          onClick={() => {
            view?.create();
            closeNavigation();
          }}
        >
          <IconPlus />
        </button>
      </SidebarSectionHeader>

      {view && tabs.length === 0 && <div className="session pending">{t("terminal.emptyTitle")}</div>}

      {tabs.length > 0 && (
        <nav className="sidebar-list terminal-side-list" aria-label={t("terminal.title")}>
          {tabs.map((tab) => {
            const active = tab.id === view?.selected;
            return (
              <div key={tab.id} className={`sidebar-row terminal-side-item${active ? " active" : ""}`}>
                <button
                  type="button"
                  className="terminal-side-open"
                  title={tab.workspace}
                  aria-current={active ? "true" : undefined}
                  onClick={() => {
                    view?.select(tab.id);
                    closeNavigation();
                  }}
                >
                  <span
                    className={`terminal-tab-dot${tab.running ? " running" : ""}`}
                    aria-hidden="true"
                  />
                  <span className="truncate terminal-side-title">{tab.title}</span>
                </button>
                <button
                  type="button"
                  className="icon-btn compact terminal-side-close"
                  title={t("terminal.close")}
                  aria-label={t("terminal.close")}
                  onClick={() => view?.close(tab.id)}
                >
                  <IconClose />
                </button>
              </div>
            );
          })}
        </nav>
      )}
    </>
  );
}
