# plugins/

独立 workspace 占位。`av`（技能安装 / 同步 / 联网 / CLI）源码保留在这里，但暂不注册为 crate
（不参与编译）；`kernel/crates/pipi-prompt` 只保留 `agent.toml` 契约与只读解析。
