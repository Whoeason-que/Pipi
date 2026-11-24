import type { SessionEventMeta } from "./types.ts";

export function eventMatchesSession(
  meta: SessionEventMeta,
  agentName: string,
  identity: { sessionId: string; runId?: number } | null,
): boolean {
  if (meta.agentName !== agentName) return false;
  if (!identity) return true;
  if (meta.sessionId !== identity.sessionId) return false;
  return identity.runId == null || meta.runId >= identity.runId;
}

export function eventMatchesRun(
  meta: SessionEventMeta,
  agentName: string,
  identity: { sessionId: string; runId?: number } | null,
  settledRunId: number | null,
  ignoreEvents = false,
): boolean {
  if (ignoreEvents || !eventMatchesSession(meta, agentName, identity)) return false;
  if (identity?.runId != null && meta.runId < identity.runId) return false;
  return meta.runId !== settledRunId;
}

