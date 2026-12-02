// dev mock 的自动化仿真：定义、运行记录、定时步骤与停止。
import type { AutomationDefinition, AutomationRun, AutomationView } from "../automation/types";

export const demoAutomationKey = (agentName: string, id: string) => `${agentName}\u0000${id}`;
let demoAutomationRevision = 0;

export function nextAutomationRevision(): number {
  demoAutomationRevision += 1;
  return demoAutomationRevision;
}
export const demoAutomationStore = new Map<string, { definition: AutomationDefinition; revision: string }>();
export const demoAutomationRuns = new Map<string, AutomationRun[]>();
export const demoAutomationRunning = new Set<string>();
export const demoAutomationTimers = new Map<string, number[]>();

export function demoNextRun(definition: AutomationDefinition): number | undefined {
  if (!definition.enabled || definition.trigger.kind !== "schedule") return undefined;
  if (definition.trigger.preset === "interval") {
    return Date.now() + (definition.trigger.minutes ?? 60) * 60_000;
  }
  const [hour, minute] = (definition.trigger.time ?? "09:00").split(":").map(Number);
  const next = new Date();
  next.setHours(hour || 0, minute || 0, 0, 0);
  if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
  return next.getTime();
}

export function demoAutomationViews(agentName?: string | null): AutomationView[] {
  return [...demoAutomationStore.entries()]
    .filter(([key]) => !agentName || key.startsWith(`${agentName}\u0000`))
    .map(([key, entry]) => {
      const [agent, id] = key.split("\u0000");
      const runs = demoAutomationRuns.get(key) ?? [];
      return {
        agentName: agent,
        id,
        definition: structuredClone(entry.definition),
        revision: entry.revision,
        running: demoAutomationRunning.has(key),
        lastRun: runs[0] ? structuredClone(runs[0]) : undefined,
        nextRunAtMs: demoNextRun(entry.definition),
      };
    })
    .sort((left, right) => left.agentName.localeCompare(right.agentName) || left.id.localeCompare(right.id));
}

export function seedDemoAutomation(
  agentName: string,
  definition: AutomationDefinition,
  lastRun?: { status: AutomationRun["status"]; output: string },
) {
  const key = demoAutomationKey(agentName, definition.id);
  const revision = `demo-r${nextAutomationRevision()}`;
  demoAutomationStore.set(key, { definition: structuredClone(definition), revision });
  if (lastRun) {
    const startedAtMs = Date.now() - 47 * 60_000;
    demoAutomationRuns.set(key, [{
      id: `demo-run-${demoAutomationRevision}`,
      automationId: definition.id,
      trigger: "schedule",
      status: lastRun.status,
      startedAtMs,
      finishedAtMs: startedAtMs + 42_000,
      durationMs: 42_000,
      steps: definition.steps.map(step => ({
        id: step.id,
        type: step.type,
        name: step.name,
        status: "succeeded",
        startedAtMs,
        durationMs: 21_000,
        output: lastRun.output,
      })),
    }]);
  }
}

seedDemoAutomation(
  "demo-assistant",
  {
    version: 1,
    id: "daily-deps",
    name: "每日依赖体检",
    enabled: true,
    trigger: { kind: "schedule", preset: "daily", time: "09:00" },
    steps: [
      {
        id: "check",
        type: "shell",
        name: "检查锁文件",
        command: "git status --short && npm outdated || true",
        timeoutSeconds: 120,
        continueOnError: false,
      },
      {
        id: "report",
        type: "agent",
        name: "汇总报告",
        prompt: "根据下面的检查结果写一份依赖风险摘要：\n{{prev}}",
        timeoutSeconds: 600,
        continueOnError: false,
      },
    ],
    notifyOn: "failure",
  },
  { status: "succeeded", output: "npm outdated: 2 packages behind" },
);

seedDemoAutomation("demo-reviewer", {
  version: 1,
  id: "workspace-watch",
  name: "工作区变更巡检",
  enabled: false,
  trigger: { kind: "schedule", preset: "weekly", time: "18:00", weekdays: [1, 3, 5] },
  steps: [{
    id: "review",
    type: "agent",
    name: "巡检变更",
    prompt: "检查本周工作区的变更并列出风险点。",
    timeoutSeconds: 900,
    continueOnError: false,
  }],
  notifyOn: "always",
});

export function demoStartAutomationRun(agentName: string, id: string): AutomationRun {
  const key = demoAutomationKey(agentName, id);
  const entry = demoAutomationStore.get(key);
  if (!entry) throw new Error(`Automation "${id}" does not exist`);
  if (demoAutomationRunning.has(key)) throw new Error("Automation is already running");
  const startedAtMs = Date.now();
  const run: AutomationRun = {
    id: `demo-run-${startedAtMs}`,
    automationId: id,
    trigger: "manual",
    status: "running",
    startedAtMs,
    steps: entry.definition.steps.map(step => ({
      id: step.id,
      type: step.type,
      name: step.name,
      status: "pending",
    })),
  };
  demoAutomationRuns.set(key, [run, ...(demoAutomationRuns.get(key) ?? [])]);
  demoAutomationRunning.add(key);
  const timers: number[] = [];
  entry.definition.steps.forEach((_, index) => {
    timers.push(window.setTimeout(() => {
      const current = demoAutomationRuns.get(key)?.[0];
      if (!current || current.id !== run.id || current.status !== "running") return;
      current.steps[index].status = "running";
    }, 350 + index * 900));
    timers.push(window.setTimeout(() => {
      const current = demoAutomationRuns.get(key)?.[0];
      if (!current || current.id !== run.id || current.status !== "running") return;
      current.steps[index].status = "succeeded";
      current.steps[index].durationMs = 850;
      current.steps[index].output = index === 0
        ? "2 packages behind"
        : "依赖风险摘要：两个直接依赖落后一个次版本，未发现破坏性变更。";
      if (index === entry.definition.steps.length - 1) {
        current.status = "succeeded";
        current.finishedAtMs = Date.now();
        current.durationMs = current.finishedAtMs - current.startedAtMs;
        demoAutomationRunning.delete(key);
      }
    }, 1100 + index * 900));
  });
  timers.push(window.setTimeout(() => {
    if (demoAutomationRunning.has(key)) {
      const current = demoAutomationRuns.get(key)?.[0];
      if (current?.id === run.id) {
        current.status = "succeeded";
        current.finishedAtMs = Date.now();
        current.durationMs = current.finishedAtMs - current.startedAtMs;
      }
      demoAutomationRunning.delete(key);
    }
  }, 1100 + entry.definition.steps.length * 900 + 200));
  demoAutomationTimers.set(key, timers);
  return structuredClone(run);
}

export function demoStopAutomation(agentName: string, id: string) {
  const key = demoAutomationKey(agentName, id);
  for (const timer of demoAutomationTimers.get(key) ?? []) window.clearTimeout(timer);
  demoAutomationTimers.delete(key);
  demoAutomationRunning.delete(key);
  const current = demoAutomationRuns.get(key)?.[0];
  if (current?.status === "running") {
    current.status = "cancelled";
    current.finishedAtMs = Date.now();
    current.durationMs = current.finishedAtMs - current.startedAtMs;
    current.steps.forEach(step => {
      if (step.status === "running") step.status = "cancelled";
      else if (step.status === "pending") step.status = "skipped";
    });
  }
}

