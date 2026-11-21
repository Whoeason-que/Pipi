use std::sync::Arc;
use std::sync::atomic::AtomicU32;
use std::time::Duration;

use async_trait::async_trait;
use tokio::sync::{mpsc, oneshot};

use crate::tools::background::{
    BackgroundAgentTaskSpec, BackgroundEphemeralTaskSpec, BackgroundTaskCommand,
    BackgroundTaskOwner, BackgroundTaskQuery, BackgroundTaskService, BackgroundTaskSpec,
};
use pipi_protocol::{
    AbortSignal, BackgroundTaskInfo, BackgroundTaskKind, BackgroundTaskSnapshot,
    BackgroundTaskStatus, now_millis,
};
use pipi_venv::agents;

use super::agent::{AgentJobEntry, run_agent_job};
use super::ChildRun;
use super::persist::{PersistedRecord, append_record, validate_job_id};
use super::shell::{JobEntry, run_job};
use super::state::{JobCommand, JobCore, wait_for_state};
use super::{BackgroundTaskManager, CONTROL_TIMEOUT, JobHandle};

#[async_trait]
impl BackgroundTaskService for BackgroundTaskManager {
    async fn submit(&self, spec: BackgroundTaskSpec) -> Result<BackgroundTaskInfo, String> {
        let accepting = self.inner.accepting.read().await;
        if !*accepting {
            return Err(
                "Application is shutting down; background tasks cannot be submitted".into(),
            );
        }
        let command = spec.command.trim();
        if command.is_empty() {
            return Err("Background task command cannot be empty".into());
        }
        let def = agents::load_agent(&spec.owner.agent_name)?;
        let workspace = def
            .resolve_workspace()
            .ok_or_else(|| "Cannot resolve Agent working directory".to_string())?;
        let workspace = std::fs::canonicalize(&workspace)
            .map_err(|error| format!("Agent working directory is not available: {error}"))?;
        let cwd = std::fs::canonicalize(&spec.cwd)
            .map_err(|error| format!("Background task cwd is not available: {error}"))?;
        if !cwd.starts_with(&workspace) || !cwd.is_dir() {
            return Err(
                "Background task cwd must be located within Agent working directory".into(),
            );
        }

        let jobs_dir = Self::jobs_dir(&spec.owner.agent_name)?;
        let job_id = format!("job-{}", pipi_protocol::new_id());
        let metadata_path = jobs_dir.join(format!("{job_id}.jsonl"));
        let log_path = jobs_dir.join(format!("{job_id}.log"));
        let started_at = now_millis();
        let queued = BackgroundTaskInfo {
            job_id: job_id.clone(),
            kind: BackgroundTaskKind::Shell,
            agent_name: spec.owner.agent_name.clone(),
            session_id: spec.owner.session_id.clone(),
            run_id: spec.owner.run_id,
            command: command.to_string(),
            cwd: cwd.display().to_string(),
            target_agent: None,
            child_session_id: None,
            status: BackgroundTaskStatus::Queued,
            started_at,
            completed_at: None,
            exit_code: None,
            output_cursor: 0,
            output_truncated: false,
            subscribe: spec.subscribe,
            error: None,
            result: None,
        };
        // 在落盘任务之前先确认沙箱 helper 可用：构造失败就不留一个永远
        // Queued 的孤儿任务。
        let mut command_builder =
            pipi_sandbox::tokio_agent_command(&spec.sandbox, "bash", ["-c", command], &spec.env)?;
        self.persist_start(&metadata_path, &queued).await?;

        command_builder
            .current_dir(&cwd)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        // 每个托管任务建立自己的进程组；terminate 会先给整个组 TERM，
        // 再在 grace period 后给整个组 KILL，避免只杀 bash 留下孙进程。
        #[cfg(unix)]
        command_builder.process_group(0);

        let mut child = match command_builder.spawn() {
            Ok(child) => child,
            Err(error) => {
                let mut failed = queued.clone();
                failed.status = BackgroundTaskStatus::Failed;
                failed.completed_at = Some(now_millis());
                failed.error = Some(format!("Failed to start background task: {error}"));
                append_record(
                    &metadata_path,
                    &PersistedRecord {
                        kind: "failed".into(),
                        task: Some(failed),
                        output: None,
                    },
                )
                .await
                .ok();
                return Err(format!("Failed to start background task: {error}"));
            }
        };

        let stdout = child.stdout.take().expect("stdout piped");
        let stderr = child.stderr.take().expect("stderr piped");
        let pid = child.id().unwrap_or_default();
        let (control, control_rx) = mpsc::unbounded_channel();
        let info = BackgroundTaskInfo {
            status: BackgroundTaskStatus::Running,
            ..queued
        };
        let entry = Arc::new(JobEntry {
            core: JobCore::new(
                BackgroundTaskKind::Shell,
                spec.owner,
                info.clone(),
                metadata_path.clone(),
                Some(self.inner.completion.clone()),
            ),
            pid: AtomicU32::new(pid),
            control,
            log_path,
        });
        self.insert_job(JobHandle::Shell(entry.clone()))?;
        append_record(
            &metadata_path,
            &PersistedRecord {
                kind: "running".into(),
                task: Some(info.clone()),
                output: None,
            },
        )
        .await
        .map_err(|error| {
            eprintln!("pipi: failed to persist background task running state: {error}");
            error
        })
        .ok();

        self.inner
            .runtime
            .spawn(run_job(entry, child, stdout, stderr, control_rx));
        Ok(info)
    }

