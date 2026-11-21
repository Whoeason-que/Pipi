import { useMemo, useState } from "react";
import { QuickPickerFrame, useQuickPickerList } from "../components/QuickPicker";
import { useI18n } from "../i18n";
import { IconClose, IconSearch } from "../icons";
import { filterQuickItems, type QuickItem, type QuickTarget } from "./navigation";

export default function CommandPalette({ items, onChoose, onClose }: {
  items: QuickItem[]; onChoose: (target: QuickTarget) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const results = useMemo(() => filterQuickItems(items, query), [items, query]);
  const choose = (item: QuickItem) => { onClose(); onChoose(item.target); };
  const list = useQuickPickerList({
    count: results.length,
    onEnter: (index) => { if (index !== null) choose(results[index]); },
  });
  const kindLabel = (target: QuickTarget) => {
    if (target.kind === "agent") return "Agent";
    if (target.kind === "chat") return t("app.kindSession");
    if (target.kind === "stats") return t("stats.title");
    if (target.kind === "skill") return t("nav.skills");
    if (target.kind === "forum") return t("app.forum");
    return t("app.kindAction");
  };
  return <QuickPickerFrame onClose={onClose} title={t("app.quickActions")}>
    <div className="quick-picker-input"><IconSearch /><input value={query} placeholder={t("app.quickSearchPlaceholder")}
      aria-label={t("app.quickSearchLabel")}
      {...list.inputProps}
      onChange={event => { setQuery(event.target.value); list.setSelected(0); }} /><button type="button" className="icon-btn" aria-label={t("app.closeQuickActions")} onClick={onClose}><IconClose /></button></div>
    <div className="quick-picker-results" {...list.listProps} aria-label={t("app.quickResults")}>
      {results.map((item, position) => <div key={item.id} {...list.optionProps(position)} className="quick-picker-item palette-item"
        onClick={() => choose(item)}>
        <span className="caption palette-kind">{kindLabel(item.target)}</span>
        <span><b>{item.label}</b><small>{item.detail}</small></span><span className="palette-return">↵</span>
      </div>)}
      {!results.length && <div className="list-status">{t("app.noQuickResults")}</div>}
    </div>
    <div className="caption palette-footer"><span>{t("app.selectHint")}</span><span>{t("app.openHint")}</span><span>{t("app.closeHint")}</span></div>
  </QuickPickerFrame>;
}
