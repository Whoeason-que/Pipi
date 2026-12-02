//! 载体装配的端到端：git 分支是唯一持久载体 —— 新建、续写、归档、删除都在
//! 分支上；未迁移机器上的旧 `sessions/*.jsonl` 只经显式导入命令迁进 git，
//! 导入后原文件改名保留、幂等。
//!
//! 改写 HOME 前持 `pipi_test_support::HOME_LOCK`（全仓唯一的一把锁）。

use pipi_protocol::Message;
use pipi_protocol::permissions::{PermissionsConfig, SandboxMode};
use pipi_protocol::session::{EntryKind, SessionEntry, SessionRepo};
use pipi_session::{GitSessionRepo, import_legacy_sessions};
use pipi_prompt::agents;

/// 造一个 Agent 与它的目录（返回 Agent 数据目录）。
fn fixture_agent(name: &str) -> std::path::PathBuf {
    let home = std::env::temp_dir().join(format!(
        "pipi-carrier-{}-{}",
        std::process::id(),
        pipi_protocol::new_id()
    ));
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    pipi_test_support::set_env_var("HOME", &home);
    agents::create_agent(
        name,
        "载体装配用例",
        Some(workspace.to_str().unwrap()),
        Some(PermissionsConfig {
            tools: vec!["read".into()],
            sandbox: SandboxMode::WorkspaceWrite,
        }),
        None,
        None,
    )
    .unwrap();
    let definition = agents::load_agent(name).unwrap();
    definition
        .sessions_dir()
        .unwrap()
        .parent()
        .unwrap()
        .to_path_buf()
}

fn repo(agent_dir: &std::path::Path) -> GitSessionRepo {
    GitSessionRepo::new(agent_dir.join("sessions.git"))
}

/// 直接写一条旧格式的 JSONL 会话（导入读的就是这一行 JSON），返回它的 id。
fn seed_legacy(agent_dir: &std::path::Path, first_message: &str) -> String {
    let id = format!(
        "{}-{}",
        pipi_protocol::now_millis(),
        pipi_protocol::new_id()
    );
    let message = Message::user_text(first_message);
    let entry = SessionEntry {
        id: pipi_protocol::new_id(),
        parent_id: None,
        seq: 0,
        timestamp: message.timestamp(),
        kind: EntryKind::Message { message },
    };
    let dir = agent_dir.join("sessions");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join(format!("{id}.jsonl")),
        format!("{}\n", serde_json::to_string(&entry).unwrap()),
    )
    .unwrap();
    id
}

/// 归档区的旧会话（导入后必须仍留在归档区）。
fn seed_archived_legacy(agent_dir: &std::path::Path, first_message: &str) -> String {
    let id = seed_legacy(agent_dir, first_message);
    let source = agent_dir.join("sessions").join(format!("{id}.jsonl"));
    let archive = agent_dir.join("sessions").join(".archive");
    std::fs::create_dir_all(&archive).unwrap();
    std::fs::rename(&source, archive.join(format!("{id}.jsonl"))).unwrap();
    id
}

