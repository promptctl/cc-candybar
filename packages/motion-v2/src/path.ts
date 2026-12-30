import {
  fraction,
  ratio,
  rootRatio,
  squaredLength,
  type Ratio,
} from "./binary.js";
import { inUnit, type Point, type Quantity } from "./description.js";
import { capture, common, coordinates, linearCombination } from "./planar.js";

type Plane = symbol | "world";
type Tangent = readonly [x: number, y: number];

export interface PathKnot<F extends Plane, I extends symbol = symbol> {
  readonly id: I;
  readonly at: Point<F>;
}

export interface PathSample<F extends Plane, I extends symbol = symbol> {
  readonly at: Point<F>;
  readonly tangent: Tangent;
  readonly span: { readonly from: I; readonly to: I };
}

export interface Polyline<F extends Plane, I extends symbol = symbol> {
  readonly length: Quantity<"m">;
  readonly sample: (distance: Quantity<"m">) => PathSample<F, I>;
}

interface Span<F extends Plane, I extends symbol> {
  readonly prefix: Ratio;
  readonly length: Ratio;
  readonly start: number;
  readonly end: number;
  readonly from: Point<F>;
  readonly to: Point<F>;
  readonly reading: Omit<PathSample<F, I>, "at">;
}

const zero = [0n, 1n] as const;
function sum([a, b]: Ratio, [c, d]: Ratio): Ratio {
  const scale = common(b, d);
  return [a * (scale / b) + c * (scale / d), scale];
}

function extent(a: Point<Plane>, b: Point<Plane>, [m, n]: Ratio) {
  const [ax, ay, az] = coordinates(a);
  const [bx, by, bz] = coordinates(b);
  const scale = common(az, bz);
  const x = bx * (scale / bz) - ax * (scale / az);
  const y = by * (scale / bz) - ay * (scale / az);
  const square = squaredLength(x, y);
  if (!square) return undefined;
  const length = rootRatio(square * m * m, (scale * n) ** 2n);
  const unit = (axis: bigint) => {
    const magnitude = rootRatio(axis ** 2n, square);
    return axis < 0n ? -magnitude : magnitude;
  };
  return { length, tangent: Object.freeze([unit(x), unit(y)] as const) };
}

function position<F extends Plane, I extends symbol>(
  frame: F,
  span: Span<F, I>,
  distance: number,
) {
  if (distance === span.start) return span.from;
  if (distance === span.end) return span.to;

  // A displayed station selects the authored knot. Travel between knots
  // uses the actual measured span and its exact cumulative prefix.
  const [a, b] = fraction(distance);
  const [c, d] = span.prefix;
  const [x, y] = span.length;
  const into = (a * d - b * c) * y;
  const whole = b * d * x;
  return linearCombination(frame, span.from, [whole - into, whole], span.to, [
    into,
    whole,
  ]);
}

/** Measure travel along a supplied path in metres. An exact join uses its
 * outgoing span. The last point keeps its last incoming span. */
export function polyline<const F extends Plane, const I extends symbol>(
  frame: F,
  knots: ReadonlyArray<PathKnot<NoInfer<F>, I>>,
  metresPerUnit = 1,
): Polyline<F, I> {
  if (typeof frame !== "symbol" && frame !== "world")
    throw RangeError("expected a planar frame");
  if (!Number.isFinite(metresPerUnit) || metresPerUnit <= 0)
    throw RangeError("expected positive metres per unit");
  const factor = fraction(metresPerUnit);
  const names = new Set<I>();
  const spans: Array<Span<F, I>> = [];
  let from: PathKnot<F, I> | undefined;
  let prefix: Ratio = zero;
  let start = 0;

  for (let i = 0; i < knots.length; i++) {
    const knot = knots[i];
    if (!knot) throw RangeError("expected an ordered path knot");
    const { id, at } = knot;
    if (typeof id !== "symbol" || names.has(id))
      throw RangeError("expected a distinct path knot name");
    names.add(id);
    if (at.frame !== frame) throw RangeError("point belongs to another frame");
    const to = { id, at: Object.freeze(capture(frame, at)) };
    if (from) {
      const span = extent(from.at, to.at, factor);
      if (!span) continue;
      if (!Number.isFinite(span.length) || span.length <= 0)
        throw RangeError("unrepresentable path span");
      const length = fraction(span.length);
      const next = sum(prefix, length);
      const end = ratio(...next);
      if (!Number.isFinite(end) || end <= start)
        throw RangeError("unrepresentable path station");
      spans.push({
        prefix,
        length,
        start,
        end,
        from: from.at,
        to: to.at,
        reading: {
          tangent: span.tangent,
          span: Object.freeze({ from: from.id, to: to.id }),
        },
      });
      prefix = next;
      start = end;
    }
    from = to;
  }
  const last = spans.at(-1);
  if (!last) throw RangeError("expected a nonempty path span");
  return Object.freeze({
    length: Object.freeze({ unit: "m" as const, value: last.end }),
    sample(distance: Quantity<"m">) {
      const metres = inUnit("m", distance);
      if (metres < 0 || metres > last.end)
        throw RangeError("distance outside the path");
      let left = 0;
      let right = spans.length - 1;
      while (left < right) {
        const middle = Math.floor((left + right) / 2);
        if (metres < spans[middle]!.end) right = middle;
        else left = middle + 1;
      }
      const span = spans[left]!;
      return Object.freeze({
        at: position(frame, span, metres),
        ...span.reading,
      });
    },
  });
}
