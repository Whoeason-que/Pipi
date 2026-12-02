// dev mock 的会话仿真：消息历史、conversation、事件、队列与运行脚本。
import type { PermissionMode, PromptQueueSnapshot, SessionCommitView } from "../types";
import { demoAgent, demoPeer, demoSkillLibrary, initialDemoMessages, peerDemoMessages } from "./fixtures.ts";
import { sessionKey } from "../session-key.ts";

export const runningDemoSessionId = "1790000000000-running-demo";
export const subagentDemoSessionId = "1790000000200-subagent-demo";
export const demoParentSessions = new Map<string, string>([[subagentDemoSessionId, runningDemoSessionId]]);
export const initialDemoSessionId = "1730000000000-abc123";
export const forkDemoSessionId = "1730000001000-fork-demo";
export const secondForkDemoSessionId = "1730000002000-fork-demo";
export const legacyDemoSessionId = "1729990000000-def456";
export const peerDemoSessionId = "1729980000000-ghi789";

/** 第二个演示 Agent：用来演示「两个 Agent 各跑一轮」（运行态是按 Agent 的集合）。 */
export interface DemoAgentState {
  histories: Map<string, Array<Record<string, unknown>>>;
  titles: Map<string, string>;
  archivedSessions: Map<string, Array<Record<string, unknown>>>;
}

export function seedDemoState(
  seeds: Array<[string, string, Array<Record<string, unknown>>]>,
): DemoAgentState {
  const histories = new Map<string, Array<Record<string, unknown>>>();
  const titles = new Map<string, string>();
  for (const [id, title, messages] of seeds) {
    titles.set(id, title);
    histories.set(id, messages);
  }
  return { histories, titles, archivedSessions: new Map() };
}

export let demoSessionCounter = 0;

export const demoStates = new Map<string, DemoAgentState>([
  [
    demoAgent.name,
    seedDemoState([
      [runningDemoSessionId, "发送控件演示", [
        { role: "user", content: "帮我梳理这个项目的结构。", timestamp: Date.now() - 60000 },
        { role: "assistant", content: [{ type: "text", text: "我正在检查项目文件。你可以排队发送下一条消息，或立即引导当前任务。\n\n这是浏览器开发模式中的模拟运行，不会调用模型。" }], timestamp: Date.now() - 30000 },
      ]],
      [subagentDemoSessionId, "扫描 src/ 组件依赖", [
        { role: "user", content: "扫描 src/ 组件的依赖关系，列出循环引用。", timestamp: Date.now() - 20000 },
        { role: "assistant", content: [{ type: "text", text: "正在读取 src/ 下的文件，先确认入口与共享组件。" }], timestamp: Date.now() - 15000 },
      ]],
      [initialDemoSessionId, "帮我看看这个项目的结构", initialDemoMessages],
      [forkDemoSessionId, "从项目结构继续分析前端", [
        ...initialDemoMessages,
        { role: "user", content: "继续分析前端组件。", timestamp: Date.now() - 120000 },
        { role: "assistant", content: [{ type: "text", text: "我会从 src/ 的入口和会话组件开始。" }], timestamp: Date.now() - 110000 },
      ]],
      [secondForkDemoSessionId, "从项目结构继续分析 Rust", [
        ...initialDemoMessages,
        { role: "user", content: "继续分析 Rust 核心。", timestamp: Date.now() - 100000 },
        { role: "assistant", content: [{ type: "text", text: "我会从 crates/ 的分层开始。" }], timestamp: Date.now() - 90000 },
      ]],
      [
        legacyDemoSessionId,
        "把 README 翻译成英文",
        [
          { role: "user", content: "把 README 翻译成英文", timestamp: 0 },
          { role: "assistant", content: [{ type: "text", text: "好的，我会先读取 README。" }], timestamp: 0 },
        ],
      ],
    ]),
  ],
  [
    demoPeer.name,
    seedDemoState([[peerDemoSessionId, "审查一下 src/ 的组件拆分", peerDemoMessages]]),
  ],
]);

/** 取（必要时新建）某个 Agent 的账本。 */
export function stateFor(agentName: string): DemoAgentState {
  const existing = demoStates.get(agentName);
  if (existing) return existing;
  const created = seedDemoState([]);
  demoStates.set(agentName, created);
  return created;
}

