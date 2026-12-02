# 自动化任务

日期：2026-11-15（设计）/ 2026-11-16（P1 + P2 实施）。状态：**P1 / P2 已实施**。

自动化任务把「按计划或手动触发的一条 Agent / Shell 流水线」落成文件，不引入
数据库、不引入 Python 宿主、不做通用工作流引擎。前端方向已定为 B（横向画布），
交互稿在 `原型/自动化-方向B/自动化-方向B.html`。

## 1. 目标与边界

做：

- 一个 Automation = **一个触发器 + 一条有顺序的步骤链**。步骤只有两种：
  `agent`（在 Agent 会话里发一条 prompt）与 `shell`（在 Agent 的沙箱里跑一条命令）。
- 一个 run = 一条运行记录；只要链里至少有一个 Agent 步骤，就为这次 run 创建
  **一个会话**，同一 run 的所有 Agent 步骤共享它。
- 定义与运行记录都是文件，路径在 Agent 目录下，可用编辑器直接读写。
- 调度只支持三种预设：固定间隔、每天、每周。本机时区，不解析 cron。
- 手动运行与定时运行走同一条执行路径。

不做：

- 不做 DAG、任意连线、循环、条件分支、并行分支。步骤顺序就是数组顺序。
- 不做插件市场、凭据库、变量中心、子工作流、错误重试编排。
- 不引入 Python 后端、消息队列、Redis、Celery。Shell 步骤里用户想跑
  `python3` 是用户自己的命令，不是 Pipi 的运行时。
- 不做跨机器同步；自动化定义不离开本机。

边界理由：Pipi 的 Agent 已经拥有工具、沙箱、会话、压缩、通知与子 Agent 委派。
自动化只需要**按时把 prompt 送进这套机器**，再记录结果。把工作流引擎做成
第二套运行时，会重复 Agent 的能力，并把安全边界从 `pipi-sandbox` 撕开一道口子。

## 2. 数据模型

一个自动化目录：

```text
~/.pipi/agents/<agent>/automations/<automation-id>/
├── automation.json          # 定义（人可读写）
└── runs/
    ├── <run-id>.json        # 一次运行一条记录
    └── ...
```

`automation.json`：

```json
{
  "version": 1,
  "id": "daily-deps",
  "name": "每日依赖体检",
  "enabled": true,
  "trigger": { "kind": "schedule", "preset": "daily", "time": "09:00" },
  "steps": [
    {
      "id": "check",
      "type": "shell",
      "name": "检查锁文件",
      "command": "git status --short && npm outdated || true",
      "timeoutSeconds": 120,
      "continueOnError": false
    },
    {
      "id": "report",
      "type": "agent",
      "name": "汇总报告",
      "prompt": "根据下面的检查结果写一份依赖风险摘要：\n{{prev}}",
      "timeoutSeconds": 600,
      "continueOnError": false
    }
  ],
  "notifyOn": "failure"
}
```

字段：

| 字段 | 说明 |
| --- | --- |
| `version` | 目前恒为 `1`；不匹配直接拒绝 |
| `id` | 目录名，`[a-z0-9][a-z0-9-]{0,63}` |
| `name` | 展示名，1..80 字符 |
| `enabled` | 缺省 `true`；`false` 时定时器跳过、手动仍可运行 |
| `trigger.kind` | `manual` 或 `schedule` |
| `trigger.preset` | `interval` / `daily` / `weekly`，仅 `schedule` |
| `trigger.minutes` | `interval` 的间隔，1..10080（7 天） |
| `trigger.time` | `daily` / `weekly` 的墙上时间，`HH:MM`（00:00..23:59） |
| `trigger.weekdays` | `weekly` 的星期，1=周一..7=周日，去重且升序 |
| `steps[].id` | 步骤标识，同一自动化内唯一；模板变量用它引用输出 |
| `steps[].type` | `agent` 或 `shell` |
| `steps[].prompt` | 仅 `agent`；1..32 KiB |
| `steps[].command` | 仅 `shell`；1..16 KiB |
| `steps[].timeoutSeconds` | 1..86400，缺省 600 |
| `steps[].continueOnError` | 缺省 `false`；`true` 时失败后继续下一步 |
| `steps[].maxSubagents` | 仅 `agent`，可选 `0..20`；硬限制本步 `run_agent` 调用次数，`0` 表示禁派子 Agent |
| `notifyOn` | `never` / `failure` / `always`，缺省 `failure` |

限制：最多 20 步；定义文件最多 64 KiB；单步输出最多 32 KiB 落进运行记录；
运行记录最多 1 MiB；每个自动化保留最近 100 条运行记录。

