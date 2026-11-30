import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen, type Event, type UnlistenFn } from "@tauri-apps/api/event";
import type { CommandArgs, CommandName, CommandResult, EventMap } from "./ipc";

import { CommandTransportError, decodeCommandResponse } from "./transport-error.ts";
import { deleteStored, readStored, writeStored } from "./storage.ts";

type PlatformEvent<T> = Pick<Event<T>, "payload">;
type PlatformListener = (event: PlatformEvent<unknown>) => void;

interface DevPlatform {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen(event: string, listener: PlatformListener): Promise<UnlistenFn>;
}

declare global {
  interface Window {
    __PIPI_DEV_PLATFORM__?: DevPlatform;
  }
}

function devPlatform(): DevPlatform | undefined {
  return typeof window === "undefined" ? undefined : window.__PIPI_DEV_PLATFORM__;
}

type WebEventListener = (event: PlatformEvent<unknown>) => void;

const webListeners = new Map<string, Set<WebEventListener>>();
let webSocket: WebSocket | null = null;
let webReconnectTimer: number | null = null;
let webReconnectAttempt = 0;
const hostReconnectListeners = new Set<() => void>();

export function onHostReconnect(listener: () => void): () => void {
  hostReconnectListeners.add(listener);
  return () => { hostReconnectListeners.delete(listener); };
}

const TOKEN_STORAGE_KEY = "pipi_web_token";


export interface AuthStatus {
  authRequired: boolean;
  authenticated: boolean;
}

type AuthRequiredListener = () => void;
const authRequiredListeners = new Set<AuthRequiredListener>();

export function onAuthRequired(listener: AuthRequiredListener): () => void {
  authRequiredListeners.add(listener);
  return () => {
    authRequiredListeners.delete(listener);
  };
}

export function notifyAuthRequired(): void {
  authRequiredListeners.forEach((fn) => fn());
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined"
    && "__TAURI_INTERNALS__" in (window as Window & { __TAURI_INTERNALS__?: unknown });
}

export function getStoredToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const query = new URLSearchParams(window.location.search);
    const queryToken = query.get("token");
    if (queryToken) {
      writeStored(TOKEN_STORAGE_KEY, queryToken);
      const url = new URL(window.location.href);
      url.searchParams.delete("token");
      window.history.replaceState({}, "", url.toString());
      return queryToken;
    }
  } catch {}
  return readStored(TOKEN_STORAGE_KEY, "") || null;
}

export function setStoredToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) writeStored(TOKEN_STORAGE_KEY, token);
  else deleteStored(TOKEN_STORAGE_KEY);
}

function webApiBase(): string {
  const configured = (typeof import.meta !== "undefined" && import.meta.env?.VITE_PIPI_API_BASE)?.trim();
  return (configured || (typeof window !== "undefined" ? window.location.origin : "")).replace(/\/+$/, "");
}

function webHeaders(): HeadersInit {
  const token = getStoredToken();
  return token
    ? { "Content-Type": "application/json", "X-Pipi-Token": token }
    : { "Content-Type": "application/json" };
}

export async function getAuthStatus(): Promise<AuthStatus> {
  if (isTauriRuntime()) {
    return { authRequired: false, authenticated: true };
  }
  try {
    const response = await fetch(webApiBase() + "/api/auth/status", {
      method: "GET",
      headers: webHeaders(),
      credentials: "include",
    });
    if (response.ok) {
      const data = (await response.json()) as AuthStatus;
      return data;
    }
  } catch {}
  return { authRequired: false, authenticated: true };
}

export async function loginWithToken(token: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetch(webApiBase() + "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ token: token.trim() }),
    });
    const data = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (response.ok && data.ok) {
      setStoredToken(token.trim());
      closeWebSocket();
      ensureWebSocket();
      return { ok: true };
    }
    return { ok: false, error: data.error || "Invalid token. Check it and try again." };
  } catch {
    return { ok: false, error: "Could not reach the server. Check your network." };
  }
}

export async function logout(): Promise<void> {
  setStoredToken(null);
  try {
    await fetch(webApiBase() + "/api/auth/logout", {
      method: "POST",
      credentials: "include",
    });
  } catch {}
  closeWebSocket();
  notifyAuthRequired();
}

