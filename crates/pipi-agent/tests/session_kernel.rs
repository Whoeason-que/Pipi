//! 只用公开 API 与内存端口验证单会话生命周期，不装配 core 或具体能力。
use async_trait::async_trait;
use pipi_agent::agent_loop::ToolExecutionMode;
use pipi_agent::session::*;
use pipi_context::retry::RetryPolicy;
use pipi_protocol::provider::{EventStream, Provider};
use pipi_protocol::session::*;
use pipi_protocol::tools::{AgentTool, ToolContext, ToolOutput, ToolRegistry};
use pipi_protocol::*;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Ledger {
    entries: Mutex<Vec<SessionEntry>>,
    fail: AtomicBool,
    fail_commit: AtomicBool,
    closed: AtomicBool,
    /// 提交点被调用的次数（git 载体下这就是「一轮一个 commit」的落地次数）。
    commits: AtomicUsize,
}

struct MemoryLog {
    data: Arc<Ledger>,
    ids: Vec<String>,
    tip: Option<String>,
    id: String,
    temporary: bool,
    fail_compaction: bool,
    last_append: Option<(Option<String>, Vec<String>, usize)>,
    trace: Option<Arc<Mutex<Vec<String>>>>,
    /// 强退恢复模拟：journal 里留有未提交条目 + 流式快照。
    recovery: bool,
    partial: Option<Message>,
}

impl MemoryLog {
    fn new(data: Arc<Ledger>) -> Self {
        let entries = data.entries.lock().unwrap().clone();
        let ids = replay(&active_path(&entries)).1;
        let tip = entries.last().map(|e| e.id.clone());
        data.closed.store(false, Ordering::SeqCst);
        Self {
            data,
            ids,
            tip,
            id: "memory-session".into(),
            temporary: true,
            fail_compaction: false,
            last_append: None,
            trace: None,
            recovery: false,
            partial: None,
        }
    }
    fn append(&mut self, kind: EntryKind) -> std::io::Result<String> {
        if self.data.fail.load(Ordering::SeqCst) {
            return Err(std::io::Error::other("injected write failure"));
        }
        let mut entries = self.data.entries.lock().unwrap();
        let id = format!("entry-{}", entries.len());
        let entry = SessionEntry {
            id: id.clone(),
            parent_id: self.tip.clone(),
            seq: entries.len() as u64,
            timestamp: 0,
            kind,
        };
        entries.push(entry);
        self.tip = Some(id.clone());
        self.ids = replay(&active_path(&entries)).1;
        Ok(id)
    }
}

impl Drop for MemoryLog {
    fn drop(&mut self) {
        self.data.closed.store(true, Ordering::SeqCst);
        if let Some(trace) = &self.trace {
            trace.lock().unwrap().push(format!("close:{}", self.id));
        }
    }
}

impl SessionLog for MemoryLog {
    fn session_id(&self) -> &str {
        &self.id
    }
    fn is_temporary(&self) -> bool {
        self.temporary
    }
    fn tip_id(&self) -> Option<&str> {
        self.tip.as_deref()
    }
    fn message_ids(&self) -> &[String] {
        &self.ids
    }
    fn append_message(&mut self, message: &Message) -> std::io::Result<String> {
        self.append(EntryKind::Message {
            message: message.clone(),
        })
    }
    fn append_custom(&mut self, custom_type: &str) -> std::io::Result<String> {
        self.append(EntryKind::Custom {
            custom_type: custom_type.into(),
        })
    }
    fn append_subagent_run(
        &mut self,
        parent_agent: &str,
        parent_session: &str,
    ) -> std::io::Result<String> {
        self.append(EntryKind::SubagentRun {
            parent_agent: parent_agent.into(),
            parent_session: parent_session.into(),
        })
    }
    fn append_background_result(
        &mut self,
        result: &pipi_protocol::BackgroundTaskResult,
    ) -> std::io::Result<String> {
        self.append(EntryKind::BackgroundResult {
            result: result.clone(),
        })
    }
    fn append_model_change(&mut self, model: &Model) -> std::io::Result<String> {
        self.append(EntryKind::ModelChange {
            provider: model.clone(),
        })
    }
    fn append_env(&mut self, declared: Vec<EnvDeclared>) -> std::io::Result<Option<String>> {
        self.append(EntryKind::Env { declared }).map(Some)
    }
    fn append_compaction(&mut self, r: &CompactionRecord<'_>) -> std::io::Result<String> {
        if self.fail_compaction {
            return Err(std::io::Error::other("injected compaction failure"));
        }
        let entries = self.data.entries.lock().unwrap();
        self.last_append = Some((self.tip.clone(), self.ids.clone(), entries.len()));
        drop(entries);
        self.append(EntryKind::Compaction {
            summary: r.summary.into(),
            keep_from_entry: r.keep_from_entry.into(),
            source_tip: r.source_tip.into(),
            strategy: r.strategy.into(),
            usage: r.usage,
        })
    }
    fn append_context_edit(&mut self, r: &ContextEditRecord<'_>) -> std::io::Result<String> {
        let entries = self.data.entries.lock().unwrap();
        self.last_append = Some((self.tip.clone(), self.ids.clone(), entries.len()));
        drop(entries);
        self.append(r.to_entry_kind())
    }
    fn commit_point(&mut self) -> std::io::Result<()> {
        if self.data.fail_commit.load(Ordering::SeqCst) {
            return Err(std::io::Error::other("injected commit failure"));
        }
        self.data.commits.fetch_add(1, Ordering::SeqCst);
        self.last_append = None;
        Ok(())
    }

    fn has_recovery(&self) -> bool {
        self.recovery
    }
    fn recovered_partial(&self) -> Option<Message> {
        self.partial.clone()
    }
    fn checkpoint_partial(&mut self, message: &Message) -> std::io::Result<()> {
        self.partial = Some(message.clone());
        Ok(())
    }
    fn clear_partial(&mut self) -> std::io::Result<()> {
        self.partial = None;
        Ok(())
    }