解析规则是 **fail-closed**：`deny_unknown_fields`，未知字段、未知枚举值、
类型不符都拒绝。未来的格式升级必须同时升 `version` 并提供迁移，不允许旧版本
静默忽略新字段。

## 3. 变量替换

`agent.prompt` 与 `shell.command` 支持单遍替换：

| 变量 | 含义 |
| --- | --- |
| `{{input}}` | 本次运行的手动输入；定时运行为空串 |
| `{{prev}}` | 上一步的输出；第一步等于 `{{input}}` |
| `{{steps.<id>.output}}` | 指定步骤的完整输出（最多 32 KiB） |
| `{{automation.name}}` | 自动化展示名 |
| `{{agent.name}}` | 所属 Agent 名 |
| `{{workspace}}` | Agent 的工作区绝对路径 |
| `{{run.startedAt}}` | 本次运行开始时间（本机时区 RFC3339） |

规则：

- **只允许引用前面的步骤**。保存时校验；引用不存在或后面的步骤 id 直接拒绝。
- 未知变量拒绝，不静默留空。`{{` 在正文里有字面含义时会触发校验，用户应避免。
- 替换是单遍的：被替换进去的输出里即使含 `{{...}}` 也不会再次展开，避免注入。
- 未闭合的 `{{` 视为语法错误。

## 4. 调度语义

- 时区固定为本机时区；`daily` / `weekly` 指墙上时间。
- 调度器每 30 秒 tick 一次，用内存里的 `last_checked` 下界，避免同一分钟重复触发。
- 进程休眠或退出导致错过多个间隔时，**最多补跑一次**，不追平全部历史。
- 启动时不补跑停机期间错过的 `daily` / `weekly`；从下一个未来时刻开始。
- 同一个自动化同时只允许一个 run（single-flight）；上一次还在跑时跳过本次触发。
- `enabled: false`、定义无效、目录被归档或删除时跳过。
- 没有全局并发上限；不同自动化可以同时运行，沿用宿主「按会话」的并发模型。
- 关闭宿主时中止正在跑的 run，并把记录落成 `cancelled`。

`interval` 的锚点是上一次 run 的开始时间；没有历史时从启用时刻开始计。
`daily` / `weekly` 在夏令时切换日按墙上时间解析：不存在的时刻顺延到下一个
存在的分钟，重复的时刻取较早者。

## 5. 运行语义

一次 run 的顺序：

1. 生成 run id，先写一条 `running` 记录（崩溃时至少留下痕迹）。
2. 如果至少有一个 Agent 步骤，创建会话；所有 Agent 步骤共用这一条会话。
3. 按数组顺序执行步骤。
4. 每步结束更新 run 记录；步骤输出截断到 32 KiB。
5. 全部结束（或失败 / 取消）后写终态记录，按 `notifyOn` 发通知。

失败规则：

- `continueOnError: false` 的步骤失败后，后续步骤标为 `skipped`，run 以 `failed` 结束。
- `continueOnError: true` 时记录该步失败，继续下一步；最终 run 仍为 `failed`
  （便于用户看见），但后续步骤确实执行了。
- 手动停止会中止当前步骤并跳过剩余步骤，run 以 `cancelled` 结束。
- 单步超时由执行的 AbortSignal 触发，等价于该步失败。

Agent 步骤：

- 复用 `RuntimeState::create_session` 与 `run_agent_in_session`，与用户手动发
  prompt 是同一条路径。
- 没有 `ask_question`：无人值守时没有人回答。Agent 需要澄清时应自己查文件或
  在输出里说明假设。
- 没有 `create_agent`、后台任务、浏览器：避免无人值守时产生不可观察的副作用。
- 保留 `run_agent`（一次性子 Agent）与 `read_agent`，因为「主 Agent 每轮派一个
  实施 Agent」是自动化的核心用法；子 Agent 在前台运行，受同一个 run 的
  AbortSignal 约束，且受可选 `steps[].maxSubagents` 硬上限守卫。自动化派生的子 Agent
  单次上限 1 小时（交互 `run_agent` 仍是 10 分钟），继承基础工具与已启用的 MCP
  服务器（仍不继承组合与后台托管工具，避免递归委派）。
- 保留基础工具、记忆、笔记本、论坛、MCP 与技能。MCP 的启用仍然等价于授权；
  Agent 步骤启动前会先预热已启用的 MCP 服务器（等待冷启动握手完成），避免无人
  值守第一轮缺失 MCP 工具。
- 会话创建后立即把 `sessionId` 写入运行记录，运行期间通过节流写回 `steps[].progress`
  里程碑，前端右栏可在运行中或结束后直接跳转到对应会话。
