import type { Contact } from "../../packages/motion/src/contract";
import { contactStress } from "../../packages/motion/src/contacts";
import {
  detachedSurface,
  footprint,
  Solids,
} from "../../packages/motion/src/solids";
import { Dynamics } from "../../packages/motion/src/dynamics";
import {
  cut,
  rectangle,
  type Bounds,
  type MaterialFit,
} from "../../packages/motion/src/geometry";
import { rapier, ready } from "../../packages/motion/src/ready";
import {
  drive,
  follow,
  free,
  grab,
  hold,
  material,
  observeTouches,
  rail,
  solid,
  weld,
  type Rule,
} from "../../packages/motion/src/rules";
import {
  impulse as makeImpulse,
  point,
} from "../../packages/motion/src/values";
import { fixedSettings as resolve, rig } from "../helpers/motion";
import { atTestEnd } from "../helpers/test-end";

beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});

const elastic = { friction: 0, restitution: 1 };
const mass = 0.048 * 0.018; // 48 × 18 CSS px at 1 kg/m²

test("a folded cell touches a probe without filling the empty space beside it", () => {
  const solver = new rapier.World({ x: 0, y: 0 });
  const solids = new Solids<string>(solver);
  atTestEnd("folded sheet", () => {
    solids.dispose();
    solver.free();
  });
  const sheet = solver.createSoftBody(
    rapier.SoftBodyDesc.grid(
      { x: 0, y: 0 },
      { x: 0.04, y: 0.02 },
      9,
      3,
    ).setPinnedParticles(Array.from({ length: 27 }, (_, i) => i)),
  );
  // Fold the middle particle beyond the otherwise rectangular perimeter.
  sheet.setParticlePosition(13, { x: 0, y: -0.06 });
  solver.step();
  solids.expose(
    undefined,
    1,
    "strip",
    { kind: "soft", soft: sheet },
    [0, 1],
    { wake() {} },
    { retuned: false },
  );
  for (const [i, x] of [0, 0.015].entries()) {
    const body = solver.createRigidBody(
      rapier.RigidBodyDesc.fixed().setTranslation(x, -0.03),
    );
    const collider = solver.createCollider(
      rapier.ColliderDesc.ball(0.0001),
      body,
    );
    solids.expose(
      undefined,
      i + 2,
      "probe" + i,
      { kind: "rigid", body, collider },
      [0, 1],
      { wake() {} },
      { retuned: false },
    );
  }
  expect(solids.touches().map((t) => [t.a.key, t.b.key])).toEqual([
    ["strip", "probe0"],
  ]);
});

function box(x: number, y = 0, w = 48, h = 18): Bounds {
  return { originPx: [x, y], sizePx: [w, h], triangles: rectangle(0, 0, w, h) };
}

function fit(sheets: Record<string, Bounds>): MaterialFit<string, Bounds> {
  return {
    kind: "refit",
    members: new Map(
      Object.entries(sheets).map(
        ([key, sheet]) => [key, { status: "fitted", sheet }] as const,
      ),
    ),
  };
}

function mounted(
  sheets: Record<string, Bounds>,
  surface: typeof elastic,
  ...drives: Array<Rule<string>>
) {
  const world = new Dynamics<string>();
  atTestEnd("the motion solver", () => world.dispose());
  const surfaces = Object.keys(sheets).map((key) => solid(key, surface));
  world.configure(0, resolve([surfaces, drives]));
  world.fit(0, fit(sheets));
  return world;
}

function work(contacts: ReadonlyArray<Contact<string>>, key: string) {
  return contacts
    .flatMap((c) => [c.a, c.b])
    .filter((end) => end.key === key)
    .reduce((sum, end) => sum + end.work, 0);
}

// [LAW:verifiable-goals] Count Rapier steps and measure transferred momentum,
// independent of machine speed. A dense burst used to keep taking tiny
// steps without ever finishing the first frame in a useful time.
test("a packed burst advances the whole tick without losing momentum or its rollback point", () => {
  const count = 128,
    side = 5;
  const keys = Array.from({ length: count }, (_, i) => "chip" + i);
  const sheets = Object.fromEntries(
    keys.map((key, i) => [
      key,
      box((i % 16) * side, Math.floor(i / 16) * side, side, side),
    ]),
  );
  const world = mounted(
    sheets,
    { friction: 0, restitution: 0 },
    ...keys.map((k) => free(k)),
  );
  const push = makeImpulse(0.005 ** 2 * 4, 0);
  for (let i = 0; i < count; i += 2) world.push(0, [keys[i]!], push);
  const saved = world.capture();
  const step = (scene: Dynamics<string>) =>
    scene.sample(1000 / 120, "explicit").observation;
  const solves = jest.spyOn(rapier.World.prototype, "step");
  atTestEnd("Rapier step counter", () => solves.mockRestore());
  const impact = step(world);
  expect(solves).toHaveBeenCalledTimes(1);
  expect(impact.simulatedSeconds).toBeCloseTo(1 / 120, 10);
  expect(impact.contacts.length).toBeGreaterThan(0);
  for (const contact of impact.contacts) {
    expect(contact.time).toBe(0);
    expect(contact.duration).toBe(impact.simulatedSeconds);
  }
  expect(
    impact.pieces.reduce((sum, p) => sum + p.mass * p.velocity[0], 0),
  ).toBeCloseTo((count / 2) * push[0], 7);
  const other = saved.open();
  atTestEnd("the restored burst", () => other.dispose());
  const next = step(other);
  expect(next.pieces).toEqual(impact.pieces);
  expect(next.contacts).toEqual(impact.contacts);
});

test("scene-only debris clears its siblings but hits a thin pinned floor, including after restore", () => {
  const w = rig<"beam" | "floor">();
  const surface = { friction: 0.35, restitution: 0.1 };
  w.rules.use(
    free("beam"),
    solid("beam", { ...surface, fragmentContacts: "scene" }),
    material("beam", {
      density: 2,
      cuts: [],
      elastic: { depth: 0.008, modulus: 40_000, drag: 0, maxStrain: 0.15 },
      fracture: { strength: 26_000, toughness: 0.4 },
    }),
    hold("floor"),
    solid("floor", surface),
    material("floor", { density: 4, cuts: [] }),
  );
  w.fit({ beam: box(40, 20, 120, 24), floor: box(-3000, 120, 6000, 2) });
  w.sample(0);
  w.solver.kick(0, "beam", point(0.5, 0.5), makeImpulse(0, 0.052));
  const initial = w.sample(0);
  expect(
    initial.pieces.filter((p) => p.status === "detached").length,
  ).toBeGreaterThan(0);
  const replay = w.solver.capture().open();
  atTestEnd("restored fragments", () => replay.dispose());
  let hits = 0;
  let previous = initial;
  for (let tick = 1; tick <= 25; tick++) {
    const time = (tick * 1000) / 120;
    const frame = w.sample(time);
    const restored = replay.sample(time, "explicit").observation;
    expect(restored.contacts).toEqual(frame.contacts);
    const chips = frame.pieces.filter((p) => p.key === "beam");
    expect(Math.max(...chips.map((p) => p.centre[1]))).toBeLessThan(0.122);
    // Contacts describe the solve before this tick's rupture. A remnant
    // which broke at the end of the tick was still solid during that solve.
    if (
      previous.pieces.every((p) => p.key !== "beam" || p.status === "detached")
    ) {
      expect(
        frame.contacts.every((c) => c.a.key === "floor" || c.b.key === "floor"),
      ).toBe(true);
      hits += frame.contacts.length;
    }
    previous = frame;
  }
  expect(hits).toBeGreaterThan(0);
});

test("a split sheet glides across a subpixel gap without transferring momentum", () => {
  const a = {
    ...box(0),
    triangles: [...rectangle(0, 0, 20, 18), ...rectangle(28, 0, 20, 18)],
  };
  const b = box(0, 18.0003, 98);
  const world = mounted(
    { a, b },
    { friction: 0, restitution: 0 },
    free("a"),
    free("b"),
  );
  world.push(0, ["a"], makeImpulse(0.04 * 0.018, 0));
  const { contacts, pieces, simulatedSeconds } = world.sample(9).observation;
  expect(contacts).toEqual([]);
  expect(pieces[0]!.velocity[0]).toBeCloseTo(1, 6);
  expect(pieces[1]!.velocity[0]).toBe(0);
  for (const p of pieces) {
    expect(p.velocity[1]).toBeCloseTo(9.81 * simulatedSeconds, 6);
    expect(p.spin).toBe(0);
  }
});

test("a throw clears a free neighbour by 3 px without a contact or an impulse", () => {
  const world = mounted(
    { a: box(0), b: box(51, 21) },
    elastic,
    free("a"),
    free("b"),
  );
  world.push(0, ["a"], makeImpulse(mass, 0));
  const { contacts, pieces } = world.sample(100).observation;
  expect(contacts).toEqual([]);
  expect(pieces[0]!.centre[0]).toBeCloseTo(0.124, 5);
  expect(pieces[1]!.velocity[0]).toBe(0);
});

test.each([0, 0.3, 1])(
  "a 3 px gap closes before Rapier transfers momentum once at restitution %s",
  (restitution) => {
    const world = mounted(
      { a: box(0), b: box(51) },
      { friction: 0, restitution },
      free("a"),
      free("b"),
    );
    world.push(0, ["a"], makeImpulse(mass, 0));
    const flight = world.sample(9).observation;
    expect(flight.contacts).toEqual([]);
    const { contacts, pieces, simulatedSeconds } = world.sample(17).observation;
    expect(contacts[0]!.time).toBe(flight.simulatedSeconds);
    for (const c of contacts) {
      expect(c.duration).toBeGreaterThan(0);
      expect(c.time + c.duration).toBeLessThanOrEqual(simulatedSeconds + 1e-8);
      // The contact point is the midpoint of the two pre-solve witnesses.
      expect(c.point[0] + c.separation / 2).toBeCloseTo(0.051, 6);
      expect(c.normal[0]).toBeCloseTo(c.a.key === "a" ? 1 : -1, 4);
      expect(c.normalImpulse).toBeGreaterThan(0);
    }
    const impulse = contacts.reduce((sum, c) => sum + c.normalImpulse, 0);
    // The native solver applies restitution sequentially at the two ends
    // of a face. Verify the impulse it actually delivered, including spin.
    if (restitution === 0) expect(impulse / mass).toBeCloseTo(0.5, 4);
    else expect(impulse / mass).toBeGreaterThan(0.5);
    const change =
      pieces.reduce(
        (sum, p) => sum + p.mass * p.velocity[0] ** 2 + p.inertia * p.spin ** 2,
        -mass,
      ) / 2;
    expect((work(contacts, "a") + work(contacts, "b")) / mass).toBeCloseTo(
      change / mass,
      5,
    );
    expect(pieces[1]!.velocity[0]).toBeCloseTo(impulse / mass, 4);
    expect(pieces[0]!.velocity[0]).toBeCloseTo(1 - impulse / mass, 4);
    expect(world.sample(17).observation.contacts).toEqual([]);
  },
);

