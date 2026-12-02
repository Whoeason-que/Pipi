import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { invoke, onHostReconnect } from "../platform";
import type { AgentDefinition } from "../types";
import type { WorkspaceChanges, WorkspaceDiff, WorkspaceFile, WorkspaceFileOperation, WorkspaceGitOperation, WorkspaceListing } from "./types";
import { emptyWorkspaceView, readWorkspaceTab, WorkspaceViewStore, type WorkspaceMode } from "./workspace-view";
import { FileResourceCache } from "./resource-cache";

const resources = new FileResourceCache();

/** 返回值带请求身份：切工作区、文件或目录的第一帧也不能露出上一份内容。 */
export function useFileResource<T>(identity: string | null, revision: number, load: () => Promise<T>) {
  const [state, setState] = useState<{ identity: string | null; revision: number; value: T | null; error: string; loading: boolean; refreshing: boolean }>({ identity: null, revision: -1, value: null, error: "", loading: false, refreshing: false });
  const previous = identity === null ? null : resources.get<T>(identity) ?? (state.identity === identity ? state.value : null);
  useEffect(() => {
    if (identity === null) return;
    let disposed = false;
    setState({ identity, revision, value: previous, error: "", loading: previous === null, refreshing: true });
    void load().then(value => {
      if (disposed) return;
      resources.set(identity, value);
      setState({ identity, revision, value, error: "", loading: false, refreshing: false });
    }).catch(error => {
      if (!disposed) setState({ identity, revision, value: previous, error: String(error), loading: false, refreshing: false });
    });
    return () => { disposed = true; };
    // identity 包含调用参数和工作区身份；load 是本次渲染的同一读取操作。
  }, [identity, revision]);
  if (identity === null) return { value: null, loading: false, refreshing: false, error: "" };
  return state.identity === identity && state.revision === revision ? state : { value: previous, loading: previous === null, refreshing: true, error: "" };
}

const noSubscribe = () => () => {};
const emptySnapshot = () => emptyWorkspaceView;

export type WorkspaceFileTarget = Pick<AgentDefinition, "name" | "workspace">;

export function useWorkspaceFiles(target: WorkspaceFileTarget | null, mode: WorkspaceMode, active: boolean, running: boolean) {
  const stores = useRef(new Map<string, WorkspaceViewStore>());
  const getStore = useCallback((workspace: WorkspaceFileTarget, workspaceMode: WorkspaceMode) => {
    const candidate = new WorkspaceViewStore(workspace, workspaceMode);
    const existing = stores.current.get(candidate.key);
    if (existing) return existing;
    stores.current.set(candidate.key, candidate);
    return candidate;
  }, []);
  const store = useMemo(() => target ? getStore(target, mode) : null, [target?.name, target?.workspace, mode, getStore]);
  const view = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getSnapshot ?? emptySnapshot);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => {
    const snapshots = stores.current;
    const protectDrafts = (event: BeforeUnloadEvent) => {
      if (![...snapshots.values()].some(item => item.getSnapshot().drafts.size)) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", protectDrafts);
    return () => window.removeEventListener("beforeunload", protectDrafts);
  }, []);
  useEffect(() => {
    if (!active) return;
    window.addEventListener("focus", refresh);
    const reconnect = onHostReconnect(refresh);
    return () => { window.removeEventListener("focus", refresh); reconnect(); };
  }, [active, refresh]);
  useEffect(() => { if (active && !running) refresh(); }, [active, running, refresh]);
  const key = active && target && store ? store.key : null;
  const lookupTarget = target?.workspace || target?.name || "";
  const selected = view.selected ? readWorkspaceTab(view.selected) : null;
  const rootListing = useFileResource<WorkspaceListing>(key && mode === "files" ? JSON.stringify(["listing", key, ""]) : null, revision,
    () => invoke("list_workspace_files", { agentName: lookupTarget, path: "" }));
  const changes = useFileResource<WorkspaceChanges>(key ? JSON.stringify(["changes", lookupTarget]) : null, revision,
    () => invoke("workspace_changes", { agentName: lookupTarget }));
  const preview = useFileResource<WorkspaceFile | WorkspaceDiff>(key && selected ? JSON.stringify(["preview", key, view.selected]) : null, revision, () => {
    const path = selected!.path;
    // commit tab 与 mode 无关：files 侧栏（如右栏 explorer）也可能选中它。
    if (selected?.mode === "commit") return invoke("workspace_git_commit_diff", {
      agentName: lookupTarget, repository: selected.repository, commit: selected.commit, path,
    });
    if (mode === "files") return invoke("preview_workspace_file", { agentName: lookupTarget, path });
    return invoke("workspace_diff", { agentName: lookupTarget, path, mode: selected!.mode });
  });
  const fileAction = async (path: string, operation: WorkspaceFileOperation) => {
    const saved = await invoke("workspace_file_action", { agentName: lookupTarget, path, operation });
    if (saved && key) resources.set(JSON.stringify(["preview", key, path]), saved);
    refresh();
    return saved;
  };
  const gitAction = async (repository: string, operation: WorkspaceGitOperation) => {
    await invoke("workspace_git_action", { agentName: lookupTarget, repository, operation });
    refresh();
  };
  return { target, lookupTarget, mode, active, store, getStore, view, selected, revision, refresh, rootListing, changes, preview, fileAction, gitAction };
}

export type WorkspaceFilesState = ReturnType<typeof useWorkspaceFiles>;
