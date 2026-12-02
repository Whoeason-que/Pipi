/** 自动化任务的 wire 类型（与 Rust `pipi_protocol::automation` 对齐）。 */

export type AutomationTriggerKind = "manual" | "schedule";
export type SchedulePreset = "interval" | "daily" | "weekly";

export interface AutomationTrigger {
  kind: AutomationTriggerKind;
  preset?: SchedulePreset;
  minutes?: number;
  /** `HH:MM`，daily / weekly 使用。 */
  time?: string;
  /** 1=周一 .. 7=周日，weekly 使用。 */
  weekdays?: number[];
}

export type AutomationStepKind = "agent" | "shell";

export interface AutomationStep {
  id: string;
  type: AutomationStepKind;
  name: string;
  prompt?: string;
  command?: string;
  timeoutSeconds: number;
  continueOnError: boolean;
  maxSubagents?: number;
}

export type AutomationNotifyOn = "never" | "failure" | "always";

export interface AutomationDefinition {
  version: 1;
  id: string;
  name: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  steps: AutomationStep[];
  notifyOn: AutomationNotifyOn;
}

export type AutomationRunStatus = "running" | "succeeded" | "failed" | "cancelled";
export type AutomationStepStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "skipped";

export interface AutomationRunStep {
  id: string;
  type: AutomationStepKind;
  name: string;
  status: AutomationStepStatus;
  startedAtMs?: number;
  durationMs?: number;
  output?: string;
  progress?: string;
  error?: string;
}

export interface AutomationRun {
  id: string;
  automationId: string;
  trigger: "manual" | "schedule";
  status: AutomationRunStatus;
  startedAtMs: number;
  finishedAtMs?: number;
  durationMs?: number;
  sessionId?: string;
  steps: AutomationRunStep[];
  error?: string;
}

export interface AutomationView {
  agentName: string;
  id: string;
  definition?: AutomationDefinition;
  revision?: string;
  error?: string;
  running: boolean;
  lastRun?: AutomationRun;
  nextRunAtMs?: number;
}

export interface AutomationReadView {
  definition: AutomationDefinition;
  revision: string;
}

export interface AutomationRevisionView {
  revision: string;
}
