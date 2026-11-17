import { RightRail, type RightRailController } from "../app/right-rail";
import type { WorkspaceInfo } from "../app/workspaces";
import { RightRailEmpty } from "../components/RightRailEmpty";
import { useI18n } from "../i18n";
import { IconClose, IconPlus, IconTerminal } from "../icons";
import type { AgentDefinition } from "../types";
import { useTerminalTabs } from "./terminal-tabs";

interface TerminalRailProps {
  controller: RightRailController;
  workspace: Pick<WorkspaceInfo, "name" | "path"> | null;
  agent: AgentDefinition | null;
}

/** 终端页右栏：工作区身份 + 该工作区终端的实时标签快照。 */
export function TerminalRail({ controller, workspace, agent }: TerminalRailProps) {
  const { t } = useI18n();
  const tabs = useTerminalTabs();

  return (
    <RightRail
      id="terminal-rail"
      controller={controller}
      label={t("terminal.railTitle")}
      subtitle={workspace?.name ?? t("terminal.workspace")}
    >
      <section className="right-rail-section">
        <h3>{t("terminal.workspace")}</h3>
        {workspace ? (
          <>
            <div className="right-rail-kv">
              <span>{t("terminal.railNameLabel")}</span>
              <span>{workspace.name}</span>
            </div>
            <div className="right-rail-kv">
              <span>{t("terminal.railPathLabel")}</span>
              <span className="mono">{workspace.path}</span>
            </div>
          </>
        ) : (
          <p>{t("terminal.unavailable")}</p>
        )}
        {agent && (
          <div className="right-rail-kv">
            <span>{t("terminal.railAgentLabel")}</span>
            <span>{agent.name}</span>
          </div>
        )}
        <p className="right-rail-note">{t("terminal.railNote")}</p>
      </section>

      <section className="right-rail-section">
        <h3>{t("terminal.railTabs")}</h3>
        {tabs && tabs.tabs.length ? (
          <>
            <div className="right-rail-list">
              {tabs.tabs.map((tab) => (
                <div
                  className={`right-rail-item${tabs.selected === tab.id ? " active" : ""}`}
                  key={tab.id}
                  style={{ cursor: "default" }}
                >
                  <button
                    type="button"
                    className="rail-tab-select"
                    onClick={() => tabs.select(tab.id)}
                  >
                    <span className={`status-dot${tab.running ? " ok halo" : " muted"}`} />
                    <span className="truncate">{tab.title}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn compact"
                    title={t("terminal.close")}
                    aria-label={t("terminal.close")}
                    onClick={() => tabs.close(tab.id)}
                  >
                    <IconClose />
                  </button>
                </div>
              ))}
            </div>
            <div className="right-rail-actions-row">
              <button
                type="button"
                className="btn small"
                disabled={!tabs.canCreate}
                onClick={tabs.create}
              >
                <IconPlus />
                {t("terminal.new")}
              </button>
            </div>
          </>
        ) : (
          <RightRailEmpty
            icon={<IconTerminal />}
            title={t("terminal.railEmptyTitle")}
            description={t("terminal.railEmptyHint")}
          />
        )}
      </section>
    </RightRail>
  );
}
