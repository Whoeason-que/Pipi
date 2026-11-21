import type { ReactNode } from "react";
import { ToggleGroup } from "radix-ui";

// 分段控件：互斥单选切换（Radix ToggleGroup，自带 roving tabindex 与
// aria-pressed/data-state）。功能样式（宽度/网格/密度）走 className /
// itemClassName；点中当前项不改变值。
export function Segmented<T>({
  value,
  options,
  onChange,
  className,
  itemClassName,
  ariaLabel,
}: {
  value: T;
  options: { value: T; label: ReactNode; className?: string }[];
  onChange: (value: T) => void;
  className?: string;
  itemClassName?: string;
  ariaLabel?: string;
}) {
  const keyOf = (item: T) => String(item);
  return (
    <ToggleGroup.Root
      type="single"
      className={`segmented${className ? ` ${className}` : ""}`}
      value={keyOf(value)}
      onValueChange={(v) => {
        const match = options.find((o) => keyOf(o.value) === v);
        if (match) onChange(match.value);
      }}
      aria-label={ariaLabel}
    >
      {options.map((o) => (
        <ToggleGroup.Item
          key={keyOf(o.value)}
          value={keyOf(o.value)}
          className={`segmented-item${itemClassName ? ` ${itemClassName}` : ""}${o.className ? ` ${o.className}` : ""}`}
        >
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
