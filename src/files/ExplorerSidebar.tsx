import { useContext, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { LayoutContext } from "../app/layout-context";
import ActionMenu from "../components/ActionMenu";
import ConfirmModal from "../components/ConfirmModal";
import { ContextActionMenu } from "../components/ContextActionMenu";
import { LoadingState } from "../components/LoadingState";
import { SidebarPane } from "../components/SidebarPane";
import { WorkbenchSectionHeader } from "../components/WorkbenchSectionHeader";
import { useCopyFeedback } from "../components/use-copy";
import { useI18n } from "../i18n";
import { IconCaret, IconCollapseAll, IconFile, IconFolder, IconPlus, IconRefresh } from "../icons";
import { invoke } from "../platform";
import { gitStatusMeta } from "./diff";
import { FileGlyph, FolderGlyph } from "./FileGlyph";
import { useFileResource, type WorkspaceFilesState } from "./use-workspace-files";
import { readWorkspaceTab } from "./workspace-view";
import { WorkspaceHistory, type OpenCommitDiff } from "./WorkspaceHistory";
import type { WorkspaceEntry, WorkspaceFileOperation, WorkspaceListing } from "./types";

type NameInput = { parent: string; kind: "createFile" | "createFolder" | "rename"; entry?: WorkspaceEntry };
type FileClipboard = { path: string; cut: boolean };
const parentPath = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const join = (directory: string, name: string) => directory ? `${directory}/${name}` : name;

export function ExplorerSidebar({ state, onQuickOpen, onOpenCommit, bare = false }: {
  state: WorkspaceFilesState; onQuickOpen: () => void; onOpenCommit: OpenCommitDiff; bare?: boolean;
}) {
  const { t, locale } = useI18n();
  const { closeNavigation } = useContext(LayoutContext);
  const { store, view } = state;
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [editorsOpen, setEditorsOpen] = useState(true);
  const [rootOpen, setRootOpen] = useState(true);
  const copy = useCopyFeedback();
  const [input, setInput] = useState<NameInput | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const [clipboard, setClipboard] = useState<FileClipboard | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [focusedTreePath, setFocusedTreePath] = useState<string | null>(null);
  const pending = useRef(false);
  const dragged = useRef<string | null>(null);
  const treePathVisible = (path: string) => {
    const parts = path.split("/");
    if (!view.showHidden && parts.some(part => part.startsWith("."))) return false;
    return parts.slice(0, -1).every((_, index) => view.expanded.includes(parts.slice(0, index + 1).join("/")));
  };
  const selectedTreePath = selectedFolder ?? (view.selected?.includes("\0") ? null : view.selected);
  const visibleFocusedTreePath = focusedTreePath && treePathVisible(focusedTreePath) ? focusedTreePath : null;
  const visibleSelectedTreePath = selectedTreePath && treePathVisible(selectedTreePath) ? selectedTreePath : null;
  const firstRootTreePath = state.rootListing.value?.entries.find(entry =>
    (entry.kind === "directory" || entry.kind === "file") && (view.showHidden || !entry.name.startsWith(".")))?.path ?? null;
  const tabbableTreePath = visibleFocusedTreePath ?? visibleSelectedTreePath ?? firstRootTreePath;
  const decorations = new Map((state.changes.value?.files ?? []).map(file => [file.path, gitStatusMeta(file.status, locale)]));
  const timelinePath = state.preview.value && "kind" in state.preview.value ? state.preview.value.path : null;
  const timelineRepo = timelinePath ? [...(state.changes.value?.repositories ?? [])]
    .filter(repo => !repo.path || repo.path === "." || timelinePath.startsWith(`${repo.path}/`))
    .sort((left, right) => right.path.length - left.path.length)[0] : undefined;

  const open = (path: string, preview = true) => {
    setSelectedFolder(null);
    store?.open(path, preview);
    closeNavigation();
  };
  const selectFolder = (path: string) => {
    setSelectedFolder(path);
    store?.toggleFolder(path);
  };
  const startInput = (kind: NameInput["kind"], parent: string, entry?: WorkspaceEntry) => {
    setRootOpen(true);
    store?.expandFolder(parent);
    setError("");
    setName(entry?.name ?? "");
    setInput({ kind, parent, entry });
  };
  const mutate = async (path: string, operation: WorkspaceFileOperation) => {
    if (pending.current) return false;
    pending.current = true;
    setError("");
    try {
      await state.fileAction(path, operation);
      if (operation.kind === "rename") {
        store?.replacePath(path, operation.destination);
        setSelectedFolder(null);
        setFocusedTreePath(current => current === path || current?.startsWith(`${path}/`) ? null : current);
      }
      if (operation.kind === "delete") {
        store?.replacePath(path, null);
        setSelectedFolder(null);
        setFocusedTreePath(current => current === path || current?.startsWith(`${path}/`) ? null : current);
      }
      return true;
    } catch (reason) {
      setError(String(reason));
      return false;
    } finally {
      pending.current = false;
    }
  };
  const submitName = async () => {
    if (!input) return;
    if (!name.trim() || name === "." || name === ".." || /[/\\]/.test(name)) {
      setError(t("files.invalidName"));
      return;
    }
    if (name === input.entry?.name) {
      setInput(null);
      return;
    }
    const destination = join(input.parent, name);
    const done = await (input.kind === "rename" && input.entry
      ? mutate(input.entry.path, { kind: "rename", destination })
      : input.kind !== "rename" && mutate(destination, { kind: input.kind }));
    if (done) {
      setInput(null);
      if (name.startsWith(".")) store?.setHidden(true);
      if (input.kind === "createFile") open(destination, false);
    }
  };
  const paste = async (target: string, source = clipboard) => {
    if (!source) return;
    const destination = join(target, basename(source.path));
    if (target === source.path || target.startsWith(`${source.path}/`) || source.path === destination) return;
    if (await mutate(source.path, { kind: source.cut ? "rename" : "copy", destination })) {
      setRootOpen(true);
      store?.expandFolder(target);
      if (source === clipboard && source.cut) setClipboard(null);
    }
  };
  const dragOver = (event: DragEvent, target: string) => {
    const path = dragged.current;
    if (!path || path === target || target.startsWith(`${path}/`)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = event.ctrlKey || event.altKey ? "copy" : "move";
    setDropTarget(target);
  };
  const drop = (event: DragEvent, target: string) => {
    const path = dragged.current;
    if (!path) return;
    event.preventDefault();
    event.stopPropagation();
    dragged.current = null;
    setDropTarget(null);
    void paste(target, { path, cut: !event.ctrlKey && !event.altKey });
  };
  const keyboard = (event: ReactKeyboardEvent<HTMLButtonElement>, entry: WorkspaceEntry) => {
    if (event.key === "F2") {
      event.preventDefault();
      startInput("rename", parentPath(entry.path), entry);
      return;
    }
    if (event.key === "Delete") {
      event.preventDefault();
      setDeleting(entry.path);
      return;
    }
    const rows = Array.from(event.currentTarget.closest("[role=tree]")?.querySelectorAll<HTMLButtonElement>("button[data-tree-path]:not(:disabled)") ?? []);
    const index = rows.indexOf(event.currentTarget);
    let next: HTMLButtonElement | undefined;
    switch (event.key) {
      case "ArrowDown": next = rows[index + 1]; break;
      case "ArrowUp": next = rows[index - 1]; break;
      case "Home": next = rows[0]; break;
      case "End": next = rows.at(-1); break;
      case "ArrowRight":
        if (entry.kind !== "directory") return;
        if (view.expanded.includes(entry.path)) {
          if (rows[index + 1]?.dataset.treePath?.startsWith(`${entry.path}/`)) next = rows[index + 1];
        } else selectFolder(entry.path);
        break;
      case "ArrowLeft":
        if (entry.kind === "directory" && view.expanded.includes(entry.path)) selectFolder(entry.path);
        else next = rows.find(row => row.dataset.treePath === parentPath(entry.path));
        break;
      default: return;
    }
    event.preventDefault();
    next?.focus();
  };
  const inputRow = (depth: number) => <form className="explorer-name-form" style={{ paddingLeft: 24 + depth * 16 }} onSubmit={event => { event.preventDefault(); void submitName(); }}>
    <input className="text-input" aria-label={input?.kind === "rename" ? t("files.rename") : input?.kind === "createFolder" ? t("files.newFolder") : t("files.newFile")}
      value={name} autoFocus onFocus={event => event.target.select()} onChange={event => setName(event.target.value)}
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setInput(null); setError(""); } }} />
  </form>;
  const actions = (entry: WorkspaceEntry) => {
    const directory = entry.kind === "directory";
    return [
      ...(directory ? [
        { label: t("files.newFile"), run: () => startInput("createFile", entry.path) },
        { label: t("files.newFolder"), run: () => startInput("createFolder", entry.path) },
      ] : [{ label: t("files.pinEditor"), run: () => open(entry.path, false) }]),
      { label: t("files.cut"), run: () => setClipboard({ path: entry.path, cut: true }) },
      { label: t("common.copy"), run: () => setClipboard({ path: entry.path, cut: false }) },
      ...(directory && clipboard ? [{ label: t("files.paste"), run: () => void paste(entry.path) }] : []),
      { label: t("files.copyFilePath"), run: () => void copy.copy(`${(state.rootListing.value?.workspace ?? state.lookupTarget).replace(/\/$/, "")}/${entry.path}`) },
      { label: t("files.copyRelativePath"), run: () => void copy.copy(entry.path) },
      { label: t("files.rename"), run: () => startInput("rename", parentPath(entry.path), entry) },
      { label: t("common.delete"), run: () => setDeleting(entry.path), danger: true },
    ];
  };
  const rows = (listing: WorkspaceListing, depth: number) => listing.entries
    .filter(entry => view.showHidden || !entry.name.startsWith("."))
    .map(entry => {
      const directory = entry.kind === "directory";
      const supported = directory || entry.kind === "file";
      const expanded = directory && view.expanded.includes(entry.path);
      const selected = directory ? entry.path === selectedFolder : !selectedFolder && entry.path === view.selected;
      const decoration = decorations.get(entry.path);
      const row = <button type="button" role="treeitem" className={`sidebar-row file-row${selected ? " active" : ""}${dropTarget === entry.path ? " drop-target" : ""}${clipboard?.cut && clipboard.path === entry.path ? " cut" : ""}`}
        style={{ paddingLeft: 8 + depth * 16 }} title={entry.path} aria-level={depth + 1} aria-selected={selected}
        aria-expanded={directory ? expanded : undefined} disabled={!supported} data-tree-path={entry.path}
        tabIndex={entry.path === tabbableTreePath ? 0 : -1}
        onFocus={() => setFocusedTreePath(entry.path)}
        onClick={() => {
          setFocusedTreePath(entry.path);
          if (directory) selectFolder(entry.path);
          else open(entry.path);
        }}
        onDoubleClick={() => { if (!directory) store?.pin(entry.path); }}
        onKeyDown={event => keyboard(event, entry)}
        draggable={supported} onDragStart={event => { dragged.current = entry.path; event.dataTransfer.setData("text/plain", entry.path); event.dataTransfer.effectAllowed = "copyMove"; }}
        onDragEnd={() => { dragged.current = null; setDropTarget(null); }}
        onDragOver={directory ? event => dragOver(event, entry.path) : undefined}
        onDrop={directory ? event => drop(event, entry.path) : undefined}>
        {directory ? <IconCaret expanded={expanded} /> : <span className="file-caret-spacer" />}
        {directory ? <FolderGlyph path={entry.path} expanded={expanded} /> : <FileGlyph path={entry.path} size="sm" />}
        <span className={`truncate file-row-name ${decoration?.tone ?? ""}`}>{entry.name}</span>
        {decoration && <span className={`scm-status-letter ${decoration.tone}`} title={decoration.label}>{decoration.tone === "untracked" ? "U" : decoration.tone === "conflict" ? "!" : decoration.code.trim().at(-1)}</span>}
      </button>;
      return <div key={entry.path} role="none">
        {input?.entry?.path === entry.path ? inputRow(depth) : supported ? <ContextActionMenu label={entry.path} actions={actions(entry)}>{row}</ContextActionMenu> : row}
        {expanded && <Directory path={entry.path} state={state} render={renderListing} depth={depth + 1} />}
      </div>;
    });
  function renderListing(path: string, listing: WorkspaceListing | null, depth: number) {
    return <>
      {input && !input.entry && input.parent === path && inputRow(depth)}
      {listing && rows(listing, depth)}
      {listing?.truncated && <p className="inline-note">{t("files.directoryTruncated")}</p>}
    </>;
  }
  const parent = selectedFolder ?? (view.selected ? parentPath(readWorkspaceTab(view.selected).path) : "");
  const menu = <ActionMenu label={t("files.explorerActions")} actions={[
    { label: t("files.quickOpenFile"), run: onQuickOpen },
    { label: t("files.showHiddenFiles"), run: () => store?.setHidden(!view.showHidden) },
    ...(clipboard ? [{ label: t("files.paste"), run: () => void paste(parent) }] : []),
  ]} />;
  const content = <div className="file-workbench workspace-files-sidebar explorer-sidebar">
    <section className="explorer-open-editors">
      <WorkbenchSectionHeader
        title={t("files.openEditors")}
        expanded={editorsOpen}
        onToggle={() => setEditorsOpen(open => !open)}
      />
      {editorsOpen && view.tabs.map(path => {
        const editorTab = readWorkspaceTab(path);
        const label = editorTab.mode === "commit" ? `${basename(editorTab.path)} @${editorTab.commit.slice(0, 8)}` : basename(editorTab.path);
        return <button key={path} type="button" className={`sidebar-row explorer-editor-row${path === view.selected ? " active" : ""}`}
        aria-pressed={path === view.selected} title={editorTab.path} onClick={() => { setSelectedFolder(null); store?.select(path); closeNavigation(); }}>
        {view.drafts.has(path) && <span className="editor-dirty" />}
        <FileGlyph path={editorTab.path} size="sm" /><span className={`truncate${view.previewTab === path ? " preview" : ""}`}>{label}</span>
        <small className="truncate">{parentPath(editorTab.path)}</small>
      </button>;
      })}
    </section>
    <section className="explorer-contents">
      <WorkbenchSectionHeader
        title={<span className="truncate">{state.target?.name}</span>}
        expanded={rootOpen}
        onToggle={() => { setSelectedFolder(null); setRootOpen(open => !open); }}
        titleProps={{ title: state.target?.workspace ?? "" }}
        className={dropTarget === "" ? "drop-target" : undefined}
        headerProps={{
          onDragOver: event => dragOver(event, ""),
          onDrop: event => drop(event, ""),
        }}
        actions={
          <>
            <button className="icon-btn compact" title={t("files.newFile")} aria-label={t("files.newFile")} onClick={() => startInput("createFile", parent)}><span className="explorer-new-icon"><IconFile /><IconPlus /></span></button>
            <button className="icon-btn compact" title={t("files.newFolder")} aria-label={t("files.newFolder")} onClick={() => startInput("createFolder", parent)}><span className="explorer-new-icon"><IconFolder /><IconPlus /></span></button>
            <button className="icon-btn compact" title={t("common.refresh")} aria-label={t("common.refresh")} onClick={state.refresh}><IconRefresh /></button>
            <button className="icon-btn compact" title={t("files.collapseAll")} aria-label={t("files.collapseAll")} onClick={() => store?.collapseFolders()}><IconCollapseAll /></button>
            {bare && menu}
          </>
        }
      />
      {error && <p className="inline-error" role="alert">{error}</p>}
      {copy.state !== "idle" && <p className="inline-note" role="status">{copy.label}</p>}
      {rootOpen && <div className="workspace-file-list" role="tree" aria-label={t("files.workspaceFileTree")} onDragOver={event => dragOver(event, "")} onDrop={event => drop(event, "")}>
        <Directory state={state} path="" depth={0} render={renderListing} />
      </div>}
    </section>
    {timelineRepo && timelinePath && <WorkspaceHistory key={timelineRepo.path} state={state} repository={timelineRepo.path}
      path={timelinePath} onOpenDiff={onOpenCommit} />}
    {deleting !== null && <ConfirmModal title={t("files.deleteTitle")} message={t("files.deleteWorkspaceEntry", { path: deleting })}
      onCancel={() => setDeleting(null)} onConfirm={async () => { await mutate(deleting, { kind: "delete" }); }} />}
  </div>;
  if (bare) return content;
  return <SidebarPane title={t("files.explorer")} actions={menu}>
  {content}
  </SidebarPane>;
}

function Directory({ path, depth, state, render }: {
  path: string;
  depth: number;
  state: WorkspaceFilesState;
  render: (path: string, listing: WorkspaceListing | null, depth: number) => React.ReactNode;
}) {
  const { t } = useI18n();
  const nested = useFileResource<WorkspaceListing>(
    path && state.active && state.store ? JSON.stringify(["listing", state.store.key, path]) : null,
    state.revision,
    () => invoke("list_workspace_files", { agentName: state.lookupTarget, path }),
  );
  const resource = path ? nested : state.rootListing;
  return <div role={path ? "group" : "none"}>
    {resource.loading && <LoadingState label={t("files.readingDirectory")} />}
    {resource.error && <p className="inline-error" role="alert">{resource.error}</p>}
    {render(path, resource.value, depth)}
  </div>;
}
