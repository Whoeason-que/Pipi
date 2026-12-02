//! 模板替换：`{{variable}}` 的单遍展开。
//!
//! 只在保存时校验、运行时展开。变量集合固定（见设计文档），未知变量直接报错，
//! 不静默留空。替换是单遍的：展开进去的文本不会被再次扫描，避免把上一步输出
//! 里的 `{{...}}` 当成新模板执行（注入面）。

use std::collections::BTreeMap;

/// 模板语法或变量错误。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TemplateError {
    /// `{{` 没有对应的 `}}`。
    Unclosed { offset: usize },
    /// `{{}}` 或只有空白。
    Empty { offset: usize },
    /// 变量名不在允许集合里（保存期：未知变量或引用了后面的步骤）。
    UnknownVariable { name: String },
    /// 变量名包含非法字符。
    InvalidVariable { name: String },
}

impl std::fmt::Display for TemplateError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unclosed { offset } => {
                write!(formatter, "Unclosed template variable at byte {offset}")
            }
            Self::Empty { offset } => write!(formatter, "Empty template variable at byte {offset}"),
            Self::UnknownVariable { name } => {
                write!(formatter, "Unknown template variable \"{name}\"")
            }
            Self::InvalidVariable { name } => {
                write!(formatter, "Invalid template variable name \"{name}\"")
            }
        }
    }
}

impl std::error::Error for TemplateError {}

/// 运行时上下文。`prev` 对第一步等于 `input`，由调用方决定。
#[derive(Debug, Clone, Default)]
pub struct TemplateContext {
    pub input: String,
    pub prev: String,
    /// 已完成步骤的输出，键是步骤 id。
    pub steps: BTreeMap<String, String>,
    pub automation_name: String,
    pub agent_name: String,
    pub workspace: String,
    pub run_started_at: String,
}

/// 保存期校验：变量必须已知，步骤引用必须是**前面**的步骤。
pub fn validate_template(template: &str, preceding_step_ids: &[&str]) -> Result<(), TemplateError> {
    walk(template, |name| validate_variable(name, preceding_step_ids))
}

/// 运行期展开。缺失的步骤输出视为错误（正常路径不会发生：保存期已保证只
/// 引用前面的步骤，执行器按顺序写入输出）。
pub fn render_template(template: &str, context: &TemplateContext) -> Result<String, TemplateError> {
    let mut output = String::with_capacity(template.len());
    let mut rest = template;
    let mut consumed = 0;
    while let Some(start) = rest.find("{{") {
        let offset = consumed + start;
        output.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let end = after.find("}}").ok_or(TemplateError::Unclosed { offset })?;
        let name = after[..end].trim();
        if name.is_empty() {
            return Err(TemplateError::Empty { offset });
        }
        output.push_str(value_for(name, context)?);
        consumed = offset + 2 + end + 2;
        rest = &after[end + 2..];
    }
    output.push_str(rest);
    Ok(output)
}

fn value_for<'a>(name: &str, context: &'a TemplateContext) -> Result<&'a str, TemplateError> {
    match name {
        "input" => Ok(context.input.as_str()),
        "prev" => Ok(context.prev.as_str()),
        "automation.name" => Ok(context.automation_name.as_str()),
        "agent.name" => Ok(context.agent_name.as_str()),
        "workspace" => Ok(context.workspace.as_str()),
        "run.startedAt" => Ok(context.run_started_at.as_str()),
        _ => {
            if let Some(step_id) = step_reference(name) {
                return context
                    .steps
                    .get(step_id)
                    .map(String::as_str)
                    .ok_or_else(|| TemplateError::UnknownVariable {
                        name: name.to_string(),
                    });
            }
            Err(TemplateError::UnknownVariable {
                name: name.to_string(),
            })
        }
    }
}

/// 遍历模板里的变量名并交给 `check`；不产生输出。
fn walk(
    template: &str,
    mut check: impl FnMut(&str) -> Result<(), TemplateError>,
) -> Result<(), TemplateError> {
    let mut rest = template;
    let mut consumed = 0;
    while let Some(start) = rest.find("{{") {
        let offset = consumed + start;
        let after = &rest[start + 2..];
        let end = after.find("}}").ok_or(TemplateError::Unclosed { offset })?;
        let name = after[..end].trim();
        if name.is_empty() {
            return Err(TemplateError::Empty { offset });
        }
        check(name)?;
        consumed = offset + 2 + end + 2;
        rest = &after[end + 2..];
    }
    Ok(())
}

