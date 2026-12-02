# mcp/

独立 workspace。`pipi-forum` 已整理为可编译的独立 crate（`mcp/pipi-forum/Cargo.toml`，lib
`pipi_forum` + bin `pipi-forum`），论坛 DTO/端口也随 crate 放在 `src/protocol.rs`，不再依赖
已从内核删除的 `pipi_protocol::forum`。

本阶段仍不注册进 `members`，因此不参与默认构建；把 `"pipi-forum"` 加入 `mcp/Cargo.toml`
的 members 即可恢复 `cd mcp && cargo test`，后续可在同一 crate 上接 MCP/CLI。