    fn rollback_last_entry(&mut self) -> std::io::Result<bool> {
        let Some((tip, ids, len)) = self.last_append.take() else {
            return Ok(false);
        };
        self.data.entries.lock().unwrap().truncate(len);
        self.tip = tip;
        self.ids = ids;
        Ok(true)
    }
}

struct ScriptedProvider {
    hang: bool,
    panic: bool,
}
#[async_trait]
impl Provider for ScriptedProvider {
    async fn stream(
        &self,
        _: &Model,
        _: &Context,
        _: &StreamOptions,
        abort: AbortSignal,
    ) -> EventStream {
        assert!(!self.panic, "injected provider panic");
        let (tx, rx) = tokio::sync::mpsc::channel(8);
        let hang = self.hang;
        tokio::spawn(async move {
            if hang {
                abort.wait_aborted().await;
                return;
            }
            let message = Message::assistant_text("answer", "mock");
            tx.send(StreamEvent::Done {
                reason: StopReason::Stop,
                usage: Usage::default(),
                message: Box::new(message),
            })
            .await
            .unwrap();
        });
        rx
    }
}

fn model() -> Model {
    Model {
        id: "mock".into(),
        name: "Mock".into(),
        api: Api::OpenAICompletions,
        base_url: String::new(),
        max_tokens: 32,
        context_window: 0,
        reasoning_effort: None,
    }
}
fn storage(data: Arc<Ledger>) -> SessionStorage {
    SessionStorage {
        log: Box::new(MemoryLog::new(data)),
        repo: None,
    }
}
fn session(data: Arc<Ledger>) -> AgentSession {
    AgentSession::create(storage(data), Some(model()), None, AbortSignal::new()).unwrap()
}
fn request(hang: bool, panic: bool) -> RunRequest {
    RunRequest {
        prompt: "question".into(),
        user_content: None,
        system_prompt: String::new(),
        model: model(),
        provider: Arc::new(ScriptedProvider { hang, panic }),
        tools: Arc::new(ToolRegistry::new(Vec::new())),
        tool_context: ToolContext {
            workspace: std::env::temp_dir(),
            memory_dir: None,
            notebook_path: None,
            read_roots: Vec::new(),
            permissions: Arc::new(Default::default()),
            sandbox: pipi_protocol::permissions::SandboxMode::DangerFullAccess,
            sandbox_policy_override: None,
            resolved_env: Arc::new(BTreeMap::new()),
            abort: AbortSignal::new(),
        },
        options: StreamOptions::default(),
        retry: RetryPolicy::NONE,
        tool_gate: None,
        tool_execution: ToolExecutionMode::Parallel,
        budget: None,
        compaction: None,
        timeout: None,
    }
}

struct InterruptedProvider {
    seen: Mutex<Vec<Context>>,
    abort_first: bool,
}

struct StallingPartialProvider;

#[async_trait]
impl Provider for StallingPartialProvider {
    async fn stream(
        &self,
        _: &Model,
        _: &Context,
        _: &StreamOptions,
        _: AbortSignal,
    ) -> EventStream {
        let (tx, rx) = tokio::sync::mpsc::channel(8);
        tokio::spawn(async move {
            for event in [
                StreamEvent::Start,
                StreamEvent::TextDelta {
                    delta: "超时前的正文".into(),
                },
                StreamEvent::ToolCallStart {
                    id: "unfinished".into(),
                    name: "write".into(),
                },
            ] {
                if tx.send(event).await.is_err() {
                    return;
                }
            }
            tx.closed().await;
        });
        rx
    }
}

#[tokio::test]
async fn whole_run_timeout_preserves_the_current_partial_message() {
    let data = Arc::new(Ledger::default());
    let session = session(data.clone());
    let initial_commits = data.commits.load(Ordering::SeqCst);
    let mut req = request(false, false);
    req.provider = Arc::new(StallingPartialProvider);
    req.timeout = Some(RunTimeout {
        duration: std::time::Duration::from_millis(50),
        message: "子任务运行超时".into(),
    });
    let outcome = session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .prepare(req, SessionHooks::default())
        .unwrap()
        .run()
        .await
        .unwrap();
    let expected = session.messages().await;
    assert_eq!(expected.len(), 2);
    assert!(
        session.abort_signal().is_aborted(),
        "整轮超时必须取消仍在后台运行的任务"
    );
    let final_message = expected.last().unwrap();
    assert!(
        matches!(final_message, Message::Assistant { content, stop_reason: StopReason::Error, error_message, .. }
        if content == &vec![ContentBlock::Text { text: "超时前的正文".into() }]
        && error_message.as_deref() == Some("子任务运行超时"))
    );
    assert_eq!(outcome.messages.last(), Some(final_message));
    assert_eq!(data.commits.load(Ordering::SeqCst), initial_commits + 1);
    drop(session);
    let entries = data.entries.lock().unwrap().clone();
    let restored =
        AgentSession::restore(storage(data), entries, Some(model()), AbortSignal::new()).unwrap();
    assert_eq!(restored.messages().await, expected);
}

#[async_trait]
impl Provider for InterruptedProvider {
    async fn stream(
        &self,
        _: &Model,
        context: &Context,
        _: &StreamOptions,
        abort: AbortSignal,
    ) -> EventStream {
        let first = {
            let mut seen = self.seen.lock().unwrap();
            seen.push(context.clone());
            seen.len() == 1
        };
        let (tx, rx) = tokio::sync::mpsc::channel(8);
        if first {
            for event in [
                StreamEvent::Start,
                StreamEvent::ThinkingDelta {
                    delta: "保留思考".into(),
                },
                StreamEvent::TextDelta {
                    delta: "保留正文".into(),
                },
                StreamEvent::ToolCallStart {
                    id: "unfinished".into(),
                    name: "write".into(),
                },
                StreamEvent::ToolCallDelta { delta: "{".into() },
                StreamEvent::Error {
                    kind: pipi_protocol::AssistantErrorKind::Generic,
                    message: "流提前结束".into(),
                    retry: None,
                    protocol_mismatch: false,
                },
            ] {
                tx.send(event).await.unwrap();
            }
            if self.abort_first {
                abort.abort();
            }
        } else {
            tx.send(StreamEvent::Done {
                reason: StopReason::Stop,
                usage: Usage::default(),
                message: Box::new(Message::assistant_text("恢复后的回复", "mock")),
            })
            .await
            .unwrap();
        }
        rx
    }
}

