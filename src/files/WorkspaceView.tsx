import { useId, useRef, useState } from "react";
import { railWidthStyle } from "../resizable";
import { useRegisterRightPanel, useRightRail } from "../app/right-rail";
import ActionMenu from "../components/ActionMenu";
import ConfirmModal from "../components/ConfirmModal";
import { EmptyState } from "../components/EmptyState";
import { useCopyFeedback } from "../components/use-copy";
import { ScreenHeader } from "../components/ScreenHeader";
import { useI18n } from "../i18n";
import { IconCheck, IconClose, IconFile } from "../icons";
import { ChoiceSelect } from "../Select";
import type { SessionSummaryView } from "../types";
import { FileGlyph } from "./FileGlyph";
import { FilePreview, type PreviewSource } from "./FilePreview";
import { WorkspaceRail } from "./WorkspaceRail";
import { WorkspaceTextEditor } from "./WorkspaceTextEditor";
import type { WorkspaceFilesState } from "./use-workspace-files";
import type { WorkspaceDiff, WorkspaceFile } from "./types";
import { readWorkspaceTab } from "./workspace-view";

export function WorkspaceView({ state, sessions, canReference, defaultSession, onOpenFile, onReference }: {
  state: WorkspaceFilesState;
  sessions: SessionSummaryView[];
  canReference: boolean;
  defaultSession: string | null;
  onOpenFile: (path: string) => void;
  onReference: (text: string, sessionId: string | null) => void;
}) {
  const { mode, target, view, store, preview, changes, rootListing, selected } = state;
  const { t } = useI18n();
  const [selectedSession, setSelectedSession] = useState<string | null>(defaultSession);
  const [closing, setClosing] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<{ path: string; message: string } | null>(null);
  const [pendingSave, setPendingSave] = useState<string | null>(null);
  const saving = useRef(false);
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [split, setSplit] = useState(true);
  const [applyingHunk, setApplyingHunk] = useState(false);
  const [hunkError, setHunkError] = useState<{ tab: string; message: string } | null>(null);
  const clipboard = useCopyFeedback();
  const rail = useRightRail("workspace");
  useRegisterRightPanel("workspace", rail, t("files.toggleFileInfo"));
  const root = (mode === "files" ? rootListing.value?.workspace : changes.value?.workspace) ?? target?.workspace ?? "";
  const source: PreviewSource | null = !preview.value ? null
    : mode === "files" ? { type: "file", file: preview.value as WorkspaceFile }
      : { type: "git", diff: preview.value as WorkspaceDiff };
  const file = source?.type === "file" ? source.file : null;
  const path = selected?.path ?? null;
  const readPreview = path !== null && path === previewPath;
  const draft = path ? view.drafts.get(path) : undefined;
  const isEditable = file && file.content !== null && !file.truncated && file.content.split("\n").length <= 10_000;
  const previewIdentity = view.selected;
  const editorTabsId = useId();
  const editorPanelId = `${editorTabsId}-panel`;
  const activeEditorTabIndex = view.tabs.indexOf(view.selected ?? "");
  const activeEditorTabId = activeEditorTabIndex >= 0 ? `${editorTabsId}-tab-${activeEditorTabIndex}` : undefined;
  const remember = (top: number) => { if (previewIdentity) store?.rememberScroll(previewIdentity, top); };
  const validTarget = selectedSession === null || sessions.some(session => session.id === selectedSession);
  const targetTitle = selectedSession === null ? t("files.newSessionDraft") : sessions.find(session => session.id === selectedSession)?.title || selectedSession;
  const savingSelected = path !== null && path === pendingSave;
  const hunkVersion = source?.type === "git" ? source.diff.hunkVersion : undefined;
  const hunkRepository = source?.type === "git" ? source.diff.repositoryPath : undefined;
  const staged = selected?.mode === "staged";
  const hunkAction = hunkVersion && hunkRepository !== undefined && path && previewIdentity ? {
    label: t(staged ? "files.unstageHunk" : "files.stageHunk"),
    disabled: applyingHunk || preview.refreshing,
    run: (hunk: number) => {
      setApplyingHunk(true);
      setHunkError(null);
      void state.gitAction(hunkRepository, { kind: staged ? "unstageHunk" : "stageHunk", path, hunk, version: hunkVersion })
        .catch(error => { setHunkError({ tab: previewIdentity, message: String(error) }); state.refresh(); })
        .finally(() => setApplyingHunk(false));
    },
  } : undefined;

  const save = async () => {
    if (!path || !draft || saving.current) return;
    saving.current = true;
    setPendingSave(path);
    setSaveError(null);
    try {
      const file = await state.fileAction(path, { kind: "save", content: draft.content, version: draft.version });
      if (file) {
        const latest = store?.getSnapshot().drafts.get(path);
        if (latest === draft) store?.setDraft(path, null);
        else if (latest) store?.setDraft(path, { ...latest, original: draft.content, version: file.version });
      }
    } catch (reason) {
      setSaveError({ path, message: String(reason) });
    } finally {
      saving.current = false;
      setPendingSave(null);
    }
  };
  const select = (id: string) => {
    setPreviewPath(null);
    store?.select(id);
  };
  const close = (id: string) => {
    if (id === pendingSave) return;
    if (view.drafts.has(id)) setClosing(id);
    else store?.close(id);
  };
  const menu = path ? [
    { label: t("files.copyRelativePath"), run: () => void clipboard.copy(path) },
    ...(mode === "git" ? [
      { label: split ? t("files.inlineDiff") : t("files.sideBySideDiff"), run: () => setSplit(value => !value) },
      { label: t("files.openInFile"), run: () => onOpenFile(path) },
    ] : [
      ...(isEditable ? [{ label: t("common.save"), run: () => void save() }] : []),
      ...(file?.content !== null && file ? [{ label: t("files.referenceToSession"), run: () => setPreviewPath(path) }] : []),
    ]),
  ] : [];

  return <div className={`file-workbench workspace-files-page${mode === "git" ? " workspace-git-page" : ""}`} style={railWidthStyle(rail.width)}>
    <div className="content-pane workbench-editor-area" onKeyDown={event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s" && path) {
        event.preventDefault();
        void save();
      }
    }}>
      <ScreenHeader
        title={path
          ? <span className="mono" title={path}>{path}</span>
          : t(mode === "git" ? "app.gitNav" : "app.filesNav")}
        subtitle={source?.type === "git" ? <>{source.diff.base} → {selected?.mode === "commit"
          ? selected.commit.slice(0, 8) : t(selected?.mode === "staged" ? "files.index" : "files.workingTree")}</> : undefined}
        actions={path ? (
          <>
            {isEditable && !readPreview && <button className="workbench-editor-action" type="button" disabled={!draft || savingSelected || saving.current} onClick={() => void save()}>{t("common.save")}</button>}
            {readPreview && isEditable && <button className="workbench-editor-action" type="button" onClick={() => setPreviewPath(null)}>{t("files.viewSource")}</button>}
            {!readPreview && file?.kind === "markdown" && <button className="workbench-editor-action" type="button" onClick={() => setPreviewPath(path)}>{t("files.renderPreview")}</button>}
            {clipboard.state !== "idle" && (
              // 复制动作在菜单里，菜单一选即关；反馈落在常驻的头部操作区才能被看见。
              <span
                className={`copy-feedback${clipboard.state === "failed" ? " failed" : ""}`}
                role="status"
                title={clipboard.state === "failed" ? clipboard.label : undefined}
              >
                {clipboard.state === "copied" && <IconCheck />}
                {clipboard.label}
              </span>
            )}
            <ActionMenu label={t("files.editorActions")} actions={menu} />
          </>
        ) : undefined}
      />
      {view.tabs.length > 0 && <div className="workbench-tabs" role="tablist" aria-label={t("files.openEditors")}
        onKeyDown={event => {
          const index = view.tabs.indexOf(view.selected ?? "");
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          const tabs = view.tabs;
          const next = tabs[(index + (event.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length];
          event.preventDefault();
          select(next);
          const parent = event.currentTarget;
          requestAnimationFrame(() => parent.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus());
        }}>
        {view.tabs.map((id, index) => {
          const tab = readWorkspaceTab(id);
          const label = tab.path.split("/").pop();
          const active = id === view.selected;
          const dirty = view.drafts.has(id);
          const sameName = view.tabs.some(other => {
            const otherTab = readWorkspaceTab(other);
            return other !== id && otherTab.path !== tab.path && otherTab.path.split("/").pop() === label;
          });
          return <div key={id} className={`workbench-tab${active ? " active" : ""}${view.previewTab === id ? " preview" : ""}${dirty ? " dirty" : ""}`}>
            <button type="button" className="workbench-tab-label" role="tab" id={`${editorTabsId}-tab-${index}`}
              title={tab.path} aria-selected={active} aria-controls={editorPanelId} tabIndex={active ? 0 : -1}
              onClick={() => select(id)} onDoubleClick={() => store?.pin(id)}
              onAuxClick={event => { if (event.button === 1) close(id); }}>
              <FileGlyph path={tab.path} size="sm" />
              <span className="truncate">{label}</span>
              {sameName && <small className="truncate">{tab.path.slice(0, tab.path.lastIndexOf("/"))}</small>}
              {tab.mode !== "combined" && <small>{tab.mode === "commit" ? tab.commit.slice(0, 8) : t(`files.diffMode.${tab.mode}`)}</small>}
            </button>
            <button className="icon-btn compact workbench-tab-close" aria-label={t("files.closeEditor", { path: tab.path })} type="button" onClick={() => close(id)}>
              {dirty && <span className="editor-dirty" />}<IconClose />
            </button>
          </div>;
        })}
      </div>}
      {saveError && saveError.path === path && <p className="inline-error" role="alert">{saveError.message}</p>}
      {hunkError && hunkError.tab === previewIdentity && <p className="inline-error" role="alert">{hunkError.message}</p>}
      {preview.error && isEditable && !readPreview && <p className="inline-error" role="alert">{t("files.refreshFailed", { error: preview.error })}</p>}
      <div className="workbench-editor-panel" id={editorPanelId} role={view.tabs.length > 0 ? "tabpanel" : undefined}
        aria-labelledby={view.tabs.length > 0 ? activeEditorTabId : undefined}>
        {!path ? <EmptyState
          fill
          heading="h2"
          icon={<IconFile />}
          title={t(mode === "git" ? "files.selectChangedFile" : "files.selectFileTitle")}
          hint={t(mode === "git" ? "files.changesEmptyHint" : "files.previewEmptyHint")}
        />
          : isEditable && !readPreview ? <WorkspaceTextEditor key={path} path={path} content={draft?.content ?? file.content ?? ""}
            readOnly={savingSelected} onChange={content => {
              if (!draft && content === file.content) return;
              store?.setDraft(path, { content, original: draft?.original ?? file.content ?? "", version: draft?.version ?? file.version });
            }} onSave={() => void save()} scroll={store?.scroll(previewIdentity ?? "") ?? 0} onScroll={remember} />
          : <FilePreview key={previewIdentity} path={path} source={source} loading={preview.loading} error={preview.error}
            onOpenFile={onOpenFile} minimal={!readPreview} sideBySide={split} hunkAction={hunkAction}
            scroll={store?.scroll(previewIdentity ?? "") ?? 0} onScroll={remember}
            onReference={mode === "files" ? text => onReference(text, selectedSession) : undefined}
            referenceDisabled={!validTarget || !canReference}
            referenceLabel={validTarget ? selectedSession === null ? t("files.addToNewDraft") : t("files.addToDraft", { title: targetTitle }) : t("files.reselectTarget")}
            referenceOptions={sessions.length > 0 ? <div className="workspace-reference-target">{t("files.referenceToSession")}
              <ChoiceSelect
                value={selectedSession === null ? "null" : selectedSession}
                ariaLabel={t("files.referenceTarget")}
                searchable={false}
                choices={[
                  ...(!validTarget ? [{ value: selectedSession ?? "null", label: t("files.targetUnavailable") }] : []),
                  { value: "null", label: t("files.newSessionDraft") },
                  ...sessions.map(session => ({ value: session.id, label: session.title || session.id })),
                ]}
                onChange={(next) => setSelectedSession(next === "null" ? null : next)}
              />
            </div> : undefined} />}
      </div>
    </div>
    <WorkspaceRail controller={rail} mode={mode} workspaceName={target?.name ?? root} root={root}
      selectedPath={path} source={source} changes={changes.value} loading={preview.loading} error={preview.error} />
    {closing && <ConfirmModal title={t("files.unsavedChanges")} message={t("files.closeUnsavedEditor", { path: closing })}
      confirmLabel={t("files.discardChanges")} onCancel={() => setClosing(null)} onConfirm={() => store?.close(closing)} />}
  </div>;
}
