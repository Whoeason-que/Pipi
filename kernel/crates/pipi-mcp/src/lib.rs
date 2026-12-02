//! MCP（Model Context Protocol）的 stdio 客户端。
//!
//! 协议与进程管理交给官方 [`rmcp`](https://docs.rs/rmcp) SDK；本 crate 只保留
//! 宿主需要的工具子集与 wire DTO 映射，不认识 Pipi 的 Agent、权限或工具 DTO。
//! 调用方（宿主 `pipi-core`）负责按 Agent 定义装配 [`Command`]（沙箱、env、
//! 工作目录），并把 [`McpToolDef`] 适配成自己的工具实现。
//!
//! 进程所有权仍然在宿主这一侧：`rmcp` 的 stdio transport 接受我们构造好的
//! [`Command`]，并用 `process-wrap` 的 `ProcessGroup` 包住整个进程组；退出时
//! 的 `SIGTERM` / `SIGKILL` 都落到整组，`npx` / `uvx` 的孙进程不会继续持有
//! 管道。工具清单的页数 / 总字节 / 条数三重限额、stderr 尾与单次请求超时也
//! 保留在这一层，宿主看到的行为与自研客户端一致。
//!
//! 当前只启用 `rmcp` 的 `client` + `transport-child-process` 特性，不链入
//! reqwest；未来要加 streamable HTTP 时先改 `architecture.toml` 对
//! `pipi-mcp` 的 forbid 口径。

mod client;
mod error;
mod protocol;

pub use client::{ConnectOptions, McpClient};
pub use error::McpError;
pub use protocol::{CallToolResult, ContentPart, McpToolDef, ServerInfo};
pub use tokio::process::Command;
