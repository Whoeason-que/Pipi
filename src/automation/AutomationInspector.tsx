import { useRef, type ReactNode } from "react";
import { Segmented as SharedSegmented } from "../components/Segmented";
import { useI18n } from "../i18n";
import { scheduleSummary } from "./format";
import { IconClose, IconPlus } from "../icons";
import type {
  AutomationDefinition,
  AutomationNotifyOn,
  AutomationStep,
  AutomationStepKind,
  AutomationTrigger,
  SchedulePreset,
} from "./types";

const STEP_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type InspectorTarget = "automation" | "trigger" | { stepId: string } | null;

export function AutomationInspector({
  draft,
  target,
  onChange,
  onRenameStepId,
  onClose,
  onDeleteStep,
  onMoveStep,
  onAddStep,
  onRequestDelete,
}: {
  draft: AutomationDefinition;
  target: InspectorTarget;
  onChange: (next: AutomationDefinition) => void;
  onRenameStepId: (oldId: string, nextId: string) => void;
  onClose: () => void;
  onDeleteStep: (id: string) => void;
  onMoveStep: (id: string, delta: -1 | 1) => void;
  onAddStep: () => void;
  onRequestDelete: () => void;
}) {
  const { t } = useI18n();
  if (!target) return null;

  const step = typeof target === "object"
    ? draft.steps.find(item => item.id === target.stepId) ?? null
    : null;
  const title = target === "automation"
    ? t("automation.automationSettings")
    : target === "trigger"
      ? t("automation.triggerSettings")
      : step?.name ?? t("automation.stepSettings");

  return (
    <div className="automation-inspector" aria-label={title}>
      <header className="automation-inspector-head">
        <div>
          <strong>{title}</strong>
          <small>
            {target === "automation"
              ? draft.id
              : target === "trigger"
                ? scheduleSummary(draft, t)
                : step
                  ? t(step.type === "agent" ? "automation.agentStep" : "automation.shellStep")
                  : ""}
          </small>
        </div>
        <button type="button" className="icon-btn" title={t("automation.closeInspector")} aria-label={t("automation.closeInspector")} onClick={onClose}>
          <IconClose />
        </button>
      </header>
      <div className="automation-inspector-body">
        {target === "automation" && (
          <AutomationSettings draft={draft} onChange={onChange} onRequestDelete={onRequestDelete} />
        )}
        {target === "trigger" && <TriggerSettings draft={draft} onChange={onChange} />}
        {step && (
          <StepSettings
            draft={draft}
            step={step}
            onChange={onChange}
            onRenameId={nextId => onRenameStepId(step.id, nextId)}
            onDelete={() => onDeleteStep(step.id)}
            onMove={delta => onMoveStep(step.id, delta)}
          />
        )}
      </div>
      {target === "automation" && (
        <footer className="automation-inspector-foot">
          <button type="button" className="btn ghost small" onClick={onAddStep}>
            <IconPlus /> {t("automation.addStep")}
          </button>
        </footer>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field automation-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function Segmented<T>(props: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return <SharedSegmented className="automation-seg" itemClassName="automation-seg-item" {...props} />;
}

function AutomationSettings({
  draft,
  onChange,
  onRequestDelete,
}: {
  draft: AutomationDefinition;
  onChange: (next: AutomationDefinition) => void;
  onRequestDelete: () => void;
}) {
  const { t } = useI18n();
  const notifyOptions: Array<{ value: AutomationNotifyOn; label: string }> = [
    { value: "never", label: t("automation.notifyNever") },
    { value: "failure", label: t("automation.notifyFailure") },
    { value: "always", label: t("automation.notifyAlways") },
  ];
  return (
    <>
      <Field label={t("automation.name")}>
        <input
          value={draft.name}
          onChange={event => onChange({ ...draft, name: event.target.value })}
        />
      </Field>
      <Field label="ID">
        <input value={draft.id} readOnly className="mono" />
      </Field>
      <label className="automation-check">
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={event => onChange({ ...draft, enabled: event.target.checked })}
        />
        <span>{t("automation.enabled")}</span>
      </label>
      <div className="automation-field">
        <span className="automation-field-label">{t("automation.notifyOn")}</span>
        <Segmented
          value={draft.notifyOn}
          options={notifyOptions}
          onChange={notifyOn => onChange({ ...draft, notifyOn })}
        />
      </div>
      <button type="button" className="btn danger ghost automation-delete" onClick={onRequestDelete}>
        {t("automation.delete")}
      </button>
    </>
  );
}

function TriggerSettings({
  draft,
  onChange,
}: {
  draft: AutomationDefinition;
  onChange: (next: AutomationDefinition) => void;
}) {
  const { t } = useI18n();
  const trigger = draft.trigger;
  const update = (patch: Partial<AutomationTrigger>) =>
    onChange({ ...draft, trigger: { ...trigger, ...patch } });
  const preset = trigger.preset ?? "daily";
  const weekdays = trigger.weekdays ?? [1, 2, 3, 4, 5];
  const labels = t("automation.weekdayShort").split(",");

  const setPreset = (next: SchedulePreset) => {
    if (next === "interval") {
      update({ kind: "schedule", preset: next, minutes: trigger.minutes ?? 60, time: undefined, weekdays: undefined });
    } else if (next === "daily") {
      update({ kind: "schedule", preset: next, time: trigger.time ?? "09:00", minutes: undefined, weekdays: undefined });
    } else {
      update({ kind: "schedule", preset: next, time: trigger.time ?? "09:00", weekdays, minutes: undefined });
    }
  };

  return (
    <>
      <div className="automation-field">
        <span className="automation-field-label">{t("automation.trigger")}</span>
        <Segmented
          value={trigger.kind}
          options={[
            { value: "manual", label: t("automation.manual") },
            { value: "schedule", label: t("automation.schedule") },
          ]}
          onChange={kind => {
            if (kind === "manual") onChange({ ...draft, trigger: { kind: "manual" } });
            else setPreset(preset);
          }}
        />
      </div>
      {trigger.kind === "schedule" && (
        <>
          <div className="automation-field">
            <span className="automation-field-label">{t("automation.schedule")}</span>
            <Segmented
              value={preset}
              options={[
                { value: "interval", label: t("automation.interval") },
                { value: "daily", label: t("automation.daily") },
                { value: "weekly", label: t("automation.weekly") },
              ]}
              onChange={setPreset}
            />
          </div>
          {preset === "interval" && (
            <Field label={t("automation.minutes")}>
              <input
                type="number"
                min={1}
                max={10080}
                value={trigger.minutes ?? 60}
                onChange={event => update({ minutes: Number(event.target.value) || 1 })}
              />
            </Field>
          )}
          {preset !== "interval" && (
            <Field label={t("automation.time")}>
              <input
                type="time"
                value={trigger.time ?? "09:00"}
                onChange={event => update({ time: event.target.value })}
              />
            </Field>
          )}
          {preset === "weekly" && (
            <div className="automation-field">
              <span className="automation-field-label">{t("automation.weekdays")}</span>
              <div className="automation-weekdays">
                {labels.map((label, index) => {
                  const day = index + 1;
                  const active = weekdays.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      className={`automation-weekday${active ? " active" : ""}`}
                      aria-pressed={active}
                      onClick={() => {
                        const next = new Set(weekdays);
                        if (next.has(day)) {
                          if (next.size === 1) return;
                          next.delete(day);
                        } else {
                          next.add(day);
                        }
                        update({ weekdays: [...next].sort((left, right) => left - right) });
                      }}
                    >
                      {label.trim()}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
      {trigger.kind === "manual" && (
        <p className="hint">{t("automation.notScheduled")}</p>
      )}
    </>
  );
}

function StepSettings({
  draft,
  step,
  onChange,
  onRenameId,
  onDelete,
  onMove,
}: {
  draft: AutomationDefinition;
  step: AutomationStep;
  onChange: (next: AutomationDefinition) => void;
  onRenameId: (nextId: string) => void;
  onDelete: () => void;
  onMove: (delta: -1 | 1) => void;
}) {
  const { t } = useI18n();
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const index = draft.steps.findIndex(item => item.id === step.id);
  const preceding = index > 0 ? draft.steps.slice(0, index) : [];
  const idValid = STEP_ID_RE.test(step.id);
  const idDuplicate = draft.steps.filter(item => item.id === step.id).length > 1;
  const update = (patch: Partial<AutomationStep>) =>
    onChange({
      ...draft,
      steps: draft.steps.map(item => (item.id === step.id ? { ...item, ...patch } : item)),
    });
  const setKind = (kind: AutomationStepKind) => {
    if (kind === step.type) return;
    update(
      kind === "agent"
        ? { type: kind, prompt: step.prompt ?? t("automation.defaultPrompt"), command: undefined }
        : { type: kind, command: step.command ?? "echo hello", prompt: undefined, maxSubagents: undefined },
    );
  };

  const insertVariable = (token: string) => {
    const field = step.type === "agent" ? "prompt" : "command";
    const current = (step.type === "agent" ? step.prompt : step.command) ?? "";
    const element = bodyRef.current;
    const start = element?.selectionStart ?? current.length;
    const end = element?.selectionEnd ?? current.length;
    const next = `${current.slice(0, start)}${token}${current.slice(end)}`;
    update(field === "prompt" ? { prompt: next } : { command: next });
    window.requestAnimationFrame(() => {
      if (!element) return;
      element.focus();
      const cursor = start + token.length;
      element.setSelectionRange(cursor, cursor);
    });
  };

  const variableTokens = [
    "{{prev}}",
    "{{input}}",
    "{{workspace}}",
    "{{run.startedAt}}",
    ...preceding
      .filter(item => STEP_ID_RE.test(item.id))
      .map(item => `{{steps.${item.id}.output}}`),
  ];

  return (
    <>
      <Field label={t("automation.name")}>
        <input value={step.name} onChange={event => update({ name: event.target.value })} />
      </Field>
      <Field label={t("automation.stepId")}>
        <input
          className="mono"
          value={step.id}
          onChange={event => onRenameId(event.target.value)}
        />
      </Field>
      <p className={`hint${!idValid || idDuplicate ? " automation-field-error" : ""}`}>
        {!idValid
          ? t("automation.stepIdInvalid")
          : idDuplicate
            ? t("automation.stepIdDuplicate")
            : t("automation.stepIdHint")}
      </p>
      <div className="automation-field">
        <span className="automation-field-label">{t("automation.type")}</span>
        <Segmented
          value={step.type}
          options={[
            { value: "agent", label: t("automation.agentStep") },
            { value: "shell", label: t("automation.shellStep") },
          ]}
          onChange={setKind}
        />
      </div>
      {step.type === "agent" ? (
        <Field label={t("automation.prompt")}>
          <textarea
            ref={bodyRef}
            value={step.prompt ?? ""}
            onChange={event => update({ prompt: event.target.value })}
          />
        </Field>
      ) : (
        <Field label={t("automation.command")}>
          <textarea
            ref={bodyRef}
            className="mono"
            value={step.command ?? ""}
            onChange={event => update({ command: event.target.value })}
          />
        </Field>
      )}
      <div className="automation-field">
        <span className="automation-field-label">{t("automation.variables")}</span>
        <div className="automation-vars">
          {variableTokens.map(token => (
            <button
              key={token}
              type="button"
              className="automation-var-chip"
              onClick={() => insertVariable(token)}
            >
              {token}
            </button>
          ))}
        </div>
      </div>
      <p className="hint">
        {step.type === "agent" ? t("automation.promptHint") : t("automation.commandHint")}
      </p>
      {step.type === "agent" && (
        <>
          <Field label={t("automation.maxSubagents")}>
            <input
              type="number"
              min={0}
              max={20}
              placeholder={t("automation.maxSubagentsPlaceholder")}
              value={step.maxSubagents ?? ""}
              onChange={event => {
                const raw = event.target.value.trim();
                if (raw === "") {
                  update({ maxSubagents: undefined });
                  return;
                }
                const parsed = Number(raw);
                if (Number.isFinite(parsed)) {
                  update({ maxSubagents: Math.max(0, Math.min(20, Math.trunc(parsed))) });
                }
              }}
            />
          </Field>
          <p className="hint">{t("automation.maxSubagentsHint")}</p>
        </>
      )}
      <Field label={t("automation.timeoutSeconds")}>
        <input
          type="number"
          min={1}
          max={86400}
          value={step.timeoutSeconds}
          onChange={event => update({ timeoutSeconds: Number(event.target.value) || 1 })}
        />
      </Field>
      <label className="automation-check">
        <input
          type="checkbox"
          checked={step.continueOnError}
          onChange={event => update({ continueOnError: event.target.checked })}
        />
        <span>{t("automation.continueOnError")}</span>
      </label>
      <div className="automation-step-actions">
        <button type="button" className="btn ghost small" disabled={index <= 0} onClick={() => onMove(-1)}>
          {t("automation.moveUp")}
        </button>
        <button
          type="button"
          className="btn ghost small"
          disabled={index < 0 || index >= draft.steps.length - 1}
          onClick={() => onMove(1)}
        >
          {t("automation.moveDown")}
        </button>
        <span className="spacer" />
        <button type="button" className="btn danger ghost small" onClick={onDelete}>
          {t("automation.removeStep")}
        </button>
      </div>
    </>
  );
}
