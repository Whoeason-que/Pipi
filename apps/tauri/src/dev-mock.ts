// 仅开发环境生效：在普通浏览器（无 Tauri 后端）里提供最小 invoke 桩，
// 让前端 UI 可以脱离桌面壳独立开发调试。Tauri 生产构建不受影响。
// 主入口只在 `npm run dev:mock`（vite mode=mock）下安装它；ui-tests 的
// *.browser.tsx 夹具页是独立 HTML 入口，会直接调用。
import type { AgentDefinition, RemoteAccessStatus, PermissionMode } from "./types";
import type {
  AutomationDefinition,
  AutomationRevisionView,
} from "./automation/types";
import { sessionKey } from "./session-key.ts";
import { DEMO_WORKSPACE, demoFindWorkspaceFiles, demoWorkspaceChanges, demoWorkspaceDiff, demoWorkspaceFile, demoWorkspaceListing } from "./dev-workspace";
import { base64ToBytes } from "./terminal/base64";
import { demoAgent, demoAgents, demoCatalog, demoForumThreads, demoIconTheme, demoSkillLibrary, settings } from "./dev-mock/fixtures.ts";
import { conversationOf, createConversation, createTestConversation, demoAgentArchived, demoAgentDeleted, demoAgentSkillUse, demoAgentSkillsView, demoConversations, demoForkParent, demoSessionHistory, demoSessionInfo, demoStates, emitDemoAgentEvent, emitDevEvent, initialDemoSessionId, listDemoSessions, listenDevEvent, openConversation, publishDemoQueue, scheduleDemoQueue, startDemoRun, stateFor, testConversationOf } from "./dev-mock/sessions.ts";
import type { DevEventListener } from "./dev-mock/sessions.ts";
import { demoAutomationKey, demoAutomationRuns, demoAutomationStore, demoAutomationViews, demoStartAutomationRun, demoStopAutomation, nextAutomationRevision } from "./dev-mock/automation.ts";
import { demoDecoder, demoEncoder, demoTerminalRead, demoTerminalSnapshot, demoTerminals, nextTerminalTicket } from "./dev-mock/terminal.ts";
import type { DemoTerminal } from "./dev-mock/terminal.ts";

interface DevPlatform {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen(event: string, listener: DevEventListener): Promise<() => void>;
}

interface TauriInternals {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  transformCallback: (cb: unknown) => unknown;
}

/** 浏览器演示用的模型目录桩：结构与 pipi-core 的 models.dev 结果一致（camelCase）。 */
let demoIconSelected: string | null = null;
const remoteDemo: RemoteAccessStatus = {
  config: { port: 1421, startWithApp: false, publicUrl: "", tunnelTokenFile: "" },
  localRunning: false, tunnelRunning: false, tunnelConnected: false,
  localUrl: null, connectedClients: 0, lastError: null,
};