/** 一条**打开中**的会话 —— 与核心同构：同一个 Agent 可以同时开多条，各自独立运行。 */
export interface DemoConversation {
  agentName: string;
  sessionId: string;
  temporary: boolean;
  messages: Array<Record<string, unknown>>;
  running: boolean;
  runId: number;
  runTimer: ReturnType<typeof setTimeout> | null;
  queue: PromptQueueSnapshot;
  queuedImages?: Map<string, Array<{ data: string; mimeType: string }>>;
  queueTimer?: ReturnType<typeof setTimeout>;
  /** 下一轮生效的会话权限；null = 跟随 Agent 默认。 */
  permissionMode: PermissionMode | null;
  /** 当前这一轮实际使用的权限（运行结束后清空，与核心的 session_info 一致）。 */
  activePermissionMode: PermissionMode | null;
  permissionRevision: number;
}

export const demoConversations = new Map<string, DemoConversation>();

/** 打开（必要时按历史装载）一条会话；已打开则原样返回。 */
export function openConversation(agentName: string, sessionId: string): DemoConversation {
  const key = sessionKey(agentName, sessionId);
  const existing = demoConversations.get(key);
  if (existing) return existing;
  const state = stateFor(agentName);
  const messages = state.histories.get(sessionId) ?? [];
  state.histories.set(sessionId, messages);
  const conversation: DemoConversation = {
    agentName,
    sessionId,
    temporary: false,
    messages,
    running: false,
    runId: 0,
    runTimer: null,
    queue: { revision: 0, paused: false, error: null, messages: [] },
    permissionMode: null,
    activePermissionMode: null,
    permissionRevision: 0,
  };
  demoConversations.set(key, conversation);
  return conversation;
}

// 让 session_infos 在首次打开界面前就能发现这条模拟运行。
export const runningDemoConversation = openConversation(demoAgent.name, runningDemoSessionId);
runningDemoConversation.running = true;
runningDemoConversation.runId = 1;

// 一条挂在「发送控件演示」下的子运行，用于演示右侧栏的 Subagent 预览。
export const subagentDemoConversation = openConversation(demoAgent.name, subagentDemoSessionId);
subagentDemoConversation.running = true;
subagentDemoConversation.runId = 1;

/** 设置工作台的临时测试会话：只进打开中 map，不进入 histories / 会话列表。 */
export function createTestConversation(agentName: string): DemoConversation {
  demoSessionCounter += 1;
  const sessionId = `test-demo-${demoSessionCounter}-${Date.now().toString(36)}`;
  const conversation: DemoConversation = {
    agentName,
    sessionId,
    temporary: true,
    messages: [],
    running: false,
    runId: 0,
    runTimer: null,
    queue: { revision: 0, paused: false, error: null, messages: [] },
    permissionMode: null,
    activePermissionMode: null,
    permissionRevision: 0,
  };
  demoConversations.set(sessionKey(agentName, sessionId), conversation);
  return conversation;
}

export function testConversationOf(agentName: string): DemoConversation | undefined {
  return [...demoConversations.values()].find(
    (conversation) => conversation.agentName === agentName && conversation.temporary,
  );
}

/** 取一条已打开的会话（没打开返回 undefined）。 */
export function conversationOf(agentName: string, sessionId: string): DemoConversation | undefined {
  return demoConversations.get(sessionKey(agentName, sessionId));
}

/** SessionInfo 的演示同构：active 只在运行中暴露，与核心 session_info_of 一致。 */
export function demoSessionInfo(conversation: DemoConversation) {
  return {
    agentName: conversation.agentName,
    sessionId: conversation.sessionId,
    temporary: conversation.temporary,
    running: conversation.running,
    runId: conversation.runId,
    permissionMode: conversation.permissionMode,
    activePermissionMode: conversation.running ? conversation.activePermissionMode : null,
    permissionRevision: conversation.permissionRevision,
  };
}

/** 新建一条会话（还没发消息的「新会话」也算）。 */
export function createConversation(agentName: string): DemoConversation {
  const state = stateFor(agentName);
  demoSessionCounter += 1;
  const sessionId = `demo-session-${demoSessionCounter}-${Date.now().toString(36)}`;
  state.histories.set(sessionId, []);
  return openConversation(agentName, sessionId);
}

export interface DevEvent {
  payload: unknown;
}

export type DevEventListener = (event: DevEvent) => void;

export const devListeners = new Map<string, Set<DevEventListener>>();
// 归档演示状态：Agent 可被「归档/恢复/删除」，在内存里挪动。
// deleted 与 archived 分开：删除是永久消失（对应真实后端删目录），
// 归档后仍可恢复（对应真实后端从 .archive 移回）。
export const demoAgentArchived = new Set<string>();
export const demoAgentDeleted = new Set<string>();

export function emitDevEvent(name: string, payload: unknown): void {
  devListeners.get(name)?.forEach((listener) => listener({ payload }));
}

