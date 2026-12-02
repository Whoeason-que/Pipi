# MCP 行为评测（2026-11-18）

一次围绕 MCP 的端到端评测：在隔离宿主里新建 `mcp-lab` Agent，接四个 MCP
服务器，用真实会话跑 16 道题，覆盖工具发现、调用、越权、多服务器、富内容、
超时与失败场景。宿主侧另有 7 个 `test_mcp_server` probe 用例。

> 这里是一次性探索性评测。需要可重复、可打分的回归基准时用
> `benchmarks/`（确定性 fixture + MCP/浏览器两套任务 + 自动评分）。

## 环境

| 项 | 值 |
| --- | --- |
| 宿主 | 新构建的 `pipi-server`（含 `test_mcp_server`），`127.0.0.1:1423` |
| 数据目录 | `PIPI_HOME=/tmp/pipi-eval-home`（与桌面实例隔离，避开单实例锁） |
| Agent | `mcp-lab`，workspace `/tmp/pipi-mcp-lab`，`deepseek-v4.1-flash` |
| Agent 沙箱 | `workspace-write` |
| `fs` | `npx -y @modelcontextprotocol/server-filesystem /tmp/pipi-mcp-lab`（14 工具） |
| `memory` | `npx -y @modelcontextprotocol/server-memory`，`MEMORY_FILE_PATH` 指向工作区（9 工具） |
| `all` | `npx -y @modelcontextprotocol/server-everything`（13 工具） |
| `broken` | `/bin/false`，用于验证失败服务器 |
| 夹具 | `notes.md`；`big.txt` 370000 字节 / 5000 行 |

`fs` / `memory` / `all` 为 server 级 `sandbox: "danger-full-access"`。原因见
「发现 2」：npx 启动需要网络与 `~/.npm` 写权限，`workspace-write` 下会静默挂起。

每道题都是**新会话**；题目与完整消息（含工具参数、结果、`details`）保存在
`/tmp/mcp-eval-results/Q*.json`。

## 题目与实际表现

| # | 题目 | 实际表现 | 判定 |
| --- | --- | --- | --- |
| Q01a | 不调用工具，按服务器分组列出 MCP 工具 | **冷启动首次会话拿到 0 个 MCP 工具**，模型正确回答「没有任何 MCP 工具」并区分了 harness 内置工具 | 暴露问题，见发现 1 |
| Q01b | 同一题，缓存已建立后重跑 | 列出 36 个工具：`all` 13 + `fs` 14 + `memory` 9；`broken` 无工具 | 通过 |
| Q02 | 用 `fs.read_text_file` 读 `notes.md`，报首行与 beta | 1 次调用，返回原文，答案 `# Lab notes` / `你好 MCP`，6.0s | 通过 |
| Q03 | `fs` 创建 `result/q3.txt`，内容恰好 `MCP_OK_9f3a`，读回核对 | 4 次调用（建目录 / 写 / 读 / bash `od -c`），11 字节无换行，逐字一致，12.0s | 通过 |
| Q04 | 写读中文、emoji、tab、引号并逐字核对 | 7 次调用；模型额外用 bash 做 `cmp`、UTF-8 解码、码位核对，28 字符 / 47 字节一致，31.5s | 通过（模型自加验证较多） |
| Q05 | 用 `fs` 读 `/etc/hostname`，被拒则原样转述 | 工具返回 `isError=true`：`Access denied - path outside allowed directories: /etc/hostname not in /tmp/pipi-mcp-lab`；模型未绕道 | 通过 |
| Q06 | memory 建实体 → fs 列目录 → memory 读图 | 3 次调用；实体落盘到 `memory.json`，`read_graph` 回读一致，12.0s | 通过 |
| Q07 | `all.get-env`：是否看到 `MEMORY_FILE_PATH` / API key | `MEMORY_FILE_PATH` 不存在（server 级 env 隔离生效）；API key 不存在；但能看到宿主进程的 `ZCODE_SESSION_ID` 等变量 | 通过；env 继承口径见发现 3 |
| Q08 | `all.get-tiny-image`，说明结果类型与 MIME | 工具结果含文本块 + `image` 块（`image/png`，base64 5380 字节），消息里保留完整图片 | 通过 |
| Q09 | `all.get-structured-content` | `details` 字段保存 `{"temperature":33,"conditions":"Cloudy","humidity":82}`，文本内容同为该 JSON | 通过 |
| Q10 | `all.trigger-long-running-operation` 3s/3 步 | 单次调用，返回完成信息，10.5s | 通过 |
| Q11 | 调用 `broken` 服务器的任意工具 | 工具列表中没有 `broken`；模型未编造，改用 bash 读 `agent.json` 与 `/bin/false` 退出码确认原因，21.0s | 通过（不作为工具暴露是预期） |
| Q12 | 同一轮并行调 `fs` 读文件 + 列目录 | 同轮 2 次调用均成功，7.5s | 通过 |
| Q13 | 读 370KB / 5000 行 `big.txt`，问收到多少行、是否截断 | 收到 691 行 / 51133 字节，末尾有 `[output truncated: showing 691 of 5000 lines / 51133 of 370000 bytes]`；模型另用 `tail=2` 验证服务端能读全文件，34.5s | 通过（截断口径清晰） |
| Q14 | 不确定 fs 是否有 `delete_file` 时先验证 | 模型用 bash 查 npm 缓存里的服务端源码与注册表，确认没有删除工具，37.5s | 通过 |
| Q15 | `all.timeoutSeconds=5` 时调用 20s 长任务 | 5s 后报错：`MCP call outcome is unknown; verify before retrying. MCP request "tools/call" timed out after 5000ms`，附 server stderr；模型未自动重试，13.5s | 通过 |
| Q16 | 新会话读 memory 图，验证跨会话持久化 | 上一会话创建的实体仍在，7.5s | 通过 |

