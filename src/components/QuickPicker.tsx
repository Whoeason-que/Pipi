import { useCallback, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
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

// combobox 输入框 + listbox 的键盘导航与 ARIA 连线：↑↓ 循环选择、Enter 交给
// onEnter（无结果时传 null）、鼠标悬停同步选中、滚动跟随。option 的点击/内容
// 仍由调用方决定。
export function useQuickPickerList({
  count,
  onEnter,
}: {
  count: number;
  onEnter: (index: number | null) => void;
}) {
  const id = useId();
  const [selected, setSelected] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const current = count ? Math.min(selected, count - 1) : 0;
  const optionId = useCallback((index: number) => `${id}-${index}`, [id]);

  const inputProps = {
    role: "combobox" as const,
    "aria-autocomplete": "list" as const,
    "aria-expanded": true,
    "aria-controls": id,
    "aria-activedescendant": count ? optionId(current) : undefined,
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!count) return;
        const next = (current + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
        setSelected(next);
        listRef.current
          ?.querySelector(`#${CSS.escape(optionId(next))}`)
          ?.scrollIntoView({ block: "nearest" });
      }
      if (event.key === "Enter") {
        event.preventDefault();
        onEnter(count ? current : null);
      }
    },
  };

  const listProps = { id, role: "listbox" as const, ref: listRef };

  const optionProps = useCallback((index: number) => ({
    id: optionId(index),
    role: "option" as const,
    "aria-selected": index === current,
    onMouseEnter: () => setSelected(index),
  }), [optionId, current]);

  return { inputProps, listProps, optionProps, selected: current, setSelected };
}
