import { useRef, type ReactNode } from "react";
import { Dialog } from "radix-ui";

// quick-picker 骨架：Radix Dialog + 遮罩 + .quick-picker 内容层。与 Modal 不同，
// Content 和 Overlay 是兄弟（.quick-picker 自带 fixed 定位，不靠 backdrop 居中）。
export function QuickPickerFrame({
  open = true,
  onClose,
  title,
  children,
}: {
  open?: boolean;
  onClose: () => void;
  /** 可视隐藏的标题（sr-only），供无障碍命名。 */
  title: ReactNode;
  children: ReactNode;
}) {
  const opener = useRef(document.activeElement);
  return (
    <Dialog.Root open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="quick-picker-backdrop" />
        <Dialog.Content
          className="quick-picker"
          // Radix Dialog 1.3 不输出 aria-modal，而 App / RightRail / ChatView /
          // BrowserPanel 的「有模态打开吗」守卫都查这个属性。
          aria-modal="true"
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => { if (event.isComposing) event.preventDefault(); }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = opener.current;
            if (target instanceof HTMLElement && target.isConnected) target.focus();
          }}
        >
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
