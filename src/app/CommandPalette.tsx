import { useId, useMemo, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { useI18n } from "../i18n";
import { IconClose, IconSearch } from "../icons";
import { filterQuickItems, type QuickItem, type QuickTarget } from "./navigation";

export default function CommandPalette({ items, onChoose, onClose }: {
  items: QuickItem[]; onChoose: (target: QuickTarget) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const results = useMemo(() => filterQuickItems(items, query), [items, query]);
  const selected = Math.min(index, Math.max(0, results.length - 1));
  const root = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement);
  const id = useId();
  const choose = (item: QuickItem) => { onClose(); onChoose(item.target); };
  const kindLabel = (target: QuickTarget) => {
    if (target.kind === "agent") return "Agent";
    if (target.kind === "chat") return t("app.kindSession");
    if (target.kind === "stats") return t("stats.title");
    if (target.kind === "skill") return t("nav.skills");
    if (target.kind === "forum") return t("app.forum");
    return t("app.kindAction");
  };
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="quick-picker-backdrop" />
      <Dialog.Content ref={root} className="quick-picker" aria-describedby={undefined}
        onEscapeKeyDown={event => { if (event.isComposing) event.preventDefault(); }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          const target = opener.current;
          if (target instanceof HTMLElement && target.isConnected) target.focus();
        }}>
        <Dialog.Title className="sr-only">{t("app.quickActions")}</Dialog.Title>
        <div className="quick-picker-input"><IconSearch /><input value={query} placeholder={t("app.quickSearchPlaceholder")}
          aria-label={t("app.quickSearchLabel")} role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls={id}
          aria-activedescendant={results.length ? `${id}-${selected}` : undefined}
          onChange={event => { setQuery(event.target.value); setIndex(0); }} onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const next = results.length ? (selected + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length : 0;
              setIndex(next); root.current?.querySelector(`#${CSS.escape(`${id}-${next}`)}`)?.scrollIntoView({ block: "nearest" });
            }
            if (event.key === "Enter" && results[selected]) { event.preventDefault(); choose(results[selected]); }
          }} /><button type="button" className="icon-btn" aria-label={t("app.closeQuickActions")} onClick={onClose}><IconClose /></button></div>
        <div className="quick-picker-results" id={id} role="listbox" aria-label={t("app.quickResults")}>
          {results.map((item, position) => <div key={item.id} id={`${id}-${position}`} role="option"
            aria-selected={selected === position} className="quick-picker-item palette-item"
            onMouseEnter={() => setIndex(position)} onClick={() => choose(item)}>
            <span className="caption palette-kind">{kindLabel(item.target)}</span>
            <span><b>{item.label}</b><small>{item.detail}</small></span><span className="palette-return">↵</span>
          </div>)}
          {!results.length && <div className="palette-empty">{t("app.noQuickResults")}</div>}
        </div>
        <div className="caption palette-footer"><span>{t("app.selectHint")}</span><span>{t("app.openHint")}</span><span>{t("app.closeHint")}</span></div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
