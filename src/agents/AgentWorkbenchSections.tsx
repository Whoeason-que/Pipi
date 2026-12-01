// Agent 工作台的两块表单：模型/上下文（basic）与目录/导入（files）。
import { ModelPicker } from "../ModelPicker";
import { ReasoningSelect } from "../ReasoningSelect";
import { ChoiceSelect } from "../Select";
import { Switch } from "../components/Switch";
import { useI18n } from "../i18n";
import type { CatalogModel } from "../catalog";
import type { PromptScope, ProviderConfig, ReasoningEffort, SandboxMode } from "../types";
import AgentFileEditor from "./AgentFileEditor";
import { PromptScopeChoices, SandboxChoices, ToolChoices } from "./PermissionChoices";

export function BasicSettingsSection({
  agentName,
  providers,
  providerId,
  modelId,
  reasoningEffort,
  providerInfo,
  saving,
  description,
  subagent,
  workspace,
  promptScope,
  compactThreshold,
  compactTarget,
  onProviderChange,
  onModelChange,
  onReasoningChange,
  onDescriptionChange,
  onSubagentChange,
  onWorkspaceChange,
  onPromptScopeChange,
  onCompactThresholdChange,
  onCompactTargetChange,
}: {
  agentName: string;
  providers: ProviderConfig[];
  providerId: string;
  modelId: string;
  reasoningEffort: ReasoningEffort | null;
  providerInfo: { api: string; baseUrl: string } | null;
  saving: boolean;
  description: string;
  subagent: boolean;
  workspace: string;
  promptScope: PromptScope;
  compactThreshold: number;
  compactTarget: string;
  onProviderChange: (providerId: string) => void;
  onModelChange: (modelId: string, model?: CatalogModel) => void;
  onReasoningChange: (effort: ReasoningEffort | null) => void;
  onDescriptionChange: (value: string) => void;
  onSubagentChange: (value: boolean) => void;
  onWorkspaceChange: (value: string) => void;
  onPromptScopeChange: (value: PromptScope) => void;
  onCompactThresholdChange: (value: number) => void;
  onCompactTargetChange: (value: string) => void;
}) {
  const { t } = useI18n();
  return (

    <section className="settings-section">
      <h3 className="group-label">{t("agents.sectionModel")}</h3>
      <div className="settings-field">
        <label htmlFor="agent-provider-select">
          {t("agents.modelProvider")}
        </label>
        <ChoiceSelect
          id="agent-provider-select"
          value={providerId}
          choices={providers.map((provider) => ({
            value: provider.id,
            label: provider.name,
          }))}
          placeholder={t("agents.noProvider")}
          isClearable
          menuInPortal
          onChange={onProviderChange}
        />
      </div>
      <div className="settings-field">
        <label htmlFor="agent-default-model">
          {t("workspace.defaultModel")}
        </label>
        <ModelPicker
          id="agent-default-model"
          providers={providers}
          providerId={providerId}
          modelId={modelId}
          disabled={saving}
          placeholder={t("agents.modelIdPlaceholder")}
          onModelChange={onModelChange}
        />
        {providerInfo && (
          <span className="hint mono">
            {providerInfo.api} · {providerInfo.baseUrl}
          </span>
        )}
      </div>
      <div className="settings-field">
        <ReasoningSelect
          id="agent-reasoning-effort"
          value={reasoningEffort}
          onChange={onReasoningChange}
          disabled={saving || !providerId || !modelId.trim()}
        />
      </div>
      <h3 className="group-label">{t("agents.sectionAgent")}</h3>
      <div className="settings-field">
        <label htmlFor="agent-description">
          {t("agents.description")}
        </label>
        <textarea
          id="agent-description"
          className="text-input meta-editor"
          value={description}
          onChange={(event) => onDescriptionChange(event.target.value)}
          placeholder={t("agents.descriptionPlaceholder")}
          rows={3}
        />
      </div>
      <div className="settings-field">
        <span className="field-label">{t("agents.group")}</span>
        <div className="settings-switch-row">
          <Switch
            checked={subagent}
            onCheckedChange={onSubagentChange}
            disabled={saving}
            ariaLabel={t("agents.group")}
            label={subagent ? t("agents.groupSubagent") : t("agents.groupAgent")}
          />
        </div>
        <span className="hint">{t("agents.groupHint")}</span>
      </div>
      <div className="settings-field">
        <label htmlFor="agent-workspace">
          {t("workspace.directory")}
        </label>
        <input
          id="agent-workspace"
          className="text-input mono"
          value={workspace}
          onChange={(event) => onWorkspaceChange(event.target.value)}
          placeholder={t("agents.workspacePlaceholder", {
            name: agentName,
          })}
        />
      </div>
      <h3 className="group-label">{t("agents.sectionContext")}</h3>
      <div className="settings-field">
        <span className="field-label">{t("agents.promptScope")}</span>
        <PromptScopeChoices
          value={promptScope}
          onChange={onPromptScopeChange}
          name="agent-prompt-scope"
        />
        <span className="hint">{t("agents.promptScopeHint")}</span>
      </div>
      <div className="settings-field compact-threshold-field">
        <label htmlFor="agent-compact-threshold">
          {t("agents.compactThreshold")}
        </label>
        <div className="inline-value">
          <input
            id="agent-compact-threshold"
            className="text-input mono"
            type="number"
            min={1}
            max={100}
            value={compactThreshold}
            onChange={(event) =>
              onCompactThresholdChange(Number(event.target.value))
            }
          />
          <span>%</span>
        </div>
        <span className="hint">
          {t("agents.compactThresholdHint")}
        </span>
      </div>
      <div className="settings-field compact-threshold-field">
        <label htmlFor="agent-compact-target">
          {t("agents.compactTarget")}
        </label>
        <div className="inline-value">
          <input
            id="agent-compact-target"
            className="text-input mono"
            type="number"
            min={1}
            max={99}
            step={1}
            value={compactTarget}
            onChange={(event) => onCompactTargetChange(event.target.value)}
            placeholder={t("agents.defaultPlaceholder")}
          />
          <span>%</span>
        </div>
        <span className="hint">{t("agents.compactTargetHint")}</span>
      </div>
    </section>
  );
}

