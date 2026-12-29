import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { Region, contains, edges, winding } from "./region.js";
import { turn, crossing, order } from "./planar.js";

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

// [LAW:types-are-the-program] A split starts one inherited wall and
// at most one cut edge at a vertex on each side of the line.
function side<S extends symbol>() {
  return {
    inherited: new Map<Point<S>, Point<S>>(),
    seams: new Map<Point<S>, Point<S>>(),
  };
}
type Side<S extends symbol> = ReturnType<typeof side<S>>;

function* outlines<S extends symbol>({ inherited, seams }: Side<S>) {
  // Each outline contains some original material. Follow it in order,
  // consuming each wall once. At a vertex where two parts just touch,
  // turn from an original wall onto the seam and back on the other side.
  for (const start of inherited.keys()) {
    const points: Array<Point<S>> = [],
      fresh: Array<CutEdge<S>> = [];
    let p = start;
    do {
      points.push(p);
      const end = inherited.get(p);
      if (!end) throw RangeError("open cut outline");
      inherited.delete(p);
      p = end;
      while (seams.has(p)) {
        points.push(p);
        const end = seams.get(p)!;
        seams.delete(p);
        fresh.push(Object.freeze({ start: p, end }));
        p = end;
        if (p === start || inherited.has(p)) break;
      }
    } while (p !== start);
    yield { points, fresh };
  }
}

function parts<S extends symbol>(frame: S, walls: Side<S>): Array<CutPart<S>> {
  const positive: Array<{
      points: Array<Point<S>>;
      fresh: Array<CutEdge<S>>;
      holes: Array<Array<Point<S>>>;
    }> = [],
    holes: Array<Array<Point<S>>> = [];
  for (const loop of outlines(walls)) {
    if (winding(loop.points).ccw) positive.push({ ...loop, holes: [] });
    else holes.push(loop.points);
  }
  for (const hole of holes) {
    let owner: (typeof positive)[number] | undefined;
    for (const part of positive) {
      if (contains(part.points, hole[0]!) !== true) continue;
      if (!owner || contains(owner.points, part.points[0]!) === true)
        owner = part;
    }
    if (!owner) throw RangeError("unrepresentable cut opening");
    owner.holes.push(hole);
  }
  try {
    return positive.map(({ points, fresh, holes }) => ({
      region: new Region(frame, [points, ...holes]),
      newEdges: Object.freeze(fresh),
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
  const sign = order(axis, b, a);
  const along = (p: Point<S>, q: Point<S>) => sign * order(axis, p, q);
  const changes = new Map<Point<S>, number>();
  const left = side<S>(),
    right = side<S>();
  function wall(start: Point<S>, end: Point<S>, s: number, t: number) {
    const positive = (s || t || along(end, start)) > 0;
    (positive ? left : right).inherited.set(start, end);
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

  for (const at of [...changes.keys()].sort(along)) {
    if (previous) {
      if (!along(previous, at))
        throw RangeError("indistinguishable cut points");
      if (balance) {
        left.seams.set(previous, at);
        right.seams.set(at, previous);
      }
    }
    balance += changes.get(at)!;
    previous = at;
  }
  if (!left.seams.size) return [{ region, newEdges: [] }];
  return [...parts(frame, left), ...parts(frame, right)];
}
