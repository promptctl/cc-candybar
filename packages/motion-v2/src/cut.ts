import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { Region, contains, edges, winding } from "./region.js";
import { turn, crossing } from "./planar.js";

export interface CutEdge<S extends symbol> {
  readonly start: Point<S>;
  readonly end: Point<S>;
}

// [LAW:one-source-of-truth] The cutter knows which edges came from solid
// material. A wall merely lying on the line remains an inherited boundary.
export interface CutPart<S extends symbol> {
  readonly region: Region<S>;
  readonly newEdges: ReadonlyArray<CutEdge<S>>;
}

type Wall<S extends symbol> = CutEdge<S> & { readonly fresh: boolean };
interface Loop<S extends symbol> {
  points: Array<Point<S>>;
  fresh: Array<CutEdge<S>>;
}

function outlines<S extends symbol>(walls: Array<Wall<S>>) {
  const inherited = new Map<Point<S>, Wall<S>>(),
    seams = new Map<Point<S>, Wall<S>>();
  for (const wall of walls)
    (wall.fresh ? seams : inherited).set(wall.start, wall);
  const remaining = new Set(walls);
  const loops: Array<Loop<S>> = [];
  for (const first of walls) {
    if (!remaining.has(first)) continue;
    const points: Array<Point<S>> = [],
      fresh: Array<CutEdge<S>> = [];
    let wall = first;
    do {
      if (!remaining.delete(wall)) throw RangeError("non-simple cut outline");
      points.push(wall.start);
      if (wall.fresh) fresh.push(wall);
      // At a reflex vertex touched by the line, each incoming wall turns
      // onto a seam and vice versa. This separates point-touching parts.
      const next =
        (wall.fresh ? inherited : seams).get(wall.end) ??
        (wall.fresh ? seams : inherited).get(wall.end);
      if (!next) throw RangeError("open cut outline");
      wall = next;
    } while (wall !== first);
    loops.push({ points, fresh });
  }
  return loops;
}

function parts<S extends symbol>(
  frame: S,
  walls: Array<Wall<S>>,
): Array<CutPart<S>> {
  const positive: Array<{ outline: Loop<S>; holes: Array<Array<Point<S>>> }> =
      [],
    holes: Array<Array<Point<S>>> = [];
  for (const loop of outlines(walls)) {
    if (winding(loop.points).ccw) positive.push({ outline: loop, holes: [] });
    else holes.push(loop.points);
  }
  for (const hole of holes) {
    let owner: (typeof positive)[number] | undefined;
    for (const part of positive) {
      if (contains(part.outline.points, hole[0]!) !== true) continue;
      if (
        !owner ||
        contains(owner.outline.points, part.outline.points[0]!) === true
      )
        owner = part;
    }
    if (!owner) throw RangeError("unrepresentable cut opening");
    owner.holes.push(hole);
  }
  try {
    return positive.map(({ outline, holes }) => ({
      region: new Region(frame, [outline.points, ...holes]),
      newEdges: outline.fresh,
    }));
  } catch (cause) {
    throw new RangeError("cut result requires non-touching simple contours", {
      cause,
    });
  }
}

export function cut<S extends symbol>(
  region: Region<S>,
  from: Point<NoInfer<S>>,
  to: Point<NoInfer<S>>,
): ReadonlyArray<CutPart<S>> {
  const frame = region.representation;
  const a = capturePoint(frame, from),
    b = capturePoint(frame, to);
  if (a.x === b.x && a.y === b.y)
    throw RangeError("a line requires distinct points");
  const axis = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? "x" : "y";
  const sign = Math.sign(b[axis] - a[axis]);
  const along = (p: Point<S>, q: Point<S>) => sign * (p[axis] - q[axis]);
  const changes = new Map<Point<S>, number>();
  const left: Array<Wall<S>> = [],
    right: Array<Wall<S>> = [];
  function wall(start: Point<S>, end: Point<S>, s: number, t: number) {
    const positive = (s || t || along(end, start)) > 0;
    (positive ? left : right).push({ start, end, fresh: false });
    // A directed wall ending on the line opens a gap on its left side.
    // An outgoing wall closes it. Collinear walls span no missing material.
    if (!s) changes.set(start, (changes.get(start) ?? 0) - Number(positive));
    if (!t) changes.set(end, (changes.get(end) ?? 0) + Number(positive));
  }
  for (const loop of region.contours)
    for (const [p, q] of edges(loop)) {
      const s = turn(a, b, p),
        t = turn(a, b, q);
      if (s * t < 0) {
        const at = crossing(a, b, p, q);
        wall(p, at, s, 0);
        wall(at, q, 0, t);
      } else wall(p, q, s, t);
    }
  let balance = 0,
    previous: Point<S> | undefined;
  const size = left.length;
  for (const at of [...changes.keys()].sort(along)) {
    if (previous) {
      if (!along(previous, at))
        throw RangeError("indistinguishable cut points");
      if (balance) {
        left.push({ start: previous, end: at, fresh: true });
        right.push({ start: at, end: previous, fresh: true });
      }
    }
    balance += changes.get(at)!;
    previous = at;
  }
  if (size === left.length) return [{ region, newEdges: [] }];
  return [...parts(frame, left), ...parts(frame, right)];
}
