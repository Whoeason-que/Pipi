// 自动化右栏：运行列表与明细、节点设置。
import { RightRailHead } from "../app/right-rail";
import { useI18n } from "../i18n";
import { IconClock, IconGear } from "../icons";
import { AutomationInspector, type InspectorTarget } from "./AutomationInspector";
import { RunDetail, StatusIcon } from "./RunDetail";
import { formatDuration, formatTime } from "./format";
import type { AutomationDefinition, AutomationRun, AutomationRunStatus } from "./types";

export function AutomationRail({
  tab,
  onTabChange,
  onClose,
  runs,
  runInput,
  onRunInput,
  currentRun,
  onSelectRun,
  onOpenSession,
  agentName,
  draft,
  inspector,
  onChangeDraft,
  onRenameStepId,
  onCloseInspector,
  onDeleteStep,
  onMoveStep,
  onAddStep,
  onRequestDelete,
  onOpenAutomationSettings,
}: {
  tab: "runs" | "settings";
  onTabChange: (tab: "runs" | "settings") => void;
  onClose: () => void;
  runs: AutomationRun[];
  runInput: string;
  onRunInput: (value: string) => void;
  currentRun?: AutomationRun;
  onSelectRun: (id: string) => void;
  onOpenSession?: (agentName: string, sessionId: string) => void;
  agentName: string;
  draft: AutomationDefinition;
  inspector: InspectorTarget;
  onChangeDraft: (next: AutomationDefinition) => void;
  onRenameStepId: (oldId: string, nextId: string) => void;
  onCloseInspector: () => void;
  onDeleteStep: (id: string) => void;
  onMoveStep: (id: string, delta: -1 | 1) => void;
  onAddStep: () => void;
  onRequestDelete: () => void;
  onOpenAutomationSettings: () => void;
}) {
  const { t } = useI18n();
  const statusLabel = (status: AutomationRunStatus) => {
    switch (status) {
      case "running":
        return t("automation.statusRunning");
      case "succeeded":
        return t("automation.statusSucceeded");
      case "failed":
        return t("automation.statusFailed");
      case "cancelled":
        return t("automation.statusCancelled");
    }
  };

  return (
    <aside className="automation-rail" aria-label={t("automation.rail")}>
      <RightRailHead
        onClose={() => onClose()}
        closeLabel={t("automation.collapseRail")}
      >
        <div className="right-rail-head-tabs automation-rail-tabs" role="tablist" aria-label={t("automation.rail")}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "runs"}
            className={`panel-tab automation-rail-tab${tab === "runs" ? " active" : ""}`}
            onClick={() => onTabChange("runs")}
          >
            {t("automation.runs")}
            <span className="section-count">{runs.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "settings"}
            className={`panel-tab automation-rail-tab${tab === "settings" ? " active" : ""}`}
            onClick={() => onTabChange("settings")}
          >
            {t("automation.settingsTab")}
          </button>
        </div>
      </RightRailHead>
      {tab === "runs" ? (
        <div className="automation-rail-body">
          <div className="automation-rail-run">
            <label className="caption" htmlFor="automation-run-input">
              {t("automation.runInput")}
            </label>
            <input
              id="automation-run-input"
              className="text-input"
              value={runInput}
              placeholder={t("automation.inputPlaceholder")}
              onChange={event => onRunInput(event.target.value)}
            />
          </div>
          {runs.length === 0 ? (
            <div className="empty-state compact fill">
              <IconClock size={18} />
              <p>{t("automation.noRuns")}</p>
            </div>
          ) : (
            <>
              <div className="automation-run-list">
                {runs.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    className={`automation-run-chip${item.id === currentRun?.id ? " selected" : ""}`}
                    onClick={() => onSelectRun(item.id)}
                  >
                    <span className="automation-run-chip-top">
                      <StatusIcon status={item.status} />
                      <strong>{formatTime(item.startedAtMs)}</strong>
                      <span className="tag">{item.trigger === "manual" ? t("automation.triggerManual") : t("automation.triggerSchedule")}</span>
                    </span>
                    <span className="automation-run-chip-meta">
                      {statusLabel(item.status)}
                      {item.durationMs !== undefined ? ` · ${formatDuration(item.durationMs)}` : ""}
                    </span>
                  </button>
                ))}
              </div>
              {currentRun && (
                <RunDetail
                  run={currentRun}
                  onOpenSession={
                    currentRun.sessionId && onOpenSession
                      ? () => onOpenSession(agentName, currentRun.sessionId!)
                      : undefined
                  }
                />
              )}
            </>
          )}
        </div>
      ) : inspector ? (
        <AutomationInspector
          draft={draft}
          target={inspector}
          onChange={onChangeDraft}
          onRenameStepId={onRenameStepId}
          onClose={onCloseInspector}
          onDeleteStep={onDeleteStep}
          onMoveStep={onMoveStep}
          onAddStep={onAddStep}
          onRequestDelete={onRequestDelete}
        />
      ) : (
        <div className="empty-state compact fill">
          <IconGear />
          <p>{t("automation.selectNodeHint")}</p>
          <button type="button" className="btn ghost small" onClick={onOpenAutomationSettings}>
            {t("automation.automationSettings")}
          </button>
        </div>
      )}
    </aside>
  );
}
