import { readStored, writeStored } from "../../storage.ts";

/** 最近访问按 Agent 归属：同一 Agent 的多条会话共享，换会话不会失去入口。 */
export interface BrowserVisit {
  url: string;
  title: string;
  lastVisitedAt: number;
}

interface VisitStore {
  [agent: string]: BrowserVisit[];
}

const STORAGE_KEY = "pipi-browser-visits-v1";
const MAX_VISITS = 20;
const MAX_AGENTS = 50;
const MAX_URL = 8192;
const MAX_TITLE = 300;

export function isTrackableBrowserUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

export function browserHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function normalizeVisit(value: unknown): BrowserVisit | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Partial<BrowserVisit>;
  if (
    typeof record.url !== "string" ||
    record.url.length > MAX_URL ||
    !isTrackableBrowserUrl(record.url)
  ) {
    return null;
  }
  if (typeof record.title !== "string") return null;
  if (
    typeof record.lastVisitedAt !== "number" ||
    !Number.isFinite(record.lastVisitedAt)
  ) {
    return null;
  }
  return {
    url: record.url,
    title: record.title.slice(0, MAX_TITLE),
    lastVisitedAt: record.lastVisitedAt,
  };
}

function readStore(): VisitStore {
  try {
    const parsed: unknown = JSON.parse(readStored(STORAGE_KEY, "{}"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const store: VisitStore = {};
    for (const [agent, visits] of Object.entries(parsed)) {
      if (!agent || !Array.isArray(visits)) continue;
      const valid = visits
        .map(normalizeVisit)
        .filter((visit): visit is BrowserVisit => visit !== null);
      if (valid.length) store[agent] = sortVisits(valid);
    }
    return store;
  } catch {
    return {};
  }
}

function writeStore(store: VisitStore): void {
  const agents = Object.keys(store).slice(-MAX_AGENTS);
  const capped: VisitStore = {};
  for (const agent of agents) capped[agent] = store[agent];
  writeStored(STORAGE_KEY, JSON.stringify(capped));
}

function sortVisits(visits: BrowserVisit[]): BrowserVisit[] {
  return [...visits]
    .sort((left, right) => right.lastVisitedAt - left.lastVisitedAt)
    .slice(0, MAX_VISITS);
}

export function readBrowserVisits(agent: string): BrowserVisit[] {
  if (!agent) return [];
  return readStore()[agent] ?? [];
}

export function recordBrowserVisit(
  agent: string,
  url: string,
  title: string,
  at = Date.now(),
): BrowserVisit[] {
  if (!agent || !isTrackableBrowserUrl(url)) return readBrowserVisits(agent);
  const store = readStore();
  const current = store[agent] ?? [];
  const visit: BrowserVisit = {
    url,
    title: title.slice(0, MAX_TITLE),
    lastVisitedAt: at,
  };
  const next = sortVisits([visit, ...current.filter((entry) => entry.url !== url)]);
  store[agent] = next;
  writeStore(store);
  return next;
}

export function removeBrowserVisit(agent: string, url: string): BrowserVisit[] {
  const store = readStore();
  const next = (store[agent] ?? []).filter((visit) => visit.url !== url);
  if (next.length) store[agent] = next;
  else delete store[agent];
  writeStore(store);
  return next;
}
