// 应用图标集。原实现是手写的 Feather 子集 SVG（24 viewBox · 线性 stroke）；
// Feather 已停止维护，lucide 是其活跃维护的社区分支，同一套 24 viewBox /
// stroke 风格，因此图标体改由 lucide-react 提供。下面的 alias 层（Glyph +
// 同名 export）保留全部既有 export 名与 props 签名，调用点无需任何改动；
// 统一收敛 strokeWidth=1.6、fill=none、aria-hidden，颜色跟随 currentColor。
// 用法：<button className="icon-btn"><IconPlus/></button>。

import type { LucideIcon } from "lucide-react";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Bot,
  ChartColumn,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDown,
  ChevronsDownUp,
  Clock,
  Copy,
  Ellipsis,
  Eraser,
  Eye,
  File,
  Folder,
  GitBranch,
  GitFork,
  GitGraph,
  Globe,
  Key,
  Layers,
  LayoutGrid,
  Lock,
  MessageSquare,
  MonitorSmartphone,
  MousePointer2,
  Network,
  PanelLeft,
  PanelRight,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  Server,
  Settings,
  Shield,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  TriangleAlert,
  User,
  WifiOff,
  X,
} from "lucide-react";

// 全局图标默认值：15px 与 1.6px 线宽是既有界面的视觉基准，不要逐处覆盖。
const DEFAULT_SIZE = 15;
const STROKE_WIDTH = 1.6;

// 唯一的落笔点：所有图标经这里渲染，避免 52 份重复的 svg props。
function Glyph({
  glyph: Shape,
  size = DEFAULT_SIZE,
  strokeWidth = STROKE_WIDTH,
  className,
}: {
  glyph: LucideIcon;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <Shape
      size={size}
      strokeWidth={strokeWidth}
      className={className}
      fill="none"
      aria-hidden="true"
    />
  );
}

export function IconBack() {
  return <Glyph glyph={ChevronLeft} />;
}

export function IconForward() {
  return <Glyph glyph={ChevronRight} />;
}

export function IconGlobe() {
  return <Glyph glyph={Globe} />;
}

export function IconArrowRight() {
  return <Glyph glyph={ArrowRight} />;
}

export function IconChevronRight({
  expanded = false,
}: { expanded?: boolean } = {}) {
  return (
    <Glyph
      glyph={ChevronRight}
      size={14}
      className={`disclosure-chevron${expanded ? " open" : ""}`}
    />
  );
}

export function IconChevronDown() {
  return <Glyph glyph={ChevronDown} />;
}

// 面板总览：两个同向 chevron 表示打开列表，与单箭头的展开/收起区分。
export function IconChevronsDown() {
  return <Glyph glyph={ChevronsDown} size={14} />;
}

export function IconClose() {
  return <Glyph glyph={X} />;
}

export function IconMore() {
  return <Glyph glyph={Ellipsis} />;
}

export function IconArrowDown() {
  return <Glyph glyph={ArrowDown} />;
}

export function IconArrowUp() {
  return <Glyph glyph={ArrowUp} />;
}

export function IconPanel() {
  return <Glyph glyph={PanelLeft} />;
}

export function IconPanelRight() {
  return <Glyph glyph={PanelRight} />;
}

// 浏览器视口（桌面 + 手机）。
export function IconViewport() {
  return <Glyph glyph={MonitorSmartphone} />;
}

// 元素拾取器：指针箭头。
export function IconPick() {
  return <Glyph glyph={MousePointer2} />;
}

export function IconArrowUpRight() {
  return <Glyph glyph={ArrowUpRight} />;
}

export function IconFolder() {
  return <Glyph glyph={Folder} />;
}

export function IconFile() {
  return <Glyph glyph={File} />;
}

export function IconEye() {
  return <Glyph glyph={Eye} />;
}

export function IconCaret({ expanded = false }: { expanded?: boolean } = {}) {
  return (
    <Glyph
      glyph={ChevronRight}
      size={12}
      strokeWidth={2}
      className={`file-caret${expanded ? " open" : ""}`}
    />
  );
}

export function IconGear() {
  return <Glyph glyph={Settings} />;
}

export function IconAgent() {
  return <Glyph glyph={Bot} />;
}

// 子 Agent 层级：一个父节点连两个子节点。
export function IconSubagent() {
  return <Glyph glyph={Network} />;
}

export function IconPlay({ size = 14 }: { size?: number } = {}) {
  return <Glyph glyph={Play} size={size} />;
}

export function IconForum() {
  return <Glyph glyph={MessageSquare} />;
}

export function IconSearch() {
  return <Glyph glyph={Search} />;
}

export function IconPlus() {
  return <Glyph glyph={Plus} />;
}

export function IconEraser() {
  return <Glyph glyph={Eraser} />;
}

// 会话分叉。
export function IconFork() {
  return <Glyph glyph={GitFork} />;
}

// 供应商/模型网格。
export function IconGrid() {
  return <Glyph glyph={LayoutGrid} />;
}

export function IconSend() {
  return <Glyph glyph={ArrowUp} size={13} />;
}

export function IconStop({ size = 11 }: { size?: number } = {}) {
  return <Glyph glyph={Square} size={size} />;
}

export function IconCopy() {
  return <Glyph glyph={Copy} size={13} />;
}

export function IconCheck() {
  return <Glyph glyph={Check} size={13} />;
}

// 技能：主星 + 小星。
export function IconSkill() {
  return <Glyph glyph={Sparkles} />;
}

export function IconServer() {
  return <Glyph glyph={Server} />;
}

export function IconChart() {
  return <Glyph glyph={ChartColumn} />;
}

export function IconRefresh() {
  return <Glyph glyph={RefreshCw} />;
}

export function IconDownload() {
  return <Glyph glyph={ArrowDownToLine} />;
}

export function IconAlertTriangle({ size }: { size?: number }) {
  return <Glyph glyph={TriangleAlert} size={size} />;
}

export function IconKey({ size }: { size?: number }) {
  return <Glyph glyph={Key} size={size} />;
}

export function IconClock({ size }: { size?: number }) {
  return <Glyph glyph={Clock} size={size} />;
}

export function IconWifiOff({ size }: { size?: number }) {
  return <Glyph glyph={WifiOff} size={size} />;
}

export function IconLayers({ size }: { size?: number }) {
  return <Glyph glyph={Layers} size={size} />;
}

export function IconShield({ size }: { size?: number }) {
  return <Glyph glyph={Shield} size={size} />;
}

export function IconShieldAlert({ size }: { size?: number }) {
  return <Glyph glyph={ShieldAlert} size={size} />;
}

export function IconArrowRepeat({ size }: { size?: number }) {
  return <Glyph glyph={Repeat} size={size} />;
}

export function IconGit() {
  return <Glyph glyph={GitGraph} />;
}

export function IconTerminal() {
  return <Glyph glyph={Terminal} />;
}

export function IconGitBranch({ size = 14 }: { size?: number } = {}) {
  return <Glyph glyph={GitBranch} size={size} />;
}

// 折叠全部：两个相向的 chevron（文件树惯例）。
export function IconCollapseAll({ size = 14 }: { size?: number } = {}) {
  return <Glyph glyph={ChevronsDownUp} size={size} />;
}

export function IconUser({ size }: { size?: number } = {}) {
  return <Glyph glyph={User} size={size} />;
}

export function IconLock({ size }: { size?: number } = {}) {
  return <Glyph glyph={Lock} size={size} />;
}
