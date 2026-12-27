import {
  signal,
  MotionError,
  type Piece,
} from "../../packages/motion/src/contract";
import {
  indexAt,
  rectangle,
  type Bounds,
  type Member,
} from "../../packages/motion/src/geometry";
import { ready } from "../../packages/motion/src/ready";
import {
  air,
  debris,
  free,
  gather,
  grab,
  hold,
  weld,
  material,
  solid,
  thermal,
} from "../../packages/motion/src/rules";
import { impulse, point } from "../../packages/motion/src/values";
import { box, fit, rig } from "../helpers/motion";
import { atTestEnd } from "../helpers/test-end";

beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});

const surface = {
  friction: 0.25,
  restitution: 0.1,
  fragmentContacts: "scene",
} as const;
const brittle = {
  density: 2,
  cuts: [],
  elastic: { depth: 0.008, modulus: 40000, drag: 0, maxStrain: 0.15 },
  fracture: { strength: 28000, toughness: 0.45 },
};
const supplied = gather("badge", {
  supply: { from: "stock", offset: [0, 0.055] },
});
const recover = gather("badge", { supply: "recover" });
const badge = box(20, 20, 120, 24);

function supplyBadge() {
  const w = rig<"badge" | "stop">();
  w.rules.use(
    solid("badge", surface),
    solid("stop", surface),
    material("badge", { density: 2, cuts: [0.5] }),
  );
  const remove = w.rules.use(supplied);
  return { w, remove };
}

function energy(p: Piece<string>) {
  return (
    (p.mass * (p.velocity[0] ** 2 + p.velocity[1] ** 2) +
      p.inertia * p.spin ** 2) /
      2 -
    p.mass * 9.81 * p.centre[1]
  );
}

it("imports cuts once, redirects moving material and locks at the new fit", () => {
  const { w } = supplyBadge();
  w.fit({ badge });
  const start = w.sample(0);
  expect(start.pieces.map((p) => p.status)).toEqual(["detached", "detached"]);
  expect(start.exchanges.map((e) => e.incoming?.source)).toEqual([
    "stock",
    "stock",
  ]);
  expect(start.exchanges.reduce((m, e) => m + e.incoming!.mass, 0)).toBeCloseTo(
    2 * 0.12 * 0.024,
    9,
  );
  expect(() =>
    w.solver.kick(0, "badge", point(0.25, 0.5), impulse(0, 0.01)),
  ).toThrow(/missed/);
  const flying = w.sample(50);
  expect(flying.exchanges).toEqual([]);
  expect(flying.captureWork).toBeGreaterThan(0);
  const total = (pieces: ReadonlyArray<Piece<string>>) =>
    pieces.reduce((sum, p) => sum + energy(p), 0);
  expect(flying.captureWork).toBeCloseTo(
    total(flying.pieces) - total(start.pieces),
    8,
  );
  w.fit({ badge: box(90, 20, 120, 24) });
  expect(w.sample(50).pieces).toEqual(flying.pieces);
  const moving = w.solver.capture();
  const branch = moving.open();
  atTestEnd("flight fork", () => branch.dispose());
  const finish = w.sample(1400);
  expect(branch.sample(1400, "explicit").observation).toEqual(finish);
  expect(finish.pieces.map((p) => p.status)).toEqual(["fitted", "fitted"]);
  expect(finish.pieces[0]!.centre[0]).toBeCloseTo(0.12, 6);
  expect(finish.pieces[1]!.centre[0]).toBeCloseTo(0.18, 6);
  expect(w.solver.active).toBe(false);
  const locked = w.solver.capture().open();
  atTestEnd("locked fork", () => locked.dispose());
  locked.kick(1400, "badge", point(0.25, 0.5), impulse(0, 0.0001));
  expect(
    locked.sample(2500, "explicit").observation.pieces[0]!.centre[1],
  ).toBeCloseTo(0.032, 5);
  expect(w.sample(2500).captureWork).toBe(0);
});

it("blocks only the obstructed receiving edge, sleeps, and finishes when the stop is removed", () => {
  const { w } = supplyBadge();
  w.fit({ badge, stop: box(105, 20, 10, 24) });
  const blocked = w.sample(1500);
  expect(
    blocked.contacts.some((c) => c.a.key === "stop" || c.b.key === "stop"),
  ).toBe(true);
  expect(
    blocked.pieces.filter((p) => p.key === "badge").map((p) => p.status),
  ).toEqual(["fitted", "detached"]);
  expect(w.solver.active).toBe(false);
  w.fit({ badge });
  expect(w.solver.active).toBe(true);
  const done = w.sample(3000);
  expect(done.pieces.map((p) => p.status)).toEqual(["fitted", "fitted"]);
  expect(done.exchanges).toEqual([]);
  expect(w.solver.active).toBe(false);
});