test.each([1, 3])(
  "an offset strike turns both sheets at %d× size and includes spin in the work",
  (scale) => {
    const sheet = (x: number, y: number) => box(x, y, 48 * scale, 18 * scale);
    const world = mounted(
      { a: sheet(0, 0), b: sheet(48 * scale + 3, 12 * scale) },
      elastic,
      free("a"),
      free("b"),
    );
    const m = mass * scale ** 2;
    world.push(0, ["a"], makeImpulse(m, 0));
    const centre = world.sample(9).observation.pieces[1]!.centre;
    const { contacts, pieces } = world.sample(17).observation;
    // [LAW:behavior-not-structure] In free fall the common vertical velocity
    // drops out. Each endpoint's work is its own change in kinetic energy.
    for (const p of pieces) {
      expect(p.spin).toBeGreaterThan(1);
      const gain = p.mass * p.velocity[0] ** 2 + p.inertia * p.spin ** 2;
      const initial = p.key === "a" ? m : 0;
      expect(work(contacts, p.key) / m).toBeCloseTo(
        (gain - initial) / (2 * m),
        2,
      );
    }
    const b = pieces[1]!;
    const angularImpulse = contacts.reduce(
      (sum, c) => sum + (centre[1] - c.point[1]) * c.normalImpulse,
      0,
    );
    expect(angularImpulse / (b.inertia * b.spin)).toBeCloseTo(1, 4);
  },
);

test("friction opposes slip, turns the sliding sheet and dissipates more energy", () => {
  function glance(friction: number) {
    const world = mounted(
      { a: box(0), wall: box(48, -20, 16, 60) },
      { friction, restitution: 0.5 },
      free("a"),
    );
    world.push(0, ["a"], makeImpulse(mass, 1.5 * mass));
    return world.sample(9).observation;
  }
  const smooth = glance(0),
    rough = glance(1);
  const a = rough.pieces[0]!;
  expect(smooth.contacts.every((c) => c.tangentImpulse === 0)).toBe(true);
  expect(smooth.pieces[0]!.velocity[1]).toBeGreaterThan(1.5);
  expect(rough.contacts.some((c) => c.slip < 0 && c.tangentImpulse > 0)).toBe(
    true,
  );
  const friction = rough.contacts.reduce((sum, c) => sum + c.tangentImpulse, 0);
  expect(friction / mass).toBeCloseTo(
    1.5 + 9.81 * rough.simulatedSeconds - a.velocity[1],
    3,
  );
  expect(a.spin).toBeLessThan(-1);
  expect(Math.abs(a.velocity[1] + 0.024 * a.spin)).toBeLessThan(0.5);
  expect(work(rough.contacts, "a")).toBeLessThan(work(smooth.contacts, "a"));
});

test("moving a stop into a throw supplies work, withdrawing its surface leaves the path clear", () => {
  const surface = { friction: 0, restitution: 0.3 };
  function flight() {
    const cut = material("stop", { density: 1, cuts: [0.5] });
    const world = mounted(
      { a: box(0), stop: box(60) },
      surface,
      free("a"),
      hold("stop"),
      cut,
    );
    world.push(0, ["a"], makeImpulse(mass, 0));
    return world;
  }
  const fixed = flight().sample(25).observation;
  const first = fixed.contacts[0]!;
  expect(first.time).toBe(2 / 120);
  expect(first.a.key === "stop" ? first.a : first.b).toMatchObject({
    key: "stop",
    interval: [0, 0.5],
  });
  const rebound = fixed.pieces[0]!.velocity[0];
  expect(rebound).toBeLessThan(0);
  expect(work(fixed.contacts, "a")).toBeLessThan(0);
  expect(work(fixed.contacts, "stop")).toBe(0);

  const moving = flight();
  moving.fit(4, fit({ a: box(0), stop: box(40) }));
  const hit = moving.sample(25).observation;
  expect(hit.contacts[0]!.time).toBe(1 / 120);
  // Compare the fraction of approach speed recovered in the stop's frame.
  expect((hit.pieces[0]!.velocity[0] + 1) / 2).toBeCloseTo(rebound, 3);
  expect(hit.pieces[1]!.centre[0]).toBeCloseTo(0.052, 5);
  expect(hit.pieces[1]!.velocity[0]).toBe(0);
  expect(work(hit.contacts, "stop") / mass).toBeCloseTo(
    hit.pieces[0]!.velocity[0] - 1,
    4,
  );
  expect(work(hit.contacts, "a")).toBeGreaterThan(0);
  expect(work(hit.contacts, "a") + work(hit.contacts, "stop")).toBeLessThan(0);

  const removed = flight();
  removed.configure(
    4,
    resolve([[free("a"), solid("a", surface), hold("stop")]]),
  );
  const clear = removed.sample(25).observation;
  expect(clear.contacts).toEqual([]);
  expect(clear.pieces[0]!.velocity[0]).toBeCloseTo(1, 5);
});

test("restoring a removed pin preserves the previous hit, next impact and remaining travel", () => {
  const row = { a: box(0), b: box(51) };
  function flight() {
    const world = mounted(
      { ...row, stop: box(117), departing: box(230) },
      elastic,
      free("a"),
      free("b"),
      hold("stop"),
      free("departing"),
    );
    world.push(0, ["a"], makeImpulse(mass, 0));
    // The refit splits a tick and starts the incoming stop and a
    // retirement clock. The following solve is still waiting for paint.
    world.fit(4, fit({ ...row, stop: box(90) }));
    world.elapse(10);
    return world;
  }
  const control = flight();
  const live = flight();
  const saved = live.capture();
  live.fit(10, fit(row));
  const coasting = live
    .sample(25)
    .observation.pieces.find((p) => p.key === "stop")!;
  expect(coasting.status).toBe("retiring");
  expect(coasting.velocity[1]).toBeGreaterThan(0);

  const restored = saved.open(1010);
  atTestEnd("the restored solver", () => restored.dispose());
  const before = restored.sample(1010).observation;
  expect(before).toEqual(control.sample(10).observation);
  expect(before.contacts[0]!.time).toBe(0.004);
  expect(before.pieces.find((p) => p.key === "stop")!.velocity[0]).toBeCloseTo(
    -1,
  );
  const impact = restored.sample(1025).observation;
  expect(impact).toEqual(control.sample(25).observation);
  expect(work(impact.contacts, "stop")).toBeLessThan(0);
  expect(impact.contacts.every((c) => c.time > before.simulatedSeconds)).toBe(
    true,
  );
  const settled = restored.sample(1040).observation;
  expect(settled).toEqual(control.sample(40).observation);
  expect(settled.pieces.find((p) => p.key === "stop")!.velocity[0]).toBe(0);
  const keys = (now: number) =>
    restored.sample(now).observation.pieces.map((p) => p.key);
  expect(keys(1183)).toContain("departing");
  expect(keys(1184)).not.toContain("departing");

  // [LAW:behavior-not-structure] A second continuation has its own pin,
  // observations and clock, even after the first has spent all three.
  const replay = saved.open();
  atTestEnd("the replay solver", () => replay.dispose());
  expect(replay.sample(10).observation).toEqual(before);
  expect(replay.sample(25).observation).toEqual(impact);
});

test.each([1, 3])(
  "a packed row carries the strike to its far end at %d× size",
  (scale) => {
    const width = 48 * scale;
    const tile = (i: number) => box(i * width, 0, width, 18 * scale);
    const world = mounted(
      { a: tile(0), b: tile(1), c: tile(2) },
      elastic,
      free("a"),
      free("b"),
      free("c"),
    );
    const impulse = mass * scale ** 2;
    world.push(0, ["a"], makeImpulse(impulse, 0));
    const { pieces, contacts } = world.sample(17).observation;
    expect(contacts.some((c) => c.a.key === "c" || c.b.key === "c")).toBe(true);
    expect(pieces[2]!.velocity[0]).toBeGreaterThan(0.2);
    expect(
      pieces.reduce((sum, p) => sum + p.mass * p.velocity[0], 0) / impulse,
    ).toBeCloseTo(1, 4);
  },
);

test("a slow frame orders the rebound by solver interval", () => {
  const world = mounted(
    { left: box(-68), a: box(0), b: box(48), right: box(99) },
    elastic,
    free("a"),
    free("b"),
  );
  world.push(0, ["a"], makeImpulse(mass, 0));
  const { contacts } = world.sample(75).observation;
  const first = (key: string) =>
    contacts.find((c) => c.a.key === key || c.b.key === key)!.time;
  expect(first("b")).toBeCloseTo(0, 4);
  expect(first("right")).toBe(1 / 120);
  expect(first("left")).toBeGreaterThan(0.02);
  const times = contacts.map((c) => c.time);
  expect(times).toEqual([...times].sort((a, b) => a - b));
});

test("the nearer side of a gap recedes as the throw approaches the other span of the same sheet", () => {
  const spans = {
    ...box(0, 0, 84),
    triangles: [...rectangle(0, 0, 16, 18), ...rectangle(68, 0, 16, 18)],
  };
  const world = mounted({ a: box(17), spans }, elastic, free("a"));
  world.push(0, ["a"], makeImpulse(mass, 0));
  const { contacts, pieces } = world.sample(25).observation;
  expect(contacts[0]!.point[0] + contacts[0]!.separation / 2).toBeCloseTo(
    0.068,
    5,
  );
  expect(pieces[0]!.velocity[0]).toBeLessThan(0);
});

