import { IconArrowUpRight, IconSend, IconStop } from "../icons";
import { useI18n } from "../i18n";

interface Props {
  running: boolean;
  stopping: boolean;
  busy: boolean;
  stopLabel: string;
  sendLabel: string;
  steerDisabled: boolean;
  sendDisabled: boolean;
  onStop: () => void;
  onSteer: () => void;
  onSend: () => void;
}

/** Ghost stop/steer and a single filled send action; only send carries the primary color. */
export default function SendAction({ running, stopping, busy, stopLabel, sendLabel, steerDisabled, sendDisabled, onStop, onSteer, onSend }: Props) {
  const { t } = useI18n();
  const steerLabel = t("chat.steer");
  return <div className="send-action" role="group" aria-label={t("chat.messageActions")}>
    {busy && <span className="send-waiting" role="status">{t("chat.waiting")}</span>}
    <button type="button" className="send-action-button stop" disabled={!running || stopping} title={stopLabel} aria-label={stopLabel} onClick={onStop}><IconStop /></button>
    <button type="button" className="send-action-button steer" disabled={steerDisabled} title={steerLabel} aria-label={steerLabel} onClick={onSteer}><IconArrowUpRight /></button>
    <button type="button" className="send-action-button send" disabled={sendDisabled} title={sendLabel} aria-label={sendLabel} onClick={onSend}><IconSend /></button>
  </div>;
}
