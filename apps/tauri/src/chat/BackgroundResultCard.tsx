import { IconAlertTriangle, IconCheck } from "../icons";
import { useI18n } from "../i18n";
import SystemEventCard from "./SystemEventCard";
import {
  backgroundResultLabel,
  type BackgroundResultView,
} from "./background-result";

/** 右栏时间线里的后台任务完成通知（不是用户气泡）。 */
export default function BackgroundResultCard({
  result,
}: {
  result: BackgroundResultView;
}) {
  const { t } = useI18n();
  const failed = result.status === "failed";
  return (
    <SystemEventCard
      tone={failed ? "danger" : "ok"}
      role="status"
      icon={failed ? <IconAlertTriangle size={16} /> : <IconCheck />}
      title={failed ? t("chat.backgroundFailed") : t("chat.backgroundDone")}
      meta={<>
        {backgroundResultLabel(result)}
        {result.exitCode != null ? ` · exit ${result.exitCode}` : ""}
      </>}
      metaTitle={result.jobId}
    >
      {result.error && <div className="background-error">{result.error}</div>}
      {result.output && (
        <details className="background-output">
          <summary>{t("inspector.output")}</summary>
          <pre>{result.output}</pre>
        </details>
      )}
    </SystemEventCard>
  );
}
