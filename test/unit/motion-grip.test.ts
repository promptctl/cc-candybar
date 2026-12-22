import { MotionError } from "../../packages/motion/src/contract";
import { Dynamics } from "../../packages/motion/src/dynamics";
import { rectangle, type Bounds, type MaterialFit, type Retired } from "../../packages/motion/src/geometry";
import { ready } from "../../packages/motion/src/ready";
import { follow, grab, material, type Rule } from "../../packages/motion/src/rules";
import { fixedSettings as resolve } from "../helpers/motion";
import { atTestEnd } from "../helpers/test-end";

// [LAW:no-ambient-temporal-coupling] Rapier reads the profiling clock on
// step. Freeze it so only the dates sent to Dynamics can advance motion.
beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});

function fit(x = 0, width = 80, triangles = rectangle(0, 0, width, 20)): MaterialFit<string, Bounds> {
  const sheet: Bounds = { originPx: [x, 0], sizePx: [width, 20], triangles };
  return { kind: "refit", members: new Map([["job", { status: "fitted", sheet }]]) };
}

function mounted(...rules: Rule<string>[]) {
  const world = new Dynamics<string>();
  atTestEnd("the motion solver", () => world.dispose());
  world.configure(0, resolve([rules]));
  world.fit(0, fit());
  return world;
}

const drive = follow("job"), permission = grab("job");

test("one grab claim leaves fixed material fixed and a short press at rest", () => {
  expect(() => resolve([[permission], [permission]])).toThrow(MotionError);
  const world = mounted(permission);
  expect(world.pick("job", 0, 0.5, 0.5)).toBeUndefined();
  world.configure(0, resolve([[drive]]));
  expect(world.pick("job", 0, 0.5, 0.5)).toBeUndefined();
  world.sample(25);
  expect(world.configure(25, resolve([[drive], [permission]]))).toBe(false);
  const press = world.pick("job", 0, 0.5, 0.5)!;
  expect(press.valid).toBe(true);
  expect(press.release(100)).toBe(false);
  expect(press.valid).toBe(false);
  const pending = world.pick("job", 0, 0.5, 0.5)!;
  expect(world.configure(125, resolve([[drive]]))).toBe(false);
  expect(pending.move(150, [0.04, 0.05])).toBe(false);
  expect(world.moving).toBe(false);
});

test("only changed pulls split a tick, even for a release before the first paint", () => {
  const world = mounted(drive, permission);
  const grip = world.pick("job", 0, 0.5, 0.5)!;
  expect(() => grip.move(0, [0, NaN])).toThrow(MotionError);
  expect(world.moving).toBe(false);
  grip.move(0, [0.08, 0.01]);
  expect(grip.move(2, [0.08, 0.01])).toBe(false);
  const click = world.pick("job", 0, 0.75, 0.5)!;
  expect(click.release(3)).toBe(false);
  expect(world.sample(3).observation.simulatedSeconds).toBe(0);
  grip.release(4);
  const { simulatedSeconds, pieces } = world.sample(4).observation;
  expect(simulatedSeconds).toBeCloseTo(0.004, 6);
  expect(pieces[0]!.velocity[0]).toBeGreaterThan(0);
});

test("the hit side of a shared cut turns under an equal pull through a reflow, throw and catch", () => {
  const world = mounted(drive, permission, material("job", { density: 1, cuts: [0.5] }));
  const edge = world.pick("job", 0, 0.5, 0.5)!;
  const centre = world.pick("job", 0.5, 0.75, 0.5)!;
  edge.move(0, [0.04, 0.05]);
  centre.move(0, [0.06, 0.05]);
  // Reflow between ticks. The old two forces must act all the way up to the input.
  world.fit(12, fit(80));
  const { simulatedSeconds, pieces } = world.sample(12).observation;
  expect(simulatedSeconds).toBeCloseTo(0.012, 6);
  expect(pieces.every(p => p.velocity[1] > 0)).toBe(true);
  const left = pieces[0]!;
  expect(left.spin).toBeGreaterThan(1);
  expect(pieces[1]!.spin).toBeCloseTo(0, 4);
  expect(edge.release(12)).toBe(true);
  expect(world.sample(12).observation.pieces[0]).toEqual(left);
  const flying = world.sample(25).observation.pieces[0]!;
  expect(flying.centre[1]).toBeGreaterThan(left.centre[1]);
  expect(flying.velocity[0]).toBeGreaterThan(left.velocity[0]);
  const caught = world.pick("job", 0, 0.25, 0.5)!;
  caught.move(25, [0.02, 0]);
  expect(world.sample(25).observation.pieces[0]).toEqual(flying);
  expect(world.sample(50).observation.pieces[0]!.velocity[1]).toBeLessThan(0);
  expect(centre.valid).toBe(true);
});

