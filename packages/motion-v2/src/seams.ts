import type { Point } from "./description.js";
import { vertices } from "./arrangement.js";
import { compare, order, turn } from "./planar.js";
import { contains, Region, rimEdges, winding, type RimEdge } from "./region.js";

export type CutEdge<S extends symbol> = RimEdge<S>;
export interface CutPart<S extends symbol> {
  readonly region: Region<S>;
  readonly newEdges: ReadonlyArray<CutEdge<S>>;
}

// A selected endpoint carries the source walls it meets. Interior junctions
// have no source walls. The contour walker need not rediscover incidence.
export interface SeamEnd<S extends symbol> {
  readonly point: Point<S>;
  readonly edges: ReadonlyArray<RimEdge<S>>;
}
export interface Seam<S extends symbol> {
  readonly start: SeamEnd<S>;
  readonly end: SeamEnd<S>;
}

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
  seams: ReadonlyArray<Seam<S>>,
): ReadonlyArray<CutPart<S>> | undefined {
  if (!seams.length) return undefined;
  const vertex = vertices<S>();
  const intern = (point: Point<S>) => vertex(point).point;
  const edges: Array<Edge<S>> = [];
  function add(a: Point<S>, b: Point<S>, fresh: boolean) {
    const start = intern(a),
      end = intern(b);
    if (start === end) throw RangeError("empty seam edge");
    const edge = { start, end, fresh };
    edges.push(edge);
  }
  const splits = new Map<Point<S>, Array<Point<S>>>();
  for (const seam of seams)
    for (const { point, edges } of [seam.start, seam.end])
      for (const { start } of edges) {
        const key = intern(start);
        const points = splits.get(key);
        if (points) points.push(point);
        else splits.set(key, [point]);
      }
  for (const { start, end } of rimEdges(source)) {
    const marks = [start, end, ...(splits.get(intern(start)) ?? [])];
    const ordered = [...new Set(marks.map(intern))].sort(
      (a, b) => -compare(start, end) * compare(a, b),
    );
    for (let i = 1; i < ordered.length; i++)
      add(ordered[i - 1]!, ordered[i]!, false);
  }
  for (const { start, end } of seams) {
    add(start.point, end.point, true);
    add(end.point, start.point, true);
  }
  return materialIslands(source.representation, edges);
}

// [LAW:one-source-of-truth] Intersection spans and authored seams have the
// same material-left traversal, even where islands only meet at a point.
export function materialLoops<E extends RimEdge<symbol>>(edges: readonly E[]) {
  const outgoing = new Map<Point<symbol>, E[]>();
  for (const edge of edges) {
    const { start } = edge;
    const next = outgoing.get(start);
    if (next) next.push(edge);
    else outgoing.set(start, [edge]);
  }
  for (const [at, candidates] of outgoing)
    candidates.sort((a, b) => angle(at, a.end, b.end));

  function successor(edge: E) {
    const { start: back, end: at } = edge;
    const candidates = outgoing.get(at);
    if (!candidates) throw RangeError("open material seam");
    // The clockwise predecessor of the incoming reverse keeps the same face
    // on the left. Skip the reverse itself when the seam has two sides.
    let wrap: E | undefined, previous: E | undefined;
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
  const seen = new Set<E>();
  const loops: E[][] = [];
  for (const first of edges) {
    if (seen.has(first)) continue;
    const loop: E[] = [];
    const vertices = new Set<Point<symbol>>();
    let edge = first;
    do {
      if (seen.has(edge) || vertices.has(edge.start))
        throw RangeError("cut result requires non-touching simple contours");
      seen.add(edge);
      vertices.add(edge.start);
      loop.push(edge);
      edge = successor(edge);
    } while (edge !== first);
    if (loop.length < 3)
      throw RangeError("cut result requires non-touching simple contours");
    loops.push(loop);
  }
  return loops;
}

export function materialIslands<S extends symbol>(
  frame: S,
  edges: ReadonlyArray<Edge<S>>,
) {
  const loops = materialLoops(edges);
  const outer: Array<{ loop: Array<Edge<S>>; holes: Array<Array<Edge<S>>> }> =
    [];
  const holes: Array<Array<Edge<S>>> = [];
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

  return outer.map(({ loop, holes }): CutPart<S> => {
    const directed = [loop, ...holes];
    const fresh = directed.flatMap((rim) => rim.filter((edge) => edge.fresh));
    try {
      return {
        region: new Region(
          frame,
          directed.map((rim) => rim.map((edge) => edge.start)),
        ),
        newEdges: Object.freeze(
          fresh.map(({ start, end }) => Object.freeze({ start, end })),
        ),
      };
    } catch (cause) {
      throw new RangeError("cut result requires non-touching simple contours", {
        cause,
      });
    }
  });
}
