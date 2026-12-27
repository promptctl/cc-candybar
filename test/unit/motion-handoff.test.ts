import {
  MotionError,
  type Observation,
} from "../../packages/motion/src/contract";
import { type Bounds } from "../../packages/motion/src/geometry";
import {
  assemble,
  chain,
  material,
  shatter,
  thermal,
  pressOf,
} from "../../packages/motion/src/rules";
import { ready } from "../../packages/motion/src/ready";
import { box, fit, rig } from "../helpers/motion";
import { atTestEnd } from "../helpers/test-end";

beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});

const replace = (layout: Record<string, Bounds>) => ({
  ...fit(layout),
  kind: "replace" as const,
});
const rows = {
  b: box(116, 20, 92, 24),
  d: box(0, 60, 180, 24),
  e: box(180, 60, 148, 24),
  a: box(0, 20, 116, 24),
  c: box(208, 20, 120, 24),
};
const incoming = {
  a: box(0, 20, 54, 24),
  z: box(54, 20, 244, 24),
  y: box(0, 60, 250, 24),
};
const stock = (o: Observation<string>) => o.exchanges.filter((x) => x.incoming);
const when = (o: Observation<string>, kind: string) =>
  o.milestones.find((m) => m.kind === kind)!.time;
const starts = (o: Observation<string>, key: string) =>
  o.fractures.find((f) => f.key === key)!.time;

it("presses row heads together, then supplies the clear left face on the last strike in both histories", () => {
  const w = rig<string>();
  w.rules.use(chain(shatter({ speed: 0.18 }), "lastBreak", assemble()));
  w.solver.fit(0, replace(rows));
  expect(w.sample(0).pieces.map((p) => p.status)).toEqual(
    Array(5).fill("fitted"),
  );
  w.solver.fit(0, replace(incoming));
  const head = w.sample(30);
  expect(new Set(head.fractures.map((f) => f.key))).toEqual(
    new Set(["a", "d"]),
  );
  expect(starts(head, "a")).toBe(starts(head, "d"));
  expect(stock(head)).toEqual([]);
  const fork = w.solver.capture().open();
  atTestEnd("the advancing front", () => fork.dispose());
  for (const sample of [
    w.sample(320),
    fork.sample(320, "explicit").observation,
  ]) {
    const last = when(sample, "lastBreak");
    expect(starts(sample, "b")).toBeLessThan(starts(sample, "c"));
    expect(last).toBe(Math.max(starts(sample, "c"), starts(sample, "e")));
    expect(when(sample, "firstOpening")).toBeLessThan(last);
    const [left, ...rest] = stock(sample);
    expect(left).toMatchObject({ key: "a", time: last });
    expect(rest.map((e) => e.key).sort()).toEqual(["y", "z"]);
    expect(rest.every((e) => e.time > last)).toBe(true);
  }
  const done = w.sample(1600);
  expect(when(done, "cold")).toBeGreaterThan(0.32);
  expect(done.pieces.map((p) => p.key)).toEqual(["a", "z", "y"]);
  expect(done.pieces.every((p) => p.status === "fitted")).toBe(true);
  expect(w.solver.active).toBe(false);
  w.solver.fit(1600, fit({ ...incoming, a: box(0, 98, 90) }));
  const refit = w.sample(2600);
  expect(stock(refit)).toEqual([]);
  expect(refit.pieces.find((p) => p.key === "a")).toMatchObject({
    status: "fitted",
  });
  expect(refit.pieces.find((p) => p.key === "a")!.centre[1]).toBeCloseTo(
    0.107,
    4,
  );
});

it("front speed changes tip passage while the first released chip and unobstructed delivery fly independently", () => {
  function run(speed: number) {
    const w = rig<string>();
    w.rules.use(chain(shatter({ speed }), "firstOpening", assemble()));
    w.solver.fit(0, replace({ a: rows.a, b: rows.b }));
    w.solver.fit(0, replace({ clear: box(400, 80, 80) }));
    const start = w.sample(0);
    expect(stock(start)[0]?.time).toBe(when(start, "firstOpening"));
    const released = start.pieces.find(
      (p) => p.status === "detached" && p.key === "a",
    )!;
    const moving = w.sample(25);
    const chip = moving.pieces.find(
      (p) => p.key === "a" && p.mass === released.mass,
    )!;
    expect(chip.velocity[1] - released.velocity[1]).toBeCloseTo(
      9.81 * 0.025,
      4,
    );
    const later = w.sample(400);
    return {
      chip,
      delivery: moving.pieces.find((p) => p.key === "clear"),
      last: when(later, "lastBreak"),
    };
  }
  const slow = run(0.08),
    fast = run(0.26);
  expect(slow.last).toBeGreaterThan(fast.last);
  expect(slow.chip).toEqual(fast.chip);
  expect(slow.delivery).toEqual(fast.delivery);
});

it("an insufficient strike cannot pass a tip, release a blocked same-key face or report a break", () => {
  const w = rig<string>();
  w.rules.use(chain(shatter({ pressure: 100 }), "firstOpening", assemble()));
  w.solver.fit(0, replace({ left: rows.a, b: rows.b }));
  w.solver.fit(0, replace({ b: box(130, 22, 50) }));
  const wait = w.sample(1500);
  expect(stock(wait)).toEqual([]);
  expect(wait.milestones.map((m) => m.kind)).toEqual(["retirement"]);
  expect(wait.fractures).toEqual([]);
  expect(w.solver.active).toBe(false);
  w.solver.fit(1500, fit({ b: box(300, 22, 50) }));
  const free = w.sample(1500);
  expect(stock(free)[0]?.time).toBe(when(free, "firstOpening"));
  w.solver.fit(1540, fit({ b: box(120, 22, 50) }));
  const blocked = w.sample(2100);
  expect(blocked.pieces.some((p) => p.status === "fitted")).toBe(false);
  w.solver.fit(2100, fit({ b: box(120, 60, 50) }));
  expect(
    w.sample(3000).pieces.filter((p) => p.status === "fitted"),
  ).toHaveLength(1);
});

