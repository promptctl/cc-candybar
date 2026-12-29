import type * as R from "@promptctl/rapier2d-compat";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { materialFrame, plateFrame } from "./placement.js";
import { finite, positive, inertial } from "./native.js";

import { Region, plateMass } from "./region.js";
import { order } from "./planar.js";
import { partition } from "./triangles.js";

type Shapes = Pick<
  typeof R,
  "Compound" | "CompoundFlags" | "Triangle" | "Cuboid"
>;

// [LAW:parse-dont-validate] Rapier stores a centre and a half-extent.
// Their rounded sum or difference can close a hole even when the two
// original wall coordinates both fit. Keep the more precise wall as
// the reference when positioning each cuboid.
function cuboidAxis(
  axis: "x" | "y",
  rectangles: ReadonlyArray<readonly [Point<unknown>, Point<unknown>]>,
) {
  const walls: Array<{ at: Point<unknown>; native: number }> = [];
  const spans = rectangles.map(([low, high]) => {
    const a = low[axis],
      b = high[axis];
    const half = positive((b - a) / 2);
    const centre = finite(
      Math.abs(a) < Math.abs(b) ? finite(a) + half : finite(b) - half,
    );
    walls.push(
      { at: low, native: centre - half },
      { at: high, native: centre + half },
    );
    return { centre, half };
  });
  walls.sort((a, b) => order(axis, a.at, b.at));
  const fits = walls.every(({ at, native }, i) => {
    // No native coordinate may lie between the intended and actual
    // wall. A shared edge must agree on both pieces, even before rounding.
    const wanted = finite(at[axis]),
      actual = finite(native);
    const middle = finite((wanted + actual) / 2);
    if (middle !== wanted && middle !== actual) return false;
    const prior = walls[i - 1];
    if (!prior) return true;
    return order(axis, prior.at, at)
      ? finite(prior.native) < actual
      : prior.native === native;
  });
  if (fits) return spans;

  // On a shared grid each wall has one coordinate across all cells.
  // Leave one bit of the f32 significand for halving sums and differences,
  // including at the smallest subnormal spacing. Never merge two walls.
  const extent = Math.max(
    Math.abs(walls[0]!.at[axis]),
    Math.abs(walls.at(-1)!.at[axis]),
  );
  const spacing = 2 ** Math.max(-148, Math.floor(Math.log2(extent)) - 22);
  function snap(at: Point<unknown>) {
    const v = at[axis];
    return finite(Math.sign(v) * Math.round(Math.abs(v) / spacing) * spacing);
  }
  for (let i = 1; i < walls.length; i++) {
    const a = walls[i - 1]!.at,
      b = walls[i]!.at;
    if (order(axis, a, b) && snap(a) === snap(b)) return undefined;
  }
  return rectangles.map(([low, high]) => {
    const a = snap(low),
      b = snap(high);
    return { centre: finite((a + b) / 2), half: positive((b - a) / 2) };
  });
}

function cuboids<S extends symbol>(
  rapier: Pick<Shapes, "Cuboid">,
  rectangles: Iterable<readonly [Point<S>, Point<S>]>,
  metres: (at: Point<S>) => Point<unknown>,
) {
  const cells = Array.from(
    rectangles,
    ([a, b]) => [metres(a), metres(b)] as const,
  );
  const x = cuboidAxis("x", cells),
    y = cuboidAxis("y", cells);
  if (!x || !y) return undefined;
  return x.map((width, i) => {
    const height = y[i]!;
    positive(4 * width.half * height.half);
    return {
      shape: new rapier.Cuboid(width.half, height.half),
      position: { x: width.centre, y: height.centre },
    };
  });
}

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
  const { rectangles, triangles } = partition(region);
  const parts =
    (rectangles && cuboids(rapier, rectangles, placement.metres)) ??
    Array.from(triangles, ([a, b, c]) => {
      const p = native(a),
        q = native(b),
        r = native(c);
      // Check the signed double area in the solver's own arithmetic.
      const cross = (x: number, y: number) => finite(finite(x) * finite(y));
      positive(cross(q.x - p.x, r.y - p.y) - cross(q.y - p.y, r.x - p.x));
      return {
        shape: new rapier.Triangle(p, q, r),
        position: { x: 0, y: 0 },
      };
    });
  const shape = new rapier.Compound(
    parts.map((p) => p.shape),
    parts.map((p) => p.position),
    parts.map(() => 0),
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
