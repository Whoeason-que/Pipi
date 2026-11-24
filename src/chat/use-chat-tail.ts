import { useEffect, useRef, useState, type RefObject } from "react";
import type { ChatEntry } from "../chat-runtime";

/** 消息列表的贴底跟随：用户主动上翻后停止跟随，新会话重置。 */
export function useChatTail({
  entries,
  sessionId,
  listRef,
}: {
  entries: ChatEntry[];
  sessionId: string | null;
  listRef: RefObject<HTMLDivElement | null>;
}) {
  const [atTail, setAtTail] = useState(true);
  const followTailRef = useRef(true);
  // 首次贴底前忽略顶部 scroll 事件：它可能来自挂载/测量的程序化滚动，
  // 不能把「跟随底部」误判成用户主动阅读历史。
  const pinnedOnceRef = useRef(false);

  useEffect(() => {
    pinnedOnceRef.current = false;
    followTailRef.current = true;
    setAtTail(true);
  }, [sessionId]);

  const handleScroll = () => {
    const list = listRef.current;
    if (!list) return;
    // 空会话（欢迎页/水合前）的 scrollHeight == clientHeight，不能据此把
    // 「首次贴底」标记成已完成；等条目到达后再让 ChatTimeline 贴底。
    if (entries.length === 0) return;
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight <= 48;
    if (!pinnedOnceRef.current && !atBottom) return;
    if (atBottom) pinnedOnceRef.current = true;
    followTailRef.current = atBottom;
    setAtTail(atBottom);
  };

  const scrollToLatest = () => {
    followTailRef.current = true;
    setAtTail(true);
    const list = listRef.current;
    if (list) list.scrollTo({ top: list.scrollHeight, behavior: "auto" });
  };

  const stopFollowing = () => {
    followTailRef.current = false;
    setAtTail(false);
  };

  const startFollowing = () => {
    followTailRef.current = true;
    setAtTail(true);
  };

  return { atTail, followTailRef, handleScroll, scrollToLatest, stopFollowing, startFollowing };
}