#[tokio::test]
async fn interrupted_content_survives_restore_without_replaying_incomplete_turns() {
    for abort_first in [false, true] {
        let data = Arc::new(Ledger::default());
        let session = session(data.clone());
        let initial_commits = data.commits.load(Ordering::SeqCst);
        let provider = Arc::new(InterruptedProvider {
            seen: Mutex::new(Vec::new()),
            abort_first,
        });
        let mut req = request(false, false);
        req.provider = provider.clone();
        session
            .reserve_run(AbortPolicy::Reset)
            .unwrap()
            .prepare(req, SessionHooks::default())
            .unwrap()
            .run()
            .await
            .unwrap();
        let expected = session.messages().await;
        let Message::Assistant {
            content,
            stop_reason,
            ..
        } = expected.last().unwrap()
        else {
            panic!("expected interrupted assistant");
        };
        assert_eq!(
            *stop_reason,
            if abort_first {
                StopReason::Aborted
            } else {
                StopReason::Error
            }
        );
        assert_eq!(
            content,
            &vec![
                ContentBlock::Thinking {
                    thinking: "保留思考".into(),
                    thinking_signature: None
                },
                ContentBlock::Text {
                    text: "保留正文".into()
                },
            ]
        );
        assert_eq!(data.commits.load(Ordering::SeqCst), initial_commits + 1);
        drop(session);
        let entries = data.entries.lock().unwrap().clone();
        let restored =
            AgentSession::restore(storage(data), entries, Some(model()), AbortSignal::new())
                .unwrap();
        assert_eq!(restored.messages().await, expected);
        let mut req = request(false, false);
        req.provider = provider.clone();
        restored
            .reserve_run(AbortPolicy::Reset)
            .unwrap()
            .prepare(req, SessionHooks::default())
            .unwrap()
            .run()
            .await
            .unwrap();
        let seen = provider.seen.lock().unwrap();
        assert_eq!(seen.len(), 2);
        assert!(
            seen[1]
                .messages
                .iter()
                .all(|message| matches!(message, Message::User { .. })),
            "失败的部分输出/工具调用只供查看，不得污染下一次模型请求"
        );
    }
}

#[tokio::test]
async fn input_is_durable_before_poll_and_history_replays_once() {
    let data = Arc::new(Ledger::default());
    let session = session(data.clone());
    let events = Arc::new(Mutex::new(Vec::new()));
    let captured = events.clone();
    let prepared = session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .prepare(
            request(false, false),
            SessionHooks {
                emit: Arc::new(move |e| captured.lock().unwrap().push(e)),
                rekey: None,
            },
        )
        .unwrap();
    assert_eq!(data.entries.lock().unwrap().len(), 1);
    assert!(session.reserve_run(AbortPolicy::Reset).is_err());
    let outcome = prepared.run().await.unwrap();
    assert_eq!(outcome.messages.len(), 1);
    assert!(!session.snapshot().unwrap().running);
    let expected = session.messages().await;
    assert_eq!(expected.len(), 2);
    assert!(matches!(
        events.lock().unwrap().last().unwrap().kind,
        SessionEventKind::Agent(pipi_agent::agent_loop::AgentEvent::AgentEnd { .. })
    ));
    drop(session);
    assert!(data.closed.load(Ordering::SeqCst));
    let entries = data.entries.lock().unwrap().clone();
    let restored =
        AgentSession::restore(storage(data), entries, Some(model()), AbortSignal::new()).unwrap();
    assert_eq!(restored.messages().await, expected);
}

#[test]
fn failed_prepare_and_unpolled_drop_release_the_slot() {
    let data = Arc::new(Ledger::default());
    let session = session(data.clone());
    data.fail.store(true, Ordering::SeqCst);
    assert!(
        session
            .reserve_run(AbortPolicy::Reset)
            .unwrap()
            .prepare(request(false, false), SessionHooks::default())
            .is_err()
    );
    assert!(!session.snapshot().unwrap().running);
    data.fail.store(false, Ordering::SeqCst);
    let prepared = session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .prepare(request(false, false), SessionHooks::default())
        .unwrap();
    drop(prepared);
    assert!(!session.snapshot().unwrap().running);
}

#[tokio::test]
async fn multimodal_input_is_recorded_and_replayed() {
    let data = Arc::new(Ledger::default());
    let session = session(data.clone());
    let expected = UserContent::Parts(vec![
        UserContentBlock::Text {
            text: "describe".into(),
        },
        UserContentBlock::Image {
            data: "aGVsbG8=".into(),
            mime_type: "image/png".into(),
        },
    ]);
    let mut req = request(false, false);
    req.user_content = Some(expected.clone());
    session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .prepare(req, SessionHooks::default())
        .unwrap()
        .run()
        .await
        .unwrap();
    assert!(
        matches!(&session.messages().await[0], Message::User { content, .. } if content == &expected)
    );
    drop(session);
    let entries = data.entries.lock().unwrap().clone();
    let restored =
        AgentSession::restore(storage(data), entries, Some(model()), AbortSignal::new()).unwrap();
    assert!(
        matches!(&restored.messages().await[0], Message::User { content, .. } if content == &expected)
    );
}

