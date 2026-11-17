import { useId, useMemo, useState } from "react";
import { useI18n } from "../i18n";
import { IconCaret, IconGitBranch } from "../icons";
import { invoke } from "../platform";
import { gitStatusMeta } from "./diff";
import { FileGlyph } from "./FileGlyph";
import type { WorkspaceGitCommit, WorkspaceGitCommitFile } from "./types";
import { useFileResource, type WorkspaceFilesState } from "./use-workspace-files";

export type OpenCommitDiff = (repository: string, commit: string, path: string) => void;

export function WorkspaceHistory({ state, repository, onOpenDiff, path }: {
  state: WorkspaceFilesState;
  repository: string;
  onOpenDiff: OpenCommitDiff;
  path?: string;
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
  const graph = useMemo(() => buildGraph(history.value ?? []), [history.value]);

  return <section className="scm-history">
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
        return <div key={entry.id}>
          <button type="button" className={`scm-history-row${opened ? " active" : ""}`}
            aria-expanded={path === undefined ? opened : undefined} title={description}
            onClick={() => {
              if (path !== undefined) onOpenDiff(repository, entry.id, path);
              else setSelected(opened ? null : entry.id);
            }}>
            {path === undefined ? <GraphRow row={graph.rows[index]} width={graph.width} /> : <IconGitBranch />}
            <span className="scm-history-subject truncate">{entry.subject || entry.id.slice(0, 8)}</span>
            {entry.refs[0] && <span className="scm-history-ref truncate" title={entry.refs.join(", ")}>{entry.refs[0]}</span>}
            <span className="scm-history-sha">{entry.id.slice(0, 7)}</span>
          </button>
          {opened && <div className="scm-history-files">
            {files.loading && <p className="file-notice" role="status">{t("common.loading")}</p>}
            {files.error && <p className="file-error" role="alert">{files.error}</p>}
            {files.value?.length === 0 && <p className="file-notice">{t("files.noCommitFiles")}</p>}
            {files.value?.map(file => <CommitFile key={file.path} file={file} onOpen={() => onOpenDiff(repository, entry.id, file.path)} />)}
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
  return <button className="scm-history-file" type="button" title={file.path} onClick={onOpen}>
    <FileGlyph path={file.path} size="sm" />
    <span className="truncate">{file.path.slice(slash + 1)}</span>
    {slash >= 0 && <span className="truncate scm-directory">{file.path.slice(0, slash)}</span>}
    <span className={`scm-status-badge ${meta.tone}`} title={meta.label}>{file.status}</span>
  </button>;
}

type Segment = { from: number; to: number; color: number; start: number; end: number };
type GraphNode = { lane: number; color: number; segments: Segment[] };
type Lane = { id: string; color: number };

function buildGraph(commits: WorkspaceGitCommit[]) {
  const visible = new Set(commits.map(entry => entry.id));
  let lanes: Lane[] = [];
  let nextColor = 0;
  let width = 1;
  const rows: GraphNode[] = [];
  for (const commit of commits) {
    let lane = lanes.findIndex(entry => entry.id === commit.id);
    const incoming = lane >= 0;
    if (!incoming) {
      lane = lanes.length;
      lanes.push({ id: commit.id, color: nextColor++ });
    }
    const color = lanes[lane].color;
    const parents = commit.parents.filter(id => visible.has(id));
    const next = lanes.filter(entry => entry.id !== commit.id);
    for (const [index, id] of parents.entries()) {
      if (next.some(entry => entry.id === id)) continue;
      next.splice(lane + index, 0, { id, color: index === 0 ? color : nextColor++ });
    }
    const segments = lanes.flatMap((entry, from) => {
      if (entry.id !== commit.id) {
        return [{ from, to: next.findIndex(item => item.id === entry.id), color: entry.color, start: 0, end: 22 }];
      }
      const paths = parents.map(id => {
        const to = next.findIndex(item => item.id === id);
        return { from, to, color: next[to].color, start: 11, end: 22 };
      });
      if (incoming) paths.push({ from, to: from, color, start: 0, end: 11 });
      return paths;
    });
    rows.push({ lane, color, segments });
    width = Math.max(width, lanes.length, next.length);
    lanes = next;
  }
  return { rows, width };
}

const graphColors = ["#55a8ed", "#c083eb", "#49b888", "#dcaa56", "#e27387"];
const laneSpacing = 9;
const offset = 6;

function GraphRow({ row, width }: { row: GraphNode; width: number }) {
  return <span className="scm-lanes" aria-hidden="true" style={{ width: Math.min(8, width) * laneSpacing + offset }}>
    {row.segments.filter(segment => segment.from < 8 && segment.to >= 0 && segment.to < 8).map((segment, index) => {
      const dx = (segment.to - segment.from) * laneSpacing;
      const dy = segment.end - segment.start;
      return <span key={index} className="scm-lane-edge"
        style={{ left: offset + segment.from * laneSpacing, top: segment.start,
          height: Math.hypot(dx, dy), transform: `rotate(${-Math.atan2(dx, dy)}rad)`, backgroundColor: graphColors[segment.color % graphColors.length] }} />;
    })}
    {row.lane < 8 && <span className="scm-lane-node"
      style={{ left: offset + row.lane * laneSpacing, backgroundColor: graphColors[row.color % graphColors.length] }} />}
  </span>;
}
