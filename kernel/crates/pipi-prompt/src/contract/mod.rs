//! `agent.toml` 环境契约（原 av 的契约内核）。
//!
//! 只保留 Agent 运行时需要的部分：结构校验、向上发现与分层合并、最终环境解析、
//! 工具链断言与路径布局。技能包的安装/同步/联网与 `av` CLI 已移到
//! `plugins/av`（暂不编译），这里不再依赖网络。
//!
//! 模块分工：
//! - [`schema`]：agent.toml 结构 + fail-closed 校验（未知键拒绝、保留命名空间）；
//! - [`contract_edit`]：契约文本的保格式编辑（`skills.use` 增删）；
//! - [`discovery`]：cwd 向上发现最近 `agent.toml` + `agent.local.toml` 本地层；
//! - [`merge`]：分层合并（标量覆盖、映射按键合并、数组整体替换）；
//! - [`resolve`]：最终子进程环境解析（inherit/ignore/set/path-prepend/secrets/AV_*）；
//! - [`requires`]：工具链断言，只校验不安装；
//! - [`paths`]：`AV_HOME` / `PIPI_HOME` 与数据目录布局（唯一拼装点）。

pub mod contract_edit;
pub mod discovery;
pub mod merge;
pub mod paths;
pub mod requires;
pub mod resolve;
pub mod schema;

pub(crate) use discovery::load_layer;
pub use discovery::{
    Discovered, Layer, LayerKind, discover, find_project_root, load_contract_file, resolve_path,
};
pub use merge::{Merged, MergedEnv, merge_layers};
pub use requires::{check_requires, lookup_command, probe_version, version_satisfies};
pub use resolve::{ResolvedEnv, collect_process_env, resolve_env};
pub use schema::AgentToml;

#[cfg(test)]
pub(crate) mod test_support;
