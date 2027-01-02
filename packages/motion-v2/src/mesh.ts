import {
  compareRatios,
  fraction,
  squaredLength,
  type Ratio,
} from "./binary.js";
import type { Point } from "./description.js";
import {
  compare,
  coordinates,
  displacement,
  onWall,
  pointAlong,
  pointKey,
} from "./planar.js";
import { rimEdges, type Region, type RimEdge } from "./region.js";
import { partition } from "./triangles.js";

type Triple<T> = readonly [T, T, T];

export interface Triangle<S extends symbol> {
  readonly corners: Triple<Point<S>>;
  /** Source wall from each corner to the next, absent on interior edges. */
  readonly walls: Triple<RimEdge<S> | undefined>;
}

function square(a: Point<symbol>, b: Point<symbol>): Ratio {
  const [x, y, z] = displacement(coordinates(a), coordinates(b));
  return [squaredLength(x, y), z * z];
}

function longest([a, b, c]: Triangle<symbol>["corners"], maximum: Ratio) {
  const lengths = [square(a, b), square(b, c), square(c, a)] as const;
  let edge: 0 | 1 | 2 = 0;
  if (compareRatios(lengths[1], lengths[edge]) > 0) edge = 1;
  if (compareRatios(lengths[2], lengths[edge]) > 0) edge = 2;
  return compareRatios(lengths[edge], maximum) > 0 ? edge : undefined;
}

// [LAW:one-source-of-truth] An edge splits iff its own length exceeds
// the bound. Its neighbours reach the same midpoint in either direction,
// even when they first split a different edge.
function* refine<S extends symbol>(
  triangles: Iterable<Triangle<S>>,
  maxEdge: number,
): Generator<Triangle<S>> {
  if (!Number.isFinite(maxEdge) || maxEdge <= 0)
    throw RangeError("expected a positive finite edge length");
  const [n, d] = fraction(maxEdge);
  const limit: Ratio = [n * n, d * d];
  for (const source of triangles) {
    const stack = [source];
    while (stack.length) {
      const face = stack.pop()!;
      const { corners, walls } = face;
      const i = longest(corners, limit);
      if (i === undefined) {
        yield face;
        continue;
      }
      const j = (i + 1) % 3,
        k = (i + 2) % 3;
      const a = corners[i],
        b = corners[j]!,
        c = corners[k]!;
      const m = pointAlong(a, b, [1n, 2n]);
      stack.push(
        { corners: [a, m, c], walls: [walls[i], undefined, walls[k]] },
        { corners: [m, b, c], walls: [walls[i], walls[j], undefined] },
      );
    }
  }
}

function* surfaces<S extends symbol>(
  triangles: Iterable<Triangle<S>["corners"]>,
  edges: ReadonlyArray<RimEdge<S>>,
) {
  function wall(a: Point<S>, b: Point<S>) {
    return edges.find(
      ({ start, end }) => onWall(start, end, a) && onWall(start, end, b),
    );
  }
  for (const corners of triangles) {
    const [a, b, c] = corners;
    yield { corners, walls: [wall(a, b), wall(b, c), wall(c, a)] as const };
  }
}

export function triangulate<S extends symbol>(
  region: Region<S>,
  triangles: Iterable<Triangle<S>["corners"]>,
  maxEdge?: number,
) {
  const faces = surfaces(triangles, Array.from(rimEdges(region)));
  return Array.from(maxEdge === undefined ? faces : refine(faces, maxEdge));
}

// Each directed segment contributes its first vertex exactly once. Order
// along the original wall before projecting into a lower precision frame.
export function meshContours<S extends symbol>(
  region: Region<S>,
  faces: ReadonlyArray<Triangle<S>>,
) {
  const starts = new Map<string, Array<Point<S>>>();
  for (const { corners, walls } of faces)
    walls.forEach((wall, i) => {
      if (!wall) return;
      const key = pointKey(wall.start);
      const points = starts.get(key);
      if (points) points.push(corners[i]!);
      else starts.set(key, [corners[i]!]);
    });
  return region.contours.map((loop) =>
    loop.flatMap((start, i) => {
      const direction = compare(loop[(i + 1) % loop.length]!, start);
      return starts
        .get(pointKey(start))!
        .sort((a, b) => direction * compare(a, b));
    }),
  );
}

/** Counterclockwise material faces. maxEdge is in source units. */
export function tessellate<S extends symbol>(
  region: Region<S>,
  maxEdge?: number,
): ReadonlyArray<Triangle<S>> {
  return triangulate(region, partition(region).triangles, maxEdge);
}
