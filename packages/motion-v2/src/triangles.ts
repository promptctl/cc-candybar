import type { Point } from "./description.js";
import { edges, type Region } from "./region.js";
import { order, vertical } from "./planar.js";

type Column<S extends symbol> = Array<Point<S>>;
const horizontal = (a: Point<symbol>, b: Point<symbol>) => order("x", a, b);
const height = (a: Point<symbol>, b: Point<symbol>) => order("y", a, b);
function stations<S extends symbol>(region: Region<S>) {
  const result: Array<Column<S>> = [];
  for (const v of region.contours
    .flat()
    .sort((a, b) => horizontal(a, b) || height(a, b))) {
    const last = result.at(-1);
    if (!last || horizontal(last[0]!, v)) result.push([v]);
    else last.push(v);
  }
  return result;
}

// Include every corner on a shared vertical wall. Omitting one can leave
// a T junction that the native compound sees as a ledge.
function section<S extends symbol>(
  column: Column<S>,
  low: Point<S>,
  high: Point<S>,
) {
  if (!height(low, high)) return [low];
  return [
    low,
    ...column.filter((v) => height(low, v) < 0 && height(v, high) < 0),
    high,
  ];
}

// [LAW:one-source-of-truth] In the open strip between consecutive vertex
// positions no two walls cross. Even-odd coverage pairs them bottom to top.
export function* triangles<S extends symbol>(region: Region<S>) {
  const columns = stations(region);
  const walls = region.contours.flatMap((loop) => Array.from(edges(loop)));
  for (let i = 1; i < columns.length; i++) {
    const left = columns[i - 1]!,
      right = columns[i]!;
    const l = left[0]!,
      r = right[0]!;
    const cuts: Array<{ a: Point<S>; b: Point<S> }> = [];
    for (const [p, q] of walls) {
      const [u, v] = horizontal(p, q) < 0 ? [p, q] : [q, p];
      if (horizontal(u, l) > 0 || horizontal(v, r) < 0) continue;
      cuts.push({ a: vertical(u, v, l), b: vertical(u, v, r) });
    }
    cuts.sort((lo, hi) => height(lo.a, hi.a) || height(lo.b, hi.b));
    for (let j = 0; j < cuts.length; j += 2) {
      const low = cuts[j]!,
        high = cuts[j + 1]!;
      const west = section(left, low.a, high.a),
        east = section(right, low.b, high.b);
      for (let k = 1; k < west.length; k++)
        yield [west[k - 1]!, low.b, west[k]!] as const;
      for (let k = 1; k < east.length; k++)
        yield [high.a, east[k - 1]!, east[k]!] as const;
    }
  }
}
