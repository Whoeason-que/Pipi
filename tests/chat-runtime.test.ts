import assert from "node:assert/strict";
import test from "node:test";
import {
  chatReducer,
  createEntryKey,
  eventMatchesRun,
  eventMatchesSession,
  INITIAL_CHAT_STATE,
  isAwaitingResponse,
  groupChatBlocks,
  formatRuntimeError,
  type AgentEvent,
  type MessageView,
} from "../src/chat-runtime.ts";

const assistantMessage = (text: string, stopReason?: string): MessageView => ({
  role: "assistant",
  content: [{ type: "text", text }],
  stopReason,
});

function event(state: typeof INITIAL_CHAT_STATE, value: AgentEvent) {
  return chatReducer(state, { type: "event", event: value, key: createEntryKey("test") });
}

test("Connecting survives empty stream starts and ends at the first response activity", () => {
  assert.equal(isAwaitingResponse(INITIAL_CHAT_STATE), false);
  assert.equal(isAwaitingResponse(event(INITIAL_CHAT_STATE, { type: "agent_start" })), false);
  let waiting = chatReducer(INITIAL_CHAT_STATE, { type: "submit_user", key: "prompt", text: "hello" });
  waiting = event(waiting, { type: "agent_start" });
  waiting = event(waiting, { type: "turn_start" });
  waiting = event(waiting, { type: "message_start", message: assistantMessage("") });
  assert.equal(isAwaitingResponse(waiting), true);
  for (const text of [" \n\t", "\u200b", " \u200b\n\u200b "]) {
    const placeholder = event(waiting, { type: "message_update", message: assistantMessage(text) });
    assert.equal(isAwaitingResponse(placeholder), true);
    assert.deepEqual(groupChatBlocks(placeholder.entries).map(block => block.kind), ["user"]);
  }

  const activities: AgentEvent[] = [
    { type: "message_update", message: assistantMessage("hello back") },
    { type: "message_update", message: { role: "assistant", content: [{ type: "thinking", thinking: "considering" }] } },
    { type: "message_update", message: { role: "assistant", content: [{ type: "toolCall", id: "call", name: "read", arguments: {} }] } },
    { type: "tool_execution_start", toolCallId: "call", toolName: "read" },
    { type: "retry_start", attempt: 1, maxAttempts: 3, delayMs: 1000, cause: "retry" },
    { type: "compaction_start" },
  ];
  for (const activity of activities) {
    assert.equal(isAwaitingResponse(event(waiting, activity)), false, activity.type);
  }
  const answered = event(waiting, { type: "message_update", message: assistantMessage("done") });
  assert.equal(isAwaitingResponse(chatReducer(answered, { type: "submit_user", key: "next", text: "next prompt" })), true);
});

test("zero-width assistant placeholders keep tool groups together live and after hydration", () => {
  const messages: MessageView[] = [
    { role: "assistant", content: [
      { type: "text", text: "\u200b" },
      { type: "thinking", thinking: "Read the file" },
      { type: "toolCall", id: "read", name: "read", arguments: {} },
    ], stopReason: "toolUse" },
    { role: "toolResult", toolCallId: "read", toolName: "read", content: "file contents" },
    { role: "assistant", content: [
      { type: "text", text: " \u200b\n" },
      { type: "thinking", thinking: "Run the check" },
      { type: "toolCall", id: "bash", name: "bash", arguments: {} },
    ], stopReason: "toolUse" },
    { role: "toolResult", toolCallId: "bash", toolName: "bash", content: "check passed" },
  ];
  const live = messages.reduce((state, message) => event(state, { type: "message_end", message }), INITIAL_CHAT_STATE);
  const hydrated = chatReducer(INITIAL_CHAT_STATE, { type: "hydrate", messages, stats: null, running: false });
  for (const state of [live, hydrated]) {
    const blocks = groupChatBlocks(state.entries);
    assert.deepEqual(blocks.map(block => block.kind), ["chips"]);
    assert.deepEqual(blocks.flatMap(block => block.kind === "chips" ? block.chips.map(chip => chip.name) : []),
      ["thinking", "read", "thinking", "bash"]);
    assert.deepEqual(state.entries.filter(entry => entry.role === "assistant").map(entry => entry.text),
      ["\u200b", " \u200b\n"]);
  }
  const prose = "\u200b正文 a\u200bb 👩\u200d💻";
  const blocks = groupChatBlocks([
    ...hydrated.entries, { key: "prose", role: "assistant", text: prose },
  ]);
  assert.deepEqual(blocks.map(block => block.kind), ["chips", "body"]);
  assert.equal(blocks[1].kind === "body" && blocks[1].entry.text, prose);
});

