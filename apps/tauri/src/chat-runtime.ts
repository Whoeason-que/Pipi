//! 会话视图的稳定入口：事件匹配、消息投影、标签块与聊天状态机。
//!
//! 实现按改动理由拆在 `chat/runtime/`：wire 类型、事件身份、消息投影基元、
//! 条目构造、渲染块与 reducer。原有导入路径保持有效，不在组件里改 import。

export * from "./chat/runtime/types.ts";
export * from "./chat/runtime/events.ts";
export * from "./chat/runtime/message.ts";
export * from "./chat/runtime/projection.ts";
export * from "./chat/runtime/blocks.ts";
export * from "./chat/runtime/reducer.ts";
