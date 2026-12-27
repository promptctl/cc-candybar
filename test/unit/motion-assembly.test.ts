import { MotionError, type Piece } from "../../packages/motion/src/contract";
import { ready } from "../../packages/motion/src/ready";
import {
  free,
  gather,
  material,
  solid,
  thermal,
} from "../../packages/motion/src/rules";
import { impulse, point } from "../../packages/motion/src/values";
import { box, rig } from "../helpers/motion";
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

it("keeps a fitted gap at rest without a supply and refuses invalid declarations", () => {
  const w = rig<"badge">();
  expect(() => w.rules.use(recover)).toThrow(/solid/);
  expect(() =>
    gather("badge", { supply: { from: " ", offset: [0, 0] } }),
  ).toThrow(MotionError);
  w.rules.use(solid("badge", surface), recover);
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
      material(k, {
        density: 2,
        cuts: [],
        elastic: { depth: 0.008, modulus: 40000, drag: 0, maxStrain: 0.15 },
        fracture: { strength: 28000, toughness: 0.45 },
      }),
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
      gather(key, { supply: { from: "press", offset: [0, 0.025] } }),
    );
  }
  w.fit({ one: badge, two: badge });
  const atRest = w.sample(1400);
  expect(atRest.contacts).toEqual([]);
  expect(atRest.pieces.map((p) => p.status)).toEqual(["fitted", "detached"]);
  w.fit({ one: box(180, 20, 120, 24), two: badge });
  const separate = w.sample(2800);
  expect(separate.pieces.map((p) => p.status)).toEqual(["fitted", "fitted"]);
  expect(separate.pieces[0]!.centre[0]).toBeCloseTo(0.24, 5);
  expect(w.solver.active).toBe(false);
});
