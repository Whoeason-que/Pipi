import { useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Tabs } from "radix-ui";
import { overlayOpen } from "../components/overlays";
import { useDialogFocus } from "../components/use-dialog-focus";
import { useI18n } from "../i18n";
import { IconClose } from "../icons";
import { LayoutContext } from "./layout-context";
import { PanelTabList } from "../components/PanelTabs";
import { ResizeHandle } from "../components/ResizeHandle";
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

/**
 * 抽屉内 Escape 的守卫（`useDialogFocus` 的 `escapeGuard`）：返回 false 表示
 * 这一下不归抽屉。与 `useRailEscape` 的守卫同口径 —— 浮层打开时 Escape 归浮层；
 * 另外 react-select 的菜单开着时这一下只该关菜单：抽屉上的原生 keydown 监听比
 * React 合成事件先跑（合成事件挂在根容器上），来不及读 `event.defaultPrevented`，
 * 只能先看文档里有没有展开的下拉菜单。
 */
function railDrawerEscapeGuard(): boolean {
  if (overlayOpen()) return false;
  if (document.querySelector(".pipi-select__menu")) return false;
  return true;
}

/**
 * 窄屏抽屉打开时把 `<main>` 里抽屉以外的内容置为 inert：沿抽屉的祖先链逐层
 * 把兄弟元素设为 inert，恢复时只撤掉自己加上的（本来就 inert 的元素归别人
 * 所有，跳过不碰）。止步于 `<main>` —— 顶栏与左侧导航不做 inert，与左栏抽屉
 * （`App.tsx` 只 inert `<main>`）同一口径：这两处本来就是压在抽屉遮罩之上的
 * 应用外壳。抽屉自己的遮罩按钮是点外关闭的交互目标，必须排除。
 *
 * 为什么只有 `<main>` 是安全的：`#primary-navigation` 侧栏与论坛驻留容器
 * 的 inert 由 React 按状态渲染，在外面手动改同一属性会互相覆盖；`<main>`
 * 内部（视图内容、错误横幅）没有任何 React 管理的 inert，独占归这里。
 */
function useRailDrawerInert(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
) {
  useEffect(() => {
    if (!active) return;
    const rail = ref.current;
    if (!rail) return;
    const main = rail.closest("main");
    if (!main) return;
    const marked: HTMLElement[] = [];
    let node: HTMLElement = rail;
    while (node !== main) {
      const parent = node.parentElement;
      if (!parent) break;
      for (const sibling of Array.from(parent.children)) {
        if (!(sibling instanceof HTMLElement)) continue;
        if (sibling === node) continue;
        if (sibling.classList.contains("right-rail-backdrop")) continue;
        if (sibling.hasAttribute("inert")) continue;
        sibling.setAttribute("inert", "");
        marked.push(sibling);
      }
      node = parent;
    }
    return () => {
      for (const element of marked) element.removeAttribute("inert");
    };
  }, [ref, active]);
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
  // 窄屏抽屉是模态：焦点进抽屉、Tab 在抽屉内循环、背景（`<main>` 内）inert。
  // 宽屏内联模式绝不上陷阱 —— 用户要能自由进出右栏。两个 hook 的顺序有意：
  // 关闭时 React 按声明顺序跑清理，先撤背景 inert，`useDialogFocus` 再把焦点
  // 还给 opener —— 否则 opener 在页面内容里时焦点会被 inert 挡住、掉到 body。
  const railRef = useRef<HTMLElement>(null);
  const drawerActive = controller.narrow && controller.open;
  useRailDrawerInert(railRef, drawerActive);
  useDialogFocus(railRef, controller.close, drawerActive, railDrawerEscapeGuard);
  return <>
    {controller.open && !controller.narrow && (
      <ResizeHandle
        className="right-rail-resize"
        title={t("app.resizeRightRail")}
        label={t("app.resizeRightRailLabel")}
        {...controller.handleProps}
      />
    )}
    <aside
      ref={railRef}
      id={id}
      inert={!controller.open}
      aria-hidden={!controller.open || undefined}
      className={`right-rail${controller.open ? " open" : " closed"}`}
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
          <PanelTabList
            items={tabs}
            value={selected?.id ?? ""}
            ariaLabel={t("app.rightRailTabs", { label })}
            itemClassName="caption right-rail-tab"
          />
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
