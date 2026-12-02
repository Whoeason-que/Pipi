import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_VIEWPORT,
  VIEWPORT_LIMITS,
  VIEWPORT_PRESETS,
  clampViewportSize,
  fitScale,
  isValidViewportDimension,
  presetIdFor,
  viewportLayout,
} from "../src/chat/browser/viewport.ts";

test("viewport size is clamped to the shared safe range", () => {
  assert.deepEqual(clampViewportSize({ width: 100, height: 99999 }), {
    width: VIEWPORT_LIMITS.minWidth,
    height: VIEWPORT_LIMITS.maxHeight,
  });
  assert.deepEqual(clampViewportSize({ width: Number.NaN, height: 844 }), {
    width: DEFAULT_VIEWPORT.width,
    height: 844,
  });
  assert.deepEqual(clampViewportSize({ width: 390.4, height: 843.6 }), { width: 390, height: 844 });
});

test("dimension validation rejects fractions and out-of-range values", () => {
  assert.equal(isValidViewportDimension("width", 320), true);
  assert.equal(isValidViewportDimension("width", 3841), false);
  assert.equal(isValidViewportDimension("width", 390.5), false);
  assert.equal(isValidViewportDimension("height", 2160), true);
  assert.equal(isValidViewportDimension("height", 319), false);
});

test("preset matching only accepts exact sizes", () => {
  const phone = VIEWPORT_PRESETS[0];
  assert.equal(presetIdFor({ width: phone.width, height: phone.height }), "phone");
  assert.equal(presetIdFor({ width: phone.width, height: phone.height + 1 }), "custom");
});

test("fit scale shows the whole viewport without upscaling", () => {
  const panel = { left: 0, top: 0, width: 500, height: 700 };
  assert.equal(fitScale(panel, { width: 390, height: 844 }), 0.8294);
  assert.equal(fitScale({ ...panel, width: 2000, height: 2000 }, { width: 390, height: 844 }), 1);
  assert.equal(fitScale(panel, { width: 10000, height: 10000 }), 0.1);
});

test("layout centers the page and clamps its origin inside the panel", () => {
  const panel = { left: 400, top: 100, width: 600, height: 800 };
  const fitted = viewportLayout(panel, { width: 390, height: 844 }, "fit");
  assert.equal(fitted.bounds.width, Math.round(390 * fitted.scale));
  assert.equal(fitted.bounds.height, Math.round(844 * fitted.scale));
  assert.equal(fitted.bounds.x, Math.round(panel.left + (panel.width - fitted.bounds.width) / 2));
  assert.equal(fitted.bounds.y, Math.round(panel.top + (panel.height - fitted.bounds.height) / 2));

  // 200% 比面板大：原点仍留在面板内，超出部分落到窗口外。
  const zoomed = viewportLayout(panel, { width: 390, height: 844 }, "200");
  assert.equal(zoomed.bounds.width, 780);
  assert.equal(zoomed.bounds.height, 1688);
  assert.equal(zoomed.bounds.x, panel.left);
  assert.equal(zoomed.bounds.y, panel.top);
  assert.equal(zoomed.scale, 2);
});

test("explicit zoom does not depend on the panel size", () => {
  const size = { width: 834, height: 1112 };
  const small = viewportLayout({ left: 0, top: 0, width: 100, height: 100 }, size, "50");
  const large = viewportLayout({ left: 0, top: 0, width: 3000, height: 3000 }, size, "50");
  assert.equal(small.bounds.width, large.bounds.width);
  assert.equal(small.bounds.height, large.bounds.height);
  assert.equal(small.scale, 0.5);
  assert.equal(large.scale, 0.5);
});
