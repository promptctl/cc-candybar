import { fraction } from "./binary.js";
import { nearest } from "./rim.js";
import type * as R from "@promptctl/rapier2d-compat";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { materialFrame, plateFrame } from "./placement.js";
import { finite, positive, inertial } from "./native.js";

import { Region, locate, plateMass } from "./region.js";
import type { CutEdge } from "./cut.js";
import {
  order,
  across,
  constructed,
  coordinates,
  pointAlong,
  turn,
} from "./planar.js";
import { meshContours, triangulate } from "./mesh.js";
import { partition } from "./triangles.js";

// [LAW:one-source-of-truth] Project within the measured native subshape,
// then interpolate its source vertices. A rounded world-space projection
// can choose the wrong side of a material corner.
export function surfacePoint(
  plate: { readonly region: Region<symbol>; readonly rim: SurfaceRim<symbol> },
  subshape: number,
  point: R.Vector,
  feature: number,
) {
  const surface = plate.rim[subshape];
  if (!surface?.vertices.length) throw Error("missing plate subshape");
  const { kind, vertices: rim } = surface;
  // Parry packs a vertex as 01 and a face as 11. Its cuboid IDs use
  // sign bits, and its polygon support features use alternating IDs.
  const code = feature & 0x3fffffff;
  const type = feature >>> 30;
  const vertex =
    type !== 1
      ? -1
      : kind === "cuboid"
        ? ([2, 3, 1, 0][code] ?? -1)
        : kind === "polygon"
          ? code / 2
          : code;
  const cuboidFace = (id: number) => {
    if (id < 4) return [1, 2, 3, 0][id] ?? -1;
    // The support face packs its two sign-bit vertex IDs into the payload.
    const ends = ((id >> 2) & 3) * 4 + (id & 3);
    return ({ 4: 2, 8: 1, 13: 3, 14: 0 } as Record<number, number>)[ends] ?? -1;
  };
  const face =
    type !== 3
      ? -1
      : kind === "cuboid"
        ? cuboidFace(code)
        : kind === "polygon"
          ? (code - 1) / 2
          : code;
  let at: Point<symbol> | undefined = rim[vertex]?.at;
  if (!at && vertex < 0)
    at = rim.find(({ native: p }) => p.x === point.x && p.y === point.y)?.at;
  if (!at) {
    let best: { distance: number; index: number; along: number } | undefined;
    for (let i = 0; i < rim.length; i++) {
      if (
        Number.isInteger(face) &&
        face >= 0 &&
        face < rim.length &&
        i !== face
      )
        continue;
      const a = rim[i]!.native,
        b = rim[(i + 1) % rim.length]!.native;
      const dx = b.x - a.x,
        dy = b.y - a.y;
      const along = Math.max(
        0,
        Math.min(
          1,
          ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy),
        ),
      );
      const distance =
        (point.x - (a.x + along * dx)) ** 2 +
        (point.y - (a.y + along * dy)) ** 2;
      if (!best || distance < best.distance)
        best = { distance, index: i, along };
    }
    if (!best) throw Error("missing plate face");
    at = pointAlong(
      rim[best.index]!.at,
      rim[(best.index + 1) % rim.length]!.at,
      fraction(best.along),
    );
  }
  return locate(plate.region, at) === "boundary"
    ? at
    : nearest(plate.region, at).points[0];
}

type Shapes = Pick<
  typeof R,
  "Compound" | "CompoundFlags" | "Triangle" | "Cuboid"
>;

// [LAW:one-source-of-truth] A native vertex retains the material point that
// produced it. The solver's rounded coordinates alone cannot recover a corner.
export type SurfaceRim<S extends symbol> = ReadonlyArray<{
  readonly kind: "cuboid" | "triangle" | "polygon";
  readonly vertices: ReadonlyArray<{
    readonly native: R.Vector;
    readonly at: Point<S>;
  }>;
}>;

function vertex<S extends symbol>(at: Point<S>, p: R.Vector) {
  return { at, native: { x: finite(p.x), y: finite(p.y) } };
}

function corner<S extends symbol>(a: Point<S>, b: Point<S>) {
  const [x, , xz] = coordinates(a),
    [, y, yz] = coordinates(b);
  return constructed(a.frame, x * yz, y * xz, xz * yz);
}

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
  const source = Array.from(rectangles);
  const cells = source.map(([a, b]) => [metres(a), metres(b)] as const);
  const x = cuboidAxis("x", cells),
    y = cuboidAxis("y", cells);
  if (!x || !y) return undefined;
  return x.map((width, i) => {
    const height = y[i]!;
    const [a, b] = source[i]!;
    const w = width.half,
      h = height.half;
    positive(4 * width.half * height.half);
    return {
      shape: new rapier.Cuboid(width.half, height.half),
      position: { x: width.centre, y: height.centre },
      rim: {
        kind: "cuboid" as const,
        vertices: [
          vertex(a, { x: -w, y: -h }),
          vertex(corner(b, a), { x: w, y: -h }),
          vertex(b, { x: w, y: h }),
          vertex(corner(a, b), { x: -w, y: h }),
        ],
      },
    };
  });
}

