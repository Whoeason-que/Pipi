import { EmptyState } from "../components/EmptyState";
import { useI18n } from "../i18n";
import { IconCheck } from "../icons";

/** 「没有需要介入的会话 / Agent」的共享空态：工作区总览与关注列表共用。 */
export function AttentionCleared({ hint }: { hint: string }) {
  const { t } = useI18n();
  return (
    <EmptyState
      className="attention-clear"
      icon={<IconCheck />}
      iconTone="ok"
      heading="h2"
      title={t("workspace.attentionClearTitle")}
      hint={hint}
    />
  );
}
