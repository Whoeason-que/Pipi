import assert from "node:assert/strict";
import test from "node:test";
import { agentAttentionItems, attentionCounts, buildAttentionItems } from "../src/app/session-attention.ts";
import type { SessionRunStatus } from "../src/app/session-status.ts";
import type { SessionSummaryView } from "../src/types.ts";

function session(id: string, lastActive: number): SessionSummaryView {
  return {
    id,
    title: id,
    messageCount: 1,
    startedAt: 0,
    lastActive,
  };
}

test("attention items keep abnormal statuses and unread completions only", () => {
  const sessions = [
    session("running", 10),
    session("retrying", 20),
    session("suspended", 30),
    session("failed", 40),
    session("unread", 50),
    session("read", 60),
    session("unknown", 70),
  ];
  const statuses: Record<string, SessionRunStatus | undefined> = {
    running: "running",
    retrying: "retrying",
    suspended: "suspended",
    failed: "error",
    unread: "completed",
    read: "completed",
  };
  const unread = new Set(["unread"]);
  const items = buildAttentionItems(
    sessions,
    (id) => statuses[id],
    (id) => unread.has(id),
  );
  assert.deepEqual(
    items.map((item) => `${item.session.id}:${item.status}`),
    [
      "running:running",
      "retrying:retrying",
      "failed:failed",
      "suspended:suspended",
      "unread:unread",
    ],
  );
});

test("attention items sort by status group then recent activity", () => {
  const items = buildAttentionItems(
    [session("old-run", 10), session("new-run", 30), session("mid-run", 20), session("fail", 5)],
    (id) => (id === "fail" ? "error" : "running"),
    () => false,
  );
  assert.deepEqual(items.map((item) => item.session.id), ["new-run", "mid-run", "old-run", "fail"]);
});

test("attention counts include all six buckets", () => {
  const items = buildAttentionItems(
    [session("a", 4), session("b", 3), session("c", 2), session("d", 1)],
    (id) => (id === "a" ? "running" : id === "b" ? "retrying" : id === "c" ? "suspended" : "error"),
    () => false,
  );
  assert.deepEqual(attentionCounts(items), {
    all: 4,
    running: 1,
    retrying: 1,
    suspended: 1,
    failed: 1,
    unread: 0,
  });
});

test("agent attention ignores one-shot subagent child runs", () => {
  const root = session("root", 2);
  const child = { ...session("child", 1), parentSessionId: "root" };
  const items = agentAttentionItems(
    [root, child],
    () => "running",
    () => false,
  );
  assert.deepEqual(items.map((item) => item.session.id), ["root"]);
});
