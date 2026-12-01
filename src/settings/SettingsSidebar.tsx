import { Tabs } from "radix-ui";
import { SidebarPane } from "../components/SidebarPane";
import { formatRetryDelay } from "../chat-runtime";
import { isTauriRuntime } from "../platform";
import { useI18n } from "../i18n";
import { resolveTheme } from "../theme";
import type { Settings } from "../types";
import {
  getSettingsSectionInfo,
  SettingsSectionIcon,
  type SettingsSection,
} from "./settings-sections";

export default function SettingsSidebar({
  settings,
  section,
  showLogout,
  onSelect,
}: {
  settings: Settings;
  section: SettingsSection;
  showLogout: boolean;
  onSelect: (section: SettingsSection) => void;
}) {
  const { locale, t } = useI18n();
  const sections: SettingsSection[] = [
    "appearance",
    "context",
    "retry",
    "notifications",
    "providers",
  ];
  if (isTauriRuntime()) sections.push("remote");
  if (showLogout) sections.push("account");

  const sectionMeta = (id: SettingsSection): string => {
    switch (id) {
      case "appearance":
        return `${t(`themes.${resolveTheme(settings.theme).id}.label`)} · ${locale.toUpperCase()}`;
      case "context":
        return settings.compaction.forkBeforeCompact
          ? t("settings.forkBeforeCompactShort")
          : t("settings.inPlaceShort");
      case "retry":
        return t("settings.retryMeta", {
          attempts: settings.retry.maxAttempts,
          base: formatRetryDelay(settings.retry.baseDelayMs),
        });
      case "notifications":
        return t("notifications.thisDevice");
      case "providers": {
        const fallback = settings.providers.find(
          (item) => item.id === settings.defaultProviderId,
        );
        return t("settings.providersMeta", {
          count: settings.providers.length,
          name: fallback?.name ?? t("settings.notSet"),
        });
      }
      case "remote":
        return t("remoteAccess.navHint");
      case "account":
        return t("settings.webAccessProtection");
    }
  };

  return (
    <SidebarPane title={t("settings.title")}>
    <Tabs.Root className="tablist-host" orientation="vertical" value={section}
      onValueChange={(next) => onSelect(next as SettingsSection)}>
      <Tabs.List asChild aria-label={t("settings.title")}>
        <nav className="sidebar-list settings-nav">
          {sections.map((id) => (
            <Tabs.Trigger
              key={id}
              value={id}
              id={`settings-tab-${id}`}
              aria-controls="settings-content"
              className={`sidebar-item settings-nav-item${section === id ? " active" : ""}`}
            >
              <span className="settings-nav-icon">
                <SettingsSectionIcon section={id} />
              </span>
              <span className="settings-nav-copy">
                <span className="sidebar-item-title">{getSettingsSectionInfo(id, t).label}</span>
                <span className="truncate sidebar-item-meta">{sectionMeta(id)}</span>
              </span>
            </Tabs.Trigger>
          ))}
        </nav>
      </Tabs.List>
    </Tabs.Root>
    </SidebarPane>
  );
}
