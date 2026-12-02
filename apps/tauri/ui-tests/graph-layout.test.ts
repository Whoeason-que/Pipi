import assert from "node:assert/strict";
import test from "node:test";
import { graphLaneCount, layoutGraph } from "../src/components/graph-layout.ts";

test("merge edges keep both lanes until the shared ancestor", () => {
  const [merge, left, right, base] = layoutGraph([
    { id: "merge", parentIds: ["left", "right"] },
    { id: "left", parentIds: ["base"] },
    { id: "right", parentIds: ["base"] },
    { id: "base", parentIds: [] },
  ]);
  assert.equal(merge.parentCount, 2);
  assert.deepEqual(merge.output.map(lane => lane.targetId), ["left", "right"]);
  assert.equal(graphLaneCount(merge), 2);
  assert.equal(left.output[0].key, merge.output[0].key);
  assert.equal(right.output[1].key, merge.output[1].key);
  assert.deepEqual(base.input.map(lane => lane.targetId), ["base", "base"]);
  assert.deepEqual(base.output, []);
});

test("a parent outside the history window leaves a boundary without a dangling lane", () => {
  const [tip, boundary, root] = layoutGraph([
    { id: "tip", parentIds: ["boundary"] },
    { id: "boundary", parentIds: ["hidden", "hidden"] },
    { id: "root", parentIds: [] },
  ]);
  assert.equal(tip.parentCount, 1);
  assert.equal(boundary.missingParent, true);
  assert.equal(boundary.parentCount, 0);
  assert.deepEqual(root.input, []);
  assert.equal(root.missingParent, false);
});