it("withdraws a target without destroying coasting pieces or assigning them to a later badge", () => {
  const { w, remove } = supplyBadge();
  w.fit({ badge });
  const moving = w.sample(50);
  w.fit({});
  expect(w.sample(50).pieces).toEqual(moving.pieces);
  remove();
  w.rules.use(recover);
  w.fit({ badge });
  const later = w.sample(450);
  expect(later.captureWork).toBe(0);
  expect(later.pieces.length).toBe(2);
  for (const p of later.pieces) {
    expect(p.status).toBe("detached");
    expect(p.velocity[1]).toBeCloseTo(
      moving.pieces[0]!.velocity[1] + 9.81 * 0.4,
      4,
    );
  }
  expect(w.solver.sample(450).materials.find((m) => !m.id)?.fragments).toEqual(
    [],
  );
});

it("uses the same physical outlet for released stock across an instant switch and a fork", () => {
  const { w, remove } = supplyBadge();
  w.rules.use(
    debris({ bottom: 0.5 }),
    thermal("badge", { specificHeat: 20, kelvin: 411 }),
  );
  w.fit({ badge });
  w.sample(50);
  remove();
  const released = w.sample(50);
  const original = w.solver.capture().open();
  atTestEnd("the original free flight", () => original.dispose());
  w.solver.fit(50, { kind: "replace", members: new Map() });
  expect(w.sample(50).pieces).toEqual(released.pieces);
  const out = w.sample(900);
  const plain = original.sample(900, "explicit").observation;
  expect(out.exchanges).toEqual(plain.exchanges);
  expect(out.exchanges).toHaveLength(released.pieces.length);
  expect(out.exchanges.every((e) => e.outgoing?.destination === "spent")).toBe(
    true,
  );
  const retired = out.thermal.transfers.filter((t) => t.source === "retired");
  expect(retired.reduce((sum, t) => sum + t.joules, 0)).toBeCloseTo(
    -released.thermal.bodies.reduce((sum, b) => sum + b.energy, 0),
    7,
  );
  expect(out.pieces).toEqual([]);
  expect(w.solver.active).toBe(false);
});

it("lets a lower floor keep loose stock asleep until the floor moves or the outlet rises", () => {
  const { w, remove } = supplyBadge();
  const bottom = signal(0.8);
  w.rules.use(debris({ bottom }));
  w.fit({ badge, stop: box(-200, 410, 650, 32) });
  w.sample(50);
  remove();
  const atRest = w.sample(2000);
  const loose = atRest.pieces.filter((p) => p.status === "detached");
  expect(loose).toHaveLength(2);
  expect(loose.every((p) => p.centre[1] > 0.38 && p.centre[1] < 0.41)).toBe(
    true,
  );
  expect(w.solver.active).toBe(false);
  const falling = w.solver.capture().open();
  atTestEnd("the removed floor", () => falling.dispose());
  falling.fit(2000, fit({ badge }));
  expect(falling.active).toBe(true);
  const gone = falling.sample(3000, "explicit").observation;
  expect(gone.exchanges).toHaveLength(2);
  expect(gone.pieces).toEqual([]);
  // Both wide pieces clear this line, even though their bounding circles overlap it.
  bottom.set(0.38);
  const out = w.sample(2000);
  expect(out.pieces.map((p) => p.key)).toEqual(["stop"]);
  expect(out.exchanges).toHaveLength(2);
  expect(w.changes.at(-1)).toBe(true);
});

it("requires a single finite outlet in world coordinates", () => {
  const w = rig<"badge">();
  expect(() => debris({ bottom: NaN })).toThrow(MotionError);
  w.rules.use(debris({ bottom: 0 }));
  expect(() => w.rules.use(debris({ bottom: 1 }))).toThrow(/Duplicate debris/);
});

it("keeps a fitted gap at rest without a supply and refuses invalid declarations", () => {
  const w = rig<"badge">();
  expect(() => w.rules.use(recover)).toThrow(/solid/);
  expect(() =>
    gather("badge", { supply: { from: " ", offset: [0, 0] } }),
  ).toThrow(MotionError);
  w.rules.use(solid("badge", surface));
  expect(() => w.rules.use(supplied, material("badge", brittle))).toThrow(
    /rigid/,
  );
  expect(() => w.rules.use(supplied, hold("badge"))).toThrow(/drive/);
  w.rules.use(recover);
  expect(() => w.rules.use(supplied)).toThrow(/Duplicate/);
  w.fit({ badge });
  expect(w.sample(500).pieces).toEqual([]);
  expect(w.solver.active).toBe(false);
});

