//! 会话所有权与同步控制；异步读取只捕获消息，不延长账本寿命。
use super::*;

static NEXT_RUN_ID: AtomicUsize = AtomicUsize::new(1);

pub(super) type SharedLog = Arc<Mutex<Box<dyn SessionLog>>>;

pub(super) struct RunState {
    value: AtomicUsize,
    run_id: AtomicUsize,
}

impl RunState {
    fn new() -> Self {
        Self {
            value: AtomicUsize::new(0),
            run_id: AtomicUsize::new(NEXT_RUN_ID.load(Ordering::Acquire).saturating_sub(1)),
        }
    }

    fn begin(&self) -> Result<usize, String> {
        let mut current = self.value.load(Ordering::Acquire);
        loop {
            if current & 1 != 0 {
                return Err(
                    "Session is running, please wait for completion or stop it first".into(),
                );
            }
            let next = (((current >> 1).wrapping_add(1)) << 1) | 1;
            match self
                .value
                .compare_exchange(current, next, Ordering::AcqRel, Ordering::Acquire)
            {
                Ok(_) => {
                    self.run_id.store(
                        NEXT_RUN_ID.fetch_add(1, Ordering::AcqRel),
                        Ordering::Release,
                    );
                    return Ok(next);
                }
                Err(actual) => current = actual,
            }
        }
    }

    pub(super) fn finish(&self, token: usize) {
        let _ = self
            .value
            .compare_exchange(token, token & !1, Ordering::AcqRel, Ordering::Acquire);
    }

    pub(super) fn is_running(&self) -> bool {
        self.value.load(Ordering::Acquire) & 1 != 0
    }

    pub(super) fn run_id(&self) -> usize {
        self.run_id.load(Ordering::Acquire)
    }
}

pub(super) struct RunningGuard {
    state: Arc<RunState>,
    token: usize,
}

impl RunningGuard {
    pub(super) fn new(state: Arc<RunState>) -> Result<Self, String> {
        let token = state.begin()?;
        Ok(Self { state, token })
    }

    pub(super) fn run_id(&self) -> usize {
        self.state.run_id()
    }
}

impl Drop for RunningGuard {
    fn drop(&mut self) {
        self.state.finish(self.token);
    }
}

#[derive(Clone)]
pub(super) struct SessionHandle {
    pub(super) messages: Arc<Mutex<Vec<Message>>>,
    pub(super) writer: SharedLog,
    pub(super) repo: Option<Arc<dyn SessionRepo>>,
    pub(super) stats: Arc<Mutex<SessionStatsTracker>>,
    pub(super) abort: AbortSignal,
    pub(super) running: Arc<RunState>,
    pub(super) model: Arc<Mutex<Option<Model>>>,
    pub(super) steering: MessageQueue,
    pub(super) control: Arc<Mutex<()>>,
    /// 载入时补写过中断终态：宿主可提供「继续」入口；运行预约即清除。
    pub(super) resume_available: Arc<AtomicBool>,
}

impl SessionHandle {
    pub(super) fn session_id(&self) -> Result<String, String> {
        self.writer
            .lock()
            .map(|w| w.session_id().into())
            .map_err(|e| e.to_string())
    }
}

/// 模型身份是否一致（忽略思考档位）：只调 reasoning effort 不算换模型。
/// 克隆后清掉档位做整值比较，`Model` 未来新增字段会自动纳入身份判定。
fn same_model_identity(previous: &Model, next: &Model) -> bool {
    let mut previous = previous.clone();
    let mut next = next.clone();
    previous.reasoning_effort = None;
    next.reasoning_effort = None;
    previous == next
}

/// 单会话所有者不可 Clone；外部快照不会持有 writer。
pub struct AgentSession {
    state: SessionHandle,
}

impl AgentSession {
    pub fn create(
        storage: SessionStorage,
        default_model: Option<Model>,
        selected_model: Option<Model>,
        abort: AbortSignal,
    ) -> Result<Self, String> {
        let mut log = storage.log;
        if let Some(model) = &selected_model
            && Some(model) != default_model.as_ref()
        {
            log.append_model_change(model).map_err(|e| e.to_string())?;
        }
        // 提交点（会话创建）：空会话也要在列表里可见
        log.commit_point()
            .map_err(|error| format!("Cannot commit new session: {error}"))?;
        let context_max = selected_model
            .as_ref()
            .or(default_model.as_ref())
            .map(|m| m.context_window)
            .filter(|w| *w > 0);
        Ok(Self::from_parts(
            SessionStorage {
                log,
                repo: storage.repo,
            },
            Vec::new(),
            SessionStatsTracker::new(context_max),
            selected_model,
            abort,
            false,
        ))
    }

