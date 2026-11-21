import { useEffect, useRef, useState } from "react";
import { QuickPickerFrame, useQuickPickerList } from "../components/QuickPicker";
import { useI18n } from "../i18n";
import { IconSearch } from "../icons";
import { invoke } from "../platform";
import { FileGlyph } from "./FileGlyph";
import type { WorkspaceFilesState } from "./use-workspace-files";

export function WorkspaceQuickOpen({ state, open, onOpenChange, onOpenFile }: {
  state: WorkspaceFilesState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenFile: (path: string) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ query: string; files: string[]; error?: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const recent = state.mode === "files" ? state.view.tabs.slice().reverse() : [];
  const value = query.trim();
  const isResultCurrent = result?.query === value;
  const files = value ? (isResultCurrent ? result.files : []) : recent;
  const choose = (path: string) => {
    if (!path) return;
    onOpenChange(false);
    onOpenFile(path);
  };
  const list = useQuickPickerList({
    count: files.length,
    onEnter: (index) => {
      const exactPath = isResultCurrent || /[/\\]/.test(value);
      choose((index !== null ? files[index] : undefined) ?? (exactPath ? value : ""));
    },
  });
  useEffect(() => {
    if (!open) {
      setQuery("");
      list.setSelected(0);
      setResult(null);
      return;
    }
    if (!value) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void invoke("find_workspace_files", { agentName: state.lookupTarget, query: value }).then(files => {
        if (!cancelled) setResult({ query: value, files });
      }, reason => {
        if (!cancelled) setResult({ query: value, files: [], error: String(reason) });
      });
    }, 100);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [open, value, state.lookupTarget]);
  return <QuickPickerFrame open={open} onClose={() => onOpenChange(false)} title={t("files.quickOpenFile")}>
    <div className="quick-picker-input"><IconSearch />
      <input ref={input} aria-label={t("files.quickOpenFile")}
        {...list.inputProps}
        placeholder={t("files.quickOpenPlaceholder")} value={query}
        onChange={event => { setQuery(event.target.value); list.setSelected(0); }} />
    </div>
    <div {...list.listProps} className="quick-picker-results">
      {files.map((path, index) => <div key={path} {...list.optionProps(index)}
        className="quick-picker-item"
        onMouseDown={event => event.preventDefault()} onClick={() => choose(path)}>
        <FileGlyph path={path} size="sm" /><span className="truncate">{path.split("/").pop()}</span><small className="truncate">{path.slice(0, Math.max(0, path.lastIndexOf("/")))}</small>
      </div>)}
    </div>
    {isResultCurrent && result.error && <p className="file-error" role="alert">{result.error}</p>}
  </QuickPickerFrame>;
}
