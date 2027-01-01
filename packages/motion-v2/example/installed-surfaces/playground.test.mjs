import assert from "node:assert/strict";
import test from "node:test";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { pick } from "./build/block-face.js";
import { sandbox } from "./build/sandbox.js";

const fork = await loadRapier();
function open(t, gravity = 0, bounce = 1, scene = "drift") {
  const sim = sandbox(fork, scene, gravity, bounce);
  t.after(() => sim.dispose());
  return sim;
}

test("a throw spins about its line of action and stays with the picked body", (t) => {
  function afterThrow(x, y) {
    const world = open(t, 0, 0, "pyramid");
    const frame = world.picture();
    const top = frame.at(-1);
    const held = pick(frame, { x: top.x + x, y: top.y + y });
    assert.equal(held.id, top.id);
    assert.equal(pick(frame, { x: top.x + 0.6, y: top.y }), undefined);
    world.strike(held, { x: 1, y: 0 });
    world.step();
    const next = world.picture().at(-1);
    assert.equal(next.id, top.id);
    assert.equal(next.vx, 1);
    return next.spin;
  }
  assert.equal(afterThrow(0, 0), 0);
  assert.equal(afterThrow(0.23, 0), 0);
  assert.ok(afterThrow(0, 0.23) < -1);
  assert.ok(afterThrow(0, -0.23) > 1);
});

test("rate changes elapsed host time, gravity changes velocity and bounce changes rebound", (t) => {
  const normal = open(t),
    slow = open(t),
    fall = open(t, 10);
  slow.rate(0.25);
  slow.elapse(80);
  normal.elapse(20);
  fall.elapse(20);
  const read = (sim) =>
    sim
      .picture()
      .map(({ x, y, vx, vy, angle, spin }) => ({ x, y, vx, vy, angle, spin }));
  assert.deepEqual(read(normal), read(slow));
  assert.ok(Math.abs(read(normal)[0].vy - read(fall)[0].vy - 0.2) < 0.00001);
  function rebound(bounce) {
    const sim = open(t, 0, bounce);
    const tiles = sim.picture();
    sim.strike(pick(tiles, tiles[0]), { x: 0, y: -13 });
    sim.elapse(60);
    const before = read(sim)[0];
    sim.elapse(40);
    return { before, after: read(sim)[0] };
  }
  const hard = rebound(1),
    soft = rebound(0);
  assert.deepEqual(hard.before, soft.before);
  assert.ok(hard.before.vy < 0 && hard.after.vy > 4 && soft.after.vy < 1);
});

test("picking uses the rotated face and excludes its unpainted corner", (t) => {
  const tiles = open(t).picture();
  const tile = tiles[1];
  const at = (dx, dy) =>
    pick(tiles, {
      x:
        tile.x +
        tile.halfWidth *
          (dx * Math.cos(tile.angle) - dy * Math.sin(tile.angle)),
      y:
        tile.y +
        tile.halfHeight *
          (dy * Math.cos(tile.angle) + dx * Math.sin(tile.angle)),
    });
  assert.equal(at(0.98, 0.98), undefined);
  assert.equal(at(0.85, 0.85).id, tile.id);
  assert.equal(at(1.06, 0), undefined);
});

test("slow playback only asks for another picture after a complete step", (t) => {
  const sim = open(t);
  sim.rate(0.05);
  assert.equal(sim.elapse(199), false);
  assert.equal(sim.elapse(1), true);
});
