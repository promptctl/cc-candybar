import {
  MotionError,
  signal,
  type Observation,
} from "../../packages/motion/src/contract";
import {
  pixelsPerMetre,
  type Bounds,
} from "../../packages/motion/src/geometry";
import { Dynamics } from "../../packages/motion/src/dynamics";
import { unitsPerSecond } from "../../packages/motion/src/time";
import {
  assemble,
  chain,
  material,
  shatter,
  thermal,
  pressOf,
  drive,
  debris,
  free,
  initial,
  gather,
  hold,
  solid,
} from "../../packages/motion/src/rules";
import { point, impulse } from "../../packages/motion/src/values";
import { ready } from "../../packages/motion/src/ready";
import { box, fit, fixedSettings, rig } from "../helpers/motion";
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
  const cooled = w.sample(1600);
  expect(when(cooled, "cold")).toBeGreaterThan(0.32);
  expect(
    cooled.pieces.filter((p) => p.status === "fitted").map((p) => p.key),
  ).toEqual(["a", "z", "y"]);
  const done = w.sample(2400);
  expect(done.pieces.map((p) => p.key)).toEqual(["a", "z", "y"]);
  expect(done.pieces.every((p) => p.status === "fitted")).toBe(true);
  expect(w.solver.active).toBe(false);
  w.solver.fit(2400, fit({ ...incoming, a: box(0, 98, 90) }));
  const refit = w.sample(3400);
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

