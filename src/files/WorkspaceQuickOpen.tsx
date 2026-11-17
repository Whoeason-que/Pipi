import { useEffect, useRef, useState } from "react";
import { Dialog } from "radix-ui";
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
  const [selected, setSelected] = useState(0);
  const [result, setResult] = useState<{ query: string; files: string[]; error?: string } | null>(null);
  const results = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const recent = state.mode === "files" ? state.view.tabs.slice().reverse() : [];
  const value = query.trim();
  const isResultCurrent = result?.query === value;
  const files = value ? (isResultCurrent ? result.files : []) : recent;
  useEffect(() => {
    if (!open) {
      setQuery("");
      setSelected(0);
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
  useEffect(() => {
    results.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const choose = (path: string) => {
    if (!path) return;
    onOpenChange(false);
    onOpenFile(path);
  };
  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal>
      <Dialog.Overlay className="quick-picker-backdrop" />
      <Dialog.Content className="quick-picker" aria-describedby={undefined} onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus(); }}>
        <Dialog.Title className="sr-only">{t("files.quickOpenFile")}</Dialog.Title>
        <div className="quick-picker-input"><IconSearch />
          <input ref={input} role="combobox" aria-label={t("files.quickOpenFile")} aria-expanded={true} aria-controls="workspace-quick-results"
            aria-activedescendant={files.length ? `workspace-quick-result-${selected}` : undefined} aria-autocomplete="list"
            placeholder={t("files.quickOpenPlaceholder")} value={query}
            onChange={event => { setQuery(event.target.value); setSelected(0); }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if ((event.key === "ArrowDown" || event.key === "ArrowUp") && files.length) {
                event.preventDefault();
                setSelected(index => (index + (event.key === "ArrowDown" ? 1 : -1) + files.length) % files.length);
              }
              if (event.key === "Enter") {
                event.preventDefault();
                const exactPath = isResultCurrent || /[/\\]/.test(value);
                choose(files[selected] ?? (exactPath ? value : ""));
              }
            }} />
        </div>
        <div ref={results} className="quick-picker-results" role="listbox" id="workspace-quick-results">
          {files.map((path, index) => <div key={path} id={`workspace-quick-result-${index}`}
            role="option" className="quick-picker-item" aria-selected={index === selected} onMouseEnter={() => setSelected(index)}
            onMouseDown={event => event.preventDefault()} onClick={() => choose(path)}>
            <FileGlyph path={path} size="sm" /><span className="truncate">{path.split("/").pop()}</span><small className="truncate">{path.slice(0, Math.max(0, path.lastIndexOf("/")))}</small>
          </div>)}
        </div>
        {isResultCurrent && result.error && <p className="file-error" role="alert">{result.error}</p>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
