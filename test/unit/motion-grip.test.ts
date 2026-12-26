import { MotionError } from "../../packages/motion/src/contract";
import { Dynamics } from "../../packages/motion/src/dynamics";
import {
  rectangle,
  type Bounds,
  type MaterialFit,
  type Retired,
} from "../../packages/motion/src/geometry";
import { ready } from "../../packages/motion/src/ready";
import {
  follow,
  free,
  grab,
  material,
  type Rule,
} from "../../packages/motion/src/rules";
import { fixedSettings as resolve, partIds } from "../helpers/motion";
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

function fit(
  x = 0,
  width = 80,
  triangles = rectangle(0, 0, width, 20),
): MaterialFit<string, Bounds> {
  const sheet: Bounds = { originPx: [x, 0], sizePx: [width, 20], triangles };
  return {
    kind: "refit",
    members: new Map([["job", { status: "fitted", sheet }]]),
  };
}

function mounted(...rules: Array<Rule<string>>) {
  const world = new Dynamics<string>();
  atTestEnd("the motion solver", () => world.dispose());
  world.configure(0, resolve([rules]));
  world.fit(0, fit());
  return world;
}

const drive = follow("job"),
  permission = grab("job");

test("one grab claim leaves fixed material fixed and a short press at rest", () => {
  expect(() => resolve([[permission], [permission]])).toThrow(MotionError);
  const world = mounted(permission);
  const [partId] = partIds(world, "job");
  expect(
    world.pick({ key: "job", partId: partId!, uv: [0.5, 0.5] }),
  ).toBeUndefined();
  world.configure(0, resolve([[drive]]));
  expect(
    world.pick({ key: "job", partId: partId!, uv: [0.5, 0.5] }),
  ).toBeUndefined();
  world.sample(25);
  expect(world.configure(25, resolve([[drive], [permission]]))).toBe(false);
  const press = world.pick({ key: "job", partId: partId!, uv: [0.5, 0.5] })!;
  expect(press.valid).toBe(true);
  expect(press.release(100)).toBe(false);
  expect(press.valid).toBe(false);
  const pending = world.pick({ key: "job", partId: partId!, uv: [0.5, 0.5] })!;
  expect(world.configure(125, resolve([[drive]]))).toBe(false);
  expect(pending.move(150, [0.04, 0.05])).toBe(false);
  expect(world.moving).toBe(false);
});

test("only changed pulls split a tick, even for a release before the first paint", () => {
  const world = mounted(drive, permission);
  const [partId] = partIds(world, "job");
  const grip = world.pick({ key: "job", partId: partId!, uv: [0.5, 0.5] })!;
  expect(() => grip.move(0, [0, NaN])).toThrow(MotionError);
  expect(world.moving).toBe(false);
  grip.move(0, [0.08, 0.01]);
  expect(grip.move(2, [0.08, 0.01])).toBe(false);
  const click = world.pick({ key: "job", partId: partId!, uv: [0.75, 0.5] })!;
  expect(click.release(3)).toBe(false);
  expect(world.sample(3).observation.simulatedSeconds).toBe(0);
  grip.release(4);
  const { simulatedSeconds, pieces } = world.sample(4).observation;
  expect(simulatedSeconds).toBeCloseTo(0.004, 6);
  expect(pieces[0]!.velocity[0]).toBeGreaterThan(0);
});

