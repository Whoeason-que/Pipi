import type { IconTheme, IconThemeList } from "./files/icon-theme-types";
import type { WorkspaceListing, WorkspaceFile, WorkspaceChanges, WorkspaceDiff, WorkspaceDiffMode, WorkspaceFileOperation, WorkspaceGitOperation, WorkspaceGitCommit, WorkspaceGitCommitFile } from "./files/types";
import type {
  AutomationDefinition,
  AutomationReadView,
  AutomationRevisionView,
  AutomationRun,
  AutomationView,
} from "./automation/types";
import type { NotificationEnvelope } from "./notifications";
import type { UserImage } from "./types";
import type { ApprovalDecision, ApprovalEnvelope, PermissionMode, QuestionAnswer, QuestionsEnvelope } from "./types";
/** 宿主命令契约。Tauri/Web 的命令名与参数由 ipc-contract.test.ts 核对。 */
import type { ModelCatalog } from "./catalog";
import type { AgentEventPayload, MessageView, SessionErrorPayload, SessionStatsPayload, SessionSwitchedPayload } from "./chat-runtime";
import type { AgentStatsView, PromptQueueEnvelope, RemoteAccessConfig, RemoteAccessStatus, AgentDefinition, AgentEditableFiles, AgentSkills, ForumThreadView, McpProbeResultView, McpServer, McpServerStatusView, ModelConfig, PermissionsConfig, PostView, SearchHitView, SessionChangedPayload, SessionCommitView, SessionImportReportView, SessionInfoView, SessionSnapshotView, SessionStatsView, SessionSummaryView, Settings, SkillInstallReport, SkillLibrary, SkillSyncReport, SkillUsage, SkillVerify, ThreadSummaryView, ThreadView } from "./types";

export interface BackgroundTaskSnapshot {
  task: {
    jobId: string; kind: "shell" | "agent"; agentName: string; sessionId: string; runId: number;
    command: string; cwd: string; targetAgent?: string; childSessionId?: string;
    status: "queued" | "running" | "completed" | "failed" | "terminated" | "orphaned";
    startedAt: number; completedAt?: number; exitCode?: number; outputCursor: number;
    outputTruncated: boolean; error?: string; result?: string; subscribe: boolean;
  };
  output: Array<{ seq: number; stream: string; text: string; timestamp: number }>;
  nextSeq: number;
}

export interface BrowserViewport { width: number; height: number }
export interface BrowserPickedElement {
  selector: string; tag: string; role?: string | null; name: string; text: string; url: string;
}
export interface BrowserViewState {
  label: string; url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean;
  viewport?: BrowserViewport | null;
  picked?: BrowserPickedElement | null;
  pick?: "picking" | "cancelled" | null;
}
export interface BrowserBounds { x: number; y: number; width: number; height: number }

/** One user shell, owned by a canonical workspace directory. */
export interface TerminalSnapshot {
  terminalId: string; workspace: string; shell: string; cols: number; rows: number;
  running: boolean; exitCode?: number | null; createdAt: number;
}
/** PTY output is base64 so a UTF-8 sequence may split across chunks safely. */
export interface TerminalChunk { seq: number; data: string }
export interface TerminalRead {
  chunks: TerminalChunk[]; nextSeq: number; truncated: boolean;
  running: boolean; exitCode?: number | null;
}