test("a spinning corner can cross a 3 px gap with no relative translation", () => {
  const world = mounted(
    { a: box(0), b: box(0, 21) },
    elastic,
    free("a"),
    free("b"),
  );
  const spin = 40;
  const impulse =
    (world.sample(0).observation.pieces[0]!.inertia * spin) / 0.024;
  world.kick(0, "a", point(0.25, 0.5), makeImpulse(0, -impulse));
  world.kick(0, "a", point(0.75, 0.5), makeImpulse(0, impulse));
  const start = world.sample(9).observation.pieces[0]!;
  const { contacts, pieces, simulatedSeconds } = world.sample(17).observation;
  expect(contacts[0]!.time).toBe(1 / 120);
  const cornerX =
    start.centre[0] +
    0.024 * Math.cos(start.angle) -
    0.009 * Math.sin(start.angle);
  expect(contacts[0]!.point[0]).toBeCloseTo(cornerX, 6);
  expect(pieces[0]!.spin).toBeLessThan(spin);
  expect(pieces[1]!.spin).toBeGreaterThan(0);
  const energy = pieces.reduce(
    (sum, p) =>
      sum +
      p.inertia * p.spin ** 2 +
      p.mass *
        (p.velocity[0] ** 2 + (p.velocity[1] - 9.81 * simulatedSeconds) ** 2),
    0,
  );
  expect(energy / (pieces[0]!.inertia * spin ** 2)).toBeCloseTo(1, 4);
});

test("drive and contact claims compose independently and reject conflicts before admission", () => {
  expect(() => resolve([[free("a")], [hold("a")]])).toThrow(/drive/);
  expect(() => resolve([[follow("a")], [free("a")]])).toThrow(/drive/);
  expect(() => resolve([[solid("a", elastic)], [solid("a", elastic)]])).toThrow(
    /solid/,
  );
  expect(() => hold("a", { speed: 0 })).toThrow(/speed/);
  expect(() => solid("a", { ...elastic, friction: -1 })).toThrow(/Friction/);
  expect(() => solid("a", { ...elastic, restitution: NaN })).toThrow(
    /restitution.*finite/i,
  );
});

test("pinning cancels a grip and releasing a moving pin carries its velocity across the change", () => {
  const world = mounted({ a: box(0) }, elastic, follow("a"), grab("a"));
  const [aPart] = world
    .sample(0, "explicit")
    .materials.find((m) => m.key === "a")!
    .fragments.map((f) => f.partId);
  const grip = world.pick({ key: "a", partId: aPart!, uv: [0.5, 0.5] })!;
  grip.move(0, [0.03, 0.009]);
  const surface = solid("a", elastic);
  world.configure(
    12,
    resolve([[surface, grab("a"), hold("a", { speed: 0.4 })]]),
  );
  expect(grip.valid).toBe(false);
  const pinned = world.sample(12).observation.pieces[0]!;
  expect(pinned.velocity).toEqual([0, 0]);
  world.fit(12, fit({ a: box(100) }));
  world.configure(32, resolve([[surface, free("a")]]));
  const released = world.sample(32).observation.pieces[0]!;
  expect(released.centre[0] - pinned.centre[0]).toBeCloseTo(0.008, 6);
  expect(released.velocity[0]).toBeCloseTo(0.4, 6);
  expect(world.sample(60).observation.pieces[0]!.velocity[1]).toBeGreaterThan(
    0,
  );
});

// [LAW:behavior-not-structure] Translating the whole scene cannot change
// a physical outcome. The trip ends at 200 ms, the instant of release.
test.each([0, 20, 50, 80, 100])(
  "a pin released at its arrival keeps no momentum when the scene starts at %d px",
  (x) => {
    const world = mounted({ a: box(x) }, elastic, hold("a", { speed: 0.4 }));
    world.fit(0, fit({ a: box(x + 80) }));
    world.sample(200, "explicit");
    world.configure(200, resolve([[solid("a", elastic), free("a")]]));
    const released = world.sample(200).observation.pieces[0]!;
    expect(released.centre[0]).toBeCloseTo((x + 80 + 24) / 1000, 6);
    expect(released.velocity[0]).toBe(0);
    const later = world.sample(300, "explicit").observation.pieces[0]!;
    expect(later.centre[0]).toBe(released.centre[0]);
  },
);

test("a pin released one tick before arrival keeps its full speed wherever the scene starts", () => {
  for (const x of [0, 20, 50, 80, 100]) {
    const world = mounted({ a: box(x) }, elastic, hold("a", { speed: 0.4 }));
    world.fit(0, fit({ a: box(x + 80) }));
    world.sample(195, "explicit");
    world.configure(195, resolve([[solid("a", elastic), free("a")]]));
    expect(world.sample(195).observation.pieces[0]!.velocity[0]).toBeCloseTo(
      0.4,
      6,
    );
  }
});

// [LAW:behavior-not-structure] A speed change retimes the rest of the trip
// from the distance still to travel, wherever the scene sits.
// 0.4 m/s for 25 ms, 1.28 m/s for 25 ms and 0.4 m/s again cover 10 + 32 + 38 px.
test.each([0, 400])(
  "a pin retimed twice arrives at 145 ms when the scene starts at %d px",
  (x) => {
    function trip(release: number) {
      const world = mounted({ a: box(x) }, elastic, hold("a", { speed: 0.4 }));
      const pin = (speed: number) =>
        resolve([[solid("a", elastic), hold("a", { speed })]]);
      world.fit(0, fit({ a: box(x + 80) }));
      world.configure(25, pin(1.28));
      world.configure(50, pin(0.4));
      world.sample(release, "explicit");
      world.configure(release, resolve([[solid("a", elastic), free("a")]]));
      return world.sample(release).observation.pieces[0]!;
    }
    const arrived = trip(145);
    expect(arrived.velocity[0]).toBe(0);
    expect(arrived.centre[0]).toBeCloseTo((x + 80 + 24) / 1000, 6);
    expect(trip(144).velocity[0]).toBeCloseTo(0.4, 6);
  },
);

// 0.4 m/s to 85.005 ms, 0.8 m/s to 135.005 ms, then 0.4 m/s covers the
// remaining 5.998 mm in 14.995 ms, ending at 150 ms between whole microseconds.
test.each([0, 5, 10, 15, 20])(
  "a pin retimed between whole microseconds arrives at 150 ms when the scene starts at %d px",
  (x) => {
    function trip(release: number) {
      const world = mounted({ a: box(x) }, elastic, hold("a", { speed: 0.4 }));
      const pin = (speed: number) =>
        resolve([[solid("a", elastic), hold("a", { speed })]]);
      world.fit(0, fit({ a: box(x + 80) }));
      world.configure(85.005, pin(0.8));
      world.configure(135.005, pin(0.4));
      world.sample(release, "explicit");
      world.configure(release, resolve([[solid("a", elastic), free("a")]]));
      return world.sample(release).observation.pieces[0]!;
    }
    expect(trip(150).velocity[0]).toBe(0);
    expect(trip(149).velocity[0]).toBeCloseTo(0.4, 6);
  },
);

test("a checkpoint between whole microseconds carries the retimed trip to its arrival", () => {
  const pin = (speed: number) =>
    resolve([[solid("a", elastic), hold("a", { speed })]]);
  const world = mounted({ a: box(20) }, elastic, hold("a", { speed: 0.4 }));
  world.fit(0, fit({ a: box(100) }));
  world.configure(85.005, pin(0.8));
  world.configure(135.005, pin(0.4));
  world.sample(140.0025, "explicit");
  const restored = world.capture().open(1140.0025);
  atTestEnd("the restored solver", () => restored.dispose());
  for (const [now, later] of [
    [149, 1149],
    [150, 1150],
  ] as const) {
    const live = world.sample(now, "explicit").observation;
    expect(restored.sample(later, "explicit").observation).toEqual(live);
  }
  expect(world.sample(150).observation.pieces[0]!.velocity[0]).toBe(0);
});

// [LAW:behavior-not-structure] Leaving the layout ends a pin the way a
// release does. Only static material leaves with its placement.
test.each([
  ["in transit", 0.4],
  ["at rest", 0],
])("removing a pin %s coasts exactly as releasing it first", (_, speed) => {
  function removed(releaseFirst: boolean) {
    const world = mounted({ a: box(0) }, elastic, hold("a", { speed: 0.4 }));
    if (speed) world.fit(0, fit({ a: box(80) }));
    world.sample(100, "explicit");
    if (releaseFirst)
      world.configure(100, resolve([[solid("a", elastic), free("a")]]));
    world.fit(100, { kind: "refit", members: new Map() });
    return world.sample(150, "explicit").observation.pieces;
  }
  const direct = removed(false);
  expect(direct).toEqual(removed(true));
  expect(direct[0]!.status).toBe("retiring");
  expect(direct[0]!.velocity[0]).toBeCloseTo(speed, 6);
  expect(direct[0]!.velocity[1]).toBeGreaterThan(0);
});

test("a pin reclaimed after removal holds the pose it fell to, carried by the layout", () => {
  const world = mounted({ a: box(0) }, elastic, hold("a"));
  world.fit(0, { kind: "refit", members: new Map() });
  const fallen = world.sample(100, "explicit").observation.pieces[0]!;
  expect(fallen.status).toBe("retiring");
  expect(fallen.velocity[1]).toBeGreaterThan(0);
  world.fit(100, fit({ a: box(10) }));
  const reclaimed = world.sample(100).observation.pieces[0]!;
  expect(reclaimed.status).toBe("fitted");
  // The fall stops and the layout's 10 px move starts at the default speed.
  expect(reclaimed.velocity).toEqual([1, 0]);
  expect(reclaimed.centre[1]).toBe(fallen.centre[1]);
  const carried = world.sample(200, "explicit").observation.pieces[0]!;
  expect(carried.centre[0]).toBeCloseTo(fallen.centre[0] + 0.01, 6);
  expect(carried.centre[1]).toBeCloseTo(fallen.centre[1], 6);
  expect(carried.velocity).toEqual([0, 0]);
});