test("the hit side of a shared cut turns under an equal pull through a reflow, throw and catch", () => {
  const world = mounted(
    drive,
    permission,
    material("job", { density: 1, cuts: [0.5] }),
  );
  const [leftPart, rightPart] = partIds(world, "job");
  const edge = world.pick({ key: "job", partId: leftPart!, uv: [0.5, 0.5] })!;
  const centre = world.pick({
    key: "job",
    partId: rightPart!,
    uv: [0.75, 0.5],
  })!;
  edge.move(0, [0.04, 0.05]);
  centre.move(0, [0.06, 0.05]);
  // Reflow between ticks. The old two forces must act all the way up to the input.
  world.fit(12, fit(80));
  const { simulatedSeconds, pieces } = world.sample(12).observation;
  expect(simulatedSeconds).toBeCloseTo(0.012, 6);
  expect(pieces.every((p) => p.velocity[1] > 0)).toBe(true);
  const left = pieces[0]!;
  expect(left.spin).toBeGreaterThan(1);
  expect(pieces[1]!.spin).toBeCloseTo(0, 4);
  expect(edge.release(12)).toBe(true);
  expect(world.sample(12).observation.pieces[0]).toEqual(left);
  const flying = world.sample(25).observation.pieces[0]!;
  expect(flying.centre[1]).toBeGreaterThan(left.centre[1]);
  expect(flying.velocity[0]).toBeGreaterThan(left.velocity[0]);
  const caught = world.pick({
    key: "job",
    partId: leftPart!,
    uv: [0.25, 0.5],
  })!;
  caught.move(25, [0.02, 0]);
  expect(world.sample(25).observation.pieces[0]).toEqual(flying);
  expect(world.sample(50).observation.pieces[0]!.velocity[1]).toBeLessThan(0);
  expect(centre.valid).toBe(true);
});

test("a loaded grip continues on its own cut after restoration and releases into free flight", () => {
  const world = mounted(
    free("job"),
    permission,
    material("job", { density: 1, cuts: [0.5] }),
  );
  const [, rightPart] = partIds(world, "job");
  const hand = world.pick({
    key: "job",
    partId: rightPart!,
    uv: [0.875, 0.5],
  })!;
  const press = world.pick({
    key: "job",
    partId: rightPart!,
    uv: [0.75, 0.5],
  })!;
  hand.move(0, [0.07, 0.05]);
  world.elapse(11);
  expect(world.heldGrips()).toEqual(new Set([hand.id]));
  const restored = world.capture().open(5011);
  atTestEnd("the restored grip", () => restored.dispose());
  expect(restored.grip("job", press.id)).toBeUndefined();
  expect(restored.grip("other", hand.id)).toBeUndefined();
  const continued = restored.grip("job", hand.id)!;
  expect(continued.id).toBe(hand.id);
  expect(continued.move(5012, [0.07, 0.05])).toBe(false);
  const pulling = restored.sample(5017).observation;
  expect(pulling).toEqual(world.sample(17).observation);
  expect(pulling.pieces[1]!.spin).toBeGreaterThan(1);

  hand.move(19, [0.04, -0.01]);
  continued.move(5019, [0.04, -0.01]);
  world.fit(22, fit(-10, 100));
  restored.fit(5022, fit(-10, 100));
  expect(restored.sample(5030).observation).toEqual(
    world.sample(30).observation,
  );
  hand.release(31);
  expect(restored.heldGrips()).toEqual(new Set([hand.id]));
  expect(continued.release(5031)).toBe(true);
  expect(restored.heldGrips().size).toBe(0);
  expect(restored.grip("job", hand.id)).toBeUndefined();

  // [LAW:behavior-not-structure] A leftover joint would change horizontal
  // speed or spin, or supply acceleration beyond gravity.
  const released = restored.sample(5031).observation;
  const flight = restored.sample(5075).observation;
  expect(flight).toEqual(world.sample(75).observation);
  const dt = flight.simulatedSeconds - released.simulatedSeconds;
  const start = released.pieces[1]!,
    end = flight.pieces[1]!;
  expect(end.velocity[0]).toBeCloseTo(start.velocity[0], 6);
  expect(end.velocity[1]).toBeCloseTo(start.velocity[1] + 9.81 * dt, 5);
  expect(end.spin).toBeCloseTo(start.spin, 5);
});

const tickMs = 1000 / 120;

test.each([tickMs, 4])(
  "a tick saved at %s ms finishes on a long-running clock",
  (savedAt) => {
    const world = mounted(free("job"));
    const nextDay = 86_400_000;
    const restored = world.capture(savedAt).open(nextDay);
    atTestEnd("the restored solver", () => restored.dispose());
    const draft = restored.capture().open();
    atTestEnd("the edit before the first display", () => draft.dispose());
    const live = world.sample(tickMs).observation;
    expect(live.simulatedSeconds).toBe(1 / 120);
    const firstDisplay = nextDay + (tickMs - savedAt);
    expect(restored.sample(firstDisplay).observation).toEqual(live);
    expect(draft.sample(firstDisplay).observation).toEqual(live);
  },
);

