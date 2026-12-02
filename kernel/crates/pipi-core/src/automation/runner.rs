//! 自动化执行器：线性步骤、共享会话、AbortSignal 与运行记录。
//!
//! 执行顺序就是 `steps` 数组顺序。Shell 步骤走 `pipi_sandbox::tokio_agent_command`
//! （与 Agent 的 bash 工具同一执行边界）；Agent 步骤走
//! `run_agent_in_session_for_automation`（同一会话、同一等待语义，工具面按无人值守
//! 裁剪）。每步结束更新运行记录，终态按 `notifyOn` 发通知。

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pipi_automation::{
    AutomationStore, TemplateContext, local_rfc3339, render_template, truncate_error,
    truncate_output,
};
use pipi_protocol::automation::{
    AutomationDefinition, AutomationRun, AutomationRunStatus, AutomationRunStep,
    AutomationRunTrigger, AutomationStep, AutomationStepStatus, MAX_PROMPT_BYTES, StepKind,
};
use pipi_protocol::{AbortSignal, ToolResultContent, now_millis};
use pipi_prompt::agents::{self, AgentDefinition};
use tokio::io::AsyncReadExt;

use crate::automation::{AutomationKey, AutomationManager, store_for_agent};
use crate::notifications::{NotificationEnvelope, NotificationKind};
use crate::runtime::RuntimeState;
use crate::tools::agent::AgentRunStatus;

/// Shell 步骤在内存里保留的输出尾部；最终再按 32 KiB 落运行记录。
const SHELL_OUTPUT_TAIL_BYTES: usize = 128 * 1024;
/// 实时进度落盘的最小间隔，避免高频工具调用反复重写 run 记录。
const PROGRESS_FLUSH_INTERVAL: Duration = Duration::from_secs(1);
/// 单步实时进度文案上限。
const MAX_PROGRESS_BYTES: usize = 240;

/// 运行收尾守卫：无论正常结束、提前 return 还是任务被丢弃，都要释放单飞状态。
struct ActiveGuard {
    manager: AutomationManager,
    key: AutomationKey,
    run_id: String,
}

impl Drop for ActiveGuard {
    fn drop(&mut self) {
        self.manager.finish(&self.key, &self.run_id);
    }
}

impl RuntimeState {
    /// 手动或调度触发一次运行。先校验定义、写 `running` 记录并占用单飞槽，
    /// 然后把执行交给宿主运行时；返回值可立即用于 UI。
    pub fn start_automation_run(
        &self,
        agent_name: &str,
        automation_id: &str,
        trigger: AutomationRunTrigger,
        input: &str,
    ) -> Result<AutomationRun, String> {
        if self.shutting_down() {
            return Err("Application is shutting down; automation runs cannot start".into());
        }
        if input.len() > MAX_PROMPT_BYTES {
            return Err(format!(
                "Automation input cannot exceed {MAX_PROMPT_BYTES} bytes"
            ));
        }
        let store = store_for_agent(agent_name)?;
        let (definition, _) = store.read(automation_id)?;
        let agent = agents::load_agent(agent_name)?;
        let workspace = agent
            .resolve_workspace()
            .map(|path| path.display().to_string())
            .unwrap_or_default();

        let started_at_ms = now_millis();
        let run = AutomationRun {
            id: pipi_automation::new_run_id(),
            automation_id: definition.id.clone(),
            trigger,
            status: AutomationRunStatus::Running,
            started_at_ms,
            finished_at_ms: None,
            duration_ms: None,
            session_id: None,
            steps: definition
                .steps
                .iter()
                .map(|step| AutomationRunStep {
                    id: step.id.clone(),
                    kind: step.kind,
                    name: step.name.clone(),
                    status: AutomationStepStatus::Pending,
                    started_at_ms: None,
                    duration_ms: None,
                    output: None,
                    progress: None,
                    error: None,
                })
                .collect(),
            error: None,
        };

        let key = AutomationKey::new(agent_name, automation_id);
        let abort = AbortSignal::new();
        let session_slot = Arc::new(Mutex::new(None));
        self.automation_manager().reserve(
            key.clone(),
            &run.id,
            abort.clone(),
            session_slot.clone(),
        )?;
        if let Err(error) = store.write_run(automation_id, &run) {
            self.automation_manager().finish(&key, &run.id);
            return Err(error);
        }

        let runtime = self.clone();
        let task_run = run.clone();
        let input = input.to_string();
        self.spawn_background(async move {
            runtime
                .execute_automation_run(
                    key,
                    store,
                    definition,
                    agent,
                    workspace,
                    task_run,
                    input,
                    abort,
                    session_slot,
                )
                .await;
        });
        Ok(run)
    }

