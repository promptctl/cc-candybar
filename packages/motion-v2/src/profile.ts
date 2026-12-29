import type * as R from "@promptctl/rapier2d-compat";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { materialFrame, plateFrame } from "./placement.js";
import { finite, positive, inertial } from "./native.js";

import { Region, plateMass } from "./region.js";
import { triangles } from "./triangles.js";

type Shapes = Pick<typeof R, "Compound" | "CompoundFlags" | "Triangle">;

export interface Scale<S extends symbol> {
  readonly metresPerUnit: number;
  readonly origin?: Point<S>;
}

export function collision<S extends symbol>(
  rapier: Shapes,
  region: Region<S>,
  conversion: Scale<NoInfer<S>>,
) {
  const frame = region.representation;
  const { metresPerUnit: scale, origin } = conversion;
  const placement =
    origin === undefined
      ? plateFrame(region, scale)
      : materialFrame(capturePoint(frame, origin), scale);
  const local = Symbol("body metres");
  function native(at: Point<S>) {
    const { x, y } = placement.metres(at);
    return { frame: local, x: finite(x), y: finite(y) } as const;
  }
  // [LAW:parse-dont-validate] Check the actual physical coordinates. Two
  // walls can be distinct on the sheet yet coincide in the native solver.
  new Region(
    local,
    region.contours.map((loop) => loop.map(native)),
  );
  const shapes: R.Triangle[] = [];
  for (const [a, b, c] of triangles(region)) {
    const p = native(a),
      q = native(b),
      r = native(c);
    // Check the signed double area in the solver's own arithmetic.
    const cross = (x: number, y: number) => finite(finite(x) * finite(y));
    positive(cross(q.x - p.x, r.y - p.y) - cross(q.y - p.y, r.x - p.x));
    shapes.push(new rapier.Triangle(p, q, r));
  }
  const shape = new rapier.Compound(
    shapes,
    shapes.map(() => ({ x: 0, y: 0 })),
    shapes.map(() => 0),
    rapier.CompoundFlags.FIX_INTERNAL_EDGES,
  );
  return { shape, ...placement };
}

export interface Material<S extends symbol> extends Scale<S> {
  readonly kilogramsPerSquareMetre: number;
}

export function lamina<S extends symbol>(
  rapier: Shapes & Pick<typeof R, "ColliderDesc">,
  region: Region<S>,
  material: Material<NoInfer<S>>,
) {
  const scale = material.metresPerUnit;
  const {
    mass,
    centroid: sourceCentre,
    inertia,
  } = plateMass(region, {
    metresPerUnit: scale,
    kilogramsPerSquareMetre: material.kilogramsPerSquareMetre,
  });
  const { origin = sourceCentre } = material;
  const profile = collision(rapier, region, { metresPerUnit: scale, origin });
  const centre = profile.metres(sourceCentre);
  const collider = new rapier.ColliderDesc(profile.shape).setMassProperties(
    inertial(mass),
    { x: finite(centre.x), y: finite(centre.y) },
    inertial(inertia),
  );
  return { ...profile, collider };
}
