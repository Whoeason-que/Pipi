import assert from "node:assert/strict";
import test from "node:test";
import {
  browserHost,
  isTrackableBrowserUrl,
  readBrowserVisits,
  recordBrowserVisit,
  removeBrowserVisit,
} from "../src/chat/browser/visits.ts";

const storage = new Map<string, string>();
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, String(value)); },
    removeItem: (key: string) => { storage.delete(key); },
    clear: () => storage.clear(),
  },
});
test.after(() => {
  if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

test("only HTTP(S) pages with a host are trackable", () => {
  assert.equal(isTrackableBrowserUrl("https://example.com/docs"), true);
  assert.equal(isTrackableBrowserUrl("http://localhost:5173"), true);
  assert.equal(isTrackableBrowserUrl("file:///etc/passwd"), false);
  assert.equal(isTrackableBrowserUrl("javascript:alert(1)"), false);
  assert.equal(isTrackableBrowserUrl("not a url"), false);
  assert.equal(browserHost("https://example.com:8443/docs"), "example.com:8443");
});

test("visits are deduplicated, newest first, and isolated per agent", () => {
  storage.clear();
  recordBrowserVisit("agent-a", "https://example.com/one", "One", 1000);
  recordBrowserVisit("agent-a", "https://example.com/two", "Two", 2000);
  recordBrowserVisit("agent-a", "https://example.com/one", "One updated", 3000);
  recordBrowserVisit("agent-b", "https://other.example/", "Other", 4000);

  assert.deepEqual(readBrowserVisits("agent-a").map((visit) => [visit.url, visit.title, visit.lastVisitedAt]), [
    ["https://example.com/one", "One updated", 3000],
    ["https://example.com/two", "Two", 2000],
  ]);
  assert.deepEqual(readBrowserVisits("agent-b").map((visit) => visit.url), ["https://other.example/"]);
});

test("visits keep at most twenty entries", () => {
  storage.clear();
  for (let index = 0; index < 25; index++) {
    recordBrowserVisit("agent", `https://example.com/${index}`, `Page ${index}`, index);
  }
  const visits = readBrowserVisits("agent");
  assert.equal(visits.length, 20);
  assert.equal(visits[0].url, "https://example.com/24");
  assert.equal(visits[19].url, "https://example.com/5");
});

test("invalid and oversized records are dropped from storage", () => {
  storage.clear();
  recordBrowserVisit("agent", "https://example.com/", "Example", 1000);
  const key = "pipi-browser-visits-v1";
  const saved = JSON.parse(storage.get(key)!);
  saved.agent.push(
    { url: "file:///etc/passwd", title: "bad", lastVisitedAt: 2000 },
    { url: "https://example.com/long", title: "x".repeat(400), lastVisitedAt: 3000 },
    { url: "https://example.com/missing-time", title: "bad", lastVisitedAt: "now" },
  );
  storage.set(key, JSON.stringify(saved));
  const visits = readBrowserVisits("agent");
  assert.deepEqual(visits.map((visit) => visit.url), ["https://example.com/long", "https://example.com/"]);
  assert.equal(visits[0].title.length, 300);
});

test("removing a visit updates the stored scope", () => {
  storage.clear();
  recordBrowserVisit("agent", "https://example.com/one", "One", 1000);
  recordBrowserVisit("agent", "https://example.com/two", "Two", 2000);
  const remaining = removeBrowserVisit("agent", "https://example.com/one");
  assert.deepEqual(remaining.map((visit) => visit.url), ["https://example.com/two"]);
  assert.deepEqual(readBrowserVisits("agent").map((visit) => visit.url), ["https://example.com/two"]);
});
