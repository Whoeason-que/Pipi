//! 自动化运行黑盒回归：保存定义 → 手动运行 Shell 链 → 运行记录 → 停止。
//!
//! 独立测试进程改写 HOME / PIPI_HOME / AV_HOME，写前持 `HOME_LOCK`。只跑 Shell
//! 步骤，不需要 provider；沙箱 helper 已在 `target/debug/pipi-sandbox`。

use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use pipi_core::commands::{
    AutomationListArgs, AutomationRunArgs, AutomationRunReadArgs, AutomationRunsArgs,
    AutomationSaveArgs, AutomationSetEnabledArgs, AutomationStopArgs,
};
use pipi_core::runtime::RuntimeState;
use pipi_core::settings::{ApiMode, ProviderConfig, Settings, save_settings};
use pipi_protocol::automation::{
    AUTOMATION_VERSION, AutomationDefinition, AutomationRunStatus, AutomationStep,
    AutomationStepStatus, AutomationTrigger, NotifyOn, StepKind,
};
use pipi_protocol::{Api, Model};
use pipi_test_support::{HOME_LOCK, set_env_var, temp_dir};
use pipi_prompt::agents;

fn step(id: &str, command: &str) -> AutomationStep {
    AutomationStep {
        id: id.into(),
        kind: StepKind::Shell,
        name: id.into(),
        prompt: None,
        command: Some(command.into()),
        timeout_seconds: 30,
        continue_on_error: false,
        max_subagents: None,
    }
}

fn agent_step(id: &str, prompt: &str) -> AutomationStep {
    AutomationStep {
        id: id.into(),
        kind: StepKind::Agent,
        name: id.into(),
        prompt: Some(prompt.into()),
        command: None,
        timeout_seconds: 30,
        continue_on_error: false,
        max_subagents: None,
    }
}

/// 本地 provider：收到请求后把响应扣住，让 Agent 步骤保持运行，直到测试放行。
struct GatedEndpoint {
    base: String,
    requests: Arc<AtomicUsize>,
    release: Option<mpsc::Sender<()>>,
    stop: Arc<AtomicBool>,
}

impl Drop for GatedEndpoint {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

fn gated_endpoint() -> GatedEndpoint {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    listener.set_nonblocking(true).unwrap();
    let requests = Arc::new(AtomicUsize::new(0));
    let seen = requests.clone();
    let stop = Arc::new(AtomicBool::new(false));
    let done = stop.clone();
    let (release, wait) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        while !done.load(Ordering::Acquire) {
            let Ok((mut stream, _)) = listener.accept() else {
                std::thread::sleep(Duration::from_millis(5));
                continue;
            };
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut headers = Vec::new();
            let mut byte = [0];
            while !headers.ends_with(b"\r\n\r\n") {
                if stream.read_exact(&mut byte).is_err() {
                    break;
                }
                headers.push(byte[0]);
            }
            let size = String::from_utf8_lossy(&headers)
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|value| value.trim().parse::<usize>().ok())
                })
                .unwrap_or(0);
            let mut body = vec![0; size];
            let _ = stream.read_exact(&mut body);
            seen.fetch_add(1, Ordering::Release);
            let _ = wait.recv_timeout(Duration::from_secs(5));
            let body = "data: {\"id\":\"fixture\",\"object\":\"chat.completion.chunk\",\"model\":\"fixture\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"late\"},\"finish_reason\":null}]}\n\ndata: {\"id\":\"fixture\",\"object\":\"chat.completion.chunk\",\"model\":\"fixture\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    GatedEndpoint {
        base,
        requests,
        release: Some(release),
        stop,
    }
}

fn definition(id: &str, steps: Vec<AutomationStep>) -> AutomationDefinition {
    AutomationDefinition {
        version: AUTOMATION_VERSION,
        id: id.into(),
        name: "自动化回归".into(),
        enabled: true,
        trigger: AutomationTrigger::manual(),
        steps,
        notify_on: NotifyOn::Never,
    }
}

