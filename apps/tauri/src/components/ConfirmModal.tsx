import { useState } from "react";
import { Dialog } from "radix-ui";
import { useI18n } from "../i18n";
import { IconClose } from "../icons";
import { errorMessage } from "../errors";
import { useDialogReturnFocus } from "./use-dialog-focus";
import { Notice } from "./Notice";

/**
 * 删除确认框。焦点陷阱、背景 inert、滚动锁与 Escape/点外关闭由 Radix Dialog
 * 负责，视觉仍是 `.modal` / `.confirm-modal` 自有样式。
 *
 * 确认动作是异步的：失败时留在框内并展示错误，不吞掉异常；只有成功才关闭。
 */
export default function ConfirmModal({
  title,
  message,
  confirmLabel,
  busyLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  /** 忙碌时的按钮文案；默认是删除语义。 */
  busyLabel?: string;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const returnFocus = useDialogReturnFocus();
  const closeBlocked = (event: Event) => {
    if (busy) event.preventDefault();
  };

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) onCancel(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-backdrop" />
        <Dialog.Content
          className="modal confirm-modal"
          role="alertdialog"
          // Radix Dialog 1.3 不输出 aria-modal，而 App / RightRail / ChatView /
          // BrowserPanel 的「有模态打开吗」守卫都查这个属性。
          aria-modal="true"
          aria-busy={busy}
          onEscapeKeyDown={closeBlocked}
          onPointerDownOutside={closeBlocked}
          onInteractOutside={closeBlocked}
          onCloseAutoFocus={returnFocus}
        >
          <div className="modal-header">
            <Dialog.Title>{title}</Dialog.Title>
            <button type="button" className="icon-btn close-btn" onClick={onCancel} title={t("common.cancel")} disabled={busy}>
              <IconClose />
            </button>
          </div>
          <div className="modal-section">
            <Dialog.Description className="confirm-message">{message}</Dialog.Description>
          </div>
          {error && (
            <div className="modal-section">
              <Notice compact>{error}</Notice>
            </div>
          )}
          <div className="modal-actions">
            <button type="button" className="btn ghost" onClick={onCancel} disabled={busy}>
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="btn danger"
              aria-busy={busy}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await onConfirm();
                  onCancel();
                } catch (caught) {
                  setError(errorMessage(caught));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? (busyLabel ?? t("components.deleting")) : confirmLabel ?? t("components.deletePermanently")}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
