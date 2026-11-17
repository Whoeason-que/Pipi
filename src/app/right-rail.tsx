import { useContext, useEffect, useState, type ReactNode } from "react";
import { Tabs } from "radix-ui";
import { overlayOpen } from "../components/overlays";
import { useI18n } from "../i18n";
import { IconClose } from "../icons";
import { LayoutContext } from "./layout-context";
import {
  readRailOpen,
  useNarrowViewport,
  useRailEscape,
  useRailOpen,
} from "./rail-state.ts";
import { useResizableWidth, type ResizableHandleProps } from "../resizable";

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
  return readRailOpen(`pipi:right-rail:${key}:open`, fallback);
}

/**
 * 右栏的通用状态：宽度、开合、窄屏抽屉与本地记忆。
 * 页面只负责“放什么”，不重复实现拖拽、Esc 与断点逻辑。
 */
export function useRightRail(key: string, defaultOpen = false): RightRailController {
  const narrow = useNarrowViewport(RIGHT_RAIL_BREAKPOINT);
  const rail = useRailOpen(narrow, {
    storageKey: `pipi:right-rail:${key}:open`,
    initial: (narrow) => !narrow && readStoredOpen(key, defaultOpen),
  });
  const resize = useResizableWidth({
    storageKey: `right-rail-${key}-width`,
    initial: 320,
    min: 268,
    max: 460,
    edge: "left",
  });
  useRailEscape(narrow && rail.open, rail.close, () => !overlayOpen());
  useEffect(() => {
    if (narrow) rail.close();
  }, [narrow, rail.close]);

  return {
    open: rail.open,
    setOpen: rail.setOpen,
    toggle: rail.toggle,
    close: rail.close,
    narrow,
    width: resize.width,
    handleProps: resize.handleProps,
  };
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

export interface RightRailHeadProps {
  label?: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  onClose?: () => void;
  closeLabel?: string;
  /** 有 children 时占据弹性中间区，用来把标签行直接放进列头。 */
  children?: ReactNode;
}

/**
 * 右栏列头模板：标题模式（图标 + 标题 + 操作）或标签模式（children 传标签行）。
 * 聊天检查器与自动化右栏虽然外壳不同，也用同一个列头，保证三列顶部一致。
 */
export function RightRailHead({
  label,
  subtitle,
  icon,
  actions,
  onClose,
  closeLabel,
  children,
}: RightRailHeadProps) {
  const { t } = useI18n();
  const close = closeLabel ?? t("app.closeRightRail");
  return (
    <header className="column-header right-rail-head">
      {children ? children : (
        <>
          {icon && <span className="icon-tile right-rail-head-icon">{icon}</span>}
          <div className="right-rail-heading">
            <strong>{label}</strong>
            {subtitle && <small>{subtitle}</small>}
          </div>
          {actions && <div className="right-rail-actions">{actions}</div>}
        </>
      )}
      {onClose && (
        <button type="button" className="icon-btn" title={close} aria-label={close} onClick={onClose}>
          <IconClose />
        </button>
      )}
    </header>
  );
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
      <RightRailHead
        label={label}
        subtitle={subtitle}
        icon={icon}
        actions={actions}
        onClose={controller.close}
      />
      <Tabs.Root className="tablist-host" value={selected?.id ?? ""} onValueChange={changeTab}>
        {tabs.length > 1 && (
          <Tabs.List className="right-rail-tabs" aria-label={t("app.rightRailTabs", { label })}>
            {tabs.map((tab) => (
              <Tabs.Trigger key={tab.id} value={tab.id}
                className={`caption panel-tab right-rail-tab${tab.id === selected?.id ? " active" : ""}`}>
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
