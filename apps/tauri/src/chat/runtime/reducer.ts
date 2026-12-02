import { entryFromMessage, formatRetryDelay, formatTokens } from "./projection.ts";
import { messageFields, toolOutputImages, toolOutputText } from "./message.ts";
import type { ChatAction, ChatEntry, ChatState, MessageView } from "./types.ts";
import type { UserImage } from "../../types.ts";

function sameImages(left: UserImage[] = [], right: UserImage[] = []): boolean {
  return left.length === right.length && left.every((image, index) => image.data === right[index].data && image.mimeType === right[index].mimeType);
}

/** 消息投影：同一条消息在去重比较中只计算一次，避免逐条目重建文本与图片。 */
type MessageProjection = ReturnType<typeof messageFields>;

function sameMessage(left: ChatEntry, expected: MessageProjection): boolean {
  return left.role === expected.role
    && (expected.role !== "assistant" || left.timestamp == null || expected.timestamp == null
      || left.timestamp === expected.timestamp)
    && left.toolCallId === expected.toolCallId
    && left.text === expected.text
    && sameImages(left.images, expected.images)
    && left.thinking === expected.thinking
    && left.stopReason === expected.stopReason
    && left.errorMessage === expected.errorMessage
    && left.errorKind === expected.errorKind;
}

function updateAssistantEntry(entry: ChatEntry, message: MessageView, streaming: boolean): ChatEntry {
  const fields = messageFields(message);
  return {
    ...entry,
    ...fields,
    // 完成消息是权威快照，不能把已丢弃的 thinking / 半截工具身份带进终态。
    thinking: fields.thinking ?? (streaming ? entry.thinking : undefined),
    toolCallId: fields.toolCallId ?? (streaming ? entry.toolCallId : undefined),
    timestamp: streaming ? entry.timestamp ?? fields.timestamp : fields.timestamp ?? entry.timestamp,
    streaming,
    transient: true,
  };
}

function mergeToolMessageEntry(entry: ChatEntry, message: MessageView): ChatEntry {
  const next = entryFromMessage(message, entry.key, true);
  return {
    ...entry,
    ...next,
    toolName: next.toolName ?? entry.toolName,
    toolCallId: next.toolCallId ?? entry.toolCallId,
    toolArgs: entry.toolArgs,
    toolDetails: next.toolDetails ?? entry.toolDetails,
    toolRunning: false,
    transient: true,
  };
}

/** 把 toolResult 消息并入已有的 `tool-<id>` 条目；没有对应条目时返回 null。 */
function mergeToolResultEntry(state: ChatState, message: MessageView): ChatState | null {
  if (message.role !== "toolResult" || !message.toolCallId) return null;
  const toolKey = `tool-${message.toolCallId}`;
  if (!state.entries.some((entry) => entry.key === toolKey)) return null;
  return {
    ...state,
    entries: state.entries.map((entry) => (
      entry.key === toolKey ? mergeToolMessageEntry(entry, message) : entry
    )),
  };
}

/** 工具事件按 key 替换已有条目，缺失时追加；只扫描一次。 */
function upsertToolEntry(
  state: ChatState,
  key: string,
  build: (existing: ChatEntry | undefined) => ChatEntry,
): ChatState {
  const index = state.entries.findIndex((entry) => entry.key === key);
  const entry = build(index < 0 ? undefined : state.entries[index]);
  const entries = state.entries.slice();
  if (index < 0) entries.push(entry);
  else entries[index] = { ...entries[index], ...entry };
  return { ...state, entries };
}

