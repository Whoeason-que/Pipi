import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { DropdownMenu } from "radix-ui";

import {
  IconCheck,
  IconChevronsDown,
  IconClose,
  IconGrid,
  IconPlus,
  IconSearch,
} from "../icons";
import { EmptyState } from "../components/EmptyState";
import { PanelTabs } from "../components/PanelTabs";
import type { ChatInspectorContext } from "./inspector-context";
import { InspectorStatePane } from "./InspectorStatePane";
import { ChipDetailPane } from "./ToolDetails";
import { formatClock } from "../time";
import { extractSnippet, type SearchHit } from "./find";
import {
  INSPECTOR_TABS,
  InspectorTabIcon,
  getInspectorTabDescription,
  getInspectorTabLabel,
  type InspectorTab,
  type InspectorView,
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
  /** 标签形态：text = 文字标签（嵌入式工作台），icon = ZCode 式多标签条（会话右栏）。 */
  tabStyle?: "text" | "icon";
  /** 会话右栏打开中的标签（含 newtab 启动页）；嵌入工作台忽略。 */
  openViews?: InspectorView[];
  activeView?: InspectorView;
  onOpenView?: (view: InspectorView, closeLauncher?: boolean) => void;
  onCloseView?: (view: InspectorView) => void;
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
  openViews,
  activeView,
  onOpenView,
  onCloseView,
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
  const tabScrollRef = useRef<HTMLDivElement>(null);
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
  // 临时测试会话没有真实 notebook（id 属于进程内的测试账本），不占一个空 tab；
  // git 历史属于正式会话的运行视图，也不放进调试工作台。
  const tabs = INSPECTOR_TABS.filter((item) =>
    !(embedded && (item.id === "notebook" || item.id === "history" || item.id === "browser" || item.id === "terminal")) &&
    !(item.id === "browser" && !isTauriRuntime()),
  );
  const allowedViews = new Set<InspectorView>(tabs.map((item) => item.id));
  allowedViews.add("newtab");
  // 存储里可能有当前运行时不存在的面板（例如 Web 宿主里的浏览器）：过滤掉，
  // 活动标签不可用时退回启动页，而不是渲染一块空内容。
  const knownViews = (openViews ?? []).filter((view) => allowedViews.has(view));
  const views: InspectorView[] =
    knownViews.length > 0 ? knownViews : ["newtab"];
  const requestedView: InspectorView =
    tabStyle === "icon" ? activeView ?? "newtab" : tab;
  const shownView: InspectorView =
    tabStyle === "icon" && !views.includes(requestedView) ? "newtab" : requestedView;
  const showLauncher = tabStyle === "icon" && shownView === "newtab" && !embedded;
  const activePanel = (id: InspectorTab) =>
    tabStyle === "icon" ? shownView === id : tab === id;
  const panelClass = (id: InspectorTab, extra?: string) =>
    `ipanel${extra ? ` ${extra}` : ""}${activePanel(id) ? " active" : ""}`;
  const setTab = (next: InspectorTab) => {
    setInternalTab(next);
    if (tabStyle === "icon" && onOpenView) onOpenView(next, true);
    else onTabChange?.(next);
  };
  const openView = (view: InspectorView, closeLauncher = false) => {
    if (view === "newtab") onOpenView?.("newtab");
    else if (onOpenView) onOpenView(view, closeLauncher);
    else setTab(view);
  };
  const closeView = (view: InspectorView) => {
    // 只剩启动页时，标签上的 × 等同于关闭右栏；其余情况只关这个标签。
    if (view === "newtab" && views.length === 1) onClose?.();
    else onCloseView?.(view);
  };
  // 命中列表在隐藏面板里也常驻挂载；虚拟化并只在 search 页计算，流式期间
  // 不再为每条命中重跑 extractSnippet。
  const searchVisible = activePanel("search") && !hidden;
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
    if (searchVisible) {
      const timer = setTimeout(() => {
        searchInput.current?.focus();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [searchVisible, searchInput]);

  // 标签条溢出时把当前标签滚进可视区，避免新开的面板跑到滚动窗口外。
  useEffect(() => {
    const container = tabScrollRef.current;
    const active = container?.querySelector<HTMLElement>(
      ".inspector-tab-chip.active",
    );
    if (!container || !active) return;
    const containerRect = container.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    // 用视口坐标换算成滚动内容坐标；offsetLeft 会落到更外层定位祖先上。
    const left = activeRect.left - containerRect.left + container.scrollLeft;
    const right = left + activeRect.width;
    if (left < container.scrollLeft) container.scrollLeft = left;
    else if (right > container.scrollLeft + container.clientWidth) {
      container.scrollLeft = right - container.clientWidth;
    }
  }, [shownView, views.length]);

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
        <header className="column-header right-rail-head inspector-rail-head">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className="icon-btn"
                aria-label={t("inspector.viewOverview")}
                title={t("inspector.viewOverview")}
              >
                <IconChevronsDown />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                className="action-menu inspector-view-menu"
                aria-label={t("inspector.viewsLabel")}
                align="start"
                sideOffset={6}
                collisionPadding={8}
              >
                <DropdownMenu.Label className="group-label inspector-view-menu-label">
                  {t("inspector.viewsLabel")}
                </DropdownMenu.Label>
                {tabs.map((item) => {
                  const label = getInspectorTabLabel(item.id, t);
                  const active = activePanel(item.id);
                  return (
                    <DropdownMenu.Item
                      key={item.id}
                      className="action-menu-item inspector-view-menu-item"
                      data-active={active || undefined}
                      onSelect={() => openView(item.id)}
                    >
                      <InspectorTabIcon
                        tab={item.id}
                        className="inspector-view-menu-icon"
                      />
                      <span className="inspector-view-menu-title">{label}</span>
                      {item.id === "detail" && chipDetail && (
                        <span className="inspector-view-menu-dot" />
                      )}
                      {item.id === "notebook" && notebook.content && (
                        <span className="inspector-view-menu-dot" />
                      )}
                      {active && (
                        <span className="inspector-view-menu-check">
                          <IconCheck />
                        </span>
                      )}
                    </DropdownMenu.Item>
                  );
                })}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <div className="inspector-tab-strip">
            {/* 标签条与 ipanel-* 面板是 tablist/tab/tabpanel 关系（与 text 模式的
                PanelTabs 对齐）：方向键与 Home/End 在标签间移动并激活（自动激活模式，对齐
                WorkspaceView 的编辑器标签条），启动页 newtab 的面板是 launcher。 */}
            <div
              className="inspector-tab-scroll"
              ref={tabScrollRef}
              role="tablist"
              aria-label={t("inspector.viewsLabel")}
              onKeyDown={(event) => {
                if (
                  event.key !== "ArrowLeft" &&
                  event.key !== "ArrowRight" &&
                  event.key !== "Home" &&
                  event.key !== "End"
                ) return;
                const index = views.indexOf(shownView);
                if (index < 0 || views.length < 2) return;
                event.preventDefault();
                const next = event.key === "Home"
                  ? views[0]
                  : event.key === "End"
                    ? views[views.length - 1]
                    : views[(index + (event.key === "ArrowLeft" ? -1 : 1) + views.length) % views.length];
                openView(next);
                const strip = event.currentTarget;
                requestAnimationFrame(() => strip.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus());
              }}
            >
              {views.map((view) => {
                const isActive = view === shownView;
                const label =
                  view === "newtab"
                    ? t("inspector.newTab")
                    : getInspectorTabLabel(view, t);
                const closeLabel =
                  view === "newtab" && views.length === 1
                    ? t("inspector.close")
                    : t("inspector.closeView");
                return (
                  <div
                    key={view}
                    className={`inspector-tab-chip${isActive ? " active" : ""}`}
                  >
                    <button
                      type="button"
                      role="tab"
                      id={`itab-${view}`}
                      aria-selected={isActive}
                      aria-controls={`ipanel-${view}`}
                      tabIndex={isActive ? 0 : -1}
                      className="inspector-tab-activate"
                      title={label}
                      onClick={() => openView(view)}
                    >
                      {view === "newtab" ? (
                        <IconGrid />
                      ) : (
                        <InspectorTabIcon tab={view} />
                      )}
                      <span className="inspector-tab-chip-title">{label}</span>
                    </button>
                    <button
                      type="button"
                      className="inspector-tab-close"
                      aria-label={closeLabel}
                      title={closeLabel}
                      onClick={() => closeView(view)}
                    >
                      <IconClose />
                    </button>
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              className="icon-btn inspector-new-tab"
              aria-label={t("inspector.newTab")}
              title={t("inspector.newTab")}
              onClick={() => openView("newtab")}
            >
              <IconPlus />
            </button>
          </div>
          {onClose && (
            <button
              type="button"
              className="icon-btn"
              title={t("inspector.close")}
              aria-label={t("inspector.close")}
              onClick={onClose}
            >
              <IconClose />
            </button>
          )}
        </header>
      ) : (
        <PanelTabs
          items={tabs.map((item) => ({
            id: item.id,
            label: getInspectorTabLabel(item.id, t),
          }))}
          value={tab}
          onChange={(next) => setTab(next as InspectorTab)}
          ariaLabel={t("inspector.viewsLabel")}
          itemClassName="itab"
          itemProps={(id) => ({
            id: `itab-${id}`,
            "aria-controls": `ipanel-${id}`,
          })}
        />
      )}

      <div className={`ipanels${showLauncher ? " launcher-open" : ""}`}>
        {tabStyle === "icon" && (
          <div
            className={`inspector-launcher${showLauncher ? " active" : ""}`}
            id="ipanel-newtab"
            role="tabpanel"
            aria-labelledby="itab-newtab"
          >
            <div className="inspector-launcher-inner">
              <h2 className="inspector-launcher-title">{t("inspector.newTab")}</h2>
              <div className="inspector-launcher-grid">
                {tabs.map((item) => {
                  const label = getInspectorTabLabel(item.id, t);
                  const description = getInspectorTabDescription(item.id, t);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="inspector-launcher-item"
                      title={description}
                      onClick={() => openView(item.id, true)}
                    >
                      <span className="inspector-launcher-icon">
                        <InspectorTabIcon tab={item.id} />
                      </span>
                      <span className="inspector-launcher-copy">
                        <span className="inspector-launcher-label">{label}</span>
                        <span className="inspector-launcher-desc">{description}</span>
                      </span>
                      <span className="inspector-launcher-open" aria-hidden="true">
                        {t("inspector.open")}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
        <div className={panelClass("browser", "browser-ipanel")}
          id="ipanel-browser" role="tabpanel" aria-labelledby="itab-browser">
          {!embedded && isTauriRuntime() && <BrowserPanel active={activePanel("browser") && !hidden} agentName={agent.name} sessionId={sessionId} ensureSession={ensureSession} onInsertContext={onInsertComposerText} />}
        </div>
        <div
          className={panelClass("terminal", "terminal-ipanel")}
          id="ipanel-terminal"
          role="tabpanel"
          aria-labelledby="itab-terminal"
        >
          {!embedded && (
            <TerminalPanel
              agentName={agent.name}
              active={activePanel("terminal") && !hidden}
              variant="rail"
            />
          )}
        </div>
        <div
          className={panelClass("notebook")}
          id="ipanel-notebook"
          role="tabpanel"
          aria-labelledby="itab-notebook"
        >
          <NotebookPanel notebook={notebook} agent={agent} />
        </div>
        <div
          className={panelClass("detail")}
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
            <EmptyState
              icon={<InspectorTabIcon tab="detail" />}
              title={t("inspector.detailTitle")}
              hint={t("inspector.noDetail")}
            />
          )}
        </div>
        <div
          className={panelClass("state")}
          id="ipanel-state"
          role="tabpanel"
          aria-labelledby="itab-state"
        >
          <InspectorStatePane
            visible={activePanel("state") && !hidden}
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
          className={panelClass("history")}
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
            active={activePanel("history")}
          />
        </div>

        <div
          className={panelClass("subagent")}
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
            active={activePanel("subagent")}
          />
        </div>

        <div
          className={panelClass("explorer", "workspace-ipanel")}
          id="ipanel-explorer"
          role="tabpanel"
          aria-labelledby="itab-explorer"
        >
          <RailWorkspacePanel key={JSON.stringify([agent.name, agent.workspace])} agent={agent} mode="files" active={activePanel("explorer") && !hidden} running={running} onOpenFile={onOpenFile} />
        </div>

        <div
          className={panelClass("git", "workspace-ipanel")}
          id="ipanel-git"
          role="tabpanel"
          aria-labelledby="itab-git"
        >
          <RailWorkspacePanel key={JSON.stringify([agent.name, agent.workspace])} agent={agent} mode="git" active={activePanel("git") && !hidden} running={running} onOpenFile={onOpenFile} />
        </div>

        <div
          className={panelClass("search")}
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
              <EmptyState
                compact
                icon={<IconSearch />}
                title={t("inspector.searchEmpty")}
                action={
                  <span className="caption search-empty-kbd">
                    <kbd>Enter</kbd> / <kbd>↓</kbd> {t("inspector.searchNextHint")}
                  </span>
                }
              />
            ) : searchHits.length === 0 ? (
              <EmptyState compact title={t("inspector.noSearchResults")} />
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
