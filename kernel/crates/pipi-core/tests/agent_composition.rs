//! Agent 组合最小闭环：结构化创建 → 独立运行 → 从 JSONL 重读输出。
//!
//! 本集成测试在自己的进程中改写 HOME（写前持 `pipi_test_support::HOME_LOCK`），
//! 不接触用户真实的 ~/.pipi。模型端点指向本地 mock（必然拒绝连接或按剧本回放），
//! 不依赖外网。
#![allow(clippy::await_holding_lock)] // HOME_LOCK 必须覆盖整个异步测试

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use pipi_core::background::BackgroundTaskManager;
use pipi_core::events::RuntimeEvent;
use pipi_core::runtime::RuntimeChildRunner;
use pipi_core::runtime::RuntimeState;
use pipi_core::settings::{ApiMode, ProviderConfig, Settings, Theme, save_settings};
use pipi_core::tools::agent::{
    AgentRunResult, AgentRunStatus, AgentRunner, ChildProgressTx, ReadAgentTool, RunAgentTool,
};
use pipi_core::tools::background::{
    BackgroundTaskOwner, BackgroundTaskQuery, BackgroundTaskService,
};
use pipi_protocol::permissions::{PermissionsConfig, SandboxMode};
use pipi_protocol::session::SessionRepo;
use pipi_protocol::tools::{AgentTool, ToolContext};
use pipi_protocol::{AbortSignal, Api, BackgroundTaskStatus, Message, Model, ToolResultContent};
use serde_json::json;

/// 该 Agent 当前打开的会话 id（测试里一般只有一条）。
fn open_session_id(state: &RuntimeState, agent_name: &str) -> String {
    state
        .session_infos()
        .expect("读取会话列表")
        .into_iter()
        .find(|info| info.agent_name == agent_name)
        .unwrap_or_else(|| panic!("{agent_name} 应当有打开的会话"))
        .session_id
}

