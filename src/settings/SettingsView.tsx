import { useContext, useEffect, useRef, useState } from "react";
import { railWidthStyle } from "../resizable";
import { errorMessage } from "../errors.ts";
import { LayoutContext } from "../app/layout-context";
import { overlayOpen } from "../components/overlays";
import ConfirmModal from "../components/ConfirmModal";
import { ScreenHeader } from "../components/ScreenHeader";
import { useRegisterRightPanel, useRightRail } from "../app/right-rail";
import { catalogSourceLabel, type CatalogProvider } from "../catalog";
import { loadCatalog, resetCatalog } from "../catalog-client";
import { IconBack, IconPlus, IconRefresh } from "../icons";
import RemoteAccessPanel from "./RemoteAccessPanel";
import NotificationsPanel from "./NotificationsPanel";
import { SettingsRail } from "./SettingsRail";
import { isTauriRuntime, logout } from "../platform";
import {
  API_LABELS,
  API_MODE_LABELS,
  type ProviderConfig,
  type Settings,
} from "../types";
import { useI18n } from "../i18n";

import { PresetPicker, ProviderForm } from "./ProviderEditor";
import { AppearanceSection, ContextSection, RetrySection } from "./SettingsSections";
import {
  getSettingsSectionInfo,
  SettingsSectionIcon,
  type SettingsSection,
} from "./settings-sections";
interface SettingsViewProps {
  section: SettingsSection;
  settings: Settings;
  onChange: (next: Settings) => void | Promise<void>;
  onClose: () => void;
  showLogout?: boolean;
}

