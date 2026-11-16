//! 自动化任务的**格式**：`automation.json` 定义与 `runs/<id>.json` 运行记录。
//!
//! 这里只描述「存什么、传什么」，不做校验、时间计算或落盘：
//!
//! - 校验、调度、模板替换与文件存储在纯 crate `pipi-automation`；
//! - 调度器、执行器与命令桥在宿主 `pipi-core`。
//!
//! 定义文件是用户可写的本地文件，因此 DTO **一律 `deny_unknown_fields`**：
//! 未知字段、未知枚举值直接拒绝，避免旧版本静默忽略新语义。未来的格式升级
//! 必须同时升 [`AUTOMATION_VERSION`] 并提供迁移。
//!
//! 时间口径：触发器用本机时区的墙上时间（`HH:MM` 与星期），运行记录用
//! Unix 毫秒（前端自己按时区格式化）。这里不引入 cron 表达式或时区库。

use serde::{Deserialize, Serialize};

/// 当前定义格式版本。
pub const AUTOMATION_VERSION: u32 = 1;
/// 单个自动化最多步骤数。
pub const MAX_STEPS: usize = 20;
/// 定义文件上限（含 JSON 结构，不只是 prompt）。
pub const MAX_DEFINITION_BYTES: usize = 64 * 1024;
/// 单步 prompt 上限。
pub const MAX_PROMPT_BYTES: usize = 32 * 1024;
/// 单步 shell 命令上限。
pub const MAX_COMMAND_BYTES: usize = 16 * 1024;
/// 单步输出落进运行记录的上限。
pub const MAX_STEP_OUTPUT_BYTES: usize = 32 * 1024;
/// 单条运行记录文件上限。
pub const MAX_RUN_BYTES: usize = 1024 * 1024;
/// 每个自动化保留的运行记录条数。
pub const MAX_RUNS_PER_AUTOMATION: usize = 100;

fn default_enabled() -> bool {
    true
}

fn default_timeout_seconds() -> u64 {
    600
}

/// 一个自动化定义（`automation.json`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AutomationDefinition {
    /// 格式版本；不匹配直接拒绝。
    pub version: u32,
    /// 目录名；同时是稳定标识，保存后不随展示名变化。
    pub id: String,
    /// 展示名。
    pub name: String,
    /// 是否参与定时触发。手动运行不受影响。
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    pub trigger: AutomationTrigger,
    pub steps: Vec<AutomationStep>,
    /// 终态通知策略。
    #[serde(default)]
    pub notify_on: NotifyOn,
}

/// 触发器。`manual` 时其余字段必须缺省；`schedule` 时按 `preset` 组合字段。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AutomationTrigger {
    pub kind: TriggerKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset: Option<SchedulePreset>,
    /// `interval` 的间隔分钟数。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub minutes: Option<u32>,
    /// `daily` / `weekly` 的墙上时间，`HH:MM`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time: Option<String>,
    /// `weekly` 的星期：1=周一 .. 7=周日。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weekdays: Option<Vec<u8>>,
}

impl AutomationTrigger {
    /// 手动触发器。
    pub fn manual() -> Self {
        Self {
            kind: TriggerKind::Manual,
            preset: None,
            minutes: None,
            time: None,
            weekdays: None,
        }
    }

    /// 固定间隔触发器。
    pub fn interval(minutes: u32) -> Self {
        Self {
            kind: TriggerKind::Schedule,
            preset: Some(SchedulePreset::Interval),
            minutes: Some(minutes),
            time: None,
            weekdays: None,
        }
    }

    /// 每天固定时间触发器。
    pub fn daily(time: impl Into<String>) -> Self {
        Self {
            kind: TriggerKind::Schedule,
            preset: Some(SchedulePreset::Daily),
            minutes: None,
            time: Some(time.into()),
            weekdays: None,
        }
    }

