import {
  addRatios,
  common,
  compareRatios,
  fraction,
  ratio,
  rootRatio,
  squaredLength,
  subtractRatios,
  type Ratio,
} from "./binary.js";
import { inUnit, type Point, type Quantity } from "./description.js";
import { capturePoint } from "./geometry.js";
import { coordinates, pointAlong } from "./planar.js";

type Plane = symbol | "world";
type Tangent = readonly [x: number, y: number];
type Coordinates = ReturnType<typeof coordinates>;
type KnotsIn<F extends Plane> = ReadonlyArray<PathKnot<NoInfer<F>>>;
type Scale<F extends Plane> = NoInfer<F extends "world" ? 1 : number>;

export interface PathKnot<F extends Plane, I extends symbol = symbol> {
  readonly id: I;
  readonly at: Point<F>;
}

export interface PathSample<F extends Plane, I extends symbol = symbol> {
  readonly at: Point<F>;
  readonly tangent: Tangent;
  readonly span: { readonly from: I; readonly to: I };
}

// A precise placement consumer must be able to select the span before
// formatting a station for display.
export const sampleStation = Symbol.for("@promptctl/candymotion/path-station");
export type PathKind = "open" | "closed";
export interface StationPath<S, K extends PathKind = PathKind> {
  readonly length: Quantity<"m">;
  readonly [sampleStation]: {
    readonly kind: K;
    readonly extent: Ratio;
    /** End of the continuous straight run containing this station, in path
     * metres. The endpoint may be shared with the following run. */
    readonly straightUntil?: (distance: Ratio) => Ratio;
    readonly at: (distance: Ratio) => S;
  };
}

// A collection of ordered paths may have gaps. Only their measured lengths
// enter the station grid; an exact join belongs to the outgoing path.
export function centredSampler<S>(
  paths: ReadonlyArray<StationPath<S, "open">>,
  validate?: (sample: S) => void,
  useStraightRuns = false,
) {
  let extent: Ratio = [0n, 1n];
  const spans: Array<{
    readonly start: Ratio;
    readonly end: Ratio;
    readonly straightUntil:
      | ((distance: Ratio) => Ratio | undefined)
      | undefined;
    readonly at: (distance: Ratio) => S;
  }> = [];
  for (const path of paths) {
    const sampler = path[sampleStation];
    if (!sampler) throw RangeError("expected a nonempty open path");
    const kind = sampler.kind;
    const borrowedLength = sampler.extent;
    // Providers may reuse their ratio when another member is read or called.
    const length: Ratio = [borrowedLength[0], borrowedLength[1]];
    if (kind !== "open" || length[0] <= 0n)
      throw RangeError("expected a nonempty open path");
    // A provider can implement at as a method with private state. Keep its
    // receiver for validation and later samples, and read it only once.
    const at = sampler.at.bind(sampler);
    validate?.(at(zero));
    let until: ((distance: Ratio) => Ratio) | undefined;
    let checked = false;
    // Ordinary sampling does not need the optional search capability.
    const straightUntil = useStraightRuns
      ? (distance: Ratio) => {
          if (!checked) {
            const method =
              "straightUntil" in sampler ? sampler.straightUntil : undefined;
            until = method?.bind(sampler);
            checked = true;
          }
          return until?.(distance);
        }
      : undefined;
    const start = extent;
    extent = addRatios(start, length);
    spans.push({ start, end: extent, straightUntil, at });
  }
  if (!spans.length) throw RangeError("expected at least one path");
  function locate(ordinal: number, count: number) {
    if (
      !Number.isSafeInteger(count) ||
      !Number.isSafeInteger(ordinal) ||
      ordinal < 0 ||
      ordinal >= count
    )
      throw RangeError("expected an ordinal in a nonempty burst");
    const station: Ratio = [
      extent[0] * (2n * BigInt(ordinal) + 1n),
      extent[1] * 2n * BigInt(count),
    ];
    let left = 0,
      right = spans.length - 1;
    while (left < right) {
      const middle = Math.floor((left + right) / 2);
      if (compareRatios(station, spans[middle]!.end) < 0) right = middle;
      else left = middle + 1;
    }
    const span = spans[left]!;
    const distance = subtractRatios(station, span.start);
    const sample = span.at(distance);
    return {
      sample,
      // Ask for a run boundary only when a blocked site warrants a search.
      // Its caller has already captured the sample, which may be reused by
      // the provider during this query.
      last(minimum: number) {
        function before(endOfRun: Ratio) {
          const [end, endScale] = endOfRun;
          const [length, lengthScale] = extent;
          const unit = length * endScale;
          const limit = 2n * BigInt(count) * end * lengthScale;
          return Number((limit - unit - 1n) / (2n * unit));
        }
        // A short path cannot benefit from a straight-run search, even when
        // many later ordinals belong to other paths.
        if (before(span.end) - ordinal <= minimum) return undefined;
        const until = span.straightUntil?.(distance);
        if (!until) return undefined;
        if (
          compareRatios(until, distance) <= 0 ||
          compareRatios(until, subtractRatios(span.end, span.start)) > 0
        )
          throw RangeError("invalid straight run boundary");
        // A repeated segment cannot certify the intervening stations.
        return before(addRatios(span.start, until));
      },
    };
  }
  return Object.assign(
    (ordinal: number, count: number) => locate(ordinal, count).sample,
    { locate },
  );
}

