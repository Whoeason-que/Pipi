import type { AgentDefinition } from "../types";
import { safeSessionStorage } from "../storage.ts";
import type { WorkspaceDiffMode } from "./types.ts";

export type WorkspaceMode = "files" | "git";
export interface FileDraft { content: string; version: string; original: string; }
export interface WorkspaceView {
  tabs: string[];
  selected: string | null;
  previewTab: string | null;
  expanded: string[];
  query: string;
  showHidden: boolean;
  drafts: ReadonlyMap<string, FileDraft>;
}
interface Storage { getItem(key: string): string | null; setItem(key: string, value: string): void }
export const emptyWorkspaceView: WorkspaceView = { tabs: [], selected: null, previewTab: null, expanded: [], query: "", showHidden: false, drafts: new Map() };
const paths = (value: unknown): string[] => Array.isArray(value)
  ? [...new Set(value.filter((path): path is string => typeof path === "string" && path.length > 0 && path.length <= 4096))] : [];

export function gitTab(path: string, mode: WorkspaceDiffMode) {
  return `\0${mode}\0${path}`;
}

export function commitTab(path: string, repository: string, commit: string) {
  return `\0commit\0${path}\0${repository}\0${commit}`;
}

type WorkspaceTab = { path: string; mode: WorkspaceDiffMode }
  | { path: string; mode: "commit"; repository: string; commit: string };

export function readWorkspaceTab(id: string): WorkspaceTab {
  const [, mode, path, repository, commit] = id.split("\0");
  if (path && mode === "commit" && repository !== undefined && commit) return { path, mode, repository, commit };
  if (path && (mode === "staged" || mode === "working" || mode === "untracked")) return { path, mode };
  return { path: path ?? id, mode: "combined" };
}

