import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import {
  compare,
  crossing,
  pointAlong,
  pointKey,
  segmentMeeting,
} from "./planar.js";
import { locate, mappedRim, type Region, type RimEdge } from "./region.js";

export interface Vertex<R extends symbol> {
  readonly key: number;
  readonly point: Point<R>;
}

export interface Span<R extends symbol> {
  readonly start: Vertex<R>;
  readonly end: Vertex<R>;
}

export interface Wall<R extends symbol, O> {
  readonly edge: RimEdge<R>;
  readonly origin: O;
  readonly split: Set<Vertex<R>>;
}

export interface OrientedOrigin<O> {
  readonly origin: O;
  readonly forward: boolean;
}

// [LAW:one-source-of-truth] Contour walks and arrangements agree on when
// independently constructed points denote the same material vertex.
export function vertices<R extends symbol>() {
  const byPoint = new Map<string, Vertex<R>>();
  return (point: Point<R>) => {
    const key = pointKey(point);
    const existing = byPoint.get(key);
    if (existing) return existing;
    const vertex = {
      key: byPoint.size,
      point: capturePoint(point.frame, point),
    };
    byPoint.set(key, vertex);
    return vertex;
  };
}

// Each wall retains the caller's original source.
export function arrangeRims<R extends symbol>() {
  const intern = vertices<R>();

  return {
    capture<O>(
      region: Region<R>,
      origin: (edge: RimEdge<R>) => O,
    ): ReadonlyArray<Wall<R, O>> {
      return Array.from(mappedRim(region, intern), ({ start, end }) => {
        const edge = Object.freeze({ start: start.point, end: end.point });
        return {
          edge,
          origin: origin(edge),
          split: new Set([start, end]),
        };
      });
    },
    join<A, B>(left: Wall<R, A>, right: Wall<R, B>): boolean {
      const { start: a, end: b } = left.edge;
      const { start: c, end: d } = right.edge;
      const meeting = segmentMeeting(a, b, c, d);
      if (!meeting) return false;
      const points = meeting === "crossing" ? [crossing(a, b, c, d)] : meeting;
      for (const point of points) {
        const vertex = intern(point);
        left.split.add(vertex);
        right.split.add(vertex);
      }
      return true;
    },
  };
}

export function* fragments<R extends symbol, O>(
  walls: ReadonlyArray<Wall<R, O>>,
) {
  for (const { edge, origin, split } of walls) {
    const forward = compare(edge.start, edge.end) < 0;
    const sorted = [...split].sort((a, b) => compare(a.point, b.point));
    for (let i = 1; i < sorted.length; i++) {
      const start = sorted[i - 1]!,
        end = sorted[i]!;
      yield {
        key: `${start.key}/${end.key}`,
        start,
        end,
        source: { origin, forward },
      };
    }
  }
}

// A source wall fixes one occupied side. Any other source can sample
// the same exact open-span point, since every meeting is already split.
export function readSides<R extends symbol>(span: Span<R>) {
  const { start, end } = span;
  let midpoint: Point<R> | undefined;
  return (region: Region<R>, forward: boolean | undefined) => {
    if (forward !== undefined) return [forward, !forward] as const;
    midpoint ??= pointAlong(start.point, end.point, [1n, 2n]);
    const covered = locate(region, midpoint) === "material";
    return [covered, covered] as const;
  };
}
