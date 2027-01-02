import test from "node:test";
import assert from "node:assert/strict";
import { canvasReport, canvasResponses } from "./canvas-report.mjs";

test("only changed artwork from the response's own sampled scene counts", () => {
  const submissions = new Map([
    ["1", { ms: 0, responses: [], physical: [] }],
    ["2", { ms: 4, responses: [1], physical: [] }],
    ["3", { ms: 7, responses: [2], physical: [] }],
    ["4", { ms: 10, responses: [3], physical: [1] }],
  ]);
  const result = canvasResponses(submissions, [
    { scene: 1, ms: 1, changed: true },
    { scene: 2, ms: 5, changed: false },
    // The third submission was overwritten before readback.
    { scene: 4, ms: 11, changed: true },
    { scene: 4, ms: 12, changed: true },
  ]);
  assert.deepEqual(result.fresh, [1,11]);
  assert.deepEqual([...result.responses], [[3,11]]);
  assert.deepEqual([...result.physical], [[1,11]]);
});

test("interruption and a scripted click with no handler cannot pass", () => {
  const result = canvasReport([
    { kind: "active", ms: 0, end: 300000 },
    { kind: "command", inputKind: "press", live: true, ms: 2 },
    { kind: "error", reason: "page crashed" },
  ], { duration: 300000, smoke: false });
  assert.equal(result.status, "incomplete");
  assert.equal(result.certified, false);
  assert.ok(result.missing.includes("unmatched browser input pointerdown"));
  assert.ok(result.missing.includes("page crashed"));
});
