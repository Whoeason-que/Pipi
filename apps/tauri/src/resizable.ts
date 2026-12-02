import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { readStored, writeStored } from "./storage.ts";

/**
 * 把右栏宽度注入页面根节点的 CSS 变量。
 * 九个界面共用同一行样板，`as CSSProperties` 断言也收在这里。
 */
export function railWidthStyle(width: number): CSSProperties {
  return { "--right-rail-width": `${width}px` } as CSSProperties;
}

/**
 * 可拖拽调宽的侧栏/检查器宽度。
 *
 * 宽度通过 CSS 自定义属性（`--sidebar-width` / `--inspector-width`）注入，
 * 而不是内联 width —— 窄屏媒体查询里的抽屉宽度才能正常覆盖它。拖拽用
 * pointer capture，键盘左右方向键同样可调（每次 16px），宽度存 localStorage。
 * 拖拽中只改 React state，pointerup / pointercancel / 丢失 capture 时才写一次存储。
 */
export interface ResizableOptions {
  /** localStorage 键：宽度跨会话保留。 */
  storageKey: string;
  /** 初始宽度（px）。 */
  initial: number;
  min: number;
  max: number;
  /** 手柄相对面板的位置："right"（面板在左，向右拖变宽）/ "left"（面板在右，向左拖变宽）。 */
  edge: "left" | "right";
}

export interface ResizableHandleProps {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  role: "separator";
  tabIndex: number;
  "aria-orientation": "vertical";
  "aria-valuenow": number;
  "aria-valuemin": number;
  "aria-valuemax": number;
}

const STORAGE_PREFIX = "pipi:";

/** 拖拽期间给 body 加类：保持 col-resize 指针形态并禁止选中文本。 */
function setResizing(active: boolean): void {
  if (typeof document === "undefined") return;
  document.body.classList.toggle("resizing", active);
}

function readStoredWidth(options: ResizableOptions): number {
  const clamp = (value: number) => Math.min(options.max, Math.max(options.min, value));
  const raw = readStored(STORAGE_PREFIX + options.storageKey, "");
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) ? clamp(parsed) : options.initial;
}

export function useResizableWidth(options: ResizableOptions): {
  width: number;
  handleProps: ResizableHandleProps;
} {
  const [width, setWidth] = useState(() => readStoredWidth(options));
  const widthRef = useRef(width);
  widthRef.current = width;
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

  const clamp = useCallback(
    (value: number) => Math.min(options.max, Math.max(options.min, value)),
    [options.max, options.min],
  );

  /** 只更新内存态：拖拽中的 pointermove 不碰 localStorage。 */
  const apply = useCallback(
    (next: number) => {
      const clamped = clamp(next);
      widthRef.current = clamped;
      setWidth(clamped);
    },
    [clamp],
  );

  /** 持久化当前宽度：拖拽结束（或键盘调整）时调用一次。 */
  const persist = useCallback(() => {
    writeStored(STORAGE_PREFIX + options.storageKey, String(widthRef.current));
  }, [options.storageKey]);

  /** 键盘调整不是连续拖拽，每按一次即可直接落盘。 */
  const commit = useCallback(
    (next: number) => {
      apply(next);
      persist();
    },
    [apply, persist],
  );

  /** pointerup / pointercancel / 丢失 capture 共用：清理拖拽态并保留最终宽度。 */
  const endDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      setResizing(false);
      persist();
      // 先落盘再释放 capture：pointercancel 之后指针可能已失效，
      // releasePointerCapture 抛错也不该吞掉宽度。
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
    [persist],
  );

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth: widthRef.current,
      };
      setResizing(true);
    },
    [],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const delta = event.clientX - drag.startX;
      // 面板在左：右拖变宽；面板在右：左拖变宽
      const next = options.edge === "right" ? drag.startWidth + delta : drag.startWidth - delta;
      apply(next);
    },
    [apply, options.edge],
  );

  const onPointerUp = endDrag;

  const onPointerCancel = endDrag;

  // capture 被浏览器/其他元素抢走时不会再收到 pointerup：同样收尾，避免 body 卡在 resizing。
  const onLostPointerCapture = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      setResizing(false);
      persist();
    },
    [persist],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const step = event.key === "ArrowRight" ? 16 : -16;
      const delta = options.edge === "right" ? step : -step;
      commit(widthRef.current + delta);
    },
    [commit, options.edge],
  );

  // 拖拽中面板被关掉（元素卸载）时，lostpointercapture 可能落在已脱离文档的
  // 节点上、到不了 React 根监听：兜底收掉 body 类，并保留最后应用的宽度。
  useEffect(() => {
    return () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      setResizing(false);
      persist();
    };
  }, [persist]);

  return {
    width,
    handleProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onLostPointerCapture,
      onKeyDown,
      role: "separator",
      tabIndex: 0,
      "aria-orientation": "vertical",
      "aria-valuenow": Math.round(width),
      "aria-valuemin": options.min,
      "aria-valuemax": options.max,
    },
  };
}