#[tokio::test]
async fn timeout_is_persisted_and_preserved_abort_is_not_reset() {
    let data = Arc::new(Ledger::default());
    let session = session(data.clone());
    let mut req = request(true, false);
    req.timeout = Some(RunTimeout {
        duration: std::time::Duration::from_millis(5),
        message: "test timeout".into(),
    });
    let outcome = session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .prepare(req, SessionHooks::default())
        .unwrap()
        .run()
        .await
        .unwrap();
    assert!(matches!(
        outcome.messages.last(),
        Some(Message::Assistant {
            stop_reason: StopReason::Error,
            ..
        })
    ));
    assert_eq!(session.messages().await.len(), 2);
    session.stop().unwrap();
    let reservation = session.reserve_run(AbortPolicy::Preserve).unwrap();
    assert!(session.abort_signal().is_aborted());
    drop(reservation);
    let reservation = session.reserve_run(AbortPolicy::Reset).unwrap();
    assert!(!session.abort_signal().is_aborted());
    drop(reservation);
}

#[tokio::test]
async fn provider_panic_releases_prepared_run() {
    let session = session(Arc::new(Ledger::default()));
    let prepared = session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .prepare(request(false, true), SessionHooks::default())
        .unwrap();
    assert!(tokio::spawn(prepared.run()).await.is_err());
    assert!(!session.snapshot().unwrap().running);
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Fault {
    None,
    Fork,
    ForkAppend,
    Append,
    Commit,
    Archive,
}

struct MemoryRepo {
    ledgers: Mutex<BTreeMap<String, Arc<Ledger>>>,
    trace: Arc<Mutex<Vec<String>>>,
    fault: Fault,
}
impl MemoryRepo {
    fn seeded(fault: Fault) -> Arc<Self> {
        let data = Arc::new(Ledger::default());
        let mut log = MemoryLog::new(data.clone());
        for _ in 0..8 {
            log.append_message(&Message::user_text("old question ".repeat(200)))
                .unwrap();
            let mut answer = Message::assistant_text("old answer ".repeat(200), "mock");
            if let Message::Assistant { usage, .. } = &mut answer {
                *usage = Usage {
                    input: 100,
                    output: 50,
                    ..Default::default()
                };
            }
            log.append_message(&answer).unwrap();
        }
        drop(log);
        Arc::new(Self {
            ledgers: Mutex::new(BTreeMap::from([("source".into(), data)])),
            trace: Arc::new(Mutex::new(Vec::new())),
            fault,
        })
    }
    fn log(&self, id: &str) -> Box<dyn SessionLog> {
        let data = self.ledgers.lock().unwrap().get(id).unwrap().clone();
        data.fail_commit.store(
            self.fault == Fault::Commit && id == "source",
            Ordering::SeqCst,
        );
        let mut log = MemoryLog::new(data);
        log.id = id.into();
        log.temporary = false;
        log.trace = Some(self.trace.clone());
        log.fail_compaction =
            self.fault == Fault::Append || (id == "fork" && self.fault == Fault::ForkAppend);
        Box::new(log)
    }
    fn session(self: &Arc<Self>) -> AgentSession {
        AgentSession::restore(
            SessionStorage {
                log: self.log("source"),
                repo: Some(self.clone()),
            },
            self.entries("source").unwrap(),
            Some(model()),
            AbortSignal::new(),
        )
        .unwrap()
    }
}
impl SessionRepo for MemoryRepo {
    fn create(&self) -> Result<Box<dyn SessionLog>, String> {
        Err("unused".into())
    }
    fn open(&self, id: &str) -> Result<Box<dyn SessionLog>, String> {
        Ok(self.log(id))
    }
    fn exists(&self, id: &str) -> Result<bool, String> {
        Ok(self.ledgers.lock().unwrap().contains_key(id))
    }
    fn entries(&self, id: &str) -> Result<Vec<SessionEntry>, String> {
        Ok(self
            .ledgers
            .lock()
            .unwrap()
            .get(id)
            .unwrap()
            .entries
            .lock()
            .unwrap()
            .clone())
    }
    fn list(&self) -> Vec<SessionSummary> {
        Vec::new()
    }
    fn list_archived(&self) -> Result<Vec<SessionSummary>, String> {
        Ok(Vec::new())
    }
    fn fork(&self, id: &str, _: Option<&str>) -> Result<Box<dyn SessionLog>, String> {
        if self.fault == Fault::Fork {
            return Err("injected fork failure".into());
        }
        let data = Arc::new(Ledger::default());
        *data.entries.lock().unwrap() = self.entries(id)?;
        self.ledgers.lock().unwrap().insert("fork".into(), data);
        Ok(self.log("fork"))
    }
    fn archive(&self, id: &str) -> Result<(), String> {
        assert!(
            self.ledgers
                .lock()
                .unwrap()
                .get(id)
                .unwrap()
                .closed
                .load(Ordering::SeqCst),
            "old writer must close before archive"
        );
        self.trace.lock().unwrap().push(format!("archive:{id}"));
        if self.fault == Fault::Archive {
            Err("injected archive failure".into())
        } else {
            Ok(())
        }
    }
    fn restore(&self, _: &str) -> Result<(), String> {
        Err("unused".into())
    }
    fn delete(&self, id: &str) -> Result<(), String> {
        self.ledgers.lock().unwrap().remove(id);
        self.trace.lock().unwrap().push(format!("delete:{id}"));
        Ok(())
    }
    fn delete_archived(&self, _: &str) -> Result<(), String> {
        Err("unused".into())
    }
}

#[derive(Default)]
struct SummaryProvider {
    options: Mutex<Vec<StreamOptions>>,
}
#[async_trait]
impl Provider for SummaryProvider {
    async fn stream(
        &self,
        _: &Model,
        _: &Context,
        options: &StreamOptions,
        _: AbortSignal,
    ) -> EventStream {
        self.options.lock().unwrap().push(options.clone());
        let (tx, rx) = tokio::sync::mpsc::channel(1);
        let usage = Usage {
            input: 7,
            output: 3,
            ..Default::default()
        };
        tx.send(StreamEvent::Done {
            reason: StopReason::Stop,
            usage,
            message: Box::new(Message::assistant_text("short summary", "mock")),
        })
        .await
        .unwrap();
        rx
    }
}
fn compact_request(provider: Arc<dyn Provider>, fork: bool) -> CompactionRequest {
    let mut budget = pipi_context::compaction::Budget::from_window(4096, 75);
    budget.keep_recent = 64;
    CompactionRequest {
        model: model(),
        provider,
        options: StreamOptions {
            auto_protocol: false,
            ..Default::default()
        },
        retry: RetryPolicy::NONE,
        budget,
        policy: CompactionPolicy {
            fork_before_compact: fork,
            archive_original: true,
        },
        mode: pipi_context::compaction::CompactMode::Summary,
    }
}

#[tokio::test]
async fn compaction_faults_preserve_ledger_identity_and_reopen_totals() {
    for fault in [
        Fault::None,
        Fault::Fork,
        Fault::ForkAppend,
        Fault::Append,
        Fault::Commit,
        Fault::Archive,
    ] {
        let repo = MemoryRepo::seeded(fault);
        let session = Arc::new(repo.session());
        let before = session.messages().await;
        let entries_before = repo.entries("source").unwrap().len();
        let events = Arc::new(Mutex::new(Vec::new()));
        let provider = Arc::new(SummaryProvider::default());
        let event_sink = events.clone();
        let trace = repo.trace.clone();
        let observed = session.clone();
        let hooks = SessionHooks {
            emit: Arc::new(move |event| event_sink.lock().unwrap().push(event)),
            rekey: Some(Arc::new(move |old, new| {
                let snapshot = observed.snapshot().unwrap();
                assert!(snapshot.running);
                assert_eq!(snapshot.session_id, new);
                trace.lock().unwrap().push(format!("rekey:{old}:{new}"));
            })),
        };
        let outcome = session
            .reserve_run(AbortPolicy::Reset)
            .unwrap()
            .prepare_compaction(
                compact_request(
                    provider.clone(),
                    !matches!(fault, Fault::Append | Fault::Commit),
                ),
                hooks,
            )
            .run()
            .await
            .unwrap();
        assert!(!session.snapshot().unwrap().running);
        let messages = session.messages().await;
        let events = events.lock().unwrap().clone();
        let options = provider.options.lock().unwrap().clone();
        if fault == Fault::Commit {
            // 提交失败在摘要请求之前就被拒绝，不应产生一次多余的模型调用。
            assert!(options.is_empty(), "{fault:?}");
        } else {
            assert_eq!(options.len(), 1, "{fault:?}");
            assert!(!options[0].auto_protocol);
            assert_eq!(options[0].session_id.as_deref(), Some("source"));
            assert_eq!(options[0].timeout_secs, 300);
        }
        if fault == Fault::Append {
            let start = events
                .iter()
                .position(|e| {
                    matches!(
                        e.kind,
                        SessionEventKind::Agent(
                            pipi_agent::agent_loop::AgentEvent::CompactionStart
                        )
                    )
                })
                .unwrap();
            let failed = events
                .iter()
                .position(|e| {
                    matches!(
                        e.kind,
                        SessionEventKind::Agent(
                            pipi_agent::agent_loop::AgentEvent::CompactionFailed { .. }
                        )
                    )
                })
                .unwrap();
            assert!(start < failed);
            assert_eq!(events[failed].session_id, "source");
        }
        if matches!(fault, Fault::Append | Fault::Commit) {
            assert_eq!(messages, before);
            assert_eq!(
                repo.entries("source").unwrap().len(),
                entries_before,
                "{fault:?}: 失败压缩不得把条目留在账本里"
            );
            assert!(
                events
                    .iter()
                    .any(|e| matches!(e.kind, SessionEventKind::Error(_)))
            );
        } else {
            assert!(messages.len() < before.len(), "{fault:?}");
            assert_eq!(session.stats().unwrap().input, 807);
            assert_eq!(session.stats().unwrap().calls, 9);
            assert_eq!(session.stats().unwrap().context_used, Some(100));
        }
        let switched = matches!(fault, Fault::None | Fault::Archive);
        assert_eq!(outcome.session_id, if switched { "fork" } else { "source" });
        if switched {
            let trace = repo.trace.lock().unwrap();
            assert_eq!(
                &trace[..3],
                ["close:source", "archive:source", "rekey:source:fork"]
            );
            let switched_index = events
                .iter()
                .position(|e| matches!(e.kind, SessionEventKind::Switched { .. }))
                .unwrap();
            assert_eq!(events[switched_index].session_id, "source");
            assert!(
                events[switched_index + 1..]
                    .iter()
                    .all(|e| e.session_id == "fork")
            );
        } else {
            assert!(
                !events
                    .iter()
                    .any(|e| matches!(e.kind, SessionEventKind::Switched { .. }))
            );
            assert!(!repo.exists("fork").unwrap());
        }
        assert!(matches!(
            events.last().unwrap().kind,
            SessionEventKind::Agent(pipi_agent::agent_loop::AgentEvent::AgentEnd { .. })
        ));
        let stats = session.stats().unwrap();
        drop(session);
        let restored = AgentSession::restore(
            SessionStorage {
                log: repo.open(&outcome.session_id).unwrap(),
                repo: Some(repo.clone()),
            },
            repo.entries(&outcome.session_id).unwrap(),
            Some(model()),
            AbortSignal::new(),
        )
        .unwrap();
        assert_eq!(
            without_summary_timestamp(restored.messages().await),
            without_summary_timestamp(messages)
        );
        assert_eq!(restored.stats().unwrap().input, stats.input);
        assert_eq!(restored.stats().unwrap().output, stats.output);
        assert_eq!(restored.stats().unwrap().calls, stats.calls);
        assert_eq!(restored.stats().unwrap().context_used, stats.context_used);
    }
}

#[tokio::test]
async fn temporary_compaction_only_updates_injected_memory_log() {
    let repo = MemoryRepo::seeded(Fault::None);
    let data = repo.ledgers.lock().unwrap().get("source").unwrap().clone();
    let entries = data.entries.lock().unwrap().clone();
    let session = AgentSession::restore(
        storage(data.clone()),
        entries,
        Some(model()),
        AbortSignal::new(),
    )
    .unwrap();
    let outcome = session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .prepare_compaction(
            compact_request(Arc::new(SummaryProvider::default()), true),
            SessionHooks::default(),
        )
        .run()
        .await
        .unwrap();
    assert_eq!(outcome.session_id, "memory-session");
    assert!(matches!(
        data.entries.lock().unwrap().last().unwrap().kind,
        EntryKind::Compaction { .. }
    ));
    assert_eq!(
        without_summary_timestamp(session.messages().await),
        without_summary_timestamp(rebuild_messages(&active_path(
            &data.entries.lock().unwrap()
        )))
    );
}

struct ToolProvider;
#[async_trait]
impl Provider for ToolProvider {
    async fn stream(
        &self,
        _: &Model,
        _: &Context,
        _: &StreamOptions,
        _: AbortSignal,
    ) -> EventStream {
        let (tx, rx) = tokio::sync::mpsc::channel(1);
        let mut message = Message::assistant_text("", "mock");
        if let Message::Assistant {
            content,
            stop_reason,
            ..
        } = &mut message
        {
            *content = vec![
                ContentBlock::ToolCall {
                    id: "ready-call".into(),
                    name: "ready".into(),
                    arguments: serde_json::json!({}),
                },
                ContentBlock::ToolCall {
                    id: "wait-call".into(),
                    name: "wait".into(),
                    arguments: serde_json::json!({}),
                },
            ];
            *stop_reason = StopReason::ToolUse;
        }
        tx.send(StreamEvent::Done {
            reason: StopReason::ToolUse,
            usage: Usage::default(),
            message: Box::new(message),
        })
        .await
        .unwrap();
        rx
    }
}
struct SlowTool;
#[async_trait]
impl AgentTool for SlowTool {
    fn name(&self) -> &'static str {
        "wait"
    }
    fn description(&self) -> String {
        "Wait forever".into()
    }
    fn parameters(&self) -> serde_json::Value {
        serde_json::json!({"type":"object"})
    }
    async fn execute(
        &self,
        _: &ToolContext,
        _: &serde_json::Value,
        _: &(dyn Fn(ToolOutput) + Send + Sync),
    ) -> Result<ToolOutput, String> {
        std::future::pending().await
    }
}
#[tokio::test]
async fn tool_timeout_settles_pairing_before_terminal_and_replays_once() {
    let data = Arc::new(Ledger::default());
    let session = session(data.clone());
    let mut req = request(false, false);
    req.provider = Arc::new(ToolProvider);
    req.tools = Arc::new(ToolRegistry::new(vec![
        Arc::new(ReadyTool),
        Arc::new(SlowTool),
    ]));
    req.tool_execution = ToolExecutionMode::Sequential;
    req.timeout = Some(RunTimeout {
        duration: std::time::Duration::from_millis(20),
        message: "tool timeout".into(),
    });
    session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .prepare(req, SessionHooks::default())
        .unwrap()
        .run()
        .await
        .unwrap();
    let messages = session.messages().await;
    assert_eq!(messages.len(), 5);
    assert!(
        matches!(&messages[3], Message::ToolResult { tool_call_id, is_error: true, .. } if tool_call_id == "wait-call")
    );
    assert!(matches!(
        messages[4],
        Message::Assistant {
            stop_reason: StopReason::Error,
            ..
        }
    ));
    assert_eq!(
        messages,
        rebuild_messages(&active_path(&data.entries.lock().unwrap()))
    );
    assert!(!session.snapshot().unwrap().running);
}

