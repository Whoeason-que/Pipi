# Pipi

> 现在的 agent 应用都太重了。Pipi 想回到原点：**你创建的不是会话，是 Agent。**

Pipi 是用 Tauri 2.0 构建的、本地优先的 Agent 桌面应用，名字致敬 [pi](https://github.com/earendil-works/pi)。

## 仓库结构

`kernel/` 是 Rust 核心 workspace；`apps/tauri/` 是前端 + Tauri 壳的独立 workspace；`apps/rataui/` 是占位。
`mcp/` 与 `plugins/` 也是独立 workspace；`pipi-forum` 与 av（技能安装/CLI）已整理为可编译 crate，但暂不注册、不参与默认构建。
跨 workspace 依赖一律用 path；`.cargo/config.toml` 用相对路径让所有 workspace 共享仓库根的 `target/`。

## 为什么是 Pipi

以会话为中心的聊天应用有三个问题：状态无法沉淀、能力无法复用、上下文不透明。Pipi 把抽象上移一层：**Agent 是一等公民**。

| | 会话中心 | Agent 中心（Pipi） |
| --- | --- | --- |
| 核心对象 | Chat / Thread | Agent |
| 配置 | 散落在每个会话 | 沉淀在 Agent 上，一次配置持续生效 |
| 上下文 | 每次从零开始 | 工作目录、记忆、技能随 Agent 常驻 |
| 生命周期 | 聊完即弃 | Agent 长期存在，会话只是运行日志 |
| 数据 | 数据库 + 云同步 + 账号 | 一组本地文件 |

## 设计哲学

### 1. Agent 是一等公民，会话只是副产品

创建 Agent 就是声明一个持久实体：工作目录、技能、记忆、MCP 服务器和模型。会话只是它的一次运行记录，可以丢弃；Agent 本体永远在。

### 2. 一切皆文件

```
~/.pipi/
├── settings.json        # 全局设置：主题、提供商（密钥可引用环境变量）、压缩、重试
├── file-icon-theme.json # 文件图标主题（可选）
├── remote.json          # 远程访问配置（默认关闭）；remote-token 独立令牌 0600
├── web-push.json        # 显式订阅时创建（0600）
├── host.lock            # 宿主进程排他锁：同一数据根只允许一个宿主
└── agents/my-agent/
    ├── agent.json       # 清单：模型、工作目录、权限、沙箱、压缩阈值、MCP
    ├── agent.toml       # av 环境契约（必需）：env / requires / 素材路径
    ├── agent.lock       # 技能解析锁：技能 → 修订 + 内容哈希
    ├── harness/         # 契约声明的素材（默认位置）：AGENTS.md / skills/ / memory/
    ├── workspace/       # 默认工作区（也可指向任意本地路径）
    ├── jobs/            # 后台任务状态 JSONL + 输出日志
    ├── notebooks/       # 会话笔记本 <session-id>.md
    ├── sessions.git/    # 会话载体：git 分支，一轮一个 commit
    └── sessions/        # 旧 JSONL：仅显式导入时读取，导入后改名保留
```

全局技能 store 由 av 管理（`AV_HOME` 可覆盖）：

```
~/.av/skills.lock                  # 每个已装版本的来源、修订与内容哈希
~/.av/skills/<name>/<hash16>/      # 不可变内容目录，名字 = 内容 sha256 前 16 位
```

项目侧可选契约：`<项目根>/agent.toml`（随仓库提交）与 `agent.local.toml`（本地覆盖）。

- 没有数据库、没有私有格式、没有锁定。
- 任何编辑器都能改，git 是版本管理，网盘是同步。
- UI 只是这些文件之上的**视图和执行器**。

### 3. 小核心，组合优于配置

核心默认只启用 `read` / `write` / `edit` / `bash` / `memory` / `notebook`；交互会话另有宿主工具 `ask_question`（不属于工具白名单）。普通模式搜索走 `bash`（`rg` 优先）；规划模式有受限只读 `search_workspace`。历史里 `grep` / `glob` 只占 0.2% 调用且语义常错，2026-10-31 退役。`create_agent` / `run_agent` / `read_agent` 与后台任务工具都是显式启用的组合能力。

- **Skills**：Markdown 能力包，渐进加载（只常驻描述，正文按需 read）；全局 store 里的技能由契约 `use` 启用。
- **MCP**：标准工具协议，`agent.json` 声明即可接入。

### 4. 本地优先

数据全在本地，无账号、无云同步、无遥测。Rust 核心驱动 Agent 循环，前端只渲染。

### 桌面远程访问

「设置 → 远程访问」启动本机 Web 服务，桌面与远程浏览器共用同一个运行时：可配置端口、随应用启动、公开 HTTPS 地址与登录令牌。服务固定监听 `127.0.0.1`，外部经 Cloudflare Tunnel + Access 转发；远程服务运行或通知开启时关窗进托盘，停止远程不停止 Agent。生产包内置前端资源（开发模式需先 `npm run build`）。详见 [remote-access.md](docs/remote-access.md)。

## Agent 的组成

| 组件 | 载体 | 说明 |
| --- | --- | --- |
| 工作目录 | `agent.json` → `workspace` | 可操作范围，可指向任意本地项目，缺省为 Agent 目录内 `workspace/` |
| 模型 | `agent.json` → `provider` | OpenAI / Anthropic 兼容 API（流式）；`model` 只是展示标签 |
| 思考程度 | `provider.reasoningEffort`（会话可覆盖） | 模型默认 / 关闭 / 极低…最高；OpenAI 发 `reasoning_effort`，Claude 4.6+ 用 adaptive thinking，旧版按档位折算预算 |
| 系统指令 | `agent.toml` → `[resources].instructions`（默认 `harness/AGENTS.md`） | 每次运行注入为系统提示，是否取材由 `systemPrompt` 决定 |
| 技能 | `[resources.skills].sources` + 全局 store | 只常驻 frontmatter 描述，正文按需加载；`use` 声明启用的 store 技能 |
| 记忆 | `[resources].memory`（默认 `harness/memory/`） | `memory` 工具读写，跨会话；索引常驻，正文按需 read |
| 笔记本 | `agents/<name>/notebooks/<session-id>.md` | 会话级工作文档（Plan / Found / Walkthrough），右栏实时渲染；不自动注入 |
| 提示词策略 | `agent.json` → `systemPrompt` | `both`（默认）/ `agent` / `workspace` / `none`；只影响提示词，权限/沙箱/env/读取根不变 |
| 沙箱 | `agent.json` → `permissions.sandbox` | `read-only` / `workspace-write` / `danger-full-access`（唯一逃生门） |
| 工具开关 | `permissions.tools` | 基础工具按需启用；组合工具与后台任务必须显式开启 |
| Agent 分组 | `agent.json` → `subagent` | `false` 显示在 AGENTS；`create_agent` 创建时为 `true`，显示在 SUBS |
| 压缩阈值 | `compactThresholdPercent`（默认 75） | 上下文占窗口百分比；窗口未知（0）时不压缩 |
| 压缩后目标 | `compactTargetPercent` | 可选；决定摘要上限（≤20k）与保留尾部 |
| 请求重试 | `settings.json` → `retry` | `maxAttempts` / `baseDelayMs` / `maxDelayMs`；默认 3 次、1s 起指数退避、30s 封顶、25% 抖动、尊重 `Retry-After` |
| MCP | `agent.json` → `mcpServers` | stdio 服务器；工具名 `mcp__<server>__<tool>`，清单快照在 `mcp-cache/` |
| 环境契约 | `agent.toml`（必需）+ `agent.local.toml` + `agent.lock` | av 标准：env、工具链断言、素材路径、技能；启动时解析一次，秘密值永不内联 |
| 会话 | `sessions.git/` | 一轮一个 commit、一条 entry 一个文件；压缩＝新建分支，`git log` 即对话 |
| 后台任务 | `jobs/<job-id>.jsonl` + `.log` | shell 与 child Agent 的生命周期；重启后只显示 orphaned，不按 PID 接管 |

### OS 沙箱（唯一安全边界）

设计与迁移见 [os-sandbox.md](docs/os-sandbox.md)。命令文本不参与安全判定，旧命令策略与交互审批已删除：

- **Linux**：helper 装 Landlock（全盘只读 + `writable_roots`）与 seccomp（默认禁 `AF_INET`/`AF_INET6`），再 `exec` 真实命令；Landlock 需 5.13+，不满足即拒绝，不静默降级。
- **macOS**：同一 helper 生成 SBPL profile 并 `exec sandbox-exec`；**Windows**：暂无后端，非 `danger-full-access` 拒绝。
- helper 缺失同样拒绝。`PIPI_SANDBOX_BIN` 覆盖路径；`PIPI_SANDBOX_NETWORK=1` 临时放行网络；`PIPI_SANDBOX_WRITABLE` 追加可写根。
- `workspace-write` 限制内容与目录结构，不中介 `chmod`/`chown`/`utime`；授权范围内的破坏不在沙箱职责内。
- 发布包把 helper 作为 sidecar：`npm run dev` / `tauri:build` 先构建并用 `scripts/prepare-sidecar.mjs` 准备 `externalBin`。

**Agent 子进程内存**：Linux 把前台 bash、后台 shell 与 MCP 进程放进 `systemd --user` 的 `pipi-agents.slice`（合计 16 GiB、不用 swap）；宿主与 WebKit 不在限额内。需要 systemd 254+ 与用户总线，建不起来直接报错。

### 默认 Agent

首次启动（或 `~/.pipi/agents/Pipi/` 不存在）时播种名为 **Pipi** 的 Agent：全部基础工具、`workspace-write`、工作目录为自身 `workspace/`。已存在一律不覆盖；想重来请改名而不是删除。

## 架构

```
前端 React + TS ──IPC(invoke/events)──┐
apps/tauri/pipi（Tauri 薄壳，只转发）/ pipi-core::server（Web 宿主：axum + 鉴权）
pipi-core（宿主：runtime 多会话索引与装配 / commands 命令表 / events / background /
           tools / settings / mcp / terminal / workspace / remote / automation）
pipi-agent（单会话内核）· pipi-context（预算 / 压缩 / 重试退避）
pipi-prompt（Agent 环境、agent.toml 契约、技能发现、提示词）
pipi-protocol（契约）· pipi-session（git 载体）· pipi-tools · pipi-sandbox · pipi-provider
```

- 命令表只有一份（`kernel/crates/pipi-core/src/commands.rs`）：Tauri 用 `InvokeArgs`，Web 直接 `dispatch`，前端 `apps/tauri/src/ipc.ts` 是类型边界；契约测试核对三方与共享 wire 样例。
- 前端会话状态独立于组件：`session-runtime.ts` 订阅并按 `(Agent, sessionId)` 路由，`session-controller.ts` 负责水合、run 代际、停止与压缩重键；卸载视图不中止运行。
- 宿主事件都带 `agentName` + `sessionId` + `runId`。样式按 `styles/{foundation,components,features,content}` 组织，`styles.css` 只聚合（见 `apps/tauri/src/styles/README.md`）。

### 上下文压缩

拆成「计划 → 校验 → 应用/落盘」，策略只返回 `Plan`；按能否从原始历史重算分两类：

| 类别 | 例子 | 持久化 | 应用位置 |
| --- | --- | --- | --- |
| 投影式 `project` | 旧工具输出清理、边界硬裁 | 不落盘（回放重算） | `transform_context` |
| 替换式 `compact` | LLM 摘要、Agent 编辑 | `compaction` / `context_edit` 条目 | turn 边界或手动 |

- 触发只有一处：`Budget::trigger_tokens`（窗口 × 百分比，默认 75）；手动压缩跳过阈值，其余同路径（同一个 `run_compaction`）。
- 替换式两档：**摘要**（落 `keep_from_entry` + 摘要 + usage）与 **Agent 编辑**（完整历史编号后让模型返回 `clear_tool_results`/`drop_thinking`/`drop_turns` 清单，落 `context_edit`，不生成摘要）。
- 硬不变量由 `validate` / `validate_result` 把关：切点不孤立 toolResult、就地改写不改角色、压缩后破损度不增加。
- **默认分叉**新会话（`settings.compaction.forkBeforeCompact`），原会话保留；换账本是原地替换 writer/messages，先发旧 id 的 `session-switched`、后续事件用新 id。
- 改压缩必须跑 `pipi-context/tests/compaction_corpus.rs`。

### 请求重试

- provider 只分类（408/409/429/5xx、传输失败、工具参数截断 → 可重试；400/401/403/404/413/422、配额耗尽、请求构造错误 → 终态），带 `Retry-After`。
- 重发只在 agent_loop（退避与 `AbortSignal` 竞速，发 `retry_start`）。三条硬规则：用户中止永不重试；已输出正文不重放（只有工具调用块例外）；无进展超时最多额外 1 次。
- **协议协商**是唯一例外：400 + `ModelProtocolUnsupported` 时换协议再试一次（不占预算、仅 `auto`、受前两条约束），成功后记进程内 `learned_protocol`。
- 摘要调用共用策略；失败/中止保留已收正文与 thinking，未确认的工具调用丢弃。

### 并发模型

- 会话槽按 `(Agent 名, 会话 id)` 索引：同一 Agent 可同时开多条会话、各跑一轮，**没有并发上限**；但**同一会话同时只能跑一轮**（第二轮被拒，提示先停止或插话）。
- 压缩换 id 用 `SessionRekey` 搬条目（同一个 `AgentSession`，守卫/abort/writer 跟走）；`session_infos` 是「哪些会话在跑」的唯一来源。
- 前端离开会话不中止运行，切换 Agent/会话不被拦；`new_session` 只释放空闲会话。
- 桌面与内嵌 Web 共用 `RuntimeState`；独立 `pipi-server` 面向无桌面环境；同一数据目录同时只允许一个宿主（`host.lock`）。正常退出先拒绝新运行、等轮末提交，15 秒超时保留应用。

### 发送、引导与待发消息

运行中输入框：**引导**进入当前任务的下一次上下文，**排队**在任务结束后另起一轮；延迟发送 1–43200 分钟，到时等会话空闲再入队。停止或失败会暂停待发消息，压缩分叉后队列跟随新会话；队列在宿主内存，退出清空（见 [message-queue.md](docs/message-queue.md)）。

## 与 pi / opencode / codex 的关系

- **pi**：核心移植来源。`pipi-protocol`、`pipi-provider`（用 rig 承载协议层）、`pipi-agent::agent_loop`（事件流 + steering + 工具批次）、`pipi-tools`、`pipi-prompt::prompt`、`pipi-agent::session`、`pipi-context`（压缩/预算）、`pipi-prompt::skills`。有意推迟：hooks 全集、prepareNextTurn、其余 provider、图片工具。Pipi 新增：沙箱、Agent 注册表、模型目录、技能中心、论坛、自动化、memory/notebook 工具。
- **用量口径**：`Usage.input` 只计**未命中缓存**的 token，命中/写入在 `cache_read` / `cache_write`；「提示词 = input + cache_read + cache_write」「命中率 = cache_read / 提示词」。各协议上报口径不同，拆分统一在 `provider::from_rig_usage`，上层只读归一化值。
- **opencode / hermes**：「provider 交给第三方库」的决策、工具配对不变量（三层：批次中止仍产出错误结果、打开会话修尾部回合、发送前 `repair_tool_pairing`）、models.dev 目录与协议自动协商都来自 opencode；统计面板语义（滚动 N 次、命中率、数据不足省略）来自 hermes。
- **codex**：`SandboxMode` 与资源发现移植自它（Apache-2.0）；早期命令安全启发式已删除，由 OS 沙箱按能力集合执行。

## agent.toml 契约（av 标准）

契约内核在 [`kernel/crates/pipi-prompt/src/contract`](kernel/crates/pipi-prompt/src/contract)（宿主以库形态消费）；技能包的安装/同步/联网与 `av` CLI 已移到 `plugins/av`，暂不参与编译：

- 一切皆文件；`agent.toml` 由 cwd 向上找最近一份（`.git` 定项目根，不越界）。
- 分层合并：进程环境 → Agent 目录 → 项目 `agent.toml` → `agent.local.toml`；标量覆盖、映射合并、数组整体替换。
- 会话启动解析一次，bash 子进程环境整体重建（`env_clear` + envs）。
- fail-closed：未知键/段、取不到的秘密、requires 不可判定、路径逃逸都拒绝。
- 秘密永不内联，只接受 `{ env = "..." }` / `{ file = "..." }`（0600）引用；账本只记键与来源层。
- `AV` / `AV_*`（`AV_AGENT`、`AV_WORKSPACE`、`AV_SANDBOX`、`AV_SESSION`…）由运行时保留。

```toml
schema = 1
[env]
inherit = "all"                        # all | core | none
ignore = ["AWS_*", "OPENAI_API_KEY"]
set = { RUST_BACKTRACE = "1" }
path-prepend = ["/opt/homebrew/bin"]
[env.secrets]
GITHUB_TOKEN = { file = "~/.pipi/secrets/gh.token" }

[[requires]]                           # 只校验、不安装
command = "node"
version = ">=20"

[resources]
instructions = ["harness/AGENTS.md"]   # []=不要
memory = "harness/memory"              # 只有 Agent 层能声明
max-bytes = 16384
[resources.skills]
sources = [".pi/skills"]
use = ["pdf", "commit-helper"]         # 启用全局 store 技能
only = ["git-safety", "review-*"]
exclude = ["experimental-*"]
```

**Agent 层必需且编排素材路径**：`instructions` / `memory` / `skills.sources` 必须显式声明（`[]`=不要）；缺文件/段/项，或 canonicalize 出 Agent 目录即 fail-closed。路径相对声明它的契约文件解析（`~` 可展开），换布局只改契约与模板。

**项目层保持三态**：缺席 = 按约定发现（项目根到 cwd 的 `AGENTS.md` 链、`<workspace>/.pi/skills`），列表 = 完全替换，`[]` = 禁用。项目层**不得声明 `memory`，也不得声明身份与权限段**（`[model]`、`[permissions]`、`[tools]`、`[mcp.*]` 出现即硬错误）。

### 技能包管理（av skill）

**安装 ≠ 启用**，声明与解析分离：

- 安装来源支持 `owner/repo[@ref][#子目录]`、`gitlab:`、完整 git URL、本地目录与 tree URL；git 走系统 `git`，浅取到精确 commit（由 `plugins/av` 提供）。
- 启用：`[resources.skills] use`（三态：缺席=不启用 / 列表 / `[]`=禁用，最高层整体替换），解析结果写在同层 `agent.lock`（来源、ref、commit、哈希、路径）。
- **会话启动只读、不联网**：逐名解析到 store 内容目录并注入索引（目录进受信任读取根）；缺锁/条目/内容 fail-closed。安装/同步由 `plugins/av` 恢复后提供。
- `sync` 按锁重建（哈希必须一致）；`verify` 查漂移；`update` 重解析 ref；`remove [--purge]` 移除声明。
- 供应链：拒符号链接与路径逃逸，单技能 ≤500 文件 / 5 MiB。
- 前端「技能库」与 Agent 工作台「技能」页只做只读视图与启用声明；安装/同步入口随后续 av 恢复。

## 开发

依赖 Node.js ≥ 20、Rust stable；Linux 还需：

```bash
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

```bash
cd apps/tauri
npm install
npm run dev            # 唯一入口：桌面 1420 + mock 演示 1422
npm run tauri:build    # 打包

cd ../../kernel
cargo test -p pipi-agent -p pipi-core -p pipi-prompt
cargo check --workspace
```

| 端口 | 用途 |
| --- | --- |
| `1420` | Tauri 开发窗口（`npm run dev`） |
| `1421` | Web/远程宿主默认端口（**不随 `npm run dev` 启动**） |
| `1422` | mock 演示（`npm run dev` 顺带启动） |

- **一条命令、两个端口**：`1420` 只服务 Tauri 窗口（真实数据 + HMR；普通浏览器打开只显示入口提示）；`1422` 是同一命令顺带启动的 mock 演示（内存桩，不读写 `~/.pipi`）。浏览器里用真实数据请走「设置 → 远程访问」。`ui-tests/*.browser.html` 也可在 `npm run dev` 期间从 1420 打开。
- **桌面图标入口**：`npm run desktop:install` 安装“Pipi 源码版”；图标执行的也是 `npm run dev`，共享根 `target/`、1420 桌面与 1422 mock，日志在 `~/.cache/pipi/desktop-dev.log`。已有 dev 实例时再次启动会直接退出，不会重复编译或开第二个窗口。
- **benchmark**：`benchmarks/` 有 23 题 MCP 与 7 题浏览器任务，只用客观断言评分（`run_mcp.py` / `run_browser.sh` / `run_all.sh`）。

## Web/远程模式

- 内置 Web 宿主与桌面共用运行时：`cd apps/tauri && npm run build` 后 `cd ../../kernel && cargo run -p pipi-core --features server --bin pipi-server`，默认只监听 `127.0.0.1:1421`，适合 `tailscale serve 1421` 转发到 Tailnet 内的手机；运行时仍在电脑上。
- 需要认证时设 `PIPI_AUTH_TOKEN`，首次用带 token 的查询参数打开，服务写入 HttpOnly cookie，后续 API 与 WebSocket 自动携带。
- 改 `PIPI_SERVER_ADDR` 监听局域网/Tailnet 时必须启用 token 并配 Tailscale ACL；**不要用 Funnel 把有文件写入和 bash 能力的 Agent 暴露到公网**。详见 [remote-access.md](docs/remote-access.md)。

## 路线图

- [x] **M0** 骨架 · **M1½** 核心移植（pi → Rust） · **M2** Agent 管理（全字段编辑、memory 渐进召回）
- [x] **M3** Skills 与 MCP · **M4（部分）** 会话分叉与摘要压缩（模板市场、多语言未动） · **M5** 会话进 git（JSONL 载体删除）

## 致谢

- [pi](https://github.com/earendil-works/pi)：一切皆文件、小核心、渐进式上下文、会话即树。
- [openai/codex](https://github.com/openai/codex)：沙箱模式与资源发现的设计来源（Apache-2.0）。

## License

MIT（沙箱实现的设计移植自 Apache-2.0 项目 openai/codex；用户态命令安全代码已删除）。
