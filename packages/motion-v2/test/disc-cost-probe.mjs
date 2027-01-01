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
// A long straight chain pools adjacent violations in linear work. The
// impulse on each edge carries the momentum of every disc to its left.
for (const count of [108, 216]) {
  const bodies = Array.from({ length: count }, (_, i) =>
    body(i, i / 4, 0, i === 0 ? count : 0),
  );
  const { payments, work } = moveDiscs(bodies, 0.125, {
    radius: 0.125,
    restitution: 0,
  });
  assert.equal(payments.filter((p) => p.kind === "impact").length, count - 1);
  assert.ok(bodies.every((b, i) => b.vx === 1 && b.x === i / 4 + 0.125));
  assert.ok(work.projectionVisits < 12 * count, JSON.stringify(work));
  process.stdout.write(`disc chain ${count}: ${JSON.stringify(work)}\n`);
}
// The same straight-chain projection works along a rotated normal.
{
  const count = 108;
  const bodies = Array.from({ length: count }, (_, i) => ({
    ...body(
      i,
      (3 * i) / 16,
      (4 * i) / 16,
      i ? 0 : 3 * count,
      i ? 0 : 4 * count,
    ),
  }));
  const { payments, work } = moveDiscs(bodies, 0.125, {
    radius: 5 / 32,
    restitution: 0,
  });
  assert.equal(payments.filter((p) => p.kind === "impact").length, count - 1);
  assert.ok(
    bodies.every(
      (b) => Math.abs(b.vx - 3) < 1e-12 && Math.abs(b.vy - 4) < 1e-12,
    ),
  );
  assert.ok(work.projectionVisits < 12 * count, JSON.stringify(work));
  process.stdout.write(
    `rotated disc chain ${count}: ${JSON.stringify(work)}\n`,
  );
}
// An independent vertical pair cannot force a horizontal chain through the
// iterative solver. Both islands must resolve in the same interval.
{
  const count = 32;
  const bodies = Array.from({ length: count }, (_, i) =>
    body(i, i / 4, 0, i ? 0 : count),
  );
  bodies.push(body(count, -6, 2, 0, 2), body(count + 1, -6, 2.25, 0, -2));
  const { payments } = moveDiscs(bodies, 0.125, {
    radius: 0.125,
    restitution: 0,
  });
  assert.equal(payments.filter((p) => p.kind === "impact").length, count);
  assert.ok(bodies.slice(0, count).every((b) => b.vx === 1));
  assert.equal(bodies[count]?.vy, 0);
  assert.equal(bodies[count + 1]?.vy, 0);
}
// Restitution can activate a different set of constraints from compression.
{
  const speeds = [4, -1, -2, 1, 0, 8];
  const bodies = speeds.map((vx, i) => ({
    ...body(i, i / 4, 2, vx, -4),
    mass: i % 2 ? 2 : 1,
  }));
  const { payments } = moveDiscs(bodies, 0.125, {
    radius: 0.125,
    restitution: 1,
  });
  const expected = [-4, 14 / 15, 14 / 15, 14 / 15, 4 / 3, 8];
  assert.ok(
    bodies.every(
      (b, i) => Math.abs(b.vx - (expected[i] ?? NaN)) < 1e-12 && b.vy === -4,
    ),
  );
  const impulses = payments.filter((p) => p.kind === "impact").map((p) => p.x);
  assert.equal(impulses.length, 4);
  for (const [i, j] of [8, 62 / 15, 6 / 5, 4 / 3].entries())
    assert.ok(Math.abs((impulses[i] ?? NaN) - j) < 1e-12);
  const coast = moveDiscs(bodies, 0.125, { radius: 0.125, restitution: 1 });
  assert.equal(coast.payments.length, 0);
}
// An inactive touching neighbor must neither stall a long chain nor erase
// the small shared momentum of a two-body collision.
for (const diagonal of [false, true]) {
  const count = 32;
  const diameter = diagonal ? 5 / 16 : 1 / 4;
  const bodies = Array.from({ length: count }, (_, i) =>
    body(i, i * diameter, 0, i ? 0 : count),
  );
  bodies.push(
    diagonal
      ? body(count, (count - 1) * diameter + 3 / 16, 0.25, 2)
      : body(count, (count - 1) * diameter, 0.25),
  );
  const { payments } = moveDiscs(bodies, 0.125, {
    radius: diameter / 2,
    restitution: 0,
  });
  assert.equal(payments.filter((p) => p.kind === "impact").length, count - 1);
  assert.ok(bodies.slice(0, count).every((b) => b.vx === 1 && b.vy === 0));
  assert.equal(bodies[count]?.vx, diagonal ? 2 : 0);
}
for (const diagonal of [false, true]) {
  const diameter = diagonal ? 5 / 16 : 1 / 4;
  const bodies = [
    body(0, 0, 0, 1),
    body(1, diameter, 0, -1 + 2 ** -52),
    body(2, diameter + (diagonal ? 3 / 16 : 0), 0.25, diagonal ? 2 : 0),
  ];
  const { payments } = moveDiscs(bodies, 0.125, {
    radius: diameter / 2,
    restitution: 0,
  });
  assert.equal(payments.filter((p) => p.kind === "impact").length, 1);
  assert.equal(bodies[0]?.vx, 2 ** -53);
  assert.equal(bodies[1]?.vx, 2 ** -53);
}
// Two nonparallel constraints load each other. The active solution must
// conserve momentum and leave both normal speeds nonnegative.
{
  const bodies = [
    body(0, 0, 0, 1),
    body(1, 5 / 16, 0, 0),
    body(2, 8 / 16, 4 / 16, -1),
  ];
  const { payments } = moveDiscs(bodies, 0.01, {
    radius: 5 / 32,
    restitution: 0,
  });
  assert.equal(payments.filter((p) => p.kind === "impact").length, 2);
  assert.ok(Math.abs(bodies.reduce((sum, b) => sum + b.vx, 0)) < 1e-14);
  assert.ok(Math.abs(bodies.reduce((sum, b) => sum + b.vy, 0)) < 1e-14);
  const [a, b, c] = bodies;
  assert.ok(a && b && c);
  assert.ok(b.vx - a.vx >= -1e-14);
  assert.ok(0.6 * (c.vx - b.vx) + 0.8 * (c.vy - b.vy) >= -1e-14);
}
// A loaded bend at the end of a long row is a path, not an independent
// straight subset. Its tridiagonal projection must transmit the end impulse.
for (const count of [32, 108, 216]) {
  const spacing = 5 / 16;
  const bodies = Array.from({ length: count }, (_, i) =>
    body(
      i,
      i * spacing,
      0,
      i === 0 ? count : i === count - 1 ? 3 : 0,
      i === count - 1 ? 4 : 0,
    ),
  );
  bodies.push(body(count, (count - 1) * spacing + 3 / 16, 0.25, -2, -4));
  const { payments, work, witnesses } = moveDiscs(bodies, 0.03125, {
    radius: 5 / 32,
    restitution: 0,
  });
  const impacts = payments.filter((p) => p.kind === "impact");
  assert.equal(impacts.length, count);
  for (const b of bodies) {
    assert.ok(Math.abs(b.vx - 1) < 1e-12 && Math.abs(b.vy) < 1e-12);
  }
  assert.equal(
    moveDiscs(bodies, 0.03125, { radius: 5 / 32, restitution: 0 }, witnesses)
      .payments.length,
    0,
  );
  assert.ok(work.projectionVisits < 12 * count, JSON.stringify(work));
  process.stdout.write(
    `loaded bent disc path ${count}: ${JSON.stringify(work)}\n`,
  );
}
// Moving the load inside the row creates a branch. The branch normal has
// both components, and all impulses are needed to reach the common velocity.
for (const count of [32, 108, 216]) {
  const middle = Math.floor(count / 2);
  const bodies = Array.from({ length: count }, (_, i) =>
    body(i, (25 * i) / 16, 0, i === 0 ? count + 7 : 0, i === middle ? 24 : 0),
  );
  bodies.push(body(count, (25 * middle + 7) / 16, 24 / 16, -6, -24));
  const { payments, witnesses, work } = moveDiscs(bodies, 0.03125, {
    radius: 25 / 32,
    restitution: 0,
  });
  assert.equal(payments.filter((p) => p.kind === "impact").length, count);
  assert.ok(
    bodies.every((b) => Math.abs(b.vx - 1) < 1e-12 && Math.abs(b.vy) < 1e-12),
  );
  assert.equal(
    moveDiscs(bodies, 0.03125, { radius: 25 / 32, restitution: 0 }, witnesses)
      .payments.length,
    0,
  );
  assert.ok(work.projectionVisits < 12 * count, JSON.stringify(work));
  process.stdout.write(
    `loaded branched disc graph ${count}: ${JSON.stringify(work)}\n`,
  );
}
