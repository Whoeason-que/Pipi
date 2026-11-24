// 运行记录展示：运行状态图标与单次运行的步骤明细。
import { useI18n } from "../i18n";
import { IconAlertTriangle, IconArrowUpRight, IconCheck, IconClock, IconClose } from "../icons";
import { formatDateTime, formatDuration } from "./format";
import type { AutomationRun, AutomationRunStatus, AutomationStepStatus } from "./types";

export function StatusIcon({ status }: { status: AutomationStepStatus | AutomationRunStatus }) {
  switch (status) {
    case "running":
      return <span className="automation-spinner" aria-hidden="true" />;
    case "succeeded":
      return <IconCheck />;
    case "failed":
      return <IconAlertTriangle size={12} />;
    case "cancelled":
      return <IconClose />;
    case "skipped":
      return <span aria-hidden="true">–</span>;
    case "pending":
      return <IconClock size={12} />;
  }
}

export function RunDetail({
  run,
  onOpenSession,
}: {
  run: AutomationRun;
  onOpenSession?: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="automation-run-detail">
      <header className="automation-run-detail-head">
        <StatusIcon status={run.status} />
        <strong>{run.id}</strong>
        <span className="spacer" />
        <span className="automation-caption">
          {formatDateTime(run.startedAtMs)}
          {run.durationMs !== undefined ? ` · ${formatDuration(run.durationMs)}` : ""}
        </span>
      </header>
      {onOpenSession && (
        <div className="automation-run-links">
          <button type="button" className="btn ghost small" onClick={onOpenSession}>
            {t("automation.openSession")} <IconArrowUpRight />
          </button>
        </div>
      )}
      {run.error && <p className="automation-run-error">{run.error}</p>}
      <ol className="automation-run-steps">
        {run.steps.map(step => (
          <li key={step.id} className={`automation-run-step status-${step.status}`}>
            <StatusIcon status={step.status} />
            <div className="automation-run-step-copy">
              <div className="automation-run-step-head">
                <strong>{step.name || step.id}</strong>
                <span className="automation-caption">
                  {step.type === "agent" ? t("automation.agentStep") : t("automation.shellStep")}
                  {step.durationMs !== undefined ? ` · ${formatDuration(step.durationMs)}` : ""}
                </span>
              </div>
              {step.status === "running" && step.progress && (
                <p className="automation-step-progress">{step.progress}</p>
              )}
              {step.error && <p className="automation-run-error">{step.error}</p>}
              {step.output && <pre className="automation-output">{step.output}</pre>}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
