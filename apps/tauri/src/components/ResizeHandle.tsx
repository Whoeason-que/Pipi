import type { ResizableHandleProps } from "../resizable";

export interface ResizeHandleProps extends ResizableHandleProps {
  /** 上下文类只用于响应式隐藏（`sidebar-resize` / `right-rail-resize` / `inspector-resize`）。 */
  className: string;
  title: string;
  label: string;
}

/**
 * 面板分隔条的唯一渲染入口。
 *
 * 几何、hover / active / focus 皮肤都由 `.resize-handle` 统一拥有；
 * 调用点只传上下文类与可访问名称，避免三个面板再各自长歪。
 */
export function ResizeHandle({ className, title, label, ...handleProps }: ResizeHandleProps) {
  return (
    <div
      className={`resize-handle ${className}`}
      title={title}
      aria-label={label}
      {...handleProps}
    />
  );
}
