import { intersectionSpans } from "./combine.js";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import {
  compare,
  constructed,
  coordinates,
  order,
  pointKey,
  turn,
} from "./planar.js";
import { locate, Region } from "./region.js";
import { materialIslands } from "./seams.js";

export interface MaterialSite<S extends symbol, K extends symbol = symbol> {
  readonly id: K;
  readonly at: Point<S>;
}

// Clip a convex enclosure. The source can have holes or disconnected islands.
function enclosure<S extends symbol>(source: Region<S>) {
  const corners = source.contours.flat();
  function bounds(axis: "x" | "y") {
    let low = corners[0]!,
      high = low;
    for (const p of corners) {
      if (order(axis, p, low) < 0) low = p;
      if (order(axis, p, high) > 0) high = p;
    }
    return [low, high] as const;
  }
  const [l, r] = bounds("x"),
    [b, t] = bounds("y");
  function corner(p: Point<S>, q: Point<S>) {
    const [x, , z] = coordinates(p),
      [, y, w] = coordinates(q);
    return constructed(source.representation, x * w, y * z, z * w);
  }
  return [corner(l, b), corner(r, b), corner(r, t), corner(l, t)];
}

// Positive on the side nearer a. Keep the homogeneous scale until the
// intersection is constructed, including when two displayed values agree.
function bisector(a: Point<symbol>, b: Point<symbol>) {
  const [x, y, z] = coordinates(a),
    [u, v, w] = coordinates(b);
  const dx = 2n * (x * w - u * z) * z * w,
    dy = 2n * (y * w - v * z) * z * w;
  const constant = (u * u + v * v) * z * z - (x * x + y * y) * w * w;
  return (p: Point<symbol>) => {
    const [i, j, k] = coordinates(p);
    return dx * i + dy * j + constant * k;
  };
}
function clip<S extends symbol>(
  polygon: Array<Point<S>>,
  side: ReturnType<typeof bisector>,
) {
  const kept: Array<Point<S>> = [];
  let a = polygon.at(-1)!,
    left = side(a);
  for (const b of polygon) {
    const right = side(b);
    if ((left < 0n && right > 0n) || (left > 0n && right < 0n)) {
      const [x, y, z] = coordinates(a),
        [u, v, w] = coordinates(b);
      kept.push(
        constructed(
          a.frame,
          left * u - right * x,
          left * v - right * y,
          left * w - right * z,
        ),
      );
    }
    if (right >= 0n) kept.push(b);
    a = b;
    left = right;
  }
  return kept;
}

export function siteCells<S extends symbol, K extends symbol>(
  source: Region<S>,
  input: Iterable<MaterialSite<S, K>>,
) {
  const frame = source.representation;
  const ids = new Set<K>(),
    positions = new Set<string>();
  const sites = Array.from(input, ({ id, at }) => {
    const mark = capturePoint(frame, at),
      key = pointKey(mark);
    if (ids.has(id) || positions.has(key))
      throw RangeError("duplicate stock site");
    ids.add(id);
    positions.add(key);
    return Object.freeze({ id, at: mark });
  }).sort((a, b) => compare(a.at, b.at));
  if (!sites.length) throw RangeError("expected a stock site");
  const box = enclosure(source);
  let comparisons = 0;
  const cells = sites.map((site) => {
    let polygon = box;
    for (const rival of sites) {
      if (rival === site) continue;
      comparisons++;
      polygon = clip(polygon, bisector(site.at, rival.at));
      if (polygon.length < 3) break;
    }
    const spans =
      polygon.length >= 3 &&
      polygon.some((p) => turn(polygon[0]!, polygon[1]!, p))
        ? intersectionSpans(source, new Region(frame, [polygon]))
        : [];
    // [LAW:decomposition] Keep atomic runs until the island walker can
    // distinguish two new owners meeting at a reflex vertex.
    const inherited = spans.flatMap(({ start, end, origins }) =>
      origins.flatMap((o) =>
        o.operand === "left"
          ? [
              Object.freeze({
                start: start.point,
                end: end.point,
                source: o.edge,
              }),
            ]
          : [],
      ),
    );
    const parts = materialIslands(
      frame,
      spans.map(({ start, end, origins }) => ({
        start: start.point,
        end: end.point,
        fresh: origins.every((o) => o.operand !== "left"),
      })),
    );
    return Object.freeze({
      site,
      parts: Object.freeze(parts.map((p) => Object.freeze(p))),
      inherited: Object.freeze(inherited),
    });
  });
  function owners(point: Point<S>): readonly K[] {
    const at = capturePoint(frame, point);
    const where = locate(source, at);
    if (where === "exterior" || where === "void") return [];
    let best = sites[0]!,
      winners = [best.id];
    for (let i = 1; i < sites.length; ++i) {
      const candidate = sites[i]!,
        side = bisector(best.at, candidate.at)(at);
      if (side < 0n) {
        best = candidate;
        winners = [candidate.id];
      } else if (side === 0n) winners.push(candidate.id);
    }
    return winners;
  }
  return { cells: Object.freeze(cells), owners, comparisons };
}
