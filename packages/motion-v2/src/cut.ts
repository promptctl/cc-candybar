import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { crossing, order, turn } from "./planar.js";
import { rimEdges, type Region, type RimEdge } from "./region.js";
import { partitionSeams, type CutPart, type Seam } from "./seams.js";

export type { CutEdge, CutPart } from "./seams.js";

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
  const changes = new Map<
    Point<S>,
    { balance: number; edges: Array<RimEdge<S>> }
  >();
  function change(point: Point<S>, delta: number, edge: RimEdge<S>) {
    const entry = changes.get(point);
    if (!entry) changes.set(point, { balance: delta, edges: [edge] });
    else {
      entry.balance += delta;
      if (!entry.edges.includes(edge)) entry.edges.push(edge);
    }
  }
  function wall(
    start: Point<S>,
    end: Point<S>,
    s: number,
    t: number,
    edge: RimEdge<S>,
  ) {
    const positive = (s || t || along(end, start)) > 0;
    // A wall ending on the line opens a gap on its left side. An outgoing
    // wall closes it. Collinear walls span no missing material.
    if (!s) change(start, -Number(positive), edge);
    if (!t) change(end, Number(positive), edge);
  }
  for (const edge of rimEdges(region)) {
    const { start: p, end: q } = edge;
    const s = turn(a, b, p),
      t = turn(a, b, q);
    if (s * t < 0) {
      const at = crossing(a, b, p, q);
      wall(p, at, s, 0, edge);
      wall(at, q, 0, t, edge);
    } else wall(p, q, s, t, edge);
  }
  const seams: Array<Seam<S>> = [];
  let balance = 0,
    previous: Point<S> | undefined;
  for (const at of [...changes.keys()].sort(along)) {
    if (previous) {
      if (!along(previous, at))
        throw RangeError("indistinguishable cut points");
      if (balance)
        seams.push({
          start: { point: previous, edges: changes.get(previous)!.edges },
          end: { point: at, edges: changes.get(at)!.edges },
        });
    }
    balance += changes.get(at)!.balance;
    previous = at;
  }
  return partitionSeams(region, seams) ?? [{ region, newEdges: [] }];
}
