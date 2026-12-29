import type * as R from "@promptctl/rapier2d-compat";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { materialFrame, plateFrame } from "./placement.js";
import { finite, positive, inertial } from "./native.js";

import { Region, plateMass } from "./region.js";
import type { CutEdge } from "./cut.js";
import { order, across } from "./planar.js";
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

// Check the signed double area in the solver's own arithmetic.
function checkTurn(p: R.Vector, q: R.Vector, r: R.Vector) {
  const cross = (x: number, y: number) => finite(finite(x) * finite(y));
  positive(cross(q.x - p.x, r.y - p.y) - cross(q.y - p.y, r.x - p.x));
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
      checkTurn(p, q, r);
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

type Dynamic = Shapes & Pick<typeof R, "ColliderDesc" | "ConvexPolygon">;

// A freshly cut pair needs a common separating axis. On an oblique edge,
// diagonal triangle contacts can report penetration through a whole strip.
// Sweep perpendicular to the seam and give each native convex cell its
// full contact face. Only the collider uses the rotated coordinates.
export function plateCollider<S extends symbol>(
  rapier: Dynamic,
  region: Region<S>,
  material: Omit<Material<S>, "origin">,
  seam?: CutEdge<S>,
) {
  if (
    !seam ||
    !order("x", seam.start, seam.end) ||
    !order("y", seam.start, seam.end)
  )
    return lamina(rapier, region, material).collider;
  const { mass, centroid, inertia } = plateMass(region, material);
  const { metres } = materialFrame(centroid, material.metresPerUnit);
  const sweep = across(seam.start, seam.end);
  const sheet = new Region(
    sweep.frame,
    region.contours.map((loop) => loop.map((p) => sweep.project(metres(p)))),
  );
  const slot = Symbol("collider");
  function local({ x, y }: Point<symbol>): Point<typeof slot> {
    return {
      frame: slot,
      x: finite(-y / sweep.length),
      y: finite(x / sweep.length),
    };
  }
  new Region(
    slot,
    sheet.contours.map((loop) => loop.map(local)),
  );
  const shapes = Array.from(partition(sheet).convex, (cell) => {
    const points = cell.map(local);
    for (let i = 0; i < points.length; i++) {
      const a = points[i]!,
        b = points[(i + 1) % points.length]!,
        c = points[(i + 2) % points.length]!;
      checkTurn(a, b, c);
    }
    if (points.length === 3)
      return new rapier.Triangle(points[0]!, points[1]!, points[2]!);
    const cellShape = new rapier.ConvexPolygon(
      Float32Array.from(points.flatMap((p) => [p.x, p.y])),
      true,
    );
    // The JS constructor defers validation until native conversion. Very
    // flat cells can have positive area yet no supported native polygon.
    const raw = cellShape.intoRaw();
    if (!raw) throw RangeError("unsupported convex strip");
    raw.free();
    return cellShape;
  });
  const shape = new rapier.Compound(
    shapes,
    shapes.map(() => ({ x: 0, y: 0 })),
    shapes.map(() => 0),
    rapier.CompoundFlags.FIX_INTERNAL_EDGES,
  );
  return new rapier.ColliderDesc(shape)
    .setRotation(sweep.angle)
    .setMassProperties(inertial(mass), { x: 0, y: 0 }, inertial(inertia));
}
