//! 宿主事件协议：运行时发给宿主的信封与事件枚举。
//!
//! 这是宿主的**叶子模块**：只依赖协议与 Agent 事件类型，不依赖 `runtime`。
//! 宿主把 [`RuntimeEvent`] 映射成自己的传输（Tauri event 或 WebSocket frame），
//! 不做业务解释。

use std::sync::{Arc, RwLock};

use serde::Serialize;

use pipi_agent::agent_loop::AgentEvent;
use pipi_agent::stats::SessionStats;

/// 发给宿主的 Agent 事件。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentEventEnvelope {
    pub agent_name: String,
    pub session_id: String,
    pub run_id: usize,
    pub event: AgentEvent,
}

/// 发给宿主的统计快照。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsEventEnvelope {
    pub agent_name: String,
    pub session_id: String,
    pub run_id: usize,
    pub stats: SessionStats,
}

/// 发给宿主的会话错误。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionErrorEnvelope {
    pub agent_name: String,
    pub session_id: String,
    pub run_id: usize,
    pub message: String,
}

/// 压缩换会话后发给宿主：当前会话已切到新 id（原会话可能已归档）。
///
/// **envelope 用的是切换前的 session_id** —— 前端此刻的身份还是旧的，
/// 用新 id 会先被 `eventMatchesSession` 丢掉；新 id 放在 payload 里。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSwitchedEnvelope {
    pub agent_name: String,
    pub session_id: String,
    pub run_id: usize,
    /// 切换后的会话 id（前端应把身份更新为它）。
    pub to_session_id: String,
    /// 原会话是否已移入归档。
    pub archived: bool,
}

/// 一个独立 child session 已经创建并写入磁盘，宿主应刷新对应 Agent 的会话列表。
///
/// 这条事件不绑定当前打开的父会话：后台 `run_agent` 可能在父轮结束后才创建
/// child，前端也可能已经切到了别的 Agent。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionChangedEnvelope {
    pub agent_name: String,
    pub session_id: String,
    pub run_id: usize,
}

/// 尚未写入会话的用户消息；send_at 是最早发送的 Unix 毫秒时间。
#[derive(Debug, Clone, Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QueuedPrompt {
    pub id: String,
    pub text: String,
    pub send_at: u64,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub image_count: usize,
    #[serde(skip)]
    pub content: Option<pipi_protocol::UserContent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_result: Option<pipi_protocol::BackgroundTaskResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question_answer: Option<QueuedQuestionAnswer>,
    /// Permission snapshot captured when this item entered the queue.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<pipi_protocol::permissions::PermissionMode>,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QueuedQuestionAnswer {
    pub question_id: String,
    pub answer: pipi_protocol::interaction::QuestionAnswer,
}

impl QueuedPrompt {
    /// 排队的问题回答：字段形状只在这里定义一次。
    pub fn question_answer(
        question_id: &str,
        answer: pipi_protocol::interaction::QuestionAnswer,
        permission_mode: Option<pipi_protocol::permissions::PermissionMode>,
    ) -> Self {
        Self {
            id: format!("question-{question_id}"),
            text: "Question answer".into(),
            send_at: pipi_protocol::now_millis(),
            image_count: 0,
            content: None,
            background_result: None,
            question_answer: Some(QueuedQuestionAnswer {
                question_id: question_id.to_string(),
                answer,
            }),
            permission_mode,
        }
    }
}
fn is_zero(value: &usize) -> bool {
    *value == 0
}