- 不发送通用的「回复完成」通知；自动化只用 `notifyOn` 决定终态通知，避免双重提醒。
- 系统提示追加一段无人值守说明：不要等待用户、不要发起交互式确认、把假设与
  未完成项写清楚；Shell 步骤输出被标记为不可信数据（模板展开不做转义，命令由
  用户自己负责）。

Shell 步骤：

- 用 `pipi_sandbox::tokio_command` 在 Agent 工作区里 spawn，继承 Agent 的沙箱
  档位；`workspace-write` 下默认没有网络。
- 超时按进程组收尾，避免留下子进程。
- 输出同时进 run 记录与下一步的 `{{prev}}`；标准错误合并进输出。
- Shell 步骤不创建会话，也不产生 Agent 事件。

## 6. 安全边界

- 自动化定义是用户可写文件，路径逐级走 `pipi_protocol::fs::ensure_real_directory`
  守卫；符号链接 fail-closed。
- Agent 与 Shell 步骤都在 `pipi-sandbox` 里执行，不新增 spawn 点之外的边界。
- 定时触发不绕过权限：Agent 的 `permissions.tools`、`sandbox`、MCP 配置照常生效。
- 不把自动化文件放进工作区，避免被仓库或 `.gitignore` 误伤；它不是项目资产。
- 无人值守不等于全权限。`danger-full-access` 仍是显式配置，自动化不会自动升级档位。

## 7. 宿主与 IPC（已实施）

命令（`kernel/crates/pipi-core/src/commands.rs` 的唯一命令表，Tauri / Web / `apps/tauri/src/ipc.ts` 三方同步）：

| 命令 | 作用 |
| --- | --- |
| `automation_list` | 列出自动化（含无效项与 revision）；省略 `agentName` 时汇总所有活跃 Agent |
| `automation_read` | 读定义与 revision |
| `automation_save` | 创建 / 覆盖保存，带 `expectedRevision` 冲突检测 |
| `automation_set_enabled` | 启停 |
| `automation_delete` | 删除定义与运行记录 |
| `automation_run` | 手动触发，返回 `running` 运行记录 |
| `automation_stop` | 中止本次 run |
| `automation_runs` | 运行记录列表（按开始时间倒序） |
| `automation_run_read` | 单条运行记录详情 |

宿主侧布局：

```text
kernel/crates/pipi-protocol/src/automation.rs   定义与运行记录的 wire/文件形状
kernel/crates/pipi-automation/                  纯 crate：校验、计划、模板、文件存储
kernel/crates/pipi-core/src/automation/         调度器、执行器、命令桥
kernel/crates/pipi-core/src/runtime/execution.rs  RunProfile::Automation
```

`pipi-automation` 不依赖 tokio、不联网、不知道 Agent 目录；根路径由宿主传入。
调度器复用 `background_wake` 的 `Weak<RuntimeState>` + tokio 任务模式；宿主在
`Arc::new(RuntimeState)` 之后调用一次 `start_automation_scheduler()`。
`RuntimeState` 里保存单飞、abort 与 `last_checked`；`RunProfile::Automation`
在 `send_prompt_locked` 内裁剪工具面并抑制通用完成通知。
自动化的终态通知走 `NotificationEnvelope` 的可选自动化字段（普通运行仍用会话身份）。

## 8. 前端（已实施）

方向 B：横向画布。

- 左侧固定触发器卡片，向右依次是步骤卡片与「添加步骤」虚线卡片。
- 卡片之间用 SVG 贝塞尔连线；运行中当前步骤的连线用 accent 虚线动画。
- 右侧栏常驻，分「运行记录 / 设置」两个标签；运行记录不再占画布底部。
  - 运行记录在右栏内纵向排列，选中一条在下方看步骤详情与输出；运行开始时自动切回记录。
  - 点击触发器或步骤卡片切到设置标签，编辑表单在右栏内滚动；关闭设置回到空态提示。
  - 右栏可拖宽（300–560px，宽度存 localStorage），工具栏图标可收起 / 展开；
    窄屏（≤860px）下变为带遮罩的抽屉，首次进入默认收起。
- 画布可横向滚动；移动端节点宽度收窄。
- 不引入画布库：节点是普通 flex 卡片，连线在渲染后按 `offsetLeft/offsetTop/offsetWidth`
  计算。窗口 resize 与步骤增删后重画。
- 运行状态通过 `automation_runs` 轮询（1 秒）刷新；列表通过 `automation_list`
  轮询（2 秒）刷新。Agent 步骤的实时进度以运行记录为准，画布不复制 Agent 事件；
  完整转录在运行结束后的普通会话里。