function mergeHydratedEntries(state: ChatState, messages: MessageView[]): ChatEntry[] {
  const calls = new Map<string, { name: string; args: unknown }>();
  const merged = messages.map((message, index) => {
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block.type === "toolCall") calls.set(block.id, { name: block.name, args: block.arguments });
      }
    }
    const entry = entryFromMessage(message, `restored-${index}`);
    const call = message.toolCallId ? calls.get(message.toolCallId) : undefined;
    if (entry.role === "toolResult" && call && call.name === message.toolName) entry.toolArgs = call.args;
    return entry;
  });
  const established = state.entries.filter((entry) => !entry.transient);
  const anchors = new Map<string, number>();
  function acknowledge(index: number, entry: ChatEntry): void {
    merged[index] = {
      ...merged[index],
      key: entry.key,
      toolArgs: merged[index].toolArgs ?? entry.toolArgs,
      toolDetails: merged[index].toolDetails ?? entry.toolDetails,
      toolImages: merged[index].toolImages ?? entry.toolImages,
    };
  }
  // 原有持久化前缀仍相同时，保留 key 与工具详情；变化的历史由新快照决定。
  established.forEach((entry, index) => {
    if (merged[index] && hydratedEntryMatches(merged[index], entry)) {
      acknowledge(index, entry);
      anchors.set(entry.key, index);
    }
  });
  const earliestMatch = state.hydrated
    ? state.entries.filter((entry) => !entry.transient && !entry.kind).length
    : 0;
  let searchEnd = merged.length - 1;
  let before = merged.length;
  const unmatched = new Map<number, ChatEntry[]>();

  for (let index = state.entries.length - 1; index >= 0; index -= 1) {
    const liveEntry = state.entries[index];
    if (!liveEntry.transient) {
      before = anchors.get(liveEntry.key) ?? before;
      continue;
    }
    let match = -1;
    for (let candidate = Math.min(searchEnd, before - 1); candidate >= earliestMatch; candidate -= 1) {
      if (hydratedEntryMatches(merged[candidate], liveEntry)) {
        match = candidate;
        break;
      }
    }
    if (match >= 0) {
      acknowledge(match, liveEntry);
      searchEnd = match - 1;
      before = match;
    } else {
      const entries = unmatched.get(before) ?? [];
      entries.push(liveEntry);
      unmatched.set(before, entries);
    }
  }

  // 瞬时提示留在后续已确认消息之前，不能在水合后全部挪到时间线末尾。
  const result: ChatEntry[] = [];
  for (let index = 0; index <= merged.length; index += 1) {
    result.push(...(unmatched.get(index)?.reverse() ?? []));
    if (index < merged.length) result.push(merged[index]);
  }
  return result;
}

function hydratedEntryMatches(left: ChatEntry, right: ChatEntry): boolean {
  if (left.role !== right.role) return false;
  if (left.role === "assistant" && left.timestamp != null && right.timestamp != null
    && left.timestamp !== right.timestamp) return false;
  if (left.toolCallId !== undefined || right.toolCallId !== undefined) {
    return left.toolCallId !== undefined && left.toolCallId === right.toolCallId;
  }
  return sameEntryContent(left, right);
}
function sameEntryContent(left: ChatEntry, right: ChatEntry): boolean {
  return left.role === right.role
    && left.text === right.text
    && sameImages(left.images, right.images)
    && left.stopReason === right.stopReason
    && left.errorMessage === right.errorMessage
    && left.errorKind === right.errorKind;
}

// ============ 渲染分组：连续的工具调用 / thinking 折叠为一行标签 ============

function finishRunningEntries(entries: ChatEntry[]): ChatEntry[] {
  return entries.flatMap((entry) => {
    if (entry.role === "assistant" && entry.streaming) {
      return [{
        ...entry,
        text: entry.text ? `${entry.text}\n■ Aborted` : "■ Aborted",
        isError: true,
        status: entry.status ?? "aborted",
        streaming: false,
        transient: true,
      }];
    }
    if (entry.toolRunning) {
      return [{
        ...entry,
        text: `✕ ${entry.toolName ?? "Tool"} aborted`,
        isError: true,
        status: "aborted",
        toolRunning: false,
        transient: true,
      }];
    }
    return [entry];
  });
}

