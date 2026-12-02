# AGENTS.md

给在本仓库工作的 AI 编码代理的说明。**README.md 是设计北极星**：提案前先对照四条哲学（Agent 是一等公民、一切皆文件、小核心组合优于配置、本地优先）。

## 代码结构

```
kernel/                  独立 workspace（Rust 核心，crates/pipi-*）
  crates/pipi-protocol/  契约层：DTO/wire、会话条目、端口、零依赖助手
  crates/pipi-tools/     内置工具（bash/read/write/edit/memory/notebook）
  crates/pipi-sandbox/   OS 沙箱 + helper（唯一安全边界）
  crates/pipi-provider/  rig 适配与错误分类 + models.dev 目录
  crates/pipi-context/   预算 / 裁剪 / 压缩 / 重试退避
  crates/pipi-session/   会话载体：git 分支、legacy 导入、内存账本
  crates/pipi-automation/ 自动化定义 / 调度 / 模板 / 文件存储
  crates/pipi-mcp/       MCP stdio 客户端
  crates/pipi-terminal/  用户终端 PTY + 环形缓冲
  crates/pipi-prompt/    Agent 环境：agents / contract（agent.toml）/ skills / prompt
  crates/pipi-agent/     单会话内核
  crates/pipi-core/      宿主：runtime / commands / events / background / settings /
                         tools / approvals / mcp / terminal / workspace / remote / automation
  apps/tauri/              独立 workspace：npm 前端（src/、ui-tests/）+ Tauri 壳（pipi/）
mcp/  plugins/           独立 workspace；pipi-forum 与 av 已是可编译 crate，但暂不注册
scripts/ docs/ benchmarks/
```

前端会话投影归 `apps/tauri/src/session-runtime.ts`（订阅、索引）与 `session-controller.ts`（水合、run 身份、停止、重键）；组件只订阅快照，卸载不停止运行。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `cd apps/tauri && npm run dev` | 唯一桌面开发入口（真实数据 + HMR；桌面图标跑 `scripts/dev.mjs` + `PIPI_DESKTOP_NO_WATCH=1`） |
| `cd apps/tauri && npm run dev:web` / `dev:mock` | 只起 Vite（1420）/ 浏览器演示数据（1422） |
| `cd apps/tauri && npm run tauri:build` | 打包 |
| `cd kernel && cargo test -p pipi-core`（`--features server` 测 Web） | 宿主回归（改宿主必跑） |
| `cd kernel && cargo test -p pipi-tools` / `-p pipi-sandbox` / `-p pipi-prompt` | 工具门控 / 沙箱黑盒 / 契约与技能 |
| `cd apps/tauri && npm run test:frontend` | 前端状态机与 IPC/DTO 契约 |
| `cd apps/tauri && npm run lint` / `lint:styles` / `npx tsc --noEmit` | 前端 lint / 样式尺度 / 类型 |
| `cd kernel && cargo check --workspace` / `cargo clippy --workspace --all-targets` | 编译 / lint |

## 约定

