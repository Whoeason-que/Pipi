// 设置页的三块独立表单：外观、上下文压缩与重试策略。
import { useI18n } from "../i18n";
import { BUILTIN_THEMES, resolveTheme } from "../theme";
import { IconLayers } from "../icons";
import { LocaleOption, ThemeOption } from "./AppearanceOptions";
import IconThemeSettings from "./IconThemeSettings";
import { Switch } from "../components/Switch";
import type { CompactionSettings, RetrySettings } from "../types";

export function AppearanceSection({
  theme,
  locale,
  onThemeChange,
  onLocaleChange,
}: {
  theme: string;
  locale: "zh" | "en";
  onThemeChange: (theme: string) => void;
  onLocaleChange: (locale: "zh" | "en") => void;
}) {
  const { t } = useI18n();
  return (

  <>
    <section className="surface settings-block">
      <span className="label">{t("settings.language")}</span>
      <div className="locale-row">
        <LocaleOption
          active={locale === "zh"}
          code="ZH"
          label={t("settings.zh")}
          onClick={() => onLocaleChange("zh")}
        />
        <LocaleOption
          active={locale === "en"}
          code="EN"
          label={t("settings.en")}
          onClick={() => onLocaleChange("en")}
        />
      </div>
      <span className="hint settings-block-note">
        {t("settings.languageDesc")}
      </span>
    </section>

    <IconThemeSettings />
    <section className="surface settings-block">
      <span className="label">{t("settings.theme")}</span>
      <div className="theme-grid">
        {BUILTIN_THEMES.map((item) => {
          const activeTheme = resolveTheme(theme);
          return (
            <ThemeOption
              key={item.id}
              active={activeTheme.id === item.id}
              theme={item}
              onClick={() =>
                onThemeChange(item.id)
              }
            />
          );
        })}
      </div>
    </section>
  </>
  );
}

export function ContextSection({
  compaction,
  onChange,
}: {
  compaction: CompactionSettings;
  onChange: (compaction: CompactionSettings) => void;
}) {
  const { t } = useI18n();
  return (

  <section className="surface settings-block">
    <span className="label">{t("settings.compaction")}</span>
    <div className="setting-checks">
      <label className="switch-row settings-row">
        <Switch
          checked={compaction.forkBeforeCompact}
          onCheckedChange={(checked) => onChange({ ...compaction, forkBeforeCompact: checked })}
        />
        <span className="toggle-label">
          <strong>{t("settings.forkBeforeCompact")}</strong>
          <span>{t("settings.forkBeforeCompactDesc")}</span>
        </span>
      </label>
      <div className="settings-info-note">
        <IconLayers />
        <span>
          {t("settings.inPlaceNote")}
        </span>
      </div>
    </div>
  </section>
  );
}

export function RetrySection({
  retry,
  onChange,
}: {
  retry: RetrySettings;
  onChange: (retry: RetrySettings) => void;
}) {
  const { t } = useI18n();
  return (

  <section className="surface settings-block retry-settings">
    <span className="label">{t("settings.retry")}</span>
    <div className="settings-field compact-threshold-field">
      <label htmlFor="retry-max-attempts">{t("settings.maxAttempts")}</label>
      <div className="inline-value">
        <input
          id="retry-max-attempts"
          className="text-input mono"
          type="number"
          min={1}
          max={5}
          value={retry.maxAttempts}
          onChange={(event) => onChange({ ...retry, maxAttempts: Number(event.target.value) || 1 })}
        />
        <span className="unit">{t("settings.attemptsUnit")}</span>
      </div>
      <span className="hint">{t("settings.maxAttemptsHint")}</span>
    </div>

    <div className="settings-field compact-threshold-field">
      <label htmlFor="retry-base-delay">{t("settings.baseDelay")}</label>
      <div className="inline-value">
        <input
          id="retry-base-delay"
          className="text-input mono"
          type="number"
          min={100}
          step={100}
          value={retry.baseDelayMs}
          onChange={(event) => onChange({ ...retry, baseDelayMs: Number(event.target.value) || 100 })}
        />
        <span className="unit">{t("settings.milliseconds")}</span>
      </div>
      <span className="hint">
        {t("settings.baseDelayHint")}
      </span>
    </div>

    <div className="settings-field compact-threshold-field">
      <label htmlFor="retry-max-delay">{t("settings.maxDelay")}</label>
      <div className="inline-value">
        <input
          id="retry-max-delay"
          className="text-input mono"
          type="number"
          min={1000}
          step={1000}
          value={retry.maxDelayMs}
          onChange={(event) => onChange({ ...retry, maxDelayMs: Number(event.target.value) || 1000 })}
        />
        <span className="unit">{t("settings.milliseconds")}</span>
      </div>
      <span className="hint">
        {t("settings.maxDelayHint")}
      </span>
    </div>
  </section>
  );
}
