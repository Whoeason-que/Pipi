//! 自动化任务：定义校验、调度计划、模板替换与文件存储。
//!
//! 这是**纯 crate**：不依赖 tokio、不联网、不知道 Agent 目录布局。根路径由
//! 宿主传入（`<agent-dir>/automations`），执行器与调度器在 `pipi-core`。
//!
//! | 模块 | 职责 |
//! | --- | --- |
//! | [`validate`] | 字段、步骤唯一性、触发器组合、模板变量 |
//! | [`schedule`] | 本机时区的 `next_run_after` 与墙上时间解析 |
//! | [`template`] | 单遍变量替换与保存期校验 |
//! | [`store`] | 定义与运行记录的原子读写、revision 冲突检测、保留策略 |
//!
//! 设计文档见 `docs/automations.md`。

mod schedule;
mod store;
mod template;
mod validate;

pub use schedule::{
    ScheduleError, local_rfc3339, next_run_after, next_run_at_ms, now_local, parse_wall_time,
};
pub use store::{
    AutomationListEntry, AutomationStore, AutomationSummary, definition_revision, new_run_id,
    truncate_error, truncate_output,
};
pub use template::{TemplateContext, TemplateError, render_template, validate_template};
pub use validate::{ValidationError, validate};
