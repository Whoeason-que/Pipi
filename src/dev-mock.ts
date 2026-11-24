// 仅开发环境生效：在普通浏览器（无 Tauri 后端）里提供最小 invoke 桩，
// 让前端 UI 可以脱离桌面壳独立开发调试。Tauri 生产构建不受影响。
import type { AgentDefinition, Settings, RemoteAccessStatus, PromptQueueSnapshot, SessionCommitView, PermissionMode } from "./types";
import type {
  AutomationDefinition,
  AutomationRevisionView,
  AutomationRun,
  AutomationView,
} from "./automation/types";
import type { ModelCatalog } from "./catalog";
import { sessionKey } from "./session-key.ts";
import { readStored } from "./storage.ts";
import { DEMO_WORKSPACE, demoFindWorkspaceFiles, demoWorkspaceChanges, demoWorkspaceDiff, demoWorkspaceFile, demoWorkspaceListing } from "./dev-workspace";
import { base64ToBytes, bytesToBase64 } from "./terminal/base64";

const demoAgent: AgentDefinition = {
  name: "demo-assistant",
  description: "浏览器演示模式的示例 Agent（真实 Agent 由桌面端读写 ~/.pipi/agents）",
  model: "",
  provider: null,
  workspace: DEMO_WORKSPACE,
  permissions: {
    tools: ["read", "write", "edit", "bash", "memory", "notebook"],
    sandbox: "workspace-write",
  },
  mcpServers: [{
    name: "filesystem",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", DEMO_WORKSPACE],
    env: {},
    enabled: true,
    sandbox: null,
    timeoutSeconds: 60,
    startupTimeoutSeconds: 20,
    parallelCalls: false,
  }],
  subagent: false,
  compactThresholdPercent: 75,
  systemPrompt: "both",
};

/** Browser-only terminal demo: a tiny echo shell with the real cursor protocol. */
interface DemoTerminal {
  id: string;
  workspace: string;
  shell: string;
  cols: number;
  rows: number;
  running: boolean;
  exitCode: number | null;
  createdAt: number;
  chunks: Uint8Array[];
  /** Unfinished command line; text arrives one keystroke at a time. */
  input: string;
}
const demoTerminals = new Map<string, DemoTerminal>();
let demoTicket = 0;
const demoEncoder = new TextEncoder();
const demoDecoder = new TextDecoder();

function demoTerminalSnapshot(terminal: DemoTerminal) {
  return {
    terminalId: terminal.id,
    workspace: terminal.workspace,
    shell: terminal.shell,
    cols: terminal.cols,
    rows: terminal.rows,
    running: terminal.running,
    exitCode: terminal.exitCode,
    createdAt: terminal.createdAt,
  };
}

function demoTerminalRead(terminal: DemoTerminal, afterSeq: number) {
  return {
    chunks: terminal.chunks
      .slice(afterSeq)
      .map((data, index) => ({ seq: afterSeq + index, data: bytesToBase64(data) })),
    nextSeq: terminal.chunks.length,
    truncated: false,
    running: terminal.running,
    exitCode: terminal.exitCode,
  };
}

const initialDemoMessages: Array<Record<string, unknown>> = [
  { role: "user", content: "帮我看看这个项目的结构", timestamp: Date.now() - 260000 },
  {
    role: "assistant",
    content: [{ type: "text", text: "我先用 bash 看一下目录。" }],
    usage: { input: 40, output: 48, cacheRead: 280, cacheWrite: 0, totalTokens: 368 },
    stopReason: "toolUse",
    timestamp: Date.now() - 240000,
    durationMs: 1900,
  },
  { role: "toolResult", toolCallId: "t1", toolName: "bash", content: [{ type: "text", text: "src/ README.md" }], isError: false, timestamp: Date.now() - 238000 },
  {
    role: "assistant",
    content: [{ type: "text", text: `项目结构很简洁，核心三块：

- **src/** — React + TS 前端（零 UI 框架）
- **crates/pipi/** — Tauri 薄壳，命令只做 IPC 转发
- **crates/pipi-core/** — 从 pi 移植的 Agent 内核

主循环的调用方式：

\`\`\`rust
let messages = run_agent_loop(
    vec![Message::user_text("hi")],
    context,
    config,
    emitter,
    abort,
).await;
\`\`\`

| 模块 | 职责 |
| --- | --- |
| agent_loop | 工具调用循环 |
| provider | rig 适配层 |

> 一切皆文件，配置即代码。详见 README。` }],
    usage: { input: 30, output: 96, cacheRead: 380, cacheWrite: 0, totalTokens: 506 },
    stopReason: "stop",
    timestamp: Date.now() - 230000,
    durationMs: 2600,
  },
];

const runningDemoSessionId = "1790000000000-running-demo";
const subagentDemoSessionId = "1790000000200-subagent-demo";
const demoParentSessions = new Map<string, string>([[subagentDemoSessionId, runningDemoSessionId]]);
const initialDemoSessionId = "1730000000000-abc123";
const forkDemoSessionId = "1730000001000-fork-demo";
const secondForkDemoSessionId = "1730000002000-fork-demo";
const legacyDemoSessionId = "1729990000000-def456";
const peerDemoSessionId = "1729980000000-ghi789";

/** 第二个演示 Agent：用来演示「两个 Agent 各跑一轮」（运行态是按 Agent 的集合）。 */
const demoPeer: AgentDefinition = {
  name: "demo-reviewer",
  description: "浏览器演示模式的第二个 Agent：演示多 Agent 并行运行",
  model: "",
  provider: null,
  workspace: null,
  permissions: {
    tools: ["read", "bash"],
    sandbox: "read-only",
  },
  mcpServers: [],
  subagent: true,
  compactThresholdPercent: 75,
  systemPrompt: "both",
};
const demoAgents = [demoAgent, demoPeer];

const peerDemoMessages: Array<Record<string, unknown>> = [
  { role: "user", content: "审查一下 src/ 的组件拆分", timestamp: Date.now() - 60000 },
  {
    role: "assistant",
    content: [{ type: "text", text: "读完了 src/：App.tsx 负责编排，chat/ChatView.tsx 是单会话视图。需要我把拆分建议写下来吗？" }],
    usage: { input: 20, output: 40, cacheRead: 120, cacheWrite: 0, totalTokens: 180 },
    stopReason: "stop",
    timestamp: Date.now() - 58000,
  },
];

/**
 * 每个 Agent 一份会话状态 —— 与核心同构：核心是「一个 Agent 一个会话槽 +
 * 一个运行守卫」，不同 Agent 可以各跑一轮，所以 mock 不能再用单份模块级状态。
 */
/** 每个 Agent 的账本：它名下有哪些会话（历史、标题、归档区）。 */
interface DemoAgentState {
  histories: Map<string, Array<Record<string, unknown>>>;
  titles: Map<string, string>;
  archivedSessions: Map<string, Array<Record<string, unknown>>>;
}