test("a load falls silent on a held support", () => {
  const surface = { friction: 0.5, restitution: 0 };
  const world = mounted(
    { load: box(0), floor: box(-24, 21, 96) },
    surface,
    free("load"),
    hold("floor"),
  );
  for (let t = 100; t <= 3000; t += 100) world.sample(t);
  expect(world.moving).toBe(false);
  const rest = world.sample(3100).observation;
  expect(rest.pieces[0]!.velocity).toEqual([0, 0]);
  expect(rest.contacts).toEqual([]);
});

test("static material leaves with its placement", () => {
  const world = mounted({ a: box(0) }, elastic);
  world.fit(10, { kind: "refit", members: new Map() });
  expect(world.sample(20).observation.pieces).toEqual([]);
});

test("a resting pin's speed affects its next journey without advancing a neighboring spring", () => {
  const sheets = { stop: box(160), job: box(0) };
  const world = mounted(sheets, elastic, hold("stop"), follow("job"));
  world.push(0, ["job"], makeImpulse(mass, 0));
  const before = world.sample(12).observation;
  const rules = [solid("stop", elastic), solid("job", elastic), follow("job")];
  // [LAW:behavior-not-structure] A needless solver boundary at 12 ms
  // would integrate the fractional tick and change the job's trajectory.
  expect(
    world.configure(12, resolve([[...rules, hold("stop", { speed: 0.25 })]])),
  ).toBe(false);
  expect(world.sample(12).observation).toEqual(before);
  world.fit(12, fit({ ...sheets, stop: box(200) }));
  expect(world.sample(12).observation.pieces[0]!.velocity[0]).toBeCloseTo(
    0.25,
    6,
  );
  expect(() =>
    world.configure(
      16,
      resolve([
        [
          ...rules,
          hold("stop", { speed: 1 }),
          material("job", { density: 2, cuts: [] }),
        ],
      ]),
    ),
  ).toThrow(/material/);
  expect(world.sample(20).observation.pieces[0]!.velocity[0]).toBeCloseTo(
    0.25,
    6,
  );
});

test("an input before paint retains a solved hit, clipping withdraws the next obstacle", () => {
  const surface = { friction: 0, restitution: 0 };
  const sheets = { a: box(0), b: box(51), stop: box(102) };
  const world = mounted(sheets, surface, free("a"), free("b"));
  world.push(0, ["a"], makeImpulse(mass, 0));
  const clipped = fit(sheets);
  const members = new Map(clipped.members);
  members.set("stop", { status: "clipped" });
  world.fit(10, { kind: "refit", members });
  const { pieces, contacts } = world.sample(25).observation;
  expect(contacts[0]!.time).toBe(1 / 120);
  expect(contacts.every((c) => c.a.key !== "stop" && c.b.key !== "stop")).toBe(
    true,
  );
  expect(pieces[1]!.velocity[0]).toBeCloseTo(0.5, 3);
});

test("a floor bears the weight, falls silent at rest and wakes its load on removal", () => {
  const surface = { friction: 0.5, restitution: 0 };
  const world = mounted(
    { load: box(0), floor: box(-24, 21, 96) },
    surface,
    free("load"),
  );
  const landing = world.sample(100).observation;
  const first = landing.contacts[0]!;
  expect(first.point[1] + first.separation / 2).toBeCloseTo(0.021, 6);
  const support = world.sample(200).observation;
  const impulse = support.contacts.reduce((sum, c) => sum + c.normalImpulse, 0);
  expect(impulse / (mass * 9.81 * 0.1)).toBeCloseTo(1, 1);
  expect(work(support.contacts, "load")).toBeLessThanOrEqual(1e-8);

  for (let t = 300; t <= 3000; t += 100) world.sample(t);
  expect(world.moving).toBe(false);
  const asleep = world.sample(4000).observation;
  expect(asleep.contacts).toEqual([]);
  expect(asleep.pieces[0]!.centre[1]).toBeCloseTo(0.012, 3);
  const rebound = solid("floor", { ...surface, restitution: 0.4 });
  expect(
    world.configure(
      4000,
      resolve([[free("load"), solid("load", surface), rebound]]),
    ),
  ).toBe(false);
  expect(world.moving).toBe(false);
  world.configure(4000, resolve([[free("load"), solid("load", surface)]]));
  const falling = world.sample(4050).observation;
  expect(falling.contacts).toEqual([]);
  expect(falling.pieces[0]!.velocity[1]).toBeCloseTo(9.81 * 0.05, 4);
});

test("a sleeping pair keeps its pending friction change across reconstruction and wake", () => {
  const smooth = { friction: 0, restitution: 0 };
  const world = mounted(
    { load: box(0), floor: box(-24, 21, 96) },
    smooth,
    free("load"),
  );
  for (let t = 100; t <= 3000; t += 100) world.sample(t);
  expect(world.moving).toBe(false);
  const rough = solid("floor", { friction: 1, restitution: 0 });
  const rules = [free("load"), solid("load", smooth), rough];
  expect(world.configure(3000, resolve([rules]))).toBe(false);
  expect(world.moving).toBe(false);

  // [LAW:behavior-not-structure] The load must stay asleep until pushed.
  // Only its first slide can reveal whether the new friction survived.
  const restored = world.capture().open();
  atTestEnd("the restored solver", () => restored.dispose());
  expect(restored.moving).toBe(false);
  expect(restored.sample(4000).observation).toEqual(
    world.sample(4000).observation,
  );
  function wake(scene: Dynamics<string>) {
    scene.push(4000, ["load"], makeImpulse(0.15 * mass, 0));
    return scene.sample(4025).observation;
  }
  const slide = wake(world);
  expect(slide.contacts.some((c) => c.tangentImpulse !== 0)).toBe(true);
  expect(slide.pieces[0]!.velocity[0]).toBeLessThan(0.14);
  expect(wake(restored)).toEqual(slide);
});

test("a friction change reaches an existing contact and the new rebound applies on the next strike", () => {
  const rough = { friction: 0.5, restitution: 0 };
  const world = mounted(
    { load: box(0), floor: box(-24, 21, 96) },
    rough,
    free("load"),
    grab("load"),
  );
  for (let t = 100; t <= 3000; t += 100) world.sample(t);
  expect(world.moving).toBe(false);
  const [loadPart] = world
    .sample(3000, "explicit")
    .materials.find((m) => m.key === "load")!
    .fragments.map((f) => f.partId);
  const grip = world.pick({ key: "load", partId: loadPart!, uv: [0.5, 0.5] })!;
  const rules = [
    free("load"),
    grab("load"),
    solid("load", { friction: 0, restitution: 0 }),
  ];
  const smooth = solid("floor", { friction: 0, restitution: 0 });
  expect(world.configure(3000, resolve([[...rules, smooth]]))).toBe(true);
  expect(world.moving).toBe(true);
  expect(grip.valid).toBe(true);
  world.push(3000, ["load"], makeImpulse(0.15 * mass, 0));
  const glide = world.sample(3025).observation;
  expect(glide.contacts.length).toBeGreaterThan(0);
  expect(glide.contacts.every((c) => c.tangentImpulse === 0)).toBe(true);
  expect(glide.pieces[0]!.velocity[0]).toBeCloseTo(0.15, 5);
  world.push(3025, ["load"], makeImpulse(-0.15 * mass, -0.4 * mass));
  world.configure(3050, resolve([[...rules, solid("floor", elastic)]]));
  const landing = world.sample(3115).observation;
  expect(landing.contacts.length).toBeGreaterThan(0);
  expect(landing.pieces[0]!.velocity[1]).toBeLessThan(-0.01);
  expect(grip.valid).toBe(true);
});

test("a pinned triangle keeps its acquired offset when the speed changes during a resize", () => {
  function triangle(w: number, h: number): Bounds {
    return {
      ...box(0, 0, w, h),
      triangles: [
        [
          [0, 0],
          [w, 0],
          [0, h],
        ],
      ],
    };
  }
  const world = mounted({ a: triangle(48, 18) }, elastic, free("a"));
  world.push(0, ["a"], makeImpulse(mass / 2, 0));
  const pin = (speed: number) =>
    resolve([[solid("a", elastic), hold("a", { speed })]]);
  world.configure(10, pin(0.5));
  const pinned = world.sample(10).observation.pieces[0]!;
  expect(pinned.centre[0]).toBeCloseTo(0.026, 6);

  // The box centre moves by (24, 18) px, the triangle's centroid by (16, 12).
  world.fit(10, fit({ a: triangle(96, 54) }));
  const moving = world.sample(35).observation.pieces[0]!;
  expect(moving.velocity[0]).toBeCloseTo(0.4, 6);
  expect(moving.velocity[1]).toBeCloseTo(0.3, 6);
  // 25 ms at 0.5 m/s leaves 17.5 mm to the original destination.
  // At 1 m/s the pin arrives at 52.5 ms, before the old 70 ms arrival.
  world.configure(35, pin(1));
  const faster = world.sample(35).observation.pieces[0]!;
  expect(faster.velocity[0]).toBeCloseTo(0.8, 5);
  expect(faster.velocity[1]).toBeCloseTo(0.6, 5);
  const arrived = world.sample(60).observation.pieces[0]!;
  expect(arrived.centre[0] - pinned.centre[0]).toBeCloseTo(0.016, 6);
  expect(arrived.centre[1] - pinned.centre[1]).toBeCloseTo(0.012, 6);
  expect(arrived.velocity).toEqual([0, 0]);
});

test.each([10, 17])(
  "replacing the fit at %d ms publishes the earlier strike once",
  (now) => {
    const world = mounted(
      { a: box(0), b: box(51) },
      { friction: 0, restitution: 0 },
      free("a"),
      free("b"),
    );
    world.push(0, ["a"], makeImpulse(mass, 0));
    world.fit(now, { ...fit({ next: box(0) }), kind: "replace" });
    const { pieces, contacts } = world.sample(now).observation;
    expect(pieces.map((p) => p.key)).toEqual(["next"]);
    expect(contacts[0]?.time).toBe(1 / 120);
    const impulse = contacts.reduce((sum, c) => sum + c.normalImpulse, 0);
    expect(impulse / mass).toBeCloseTo(0.5, 4);
    expect(world.sample(now).observation.contacts).toEqual([]);
  },
);

