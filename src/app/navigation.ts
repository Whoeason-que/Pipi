import { getTranslation } from "../i18n/core.ts";
import type { AgentDefinition, SessionSummaryView, SkillLibrary, ThreadSummaryView } from "../types.ts";

export type NavSection = "agents" | "skills" | "forum" | "files" | "git" | "stats" | "terminal" | "automations" | "mcp";

export type AppView =
  | { kind: "home" }
  | { kind: "create" | "skills" | "settings" | "forum" | "automations" | "mcp" }
  | { kind: "agent" | "workbench"; agentName: string }
  | { kind: "files" | "git"; agentName: string | null }
  | { kind: "terminal" }
  | { kind: "stats"; agentName: string | null }
  | { kind: "chat"; agentName: string; sessionId: string | null };

export type QuickTarget =
  | { kind: "agent"; agentName: string }
  | { kind: "chat"; agentName: string; sessionId: string }
  | { kind: "action"; action: "home" | "create" | "skills" | "settings" | "new-session" | "files" | "git" | "stats" | "terminal" | "forum" | "automations" | "mcp" }
  | { kind: "stats"; agentName: string }
  | { kind: "skill"; skillName: string }
  | { kind: "forum"; threadId?: string };
export interface QuickItem { id: string; label: string; detail: string; target: QuickTarget }

export type Translate = (path: string, params?: Record<string, string | number>) => string;

/** 默认英文（权威字典）；调用方传入 useI18n 的 t 以跟随当前语言。 */
const ENGLISH: Translate = (path, params) => getTranslation("en", path, params);

export function quickItems(
  agents: AgentDefinition[],
  sessions: Record<string, SessionSummaryView[]>,
  current: string | null,
  t: Translate = ENGLISH,
  skillLibrary?: SkillLibrary | null,
  threads?: ThreadSummaryView[] | null,
): QuickItem[] {
  const actions: QuickItem[] = [
    { id: "home", label: t("app.quickHome"), detail: t("app.quickHomeDetail"), target: { kind: "action", action: "home" } },
    { id: "stats", label: t("stats.title"), detail: t("app.quickStatsDetail"), target: { kind: "action", action: "stats" } },
    { id: "create", label: t("nav.newAgent"), detail: t("app.quickCreateAgentDetail"), target: { kind: "action", action: "create" } },
    { id: "files", label: t("app.quickFiles"), detail: current || t("app.quickWorkspaceFallback"), target: { kind: "action", action: "files" } },
    { id: "git", label: t("app.quickGit"), detail: current || t("app.quickWorkspaceFallback"), target: { kind: "action", action: "git" } },
    { id: "terminal", label: t("app.quickTerminal"), detail: t("app.quickTerminalDetail"), target: { kind: "action", action: "terminal" } },
    { id: "automations", label: t("nav.automations"), detail: t("automation.title"), target: { kind: "action", action: "automations" } },
    { id: "skills", label: t("app.quickSkills"), detail: t("app.quickSkillsDetail"), target: { kind: "action", action: "skills" } },
    { id: "mcp", label: t("app.quickMcp"), detail: t("app.quickMcpDetail"), target: { kind: "action", action: "mcp" } },
    { id: "forum", label: t("app.forum"), detail: t("app.forum") || "Forum", target: { kind: "action", action: "forum" } },
    { id: "settings", label: t("nav.openSettings"), detail: t("app.quickSettingsDetail"), target: { kind: "action", action: "settings" } },
  ];
  if (current) actions.unshift({ id: "new-session", label: t("nav.newSession"), detail: current,
    target: { kind: "action", action: "new-session" } });

  const recent = agents.flatMap(agent => (sessions[agent.name] ?? []).map(session => ({ agent, session })))
    .sort((a, b) => b.session.lastActive - a.session.lastActive);

  // 1. 各 Agent 详情 / 工作台
  const agentItems: QuickItem[] = agents.map(agent => ({
    id: `agent:${agent.name}`,
    label: agent.name,
    detail: agent.description || t("app.agentOverview"),
    target: { kind: "agent" as const, agentName: agent.name },
  }));

  // 2. 各主 Agent 统计看板 (Agent Stats)
  const statsItems: QuickItem[] = agents
    .filter(agent => !agent.subagent)
    .map(agent => ({
      id: `stats:${agent.name}`,
      label: `${agent.name} ${t("stats.title")}`,
      detail: agent.description || t("stats.subtitle"),
      target: { kind: "stats" as const, agentName: agent.name },
    }));

  // 3. 各 Agent 历史会话 (Chat Sessions)
  const sessionItems: QuickItem[] = recent.map(({ agent, session }) => ({
    id: `session:${JSON.stringify([agent.name, session.id])}`,
    label: session.title || t("workspace.untitled"),
    detail: agent.name,
    target: { kind: "chat" as const, agentName: agent.name, sessionId: session.id },
  }));

  // 4. 已安装技能清单 (Skills)
  const skillItems: QuickItem[] = (skillLibrary?.skills ?? []).map(skill => ({
    id: `skill:${skill.name}`,
    label: skill.name,
    detail: skill.description || skill.source || t("nav.skills"),
    target: { kind: "skill" as const, skillName: skill.name },
  }));

  // 5. 社区论坛主题清单 (Forum Threads)
  const forumItems: QuickItem[] = (threads ?? []).map(item => ({
    id: `forum:${item.thread.id}`,
    label: item.thread.title,
    detail: item.thread.tags?.length
      ? `${item.thread.tags.join(", ")} · ${item.thread.author}`
      : item.thread.author || t("app.forum"),
    target: { kind: "forum" as const, threadId: item.thread.id },
  }));

  return [
    ...actions,
    ...agentItems,
    ...statsItems,
    ...sessionItems,
    ...skillItems,
    ...forumItems,
  ];
}

