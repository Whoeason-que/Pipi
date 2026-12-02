import { useEffect, useState } from "react";
import { EmptyState } from "../components/EmptyState";
import { SidebarPane } from "../components/SidebarPane";
import { overlayOpen } from "../components/overlays";
import { useI18n } from "../i18n";
import { ExplorerSidebar } from "./ExplorerSidebar";
import { SourceControlSidebar } from "./SourceControlSidebar";
import { WorkspaceQuickOpen } from "./WorkspaceQuickOpen";
import type { OpenCommitDiff } from "./WorkspaceHistory";
import type { WorkspaceFilesState } from "./use-workspace-files";

export function WorkspaceSidebar({ state, onOpenFile, onOpenCommit }: {
  state: WorkspaceFilesState; onOpenFile: (path: string) => void; onOpenCommit: OpenCommitDiff;
}) {
  const { t } = useI18n();
  const [quickOpen, setQuickOpen] = useState(false);
  useEffect(() => {
    if (!state.target) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "p" || !event.ctrlKey && !event.metaKey || event.shiftKey || event.altKey || event.isComposing) return;
      if (overlayOpen()) return;
      event.preventDefault();
      setQuickOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [state.target]);
  if (state.target) return <>
    {state.mode === "git" ? <SourceControlSidebar state={state} onOpenFile={onOpenFile} />
      : <ExplorerSidebar state={state} onQuickOpen={() => setQuickOpen(true)} onOpenCommit={onOpenCommit} />}
    <WorkspaceQuickOpen state={state} open={quickOpen} onOpenChange={setQuickOpen} onOpenFile={onOpenFile} />
  </>;
  if (state.mode === "git") return <SourceControlSidebar state={state} onOpenFile={onOpenFile} />;
  return <SidebarPane title={t("files.explorer")}>
    <EmptyState compact title={t("files.noWorkspaceHintSidebar")} />
  </SidebarPane>;
}
