//! av —— Agent 运行时环境契约（agent.toml）。
//!
//! 标准本体是 `agent.toml`，解析/发现/合并/校验全部纯函数化，宿主（pipi-core）
//! 与 `av` CLI 消费同一份实现。
//!
//! 模块分工：
//! - [`schema`]：agent.toml 结构 + fail-closed 校验（未知键拒绝、保留命名空间）；
//! - [`contract_edit`]：契约文本的保格式编辑（`skills.use` 增删，CLI 与应用共用）；
//! - [`discovery`]：cwd 向上发现最近 `agent.toml` + `agent.local.toml` 本地层；
//! - [`merge`]：分层合并（标量覆盖、映射按键合并、数组整体替换）；
//! - [`resolve`]：最终子进程环境解析（inherit/ignore/set/path-prepend/secrets/AV_*）；
//! - [`requires`]：工具链断言，只校验不安装；
//! - [`skills`]：SKILL.md 的发现、解析与过滤（供宿主渲染技能索引）；
//! - [`sources`]：安装源解析（skills.sh 短名 / git URL / 本地目录）与浅取；
//! - [`install`]：安装、同步与更新的管线；
//! - [`store`]：全局技能 store（`~/.av/skills`）——安装、锁文件与解析；
//! - [`paths`]：av 家目录与 Pipi 数据根的路径布局（唯一拼装点）；
//! - `net`：skills.sh 搜索客户端（`search` feature，默认开启；只供 av CLI 使用）。

mod cli;

pub mod contract_edit;
pub mod discovery;
pub mod install;
pub mod merge;
#[cfg(feature = "search")]
pub(crate) mod net;
pub mod paths;
pub mod requires;
pub mod resolve;
pub mod schema;
pub mod skills;
pub mod sources;
pub mod store;

pub(crate) use discovery::load_layer;
pub use discovery::{
    Discovered, Layer, LayerKind, discover, find_project_root, load_contract_file, resolve_path,
};
pub use merge::{Merged, MergedEnv, merge_layers};
pub use requires::{check_requires, lookup_command, probe_version, version_satisfies};
pub use resolve::{ResolvedEnv, collect_process_env, resolve_env};
pub use schema::AgentToml;
pub use skills::{SkillMeta, filter_skills_by_name, load_skill_sources, parse_frontmatter};

#[cfg(test)]
pub(crate) mod test_support;

/// av CLI 的入口。bin `av` 只调这里；参数分发在私有 `cli` 模块。
pub fn run_cli() -> std::process::ExitCode {
    cli::run()
}
