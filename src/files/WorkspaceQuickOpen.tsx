import { useEffect, useState, type KeyboardEvent } from "react";
import { Command } from "cmdk";
import { QuickPickerFrame } from "../components/QuickPicker";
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
  const recent = state.mode === "files" ? state.view.tabs.slice().reverse() : [];
  const value = query.trim();
  const isResultCurrent = result?.query === value;
  const files = value ? (isResultCurrent ? result.files : []) : recent;
  const exactPath = isResultCurrent || /[/\\]/.test(value);
  const choose = (path: string) => {
    if (!path) return;
    onOpenChange(false);
    onOpenFile(path);
  };
  // cmdk 只在有条目时处理 Enter；没有命中结果时保留旧行为：输入里有路径就直接打开。
  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    if (files.length > 0 || !exactPath) return;
    event.preventDefault();
    event.stopPropagation();
    choose(value);
  };
  useEffect(() => {
    if (!open) {
      setQuery("");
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
    <Command label={t("files.quickOpenFile")} shouldFilter={false} loop vimBindings={false}>
      <div className="quick-picker-input"><IconSearch />
        <Command.Input value={query} onValueChange={setQuery} onKeyDown={onInputKeyDown}
          aria-label={t("files.quickOpenFile")}
          placeholder={t("files.quickOpenPlaceholder")} />
      </div>
      <Command.List className="quick-picker-results" label={t("files.quickOpenFile")}>
        {files.map(path => <Command.Item key={path} value={path} className="quick-picker-item"
          onSelect={() => choose(path)}>
          <FileGlyph path={path} size="sm" /><span className="truncate">{path.split("/").pop()}</span><small className="truncate">{path.slice(0, Math.max(0, path.lastIndexOf("/")))}</small>
        </Command.Item>)}
      </Command.List>
      {isResultCurrent && result.error && <p className="inline-error workspace-quick-open-error" role="alert">{result.error}</p>}
    </Command>
  </QuickPickerFrame>;
}
