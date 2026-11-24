import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { formatRuntimeError } from "../chat-runtime";
import ActionMenu from "../components/ActionMenu";
import ConfirmModal from "../components/ConfirmModal";
import { ScreenHeader } from "../components/ScreenHeader";
import { Switch } from "../components/Switch";
import { useI18n } from "../i18n";
import {
  IconAgent,
  IconAlertTriangle,
  IconArrowUpRight,
  IconCheck,
  IconClock,
  IconClose,
  IconGear,
  IconPlay,
  IconPlus,
  IconStop,
  IconTerminal,
} from "../icons";
import { invoke } from "../platform";
import { useResizableWidth } from "../resizable";
import { RightRailHead, useRegisterRightPanel } from "../app/right-rail";
import { useAutomations } from "./automation-state";
import { AutomationInspector, type InspectorTarget } from "./AutomationInspector";
import { CreateAutomationModal } from "./CreateAutomationModal";
import {
  formatDateTime,
  formatDuration,
  formatTime,
  nextRunText,
  scheduleSummary,
  stableStringify,
  stepSummary,
} from "./format";
import type {
  AutomationDefinition,
  AutomationRun,
  AutomationRunStatus,
  AutomationStep,
  AutomationStepKind,
  AutomationStepStatus,
} from "./types";

interface Wire {
  d: string;
  active: boolean;
  ghost: boolean;
  arrow: boolean;
  x: number;
  y: number;
}

