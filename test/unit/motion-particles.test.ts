import { kelvin } from "../../packages/motion/src/values";
import { ready } from "../../packages/motion/src/ready";
import {
  population,
  wind,
  thermal,
  hold,
  solid,
  samples,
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
const flight = { radius: 0.002, extent: [1, 1] as const };
const source = { from: "nozzle" };

test("moving nozzle launches independent pairs, with drag set by area and mass", () => {
  const run = (speed: number) => {
    const w = rig<"bar">();
    const a = population({ mass: 1e-6, area: 1e-4, flight }),
      b = population({ mass: 1e-5, area: 1e-5, flight });
    w.rules.use(
      a,
      b,
      wind({ x: speed, y: 0 }),
      thermal(a, { specificHeat: 100 }),
    );
    for (let t = 0; t < 3; t++) {
      const group = Array.from({ length: 12 }, (_, i) => ({
        at: [0.01 + t * 0.001, 0.01 + i * 0.005] as const,
        spin: 3,
        angle: 0.1,
      }));
      for (const p of [a, b]) w.solver.deposit(t * 10, p, group, source);
    }
    const start = w.sample(30);
    const fork = w.solver.capture().open(30);
    atTestEnd("airborne fork", () => fork.dispose());
    const end = w.sample(80);
    expect(fork.sample(80, "explicit").observation).toEqual(end);
    expect(end.particles[0]!.positions).toEqual(samples(end, a).positions);
    expect(end.particles[0]!.spins).toHaveLength(36);
    expect(end.particles[0]!.angles[0]).toBeGreaterThan(
      start.particles[0]!.angles[0]!,
    );
    return end;
  };
  const still = run(0),
    cross = run(1);
  expect(still.particles[0]!.positions[0]).toEqual(
    still.particles[1]!.positions[0],
  );
  expect(
    cross.particles[0]!.positions[0]! - cross.particles[1]!.positions[0]!,
  ).toBeGreaterThan(0.02);
  expect(cross.gas.x).toBeLessThan(0);
  expect(cross.gas.work).toBeCloseTo(-cross.gas.x, 10);
  expect(cross.gas.dissipated).toBeGreaterThan(0);
});

test("matched gas does no work and fast export retains enthalpy of survivors", () => {
  const w = rig<"bar">(),
    p = population({ mass: 0.001, area: 0.001, flight });
  w.rules.use(p, thermal(p, { specificHeat: 100 }), wind({ x: 20, y: 0 }));
  w.solver.deposit(
    0,
    p,
    [
      { at: [0.99, 0.01], velocity: [20, 0], kelvin: kelvin.parse(600) },
      { at: [0.1, 0.01], velocity: [20, 0], kelvin: kelvin.parse(400) },
    ],
    source,
  );
  const end = w.sample(9);
  expect(end.gas).toMatchObject({ exported: 1, dissipated: 0, work: 0 });
  expect(end.gas.exportedX).toBeCloseTo(0.02, 7);
  expect(samples(end, p).kelvin).toEqual([400]);
  expect(
    end.thermal.transfers.find((t) => t.source === "export")?.joules,
  ).toBeCloseTo(-60);
});

test("CCD catches a fast grain at a thin fitted floor and lets it sleep", () => {
  const w = rig<"floor">(),
    p = population({ mass: 1e-5, area: 1e-6, flight });
  w.rules.use(
    p,
    hold("floor"),
    solid("floor", { friction: 0.5, restitution: 0 }),
    thermal(p, { specificHeat: 100 }),
  );
  w.fit({ floor: box(0, 80, 200, 2) });
  w.solver.deposit(0, p, [{ at: [0.1, 0.02], velocity: [0, 16] }], source);
  const settled = w.sample(3000);
  expect(settled.particles[0]!.positions[1]).toBeCloseTo(0.078, 3);
  expect(settled.particles[0]!.sleeping).toBe(1);
  expect(w.solver.active).toBe(false);
  w.rules.use(wind({ x: 10, y: 0 }));
  expect(w.solver.active).toBe(true);
});

test("motion along the inclusive export boundary stays in the batch", () => {
  const w = rig<"bar">(),
    p = population({
      mass: 0.001,
      area: 0.001,
      flight: { ...flight, extent: [0.1, 1] },
    });
  w.rules.use(p);
  w.solver.deposit(0, p, [{ at: [0.1, 0.1] }], source);
  expect(w.sample(9).gas.exported).toBe(0);
});

test("full contact grains collide while scene-only grains cross outside the fitted controls", () => {
  function run(contacts: "all" | "scene") {
    const w = rig<"bar">(),
      p = population({
        mass: 0.001,
        area: 0.0001,
        flight: { ...flight, contacts, restitution: 1, drag: 0 },
      });
    w.rules.use(p, hold("bar"), solid("bar", { friction: 0, restitution: 0 }));
    w.fit({ bar: box(0, 0, 10, 10) });
    w.solver.deposit(
      0,
      p,
      [
        { at: [0.2, 0.3], velocity: [0.5, 0] },
        { at: [0.22, 0.3], velocity: [-0.5, 0] },
      ],
      source,
    );
    return w.sample(50).particles[0]!.velocities[0]!;
  }
  expect(run("all")).toBeLessThan(0);
  expect(run("scene")).toBeGreaterThan(0);
});