    async fn submit_agent(
        &self,
        spec: BackgroundAgentTaskSpec,
    ) -> Result<BackgroundTaskInfo, String> {
        let accepting = self.inner.accepting.read().await;
        if !*accepting {
            return Err(
                "Application is shutting down; background tasks cannot be submitted".into(),
            );
        }
        let target_agent = spec.target_agent.trim();
        let prompt = spec.prompt.trim();
        if target_agent.is_empty() {
            return Err("Background Agent task targetAgent cannot be empty".into());
        }
        if target_agent == spec.owner.agent_name {
            return Err("Agent is not allowed to run itself".into());
        }
        if prompt.is_empty() {
            return Err("Background Agent task prompt cannot be empty".into());
        }
        if prompt.len() > 64 * 1024 {
            return Err("Background Agent task prompt cannot exceed 65536 bytes".into());
        }

        let target = agents::load_agent(target_agent)?;
        let cwd = target
            .resolve_workspace()
            .ok_or_else(|| "Cannot resolve target Agent working directory".to_string())?;
        let cwd = std::fs::canonicalize(&cwd)
            .map_err(|error| format!("Target Agent working directory is not available: {error}"))?;
        if !cwd.is_dir() {
            return Err("Target Agent working directory is not a directory".into());
        }

        let jobs_dir = Self::jobs_dir(&spec.owner.agent_name)?;
        let job_id = format!("job-{}", pipi_protocol::new_id());
        let metadata_path = jobs_dir.join(format!("{job_id}.jsonl"));
        let started_at = now_millis();
        let queued = BackgroundTaskInfo {
            job_id: job_id.clone(),
            kind: BackgroundTaskKind::Agent,
            agent_name: spec.owner.agent_name.clone(),
            session_id: spec.owner.session_id.clone(),
            run_id: spec.owner.run_id,
            command: format!("run_agent {target_agent}"),
            cwd: cwd.display().to_string(),
            target_agent: Some(target_agent.to_string()),
            child_session_id: None,
            status: BackgroundTaskStatus::Queued,
            started_at,
            completed_at: None,
            exit_code: None,
            output_cursor: 0,
            output_truncated: false,
            subscribe: spec.subscribe,
            error: None,
            result: None,
        };
        self.persist_start(&metadata_path, &queued).await?;

        let abort = AbortSignal::new();
        let info = BackgroundTaskInfo {
            status: BackgroundTaskStatus::Running,
            ..queued
        };
        let session_sink = spec.session_sink.clone();
        let entry = Arc::new(AgentJobEntry {
            core: JobCore::new(
                BackgroundTaskKind::Agent,
                spec.owner,
                info.clone(),
                metadata_path.clone(),
                Some(self.inner.completion.clone()),
            ),
            abort: abort.clone(),
        });
        self.insert_job(JobHandle::Agent(entry.clone()))?;
        append_record(
            &metadata_path,
            &PersistedRecord {
                kind: "running".into(),
                task: Some(info.clone()),
                output: None,
            },
        )
        .await
        .map_err(|error| {
            eprintln!("pipi: failed to persist background agent task running state: {error}");
            error
        })
        .ok();

        self.inner.runtime.spawn(run_agent_job(
            entry,
            self.inner.child_runner.clone(),
            ChildRun::Named {
                target_agent: target_agent.to_string(),
                prompt: prompt.to_string(),
            },
            abort,
            session_sink,
        ));
        Ok(info)
    }

