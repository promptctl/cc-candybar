import type * as R from "@promptctl/rapier2d-compat";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { finite, positive, inertial } from "./native.js";
import { translate } from "./planar.js";
import { Region, centroid, polarMeasure } from "./region.js";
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
  const { metresPerUnit: scale, origin = centroid(region) } = conversion;
  if (!(scale > 0) || !Number.isFinite(scale))
    throw RangeError("expected positive metres per unit");
  const zero = capturePoint(frame, origin);
  function metres(at: Point<S>) {
    const { x, y } = translate(frame, capturePoint(frame, at), zero, -1);
    return { x: x * scale, y: y * scale };
  }
  function material({ x, y }: R.Vector): Point<S> {
    return translate(
      frame,
      capturePoint(frame, { x: x / scale, y: y / scale, frame }),
      zero,
      1,
    );
  }
  function world(
    at: Point<S>,
    pose: { readonly x: number; readonly y: number; readonly angle: number },
  ): Point<"world"> {
    const { x, y } = metres(at);
    const cos = Math.cos(pose.angle),
      sin = Math.sin(pose.angle);
    return {
      frame: "world",
      x: pose.x + x * cos - y * sin,
      y: pose.y + x * sin + y * cos,
    };
  }
  const local = Symbol("body metres");
  function native(at: Point<S>) {
    const { x, y } = metres(at);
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
  return { shape, metres, material, world };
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
  const { area, centroid: center, central } = polarMeasure(region, scale);
  const { origin = center, kilogramsPerSquareMetre: density } = material;
  const profile = collision(rapier, region, { metresPerUnit: scale, origin });
  const centre = profile.metres(center);
  const collider = new rapier.ColliderDesc(profile.shape).setMassProperties(
    inertial(density * area),
    { x: finite(centre.x), y: finite(centre.y) },
    inertial(density * central),
  );
  return { ...profile, collider };
}