fn validate_variable(name: &str, preceding_step_ids: &[&str]) -> Result<(), TemplateError> {
    if !name
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
    {
        return Err(TemplateError::InvalidVariable {
            name: name.to_string(),
        });
    }
    if matches!(
        name,
        "input" | "prev" | "automation.name" | "agent.name" | "workspace" | "run.startedAt"
    ) {
        return Ok(());
    }
    if let Some(step_id) = step_reference(name) {
        if preceding_step_ids.contains(&step_id) {
            return Ok(());
        }
        return Err(TemplateError::UnknownVariable {
            name: name.to_string(),
        });
    }
    Err(TemplateError::UnknownVariable {
        name: name.to_string(),
    })
}

/// `steps.<id>.output` -> `Some(<id>)`。
fn step_reference(name: &str) -> Option<&str> {
    let inner = name.strip_prefix("steps.")?.strip_suffix(".output")?;
    (!inner.is_empty()).then_some(inner)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn context() -> TemplateContext {
        TemplateContext {
            input: "手动输入".into(),
            prev: "上一步输出".into(),
            steps: BTreeMap::from([
                ("check".to_string(), "检查结果".to_string()),
                ("build".to_string(), "构建结果".to_string()),
            ]),
            automation_name: "每日体检".into(),
            agent_name: "Q-Framework".into(),
            workspace: "/repo".into(),
            run_started_at: "2026-11-15T09:00:00+08:00".into(),
        }
    }

    #[test]
    fn expands_every_supported_variable() {
        let template = "{{automation.name}} | {{agent.name}} | {{workspace}} | {{run.startedAt}}\n\
                        input={{input}}\nprev={{prev}}\ncheck={{steps.check.output}}";
        let rendered = render_template(template, &context()).unwrap();
        assert_eq!(
            rendered,
            "每日体检 | Q-Framework | /repo | 2026-11-15T09:00:00+08:00\n\
             input=手动输入\nprev=上一步输出\ncheck=检查结果"
        );
    }

    #[test]
    fn whitespace_inside_braces_is_ignored() {
        let rendered = render_template("a{{  input  }}b", &context()).unwrap();
        assert_eq!(rendered, "a手动输入b");
    }

    #[test]
    fn substitution_is_single_pass() {
        let mut context = context();
        context.input = "{{prev}}".into();
        let rendered = render_template("{{input}}", &context).unwrap();
        assert_eq!(rendered, "{{prev}}");
    }

    #[test]
    fn unknown_variable_is_rejected_at_runtime() {
        assert_eq!(
            render_template("{{nope}}", &context()),
            Err(TemplateError::UnknownVariable {
                name: "nope".into()
            })
        );
        assert_eq!(
            render_template("{{steps.missing.output}}", &context()),
            Err(TemplateError::UnknownVariable {
                name: "steps.missing.output".into()
            })
        );
    }

    #[test]
    fn unclosed_and_empty_variables_are_rejected() {
        assert!(matches!(
            render_template("{{input", &context()),
            Err(TemplateError::Unclosed { .. })
        ));
        assert!(matches!(
            render_template("{{   }}", &context()),
            Err(TemplateError::Empty { .. })
        ));
    }

    #[test]
    fn save_time_validation_only_allows_preceding_steps() {
        validate_template("{{input}} {{prev}} {{steps.first.output}}", &["first"]).unwrap();
        assert_eq!(
            validate_template("{{steps.second.output}}", &["first"]),
            Err(TemplateError::UnknownVariable {
                name: "steps.second.output".into()
            })
        );
        validate_template("{{input}}", &[]).unwrap();
    }

    #[test]
    fn invalid_variable_names_are_rejected() {
        assert!(matches!(
            validate_template("{{foo bar}}", &[]),
            Err(TemplateError::InvalidVariable { .. })
        ));
        assert!(matches!(
            validate_template("{{foo/bar}}", &[]),
            Err(TemplateError::InvalidVariable { .. })
        ));
    }

    #[test]
    fn repeated_variables_are_all_expanded() {
        let rendered = render_template("{{input}}-{{input}}", &context()).unwrap();
        assert_eq!(rendered, "手动输入-手动输入");
    }

    #[test]
    fn literal_text_without_variables_passes_through() {
        let rendered = render_template("plain text\nwith newline", &context()).unwrap();
        assert_eq!(rendered, "plain text\nwith newline");
    }
}