// Check the signed double area in the solver's own arithmetic.
function nativeTurn(p: R.Vector, q: R.Vector, r: R.Vector) {
  const cross = (x: number, y: number) => finite(finite(x) * finite(y));
  return finite(cross(q.x - p.x, r.y - p.y) - cross(q.y - p.y, r.x - p.x));
}
function checkTurn(p: R.Vector, q: R.Vector, r: R.Vector) {
  positive(nativeTurn(p, q, r));
}

export interface Scale<S extends symbol> {
  readonly metresPerUnit: number;
  readonly origin?: Point<S>;
}

interface Resolution {
  readonly maxEdge?: number | undefined;
}

export function collision<S extends symbol>(
  rapier: Shapes,
  region: Region<S>,
  conversion: Scale<NoInfer<S>> & Resolution,
) {
  const { shape, placement } = profile(rapier, region, conversion);
  return { shape, ...placement };
}

export function fixedProfile<S extends symbol>(
  rapier: Shapes,
  region: Region<S>,
  metresPerUnit: number,
) {
  const { shape, rim } = profile(rapier, region, { metresPerUnit });
  return { shape, rim };
}

type CutProfile<S extends symbol> = (
  placement: ReturnType<typeof materialFrame<S>>,
) => { shape: R.Compound; angle: number; rim: SurfaceRim<S> };
function profile<S extends symbol>(
  rapier: Shapes,
  region: Region<S>,
  conversion: Scale<NoInfer<S>> & Resolution,
  cut?: CutProfile<S>,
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
  const { rectangles, triangles } = partition(region);
  const { maxEdge } = conversion;
  const boxes =
    maxEdge === undefined && rectangles
      ? cuboids(rapier, rectangles, placement.metres)
      : undefined;
  if (!boxes && cut) return { placement, ...cut(placement) };
  // [LAW:parse-dont-validate] A new pair of rim vertices can close
  // an opening in native precision even when every triangle keeps its turn.
  const faces = boxes ? [] : triangulate(region, triangles, maxEdge);
  const boundary = boxes ? region.contours : meshContours(region, faces);
  new Region(
    local,
    boundary.map((loop) => loop.map(native)),
  );
  const parts =
    boxes ??
    faces.map(({ corners: [a, b, c] }) => {
      const p = native(a),
        q = native(b),
        r = native(c);
      checkTurn(p, q, r);
      return {
        shape: new rapier.Triangle(p, q, r),
        position: { x: 0, y: 0 },
        rim: {
          kind: "triangle" as const,
          vertices: [vertex(a, p), vertex(b, q), vertex(c, r)],
        },
      };
    });
  const shape = new rapier.Compound(
    parts.map((p) => p.shape),
    parts.map((p) => p.position),
    parts.map(() => 0),
    rapier.CompoundFlags.FIX_INTERNAL_EDGES,
  );
  return { shape, placement, angle: 0, rim: parts.map((p) => p.rim) };
}

export interface Material<S extends symbol> extends Scale<S> {
  readonly kilogramsPerSquareMetre: number;
}

export function lamina<S extends symbol>(
  rapier: Shapes & Pick<typeof R, "ColliderDesc">,
  region: Region<S>,
  material: Material<NoInfer<S>> & Resolution,
) {
  const { rim, ...result } = massive(rapier, region, material);
  return result;
}

function massive<S extends symbol>(
  rapier: Shapes & Pick<typeof R, "ColliderDesc">,
  region: Region<S>,
  material: Material<NoInfer<S>> & Resolution,
  cut?: CutProfile<S>,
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
  const { placement, shape, angle, rim } = profile(
    rapier,
    region,
    { metresPerUnit: scale, origin, maxEdge: material.maxEdge },
    cut,
  );
  const centre = placement.metres(sourceCentre);
  const collider = new rapier.ColliderDesc(shape).setMassProperties(
    inertial(mass),
    { x: finite(centre.x), y: finite(centre.y) },
    inertial(inertia),
  );
  if (angle) collider.setRotation(angle);
  return { shape, ...placement, collider, rim };
}

type Dynamic = Shapes & Pick<typeof R, "ColliderDesc" | "ConvexPolygon">;

export function plateCollider<S extends symbol>(
  rapier: Dynamic,
  region: Region<S>,
  material: Omit<Material<S>, "origin">,
  seams: ReadonlyArray<CutEdge<S>> = [],
) {
  const seam = seams[0];
  const { collider, rim } = massive(
    rapier,
    region,
    material,
    seam && ((placement) => cutShape(rapier, region, placement, seams)),
  );
  return { collider, rim };
}