/**
 * 把一条已经完成的消息并入当前时间线。
 *
 * `agent_end.messages` 是切换视图期间丢失流事件时的最后兜底；正常收到
 * `message_end` 时也走同一条路径，保证两种入口的去重与工具条目合并规则一致。
 */
function applyCompletedMessage(state: ChatState, message: MessageView, key: string): ChatState {
  if (message.role === "assistant") {
    const expected = messageFields(message);
    if (state.entries.some((entry) => entry.key !== state.activeAssistantKey && sameMessage(entry, expected))) {
      return state;
    }
    const assistantKey = state.activeAssistantKey ?? key;
    const exists = state.entries.some((entry) => entry.key === assistantKey);
    return {
      ...state,
      entries: exists
        ? state.entries.map((entry) => (
          entry.key === assistantKey ? updateAssistantEntry(entry, message, false) : entry
        ))
        : [...state.entries, {
          ...entryFromMessage(message, assistantKey, true),
          streaming: false,
        }],
      activeAssistantKey: null,
    };
  }

  return appendMessage(state, message, key);
}

/** Append a completed non-assistant message unless it is already present. */
function appendMessage(state: ChatState, message: MessageView, key: string): ChatState {
  const merged = mergeToolResultEntry(state, message);
  if (merged) return merged;
  const expected = messageFields(message);
  if (state.entries.some((entry) => sameMessage(entry, expected))) return state;
  return {
    ...state,
    entries: [...state.entries, entryFromMessage(message, key, true)],
  };
}

