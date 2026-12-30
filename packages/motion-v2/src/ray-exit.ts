import { components, fraction, rootRatio, squaredLength } from "./binary.js";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { constructed, coordinates } from "./planar.js";
import { locate, rimEdges, type Region, type RimEdge } from "./region.js";
import type { RimPoint } from "./rim.js";

type Parameter = readonly [numerator: bigint, denominator: bigint];
type Direction = readonly [x: number, y: number];

// Positive denominators keep event ordering and forward reach in the
// same parameter space even if an edge's endpoints were reversed.
function parameter(n: bigint, d: bigint): Parameter {
  return d > 0n ? [n, d] : [-n, -d];
}
function compare(a: Parameter, b: Parameter) {
  const change = a[0] * b[1] - b[0] * a[1];
  return change < 0n ? -1 : change > 0n ? 1 : 0;
}

export interface MaterialExit<S extends symbol> {
  readonly distance: number;
  readonly point: RimPoint<S>;
}

// [LAW:one-source-of-truth] Exact ray parameters order both point crossings
// and collinear runs. Use a length only at the caller's reach boundary.
function ray<S extends symbol>(
  from: Point<S>,
  direction: Direction,
  reach: number,
) {
  const x = direction[0],
    y = direction[1];
  if (!Number.isFinite(x) || !Number.isFinite(y) || (!x && !y))
    throw new RangeError("expected a finite nonzero ray direction");
  if (!Number.isFinite(reach) || !(reach > 0))
    throw new RangeError("expected a finite positive ray reach");
  const [dx, dy] = components(x, y);
  const length = squaredLength(dx, dy);
  const [ox, oy, oz] = coordinates(from);
  const [radius, units] = fraction(reach);
  const limit = radius * radius * length;
  return {
    project(point: Point<S>) {
      const [x, y, z] = coordinates(point);
      const u = x * oz - ox * z;
      const v = y * oz - oy * z;
      return { along: u * dx + v * dy, across: dx * v - dy * u, scale: z * oz };
    },
    reaches([n, d]: Parameter) {
      return n > 0n && (n * units) ** 2n <= d * d * limit;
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
      return rootRatio(n * n, d * d * length);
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
  project: ReturnType<typeof ray<S>>["project"],
): IterableIterator<Event<S>> {
  for (const edge of rimEdges(region)) {
    const a = project(edge.start),
      b = project(edge.end);
    if (a.across * b.across > 0n) continue;
    if (!a.across && !b.across) {
      const p = parameter(a.along, a.scale),
        q = parameter(b.along, b.scale);
      const [lo, hi] = compare(p, q) < 0 ? [p, q] : [q, p];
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
    const kind = a.across > 0n !== b.across > 0n ? "crossing" : "touch";
    yield { kind, at, edge };
  }
}

function* coincident<S extends symbol>(events: ReadonlyArray<Event<S>>) {
  let group: [Event<S>, ...Array<Event<S>>] | undefined;
  for (const item of events) {
    if (group && compare(group[0].at, item.at) === 0) {
      group.push(item);
    } else {
      if (group) yield group;
      group = [item];
    }
  }
  if (group) yield group;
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
  const query = ray(start, direction, reach);
  const events: Array<Event<S>> = [];
  for (const event of encounters(region, query.project))
    if (query.reaches(event.at)) events.push(event);
  events.sort((a, b) => compare(a.at, b.at));
  let material = true;
  let onRim = 0;
  for (const group of coincident(events)) {
    for (const { kind } of group) {
      if (kind === "crossing") material = !material;
      else if (kind === "start run") onRim++;
      else if (kind === "end run") onRim--;
    }
    if (material || onRim) continue;
    const [first, ...rest] = group;
    const distance = query.distance(first.at);
    if (!(distance > 0) || !Number.isFinite(distance))
      throw new RangeError("unrepresentable rim distance");
    const edges: [RimEdge<S>, ...Array<RimEdge<S>>] = [
      Object.freeze(first.edge),
      ...rest.map(({ edge }) => Object.freeze(edge)),
    ];
    return Object.freeze({
      distance,
      point: Object.freeze({
        ...query.at(first.at),
        edges: Object.freeze(edges),
      }),
    });
  }
  return undefined;
}