    /// 每周若干天固定时间触发器。
    pub fn weekly(time: impl Into<String>, weekdays: Vec<u8>) -> Self {
        Self {
            kind: TriggerKind::Schedule,
            preset: Some(SchedulePreset::Weekly),
            minutes: None,
            time: Some(time.into()),
            weekdays: Some(weekdays),
        }
    }

    /// 是否参与调度。
    pub fn is_scheduled(&self) -> bool {
        self.kind == TriggerKind::Schedule
    }
}

/// 触发器类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TriggerKind {
    Manual,
    Schedule,
}

/// 调度预设。v1 不解析 cron。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SchedulePreset {
    Interval,
    Daily,
    Weekly,
}

/// 步骤类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StepKind {
    /// 在 Agent 会话里发一条 prompt。
    Agent,
    /// 在 Agent 的沙箱里跑一条 shell 命令。
    Shell,
}

/// 步骤定义。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AutomationStep {
    /// 同一自动化内唯一；模板用 `{{steps.<id>.output}}` 引用。
    pub id: String,
    #[serde(rename = "type")]
    pub kind: StepKind,
    /// 展示名。
    pub name: String,
    /// 仅 `agent` 步骤。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    /// 仅 `shell` 步骤。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// 单步超时；超时等价于失败。
    #[serde(default = "default_timeout_seconds")]
    pub timeout_seconds: u64,
    /// 失败后是否继续执行下一步。
    #[serde(default)]
    pub continue_on_error: bool,
}

/// 运行终态通知策略。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NotifyOn {
    Never,
    #[default]
    Failure,
    Always,
}

/// 一次运行的手动 / 定时来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AutomationRunTrigger {
    Manual,
    Schedule,
}

/// 整次运行的状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AutomationRunStatus {
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

impl AutomationRunStatus {
    pub fn is_terminal(self) -> bool {
        self != Self::Running
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }
}

/// 单步状态。`skipped` 表示前面的步骤失败或整次运行被取消。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AutomationStepStatus {
    #[default]
    Pending,
    Running,
    Succeeded,
    Failed,
    Cancelled,
    Skipped,
}

impl AutomationStepStatus {
    pub fn is_terminal(self) -> bool {
        !matches!(self, Self::Pending | Self::Running)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Running => "running",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
            Self::Skipped => "skipped",
        }
    }
}

