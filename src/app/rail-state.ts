//! 右栏的共用状态原语：窄屏判断、开合持久化与 Escape。
//!
//! 页面只组合这些原语；`useRightRail` 与 ChatView 检查器各自保留自己的
//! 宽度、tab、搜索与 DOM，不把聊天专属逻辑塞进通用 hook。

import { useCallback, useEffect, useRef, useState } from "react";
import { readStored, writeStored } from "../storage.ts";

/** 默认的布尔存储格式（`"true"` / `"false"`）。 */
export function railOpenBoolean(raw: string): boolean {
  return raw === "true";
}

/** 存储字符串 → 开合值；空串表示没有记录，返回 fallback。 */
export function railOpenFrom(
  raw: string,
  fallback: boolean,
  parse: (raw: string) => boolean = railOpenBoolean,
): boolean {
  return raw === "" ? fallback : parse(raw);
}

/** 读一个右栏开合键。 */
export function readRailOpen(
  storageKey: string,
  fallback: boolean,
  parse: (raw: string) => boolean = railOpenBoolean,
): boolean {
  return railOpenFrom(readStored(storageKey, ""), fallback, parse);
}

/** 写一个右栏开合键。 */
export function writeRailOpen(
  storageKey: string,
  open: boolean,
  serialize: (open: boolean) => string = String,
): void {
  writeStored(storageKey, serialize(open));
}

/** 窄屏判断：唯一的 resize 监听。 */
export function useNarrowViewport(breakpoint: number): boolean {
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.innerWidth <= breakpoint,
  );
  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth <= breakpoint);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [breakpoint]);
  return narrow;
}

export interface RailOpenOptions {
  storageKey: string;
  /** 首次渲染的初始值；拿到当时的 narrow。 */
  initial: (narrow: boolean) => boolean;
  /** 持久化格式；默认 `String(open)`。 */
  serialize?: (open: boolean) => string;
  /** 是否写 storage（test 模式传 false）；默认 true。 */
  persist?: boolean;
  /**
   * 窄屏时是否也写 storage；默认 true（保持 generic rail 的既有行为）。
   * 传 false 时，进入/离开窄屏不会覆盖宽屏下的开合偏好。
   */
  persistWhenNarrow?: boolean;
}

export interface RailOpenController {
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  close: () => void;
}

/** 右栏开合：唯一的初始化/持久化策略。 */
export function useRailOpen(
  narrow: boolean,
  {
    storageKey,
    initial,
    serialize = String,
    persist = true,
    persistWhenNarrow = true,
  }: RailOpenOptions,
): RailOpenController {
  const [open, setOpenState] = useState(() => initial(narrow));
  const openRef = useRef(open);
  openRef.current = open;
  const narrowRef = useRef(narrow);
  narrowRef.current = narrow;
  const serializeRef = useRef(serialize);
  serializeRef.current = serialize;

  const setOpen = useCallback(
    (next: boolean) => {
      setOpenState(next);
      if (persist && (persistWhenNarrow || !narrowRef.current)) {
        writeRailOpen(storageKey, next, serializeRef.current);
      }
    },
    [persist, persistWhenNarrow, storageKey],
  );
  const close = useCallback(() => setOpen(false), [setOpen]);
  const toggle = useCallback(() => setOpen(!openRef.current), [setOpen]);

  return { open, setOpen, toggle, close };
}

/**
 * 右栏的 Escape：唯一的 window keydown 监听。
 * `active` 只在窄屏且打开时为 true；`guard` 负责 overlay、终端等例外。
 */
export function useRailEscape(
  active: boolean,
  close: () => void,
  guard?: (event: KeyboardEvent) => boolean,
): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  const guardRef = useRef(guard);
  guardRef.current = guard;
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (guardRef.current && !guardRef.current(event)) return;
      closeRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active]);
}
