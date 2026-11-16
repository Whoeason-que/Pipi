import type { Translate } from "../app/navigation";
import type { AutomationDefinition, AutomationStep, AutomationView } from "./types";

export function scheduleSummary(
  definition: AutomationDefinition,
  t: Translate,
): string {
  const trigger = definition.trigger;
  if (trigger.kind !== "schedule") return t("automation.manual");
  switch (trigger.preset) {
    case "interval":
      return t("automation.everyMinutes", { minutes: trigger.minutes ?? 0 });
    case "daily":
      return `${t("automation.daily")} ${trigger.time ?? "09:00"}`;
    case "weekly": {
      const labels = t("automation.weekdayShort").split(",");
      const days = (trigger.weekdays ?? [])
        .map(day => labels[day - 1]?.trim() ?? "")
        .filter(Boolean)
        .join(" ");
      return `${t("automation.weekly")} ${days} ${trigger.time ?? "09:00"}`.trim();
    }
    default:
      return t("automation.manual");
  }
}

export function nextRunText(view: AutomationView, t: Translate): string {
  if (!view.nextRunAtMs) return t("automation.notScheduled");
  if (view.nextRunAtMs <= Date.now()) return t("automation.dueNow");
  return t("automation.nextRun", { time: formatDateTime(view.nextRunAtMs) });
}

export function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return "—";
  if (ms < 1_000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1_000);
  return `${minutes}m ${seconds}s`;
}

export function stepSummary(step: AutomationStep): string {
  const body = step.type === "agent" ? step.prompt ?? "" : step.command ?? "";
  const firstLine = body.split("\n").find(line => line.trim()) ?? "";
  return firstLine.trim() || (step.type === "agent" ? "Agent" : "Shell");
}

/** 结构比较用：对象键排序，避免「同一语义、不同插入顺序」被判成未保存。 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>)
      .filter(key => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map(key => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}
