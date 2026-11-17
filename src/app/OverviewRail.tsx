import { RightRailEmpty } from "../components/RightRailEmpty";
import { useI18n } from "../i18n";
import { IconFile, IconGit, IconMessage } from "../icons";
import { sessionKey } from "../session-key.ts";
import type { AgentDefinition, SessionSummaryView } from "../types";
import { RightRail, type RightRailController } from "./right-rail";
import type { WorkspaceGroupInfo } from "./workspaces";

interface OverviewRailProps {
  controller: RightRailController;
  agents: AgentDefinition[];
  agent?: AgentDefinition;
  sessions: Record<string, SessionSummaryView[]>;
  running: Set<string>;
  groups: WorkspaceGroupInfo[] | null;
  onOpenFiles: (path: string) => void;
  onOpenGit: (path: string) => void;
  onSession: (name: string, id: string) => void;
}

type Entry = { agent: AgentDefinition; session: SessionSummaryView };

/**
 * 概览/单 Agent/子 Agent 的右栏。只放主区没有的东西：
 * 单 Agent 给配置上下文（提示词来源、压缩阈值、MCP）与完整工具清单；
 * 概览给汇总计数与工作区索引（路径 + Files/Git 入口），不再镜像会话列表。
 */
function relativeLabel(millis: number, locale: string): string {
  if (!millis) return "";
  const diff = millis - Date.now();
  const distance = Math.abs(diff);
  const relative = new Intl.RelativeTimeFormat(locale === "zh" ? "zh-CN" : "en", { numeric: "auto" });
  if (distance < 60_000) return relative.format(0, "second");
  if (distance < 3_600_000) return relative.format(Math.trunc(diff / 60_000), "minute");
  if (distance < 86_400_000) return relative.format(Math.trunc(diff / 3_600_000), "hour");
  if (distance < 7 * 86_400_000) return relative.format(Math.trunc(diff / 86_400_000), "day");
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", {
    month: "short",
    day: "numeric",
  }).format(millis);
}

function promptScopeKey(agent: AgentDefinition): string {
  const scope = agent.systemPrompt;
  return `agents.promptScope${scope.charAt(0).toUpperCase()}${scope.slice(1)}`;
}

export function OverviewRail({
  controller,
  agents,
  agent,
  sessions,
  running,
  groups,
  onOpenFiles,
  onOpenGit,
  onSession,
}: OverviewRailProps) {
  const { locale, t } = useI18n();
  const visible = agent ? [agent] : agents;
  const entries: Entry[] = visible
    .flatMap((item) =>
      (sessions[item.name] ?? []).map((session) => ({ agent: item, session })),
    )
    .sort((a, b) => b.session.lastActive - a.session.lastActive);
  const isRunning = (entry: Entry) =>
    running.has(sessionKey(entry.agent.name, entry.session.id));
  const runningCount = entries.filter(isRunning).length;
  const label = agent ? t("workspace.railAgentTitle") : t("workspace.railTitle");
  const subtitle = agent
    ? agent.workspace || t("workspace.defaultDirectory")
    : t("workspace.railSubtitle");

  const row = (entry: Entry) => {
    const title = entry.session.title || t("workspace.untitled");
    return (
      <button
        type="button"
        className="right-rail-item"
        key={sessionKey(entry.agent.name, entry.session.id)}
        onClick={() => onSession(entry.agent.name, entry.session.id)}
      >
        {isRunning(entry) && <span className="status-dot ok halo" />}
        <span className="truncate right-rail-item-main">{title}</span>
        <small>{relativeLabel(entry.session.lastActive, locale)}</small>
      </button>
    );
  };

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
            <h3>{t("workspace.railSessions")}</h3>
            {entries.length ? (
              <div className="right-rail-list">{entries.slice(0, 12).map(row)}</div>
            ) : (
              <RightRailEmpty
                icon={<IconMessage />}
                title={t("workspace.railNoSessions")}
                description={t("workspace.railNoSessionsHint")}
              />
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
            <div className="right-rail-kv">
              <span>{t("workspace.railSessionsLabel")}</span>
              <span>
                {t(
                  entries.length === 1
                    ? "workspace.groupSessionCountOne"
                    : "workspace.groupSessionCount",
                  { count: entries.length },
                )}
              </span>
            </div>
            <div className="right-rail-kv">
              <span>{t("workspace.railRunningLabel")}</span>
              <span>{runningCount}</span>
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
