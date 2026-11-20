import type { SessionSummaryView } from "../types";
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

/** 队列/卡片/筛选共用的状态文案与徽标色。 */
export const ATTENTION_LABEL_KEY: Record<AttentionStatus, string> = {
  running: "common.running",
  retrying: "app.sessionStatus.retrying",
  failed: "workspace.attentionFailed",
  suspended: "app.sessionStatus.suspended",
  unread: "workspace.attentionUnread",
};

export const ATTENTION_BADGE_TONE: Record<AttentionStatus, string> = {
  running: "ok",
  retrying: "warn",
  failed: "danger",
  suspended: "neutral",
  unread: "accent",
};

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
