# AGENTS.md

给在此仓库工作的 AI 编码代理（以及人类协作者）的说明。

## 项目是什么

Pipi —— 一个以 **Agent（而非会话）** 为中心的本地优先桌面应用，Tauri 2.0 架构：
React + TypeScript 前端负责渲染，Rust 核心负责 Agent 循环、工具执行与文件存储。

**README.md 是设计北极星。** 提案任何新功能前，先对照其中的设计哲学：

1. Agent 是一等公民，会话只是副产品
2. 一切皆文件（不引入数据库、不引入私有格式）
3. 小核心，组合优于配置
4. 本地优先（无账号、无遥测）

## 代码结构

```
crates/pipi-protocol/ 契约层：DTO 与 wire 形状、会话条目格式与存储端口
                      （SessionLog / SessionRepo）、工具/权限/provider 端口，
                      以及跨层共用的零依赖助手（fs 守卫、文本转义、id、RetryHint）
crates/pipi-tools/    内置工具实现（bash/read/write/edit/memory/notebook；搜索走 bash，
                      内置 grep/glob 已于 2026-10-31 退役）
crates/pipi-sandbox/  OS 级沙箱：SandboxPolicy → Landlock + seccomp（Linux）/
                      Seatbelt（macOS），提供 pipi-sandbox helper 与库侧
                      Command 包装（唯一安全边界）
crates/pipi-provider/ 模型面：rig 的 HTTP/SSE 适配与错误分类（不做重发）+
                      models.dev 模型目录（拉取 / CURATION / 本地缓存）
crates/pipi-context/  上下文与运行策略：token 预算 / 裁剪与配对修复 / 压缩
                      流水线 / 重试退避（只依赖契约层，不碰载体与网络）
crates/pipi-session/  会话载体：git 分支（一轮一个 commit）、旧 JSONL 导入路径
                      （legacy）与内存测试账本（memory）；
                      唯一为会话存储 spawn git 的 crate
crates/pipi-forum/    论坛载体：纯文件的本地论坛（一个主题一个目录、一条帖子
                      一个文件）与 pipi-forum CLI；只依赖契约层
crates/pipi-automation/ 自动化任务：定义校验、调度计划、模板替换与纯文件存储；
                      只依赖契约层，不碰 tokio / 网络 / Agent 目录布局
crates/pipi-mcp/      MCP stdio 客户端：JSON-RPC 分帧、请求多路复用、子进程收尾；
                      只认协议，不依赖任何 Pipi crate（装配在宿主）
crates/pipi-terminal/ 用户终端：portable-pty 生命周期、有界输出环形缓冲（chunk seq
                      游标）与进程组收尾；不依赖任何 Pipi crate（装配在宿主）
crates/pipi-venv/     Agent 环境域：agents（清单与注册表、契约层收集、prompt
                      装配）/ av（agent.toml 契约 + 全局技能 store + `av` CLI）
                      / skills（技能中心）/ prompt（纯提示词层）
crates/pipi-agent/    L5 单会话内核：session（运行守卫 / abort / steering /
                      账本恢复 / 压缩编排）/ agent_loop / stats
crates/pipi-core/     宿主层：runtime（多会话索引、能力装配与调度）/ events /
                      background / commands（**宿主命令表**）/ settings /
                      tools（Agent 组合工具）/ approvals / mcp / terminal /
                      workspace / stats / notifications / remote / forum /
                      automation（调度器、执行器与命令视图）/ icon_themes；
                      `--features server` 的 Web 宿主
crates/pipi-test-support/ 测试脚手架（HOME/AV_HOME 串行化改写），仅 dev-dependency
crates/xtask/        仓库维护任务：cargo xtask arch 按 architecture.toml 检查
                     分层与依赖方向
crates/pipi/         Tauri 薄壳：commands.rs 只做 IPC 转发，不含业务逻辑；
                      browser/ 是平台浏览器适配器（不是 Agent 工具）
src/                 React + TypeScript 前端
```

前端会话投影由 `src/session-runtime.ts`（全局订阅、会话索引）与
`src/session-controller.ts`（水合、run 身份、停止、重键）拥有；界面组件只订阅
快照，不在卸载时停止运行，也不另注册宿主会话事件。**命令表只有一份**：
`crates/pipi-core/src/commands.rs` 定义每个命令的 `XxxArgs`（serde camelCase）、实现与
`dispatch`；两个壳只做转发（Tauri 用 `InvokeArgs<XxxArgs>` 扁平反序列化，Web
直接调 `dispatch`），`src/ipc.ts` 是前端侧的类型化边界。加命令 = 改
`COMMANDS` + 一个结构体 + 一个函数 + 两处一行转发，再跑 `npm run test:frontend`
（契约测试以 `commands.rs` 为准核对三方）与 `cargo test -p pipi-core`；wire 字段
变动同步 `ui-tests/fixtures/ipc-wire.json`。不要绕回 `invoke<T>(string)`，也不要在
壳层手写参数解析。
`crates/pipi-core/src/runtime/` 的子模块保持私有，公共调用继续经过 `runtime` 入口。
宿主事件载荷**一律**带身份 envelope（`agentName` + `sessionId` + `runId`）：
前端不再容忍「裸事件」形状（2026-10-05 删除），新增事件类型必须带这三个字段。

