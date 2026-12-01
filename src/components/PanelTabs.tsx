import type { HTMLAttributes, ReactNode } from "react";
import { Tabs } from "radix-ui";

export interface PanelTabItem {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  /** 计数徽标（共享 `.count-badge`）。 */
  badge?: ReactNode;
}

/**
 * 面板标签条的列表部分（Radix `Tabs.List` + triggers）。
 * 已经持有 `Tabs.Root` 的调用方（右栏外壳）用它，避免第二个 Root。
 */
export function PanelTabList({
  items,
  value,
  ariaLabel,
  className,
  itemClassName,
  itemProps,
}: {
  items: PanelTabItem[];
  value: string;
  ariaLabel: string;
  className?: string;
  /** 变体类，例如 `caption right-rail-tab` / `itab`。 */
  itemClassName?: string;
  /** 每个 trigger 的额外属性（如 `id` / `aria-controls`）。 */
  itemProps?: (id: string) => HTMLAttributes<HTMLButtonElement>;
}) {
  return (
    <Tabs.List className={className ?? "right-rail-tabs"} aria-label={ariaLabel}>
      {items.map((item) => (
        <Tabs.Trigger
          key={item.id}
          value={item.id}
          {...itemProps?.(item.id)}
          className={`panel-tab${itemClassName ? ` ${itemClassName}` : ""}${value === item.id ? " active" : ""}`}
        >
          {item.icon}
          {item.label}
          {item.badge !== undefined && <span className="count-badge">{item.badge}</span>}
        </Tabs.Trigger>
      ))}
    </Tabs.List>
  );
}

/**
 * 独立的面板/右栏标签条（自带 Radix `Tabs.Root`）。
 * 内容由调用方按 `value` 渲染时使用（Agent 设置、检查器）。
 */
export function PanelTabs({
  items,
  value,
  onChange,
  ariaLabel,
  className,
  itemClassName,
  itemProps,
}: {
  items: PanelTabItem[];
  value: string;
  onChange: (id: string) => void;
  ariaLabel: string;
  className?: string;
  itemClassName?: string;
  itemProps?: (id: string) => HTMLAttributes<HTMLButtonElement>;
}) {
  return (
    <Tabs.Root className="tablist-host" value={value} onValueChange={onChange}>
      <PanelTabList
        items={items}
        value={value}
        ariaLabel={ariaLabel}
        className={className}
        itemClassName={itemClassName}
        itemProps={itemProps}
      />
    </Tabs.Root>
  );
}
