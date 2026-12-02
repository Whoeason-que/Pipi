export interface SessionStatsView {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  calls: number;
  avgTps?: number;
  avgLatencyS?: number;
  cacheHitPct?: number;
  contextUsed?: number;
  contextMax?: number;
  contextPercent?: number;
}

// ---- Agent 级统计（Rust stats::AgentStats 的序列化）----

export interface StatsTotalsView {
  sessions: number;
  userMessages: number;
  assistantCalls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  toolCalls: number;
  toolErrors: number;
  compactions: number;
  assistantErrors: number;
  aborted: number;
  generationMs: number;
  cost?: number;
  unpricedCalls: number;
}

export interface StatsDayView {
  dayStart: number;
  userMessages: number;
  assistantCalls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  toolCalls: number;
  toolErrors: number;
  assistantErrors: number;
  sessions: number;
  cost?: number;
  unpricedCalls: number;
}

export interface StatsModelView {
  model: string;
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  errors: number;
  cost?: number;
  unpricedCalls: number;
}

// 一天里某个模型的用量（趋势图按模型分色堆叠的数据源）。
export interface StatsModelDayView {
  dayStart: number;
  model: string;
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  errors: number;
  cost?: number;
  unpricedCalls: number;
}

export interface StatsToolView {
  name: string;
  calls: number;
  errors: number;
}

export interface StatsSessionRowView {
  id: string;
  title: string;
  startedAt: number;
  lastActive: number;
  model?: string;
  userMessages: number;
  assistantCalls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  toolCalls: number;
  toolErrors: number;
  compactions: number;
  assistantErrors: number;
  aborted: number;
  cost?: number;
  unpricedCalls: number;
}

export interface AgentStatsView {
  agentName: string;
  generatedAt: number;
  rangeDays?: number;
  totals: StatsTotalsView;
  days: StatsDayView[];
  modelDays: StatsModelDayView[];
  models: StatsModelView[];
  tools: StatsToolView[];
  sessions: StatsSessionRowView[];
  sessionsTruncated: boolean;
}

