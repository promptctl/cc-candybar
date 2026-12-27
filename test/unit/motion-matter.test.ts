import type { Balance, Piece } from "../../packages/motion/src/contract";
import { Dynamics } from "../../packages/motion/src/dynamics";
import { rectangle, type Bounds, type MaterialFit } from "../../packages/motion/src/geometry";
import { ready } from "../../packages/motion/src/ready";
import { free, hold, material, solid, type Rule } from "../../packages/motion/src/rules";
import { admit, impulse, point, transferSchema } from "../../packages/motion/src/values";
import { fixedSettings } from "../helpers/motion";
import { atTestEnd } from "../helpers/test-end";

beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});

const mass = 0.08 * 0.02; // Half an 80 × 20 mm sheet at 2 kg/m².

function fit(
  width: number,
  x = 0,
  triangles: Bounds["triangles"] = [[[0, 0], [width, 0], [0, 20]]],
): MaterialFit<string, Bounds> {
  const sheet: Bounds = { originPx: [x, 0], sizePx: [width, 20], triangles };
  return { kind: "refit", members: new Map([["job", { status: "fitted", sheet }]]) };
}

function mounted(drive: Rule<string>, cuts: number[] = []) {
  const world = new Dynamics<string>();
  atTestEnd("the motion solver", () => world.dispose());
  world.configure(0, fixedSettings([[drive, material("job", { density: 2, cuts })]]));
  world.fit(0, fit(80));
  return world;
}

function kinetic({ mass, velocity: [x, y], inertia, spin }: Piece<string>) {
  return (mass * (x ** 2 + y ** 2) + inertia * spin ** 2) / 2;
}

// [LAW:behavior-not-structure] Check the exchange against the observed motion.
// Scale by mass and inertia so even the smaller cut has to balance.
function expectBalance(before: Piece<string>, after: Piece<string>, exchange: Balance) {
  const { incoming, outgoing, impulse, angularImpulse, work, heat } = exchange;
  const { mass, inertia } = before;
  expect(after.mass / mass).toBeCloseTo(1 + ((incoming?.mass ?? 0) - (outgoing?.mass ?? 0)) / mass, 5);
  for (const axis of [0, 1] as const) {
    const change = after.mass * after.velocity[axis] - mass * before.velocity[axis];
    const supplied = (incoming?.momentum[axis] ?? 0) - (outgoing?.momentum[axis] ?? 0) + impulse[axis];
    expect(change / mass).toBeCloseTo(supplied / mass, 5);
  }
  const rotation = (incoming?.angularMomentum ?? 0) - (outgoing?.angularMomentum ?? 0) + angularImpulse;
  expect((after.inertia * after.spin) / inertia - before.spin).toBeCloseTo(rotation / inertia, 3);
  const energy = (incoming?.energy ?? 0) - (outgoing?.energy ?? 0) + work - heat;
  expect(heat).toBeGreaterThanOrEqual(0);
  expect((kinetic(after) - kinetic(before)) / mass).toBeCloseTo(energy / mass, 5);
}

test("halving a spinning triangle's width costs work but preserves its flight", () => {
  const world = mounted(free("job"));
  world.kick(0, "job", point(0.5, 0.25), impulse(mass / 2, mass));
  const before = world.sample(25).observation.pieces[0]!;
  world.fit(25, fit(40));
  const { pieces, exchanges } = world.sample(25).observation;
  const after = pieces[0]!;
  expect(after.mass / mass).toBeCloseTo(1, 5);
  for (const axis of [0, 1] as const) {
    expect(after.centre[axis]).toBeCloseTo(before.centre[axis], 7);
    expect(after.velocity[axis]).toBeCloseTo(before.velocity[axis], 5);
  }
  // A right triangle's centroidal inertia scales with width² + height².
  expect(after.inertia / before.inertia).toBeCloseTo(5 / 17, 5);
  expect(after.spin / before.spin).toBeCloseTo(17 / 5, 5);
  expect(exchanges).toHaveLength(1);
  const change = exchanges[0]!;
  expect(change.time).toBeCloseTo(0.025, 6);
  expect(change.incoming).toBeUndefined();
  expect(change.outgoing).toBeUndefined();
  expect(change.work).toBeGreaterThan(0);
  expect(change.heat).toBe(0);
  expectBalance(before, after, change);
  expect(world.sample(25).observation.exchanges).toEqual([]);
});