    #[allow(clippy::too_many_arguments)]
    async fn execute_automation_run(
        &self,
        key: AutomationKey,
        store: AutomationStore,
        definition: AutomationDefinition,
        agent: AgentDefinition,
        workspace: String,
        mut run: AutomationRun,
        input: String,
        abort: AbortSignal,
        session_slot: Arc<Mutex<Option<String>>>,
    ) {
        let _guard = ActiveGuard {
            manager: self.automation_manager().clone(),
            key: key.clone(),
            run_id: run.id.clone(),
        };
        let run_started_at = local_rfc3339(run.started_at_ms);
        let mut outputs: BTreeMap<String, String> = BTreeMap::new();
        let mut prev = input.clone();
        let mut had_failure = false;
        let mut cancelled = false;
        let mut first_error: Option<String> = None;

        for index in 0..definition.steps.len() {
            if abort.is_aborted() {
                cancelled = true;
                mark_remaining(&mut run, index, AutomationStepStatus::Skipped);
                first_error.get_or_insert_with(|| "Automation run cancelled".into());
                break;
            }
            let step = definition.steps[index].clone();
            let step_started = now_millis();
            run.steps[index].started_at_ms = Some(step_started);
            run.steps[index].status = AutomationStepStatus::Running;
            let _ = store.write_run(&definition.id, &run);

            let template = match step.kind {
                StepKind::Agent => step.prompt.as_deref().unwrap_or_default(),
                StepKind::Shell => step.command.as_deref().unwrap_or_default(),
            };
            let context = TemplateContext {
                input: input.clone(),
                prev: prev.clone(),
                steps: outputs.clone(),
                automation_name: definition.name.clone(),
                agent_name: key.agent_name.clone(),
                workspace: workspace.clone(),
                run_started_at: run_started_at.clone(),
            };
            let rendered = match render_template(template, &context) {
                Ok(rendered) => rendered,
                Err(error) => {
                    let message = format!("Cannot render template: {error}");
                    fail_step(&mut run, index, message.clone(), None, step_started);
                    first_error.get_or_insert(message);
                    had_failure = true;
                    if !step.continue_on_error {
                        mark_remaining(&mut run, index + 1, AutomationStepStatus::Skipped);
                        break;
                    }
                    let _ = store.write_run(&definition.id, &run);
                    continue;
                }
            };

            let outcome = match step.kind {
                StepKind::Agent => {
                    self.run_agent_step(
                        &key.agent_name,
                        &agent,
                        &step,
                        &rendered,
                        &abort,
                        &session_slot,
                        &store,
                        &mut run,
                        index,
                    )
                    .await
                }
                StepKind::Shell => {
                    self.run_shell_step(
                        &agent,
                        &step,
                        &rendered,
                        automation_session(&session_slot),
                        &abort,
                    )
                    .await
                }
            };

            let step_finished = now_millis();
            match outcome {
                StepOutcome::Completed { output } => {
                    let output = truncate_output(&output);
                    run.steps[index].status = AutomationStepStatus::Succeeded;
                    finish_run_step(
                        &mut run.steps[index],
                        &output,
                        None,
                        step_started,
                        step_finished,
                    );
                    outputs.insert(step.id.clone(), output.clone());
                    prev = output;
                }
                StepOutcome::Failed { output, error } => {
                    let output = truncate_output(&output);
                    let error = truncate_error(&error);
                    run.steps[index].status = AutomationStepStatus::Failed;
                    finish_run_step(
                        &mut run.steps[index],
                        &output,
                        Some(error.clone()),
                        step_started,
                        step_finished,
                    );
                    // continueOnError: true 时后续步骤可能引用 {{steps.<id>.output}}；
                    // 即使失败输出为空也要注册键，避免模板展开报 UnknownVariable。
                    outputs.insert(step.id.clone(), output.clone());
                    prev = output;
                    first_error.get_or_insert(error);
                    had_failure = true;
                    if !step.continue_on_error {
                        mark_remaining(&mut run, index + 1, AutomationStepStatus::Skipped);
                        let _ = store.write_run(&definition.id, &run);
                        break;
                    }
                }
                StepOutcome::Cancelled { output } => {
                    let output = truncate_output(&output);
                    run.steps[index].status = AutomationStepStatus::Cancelled;
                    finish_run_step(
                        &mut run.steps[index],
                        &output,
                        Some("Automation run cancelled".into()),
                        step_started,
                        step_finished,
                    );
                    if !output.is_empty() {
                        outputs.insert(step.id.clone(), output.clone());
                    }
                    cancelled = true;
                    first_error.get_or_insert_with(|| "Automation run cancelled".into());
                    mark_remaining(&mut run, index + 1, AutomationStepStatus::Skipped);
                    let _ = store.write_run(&definition.id, &run);
                    break;
                }
            }
            let _ = store.write_run(&definition.id, &run);
        }

        let finished_at_ms = now_millis();
        run.status = if cancelled {
            AutomationRunStatus::Cancelled
        } else if had_failure {
            AutomationRunStatus::Failed
        } else {
            AutomationRunStatus::Succeeded
        };
        run.finished_at_ms = Some(finished_at_ms);
        run.duration_ms = Some(finished_at_ms.saturating_sub(run.started_at_ms));
        run.session_id = automation_session(&session_slot);
        if let Some(error) = first_error
            && run.status != AutomationRunStatus::Succeeded
        {
            run.error = Some(error);
        }
        if let Err(error) = store.write_run(&definition.id, &run) {
            eprintln!("pipi: failed to write automation run record: {error}");
        }
        notify_if_needed(self, &key.agent_name, &definition, &run);
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_agent_step(
        &self,
        agent_name: &str,
        agent: &AgentDefinition,
        step: &AutomationStep,
        prompt: &str,
        abort: &AbortSignal,
        session_slot: &Arc<Mutex<Option<String>>>,
        store: &AutomationStore,
        run: &mut AutomationRun,
        step_index: usize,
    ) -> StepOutcome {
        // 预热启用的 MCP 服务器：冷启动（mcp-cache 为空）时等首次握手完成，
        // 避免无人值守第一轮看不到 MCP 工具。
        if agent.mcp_servers.iter().any(|server| server.enabled)
            && let Ok(prepared) = agents::prepare_agent(agent)
            && let Ok((_, resolved_env)) =
                agents::build_tool_context(agent, &prepared, None, abort.clone())
        {
            run.steps[step_index].progress = Some("Connecting MCP servers…".into());
            let _ = store.write_run(&run.automation_id, run);
            self.mcp()
                .ensure_ready(agent, &resolved_env.vars, abort)
                .await;
            if abort.is_aborted() {
                return StepOutcome::Cancelled {
                    output: String::new(),
                };
            }
            run.steps[step_index].progress = None;
        }
        let current = match automation_session(session_slot) {
            Some(session_id) => session_id,
            None => match self.create_session(agent_name) {
                Ok(info) => {
                    set_session_slot(session_slot, Some(info.session_id.clone()));
                    // 立即落盘 session_id，运行中即可从自动化右栏跳转查看实时会话。
                    run.session_id = Some(info.session_id.clone());
                    let _ = store.write_run(&run.automation_id, run);
                    info.session_id
                }
                Err(error) => {
                    return StepOutcome::Failed {
                        output: String::new(),
                        error: format!("Cannot create automation session: {error}"),
                    };
                }
            },
        };
        let (progress_tx, progress_rx) = tokio::sync::mpsc::unbounded_channel();
        let mut progress_rx = Some(progress_rx);
        let agent_fut = self.run_agent_in_session_for_automation(
            agent_name,
            &current,
            prompt,
            abort.clone(),
            Duration::from_secs(step.timeout_seconds),
            Some(progress_tx),
            step.max_subagents,
        );
        tokio::pin!(agent_fut);
        let mut last_flush = Instant::now()
            .checked_sub(PROGRESS_FLUSH_INTERVAL)
            .unwrap_or_else(Instant::now);
        let result = loop {
            tokio::select! {
                outcome = &mut agent_fut => break outcome,
                update = async {
                    match progress_rx.as_mut() {
                        Some(rx) => rx.recv().await,
                        None => std::future::pending().await,
                    }
                } => {
                    let Some(update) = update else {
                        progress_rx = None;
                        continue;
                    };
                    if let Some(summary) = format_progress_line(&update.content) {
                        run.steps[step_index].progress = Some(summary);
                        if last_flush.elapsed() >= PROGRESS_FLUSH_INTERVAL {
                            let _ = store.write_run(&run.automation_id, run);
                            last_flush = Instant::now();
                        }
                    }
                }
            }
        };
        match result {
            Ok(result) => {
                if result.session_id != current {
                    set_session_slot(session_slot, Some(result.session_id.clone()));
                    run.session_id = Some(result.session_id.clone());
                }
                match result.status {
                    AgentRunStatus::Completed => StepOutcome::Completed {
                        output: result.response,
                    },
                    AgentRunStatus::Aborted if abort.is_aborted() => StepOutcome::Cancelled {
                        output: result.response,
                    },
                    AgentRunStatus::Aborted => StepOutcome::Failed {
                        output: result.response,
                        error: "Agent run aborted".into(),
                    },
                    AgentRunStatus::Pending => StepOutcome::Failed {
                        output: result.response,
                        error: "Agent run did not complete".into(),
                    },
                    AgentRunStatus::Failed => StepOutcome::Failed {
                        output: result.response,
                        error: "Agent run failed".into(),
                    },
                }
            }
            Err(_error) if abort.is_aborted() => StepOutcome::Cancelled {
                output: String::new(),
            },
            Err(error) => StepOutcome::Failed {
                output: String::new(),
                error,
            },
        }
    }

    async fn run_shell_step(
        &self,
        agent: &AgentDefinition,
        step: &AutomationStep,
        command: &str,
        session_id: Option<String>,
        abort: &AbortSignal,
    ) -> StepOutcome {
        let prepared = match agents::prepare_agent(agent) {
            Ok(prepared) => prepared,
            Err(error) => {
                return StepOutcome::Failed {
                    output: String::new(),
                    error: format!("Cannot prepare Agent environment: {error}"),
                };
            }
        };
        let (context, _) =
            match agents::build_tool_context(agent, &prepared, session_id, abort.clone()) {
                Ok(context) => context,
                Err(error) => {
                    return StepOutcome::Failed {
                        output: String::new(),
                        error: format!("Cannot prepare Agent environment: {error}"),
                    };
                }
            };

        let (program, args) = shell_invocation(command);
        let mut builder = match pipi_sandbox::tokio_agent_command(
            &context.sandbox_policy(),
            &program,
            args,
            &context.resolved_env,
        ) {
            Ok(builder) => builder,
            Err(error) => {
                return StepOutcome::Failed {
                    output: String::new(),
                    error,
                };
            }
        };
        builder
            .current_dir(&context.workspace)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        #[cfg(unix)]
        builder.process_group(0);

        let mut child = match builder.spawn() {
            Ok(child) => child,
            Err(error) => {
                return StepOutcome::Failed {
                    output: String::new(),
                    error: format!("Cannot spawn automation shell: {error}"),
                };
            }
        };
        let mut stdout = child.stdout.take();
        let mut stderr = child.stderr.take();
        let output = Arc::new(Mutex::new(Vec::<u8>::new()));
        let stdout_task = stdout.take().map(|stdout| {
            let output = output.clone();
            tokio::spawn(read_output(stdout, output))
        });
        let stderr_task = stderr.take().map(|stderr| {
            let output = output.clone();
            tokio::spawn(read_output(stderr, output))
        });

        let status = tokio::select! {
            result = child.wait() => Some(result),
            _ = abort.wait_aborted() => {
                terminate_child(&mut child).await;
                None
            }
            _ = tokio::time::sleep(Duration::from_secs(step.timeout_seconds)) => {
                terminate_child(&mut child).await;
                let _ = child.wait().await;
                drain_readers(stdout_task, stderr_task).await;
                return StepOutcome::Failed {
                    output: take_output(&output),
                    error: format!(
                        "Shell command timed out after {} seconds",
                        step.timeout_seconds
                    ),
                };
            }
        };
        let Some(status) = status else {
            let _ = child.wait().await;
            drain_readers(stdout_task, stderr_task).await;
            return StepOutcome::Cancelled {
                output: take_output(&output),
            };
        };
        drain_readers(stdout_task, stderr_task).await;
        let output = take_output(&output);
        match status {
            Ok(status) if status.success() => StepOutcome::Completed { output },
            Ok(status) => StepOutcome::Failed {
                output,
                error: format!("Shell command exited with {status}"),
            },
            Err(error) => StepOutcome::Failed {
                output,
                error: format!("Cannot wait for automation shell: {error}"),
            },
        }
    }
}

enum StepOutcome {
    Completed { output: String },
    Failed { output: String, error: String },
    Cancelled { output: String },
}

fn finish_run_step(
    step: &mut AutomationRunStep,
    output: &str,
    error: Option<String>,
    started_at_ms: u64,
    finished_at_ms: u64,
) {
    step.duration_ms = Some(finished_at_ms.saturating_sub(started_at_ms));
    step.progress = None;
    if !output.is_empty() {
        step.output = Some(output.to_string());
    }
    step.error = error;
}

fn fail_step(
    run: &mut AutomationRun,
    index: usize,
    error: String,
    output: Option<String>,
    started_at_ms: u64,
) {
    let now = now_millis();
    run.steps[index].status = AutomationStepStatus::Failed;
    run.steps[index].duration_ms = Some(now.saturating_sub(started_at_ms));
    run.steps[index].output = output;
    run.steps[index].progress = None;
    run.steps[index].error = Some(error);
}

fn format_progress_line(content: &[ToolResultContent]) -> Option<String> {
    let raw = content.iter().find_map(|block| match block {
        ToolResultContent::Text { text } => {
            let trimmed = text.trim();
            (!trimmed.is_empty()).then_some(trimmed)
        }
        _ => None,
    })?;
    let line = raw.lines().next().unwrap_or(raw).trim();
    if line.is_empty() {
        return None;
    }
    let normalized = line
        .strip_prefix("Subagent is ")
        .map(|rest| format!("Agent is {rest}"))
        .or_else(|| {
            line.strip_prefix("Subagent ")
                .map(|rest| format!("Agent {rest}"))
        })
        .unwrap_or_else(|| line.to_string());
    Some(
        pipi_protocol::text::truncate_at_char_boundary(&normalized, MAX_PROGRESS_BYTES).to_string(),
    )
}

fn mark_remaining(run: &mut AutomationRun, from: usize, status: AutomationStepStatus) {
    for step in run.steps.iter_mut().skip(from) {
        if !step.status.is_terminal() {
            step.status = status;
        }
    }
}

/// 自动化当前会话 id 的唯一权威（停止路径与后续步骤都只读它）。
fn automation_session(slot: &Arc<Mutex<Option<String>>>) -> Option<String> {
    slot.lock().ok().and_then(|session| session.clone())
}

fn set_session_slot(slot: &Arc<Mutex<Option<String>>>, session_id: Option<String>) {
    if let Ok(mut session) = slot.lock() {
        *session = session_id;
    }
}

fn notify_if_needed(
    runtime: &RuntimeState,
    agent_name: &str,
    definition: &AutomationDefinition,
    run: &AutomationRun,
) {
    use pipi_protocol::automation::NotifyOn;
    let kind = match run.status {
        AutomationRunStatus::Succeeded => NotificationKind::Completed,
        AutomationRunStatus::Failed => NotificationKind::Failed,
        // 用户主动停止不提醒，与普通运行的停止语义一致。
        AutomationRunStatus::Cancelled | AutomationRunStatus::Running => return,
    };
    let allowed = match definition.notify_on {
        NotifyOn::Never => false,
        NotifyOn::Failure => kind == NotificationKind::Failed,
        NotifyOn::Always => true,
    };
    if !allowed {
        return;
    }
    let notice = NotificationEnvelope::automation(
        agent_name,
        &definition.id,
        &definition.name,
        &run.id,
        kind,
    );
    let emitter = runtime.events().emitter();
    emitter(crate::events::RuntimeEvent::Notification(notice));
}

fn shell_invocation(command: &str) -> (String, Vec<String>) {
    #[cfg(windows)]
    {
        let program = std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into());
        (program, vec!["/C".to_string(), command.to_string()])
    }
    #[cfg(not(windows))]
    {
        // 与 Agent 的 bash 工具同一选择：PATH 里的 bash。
        (
            "bash".to_string(),
            vec!["-c".to_string(), command.to_string()],
        )
    }
}