async function webInvoke<T>(
  command: string,
  args: Record<string, unknown> | undefined,
): Promise<T> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(webApiBase() + "/api/invoke", {
      method: "POST", headers: webHeaders(), credentials: "include",
      body: JSON.stringify({ command, args: args ?? {} }),
    });
    text = await response.text();
  } catch (error) {
    throw new CommandTransportError(error);
  }
  if (response.status === 401) {
    notifyAuthRequired();
    const authErr = new Error("PIPI_AUTH_TOKEN required");
    (authErr as unknown as { isAuthError?: boolean }).isAuthError = true;
    throw authErr;
  }
  return decodeCommandResponse(response.status, text) as T;
}

function webEventUrl(): string {
  const url = new URL(webApiBase() + "/api/events");
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const token = getStoredToken();
  if (token) url.searchParams.set("token", token);
  return url.toString();
}

function closeWebSocket(): void {
  if (webReconnectTimer !== null) {
    window.clearTimeout(webReconnectTimer);
    webReconnectTimer = null;
  }
  if (webSocket) {
    const current = webSocket;
    webSocket = null;
    current.close();
  }
}

function scheduleWebSocketReconnect(): void {
  if (webListeners.size === 0 || webReconnectTimer !== null) return;
  const delay = Math.min(1000 * 2 ** webReconnectAttempt, 10_000);
  webReconnectAttempt += 1;
  webReconnectTimer = window.setTimeout(() => {
    webReconnectTimer = null;
    ensureWebSocket();
  }, delay);
}

function ensureWebSocket(): void {
  if (webListeners.size === 0) return;
  if (
    webSocket
    && (webSocket.readyState === WebSocket.CONNECTING || webSocket.readyState === WebSocket.OPEN)
  ) {
    return;
  }
  const socket = new WebSocket(webEventUrl());
  webSocket = socket;
  socket.onopen = () => {
    webReconnectAttempt = 0;
    hostReconnectListeners.forEach(listener => listener());
  };
  socket.onmessage = (message) => {
    if (typeof message.data !== "string") return;
    try {
      const frame = JSON.parse(message.data) as {
        type?: string;
        payload?: unknown;
      };
      if (!frame.type || !("payload" in frame)) return;
      webListeners.get(frame.type)?.forEach((listener) => listener({ payload: frame.payload }));
    } catch {
      // 忽略无法解析的远程帧；下一帧仍可继续处理。
    }
  };
  socket.onerror = () => {
    socket.close();
  };
  socket.onclose = () => {
    if (webSocket !== socket) return;
    webSocket = null;
    void getAuthStatus().then(status => {
      if (status.authRequired && !status.authenticated) notifyAuthRequired();
    }).catch(() => {});
    scheduleWebSocketReconnect();
  };
}

// Mobile browsers may suspend a socket without delivering a close event. A fresh
// connection on foreground wakes the normal snapshot resynchronization path.
function refreshWebConnection(): void {
  if (document.visibilityState !== "visible" || webListeners.size === 0) return;
  closeWebSocket();
  webReconnectAttempt = 0;
  ensureWebSocket();
}

function webListen(
  event: string,
  listener: WebEventListener,
): Promise<UnlistenFn> {
  if (webListeners.size === 0) {
    document.addEventListener("visibilitychange", refreshWebConnection);
    window.addEventListener("online", refreshWebConnection);
  }
  const listeners = webListeners.get(event) ?? new Set<WebEventListener>();
  listeners.add(listener);
  webListeners.set(event, listeners);
  ensureWebSocket();
  const unlisten: UnlistenFn = () => {
    const current = webListeners.get(event);
    current?.delete(listener);
    if (current?.size === 0) webListeners.delete(event);
    if (webListeners.size === 0) {
      document.removeEventListener("visibilitychange", refreshWebConnection);
      window.removeEventListener("online", refreshWebConnection);
      closeWebSocket();
    }
  };
  return Promise.resolve(unlisten);
}

/**
 * Agent 级命令要求的参数键：凡是参数里带 `agentName` 的宿主命令都要在这里登记。
 * `invoke` 的 args 是 `Record<string, unknown>`，TS 检查不到漏参 —— 漏了只有
 * 运行时才炸（Tauri 会报 invalid args）。这里显式核对，让错误在调用点就带上
 * 命令名，别等到用户点出来才发现。
 *
 * `sessionId: "required"` 表示会话已由命令确定；`"optional"` 只有 `send_prompt`
 * 一条（sessionId 为空表示新建会话）。其余带 agentName 的命令（作用于整个
 * Agent：列表、归档、Agent 文件与技能）不需要 sessionId。这张表与
 * `crates/pipi-core/src/commands.rs` 的对照由 `ui-tests/ipc-contract.test.ts`
 * 断言 —— 加命令忘了补这里会直接测试失败。
 */
