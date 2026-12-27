import { point, impulse } from "../../packages/motion/src/values";
import { ready } from "../../packages/motion/src/ready";
import {
  air,
  fan,
  hold,
  free,
  pivot,
  population,
  solid,
} from "../../packages/motion/src/rules";
import { rig, box } from "../helpers/motion";
import { atTestEnd } from "../helpers/test-end";

beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});
const grid = { columns: 24, rows: 12, spacing: 0.02 };
const face = { friction: 0.2, restitution: 0 };

test("overlapping fans, a held vane and bypass share one open field through restore", () => {
  function run(vane: boolean) {
    const w = rig<"plate">();
    w.rules.use(air(grid), hold("plate"));
    if (vane) w.rules.use(solid("plate", face));
    w.fit({ plate: box(145, 50, 10, 140) });
    const off = w.rules.use(
      fan({ at: [0.11, 0.11], x: 0.004, y: 0.001 }),
      fan({ at: [0.11, 0.13], x: 0.004, y: -0.001 }),
    );
    const mid = w.sample(100).air!;
    expect(mid.fanWork).toBeGreaterThan(0);
    expect(mid.fanX).toBeCloseTo(0.0008, 9);
    expect(mid.x + mid.exportedX).toBeCloseTo(mid.fanX + mid.supportX, 11);
    expect(mid.supportWork).toBe(0);
    const old = mid.at([0.17, 0.12])!.x;
    const fork = w.solver.capture().open(100);
    atTestEnd("field fork", () => fork.dispose());
    const end = w.sample(150).air!;
    const copy = fork.sample(150, "explicit").observation.air!;
    expect(copy.at([0.17, 0.12])).toEqual(end.at([0.17, 0.12]));
    expect(copy.moment).toEqual(end.moment);
    expect(mid.at([0.17, 0.12])!.x).toBe(old);
    off();
    w.sample(2000);
    expect(w.solver.active).toBe(false);
    return old;
  }
  expect(run(false)).toBeGreaterThan(run(true));
});

test("a refitted moving plate leaves a wake across cells and visibly deflects a tracer", () => {
  const run = (move: boolean, resolution: number) => {
    const w = rig<"plate">();
    const dust = population({
      mass: 1e-7,
      area: 0.0001,
      flight: { extent: [0.48, 0.24], radius: 0.001 },
    });
    w.rules.use(
      air({
        columns: 24 * resolution,
        rows: 12 * resolution,
        spacing: 0.02 / resolution,
      }),
      hold("plate", { speed: 1 }),
      solid("plate", face),
      dust,
    );
    w.fit({ plate: box(60, 40, 10, 160) });
    expect(w.solver.active).toBe(false);
    w.sample(0);
    if (move) w.fit({ plate: box(140, 40, 10, 160) });
    w.solver.deposit(0, dust, [{ at: [0.17, 0.12] }], { from: "tracer" });
    const end = w.sample(100);
    expect(end.air!.steps).toBeLessThan(160);
    if (move) {
      expect(end.air!.supportWork).toBeGreaterThan(0);
      expect(end.air!.at([0.23, 0.12])!.x).toBeGreaterThan(0);
    }
    return end.particles[0]!.positions[0]!;
  };
  const still = run(false, 1),
    coarse = run(true, 1),
    fine = run(true, 2);
  expect(coarse - still).toBeGreaterThan(0.002);
  expect(fine - still).toBeGreaterThan(0.002);
  expect(Math.abs(coarse - fine)).toBeLessThan(0.02);
});

test("pivot motion drives opposite currents at the ends without a fan", () => {
  const w = rig<"plate" | "pin">();
  const at = point(0.5, 0.5);
  w.rules.use(
    air(grid),
    hold("pin"),
    free("plate"),
    solid("plate", face),
    pivot({ key: "pin", at }, { key: "plate", at }),
  );
  w.fit({ plate: box(195, 40, 10, 160), pin: box(195, 115, 10, 10) });
  w.solver.kick(0, "plate", point(0.5, 0.1), impulse(0.0002, 0));
  const { air: flow } = w.sample(20);
  expect(flow!.fanWork).toBe(0);
  expect(flow!.at([0.2, 0.06])!.x).toBeGreaterThan(0.01);
  expect(flow!.at([0.2, 0.18])!.x).toBeLessThan(-0.01);
});