fn wait_terminal(
    agent: &str,
    automation: &str,
    run_id: &str,
) -> pipi_protocol::automation::AutomationRun {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let run = pipi_core::commands::automation_run_read(AutomationRunReadArgs {
            agent_name: agent.into(),
            id: automation.into(),
            run_id: run_id.into(),
        })
        .expect("读取运行记录");
        if run.status.is_terminal() {
            return run;
        }
        assert!(
            Instant::now() < deadline,
            "automation run did not finish: {run:?}"
        );
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[test]
fn shell_chain_runs_with_templates_and_records_steps() {
    let _home = HOME_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    let previous = ["HOME", "PIPI_HOME", "AV_HOME"].map(|key| (key, std::env::var_os(key)));
    let home = temp_dir("pipi-automation-runtime");
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    set_env_var("HOME", &home);
    set_env_var("PIPI_HOME", home.join("pipi"));
    set_env_var("AV_HOME", home.join("av"));

    agents::create_agent(
        "automation-shell",
        "自动化 Shell 回归",
        workspace.to_str(),
        None,
        None,
        None,
    )
    .expect("创建测试 Agent");

    let definition = definition(
        "shell-smoke",
        vec![
            step("first", "printf 'hello' > first.txt && printf 'hello'"),
            step(
                "second",
                "printf '%s' '{{steps.first.output}}' > second.txt && cat second.txt",
            ),
        ],
    );
    let revision = pipi_core::commands::automation_save(AutomationSaveArgs {
        agent_name: "automation-shell".into(),
        definition: definition.clone(),
        expected_revision: None,
    })
    .expect("保存定义")
    .revision;
    assert!(revision.starts_with("sha256:"));

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("构建测试运行时");
    let state = RuntimeState::new(runtime.handle().clone());

    let listed = pipi_core::commands::automation_list(
        &state,
        AutomationListArgs {
            agent_name: Some("automation-shell".into()),
        },
    )
    .expect("列出自动化");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].definition.as_ref().unwrap().id, "shell-smoke");

    let run = pipi_core::commands::automation_run(
        &state,
        AutomationRunArgs {
            agent_name: "automation-shell".into(),
            id: "shell-smoke".into(),
            input: None,
        },
    )
    .expect("启动运行");
    assert_eq!(run.status, AutomationRunStatus::Running);

    // 同一自动化第二次启动必须被单飞拒绝。
    let error = pipi_core::commands::automation_run(
        &state,
        AutomationRunArgs {
            agent_name: "automation-shell".into(),
            id: "shell-smoke".into(),
            input: None,
        },
    )
    .unwrap_err();
    assert!(error.contains("already running"), "{error}");

    let finished = wait_terminal("automation-shell", "shell-smoke", &run.id);
    assert_eq!(
        finished.status,
        AutomationRunStatus::Succeeded,
        "{finished:?}"
    );
    assert_eq!(finished.steps.len(), 2);
    assert_eq!(finished.steps[0].status, AutomationStepStatus::Succeeded);
    assert_eq!(finished.steps[1].status, AutomationStepStatus::Succeeded);
    assert_eq!(finished.steps[0].output.as_deref(), Some("hello"));
    assert_eq!(finished.steps[1].output.as_deref(), Some("hello"));
    assert!(finished.duration_ms.is_some());

    assert_eq!(
        std::fs::read_to_string(workspace.join("first.txt")).unwrap(),
        "hello"
    );
    assert_eq!(
        std::fs::read_to_string(workspace.join("second.txt")).unwrap(),
        "hello"
    );

    let runs = pipi_core::commands::automation_runs(AutomationRunsArgs {
        agent_name: "automation-shell".into(),
        id: "shell-smoke".into(),
        limit: Some(5),
    })
    .expect("读取运行历史");
    assert_eq!(runs.len(), 1);

    // 启停仍然走 revision 冲突检测。
    let disabled = pipi_core::commands::automation_set_enabled(AutomationSetEnabledArgs {
        agent_name: "automation-shell".into(),
        id: "shell-smoke".into(),
        enabled: false,
        expected_revision: Some(revision.clone()),
    })
    .expect("停用");
    assert_ne!(disabled.revision, revision);
    let stale = pipi_core::commands::automation_set_enabled(AutomationSetEnabledArgs {
        agent_name: "automation-shell".into(),
        id: "shell-smoke".into(),
        enabled: true,
        expected_revision: Some(revision),
    })
    .unwrap_err();
    assert!(stale.contains("Revision conflict"), "{stale}");

    let _ = std::fs::remove_dir_all(&home);
    for (key, value) in previous {
        match value {
            Some(value) => set_env_var(key, value),
            None => pipi_test_support::remove_env_var(key),
        }
    }
}

