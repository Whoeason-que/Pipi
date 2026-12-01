import { useState } from "react";
import ConfirmModal from "../components/ConfirmModal";
import { ScreenHeader } from "../components/ScreenHeader";
import { useI18n } from "../i18n";
import { IconGitBranch } from "../icons";

interface ChatToolbarProps {
  agentName: string;
  title: string;
  running: boolean;
  temporary: boolean;
  ready: boolean;
  clearing: boolean;
  /** 当前会话所在树的额外分支数；0 时不显示入口。 */
  forkCount?: number;
  onOpenSessionTree?: () => void;
  onBack?: () => void;
  onClear?: () => void | Promise<void>;
}

export default function ChatToolbar({
  agentName,
  title,
  running,
  temporary,
  ready,
  clearing,
  forkCount = 0,
  onOpenSessionTree,
  onBack,
  onClear,
}: ChatToolbarProps) {
  const { t } = useI18n();
  const [confirmClear, setConfirmClear] = useState(false);
  return (
    <ScreenHeader
      className="chat-toolbar"
      ariaLabel={t("chat.toolbar")}
      title={
        <span className="truncate chat-title" title={`${agentName} · ${title}`}>
          <button
            type="button"
            className="truncate agent-tag"
            onClick={onBack}
            disabled={!onBack}
            title={t("workspace.agentInfo")}
          >
            {agentName}
          </button>
          <span className="chat-title-separator" aria-hidden="true">·</span>
          <b>
            {temporary
              ? t("chat.agentWorkbench")
              : title}
          </b>
        </span>
      }
      actions={temporary ? (
        <>
          <span className="test-mode-chip">
            <span className={`status-dot${running ? " ok running" : ""}`} />
            {t("chat.temporaryTest")}
          </span>
          {onClear && (
            <button
              type="button"
              className="btn ghost test-clear"
              onClick={() => setConfirmClear(true)}
              disabled={!ready || running || clearing}
              title={
                running
                  ? t("chat.stopTestFirst")
                  : t("chat.clearTemporaryContext")
              }
            >
              {clearing ? t("chat.clearing") : t("chat.clearTest")}
            </button>
          )}
          {confirmClear && onClear && (
            <ConfirmModal
              title={t("chat.clearTemporaryContext")}
              message={t("chat.clearTestConfirmBody")}
              confirmLabel={t("chat.clearTest")}
              busyLabel={t("chat.clearing")}
              onConfirm={onClear}
              onCancel={() => setConfirmClear(false)}
            />
          )}
        </>
      ) : forkCount > 0 && onOpenSessionTree ? (
        <button
          type="button"
          className="btn ghost chat-forks"
          onClick={onOpenSessionTree}
          aria-label={t("chat.sessionTree")}
          title={`${t("chat.sessionTree")} · ${t(
            forkCount === 1 ? "app.sessionForkCountOne" : "app.sessionForkCount",
            { count: forkCount },
          )}`}
        >
          <IconGitBranch size={13} />
          <span className="mono">{forkCount}</span>
        </button>
      ) : undefined}
    />
  );
}