test("capturing between time units keeps the clock phase for both continuations", () => {
  const world = new Dynamics<string>();
  atTestEnd("the live solver", () => world.dispose());
  world.configure(0, resolve([[free("job")]]));
  const first = 0.3002,
    savedAt = 4.3001;
  world.fit(first, fit());
  const saved = world.capture(savedAt);
  const restored = saved.open(savedAt),
    branch = saved.open(0);
  atTestEnd("the restored solver", () => restored.dispose());
  atTestEnd("the independent solver", () => branch.dispose());
  const end = first + tickMs;
  const live = world.sample(end).observation;
  expect(live.simulatedSeconds).toBe(1 / 120);
  expect(restored.sample(end).observation).toEqual(live);
  expect(branch.sample(end - savedAt, "explicit").observation).toEqual(live);
});

test("fractional display dates leave the end of the first tick unchanged", () => {
  const world = mounted(free("job"));
  world.sample(1.2348);
  world.sample(2.4696);
  expect(world.sample(tickMs).observation.simulatedSeconds).toBe(1 / 120);
});

test("explicit time stops simulating the last coasting body at expiry even in one long advance", () => {
  const world = mounted(free("job"));
  world.fit(0, { kind: "refit", members: new Map() });
  const saved = world.capture();
  const whole = saved.open(0),
    split = saved.open(0);
  atTestEnd("the long advance", () => whole.dispose());
  atTestEnd("the split advance", () => split.dispose());
  const expired = split.sample(180, "explicit").observation;
  expect(expired.pieces).toHaveLength(0);
  expect(expired.simulatedSeconds).toBe(21 / 120);
  expect(expired.omittedSeconds).toBe(0);
  expect(split.sample(1000, "explicit").observation).toEqual(expired);
  expect(whole.sample(1000, "explicit").observation).toEqual(expired);
  const display = world.sample(1000).observation;
  expect(display.pieces).toHaveLength(0);
  expect(display.simulatedSeconds).toBe(0.1);
  expect(display.omittedSeconds).toBe(0.9);
});

test.each([
  [0.4, 10.4, 470.3],
  [0.3, 10.4, 470.2],
  [0.3002, 10.4001, 470.2001],
])(
  "material removed at %s ms and saved at %s ms expires at %s ms after restore",
  (removed, at, expiry) => {
    const world = mounted(drive);
    const original = world.identity("job");
    world.fit(removed, { kind: "refit", members: new Map() });
    const restored = world.capture(at).open(300.3);
    atTestEnd("the restored solver", () => restored.dispose());
    expect(restored.identity("job", expiry - 0.001)).toBe(original);
    expect(restored.identity("job", expiry)).toBeUndefined();
    const admission = Symbol("next fit");
    world.fit(removed + 180, fit(60), admission);
    restored.fit(expiry, fit(60), admission);
    expect(world.identity("job")).toBe(admission);
    expect(restored.identity("job")).toBe(admission);
    expect(restored.sample(expiry).observation).toEqual(
      world.sample(removed + 180).observation,
    );
  },
);

test("reclaim keeps the material, while the same key admitted at expiry gets a new lifetime", () => {
  const world = mounted(drive, permission);
  const original = world.identity("job");
  expect(original).toBeDefined();
  world.fit(5, {
    kind: "refit",
    members: new Map([["job", { status: "clipped" }]]),
  });
  world.fit(10, { kind: "refit", members: new Map() });
  const restored = world.capture().open();
  atTestEnd("the coasting material", () => restored.dispose());
  expect(restored.identity("job")).toBe(original);
  const admission = Symbol("next fit");
  world.fit(189, fit(60), admission);
  restored.fit(190, fit(60), admission);
  expect(world.identity("job")).toBe(original);
  expect(restored.identity("job")).toBe(admission);
  restored.fit(191, { ...fit(60), kind: "replace" });
  expect(restored.identity("job")).not.toBe(admission);
});

