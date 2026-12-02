import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import ActionMenu, { type MenuAction } from "../../components/ActionMenu";
import { useCopyFeedback } from "../../components/use-copy";
import { useI18n } from "../../i18n";
import {
  IconArrowRight,
  IconBack,
  IconCheck,
  IconClose,
  IconForward,
  IconGlobe,
  IconLock,
  IconPick,
  IconRefresh,
  IconViewport,
} from "../../icons";
import {
  VIEWPORT_LIMITS,
  VIEWPORT_PRESETS,
  ZOOM_OPTIONS,
  isValidViewportDimension,
  presetIdFor,
  type ViewportPresetId,
  type ViewportSize,
  type ViewportZoom,
} from "./viewport";
import { browserHost, isTrackableBrowserUrl } from "./visits";

export interface BrowserNavigationState {
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  title: string;
  url: string;
}

type Dimension = "width" | "height";

/** 地址栏、导航、响应式尺寸与「更多」菜单；不拥有 webview 生命周期。 */
export default function BrowserToolbar({
  address,
  currentUrl,
  hasBrowser,
  navigation,
  responsive,
  viewport,
  zoom,
  showDevTools,
  addressRef,
  onAddress,
  onSubmit,
  onBack,
  onForward,
  onReload,
  onClose,
  onToggleResponsive,
  onViewportChange,
  onZoomChange,
  onOpenExternal,
  onDevTools,
  picking,
  canPick,
  onTogglePick,
}: {
  address: string;
  currentUrl: string;
  hasBrowser: boolean;
  navigation: BrowserNavigationState;
  responsive: boolean;
  viewport: ViewportSize;
  zoom: ViewportZoom;
  showDevTools: boolean;
  picking: boolean;
  canPick: boolean;
  addressRef: RefObject<HTMLInputElement | null>;
  onAddress: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onClose: () => void;
  onToggleResponsive: () => void;
  onViewportChange: (size: ViewportSize) => void;
  onZoomChange: (zoom: ViewportZoom) => void;
  onOpenExternal: () => void;
  onDevTools: () => void;
  onTogglePick: () => void;
}) {
  const { t } = useI18n();
  const copy = useCopyFeedback();
  const [widthDraft, setWidthDraft] = useState(String(viewport.width));
  const [heightDraft, setHeightDraft] = useState(String(viewport.height));
  const [invalidWidth, setInvalidWidth] = useState(false);
  const [invalidHeight, setInvalidHeight] = useState(false);
  // Escape 先重置草稿再触发 blur；跳过这次 blur 提交，避免用旧闭包把
  // 刚恢复的合法值重新标成非法。
  const skipBlur = useRef(false);

  useEffect(() => setWidthDraft(String(viewport.width)), [viewport.width]);
  useEffect(() => setHeightDraft(String(viewport.height)), [viewport.height]);

  const preset = presetIdFor(viewport);
  const presetLabels: Record<ViewportPresetId, string> = {
    phone: t("inspector.browserPresetPhone"),
    tablet: t("inspector.browserPresetTablet"),
    desktop: t("inspector.browserPresetDesktop"),
    slide: t("inspector.browserPresetSlide"),
  };
  const rangeError = (dimension: Dimension) =>
    t("inspector.browserDimensionRange", {
      min: dimension === "width" ? VIEWPORT_LIMITS.minWidth : VIEWPORT_LIMITS.minHeight,
      max: dimension === "width" ? VIEWPORT_LIMITS.maxWidth : VIEWPORT_LIMITS.maxHeight,
    });

  const setInvalid = (dimension: Dimension, invalid: boolean) => {
    if (dimension === "width") setInvalidWidth(invalid);
    else setInvalidHeight(invalid);
  };

  const resetDraft = (dimension: Dimension) => {
    setInvalid(dimension, false);
    if (dimension === "width") setWidthDraft(String(viewport.width));
    else setHeightDraft(String(viewport.height));
  };

  const commitDraft = (dimension: Dimension) => {
    const draft = dimension === "width" ? widthDraft : heightDraft;
    const value = Number(draft.trim());
    if (!isValidViewportDimension(dimension, value)) {
      setInvalid(dimension, true);
      return;
    }
    setInvalid(dimension, false);
    if (viewport[dimension] === value) {
      resetDraft(dimension);
      return;
    }
    onViewportChange({ ...viewport, [dimension]: value });
  };

  const updateDraft = (dimension: Dimension, value: string) => {
    if (dimension === "width") setWidthDraft(value);
    else setHeightDraft(value);
    if ((dimension === "width" ? invalidWidth : invalidHeight) &&
      isValidViewportDimension(dimension, Number(value.trim()))) {
      setInvalid(dimension, false);
    }
  };

  const handleDimensionKey = (dimension: Dimension, event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitDraft(dimension);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      skipBlur.current = true;
      resetDraft(dimension);
      event.currentTarget.blur();
    }
  };

  const selectPreset = (id: string) => {
    const next = VIEWPORT_PRESETS.find((candidate) => candidate.id === id);
    if (!next) return;
    setInvalidWidth(false);
    setInvalidHeight(false);
    onViewportChange({ width: next.width, height: next.height });
  };

  const moreActions: MenuAction[] = [
    {
      label: t("inspector.browserOpenExternal"),
      run: onOpenExternal,
      disabled: !hasBrowser || !isTrackableBrowserUrl(currentUrl),
    },
    {
      label: copy.label,
      run: () => void copy.copy(currentUrl),
      disabled: !currentUrl,
    },
    {
      label: t("inspector.browserRefresh"),
      run: onReload,
      disabled: !hasBrowser,
    },
    ...(showDevTools
      ? [{
          label: t("inspector.browserDevTools"),
          run: onDevTools,
          disabled: !hasBrowser,
        }]
      : []),
  ];

  const secure = /^https:/i.test(currentUrl || address);
  return (
    <form
      className={`browser-toolbar${responsive ? " responsive" : ""}`}
      aria-busy={navigation.loading}
      onSubmit={onSubmit}
    >
      <div className="browser-nav" role="group" aria-label={t("inspector.browserNavigation")}>
        <button
          type="button"
          className="icon-btn"
          aria-label={t("inspector.browserBack")}
          title={t("inspector.browserBack")}
          disabled={!hasBrowser || !navigation.canGoBack}
          onClick={onBack}
        >
          <IconBack />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={t("inspector.browserForward")}
          title={t("inspector.browserForward")}
          disabled={!hasBrowser || !navigation.canGoForward}
          onClick={onForward}
        >
          <IconForward />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={t("inspector.browserRefresh")}
          title={t("inspector.browserRefresh")}
          disabled={!hasBrowser}
          onClick={onReload}
        >
          <IconRefresh />
        </button>
      </div>
      <div className="browser-address">
        <span className="browser-address-icon" aria-hidden="true">
          {navigation.loading ? (
            <span className="spinner" />
          ) : secure ? (
            <IconLock size={13} />
          ) : (
            <IconGlobe />
          )}
        </span>
        <input
          ref={addressRef}
          aria-label={t("inspector.browserAddress")}
          placeholder={t("inspector.browserPlaceholder")}
          value={address}
          onChange={(event) => onAddress(event.target.value)}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
        {copy.state !== "idle" && (
          // 复制动作在「更多」菜单里，菜单一选即关；反馈落在常驻的地址栏内才能被看见。
          <span
            className={`copy-feedback${copy.state === "failed" ? " failed" : ""}`}
            role="status"
            title={copy.state === "failed" ? copy.label : undefined}
          >
            {copy.state === "copied" && <IconCheck />}
            {copy.label}
          </span>
        )}
        <button
          type="submit"
          className="browser-go"
          aria-label={t("inspector.browserOpen")}
          title={t("inspector.browserOpen")}
          disabled={!address.trim()}
        >
          <IconArrowRight />
        </button>
      </div>
      <div className="browser-toolbar-actions">
        {canPick && (
          <button
            type="button"
            className={`icon-btn browser-pick-toggle${picking ? " active" : ""}`}
            aria-label={picking ? t("inspector.browserPickCancel") : t("inspector.browserPick")}
            title={picking ? t("inspector.browserPickCancel") : t("inspector.browserPick")}
            aria-pressed={picking}
            disabled={!hasBrowser}
            onClick={onTogglePick}
          >
            <IconPick />
          </button>
        )}
        <button
          type="button"
          className={`icon-btn browser-responsive-toggle${responsive ? " active" : ""}`}
          aria-label={responsive ? t("inspector.browserResponsiveExit") : t("inspector.browserResponsive")}
          title={responsive ? t("inspector.browserResponsiveExit") : t("inspector.browserResponsive")}
          aria-pressed={responsive}
          onClick={onToggleResponsive}
        >
          <IconViewport />
        </button>
        <ActionMenu label={t("inspector.browserMore")} actions={moreActions} />
        <button
          type="button"
          className="icon-btn browser-close"
          aria-label={t("inspector.browserClose")}
          title={t("inspector.browserClose")}
          disabled={!hasBrowser}
          onClick={onClose}
        >
          <IconClose />
        </button>
      </div>
      <span className="browser-page-title" title={navigation.title || undefined}>
        {hasBrowser
          ? navigation.loading
            ? t("inspector.browserLoading")
            : navigation.title || browserHost(currentUrl || address)
          : ""}
      </span>
      {responsive && (
        <div
          className="browser-responsive-bar"
          role="group"
          aria-label={t("inspector.browserViewport")}
        >
          <select
            className="browser-control browser-control-preset"
            aria-label={t("inspector.browserPreset")}
            title={t("inspector.browserPreset")}
            value={preset}
            onChange={(event) => selectPreset(event.target.value)}
          >
            {VIEWPORT_PRESETS.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {presetLabels[candidate.id]}
              </option>
            ))}
            <option value="custom" disabled>
              {t("inspector.browserPresetCustom")}
            </option>
          </select>
          <input
            className="browser-control browser-dimension"
            aria-label={t("inspector.browserWidth")}
            aria-invalid={invalidWidth || undefined}
            title={invalidWidth ? rangeError("width") : undefined}
            inputMode="numeric"
            spellCheck={false}
            value={widthDraft}
            onChange={(event) => updateDraft("width", event.target.value)}
            onBlur={() => {
              if (skipBlur.current) { skipBlur.current = false; return; }
              commitDraft("width");
            }}
            onKeyDown={(event) => handleDimensionKey("width", event)}
          />
          <span className="browser-responsive-sep" aria-hidden="true">{"\u00d7"}</span>
          <input
            className="browser-control browser-dimension"
            aria-label={t("inspector.browserHeight")}
            aria-invalid={invalidHeight || undefined}
            title={invalidHeight ? rangeError("height") : undefined}
            inputMode="numeric"
            spellCheck={false}
            value={heightDraft}
            onChange={(event) => updateDraft("height", event.target.value)}
            onBlur={() => {
              if (skipBlur.current) { skipBlur.current = false; return; }
              commitDraft("height");
            }}
            onKeyDown={(event) => handleDimensionKey("height", event)}
          />
          <select
            className="browser-control browser-control-zoom"
            aria-label={t("inspector.browserZoom")}
            title={t("inspector.browserZoom")}
            value={zoom}
            onChange={(event) => onZoomChange(event.target.value as ViewportZoom)}
          >
            {ZOOM_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option === "fit" ? t("inspector.browserFit") : `${option}%`}
              </option>
            ))}
          </select>
        </div>
      )}
    </form>
  );
}