export default function SettingsView({
  settings,
  section,
  onChange,
  onClose,
  showLogout,
}: SettingsViewProps) {
  const { locale, setLocale, t } = useI18n();
  const { navigationOpen } = useContext(LayoutContext);
  const rail = useRightRail("settings");
  useRegisterRightPanel("settings", rail, t("settings.toggleInfoPanel"));
  const sectionInfo = getSettingsSectionInfo(section, t);
  const [editing, setEditing] = useState<ProviderConfig | "new" | null>(null);
  const [preset, setPreset] = useState<CatalogProvider | null>(null);
  const [picking, setPicking] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [catalogNote, setCatalogNote] = useState<string | null>(null);
  const [refreshingCatalog, setRefreshingCatalog] = useState(false);
  const [draft, setDraft] = useState(settings);
  const draftRef = useRef(settings);

  /** 手动刷新模型目录（默认 24h 才自动刷新，这里给用户一个立即刷新的出口）。 */
  const refreshCatalog = async () => {
    if (refreshingCatalog) return;
    setRefreshingCatalog(true);
    setCatalogNote(null);
    try {
      resetCatalog();
      const next = await loadCatalog(true);
      setCatalogNote(
        t("settings.catalogRefreshed", {
          count: next.providers.length,
          source: catalogSourceLabel(next),
        }),
      );
    } catch (reason) {
      setCatalogNote(
        t("settings.catalogRefreshFailed", { error: errorMessage(reason) }),
      );
    } finally {
      setRefreshingCatalog(false);
    }
  };

  const closeEditor = () => {
    setEditing(null);
    setPreset(null);
    setPicking(false);
  };

  useEffect(() => {
    draftRef.current = settings;
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // 浮层先处理 Escape（Radix 会 preventDefault）；react-select 只关自己的
      // 菜单、不 stopPropagation，所以焦点在下拉里时这一下也不该关整页。
      if (event.defaultPrevented || overlayOpen()) return;
      if (event.target instanceof Element && event.target.closest(".pipi-select__control")) return;
      if (!(navigationOpen && window.matchMedia("(max-width: 860px)").matches)) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, navigationOpen]);

  const commit = (update: (previous: Settings) => Settings) => {
    const next = update(draftRef.current);
    draftRef.current = next;
    setDraft(next);
    void onChange(next);
  };

  const saveProvider = (provider: ProviderConfig) => {
    commit((previous) => {
      const providers = [...previous.providers];
      const index = providers.findIndex((item) => item.id === provider.id);
      if (index >= 0) providers[index] = provider;
      else providers.push(provider);
      return { ...previous, providers };
    });
    closeEditor();
  };

  const deleteProvider = (id: string) => {
    setPendingDelete(id);
  };

  const confirmDeleteProvider = async () => {
    const id = pendingDelete;
    if (!id) return;
    const next = {
      ...draftRef.current,
      providers: draftRef.current.providers.filter((provider) => provider.id !== id),
      defaultProviderId:
        draftRef.current.defaultProviderId === id ? null : draftRef.current.defaultProviderId,
    };
    draftRef.current = next;
    setDraft(next);
    await onChange(next);
  };

  return (
    <div className="screen settings-view" style={railWidthStyle(rail.width)}>
      <div className="content-pane settings-shell">
      <ScreenHeader
        leading={
          <button
            type="button"
            className="icon-btn"
            title={t("common.back")}
            aria-label={t("common.back")}
            onClick={onClose}
          >
            <IconBack />
          </button>
        }
        icon={<SettingsSectionIcon section={section} />}
        title={<>{t("settings.title")} · <b>{sectionInfo.label}</b></>}
        actions={section !== "remote" ? <span className="caption settings-autosave">
          <span aria-hidden="true" />
          {t("common.saveAuto")}
        </span> : undefined}
      />

      <div
        className="content-pane settings-main"
        role="tabpanel"
        id="settings-content"
        aria-labelledby={`settings-tab-${section}`}
      >
        <div className="page-scroll settings-main-body">
          <p className="page-intro">{sectionInfo.description}</p>
          {section === "notifications" && <NotificationsPanel settings={draft.notifications} onChange={notifications => commit(previous => ({ ...previous, notifications }))} />}
          {section === "appearance" && (
            <AppearanceSection
              theme={draft.theme}
              locale={locale}
              onThemeChange={(theme) => commit((previous) => ({ ...previous, theme }))}
              onLocaleChange={setLocale}
            />
          )}

          {section === "context" && (
            <ContextSection
              compaction={draft.compaction}
              onChange={(compaction) => commit((previous) => ({ ...previous, compaction }))}
            />
          )}

          {section === "retry" && (
            <RetrySection
              retry={draft.retry}
              onChange={(retry) => commit((previous) => ({ ...previous, retry }))}
            />
          )}

          {section === "providers" && (
            <section className="surface settings-block">
              <span className="label">
                {editing
                  ? editing === "new"
                    ? t("settings.addProvider")
                    : t("settings.editProvider", { name: editing.name })
                  : picking
                    ? t("settings.chooseProvider")
                    : t("settings.providers")}
              </span>
              {editing === null && !picking && (
                <>
                  <div className="settings-provider-list">
                    {draft.providers.map((provider) => {
                      const status = keyStatus(provider, t);
                      return (
                        <div
                          className={`provider-row${draft.defaultProviderId === provider.id ? " is-default" : ""}`}
                          key={provider.id}
                        >
                          <span
                            className="provider-monogram"
                            aria-hidden="true"
                          >
                            {provider.name.slice(0, 1).toUpperCase()}
                          </span>
                          <div className="info">
                            <div className="p-name">
                              {provider.name}
                              {draft.defaultProviderId === provider.id && (
                                <span className="badge provider-default">
                                  {t("settings.defaultBadge")}
                                </span>
                              )}
                            </div>
                            <div className="caption p-url mono">{provider.baseUrl}</div>
                            <div className="p-badges">
                              <span className="badge neutral">
                                {provider.apiMode === "auto"
                                  ? t("settings.apiPerModel", { mode: API_MODE_LABELS.auto })
                                  : t("settings.apiFixed", { api: API_LABELS[provider.api] })}
                              </span>
                              <span
                                className={`badge ${status.warn ? "warn" : "neutral"}`}
                              >
                                {status.label}
                              </span>
                            </div>
                          </div>
                          <div className="p-actions">
                            <button
                              type="button"
                              className="link"
                              onClick={() => {
                                setPreset(null);
                                setPicking(false);
                                setEditing(provider);
                              }}
                            >
                              {t("common.edit")}
                            </button>
                            {draft.defaultProviderId !== provider.id && (
                              <button
                                type="button"
                                className="link"
                                onClick={() =>
                                  commit((previous) => ({
                                    ...previous,
                                    defaultProviderId: provider.id,
                                  }))
                                }
                              >
                                {t("settings.setDefault")}
                              </button>
                            )}
                            <button
                              type="button"
                              className="link danger"
                              onClick={() => deleteProvider(provider.id)}
                            >
                              {t("common.delete")}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {draft.providers.length === 0 && (
                    <p className="hint">
                      {t("settings.emptyProviders")}
                    </p>
                  )}
                </>
              )}

              {editing === null && !picking && (
                <div className="preset-actions">
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => setPicking(true)}
                  >
                    <IconPlus /> {t("settings.addFromPreset")}
                  </button>
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      setPreset(null);
                      setEditing("new");
                    }}
                  >
                    {t("settings.manualEndpoint")}
                  </button>
                  <span className="spacer" />
                  <button
                    type="button"
                    className="link"
                    disabled={refreshingCatalog}
                    onClick={() => void refreshCatalog()}
                  >
                    <IconRefresh />
                    {refreshingCatalog ? t("settings.refreshingCatalog") : t("settings.refreshCatalog")}
                  </button>
                  {catalogNote && <span className="hint">{catalogNote}</span>}
                </div>
              )}

              {editing === null && picking && (
                <PresetPicker
                  existingIds={draft.providers.map((provider) => provider.id)}
                  onPick={(next) => {
                    setPreset(next);
                    setPicking(false);
                    setEditing("new");
                  }}
                  onCancel={() => setPicking(false)}
                />
              )}

              {editing !== null && (
                <ProviderForm
                  initial={editing === "new" ? null : editing}
                  preset={editing === "new" ? preset : null}
                  existingIds={draft.providers.map((provider) => provider.id)}
                  onSave={saveProvider}
                  onCancel={closeEditor}
                />
              )}
            </section>
          )}

          {section === "remote" && isTauriRuntime() && <RemoteAccessPanel />}

          {section === "account" && showLogout && (
            <section className="surface settings-block">
              <span className="label">{t("settings.remoteCredentials")}</span>
              <div className="provider-row">
                <div className="info">
                  <div className="p-name">
                    {t("settings.webAccessProtection")}
                    <span className="badge neutral">{t("settings.authenticated")}</span>
                  </div>
                  <div className="caption p-url mono">{t("settings.authTokenVerified")}</div>
                </div>
                <div className="p-actions">
                  <button
                    type="button"
                    className="link danger"
                    onClick={async () => {
                      await logout();
                      onClose();
                    }}
                  >
                    {t("settings.logout")}
                  </button>
                </div>
              </div>
            </section>
          )}
        </div>
      </div>
      </div>
      <SettingsRail controller={rail} section={section} settings={draft} showLogout={showLogout} onClose={onClose} />
      {pendingDelete && (
        <ConfirmModal
          title={t("settings.deleteProviderTitle")}
          message={t("settings.deleteProviderConfirm", { id: pendingDelete })}
          confirmLabel={t("common.delete")}
          onConfirm={confirmDeleteProvider}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </div>
  );
}

function keyStatus(
  p: ProviderConfig,
  t: (key: string) => string,
): { label: string; warn: boolean } {
  if (p.envKey) return { label: `env: ${p.envKey}`, warn: false };
  if (p.apiKey) return { label: t("settings.keyStored"), warn: false };
  return { label: t("settings.noKey"), warn: true };
}