test("a resize carries the normalized hit, response per unit mass and both momenta", () => {
  const world = mounted(drive, permission);
  const [partId] = partIds(world, "job");
  const grip = world.pick({ key: "job", partId: partId!, uv: [0.75, 0.5] })!;
  grip.move(0, [0.075, 0.01]);
  // Double the width around the same centre. The hit moves from 60 to 80 mm,
  // so a stationary pointer at 75 mm now pulls left by 5 mm.
  world.fit(0, fit(-40, 160));
  const reference = mounted(drive, permission);
  const [refPartId] = partIds(reference, "job");
  reference
    .pick({ key: "job", partId: refPartId!, uv: [0.75, 0.5] })!
    .move(0, [0.055, 0.01]);
  const vx = world.sample(9).observation.pieces[0]!.velocity[0];
  expect(vx).toBeLessThan(0);
  expect(vx).toBeCloseTo(
    reference.sample(9).observation.pieces[0]!.velocity[0],
    5,
  );

  grip.move(9, [0.08, 0.052]);
  const before = world.sample(25).observation.pieces[0]!;
  expect(before.spin).toBeGreaterThan(1);
  world.fit(25, fit(-10, 100));
  const after = world.sample(25).observation.pieces[0]!;
  expect(after.velocity[1] * after.mass).toBeCloseTo(
    before.velocity[1] * before.mass,
    8,
  );
  expect(after.spin * after.inertia).toBeCloseTo(
    before.spin * before.inertia,
    9,
  );
  expect(grip.valid).toBe(true);
});

test("a loaded hold sleeps off the layout goal and wakes only for a real change", () => {
  const world = mounted(drive, permission);
  const [partId] = partIds(world, "job");
  const grip = world.pick({ key: "job", partId: partId!, uv: [0.5, 0.5] })!;
  grip.move(0, [0.04, 0.1]);
  for (let t = 100; t < 1000; t += 100) world.sample(t);
  const resting = world.sample(1000).observation;
  expect(world.moving).toBe(false);
  const y = resting.pieces[0]!.centre[1];
  expect(y).toBeGreaterThan(0.08);
  expect(y).toBeLessThan(0.1);
  expect(grip.move(2000, [0.04, 0.1])).toBe(false);
  expect(world.sample(2000).observation.simulatedSeconds).toBe(
    resting.simulatedSeconds,
  );
  expect(grip.move(2000, [0.09, 0.1])).toBe(true);
  expect(world.sample(2025).observation.pieces[0]!.velocity[0]).toBeGreaterThan(
    0,
  );
  for (let t = 2100; t <= 3000; t += 100) world.sample(t);
  expect(world.moving).toBe(false);
  expect(grip.release(3000)).toBe(true);
  expect(world.moving).toBe(true);
  expect(world.sample(3025).observation.pieces[0]!.velocity[1]).toBeLessThan(0);
});

test("each camera releases its own pull and only an accepted rule change revokes the permission", () => {
  const world = mounted(drive, permission);
  const [partId] = partIds(world, "job");
  const left = world.pick({ key: "job", partId: partId!, uv: [0.5, 0.5] })!;
  const right = world.pick({ key: "job", partId: partId!, uv: [0.5, 0.5] })!;
  left.move(0, [0.01, 0.01]);
  right.move(0, [0.07, 0.01]);
  expect(left.release(0)).toBe(true);
  const recut = material("job", { density: 1, cuts: [0.5] });
  expect(() => world.configure(0, resolve([[drive, recut]]))).toThrow(
    MotionError,
  );
  expect(right.valid).toBe(true);
  expect(world.sample(25).observation.pieces[0]!.velocity[0]).toBeGreaterThan(
    0,
  );
  expect(world.configure(25, resolve([[drive]]))).toBe(true);
  expect(right.valid).toBe(false);
  expect(world.sample(100).observation.pieces[0]!.velocity[0]).toBeLessThan(0);
});

