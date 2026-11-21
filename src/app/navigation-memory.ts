import type { AppView } from "./navigation.ts";
import type { AgentDefinition } from "../types.ts";
import type { SessionController } from "../session-controller.ts";

type AgentView = Extract<AppView, { kind: "home" | "agent" | "workbench" | "chat" }>;
type Entry = { view: AgentView; controller?: SessionController };

/** 记住 Agent 分区最后的页面；临时表单与设置不覆盖它。 */
export class NavigationMemory {
  private entry: Entry | null = null;

  remember(view: AppView): void {
    if (view.kind !== "home" && view.kind !== "agent" && view.kind !== "workbench" && view.kind !== "chat") return;
    const previous = this.entry;
    const sameChat = view.kind === "chat" && previous?.view.kind === "chat"
      && previous.view.agentName === view.agentName && previous.view.sessionId === view.sessionId;
    this.entry = { view, controller: sameChat ? previous.controller : undefined };
  }

  restore(visibleAgents: AgentDefinition[]): AgentView {
    const view = this.entry?.view;
    if (!view || ("agentName" in view && !visibleAgents.some(agent => agent.name === view.agentName))) {
      return { kind: "home" };
    }
    return view;
  }

  bindController(agentName: string, sessionId: string | null, controller: SessionController): void {
    const entry = this.entry;
    if (entry?.view.kind === "chat" && entry.view.agentName === agentName && entry.view.sessionId === sessionId) {
      entry.controller = controller;
    }
  }

  controllerFor(agentName: string, sessionId: string | null): SessionController | undefined {
    const entry = this.entry;
    if (entry?.view.kind === "chat" && entry.view.agentName === agentName && entry.view.sessionId === sessionId) return entry.controller;
    return undefined;
  }

  unbindDraft(agentName: string): void {
    const entry = this.entry;
    if (entry?.view.kind === "chat" && entry.view.agentName === agentName && entry.view.sessionId === null) entry.controller = undefined;
  }

  rekey(agentName: string, previous: string | null, next: string, controller: SessionController): boolean {
    const entry = this.entry;
    if (!entry) return false;
    const view = entry.view;
    if (view.kind !== "chat" || view.agentName !== agentName || view.sessionId !== previous) return false;
    // 两个未落盘的新会话都可能是 null，只能更新拥有该控制器的那一个。
    if (previous === null && entry.controller !== controller) return false;
    entry.view = { ...view, sessionId: next };
    entry.controller = controller;
    return true;
  }

  forgetSession(agentName: string, sessionId: string): void {
    const entry = this.entry;
    if (entry?.view.kind === "chat" && entry.view.agentName === agentName && entry.view.sessionId === sessionId) {
      entry.view = { kind: "agent", agentName };
      entry.controller = undefined;
    }
  }

  forgetAgent(agentName: string): void {
    if (this.entry && "agentName" in this.entry.view && this.entry.view.agentName === agentName) {
      this.entry = null;
    }
  }
}
