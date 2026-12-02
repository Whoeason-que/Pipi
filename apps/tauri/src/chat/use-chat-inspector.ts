import { useCallback, useEffect, useState } from "react";
import { readRailOpen, useNarrowViewport, useRailOpen } from "../app/rail-state";
import { useResizableWidth } from "../resizable";
import { readStored, writeStored } from "../storage";
import {
  isInspectorView,
  type InspectorTab,
  type InspectorView,
} from "./inspector-tabs";

/** 右栏标签列表与当前标签；「新标签页」本身也是一个标签。 */
const INSPECTOR_TABS_KEY = "pipi-inspector-tabs";
const INSPECTOR_VIEW_KEY = "pipi-inspector-view";
const INSPECTOR_LAUNCHER = "newtab" as const;

function initialViews(isTest: boolean): {
  views: InspectorView[];
  active: InspectorView;
} {
  if (isTest) return { views: ["state"], active: "state" };
  const stored = readStored(INSPECTOR_TABS_KEY, "");
  const parsed = stored
    ? [...new Set(stored.split(",").filter(isInspectorView))]
    : [];
  if (parsed.length > 0) {
    const storedActive = readStored(INSPECTOR_VIEW_KEY, parsed[0]);
    const active =
      isInspectorView(storedActive) && parsed.includes(storedActive)
        ? storedActive
        : parsed[0];
    return { views: parsed, active };
  }
  // 兼容上一版只存单个落点的格式。
  const legacy = readStored(INSPECTOR_VIEW_KEY, INSPECTOR_LAUNCHER);
  if (isInspectorView(legacy)) return { views: [legacy], active: legacy };
  return { views: [INSPECTOR_LAUNCHER], active: INSPECTOR_LAUNCHER };
}

/** 检查器外壳状态：多标签、启动页、窄屏抽屉、开合与宽度。 */
export function useChatInspector({
  isTest,
  navigationOpen,
}: {
  isTest: boolean;
  navigationOpen: boolean;
}) {
  const [initial] = useState(() => initialViews(isTest));
  const [inspectorViews, setInspectorViews] =
    useState<InspectorView[]>(initial.views);
  const [activeInspectorView, setActiveInspectorView] =
    useState<InspectorView>(initial.active);

  /**
   * 打开（或激活）一个标签。从启动页/总览选面板时进入 `closeLauncher`：
   * 当前标签页被替换成选中的面板，和 ZCode 的 New tab 行为一致。
   */
  const openInspectorView = useCallback(
    (view: InspectorView, closeLauncher = false) => {
      setInspectorViews((current) => {
        if (view === INSPECTOR_LAUNCHER) {
          return current.includes(view) ? current : [...current, view];
        }
        if (!closeLauncher) {
          return current.includes(view) ? current : [...current, view];
        }
        if (current.includes(INSPECTOR_LAUNCHER)) {
          return current.includes(view)
            ? current.filter((item) => item !== INSPECTOR_LAUNCHER)
            : current.map((item) => (item === INSPECTOR_LAUNCHER ? view : item));
        }
        return current.includes(view) ? current : [...current, view];
      });
      setActiveInspectorView(view);
    },
    [],
  );

  /** 关闭一个标签；关掉最后一个面板时留下启动页，活动标签交给相邻标签。 */
  const closeInspectorView = useCallback(
    (view: InspectorView) => {
      setInspectorViews((current) => {
        const rest = current.filter((item) => item !== view);
        return rest.length > 0 ? rest : [INSPECTOR_LAUNCHER];
      });
      setActiveInspectorView((current) => {
        if (current !== view) return current;
        const index = inspectorViews.indexOf(view);
        const rest = inspectorViews.filter((item) => item !== view);
        return rest[index] ?? rest[index - 1] ?? INSPECTOR_LAUNCHER;
      });
    },
    [inspectorViews],
  );

  // 芯片、搜索与历史入口仍按单一 tab 调用：打开对应标签并激活。
  const setActiveInspectorTab = useCallback(
    (tab: InspectorTab) => openInspectorView(tab, true),
    [openInspectorView],
  );
  const activeInspectorTab: InspectorTab =
    activeInspectorView === INSPECTOR_LAUNCHER ? "state" : activeInspectorView;

  const narrow = useNarrowViewport(1100);
  const inspectorRail = useRailOpen(narrow, {
    storageKey: "pipi-inspector-open",
    initial: (narrow) =>
      isTest
        ? !narrow
        : !narrow && readRailOpen("pipi-inspector-open", false, raw => raw === "1"),
    serialize: (open) => (open ? "1" : "0"),
    persist: !isTest,
  });
  const inspectorOpen = inspectorRail.open;
  const setInspectorOpen = inspectorRail.setOpen;

  // 切换会话会重挂 ChatView（App 的 chatKey）；标签与当前落点必须跨重挂保留。
  useEffect(() => {
    if (isTest) return;
    writeStored(INSPECTOR_TABS_KEY, inspectorViews.join(","));
    writeStored(INSPECTOR_VIEW_KEY, activeInspectorView);
  }, [activeInspectorView, inspectorViews, isTest]);

  // 检查器宽度可拖拽调节（窄屏抽屉模式由 styles/components/panels.css 接管）。
  const inspectorResize = useResizableWidth({
    storageKey: isTest ? "agent-settings-width" : "inspector-width",
    initial: isTest ? 400 : 320,
    min: isTest ? 340 : 260,
    max: 620,
    edge: "left",
  });

  // 检查器在窄屏是抽屉：跨过断点时对齐默认值（宽屏展开 / 窄屏收起），
  // 不覆盖用户在同一布局下的手动切换。
  useEffect(() => {
    if (isTest) {
      setInspectorOpen(!narrow);
      return;
    }
    // 宽屏沿用用户上次的选择（初始化已从 storage 读取）；只负责收起窄屏抽屉。
    if (narrow) setInspectorOpen(false);
  }, [narrow, isTest, setInspectorOpen]);

  useEffect(() => {
    if (navigationOpen && narrow) setInspectorOpen(false);
  }, [navigationOpen, narrow]);

  return {
    activeInspectorTab,
    setActiveInspectorTab,
    inspectorViews,
    activeInspectorView,
    openInspectorView,
    closeInspectorView,
    narrow,
    inspectorRail,
    inspectorOpen,
    setInspectorOpen,
    inspectorResize,
  };
}
