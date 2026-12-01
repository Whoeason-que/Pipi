import { useId, type ReactNode } from "react";
import { Dialog } from "radix-ui";
import { useI18n } from "../i18n";
import { IconClose } from "../icons";
import { useDialogReturnFocus } from "./use-dialog-focus";

// react-select 的菜单挂在 body（menuInPortal）：菜单开着时按 Escape / 点菜单项
// 都不算「弹窗外交互」。
const selectMenuOpen = () => Boolean(document.querySelector(".pipi-select__menu"));
const selectMenuTarget = (target: EventTarget | null) =>
  target instanceof Element && Boolean(target.closest(".pipi-select__menu"));

// 共享弹窗壳：Radix Dialog（焦点陷阱、滚动锁、Escape）+ .modal/.modal-header 骨架。
// 功能弹窗只写标题与正文；确认框走 components/ConfirmModal（alertdialog 形态）。
export function Modal({
  onClose,
  title,
  className,
  dismissBlocked = false,
  busy = false,
  children,
}: {
  onClose: () => void;
  title: ReactNode;
  className?: string;
  /** 保存中/提交中：挡住 Escape、点遮罩与右上关闭。 */
  dismissBlocked?: boolean;
  /** 提交中的无障碍状态；与 dismissBlocked 通常一起开。 */
  busy?: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const returnFocus = useDialogReturnFocus();
  const titleId = useId();
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !dismissBlocked) onClose(); }}>
      <Dialog.Portal>
        {/* Content 嵌在 Overlay 内：`.modal-backdrop` 是既有的 flex 居中层，
            Radix 默认把两者渲染成兄弟，那样 `.modal` 会失去居中。 */}
        <Dialog.Overlay className="modal-backdrop">
          <Dialog.Content
            className={`modal${className ? ` ${className}` : ""}`}
            // Radix Dialog 1.3 不输出 aria-modal，而 App / RightRail / ChatView /
            // BrowserPanel 的「有模态打开吗」守卫都查这个属性。
            aria-modal="true"
            aria-busy={busy}
            aria-describedby={undefined}
            onEscapeKeyDown={(event) => {
              if (dismissBlocked || selectMenuOpen()) event.preventDefault();
            }}
            onInteractOutside={(event) => {
              if (dismissBlocked || selectMenuTarget(event.target)) event.preventDefault();
            }}
            onCloseAutoFocus={returnFocus}
          >
            <div className="modal-header">
              <Dialog.Title id={titleId}>{title}</Dialog.Title>
              <button
                type="button"
                className="icon-btn close-btn"
                onClick={onClose}
                disabled={dismissBlocked}
                title={t("common.close")}
              >
                <IconClose />
              </button>
            </div>
            {children}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