test("zero-width placeholders do not hide assistant errors or render as error prose", async () => {
  const { extractAssistantContentAndError } = await import("../src/chat/chat-errors.ts");
  for (const stopReason of ["error", "aborted"]) {
    const state = event(INITIAL_CHAT_STATE, { type: "message_end", message: assistantMessage("\u200b", stopReason) });
    const blocks = groupChatBlocks(state.entries);
    assert.equal(blocks[0]?.kind, "body");
    const result = extractAssistantContentAndError(state.entries[0]);
    assert.equal(result.cleanText, "");
    assert.ok(result.errorInfo);
  }
  assert.equal(extractAssistantContentAndError({ text: "\u200b\n■ 已中止", stopReason: "aborted" }).cleanText, "");
  const prose = "\u200b部分正文";
  assert.equal(extractAssistantContentAndError({ text: prose, stopReason: "error" }).cleanText, prose);
});

test("Connecting clears on rejection, stop, errors and completion and can be derived after hydration", () => {
  const waiting = chatReducer(INITIAL_CHAT_STATE, { type: "submit_user", key: "prompt", text: "hello" });
  assert.equal(isAwaitingResponse(chatReducer(waiting, { type: "reject_user", key: "prompt" })), false);
  assert.equal(isAwaitingResponse(chatReducer(waiting, { type: "running", running: false })), false);
  assert.equal(isAwaitingResponse(event(waiting, { type: "agent_end" })), false);
  for (const reason of ["error", "aborted", "stop"]) {
    assert.equal(isAwaitingResponse(event(waiting, { type: "message_end", message: assistantMessage("", reason) })), false);
  }
  const hydrated = chatReducer(INITIAL_CHAT_STATE, {
    type: "hydrate", messages: [{ role: "user", content: "hello" }], stats: null, running: true,
  });
  assert.equal(isAwaitingResponse(hydrated), true);
  assert.equal(isAwaitingResponse(chatReducer(hydrated, { type: "hydrate", messages: [
    { role: "user", content: "hello" }, assistantMessage("done"),
  ], stats: null, running: true })), false);
});

test("hydration preserves optimistic entries that arrive before the snapshot", () => {
  let state = chatReducer(INITIAL_CHAT_STATE, {
    type: "submit_user",
    key: "user-local",
    text: "最新问题",
  });

  state = chatReducer(state, {
    type: "hydrate",
    messages: [{ role: "user", content: "历史问题" }],
    stats: null,
    running: true,
  });

  assert.deepEqual(state.entries.map((entry) => entry.text), ["历史问题", "最新问题"]);
  assert.equal(state.running, true);
  assert.equal(state.hydrated, true);
});

test("hydration does not duplicate messages already acknowledged by persistence", () => {
  let state = chatReducer(INITIAL_CHAT_STATE, {
    type: "submit_user",
    key: "user-local",
    text: "同一条问题",
  });
  state = chatReducer(state, {
    type: "hydrate",
    messages: [{ role: "user", content: "同一条问题" }],
    stats: null,
    running: false,
  });
  state = event(state, { type: "message_end", message: assistantMessage("已完成", "stop") });
  state = chatReducer(state, {
    type: "hydrate",
    messages: [
      { role: "user", content: "同一条问题" },
      assistantMessage("已完成", "stop"),
    ],
    stats: null,
    running: false,
  });
  assert.deepEqual(state.entries.map((entry) => entry.text), ["同一条问题", "已完成"]);
});
test("hydration keeps a new duplicate-text user turn distinct from history", () => {
  let state = chatReducer(INITIAL_CHAT_STATE, {
    type: "hydrate",
    messages: [{ role: "user", content: "相同问题" }],
    stats: null,
    running: false,
  });
  state = chatReducer(state, { type: "submit_user", key: "user-new", text: "相同问题" });
  state = chatReducer(state, {
    type: "hydrate",
    messages: [{ role: "user", content: "相同问题" }],
    stats: null,
    running: false,
  });
  assert.deepEqual(state.entries.map((entry) => entry.text), ["相同问题", "相同问题"]);

  state = chatReducer(state, {
    type: "hydrate",
    messages: [
      { role: "user", content: "相同问题" },
      { role: "user", content: "相同问题" },
    ],
    stats: null,
    running: false,
  });
  assert.equal(state.entries.length, 2);
});
test("late hydration cannot resurrect a settled live run", () => {
  let state = INITIAL_CHAT_STATE;
  state = event(state, { type: "agent_start" });
  state = event(state, { type: "agent_end" });
  state = chatReducer(state, { type: "hydrate", messages: [], stats: null, running: true });
  assert.equal(state.running, false);
});
test("streaming assistant messages update in place and duplicate completion is ignored", () => {
  let state = event(INITIAL_CHAT_STATE, { type: "agent_start" });
  state = event(state, { type: "message_start", message: assistantMessage("") });
  state = event(state, { type: "message_update", message: assistantMessage("部分回答") });
  state = event(state, { type: "message_end", message: assistantMessage("完整回答", "stop") });
  state = event(state, { type: "message_end", message: assistantMessage("完整回答", "stop") });

  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0]?.text, "完整回答");
  assert.equal(state.entries[0]?.streaming, false);
  assert.equal(state.entries[0]?.status, undefined);
});