    /// 提交托管的一次性子运行。与 named 的差异：不 load 目标 Agent、不查
    /// target==owner（调用者就是 owner），workspace 仅作展示用途解析；
    /// 真正的装配（沙箱 / env / 工具白名单）在 `run_ephemeral_with_sink`
    /// 内部完成，与前台 inline 同一套口径。
    async fn submit_ephemeral_agent(
        &self,
        spec: BackgroundEphemeralTaskSpec,
    ) -> Result<BackgroundTaskInfo, String> {
        let accepting = self.inner.accepting.read().await;
        if !*accepting {
            return Err(
                "Application is shutting down; background tasks cannot be submitted".into(),
            );
        }
        let prompt = spec.request.prompt.trim();
        if prompt.is_empty() {
            return Err("Background Agent task prompt cannot be empty".into());
        }
        if prompt.len() > 64 * 1024 {
            return Err("Background Agent task prompt cannot exceed 65536 bytes".into());
        }
        if spec.request.instructions.trim().is_empty() {
            return Err("Background Agent task instructions cannot be empty".into());
        }

        // cwd 只作任务元数据展示：真正的装配在 ephemeral runner 里。
        let caller = agents::load_agent(&spec.request.caller_agent)?;
        let cwd = caller
            .resolve_workspace()
            .ok_or_else(|| "Cannot resolve caller Agent working directory".to_string())?;
        let cwd = std::fs::canonicalize(&cwd)
            .map_err(|error| format!("Caller Agent working directory is not available: {error}"))?;
        if !cwd.is_dir() {
            return Err("Caller Agent working directory is not a directory".into());
        }

        let jobs_dir = Self::jobs_dir(&spec.owner.agent_name)?;
        let job_id = format!("job-{}", pipi_protocol::new_id());
        let metadata_path = jobs_dir.join(format!("{job_id}.jsonl"));
        let started_at = now_millis();
        let queued = BackgroundTaskInfo {
            job_id: job_id.clone(),
            kind: BackgroundTaskKind::Agent,
            agent_name: spec.owner.agent_name.clone(),
            session_id: spec.owner.session_id.clone(),
            run_id: spec.owner.run_id,
            command: "run_agent (one-off)".into(),
            cwd: cwd.display().to_string(),
            target_agent: None,
            child_session_id: None,
            status: BackgroundTaskStatus::Queued,
            started_at,
            completed_at: None,
            exit_code: None,
            output_cursor: 0,
            output_truncated: false,
            subscribe: spec.subscribe,
            error: None,
            result: None,
        };
        self.persist_start(&metadata_path, &queued).await?;

        let abort = AbortSignal::new();
        let info = BackgroundTaskInfo {
            status: BackgroundTaskStatus::Running,
            ..queued
        };
        let session_sink = spec.session_sink.clone();
        let entry = Arc::new(AgentJobEntry {
            core: JobCore::new(
                BackgroundTaskKind::Agent,
                spec.owner,
                info.clone(),
                metadata_path.clone(),
                Some(self.inner.completion.clone()),
            ),
            abort: abort.clone(),
        });
        self.insert_job(JobHandle::Agent(entry.clone()))?;
        append_record(
            &metadata_path,
            &PersistedRecord {
                kind: "running".into(),
                task: Some(info.clone()),
                output: None,
            },
        )
        .await
        .map_err(|error| {
            eprintln!("pipi: failed to persist background agent task running state: {error}");
            error
        })
        .ok();

        self.inner.runtime.spawn(run_agent_job(
            entry,
            self.inner.child_runner.clone(),
            ChildRun::Ephemeral(spec.request),
            abort,
            session_sink,
        ));
        Ok(info)
    }

    async fn query(
        &self,
        owner: &BackgroundTaskOwner,
        query: BackgroundTaskQuery,
    ) -> Result<Vec<BackgroundTaskSnapshot>, String> {
        if query.limit == 0 || query.limit > 100 {
            return Err("Background task query limit must be between 1 and 100".into());
        }
        if let Some(job_id) = &query.job_id {
            if let Some(handle) = self.find_job(job_id)? {
                if !handle.core().belongs_to(owner) {
                    return Err("Background task does not belong to current Agent session".into());
                }
                return Ok(vec![self.query_live_job(handle, &query).await?]);
            }
            return Ok(vec![
                self.query_persisted_job(owner, job_id, query.after_seq)
                    .await?,
            ]);
        }

        let mut snapshots = Vec::new();
        let mut live_ids = std::collections::HashSet::new();
        let handles: Vec<JobHandle> = self
            .inner
            .jobs
            .lock()
            .map_err(|error| format!("Background task table is unavailable: {error}"))?
            .values()
            .filter(|handle| handle.core().belongs_to(owner))
            .cloned()
            .collect();
        if query.wait_ms > 0 && handles.iter().all(|handle| !handle.core().is_active()) {
            tokio::time::sleep(Duration::from_millis(query.wait_ms.min(250))).await;
        }
        for handle in handles {
            live_ids.insert(handle.core().job_id());
            let snapshot = handle.core().snapshot(query.after_seq)?;
            if query.include_completed || snapshot.task.status.is_active() {
                snapshots.push(snapshot);
            }
        }
        if query.include_completed {
            for snapshot in self.query_persisted_list(owner, query.after_seq).await? {
                if !live_ids.contains(&snapshot.task.job_id) {
                    snapshots.push(snapshot);
                }
            }
        }
        snapshots.sort_by(|left, right| {
            right
                .task
                .started_at
                .cmp(&left.task.started_at)
                .then_with(|| left.task.job_id.cmp(&right.task.job_id))
        });
        snapshots.truncate(query.limit);
        if query.observe {
            for snapshot in &snapshots {
                if !snapshot.task.status.is_active()
                    && let Some(handle) = self.find_job(&snapshot.task.job_id)?
                {
                    handle.core().mark_observed();
                }
            }
        }
        Ok(snapshots)
    }

