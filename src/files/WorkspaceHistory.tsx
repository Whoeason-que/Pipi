import { useId, useMemo, useState } from "react";
import { GraphRow } from "../components/GraphRow";
import { graphLaneCount, layoutGraph } from "../components/graph-layout";
import { useI18n } from "../i18n";
import { IconCaret, IconGitBranch } from "../icons";
import { invoke } from "../platform";
import { gitStatusMeta } from "./diff";
import { FileGlyph } from "./FileGlyph";
import type { WorkspaceGitCommit, WorkspaceGitCommitFile } from "./types";
import { useFileResource, type WorkspaceFilesState } from "./use-workspace-files";

export type OpenCommitDiff = (repository: string, commit: string, path: string) => void;

export function WorkspaceHistory({ state, repository, onOpenDiff, path, fill = false }: {
  state: WorkspaceFilesState;
  repository: string;
  onOpenDiff: OpenCommitDiff;
  path?: string;
  /** 独立的 History 视图：占满父容器高度，列表自己滚动。 */
  fill?: boolean;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(path === undefined);
  const [selected, setSelected] = useState<string | null>(null);
  const scope = state.store?.key ?? "";
  const history = useFileResource<WorkspaceGitCommit[]>(expanded
    ? JSON.stringify(["git-history", scope, repository, path]) : null, state.revision,
  () => invoke("workspace_git_history", { agentName: state.lookupTarget, repository, path }));
  const files = useFileResource<WorkspaceGitCommitFile[]>(expanded && selected && path === undefined
    ? JSON.stringify(["git-commit-files", scope, repository, selected]) : null, 0,
  () => invoke("workspace_git_commit_files", { agentName: state.lookupTarget, repository, commit: selected! }));
  const label = t(path === undefined ? "files.sourceControlGraph" : "files.timeline");
  const contentId = useId();
  const graph = useMemo(() => path === undefined
    ? layoutGraph((history.value ?? []).map(entry => ({ id: entry.id, parentIds: entry.parents })))
    : [], [history.value, path]);
  const lanes = Math.min(8, Math.max(1, ...graph.map(graphLaneCount)));

  return <section className={`scm-history${fill ? " scm-history-fill" : ""}`}>
    <div className="workbench-section-header">
      <button type="button" className="workbench-section-title" aria-expanded={expanded} aria-controls={contentId}
        onClick={() => setExpanded(value => !value)}>
        <IconCaret expanded={expanded} />{label}
      </button>
    </div>
    {expanded && <div className="scm-history-list" id={contentId}>
      {history.loading && <p className="file-notice" role="status">{t("common.loading")}</p>}
      {history.error && <p className="file-error" role="alert">{history.error}</p>}
      {history.value?.length === 0 && <p className="file-notice">{t("files.noCommitHistory")}</p>}
      {history.value?.map((entry, index) => {
        const opened = entry.id === selected;
        const description = [entry.subject, entry.author, entry.authoredAt, entry.id].join("\n");
        const row = graph[index];
        return <div key={entry.id}>
          <button type="button" className={`sidebar-row scm-history-row${opened ? " active" : ""}`}
            aria-expanded={path === undefined ? opened : undefined} title={description}
            onClick={() => {
              if (path !== undefined) onOpenDiff(repository, entry.id, path);
              else setSelected(opened ? null : entry.id);
            }}>
            {row ? <GraphRow row={row} lanes={lanes} current={entry.refs.some(ref => ref === "HEAD" || ref.startsWith("HEAD -> "))} />
              : <IconGitBranch />}
            <span className="scm-history-subject truncate">{entry.subject || entry.id.slice(0, 8)}</span>
            {entry.refs[0] && <span className="scm-history-ref truncate" title={entry.refs.join(", ")}>{entry.refs[0]}</span>}
            <span className="scm-history-sha">{entry.id.slice(0, 7)}</span>
          </button>
          {opened && <div className="scm-history-files">
            {row && <GraphRow row={row} lanes={lanes} continuation />}
            <div className="scm-history-file-list">
              {files.loading && <p className="file-notice" role="status">{t("common.loading")}</p>}
              {files.error && <p className="file-error" role="alert">{files.error}</p>}
              {files.value?.length === 0 && <p className="file-notice">{t("files.noCommitFiles")}</p>}
              {files.value?.map(file => <CommitFile key={file.path} file={file} onOpen={() => onOpenDiff(repository, entry.id, file.path)} />)}
            </div>
          </div>}
        </div>;
      })}
    </div>}
  </section>;
}

function CommitFile({ file, onOpen }: { file: WorkspaceGitCommitFile; onOpen: () => void }) {
  const { locale } = useI18n();
  const meta = gitStatusMeta(`${file.status} `, locale);
  const slash = file.path.lastIndexOf("/");
  return <button className="sidebar-row scm-history-file" type="button" title={file.path} onClick={onOpen}>
    <FileGlyph path={file.path} size="sm" />
    <span className="truncate">{file.path.slice(slash + 1)}</span>
    {slash >= 0 && <span className="truncate scm-directory">{file.path.slice(0, slash)}</span>}
    <span className={`scm-status-letter ${meta.tone}`} title={meta.label}>{file.status}</span>
  </button>;
}