test("interrupted streams settle and rehydrate once with authoritative content", () => {
  for (const content of [[], [{ type: "thinking", thinking: "部分思考" }, { type: "text", text: "部分正文" }]] as MessageView["content"][]) {
    const final: MessageView = {
      role: "assistant", content, timestamp: 2, stopReason: "error",
      errorMessage: "流错误: ResponseError: the reply ended before the provider ended it",
    };
    let state = event(INITIAL_CHAT_STATE, {
      type: "message_start", message: { role: "assistant", content: [], timestamp: 1 },
    });
    state = event(state, {
      type: "message_update", message: {
        role: "assistant", timestamp: 1, content: [
          { type: "thinking", thinking: "部分思考" },
          { type: "text", text: "部分正文" },
          { type: "toolCall", id: "incomplete", name: "bash", arguments: "{" },
        ],
      },
    });
    state = event(state, { type: "message_end", message: final });
    const key = state.entries[0]?.key;
    state = event(state, { type: "agent_end", messages: [final] });
    state = event(state, { type: "agent_end", messages: [final] });
    state = chatReducer(state, { type: "hydrate", messages: [final], stats: null, running: false });
    assert.equal(state.entries.length, 1);
    assert.equal(state.entries[0]?.key, key);
    assert.equal(state.entries[0]?.timestamp, 2);
    assert.equal(state.entries[0]?.toolCallId, undefined);
    assert.equal(state.entries[0]?.thinking, Array.isArray(content) && content.length ? "部分思考" : undefined);
    assert.equal(state.running, false);
  }
});

test("identical errors in separate timestamped messages remain distinct", () => {
  const messages: MessageView[] = [1, 2].map(timestamp => ({
    role: "assistant", content: [], timestamp, stopReason: "error", errorMessage: "相同错误",
  }));
  let state = INITIAL_CHAT_STATE;
  for (const message of messages) state = event(state, { type: "message_end", message });
  state = event(state, { type: "agent_end", messages });
  state = chatReducer(state, { type: "hydrate", messages, stats: null, running: false });
  assert.deepEqual(state.entries.map(entry => entry.timestamp), [1, 2]);
});

test("live completion and replay preserve the same final assistant fields", () => {
  for (const stopReason of ["stop", "error"]) {
    const final: MessageView = {
      role: "assistant", timestamp: 4, stopReason,
      content: [{ type: "thinking", thinking: "最终思考" }, { type: "text", text: "最终正文" }],
      errorMessage: stopReason === "error" ? "上游中断" : null,
      usage: { input: 8, output: 5, cacheRead: 3, cacheWrite: 1, totalTokens: 17 },
      durationMs: 73,
    };
    let live = event(INITIAL_CHAT_STATE, {
      type: "message_start", message: {
        role: "assistant", timestamp: 1,
        content: [{ type: "toolCall", id: "incomplete", name: "bash", arguments: "{" }],
      },
    });
    const key = live.entries[0]?.key;
    live = event(live, { type: "message_end", message: final });
    const replay = chatReducer(INITIAL_CHAT_STATE, {
      type: "hydrate", messages: [final], stats: null, running: false,
    });
    for (const entry of [live.entries[0]!, replay.entries[0]!]) {
      assert.equal(entry.text, "最终正文");
      assert.equal(entry.thinking, "最终思考");
      assert.equal(entry.toolCallId, undefined);
      assert.equal(entry.timestamp, 4);
      assert.equal(entry.durationMs, 73);
      assert.deepEqual(entry.usage, final.usage);
      assert.equal(entry.errorMessage, final.errorMessage ?? undefined);
      assert.equal(entry.status, stopReason === "error" ? "error" : undefined);
    }
    assert.equal(live.entries[0]?.key, key);
  }
});

test("agent end recovers a missed completion without consuming an earlier assistant", () => {
  const earlier: MessageView = { ...assistantMessage("先前回复", "stop"), timestamp: 1 };
  const final: MessageView = { ...assistantMessage("最终回复", "stop"), timestamp: 2 };
  let state = event(INITIAL_CHAT_STATE, { type: "message_end", message: earlier });
  state = event(state, { type: "message_start", message: { ...final, stopReason: "pending" } });
  const activeKey = state.activeAssistantKey;
  state = event(state, { type: "agent_end", messages: [earlier, final] });
  assert.deepEqual(state.entries.map(entry => entry.text), ["先前回复", "最终回复"]);
  assert.equal(state.entries[1]?.key, activeKey);
  assert.equal(state.entries[1]?.streaming, false);
});

