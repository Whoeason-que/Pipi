import type { ReactNode } from "react";

export type InspectorTab = "notebook" | "detail" | "state" | "history" | "subagent" | "explorer" | "git" | "search" | "browser" | "terminal";

/** 右栏标签：面板，或尚未选择面板的「新标签页」启动页。 */
export type InspectorView = InspectorTab | "newtab";

export const INSPECTOR_TABS: Array<{ id: InspectorTab }> = [
  { id: "state" },
  { id: "detail" },
  { id: "notebook" },
  { id: "explorer" },
  { id: "git" },
  { id: "history" },
  { id: "subagent" },
  { id: "search" },
  { id: "browser" },
  { id: "terminal" },
];

export function isInspectorTab(value: string): value is InspectorTab {
  return INSPECTOR_TABS.some((item) => item.id === value);
}

export function isInspectorView(value: string): value is InspectorView {
  return value === "newtab" || isInspectorTab(value);
}

export function getInspectorTabLabel(
  tab: InspectorTab,
  t: (key: string) => string,
): string {
  return t(`inspector.${tab}`);
}

/** 启动页卡片的一句话说明；与标签名分开维护，太长时由卡片截断。 */
export function getInspectorTabDescription(
  tab: InspectorTab,
  t: (key: string) => string,
): string {
  return t(`inspector.launcher.${tab}`);
}

export function InspectorTabIcon({
  tab,
  className,
}: {
  tab: InspectorTab;
  className?: string;
}) {
  const paths: Record<InspectorTab, ReactNode> = {
    terminal: (
      <>
        <path d="m4 6 4 4-4 4" />
        <path d="M12 14h8" />
      </>
    ),
    browser: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" /></>,
    notebook: (
      <>
        <path d="M8 3h8a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" />
        <path d="m9 11 1.5 1.5L13 10" />
        <path d="M9 16h6" />
      </>
    ),
    detail: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v5" />
        <path d="M12 8h.01" />
      </>
    ),
    state: <path d="M22 12h-4l-3 9L9 3l-3 9H2" />,
    history: (
      <>
        <circle cx="6" cy="6" r="2.5" />
        <circle cx="6" cy="18" r="2.5" />
        <circle cx="18" cy="12" r="2.5" />
        <path d="M6 8.5v7M8.5 6H14a4 4 0 0 1 4 4v.5" />
      </>
    ),
    subagent: (
      <>
        <rect x="9" y="3" width="6" height="5" rx="1.6" />
        <rect x="3" y="16" width="6" height="5" rx="1.6" />
        <rect x="15" y="16" width="6" height="5" rx="1.6" />
        <path d="M12 8v4M6 16v-2h12v2" />
      </>
    ),
    explorer: (
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    ),
    git: (
      <>
        <line x1="6" x2="6" y1="3" y2="15" />
        <circle cx="18" cy="6" r="3" />
        <circle cx="6" cy="18" r="3" />
        <path d="M18 9a9 9 0 0 1-9 9" />
      </>
    ),
    search: (
      <>
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </>
    ),
  };
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[tab]}
    </svg>
  );
}