    async fn manage(
        &self,
        owner: &BackgroundTaskOwner,
        job_id: &str,
        command: BackgroundTaskCommand,
    ) -> Result<BackgroundTaskSnapshot, String> {
        validate_job_id(job_id)?;
        let Some(handle) = self.find_job(job_id)? else {
            return self.query_persisted_job(owner, job_id, 0).await;
        };
        if !handle.core().belongs_to(owner) {
            return Err("Background task does not belong to current Agent session".into());
        }
        let label = handle.core().label();
        if !handle.core().is_active() {
            if matches!(command, BackgroundTaskCommand::WriteStdin(_)) {
                return Err(format!("{label} has ended, cannot write to stdin"));
            }
            return handle.core().snapshot(0);
        }

        match &handle {
            // shell 任务：经控制通道写 stdin / 终止
            JobHandle::Shell(entry) => {
                let (response, receiver) = oneshot::channel();
                let message = match command {
                    BackgroundTaskCommand::Terminate => JobCommand::Terminate { response },
                    BackgroundTaskCommand::WriteStdin(data) => JobCommand::WriteStdin {
                        data: data.into_bytes(),
                        response,
                    },
                };
                entry
                    .control
                    .send(message)
                    .map_err(|_| "Background task control channel is closed".to_string())?;
                tokio::time::timeout(CONTROL_TIMEOUT, receiver)
                    .await
                    .map_err(|_| "Background task control timed out".to_string())?
                    .map_err(|_| "Background task control channel disconnected".to_string())??;
                handle.core().snapshot(0)
            }
            // child Agent 任务：只支持终止（abort），没有 stdin
            JobHandle::Agent(entry) => {
                if let BackgroundTaskCommand::WriteStdin(_) = command {
                    return Err("Background Agent task does not support writing to stdin".into());
                }
                entry.abort.abort();
                let core = &entry.core;
                wait_for_state(
                    &core.state,
                    &core.notify,
                    CONTROL_TIMEOUT.as_millis() as u64,
                )
                .await;
                handle.core().snapshot(0)
            }
        }
    }