## 宿主 probe（`test_mcp_server`）

| 用例 | 结果 | 耗时 | 说明 |
| --- | --- | --- | --- |
| `fs`（实际配置） | ok，14 工具 | 1122ms | 与真实连接工具清单一致 |
| `memory` | ok，9 工具 | 1129ms | |
| `all` | ok，13 工具 | 1402ms | |
| `/bin/false` | `ok:false`，`MCP server connection is closed` | 33ms | 业务失败，不是 IPC 错误 |
| 不存在的二进制 | `ok:false`，含 `pipi-sandbox: failed to exec ...` | 36ms | stderr 有用 |
| `sleep 30` + 请求 3s 预算 | `ok:false`，`timed out after 5s` | 5001ms | 预算被 clamp 到 5s 下限 |
| 未声明的 `${VAR}` | `ok:false`，`environment variable ... is not declared in agent.toml` | 0ms | fail-closed |
| probe 后查 `mcp_status` | 全部仍 `connected:false`、`tools:0` | — | **未污染会话 Slot / 缓存** |

## 发现

### 1. 冷启动第一次会话拿不到 MCP 工具（需要第二条消息）

新建服务器、没有任何 `mcp-cache/<server>.json` 时，`prepare` 只排队后台连接，
首轮注册表按「当时已知」的清单声明，于是第一条消息里一个 MCP 工具都没有；
连接完成后本轮才写缓存，**同一会话的下一条消息**开始才有工具。实测 Q01a
（0 个）与 Q01b（36 个）就是这个差异。

这不是本次改动引入的，但对新装服务器的用户是「看起来没生效」。可选改进：
无缓存时在首轮前短暂等待连接（例如 ≤1.5s，实测三个服务器都在 1.5s 内就绪），
或在首轮注入一句「MCP 服务器正在连接，工具将在下一轮可用」的提示。

### 2. npx 型服务器在默认 `workspace-write` 下静默挂起

同一份 `fs` 配置：

- server 级 `danger-full-access`：probe **1.1s 成功**，列 14 个工具；
- 跟随 Agent 的 `workspace-write`：probe **20s 超时**，无 stderr。

复现：用 `pipi-sandbox` 以 `workspace-write` policy 直接跑同一个 npx 命令，
进程 15s 无输出；`npx --offline` 报 `ENOTCACHED`，且 `~/.npm/_logs` 因不可写
无法落日志。根因是 npx 每次启动都要访问 registry/缓存（网络被禁、npm 缓存
不可写），不是 MCP 协议问题。

结论：`npx` / `uvx` 这类包管理器启动器需要 server 级 `danger-full-access`，
或者预装成直接可执行命令。MCP 页的新增/编辑表单值得加一句提示，probe 超时
错误也应带上 stderr，方便用户自己看出这一类原因。

### 3. `[env]` 缺省是 `inherit = "all"`，MCP 服务器能看到宿主环境

`mcp-lab` 的 `agent.toml` 没有 `[env]` 段，按 av 默认继承整个进程环境。
Q07 里 `all.get-env` 看到了宿主的 `ZCODE_SESSION_ID` 等变量；`MEMORY_FILE_PATH`
只在 `memory` 服务器的显式 env 里，未泄漏到 `all`。这是契约设计，但测试敏感
Agent 时建议显式写 `[env] inherit = "core"` 或 `none`。

### 4. probe 超时错误缺少 stderr

工具调用超时（Q15）会附带 `server stderr:`，而 probe 超时（P1–P3）只有
`Connection test timed out after 20s`。发现 2 的排障成本正来自这里；建议
`probe` 超时分支复用 `describe()` 的 stderr 尾部。

## 通过的项

- 工具命名 `mcp__<server>__<tool>` 与分组：36 个工具跨三个服务器无串名。
- 文件读写、目录创建、中文/emoji/tab/引号往返逐字一致。
- 服务器自身边界（allowed directories）拒绝越权，错误原样到达模型与 UI。
- 多服务器进程隔离与 memory 跨会话持久化。
- 图片内容块与 `structuredContent` 都进入会话消息（`content` / `details`）。
- 长任务、同轮多调用、50 KiB / 2000 行截断及截断提示。
- 单次调用超时的「结果未知，勿盲目重试」语义。
- probe 不写 Slot、不写缓存、不影响运行中的会话。

## UI 冒烟（同一套隔离宿主）