test("agent end restores missing earlier replies without stealing the active message key", () => {
  const first: MessageView = { ...assistantMessage("早期回复", "stop"), timestamp: 1 };
  const last: MessageView = { ...assistantMessage("最后回复", "stop"), timestamp: 2 };
  for (const active of [first, last]) {
    let state = event(INITIAL_CHAT_STATE, {
      type: "message_start", message: { ...active, stopReason: "pending" },
    });
    const key = state.activeAssistantKey;
    state = event(state, { type: "agent_end", messages: [first, last] });
    assert.deepEqual(state.entries.map(entry => entry.text), ["早期回复", "最后回复"]);
    assert.equal(state.entries.find(entry => entry.timestamp === active.timestamp)?.key, key);
    assert.ok(state.entries.every(entry => !entry.streaming));
  }
});

test("tool execution is idempotent by tool call id", () => {
  let state = event(INITIAL_CHAT_STATE, {
    type: "tool_execution_start",
    toolCallId: "call-1",
    toolName: "read",
  });
  state = event(state, {
    type: "tool_execution_start",
    toolCallId: "call-1",
    toolName: "read",
  });
  state = event(state, {
    type: "tool_execution_update",
    toolCallId: "call-1",
    toolName: "read",
    partial: { content: [{ type: "text", text: "partial" }] },
  });
  state = event(state, {
    type: "tool_execution_end",
    toolCallId: "call-1",
    toolName: "read",
    result: { content: [{ type: "text", text: "done" }] },
    isError: false,
  });
  state = event(state, {
    type: "message_start",
    message: {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "read",
      content: [{ type: "text", text: "done" }],
    },
  });
  state = event(state, {
    type: "message_end",
    message: {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "read",
      content: [{ type: "text", text: "done" }],
    },
  });

  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0]?.text, "done");
  assert.equal(state.entries[0]?.toolRunning, false);
});

test("agent end finalizes every incomplete live entry", () => {
  let state = event(INITIAL_CHAT_STATE, {
    type: "message_start",
    message: assistantMessage("还没结束"),
  });
  state = event(state, {
    type: "tool_execution_start",
    toolCallId: "call-2",
    toolName: "bash",
  });
  state = event(state, { type: "agent_end" });

  assert.equal(state.running, false);
  assert.equal(state.entries.every((entry) => !entry.streaming && !entry.toolRunning), true);
  assert.equal(state.entries.every((entry) => entry.status === "aborted"), true);
});

test("agent end recovers messages when the view missed the stream", () => {
  let state = event(INITIAL_CHAT_STATE, { type: "agent_start" });
  state = event(state, {
    type: "agent_end",
    messages: [assistantMessage("切换期间完成的回答", "stop")],
  });

  assert.equal(state.running, false);
  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0]?.text, "切换期间完成的回答");
  assert.equal(state.entries[0]?.streaming, false);
});

test("session envelopes reject stale identity and unwrap stats", () => {
  const payload = {
    agentName: "coder",
    sessionId: "session-2",
    runId: 3,
    event: { type: "agent_end" } as const,
  };
  // 载荷即 envelope：不再有裸事件形状，身份直接来自 payload
  assert.equal(payload.event.type, "agent_end");
  assert.equal(eventMatchesSession(payload, "coder", { sessionId: "session-2", runId: 3 }), true);
  assert.equal(eventMatchesSession(payload, "coder", { sessionId: "session-1", runId: 3 }), false);
  assert.equal(eventMatchesSession(payload, "coder", { sessionId: "session-2", runId: 4 }), false);
  assert.equal(eventMatchesSession({ ...payload, agentName: "other" }, "coder", null), false);
  assert.equal(eventMatchesRun(payload, "coder", { sessionId: "session-2", runId: 3 }, 3), false);
  assert.equal(eventMatchesRun(payload, "coder", { sessionId: "session-2", runId: 3 }, 2), true);
  assert.equal(eventMatchesRun({ ...payload, runId: 4 }, "coder", { sessionId: "session-2", runId: 3 }, 3), true);

  const stats = {
    agentName: "coder",
    sessionId: "session-2",
    runId: 3,
    stats: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, calls: 1 },
  };
  assert.equal(stats.stats.calls, 1);
  assert.equal(stats.sessionId, "session-2");
});

test("runtime errors are normalized without stringifying objects", () => {
  assert.equal(formatRuntimeError(new Error("failed")), "failed");
  assert.equal(formatRuntimeError({ message: "rejected" }), "rejected");
  assert.equal(formatRuntimeError("plain"), "plain");
  assert.equal(formatRuntimeError(null), "Unknown error");
});