async fn read_output<R>(mut reader: R, output: Arc<Mutex<Vec<u8>>>)
where
    R: tokio::io::AsyncRead + Unpin,
{
    let mut buffer = [0_u8; 8192];
    loop {
        match reader.read(&mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(size) => {
                if let Ok(mut output) = output.lock() {
                    output.extend_from_slice(&buffer[..size]);
                    if output.len() > SHELL_OUTPUT_TAIL_BYTES {
                        let excess = output.len() - SHELL_OUTPUT_TAIL_BYTES;
                        output.drain(..excess);
                    }
                }
            }
        }
    }
}

async fn drain_readers(
    stdout: Option<tokio::task::JoinHandle<()>>,
    stderr: Option<tokio::task::JoinHandle<()>>,
) {
    let _ = tokio::time::timeout(Duration::from_secs(5), async {
        if let Some(task) = stdout {
            let _ = task.await;
        }
        if let Some(task) = stderr {
            let _ = task.await;
        }
    })
    .await;
}

fn take_output(output: &Arc<Mutex<Vec<u8>>>) -> String {
    output
        .lock()
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .unwrap_or_default()
}

async fn terminate_child(child: &mut tokio::process::Child) {
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        let _ = pipi_tools::process::kill_process_group(pid);
    }
    let _ = child.start_kill();
}
