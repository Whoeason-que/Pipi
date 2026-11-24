//! 定义校验：保存前把不合法的组合挡在磁盘之外。
//!
//! 返回**全部**错误（`Vec`），让前端一次显示多个字段问题；存储层把错误拼成
//! 一条可读消息。规则与 `docs/automations.md` 的字段表一一对应。

use std::collections::BTreeSet;

use pipi_protocol::automation::{
    AUTOMATION_VERSION, AutomationDefinition, AutomationStep, MAX_COMMAND_BYTES, MAX_PROMPT_BYTES,
    MAX_STEPS, MAX_SUBAGENTS_LIMIT, SchedulePreset, StepKind, TriggerKind,
};

use crate::schedule::{MAX_INTERVAL_MINUTES, parse_wall_time};
use crate::template::validate_template;

/// 单步超时上限：24 小时。
pub const MAX_TIMEOUT_SECONDS: u64 = 24 * 60 * 60;
/// 展示名最多字符数。
pub const MAX_NAME_CHARS: usize = 80;
/// id 最多字符数。
pub const MAX_ID_CHARS: usize = 64;

/// 一个字段级校验错误。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidationError {
    /// 出错位置，例如 `steps[1].prompt`。
    pub path: String,
    /// 可读原因（English，供 IPC 直接显示）。
    pub message: String,
}

impl ValidationError {
    fn new(path: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            path: path.into(),
            message: message.into(),
        }
    }
}

impl std::fmt::Display for ValidationError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.path, self.message)
    }
}

impl std::error::Error for ValidationError {}

