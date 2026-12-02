import type { UserImage } from "../../types.ts";
import type { ChatState, EntryStatus, MessageContentView, MessageView, ToolOutputView, ToolResultContentView } from "./types.ts";

export function hasVisibleText(text: string): boolean {
  return text.replace(/\u200b/g, "").trim().length > 0;
}

/** 最新用户消息之后尚无有效响应；空的 message_start 不代表模型已经开始输出。 */
export function isAwaitingResponse(state: ChatState): boolean {
  if (!state.running) return false;
  for (let index = state.entries.length - 1; index >= 0; index--) {
    const entry = state.entries[index];
    if (entry.role === "user") return true;
    if (entry.kind || entry.role === "toolResult" || entry.toolCallId
      || hasVisibleText(entry.text) || entry.thinking?.trim()
      || entry.status || entry.stopReason || entry.errorMessage) return false;
  }
  return false;
}

export function messageStatus(message: MessageView): EntryStatus | undefined {
  if (message.role === "toolResult" && message.isError) return "tool-error";
  if (message.role !== "assistant") return undefined;
  if (message.stopReason === "aborted") return "aborted";
  if (message.errorMessage || message.stopReason === "error") return "error";
  return undefined;
}

export function messageText(message: MessageView): string {
  let text = "";
  if (typeof message.content === "string") {
    text = message.content;
  } else if (Array.isArray(message.content)) {
    // toolCall 块不产出正文占位符：工具调用由正文的标签行与右栏详情承载
    text = message.content
      .map((content) => {
        if (content.type === "text" || content.type === "toolResultText") return content.text;
        return "";
      })
      .join("");
  }
  if (text) return text;
  if (message.errorMessage) return `⚠ ${message.errorMessage}`;
  if (message.stopReason === "aborted") return "■ Aborted";
  if (message.stopReason === "error") return "⚠ Agent returned an error";
  return "";
}

export function messageThinking(message: MessageView): string | undefined {
  if (Array.isArray(message.content)) {
    const thinking = message.content
      .map((content) => (content.type === "thinking" ? content.thinking : ""))
      .join("");
    return thinking || undefined;
  }
  return undefined;
}

export function toolOutputText(result: ToolOutputView | undefined, fallback: string): string {
  const text = result?.content
    .map((content) => (content.type === "text" ? content.text : ""))
    .filter(Boolean)
    .join("\n");
  return text || fallback;
}

/** 工具结果里的图片（data URI 由渲染层拼）。 */
export function toolOutputImages(result: ToolOutputView | undefined): UserImage[] | undefined {
  const images = result?.content
    .filter((content): content is Extract<ToolResultContentView, { type: "image" }> => content.type === "image")
    .map(({ data, mimeType }) => ({ data, mimeType }));
  return images?.length ? images : undefined;
}

function firstToolCallId(message: MessageView): string | undefined {
  if (Array.isArray(message.content)) {
    for (const block of message.content) {
      if (block.type === "toolCall") return block.id;
    }
  }
  return undefined;
}

/** 历史里的「压缩摘要」消息：回放出的首条 User 消息就是它（见 Rust 侧
 * `session::summary_message`）。重开会话时把它还原成折叠条目，而不是一条
 * 裸露的用户气泡。 */
export function extractCompactionSummary(message: MessageView): string | null {
  if (message.role !== "user" || typeof message.content !== "string") return null;
  const match = /^<compaction summary>\n([\s\S]*?)\n<\/compaction summary>\s*$/.exec(
    message.content,
  );
  const summary = match?.[1]?.trim();
  return summary ? summary : null;
}

/** 消息到界面的基础字段投影；流式与终态更新共用。 */
export function messageFields(message: MessageView) {
  const status = messageStatus(message);
  return {
    role: message.role,
    text: messageText(message),
    images: message.role === "user" && Array.isArray(message.content) ? message.content.filter((part): part is Extract<MessageContentView, { type: "image" }> => part.type === "image").map(({ data, mimeType }) => ({ data, mimeType })) : undefined,
    toolImages: message.role === "toolResult" && Array.isArray(message.content) ? message.content.filter((part): part is Extract<MessageContentView, { type: "image" }> => part.type === "image").map(({ data, mimeType }) => ({ data, mimeType })) : undefined,
    thinking: messageThinking(message),
    toolName: message.toolName,
    toolDetails: message.role === "toolResult" ? message.details : undefined,
    // 纯工具调用的助手消息正文为空，用首个调用 ID 充当去重/水合匹配的判别符
    toolCallId: message.toolCallId ?? firstToolCallId(message),
    isError: message.isError || status !== undefined,
    status,
    errorMessage: message.errorMessage ?? undefined,
    errorKind: message.errorKind ?? undefined,
    stopReason: message.stopReason,
    usage: message.usage,
    durationMs: message.durationMs ?? undefined,
    timestamp: message.timestamp,
  };
}
