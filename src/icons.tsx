// 手写线性 SVG 图标（24 viewBox · stroke 1.6px）——全应用共用一套图标。
// 不引第三方图标库（AGENTS.md 依赖白名单）：图标少、风格统一、可 grep。
// 用法：<button className="icon-btn"><IconPlus/></button>，颜色跟随 currentColor。

import type { ReactNode } from "react";

function IconBase({
  children,
  size = 15,
  className,
}: {
  children: ReactNode;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function IconBack() {
  return (
    <IconBase>
      <path d="M15 18l-6-6 6-6" />
    </IconBase>
  );
}

export function IconForward() {
  return (
    <IconBase>
      <path d="M9 18l6-6-6-6" />
    </IconBase>
  );
}

export function IconGlobe() {
  return (
    <IconBase>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" />
    </IconBase>
  );
}

export function IconArrowRight() {
  return (
    <IconBase>
      <path d="M4 12h15" />
      <path d="m13 6 6 6-6 6" />
    </IconBase>
  );
}

export function IconChevronRight({
  expanded = false,
}: { expanded?: boolean } = {}) {
  return (
    <IconBase
      size={14}
      className={`disclosure-chevron${expanded ? " open" : ""}`}
    >
      <path d="m9 6 6 6-6 6" />
    </IconBase>
  );
}

export function IconChevronDown() {
  return (
    <IconBase>
      <path d="m6 9 6 6 6-6" />
    </IconBase>
  );
}

export function IconClose() {
  return (
    <IconBase>
      <path d="M6 6l12 12M18 6L6 18" />
    </IconBase>
  );
}

export function IconMore() {
  return (
    <IconBase>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </IconBase>
  );
}

export function IconArrowDown() {
  return (
    <IconBase>
      <path d="M12 4v16m-6-6 6 6 6-6" />
    </IconBase>
  );
}

export function IconArrowUp() {
  return (
    <IconBase>
      <path d="M12 20V4m-6 6 6-6 6 6" />
    </IconBase>
  );
}

export function IconPanel() {
  return (
    <IconBase>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M9 4v16" />
    </IconBase>
  );
}

export function IconPanelRight() {
  return (
    <IconBase>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M15 4v16" />
    </IconBase>
  );
}

export function IconArrowUpRight() {
  return (
    <IconBase>
      <path d="M7 17 17 7M7 7h10v10" />
    </IconBase>
  );
}

export function IconFolder() {
  return (
    <IconBase>
      <path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    </IconBase>
  );
}

export function IconFile() {
  return (
    <IconBase>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
      <path d="M14 3v5h5" />
    </IconBase>
  );
}

export function IconEye() {
  return (
    <IconBase>
      <path d="M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" />
      <circle cx="12" cy="12" r="2.5" />
    </IconBase>
  );
}

export function IconCaret({ expanded = false }: { expanded?: boolean } = {}) {
  return (
    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
      className={`file-caret${expanded ? " open" : ""}`}>
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

export function IconMessage() {
  return (
    <IconBase>
      <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5 9 9 0 0 1-4-.9L3 21l1.9-5.5a9 9 0 0 1-.9-4A8.5 8.5 0 0 1 12.5 3h.5a8.5 8.5 0 0 1 8 8v.5Z" />
      <path d="M8 10h9M8 14h5" />
    </IconBase>
  );
}

export function IconGear() {
  return (
    <IconBase>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.56-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.08a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.08a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.56 1.03z" />
    </IconBase>
  );
}

export function IconAgent() {
  return (
    <IconBase>
      <rect x="4" y="8.5" width="16" height="11" rx="3" />
      <path d="M12 4.6v3.9" />
      <circle cx="12" cy="3.4" r="1.3" />
      <path d="M9.2 13.6h.01M14.8 13.6h.01" />
    </IconBase>
  );
}

export function IconSubagent() {
  return (
    <IconBase>
      <rect x="9" y="3" width="6" height="5" rx="1.6" />
      <rect x="3" y="16" width="6" height="5" rx="1.6" />
      <rect x="15" y="16" width="6" height="5" rx="1.6" />
      <path d="M12 8v4M6 16v-2h12v2" />
    </IconBase>
  );
}

export function IconWorkflow() {
  return (
    <IconBase>
      <rect x="2.8" y="9" width="5" height="6" rx="1.4" />
      <rect x="9.5" y="4" width="5" height="6" rx="1.4" />
      <rect x="9.5" y="14" width="5" height="6" rx="1.4" />
      <rect x="16.2" y="9" width="5" height="6" rx="1.4" />
      <path d="M7.8 12h1.7M14.5 7l1.7 3.2M14.5 17l1.7-3.2" />
    </IconBase>
  );
}

export function IconPlay({ size = 14 }: { size?: number } = {}) {
  return (
    <IconBase size={size}>
      <path d="M8 5.5v13l10-6.5z" />
    </IconBase>
  );
}

export function IconForum() {
  return (
    <IconBase>
      <path d="M20 15a3 3 0 0 1-3 3H9l-4 3v-3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3z" />
    </IconBase>
  );
}

export function IconSearch() {
  return (
    <IconBase>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </IconBase>
  );
}

export function IconPlus() {
  return (
    <IconBase>
      <path d="M12 5v14M5 12h14" />
    </IconBase>
  );
}

export function IconEraser() {
  return (
    <IconBase>
      <path d="m7 21-4.3-4.3a2 2 0 0 1 0-2.8l9.6-9.6a2 2 0 0 1 2.8 0l5.6 5.6a2 2 0 0 1 0 2.8L13 21" />
      <path d="M22 21H7" />
      <path d="m5 11 9 9" />
    </IconBase>
  );
}

export function IconFork() {
  return (
    <IconBase>
      <path d="M6 3v12M6 15c0 3 2.5 5 5.5 5M6 15c0-3 3-4 5-4s4-1 4-4V3" />
      <path d="M9 6h8" />
      <path d="M14 3l3 3-3 3" />
    </IconBase>
  );
}

export function IconGrid() {
  return (
    <IconBase>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M15 4v16" />
    </IconBase>
  );
}

export function IconSend() {
  return (
    <IconBase size={13}>
      <path d="M12 20V4m-7 7 7-7 7 7" />
    </IconBase>
  );
}

export function IconStop({ size = 11 }: { size?: number } = {}) {
  return (
    <IconBase size={size}>
      <rect x="6" y="6" width="12" height="12" rx="1.5" />
    </IconBase>
  );
}

export function IconCopy() {
  return (
    <IconBase size={13}>
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </IconBase>
  );
}

export function IconCheck() {
  return (
    <IconBase size={13}>
      <path d="M20 6L9 17l-5-5" />
    </IconBase>
  );
}

export function IconSkill() {
  return (
    <IconBase>
      <path d="M11 3.5l1.7 4.6 4.6 1.7-4.6 1.7-1.7 4.6-1.7-4.6L4.7 9.8l4.6-1.7z" />
      <path d="M17.6 14.6l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />
    </IconBase>
  );
}

export function IconServer() {
  return (
    <IconBase>
      <rect x="3" y="4" width="18" height="6.5" rx="2" />
      <rect x="3" y="13.5" width="18" height="6.5" rx="2" />
      <path d="M7 7.25h.01M7 16.75h.01" />
    </IconBase>
  );
}

export function IconChart() {
  return (
    <IconBase>
      <path d="M4 20V10m6 10V4m6 16v-7m4 7H2" />
    </IconBase>
  );
}

export function IconRefresh() {
  return (
    <IconBase>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </IconBase>
  );
}

export function IconDownload() {
  return (
    <IconBase>
      <path d="M12 4v10" />
      <path d="M8 10.5l4 4 4-4" />
      <path d="M5 19.5h14" />
    </IconBase>
  );
}

export function IconAlertTriangle({ size }: { size?: number }) {
  return (
    <IconBase size={size}>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </IconBase>
  );
}

export function IconKey({ size }: { size?: number }) {
  return (
    <IconBase size={size}>
      <circle cx="7.5" cy="15.5" r="5.5" />
      <path d="m21 2-9.6 9.6M15.5 7.5l3 3M18.5 4.5l3 3" />
    </IconBase>
  );
}

export function IconClock({ size }: { size?: number }) {
  return (
    <IconBase size={size}>
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </IconBase>
  );
}

export function IconWifiOff({ size }: { size?: number }) {
  return (
    <IconBase size={size}>
      <line x1="1" y1="1" x2="23" y2="23" />
      <path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55" />
      <path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39" />
      <path d="M10.71 5.05A16 16 0 0 1 22.58 9" />
      <path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88" />
      <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
      <line x1="12" y1="20" x2="12.01" y2="20" />
    </IconBase>
  );
}

export function IconLayers({ size }: { size?: number }) {
  return (
    <IconBase size={size}>
      <polygon points="12 2 2 7 12 12 22 7 12 2" />
      <polyline points="2 17 12 22 22 17" />
      <polyline points="2 12 12 17 22 12" />
    </IconBase>
  );
}

export function IconShield({ size }: { size?: number }) {
  return (
    <IconBase size={size}>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </IconBase>
  );
}

export function IconShieldAlert({ size }: { size?: number }) {
  return (
    <IconBase size={size}>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <line x1="12" y1="8" x2="12" y2="12" />
      <line x1="12" y1="16" x2="12.01" y2="16" />
    </IconBase>
  );
}

export function IconArrowRepeat({ size }: { size?: number }) {
  return (
    <IconBase size={size}>
      <path d="m17 2 4 4-4 4" />
      <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
      <path d="m7 22-4-4 4-4" />
      <path d="M21 13v1a4 4 0 0 1-4 4H3" />
    </IconBase>
  );
}

export function IconGit() {
  return <IconBase><circle cx="6" cy="5" r="3" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="19" r="3" /><path d="M6 8v8m12-7c0 5-12 1-12 7" /></IconBase>;
}

export function IconTerminal() {
  return <IconBase><path d="m4 7 4 4-4 4" /><path d="M12 15h8" /></IconBase>;
}

export function IconGitBranch({ size = 14 }: { size?: number } = {}) {
  return (
    <IconBase size={size}>
      <line x1="6" y1="3" x2="6" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M18 9a9 9 0 0 1-9 9" />
    </IconBase>
  );
}

export function IconCollapseAll({ size = 14 }: { size?: number } = {}) {
  return (
    <IconBase size={size}>
      <path d="M4 8h16M4 16h16M12 4v4m0 8v4" />
    </IconBase>
  );
}

export function IconUser({ size }: { size?: number } = {}) {
  return (
    <IconBase size={size}>
      <circle cx="12" cy="7.5" r="3.5" />
      <path d="M5.5 19.5c0-3.6 3-5.5 6.5-5.5s6.5 1.9 6.5 5.5" />
    </IconBase>
  );
}

export function IconLock({ size }: { size?: number } = {}) {
  return (
    <IconBase size={size}>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </IconBase>
  );
}

