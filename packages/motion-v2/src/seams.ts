import type { Point } from "./description.js";
import type { CutPart } from "./cut.js";
import { compare, onWall, order, pointKey, turn } from "./planar.js";
import { contains, Region, rimEdges, winding, type RimEdge } from "./region.js";

interface Edge<S extends symbol> {
  readonly start: Point<S>;
  readonly end: Point<S>;
  readonly fresh: boolean;
}

// [LAW:one-source-of-truth] Walk the material on the left of each directed
// edge. A seam contributes both directions, an inherited rim only one.
function angle<S extends symbol>(at: Point<S>, a: Point<S>, b: Point<S>) {
  const half = (p: Point<S>) => {
    const y = order("y", p, at);
    return y > 0 || (!y && order("x", p, at) > 0) ? 0 : 1;
  };
  return half(a) - half(b) || -turn(at, a, b);
}

/** Partition along finite seams whose ends lie on the rim or another seam. */
export function partitionSeams<S extends symbol>(
  source: Region<S>,
  seams: ReadonlyArray<RimEdge<S>>,
): ReadonlyArray<CutPart<S>> | undefined {
  if (!seams.length) return undefined;
  const points = new Map<string, Point<S>>();
  function intern(point: Point<S>) {
    const key = pointKey(point);
    const existing = points.get(key);
    if (existing) return existing;
    points.set(key, point);
    return point;
  }
  const edges: Edge<S>[] = [];
  const outgoing = new Map<Point<S>, Edge<S>[]>();
  function add(a: Point<S>, b: Point<S>, fresh: boolean) {
    const start = intern(a),
      end = intern(b);
    if (start === end) throw RangeError("empty seam edge");
    const edge = { start, end, fresh };
    edges.push(edge);
    const next = outgoing.get(start);
    if (next) next.push(edge);
    else outgoing.set(start, [edge]);
  }
  const ends = seams.flatMap(({ start, end }) => [start, end]);
  for (const { start, end } of rimEdges(source)) {
    const marks = [start, end, ...ends.filter((p) => onWall(start, end, p))];
    const ordered = [
      ...new Map(marks.map((p) => [pointKey(p), p])).values(),
    ].sort((a, b) => -compare(start, end) * compare(a, b));
    for (let i = 1; i < ordered.length; i++)
      add(ordered[i - 1]!, ordered[i]!, false);
  }
  for (const { start, end } of seams) {
    add(start, end, true);
    add(end, start, true);
  }
  for (const [at, candidates] of outgoing)
    candidates.sort((a, b) => angle(at, a.end, b.end));

  function successor(edge: Edge<S>) {
    const { start: back, end: at } = edge;
    const candidates = outgoing.get(at);
    if (!candidates) throw RangeError("open material seam");
    // The clockwise predecessor of the incoming reverse keeps the same face
    // on the left. Skip the reverse itself when the seam has two sides.
    let wrap: Edge<S> | undefined, previous: Edge<S> | undefined;
    for (const next of candidates) {
      const order = angle(at, next.end, back);
      if (!order) continue;
      wrap = next;
      if (order < 0) previous = next;
    }
    const next = previous ?? wrap;
    if (!next) throw RangeError("seam ends inside material");
    return next;
  }
  const seen = new Set<Edge<S>>();
  const loops: Edge<S>[][] = [];
  for (const first of edges) {
    if (seen.has(first)) continue;
    const loop: Edge<S>[] = [];
    const vertices = new Set<Point<S>>();
    let edge = first;
    do {
      if (seen.has(edge) || vertices.has(edge.start))
        throw RangeError("seam requires a touching contour");
      seen.add(edge);
      vertices.add(edge.start);
      loop.push(edge);
      edge = successor(edge);
    } while (edge !== first);
    if (loop.length < 3) throw RangeError("seam requires a touching contour");
    loops.push(loop);
  }

  const outer: { loop: Edge<S>[]; holes: Edge<S>[][] }[] = [];
  const holes: Edge<S>[][] = [];
  for (const loop of loops) {
    if (winding(loop.map((edge) => edge.start)).ccw)
      outer.push({ loop, holes: [] });
    else holes.push(loop);
  }
  for (const hole of holes) {
    let owner: (typeof outer)[number] | undefined;
    for (const candidate of outer) {
      const outline = candidate.loop.map((edge) => edge.start);
      if (contains(outline, hole[0]!.start) !== true) continue;
      if (
        !owner ||
        contains(
          owner.loop.map((edge) => edge.start),
          outline[0]!,
        ) === true
      )
        owner = candidate;
    }
    if (!owner) throw RangeError("unrepresentable seam opening");
    owner.holes.push(hole);
  }

  // [LAW:verifiable-goals] Every fresh span must separate two distinct pieces.
  // A slit joining a hole to the outside cannot be represented by Region.
  const sides = new Map<
    string,
    { owner: number; start: Point<S>; count: number }
  >();
  const parts = outer.map(({ loop, holes }, owner): CutPart<S> => {
    const directed = [loop, ...holes];
    const fresh = directed.flatMap((rim) => rim.filter((edge) => edge.fresh));
    for (const { start, end } of fresh) {
      const a = pointKey(start),
        b = pointKey(end);
      const key = a < b ? a + "|" + b : b + "|" + a;
      const other = sides.get(key);
      if (!other) sides.set(key, { owner, start, count: 1 });
      else {
        if (
          other.owner === owner ||
          other.start === start ||
          ++other.count !== 2
        )
          throw RangeError("seam does not separate distinct material");
      }
    }
    return {
      region: new Region(
        source.representation,
        directed.map((rim) => rim.map((edge) => edge.start)),
      ),
      newEdges: Object.freeze(
        fresh.map(({ start, end }) => Object.freeze({ start, end })),
      ),
    };
  });
  if ([...sides.values()].some(({ count }) => count !== 2))
    throw RangeError("unpaired material seam");
  return parts;
}
