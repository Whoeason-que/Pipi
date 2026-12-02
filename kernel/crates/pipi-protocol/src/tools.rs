//! 工具端口：执行结果、执行上下文、工具 trait 与注册表容器。
//!
//! 内置工具的**实现**在 `pipi-tools`（bash / read / write / edit / memory /
//! notebook），组合工具在宿主（`pipi-core::tools`）—— 两侧都实现这里的
//! [`AgentTool`]，引擎只认这个 trait 与 [`ToolRegistry`] 容器。
//! 「按权限装配哪些内置工具」是实现的策略，见 `pipi_tools::builtin_registry`。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::permissions::{PermissionsConfig, SandboxMode, SandboxPolicy};
use crate::{AbortSignal, Tool, ToolResultContent};

/// 工具执行结果。对应 pi 的 `AgentToolResult`。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolOutput {
    pub content: Vec<ToolResultContent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub terminate: bool,
}

impl ToolOutput {
    pub fn text(text: impl Into<String>) -> ToolOutput {
        ToolOutput {
            content: vec![ToolResultContent::Text { text: text.into() }],
            details: None,
            terminate: false,
        }
    }
}

/// 工具执行上下文：工作目录、memory 目录、受信任读取根、权限、沙箱、中止信号。
///
/// `resolved_env` 是 av 契约解析出的**完整**子进程环境（会话启动时解析一次），
/// bash 等 spawn 点以它整体重建环境变量。
#[derive(Clone)]
pub struct ToolContext {
    pub workspace: PathBuf,
    pub memory_dir: Option<PathBuf>,
    /// 当前会话的 notebook 文件（`~/.pipi/agents/<name>/notebooks/<session>.md`）。
    /// 没有会话身份（子 Agent、临时测试上下文）时为 None，notebook 工具不注册。
    pub notebook_path: Option<PathBuf>,
    /// 除工作目录外允许 `read` 访问的受信任目录（例如 Agent 的 skills/）。
    pub read_roots: Vec<PathBuf>,
    pub permissions: Arc<PermissionsConfig>,
    pub sandbox: SandboxMode,
    /// Explicit per-run policy, when session mode must not inherit process-wide
    /// escape valves. Absent preserves the Agent's legacy sandbox behavior.
    pub sandbox_policy_override: Option<SandboxPolicy>,
    pub resolved_env: Arc<BTreeMap<String, String>>,
    pub abort: AbortSignal,
}

impl ToolContext {
    /// 本次运行的能力清单。bash / 后台任务把它交给 `pipi-sandbox` helper，
    /// 由内核执行；`danger-full-access` 返回的 policy 不启用（显式逃生门）。
    pub fn sandbox_policy(&self) -> SandboxPolicy {
        self.sandbox_policy_override
            .clone()
            .unwrap_or_else(|| SandboxPolicy::for_workspace(self.sandbox, &self.workspace))
    }

    /// 沙箱下的写入约束（移植自 codex 的 SandboxMode 语义）：
    /// - `danger-full-access`：不限制
    /// - `workspace-write`：只能写工作目录内
    /// - `read-only`：禁止写文件（memory 除外 —— 那是 Agent 自己的脑子）
    pub fn ensure_writable(&self, path: &Path) -> Result<(), String> {
        match self.sandbox {
            SandboxMode::DangerFullAccess => Ok(()),
            SandboxMode::ReadOnly => {
                Err("Sandbox policy is read-only: file writing is prohibited".into())
            }
            SandboxMode::WorkspaceWrite => {
                crate::permissions::resolve_write_target(&self.workspace, path)
                    .map(|_| ())
                    .map_err(|_| {
                        format!(
                            "Sandbox policy is workspace-write: {} is outside workspace {}",
                            path.display(),
                            self.workspace.display()
                        )
                    })
            }
        }
    }
}

/// 工具 trait。对应 pi 的 `AgentTool`（typebox schema 换成 JSON Schema）。
#[async_trait]
pub trait AgentTool: Send + Sync {
    /// 注册名。内置工具是固定字符串；外部来源（MCP）的名字在运行时才知道，
    /// 所以返回借用而不是 `&'static str`。
    fn name(&self) -> &str;
    fn description(&self) -> String;
    fn parameters(&self) -> Value;
    /// 有副作用、不适合与其他调用并发的工具（如 bash）返回 true。
    fn requires_sequential(&self) -> bool {
        false
    }
    async fn execute(
        &self,
        ctx: &ToolContext,
        args: &Value,
        on_update: &(dyn Fn(ToolOutput) + Send + Sync),
    ) -> Result<ToolOutput, String>;
}

