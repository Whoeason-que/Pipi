import { useContext, useId, useRef, useState, type ReactNode } from "react";
import { DropdownMenu } from "radix-ui";
import { LayoutContext } from "../app/layout-context";
import { ScopeRadioMenu } from "../app/WorkspaceScopeBar";
import ActionMenu, { type MenuAction } from "../components/ActionMenu";
import ConfirmModal from "../components/ConfirmModal";
import { ContextActionMenu } from "../components/ContextActionMenu";
import { EmptyState } from "../components/EmptyState";
import { LoadingState } from "../components/LoadingState";
import { Modal } from "../components/Modal";
import { SidebarPane } from "../components/SidebarPane";
import { useDeferredMenuAction } from "../components/use-deferred-menu-action";
import { WorkbenchSectionHeader } from "../components/WorkbenchSectionHeader";
import { errorMessage } from "../errors";
import { useI18n } from "../i18n";
import { IconCaret, IconCheck, IconChevronDown, IconFile, IconGitBranch, IconPlus, IconRefresh } from "../icons";
import { gitStatusMeta } from "./diff";
import { FileGlyph, FolderGlyph } from "./FileGlyph";
import { commitTab, gitTab } from "./workspace-view";
import { WorkspaceHistory } from "./WorkspaceHistory";
import type { WorkspaceChange, WorkspaceDiffMode, WorkspaceGitOperation } from "./types";
import type { WorkspaceFilesState } from "./use-workspace-files";

type Change = WorkspaceChange & { mode: WorkspaceDiffMode };
type GroupKind = "conflicts" | "staged" | "working";

// 与后端 `git check-ref-format refs/heads/<name>` 同口径的本地预检；后端仍是最终校验。
const FORBIDDEN_BRANCH_CHARS = new Set("~^:?*[\\");
const utf8 = new TextEncoder();
const hasForbiddenBranchChar = (name: string) => [...name].some((char) => {
  const code = char.charCodeAt(0);
  return code <= 32 || code === 127 || FORBIDDEN_BRANCH_CHARS.has(char);
});

