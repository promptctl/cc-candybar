import {
  compareRatios,
  components,
  fraction,
  ratio,
  type Ratio,
} from "./binary.js";
import { inUnit, type Point, type Quantity } from "./description.js";
import {
  captureFace,
  capturePoint,
  type Face,
  type Matches,
  type SurfacePoint,
} from "./geometry.js";
import { constructed, coordinates } from "./planar.js";
import { locate, type Region } from "./region.js";

/** Ordered world coordinates in metres. */
export type XYZ = readonly [x: number, y: number, z: number];

/** The two vectors carry one local unit each, including scale and shear. */
export interface SpatialPlane<R extends symbol> {
  readonly frame: R;
  readonly origin: XYZ;
  readonly u: XYZ;
  readonly v: XYZ;
}

export type PlacedFace<R extends symbol> = {
  [K in R]: {
    readonly face: Face<K>;
    readonly plane: SpatialPlane<K>;
    readonly region: Region<K>;
  };
}[R];

export interface PlaneHit<R extends symbol> {
  readonly local: Point<R>;
  readonly depth: Quantity<"m">;
}

export type FaceHit<R extends symbol> = SurfacePoint<R> & {
  readonly depth: Quantity<"m">;
};

export interface Sightline {
  readonly intersect: <R extends symbol>(
    plane: SpatialPlane<R>,
  ) => PlaneHit<R> | undefined;
  readonly frontmost: <R extends symbol>(
    faces: Iterable<PlacedFace<R>>,
  ) => Matches<FaceHit<R>>;
}

export interface Viewport {
  readonly width: Quantity<"px">;
  readonly height: Quantity<"px">;
  readonly focalLength: Quantity<"px">;
}

export interface Perspective<V extends symbol> {
  readonly project: (world: XYZ) => Point<V> | undefined;
  readonly ray: (pixel: Point<V>) => Sightline | undefined;
}

type Vector = readonly [bigint, bigint, bigint];
interface Scaled {
  readonly vector: Vector;
  readonly scale: bigint;
}

function spatial(position: XYZ): Scaled {
  const [x, y, z] = position;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z))
    throw RangeError("expected finite spatial coordinates");
  const [a, b, unit] = components(x, y);
  const [c, depthUnit] = fraction(z);
  // Both scales are powers of two.
  const scale = unit > depthUnit ? unit : depthUnit;
  return {
    vector: [a * (scale / unit), b * (scale / unit), c * (scale / depthUnit)],
    scale,
  };
}

function subtract(a: Scaled, b: Scaled): Scaled {
  const [x, y, z] = a.vector;
  const [u, v, w] = b.vector;
  return {
    vector: [
      x * b.scale - u * a.scale,
      y * b.scale - v * a.scale,
      z * b.scale - w * a.scale,
    ],
    scale: a.scale * b.scale,
  };
}

function cross([x, y, z]: Vector, [u, v, w]: Vector): Vector {
  return [y * w - z * v, z * u - x * w, x * v - y * u];
}

function dot([x, y, z]: Vector, [u, v, w]: Vector) {
  return x * u + y * v + z * w;
}

// [LAW:one-source-of-truth] The ruler and the face query solve the same
// three columns. Keep exact local coordinates for coverage and the exact
// depth ratio for ordering, even when two depths print alike.
function crossing<R extends symbol>(
  eye: Scaled,
  direction: Vector,
  plane: SpatialPlane<R>,
  expected?: NoInfer<R>,
) {
  const frame = plane.frame;
  if (
    typeof frame !== "symbol" ||
    (expected !== undefined && frame !== expected)
  )
    throw RangeError("expected the plane's local frame");
  const offset = subtract(eye, spatial(plane.origin));
  const u = spatial(plane.u);
  const v = spatial(plane.v);
  const normal = cross(u.vector, v.vector);
  if (!normal.some(Boolean)) throw RangeError("dependent plane axes");
  const determinant = dot(direction, normal);
  if (!determinant) return;
  const depth = -dot(offset.vector, normal) * direction[2];
  const denominator = offset.scale * determinant;
  if (!depth || depth > 0n !== denominator > 0n) return;
  const local = constructed(
    frame,
    dot(cross(offset.vector, v.vector), direction) * u.scale,
    dot(cross(u.vector, offset.vector), direction) * v.scale,
    denominator,
  );
  const distance: Ratio =
    denominator > 0n ? [depth, denominator] : [-depth, -denominator];
  return { local, distance };
}