#[tokio::test]
async fn restore_repairs_only_missing_results_in_a_partial_tool_batch() {
    let data = Arc::new(Ledger::default());
    let mut log = MemoryLog::new(data.clone());
    let mut stream = ToolProvider
        .stream(
            &model(),
            &Context {
                system_prompt: None,
                messages: Vec::new(),
                tools: Vec::new(),
            },
            &StreamOptions::default(),
            AbortSignal::new(),
        )
        .await;
    let Some(StreamEvent::Done { message, .. }) = stream.recv().await else {
        panic!("expected tool turn")
    };
    log.append_message(&message).unwrap();
    log.append_message(&Message::ToolResult {
        tool_call_id: "ready-call".into(),
        tool_name: "ready".into(),
        content: vec![ToolResultContent::Text {
            text: "done".into(),
        }],
        details: None,
        is_error: false,
        timestamp: 0,
    })
    .unwrap();
    drop(log);
    let entries = data.entries.lock().unwrap().clone();
    let restored = AgentSession::restore(
        storage(data.clone()),
        entries,
        Some(model()),
        AbortSignal::new(),
    )
    .unwrap();
    let messages = restored.messages().await;
    assert_eq!(messages.len(), 3);
    assert!(
        matches!(&messages[2], Message::ToolResult { tool_call_id, is_error: true, .. } if tool_call_id == "wait-call")
    );
    drop(restored);
    let entries = data.entries.lock().unwrap().clone();
    let reopened = AgentSession::restore(
        storage(data.clone()),
        entries,
        Some(model()),
        AbortSignal::new(),
    )
    .unwrap();
    assert_eq!(reopened.messages().await, messages);
    assert_eq!(data.entries.lock().unwrap().len(), 3);
}