#[test]
fn new_sessions_land_in_git_and_legacy_ones_need_an_explicit_import() {
    let _guard = pipi_test_support::HOME_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let agent_dir = fixture_agent("carrier-mixed");
    let repo = repo(&agent_dir);

    // 新建走 git：分支要等提交点（会话创建那次）才出现
    let mut fresh = repo.create().unwrap();
    let fresh_id = fresh.session_id().to_string();
    fresh
        .append_message(&Message::user_text("新会话在 git 里"))
        .unwrap();
    fresh.commit_point().unwrap();
    drop(fresh);
    assert!(repo.exists(&fresh_id).unwrap(), "新会话应当落在 git 分支");
    assert!(
        !agent_dir
            .join("sessions")
            .join(format!("{fresh_id}.jsonl"))
            .exists(),
        "新会话不该再写 JSONL 文件"
    );

    // 旧文件不再是运行时载体：未导入前既不可读、也不进列表
    let legacy_id = seed_legacy(&agent_dir, "旧会话的第一句");
    assert!(!repo.exists(&legacy_id).unwrap());
    assert!(repo.open(&legacy_id).is_err(), "未导入的旧会话应当报不存在");
    let listed = repo.list();
    assert!(listed.iter().any(|summary| summary.id == fresh_id));
    assert!(listed.iter().all(|summary| summary.id != legacy_id));

    // 归档区的旧会话：导入后必须仍留在归档区
    let archived_id = seed_archived_legacy(&agent_dir, "归档的旧会话");
    let legacy_dir = agent_dir.join("sessions");
    let report = import_legacy_sessions(&repo, &legacy_dir);
    assert!(
        report.imported.contains(&archived_id) && report.imported.contains(&legacy_id),
        "活跃与归档的旧会话都要导入：{report:?}"
    );
    assert!(report.failed.is_empty(), "{:?}", report.failed);
    assert!(
        repo.list_archived()
            .unwrap()
            .iter()
            .any(|summary| summary.id == archived_id),
        "导入后应留在归档区"
    );
    assert!(
        !repo.exists(&archived_id).unwrap(),
        "导入不该把归档会话搬回活跃区"
    );
    // 内容经「先恢复再读」验一遍（与产品流程一致：归档区只出摘要）
    repo.restore(&archived_id).unwrap();
    assert_eq!(repo.entries(&archived_id).unwrap().len(), 1);
    repo.archive(&archived_id).unwrap();

    // 导入后：旧会话改由 git 提供、原文件改名保留、再跑一次幂等
    assert!(repo.exists(&legacy_id).unwrap());
    assert_eq!(repo.entries(&legacy_id).unwrap().len(), 1);
    assert!(
        agent_dir
            .join("sessions")
            .join(format!("{legacy_id}.jsonl.imported"))
            .is_file(),
        "原文件应当改名保留"
    );
    let again = import_legacy_sessions(&repo, &legacy_dir);
    assert!(again.imported.is_empty(), "重复导入幂等：{again:?}");
    assert!(again.failed.is_empty(), "{again:?}");

    // 导入后列表里只有一条，标题与内容来自分支
    let listed = repo.list();
    assert_eq!(
        listed
            .iter()
            .filter(|summary| summary.id == legacy_id)
            .count(),
        1
    );
    let legacy_summary = listed
        .iter()
        .find(|summary| summary.id == legacy_id)
        .unwrap();
    assert_eq!(legacy_summary.title, "旧会话的第一句");
    assert_eq!(legacy_summary.message_count, 1);
    std::fs::remove_dir_all(agent_dir.parent().unwrap()).ok();
}

#[test]
fn archive_restore_and_delete_work_on_git_backed_sessions() {
    let _guard = pipi_test_support::HOME_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let agent_dir = fixture_agent("carrier-lifecycle");
    let repo = repo(&agent_dir);

    let mut sink = repo.create().unwrap();
    let id = sink.session_id().to_string();
    sink.append_message(&Message::user_text("要被归档的会话"))
        .unwrap();
    sink.commit_point().unwrap();
    drop(sink);

    let fork = repo.fork(&id, None).unwrap();
    let fork_id = fork.session_id().to_string();
    drop(fork);
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let state = pipi_core::runtime::RuntimeState::new(runtime.handle().clone());
    pipi_core::commands::archive_session(
        &state,
        pipi_core::commands::ArchiveSessionArgs {
            agent_name: "carrier-lifecycle".into(),
            session_id: id.clone(),
        },
    )
    .unwrap();
    assert!(!repo.exists(&id).unwrap());
    assert!(
        repo.list_archived()
            .unwrap()
            .iter()
            .any(|summary| summary.id == id)
    );
    assert_eq!(
        repo.list()
            .iter()
            .find(|summary| summary.id == fork_id)
            .unwrap()
            .fork_parent_id
            .as_deref(),
        Some(id.as_str()),
        "归档来源后，活跃分叉仍保留来源标记"
    );
    pipi_core::commands::restore_session(
        &state,
        pipi_core::commands::RestoreSessionArgs {
            agent_name: "carrier-lifecycle".into(),
            session_id: id.clone(),
        },
    )
    .unwrap();
    assert!(repo.exists(&id).unwrap());
    assert_eq!(repo.entries(&id).unwrap().len(), 1);

    repo.delete(&id).unwrap();
    assert!(!repo.exists(&id).unwrap());
    assert!(
        repo.entries(&id).unwrap_err().contains("does not exist")
            || repo.entries(&id).unwrap_err().contains("不存在")
    );
    std::fs::remove_dir_all(agent_dir.parent().unwrap()).ok();
}

