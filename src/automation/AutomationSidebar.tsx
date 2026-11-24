import { useContext, useMemo, useState } from "react";
import { LayoutContext } from "../app/layout-context";
import { SidebarPane } from "../components/SidebarPane";
import { useI18n } from "../i18n";
import { IconPlus } from "../icons";
import { keyOf, useAutomations } from "./automation-state";
import { CreateAutomationModal } from "./CreateAutomationModal";
import { scheduleSummary } from "./format";

export function AutomationSidebar() {
  const { t } = useI18n();
  const { closeNavigation } = useContext(LayoutContext);
  const { agents, views, selected, selectedKey, loading, error, select, createDefinition } = useAutomations();
  const [createOpen, setCreateOpen] = useState(false);

  const groups = useMemo(() => {
    const byAgent = new Map<string, typeof views>();
    for (const view of views) {
      const group = byAgent.get(view.agentName) ?? [];
      group.push(view);
      byAgent.set(view.agentName, group);
    }
    return [...byAgent.entries()]
      .map(([agentName, items]) => ({ agentName, items }))
      .sort((left, right) => left.agentName.localeCompare(right.agentName));
  }, [views]);

  const existingKeys = useMemo(
    () => new Set(views.map(view => `${view.agentName}/${view.id}`)),
    [views],
  );

  return (
    <SidebarPane
      title={t("automation.title")}
      count={views.length}
      actions={
        <button
          type="button"
          className="icon-btn"
          title={agents.length ? t("automation.newAutomation") : t("automation.noAgents")}
          aria-label={t("automation.newAutomation")}
          disabled={agents.length === 0}
          onClick={() => setCreateOpen(true)}
        >
          <IconPlus />
        </button>
      }
    >
      {error && (
        <div className="automation-side-error" role="alert">
          {error}
        </div>
      )}

      {views.length === 0 && !loading && (
        <div className="list-status">{t("automation.emptyHint")}</div>
      )}

      <nav className="sidebar-list automation-side-list" aria-label={t("automation.title")}>
        {groups.map(group => (
          <div className="automation-side-group" key={group.agentName}>
            <div className="caption automation-side-agent">{group.agentName}</div>
            {group.items.map(view => {
              const active = selectedKey === keyOf(view.agentName, view.id);
              const definition = view.definition;
              return (
                <button
                  key={view.id}
                  type="button"
                  className={`sidebar-item automation-side-item${active ? " active" : ""}${view.running ? " running" : ""}${definition && !definition.enabled ? " disabled" : ""}`}
                  title={view.error ?? definition?.name ?? view.id}
                  aria-current={active ? "page" : undefined}
                  onClick={() => {
                    select(view);
                    closeNavigation();
                  }}
                >
                  <span className="status-dot automation-side-dot" aria-hidden="true" />
                  <span className="automation-side-copy">
                    <span className="truncate automation-side-name">
                      {definition?.name || view.id}
                    </span>
                    <span className="truncate automation-side-meta">
                      {view.error
                        ? t("automation.invalidDefinition")
                        : definition
                          ? scheduleSummary(definition, t)
                          : view.id}
                    </span>
                  </span>
                  {view.running && (
                    <span className="automation-side-running">{t("automation.running")}</span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      {createOpen && (
        <CreateAutomationModal
          agents={agents}
          existingKeys={existingKeys}
          defaultAgent={selected?.agentName}
          onCreate={async (agentName, definition) => {
            await createDefinition(agentName, definition);
            closeNavigation();
          }}
          onCancel={() => setCreateOpen(false)}
        />
      )}
    </SidebarPane>
  );
}
