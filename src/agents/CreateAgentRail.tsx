import { useI18n } from "../i18n";
import { RightRail, type RightRailController } from "../app/right-rail";
import type { ProviderConfig, SandboxMode } from "../types";

interface CreateAgentRailProps {
  controller: RightRailController;
  name: string;
  description: string;
  workspace: string;
  providerId: string;
  modelId: string;
  tools: string[];
  sandbox: SandboxMode;
  providers: ProviderConfig[];
}

/** 新建 Agent 的右栏：表单的实时草稿，不发额外 IPC。 */
export function CreateAgentRail({
  controller,
  name,
  description,
  workspace,
  providerId,
  modelId,
  tools,
  sandbox,
  providers,
}: CreateAgentRailProps) {
  const { t } = useI18n();
  const provider = providers.find((item) => item.id === providerId);
  const modelLabel = modelId
    ? provider?.name
      ? `${provider.name} / ${modelId}`
      : modelId
    : t("workspace.noModel");

  return (
    <RightRail
      id="create-agent-rail"
      controller={controller}
      label={t("agents.railTitle")}
      subtitle={t("agents.railSubtitle")}
    >
      <section className="right-rail-section">
        <h3>{t("agents.railDraftSection")}</h3>
        {description && <p>{description}</p>}
        <div className="right-rail-kv">
          <span>{t("agents.railNameLabel")}</span>
          <span>{name.trim() || t("agents.railUntitled")}</span>
        </div>
        <div className="right-rail-kv">
          <span>{t("workspace.directory")}</span>
          <span className="mono">{workspace.trim() || t("agents.railDefaultWorkspace")}</span>
        </div>
        <div className="right-rail-kv">
          <span>{t("agents.railModelLabel")}</span>
          <span className="mono">{modelLabel}</span>
        </div>
        <div className="right-rail-kv">
          <span>{t("agents.sandbox")}</span>
          <span>{t(`workspace.sandbox.${sandbox}`)}</span>
        </div>
      </section>
      <section className="right-rail-section">
        <h3>{t("agents.tools")}</h3>
        <div className="rail-tags">
          {tools.map((tool) => (
            <span className="tag" key={tool}>{tool}</span>
          ))}
        </div>
      </section>
      <section className="right-rail-section">
        <p className="right-rail-note">{t("agents.railNote")}</p>
      </section>
    </RightRail>
  );
}
