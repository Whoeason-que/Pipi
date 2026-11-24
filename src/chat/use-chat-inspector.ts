import { useEffect, useState } from "react";
import { readRailOpen, useNarrowViewport, useRailOpen } from "../app/rail-state";
import { useResizableWidth } from "../resizable";
import { readStored, writeStored } from "../storage";
import { INSPECTOR_TABS, type InspectorTab } from "./inspector-tabs";

/** 检查器外壳状态：tab 记忆、窄屏抽屉、开合与宽度。 */
export function useChatInspector({
  isTest,
  navigationOpen,
}: {
  isTest: boolean;
  navigationOpen: boolean;
}) {
  const [activeInspectorTab, setActiveInspectorTab] =
    useState<InspectorTab>(() => {
      if (isTest) return "state";
      const stored = readStored("pipi-inspector-tab", "state");
      return INSPECTOR_TABS.some((item) => item.id === stored)
        ? (stored as InspectorTab)
        : "state";
    });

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

  // 切换会话会重挂 ChatView（App 的 chatKey）；tab 必须跨重挂保留，
  // 否则从仓库树里点一个分支，检查器就回到默认页。
  useEffect(() => {
    // 详情页由 pinned chip 驱动，跨会话没有意义，不持久化。
    if (!isTest && activeInspectorTab !== "detail") {
      writeStored("pipi-inspector-tab", activeInspectorTab);
    }
  }, [activeInspectorTab, isTest]);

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
    narrow,
    inspectorRail,
    inspectorOpen,
    setInspectorOpen,
    inspectorResize,
  };
}
