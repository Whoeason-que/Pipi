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
use pipi_venv::agents;

fn step(id: &str, command: &str) -> AutomationStep {
    AutomationStep {
        id: id.into(),
        kind: StepKind::Shell,
        name: id.into(),
        prompt: None,
        command: Some(command.into()),
        timeout_seconds: 30,
        continue_on_error: false,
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
