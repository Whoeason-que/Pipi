/** 系统通知只允许导航到同一个 Pipi 里的会话，不接受服务端提供的任意 URL。 */
export interface NotificationEnvelope {
  agentName: string;
  sessionId: string;
  runId: number;
  id: string;
  kind: "completed" | "failed";
  title: string;
  body: string;
  automationId?: string;
  automationName?: string;
  automationRunId?: string;
}

export type NotificationTarget =
  | { agentName: string; sessionId: string }
  | { agentName: string; automationId: string; automationRunId?: string };

const AUTOMATION_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function notificationTarget(value: unknown): NotificationTarget | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  if (typeof data.agentName !== "string" || !data.agentName || data.agentName.length > 200) return null;
  if (typeof data.automationId === "string" && AUTOMATION_ID_RE.test(data.automationId)) {
    const automationRunId =
      typeof data.automationRunId === "string" && AUTOMATION_ID_RE.test(data.automationRunId)
        ? data.automationRunId
        : undefined;
    return automationRunId
      ? { agentName: data.agentName, automationId: data.automationId, automationRunId }
      : { agentName: data.agentName, automationId: data.automationId };
  }
  if (typeof data.sessionId === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(data.sessionId)) {
    return { agentName: data.agentName, sessionId: data.sessionId };
  }
  return null;
}

export function notificationTargetFromUrl(url: URL): NotificationTarget | null {
  return notificationTarget({
    agentName: url.searchParams.get("notificationAgent"),
    sessionId: url.searchParams.get("notificationSession"),
    automationId: url.searchParams.get("notificationAutomation"),
    automationRunId: url.searchParams.get("notificationRun"),
  });
}

export function decodeApplicationServerKey(value: string): Uint8Array<ArrayBuffer> {
  const text = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(text, character => character.charCodeAt(0));
}
