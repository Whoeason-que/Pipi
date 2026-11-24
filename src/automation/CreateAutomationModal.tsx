import { useMemo, useState } from "react";
import { Dialog } from "radix-ui";
import { formatRuntimeError } from "../chat-runtime";
import { useDialogReturnFocus } from "../components/use-dialog-focus";
import { useI18n } from "../i18n";
import { IconClose } from "../icons";
import type { AgentDefinition } from "../types";
import type { AutomationDefinition, AutomationStep, AutomationTrigger } from "./types";

type StarterTemplate = "blank" | "shell-agent" | "daily-captain";

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function slugify(value: string): string {
  const ascii = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return ascii && ID_RE.test(ascii) ? ascii : "";
}

function defaultId(existing: Set<string>, agentName: string, base: string): string {
  const prefix = base || `automation-${Date.now().toString(36)}`;
  if (!existing.has(`${agentName}/${prefix}`)) return prefix;
  let suffix = 2;
  while (existing.has(`${agentName}/${prefix}-${suffix}`)) suffix += 1;
  return `${prefix}-${suffix}`.slice(0, 64);
}

function buildTemplate(
  template: StarterTemplate,
  defaultPrompt: string,
  agentStepLabel: string,
  shellStepLabel: string,
): { trigger: AutomationTrigger; steps: AutomationStep[] } {
  switch (template) {
    case "shell-agent":
      return {
        trigger: { kind: "manual" },
        steps: [
          {
            id: "collect",
            type: "shell",
            name: shellStepLabel,
            command: "git status --short",
            timeoutSeconds: 120,
            continueOnError: false,
          },
          {
            id: "analyze",
            type: "agent",
            name: agentStepLabel,
            prompt: "Review the output from the previous step and summarize actionable next steps:\n\n{{steps.collect.output}}",
            timeoutSeconds: 600,
            continueOnError: false,
          },
        ],
      };
    case "daily-captain":
      return {
        trigger: { kind: "schedule", preset: "daily", time: "05:00" },
        steps: [
          {
            id: "backup",
            type: "shell",
            name: "Backup snapshot",
            command: "mkdir -p archive/rollback && echo \"snapshot ready at {{run.startedAt}}\"",
            timeoutSeconds: 300,
            continueOnError: false,
          },
          {
            id: "captain",
            type: "agent",
            name: "Captain build",
            prompt: "You are the Captain for {{workspace}}.\nBackup result:\n{{steps.backup.output}}\n\nPlan the work, delegate cleanly to subagents (at most 3), verify outputs, and summarize what changed and how to roll back.",
            timeoutSeconds: 3600,
            continueOnError: false,
            maxSubagents: 3,
          },
        ],
      };
    case "blank":
    default:
      return {
        trigger: { kind: "manual" },
        steps: [
          {
            id: "step-1",
            type: "agent",
            name: agentStepLabel,
            prompt: defaultPrompt,
            timeoutSeconds: 600,
            continueOnError: false,
          },
        ],
      };
  }
}