test("two convex faces preserve the open V of a four-triangle Powerline piece", () => {
  const sheet: Bounds = {
    originPx: [0, 0],
    sizePx: [20, 18],
    triangles: [
      [
        [0, 0],
        [12, 0],
        [20, 9],
      ],
      [
        [0, 0],
        [20, 9],
        [8, 9],
      ],
      [
        [8, 9],
        [20, 9],
        [12, 18],
      ],
      [
        [8, 9],
        [12, 18],
        [0, 18],
      ],
    ],
  };
  const desc = footprint(cut(sheet, [])[0]!, sheet);
  expect(desc.shape).toMatchObject({
    shapes: [
      expect.any(rapier.ConvexPolygon),
      expect.any(rapier.ConvexPolygon),
    ],
  });
  const solver = new rapier.World({ x: 0, y: 0 });
  atTestEnd("the Powerline contact shape", () => solver.free());
  const collider = solver.createCollider(desc);
  // At x = 4 px, the upper and lower wings are solid but the middle is empty.
  const hits = [2, 9, 16].map((y) =>
    collider.containsPoint({ x: -0.006, y: (y - 9) / 1000 }),
  );
  expect(hits).toEqual([true, false, true]);
});

test("a notched piece preserves its empty space, off-centre spin and late contact restore", () => {
  // L-notch: [0..24 x 0..18] + [24..48 x 9..18], notch open at [24..48 x 0..9].
  const lShape = (x: number, y = 0): Bounds => ({
    originPx: [x, y],
    sizePx: [48, 18],
    triangles: [...rectangle(0, 0, 24, 18), ...rectangle(24, 9, 24, 9)],
  });
  const bullet = (x: number, y: number): Bounds => box(x, y, 6, 6);
  const world = new Dynamics<string>();
  atTestEnd("the motion solver", () => world.dispose());
  // Start without solid on the notched piece, capture, restore, then enable solid.
  world.configure(
    0,
    resolve([[free("notch"), free("shot"), solid("shot", elastic)]]),
  );
  world.fit(0, fit({ notch: lShape(0, 0), shot: bullet(48, 1) }));
  const restored = world.capture().open();
  atTestEnd("the restored notched solver", () => restored.dispose());

  for (const scene of [world, restored]) {
    scene.configure(
      0,
      resolve([
        [
          free("notch"),
          solid("notch", elastic),
          free("shot"),
          solid("shot", elastic),
        ],
      ]),
    );
    scene.push(0, ["shot"], makeImpulse(-0.006 * 0.006, 0));
  }
  const live = world.sample(34).observation;
  expect(restored.sample(34).observation).toEqual(live);
  // The shot enters the notch past x=48 and hits the inner wall at x=24 above CoM (y=10.5).
  const first = live.contacts[0]!;
  expect(first.point[0] - first.separation / 2).toBeCloseTo(0.024, 5);
  expect(live.pieces.find((p) => p.key === "notch")!.spin).toBeLessThan(-1);
  expect(
    live.pieces.find((p) => p.key === "shot")!.velocity[0],
  ).toBeGreaterThan(0);
});

test("a slider crosses internal compound seams smoothly", () => {
  const steppedFloor: Bounds = {
    originPx: [0, 20],
    sizePx: [100, 20],
    triangles: [
      ...rectangle(0, 0, 50, 20),
      ...rectangle(50, 0, 50, 20),
      ...rectangle(80, -10, 20, 10),
    ],
  };
  const world = mounted(
    { floor: steppedFloor, slider: box(2, 2, 16, 18) },
    { friction: 0, restitution: 0 },
    free("slider"),
  );
  const sliderMass = 0.016 * 0.018;
  world.push(0, ["slider"], makeImpulse(sliderMass, 0));
  const { pieces } = world.sample(65).observation;
  const slider = pieces.find((p) => p.key === "slider")!;
  expect(slider.centre[0]).toBeGreaterThan(0.055);
  expect(slider.velocity[0]).toBeCloseTo(1, 3);
  expect(Math.abs(slider.spin)).toBeLessThan(0.05);
});

test("toggling solid off wakes a resting load and re-enabling with new friction before a step refreshes the contact", () => {
  const rough = { friction: 0.8, restitution: 0 };
  const world = mounted(
    { load: box(0), floor: box(-24, 21, 96) },
    rough,
    free("load"),
  );
  for (let t = 100; t <= 3000; t += 100) world.sample(t);
  expect(world.moving).toBe(false);

  // Removing solid from the load itself wakes it under gravity.
  const withoutLoadSolid = world.capture().open();
  atTestEnd("the unsolidified load solver", () => withoutLoadSolid.dispose());
  withoutLoadSolid.configure(
    3000,
    resolve([[free("load"), solid("floor", rough)]]),
  );
  expect(
    withoutLoadSolid.sample(3050).observation.pieces[0]!.velocity[1],
  ).toBeGreaterThan(0.4);

  // Removing and immediately re-adding solid with friction=0 before a step refreshes the manifold.
  world.configure(3000, resolve([[free("load"), solid("floor", rough)]]));
  world.configure(
    3000,
    resolve([
      [
        free("load"),
        solid("load", { friction: 0, restitution: 0 }),
        solid("floor", { friction: 0, restitution: 0 }),
      ],
    ]),
  );
  world.push(3000, ["load"], makeImpulse(0.15 * mass, 0));
  const glide = world.sample(3025).observation;
  expect(glide.contacts.length).toBeGreaterThan(0);
  expect(glide.contacts.every((c) => c.tangentImpulse === 0)).toBe(true);
  expect(glide.pieces[0]!.velocity[0]).toBeCloseTo(0.15, 5);
});

test("enabling solid on overlapping sleeping bodies wakes both sides", () => {
  const world = new Dynamics<string>();
  atTestEnd("the overlapping motion solver", () => world.dispose());
  world.configure(0, resolve([[follow("a"), follow("b")]]));
  world.fit(0, fit({ a: box(0, 0, 48, 18), b: box(36, 0, 48, 18) }));
  expect(world.moving).toBe(false);
  expect(
    world.configure(
      0,
      resolve([
        [follow("a"), follow("b"), solid("a", elastic), solid("b", elastic)],
      ]),
    ),
  ).toBe(true);
  expect(world.moving).toBe(true);
  const { pieces } = world.sample(12).observation;
  expect(pieces[0]!.centre[0]).toBeLessThan(0.024);
  expect(pieces[1]!.centre[0]).toBeGreaterThan(0.06);
});

test("overlapping scene-only fragments remain asleep until ordinary material touches them", () => {
  const solver = new rapier.World({ x: 0, y: 0 });
  const solids = new Solids<string>(solver);
  atTestEnd("sleeping fragments", () => {
    solids.dispose();
    solver.free();
  });
  const surface = resolve([
    [solid("chip", { ...elastic, fragmentContacts: "scene" })],
  ]).solids.get("chip")!;
  const wake = jest.fn();
  function add(id: number, detached: boolean) {
    const body = solver.createRigidBody(rapier.RigidBodyDesc.dynamic());
    const collider = solver.createCollider(
      rapier.ColliderDesc.ball(0.01),
      body,
    );
    solids.expose(
      undefined,
      id,
      "chip",
      { kind: "rigid", body, collider },
      [0, 1],
      { wake },
      detached ? detachedSurface(surface) : surface,
    );
    body.sleep();
  }
  add(1, true);
  add(2, true);
  solids.wakeOverlaps();
  expect(wake).not.toHaveBeenCalled();
  expect(solids.touches()).toHaveLength(1);
  add(3, false);
  solids.wakeOverlaps();
  expect(wake).toHaveBeenCalled();
});

test("a distant sleeper adds no pair scan or contact tests to a dense edit", () => {
  const world = new Dynamics<string>();
  atTestEnd("distant sleeper", () => world.dispose());
  const sleeper = [follow("load"), solid("load", elastic)];
  const keys = Array.from({ length: 32 }, (_, i) => "tile" + i);
  world.configure(0, resolve([sleeper]));
  world.fit(
    0,
    fit({
      load: box(500),
      ...Object.fromEntries(keys.map((key) => [key, box(0)])),
    }),
  );
  expect(world.moving).toBe(false);
  // [LAW:verifiable-goals] Distinguish an empty spatial query from enumerating
  // the whole burst, even if every candidate is rejected before narrow phase.
  const pairs = jest.spyOn(rapier.Bvh.prototype, "intersectingPairs");
  const contacts = jest.spyOn(rapier.Collider.prototype, "contactCollider");
  atTestEnd("overlap query counters", () => {
    pairs.mockRestore();
    contacts.mockRestore();
  });
  world.configure(
    0,
    resolve([sleeper, keys.map((key) => solid(key, elastic))]),
  );
  expect(world.moving).toBe(false);
  expect(pairs).not.toHaveBeenCalled();
  expect(contacts).not.toHaveBeenCalled();
});

test("enabling a sleeping solid inside an unchanged fixed body wakes it", () => {
  const world = new Dynamics<string>();
  atTestEnd("new solid against a wall", () => world.dispose());
  const existing = [follow("load"), solid("wall", elastic)];
  world.configure(0, resolve([existing]));
  world.fit(0, fit({ load: box(0), wall: box(36) }));
  expect(world.moving).toBe(false);
  world.configure(0, resolve([existing, [solid("load", elastic)]]));
  expect(world.moving).toBe(true);
  expect(world.sample(12).observation.pieces[0]!.centre[0]).toBeLessThan(0.024);
});