    fn active_count(&self, owner: &BackgroundTaskOwner) -> usize {
        self.inner
            .jobs
            .lock()
            .map(|jobs| {
                jobs.values()
                    .filter(|handle| handle.core().belongs_to(owner) && handle.core().is_active())
                    .count()
            })
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::await_holding_lock)] // HOME_LOCK 必须覆盖整个异步测试
    use super::*;
    use crate::tools::background::BackgroundAgentSessionSink;
    use std::sync::Mutex;

    /// inline 后台全链路：submit_ephemeral_agent → ephemeral runner → 终态广播；
    /// child session 落在调用者自己的会话库里（首条 SubagentRun 标记）。
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn submit_ephemeral_agent_runs_a_one_off_child_in_the_callers_library() {
        use crate::tools::agent::{AgentRunResult, AgentRunStatus, ChildProgressTx, EphemeralRunRequest};
        use pipi_protocol::session::SessionRepo;
        use pipi_protocol::{Api, Message, Model};

        struct InlineChildStub;

        #[async_trait::async_trait]
        impl crate::background::ChildAgentRunner for InlineChildStub {
            async fn run_child(
                &self,
                _: &str,
                _: &str,
                _: AbortSignal,
                _: Option<ChildProgressTx>,
                _: Option<BackgroundAgentSessionSink>,
            ) -> Result<AgentRunResult, String> {
                Err("named runner must not be used by the ephemeral path".into())
            }

            async fn run_ephemeral_child(
                &self,
                request: EphemeralRunRequest,
                _abort: AbortSignal,
                _progress: Option<ChildProgressTx>,
                session_sink: Option<BackgroundAgentSessionSink>,
            ) -> Result<AgentRunResult, String> {
                // 与 run_ephemeral_with_sink 同形：caller 库里建 child session + 标记
                let definition = agents::load_agent(&request.caller_agent)?;
                let agent_dir = definition
                    .sessions_dir()
                    .expect("caller sessions dir")
                    .parent()
                    .expect("agent dir")
                    .to_path_buf();
                let repo = pipi_session::GitSessionRepo::new(agent_dir.join("sessions.git"));
                let mut log = repo
                    .create_subagent(&request.parent_session)
                    .map_err(|e| e.to_string())?;
                log.append_subagent_run(&request.caller_agent, &request.parent_session)
                    .map_err(|e| e.to_string())?;
                log.append_message(&Message::user_text("scan files"))
                    .map_err(|e| e.to_string())?;
                // 载体是缓冲写：不 commit_point 分支 ref 就不存在
                log.commit_point().map_err(|e| e.to_string())?;
                let session_id = log.session_id().to_string();
                drop(log);
                if let Some(sink) = session_sink {
                    sink(request.caller_agent.clone(), session_id.clone(), 1);
                }
                Ok(AgentRunResult {
                    agent_name: request.caller_agent,
                    session_id,
                    status: AgentRunStatus::Completed,
                    response: "child done".into(),
                })
            }
        }

        let _home_guard = pipi_test_support::HOME_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let home = std::env::temp_dir().join(format!(
            "pipi-ephemeral-bg-{}-{}",
            std::process::id(),
            pipi_protocol::new_id()
        ));
        let workspace = home.join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();
        pipi_test_support::set_env_var("HOME", &home);
        let model = Model {
            id: "inline-bg-model".into(),
            name: "Inline Bg Model".into(),
            api: Api::OpenAICompletions,
            base_url: "http://127.0.0.1:1/v1".into(),
            max_tokens: 512,
            context_window: 8192,
            reasoning_effort: None,
        };
        pipi_venv::agents::create_agent(
            "ephemeral-bg",
            "inline background test",
            Some(workspace.to_str().unwrap()),
            Some(pipi_protocol::permissions::PermissionsConfig {
                tools: vec!["read".into()],
                sandbox: pipi_protocol::permissions::SandboxMode::DangerFullAccess,
            }),
            Some("inline-bg-model"),
            Some(model.clone()),
        )
        .unwrap();

        let manager = BackgroundTaskManager::new(
            tokio::runtime::Handle::current(),
            Arc::new(InlineChildStub),
        );
        let owner = BackgroundTaskOwner::new("ephemeral-bg", "session-a", 1);
        let sink_seen: Arc<std::sync::Mutex<Option<(String, String, usize)>>> =
            Arc::new(std::sync::Mutex::new(None));
        let sink_for_cb = sink_seen.clone();
        let info = manager
            .submit_ephemeral_agent(BackgroundEphemeralTaskSpec {
                owner: owner.clone(),
                request: EphemeralRunRequest {
                    caller_agent: "ephemeral-bg".into(),
                    parent_session: "session-a".into(),
                    instructions: "You are a scout.".into(),
                    prompt: "go".into(),
                    tools: vec!["read".into()],
                    model,
                },
                session_sink: Some(Arc::new(move |agent, session, run_id| {
                    *sink_for_cb.lock().unwrap() = Some((agent, session, run_id));
                })),
                subscribe: true,
            })
            .await
            .unwrap();

        assert_eq!(info.command, "run_agent (one-off)");
        assert_eq!(info.target_agent, None);

        let mut terminal = None;
        for _ in 0..20 {
            let current = manager
                .query(
                    &owner,
                    BackgroundTaskQuery {
                        job_id: Some(info.job_id.clone()),
                        wait_ms: 100,
                        include_completed: true,
                        limit: 20,
                        ..Default::default()
                    },
                )
                .await
                .unwrap()
                .pop()
                .unwrap();
            if !current.task.status.is_active() {
                terminal = Some(current);
                break;
            }
        }
        let terminal = terminal.expect("后台 inline 子运行应在测试窗口内完成");
        assert_eq!(terminal.task.status, BackgroundTaskStatus::Completed);
        let child_session_id = terminal
            .task
            .child_session_id
            .clone()
            .expect("child session id");
        assert_eq!(
            terminal.task.result.as_deref(),
            Some("child done"),
            "终态应带回 child 的最终回复"
        );

        let (sink_agent, _, _) =
            sink_seen.lock().unwrap().clone().expect("session_sink 应收到 child session");
        assert_eq!(sink_agent, "ephemeral-bg");

        // child session 落在调用者自己的库里，首条是 SubagentRun 标记
        let definition = agents::load_agent("ephemeral-bg").unwrap();
        let agent_dir = definition
            .sessions_dir()
            .expect("caller sessions dir")
            .parent()
            .expect("agent dir")
            .to_path_buf();
        let repo = pipi_session::GitSessionRepo::new(agent_dir.join("sessions.git"));
        let entries = repo.entries(&child_session_id).unwrap();
        assert!(matches!(
            entries.first().map(|entry| &entry.kind),
            Some(pipi_protocol::session::EntryKind::SubagentRun { .. })
        ));

        manager.shutdown().await.unwrap();
        pipi_test_support::set_env_var("HOME", &home);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn shutdown_waits_for_shell_and_child_agent_and_rejects_new_tasks() {
        let _guard = pipi_test_support::HOME_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let home = pipi_test_support::temp_dir("pipi-background-shutdown");
        pipi_test_support::set_env_var("HOME", &home);
        let workspace = home.join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();
        for name in ["shutdown-parent", "shutdown-child"] {
            agents::create_agent(
                name,
                "shutdown test",
                Some(workspace.to_str().unwrap()),
                None,
                None,
                None,
            )
            .unwrap();
        }
        struct StoppingChild;
        #[async_trait]
        impl super::super::ChildAgentRunner for StoppingChild {
            async fn run_child(
                &self,
                target: &str,
                _: &str,
                abort: AbortSignal,
                _: Option<crate::tools::agent::ChildProgressTx>,
                _: Option<BackgroundAgentSessionSink>,
            ) -> Result<crate::tools::agent::AgentRunResult, String> {
                abort.wait_aborted().await;
                tokio::time::sleep(Duration::from_millis(30)).await;
                Ok(crate::tools::agent::AgentRunResult {
                    agent_name: target.into(),
                    session_id: "stopped-child".into(),
                    status: crate::tools::agent::AgentRunStatus::Aborted,
                    response: "partial result".into(),
                })
            }
        }
        let manager =
            BackgroundTaskManager::new(tokio::runtime::Handle::current(), Arc::new(StoppingChild));
        let owner = BackgroundTaskOwner::new("shutdown-parent", "session", 1);
        let spec = BackgroundTaskSpec {
            owner: owner.clone(),
            command: "printf ready; sleep 60".into(),
            sandbox: pipi_protocol::permissions::SandboxPolicy::for_workspace(
                pipi_protocol::permissions::SandboxMode::DangerFullAccess,
                &workspace,
            ),
            cwd: workspace,
            env: Default::default(),
            subscribe: false,
        };
        let shell = manager.submit(spec.clone()).await.unwrap();
        let agent = manager
            .submit_agent(BackgroundAgentTaskSpec {
                owner: owner.clone(),
                target_agent: "shutdown-child".into(),
                prompt: "work".into(),
                session_sink: None,
                subscribe: false,
            })
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(5), manager.shutdown())
            .await
            .unwrap()
            .unwrap();
        assert!(
            manager
                .submit(spec)
                .await
                .unwrap_err()
                .contains("shutting down")
        );
        // 从磁盘重读，证明 shutdown 等到了终态元数据写完，而不只是内存 status 改变。
        for id in [shell.job_id, agent.job_id] {
            let snapshot = manager.query_persisted_job(&owner, &id, 0).await.unwrap();
            assert_eq!(snapshot.task.status, BackgroundTaskStatus::Terminated);
        }
        manager.shutdown().await.unwrap();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn completion_broadcast_reports_terminal_state_and_observation() {
        let _home_guard = pipi_test_support::HOME_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let home = std::env::temp_dir().join(format!(
            "pipi-background-broadcast-{}-{}",
            std::process::id(),
            pipi_protocol::new_id()
        ));
        let workspace = home.join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();
        let previous_home = std::env::var("HOME").unwrap_or_default();
        pipi_test_support::set_env_var("HOME", &home);
        pipi_venv::agents::create_agent(
            "background-broadcast",
            "background broadcast test",
            Some(workspace.to_str().unwrap()),
            None,
            None,
            None,
        )
        .unwrap();

        let manager = BackgroundTaskManager::new(
            tokio::runtime::Handle::current(),
            Arc::new(crate::runtime::RuntimeChildRunner),
        );
        let owner = BackgroundTaskOwner::new("background-broadcast", "session-a", 1);
        let mut events = manager.subscribe();
        let info = manager
            .submit(BackgroundTaskSpec {
                owner: owner.clone(),
                command: "printf done".into(),
                sandbox: pipi_protocol::permissions::SandboxPolicy::for_workspace(
                    pipi_protocol::permissions::SandboxMode::DangerFullAccess,
                    &workspace,
                ),
                cwd: workspace.clone(),
                env: std::collections::BTreeMap::new(),
                subscribe: true,
            })
            .await
            .unwrap();

        // 终态广播：订阅方拿到的 info 已经是落定后的状态。
        let event = tokio::time::timeout(Duration::from_secs(10), events.recv())
            .await
            .expect("terminal broadcast should arrive")
            .unwrap();
        assert_eq!(event.job_id, info.job_id.as_str());
        assert_eq!(event.status, BackgroundTaskStatus::Completed);
        assert!(event.subscribe);

        // Host inspection must not suppress delivery to the Agent.
        manager
            .query(
                &owner,
                BackgroundTaskQuery {
                    job_id: Some(info.job_id.clone()),
                    include_completed: true,
                    limit: 20,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert!(!manager.was_observed(&info.job_id));

        // A model listing (without jobId) also counts as observing terminal results.
        manager
            .query(
                &owner,
                BackgroundTaskQuery {
                    observe: true,
                    include_completed: true,
                    limit: 20,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert!(manager.was_observed(&info.job_id));

        // 查询单个任务也保持相同语义。
        manager
            .query(
                &owner,
                BackgroundTaskQuery {
                    job_id: Some(info.job_id.clone()),
                    observe: true,
                    include_completed: true,
                    limit: 20,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert!(manager.was_observed(&info.job_id));

        // 订阅关闭的任务仍会广播，由订阅方按 subscribe 过滤（唤醒器必须跳过）。
        let unsubscribed = manager
            .submit(BackgroundTaskSpec {
                owner,
                command: "printf quiet".into(),
                sandbox: pipi_protocol::permissions::SandboxPolicy::for_workspace(
                    pipi_protocol::permissions::SandboxMode::DangerFullAccess,
                    &workspace,
                ),
                cwd: workspace,
                env: std::collections::BTreeMap::new(),
                subscribe: false,
            })
            .await
            .unwrap();
        let event = tokio::time::timeout(Duration::from_secs(10), events.recv())
            .await
            .expect("terminal broadcast should arrive")
            .unwrap();
        assert_eq!(event.job_id, unsubscribed.job_id.as_str());
        assert!(!event.subscribe);

        manager.shutdown().await.unwrap();
        pipi_test_support::set_env_var("HOME", previous_home);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn submit_query_manage_and_restart_are_session_scoped() {
        let _home_guard = pipi_test_support::HOME_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let home = std::env::temp_dir().join(format!(
            "pipi-background-{}-{}",
            std::process::id(),
            pipi_protocol::new_id()
        ));
        let workspace = home.join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();
        pipi_test_support::set_env_var("HOME", &home);
        let permissions = pipi_protocol::permissions::PermissionsConfig {
            tools: pipi_protocol::permissions::BACKGROUND_TASK_TOOLS
                .iter()
                .map(|name| (*name).to_string())
                .collect(),
            sandbox: pipi_protocol::permissions::SandboxMode::DangerFullAccess,
        };
        pipi_venv::agents::create_agent(
            "background-test",
            "background test",
            Some(workspace.to_str().unwrap()),
            Some(permissions),
            None,
            None,
        )
        .unwrap();

        let manager = BackgroundTaskManager::new(
            tokio::runtime::Handle::current(),
            Arc::new(crate::runtime::RuntimeChildRunner),
        );
        let task_owner = BackgroundTaskOwner::new("background-test", "session-a", 1);
        let info = manager
            .submit(BackgroundTaskSpec {
                owner: task_owner.clone(),
                command: "printf first; sleep 0.1; printf second".into(),
                sandbox: pipi_protocol::permissions::SandboxPolicy::for_workspace(
                    pipi_protocol::permissions::SandboxMode::DangerFullAccess,
                    &workspace,
                ),
                cwd: workspace.clone(),
                env: std::collections::BTreeMap::new(),
                subscribe: false,
            })
            .await
            .unwrap();
        let mut snapshot = None;
        for _ in 0..20 {
            let current = manager
                .query(
                    &task_owner,
                    BackgroundTaskQuery {
                        job_id: Some(info.job_id.clone()),
                        wait_ms: 100,
                        include_completed: true,
                        limit: 20,
                        ..Default::default()
                    },
                )
                .await
                .unwrap()
                .pop()
                .unwrap();
            if !current.task.status.is_active() {
                snapshot = Some(current);
                break;
            }
        }
        let snapshot = snapshot.expect("后台任务应在测试窗口内完成");
        assert_eq!(snapshot.task.status, BackgroundTaskStatus::Completed);
        assert!(
            snapshot
                .output
                .iter()
                .any(|chunk| chunk.text.contains("first"))
        );
        let cursor = snapshot.next_seq;
        let incremental = manager
            .query(
                &BackgroundTaskOwner::new("background-test", "session-a", 99),
                BackgroundTaskQuery {
                    job_id: Some(info.job_id.clone()),
                    after_seq: cursor,
                    include_completed: true,
                    limit: 20,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert!(incremental[0].output.is_empty());
        let reopened_manager = BackgroundTaskManager::new(
            tokio::runtime::Handle::current(),
            Arc::new(crate::runtime::RuntimeChildRunner),
        );
        let reopened = reopened_manager
            .query(
                &task_owner,
                BackgroundTaskQuery {
                    job_id: Some(info.job_id.clone()),
                    include_completed: true,
                    limit: 20,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert!(
            reopened[0]
                .output
                .iter()
                .any(|chunk| chunk.text.contains("second"))
        );

        let interactive = manager
            .submit(BackgroundTaskSpec {
                owner: task_owner.clone(),
                command: "read line; printf 'got:%s' \"$line\"".into(),
                sandbox: pipi_protocol::permissions::SandboxPolicy::for_workspace(
                    pipi_protocol::permissions::SandboxMode::DangerFullAccess,
                    &workspace,
                ),
                cwd: workspace.clone(),
                env: std::collections::BTreeMap::new(),
                subscribe: false,
            })
            .await
            .unwrap();
        manager
            .manage(
                &task_owner,
                &interactive.job_id,
                BackgroundTaskCommand::WriteStdin("hello\n".into()),
            )
            .await
            .unwrap();
        let mut interactive_done = false;
        for _ in 0..20 {
            let current = manager
                .query(
                    &task_owner,
                    BackgroundTaskQuery {
                        job_id: Some(interactive.job_id.clone()),
                        wait_ms: 100,
                        include_completed: true,
                        limit: 20,
                        ..Default::default()
                    },
                )
                .await
                .unwrap();
            if !current[0].task.status.is_active() {
                assert!(
                    current[0]
                        .output
                        .iter()
                        .any(|chunk| chunk.text.contains("got:hello"))
                );
                interactive_done = true;
                break;
            }
        }
        assert!(interactive_done);

        let long_running = manager
            .submit(BackgroundTaskSpec {
                owner: task_owner.clone(),
                command: "sleep 30".into(),
                sandbox: pipi_protocol::permissions::SandboxPolicy::for_workspace(
                    pipi_protocol::permissions::SandboxMode::DangerFullAccess,
                    &workspace,
                ),
                cwd: workspace.clone(),
                env: std::collections::BTreeMap::new(),
                subscribe: false,
            })
            .await
            .unwrap();
        let restarted_manager = BackgroundTaskManager::new(
            tokio::runtime::Handle::current(),
            Arc::new(crate::runtime::RuntimeChildRunner),
        );
        let orphan = restarted_manager
            .query(
                &task_owner,
                BackgroundTaskQuery {
                    job_id: Some(long_running.job_id.clone()),
                    include_completed: true,
                    limit: 20,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(orphan[0].task.status, BackgroundTaskStatus::Orphaned);
        assert!(restarted_manager.active_count(&task_owner) == 0);
        manager
            .manage(
                &task_owner,
                &long_running.job_id,
                BackgroundTaskCommand::Terminate,
            )
            .await
            .unwrap();

        // child Agent 也必须走同一套 submit/query/persist 语义；无模型配置让它
        // 在不依赖网络的情况下快速进入失败终态，但仍创建可读取的 child session。
        pipi_venv::agents::create_agent(
            "agent-child",
            "background child",
            Some(workspace.to_str().unwrap()),
            Some(pipi_protocol::permissions::PermissionsConfig {
                tools: vec!["read".into()],
                sandbox: pipi_protocol::permissions::SandboxMode::WorkspaceWrite,
            }),
            None,
            None,
        )
        .unwrap();
        let child_session_events = Arc::new(Mutex::new(Vec::<(String, String, usize)>::new()));
        let session_sink = {
            let child_session_events = child_session_events.clone();
            Arc::new(
                move |agent_name: String, session_id: String, run_id: usize| {
                    child_session_events
                        .lock()
                        .unwrap()
                        .push((agent_name, session_id, run_id));
                },
            )
        };
        let child = manager
            .submit_agent(BackgroundAgentTaskSpec {
                owner: task_owner.clone(),
                target_agent: "agent-child".into(),
                prompt: "不会调用 provider".into(),
                session_sink: Some(session_sink),
                subscribe: false,
            })
            .await
            .unwrap();
        assert_eq!(child.kind, BackgroundTaskKind::Agent);
        assert_eq!(child.target_agent.as_deref(), Some("agent-child"));
        let mut child_done = None;
        for _ in 0..20 {
            let current = manager
                .query(
                    &task_owner,
                    BackgroundTaskQuery {
                        job_id: Some(child.job_id.clone()),
                        wait_ms: 100,
                        include_completed: true,
                        limit: 20,
                        ..Default::default()
                    },
                )
                .await
                .unwrap()
                .pop()
                .unwrap();
            if !current.task.status.is_active() {
                child_done = Some(current);
                break;
            }
        }
        let child_done = child_done.expect("后台 Agent 任务应在测试窗口内结束");
        assert_eq!(child_done.task.kind, BackgroundTaskKind::Agent);
        assert_eq!(child_done.task.status, BackgroundTaskStatus::Failed);
        assert!(child_done.task.child_session_id.is_some());
        assert!(
            child_done
                .task
                .result
                .as_deref()
                .is_some_and(|result| result.contains("no default model configured"))
        );
        let child_session_id = child_done.task.child_session_id.as_deref();
        assert!(child_session_events.lock().unwrap().iter().any(
            |(agent_name, session_id, _run_id)| {
                agent_name == "agent-child" && Some(session_id.as_str()) == child_session_id
            }
        ));
    }
}