/** Sample the centres of equal length portions of ordered open paths. Gaps
 * between paths contribute no length; an exact join uses the outgoing path. */
export function centredSites<
  const P extends ReadonlyArray<StationPath<unknown, "open">>,
>(
  paths: P,
  count: number,
): Iterable<ReturnType<P[number][typeof sampleStation]["at"]>> {
  if (!Number.isSafeInteger(count) || count < 0)
    throw RangeError("expected a nonnegative whole site count");
  const sample = centredSampler(paths);
  return Object.freeze({
    *[Symbol.iterator]() {
      for (let ordinal = 0; ordinal < count; ordinal++)
        yield sample(ordinal, count) as ReturnType<
          P[number][typeof sampleStation]["at"]
        >;
    },
  });
}

export interface Polyline<F extends Plane, I extends symbol = symbol> {
  readonly length: Quantity<"m">;
  readonly sample: (distance: Quantity<"m">) => PathSample<F, I>;
}

interface CapturedKnot<F extends Plane, I extends symbol> extends PathKnot<
  F,
  I
> {
  readonly local: Coordinates;
}

export interface ClosedPathSample<
  F extends Plane,
  I extends symbol = symbol,
> extends PathSample<F, I> {
  readonly left: Tangent;
}

export interface ClosedPolyline<
  F extends Plane,
  I extends symbol = symbol,
> extends Polyline<F, I> {
  readonly sample: (distance: Quantity<"m">) => ClosedPathSample<F, I>;
}

interface Span<F extends Plane, I extends symbol> {
  readonly prefix: Ratio;
  readonly length: Ratio;
  readonly start: Ratio;
  readonly end: Ratio;
  readonly from: Point<F>;
  readonly to: Point<F>;
  readonly reading: Omit<PathSample<F, I>, "at">;
}

const zero = [0n, 1n] as const;
function samePlace([x, y, z]: Coordinates, [a, b, c]: Coordinates) {
  return x * c === a * z && y * c === b * z;
}

function extent(
  [ax, ay, az]: Coordinates,
  [bx, by, bz]: Coordinates,
  [m, n]: Ratio,
) {
  const scale = common(az, bz);
  const x = bx * (scale / bz) - ax * (scale / az);
  const y = by * (scale / bz) - ay * (scale / az);
  const square = squaredLength(x, y);
  const length = rootRatio(square * m * m, (scale * n) ** 2n);
  const unit = (axis: bigint) => {
    const magnitude = rootRatio(axis ** 2n, square);
    return axis < 0n ? -magnitude : magnitude;
  };
  return { length, tangent: Object.freeze([unit(x), unit(y)] as const) };
}

function place<F extends Plane, I extends symbol>(
  span: Span<F, I>,
  distance: Ratio,
) {
  if (compareRatios(distance, span.start) === 0) return span.from;
  if (compareRatios(distance, span.end) === 0) return span.to;

  // A displayed station selects the authored knot. Travel between knots
  // uses the actual measured span and its exact cumulative prefix. A
  // wrapped phase within an endpoint's rounding interval keeps its span.
  const [a, b] = distance;
  const [c, d] = span.prefix;
  const [x, y] = span.length;
  return pointAlong(span.from, span.to, [(a * d - b * c) * y, b * d * x]);
}

function* captureKnots<const F extends Plane, const K extends KnotsIn<F>>(
  frame: F,
  knots: K,
): IterableIterator<CapturedKnot<F, K[number]["id"]>> {
  const names = new Set<K[number]["id"]>();
  let previous: Coordinates | undefined;
  for (let i = 0, count = knots.length; i < count; i++) {
    const knot: K[number] | undefined = knots[i];
    if (!knot) throw RangeError("expected an ordered path knot");
    const { id, at } = knot;
    if (typeof id !== "symbol" || names.has(id))
      throw RangeError("expected a distinct path knot name");
    names.add(id);
    const point = capturePoint(frame, at);
    const local = coordinates(point);
    if (previous && samePlace(previous, local)) continue;
    previous = local;
    yield { id, at: point, local };
  }
}

