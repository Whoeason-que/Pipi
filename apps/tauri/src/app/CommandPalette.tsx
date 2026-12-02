import { useMemo, useState } from "react";
import { Command } from "cmdk";
import { QuickPickerFrame } from "../components/QuickPicker";
import { useI18n } from "../i18n";
import { IconClose, IconSearch } from "../icons";
import { createQuickFilter, QUICK_PICKER_LIMIT, type QuickItem, type QuickTarget } from "./navigation";

export default function CommandPalette({ items, onChoose, onClose }: {
  items: QuickItem[]; onChoose: (target: QuickTarget) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  // cmdk 在空搜索下会渲染全部已挂载条目，旧实现空查询只展示前 60 条。
  const candidates = useMemo(
    () => (query.trim() ? items : items.slice(0, QUICK_PICKER_LIMIT)),
    [items, query],
  );
  const filter = useMemo(() => createQuickFilter(candidates), [candidates]);
  const choose = (item: QuickItem) => { onClose(); onChoose(item.target); };
  const kindLabel = (target: QuickTarget) => {
    if (target.kind === "agent") return "Agent";
    if (target.kind === "chat") return t("app.kindSession");
    if (target.kind === "stats") return t("stats.title");
    if (target.kind === "skill") return t("nav.skills");
    if (target.kind === "forum") return t("app.forum");
    return t("app.kindAction");
  };
  return <QuickPickerFrame onClose={onClose} title={t("app.quickActions")}>
    <Command label={t("app.quickSearchLabel")} filter={filter} loop vimBindings={false}>
      <div className="quick-picker-input">
        <IconSearch />
        <Command.Input value={query} onValueChange={setQuery}
          placeholder={t("app.quickSearchPlaceholder")}
          aria-label={t("app.quickSearchLabel")} />
        <button type="button" className="icon-btn" aria-label={t("app.closeQuickActions")}
          onClick={onClose}
          onKeyDown={event => { if (event.key === "Enter") event.stopPropagation(); }}><IconClose /></button>
      </div>
      <Command.List className="quick-picker-results" label={t("app.quickResults")}>
        <Command.Empty className="list-status">{t("app.noQuickResults")}</Command.Empty>
        {candidates.map(item => <Command.Item key={item.id} value={item.id} keywords={[item.label, item.detail]}
          className="quick-picker-item palette-item" onSelect={() => choose(item)}>
          <span className="caption palette-kind">{kindLabel(item.target)}</span>
          <span><b>{item.label}</b><small>{item.detail}</small></span><span className="palette-return">↵</span>
        </Command.Item>)}
      </Command.List>
      <div className="caption palette-footer"><span>{t("app.selectHint")}</span><span>{t("app.openHint")}</span><span>{t("app.closeHint")}</span></div>
    </Command>
  </QuickPickerFrame>;
}