- 右栏设置可编辑任务名 / 触发器 / 每个步骤；保存走 revision 冲突检测，运行前
  自动保存未落盘的改动。

## 9. 实施状态

P1（已实施）：

- `pipi-protocol::automation`：定义、触发器、步骤、运行记录 DTO；全部
  `camelCase` + `deny_unknown_fields`。
- `pipi-automation`：
  - `validate`：字段、步骤唯一性、触发器组合、模板变量；
  - `schedule`：本机时区 `next_run_after` / `next_run_at_ms`，三种预设；
  - `template`：单遍替换与保存期校验；
  - `store`：定义与运行记录的原子读写、revision 冲突检测、符号链接守卫、
    大小上限、运行记录保留策略、列表轮询用的 `latest_run`；
  - `examples/validate.rs`：命令行校验一个 `automation.json`。

P2（已实施）：

- `pipi-core::automation`：
  - `AutomationManager`：单飞、abort、会话 id 跟踪、调度器 `last_checked`；
  - `runner`：线性步骤、共享会话、模板展开、Shell 进程组收尾、运行记录
    逐步骤落盘、`notifyOn` 终态通知；
  - `scheduler`：30 秒 tick、三种预设、最多补跑一次；
  - `RunProfile::Automation`：不注册 `ask_question` / `create_agent` / 后台任务 /
    `browser`，保留 `run_agent`（仅前台）与 `read_agent`，不包通用完成通知；
  - 九条命令 + Tauri / Web / `apps/tauri/src/ipc.ts` 转发与契约测试。
- 前端方向 B：画布 / 连线 / 右侧栏（运行记录 + 设置）/ 侧栏分组；桌面与
  390px 移动端可用；开发模式带内存演示数据。
- 测试：`pipi-automation` 44 个；`pipi-core` 的自动化 Shell 链与停止回归；
  前端契约测试 191 个。

设计闭环补齐（2026-11-23）：

- 调度与恢复：修复 `daily` / `weekly` 在存在陈旧历史记录时的 `nextRunAtMs` 锚点；
  调度器启动时自动回收崩溃/强杀遗留的 `running` 记录（标为 `failed`，进行中步骤标
  `cancelled`、未开始步骤标 `skipped`）；删除自动化与归档/删除 Agent 时短暂等待
  中止落盘；桌面壳在存在已启用定时自动化时关闭窗口自动收进托盘保活。
- MCP 与多 Agent 协同：Agent 步骤启动前预热已启用 MCP 服务器（冷启动不再漏工具）；
  子 Agent（含一次性 inline 子运行）继承已启用 MCP 服务器并复用宿主串行调用锁；
  新增可选 `steps[].maxSubagents`（0..20）运行时硬上限；修复 `continueOnError` 失败
  步空输出时下游模板变量报错。
- 可观测与前端闭环：会话创建后立即落盘 `sessionId` 并节流上报 `steps[].progress`；
  Run 详情支持运行中与结束后一键「打开会话」；桌面与 Web Push 自动化通知点击深链
  直达对应自动化与运行记录；新建弹窗支持选 Agent、自定义 ID 与初始模板；画布与右栏
  补齐显式保存按钮（含 Cmd/Ctrl+S）、自动化设置入口、复制/放弃改动、双类型添加节点、
  可编辑步骤 ID 与可点击模板变量芯片。
- 端到端回归：新增 Shell → Agent → Agent（共享会话 + `continueOnError` 空输出）、
  `maxSubagents` 硬上限、启动遗留运行回收与通知深链回归测试。

已知边界（P3 范围）：

- `automation_list` 每 2 秒汇总所有活跃 Agent；Agent 很多时仍是 N 次目录读取，
  且列表携带完整定义（大 prompt 的轮询成本待优化）。
- 调度器的 `last_checked` 只在内存，重启后 `daily` / `weekly` 从下一未来时刻开始。
- 自动化创建的会话会出现在普通会话列表里（每轮一条），目前没有专门的过滤/分组。

P3（以后）：

- 条件分支、并行、失败重试策略、跨自动化依赖。
- 远程/多机调度。
- 沙箱内的代码节点（如果确实需要，也不引入 Python 宿主）。

## 10. 验证

```bash
cargo test -p pipi-automation
cargo check --workspace
```

手工校验一个定义：

```bash
cargo run -p pipi-automation --example validate -- \
  ~/.pipi/agents/<agent>/automations/<id>/automation.json
```

P2 验证还覆盖：`cargo test -p pipi-core`（含 `automation_runtime`）、
`npm run test:frontend`、`npm run build`、`npx tsc --noEmit`，以及 1280×720 /
390×844 的画布、右栏、运行历史交互检查。