test("a full partition stops transport even when thinner than a cell", () => {
  const w = rig<"wall">();
  w.rules.use(
    air(grid),
    hold("wall"),
    solid("wall", face),
    fan({ at: [0.11, 0.11], x: 0.004, y: 0 }),
  );
  w.fit({ wall: box(153, -10, 3, 260) });
  const field = w.sample(100).air!;
  expect(field.at([0.11, 0.11])!.x).toBeGreaterThan(0.01);
  expect(field.at([0.21, 0.11])!.x).toBeCloseTo(0, 12);
  expect(field.moment + field.exportedMoment).toBeCloseTo(
    field.fanMoment + field.supportMoment,
    12,
  );
});

test("a transverse load 1 mm inside a 40 mm grid closes the angular budget through the ambient edge", () => {
  const w = rig<"unused">();
  const p = population({
    mass: 0.0002,
    area: 0.001,
    flight: { radius: 0.001, extent: [0.4, 0.4] },
  });
  w.rules.use(air({ columns: 10, rows: 10, spacing: 0.04 }), p);
  w.solver.deposit(0, p, [{ at: [0.001, 0.18], velocity: [0, 2] }], {
    from: "jet",
  });
  const { air: f, gas } = w.sample(9);
  expect(f!.particleY).toBeLessThan(0);
  expect(gas.y).toBe(0);
  expect(f!.exportedY).toBeGreaterThan(0);
  expect(f!.y + f!.exportedY).toBeCloseTo(-f!.particleY, 13);
  expect(f!.moment + f!.exportedMoment).toBeCloseTo(
    -Math.fround(0.001) * f!.particleY,
    13,
  );
});

test("a moving swarm deflects a separated batch only after transport, with gravity unchanged in isolation", () => {
  const run = (shared: boolean, speed: number) => {
    const w = rig<"rail">();
    const flight = { radius: 0.001, extent: [0.48, 0.24] as const };
    const jet = population({ mass: 0.00001, area: 0.001, flight }),
      dust = population({ mass: 1e-7, area: 0.0001, flight });
    w.rules.use(hold("rail"), solid("rail", face), jet, dust);
    w.fit({ rail: box(0, 220, 480, 10) });
    if (shared) w.rules.use(air(grid));
    for (const [p, x, v] of [
      [jet, 0.12, speed],
      [dust, 0.2, 0],
    ] as const)
      w.solver.deposit(
        0,
        p,
        Array.from({ length: 36 }, (_, i) => ({
          at: [x, 0.06 + 0.002 * i] as const,
          velocity: [v, 0] as const,
        })),
        { from: "nozzle" },
      );
    const early = w.sample(9),
      late = w.sample(100);
    expect(early.particles[1]!.velocities[0]).toBe(0);
    expect(late.particles[1]!.positions[1]).toBeGreaterThan(0.06);
    return late.particles[1]!.positions;
  };
  expect(run(false, 2)).toEqual(run(false, 0));
  expect(run(true, 2)[0]! - run(true, 0)[0]!).toBeGreaterThan(0.001);
});

test("an off-centre fan transfers the supported load to a released vane and wakes it", () => {
  function vane(pinned: boolean) {
    const w = rig<"plate">();
    w.rules.use(
      air(grid),
      pinned ? hold("plate") : free("plate"),
      solid("plate", face),
      fan({ at: [0.13, 0.07], x: 0.012, y: 0 }),
    );
    w.fit({ plate: box(139, 40, 3, 160) });
    const end = w.sample(9),
      p = end.pieces[0]!,
      f = end.air!;
    expect(f.x + f.exportedX + f.solidX).toBeCloseTo(f.fanX + f.supportX, 12);
    expect(f.moment + f.exportedMoment + f.solidMoment).toBeCloseTo(
      f.fanMoment + f.supportMoment,
      12,
    );
    if (!pinned) {
      expect(p.velocity[0] * p.mass).toBeCloseTo(f.solidX, 9);
      expect(p.spin * p.inertia).toBeCloseTo(
        f.solidMoment - 0.1405 * f.solidY + 0.12 * f.solidX,
        9,
      );
      expect(p.spin).toBeGreaterThan(0);
      expect(f.supportWork).toBe(0);
      return f.solidX;
    }
    expect(p.spin).toBe(0);
    return -f.supportX;
  }
  const pinned = vane(true),
    freeLoad = vane(false);
  expect(freeLoad).toBeGreaterThan(0);
  expect(pinned).toBeGreaterThan(freeLoad);
});

