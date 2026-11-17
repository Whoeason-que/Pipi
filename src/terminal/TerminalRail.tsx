import { RightRail, type RightRailController } from "../app/right-rail";
import type { WorkspaceInfo } from "../app/workspaces";
import { useI18n } from "../i18n";
import type { AgentDefinition } from "../types";
import { useTerminalTabs } from "./terminal-tabs";

interface TerminalRailProps {
  controller: RightRailController;
  workspace: Pick<WorkspaceInfo, "name" | "path"> | null;
  agent: AgentDefinition | null;
}

/**
 * 终端页右栏：只放工作区身份与终端概况。标签列表由左侧栏拥有，
 * 这里不再镜像，避免同一个列表出现两次。
 */
export function TerminalRail({ controller, workspace, agent }: TerminalRailProps) {
  const { t } = useI18n();
  const tabs = useTerminalTabs();
  const total = tabs?.tabs.length ?? 0;
  const running = tabs?.tabs.filter((tab) => tab.running).length ?? 0;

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
        <div className="right-rail-kv">
          <span>{t("terminal.railTabs")}</span>
          <span>{total}</span>
        </div>
        <div className="right-rail-kv">
          <span>{t("terminal.running")}</span>
          <span>{running}</span>
        </div>
        <p className="right-rail-note">{t("terminal.railNote")}</p>
      </section>
    </RightRail>
  );
}