#[test]
fn stop_cancels_a_running_shell_step() {
    let _home = HOME_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    let previous = ["HOME", "PIPI_HOME", "AV_HOME"].map(|key| (key, std::env::var_os(key)));
    let home = temp_dir("pipi-automation-stop");
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    set_env_var("HOME", &home);
    set_env_var("PIPI_HOME", home.join("pipi"));
    set_env_var("AV_HOME", home.join("av"));

    agents::create_agent(
        "automation-stop",
        "自动化停止回归",
        workspace.to_str(),
        None,
        None,
        None,
    )
    .expect("创建测试 Agent");
    pipi_core::commands::automation_save(AutomationSaveArgs {
        agent_name: "automation-stop".into(),
        definition: definition("stop-smoke", vec![step("sleep", "sleep 30")]),
        expected_revision: None,
    })
    .expect("保存定义");

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("构建测试运行时");
    let state = RuntimeState::new(runtime.handle().clone());
    let run = pipi_core::commands::automation_run(
        &state,
        AutomationRunArgs {
            agent_name: "automation-stop".into(),
            id: "stop-smoke".into(),
            input: None,
        },
    )
    .expect("启动运行");
    std::thread::sleep(Duration::from_millis(300));
    pipi_core::commands::automation_stop(
        &state,
        AutomationStopArgs {
            agent_name: "automation-stop".into(),
            id: "stop-smoke".into(),
            run_id: Some(run.id.clone()),
        },
    )
    .expect("停止");

    let finished = wait_terminal("automation-stop", "stop-smoke", &run.id);
    assert_eq!(
        finished.status,
        AutomationRunStatus::Cancelled,
        "{finished:?}"
    );
    assert_eq!(
        finished.steps[0].status,
        AutomationStepStatus::Cancelled,
        "{finished:?}"
    );

    let _ = std::fs::remove_dir_all(&home);
    for (key, value) in previous {
        match value {
            Some(value) => set_env_var(key, value),
            None => pipi_test_support::remove_env_var(key),
        }
    }
}

