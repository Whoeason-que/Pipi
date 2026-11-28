import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Tabs } from "radix-ui";

import { IconClose, IconSearch } from "../icons";
import { RightRailEmpty } from "../components/RightRailEmpty";
import { RightRailHead } from "../app/right-rail";
import type { ChatInspectorContext } from "./inspector-context";
import { InspectorStatePane } from "./InspectorStatePane";
import { ChipDetailPane } from "./ToolDetails";
import { formatClock } from "./session-age";
import { extractSnippet, type SearchHit } from "./find";
import {
  INSPECTOR_TABS,
  InspectorTabIcon,
  getInspectorTabLabel,
  type InspectorTab,
} from "./inspector-tabs";
import { RailWorkspacePanel } from "../files/RailWorkspacePanel";
import { NotebookPanel } from "./NotebookPanel";
import SessionHistoryPanel from "./SessionHistoryPanel";
import SubagentPanel from "./SubagentPanel";
import { useNotebook } from "./notebook";
import { useI18n } from "../i18n";
import BrowserPanel from "./BrowserPanel";
import { TerminalPanel } from "../terminal/TerminalPanel";
import { isTauriRuntime } from "../platform";
// ============ 右侧检查器 ============

export interface InspectorProps {
  hidden?: boolean;
  rootRef?: RefObject<HTMLElement | null>;
  /** 会话投影快照（见 `inspector-context`）：正式会话与设置工作台的测试页共用。 */
  context: ChatInspectorContext;
  /** 手动摘要压缩当前会话（「状态」tab 的 Summarize 按钮）。 */
  onCompact: () => void;
  /** Agent 主导的编辑式压缩；嵌入式工作台不传。 */
  onAgentCompact?: () => void;
  onOpenFile?: (path: string) => void;
  /** Append browser element context to the chat composer. */
  onInsertComposerText?: (text: string) => void;
  embedded?: boolean;
  allowCompact?: boolean;
  temporary?: boolean;
  activeTab?: InspectorTab;
  onTabChange?: (tab: InspectorTab) => void;
  /** 标签形态：text = 文字标签（嵌入式工作台），icon = 图标标签 + 关闭（会话右栏）。 */
  tabStyle?: "text" | "icon";
  onClose?: () => void;
  ensureSession?: () => Promise<string>;
  searchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
  searchHits?: SearchHit[];
  pinnedFindKey?: string | null;
  previewFindKey?: string | null;
  onPreviewFind?: (key: string | null) => void;
  onPinFind?: (key: string) => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
}