it("releases the drive without a velocity change and recovers the same mass when reinstalled", () => {
  const { w, remove } = supplyBadge();
  w.fit({ badge });
  const start = w.sample(50);
  remove();
  expect(w.sample(50).pieces).toEqual(start.pieces);
  const coast = w.sample(100);
  expect(coast.captureWork).toBe(0);
  w.rules.use(recover);
  expect(w.sample(100).pieces).toEqual(coast.pieces);
  w.fit({ badge: box(30, 24, 180, 24) });
  const end = w.sample(1600);
  expect(end.pieces.map((p) => p.mass)).toEqual(
    start.pieces.map((p) => p.mass),
  );
  expect(end.exchanges.some((e) => e.incoming)).toBe(false);
  expect(end.pieces[1]!.centre[0]).toBeCloseTo(0.165, 5);
  expect(end.pieces.every((p) => p.status === "fitted")).toBe(true);
});

it("returns a row of spinning P09 chips to live ink without resetting motion or heat", () => {
  const keys = ["left", "middle", "right"] as const;
  const w = rig<(typeof keys)[number]>();
  for (const k of keys)
    w.rules.use(
      free(k),
      solid(k, surface),
      thermal(k, { specificHeat: 220, kelvin: 540 }),
      material(k, brittle),
    );
  const row = (offset: number) => ({
    left: box(offset, 30, 100, 22),
    middle: box(offset + 112, 30, 100, 22),
    right: box(offset + 224, 30, 100, 22),
  });
  w.fit(row(0));
  for (const k of keys) w.solver.kick(0, k, point(0.5, 0.5), impulse(0, 0.052));
  const before = w.sample(25);
  expect(before.pieces.length).toBeGreaterThan(120);
  expect(before.pieces.some((p) => p.spin !== 0)).toBe(true);
  expect(before.thermal.bodies.some((b) => b.kelvin > 540)).toBe(true);
  w.rules.use(...keys.map((k) => gather(k, { supply: "recover" })));
  const flying = w.sample(25);
  // The presenter switches from fracture order to the live layout's layer order.
  const byKey = <T extends { key: string }>(items: readonly T[]) =>
    keys.flatMap((k) => items.filter((p) => p.key === k));
  expect(flying.pieces).toEqual(byKey(before.pieces));
  expect(flying.thermal.bodies).toEqual(byKey(before.thermal.bodies));
  expect(flying.thermal.transfers).toEqual([]);
  w.sample(75);
  w.fit(row(18));
  const done = w.sample(1900);
  expect(done.exchanges).toEqual([]);
  expect(done.thermal.transfers).toEqual([]);
  expect(done.pieces.map((p) => p.mass)).toEqual(
    flying.pieces.map((p) => p.mass),
  );
  expect(done.thermal.bodies.map((b) => b.kelvin)).toEqual(
    flying.thermal.bodies.map((b) => b.kelvin),
  );
  expect(done.pieces.filter((p) => p.status !== "fitted")).toEqual([]);
  expect(w.solver.active).toBe(false);
  const fork = w.solver.capture().open();
  atTestEnd("released row", () => fork.dispose());
  fork.fit(1900, { kind: "refit", members: new Map() });
  const loose = fork.sample(2150, "explicit").observation;
  expect(
    loose.pieces.every((p) => p.status === "detached" && p.velocity[1] > 2),
  ).toBe(true);
  expect(loose.thermal.bodies.length).toBe(before.thermal.bodies.length);
});

it("reserves overlapping destinations once even when fragment collisions are filtered", () => {
  const w = rig<"one" | "two">();
  for (const key of ["one", "two"] as const) {
    w.rules.use(
      solid(key, surface),
      gather(key, { supply: { from: "press", offset: [0, 0.055] } }),
    );
  }
  w.fit({ one: badge, two: badge });
  const atRest = w.sample(1400);
  expect(atRest.contacts).toEqual([]);
  expect(atRest.pieces.map((p) => p.status)).toEqual(["fitted", "detached"]);
  w.solver.fit(1400, {
    kind: "refit",
    members: new Map<"one" | "two", Member<Bounds>>([
      ["one", { status: "clipped" }],
      ["two", { status: "fitted", sheet: badge }],
    ]),
  });
  expect(w.sample(2800).pieces.find((p) => p.key === "two")!.status).toBe(
    "fitted",
  );
  w.fit({ one: badge, two: badge });
  expect(w.sample(4200).pieces.map((p) => p.status)).toEqual([
    "detached",
    "fitted",
  ]);
  w.fit({ one: box(180, 20, 120, 24), two: badge });
  const separate = w.sample(5600);
  expect(separate.pieces.map((p) => p.status)).toEqual(["fitted", "fitted"]);
  expect(separate.pieces[0]!.centre[0]).toBeCloseTo(0.24, 5);
  expect(w.solver.active).toBe(false);
});

