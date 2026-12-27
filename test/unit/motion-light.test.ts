import { Oklch } from "@promptctl/rich-js";
import { MotionError, signal } from "../../packages/motion/src/contract";
import { ready } from "../../packages/motion/src/ready";
import {
  elevation,
  free,
  lamp,
  thermal,
} from "../../packages/motion/src/rules";
import { impulse, point } from "../../packages/motion/src/values";
import { box, rig } from "../helpers/motion";

beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});

const mount = { key: "carrier", at: point(0.75, 0.5) } as const;

test("a rejected live edit keeps both lamps on the accepted sample", () => {
  const scene = rig<string>();
  const power = signal(0.2);
  const pink = new Oklch(0.7, 0.15, 20);
  scene.rules.use(
    lamp(mount, { height: 0.12, candela: power, color: pink }),
    lamp(mount, { height: 0.08, candela: power }),
    elevation("carrier", 0.03),
  );
  scene.fit({ carrier: box(0, 0, 36) });
  const read = () => scene.solver.sample(0).materials[0]!;
  const before = read();
  expect(before.lamps).toHaveLength(2);
  expect(before.lamps![0]!.rgb).not.toBe(before.lamps![1]!.rgb);
  power.set(-1);
  expect(scene.faults).toHaveLength(1);
  expect(read().lamps).toEqual(before.lamps);
  expect(() => scene.rules.use(elevation("carrier", 0))).toThrow(
    /Duplicate elevation/,
  );
  expect(() => lamp(mount, { height: 0, candela: 1 })).toThrow(MotionError);
  expect(() => elevation("carrier", -1)).toThrow(MotionError);
  expect(read().elevation).toBe(0.03);
  power.set(1);
  expect(read().lamps!.map((l) => l.candela)).toEqual([1, 1]);
  expect(before.lamps!.map((l) => l.candela)).toEqual([0.2, 0.2]);
  expect(scene.solver.active).toBe(false);
});

test("lighting edits between ticks leave flight, heat and the work ledger unchanged", () => {
  function toss() {
    const scene = rig<string>();
    scene.rules.use(
      free("carrier"),
      thermal("carrier", { specificHeat: 220, kelvin: 2500, emissivity: 0.8 }),
    );
    scene.fit({ carrier: box(10, 10, 20) });
    scene.solver.kick(0, mount.key, mount.at, impulse(0.001, 0.002));
    return scene;
  }
  const lit = toss(),
    control = toss();
  const power = signal(0);
  const launch = lit.solver.sample(0);
  control.sample(0);
  lit.at(3);
  const stop = lit.rules.use(
    lamp(mount, { height: 0.1, candela: power }),
    elevation("carrier", 0.05),
  );
  lit.at(7);
  power.set(0.25);
  expect(lit.changes.at(-1)).toBe(true);
  expect(lit.sample(25)).toEqual(control.sample(25));
  lit.at(29);
  stop();
  expect(lit.sample(50)).toEqual(control.sample(50));
  expect(launch.materials[0]!.fragments[0]!.radiation?.kelvin).toBe(2500);
  expect(
    lit.solver.sample(50).materials[0]!.fragments[0]!.radiation?.kelvin,
  ).toBeLessThan(2500);
});