/// 该 Agent 是否有一条会话正在跑。
fn any_session_running(state: &RuntimeState, agent_name: &str) -> bool {
    state
        .session_infos()
        .expect("读取会话列表")
        .iter()
        .any(|info| info.agent_name == agent_name && info.running)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn create_run_and_read_agent_output() {
    let _home_guard = pipi_test_support::HOME_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let home = std::env::temp_dir().join(format!(
        "pipi-agent-composition-{}-{}",
        std::process::id(),
        pipi_protocol::new_id()
    ));
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    pipi_test_support::set_env_var("HOME", &home);

    let model = Model {
        id: "composition-model".into(),
        name: "Composition Model".into(),
        api: Api::OpenAICompletions,
        base_url: "http://127.0.0.1:1/v1".into(),
        max_tokens: 512,
        context_window: 8192,
        reasoning_effort: None,
    };
    save_settings(&Settings {
        notifications: Default::default(),
        theme: Theme::Dark,
        providers: vec![ProviderConfig {
            id: "local-refusing".into(),
            name: "Local Refusing Endpoint".into(),
            api: Api::OpenAICompletions,
            api_mode: ApiMode::Auto,
            base_url: model.base_url.clone(),
            env_key: None,
            api_key: Some("test-key".into()),
        }],
        default_provider_id: None,
        compaction: Default::default(),
        retry: Default::default(),
    })
    .unwrap();

    let permissions = PermissionsConfig {
        tools: vec![
            "read".into(),
            "run_agent".into(),
            "read_agent".into(),
            "submit_background_task".into(),
            "query_background_tasks".into(),
            "manage_background_task".into(),
        ],
        sandbox: SandboxMode::WorkspaceWrite,
    };
    let context = ToolContext {
        workspace: std::fs::canonicalize(&workspace).unwrap(),
        memory_dir: None,
        notebook_path: None,
        read_roots: Vec::new(),
        permissions: Arc::new(permissions),
        sandbox: SandboxMode::WorkspaceWrite,
        sandbox_policy_override: None,
        resolved_env: Arc::new(BTreeMap::new()),
        abort: AbortSignal::new(),
    };

    // 模型面不再有 create_agent 工具（2026-11-21 退役）：持久 Agent 一律由
    // 用户/registry 创建，模型只能 run_agent 引用。这里走 registry 造出同一
    // 形态的 Agent，验证「创建 → 独立运行 → 重读输出」闭环不受影响。
    let created = pipi_prompt::agents::create_agent_with_instructions(
        "composition-worker",
        "A test worker",
        Some(workspace.to_str().unwrap()),
        Some(PermissionsConfig {
            tools: vec!["read".into()],
            sandbox: SandboxMode::WorkspaceWrite,
        }),
        Some(&model.id),
        Some(model.clone()),
        Some("Return a concise result."),
        true,
    )
    .unwrap();
    assert!(created.subagent);
    let definition = pipi_prompt::agents::load_agent("composition-worker").unwrap();
    assert_eq!(definition.permissions.tools, vec!["read"]);
    assert_eq!(definition.workspace.as_deref(), workspace.to_str());
    let instructions =
        std::fs::read_to_string(home.join(".pipi/agents/composition-worker/harness/AGENTS.md"))
            .unwrap();
    assert!(instructions.contains("Return a concise result."));

    // 基础 registry 有意忽略目标配置中的 Agent 组合工具；child 深度固定为 1.
    let child_registry = pipi_tools::builtin_registry(&context);
    let child_tools: Vec<String> = child_registry
        .wire_tools()
        .into_iter()
        .map(|tool| tool.name)
        .collect();
    assert!(child_tools.iter().any(|name| name == "read"));
    assert!(!child_tools.iter().any(|name| name == "run_agent"));

    let run = pipi_core::runtime::run_agent_once(
        "composition-worker",
        "Return a result",
        AbortSignal::new(),
    )
    .await
    .unwrap();
    assert_eq!(run.status, AgentRunStatus::Failed);
    assert!(!run.response.is_empty());

    let read = ReadAgentTool
        .execute(
            &context,
            &json!({
                "name": "composition-worker",
                "sessionId": run.session_id
            }),
            &|_| {},
        )
        .await
        .unwrap();
    let details = read.details.unwrap();
    assert_eq!(details["agentName"], "composition-worker");
    assert_eq!(details["status"], "failed");
    assert_eq!(details["response"], run.response);

    // 即使目标 Agent 尚未配置模型，启动失败也必须落成可读取的 failed 输出，
    // 不能留下一个遮住旧结果的空 session。
    let manual_definition = pipi_prompt::agents::create_agent(
        "unconfigured-worker",
        "A worker without a model",
        Some(workspace.to_str().unwrap()),
        Some(PermissionsConfig {
            tools: vec!["read".into()],
            sandbox: SandboxMode::WorkspaceWrite,
        }),
        None,
        None,
    )
    .unwrap();
    assert!(!manual_definition.subagent);
    let setup_failure = pipi_core::runtime::run_agent_once(
        "unconfigured-worker",
        "This input should remain readable",
        AbortSignal::new(),
    )
    .await
    .unwrap();
    assert_eq!(setup_failure.status, AgentRunStatus::Failed);
    assert!(
        setup_failure
            .response
            .contains("no default model configured")
            || setup_failure.response.contains("default model")
            || setup_failure.response.contains("还未配置默认模型")
    );

    let reread_setup_failure = ReadAgentTool
        .execute(
            &context,
            &json!({
                "name": "unconfigured-worker",
                "sessionId": setup_failure.session_id
            }),
            &|_| {},
        )
        .await
        .unwrap();
    assert_eq!(reread_setup_failure.details.unwrap()["status"], "failed");

    let _ = std::fs::remove_dir_all(home);
}

// ============ 端到端：真实协议栈下父 Agent 调用子 Agent ============
//
// 本地 OpenAI 兼容 mock（rig 的 HTTP/SSE 栈原样参与），按请求序号回放：
//   req1: 父第 1 轮 → tool_call run_agent(mock-worker, background=false)
//   req2: 子第 1 轮 → 文本「子任务完成：42」
//   req3: 父第 2 轮 → 文本「最终：42」
// 验证 run_agent 工具把子输出作为 toolResult 交回父循环、子 JSONL 完整落盘、
// read_agent 能重读。

/// OpenAI 流式文本回合的 SSE 响应体。
fn sse_text(text: &str) -> String {
    let start = json!({
        "id": "chatcmpl-mock",
        "object": "chat.completion.chunk",
        "model": "mock",
        "choices": [{"index": 0, "delta": {"role": "assistant", "content": text}, "finish_reason": null}]
    });
    let end = json!({
        "id": "chatcmpl-mock",
        "object": "chat.completion.chunk",
        "model": "mock",
        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]
    });
    format!("data: {start}\n\ndata: {end}\n\ndata: [DONE]\n\n")
}