it("charges the last collision once when the only obstacle disappears", () => {
  const w = rig<"badge" | "stop">();
  w.rules.use(solid("badge", surface), solid("stop", surface), supplied);
  w.fit({ badge, stop: badge });
  const impact = w.sample(50);
  expect(impact.contacts.length).toBeGreaterThan(0);
  const before = energy(impact.pieces.find((p) => p.key === "badge")!);
  w.fit({ badge });
  const fork = w.solver.capture().open();
  atTestEnd("after the impact", () => fork.dispose());
  const clear = w.sample(75);
  expect(clear.contacts).toEqual([]);
  expect(clear.captureWork).toBeCloseTo(energy(clear.pieces[0]!) - before, 8);
  expect(fork.sample(75, "explicit").observation).toEqual(clear);
});

it("reveals loose material released while the control was clipped", () => {
  const { w, remove } = supplyBadge();
  w.fit({ badge });
  w.sample(50);
  w.solver.fit(50, {
    kind: "refit",
    members: new Map([["badge", { status: "clipped" }]]),
  });
  remove();
  w.fit({ badge });
  const loose = w.solver.sample(50, "explicit").materials.filter((m) => m.id);
  expect(loose.flatMap((m) => m.fragments).map((f) => f.pose.status)).toEqual([
    "detached",
    "detached",
  ]);
});

it("cuts incoming coverage at the current Powerline tip when a label grows", () => {
  const tip = (n: number): Bounds => ({
    extent: [n, 1],
    originPx: [0, 0],
    sizePx: [n * 10, 24],
    triangles: [
      ...rectangle(0, 0, n - 1, 1),
      [
        [n - 1, 0],
        [n, 0.5],
        [n - 1, 1],
      ],
    ],
  });
  const w = rig<"badge">();
  w.rules.use(solid("badge", surface), supplied);
  w.fit({ badge: tip(12) });
  w.sample(50);
  w.fit({ badge: tip(24) });
  const { cut, pose } = w.solver.sample(1500, "explicit").materials[0]!
    .fragments[0]!;
  expect(pose.status).toBe("fitted");
  expect(cut.faces[indexAt(cut.uv, [0.98, 0.5])]).toBe(2);
  expect(cut.faces[indexAt(cut.uv, [0.95, 0.1])]).toBe(0);
});

it("fits chips emitted before and after resizing a propagating fracture to the same live faces", () => {
  const w = rig<"badge">();
  w.rules.use(
    free("badge"),
    solid("badge", surface),
    material("badge", brittle),
  );
  w.fit({ badge: box(10, 30, 100, 22) });
  w.solver.kick(0, "badge", point(0.5, 0.5), impulse(0, 0.052));
  w.rules.use(recover);
  const first = w.sample(0).pieces.length;
  w.fit({
    badge: {
      ...box(10, 30, 200, 22),
      triangles: [...rectangle(0, 0, 200, 11), ...rectangle(0, 11, 200, 11)],
    },
  });
  const at20 = w.sample(20);
  expect(at20.pieces.length).toBeGreaterThan(first);
  for (const p of at20.pieces)
    expect(p.size[0]).toBeCloseTo(0.2 * (p.interval[1] - p.interval[0]), 7);
  const fork = w.solver.capture().open();
  atTestEnd("refitted chips", () => fork.dispose());
  expect(fork.sample(20, "explicit").materials).toEqual(
    w.solver.sample(20, "explicit").materials,
  );
  const end = w.solver.sample(1600, "explicit");
  expect(
    end.observation.pieces.filter((p) => p.status !== "fitted"),
  ).toHaveLength(0);
  for (const { cut } of end.materials[0]!.fragments)
    for (const [i, triangle] of cut.uv.entries())
      for (const [, v] of triangle)
        expect(cut.faces[i]! < 2 ? v <= 0.5 : v >= 0.5).toBe(true);
});

