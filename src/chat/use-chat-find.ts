import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ChatBlock } from "../chat-runtime";
import { overlayOpen } from "../components/overlays";
import { findSearchHits } from "./find";
import type { InspectorTab } from "./inspector-tabs";

/** 会话内搜索：命中计算、固定/预览、Ctrl-F 入口与跟随时序。 */
export function useChatFind({
  blocks,
  inspectorOpen,
  activeInspectorTab,
  composingRef,
  stopFollowing,
  onOpenSearch,
}: {
  blocks: ChatBlock[];
  inspectorOpen: boolean;
  activeInspectorTab: InspectorTab;
  composingRef: RefObject<boolean>;
  stopFollowing: () => void;
  onOpenSearch: () => void;
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [pinnedFindKey, setPinnedFindKey] = useState<string | null>(null);
  const [previewFindKey, setPreviewFindKey] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchHits = useMemo(
    () => findSearchHits(blocks, searchQuery),
    [blocks, searchQuery],
  );
  const findHits = useMemo(() => searchHits.map((h) => h.key), [searchHits]);
  const activeFindKey = previewFindKey ?? pinnedFindKey ?? null;

  // 搜索词变更导致原选中项不在新结果中时清掉引用
  useEffect(() => {
    if (pinnedFindKey && !findHits.includes(pinnedFindKey)) {
      setPinnedFindKey(null);
    }
    if (previewFindKey && !findHits.includes(previewFindKey)) {
      setPreviewFindKey(null);
    }
  }, [findHits, pinnedFindKey, previewFindKey]);

  // 搜索命中由 ChatTimeline 按块索引滚动（虚拟列表里目标可能还没挂载）；
  // 这里只负责离开「跟随底部」状态，避免滚动目标与流式贴底互相拉扯。
  useEffect(() => {
    if (!inspectorOpen || activeInspectorTab !== "search" || !activeFindKey)
      return;
    stopFollowing();
  }, [inspectorOpen, activeInspectorTab, activeFindKey]);

  const openSearchRef = useRef(onOpenSearch);
  openSearchRef.current = onOpenSearch;
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (
        event.isComposing ||
        composingRef.current ||
        overlayOpen()
      )
        return;
      // Keys typed into the user terminal belong to the shell (vim, readline,
      // Ctrl-F as forward-char, ...), not to the chat's find shortcut.
      if (
        event.target instanceof Element &&
        event.target.closest(".terminal-panel")
      )
        return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        openSearchRef.current();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [composingRef]);

  return {
    searchQuery,
    setSearchQuery,
    searchHits,
    findHits,
    pinnedFindKey,
    previewFindKey,
    setPinnedFindKey,
    setPreviewFindKey,
    activeFindKey,
    searchInputRef,
  };
}