/// Host-owned authorization at the tool boundary. A refusal is returned as a
/// tool error; callers must never execute the operation after refusal or abort.
#[async_trait]
pub trait ToolGate: Send + Sync {
    async fn authorize(
        &self,
        call_id: &str,
        name: &str,
        args: &Value,
        abort: &crate::AbortSignal,
    ) -> Result<(), String>;
}

/// 把相对路径解析到工作目录下（绝对路径原样通过）。同 pi 的 path-utils。
pub fn resolve_path(workspace: &Path, path: &str) -> PathBuf {
    let requested = Path::new(path);
    if requested.is_absolute() {
        requested.to_path_buf()
    } else {
        workspace.join(requested)
    }
}

/// `read` 的解析结果：canonical 目标 + 命中的 canonical 信任根。
///
/// 调用方直接拿 `root` 打开目录句柄，不要重新 canonicalize 全部根 —— 那会
/// 让「已校验」和「实际打开」之间多出一次可能失败/漂移的换算。
pub struct ResolvedReadPath {
    pub path: PathBuf,
    pub root: PathBuf,
}

/// 解析并校验 `read` 的目标，只允许工作目录或受信任读取根内的现有文件。
///
/// 目标和每个根都会先 canonicalize；因此 `..` 与指向外部的符号链接都按
/// 真实路径判断。返回 canonical 目标与命中的 canonical 根，供调用方直接读取。
pub fn resolve_read_path(
    workspace: &Path,
    read_roots: &[PathBuf],
    path: &str,
) -> Result<ResolvedReadPath, String> {
    let requested = resolve_path(workspace, path);
    let target = std::fs::canonicalize(&requested)
        .map_err(|e| format!("Cannot read file {path}: failed to resolve path (file does not exist or link is invalid): {e}"))?;

    let mut roots = Vec::with_capacity(read_roots.len() + 1);
    roots.push(workspace.to_path_buf());
    roots.extend(read_roots.iter().cloned());
    for root in roots {
        let canonical_root = std::fs::canonicalize(&root).map_err(|e| {
            format!(
                "Cannot read file {path}: failed to verify trusted read directory {}: {e}",
                root.display()
            )
        })?;
        let metadata = std::fs::metadata(&canonical_root).map_err(|e| {
            format!(
                "Cannot read file {path}: failed to verify trusted read directory {}: {e}",
                canonical_root.display()
            )
        })?;
        if !metadata.is_dir() {
            return Err(format!(
                "Cannot read file {path}: read root {} is not a directory",
                canonical_root.display()
            ));
        }
        if target == canonical_root || target.starts_with(&canonical_root) {
            return Ok(ResolvedReadPath {
                path: target,
                root: canonical_root,
            });
        }
    }

    Err(format!(
        "Reading {path} is rejected: path is not within workspace or trusted skill directories"
    ))
}

/// Validate the supported JSON Schema constraints recursively before dispatch.
/// Unknown keywords remain the server's responsibility; this is not a complete
/// JSON Schema implementation and never resolves external references.
pub fn validate_args(parameters: &Value, args: &Value) -> Result<(), String> {
    if !args.is_object() {
        return Err("Tool arguments must be a JSON object".into());
    }
    validate_value(parameters, args, "$", 0)
}

