import { RightRailEmpty } from "../components/RightRailEmpty";
import { useI18n } from "../i18n";
import { IconGear, IconMessage, IconPlus } from "../icons";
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
  onSession: (name: string, id: string) => void;
  onNewSession: (name: string) => void;
  onConfigure: (name: string) => void;
}

type Entry = { agent: AgentDefinition; session: SessionSummaryView };

/** 概览、子 Agent 与单 Agent 共用一条右栏：Agent 视图给事实与会话，其余给工作区汇总。 */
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

export function OverviewRail({
  controller,
  agents,
  agent,
  sessions,
  running,
  groups,
  onSession,
  onNewSession,
  onConfigure,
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
  const active = entries.filter(isRunning);
  const recent = entries.filter((entry) => !isRunning(entry)).slice(0, 8);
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
        <span className="truncate right-rail-item-main">
          {agent ? title : `${entry.agent.name} · ${title}`}
        </span>
        <small>{relativeLabel(entry.session.lastActive, locale)}</small>
      </button>
    );
  };

  return (
    <RightRail id="overview-rail" controller={controller} label={label} subtitle={subtitle}>
      {agent ? (
        <>
          <section className="right-rail-section">
            <h3>{t("workspace.railAgentSection")}</h3>
            {agent.description && <p>{agent.description}</p>}
            <div className="right-rail-kv">
              <span>{t("workspace.directory")}</span>
              <span className="mono">{agent.workspace || t("workspace.defaultDirectory")}</span>
            </div>
            <div className="right-rail-kv">
              <span>{t("workspace.defaultModel")}</span>
              <span className="mono">
                {agent.provider?.id || agent.model || t("workspace.noModel")}
              </span>
            </div>
            <div className="right-rail-kv">
              <span>{t("agents.sandbox")}</span>
              <span>{t(`workspace.sandbox.${agent.permissions.sandbox}`)}</span>
            </div>
            <div className="right-rail-kv">
              <span>{t("workspace.railToolsLabel")}</span>
              <span>
                {t(
                  agent.permissions.tools.length === 1
                    ? "workspace.toolsOne"
                    : "workspace.tools",
                  { count: agent.permissions.tools.length },
                )}
              </span>
            </div>
          </section>
          <section className="right-rail-section">
            <div className="right-rail-actions-row">
              <button type="button" className="btn small" onClick={() => onNewSession(agent.name)}>
                <IconPlus />
                {t("nav.newSession")}
              </button>
              <button type="button" className="btn ghost small" onClick={() => onConfigure(agent.name)}>
                <IconGear />
                {t("workspace.configure")}
              </button>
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
              <span>{active.length}</span>
            </div>
            {groups !== null && (
              <div className="right-rail-kv">
                <span>{t("workspace.railGroupsLabel")}</span>
                <span>{groups.length}</span>
              </div>
            )}
          </section>
          {active.length > 0 && (
            <section className="right-rail-section">
              <h3>{t("workspace.railRunning")}</h3>
              <div className="right-rail-list">{active.map(row)}</div>
            </section>
          )}
          <section className="right-rail-section">
            <h3>{t("workspace.railSessions")}</h3>
            {entries.length ? (
              recent.length ? (
                <div className="right-rail-list">{recent.map(row)}</div>
              ) : (
                <p className="caption">{t("workspace.noOtherActivity")}</p>
              )
            ) : (
              <RightRailEmpty
                icon={<IconMessage />}
                title={t("workspace.railNoSessions")}
                description={t("workspace.railNoSessionsHint")}
              />
            )}
          </section>
        </>
      )}
    </RightRail>
  );
}