/// Agent 步骤停止：slot 是会话 id 的唯一权威，终态记录必须带上它，且停止后
/// 该会话不再处于运行态。
#[test]
fn stop_reaches_a_running_agent_step_session() {
    let _home = HOME_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    let previous = ["HOME", "PIPI_HOME", "AV_HOME"].map(|key| (key, std::env::var_os(key)));
    let home = temp_dir("pipi-automation-agent-stop");
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    set_env_var("HOME", &home);
    set_env_var("PIPI_HOME", home.join("pipi"));
    set_env_var("AV_HOME", home.join("av"));

    let endpoint = gated_endpoint();
    let model = Model {
        id: "fixture".into(),
        name: "Fixture".into(),
        api: Api::OpenAICompletions,
        base_url: endpoint.base.clone(),
        max_tokens: 256,
        context_window: 0,
        reasoning_effort: None,
    };
    agents::create_agent(
        "automation-agent-stop",
        "自动化 Agent 停止回归",
        workspace.to_str(),
        None,
        Some("fixture"),
        Some(model),
    )
    .expect("创建测试 Agent");
    let mut settings = Settings::default();
    settings.retry.max_attempts = 1;
    settings.providers = vec![ProviderConfig {
        id: "local".into(),
        name: "Local".into(),
        api: Api::OpenAICompletions,
        api_mode: ApiMode::Manual,
        base_url: endpoint.base.clone(),
        env_key: None,
        api_key: Some("fixture-key".into()),
    }];
    save_settings(&settings).expect("保存测试设置");

    pipi_core::commands::automation_save(AutomationSaveArgs {
        agent_name: "automation-agent-stop".into(),
        definition: definition(
            "agent-stop-smoke",
            vec![agent_step("wait", "Answer with one word.")],
        ),
        expected_revision: None,
    })
    .expect("保存定义");

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("构建测试运行时");
    let state = RuntimeState::new(runtime.handle().clone());
    let run = pipi_core::commands::automation_run(
        &state,
        AutomationRunArgs {
            agent_name: "automation-agent-stop".into(),
            id: "agent-stop-smoke".into(),
            input: None,
        },
    )
    .expect("启动运行");

    let deadline = Instant::now() + Duration::from_secs(10);
    while endpoint.requests.load(Ordering::Acquire) == 0 {
        assert!(
            Instant::now() < deadline,
            "agent step never reached the provider"
        );
        std::thread::sleep(Duration::from_millis(10));
    }

    pipi_core::commands::automation_stop(
        &state,
        AutomationStopArgs {
            agent_name: "automation-agent-stop".into(),
            id: "agent-stop-smoke".into(),
            run_id: Some(run.id.clone()),
        },
    )
    .expect("停止");

    let finished = wait_terminal("automation-agent-stop", "agent-stop-smoke", &run.id);
    assert_eq!(
        finished.status,
        AutomationRunStatus::Cancelled,
        "{finished:?}"
    );
    assert_eq!(
        finished.steps[0].status,
        AutomationStepStatus::Cancelled,
        "{finished:?}"
    );
    let session_id = finished
        .session_id
        .clone()
        .expect("the run should record the session from the slot");
    let infos = pipi_core::commands::session_infos(&state).expect("session infos");
    if let Some(info) = infos.iter().find(|info| info.session_id == session_id) {
        assert!(
            !info.running,
            "automation session should be stopped: {info:?}"
        );
    }

    if let Some(release) = endpoint.release.as_ref() {
        let _ = release.send(());
    }
    let _ = std::fs::remove_dir_all(&home);
    for (key, value) in previous {
        match value {
            Some(value) => set_env_var(key, value),
            None => pipi_test_support::remove_env_var(key),
        }
    }
}

/// 脚本化本地 provider：按顺序回放预设 SSE 响应，并记录每次请求正文。
struct ScriptedEndpoint {
    base: String,
    bodies: Arc<std::sync::Mutex<Vec<String>>>,
    stop: Arc<AtomicBool>,
}

impl Drop for ScriptedEndpoint {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

fn scripted_endpoint(responses: Vec<String>) -> ScriptedEndpoint {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    listener.set_nonblocking(true).unwrap();
    let bodies = Arc::new(std::sync::Mutex::new(Vec::new()));
    let recorded = bodies.clone();
    let stop = Arc::new(AtomicBool::new(false));
    let done = stop.clone();
    std::thread::spawn(move || {
        let mut cursor = 0usize;
        while !done.load(Ordering::Acquire) {
            let Ok((mut stream, _)) = listener.accept() else {
                std::thread::sleep(Duration::from_millis(5));
                continue;
            };
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut headers = Vec::new();
            let mut byte = [0];
            while !headers.ends_with(b"\r\n\r\n") {
                if stream.read_exact(&mut byte).is_err() {
                    break;
                }
                headers.push(byte[0]);
            }
            let size = String::from_utf8_lossy(&headers)
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|value| value.trim().parse::<usize>().ok())
                })
                .unwrap_or(0);
            let mut body = vec![0; size];
            let _ = stream.read_exact(&mut body);
            recorded
                .lock()
                .unwrap()
                .push(String::from_utf8_lossy(&body).into_owned());
            let sse = responses
                .get(cursor)
                .cloned()
                .unwrap_or_else(|| sse_text("fallback"));
            cursor += 1;
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{sse}",
                sse.len()
            );
        }
    });
    ScriptedEndpoint { base, bodies, stop }
}

fn sse_text(text: &str) -> String {
    let escaped = serde_json::to_string(text).unwrap();
    format!(
        "data: {{\"id\":\"fixture\",\"object\":\"chat.completion.chunk\",\"model\":\"fixture\",\"choices\":[{{\"index\":0,\"delta\":{{\"role\":\"assistant\",\"content\":{escaped}}},\"finish_reason\":null}}]}}\n\n\
         data: {{\"id\":\"fixture\",\"object\":\"chat.completion.chunk\",\"model\":\"fixture\",\"choices\":[{{\"index\":0,\"delta\":{{}},\"finish_reason\":\"stop\"}}]}}\n\n\
         data: [DONE]\n\n"
    )
}

