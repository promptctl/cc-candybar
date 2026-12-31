import {
  compareRatios,
  components,
  fraction,
  squaredLength,
  type Ratio,
} from "./binary.js";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { constructed, coordinates, halfOpenCrossing } from "./planar.js";
import {
  locate,
  mappedRim,
  rimLength,
  rimPoint,
  type Region,
  type RimEdge,
  type RimPoint,
} from "./region.js";

type Parameter = Ratio;
type Direction = readonly [x: number, y: number];

// Positive denominators keep event ordering and forward reach in the
// same parameter space even if an edge's endpoints were reversed.
function parameter(n: bigint, d: bigint): Parameter {
  return d > 0n ? [n, d] : [-n, -d];
}
export interface MaterialExit<S extends symbol> {
  readonly distance: number;
  readonly point: RimPoint<S>;
}

// [LAW:one-source-of-truth] Exact ray parameters order both point crossings
// and collinear runs. Use a length only at the caller's reach boundary.
function line<S extends symbol>(from: Point<S>, dx: bigint, dy: bigint) {
  const length = squaredLength(dx, dy);
  const [ox, oy, oz] = coordinates(from);
  return {
    length,
    project(point: Point<S>) {
      const [x, y, z] = coordinates(point);
      const u = x * oz - ox * z;
      const v = y * oz - oy * z;
      return {
        point,
        along: u * dx + v * dy,
        across: dx * v - dy * u,
        scale: z * oz,
      };
    },
    at([n, d]: Parameter) {
      const denom = d * length;
      return constructed(
        from.frame,
        ox * denom + dx * n * oz,
        oy * denom + dy * n * oz,
        oz * denom,
      );
    },
    distance([n, d]: Parameter) {
      return rimLength(n * n, d * d * length);
    },
  };
}

interface Event<S extends symbol> {
  readonly kind: "crossing" | "touch" | "start run" | "end run";
  readonly at: Parameter;
  readonly edge: RimEdge<S>;
}

function* encounters<S extends symbol>(
  region: Region<S>,
  project: ReturnType<typeof line<S>>["project"],
): IterableIterator<Event<S>> {
  for (const { start: a, end: b } of mappedRim(region, project)) {
    if (a.across * b.across > 0n) continue;
    const edge = { start: a.point, end: b.point };
    if (!a.across && !b.across) {
      const p = parameter(a.along, a.scale),
        q = parameter(b.along, b.scale);
      const [lo, hi] = compareRatios(p, q) < 0 ? [p, q] : [q, p];
      yield { kind: "start run", at: lo, edge };
      yield { kind: "end run", at: hi, edge };
      continue;
    }
    const at = parameter(
      a.along * b.across - b.along * a.across,
      b.across * a.scale - a.across * b.scale,
    );
    // Count only the positive transverse side. A tangent vertex then
    // contributes even parity, with all incident spans still available.
    const kind = halfOpenCrossing(a.across, b.across) ? "crossing" : "touch";
    yield { kind, at, edge };
  }
}

function* coincident<S extends symbol>(events: ReadonlyArray<Event<S>>) {
  let group: [Event<S>, ...Array<Event<S>>] | undefined;
  for (const item of events) {
    if (group && compareRatios(group[0].at, item.at) === 0) {
      group.push(item);
    } else {
      if (group) yield group;
      group = [item];
    }
  }
  if (group) yield group;
}

// Apply the entire set of incident edges before classifying the next interval.
function* crossings<S extends symbol>(
  region: Region<S>,
  query: ReturnType<typeof line<S>>,
  include: (p: Parameter) => boolean,
  material: boolean,
) {
  const events: Array<Event<S>> = [];
  for (const event of encounters(region, query.project))
    if (include(event.at)) events.push(event);
  events.sort((a, b) => compareRatios(a.at, b.at));
  let onRim = 0;
  for (const group of coincident(events)) {
    for (const { kind } of group) {
      if (kind === "crossing") material = !material;
      else if (kind === "start run") onRim++;
      else if (kind === "end run") onRim--;
    }
    const after = onRim ? "rim" : material ? "material" : "outside";
    yield { at: group[0].at, group, after };
  }
}

