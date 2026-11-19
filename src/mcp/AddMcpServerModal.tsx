// 新增 MCP 服务器：选择 Agent + 与编辑页共用的字段，保存即写入该 Agent 的
// agent.json。测试连接使用草稿（未保存的配置），不落连接缓存。

import { useState } from "react";
import { Dialog } from "radix-ui";
import { formatRuntimeError } from "../chat-runtime";
import { useDialogReturnFocus } from "../components/use-dialog-focus";
import { useI18n } from "../i18n";
import { IconClose } from "../icons";
import { invoke } from "../platform";
import { ChoiceSelect } from "../Select";
import type { AgentDefinition, McpProbeResultView } from "../types";
import { McpServerFields } from "./McpServerFields";
import {
  draftToServer,
  emptyServerDraft,
  validateDraft,
  type McpServerDraft,
} from "./model";

export default function AddMcpServerModal({
  agents,
  initialAgent,
  onClose,
  onSaved,
  onError,
}: {
  agents: AgentDefinition[];
  initialAgent?: string;
  onClose: () => void;
  onSaved: (agentName: string, serverName: string) => Promise<void>;
  onError: (message: string) => void;
}) {
  const { t } = useI18n();
  const [agentName, setAgentName] = useState(
    initialAgent ?? agents.find((agent) => !agent.subagent)?.name ?? agents[0]?.name ?? "",
  );
  const agent = agents.find((candidate) => candidate.name === agentName) ?? null;
  const [draft, setDraft] = useState<McpServerDraft>(() =>
    emptyServerDraft(agent?.permissions.sandbox ?? "workspace-write"),
  );
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<McpProbeResultView | null>(null);
  const returnFocus = useDialogReturnFocus();

  const problem = validateDraft(draft);
  const problemText = problem ? t(`mcp.validation.${problem}`) : null;

  const switchAgent = (next: string) => {
    setAgentName(next);
    setTestResult(null);
    const nextAgent = agents.find((candidate) => candidate.name === next);
    setDraft(emptyServerDraft(nextAgent?.permissions.sandbox ?? "workspace-write"));
  };

  const runTest = async () => {
    if (!agent || problem) return;
    setTesting(true);
    setTestResult(null);
    try {
      const result = await invoke("test_mcp_server", {
        agentName: agent.name,
        server: draftToServer(draft),
      });
      setTestResult(result);
    } catch (errorValue) {
      onError(formatRuntimeError(errorValue));
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (!agent || problem) return;
    const server = draftToServer(draft);
    if (agent.mcpServers.some((candidate) => candidate.name === server.name)) {
      onError(t("mcp.validation.duplicate", { name: server.name }));
      return;
    }
    setSaving(true);
    try {
      await invoke("save_agent", {
        def: { ...agent, mcpServers: [...agent.mcpServers, server] },
      });
      await onSaved(agent.name, server.name);
      onClose();
    } catch (errorValue) {
      onError(formatRuntimeError(errorValue));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        {/* Content 嵌在 Overlay 内：`.modal-backdrop` 是既有的 flex 居中层，
            Radix 默认把两者渲染成兄弟，那样 `.modal` 会失去居中。 */}
        <Dialog.Overlay className="modal-backdrop">
          <Dialog.Content
            className="modal mcp-add-modal"
            aria-modal="true"
            aria-describedby={undefined}
            onInteractOutside={(event) => {
              // 下拉菜单挂在 body 上（menuInPortal），点击选项不是「点弹窗外」。
              const target = event.target;
              if (target instanceof Element && target.closest(".pipi-select__menu")) {
                event.preventDefault();
              }
            }}
            onCloseAutoFocus={returnFocus}
          >
            <div className="modal-header">
              <Dialog.Title id="mcp-add-title">{t("mcp.addTitle")}</Dialog.Title>
              <button
                type="button"
                className="icon-btn close-btn"
                onClick={onClose}
                title={t("common.close")}
              >
                <IconClose />
              </button>
            </div>
            <div className="modal-section">
              <div className="settings-field">
                <label className="field-label" htmlFor="mcp-add-agent">
                  {t("mcp.fields.agent")}
                </label>
                <ChoiceSelect
                  id="mcp-add-agent"
                  value={agentName}
                  choices={agents.map((candidate) => ({
                    value: candidate.name,
                    label: candidate.subagent
                      ? `${candidate.name} (${t("nav.subagents")})`
                      : candidate.name,
                  }))}
                  onChange={switchAgent}
                  searchable
                  menuInPortal
                />
                <span className="hint">{t("mcp.fields.agentHint")}</span>
              </div>
              <McpServerFields
                draft={draft}
                onChange={setDraft}
                agentSandbox={agent?.permissions.sandbox ?? "workspace-write"}
                disabled={saving}
              />
              {problemText && <span className="field-error">{problemText}</span>}
              {testResult && <ProbeOutcome result={testResult} />}
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="btn ghost"
                onClick={() => void runTest()}
                disabled={testing || saving || Boolean(problem) || !agent}
              >
                {testing ? t("mcp.testing") : t("mcp.test")}
              </button>
              <span className="spacer" />
              <button type="button" className="btn ghost" onClick={onClose} disabled={saving}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => void save()}
                disabled={saving || Boolean(problem) || !agent}
              >
                {saving ? t("mcp.saving") : t("mcp.addAction")}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ProbeOutcome({ result }: { result: McpProbeResultView }) {
  const { t } = useI18n();
  return (
    <div className={`mcp-probe ${result.ok ? "ok" : "fail"}`} role="status">
      <div className="mcp-probe-head">
        <span>{result.ok ? t("mcp.testOk") : t("mcp.testFailed")}</span>
        <span className="dim">{t("mcp.testElapsed", { ms: result.elapsedMs })}</span>
      </div>
      {result.ok ? (
        <ul className="mcp-probe-tools">
          {result.tools.map((tool) => (
            <li className="mono" key={tool}>{tool}</li>
          ))}
        </ul>
      ) : (
        <pre className="mcp-probe-error">{result.error ?? t("mcp.testNoError")}</pre>
      )}
    </div>
  );
}
