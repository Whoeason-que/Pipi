import { useMemo, useState } from "react";
import { compactAge } from "../chat/session-age";
import { useI18n } from "../i18n";
import { IconCheck, IconPlay, IconStop } from "../icons";
import type { SessionSummaryView } from "../types";
import {
  ATTENTION_BADGE_TONE,
  ATTENTION_LABEL_KEY,
  ATTENTION_STATUSES,
  agentAttentionItems,
  attentionCounts,
  type AttentionStatus,
} from "./session-attention";
import type { SessionRunStatus } from "./session-status";

type AttentionFilter = "all" | AttentionStatus;
type ActionKind = "stop" | "resume" | "read";

const FILTERS: AttentionFilter[] = ["all", ...ATTENTION_STATUSES];

const STATUS_META: Record<
  AttentionStatus,
  {
    detailKey: string;
    dot: string;
    action: ActionKind;
    actionKey: string;
    actionTitleKey: string;
  }
> = {
  running: {
    detailKey: "workspace.attentionStreaming",
    dot: "ok halo",
    action: "stop",
    actionKey: "workspace.attentionStop",
    actionTitleKey: "workspace.attentionStopTitle",
  },
  retrying: {
    detailKey: "workspace.attentionRetrying",
    dot: "warn halo",
    action: "stop",
    actionKey: "workspace.attentionStop",
    actionTitleKey: "workspace.attentionStopTitle",
  },
  failed: {
    detailKey: "workspace.attentionFailedDetail",
    dot: "danger halo",
    action: "resume",
    actionKey: "workspace.attentionResume",
    actionTitleKey: "workspace.attentionResumeTitle",
  },
  suspended: {
    detailKey: "workspace.attentionStopped",
    dot: "suspended",
    action: "resume",
    actionKey: "workspace.attentionResume",
    actionTitleKey: "workspace.attentionResumeTitle",
  },
  unread: {
    detailKey: "workspace.attentionResultReady",
    dot: "accent halo",
    action: "read",
    actionKey: "workspace.attentionMarkRead",
    actionTitleKey: "workspace.attentionMarkReadTitle",
  },
};

function ActionIcon({ action }: { action: ActionKind }) {
  return action === "stop" ? <IconStop /> : action === "resume" ? <IconPlay /> : <IconCheck />;
}

export default function SessionAttention({
  sessions,
  statusFor,
  unreadFor,
  onOpen,
  onStop,
  onResume,
  onMarkRead,
}: {
  sessions: SessionSummaryView[];
  statusFor: (sessionId: string) => SessionRunStatus | undefined;
  unreadFor: (sessionId: string) => boolean;
  onOpen: (sessionId: string) => void;
  onStop: (sessionId: string) => void;
  onResume: (sessionId: string) => void;
  onMarkRead: (sessionId: string) => void;
}) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<AttentionFilter>("all");
  const items = useMemo(
    () => agentAttentionItems(sessions, statusFor, unreadFor),
    [sessions, statusFor, unreadFor],
  );
  const counts = useMemo(() => attentionCounts(items), [items]);
  const visible = filter === "all" ? items : items.filter((item) => item.status === filter);

  if (!items.length) {
    return (
      <section className="page-section attention-section attention-section-clear" aria-label={t("workspace.attentionTitle")}>
        <div className="empty-state attention-clear">
          <span className="icon-tile ok" aria-hidden="true"><IconCheck /></span>
          <h2>{t("workspace.attentionClearTitle")}</h2>
          <p>{t("workspace.attentionClearBody")}</p>
        </div>
      </section>
    );
  }

  return (
    <section className="page-section attention-section" aria-labelledby="agent-attention-title">
      <div className="section-heading section-heading-ruled attention-heading">
        <h2 id="agent-attention-title">
          {t("workspace.attentionTitle")} <span className="section-count">{items.length}</span>
        </h2>
        <div className="attention-filters">
          <div className="segmented" role="group" aria-label={t("workspace.attentionFilter")}>
            {FILTERS.map((value) => {
              const label = value === "all" ? t("workspace.attentionAll") : t(ATTENTION_LABEL_KEY[value]);
              const active = filter === value;
              return (
                <button
                  key={value}
                  type="button"
                  className={`segmented-item${active ? " active" : ""}`}
                  aria-pressed={active}
                  onClick={() => setFilter(value)}
                >
                  {label}
                  <span className="attention-filter-count mono">{counts[value]}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {visible.length ? (
        <div className="attention-list">
          {visible.map(({ session, status }) => {
            const meta = STATUS_META[status];
            const title = session.title || t("workspace.untitled");
            const label = t(ATTENTION_LABEL_KEY[status]);
            const age = compactAge(session.lastActive);
            const messageCount = t(
              session.messageCount === 1 ? "workspace.messagesOne" : "workspace.messages",
              { count: session.messageCount },
            );
            const actionTitle = t(meta.actionTitleKey, { title });
            return (
              <div className="attention-row" key={session.id}>
                <button
                  type="button"
                  className="attention-open"
                  onClick={() => onOpen(session.id)}
                >
                  <span className={`status-dot attention-dot ${meta.dot}`} aria-hidden="true" />
                  <span className="attention-main">
                    <span className="attention-title" title={title}>{title}</span>
                    <span className="attention-detail">
                      {t(meta.detailKey)}
                      <span className="attention-sep" aria-hidden="true">·</span>
                      {messageCount}
                    </span>
                  </span>
                  <span className={`badge pill ${ATTENTION_BADGE_TONE[status]}`}>{label}</span>
                  <time
                    className="attention-time mono"
                    dateTime={session.lastActive ? new Date(session.lastActive).toISOString() : undefined}
                    title={session.lastActive ? new Date(session.lastActive).toLocaleString() : undefined}
                  >
                    {age}
                  </time>
                </button>
                <span className="attention-action-slot">
                  <button
                    type="button"
                    className={`attention-action ${meta.action}`}
                    aria-label={actionTitle}
                    title={actionTitle}
                    onClick={() => {
                      if (meta.action === "stop") onStop(session.id);
                      else if (meta.action === "resume") onResume(session.id);
                      else onMarkRead(session.id);
                    }}
                  >
                    <ActionIcon action={meta.action} />
                    <span className="attention-action-label">{t(meta.actionKey)}</span>
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="caption attention-empty-filter">{t("workspace.attentionEmptyFilter")}</p>
      )}
      <p className="caption attention-footnote">{t("workspace.attentionFootnote")}</p>
    </section>
  );
}