export function emitDemoAgentEvent(conversation: DemoConversation, event: unknown): void {
  emitDevEvent("agent-event", {
    agentName: conversation.agentName,
    sessionId: conversation.sessionId,
    runId: conversation.runId,
    event,
  });
}

export function listenDevEvent(name: string, listener: DevEventListener): () => void {
  const listeners = devListeners.get(name) ?? new Set<DevEventListener>();
  listeners.add(listener);
  devListeners.set(name, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) devListeners.delete(name);
  };
}

export function publishDemoQueue(conversation: DemoConversation) {
  conversation.queue.revision += 1;
  const payload = { agentName: conversation.agentName, sessionId: conversation.sessionId, runId: conversation.runId,
    queue: { ...conversation.queue, messages: [...conversation.queue.messages] } };
  emitDevEvent("prompt-queue", payload);
  return payload;
}
export function scheduleDemoQueue(conversation: DemoConversation) {
  if (conversation.queueTimer) clearTimeout(conversation.queueTimer);
  if (conversation.queue.paused || !conversation.queue.messages.length) return;
  conversation.queueTimer = setTimeout(() => {
    if (conversation.running) { scheduleDemoQueue(conversation); return; }
    const index = conversation.queue.messages.findIndex(message => message.sendAt <= Date.now());
    if (index < 0) { scheduleDemoQueue(conversation); return; }
    const [message] = conversation.queue.messages.splice(index, 1);
    publishDemoQueue(conversation);
    const images = conversation.queuedImages?.get(message.id) ?? [];
    conversation.queuedImages?.delete(message.id);
    startDemoRun(conversation, message.text, images);
  }, 200);
}