test("a fan next to a partition cannot inject into its far side", () => {
  const w = rig<"wall">();
  w.rules.use(
    air(grid),
    hold("wall"),
    solid("wall", face),
    fan({ at: [0.152, 0.11], x: 0.004, y: 0.001 }),
  );
  w.fit({ wall: box(153, -10, 3, 260) });
  const field = w.sample(100).air!;
  expect(field.at([0.21, 0.11])!.x).toBeCloseTo(0, 12);
  expect(field.moment + field.exportedMoment).toBeCloseTo(
    field.fanMoment + field.supportMoment,
    12,
  );
});

test("internal drag closes impulse before any disturbance reaches an edge", () => {
  const w = rig<"rail">();
  const p = population({
    mass: 1e-5,
    area: 0.0001,
    flight: { radius: 0.001, extent: [0.48, 0.24] },
  });
  w.rules.use(p, air(grid));
  w.solver.deposit(0, p, [{ at: [0.23, 0.11], velocity: [1, 0] }], {
    from: "jet",
  });
  const s = w.sample(9),
    f = s.air!;
  expect(f.exportedX).toBeCloseTo(0, 14);
  expect(f.x + 1e-5 * s.particles[0]!.velocities[0]!).toBeCloseTo(0.00001, 11);
  expect(f.moment + f.particleMoment).toBeCloseTo(0, 14);
  expect(s.gas.dissipated).toBeGreaterThan(0);
});

test("local field changes wake a sleeping vane", () => {
  const w = rig<"plate" | "pin">(),
    at = point(0.5, 0.5);
  w.rules.use(
    air(grid),
    hold("pin"),
    free("plate"),
    solid("plate", face),
    pivot({ key: "pin", at }, { key: "plate", at }),
  );
  w.fit({ plate: box(139, 40, 3, 160), pin: box(135.5, 115, 10, 10) });
  w.sample(3000);
  expect(w.solver.active).toBe(false);
  w.rules.use(fan({ at: [0.13, 0.07], x: 0.012, y: 0 }));
  const s = w.sample(3020);
  expect(s.pieces.find((p) => p.key === "plate")!.spin).toBeGreaterThan(0);
});

test("a one-cell channel carries thrust without sampling through either wall", () => {
  const w = rig<"a" | "b">();
  w.rules.use(
    air(grid),
    hold("a"),
    hold("b"),
    solid("a", face),
    solid("b", face),
    fan({ at: [0.152, 0.11], x: 0.004, y: 0.001 }),
  );
  w.fit({ a: box(131, -10, 3, 260), b: box(153, -10, 3, 260) });
  const f = w.sample(100).air!;
  expect(f.at([0.09, 0.11])!.x).toBeCloseTo(0, 12);
  expect(f.at([0.21, 0.11])!.x).toBeCloseTo(0, 12);
  expect(f.at([0.15, 0.11])!.y).toBeGreaterThan(0);
  expect(f.moment + f.exportedMoment).toBeCloseTo(
    f.fanMoment + f.supportMoment,
    12,
  );
});

test("a sampled plate stops at its accepted pose and retains the earlier moving sample", () => {
  const w = rig<"plate">();
  w.rules.use(air(grid), hold("plate", { speed: 1 }), solid("plate", face));
  w.fit({ plate: box(92, 40, 4, 160) });
  w.sample(0);
  w.fit({ plate: box(108, 40, 4, 160) });
  const early = w.sample(9);
  const x = early.pieces[0]!.centre[0] + 0.002;
  const moving = early.air!.at([x, 0.12])!.x;
  expect(moving).toBeCloseTo(1, 4);
  const stopped = w.sample(17);
  expect(stopped.air!.at([0.112, 0.12])!.x).toBeCloseTo(0, 4);
  expect(early.air!.at([x, 0.12])!.x).toBe(moving);
});
