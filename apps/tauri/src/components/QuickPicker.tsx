import { useState, type ReactNode } from "react";
import { Dialog } from "radix-ui";

type QuickPickerFrameProps = {
  open?: boolean;
  onClose: () => void;
  /** 可视隐藏的标题（sr-only），供无障碍命名。 */
  title: ReactNode;
  children: ReactNode;
};

// quick-picker 骨架：Radix Dialog + 遮罩 + .quick-picker 内容层。与 Modal 不同，
// Content 和 Overlay 是兄弟（.quick-picker 自带 fixed 定位，不靠 backdrop 居中）。
export function QuickPickerFrame({ open = true, ...props }: QuickPickerFrameProps) {
  // 关闭时不保留 Dialog 子树；下次 open 为 true 时 QuickPickerDialog 重新挂载，
  // 从而在首次 render 捕获新的 opener（Content 的 autoFocus 在提交阶段就搬家，
  // effect 里再读 activeElement 已经太晚）。这里没有退出动画，直接卸载与 Radix
  // Presence 的关闭结果一致。
  if (!open) return null;
  return <QuickPickerDialog {...props} />;
}

function QuickPickerDialog({ onClose, title, children }: Omit<QuickPickerFrameProps, "open">) {
  const [opener] = useState<HTMLElement | null>(() =>
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  return (
    <Dialog.Root open onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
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
            if (opener?.isConnected) opener.focus();
          }}
        >
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
