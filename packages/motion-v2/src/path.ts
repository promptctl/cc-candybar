import {
  compareRatios,
  fraction,
  ratio,
  rootRatio,
  squaredLength,
  type Ratio,
} from "./binary.js";
import { inUnit, type Point, type Quantity } from "./description.js";
import { capturePoint } from "./geometry.js";
import { common, coordinates, pointAlong } from "./planar.js";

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
    readonly at: (distance: Ratio) => S;
  };
}

export interface Polyline<
  F extends Plane,
  I extends symbol = symbol,
> extends StationPath<PathSample<F, I>> {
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
  readonly [sampleStation]: StationPath<
    ClosedPathSample<F, I>,
    "closed"
  >[typeof sampleStation];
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
function sum([a, b]: Ratio, [c, d]: Ratio): Ratio {
  const scale = common(b, d);
  return [a * (scale / b) + c * (scale / d), scale];
}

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
    const point = Object.freeze(capturePoint(frame, at));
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
    const next = sum(prefix, length);
    const end = ratio(...next);
    if (!Number.isFinite(end) || end <= metres)
      throw RangeError("unrepresentable path station");
    const boundary = fraction(end);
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
  return {
    length: Object.freeze({ unit: "m" as const, value: metres }),
    period: Object.freeze(station),
    at(distance: Ratio) {
      let left = 0;
      let right = spans.length - 1;
      while (left < right) {
        const middle = Math.floor((left + right) / 2);
        if (compareRatios(distance, spans[middle]!.end) < 0) right = middle;
        else left = middle + 1;
      }
      const span = spans[left]!;
      return { at: place(span, distance), ...span.reading };
    },
  };
}

/** Measure travel along a supplied path in metres. An exact join uses its
 * outgoing span. The last point keeps its last incoming span. */
export function polyline<const F extends Plane, const K extends KnotsIn<F>>(
  frame: F,
  knots: K,
  metresPerUnit?: Scale<F>,
): Polyline<F, K[number]["id"]> {
  const path = pathLayout(frame, knots, metresPerUnit, false);
  const at = (distance: Ratio) => Object.freeze(path.at(distance));
  return Object.freeze({
    length: path.length,
    [sampleStation]: Object.freeze({
      kind: "open" as const,
      extent: path.period,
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
): ClosedPolyline<F, K[number]["id"]> {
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
