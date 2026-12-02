//! 强退恢复的产品闭环：journal 留存的会话在打开时被内核补写中断终态，
//! `resume_session` 以固定提示词续跑一轮并关闭「继续」入口。
//!
//! 与 `send_prompt_runtime.rs` 同一调用形态：测试线程没有 reactor，
//! RuntimeState 把这一轮交给注入的运行时（桌面壳就是这么调用的）。
//! 栽种中断现场用真实 git 载体：append 即落 journal，**不调用 commit_point**
//! —— 重开时 `GitSessionRepo::open` 从 journal 恢复，等价于 kill -9 之后的磁盘状态。

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pipi_core::events::{EventEmitter, RuntimeEvent};
use pipi_core::runtime::RuntimeState;
use pipi_core::settings::{ApiMode, ProviderConfig, Settings, Theme, save_settings};
use pipi_protocol::session::SessionRepo;
use pipi_protocol::{Api, Message, Model};
use pipi_session::GitSessionRepo;
use pipi_prompt::agents;

const AGENT: &str = "resume-regression";

fn seed_agent(home: &std::path::Path) {
    let model = Model {
        id: "resume-model".into(),
        name: "Resume Model".into(),
        api: Api::OpenAICompletions,
        base_url: "http://127.0.0.1:1/v1".into(),
        max_tokens: 512,
        context_window: 8192,
        reasoning_effort: None,
    };
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    agents::create_agent(
        AGENT,
        "强退恢复回归",
        workspace.to_str(),
        None,
        Some("resume-model"),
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
}

/// 栽种一条会话。`interrupted=false` 时提交收尾（健康会话）；
/// `interrupted=true` 时会话创建即提交（真实路径：空会话也要在列表里可见）、
/// 之后留 journal 不提交（等价强退后的磁盘状态）。
fn plant_session(home: &std::path::Path, text: &str, interrupted: bool) -> String {
    let repo = GitSessionRepo::new(home.join(".pipi/agents").join(AGENT).join("sessions.git"));
    let mut log = repo.create().unwrap();
    let id = log.session_id().to_string();
    // 真实路径里 create_session 命令当场提交空会话；分支不存在时 open 直接报
    // "Session does not exist"，所以两种情形都先有这个首提交。
    log.commit_point().unwrap();
    log.append_message(&Message::user_text(text)).unwrap();
    if interrupted {
        log.checkpoint_partial(&Message::assistant_text("partial answer", "mock"))
            .unwrap();
    } else {
        log.commit_point().unwrap();
    }
    drop(log);
    id
}

#[test]
fn resume_continues_an_interrupted_session_and_closes_the_entry() {
    let _home_guard = pipi_test_support::HOME_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let home = std::env::temp_dir().join(format!("pipi-resume-runtime-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(&home).expect("创建临时 HOME");
    pipi_test_support::set_env_var("HOME", &home);
    seed_agent(&home);

    let interrupted_id = plant_session(&home, "work in progress", true);
    let healthy_id = plant_session(&home, "already settled", false);

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .expect("构建注入运行时");
    let state = RuntimeState::new(runtime.handle().clone());
    let events: Arc<Mutex<Vec<&'static str>>> = Arc::new(Mutex::new(Vec::new()));
    let sink: EventEmitter = {
        let events = events.clone();
        Arc::new(move |event: RuntimeEvent| {
            let name = match event {
                RuntimeEvent::AgentEvent(_) => "agent-event",
                RuntimeEvent::SessionError(_) => "session-error",
                RuntimeEvent::SessionStats(_) => "session-stats",
                RuntimeEvent::SessionSwitched(_) => "session-switched",
                RuntimeEvent::PromptQueue(_) => "prompt-queue",
                RuntimeEvent::SessionChanged(_) => "session-changed",
                RuntimeEvent::SessionQuestions(_) => "session-questions",
                RuntimeEvent::SessionApproval(_) => "session-approval",
                RuntimeEvent::SessionPermission(_) => "session-permission",
                RuntimeEvent::Notification(_) => "notification",
            };
            events.lock().unwrap().push(name);
        })
    };

    // 健康会话：打开后没有继续入口，resume 被守卫拒绝。
    state.open_session(AGENT, &healthy_id).unwrap();
    let healthy = state.session_info(AGENT, &healthy_id).unwrap().unwrap();
    assert!(!healthy.resume_available, "健康会话不得提供继续入口");
    let error = state
        .resume_session(AGENT, &healthy_id, sink.clone())
        .expect_err("没有中断终态的会话必须拒绝续跑");
    assert!(
        error.contains("Nothing to resume"),
        "守卫文案应说明原因: {error}"
    );

    // 中断会话：打开时内核从 journal 恢复并补写中断终态。
    let snapshot = state.open_session(AGENT, &interrupted_id).unwrap();
    assert!(
        snapshot.info.resume_available,
        "打开强退现场必须提供继续入口"
    );

    // 续跑 = 普通一轮：返回权威身份，事件在注入的运行时上真正起跑。
    let info = state
        .resume_session(AGENT, &interrupted_id, sink)
        .expect("续跑应被调度执行");
    assert!(info.running, "返回的会话信息应反映这一轮已经起跑");
    assert_eq!(info.session_id, interrupted_id);
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline && events.lock().unwrap().is_empty() {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(
        events.lock().unwrap().contains(&"agent-event"),
        "续跑没有真正启动: {:?}",
        events.lock().unwrap().clone()
    );

    // 预约即关闭入口：起跑后 session_info 不再提供「继续」。
    let info = state.session_info(AGENT, &interrupted_id).unwrap().unwrap();
    assert!(!info.resume_available, "续跑起跑后入口必须关闭");

    let _ = std::fs::remove_dir_all(&home);
}