fn sse_tool_call(call_id: &str, name: &str, arguments: &str) -> String {
    let args = serde_json::to_string(arguments).unwrap();
    format!(
        "data: {{\"id\":\"fixture\",\"object\":\"chat.completion.chunk\",\"model\":\"fixture\",\"choices\":[{{\"index\":0,\"delta\":{{\"role\":\"assistant\",\"tool_calls\":[{{\"index\":0,\"id\":\"{call_id}\",\"type\":\"function\",\"function\":{{\"name\":\"{name}\",\"arguments\":{args}}}}}]}},\"finish_reason\":null}}]}}\n\n\
         data: {{\"id\":\"fixture\",\"object\":\"chat.completion.chunk\",\"model\":\"fixture\",\"choices\":[{{\"index\":0,\"delta\":{{}},\"finish_reason\":\"tool_calls\"}}]}}\n\n\
         data: [DONE]\n\n"
    )
}

/// Shell → Agent → Agent 端到端链路：模板展开、两步 Agent 共享同一会话、
/// 以及 continueOnError 失败步空输出仍可被后续步骤引用。
#[test]
fn shell_to_agent_chain_shares_session_and_handles_empty_failed_output() {
    let _home = HOME_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    let previous = ["HOME", "PIPI_HOME", "AV_HOME"].map(|key| (key, std::env::var_os(key)));
    let home = temp_dir("pipi-automation-e2e");
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    set_env_var("HOME", &home);
    set_env_var("PIPI_HOME", home.join("pipi"));
    set_env_var("AV_HOME", home.join("av"));

    let endpoint = scripted_endpoint(vec![sse_text("plan-ok"), sse_text("final-ok")]);
    let model = Model {
        id: "fixture".into(),
        name: "Fixture".into(),
        api: Api::OpenAICompletions,
        base_url: endpoint.base.clone(),
        max_tokens: 256,
        context_window: 0,
        reasoning_effort: None,
    };
    agents::create_agent(
        "automation-e2e",
        "自动化端到端回归",
        workspace.to_str(),
        None,
        Some("fixture"),
        Some(model),
    )
    .expect("创建测试 Agent");
    let mut settings = Settings::default();
    settings.retry.max_attempts = 1;
    settings.providers = vec![ProviderConfig {
        id: "local".into(),
        name: "Local".into(),
        api: Api::OpenAICompletions,
        api_mode: ApiMode::Manual,
        base_url: endpoint.base.clone(),
        env_key: None,
        api_key: Some("fixture-key".into()),
    }];
    save_settings(&settings).expect("保存测试设置");

    let mut failing = step("probe", "exit 1");
    failing.continue_on_error = true;
    pipi_core::commands::automation_save(AutomationSaveArgs {
        agent_name: "automation-e2e".into(),
        definition: definition(
            "shell-agent-chain",
            vec![
                step("backup", "printf 'snapshot-01'"),
                failing,
                agent_step(
                    "plan",
                    "backup={{steps.backup.output}} probe={{steps.probe.output}}",
                ),
                agent_step("wrap", "prev={{prev}}"),
            ],
        ),
        expected_revision: None,
    })
    .expect("保存定义");

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("构建测试运行时");
    let state = RuntimeState::new(runtime.handle().clone());
    let run = pipi_core::commands::automation_run(
        &state,
        AutomationRunArgs {
            agent_name: "automation-e2e".into(),
            id: "shell-agent-chain".into(),
            input: None,
        },
    )
    .expect("启动运行");

    let finished = wait_terminal("automation-e2e", "shell-agent-chain", &run.id);
    // probe 失败但 continueOnError=true：后续两步仍执行，整次运行记 Failed。
    assert_eq!(finished.status, AutomationRunStatus::Failed, "{finished:?}");
    assert_eq!(finished.steps[0].status, AutomationStepStatus::Succeeded);
    assert_eq!(finished.steps[1].status, AutomationStepStatus::Failed);
    assert_eq!(finished.steps[2].status, AutomationStepStatus::Succeeded);
    assert_eq!(finished.steps[2].output.as_deref(), Some("plan-ok"));
    assert_eq!(finished.steps[3].status, AutomationStepStatus::Succeeded);
    assert_eq!(finished.steps[3].output.as_deref(), Some("final-ok"));
    let session_id = finished
        .session_id
        .as_deref()
        .expect("agent steps must record shared session id");
    let sessions = pipi_core::commands::list_sessions(
        &state,
        pipi_core::commands::ListSessionsArgs {
            agent_name: "automation-e2e".into(),
            archived: None,
        },
    )
    .expect("列出会话");
    assert_eq!(sessions.len(), 1, "both agent steps must share one session");
    assert_eq!(sessions[0].id, session_id);
    let requests = endpoint.bodies.lock().unwrap().clone();
    assert_eq!(requests.len(), 2);
    assert!(
        requests[0].contains("backup=snapshot-01 probe="),
        "first agent turn must see shell outputs: {}",
        requests[0]
    );
    assert!(
        requests[1].contains("prev=plan-ok"),
        "second agent turn must see previous output: {}",
        requests[1]
    );

    let _ = std::fs::remove_dir_all(&home);
    for (key, value) in previous {
        match value {
            Some(value) => set_env_var(key, value),
            None => pipi_test_support::remove_env_var(key),
        }
    }
}