test("cuts of equal area retain their unequal shares when matter leaves and a spinning supply mixes in", () => {
  const world = mounted(free("job"), [0.5]);
  // The first half of the triangle has three times the mass of the second.
  world.fit(0, fit(80, 0, rectangle(0, 0, 80, 20)));
  world.kick(0, "job", point(0.375, 0.5), impulse(0, mass));
  const before = world.sample(0).observation.pieces;
  world.transfer(0, "job", admit(transferSchema, {
    remove: { to: "scrap", mass: mass / 2 },
    add: { from: "feed", mass, velocity: [1, -2], spin: -30 },
  }, "Transfer"), Symbol());
  const { pieces, exchanges } = world.sample(0).observation;
  expect(exchanges).toHaveLength(2);
  for (const [index, share] of [0.75, 0.25].entries()) {
    const prior = before[index]!, next = pieces[index]!, change = exchanges[index]!;
    const incoming = change.incoming!, outgoing = change.outgoing!;
    expect(change.interval).toEqual(prior.interval);
    expect(prior.mass / mass).toBeCloseTo(share, 5);
    expect(outgoing.destination).toBe("scrap");
    expect(outgoing.mass / mass).toBeCloseTo(share / 2, 5);
    expect(outgoing.momentum[1] / prior.mass).toBeCloseTo(prior.velocity[1] / 2, 5);
    expect(outgoing.angularMomentum / prior.inertia).toBeCloseTo(prior.spin / 2, 3);
    expect(outgoing.energy / prior.mass).toBeCloseTo(kinetic(prior) / (2 * prior.mass), 5);
    expect(incoming.source).toBe("feed");
    expect(incoming.mass / mass).toBeCloseTo(share, 5);
    expect(incoming.angularMomentum / prior.inertia).toBeCloseTo(-30, 3);
    const feed = kinetic({ ...prior, velocity: [1, -2], spin: -30 });
    expect(incoming.energy / prior.mass).toBeCloseTo(feed / prior.mass, 5);
    expect(next.velocity[0]).toBeCloseTo(2 / 3, 5);
    expect(next.velocity[1]).toBeCloseTo((prior.velocity[1] - 4) / 3, 5);
    expect(next.spin).toBeCloseTo((prior.spin - 60) / 3, 3);
    expect(change.work).toBeCloseTo(0, 8);
    expect(change.heat).toBeGreaterThan(0);
    expectBalance(prior, next, change);
  }
});

test("a new selection before paint still reports the old sheet's supply once", () => {
  const world = mounted(free("job"));
  world.transfer(0, "job", admit(transferSchema, { add: { from: "stock", mass } }, "Transfer"), Symbol());
  world.fit(0, { ...fit(80), kind: "replace" });
  const { pieces, exchanges } = world.sample(0).observation;
  expect(pieces[0]!.mass / mass).toBeCloseTo(1, 5);
  expect(exchanges.map(e => e.incoming?.mass)).toEqual([mass]);
  expect(world.sample(0).observation.exchanges).toEqual([]);
});

test("a moving pin supplies the impulse and work to keep its course through an inflow", () => {
  const world = mounted(hold("job", { speed: 0.5 }));
  world.fit(0, fit(80, 100));
  const before = world.sample(25).observation.pieces[0]!;
  world.transfer(25, "job", admit(transferSchema, {
    add: { from: "feed", mass, velocity: [-1, 0], spin: 20 },
  }, "Transfer"), Symbol());
  const { pieces, exchanges } = world.sample(25).observation;
  const after = pieces[0]!, change = exchanges[0]!;
  expect(after.velocity[0]).toBeCloseTo(0.5, 6);
  expect(after.spin).toBe(0);
  expect(change.impulse[0] / mass).toBeCloseTo(1.5, 5);
  expect(change.angularImpulse / before.inertia).toBeCloseTo(-20, 3);
  expect(change.work / mass).toBeCloseTo(1.5 * 0.5, 5);
  expectBalance(before, after, change);
});

