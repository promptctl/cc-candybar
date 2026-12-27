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
