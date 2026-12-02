import {
  INITIAL_CHAT_STATE, chatReducer, createEntryKey, eventMatchesRun, formatRuntimeError,
  type AgentEventPayload, type MessageView,
  type ChatAction, type ChatState,
  type SessionErrorPayload,
  type SessionEventMeta, type SessionStatsPayload, type SessionSwitchedPayload
} from "./chat-runtime.ts";
import { CommandTransportError } from "./transport-error.ts";
import type { Invoke } from "./ipc.ts";
import type { AgentDefinition, ModelConfig, ReasoningEffort, SessionInfoView, PromptQueueSnapshot, PromptQueueEnvelope, UserImage, QuestionRecord, QuestionAnswer, QuestionsEnvelope, ApprovalRequest, ApprovalEnvelope, ApprovalDecision, PermissionMode } from "./types.ts";

export interface SessionTransport {
  invoke: Invoke;
}

export const EMPTY_PROMPT_QUEUE: PromptQueueSnapshot = { revision: 0, paused: false, error: null, messages: [] };

/** 会话控制命令的传输超时：后端/传输悬挂时不能让 UI 永久停在 loading/stopping。 */
const HYDRATE_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 15_000;
const SESSION_INFO_TIMEOUT_MS = 5_000;

/** 给任意 Promise 加一个可清理的截止时间；底层请求仍会完成，但调用方先恢复可重试状态。 */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

/** 「继续」的固定提示词：必须与宿主 `pipi-core/src/runtime/execution.rs` 的
 *  `RESUME_PROMPT` 保持一致 —— 前端乐观渲染与后端落盘的是同一条用户消息。 */
const RESUME_PROMPT =
  "The previous run was interrupted before it finished. Continue that work from where it stopped; do not repeat completed steps.";

/** Drop only buffered events proven to be included in the authoritative snapshot. */
function snapshotCoversFrame(frame: SessionFrame, messages: MessageView[], info: SessionInfoView, pending: SessionFrame[]): boolean {
  if (frame.type !== "agent-event" || frame.payload.agentName !== info.agentName
    || frame.payload.sessionId !== info.sessionId || frame.payload.runId !== info.runId) return false;
  const event = frame.payload.event;
  if (event.type === "tool_execution_start" || event.type === "tool_execution_update" || event.type === "tool_execution_end") {
    return messages.some(message => message.role === "toolResult" && message.toolCallId === event.toolCallId);
  }
  if ((event.type === "message_start" || event.type === "message_update" || event.type === "message_end")
    && event.message.role === "assistant" && event.message.timestamp != null) {
    const matched = messages.filter(message => message.role === "assistant" && message.timestamp === event.message.timestamp);
    return matched.length === 1 && pending.some(candidate => candidate.type === "agent-event"
      && candidate.payload.agentName === info.agentName && candidate.payload.sessionId === info.sessionId
      && candidate.payload.runId === info.runId && candidate.payload.event.type === "message_end"
      && candidate.payload.event.message.role === "assistant"
      && candidate.payload.event.message.timestamp === event.message.timestamp
      && JSON.stringify(candidate.payload.event.message.content) === JSON.stringify(matched[0].content));
  }
  return false;
}

export type SessionFrame =
  | { type: "prompt-queue"; payload: PromptQueueEnvelope }
  | { type: "session-questions"; payload: QuestionsEnvelope }
  | { type: "session-approval"; payload: ApprovalEnvelope }
  | { type: "session-permission"; payload: SessionInfoView }
  | { type: "agent-event"; payload: AgentEventPayload }
  | { type: "session-stats"; payload: SessionStatsPayload }
  | { type: "session-error"; payload: SessionErrorPayload }
  | { type: "session-switched"; payload: SessionSwitchedPayload };

export interface SessionSnapshot {
  queue: PromptQueueSnapshot;
  questions: QuestionRecord[];
  questionsRevision: number;
  approvals: ApprovalRequest[];
  permissionMode: PermissionMode | null;
  activePermissionMode: PermissionMode | null;
  permissionRevision: number;
  chat: ChatState;
  load: "idle" | "loading" | "ready" | "failed";
  operation: "idle" | "stopping" | "uncertain";
  sessionId: string | null;
  model: ModelConfig | null;
  isCustomModel: boolean;
  /** 载入时补写过中断终态（强退/崩溃恢复）：提供「继续」入口。 */
  resumeAvailable: boolean;
  change: { revision: number; info: SessionInfoView } | null;
  error: { revision: number; message: string } | null;
}

