import type { SessionSummaryView } from "../types";
import type { StatusDotTone } from "../components/StatusDot";
import type { SessionRunStatus } from "./session-status";

/** 概览页只展示需要人介入的状态；completed 且已读的不进队列。 */
export type AttentionStatus = "running" | "retrying" | "suspended" | "failed" | "unread";

export interface AttentionItem {
  session: SessionSummaryView;
  status: AttentionStatus;
}

/** 队列内的展示顺序：活跃 → 失败 → 挂起 → 未读。 */
export const ATTENTION_ORDER: Record<AttentionStatus, number> = {
  running: 0,
  retrying: 1,
  failed: 2,
  suspended: 3,
  unread: 4,
};

export const ATTENTION_STATUSES: AttentionStatus[] = [
  "running",
  "retrying",
  "failed",
  "suspended",
  "unread",
];

export type AttentionCounts = Record<"all" | AttentionStatus, number>;

export type AttentionAction = "stop" | "resume" | "read";

/**
 * 队列/卡片/筛选/侧栏共用的状态展示口径。
 *
 * 侧栏、概览卡片与待办页必须从这里派生，不要再各自维护
 * 「状态 → 色调 / 文案 / 动作」的表（2026-12-01 审计：曾有 4 份且已漂移）。
 */
export interface AttentionPresentation {
  /** 状态文案的 i18n key。 */
  labelKey: string;
  /** 徽标语义色（`.badge.pill` + tone）。 */
  badgeTone: string;
  /** 状态点基础色调（`.status-dot` + tone）。 */
  dot: StatusDotTone;
  /** 待办页第二行的补充说明。 */
  detailKey: string;
  action: AttentionAction;
  actionKey: string;
  actionTitleKey: string;
  /** 待办页状态点是否带光晕；侧栏与概览密度更紧，不加。 */
  halo: boolean;
}

export const ATTENTION_PRESENTATION: Record<AttentionStatus, AttentionPresentation> = {
  running: {
    labelKey: "common.running",
    badgeTone: "ok",
    dot: "ok",
    detailKey: "workspace.attentionStreaming",
    action: "stop",
    actionKey: "workspace.attentionStop",
    actionTitleKey: "workspace.attentionStopTitle",
    halo: true,
  },
  retrying: {
    labelKey: "app.sessionStatus.retrying",
    badgeTone: "warn",
    dot: "warn",
    detailKey: "workspace.attentionRetrying",
    action: "stop",
    actionKey: "workspace.attentionStop",
    actionTitleKey: "workspace.attentionStopTitle",
    halo: true,
  },
  failed: {
    labelKey: "workspace.attentionFailed",
    badgeTone: "danger",
    dot: "danger",
    detailKey: "workspace.attentionFailedDetail",
    action: "resume",
    actionKey: "workspace.attentionResume",
    actionTitleKey: "workspace.attentionResumeTitle",
    halo: true,
  },
  suspended: {
    labelKey: "app.sessionStatus.suspended",
    badgeTone: "neutral",
    dot: "suspended",
    detailKey: "workspace.attentionStopped",
    action: "resume",
    actionKey: "workspace.attentionResume",
    actionTitleKey: "workspace.attentionResumeTitle",
    halo: false,
  },
  unread: {
    labelKey: "workspace.attentionUnread",
    badgeTone: "accent",
    dot: "unread",
    detailKey: "workspace.attentionResultReady",
    action: "read",
    actionKey: "workspace.attentionMarkRead",
    actionTitleKey: "workspace.attentionMarkReadTitle",
    halo: true,
  },
};

/** 侧栏行首点：SessionRunStatus 的 error 与 queue 的 failed 是同一展示。 */
export function sessionDotTone(status: SessionRunStatus | "unread"): StatusDotTone {
  const key: AttentionStatus =
    status === "error" ? "failed" : status === "completed" ? "unread" : status;
  return ATTENTION_PRESENTATION[key].dot;
}

/**
 * 把会话列表折成概览页的待办队列。
 *
 * - running / retrying / suspended / error 直接进队列；
 * - completed 只有未读时进队列；
 * - completed 且已读、以及从未跑过的会话不进队列。
 */
export function buildAttentionItems(
  sessions: SessionSummaryView[],
  statusFor: (sessionId: string) => SessionRunStatus | undefined,
  unreadFor: (sessionId: string) => boolean,
): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const session of sessions) {
    const status = statusFor(session.id);
    if (!status) continue;
    if (status === "completed") {
      if (unreadFor(session.id)) items.push({ session, status: "unread" });
      continue;
    }
    items.push({ session, status: status === "error" ? "failed" : status });
  }
  return items.sort(
    (left, right) =>
      ATTENTION_ORDER[left.status] - ATTENTION_ORDER[right.status]
      || right.session.lastActive - left.session.lastActive,
  );
}

/**
 * Agent 级队列只看顶层会话：一次性 subagent 子运行没有可 Resume 的语义，
 * 不进入 Agent / Subagent 总览页，也不进右栏队列计数。
 */
export function agentAttentionItems(
  sessions: SessionSummaryView[],
  statusFor: (sessionId: string) => SessionRunStatus | undefined,
  unreadFor: (sessionId: string) => boolean,
): AttentionItem[] {
  return buildAttentionItems(
    sessions.filter((session) => !session.parentSessionId),
    statusFor,
    unreadFor,
  );
}

export function attentionCounts(items: AttentionItem[]): AttentionCounts {
  const counts: AttentionCounts = {
    all: items.length,
    running: 0,
    retrying: 0,
    suspended: 0,
    failed: 0,
    unread: 0,
  };
  for (const item of items) counts[item.status] += 1;
  return counts;
}