it("breaks and reassembles 48 labels and their narrow joiners within the grain budget, including on replay", () => {
  const w = rig<string>();
  const bar: Record<string, Bounds> = {};
  for (let i = 0; i < 48; i++) {
    const x = (i % 8) * 128;
    const y = Math.floor(i / 8) * 16;
    bar[`label${i}`] = box(x, y, 120, 16);
    bar[`join${i}`] = box(x + 120, y, 8, 16);
  }
  w.rules.use(
    chain(
      shatter({ grainSize: 16 / pixelsPerMetre }),
      "firstOpening",
      assemble(),
    ),
    debris({ bottom: 96 / pixelsPerMetre }),
  );
  w.solver.fit(0, replace(bar));
  const keys = Object.keys(bar);
  const mass = w.sample(0).pieces.reduce((sum, p) => sum + p.mass, 0);
  // [LAW:behavior-not-structure] Replay presses the seated stock. A blocked
  // row can also sleep, so account for the entire outgoing drawing.
  for (const start of [0, 2000]) {
    w.solver.fit(start, replace(bar));
    const end = w.sample(start + 2000);
    expect(new Set(end.fractures.map((f) => f.key))).toEqual(new Set(keys));
    const spent = end.exchanges.flatMap((e) =>
      e.outgoing ? [e.outgoing] : [],
    );
    // A 120 × 16 label fits eight grains, an 8 × 16 joiner splits in two.
    expect(spent.length).toBeLessThanOrEqual(48 * (8 + 2));
    expect(spent.reduce((sum, p) => sum + p.mass, 0)).toBeCloseTo(mass, 7);
    expect(end.pieces.map((p) => p.key)).toEqual(keys);
    expect(end.pieces.every((p) => p.status === "fitted")).toBe(true);
    expect(w.solver.active).toBe(false);
  }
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
    debris({ bottom: 30 }),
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
  // The cold gate opened. The withdrawn flight is still inside the world.
  expect(later.pieces.find((p) => p.key === "warm")?.status).toBe("detached");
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

it("imprints changing glyphs once when a restored display owes the seating step", () => {
  const solver = new Dynamics<
    string,
    Bounds & { reading?: number; frozenAt?: number }
  >(undefined, {
    fit: (sheet) => sheet,
    freeze: (sheet, instant) => ({ ...sheet, frozenAt: instant }),
  });
  atTestEnd("the changing badge", () => solver.dispose());
  solver.configure(0, fixedSettings<string>([[assemble()]]));
  const notice = (reading: number) => ({ ...box(0, 10, 160), reading });
  solver.fit(0, { kind: "retired" });
  solver.fit(0, replace({ notice: notice(2944) }));
  solver.afterAssembly(0, pressOf(shatter({ speed: 0.06 })));
  // Place a checkpoint just after retirement with the last display before it.
  const forecast = solver.capture().open();
  atTestEnd("the seating forecast", () => forecast.dispose());
  const retirement = when(
    forecast.sample(500, "explicit").observation,
    "retirement",
  );
  solver.sample(retirement * 1000 - 20, "explicit");
  const restored = solver.capture(retirement * 1000 + 5).open(1000);
  atTestEnd("the restored badge", () => restored.dispose());
  restored.reconcile(fit({ notice: notice(3379) }));
  const { materials, observation } = restored.sample(1100, "explicit");
  expect(when(observation, "retirement")).toBe(retirement);
  expect(observation.fractures.length).toBeGreaterThan(1);
  const imprints = new Set(
    materials.filter((m) => m.fragments.length).map((m) => m.sheet),
  );
  expect(imprints.size).toBe(1);
  expect([...imprints][0]).toMatchObject({
    reading: 2944,
    frozenAt: Math.round(retirement * unitsPerSecond),
  });
});

it("keeps one-sided changes usable and rejects malformed authored choices before touching the world", () => {
  expect(() => shatter({ speed: 0 })).toThrow(MotionError);
  expect(() => shatter({ grainSize: 0 })).toThrow(MotionError);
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
  expect(w.sample(3600).pieces).toEqual([]);
  expect(w.solver.active).toBe(false);
});

it("withdraws standalone stock and keeps its heat out of the next cold gate", () => {
  const w = rig<string>();
  const remove = w.rules.use(assemble());
  w.rules.use(
    debris({ bottom: 30 }),
    thermal("hot", { kelvin: 540, specificHeat: 10 }),
  );
  w.solver.fit(0, { kind: "retired" });
  w.solver.fit(0, replace({ hot: rows.a }));
  const inFlight = w.sample(50).pieces[0]!;
  w.solver.fit(50, replace({ b: rows.b }));
  const next = w.sample(50);
  expect(next.pieces).toContainEqual(inFlight);
  expect(next.thermal.bodies[0]!.kelvin).toBe(540);
  w.sample(800);
  remove();
  w.rules.use(chain(shatter(), "cold", assemble()));
  w.solver.fit(800, replace({ c: rows.c }));
  const last = w.sample(1900);
  expect(stock(last)[0]?.time).toBe(when(last, "cold"));
  expect(last.pieces.some((p) => p.key === "hot")).toBe(true);
  expect(last.pieces.find((p) => p.key === "c")?.status).toBe("fitted");
});

it("allows ordinary driven admissions while a withdrawn flight coasts", () => {
  const w = rig<string>();
  const remove = w.rules.use(assemble());
  w.solver.fit(0, { kind: "retired" });
  w.solver.fit(0, replace({ badge: rows.a }));
  const badge = w.sample(50).pieces[0]!;
  remove();
  w.rules.use(free("load"), initial("load", { offset: [0.06, 0] }));
  w.solver.fit(50, replace({ load: box(0, 0, 40) }));
  const arrival = w.sample(50);
  expect(arrival.pieces).toContainEqual(badge);
  const load = arrival.pieces.find((p) => p.key === "load")!;
  expect(load.centre[0]).toBeCloseTo(0.08, 6);
  expect(
    w.sample(100).pieces.find((p) => p.key === "load")!.centre[1],
  ).toBeGreaterThan(load.centre[1]);
});

it("keeps a seat reserved across surface removal and a reused key", () => {
  const w = rig<string>();
  w.rules.use(
    chain(
      shatter({ pressure: 100 }),
      "firstOpening",
      assemble({ offset: [0, 0] }),
    ),
  );
  const remove = w.rules.use(solid("a", { friction: 0.3, restitution: 0.1 }));
  w.solver.fit(0, { kind: "retired" });
  w.solver.fit(0, replace({ a: rows.a }));
  expect(w.sample(0).pieces[0]?.status).toBe("fitted");
  remove();
  w.solver.fit(0, replace({ a: rows.a }));
  const waiting = w.sample(120);
  expect(stock(waiting)).toEqual([]);
  expect(waiting.pieces.map((p) => p.status)).toEqual(["retiring"]);
});

it("finishes a moving pin's trip after its key leaves the live drawing", () => {
  const w = rig<string>();
  w.rules.use(hold("a", { speed: 1 }), shatter({ pressure: 100 }));
  w.fit({ a: box(0, 0, 40) });
  w.fit({ a: box(100, 0, 40) });
  w.solver.fit(50, { kind: "retired" });
  const end = w.sample(500);
  expect(end.pieces[0]!.centre[0]).toBeCloseTo(0.12, 5);
  expect(end.pieces[0]!.velocity).toEqual([0, 0]);
  expect(w.solver.active).toBe(false);
});

it("retires at the refit that lets the final waiting cut lock immediately", () => {
  const w = rig<string>();
  w.rules.use(
    chain(
      shatter({ pressure: 100 }),
      "firstOpening",
      assemble({ offset: [0, 0] }),
    ),
    solid("badge", { friction: 0.2, restitution: 0 }),
  );
  w.fit({ wall: rows.a });
  w.solver.fit(0, replace({ badge: rows.a }));
  w.sample(0);
  expect(() => w.rules.use(gather("badge", { supply: "recover" }))).toThrow(
    /owns the supply/,
  );
  w.solver.afterAssembly(0, pressOf(shatter()));
  w.solver.fit(0, fit({ badge: rows.c }));
  const released = w.sample(0);
  expect(when(released, "retirement")).toBe(when(released, "firstOpening"));
  expect(released.fractures[0]?.key).toBe("badge");
  expect(released.pieces.some((p) => p.status === "fitted")).toBe(false);
});

const arresting = {
  density: 2,
  cuts: [],
  elastic: { depth: 0.008, modulus: 40000, drag: 0, maxStrain: 0.15 },
  fracture: { strength: 25000, toughness: 780 },
};

it("passes the press when an arrest releases the tip inside a larger fragment", () => {
  const w = rig<string>();
  w.rules.use(shatter(), free("bar"), material("bar", arresting));
  w.fit({ bar: box(10, 20, 140, 24), neighbor: box(150, 20, 80, 24) });
  w.solver.kick(0, "bar", point(0.5, 0.5), impulse(0, 0.045));
  w.solver.fit(0, { kind: "retired" });
  const start = w.sample(0);
  expect(start.fractures.map((f) => f.key)).toEqual(["bar"]);
  const restored = w.solver.capture().open();
  atTestEnd("the arrest", () => restored.dispose());
  const end = w.sample(100);
  expect(starts(end, "neighbor")).toBe(when(end, "lastBreak"));
  expect(restored.sample(100, "explicit").observation.milestones).toEqual(
    end.milestones,
  );
});

it("exports hot fragments and sleeps with a blocked row until a new fit opens space", () => {
  const w = rig<string>();
  w.rules.use(
    chain(shatter({ pressure: 100 }), "firstOpening", assemble()),
    free("bar"),
    material("bar", arresting),
    thermal("bar", { kelvin: 540, specificHeat: 10 }),
  );
  const wall = box(600, 80, 100, 20);
  w.fit({ bar: box(10, 20, 140, 24), wall });
  const bar = w.sample(0).pieces.find((p) => p.key === "bar")!;
  w.solver.kick(0, "bar", point(0.5, 0.5), impulse(0, 0.045));
  w.solver.fit(0, replace({ next: wall }));
  const end = w.sample(1800);
  expect(end.pieces.map((p) => p.key)).toEqual(["wall"]);
  expect(end.milestones.map((m) => m.kind)).toEqual(["retirement"]);
  expect(
    end.exchanges.reduce((sum, x) => sum + (x.outgoing?.mass ?? 0), 0),
  ).toBeCloseTo(bar.mass, 8);
  expect(w.solver.active).toBe(false);
  expect(w.sample(7000).exchanges).toEqual([]);
  w.fit({ next: box(800, 80, 100, 20) });
  expect(w.solver.active).toBe(true);
  const resumed = w.sample(8100);
  expect(stock(resumed)[0]?.time).toBe(when(resumed, "firstOpening"));
  expect(resumed.pieces.find((p) => p.key === "next")?.status).toBe("fitted");
});

it.each(["rigid", "elastic"])(
  "lets a falling %s load leave after a failed press without inventing a break",
  (kind) => {
    const w = rig<string>();
    w.rules.use(
      free("load"),
      chain(shatter({ pressure: 100 }), "lastBreak", assemble()),
    );
    if (kind === "elastic") w.rules.use(material("load", arresting));
    w.fit({ load: box(0, 0, 120, 20) });
    const before = w.sample(0).pieces[0]!;
    w.solver.fit(0, replace({ next: box(300, 0, 120, 20) }));
    const done = w.sample(2000);
    expect(done.fractures).toEqual([]);
    expect(done.milestones.map((m) => m.kind)).toEqual([
      "retirement",
      "firstOpening",
    ]);
    expect(done.pieces).toEqual([]);
    expect(done.exchanges).toHaveLength(1);
    expect(done.exchanges[0]?.outgoing?.mass).toBeCloseTo(before.mass, 8);
    expect(w.solver.active).toBe(false);
  },
);

it("keeps the mass of a fracturing bar through an instant selection change", () => {
  const w = rig<string>();
  w.rules.use(free("bar"), material("bar", arresting));
  w.fit({ bar: box(10, 20, 140, 24) });
  w.solver.kick(0, "bar", point(0.5, 0.5), impulse(0, 0.045));
  const before = w.sample(0);
  expect(before.pieces.some((p) => p.status === "fitted")).toBe(true);
  w.solver.fit(0, { kind: "retired" });
  const after = w.sample(0);
  expect(after.pieces.every((p) => p.status === "detached")).toBe(true);
  expect(after.pieces.reduce((s, p) => s + p.mass, 0)).toBeCloseTo(
    before.fractures[0]!.before.mass,
    9,
  );
  expect(after.milestones).toEqual([]);
});

it("collects chips created below the outlet before admitting the next support at the same instant", () => {
  const w = rig<string>();
  w.rules.use(shatter({ speed: 0.0001 }), debris({ bottom: 0 }));
  w.fit({ a: rows.a, b: rows.b });
  w.solver.fit(0, { kind: "retired" });
  const out = w.sample(0);
  expect(out.fractures.map((f) => f.key)).toEqual(["a", "b"]);
  expect(out.pieces).toEqual([]);
  expect(out.milestones.map((m) => m.kind)).toEqual([
    "retirement",
    "lastBreak",
    "cold",
  ]);
  expect(w.solver.active).toBe(false);
});

it("exports a falling group with its stored energy even while a slow crack is advancing", () => {
  const w = rig<string>();
  const bottom = signal(2);
  w.rules.use(shatter({ speed: 0.0001 }), debris({ bottom }));
  w.fit({ a: rows.a });
  w.solver.fit(0, { kind: "retired" });
  const start = w.sample(0);
  const { mass, energy, elasticEnergy } = start.fractures[0]!.after;
  expect(elasticEnergy).toBeGreaterThan(0);
  expect(w.solver.active).toBe(true);
  bottom.set(0);
  const out = w.sample(0);
  expect(out.pieces).toHaveLength(0);
  expect(out.exchanges.reduce((n, e) => n + e.outgoing!.mass, 0)).toBeCloseTo(
    mass,
    9,
  );
  expect(out.exchanges.reduce((n, e) => n + e.outgoing!.energy, 0)).toBeCloseTo(
    energy + elasticEnergy,
    8,
  );
  expect(out.milestones.map((e) => e.kind)).toEqual(["cold"]);
  expect(w.solver.active).toBe(false);
});

it("still presses the surviving cut when its neighbor falls away before the strike", () => {
  const w = rig<string>();
  w.rules.use(
    shatter({ speed: 0.08 }),
    free("b"),
    material("b", { density: 1, cuts: [0.5] }),
  );
  w.fit({ a: rows.a, b: box(1000, 20, 92, 24), c: box(1200, 20, 92, 24) });
  w.solver.kick(0, "b", point(0.25, 0.5), impulse(0, 0.1));
  w.solver.fit(0, { kind: "retired" });
  const result = w.sample(400);
  const departed = result.exchanges.find(
    (e) => e.key === "b" && e.interval[0] === 0,
  )!;
  expect(departed.interval).toEqual([0, 0.5]);
  expect(starts(result, "b")).toBeGreaterThan(departed.time);
  expect(starts(result, "c")).toBeGreaterThanOrEqual(starts(result, "b"));
  expect(result.milestones.map((e) => e.kind)).toEqual(["retirement"]);
});

it.each(["replace", "afterAssembly"])(
  "exports a sleeping load already beyond the outlet at %s without waiting for a tick",
  (mode) => {
    const w = rig<string>();
    const exit = shatter({ pressure: 100 });
    const surface = { friction: 0.5, restitution: 0 };
    w.rules.use(
      exit,
      debris({ bottom: 0.08 }),
      free("load"),
      solid("load", surface),
      solid("floor", surface),
    );
    w.fit({ load: box(0, 100, 48, 20), floor: box(-24, 121, 96, 20) });
    const before = w.sample(3000);
    expect(before.pieces).toHaveLength(2);
    expect(w.solver.active).toBe(false);
    if (mode === "replace") w.solver.fit(3000, { kind: "retired" });
    else w.solver.afterAssembly(3000, pressOf(exit));
    const result = w.sample(3000);
    expect(result.exchanges.map((e) => e.key)).toEqual(["load"]);
    expect(result.exchanges[0]!.time).toBe(when(result, "retirement"));
    expect(result.pieces.map((p) => p.key)).toEqual(["floor"]);
    expect(result.milestones.map((e) => e.kind)).toEqual(["retirement"]);
    expect(w.solver.active).toBe(false);
  },
);

it("withdraws the drive from an ongoing fracture and releases the remnants at arrest", () => {
  const w = rig<string>();
  w.rules.use(
    chain(shatter(), "cold", assemble()),
    drive("bar", { x: 0.08, y: 0 }),
    material("bar", arresting),
  );
  w.fit({ bar: box(10, 20, 140, 24) });
  w.solver.kick(0, "bar", point(0.5, 0.5), impulse(0, 0.045));
  expect(w.sample(0).fractures.length).toBeGreaterThan(0);
  w.solver.fit(0, replace({ new: rows.a }));
  const stopped = w.sample(100);
  expect(stopped.pieces.some((p) => p.status === "retiring")).toBe(false);
  const momentum = stopped.pieces.reduce(
    (sum, p) => sum + p.mass * p.velocity[0],
    stopped.exchanges.reduce(
      (sum, x) => sum + (x.outgoing?.momentum[0] ?? 0),
      0,
    ),
  );
  expect(momentum).toBeCloseTo(0, 6);
  const done = w.sample(2600);
  expect(stock(done)[0]?.time).toBe(when(done, "cold"));
  expect(done.pieces.map((p) => p.key)).toEqual(["new"]);
});
