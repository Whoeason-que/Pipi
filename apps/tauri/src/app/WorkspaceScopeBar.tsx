// 共享的下拉单选菜单内容（如 Git 仓库选择器等）。
// 走 Radix 下拉（定位 / 碰撞翻转 / 键盘导航），外观自有：菜单行是「标题 + 灰色描述行 + 选中对勾」。
import { DropdownMenu } from "radix-ui";
import { IconCheck } from "../icons";

/** 下拉一行：标题 + 灰色描述行 + 选中对勾。 */
export interface ScopeMenuOption {
  value: string;
  label: string;
  description?: string;
  title?: string;
}

/** 共享的 scope 菜单内容：Git 仓库选择器等共用同一套行样式。 */
export function ScopeRadioMenu({
  options,
  value,
  onSelect,
  ariaLabel,
}: {
  options: ScopeMenuOption[];
  value: string;
  onSelect: (value: string) => void;
  ariaLabel: string;
}) {
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        className="action-menu scope-menu"
        aria-label={ariaLabel}
        align="start"
        sideOffset={4}
        collisionPadding={8}
      >
        <DropdownMenu.RadioGroup value={value} onValueChange={onSelect}>
          {options.map((option) => (
            <DropdownMenu.RadioItem
              key={option.value}
              value={option.value}
              className="action-menu-item scope-menu-item"
              title={option.title}
            >
              <span className="scope-menu-text">
                <span className="scope-menu-title">{option.label}</span>
                {option.description && <span className="scope-menu-desc">{option.description}</span>}
              </span>
              <DropdownMenu.ItemIndicator className="scope-menu-check">
                <IconCheck />
              </DropdownMenu.ItemIndicator>
            </DropdownMenu.RadioItem>
          ))}
        </DropdownMenu.RadioGroup>
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  );
}
