import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TokenSpans } from "../components/HighlightedCode";
import { useShikiTokens } from "../highlight";
import { useI18n } from "../i18n";
import { IconClose, IconSearch } from "../icons";
import { languageFor } from "./model";

export function WorkspaceTextEditor({ path, content, onChange, onSave, scroll, onScroll, readOnly }: {
  path: string;
  content: string;
  onChange: (value: string) => void;
  onSave: () => void;
  scroll: number;
  onScroll: (top: number) => void;
  readOnly: boolean;
}) {
  const { t } = useI18n();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const code = useRef<HTMLPreElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [find, setFind] = useState(false);
  const [query, setQuery] = useState("");
  const [match, setMatch] = useState(0);
  const [position, setPosition] = useState({ line: 1, column: 1 });
  // The textarea exposes LF. Preserve the file's line ending when publishing edits.
  const value = content.replace(/\r\n?/g, "\n");
  const eol = content.includes("\r\n") ? "\r\n" : content.includes("\r") ? "\r" : "\n";
  const lineCount = value.split("\n").length;
  const tokens = useShikiTokens(value, languageFor(path));
  const updatePosition = (input: HTMLTextAreaElement) => {
    const start = input.selectionStart;
    const before = input.value.slice(0, start);
    setPosition({ line: before.split("\n").length, column: start - before.lastIndexOf("\n") });
  };
  const moveScroll = (editor: HTMLTextAreaElement) => {
    if (gutter.current) gutter.current.scrollTop = editor.scrollTop;
    if (code.current) {
      code.current.scrollLeft = editor.scrollLeft;
      code.current.scrollTop = editor.scrollTop;
    }
    onScroll(editor.scrollTop);
  };
  useLayoutEffect(() => {
    const editor = textarea.current;
    if (!editor) return;
    editor.scrollTop = scroll;
    moveScroll(editor);
  }, []);
  useLayoutEffect(() => {
    if (textarea.current) moveScroll(textarea.current);
  }, [tokens !== null]);
  useEffect(() => { if (find) search.current?.focus(); }, [find]);
  const findNext = (text: string, reverse = false) => {
    const editor = textarea.current;
    if (!editor || !text) return;
    const haystack = value.toLowerCase();
    const needle = text.toLowerCase();
    const start = reverse
      ? haystack.lastIndexOf(needle, match - 1 < 0 ? haystack.length : match - 1)
      : haystack.indexOf(needle, match + needle.length);
    const found = start < 0 ? (reverse ? haystack.lastIndexOf(needle) : haystack.indexOf(needle)) : start;
    if (found < 0) {
      setMatch(-1);
      return;
    }
    editor.focus();
    editor.setSelectionRange(found, found + needle.length);
    updatePosition(editor);
    editor.scrollTop = Math.max(0, (value.slice(0, found).split("\n").length - 3) * 20);
    setMatch(found);
  };
  return <>
    <div className="workbench-code-editor">
      {find && <div className="workbench-find">
        <IconSearch />
        <input ref={search} className="workbench-input" placeholder={t("files.findPlaceholder")} aria-label={t("files.findInFile")} value={query}
          onChange={event => { setQuery(event.target.value); setMatch(-1); }}
          onKeyDown={event => {
            if (event.key === "Enter") { event.preventDefault(); findNext(query, event.shiftKey); }
            if (event.key === "Escape") { event.stopPropagation(); setFind(false); textarea.current?.focus(); }
          }} />
        <button className="icon-btn small" type="button" onClick={() => { setFind(false); textarea.current?.focus(); }} aria-label={t("common.close")}><IconClose /></button>
      </div>}
      <div ref={gutter} className="workbench-code-gutter" aria-hidden="true">
        {Array.from({ length: lineCount }, (_, index) => <div className={position.line === index + 1 ? "current" : undefined} key={index}>{index + 1}</div>)}
      </div>
      <div className="workbench-code-text">
        {tokens && <pre className="workbench-code-highlight" ref={code} aria-hidden="true"><TokenSpans tokens={tokens} />{"\n"}</pre>}
        <textarea ref={textarea} className={`workbench-code-input${tokens ? " has-highlights" : ""}`} aria-label={t("files.editFile", { path })}
          value={value} wrap="off" spellCheck={false} autoCapitalize="off" autoComplete="off" autoCorrect="off" readOnly={readOnly}
          onScroll={event => moveScroll(event.currentTarget)}
          onSelect={event => updatePosition(event.currentTarget)}
          onChange={event => { onChange(event.target.value.replaceAll("\n", eol)); updatePosition(event.target); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              if (!readOnly) onSave();
            }
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
              event.preventDefault();
              setFind(true);
              search.current?.focus();
            }
            if (event.key === "Escape" && find) {
              event.stopPropagation();
              setFind(false);
            }
          }} />
      </div>
    </div>
    <div className="workbench-status">
      <span>{t("files.editorPosition", { line: position.line, column: position.column })}</span>
      <span>UTF-8</span><span>{eol === "\r\n" ? "CRLF" : eol === "\r" ? "CR" : "LF"}</span><span>{languageFor(path)}</span>
    </div>
  </>;
}
