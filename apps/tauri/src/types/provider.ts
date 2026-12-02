export type ApiKind = "anthropic-messages" | "openai-completions";

/**
 * 提供商协议的来源（Rust 侧 settings::ApiMode）：
 * `auto`（默认）= 协议由系统按模型目录与运行期实证决定；`manual` = 用户把
 * `ProviderConfig.api` 钉死，系统不改写、也不做换协议协商。
 */
export type ApiMode = "auto" | "manual";

export const API_MODE_LABELS: Record<ApiMode, string> = {
  auto: "Auto",
  manual: "Pinned",
};
export const API_LABELS: Record<ApiKind, string> = {
  "anthropic-messages": "Anthropic",
  "openai-completions": "OpenAI-compatible",
};

/**
 * 「固定模式不会自动改写」的统一提示文案：目录标注的协议与钉死的协议冲突时，
 * 模型选择器（ModelPicker）与聊天里的换模型弹窗共用同一句。
 */
export function pinnedProtocolHint(conflict: ApiKind, providerApi: ApiKind): string {
  return `The catalog lists this model on the ${API_LABELS[conflict]} protocol, but this provider is pinned to `
    + `${API_LABELS[providerApi]}. Pinned mode never rewrites the protocol; switch to "Auto" to follow the model.`;
}
export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelConfig {
  id: string;
  name: string;
  api: ApiKind;
  baseUrl: string;
  maxTokens: number;
  contextWindow: number;
  /** 未设置时沿用模型默认思考行为；随模型绑定持久化。 */
  reasoningEffort?: ReasoningEffort | null;
}

export interface ProviderConfig {
  id: string;
  name: string;
  /** 该条目声明的协议：`apiMode === "auto"` 时是最后回退，`manual` 时是钉死值。 */
  api: ApiKind;
  /** 协议由谁决定（默认 auto：系统按模型目录与运行期实证决定）。 */
  apiMode: ApiMode;
  baseUrl: string;
  envKey?: string | null;
  apiKey?: string | null;
}

/** 压缩行为开关（Rust 侧 settings::CompactionSettings）。 */
