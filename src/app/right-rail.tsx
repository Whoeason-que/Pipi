import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Tabs } from "radix-ui";
import { overlayOpen } from "../components/overlays";
import { useI18n } from "../i18n";
import { IconClose } from "../icons";
import { LayoutContext } from "./layout-context";
import { useResizableWidth, type ResizableHandleProps } from "../resizable";
import { readStored, writeStored } from "../storage.ts";

/** 右栏在窄屏改为抽屉；与左侧导航互斥地占用屏幕边缘。 */
export const RIGHT_RAIL_BREAKPOINT = 1180;

export interface RightRailController {
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  close: () => void;
  narrow: boolean;
  width: number;
  handleProps: ResizableHandleProps;
}

function readStoredOpen(key: string, fallback: boolean): boolean {
  const value = readStored(`pipi:right-rail:${key}:open`, "");
  return value === "" ? fallback : value === "true";
}

/**
 * 右栏的通用状态：宽度、开合、窄屏抽屉与本地记忆。
 * 页面只负责“放什么”，不重复实现拖拽、Esc 与断点逻辑。
 */
export function useRightRail(key: string, defaultOpen = false): RightRailController {
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.innerWidth <= RIGHT_RAIL_BREAKPOINT);
  const [open, setOpenState] = useState(() => {
    const currentlyNarrow = typeof window !== "undefined" && window.innerWidth <= RIGHT_RAIL_BREAKPOINT;
    return currentlyNarrow ? false : readStoredOpen(key, defaultOpen);
  });
  const resize = useResizableWidth({
    storageKey: `right-rail-${key}-width`,
    initial: 320,
    min: 268,
    max: 460,
    edge: "left",
  });
  const openRef = useRef(open);
  openRef.current = open;

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    writeStored(`pipi:right-rail:${key}:open`, String(next));
  }, [key]);
  const close = useCallback(() => setOpen(false), [setOpen]);
  const toggle = useCallback(() => setOpen(!openRef.current), [setOpen]);

  useEffect(() => {
    const onResize = () => {
      const next = window.innerWidth <= RIGHT_RAIL_BREAKPOINT;
      setNarrow(next);
      if (next && openRef.current) close();
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!open || !narrow) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !overlayOpen()) close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [narrow, open]);

  return { open, setOpen, toggle, close, narrow, width: resize.width, handleProps: resize.handleProps };
}

/**
 * 把页面的右栏控制器登记到顶栏开关；页面卸载或右栏切换时自动撤销。
 * 右栏内容仍归页面所有，顶栏只取当前视图那一份（key 与 App 的视图对应）。
 */
export function useRegisterRightPanel(
  key: string,
  controller: Pick<RightRailController, "open" | "toggle"> | null,
  label: string,
  badge = false,
) {
  const { registerRightPanel } = useContext(LayoutContext);
  const open = controller?.open ?? false;
  const toggle = controller?.toggle;
  useEffect(() => {
    if (!toggle) {
      registerRightPanel(key, null);
      return;
    }
    registerRightPanel(key, { open, toggle, label, badge });
    return () => registerRightPanel(key, null);
  }, [badge, key, label, open, registerRightPanel, toggle]);
}

export interface RightRailTab {
  id: string;
  label: string;
  icon?: ReactNode;
  badge?: ReactNode;
  content: ReactNode;
}

export interface RightRailProps {
  id?: string;
  label: string;
  subtitle?: ReactNode;
  icon?: ReactNode;
  controller: RightRailController;
  tabs?: RightRailTab[];
  activeTab?: string;
  onTabChange?: (id: string) => void;
  children?: ReactNode;
  className?: string;
  actions?: ReactNode;
}

/** 全局右栏外壳：页面只声明标题、标签与内容。 */
export function RightRail({
  id,
  label,
  subtitle,
  icon,
  controller,
  tabs = [],
  activeTab,
  onTabChange,
  children,
  className = "",
  actions,
}: RightRailProps) {
  const { t } = useI18n();
  const [internalTab, setInternalTab] = useState<string>();
  const selectedId = activeTab ?? internalTab ?? tabs[0]?.id;
  const selected = tabs.find((tab) => tab.id === selectedId) ?? tabs[0];
  const changeTab = (id: string) => {
    setInternalTab(id);
    onTabChange?.(id);
  };
  return <>
    {controller.open && !controller.narrow && (
      <div
        className="resize-handle right-rail-resize"
        title={t("app.resizeRightRail")}
        aria-label={t("app.resizeRightRailLabel")}
        {...controller.handleProps}
      />
    )}
    <aside
      id={id}
      inert={!controller.open}
      aria-hidden={!controller.open || undefined}
      className={`right-rail${controller.open ? " open" : " closed"} ${className}`.trim()}
      aria-label={label}
    >
      <header className="right-rail-head">
        {icon && <span className="icon-tile right-rail-head-icon">{icon}</span>}
        <div className="right-rail-heading">
          <strong>{label}</strong>
          {subtitle && <small>{subtitle}</small>}
        </div>
        <div className="right-rail-actions">{actions}</div>
        <button type="button" className="icon-btn" title={t("app.closeRightRail")} aria-label={t("app.closeRightRail")} onClick={controller.close}>
          <IconClose />
        </button>
      </header>
      <Tabs.Root className="tablist-host" value={selected?.id ?? ""} onValueChange={changeTab}>
        {tabs.length > 1 && (
          <Tabs.List className="right-rail-tabs" aria-label={t("app.rightRailTabs", { label })}>
            {tabs.map((tab) => (
              <Tabs.Trigger key={tab.id} value={tab.id}
                className={`caption right-rail-tab${tab.id === selected?.id ? " active" : ""}`}>
                {tab.icon}{tab.label}{tab.badge !== undefined && <span className="right-rail-badge">{tab.badge}</span>}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        )}
        {tabs.length > 0
          ? tabs.map((tab) => (
              <Tabs.Content key={tab.id} value={tab.id} className="right-rail-body" tabIndex={-1}>
                {tab.content}
              </Tabs.Content>
            ))
          : <div className="right-rail-body">{children}</div>}
      </Tabs.Root>
    </aside>
    {controller.open && controller.narrow && (
      <button type="button" className="right-rail-backdrop" aria-label={t("app.closeRightRail")} onClick={controller.close} />
    )}
  </>;
}