test("thinking content is extracted and updated during streaming", () => {
  let state = event(INITIAL_CHAT_STATE, { type: "agent_start" });
  state = event(state, {
    type: "message_start",
    message: {
      role: "assistant",
      content: [{ type: "thinking", thinking: "正在思考..." }],
    },
  });
  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0]?.thinking, "正在思考...");

  state = event(state, {
    type: "message_update",
    message: {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "正在思考...想通了" },
        { type: "text", text: "你好！" },
      ],
    },
  });
  assert.equal(state.entries[0]?.thinking, "正在思考...想通了");
  assert.equal(state.entries[0]?.text, "你好！");
});

test("tool execution preserves toolArgs and toolDetails across lifecycle", () => {
  let state = event(INITIAL_CHAT_STATE, {
    type: "tool_execution_start",
    toolCallId: "call-edit-1",
    toolName: "edit",
    args: { path: "src/main.rs", edits: [{ oldText: "a", newText: "b" }] },
  });
  assert.deepEqual(state.entries[0]?.toolArgs, {
    path: "src/main.rs",
    edits: [{ oldText: "a", newText: "b" }],
  });

  state = event(state, {
    type: "tool_execution_end",
    toolCallId: "call-edit-1",
    toolName: "edit",
    result: {
      content: [{ type: "text", text: "已修改" }],
      details: { diff: "@@ -1 +1 @@\n-a\n+b", firstChangedLine: 1 },
    },
    isError: false,
  });
  assert.deepEqual(state.entries[0]?.toolArgs, {
    path: "src/main.rs",
    edits: [{ oldText: "a", newText: "b" }],
  });
  assert.deepEqual(state.entries[0]?.toolDetails, {
    diff: "@@ -1 +1 @@\n-a\n+b",
    firstChangedLine: 1,
  });
});


test("compaction events produce a single system entry with collapsible summary", () => {
  let state = chatReducer(INITIAL_CHAT_STATE, {
    type: "submit_user",
    key: "user-local",
    text: "开始干活",
  });

  state = event(state, { type: "compaction_start" });
  assert.equal(state.running, true);
  const pendingKey = state.activeCompactionKey;
  assert.ok(pendingKey);
  assert.equal(state.entries.at(-1)?.kind, "compaction");
  assert.equal(state.entries.at(-1)?.text, "♻ Compacting context…");

  state = event(state, { type: "compaction_end", summary: "## 摘要\n- 修好了 bug", replaced: 12 });
  assert.equal(state.activeCompactionKey, null);
  // 进行中条目被原位替换，而不是追加第二条
  assert.equal(state.entries.filter((entry) => entry.kind === "compaction").length, 1);
  assert.equal(state.entries.at(-1)?.text, "♻ Compacted context: 12 older messages merged into the summary");
  assert.equal(state.entries.at(-1)?.summary, "## 摘要\n- 修好了 bug");

  // agent_end 清理压缩态
  state = event(state, { type: "agent_end" });
  assert.equal(state.activeCompactionKey, null);
  assert.equal(state.running, false);
});

test("agent edit compaction renders an edit entry with its note", () => {
  let state = chatReducer(INITIAL_CHAT_STATE, {
    type: "submit_user",
    key: "user-local",
    text: "开始干活",
  });
  state = event(state, { type: "compaction_start" });
  state = event(state, {
    type: "compaction_end",
    summary: "cleared build log",
    replaced: 4,
    strategy: "agent-edit",
    tokensBefore: 1000,
    tokensAfter: 600,
  });
  assert.equal(
    state.entries.at(-1)?.text,
    "✂ Edited context: 4 item(s) cleared or removed: 1.0k → 600 tok (about 60% retained)",
  );
  assert.equal(state.entries.at(-1)?.summary, "cleared build log");
});

test("rehydration with a retry notice acknowledges persisted messages once and keeps live entry keys", () => {
  let state = chatReducer(INITIAL_CHAT_STATE, { type: "hydrate", messages: [{ role: "user", content: "history" }], stats: null, running: false });
  state = chatReducer(state, { type: "submit_user", key: "new-user", text: "new" });
  state = event(state, { type: "retry_start", attempt: 1, maxAttempts: 3, delayMs: 10, cause: "fixture" });
  state = event(state, { type: "message_end", message: assistantMessage("reply", "stop") });
  state = event(state, { type: "agent_end" });
  const replyKey = state.entries.find(entry => entry.text === "reply")!.key;
  const messages: MessageView[] = [{ role: "user", content: "history" }, { role: "user", content: "new" }, assistantMessage("reply", "stop")];
  state = chatReducer(state, { type: "hydrate", messages, stats: null, running: false });
  state = chatReducer(state, { type: "hydrate", messages, stats: null, running: false });
  assert.deepEqual(state.entries.filter(entry => !entry.kind).map(entry => entry.text), ["history", "new", "reply"]);
  assert.equal(state.entries.find(entry => entry.text === "reply")!.key, replyKey);
  assert.equal(state.entries.find(entry => entry.text === "new")!.key, "new-user");
  assert.equal(state.entries[2]?.kind, "retry");
});