export default function AutomationView({
  onOpenSession,
}: {
  onOpenSession?: (agentName: string, sessionId: string) => void;
}) {
  const { t } = useI18n();
  const {
    agents,
    views,
    selected,
    selectedKey,
    requestedRunId,
    consumeRequestedRunId,
    createDefinition,
    duplicate,
    save,
    setEnabled,
    remove,
    run,
    stop,
  } = useAutomations();
  const [draftState, setDraft] = useState<AutomationDefinition | null>(null);
  const [baseRevision, setBaseRevision] = useState<string | null>(null);
  const [inspector, setInspector] = useState<InspectorTarget>(null);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [railTab, setRailTab] = useState<"runs" | "settings">("runs");
  const [railOpen, setRailOpen] = useState(
    () => typeof window === "undefined" || window.innerWidth > 860,
  );
  const [busy, setBusy] = useState<"save" | "run" | "stop" | "enable" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [runInput, setRunInput] = useState("");
  const [wires, setWires] = useState<Wire[]>([]);
  const [flowSize, setFlowSize] = useState({ width: 0, height: 0 });
  const canvasRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const lastKeyRef = useRef<string | null>(null);
  const selectedKeyRef = useRef<string | null>(selectedKey);
  const draftRef = useRef<AutomationDefinition | null>(null);
  selectedKeyRef.current = selectedKey;
  // 切换自动化的首帧先用服务端定义，避免闪一下「定义有误」；effect 随后把
  // draftState 校准到同一份定义。
  const draft =
    (lastKeyRef.current === selectedKey ? draftState : null) ??
    selected?.definition ??
    null;
  draftRef.current = draft;
  const railResize = useResizableWidth({
    storageKey: "automation-rail-width",
    initial: 360,
    min: 300,
    max: 560,
    edge: "left",
  });

  // 右栏开关登记到顶栏，和聊天/文件/技能页同一个位置。
  const toggleRail = useCallback(() => setRailOpen(open => !open), []);
  useRegisterRightPanel("automations", { open: railOpen, toggle: toggleRail }, t("automation.rail"));

  const openInspector = (target: Exclude<InspectorTarget, null>) => {
    setInspector(target);
    setRailTab("settings");
    setRailOpen(true);
  };

  const currentRun = useMemo(
    () =>
      runs.find(item => item.id === selectedRunId) ??
      runs[0] ??
      selected?.lastRun ??
      null,
    [runs, selectedRunId, selected?.lastRun],
  );
  const runningStepIndex =
    currentRun?.status === "running"
      ? currentRun.steps.findIndex(step => step.status === "running")
      : -1;
  const dirty =
    !!draft &&
    !!selected?.definition &&
    stableStringify(draft) !== stableStringify(selected.definition);

  // 草稿只在「切换自动化」或「外部 revision 变化且本地不脏」时重置。
  useEffect(() => {
    const definition = selected?.definition ?? null;
    if (!definition) {
      setDraft(null);
      setBaseRevision(null);
      lastKeyRef.current = selectedKey;
      return;
    }
    if (lastKeyRef.current !== selectedKey) {
      lastKeyRef.current = selectedKey;
      setDraft(definition);
      setBaseRevision(selected?.revision ?? null);
      return;
    }
    const current = draftRef.current;
    const localDirty = current && stableStringify(current) !== stableStringify(definition);
    if (!localDirty) {
      setDraft(definition);
      setBaseRevision(selected?.revision ?? null);
    }
  }, [selected?.definition, selected?.revision, selectedKey]);

  const refreshRuns = useCallback(async () => {
    if (!selected) return;
    const key = selectedKeyRef.current;
    try {
      const list = await invoke("automation_runs", {
        agentName: selected.agentName,
        id: selected.id,
        limit: 30,
      });
      if (selectedKeyRef.current !== key) return;
      setRuns(list);
      setSelectedRunId(previous =>
        previous && list.some(item => item.id === previous) ? previous : list[0]?.id ?? null,
      );
    } catch (cause) {
      setActionError(formatRuntimeError(cause));
    }
  }, [selected?.agentName, selected?.id]);

  useEffect(() => {
    setInspector(null);
    setActionError(null);
    setRuns([]);
    setSelectedRunId(null);
    setRailTab("runs");
    if (selected?.running) setRailOpen(true);
    void refreshRuns();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey]);

  useEffect(() => {
    if (!selected?.running) return;
    setRailTab("runs");
    setRailOpen(true);
  }, [selected?.running, selectedKey]);

  // 通知深链带了 runId 时，运行列表就绪后定位到对应运行记录。
  useEffect(() => {
    if (!requestedRunId || runs.length === 0) return;
    if (runs.some(item => item.id === requestedRunId)) {
      setSelectedRunId(requestedRunId);
      setRailTab("runs");
      setRailOpen(true);
    }
    consumeRequestedRunId();
  }, [requestedRunId, runs, consumeRequestedRunId]);

  const liveRun = useMemo(
    () =>
      runs.find(item => item.status === "running") ??
      (selected?.running && selected.lastRun?.status === "running" ? selected.lastRun : null),
    [runs, selected?.running, selected?.lastRun],
  );
  useEffect(() => {
    if (!selected?.running && !liveRun) return;
    const timer = window.setInterval(() => void refreshRuns(), 1_000);
    return () => window.clearInterval(timer);
  }, [selected?.running, liveRun, refreshRuns]);

  const drawWires = useCallback(() => {
    const flow = flowRef.current;
    if (!flow) return;
    const nodes = [...flow.querySelectorAll<HTMLElement>("[data-flow-node]")];
    const width = flow.scrollWidth;
    const height = flow.scrollHeight;
    const next: Wire[] = [];
    for (let index = 0; index < nodes.length - 1; index += 1) {
      const from = nodes[index];
      const to = nodes[index + 1];
      const x1 = from.offsetLeft + from.offsetWidth;
      const y1 = from.offsetTop + from.offsetHeight / 2;
      const x2 = to.offsetLeft;
      const y2 = to.offsetTop + to.offsetHeight / 2;
      const bend = Math.max(18, (x2 - x1) * 0.5);
      next.push({
        d: `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`,
        active: index === runningStepIndex,
        ghost: to.hasAttribute("data-flow-add"),
        arrow: !to.hasAttribute("data-flow-add"),
        x: x2,
        y: y2,
      });
    }
    setWires(next);
    setFlowSize(current =>
      current.width === width && current.height === height ? current : { width, height },
    );
  }, [runningStepIndex]);

  useLayoutEffect(() => {
    drawWires();
  }, [drawWires, draft, selectedKey]);

  useEffect(() => {
    const flow = flowRef.current;
    if (!flow) return;
    const observer = new ResizeObserver(() => drawWires());
    observer.observe(flow);
    window.addEventListener("resize", drawWires);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", drawWires);
    };
  }, [drawWires]);

  const workspace = agents.find(agent => agent.name === selected?.agentName)?.workspace;

  const saveDraft = useCallback(async (): Promise<boolean> => {
    const currentDraft = draftRef.current;
    if (!currentDraft || !selected) return false;
    setBusy("save");
    try {
      const result = await save(selected.agentName, currentDraft, baseRevision);
      setBaseRevision(result.revision);
      setActionError(null);
      return true;
    } catch (cause) {
      setActionError(formatRuntimeError(cause));
      return false;
    } finally {
      setBusy(null);
    }
  }, [baseRevision, save, selected]);

  useEffect(() => {
    if (!dirty) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (busy === null) void saveDraft();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dirty, busy, saveDraft]);

  const handleRun = async () => {
    if (!selected) return;
    if (dirty && !(await saveDraft())) return;
    setBusy("run");
    try {
      const started = await run(selected, runInput.trim() || undefined);
      setRunInput("");
      setRuns(previous => [started, ...previous.filter(item => item.id !== started.id)]);
      setSelectedRunId(started.id);
      setRailTab("runs");
      setRailOpen(true);
      setActionError(null);
      await refreshRuns();
    } catch (cause) {
      setActionError(formatRuntimeError(cause));
    } finally {
      setBusy(null);
    }
  };

  const handleStop = async () => {
    if (!selected) return;
    setBusy("stop");
    try {
      await stop(selected, liveRun?.id);
      await refreshRuns();
      setActionError(null);
    } catch (cause) {
      setActionError(formatRuntimeError(cause));
    } finally {
      setBusy(null);
    }
  };

  const handleToggleEnabled = async () => {
    if (!draft || !selected) return;
    if (dirty) {
      setDraft({ ...draft, enabled: !draft.enabled });
      return;
    }
    setBusy("enable");
    const previous = draft;
    setDraft({ ...draft, enabled: !draft.enabled });
    try {
      await setEnabled(selected, !draft.enabled);
      setActionError(null);
    } catch (cause) {
      setDraft(previous);
      setActionError(formatRuntimeError(cause));
    } finally {
      setBusy(null);
    }
  };

  const changeDraft = (next: AutomationDefinition) => {
    setDraft(next);
    setActionError(null);
  };

  const addStep = (kind: AutomationStepKind = "agent") => {
    if (!draft) return;
    let index = draft.steps.length + 1;
    let id = `step-${index}`;
    while (draft.steps.some(step => step.id === id)) id = `step-${++index}`;
    const step: AutomationStep = {
      id,
      type: kind,
      name: t(kind === "agent" ? "automation.agentStep" : "automation.shellStep"),
      prompt: kind === "agent" ? t("automation.defaultPrompt") : undefined,
      command: kind === "shell" ? "echo hello" : undefined,
      timeoutSeconds: 600,
      continueOnError: false,
    };
    changeDraft({ ...draft, steps: [...draft.steps, step] });
    openInspector({ stepId: id });
  };

  const deleteStep = (id: string) => {
    if (!draft) return;
    changeDraft({ ...draft, steps: draft.steps.filter(step => step.id !== id) });
    setInspector(null);
  };

  const renameStepId = (oldId: string, nextId: string) => {
    if (!draft) return;
    changeDraft({
      ...draft,
      steps: draft.steps.map(step => (step.id === oldId ? { ...step, id: nextId } : step)),
    });
    setInspector({ stepId: nextId });
  };

  const existingKeys = useMemo(
    () => new Set(views.map(view => `${view.agentName}/${view.id}`)),
    [views],
  );

  const moveStep = (id: string, delta: -1 | 1) => {
    if (!draft) return;
    const index = draft.steps.findIndex(step => step.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= draft.steps.length) return;
    const steps = [...draft.steps];
    [steps[index], steps[target]] = [steps[target], steps[index]];
    changeDraft({ ...draft, steps });
  };

  if (!selected) {
    return (
      <div className="automation-workbench">
        <div className="empty-state fill">
          <strong>{t("automation.emptyTitle")}</strong>
          <p>{t("automation.emptyHint")}</p>
          {agents.length > 0 && (
            <button type="button" className="btn primary small" onClick={() => setCreateOpen(true)}>
              <IconPlus /> {t("automation.newAutomation")}
            </button>
          )}
        </div>
        {createOpen && (
          <CreateAutomationModal
            agents={agents}
            existingKeys={existingKeys}
            onCreate={createDefinition}
            onCancel={() => setCreateOpen(false)}
          />
        )}
      </div>
    );
  }

  if (!selected.definition || !draft) {
    return (
      <div className="automation-workbench">
        <div className="empty-state fill">
          <strong>{t("automation.invalidDefinition")}</strong>
          <pre className="automation-invalid">{selected.error ?? selected.id}</pre>
          <button type="button" className="btn danger ghost" onClick={() => setDeleteOpen(true)}>
            {t("automation.delete")}
          </button>
        </div>
        {deleteOpen && (
          <ConfirmModal
            title={t("automation.deleteTitle")}
            message={t("automation.deleteMessage", { name: selected.id })}
            onCancel={() => setDeleteOpen(false)}
            onConfirm={() => remove(selected)}
          />
        )}
      </div>
    );
  }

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
    <div className="automation-workbench">
      <div
        className="automation-stage"
        style={{ "--automation-rail-width": `${railResize.width}px` } as CSSProperties}
      >
      <div className="automation-main">
      <ScreenHeader
        className="automation-toolbar"
        title={
          <span className="automation-title-row">
            <strong>{draft.name || selected.id}</strong>
            {dirty && <span className="badge pill warn">{t("automation.unsaved")}</span>}
            {!draft.enabled && <span className="badge pill">{t("automation.paused")}</span>}
          </span>
        }
        subtitle={<>{selected.agentName}{workspace ? ` · ${workspace}` : ""}</>}
        actions={<div className="automation-actions">
          {dirty && (
            <button
              type="button"
              className="btn ghost small"
              disabled={busy !== null}
              onClick={() => void saveDraft()}
            >
              {busy === "save" ? t("automation.saving") : t("automation.save")}
            </button>
          )}
          <Switch
            checked={draft.enabled}
            onCheckedChange={() => void handleToggleEnabled()}
            disabled={busy !== null}
            ariaLabel={t("automation.enabled")}
            title={draft.enabled ? t("automation.enabled") : t("automation.paused")}
          />
          <button
            type="button"
            className={`icon-btn${railOpen && railTab === "settings" && inspector === "automation" ? " active" : ""}`}
            title={t("automation.automationSettings")}
            aria-label={t("automation.automationSettings")}
            onClick={() => openInspector("automation")}
          >
            <IconGear />
          </button>
          <ActionMenu
            label={t("automation.moreActions")}
            actions={[
              ...(dirty || busy === "save"
                ? [
                    {
                      label: busy === "save" ? t("automation.saving") : t("automation.save"),
                      run: () => void saveDraft(),
                    },
                    {
                      label: t("automation.discardChanges"),
                      run: () => {
                        if (selected.definition) {
                          setDraft(selected.definition);
                          setActionError(null);
                        }
                      },
                    },
                  ]
                : []),
              {
                label: t("automation.duplicate"),
                run: () => {
                  void duplicate(selected).catch(cause => setActionError(formatRuntimeError(cause)));
                },
              },
              {
                label: t("automation.delete"),
                run: () => setDeleteOpen(true),
                danger: true,
              },
            ]}
          />
          {selected.running ? (
            <button type="button" className="btn danger small automation-run-action" disabled={busy !== null} onClick={() => void handleStop()}>
              <IconStop /> {t("automation.stop")}
            </button>
          ) : (
            <button type="button" className="btn primary small automation-run-action" disabled={busy !== null} onClick={() => void handleRun()}>
              <IconPlay /> {t("automation.runNow")}
            </button>
          )}
        </div>}
      />

      {actionError && (
        <div className="notice banner automation-error" role="alert">
          <IconAlertTriangle size={14} />
          <span>{actionError}</span>
          <button type="button" className="icon-btn" onClick={() => setActionError(null)} aria-label={t("common.close")}>
            <IconClose />
          </button>
        </div>
      )}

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
      </div>

      {railOpen && (
        <div
          className="resize-handle automation-rail-resize"
          title={t("automation.resizeRail")}
          aria-label={t("automation.resizeRail")}
          {...railResize.handleProps}
        />
      )}

      {railOpen && (
        <aside className="automation-rail" aria-label={t("automation.rail")}>
          <RightRailHead
            onClose={() => setRailOpen(false)}
            closeLabel={t("automation.collapseRail")}
          >
            <div className="right-rail-head-tabs automation-rail-tabs" role="tablist" aria-label={t("automation.rail")}>
              <button
                type="button"
                role="tab"
                aria-selected={railTab === "runs"}
                className={`panel-tab automation-rail-tab${railTab === "runs" ? " active" : ""}`}
                onClick={() => setRailTab("runs")}
              >
                {t("automation.runs")}
                <span className="section-count">{runs.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={railTab === "settings"}
                className={`panel-tab automation-rail-tab${railTab === "settings" ? " active" : ""}`}
                onClick={() => setRailTab("settings")}
              >
                {t("automation.settingsTab")}
              </button>
            </div>
          </RightRailHead>
          {railTab === "runs" ? (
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
                  onChange={event => setRunInput(event.target.value)}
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
                        onClick={() => setSelectedRunId(item.id)}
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
                          ? () => onOpenSession(selected.agentName, currentRun.sessionId!)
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
              onChange={changeDraft}
              onRenameStepId={renameStepId}
              onClose={() => setInspector(null)}
              onDeleteStep={deleteStep}
              onMoveStep={moveStep}
              onAddStep={() => addStep("agent")}
              onRequestDelete={() => setDeleteOpen(true)}
            />
          ) : (
            <div className="empty-state compact fill">
              <IconGear />
              <p>{t("automation.selectNodeHint")}</p>
              <button type="button" className="btn ghost small" onClick={() => openInspector("automation")}>
                {t("automation.automationSettings")}
              </button>
            </div>
          )}
        </aside>
      )}

      {railOpen && (
        <button
          type="button"
          className="automation-rail-backdrop"
          aria-label={t("automation.collapseRail")}
          onClick={() => setRailOpen(false)}
        />
      )}

      </div>

      {deleteOpen && (
        <ConfirmModal
          title={t("automation.deleteTitle")}
          message={t("automation.deleteMessage", { name: draft.name || draft.id })}
          onCancel={() => setDeleteOpen(false)}
          onConfirm={async () => {
            await remove(selected);
            setDeleteOpen(false);
            setInspector(null);
          }}
        />
      )}
    </div>
  );
}

function StatusIcon({ status }: { status: AutomationStepStatus | AutomationRunStatus }) {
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

function RunDetail({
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
