//! 宿主负责产品装配、多会话索引与调度；单会话内核在 pipi-agent。
use crate::background::BackgroundTaskManager;
use crate::events::{
    AgentEventEnvelope, EventEmitter, RuntimeEvent, SessionChangedEnvelope, SessionErrorEnvelope,
    SessionSwitchedEnvelope, StatsEventEnvelope,
};
use crate::settings::{CompactionSettings, load_settings};
use crate::tools::agent::{
    AgentRunResult, AgentRunner, ChildProgressTx, ReadAgentTool, RunAgentTool,
    result_from_messages,
};
use crate::tools::background::{
    BackgroundAgentSessionSink, BackgroundTaskOwner, BackgroundTaskService,
    ManageBackgroundTaskTool, QueryBackgroundTasksTool, SubmitBackgroundTaskTool,
};
use pipi_agent::agent_loop::{AgentEvent, ToolExecutionMode};
use pipi_agent::session::{
    AbortPolicy, AgentSession, CompactionPolicy, CompactionRequest, PreparedRun, RunRequest,
    RunTimeout, SessionEvent, SessionEventKind, SessionHooks, SessionStorage,
};
use pipi_context::compaction::Budget;
use pipi_protocol::session::{SessionLog, SessionRepo, SessionSummary, validate_session_id};
use pipi_protocol::{AbortSignal, Message, Model, StreamOptions};
use pipi_provider::provider_for;
use pipi_session::MemoryLog;
use pipi_prompt::agents::{self, AgentDefinition};
use serde::Serialize;
use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

struct HostSession {
    agent: AgentDefinition,
    engine: AgentSession,
    temporary: bool,
    /// 首条 entry 是 `SubagentRun` 标记 = 一次性子运行的会话。载入时缓存，
    /// 发轮入口据此拒绝续跑（防递归委派；marker 不可变，无需更新）。
    is_subagent_child: bool,
    queue: queue::PromptQueue,
    questions: Vec<pipi_protocol::interaction::QuestionRecord>,
    questions_revision: u64,
    question_changed: Arc<tokio::sync::Notify>,
    active_permission_mode: Option<pipi_protocol::permissions::PermissionMode>,
}

impl HostSession {
    fn new(
        agent: AgentDefinition,
        engine: AgentSession,
        temporary: bool,
        is_subagent_child: bool,
        queue: queue::PromptQueue,
        questions: Vec<pipi_protocol::interaction::QuestionRecord>,
    ) -> Self {
        Self {
            agent,
            engine,
            temporary,
            is_subagent_child,
            queue,
            questions,
            questions_revision: 0,
            question_changed: Arc::new(tokio::sync::Notify::new()),
            active_permission_mode: None,
        }
    }
}

impl RuntimeState {
    /// 普通运行与手动压缩共用的压缩预算（窗口 × Agent 阈值）。
    fn compaction_budget(def: &AgentDefinition, context_window: u64) -> Budget {
        Budget::from_window(context_window, def.compact_threshold_percent())
            .with_target_percent(def.compact_target_percent())
    }

    /// 宿主恒不归档原会话；`archive_original` 的引擎能力保留给内核测试。
    fn compaction_policy(settings: &CompactionSettings) -> CompactionPolicy {
        CompactionPolicy {
            fork_before_compact: settings.fork_before_compact,
            archive_original: false,
        }
    }

    /// 压缩分叉把会话条目从旧键搬到新键的回调。
    fn session_rekey(&self) -> SessionRekey {
        make_rekey(
            self.sessions.clone(),
            self.background.clone(),
            self.browser.clone(),
            self.permission_modes.clone(),
        )
    }

    /// 把已准备的运行挂到队列上并交给宿主运行时；失败只记日志，不影响收尾。
    fn start_prepared_run(
        &self,
        session: &mut HostSession,
        prepared: PreparedRun,
        run_id: usize,
        failure_label: &'static str,
    ) {
        let wake = session.queue.wake.clone();
        session.queue.active_run = Some(run_id);
        let runtime = self.clone();
        self.spawn_run(async move {
            let result = prepared.run().await;
            if let Err(error) = &result {
                eprintln!("pipi: {failure_label}: {error}");
            }
            runtime.finish_queued_run(&wake, run_id, result);
        });
    }

    /// 宿主级后台任务（自动化调度器等）使用注入的运行时；不依赖调用线程的 reactor。
    pub(crate) fn spawn_background<F>(&self, task: F)
    where
        F: Future<Output = ()> + Send + 'static,
    {
        self.spawn_run(task);
    }
}

/// 打开中的会话的键：**Agent 名 + 会话 id**。
///
/// 同一个 Agent 可以同时开多条会话（每条独立运行）；会话 id 会变（压缩分叉出新
/// 会话）—— 那时把条目搬到新键即可，`SessionSwitched` 已经把这个变化告诉前端。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SessionKey {
    pub agent_name: String,
    pub session_id: String,
}