test("repeated hydration keeps earlier run notices before later turns and preserves tool details", () => {
  let state = chatReducer(INITIAL_CHAT_STATE, {
    type: "hydrate", messages: [{ role: "user", content: "history" }], stats: null, running: false,
  });
  state = chatReducer(state, { type: "submit_user", key: "stopped-user", text: "stop this run" });
  state = event(state, { type: "message_end", message: assistantMessage("interrupted", "aborted") });
  state = event(state, { type: "agent_end" });
  state = chatReducer(state, { type: "submit_user", key: "next-user", text: "next run" });
  state = event(state, { type: "tool_execution_start", toolCallId: "read-next", toolName: "read", args: { path: "README.md" } });
  state = event(state, {
    type: "tool_execution_end", toolCallId: "read-next", toolName: "read",
    result: { content: [{ type: "text", text: "read result" }], details: { path: "README.md" } }, isError: false,
  });
  state = event(state, { type: "retry_start", attempt: 1, maxAttempts: 3, delayMs: 10, cause: "fixture" });
  state = event(state, { type: "message_end", message: assistantMessage("completed", "stop") });
  state = event(state, { type: "agent_end" });
  const keys = state.entries.map(entry => entry.key);
  const messages: MessageView[] = [
    { role: "user", content: "history" },
    { role: "user", content: "stop this run" },
    { role: "user", content: "next run" },
    { role: "toolResult", toolCallId: "read-next", toolName: "read", content: "read result" },
    assistantMessage("completed", "stop"),
  ];
  for (let pass = 0; pass < 3; pass += 1) {
    state = chatReducer(state, { type: "hydrate", messages, stats: null, running: false });
    assert.deepEqual(state.entries.map(entry => entry.key), keys);
    assert.deepEqual(state.entries.filter(entry => !entry.kind).map(entry => entry.text),
      ["history", "stop this run", "interrupted", "next run", "read result", "completed"]);
    assert.equal(state.entries[5]?.kind, "retry");
    assert.deepEqual(state.entries.find(entry => entry.toolCallId === "read-next")?.toolArgs, { path: "README.md" });
    assert.deepEqual(state.entries.find(entry => entry.toolCallId === "read-next")?.toolDetails, { path: "README.md" });
  }
});

test("agent end does not duplicate assistant message with tool calls", () => {
  let state = chatReducer(INITIAL_CHAT_STATE, {
    type: "submit_user",
    key: "user-1",
    text: "run tool",
  });

  const toolMessage: MessageView = {
    role: "assistant",
    content: [
      { type: "text", text: "依赖图已拿到。接下来统计每个 crate 的代码量..." },
      { type: "toolCall", id: "call-1", name: "bash", arguments: {} },
    ],
    stopReason: "toolUse",
  };

  state = event(state, { type: "message_start", message: toolMessage });
  state = event(state, { type: "message_end", message: toolMessage });

  const finalMessage: MessageView = {
    role: "assistant",
    content: [{ type: "text", text: "quant 工作区统计报告" }],
    stopReason: "stop",
  };

  state = event(state, { type: "message_start", message: finalMessage });
  state = event(state, { type: "message_end", message: finalMessage });

  assert.deepEqual(
    state.entries.map((e) => e.text),
    [
      "run tool",
      "依赖图已拿到。接下来统计每个 crate 的代码量...",
      "quant 工作区统计报告",
    ],
  );

  // agent_end 带回本轮全部 messages，不应产生末尾幽灵重复条目
  state = event(state, {
    type: "agent_end",
    messages: [toolMessage, finalMessage],
  });

  assert.deepEqual(
    state.entries.map((e) => e.text),
    [
      "run tool",
      "依赖图已拿到。接下来统计每个 crate 的代码量...",
      "quant 工作区统计报告",
    ],
  );
});

