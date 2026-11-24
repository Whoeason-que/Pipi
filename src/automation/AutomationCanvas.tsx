// 自动化画布：触发节点、步骤节点、运行时状态、连线与添加入口。
import type { RefObject } from "react";
import { useI18n } from "../i18n";
import { IconAgent, IconClock, IconTerminal } from "../icons";
import type { InspectorTarget } from "./AutomationInspector";
import { StatusIcon } from "./RunDetail";
import { nextRunText, scheduleSummary, stepSummary } from "./format";
import type {
  AutomationDefinition,
  AutomationRun,
  AutomationStepKind,
  AutomationStepStatus,
  AutomationView as AutomationViewData,
} from "./types";

export interface Wire {
  d: string;
  active: boolean;
  ghost: boolean;
  arrow: boolean;
  x: number;
  y: number;
}

export function AutomationCanvas({
  draft,
  selected,
  currentRun,
  inspector,
  wires,
  flowSize,
  canvasRef,
  flowRef,
  openInspector,
  addStep,
}: {
  draft: AutomationDefinition;
  selected: AutomationViewData;
  currentRun?: AutomationRun;
  inspector: InspectorTarget;
  wires: Wire[];
  flowSize: { width: number; height: number };
  canvasRef: RefObject<HTMLDivElement | null>;
  flowRef: RefObject<HTMLDivElement | null>;
  openInspector: (target: Exclude<InspectorTarget, null>) => void;
  addStep: (kind: AutomationStepKind) => void;
}) {
  const { t } = useI18n();
  const stepStatusLabel = (status: AutomationStepStatus) => {
    switch (status) {
      case "running":
        return t("automation.statusRunning");
      case "succeeded":
        return t("automation.statusSucceeded");
      case "failed":
        return t("automation.statusFailed");
      case "cancelled":
        return t("automation.statusCancelled");
      case "skipped":
        return t("automation.statusSkipped");
      case "pending":
        return t("automation.statusPending");
    }
  };
  const runStatus = (status: AutomationStepStatus) => (
    <span className={`automation-status automation-status-${status}`}>
      <StatusIcon status={status} />
    </span>
  );

  return (
  <div className="automation-canvas" ref={canvasRef}>
    <div className="automation-flow" ref={flowRef}>
      <svg
        className="automation-wires"
        viewBox={`0 0 ${flowSize.width} ${flowSize.height}`}
        aria-hidden="true"
      >
        {wires.map((wire, index) => (
          <g key={index}>
            <path
              className={`automation-wire${wire.active ? " active" : ""}${wire.ghost ? " ghost" : ""}`}
              d={wire.d}
            />
            {wire.arrow && (
              <path
                className={`automation-wire-arrow${wire.active ? " active" : ""}`}
                d={`M ${wire.x - 6} ${wire.y - 4} L ${wire.x} ${wire.y} L ${wire.x - 6} ${wire.y + 4}`}
              />
            )}
          </g>
        ))}
      </svg>

      <button
        type="button"
        data-flow-node
        className={`automation-node automation-trigger${inspector === "trigger" ? " selected" : ""}${selected.running ? " running" : ""}`}
        onClick={() => openInspector("trigger")}
        aria-label={`${t("automation.triggerSettings")}: ${scheduleSummary(draft, t)}`}
      >
        <span className="automation-node-top">
          <span className="automation-node-icon accent"><IconClock size={13} /></span>
          <span className="automation-node-kind">{t("automation.trigger")}</span>
          {selected.running && <span className="automation-pulse" aria-hidden="true" />}
        </span>
        <strong>{scheduleSummary(draft, t)}</strong>
        <span className="automation-node-body">{nextRunText(selected, t)}</span>
        <span className="automation-node-foot">
          <span>{draft.enabled ? t("automation.enabled") : t("automation.paused")}</span>
          <span className="automation-dot-sep" />
          <span>{draft.trigger.kind === "manual" ? t("automation.manual") : t("automation.schedule")}</span>
        </span>
      </button>

      {draft.steps.map((step, index) => {
        const runtime = currentRun?.steps.find(item => item.id === step.id);
        const status = runtime?.status ?? "pending";
        const isRunning = status === "running";
        return (
          <button
            key={step.id}
            type="button"
            data-flow-node
            className={`automation-node automation-step${inspector !== null && typeof inspector === "object" && inspector.stepId === step.id ? " selected" : ""}${isRunning ? " running" : ""}`}
            onClick={() => openInspector({ stepId: step.id })}
            aria-label={`${t("automation.stepSettings")}: ${step.name || step.id}`}
          >
            <span className="automation-node-top">
              <span className={`automation-node-icon${step.type === "agent" ? " accent" : ""}`}>
                {step.type === "agent" ? <IconAgent /> : <IconTerminal />}
              </span>
              <span className="automation-node-kind">
                {step.type === "agent" ? t("automation.agentStep") : t("automation.shellStep")}
              </span>
              {runStatus(status)}
            </span>
            <strong>{step.name || step.id}</strong>
            <span className={`automation-node-body${step.type === "shell" ? " mono" : ""}`}>
              {isRunning && runtime?.progress ? runtime.progress : stepSummary(step)}
            </span>
            <span className="automation-node-foot">
              <span className="mono">#{index + 1}</span>
              <span className="automation-dot-sep" />
              <span>{step.timeoutSeconds}s</span>
              {step.type === "agent" && step.maxSubagents !== undefined && (
                <>
                  <span className="automation-dot-sep" />
                  <span>
                    {step.maxSubagents === 0
                      ? t("automation.noSubagentsBadge")
                      : t("automation.maxSubagentsBadge", { count: step.maxSubagents })}
                  </span>
                </>
              )}
              <span className="spacer" />
              <span>{stepStatusLabel(status)}</span>
            </span>
          </button>
        );
      })}

      <div
        data-flow-node
        data-flow-add
        className="automation-add"
        role="group"
        aria-label={t("automation.addStep")}
      >
        <button
          type="button"
          className="automation-add-option"
          onClick={() => addStep("agent")}
          title={t("automation.agentStep")}
        >
          <IconAgent />
          <small>{t("automation.addAgentStep")}</small>
        </button>
        <button
          type="button"
          className="automation-add-option"
          onClick={() => addStep("shell")}
          title={t("automation.shellStep")}
        >
          <IconTerminal />
          <small>{t("automation.addShellStep")}</small>
        </button>
      </div>
    </div>
  </div>
  );
}
