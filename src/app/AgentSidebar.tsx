import { useEffect, useState } from "react";
import { IconChevronRight, IconEye, IconPlus } from "../icons";
import ActionMenu from "../components/ActionMenu";
import AgentAvatar from "../components/AgentAvatar";
import { SidebarPane } from "../components/SidebarPane";
import type { AgentDefinition, SessionSummaryView } from "../types";
import { useI18n } from "../i18n";
import {
  buildSessionTree,
  sessionTreeEntries,
  sessionTreeNodes,
  visibleSessions,
  type SessionTreeEntry,
} from "../chat/session-tree";
import { compactAge } from "../chat/session-age";
import type { AgentSection } from "./navigation";
import {
  sessionStatusLabel,
  type SessionRunStatus,
} from "./session-status";

export interface AgentSidebarProps {
  section: AgentSection;
  agents: AgentDefinition[];
  archivedAgents: AgentDefinition[];
  selected: string | null;
  chatOpen: boolean;
  /** 当前打开的会话 id（高亮它所在的那棵会话树）。 */
  viewSessionId: string | null;
  archivedOpen: boolean;
  sessionsFor: (agent: AgentDefinition) => SessionSummaryView[];
  archivedSessionsByAgent: Record<string, SessionSummaryView[]>;
  showArchived: boolean;
  onToggleArchivedSessions: () => void;
  sessionStatus: (agentName: string, sessionId: string | null) => SessionRunStatus | undefined;
  sessionUnread: (agentName: string, sessionId: string | null) => boolean;
  onSelectAgent: (name: string) => void;
  onConfigure: (name: string) => void;
  onStartNewSession: (name: string) => void;
  /** 打开某棵会话树的最新会话；分叉本身在右栏会话树里切换。 */
  onOpenSession: (name: string, id: string) => void;
  onArchiveAgent: (name: string) => void;
  onDeleteAgent: (name: string, archived: boolean) => void;
  onRestoreAgent: (name: string) => void;
  onArchiveSession: (name: string, id: string) => void;
  onRestoreSession: (name: string, id: string) => void;
  onDeleteSession: (name: string, id: string, archived: boolean) => void;
  onToggleArchivedOpen: () => void;
}