/// OpenAI 流式工具调用回合的 SSE 响应体（参数整体放在一个 chunk 里）。
fn sse_tool_call(name: &str, args: &serde_json::Value) -> String {
    let start = json!({
        "id": "chatcmpl-mock",
        "object": "chat.completion.chunk",
        "model": "mock",
        "choices": [{"index": 0, "delta": {"role": "assistant", "tool_calls": [{
            "index": 0, "id": "call-1", "type": "function",
            "function": {"name": name, "arguments": args.to_string()}
        }]}, "finish_reason": null}]
    });
    let end = json!({
        "id": "chatcmpl-mock",
        "object": "chat.completion.chunk",
        "model": "mock",
        "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]
    });
    format!("data: {start}\n\ndata: {end}\n\ndata: [DONE]\n\n")
}

fn http_response(body: &str) -> String {
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

/// 读取一个 HTTP 请求（丢弃内容，只保证响应前把 body 读完）。
fn drain_http_request(stream: &mut std::net::TcpStream) {
    use std::io::Read;
    let mut buffer = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        match stream.read(&mut byte) {
            Ok(1) => {
                buffer.push(byte[0]);
                if buffer.ends_with(b"\r\n\r\n") {
                    break;
                }
            }
            _ => return,
        }
    }
    let headers = String::from_utf8_lossy(&buffer).to_ascii_lowercase();
    let content_length = headers
        .lines()
        .find_map(|line| line.strip_prefix("content-length:"))
        .and_then(|value| value.trim().parse::<usize>().ok())
        .unwrap_or(0);
    let mut remaining = vec![0u8; content_length];
    let _ = stream.read_exact(&mut remaining);
}

/// 按请求序号回放剧本的本地 mock；返回（地址，请求计数）。
fn spawn_scripted_mock(script: Vec<String>) -> (std::net::SocketAddr, Arc<AtomicUsize>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    spawn_scripted_mock_on(listener, script)
}

