import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { crossing, order, turn } from "./planar.js";
import { rimEdges, type Region, type RimEdge } from "./region.js";
import { partitionSeams } from "./seams.js";

export type CutEdge<S extends symbol> = RimEdge<S>;

export interface CutPart<S extends symbol> {
  readonly region: Region<S>;
  readonly newEdges: ReadonlyArray<CutEdge<S>>;
}

// [LAW:one-source-of-truth] A full line selects every material interval.
// The same contour walker issues pieces for full lines and local strikes.
export function cut<S extends symbol>(
  region: Region<S>,
  from: Point<NoInfer<S>>,
  to: Point<NoInfer<S>>,
): ReadonlyArray<CutPart<S>> {
  const frame = region.representation;
  const a = capturePoint(frame, from),
    b = capturePoint(frame, to);
  const axis = order("x", a, b) ? "x" : "y";
  const sign = order(axis, b, a);
  if (!sign) throw RangeError("a line requires distinct points");
  const along = (p: Point<S>, q: Point<S>) => sign * order(axis, p, q);
  const changes = new Map<Point<S>, number>();
  function wall(start: Point<S>, end: Point<S>, s: number, t: number) {
    const positive = (s || t || along(end, start)) > 0;
    // A wall ending on the line opens a gap on its left side. An outgoing
    // wall closes it. Collinear walls span no missing material.
    if (!s) changes.set(start, (changes.get(start) ?? 0) - Number(positive));
    if (!t) changes.set(end, (changes.get(end) ?? 0) + Number(positive));
  }
  for (const { start: p, end: q } of rimEdges(region)) {
    const s = turn(a, b, p),
      t = turn(a, b, q);
    if (s * t < 0) {
      const at = crossing(a, b, p, q);
      wall(p, at, s, 0);
      wall(at, q, 0, t);
    } else wall(p, q, s, t);
  }
  const seams: RimEdge<S>[] = [];
  let balance = 0,
    previous: Point<S> | undefined;
  for (const at of [...changes.keys()].sort(along)) {
    if (previous) {
      if (!along(previous, at))
        throw RangeError("indistinguishable cut points");
      if (balance) seams.push({ start: previous, end: at });
    }
    balance += changes.get(at)!;
    previous = at;
  }
  return partitionSeams(region, seams) ?? [{ region, newEdges: [] }];
}