/// 一次运行记录（`runs/<run-id>.json`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRun {
    pub id: String,
    pub automation_id: String,
    pub trigger: AutomationRunTrigger,
    pub status: AutomationRunStatus,
    /// 开始时间（Unix 毫秒）。列表排序用它，不依赖字符串时间。
    pub started_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    /// Agent 步骤共用的会话；纯 Shell 自动化为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default)]
    pub steps: Vec<AutomationRunStep>,
    /// 整次运行的失败原因（单步错误在 `steps[].error`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// 一条步骤的运行记录。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRunStep {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: StepKind,
    pub name: String,
    #[serde(default)]
    pub status: AutomationStepStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    /// 步骤输出（已截断到 [`MAX_STEP_OUTPUT_BYTES`]）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(id: &str, kind: StepKind) -> AutomationStep {
        AutomationStep {
            id: id.into(),
            kind,
            name: id.into(),
            prompt: (kind == StepKind::Agent).then(|| "do it".into()),
            command: (kind == StepKind::Shell).then(|| "echo hi".into()),
            timeout_seconds: 600,
            continue_on_error: false,
        }
    }

    fn definition() -> AutomationDefinition {
        AutomationDefinition {
            version: AUTOMATION_VERSION,
            id: "daily-deps".into(),
            name: "每日依赖体检".into(),
            enabled: true,
            trigger: AutomationTrigger::daily("09:00"),
            steps: vec![step("check", StepKind::Shell)],
            notify_on: NotifyOn::Failure,
        }
    }

    #[test]
    fn definition_round_trips_camel_case() {
        let json = serde_json::to_value(definition()).unwrap();
        assert_eq!(json["notifyOn"], "failure");
        assert_eq!(json["steps"][0]["type"], "shell");
        assert_eq!(json["steps"][0]["timeoutSeconds"], 600);
        assert_eq!(json["trigger"]["preset"], "daily");
        let back: AutomationDefinition = serde_json::from_value(json).unwrap();
        assert_eq!(back, definition());
    }

    #[test]
    fn unknown_definition_fields_are_rejected() {
        let mut json = serde_json::to_value(definition()).unwrap();
        json["futureField"] = serde_json::json!(true);
        assert!(serde_json::from_value::<AutomationDefinition>(json).is_err());
    }

    #[test]
    fn defaults_apply_when_optional_fields_are_absent() {
        let json = serde_json::json!({
            "version": 1,
            "id": "a",
            "name": "A",
            "trigger": { "kind": "manual" },
            "steps": [{
                "id": "s",
                "type": "agent",
                "name": "S",
                "prompt": "go"
            }]
        });
        let definition: AutomationDefinition = serde_json::from_value(json).unwrap();
        assert!(definition.enabled);
        assert_eq!(definition.notify_on, NotifyOn::Failure);
        assert_eq!(definition.steps[0].timeout_seconds, 600);
        assert!(!definition.steps[0].continue_on_error);
    }

    #[test]
    fn trigger_helpers_match_wire_shape() {
        assert_eq!(
            serde_json::to_value(AutomationTrigger::manual()).unwrap(),
            serde_json::json!({ "kind": "manual" })
        );
        assert_eq!(
            serde_json::to_value(AutomationTrigger::interval(30)).unwrap(),
            serde_json::json!({ "kind": "schedule", "preset": "interval", "minutes": 30 })
        );
        assert_eq!(
            serde_json::to_value(AutomationTrigger::weekly("09:00", vec![1, 2])).unwrap(),
            serde_json::json!({
                "kind": "schedule",
                "preset": "weekly",
                "time": "09:00",
                "weekdays": [1, 2]
            })
        );
    }

    #[test]
    fn unknown_enum_values_are_rejected() {
        let json = serde_json::json!({
            "version": 1,
            "id": "a",
            "name": "A",
            "trigger": { "kind": "cron", "expression": "* * * * *" },
            "steps": []
        });
        assert!(serde_json::from_value::<AutomationDefinition>(json).is_err());
    }

    #[test]
    fn run_record_round_trips() {
        let run = AutomationRun {
            id: "1700000000000-abcdef12".into(),
            automation_id: "daily-deps".into(),
            trigger: AutomationRunTrigger::Schedule,
            status: AutomationRunStatus::Failed,
            started_at_ms: 1_700_000_000_000,
            finished_at_ms: Some(1_700_000_001_000),
            duration_ms: Some(1_000),
            session_id: Some("1700000000000-deadbeef".into()),
            steps: vec![AutomationRunStep {
                id: "check".into(),
                kind: StepKind::Shell,
                name: "检查".into(),
                status: AutomationStepStatus::Failed,
                started_at_ms: Some(1_700_000_000_000),
                duration_ms: Some(1_000),
                output: Some("boom".into()),
                error: Some("exit 1".into()),
            }],
            error: Some("check failed".into()),
        };
        let json = serde_json::to_value(&run).unwrap();
        assert_eq!(json["startedAtMs"], 1_700_000_000_000u64);
        assert_eq!(json["steps"][0]["status"], "failed");
        let back: AutomationRun = serde_json::from_value(json).unwrap();
        assert_eq!(back, run);
    }

    #[test]
    fn status_helpers_match_wire_spelling() {
        assert_eq!(AutomationRunStatus::Succeeded.as_str(), "succeeded");
        assert!(AutomationRunStatus::Cancelled.is_terminal());
        assert!(!AutomationRunStatus::Running.is_terminal());
        assert_eq!(AutomationStepStatus::Skipped.as_str(), "skipped");
        assert!(!AutomationStepStatus::Pending.is_terminal());
    }
}
