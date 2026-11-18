//! Tauri 命令层（Agent / 设置 / 技能）—— 只做 IPC 转发，
//! 逻辑与参数结构体在 `pipi_core::commands`（宿主命令的单一事实来源）。

use pipi_core::commands::{
    McpStatusArgs, PushSubscriptionStatusArgs, RegisterPushSubscriptionArgs,
    RemovePushSubscriptionArgs, TestMcpServerArgs, TestPushNotificationArgs,
};

#[tauri::command]
pub async fn web_push_public_key(state: State<'_, Arc<RuntimeState>>) -> Result<String, String> {
    pipi_core::commands::web_push_public_key(&state).await
}

#[tauri::command]
pub async fn register_push_subscription(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<RegisterPushSubscriptionArgs>,
) -> Result<(), String> {
    pipi_core::commands::register_push_subscription(&state, args.0).await
}

#[tauri::command]
pub async fn remove_push_subscription(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<RemovePushSubscriptionArgs>,
) -> Result<(), String> {
    pipi_core::commands::remove_push_subscription(&state, args.0).await
}

#[tauri::command]
pub async fn push_subscription_status(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<PushSubscriptionStatusArgs>,
) -> Result<bool, String> {
    pipi_core::commands::push_subscription_status(&state, args.0).await
}

#[tauri::command]
pub async fn test_push_notification(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<TestPushNotificationArgs>,
) -> Result<(), String> {
    pipi_core::commands::test_push_notification(&state, args.0).await
}

#[tauri::command]
pub fn test_desktop_notification(state: State<'_, Arc<RuntimeState>>) -> Result<(), String> {
    pipi_core::commands::test_desktop_notification(
        &state,
        pipi_core::remote::CommandSource::Desktop,
    )
}

use pipi_core::automation::{AutomationReadView, AutomationRevisionView, AutomationView};
use pipi_core::commands::{
    AgentSkillsArgs, AutomationDeleteArgs, AutomationListArgs, AutomationReadArgs,
    AutomationRunArgs, AutomationRunReadArgs, AutomationRunsArgs, AutomationSaveArgs,
    AutomationSetEnabledArgs, AutomationStopArgs, ConfigureRemoteAccessArgs, CreateAgentArgs,
    ForumPostArgs, ForumReadArgs, ForumReplyArgs, ForumSearchArgs, ForumThread, ForumThreadsArgs,
    InstallSkillArgs, ListAgentFilesArgs, ListAgentsArgs, ModelCatalogArgs, ReadAgentFileArgs,
    ReadNotebookArgs, ReadStoreSkillArgs, RemoteAccessTokenArgs, RemoveStoreSkillArgs,
    SaveAgentArgs, SaveSettingsArgs, SetIconThemeArgs, SetRemoteAccessEnabledArgs,
    SetSkillEnabledArgs, SkillUsageArgs, SyncAgentSkillsArgs, VerifyStoreSkillsArgs,
    WriteAgentFileArgs,
};
use pipi_core::commands::{
    CloseTerminalArgs, ListTerminalsArgs, OpenTerminalArgs, ReadTerminalArgs, ResizeTerminalArgs,
    WriteTerminalArgs,
};
use pipi_core::commands::{
    FindWorkspaceFilesArgs, ListWorkspaceFilesArgs, PreviewWorkspaceFileArgs, WorkspaceChangesArgs,
    WorkspaceDiffArgs, WorkspaceFileActionArgs, WorkspaceGitActionArgs, WorkspaceGitCommitDiffArgs,
    WorkspaceGitCommitFilesArgs, WorkspaceGitHistoryArgs,
};
use pipi_core::runtime::RuntimeState;
use pipi_core::settings::Settings;
use pipi_core::workspace::{
    WorkspaceChanges, WorkspaceDiff, WorkspaceFile, WorkspaceGitCommit, WorkspaceGitCommitFile,
    WorkspaceListing,
};
use pipi_protocol::automation::AutomationRun;
use pipi_protocol::forum::{Post, SearchHit, Thread, ThreadSummary};
use pipi_provider::catalog::ModelCatalog;
use pipi_venv::agents::AgentDefinition;
use pipi_venv::skills::{
    AgentSkills, SkillInstallReport, SkillLibrary, SkillSyncReport, SkillUsage, SkillVerify,
};
use std::sync::Arc;
use tauri::State;

use crate::invoke_args::InvokeArgs;

#[tauri::command]
pub fn list_agents(args: InvokeArgs<ListAgentsArgs>) -> Result<Vec<AgentDefinition>, String> {
    pipi_core::commands::list_agents(args.0)
}

