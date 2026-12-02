//! `pipi-av` 独立 crate 门面。
//!
//! 安装 / 同步 / 联网 / CLI 全部留在本 crate；内核 `pipi-prompt` 只保留
//! `agent.toml` 契约与只读技能解析，不依赖这里的安装器。

pub mod av;
