import { Region, cut, measure, boundaryNormal } from "@promptctl/candymotion";
import { loadRapier, collision } from "@promptctl/candymotion/rapier";
import { at, plate, sheet } from "./plate.js";

const R = await loadRapier();
const zero = { x: 0, y: 0 };
const ball = new R.Ball(0.05);
const ring = collision(R, plate, { metresPerUnit: 1 });
const half = cut(plate, at(2, 0), at(2, 1)).find(
  ({ region }) => measure(region).centroid.x > 2,
)!;
const right = collision(R, half.region, { origin: at(0, 0), metresPerUnit: 1 });
function hit(profile: typeof ring, x: number, y: number) {
  return profile.shape.intersectsShape(zero, 0, ball, { x, y }, 0);
}
if (
  hit(ring, 0, 0) ||
  !hit(ring, 1.5, 0) ||
  hit(right, 2.5, 2) ||
  !hit(right, 1.98, 0.5) ||
  hit(right, 1.9, 0.5)
)
  throw Error("opening or cut wall");
const bracket = new Region(sheet, [
  [at(0, 0), at(4, 0), at(4, 1), at(1, 1), at(1, 3), at(0, 3)],
]);
for (const scale of [1, 2]) {
  const shape = collision(R, bracket, {
    origin: at(0, 0),
    metresPerUnit: scale,
  });
  for (const [x, y, want] of [
    [2, 2, false],
    [1.4, 1.5, false],
    [0.5, 2, true],
    [3, 0.5, true],
    [0.75, 1, true],
  ] as const) {
    const position = { x: 7 - y * scale, y: -2 + x * scale };
    const contact = shape.shape.intersectsShape(
      { x: 7, y: -2 },
      Math.PI / 2,
      ball,
      position,
      0,
    );
    if (contact !== want) throw Error("rotated notch");
    const sample = shape.material(shape.local(position.y + 2, 7 - position.x));
    if (Math.abs(sample.x - x) > 1e-12 || Math.abs(sample.y - y) > 1e-12)
      throw Error("material conversion");
  }
}
// [LAW:behavior-not-structure] A rolling probe would hide an artificial
// ledge. A frictionless slider must keep 1 m/s across the shared wall.
const runway = new Region(sheet, [
  [at(-3, -1), at(0, -1), at(3, -1), at(3, 0), at(0, 0), at(-3, 0)],
]);
const floor = collision(R, runway, { metresPerUnit: 1, origin: at(0, 0) });
const w = new R.World({ x: 0, y: -10 });
try {
  w.timestep = 0.01;
  const support = w.createRigidBody(R.RigidBodyDesc.fixed());
  w.createCollider(new R.ColliderDesc(floor.shape).setFriction(0), support);
  const slider = w.createRigidBody(
    R.RigidBodyDesc.dynamic().setTranslation(-0.507, 0.1).setLinvel(1, 0),
  );
  w.createCollider(R.ColliderDesc.ball(0.1).setFriction(0), slider);
  for (let i = 0; i < 100; i++) w.step();
  if (
    Math.abs(slider.linvel().x - 1) > 1e-5 ||
    Math.abs(slider.translation().x - 0.493) > 1e-5
  )
    throw Error("caught interior ledge");
} finally {
  w.free();
}
function refuses(run: () => unknown) {
  try {
    run();
  } catch (e) {
    if (e instanceof RangeError) return;
    throw e;
  }
  throw Error("unrepresentable coverage");
}
for (const metresPerUnit of [0, -1, 1e-60, 1e-24, 1e24, 1e60, NaN])
  refuses(() => collision(R, plate, { metresPerUnit }));
refuses(() =>
  collision(R, plate, { metresPerUnit: 1, origin: at(2 ** 30, 0) }),
);
const replacement = Symbol("material");
// @ts-expect-error foreign point in the old representation
refuses(() => ring.metres({ frame: replacement, x: 0, y: 0 }));

// Only the length of each tooth changes. Other teeth retain the same outline.
function comb(n: number, stagger: boolean) {
  const outline = [at(0, 0)];
  for (let i = 0; i < n; i++) {
    const x = 4 + (stagger ? i / n : 0);
    if (i) outline.push(at(1, 2 * i));
    outline.push(at(x, 2 * i), at(x, 2 * i + 1));
    if (i + 1 < n) outline.push(at(1, 2 * i + 1));
  }
  outline.push(at(0, 2 * n - 1));
  return collision(R, new Region(sheet, [outline]), {
    origin: at(0, 0),
    metresPerUnit: 1,
  });
}
for (const n of [8, 16, 32, 64]) {
  const flat = comb(n, false),
    extended = comb(n, true);
  if (extended.shape.shapes.length !== flat.shape.shapes.length)
    throw Error(
      "distant subdivisions " +
        extended.shape.shapes.length +
        " vs " +
        flat.shape.shapes.length,
    );
  if (
    !hit(extended, 4.25, 2 * n - 1.5) ||
    hit(flat, 4.25, 2 * n - 1.5) ||
    hit(extended, 2, 2 * n - 2.5)
  )
    throw Error("lost tooth");
}

// The raw compound can see the diagonal at (.5,2). It is not an ink edge.
for (const [x, kind] of [
  [0.5, "missing"],
  [1, "unique"],
] as const) {
  if (boundaryNormal(plate, ring.material(ring.local(x - 2, 0))).kind !== kind)
    throw Error("material wall");
}

// Both vertices fit exactly, but the default origin needs a fraction.
const t = 2 ** 53;
const triangle = new Region(sheet, [[at(t, t), at(t + 2, t), at(t, t + 2)]]);
const corner = collision(R, triangle, { metresPerUnit: 1 }).metres(at(t, t));
if (corner.x !== -2 / 3 || corner.y !== -2 / 3)
  throw Error("rounded body origin");
