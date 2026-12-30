import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import {
  compare,
  crossing,
  linearCombination,
  pointKey,
  onWall,
  segmentMeeting,
} from "./planar.js";
import { locate, mappedRim, Region, type RimEdge } from "./region.js";

type Operand = "left" | "right";

export interface RimOrigin<R extends symbol> {
  readonly operand: Operand;
  readonly region: Region<R>;
  readonly edge: RimEdge<R>;
}

export interface RimSample<R extends symbol> extends RimOrigin<R> {
  readonly at: Point<R>;
}

type RimOrigins<R extends symbol> =
  | readonly [RimOrigin<R>]
  | readonly [RimOrigin<R>, RimOrigin<R>];

export interface CombinedRim<R extends symbol> extends RimEdge<R> {
  readonly origins: RimOrigins<R>;
}

export interface CombinedRegion<R extends symbol> {
  readonly region: Region<R>;
  readonly rim: ReadonlyArray<CombinedRim<R>>;
  readonly originsAt: (point: Point<R>) => ReadonlyArray<RimSample<R>>;
  readonly survivors: (
    operand: Operand,
    source: Region<R>,
    point: Point<R>,
  ) => ReadonlyArray<CombinedRim<R>>;
}

export type RegionIntersection<R extends symbol> =
  | { readonly kind: "disjoint" }
  | { readonly kind: "touching" }
  | { readonly kind: "overlap"; readonly material: CombinedRegion<R> };

interface Vertex<R extends symbol> {
  readonly key: number;
  readonly point: Point<R>;
}

interface Wall<R extends symbol> {
  readonly origin: RimOrigin<R>;
  readonly split: Set<Vertex<R>>;
}
type Intern<R extends symbol> = (point: Point<R>) => Vertex<R>;

function vertices<R extends symbol>(): Intern<R> {
  const byPoint = new Map<string, Vertex<R>>();
  return (point) => {
    const key = pointKey(point);
    const existing = byPoint.get(key);
    if (existing) return existing;
    const vertex = { key: byPoint.size, point };
    byPoint.set(key, vertex);
    return vertex;
  };
}

function walls<R extends symbol>(
  operand: Operand,
  region: Region<R>,
  intern: Intern<R>,
): ReadonlyArray<Wall<R>> {
  return Array.from(
    mappedRim(region, (point) => ({ point, vertex: intern(point) })),
    ({ start, end }) => ({
      origin: Object.freeze({
        operand,
        region,
        edge: Object.freeze({ start: start.point, end: end.point }),
      }),
      split: new Set([start.vertex, end.vertex]),
    }),
  );
}

function splitMeeting<R extends symbol>(
  left: Wall<R>,
  right: Wall<R>,
  intern: Intern<R>,
): boolean {
  const { start: a, end: b } = left.origin.edge;
  const { start: c, end: d } = right.origin.edge;
  const meeting = segmentMeeting(a, b, c, d);
  if (!meeting) return false;
  const points = meeting === "crossing" ? [crossing(a, b, c, d)] : meeting;
  for (const point of points) {
    const vertex = intern(point);
    left.split.add(vertex);
    right.split.add(vertex);
  }
  return true;
}

interface OrientedOrigin<R extends symbol> {
  readonly origin: RimOrigin<R>;
  // True when the source's material is to the left of this run.
  readonly forward: boolean;
}
interface Span<R extends symbol> {
  readonly start: Vertex<R>;
  readonly end: Vertex<R>;
}

type Run<R extends symbol> = Span<R> &
  (
    | { readonly left: OrientedOrigin<R>; readonly right?: OrientedOrigin<R> }
    | { readonly left?: undefined; readonly right: OrientedOrigin<R> }
  );