// [LAW:behavior-not-structure] One collider determines mass, CoM and
// rotational inertia across rectangles, triangles, notches and split pieces.
test.each([
  {
    name: "box",
    triangles: rectangle(0, 0, 48, 18),
    area: 48 * 18e-6,
    com: [0.024, 0.009],
    inertia: (48 * 18e-6 * (0.048 ** 2 + 0.018 ** 2)) / 12,
  },
  {
    name: "triangle",
    triangles: [[[0, 0], [80, 0], [0, 20]]] as Bounds["triangles"],
    area: 0.5 * 80 * 20e-6,
    com: [80 / 3000, 20 / 3000],
    inertia: (0.5 * 80 * 20e-6 * (0.08 ** 2 + 0.02 ** 2)) / 18,
  },
  {
    name: "nearly flat chip",
    triangles: [[[0, 0], [48, 0], [24, 0.1]]] as Bounds["triangles"],
    area: 2.4e-6,
    com: [0.024, 0.0001 / 3],
    inertia: (2.4e-6 * (0.048 ** 2 + 2 * (0.024 ** 2 + 0.0001 ** 2))) / 36,
  },
  {
    name: "chip at the float32 normal threshold",
    triangles: [[[4, 0], [44, 0], [24, 0.262804]]] as Bounds["triangles"],
    area: 0.02 * 0.000262804,
    com: [0.024, 0.000262804 / 3],
    inertia: (0.02 * 0.000262804 * (0.04 ** 2 + 2 * (0.02 ** 2 + 0.000262804 ** 2))) / 36,
  },
  {
    name: "L-notch",
    triangles: [...rectangle(0, 0, 24, 18), ...rectangle(24, 9, 24, 9)],
    area: (24 * 18 + 24 * 9) * 1e-6,
    com: [0.02, 0.0105],
    inertia: 1.30086e-7,
  },
  {
    name: "split",
    triangles: [...rectangle(0, 0, 20, 18), ...rectangle(28, 0, 20, 18)],
    area: 2 * 20 * 18e-6,
    com: [0.024, 0.009],
    inertia: 2 * (360e-6 * ((0.02 ** 2 + 0.018 ** 2) / 12 + 0.014 ** 2)),
  },
  {
    name: "wedge-notch",
    triangles: [
      [[0, 0], [48, 0], [24, 9]],
      [[0, 0], [24, 9], [0, 18]],
      [[24, 9], [48, 18], [0, 18]],
    ] as Bounds["triangles"],
    area: 648e-6,
    com: [0.056 / 3, 0.009],
    inertia: 1.0566e-7,
  },
])("mass, centre and rotational inertia of a $name match its fitted area with and without contact", ({ triangles, area, com, inertia }) => {
  const world = new Dynamics<string>();
  atTestEnd("the motion solver", () => world.dispose());
  const admission = Symbol("admit");
  const sheet: Bounds = { originPx: [0, 0], sizePx: [48, 18], triangles };
  world.configure(0, fixedSettings([[free("job"), material("job", { density: 1, cuts: [] })]]));
  world.fit(0, { kind: "refit", members: new Map([["job", { status: "fitted", sheet }]]) }, admission);
  const plain = world.sample(0).observation.pieces[0]!;
  expect(plain.mass).toBeCloseTo(area, 8);
  expect(plain.centre[0]).toBeCloseTo(com[0]!, 6);
  expect(plain.centre[1]).toBeCloseTo(com[1]!, 6);
  expect(plain.inertia / inertia).toBeCloseTo(1, 5);

  // Enabling and disabling contact keeps the same identity and mass distribution.
  world.configure(0, fixedSettings([[free("job"), material("job", { density: 1, cuts: [] }), solid("job", { friction: 0.4, restitution: 0.2 })]]));
  const colliding = world.sample(0).observation.pieces[0]!;
  expect(colliding).toEqual(plain);
  expect(world.identity("job")).toBe(admission);

  world.configure(0, fixedSettings([[free("job"), material("job", { density: 1, cuts: [] })]]));
  expect(world.sample(0).observation.pieces[0]!).toEqual(plain);
  expect(world.identity("job")).toBe(admission);

  // Transferring mass on a non-rectangular shape scales inertia proportionally.
  world.transfer(0, "job", admit(transferSchema, { add: { from: "stock", mass: area } }, "Transfer"), Symbol());
  const doubled = world.sample(0).observation.pieces[0]!;
  expect(doubled.mass).toBeCloseTo(2 * area, 8);
  expect(doubled.inertia / inertia).toBeCloseTo(2, 5);
  expect(world.identity("job")).toBe(admission);
});

test("a degenerate float32 face rejects the fit cleanly without leaving partial state", () => {
  const world = new Dynamics<string>();
  atTestEnd("the motion solver", () => world.dispose());
  world.configure(0, fixedSettings([[free("job")]]));
  const degenerate: Bounds = {
    originPx: [0, 0],
    sizePx: [48, 18],
    triangles: [...rectangle(0, 0, 24, 18), [[24, 0], [48, 0], [36, 1e-12]]],
  };
  expect(() =>
    world.fit(0, { kind: "refit", members: new Map([["job", { status: "fitted", sheet: degenerate }]]) }),
  ).toThrow(/Cannot resolve a material face/);
});

test("resizing a solid notched piece preserves mass, updates inertia and rolls back cleanly", () => {
  const world = new Dynamics<string>();
  atTestEnd("the motion solver", () => world.dispose());
  const lShape = (scale: number): Bounds => ({
    originPx: [0, 0],
    sizePx: [48 * scale, 18 * scale],
    triangles: [
      ...rectangle(0, 0, 24 * scale, 18 * scale),
      ...rectangle(24 * scale, 9 * scale, 24 * scale, 9 * scale),
    ],
  });
  const admission = Symbol("l-solid");
  world.configure(0, fixedSettings([[free("job"), solid("job", { friction: 0.3, restitution: 0.5 })]]));
  world.fit(0, { kind: "refit", members: new Map([["job", { status: "fitted", sheet: lShape(1) }]]) }, admission);
  world.push(0, ["job"], impulse(648e-6, 0));
  const before = world.sample(12).observation.pieces[0]!;
  const saved = world.capture();

  // Double linear dimensions while solid: mass stays fixed, inertia quadruples.
  world.fit(12, { kind: "refit", members: new Map([["job", { status: "fitted", sheet: lShape(2) }]]) });
  const resized = world.sample(12).observation.pieces[0]!;
  expect(world.identity("job")).toBe(admission);
  expect(resized.mass).toBeCloseTo(before.mass, 8);
  expect(resized.inertia / before.inertia).toBeCloseTo(4, 4);
  expect(resized.velocity[0]).toBeCloseTo(before.velocity[0], 5);

  const restored = saved.open();
  atTestEnd("the restored resized solver", () => restored.dispose());
  expect(restored.sample(12).observation.pieces[0]!).toEqual(before);
});
