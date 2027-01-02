import type { Point } from "./description.js";
import { rimEdges, type Region, type RimEdge } from "./region.js";
import { order, vertical, turn } from "./planar.js";

type Column<S extends symbol> = Array<Point<S>>;
const horizontal = (a: Point<symbol>, b: Point<symbol>) => order("x", a, b);
const height = (a: Point<symbol>, b: Point<symbol>) => order("y", a, b);
function stations<S extends symbol>(corners: Column<S>) {
  const result: Array<Column<S>> = [];
  for (const v of corners.sort((a, b) => horizontal(a, b) || height(a, b))) {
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

interface Strip<S extends symbol> {
  low: RimEdge<S>;
  high: RimEdge<S>;
  left: Column<S>;
  right: Column<S>;
}

// Both walls run towards +x and overlap in x. At the later start
// their order is fixed, even if they share the earlier endpoint.
function below(a: RimEdge<symbol>, b: RimEdge<symbol>): number {
  if (horizontal(a.start, b.start) > 0) return -below(b, a);
  return -turn(a.start, a.end, b.start) || -turn(a.start, a.end, b.end);
}

// [LAW:one-source-of-truth] Only an actual change in a bounding edge
// creates a vertical split. A faraway tooth need not split its neighbours.
export function partition<S extends symbol>(region: Region<S>) {
  const walls: Array<RimEdge<S>> = [];
  const corners: Column<S> = [];
  let orthogonal = true;
  for (const wall of rimEdges(region)) {
    const { start: a, end: b } = wall;
    corners.push(a);
    const sign = horizontal(a, b);
    if (!sign) continue;
    if (height(a, b)) orthogonal = false;
    walls.push(sign < 0 ? wall : { start: b, end: a });
  }
  const columns = stations(corners),
    strips: Array<Strip<S>> = [];
  const latest = new Map<RimEdge<S>, Strip<S>>();
  for (let i = 1; i < columns.length; i++) {
    const left = columns[i - 1]!,
      right = columns[i]!;
    const hits = walls
      .filter(
        ({ start, end }) =>
          horizontal(start, left[0]!) <= 0 && horizontal(end, right[0]!) >= 0,
      )
      .sort(below);
    for (let j = 0; j < hits.length; j += 2) {
      const low = hits[j]!,
        high = hits[j + 1]!;
      const prior = latest.get(low);
      if (prior?.high === high && prior.right === left) prior.right = right;
      else {
        const strip = { low, high, left, right };
        latest.set(low, strip);
        strips.push(strip);
      }
    }
  }
  return {
    rectangles: orthogonal ? rectangles(strips) : undefined,
    triangles: triangles(strips),
    convex: convex(strips),
  };
}

// [LAW:one-source-of-truth] Both partitions use the same material spans.
// An orthogonal strip needs only its two opposite corners. Either wall
// can run past the end of this strip, e.g. above or below an opening.
function* rectangles<S extends symbol>(strips: Iterable<Strip<S>>) {
  for (const { left, right, low, high } of strips)
    yield [
      vertical(low.start, low.end, left[0]!),
      vertical(high.start, high.end, right[0]!),
    ] as const;
}

function* sides<S extends symbol>(strips: Iterable<Strip<S>>) {
  for (const { left, right, low, high } of strips) {
    const west = section(
      left,
      vertical(low.start, low.end, left[0]!),
      vertical(high.start, high.end, left[0]!),
    );
    const east = section(
      right,
      vertical(low.start, low.end, right[0]!),
      vertical(high.start, high.end, right[0]!),
    );
    yield [west, east] as const;
  }
}

function* fan<S extends symbol>(west: Column<S>, east: Column<S>) {
  for (let i = 1; i < west.length; i++)
    yield [west[i - 1]!, east[0]!, west[i]!] as const;
  for (let i = 1; i < east.length; i++)
    yield [west.at(-1)!, east[i - 1]!, east[i]!] as const;
}

function* triangles<S extends symbol>(strips: Iterable<Strip<S>>) {
  for (const pair of sides(strips)) yield* fan(...pair);
}

function* convex<S extends symbol>(strips: Iterable<Strip<S>>) {
  for (const [west, east] of sides(strips)) {
    // Keep shared vertices in perimeter order. Fanning a strip at those
    // vertices gives the native solver internal edges across a flat face.
    yield {
      outline: [west[0]!, ...east, ...west.slice(1).reverse()] as const,
      triangles: fan(west, east),
    };
  }
}
