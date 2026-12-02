// 状态面板：上下文占用、运行统计、会话与约束、工具调用分布。
import { useMemo } from "react";
import { formatTokens, type ChatEntry } from "../chat-runtime";
import { useI18n } from "../i18n";
import type { AgentDefinition, ModelConfig, SessionStatsView } from "../types";
import { parseToolName } from "./tool-identity";

export function InspectorStatePane({
  visible,
  entries,
  stats,
  agent,
  sessionModel,
  isCustomModel,
  sessionId,
  temporary,
  blockedCount,
  allowCompact,
  canCompact,
  canAgentCompact,
  agentCompactTooLarge,
  compacting,
  onCompact,
  onAgentCompact,
}: {
  visible: boolean;
  entries: ChatEntry[];
  stats: SessionStatsView | null;
  agent: AgentDefinition;
  sessionModel: ModelConfig | null;
  isCustomModel: boolean;
  sessionId: string | null;
  temporary: boolean;
  blockedCount: number;
  allowCompact: boolean;
  canCompact: boolean;
  canAgentCompact: boolean;
  agentCompactTooLarge: boolean;
  compacting: boolean;
  onCompact: () => void;
  onAgentCompact?: () => void;
}) {
  const { t } = useI18n();
  const statePanelVisible = visible;

  const lastTool = useMemo(() => {
    if (!statePanelVisible) return null;
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      if (entries[index].role === "toolResult") return entries[index];
    }
    return null;
  }, [entries, statePanelVisible]);

  // 「当前工具」只在真的有工具在跑时才算数；否则只显示最近一次工具。
  const runningTool = useMemo(() => {
    if (!statePanelVisible) return null;
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry.role === "toolResult" && entry.toolRunning) return entry;
    }
    return null;
  }, [entries, statePanelVisible]);

  const toolSummary = useMemo(() => {
    if (!statePanelVisible) return [];
    const map = new Map<
      string,
      { label: string; count: number; errors: number; running: number }
    >();
    for (const entry of entries) {
      if (entry.role !== "toolResult") continue;
      const name = entry.toolName ?? "tool";
      const item = map.get(name) ?? {
        label: parseToolName(name).display,
        count: 0,
        errors: 0,
        running: 0,
      };
      item.count += 1;
      if (entry.toolRunning) item.running += 1;
      else if (entry.isError || entry.status === "tool-error") item.errors += 1;
      map.set(name, item);
    }
    return [...map.entries()]
      .map(([name, value]) => ({ name, ...value }))
      .sort((left, right) => right.count - left.count);
  }, [entries, statePanelVisible]);

  const maxToolCount = toolSummary.reduce(
    (max, item) => Math.max(max, item.count),
    0,
  );
  const workspace = agent.workspace ?? `~/.pipi/agents/${agent.name}/workspace`;
  const contextPercent = stats?.contextPercent ?? null;
  const contextTrackPct = Math.min(100, Math.max(0, contextPercent ?? 0));
  const contextTone =
    contextPercent == null
      ? ""
      : contextPercent >= 90
        ? "danger"
        : contextPercent >= agent.compactThresholdPercent
          ? "warn"
          : "";
  const sandboxTone = agent.permissions.sandbox === "danger-full-access" ? "danger" : "ok";
  const lastToolEntry = runningTool ?? lastTool;
  const storagePath = temporary
    ? t("inspector.memoryNoPersist")
    : sessionId
      ? `~/.pipi/agents/${agent.name}/sessions.git/`
      : "—";

  return (
      <div className="state-panel">
        <section className="state-card">
          <div className="state-card-head">
            <h4 className="group-label">{t("inspector.context")}</h4>
            <span className={`state-context-percent${contextTone ? ` ${contextTone}` : ""}`}>
              {contextPercent != null ? `${contextPercent}%` : "—"}
            </span>
          </div>
          <div className="state-context-value">
            <strong>{contextPercent != null ? formatTokens(stats?.contextUsed) : "—"}</strong>
            {contextPercent != null && (
              <span>/ {formatTokens(stats?.contextMax)}</span>
            )}
          </div>
          <div className="state-context-track meter" aria-hidden="true">
            <i className={`meter-fill${contextTone ? ` ${contextTone}` : ""}`} style={{ width: `${contextTrackPct}%` }} />
          </div>
          {allowCompact && (
            <div className="state-context-actions">
              <button
                type="button"
                className="compact-now"
                onClick={onCompact}
                disabled={!canCompact}
                title={t("inspector.compactHint")}
              >
                {compacting ? t("inspector.compacting") : t("inspector.compactNow")}
              </button>
              {onAgentCompact && (
                <button
                  type="button"
                  className="compact-now agent-compact"
                  onClick={onAgentCompact}
                  disabled={!canAgentCompact}
                  title={
                    agentCompactTooLarge
                      ? t("inspector.agentCompactTooLarge")
                      : t("inspector.agentCompactHint")
                  }
                >
                  {compacting ? t("inspector.compacting") : t("inspector.agentCompact")}
                </button>
              )}
            </div>
          )}
        </section>

        <section className="state-card">
          <h4 className="group-label">{t("inspector.stats")}</h4>
          {stats?.cacheHitPct != null && (
            <div className="state-cache">
              <div className="state-cache-head">
                <span>{t("inspector.cacheHit")}</span>
                <strong>{stats.cacheHitPct.toFixed(0)}%</strong>
              </div>
              <div className="state-cache-track meter" title={t("inspector.cacheHint")}>
                <i
                  className="meter-fill"
                  style={{ width: `${Math.min(100, Math.max(0, stats.cacheHitPct))}%` }}
                />
              </div>
            </div>
          )}
          {stats && (stats.avgTps != null || stats.avgLatencyS != null) ? (
            <div className="state-stat-grid">
              {stats.avgTps != null && (
                <div className="state-stat">
                  <span className="state-stat-label">{t("inspector.outputSpeed")}</span>
                  <span className="state-stat-value">
                    {stats.avgTps.toFixed(1)}
                    <small>tok/s</small>
                  </span>
                </div>
              )}
              {stats.avgLatencyS != null && (
                <div className="state-stat">
                  <span className="state-stat-label">{t("inspector.avgLatency")}</span>
                  <span className="state-stat-value">
                    {stats.avgLatencyS.toFixed(2)}
                    <small>s</small>
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div className="inline-note state-stat-empty">{t("inspector.notEnoughCalls")}</div>
          )}
          <div className="state-io">
            <span>{t("inspector.inputOutput")}</span>
            <span>
              {formatTokens(stats?.input)} / {formatTokens(stats?.output)}
            </span>
          </div>
        </section>

        <section className="state-card">
          <h4 className="group-label">{t("inspector.runtimeState")}</h4>
          <div className="state-metrics">
            <div className="state-metric">
              <span className="state-metric-label">{t("inspector.messageCount")}</span>
              <span className="state-metric-value">{entries.length}</span>
            </div>
            <div className="state-metric">
              <span className="state-metric-label">{t("inspector.calls")}</span>
              <span className="state-metric-value">{stats?.calls ?? 0}</span>
            </div>
            <div className="state-metric">
              <span className="state-metric-label">{t("inspector.blockedSessions")}</span>
              <span className="state-metric-value">{blockedCount}</span>
            </div>
          </div>
          <div className="state-tool-line">
            <span className="state-tool-label">
              {runningTool ? t("inspector.currentTool") : t("inspector.lastTool")}
            </span>
            <span className="state-tool-value">
              {lastToolEntry ? (
                <>
                  <span className="state-tool-name" title={lastToolEntry.toolName ?? "tool"}>
                    {parseToolName(lastToolEntry.toolName ?? "tool").display}
                  </span>
                  <span
                    className={`state-tool-status ${
                      runningTool ? "running" : lastToolEntry.isError ? "failed" : "done"
                    }`}
                  >
                    {runningTool
                      ? t("common.running")
                      : lastToolEntry.isError
                        ? t("common.failed")
                        : t("chat.statusDone")}
                  </span>
                </>
              ) : (
                <span className="dim">—</span>
              )}
            </span>
          </div>
        </section>

        <section className="state-card">
          <h4 className="group-label">{t("inspector.session")}</h4>
          <div className="state-model-row">
            <span className="state-field-label">{t("inspector.model")}</span>
            <span className={`state-model-value${sessionModel ? "" : " dim"}`}>
              <span className="mono">{sessionModel?.id || t("inspector.notConfigured")}</span>
              {sessionModel && (
                <span className="badge pill">
                  {isCustomModel ? t("inspector.custom") : t("inspector.default")}
                </span>
              )}
            </span>
          </div>
          <div className="state-meta-grid">
            <div className="state-field">
              <span className="state-field-label">{t("inspector.sessionId")}</span>
              <span className="state-field-value mono" title={sessionId ?? undefined}>
                {sessionId ?? t("inspector.newSession")}
              </span>
            </div>
            <div className="state-field">
              <span className="state-field-label">{t("inspector.sessionStorage")}</span>
              <span className="state-field-value mono dim" title={storagePath}>
                {storagePath}
              </span>
            </div>
          </div>
        </section>

        <section className="state-card">
          <h4 className="group-label">{t("inspector.constraints")}</h4>
          <div className="state-sandbox-row">
            <span className="state-field-label">{t("inspector.sandbox")}</span>
            <span className={`tag ${sandboxTone}`}>{agent.permissions.sandbox}</span>
          </div>
          <div className="state-field">
            <span className="state-field-label">{t("inspector.workingDirectory")}</span>
            <span className="state-field-value mono">{workspace}</span>
          </div>
          <div className="state-field state-field-tools">
            <span className="state-field-label">{t("inspector.tools")}</span>
            {agent.permissions.tools.length ? (
              <div className="state-tool-chips">
                {agent.permissions.tools.map((tool) => (
                  <span className="tag" key={tool}>{tool}</span>
                ))}
              </div>
            ) : (
              <span className="state-field-value dim">{t("inspector.none")}</span>
            )}
          </div>
        </section>

        <section className="state-card">
          <h4 className="group-label">{t("inspector.toolCalls")}</h4>
          {toolSummary.length > 0 ? (
            <div className="state-call-list">
              {toolSummary.map((item) => (
                <div className="state-call" key={item.name}>
                  <div className="state-call-top">
                    <span className="state-call-name" title={item.name}>
                      {item.label}
                    </span>
                    <span className={`state-call-count${item.errors > 0 ? " fail" : ""}`}>
                      {item.errors > 0
                        ? t("inspector.toolCountErrors", {
                            count: item.count,
                            errors: item.errors,
                          })
                        : t("inspector.toolCount", { count: item.count })}
                    </span>
                  </div>
                  <div className="state-call-bar meter" aria-hidden="true">
                    <i
                      className="meter-fill"
                      style={{
                        width: `${maxToolCount > 0 ? Math.max(6, (item.count / maxToolCount) * 100) : 0}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="inline-note">{t("inspector.noToolCalls")}</div>
          )}
        </section>
      </div>
  );

}