function* fragments<R extends symbol>(walls: ReadonlyArray<Wall<R>>) {
  for (const { origin, split } of walls) {
    const forward = compare(origin.edge.start, origin.edge.end) < 0;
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

// The captured contours in each operand are disjoint. Each atomic span
// therefore has one source, or one from each operand when they coincide.
function* runs<R extends symbol>(
  left: ReadonlyArray<Wall<R>>,
  right: ReadonlyArray<Wall<R>>,
): Generator<Run<R>> {
  const bySpan = new Map(
    Array.from(fragments(left), (span) => [span.key, span]),
  );
  for (const { key, start, end, source } of fragments(right)) {
    const shared = bySpan.get(key);
    if (shared) {
      bySpan.delete(key);
      yield { start, end, left: shared.source, right: source };
    } else yield { start, end, right: source };
  }
  for (const { start, end, source } of bySpan.values())
    yield { start, end, left: source };
}

interface DirectedRun<R extends symbol> extends Span<R> {
  readonly origins: RimOrigins<R>;
}

// [LAW:one-source-of-truth] A crossing splits the walls before coverage is
// read. Apart from coincident walls, occupancy is constant in each open run.
function occupiedSides<R extends symbol>(
  source: OrientedOrigin<R> | undefined,
  region: Region<R>,
  span: Span<R>,
) {
  if (source) return [source.forward, !source.forward] as const;
  const mid = linearCombination(
    region.representation,
    span.start.point,
    [1n, 2n],
    span.end.point,
    [1n, 2n],
  );
  const covered = locate(region, mid) === "material";
  return [covered, covered] as const;
}

interface MaterialRule {
  readonly keeps: (a: boolean, b: boolean) => boolean;
  readonly coincident: "both" | "left";
}

const intersection: MaterialRule = {
  keeps: (a, b) => a && b,
  coincident: "both",
};
const union: MaterialRule = {
  keeps: (a, b) => a || b,
  coincident: "both",
};
const difference: MaterialRule = {
  keeps: (a, b) => a && !b,
  coincident: "left",
};

function combinedRim<R extends symbol>(
  a: Region<R>,
  b: Region<R>,
  run: Run<R>,
  rule: MaterialRule,
): DirectedRun<R> | undefined {
  const [aLeft, aRight] = occupiedSides(run.left, a, run);
  const [bLeft, bRight] = occupiedSides(run.right, b, run);
  const forward = rule.keeps(aLeft, bLeft);
  if (forward === rule.keeps(aRight, bRight)) return undefined;
  const origins: RimOrigins<R> = run.left
    ? run.right && rule.coincident === "both"
      ? [run.left.origin, run.right.origin]
      : [run.left.origin]
    : [run.right.origin];
  return {
    start: forward ? run.start : run.end,
    end: forward ? run.end : run.start,
    origins,
  };
}

function sameOrigins<R extends symbol>(a: DirectedRun<R>, b: DirectedRun<R>) {
  return (
    a.origins.length === b.origins.length &&
    a.origins.every((origin, index) => origin === b.origins[index])
  );
}

function joinedRun<R extends symbol>(
  first: DirectedRun<R>,
  last: DirectedRun<R>,
): DirectedRun<R> {
  return { start: first.start, end: last.end, origins: first.origins };
}

// The material outline and the printer use the same closed runs. A
// junction only needs to survive when the shape or its origins change.
function closedRims<R extends symbol>(rim: ReadonlyArray<DirectedRun<R>>) {
  const outgoing = new Map<Vertex<R>, DirectedRun<R>>();
  for (const run of rim) {
    if (outgoing.has(run.start))
      throw new RangeError("combined material requires non-touching contours");
    outgoing.set(run.start, run);
  }
  const loops: Array<Array<DirectedRun<R>>> = [];
  for (const start of outgoing.keys()) {
    const runs: Array<DirectedRun<R>> = [];
    let p = start;
    do {
      const next = outgoing.get(p);
      if (!next) throw new RangeError("open combined material contour");
      outgoing.delete(p);
      const last = runs.at(-1);
      if (last && sameOrigins(last, next))
        runs[runs.length - 1] = joinedRun(last, next);
      else runs.push(next);
      p = next.end;
    } while (p !== start);
    const first = runs[0]!;
    const last = runs.at(-1)!;
    if (first !== last && sameOrigins(last, first)) {
      runs[0] = joinedRun(last, first);
      runs.pop();
    }
    loops.push(runs);
  }
  return loops;
}

function correspondence<R extends symbol>(
  region: Region<R>,
  selected: ReadonlyArray<DirectedRun<R>>,
): CombinedRegion<R> {
  const rim = Object.freeze(
    selected.map(({ start, end, origins }) =>
      Object.freeze({
        start: start.point,
        end: end.point,
        origins: Object.freeze(origins),
      }),
    ),
  );
  function* covering(
    at: Point<R>,
    accepts?: (span: CombinedRim<R>) => boolean,
  ) {
    for (const span of rim)
      if ((!accepts || accepts(span)) && onWall(span.start, span.end, at))
        yield span;
  }

  return Object.freeze({
    region,
    rim,
    originsAt(point: Point<R>) {
      const at = Object.freeze(capturePoint(region.representation, point));
      const seen = new Set<RimOrigin<R>>();
      for (const { origins } of covering(at))
        for (const origin of origins) seen.add(origin);
      return Object.freeze(
        Array.from(seen, (origin) => Object.freeze({ ...origin, at })),
      );
    },
    survivors(operand: Operand, source: Region<R>, point: Point<R>) {
      const at = capturePoint(region.representation, point);
      return Object.freeze([
        ...covering(at, ({ origins }) =>
          origins.some(
            (origin) => origin.operand === operand && origin.region === source,
          ),
        ),
      ]);
    },
  });
}

// [LAW:one-way-deps] These planar operations need just retained material
// outlines in one comparison frame. Any ink priority belongs to the reader.
function combine<R extends symbol>(
  a: Region<R>,
  b: Region<NoInfer<R>>,
  rule: MaterialRule,
): { touching: boolean; material?: CombinedRegion<R> } {
  if (a.representation !== b.representation)
    throw new RangeError("regions belong to different representations");
  const intern = vertices<R>();
  const left = walls("left", a, intern),
    right = walls("right", b, intern);
  let touching = false;
  for (const l of left)
    for (const r of right) if (splitMeeting(l, r, intern)) touching = true;

  const rim: Array<DirectedRun<R>> = [];
  for (const run of runs(left, right)) {
    const selected = combinedRim(a, b, run, rule);
    if (selected) rim.push(selected);
  }
  if (!rim.length) return { touching };
  const loops = closedRims(rim);
  const region = new Region(
    a.representation,
    loops.map((loop) => loop.map(({ start }) => start.point)),
  );
  return { touching, material: correspondence(region, loops.flat()) };
}

export function intersectRegions<R extends symbol>(
  a: Region<R>,
  b: Region<NoInfer<R>>,
): RegionIntersection<R> {
  const { material, touching } = combine(a, b, intersection);
  return material
    ? Object.freeze({ kind: "overlap", material })
    : Object.freeze({ kind: touching ? "touching" : "disjoint" });
}

export function uniteRegions<R extends symbol>(
  a: Region<R>,
  b: Region<NoInfer<R>>,
): CombinedRegion<R> {
  const { material } = combine(a, b, union);
  if (!material) throw new RangeError("a union of two regions has material");
  return material;
}

export function subtractRegions<R extends symbol>(
  a: Region<R>,
  b: Region<NoInfer<R>>,
): CombinedRegion<R> | undefined {
  return combine(a, b, difference).material;
}
