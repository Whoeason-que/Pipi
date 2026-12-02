import { useCallback, useRef, type RefObject } from "react";

// 与 use-dialog-focus 的 Tab 循环同一组可聚焦元素。右键菜单的 asChild
// 触发器经常只是行容器；真正的返回目标是容器里的主控件（例如文件行按钮）。
const FOCUSABLE_SELECTOR = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

const focusElement = (element: HTMLElement | null | undefined): boolean => {
  if (!element?.isConnected) return false;
  element.focus();
  return document.activeElement === element;
};

const focusTrigger = (trigger: HTMLElement | null | undefined): boolean => {
  if (!trigger?.isConnected) return false;
  if (focusElement(trigger)) return true;
  if (!trigger.matches(FOCUSABLE_SELECTOR)) {
    for (const nested of trigger.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)) {
      if (focusElement(nested)) return true;
    }
  }
  return false;
};

/**
 * 菜单动作的统一点火方式：菜单项的 `onSelect` 里只调用 `defer` 记下动作，
 * 根菜单的 `onOpenChange` 接到 `handleOpenChange`；确认菜单已经关闭后，下一个
 * 任务再执行动作，避免菜单滚动锁与接着打开的弹窗互相抢焦点。
 *
 * Radix 自己的焦点恢复同样排在 `setTimeout(0)` 里，时序不能作为 Dialog 记录
 * opener 的依据；因此动作执行前显式归还焦点。Dropdown 传 trigger ref。
 * ContextMenu 的定位锚点是虚拟坐标：在 Trigger 的 `onContextMenu` /
 * `onPointerDown` 里调用 `captureOpener` 记住菜单打开前的焦点；asChild 的
 * 实际触发元素能聚焦时优先回到它，普通容器则先试其中的第一个可聚焦控件，
 * 最后才回退到 opener。
 */
export function useDeferredMenuAction<T extends HTMLElement>(
  triggerRef?: RefObject<T | null>,
): {
  captureOpener: () => void;
  defer: (run: () => void) => void;
  handleOpenChange: (open: boolean) => void;
} {
  const openerRef = useRef<HTMLElement | null>(null);
  const pendingRef = useRef<(() => void) | null>(null);

  const captureOpener = useCallback(() => {
    openerRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  }, []);

  const defer = useCallback((run: () => void) => {
    pendingRef.current = run;
  }, []);

  const handleOpenChange = useCallback((open: boolean) => {
    if (open) return;
    const run = pendingRef.current;
    pendingRef.current = null;
    if (!run) return;
    window.setTimeout(() => {
      const trigger = triggerRef?.current ?? null;
      const opener = openerRef.current;
      const restored = trigger ? focusTrigger(trigger) : focusElement(opener);
      if (!restored && trigger !== opener) focusElement(opener);
      run();
    }, 0);
  }, [triggerRef]);

  return { captureOpener, defer, handleOpenChange };
}