function validBranchName(name: string): boolean {
  if (!name || utf8.encode(name).length > 1024 || name.startsWith("-")) return false;
  if (
    name.startsWith("/") ||
    name.endsWith("/") ||
    name.endsWith(".") ||
    name.includes("//") ||
    name.includes("..") ||
    name.includes("@{")
  ) return false;
  if (hasForbiddenBranchChar(name)) return false;
  return name.split("/").every((part) =>
    part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"));
}

export function SourceControlSidebar({ state, onOpenFile, bare = false }: { state: WorkspaceFilesState; onOpenFile: (path: string) => void; bare?: boolean }) {
  const { t } = useI18n();
  const { closeNavigation } = useContext(LayoutContext);
  const { changes, store, view } = state;
  const [repoPath, setRepoPath] = useState<string | null>(null);
  const [tree, setTree] = useState(false);
  const [pane, setPane] = useState<"changes" | "history">("changes");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [messages, setMessages] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [discarding, setDiscarding] = useState<Change | null>(null);
  const [branchDialog, setBranchDialog] = useState(false);
  const [branchName, setBranchName] = useState("");
  const [branchError, setBranchError] = useState("");
  const pending = useRef(false);
  const branchTrigger = useRef<HTMLButtonElement>(null);
  const { defer: deferBranchAction, handleOpenChange: handleBranchMenuOpenChange } = useDeferredMenuAction(branchTrigger);
  const repos = changes.value?.repositories ?? [];
  const repo = repos.find(entry => entry.path === repoPath) ?? repos[0];
  const message = messages[repo?.path ?? ""] ?? "";
  const setMessage = (value: string) => setMessages(previous => ({ ...previous, [repo?.path ?? ""]: value }));
  const files = (changes.value?.files ?? []).filter(entry =>
    !repo || repos.length < 2 || !entry.repository || entry.repository === repo.name);
  const groups: { key: GroupKind; label: string; files: Change[] }[] = [
    { key: "conflicts", label: t("files.mergeChanges"), files: [] },
    { key: "staged", label: t("files.stagedChanges"), files: [] },
    { key: "working", label: t("files.changes"), files: [] },
  ];
  for (const file of files) {
    const meta = gitStatusMeta(file.status);
    if (meta.tone === "conflict") {
      groups[0].files.push({ ...file, mode: "working" });
      continue;
    }
    if (meta.staged) groups[1].files.push({ ...file, mode: "staged" });
    if (meta.unstaged) groups[2].files.push({ ...file, mode: meta.tone === "untracked" ? "untracked" : "working" });
  }
  const run = async (operation: WorkspaceGitOperation) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await state.gitAction(repo?.path ?? "", operation);
      if (operation.kind === "commit") setMessages(current => (
        current[repo?.path ?? ""] === operation.message ? { ...current, [repo?.path ?? ""]: "" } : current
      ));
    } catch (reason) {
      setError(String(reason));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const trimmedBranchName = branchName.trim();
  const branchProblem = !trimmedBranchName
    ? t("files.branchNameRequired")
    : validBranchName(trimmedBranchName)
      ? null
      : t("files.branchNameInvalid");
  const createBranch = async () => {
    if (branchProblem || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setBranchError("");
    try {
      await state.gitAction(repo?.path ?? "", { kind: "createBranch", name: trimmedBranchName });
      setBranchDialog(false);
      setBranchName("");
    } catch (reason) {
      setBranchError(errorMessage(reason));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const open = (file: Change) => {
    store?.open(gitTab(file.path, file.mode), true);
    closeNavigation();
  };
  const toggle = (key: string) => setCollapsed(current => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  const commit = () => {
    if (!busy && message.trim() && groups[1].files.length > 0 && groups[0].files.length === 0) {
      void run({ kind: "commit", message });
    }
  };
  const commitDisabled = busy || !message.trim() || !groups[1].files.length || Boolean(groups[0].files.length);
  const renderRow = (file: Change, group: GroupKind, depth?: number) => (
    <ChangeRow key={file.path} file={file} depth={depth} group={group}
      selected={view.selected === gitTab(file.path, file.mode) || view.selected === file.path}
      disabled={busy} onOpen={() => open(file)}
      onPin={() => store?.pin(gitTab(file.path, file.mode))}
      onStage={() => void run({ kind: group === "staged" ? "unstage" : "stage", paths: [file.path] })}
      onDiscard={() => setDiscarding(file)}
      onOpenFile={file.status[file.mode === "staged" ? 0 : 1] === "D" ? undefined : () => {
        onOpenFile(file.path);
        closeNavigation();
      }} />
  );
  const toggleTree = () => setTree(value => !value);
  const collapseGroups = () => setCollapsed(new Set(groups.map(group => group.key)));
  const changeView = tree ? t("files.viewAsList") : t("files.viewAsTree");
  const notRepo = changes.value?.isRepo === false;
  const paneId = useId();
  const branchNameId = useId();
  const changesTabId = `${paneId}-tab-changes`;
  const historyTabId = `${paneId}-tab-history`;
  const changesPaneId = `${paneId}-pane-changes`;
  const historyPaneId = `${paneId}-pane-history`;
  const branchDescribedBy = [
    branchProblem ? `${branchNameId}-problem` : null,
    branchError ? `${branchNameId}-error` : null,
  ].filter(Boolean).join(" ") || undefined;
  const content = <div className="file-workbench workspace-files-sidebar vscode-scm-sidebar">
    {!state.target ? <EmptyState compact title={t("files.noWorkspaceHintSidebar")} /> : <>
      {changes.loading && <LoadingState label={t("files.readingGitStatus")} />}
      {changes.error && <p className="inline-error" role="alert">{changes.error}</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {notRepo && <div className="scm-message">
        <p>{t("files.notGitRepoDetected")}</p>
        <button type="button" className="btn primary small" disabled={busy} onClick={() => void run({ kind: "init" })}>{t("files.initializeRepository")}</button>
      </div>}
      {changes.value?.isRepo && <>
        <div className="scm-tabs" role="tablist" aria-label={t("files.sourceControl")}
          onKeyDown={event => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            const panes = ["changes", "history"] as const;
            const next = panes[(panes.indexOf(pane) + (event.key === "ArrowLeft" ? -1 : 1) + panes.length) % panes.length];
            event.preventDefault();
            setPane(next);
            const parent = event.currentTarget;
            requestAnimationFrame(() => parent.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus());
          }}>
          <button type="button" role="tab" id={changesTabId} aria-selected={pane === "changes"}
            aria-controls={changesPaneId} className={`scm-tab${pane === "changes" ? " active" : ""}`}
            tabIndex={pane === "changes" ? 0 : -1}
            onClick={() => setPane("changes")}>
            {t("files.changes")}
            <span className="count-badge">{files.length}</span>
          </button>
          <button type="button" role="tab" id={historyTabId} aria-selected={pane === "history"}
            aria-controls={historyPaneId} className={`scm-tab${pane === "history" ? " active" : ""}`}
            tabIndex={pane === "history" ? 0 : -1}
            onClick={() => setPane("history")}>
            {t("files.historyTab")}
          </button>
        </div>
        {pane === "changes" ? (
          <div className="scm-pane" id={changesPaneId} role="tabpanel" aria-labelledby={changesTabId}>
            <WorkbenchSectionHeader
              title={t("files.changes")}
              expanded
              actions={
                <>
                  <button type="button" className="icon-btn compact" aria-label={t("common.refresh")} title={t("common.refresh")} onClick={state.refresh}><IconRefresh /></button>
                  <ActionMenu label={t("files.changeActions")} actions={[
                    { label: changeView, run: toggleTree },
                    { label: t("files.collapseAll"), run: collapseGroups },
                  ]} />
                </>
              }
            />
            {repos.length > 1 && <DropdownMenu.Root>
              <DropdownMenu.Trigger className="scm-repo-trigger" aria-label={t("files.selectRepository")}>
                <IconGitBranch /><span className="truncate">{repo?.name}</span><IconChevronDown />
              </DropdownMenu.Trigger>
              <ScopeRadioMenu options={repos.map(entry => ({ value: entry.path, label: entry.name, description: entry.branch || entry.path }))}
                value={repo?.path ?? ""} onSelect={path => { setRepoPath(path); setError(""); }} ariaLabel={t("files.selectRepository")} />
            </DropdownMenu.Root>}
            <div className="workspace-file-list scm-resource-list" aria-label={t("files.gitChangesList")}>
              {groups.filter(group => group.files.length > 0).map(group => {
                const closed = collapsed.has(group.key);
                const operation = group.key === "staged" ? "unstage" : "stage";
                return <section key={group.key} className="scm-group">
                  <div className="sidebar-row scm-group-header">
                    <button type="button" className="scm-row-open" aria-expanded={!closed} onClick={() => toggle(group.key)}>
                      <IconCaret expanded={!closed} /><span className="truncate">{group.label}</span>
                    </button>
                    {group.key !== "conflicts" && <button type="button" className="icon-btn compact scm-row-action"
                      title={t(operation === "stage" ? "files.stageAll" : "files.unstageAll")}
                      aria-label={t(operation === "stage" ? "files.stageAll" : "files.unstageAll")}
                      disabled={busy} onClick={() => void run({ kind: operation, paths: group.files.map(file => file.path) })}>
                      {operation === "stage" ? <IconPlus /> : <span className="scm-minus" />}
                    </button>}
                    <span className="count-badge">{group.files.length}</span>
                  </div>
                  {!closed && (tree
                    ? <ChangeTree files={group.files} render={(file, depth) => renderRow(file, group.key, depth)} />
                    : group.files.map(file => renderRow(file, group.key)))}
                </section>;
              })}
              {files.length === 0 && <EmptyState compact title={t("files.noUncommittedChanges")} />}
            </div>
            <div className="scm-footer">
              {repo?.branch && <DropdownMenu.Root onOpenChange={handleBranchMenuOpenChange}>
                <DropdownMenu.Trigger ref={branchTrigger} className="scm-branch" disabled={busy} title={t("files.switchBranch")}>
                  <IconGitBranch /><span className="truncate">{repo.branch}</span>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal><DropdownMenu.Content className="action-menu scm-branches" side="top" align="start">
                  <DropdownMenu.Item className="action-menu-item" onSelect={() => deferBranchAction(() => { setBranchName(""); setBranchError(""); setBranchDialog(true); })}>
                    {t("files.createBranch")}
                  </DropdownMenu.Item>
                  {repo.branches?.map(name => <DropdownMenu.Item key={name} className="action-menu-item" disabled={name === repo.branch}
                    onSelect={() => void run({ kind: "switchBranch", name })}>{name}</DropdownMenu.Item>)}
                </DropdownMenu.Content></DropdownMenu.Portal>
              </DropdownMenu.Root>}
              <form className="scm-commit" onSubmit={event => { event.preventDefault(); commit(); }}>
                <textarea className="text-input" rows={2} aria-label={t("files.commitMessage")} value={message}
                  placeholder={t("files.commitMessagePlaceholder", { key: /mac/i.test(navigator.platform) ? "⌘" : "Ctrl" })}
                  onChange={event => setMessage(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      commit();
                    }
                  }} />
                <button type="submit" className="btn primary small" disabled={commitDisabled}><IconCheck />{t("files.commit")}</button>
              </form>
            </div>
          </div>
        ) : (
          <div className="scm-pane" id={historyPaneId} role="tabpanel" aria-labelledby={historyTabId}>
            {repo && <WorkspaceHistory fill key={repo.path} state={state} repository={repo.path} onOpenDiff={(repository, commit, path) => {
              store?.open(commitTab(path, repository, commit), true);
              closeNavigation();
            }} />}
          </div>
        )}
      </>}
    </>}
    {branchDialog && (
      <Modal
        onClose={() => setBranchDialog(false)}
        title={t("files.createBranch")}
        className="scm-branch-modal"
        dismissBlocked={busy}
        busy={busy}
      >
        <form onSubmit={event => {
          event.preventDefault();
          void createBranch();
        }}>
          <div className="modal-section">
            <div className="settings-field">
              <label className="field-label" htmlFor={branchNameId}>{t("files.branchName")}</label>
              <input
                id={branchNameId}
                value={branchName}
                placeholder={t("files.branchName")}
                spellCheck={false}
                autoFocus
                disabled={busy}
                aria-invalid={Boolean(trimmedBranchName && branchProblem) || Boolean(branchError)}
                aria-describedby={branchDescribedBy}
                onChange={event => {
                  setBranchName(event.target.value);
                  setBranchError("");
                }}
              />
              {branchProblem && (
                <span
                  id={`${branchNameId}-problem`}
                  className={trimmedBranchName ? "field-error" : "hint"}
                >
                  {branchProblem}
                </span>
              )}
              {branchError && (
                <span id={`${branchNameId}-error`} className="field-error" role="alert">
                  {branchError}
                </span>
              )}
            </div>
          </div>
          <div className="modal-actions">
            <button type="button" className="btn ghost" onClick={() => setBranchDialog(false)} disabled={busy}>
              {t("common.cancel")}
            </button>
            <button type="submit" className="btn primary" disabled={busy || Boolean(branchProblem)} aria-busy={busy}>
              {busy ? t("common.working") : t("common.create")}
            </button>
          </div>
        </form>
      </Modal>
    )}
    {discarding && <ConfirmModal title={t("files.discardChanges")} message={t(discarding.mode === "untracked" ? "files.deleteWorkspaceEntry" : "files.discardConfirmation", { path: discarding.path })}
      confirmLabel={t("files.discardChanges")} onCancel={() => setDiscarding(null)}
      onConfirm={() => run({ kind: "discard", path: discarding.path, untracked: discarding.mode === "untracked" })} />}
  </div>;
  if (bare) return content;
  return <SidebarPane
    title={t("files.sourceControl")}
    actions={<ActionMenu label={t("files.sourceControlActions")} actions={[
      { label: t("common.refresh"), run: state.refresh },
      { label: changeView, run: toggleTree },
      { label: t("files.collapseAll"), run: collapseGroups },
    ]} />}
  >
  {content}
  </SidebarPane>;
}

function ChangeRow({ file, group, depth, selected, disabled, onOpen, onPin, onStage, onDiscard, onOpenFile }: {
  file: Change;
  group: GroupKind;
  depth?: number;
  selected: boolean;
  disabled: boolean;
  onOpen: () => void;
  onPin: () => void;
  onStage: () => void;
  onDiscard: () => void;
  onOpenFile?: () => void;
}) {
  const { t, locale } = useI18n();
  const status = group === "conflicts" || file.mode === "untracked" ? file.status : file.mode === "staged" ? file.status[0] + " " : " " + file.status[1];
  const meta = gitStatusMeta(status, locale);
  const slash = file.path.lastIndexOf("/");
  const label = file.path.slice(slash + 1);
  const actionLabel = t(group === "staged" ? "files.unstageChanges" : "files.stageChanges");
  const contextActions: MenuAction[] = [
    { label: t("files.openChanges"), run: onOpen },
    ...(onOpenFile ? [{ label: t("files.openInFile"), run: onOpenFile }] : []),
    { label: actionLabel, run: onStage, disabled },
    ...(group === "working"
      ? [{ label: t("files.discardChanges"), run: onDiscard, danger: true, disabled }]
      : []),
  ];
  return <ContextActionMenu label={file.path} actions={contextActions}>
      <div className={`sidebar-row scm-row${selected ? " active" : ""}`} style={{ paddingLeft: depth === undefined ? 16 : 26 + depth * 16 }}>
        <button type="button" className="scm-row-open" aria-pressed={selected} title={file.path} onClick={onOpen} onDoubleClick={onPin}>
          <FileGlyph path={file.path} size="sm" />
          <span className={`truncate scm-filename ${meta.tone}`}>{label}</span>
          {depth === undefined && slash >= 0 && <span className="truncate scm-directory">{file.path.slice(0, slash)}</span>}
        </button>
        <div className="scm-row-actions">
          {onOpenFile && <button type="button" className="icon-btn compact scm-row-action" title={t("files.openInFile")} aria-label={t("files.openInFile")} onClick={onOpenFile}><IconFile /></button>}
          {group === "working" && <button type="button" className="icon-btn compact scm-row-action" title={t("files.discardChanges")}
            aria-label={t("files.discardChanges")} disabled={disabled} onClick={onDiscard}>↶</button>}
          <button type="button" className="icon-btn compact scm-row-action" title={actionLabel} aria-label={actionLabel} disabled={disabled} onClick={onStage}>
            {group === "staged" ? <span className="scm-minus" /> : <IconPlus />}
          </button>
        </div>
        <span className={`scm-status-letter ${meta.tone}`} title={meta.label}>{file.mode === "untracked" ? "U" : group === "conflicts" ? "!" : meta.code.trim()}</span>
      </div>
  </ContextActionMenu>;
}

function ChangeTree({ files, render, path = "", depth = 0 }: {
  files: Change[];
  render: (file: Change, depth: number) => ReactNode;
  path?: string;
  depth?: number;
}) {
  const folders = new Map<string, Change[]>();
  const here: Change[] = [];
  for (const file of files) {
    const tail = path ? file.path.slice(path.length + 1) : file.path;
    const slash = tail.indexOf("/");
    if (slash < 0) here.push(file);
    else {
      const name = tail.slice(0, slash);
      const entries = folders.get(name) ?? [];
      entries.push(file);
      folders.set(name, entries);
    }
  }
  return <>
    {[...folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, entries]) => (
      <ChangeFolder key={name} name={name} path={path ? `${path}/${name}` : name} files={entries} depth={depth} render={render} />
    ))}
    {here.map(file => render(file, depth))}
  </>;
}

function ChangeFolder({ name, path, files, depth, render }: {
  name: string;
  path: string;
  files: Change[];
  depth: number;
  render: (file: Change, depth: number) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  return <div>
    <button className="sidebar-row scm-row" type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}
      style={{ paddingLeft: 12 + depth * 16 }}>
      <IconCaret expanded={expanded} /><FolderGlyph path={path} expanded={expanded} />
      <span className="truncate">{name}</span>
    </button>
    {expanded && <ChangeTree path={path} files={files} depth={depth + 1} render={render} />}
  </div>;
}
