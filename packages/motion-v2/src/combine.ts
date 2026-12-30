import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import {
  compare,
  crossing,
  linearCombination,
  pointKey,
  turn,
} from "./planar.js";
import { locate, onWall, Region, rimEdges, type RimEdge } from "./region.js";

type Operand = "left" | "right";

export interface RimOrigin<R extends symbol> {
  readonly operand: Operand;
  readonly region: Region<R>;
  readonly edge: RimEdge<R>;
}

export interface RimSample<R extends symbol> extends RimOrigin<R> {
  readonly at: Point<R>;
}

export interface CombinedRim<R extends symbol> extends RimEdge<R> {
  readonly origins: ReadonlyArray<RimOrigin<R>>;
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
  return Array.from(rimEdges(region), (edge) => ({
    origin: Object.freeze({ operand, region, edge: Object.freeze(edge) }),
    split: new Set([intern(edge.start), intern(edge.end)]),
  }));
}

function splitMeeting<R extends symbol>(
  left: Wall<R>,
  right: Wall<R>,
  intern: Intern<R>,
): boolean {
  const { start: a, end: b } = left.origin.edge;
  const { start: c, end: d } = right.origin.edge;
  if (
    Math.max(a.x, b.x) < Math.min(c.x, d.x) ||
    Math.max(c.x, d.x) < Math.min(a.x, b.x) ||
    Math.max(a.y, b.y) < Math.min(c.y, d.y) ||
    Math.max(c.y, d.y) < Math.min(a.y, b.y)
  )
    return false;

  const s = turn(a, b, c),
    t = turn(a, b, d),
    u = turn(c, d, a),
    v = turn(c, d, b);
  if (s * t < 0 && u * v < 0) {
    const point = intern(crossing(a, b, c, d));
    left.split.add(point);
    right.split.add(point);
    return true;
  }

  let touching = false;
  function endpoint(point: Point<R>, other: Wall<R>) {
    if (!onWall(other.origin.edge.start, other.origin.edge.end, point)) return;
    other.split.add(intern(point));
    touching = true;
  }
  if (!s) endpoint(c, left);
  if (!t) endpoint(d, left);
  if (!u) endpoint(a, right);
  if (!v) endpoint(b, right);
  return touching;
}

interface OrientedOrigin<R extends symbol> {
  readonly origin: RimOrigin<R>;
  // True when the source's material is to the left of this run.
  readonly forward: boolean;
}
interface Run<R extends symbol> {
  readonly start: Vertex<R>;
  readonly end: Vertex<R>;
  readonly origins: Map<Operand, OrientedOrigin<R>>;
}

function runs<R extends symbol>(walls: Iterable<Wall<R>>) {
  const bySpan = new Map<string, Run<R>>();
  for (const { origin, split } of walls) {
    const forward = compare(origin.edge.start, origin.edge.end) < 0;
    const sorted = [...split].sort((a, b) => compare(a.point, b.point));
    for (let i = 1; i < sorted.length; i++) {
      const start = sorted[i - 1]!,
        end = sorted[i]!;
      const key = `${start.key}/${end.key}`;
      let run = bySpan.get(key);
      if (!run) {
        run = { start, end, origins: new Map() };
        bySpan.set(key, run);
      }
      run.origins.set(origin.operand, { origin, forward });
    }
  }
  return bySpan.values();
}

interface DirectedRun<R extends symbol> {
  readonly start: Vertex<R>;
  readonly end: Vertex<R>;
  readonly origins: ReadonlyArray<RimOrigin<R>>;
}

// [LAW:one-source-of-truth] A crossing splits the walls before coverage is
// read. Apart from coincident walls, the occupancy is constant in each open run.
function commonRim<R extends symbol>(
  a: Region<R>,
  b: Region<R>,
  run: Run<R>,
): DirectedRun<R> | undefined {
  const left = run.origins.get("left"),
    right = run.origins.get("right");
  const mid =
    !left || !right
      ? linearCombination(
          a.representation,
          run.start.point,
          [1n, 2n],
          run.end.point,
          [1n, 2n],
        )
      : undefined;
  const inA = !left && locate(a, mid!) === "material";
  const inB = !right && locate(b, mid!) === "material";
  const inside = (forward: boolean) =>
    (left ? left.forward === forward : inA) &&
    (right ? right.forward === forward : inB);
  const forward = inside(true);
  if (forward === inside(false)) return undefined;
  return {
    start: forward ? run.start : run.end,
    end: forward ? run.end : run.start,
    origins: Array.from(run.origins.values(), ({ origin }) => origin),
  };
}

function outlines<R extends symbol>(rim: ReadonlyArray<DirectedRun<R>>) {
  const outgoing = new Map<Vertex<R>, Vertex<R>>();
  for (const { start, end } of rim) {
    if (outgoing.has(start))
      throw new RangeError("combined material requires non-touching contours");
    outgoing.set(start, end);
  }
  const loops: Array<Array<Point<R>>> = [];
  for (const start of outgoing.keys()) {
    const points: Array<Point<R>> = [];
    let p = start;
    do {
      points.push(p.point);
      const next = outgoing.get(p);
      if (!next) throw new RangeError("open combined material contour");
      outgoing.delete(p);
      p = next;
    } while (p !== start);
    loops.push(points);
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
  return Object.freeze({
    region,
    rim,
    originsAt(point: Point<R>) {
      const at = Object.freeze(capturePoint(region.representation, point));
      const seen = new Set<RimOrigin<R>>();
      for (const { start, end, origins } of rim)
        if (onWall(start, end, at))
          for (const origin of origins) seen.add(origin);
      return Object.freeze(
        Array.from(seen, (origin) => Object.freeze({ ...origin, at })),
      );
    },
    survivors(operand: Operand, source: Region<R>, point: Point<R>) {
      const at = capturePoint(region.representation, point);
      return Object.freeze(
        rim.filter(
          ({ start, end, origins }) =>
            onWall(start, end, at) &&
            origins.some(
              (origin) =>
                origin.operand === operand && origin.region === source,
            ),
        ),
      );
    },
  });
}

// [LAW:one-way-deps] These planar operations need just retained material
// outlines in one comparison frame. Any ink priority belongs to the reader.
export function intersectRegions<R extends symbol>(
  a: Region<R>,
  b: Region<NoInfer<R>>,
): RegionIntersection<R> {
  if (a.representation !== b.representation)
    throw new RangeError("regions belong to different representations");
  const intern = vertices<R>();
  const left = walls("left", a, intern),
    right = walls("right", b, intern);
  let touching = false;
  for (const l of left)
    for (const r of right) if (splitMeeting(l, r, intern)) touching = true;

  const rim: Array<DirectedRun<R>> = [];
  for (const run of runs([...left, ...right])) {
    const selected = commonRim(a, b, run);
    if (selected) rim.push(selected);
  }
  if (!rim.length) return { kind: touching ? "touching" : "disjoint" };
  const region = new Region(a.representation, outlines(rim));
  return { kind: "overlap", material: correspondence(region, rim) };
}
