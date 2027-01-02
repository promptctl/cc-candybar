import { partitionAtSites, Region, type Point } from "@promptctl/candymotion";
import {
  plateStock,
  separating,
  type Pose,
} from "@promptctl/candymotion/rapier";
import { copy, expect, impulse, setup } from "./rapier-load.js";
import { result } from "./result.js";

// A rack of calibrated weights. It needs no front, ink, renderer or clock
// other than the fixed interval of the mechanical assembly.
const rack = Symbol("rack");
const at = (x: number, y: number): Point<typeof rack> => ({
  frame: rack,
  x,
  y,
});
const strip = new Region(rack, [[at(0, 0), at(6, 0), at(6, 1), at(0, 1)]]);
const sites = [0.5, 1.5, 4.5].map((x) => ({ id: Symbol(), at: at(x, 0.5) }));

function balance(poses: Pose[], tick: number) {
  let mass = 0,
    x = 0,
    y = 0,
    px = 0,
    py = 0,
    angular = 0;
  for (const p of poses) {
    const { mass: m, inertia } = p.mass!;
    mass += m;
    x += p.x * m;
    y += p.y * m;
    px += p.vx * m;
    py += p.vy * m;
    angular += inertia * p.spin + m * (p.x * p.vy - p.y * p.vx);
  }
  expect(mass, 6);
  expect(x / mass, 3 + 0.03 * tick);
  expect(y / mass, -2 - 0.02 * tick);
  expect(px, 18);
  expect(py, -12);
  // Rapier stores each pose and inertia as f32.
  if (!(Math.abs(angular - 37) < 5e-5))
    throw Error("angular momentum about the origin");
}

function weigh(second: boolean, arm: number, reverse: boolean) {
  const { division } = partitionAtSites(
    strip,
    reverse ? sites.slice().reverse() : sites,
  );
  if (!division) throw Error("undivided rack");
  const { w, id, port, read } = setup([
    {
      id: Symbol(),
      x: 3,
      y: -2,
      angle: -0.02,
      motion: { kind: "dynamic", density: 1, vx: 3, vy: -2, spin: 2 },
      shape: { kind: "partition", division, metresPerUnit: 1 },
      // Isolate the calibration impulse from the adjacent weights.
      sensor: true,
    },
  ]);
  const stock = plateStock(read(), id, division);
  const [left, middle, right] = division.parts.map((p) => stock.member(p.id));
  const resolve = (m: typeof left) => stock.resolve(read(), m!)!;
  const pose = (m: typeof left) => read().get(resolve(m).body)!;
  function remove(weight: typeof left) {
    const { split } = stock.release(read(), [weight!]);
    if (split.division.seams.length !== 1)
      throw Error("reopened a previous wall");
    result(w.edit((d) => d.submit(port, "weigh", separating(split), copy)));
    result(w.time.advance(1));
  }
  remove(left);
  const freed = resolve(left).body;
  if (
    resolve(middle).body !== resolve(right).body ||
    resolve(middle).kind !== "support"
  )
    throw Error("waiting weights acquired separate motion");
  const parent = pose(right);
  expect(parent.x, 3.53);
  expect(parent.vy, -1);
  expect(parent.mass!.mass, 5);
  expect(parent.mass!.inertia, 65 / 6);
  expect(pose(left).vy, -7);
  expect(pose(left).mass!.inertia, 1 / 6);
  balance([pose(left), parent], 1);
  if (second) {
    remove(middle);
    if (resolve(left).body !== freed) throw Error("released weight replaced");
    for (const [name, dx, mass, inertia] of [
      [middle, -1.5, 2, 5 / 6],
      [right, 1, 3, 5 / 2],
    ] as const) {
      const p = pose(name);
      expect(p.mass!.mass, mass);
      expect(p.mass!.inertia, inertia);
      expect(p.vx, 3 - 2 * dx * Math.sin(0.02));
      expect(p.vy, -1 + 2 * dx * Math.cos(0.02));
      expect(p.spin, 2);
    }
    balance([pose(left), pose(middle), pose(right)], 2);
  }
  const before = pose(right);
  const hit = impulse(
    resolve(right).body,
    { frame: "world", x: before.x, y: before.y + arm },
    -2,
  );
  result(w.edit((d) => d.submit(port, "calibrate", hit, copy)));
  result(w.time.advance(1));
  expect(pose(right).vx - before.vx, -2 / (second ? 3 : 5));
  expect(pose(right).spin - before.spin, (2 * arm) / (second ? 5 / 2 : 65 / 6));
  result(w.dispose());
}

for (const second of [false, true])
  for (const arm of [0, 0.25]) weigh(second, arm, arm === 0);