it("cold follows the owning heat including an empty support set, ignoring an older insulated exit", () => {
  const w = rig<string>();
  w.rules.use(
    chain(shatter(), "cold", assemble()),
    thermal("old", { kelvin: 490, specificHeat: 10 }),
    thermal("warm", { kelvin: 380, specificHeat: 1, convection: 30 }),
  );
  w.solver.fit(0, replace({ old: box(0, 0, 90) }));
  w.solver.fit(0, { kind: "retired" });
  w.solver.fit(0, replace({ warm: box(100, 0, 90) }));
  const delivered = w.sample(50);
  const flight = delivered.pieces.find((p) => p.key === "warm")!;
  expect(flight.status).toBe("detached");
  w.solver.fit(50, replace({ fresh: box(220, 0, 90) }));
  const now = w.sample(50);
  expect(now.pieces.find((p) => p.key === "warm")).toEqual(flight);
  expect(when(now, "lastBreak")).toBe(when(now, "retirement"));
  expect(stock(now)).toEqual([]);
  const later = w.sample(1000);
  expect(stock(later)[0]?.time).toBe(when(later, "cold"));
  expect(later.milestones[0]?.departure).toBe(now.milestones[0]?.departure);
  expect(
    later.thermal.bodies.some((b) => b.key === "old" && b.kelvin > 480),
  ).toBe(true);
  expect(later.pieces.find((p) => p.key === "fresh")?.status).toBe("fitted");
});

it("withdraws a partial badge, cancelling pending supply and its queued exit without inventing mass", () => {
  const w = rig<string>();
  w.rules.use(
    chain(shatter({ speed: 0.045 }), "firstOpening", assemble()),
    material("badge", { density: 1, cuts: [0.33, 0.66] }),
  );
  w.solver.fit(
    0,
    replace({ left: box(110, 20, 110, 24), right: box(220, 20, 110, 24) }),
  );
  w.solver.fit(0, replace({ badge: box(0, 20, 330, 24) }));
  w.solver.afterAssembly(0, pressOf(shatter()));
  const seated = w.sample(350);
  const badge = seated.pieces.filter((p) => p.key === "badge");
  expect(badge.map((p) => p.status)).toEqual(["fitted", "detached"]);
  w.solver.fit(350, replace({ current: box(0, 70, 130) }));
  const change = w.sample(350);
  expect(change.pieces).toContainEqual(badge[1]);
  const fracture = change.fractures.find((f) => f.key === "badge")!;
  expect(fracture.before.mass).toBeCloseTo(badge[0]!.mass, 8);
  expect(fracture.before.elasticEnergy).toBeGreaterThan(0);
  expect(change.driveWork).toBeCloseTo(fracture.before.elasticEnergy, 7);
  expect(stock(change).map((e) => e.key)).toEqual(["current"]);
  const final = w.sample(2300);
  expect(stock(final)).toEqual([]);
  expect(final.milestones.some((e) => e.kind === "retirement")).toBe(false);
  expect(final.pieces.map((p) => p.key)).toEqual(["current"]);
});

it("takes the live reading at actual retirement and keeps the same imprint on late splits", () => {
  const w = rig<string>();
  w.rules.use(assemble());
  const reading = (n: number) => ({ ...box(0, 10, 160), reading: n });
  const latest = reading(2944);
  w.solver.fit(0, { kind: "retired" });
  w.solver.fit(0, replace({ notice: reading(1204) }));
  w.solver.afterAssembly(25, pressOf(shatter({ speed: 0.06 })));
  w.solver.fit(90, fit({ notice: latest }));
  const waiting = w.solver.sample(110, "explicit");
  expect(waiting.materials[0]!.sheet).toBe(latest);
  expect(waiting.observation.milestones).toEqual([]);
  const retired = w.solver.sample(350, "explicit");
  expect(when(retired.observation, "retirement")).toBeGreaterThan(0.11);
  w.solver.fit(350, fit({ notice: reading(3379) }));
  const chips = w.solver.sample(440, "explicit");
  expect(chips.observation.fractures.length).toBeGreaterThan(0);
  const visible = chips.materials.filter((m) => m.fragments.length);
  expect(visible.length).toBeGreaterThan(0);
  for (const m of visible) expect(m.sheet).toBe(latest);
});

it("keeps one-sided changes usable and rejects malformed authored choices before touching the world", () => {
  expect(() => shatter({ speed: 0 })).toThrow(MotionError);
  expect(() => chain(shatter(), "late" as "cold", assemble())).toThrow(
    MotionError,
  );
  const w = rig<string>();
  const stop = w.rules.use(assemble());
  w.solver.fit(0, replace({ a: rows.a }));
  w.solver.fit(0, replace({ b: rows.b }));
  expect(w.sample(0).pieces.map((p) => p.status)).toEqual(["detached"]);
  w.sample(1200);
  stop();
  w.rules.use(shatter());
  w.solver.fit(1200, replace({ c: rows.c }));
  const leaving = w.sample(1200);
  expect(leaving.pieces.find((p) => p.key === "c")?.status).toBe("fitted");
  expect(leaving.fractures[0]?.key).toBe("b");
  w.solver.fit(1220, { kind: "retired" });
  expect(w.sample(1220).pieces.length).toBeGreaterThan(0);
  expect(w.sample(2600).pieces).toEqual([]);
  expect(w.solver.active).toBe(false);
});
