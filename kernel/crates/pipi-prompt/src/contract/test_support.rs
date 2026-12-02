//! 契约层单元测试共享夹具。
//!
//! 由 `contract/mod.rs` 以 `#[cfg(test)] mod test_support;` 声明；
//! 测试文件通过 `use crate::contract::test_support::...;` 引用。

use std::path::PathBuf;

use crate::contract::discovery::{Layer, LayerKind};
use crate::contract::schema::AgentToml;

/// 构造一个通过校验的契约层（label 同时作为 path）。
///
/// 默认按**项目层**构造（测试里的 label 多为 `agent.toml` / `agent.local.toml`
/// 这类项目层文件）；需要 Agent 层的层专属语义时用 [`agent_layer`]。
pub(crate) fn layer(label: &str, text: &str) -> Layer {
    layer_of_kind(label, text, LayerKind::Project)
}

/// 构造一个 Agent 定义目录的契约层（`~/.pipi/agents/<name>/agent.toml`）。
pub(crate) fn agent_layer(label: &str, text: &str) -> Layer {
    layer_of_kind(label, text, LayerKind::Agent)
}

pub(crate) fn layer_of_kind(label: &str, text: &str, kind: LayerKind) -> Layer {
    let config: AgentToml = toml::from_str(text).unwrap();
    config.validate().unwrap();
    Layer {
        kind,
        label: label.to_string(),
        path: PathBuf::from(label),
        config,
    }
}