// 摘要是回放时生成的 user 投影；其合成时间戳不属于持久化内容。
fn without_summary_timestamp(mut messages: Vec<Message>) -> Vec<Message> {
    for message in &mut messages {
        if summary_text(message).is_some()
            && let Message::User { timestamp, .. } = message
        {
            *timestamp = 0;
        }
    }
    messages
}

struct ReadyTool;
#[async_trait]
impl AgentTool for ReadyTool {
    fn name(&self) -> &'static str {
        "ready"
    }
    fn description(&self) -> String {
        "Reply immediately".into()
    }
    fn parameters(&self) -> serde_json::Value {
        serde_json::json!({"type":"object"})
    }
    async fn execute(
        &self,
        _: &ToolContext,
        _: &serde_json::Value,
        _: &(dyn Fn(ToolOutput) + Send + Sync),
    ) -> Result<ToolOutput, String> {
        Ok(ToolOutput::text("done"))
    }
}

#[tokio::test]
async fn unpolled_prepared_input_and_startup_failure_remain_coherent() {
    let data = Arc::new(Ledger::default());
    let session = session(data.clone());
    let prepared = session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .prepare(request(false, false), SessionHooks::default())
        .unwrap();
    drop(prepared.run());
    assert!(!session.snapshot().unwrap().running);
    session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .fail_start("next question", "mock", "injected startup failure".into())
        .unwrap();
    assert_eq!(
        session.messages().await,
        rebuild_messages(&active_path(&data.entries.lock().unwrap()))
    );
    assert_eq!(session.stats().unwrap().calls, 1);
}

