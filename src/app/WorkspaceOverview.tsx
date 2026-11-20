import { useMemo, useState, type CSSProperties } from "react";
import AgentAvatar from "../components/AgentAvatar";
import ActionMenu from "../components/ActionMenu";
import { ScreenHeader } from "../components/ScreenHeader";
import { useI18n } from "../i18n";
import {
  IconArrowUpRight,
  IconCheck,
  IconChevronRight,
  IconFile,
  IconFolder,
  IconGit,
  IconPlus,
} from "../icons";
import type { AgentDefinition, SessionSummaryView } from "../types";
import type { AgentSection } from "./navigation";
import { useRegisterRightPanel, useRightRail } from "./right-rail";
import { OverviewRail } from "./OverviewRail";
import SessionAttention from "./SessionAttention";
import {
  ATTENTION_BADGE_TONE,
  ATTENTION_LABEL_KEY,
  ATTENTION_STATUSES,
  agentAttentionItems,
  attentionCounts,
  type AttentionItem,
} from "./session-attention";
import type { SessionRunStatus } from "./session-status";
import type { WorkspaceGroupInfo } from "./workspaces";

interface WorkspaceOverviewProps {
  section: AgentSection;
  agents: AgentDefinition[];
  agent?: AgentDefinition;
  sessions: Record<string, SessionSummaryView[]>;
  sessionStatus: (agentName: string, sessionId: string | null) => SessionRunStatus | undefined;
  sessionUnread: (agentName: string, sessionId: string | null) => boolean;
  onMarkRead: (agentName: string, sessionId: string) => void;
  onStopSession: (agentName: string, sessionId: string) => void;
  onResumeSession: (agentName: string, sessionId: string) => void;
  /** 主 Agent 按工作区分组；subagents 分区或单 Agent 视图传 null（维持平铺）。 */
  groups: WorkspaceGroupInfo[] | null;
  groupActions: {
    onOpenFiles: (path: string) => void;
    onOpenGit: (path: string) => void;
    onRemoveCustom: (path: string) => void;
  };
  onAgent: (name: string) => void;
  onSession: (name: string, id: string) => void;
  onNewSession: (name: string) => void;
  onConfigure: (name: string) => void;
  onCreate: () => void;
}