test.each<[string, MaterialFit<string, Bounds> | Retired]>([
  ["removal", { kind: "refit", members: new Map() }],
  [
    "clipping",
    { kind: "refit", members: new Map([["job", { status: "clipped" }]]) },
  ],
  ["loss of the hit point", fit(0, 80, rectangle(0, 0, 40, 20))],
  ["replacement", { ...fit(), kind: "replace" }],
  ["retirement", { kind: "retired" }],
])("late events after %s cannot reach a reclaimed key", (_, lost) => {
  const world = mounted(drive, permission);
  const [oldPartId] = partIds(world, "job");
  const old = world.pick({ key: "job", partId: oldPartId!, uv: [0.75, 0.5] })!;
  old.move(0, [0, 0.01]);
  world.fit(0, lost);
  expect(old.valid).toBe(false);
  world.fit(0, fit());
  const [freshPartId] = partIds(world, "job");
  const fresh = world.pick({
    key: "job",
    partId: freshPartId!,
    uv: [0.75, 0.5],
  })!;
  fresh.move(0, [0.09, 0.01]);
  expect(old.move(5, [0, 0])).toBe(false);
  expect(old.release(5)).toBe(false);
  expect(world.sample(25).observation.pieces[0]!.velocity[0]).toBeGreaterThan(
    0,
  );
});

test("disposal invalidates both a pull and a press before freeing the solver", () => {
  const world = new Dynamics<string>();
  world.configure(0, resolve([[drive, permission]]));
  world.fit(0, fit());
  const [partId] = partIds(world, "job");
  const pull = world.pick({ key: "job", partId: partId!, uv: [0.75, 0.5] })!;
  const press = world.pick({ key: "job", partId: partId!, uv: [0.5, 0.5] })!;
  pull.move(0, [0.08, 0.01]);
  world.dispose();
  expect(pull.release(10)).toBe(false);
  expect(press.move(10, [0, 0])).toBe(false);
});

// [LAW:behavior-not-structure] A grip retuned in place across a mass transfer
// and layout refit responds identically to a fresh grip at the new mass and
// lever arm, stays on its original piece, and continues across restore.
test("a grip retunes in place across mass transfer and layout refit, stays on its piece, and restores without input replay", () => {
  const rules = [
    free("job"),
    permission,
    material("job", { density: 1, cuts: [0.5] }),
  ];
  const world = mounted(...rules);
  const [leftPart, rightPart] = partIds(world, "job");
  const hand = world.pick({
    key: "job",
    partId: rightPart!,
    uv: [0.875, 0.5],
  })!;
  const press = world.pick({ key: "job", partId: leftPart!, uv: [0.25, 0.5] })!;
  hand.move(0, [0.07, 0.01]);

  // Double total mass from rest and widen the sheet; the right piece's grip
  // must adopt both the doubled spring constants and the new lever arm.
  const initialMass = world
    .sample(0)
    .observation.pieces.reduce((s, p) => s + p.mass, 0);
  world.transfer(
    0,
    "job",
    { add: { from: "hopper", mass: initialMass, velocity: [0, 0], spin: 0 } },
    Symbol("add"),
  );
  world.fit(0, fit(-40, 160));
  expect(world.heldGrips()).toEqual(new Set([hand.id]));
  expect(press.valid).toBe(true);

  const reference = mounted(...rules);
  const [, refRightPart] = partIds(reference, "job");
  reference.transfer(
    0,
    "job",
    { add: { from: "hopper", mass: initialMass, velocity: [0, 0], spin: 0 } },
    Symbol("add"),
  );
  reference.fit(0, fit(-40, 160));
  reference
    .pick({ key: "job", partId: refRightPart!, uv: [0.875, 0.5] })!
    .move(0, [0.07, 0.01]);

  const restored = world.capture(0).open(0);
  atTestEnd("the restored transfer-refit grip", () => restored.dispose());

  const live = world.sample(25, "explicit").observation;
  const fresh = reference.sample(25, "explicit").observation;
  const resumed = restored.sample(25, "explicit").observation;
  expect(live.pieces).toEqual(fresh.pieces);
  expect(resumed).toEqual(live);
  // Left piece was only pressed (never pulled), so it only falls under gravity with zero spin.
  expect(live.pieces[0]!.spin).toBe(0);
  expect(live.pieces[0]!.velocity[0]).toBe(0);
  expect(Math.abs(live.pieces[1]!.spin)).toBeGreaterThan(0.5);
});
