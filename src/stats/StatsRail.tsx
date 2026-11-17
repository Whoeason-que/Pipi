import { formatTokens } from "../chat-runtime";
import AgentAvatar from "../components/AgentAvatar";
import { RightRailEmpty } from "../components/RightRailEmpty";
import { RightRail, type RightRailController } from "../app/right-rail";
import { useI18n } from "../i18n";
import { IconChart } from "../icons";
import type { AgentDefinition, AgentStatsView } from "../types";
import { cacheHitPct, formatCost, formatCount, formatPercent } from "./format";

interface StatsRailProps {
  controller: RightRailController;
  agent: AgentDefinition | null;
  stats: AgentStatsView | null;
  rangeDays: number | null;
  onOpenSession: (agentName: string, sessionId: string) => void;
}

/** Stats 右栏：选中 Agent 的身份、本次报表口径与用量最高的会话。 */
export function StatsRail({
  controller,
  agent,
  stats,
  rangeDays,
  onOpenSession,
}: StatsRailProps) {
  const { locale, t } = useI18n();
  const dateTime = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const hit = stats ? cacheHitPct(stats.totals) : null;
  const top = stats
    ? [...stats.sessions].sort((a, b) => b.tokens - a.tokens).slice(0, 6)
    : [];

  return (
    <RightRail
      id="stats-rail"
      controller={controller}
      label={t("stats.railTitle")}
      subtitle={agent?.name ?? t("stats.selectAgent")}
    >
      {!agent ? (
        <RightRailEmpty
          icon={<IconChart />}
          title={t("stats.selectAgent")}
          description={t("stats.selectAgentHint")}
        />
      ) : (
        <>
          <section className="right-rail-section">
            <div className="right-rail-item active" style={{ cursor: "default" }}>
              <AgentAvatar name={agent.name} subagent={agent.subagent} />
              <span className="truncate right-rail-item-main">{agent.name}</span>
            </div>
            <div className="right-rail-kv">
              <span>{t("workspace.directory")}</span>
              <span className="mono">{agent.workspace || t("workspace.defaultDirectory")}</span>
            </div>
            <div className="right-rail-kv">
              <span>{t("agents.railModelLabel")}</span>
              <span className="mono">{agent.provider?.id || agent.model || t("workspace.noModel")}</span>
            </div>
            <div className="right-rail-kv">
              <span>{t("agents.sandbox")}</span>
              <span>{t(`workspace.sandbox.${agent.permissions.sandbox}`)}</span>
            </div>
          </section>

          <section className="right-rail-section">
            <h3>{t("stats.railReport")}</h3>
            <div className="right-rail-kv">
              <span>{t("stats.railRange")}</span>
              <span>
                {rangeDays == null
                  ? t("stats.railRangeAll")
                  : t("stats.railRangeDays", { count: rangeDays })}
              </span>
            </div>
            {stats && (
              <div className="right-rail-kv">
                <span>{t("stats.railGenerated")}</span>
                <span className="mono">{dateTime.format(stats.generatedAt)}</span>
              </div>
            )}
            {stats?.sessionsTruncated && (
              <p className="right-rail-note">{t("stats.truncated")}</p>
            )}
            {stats && (
              <div className="right-rail-stats">
                <div className="right-rail-stat">
                  <span>{t("stats.calls")}</span>
                  <strong>{formatCount(stats.totals.assistantCalls)}</strong>
                </div>
                <div className="right-rail-stat">
                  <span>{t("stats.tokens")}</span>
                  <strong>{formatTokens(stats.totals.tokens)}</strong>
                </div>
                <div className="right-rail-stat">
                  <span>{t("stats.cacheHit")}</span>
                  <strong>{formatPercent(hit)}</strong>
                </div>
                <div className="right-rail-stat">
                  <span>{t("stats.estimatedCost")}</span>
                  <strong>{formatCost(stats.totals.cost)}</strong>
                </div>
              </div>
            )}
          </section>

          <section className="right-rail-section">
            <h3>{t("stats.railTopSessions")}</h3>
            {top.length ? (
              <div className="right-rail-list">
                {top.map((session) => (
                  <button
                    type="button"
                    className="right-rail-item"
                    key={session.id}
                    onClick={() => onOpenSession(agent.name, session.id)}
                  >
                    <span className="truncate right-rail-item-main">
                      {session.title || t("workspace.untitled")}
                    </span>
                    <small>{formatTokens(session.tokens)}</small>
                  </button>
                ))}
              </div>
            ) : (
              <RightRailEmpty
                icon={<IconChart />}
                title={t("stats.empty")}
                description={t("stats.emptyHint")}
              />
            )}
          </section>
        </>
      )}
    </RightRail>
  );
}
