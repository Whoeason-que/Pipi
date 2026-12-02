import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { formatRuntimeError } from "../chat-runtime";
import ActionMenu from "../components/ActionMenu";
import { EmptyState } from "../components/EmptyState";
import { useConfirm } from "../components/use-confirm";
import { Notice } from "../components/Notice";
import { overlayOpen } from "../components/overlays";
import { ScreenHeader } from "../components/ScreenHeader";
import { Switch } from "../components/Switch";
import { useI18n } from "../i18n";
import {
  IconAlertTriangle,
  IconGear,
  IconPlay,
  IconPlus,
  IconStop,
} from "../icons";
import { invoke } from "../platform";
import { railWidthStyle } from "../resizable";
import { RightRail, useRegisterRightPanel, useRightRail } from "../app/right-rail";
import { useAutomations } from "./automation-state";
import type { InspectorTarget } from "./AutomationInspector";
import { AutomationCanvas, type Wire } from "./AutomationCanvas";
import { AutomationRunsPanel, AutomationSettingsPanel } from "./AutomationRail";
import { CreateAutomationModal } from "./CreateAutomationModal";
import { stableStringify } from "./format";
import type {
  AutomationDefinition,
  AutomationRun,
  AutomationStep,
  AutomationStepKind,
} from "./types";


export default function AutomationView({
  onOpenSession,
}: {
  onOpenSession?: (agentName: string, sessionId: string) => void;
}) {
  const { t } = useI18n();
  const { confirm, confirmElement } = useConfirm();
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
  const rail = useRightRail("automations", true);
  const [busy, setBusy] = useState<"save" | "run" | "stop" | "enable" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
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

  // 右栏开关登记到顶栏，和聊天/文件/技能页同一个位置。
  useRegisterRightPanel("automations", rail, t("automation.rail"));

  const openInspector = (target: Exclude<InspectorTarget, null>) => {
    setInspector(target);
    setRailTab("settings");
    rail.setOpen(true);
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

  const confirmDeleteInvalid = () => {
    if (!selected) return;
    const target = selected;
    confirm({
      title: t("automation.deleteTitle"),
      message: t("automation.deleteMessage", { name: target.id }),
      onConfirm: () => remove(target),
    });
  };

  const confirmDeleteDraft = () => {
    if (!selected || !draft) return;
    const target = selected;
    const name = draft.name || draft.id;
    confirm({
      title: t("automation.deleteTitle"),
      message: t("automation.deleteMessage", { name }),
      onConfirm: async () => {
        await remove(target);
        setInspector(null);
      },
    });
  };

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
    if (selected?.running) rail.setOpen(true);
    void refreshRuns();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey]);

  useEffect(() => {
    if (!selected?.running) return;
    setRailTab("runs");
    rail.setOpen(true);
  }, [selected?.running, selectedKey]);

  // 通知深链带了 runId 时，运行列表就绪后定位到对应运行记录。
  useEffect(() => {
    if (!requestedRunId || runs.length === 0) return;
    if (runs.some(item => item.id === requestedRunId)) {
      setSelectedRunId(requestedRunId);
      setRailTab("runs");
      rail.setOpen(true);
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
        // 浮层有自己的快捷键上下文：新建弹窗打开时不要把后台草稿存掉。
        if (event.defaultPrevented || overlayOpen()) return;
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
      rail.setOpen(true);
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
        <div className="content-pane automation-main">
          <ScreenHeader className="automation-toolbar" title={t("automation.title")} />
          <EmptyState
            fill
            title={t("automation.emptyTitle")}
            hint={t("automation.emptyHint")}
            action={agents.length > 0 ? (
              <button type="button" className="btn primary small" onClick={() => setCreateOpen(true)}>
                <IconPlus /> {t("automation.newAutomation")}
              </button>
            ) : undefined}
          />
        </div>
        {createOpen && (
          <CreateAutomationModal
            agents={agents}
            existingKeys={existingKeys}
            onCreate={createDefinition}
            onCancel={() => setCreateOpen(false)}
          />
        )}
        {confirmElement}
      </div>
    );
  }

  if (!selected.definition || !draft) {
    return (
      <div className="automation-workbench">
        <div className="content-pane automation-main">
          <ScreenHeader className="automation-toolbar" title={t("automation.title")} subtitle={selected.id} />
          <EmptyState
            fill
            title={t("automation.invalidDefinition")}
            hint={<pre className="automation-invalid">{selected.error ?? selected.id}</pre>}
            action={(
              <button type="button" className="btn danger ghost" onClick={confirmDeleteInvalid}>
                {t("automation.delete")}
              </button>
            )}
          />
        </div>
        {confirmElement}
      </div>
    );
  }


  return (
    <div className="automation-workbench">
      <div
        className="automation-stage"
        style={railWidthStyle(rail.width)}
      >
      <div className="content-pane automation-main">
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
            className={`icon-btn${rail.open && railTab === "settings" && inspector === "automation" ? " active" : ""}`}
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
                run: confirmDeleteDraft,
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
        <Notice
          banner
          icon={<IconAlertTriangle size={14} />}
          className="automation-error"
          onDismiss={() => setActionError(null)}
        >
          {actionError}
        </Notice>
      )}

      <AutomationCanvas
        draft={draft}
        selected={selected}
        currentRun={currentRun}
        inspector={inspector}
        wires={wires}
        flowSize={flowSize}
        canvasRef={canvasRef}
        flowRef={flowRef}
        openInspector={openInspector}
        addStep={addStep}
      />
      </div>

      <RightRail
        controller={rail}
        id="automation-rail"
        label={t("automation.rail")}
        activeTab={railTab}
        onTabChange={(id) => setRailTab(id as "runs" | "settings")}
        tabs={[
          {
            id: "runs",
            label: t("automation.runs"),
            badge: runs.length,
            content: (
              <AutomationRunsPanel
                runs={runs}
                runInput={runInput}
                onRunInput={setRunInput}
                currentRun={currentRun}
                onSelectRun={setSelectedRunId}
                onOpenSession={onOpenSession}
                agentName={selected.agentName}
              />
            ),
          },
          {
            id: "settings",
            label: t("automation.settingsTab"),
            content: (
              <AutomationSettingsPanel
                draft={draft}
                inspector={inspector}
                onChangeDraft={changeDraft}
                onRenameStepId={renameStepId}
                onCloseInspector={() => setInspector(null)}
                onDeleteStep={deleteStep}
                onMoveStep={moveStep}
                onAddStep={() => addStep("agent")}
                onRequestDelete={confirmDeleteDraft}
                onOpenAutomationSettings={() => openInspector("automation")}
              />
            ),
          },
        ]}
      />

      </div>

      {confirmElement}
    </div>
  );
}

