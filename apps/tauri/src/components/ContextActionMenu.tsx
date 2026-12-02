import { ContextMenu } from "radix-ui";
import { useCallback, useRef, type ReactNode } from "react";
import type { MenuAction } from "./ActionMenu";
import { useDeferredMenuAction } from "./use-deferred-menu-action";

/**
 * 右键上下文菜单：复用 ActionMenu 的 `MenuAction` 与 `.action-menu` 样式。
 * 动作在菜单关闭后的下一个任务执行（与 ActionMenu 相同的焦点/滚动锁处理）。
 */
export function ContextActionMenu({
  label,
  actions,
  children,
}: {
  label: string;
  actions: MenuAction[];
  children: ReactNode;
}) {
  // ContextMenu 用虚拟坐标做定位锚点；这个 ref 落在 asChild 的实际触发元素上。
  // Radix 的类型仍是内部的 span 外壳，运行时子元素可能是按钮或行容器。
  const trigger = useRef<HTMLElement | null>(null);
  const setTrigger = useCallback((node: HTMLSpanElement | null) => {
    trigger.current = node;
  }, []);
  const { captureOpener, defer, handleOpenChange } = useDeferredMenuAction(trigger);
  return (
    <ContextMenu.Root onOpenChange={handleOpenChange}>
      <ContextMenu.Trigger
        ref={setTrigger}
        asChild
        onContextMenu={captureOpener}
        onPointerDown={captureOpener}
      >
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="action-menu" aria-label={label}>
          {actions.map((action) => (
            <ContextMenu.Item
              key={action.label}
              className={action.danger ? "action-menu-item danger" : "action-menu-item"}
              disabled={action.disabled}
              onSelect={() => defer(action.run)}
            >
              {action.label}
            </ContextMenu.Item>
          ))}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