#[test]
fn the_host_imports_legacy_sessions_through_the_command() {
    let _guard = pipi_test_support::HOME_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let agent_dir = fixture_agent("carrier-command");
    let legacy_id = seed_legacy(&agent_dir, "历史会话");

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let state = pipi_core::runtime::RuntimeState::new(runtime.handle().clone());
    let report = runtime
        .block_on(pipi_core::commands::import_sessions(
            &state,
            pipi_core::commands::ImportSessionsArgs {
                agent_name: "carrier-command".into(),
            },
        ))
        .expect("导入命令应当成功");
    assert_eq!(report.imported, vec![legacy_id.clone()]);

    // 导入后宿主列表里仍然只有一条，且读得到内容
    let listed = pipi_core::runtime::list_sessions("carrier-command").unwrap();
    assert_eq!(
        listed
            .iter()
            .filter(|summary| summary.id == legacy_id)
            .count(),
        1
    );
    let repo = repo(&agent_dir);
    assert_eq!(repo.entries(&legacy_id).unwrap().len(), 1);
    std::fs::remove_dir_all(agent_dir.parent().unwrap()).ok();
}

#[test]
fn interrupted_session_is_shown_then_committed_before_the_next_run() {
    use pipi_agent::session::{AbortPolicy, AgentSession, SessionStorage};
    use pipi_protocol::{AbortSignal, StopReason};
    use std::sync::Arc;

    let dir = pipi_test_support::temp_dir("pipi-recovery-kernel");
    let repo = Arc::new(GitSessionRepo::new(dir.join("sessions.git")));
    let mut log = repo.create().unwrap();
    let id = log.session_id().to_string();
    log.commit_point().unwrap();
    log.append_message(&Message::user_text("unfinished prompt"))
        .unwrap();
    log.checkpoint_partial(&Message::assistant_text("unfinished answer", "mock"))
        .unwrap();
    drop(log);

    let (log, entries) = repo.open_with_entries(&id).unwrap();
    let session = AgentSession::restore(
        SessionStorage {
            log,
            repo: Some(repo.clone()),
        },
        entries,
        None,
        AbortSignal::new(),
    )
    .unwrap();
    let messages = session.message_history().unwrap();
    assert_eq!(messages.len(), 2);
    assert!(
        matches!(&messages[1], Message::Assistant { stop_reason: StopReason::Aborted, error_message: Some(error), .. } if error.contains("unexpected shutdown"))
    );
    assert!(
        serde_json::to_string(&messages[1])
            .unwrap()
            .contains("unfinished answer")
    );
    assert_eq!(
        repo.history(&id).unwrap().len(),
        0,
        "opening must not create a commit"
    );

    session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .fail_start("next prompt", "mock", "test failure".into())
        .unwrap();
    let history = repo.history(&id).unwrap();
    assert_eq!(
        history.len(),
        2,
        "recovery and the next run have separate commits"
    );
    assert_eq!(history[1].entries.len(), 2);
    assert_eq!(history[0].entries.len(), 2);
    assert_eq!(repo.entries(&id).unwrap().len(), 4);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn recovery_marks_unanswered_tool_outcome_unknown() {
    use pipi_agent::session::{AgentSession, SessionStorage};
    use pipi_protocol::{AbortSignal, ContentBlock, StopReason};
    use std::sync::Arc;

    let dir = pipi_test_support::temp_dir("pipi-recovery-tool");
    let repo = Arc::new(GitSessionRepo::new(dir.join("sessions.git")));
    let mut log = repo.create().unwrap();
    let id = log.session_id().to_string();
    log.commit_point().unwrap();
    log.append_message(&Message::user_text("run the tool"))
        .unwrap();
    let mut call = Message::assistant_text("", "mock");
    if let Message::Assistant {
        content,
        stop_reason,
        ..
    } = &mut call
    {
        *content = vec![ContentBlock::ToolCall {
            id: "call-1".into(),
            name: "write".into(),
            arguments: serde_json::json!({}),
        }];
        *stop_reason = StopReason::ToolUse;
    }
    log.append_message(&call).unwrap();
    drop(log);
    let (log, entries) = repo.open_with_entries(&id).unwrap();
    let session = AgentSession::restore(
        SessionStorage {
            log,
            repo: Some(repo.clone()),
        },
        entries,
        None,
        AbortSignal::new(),
    )
    .unwrap();
    let messages = session.message_history().unwrap();
    assert_eq!(messages.len(), 4);
    assert!(
        matches!(&messages[2], Message::ToolResult { tool_call_id, is_error: true, .. } if tool_call_id == "call-1")
    );
    assert!(
        serde_json::to_string(&messages[2])
            .unwrap()
            .contains("outcome is unknown")
    );
    assert!(matches!(
        &messages[3],
        Message::Assistant {
            stop_reason: StopReason::Aborted,
            ..
        }
    ));
    assert_eq!(repo.history(&id).unwrap().len(), 0);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn completed_answer_waiting_for_commit_is_not_marked_interrupted() {
    use pipi_agent::session::{AgentSession, SessionStorage};
    use pipi_protocol::AbortSignal;
    use std::sync::Arc;

    let dir = pipi_test_support::temp_dir("pipi-recovery-completed");
    let repo = Arc::new(GitSessionRepo::new(dir.join("sessions.git")));
    let mut log = repo.create().unwrap();
    let id = log.session_id().to_string();
    log.commit_point().unwrap();
    log.append_message(&Message::user_text("question")).unwrap();
    log.append_message(&Message::assistant_text("complete answer", "mock"))
        .unwrap();
    drop(log);
    let (log, entries) = repo.open_with_entries(&id).unwrap();
    let session = AgentSession::restore(
        SessionStorage {
            log,
            repo: Some(repo.clone()),
        },
        entries,
        None,
        AbortSignal::new(),
    )
    .unwrap();
    assert_eq!(session.message_history().unwrap().len(), 2);
    assert_eq!(repo.history(&id).unwrap().len(), 0);
    std::fs::remove_dir_all(dir).ok();
}

/// 只调思考档位（模型身份不变）不再立刻产生 model_change 提交：条目先进
/// 恢复文件，随下一轮一起落盘；重开不提交也能恢复档位；轮次提交摘要仍是
/// 那一轮的用户消息。
#[test]
fn effort_only_model_change_defers_its_commit_to_the_next_turn() {
    use pipi_agent::session::{AbortPolicy, AgentSession, SessionStorage};
    use pipi_protocol::{AbortSignal, Model, ReasoningEffort};
    use std::sync::Arc;

    let dir = pipi_test_support::temp_dir("pipi-effort-defer");
    let repo = Arc::new(GitSessionRepo::new(dir.join("sessions.git")));
    let base = Model {
        id: "mock".into(),
        name: "Mock".into(),
        api: pipi_protocol::Api::OpenAICompletions,
        base_url: String::new(),
        max_tokens: 32,
        context_window: 0,
        reasoning_effort: None,
    };
    // 种子先落一次模型选择，之后的档位调整才是 effort-only
    let mut log = repo.create().unwrap();
    let id = log.session_id().to_string();
    log.append_model_change(&base).unwrap();
    log.commit_point().unwrap();
    drop(log);
    let (log, entries) = repo.open_with_entries(&id).unwrap();
    let session = AgentSession::restore(
        SessionStorage {
            log,
            repo: Some(repo.clone()),
        },
        entries,
        Some(base.clone()),
        AbortSignal::new(),
    )
    .unwrap();
    assert_eq!(repo.history(&id).unwrap().len(), 1);

    let effort = Model {
        reasoning_effort: Some(ReasoningEffort::High),
        ..base.clone()
    };
    session
        .set_model(Some(effort.clone()), Some(effort.clone()))
        .unwrap();
    assert_eq!(
        repo.history(&id).unwrap().len(),
        1,
        "effort-only 变更不得产生独立提交"
    );
    assert_eq!(
        repo.entries(&id).unwrap().len(),
        2,
        "条目应写入恢复文件，等待随轮提交"
    );

    // 下一轮（启动失败也算一轮）把延迟条目一起带走
    session
        .reserve_run(AbortPolicy::Reset)
        .unwrap()
        .fail_start("next prompt", "mock", "test failure".into())
        .unwrap();
    let history = repo.history(&id).unwrap();
    assert_eq!(history.len(), 2);
    // history 是 git log 顺序（最新在前）：history[0] 才是这一轮的提交
    assert_eq!(
        history[0].entries.len(),
        3,
        "model_change + user + 启动失败应在同一次提交"
    );
    assert!(
        history[0].summary.contains("user: next prompt"),
        "轮次提交摘要不应被 model_change 抢走: {}",
        history[0].summary
    );

    // 重开能恢复新档位（此时已随轮提交，不再有恢复条目）
    drop(session);
    let (log, entries) = repo.open_with_entries(&id).unwrap();
    let reopened = AgentSession::restore(
        SessionStorage {
            log,
            repo: Some(repo.clone()),
        },
        entries,
        Some(base),
        AbortSignal::new(),
    )
    .unwrap();
    assert_eq!(reopened.snapshot().unwrap().selected_model, Some(effort));
    std::fs::remove_dir_all(dir).ok();
}