function polygon(
  rapier: Dynamic,
  points: readonly R.Vector[],
  corners?: readonly boolean[],
) {
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!,
      q = points[(i + 1) % points.length]!,
      r = points[(i + 2) % points.length]!;
    if (finite(p.x) === finite(q.x) && finite(p.y) === finite(q.y))
      return undefined;
    // [LAW:parse-dont-validate] A shared collinear vertex is intentional.
    // A positive corner lost in native arithmetic makes the shape unusable.
    if ((corners?.[i] ?? true) && nativeTurn(p, q, r) <= 0) return undefined;
  }
  if (points.length === 3)
    return {
      shape: new rapier.Triangle(points[0]!, points[1]!, points[2]!),
      kind: "triangle" as const,
      order: [0, 1, 2],
    };
  const shape = new rapier.ConvexPolygon(
    Float32Array.from(points.flatMap((p) => [p.x, p.y])),
    true,
  );
  const raw = shape.intoRaw();
  if (!raw) return undefined;
  try {
    // Parry may remove collinear or shallow vertices while constructing the
    // polygon. Feature IDs index this actual polygon in its native order.
    const native = raw.vertices();
    if (!native || native.length < 6 || native.length % 2) return undefined;
    const order: number[] = [];
    for (let i = 0; i < native.length; i += 2) {
      const index = points.findIndex(
        (p) => finite(p.x) === native[i] && finite(p.y) === native[i + 1],
      );
      if (index < 0 || order.includes(index))
        throw RangeError("native polygon has no material vertex");
      order.push(index);
    }
    return { shape, kind: "polygon" as const, order };
  } finally {
    raw.free();
  }
}

function compound<S extends symbol>(
  rapier: Dynamic,
  shapes: Array<R.Triangle | R.ConvexPolygon>,
  rim: SurfaceRim<S>,
  angle = 0,
) {
  return {
    shape: new rapier.Compound(
      shapes,
      shapes.map(() => ({ x: 0, y: 0 })),
      shapes.map(() => 0),
      rapier.CompoundFlags.FIX_INTERNAL_EDGES,
    ),
    angle,
    rim,
  };
}

// With cuboids the coincident face is already intact. On any other cut,
// even a vertical cut through a diamond, triangle diagonals can report
// penetration through a whole strip. Sweep perpendicular to that seam.
// Only the collider uses the rotated coordinates.
function cutShape<S extends symbol>(
  rapier: Dynamic,
  region: Region<S>,
  placement: ReturnType<typeof materialFrame<S>>,
  seams: ReadonlyArray<CutEdge<S>>,
) {
  const { metres } = placement;
  // A convex piece has one boundary, however many fresh walls it carries.
  // Keep that boundary intact so no seam is privileged by the native shape.
  const [outline] = region.contours;
  if (seams.length > 1 && region.contours.length === 1 && outline) {
    const corners = outline.map((p, i) => ({
      point: p,
      turn: turn(
        outline[(i + outline.length - 1) % outline.length]!,
        p,
        outline[(i + 1) % outline.length]!,
      ),
    }));
    if (corners.every((corner) => corner.turn >= 0)) {
      const vertices = corners
        .filter((corner) => corner.turn > 0)
        .map(({ point }) => point);
      const native = vertices.map(metres);
      const polygonShape = polygon(rapier, native);
      if (polygonShape)
        return compound(
          rapier,
          [polygonShape.shape],
          [
            {
              kind: polygonShape.kind,
              vertices: polygonShape.order.map((i) =>
                vertex(vertices[i]!, native[i]!),
              ),
            },
          ],
        );
    }
  }
  const seam = seams[0]!;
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
  const bodyFrame = metres(region.contours[0]![0]!).frame;
  function part(cell: ReadonlyArray<Point<typeof sweep.frame>>) {
    const corners = cell.map(
      (p, i) =>
        turn(p, cell[(i + 1) % cell.length]!, cell[(i + 2) % cell.length]!) > 0,
    );
    const native = cell.map(local);
    const polygonShape = polygon(rapier, native, corners);
    if (!polygonShape) return undefined;
    const vertices = polygonShape.order.map((i) => {
      const at = placement.material(sweep.unproject(bodyFrame, cell[i]!));
      return vertex(at, native[i]!);
    });
    const rim = {
      kind: polygonShape.kind,
      vertices,
    };
    return { shape: polygonShape.shape, rim };
  }
  const parts = [];
  for (const { outline, triangles } of partition(sheet).convex) {
    const strip = part(outline);
    if (strip) parts.push(strip);
    else {
      // Parry can discard the shallow corners of a narrow strip. Only
      // subdivide that strip, keeping its original corners and rim.
      for (const triangle of triangles) {
        const face = part(triangle);
        if (!face) throw RangeError("unsupported convex plate");
        parts.push(face);
      }
    }
  }
  return compound(
    rapier,
    parts.map((p) => p.shape),
    parts.map((p) => p.rim),
    sweep.angle,
  );
}