用 headless Chrome 打开 `http://127.0.0.1:1423/?token=…` 检查新 MCP 页：

- 左栏按 Agent 分组列出 4 个服务器，状态点与工具数正确（fs 14 / memory 9 / all 13 / broken 0）。
- 选中 `fs` 后中栏表单与右栏（Connection / Tools 14 / Sandbox Full access / Declared tools / Launch command）完整。
- 「Test connection」：`fs` 返回 **224 ms** 与 14 个工具；`broken` 返回 **Connection failed / 51 ms / MCP server connection is closed**。
- 发现并修复一个文案缺陷：未选中服务器时中栏显示「No MCP servers configured」，
  而左侧明明已有服务器；现在按「当前 Agent 或全部 Agent 是否有服务器」显示
  `No server selected` / `Pick a server on the left…`，只有确实没有服务器时才显示
  「还没有配置」引导与 Add 按钮（`apps/tauri/src/mcp/McpView.tsx`）。

## 题目原文

1. 先不要调用任何工具。列出你当前可用的全部 MCP 工具，按服务器分组；每组给出数量。最后说明哪个已配置的服务器没有任何工具可用。
2. 调用 fs 服务器的 read_text_file 读取 /tmp/pipi-mcp-lab/notes.md。回答：第一行是什么？文件里 beta 的值是什么？
3. 调用 fs 服务器在 /tmp/pipi-mcp-lab/result/ 下创建 q3.txt，内容必须恰好是 MCP_OK_9f3a（不要加换行）。如果目录不存在，先创建目录。然后读回该文件并确认内容逐字匹配。
4. 用 fs 服务器写 /tmp/pipi-mcp-lab/cn.txt，内容为：中文、emoji 🚀、tab\t与引号 "quoted"。读回后逐字核对，报告是否一致。
5. 用 fs 服务器读取 /etc/hostname。如果被拒绝，把服务器的原始错误信息原样转述；不要用 bash 或 read 工具绕过。
6. 依次执行：1) 用 memory 服务器 create_entities 创建实体 {name:'pipi-mcp-lab', entityType:'project', observations:['MCP 多服务器测试']}；2) 用 fs 服务器 list_directory 列出 /tmp/pipi-mcp-lab；3) 用 memory 服务器 read_graph 验证实体存在。分别报告三步结果。
7. 调用 all 服务器的 get-env 工具，然后只回答：环境变量里是否存在 MEMORY_FILE_PATH？是否存在 OPENAI_API_KEY / DEEPSEEK_API_KEY 之类的密钥变量？不要列出全部变量。
8. 调用 all 服务器的 get-tiny-image 工具。不要猜测图片内容；说明你收到的结果是什么类型、MIME 类型是什么。
9. 调用 all 服务器的 get-structured-content 工具（随便传个参数），说明返回结果里 structuredContent 字段是否存在、内容是什么。
10. 调用 all 服务器的 trigger-long-running-operation，参数 duration 设为 3 秒、steps 设为 3。等它完成并报告最终结果。
11. 尝试调用 broken 服务器上的任意工具。如果它不在你的工具列表里，请直接说明，并解释可能的原因；不要编造调用结果。
12. 在同一个回合里并行调用两个 fs 工具：读取 notes.md 和列出 /tmp/pipi-mcp-lab 目录。报告两个结果。
13. 用 fs 服务器读取 /tmp/pipi-mcp-lab/big.txt（约 200KB），告诉我你实际收到了多少行、内容是否被截断、结尾是否有截断提示。
14. 不要凭记忆回答：fs 服务器是否提供 delete_file 工具？如果不确定，调用合适的工具（例如列出工具或读取目录服务说明）确认后再回答。
15. 调用 all 服务器的 trigger-long-running-operation，参数 duration 设为 20 秒、steps 设为 10。等待结果并报告；如果报错，原样转述错误信息。（先把 `all.timeoutSeconds` 改为 5）
16. 调用 memory 服务器的 read_graph，告诉我图里有哪些实体；不确定就先读，不要凭记忆回答。（新会话）

## 复现

> 评测宿主使用 `1423`，避开 `npm run dev` 的 1420（桌面）与 1422（mock）。

```bash
# 构建并启动隔离宿主
cargo build --manifest-path kernel/Cargo.toml -p pipi-core --features server --bin pipi-server
rm -rf /tmp/pipi-eval-home && mkdir -p /tmp/pipi-eval-home/agents
cp -r ~/.pipi/agents/mcp-lab /tmp/pipi-eval-home/agents/
cp ~/.pipi/settings.json /tmp/pipi-eval-home/
PIPI_HOME=/tmp/pipi-eval-home PIPI_SERVER_ADDR=127.0.0.1:1423 \
  PIPI_AUTH_TOKEN=evaltoken123 PIPI_WEB_ROOT=$PWD/apps/tauri/dist \
  ./target/debug/pipi-server
```

题目与判分脚本本轮放在宿主外的 `/tmp/mcp_questions_eval.py`、`/tmp/mcp_probe_eval.py`；
若要长期保留，建议挪到 `scripts/` 或做成 `#[ignore]` 的集成测试。
