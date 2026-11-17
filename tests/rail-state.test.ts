import assert from "node:assert/strict";
import test from "node:test";
import { railOpenFrom, readRailOpen, writeRailOpen } from "../src/app/rail-state.ts";

test("railOpenFrom treats an empty value as fallback and parses booleans", () => {
  assert.equal(railOpenFrom("", true), true);
  assert.equal(railOpenFrom("", false), false);
  assert.equal(railOpenFrom("true", false), true);
  assert.equal(railOpenFrom("false", true), false);
  assert.equal(railOpenFrom("1", false, raw => raw === "1"), true);
  assert.equal(railOpenFrom("0", true, raw => raw === "1"), false);
});

test("readRailOpen/writeRailOpen round-trip a custom format", () => {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
      clear: () => storage.clear(),
      key: (index: number) => [...storage.keys()][index] ?? null,
      get length() {
        return storage.size;
      },
    },
  });
  try {
    writeRailOpen("pipi-inspector-open", true, open => (open ? "1" : "0"));
    assert.equal(storage.get("pipi-inspector-open"), "1");
    assert.equal(
      readRailOpen("pipi-inspector-open", false, raw => raw === "1"),
      true,
    );
    assert.equal(readRailOpen("missing", true), true);
  } finally {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});