export interface CommandMap {
  list_agents: { args: { archived?: boolean | null }; result: AgentDefinition[] };
  model_catalog: { args: { refresh?: boolean | null }; result: ModelCatalog };
  create_agent: { args: { name: string; description: string; workspace?: string | null; permissions?: PermissionsConfig | null; model?: string | null; provider?: ModelConfig | null }; result: AgentDefinition };
  save_agent: { args: { def: AgentDefinition }; result: void };
  list_agent_files: { args: { agentName: string }; result: AgentEditableFiles };
  read_agent_file: { args: { agentName: string; relPath: string }; result: string };
  write_agent_file: { args: { agentName: string; relPath: string; content: string }; result: void };
  read_notebook: { args: { agentName: string; sessionId: string }; result: string };
  mcp_status: { args: { agentName: string }; result: McpServerStatusView[] };
  test_mcp_server: { args: { agentName: string; server: McpServer; timeoutMs?: number | null }; result: McpProbeResultView };
  list_workspace_files: { args: { agentName: string; path: string }; result: WorkspaceListing };
  preview_workspace_file: { args: { agentName: string; path: string }; result: WorkspaceFile };
  workspace_changes: { args: { agentName: string }; result: WorkspaceChanges };
  workspace_diff: { args: { agentName: string; path: string; mode?: WorkspaceDiffMode | null }; result: WorkspaceDiff };
  workspace_file_action: { args: { agentName: string; path: string; operation: WorkspaceFileOperation }; result: WorkspaceFile | null };
  workspace_git_action: { args: { agentName: string; repository: string; operation: WorkspaceGitOperation }; result: void };
  workspace_git_history: { args: { agentName: string; repository: string; path?: string | null }; result: WorkspaceGitCommit[] };
  workspace_git_commit_files: { args: { agentName: string; repository: string; commit: string }; result: WorkspaceGitCommitFile[] };
  workspace_git_commit_diff: { args: { agentName: string; repository: string; commit: string; path: string }; result: WorkspaceDiff };
  find_workspace_files: { args: { agentName: string; query: string }; result: string[] };
  list_icon_themes: { args: { }; result: IconThemeList };
  get_icon_theme: { args: { }; result: IconTheme | null };
  set_icon_theme: { args: { id?: string | null }; result: IconTheme | null };
  get_settings: { args: {  }; result: Settings };
  save_settings: { args: { settings: Settings }; result: void };
  web_push_public_key: { args: { }; result: string };
  register_push_subscription: { args: { endpoint: string; p256dh: string; auth: string; origin: string }; result: void };
  remove_push_subscription: { args: { endpoint: string }; result: void };
  push_subscription_status: { args: { endpoint: string }; result: boolean };
  test_push_notification: { args: { endpoint: string }; result: void };
  test_desktop_notification: { args: { }; result: void };
  remote_access_status: { args: { }; result: RemoteAccessStatus };
  configure_remote_access: { args: { config: RemoteAccessConfig }; result: RemoteAccessStatus };
  set_remote_access_enabled: { args: { enabled: boolean }; result: RemoteAccessStatus };
  remote_access_token: { args: { rotate: boolean }; result: string };
  list_sessions: { args: { agentName: string; archived?: boolean | null }; result: SessionSummaryView[] };
  list_subagent_sessions: {
    args: { agentName: string; sessionId: string };
    result: SessionSummaryView[];
  };
  open_session: { args: { agentName: string; sessionId: string }; result: SessionSnapshotView };
  session_info: { args: { agentName: string; sessionId: string }; result: SessionInfoView | null };
  session_infos: { args: {  }; result: SessionInfoView[] };
  answer_question: { args: { agentName: string; sessionId: string; questionId: string; answer: QuestionAnswer }; result: QuestionsEnvelope };
  answer_approval: { args: { agentName: string; sessionId: string; runId: number; approvalId: string; decision: ApprovalDecision }; result: void };
  open_workbench_session: { args: { agentName: string; reset?: boolean | null }; result: SessionInfoView };
  stop_run: { args: { agentName: string; sessionId: string; runId?: number | null }; result: void };
  query_background_tasks: { args: { agentName: string; sessionId: string; jobId?: string | null; afterSeq?: number | null; waitMs?: number | null; includeCompleted?: boolean | null; limit?: number | null }; result: BackgroundTaskSnapshot[] };
  manage_background_task: { args: { agentName: string; sessionId: string; jobId: string; action: string; data?: string | null }; result: BackgroundTaskSnapshot };
  new_session: { args: { agentName: string }; result: void };
  create_session: { args: { agentName: string }; result: SessionInfoView };
  browser_view: { args: { agentName: string; sessionId: string; action: string; url?: string | null; bounds?: BrowserBounds | null; zoom?: number | null }; result: BrowserViewState };
  list_terminals: { args: { agentName: string; workspace?: string | null }; result: TerminalSnapshot[] };
  open_terminal: { args: { agentName: string; workspace?: string | null; cols?: number | null; rows?: number | null }; result: TerminalSnapshot };
  read_terminal: { args: { agentName: string; workspace?: string | null; terminalId: string; afterSeq: number; maxBytes?: number | null; waitMs?: number | null }; result: TerminalRead };
  write_terminal: { args: { agentName: string; workspace?: string | null; terminalId: string; data: string }; result: void };
  resize_terminal: { args: { agentName: string; workspace?: string | null; terminalId: string; cols: number; rows: number }; result: void };
  close_terminal: { args: { agentName: string; workspace?: string | null; terminalId: string }; result: void };
  send_prompt: { args: { agentName: string; sessionId?: string | null; prompt: string; model?: ModelConfig | null; images?: UserImage[] | null }; result: SessionInfoView };
  resume_session: { args: { agentName: string; sessionId: string }; result: SessionInfoView };
  compact_now: {
    args: { agentName: string; sessionId: string; mode?: string | null };
    result: void;
  };
  steer: { args: { agentName: string; sessionId: string; message: string; images?: UserImage[] | null }; result: void };
  queue_prompt: { args: { agentName: string; sessionId: string; messageId: string; message: string; sendAt?: number | null; images?: UserImage[] | null }; result: PromptQueueEnvelope };
  cancel_queued_prompt: { args: { agentName: string; sessionId: string; messageId: string }; result: PromptQueueEnvelope };
  set_prompt_queue_paused: { args: { agentName: string; sessionId: string; paused: boolean }; result: PromptQueueEnvelope };
  set_session_model: { args: { agentName: string; sessionId: string; model?: ModelConfig | null }; result: void };
  set_session_permission_mode: { args: { agentName: string; sessionId: string; mode?: PermissionMode | null; confirmFullAccess: boolean }; result: SessionInfoView };
  session_messages: { args: { agentName: string; sessionId: string }; result: MessageView[] };
  session_history: { args: { agentName: string; sessionId: string }; result: SessionCommitView[] };
  session_stats: { args: { agentName: string; sessionId: string }; result: SessionStatsView };
  agent_stats: { args: { agentName: string; rangeDays?: number | null }; result: AgentStatsView };
  fork_session: { args: { agentName: string; sessionId: string; upToEntryId?: string | null }; result: SessionInfoView };
  archive_agent: { args: { name: string }; result: void };
  restore_agent: { args: { name: string }; result: void };
  delete_agent: { args: { name: string; archived?: boolean | null }; result: void };
  import_sessions: { args: { agentName: string }; result: SessionImportReportView };
  archive_session: { args: { agentName: string; sessionId: string }; result: void };
  restore_session: { args: { agentName: string; sessionId: string }; result: void };
  delete_session: { args: { agentName: string; sessionId: string; archived?: boolean | null }; result: void };
  skill_library: { args: {  }; result: SkillLibrary };
  read_store_skill: { args: { name: string }; result: string };
  agent_skills: { args: { agentName: string }; result: AgentSkills };
  set_skill_enabled: { args: { agentName: string; name: string; enabled: boolean }; result: AgentSkills };
  verify_store_skills: { args: { names?: string[] | null }; result: SkillVerify[] };
  install_skill: { args: { source: string; skills?: string[] | null; all: boolean; dryRun: boolean }; result: SkillInstallReport };
  remove_store_skill: { args: { name: string }; result: number };
  sync_agent_skills: { args: { agentName: string; repair: boolean }; result: SkillSyncReport };
  skill_usage: { args: { name: string }; result: SkillUsage[] };
  forum_threads: { args: { status?: string | null; tag?: string | null; archived?: boolean | null; limit?: number | null }; result: ThreadSummaryView[] };
  forum_read: { args: { threadId: string; offset?: number | null; limit?: number | null }; result: ForumThreadView };
  forum_search: { args: { query: string; archived?: boolean | null; limit?: number | null }; result: SearchHitView[] };
  forum_post: { args: { title: string; body: string; tags?: string[] | null; mentions?: string[] | null; author?: string | null }; result: ThreadView };
  forum_reply: { args: { threadId: string; body: string; replyTo?: string | null; mentions?: string[] | null; author?: string | null }; result: PostView };
  automation_list: { args: { agentName?: string | null }; result: AutomationView[] };
  automation_read: { args: { agentName: string; id: string }; result: AutomationReadView };
  automation_save: { args: { agentName: string; definition: AutomationDefinition; expectedRevision?: string | null }; result: AutomationRevisionView };
  automation_set_enabled: { args: { agentName: string; id: string; enabled: boolean; expectedRevision?: string | null }; result: AutomationRevisionView };
  automation_delete: { args: { agentName: string; id: string }; result: void };
  automation_run: { args: { agentName: string; id: string; input?: string | null }; result: AutomationRun };
  automation_stop: { args: { agentName: string; id: string; runId?: string | null }; result: void };
  automation_runs: { args: { agentName: string; id: string; limit?: number | null }; result: AutomationRun[] };
  automation_run_read: { args: { agentName: string; id: string; runId: string }; result: AutomationRun };
}

export type CommandName = keyof CommandMap;
export type CommandResult<K extends CommandName> = CommandMap[K]["result"];
export type CommandArgs<K extends CommandName> = {} extends CommandMap[K]["args"]
  ? [args?: CommandMap[K]["args"]] : [args: CommandMap[K]["args"]];
export type Invoke = <K extends CommandName>(command: K, ...args: CommandArgs<K>) => Promise<CommandResult<K>>;

export interface EventMap {
  "prompt-queue": PromptQueueEnvelope;
  "session-questions": QuestionsEnvelope;
  "session-approval": ApprovalEnvelope;
  "session-permission": SessionInfoView;
  "notification": NotificationEnvelope;
  "notification-open": NotificationEnvelope;
  "agent-event": AgentEventPayload;
  "session-stats": SessionStatsPayload;
  "session-error": SessionErrorPayload;
  "session-switched": SessionSwitchedPayload;
  "session-changed": SessionChangedPayload;
}
export type Listen = <K extends keyof EventMap>(event: K, listener: (event: { payload: EventMap[K] }) => void) => Promise<() => void>;