/** 文件视图属于 Agent 工作区，File/Git 分别保存；会话 id 不参与身份。内容不落浏览器存储。 */
export class WorkspaceViewStore {
  readonly key: string;
  private snapshot = emptyWorkspaceView;
  private listeners = new Set<() => void>();
  private scrolls: Record<string, number> = {};
  private scrollWrite: ReturnType<typeof setTimeout> | null = null;
  private storage: Storage | undefined;
  constructor(agent: Pick<AgentDefinition, "name" | "workspace">, mode: WorkspaceMode, storage: Storage | undefined = safeSessionStorage()) {
    this.storage = storage;
    this.key = `pipi-workspace-view-v2:${JSON.stringify([agent.name, agent.workspace, mode])}`;
    try {
      const saved = JSON.parse(storage?.getItem(this.key) ?? "null");
      if (!saved) return;
      const tabs = paths(saved.tabs).slice(-8);
      this.snapshot = { ...emptyWorkspaceView, tabs, selected: tabs.includes(saved.selected) ? saved.selected : null,
        previewTab: tabs.includes(saved.previewTab) ? saved.previewTab : null,
        expanded: paths(saved.expanded).slice(-200), query: typeof saved.query === "string" ? saved.query : "", showHidden: saved.showHidden === true };
      this.scrolls = Object.fromEntries(tabs.map(path => [path, Number.isFinite(saved.scrolls?.[path]) ? Math.max(0, saved.scrolls[path]) : 0]));
    } catch { /* 缓存损坏时从空工作区视图开始。 */ }
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<WorkspaceView>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.scrolls = Object.fromEntries(this.snapshot.tabs.map(path => [path, this.scroll(path)]));
    this.flushScroll();
    this.persist();
    this.listeners.forEach(listener => listener());
  }
  open(id: string, preview = false) {
    if (!id) return;
    const { path } = readWorkspaceTab(id);
    const parents = path.split("/").slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join("/")).filter(Boolean);
    const { tabs, previewTab, drafts, expanded } = this.snapshot;
    const exists = tabs.includes(id);
    let nextTabs = tabs;
    if (!exists) {
      nextTabs = preview && previewTab ? tabs.map(tab => tab === previewTab ? id : tab) : [...tabs, id];
      const limit = nextTabs.length - 8;
      const closed = new Set(nextTabs.filter(tab => tab !== id && !drafts.has(tab)).slice(0, Math.max(0, limit)));
      nextTabs = nextTabs.filter(tab => !closed.has(tab));
    }
    this.update({
      selected: id,
      tabs: nextTabs,
      previewTab: preview && !exists ? id : nextTabs.includes(previewTab ?? "") && (preview || previewTab !== id) ? previewTab : null,
      expanded: [...new Set([...expanded, ...parents])].slice(-200),
    });
  }
  select(id: string) { if (this.snapshot.tabs.includes(id)) this.update({ selected: id }); }
  pin(id: string) { if (this.snapshot.previewTab === id) this.update({ previewTab: null }); }
  close(id: string) {
    const { tabs, drafts, selected, previewTab } = this.snapshot;
    const index = tabs.indexOf(id);
    if (index < 0) return;
    const next = tabs.filter(tab => tab !== id);
    const remaining = new Map(drafts);
    remaining.delete(id);
    this.update({
      tabs: next, drafts: remaining,
      selected: selected === id ? next[index] ?? next[index - 1] ?? null : selected,
      previewTab: previewTab === id ? null : previewTab,
    });
  }
  replacePath(from: string, to: string | null) {
    const replace = (item: string) => item === from || item.startsWith(`${from}/`)
      ? to === null ? null : `${to}${item.slice(from.length)}` : item;
    const { tabs, selected, previewTab, expanded, drafts } = this.snapshot;
    const nextTabs = tabs.map(replace).filter((item): item is string => item !== null);
    const nextDrafts = new Map<string, FileDraft>();
    for (const [path, draft] of drafts) {
      const next = replace(path);
      if (next !== null) nextDrafts.set(next, draft);
    }
    this.scrolls = Object.fromEntries(tabs.flatMap(path => {
      const next = replace(path);
      return next === null ? [] : [[next, this.scroll(path)]];
    }));
    this.update({
      tabs: nextTabs, selected: (selected ? replace(selected) : null) ?? nextTabs.at(-1) ?? null,
      previewTab: previewTab ? replace(previewTab) : null, drafts: nextDrafts,
      expanded: expanded.map(replace).filter((item): item is string => item !== null),
    });
  }
  setDraft(path: string, draft: FileDraft | null) {
    this.pin(path);
    const drafts = new Map(this.snapshot.drafts);
    if (draft && draft.content !== draft.original) drafts.set(path, draft);
    else drafts.delete(path);
    this.snapshot = { ...this.snapshot, drafts };
    this.listeners.forEach(listener => listener());
  }
  expandFolder(path: string) { if (path && !this.snapshot.expanded.includes(path)) this.toggleFolder(path); }
  collapseFolders() { this.update({ expanded: [] }); }
  toggleFolder(path: string) { this.update({ expanded: this.snapshot.expanded.includes(path) ? this.snapshot.expanded.filter(item => item !== path) : [...this.snapshot.expanded, path].slice(-200) }); }
  setQuery(query: string) { this.update({ query }); }
  setHidden(showHidden: boolean) { this.update({ showHidden }); }
  scroll(path: string): number { return Number.isFinite(this.scrolls[path]) ? this.scrolls[path] : 0; }
  /**
   * 滚动不通知 React，避免长代码每次滚动都重新渲染。sessionStorage 写入是
   * 同步的，拖滚动条时不能每个事件都序列化整个视图，攒 200ms 再落盘。
   */
  rememberScroll(path: string, top: number) {
    this.scrolls[path] = top;
    if (this.scrollWrite) return;
    this.scrollWrite = setTimeout(() => { this.scrollWrite = null; this.persist(); }, 200);
  }
  private flushScroll() {
    if (!this.scrollWrite) return;
    clearTimeout(this.scrollWrite);
    this.scrollWrite = null;
  }
  private persist() {
    const { drafts: _drafts, ...view } = this.snapshot;
    try { this.storage?.setItem(this.key, JSON.stringify({ ...view, scrolls: this.scrolls })); } catch { /* 存储不可用时保留内存状态。 */ }
  }
}