fn validate_value(schema: &Value, value: &Value, path: &str, depth: usize) -> Result<(), String> {
    if depth > 64 {
        return Err(format!("{path}: schema nesting exceeds 64 levels"));
    }
    if schema == &Value::Bool(false) {
        return Err(format!("{path}: value is not allowed"));
    }
    let Some(object) = schema.as_object() else {
        return Ok(());
    };
    let matches_type = |kind: &str| match kind {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "boolean" => value.is_boolean(),
        "null" => value.is_null(),
        "number" => value.is_number(),
        "integer" => {
            value.as_i64().is_some()
                || value.as_u64().is_some()
                || value.as_f64().is_some_and(|n| n.fract() == 0.0)
        }
        _ => true,
    };
    if let Some(kind) = object.get("type") {
        let valid = match kind {
            Value::String(kind) => matches_type(kind),
            Value::Array(kinds) => kinds.iter().filter_map(Value::as_str).any(matches_type),
            _ => true,
        };
        if !valid {
            return Err(format!("{path}: incorrect parameter type"));
        }
    }
    if let Some(options) = object.get("enum").and_then(Value::as_array)
        && !options.contains(value)
    {
        return Err(format!("{path}: value is not in the allowed choices"));
    }
    if let Some(expected) = object.get("const")
        && expected != value
    {
        return Err(format!(
            "{path}: value does not match the required constant"
        ));
    }
    if let Some(number) = value.as_f64() {
        if object
            .get("minimum")
            .and_then(Value::as_f64)
            .is_some_and(|min| number < min)
            || object
                .get("maximum")
                .and_then(Value::as_f64)
                .is_some_and(|max| number > max)
        {
            return Err(format!("{path}: number is outside the allowed range"));
        }
    }
    if let Some(values) = value.as_array() {
        if object
            .get("minItems")
            .and_then(Value::as_u64)
            .is_some_and(|min| (values.len() as u64) < min)
            || object
                .get("maxItems")
                .and_then(Value::as_u64)
                .is_some_and(|max| values.len() as u64 > max)
        {
            return Err(format!("{path}: array length is outside the allowed range"));
        }
        if let Some(items) = object.get("items") {
            for (index, item) in values.iter().enumerate() {
                validate_value(items, item, &format!("{path}[{index}]"), depth + 1)?;
            }
        }
    }
    if let Some(values) = value.as_object() {
        if let Some(required) = object.get("required").and_then(Value::as_array) {
            for name in required.iter().filter_map(Value::as_str) {
                if !values.contains_key(name) {
                    return Err(format!("Missing required parameter: {path}.{name}"));
                }
            }
        }
        let properties = object.get("properties").and_then(Value::as_object);
        for (name, item) in values {
            if let Some(child) = properties.and_then(|properties| properties.get(name)) {
                validate_value(child, item, &format!("{path}.{name}"), depth + 1)?;
            } else if !object.contains_key("patternProperties")
                && object.get("additionalProperties") == Some(&Value::Bool(false))
            {
                return Err(format!("{path}.{name}: unknown parameter"));
            } else if let Some(child @ Value::Object(_)) = object.get("additionalProperties") {
                validate_value(child, item, &format!("{path}.{name}"), depth + 1)?;
            }
        }
    }
    for keyword in ["allOf", "anyOf", "oneOf"] {
        if let Some(variants) = object.get(keyword).and_then(Value::as_array) {
            let count = variants
                .iter()
                .filter(|variant| validate_value(variant, value, path, depth + 1).is_ok())
                .count();
            let valid = match keyword {
                "allOf" => count == variants.len(),
                "anyOf" => count > 0,
                _ => count > 0,
            };
            if !valid {
                return Err(format!("{path}: does not match {keyword} schema"));
            }
        }
    }
    Ok(())
}

/// 一次运行可用的工具集合。宿主往里注入自己的工具（Agent 组合、后台任务），
/// 内置工具由 `pipi_tools::builtin_registry` 按权限装配。
pub struct ToolRegistry {
    tools: Vec<Arc<dyn AgentTool>>,
}

impl ToolRegistry {
    pub fn new(tools: Vec<Arc<dyn AgentTool>>) -> ToolRegistry {
        ToolRegistry { tools }
    }

    /// 由运行时注入需要额外执行能力的工具（例如 Agent 组合工具）。基础文件
    /// 工具仍由 `pipi_tools::builtin_registry` 按权限自动构造。
    pub fn push(&mut self, tool: Arc<dyn AgentTool>) {
        self.tools.push(tool);
    }

    pub fn wire_tools(&self) -> Vec<Tool> {
        self.tools
            .iter()
            .map(|t| Tool {
                name: t.name().to_string(),
                description: t.description(),
                parameters: t.parameters(),
            })
            .collect()
    }

    pub fn get(&self, name: &str) -> Option<Arc<dyn AgentTool>> {
        self.tools.iter().find(|t| t.name() == name).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_nested_tool_arguments_before_dispatch() {
        let schema = json!({"type":"object", "required":["edits"], "additionalProperties":false,
            "properties":{"edits":{"type":"array","minItems":1,"items":{"type":"object", "required":["value"], "properties":{"value":{"type":"integer","minimum":1}}}}}});
        assert!(validate_args(&schema, &json!({"edits":[{"value":3}]})).is_ok());
        assert!(validate_args(&schema, &json!({"edits":[{"value":"x"}]})).is_err());
        assert!(validate_args(&schema, &json!({"edits":[{}]})).is_err());
        assert!(validate_args(&schema, &json!({"edits":[],"extra":true})).is_err());
        assert!(validate_args(&schema, &json!({"edits":[{"value":0}]})).is_err());
    }
}
