import type { ChatEntry, Chip } from "../chat-runtime";
import type { SessionRuntime } from "../session-runtime";
import type { AgentDefinition, ModelConfig, SessionStatsView, SessionSummaryView } from "../types";
export interface ChatInspectorContext {
  agent: AgentDefinition;
  sessionId: string | null;
  entries: ChatEntry[];
  stats: SessionStatsView | null;
  running: boolean;
  ready: boolean;
  sessionModel: ModelConfig | null;
  isCustomModel: boolean;
  blockedCount: number;
  chipDetail: Chip | null;
  chipDetailMode: "preview" | "pinned";
  onUnpinChip: () => void;
  /** 全局会话索引：Subagent 预览用它接管 child session 的实时事件。 */
  runtime: SessionRuntime;
  /** 当前 Agent 的顶层会话（右栏会话树用；Subagent 的 child session 不在其中）。 */
  sessionList: SessionSummaryView[];
  /** 右栏会话树里切到另一条分支。 */
  onOpenSession: (sessionId: string) => void;
}