/** 快捷选择器最多展示的匹配条数（旧的手写过滤器同样以此为上限）。 */
export const QUICK_PICKER_LIMIT = 60;

function quickTerms(query: string): string[] {
  return query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
}

function matchesQuickText(text: string, terms: string[]): boolean {
  return terms.every(term => text.includes(term));
}

function quickHaystack(item: QuickItem): string {
  return `${item.label} ${item.detail}`.toLocaleLowerCase();
}

/**
 * cmdk 的 `filter` 适配：多词 AND 子串匹配 label + detail（把 item 的 label/detail
 * 作为 `keywords` 传给 Command.Item），并按 `items` 顺序只放行前
 * `QUICK_PICKER_LIMIT` 条匹配。cmdk 会对每个条目调用一次 filter，这里按 search
 * 缓存单次扫描结果；返回 1/0 让 cmdk 自己负责隐藏、排序与键盘遍历。
 */
export function createQuickFilter(items: QuickItem[]): (value: string, search: string) => number {
  const haystacks = new Map(items.map(item => [item.id, quickHaystack(item)]));
  let cachedSearch: string | null = null;
  let visible = new Set<string>();
  return (value, search) => {
    if (search !== cachedSearch) {
      cachedSearch = search;
      const terms = quickTerms(search);
      visible = new Set();
      for (const item of items) {
        if (visible.size >= QUICK_PICKER_LIMIT) break;
        if (!terms.length || matchesQuickText(haystacks.get(item.id) ?? "", terms)) visible.add(item.id);
      }
    }
    return visible.has(value) ? 1 : 0;
  };
}

/** 与 cmdk filter 同一套语义的纯函数结果（测试与无 cmdk 的调用方使用）。 */
export function filterQuickItems(items: QuickItem[], query: string): QuickItem[] {
  const terms = quickTerms(query);
  return items
    .filter(item => !terms.length || matchesQuickText(quickHaystack(item), terms))
    .slice(0, QUICK_PICKER_LIMIT);
}