test("a resize carries the normalized hit, response per unit mass and both momenta", () => {
  const world = mounted(drive, permission);
  const grip = world.pick("job", 0, 0.75, 0.5)!;
  grip.move(0, [0.075, 0.01]);
  // Double the width around the same centre. The hit moves from 60 to 80 mm,
  // so a stationary pointer at 75 mm now pulls left by 5 mm.
  world.fit(0, fit(-40, 160));
  const reference = mounted(drive, permission);
  reference.pick("job", 0, 0.75, 0.5)!.move(0, [0.055, 0.01]);
  const vx = world.sample(9).observation.pieces[0]!.velocity[0];
  expect(vx).toBeLessThan(0);
  expect(vx).toBeCloseTo(reference.sample(9).observation.pieces[0]!.velocity[0], 5);

  grip.move(9, [0.08, 0.052]);
  const before = world.sample(25).observation.pieces[0]!;
  expect(before.spin).toBeGreaterThan(1);
  world.fit(25, fit(-10, 100));
  const after = world.sample(25).observation.pieces[0]!;
  expect(after.velocity[1] * after.mass).toBeCloseTo(before.velocity[1] * before.mass, 8);
  expect(after.spin * after.inertia).toBeCloseTo(before.spin * before.inertia, 9);
  expect(grip.valid).toBe(true);
});

test("a loaded hold sleeps off the layout goal and wakes only for a real change", () => {
  const world = mounted(drive, permission);
  const grip = world.pick("job", 0, 0.5, 0.5)!;
  grip.move(0, [0.04, 0.1]);
  for (let t = 100; t < 1000; t += 100) world.sample(t);
  const resting = world.sample(1000).observation;
  expect(world.moving).toBe(false);
  const y = resting.pieces[0]!.centre[1];
  expect(y).toBeGreaterThan(0.08);
  expect(y).toBeLessThan(0.1);
  expect(grip.move(2000, [0.04, 0.1])).toBe(false);
  expect(world.sample(2000).observation.simulatedSeconds).toBe(resting.simulatedSeconds);
  expect(grip.move(2000, [0.09, 0.1])).toBe(true);
  expect(world.sample(2025).observation.pieces[0]!.velocity[0]).toBeGreaterThan(0);
  for (let t = 2100; t <= 3000; t += 100) world.sample(t);
  expect(world.moving).toBe(false);
  expect(grip.release(3000)).toBe(true);
  expect(world.moving).toBe(true);
  expect(world.sample(3025).observation.pieces[0]!.velocity[1]).toBeLessThan(0);
});

test("each camera releases its own pull and only an accepted rule change revokes the permission", () => {
  const world = mounted(drive, permission);
  const left = world.pick("job", 0, 0.5, 0.5)!;
  const right = world.pick("job", 0, 0.5, 0.5)!;
  left.move(0, [0.01, 0.01]);
  right.move(0, [0.07, 0.01]);
  expect(left.release(0)).toBe(true);
  const recut = material("job", { density: 1, cuts: [0.5] });
  expect(() => world.configure(0, resolve([[drive, recut]]))).toThrow(MotionError);
  expect(right.valid).toBe(true);
  expect(world.sample(25).observation.pieces[0]!.velocity[0]).toBeGreaterThan(0);
  expect(world.configure(25, resolve([[drive]]))).toBe(true);
  expect(right.valid).toBe(false);
  expect(world.sample(100).observation.pieces[0]!.velocity[0]).toBeLessThan(0);
});

test.each<[string, MaterialFit<string, Bounds> | Retired]>([
  ["removal", { kind: "refit", members: new Map() }],
  ["clipping", { kind: "refit", members: new Map([["job", { status: "clipped" }]]) }],
  ["loss of the hit point", fit(0, 80, rectangle(0, 0, 40, 20))],
  ["replacement", { ...fit(), kind: "replace" }],
  ["retirement", { kind: "retired" }],
])("late events after %s cannot reach a reclaimed key", (_, lost) => {
  const world = mounted(drive, permission);
  const old = world.pick("job", 0, 0.75, 0.5)!;
  old.move(0, [0, 0.01]);
  world.fit(0, lost);
  expect(old.valid).toBe(false);
  world.fit(0, fit());
  const fresh = world.pick("job", 0, 0.75, 0.5)!;
  fresh.move(0, [0.09, 0.01]);
  expect(old.move(5, [0, 0])).toBe(false);
  expect(old.release(5)).toBe(false);
  expect(world.sample(25).observation.pieces[0]!.velocity[0]).toBeGreaterThan(0);
});

test("disposal invalidates both a pull and a press before freeing the solver", () => {
  const world = new Dynamics<string>();
  world.configure(0, resolve([[drive, permission]]));
  world.fit(0, fit());
  const pull = world.pick("job", 0, 0.75, 0.5)!;
  const press = world.pick("job", 0, 0.5, 0.5)!;
  pull.move(0, [0.08, 0.01]);
  world.dispose();
  expect(pull.release(10)).toBe(false);
  expect(press.move(10, [0, 0])).toBe(false);
});