// ---------------------------------------------------------------------------
// 自动化演示：内存里的定义 + 运行记录，让画布/抽屉/运行历史可离线验证。
// ---------------------------------------------------------------------------
export function installDevMock(): void {
  if (!import.meta.env.DEV) return;
  const w = window as unknown as {
    __TAURI_INTERNALS__?: TauriInternals;
    __PIPI_DEV_PLATFORM__?: DevPlatform;
  };
  if (w.__TAURI_INTERNALS__) return;
  const invoke = (cmd: string, args: Record<string, unknown> = {}) => {
      switch (cmd) {
        case "remote_access_status": return Promise.resolve(structuredClone(remoteDemo));
        case "configure_remote_access":
          remoteDemo.config = args.config as RemoteAccessStatus["config"];
          if (remoteDemo.localRunning) remoteDemo.localUrl = `http://127.0.0.1:${remoteDemo.config.port}`;
          return Promise.resolve(structuredClone(remoteDemo));
        case "set_remote_access_enabled":
          remoteDemo.localRunning = Boolean(args.enabled);
          remoteDemo.tunnelRunning = remoteDemo.localRunning && Boolean(remoteDemo.config.tunnelTokenFile);
          remoteDemo.tunnelConnected = remoteDemo.tunnelRunning;
          remoteDemo.localUrl = remoteDemo.localRunning ? `http://127.0.0.1:${remoteDemo.config.port}` : null;
          return Promise.resolve(structuredClone(remoteDemo));
        case "remote_access_token": return Promise.resolve("preview-only-token-not-a-real-credential");
        case "list_icon_themes": return Promise.resolve({ selected: demoIconSelected, themes: [{ id: "demo", label: "Demo Icons" }] });
        case "get_icon_theme": return Promise.resolve(demoIconSelected ? demoIconTheme : null);
        case "set_icon_theme": {
          if (args.id != null && args.id !== "demo") return Promise.reject(new Error("Icon theme not found in demo"));
          demoIconSelected = args.id == null ? null : "demo";
          return Promise.resolve(demoIconSelected ? demoIconTheme : null);
        }
        case "get_settings":
          return Promise.resolve(structuredClone(settings));
        case "save_settings":
          Object.assign(settings, args.settings);
          return Promise.resolve(null);
        case "list_agents":
          // 尊重归档/删除状态：归档后活跃列表为空，删除后彻底消失
          if (args?.archived) {
            return Promise.resolve(
              demoAgents.filter(
                (agent) => demoAgentArchived.has(agent.name) && !demoAgentDeleted.has(agent.name),
              ),
            );
          }
          return Promise.resolve(
            demoAgents.filter(
              (agent) => !demoAgentArchived.has(agent.name) && !demoAgentDeleted.has(agent.name),
            ),
          );
        case "create_agent": {
          const name = String(args.name ?? "");
          if (demoAgents.some(agent => agent.name === name)) return Promise.reject(new Error("An Agent with this name already exists"));
          const created: AgentDefinition = { ...structuredClone(demoAgent), name,
            description: String(args.description ?? ""), workspace: (args.workspace as string | null) ?? null,
            provider: (args.provider as AgentDefinition["provider"]) ?? null, model: String(args.model ?? ""),
            permissions: (args.permissions as AgentDefinition["permissions"]) ?? structuredClone(demoAgent.permissions) };
          demoAgents.push(created);
          stateFor(name);
          return Promise.resolve(structuredClone(created));
        }
        case "save_agent": {
          // 浏览器演示模式：把保存落回对应示例 Agent，让「改完刷新」的流程可验证
          const def = args.def as AgentDefinition | undefined;
          const current = def ? testConversationOf(def.name) : undefined;
          if (current?.running) {
            return Promise.reject(new Error("A temporary test is still running. Stop it before saving settings"));
          }
          if (def) {
            const target = demoAgents.find((agent) => agent.name === def.name);
            if (target) Object.assign(target, def);
          }
          if (current) demoConversations.delete(sessionKey(current.agentName, current.sessionId));
          return Promise.resolve(null);
        }
        case "list_workspace_files":
          return Promise.resolve().then(() => demoWorkspaceListing(String(args.agentName ?? ""), String(args.path ?? "")));
        case "find_workspace_files":
          return Promise.resolve().then(() => demoFindWorkspaceFiles(String(args.agentName ?? ""), String(args.query ?? "")));
        case "preview_workspace_file":
          return Promise.resolve().then(() => demoWorkspaceFile(String(args.agentName ?? ""), String(args.path ?? "")));
        case "workspace_changes":
          return Promise.resolve().then(() => demoWorkspaceChanges(String(args.agentName ?? "")));
        case "workspace_diff":
          return Promise.resolve().then(() => demoWorkspaceDiff(String(args.agentName ?? ""), String(args.path ?? "")));
        case "workspace_git_history":
          return Promise.resolve([]);
        case "model_catalog":
          // 与 pipi-core 的 wire 结构一致（providers/models 按 camelCase）
          return Promise.resolve(structuredClone(demoCatalog));
        case "list_agent_files":
          return Promise.resolve({
            instructions: ["harness/AGENTS.md"],
            memory: ["harness/memory/user-prefs.md"],
            memoryPrefix: "harness/memory",
          });
        case "read_agent_file":
          return Promise.resolve(
            String(args.relPath) === "harness/AGENTS.md"
              ? "# demo-assistant\n\n演示模式的系统指令。\n"
              : "",
          );
        case "mcp_status": {
          // 演示用的 filesystem 服务器：按当前示例 Agent 的声明返回一份稳定快照。
          const target = demoAgents.find(
            (agent) => agent.name === String(args.agentName ?? demoAgent.name),
          ) ?? demoAgent;
          const tools = ["read_file", "write_file", "list_directory"];
          return Promise.resolve(target.mcpServers.map((server) => ({
            name: server.name,
            enabled: server.enabled,
            connected: server.enabled && server.name === "filesystem",
            tools: server.name === "filesystem" ? tools.length : 0,
            declaredTools: server.name === "filesystem"
              ? tools.map((tool) => `mcp__filesystem__${tool}`)
              : [],
            error: null,
          })));
        }
        case "test_mcp_server":
          // 演示模式不发真实子进程：固定返回一次成功的连接测试。
          return Promise.resolve({ ok: true, tools: ["echo"], error: null, elapsedMs: 12 });
        case "read_notebook":
          return Promise.resolve(
            String(args.sessionId) === initialDemoSessionId
              ? "# 会话笔记本\n\n## Plan\n\n- [x] 读取项目结构\n- [x] 总结模块职责\n- [ ] 补充测试\n\n## Found\n\n核心三块：前端、Tauri 壳、Agent 内核。\n\n## Walkthrough\n\n已梳理项目结构并在时间线里给出结论。\n"
              : "",
          );
        case "write_agent_file": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const current = testConversationOf(agentName);
          if (current?.running) {
            return Promise.reject(new Error("A temporary test is still running. Stop it before saving files"));
          }
          if (current) demoConversations.delete(sessionKey(agentName, current.sessionId));
          return Promise.resolve(null);
        }
        case "list_sessions": {
          const agentName = String(args.agentName ?? demoAgent.name);
          if (args.archived) {
            const state = stateFor(agentName);
            return Promise.resolve(
              [...state.archivedSessions.entries()].map(([id, messages]) => ({
                id,
                title: state.titles.get(id) ?? "Archived session",
                messageCount: messages.length,
                startedAt: Number(id.split("-")[0]) || 0,
                lastActive: Number(id.split("-")[0]) || 0,
                ...(demoForkParent(id) ? { forkParentId: demoForkParent(id) } : {}),
              })),
            );
          }
          return Promise.resolve(listDemoSessions(agentName));
        }
        case "list_subagent_sessions": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const parentId = String(args.sessionId ?? "");
          return Promise.resolve(
            listDemoSessions(agentName)
              .filter((session) => session.parentSessionId === parentId)
              .sort((a, b) => Number(b.lastActive) - Number(a.lastActive)),
          );
        }
        case "open_session": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const sessionId = String(args.sessionId ?? "");
          const conversation = openConversation(agentName, sessionId);
          return Promise.resolve({
            info: demoSessionInfo(conversation),
            queue: { ...conversation.queue, messages: [...conversation.queue.messages] },
            messages: conversation.messages ?? [],
            stats: {
              input: 70,
              output: 144,
              cacheRead: 660,
              cacheWrite: 0,
              calls: 2,
              avgTps: 53.8,
              avgLatencyS: 2.25,
              cacheHitPct: 92.7,
              contextUsed: 410,
              contextMax: 200000,
              contextPercent: 0,
            },
          });
        }
        case "session_info": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const conversation = conversationOf(agentName, String(args.sessionId ?? ""));
          return Promise.resolve(conversation ? demoSessionInfo(conversation) : null);
        }
        // 所有打开中的会话（核心 session_infos 的同构桩：同一个 Agent 可以有多条）
        case "session_infos":
          return Promise.resolve([...demoConversations.values()].map(demoSessionInfo));
        case "session_history":
          return Promise.resolve(demoSessionHistory(String(args.sessionId ?? "")));
        case "open_workbench_session": {
          const agentName = String(args.agentName ?? demoAgent.name);
          if (args.reset) {
            const current = testConversationOf(agentName);
            if (current?.running) {
              return Promise.reject(new Error("A temporary test is still running. Stop it before clearing or saving settings"));
            }
            if (current) demoConversations.delete(sessionKey(agentName, current.sessionId));
            return Promise.resolve(demoSessionInfo(createTestConversation(agentName)));
          }
          const conversation = testConversationOf(agentName) ?? createTestConversation(agentName);
          return Promise.resolve(demoSessionInfo(conversation));
        }
        case "session_messages": {
          const conversation = conversationOf(
            String(args.agentName ?? demoAgent.name),
            String(args.sessionId ?? ""),
          );
          return Promise.resolve(conversation?.messages ?? []);
        }
        case "session_stats":
          return Promise.resolve({
            input: 70,
            output: 144,
            cacheRead: 660,
            cacheWrite: 0,
            calls: 2,
            avgTps: 53.8,
            avgLatencyS: 2.25,
            cacheHitPct: 92.7,
            contextUsed: 410,
            contextMax: 200000,
            contextPercent: 0,
          });
        case "agent_stats": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const now = Date.now();
          const day = 86_400_000;
          const days = Array.from({ length: 7 }, (_, index) => ({
            dayStart: Math.floor(now / day) * day - (6 - index) * day,
            userMessages: 2 + (index % 3),
            assistantCalls: 4 + index,
            input: 1800 + index * 420,
            output: 240 + index * 60,
            cacheRead: 9000 + index * 1200,
            cacheWrite: 0,
            tokens: 11040 + index * 1680,
            toolCalls: 3 + (index % 4),
            toolErrors: index % 2,
            assistantErrors: 0,
            sessions: 1 + (index % 2),
            cost: 0.018 + index * 0.004,
            unpricedCalls: 0,
          }));
          // 与 days / models 同故事：每天的用量按 ~2:1 拆给两个演示模型。
          const modelDays = days.flatMap((item) => {
            const primary = Math.round(item.tokens * 0.66);
            const primaryCalls = Math.max(1, Math.round(item.assistantCalls * 0.62));
            return [
              {
                dayStart: item.dayStart,
                model: "claude-sonnet-4-6",
                calls: primaryCalls,
                input: Math.round(item.input * 0.66),
                output: Math.round(item.output * 0.66),
                cacheRead: Math.round(item.cacheRead * 0.66),
                cacheWrite: 0,
                tokens: primary,
                errors: 0,
                cost: Number(((item.cost ?? 0) * 0.66).toFixed(4)),
                unpricedCalls: 0,
              },
              {
                dayStart: item.dayStart,
                model: "gpt-5.2-codex",
                calls: item.assistantCalls - primaryCalls,
                input: item.input - Math.round(item.input * 0.66),
                output: item.output - Math.round(item.output * 0.66),
                cacheRead: item.cacheRead - Math.round(item.cacheRead * 0.66),
                cacheWrite: 0,
                tokens: item.tokens - primary,
                errors: 0,
                cost: Number(((item.cost ?? 0) * 0.34).toFixed(4)),
                unpricedCalls: 0,
              },
            ];
          });
          return Promise.resolve({
            agentName,
            generatedAt: now,
            rangeDays: args.rangeDays == null ? undefined : Number(args.rangeDays),
            totals: {
              sessions: 4, userMessages: 18, assistantCalls: 49,
              input: 18400, output: 2840, cacheRead: 74200, cacheWrite: 0,
              tokens: 95440, toolCalls: 27, toolErrors: 3, compactions: 1,
              assistantErrors: 0, aborted: 0, generationMs: 96_000,
              cost: 0.174, unpricedCalls: 0,
            },
            days,
            modelDays,
            models: [
              { model: "claude-sonnet-4-6", calls: 31, input: 12000, output: 1900, cacheRead: 52000, cacheWrite: 0, tokens: 65900, errors: 0, cost: 0.13, unpricedCalls: 0 },
              { model: "gpt-5.2-codex", calls: 18, input: 6400, output: 940, cacheRead: 22200, cacheWrite: 0, tokens: 29540, errors: 0, cost: 0.044, unpricedCalls: 0 },
            ],
            tools: [
              { name: "read", calls: 12, errors: 0 },
              { name: "bash", calls: 8, errors: 2 },
              { name: "edit", calls: 5, errors: 1 },
              { name: "write", calls: 2, errors: 0 },
            ],
            sessions: [
              { id: "demo-session-1", title: "统计页面设计", startedAt: now - 3 * day, lastActive: now - 2 * 3600_000, model: "claude-sonnet-4-6", userMessages: 6, assistantCalls: 18, input: 7000, output: 1100, cacheRead: 26000, cacheWrite: 0, tokens: 34100, toolCalls: 10, toolErrors: 1, compactions: 0, assistantErrors: 0, aborted: 0, cost: 0.08, unpricedCalls: 0 },
              { id: "demo-session-2", title: "回归测试修复", startedAt: now - 5 * day, lastActive: now - day, model: "gpt-5.2-codex", userMessages: 4, assistantCalls: 12, input: 4300, output: 700, cacheRead: 15800, cacheWrite: 0, tokens: 20800, toolCalls: 8, toolErrors: 2, compactions: 1, assistantErrors: 0, aborted: 0, cost: 0.034, unpricedCalls: 0 },
            ],
            sessionsTruncated: false,
          });
        }
        case "create_session": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const conversation = createConversation(agentName);
          return Promise.resolve(demoSessionInfo(conversation));
        }
        case "send_prompt": {
          const agentName = String(args.agentName ?? demoAgent.name);
          // 会话 id 为空 = 新会话（核心会创建文件，这里创建一条演示会话）
          const requested = args.sessionId === null || args.sessionId === undefined
            ? null
            : String(args.sessionId);
          const conversation = requested
            ? openConversation(agentName, requested)
            : createConversation(agentName);
          // 与核心同构：同一条会话不允许并发两轮（别的会话互不影响）
          if (conversation.running) {
            return Promise.reject(
              new Error(`Session "${conversation.sessionId}" is still running. Wait for it to finish or stop it first`),
            );
          }
          startDemoRun(conversation, String(args.prompt ?? ""), Array.isArray(args.images) ? args.images as Array<{ data: string; mimeType: string }> : []);
          // 与核心同构：响应返回这条会话的权威身份
          return Promise.resolve(demoSessionInfo(conversation));
        }
        case "compact_now":
          // 演示模式没有真实会话可压：返回拒绝的 Promise，让 UI 的错误通路走到
          return Promise.reject(new Error("Demo mode does not support context compaction (available with the real core)"));
        case "steer": {
          // 演示桩：把插话作为用户消息回显
          const conversation = conversationOf(
            String(args.agentName ?? demoAgent.name),
            String(args.sessionId ?? ""),
          );
          if (!conversation) return Promise.resolve(null);
          const images = Array.isArray(args.images) ? args.images as Array<{ data: string; mimeType: string }> : [];
          const content = images.length ? [{ type: "text", text: String(args.message ?? "") }, ...images.map(image => ({ type: "image", ...image }))] : String(args.message ?? "");
          emitDemoAgentEvent(conversation, {
            type: "message_start",
            message: { role: "user", content, timestamp: Date.now() },
          });
          emitDemoAgentEvent(conversation, {
            type: "message_end",
            message: { role: "user", content, timestamp: Date.now() },
          });
          return Promise.resolve(null);
        }
        case "queue_prompt":
        case "cancel_queued_prompt":
        case "set_prompt_queue_paused": {
          const conversation = conversationOf(String(args.agentName ?? demoAgent.name), String(args.sessionId ?? ""));
          if (!conversation) return Promise.reject(new Error("Session is not open"));
          if (cmd === "queue_prompt" && !conversation.queue.messages.some(message => message.id === args.messageId)) {
            const images = Array.isArray(args.images) ? args.images as Array<{ data: string; mimeType: string }> : [];
            conversation.queuedImages ??= new Map();
            conversation.queuedImages.set(String(args.messageId), images);
            conversation.queue.messages.push({ id: String(args.messageId), text: String(args.message), sendAt: Number(args.sendAt ?? Date.now()), imageCount: images.length });
          } else if (cmd === "cancel_queued_prompt") {
            conversation.queue.messages = conversation.queue.messages.filter(message => message.id !== args.messageId);
            conversation.queuedImages?.delete(String(args.messageId));
          } else if (cmd === "set_prompt_queue_paused") conversation.queue.paused = Boolean(args.paused);
          const payload = publishDemoQueue(conversation);
          scheduleDemoQueue(conversation);
          return Promise.resolve(payload);
        }
        case "stop_run": {
          const conversation = conversationOf(
            String(args.agentName ?? demoAgent.name),
            String(args.sessionId ?? ""),
          );
          if (!conversation) return Promise.resolve(null);
          if (conversation.queue.messages.length) { conversation.queue.paused = true; publishDemoQueue(conversation); }
          if (conversation.runTimer) clearTimeout(conversation.runTimer);
          conversation.runTimer = null;
          if (conversation.running) {
            // 和真实引擎一致：用户 Stop 的收尾带 aborted 标记，状态落为 suspended。
            emitDemoAgentEvent(conversation, {
              type: "agent_end",
              messages: [{ role: "assistant", content: "", stopReason: "aborted" }],
            });
          }
          conversation.running = false;
          conversation.activePermissionMode = null;
          return Promise.resolve(null);
        }
        case "set_session_permission_mode": {
          const conversation = conversationOf(
            String(args.agentName ?? demoAgent.name),
            String(args.sessionId ?? ""),
          );
          if (!conversation) return Promise.reject(new Error("Session is not open"));
          const mode = (args.mode ?? null) as PermissionMode | null;
          if (mode === "full-access" && !args.confirmFullAccess) {
            return Promise.reject(new Error("Full access requires explicit confirmation"));
          }
          conversation.permissionMode = mode;
          conversation.permissionRevision += 1;
          emitDevEvent("session-permission", demoSessionInfo(conversation));
          return Promise.resolve(demoSessionInfo(conversation));
        }
        case "set_session_model":
          return Promise.resolve(null);
        // 释放该 Agent 名下**空闲**的会话（正在跑的留着）—— 与核心同构
        case "new_session": {
          const agentName = String(args.agentName ?? demoAgent.name);
          for (const [key, conversation] of [...demoConversations.entries()]) {
            if (
              conversation.agentName === agentName
              && !conversation.running
              && !conversation.temporary
            ) {
              demoConversations.delete(key);
            }
          }
          return Promise.resolve(null);
        }
        // —— 归档 / 恢复 / 删除（演示桩：内存里挪动 demo 数据）——
        case "archive_agent": {
          const name = String(args.name ?? "");
          const current = testConversationOf(name);
          if (current?.running) {
            return Promise.reject(new Error(`Agent "${name}" still has a temporary test running. Stop it before archiving`));
          }
          if (current) demoConversations.delete(sessionKey(name, current.sessionId));
          if (!demoAgentDeleted.has(name)) demoAgentArchived.add(name);
          return Promise.resolve(null);
        }
        case "restore_agent": {
          const name = String(args.name ?? "");
          if (!demoAgentDeleted.has(name)) demoAgentArchived.delete(name);
          return Promise.resolve(null);
        }
        case "delete_agent": {
          const name = String(args.name ?? "");
          if (args.archived) {
            demoAgentDeleted.add(name);
            demoAgentArchived.delete(name);
            return Promise.resolve(null);
          }
          const current = testConversationOf(name);
          if (current?.running) {
            return Promise.reject(new Error(`Agent "${name}" still has a temporary test running. Stop it before deleting`));
          }
          if (current) demoConversations.delete(sessionKey(name, current.sessionId));
          // 真实后端：删除目录 → Agent 永久消失（不复活，不重新播种）
          demoAgentDeleted.add(name);
          demoAgentArchived.delete(name);
          const state = demoStates.get(name);
          if (state) {
            state.histories.clear();
            state.archivedSessions.clear();
          }
          return Promise.resolve(null);
        }
        case "archive_session": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const sid = String(args.sessionId ?? "");
          const state = stateFor(agentName);
          const current = conversationOf(agentName, sid);
          if (current?.running) {
            return Promise.reject(new Error(`Session "${sid}" is still running. Stop it before archiving`));
          }
          const history = state.histories.get(sid);
          if (history === undefined) return Promise.reject(new Error("Session does not exist"));
          state.archivedSessions.set(sid, history);
          state.histories.delete(sid);
          demoConversations.delete(sessionKey(agentName, sid));
          return Promise.resolve(null);
        }
        case "restore_session": {
          const state = stateFor(String(args.agentName ?? demoAgent.name));
          const sid = String(args.sessionId ?? "");
          const history = state.archivedSessions.get(sid);
          if (history !== undefined) {
            state.archivedSessions.delete(sid);
            state.histories.set(sid, history);
          }
          return Promise.resolve(null);
        }
        case "delete_session": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const sid = String(args.sessionId ?? "");
          if (args.archived) {
            const state = stateFor(agentName);
            state.archivedSessions.delete(sid);
            return Promise.resolve(null);
          }
          const state = stateFor(agentName);
          const current = conversationOf(agentName, sid);
          if (current?.running) {
            return Promise.reject(new Error(`Session "${sid}" is still running. Stop it before deleting`));
          }
          demoConversations.delete(sessionKey(agentName, sid));
          state.histories.delete(sid);
          return Promise.resolve(null);
        }
        // —— 本地论坛（演示桩）——
        case "forum_threads": {
          return Promise.resolve(demoForumThreads
            .map((item) => ({
              thread: item.thread,
              postCount: item.posts.length,
              lastActive: Number(item.posts.at(-1)?.created ?? item.thread.created),
              lastAuthor: String(item.posts.at(-1)?.author ?? item.thread.author),
            })));
        }
        case "forum_read": {
          const found = demoForumThreads.find((item) => item.thread.id === args.threadId);
          if (!found) return Promise.reject(new Error("Topic not found"));
          return Promise.resolve({ thread: found.thread, posts: found.posts });
        }
        case "forum_post": {
          const thread = {
            id: `demo-thread-${Date.now().toString(36)}`,
            title: String(args.title ?? "Untitled topic"),
            author: "human",
            created: Date.now(),
            tags: Array.isArray(args.tags) ? args.tags : [],
            status: "open",
            pinned: false,
          };
          demoForumThreads.unshift({
            thread,
            posts: [{
              id: `demo-post-${Date.now().toString(36)}`,
              seq: 1,
              author: "human",
              created: Date.now(),
              via: "web",
              causalityDepth: 0,
              body: String(args.body ?? ""),
            }],
          });
          return Promise.resolve(thread);
        }
        case "forum_reply": {
          const found = demoForumThreads.find((item) => item.thread.id === args.threadId);
          if (!found) return Promise.reject(new Error("Topic not found"));
          if (found.thread.status === "closed") return Promise.reject(new Error("Topic is closed"));
          found.posts.push({
            id: `demo-post-${Date.now().toString(36)}`,
            seq: found.posts.length + 1,
            author: "human",
            created: Date.now(),
            via: "web",
            replyTo: args.replyTo ?? null,
            causalityDepth: 1,
            body: String(args.body ?? ""),
          });
          return Promise.resolve(found.posts.at(-1));
        }
        // —— 技能（av store：演示桩，与真实 DTO 同形）——
        case "skill_library":
          return Promise.resolve({ storePath: "~/.av/skills", skills: demoSkillLibrary });
        case "read_store_skill":
          return Promise.resolve(
            `# ${String(args.name ?? "demo")}\n\n演示模式的技能正文预览。\n\n## 用法\n\n在真实宿主中这里展示 store 里当前版本的 SKILL.md。\n`,
          );
        case "agent_skills":
          return Promise.resolve(demoAgentSkillsView(String(args.agentName ?? demoAgent.name)));
        case "set_skill_enabled": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const name = String(args.name ?? "");
          const use = demoAgentSkillUse.get(agentName) ?? new Set<string>();
          if (Boolean(args.enabled)) use.add(name);
          else use.delete(name);
          demoAgentSkillUse.set(agentName, use);
          return Promise.resolve(demoAgentSkillsView(agentName));
        }
        case "verify_store_skills": {
          const names = Array.isArray(args.names) ? (args.names as string[]) : null;
          const rows = demoSkillLibrary.flatMap((skill) =>
            (skill.versions as Array<Record<string, unknown>>).map((version) => ({
              name: skill.name,
              contentHash: version.contentHash,
              status: "ok",
              actualHash: null,
            })),
          );
          return Promise.resolve(
            names && names.length > 0 ? rows.filter((row) => names.includes(String(row.name))) : rows,
          );
        }
        case "install_skill": {
          const source = String(args.source ?? "").trim();
          if (!source) return Promise.reject(new Error("Enter a Skill source"));
          const raw =
            (source.replace(/\.git$/, "").split(/[#?]/)[0].split(/[\\/]/).filter(Boolean).pop() ?? "skill")
              .toLowerCase()
              .replace(/[^a-z0-9-]+/g, "-")
              .replace(/^-+|-+$/g, "") || "skill";
          const dryRun = Boolean(args.dryRun);
          const hash = "sha256:" + "d".repeat(64);
          const isLocal = source.startsWith("/");
          const existing = demoSkillLibrary.some((skill) => skill.name === raw);
          if (!existing && !dryRun) {
            demoSkillLibrary.push({
              name: raw,
              description: `从 ${source} 安装（演示）`,
              currentHash: hash,
              source,
              sourceType: isLocal ? "local" : "git",
              skillPath: isLocal ? null : `skills/${raw}`,
              installedAt: "2026-10-04T00:00:00Z",
              versions: [
                {
                  contentHash: hash,
                  source,
                  sourceType: isLocal ? "local" : "git",
                  reference: null,
                  revision: isLocal ? null : "e".repeat(40),
                  skillPath: isLocal ? null : `skills/${raw}`,
                  installedAt: "2026-10-04T00:00:00Z",
                  updatedAt: null,
                  present: true,
                },
              ],
            });
          }
          return Promise.resolve({
            installed: [
              {
                name: raw,
                contentHash: hash,
                source,
                sourceType: isLocal ? "local" : "git",
                skillPath: isLocal ? null : `skills/${raw}`,
                revision: isLocal ? null : "e".repeat(40),
                unchanged: existing,
              },
            ],
            skipped: [],
            log: [dryRun ? `将安装 ${raw}（dry-run）` : `已安装 ${raw}`],
            dryRun,
          });
        }
        case "remove_store_skill": {
          const name = String(args.name ?? "");
          const index = demoSkillLibrary.findIndex((skill) => skill.name === name);
          if (index < 0) return Promise.reject(new Error(`Skill "${name}" is not in the store index`));
          const declaredBy = [...demoAgentSkillUse.entries()]
            .filter(([, use]) => use.has(name))
            .map(([agent]) => agent);
          if (declaredBy.length > 0) {
            return Promise.reject(
              new Error(`Skill "${name}" is still enabled by these Agents: ${declaredBy.join(", ")}; disable it on the Skills page before removing`),
            );
          }
          demoSkillLibrary.splice(index, 1);
          return Promise.resolve(1);
        }
        case "sync_agent_skills": {
          const agentName = String(args.agentName ?? demoAgent.name);
          const use = [...(demoAgentSkillUse.get(agentName) ?? new Set<string>())];
          return Promise.resolve({ ready: use, installed: [], repaired: [], resolved: [], log: [] });
        }
        case "skill_usage": {
          const name = String(args.name ?? "");
          return Promise.resolve(
            [...demoAgentSkillUse.entries()].map(([agentName, use]) => ({
              agentName,
              enabled: use.has(name),
              status: use.has(name) ? "ready" : null,
              filter: null,
              declaredBy: use.has(name) ? "agent" : null,
            })),
          );
        }
        case "list_terminals": {
          const workspace = args.workspace == null ? null : String(args.workspace);
          return Promise.resolve(
            [...demoTerminals.values()]
              .filter((terminal) => workspace === null || terminal.workspace === workspace)
              .map(demoTerminalSnapshot),
          );
        }
        case "open_terminal": {
          const workspace = String(args.workspace ?? demoAgent.workspace ?? DEMO_WORKSPACE);
          const terminal: DemoTerminal = {
            id: `term-demo-${nextTerminalTicket()}`,
            workspace,
            shell: "/bin/bash",
            cols: Number(args.cols ?? 120),
            rows: Number(args.rows ?? 32),
            running: true,
            exitCode: null,
            createdAt: Date.now(),
            chunks: [
              demoEncoder.encode(
                "Pipi demo terminal. Type a command and press Enter.\r\ndemo$ ",
              ),
            ],
            input: "",
          };
          demoTerminals.set(terminal.id, terminal);
          return Promise.resolve(demoTerminalSnapshot(terminal));
        }
        case "read_terminal": {
          const terminal = demoTerminals.get(String(args.terminalId ?? ""));
          if (!terminal) {
            return Promise.reject(new Error("Terminal does not exist in this workspace"));
          }
          const afterSeq = Number(args.afterSeq ?? 0);
          const wait = Math.min(Number(args.waitMs ?? 0), 500);
          if (afterSeq >= terminal.chunks.length && terminal.running && wait > 0) {
            // Keep the real long-poll shape; without this the reader would
            // spin at full speed on an unchanging fake buffer.
            return new Promise((resolve) => {
              setTimeout(() => resolve(demoTerminalRead(terminal, afterSeq)), wait);
            });
          }
          return Promise.resolve(demoTerminalRead(terminal, afterSeq));
        }
        case "write_terminal": {
          const terminal = demoTerminals.get(String(args.terminalId ?? ""));
          if (!terminal) {
            return Promise.reject(new Error("Terminal does not exist in this workspace"));
          }
          const bytes = base64ToBytes(String(args.data ?? ""));
          terminal.chunks.push(bytes);
          // xterm sends one keystroke per onData call; only a CR/LF completes
          // the line, like the PTY line discipline does.
          terminal.input += demoDecoder.decode(bytes);
          for (;;) {
            const match = terminal.input.match(/[\r\n]/);
            if (!match) break;
            const index = match.index ?? 0;
            const command = terminal.input.slice(0, index).trim();
            terminal.input = terminal.input.slice(index + 1);
            if (command === "exit") {
              terminal.running = false;
              terminal.exitCode = 0;
              terminal.chunks.push(demoEncoder.encode("\r\n"));
            } else if (command === "clear") {
              terminal.chunks.push(demoEncoder.encode("\x1b[2J\x1b[Hdemo$ "));
            } else {
              terminal.chunks.push(
                demoEncoder.encode(
                  `\r\ndemo: ${command || "(empty line)"}\r\ndemo$ `,
                ),
              );
            }
          }
          return Promise.resolve(null);
        }
        case "resize_terminal": {
          const terminal = demoTerminals.get(String(args.terminalId ?? ""));
          if (terminal) {
            terminal.cols = Number(args.cols ?? terminal.cols);
            terminal.rows = Number(args.rows ?? terminal.rows);
          }
          return Promise.resolve(null);
        }
        case "close_terminal":
          demoTerminals.delete(String(args.terminalId ?? ""));
          return Promise.resolve(null);
        case "automation_list":
          return Promise.resolve(demoAutomationViews(
            typeof args.agentName === "string" ? args.agentName : null,
          ));
        case "automation_read": {
          const key = demoAutomationKey(String(args.agentName ?? ""), String(args.id ?? ""));
          const entry = demoAutomationStore.get(key);
          if (!entry) return Promise.reject(new Error("Automation does not exist"));
          return Promise.resolve({
            definition: structuredClone(entry.definition),
            revision: entry.revision,
          });
        }
        case "automation_save": {
          const agentName = String(args.agentName ?? "");
          const definition = structuredClone(args.definition as AutomationDefinition);
          const key = demoAutomationKey(agentName, definition.id);
          const existing = demoAutomationStore.get(key);
          const expected = args.expectedRevision as string | null | undefined;
          if (existing && !expected) return Promise.reject(new Error("Automation already exists"));
          if (existing && expected !== existing.revision) {
            return Promise.reject(new Error("Revision conflict"));
          }
          if (!existing && expected) return Promise.reject(new Error("Automation does not exist"));
          const revision = `demo-r${nextAutomationRevision()}`;
          demoAutomationStore.set(key, { definition, revision });
          const result: AutomationRevisionView = { revision };
          return Promise.resolve(result);
        }
        case "automation_set_enabled": {
          const key = demoAutomationKey(String(args.agentName ?? ""), String(args.id ?? ""));
          const entry = demoAutomationStore.get(key);
          if (!entry) return Promise.reject(new Error("Automation does not exist"));
          const expected = args.expectedRevision as string | null | undefined;
          if (expected && expected !== entry.revision) {
            return Promise.reject(new Error("Revision conflict"));
          }
          entry.definition.enabled = Boolean(args.enabled);
          entry.revision = `demo-r${nextAutomationRevision()}`;
          const result: AutomationRevisionView = { revision: entry.revision };
          return Promise.resolve(result);
        }
        case "automation_delete": {
          const key = demoAutomationKey(String(args.agentName ?? ""), String(args.id ?? ""));
          demoStopAutomation(String(args.agentName ?? ""), String(args.id ?? ""));
          demoAutomationStore.delete(key);
          demoAutomationRuns.delete(key);
          return Promise.resolve(null);
        }
        case "automation_run": {
          const run = demoStartAutomationRun(
            String(args.agentName ?? ""),
            String(args.id ?? ""),
          );
          return Promise.resolve(run);
        }
        case "automation_stop":
          demoStopAutomation(String(args.agentName ?? ""), String(args.id ?? ""));
          return Promise.resolve(null);
        case "automation_runs": {
          const key = demoAutomationKey(String(args.agentName ?? ""), String(args.id ?? ""));
          const runs = demoAutomationRuns.get(key) ?? [];
          const limit = Number(args.limit ?? 20);
          return Promise.resolve(structuredClone(runs.slice(0, limit)));
        }
        case "automation_run_read": {
          const key = demoAutomationKey(String(args.agentName ?? ""), String(args.id ?? ""));
          const run = (demoAutomationRuns.get(key) ?? []).find(item => item.id === args.runId);
          return run ? Promise.resolve(structuredClone(run)) : Promise.reject(new Error("Run does not exist"));
        }
        default:
          return Promise.resolve(null);
      }
  };
  w.__PIPI_DEV_PLATFORM__ = {
    invoke: <T>(command: string, args?: Record<string, unknown>) => invoke(command, args) as Promise<T>,
    listen: async (event, listener) => listenDevEvent(event, listener),
  };
  w.__TAURI_INTERNALS__ = {
    invoke,
    transformCallback: (cb: unknown) => cb,
  };
  console.info("[pipi] dev mock installed（浏览器模式，无 Tauri 后端）");
}
