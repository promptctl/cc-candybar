import { cut, materialFrame, plateMass } from "@promptctl/candymotion";
import { lamina } from "@promptctl/candymotion/rapier";
import { R, impulse, copy, expect, setup } from "./rapier-load.js";
import { plate, at } from "./plate.js";
import { result } from "./result.js";

const material = { metresPerUnit: 1, kilogramsPerSquareMetre: 1 };
const parent = materialFrame(plateMass(plate, material).centroid, 1);
for (const { region } of cut(plate, at(2, 0), at(2, 4))) {
  const { centroid } = plateMass(region, material);
  const sign = centroid.x > 2 ? 1 : -1;
  const expected = parent.motion(centroid, {
    x: 11,
    y: -7,
    vx: 2,
    vy: 0,
    angle: Math.PI / 2,
    spin: 6 / 7,
  });
  const { x, y, vx, vy, angle, spin } = expected;
  const { w, id, port, pose } = setup([
    {
      id: Symbol(),
      x,
      y,
      angle,
      motion: { kind: "dynamic", density: 1, vx, vy, spin },
      shape: { kind: "plate", region, metresPerUnit: 1 },
    },
  ]);
  const initial = pose();
  expect(initial.vx, 2 - sign);
  expect(initial.vy, 0);
  expect(initial.spin, 6 / 7);
  expect(initial.x, 11);
  expect(initial.y, -7 + (sign * 7) / 6);
  // An independent +6 N s pulse one metre above the new centre
  // measures both native mass and inertia through the velocity change.
  const point = { frame: "world" as const, x: initial.x, y: initial.y + 1 };
  result(w.edit((d) => d.submit(port, "pulse", impulse(id, point, 6), copy)));
  const step = w.time.advance(1);
  result(step);
  if (step.transfers.length !== 1) throw Error("missing pulse");
  expect(pose().vx, 3 - sign);
  expect(pose().spin, 6 / 7 - 36 / 71);
  result(w.dispose());
}

for (const sample of [
  (m: typeof material) => plateMass(plate, m),
  (m: typeof material) => lamina(R, plate, m),
]) {
  try {
    // @ts-expect-error A JS source can supply text in a numeric column.
    sample({ ...material, kilogramsPerSquareMetre: "1" });
    throw Error("coerced density");
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
}