/** 会话控制器只拥有前端投影。后端守卫与 JSONL 仍是运行和历史的权威。
 * 生命周期独立于视图；卸载订阅不会发送 stop_run。
 */
export class SessionController {
  private value: SessionSnapshot;
  private listeners = new Set<() => void>();
  private identity: { sessionId: string; runId?: number } | null;
  private settledRun: number | null = null;
  private awaitingRun: number | null = null;
  private sending = false;
  private creatingSession: Promise<string> | null = null;
  private pendingQueue: { text: string; delayMs: number; id: string; sendAt: number | null; imageKey: string } | null = null;
  private uncertainSend: { runId: number; key: string } | null = null;
  private runEpoch = 0;
  private loadEpoch = 0;
  private pending: SessionFrame[] = [];
  private revision = 0;
  private resolvedApprovals = new Set<string>();
  private agent: AgentDefinition;
  readonly temporary: boolean;
  private transport: SessionTransport;
  private rekey: (controller: SessionController, previous: string | null, next: string) => void;
  private delay: (ms: number) => Promise<void>;

  constructor(
    agent: AgentDefinition,
    sessionId: string | null,
    temporary: boolean,
    transport: SessionTransport,
    rekey: (controller: SessionController, previous: string | null, next: string) => void,
    delay: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)),
  ) {
    this.agent = agent;
    this.temporary = temporary;
    this.transport = transport;
    this.rekey = rekey;
    this.delay = delay;
    this.identity = sessionId ? { sessionId } : null;
    this.value = {
      queue: EMPTY_PROMPT_QUEUE, questions: [], questionsRevision: 0, approvals: [], permissionMode: null, activePermissionMode: null, permissionRevision: 0, chat: INITIAL_CHAT_STATE, load: "idle", operation: "idle", sessionId,
      model: agent.provider ?? null, isCustomModel: false, resumeAvailable: false, change: null, error: null,
    };
  }

  get agentName(): string { return this.agent.name; }
  get awaitingIdentity(): boolean { return this.value.chat.running && this.identity === null; }
  get observed(): boolean { return this.listeners.size > 0; }
  get evictable(): boolean {
    return !this.observed && !this.sending && !this.creatingSession && !this.value.chat.running
      && this.value.operation === "idle" && this.value.load !== "loading";
  }
  getSnapshot = (): SessionSnapshot => this.value;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  updateAgent(agent: AgentDefinition): void {
    this.agent = agent;
    if (!this.value.isCustomModel && this.value.model !== agent.provider) this.patch({ model: agent.provider ?? null });
  }

  private patch(next: Partial<SessionSnapshot>): void {
    this.value = { ...this.value, ...next };
    this.listeners.forEach(listener => listener());
  }
  private dispatch(action: ChatAction): void { this.patch({ chat: chatReducer(this.value.chat, action) }); }
  private fail(error: unknown): void {
    this.patch({ error: { revision: ++this.revision, message: formatRuntimeError(error) } });
  }
  requireSessionId(): string {
    if (!this.identity) throw new Error("Session identity is not ready yet. Try again in a moment.");
    return this.identity.sessionId;
  }

  async answerQuestion(questionId: string, answer: QuestionAnswer): Promise<void> {
    const payload = await this.transport.invoke("answer_question", {
      agentName: this.agent.name, sessionId: this.requireSessionId(), questionId, answer,
    });
    this.receive({ type: "session-questions", payload });
  }

  async answerApproval(approval: ApprovalRequest, decision: ApprovalDecision): Promise<void> {
    await this.transport.invoke("answer_approval", { agentName: this.agent.name, sessionId: this.requireSessionId(),
      runId: approval.owner.runId, approvalId: approval.approvalId, decision });
    this.receive({ type: "session-approval", payload: { ...approval.owner, approvalId: approval.approvalId, request: null } });
  }

  async setPermissionMode(mode: PermissionMode | null, confirmFullAccess = false): Promise<void> {
    const sessionId = await this.ensureSession();
    const info = await this.transport.invoke("set_session_permission_mode", { agentName: this.agent.name, sessionId, mode, confirmFullAccess });
    this.receive({ type: "session-permission", payload: info });
  }

  /** Share creation between the browser and the first prompt. */
  async ensureSession(): Promise<string> {
    if (this.identity) return this.identity.sessionId;
    if (!this.creatingSession) {
      this.creatingSession = (async () => {
        const info = this.temporary
          ? await this.transport.invoke("open_workbench_session", { agentName: this.agent.name })
          : await this.transport.invoke("create_session", { agentName: this.agent.name });
        if (info.agentName !== this.agent.name || !info.sessionId || info.running) throw new Error("Unable to establish an idle session");
        this.adopt({ ...info, model: undefined }, true);
        return info.sessionId;
      })().finally(() => { this.creatingSession = null; });
    }
    return this.creatingSession;
  }

  private adopt(info: SessionInfoView, announce: boolean): void {
    const previous = this.value.sessionId;
    this.identity = { sessionId: info.sessionId, runId: info.runId };
    this.rekey(this, previous, info.sessionId);
    this.patch({
      sessionId: info.sessionId,
      resumeAvailable: Boolean(info.resumeAvailable),
      ...(info.model !== undefined ? { model: info.model ?? this.agent.provider ?? null, isCustomModel: Boolean(info.isCustomModel) } : {}),
      ...(info.permissionRevision !== undefined && info.permissionRevision >= this.value.permissionRevision
        ? { permissionMode: info.permissionMode ?? null, activePermissionMode: info.activePermissionMode ?? null, permissionRevision: info.permissionRevision } : {}),
      ...(announce ? { change: { revision: ++this.revision, info } } : {}),
    });
  }

  private accept(meta: SessionEventMeta): boolean {
    if (!eventMatchesRun(meta, this.agent.name, this.identity, this.settledRun)) return false;
    if (this.awaitingRun !== null) {
      if (meta.runId <= this.awaitingRun) return false;
      this.awaitingRun = null;
      this.settledRun = null;
    }
    if (!this.identity) {
      if (!this.awaitingIdentity) return false;
      this.adopt({ agentName: this.agent.name, sessionId: meta.sessionId,
        temporary: this.temporary, running: true, runId: meta.runId }, true);
    } else {
      if (meta.runId > (this.identity.runId ?? 0)) this.settledRun = null;
      this.identity = { sessionId: meta.sessionId, runId: Math.max(this.identity.runId ?? 0, meta.runId) };
    }
    if (this.uncertainSend && meta.runId > this.uncertainSend.runId) {
      this.uncertainSend = null;
      this.patch({ error: null, operation: this.value.operation === "stopping" ? "stopping" : "idle" });
    }
    return true;
  }

  receive(frame: SessionFrame): void {
    if (this.value.load === "idle" || this.value.load === "loading") {
      this.pending.push(frame);
      return;
    }
    if (this.value.load === "failed") return;
    this.apply(frame);
  }

  private apply(frame: SessionFrame): void {
    if (frame.type === "session-permission") {
      const info = frame.payload;
      if (info.agentName === this.agent.name && info.sessionId === this.value.sessionId
        && (info.permissionRevision ?? 0) >= this.value.permissionRevision) {
        this.patch({ permissionMode: info.permissionMode ?? null, activePermissionMode: info.activePermissionMode ?? null, permissionRevision: info.permissionRevision ?? 0 });
      }
      return;
    }
    if (frame.type === "session-approval") {
      const payload = frame.payload;
      if (payload.agentName !== this.agent.name || payload.sessionId !== this.value.sessionId) return;
      if (payload.request === null) {
        this.resolvedApprovals.add(payload.approvalId);
        this.patch({ approvals: this.value.approvals.filter(item => item.approvalId !== payload.approvalId) });
      } else if (payload.request.approvalId === payload.approvalId
        && payload.request.owner.agentName === payload.agentName && payload.request.owner.sessionId === payload.sessionId
        && payload.request.owner.runId === payload.runId
        && !this.resolvedApprovals.has(payload.approvalId) && this.accept(payload)) {
        this.patch({ approvals: [...this.value.approvals.filter(item => item.approvalId !== payload.approvalId), payload.request] });
      }
      return;
    }
    if (frame.type === "session-questions") {
      const { agentName, sessionId, questions, revision } = frame.payload;
      if (agentName === this.agent.name && sessionId === this.value.sessionId && revision >= this.value.questionsRevision)
        this.patch({ questions, questionsRevision: revision });
      return;
    }
    if (frame.type === "prompt-queue") {
      const { agentName, sessionId, queue } = frame.payload;
      // 队列有自己的版本：当前 run 已结束也可取消/排队，不能走 settledRun 过滤。
      if (agentName === this.agent.name && sessionId === this.value.sessionId
        && queue.revision >= this.value.queue.revision) this.patch({ queue });
      return;
    }
    if (frame.type === "agent-event") {
      const meta = frame.payload;
      const event = meta.event;
      const accepted = this.accept(meta);
      // 完成帧可补回漏掉的正文，但只能补当前已结算的 run。
      const recovery = !accepted && event.type === "agent_end" && Boolean(event.messages?.length)
        && this.awaitingRun === null && this.settledRun === meta.runId
        && this.identity?.sessionId === meta.sessionId && this.identity.runId === meta.runId;
      if (!accepted && !recovery) return;
      if (event.type === "agent_end") {
        this.settledRun = meta?.runId ?? this.identity?.runId ?? null;
        this.patch({ operation: "idle", approvals: [], activePermissionMode: null });
      }
      this.dispatch({ type: "event", event, key: createEntryKey("event") });
    } else if (frame.type === "session-stats") {
      const meta = frame.payload;
      if (this.accept(meta)) this.dispatch({ type: "stats", stats: meta.stats });
    } else if (frame.type === "session-switched") {
      const payload = frame.payload;
      if (!this.accept(payload)) return;
      this.adopt({ agentName: this.agent.name, sessionId: payload.toSessionId,
        runId: payload.runId, temporary: this.temporary, running: true }, true);
      // 只刷新会话信息；压缩后的时间线由 compaction_end 更新。
      void this.refreshInfo();
    } else if (this.accept(frame.payload)) {
      this.fail(frame.payload.message);
    }
  }

  private sessionInfo(timeoutMessage: string) {
    return withTimeout(
      this.transport.invoke("session_info", {
        agentName: this.agent.name,
        sessionId: this.requireSessionId(),
      }),
      SESSION_INFO_TIMEOUT_MS,
      timeoutMessage,
    );
  }

  private async refreshInfo(): Promise<void> {
    const id = this.requireSessionId();
    const epoch = this.runEpoch;
    try {
      const info = await this.sessionInfo("Timed out refreshing session state");
      if (info && this.identity?.sessionId === id && this.runEpoch === epoch
        && (info.runId ?? 0) >= (this.identity.runId ?? 0)) this.adopt(info, true);
    } catch (error) { if (this.identity?.sessionId === id && this.runEpoch === epoch) this.fail(error); }
  }

  /** 先订阅，再取快照；加载期间的所有事件按到达顺序合并。 */
  async hydrate(): Promise<void> {
    const epoch = ++this.loadEpoch;
    const id = this.value.sessionId;
    let snapshotCoverage: { messages: MessageView[]; info: SessionInfoView } | null = null;
    this.patch({ load: "loading", error: null });
    if (!id) {
      this.dispatch({ type: "hydrate", messages: [], stats: null, running: false });
      this.patch({ load: "ready" });
    } else {
      const args = { agentName: this.agent.name, sessionId: id };
      try {
        const snapshot = await withTimeout(
          this.transport.invoke("open_session", args),
          HYDRATE_TIMEOUT_MS,
          "Timed out loading session",
        );
        if (epoch !== this.loadEpoch) return;
        const info = snapshot.info;
        const identityValid = info !== null && info.agentName === this.agent.name && info.sessionId === id;
        if (!identityValid) {
          this.pending = [];
          this.patch({ load: "failed" });
          this.fail("Could not confirm the current session identity. Go back and try again.");
          return;
        }
        snapshotCoverage = { messages: snapshot.messages, info };
        this.patch({ queue: snapshot.queue ?? EMPTY_PROMPT_QUEUE, questions: snapshot.questions ?? [], questionsRevision: snapshot.questionsRevision ?? 0, approvals: snapshot.approvals ?? [],
          permissionMode: info.permissionMode ?? null, activePermissionMode: info.activePermissionMode ?? null, permissionRevision: info.permissionRevision ?? 0 });
        const knownRun = this.identity?.runId ?? 0;
        const stale = (info.runId ?? 0) < knownRun;
        if (!stale) {
          this.adopt(info, false);
          this.settledRun = info.running ? null : (info.runId ?? null);
        }
        // 新快照是 JSONL 的权威；现有 transient 消息由 reducer 合并。
        const previous = this.value.chat;
        this.patch({ chat: { ...previous, stats: null, liveEventSeen: false } });
        this.dispatch({
          type: "hydrate",
          messages: snapshot.messages,
          stats: snapshot.stats,
          running: this.uncertainSend ? true : stale ? previous.running : info.running,
        });
        const unresolved = this.uncertainSend;
        const confirmedPrompt = unresolved && this.value.chat.entries.some(entry =>
          entry.key === unresolved.key && !entry.transient);
        if (unresolved && (confirmedPrompt || (info.running && (info.runId ?? 0) > unresolved.runId))) {
          this.uncertainSend = null;
          if (this.value.operation === "uncertain") this.patch({ operation: "idle" });
          this.dispatch({ type: "running", running: stale ? previous.running : info.running });
        }
        this.patch({ load: "ready" });
      } catch (error) {
        if (epoch !== this.loadEpoch) return;
        this.pending = [];
        this.patch({ load: "failed" });
        this.fail(error);
        return;
      }
    }
    const pending = this.pending;
    this.pending = [];
    pending.forEach(frame => {
      if (!snapshotCoverage || !snapshotCoversFrame(frame, snapshotCoverage.messages, snapshotCoverage.info, pending)) this.apply(frame);
    });
  }

  async send(text: string, images: UserImage[] = []): Promise<boolean> {
    return this.deliver(text, images, (requestedSession, prompt, model) =>
      this.transport.invoke("send_prompt", { agentName: this.agent.name,
        sessionId: requestedSession, prompt, model, ...(images.length ? { images } : {}) }));
  }

  /** 「继续」被强退中断的会话：固定提示词走 resume_session，后端校验
   *  resume_available（会话未打开或没有中断终态都会被拒绝）。
   *  文案必须与宿主 `pipi-core/src/runtime/execution.rs` 的 `RESUME_PROMPT`
   *  完全一致 —— 前端乐观渲染与后端落盘的是同一条用户消息。 */
  async resume(): Promise<boolean> {
    if (!this.identity?.sessionId || this.value.load !== "ready" || this.sending) return false;
    return this.deliver(RESUME_PROMPT, [], (requestedSession) =>
      this.transport.invoke("resume_session", { agentName: this.agent.name, sessionId: requestedSession }));
  }

  private async deliver(
    text: string,
    images: UserImage[],
    request: (requestedSession: string, prompt: string, model: ModelConfig | null) => Promise<SessionInfoView>,
  ): Promise<boolean> {
    text = text.trim();
    if ((!text && !images.length) || this.value.load !== "ready" || this.sending || this.uncertainSend) return false;
    if (this.value.chat.running || this.value.queue.messages.length) return this.enqueue(text, 0, images);
    this.sending = true;
    // 先取得稳定身份：响应丢失后仍能查到同一条会话，且不会误认其他窗口的运行。
    if (!this.identity) {
      try {
        await this.ensureSession();
      } catch (error) { this.sending = false; throw error; }
    }
    const baseline = this.identity?.runId ?? 0;
    const requestedSession = this.requireSessionId();
    const key = createEntryKey("user");
    ++this.runEpoch;
    this.awaitingRun = baseline;
    this.settledRun = null;
    this.dispatch({ type: "submit_user", key, text, images });
    try {
      const info = await request(requestedSession, text, this.value.isCustomModel ? this.value.model : null);
      if (!info || info.agentName !== this.agent.name || info.sessionId !== requestedSession
        || !Number.isSafeInteger(info.runId)) {
        throw new CommandTransportError("Invalid send response identity");
      }
      // send_prompt 的响应是 run id 的权威；事件（AgentStart）可能还没到。
      // 不更新的话，用户立刻点停止会带着上一轮的 run id，被后端当成迟到
      // 请求 no-op。取 max，避免压缩重键或迟到响应把身份回退。
      if (this.identity?.sessionId === requestedSession) {
        this.identity = {
          ...this.identity,
          runId: Math.max(this.identity.runId ?? 0, info.runId ?? 0),
        };
      }
      // 压缩可能已通过事件切换身份，迟到的响应只补模型元信息。
      if (info.model !== undefined) {
        this.patch({ model: info.model ?? this.agent.provider ?? null, isCustomModel: Boolean(info.isCustomModel) });
      }
      return true;
    } catch (error) {
      if (!(error instanceof CommandTransportError)) {
        // 命令明确拒绝时保留草稿；其他客户端刚启动的运行不能被这次回滚清除。
        this.dispatch({ type: "reject_user", key,
          running: (this.identity?.runId ?? 0) > baseline && this.value.chat.running });
        this.awaitingRun = null;
        throw error;
      }
      // 帧可能先于传输失败到达；已观察到的新 run 不应被回滚。
      if ((this.identity?.runId ?? 0) > baseline) return true;
      this.uncertainSend = { runId: baseline, key };
      this.patch({ operation: "uncertain" });
      try {
        const info = await this.sessionInfo("Timed out confirming the send result");
        if (info?.agentName === this.agent.name && info.sessionId === this.value.sessionId
          && (info.runId ?? 0) > baseline) {
          await this.hydrate();
          if (!this.uncertainSend) return true;
        }
      } catch { /* 查询失败不代表原请求失败；继续保留消息和停止入口。 */ }
      if (!this.uncertainSend) return true;
      this.fail("The connection dropped before delivery was confirmed. Your message is preserved and will not be resent automatically; it will sync when the connection recovers, or you can click Stop.");
      return false;
    } finally { this.sending = false; }
  }

  async stop(): Promise<void> {
    if (!this.value.chat.running || this.value.operation === "stopping") return;
    const epoch = this.runEpoch;
    const uncertain = this.value.operation === "uncertain";
    this.patch({ operation: "stopping" });
    try {
      await withTimeout(
        this.transport.invoke("stop_run", {
          agentName: this.agent.name,
          sessionId: this.requireSessionId(),
          // uncertain 时没有权威 run id：省略前置条件，让用户仍能停止未知运行。
          runId: uncertain ? null : (this.identity?.runId ?? null),
        }),
        STOP_TIMEOUT_MS,
        "Timed out stopping the run",
      );
      for (let attempt = 0; attempt <= 50; attempt++) {
        if (epoch !== this.runEpoch || this.getSnapshot().operation !== "stopping") return;
        const info = await this.sessionInfo("Timed out confirming the stopped session");
        if (epoch !== this.runEpoch || this.getSnapshot().operation !== "stopping") return;
        if (!info || info.agentName !== this.agent.name || info.sessionId !== this.value.sessionId) {
          throw new Error("Unable to confirm the stopped session");
        }
        if (!info.running) {
          await this.hydrate();
          if (epoch !== this.runEpoch) return;
          if (this.value.load !== "ready") throw new Error("Unable to synchronize the stopped session");
          // 查询与水合之间可能出现新 run；停止旧 run 不能把新 run 标成完成。
          if (!this.uncertainSend && this.value.chat.running
            && (this.identity?.runId ?? 0) > (info.runId ?? 0)) {
            this.patch({ operation: "idle" });
            return;
          }
          if (this.uncertainSend) this.dispatch({ type: "reject_user", key: this.uncertainSend.key });
          this.uncertainSend = null;
          this.awaitingRun = null;
          this.settledRun = this.identity?.runId ?? this.settledRun;
          this.dispatch({ type: "event", event: { type: "agent_end" }, key: createEntryKey("stop") });
          this.patch({ operation: "idle" });
          return;
        }
        if (attempt === 50) throw new Error("The stop request was sent but the backend is still running. Try again in a moment.");
        await this.delay(100);
      }
    } catch (error) {
      if (epoch === this.runEpoch) { this.patch({ operation: this.uncertainSend ? "uncertain" : "idle" }); this.fail(error); }
    }
  }

  /** 引导只影响当前运行；普通发送和排队都不会隐式进入 steering。 */
  async steer(text: string, images: UserImage[] = []): Promise<boolean> {
    text = text.trim();
    if ((!text && !images.length) || this.value.load !== "ready" || !this.value.chat.running || this.sending || this.uncertainSend) return false;
    this.sending = true;
    try {
      await this.transport.invoke("steer", { agentName: this.agent.name, sessionId: this.requireSessionId(), message: text, ...(images.length ? { images } : {}) });
      return true;
    } finally { this.sending = false; }
  }

  async enqueue(text: string, delayMs = 0, images: UserImage[] = []): Promise<boolean> {
    text = text.trim();
    if ((!text && !images.length) || this.value.load !== "ready" || this.sending || this.uncertainSend) return false;
    if (!Number.isSafeInteger(delayMs) || delayMs < 0 || delayMs > 30 * 86400000) throw new Error("Delay must be between 0 and 30 days");
    this.sending = true;
    try {
      if (!this.identity) {
        await this.ensureSession();
      }
      if (!this.value.chat.running && this.value.isCustomModel) await this.setModel(true, this.value.model);
      const previous = this.pendingQueue;
      const imageKey = JSON.stringify(images);
      const request = previous?.text === text && previous.delayMs === delayMs && previous.imageKey === imageKey ? previous
        : { text, delayMs, imageKey, id: createEntryKey(`queued-${Date.now().toString(36)}`), sendAt: delayMs ? Date.now() + delayMs : null };
      this.pendingQueue = request;
      const payload = await this.transport.invoke("queue_prompt", {
        agentName: this.agent.name, sessionId: this.requireSessionId(), messageId: request.id,
        message: text, sendAt: request.sendAt, ...(images.length ? { images } : {}),
      });
      this.receive({ type: "prompt-queue", payload });
      this.pendingQueue = null;
      return true;
    } catch (error) {
      if (!(error instanceof CommandTransportError)) this.pendingQueue = null;
      throw error;
    } finally { this.sending = false; }
  }

  async cancelQueued(id: string): Promise<void> {
    const payload = await this.transport.invoke("cancel_queued_prompt", {
      agentName: this.agent.name, sessionId: this.requireSessionId(), messageId: id,
    });
    if (this.pendingQueue?.id === id) this.pendingQueue = null;
    this.receive({ type: "prompt-queue", payload });
  }
  async pauseQueue(paused: boolean): Promise<void> {
    const payload = await this.transport.invoke("set_prompt_queue_paused", {
      agentName: this.agent.name, sessionId: this.requireSessionId(), paused,
    });
    this.receive({ type: "prompt-queue", payload });
  }

  async compact(mode: "summary" | "edit" = "summary"): Promise<void> {
    if (this.uncertainSend) throw new Error("Please confirm or stop the pending run first");
    await this.transport.invoke("compact_now", {
      agentName: this.agent.name,
      sessionId: this.requireSessionId(),
      mode,
    });
  }
  async fork(): Promise<void> {
    if (this.value.load !== "ready" || this.value.chat.running) return;
    const info = await this.transport.invoke("fork_session", {
      agentName: this.agent.name, sessionId: this.requireSessionId(), upToEntryId: null,
    });
    this.adopt(info, true);
    this.settledRun = null;
    this.patch({ chat: INITIAL_CHAT_STATE, queue: EMPTY_PROMPT_QUEUE });
    await this.hydrate();
  }
  async setModel(isCustom: boolean, model: ModelConfig | null): Promise<void> {
    if (this.identity) await this.transport.invoke("set_session_model", {
      agentName: this.agent.name, sessionId: this.identity.sessionId, model: isCustom ? model : null,
    });
    this.patch({ model: isCustom ? model : this.agent.provider ?? null, isCustomModel: isCustom });
  }

  async setReasoningEffort(effort: ReasoningEffort | null): Promise<void> {
    if (this.value.load !== "ready" || this.value.chat.running || this.sending || this.value.operation !== "idle") {
      throw new Error("Wait until the session is idle before changing reasoning effort");
    }
    if (!this.value.model) throw new Error("Select a model before changing reasoning effort");
    await this.setModel(true, { ...this.value.model, reasoningEffort: effort });
  }
}
