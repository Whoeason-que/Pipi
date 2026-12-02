import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useI18n } from "../i18n";
import type { QuestionAnswer, QuestionRecord } from "../types";
import ComposerInterventionCard from "./ComposerInterventionCard";

const NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]);

function QuestionCard({ record, onAnswer, onError }: { record: QuestionRecord; onAnswer: (id: string, answer: QuestionAnswer) => Promise<void>; onError: (message: string) => void }) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const optionsRef = useRef<HTMLDivElement>(null);
  const options = record.question.options ?? [];
  const submit = async () => {
    if (busy || (!selected && !text.trim())) return;
    setBusy(true);
    try { await onAnswer(record.questionId, { selectedOption: selected, text }); }
    catch (error) { onError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  // 单选语义：方向键与 Home/End 按 radiogroup 惯例移动焦点并选中（APG），
  // 在已选中项上 Space/Enter/点击仍然取消选择——提交前的本地状态，允许回到「都不选」。
  const handleOptionsKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!NAV_KEYS.has(event.key) || !options.length) return;
    event.preventDefault();
    const radios = Array.from(optionsRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []);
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
    if (!next || next.disabled) return;
    next.focus();
    setSelected(options[nextIndex] ?? null);
  };
  return (
    <ComposerInterventionCard
      className="question-card"
      ariaLabel={t("chat.questionTitle")}
      title={<>{t("chat.questionTitle")}{record.question.sync ? ` · ${t("chat.questionWaiting")}` : ""}</>}
      actions={
        <button type="button" className="btn" disabled={busy || (!selected && !text.trim())} onClick={() => void submit()}>{t("chat.questionSubmit")}</button>
      }
    >
      <p>{record.question.question}</p>
      {!!options.length && (
        <div ref={optionsRef} className="question-options" role="radiogroup" aria-label={t("chat.questionChoices")} onKeyDown={handleOptionsKeyDown}>
          {options.map((option, index) => (
            <button
              type="button"
              key={option}
              role="radio"
              aria-checked={selected === option}
              tabIndex={selected === option || (selected === null && index === 0) ? 0 : -1}
              onClick={() => setSelected(selected === option ? null : option)}
              disabled={busy}
            >
              {option}
            </button>
          ))}
        </div>
      )}
      <textarea value={text} onChange={event => setText(event.target.value)} placeholder={t("chat.questionPlaceholder")} aria-label={t("chat.questionPlaceholder")} disabled={busy} />
    </ComposerInterventionCard>
  );
}

export default function QuestionCards({ questions, onAnswer, onError }: { questions: QuestionRecord[]; onAnswer: (id: string, answer: QuestionAnswer) => Promise<void>; onError: (message: string) => void }) {
  const { t } = useI18n();
  const previous = questions.filter(q => q.status.state !== "pending");
  return <>
    {questions.filter(q => q.status.state === "pending").map(q => <QuestionCard key={q.questionId} record={q} onAnswer={onAnswer} onError={onError} />)}
    {!!previous.length && <details className="question-history">
      <summary>{t("chat.questionHistory", { count: previous.length })}</summary>
      {previous.map(q => <div key={q.questionId} className="question-history-item">
        <strong>{q.question.question}</strong>
        {(q.status.state === "answered" || q.status.state === "delivered")
          ? <p>{[q.status.answer.selectedOption, q.status.answer.text].filter(Boolean).join(" · ")}</p>
          : <p>{t(q.status.state === "interrupted" ? "chat.questionInterrupted" : "chat.questionCancelled")}</p>}
      </div>)}
    </details>}
  </>;
}
