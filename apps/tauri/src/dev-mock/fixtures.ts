// dev mock 的静态演示数据：Agent、会话消息、目录、设置、技能与论坛。
import type { AgentDefinition, Settings } from "../types";
import type { ModelCatalog } from "../catalog";
import { DEMO_WORKSPACE } from "../dev-workspace";
import { readStored } from "../storage.ts";

export const demoAgent: AgentDefinition = {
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

export const initialDemoMessages: Array<Record<string, unknown>> = [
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
export let messages = run_agent_loop(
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


export const demoPeer: AgentDefinition = {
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
export const demoAgents = [demoAgent, demoPeer];

export const peerDemoMessages: Array<Record<string, unknown>> = [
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

export const demoCatalog: ModelCatalog = {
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

export const settings: Settings = {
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
export const demoSkillLibrary: Array<Record<string, unknown>> = [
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
export const demoForumThreads: Array<{ thread: Record<string, unknown>; posts: Array<Record<string, unknown>> }> = [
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


export const demoSvg = (text: string, color: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="5" fill="${color}"/><text x="12" y="16" text-anchor="middle" font-family="sans-serif" font-weight="bold" font-size="9" fill="white">${text}</text></svg>`)}`;

export const demoIconTheme = {
  iconDefinitions: { code: { iconPath: demoSvg("TS", "#3976b8") }, doc: { iconPath: demoSvg("M", "#458b73") }, folder: { iconPath: demoSvg("◆", "#b68d4b") } },
  fileExtensions: { ts: "code", tsx: "code", md: "doc" }, folder: "folder",
};
