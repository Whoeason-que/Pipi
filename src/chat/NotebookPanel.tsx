import type { AgentDefinition } from "../types";
import { Markdown } from "../Markdown";
import { useI18n } from "../i18n";
import { EmptyState } from "../components/EmptyState";
import { LoadingState } from "../components/LoadingState";
import { Notice } from "../components/Notice";
import { InspectorTabIcon } from "./inspector-tabs";
import { parsePlan } from "./notebook-plan";
import type { NotebookSnapshot } from "./notebook";

/** 右栏「笔记本」：Agent 维护的会话工作文档（计划清单 + 进度 + 走查）。 */
export function NotebookPanel({
  notebook,
  agent,
}: {
  notebook: NotebookSnapshot;
  agent: AgentDefinition;
}) {
  const { t } = useI18n();
  const progress = parsePlan(notebook.content);
  const percent = progress.total
    ? Math.round((progress.done / progress.total) * 100)
    : 0;

  return (
    <div className="file-workbench notebook-panel">
      {notebook.error ? (
        <Notice compact tone="danger">{notebook.error}</Notice>
      ) : !notebook.content ? (
        notebook.loading ? (
          <LoadingState label={t("common.loading")} />
        ) : (
          <EmptyState
            icon={<InspectorTabIcon tab="notebook" />}
            title={t("inspector.notebookEmptyTitle")}
            hint={t("inspector.notebookEmpty")}
          />
        )
      ) : (
        <>
          {progress.total > 0 && (
            <div className="notebook-progress-row">
              <span className="notebook-progress-label">
                {progress.done} / {progress.total}
              </span>
              <span
                className="notebook-progress meter"
                role="progressbar"
                aria-label={t("inspector.planProgress")}
                aria-valuenow={progress.done}
                aria-valuemin={0}
                aria-valuemax={progress.total}
              >
                <i className="meter-fill" style={{ width: `${percent}%` }} />
              </span>
            </div>
          )}
          <div className="notebook-body">
            <Markdown text={notebook.content} imageAgent={agent} />
          </div>
        </>
      )}
    </div>
  );
}
