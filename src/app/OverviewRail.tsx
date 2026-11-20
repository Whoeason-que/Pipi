import { useI18n } from "../i18n";
import { IconFile, IconGit } from "../icons";
import type { AgentDefinition, SessionSummaryView } from "../types";
import { RightRail, type RightRailController } from "./right-rail";
import {
  ATTENTION_STATUSES,
  agentAttentionItems,
  attentionCounts,
  type AttentionStatus,
} from "./session-attention";
import type { SessionRunStatus } from "./session-status";
import type { WorkspaceGroupInfo } from "./workspaces";

interface OverviewRailProps {
  controller: RightRailController;
  agents: AgentDefinition[];
  agent?: AgentDefinition;
  sessions: Record<string, SessionSummaryView[]>;
  sessionStatus: (agentName: string, sessionId: string | null) => SessionRunStatus | undefined;
  sessionUnread: (agentName: string, sessionId: string | null) => boolean;
  groups: WorkspaceGroupInfo[] | null;
  onOpenFiles: (path: string) => void;
  onOpenGit: (path: string) => void;
}

/**
 * 概览/单 Agent/子 Agent 的右栏。只放主区没有的东西：
 * 单 Agent 给配置上下文（提示词来源、压缩阈值、MCP）、完整工具清单与队列计数；
 * 概览给汇总计数与工作区索引（路径 + Files/Git 入口），不再镜像会话列表。
 */
function promptScopeKey(agent: AgentDefinition): string {
  const scope = agent.systemPrompt;
  return `agents.promptScope${scope.charAt(0).toUpperCase()}${scope.slice(1)}`;
}

const RAIL_DOT: Record<AttentionStatus, string> = {
  running: "ok",
  retrying: "warn",
  failed: "danger",
  suspended: "suspended",
  unread: "accent",
};

export function OverviewRail({
  controller,
  agents,
  agent,
  sessions,
  sessionStatus,
  sessionUnread,
  groups,
  onOpenFiles,
  onOpenGit,
}: OverviewRailProps) {
  const { t } = useI18n();
  const label = agent ? t("workspace.railAgentTitle") : t("workspace.railTitle");
  const subtitle = agent
    ? agent.workspace || t("workspace.defaultDirectory")
    : t("workspace.railSubtitle");
  const attention = agent
    ? agentAttentionItems(
        sessions[agent.name] ?? [],
        (sessionId) => sessionStatus(agent.name, sessionId),
        (sessionId) => sessionUnread(agent.name, sessionId),
      )
    : [];
  const attentionByStatus = attentionCounts(attention);
  const statusLabel = (status: AttentionStatus) =>
    status === "running" ? t("common.running")
      : status === "retrying" ? t("app.sessionStatus.retrying")
        : status === "suspended" ? t("app.sessionStatus.suspended")
          : status === "failed" ? t("workspace.attentionFailed")
            : t("workspace.attentionUnread");

  return (
    <RightRail id="overview-rail" controller={controller} label={label} subtitle={subtitle}>
      {agent ? (
        <>
          <section className="right-rail-section">
            <h3>{t("workspace.railConfigSection")}</h3>
            <div className="right-rail-kv">
              <span>{t("agents.promptScope")}</span>
              <span>{t(promptScopeKey(agent))}</span>
            </div>
            <div className="right-rail-kv">
              <span>{t("agents.compactThreshold")}</span>
              <span>{agent.compactThresholdPercent}%</span>
            </div>
            {agent.compactTargetPercent != null && (
              <div className="right-rail-kv">
                <span>{t("agents.compactTarget")}</span>
                <span>{agent.compactTargetPercent}%</span>
              </div>
            )}
            <div className="right-rail-kv">
              <span>{t("agents.mcpServers")}</span>
              <span>{agent.mcpServers.length}</span>
            </div>
          </section>
          <section className="right-rail-section">
            <h3>{t("agents.tools")}</h3>
            <div className="rail-tags">
              {agent.permissions.tools.map((tool) => (
                <span className="tag" key={tool}>{tool}</span>
              ))}
            </div>
          </section>
          <section className="right-rail-section">
            <h3>{t("workspace.railQueue")}</h3>
            {attention.length ? (
              <div className="right-rail-list">
                {ATTENTION_STATUSES.map((status) => {
                  const count = attentionByStatus[status];
                  if (!count) return null;
                  return (
                    <div className="right-rail-item attention-rail-item" key={status}>
                      <span className={`status-dot ${RAIL_DOT[status]}`} aria-hidden="true" />
                      <span className="truncate right-rail-item-main">{statusLabel(status)}</span>
                      <small>{count}</small>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="caption">{t("workspace.railQueueEmpty")}</p>
            )}
          </section>
        </>
      ) : (
        <>
          <section className="right-rail-section">
            <h3>{t("workspace.railWorkspaceSection")}</h3>
            <div className="right-rail-kv">
              <span>{t("workspace.railAgentsLabel")}</span>
              <span>
                {t(
                  agents.length === 1
                    ? "workspace.groupAgentCountOne"
                    : "workspace.groupAgentCount",
                  { count: agents.length },
                )}
              </span>
            </div>
          </section>
          {groups !== null && groups.length > 0 && (
            <section className="right-rail-section">
              <h3>{t("workspace.railGroupsLabel")}</h3>
              <div className="right-rail-list">
                {groups.map((group) => (
                  <div
                    className="right-rail-item"
                    key={group.path || "(ungrouped)"}
                    style={{ cursor: "default" }}
                  >
                    <span className="rail-item-stack">
                      <span className="truncate">{group.name}</span>
                      <span className="caption mono truncate" title={group.path || undefined}>
                        {group.path || t("workspace.groupUngrouped")}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="icon-btn compact"
                      title={t("workspace.groupOpenFiles")}
                      aria-label={t("workspace.groupOpenFiles")}
                      onClick={() => onOpenFiles(group.path)}
                    >
                      <IconFile />
                    </button>
                    <button
                      type="button"
                      className="icon-btn compact"
                      title={t("workspace.groupOpenGit")}
                      aria-label={t("workspace.groupOpenGit")}
                      onClick={() => onOpenGit(group.path)}
                    >
                      <IconGit />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </RightRail>
  );
}