/// 模型目录（models.dev + 本地缓存）。必须 async：它要联网，Tauri 会把它放到
/// 自己的异步运行时上执行，从而拿到 IO 驱动（同步命令跑在 GTK 主线程，那里没有）。
#[tauri::command]
pub async fn model_catalog(args: InvokeArgs<ModelCatalogArgs>) -> Result<ModelCatalog, String> {
    pipi_core::commands::model_catalog(args.0).await
}

#[tauri::command]
pub fn create_agent(args: InvokeArgs<CreateAgentArgs>) -> Result<AgentDefinition, String> {
    pipi_core::commands::create_agent(args.0)
}

#[tauri::command]
pub fn save_agent(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<SaveAgentArgs>,
) -> Result<(), String> {
    pipi_core::commands::save_agent(&state, args.0)
}

/// 列出 Agent 目录内可编辑的 Markdown（契约声明的指令文件 + 记忆文件）。
#[tauri::command]
pub fn list_agent_files(
    args: InvokeArgs<ListAgentFilesArgs>,
) -> Result<pipi_venv::agents::AgentEditableFiles, String> {
    pipi_core::commands::list_agent_files(args.0)
}

/// 读取 Agent 目录内的可编辑 Markdown（harness/AGENTS.md / harness/memory/*.md）。
#[tauri::command]
pub fn read_agent_file(args: InvokeArgs<ReadAgentFileArgs>) -> Result<String, String> {
    pipi_core::commands::read_agent_file(args.0)
}

/// 读取会话 notebook（右侧检查器渲染用）。
#[tauri::command]
pub fn read_notebook(args: InvokeArgs<ReadNotebookArgs>) -> Result<String, String> {
    pipi_core::commands::read_notebook(args.0)
}

/// 该 Agent 声明的 MCP 服务器与连接状态（Agent 工作台展示）。
#[tauri::command]
pub fn mcp_status(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<McpStatusArgs>,
) -> Result<Vec<pipi_core::mcp::McpServerStatus>, String> {
    pipi_core::commands::mcp_status(&state, args.0)
}

/// 一次性 MCP 连接测试（不进入连接缓存）。
#[tauri::command]
pub async fn test_mcp_server(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<TestMcpServerArgs>,
) -> Result<pipi_core::mcp::McpProbeResult, String> {
    pipi_core::commands::test_mcp_server(&state, args.0).await
}

/// 写入 Agent 目录内的可编辑 Markdown（harness/AGENTS.md / harness/memory/*.md）。
#[tauri::command]
pub fn write_agent_file(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<WriteAgentFileArgs>,
) -> Result<(), String> {
    pipi_core::commands::write_agent_file(&state, args.0)
}

#[tauri::command]
pub async fn list_workspace_files(
    args: InvokeArgs<ListWorkspaceFilesArgs>,
) -> Result<WorkspaceListing, String> {
    pipi_core::commands::list_workspace_files(args.0).await
}

#[tauri::command]
pub async fn preview_workspace_file(
    args: InvokeArgs<PreviewWorkspaceFileArgs>,
) -> Result<WorkspaceFile, String> {
    pipi_core::commands::preview_workspace_file(args.0).await
}

#[tauri::command]
pub async fn workspace_changes(
    args: InvokeArgs<WorkspaceChangesArgs>,
) -> Result<WorkspaceChanges, String> {
    pipi_core::commands::workspace_changes(args.0).await
}

#[tauri::command]
pub async fn workspace_diff(args: InvokeArgs<WorkspaceDiffArgs>) -> Result<WorkspaceDiff, String> {
    pipi_core::commands::workspace_diff(args.0).await
}

#[tauri::command]
pub async fn workspace_file_action(
    args: InvokeArgs<WorkspaceFileActionArgs>,
) -> Result<Option<WorkspaceFile>, String> {
    pipi_core::commands::workspace_file_action(args.0).await
}

#[tauri::command]
pub async fn workspace_git_action(args: InvokeArgs<WorkspaceGitActionArgs>) -> Result<(), String> {
    pipi_core::commands::workspace_git_action(args.0).await
}

#[tauri::command]
pub async fn workspace_git_history(
    args: InvokeArgs<WorkspaceGitHistoryArgs>,
) -> Result<Vec<WorkspaceGitCommit>, String> {
    pipi_core::commands::workspace_git_history(args.0).await
}

#[tauri::command]
pub async fn workspace_git_commit_files(
    args: InvokeArgs<WorkspaceGitCommitFilesArgs>,
) -> Result<Vec<WorkspaceGitCommitFile>, String> {
    pipi_core::commands::workspace_git_commit_files(args.0).await
}

#[tauri::command]
pub async fn workspace_git_commit_diff(
    args: InvokeArgs<WorkspaceGitCommitDiffArgs>,
) -> Result<WorkspaceDiff, String> {
    pipi_core::commands::workspace_git_commit_diff(args.0).await
}