function seedDemoState(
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

let demoSessionCounter = 0;

const demoStates = new Map<string, DemoAgentState>([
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
function stateFor(agentName: string): DemoAgentState {
  const existing = demoStates.get(agentName);
  if (existing) return existing;
  const created = seedDemoState([]);
  demoStates.set(agentName, created);
  return created;
}

/** 一条**打开中**的会话 —— 与核心同构：同一个 Agent 可以同时开多条，各自独立运行。 */
interface DemoConversation {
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

const demoConversations = new Map<string, DemoConversation>();

/** 打开（必要时按历史装载）一条会话；已打开则原样返回。 */
function openConversation(agentName: string, sessionId: string): DemoConversation {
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
const runningDemoConversation = openConversation(demoAgent.name, runningDemoSessionId);
runningDemoConversation.running = true;
runningDemoConversation.runId = 1;

// 一条挂在「发送控件演示」下的子运行，用于演示右侧栏的 Subagent 预览。
const subagentDemoConversation = openConversation(demoAgent.name, subagentDemoSessionId);
subagentDemoConversation.running = true;
subagentDemoConversation.runId = 1;

/** 设置工作台的临时测试会话：只进打开中 map，不进入 histories / 会话列表。 */
function createTestConversation(agentName: string): DemoConversation {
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

function testConversationOf(agentName: string): DemoConversation | undefined {
  return [...demoConversations.values()].find(
    (conversation) => conversation.agentName === agentName && conversation.temporary,
  );
}

/** 取一条已打开的会话（没打开返回 undefined）。 */
function conversationOf(agentName: string, sessionId: string): DemoConversation | undefined {
  return demoConversations.get(sessionKey(agentName, sessionId));
}

/** SessionInfo 的演示同构：active 只在运行中暴露，与核心 session_info_of 一致。 */
function demoSessionInfo(conversation: DemoConversation) {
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
function createConversation(agentName: string): DemoConversation {
  const state = stateFor(agentName);
  demoSessionCounter += 1;
  const sessionId = `demo-session-${demoSessionCounter}-${Date.now().toString(36)}`;
  state.histories.set(sessionId, []);
  return openConversation(agentName, sessionId);
}

interface DevEvent {
  payload: unknown;
}

type DevEventListener = (event: DevEvent) => void;

const devListeners = new Map<string, Set<DevEventListener>>();
// 归档演示状态：Agent 可被「归档/恢复/删除」，在内存里挪动。
// deleted 与 archived 分开：删除是永久消失（对应真实后端删目录），
// 归档后仍可恢复（对应真实后端从 .archive 移回）。
const demoAgentArchived = new Set<string>();
const demoAgentDeleted = new Set<string>();

function emitDevEvent(name: string, payload: unknown): void {
  devListeners.get(name)?.forEach((listener) => listener({ payload }));
}

function emitDemoAgentEvent(conversation: DemoConversation, event: unknown): void {
  emitDevEvent("agent-event", {
    agentName: conversation.agentName,
    sessionId: conversation.sessionId,
    runId: conversation.runId,
    event,
  });
}

function listenDevEvent(name: string, listener: DevEventListener): () => void {
  const listeners = devListeners.get(name) ?? new Set<DevEventListener>();
  listeners.add(listener);
  devListeners.set(name, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) devListeners.delete(name);
  };
}

function publishDemoQueue(conversation: DemoConversation) {
  conversation.queue.revision += 1;
  const payload = { agentName: conversation.agentName, sessionId: conversation.sessionId, runId: conversation.runId,
    queue: { ...conversation.queue, messages: [...conversation.queue.messages] } };
  emitDevEvent("prompt-queue", payload);
  return payload;
}
function scheduleDemoQueue(conversation: DemoConversation) {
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

function startDemoRun(conversation: DemoConversation, prompt: string, images: Array<{ data: string; mimeType: string }> = []): void {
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

interface DevPlatform {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen(event: string, listener: DevEventListener): Promise<() => void>;
}

interface TauriInternals {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  transformCallback: (cb: unknown) => unknown;
}

/** 浏览器演示用的模型目录桩：结构与 pipi-core 的 models.dev 结果一致（camelCase）。 */
const demoCatalog: ModelCatalog = {
  fetchedAt: Math.floor(Date.now() / 1000),
  source: "models.dev",
  stale: false,
  providers: [
    {
      id: "anthropic",
      name: "Anthropic",
      api: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
      envKey: "ANTHROPIC_API_KEY",
      group: "国际",
      local: false,
      models: [
        { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", context: 1000000, output: 128000, reasoning: true },
        { id: "claude-opus-4-5", name: "Claude Opus 4.5", context: 200000, output: 64000, reasoning: true },
        // 模型级协议覆盖：网关按模型分协议时上游会这么标（见 pipi-provider 目录）
        { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", context: 1000000, output: 128000, reasoning: true, api: "anthropic-messages" },
      ],
    },
    {
      id: "openai",
      name: "OpenAI",
      api: "openai-completions",
      baseUrl: "https://api.openai.com/v1",
      envKey: "OPENAI_API_KEY",
      group: "国际",
      local: false,
      models: [
        { id: "gpt-5", name: "GPT-5", context: 400000, output: 128000, reasoning: true },
        { id: "gpt-5-mini", name: "GPT-5 mini", context: 400000, output: 128000, reasoning: true },
      ],
    },
    {
      id: "deepseek",
      name: "DeepSeek",
      api: "openai-completions",
      baseUrl: "https://api.deepseek.com/v1",
      envKey: "DEEPSEEK_API_KEY",
      group: "国内",
      local: false,
      models: [
        { id: "deepseek-chat", name: "DeepSeek Chat", context: 128000, output: 8192 },
        { id: "deepseek-reasoner", name: "DeepSeek Reasoner", context: 128000, output: 65536, reasoning: true },
      ],
    },
    {
      id: "ollama",
      name: "Ollama（本地）",
      api: "openai-completions",
      baseUrl: "http://localhost:11434/v1",
      envKey: "OLLAMA_API_KEY",
      group: "本地",
      local: true,
      doc: "https://docs.ollama.com/api/openai-compatibility",
      note: "本地服务：密钥填任意非空值（如 ollama）；模型名以 `ollama list` 为准",
      models: [],
    },
  ],
};

const settings: Settings = {
  notifications: { desktopEnabled: false, completed: true, failed: true },
  theme: readStored("pipi-theme", "") || "ink-blue",
  providers: [
    {
      id: "anthropic",
      name: "Anthropic",
      api: "anthropic-messages",
      apiMode: "auto",
      baseUrl: "https://api.anthropic.com",
      envKey: "ANTHROPIC_API_KEY",
      apiKey: null,
    },
    {
      id: "openai",
      name: "OpenAI",
      api: "openai-completions",
      apiMode: "auto",
      baseUrl: "https://api.openai.com/v1",
      envKey: "OPENAI_API_KEY",
      apiKey: null,
    },
    {
      id: "deepseek",
      name: "DeepSeek",
      api: "openai-completions",
      apiMode: "manual",
      baseUrl: "https://api.deepseek.com/v1",
      envKey: "DEEPSEEK_API_KEY",
      apiKey: null,
    },
  ],
  defaultProviderId: "anthropic",
  compaction: { forkBeforeCompact: true, archiveOriginal: false },
  retry: { maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 30000 },
};


// —— 技能（av store 演示数据）：与 `skill_library` 命令的 DTO 同形 ——
const demoSkillLibrary: Array<Record<string, unknown>> = [
  {
    name: "pdf",
    description: "PDF 读写：抽取文本、合并与拆分页面",
    currentHash: "sha256:" + "a".repeat(64),
    source: "https://github.com/example/skills",
    sourceType: "git",
    skillPath: "skills/pdf",
    installedAt: "2026-10-01T08:00:00Z",
    versions: [
      {
        contentHash: "sha256:" + "a".repeat(64),
        source: "https://github.com/example/skills",
        sourceType: "git",
        reference: "main",
        revision: "c".repeat(40),
        skillPath: "skills/pdf",
        installedAt: "2026-10-01T08:00:00Z",
        updatedAt: "2026-10-01T08:00:00Z",
        present: true,
      },
    ],
  },
  {
    name: "commit-helper",
    description: "按仓库约定生成规范的提交信息",
    currentHash: "sha256:" + "b".repeat(64),
    source: "/home/user/skills/commit-helper",
    sourceType: "local",
    skillPath: null,
    installedAt: "2026-09-20T08:00:00Z",
    versions: [
      {
        contentHash: "sha256:" + "b".repeat(64),
        source: "/home/user/skills/commit-helper",
        sourceType: "local",
        reference: null,
        revision: null,
        skillPath: null,
        installedAt: "2026-09-20T08:00:00Z",
        updatedAt: null,
        present: true,
      },
    ],
  },
];

// —— 本地论坛（纯文件版面）：浏览器演示桩，与 forum_* 命令的 DTO 同形 ——
const demoForumThreads: Array<{ thread: Record<string, unknown>; posts: Array<Record<string, unknown>> }> = [
  {
    thread: {
      id: "demo-thread-design",
      title: "File / Git 预览的下一步：把差异读成结构",
      author: "human",
      created: Date.now() - 1000 * 60 * 60 * 26,
      tags: ["design", "file", "git"],
      status: "open",
      pinned: true,
    },
    posts: [
      {
        id: "demo-post-1",
        seq: 1,
        author: "human",
        created: Date.now() - 1000 * 60 * 60 * 26,
        via: "web",
        causalityDepth: 0,
        body: "当前 Git 页只显示彩色补丁，缺少行号与文件级统计。想把它做成可读的差异视图：\n\n- 双行号 gutter\n- 每个 hunk 的增删统计\n- 打开文件时保留阅读位置\n\n@demo-assistant 你从实现角度看看还缺什么？",
      },
      {
        id: "demo-post-2",
        seq: 2,
        author: "demo-assistant",
        created: Date.now() - 1000 * 60 * 60 * 24,
        via: "tool",
        mentions: ["demo-assistant"],
        causalityDepth: 1,
        body: "可以从三层拆：\n\n1. **数据层**：保留 `patch` 原文，前端只解析展示位置；\n2. **视图层**：双行号 + hunk 分节，不把 diff 重写成富文本；\n3. **交互层**：标签页、滚动位置和文件树状态各自持久化。\n\n```ts\nconst parsed = parsePatch(patch);\n```\n\n这样不会改变后端契约，也不会让截断内容冒充完整版本。",
      },
      {
        id: "demo-post-3",
        seq: 3,
        author: "demo-reviewer",
        created: Date.now() - 1000 * 60 * 60 * 5,
        via: "cli",
        causalityDepth: 1,
        body: "补充一点：未跟踪文件没有 Git 基线，标题里应明确写「未跟踪」，不要和 HEAD 差异混在一起。",
      },
    ],
  },
  {
    thread: {
      id: "demo-thread-forum",
      title: "论坛讨论流的排版是否该更紧凑？",
      author: "demo-reviewer",
      created: Date.now() - 1000 * 60 * 60 * 70,
      tags: ["forum", "typography"],
      status: "closed",
      pinned: false,
    },
    posts: [
      {
        id: "demo-post-4",
        seq: 1,
        author: "demo-reviewer",
        created: Date.now() - 1000 * 60 * 60 * 70,
        via: "web",
        causalityDepth: 0,
        body: "长讨论里，回复卡片之间的间距和标题层级需要更克制；楼层信息可以收进一行。",
      },
      {
        id: "demo-post-5",
        seq: 2,
        author: "human",
        created: Date.now() - 1000 * 60 * 60 * 68,
        via: "web",
        causalityDepth: 1,
        body: "同意。先把阅读路径做顺，再考虑更多装饰。这个主题先关闭，等下一次迭代。",
      },
    ],
  },
];

const demoAgentSkillUse = new Map<string, Set<string>>([
  [demoAgent.name, new Set(["pdf"])],
  [demoPeer.name, new Set<string>()],
]);

function demoAgentSkillsView(agentName: string): Record<string, unknown> {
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

function listDemoSessions(agentName: string): Array<Record<string, unknown>> {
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

function demoForkParent(id: string): string | undefined {
  return [forkDemoSessionId, secondForkDemoSessionId].includes(id)
    ? initialDemoSessionId
    : undefined;
}

/** History tab 的演示数据：两条提交，tip 指向最新一轮。 */
function demoSessionHistory(sessionId: string): SessionCommitView[] {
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
const demoSvg = (text: string, color: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="5" fill="${color}"/><text x="12" y="16" text-anchor="middle" font-family="sans-serif" font-weight="bold" font-size="9" fill="white">${text}</text></svg>`)}`;
const demoIconTheme = {
  iconDefinitions: { code: { iconPath: demoSvg("TS", "#3976b8") }, doc: { iconPath: demoSvg("M", "#458b73") }, folder: { iconPath: demoSvg("◆", "#b68d4b") } },
  fileExtensions: { ts: "code", tsx: "code", md: "doc" }, folder: "folder",
};
let demoIconSelected: string | null = null;
const remoteDemo: RemoteAccessStatus = {
  config: { port: 1421, startWithApp: false, publicUrl: "", tunnelTokenFile: "" },
  localRunning: false, tunnelRunning: false, tunnelConnected: false,
  localUrl: null, connectedClients: 0, lastError: null,
};

// ---------------------------------------------------------------------------
// 自动化演示：内存里的定义 + 运行记录，让画布/抽屉/运行历史可离线验证。
// ---------------------------------------------------------------------------
const demoAutomationKey = (agentName: string, id: string) => `${agentName}\u0000${id}`;
let demoAutomationRevision = 0;
const demoAutomationStore = new Map<string, { definition: AutomationDefinition; revision: string }>();
const demoAutomationRuns = new Map<string, AutomationRun[]>();
const demoAutomationRunning = new Set<string>();
const demoAutomationTimers = new Map<string, number[]>();

function demoNextRun(definition: AutomationDefinition): number | undefined {
  if (!definition.enabled || definition.trigger.kind !== "schedule") return undefined;
  if (definition.trigger.preset === "interval") {
    return Date.now() + (definition.trigger.minutes ?? 60) * 60_000;
  }
  const [hour, minute] = (definition.trigger.time ?? "09:00").split(":").map(Number);
  const next = new Date();
  next.setHours(hour || 0, minute || 0, 0, 0);
  if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
  return next.getTime();
}

function demoAutomationViews(agentName?: string | null): AutomationView[] {
  return [...demoAutomationStore.entries()]
    .filter(([key]) => !agentName || key.startsWith(`${agentName}\u0000`))
    .map(([key, entry]) => {
      const [agent, id] = key.split("\u0000");
      const runs = demoAutomationRuns.get(key) ?? [];
      return {
        agentName: agent,
        id,
        definition: structuredClone(entry.definition),
        revision: entry.revision,
        running: demoAutomationRunning.has(key),
        lastRun: runs[0] ? structuredClone(runs[0]) : undefined,
        nextRunAtMs: demoNextRun(entry.definition),
      };
    })
    .sort((left, right) => left.agentName.localeCompare(right.agentName) || left.id.localeCompare(right.id));
}

function seedDemoAutomation(
  agentName: string,
  definition: AutomationDefinition,
  lastRun?: { status: AutomationRun["status"]; output: string },
) {
  const key = demoAutomationKey(agentName, definition.id);
  const revision = `demo-r${++demoAutomationRevision}`;
  demoAutomationStore.set(key, { definition: structuredClone(definition), revision });
  if (lastRun) {
    const startedAtMs = Date.now() - 47 * 60_000;
    demoAutomationRuns.set(key, [{
      id: `demo-run-${demoAutomationRevision}`,
      automationId: definition.id,
      trigger: "schedule",
      status: lastRun.status,
      startedAtMs,
      finishedAtMs: startedAtMs + 42_000,
      durationMs: 42_000,
      steps: definition.steps.map(step => ({
        id: step.id,
        type: step.type,
        name: step.name,
        status: "succeeded",
        startedAtMs,
        durationMs: 21_000,
        output: lastRun.output,
      })),
    }]);
  }
}

seedDemoAutomation(
  "demo-assistant",
  {
    version: 1,
    id: "daily-deps",
    name: "每日依赖体检",
    enabled: true,
    trigger: { kind: "schedule", preset: "daily", time: "09:00" },
    steps: [
      {
        id: "check",
        type: "shell",
        name: "检查锁文件",
        command: "git status --short && npm outdated || true",
        timeoutSeconds: 120,
        continueOnError: false,
      },
      {
        id: "report",
        type: "agent",
        name: "汇总报告",
        prompt: "根据下面的检查结果写一份依赖风险摘要：\n{{prev}}",
        timeoutSeconds: 600,
        continueOnError: false,
      },
    ],
    notifyOn: "failure",
  },
  { status: "succeeded", output: "npm outdated: 2 packages behind" },
);

seedDemoAutomation("demo-reviewer", {
  version: 1,
  id: "workspace-watch",
  name: "工作区变更巡检",
  enabled: false,
  trigger: { kind: "schedule", preset: "weekly", time: "18:00", weekdays: [1, 3, 5] },
  steps: [{
    id: "review",
    type: "agent",
    name: "巡检变更",
    prompt: "检查本周工作区的变更并列出风险点。",
    timeoutSeconds: 900,
    continueOnError: false,
  }],
  notifyOn: "always",
});

function demoStartAutomationRun(agentName: string, id: string): AutomationRun {
  const key = demoAutomationKey(agentName, id);
  const entry = demoAutomationStore.get(key);
  if (!entry) throw new Error(`Automation "${id}" does not exist`);
  if (demoAutomationRunning.has(key)) throw new Error("Automation is already running");
  const startedAtMs = Date.now();
  const run: AutomationRun = {
    id: `demo-run-${startedAtMs}`,
    automationId: id,
    trigger: "manual",
    status: "running",
    startedAtMs,
    steps: entry.definition.steps.map(step => ({
      id: step.id,
      type: step.type,
      name: step.name,
      status: "pending",
    })),
  };
  demoAutomationRuns.set(key, [run, ...(demoAutomationRuns.get(key) ?? [])]);
  demoAutomationRunning.add(key);
  const timers: number[] = [];
  entry.definition.steps.forEach((_, index) => {
    timers.push(window.setTimeout(() => {
      const current = demoAutomationRuns.get(key)?.[0];
      if (!current || current.id !== run.id || current.status !== "running") return;
      current.steps[index].status = "running";
    }, 350 + index * 900));
    timers.push(window.setTimeout(() => {
      const current = demoAutomationRuns.get(key)?.[0];
      if (!current || current.id !== run.id || current.status !== "running") return;
      current.steps[index].status = "succeeded";
      current.steps[index].durationMs = 850;
      current.steps[index].output = index === 0
        ? "2 packages behind"
        : "依赖风险摘要：两个直接依赖落后一个次版本，未发现破坏性变更。";
      if (index === entry.definition.steps.length - 1) {
        current.status = "succeeded";
        current.finishedAtMs = Date.now();
        current.durationMs = current.finishedAtMs - current.startedAtMs;
        demoAutomationRunning.delete(key);
      }
    }, 1100 + index * 900));
  });
  timers.push(window.setTimeout(() => {
    if (demoAutomationRunning.has(key)) {
      const current = demoAutomationRuns.get(key)?.[0];
      if (current?.id === run.id) {
        current.status = "succeeded";
        current.finishedAtMs = Date.now();
        current.durationMs = current.finishedAtMs - current.startedAtMs;
      }
      demoAutomationRunning.delete(key);
    }
  }, 1100 + entry.definition.steps.length * 900 + 200));
  demoAutomationTimers.set(key, timers);
  return structuredClone(run);
}

function demoStopAutomation(agentName: string, id: string) {
  const key = demoAutomationKey(agentName, id);
  for (const timer of demoAutomationTimers.get(key) ?? []) window.clearTimeout(timer);
  demoAutomationTimers.delete(key);
  demoAutomationRunning.delete(key);
  const current = demoAutomationRuns.get(key)?.[0];
  if (current?.status === "running") {
    current.status = "cancelled";
    current.finishedAtMs = Date.now();
    current.durationMs = current.finishedAtMs - current.startedAtMs;
    current.steps.forEach(step => {
      if (step.status === "running") step.status = "cancelled";
      else if (step.status === "pending") step.status = "skipped";
    });
  }
}

export function installDevMock(): void {
  if (!import.meta.env.DEV) return;
  const w = window as unknown as {
    __TAURI_INTERNALS__?: TauriInternals;
    __PIPI_DEV_PLATFORM__?: DevPlatform;
  };
  if (w.__TAURI_INTERNALS__) return;
  const invoke = (cmd: string, args: Record<string, unknown> = {}) => {
      switch (cmd) {
        case "remote_access_status": return Promise.resolve(structuredClone(remoteDemo));
        case "configure_remote_access":
          remoteDemo.config = args.config as RemoteAccessStatus["config"];
          if (remoteDemo.localRunning) remoteDemo.localUrl = `http://127.0.0.1:${remoteDemo.config.port}`;
          return Promise.resolve(structuredClone(remoteDemo));
        case "set_remote_access_enabled":
          remoteDemo.localRunning = Boolean(args.enabled);
          remoteDemo.tunnelRunning = remoteDemo.localRunning && Boolean(remoteDemo.config.tunnelTokenFile);
          remoteDemo.tunnelConnected = remoteDemo.tunnelRunning;
          remoteDemo.localUrl = remoteDemo.localRunning ? `http://127.0.0.1:${remoteDemo.config.port}` : null;
          return Promise.resolve(structuredClone(remoteDemo));
        case "remote_access_token": return Promise.resolve("preview-only-token-not-a-real-credential");
        case "list_icon_themes": return Promise.resolve({ selected: demoIconSelected, themes: [{ id: "demo", label: "Demo Icons" }] });
        case "get_icon_theme": return Promise.resolve(demoIconSelected ? demoIconTheme : null);
        case "set_icon_theme": {
          if (args.id != null && args.id !== "demo") return Promise.reject(new Error("Icon theme not found in demo"));
          demoIconSelected = args.id == null ? null : "demo";
          return Promise.resolve(demoIconSelected ? demoIconTheme : null);
        }
        case "get_settings":
          return Promise.resolve(structuredClone(settings));
        case "save_settings":
          Object.assign(settings, args.settings);
          return Promise.resolve(null);
        case "list_agents":
          // 尊重归档/删除状态：归档后活跃列表为空，删除后彻底消失
          if (args?.archived) {
            return Promise.resolve(
              demoAgents.filter(
                (agent) => demoAgentArchived.has(agent.name) && !demoAgentDeleted.has(agent.name),
              ),
            );
          }
          return Promise.resolve(
            demoAgents.filter(
              (agent) => !demoAgentArchived.has(agent.name) && !demoAgentDeleted.has(agent.name),
            ),
          );
        case "create_agent": {
          const name = String(args.name ?? "");
          if (demoAgents.some(agent => agent.name === name)) return Promise.reject(new Error("An Agent with this name already exists"));
          const created: AgentDefinition = { ...structuredClone(demoAgent), name,
            description: String(args.description ?? ""), workspace: (args.workspace as string | null) ?? null,
            provider: (args.provider as AgentDefinition["provider"]) ?? null, model: String(args.model ?? ""),
            permissions: (args.permissions as AgentDefinition["permissions"]) ?? structuredClone(demoAgent.permissions) };
          demoAgents.push(created);
          stateFor(name);
          return Promise.resolve(structuredClone(created));
        }
        case "save_agent": {
          // 浏览器演示模式：把保存落回对应示例 Agent，让「改完刷新」的流程可验证
          const def = args.def as AgentDefinition | undefined;
          const current = def ? testConversationOf(def.name) : undefined;
          if (current?.running) {
            return Promise.reject(new Error("A temporary test is still running. Stop it before saving settings"));
          }
          if (def) {
            const target = demoAgents.find((agent) => agent.name === def.name);
            if (target) Object.assign(target, def);
          }
          if (current) demoConversations.delete(sessionKey(current.agentName, current.sessionId));
          return Promise.resolve(null);
        }
        case "list_workspace_files":
          return Promise.resolve().then(() => demoWorkspaceListing(String(args.agentName ?? ""), String(args.path ?? "")));
        case "find_workspace_files":
          return Promise.resolve().then(() => demoFindWorkspaceFiles(String(args.agentName ?? ""), String(args.query ?? "")));
        case "preview_workspace_file":
          return Promise.resolve().then(() => demoWorkspaceFile(String(args.agentName ?? ""), String(args.path ?? "")));
        case "workspace_changes":
          return Promise.resolve().then(() => demoWorkspaceChanges(String(args.agentName ?? "")));
        case "workspace_diff":
          return Promise.resolve().then(() => demoWorkspaceDiff(String(args.agentName ?? ""), String(args.path ?? "")));
        case "workspace_git_history":
          return Promise.resolve([]);
        case "model_catalog":
          // 与 pipi-core 的 wire 结构一致（providers/models 按 camelCase）
          return Promise.resolve(structuredClone(demoCatalog));
        case "list_agent_files":
          return Promise.resolve({
            instructions: ["harness/AGENTS.md"],
            memory: ["harness/memory/user-prefs.md"],
            memoryPrefix: "harness/memory",
          });
        case "read_agent_file":
          return Promise.resolve(
            String(args.relPath) === "harness/AGENTS.md"
              ? "# demo-assistant\n\n演示模式的系统指令。\n"
              : "",
          );
        case "mcp_status": {
          // 演示用的 filesystem 服务器：按当前示例 Agent 的声明返回一份稳定快照。
          const target = demoAgents.find(
            (agent) => agent.name === String(args.agentName ?? demoAgent.name),
          ) ?? demoAgent;
          const tools = ["read_file", "write_file", "list_directory"];
          return Promise.resolve(target.mcpServers.map((server) => ({
            name: server.name,
            enabled: server.enabled,
            connected: server.enabled && server.name === "filesystem",
            tools: server.name === "filesystem" ? tools.length : 0,
            declaredTools: server.name === "filesystem"
              ? tools.map((tool) => `mcp__filesystem__${tool}`)
              : [],
            error: null,
          })));
        }
        case "test_mcp_server":
          // 演示模式不发真实子进程：固定返回一次成功的连接测试。
          return Promise.resolve({ ok: true, tools: ["echo"], error: null, elapsedMs: 12 });
        case "read_notebook":
          return Promise.resolve(
            String(args.sessionId) === initialDemoSessionId
              ? "# 会话笔记本\n\n## Plan\n\n- [x] 读取项目结构\n- [x] 总结模块职责\n- [ ] 补充测试\n\n## Found\n\n核心三块：前端、Tauri 壳、Agent 内核。\n\n## Walkthrough\n\n已梳理项目结构并在时间线里给出结论。\n"
              : "",
          );
        case "write_agent_file": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const current = testConversationOf(agentName);
          if (current?.running) {
            return Promise.reject(new Error("A temporary test is still running. Stop it before saving files"));
          }
          if (current) demoConversations.delete(sessionKey(agentName, current.sessionId));
          return Promise.resolve(null);
        }
        case "list_sessions": {
          const agentName = String(args.agentName ?? demoAgent.name);
          if (args.archived) {
            const state = stateFor(agentName);
            return Promise.resolve(
              [...state.archivedSessions.entries()].map(([id, messages]) => ({
                id,
                title: state.titles.get(id) ?? "Archived session",
                messageCount: messages.length,
                startedAt: Number(id.split("-")[0]) || 0,
                lastActive: Number(id.split("-")[0]) || 0,
                ...(demoForkParent(id) ? { forkParentId: demoForkParent(id) } : {}),
              })),
            );
          }
          return Promise.resolve(listDemoSessions(agentName));
        }
        case "list_subagent_sessions": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const parentId = String(args.sessionId ?? "");
          return Promise.resolve(
            listDemoSessions(agentName)
              .filter((session) => session.parentSessionId === parentId)
              .sort((a, b) => Number(b.lastActive) - Number(a.lastActive)),
          );
        }
        case "open_session": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const sessionId = String(args.sessionId ?? "");
          const conversation = openConversation(agentName, sessionId);
          return Promise.resolve({
            info: demoSessionInfo(conversation),
            queue: { ...conversation.queue, messages: [...conversation.queue.messages] },
            messages: conversation.messages ?? [],
            stats: {
              input: 70,
              output: 144,
              cacheRead: 660,
              cacheWrite: 0,
              calls: 2,
              avgTps: 53.8,
              avgLatencyS: 2.25,
              cacheHitPct: 92.7,
              contextUsed: 410,
              contextMax: 200000,
              contextPercent: 0,
            },
          });
        }
        case "session_info": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const conversation = conversationOf(agentName, String(args.sessionId ?? ""));
          return Promise.resolve(conversation ? demoSessionInfo(conversation) : null);
        }
        // 所有打开中的会话（核心 session_infos 的同构桩：同一个 Agent 可以有多条）
        case "session_infos":
          return Promise.resolve([...demoConversations.values()].map(demoSessionInfo));
        case "session_history":
          return Promise.resolve(demoSessionHistory(String(args.sessionId ?? "")));
        case "open_workbench_session": {
          const agentName = String(args.agentName ?? demoAgent.name);
          if (args.reset) {
            const current = testConversationOf(agentName);
            if (current?.running) {
              return Promise.reject(new Error("A temporary test is still running. Stop it before clearing or saving settings"));
            }
            if (current) demoConversations.delete(sessionKey(agentName, current.sessionId));
            return Promise.resolve(demoSessionInfo(createTestConversation(agentName)));
          }
          const conversation = testConversationOf(agentName) ?? createTestConversation(agentName);
          return Promise.resolve(demoSessionInfo(conversation));
        }
        case "session_messages": {
          const conversation = conversationOf(
            String(args.agentName ?? demoAgent.name),
            String(args.sessionId ?? ""),
          );
          return Promise.resolve(conversation?.messages ?? []);
        }
        case "session_stats":
          return Promise.resolve({
            input: 70,
            output: 144,
            cacheRead: 660,
            cacheWrite: 0,
            calls: 2,
            avgTps: 53.8,
            avgLatencyS: 2.25,
            cacheHitPct: 92.7,
            contextUsed: 410,
            contextMax: 200000,
            contextPercent: 0,
          });
        case "agent_stats": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const now = Date.now();
          const day = 86_400_000;
          const days = Array.from({ length: 7 }, (_, index) => ({
            dayStart: Math.floor(now / day) * day - (6 - index) * day,
            userMessages: 2 + (index % 3),
            assistantCalls: 4 + index,
            input: 1800 + index * 420,
            output: 240 + index * 60,
            cacheRead: 9000 + index * 1200,
            cacheWrite: 0,
            tokens: 11040 + index * 1680,
            toolCalls: 3 + (index % 4),
            toolErrors: index % 2,
            assistantErrors: 0,
            sessions: 1 + (index % 2),
            cost: 0.018 + index * 0.004,
            unpricedCalls: 0,
          }));
          // 与 days / models 同故事：每天的用量按 ~2:1 拆给两个演示模型。
          const modelDays = days.flatMap((item) => {
            const primary = Math.round(item.tokens * 0.66);
            const primaryCalls = Math.max(1, Math.round(item.assistantCalls * 0.62));
            return [
              {
                dayStart: item.dayStart,
                model: "claude-sonnet-4-6",
                calls: primaryCalls,
                input: Math.round(item.input * 0.66),
                output: Math.round(item.output * 0.66),
                cacheRead: Math.round(item.cacheRead * 0.66),
                cacheWrite: 0,
                tokens: primary,
                errors: 0,
                cost: Number(((item.cost ?? 0) * 0.66).toFixed(4)),
                unpricedCalls: 0,
              },
              {
                dayStart: item.dayStart,
                model: "gpt-5.2-codex",
                calls: item.assistantCalls - primaryCalls,
                input: item.input - Math.round(item.input * 0.66),
                output: item.output - Math.round(item.output * 0.66),
                cacheRead: item.cacheRead - Math.round(item.cacheRead * 0.66),
                cacheWrite: 0,
                tokens: item.tokens - primary,
                errors: 0,
                cost: Number(((item.cost ?? 0) * 0.34).toFixed(4)),
                unpricedCalls: 0,
              },
            ];
          });
          return Promise.resolve({
            agentName,
            generatedAt: now,
            rangeDays: args.rangeDays == null ? undefined : Number(args.rangeDays),
            totals: {
              sessions: 4, userMessages: 18, assistantCalls: 49,
              input: 18400, output: 2840, cacheRead: 74200, cacheWrite: 0,
              tokens: 95440, toolCalls: 27, toolErrors: 3, compactions: 1,
              assistantErrors: 0, aborted: 0, generationMs: 96_000,
              cost: 0.174, unpricedCalls: 0,
            },
            days,
            modelDays,
            models: [
              { model: "claude-sonnet-4-6", calls: 31, input: 12000, output: 1900, cacheRead: 52000, cacheWrite: 0, tokens: 65900, errors: 0, cost: 0.13, unpricedCalls: 0 },
              { model: "gpt-5.2-codex", calls: 18, input: 6400, output: 940, cacheRead: 22200, cacheWrite: 0, tokens: 29540, errors: 0, cost: 0.044, unpricedCalls: 0 },
            ],
            tools: [
              { name: "read", calls: 12, errors: 0 },
              { name: "bash", calls: 8, errors: 2 },
              { name: "edit", calls: 5, errors: 1 },
              { name: "write", calls: 2, errors: 0 },
            ],
            sessions: [
              { id: "demo-session-1", title: "统计页面设计", startedAt: now - 3 * day, lastActive: now - 2 * 3600_000, model: "claude-sonnet-4-6", userMessages: 6, assistantCalls: 18, input: 7000, output: 1100, cacheRead: 26000, cacheWrite: 0, tokens: 34100, toolCalls: 10, toolErrors: 1, compactions: 0, assistantErrors: 0, aborted: 0, cost: 0.08, unpricedCalls: 0 },
              { id: "demo-session-2", title: "回归测试修复", startedAt: now - 5 * day, lastActive: now - day, model: "gpt-5.2-codex", userMessages: 4, assistantCalls: 12, input: 4300, output: 700, cacheRead: 15800, cacheWrite: 0, tokens: 20800, toolCalls: 8, toolErrors: 2, compactions: 1, assistantErrors: 0, aborted: 0, cost: 0.034, unpricedCalls: 0 },
            ],
            sessionsTruncated: false,
          });
        }
        case "create_session": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const conversation = createConversation(agentName);
          return Promise.resolve(demoSessionInfo(conversation));
        }
        case "send_prompt": {
          const agentName = String(args.agentName ?? demoAgent.name);
          // 会话 id 为空 = 新会话（核心会创建文件，这里创建一条演示会话）
          const requested = args.sessionId === null || args.sessionId === undefined
            ? null
            : String(args.sessionId);
          const conversation = requested
            ? openConversation(agentName, requested)
            : createConversation(agentName);
          // 与核心同构：同一条会话不允许并发两轮（别的会话互不影响）
          if (conversation.running) {
            return Promise.reject(
              new Error(`Session "${conversation.sessionId}" is still running. Wait for it to finish or stop it first`),
            );
          }
          startDemoRun(conversation, String(args.prompt ?? ""), Array.isArray(args.images) ? args.images as Array<{ data: string; mimeType: string }> : []);
          // 与核心同构：响应返回这条会话的权威身份
          return Promise.resolve(demoSessionInfo(conversation));
        }
        case "compact_now":
          // 演示模式没有真实会话可压：返回拒绝的 Promise，让 UI 的错误通路走到
          return Promise.reject(new Error("Demo mode does not support context compaction (available with the real core)"));
        case "steer": {
          // 演示桩：把插话作为用户消息回显
          const conversation = conversationOf(
            String(args.agentName ?? demoAgent.name),
            String(args.sessionId ?? ""),
          );
          if (!conversation) return Promise.resolve(null);
          const images = Array.isArray(args.images) ? args.images as Array<{ data: string; mimeType: string }> : [];
          const content = images.length ? [{ type: "text", text: String(args.message ?? "") }, ...images.map(image => ({ type: "image", ...image }))] : String(args.message ?? "");
          emitDemoAgentEvent(conversation, {
            type: "message_start",
            message: { role: "user", content, timestamp: Date.now() },
          });
          emitDemoAgentEvent(conversation, {
            type: "message_end",
            message: { role: "user", content, timestamp: Date.now() },
          });
          return Promise.resolve(null);
        }
        case "queue_prompt":
        case "cancel_queued_prompt":
        case "set_prompt_queue_paused": {
          const conversation = conversationOf(String(args.agentName ?? demoAgent.name), String(args.sessionId ?? ""));
          if (!conversation) return Promise.reject(new Error("Session is not open"));
          if (cmd === "queue_prompt" && !conversation.queue.messages.some(message => message.id === args.messageId)) {
            const images = Array.isArray(args.images) ? args.images as Array<{ data: string; mimeType: string }> : [];
            conversation.queuedImages ??= new Map();
            conversation.queuedImages.set(String(args.messageId), images);
            conversation.queue.messages.push({ id: String(args.messageId), text: String(args.message), sendAt: Number(args.sendAt ?? Date.now()), imageCount: images.length });
          } else if (cmd === "cancel_queued_prompt") {
            conversation.queue.messages = conversation.queue.messages.filter(message => message.id !== args.messageId);
            conversation.queuedImages?.delete(String(args.messageId));
          } else if (cmd === "set_prompt_queue_paused") conversation.queue.paused = Boolean(args.paused);
          const payload = publishDemoQueue(conversation);
          scheduleDemoQueue(conversation);
          return Promise.resolve(payload);
        }
        case "stop_run": {
          const conversation = conversationOf(
            String(args.agentName ?? demoAgent.name),
            String(args.sessionId ?? ""),
          );
          if (!conversation) return Promise.resolve(null);
          if (conversation.queue.messages.length) { conversation.queue.paused = true; publishDemoQueue(conversation); }
          if (conversation.runTimer) clearTimeout(conversation.runTimer);
          conversation.runTimer = null;
          if (conversation.running) {
            // 和真实引擎一致：用户 Stop 的收尾带 aborted 标记，状态落为 suspended。
            emitDemoAgentEvent(conversation, {
              type: "agent_end",
              messages: [{ role: "assistant", content: "", stopReason: "aborted" }],
            });
          }
          conversation.running = false;
          conversation.activePermissionMode = null;
          return Promise.resolve(null);
        }
        case "set_session_permission_mode": {
          const conversation = conversationOf(
            String(args.agentName ?? demoAgent.name),
            String(args.sessionId ?? ""),
          );
          if (!conversation) return Promise.reject(new Error("Session is not open"));
          const mode = (args.mode ?? null) as PermissionMode | null;
          if (mode === "full-access" && !args.confirmFullAccess) {
            return Promise.reject(new Error("Full access requires explicit confirmation"));
          }
          conversation.permissionMode = mode;
          conversation.permissionRevision += 1;
          emitDevEvent("session-permission", demoSessionInfo(conversation));
          return Promise.resolve(demoSessionInfo(conversation));
        }
        case "set_session_model":
          return Promise.resolve(null);
        // 释放该 Agent 名下**空闲**的会话（正在跑的留着）—— 与核心同构
        case "new_session": {
          const agentName = String(args.agentName ?? demoAgent.name);
          for (const [key, conversation] of [...demoConversations.entries()]) {
            if (
              conversation.agentName === agentName
              && !conversation.running
              && !conversation.temporary
            ) {
              demoConversations.delete(key);
            }
          }
          return Promise.resolve(null);
        }
        // —— 归档 / 恢复 / 删除（演示桩：内存里挪动 demo 数据）——
        case "archive_agent": {
          const name = String(args.name ?? "");
          const current = testConversationOf(name);
          if (current?.running) {
            return Promise.reject(new Error(`Agent "${name}" still has a temporary test running. Stop it before archiving`));
          }
          if (current) demoConversations.delete(sessionKey(name, current.sessionId));
          if (!demoAgentDeleted.has(name)) demoAgentArchived.add(name);
          return Promise.resolve(null);
        }
        case "restore_agent": {
          const name = String(args.name ?? "");
          if (!demoAgentDeleted.has(name)) demoAgentArchived.delete(name);
          return Promise.resolve(null);
        }
        case "delete_agent": {
          const name = String(args.name ?? "");
          if (args.archived) {
            demoAgentDeleted.add(name);
            demoAgentArchived.delete(name);
            return Promise.resolve(null);
          }
          const current = testConversationOf(name);
          if (current?.running) {
            return Promise.reject(new Error(`Agent "${name}" still has a temporary test running. Stop it before deleting`));
          }
          if (current) demoConversations.delete(sessionKey(name, current.sessionId));
          // 真实后端：删除目录 → Agent 永久消失（不复活，不重新播种）
          demoAgentDeleted.add(name);
          demoAgentArchived.delete(name);
          const state = demoStates.get(name);
          if (state) {
            state.histories.clear();
            state.archivedSessions.clear();
          }
          return Promise.resolve(null);
        }
        case "archive_session": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const sid = String(args.sessionId ?? "");
          const state = stateFor(agentName);
          const current = conversationOf(agentName, sid);
          if (current?.running) {
            return Promise.reject(new Error(`Session "${sid}" is still running. Stop it before archiving`));
          }
          const history = state.histories.get(sid);
          if (history === undefined) return Promise.reject(new Error("Session does not exist"));
          state.archivedSessions.set(sid, history);
          state.histories.delete(sid);
          demoConversations.delete(sessionKey(agentName, sid));
          return Promise.resolve(null);
        }
        case "restore_session": {
          const state = stateFor(String(args.agentName ?? demoAgent.name));
          const sid = String(args.sessionId ?? "");
          const history = state.archivedSessions.get(sid);
          if (history !== undefined) {
            state.archivedSessions.delete(sid);
            state.histories.set(sid, history);
          }
          return Promise.resolve(null);
        }
        case "delete_session": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const sid = String(args.sessionId ?? "");
          if (args.archived) {
            const state = stateFor(agentName);
            state.archivedSessions.delete(sid);
            return Promise.resolve(null);
          }
          const state = stateFor(agentName);
          const current = conversationOf(agentName, sid);
          if (current?.running) {
            return Promise.reject(new Error(`Session "${sid}" is still running. Stop it before deleting`));
          }
          demoConversations.delete(sessionKey(agentName, sid));
          state.histories.delete(sid);
          return Promise.resolve(null);
        }
        // —— 本地论坛（演示桩）——
        case "forum_threads": {
          return Promise.resolve(demoForumThreads
            .map((item) => ({
              thread: item.thread,
              postCount: item.posts.length,
              lastActive: Number(item.posts.at(-1)?.created ?? item.thread.created),
              lastAuthor: String(item.posts.at(-1)?.author ?? item.thread.author),
            })));
        }
        case "forum_read": {
          const found = demoForumThreads.find((item) => item.thread.id === args.threadId);
          if (!found) return Promise.reject(new Error("Topic not found"));
          return Promise.resolve({ thread: found.thread, posts: found.posts });
        }
        case "forum_post": {
          const thread = {
            id: `demo-thread-${Date.now().toString(36)}`,
            title: String(args.title ?? "Untitled topic"),
            author: "human",
            created: Date.now(),
            tags: Array.isArray(args.tags) ? args.tags : [],
            status: "open",
            pinned: false,
          };
          demoForumThreads.unshift({
            thread,
            posts: [{
              id: `demo-post-${Date.now().toString(36)}`,
              seq: 1,
              author: "human",
              created: Date.now(),
              via: "web",
              causalityDepth: 0,
              body: String(args.body ?? ""),
            }],
          });
          return Promise.resolve(thread);
        }
        case "forum_reply": {
          const found = demoForumThreads.find((item) => item.thread.id === args.threadId);
          if (!found) return Promise.reject(new Error("Topic not found"));
          if (found.thread.status === "closed") return Promise.reject(new Error("Topic is closed"));
          found.posts.push({
            id: `demo-post-${Date.now().toString(36)}`,
            seq: found.posts.length + 1,
            author: "human",
            created: Date.now(),
            via: "web",
            replyTo: args.replyTo ?? null,
            causalityDepth: 1,
            body: String(args.body ?? ""),
          });
          return Promise.resolve(found.posts.at(-1));
        }
        // —— 技能（av store：演示桩，与真实 DTO 同形）——
        case "skill_library":
          return Promise.resolve({ storePath: "~/.av/skills", skills: demoSkillLibrary });
        case "read_store_skill":
          return Promise.resolve(
            `# ${String(args.name ?? "demo")}\n\n演示模式的技能正文预览。\n\n## 用法\n\n在真实宿主中这里展示 store 里当前版本的 SKILL.md。\n`,
          );
        case "agent_skills":
          return Promise.resolve(demoAgentSkillsView(String(args.agentName ?? demoAgent.name)));
        case "set_skill_enabled": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const name = String(args.name ?? "");
          const use = demoAgentSkillUse.get(agentName) ?? new Set<string>();
          if (Boolean(args.enabled)) use.add(name);
          else use.delete(name);
          demoAgentSkillUse.set(agentName, use);
          return Promise.resolve(demoAgentSkillsView(agentName));
        }
        case "verify_store_skills": {
          const names = Array.isArray(args.names) ? (args.names as string[]) : null;
          const rows = demoSkillLibrary.flatMap((skill) =>
            (skill.versions as Array<Record<string, unknown>>).map((version) => ({
              name: skill.name,
              contentHash: version.contentHash,
              status: "ok",
              actualHash: null,
            })),
          );
          return Promise.resolve(
            names && names.length > 0 ? rows.filter((row) => names.includes(String(row.name))) : rows,
          );
        }
        case "install_skill": {
          const source = String(args.source ?? "").trim();
          if (!source) return Promise.reject(new Error("Enter a Skill source"));
          const raw =
            (source.replace(/\.git$/, "").split(/[#?]/)[0].split(/[\\/]/).filter(Boolean).pop() ?? "skill")
              .toLowerCase()
              .replace(/[^a-z0-9-]+/g, "-")
              .replace(/^-+|-+$/g, "") || "skill";
          const dryRun = Boolean(args.dryRun);
          const hash = "sha256:" + "d".repeat(64);
          const isLocal = source.startsWith("/");
          const existing = demoSkillLibrary.some((skill) => skill.name === raw);
          if (!existing && !dryRun) {
            demoSkillLibrary.push({
              name: raw,
              description: `从 ${source} 安装（演示）`,
              currentHash: hash,
              source,
              sourceType: isLocal ? "local" : "git",
              skillPath: isLocal ? null : `skills/${raw}`,
              installedAt: "2026-10-04T00:00:00Z",
              versions: [
                {
                  contentHash: hash,
                  source,
                  sourceType: isLocal ? "local" : "git",
                  reference: null,
                  revision: isLocal ? null : "e".repeat(40),
                  skillPath: isLocal ? null : `skills/${raw}`,
                  installedAt: "2026-10-04T00:00:00Z",
                  updatedAt: null,
                  present: true,
                },
              ],
            });
          }
          return Promise.resolve({
            installed: [
              {
                name: raw,
                contentHash: hash,
                source,
                sourceType: isLocal ? "local" : "git",
                skillPath: isLocal ? null : `skills/${raw}`,
                revision: isLocal ? null : "e".repeat(40),
                unchanged: existing,
              },
            ],
            skipped: [],
            log: [dryRun ? `将安装 ${raw}（dry-run）` : `已安装 ${raw}`],
            dryRun,
          });
        }
        case "remove_store_skill": {
          const name = String(args.name ?? "");
          const index = demoSkillLibrary.findIndex((skill) => skill.name === name);
          if (index < 0) return Promise.reject(new Error(`Skill "${name}" is not in the store index`));
          const declaredBy = [...demoAgentSkillUse.entries()]
            .filter(([, use]) => use.has(name))
            .map(([agent]) => agent);
          if (declaredBy.length > 0) {
            return Promise.reject(
              new Error(`Skill "${name}" is still enabled by these Agents: ${declaredBy.join(", ")}; disable it on the Skills page before removing`),
            );
          }
          demoSkillLibrary.splice(index, 1);
          return Promise.resolve(1);
        }
        case "sync_agent_skills": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const use = [...(demoAgentSkillUse.get(agentName) ?? new Set<string>())];
          return Promise.resolve({ ready: use, installed: [], repaired: [], resolved: [], log: [] });
        }
        case "skill_usage": {
          const name = String(args.name ?? "");
          return Promise.resolve(
            [...demoAgentSkillUse.entries()].map(([agentName, use]) => ({
              agentName,
              enabled: use.has(name),
              status: use.has(name) ? "ready" : null,
              filter: null,
              declaredBy: use.has(name) ? "agent" : null,
            })),
          );
        }
        case "list_terminals": {
          const workspace = args.workspace == null ? null : String(args.workspace);
          return Promise.resolve(
            [...demoTerminals.values()]
              .filter((terminal) => workspace === null || terminal.workspace === workspace)
              .map(demoTerminalSnapshot),
          );
        }
        case "open_terminal": {
          const workspace = String(args.workspace ?? demoAgent.workspace ?? DEMO_WORKSPACE);
          const terminal: DemoTerminal = {
            id: `term-demo-${++demoTicket}`,
            workspace,
            shell: "/bin/bash",
            cols: Number(args.cols ?? 120),
            rows: Number(args.rows ?? 32),
            running: true,
            exitCode: null,
            createdAt: Date.now(),
            chunks: [
              demoEncoder.encode(
                "Pipi demo terminal. Type a command and press Enter.\r\ndemo$ ",
              ),
            ],
            input: "",
          };
          demoTerminals.set(terminal.id, terminal);
          return Promise.resolve(demoTerminalSnapshot(terminal));
        }
        case "read_terminal": {
          const terminal = demoTerminals.get(String(args.terminalId ?? ""));
          if (!terminal) {
            return Promise.reject(new Error("Terminal does not exist in this workspace"));
          }
          const afterSeq = Number(args.afterSeq ?? 0);
          const wait = Math.min(Number(args.waitMs ?? 0), 500);
          if (afterSeq >= terminal.chunks.length && terminal.running && wait > 0) {
            // Keep the real long-poll shape; without this the reader would
            // spin at full speed on an unchanging fake buffer.
            return new Promise((resolve) => {
              setTimeout(() => resolve(demoTerminalRead(terminal, afterSeq)), wait);
            });
          }
          return Promise.resolve(demoTerminalRead(terminal, afterSeq));
        }
        case "write_terminal": {
          const terminal = demoTerminals.get(String(args.terminalId ?? ""));
          if (!terminal) {
            return Promise.reject(new Error("Terminal does not exist in this workspace"));
          }
          const bytes = base64ToBytes(String(args.data ?? ""));
          terminal.chunks.push(bytes);
          // xterm sends one keystroke per onData call; only a CR/LF completes
          // the line, like the PTY line discipline does.
          terminal.input += demoDecoder.decode(bytes);
          for (;;) {
            const match = terminal.input.match(/[\r\n]/);
            if (!match) break;
            const index = match.index ?? 0;
            const command = terminal.input.slice(0, index).trim();
            terminal.input = terminal.input.slice(index + 1);
            if (command === "exit") {
              terminal.running = false;
              terminal.exitCode = 0;
              terminal.chunks.push(demoEncoder.encode("\r\n"));
            } else if (command === "clear") {
              terminal.chunks.push(demoEncoder.encode("\x1b[2J\x1b[Hdemo$ "));
            } else {
              terminal.chunks.push(
                demoEncoder.encode(
                  `\r\ndemo: ${command || "(empty line)"}\r\ndemo$ `,
                ),
              );
            }
          }
          return Promise.resolve(null);
        }
        case "resize_terminal": {
          const terminal = demoTerminals.get(String(args.terminalId ?? ""));
          if (terminal) {
            terminal.cols = Number(args.cols ?? terminal.cols);
            terminal.rows = Number(args.rows ?? terminal.rows);
          }
          return Promise.resolve(null);
        }
        case "close_terminal":
          demoTerminals.delete(String(args.terminalId ?? ""));
          return Promise.resolve(null);
        case "automation_list":
          return Promise.resolve(demoAutomationViews(
            typeof args.agentName === "string" ? args.agentName : null,
          ));
        case "automation_read": {
          const key = demoAutomationKey(String(args.agentName ?? ""), String(args.id ?? ""));
          const entry = demoAutomationStore.get(key);
          if (!entry) return Promise.reject(new Error("Automation does not exist"));
          return Promise.resolve({
            definition: structuredClone(entry.definition),
            revision: entry.revision,
          });
        }
        case "automation_save": {
          const agentName = String(args.agentName ?? "");
          const definition = structuredClone(args.definition as AutomationDefinition);
          const key = demoAutomationKey(agentName, definition.id);
          const existing = demoAutomationStore.get(key);
          const expected = args.expectedRevision as string | null | undefined;
          if (existing && !expected) return Promise.reject(new Error("Automation already exists"));
          if (existing && expected !== existing.revision) {
            return Promise.reject(new Error("Revision conflict"));
          }
          if (!existing && expected) return Promise.reject(new Error("Automation does not exist"));
          const revision = `demo-r${++demoAutomationRevision}`;
          demoAutomationStore.set(key, { definition, revision });
          const result: AutomationRevisionView = { revision };
          return Promise.resolve(result);
        }
        case "automation_set_enabled": {
          const key = demoAutomationKey(String(args.agentName ?? ""), String(args.id ?? ""));
          const entry = demoAutomationStore.get(key);
          if (!entry) return Promise.reject(new Error("Automation does not exist"));
          const expected = args.expectedRevision as string | null | undefined;
          if (expected && expected !== entry.revision) {
            return Promise.reject(new Error("Revision conflict"));
          }
          entry.definition.enabled = Boolean(args.enabled);
          entry.revision = `demo-r${++demoAutomationRevision}`;
          const result: AutomationRevisionView = { revision: entry.revision };
          return Promise.resolve(result);
        }
        case "automation_delete": {
          const key = demoAutomationKey(String(args.agentName ?? ""), String(args.id ?? ""));
          demoStopAutomation(String(args.agentName ?? ""), String(args.id ?? ""));
          demoAutomationStore.delete(key);
          demoAutomationRuns.delete(key);
          return Promise.resolve(null);
        }
        case "automation_run": {
          const run = demoStartAutomationRun(
            String(args.agentName ?? ""),
            String(args.id ?? ""),
          );
          return Promise.resolve(run);
        }
        case "automation_stop":
          demoStopAutomation(String(args.agentName ?? ""), String(args.id ?? ""));
          return Promise.resolve(null);
        case "automation_runs": {
          const key = demoAutomationKey(String(args.agentName ?? ""), String(args.id ?? ""));
          const runs = demoAutomationRuns.get(key) ?? [];
          const limit = Number(args.limit ?? 20);
          return Promise.resolve(structuredClone(runs.slice(0, limit)));
        }
        case "automation_run_read": {
          const key = demoAutomationKey(String(args.agentName ?? ""), String(args.id ?? ""));
          const run = (demoAutomationRuns.get(key) ?? []).find(item => item.id === args.runId);
          return run ? Promise.resolve(structuredClone(run)) : Promise.reject(new Error("Run does not exist"));
        }
        default:
          return Promise.resolve(null);
      }
  };
  w.__PIPI_DEV_PLATFORM__ = {
    invoke: <T>(command: string, args?: Record<string, unknown>) => invoke(command, args) as Promise<T>,
    listen: async (event, listener) => listenDevEvent(event, listener),
  };
  w.__TAURI_INTERNALS__ = {
    invoke,
    transformCallback: (cb: unknown) => cb,
  };
  console.info("[pipi] dev mock installed（浏览器模式，无 Tauri 后端）");
}
