import type { KeyboardEvent as ReactKeyboardEvent } from "react";

/**
 * 标签条方向键导航（APG 自动激活模式）：ArrowLeft/Right 循环移动并立即激活，
 * Home/End 跳到首/末标签；激活后焦点跟随到新选中的 tab。调用方只需提供
 * 有序 id 列表、当前激活 id 与激活回调：

 *   onKeyDown={(event) => handleTabStripKeyDown(event, { items, activeId, onActivate })}
 *
 * 各标签仍自行维护 roving tabindex（选中项 0、其余 -1）。
 */
export function handleTabStripKeyDown<T>(
  event: ReactKeyboardEvent<HTMLElement>,
  nav: { items: readonly T[]; activeId: T; onActivate: (id: T) => void },
): void {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
  const index = nav.items.indexOf(nav.activeId);
  if (index < 0 || nav.items.length < 2) return;
  event.preventDefault();
  const next = event.key === "Home"
    ? nav.items[0]
    : event.key === "End"
      ? nav.items[nav.items.length - 1]
      : nav.items[(index + (event.key === "ArrowLeft" ? -1 : 1) + nav.items.length) % nav.items.length];
  nav.onActivate(next);
  const strip = event.currentTarget;
  requestAnimationFrame(() => strip.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus());
}