export default function Inspector({
  context,
  onCompact,
  onAgentCompact,
  onOpenFile,
  onInsertComposerText,
  embedded = false,
  allowCompact = true,
  temporary = false,
  hidden = false,
  rootRef,
  activeTab: activeTabProp,
  onTabChange,
  tabStyle = "text",
  onClose,
  ensureSession,
  searchQuery = "",
  onSearchQueryChange,
  searchHits = [],
  pinnedFindKey = null,
  previewFindKey = null,
  onPreviewFind,
  onPinFind,
  searchInputRef,
}: InspectorProps) {
  const { t } = useI18n();
  const localSearchInputRef = useRef<HTMLInputElement>(null);
  const searchInput = searchInputRef ?? localSearchInputRef;
  const searchList = useRef<HTMLDivElement>(null);
  const {
    agent,
    sessionId,
    entries,
    stats,
    running,
    sessionModel,
    isCustomModel,
    blockedCount,
    chipDetail,
    chipDetailMode,
    onUnpinChip,
    runtime,
  } = context;
  const [internalTab, setInternalTab] = useState<InspectorTab>("state");
  const requestedTab = activeTabProp ?? internalTab;
  const tab = (requestedTab === "browser" && (embedded || !isTauriRuntime()))
    || (requestedTab === "terminal" && embedded)
    ? "state"
    : requestedTab;
  const setTab = (next: InspectorTab) => {
    setInternalTab(next);
    onTabChange?.(next);
  };
  // 临时测试会话没有真实 notebook（id 属于进程内的测试账本），不占一个空 tab；
  // git 历史属于正式会话的运行视图，也不放进调试工作台。
  const tabs = INSPECTOR_TABS.filter((item) =>
    !(embedded && (item.id === "notebook" || item.id === "history" || item.id === "browser" || item.id === "terminal")) &&
    !(item.id === "browser" && !isTauriRuntime()),
  );
  // 命中列表在隐藏面板里也常驻挂载；虚拟化并只在 search 页计算，流式期间
  // 不再为每条命中重跑 extractSnippet。
  const searchVisible = tab === "search" && !hidden;
  const searchVirtualizer = useVirtualizer({
    count: searchVisible ? searchHits.length : 0,
    getScrollElement: () => searchList.current,
    estimateSize: () => 92,
    getItemKey: (index) => searchHits[index]?.key ?? index,
    overscan: 6,
    gap: 8,
  });
  const notebook = useNotebook(agent.name, embedded ? null : sessionId, entries);
  // 正在压缩：压缩条目在收尾前是 transient（见 chat-runtime 的 compaction_start）
  const compacting = entries.some(
    (entry) => entry.kind === "compaction" && entry.transient,
  );
  const canCompact =
    allowCompact && Boolean(sessionId) && !running && !compacting;
  // Agent 编辑把完整历史塞进一次请求；超过 100k 的会话改用摘要更划算，
  // 后端也会再挡一次（这里只是提前禁用并给提示）。
  const agentCompactTooLarge = (stats?.contextUsed ?? 0) > 100_000;
  const canAgentCompact = canCompact && !agentCompactTooLarge;
  // 选中标签时自动切到「调用详情」，取消选中后回到之前的 tab
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const previousTabRef = useRef<InspectorTab>("state");
  const detailKey = chipDetail ? chipDetail.id : null;
  useEffect(() => {
    if (detailKey) {
      if (tabRef.current !== "detail") {
        previousTabRef.current = tabRef.current;
        setTab("detail");
      }
    } else if (tabRef.current === "detail") {
      setTab(previousTabRef.current);
    }
  }, [detailKey]);

  useEffect(() => {
    if (tab === "search" && !hidden) {
      const timer = setTimeout(() => {
        searchInput.current?.focus();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [tab, hidden, searchInput]);

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (!searchHits || searchHits.length === 0) return;
    if (event.key === "Enter" || event.key === "ArrowDown") {
      event.preventDefault();
      const currentIndex = pinnedFindKey
        ? searchHits.findIndex((h) => h.key === pinnedFindKey)
        : -1;
      const nextIndex = (currentIndex + 1) % searchHits.length;
      onPinFind?.(searchHits[nextIndex].key);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const currentIndex = pinnedFindKey
        ? searchHits.findIndex((h) => h.key === pinnedFindKey)
        : -1;
      const prevIndex =
        (currentIndex - 1 + searchHits.length) % searchHits.length;
      onPinFind?.(searchHits[prevIndex].key);
    }
  };


  const Wrapper: "aside" | "div" = embedded ? "div" : "aside";
  return (
    <Wrapper
      ref={(element) => {
        if (rootRef) rootRef.current = element;
      }}
      inert={hidden}
      aria-hidden={hidden || undefined}
      className={embedded ? "embedded-inspector" : "inspector"}
      id={embedded ? undefined : "session-inspector"}
      aria-label={t(embedded ? "inspector.temporaryAria" : "inspector.ariaLabel")}
    >
      {tabStyle === "icon" ? (
        <RightRailHead onClose={onClose} closeLabel={t("inspector.close")}>
          <Tabs.Root className="tablist-host" value={tab} onValueChange={(next) => setTab(next as InspectorTab)}>
          <Tabs.List
            className="inspector-tabs right-rail-head-tabs"
            aria-label={t("inspector.viewsLabel")}
          >
            {tabs.map((item) => {
              const label = getInspectorTabLabel(item.id, t);
              return (
                <Tabs.Trigger
                  key={item.id}
                  value={item.id}
                  id={`itab-${item.id}`}
                  aria-controls={`ipanel-${item.id}`}
                  aria-label={label}
                  title={label}
                  className={`panel-tab inspector-tab${tab === item.id ? " active" : ""}`}
                >
                  <InspectorTabIcon
                    tab={item.id}
                    className="inspector-tab-icon"
                  />
                  <span className="inspector-tab-label">{label}</span>
                  {item.id === "detail" && chipDetail && tab !== "detail" && (
                    <span className="tab-dot" />
                  )}
                  {item.id === "notebook" &&
                    notebook.content &&
                    tab !== "notebook" && <span className="tab-dot" />}
                </Tabs.Trigger>
              );
            })}
          </Tabs.List>
          </Tabs.Root>
        </RightRailHead>
      ) : (
        <Tabs.Root className="tablist-host" value={tab} onValueChange={(next) => setTab(next as InspectorTab)}>
          <Tabs.List
            className="right-rail-tabs"
            aria-label={t("inspector.viewsLabel")}
          >
            {tabs.map((item) => (
              <Tabs.Trigger
                key={item.id}
                value={item.id}
                id={`itab-${item.id}`}
                aria-controls={`ipanel-${item.id}`}
                className={`panel-tab itab${tab === item.id ? " active" : ""}`}
              >
                {getInspectorTabLabel(item.id, t)}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        </Tabs.Root>
      )}

      <div className="ipanels">
        <div className={`ipanel browser-ipanel${tab === "browser" ? " active" : ""}`}
          id="ipanel-browser" role="tabpanel" aria-labelledby="itab-browser">
          {!embedded && isTauriRuntime() && <BrowserPanel active={tab === "browser" && !hidden} agentName={agent.name} sessionId={sessionId} ensureSession={ensureSession} onInsertContext={onInsertComposerText} />}
        </div>
        <div
          className={`ipanel terminal-ipanel${tab === "terminal" ? " active" : ""}`}
          id="ipanel-terminal"
          role="tabpanel"
          aria-labelledby="itab-terminal"
        >
          {!embedded && (
            <TerminalPanel
              agentName={agent.name}
              active={tab === "terminal" && !hidden}
              variant="rail"
            />
          )}
        </div>
        <div
          className={`ipanel${tab === "notebook" ? " active" : ""}`}
          id="ipanel-notebook"
          role="tabpanel"
          aria-labelledby="itab-notebook"
        >
          <NotebookPanel notebook={notebook} agent={agent} />
        </div>
        <div
          className={`ipanel${tab === "detail" ? " active" : ""}`}
          id="ipanel-detail"
          role="tabpanel"
          aria-labelledby="itab-detail"
        >
          {chipDetail ? (
            <ChipDetailPane
              chip={chipDetail}
              entries={entries}
              mode={chipDetailMode}
              canUnpin={chipDetailMode === "pinned"}
              onUnpin={onUnpinChip}
            />
          ) : (
            <RightRailEmpty
              icon={<InspectorTabIcon tab="detail" />}
              title={t("inspector.detailTitle")}
              description={t("inspector.noDetail")}
            />
          )}
        </div>
        <div
          className={`ipanel${tab === "state" ? " active" : ""}`}
          id="ipanel-state"
          role="tabpanel"
          aria-labelledby="itab-state"
        >
          <InspectorStatePane
            visible={tab === "state" && !hidden}
            entries={entries}
            stats={stats}
            agent={agent}
            sessionModel={sessionModel}
            isCustomModel={isCustomModel}
            sessionId={sessionId}
            temporary={temporary}
            blockedCount={blockedCount}
            allowCompact={allowCompact}
            canCompact={canCompact}
            canAgentCompact={canAgentCompact}
            agentCompactTooLarge={agentCompactTooLarge}
            compacting={compacting}
            onCompact={onCompact}
            onAgentCompact={onAgentCompact}
          />
        </div>

        <div
          className={`ipanel${tab === "history" ? " active" : ""}`}
          id="ipanel-history"
          role="tabpanel"
          aria-labelledby="itab-history"
        >
          <SessionHistoryPanel
            key={JSON.stringify([agent.name, sessionId])}
            agent={agent}
            sessionList={context.sessionList}
            sessionId={sessionId}
            onOpenSession={context.onOpenSession}
            running={running}
            active={tab === "history"}
          />
        </div>

        <div
          className={`ipanel${tab === "subagent" ? " active" : ""}`}
          id="ipanel-subagent"
          role="tabpanel"
          aria-labelledby="itab-subagent"
        >
          {/* 本会话的 child runs：一次性子运行不属于会话分叉树。 */}
          <SubagentPanel
            agent={agent}
            sessionId={sessionId}
            entries={entries}
            parentRunning={running}
            runtime={runtime}
            active={tab === "subagent"}
          />
        </div>

        <div
          className={`ipanel workspace-ipanel${tab === "explorer" ? " active" : ""}`}
          id="ipanel-explorer"
          role="tabpanel"
          aria-labelledby="itab-explorer"
        >
          <RailWorkspacePanel key={JSON.stringify([agent.name, agent.workspace])} agent={agent} mode="files" active={tab === "explorer" && !hidden} running={running} onOpenFile={onOpenFile} />
        </div>

        <div
          className={`ipanel workspace-ipanel${tab === "git" ? " active" : ""}`}
          id="ipanel-git"
          role="tabpanel"
          aria-labelledby="itab-git"
        >
          <RailWorkspacePanel key={JSON.stringify([agent.name, agent.workspace])} agent={agent} mode="git" active={tab === "git" && !hidden} running={running} onOpenFile={onOpenFile} />
        </div>

        <div
          className={`ipanel${tab === "search" ? " active" : ""}`}
          id="ipanel-search"
          role="tabpanel"
          aria-labelledby="itab-search"
        >
          <div className="inspector-search-head">
            <div className="search-input-wrap">
              <IconSearch />
              <input
                ref={searchInput}
                type="text"
                value={searchQuery}
                onChange={(e) => onSearchQueryChange?.(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder={t("inspector.searchPlaceholder")}
                aria-label={t("inspector.searchPlaceholder")}
                autoComplete="off"
                spellCheck={false}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="search-clear-btn"
                  onClick={() => onSearchQueryChange?.("")}
                  aria-label={t("inspector.clearSearch")}
                  title={t("inspector.clearSearch")}
                >
                  <IconClose />
                </button>
              )}
            </div>
            <div className="caption search-stats-bar">
              <span className="search-stats-count">
                {searchQuery.trim()
                  ? t("inspector.searchResults", { count: searchHits.length })
                  : t("inspector.searchHint")}
              </span>
              {searchHits.length > 0 && (
                <span className="search-stats-hint">{t("inspector.searchResultHint")}</span>
              )}
            </div>
          </div>
          <div
            ref={searchList}
            className="inspector-search-list"
            onMouseLeave={() => onPreviewFind?.(null)}
          >
            {!searchQuery.trim() ? (
              <div className="empty-state compact">
                <span className="icon-tile">
                  <IconSearch />
                </span>
                <p>{t("inspector.searchEmpty")}</p>
                <span className="caption search-empty-kbd">
                  <kbd>Enter</kbd> / <kbd>↓</kbd> {t("inspector.searchNextHint")}
                </span>
              </div>
            ) : searchHits.length === 0 ? (
              <div className="empty-state compact">
                <p>
                  {t("inspector.noSearchResults")}
                </p>
              </div>
            ) : (
              <div className="search-hit-virtual" style={{ height: searchVirtualizer.getTotalSize() }}>
                {searchVirtualizer.getVirtualItems().map((item) => {
                  const hit = searchHits[item.index];
                  if (!hit) return null;
                  const isPinned = pinnedFindKey === hit.key;
                  const isPreview = previewFindKey === hit.key;
                  const snippet = extractSnippet(hit.text, searchQuery);
                  return (
                    <div
                      key={item.key}
                      ref={searchVirtualizer.measureElement}
                      data-index={item.index}
                      className="search-hit-slot"
                      style={{ transform: `translateY(${item.start}px)` }}
                    >
                      <button
                        type="button"
                        className={`search-hit-card${isPinned ? " pinned" : ""}${isPreview ? " preview" : ""}`}
                        onPointerEnter={() => onPreviewFind?.(hit.key)}
                        onClick={() => onPinFind?.(hit.key)}
                        aria-selected={isPinned}
                      >
                        <div className="search-hit-top">
                          <span className={`badge pill ${hit.role === "user" ? "accent" : "neutral"}`}>
                            {hit.role === "user" ? t("inspector.userRole") : t("inspector.assistantRole")}
                          </span>
                          {hit.timestamp ? (
                            <span className="caption search-hit-time">
                              {formatClock(hit.timestamp)}
                            </span>
                          ) : null}
                          <span className="spacer" />
                          {isPinned && (
                            <span className="badge pill search-hit-status pinned">{t("inspector.pinned")}</span>
                          )}
                          {!isPinned && isPreview && (
                            <span className="badge pill accent">
                              {t("inspector.previewing")}
                            </span>
                          )}
                        </div>
                        <div className="search-hit-text">
                          {snippet.prefix}
                          {snippet.match ? <mark>{snippet.match}</mark> : null}
                          {snippet.suffix}
                        </div>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </Wrapper>
  );
}