    pub fn restore(
        storage: SessionStorage,
        entries: Vec<SessionEntry>,
        default_model: Option<Model>,
        abort: AbortSignal,
    ) -> Result<Self, String> {
        let active = active_path(&entries);
        let mut messages = rebuild_messages(&active);
        let model = active.iter().rev().find_map(|entry| match &entry.kind {
            EntryKind::ModelChange { provider } => Some(provider.clone()),
            _ => None,
        });
        let context_max = model
            .as_ref()
            .or(default_model.as_ref())
            .map(|m| m.context_window)
            .filter(|w| *w > 0);
        let mut log = storage.log;
        let recovered = log.has_recovery();
        let partial = log.recovered_partial();
        match ledger::settle_unanswered_tail(&mut *log, &messages) {
            Ok(appended) => {
                if !appended.is_empty() && !recovered {
                    // 提交点（尾部修复）：超时 / 中止收尾可能把半配对的批次写进
                    // 载体（提交边界只保证整轮，不保证配对完整），载入时补上
                    // 合成的失败结果并提交 —— 之后每次打开读到的都是合法记录。
                    if let Err(error) = log.commit_point() {
                        eprintln!("pipi: 会话尾部修复未能提交: {error}");
                    }
                }
                messages.extend(appended);
            }
            Err(error) if recovered => {
                return Err(format!("Cannot recover interrupted session: {error}"));
            }
            Err(error) => eprintln!("pipi: 会话尾部修复失败（继续载入）: {error}"),
        }
        const INTERRUPTED: &str =
            "Previous run was interrupted by an unexpected shutdown; tool outcomes may be unknown.";
        // A complete response may have reached disk just before commit failed. It is
        // already a terminal record and must not be labelled as interrupted.
        let already_terminal = partial.is_none()
            && matches!(
                messages.last(),
                Some(Message::Assistant {
                    stop_reason: StopReason::Stop
                        | StopReason::Length
                        | StopReason::Error
                        | StopReason::Aborted,
                    ..
                })
            );
        if recovered && !already_terminal {
            let terminal = match partial {
                Some(partial) => crate::agent_loop::interrupted_message(
                    partial,
                    INTERRUPTED.into(),
                    StopReason::Aborted,
                ),
                None => Message::assistant_error(
                    INTERRUPTED,
                    model.as_ref().map_or("", |m| m.display_name()),
                    StopReason::Aborted,
                ),
            };
            log.append_message(&terminal)
                .map_err(|e| format!("Cannot record interrupted session: {e}"))?;
            messages.push(terminal);
        }
        let interrupted = recovered && !already_terminal;
        let mut stats = SessionStatsTracker::new(context_max);
        // 替换式压缩只改变上下文投影；累计账本仍包含被摘要替换的请求。
        for entry in active {
            match &entry.kind {
                EntryKind::Message { message } => stats.record(message),
                EntryKind::Compaction {
                    usage: Some(usage), ..
                }
                | EntryKind::ContextEdit {
                    usage: Some(usage), ..
                } => stats.record_ledger(usage),
                _ => {}
            }
        }
        Ok(Self::from_parts(
            SessionStorage {
                log,
                repo: storage.repo,
            },
            messages,
            stats,
            model,
            abort,
            interrupted,
        ))
    }

    fn from_parts(
        storage: SessionStorage,
        messages: Vec<Message>,
        stats: SessionStatsTracker,
        model: Option<Model>,
        abort: AbortSignal,
        resume_available: bool,
    ) -> Self {
        Self {
            state: SessionHandle {
                messages: Arc::new(Mutex::new(messages)),
                writer: Arc::new(Mutex::new(storage.log)),
                repo: storage.repo,
                stats: Arc::new(Mutex::new(stats)),
                abort,
                running: Arc::new(RunState::new()),
                model: Arc::new(Mutex::new(model)),
                steering: MessageQueue::new(),
                control: Arc::new(Mutex::new(())),
                resume_available: Arc::new(AtomicBool::new(resume_available)),
            },
        }
    }

