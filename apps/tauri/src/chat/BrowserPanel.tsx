import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Webview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { useI18n } from "../i18n";
import { IconAlertTriangle, IconGlobe } from "../icons";
import { invoke } from "../platform";
import type { BrowserViewState } from "../ipc";
import { EmptyState } from "../components/EmptyState";
import { Notice } from "../components/Notice";
import { overlayOpen } from "../components/overlays";
import BrowserToolbar, { type BrowserNavigationState } from "./browser/BrowserToolbar";
import BrowserRecentVisits from "./browser/BrowserRecentVisits";
import { formatPickedElement } from "./browser/pick";
import {
  DEFAULT_VIEWPORT,
  clampViewportSize,
  viewportLayout,
  type ViewportSize,
  type ViewportZoom,
} from "./browser/viewport";
import {
  isTrackableBrowserUrl,
  readBrowserVisits,
  recordBrowserVisit,
  removeBrowserVisit,
  type BrowserVisit,
} from "./browser/visits";
import { browserSession, removeBrowserSession, setBrowserSession, type BrowserSession } from "./browser-sessions";

const EMPTY_NAVIGATION: BrowserNavigationState = {
  canGoBack: false,
  canGoForward: false,
  loading: false,
  title: "",
  url: "",
};

/** The inspector attaches to a session-owned view; unmount only hides it. */
export default function BrowserPanel({ active, agentName, sessionId, ensureSession, onInsertContext }: {
  active: boolean; agentName: string; sessionId: string | null; ensureSession?: () => Promise<string>;
  onInsertContext?: (text: string) => void;
}) {
  const { t } = useI18n();
  const viewportElement = useRef<HTMLDivElement>(null);
  const addressInput = useRef<HTMLInputElement>(null);
  const activeRef = useRef(active);
  const syncRef = useRef<() => void>(() => {});
  const opening = useRef(false);
  const visited = useRef("");
  const mounted = useRef(true);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  activeRef.current = active;
  const [address, setAddress] = useState(() => sessionId ? browserSession(agentName, sessionId)?.address ?? "" : "");
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [navigation, setNavigation] = useState<BrowserNavigationState>(EMPTY_NAVIGATION);
  const [responsive, setResponsive] = useState(false);
  const responsiveRef = useRef(responsive);
  responsiveRef.current = responsive;
  const [viewport, setViewport] = useState<ViewportSize>({ ...DEFAULT_VIEWPORT });
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const [zoom, setZoom] = useState<ViewportZoom>("fit");
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const [visits, setVisits] = useState<BrowserVisit[]>(() => readBrowserVisits(agentName));
  const [picking, setPicking] = useState(false);
  const pickingRef = useRef(false);
  const pickInterval = useRef<number | null>(null);
  const pickTimeout = useRef<number | null>(null);
  const pickPending = useRef(false);
  const lastAgentViewport = useRef<{ width: number; height: number } | null>(null);

  const clearPickTimers = () => {
    if (pickInterval.current !== null) {
      window.clearInterval(pickInterval.current);
      pickInterval.current = null;
    }
    if (pickTimeout.current !== null) {
      window.clearTimeout(pickTimeout.current);
      pickTimeout.current = null;
    }
  };

  const stopPicking = useCallback((notify: boolean) => {
    clearPickTimers();
    pickPending.current = false;
    pickingRef.current = false;
    setPicking(false);
    if (notify && sessionId) {
      void invoke("browser_view", { agentName, sessionId, action: "pickCancel" }).catch(() => {});
    }
  }, [agentName, sessionId]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    setResponsive(false);
    setViewport({ ...DEFAULT_VIEWPORT });
    setZoom("fit");
    setVisits(readBrowserVisits(agentName));
    visited.current = "";
    lastAgentViewport.current = null;
  }, [agentName]);

  useEffect(() => {
    if (active) setVisits(readBrowserVisits(agentName));
  }, [active, agentName]);

  useEffect(() => {
    if (pickingRef.current) {
      pickingRef.current = false;
      setPicking(false);
    }
    lastAgentViewport.current = null;
  }, [agentName, sessionId]);

  useEffect(() => {
    if (!active && pickingRef.current) stopPicking(true);
  }, [active, stopPicking]);

  useEffect(() => {
    return () => {
      if (pickingRef.current) {
        pickingRef.current = false;
        if (sessionId) {
          void invoke("browser_view", { agentName, sessionId, action: "pickCancel" }).catch(() => {});
        }
      }
      clearPickTimers();
    };
  }, [agentName, sessionId]);

  const rememberVisit = useCallback((url: string, title: string) => {
    if (!isTrackableBrowserUrl(url)) return;
    visited.current = `${url}\n${title}`;
    setVisits(recordBrowserVisit(agentName, url, title));
  }, [agentName]);

  const applyAgentViewport = (state: BrowserViewState) => {
    const viewport = state.viewport;
    if (!viewport || viewport.width < 320 || viewport.height < 320) return;
    const last = lastAgentViewport.current;
    if (last && last.width === viewport.width && last.height === viewport.height) return;
    lastAgentViewport.current = { width: viewport.width, height: viewport.height };
    setResponsive(true);
    setViewport(clampViewportSize(viewport));
    setZoom("fit");
  };

  const applyState = (state: BrowserViewState) => {
    setNavigation({
      canGoBack: state.canGoBack,
      canGoForward: state.canGoForward,
      loading: state.loading,
      title: state.title,
      url: state.url,
    });
    applyAgentViewport(state);
  };

  const pollPick = useCallback(async () => {
    if (!sessionId || !pickingRef.current || pickPending.current) return;
    pickPending.current = true;
    try {
      const state = await invoke("browser_view", { agentName, sessionId, action: "pickPoll" });
      if (!pickingRef.current) return;
      setNavigation({
        canGoBack: state.canGoBack,
        canGoForward: state.canGoForward,
        loading: state.loading,
        title: state.title,
        url: state.url,
      });
      applyAgentViewport(state);
      if (state.picked) {
        clearPickTimers();
        pickingRef.current = false;
        setPicking(false);
        onInsertContext?.(formatPickedElement(state.picked));
      } else if (state.pick === "cancelled") {
        clearPickTimers();
        pickingRef.current = false;
        setPicking(false);
      }
    } catch (reason) {
      if (pickingRef.current) {
        clearPickTimers();
        pickingRef.current = false;
        setPicking(false);
        setError(String(reason));
      }
    } finally {
      pickPending.current = false;
    }
  }, [agentName, sessionId, onInsertContext]);

  const togglePick = async () => {
    if (!sessionId) return;
    if (pickingRef.current) {
      stopPicking(true);
      return;
    }
    setError("");
    try {
      await invoke("browser_view", { agentName, sessionId, action: "pickStart" });
      if (!mounted.current || sessionIdRef.current !== sessionId) {
        void invoke("browser_view", { agentName, sessionId, action: "pickCancel" }).catch(() => {});
        return;
      }
      pickingRef.current = true;
      pickPending.current = false;
      setPicking(true);
      pickInterval.current = window.setInterval(() => void pollPick(), 200);
      pickTimeout.current = window.setTimeout(() => {
        if (pickingRef.current) stopPicking(true);
      }, 60_000);
    } catch (reason) {
      setError(String(reason));
    }
  };

  const navigate = async (input: string) => {
    if (opening.current) return;
    opening.current = true;
    if (pickingRef.current) stopPicking(true);
    try {
      const value = input.trim();
      const scheme = /^[a-z][a-z\d+.-]*:\/\//i.test(value);
      const local = /^(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i.test(value);
      const url = new URL(scheme ? value : `${local ? "http" : "https"}://${value}`);
      if (!value || !["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error(t("inspector.browserInvalid"));
      const id = sessionId ?? await ensureSession?.();
      if (!id || !viewportElement.current) throw new Error("Session identity is not ready yet.");
      setError("");
      try {
        const state = await invoke("browser_view", { agentName, sessionId: id, action: "navigate", url: url.href });
        const view = await Webview.getByLabel(state.label);
        if (!view) throw new Error("Browser view closed during navigation.");
        let record = browserSession(agentName, id);
        if (!record) {
          record = { view, ready: Promise.resolve(), pending: Promise.resolve(), address: state.url, generation: 0, zoom: 1 };
          setBrowserSession(agentName, id, record);
          setRevision(n => n + 1);
        }
        record.address = state.url || url.href;
        setAddress(record.address);
        applyState(state);
        rememberVisit(state.url || url.href, state.title);
        return;
      } catch (reason) {
        if (!String(reason).includes("Host browser creation is currently available on Linux only")) throw reason;
      }
      const previous = browserSession(agentName, id);
      if (previous) throw new Error("Browser controls are currently available on Linux only.");
      const hex = (value: string) => Array.from(new TextEncoder().encode(value), b => b.toString(16).padStart(2, "0")).join("");
      const rect = viewportElement.current.getBoundingClientRect();
      const view = new Webview(getCurrentWindow(), `browser-${hex(agentName)}--${hex(id)}--${crypto.randomUUID()}`, {
        url: url.href, x: rect.left, y: rect.top, width: Math.max(1, rect.width), height: Math.max(1, rect.height), focus: false,
      });
      const ready = new Promise<void>((resolve, reject) => {
        void view.once("tauri://created", () => resolve());
        void view.once<string>("tauri://error", event => reject(new Error(String(event.payload))));
      });
      const record: BrowserSession = { view, ready, address: url.href, generation: 0, pending: Promise.resolve(), zoom: 1 };
      setBrowserSession(agentName, id, record);
      setAddress(url.href);
      setNavigation({ ...EMPTY_NAVIGATION, url: url.href });
      setError("");
      setRevision(n => n + 1);
      rememberVisit(url.href, "");
      try { await ready; }
      catch (reason) { removeBrowserSession(agentName, id, record); setRevision(n => n + 1); throw reason; }
    } catch (reason) { setError(String(reason)); }
    finally { opening.current = false; }
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void navigate(address);
  };

  useEffect(() => {
    const element = viewportElement.current;
    const record = sessionId && browserSession(agentName, sessionId);
    if (!sessionId || !element || !record) return;
    setAddress(record.address);
    let disposed = false, scheduled = 0;
    const generation = ++record.generation;
    let syncQueued = false, needsSync = false;
    let lastLayout: string | null = null;
    const modalOpen = overlayOpen;
    const enqueue = (operation: () => Promise<void>) => {
      record.pending = record.pending.then(async () => { await record.ready; await operation(); })
        .catch(reason => { if (!disposed) setError(String(reason)); });
    };
    const sync = () => {
      needsSync = true;
      cancelAnimationFrame(scheduled);
      scheduled = requestAnimationFrame(() => {
        if (syncQueued) return;
        syncQueued = true;
        enqueue(async () => {
          try {
            while (needsSync && !disposed && generation === record.generation) {
              needsSync = false;
              const panel = element.getBoundingClientRect();
              const visible = activeRef.current && !modalOpen() && panel.width >= 1 && panel.height >= 1;
              const layout = responsiveRef.current
                ? viewportLayout(
                    { left: panel.left, top: panel.top, width: panel.width, height: panel.height },
                    viewportRef.current,
                    zoomRef.current,
                  )
                : {
                    bounds: {
                      x: Math.round(panel.left),
                      y: Math.round(panel.top),
                      width: Math.max(1, Math.round(panel.width)),
                      height: Math.max(1, Math.round(panel.height)),
                    },
                    scale: 1,
                  };
              const key = visible
                ? `${layout.bounds.x},${layout.bounds.y},${layout.bounds.width},${layout.bounds.height}:${layout.scale}`
                : "hidden";
              if (key === lastLayout) continue;
              if (!visible) {
                await record.view.hide();
                lastLayout = key;
                continue;
              }
              try {
                await invoke("browser_view", { agentName, sessionId, action: "layout", bounds: layout.bounds });
              } catch (reason) {
                if (!String(reason).includes("Native browser layout is not required")) throw reason;
                await record.view.setPosition(new LogicalPosition(layout.bounds.x, layout.bounds.y));
                await record.view.setSize(new LogicalSize(layout.bounds.width, layout.bounds.height));
              }
              if (Math.abs(layout.scale - record.zoom) > 0.0001) {
                // 正常模式首次挂载时 record.zoom 就是 1，不会额外调用原生
                // zoom（也避免非 Linux 宿主在普通浏览时弹错误）；从响应式
                // 退出、或面板重挂载时，这里负责把原生 zoom 恢复成目标值。
                try {
                  await invoke("browser_view", { agentName, sessionId, action: "zoom", zoom: layout.scale });
                  record.zoom = layout.scale;
                } catch (reason) {
                  if (!disposed) setError(String(reason));
                }
              }
              if (!disposed && generation === record.generation && activeRef.current && !modalOpen()) {
                await record.view.show();
                lastLayout = key;
              }
            }
          } finally { syncQueued = false; }
        });
      });
    };
    syncRef.current = sync;
    const resize = new ResizeObserver(sync);
    resize.observe(element);
    // A DOM change can move the viewport without resizing it. Keep checking
    // its position, but coalesce checks and avoid repeating unchanged layouts.
    const mutations = new MutationObserver(sync);
    mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-modal", "data-state"] });
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);
    sync();
    return () => {
      disposed = true;
      cancelAnimationFrame(scheduled);
      resize.disconnect(); mutations.disconnect();
      window.removeEventListener("resize", sync); window.removeEventListener("scroll", sync, true);
      syncRef.current = () => {};
      enqueue(async () => { if (generation === record.generation) await record.view.hide(); });
    };
  }, [agentName, sessionId, revision]);

  useEffect(() => { syncRef.current(); }, [active, responsive, viewport, zoom]);
  const hasBrowser = !!sessionId && !!browserSession(agentName, sessionId);
  useEffect(() => {
    if (!sessionId || hasBrowser || !active) return;
    let disposed = false;
    let pending = false;
    const attach = async () => {
      if (pending) return;
      pending = true;
      try {
        const state = await invoke("browser_view", { agentName, sessionId, action: "state" });
        const view = await Webview.getByLabel(state.label);
        if (disposed || !view || browserSession(agentName, sessionId)) return;
        setBrowserSession(agentName, sessionId, { view, ready: Promise.resolve(), pending: Promise.resolve(), address: state.url, generation: 0, zoom: 1 });
        setRevision(n => n + 1);
      } catch { /* A session that has no browser yet is normal. */ }
      finally { pending = false; }
    };
    void attach();
    // The agent may create a background view after the panel has mounted.
    const timer = window.setInterval(() => void attach(), 1000);
    return () => { disposed = true; clearInterval(timer); };
  }, [active, agentName, sessionId, hasBrowser]);
  useEffect(() => {
    if (!sessionId || !hasBrowser || !active) return;
    let disposed = false;
    let pending = false;
    const update = async () => {
      if (pending) return;
      pending = true;
      try {
        const state = await invoke("browser_view", { agentName, sessionId, action: "state" });
        if (disposed) return;
        const record = browserSession(agentName, sessionId);
        if (record && state.url) record.address = state.url;
        if (state.url && document.activeElement !== addressInput.current) setAddress(state.url);
        setNavigation(previous => previous.canGoBack === state.canGoBack && previous.canGoForward === state.canGoForward
          && previous.loading === state.loading && previous.title === state.title && previous.url === state.url
          ? previous
          : { canGoBack: state.canGoBack, canGoForward: state.canGoForward, loading: state.loading, title: state.title, url: state.url });
        applyAgentViewport(state);
        if (!state.loading && isTrackableBrowserUrl(state.url)) {
          const key = `${state.url}\n${state.title}`;
          if (key !== visited.current) rememberVisit(state.url, state.title);
        }
      } catch { /* The view can be closing or the host can lack native controls. */ }
      finally { pending = false; }
    };
    void update();
    const timer = window.setInterval(() => void update(), 1000);
    return () => { disposed = true; clearInterval(timer); };
  }, [active, agentName, sessionId, hasBrowser, revision, rememberVisit]);

  const currentUrl = navigation.url
    || (sessionId ? browserSession(agentName, sessionId)?.address ?? "" : "")
    || address;

  const control = async (action: string) => {
    if (!sessionId) return;
    if (pickingRef.current) stopPicking(true);
    try {
      const state = await invoke("browser_view", { agentName, sessionId, action });
      applyState(state);
      setError("");
      if (action === "reload") rememberVisit(state.url, state.title);
    } catch (reason) { setError(String(reason)); }
  };
  const openExternal = async () => {
    if (!sessionId) return;
    const target = currentUrl.trim();
    if (!isTrackableBrowserUrl(target)) { setError(t("inspector.browserInvalid")); return; }
    try {
      await invoke("browser_view", { agentName, sessionId, action: "openExternal", url: target });
      setError("");
    } catch (reason) { setError(String(reason)); }
  };
  const devTools = () => void control("devtools");
  const openVisit = (url: string) => {
    setAddress(url);
    void navigate(url);
  };
  const removeVisit = (url: string) => setVisits(removeBrowserVisit(agentName, url));
  const close = async () => {
    if (!sessionId) return;
    if (pickingRef.current) stopPicking(false);
    const record = browserSession(agentName, sessionId);
    if (!record) return;
    record.generation++;
    try {
      await record.ready; await record.pending; await record.view.close();
      removeBrowserSession(agentName, sessionId, record);
      setNavigation(EMPTY_NAVIGATION);
      setError("");
      setRevision(n => n + 1);
    } catch (reason) { setError(String(reason)); }
  };
  return <div className={`browser-panel${responsive ? " responsive" : ""}`}>
    <BrowserToolbar
      address={address}
      addressRef={addressInput}
      currentUrl={currentUrl}
      hasBrowser={hasBrowser}
      navigation={navigation}
      responsive={responsive}
      viewport={viewport}
      zoom={zoom}
      showDevTools={import.meta.env.DEV}
      onAddress={setAddress}
      onSubmit={submit}
      onBack={() => void control("back")}
      onForward={() => void control("forward")}
      onReload={() => void control("reload")}
      onClose={() => void close()}
      onToggleResponsive={() => setResponsive(value => !value)}
      onViewportChange={size => setViewport(clampViewportSize(size))}
      onZoomChange={setZoom}
      onOpenExternal={() => void openExternal()}
      onDevTools={devTools}
      picking={picking}
      canPick={!!onInsertContext}
      onTogglePick={() => void togglePick()}
    />
    {picking && <p className="browser-pick-hint" role="status">{t("inspector.browserPickHint")}</p>}
    {error && (
      <Notice
        compact
        tone="danger"
        className="browser-error"
        icon={<IconAlertTriangle size={13} />}
        action={!!address.trim() && (
          <button type="button" className="btn small ghost" onClick={() => void navigate(address)}>
            {t("inspector.browserRetry")}
          </button>
        )}
      >
        {error}
      </Notice>
    )}
    <div className="browser-viewport" ref={viewportElement}>
      {!hasBrowser && (visits.length > 0
        ? <BrowserRecentVisits visits={visits} onOpen={openVisit} onRemove={removeVisit} />
        : (
          <EmptyState
            className="browser-empty"
            icon={<IconGlobe />}
            title={t("inspector.browserEmptyTitle")}
            hint={t("inspector.browserEmpty")}
          />
        ))}
    </div>
  </div>;
}