核心从 [pi](https://github.com/earendil-works/pi) 移植而来，模块映射与「有意
不移植清单」见 README「与 pi 的关系」一节。改核心逻辑前先看上游对应实现。
沙箱模式与早期的命令安全启发式移植自 openai/codex，映射见 README
「与 codex 的关系」（用户态命令安全实现已删除）。**安全边界是 `pipi-sandbox` 的 OS 沙箱**
（Linux Landlock + seccomp，macOS Seatbelt）：bash 与后台任务在真正 spawn 处
经 helper 挂沙箱，子进程自动继承。旧的命令文本策略与交互审批已删除；
非 `danger-full-access` 档位在 helper 不可用时**直接拒绝**，不要重新引入
用户态命令解析。helper 路径 `PIPI_SANDBOX_BIN`、网络临时开关
`PIPI_SANDBOX_NETWORK`、额外可写根 `PIPI_SANDBOX_WRITABLE`；新增 spawn 点必须
先想清楚它是否属于 Agent 可控执行（属于则走 `pipi_sandbox::tokio_command`）。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm install` | 安装前端依赖 |
| `npm run tauri:dev` | 启动开发模式（前端 + 桌面壳） |
| `npm run tauri:build` | 打包 |
| `cargo test -p pipi-core` | 宿主单元测试 + 集成回归（改宿主必跑） |
| `cargo test -p pipi-core --features server` | Web 宿主（鉴权 / 路由 / 静态回退）回归 |
| `cargo test -p pipi-tools` | 工具、命令策略与沙箱门控回归 |
| `cargo test -p pipi-sandbox` | OS 沙箱内核行为（Landlock/seccomp/helper 参数）回归；改沙箱必跑 |
| `npm run test:frontend` | 前端状态机、会话控制器、IPC 与 DTO 契约 |
| `npm run lint:styles` | 样式尺度漂移检查（字号 / 字重 / 字距 / 圆角 / 间距） |
| `npm run lint` | 前端 lint（oxlint；error/warn 分层见 `.oxlintrc.json`） |
| `cargo test -p pipi-venv` | 契约 / 技能 / 提示词测试（改 av 或技能必跑；含本地 git 安装端到端） |
| `cargo run -p pipi-venv --bin av -- skill list` | 调试 av CLI（`check`/`env`/`doctor`/`skill …`；`AV_HOME` 可隔离） |
| `cargo check --workspace` | 全量编译检查 |
| `cargo xtask arch` | 分层与依赖方向检查（改 `Cargo.toml` 依赖或新增 crate 必跑） |
| `cargo clippy --workspace --all-targets` | Rust lint |
| `npx tsc --noEmit` | 前端类型检查 |

## 约定

- Rust 数据模型一律 `derive(Serialize, Deserialize)` 并 `#[serde(rename_all = "camelCase")]`，与前端类型对齐。
- 消息 / 会话的 JSON 字段名与 pi 保持一致（`role`、`toolResult`、`toolCall`、`parentId`……），移植改动不许悄悄改格式。
- **会话载体是 git 分支，且是唯一载体**（`sessions.git`，见 `docs/git-session-store.md`）：一条 entry 一个文件、一轮一个 commit，**行格式与 JSONL 完全一致**（blob 内容就是今天那一行）。写入是缓冲式的，所以**提交点由内核决定**（`pipi-agent/src/session/commit.rs`）：轮末在 `harvest` 返回后、`run_compaction` 之前、运行守卫释放之前；轮外还有会话创建、env 记账、空闲换模型（模型身份变化才当场提交；只调思考档位的 model_change 留在缓冲随下一轮提交，归档/分叉/宿主退出前兜底）、异常终态的尾部修复；压缩分叉的新载体在换账本之前提交。提交失败不失败本轮（条目留在缓冲随下一轮自愈）。新增、续写、压缩、归档全在分支上；未迁移机器上的旧 `sessions/*.jsonl` 不再被运行时直接读取，只经显式 `import_sessions` 命令（或 `cargo run -p pipi-session --example import_legacy_sessions`）迁到 git 后才可用 —— 导入实现在 `pipi-session/src/legacy.rs`，幂等、原文件改名 `.jsonl.imported` 保留。
- **分层与依赖方向以 `architecture.toml` 为准**（`cargo xtask arch` 机检）：
  契约层（`pipi-protocol`）只放 DTO 与端口，不放实现；引擎（`pipi-agent`）不碰
  agent.toml 契约、不直连网络（provider 只以契约层端口出现），拥有单会话状态、运行守卫、恢复与压缩
  编排；宿主
  （`pipi-core`）持有命令表、多会话索引、能力装配、执行器调度与后台编排；Tauri 壳（`crates/pipi`）与 Web
  宿主（`pipi-core` 的 `server` feature）是薄壳，不写业务逻辑。
  改依赖或加 crate 先改 `architecture.toml` 再跑检查 —— 想放宽边界要在那里
  写明理由，不要在成员 `Cargo.toml` 里偷偷加。
- 不设转口 re-export：类型与逻辑由属主 crate 导出，消费者在自己的
  `Cargo.toml` 里直接依赖（`pipi-protocol` / `pipi-tools` / `pipi-provider` /
  `pipi-context` / `pipi-session` / `pipi-venv` / `pipi-agent` / `pipi-core`）。
  历史上 `pipi_core::{
  types,tools,permissions,provider,harness,skills,truncate,project_doc}`、`pipi-app`
  的整包 glob、`pipi_tools::{types, session}` 与 `resolve_write_path` 转发、
  `pipi_app::runtime::SessionSummary`、`src-tauri` 的 `ChatState` 别名均已删除；
  2026-10-12 的结构重构又把 `pipi-app` / `pipi-server` / `pipi-skills` /
  `pipi-catalog` / `pipi-harness` / `av` 并成 `pipi-core` / `pipi-venv` /
  `pipi-provider`，**旧 crate 名不要再出现在新代码里**。
- 模块与测试布局：单个模块文件超过 ~500 行**生产代码**就拆成目录
  （`foo/mod.rs` 放模块文档 + `mod` 声明 + `pub use` 门面，实现按**改动理由**分文件；
  测试行数不计入这 500 行）。**单元测试内联在被测文件底部**
  （`#[cfg(test)] mod tests { use super::*; … }`，与 quant 各 Rust 仓一致）：
  测哪个文件就放哪个文件，确实横跨多个兄弟文件的（整模块不变量）放该目录模块的
  `mod.rs`；不再建 `src/foo/tests.rs` / `<name>_tests.rs`，也不用 `#[path]`。
  跨文件共用的 fixture 进 crate 根的 `src/test_support.rs`（`mod test_support;`），
  只在模块内共用的夹具放模块自己的 `test_support.rs`（`#[cfg(test)] mod test_support;`），
  测试用 `use crate::test_support::…` 引用。临时目录一律
  `pipi_test_support::temp_dir(prefix)`，不要再手写一份。**集成测试（只用 pub API、
  编译成独立 crate）放 `crates/<crate>/tests/*.rs`，无需任何声明**：整条链路 /
  整个生命周期的黑盒回归都放这里（如 `pipi-sandbox/tests/linux_policy.rs`、
  `pipi-venv/tests/skill_lifecycle.rs`、`pipi-context/tests/compaction_corpus.rs`），只走公开入口的用例不要塞回单元测试。
  `mod.rs` 里的 `pub use` 是 Rust 模块系统要求的门面，**不是**被禁止的转口
  re-export —— 后者指的是跨 crate 的整包转发。
- Cargo 是 workspace 结构（edition 2024，rust-version 1.95）：版本 / edition 在根
  `Cargo.toml` 的 `[workspace.package]`，依赖版本与内部路径依赖都在
  `[workspace.dependencies]`，成员一律用 `version.workspace = true` /
  `{ workspace = true }` 继承，不要在成员里硬编码版本。一个坑：
  `default-features` 只有在工作区条目里也显式写了才会被成员覆盖（不写就静默
  忽略、默认特性照开）——`av` 的 `search` 与 `reqwest` 靠这条维持「不同成员用
  不同默认特性」，别删工作区条目里的 `default-features`。
- 测试里改写进程环境（`HOME` / `AV_HOME` / `PIPI_HOME`）走
  `pipi_test_support::{set_env_var, remove_env_var}`：edition 2024 起
  `std::env::set_var` 是 unsafe，unsafe 块与 `SAFETY` 说明收敛在那里；调用方
  必须先持有 `pipi_test_support::HOME_LOCK`（每个测试进程一把，**全仓库只有这
  一把锁** —— 曾出现 av 自建 `AV_HOME_LOCK` 与它并行、合并成 `pipi-venv` 后
  偶发失败）。**读取方同样要持锁**：断言 `~/.pipi/agents/...` 这类派生路径的
  用例若在别人改 HOME 的中途读取，会看到跨状态的结果。
- Agent 数据根目录是 `~/.pipi/agents/<name>/`，结构见 README；不要把 Agent 状态存到别处。
  **Agent 侧素材（指令 / 记忆 / 技能来源）的路径权威在 `agent.toml`**：agent 层契约必需，
  `[resources].instructions`、`[resources].memory`、`[resources].skills.sources` 三项必须显式
  声明（`[]` = 这一项不要），缺契约 / 缺段 / 缺项 / 路径 canonicalize 后逃出 Agent 目录，
  一律 fail-closed。解析只有一处 —— `pipi-venv/src/agents/contract.rs` 的 `agent_material`；
  提示词、工具上下文（记忆目录与技能读取根）、文件编辑器都走它，**不要在别处拼 `harness/`
  或手写 `join("memory")`**。`harness/` 只是 `DEFAULT_AGENT_CONTRACT` 里的默认值：
  换布局 = 改模板 + 改存量契约，不动组装逻辑（`create_agent` 与 `skills::enable` 共用同一份模板）。
  **项目层不得声明 `[resources].memory`**（`merge_layers` 按 `LayerKind` 判，克隆来的仓库
  不能改 Agent 的记忆写入位置）；`.pi/skills` 是**工作区侧**的约定目录，与 Agent 侧不是一回事；
  `.agents/` 不是任何默认约定（只有契约 `sources` 显式声明才读）。文件编辑器允许的相对路径、
  `list_agent_files` 的 wire 形状（`instructions` / `memory` / `memoryPrefix`）也都从契约派生。
  `agent.json` 的 `systemPrompt` 策略（`both` / `agent` / `workspace` / `none`）**只决定哪一侧
  的素材进系统提示**：env、权限、沙箱与受信任读取根一律与它无关，别把策略判断塞进
  `build_tool_context`；`none` 走「组装返回空串、`stream.rs` 的 `!is_empty()` 不发 system」。
- **notebook 是会话级文件，不是 Agent 记忆**：`<Agent 目录>/notebooks/<session-id>.md`，
  路径推导只有 `pipi_venv::agents::notebook_path` 一处（工具上下文与 `read_notebook`
  命令共用），会话 id 必须过单段校验（不安全就返回 `None`，不退化成机器路径）。
  工具只在自己的文件上读写（原子替换、拒绝符号链接、64 KiB 上限）；内容**不自动
  注入**上下文，恢复会话时模型用 `notebook` 工具按需 read（与 memory 的渐进召回同一
  取向）。存量 Agent 的显式 `permissions.tools` 由 `list_agents_bootstrapped` 里的
  `migrate_tool_lists` 幂等追加：按 `serde_json::Value` 改数组（typed 往返会丢未知键）、
  跳过子 Agent 与 `.archive`。右栏「笔记本」tab 走 `read_notebook` 单独读取，不从
  会话事件里猜。
- **用户终端是工作区级基础设施，不是 Agent 工具**：PTY 生命周期在
  `crates/pipi-terminal`（只依赖 portable-pty，不认识 Agent / 权限；约 2 MiB 环形
  缓冲 + chunk seq 游标、`setsid` 后整组 HUP/TERM/KILL），装配（`$SHELL -l`、cwd、
  env）在 `pipi-core/src/terminal.rs`。终端按 **canonical workspace** 归属：同一
  工作区的所有 Agent / 会话共享，切换会话、离开页面或压缩分叉都不杀进程；左侧
  导航页与聊天右栏只是两个展示入口。**它由用户驱动，不是 Agent 可控执行，因此
  不走 `pipi_sandbox`**（与 zcode/opencode 的用户终端一致）；不要把它注册成工具，
  未来「Agent 辅助操作用户终端」需要单独的用户授权设计。输出**不要走 `EventHub`**
  （容量 1024，高频输出会挤掉 agent 事件；Web 端也只有服务端→客户端文本帧）：
  `read_terminal(afterSeq, waitMs)` 做有界长轮询，输入与尺寸是普通命令。
  归档/删除 Agent 时只在该工作区不再被任何活跃 Agent 使用后才收终端；宿主退出
  统一收尾。改这里必须跑 `cargo test -p pipi-terminal`、`cargo test -p pipi-core`
  与契约测试。
- **MCP 是宿主能力，不是工具实现**：协议客户端在 `crates/pipi-mcp`（不依赖任何
  Pipi crate；沙箱/env/cwd 由宿主装配），连接与工具清单缓存在 `pipi-core::mcp`。
  `prepare` 是同步的（在 `send_prompt_locked` 里调用，持会话锁不能 await），连接
  在后台建立，注册表每轮只声明**当时已知**的清单；`<Agent>/mcp-cache/<server>.json`
  是重启后第一轮的快照，配置指纹（命令/参数/env/cwd/沙箱）变了就作废。工具名
  `mcp__<server>__<tool>`（供应商限制 `[A-Za-z0-9_-]{1,64}`），所以
  `AgentTool::name` 返回 `&str` 而不是 `&'static str`。**启用服务器即授权**，不走
  `permissions.tools`（那份白名单只管内置工具）；进程经 `pipi_sandbox` spawn、
  默认跟随 Agent 档位，`mcpServers[].sandbox` 可单独覆盖；env 只取 av 契约解析
  结果，`${VAR}` 缺值 fail-closed。`timeoutSeconds` / `startupTimeoutSeconds` 按
  服务器可配；`parallelCalls` 默认 `false`（同一服务器的调用串行 —— 协议允许并发，
  但很多服务器假设串行，别擅自改默认）。工具调用受 `AbortSignal` 约束：中止时
  客户端放弃等待并发 `notifications/cancelled`（服务器可能仍执行完）。文本结果
  统一走 `pipi_tools::truncate`（2000 行 / 50 KiB），`structuredContent` 超过
  64 KiB 不落盘；`list_changed` 由宿主的 watcher 重列并更新快照。加 HTTP/OAuth
  传输前先改 `architecture.toml` 里 `pipi-mcp` 的 `forbid` 口径，别顺手把
  reqwest 链进去。`pipi-mcp` 是官方 `rmcp` 的薄适配（只启用 `client` +
  `transport-child-process`；子进程经 `process-wrap` 的 `ProcessGroup::leader()`
  整组收尾，spawn 处仍挂 `pipi-sandbox`），工具子集、`tools/list` 三重限额、
  stderr 尾与超时语义留在适配层；模块文档见 `crates/pipi-mcp/src/lib.rs`。
- 错误处理：Tauri command 返回 `Result<T, String>`，消息一律用可读的英文（English）。
- 前端样式遵守 `src/styles/README.md` 的尺度：六档字号（12/14/16/18/20/24）、
  行高 `--leading-*`、三档字重 `--weight-*`、三档字距 `--tracking-*`、四档圆角
  （4/8/12/16）与 2px 间距网格；颜色只走 `src/theme` 的主题令牌
  （`tokens.css` 只是主题注入前的兜底，改色两处都要同步）。
  `npm run lint:styles` 会拦手写 13.5px 字号、1.45 行高、500 字重、7px gap 这类新漂移。
- 前端依赖走白名单，样式仍然手写；新增依赖需要充分理由。已批准的依赖：
  - react-markdown + remark-gfm + shiki（agent 输出的 Markdown 渲染，
    见 src/Markdown.tsx；不启用 rehype-raw，模型输出不可信）——代码高亮走
    src/highlight.ts 的按需语言加载与自有 `pipi-code` 主题，不支持/未加载的
    围栏语言回退纯文本，不阻塞消息渲染；
  - react-select（模型/供应商选择器的搜索与键盘导航，见 src/Select.tsx）——统一以
    `unstyled` + 自有 `.pipi-select__*` 样式使用，不让第三方样式体系渗进来；
  - radix-ui（`DropdownMenu` / `Dialog` 等无头行为：定位、碰撞翻转、焦点陷阱、
    背景 inert、滚动锁，见 src/components/ActionMenu.tsx 与 ConfirmModal.tsx）——
    只借行为，外观仍由 `.action-menu` / `.modal` 自有 CSS 拥有；
  - @tanstack/react-virtual（会话时间线的动态行虚拟化，见
    src/chat/ChatTimeline.tsx）——搜索跳转与流式贴底由块索引/测量回调协作；
    新的贴底或跳转逻辑走 ChatTimeline 的 `pinnedToBottom` / `scrollToIndex`，
    不要在别处另写一套按 `scrollHeight` 的跟随；
  - @pierre/diffs（统一 diff 的渲染：Shiki 语法高亮、逐词差异、行号，见
    src/files/DiffView.tsx）——正文在 shadow DOM 内，背景/行色通过 `--diffs-*`
    变量映射到工作台令牌；patch 只有局部上下文，固定 `hunkSeparators: "simple"`
    并禁用 worker pool。`diff.ts` 的 `normalizePatch` 只给 hunk 内缺失前导空格的
    空上下文行补一个空格，别把 hunk 外的空行/文件分隔改掉；
  - @xterm/xterm + @xterm/addon-fit（用户终端的屏幕渲染与尺寸自适应，见
    src/terminal/）——xterm 只拥有终端内部结构，容器/标签/工具栏仍由
    terminal.css 与自有组件拥有；主题从 `--card` / `--fg` / `--accent` 等 token
    生成，v1 不引入 WebGL / 搜索 / 剪贴板 addon。终端输入输出走
    `read_terminal` 游标长轮询与 `write_terminal`，不要另起一套 `scrollHeight`
    跟随或把 PTY 字节塞进宿主事件总线。
  - lucide-react（全应用线性图标，见 src/icons.tsx）——原图标是 Feather 的手工子集，
    Feather 已停更；icons.tsx 只做别名层，统一 24 viewBox / stroke 1.6 / 默认 15px，
    产品语义图标允许保留少量自绘。调用方继续用 `IconXxx` 名称，不直接 import lucide；
  - cmdk（命令面板的过滤、键盘导航与 combobox/listbox 无障碍原语，见
    src/components/QuickPicker.tsx 与 src/app/CommandPalette.tsx）——只借行为，
    外观仍由 `.quick-picker` / `.palette-*` 自有 CSS 拥有；多词 AND 过滤走
    自定义 `filter`，不要退回手写键盘列表；
  - react-error-boundary（顶层 `AppErrorBoundary` 与分区 `PaneErrorBoundary`，
    见 src/components/AppErrorBoundary.tsx）——错误只 `console.error`，不上报；
    分区边界用 `resetKeys` 跟随 Agent / 会话切换复位；
  - react-textarea-autosize（会话输入框的自动高度，见 src/chat/ChatComposer.tsx）——
    `minRows` / `maxRows` 与 `.composer textarea` 的 180px 上限对齐；不要回退手写
    `scrollHeight` + `style.height` 的高度计算。
- 模型目录（提供商与模型清单）**不再手写或生成**：运行时从 models.dev 拉取并缓存到
  `~/.pipi/cache/models.json`，实现见 `crates/pipi-provider/src/catalog/mod.rs`。上游给的是
  AI SDK 语义的 baseUrl，未经 `CURATION` 表核实不得直接当 Pipi 的 baseUrl 使用。
- 协议有两层，别只读一层：**provider 级**（上游 npm / CURATION 核实）与**模型级覆盖**
  （上游 `model.provider.npm` —— 很多网关按模型分协议，例：opencode zen/go 的 Claude 系
  只有 Anthropic Messages，其余模型只有 OpenAI 兼容）。模型级映射不到 Pipi 支持的两种
  协议（如 `@ai-sdk/google`）的模型**跳过**，不猜协议。宿主在每次 run 前用
  `pipi_provider::effective_api` 解析出实际协议（顺序：运行期实证 → 目录模型级 →
  目录 provider 级 → 绑定声明）并写进 `Model.api`；provider 按每次请求的 `Model.api`
  分派（不缓存协议），`provider_for()` 无参。设置里的 `ProviderConfig.apiMode` 决定谁
  说话：`auto`（默认，旧 settings 缺字段即 auto）按上面的顺序解析；`manual`（表单里
  显式选了协议）= 用户钉死，目录与协商都不参与。改这里必须跑 `cargo test -p pipi-provider`、
  `cargo test -p pipi-core`（含 `tests/protocol_negotiation.rs`）与 `npm run test:frontend`。
- 目录骨架必须与 README「Agent 的组成」表格一致；改动时两边同步更新。
- provider 协议层用 rig（`rig` crate，依赖重命名自 rig-core）：新增 provider
  能力优先看 rig 是否已支持，不要回退到手写 SSE；映射偏差记录在 provider.rs。
  rig 破坏性变更很频繁：0.43 是 wire + transport + fold 重写（client 由配置
  `.connect(transport)` 组装、流事件是 part 生命周期、`Usage` 计数全是
  `Option<u64>`），升级大版本前先读它的 CHANGELOG，别按旧 API 猜。
- 统计口径（`pipi-agent/src/stats.rs`，移植自 hermes）：滚动窗口 N=10、命中率 = cache_read/prompt、
  数据不足时省略而非显示 0 —— 改统计先对齐这三个语义。用量口径同 pi：`Usage.input`
  只计未命中缓存的提示词 token（rig 0.43 起各供应商上报的 `input_tokens` 都含缓存
  读写，拆分统一在 `provider::from_rig_usage` 完成）；读用量一律用 `Usage::prompt_tokens()`，不要再自行
  相加 —— 相加会把命中量算两遍，命中率恒为 50%。摘要压缩这类一次性调用的用量走
  `SessionStatsTracker::record_ledger`（只进累计值，不改写「当前上下文占用」）。
- 上下文压缩（`pipi-context/src/compaction/`）分两类，加档位前先判断属于哪类：**投影式**
  （`project` 路径：纯函数、确定性、可从原始历史重算 → **不落盘**，只在
  `transform_context` 里应用；写进历史会造成 live 与重开不一致）与**替换式**
  （`compact` 路径：信息已丢失 → 必须落盘成 `compaction` / `context_edit` 条目并在回放时重建）。
  档位是具象类型、顺序写死在各自的入口里（不引入 trait 对象）；
  策略只能返回 `Plan`，不得直接改 `messages`；切点不得孤立 toolResult、就地改写
  不得改角色、压缩后破损度不得增加 —— 这些不变量统一由 `validate` /
  `validate_result` 把关（fail-closed），预算参数集中在 `Budget::from_window`。
  改压缩必须跑 `pipi-context/tests/compaction_corpus.rs`（真实会话 + 合成语料的不变量回归）。
  触发口径只有一处：`Budget::trigger_tokens`（窗口 × 百分比，Agent 级
  `agent.json.compactThresholdPercent`，默认 75）；可选的
  `agent.json.compactTargetPercent` 同时决定摘要输出上限（压缩前估算 token ×
  百分比，封顶 20k）与保留的近期原文，缺失时摘要沿用固定预算（13,107）、尾部
  沿用固定 2 万 token 预算，不改变触发线。摘要撞输出上限时把截断文本压短重试
  一次，仍截断则 fail-closed 丢弃。手动压缩与自动压缩共用
  `pipi-agent::session` 内部的 `run_compaction`，差别只在手动触发标记（手动跳过阈值预检，
  并且要在首尾补一对 AgentStart/AgentEnd —— 前端靠 agent_end 落 running）。
  压缩默认**分叉**（settings 的 `compaction.forkBeforeCompact`）：压缩写进新会话，
  原会话记录保留。宿主不再自动归档原会话（`archiveOriginal` 只是旧 settings 的
  兼容字段，两条宿主路径恒传 `archive_original: false`；引擎能力保留给内核测试）。
  换会话是**原地替换
  writer 与 messages**（`running`/`abort`/`steering` 必须共享同一批对象，重建
  Session 会让停止按钮与 steering 断链），并且**事件身份必须跟着切换**：
  `session-switched` 用旧 id（前端此刻身份还是旧的）、后续事件用新 id；
  若要归档原会话，只在旧 writer 关闭之后做 —— 否则 Linux 上打开的 fd 会继续往被移动的文件追加。
- 替换式有两档（`CompactMode::{Summary, Edit}`，手动 `compact_now` 带 `mode`）：
  **摘要**（`LlmSummarize`，注入摘要 + `keep_from_entry`）与 **Agent 编辑**
  （`LlmEdit`，一次性把完整历史编号发给模型，模型只返回
  `clear_tool_results` / `drop_thinking` / `drop_turns` 的 JSON 清单）。编辑档
  不生成摘要，落 `context_edit` 条目：`cleared`（条目 id + 占位文本，回放不依赖
  `pipi-context`）、`removed`（整轮展开的条目 id）、`thinking_removed`（剥
  Thinking 块的 assistant 条目 id）。保护首条 user、摘要消息、最近
  `keep_budget_for(tokens)` 的尾部与最后一条 assistant；`drop_turns` 必须整轮
  删除，删/改不得重叠。`replay` 与 `track_message_ids` 必须同步（只有 `removed`
  改变 id 序列）。编辑档与摘要共用 `Budget` / `CompactionPolicy` / `run_compaction`
  / 分叉归档路径；手动按钮先在 UI 用，自动触发留待后续。完整历史要能塞进一次
  请求：估算输入 ≤ 100k 且 `输入 + 8k ≤ model.context_window`，超过提示改用
  Summarize。改这一档必须跑 `pipi-core/tests/compaction_runtime.rs` 的
  `agent_edit_*` 与 `pipi-protocol` / `pipi-session` 的回放/映射测试。
- 并发模型是**按会话**的：`RuntimeState` 的会话槽是
  `Mutex<HashMap<SessionKey, HostSession>>`，`SessionKey = (Agent 名, 会话 id)` ——
  同一个 Agent 可以同时开多条会话、每条各跑一轮，数量不限（**没有并发上限，别引入
  全局信号量**）。守卫也按会话：**同一条会话同时只能跑一轮是硬不变量**（第二轮必须
  拒绝并提示先停止或走 steering），别的会话照跑。压缩分叉换 id 时要把条目从旧键
  搬到新键（`SessionRekey`，同一条 `AgentSession`、新 id），并保持 `session-switched` 的语义。
  所有会话类命令都带 `agentName` + `sessionId`；`session_infos` 是「哪些会话在跑」
  的唯一来源。改这里必须跑 `pipi-core/tests/concurrent_sessions.rs`（多 Agent 同时跑、
  **同一个 Agent 两条会话同时跑**、停一条不影响其他、只释放空闲会话、事件与落盘
  互不串），并且别把前端拖回去：ChatView 卸载**不得**中止运行、切换 Agent 或切换
  会话**不得**被拦（后台运行是产品行为，不是 bug）。
- 后台任务的完成通知是**推送式**的：`BackgroundTaskInfo.subscribe` 默认 `true`
  （`submit_background_task` / `run_agent(background:true)` 都有该参数），
  `BackgroundTaskManager` 的终态广播由宿主唤醒器订阅（`runtime/background_wake.rs`）：
  空闲会话直接起一轮、运行中排进现有队列，300ms 窗口内按会话合并。通知以
  `background_result` 条目落账（回放成带 `<background task result>` 标签的 User
  消息，前端渲染成通知卡），**不要再给它追加一条 Message 条目**；`terminated` /
  `orphaned` / 已被 `query_background_tasks`（含 `waitMs`）观测过的终态不唤醒。
  唤醒器需要 `Arc<RuntimeState>`，宿主壳在 `Arc::new(RuntimeState::new(..))` 后
  必须调用一次 `start_background_waker()`（新增宿主壳不要漏）。改订阅语义先更新
  `background_wake::is_wakeable` 的表驱动测试与 README「后台任务」段。
- 权限是安全边界：唯一实现在 `pipi-sandbox`（Linux Landlock + seccomp，macOS
  Seatbelt）。bash 与后台任务在真正 spawn 处经 `pipi_sandbox::tokio_command`
  包装；非 `danger-full-access` 档位在 helper 缺失、Landlock 不可用或策略构造
  失败时**直接拒绝**，不要退回用户态命令解析。改沙箱必须跑
  `cargo test -p pipi-sandbox`（黑盒断言写越界 / read-only / 网络 / helper 缺失）
  与 `cargo test -p pipi-tools`（工具侧门控）。`resolve_write_path` /
  `resolve_read_path` 仍用于 write/edit/read/memory 的 UX containment（报错更
  清晰、防手滑），但它们**不是**执行边界；不要再按命令文本增加安全规则。
- 请求重试分两层，别把重试加到 provider 层：**provider 只分类**（rig 的结构化错误
  → 可重试 / 终态 + `Retry-After`，见 `pipi-provider/src/classify.rs` 的
  `classify_rig_error`，`mod classify` 是私有的、不对外导出），**重发只在
  agent_loop 一处做**（`stream_assistant_response` 的尝试循环；摘要调用在
  `compaction::llm` 自己那层共用同一策略）—— 双层重试会放大成 N×M 次请求。
  三条不变量：**用户中止永远不可重试**；**已经输出过正文的那一轮不重放**（例外是
  只有工具调用块，半截参数绝不交给工具执行）；**无进展超时最多额外重试 1 次**。
  改分类表或判定规则必须更新 `retry.rs` 的表驱动测试与 `tests/retry_runtime.rs`。
  **协议协商是这条规则唯一的例外**：端点回报「模型不支持这个协议」时（400 +
  `ModelProtocolUnsupported`，识别见 `pipi-provider/src/classify.rs` 的
  `protocol_mismatch`），agent_loop 换另一种
  协议再试一次 —— 它不是故障重试（不占重试预算、不发 RetryStart、最多一次），同样受
  「已中止 / 已输出正文不重放」约束，且只在 `auto` 协议模式下发生；成功的那套协议由
  provider 记进进程内记忆（`learned_protocol`），后续请求（含压缩摘要）直接命中，
  不落盘、不改 settings。摘要调用自身不参与协商。
- agent.toml 契约（`crates/pipi-venv/src/av`，README「agent.toml 契约（av 标准）」一节）：
  未知键/未知段一律拒绝、秘密值只许引用式（永不内联）、`AV_*` 是运行时
  保留命名空间、项目层文件不得声明身份与权限段 —— 改 schema/合并/解析
  逻辑必须带测试，宁可拒绝不可放行；工具子进程环境一律取
  `ToolContext.resolved_env`（会话启动解析一次），不许在 spawn 点读进程环境。
- 技能包管理（`pipi-venv` 的 `av::{store,sources,install}`）：全局 store 在
  `~/.av/skills/<name>/<hash16>/`（内容寻址、发布后不可变，同名多版本并存）。
  **安装 ≠ 启用** —— `[resources.skills].use` 声明才生效，同层 `agent.lock`
  是解析权威；**会话启动只读、不联网**，缺锁/缺内容即 fail-closed 并提示
  `av skill sync`；写入只发生在用户显式触发时 —— `av skill install/add/sync/
  update/remove`，或应用内技能面板（`pipi-venv::skills`，走同一份 av
  实现：`av::contract_edit` 编辑 `use`、`av::store::write_text_atomic` 落盘、
  `av::install` 物化），任何隐式写入都不允许。git 一律 spawn 系统 `git`
  （不引 git2），来源不接受符号链接，单技能限额 500 文件 / 5 MiB。改
  store/lock/sources/install/contract_edit 必须带测试（篡改、逃逸、限额、
  修订钉扎、锁不一致拒绝、编辑后 schema 校验），并保持 `av` CLI 的 `--json`
  与退出码 0/1 约定。`~/.pipi` 与 `~/.av` 的路径拼装一律走 `pipi_venv::av::paths`
  （`PIPI_HOME`/`AV_HOME` 可覆盖），不许在别处手写。`search` feature 只属于
  av CLI（`pipi-core` 以 `default-features = false` 依赖 `pipi-venv`），不要把
  HTTP 客户端链进桌面应用；`pipi-venv::skills` 的 `install_skill` /
  `sync_agent_skills` / `verify_store_skills` 会阻塞甚至联网，宿主必须放到
  阻塞线程池（Tauri/Web 都不许在事件循环上直接调）。