function brokenArm() {
  const w = rig<"wall" | "arm">();
  w.rules.use(
    hold("wall"),
    free("arm"),
    grab("arm"),
    solid("arm", surface),
    material("arm", {
      ...brittle,
      fracture: { strength: 25000, toughness: 320 },
    }),
  );
  const stop = w.rules.use(
    weld(
      { key: "wall", at: point(0.5, 0.5) },
      { key: "arm", at: point(0, 0.5) },
    ),
  );
  w.fit({ wall: box(0, 20, 16, 24), arm: box(16, 20, 140, 24) });
  w.solver.kick(0, "arm", point(0.88, 0.5), impulse(0, 0.048));
  const loose = w.solver.sample(80, "explicit").materials.find((m) => m.id)!
    .fragments[0]!;
  w.at(80);
  return { w, loose, stop };
}

it("restores the admitted action faces when a remnant returns from a different drawing", () => {
  const { w, stop } = brokenArm();
  const wall = box(0, 20, 16, 24),
    arm = box(16, 20, 140, 24);
  w.fit({
    wall,
    arm: {
      ...arm,
      triangles: [...rectangle(0, 0, 140, 12), ...rectangle(0, 12, 140, 12)],
    },
  });
  stop();
  w.fit({ wall, arm });
  w.rules.use(gather("arm", { supply: "recover" }));
  const chips = w.solver
    .sample(1800, "explicit")
    .materials.find((m) => m.key === "arm")!.fragments;
  expect(chips.every((f) => f.pose.status === "fitted")).toBe(true);
  expect(new Set(chips.flatMap((f) => f.cut.faces))).toEqual(new Set([0, 1]));
});

it("keeps a grip on a seated tip when the opposite remnant loses its weld", () => {
  const { w, stop, loose } = brokenArm();
  w.rules.use(gather("arm", { supply: "recover" }));
  w.sample(1600);
  const [a, b, c] = loose.cut.uv[0]!;
  const grip = w.solver.pick({
    key: "arm",
    partId: loose.partId,
    uv: [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3],
  })!;
  grip.move(1600, [0.12, 0.04]);
  stop();
  expect(grip.valid).toBe(true);
  expect(w.solver.heldGrips().has(grip.id)).toBe(true);
});

it("reserves a welded section before the other end seats", () => {
  const w = rig<"base" | "strip" | "badge">();
  const section = { key: "strip", at: point(0, 0.5) } as const;
  w.rules.use(
    solid("badge", surface),
    supplied,
    hold("base"),
    material("strip", { density: 2, cuts: [], elastic: brittle.elastic }),
    weld({ key: "base", at: point(0.5, 0.5) }, section),
  );
  w.fit({ base: box(170, 20, 16), strip: box(186, 20, 120), badge });
  expect(() =>
    w.rules.use(weld(section, { key: "badge", at: point(0.5, 0.5) })),
  ).toThrow(/welded once/);
  expect(w.sample(1600).pieces.find((p) => p.key === "badge")!.status).toBe(
    "fitted",
  );
});

it("suspends the other weld while a support is absent", () => {
  const w = rig<"strip" | "first" | "second">();
  const section = { key: "strip", at: point(0, 0.5) } as const;
  w.rules.use(
    hold("first"),
    hold("second"),
    material("strip", { density: 2, cuts: [], elastic: brittle.elastic }),
    weld(section, { key: "first", at: point(0.5, 0.5) }),
    weld(section, { key: "second", at: point(0.5, 0.5) }),
  );
  const strip = box(20, 20, 120),
    support = box(4, 20, 16);
  w.fit({ strip, first: support });
  w.sample(50);
  w.fit({ strip, second: support });
  expect(w.sample(100).deformations[0]!.withinLimit).toBe(true);
});

it("does not split a tick when live text reselects stock", () => {
  const w = rig<"badge">();
  const reading = signal("first");
  w.rules.use(solid("badge", surface));
  w.rules.select(reading, () => [
    gather("badge", { supply: { from: "stock", offset: [0, 0.055] } }),
  ]);
  w.fit({ badge });
  const uninterrupted = w.solver.capture().open();
  atTestEnd("unchanged stock", () => uninterrupted.dispose());
  w.at(4);
  reading.set("second");
  expect(w.sample(25)).toEqual(
    uninterrupted.sample(25, "explicit").observation,
  );
});

it("accounts for a moving badge displacing shared air separately from capture", () => {
  const w = rig<"badge">();
  w.rules.use(
    air({ columns: 24, rows: 12, spacing: 0.02 }),
    solid("badge", surface),
    supplied,
  );
  w.fit({ badge });
  const before = energy(w.sample(0).pieces[0]!);
  const flying = w.sample(50);
  expect(flying.air!.solidWork).toBeLessThan(0);
  expect(flying.captureWork + flying.air!.solidWork).toBeCloseTo(
    energy(flying.pieces[0]!) - before,
    7,
  );
});