// [LAW:behavior-not-structure] A notched compound rotates around its true
// off-centre inertia rather than its bounding box, and an open notch sweeps
// past an interior neighbor without phantom contact.
test("a spinning notched piece transfers spin around its off-centre mass and clears its open notch", () => {
  const lShape = (x: number, y = 0): Bounds => ({
    originPx: [x, y],
    sizePx: [48, 18],
    triangles: [...rectangle(0, 0, 24, 18), ...rectangle(24, 9, 24, 9)],
  });
  const spin = 40;
  const hitWorld = mounted(
    { notch: lShape(0, 0), floor: box(0, 21, 56, 18) },
    elastic,
    free("notch"),
    free("floor"),
  );
  const notchInertia = hitWorld.sample(0).observation.pieces[0]!.inertia;
  const couple = (notchInertia * spin) / 0.024;
  hitWorld.kick(0, "notch", point(0.25, 0.75), makeImpulse(0, -couple));
  hitWorld.kick(0, "notch", point(0.75, 0.75), makeImpulse(0, couple));
  const saved = hitWorld.capture();
  const hit = hitWorld.sample(17).observation;
  const { contacts, pieces, simulatedSeconds } = hit;
  expect(contacts[0]!.time).toBe(1 / 120);
  expect(contacts[0]!.point[0]).toBeGreaterThan(0.044);
  expect(pieces[0]!.spin).toBeLessThan(spin);
  expect(pieces[1]!.spin).toBeGreaterThan(0);
  expect(
    pieces.reduce((sum, p) => sum + p.mass * p.velocity[0], 0),
  ).toBeCloseTo(0, 7);
  expect(
    pieces.reduce(
      (sum, p) => sum + p.mass * (p.velocity[1] - 9.81 * simulatedSeconds),
      0,
    ),
  ).toBeCloseTo(0, 6);
  const initialEnergy = 0.5 * notchInertia * spin ** 2;
  const finalEnergy = pieces.reduce(
    (sum, p) =>
      sum +
      0.5 *
        (p.inertia * p.spin ** 2 +
          p.mass *
            (p.velocity[0] ** 2 +
              (p.velocity[1] - 9.81 * simulatedSeconds) ** 2)),
    0,
  );
  expect(finalEnergy / initialEnergy).toBeCloseTo(1, 4);
  expect(
    (work(contacts, "notch") + work(contacts, "floor")) / initialEnergy,
  ).toBeCloseTo((finalEnergy - initialEnergy) / initialEnergy, 3);
  const restored = saved.open();
  atTestEnd("the restored spinning notch", () => restored.dispose());
  expect(restored.sample(17).observation).toEqual(hit);

  // A probe seated inside the [24..48 x 0..9] cutout stays untouched as the shelf swings away.
  const missWorld = mounted(
    { notch: lShape(0, 0), probe: box(41, 1, 6, 6) },
    elastic,
    free("notch"),
    free("probe"),
  );
  const missCouple = (notchInertia * 25) / 0.024;
  missWorld.kick(0, "notch", point(0.25, 0.75), makeImpulse(0, -missCouple));
  missWorld.kick(0, "notch", point(0.75, 0.75), makeImpulse(0, missCouple));
  const miss = missWorld.sample(17).observation;
  expect(miss.contacts).toEqual([]);
  const probe = miss.pieces.find((p) => p.key === "probe")!;
  expect(probe.velocity[0]).toBe(0);
  expect(probe.spin).toBe(0);
});

test("two simultaneously translating and spinning sheets collide mid-flight only when both motions combine", () => {
  const speed = 1,
    spin = 15;
  function launch(translate: boolean, rotate: boolean) {
    const world = mounted(
      { a: box(0, 0), b: box(54, 19) },
      elastic,
      free("a"),
      free("b"),
    );
    const inertia = world.sample(0).observation.pieces[0]!.inertia;
    if (translate) {
      world.push(0, ["a"], makeImpulse(mass * speed, 0));
      world.push(0, ["b"], makeImpulse(-mass * speed, 0));
    }
    if (rotate) {
      const couple = (inertia * spin) / 0.024;
      for (const key of ["a", "b"]) {
        world.kick(0, key, point(0.25, 0.5), makeImpulse(0, -couple));
        world.kick(0, key, point(0.75, 0.5), makeImpulse(0, couple));
      }
    }
    return { inertia, observation: world.sample(17).observation };
  }
  // Neither translation across the 1 px vertical clearance nor in-place spin reaches the other sheet.
  expect(launch(true, false).observation.contacts).toEqual([]);
  expect(launch(false, true).observation.contacts).toEqual([]);

  const { inertia, observation } = launch(true, true);
  const { contacts, pieces, simulatedSeconds } = observation;
  expect(contacts.length).toBeGreaterThan(0);
  expect(contacts[0]!.time).toBe(1 / 120);
  expect(contacts[0]!.duration).toBeGreaterThan(0);
  // This is a glancing impact. Each body must receive the impulse along
  // Rapier's solved normal, with a moment about its own centre.
  for (const [i, piece] of pieces.entries()) {
    const j = contacts.reduce(
      (total, c) =>
        total +
        (c.b.key === piece.key ? 1 : -1) * c.normalImpulse * c.normal[0],
      0,
    );
    expect(Math.abs(j)).toBeGreaterThan(0);
    expect(piece.velocity[0]).toBeCloseTo(
      (i === 0 ? speed : -speed) + j / mass,
      5,
    );
    expect(piece.spin).not.toBeCloseTo(spin);
  }
  expect(
    pieces.reduce((sum, p) => sum + p.mass * p.velocity[0], 0),
  ).toBeCloseTo(0, 7);
  expect(
    pieces.reduce(
      (sum, p) => sum + p.mass * (p.velocity[1] - 9.81 * simulatedSeconds),
      0,
    ),
  ).toBeCloseTo(0, 6);
  const initialEnergy = mass * speed ** 2 + inertia * spin ** 2;
  const finalEnergy = pieces.reduce(
    (sum, p) =>
      sum +
      0.5 *
        (p.inertia * p.spin ** 2 +
          p.mass *
            (p.velocity[0] ** 2 +
              (p.velocity[1] - 9.81 * simulatedSeconds) ** 2)),
    0,
  );
  expect(finalEnergy / initialEnergy).toBeCloseTo(1, 1);
  expect(
    (work(contacts, "a") + work(contacts, "b")) / initialEnergy,
  ).toBeCloseTo((finalEnergy - initialEnergy) / initialEnergy, 2);
});

test("a spinning corner landing partway through a tick transfers spin without subdividing the solve", () => {
  const spin = 40;
  const targetTime = 1 / 120 / 4;
  const topY =
    9 + Math.hypot(24, 9) * Math.sin(Math.atan2(9, 24) + spin * targetTime);
  const world = mounted(
    { a: box(0, 0), b: box(0, topY) },
    elastic,
    free("a"),
    free("b"),
  );
  const couple =
    (world.sample(0).observation.pieces[0]!.inertia * spin) / 0.024;
  world.kick(0, "a", point(0.25, 0.5), makeImpulse(0, -couple));
  world.kick(0, "a", point(0.75, 0.5), makeImpulse(0, couple));
  const { contacts, pieces } = world.sample(17).observation;
  expect(contacts.length).toBeGreaterThan(0);
  expect(contacts[0]!.duration).toBe(1 / 120);
  expect(pieces[1]!.spin).toBeGreaterThan(0);
});

test("a receding sheet reversed by a continuous drive loads the stop in the same solve", () => {
  const accel = 80,
    v0 = -0.2,
    gap = 0.0005;
  const world = mounted(
    { a: box(0, 0), stop: box(48 + gap * 1000, 0) },
    { friction: 0, restitution: 0 },
    drive("a", { x: accel * mass, y: 0 }),
  );
  world.push(0, ["a"], makeImpulse(mass * v0, 0));
  const { contacts, pieces } = world.sample(9).observation;
  expect(contacts.length).toBeGreaterThan(0);
  expect(contacts[0]!.time).toBe(0);
  expect(contacts[0]!.separation).toBeCloseTo(gap, 6);
  expect(pieces[0]!.centre[0]).toBeLessThanOrEqual(0.024 + gap + 1e-4);
});

test("a predicted contact carries pressure once its witnesses reach the floor", () => {
  const world = mounted(
    { load: box(24), floor: box(0, 18.1, 96) },
    { friction: 0, restitution: 0 },
    free("load"),
  );
  world.push(0, ["load"], makeImpulse(0, mass * 0.02));
  const first = world.sample(1000 / 120, "explicit").observation;
  const area = 0.048 * 0.001;
  expect(first.contacts[0]!.separation).toBeCloseTo(0.0001, 7);
  expect(contactStress(first.contacts, area)).toBeUndefined();

  const load = first.pieces.find((p) => p.key === "load")!;
  const gap = 0.0181 - (load.centre[1] + 0.009);
  expect(gap).toBeLessThan(0);
  const second = world.sample(2000 / 120, "explicit").observation;
  expect(second.contacts[0]!.separation).toBeCloseTo(gap, 7);
  expect(contactStress(second.contacts, area)!.pressure).toBeGreaterThan(0);
});

test("a tilted sheet accelerating from rest under follow torque loads the stop in the first solve", () => {
  const world = mounted({ a: box(0, 0) }, elastic, follow("a"));
  const inertia = world.sample(0).observation.pieces[0]!.inertia;
  const startCouple = (inertia * 70) / 0.024;
  world.kick(0, "a", point(0.25, 0.5), makeImpulse(0, -startCouple));
  world.kick(0, "a", point(0.75, 0.5), makeImpulse(0, startCouple));
  world.configure(12, resolve([[hold("a"), solid("a", elastic)]]));
  const tilted = world.sample(12, "explicit").observation.pieces[0]!;
  expect(tilted.spin).toBe(0);
  expect(tilted.velocity).toEqual([0, 0]);
  expect(tilted.angle).toBeGreaterThan(0.55);
  // Above atan2(9, 24), (+24, -9) px is the global rightmost corner and swings further right (+x) as angle unwinds.
  const rightTipX =
    24 + 24 * Math.cos(tilted.angle) + 9 * Math.sin(tilted.angle);
  world.fit(
    12,
    fit({ a: box(0, 0), stop: box(rightTipX + 0.05, -10, 18, 40) }),
  );
  world.configure(
    12,
    resolve([[follow("a"), solid("a", elastic), solid("stop", elastic)]]),
  );
  const { contacts } = world.sample(12 + 1000 / 120, "explicit").observation;
  expect(contacts.length).toBeGreaterThan(0);
  expect(contacts[0]!.time).toBe(0.012);
  expect(contacts[0]!.duration).toBe(1 / 120);
});