// The authored traversal and the seam determine the spans. Distance
// measurement can consume these in order without retaining the knot list.
function* pathSections<const F extends Plane, const K extends KnotsIn<F>>(
  frame: F,
  knots: K,
  closed: boolean,
) {
  const rows = captureKnots(frame, knots);
  const opening = rows.next();
  const following = rows.next();
  if (opening.done || following.done)
    throw RangeError("expected a nonempty path span");
  const first = opening.value;
  let from = first;
  let to = following.value;
  for (const after of rows) {
    yield { from, to };
    from = to;
    to = after;
  }
  if (closed && samePlace(first.local, to.local)) {
    yield { from, to: first };
    return;
  }
  yield { from, to };
  if (closed) yield { from: to, to: first };
}

function pathLayout<const F extends Plane, const K extends KnotsIn<F>>(
  frame: F,
  knots: K,
  metresPerUnit: Scale<F> | undefined,
  closed: boolean,
) {
  type I = K[number]["id"];
  if (typeof frame !== "symbol" && frame !== "world")
    throw RangeError("expected a planar frame");
  const scale = metresPerUnit === undefined ? 1 : metresPerUnit;
  if (!Number.isFinite(scale) || scale <= 0)
    throw RangeError("expected positive metres per unit");
  if (frame === "world" && scale !== 1)
    throw RangeError("world coordinates already use metres");
  const factor = fraction(scale);
  const spans: Array<Span<F, I>> = [];
  let prefix: Ratio = zero;
  let station: Ratio = zero;
  let metres = 0;
  for (const { from, to } of pathSections(frame, knots, closed)) {
    const measured = extent(from.local, to.local, factor);
    if (!Number.isFinite(measured.length) || measured.length <= 0)
      throw RangeError("unrepresentable path span");
    const length = fraction(measured.length);
    const next = addRatios(prefix, length);
    const end = ratio(...next);
    if (!Number.isFinite(end) || end <= metres)
      throw RangeError("unrepresentable path station");
    const boundary = Object.freeze(fraction(end));
    spans.push({
      prefix,
      length,
      start: station,
      end: boundary,
      from: from.at,
      to: to.at,
      reading: {
        tangent: measured.tangent,
        span: Object.freeze({ from: from.id, to: to.id }),
      },
    });
    prefix = next;
    station = boundary;
    metres = end;
  }
  function sectionAt(distance: Ratio) {
    let left = 0;
    let right = spans.length - 1;
    while (left < right) {
      const middle = Math.floor((left + right) / 2);
      if (compareRatios(distance, spans[middle]!.end) < 0) right = middle;
      else left = middle + 1;
    }
    return spans[left]!;
  }
  return {
    length: Object.freeze({ unit: "m" as const, value: metres }),
    period: Object.freeze(station),
    at(distance: Ratio) {
      const span = sectionAt(distance);
      return { at: place(span, distance), ...span.reading };
    },
    straightUntil: (distance: Ratio) => sectionAt(distance).end,
  };
}

/** Measure travel along a supplied path in metres. An exact join uses its
 * outgoing span. The last point keeps its last incoming span. */
export function polyline<const F extends Plane, const K extends KnotsIn<F>>(
  frame: F,
  knots: K,
  metresPerUnit?: Scale<F>,
): Polyline<F, K[number]["id"]> &
  StationPath<PathSample<F, K[number]["id"]>, "open"> {
  const path = pathLayout(frame, knots, metresPerUnit, false);
  const at = (distance: Ratio) => Object.freeze(path.at(distance));
  return Object.freeze({
    length: path.length,
    [sampleStation]: Object.freeze({
      kind: "open" as const,
      extent: path.period,
      straightUntil: path.straightUntil,
      at,
    }),
    sample(distance: Quantity<"m">) {
      const metres = inUnit("m", distance);
      if (metres < 0 || metres > path.length.value)
        throw RangeError("distance outside the path");
      return at(fraction(metres));
    },
  });
}

function wrap([distance, scale]: Ratio, [length, unit]: Ratio): Ratio {
  const lap = scale * length;
  const remainder = (distance * unit) % lap;
  return [remainder < 0n ? remainder + lap : remainder, scale * unit];
}

/** Follow one periodic path. The first authored knot defines the seam. */
export function closedPolyline<
  const F extends Plane,
  const K extends KnotsIn<F>,
>(
  frame: F,
  knots: K,
  metresPerUnit?: Scale<F>,
): ClosedPolyline<F, K[number]["id"]> &
  StationPath<ClosedPathSample<F, K[number]["id"]>, "closed"> {
  const path = pathLayout(frame, knots, metresPerUnit, true);
  const at = (phase: Ratio) => {
    const point = path.at(phase);
    const [x, y] = point.tangent;
    return Object.freeze({
      ...point,
      left: Object.freeze([y ? -y : 0, x] as const),
    });
  };
  return Object.freeze({
    length: path.length,
    [sampleStation]: Object.freeze({
      kind: "closed" as const,
      extent: path.period,
      at,
    }),
    sample(distance: Quantity<"m">) {
      return at(wrap(fraction(inUnit("m", distance)), path.period));
    },
  });
}
