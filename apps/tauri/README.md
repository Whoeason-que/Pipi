# Pipi（桌面应用）

Pipi 的 React 前端与 Tauri 薄壳。核心引擎在仓库的 `kernel/` workspace；运行时数据在 `~/.pipi/agents/`。

- 前端：`src/`（状态投影见 `session-runtime.ts` / `session-controller.ts`；UI 只订阅快照）
- 壳：`pipi/`（只做 IPC 转发；`commands.rs` 不含业务逻辑）
- 契约测试：`ui-tests/`（以 `kernel/crates/pipi-core/src/commands.rs` 为准核对三方）
- 开发：`npm run dev`（唯一入口，桌面窗口 + 1420；普通浏览器打开 1420 只显示入口提示）
- 构建：`npm run tauri:build`

设计文档、文件布局与领域约定见仓库根 `README.md` 与 `AGENTS.md`。