    pub fn snapshot(&self) -> Result<SessionSnapshot, String> {
        let _control = self.state.control.lock().map_err(|e| e.to_string())?;
        let (session_id, temporary) = {
            let writer = self.state.writer.lock().map_err(|e| e.to_string())?;
            (writer.session_id().to_string(), writer.is_temporary())
        };
        Ok(SessionSnapshot {
            session_id,
            temporary,
            running: self.state.running.is_running(),
            run_id: self.state.running.run_id(),
            selected_model: self.state.model.lock().map_err(|e| e.to_string())?.clone(),
            resume_available: self.state.resume_available.load(Ordering::SeqCst),
        })
    }

    pub fn messages(&self) -> impl std::future::Future<Output = Vec<Message>> + Send + 'static {
        let messages = self.state.messages.clone();
        async move { messages.lock().expect("session history poisoned").clone() }
    }

    pub fn message_history(&self) -> Result<Vec<Message>, String> {
        self.state
            .messages
            .lock()
            .map(|msgs| msgs.clone())
            .map_err(|e| e.to_string())
    }

    pub fn stats(&self) -> Result<SessionStats, String> {
        self.state
            .stats
            .lock()
            .map(|s| s.snapshot())
            .map_err(|e| e.to_string())
    }

    pub fn abort_signal(&self) -> AbortSignal {
        self.state.abort.clone()
    }

    /// Journal an interaction before publishing it. Idle events also have a
    /// commit point, while events within a run use that run's normal commit.
    fn journal_event(
        &self,
        label: &str,
        append: impl FnOnce(&mut dyn SessionLog) -> std::io::Result<String>,
    ) -> Result<(), String> {
        let _control = self.state.control.lock().map_err(|e| e.to_string())?;
        let mut writer = self.state.writer.lock().map_err(|e| e.to_string())?;
        append(&mut **writer).map_err(|e| format!("Cannot save {label}: {e}"))?;
        if !self.state.running.is_running()
            && let Err(error) = writer.commit_point()
        {
            // The event is already in the recovery journal. Returning failure
            // would encourage the caller to repeat an operation that succeeded.
            eprintln!("pipi: cannot commit {label} event; recovery journal retained: {error}");
        }
        Ok(())
    }

    pub fn record_question(
        &self,
        event: &pipi_protocol::interaction::QuestionEvent,
    ) -> Result<(), String> {
        self.journal_event("question", |writer| writer.append_question(event))
    }

    /// Record the authorization decision before allowing a waiting tool to run.
    pub fn record_approval(
        &self,
        audit: &pipi_protocol::permissions::ApprovalAudit,
    ) -> Result<(), String> {
        self.journal_event("approval", |writer| writer.append_approval(audit))
    }

    pub fn record_env(&self, declarations: Vec<EnvDeclared>) -> Result<(), String> {
        let mut writer = self.state.writer.lock().map_err(|e| e.to_string())?;
        if writer.has_recovery() {
            writer
                .commit_point()
                .map_err(|e| format!("Cannot commit interrupted session: {e}"))?;
        }
        writer.append_env(declarations).map_err(|e| e.to_string())?;
        // 提交点（env 记账）：与创建同属轮外提交，让首轮之前的状态可见
        writer
            .commit_point()
            .map_err(|error| format!("Cannot commit environment ledger: {error}"))?;
        Ok(())
    }

    pub fn set_model(&self, model: Option<Model>, effective: Option<Model>) -> Result<(), String> {
        let _control = self.state.control.lock().map_err(|e| e.to_string())?;
        if self.state.running.is_running() {
            return Err(
                "Session is running, please wait for completion or stop it before switching models"
                    .into(),
            );
        }
        let mut selected = self.state.model.lock().map_err(|e| e.to_string())?;
        if *selected != model {
            if let Some(target) = &effective {
                let mut writer = self.state.writer.lock().map_err(|e| e.to_string())?;
                writer
                    .append_model_change(target)
                    .map_err(|e| e.to_string())?;
                // 提交点（手动切模型）：模型身份变化当场入史；只调思考档位是
                // 记账性变更，留在缓冲随下一轮一起提交（压缩分叉、归档/删除
                // 脱离与宿主退出前都会兜底提交）—— 否则拖一次档位滑杆就会
                // 多出一串一模一样的「model_change: …」提交。没有既有选择
                // （会话一直用 Agent 默认模型）时按真实切换处理。
                let effort_only =
                    matches!(&*selected, Some(previous) if same_model_identity(previous, target));
                if !effort_only {
                    writer
                        .commit_point()
                        .map_err(|error| format!("Cannot commit model change: {error}"))?;
                }
                drop(writer);
                if let Ok(mut tracker) = self.state.stats.lock() {
                    tracker.set_context_max(
                        (target.context_window > 0).then_some(target.context_window),
                    );
                }
            }
            *selected = model;
        }
        Ok(())
    }

    pub fn stop(&self) -> Result<(), String> {
        let _control = self.state.control.lock().map_err(|e| e.to_string())?;
        self.state.abort.abort();
        Ok(())
    }

    /// 宿主退出时重试空闲账本的提交；运行中的账本只能由本轮收尾提交。
    pub fn commit_idle(&self) -> Result<(), String> {
        let _control = self.state.control.lock().map_err(|e| e.to_string())?;
        if self.state.running.is_running() {
            return Err("Session is still running; wait for completion before saving".into());
        }
        commit::commit_shared(&self.state.writer)
    }

    pub fn steer_content(&self, content: pipi_protocol::UserContent) -> Result<(), String> {
        if content.is_empty() {
            return Err("Message cannot be empty".into());
        }
        let _control = self.state.control.lock().map_err(|e| e.to_string())?;
        if !self.state.running.is_running() {
            return Err("Session is not running, please send message directly".into());
        }
        self.state.steering.push(Message::User {
            content,
            timestamp: pipi_protocol::now_millis(),
        });
        Ok(())
    }

    pub fn reserve_run(&self, policy: AbortPolicy) -> Result<RunReservation, String> {
        let _control = self.state.control.lock().map_err(|e| e.to_string())?;
        let guard = RunningGuard::new(self.state.running.clone())?;
        // 任何一轮开始预约（resume / 新 prompt / 手动压缩）都视为对中断状态的
        // 处置：「继续」入口到此为止。
        self.state.resume_available.store(false, Ordering::SeqCst);
        if matches!(policy, AbortPolicy::Reset) {
            self.state.abort.reset();
        }
        Ok(RunReservation {
            session: self.state.clone(),
            guard,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity_model(id: &str, base_url: &str) -> Model {
        Model {
            id: id.into(),
            name: "Mock".into(),
            api: pipi_protocol::Api::OpenAICompletions,
            base_url: base_url.into(),
            max_tokens: 8192,
            context_window: 128_000,
            reasoning_effort: None,
        }
    }

    #[test]
    fn effort_is_not_part_of_model_identity() {
        let base = identity_model("mock", "https://example.test/v1");
        let mut effort = base.clone();
        effort.reasoning_effort = Some(pipi_protocol::ReasoningEffort::High);
        assert!(same_model_identity(&base, &effort));
        assert!(same_model_identity(&effort, &base));
        assert!(same_model_identity(&effort, &effort));
    }

    #[test]
    fn identity_covers_every_field_except_effort() {
        let base = identity_model("mock", "https://example.test/v1");
        let mut renamed = base.clone();
        renamed.name = "Renamed".into();
        let mut moved = base.clone();
        moved.base_url = "https://other.test/v1".into();
        let mut reprotocoled = base.clone();
        reprotocoled.api = pipi_protocol::Api::AnthropicMessages;
        let mut resized = base.clone();
        resized.context_window = 200_000;
        let other = identity_model("other", "https://example.test/v1");
        for variant in [renamed, moved, reprotocoled, resized, other] {
            assert!(
                !same_model_identity(&base, &variant),
                "{variant:?} 是真实的模型切换"
            );
        }
    }

    #[test]
    fn stale_generation_cannot_clear_new_run() {
        let state = Arc::new(RunState::new());
        let old = RunningGuard::new(state.clone()).unwrap();
        assert!(RunningGuard::new(state.clone()).is_err());
        state.finish(old.token);
        let new = RunningGuard::new(state.clone()).unwrap();
        drop(old);
        assert!(state.is_running());
        drop(new);
        assert!(!state.is_running());
    }

    #[tokio::test]
    async fn cancellation_and_panic_release_guard() {
        let state = Arc::new(RunState::new());
        let guard = RunningGuard::new(state.clone()).unwrap();
        let (started, ready) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(async move {
            let _guard = guard;
            let _ = started.send(());
            std::future::pending::<()>().await;
        });
        ready.await.unwrap();
        task.abort();
        assert!(task.await.is_err());
        assert!(!state.is_running());
        let guard = RunningGuard::new(state.clone()).unwrap();
        assert!(
            tokio::spawn(async move {
                let _guard = guard;
                panic!("test panic")
            })
            .await
            .is_err()
        );
        assert!(!state.is_running());
    }
}
