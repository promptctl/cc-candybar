import test from "node:test";
import assert from "node:assert/strict";
import { observeCanvas } from "./canvas-reader.mjs";
import { canvasPacingFailures, canvasPacing, canvasReport, canvasResponses } from "./canvas-report.mjs";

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
  assert.deepEqual(result.fresh, [1, 11]);
  assert.deepEqual([...result.responses], [[3, 11]]);
  assert.deepEqual([...result.physical], [[1, 11]]);
});

test("interruption and a scripted click with no handler cannot pass", () => {
  const result = canvasReport(
    [
      { kind: "active", ms: 0, end: 300000 },
      { kind: "command", inputKind: "press", live: true, ms: 2 },
      { kind: "error", reason: "page crashed" },
    ],
    { duration: 300000, smoke: false },
  );
  assert.equal(result.status, "incomplete");
  assert.equal(result.certified, false);
  assert.ok(result.missing.includes("unmatched browser input pointerdown"));
  assert.ok(result.missing.includes("page crashed"));
});

test("readback excludes the locator and alpha and detects every artwork channel", () => {
  const pixel = new Uint8ClampedArray(4);
  const marker = new Uint8ClampedArray(84 * 4);
  const changes = [];
  class Canvas {
    constructor(bytes) {
      this.bytes = bytes;
    }
    getContext() {
      return { canvas: this, getImageData: () => ({ data: this.bytes.slice() }) };
    }
  }
  let next = () => assert.fail("no scheduled readback");
  observeCanvas({
    document: {
      body: { dataset: {} },
      querySelector: (id) => new Canvas(id === "#art" ? pixel : marker),
    },
    HTMLCanvasElement: Canvas,
    requestAnimationFrame: (callback) => {
      next = callback;
    },
    canvasSample: (sample) => changes.push(sample.changed),
  });
  for (const [i, channel] of [0, 3, 0, 1, 2].entries()) {
    const code = 0xa000000 + i + 1;
    for (let bit = 0; bit < 28; bit++) marker[bit * 12] = ((code >> (27 - bit)) & 1) * 255;
    pixel[channel] = i + 1;
    next();
    next(); // Another animation callback with no new scene.
  }
  assert.deepEqual(changes, [true, false, true, true, true]);
});

test("a rolling shortfall and a stall survive a high average rate", () => {
  const times = Array.from({ length: 200 }, (_, i) => i * 10);
  const clipped = times.filter((ms) => ms < 500 || ms > 1000);
  const result = canvasPacing(clipped, 0, 2000);
  assert.ok(result.changed / 2 > 60);
  assert.equal(result.minimum, 49);
  assert.equal(result.gaps?.max, 520);
});

test("the start, end and a rate switch cannot hide a long gap in a fast stream", () => {
  const times = Array.from({ length: 128 }, (_, i) => i * 15.625);
  assert.deepEqual(canvasPacingFailures(canvasPacing(times, 0, 2000)), []);
  for (const index of [0, 63, 126]) {
    const trace = times.filter((_, i) => i !== index && i !== index + 1);
    const pacing = canvasPacing(trace, 0, 2000);
    assert.ok(pacing.minimum !== null && pacing.minimum >= 60);
    assert.deepEqual(canvasPacingFailures(pacing), ["canvas gaps"]);
  }
});