#[tokio::test]
async fn final_event_runs_after_task_releases_its_writer_references() {
    let data = Arc::new(Ledger::default());
    let session = session(data.clone());
    let observed = data.clone();
    let prepared = session.reserve_run(AbortPolicy::Reset).unwrap()
        .prepare(request(false, false), SessionHooks {
            emit: Arc::new(move |event| {
                if matches!(event.kind, SessionEventKind::Agent(pipi_agent::agent_loop::AgentEvent::AgentEnd { .. })) {
                    assert!(observed.closed.load(Ordering::SeqCst), "completion must permit the host to release/archive the session immediately");
                }
            }),
            rekey: None,
        }).unwrap();
    drop(session);
    prepared.run().await.unwrap();
    assert!(data.closed.load(Ordering::SeqCst));
}

/// 提交点必须落在 AgentEnd 之前（以及结构上必然在运行守卫释放之前）：git 载体
/// 在轮末才落盘，「running 已释放」不等于「历史已落盘」—— 前端收到 AgentEnd 后
/// 立刻发的新一轮会与未完成的提交竞争同一分支。
#[tokio::test]
async fn the_turn_is_committed_before_the_final_event() {
    let data = Arc::new(Ledger::default());
    let session = session(data.clone());
    // 会话创建自己也会提交一次（空会话可见），这里只盯本轮
    let baseline = data.commits.load(Ordering::SeqCst);
    let observed = data.clone();
    let prepared = session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .prepare(
            request(false, false),
            SessionHooks {
                emit: Arc::new(move |event| {
                    if matches!(
                        event.kind,
                        SessionEventKind::Agent(
                            pipi_agent::agent_loop::AgentEvent::AgentEnd { .. }
                        )
                    ) {
                        assert!(
                            observed.commits.load(Ordering::SeqCst) > baseline,
                            "AgentEnd 之前必须已经提交本轮"
                        );
                    }
                }),
                rekey: None,
            },
        )
        .unwrap();
    drop(session);
    prepared.run().await.unwrap();
    assert!(data.commits.load(Ordering::SeqCst) > baseline);
}

/// 轮末提交失败时不能进入自动压缩：分叉会丢掉旧账本里未提交的整轮，原地
/// 压缩则会让磁盘在下次提交时出现 live 内存从未应用过的压缩条目。
#[tokio::test]
async fn commit_failure_skips_automatic_compaction() {
    let data = Arc::new(Ledger::default());
    let session = session(data.clone());
    let baseline = data.commits.load(Ordering::SeqCst);
    data.fail_commit.store(true, Ordering::SeqCst);

    let mut req = request(false, false);
    req.budget = Some(pipi_context::compaction::Budget::from_window(1, 75));
    req.compaction = Some(CompactionPolicy {
        fork_before_compact: true,
        archive_original: true,
    });
    let events = Arc::new(Mutex::new(Vec::new()));
    let captured = events.clone();
    let prepared = session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .prepare(
            req,
            SessionHooks {
                emit: Arc::new(move |event| captured.lock().unwrap().push(event)),
                rekey: None,
            },
        )
        .unwrap();
    prepared.run().await.unwrap();

    {
        let events = events.lock().unwrap();
        assert!(
            !events.iter().any(|event| matches!(
                event.kind,
                SessionEventKind::Agent(
                    pipi_agent::agent_loop::AgentEvent::CompactionStart
                        | pipi_agent::agent_loop::AgentEvent::CompactionEnd { .. }
                )
            )),
            "提交失败后不得启动压缩: {events:?}"
        );
        assert!(
            events.iter().any(|event| matches!(
                event.kind,
                SessionEventKind::Error(ref message) if message.contains("commit failed")
            )),
            "提交失败必须作为会话错误暴露: {events:?}"
        );
        assert_eq!(
            data.commits.load(Ordering::SeqCst),
            baseline,
            "失败的提交不能计数为成功"
        );
    }

    // 手动压缩入口也必须先提交未提交缓冲，失败则拒绝，不能靠 run_compaction
    // 的调用方（自动路径）单独把关。
    let manual_events = Arc::new(Mutex::new(Vec::new()));
    let captured = manual_events.clone();
    let outcome = session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .prepare_compaction(
            compact_request(Arc::new(SummaryProvider::default()), true),
            SessionHooks {
                emit: Arc::new(move |event| captured.lock().unwrap().push(event)),
                rekey: None,
            },
        )
        .run()
        .await
        .unwrap();
    assert_eq!(outcome.session_id, session.snapshot().unwrap().session_id);
    let manual_events = manual_events.lock().unwrap();
    assert!(
        !manual_events.iter().any(|event| matches!(
            event.kind,
            SessionEventKind::Agent(pipi_agent::agent_loop::AgentEvent::CompactionStart)
        )),
        "提交失败时手动压缩也必须被拒绝: {manual_events:?}"
    );
    assert!(
        manual_events.iter().any(|event| matches!(
            event.kind,
            SessionEventKind::Error(ref message) if message.contains("uncommitted session entries")
        )),
        "手动压缩拒绝原因必须可诊断: {manual_events:?}"
    );
}

