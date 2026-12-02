import { useMemo, useState } from "react";
import { useI18n } from "../i18n";
import { IconFile, IconGit } from "../icons";
import type { AgentDefinition } from "../types";
import { ExplorerSidebar } from "./ExplorerSidebar";
import { FilePreview, type PreviewSource } from "./FilePreview";
import { SourceControlSidebar } from "./SourceControlSidebar";
import { WorkspaceQuickOpen } from "./WorkspaceQuickOpen";
import { useWorkspaceFiles } from "./use-workspace-files";
import { commitTab, type WorkspaceMode } from "./workspace-view";
import type { WorkspaceDiff, WorkspaceFile } from "./types";

/**
 * 右栏的工作区视图：复用左栏侧栏（bare 模式）+ 栏内 FilePreview。
 * 状态（选中标签 / 展开目录 / 滚动）按 (agent, workspace, mode) 存进同一份
 * WorkspaceViewStore 键，与 File/Git 页共享 sessionStorage，但实例独立——
 * 栏内选择不回写主页面的内存快照，「在文件中打开」仍走 onOpenFile 跳转。
 */
export function RailWorkspacePanel({ agent, mode, active, running, onOpenFile }: {
  agent: Pick<AgentDefinition, "name" | "workspace">;
  mode: WorkspaceMode;
  active: boolean;
  running: boolean;
  onOpenFile?: (path: string) => void;
}) {
  const { t } = useI18n();
  const target = useMemo(() => ({
    name: agent.name,
    workspace: agent.workspace ?? `~/.pipi/agents/${agent.name}/workspace`,
  }), [agent.name, agent.workspace]);
  const state = useWorkspaceFiles(target, mode, active, running);
  const { store, view, preview, selected } = state;
  const [quickOpen, setQuickOpen] = useState(false);
  const [applyingHunk, setApplyingHunk] = useState(false);
  const [hunkError, setHunkError] = useState<string | null>(null);
  const path = selected?.path ?? null;
  const previewIdentity = view.selected;
  const source: PreviewSource | null = !preview.value ? null
    : mode === "git" || selected?.mode === "commit"
      ? { type: "git", diff: preview.value as WorkspaceDiff }
      : { type: "file", file: preview.value as WorkspaceFile };
  const staged = selected?.mode === "staged";
  const hunkVersion = source?.type === "git" ? source.diff.hunkVersion : undefined;
  const hunkRepository = source?.type === "git" ? source.diff.repositoryPath : undefined;
  const hunkAction = hunkVersion && hunkRepository !== undefined && path && previewIdentity ? {
    label: t(staged ? "files.unstageHunk" : "files.stageHunk"),
    disabled: applyingHunk || preview.refreshing,
    run: (hunk: number) => {
      setApplyingHunk(true);
      setHunkError(null);
      void state.gitAction(hunkRepository, { kind: staged ? "unstageHunk" : "stageHunk", path, hunk, version: hunkVersion })
        .catch(error => { setHunkError(String(error)); state.refresh(); })
        .finally(() => setApplyingHunk(false));
    },
  } : undefined;

  return <div className={`rail-workspace rail-workspace-${mode}`}>
    <div className="rail-workspace-side">
      {mode === "git"
        ? <SourceControlSidebar bare state={state} onOpenFile={onOpenFile ?? (() => {})} />
        : <>
            <ExplorerSidebar bare state={state} onQuickOpen={() => setQuickOpen(true)}
              onOpenCommit={(repository, commit, commitPath) => store?.open(commitTab(commitPath, repository, commit), true)} />
            <WorkspaceQuickOpen state={state} open={quickOpen} onOpenChange={setQuickOpen}
              onOpenFile={openPath => store?.open(openPath, true)} />
          </>}
    </div>
    {hunkError && <p className="inline-error" role="alert">{hunkError}</p>}
    <FilePreview key={previewIdentity ?? "none"} path={path} source={source}
      loading={preview.loading} error={preview.error}
      onOpenFile={onOpenFile} showOpenFile={source?.type === "file"}
      hunkAction={hunkAction}
      scroll={previewIdentity ? store?.scroll(previewIdentity) ?? 0 : 0}
      onScroll={top => { if (previewIdentity) store?.rememberScroll(previewIdentity, top); }}
      emptyTitle={t(mode === "git" ? "files.selectChangedFile" : "files.selectFileTitle")}
      emptyHint={t(mode === "git" ? "files.changesEmptyHint" : "files.previewEmptyHint")}
      emptyIcon={mode === "git" ? <IconGit /> : <IconFile />} />
  </div>;
}
