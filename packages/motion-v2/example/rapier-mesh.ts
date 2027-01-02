import { CopiedRegion } from "./copied-region.js";
import { Region } from "@promptctl/candymotion";
import { collision, lamina, loadRapier } from "@promptctl/candymotion/rapier";
import { stock, stencil } from "./mesh.js";
import { at, sheet } from "./plate.js";

const R = await loadRapier();
const zero = at(0, 0);
let count = Infinity;
for (const options of [{ maxEdge: 0.5 }, { maxEdge: 2 }, {}]) {
  const frame = { metresPerUnit: 1, origin: zero, ...options };
  const { shape } = collision(R, stock, frame);
  const hit = (x: number, y: number) =>
    shape.intersectsShape(zero, 0, new R.Ball(0.01), { x, y }, 0);
  if (
    shape.shapes.length >= count ||
    hit(2, 1) ||
    !hit(2, 1 / 16) ||
    !hit(5 + 1 / 32, 1 + 1 / 32)
  )
    throw Error("proxy coarsening");
  count = shape.shapes.length;
  for (const speed of [-1, 1]) {
    const w = new R.World(zero);
    try {
      w.timestep = 0.01;
      const plate = w.createRigidBody(R.RigidBodyDesc.dynamic());
      class Sheet {
        readonly origin = zero;
        readonly metresPerUnit = 1;
        readonly kilogramsPerSquareMetre = 1;
        get maxEdge() {
          return options.maxEdge;
        }
      }
      const part = lamina(R, stock, new Sheet());
      if (part.shape.shapes.length !== count)
        throw Error("lamina ignored the spacing");
      w.createCollider(part.collider, plate);
      const ball = w.createRigidBody(
        R.RigidBodyDesc.dynamic().setTranslation(2, -0.17).setLinvel(0, speed),
      );
      w.createCollider(R.ColliderDesc.ball(0.15), ball);
      for (let i = 0; i < 8; i++) w.step();
      const v = plate.linvel();
      if (
        speed > 0
          ? !(v.y > 0)
          : v.x || v.y || plate.angvel() || ball.linvel().y !== speed
      )
        throw Error("contact or free motion");
    } finally {
      w.free();
    }
  }
}

const crowded = stencil(2, 64);
for (const options of [{ maxEdge: 1 }, {}]) {
  const { shape } = collision(R, crowded, {
    origin: zero,
    metresPerUnit: 1,
    ...options,
  });
  const ball = new R.Ball(0.01);
  if (shape.intersectsShape(zero, 0, ball, at(2, 1), 0))
    throw Error("filled opening");
  for (let i = 0; i < 64; i++)
    if (
      !shape.intersectsShape(zero, 0, ball, at(5 + i + 1 / 32, 1 + 1 / 32), 0)
    )
      throw Error("dropped native fleck");
}

// The four original corners of the opening survive at this body origin.
// Refinement inserts two midpoints which both round to y = 2²³ + 2.
const plateWithSlot = new Region(sheet, [
  [at(-0.5, -1), at(4.5, -1), at(4.5, 5), at(-0.5, 5)],
  [at(0, 1), at(4, 2), at(4, 3), at(0, 2)],
]);
for (const slotted of [
  plateWithSlot,
  new CopiedRegion(sheet, plateWithSlot.contours),
])
  for (const make of [collision, lamina]) {
    const origin = at(0, -(2 ** 23));
    const material = { origin, metresPerUnit: 1, kilogramsPerSquareMetre: 1 };
    for (const options of [
      material,
      { ...material, origin: zero, maxEdge: 4.05 },
    ]) {
      const profile = make(R, slotted, options);
      if (
        profile.shape.intersectsShape(
          zero,
          0,
          new R.Ball(0.1),
          profile.metres(at(2, 2)),
          0,
        )
      )
        throw Error("lost slot");
    }
    const pinched = { ...material, maxEdge: 4.05 };
    try {
      make(R, slotted, pinched);
      throw Error("accepted a collapsed slot");
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
    }
  }