function depth([n, d]: Ratio): Quantity<"m"> {
  const value = ratio(n, d);
  if (!Number.isFinite(value) || value <= 0)
    throw RangeError("unrepresentable viewing depth");
  return { unit: "m", value };
}

function sightline(eye: Scaled, direction: Vector): Sightline {
  return {
    intersect(plane) {
      const hit = crossing(eye, direction, plane);
      if (!hit) return;
      if (!Number.isFinite(hit.local.x) || !Number.isFinite(hit.local.y))
        throw RangeError("unrepresentable plane coordinates");
      return { local: hit.local, depth: depth(hit.distance) };
    },
    frontmost<R extends symbol>(
      faces: Iterable<PlacedFace<R>>,
    ): Matches<FaceHit<R>> {
      let nearest: Ratio | undefined;
      let winner: SurfacePoint<R> | undefined;
      const ties: Array<SurfacePoint<R>> = [];
      for (const entry of faces) {
        const face = captureFace<R>(entry.face);
        const region = entry.region;
        if (region.representation !== face.representation)
          throw RangeError("region belongs to another face representation");
        const hit = crossing(eye, direction, entry.plane, face.representation);
        if (!hit) continue;
        const order = nearest ? compareRatios(hit.distance, nearest) : -1;
        if (order > 0) continue;
        const coverage = locate(region, hit.local);
        if (coverage !== "material" && coverage !== "boundary") continue;
        const point: SurfacePoint<R> = { face, local: hit.local };
        if (order === 0) ties.push(point);
        else {
          nearest = hit.distance;
          winner = point;
          ties.length = 0;
        }
      }
      if (!winner || !nearest) return { kind: "missing" };
      const at = (point: SurfacePoint<R>): FaceHit<R> => ({
        ...point,
        depth: depth(nearest),
      });
      const [second, ...others] = ties;
      return second
        ? {
            kind: "shared",
            choices: [at(winner), at(second), ...others.map(at)],
          }
        : { kind: "unique", value: at(winner) };
    },
  };
}

/** Look along world +z. The pixel origin is the upper left corner. */
export function perspective<const V extends symbol>(
  view: V,
  eye: XYZ,
  viewport: Viewport,
): Perspective<V> {
  if (typeof view !== "symbol") throw RangeError("expected a view");
  const origin = spatial(eye);
  const width = inUnit("px", viewport.width);
  const height = inUnit("px", viewport.height);
  const focal = inUnit("px", viewport.focalLength);
  if (!(width > 0 && height > 0 && focal > 0))
    throw RangeError("expected positive viewport and focal length");
  const [w, h, scale] = components(width, height);
  const [f, unit] = fraction(focal);
  const inside = (x: bigint, y: bigint, d: bigint) =>
    x >= 0n && y >= 0n && x * scale < w * d && y * scale < h * d;
  return {
    project(world) {
      const [x, y, z] = subtract(spatial(world), origin).vector;
      if (z <= 0n) return;
      const u = w * z * unit + 2n * scale * f * x;
      const v = h * z * unit - 2n * scale * f * y;
      const d = 2n * scale * z * unit;
      return inside(u, v, d) ? constructed(view, u, v, d) : undefined;
    },
    ray(pixel) {
      const [x, y, d] = coordinates(capturePoint(view, pixel));
      if (!inside(x, y, d)) return;
      return sightline(origin, [
        (2n * scale * x - w * d) * unit,
        (h * d - 2n * scale * y) * unit,
        2n * scale * d * f,
      ]);
    },
  };
}
