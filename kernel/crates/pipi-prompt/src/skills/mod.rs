//! 技能中心：`SKILL.md` 发现、Agent 的 `[resources.skills].use` 解析与本地
//! store（`~/.av/skills`）的只读视图 + 启用状态。
//!
//! 安装、同步、联网与 `av` CLI 属于外围能力，已移到 `plugins/av`（暂不编译）。
//! 这里保留的写入只有「启用/禁用时编辑 `agent.toml` 的 `use`」——会话启动路径
//! 仍然只读、不联网。
//!
//! 模块划分：
//! - `model`：前端 DTO（serde camelCase）；
//! - `catalog`：`SKILL.md` 的发现、frontmatter 解析与过滤；
//! - `store`：全局 store 的布局、索引与解析（含启用所需的本地写入）；
//! - `library`：store 一览、内容校验与技能影响面；
//! - `agent_skills`：单个 Agent 的启用视图与解析锁状态；
//! - `enable`：启用 / 禁用（编辑 `use` 声明 + 维护锁）。

mod agent_skills;
pub(crate) mod catalog;
mod enable;
mod library;
mod model;
pub(crate) mod store;

pub use agent_skills::agent_skills;
pub use enable::set_skill_enabled;
pub use library::{read_store_skill, skill_usage, store_skills, verify_store_skills};
pub use model::{
    AgentSkill, AgentSkillStatus, AgentSkills, AvailableSkill, SkillLibrary, SkillUsage,
    SkillVerify, SkillVerifyStatus, SkillVersion, StoreSkill,
};
