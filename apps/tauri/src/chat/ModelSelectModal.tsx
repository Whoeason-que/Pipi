import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Modal } from "../components/Modal";
import { Notice } from "../components/Notice";
import { errorMessage } from "../errors.ts";
import {
  catalogSourceLabel,
  findCatalogModel,
  matchProvider,
  modelApiOverride,
  pinnedApiConflict,
  resolveContextWindow,
  resolveMaxTokens,
} from "../catalog";
import {
  formatTokens
} from "../chat-runtime";
import { ModelPicker } from "../ModelPicker";
import { ReasoningSelect } from "../ReasoningSelect";
import { ChoiceSelect } from "../Select";
import { API_LABELS, pinnedProtocolHint, type ModelConfig, type ProviderConfig, type ReasoningEffort } from "../types";
import { useCatalog } from "../use-catalog";
import { useI18n } from "../i18n";


// ============ 会话模型选择 ============

type SessionModelMode = "default" | "custom";
const MODE_NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]);

interface ModelSelectModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (target: { isCustom: boolean; model: ModelConfig | null }) => Promise<void>;
  currentModel: ModelConfig | null;
  isCustomModel: boolean;
  agentDefaultModel: ModelConfig | null;
  providers: ProviderConfig[];
}

export default function ModelSelectModal({
  isOpen,
  onClose,
  onConfirm,
  currentModel,
  isCustomModel,
  agentDefaultModel,
  providers,
}: ModelSelectModalProps) {
  const { t } = useI18n();
  const [mode, setMode] = useState<SessionModelMode>(isCustomModel ? "custom" : "default");

  const initialProvider = providers.find((p) => {
    if (isCustomModel && currentModel) {
      return p.api === currentModel.api && (p.baseUrl || "") === (currentModel.baseUrl || "");
    }
    if (agentDefaultModel) {
      return p.api === agentDefaultModel.api && (p.baseUrl || "") === (agentDefaultModel.baseUrl || "");
    }
    return false;
  }) ?? providers[0];

  const [selectedProviderId, setSelectedProviderId] = useState<string>(initialProvider?.id || "");
  const [modelId, setModelId] = useState<string>(
    (isCustomModel ? currentModel : agentDefaultModel)?.id ?? ""
  );
  const [maxTokens, setMaxTokens] = useState<number>(
    (isCustomModel ? currentModel : agentDefaultModel)?.maxTokens ?? 8192
  );
  const [contextWindow, setContextWindow] = useState<number>(
    (isCustomModel ? currentModel : agentDefaultModel)?.contextWindow ?? 0
  );
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort | null>(
    (isCustomModel ? currentModel : agentDefaultModel)?.reasoningEffort ?? null,
  );
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  // 目录拉不到不影响切换模型：ModelPicker 会退化成手填，错误静默忽略
  const { catalog } = useCatalog();
  // Escape 先让给展开中的下拉菜单，否则一次按键会连菜单带弹窗一起关。


  // 当前选中的供应商在目录里的条目（按「协议 + 端点」反查，口径与会话绑定一致）
  const activeProvider = providers.find((p) => p.id === selectedProviderId);
  const entry = matchProvider(catalog, activeProvider?.api ?? "", activeProvider?.baseUrl ?? "");

  if (!isOpen) return null;

  // 切换供应商必须清掉上一个供应商残留的模型 ID 与限额，
  // 否则会保存出「B 的端点 + A 的模型/上限」这种静默错配。
  const handleProviderChange = (nextProviderId: string) => {
    setSelectedProviderId(nextProviderId);
    setModelId("");
    setMaxTokens(8192);
    setContextWindow(0);
    setReasoningEffort(null);
  };
  const pickedModel = findCatalogModel(entry, modelId);
  // 目录标注的模型级协议：auto 时后端按它请求；钉死时只提醒、不改写。
  const providerApi = activeProvider?.api ?? "openai-completions";
  const apiMode = activeProvider?.apiMode ?? "auto";
  const modelOverride = modelApiOverride(pickedModel, apiMode);
  const pinnedConflict = pinnedApiConflict(pickedModel, providerApi, apiMode);

  // 与 QuestionCards 的 radiogroup 保持同一 APG 口径：方向键/Home/End 移动焦点即选中，
  // tab 只落在当前选中卡上（roving tabindex）。
  const handleModeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!MODE_NAV_KEYS.has(event.key)) return;
    event.preventDefault();
    const radios = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    );
    if (!radios.length) return;
    const current = radios.indexOf(document.activeElement as HTMLButtonElement);
    const delta = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
    const nextIndex = event.key === "Home"
      ? 0
      : event.key === "End"
        ? radios.length - 1
        : current < 0
          ? 0
          : (current + delta + radios.length) % radios.length;
    const next = radios[nextIndex];
    const nextMode = next?.dataset.mode;
    if (!next || (nextMode !== "default" && nextMode !== "custom")) return;
    next.focus();
    setMode(nextMode);
  };

  const handleSave = async () => {
    setModalError(null);
    setSaving(true);
    try {
      if (mode === "default") {
        await onConfirm({ isCustom: false, model: agentDefaultModel });
      } else {
        const trimmed = modelId.trim();
        if (!trimmed) {
          setModalError(t("chat.modelIdRequired"));
          setSaving(false);
          return;
        }
        const provider = providers.find((p) => p.id === selectedProviderId);
        if (!provider) {
          setModalError(t("chat.providerRequired"));
          setSaving(false);
          return;
        }
        const targetModel: ModelConfig = {
          id: trimmed,
          name: trimmed,
          api: provider.api,
          baseUrl: provider.baseUrl || "",
          maxTokens: maxTokens > 0 ? maxTokens : 8192,
          contextWindow: contextWindow > 0 ? contextWindow : 0,
          reasoningEffort,
        };
        await onConfirm({ isCustom: true, model: targetModel });
      }
    } catch (err: unknown) {
      setModalError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose} title={t("chat.selectSessionModel")} className="model-select-modal" dismissBlocked={saving}>
            <div className="modal-section">
              {/* 两卡互斥单选（跟随默认 / 自定义）：radiogroup 语义，视觉不变。 */}
              <div
                className="mode-toggle-group"
                role="radiogroup"
                aria-label={t("chat.selectSessionModel")}
                onKeyDown={handleModeKeyDown}
              >
                <button
                  type="button"
                  role="radio"
                  data-mode="default"
                  aria-checked={mode === "default"}
                  tabIndex={mode === "default" ? 0 : -1}
                  className={`mode-toggle-card ${mode === "default" ? "active" : ""}`}
                  onClick={() => setMode("default")}
                >
                  <div className="mode-toggle-title">{t("chat.followAgentDefault")}</div>
                  <div className="mode-toggle-desc">
                    {agentDefaultModel ? (
                      <span className="mono">{agentDefaultModel.id}</span>
                    ) : (
                      <span className="mode-toggle-hint">{t("chat.noAgentDefault")}</span>
                    )}
                  </div>
                </button>

                <button
                  type="button"
                  role="radio"
                  data-mode="custom"
                  aria-checked={mode === "custom"}
                  tabIndex={mode === "custom" ? 0 : -1}
                  className={`mode-toggle-card ${mode === "custom" ? "active" : ""}`}
                  onClick={() => setMode("custom")}
                >
                  <div className="mode-toggle-title">{t("chat.customSessionModel")}</div>
                  <div className="mode-toggle-desc">
                    {t("chat.customSessionModelHint")}
                  </div>
                </button>
              </div>
            </div>

            {mode === "custom" && (
              <div className="modal-section custom-model-form">
                <div className="form-row">
                  <label className="label" htmlFor="model-provider-select">{t("chat.provider")}</label>
                  {providers.length > 0 ? (
                    <ChoiceSelect
                      id="model-provider-select"
                      value={selectedProviderId}
                      choices={providers.map((p) => ({
                        value: p.id,
                        label: t("chat.providerOption", {
                          name: p.name || p.id,
                          protocol: API_LABELS[p.api],
                        }),
                      }))}
                      onChange={handleProviderChange}
                      menuInPortal
                    />
                  ) : (
                    <Notice tone="warn">
                      {t("chat.noProviders")}
                    </Notice>
                  )}
                </div>

                <div className="form-row">
                  <label className="label" htmlFor="session-model-id">{t("chat.model")}</label>
                  <ModelPicker
                    id="session-model-id"
                    providers={providers}
                    providerId={selectedProviderId}
                    modelId={modelId}
                    disabled={saving}
                    placeholder={t("chat.modelPlaceholder")}
                    onModelChange={(nextId, model) => {
                      if (nextId !== modelId) setReasoningEffort(null);
                      setModelId(nextId);
                      // 手填（model 为 undefined）时保留已有限额：不能因为改了个 ID 就静默把
                      // 目录/用户先前的 maxTokens、contextWindow 复位成默认值。
                      setMaxTokens(resolveMaxTokens(model, maxTokens));
                      setContextWindow(resolveContextWindow(model, contextWindow));
                    }}
                  />
                </div>

                <div className="form-row">
                  <ReasoningSelect
                    id="session-reasoning-effort"
                    value={reasoningEffort}
                    onChange={setReasoningEffort}
                    disabled={saving || !modelId.trim() || !selectedProviderId}
                  />
                </div>

                {entry && entry.models.length > 0 ? (
                  <div className="form-row">
                    <div className="hint">
                      {t("chat.catalogHint", {
                        provider: entry.name,
                        count: entry.models.length,
                        source: catalog
                          ? catalogSourceLabel(catalog)
                          : t("chat.catalogSourceFallback"),
                      })}
                    </div>
                    {pickedModel && (
                      <div className="hint mono">
                        {t("chat.selectedModelSummary", {
                          model: pickedModel.name,
                          context: formatTokens(pickedModel.context),
                          output: formatTokens(pickedModel.output),
                        })}
                        {modelOverride
                          ? ` · ${t("chat.selectedModelProtocol", {
                              protocol: API_LABELS[modelOverride],
                            })}`
                          : ""}
                      </div>
                    )}
                    {pinnedConflict && (
                      <div className="hint">{pinnedProtocolHint(pinnedConflict, providerApi)}</div>
                    )}
                  </div>
                ) : (
                  providers.length > 0 && (
                    <div className="form-row">
                      <div className="hint">
                        {t("chat.providerNotInCatalog")}
                      </div>
                    </div>
                  )
                )}
              </div>
            )}

            {modalError && <Notice tone="danger" className="form-error-banner">{modalError}</Notice>}

            <div className="modal-actions">
              <button type="button" className="btn ghost" onClick={onClose} disabled={saving}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={handleSave}
                disabled={saving || (mode === "custom" && (!modelId.trim() || !selectedProviderId))}
              >
                {saving ? t("chat.switching") : t("chat.confirmSwitch")}
              </button>
            </div>
    </Modal>
  );
}