export function FilesSettingsSection({
  agentName,
  importing,
  importReport,
  running,
  ready,
  mcpCount,
  onImport,
  onOpenMcp,
  onError,
  onSaved,
}: {
  agentName: string;
  importing: boolean;
  importReport: string | null;
  running: boolean;
  ready: boolean;
  mcpCount: number;
  onImport: () => void | Promise<void>;
  onOpenMcp: () => void;
  onError: (message: string) => void;
  onSaved: () => Promise<void>;
}) {
  const { t } = useI18n();
  return (

    <section className="settings-section settings-files">
      <div className="settings-summary-row">
        <span className="field-label">
          {t("agents.agentDirectory")}
        </span>
        <span className="mono">~/.pipi/agents/{agentName}/</span>
      </div>
      <div className="settings-summary-row">
        <span className="field-label">{t("agents.legacySessions")}</span>
        <div className="settings-tags">
          <button
            type="button"
            className="btn"
            disabled={importing || running}
            onClick={() => void onImport()}
          >
            {importing
              ? t("agents.importing")
              : t("agents.importToGit")}
          </button>
          {importReport && (
            <span className="dim">{importReport}</span>
          )}
        </div>
      </div>
      <div className="hint">{t("agents.legacyImportHint")}</div>
      <div className="settings-summary-row">
        <span className="field-label">{t("agents.mcpServers")}</span>
        <div className="settings-tags">
          <span className="dim">
            {mcpCount
              ? t("agents.mcpCount", { count: mcpCount })
              : t("agents.notConfigured")}
          </span>
          <button type="button" className="btn" onClick={onOpenMcp}>
            {t("agents.openMcpPage")}
          </button>
        </div>
      </div>
      <div className="hint">{t("agents.mcpHint")}</div>
      <AgentFileEditor
        agentName={agentName}
        onError={onError}
        disabled={!ready || running}
        onSaved={onSaved}
      />
    </section>
  );
}

export function PermissionsSection({
  tools,
  sandbox,
  onToggleTool,
  onSandboxChange,
}: {
  tools: string[];
  sandbox: SandboxMode;
  onToggleTool: (tool: string) => void;
  onSandboxChange: (mode: SandboxMode) => void;
}) {
  const { t } = useI18n();
  return (
    <section className="settings-section">
      <div className="settings-field">
        <span className="field-label">{t("agents.availableTools")}</span>
        <ToolChoices
          value={tools}
          className="tool-row settings-choice-grid"
          onToggle={onToggleTool}
        />
        {tools.length === 0 && (
          <span className="field-error">
            {t("agents.atLeastOneTool")}
          </span>
        )}
      </div>
      <div className="settings-field">
        <span className="field-label">
          {t("agents.sandboxPermissions")}
        </span>
        <SandboxChoices
          value={sandbox}
          onChange={onSandboxChange}
          name="agent-sandbox"
          className="tool-row vertical-choices"
        />
        <span className="hint">{t("agents.sandboxHint")}</span>
        {tools.includes("browser") && <span className="hint">{t("agents.browserSandboxHint")}</span>}
      </div>
    </section>
  );
}