test("classifyChatError correctly identifies all error categories with actionable suggestions", async () => {
  const { classifyChatError } = await import("../src/chat/chat-errors.ts");

  // 用户主动中止
  const aborted = classifyChatError({ status: "aborted", text: "■ 已中止" });
  assert.equal(aborted.category, "aborted");
  assert.equal(aborted.badge, "已中止");

  // 认证与 API Key
  const auth1 = classifyChatError({ errorMessage: "401 Unauthorized: Invalid API Key" });
  assert.equal(auth1.category, "auth");
  assert.equal(auth1.badge, "认证异常");
  assert.ok(auth1.suggestion?.includes("设置 → 模型服务"));

  const auth2 = classifyChatError({ errorMessage: "ProviderError::InvalidAuthentication" });
  assert.equal(auth2.category, "auth");

  // 频率与配额限制
  const rateLimit = classifyChatError({ errorMessage: "429 Too Many Requests: Rate limit exceeded for model" });
  assert.equal(rateLimit.category, "rate_limit");
  assert.equal(rateLimit.badge, "频率限制");
  assert.ok(rateLimit.suggestion?.includes("稍候片刻"));

  const quota = classifyChatError({ errorMessage: "insufficient_quota: 账户余额已耗尽" });
  assert.equal(quota.category, "quota");

  // 上下文超限
  const context = classifyChatError({ errorMessage: "maximum context length is 128000 tokens, but prompt had 135000" });
  assert.equal(context.category, "context_overflow");
  assert.equal(context.badge, "上下文超限");
  assert.ok(context.suggestion?.includes("会话压缩"));

  // 协议不匹配
  const protocol = classifyChatError({ errorMessage: "ModelProtocolUnsupported: Anthropic / OpenAI 两种协议均已尝试" });
  assert.equal(protocol.category, "protocol");
  assert.equal(protocol.badge, "协议错误");
  assert.ok(protocol.suggestion?.includes("自动"));

  // 沙箱拒绝
  const permission = classifyChatError({ errorMessage: "命令被沙箱拒绝：write outside workspace" });
  assert.equal(permission.category, "permission");
  assert.equal(permission.badge, "沙箱拒绝");

  // 网络超时与中断
  const timeout = classifyChatError({ errorMessage: "请求超时（timeout after 30s）：流提前结束" });
  assert.equal(timeout.category, "network");
  assert.equal(timeout.badge, "连接异常");
  assert.ok(timeout.suggestion?.includes("代理"));

  // 通用错误
  const generic = classifyChatError({ errorMessage: "500 Internal Server Error in backend cluster" });
  assert.equal(generic.category, "generic");
  assert.equal(generic.badge, "运行错误");
});

test("rig stream truncation and Chinese idle timeout are classified as transport errors", async () => {
  const { classifyChatError } = await import("../src/chat/chat-errors.ts");
  for (const errorMessage of [
    "流错误: ResponseError: the reply ended before the provider ended it（已输出部分内容，未自动重试）",
    "请求超时：300 秒内没有新的响应数据，已中止本轮请求（已输出部分内容，未自动重试）",
  ]) {
    for (const locale of ["zh", "en"] as const) {
      const info = classifyChatError({ errorMessage, stopReason: "error" }, locale);
      assert.equal(info.category, "network");
      assert.ok(info.suggestion);
    }
  }
});

test("extractAssistantContentAndError separates prose and error states cleanly", async () => {
  const { extractAssistantContentAndError } = await import("../src/chat/chat-errors.ts");

  // 1. 正常正文，无错误
  const normal = extractAssistantContentAndError({
    text: "这是生成的回答",
  });
  assert.equal(normal.cleanText, "这是生成的回答");
  assert.equal(normal.errorInfo, null);

  // 2. 纯错误文本
  const pureError = extractAssistantContentAndError({
    text: "⚠ 401 Unauthorized",
    status: "error",
    errorMessage: "401 Unauthorized",
  });
  assert.equal(pureError.cleanText, "");
  assert.equal(pureError.errorInfo?.category, "auth");

  // 3. 半截正文 + 中止标记
  const partialAborted = extractAssistantContentAndError({
    text: "代码实现如下：\n```ts\nconst x = 1;\n```\n■ 已中止",
    status: "aborted",
    stopReason: "aborted",
  });
  assert.equal(partialAborted.cleanText, "代码实现如下：\n```ts\nconst x = 1;\n```");
  assert.equal(partialAborted.errorInfo?.category, "aborted");

  // 4. 纯中止
  const pureAborted = extractAssistantContentAndError({
    text: "■ 已中止",
    status: "aborted",
  });
  assert.equal(pureAborted.cleanText, "");
  assert.equal(pureAborted.errorInfo?.category, "aborted");

  // 5. 输出部分正文后遭遇网络超时
  const partialNetworkError = extractAssistantContentAndError({
    text: "第一步先解析 AST：",
    status: "error",
    errorMessage: "流提前结束：未收到结束帧（连接被中断）",
  });
  assert.equal(partialNetworkError.cleanText, "第一步先解析 AST：");
  assert.equal(partialNetworkError.errorInfo?.category, "network");

  const warningProse = extractAssistantContentAndError({
    text: "⚠ 这里是已经生成的警告正文", status: "error", errorMessage: "流提前结束",
  });
  assert.equal(warningProse.cleanText, "⚠ 这里是已经生成的警告正文");
});




