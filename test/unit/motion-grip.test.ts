import { MotionError } from "../../packages/motion/src/contract";
import { Dynamics } from "../../packages/motion/src/dynamics";
import { rectangle, type Bounds, type MaterialFit } from "../../packages/motion/src/geometry";
import { ready } from "../../packages/motion/src/ready";
import { follow, grab, material, resolve, type Rule } from "../../packages/motion/src/rules";
import { atTestEnd } from "../helpers/test-end";

// [LAW:no-ambient-temporal-coupling] Rapier reads the profiling clock on
// step. Freeze it so only the dates sent to Dynamics can advance motion.
beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});

function fit(x = 0, width = 80, triangles = rectangle(0, 0, width, 20)): MaterialFit<string, Bounds> {
  const sheet: Bounds = { originPx: [x, 0], sizePx: [width, 20], triangles };
  return { kind: "refit", members: new Map([["job", { status: "fitted", sheet }]]) };
}

function mounted(...rules: Rule<string>[]) {
  const world = new Dynamics<string>();
  atTestEnd("the motion solver", () => world.dispose());
  world.configure(0, resolve([rules]));
  world.fit(0, fit());
  return world;
}

const drive = follow("job"), permission = grab("job");

test("grab claims one permission, leaves fixed material fixed and a short press at rest", () => {
  expect(() => resolve([[permission], [permission]])).toThrow(MotionError);
  const world = mounted(permission);
  expect(world.pick("job", 0, 0.5, 0.5)).toBeUndefined();
  world.configure(0, resolve([[drive]]));
  expect(world.pick("job", 0, 0.5, 0.5)).toBeUndefined();
  world.sample(25);
  expect(world.configure(25, resolve([[drive], [permission]]))).toBe(false);
  const press = world.pick("job", 0, 0.5, 0.5)!;
  expect(press.valid).toBe(true);
  expect(press.release(100)).toBe(false);
  expect(press.valid).toBe(false);
  expect(world.moving).toBe(false);
});
