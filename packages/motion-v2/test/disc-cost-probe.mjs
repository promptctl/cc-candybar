import assert from "node:assert/strict";
// [LAW:one-way-deps] The runner redirects this internal import to the packed
// module in its disposable copy. Its work counters are not part of the public API.
// eslint-disable-next-line zones/import-direction
import { moveDiscs } from "../src/disc-motion.js";

const policy = { radius: 0.125, restitution: 1 };
function body(number, x, y, vx = 0, vy = 0) {
  const id = /** @type {import("../src/index.js").GrainId} */ (Symbol());
  const side = /** @type {0} */ (0);
  return { id, side, number, mass: 1, x, y, vx, vy, ax: 0, ay: 0 };
}
// A distant fast grain must not relax convergence for a slow contact island.
{
  function solve(distantSpeed) {
    const bodies = [
      body(0, 0, 0, 1),
      body(1, 0.25, 0, 0),
      body(2, 0.5, 0, -1),
      body(3, 1000, 0, distantSpeed),
    ];
    moveDiscs(bodies, 0.01, { ...policy, restitution: 0.5 });
    return bodies.slice(0, 3).map((b) => b.vx);
  }
  const slow = solve(0);
  assert.deepEqual(solve(1e12), slow);
  for (const [i, expected] of [-0.5, 0, 0.5].entries())
    assert.ok(Math.abs((slow[i] ?? NaN) - expected) < 1e-12);
}
for (const pairs of [54, 108])
  for (const vertical of [false, true]) {
    const bodies = [];
    for (let i = 0; i < pairs; i++) {
      const x = vertical ? 0 : 2 * i,
        y = vertical ? 2 * i : 0;
      bodies.push(body(2 * i, x, y, 2), body(2 * i + 1, x + 0.5, y, -2));
    }
    const { payments, work } = moveDiscs(bodies, 0.125, policy);
    assert.equal(payments.length, pairs);
    assert.ok(work.boundChecks < 12 * bodies.length, JSON.stringify(work));
    assert.ok(work.sweptPairs <= 2 * pairs, JSON.stringify(work));
    assert.ok(work.projectionVisits <= 10 * pairs, JSON.stringify(work));
    process.stdout.write(
      `disc sweep ${bodies.length} ${vertical ? "vertical" : "horizontal"}: ${JSON.stringify(work)}\n`,
    );
  }
// A connected contact chain uses the coupled projection, including constraints
// that have zero initial approach. Its cost is distinct from the sparse sweep.
{
  const bodies = Array.from({ length: 12 }, (_, i) =>
    body(i, i * 0.25, 0, 6 - i),
  );
  const { payments, work } = moveDiscs(bodies, 0.01, {
    radius: 0.125,
    restitution: 0.5,
  });
  assert.equal(payments.filter((p) => p.kind === "impact").length, 11);
  assert.ok(
    work.projectionVisits > 11 && work.projectionVisits < 1000000,
    JSON.stringify(work),
  );
  process.stdout.write(`disc chain: ${JSON.stringify(work)}\n`);
}