export default function AgentSidebar(props: AgentSidebarProps) {
  const { t } = useI18n();
  // 默认只展开当前 Agent：全部展开时一屏只剩截断的会话标题。
  // 记“已展开”而不是“已折叠”，Agent 列表异步到达时也不会全部弹开。
  const [expandedAgents, setExpandedAgents] = useState<Set<string>>(
    () => new Set(props.selected ? [props.selected] : []),
  );
  // 从概览/最近活动跳到另一个 Agent 的会话时，左栏要跟着展开那一段。
  useEffect(() => {
    const active = props.selected;
    if (!active) return;
    setExpandedAgents(previous => previous.has(active) ? previous : new Set(previous).add(active));
  }, [props.selected]);
  const toggleAgent = (name: string) => {
    setExpandedAgents((previous) => {
      const next = new Set(previous);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };
  const subagents = props.section === "subagents";
  const group = t(subagents ? "nav.subagents" : "nav.agents");
  const renderAgent = (agent: AgentDefinition) => {
    const activeSessions = props.sessionsFor(agent);
    const archivedSessions = props.archivedSessionsByAgent[agent.name] ?? [];
    const archivedIds = new Set(archivedSessions.map((session) => session.id));
    const sessions = visibleSessions(
      [...activeSessions, ...archivedSessions].sort((a, b) => b.lastActive - a.lastActive),
      archivedIds,
      props.showArchived,
    );
    const expanded = expandedAgents.has(agent.name);
    const statusById = new Map(sessions.map((session) =>
      [session.id, props.sessionStatus(agent.name, session.id)] as const,
    ));
    const unreadById = new Map(sessions.map((session) =>
      [session.id, props.sessionUnread(agent.name, session.id)] as const,
    ));
    const chatOnAgent = props.chatOpen && props.selected === agent.name;
    const currentSessionId = chatOnAgent ? props.viewSessionId : null;
    // 当前会话落在哪棵树，就高亮哪一行；草稿/未落分支的会话高亮 Agent 头部行。
    const repoActive =
      chatOnAgent &&
      !sessions.some((session) => session.id === currentSessionId);
    const roots = sessionTreeEntries(buildSessionTree(sessions), archivedIds);
    const now = Date.now();
    // 左栏一行代表一棵会话树：显示树内最近活跃的会话，分叉数放行尾徽标。
    const renderRoot = (entry: SessionTreeEntry) => {
      const nodes = sessionTreeNodes(entry.root);
      const tip = entry.tip.session;
      const nodeStatuses = nodes.map((node) => statusById.get(node.session.id));
      const status: SessionRunStatus | undefined = nodeStatuses.includes("running")
        ? "running"
        : nodeStatuses.includes("retrying")
          ? "retrying"
          : nodeStatuses.includes("error")
            ? "error"
            : nodeStatuses.includes("suspended")
              ? "suspended"
              : nodeStatuses.includes("completed")
                ? "completed"
                : undefined;
      const unread = nodes.some((node) => unreadById.get(node.session.id));
      // 状态只落成行首一个 5px 点；完成态被读过后就没有点。
      const state = status === "completed" ? (unread ? "unread" : null) : status;
      const current = chatOnAgent && nodes.some((node) => node.session.id === currentSessionId);
      const tipArchived = archivedIds.has(tip.id);
      const rootArchived = archivedIds.has(entry.root.session.id);
      const title = tip.title || t("workspace.untitled");
      const rootTitle = entry.root.session.title || t("workspace.untitled");
      const age = compactAge(tip.lastActive, now);
      return (
        <div key={entry.root.session.id} className="repo-branch">
          <div
            className={`sidebar-row session branch-row${current ? " active" : ""}${tipArchived ? " archived-session" : ""}`}
          >
            <button
              type="button"
              className="session-link"
              disabled={tipArchived}
              title={
                tipArchived ? t("app.restoreSessionToOpen") : status
                  ? `${title} · ${sessionStatusLabel(status, unread, t)}`
                  : title
              }
              onClick={() => props.onOpenSession(agent.name, tip.id)}
              aria-current={current ? "page" : undefined}
            >
              <span className="truncate session-title fade-end">{title}</span>
              {state && <span className={`session-state ${state}`} aria-hidden="true" />}
              {age && (
                <span
                  className="session-when mono"
                  title={new Date(tip.lastActive).toLocaleString()}
                >
                  {age}
                </span>
              )}
            </button>
            <ActionMenu
              label={t(rootArchived ? "app.archivedSessionMenu" : "app.sessionMenu", { title: rootTitle })}
              actions={[
                rootArchived
                  ? { label: t("app.restoreSession"), run: () => props.onRestoreSession(agent.name, entry.root.session.id) }
                  : { label: t("app.archiveSession"), run: () => props.onArchiveSession(agent.name, entry.root.session.id) },
                {
                  label: t("app.deleteSession"),
                  danger: true,
                  run: () => props.onDeleteSession(agent.name, entry.root.session.id, rootArchived),
                },
              ]}
            />
          </div>
        </div>
      );
    };
    return (
      <div className="agent" key={agent.name}>
        <div
          className={`sidebar-row agent-row${(props.selected === agent.name && !props.chatOpen) || repoActive ? " active" : ""}`}
        >
          <button
            type="button"
            className="agent-marker"
            aria-expanded={expanded}
            aria-controls={`agent-sessions-${agent.name}`}
            aria-label={t(
              expanded ? "app.collapseAgentSessions" : "app.expandAgentSessions",
              { name: agent.name },
            )}
            onClick={() => toggleAgent(agent.name)}
          >
            <AgentAvatar
              name={agent.name}
              subagent={agent.subagent}
              className="agent-row-avatar"
            />
            <span className="agent-row-chevron" aria-hidden="true">
              <IconChevronRight />
            </span>
          </button>
          <button
            type="button"
            className="agent-name"
            title={agent.name}
            aria-current={
              (props.selected === agent.name && !props.chatOpen) || repoActive
                ? "page"
                : undefined
            }
            onClick={() => props.onSelectAgent(agent.name)}
          >
            <span className="fade-end">{agent.name}</span>
          </button>
          <span className="agent-row-actions">
            <button
              type="button"
              className="icon-btn compact"
              aria-label={t("app.newSessionFor", { name: agent.name })}
              title={t("nav.newSession")}
              onClick={() => props.onStartNewSession(agent.name)}
            >
              <IconPlus />
            </button>
            <ActionMenu
              label={t("app.agentMenu", { name: agent.name })}
              actions={[
                {
                  label: t("app.agentOverview"),
                  run: () => props.onSelectAgent(agent.name),
                },
                {
                  label: t("workspace.configure"),
                  run: () => props.onConfigure(agent.name),
                },
                {
                  label: t("app.archiveAgent"),
                  run: () => props.onArchiveAgent(agent.name),
                },
                {
                  label: t("app.deleteAgent"),
                  danger: true,
                  run: () => props.onDeleteAgent(agent.name, false),
                },
              ]}
            />
          </span>
        </div>
        {expanded && (
          <div className="sessions" id={`agent-sessions-${agent.name}`}>
            {roots.map(renderRoot)}
          </div>
        )}
      </div>
    );
  };
  return (
    <SidebarPane
      title={group}
      count={props.agents.length}
      actions={
        <button
          type="button"
          className={`icon-btn${props.showArchived ? " active" : ""}`}
          title={t(props.showArchived ? "app.hideArchivedSessions" : "app.showArchivedSessions")}
          aria-label={t(props.showArchived ? "app.hideArchivedSessions" : "app.showArchivedSessions")}
          aria-pressed={props.showArchived}
          onClick={props.onToggleArchivedSessions}
        >
          <IconEye />
        </button>
      }
    >
    <nav className="agents agent-sidebar" aria-label={t("app.groupAndSessions", { group })}>
      <section className="agent-sidebar-group">
        {props.agents.map(renderAgent)}
        {!props.agents.length && (
          <div className="caption sidebar-note">
            {t(
              subagents
                ? "workspace.subagentsEmpty"
                : "workspace.createFirst",
            )}
          </div>
        )}
      </section>
      {props.archivedAgents.length > 0 && (
        <section className="agent-sidebar-group">
          <button
            type="button"
            className="caption archive-toggle"
            aria-expanded={props.archivedOpen}
            onClick={props.onToggleArchivedOpen}
          >
            <IconChevronRight expanded={props.archivedOpen} />
            {t("nav.archivedAgents")}{" "}
            <span className="archive-toggle-meta">
              {props.archivedAgents.length}
            </span>
          </button>
          {props.archivedOpen &&
            props.archivedAgents.map((agent) => (
              <div className="sidebar-row agent-row archived-agent" key={agent.name}>
                <span className="truncate session-title fade-end">{agent.name}</span>
                <ActionMenu
                  label={t("app.archivedAgentMenu", { name: agent.name })}
                  actions={[
                    {
                      label: t("app.restoreAgent"),
                      run: () => props.onRestoreAgent(agent.name),
                    },
                    {
                      label: t("app.deleteAgent"),
                      danger: true,
                      run: () => props.onDeleteAgent(agent.name, true),
                    },
                  ]}
                />
              </div>
            ))}
        </section>
      )}
    </nav>
    </SidebarPane>
  );
}