/// maxSubagents 硬上限：Captain 在一步里调用超过上限的 run_agent 时，超限调用
/// 被运行时拒绝，已有子运行结果不受影响。
#[test]
fn agent_step_enforces_max_subagents_cap() {
    let _home = HOME_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    let previous = ["HOME", "PIPI_HOME", "AV_HOME"].map(|key| (key, std::env::var_os(key)));
    let home = temp_dir("pipi-automation-subagent-cap");
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    set_env_var("HOME", &home);
    set_env_var("PIPI_HOME", home.join("pipi"));
    set_env_var("AV_HOME", home.join("av"));

    let call1 = serde_json::json!({
        "instructions": "You are worker 1.",
        "prompt": "do part 1",
        "tools": ["read"]
    })
    .to_string();
    let call2 = serde_json::json!({
        "instructions": "You are worker 2.",
        "prompt": "do part 2",
        "tools": ["read"]
    })
    .to_string();
    let endpoint = scripted_endpoint(vec![
        // Turn 1 (Captain): dispatch first subagent
        sse_tool_call("c1", "run_agent", &call1),
        // Subagent 1 response
        sse_text("worker-1-done"),
        // Turn 2 (Captain): try dispatching second subagent (should be blocked by maxSubagents=1)
        sse_tool_call("c2", "run_agent", &call2),
        // Turn 3 (Captain): wrap up after seeing limit error
        sse_text("captain-summary"),
    ]);
    let model = Model {
        id: "fixture".into(),
        name: "Fixture".into(),
        api: Api::OpenAICompletions,
        base_url: endpoint.base.clone(),
        max_tokens: 256,
        context_window: 0,
        reasoning_effort: None,
    };
    agents::create_agent(
        "automation-captain",
        "Captain 回归",
        workspace.to_str(),
        Some(pipi_protocol::permissions::PermissionsConfig {
            tools: vec!["read".into(), "run_agent".into(), "read_agent".into()],
            sandbox: pipi_protocol::permissions::SandboxMode::WorkspaceWrite,
        }),
        Some("fixture"),
        Some(model),
    )
    .expect("创建测试 Agent");
    let mut settings = Settings::default();
    settings.retry.max_attempts = 1;
    settings.providers = vec![ProviderConfig {
        id: "local".into(),
        name: "Local".into(),
        api: Api::OpenAICompletions,
        api_mode: ApiMode::Manual,
        base_url: endpoint.base.clone(),
        env_key: None,
        api_key: Some("fixture-key".into()),
    }];
    save_settings(&settings).expect("保存测试设置");

    let mut captain_step = agent_step("captain", "Delegate work");
    captain_step.max_subagents = Some(1);
    pipi_core::commands::automation_save(AutomationSaveArgs {
        agent_name: "automation-captain".into(),
        definition: definition("captain-cap", vec![captain_step]),
        expected_revision: None,
    })
    .expect("保存定义");

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("构建测试运行时");
    let state = RuntimeState::new(runtime.handle().clone());
    let run = pipi_core::commands::automation_run(
        &state,
        AutomationRunArgs {
            agent_name: "automation-captain".into(),
            id: "captain-cap".into(),
            input: None,
        },
    )
    .expect("启动运行");

    let finished = wait_terminal("automation-captain", "captain-cap", &run.id);
    assert_eq!(
        finished.status,
        AutomationRunStatus::Succeeded,
        "{finished:?}"
    );
    assert_eq!(
        finished.steps[0].output.as_deref(),
        Some("captain-summary")
    );
    let requests = endpoint.bodies.lock().unwrap().clone();
    assert_eq!(
        requests.len(),
        4,
        "second subagent must be rejected before calling provider"
    );
    assert!(
        requests[3].contains("Subagent call limit reached (1/1)"),
        "captain must see the cap error: {}",
        requests[3]
    );

    let _ = std::fs::remove_dir_all(&home);
    for (key, value) in previous {
        match value {
            Some(value) => set_env_var(key, value),
            None => pipi_test_support::remove_env_var(key),
        }
    }
}