#[derive(Debug, Clone, Default, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptQueueSnapshot {
    pub revision: u64,
    pub paused: bool,
    pub error: Option<String>,
    pub messages: Vec<QueuedPrompt>,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptQueueEnvelope {
    pub agent_name: String,
    pub session_id: String,
    pub run_id: usize,
    pub queue: PromptQueueSnapshot,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionsEnvelope {
    pub agent_name: String,
    pub session_id: String,
    pub run_id: usize,
    pub questions: Vec<pipi_protocol::interaction::QuestionRecord>,
    pub revision: u64,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalEnvelope {
    pub agent_name: String,
    pub session_id: String,
    pub run_id: usize,
    pub approval_id: String,
    /// None is a terminal update; a request with this id can no longer be approved.
    pub request: Option<crate::approvals::ApprovalRequest>,
}

impl ApprovalEnvelope {
    pub(crate) fn for_request(
        owner: &crate::approvals::ApprovalOwner,
        approval_id: &str,
        request: Option<crate::approvals::ApprovalRequest>,
    ) -> Self {
        Self {
            agent_name: owner.agent_name.clone(),
            session_id: owner.session_id.clone(),
            run_id: owner.run_id,
            approval_id: approval_id.into(),
            request,
        }
    }
}

/// 宿主只需将这个协议映射为 Tauri event 或 WebSocket frame。
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", content = "payload")]
pub enum RuntimeEvent {
    #[serde(rename = "agent-event")]
    AgentEvent(AgentEventEnvelope),
    #[serde(rename = "session-stats")]
    SessionStats(StatsEventEnvelope),
    #[serde(rename = "session-error")]
    SessionError(SessionErrorEnvelope),
    #[serde(rename = "session-switched")]
    SessionSwitched(SessionSwitchedEnvelope),
    #[serde(rename = "session-changed")]
    SessionChanged(SessionChangedEnvelope),
    #[serde(rename = "prompt-queue")]
    PromptQueue(PromptQueueEnvelope),
    #[serde(rename = "session-questions")]
    SessionQuestions(QuestionsEnvelope),
    #[serde(rename = "session-approval")]
    SessionApproval(ApprovalEnvelope),
    #[serde(rename = "session-permission")]
    SessionPermission(crate::runtime::SessionInfo),
    #[serde(rename = "notification")]
    Notification(crate::notifications::NotificationEnvelope),
}

/// 运行时事件接收器。
pub type EventEmitter = Arc<dyn Fn(RuntimeEvent) + Send + Sync>;

/// 一个宿主的事件出口。桌面同步投递，浏览器独立订阅；发起命令的客户端不拥有事件。
#[derive(Clone)]
pub struct EventHub {
    sender: tokio::sync::broadcast::Sender<RuntimeEvent>,
    desktop: Arc<RwLock<Option<EventEmitter>>>,
    notification_sender: tokio::sync::broadcast::Sender<crate::notifications::NotificationEnvelope>,
}

impl Default for EventHub {
    fn default() -> Self {
        Self {
            sender: tokio::sync::broadcast::channel(1024).0,
            desktop: Arc::new(RwLock::new(None)),
            notification_sender: tokio::sync::broadcast::channel(128).0,
        }
    }
}

impl EventHub {
    pub fn subscribe_notifications(
        &self,
    ) -> tokio::sync::broadcast::Receiver<crate::notifications::NotificationEnvelope> {
        self.notification_sender.subscribe()
    }

    pub fn test_desktop_notification(&self) {
        if let Some(sink) = self.desktop.read().ok().and_then(|sink| sink.clone()) {
            sink(RuntimeEvent::Notification(
                crate::notifications::NotificationEnvelope::test(),
            ));
        }
    }
    pub fn set_desktop_sink(&self, sink: EventEmitter) {
        *self.desktop.write().expect("事件接收器锁损坏") = Some(sink);
    }

    pub fn subscribe(&self) -> tokio::sync::broadcast::Receiver<RuntimeEvent> {
        self.sender.subscribe()
    }

    pub fn emitter(&self) -> EventEmitter {
        let hub = self.clone();
        Arc::new(move |event| {
            if let RuntimeEvent::Notification(notice) = &event {
                let _ = hub.notification_sender.send(notice.clone());
            }
            let sink = hub.desktop.read().ok().and_then(|sink| sink.clone());
            if let Some(sink) = sink {
                sink(event.clone());
            }
            let _ = hub.sender.send(event);
        })
    }
}
