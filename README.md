# Pipi

> 现在的 agent 应用都太重了。Pipi 想回到原点：**你创建的不是会话，是 Agent。**

Pipi 是一个用 Tauri 2.0 构建的、本地优先的 Agent 桌面应用。名字致敬 [pi](https://github.com/earendil-works/pi)。

---

## 为什么是 Pipi

主流 agent 应用的交互以"会话/聊天"为中心：开一个新聊天，重新选模型、重新描述背景、重新配置工具，聊完之后一切归零。这带来三个根本问题：

- **状态无法沉淀** —— 你的偏好、项目背景、工具配置散落在无数会话里，每个新会话都从零开始。
- **能力无法复用** —— 在一个会话里调好的 prompt 和工作流，换个会话就要重来一遍。
- **上下文不透明** —— 模型能看到的系统指令、工具、记忆被应用黑箱化，难以审视和修改。

Pipi 把抽象层级上移一层：**Agent 是一等公民**。

| | 会话中心（常见 AI 聊天应用） | Agent 中心（Pipi） |
| --- | --- | --- |
| 核心对象 | Chat / Thread | Agent |
| 配置 | 散落在每个会话里 | 沉淀在 Agent 上，一次配置持续生效 |
| 上下文 | 每次从零开始 | 工作目录、记忆、技能随 Agent 常驻 |
| 生命周期 | 聊完即弃，列表越堆越长 | Agent 长期存在，会话只是运行日志 |
| 数据 | 数据库 + 云同步 + 账号 | 一组本地文件 |

## 设计哲学

### 1. Agent 是一等公民，会话只是副产品

创建一个 Agent，就是声明一个持久实体：它绑定一个工作目录、一组技能、一份记忆、若干 MCP 服务器和一个模型。会话（session）只是 Agent 的一次运行记录，是派生物，可以丢弃；Agent 本体永远在那里。

### 2. 一切皆文件

一个 Agent 的全部定义，就是磁盘上的一组普通文件：

```
~/.pipi/
├── settings.json       # 全局设置：主题、模型提供商（密钥支持环境变量引用）
├── file-icon-theme.json # 文件图标主题选择（可选）
├── remote.json         # 桌面远程入口：端口、随应用启动、公开地址、Tunnel 凭据路径（默认关闭）
├── remote-token        # 独立访问令牌（Unix 权限 0600，不进入全局设置 DTO）
├── web-push.json       # 显式订阅时创建：VAPID 私钥与设备订阅（Unix 权限 0600）
├── host.lock           # 宿主进程排他锁，桌面与独立服务不可同时写同一数据根
└── agents/my-agent/
    ├── agent.json          # Agent 清单：模型、工作目录、权限、沙箱、压缩阈值、提示词策略、MCP 服务器等
    ├── agent.toml          # 环境契约（av 标准，必需）：env / 工具链断言 / Agent 侧素材路径声明
    ├── agent.lock          # 技能解析锁：use 声明过的技能 → 精确修订 + 内容哈希（可选）
    ├── harness/            # 契约声明的素材目录（默认位置；由 systemPrompt 策略决定是否取材）
    │   ├── AGENTS.md       #   系统级指令，每次运行注入上下文
    │   ├── skills/         #   技能包（SKILL.md + 随附文件）
    │   │   └── git-safety/
    │   │       └── SKILL.md
    │   └── memory/         #   持久记忆（Markdown，人机共写）
    ├── workspace/          # Agent 目录内的默认工作区（也可指向任意本地路径）
    ├── jobs/               # 托管后台任务的状态 JSONL 与完整输出日志
    ├── notebooks/          # 会话笔记本：<session-id>.md（计划清单 + 进度 + 走查，右栏渲染）
    ├── sessions.git/       # 会话载体：git 分支（一轮一个 commit，`git log` 即对话）
    └── sessions/           # 旧会话文件（JSONL）：仅显式导入 git 时读取，导入后改名 .jsonl.imported 保留
```

全局技能 store 由 av 独立管理（`AV_HOME` 可覆盖，默认 `~/.av`）：

```
~/.av/
├── skills.lock                     # store 索引：每个已装版本的来源、修订与内容哈希
└── skills/<name>/<hash16>/         # 不可变内容目录，名字 = 内容 sha256 前 16 位
    └── SKILL.md                    # 同名不同版本并存，不同项目可锁不同修订
```

项目侧还有一份可选的项目层契约：`<项目根>/agent.toml`（随仓库提交）与
`agent.local.toml`（本地覆盖层）。两层合并语义与注入规则见下文
「agent.toml 契约（av 标准）」一节。

- 没有数据库、没有私有格式、没有锁定。
- 任何编辑器都能改，git 就是版本管理，网盘就是同步。
- Pipi 的 UI 只是这些文件之上的一个**视图和执行器**。

### 3. 小核心，组合优于配置

核心只默认启用最小工具集（`read` / `write` / `edit` / `bash` / `memory` / `notebook`）。
交互会话另外提供宿主工具 `ask_question`，用于向用户提问；它不属于 Agent 的
`permissions.tools` 白名单，也不参与权限审批。
普通模式的搜索走 `bash`（`rg` 优先，`grep -rn` 兜底）；规划模式提供受沙箱限制的
只读 `search_workspace`（需要系统安装 `rg`）。历史会话里内置 `grep` / `glob`
合计只占 0.2% 的调用，且不读 `.gitignore`、跳过点路径、`include` 只匹配 basename，
「无匹配」经常是错的；2026-10-31 起两者退役，不再提供半成品搜索路径。
跨 Agent 的 `create_agent` / `run_agent` / `read_agent`，以及会让进程跨越当前模型
轮次继续运行的 `submit_background_task` / `query_background_tasks` /
`manage_background_task`，都是显式选择的组合能力，不会因升级或新建 Agent 而自动
开启。其余能力来自组合：

- **Skills** —— 用 Markdown 写的能力包，渐进式加载：只有描述常驻上下文，正文在被触发时才进入（同 pi 的做法）。技能可以像库一样**安装到系统**（`av skill install`，全局 store `~/.av/skills`），再由契约里的一行 `use` 声明启用（见下文契约一节）。
- **MCP** —— 标准工具协议，在 `agent.json` 里声明即可接入。
- 不做大而全的设置面板，做一组可组合的文件。

### 4. 本地优先

数据全部在本地，无账号、无云同步、无遥测。Rust 核心驱动 Agent 循环，前端只负责渲染。

### 桌面远程访问

在「设置 → 远程访问」启动本机 Web 服务，桌面与远程浏览器共用同一个运行时。
可配置端口、随 Pipi 启动和公开 HTTPS 地址，并查看或轮换浏览器登录令牌。
服务固定监听 `127.0.0.1`；外部访问可经 Cloudflare Tunnel + Access 转发。
远程服务运行或开启桌面通知时，关闭窗口会隐藏到托盘，托盘菜单可退出；停止远程服务不会停止 Agent。
生产包直接提供内置前端资源，开发模式需先运行 `npm run build` 更新远程网页。
无桌面环境继续使用 `pipi-server`，同一数据目录只能运行一个宿主。
设计、验证与旧 systemd 部署迁移见 [remote-access.md](docs/remote-access.md)。

## Agent 的组成

| 组件 | 载体 | 说明 |
| --- | --- | --- |
| 工作目录 | `agent.json` → `workspace` | Agent 可操作的文件系统范围，可指向任意本地项目（如 `~/projects/my-app`），缺省为 Agent 目录内的 `workspace/` |
| 模型 | `agent.json` → `provider` | OpenAI / Anthropic 兼容 API（流式）；`model` 字段仅作展示标签 |
| 思考程度 | `agent.json` → `provider.reasoningEffort`（会话可覆盖） | 模型默认（缺字段）/ 关闭 / 极低 / 低 / 中 / 高 / 极高 / 最高；在新建 Agent、工作台默认模型与会话模型选择中配置，随模型绑定保存 |
| 系统指令 | `agent.toml` → `[resources].instructions` 声明的文件（默认 `harness/AGENTS.md`） | 人直接读写的 Markdown，每次运行注入为系统提示（是否取材由 `systemPrompt` 策略决定） |
| 技能 | `agent.toml` → `[resources.skills].sources` 声明的目录（默认 `harness/skills/`）；全局 store `~/.av/skills` | 能力包；仅 frontmatter 描述常驻，正文按需加载（M3）。全局安装的技能用 `[resources.skills].use` 声明启用（装 ≠ 启用，见契约一节） |
| 记忆 | `agent.toml` → `[resources].memory` 声明的目录（默认 `harness/memory/`） | 由 `memory` 工具读写的持久记忆，跨会话生效；索引（路径+摘要）常驻系统提示，正文由模型按需 read |
| 笔记本 | `~/.pipi/agents/<name>/notebooks/<session-id>.md` | 会话级工作文档：`notebook` 工具维护 `## Plan` 清单、`## Found` 与 `## Walkthrough`，右栏「笔记本」实时渲染并显示计划完成度；不自动注入上下文，模型在恢复会话时先 read（与记忆同一套渐进召回） |
| 系统提示词策略 | `agent.json` → `systemPrompt` | `both`（默认：Pipi 侧 + 工作区侧）/ `agent`（只取 Agent 侧素材）/ `workspace`（只取项目上下文）/ `none`（完全不发 system 消息，只发对话与工具定义）。策略只影响提示词：权限、沙箱、env 与受信任读取根不受影响，`workspace` 策略的 Agent 照样能用 memory 工具读写契约声明的记忆目录 |
| 沙箱 | `agent.json` → `permissions.sandbox` | `read-only` / `workspace-write` / `danger-full-access`。Linux 用 Landlock（文件系统）+ seccomp（默认禁网络），macOS 用 Seatbelt；由 `pipi-sandbox` helper 在 `exec` 前安装，子进程全部继承。`workspace-write` 只允许写工作目录、临时目录与 `/dev` 基础设备；`danger-full-access` 是显式逃生门（不挂沙箱） |
| 工具开关 | `agent.json` → `permissions.tools` | 基础工具按需启用；Agent 组合工具与后台任务托管工具必须显式开启 |
| Agent 分组 | `agent.json` → `subagent` | `false`（默认）显示在 AGENTS；Agent 的 `create_agent` 工具创建时写为 `true` 并显示在 SUBS；可在设置中更改 |
| 压缩阈值 | `agent.json` → `compactThresholdPercent` | 上下文占用达到模型窗口的这个百分比时自动压缩（默认 75）；窗口未知（0）时不压缩 |
| 压缩后目标 | `agent.json` → `compactTargetPercent` | 可选的压缩后上下文目标，占本次压缩前估算 token 的百分比（1–99）；同时决定摘要输出上限 = `min(压缩前估算 token × 百分比, 20k)`；未设置时摘要沿用固定预算（13,107）并保留最多 2 万 token 近期原文，避免改变旧 Agent 行为 |
| 请求重试 | `settings.json` → `retry` | 可重试错误的重发策略：`maxAttempts`（含首次，1 = 不重试）/ `baseDelayMs` / `maxDelayMs`；默认 3 次尝试、1s 起指数退避、30s 封顶、25% 抖动，尊重 `Retry-After` |
| MCP | `agent.json` → `mcpServers` | Stdio MCP 服务器：启用的服务器把工具以 `mcp__<server>__<tool>` 声明给模型；连接由宿主缓存在后台建立，工具清单快照在 `<Agent 目录>/mcp-cache/<server>.json`。进程默认跟随 Agent 沙箱，可用 `sandbox` 单独覆盖；env 值用 `${VAR}` 引用 `agent.toml` 的键 |
| 环境契约 | `agent.toml`（Agent 定义目录，**必需**；项目根可选）+ `agent.local.toml` + `agent.lock` | av 标准：env 声明、工具链断言、资源覆盖与技能包管理（`av skill`）；**Agent 层契约还负责编排 Agent 侧素材的路径**（`instructions` / `memory` / `skills.sources` 三项必须显式声明，`[]` = 不要），项目层不得声明 `memory`；会话启动解析一次，秘密值永不内联 |
| 会话 | `sessions.git/`（git 分支） | 一轮一个 commit，一条 entry 一个文件（内容就是那一行 JSON）；压缩＝新建分支、`git log` 即对话。旧 `sessions/*.jsonl` 只经 Agent 工作台「文件」页的显式导入迁到分支（原文件改名保留），运行时不再直接读它们 |
| 后台任务 | `jobs/<job-id>.jsonl` + `.log` | shell 进程与 child Agent 的生命周期、状态和输出；任务按 Agent/session 所有，重启只显示 orphaned，不按旧 PID 或 future 自动接管。完成时（订阅默认开启）由 `background_result` 条目写回会话并唤醒一轮 |

思考程度默认不发送额外参数，保留已有模型行为。OpenAI 兼容协议发送
`reasoning_effort`；Claude 4.6 及后续型号使用 adaptive thinking 与
`output_config.effort`（极低对应 low，4.6 的极高对应 max）；旧版 Claude
使用与 pi 一致的思考预算：极低 1024、低 2048、中 8192、高及以上 16384 token，
并受最大输出限制，至少为正文保留 1024 token。总输出少于 2048 token 时拒绝开启
旧版扩展思考。各模型与兼容端点支持的档位不同，不支持的设置会作为请求错误展示。

### OS 沙箱（当前边界）

设计与迁移细节见 [os-sandbox.md](docs/os-sandbox.md)。沙箱是唯一的安全边界，
命令文本不参与安全判定，旧的命令策略与交互审批已经删除：

- **Linux**：`pipi-sandbox` helper 装 Landlock（全盘只读、`writable_roots` 可写）
  与 seccomp（默认挡 `AF_INET`/`AF_INET6` socket），随后 `exec` 真实命令。
  Landlock 需要 5.13+ 且 LSM 包含 `landlock`；不满足时拒绝执行，不会静默降级。
- **macOS**：同一 helper 生成 SBPL profile 并 `exec /usr/bin/sandbox-exec`。
- **Windows**：暂无后端；非 `danger-full-access` 档位拒绝执行。
- helper 缺失 / 无法加载时同样拒绝；`danger-full-access` 是唯一显式逃生门。

helper 路径可用 `PIPI_SANDBOX_BIN` 覆盖；`PIPI_SANDBOX_NETWORK=1` 可在保留
文件系统沙箱的前提下放行网络，`PIPI_SANDBOX_WRITABLE` 可追加可写根（两者都是
临时逃生阀，按 Agent/按次授权是下一步）。发布包把 `pipi-sandbox` 作为 sidecar
分发：`npm run tauri:dev` / `tauri:build` 会先构建 helper 并用
`scripts/prepare-sidecar.mjs` 准备 `externalBin`。

边界说明：`workspace-write` 限制的是内容与目录结构，不是文件权限位——
Landlock 不中介 `chmod`/`chown`/`utime`；授权范围内的破坏（删自己的仓库、
把工作区内容发到已放行网络）也不在沙箱职责内。

### Agent 子进程内存

Linux 桌面与独立 Web 宿主把前台 bash、托管后台 shell 和 MCP 服务器放入
`systemd --user` 管理的同一个 `pipi-agents.slice`：这些进程及其普通子进程合计
最多使用 16 GiB 内存，不使用 swap。它们分别位于该 slice 下的独立 scope；
超限时内核可能终止其中一个 scope 内的进程，相关工具或任务报告失败，Pipi 宿主
不在这个限额中。多个 Pipi 宿主以同一系统用户运行时也共享该额度。

这不限制 Pipi 宿主本身、WebKit 渲染进程或进程内的 child Agent；GPU 显存也不在
保证范围内。整个系统或上层 cgroup 耗尽内存时，宿主仍可能被终止。此机制是资源
限制，不替代 OS 沙箱，也不是阻止有权限的进程自行迁移 cgroup 的安全边界。
Linux 需要 systemd 254+、可用的用户管理器和用户总线；无法建立限额或找不到 helper 时，
相关 Agent 子进程直接报错，不会无限制启动。其他操作系统不启用这个 Linux 限额。
手动为 Pipi 桌面进程另设 systemd scope 时，这些 Agent scope 位于独立的用户 slice，
不会自动继承那个桌面 scope 的内存限制。


正式会话输入框底部也可直接选择思考程度，立即保存为当前会话的模型覆盖；运行中不可切换。

### 默认 Agent

首次启动（或 `~/.pipi/agents/Pipi/` 不存在）时，核心会自动播种一个名为 **Pipi** 的默认 Agent：
启用全部基础工具、`workspace-write` 沙箱、工作目录为自身目录下的 `workspace/`，
与手动新建的普通 Agent 完全同构（`subagent: false`）—— 想改就改 `~/.pipi/agents/Pipi/agent.json`。

**已存在时一律不覆盖**（哪怕文件被改坏也不动用户数据）；删掉该目录后下次启动会重新播种，
想彻底移除它请改名而不是删除。

### Agent 设置工作台与临时测试

点击 Agent 名称会进入概览，查看模型、工作目录、运行状态与最近会话；正在运行的
会话会单独置顶，可直接进入查看进展。也可以继续
最近的工作或新建会话。概览的「配置与测试」与侧栏更多菜单会进入设置工作台：
中间是复用正式会话交互链路的测试对话，
右侧收纳模型、工作目录、提示词策略、权限、技能、Agent 文件和运行诊断。测试只读取
**已经保存**的 `agent.json`、`agent.toml`、契约声明的指令与记忆文件、以及技能声明
（`agent.lock`）；
保存配置或文件后会换成一个新的空测试上下文。

右栏的**技能**页管理这个 Agent 声明启用的 store 技能：启用 / 禁用、解析状态
（已就绪 / 内容缺失 / 未解析 / 被 only/exclude 过滤）、以及「同步声明技能」
（缺内容按锁复现，勾选「修复漂移」才重装与锁不一致的内容）。这些开关**立即写盘**
（与 `av skill add/remove` 同一实现，不需要「保存配置」），写完会重建临时测试会话，
让改动当场生效、fail-closed 错误当场暴露。

工作台测试的会话账本只存在于当前 Pipi 进程内，不创建 `sessions/*.jsonl`、不进入
会话列表，也不能分叉；切换 Agent 或普通会话不会中止它，返回工作台时会从
内存重新水合。这里的“临时”**只表示聊天记录和统计不持久化**：模型仍按 Agent 的
真实工具、权限、沙箱和工作目录运行，命令、文件写入及其他外部副作用都会保留，
清空测试不会回滚这些改动。需要可审计记录时，应从左侧新建正式会话。

### 左侧图标栏与分区

窗口最左边是一条常驻的图标栏，把几件事拆成各自的分区，而不是挤在同一栏里：

- **Agent**（普通 Agent 与 Subagent 分组展示；每个 Agent 下展示会话入口与分支树，点分支切换会话，含新建入口与已归档 Agent 区）。会话可手动归档；默认隐藏归档会话及其全部分叉后代，眼睛按钮可显示完整树，归档会话以较暗颜色显示，恢复后可再次打开；
- **File**（独立的 Agent 工作区文件树与多标签预览，不绑定会话）；
- **Git**（独立的工作区改动列表与差异审查）；
- **Terminal**（按工作区打开的交互式 shell，多标签；导航页与会话右栏共享同一批
  进程）；
- **搜索**（跨 Agent 与会话的检索面板，点击结果直接跳转）；
- **技能**（全局技能 store 的技能库：已安装版本与来源、内容校验、安装 / 移除、
  正文预览，以及「哪些 Agent 正在用它、一键启用 / 禁用」）；
- **MCP**（按 Agent 管理 stdio 服务器：新增 / 编辑 / 停用 / 移除、测试连接、
  连接状态与声明的工具清单）；
- **设置**（全局设置，见下节）。

当前分区在图标栏上高亮；Agent 列表不再就地过滤（搜索有自己的面板）。桌面侧栏支持
收起与拖宽；窄屏（≤860px）下导航整体进入抽屉，让主区占满宽度。正式会话的检查器
默认收起，≤1100px 时也使用抽屉，与导航互斥。连接、运行数量和版本集中在顶部状态栏。

桌面会话右栏的「浏览器」可打开 HTTP / HTTPS 页面，包括本机开发服务器。
切换标签、会话或离开聊天时页面保留在后台；关闭按钮可关闭当前页面。首次打开
页面会先建立会话；压缩分叉时页面跟随新会话。在 Linux 上地址栏同步页面地址，
并支持前进、后退和刷新。Agent 可在显式启用 `browser` 工具、且沙箱
设为 `danger-full-access` 后，在 Linux 桌面导航、读取正文和交互元素快照、点击
元素、填写普通文本框、选择下拉选项、滚动和截图。受限
沙箱下不注册该工具，因为桌面 WebView 不受 Agent OS 沙箱约束。页面内容是不可信
数据。Linux 上 Agent 导航时可创建当前会话的页面，右栏会自动接入；Linux 使用独立脚本环境保护控制
引用，但点击和输入仍是合成事件，某些要求真实用户输入的网页可能不接受。快照仅
能读取同源 iframe；无法读取的嵌入页面会在快照中提示，跨源 iframe 内的控件尚不能
操作。填写或选择后，未变化的其他元素引用可继续使用；页面结构或内容发生变化时
引用失效，需重新获取快照。密码与文件输入框不开放给 Agent。macOS 和 Windows 目前只提供
基础页面预览，Agent 控制及浏览器工具栏的页面状态操作尚未实现；远程 Web 界面不显示此标签。
Linux 图形会话中可运行 `bash scripts/test-browser-panel.sh`，以临时本机页面验证桌面
浏览器和会话控制；脚本需要前端依赖、已缓存的 Rust 依赖和空闲的 1420 端口。
归档或删除会话、归档或删除 Agent，以及丢弃临时测试会话时，宿主会撤销对应的
浏览器操作并关闭其页面；已经发出的网页操作仍可能在关闭前完成。

在同一应用窗口中切换分区后，再点击 Agent 或 Subagent 图标会回到该分区上次查看的
会话、Agent 概览或工作台；点击 Pipi 标志可回到 Agent 总览。File 和 Git 分别记住上次
选择的工作区和文件，设置保留所选分类，论坛保留当前主题和未发送的编辑内容。
这些导航位置保存在当前窗口运行期间，不改变会话数据或后台运行。

`Ctrl/⌘+K` 打开快捷面板，按 Agent、会话标题或操作名称检索，方向键选择、Enter
打开、Escape 关闭。会话中 `Ctrl/⌘+F` 查找已加载的用户与助手正文（包括代码），
以消息为单位定位，不包含思考或工具输出。阅读历史时不会抢滚动位置，可点「回到最新消息」。

未发送输入按 Agent、会话和正式/测试模式隔离。正式草稿缓存在当前窗口的
`sessionStorage`，切换页面及刷新后重新打开同一会话可以恢复，缓存不可用时只存
内存；临时测试草稿始终只在内存中。分叉或压缩换会话时草稿随身份迁移，发送失败
保留输入，成功确认只清除已提交版本。已选择但未发送的文件只保存在窗口内存中，刷新后需重新选择。
草稿不属于会话记录，也不承诺退出应用后恢复。

**技能库**是 `av` 技能包系统的前端视图，语义与 CLI 完全一致：安装只把内容放进
`~/.av/skills`（装 ≠ 启用），启用才写 Agent 契约里的 `[resources.skills].use`
与同层 `agent.lock`。启用 / 禁用写的是该 Agent **生效的最高声明层**契约（声明落在
工作区的项目层时就写那个文件），点选技能即可看到影响面；「校验全部」重算内容哈希
查缺失与漂移，漂移要在 Agent 工作台的「技能」页勾选「修复漂移」重装。git 源会联网
取精确 commit，所以安装 / 同步走阻塞线程池、界面不阻塞。

### File、Git 与会话文件

左侧图标栏的 **File**、**Git** 是独立页面，先选择 Agent 工作区即可使用，无需先开
会话。File 的资源管理器支持新建、重命名、复制、移动和删除。主区提供预览与固定标签、
面包屑、带行号和高亮的文本编辑器，以及 Markdown、图片和浏览器支持的 PDF / 音视频预览。
`Ctrl/⌘+P` 按文件名或路径快速打开，`Ctrl/⌘+S` 保存文本。

Git 按暂存的更改、工作树更改和合并更改组织文件。部分暂存的文件分别显示 HEAD 和
索引、索引和工作树之间的差异。支持暂存、取消暂存、放弃工作树更改、本地提交、
初始化仓库及创建和切换本地分支。标签页、目录展开和滚动位置按工作区与分区分别保存。
差异编辑器支持逐块暂存或取消暂存。源代码管理图展示本地提交和分支关系，展开提交可查看
改动文件。资源管理器的时间线展示当前文件的 Git 提交。

从编辑器操作菜单打开「引用到会话」，选中代码行（Shift 扩展范围）并补充意见后，可以选择目标会话或新会话
草稿，加入带工作目录、相对路径、内容版本和行号的引用，再返回对应会话；不会自动
发送模型请求。会话右上角的「会话文件」只展示本次 read/write/edit 涉及的文件与
工具操作记录，历史差异在右栏查看，磁盘当前内容跳到独立 File 页面打开。右栏首个
「笔记本」页渲染当前会话的 notebook（`- [ ]` 清单换算成完成度），有内容时图标上
带一个小圆点；「历史」页只读展示当前会话分支的提交（一轮一个 commit，可展开看本轮
新增的 entry kind），提交正文仍在 git 里，不在界面重复搬运。

Agent 可以用 `ask_question` 请求用户回答：`sync` 必须明确填写，`true` 等待回答，
`false` 发出后继续。选项是可选的，用户可选一项、自由填写，或两者同时提供。
问题与回答写入会话恢复账本；未送出的异步回答在重启后进入暂停的待发队列，需用户
恢复队列；同步等待在重启后标记为中断，不会自动恢复执行。普通回答不是权限批准。

输入框中的会话权限仅影响此会话的后续轮次，排队消息保留入队时的选择，重启后恢复
Agent 默认设置。规划模式只开放读取和工作区搜索；询问模式对修改操作逐次请求人工
批准；工作区模式允许工作区沙箱内的操作；自动审查模式使用当前模型另发无工具请求
审查操作，失败或不确定时交给用户决定，可能产生额外费用；完全访问不设文件和网络
沙箱，需要明确确认。自动和人工审查结果记录在会话账本中，审查不能扩大沙箱权限。
工作区模式的 MCP 使用独立受限进程，规划、询问和自动审查模式暂不启动 MCP；受限
模式暂不提供论坛和子 Agent 工具。运行中改变模式不影响当前轮，也不会改变已经启动的
后台进程。沙箱以外的 Pipi 宿主文件工具仍受各自的路径限制与权限审批约束。

文件读取只在工作目录内进行，不跟随符号链接，不执行 HTML / SVG，不自动加载
Markdown 外部图片。桌面与远程共用同一组宿主命令。
格式限制、刷新方式和验证入口见 [file-preview.md](docs/file-preview.md)。

### 用户终端

左侧图标栏的 **Terminal** 是按工作区打开的交互式 shell，无需先开会话：页面顶部
选择工作区，标签栏可新建多条（每工作区最多 8 条）。会话右栏也有**终端** tab，
显示同一工作区里的同一批 shell；切换会话、离开页面或压缩分叉都不杀进程，只有
关闭标签、工作区不再被任何 Agent 使用或退出应用时才收尾。

终端用真实 PTY（`portable-pty`）启动 `$SHELL -l`，初始目录是工作区根；用户可以
`cd` 到任意位置、安装依赖、联网。它由用户驱动，**不套 Agent 的 OS 沙箱**：沙箱
约束的是模型执行，不是坐在键盘前的人。Agent 不能直接操作这些终端；未来
「Agent 辅助操作用户终端」需要单独的用户授权设计。输出通过 `read_terminal` 的
chunk 游标长轮询取回（base64 字节，可跨 UTF-8 分块），输入与尺寸走普通宿主
命令，因此桌面与 Web/远程模式共用一套实现；高频输出不会挤占 Agent 事件总线。
缓冲保留最近约 2 MiB，超出后新接入的 xterm 会显示截断提示并尽力重绘；应用重启后
终端不恢复（进程本地）。桌面与 Web 界面都可用。

### 全局设置

图标栏底部的齿轮打开**全局设置**：分类显示在应用现有的左侧栏，主区显示所选分类的内容，
不再额外占用一列导航。手机上通过顶栏按钮打开同一个侧栏抽屉。设置按类别划分：

- **外观**：深色 / 浅色主题与文件图标主题。首次使用时，如果宿主安装了 VS Code 的 Seti
  主题则默认启用；也可选择 Pipi 内置图标或其他已安装的 VS Code 图标主题，安装扩展后刷新列表。支持 SVG / PNG、
  图标字体、文件名 / 扩展名 / 语言与文件夹映射，以及浅色 / 高对比度覆盖；图标资源
  仅从扩展目录内读取。图标主题选择保存在宿主 `~/.pipi/file-icon-theme.json`，远程设备
  连接同一宿主时使用同一选择。Pipi 不安装 VSIX 或运行图标扩展代码；
- **上下文**：压缩是否先分叉新会话；
- **重试**：最大尝试次数、起始退避与退避上限；
- **通知**：桌面后台提醒与逐设备 Web Push；回复完成与运行失败共用事件。
  iPhone 通过 HTTPS 添加到主屏幕后开启，使用与验证见 [notifications.md](docs/notifications.md)；
- **模型提供商**：端点与密钥、默认提供商、模型目录刷新；协议默认「自动」（按模型
  决定，见「与 opencode 的关系」的模型目录一条），也可对某一家固定协议；
- **账户**：Web 模式下的远程访问凭据与退出登录（仅在需要认证时出现）。

改动即时保存（外观图标选择单独保存在 `file-icon-theme.json`，其余写入 `~/.pipi/settings.json`）；齿轮在设置打开时高亮，再点一次或点顶栏
返回即回到设置前的界面；点图标栏的其他分区也会切走设置并恢复对应的侧栏。

### Agent 组合（第一阶段）

Agent 可以通过三项显式工具组合已有 Agent。**委派一次任务不等于定义一个
Agent**：一次性工作走 `run_agent` 的 inline 模式，只有会被反复使用的角色才
值得 `create_agent`。

- `create_agent`：用结构化参数创建一个持久的、可复用的 Agent，并将 `agent.json`
  的 `subagent` 设为 `true`（显示在 SUBS）；模型、工作目录、沙箱和基础工具从
  调用者继承，`instructions` 写入新 Agent 的 `harness/AGENTS.md`，并写好
  `agent.toml`（默认契约：三项素材位置）与 `harness/` 骨架。设置界面可将它改回
  普通 Agent。新 Agent 不继承三项 Agent 组合工具。**只在同一角色会被反复使用时
  调用**；一次性任务用下面的 inline 模式，避免 SUBS 持续膨胀。
- `run_agent` 有两种模式：
  - **已有 Agent**：默认在目标 Agent 下创建一个全新 session；传入 `sessionId` 时
    在已有 session 上继续（保留历史、模型选择与统计，运行中/归档会话会被拒绝，
    且只支持前台等待）。若当前 Agent 同时启用了
    `query_background_tasks` 与 `manage_background_task`，默认提交为托管后台任务并
    立即返回 `jobId`；可用 `background:false` 保留同步等待并返回最终文本与
    `sessionId`。异步任务通过同一组后台任务工具查询输出、等待变化或终止。
    单次 child 运行有 10 分钟时间上限，超时与中止一样落盘为可读取的终态；运行
    期间的工具调用与轮次完成作为任务输出记录。
  - **一次性子运行（inline）**：不传 `name`、改传 `instructions`（可再传 `tools`
    限定基础工具子集）。宿主在**调用者自己的 `sessions.git`** 里开一条 child
    session，首条条目写 `subagent_run` 标记（父 Agent + 父会话 id），不创建任何
    Agent 目录；工作区、沙箱、env 与模型继承调用者，系统提示是「委派身份 +
    instructions + 环境/工具清单」，不继承调用者的 harness/记忆/技能索引。仅支持
    前台；一次性子运行的会话不能按普通会话续跑（否则会按调用者的完整定义重新
    装配工具，破坏单层委派）。侧栏不列出这些会话，`read_agent(sessionId)` 仍可读。
- `read_agent`：按 `sessionId` 读取目标 Agent 已落盘的最终输出；省略时读取
  最近活跃的 session。

Agent 组合仍固定为单层：child 运行时只注册基础工具，不支持递归委派。shell 进程
与异步 child Agent 共用三项显式托管工具，任务按父 Agent 的 session 所有，完整
状态写入父 Agent 的 `jobs/`；应用重启后运行态任务只显示为 `orphaned`，不冒险
接管遗留 PID 或未完成的 child future。

**推送式完成通知（订阅默认开启）**：`submit_background_task` 与
`run_agent(background:true)` 都有 `subscribe` 参数（默认 `true`）。任务进入
`completed` / `failed` 时，宿主在 300ms 窗口内合并同会话的结果，把
`background_result` 条目写回会话并**自动起一轮**（会话运行中则排进现有队列）——
模型提交后可以直接结束本轮，不需要用 `waitMs` 阻塞轮询。通知回放成一条带
`<background task result>` 标签的 User 消息，前端渲染成系统通知卡而不是用户气泡。
长驻进程（dev server / watcher）传 `subscribe:false`；`terminated`（终止是会话
自己的决定）与重启后的 `orphaned` 一律不唤醒；模型已经用 `query_background_tasks`
（含 `waitMs`）读到终态的，不再重复推送；宿主界面的查询不会代替模型确认已读。
运行中积累的通知保留独立结果身份，按队列顺序每轮最多合并 8 条；即使通知已入队，
模型随后查询到终态也会在出队时去重。停止会话会暂停等待中的结果处理，用户可在
队列中继续或移除；待处理队列只保存在运行中的宿主，退出后任务日志仍可查询，
但未处理的自动通知不会自动恢复。

### MCP（stdio）

`agent.json` 的 `mcpServers` 声明 stdio 服务器，启用的服务器把工具交给模型。
应用内的 **MCP** 页面（图标栏「MCP」）是这套配置的前端视图：按 Agent 分组列出
服务器，新增 / 编辑 / 停用 / 移除都写回 `agent.json`（走 `save_agent` 的同一份
校验）；「测试连接」按未保存的草稿启动一次临时连接（握手 + 列工具后立即关闭），
不写连接缓存、不影响正在运行的会话。运行中的会话从下一轮开始使用新配置。

```json
{
  "mcpServers": [{
    "name": "filesystem",
    "command": "npx",
    "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/dir"],
    "env": {},
    "enabled": true,
    "sandbox": "danger-full-access",
    "timeoutSeconds": 120,
    "startupTimeoutSeconds": 60,
    "parallelCalls": false
  }]
}
```

- **工具命名**：`mcp__<server>__<tool>`（字符集外替换成 `_`，超过供应商 64 字符
  上限时截断并追加稳定哈希）。每个 Agent 最多声明 64 个 MCP 工具，描述截断到
  1024 字符，参数 schema 超过 16 KiB 时降级成宽松对象；因数量、重名或 schema
  限额受影响的工具会在 MCP 页面提示。
- **连接生命周期**：宿主在每轮开始时按定义刷新服务器集合（配置指纹 = 命令 /
  参数 / env / 工作目录 / 沙箱；任一项变化就重连）。连接在**后台**建立，注册表
  每轮只声明当时已知的清单；调用前连接已断时会重连。请求可能已发出后的断线、
  超时与取消一律报告结果不明，不自动重放有副作用的工具。`tools/list`
  的结果按不含明文环境变量的指纹落盘到 `<Agent 目录>/mcp-cache/<server>.json`，让 App 重启后的
  第一轮就能声明工具（进程仍然按需拉起）。服务器发
  `notifications/tools/list_changed` 时宿主重列并更新快照，下一轮就能看到新工具。
- **超时与并发**：`timeoutSeconds`（单次调用，默认 60）与
  `startupTimeoutSeconds`（握手，默认 20，`npx` 首次下载依赖常常不够）按服务器
  可配。`parallelCalls` 默认 `false`：同一台服务器的调用串行执行 —— MCP 协议
  支持并发，但不少服务器假设调用不并发；确认无状态后再打开。
- **中止与输出上限**：用户停止时在途调用会立即放弃并发出
  `notifications/cancelled`（服务器可能仍执行完，只是不再等结果）。等待同一
  服务器的串行锁、连接和发送请求都响应停止；入站消息限制 8 MiB，文本结果按
  2000 行 / 50 KiB 截断，超大的 `structuredContent` 不写进会话条目，图片有大小上限。
- **权限**：启用一台服务器**就是**它那批工具的授权 —— 它不经过
  `permissions.tools`（那份白名单只管内置工具）。服务器进程经
  `pipi_sandbox` spawn，默认跟随 Agent 的 `permissions.sandbox`；
  `mcpServers[].sandbox` 可单独覆盖（典型场景：`npx` / 联网类服务器在
  `workspace-write` 下会被 seccomp 断网，需要显式写 `danger-full-access`）。
- **env**：子进程环境 = av 契约解析出的 `resolved_env` + 服务器自己的 `env`；
  值里的 `${VAR}` 只从契约解析结果取值，缺值 fail-closed（秘密值永远引用式）。
  服务器是 Agent 级进程，不注入会话级变量（`AV_SESSION`）。
- **已知边界**：只支持 stdio（HTTP / SSE / OAuth 未实现）；不转发
  resources / prompts / sampling / elicitation；没有健康心跳，断线只在调用时
  重连；工具描述与输出都是外部文本，按不可信内容对待。

## 架构

```
┌──────────────────────────────────────┐
│        前端 · React + TypeScript      │  只渲染：Agent 列表、会话、文件视图
└────────────────┬─────────────────────┘
                 │ Tauri IPC（invoke / events）
┌────────────────▼─────────────────────┐
│  crates/pipi    Tauri 薄壳           │  commands：只做 IPC 转发
│  pipi-core      Web 宿主（feature）  │  axum WS + /api/invoke + 鉴权
├──────────────────────────────────────┤
│  pipi-core      宿主层               │  命令表、会话槽、运行编排、后台
│  ├─ runtime      多会话索引与装配    │  主轮 / child / 压缩共用单会话内核
│  ├─ commands     宿主命令表          │  参数结构 + 实现 + dispatch（只有一份）
│  ├─ settings     全局设置            │  供应商、压缩阈值、重试策略
│  └─ tools::agent Agent 组合工具      │  显式启用；基础工具来自 pipi-tools
├──────────────────────────────────────┤
│  pipi-agent     L5 单会话内核        │  生命周期 / 账本 / 主循环 / 压缩编排
│  pipi-context   上下文与运行策略     │  预算 / 裁剪 / 压缩流水线 / 重试退避
│  pipi-venv      Agent 环境域         │  清单与注册表 / av 契约（含 av CLI）
│                                      │  / 技能中心 / 纯提示词层
├──────────────────────────────────────┤
│  pipi-protocol  契约层               │  DTO + 会话条目格式 + 端口（唯一被所有层依赖）
│  pipi-session   会话载体             │  git 分支（一轮一 commit）+ 旧会话导入
│  pipi-automation 自动化载体          │  定义校验 / 调度计划 / 模板 / 纯文件存储
│  pipi-tools     工具实现             │  内置工具（bash/read/write/edit/…）
│  pipi-sandbox   OS 沙箱               │  Landlock/seccomp/Seatbelt + helper（唯一边界）
│  pipi-provider  模型面               │  rig 适配 + models.dev 目录（唯一 HTTP）
└──────────────────────────────────────┘
```

前端的会话状态独立于组件生命周期：`session-runtime.ts` 统一订阅宿主事件，按
`(Agent 名, sessionId)` 路由到 `session-controller.ts`。控制器负责历史快照、
run 代际、停止确认与压缩重键；`chat/ChatView.tsx` 编排会话视图，`ChatToolbar` 与
`ChatComposer` 分别负责工具栏与输入交互。
退出或卸载视图不会中止运行。实际运行状态仍由 Rust 会话守卫与 `session_infos`
确认，持久历史仍来自会话载体（git 分支）；前端缓存不设置运行会话数量上限。

前端导航的 Agent 与 Subagent 是两个独立分区，各自展示列表、概览、会话活动与
归档；搜索和快捷操作仍可跨分区跳转。共享导航入口集中在 `app/AppNavigation.tsx`，
Agent 身份样式由 `components/AgentAvatar.tsx` 统一渲染。样式按职责与功能组织：
`styles/foundation/` 定义主题令牌与全局基础，`styles/components/` 拥有共享控件，
`styles/features/` 拥有消息、输入、Agent 配置、技能、文件与 Git 等功能，
`styles/content/` 定义 Markdown 内容呈现。响应式与触屏规则跟随所属功能，
`styles.css` 只按级联顺序聚合；归属与维护说明见 `src/styles/README.md`。

`pipi_agent::session::AgentSession` 拥有单会话的消息、账本、模型绑定、统计、
运行守卫与 abort / steering。宿主注入存储端口、provider、工具与已解析的预算和选项；
同步预约并落输入后返回可调度的 `PreparedRun`，内核不选择执行器、不读取产品配置。
手动压缩、交互运行和一次性子运行共用进程级 runId 分配与同会话互斥。

`pipi_core::runtime` 的公共入口位于 `runtime/mod.rs`，内部按 `slots`（多会话索引）、
`lifecycle`（宿主生命周期）、`execution` / `child` / `ephemeral` / `compaction`
（能力装配与调度）、
`model`（模型与凭据解析）、`events`（身份信封与宿主重键）拆分。内核压缩更换账本后
通知宿主移动索引和后台任务归属，再发旧 id 的 `session-switched`，后续事件用新 id。
宿主事件协议（`RuntimeEvent` 与各 envelope）在 `pipi_core::events`；
`background` 通过 `ChildAgentRunner` 端口拿到 child 运行能力。桌面与 Web 共用这些实现（Web 宿主是 `pipi_core::server`，`--features
server`）。前端 `ipc.ts` 声明命令参数、返回值和事件类型，`npm run test:frontend`
会核对桌面注册、Web 路由和共享 JSON wire 样例；宿主层的
`cargo test -p pipi-core` 验证同一份样例的 Rust 序列化。

复杂度优化的实施记录、基线和验证范围见 [docs/complexity-optimization.md](docs/complexity-optimization.md)。

### 上下文压缩（策略与流水线）

把「一次压缩」拆成 **计划 → 校验 → 应用/落盘**，
策略只产出 `Plan`、不直接改历史 —— 不变量统一校验、UI 能观测（事件带策略名与
前后 token）、落盘能回放，都只依赖这一层。策略按**能否从原始历史重算**分两类，
这条线决定扩展成本：

| 类别 | 例子 | 持久化 | 应用位置 |
| --- | --- | --- | --- |
| 投影式（`project` 路径，纯函数、确定性） | 旧工具输出清理、边界硬裁 | **不落盘**（回放时重算） | `transform_context`（组装请求时） |
| 替换式（`compact` 路径，信息已丢失） | LLM 摘要 / Agent 编辑 | 必须落盘为 `compaction` / `context_edit` 条目 | turn 边界（自动）或手动按钮 |

- 「何时压」由 `pipi-agent::session` 决定，策略只回答「我能不能压」。触发口径只有一处
  （`Budget::trigger_tokens` = **窗口 × 百分比**，默认 75%，按 Agent 在
  `agent.json` 的 `compactThresholdPercent` 调；窗口未知时为 0 → 不压缩）；
  **手动压缩**（右栏「状态」→ 上下文行的 **Summarize** / **Compact**）跳过阈值 ——
  用户点了就压，其余路径完全相同（同一个 `run_compaction`，因此同样分叉并切换会话）；
  Summarize 走摘要，Compact 走 Agent 编辑（见下）；
- 「压到多少」独立于触发线：可选的 Agent 级 `compactTargetPercent` 以本次压缩前
  的估算 token 为基数，既决定摘要输出上限（`min(压缩前估算 token × 百分比, 20k)`），
  也决定保留多少近期原文；未设置时摘要沿用固定预算（13,107）与固定 2 万 token
  尾部预算。摘要撞到输出上限时，会把截断的摘要作为输入压短重试一次；仍截断则
  fail-closed 丢弃，不保存半截摘要。切点只落 user 边界，故目标是近似值；压缩事件
  展示前后估算 token 与保留比例。该设置不改变何时触发自动压缩；保存后对已打开会话随后启动的轮次或手动压缩生效，正在执行的轮次沿用启动时的设置；
- 投影式流水线按成本从低到高跑：**先清旧工具输出**（不花 LLM 调用、不动对话
  结构，对齐 Claude Code 的「先清旧工具输出再摘要」与 Anthropic context editing
  的 `clear_tool_uses_*`），仍超预算才硬裁；因为不落盘，改这一档不动会话格式；
- 替换式有两档：
  - **摘要**（`llm-summarize`）：落盘字段对齐 pi —— `keep_from_entry`（= 上游
    `firstKeptEntryId`，回放时保住这段原文）、`strategy`、`usage`（摘要调用的用量
    计入会话账本，但不改写「当前上下文占用」口径，见 `stats::record_ledger`）；
  - **Agent 编辑**（`agent-edit`）：一次独立的纯文本调用把**完整历史**编号后发给
    模型，模型只返回 `clear_tool_results` / `drop_thinking` / `drop_turns` 的 JSON
    清单，运行时校验后落 `context_edit` 条目（`cleared` 存条目 id + 占位文本，
    `removed` 是整轮展开的条目 id，`thinking_removed` 是剥 Thinking 的 assistant
    条目 id）。它不生成摘要、保留历史结构；保护首条 user、摘要消息、最近
    `keep_budget_for(tokens)` 的尾部与最后一条 assistant，删除按整轮展开、清理只换
    toolResult 内容，配对不变量仍由 `validate` / `validate_result` 把关。完整历史
    必须塞进一次请求（估算输入 ≤ 100k 且 `输入 + 8k ≤ 模型窗口`），超过提示改用
    Summarize；它和摘要共用 `Budget` / fork 配置，手动按钮先上，自动触发
    留待后续；
  - 重开时从活跃路径的原始消息和压缩用量重建累计统计，被摘要/编辑替换的请求仍计费；
- 硬不变量集中在 `compaction::validate` / `validate_result`：切点不得孤立
  toolResult、就地改写不得改角色、压缩后破损度不得增加（历史里本来就有的中段
  悬挂不算在压缩头上）；
- 参数集中在 `Budget::from_window`，加一档投影式压缩 = 一个具象策略 + `project`
  里一行调用。

**压缩默认分叉会话**：摘要/编辑成功后先分叉出新会话（活跃路径完整拷贝 +
`compaction` / `context_edit` 条目 + 溯源标记 `compaction-fork:<原 id>` /
`context-edit-fork:<原 id>`），把 writer 换过去。原会话和新会话都保留在活跃列表。

- 设置（`~/.pipi/settings.json` 的 `compaction` 段）：`forkBeforeCompact` 默认开启；
  关闭时回到原地压缩。旧 `archiveOriginal` 设置为兼容保留，但压缩不会自动归档原会话。
- 失败降级：摘要调用失败 → 本轮不压缩；分叉或写入失败 → 清理半成品并退回原地压缩。
- 会话身份变了要通知前端：切完 writer 先发 `session-switched`（envelope 用**旧 id**，
  因为此刻前端身份还是旧的），再让后续事件带新 id —— 顺序反了前端会收不到切换、
  `running` 卡在 true。

### 请求重试（可重试错误的重发）

上游供应商的失败里有一半是瞬时的（限流、5xx、连接被重置、代理把 SSE 掐断），
重发一次往往就好；另一半（请求不合法、鉴权失败、上下文超限、配额耗尽）重发只会白等。
所以**分类**与**重发**分在两层做（`retry` 模块）：

- **provider 层只分类**：把 rig 的结构化错误映射成「可重试 / 终态」，并把服务端
  要求的等待（`Retry-After`）带进 `StreamEvent::Error`。分类表：

  | 错误 | 判定 |
  | --- | --- |
  | HTTP 408 / 409 / 429 / 5xx | 可重试 |
  | 传输失败（发送失败、连接重置、DNS、流提前结束） | 可重试 |
  | 工具调用参数被截断（rig `UnparseableToolInput`） | 可重试 |
  | HTTP 400 / 401 / 403 / 404 / 413 / 422 | 终态 |
  | 429 但 body 是配额 / 计费（`insufficient_quota` 等） | 终态 |
  | 请求构造、序列化、URL 错误 | 终态 |
  | 用户中止 | 永不重试 |

- **agent_loop 层重发**（唯一的重发点，避免多层重试放大）：按策略退避后重发整轮
  请求，退避期间与 `AbortSignal` 竞速（点停止立刻生效），并向前端发 `retry_start`
  （对话里出现一行「↻ 2 秒后重试（1/2）· 原因」）。三条硬规则：
  1. **已经向用户输出过正文就不再重放**（重复文本比失败更糟）——提示为
     「已输出部分内容，未自动重试」，用户可手动继续；
  2. **例外**：只有工具调用块（参数被打断）时允许重放，半截参数绝不交给工具执行；
  3. **无进展超时最多额外重试 1 次**（每次尝试都要花掉整个 timeout 预算，
     三次就是 15 分钟，用户会以为卡死）。
- **摘要压缩调用共用同一策略**（`compaction::llm::summarize`）：它把文本攒在本地、
  没有增量发给用户，重放天然安全，所以不受「已输出正文」那条限制；顺带补上
  「流没走到结束帧就不算成功」的校验（此前会把半截摘要当成功）。
- 策略配置：`~/.pipi/settings.json` 的 `retry` 段（`maxAttempts` / `baseDelayMs` /
  `maxDelayMs`，字段级 default 兼容旧文件，读入时夹到安全区间），设置面板的
  「重试」分组可改。

失败、用户停止或整轮超时会保留已经收到的正文与 thinking，随终态写入会话；未完整
确认的工具调用丢弃。失败 / 中止的助手消息仅供查看，后续模型请求跳过它们，再修复
工具配对，避免把半截推理或工具参数重放给供应商。消息时间戳贯穿流式与终态，前端
以完成快照收尾，`agent_end` 补回事件或重连水合均不会重复显示同一次错误。
整轮超时会发出中止信号；provider 的事件接收方关闭时也会立即释放上游流连接。
协议记忆由宿主在运行前解析；provider 严格按本次 `Model.api` 发送，避免旧记忆
覆盖协商结果。紧接本轮的自动摘要沿用本轮最后成功的协议，manual 模式仍使用声明。

模型请求失败时，本机 stderr 输出 `pipi: 模型请求失败` JSON：协议、主机名、耗时、
HTTP 状态、请求 ID（`x-request-id` / `request-id` / `cf-ray`）与流计数。它不记录
密钥、URL 路径/query、请求正文或模型输出；systemd 部署可在宿主日志中查看。

**不做**：请求级断点续流（四家上游都不做，rig 的 SSE 重连需要消费者在错误后继续
poll 才生效，且 4xx/5xx 本就不在其重试范围内）；上下文超限的「压缩后自动重发」
（那是另一个特性，当前按终态处理并在错误里说清原因）；凭据轮换与备用模型切换。

### 并发模型（多路会话同时运行）

- **会话槽按 (Agent 名, 会话 id) 索引**：`RuntimeState` 持的是
  `Mutex<HashMap<SessionKey, HostSession>>`，每个槽持有一个 `AgentSession`，内核拥有
  abort / 运行守卫 / writer / 统计，所以**同一个 Agent 可以同时开多条会话、每条
  各跑一轮；不同 Agent 更是互不影响，路数不限**（没有并发上限设置、没有信号量；
  每轮运行是注入运行时上的一个独立任务）。桌面壳与 Web 服务同款语义。
- **运行守卫按会话**：同一条会话同时只能跑一轮（**同会话串行是硬不变量**，第二轮
  会被拒并提示先停止或走插话）；别的会话、别的 Agent 照跑。`stop_run` 只停指定的
  那一条。
- **换会话要换键**：压缩分叉出新会话时，条目从旧键搬到新键（同一个 `AgentSession`
  对象：运行守卫 / abort / writer 跟着走），随后发 `session-switched` 让前端把
  视图身份切到新 id。
- **身份进 IPC**：会话类命令都带 `agentName` + `sessionId`
  （`session_info` / `session_running` / `stop_run` / `steer` / `session_stats` /
  `session_messages` / `set_session_model` / `compact_now`；`send_prompt` 的
  `sessionId` 为空 = 新建一条）；`session_infos` 返回所有打开中的会话，前端由此
  得到「哪些会话正在跑」的**集合**，左栏仓库行与分支节点据此显示运行/未读标记。
- **Agent 级统计**：`agent_stats` 按主 Agent 扫描活跃会话的 git 条目，汇总 token、
  模型/工具分布与按天趋势；Subagent 由主 Agent 组合产生，不计入统计（后端 fail-closed）。
  成本按 models.dev 报价估算（每百万 token），没有可信价格时显示未知而不是按 0 计算。
  数据只在读侧聚合，不新增账本或数据库；同一会话指纹 + 目录价格的响应会走进程内缓存。
- **事件本就带身份**：所有 envelope 都带 `agentName` + `sessionId` + `runId`，前端
  按身份过滤 —— 所以多会话并发不需要新的分发通道。
- **前端**：离开会话视图**不再中止运行**（后台继续跑、继续落盘；回到视图时用
  `session_messages` / `session_info` 重新水合）；切换 Agent / 切换会话都不再被拦 ——
  会话之间是独立的路，运行中的会话也可以随时打开查看。`new_session(agent)` 只释放该
  Agent 名下**空闲**的会话（正在跑的那条留着），用于「新建会话」与离开时的清理。
- **宿主所有权**：桌面壳与内嵌 Web 服务共用一个 `RuntimeState`；独立
  `pipi-server` 面向无桌面环境。宿主启动取得数据根目录的进程锁，同一数据目录
  同时只允许一个宿主，避免跨进程写入同一会话。

- **桌面正常退出**：先拒绝新运行，通知会话与托管后台任务停止，等待轮末提交，
  再重试空闲会话尚未提交的缓冲并退出。窗口标题显示停止/保存进度；15 秒超时或
  提交失败会保留应用，再次关闭可重试。仅隐藏到托盘时继续后台运行；强杀与崩溃
  不属于这条正常退出保障。完整会话条目会在运行中原子落盘，流式回复最多每秒
  保存一次快照；异常退出后重新打开可看到恢复内容和中断提示，下一轮开始前先提交
  恢复记录，不自动重跑工具。未开始执行的待发消息仍只在内存中。

### 发送、引导与待发消息

运行中输入框有两个独立按钮：**引导**把消息交给当前任务的下一次上下文，
**排队**等当前任务结束后再启动新一轮，每条消息各跑一轮。Enter 默认发送或排队，
Alt+Enter 引导当前任务，Shift+Enter 换行。消息实际起跑前只显示在待发箱中。

输入框左下角可添加 PNG、JPEG、GIF、WebP 图片（最多 4 张、总计 1 MiB）及 UTF-8 文本文件
（单个不超过 48 KiB，消息与文本附件合计不超过 64 KiB）；PDF 和其他二进制格式暂不支持。
图片作为多模态消息发送，文本文件内容作为标记后的文本发送；发送后会随会话记录保存。
图片能否被理解取决于所选模型是否支持视觉输入。

「延迟发送」可设置 1–43200 分钟：到时后等待这条会话空闲，再进入发送队列；
尚未到时的消息不会挡住其他已到时的消息。待发箱支持暂停、继续及逐条取消。
停止当前任务或本轮失败会暂停未发消息，需显式继续；压缩分叉后待发箱跟随新会话。
桌面与 iPhone Web 共用宿主队列，切换页面、断开浏览器不影响发送，**宿主必须在线；
退出 Pipi 会清空尚未发送的消息**。详情见 [message-queue.md](docs/message-queue.md)。

### 与 pi 的关系

核心从 [pi](https://github.com/earendil-works/pi) 移植为 Rust，模块映射：

| pi | crate / 模块 | 备注 |
| --- | --- | --- |
| `packages/ai` types | `pipi-protocol` | 消息/内容块/事件协议，JSON 字段名与上游一致 |
| `packages/ai` api adapters | `pipi-provider` | 采用 rig（第三方）承载协议层，本仓库只做 pi 风格消息/事件的映射 —— 采纳 opencode「provider 交给 Vercel AI SDK」的同款决策 |
| `packages/agent` agent-loop | `pipi-agent::agent_loop` | 事件流 + steering + 工具批次执行；引导作用于当前任务，宿主待发箱以独立新运行实现排队/延迟发送，迟到引导由内核收割保留 |
| `packages/agent` harness/tools | `pipi-tools` + `pipi-core::tools::agent` | `pipi-tools` 提供 read/write/edit/bash/memory/notebook；核心保留显式的 Agent 创建、运行与输出读取组合工具 |
| `packages/agent` harness/utils/truncate | `pipi-tools::truncate` | 2000 行 / 50KB，同一套提示文案 |
| `packages/agent` harness prompt/resources | `pipi-venv::prompt` | 项目上下文发现、UTF-8 预算和纯 system prompt 渲染；不依赖 Agent 存储或运行时 |
| `packages/agent` harness/session | `pipi-protocol::session`（条目格式与回放）+ `pipi-session`（载体） | 树状 Entry（id/parentId/seq）；载体是 git 分支（一轮一 commit，压缩＝建分支），旧 JSONL 文件只经显式导入迁移；Pipi 增量新增 `compaction` 条目类型 |
| `packages/agent` harness/runtime | `pipi-agent::session` | 单会话生命周期、运行守卫、历史恢复、累计用量和压缩持久化；通过协议端口注入能力 |
| （Pipi 应用层） | `pipi-core::runtime` | 会话槽、后台 Agent 编排和宿主事件协议；Tauri 与 Web server 共用，IPC payload 不变 |
| `packages/agent` compaction（启发式） | `pipi-context::context` | token 估算（chars/4）、`prune_cut_index` 切点决策、`transformContext` 钩子 |
| `packages/agent` compaction（LLM 摘要替换） | `pipi-context::compaction` | 见下文「上下文压缩」：摘要替换旧轮次 + 保留近期原文（keepRecentTokens=20000）；摘要骨架 prompt、旧摘要经 `<previous-summary>` 交回 update 版指令、文件操作清单追加在摘要末尾；落盘为 `compaction` 条目（含 `keep_from_entry`），重开/分叉时回放 |
| `packages/agent` skills（frontmatter） | `pipi-venv::skills` | 渐进式披露：索引常驻上下文，全文模型按需 read；技能包管理（store/锁/安装）见「agent.toml 契约」一节 |

有意推迟移植（需要时再从上游搬）：hooks 全集、prepareNextTurn、
其余 provider、图片工具。Pipi 自己新增：`pipi-sandbox`
（OS 沙箱与 helper）、
`pipi-venv::agents`（Agent 注册表）、`pipi-provider::catalog`（模型目录，
models.dev）、`pipi-venv::skills`（技能中心）、`pipi-forum`（纯文件的本地
论坛，见 `docs/agent-forum.md`）、`pipi-automation`（自动化任务的定义校验、
调度计划与纯文件存储，见 `docs/automations.md`）、
memory 工具（含渐进召回注入）、notebook 工具（会话级工作文档，右栏渲染）；
文件搜索交给 bash（`rg` / `grep` / `find`）。

**用量口径**（`pipi_protocol::Usage`，与 pi 的 `AssistantMessage["usage"]` 一致）：`input`
只计**未命中缓存**的提示词 token，命中/写入分别落在 `cache_read` / `cache_write`，
于是「提示词总量 = input + cache_read + cache_write」、「命中率 = cache_read / 提示词
总量」这两条算式在各协议下都成立。各协议的上报口径不同 —— OpenAI 兼容的
`prompt_tokens` **已含** `prompt_tokens_details.cached_tokens`（DeepSeek 的
`prompt_cache_hit_tokens` 同理），Anthropic 的 `input_tokens` 则不含 —— rig 两种都原样
透传，所以拆分在 `provider::from_rig_usage` 按 `Api::prompt_tokens_include_cache`
完成（对齐 pi `openai-completions.ts` 的 `Math.max(0, promptTokens - cacheRead - cacheWrite)`）。
上层（stats / 前端脚注）只读归一化后的值，不再自行相加。

### 与 opencode / hermes 的关系

- **opencode**（[anomalyco/opencode](https://github.com/anomalyco/opencode)，原 sst/opencode）：
  「provider 层用第三方库」的架构决策来自它
  （它用 Vercel AI SDK，我们用 rig）；`session.ts` 里 usage 的归一化口径
  （cache read/write 从输入中拆分）与我们的 Usage 字段一致（拆分位置见上文
  「用量口径」）。文件搜索不再自带 `grep` / `glob` 工具：两者在历史会话里合计
  只占 0.2% 的调用，且实现不读 `.gitignore`、会给出错误的「无匹配」；搜索统一
  走 `bash`（`rg` 的 gitignore 语义比内置 walker 正确）。
- **工具配对不变量**（pi + opencode）：OpenAI / Anthropic 都要求「带
  `tool_calls` 的 assistant 消息后面必须紧跟回答每个 `tool_call_id` 的 tool
  消息」，历史里任何破损（进程中断、批次中止、手工编辑）都会让请求被 400
  拒绝。Pipi 三层保证：批次中止时仍为每个调用产出错误结果（对齐 pi 的
  post-tools 不变量与 `createErrorToolResult`）；打开会话时修复被中断的
  **尾部回合**并落盘（对齐 pi recovery 对 orphaned 任务的结算）；发送前
  `context::repair_tool_pairing` 兜底（对齐 opencode `session/message-v2.ts`
  给 pending/running 调用补 `output-error` 的做法）。
- **模型目录**：运行时从 [models.dev](https://models.dev)（MIT，opencode 用的模型目录）
  拉取并缓存到 `~/.pipi/cache/models.json`；Pipi 只保留「收录哪些家 + 端点/协议的人工
  核实」这一张 `CURATION` 表（`crates/pipi-provider/src/catalog/mod.rs`）。上游给的是 AI SDK
  语义的 baseUrl，未经核实不得直接当 Pipi 的 baseUrl 用 —— 例如上游 DeepSeek 只给
  `https://api.deepseek.com`（无版本段），而 rig 的 OpenAI 兼容客户端会往后拼路径。
  **协议默认由系统管理**：上游的模型级标注（`model.provider.npm` —— 很多网关按模型分
  协议，例：opencode zen/go 的 Claude 系只有 Anthropic Messages，其余模型只有 OpenAI
  兼容）与运行期实证（端点回「不支持这个协议」就换另一种再试一次，成功的那套记在
  进程内）一起决定每个模型实际走哪套 wire，用户不需要配置协议；想钉死某家的协议时，
  在设置里把该提供商的「API 协议」从「自动」改成具体协议即可（`ProviderConfig.apiMode`）。
- **hermes**（NousResearch/hermes-agent）：会话统计面板整套语义来自它 ——
  滚动 N 次调用的平均 tok/s（sum(output)/sum(latency)）、缓存命中率
  （cache_read / prompt 总量，prompt 口径见上）、上下文占用用最近一次请求的实际值
  而非累计值，以及「数据不足时省略而不是编造 0」的原则。见 `pipi-agent::stats`。

### 与 codex 的关系

沙箱模式与早期的命令安全启发式移植自
[openai/codex](https://github.com/openai/codex)（Apache-2.0）；命令安全实现
（`permissions/safety.rs`）已随 OS 沙箱落地而删除：

- `SandboxMode`（read-only / workspace-write / danger-full-access）→
  `pipi_protocol::permissions::SandboxMode`，语义一致（kebab-case 序列化兼容）；
  落地实现变成 `pipi-sandbox` helper 的 Landlock/Seatbelt 规则。
- 早期的 `is_dangerous_command`（rm -f 家族 + sudo/env/trap/bash-c 包装器）
  已删除；命令文本不再参与安全判定，由 Landlock/Seatbelt 执行能力集合。
- AGENTS.md 项目文档发现（`core/src/agents_md.rs`：项目根定位 + 根→近
  逐层收集 + 字节预算）→ `pipi-venv::prompt` 的资源发现（`resources.rs`）。
- 环境上下文注入（`environment_context`：cwd/沙箱/平台/日期）→
  `context::environment_context`。
- bash 输出截断时的 spill 文件来自 pi 的 output-capture：完整输出落盘、
  路径附在提示里。
- 现已移植：OS 级沙箱（Linux Landlock + seccomp，macOS Seatbelt），入口是
  `pipi-sandbox` helper；它是唯一的执行边界。
- 旧的命令文本策略（切分 / 白黑名单 / 危险命令 / 重定向 / 交互审批）已删除。
  shell 不是可静态判定的语言，`$()`、`eval`、管道喂 shell 都能绕过这类规则；
  现在由内核按能力集合执行，helper 缺失时非 `danger-full-access` 档位直接拒绝。

## agent.toml 契约（av 标准）

Agent 运行时环境的声明式契约，实现在 [`crates/pipi-venv/src/av`](crates/pipi-venv/src/av)
（lib + CLI，pipi-core 以库形态消费同一份实现）。设计参考 uv：

- **一切皆文件**：环境不靠 shell 仪式（export / source），全部由文件声明；
- **确定性**：cwd 向上找最近的 `agent.toml`（`.git` 定位项目根，不越界继承
  外层 repo）；`agent.local.toml`（同目录本地层）覆盖之；
- **分层合并**：进程环境 → Agent 定义目录 `agent.toml` → 项目
  `agent.toml` → `agent.local.toml`；标量高层覆盖、映射按键合并、
  数组整体替换；
- **spawn 点注入**：会话启动时解析一次，bash 子进程环境由解析结果整体
  重建（`env_clear` + envs）——不靠"模型记得 export"，同会话内一致；
- **fail-closed**：未知键/未知段拒绝、秘密引用取不到即报错、requires
  版本不可判定即失败、路径逃逸包含根即拒绝；
- **秘密永不内联**：`secrets` 只接受 `{ env = "..." }` 透传或
  `{ file = "..." }`（0600）引用；会话记账（JSONL `env` 条目）只记
  键 + 来源层，秘密值永不落盘；
- **保留命名空间**：`AV` / `AV_*`（`AV_AGENT`、`AV_WORKSPACE`、
  `AV_SANDBOX`、`AV_SESSION`……嵌套感知变量）由运行时注入，声明文件
  不得触碰；
- **env 与权限分离**：env 只影响子进程看到什么，不影响它能做什么
  （能做什么由 OS 沙箱的能力集合决定）。

命名提醒：`agent.toml` 这个文件名在生态里被多个互不兼容的清单格式占用；
这里的契约是 **av 私有标准**，与其它同名文件不互通。

```toml
schema = 1                            # 契约版本

[env]
inherit = "all"                       # all（默认）| core | none
ignore = ["AWS_*", "OPENAI_API_KEY"]  # 仅作用于继承的键
set = { RUST_BACKTRACE = "1" }
path-prepend = ["/opt/homebrew/bin"]
[env.secrets]                         # 值只能引用式取得
GITHUB_TOKEN = { file = "~/.pipi/secrets/gh.token" }

[[requires]]                          # 只校验、不安装（fail-closed）
command = "node"
version = ">=20"

[resources]                           # 素材路径：只允许路径，绝不内联正文
instructions = ["harness/AGENTS.md"]  # 指令文件列表；[]=不要
memory = "harness/memory"             # 记忆目录（只有 Agent 层能声明）
max-bytes = 16384                     # 项目层字节预算（缺省 16KiB）
[resources.skills]
sources = [".pi/skills"]              # 技能来源目录；[]=不要
use = ["pdf", "commit-helper"]        # 启用全局 store（~/.av/skills）里已安装的技能
only = ["git-safety", "review-*"]     # 按技能名 glob 白名单
exclude = ["experimental-*"]          # 黑名单（优先于 only）
```

**Agent 层是必需的，且由它编排 Agent 侧素材**：`~/.pipi/agents/<name>/agent.toml`
必须存在，`[resources].instructions`、`[resources].memory` 与
`[resources.skills].sources` 三项都要显式写（`[]` 表示这一项不要）；缺文件、缺段、
缺任一项，或声明的路径 canonicalize 后落在 Agent 目录之外，一律 fail-closed 并给出
补法。路径相对**声明它的契约文件**所在目录解析（`~` 可展开），所以换布局 = 改契约，
不用改代码 —— 未来再迁素材位置时，改默认模板与存量契约即可。

**项目层保持三态**（别人的仓库不该被强制带契约）：`instructions` / `sources`
缺席 = 按约定发现（项目根到 cwd 的 `AGENTS.md` 链、`<workspace>/.pi/skills`），
列表 = 完全替换，`[]` = 禁用。但**项目层不得声明 `memory`**：记忆目录是 Agent
的写入位置，克隆来的仓库不能把它指到仓库里（与「项目层不得声明身份与权限段」
同一取向，声明即硬错误）。

### 技能包管理（av skill）

像 uv 管 Python 依赖那样管技能：**安装 ≠ 启用**，声明与解析分离。

- **全局 store**：`~/.av/skills/<name>/<hash16>/`（`AV_HOME` 可覆盖）。
  内容目录以内容 sha256 命名、一经发布不可变；同名不同版本并存，
  不同项目可以锁不同修订。
- **安装**：`av skill search <关键词>` 在 skills.sh 搜索；`av skill install
  <来源>` 只装进 store；`av skill add <来源>` 一步完成安装 + 在契约里写
  `use` + 生成同层 `agent.lock`。来源支持 `owner/repo[@ref][#子目录]`
  （GitHub 短名，skills.sh 生态约定）、`gitlab:owner/repo`、完整 git URL
  （https/ssh/git@）、本地目录与 GitHub/GitLab 的 tree 网页 URL；
  git 走系统 `git`，浅取到精确 commit（不引入 git 库，也不做归档直链下载）。
- **声明启用**：契约里 `[resources.skills] use = [...]`（三态：缺席 =
  不启用 | 列表 = 启用这些 | `[]` = 显式禁用；与其它数组一致，最高声明层
  整体替换）。解析结果记录在同目录 `agent.lock`：来源、ref、精确 commit、
  内容哈希、来源内路径。
- **会话启动只读、不联网**：逐名解析到 store 内容目录，注入技能索引
  （目录同时进受信任读取根，模型用 `read` 按需加载全文）；缺锁、缺条目、
  缺内容一律 fail-closed 并提示 `av skill sync` —— 不在会话启动时静默联网安装。
- **可复现**：克隆下来的仓库带着 `agent.toml` + `agent.lock`，`av skill
  sync` 按锁重建（git 源取锁定 revision，复现内容哈希必须一致，否则拒绝
  安装）；`av skill verify` 重算哈希查漂移；`av skill update` 重解析 ref 到
  新修订；`av skill remove <名称> [--purge]` 移除声明（`--purge` 才动 store）。
- **供应链约束**：拒绝符号链接与路径逃逸，单技能限额（≤500 文件 /
  ≤5 MiB）；`sync` 先打印将安装的来源清单，非交互环境需要 `--yes`。
- **生态互通**：SKILL.md frontmatter 实现的是 agentskills.io 规范的
  **平铺子集** —— 顶层 `name` / `description`（命名规则一致）外加
  Claude Code 的 `disable-model-invocation` 扩展字段；嵌套 `metadata:`、
  列表等块级字段原样略过，不引入完整 YAML。其它工具按 `.agents/skills` /
  `.claude/skills` 约定装下的技能（如 `npx skills add`）可直接
  `av skill install <目录>` 收编进 store；git 来源内的技能发现也覆盖
  这两个约定目录。

与 pi / codex 的既有约定对齐：项目层文件与 AGENTS.md 同属"随仓库走的
指令"，但**项目层文件不得声明身份与权限段**（`[model]`、`[permissions]`、
`[tools]`、`[mcp.*]` 出现即硬错误）**也不得声明记忆目录**（`[resources].memory`）——
克隆来的仓库不能放宽沙箱、更换模型，也不能改 Agent 的记忆写入位置；
改动只发生在用户自己的 Agent 定义文件里。

应用内的**技能库**（图标栏「技能」）与 Agent 工作台的「技能」页是这套机制的
前端视图，读写与 CLI 共用同一份 av 实现：安装 / 校验 / 移除在技能库，启用 /
禁用 / 同步在 Agent 侧。两个面板都遵守同一条不变式 —— **写入只由用户显式触发**，
会话启动路径依旧只读、不联网（缺锁 / 缺内容 fail-closed 并提示同步）。

CLI：`av check`（静态校验，含声明技能是否已锁且已装）、`av env`（打印最终
环境，秘密脱敏，`--json`）、`av doctor`（requires 实测 + 技能内容哈希深检）、
`av skill search|install|add|sync|list|verify|update|remove`（技能包管理）。

## 开发

依赖：Node.js ≥ 20、Rust stable，Linux 下还需 Tauri 系统依赖：

```bash
# Debian / Ubuntu
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

```bash
npm install

npm run tauri:dev      # 开发模式
npm run tauri:build    # 打包

# 只动核心时（不启动桌面壳）
cargo test -p pipi-agent -p pipi-core -p pipi-venv
cargo check --workspace

# 分层与依赖方向检查（改 Cargo.toml 依赖或新增 crate 必跑）
cargo xtask arch
```

### Linux 桌面源码入口

安装“Pipi 源码版”应用菜单与桌面图标：

```bash
npm run desktop:install
```

桌面图标运行 `npm run tauri:desktop`，以当前本地源码启动 Tauri 开发模式。
该入口关闭 Rust 文件监听、Vite 文件监听和热更新；修改源码后需退出并重新启动。
普通的 `npm run tauri:dev` 仍保留开发时的监听与热更新。

桌面入口使用独立的 `target/pipi-desktop/` 构建目录，并按文件内容检查工作区源码；
源码变化时清理本仓库 Rust crate 的缓存，避免复用过期产物。首次构建需要更多时间和
磁盘空间。运行期间 Vite 开发服务器保持启动，日志位于
`${XDG_CACHE_HOME:-~/.cache}/pipi/desktop-dev.log`。已运行时请先从托盘退出 Pipi，
再点击图标；源码目录移动后重新安装图标即可。

### Agent 基准（benchmark）

`benchmarks/` 提供可重复、客观打分的 Agent 工具基准：

- `mcp`：23 题，确定性本地 stdio fixture（不依赖 npm/网络），覆盖工具发现、调用、
  越权、结构化内容、图片、超时、多服务器、多轮状态、交互问答、停止恢复、
  工具清单变更与进程重连；
- `browser`：7 题，真实桌面 WebView（Linux 图形会话），覆盖导航、填表/下拉、
  iframe、跨源边界、筛选与滚动。

```bash
python3 benchmarks/run_mcp.py          # 无头 Web 宿主
bash benchmarks/run_browser.sh         # 需要 Linux 图形会话
bash benchmarks/run_all.sh             # 两套一起，输出合并分数
```

评分只用客观断言（工具调用、错误次数、文件内容、页面 `dataset`、回答文本），
不调用 LLM 评审。任务 schema、结果格式与加题方式见 `benchmarks/README.md`。

## Web/远程模式

桌面应用的「设置 → 远程访问」支持「随应用启动远程」和「启动远程 / 关闭远程」。
填写已有 Cloudflare Tunnel 的公开域名与凭据文件绝对路径后，应用同时管理本机
Web 服务和 cloudflared 子进程，退出应用时关闭，不注册系统服务。云端路由需指向
`http://127.0.0.1:<本机端口>` 并保留 Access 保护；令牌内容不进入配置或命令参数。
旧部署的凭据路径会自动兼容。界面分别显示本机服务和 Tunnel 的状态，只有本机
服务运行且 Tunnel 就绪才显示远程已连接；这不代替域名路由和 Access 登录验证。
详见 [远程访问说明](docs/remote-access.md)。

Pipi 也可以把 React 前端和宿主运行时以浏览器服务方式启动。服务默认
只监听 127.0.0.1:1421，适合由 Tailscale Serve 转发到 Tailnet 内的手机；
运行时仍然在电脑上执行，手机只负责显示界面和发送操作。

先构建前端，再启动 Web 服务：

    npm run build
    cargo run -p pipi-core --features server --bin pipi-server

另一个终端将本地服务提供给 Tailnet：

    tailscale serve 1421

手机安装并登录 Tailscale 后，打开命令输出的 HTTPS 地址即可。需要认证时，
启动服务时设置 PIPI_AUTH_TOKEN，并首次使用带 token 查询参数打开地址；服务
会写入 HttpOnly cookie，后续 API 与 WebSocket 请求会自动携带认证信息：

    PIPI_AUTH_TOKEN=替换为随机长字符串 cargo run -p pipi-core --features server --bin pipi-server

默认服务只允许本机访问；如果修改 PIPI_SERVER_ADDR 监听局域网或 Tailnet
地址，必须启用 PIPI_AUTH_TOKEN，并同时配置 Tailscale ACL。不要使用 Funnel
将具备文件写入和 bash 能力的 Agent 暴露到公网。

## 路线图

- [x] **M0 — 项目骨架**：Tauri 2.0 跑通，设计文档定稿
- [x] **M1½ — 核心移植**：pi 的 agent loop / 工具 / provider / session 移植为 Rust（现为 `pipi-agent` / `pipi-core` 等 crate），沙箱与工作目录进 `agent.json`
- [x] **M2 — Agent 管理**：UI 全字段编辑 `agent.json` / `harness/AGENTS.md` 双向同步，memory 渐进召回（索引常驻 + 按需读取）
- [x] **M3 — Skills 与 MCP**：Skills 渐进注入、技能库与 Agent 技能页（安装 / 校验 / 启用 / 同步 / 正文预览）；stdio MCP 服务器接入与按 Agent 的管理页（配置 / 测试连接 / 状态与工具清单）
- [x] **M4（部分）— 会话树状分叉**：`fork_session` 已实现并接线 UI；LLM 摘要式 compaction 已实现（turn 边界触发，摘要落盘可回放）。模板市场、多语言未动
- [x] **M5 — 会话进 git**：会话载体从 JSONL 换成 git 分支（一轮一个 commit，`git log` 即对话、压缩＝新建分支、`git bundle` 可分发）；旧会话经显式导入迁到分支（Agent 工作台「文件」页，逐条校验、幂等、原文件保留）。2026-10-13 单轨化：JSONL 载体删除，git 分支成为唯一载体

## 致谢

- [pi](https://github.com/earendil-works/pi) —— 本项目大量设计灵感来自它：一切皆文件、小核心、渐进式上下文、会话即树。如果 Pipi 的方向让你兴奋，请先给它一个 star。
- [openai/codex](https://github.com/openai/codex) —— 命令安全评估与沙箱模式移植自它（Apache-2.0）。

## License

MIT（沙箱实现移植自 Apache-2.0 项目 openai/codex 的设计；用户态命令安全代码已删除）。
