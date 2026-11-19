import { useState } from "react";
import { Dialog } from "radix-ui";
import { useI18n } from "../i18n";
import { IconClose } from "../icons";
import { useDialogReturnFocus } from "./use-dialog-focus";

/**
 * 删除确认框。焦点陷阱、背景 inert、滚动锁与 Escape/点外关闭由 Radix Dialog
 * 负责，视觉仍是 `.modal` / `.confirm-modal` 自有样式。
 */
export default function ConfirmModal({
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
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
                try {
                  await onConfirm();
                } finally {
                  setBusy(false);
                  onCancel();
                }
              }}
            >
              {busy ? t("components.deleting") : confirmLabel ?? t("components.deletePermanently")}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