export function startDemoRun(conversation: DemoConversation, prompt: string, images: Array<{ data: string; mimeType: string }> = []): void {
  const state = stateFor(conversation.agentName);
  if (conversation.runTimer) clearTimeout(conversation.runTimer);
  conversation.runId += 1;
  conversation.running = true;
  // 与核心同构：每轮开跑时把当前权限快照成 active，运行中再改只影响下一轮。
  conversation.activePermissionMode = conversation.permissionMode;
  if (!conversation.temporary) {
    state.titles.set(
      conversation.sessionId,
      state.titles.get(conversation.sessionId) ?? prompt,
    );
  }
  const userMessage = { role: "user", content: images.length ? [{ type: "text", text: prompt }, ...images.map(image => ({ type: "image", ...image }))] : prompt, timestamp: Date.now() };
  conversation.messages.push(userMessage);

  // 演示剧本：thinking → bash（成功）→ thinking → bash（失败）→ 正文，
  // 覆盖标签行折叠、同名计数（thinking ×2 / bash ×2）与失败标红。
  const call1 = `call-demo-${conversation.runId}-1`;
  const call2 = `call-demo-${conversation.runId}-2`;
  const thinking1 = "先确认一下项目结构，再决定改哪里。";
  const thinking2 = "README 里应该有构建命令，直接读一下。";
  const toolCallBlock = (id: string, command: string) => ({
    type: "toolCall" as const,
    id,
    name: "bash",
    arguments: { command },
  });
  const toolResult = (id: string, text: string, isError = false) => ({
    role: "toolResult",
    toolName: "bash",
    toolCallId: id,
    content: [{ type: "toolResultText", text }],
    isError,
    timestamp: Date.now(),
  });
  const response = {
    role: "assistant",
    content: [{
      type: "text",
      text: `我已收到：${prompt}\n\n演示模式：工具调用与思考已折叠为正文上方的标签，悬浮可预览、点击固定到右侧「调用详情」。`,
    }],
    usage: { input: 60, output: 32, cacheRead: 440, cacheWrite: 0, totalTokens: 532 },
    stopReason: "stop",
    timestamp: Date.now(),
    durationMs: 320,
  };

  const steps: Array<() => void> = [
    () => {
      emitDemoAgentEvent(conversation, { type: "agent_start" });
      emitDemoAgentEvent(conversation, { type: "message_start", message: userMessage });
      emitDemoAgentEvent(conversation, { type: "message_end", message: userMessage });
    },
    // 第 1 条助手消息：thinking + bash 调用
    () => emitDemoAgentEvent(conversation, { type: "message_start", message: { role: "assistant", content: [], timestamp: Date.now() } }),
    () => emitDemoAgentEvent(conversation, {
      type: "message_update",
      message: { role: "assistant", content: [{ type: "thinking", thinking: thinking1 }] },
    }),
    () => emitDemoAgentEvent(conversation, {
      type: "message_update",
      message: { role: "assistant", content: [{ type: "thinking", thinking: thinking1 }, toolCallBlock(call1, "ls -la")] },
    }),
    () => emitDemoAgentEvent(conversation, {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "thinking", thinking: thinking1 }, toolCallBlock(call1, "ls -la")], stopReason: "toolUse", timestamp: Date.now() },
    }),
    // 第 1 次 bash：运行中 → 部分输出 → 完成
    () => emitDemoAgentEvent(conversation, { type: "tool_execution_start", toolCallId: call1, toolName: "bash", args: { command: "ls -la" } }),
    () => emitDemoAgentEvent(conversation, {
      type: "tool_execution_update",
      toolCallId: call1,
      toolName: "bash",
      partial: { content: [{ type: "text", text: "total 24\ndrwxr-xr-x  src" }] },
    }),
    () => emitDemoAgentEvent(conversation, {
      type: "tool_execution_end",
      toolCallId: call1,
      toolName: "bash",
      result: { content: [{ type: "text", text: "README.md\nsrc/\ncrates/\npackage.json" }] },
      isError: false,
    }),
    () => emitDemoAgentEvent(conversation, { type: "message_start", message: toolResult(call1, "README.md\nsrc/\ncrates/\npackage.json") }),
    () => emitDemoAgentEvent(conversation, { type: "message_end", message: toolResult(call1, "README.md\nsrc/\ncrates/\npackage.json") }),
    // 第 2 条助手消息：thinking + 再次 bash（读取失败，验证失败标红）
    () => emitDemoAgentEvent(conversation, { type: "message_start", message: { role: "assistant", content: [], timestamp: Date.now() } }),
    () => emitDemoAgentEvent(conversation, {
      type: "message_update",
      message: { role: "assistant", content: [{ type: "thinking", thinking: thinking2 }, toolCallBlock(call2, "cat CONTRIBUTING.md")] },
    }),
    () => emitDemoAgentEvent(conversation, {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "thinking", thinking: thinking2 }, toolCallBlock(call2, "cat CONTRIBUTING.md")], stopReason: "toolUse", timestamp: Date.now() },
    }),
    () => emitDemoAgentEvent(conversation, { type: "tool_execution_start", toolCallId: call2, toolName: "bash", args: { command: "cat CONTRIBUTING.md" } }),
    () => emitDemoAgentEvent(conversation, {
      type: "tool_execution_end",
      toolCallId: call2,
      toolName: "bash",
      result: { content: [{ type: "text", text: "cat: CONTRIBUTING.md: No such file or directory" }] },
      isError: true,
    }),
    () => emitDemoAgentEvent(conversation, {
      type: "message_start",
      message: { ...toolResult(call2, "cat: CONTRIBUTING.md: No such file or directory", true), isError: true },
    }),
    () => emitDemoAgentEvent(conversation, {
      type: "message_end",
      message: { ...toolResult(call2, "cat: CONTRIBUTING.md: No such file or directory", true), isError: true },
    }),
    // 重试演示：助手刚开始吐工具调用就断流 → 核心重发整轮（前端丢弃半截条目、
    // 只留一行「重试中」提示，正是 Q 会话里实测的那种故障形态）
    () => emitDemoAgentEvent(conversation, { type: "message_start", message: { role: "assistant", content: [], timestamp: Date.now() } }),
    () => emitDemoAgentEvent(conversation, {
      type: "message_update",
      message: {
        role: "assistant",
        content: [toolCallBlock(`call-demo-${conversation.runId}-3`, "cat CONTRIBUTING.md")],
      },
    }),
    () => emitDemoAgentEvent(conversation, {
      type: "retry_start",
      attempt: 1,
      maxAttempts: 3,
      delayMs: 2000,
      cause: "流错误: tool call `bash` arrived with malformed JSON input（参数被截断）",
    }),
    // 第 3 条助手消息：正文回复（正文出现即断开标签行）
    () => emitDemoAgentEvent(conversation, { type: "message_start", message: { role: "assistant", content: [], timestamp: Date.now() } }),
    () => emitDemoAgentEvent(conversation, {
      type: "message_update",
      message: { ...response, content: [{ type: "text", text: `我已收到：${prompt}\n\n` }] },
    }),
    () => emitDemoAgentEvent(conversation, { type: "message_update", message: response }),
    () => emitDemoAgentEvent(conversation, { type: "message_end", message: response }),
    () => {
      conversation.messages.push(response);
      emitDevEvent("session-stats", {
        agentName: conversation.agentName,
        sessionId: conversation.sessionId,
        runId: conversation.runId,
        stats: {
          input: 130,
          output: 176,
          cacheRead: 1100,
          cacheWrite: 0,
          calls: 3,
          avgTps: 51.2,
          avgLatencyS: 1.8,
          cacheHitPct: 88.0,
          contextUsed: 500,
          contextMax: 200000,
          contextPercent: 0,
        },
      });
    },
    () => emitDemoAgentEvent(conversation, { type: "agent_end", messages: [response] }),
  ];

  let stepIndex = 0;
  const runNextStep = () => {
    if (stepIndex >= steps.length) {
      conversation.runTimer = null;
      conversation.running = false;
      conversation.activePermissionMode = null;
      scheduleDemoQueue(conversation);
      return;
    }
    steps[stepIndex]();
    stepIndex += 1;
    // 显式首响应延迟演示；仅开发模式，不调用真实模型。
    const delay = stepIndex === 1 && prompt.startsWith("[延迟演示]") ? 10_000 : 240;
    conversation.runTimer = setTimeout(runNextStep, delay);
  };
  conversation.runTimer = setTimeout(runNextStep, 120);
}


