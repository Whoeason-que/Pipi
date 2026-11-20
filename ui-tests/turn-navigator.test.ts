import assert from "node:assert/strict";
import test from "node:test";
import type { ChatBlock } from "../src/chat-runtime.ts";
import {
  barVisual,
  buildTurnNavigatorItems,
  previewText,
  resolveActiveTurnIndex,
  turnIndexAtBlock,
} from "../src/chat/turn-navigator.ts";

const FALLBACKS = {
  user: "(message without text)",
  emptyAssistant: "(no text reply in this turn)",
  runningAssistant: "Working…",
};

function user(key: string, text: string): ChatBlock {
  return { kind: "user", key, entry: { key, role: "user", text } };
}

function body(key: string, text: string, streaming = false): ChatBlock {
  return { kind: "body", key, entry: { key, role: "assistant", text, streaming } };
}

function chips(key: string): ChatBlock {
  return {
    kind: "chips",
    key,
    chips: [{ id: key, name: "bash", kind: "tool", entryKey: key, status: "ok" }],
  };
}

function system(key: string): ChatBlock {
  return {
    kind: "system",
    key,
    entry: { key, role: "assistant", text: "", kind: "retry" },
  };
}

test("builds one item per user turn and folds previews into at most two paragraphs", () => {
  const blocks = [
    user("u1", "第一段\n\n第二段\n\n第三段"),
    body("a1", "回答一\n\n补充"),
    chips("t1"),
    user("u2", "第二个问题"),
    system("s1"),
    body("a2", "回答二"),
  ];
  const items = buildTurnNavigatorItems(blocks, FALLBACKS);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((item) => item.key), ["u1", "u2"]);
  assert.deepEqual(items.map((item) => item.blockIndex), [0, 3]);
  assert.equal(items[0]!.userPreview, "第一段\n第二段");
  assert.equal(items[0]!.assistantPreview, "回答一\n补充");
  assert.equal(items[0]!.assistantPreviewKind, "text");
  assert.equal(items[1]!.assistantPreview, "回答二");
});

test("falls back for attachment-only messages and text-less turns", () => {
  const blocks = [user("u1", ""), chips("t1"), user("u2", "next")];
  const items = buildTurnNavigatorItems(blocks, FALLBACKS);
  assert.equal(items[0]!.userPreview, FALLBACKS.user);
  assert.equal(items[0]!.assistantPreview, FALLBACKS.emptyAssistant);
  assert.equal(items[0]!.assistantPreviewKind, "empty");
  assert.equal(items[1]!.assistantPreview, FALLBACKS.emptyAssistant);
});

test("streaming turn shows the running placeholder until text arrives", () => {
  const streaming = buildTurnNavigatorItems(
    [user("u1", "hi"), body("a1", "", true)],
    FALLBACKS,
    { running: true },
  );
  assert.equal(streaming[0]!.assistantPreviewKind, "running");
  assert.equal(streaming[0]!.assistantPreview, FALLBACKS.runningAssistant);
  assert.equal(streaming[0]!.running, true);

  const withText = buildTurnNavigatorItems(
    [user("u1", "hi"), body("a1", "partial answer", true)],
    FALLBACKS,
    { running: true },
  );
  assert.equal(withText[0]!.assistantPreviewKind, "text");
  assert.equal(withText[0]!.assistantPreview, "partial answer");
});

test("session-level running marks only the last text-less turn", () => {
  const items = buildTurnNavigatorItems(
    [user("u1", "first"), body("a1", "done"), user("u2", "second")],
    FALLBACKS,
    { running: true },
  );
  assert.equal(items[0]!.assistantPreviewKind, "text");
  assert.equal(items[1]!.assistantPreviewKind, "running");
  assert.equal(items[1]!.running, true);
});

test("abort markers do not become previews", () => {
  const items = buildTurnNavigatorItems(
    [user("u1", "hi"), body("a1", "■ Aborted")],
    FALLBACKS,
  );
  assert.equal(items[0]!.assistantPreviewKind, "empty");
  assert.equal(items[0]!.assistantPreview, FALLBACKS.emptyAssistant);
});

test("previewText truncates long text with an ellipsis", () => {
  const text = "字".repeat(300);
  const preview = previewText(text);
  assert.ok(preview.length <= 220);
  assert.ok(preview.endsWith("…"));
  assert.equal(previewText(""), "");
});

test("previewText strips markdown structure and keeps plain text", () => {
  const preview = previewText("## 结论\n\n**过拟合**，见 `expr.rs`。\n\n- 细节");
  assert.equal(preview, "结论\n过拟合，见 expr.rs。");
  assert.equal(previewText("```ts\nconst x = 1;\n```\n\n正文"), "正文");
});

test("turnIndexAtBlock maps assistant rows back to their user turn", () => {
  const items = buildTurnNavigatorItems(
    [user("u1", "a"), body("a1", "x"), user("u2", "b"), body("a2", "y")],
    FALLBACKS,
  );
  assert.equal(turnIndexAtBlock(items, 0), 0);
  assert.equal(turnIndexAtBlock(items, 1), 0);
  assert.equal(turnIndexAtBlock(items, 2), 1);
  assert.equal(turnIndexAtBlock(items, 3), 1);
  assert.equal(turnIndexAtBlock(items, -3), 0);
  assert.equal(turnIndexAtBlock([], 3), undefined);
});

test("resolveActiveTurnIndex follows the top visible row", () => {
  const items = buildTurnNavigatorItems(
    [user("u1", "a"), body("a1", "x"), user("u2", "b"), body("a2", "y")],
    FALLBACKS,
  );
  const virtualItems = [
    { index: 0, start: 0, size: 100 },
    { index: 1, start: 100, size: 100 },
    { index: 2, start: 200, size: 100 },
    { index: 3, start: 300, size: 100 },
  ];
  assert.equal(resolveActiveTurnIndex(items, virtualItems, 0, 300), 0);
  assert.equal(resolveActiveTurnIndex(items, virtualItems, 150, 300), 0);
  assert.equal(resolveActiveTurnIndex(items, virtualItems, 220, 300), 1);
  assert.equal(resolveActiveTurnIndex(items, [], 0, 300), 0);
  assert.equal(resolveActiveTurnIndex([], virtualItems, 0, 300), undefined);
});

test("bar visual peaks on the focused turn and fades with distance", () => {
  assert.deepEqual(barVisual(0), { opacity: 1, scaleX: 2.6, focused: true });
  assert.deepEqual(barVisual(1), { opacity: 0.86, scaleX: 1.7, focused: false });
  assert.deepEqual(barVisual(2), { opacity: 0.72, scaleX: 1.25, focused: false });
  assert.deepEqual(barVisual(9), { opacity: 0.55, scaleX: 1, focused: false });
  assert.deepEqual(barVisual(undefined), { opacity: 0.55, scaleX: 1, focused: false });
});
