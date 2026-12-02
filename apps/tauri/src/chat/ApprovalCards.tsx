import { useState } from "react";
import { useI18n } from "../i18n";
import type { ApprovalDecision, ApprovalRequest } from "../types";
import { parseToolName } from "./tool-identity";
import ComposerInterventionCard from "./ComposerInterventionCard";

function ApprovalCard({ approval, onAnswer, onError }: { approval: ApprovalRequest; onAnswer: (approval: ApprovalRequest, decision: ApprovalDecision) => Promise<void>; onError: (message: string) => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const answer = async (decision: ApprovalDecision) => {
    if (busy) return;
    setBusy(true);
    try { await onAnswer(approval, decision); }
    catch (error) { onError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  return (
    <ComposerInterventionCard
      tone="warn"
      className="approval-card"
      ariaLabel={t("chat.approvalTitle")}
      title={t("chat.approvalTitle")}
      actions={<>
        <button type="button" className="btn" disabled={busy} onClick={() => void answer("allow_once")}>{t("chat.approvalAllowOnce")}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => void answer("deny")}>{t("chat.approvalDeny")}</button>
      </>}
    >
      <p>{approval.reason}</p>
      <div>{parseToolName(approval.toolName).display}</div>
      <pre>{JSON.stringify(approval.arguments, null, 2)}</pre>
    </ComposerInterventionCard>
  );
}

export default function ApprovalCards({ approvals, onAnswer, onError }: { approvals: ApprovalRequest[]; onAnswer: (approval: ApprovalRequest, decision: ApprovalDecision) => Promise<void>; onError: (message: string) => void }) {
  return <>{approvals.map(approval => <ApprovalCard key={approval.approvalId} approval={approval} onAnswer={onAnswer} onError={onError} />)}</>;
}
