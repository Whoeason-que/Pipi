import { useMemo, useState } from "react";
import { compactAge, formatFullDateTime } from "../time";
import { Segmented } from "../components/Segmented";
import { StatusDot } from "../components/StatusDot";
import { useI18n } from "../i18n";
import { IconCheck, IconPlay, IconStop } from "../icons";
import type { SessionSummaryView } from "../types";
import {
  ATTENTION_PRESENTATION,
  ATTENTION_STATUSES,
  agentAttentionItems,
  attentionCounts,
  type AttentionAction,
  type AttentionStatus,
} from "./session-attention";
import type { SessionRunStatus } from "./session-status";

type AttentionFilter = "all" | AttentionStatus;

const FILTERS: AttentionFilter[] = ["all", ...ATTENTION_STATUSES];

function ActionIcon({ action }: { action: AttentionAction }) {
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
          <Segmented
            ariaLabel={t("workspace.attentionFilter")}
            value={filter}
            onChange={setFilter}
            options={FILTERS.map((value) => ({
              value,
              label: (
                <>
                  {value === "all" ? t("workspace.attentionAll") : t(ATTENTION_PRESENTATION[value].labelKey)}
                  <span className="attention-filter-count mono">{counts[value]}</span>
                </>
              ),
            }))}
          />
        </div>
      </div>

      {visible.length ? (
        <div className="attention-list">
          {visible.map(({ session, status }) => {
            const meta = ATTENTION_PRESENTATION[status];
            const title = session.title || t("workspace.untitled");
            const label = t(meta.labelKey);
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
                  <StatusDot className="attention-dot" tone={meta.dot} halo={meta.halo} />
                  <span className="attention-main">
                    <span className="attention-title" title={title}>{title}</span>
                    <span className="attention-detail">
                      {t(meta.detailKey)}
                      <span className="attention-sep" aria-hidden="true">·</span>
                      {messageCount}
                    </span>
                  </span>
                  <span className={`badge pill ${meta.badgeTone}`}>{label}</span>
                  <time
                    className="attention-time mono"
                    dateTime={session.lastActive ? new Date(session.lastActive).toISOString() : undefined}
                    title={session.lastActive ? formatFullDateTime(session.lastActive) : undefined}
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
