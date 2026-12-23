import { Dynamics } from "../../packages/motion/src/dynamics";
import { rectangle, type Bounds, type MaterialFit } from "../../packages/motion/src/geometry";
import { ready } from "../../packages/motion/src/ready";
import { free, hold, spring, targets, type Rule } from "../../packages/motion/src/rules";
import { point } from "../../packages/motion/src/values";
import { fixedSettings as resolve } from "../helpers/motion";
import { atTestEnd } from "../helpers/test-end";

beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});

type Key = "left" | "right" | "vane";
function box(x: number, y: number, w: number, h = 18): Bounds {
  return { originPx: [x, y], sizePx: [w, h], triangles: rectangle(0, 0, w, h) };
}
const sheets = { left: box(0, 0, 24), right: box(72, 0, 24), vane: box(0, 60, 96) };
function fit(layout: Partial<Record<Key, Bounds>>): MaterialFit<Key, Bounds> {
  return {
    kind: "refit",
    members: new Map(Object.entries(layout).map(([key, sheet]) => [key as Key, { status: "fitted", sheet }] as const)),
  };
}

// Each damped spring carries half the vane's 17 mN weight about 8 px
// beyond its 50 mm rest length.
const settings = { stiffness: 1, damping: 0.05, length: 0.05 };
const base: Rule<Key>[] = [hold("left"), hold("right"), free("vane")];
const a = spring<Key>({ key: "left", at: point(0.5, 0.5) }, { key: "vane", at: point(0.125, 0.5) }, settings);
const b = spring<Key>({ key: "right", at: point(0.5, 0.5) }, { key: "vane", at: point(0.875, 0.5) }, settings);

// [LAW:behavior-not-structure] Each connection is its own rule group, as
// two `select` calls would install them.
function hung(...connections: Rule<Key>[]) {
  const world = new Dynamics<Key>();
  atTestEnd("the motion solver", () => world.dispose());
  world.configure(0, resolve([base, ...connections.map(c => [c])]));
  world.fit(0, fit(sheets));
  for (let t = 100; t <= 3000; t += 100) world.sample(t);
  return world;
}
const vane = (world: Dynamics<Key>, now: number, mode: "display" | "explicit" = "display") =>
  world.sample(now, mode).observation.pieces.find(p => p.key === "vane")!;

test("a connection names both of its ends", () => {
  expect(targets(a)).toEqual(["left", "vane"]);
});

test("two connections bear a body until it falls silent", () => {
  const world = hung(a, b);
  expect(world.moving).toBe(false);
  const rest = vane(world, 3100);
  expect(rest.velocity).toEqual([0, 0]);
  // Rapier sleeps the vane within a milliradian of level.
  expect(Math.abs(rest.angle)).toBeLessThan(0.002);
  // 60 px down at the pins, 50 mm of rest length plus the stretch.
  expect(rest.centre[1]).toBeGreaterThan(0.009 + 0.05);
});

test.each([
  ["right", [a], 1],
  ["left", [b], -1],
])("removing the %s connection takes only its own load away", (_, kept, turn) => {
  const world = hung(a, b);
  world.configure(3000, resolve([base, ...kept.map(c => [c])]));
  const swinging = vane(world, 3050, "explicit");
  expect(Math.sign(swinging.spin)).toBe(turn);
  // The remaining spring still bears the vane, so it falls slower than free.
  expect(swinging.velocity[1]).toBeGreaterThan(0);
  expect(swinging.velocity[1]).toBeLessThan(9.81 * 0.05 * 0.9);

  const loose = hung(a, b);
  loose.configure(3000, resolve([base]));
  expect(vane(loose, 3050, "explicit").velocity[1]).toBeCloseTo(9.81 * 0.05, 3);
});

test("a moving pin carries its end of the connection", () => {
  const world = hung(a, b);
  world.fit(3000, fit({ ...sheets, left: box(-40, 0, 24) }));
  const pulled = vane(world, 3200, "explicit");
  expect(pulled.velocity[0]).toBeLessThan(0);
  expect(pulled.spin).not.toBe(0);
});

test("an end that leaves the layout suspends its connection until it returns", () => {
  const world = hung(a, b);
  world.fit(3000, fit({ left: sheets.left, vane: sheets.vane }));
  const coasting = world.sample(3050, "explicit").observation.pieces;
  expect(coasting.find(p => p.key === "right")!.status).toBe("retiring");
  expect(Math.sign(coasting.find(p => p.key === "vane")!.spin)).toBe(1);

  const kept = hung(a);
  world.fit(3050, fit(sheets));
  const returned = world.sample(3050).observation.pieces.find(p => p.key === "right")!;
  expect(returned.status).toBe("fitted");
  // The returning end pulls again: the vane's right side stops falling
  // sooner than it does on the one remaining connection.
  expect(vane(world, 3400, "explicit").angle).toBeLessThan(vane(kept, 3400, "explicit").angle);
});

test("a restored checkpoint continues both connections exactly", () => {
  function swing() {
    const world = hung(a, b);
    world.fit(3000, fit({ ...sheets, left: box(-40, 0, 24) }));
    world.sample(3100, "explicit");
    return world;
  }
  const control = swing();
  const saved = swing().capture();
  const restored = saved.open(5100);
  atTestEnd("the restored solver", () => restored.dispose());
  expect(restored.sample(5100).observation).toEqual(control.sample(3100).observation);
  expect(restored.sample(5250, "explicit").observation).toEqual(control.sample(3250, "explicit").observation);
  restored.configure(5250, resolve([base, [a]]));
  control.configure(3250, resolve([base, [a]]));
  expect(restored.sample(5400, "explicit").observation).toEqual(control.sample(3400, "explicit").observation);
});