- **wire**：Rust 模型 `Serialize/Deserialize` + `#[serde(rename_all = "camelCase")]`；消息/会话字段名与 pi 一致（`role`、`toolResult`、`toolCall`…）。命令错误用英文。
- **命令表只有一份**：`kernel/crates/pipi-core/src/commands.rs` 的 `XxxArgs`+实现+`dispatch`；两个壳只转发（Tauri `InvokeArgs`、Web 直接调），`apps/tauri/src/ipc.ts` 是前端类型边界。加命令 = `COMMANDS`+结构体+函数+两处一行转发+前端契约测试+`cargo test -p pipi-core`；wire 变动同步 `ui-tests/fixtures/ipc-wire.json`。不要用 `invoke<T>(string)`。
- **事件身份**：宿主事件一律带 `agentName`+`sessionId`+`runId`，新事件必须带。
- **会话载体**：git 分支是唯一载体（`sessions.git`，见 `docs/git-session-store.md`）；一条 entry 一个文件、一轮一个 commit，行格式同旧 JSONL。写入缓冲化，**提交点由内核决定**（`pipi-agent/src/session/commit.rs`：轮末 harvest 后、压缩前、守卫释放前，加轮外兜底），失败随下轮自愈。旧 `sessions/*.jsonl` 只经 `import_sessions` 导入。
- **分层与 workspace**：`kernel/`、`apps/tauri/`、`mcp/`、`plugins/` 各自独立；跨 workspace 依赖只用 path（后续可换版本），成员不能继承别的 workspace 的 `[workspace.*]`。`crates/pipi-protocol` 只放 DTO/端口；引擎不碰 agent.toml、不直连网络；宿主持命令表/索引/装配；壳是薄壳。禁止跨 crate 转口 re-export；旧 crate 名（`pipi-app`/`pipi-server`/`pipi-venv`/…）不许再用。两份 `Cargo.lock`（kernel、apps/tauri）升级时要同步。`.cargo/config.toml` 用相对 `target-dir` 让各 workspace 共享仓库根 `target/`。
- **模块与测试**：单模块 >~500 行生产代码拆目录（`mod.rs` 门面）；单测内联被测文件底部，跨文件不变量放目录 `mod.rs`，共享 fixture 放 crate 根 `test_support.rs`，临时目录只用 `pipi_test_support::temp_dir`，整链路黑盒放 `crates/<crate>/tests/*.rs`。
- **测试环境**：改写 `HOME`/`AV_HOME`/`PIPI_HOME` 只用 `pipi_test_support::{set_env_var,remove_env_var}`，调用方与读取方都必须持 `HOME_LOCK`。每个 workspace 的版本只在各自根 `Cargo.toml`；别删工作区条目的 `default-features`。
- **沙箱是唯一边界**：`pipi-sandbox`（Linux Landlock+seccomp / macOS Seatbelt）；bash 与后台任务在 spawn 处经 `pipi_sandbox::tokio_command`，子进程继承。helper 缺失/不可用/策略失败时非 `danger-full-access` **直接拒绝**；不要恢复命令文本策略或交互审批，`resolve_*_path` 只是 UX containment。逃生阀：`PIPI_SANDBOX_BIN`/`_NETWORK`/`_WRITABLE`。
- **重试只在一层**：provider 只分类（`classify.rs`），重发只在 agent_loop（摘要共用）。三条硬规则：用户中止永不重试；已输出正文不重放（仅工具调用块例外，半截参数绝不执行）；无进展超时最多额外 1 次。**协议协商**（400 + `ModelProtocolUnsupported`）换协议再试一次，不占预算、仅 `auto` 模式。改规则同步 `retry_runtime.rs`。
- **压缩**：投影式（`project`，可从历史重算 → 不落盘）与替换式（`compact` → 落 `compaction`/`context_edit` 并回放）。策略只返回 `Plan`，不变量由 `validate`/`validate_result` fail-closed。触发只在 `Budget::trigger_tokens`（窗口 × `compactThresholdPercent`，默认 75）。手动与自动共用 `run_compaction`（手动跳预检并补 AgentStart/End）。默认分叉；换账本是原地替换 writer/messages，`session-switched` 用旧 id、后续事件用新 id。必跑 `compaction_corpus.rs`。
- **并发按会话**：`Mutex<HashMap<SessionKey, HostSession>>`，`SessionKey=(Agent, sessionId)`；同一 Agent 可多会话、**无全局上限**，但**同一会话同时只能跑一轮**。换 id 用 `SessionRekey` 搬条目；命令都带 `agentName`+`sessionId`，`session_infos` 是运行态唯一来源。前端卸载不得中止、切换不得被拦。必跑 `tests/concurrent_sessions.rs`。
- **后台任务推送式**：`subscribe` 默认 true，终态由 `runtime/background_wake.rs` 订阅（空闲起一轮、运行中入队、300ms 合并），结果以 `background_result` 落账（**不要再追加 Message**）。`terminated`/`orphaned`/已查询终态不唤醒；宿主壳 `Arc::new(RuntimeState)` 后必须 `start_background_waker()`。
- **Agent 素材权威在 `agent.toml`**：`[resources].instructions`/`.memory`/`.skills.sources` 必须显式声明（`[]`=不要），缺项或逃出 Agent 目录即 fail-closed；解析只有 `agent_material` 一处，别处不许拼 `harness/`。项目层不得声明 `memory`；`systemPrompt` 只决定提示词取材。
- **notebook**：`<Agent>/notebooks/<session-id>.md`，路径只在 `notebook_path` 推导并校验单段 id；原子替换、拒符号链接、64 KiB。
- **用户终端不是 Agent 工具**：PTY 在 `pipi-terminal`，装配在 `pipi-core/src/terminal.rs`，按 workspace 共享；用户驱动、**不走沙箱**、不注册工具；输出走 `read_terminal` 长轮询，不进 `EventHub`。
- **MCP 是宿主能力**：客户端 `crates/pipi-mcp`，连接与缓存 `pipi-core::mcp`；`prepare` 同步、后台连接、每轮只声明已知清单，缓存按配置指纹作废。工具名 `mcp__<server>__<tool>`（`AgentTool::name` 返回 `&str`）。**启用即授权**（不走 `permissions.tools`），进程经沙箱 spawn，env 只取 `resolved_env`、`${VAR}` 缺值 fail-closed。加 HTTP/OAuth 前先评估依赖面，别把 HTTP 栈链进宿主。
- **av 契约与技能**：未知键/段拒绝；秘密只许 `{env}`/`{file}` 引用（永不内联/落盘）；`AV_*` 保留；项目层不得声明身份/权限/记忆段；子进程环境一律取 `resolved_env`。store 在 `~/.av/skills/<name>/<hash16>/`（不可变）；**安装 ≠ 启用**（`use` + `agent.lock`）；会话启动只读不联网、缺锁缺内容 fail-closed；写入只由用户显式触发。路径只走 `pipi_prompt::contract::paths`；`search` feature 只属 CLI；`skills` 阻塞/联网，宿主放阻塞线程池。
- **模型目录与协议**：目录从 models.dev 拉取缓存到 `~/.pipi/cache/models.json`，上游 baseUrl 未经 `CURATION` 核实不得用。协议两层：provider 级 + 模型级（`model.provider.npm`），映射不到 OpenAI/Anthropic 的跳过。每次 run 前 `effective_api`（实证 → 模型级 → provider 级 → 绑定）写 `Model.api`；`apiMode=auto` 走它，`manual` 钉死。改这里跑 `pipi-provider`、`pipi-core`（含 `protocol_negotiation`）与前端契约。协议层用 rig，不手写 SSE。
- **统计**：`pipi-agent/src/stats.rs` —— 窗口 N=10、命中率 = cache_read/prompt、数据不足省略。`Usage.input` 只计未命中；读用量一律 `prompt_tokens()`。
- **前端**：尺度见 `apps/tauri/src/styles/README.md`（字号 12/14/16/18/20/24、`--leading-*`、三档字重/字距、圆角 4/8/12/16、2px 网格），颜色只走 `apps/tauri/src/theme` 令牌，`lint:styles` 拦漂移。依赖白名单见 README；只借行为，外观自有 CSS。
- **目录骨架**：与 README「Agent 的组成」表一致，改动两边同步。`agent.toml` 契约内核在 `pipi-prompt/src/contract`；技能安装/同步/联网与 `av` CLI 在 `plugins/av`（独立 crate，暂不注册）。
- **Agent 数据**：根目录 `~/.pipi/agents/<name>/`；默认 Agent `Pipi` 缺失时播种，已存在不覆盖。