export const demoAgentSkillUse = new Map<string, Set<string>>([
  [demoAgent.name, new Set(["pdf"])],
  [demoPeer.name, new Set<string>()],
]);

export function demoAgentSkillsView(agentName: string): Record<string, unknown> {
  const use = demoAgentSkillUse.get(agentName) ?? new Set<string>();
  const declared = demoSkillLibrary
    .filter((skill) => use.has(String(skill.name)))
    .map((skill) => ({
      name: skill.name,
      description: skill.description,
      status: "ready",
      contentHash: skill.currentHash,
      source: skill.source,
      revision: (skill.versions as Array<Record<string, unknown>>)[0]?.revision ?? null,
      filter: null,
    }));
  const available = demoSkillLibrary
    .filter((skill) => !use.has(String(skill.name)))
    .map((skill) => ({
      name: skill.name,
      description: skill.description,
      contentHash: skill.currentHash,
      present: true,
      source: skill.source,
      sourceType: skill.sourceType,
      versionCount: (skill.versions as unknown[]).length,
    }));
  return {
    agentName,
    contractPath: `~/.pipi/agents/${agentName}/agent.toml`,
    lockPath: `~/.pipi/agents/${agentName}/agent.lock`,
    declaredBy: declared.length > 0 ? "agent" : null,
    declaredByPath: declared.length > 0 ? `~/.pipi/agents/${agentName}/agent.toml` : null,
    agentContractExists: declared.length > 0,
    declaresInProject: false,
    declared,
    available,
    only: null,
    exclude: null,
    sources: null,
    lockError: null,
  };
}

export function listDemoSessions(agentName: string): Array<Record<string, unknown>> {
  const state = stateFor(agentName);
  return [...state.histories.entries()]
    .filter(([, messages]) => messages.length > 0)
    .map(([id, messages]) => ({
      id,
      title: state.titles.get(id) ?? "Untitled session",
      messageCount: messages.length,
      startedAt: Number(id.split("-")[0]) || 0,
      lastActive: Number(id.split("-")[0]) || 0,
      ...(demoParentSessions.has(id) ? { parentSessionId: demoParentSessions.get(id) } : {}),
      ...(demoForkParent(id) ? { forkParentId: demoForkParent(id) } : {}),
    }));
}

export function demoForkParent(id: string): string | undefined {
  return [forkDemoSessionId, secondForkDemoSessionId].includes(id)
    ? initialDemoSessionId
    : undefined;
}

/** History tab 的演示数据：两条提交，tip 指向最新一轮。 */
export function demoSessionHistory(sessionId: string): SessionCommitView[] {
  const base = sessionId.replace(/[^a-zA-Z0-9]/g, "").slice(-8) || "demo";
  const now = Date.now();
  return [
    {
      id: `${base}tip`,
      parentId: `${base}root`,
      timestamp: now - 60_000,
      summary: "梳理项目入口与目录结构",
      turn: 2,
      entries: [
        { id: "1a2b3c4d", seq: 1, kind: "message" },
        { id: "2b3c4d5e", seq: 2, kind: "model_change" },
        { id: "3c4d5e6f", seq: 3, kind: "message" },
      ],
      isTip: true,
    },
    {
      id: `${base}root`,
      timestamp: now - 240_000,
      summary: "user: 帮我看看这个项目的结构",
      turn: 1,
      entries: [
        { id: "4d5e6f7a", seq: 1, kind: "message" },
        { id: "5e6f7a8b", seq: 2, kind: "compaction" },
      ],
      isTip: false,
    },
  ];
}

// 浏览器开发预览不读取宿主扩展；提供一套本地演示图标。