test("only active observers pay for touch queries and changing observers refreshes an idle world", () => {
  const w = rig<"a" | "b">();
  w.rules.use(solid("a", elastic));
  const removeB = w.rules.use(solid("b", elastic));
  w.fit({ a: box(0), b: box(48) });
  // [LAW:verifiable-goals] Count native pair searches, independent of machine speed.
  const searches = jest.spyOn(rapier.Bvh.prototype, "intersectingPairs");
  atTestEnd("native pair search counter", () => searches.mockRestore());
  expect(w.sample(0).touches).toBeUndefined();
  expect(searches).not.toHaveBeenCalled();

  const first = w.rules.use(observeTouches());
  expect(w.changes.at(-1)).toBe(true);
  const second = w.rules.use(observeTouches());
  first();
  const observed = w.sample(10);
  expect(observed.touches).toHaveLength(1);
  expect(observed.contacts).toEqual([]);
  expect(w.solver.active).toBe(false);
  expect(searches).toHaveBeenCalledTimes(1);

  removeB();
  expect(w.changes.at(-1)).toBe(true);
  expect(w.sample(10).touches).toEqual([]);
  second();
  expect(w.changes.at(-1)).toBe(true);
  w.rules.use(solid("b", elastic));
  expect(w.sample(20).touches).toBeUndefined();
  expect(searches).toHaveBeenCalledTimes(1);
  expect(observed.touches).toHaveLength(1);
});