#[tauri::command]
pub async fn find_workspace_files(
    args: InvokeArgs<FindWorkspaceFilesArgs>,
) -> Result<Vec<String>, String> {
    pipi_core::commands::find_workspace_files(args.0).await
}

#[tauri::command]
pub fn get_settings() -> Settings {
    pipi_core::commands::get_settings()
}

#[tauri::command]
pub fn save_settings(args: InvokeArgs<SaveSettingsArgs>) -> Result<(), String> {
    pipi_core::commands::save_settings(args.0)
}

// ============ 技能（av store 与 Agent 契约）============

/// 全局技能 store（`~/.av/skills`）一览：已安装版本、来源与内容存在性。
#[tauri::command]
pub fn skill_library() -> Result<SkillLibrary, String> {
    pipi_core::commands::skill_library()
}

/// 当前版本技能的 SKILL.md 正文（技能库预览）。
#[tauri::command]
pub fn read_store_skill(args: InvokeArgs<ReadStoreSkillArgs>) -> Result<String, String> {
    pipi_core::commands::read_store_skill(args.0)
}

/// 某个 Agent 的技能启用视图（`[resources.skills].use` + 解析状态）。
#[tauri::command]
pub fn agent_skills(args: InvokeArgs<AgentSkillsArgs>) -> Result<AgentSkills, String> {
    pipi_core::commands::agent_skills(args.0)
}

/// 启用/禁用一个 store 技能（写契约 `use` 与同层 `agent.lock`）。
#[tauri::command]
pub fn set_skill_enabled(args: InvokeArgs<SetSkillEnabledArgs>) -> Result<AgentSkills, String> {
    pipi_core::commands::set_skill_enabled(args.0)
}

/// 重算 store 内容哈希。要读全部技能内容，放到阻塞线程池执行。
#[tauri::command]
pub async fn verify_store_skills(
    args: InvokeArgs<VerifyStoreSkillsArgs>,
) -> Result<Vec<SkillVerify>, String> {
    pipi_core::commands::verify_store_skills(args.0).await
}

/// 安装技能到全局 store（只装不启用）。git 源要联网，放到阻塞线程池执行。
#[tauri::command]
pub async fn install_skill(
    args: InvokeArgs<InstallSkillArgs>,
) -> Result<SkillInstallReport, String> {
    pipi_core::commands::install_skill(args.0).await
}

/// 从 store 移除一个技能的全部版本（仍被 Agent 声明时拒绝）。
#[tauri::command]
pub fn remove_store_skill(args: InvokeArgs<RemoveStoreSkillArgs>) -> Result<usize, String> {
    pipi_core::commands::remove_store_skill(args.0)
}

/// 同步/修复声明技能（可能联网取 git）。放到阻塞线程池执行。
#[tauri::command]
pub async fn sync_agent_skills(
    args: InvokeArgs<SyncAgentSkillsArgs>,
) -> Result<SkillSyncReport, String> {
    pipi_core::commands::sync_agent_skills(args.0).await
}

/// 一个技能在各个 Agent 上的启用情况（技能库详情用）。
#[tauri::command]
pub fn skill_usage(args: InvokeArgs<SkillUsageArgs>) -> Result<Vec<SkillUsage>, String> {
    pipi_core::commands::skill_usage(args.0)
}

#[tauri::command]
pub fn forum_threads(args: InvokeArgs<ForumThreadsArgs>) -> Result<Vec<ThreadSummary>, String> {
    pipi_core::commands::forum_threads(args.0)
}

#[tauri::command]
pub fn forum_read(args: InvokeArgs<ForumReadArgs>) -> Result<ForumThread, String> {
    pipi_core::commands::forum_read(args.0)
}

#[tauri::command]
pub fn forum_search(args: InvokeArgs<ForumSearchArgs>) -> Result<Vec<SearchHit>, String> {
    pipi_core::commands::forum_search(args.0)
}

#[tauri::command]
pub fn forum_post(args: InvokeArgs<ForumPostArgs>) -> Result<Thread, String> {
    pipi_core::commands::forum_post(args.0)
}

#[tauri::command]
pub fn forum_reply(args: InvokeArgs<ForumReplyArgs>) -> Result<Post, String> {
    pipi_core::commands::forum_reply(args.0)
}

#[tauri::command]
pub async fn remote_access_status(
    state: State<'_, Arc<RuntimeState>>,
) -> Result<pipi_core::remote::RemoteAccessStatus, String> {
    pipi_core::commands::remote_access_status(&state, pipi_core::remote::CommandSource::Desktop)
        .await
}

