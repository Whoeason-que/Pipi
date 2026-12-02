import { useEffect, useMemo, useRef, useState } from "react";
import type { ChatBlock, Chip } from "../chat-runtime";
import type { InspectorTab } from "./inspector-tabs";

/** 正文标签行的选中/预览状态：固定详情、详情 tab 记忆与悬空引用清理。 */
export function useChatChips({
  blocks,
  activeInspectorTab,
  setActiveInspectorTab,
  onInspectDetail,
  closeNavigation,
  setInspectorOpen,
}: {
  blocks: ChatBlock[];
  activeInspectorTab: InspectorTab;
  setActiveInspectorTab: (tab: InspectorTab) => void;
  onInspectDetail?: () => void;
  closeNavigation: () => void;
  setInspectorOpen: (open: boolean) => void;
}) {
  const [pinnedChip, setPinnedChip] = useState<string | null>(null);
  const [previewChip, setPreviewChip] = useState<string | null>(null);
  // 「调用详情」是临时的：没有 pinned chip 时不能作为恢复目标。
  const previousTabRef = useRef<InspectorTab>(
    activeInspectorTab === "detail" ? "state" : activeInspectorTab,
  );
  const chipById = useMemo(() => {
    const map = new Map<string, Chip>();
    for (const block of blocks) {
      if (block.kind !== "chips") continue;
      for (const chip of block.chips) map.set(chip.id, chip);
    }
    return map;
  }, [blocks]);
  const activeChipId = previewChip ?? pinnedChip;
  const activeChip = activeChipId ? (chipById.get(activeChipId) ?? null) : null;

  // 条目被整体替换（切会话 / 水合）后固定项可能已不存在：清掉悬空引用
  useEffect(() => {
    if (pinnedChip && !chipById.has(pinnedChip)) setPinnedChip(null);
    if (previewChip && !chipById.has(previewChip)) setPreviewChip(null);
  }, [chipById, pinnedChip, previewChip]);

  useEffect(() => {
    if (activeChipId) {
      if (activeInspectorTab !== "detail") {
        previousTabRef.current = activeInspectorTab;
        setActiveInspectorTab("detail");
      }
    } else if (activeInspectorTab === "detail") {
      setActiveInspectorTab(previousTabRef.current);
    }
  }, [activeChipId]);

  const clearPreviewDetail = () => setPreviewChip(null);
  const togglePinnedDetail = (id: string) => {
    setPinnedChip((current) => (current === id ? null : id));
    setPreviewChip(null);
    setActiveInspectorTab("detail");
    onInspectDetail?.();
    closeNavigation();
    setInspectorOpen(true);
  };

  return {
    activeChip,
    activeChipId,
    pinnedChip,
    previewChip,
    clearPreviewDetail,
    setPreviewChip,
    unpinChip: () => setPinnedChip(null),
    togglePinnedDetail,
  };
}