/// 路径/目录名是否合法：1..=64，首字符小写字母或数字，其余小写字母、数字或 `-`。
pub fn is_valid_id(value: &str) -> bool {
    let mut bytes = value.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    value.len() <= MAX_ID_CHARS
        && (first.is_ascii_lowercase() || first.is_ascii_digit())
        && bytes.all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// 校验一个自动化定义。
pub fn validate(definition: &AutomationDefinition) -> Result<(), Vec<ValidationError>> {
    let mut errors = Vec::new();

    if definition.version != AUTOMATION_VERSION {
        errors.push(ValidationError::new(
            "version",
            format!(
                "Unsupported automation version {} (expected {})",
                definition.version, AUTOMATION_VERSION
            ),
        ));
    }
    if !is_valid_id(&definition.id) {
        errors.push(ValidationError::new(
            "id",
            "Automation id must be 1-64 lowercase letters, digits or hyphens, starting with a letter or digit",
        ));
    }
    validate_name(&definition.name, "name", &mut errors);
    validate_trigger(definition, &mut errors);
    validate_steps(definition, &mut errors);

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

fn validate_name(name: &str, path: &str, errors: &mut Vec<ValidationError>) {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        errors.push(ValidationError::new(path, "Name cannot be empty"));
    } else if trimmed.chars().count() > MAX_NAME_CHARS {
        errors.push(ValidationError::new(
            path,
            format!("Name cannot exceed {MAX_NAME_CHARS} characters"),
        ));
    }
}

fn validate_trigger(definition: &AutomationDefinition, errors: &mut Vec<ValidationError>) {
    let trigger = &definition.trigger;
    match trigger.kind {
        TriggerKind::Manual => {
            if trigger.preset.is_some()
                || trigger.minutes.is_some()
                || trigger.time.is_some()
                || trigger.weekdays.is_some()
            {
                errors.push(ValidationError::new(
                    "trigger",
                    "A manual trigger cannot define schedule fields",
                ));
            }
        }
        TriggerKind::Schedule => {
            let Some(preset) = trigger.preset else {
                errors.push(ValidationError::new(
                    "trigger.preset",
                    "A scheduled trigger requires a preset",
                ));
                return;
            };
            match preset {
                SchedulePreset::Interval => {
                    match trigger.minutes {
                        Some(minutes) if (1..=MAX_INTERVAL_MINUTES).contains(&minutes) => {}
                        Some(_) => errors.push(ValidationError::new(
                            "trigger.minutes",
                            format!(
                                "Interval must be between 1 and {MAX_INTERVAL_MINUTES} minutes"
                            ),
                        )),
                        None => errors.push(ValidationError::new(
                            "trigger.minutes",
                            "An interval trigger requires minutes",
                        )),
                    }
                    if trigger.time.is_some() || trigger.weekdays.is_some() {
                        errors.push(ValidationError::new(
                            "trigger",
                            "An interval trigger cannot define time or weekdays",
                        ));
                    }
                }
                SchedulePreset::Daily => {
                    validate_time(trigger.time.as_deref(), errors);
                    if trigger.minutes.is_some() || trigger.weekdays.is_some() {
                        errors.push(ValidationError::new(
                            "trigger",
                            "A daily trigger cannot define minutes or weekdays",
                        ));
                    }
                }
                SchedulePreset::Weekly => {
                    validate_time(trigger.time.as_deref(), errors);
                    validate_weekdays(trigger.weekdays.as_deref(), errors);
                    if trigger.minutes.is_some() {
                        errors.push(ValidationError::new(
                            "trigger",
                            "A weekly trigger cannot define minutes",
                        ));
                    }
                }
            }
        }
    }
}

fn validate_time(time: Option<&str>, errors: &mut Vec<ValidationError>) {
    match time {
        Some(value) => {
            if let Err(error) = parse_wall_time(value) {
                errors.push(ValidationError::new("trigger.time", error.to_string()));
            }
        }
        None => errors.push(ValidationError::new(
            "trigger.time",
            "A daily or weekly trigger requires a time (HH:MM)",
        )),
    }
}

fn validate_weekdays(weekdays: Option<&[u8]>, errors: &mut Vec<ValidationError>) {
    let Some(weekdays) = weekdays else {
        errors.push(ValidationError::new(
            "trigger.weekdays",
            "A weekly trigger requires weekdays",
        ));
        return;
    };
    if weekdays.is_empty() {
        errors.push(ValidationError::new(
            "trigger.weekdays",
            "A weekly trigger requires at least one weekday",
        ));
        return;
    }
    if weekdays.len() > 7 {
        errors.push(ValidationError::new(
            "trigger.weekdays",
            "Weekdays cannot contain duplicates",
        ));
        return;
    }
    if weekdays.iter().any(|day| !(1..=7).contains(day)) {
        errors.push(ValidationError::new(
            "trigger.weekdays",
            "Weekdays must be between 1 (Monday) and 7 (Sunday)",
        ));
        return;
    }
    if weekdays.windows(2).any(|pair| pair[0] >= pair[1]) {
        errors.push(ValidationError::new(
            "trigger.weekdays",
            "Weekdays must be unique and sorted ascending",
        ));
    }
}

fn validate_steps(definition: &AutomationDefinition, errors: &mut Vec<ValidationError>) {
    if definition.steps.is_empty() {
        errors.push(ValidationError::new(
            "steps",
            "An automation requires at least one step",
        ));
        return;
    }
    if definition.steps.len() > MAX_STEPS {
        errors.push(ValidationError::new(
            "steps",
            format!("An automation cannot exceed {MAX_STEPS} steps"),
        ));
    }

    let mut seen = BTreeSet::new();
    let mut preceding: Vec<&str> = Vec::new();
    for (index, step) in definition.steps.iter().enumerate() {
        let path = format!("steps[{index}]");
        if !is_valid_id(&step.id) {
            errors.push(ValidationError::new(
                format!("{path}.id"),
                "Step id must be 1-64 lowercase letters, digits or hyphens, starting with a letter or digit",
            ));
        } else if !seen.insert(step.id.as_str()) {
            errors.push(ValidationError::new(
                format!("{path}.id"),
                format!("Duplicate step id \"{}\"", step.id),
            ));
        }
        validate_name(&step.name, &format!("{path}.name"), errors);
        validate_step_body(step, &path, &preceding, errors);
        if is_valid_id(&step.id) {
            preceding.push(step.id.as_str());
        }
    }
}

fn validate_step_body(
    step: &AutomationStep,
    path: &str,
    preceding: &[&str],
    errors: &mut Vec<ValidationError>,
) {
    if !(1..=MAX_TIMEOUT_SECONDS).contains(&step.timeout_seconds) {
        errors.push(ValidationError::new(
            format!("{path}.timeoutSeconds"),
            format!("Timeout must be between 1 and {MAX_TIMEOUT_SECONDS} seconds"),
        ));
    }
    match step.kind {
        StepKind::Agent => {
            if step.command.is_some() {
                errors.push(ValidationError::new(
                    format!("{path}.command"),
                    "An agent step cannot define a command",
                ));
            }
            if let Some(limit) = step.max_subagents
                && limit > MAX_SUBAGENTS_LIMIT
            {
                errors.push(ValidationError::new(
                    format!("{path}.maxSubagents"),
                    format!("maxSubagents cannot exceed {MAX_SUBAGENTS_LIMIT}"),
                ));
            }
            match step.prompt.as_deref() {
                Some(prompt) if prompt.trim().is_empty() => errors.push(ValidationError::new(
                    format!("{path}.prompt"),
                    "Prompt cannot be empty",
                )),
                Some(prompt) => {
                    if prompt.len() > MAX_PROMPT_BYTES {
                        errors.push(ValidationError::new(
                            format!("{path}.prompt"),
                            format!("Prompt cannot exceed {MAX_PROMPT_BYTES} bytes"),
                        ));
                    }
                    if let Err(error) = validate_template(prompt, preceding) {
                        errors.push(ValidationError::new(
                            format!("{path}.prompt"),
                            error.to_string(),
                        ));
                    }
                }
                None => errors.push(ValidationError::new(
                    format!("{path}.prompt"),
                    "An agent step requires a prompt",
                )),
            }
        }
        StepKind::Shell => {
            if step.prompt.is_some() {
                errors.push(ValidationError::new(
                    format!("{path}.prompt"),
                    "A shell step cannot define a prompt",
                ));
            }
            if step.max_subagents.is_some() {
                errors.push(ValidationError::new(
                    format!("{path}.maxSubagents"),
                    "A shell step cannot define maxSubagents",
                ));
            }
            match step.command.as_deref() {
                Some(command) if command.trim().is_empty() => errors.push(ValidationError::new(
                    format!("{path}.command"),
                    "Command cannot be empty",
                )),
                Some(command) => {
                    if command.len() > MAX_COMMAND_BYTES {
                        errors.push(ValidationError::new(
                            format!("{path}.command"),
                            format!("Command cannot exceed {MAX_COMMAND_BYTES} bytes"),
                        ));
                    }
                    if let Err(error) = validate_template(command, preceding) {
                        errors.push(ValidationError::new(
                            format!("{path}.command"),
                            error.to_string(),
                        ));
                    }
                }
                None => errors.push(ValidationError::new(
                    format!("{path}.command"),
                    "A shell step requires a command",
                )),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipi_protocol::automation::{AutomationTrigger, NotifyOn};

    fn step(id: &str, kind: StepKind) -> AutomationStep {
        AutomationStep {
            id: id.into(),
            kind,
            name: id.into(),
            prompt: (kind == StepKind::Agent).then(|| "do it".into()),
            command: (kind == StepKind::Shell).then(|| "echo hi".into()),
            timeout_seconds: 600,
            continue_on_error: false,
            max_subagents: None,
        }
    }

    fn definition() -> AutomationDefinition {
        AutomationDefinition {
            version: AUTOMATION_VERSION,
            id: "daily-deps".into(),
            name: "每日依赖体检".into(),
            enabled: true,
            trigger: AutomationTrigger::manual(),
            steps: vec![step("check", StepKind::Shell)],
            notify_on: NotifyOn::Failure,
        }
    }

    fn errors(definition: &AutomationDefinition) -> Vec<ValidationError> {
        validate(definition).expect_err("definition should be invalid")
    }

    fn has_path(errors: &[ValidationError], path: &str) -> bool {
        errors.iter().any(|error| error.path == path)
    }

    #[test]
    fn valid_definitions_pass() {
        validate(&definition()).unwrap();
        let mut daily = definition();
        daily.trigger = AutomationTrigger::daily("09:00");
        validate(&daily).unwrap();
        let mut weekly = definition();
        weekly.trigger = AutomationTrigger::weekly("09:00", vec![1, 3, 5]);
        validate(&weekly).unwrap();
        let mut interval = definition();
        interval.trigger = AutomationTrigger::interval(30);
        validate(&interval).unwrap();
    }

    #[test]
    fn version_and_identity_are_checked() {
        let mut definition = definition();
        definition.version = 2;
        definition.id = "Bad Id".into();
        definition.name = "  ".into();
        let errors = errors(&definition);
        assert!(has_path(&errors, "version"));
        assert!(has_path(&errors, "id"));
        assert!(has_path(&errors, "name"));
    }

    #[test]
    fn manual_trigger_rejects_schedule_fields() {
        let mut definition = definition();
        definition.trigger.preset = Some(SchedulePreset::Daily);
        assert!(has_path(&errors(&definition), "trigger"));
    }

    #[test]
    fn interval_requires_bounded_minutes() {
        let mut definition = definition();
        definition.trigger = AutomationTrigger::interval(30);
        definition.trigger.minutes = None;
        assert!(has_path(&errors(&definition), "trigger.minutes"));

        definition.trigger.minutes = Some(0);
        assert!(has_path(&errors(&definition), "trigger.minutes"));
        definition.trigger.minutes = Some(MAX_INTERVAL_MINUTES + 1);
        assert!(has_path(&errors(&definition), "trigger.minutes"));
        definition.trigger.minutes = Some(MAX_INTERVAL_MINUTES);
        validate(&definition).unwrap();
    }

    #[test]
    fn daily_requires_a_valid_time() {
        let mut definition = definition();
        definition.trigger = AutomationTrigger::daily("9:00");
        assert!(has_path(&errors(&definition), "trigger.time"));
        definition.trigger = AutomationTrigger::daily("24:00");
        assert!(has_path(&errors(&definition), "trigger.time"));
        definition.trigger = AutomationTrigger::daily("00:00");
        validate(&definition).unwrap();
    }

    #[test]
    fn weekly_requires_sorted_unique_weekdays() {
        let mut definition = definition();
        definition.trigger = AutomationTrigger::weekly("09:00", vec![]);
        assert!(has_path(&errors(&definition), "trigger.weekdays"));

        definition.trigger.weekdays = Some(vec![3, 1]);
        assert!(has_path(&errors(&definition), "trigger.weekdays"));

        definition.trigger.weekdays = Some(vec![1, 1]);
        assert!(has_path(&errors(&definition), "trigger.weekdays"));

        definition.trigger.weekdays = Some(vec![1, 8]);
        assert!(has_path(&errors(&definition), "trigger.weekdays"));

        definition.trigger.weekdays = Some(vec![1, 7]);
        validate(&definition).unwrap();
    }

    #[test]
    fn steps_are_unique_and_non_empty() {
        let mut definition = definition();
        definition.steps.clear();
        assert!(has_path(&errors(&definition), "steps"));

        definition.steps = vec![step("a", StepKind::Shell), step("a", StepKind::Shell)];
        assert!(has_path(&errors(&definition), "steps[1].id"));
    }

    #[test]
    fn step_body_must_match_its_type() {
        let mut definition = definition();
        definition.steps[0].prompt = Some("wrong".into());
        assert!(has_path(&errors(&definition), "steps[0].prompt"));

        definition.steps = vec![step("agent", StepKind::Agent)];
        definition.steps[0].command = Some("wrong".into());
        assert!(has_path(&errors(&definition), "steps[0].command"));

        definition.steps[0].prompt = None;
        assert!(has_path(&errors(&definition), "steps[0].prompt"));
    }

    #[test]
    fn timeouts_are_bounded() {
        for (value, valid) in [
            (0, false),
            (1, true),
            (MAX_TIMEOUT_SECONDS, true),
            (MAX_TIMEOUT_SECONDS + 1, false),
        ] {
            let mut definition = definition();
            definition.steps[0].timeout_seconds = value;
            assert_eq!(validate(&definition).is_ok(), valid, "timeout {value}");
        }
    }

    #[test]
    fn prompt_and_command_sizes_are_bounded() {
        let mut definition = definition();
        definition.steps = vec![step("agent", StepKind::Agent)];
        definition.steps[0].prompt = Some("x".repeat(MAX_PROMPT_BYTES + 1));
        assert!(has_path(&errors(&definition), "steps[0].prompt"));

        definition.steps[0].prompt = Some("x".repeat(MAX_PROMPT_BYTES));
        validate(&definition).unwrap();

        definition.steps = vec![step("shell", StepKind::Shell)];
        definition.steps[0].command = Some("x".repeat(MAX_COMMAND_BYTES + 1));
        assert!(has_path(&errors(&definition), "steps[0].command"));
    }

    #[test]
    fn template_variables_must_reference_preceding_steps() {
        let mut definition = definition();
        definition.steps = vec![
            step("first", StepKind::Shell),
            step("second", StepKind::Agent),
        ];
        definition.steps[1].prompt = Some("{{steps.first.output}}".into());
        validate(&definition).unwrap();

        definition.steps[1].prompt = Some("{{steps.second.output}}".into());
        assert!(has_path(&errors(&definition), "steps[1].prompt"));

        definition.steps[1].prompt = Some("{{unknown}}".into());
        assert!(has_path(&errors(&definition), "steps[1].prompt"));
    }

    #[test]
    fn step_count_is_bounded() {
        let mut definition = definition();
        definition.steps = (0..=MAX_STEPS)
            .map(|index| step(&format!("s{index}"), StepKind::Shell))
            .collect();
        assert!(has_path(&errors(&definition), "steps"));
    }

    #[test]
    fn validation_reports_all_errors_at_once() {
        let mut definition = definition();
        definition.id = "!".into();
        definition.name = String::new();
        definition.steps.clear();
        assert_eq!(errors(&definition).len(), 3);
    }

    #[test]
    fn max_subagents_is_agent_only_and_bounded() {
        let mut definition = definition();
        definition.steps[0].max_subagents = Some(3);
        assert!(has_path(&errors(&definition), "steps[0].maxSubagents"));

        definition.steps = vec![step("agent", StepKind::Agent)];
        definition.steps[0].max_subagents = Some(0);
        validate(&definition).unwrap();
        definition.steps[0].max_subagents = Some(3);
        validate(&definition).unwrap();
        definition.steps[0].max_subagents = Some(MAX_SUBAGENTS_LIMIT);
        validate(&definition).unwrap();
        definition.steps[0].max_subagents = Some(MAX_SUBAGENTS_LIMIT + 1);
        assert!(has_path(&errors(&definition), "steps[0].maxSubagents"));
    }

    #[test]
    fn ids_are_path_safe() {
        for valid in ["a", "a1", "daily-deps", "0x"] {
            assert!(is_valid_id(valid), "{valid} should be valid");
        }
        for invalid in [
            "",
            "A",
            "-a",
            "a_b",
            "a b",
            "a/b",
            &"a".repeat(MAX_ID_CHARS + 1),
        ] {
            assert!(!is_valid_id(invalid), "{invalid} should be invalid");
        }
    }
}
