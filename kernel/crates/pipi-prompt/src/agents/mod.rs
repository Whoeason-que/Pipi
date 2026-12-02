//! Agent 定义与注册表（Pipi 核心，pi 无对应物 —— pi 以 CLI 参数 + 全局
//! 配置承载这些信息，Pipi 把它升格为一等公民）。
//!
//! 一切皆文件：一个 Agent 就是 `~/.pipi/agents/<name>/` 下的一组文件。
//! 本模块只做两件事：从文件读取 Agent、把创建请求写成文件。
//!
//! 模块划分：`types` 清单结构与校验，`paths` 目录定位与名称安全，`registry`
//! 扫描/创建/读写，`archive` 归档与删除，`files` 可编辑 Markdown 与 memory
//! 索引，`contract` agent.toml 契约层、Agent 侧素材解析与默认模板，
//! `preparation` 会话启动的一次性准备（契约层 + 素材 + store 技能），
//! `tool_context` 工具执行上下文，`prompt` 系统提示组装；单元测试在各实现
//! 文件底部。Agent 侧素材（指令 / 记忆 / 技能来源）的路径**权威在 agent.toml**，
//! 见 `contract::agent_material`；运行期的解析入口只有 `preparation::prepare_agent`
//! 一处，工具上下文与提示词共用它的产物。

mod archive;
mod contract;
mod files;
mod paths;
mod preparation;
mod prompt;
mod registry;
mod tool_context;
mod types;

pub use archive::{
    archive_agent, delete_agent, delete_archived_agent, list_archived_agents, restore_agent,
};
pub use contract::{
    AgentInstruction, AgentMaterial, ContractLayers, DEFAULT_AGENT_CONTRACT, DEFAULT_HARNESS_DIR,
    agent_material, collect_contract_layers, contract_layers,
};
pub use files::{
    AgentEditableFiles, list_agent_editable_files, memory_index, read_agent_file, write_agent_file,
};
pub use paths::{agent_dir, carry_notebook, expand_tilde, notebook_path, validate_agent_name};
pub use preparation::{PreparedAgent, prepare_agent};
pub use prompt::{build_subagent_system_prompt, build_system_prompt_with_tools};
pub use registry::{
    create_agent, create_agent_with_instructions, ensure_default_agent, list_agents,
    list_agents_bootstrapped, load_agent, migrate_tool_lists, save_agent,
};
pub use tool_context::{build_tool_context, resolve_agent_env};
pub use types::{
    AgentDefinition, DEFAULT_AGENT_NAME, McpServerConfig, PromptScope, validate_definition,
};