test("dated Observation.touches distinguishes sustained, sleeping, compound-notch, and soft-interior contact from predictive gap impulses", () => {
  const dull = { friction: 0.3, restitution: 0 };
  const softSheet = {
    density: 1,
    cuts: [] as const,
    elastic: { depth: 0.005, modulus: 120000, drag: 28, maxStrain: 0.25 },
  };

  // 1. Constrained predictive impulse across a 1.2 mm gap emits an impulse with separation > 0
  // while remaining geometrically separated; once seated and asleep, observation.touches persists while contacts is empty.
  const railWorld = new Dynamics<"guide" | "car" | "stop">();
  atTestEnd("the predictive-gap rail solver", () => railWorld.dispose());
  railWorld.configure(
    0,
    resolve([
      [
        observeTouches(),
        hold("guide"),
        rail(
          { key: "guide", at: point(0.5, 0.5) },
          { key: "car", at: point(0.5, 0.5) },
          { axis: "x" },
        ),
        drive("car", { x: 0.015, y: 0 }),
        solid("car", { friction: 0, restitution: 0 }),
        solid("stop", { friction: 0, restitution: 0 }),
      ],
    ]),
  );
  railWorld.fit(0, {
    kind: "refit",
    members: new Map([
      ["guide", { status: "fitted", sheet: box(0, 0) }],
      ["car", { status: "fitted", sheet: box(0, 0) }],
      ["stop", { status: "fitted", sheet: box(49.2, 0) }],
    ]),
  });
  railWorld.push(0, ["car"], makeImpulse(mass * 0.04, 0));
  const tick1 = railWorld.sample(1000 / 120, "explicit").observation;
  expect(tick1.contacts.length).toBeGreaterThan(0);
  expect(tick1.contacts.every((c) => c.separation > 0)).toBe(true);
  expect(tick1.touches).toEqual([]);

  for (let i = 2; i <= 180; i++) railWorld.sample((i * 1000) / 120, "explicit");
  expect(railWorld.moving).toBe(false);
  const seatedObs = railWorld.sample(
    (181 * 1000) / 120,
    "explicit",
  ).observation;
  expect(seatedObs.contacts).toEqual([]);
  expect(seatedObs.touches).toHaveLength(1);
  expect(
    [seatedObs.touches![0]!.a.key, seatedObs.touches![0]!.b.key].sort(),
  ).toEqual(["car", "stop"]);
  expect(seatedObs.touches![0]!.separation).toBeLessThanOrEqual(2e-6);
  expect(seatedObs.touches![0]!.point[0]).toBeCloseTo(0.0492, 3);

  // Separating stop across a 2 mm gap clears geometric touch at that sample.
  railWorld.fit((181 * 1000) / 120, {
    kind: "refit",
    members: new Map([
      ["guide", { status: "fitted", sheet: box(0, 0) }],
      ["car", { status: "fitted", sheet: box(0, 0) }],
      ["stop", { status: "fitted", sheet: box(52, 0) }],
    ]),
  });
  expect(
    railWorld.sample((181 * 1000) / 120, "explicit").observation.touches,
  ).toEqual([]);

  // 2. One elastic strip resting and sleeping on another elastic strip reports geometric touch
  // even though soft-on-soft produces no manifold witnesses in observation.contacts, and removing solid clears it.
  const stack = new Dynamics<"top" | "mid" | "shelf">();
  atTestEnd("the soft-on-soft touch solver", () => stack.dispose());
  const stackRules = (topSolid: boolean) =>
    resolve([
      [
        observeTouches(),
        free("top"),
        free("mid"),
        hold("shelf"),
        material("top", softSheet),
        material("mid", softSheet),
        ...(topSolid ? [solid("top", dull)] : []),
        solid("mid", dull),
        solid("shelf", dull),
      ],
    ]);
  stack.configure(0, stackRules(true));
  stack.fit(0, {
    kind: "refit",
    members: new Map([
      ["top", { status: "fitted", sheet: box(0, 0, 40, 12) }],
      ["mid", { status: "fitted", sheet: box(0, 14, 40, 12) }],
      ["shelf", { status: "fitted", sheet: box(0, 28, 40, 12) }],
    ]),
  });
  for (let i = 1; i <= 240; i++) stack.sample((i * 1000) / 120, "explicit");
  expect(stack.moving).toBe(false);
  const stackObs = stack.sample((241 * 1000) / 120, "explicit").observation;
  expect(stackObs.contacts).toEqual([]);
  const pairKeys = stackObs
    .touches!.map((t) => [t.a.key, t.b.key].sort().join(":"))
    .sort();
  expect(pairKeys).toEqual(["mid:shelf", "mid:top"]);
  stack.configure((241 * 1000) / 120, stackRules(false));
  expect(
    stack
      .sample((241 * 1000) / 120, "explicit")
      .observation.touches!.map((t) => [t.a.key, t.b.key].sort().join(":")),
  ).toEqual(["mid:shelf"]);

  // 3. A stretched elastic beam asleep beyond its undeformed half-diagonal wakes and reports touch
  // when a solid anvil is enabled beneath its deformed tip.
  type Cantilever = "pin" | "beam" | "tip" | "anvil";
  const cantilever = new Dynamics<Cantilever>();
  atTestEnd("the deformed cantilever touch solver", () => cantilever.dispose());
  const cantileverRules = (anvilSolid: boolean) =>
    resolve<Cantilever>([
      [
        observeTouches(),
        hold("pin"),
        free("beam"),
        drive("tip", { x: 0.03, y: 0.045 }),
        material("beam", softSheet),
        weld<Cantilever>(
          { key: "pin", at: point(0.9, 0.5) },
          { key: "beam", at: point(0, 0.5) },
        ),
        weld<Cantilever>(
          { key: "beam", at: point(0.98, 0.5) },
          { key: "tip", at: point(0.1, 0.5) },
        ),
        solid("beam", dull),
        hold("anvil"),
        ...(anvilSolid ? [solid("anvil", dull)] : []),
      ],
    ]);
  cantilever.configure(0, cantileverRules(false));
  cantilever.fit(0, {
    kind: "refit",
    members: new Map([
      ["pin", { status: "fitted", sheet: box(0, 0, 16, 12) }],
      ["beam", { status: "fitted", sheet: box(16, 0, 48, 12) }],
      ["tip", { status: "fitted", sheet: box(64, 0, 16, 12) }],
      ["anvil", { status: "fitted", sheet: box(52, 16, 20, 16) }],
    ]),
  });
  for (let i = 1; i <= 240; i++)
    cantilever.sample((i * 1000) / 120, "explicit");
  expect(cantilever.moving).toBe(false);
  cantilever.configure((240 * 1000) / 120, cantileverRules(true));
  expect(cantilever.moving).toBe(true);
  expect(
    cantilever
      .sample((240 * 1000) / 120, "explicit")
      .observation.touches!.some(
        (t) => [t.a.key, t.b.key].sort().join(":") === "anvil:beam",
      ),
  ).toBe(true);

  // 4. Compound non-convex L-notch leaves its open cutout empty (no convex-hull false positive)
  // and reports touch once the probe rests on the lower shelf.
  const lShape: Bounds = {
    originPx: [0, 0],
    sizePx: [48, 18],
    triangles: [...rectangle(0, 0, 24, 18), ...rectangle(24, 9, 24, 9)],
  };
  const notchWorld = new Dynamics<"notch" | "probe">();
  atTestEnd("the compound notch touch solver", () => notchWorld.dispose());
  notchWorld.configure(
    0,
    resolve([[observeTouches(), solid("notch", dull), solid("probe", dull)]]),
  );
  notchWorld.fit(0, {
    kind: "refit",
    members: new Map([
      ["notch", { status: "fitted", sheet: lShape }],
      ["probe", { status: "fitted", sheet: box(30, 1, 6, 6) }],
    ]),
  });
  expect(notchWorld.sample(0, "explicit").observation.touches).toEqual([]);
  notchWorld.fit(0, {
    kind: "refit",
    members: new Map([
      ["notch", { status: "fitted", sheet: lShape }],
      ["probe", { status: "fitted", sheet: box(30, 3, 6, 6) }],
    ]),
  });
  const shelfTouches = notchWorld.sample(0, "explicit").observation.touches!;
  expect(shelfTouches).toHaveLength(1);
  expect(shelfTouches[0]!.point[1]).toBeCloseTo(0.009, 4);
  expect(shelfTouches[0]!.separation).toBeLessThanOrEqual(2e-6);

  // 5. Filled 2D Elastic interior detects and wakes enclosed rigid pegs and preserves outward
  // bottom-edge normals both when enclosed near the perimeter and when straddling an internal grid vertex.
  type SoftInterior = "anchor" | "strip" | "peg" | "nearBottom" | "straddle";
  const interior = new Dynamics<SoftInterior>();
  atTestEnd("the soft interior touch solver", () => interior.dispose());
  const interiorRules = (pegSolid: boolean) =>
    resolve<SoftInterior>([
      [
        observeTouches(),
        hold("anchor"),
        free("strip"),
        material("strip", softSheet),
        weld<SoftInterior>(
          { key: "anchor", at: point(0.95, 0.5) },
          { key: "strip", at: point(0, 0.5) },
        ),
        solid("strip", dull),
        ...(pegSolid
          ? [
              solid("peg", dull),
              solid("nearBottom", dull),
              solid("straddle", dull),
            ]
          : []),
      ],
    ]);
  interior.configure(0, interiorRules(false));
  interior.fit(0, {
    kind: "refit",
    members: new Map<SoftInterior, { status: "fitted"; sheet: Bounds }>([
      ["anchor", { status: "fitted", sheet: box(0, 0, 8, 28) }],
      ["strip", { status: "fitted", sheet: box(8, 0, 40, 28) }],
      ["peg", { status: "fitted", sheet: box(25, 11, 6, 6) }],
      ["nearBottom", { status: "fitted", sheet: box(21, 25.8, 2, 2) }],
      ["straddle", { status: "fitted", sheet: box(27, 26, 2, 4) }],
    ]),
  });
  // Read outward normal from strip -> probe at t=0 (exact rectangular rest grid).
  interior.configure(0, interiorRules(true));
  const atZero = interior.sample(0, "explicit").observation.touches!;
  const normalFromStrip = (peer: SoftInterior) => {
    const hit = atZero.find(
      (t) =>
        (t.a.key === "strip" && t.b.key === peer) ||
        (t.b.key === "strip" && t.a.key === peer),
    )!;
    expect(hit).toBeDefined();
    return hit.a.key === "strip"
      ? hit.normal
      : ([-hit.normal[0], -hit.normal[1]] as const);
  };
  expect(
    atZero.some((t) => [t.a.key, t.b.key].sort().join(":") === "peg:strip"),
  ).toBe(true);
  expect(normalFromStrip("nearBottom")[1]).toBeGreaterThan(0.99);
  expect(normalFromStrip("straddle")[1]).toBeGreaterThan(0.99);

  // Let strip settle to sleep without solid probes, then enable solid on the deep interior peg and verify wake.
  interior.configure(0, interiorRules(false));
  for (let i = 1; i <= 300; i++) interior.sample((i * 1000) / 120, "explicit");
  expect(interior.moving).toBe(false);
  const awakePeg = resolve<SoftInterior>([
    [
      hold("anchor"),
      free("strip"),
      material("strip", softSheet),
      weld<SoftInterior>(
        { key: "anchor", at: point(0.95, 0.5) },
        { key: "strip", at: point(0, 0.5) },
      ),
      solid("strip", dull),
      solid("peg", dull),
    ],
  ]);
  // Place peg squarely inside the settled strip's current centre of mass before enabling solid.
  const settledStrip = interior
    .sample((300 * 1000) / 120, "explicit")
    .observation.pieces.find((p) => p.key === "strip")!;
  interior.fit((300 * 1000) / 120, {
    kind: "refit",
    members: new Map<SoftInterior, { status: "fitted"; sheet: Bounds }>([
      ["anchor", { status: "fitted", sheet: box(0, 0, 8, 28) }],
      ["strip", { status: "fitted", sheet: box(8, 0, 40, 28) }],
      [
        "peg",
        {
          status: "fitted",
          sheet: box(
            settledStrip.centre[0] * 1000 - 2,
            settledStrip.centre[1] * 1000 - 2,
            4,
            4,
          ),
        },
      ],
    ]),
  });
  expect(interior.moving).toBe(false);
  interior.configure((300 * 1000) / 120, awakePeg);
  expect(interior.moving).toBe(true);

  // 6. Teleporting a fixed solid or an instantaneous hold pin onto a sleeping body wakes it immediately.
  type TeleportKey = "ball" | "floor" | "fixedAnvil" | "fastPin";
  const teleport = new Dynamics<TeleportKey>();
  atTestEnd("the teleport wake solver", () => teleport.dispose());
  teleport.configure(
    0,
    resolve<TeleportKey>([
      [
        free("ball"),
        solid("ball", dull),
        solid("floor", dull),
        solid("fixedAnvil", dull),
        hold("fastPin", { speed: 1e6 }),
        solid("fastPin", dull),
      ],
    ]),
  );
  const placeTeleport = (t: number, fixedX: number, pinX: number) =>
    teleport.fit(t, {
      kind: "refit",
      members: new Map<TeleportKey, { status: "fitted"; sheet: Bounds }>([
        ["ball", { status: "fitted", sheet: box(16, 12, 12, 12) }],
        ["floor", { status: "fitted", sheet: box(0, 24, 60, 12) }],
        ["fixedAnvil", { status: "fitted", sheet: box(fixedX, 14, 12, 12) }],
        ["fastPin", { status: "fitted", sheet: box(pinX, 14, 12, 10) }],
      ]),
    });
  placeTeleport(0, 48, 48);
  for (let i = 1; i <= 180; i++) teleport.sample((i * 1000) / 120, "explicit");
  expect(teleport.moving).toBe(false);
  placeTeleport((180 * 1000) / 120, 16, 48);
  expect(teleport.moving).toBe(true);

  placeTeleport((180 * 1000) / 120, 48, 48);
  for (let i = 181; i <= 360; i++)
    teleport.sample((i * 1000) / 120, "explicit");
  expect(teleport.moving).toBe(false);
  placeTeleport((360 * 1000) / 120, 48, 16);
  expect(teleport.moving).toBe(true);

  // 7. Filled soft-body contacts preserve horizontal/vertical soft-soft normals,
  // overhanging soft-rigid shelf normals, and exact enclosed exit separation (-6.6 mm).
  type NativeSoftKey =
    | "strip"
    | "enclosed6"
    | "overhang"
    | "softA"
    | "softB"
    | "softC";
  const nativeSoft = new Dynamics<NativeSoftKey>();
  atTestEnd("the native soft contact query solver", () => nativeSoft.dispose());
  nativeSoft.configure(
    0,
    resolve<NativeSoftKey>([
      [
        observeTouches(),
        free("strip"),
        material("strip", softSheet),
        solid("strip", dull),
        solid("enclosed6", dull),
        solid("overhang", dull),
        free("softA"),
        material("softA", softSheet),
        solid("softA", dull),
        free("softB"),
        material("softB", softSheet),
        solid("softB", dull),
        free("softC"),
        material("softC", softSheet),
        solid("softC", dull),
      ],
    ]),
  );
  nativeSoft.fit(0, {
    kind: "refit",
    members: new Map<NativeSoftKey, { status: "fitted"; sheet: Bounds }>([
      ["strip", { status: "fitted", sheet: box(8, 0, 40, 28) }],
      ["enclosed6", { status: "fitted", sheet: box(25, 21.9, 6, 6) }],
      ["overhang", { status: "fitted", sheet: box(7.5, 25, 20, 3.1) }],
      ["softA", { status: "fitted", sheet: box(100, 0, 40, 12) }],
      ["softB", { status: "fitted", sheet: box(137, 1, 40, 10) }],
      ["softC", { status: "fitted", sheet: box(102, 9, 36, 12) }],
    ]),
  });
  const nativeTouches = nativeSoft.sample(0, "explicit").observation.touches!;
  const pairTouch = (x: NativeSoftKey, y: NativeSoftKey) => {
    const t = nativeTouches.find(
      (c) =>
        (c.a.key === x && c.b.key === y) || (c.a.key === y && c.b.key === x),
    )!;
    expect(t).toBeDefined();
    return t.a.key === x
      ? t
      : { ...t, normal: [-t.normal[0], -t.normal[1]] as const };
  };
  const enc6 = pairTouch("strip", "enclosed6");
  expect(enc6.normal[1]).toBeCloseTo(1, 4);
  expect(enc6.separation).toBeCloseTo(-0.0066, 4);
  const ovh = pairTouch("strip", "overhang");
  expect(ovh.normal[1]).toBeCloseTo(1, 4);
  const hSoft = pairTouch("softA", "softB");
  expect(hSoft.normal[0]).toBeCloseTo(1, 4);
  expect(hSoft.point[0]).toBeCloseTo(0.1385, 4);
  // Every facing pair along the shared [1, 11] mm span is equally close.
  // Parry may choose either endpoint as its witness.
  expect(hSoft.point[1]).toBeGreaterThanOrEqual(Math.fround(0.001));
  expect(hSoft.point[1]).toBeLessThanOrEqual(Math.fround(0.011));
  const vSoft = pairTouch("softA", "softC");
  expect(vSoft.normal[1]).toBeCloseTo(1, 4);

  // 8. Moving and re-sleeping a single solid while sites.size === 1 refreshes its ContactPose
  // when a second solid returns and strikes it.
  const singleMove = new Dynamics<"a" | "b">();
  atTestEnd("the single-site re-sleep witness solver", () =>
    singleMove.dispose(),
  );
  singleMove.configure(
    0,
    resolve([
      [follow("a"), solid("a", elastic), free("b"), solid("b", elastic)],
    ]),
  );
  singleMove.fit(0, {
    kind: "refit",
    members: new Map([
      ["a", { status: "fitted", sheet: box(0, 0) }],
      ["b", { status: "fitted", sheet: box(200, 0) }],
    ]),
  });
  singleMove.sample(1000 / 120, "explicit");
  // Drop b's solid so sites.size === 1, move a to x = 1000 px (1.0 m) and let it settle to sleep.
  singleMove.configure(
    1000 / 120,
    resolve([[follow("a"), solid("a", elastic)]]),
  );
  singleMove.fit(1000 / 120, {
    kind: "refit",
    members: new Map([["a", { status: "fitted", sheet: box(1000, 0) }]]),
  });
  for (let i = 2; i <= 240; i++)
    singleMove.sample((i * 1000) / 120, "explicit");
  expect(singleMove.moving).toBe(false);
  const tStrike = (240 * 1000) / 120;
  singleMove.configure(
    tStrike,
    resolve([
      [follow("a"), solid("a", elastic), free("b"), solid("b", elastic)],
    ]),
  );
  singleMove.fit(tStrike, {
    kind: "refit",
    members: new Map([
      ["a", { status: "fitted", sheet: box(1000, 0) }],
      ["b", { status: "fitted", sheet: box(1050, 0) }],
    ]),
  });
  singleMove.push(tStrike, ["b"], makeImpulse(-mass * 2, 0));
  const strikeObs = singleMove.sample(
    tStrike + 2000 / 120,
    "explicit",
  ).observation;
  expect(strikeObs.contacts.length).toBeGreaterThan(0);
  const strike = strikeObs.contacts[0]!;
  expect(strike.point[0] - strike.separation / 2).toBeCloseTo(1.048, 5);
});
