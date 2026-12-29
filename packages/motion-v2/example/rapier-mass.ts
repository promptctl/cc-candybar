import { cut, Region, type Point } from "@promptctl/candymotion";
import { loadRapier, lamina, collision } from "@promptctl/candymotion/rapier";
import { at, sheet, plate } from "./plate.js";

const R = await loadRapier();
// Absolute bounds in m, kg and kg m² for the installed f32 body.
function close(actual: number, expected: number, tolerance = 1e-5) {
  if (!(Math.abs(actual - expected) <= tolerance))
    throw Error(actual + " vs " + expected);
}
function verify(
  region: Region<typeof sheet>,
  mass: number,
  inertia: number,
  centre: Point<typeof sheet>,
  scale = 1,
  density = 1,
) {
  for (const origin of [centre, at(0, 0), at(-4, 6)])
    for (const reverse of [true, false]) {
      const world = new R.World({ x: 0, y: 0 });
      try {
        world.timestep = 0.01;
        const { shape, collider } = lamina(R, region, {
          origin,
          metresPerUnit: scale,
          kilogramsPerSquareMetre: density,
        });
        if (reverse) {
          shape.shapes.reverse();
          shape.positions.reverse();
          shape.rotations.reverse();
        }
        const body = world.createRigidBody(
          R.RigidBodyDesc.dynamic()
            .setRotation(Math.PI / 2)
            .setTranslation(7 - origin.y * scale, -2 + origin.x * scale),
        );
        const installed = world.createCollider(collider, body);
        // Explicit mass properties alone would hide a component placed
        // at its neighbour's offset. Probe every rotated boundary corner.
        const probe = new R.Ball(0.01);
        for (const loop of region.contours)
          for (const { x, y } of loop)
            if (
              !installed.intersectsShape(
                probe,
                { x: 7 - y * scale, y: -2 + x * scale },
                0,
              )
            )
              throw Error("misplaced material");
        close(body.mass(), mass);
        close(body.principalInertia(), inertia, 2e-5);
        close(body.worldCom().x, 7 - centre.y * scale);
        close(body.worldCom().y, -2 + centre.x * scale);
      } finally {
        world.free();
      }
    }
}

verify(plate, 12, 40, at(2, 2));
verify(plate, 24, 80, at(2, 2), 1, 2);
for (const { region } of cut(plate, at(2, 0), at(2, 1))) {
  const right = region.contours[0]![0]!.x === 2;
  verify(region, 6, 71 / 6, at(right ? 19 / 6 : 5 / 6, 2));
  verify(region, 12, 71 / 3, at(right ? 19 / 6 : 5 / 6, 2), 1, 2);
}
verify(
  new Region(sheet, [[at(0, 0), at(2, 0), at(2, 1), at(0, 1)]]),
  2,
  5 / 6,
  at(1, 0.5),
);
verify(
  new Region(sheet, [[at(0, 0), at(1, 0), at(0, 1)]]),
  0.5,
  1 / 18,
  at(1 / 3, 1 / 3),
);
// A 4 by 1 foot and a 1 by 2 upright. Centres (2,.5) and (.5,2).
const bracket = new Region(sheet, [
  [at(0, 0), at(4, 0), at(4, 1), at(1, 1), at(1, 3), at(0, 3)],
]);
verify(bracket, 6, 12.5, at(1.5, 1));
verify(bracket, 24, 200, at(1.5, 1), 2);

// The same physical triangle in two different coordinate units.
for (const unit of [2 ** 600, 2 ** -600]) {
  const region = new Region(sheet, [[at(0, 0), at(unit, 0), at(0, unit)]]);
  const world = new R.World({ x: 0, y: 0 });
  try {
    world.timestep = 0.01;
    const unweighted = collision(R, region, { metresPerUnit: 1 / unit });
    if (unweighted.metres(at(0, 0)).x !== -1 / 3)
      throw Error("rounded area dependency");
    const { collider } = lamina(R, region, {
      metresPerUnit: 1 / unit,
      kilogramsPerSquareMetre: 1,
    });
    const body = world.createRigidBody(R.RigidBodyDesc.dynamic());
    world.createCollider(collider, body);
    close(body.mass(), 0.5);
    close(body.principalInertia(), 1 / 18, 2e-5);
  } finally {
    world.free();
  }
}

for (const [metresPerUnit, kilogramsPerSquareMetre] of [
  [1e-10, 1],
  [1, 1e-41],
] as const) {
  try {
    lamina(R, bracket, { metresPerUnit, kilogramsPerSquareMetre });
  } catch (error) {
    if (error instanceof RangeError) continue;
    throw error;
  }
  throw Error("infinite inverse");
}
