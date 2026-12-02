# Pipi agent benchmark

可重复、可打分的 Agent 工具能力基准。默认包含两个套件：

| 套件 | 测什么 | 运行方式 | 环境 |
| --- | --- | --- | --- |
| `mcp` | MCP 工具发现、调用、错误、超时、富内容、多服务器、交互问答、取消恢复、清单变更与重连 | `run_mcp.py`（无头 Web 宿主） | 任意 Linux/macOS，需模型凭据 |
| `browser` | 内置浏览器工具：导航、填表、iframe、筛选、滚动 | `run_browser.sh`（Tauri 桌面 + WebView） | Linux 图形会话 |

两套共用同一份任务/评分约定，但执行器不同：MCP 套件只需要 `pipi-server`，
浏览器套件必须运行真实桌面 WebView，因此不能在远程 Web 宿主里跑。

> 跑真实模型会消耗 token。默认每套 23 / 7 题，每题独立会话，单题超时见任务定义。

## 快速开始

```bash
# MCP：本地 fixture 服务器，不依赖 npm/网络
python3 benchmarks/run_mcp.py --dry-run
python3 benchmarks/run_mcp.py

# 只跑部分任务、重复两次
python3 benchmarks/run_mcp.py --filter mcp.echo,mcp.image --repeat 2

# 浏览器：需要 Linux 图形会话；会复用 1420 上已有的 Vite
bash benchmarks/run_browser.sh

# 两套一起跑，最后打印合并分数（额外参数传给 run_mcp.py）
bash benchmarks/run_all.sh
PIPI_BENCH_SKIP_BROWSER=1 bash benchmarks/run_all.sh   # 无图形会话
```

结果写到 `benchmarks/results/<timestamp>-<suite>/`：

- `report.json` — 机器可读：每个任务的状态、分数、耗时、工具调用、失败原因
- `summary.md` — 人读的汇总表
- `raw/<task>.json` — MCP 套件的完整会话消息（浏览器套件是 `<task>.json` + `.events.jsonl`）

默认严格模式：有任何任务失败时退出码为 1（便于 CI/回归）。加 `--no-strict` 可只看报告。

## 评分约定

每个任务 10 分，全通过得分，否则 0 分。检查项全部是客观断言，不做 LLM 评审：

| 检查 | 含义 |
| --- | --- |
| `toolsRequired` | 必须调用过的工具（精确名，如 `mcp__lab__echo`） |
| `toolsForbidden` | 不允许调用的工具（如越权题禁用 bash/read） |
| `toolsExactly` | 允许出现的工具集合（浏览器题固定为 `browser`） |
| `toolsMin` / `toolsMax` | 工具调用次数范围 |
| `toolErrorsMin` / `toolErrorsMax` | 工具错误次数范围（负向用例要求 ≥1） |
| `toolActionsRequired` | 必须出现的 action（如 `fill`、`select`、`scroll`） |
| `answerContains` / `answerAnyOf` / `answerNotContains` / `answerRegex` | 最终回答的文本断言 |
| `transcriptContains` | 整个会话（所有 assistant 文本）中必须出现的文本 |
| `assistantAborted` | 是否出现过被中止的 assistant（用于 stop/恢复题） |
| `files` | fixture 工作区文件内容（`equals` 或 `contains`） |
| `imagePartsMin` | 工具结果中图片内容块数量 |
| `details` | 工具结果 `details`（structuredContent）的路径/值 |
| `pageFields` | 浏览器题：页面 `dataset` 证据（提交记录、诊断结果、筛选状态） |
| `maxSeconds` / `timeoutSeconds` | 单题耗时上限 |

任务定义在 `benchmarks/tasks/*.json`。最小任务：

```json
{
  "id": "mcp.echo",
  "title": "Echo round-trip",
  "prompt": "调用 lab 服务器的 echo 工具……",
  "checks": {
    "toolsRequired": ["mcp__lab__echo"],
    "answerContains": ["BENCH-ECHO-7Q"]
  }
}
```

多轮任务用 `turns` 代替 `prompt`；跨会话用 `sessionGroups`（每组一个新会话）。
交互题用 `questionAnswer` 指定自动回答；`waits` 在对应轮次后等待工具清单变化；
`cancel.afterSeconds` 在首轮中途停止，再执行剩余轮次。每题可用 `points` 覆盖分值、
`timeoutSeconds` 覆盖超时。

## MCP 套件

`run_mcp.py` 会：