/** Close an interrupted compaction without claiming it succeeded. */
function finishCompaction(entries: ChatEntry[], key: string | null, message?: string): ChatEntry[] {
  if (!key) return entries;
  return entries.map(entry => entry.key === key && entry.kind === "compaction"
    ? { ...entry, text: message ? "Context compaction failed" : "Compaction incomplete", errorMessage: message, status: "error" as const, transient: false }
    : entry);
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "hydrate":
      return {
        ...state,
        entries: finishCompaction(mergeHydratedEntries(state, action.messages), action.running ? null : state.activeCompactionKey),
        stats: state.stats ?? action.stats,
        running: state.liveEventSeen ? state.running : action.running,
        hydrated: true,
        activeCompactionKey: action.running ? state.activeCompactionKey : null,
      };
    case "submit_user":
      return {
        ...state,
        entries: [...state.entries, {
          key: action.key,
          role: "user",
          text: action.text,
          images: action.images,
          timestamp: Date.now(),
          transient: true,
        }],
        running: true,
        liveEventSeen: true,
      };
    case "event": {
      state = state.liveEventSeen ? state : { ...state, liveEventSeen: true };
      const event = action.event;
      switch (event.type) {
        case "agent_start":
          return { ...state, running: true };
        case "agent_end": {
          // 切换会话期间可能只收到 agent_end，不能让它把一个空时间线直接
          // 结算掉；把运行循环带回来的完整消息先合并，再结束 transient 状态。
          const messages = event.messages ?? [];
          const lastAssistant = messages.map(message => message.role).lastIndexOf("assistant");
          // active 槽位只在补回早期消息时悬挂；索引随键变化局部维护，避免每条
          // 消息都对全表 findIndex。
          let activeKey = state.activeAssistantKey;
          let activeIndex = activeKey == null ? -1 : state.entries.findIndex(entry => entry.key === activeKey);
          const recovered = messages.reduce((current, message, index) => {
            if (current.activeAssistantKey !== activeKey) {
              activeKey = current.activeAssistantKey;
              activeIndex = activeKey == null ? -1 : current.entries.findIndex(entry => entry.key === activeKey);
            }
            const active = activeIndex >= 0 ? current.entries[activeIndex] : undefined;
            // 补回漏掉的早期消息时，不能把正在流式显示的末条回复槽位消耗掉。
            // 新宿主时间戳贯穿消息生命周期；旧宿主无稳定时间戳时由末条助手兜底。
            if (active && index !== lastAssistant
              && (active.timestamp == null || message.timestamp !== active.timestamp)) {
              const next = applyCompletedMessage({ ...current, activeAssistantKey: null }, message, `${action.key}-rec-${index}`);
              const added = next.entries.length - current.entries.length;
              if (added > 0) {
                const entries = [...next.entries.slice(0, activeIndex), ...next.entries.slice(current.entries.length),
                  ...next.entries.slice(activeIndex, current.entries.length)];
                // 新条目插在 active 槽位之前，active 条目整体后移。
                activeIndex += added;
                return { ...next, entries, activeAssistantKey: current.activeAssistantKey };
              }
              return { ...next, entries: next.entries, activeAssistantKey: current.activeAssistantKey };
            }
            return applyCompletedMessage(current, message, `${action.key}-rec-${index}`);
          }, state);
          return {
            ...recovered,
            entries: finishCompaction(finishRunningEntries(recovered.entries), recovered.activeCompactionKey),
            running: false,
            activeAssistantKey: null,
            activeCompactionKey: null,
          };
        }
        case "message_start": {
          const message = event.message;
          if (message.role !== "assistant") {
            return appendMessage(state, message, action.key);
          }
          const active = state.activeAssistantKey
            ? state.entries.find((entry) => entry.key === state.activeAssistantKey)
            : undefined;
          if (active?.streaming) {
            return {
              ...state,
              entries: state.entries.map((entry) => (
                entry.key === active.key ? updateAssistantEntry(entry, message, true) : entry
              )),
              running: true,
            };
          }
          return {
            ...state,
            entries: [...state.entries, {
              ...entryFromMessage(message, action.key, true),
              text: "",
              streaming: true,
            }],
            activeAssistantKey: action.key,
            running: true,
          };
        }
        case "message_update": {
          const message = event.message;
          if (message.role !== "assistant") return state;
          const key = state.activeAssistantKey ?? action.key;
          const exists = state.entries.some((entry) => entry.key === key);
          return {
            ...state,
            entries: exists
              ? state.entries.map((entry) => (
                entry.key === key ? updateAssistantEntry(entry, message, true) : entry
              ))
              : [...state.entries, {
                ...entryFromMessage(message, key, true),
                streaming: true,
              }],
            activeAssistantKey: key,
            running: true,
          };
        }
        case "message_end": {
          const message = event.message;
          return applyCompletedMessage(state, message, action.key);
        }
        case "tool_execution_start": {
          const key = `tool-${event.toolCallId}`;
          return {
            ...upsertToolEntry(state, key, (existing) => ({
              key,
              role: "toolResult",
              text: `⚙ ${event.toolName} running…`,
              toolName: event.toolName,
              toolCallId: event.toolCallId,
              toolArgs: event.args ?? existing?.toolArgs,
              timestamp: existing?.timestamp ?? Date.now(),
              toolRunning: true,
              transient: true,
            })),
            running: true,
          };
        }
        case "tool_execution_update": {
          const key = `tool-${event.toolCallId}`;
          const partialText = toolOutputText(event.partial, "");
          if (!partialText) return state;
          return upsertToolEntry(state, key, (existing) => ({
            key,
            role: "toolResult",
            text: `⚙ ${event.toolName}\n${partialText}`,
            toolName: event.toolName,
            toolCallId: event.toolCallId,
            toolArgs: existing?.toolArgs,
            toolDetails: event.partial.details ?? existing?.toolDetails,
            toolImages: toolOutputImages(event.partial) ?? existing?.toolImages,
            toolRunning: true,
            transient: true,
          }));
        }
        case "tool_execution_end": {
          const key = `tool-${event.toolCallId}`;
          return upsertToolEntry(state, key, (existing) => ({
            key,
            role: "toolResult",
            text: event.isError
              ? `✕ ${toolOutputText(event.result, "Tool execution failed")}`
              : `⚙ ${event.toolName}`,
            toolName: event.toolName,
            toolCallId: event.toolCallId,
            toolArgs: existing?.toolArgs,
            toolDetails: event.result.details ?? existing?.toolDetails,
            toolImages: toolOutputImages(event.result) ?? existing?.toolImages,
            isError: event.isError,
            status: event.isError ? "tool-error" : undefined,
            toolRunning: false,
            transient: true,
          }));
        }

        case "retry_start": {
          // 失败的那次尝试只会渲染出工具调用块（正文一旦出现核心侧就不会重发），
          // 所以这里把流式条目整条丢掉，再补一行「重试中」提示。
          const dropped = state.activeAssistantKey;
          const retries = Math.max(0, event.maxAttempts - 1);
          return {
            ...state,
            entries: [
              ...state.entries.filter((entry) => entry.key !== dropped),
              {
                key: action.key,
                role: "assistant",
                kind: "retry",
                transient: true,
                text: `↻ Retrying in ${formatRetryDelay(event.delayMs)} (${event.attempt}/${retries}) · ${event.cause}`,
                timestamp: Date.now(),
              },
            ],
            activeAssistantKey: null,
            activeCompactionKey: state.activeCompactionKey,
            running: true,
          };
        }

        case "compaction_start":
          return {
            ...state,
            entries: [
              ...state.entries,
              {
                key: action.key,
                role: "assistant",
                kind: "compaction",
                text: "♻ Compacting context…",
                timestamp: Date.now(),
                transient: true,
              },
            ],
            running: true,
            activeCompactionKey: action.key,
          };
        case "compaction_failed": {
          const key = state.activeCompactionKey;
          return {
            ...state,
            entries: key ? finishCompaction(state.entries, key, event.message)
              : [...state.entries, { key: action.key, role: "assistant", kind: "compaction", text: "Context compaction failed", status: "error", errorMessage: event.message, timestamp: Date.now() }],
            activeCompactionKey: null,
          };
        }
        case "compaction_end": {
          const pendingKey = state.activeCompactionKey;
          // 正文说清「做了什么、省了多少」：压缩是最容易被误认为「丢消息」的动作，
          // 把策略与前后 token 摆出来，用户能判断要不要继续。
          const saved =
            event.tokensBefore != null && event.tokensAfter != null
              ? `: ${formatTokens(event.tokensBefore)} → ${formatTokens(event.tokensAfter)} tok`
                + (event.tokensBefore > 0
                  ? ` (about ${Math.round(event.tokensAfter / event.tokensBefore * 100)}% retained)`
                  : "")
              : "";
          const edited = event.strategy === "agent-edit";
          const nextEntry: ChatEntry = {
            key: pendingKey ?? action.key,
            role: "assistant",
            kind: "compaction",
            text: edited
              ? event.replaced > 0
                ? `✂ Edited context: ${event.replaced} item(s) cleared or removed${saved}`
                : `✂ Edited context${saved}`
              : event.replaced > 0
                ? `♻ Compacted context: ${event.replaced} older messages merged into the summary${saved}`
                : `♻ Compacted context${saved}`,
            summary: event.summary,
            timestamp: Date.now(),
          };
          return {
            ...state,
            entries: pendingKey
              ? state.entries.map((entry) => (entry.key === pendingKey ? nextEntry : entry))
              : [...state.entries, nextEntry],
            activeCompactionKey: null,
          };
        }

        case "turn_start":
        case "turn_end":
          return state;
      }
    }
    case "stats":
      return { ...state, stats: action.stats };
    case "running":
      return { ...state, running: action.running };
    case "reject_user":
      return {
        ...state,
        entries: state.entries.filter((entry) => entry.key !== action.key),
        running: action.running ?? false,
      };
  }
}

let fallbackId = 0;

export function createEntryKey(prefix: string): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `${prefix}-${uuid}`;
  fallbackId += 1;
  return `${prefix}-${fallbackId}`;
}
