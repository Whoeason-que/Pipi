import { ContextMenu } from "radix-ui";
import type { ReactNode } from "react";
import type { MenuAction } from "./ActionMenu";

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
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="action-menu" aria-label={label}>
          {actions.map((action) => (
            <ContextMenu.Item
              key={action.label}
              className={action.danger ? "action-menu-item danger" : "action-menu-item"}
              disabled={action.disabled}
              onSelect={() => setTimeout(action.run, 0)}
            >
              {action.label}
            </ContextMenu.Item>
          ))}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
