import { useRef } from "react";
import { DropdownMenu } from "radix-ui";
import { IconMore } from "../icons";
import { useDeferredMenuAction } from "./use-deferred-menu-action";

export interface MenuAction { label: string; run: () => void; danger?: boolean; disabled?: boolean }

/**
 * 行尾「⋯」操作菜单。定位、碰撞翻转、焦点回收与键盘导航交给 Radix，
 * 外观仍是 `.action-menu` 自有样式；动作在菜单关闭后的下一个任务执行，
 * 避免菜单的滚动锁与接着打开的弹窗互相抢焦点。
 */
export default function ActionMenu({ label, actions }: { label: string; actions: MenuAction[] }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const { defer, handleOpenChange } = useDeferredMenuAction(trigger);
  return (
    <DropdownMenu.Root onOpenChange={handleOpenChange}>
      <DropdownMenu.Trigger asChild>
        <button ref={trigger} type="button" className="icon-btn compact more-trigger" aria-label={label} title={label}>
          <IconMore />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="action-menu"
          aria-label={label}
          align="end"
          sideOffset={4}
          collisionPadding={8}
        >
          {actions.map((action) => (
            <DropdownMenu.Item
              key={action.label}
              className={action.danger ? "action-menu-item danger" : "action-menu-item"}
              disabled={action.disabled}
              onSelect={() => defer(action.run)}
            >
              {action.label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
