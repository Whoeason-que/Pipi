import type { ReactNode } from "react";
import { Switch as RadixSwitch } from "radix-ui";

// 共享开关：Radix Switch（role="switch" 按钮）+ .switch 轨道圆钮样式。
// 传 label 时包一层 <label>，点文字也能切换；复杂标签（多行/图标）由调用方
// 自己排版 .switch-row > Switch + .toggle-label。
export function Switch({
  checked,
  onCheckedChange,
  disabled,
  label,
  title,
  ariaLabel,
  className,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  label?: ReactNode;
  title?: string;
  ariaLabel?: string;
  className?: string;
}) {
  const control = (
    <RadixSwitch.Root
      className={`switch${className ? ` ${className}` : ""}`}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel ?? (typeof label === "string" ? label : undefined)}
    >
      <RadixSwitch.Thumb className="switch-thumb" />
    </RadixSwitch.Root>
  );
  if (label === undefined) return control;
  return (
    <label className="switch-row">
      {control}
      <span className="toggle-label">{label}</span>
    </label>
  );
}
