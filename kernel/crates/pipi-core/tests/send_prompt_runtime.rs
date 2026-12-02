//! 回归：桌面壳的 Tauri command 跑在 GTK 主线程上，那里没有 reactor。
//!
//! 用户可见的故障形态是「一发消息整个应用就 abort」：`RuntimeState::send_prompt`
//! 里若直接 `tokio::spawn`，在没有运行时上下文的线程上会 panic，而 panic 发生在
//! 主线程上 → 进程直接中止（there is no reactor running / panic_cannot_unwind）。
//! 核心必须把这一轮 spawn 到宿主注入的运行时上。
//!
//! 所以这个集成测试**故意不在 `block_on` 里调用** —— 与桌面壳的调用形态一致。
//! 它跑在独立的测试进程里并改写 HOME（写前持 `pipi_test_support::HOME_LOCK`），
//! 因此不会和其它用例争 `~/.pipi`。

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pipi_core::events::{EventEmitter, RuntimeEvent};
use pipi_core::runtime::RuntimeState;
use pipi_core::settings::{ApiMode, ProviderConfig, Settings, Theme, save_settings};
use pipi_protocol::{Api, Message, Model};
use pipi_prompt::agents;

#[test]
fn send_prompt_runs_without_an_ambient_reactor() {
    let _home = pipi_test_support::HOME_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    // 独立 HOME：绝不碰用户真实的 ~/.pipi
    let home = std::env::temp_dir().join(format!("pipi-spawn-regression-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(&home).expect("创建临时 HOME");
    // 调用方必须持有 pipi_test_support::HOME_LOCK（见用例开头）
    pipi_test_support::set_env_var("HOME", &home);

    // 端点指向必然拒绝连接的本地端口：这一轮只需「被调度并产生事件」，不碰真网络
    let model = Model {
        id: "regression-model".into(),
        name: "Regression Model".into(),
        api: Api::OpenAICompletions,
        base_url: "http://127.0.0.1:1/v1".into(),
        max_tokens: 512,
        context_window: 8192,
        reasoning_effort: None,
    };
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    agents::create_agent(
        "spawn-regression",
        "运行时注入回归",
        workspace.to_str(),
        None,
        Some("regression-model"),
        Some(model),
    )
    .expect("播种测试 Agent");

    let settings = Settings {
        notifications: Default::default(),
        theme: Theme::Dark,
        providers: vec![ProviderConfig {
            id: "local-refusing".into(),
            name: "Local Refusing Endpoint".into(),
            api: Api::OpenAICompletions,
            api_mode: ApiMode::Auto,
            base_url: "http://127.0.0.1:1/v1".into(),
            env_key: None,
            api_key: Some("test-key".into()),
        }],
        default_provider_id: None,
        compaction: Default::default(),
        retry: Default::default(),
    };
    save_settings(&settings).expect("写入测试设置");

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .expect("构建注入运行时");
    let state = RuntimeState::new(runtime.handle().clone());

    // 事件名 + 第一个带身份的载荷里的 sessionId（核对返回值与事件指向同一条会话）
    type SeenEvent = (&'static str, Option<String>);
    let events: Arc<Mutex<Vec<SeenEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let sink: EventEmitter = {
        let events = events.clone();
        Arc::new(move |event: RuntimeEvent| {
            let (name, session_id) = match event {
                RuntimeEvent::AgentEvent(payload) => {
                    ("agent-event", Some(payload.session_id.clone()))
                }
                RuntimeEvent::SessionStats(_) => ("session-stats", None),
                RuntimeEvent::SessionError(_) => ("session-error", None),
                RuntimeEvent::SessionSwitched(_) => ("session-switched", None),
                RuntimeEvent::PromptQueue(_) => ("prompt-queue", None),
                RuntimeEvent::SessionChanged(_) => ("session-changed", None),
                RuntimeEvent::SessionQuestions(_) => ("session-questions", None),
                RuntimeEvent::SessionApproval(_) => ("session-approval", None),
                RuntimeEvent::SessionPermission(_) => ("session-permission", None),
                RuntimeEvent::Notification(payload) => ("notification", Some(payload.session_id)),
            };
            events.lock().unwrap().push((name, session_id));
        })
    };

    // 关键断言点：在测试线程（没有 reactor）上调用，等价于桌面壳的 Tauri command。
    // 修复前这一行会 panic（there is no reactor running）并中止整个测试进程。
    let info = state
        .send_prompt("spawn-regression", None, "hello", None, sink)
        .expect("send_prompt 应把这一轮交给注入的运行时，而不是要求调用线程自带 reactor");
    // 返回值是权威身份：新会话的 id 与 running 在起跑前就已确定
    assert!(info.running, "返回的会话信息应反映这一轮已经起跑");
    assert!(!info.session_id.is_empty(), "新会话必须有 id");

    // 再证明这一轮真的被注入的运行时调度执行了（而不是静默丢失）
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline && events.lock().unwrap().is_empty() {
        std::thread::sleep(Duration::from_millis(20));
    }
    let seen = events.lock().unwrap().clone();
    assert!(
        seen.iter().any(|(name, _)| *name == "agent-event"),
        "这一轮没有在注入的运行时上真正启动：{seen:?}"
    );
    let first_event_session = seen.iter().find_map(|(_, session_id)| session_id.clone());
    assert_eq!(
        Some(info.session_id.clone()),
        first_event_session,
        "返回值与第一个带身份的宿主事件必须指向同一条会话"
    );

    let _ = std::fs::remove_dir_all(&home);
}

/// 一次性子运行（首条 `SubagentRun` 标记）的会话只能被 read_agent 读取：
/// send_prompt 必须拒绝续跑——续跑会按调用者完整定义装配工具（含组合工具），
/// 破坏「子运行不递归委派」。只读访问（打开 / 列表）不受影响。
#[test]
fn send_prompt_rejects_one_off_subagent_sessions() {
    use pipi_protocol::session::SessionRepo;

    let _home_guard = pipi_test_support::HOME_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let home = std::env::temp_dir().join(format!("pipi-send-guard-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(&home).expect("创建临时 HOME");
    pipi_test_support::set_env_var("HOME", &home);

    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    agents::create_agent(
        "guard-test",
        "子会话守卫回归",
        workspace.to_str(),
        None,
        None,
        None,
    )
    .expect("播种测试 Agent");

    // 手工造一条一次性子运行：首条 SubagentRun 标记 + 一条用户消息
    let definition = agents::load_agent("guard-test").unwrap();
    let agent_dir = definition
        .sessions_dir()
        .expect("sessions dir")
        .parent()
        .expect("agent dir")
        .to_path_buf();
    let repo = pipi_session::GitSessionRepo::new(agent_dir.join("sessions.git"));
    let mut log = repo
        .create_subagent("parent-session")
        .expect("创建 child 会话");
    log
        .append_subagent_run("guard-test", "parent-session")
        .expect("写入子运行标记");
    log
        .append_message(&Message::user_text("scan files"))
        .expect("写入子任务消息");
    // 载体是缓冲写：不 commit_point 分支 ref 就不存在
    log.commit_point().expect("提交 child 会话");
    let child_id = log.session_id().to_string();
    drop(log);

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .expect("构建注入运行时");
    let state = RuntimeState::new(runtime.handle().clone());
    let sink: EventEmitter = Arc::new(|_| {});

    let error = state
        .send_prompt("guard-test", Some(&child_id), "continue", None, sink)
        .expect_err("对一次性子会话发轮必须被拒绝");
    assert!(
        error.contains("One-off subagent sessions cannot be resumed"),
        "{error}"
    );

    // 只读路径不受守卫影响：子会话照常出现在父名下的子运行列表里
    let summaries = pipi_core::runtime::list_subagent_sessions("guard-test", "parent-session")
        .expect("只读列表不受守卫影响");
    let child = summaries
        .iter()
        .find(|session| session.id == child_id)
        .expect("child 会话应仍在列表里");
    assert_eq!(child.parent_session_id.as_deref(), Some("parent-session"));

    let _ = std::fs::remove_dir_all(&home);
}