const AGENT_COMMAND_ARGS: Record<string, { agentName?: "optional"; sessionId?: "required" | "optional" }> = {
  open_workbench_session: {},
  session_info: { sessionId: "required" },
  answer_question: { sessionId: "required" },
  answer_approval: { sessionId: "required" },
  session_messages: { sessionId: "required" },
  session_history: { sessionId: "required" },
  list_subagent_sessions: { sessionId: "required" },
  session_stats: { sessionId: "required" },
  agent_stats: {},
  stop_run: { sessionId: "required" },
  query_background_tasks: { sessionId: "required" },
  manage_background_task: { sessionId: "required" },
  steer: { sessionId: "required" },
  queue_prompt: { sessionId: "required" },
  cancel_queued_prompt: { sessionId: "required" },
  set_prompt_queue_paused: { sessionId: "required" },
  set_session_model: { sessionId: "required" },
  set_session_permission_mode: { sessionId: "required" },
  compact_now: { sessionId: "required" },
  open_session: { sessionId: "required" },
  fork_session: { sessionId: "required" },
  send_prompt: { sessionId: "optional" },
  resume_session: { sessionId: "required" },
  new_session: {},
  create_session: {},
  browser_view: { sessionId: "required" },
  list_terminals: {},
  open_terminal: {},
  read_terminal: {},
  write_terminal: {},
  resize_terminal: {},
  close_terminal: {},
  list_sessions: {},
  import_sessions: {},
  archive_session: { sessionId: "required" },
  restore_session: { sessionId: "required" },
  delete_session: { sessionId: "required" },
  list_agent_files: {},
  list_workspace_files: {},
  preview_workspace_file: {},
  workspace_changes: {},
  workspace_diff: {},
  workspace_file_action: {},
  workspace_git_action: {},
  workspace_git_history: {},
  workspace_git_commit_files: {},
  workspace_git_commit_diff: {},
  find_workspace_files: {},
  read_agent_file: {},
  write_agent_file: {},
  read_notebook: { sessionId: "required" },
  mcp_status: {},
  test_mcp_server: {},
  agent_skills: {},
  set_skill_enabled: {},
  sync_agent_skills: {},
  automation_list: { agentName: "optional" },
  automation_read: {},
  automation_save: {},
  automation_set_enabled: {},
  automation_delete: {},
  automation_run: {},
  automation_stop: {},
  automation_runs: {},
  automation_run_read: {},
};

function assertSessionArgs(command: string, args?: Record<string, unknown>): void {
  const spec = AGENT_COMMAND_ARGS[command];
  if (!spec) return;
  const agentName = args?.agentName;
  if (spec.agentName === "optional") {
    if (agentName != null && (typeof agentName !== "string" || agentName.length === 0)) {
      throw new Error(`Command ${command} received an invalid agentName`);
    }
  } else if (typeof agentName !== "string" || agentName.length === 0) {
    throw new Error(`Command ${command} is missing agentName (Agent-level commands must name the Agent)`);
  }
  if (spec.sessionId === "required") {
    const sessionId = args?.sessionId;
    if (typeof sessionId !== "string" || sessionId.length === 0) {
      throw new Error(`Command ${command} is missing sessionId (one Agent can have several sessions)`);
    }
  }
}

/**
 * Pipi 的唯一前端运行时边界：Tauri 桌面端走 IPC，普通浏览器走
 * HTTP/WebSocket，开发环境可注入本地 mock。组件不依赖具体传输方式。
 */
export function invoke<K extends CommandName>(command: K, ...parameters: CommandArgs<K>): Promise<CommandResult<K>> {
  const args = parameters[0];
  assertSessionArgs(command, args);
  const dev = devPlatform();
  if (dev) return dev.invoke<CommandResult<K>>(command, args);
  return isTauriRuntime()
    ? tauriInvoke<CommandResult<K>>(command, args).catch((error: unknown) => {
        // Result<T, String> 的字符串拒绝来自命令，其余失败可能发生在传输层。
        throw typeof error === "string" ? error : new CommandTransportError(error);
      })
    : webInvoke<CommandResult<K>>(command, args);
}

export function listen<K extends keyof EventMap>(
  event: K,
  listener: (event: PlatformEvent<EventMap[K]>) => void,
): Promise<UnlistenFn> {
  const dev = devPlatform();
  if (dev) {
    return dev.listen(event, listener as (event: PlatformEvent<unknown>) => void);
  }
  if (isTauriRuntime()) {
    return tauriListen<EventMap[K]>(event, (payload) => listener(payload));
  }
  return webListen(event, listener as WebEventListener);
}
