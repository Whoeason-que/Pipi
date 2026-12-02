// MCP 侧栏：按 Agent 分组列出声明的服务器；组头「+」直接把新服务器加到该 Agent。

import { LoadingState } from "../components/LoadingState";
import { SidebarPane } from "../components/SidebarPane";
import { useI18n } from "../i18n";
import { IconPlus, IconRefresh, IconServer } from "../icons";
import type { AgentDefinition, McpServerStatusView } from "../types";

export interface McpSelection {
  agentName: string;
  serverName: string;
}

export function McpSidebar({
  agents,
  selected,
  statuses,
  loading,
  onSelect,
  onRefresh,
  onAdd,
}: {
  agents: AgentDefinition[];
  selected: McpSelection | null;
  statuses: Record<string, McpServerStatusView[]>;
  loading: boolean;
  onSelect: (selection: McpSelection | null) => void;
  onRefresh: () => void;
  onAdd: (agentName?: string) => void;
}) {
  const { t } = useI18n();
  const groups = agents.filter((agent) => agent.mcpServers.length > 0);
  const total = groups.reduce((count, agent) => count + agent.mcpServers.length, 0);

  return (
    <SidebarPane
      title={t("nav.mcp")}
      count={total}
      actions={
        <>
          <button
            type="button"
            className="icon-btn"
            title={t("mcp.add")}
            aria-label={t("mcp.add")}
            onClick={() => onAdd()}
          >
            <IconPlus />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={t("mcp.refresh")}
            aria-label={t("mcp.refresh")}
            onClick={onRefresh}
          >
            <IconRefresh />
          </button>
        </>
      }
    >
      {loading && total === 0 && (
        <LoadingState label={t("mcp.loading")} />
      )}
      {!loading && groups.length === 0 && (
        <div className="list-status">{t("mcp.emptySidebar")}</div>
      )}

      <nav className="sidebar-list mcp-list" aria-label={t("mcp.serversAria")}>
        {groups.map((agent) => {
          const rows = statuses[agent.name] ?? [];
          return (
            <div className="mcp-group" key={agent.name}>
              <div className="mcp-group-head">
                <span className="group-label truncate mcp-group-name" title={agent.name}>{agent.name}</span>
                <button
                  type="button"
                  className="icon-btn"
                  title={t("mcp.addToAgent", { name: agent.name })}
                  aria-label={t("mcp.addToAgent", { name: agent.name })}
                  onClick={() => onAdd(agent.name)}
                >
                  <IconPlus />
                </button>
              </div>
              {agent.mcpServers.map((server) => {
                const status = rows.find((row) => row.name === server.name);
                const active =
                  selected?.agentName === agent.name
                  && selected.serverName === server.name;
                const connected = status?.connected ?? false;
                return (
                  <button
                    key={server.name}
                    type="button"
                    className={`sidebar-item mcp-item${active ? " active" : ""}`}
                    aria-current={active ? "page" : undefined}
                    title={server.command}
                    onClick={() =>
                      onSelect(active ? null : {
                        agentName: agent.name,
                        serverName: server.name,
                      })
                    }
                  >
                    <span className="icon-tile sidebar-item-icon"><IconServer /></span>
                    <span className="mcp-item-body">
                      <span className="truncate sidebar-item-title">
                        {server.name}
                        {!server.enabled && (
                          <span className="badge pill">{t("mcp.disabled")}</span>
                        )}
                      </span>
                      <span className="sidebar-item-meta mcp-item-meta">
                        <span
                          className={`status-dot ${connected ? "ok" : "muted"}`}
                          title={connected ? t("mcp.connected") : t("mcp.disconnected")}
                        />
                        <span>
                          {!server.enabled
                            ? t("mcp.disabled")
                            : status
                              ? t("mcp.toolCount", { count: status.tools })
                              : t("mcp.notRunYet")}
                        </span>
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </nav>
    </SidebarPane>
  );
}
