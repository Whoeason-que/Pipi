import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import ConfirmModal from "../components/ConfirmModal";
import { EmptyState } from "../components/EmptyState";
import { Notice } from "../components/Notice";
import { ScreenHeader } from "../components/ScreenHeader";
import { useI18n } from "../i18n";
import { IconClose, IconEraser, IconPlus, IconRefresh } from "../icons";
import type { TerminalSnapshot } from "../ipc";
import { invoke, onHostReconnect } from "../platform";
import { readStored, writeStored } from "../storage";
import { publishTerminalTabs } from "./terminal-tabs";
import {
  closeTerminalSession,
  getTerminalSession,
  markTerminalOpened,
  reconcileTerminalSessions,
  subscribeTerminalSessions,
  terminalOpenedBefore,
  terminalSession,
  terminalSessionRevision,
} from "./terminal-sessions";

const MAX_TABS = 8;

function tabStorageKey(workspace: string): string {
  return `pipi-terminal-tab:${workspace}`;
}

function shellName(shell: string): string {
  return shell.split(/[\\/]/).pop() || shell || "shell";
}

/**
 * One workspace's terminals. `variant="page"` is the navigation page,
 * `variant="rail"` is the chat inspector tab; both share the module-level
 * registry, so they show the same shells.
 */
export function TerminalPanel({
  agentName,
  workspace,
  active,
  variant,
}: {
  agentName: string;
  /** Explicit workspace for the navigation page; omitted in the chat rail. */
  workspace?: string | null;
  active: boolean;
  variant: "page" | "rail";
}) {
  const { t } = useI18n();
  const hostRef = useRef<HTMLDivElement>(null);
  const terminalsRef = useRef<TerminalSnapshot[]>([]);
  const [terminals, setTerminals] = useState<TerminalSnapshot[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [closeTarget, setCloseTarget] = useState<{ id: string; title: string } | null>(null);
  const requestRef = useRef(0);
  const openingRef = useRef(false);
  terminalsRef.current = terminals;

  // Re-render tab titles/status when the registry notices a change.
  const sessionRevision = useSyncExternalStore(subscribeTerminalSessions, terminalSessionRevision);

  const create = useCallback(
    async (cols = 120, rows = 32): Promise<TerminalSnapshot | null> => {
      if (openingRef.current) return null;
      openingRef.current = true;
      // Invalidate any list request that started before this open; it would
      // otherwise overwrite the new tab with a pre-open snapshot.
      requestRef.current += 1;
      setBusy(true);
      try {
        const snapshot = await invoke("open_terminal", {
          agentName,
          workspace: workspace ?? null,
          cols,
          rows,
        });
        markTerminalOpened(snapshot.workspace);
        requestRef.current += 1;
        setTerminals((previous) =>
          previous.some((item) => item.terminalId === snapshot.terminalId)
            ? previous
            : [...previous, snapshot],
        );
        setSelected(snapshot.terminalId);
        setError("");
        return snapshot;
      } catch (reason) {
        setError(String(reason));
        return null;
      } finally {
        openingRef.current = false;
        setBusy(false);
      }
    },
    [agentName, workspace],
  );

  const refresh = useCallback(
    async (openIfEmpty: boolean) => {
      const request = ++requestRef.current;
      try {
        const list = await invoke("list_terminals", {
          agentName,
          workspace: workspace ?? null,
        });
        if (request !== requestRef.current) return;
        setTerminals(list);
        const canonical = list[0]?.workspace ?? workspace ?? null;
        if (canonical) {
          reconcileTerminalSessions(
            canonical,
            new Set(list.map((item) => item.terminalId)),
          );
        }
        setSelected((previous) => {
          if (previous && list.some((item) => item.terminalId === previous)) {
            return previous;
          }
          const stored = canonical ? readStored(tabStorageKey(canonical), "") : "";
          if (stored && list.some((item) => item.terminalId === stored)) {
            return stored;
          }
          return list[0]?.terminalId ?? null;
        });
        if (openIfEmpty && list.length === 0) {
          const key =
            canonical ?? (workspace ? `ws:${workspace}` : `agent:${agentName}`);
          // First visit creates one shell; after the user closes every tab the
          // key is already marked, so an empty panel stays empty until "+".
          if (!terminalOpenedBefore(key)) {
            markTerminalOpened(key);
            void create();
          }
        }
      } catch (reason) {
        if (request === requestRef.current) setError(String(reason));
      }
    },
    [agentName, create, workspace],
  );

  useEffect(() => {
    if (!active) return;
    void refresh(true);
    const refreshOnFocus = () => void refresh(false);
    window.addEventListener("focus", refreshOnFocus);
    const dispose = onHostReconnect(refreshOnFocus);
    return () => {
      window.removeEventListener("focus", refreshOnFocus);
      dispose();
    };
  }, [active, refresh]);

  const selectedSnapshot =
    terminals.find((item) => item.terminalId === selected) ?? null;
  const selectedId = selectedSnapshot?.terminalId ?? null;
  const selectedWorkspace = selectedSnapshot?.workspace ?? null;

  useEffect(() => {
    const host = hostRef.current;
    if (!active || !host || !selectedId || !selectedWorkspace) return;
    const snapshot = terminalsRef.current.find(
      (item) => item.terminalId === selectedId,
    );
    if (!snapshot) return;
    const target = { agentName, workspace: selectedWorkspace };
    const session = terminalSession(snapshot, target);
    session.attach(host, target);
    return () => session.detach();
  }, [active, agentName, selectedId, selectedWorkspace]);

  useEffect(() => {
    if (!selected) return;
    const snapshot = terminals.find((item) => item.terminalId === selected);
    if (snapshot) writeStored(tabStorageKey(snapshot.workspace), selected);
  }, [selected, terminals]);

  const closeTab = useCallback(
    async (terminalId: string) => {
      const snapshot = terminals.find((item) => item.terminalId === terminalId);
      if (!snapshot) return;
      requestRef.current += 1;
      const index = terminals.findIndex((item) => item.terminalId === terminalId);
      const next = terminals[index + 1] ?? terminals[index - 1] ?? null;
      setTerminals((previous) =>
        previous.filter((item) => item.terminalId !== terminalId),
      );
      setSelected((previous) =>
        previous === terminalId ? (next?.terminalId ?? null) : previous,
      );
      await closeTerminalSession(terminalId, {
        agentName,
        workspace: snapshot.workspace,
      });
    },
    [agentName, terminals],
  );

  const selectedSession = selectedId ? getTerminalSession(selectedId) : undefined;
  const running =
    selectedSession?.running ?? selectedSnapshot?.running ?? false;
  const exitCode =
    selectedSession?.exitCode ?? selectedSnapshot?.exitCode ?? null;
  const displayError = error || selectedSession?.error || "";

  // 侧栏只需要标签的身份与运行状态；标题跟随 shell 的 title 事件更新。
  const tabViews = useMemo(
    () =>
      terminals.map((snapshot, index) => {
        const session = getTerminalSession(snapshot.terminalId);
        return {
          id: snapshot.terminalId,
          title:
            session?.title?.trim() || `${shellName(snapshot.shell)} ${index + 1}`,
          workspace: snapshot.workspace,
          running: session?.running ?? snapshot.running,
        };
      }),
    [sessionRevision, terminals],
  );

  // 关闭运行中的终端会先经过确认；已退出的标签仍直接关闭。
  const requestClose = useCallback(
    (terminalId: string) => {
      const tab = tabViews.find((item) => item.id === terminalId);
      if (!tab) return;
      if (tab.running) {
        setCloseTarget({ id: terminalId, title: tab.title });
        return;
      }
      void closeTab(terminalId);
    },
    [closeTab, tabViews],
  );

  const canCreate = terminals.length < MAX_TABS && !busy;
  const add = useCallback(() => {
    if (terminals.length >= MAX_TABS) return;
    void create(
      selectedSnapshot?.cols ?? 120,
      selectedSnapshot?.rows ?? 32,
    );
  }, [create, selectedSnapshot?.cols, selectedSnapshot?.rows, terminals.length]);

  // 页面侧栏订阅标签列表；聊天右栏保留自己的横向标签行，不发布。
  useEffect(() => {
    if (variant !== "page") return;
    return () => publishTerminalTabs(null);
  }, [variant]);

  useEffect(() => {
    if (variant !== "page") return;
    publishTerminalTabs({
      tabs: tabViews,
      selected: selectedId,
      busy,
      canCreate,
      select: setSelected,
      close: requestClose,
      create: add,
    });
  }, [add, busy, canCreate, requestClose, selectedId, tabViews, variant]);

  const restart = () => {
    if (!selectedSnapshot) return;
    const cols = selectedSession?.terminal.cols || selectedSnapshot.cols;
    const rows = selectedSession?.terminal.rows || selectedSnapshot.rows;
    void (async () => {
      await closeTab(selectedSnapshot.terminalId);
      await create(cols, rows);
    })();
  };

  const statusLabel = running
    ? t("terminal.running")
    : exitCode !== null
      ? t("terminal.exitedWithCode", { code: exitCode })
      : t("terminal.exited");
  const toolbarActions = (
    <>
      {selectedSession && (
        <button
          type="button"
          className="icon-btn terminal-action"
          aria-label={t("terminal.clear")}
          title={t("terminal.clear")}
          onClick={() => selectedSession.clear()}
        >
          <IconEraser />
        </button>
      )}
      <button
        type="button"
        className="icon-btn terminal-action"
        aria-label={t("terminal.restart")}
        title={t("terminal.restart")}
        onClick={restart}
        disabled={busy}
      >
        <IconRefresh />
      </button>
    </>
  );

  return (
    <div className={`terminal-panel variant-${variant}`}>
      {/* 页面终端的标签在左侧边栏；聊天右栏没有侧栏，保留横向标签行。 */}
      {variant === "rail" && (
        <div
          className="terminal-tabs"
          role="tablist"
          aria-label={t("terminal.title")}
          onKeyDown={event => {
            if ((event.key !== "ArrowLeft" && event.key !== "ArrowRight") || tabViews.length === 0) return;
            if (!(event.target instanceof HTMLElement) || !event.target.closest(".terminal-tab")) return;
            const index = Math.max(0, tabViews.findIndex(tab => tab.id === selectedId));
            const next = tabViews[(index + (event.key === "ArrowLeft" ? -1 : 1) + tabViews.length) % tabViews.length];
            event.preventDefault();
            setSelected(next.id);
            const parent = event.currentTarget;
            requestAnimationFrame(() => parent.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus());
          }}
        >
          {tabViews.map((tab) => (
            <div
              key={tab.id}
              className={`panel-tab terminal-tab${tab.id === selectedId ? " active" : ""}`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab.id === selectedId}
                tabIndex={tab.id === selectedId ? 0 : -1}
                title={tab.workspace}
                onClick={() => setSelected(tab.id)}
              >
                <span
                  className={`status-dot terminal-tab-dot${tab.running ? " ok" : ""}`}
                  aria-hidden="true"
                />
                <span className="terminal-tab-title">{tab.title}</span>
              </button>
              <button
                type="button"
                className="icon-btn compact terminal-tab-close"
                aria-label={t("terminal.close")}
                title={t("terminal.close")}
                onClick={() => requestClose(tab.id)}
              >
                <IconClose />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="terminal-new"
            disabled={!canCreate}
            aria-label={t("terminal.new")}
            title={
              terminals.length >= MAX_TABS
                ? t("terminal.maxTabs")
                : t("terminal.new")
            }
            onClick={add}
          >
            <IconPlus />
          </button>
        </div>
      )}

      {variant === "page" ? (
        <ScreenHeader
          className="terminal-toolbar"
          leading={selectedSnapshot ? (
            <span className={`terminal-status${running ? " running" : ""}`} role="status">
              {statusLabel}
            </span>
          ) : undefined}
          title={
            <span className="mono" title={selectedSnapshot?.workspace}>
              {selectedSnapshot?.workspace ?? t("terminal.title")}
            </span>
          }
          actions={selectedSnapshot ? toolbarActions : undefined}
        />
      ) : selectedSnapshot ? (
        <div className="terminal-toolbar">
          <span className={`terminal-status${running ? " running" : ""}`} role="status">
            {statusLabel}
          </span>
          <span className="terminal-path fade-end" title={selectedSnapshot.workspace}>
            {selectedSnapshot.workspace}
          </span>
          {toolbarActions}
        </div>
      ) : null}

      {selectedSnapshot ? (
        <>
          {displayError && <Notice compact>{displayError}</Notice>}
          <div
            className="terminal-surface"
            ref={hostRef}
            aria-label={t("terminal.title")}
            onMouseDown={() => selectedSession?.terminal.focus()}
          />
        </>
      ) : (
        <EmptyState
          className="terminal-empty"
          title={t("terminal.emptyTitle")}
          hint={t("terminal.emptyHint")}
          action={
            <button
              type="button"
              className="btn"
              onClick={add}
              disabled={busy}
            >
              {t("terminal.new")}
            </button>
          }
        />
      )}

      {closeTarget && (
        <ConfirmModal
          title={t("terminal.close")}
          message={t("terminal.closeRunningMessage", { title: closeTarget.title })}
          confirmLabel={t("terminal.close")}
          busyLabel={t("common.working")}
          onCancel={() => setCloseTarget(null)}
          onConfirm={() => closeTab(closeTarget.id)}
        />
      )}
    </div>
  );
}