/// 只调思考档位是记账性变更：追加条目但不产生提交，随下一轮一起落盘 ——
/// 否则拖一次档位滑杆就是一串一模一样的「model_change: …」提交。
#[tokio::test]
async fn effort_only_model_change_defers_its_commit_to_the_next_turn() {
    let data = Arc::new(Ledger::default());
    let session = AgentSession::create(
        storage(data.clone()),
        Some(model()),
        Some(model()),
        AbortSignal::new(),
    )
    .unwrap();
    let creation = data.commits.load(Ordering::SeqCst);

    let effort_model = Model {
        reasoning_effort: Some(ReasoningEffort::High),
        ..model()
    };
    session
        .set_model(Some(effort_model.clone()), Some(effort_model.clone()))
        .unwrap();
    assert_eq!(
        data.commits.load(Ordering::SeqCst),
        creation,
        "effort-only 变更不得立刻产生提交"
    );
    assert_eq!(
        data.entries
            .lock()
            .unwrap()
            .iter()
            .filter(|entry| matches!(entry.kind, EntryKind::ModelChange { .. }))
            .count(),
        1,
        "条目应已入账，等待随轮提交"
    );

    session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .prepare(request(false, false), SessionHooks::default())
        .unwrap()
        .run()
        .await
        .unwrap();
    assert_eq!(
        data.commits.load(Ordering::SeqCst),
        creation + 1,
        "下一轮的轮末提交把延迟条目一起带走"
    );
}

/// 模型身份变化（id/端点/协议/限额任一不同）仍是真实的切换：当场提交入史。
#[tokio::test]
async fn switching_model_identity_still_commits_immediately() {
    let data = Arc::new(Ledger::default());
    let session = AgentSession::create(
        storage(data.clone()),
        Some(model()),
        Some(model()),
        AbortSignal::new(),
    )
    .unwrap();
    let creation = data.commits.load(Ordering::SeqCst);

    let other = Model {
        id: "other".into(),
        ..model()
    };
    session.set_model(Some(other.clone()), Some(other)).unwrap();
    assert_eq!(
        data.commits.load(Ordering::SeqCst),
        creation + 1,
        "模型身份变化必须当场提交"
    );
}

/// 强退恢复：载入时补写过中断终态的会话必须提供「继续」入口，
/// 且任何一轮预约（resume / 新 prompt / 手动压缩）都会把它关掉。
#[test]
fn restored_interrupted_session_offers_resume_until_a_run_is_reserved() {
    let data = Arc::new(Ledger::default());
    let mut log = MemoryLog::new(data.clone());
    log.append_message(&Message::user_text("half-done work"))
        .unwrap();
    log.checkpoint_partial(&Message::assistant_text("partial answer", "mock"))
        .unwrap();
    log.recovery = true;
    let entries = data.entries.lock().unwrap().clone();

    // 恢复标记必须落在传给 restore 的**同一个** log 实例上（真实路径里
    // GitSessionRepo::open 就是从 journal 恢复出的那个 sink）。
    let session = AgentSession::restore(
        SessionStorage {
            log: Box::new(log),
            repo: None,
        },
        entries,
        Some(model()),
        AbortSignal::new(),
    )
    .unwrap();
    assert!(
        session.snapshot().unwrap().resume_available,
        "载入恢复出的中断会话应当提供继续入口"
    );

    // 中断终态保留流式快照的文本，并标记 Aborted。
    let messages = session.message_history().unwrap();
    match messages.last() {
        Some(Message::Assistant {
            content,
            stop_reason,
            error_message,
            ..
        }) => {
            assert!(matches!(stop_reason, StopReason::Aborted));
            assert!(
                error_message
                    .as_deref()
                    .is_some_and(|text| text.contains("interrupted")),
                "中断终态应说明发生了什么: {error_message:?}"
            );
            assert!(content.iter().any(|block| matches!(
                block,
                ContentBlock::Text { text } if text.contains("partial answer")
            )));
        }
        other => panic!("最后一条应是 assistant 中断终态: {other:?}"),
    }

    // 预约一轮（resume 本身也是普通一轮）后入口关闭。
    session.reserve_run(AbortPolicy::Preserve).unwrap();
    assert!(!session.snapshot().unwrap().resume_available);
}

/// 健康会话（尾部已是完整终态）即使载体带 recovery 标记也不提供继续入口：
/// 已完成的响应不许被再标一次 interrupted。
#[test]
fn healthy_restore_does_not_offer_resume() {
    let data = Arc::new(Ledger::default());
    let mut log = MemoryLog::new(data.clone());
    log.append_message(&Message::user_text("done work"))
        .unwrap();
    log.append_message(&Message::assistant_text("answer", "mock"))
        .unwrap();
    log.recovery = true;
    let entries = data.entries.lock().unwrap().clone();

    let session = AgentSession::restore(
        SessionStorage {
            log: Box::new(log),
            repo: None,
        },
        entries,
        Some(model()),
        AbortSignal::new(),
    )
    .unwrap();
    assert!(!session.snapshot().unwrap().resume_available);
    match session.message_history().unwrap().last() {
        Some(Message::Assistant {
            stop_reason: StopReason::Stop,
            error_message,
            ..
        }) => assert!(
            error_message.is_none(),
            "健康终态不得被改写: {error_message:?}"
        ),
        other => panic!("最后一条应是完整 assistant 终态: {other:?}"),
    }
}

/// 新建会话从第一天起就没有继续入口。
#[test]
fn created_session_has_no_resume_entry() {
    let data = Arc::new(Ledger::default());
    let session =
        AgentSession::create(storage(data), Some(model()), None, AbortSignal::new()).unwrap();
    assert!(!session.snapshot().unwrap().resume_available);
}