/// 宿主重启后回收遗留的 `running` 记录，不留僵尸运行态。
#[test]
fn reconcile_stale_automations_recovers_orphaned_runs() {
    let _home = HOME_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    let previous = ["HOME", "PIPI_HOME", "AV_HOME"].map(|key| (key, std::env::var_os(key)));
    let home = temp_dir("pipi-automation-startup-reconcile");
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    set_env_var("HOME", &home);
    set_env_var("PIPI_HOME", home.join("pipi"));
    set_env_var("AV_HOME", home.join("av"));

    agents::create_agent(
        "automation-reconcile",
        "启动回收回归",
        workspace.to_str(),
        None,
        None,
        None,
    )
    .expect("创建测试 Agent");
    pipi_core::commands::automation_save(AutomationSaveArgs {
        agent_name: "automation-reconcile".into(),
        definition: definition("orphan", vec![step("s1", "true")]),
        expected_revision: None,
    })
    .expect("保存定义");

    // 模拟崩溃前落下的 running 记录。
    let run_path = agents::agent_dir("automation-reconcile")
        .unwrap()
        .join("automations/orphan/runs/1700000000001-deadbeef.json");
    std::fs::create_dir_all(run_path.parent().unwrap()).unwrap();
    std::fs::write(
        &run_path,
        serde_json::to_vec_pretty(&pipi_protocol::automation::AutomationRun {
            id: "1700000000001-deadbeef".into(),
            automation_id: "orphan".into(),
            trigger: pipi_protocol::automation::AutomationRunTrigger::Schedule,
            status: AutomationRunStatus::Running,
            started_at_ms: 1_700_000_000_001,
            finished_at_ms: None,
            duration_ms: None,
            session_id: None,
            steps: vec![pipi_protocol::automation::AutomationRunStep {
                id: "s1".into(),
                kind: StepKind::Shell,
                name: "s1".into(),
                status: AutomationStepStatus::Running,
                started_at_ms: Some(1_700_000_000_001),
                duration_ms: None,
                output: None,
                progress: None,
                error: None,
            }],
            error: None,
        })
        .unwrap(),
    )
    .unwrap();

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("构建测试运行时");
    let state = RuntimeState::new(runtime.handle().clone());
    assert_eq!(state.reconcile_stale_automations(), 1);
    let recovered = pipi_core::commands::automation_run_read(AutomationRunReadArgs {
        agent_name: "automation-reconcile".into(),
        id: "orphan".into(),
        run_id: "1700000000001-deadbeef".into(),
    })
    .expect("读取恢复记录");
    assert_eq!(recovered.status, AutomationRunStatus::Failed);
    assert_eq!(recovered.steps[0].status, AutomationStepStatus::Cancelled);

    let _ = std::fs::remove_dir_all(&home);
    for (key, value) in previous {
        match value {
            Some(value) => set_env_var(key, value),
            None => pipi_test_support::remove_env_var(key),
        }
    }
}
