import { components, fraction, ratio } from "./binary.js";
import { inUnit, type Point, type Step } from "./description.js";
import { captureWorldPoint, type LocalFrame } from "./physical-point.js";
import { common, constructed, coordinates } from "./planar.js";
import type { Velocity } from "./placement.js";

export interface TranslatingBox<Id extends symbol = symbol> {
  readonly id: Id;
  readonly shape: {
    readonly kind: "box";
    readonly halfWidth: number;
    readonly halfHeight: number;
  };
  readonly at: Point<"world">;
  readonly velocity: Velocity;
}

interface Meeting<
  A extends symbol,
  B extends symbol,
  K extends "entry" | "touch",
> {
  readonly kind: K;
  readonly time: Step;
  readonly a: Point<LocalFrame<A>>;
  readonly b: Point<LocalFrame<B>>;
}

export type Encounter<A extends symbol, B extends symbol> =
  | { readonly kind: "miss" }
  | { readonly kind: "overlap" }
  | Meeting<A, B, "entry">
  | Meeting<A, B, "touch">;

type Time = readonly [numerator: bigint, denominator: bigint];

interface Axis {
  readonly offset: bigint;
  readonly speed: bigint;
  readonly a: bigint;
  readonly b: bigint;
}

type Span =
  | { readonly kind: "inside" | "edge" }
  | { readonly kind: "crosses"; readonly enter: Time; readonly leave: Time };

function capture<Id extends symbol>(box: TranslatingBox<Id>) {
  const id = box.id;
  const { kind, halfWidth, halfHeight } = box.shape;
  if (
    typeof id !== "symbol" ||
    kind !== "box" ||
    !Number.isFinite(halfWidth) ||
    !Number.isFinite(halfHeight) ||
    halfWidth <= 0 ||
    halfHeight <= 0
  )
    throw RangeError(
      "expected an identified box with positive finite half-extents",
    );
  const centre = coordinates(captureWorldPoint(box.at));
  const velocity = box.velocity;
  if (velocity.frame !== "world") throw RangeError("expected a world velocity");
  const { xPerSecond: vx, yPerSecond: vy } = velocity;
  if (!Number.isFinite(vx) || !Number.isFinite(vy))
    throw RangeError("expected finite velocity components");
  return {
    id,
    centre,
    half: components(halfWidth, halfHeight),
    speed: components(vx, vy),
  };
}

// [LAW:one-source-of-truth] Use one grid for relative placement, size and
// velocity. A subtraction of the displayed world positions can erase the gap.
function axes(a: ReturnType<typeof capture>, b: ReturnType<typeof capture>) {
  const [ap, bp, av, bv, ar, br] = [
    a.centre,
    b.centre,
    a.speed,
    b.speed,
    a.half,
    b.half,
  ] as const;
  const scale = common(
    common(ap[2], bp[2]),
    common(common(av[2], bv[2]), common(ar[2], br[2])),
  );
  function onAxis(i: 0 | 1): Axis {
    return {
      offset: bp[i] * (scale / bp[2]) - ap[i] * (scale / ap[2]),
      speed: bv[i] * (scale / bv[2]) - av[i] * (scale / av[2]),
      a: ar[i] * (scale / ar[2]),
      b: br[i] * (scale / br[2]),
    };
  }
  return { x: onAxis(0), y: onAxis(1), scale };
}

function span({ offset, speed, a, b }: Axis): Span | undefined {
  const near = a + b;
  if (speed === 0n) {
    const gap = offset < 0n ? -offset : offset;
    if (gap > near) return undefined;
    return { kind: gap === near ? "edge" : "inside" };
  }
  const sign = speed > 0n ? 1n : -1n;
  const start = sign * offset;
  const rate = sign * speed;
  return {
    kind: "crosses",
    enter: [-near - start, rate],
    leave: [near - start, rate],
  };
}

function compare([a, b]: Time, [c, d]: Time) {
  const order = a * d - c * b;
  return order < 0n ? -1 : order > 0n ? 1 : 0;
}

function initiallyInside(window: Span) {
  return (
    window.kind === "inside" ||
    (window.kind === "crosses" && window.enter[0] < 0n && window.leave[0] > 0n)
  );
}

function middle({ offset, speed, a, b }: Axis, [n, d]: Time) {
  const between = offset * d + speed * n;
  const low = between - b * d;
  const high = between + b * d;
  const half = a * d;
  const twice = (low > -half ? low : -half) + (high < half ? high : half);
  return [twice, twice - 2n * between] as const;
}

// [LAW:decomposition] Measure the declared trajectories. The caller owns
// any decision to attach, collect, or simply report the meeting.
export function firstEncounter<const A extends symbol, const B extends symbol>(
  first: TranslatingBox<A>,
  second: TranslatingBox<B>,
  horizon: Step,
): Encounter<A, B> {
  const ms = inUnit("simulation ms", horizon);
  if (ms < 0) throw RangeError("expected a nonnegative encounter duration");
  const [length, scale] = fraction(ms);
  const reach: Time = [length, 1000n * scale];
  const a = capture(first);
  const b = capture(second);
  const path = axes(a, b);
  const x = span(path.x);
  const y = span(path.y);
  if (!x || !y) return { kind: "miss" };
  if (initiallyInside(x) && initiallyInside(y)) return { kind: "overlap" };
  let at: Time = [0n, 1n];
  let until: Time | undefined;
  for (const window of [x, y]) {
    if (window.kind !== "crosses") continue;
    if (compare(window.enter, at) > 0) at = window.enter;
    if (!until || compare(window.leave, until) < 0) until = window.leave;
  }
  const order = until ? compare(at, until) : -1;
  if (order > 0 || compare(at, reach) > 0) return { kind: "miss" };
  const kind =
    order < 0 && x.kind !== "edge" && y.kind !== "edge" ? "entry" : "touch";
  const [ax, bx] = middle(path.x, at);
  const [ay, by] = middle(path.y, at);
  const basis = 2n * at[1] * path.scale;
  return Object.freeze({
    kind,
    time: Object.freeze({
      unit: "simulation ms",
      value: ratio(at[0] * 1000n, at[1]),
    }),
    a: constructed(Object.freeze({ local: a.id }), ax, ay, basis),
    b: constructed(Object.freeze({ local: b.id }), bx, by, basis),
  });
}
