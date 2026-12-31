import assert from "node:assert/strict";
import { log } from "node:console";
// [LAW:one-way-deps] Typecheck the public entry before dist exists. The
// runner redirects this import to the packed public entry in the probe copy.
// eslint-disable-next-line zones/import-direction
import { area, cut, Region } from "../src/index.js";

// The test copies this probe next to the instrumented packed modules.
const cost = { onWall: 0, turn: 0 };
Object.assign(globalThis, { cutCost: cost });
const frame = Symbol("stock");
/**
 * @param {number} x
 * @param {number} y
 * @returns {import("../src/index.js").Point<typeof frame>}
 */
const p = (x, y) => ({ frame, x, y });
for (const n of [8, 16, 32]) {
  const stock = new Region(
    frame,
    Array.from({ length: n }, (_, i) => [
      p(2 * i, 0),
      p(2 * i + 1, 0),
      p(2 * i + 1, 2),
      p(2 * i, 2),
    ]),
  );
  cost.onWall = 0;
  cost.turn = 0;
  const parts = cut(stock, p(0, 1), p(1, 1));
  assert.equal(parts.length, 2 * n);
  assert.ok(parts.every((part) => area(part.region) === 1));
  assert.ok(cost.onWall <= 4 * n, `rim lookups: ${JSON.stringify(cost)}`);
  assert.ok(cost.turn <= 32 * n, `turns: ${JSON.stringify(cost)}`);
  log(JSON.stringify({ n, parts: parts.length, ...cost }));
}