export function CreateAutomationModal({
  agents,
  existingKeys,
  defaultAgent,
  onCreate,
  onCancel,
}: {
  agents: AgentDefinition[];
  existingKeys: Set<string>;
  defaultAgent?: string;
  onCreate: (agentName: string, definition: AutomationDefinition) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const returnFocus = useDialogReturnFocus();
  const candidates = useMemo(() => {
    const primary = agents.filter(agent => !agent.subagent);
    return primary.length > 0 ? primary : agents;
  }, [agents]);
  const [agentName, setAgentName] = useState(
    () => (defaultAgent && candidates.some(a => a.name === defaultAgent) ? defaultAgent : candidates[0]?.name ?? ""),
  );
  const [name, setName] = useState("");
  const [customId, setCustomId] = useState("");
  const [idEdited, setIdEdited] = useState(false);
  const [template, setTemplate] = useState<StarterTemplate>("blank");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fallbackId = useMemo(
    () => defaultId(existingKeys, agentName, slugify(name)),
    [existingKeys, agentName, name],
  );
  const resolvedId = idEdited ? customId.trim() : fallbackId;
  const idValid = ID_RE.test(resolvedId);
  const idTaken = existingKeys.has(`${agentName}/${resolvedId}`);

  const templates: Array<{ id: StarterTemplate; title: string; desc: string }> = [
    { id: "blank", title: t("automation.templateBlank"), desc: t("automation.templateBlankDesc") },
    { id: "shell-agent", title: t("automation.templateShellAgent"), desc: t("automation.templateShellAgentDesc") },
    { id: "daily-captain", title: t("automation.templateDailyCaptain"), desc: t("automation.templateDailyCaptainDesc") },
  ];

  const closeBlocked = (event: Event) => {
    if (busy) event.preventDefault();
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!agentName || !idValid || idTaken) return;
    setBusy(true);
    setError(null);
    try {
      const { trigger, steps } = buildTemplate(
        template,
        t("automation.defaultPrompt"),
        t("automation.agentStep"),
        t("automation.shellStep"),
      );
      const definition: AutomationDefinition = {
        version: 1,
        id: resolvedId,
        name: name.trim() || t("automation.untitled"),
        enabled: true,
        trigger,
        steps,
        notifyOn: "failure",
      };
      await onCreate(agentName, definition);
      onCancel();
    } catch (cause) {
      setError(formatRuntimeError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !busy) onCancel(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-backdrop" />
        <Dialog.Content
          className="modal automation-create-modal"
          aria-modal="true"
          aria-busy={busy}
          onEscapeKeyDown={closeBlocked}
          onPointerDownOutside={closeBlocked}
          onInteractOutside={closeBlocked}
          onCloseAutoFocus={returnFocus}
        >
          <div className="modal-header">
            <Dialog.Title>{t("automation.createTitle")}</Dialog.Title>
            <button type="button" className="icon-btn close-btn" onClick={onCancel} title={t("common.cancel")} disabled={busy}>
              <IconClose />
            </button>
          </div>
          <form onSubmit={event => void handleSubmit(event)}>
            <div className="modal-section automation-create-form">
              <label className="field">
                <span>{t("automation.agent")}</span>
                <select
                  className="text-input"
                  value={agentName}
                  onChange={event => setAgentName(event.target.value)}
                  disabled={busy}
                >
                  {candidates.map(agent => (
                    <option key={agent.name} value={agent.name}>
                      {agent.name}{agent.workspace ? ` — ${agent.workspace}` : ""}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>{t("automation.name")}</span>
                <input
                  value={name}
                  placeholder={t("automation.untitled")}
                  autoFocus
                  disabled={busy}
                  onChange={event => setName(event.target.value)}
                />
              </label>

              <label className="field automation-field">
                <span>ID</span>
                <input
                  className="mono"
                  value={resolvedId}
                  disabled={busy}
                  onChange={event => {
                    setIdEdited(true);
                    setCustomId(event.target.value);
                  }}
                />
                <small className="hint">
                  {!idValid
                    ? t("automation.stepIdInvalid")
                    : idTaken
                      ? t("automation.stepIdDuplicate")
                      : t("automation.idHint")}
                </small>
              </label>

              <div className="field">
                <span>{t("automation.template")}</span>
                <div className="automation-template-grid" role="radiogroup" aria-label={t("automation.template")}>
                  {templates.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      role="radio"
                      aria-checked={template === item.id}
                      className={`automation-template-card${template === item.id ? " active" : ""}`}
                      disabled={busy}
                      onClick={() => setTemplate(item.id)}
                    >
                      <strong>{item.title}</strong>
                      <span>{item.desc}</span>
                    </button>
                  ))}
                </div>
              </div>

              {error && <p className="automation-run-error" role="alert">{error}</p>}
            </div>

            <div className="modal-actions">
              <button type="button" className="btn ghost" onClick={onCancel} disabled={busy}>
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                className="btn primary"
                disabled={busy || !agentName || !idValid || idTaken}
              >
                {busy ? t("automation.creating") : t("automation.createSubmit")}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