/// 在已绑定的 listener 上启动剧本 mock；调用方可以先用地址创建 Agent，
/// 再准备会话与剧本，最后启动接受循环，避免动态 session id 无法提前写进剧本。
fn spawn_scripted_mock_on(
    listener: std::net::TcpListener,
    script: Vec<String>,
) -> (std::net::SocketAddr, Arc<AtomicUsize>) {
    let addr = listener.local_addr().unwrap();
    let counter = Arc::new(AtomicUsize::new(0));
    let script = Arc::new(script);
    let counter_for_thread = counter.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let script = script.clone();
            let counter = counter_for_thread.clone();
            std::thread::spawn(move || {
                let mut stream = stream;
                drain_http_request(&mut stream);
                let index = counter.fetch_add(1, Ordering::SeqCst);
                let body = script
                    .get(index)
                    .cloned()
                    .unwrap_or_else(|| sse_text("(mock 剧本已耗尽)"));
                use std::io::Write;
                let _ = stream.write_all(http_response(&body).as_bytes());
            });
        }
    });
    (addr, counter)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn parent_runs_child_agent_through_real_provider_stack() {
    let _home_guard = pipi_test_support::HOME_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let home = std::env::temp_dir().join(format!(
        "pipi-agent-e2e-{}-{}",
        std::process::id(),
        pipi_protocol::new_id()
    ));
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    pipi_test_support::set_env_var("HOME", &home);

    let (addr, counter) = spawn_scripted_mock(vec![
        sse_tool_call(
            "run_agent",
            &json!({"name": "mock-worker", "prompt": "计算 6x7", "background": false}),
        ),
        sse_text("子任务完成：42"),
        sse_text("最终：42"),
    ]);
    let base_url = format!("http://{addr}/v1");

    // context_window = 0：关闭摘要压缩（会替换内存历史），保持剧本请求计数精确
    let model = Model {
        id: "e2e-model".into(),
        name: "E2E Model".into(),
        api: Api::OpenAICompletions,
        base_url: base_url.clone(),
        max_tokens: 512,
        context_window: 0,
        reasoning_effort: None,
    };
    save_settings(&Settings {
        notifications: Default::default(),
        theme: Theme::Dark,
        providers: vec![ProviderConfig {
            id: "e2e-mock".into(),
            name: "E2E Mock".into(),
            api: Api::OpenAICompletions,
            api_mode: ApiMode::Auto,
            base_url: base_url.clone(),
            env_key: None,
            api_key: Some("test-key".into()),
        }],
        default_provider_id: None,
        compaction: Default::default(),
        retry: Default::default(),
    })
    .unwrap();

    pipi_prompt::agents::create_agent(
        "mock-worker",
        "A scripted child",
        Some(workspace.to_str().unwrap()),
        Some(PermissionsConfig {
            tools: vec!["read".into()],
            sandbox: SandboxMode::WorkspaceWrite,
        }),
        None,
        Some(model.clone()),
    )
    .unwrap();
    pipi_prompt::agents::create_agent(
        "mock-parent",
        "A scripted parent",
        Some(workspace.to_str().unwrap()),
        Some(PermissionsConfig {
            tools: vec!["run_agent".into(), "read_agent".into()],
            sandbox: SandboxMode::WorkspaceWrite,
        }),
        None,
        Some(model),
    )
    .unwrap();

    let runtime = Arc::new(pipi_core::runtime::RuntimeState::new(
        tokio::runtime::Handle::current(),
    ));
    let child_session_events = Arc::new(Mutex::new(Vec::<(String, String, usize)>::new()));
    let event_sink = {
        let child_session_events = child_session_events.clone();
        Arc::new(move |event: RuntimeEvent| {
            if let RuntimeEvent::SessionChanged(envelope) = event {
                child_session_events.lock().unwrap().push((
                    envelope.agent_name,
                    envelope.session_id,
                    envelope.run_id,
                ));
            }
        })
    };
    runtime
        .send_prompt(
            "mock-parent",
            None,
            "让 worker 计算 6x7 并汇报",
            None,
            event_sink,
        )
        .unwrap();

    // 等待运行结束（上限 30 秒）
    for _ in 0..600 {
        if !any_session_running(&runtime, "mock-parent") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(
        !any_session_running(&runtime, "mock-parent"),
        "运行应在超时前结束"
    );

    let messages = runtime
        .session_messages("mock-parent", &open_session_id(&runtime, "mock-parent"))
        .await
        .unwrap();
    let roles: Vec<&str> = messages.iter().map(|m| m.role()).collect();
    // user → assistant(run_agent) → toolResult → assistant(最终)
    assert_eq!(roles, vec!["user", "assistant", "toolResult", "assistant"]);

    let tool_result = messages
        .iter()
        .find_map(|m| match m {
            pipi_protocol::Message::ToolResult { content, .. } => Some(
                content
                    .iter()
                    .filter_map(|block| match block {
                        ToolResultContent::Text { text } => Some(text.clone()),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
            _ => None,
        })
        .expect("应有 toolResult");
    assert!(
        tool_result.contains("子任务完成：42"),
        "run_agent 的工具结果应包含子 Agent 输出: {tool_result}"
    );

    let final_text = messages
        .iter()
        .rev()
        .find_map(|m| match m {
            pipi_protocol::Message::Assistant { content, .. } => Some(
                content
                    .iter()
                    .filter_map(|block| match block {
                        pipi_protocol::ContentBlock::Text { text } => Some(text.clone()),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
            _ => None,
        })
        .unwrap_or_default();
    assert!(
        final_text.contains("最终：42"),
        "父最终回复异常: {final_text}"
    );

    // 恰好 3 次 LLM 调用：父两轮 + 子一轮
    assert_eq!(counter.load(Ordering::SeqCst), 3);

    // 子 Agent 的 JSONL 完整落盘，read_agent 可独立重读
    let child_output = pipi_core::tools::agent::read_agent_output("mock-worker", None).unwrap();
    assert_eq!(child_output.status, AgentRunStatus::Completed);
    assert!(child_output.response.contains("子任务完成：42"));
    assert_eq!(
        child_session_events
            .lock()
            .unwrap()
            .iter()
            .filter(|(agent_name, _, _)| agent_name == "mock-worker")
            .count(),
        1,
        "同步 run_agent 创建 child 后应立即通知宿主刷新会话列表"
    );

    let _ = std::fs::remove_dir_all(home);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn resume_agent_in_existing_session_preserves_history() {
    let _home_guard = pipi_test_support::HOME_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let home = std::env::temp_dir().join(format!(
        "pipi-agent-resume-{}-{}",
        std::process::id(),
        pipi_protocol::new_id()
    ));
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    pipi_test_support::set_env_var("HOME", &home);

    let (addr, counter) = spawn_scripted_mock(vec![sse_text("第一轮回复"), sse_text("第二轮回复")]);
    let base_url = format!("http://{addr}/v1");
    let model = Model {
        id: "resume-model".into(),
        name: "Resume Model".into(),
        api: Api::OpenAICompletions,
        base_url: base_url.clone(),
        max_tokens: 512,
        context_window: 0,
        reasoning_effort: None,
    };
    save_settings(&Settings {
        notifications: Default::default(),
        theme: Theme::Dark,
        providers: vec![ProviderConfig {
            id: "resume-mock".into(),
            name: "Resume Mock".into(),
            api: Api::OpenAICompletions,
            api_mode: ApiMode::Auto,
            base_url,
            env_key: None,
            api_key: Some("test-key".into()),
        }],
        default_provider_id: None,
        compaction: Default::default(),
        retry: Default::default(),
    })
    .unwrap();

    pipi_prompt::agents::create_agent(
        "resume-worker",
        "A worker that can be resumed",
        Some(workspace.to_str().unwrap()),
        Some(PermissionsConfig {
            tools: vec!["read".into()],
            sandbox: SandboxMode::WorkspaceWrite,
        }),
        None,
        Some(model),
    )
    .unwrap();

    // 第一轮走独立 child 路径，落盘一条完整会话。
    let first =
        pipi_core::runtime::run_agent_once("resume-worker", "第一轮问题", AbortSignal::new())
            .await
            .unwrap();
    assert_eq!(first.status, AgentRunStatus::Completed);
    assert_eq!(first.response, "第一轮回复");

    // 同一 id 交给宿主：必须载入原历史继续，而不是新建会话。
    let runtime = RuntimeState::new(tokio::runtime::Handle::current());
    let second = runtime
        .run_agent_in_session(
            "resume-worker",
            &first.session_id,
            "第二轮问题",
            AbortSignal::new(),
            std::time::Duration::from_secs(30),
            None,
        )
        .await
        .unwrap();
    assert_eq!(second.session_id, first.session_id);
    assert_eq!(second.status, AgentRunStatus::Completed);
    assert_eq!(second.response, "第二轮回复");

    let messages = runtime
        .session_messages("resume-worker", &first.session_id)
        .await
        .unwrap();
    let roles: Vec<&str> = messages.iter().map(|message| message.role()).collect();
    assert_eq!(roles, vec!["user", "assistant", "user", "assistant"]);
    let user_texts: Vec<&str> = messages
        .iter()
        .filter_map(|message| match message {
            pipi_protocol::Message::User { content, .. } => Some(content.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(user_texts, vec!["第一轮问题", "第二轮问题"]);
    assert_eq!(counter.load(Ordering::SeqCst), 2, "续聊应只发一次新请求");

    let _ = std::fs::remove_dir_all(home);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn parent_run_agent_resumes_a_known_session_through_the_tool() {
    let _home_guard = pipi_test_support::HOME_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let home = std::env::temp_dir().join(format!(
        "pipi-agent-tool-resume-{}-{}",
        std::process::id(),
        pipi_protocol::new_id()
    ));
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    pipi_test_support::set_env_var("HOME", &home);

    // 先绑定地址，让 Agent 的 provider 指向它；会话与剧本准备好后再开始接受请求。
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let base_url = format!("http://{addr}/v1");
    let model = Model {
        id: "tool-resume-model".into(),
        name: "Tool Resume Model".into(),
        api: Api::OpenAICompletions,
        base_url: base_url.clone(),
        max_tokens: 512,
        context_window: 0,
        reasoning_effort: None,
    };
    save_settings(&Settings {
        notifications: Default::default(),
        theme: Theme::Dark,
        providers: vec![ProviderConfig {
            id: "tool-resume-mock".into(),
            name: "Tool Resume Mock".into(),
            api: Api::OpenAICompletions,
            api_mode: ApiMode::Auto,
            base_url,
            env_key: None,
            api_key: Some("test-key".into()),
        }],
        default_provider_id: None,
        compaction: Default::default(),
        retry: Default::default(),
    })
    .unwrap();

    pipi_prompt::agents::create_agent(
        "tool-resume-worker",
        "A worker with an existing session",
        Some(workspace.to_str().unwrap()),
        Some(PermissionsConfig {
            tools: vec!["read".into()],
            sandbox: SandboxMode::WorkspaceWrite,
        }),
        None,
        Some(model.clone()),
    )
    .unwrap();
    pipi_prompt::agents::create_agent(
        "tool-resume-parent",
        "A parent that resumes the worker",
        Some(workspace.to_str().unwrap()),
        Some(PermissionsConfig {
            tools: vec!["run_agent".into(), "read_agent".into()],
            sandbox: SandboxMode::WorkspaceWrite,
        }),
        None,
        Some(model),
    )
    .unwrap();

    // 预置一条已落盘的 worker 会话，父 Agent 的剧本里可以写死它的 id。
    let worker = pipi_prompt::agents::load_agent("tool-resume-worker").unwrap();
    let repo =
        pipi_session::GitSessionRepo::new(worker.dir().expect("worker dir").join("sessions.git"));
    let mut log = repo.create().unwrap();
    let worker_session = log.session_id().to_string();
    log.append_message(&Message::user_text("seed question"))
        .unwrap();
    log.append_message(&Message::assistant_text("seed reply", "tool-resume-model"))
        .unwrap();
    log.commit_point().unwrap();

    let (_, counter) = spawn_scripted_mock_on(
        listener,
        vec![
            sse_tool_call(
                "run_agent",
                &json!({
                    "name": "tool-resume-worker",
                    "prompt": "second question",
                    "sessionId": worker_session,
                    "background": false
                }),
            ),
            sse_text("second reply"),
            sse_text("parent final"),
        ],
    );

    let runtime = RuntimeState::new(tokio::runtime::Handle::current());
    runtime
        .send_prompt(
            "tool-resume-parent",
            None,
            "resume the worker",
            None,
            Arc::new(|_| {}),
        )
        .unwrap();
    for _ in 0..600 {
        if !any_session_running(&runtime, "tool-resume-parent") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(
        !any_session_running(&runtime, "tool-resume-parent"),
        "父运行应在超时前结束"
    );
    assert_eq!(counter.load(Ordering::SeqCst), 3);

    let parent_messages = runtime
        .session_messages(
            "tool-resume-parent",
            &open_session_id(&runtime, "tool-resume-parent"),
        )
        .await
        .unwrap();
    let tool_result = parent_messages
        .iter()
        .find_map(|message| match message {
            Message::ToolResult { content, .. } => Some(
                content
                    .iter()
                    .filter_map(|block| match block {
                        ToolResultContent::Text { text } => Some(text.clone()),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
            _ => None,
        })
        .expect("应有 run_agent 的 toolResult");
    assert!(tool_result.contains("second reply"), "{tool_result}");
    assert!(
        tool_result.contains(&worker_session),
        "工具结果应保留原 session id: {tool_result}"
    );

    let worker_messages = runtime
        .session_messages("tool-resume-worker", &worker_session)
        .await
        .unwrap();
    let roles: Vec<&str> = worker_messages
        .iter()
        .map(|message| message.role())
        .collect();
    assert_eq!(roles, vec!["user", "assistant", "user", "assistant"]);

    let _ = std::fs::remove_dir_all(home);
}

// ============ inline 后台：工具提交 → ephemeral runner → 终态与落库 ============
//
// 剧本只有一条响应：background:true 的 inline child 自己向 mock 发一轮请求
// （父轮不经模型——直接调工具），因此请求序是确定的。

struct UnusedAgentRunner;

#[async_trait::async_trait]
impl AgentRunner for UnusedAgentRunner {
    async fn run_once(
        &self,
        _: &str,
        _: &str,
        _: AbortSignal,
        _: Option<ChildProgressTx>,
    ) -> Result<AgentRunResult, String> {
        Err("foreground runner must not be used by the background path".into())
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn inline_background_run_is_managed_and_persisted_in_callers_library() {
    use pipi_protocol::session::{EntryKind, SessionRepo};

    let _home_guard = pipi_test_support::HOME_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let home = std::env::temp_dir().join(format!(
        "pipi-inline-bg-{}-{}",
        std::process::id(),
        pipi_protocol::new_id()
    ));
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    pipi_test_support::set_env_var("HOME", &home);

    let (addr, counter) = spawn_scripted_mock(vec![http_response(&sse_text("bg child done"))]);
    let base_url = format!("http://{addr}/v1");
    let model = Model {
        id: "inline-bg-model".into(),
        name: "Inline Bg Model".into(),
        api: Api::OpenAICompletions,
        base_url: base_url.clone(),
        max_tokens: 512,
        context_window: 0,
        reasoning_effort: None,
    };
    save_settings(&Settings {
        notifications: Default::default(),
        theme: Theme::Dark,
        providers: vec![ProviderConfig {
            id: "inline-bg-mock".into(),
            name: "Inline Bg Mock".into(),
            api: Api::OpenAICompletions,
            api_mode: ApiMode::Auto,
            base_url: base_url.clone(),
            env_key: None,
            api_key: Some("test-key".into()),
        }],
        default_provider_id: None,
        compaction: Default::default(),
        retry: Default::default(),
    })
    .unwrap();

    pipi_prompt::agents::create_agent(
        "bg-parent",
        "Inline background parent",
        Some(workspace.to_str().unwrap()),
        Some(PermissionsConfig {
            tools: vec![
                "read".into(),
                "run_agent".into(),
                "submit_background_task".into(),
                "query_background_tasks".into(),
                "manage_background_task".into(),
            ],
            sandbox: SandboxMode::WorkspaceWrite,
        }),
        Some("inline-bg-model"),
        Some(model.clone()),
    )
    .unwrap();

    let background = Arc::new(BackgroundTaskManager::new(
        tokio::runtime::Handle::current(),
        Arc::new(RuntimeChildRunner),
    ));
    let owner = BackgroundTaskOwner::new("bg-parent", "parent-session", 1);
    let sink_seen: Arc<Mutex<Vec<(String, String, usize)>>> = Arc::new(Mutex::new(Vec::new()));
    let sink_for_cb = sink_seen.clone();
    let tool = RunAgentTool::new_managed(
        "bg-parent".into(),
        owner.clone(),
        Arc::new(UnusedAgentRunner),
        background.clone(),
        false,
    )
    .with_caller_model(model)
    .with_session_sink(Arc::new(move |agent, session, run_id| {
        sink_for_cb.lock().unwrap().push((agent, session, run_id));
    }));

    let context = ToolContext {
        workspace: std::fs::canonicalize(&workspace).unwrap(),
        memory_dir: None,
        notebook_path: None,
        read_roots: Vec::new(),
        permissions: Arc::new(PermissionsConfig {
            tools: vec![
                "read".into(),
                "run_agent".into(),
                "submit_background_task".into(),
                "query_background_tasks".into(),
                "manage_background_task".into(),
            ],
            sandbox: SandboxMode::WorkspaceWrite,
        }),
        sandbox: SandboxMode::WorkspaceWrite,
        sandbox_policy_override: None,
        resolved_env: Arc::new(BTreeMap::new()),
        abort: AbortSignal::new(),
    };

    let output = tool
        .execute(
            &context,
            &json!({
                "instructions": "You are a scout.",
                "prompt": "go",
                "background": true
            }),
            &|_| {},
        )
        .await
        .unwrap();
    let ack = match &output.content[0] {
        ToolResultContent::Text { text } => text.clone(),
        _ => panic!("expected text ack"),
    };
    assert!(
        ack.contains("Agent one-off subagent submitted background task"),
        "{ack}"
    );
    let job_id = ack
        .split("background task ")
        .nth(1)
        .and_then(|rest| rest.split(',').next())
        .map(str::trim)
        .expect("ack 应带 job id")
        .to_string();

    let mut terminal = None;
    for _ in 0..20 {
        let current = background
            .as_ref()
            .query(
                &owner,
                BackgroundTaskQuery {
                    job_id: Some(job_id.clone()),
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
    assert_eq!(
        terminal.task.result.as_deref(),
        Some("bg child done"),
        "终态应带回 child 的最终回复"
    );
    let child_session_id = terminal
        .task
        .child_session_id
        .clone()
        .expect("child session id");

    // child session 落在调用者自己的库里，首条是 SubagentRun 标记
    let definition = pipi_prompt::agents::load_agent("bg-parent").unwrap();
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
        Some(EntryKind::SubagentRun { .. })
    ));
    // 子会话按父归组：不在顶层列表里，但在父名下的子运行列表里
    let top_level = repo.list();
    assert!(
        top_level
            .iter()
            .all(|summary| summary.id != child_session_id),
        "child session must not leak into the top-level listing"
    );
    let grouped = repo.list_subagent_sessions("parent-session");
    assert!(
        grouped.iter().any(|summary| summary.id == child_session_id),
        "child session should be listed under its parent"
    );

    // session_sink 已通知宿主（Subagent 面板靠它即时出列）
    let seen = sink_seen.lock().unwrap().clone();
    assert!(
        seen.iter()
            .any(|(agent, session, _)| agent == "bg-parent" && *session == child_session_id),
        "{seen:?}"
    );
    assert!(
        counter.load(Ordering::SeqCst) >= 1,
        "child 应向 mock 发起一轮请求"
    );

    let _ = std::fs::remove_dir_all(home);
}
