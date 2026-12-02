import { useSyncExternalStore } from "react";

/** 终端侧栏看到的标签快照；由页面里的 TerminalPanel 发布。 */
export interface TerminalTabView {
  id: string;
  title: string;
  workspace: string;
  running: boolean;
}

export interface TerminalTabsView {
  tabs: TerminalTabView[];
  selected: string | null;
  busy: boolean;
  canCreate: boolean;
  select: (id: string) => void;
  close: (id: string) => void;
  create: () => void;
}

// 页面终端的状态仍归 TerminalPanel 所有，侧栏只订阅它发布的快照；
// 聊天右栏的终端（variant=rail）不发布，避免抢页面侧栏。
let current: TerminalTabsView | null = null;
const listeners = new Set<() => void>();

export function publishTerminalTabs(view: TerminalTabsView | null): void {
  if (current === view) return;
  current = view;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): TerminalTabsView | null {
  return current;
}

export function useTerminalTabs(): TerminalTabsView | null {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}
