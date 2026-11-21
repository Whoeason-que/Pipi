// MCP 管理页：选中服务器后的编辑表单 + 右栏状态。配置写在 Agent 的
// agent.json（`save_agent` 整份写入），测试连接使用未保存的草稿。

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useRegisterRightPanel, useRightRail } from "../app/right-rail";
import { formatRuntimeError } from "../chat-runtime";
import ConfirmModal from "../components/ConfirmModal";
import { ScreenHeader } from "../components/ScreenHeader";
import { useI18n } from "../i18n";
import { IconServer } from "../icons";
import { invoke } from "../platform";
import type {
  AgentDefinition,
  McpProbeResultView,
  McpServer,
  McpServerStatusView,
} from "../types";
import AddMcpServerModal, { ProbeOutcome } from "./AddMcpServerModal";
import { McpRail } from "./McpRail";
import { McpServerFields } from "./McpServerFields";
import {
  draftFromServer,
  draftToServer,
  sameServer,
  validateDraft,
  type McpServerDraft,
} from "./model";
import type { McpSelection } from "./McpSidebar";

export function McpView({
  agents,
  selected,
  statuses,
  loadError,
  onSelect,
  onRefresh,
  onError,
  addFor,
  onAddFor,
}: {
  agents: AgentDefinition[];
  selected: McpSelection | null;
  statuses: Record<string, McpServerStatusView[]>;
  loadError: string | null;
  onSelect: (selection: McpSelection | null) => void;
  onRefresh: () => Promise<void>;
  onError: (message: string) => void;
  addFor: { initial?: string } | null;
  onAddFor: (value: { initial?: string } | null) => void;
}) {
  const { t } = useI18n();
  const rail = useRightRail("mcp");
  useRegisterRightPanel("mcp", rail, t("mcp.toggleDetails"));

  const agent = agents.find((candidate) => candidate.name === selected?.agentName) ?? null;
  const server =
    agent?.mcpServers.find((candidate) => candidate.name === selected?.serverName) ?? null;
  const status =
    (agent && statuses[agent.name]?.find((row) => row.name === server?.name)) ?? null;
  const serverFingerprint = server ? JSON.stringify(server) : "";

  const [draft, setDraft] = useState<McpServerDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<McpProbeResultView | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);

  // 选中项或已保存配置变化时重置草稿；状态刷新不打断正在编辑的内容。
  useEffect(() => {
    setDraft(
      server && agent
        ? draftFromServer(server, agent.permissions.sandbox)
        : null,
    );
    setTestResult(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.agentName, selected?.serverName, serverFingerprint]);

  useEffect(() => {
    rail.setOpen(Boolean(selected));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.agentName, selected?.serverName]);

  // 无选中时按全部 Agent 统计：否则左侧明明列着服务器，中栏却仍显示
  // 「还没有配置 MCP 服务器」。
  const hasServers = agent
    ? agent.mcpServers.length > 0
    : agents.some((candidate) => candidate.mcpServers.length > 0);
  const problem = draft ? validateDraft(draft) : null;
  const problemText = problem ? t(`mcp.validation.${problem}`) : null;
  const nextServer = draft ? draftToServer(draft) : null;
  const dirty = Boolean(nextServer && server && !sameServer(nextServer, server));
  const duplicate = Boolean(
    nextServer
    && agent
    && agent.mcpServers.some(
      (candidate) => candidate.name === nextServer.name && candidate.name !== server?.name,
    ),
  );

  const runTest = async (candidate?: McpServer) => {
    if (!agent) return;
    const target = candidate ?? nextServer;
    if (!target) return;
    setTesting(true);
    setTestResult(null);
    try {
      const result = await invoke("test_mcp_server", {
        agentName: agent.name,
        server: target,
      });
      setTestResult(result);
    } catch (errorValue) {
      onError(formatRuntimeError(errorValue));
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (!agent || !server || !nextServer || problem) return;
    setSaving(true);
    try {
      await invoke("save_agent", {
        def: {
          ...agent,
          mcpServers: agent.mcpServers.map((candidate) =>
            candidate.name === server.name ? nextServer : candidate,
          ),
        },
      });
      setTestResult(null);
      // 先刷新 Agent 列表再改选中项：否则清理 effect 会拿旧列表把重命名后的
      // 选中项当成「已不存在」清掉。
      await onRefresh();
      onSelect({ agentName: agent.name, serverName: nextServer.name });
    } catch (errorValue) {
      onError(formatRuntimeError(errorValue));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!agent || !server) return;
    setSaving(true);
    try {
      await invoke("save_agent", {
        def: {
          ...agent,
          mcpServers: agent.mcpServers.filter(
            (candidate) => candidate.name !== server.name,
          ),
        },
      });
      setRemoveOpen(false);
      onSelect(null);
      await onRefresh();
    } catch (errorValue) {
      onError(formatRuntimeError(errorValue));
    } finally {
      setSaving(false);
    }
  };

  const subtitle = useMemo(
    () => (agent ? `~/.pipi/agents/${agent.name}/agent.json` : t("mcp.subtitle")),
    [agent, t],
  );

  return (
    <div
      className="screen mcp-screen"
      style={{ "--right-rail-width": `${rail.width}px` } as CSSProperties}
    >
      <div className="content-pane mcp-main">
        <ScreenHeader
          icon={<IconServer />}
          title={t("mcp.title")}
          subtitle={<span className="mono">{subtitle}</span>}
          actions={
            <button
              type="button"
              className="btn primary"
              onClick={() => onAddFor({ initial: agent?.name })}
            >
              {t("mcp.add")}
            </button>
          }
        />
        <div className="page-scroll mcp-body">
          {loadError && <div className="notice banner" role="alert">{loadError}</div>}
          {!selected || !agent || !server || !draft ? (
            <div className="empty-state">
              <span className="icon-tile"><IconServer /></span>
              <strong>
                {hasServers ? t("mcp.noSelectionTitle") : t("mcp.emptyTitle")}
              </strong>
              <p>
                {hasServers
                  ? t("mcp.noSelectionDescription")
                  : t("mcp.emptyDescription")}
              </p>
              {!hasServers && (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => onAddFor({ initial: agent?.name })}
                >
                  {t("mcp.add")}
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="mcp-detail-head">
                <div className="mcp-detail-title">
                  <span className="mcp-detail-name">{server.name}</span>
                  <span className="caption">{agent.name}</span>
                </div>
                <span className="caption mcp-status-line">
                  <span className={`status-dot ${status?.connected ? "ok" : "muted"}`} />
                  {status?.connected ? t("mcp.connected") : t("mcp.notRunYet")}
                </span>
              </div>
              <p className="page-intro">{t("mcp.formIntro")}</p>

              <McpServerFields
                draft={draft}
                onChange={setDraft}
                agentSandbox={agent.permissions.sandbox}
                disabled={saving}
              />

              {(problemText || (duplicate && nextServer)) && (
                <span className="field-error">
                  {problemText ?? t("mcp.validation.duplicate", { name: nextServer?.name ?? "" })}
                </span>
              )}

              <div className="mcp-form-actions">
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => void runTest()}
                  disabled={testing || saving || Boolean(problem)}
                >
                  {testing ? t("mcp.testing") : t("mcp.test")}
                </button>
                <span className="spacer" />
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => setDraft(draftFromServer(server, agent.permissions.sandbox))}
                  disabled={!dirty || saving}
                >
                  {t("mcp.reset")}
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => void save()}
                  disabled={!dirty || saving || Boolean(problem) || duplicate}
                >
                  {saving ? t("mcp.saving") : t("common.save")}
                </button>
              </div>

              {testResult && <ProbeOutcome result={testResult} />}
              <p className="hint">{t("mcp.saveNote")}</p>
            </>
          )}
        </div>
      </div>

      <McpRail
        controller={rail}
        agent={agent}
        server={server}
        status={status}
        testing={testing}
        canTest={!problem && Boolean(nextServer)}
        onTest={() => void runTest()}
        onRemove={() => setRemoveOpen(true)}
      />

      {addFor && (
        <AddMcpServerModal
          agents={agents}
          initialAgent={addFor.initial}
          onClose={() => onAddFor(null)}
          onSaved={async (agentName, serverName) => {
            await onRefresh();
            onSelect({ agentName, serverName });
          }}
          onError={onError}
        />
      )}

      {removeOpen && agent && server && (
        <ConfirmModal
          title={t("mcp.removeTitle")}
          message={t("mcp.removeConfirm", { name: server.name, agent: agent.name })}
          confirmLabel={t("mcp.remove")}
          onConfirm={() => void remove()}
          onCancel={() => setRemoveOpen(false)}
        />
      )}
    </div>
  );
}
