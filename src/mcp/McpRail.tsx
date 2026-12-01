// MCP 右栏：选中服务器的连接状态、工具清单与操作（测试 / 移除）。

import { RightRail, type RightRailController } from "../app/right-rail";
import { EmptyState } from "../components/EmptyState";
import { StatusDot } from "../components/StatusDot";
import { parseToolName } from "../chat/tool-identity";
import { useI18n } from "../i18n";
import { IconServer } from "../icons";
import { type AgentDefinition, type McpServer, type McpServerStatusView } from "../types";
export function McpRail({
  controller,
  agent,
  server,
  status,
  testing,
  canTest,
  onTest,
  onRemove,
}: {
  controller: RightRailController;
  agent: AgentDefinition | null;
  server: McpServer | null;
  status: McpServerStatusView | null;
  testing: boolean;
  canTest: boolean;
  onTest: () => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const connected = status?.connected ?? false;
  const sandbox = server?.sandbox ?? agent?.permissions.sandbox;
  return (
    <RightRail
      id="mcp-rail"
      label={server?.name ?? t("mcp.detailsTitle")}
      subtitle={agent?.name}
      icon={<IconServer />}
      controller={controller}
      actions={
        server ? (
          <button
            type="button"
            className="btn ghost"
            onClick={onTest}
            disabled={testing || !canTest}
          >
            {testing ? t("mcp.testing") : t("mcp.test")}
          </button>
        ) : undefined
      }
    >
      {server && agent ? (
        <div className="mcp-rail">
          <section className="right-rail-section">
            <h3>{t("mcp.statusHeading")}</h3>
            <div className="right-rail-kv">
              <span>{t("mcp.statusLabel")}</span>
              <span className="mcp-status-line">
                <StatusDot tone={connected ? "ok" : "muted"} />
                {connected ? t("mcp.connected") : t("mcp.disconnected")}
              </span>
            </div>
            <div className="right-rail-kv">
              <span>{t("mcp.enabledLabel")}</span>
              <span>{server.enabled ? t("mcp.enabled") : t("mcp.disabled")}</span>
            </div>
            <div className="right-rail-kv">
              <span>{t("mcp.toolsLabel")}</span>
              <span>{status ? status.tools : 0}</span>
            </div>
            <div className="right-rail-kv">
              <span>{t("mcp.sandboxLabel")}</span>
              <span>{sandbox ? t(`workspace.sandbox.${sandbox}`) : "—"}</span>
            </div>
            <p className="right-rail-note">{t("mcp.statusNote")}</p>
          </section>

          {status?.error && (
            <section className="right-rail-section">
              <h3>{t("mcp.lastError")}</h3>
              <pre className="mcp-error">{status.error}</pre>
            </section>
          )}

          <section className="right-rail-section">
            <h3>{t("mcp.declaredTools", { count: status?.declaredTools.length ?? 0 })}</h3>
            {status?.declaredTools.length ? (
              <ul className="right-rail-list mcp-tool-list">
                {status.declaredTools.map((wireName) => {
                  const identity = parseToolName(wireName);
                  return (
                    <li className="right-rail-item mono" key={wireName} title={wireName}>
                      {identity.kind === "mcp" ? identity.tool : wireName}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="right-rail-note">{t("mcp.noTools")}</p>
            )}
          </section>

          <section className="right-rail-section">
            <h3>{t("mcp.commandHeading")}</h3>
            <pre className="mcp-command">{formatCommand(server)}</pre>
            <button type="button" className="btn ghost danger mcp-remove" onClick={onRemove}>
              {t("mcp.remove")}
            </button>
          </section>
        </div>
      ) : (
        <EmptyState
          icon={<IconServer />}
          title={t("mcp.noSelectionTitle")}
          hint={t("mcp.noSelectionDescription")}
        />
      )}
    </RightRail>
  );
}

function formatCommand(server: McpServer): string {
  return [server.command, ...server.args].join(" ");
}