impl SessionKey {
    pub fn new(agent_name: &str, session_id: &str) -> Self {
        Self {
            agent_name: agent_name.to_string(),
            session_id: session_id.to_string(),
        }
    }
}

/// 一轮运行的用途。自动化是**无人值守**：同样的模型与会话内核，但工具面与
/// 通知策略不同（没有交互提问、没有持久的 Agent 创建、没有后台任务与浏览器；
/// `run_agent` 仅前台且可配上限；不发通用完成通知）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RunProfile {
    Interactive,
    Automation { max_subagents: Option<u8> },
}

impl RunProfile {
    pub(crate) fn is_automation(self) -> bool {
        matches!(self, Self::Automation { .. })
    }

    pub(crate) fn max_subagents(self) -> Option<u8> {
        match self {
            Self::Interactive => None,
            Self::Automation { max_subagents } => max_subagents,
        }
    }
}

/// 压缩分叉把会话换成新 id 之后，把 map 里的条目从旧键搬到新键（同一个 Session
/// 对象：运行守卫 / abort / writer 跟着走）。运行任务里调用的回调，所以要 `'static`。
pub type SessionRekey = Arc<dyn Fn(&SessionKey, &str) + Send + Sync>;

/// 共享会话状态。同一个宿主中的 Tauri 与 Web transport 持有同一个实例。
/// Clone 只复制共享句柄，供宿主自身的异步调度使用，不创建第二套会话或服务。
#[derive(Clone)]
pub struct RuntimeState {
    /// 跑 Agent 循环用的 Tokio 运行时句柄，由宿主注入（桌面壳用 Tauri 的运行时，
    /// Web 服务用自己的运行时）。核心不依赖宿主框架，也不能假设「调用线程已在
    /// reactor 里」：桌面壳的 Tauri command 跑在 GTK 主线程上，那里没有运行时
    /// 上下文，直接 `tokio::spawn` 会 panic（there is no reactor running）。
    runtime: tokio::runtime::Handle,
    /// 打开中的会话，按 **(Agent 名, 会话 id)** 索引。同一个 Agent 可以同时开多条
    /// 会话，每条各自一个运行守卫、各自一个 abort 与 writer —— 互不干扰。
    ///
    /// `Arc` 是为了让压缩分叉换会话 id 时能在运行任务里把条目搬到新键（见
    /// `SessionRekey`）。
    sessions: Arc<Mutex<HashMap<SessionKey, HostSession>>>,
    shutting_down: Arc<AtomicBool>,
    background: BackgroundTaskManager,
    /// 自动化运行态与调度器状态（单飞、abort、last_checked）。
    pub(crate) automation: crate::automation::AutomationManager,
    /// 用户终端按 canonical workspace 归属，与会话槽无关：切换会话或压缩换
    /// 会话都不影响它们，只有工作区不再被任何 Agent 使用或宿主退出时才收尾。
    terminals: pipi_terminal::TerminalManager,
    approvals: crate::approvals::ApprovalBroker,
    permission_modes: permission::SessionModes,
    /// MCP 服务器的连接与工具清单（跨轮次存活；连接在后台建立）。
    mcp: crate::mcp::McpManager,
    browser: Arc<std::sync::OnceLock<Arc<dyn crate::tools::browser::BrowserBackend>>>,
    events: crate::events::EventHub,
    #[cfg(feature = "server")]
    push: Arc<crate::notifications::push::PushService>,
    remote: Arc<std::sync::OnceLock<Arc<dyn crate::remote::RemoteAccessControl>>>,
}

mod attachments;
mod background_wake;
mod child;
mod compaction;
mod ephemeral;
mod events;
mod execution;
mod fresh_child;
mod lifecycle;
mod model;
mod permission;
mod questions;
mod queue;
mod shutdown;
mod slots;
mod store;
use child::RuntimeAgentRunner;
pub use child::RuntimeChildRunner;
pub use child::run_agent_once;
use events::{make_rekey, make_session_change_sink, make_session_hooks};
use model::{ResolvedModel, append_declared_env, resolve_model, run_stream_options};
pub use slots::{SessionSnapshot, list_sessions, list_subagent_sessions};
pub(crate) use store::agent_repo;
use store::session_repo;
#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub agent_name: String,
    pub session_id: String,
    /// true = 设置工作台的内存测试会话，不对应任何落盘会话。
    pub temporary: bool,
    pub running: bool,
    /// 该 session 当前仍在运行的托管后台任务数；它们会阻止会话槽被释放。
    pub background_tasks: usize,
    pub run_id: usize,
    pub model: Option<Model>,
    pub is_custom_model: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<pipi_protocol::permissions::PermissionMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_permission_mode: Option<pipi_protocol::permissions::PermissionMode>,
    #[serde(default, skip_serializing_if = "is_zero_revision")]
    pub permission_revision: u64,
    /// 载入时补写过中断终态（强退/崩溃恢复）：前端据此提供「继续」入口。
    pub resume_available: bool,
}

fn is_zero_revision(value: &u64) -> bool {
    *value == 0
}
