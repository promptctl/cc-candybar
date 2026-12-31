import {
  compareRatios,
  components,
  fraction,
  squaredLength,
  type Ratio,
} from "./binary.js";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import {
  constructed,
  coordinates,
  displacement,
  halfOpenCrossing,
} from "./planar.js";
import { captureWorldPoint } from "./physical-point.js";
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
export type ExactDirection = readonly [x: bigint, y: bigint];

/** Compare projected world positions in the direction from source to receiver. */
export function orderAlong(from: Point<"world">, to: Point<"world">) {
  const start = coordinates(captureWorldPoint(from));
  const [dx, dy] = displacement(start, coordinates(captureWorldPoint(to)));
  if (!dx && !dy) throw RangeError("travel order requires distinct endpoints");
  return (a: Point<"world">, b: Point<"world">) => {
    const first = coordinates(captureWorldPoint(a));
    const [x, y] = displacement(first, coordinates(captureWorldPoint(b)));
    const dot = dx * x + dy * y;
    return dot > 0n ? -1 : dot < 0n ? 1 : 0;
  };
}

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
  const normSquared = squaredLength(dx, dy);
  const [ox, oy, oz] = coordinates(from);
  return {
    normSquared,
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
      const denom = d * normSquared;
      return constructed(
        from.frame,
        ox * denom + dx * n * oz,
        oy * denom + dy * n * oz,
        oz * denom,
      );
    },
    distance([n, d]: Parameter) {
      return rimLength(n * n, d * d * normSquared);
    },
  };
}

export function captureDirection(direction: Direction): Direction {
  if (direction == null)
    throw new RangeError("expected a finite nonzero ray direction");
  const x = direction[0],
    y = direction[1];
  if (!Number.isFinite(x) || !Number.isFinite(y) || (!x && !y))
    throw new RangeError("expected a finite nonzero ray direction");
  return [x, y];
}

function directedLine<S extends symbol>(from: Point<S>, direction: Direction) {
  const [dx, dy] = directionVector(direction);
  return line(from, dx, dy);
}

export function directionVector(direction: Direction): ExactDirection {
  const [x, y] = captureDirection(direction);
  const [dx, dy] = components(x, y);
  return [dx, dy];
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

type Group<S extends symbol> = [Event<S>, ...Array<Event<S>>];
function* coincident<S extends symbol>(events: ReadonlyArray<Event<S>>) {
  let group: Group<S> | undefined;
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

// Crossings behind the source establish parity and any run already on
// the rim. Only events in reach need ordering and incident edge groups.
function* intervals<S extends symbol>(
  region: Region<S>,
  query: ReturnType<typeof line<S>>,
  inReach: (p: Parameter) => boolean,
) {
  let material = false;
  let onRim = 0;
  function account({ kind }: Event<S>) {
    if (kind === "crossing") material = !material;
    else if (kind === "start run") onRim++;
    else if (kind === "end run") onRim--;
  }
  const coverage = () => (onRim ? "rim" : material ? "material" : "outside");
  const events: Array<Event<S>> = [];
  for (const event of encounters(region, query.project)) {
    if (event.at[0] < 0n) account(event);
    else if (inReach(event.at)) events.push(event);
  }
  events.sort((a, b) => compareRatios(a.at, b.at));
  let left: Group<S> | undefined;
  for (const right of coincident(events)) {
    const inside = coverage() === "material";
    for (const event of right) account(event);
    yield { left, right, inside, after: coverage() };
    left = right;
  }
  yield { left, right: undefined, inside: coverage() === "material" };
}

function boundary<S extends symbol>(
  query: ReturnType<typeof line<S>>,
  [first, ...rest]: Group<S>,
) {
  return rimPoint(query.at(first.at), [
    first.edge,
    ...rest.map(({ edge }) => edge),
  ]);
}

// [LAW:one-source-of-truth] Follow connected material and retain every rim
// contact, including a tangent vertex. A gap or a rim run ends the ray.
export function materialTrace<S extends symbol>(
  region: Region<S>,
  from: Point<NoInfer<S>>,
  [dx, dy]: ExactDirection,
): ReadonlyArray<RimPoint<S>> {
  if (!dx && !dy) throw RangeError("expected a nonzero ray direction");
  const start = capturePoint(region.representation, from);
  const query = line(start, dx, dy);
  const contacts: Array<RimPoint<S>> = [];
  for (const interval of intervals(region, query, () => true)) {
    const { right, inside } = interval;
    if (right && !right[0].at[0]) continue;
    if (!inside || !right) break;
    contacts.push(boundary(query, right));
    if ("after" in interval && interval.after !== "material") break;
  }
  return contacts;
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
  if (!Number.isFinite(reach) || !(reach > 0))
    throw new RangeError("expected a finite positive ray reach");
  const query = directedLine(start, direction);
  const [radius, units] = fraction(reach);
  const limit = radius * radius * query.normSquared;
  const reaches = ([n, d]: Parameter) => (n * units) ** 2n <= d * d * limit;
  for (const { right, after } of intervals(region, query, reaches)) {
    if (after !== "outside") continue;
    return Object.freeze({
      distance: query.distance(right[0].at),
      point: boundary(query, right),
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
  const limit: Parameter = [query.normSquared, az * bz];
  const reaches = (p: Parameter) => compareRatios(p, limit) <= 0;
  const spans: Array<MaterialSpan<S>> = [];
  for (const { left, right, inside } of intervals(region, query, reaches)) {
    if (!inside) continue;
    const [u, v] = left?.[0].at ?? [0n, 1n];
    const [n, d] = right?.[0].at ?? limit;
    const delta = n * v - u * d;
    if (!delta) continue;
    spans.push(
      Object.freeze({
        start: left ? boundary(query, left) : interior(start),
        end: right ? boundary(query, right) : interior(end),
        length: query.distance([delta, d * v]),
      }),
    );
  }
  return Object.freeze(spans);
}