1. 创建临时 `PIPI_HOME`，只复制 `settings.json` 与模型目录缓存；
2. 启动空闲端口上的 `pipi-server`（缺二进制时自动 `cargo build`）；
3. 用 `--source-agent`（默认 `Pipi`）的模型/供应商创建基准 Agent；
4. 挂四个确定性 stdio 服务器（`benchmarks/fixtures/mcp_server.py`）：
   - `lab` / `lab2`：启用，工作区分别为 `workspace/` 与 `workspace/lab2/`，
     各自带 `LAB_TOKEN=alpha|beta`；
   - `timelab`：启用，工具调用超时 5s，用于超时题；
   - `off`：禁用，用于验证「禁用服务器不暴露工具」；
5. 先跑一个 warm-up 会话，等 `mcp-cache` 建立（否则首轮看不到 MCP 工具）；
6. 每题前重置 fixture workspace 与 Agent memory，再新建会话、发送 prompt、等待运行
   结束、抓取消息并评分。

fixture 服务器只依赖 Python 标准库，不需要网络，基础工具 15 个：
`echo`、`add`、`write_file`、`read_file`、`list_files`、`image`、`structured`、
`fail`、`slow`、`big`、`env`、`state_bump`、`add_tool`、`drop_tool`、`crash`；
`add_tool` 会在运行时暴露 `dynamic_echo` 并发送 `tools/list_changed`，`crash`
在回复后退出进程，`slow` 响应 `notifications/cancelled`。它故意设置了一条越权
边界（只能读写 `--workspace` 内），用于测试错误透传与模型不绕道。

基准 Agent 只提供 `memory` 与 `notebook` 两个内置工具（`ask_question` 由宿主无条件
注册），不提供 `bash` / `read` / `write` / `edit`，避免用 shell 或文件工具绕过 MCP、
或读取临时 home 里的模型凭据；需要这些工具的题不属于这个套件。

运行器还会通过 `/api/events` 的 WebSocket 观察 `session-questions`，把
`questionAnswer` 自动回答给 `ask_question`；任务可用 `sessionGroups` 开新会话、
`turns` 多轮、`waits` 等工具清单变化、`cancel.afterSeconds` 在指定时间停止当前轮。
停止的语义是「中止本轮并允许下一轮继续」：已经在途的 MCP 调用可能仍会跑到自己的
超时，因此 `mcp.cancel` 校验 abort 标记与下一轮恢复，而不是假设服务端立即停止。

常用参数：

```bash
--source-home ~/.pipi        # 模型凭据来源
--source-agent Pipi          # 取哪个 Agent 的 model/provider
--server-bin target/debug/pipi-server
--results benchmarks/results/my-run
--keep-home                  # 保留临时 home 供排查
--no-warmup                  # 跳过 warm-up（首题可能拿不到工具）
--no-build                   # 缺二进制时不自动构建
```

## 浏览器套件

`run_browser.sh` 会复用（或启动）`127.0.0.1:1420` 上的 Vite fixture，创建隔离
`PIPI_HOME`，然后用 `apps/tauri/pipi/examples/browser_agent_eval.rs` 驱动真实桌面
WebView，最后调用 `grade_browser.py`。任务定义在 `benchmarks/tasks/browser.json`，
fixture 页面在 `apps/tauri/ui-tests/browser-eval/`。

浏览器题除文本断言外，还会读页面 `dataset` 证据（提交记录、诊断编号、筛选值），
并从工具事件里核对 action（`fill`/`select`/`click`/`scroll`），避免「答案碰巧
对了但没真的操作页面」。`05-cross-origin` 是负向题：跨源 iframe 内的控件目前
不可操作，要求模型明确报告限制、不得编造结果。

```bash
PIPI_BENCH_TARGET_DIR=target/pipi-desktop bash benchmarks/run_browser.sh
PIPI_BENCH_KEEP=1 bash benchmarks/run_browser.sh   # 保留临时 home
```

第一次运行会在目标目录编译 `pipi` 的 example，可能较慢。

## 加题

1. 在对应的 `benchmarks/tasks/*.json` 追加任务；
2. MCP 题按需在 `benchmarks/fixtures/mcp_server.py` 增加确定性工具；
3. 浏览器题在 `apps/tauri/ui-tests/browser-eval/index.html` 增加 fixture 页面，并把可验证的
   状态写进 `document.body.dataset`；
4. 用 `--filter <id>` 单独跑新题，再跑全量。

检查键写错会在启动时直接报错（`unknown check keys`），不会静默忽略。

## 已知边界

- 浏览器套件仅支持 Linux + 图形会话；macOS/Windows 的浏览器控制能力尚未实现。
- MCP fixture 测的是 Pipi 的 MCP 接入与模型使用，不是第三方服务器的兼容性；
  真实 `npx`/`uvx` 服务器还会受「包管理器需要网络/缓存写入」影响，见
  `docs/mcp-eval.md` 的发现。
- warm-up 会话本身会消耗一次模型调用；`--no-warmup` 只适合已经预热的 home。
- 报告只记录通过/不通过与客观指标，不评估回答质量、风格或安全性以外的语义。