/** 折叠体 id：path 转义成 id 安全字符，encodeURIComponent 保证不同 path 不撞车。 */
function groupBodyId(path: string): string {
  return `workspace-group-${encodeURIComponent(path).replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

/** Agent 卡片：只展示有状态的 Agent，卡片上只留状态徽标，不再列会话。 */
function AgentCard({
  item,
  attention,
  onAgent,
}: {
  item: AgentDefinition;
  attention: AttentionItem[];
  onAgent: WorkspaceOverviewProps["onAgent"];
}) {
  const { t } = useI18n();
  const counts = attentionCounts(attention);
  return (
    <div className="agent-card-slot">
      <button
        type="button"
        className="surface surface-interactive agent-card"
        onClick={() => onAgent(item.name)}
      >
        <span className="agent-card-avatar">
          <AgentAvatar name={item.name} subagent={item.subagent} />
        </span>
        <span className="agent-card-id">
          <b>{item.name}</b>
          <span className="agent-card-kind">
            {item.subagent ? "Subagent" : "Agent"}
          </span>
        </span>
        <span className="agent-card-alerts">
          {ATTENTION_STATUSES.map((status) => counts[status] > 0 && (
            <span key={status} className={`badge pill ${ATTENTION_BADGE_TONE[status]}`}>
              <span className="agent-card-alert-dot" aria-hidden="true" />
              {t(ATTENTION_LABEL_KEY[status])}
              <span className="agent-card-alert-count">{counts[status]}</span>
            </span>
          ))}
        </span>
        <span className="agent-card-copy">
          {item.description || t("workspace.agentPlaceholder")}
        </span>
        <span className="agent-card-footer">
          <span
            className="agent-card-directory"
            title={item.workspace || t("workspace.defaultDirectory")}
          >
            <IconFolder />
            <span>{item.workspace || t("workspace.defaultDirectory")}</span>
          </span>
          <span
            className="agent-card-model"
            title={item.provider?.id || item.model || undefined}
          >
            <span>{t("workspace.defaultModel")}</span>
            <strong>
              {item.provider?.id || item.model || t("workspace.noModel")}
            </strong>
          </span>
        </span>
        <span className="activity-arrow">
          <IconArrowUpRight />
        </span>
      </button>
    </div>
  );
}

/** 有 Agent 但没有一个需要介入时的总览空态。 */
function AttentionEmpty({ subagents }: { subagents: boolean }) {
  const { t } = useI18n();
  return (
    <div className="empty-state attention-clear">
      <span className="icon-tile ok" aria-hidden="true"><IconCheck /></span>
      <h2>{t("workspace.attentionClearTitle")}</h2>
      <p>{t(subagents ? "workspace.attentionClearSubagents" : "workspace.attentionClearAgents")}</p>
    </div>
  );
}

/** 零 Agent 的首创引导：平铺模式与分组模式的空仓兜底共用。 */
function EmptyAgentsCard({
  subagents,
  onCreate,
}: {
  subagents: boolean;
  onCreate: WorkspaceOverviewProps["onCreate"];
}) {
  const { t } = useI18n();
  return (
    <div className="empty-card">
      <span className="icon-tile">
        <IconPlus />
      </span>
      <h3>
        {t(
          subagents ? "workspace.subagentsEmptyTitle" : "workspace.createFirst",
        )}
      </h3>
      <p>
        {t(subagents ? "workspace.subagentsEmpty" : "workspace.createHint")}
      </p>
      {!subagents && (
        <button type="button" className="btn primary" onClick={onCreate}>
          {t("nav.newAgent")}
        </button>
      )}
    </div>
  );
}

/** 工作区分组区块：组头（折叠 + 元信息 + 打开入口）+ 组体（Agent 卡片网格）。 */
function AgentGroup({
  group,
  collapsed,
  onToggle,
  attentionByAgent,
  onAgent,
  actions,
}: {
  group: WorkspaceGroupInfo;
  collapsed: boolean;
  onToggle: (path: string) => void;
  attentionByAgent: Map<string, AttentionItem[]>;
  onAgent: WorkspaceOverviewProps["onAgent"];
  actions: WorkspaceOverviewProps["groupActions"];
}) {
  const { t } = useI18n();
  const bodyId = groupBodyId(group.path);
  const removable = group.custom && group.agents.length === 0;
  return (
    <article className="workspace-group">
      <div className="workspace-group-header">
        <button
          type="button"
          className="workspace-group-toggle"
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          onClick={() => onToggle(group.path)}
        >
          <IconChevronRight expanded={!collapsed} />
          <span className="workspace-group-icon">
            <IconFolder />
          </span>
          <span
            className="workspace-group-name"
            title={group.path || undefined}
          >
            {/* 兜底组（path 为空）= 未设置工作区的 Agent，展示名走翻译。 */}
            {group.path ? group.name : t("workspace.groupUngrouped")}
          </span>
          <span className="workspace-group-meta">
            <span>
              {t(
                group.agents.length === 1
                  ? "workspace.groupAgentCountOne"
                  : "workspace.groupAgentCount",
                { count: group.agents.length },
              )}
            </span>
          </span>
        </button>
        <div className="workspace-group-actions">
          <button
            type="button"
            className="icon-btn"
            aria-label={t("workspace.groupOpenFiles")}
            title={t("workspace.groupOpenFiles")}
            onClick={() => actions.onOpenFiles(group.path)}
          >
            <IconFile />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t("workspace.groupOpenGit")}
            title={t("workspace.groupOpenGit")}
            onClick={() => actions.onOpenGit(group.path)}
          >
            <IconGit />
          </button>
          {removable && (
            <ActionMenu
              label={t("workspace.groupRemoveCustom")}
              actions={[
                {
                  label: t("workspace.groupRemoveCustom"),
                  run: () => actions.onRemoveCustom(group.path),
                  danger: true,
                },
              ]}
            />
          )}
        </div>
      </div>
      <div id={bodyId} className="workspace-group-body" hidden={collapsed}>
        {group.agents.length ? (
          <div className="agent-cards">
            {group.agents.map((item) => (
              <AgentCard
                key={item.name}
                item={item}
                attention={attentionByAgent.get(item.name) ?? []}
                onAgent={onAgent}
              />
            ))}
          </div>
        ) : (
          <div className="empty-card compact workspace-group-empty">
            <p>{t("workspace.groupNoAgents")}</p>
          </div>
        )}
      </div>
    </article>
  );
}

export default function WorkspaceOverview({
  section,
  agents,
  agent,
  sessions,
  sessionStatus,
  sessionUnread,
  onMarkRead,
  onStopSession,
  onResumeSession,
  groups,
  groupActions,
  onAgent,
  onSession,
  onNewSession,
  onConfigure,
  onCreate,
}: WorkspaceOverviewProps) {
  const { t } = useI18n();
  // 概览、子 Agent 与单 Agent 共用 "overview" 这条右栏。
  const rail = useRightRail("overview");
  useRegisterRightPanel(
    "overview",
    rail,
    agent ? t("workspace.railAgentTitle") : t("workspace.railTitle"),
  );
  const subagents = section === "subagents";
  // 折叠状态存 group.path；默认全展开，path 不在集合里即展开。
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(
    () => new Set(),
  );
  const toggleGroup = (path: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };
  const attentionByAgent = useMemo(() => {
    const map = new Map<string, AttentionItem[]>();
    for (const item of agent ? [agent] : agents) {
      map.set(item.name, agentAttentionItems(
        sessions[item.name] ?? [],
        (sessionId) => sessionStatus(item.name, sessionId),
        (sessionId) => sessionUnread(item.name, sessionId),
      ));
    }
    return map;
  }, [agent, agents, sessions, sessionStatus, sessionUnread]);
  const statusAgents = (agent ? [agent] : agents)
    .filter((item) => (attentionByAgent.get(item.name)?.length ?? 0) > 0);
  const statusAgentNames = new Set(statusAgents.map((item) => item.name));
  const statusGroups = groups
    ? groups
        .map((group) => ({
          ...group,
          agents: group.agents.filter((item) => statusAgentNames.has(item.name)),
        }))
        .filter((group) => group.agents.length > 0)
    : null;
  const recent = agent
    ? (sessions[agent.name] ?? [])
        .map((session) => ({ agent, session }))
        .sort((a, b) => b.session.lastActive - a.session.lastActive)
    : [];

  return (
    <div
      className="overview-view"
      style={{ "--right-rail-width": `${rail.width}px` } as CSSProperties}
    >
      <div className="overview-main">
        <ScreenHeader
          leading={agent ? (
            <AgentAvatar
              name={agent.name}
              subagent={agent.subagent}
              className="overview-avatar"
            />
          ) : undefined}
          title={
            agent?.name ??
            t(
              subagents
                ? "workspace.subagentsTitle"
                : agents.length
                  ? "workspace.title"
                  : "workspace.firstTitle",
            )
          }
          actions={(agent || !subagents) ? (
            agent ? (
              <>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => onNewSession(agent.name)}
                >
                  <IconPlus />
                  {t("nav.newSession")}
                </button>
                <ActionMenu
                  label={t("workspace.agentActions")}
                  actions={[
                    ...(recent[0]
                      ? [{ label: t("workspace.continue"), run: () => onSession(agent.name, recent[0].session.id) }]
                      : []),
                    { label: t("workspace.configure"), run: () => onConfigure(agent.name) },
                  ]}
                />
              </>
            ) : (
              <button type="button" className="btn primary" onClick={onCreate}>
                <IconPlus />
                {t("nav.newAgent")}
              </button>
            )
          ) : undefined}
        />
        <div className="page-scroll">
          <div className="overview-body">
          {agent?.description && (
            <p className="page-intro">{agent.description}</p>
          )}

        {agent && (
          <>
            <section className="meta-row sep agent-overview-meta" aria-label={t("workspace.agentInfo")}>
              <span title={agent.workspace || t("workspace.defaultDirectory")}>
                {agent.workspace || t("workspace.defaultDirectory")}
              </span>
              <span title={agent.provider?.id || agent.model || undefined}>
                {agent.provider?.id || agent.model || t("workspace.noModel")}
              </span>
              <span>
                {t(
                  agent.permissions.tools.length === 1
                    ? "workspace.toolsOne"
                    : "workspace.tools",
                  { count: agent.permissions.tools.length },
                )}{" "}
                / {t(`workspace.sandbox.${agent.permissions.sandbox}`)}
              </span>
            </section>
            <SessionAttention
              sessions={sessions[agent.name] ?? []}
              statusFor={(sessionId) => sessionStatus(agent.name, sessionId)}
              unreadFor={(sessionId) => sessionUnread(agent.name, sessionId)}
              onOpen={(sessionId) => onSession(agent.name, sessionId)}
              onStop={(sessionId) => onStopSession(agent.name, sessionId)}
              onResume={(sessionId) => onResumeSession(agent.name, sessionId)}
              onMarkRead={(sessionId) => onMarkRead(agent.name, sessionId)}
            />
          </>
        )}

        {/* 平铺模式：Subagents 页只列有状态的 Agent，不再列会话。 */}
        {!agent && groups === null && (
          <section className="page-section">
            <div className="section-heading section-heading-ruled">
              <h2>
                {t(subagents ? "nav.subagents" : "workspace.yourAgents")}
                <span className="section-count">{statusAgents.length}</span>
              </h2>
            </div>
            {statusAgents.length ? (
              <div className="agent-cards">
                {statusAgents.map((item) => (
                  <AgentCard
                    key={item.name}
                    item={item}
                    attention={attentionByAgent.get(item.name) ?? []}
                    onAgent={onAgent}
                  />
                ))}
              </div>
            ) : agents.length ? (
              <AttentionEmpty subagents={subagents} />
            ) : (
              <EmptyAgentsCard subagents={subagents} onCreate={onCreate} />
            )}
          </section>
        )}

        {/* 分组模式：只保留有状态 Agent 的工作区分组。 */}
        {!agent && groups !== null && (
          statusGroups && statusGroups.length ? (
            <div className="workspace-groups">
              {statusGroups.map((group) => (
                <AgentGroup
                  key={group.path}
                  group={group}
                  collapsed={collapsedGroups.has(group.path)}
                  onToggle={toggleGroup}
                  attentionByAgent={attentionByAgent}
                  onAgent={onAgent}
                  actions={groupActions}
                />
              ))}
            </div>
          ) : agents.length ? (
            <section className="page-section">
              <AttentionEmpty subagents={false} />
            </section>
          ) : (
            <section className="page-section">
              <EmptyAgentsCard subagents={false} onCreate={onCreate} />
            </section>
          )
        )}

          </div>
        <footer className="caption overview-footer">
          <span>
            {t("workspace.shortcutHint")} <kbd>Ctrl / ⌘ K</kbd>
          </span>
          <span>{t("workspace.footer")}</span>
        </footer>
        </div>
      </div>
      <OverviewRail
        controller={rail}
        agents={statusAgents}
        agent={agent}
        sessions={sessions}
        sessionStatus={sessionStatus}
        sessionUnread={sessionUnread}
        groups={statusGroups}
        onOpenFiles={groupActions.onOpenFiles}
        onOpenGit={groupActions.onOpenGit}
      />
    </div>
  );
}