test("backend error kinds override text guesses and legacy fallback avoids ambiguous parameter names", async () => {
  const { classifyChatError, extractAssistantContentAndError } = await import("../src/chat/chat-errors.ts");
  assert.equal(classifyChatError({ errorKind: "generic", errorMessage: "context_length_exceeded" }).category, "generic");
  assert.equal(classifyChatError({ errorKind: "quota", errorMessage: "429 too many requests" }).category, "quota");
  assert.equal(classifyChatError({ errorKind: "auth", errorMessage: "opaque provider failure" }).category, "auth");
  for (const errorMessage of ["max_tokens must be positive", "invalid request at offset 429", "api key field in invalid payload", "上下文转换错误"]) {
    assert.equal(classifyChatError({ errorMessage }).category, "generic", errorMessage);
  }
  const { entryFromMessage } = await import("../src/chat-runtime.ts");
  const entry = entryFromMessage({ role: "assistant", content: "partial response", stopReason: "error",
    errorMessage: "opaque", errorKind: "network" }, "typed-error");
  const result = extractAssistantContentAndError(entry);
  assert.equal(result.cleanText, "partial response");
  assert.equal(result.errorInfo?.category, "network");
  assert.equal(classifyChatError({ stopReason: "aborted", errorKind: "network" }).category, "aborted");
});

test("compaction failures and interrupted runs clear the pending state", () => {
  let state = event(INITIAL_CHAT_STATE, { type: "compaction_start" });
  const key = state.activeCompactionKey;
  state = event(state, { type: "compaction_failed", message: "summary request failed" });
  assert.equal(state.activeCompactionKey, null);
  assert.equal(state.entries.at(-1)?.key, key);
  assert.equal(state.entries.at(-1)?.status, "error");
  assert.equal(state.entries.at(-1)?.errorMessage, "summary request failed");
  assert.equal(state.entries.at(-1)?.transient, false);
  state = event(state, { type: "agent_end" });
  assert.equal(state.running, false);
  assert.equal(state.entries.filter(entry => entry.kind === "compaction").length, 1);

  let interrupted = event(INITIAL_CHAT_STATE, { type: "compaction_start" });
  interrupted = event(interrupted, { type: "agent_end" });
  assert.equal(interrupted.entries.at(-1)?.text, "Compaction incomplete");
  assert.equal(interrupted.entries.at(-1)?.transient, false);
  assert.equal(interrupted.activeCompactionKey, null);
});

test("hydration preserves active compaction while running and clears it when idle", () => {
  let state = event(INITIAL_CHAT_STATE, { type: "compaction_start" });
  const key = state.activeCompactionKey;
  state = chatReducer(state, { type: "hydrate", messages: [], stats: null, running: true });
  assert.equal(state.activeCompactionKey, key);
  state = event(state, { type: "compaction_end", summary: "summary", replaced: 2 });
  assert.equal(state.entries.filter(entry => entry.kind === "compaction").length, 1);
  let interrupted = event(INITIAL_CHAT_STATE, { type: "compaction_start" });
  interrupted = chatReducer(interrupted, { type: "hydrate", messages: [], stats: null, running: false });
  assert.equal(interrupted.activeCompactionKey, null);
  assert.equal(interrupted.entries.at(-1)?.transient, false);
});

test("MCP tool results keep image parts and use server / tool chip names", () => {
  let state = event(INITIAL_CHAT_STATE, {
    type: "tool_execution_start",
    toolCallId: "m1",
    toolName: "mcp__filesystem__read_file",
  });
  state = event(state, {
    type: "tool_execution_end",
    toolCallId: "m1",
    toolName: "mcp__filesystem__read_file",
    isError: false,
    result: {
      content: [
        { type: "text", text: "screenshot" },
        { type: "image", data: "AAAA", mimeType: "image/png" },
      ],
    },
  });
  const entry = state.entries.find(candidate => candidate.toolCallId === "m1");
  assert.equal(entry?.toolImages?.length, 1);
  assert.equal(entry?.toolImages?.[0]?.mimeType, "image/png");
  const chips = groupChatBlocks(state.entries).flatMap(block => block.kind === "chips" ? block.chips : []);
  assert.equal(chips[0]?.name, "filesystem / read_file");
});

test("hydrated tool results keep image parts", () => {
  const messages: MessageView[] = [
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "m2", name: "mcp__srv__shot", arguments: {} }],
      stopReason: "toolUse",
    },
    {
      role: "toolResult",
      toolCallId: "m2",
      toolName: "mcp__srv__shot",
      content: [
        { type: "text", text: "shot" },
        { type: "image", data: "BBBB", mimeType: "image/jpeg" },
      ],
    },
  ];
  const state = chatReducer(INITIAL_CHAT_STATE, { type: "hydrate", messages, stats: null, running: false });
  const entry = state.entries.find(candidate => candidate.role === "toolResult");
  assert.deepEqual(entry?.toolImages, [{ data: "BBBB", mimeType: "image/jpeg" }]);
});