function boundary<S extends symbol>(
  query: ReturnType<typeof line<S>>,
  [first, ...rest]: [Event<S>, ...Array<Event<S>>],
) {
  return rimPoint(query.at(first.at), [
    first.edge,
    ...rest.map(({ edge }) => edge),
  ]);
}

/** First departure from material within the closed reach, in frame units. */
export function firstExit<S extends symbol>(
  region: Region<S>,
  from: Point<NoInfer<S>>,
  direction: Direction,
  reach: number,
): MaterialExit<S> | undefined {
  const start = capturePoint(region.representation, from);
  if (locate(region, start) !== "material")
    throw new RangeError("a material exit requires an interior start");
  const x = direction[0],
    y = direction[1];
  if (!Number.isFinite(x) || !Number.isFinite(y) || (!x && !y))
    throw new RangeError("expected a finite nonzero ray direction");
  if (!Number.isFinite(reach) || !(reach > 0))
    throw new RangeError("expected a finite positive ray reach");
  const [dx, dy] = components(x, y);
  const query = line(start, dx, dy);
  const [radius, units] = fraction(reach);
  const limit = radius * radius * query.length;
  const reaches = ([n, d]: Parameter) =>
    n > 0n && (n * units) ** 2n <= d * d * limit;
  for (const { at, group, after } of crossings(region, query, reaches, true)) {
    if (after !== "outside") continue;
    return Object.freeze({
      distance: query.distance(at),
      point: boundary(query, group),
    });
  }
  return undefined;
}

export type SpanEnd<S extends symbol> =
  | RimPoint<S>
  | (Point<S> & { readonly edges: readonly [] });
export interface MaterialSpan<S extends symbol> {
  readonly start: SpanEnd<S>;
  readonly end: SpanEnd<S>;
  readonly length: number;
}

function interior<S extends symbol>(p: Point<S>): SpanEnd<S> {
  return Object.freeze({ ...p, edges: Object.freeze([] as const) });
}

/** Positive interior intervals of the open segment, ordered from source to receiver. */
export function materialSpans<S extends symbol>(
  region: Region<S>,
  from: Point<NoInfer<S>>,
  to: Point<NoInfer<S>>,
): ReadonlyArray<MaterialSpan<S>> {
  const start = capturePoint(region.representation, from);
  const end = capturePoint(region.representation, to);
  const [ax, ay, az] = coordinates(start);
  const [bx, by, bz] = coordinates(end);
  const dx = bx * az - ax * bz,
    dy = by * az - ay * bz;
  if (!dx && !dy) return Object.freeze([]);
  const query = line(start, dx, dy);
  const limit: Parameter = [query.length, az * bz];
  const spans: Array<MaterialSpan<S>> = [];
  let entry = interior(start);
  let first: Parameter = [0n, 1n];
  let inside = false;
  function finish([n, d]: Parameter, exit: SpanEnd<S>) {
    const [u, v] = first;
    const length = query.distance([n * v - u * d, d * v]);
    spans.push(Object.freeze({ start: entry, end: exit, length }));
  }
  // Earlier crossings establish the state at the source even inside a hole
  // or partway along a collinear wall. Clip before forming a distance.
  for (const { at, group, after } of crossings(
    region,
    query,
    (p) => compareRatios(p, limit) <= 0,
    false,
  )) {
    if (at[0] >= 0n && (inside || after === "material")) {
      const point = boundary(query, group);
      if (inside && at[0] > 0n) finish(at, point);
      entry = point;
      first = at;
    }
    inside = after === "material";
  }
  if (inside && compareRatios(first, limit) < 0) finish(limit, interior(end));
  return Object.freeze(spans);
}