#[tauri::command]
pub async fn configure_remote_access(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<ConfigureRemoteAccessArgs>,
) -> Result<pipi_core::remote::RemoteAccessStatus, String> {
    pipi_core::commands::configure_remote_access(
        &state,
        pipi_core::remote::CommandSource::Desktop,
        args.0,
    )
    .await
}

#[tauri::command]
pub async fn set_remote_access_enabled(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<SetRemoteAccessEnabledArgs>,
) -> Result<pipi_core::remote::RemoteAccessStatus, String> {
    pipi_core::commands::set_remote_access_enabled(
        &state,
        pipi_core::remote::CommandSource::Desktop,
        args.0,
    )
    .await
}

#[tauri::command]
pub async fn remote_access_token(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<RemoteAccessTokenArgs>,
) -> Result<String, String> {
    pipi_core::commands::remote_access_token(
        &state,
        pipi_core::remote::CommandSource::Desktop,
        args.0,
    )
    .await
}

#[tauri::command]
pub async fn list_icon_themes() -> Result<pipi_core::icon_themes::IconThemeList, String> {
    pipi_core::commands::list_icon_themes().await
}
#[tauri::command]
pub async fn get_icon_theme() -> Result<Option<serde_json::Value>, String> {
    pipi_core::commands::get_icon_theme().await
}
#[tauri::command]
pub async fn set_icon_theme(
    args: InvokeArgs<SetIconThemeArgs>,
) -> Result<Option<serde_json::Value>, String> {
    pipi_core::commands::set_icon_theme(args.0).await
}

// ============ 用户终端 ============

#[tauri::command]
pub fn list_terminals(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<ListTerminalsArgs>,
) -> Result<Vec<pipi_terminal::TerminalSnapshot>, String> {
    pipi_core::commands::list_terminals(&state, args.0)
}

#[tauri::command]
pub async fn open_terminal(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<OpenTerminalArgs>,
) -> Result<pipi_terminal::TerminalSnapshot, String> {
    pipi_core::commands::open_terminal(&state, args.0).await
}

#[tauri::command]
pub async fn read_terminal(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<ReadTerminalArgs>,
) -> Result<pipi_core::terminal::TerminalReadView, String> {
    pipi_core::commands::read_terminal(&state, args.0).await
}

#[tauri::command]
pub async fn write_terminal(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<WriteTerminalArgs>,
) -> Result<(), String> {
    pipi_core::commands::write_terminal(&state, args.0).await
}

#[tauri::command]
pub fn resize_terminal(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<ResizeTerminalArgs>,
) -> Result<(), String> {
    pipi_core::commands::resize_terminal(&state, args.0)
}

#[tauri::command]
pub fn close_terminal(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<CloseTerminalArgs>,
) -> Result<(), String> {
    pipi_core::commands::close_terminal(&state, args.0)
}

#[tauri::command]
pub fn automation_list(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<AutomationListArgs>,
) -> Result<Vec<AutomationView>, String> {
    pipi_core::commands::automation_list(&state, args.0)
}

#[tauri::command]
pub fn automation_read(args: InvokeArgs<AutomationReadArgs>) -> Result<AutomationReadView, String> {
    pipi_core::commands::automation_read(args.0)
}

#[tauri::command]
pub fn automation_save(
    args: InvokeArgs<AutomationSaveArgs>,
) -> Result<AutomationRevisionView, String> {
    pipi_core::commands::automation_save(args.0)
}

#[tauri::command]
pub fn automation_set_enabled(
    args: InvokeArgs<AutomationSetEnabledArgs>,
) -> Result<AutomationRevisionView, String> {
    pipi_core::commands::automation_set_enabled(args.0)
}

#[tauri::command]
pub fn automation_delete(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<AutomationDeleteArgs>,
) -> Result<(), String> {
    pipi_core::commands::automation_delete(&state, args.0)
}

#[tauri::command]
pub fn automation_run(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<AutomationRunArgs>,
) -> Result<AutomationRun, String> {
    pipi_core::commands::automation_run(&state, args.0)
}

#[tauri::command]
pub fn automation_stop(
    state: State<'_, Arc<RuntimeState>>,
    args: InvokeArgs<AutomationStopArgs>,
) -> Result<(), String> {
    pipi_core::commands::automation_stop(&state, args.0)
}

#[tauri::command]
pub fn automation_runs(args: InvokeArgs<AutomationRunsArgs>) -> Result<Vec<AutomationRun>, String> {
    pipi_core::commands::automation_runs(args.0)
}

#[tauri::command]
pub fn automation_run_read(
    args: InvokeArgs<AutomationRunReadArgs>,
) -> Result<AutomationRun, String> {
    pipi_core::commands::automation_run_read(args.0)
}
