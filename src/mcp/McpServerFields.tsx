//! MCP 服务器表单字段：名称、命令、参数、环境、沙箱与超时。
//! 新增弹层与编辑页共用同一份字段，避免两套校验与布局漂移。

import { useId } from "react";
import { SandboxChoices } from "../agents/PermissionChoices";
import { useI18n } from "../i18n";
import { IconPlus, IconClose } from "../icons";
import type { SandboxMode } from "../types";
import type { EnvRow, McpServerDraft } from "./model";

export function McpServerFields({
  draft,
  onChange,
  agentSandbox,
  disabled = false,
}: {
  draft: McpServerDraft;
  onChange: (draft: McpServerDraft) => void;
  agentSandbox: SandboxMode;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const update = <K extends keyof McpServerDraft>(
    key: K,
    value: McpServerDraft[K],
  ) => onChange({ ...draft, [key]: value });
  const updateEnv = (index: number, patch: Partial<EnvRow>) => {
    update(
      "envRows",
      draft.envRows.map((row, rowIndex) =>
        rowIndex === index ? { ...row, ...patch } : row,
      ),
    );
  };

  return (
    <fieldset className="mcp-fields settings-section" disabled={disabled}>
      <div className="settings-field">
        <label className="field-label" htmlFor={`${id}-name`}>
          {t("mcp.fields.name")}
        </label>
        <input
          id={`${id}-name`}
          className="mono"
          value={draft.name}
          onChange={(event) => update("name", event.target.value)}
          placeholder={t("mcp.fields.namePlaceholder")}
          spellCheck={false}
          autoComplete="off"
        />
        <span className="hint">{t("mcp.fields.nameHint")}</span>
      </div>

      <div className="settings-field">
        <label className="field-label" htmlFor={`${id}-command`}>
          {t("mcp.fields.command")}
        </label>
        <input
          id={`${id}-command`}
          className="mono"
          value={draft.command}
          onChange={(event) => update("command", event.target.value)}
          placeholder={t("mcp.fields.commandPlaceholder")}
          spellCheck={false}
          autoComplete="off"
        />
        <span className="hint">{t("mcp.fields.commandHint")}</span>
      </div>

      <div className="settings-field">
        <label className="field-label" htmlFor={`${id}-args`}>
          {t("mcp.fields.args")}
        </label>
        <textarea
          id={`${id}-args`}
          className="mono mcp-args"
          rows={3}
          value={draft.argsText}
          onChange={(event) => update("argsText", event.target.value)}
          placeholder={t("mcp.fields.argsPlaceholder")}
          spellCheck={false}
        />
        <span className="hint">{t("mcp.fields.argsHint")}</span>
      </div>

      <div className="settings-field">
        <span className="field-label">{t("mcp.fields.env")}</span>
        {draft.envRows.length > 0 && (
          <div className="mcp-env-rows">
            {draft.envRows.map((row, index) => (
              <div className="mcp-env-row" key={index}>
                <input
                  className="mono"
                  value={row.key}
                  onChange={(event) => updateEnv(index, { key: event.target.value })}
                  placeholder={t("mcp.fields.envKeyPlaceholder")}
                  aria-label={t("mcp.fields.envKey")}
                  spellCheck={false}
                  autoComplete="off"
                />
                <input
                  className="mono"
                  value={row.value}
                  onChange={(event) => updateEnv(index, { value: event.target.value })}
                  placeholder={t("mcp.fields.envValuePlaceholder")}
                  aria-label={t("mcp.fields.envValue")}
                  spellCheck={false}
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="icon-btn"
                  title={t("mcp.fields.removeEnv")}
                  aria-label={t("mcp.fields.removeEnv")}
                  onClick={() =>
                    update(
                      "envRows",
                      draft.envRows.filter((_, rowIndex) => rowIndex !== index),
                    )
                  }
                >
                  <IconClose />
                </button>
              </div>
            ))}
          </div>
        )}
        <button
          type="button"
          className="btn ghost mcp-env-add"
          onClick={() => update("envRows", [...draft.envRows, { key: "", value: "" }])}
        >
          <IconPlus />
          {t("mcp.fields.addEnv")}
        </button>
        <span className="hint">{t("mcp.fields.envHint")}</span>
      </div>

      <div className="settings-field">
        <span className="field-label">{t("mcp.fields.sandbox")}</span>
        <label className="tool-check">
          <input
            type="checkbox"
            checked={!draft.sandboxOverride}
            onChange={(event) =>
              update("sandboxOverride", !event.target.checked)
            }
          />
          <span>
            {t("mcp.fields.followAgentSandbox", {
              sandbox: t(`workspace.sandbox.${agentSandbox}`),
            })}
          </span>
        </label>
        {draft.sandboxOverride && (
          <SandboxChoices
            value={draft.sandbox}
            onChange={(mode) => update("sandbox", mode)}
            name={`${id}-sandbox`}
            className="tool-row vertical-choices"
          />
        )}
        <span className="hint">
          {t("mcp.fields.sandboxHint", {
            sandbox: t(`workspace.sandbox.${agentSandbox}`),
          })}
        </span>
      </div>

      <div className="settings-field">
        <span className="field-label">{t("mcp.fields.timeouts")}</span>
        <div className="mcp-timeout-row">
          <label htmlFor={`${id}-timeout`}>{t("mcp.fields.timeout")}</label>
          <input
            id={`${id}-timeout`}
            className="mono"
            inputMode="numeric"
            value={draft.timeoutSeconds}
            onChange={(event) => update("timeoutSeconds", event.target.value)}
            placeholder="60"
          />
          <span className="hint">{t("mcp.fields.seconds")}</span>
        </div>
        <div className="mcp-timeout-row">
          <label htmlFor={`${id}-startup`}>{t("mcp.fields.startupTimeout")}</label>
          <input
            id={`${id}-startup`}
            className="mono"
            inputMode="numeric"
            value={draft.startupTimeoutSeconds}
            onChange={(event) =>
              update("startupTimeoutSeconds", event.target.value)
            }
            placeholder="20"
          />
          <span className="hint">{t("mcp.fields.seconds")}</span>
        </div>
        <span className="hint">{t("mcp.fields.timeoutHint")}</span>
      </div>

      <div className="settings-field">
        <label className="tool-check">
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(event) => update("enabled", event.target.checked)}
          />
          <span>{t("mcp.fields.enabled")}</span>
        </label>
        <label className="tool-check">
          <input
            type="checkbox"
            checked={draft.parallelCalls}
            onChange={(event) => update("parallelCalls", event.target.checked)}
          />
          <span>{t("mcp.fields.parallelCalls")}</span>
        </label>
        <span className="hint">{t("mcp.fields.enabledHint")}</span>
      </div>
    </fieldset>
  );
}
