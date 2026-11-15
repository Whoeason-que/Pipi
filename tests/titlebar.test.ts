import assert from "node:assert/strict";
import test from "node:test";
import { getWindowManager } from "../src/app/window-manager.ts";

test("getWindowManager returns null in non-Tauri (Web/Node) environment", () => {
  assert.equal(getWindowManager(), null);
});

test("getWindowManager returns action delegates when in Tauri runtime", async () => {
  const previousWindow = (globalThis as unknown as { window?: unknown }).window;
  (globalThis as unknown as { window: unknown }).window = globalThis;
  (globalThis as unknown as { __TAURI_INTERNALS__: Record<string, unknown> }).__TAURI_INTERNALS__ = {};

  try {
    const wm = getWindowManager();
    assert.ok(wm !== null, "WindowManager should be available in Tauri runtime");

    assert.equal(typeof wm.minimize, "function");
    assert.equal(typeof wm.toggleMaximize, "function");
    assert.equal(typeof wm.close, "function");
    assert.equal(typeof wm.isMaximized, "function");
    assert.equal(typeof wm.onResized, "function");
  } finally {
    delete (globalThis as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    if (previousWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    } else {
      (globalThis as unknown as { window: unknown }).window = previousWindow;
    }
  }
});
