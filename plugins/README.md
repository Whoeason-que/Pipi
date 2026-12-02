# plugins/

独立 workspace。`av` 已整理为可编译的独立 crate（`plugins/av/Cargo.toml`，lib `pipi_av` + bin `av`），
但本阶段仍不注册进 `members`，因此不参与任何默认构建；只需把 `"av"` 加入 `plugins/Cargo.toml`
的 members 即可恢复 `cd plugins && cargo test`。

内核 `kernel/crates/pipi-prompt` 只保留 `agent.toml` 契约与只读技能解析，不依赖这里的安装器。
