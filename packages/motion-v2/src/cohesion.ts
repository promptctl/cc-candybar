import { inUnit, type Quantity } from "./description.js";
import type { GrainInteraction, GrainSample } from "./grain-interaction.js";
import { unitBearing } from "./source.js";
import {
  addRatios,
  components,
  exactSquareRoot,
  fraction,
  ratio,
  squaredLength,
  subtractRatios,
  type Ratio,
} from "./binary.js";

// These symbols cross installed copies of the public package just as flight
// identities and the existing interaction route do.
export const springLoad = Symbol.for("@promptctl/candymotion/spring-load");
export const springRoute = Symbol.for("@promptctl/candymotion/spring-route");
const spring = Symbol.for("@promptctl/candymotion/cohesion");

export interface CohesionOptions {
  readonly spacing?: Quantity<"m">;
  readonly reach?: Quantity<"m">;
  readonly pull?: Quantity<"N/m">;
  readonly push?: Quantity<"N/m">;
  readonly damping?: Quantity<"N s/m">;
}
export interface SpringLoad {
  readonly stiffness: number;
  readonly damping: number;
}
export interface SpringRoute {
  readonly scoped?: true;
  readonly from: ReadonlySet<symbol>;
  readonly to: ReadonlySet<symbol>;
  readonly load: (id: symbol, side: "from" | "to") => number;
  readonly coefficients: SpringLoad;
}
interface Spring {
  readonly spacing: number;
  readonly reach: number;
  readonly pull: number;
  readonly push: number;
  readonly damping: number;
}

function product([a, b]: Ratio, [c, d]: Ratio): Ratio {
  return [a * c, b * d];
}

// Keep the displacement, velocity differences, force and time on a common
// exact scale until each component of the payment is ready to be rounded.
function exactImpulse(
  dx: number,
  dy: number,
  first: GrainSample,
  second: GrainSample,
  law: Spring,
  milliseconds: number,
) {
  const scale = Math.max(Math.abs(dx), Math.abs(dy));
  const [ax, bx, gx] = components(first.at.x, second.at.x);
  const [ay, by, gy] = components(first.at.y, second.at.y);
  const common = gx > gy ? gx : gy;
  const [x, y, grid]: readonly [bigint, bigint, bigint] = scale
    ? [(bx - ax) * (common / gx), (by - ay) * (common / gy), common]
    : [1n, 0n, 1n];
  const squared = squaredLength(x, y);
  const root = exactSquareRoot(squared);
  // An exact length (including Pythagorean bearings) must stay exact when
  // subtracting the rest length. Otherwise scale by a power of two so the
  // normalization itself does not round the coordinates.
  const power = scale ? 2 ** Math.min(1023, Math.floor(Math.log2(scale))) : 1;
  const length: Ratio =
    root === undefined
      ? product(fraction(power), fraction(Math.hypot(dx / power, dy / power)))
      : [root, grid];
  const spacing = fraction(law.spacing);
  const stretchSquared = subtractRatios(
    [squared, grid * grid],
    product(spacing, spacing),
  );
  // Rationalizing d - spacing preserves a small real stretch even when the
  // rounded length equals the rest length.
  const sum = addRatios(length, spacing);
  const stretch = scale
    ? product(stretchSquared, [sum[1], sum[0]])
    : ([-spacing[0], spacing[1]] as const);
  const a = first.velocity,
    b = second.velocity;
  const [avx, bvx, sx] = components(a.xPerSecond, b.xPerSecond);
  const [avy, bvy, sy] = components(a.yPerSecond, b.yPerSecond);
  const dot: Ratio = [
    x * (bvx - avx) * sy + y * (bvy - avy) * sx,
    grid * sx * sy,
  ];
  const radial = product(dot, [length[1], length[0]]);
  const stiffness = stretch[0] < 0n ? law.push : law.pull;
  const force = addRatios(
    product(stretch, fraction(stiffness)),
    product(radial, fraction(law.damping)),
  );
  const allowed =
    (!law.pull && force[0] > 0n) || (!law.push && force[0] < 0n)
      ? ([0n, 1n] as const)
      : force;
  const payment = product(product(allowed, fraction(-milliseconds)), [
    1n,
    1000n,
  ]);
  const along = product(payment, [length[1], length[0]]);
  const component = (value: bigint) => {
    const [n, d] = product(along, [value, grid]);
    return ratio(n, d);
  };
  return { x: component(x), y: component(y) };
}

// The common path keeps ordinary springs inexpensive. Extreme magnitudes or
// cancellation go through the scaled calculation before any result is used.
function ordinary(n: number) {
  return n === 0 || (Math.abs(n) >= 1e-20 && Math.abs(n) <= 1e20);
}
function cancels(a: number, b: number) {
  return (
    a < 0 !== b < 0 &&
    Math.abs(a + b) <= 8 * Number.EPSILON * (Math.abs(a) + Math.abs(b))
  );
}
function exactDifference(a: number, b: number, difference: number) {
  const virtual = b - difference;
  return b - (difference + virtual) + (virtual - a) === 0;
}
export interface Cohesion {
  readonly [spring]: Spring;
}

export function captureCohesion(options: CohesionOptions): Cohesion {
  if (!options || typeof options !== "object")
    throw TypeError("expected cohesion options");
  const {
    spacing: spacingValue = { unit: "m", value: 1 },
    reach: reachValue = { unit: "m", value: 2 },
    pull: pullValue = { unit: "N/m", value: 4 },
    push: pushValue = { unit: "N/m", value: 4 },
    damping: dampingValue = { unit: "N s/m", value: 2 },
  } = options;
  const spacing = inUnit("m", spacingValue);
  const reach = inUnit("m", reachValue);
  const pull = inUnit("N/m", pullValue);
  const push = inUnit("N/m", pushValue);
  const damping = inUnit("N s/m", dampingValue);
  if (spacing <= 0 || reach <= spacing || pull < 0 || push < 0 || damping < 0)
    throw RangeError("invalid cohesion law");
  return Object.freeze({
    [spring]: Object.freeze({ spacing, reach, pull, push, damping }),
  });
}

// A spring's load remains relevant at zero force. The interaction carries it
// to the receiving life independently of the observable impulse.
export function springInteraction(cohesion: Cohesion): GrainInteraction {
  const law = cohesion[spring];
  const { spacing, reach, pull, push, damping } = law;
  const load = Object.freeze({
    stiffness: Math.max(pull, push),
    damping: pull || push ? damping : 0,
  });
  function impulse(
    first: GrainSample,
    second: GrainSample,
    step: { readonly value: number },
  ) {
    const dx = second.at.x - first.at.x,
      dy = second.at.y - first.at.y;
    if (!pull && !push) return undefined;
    const a = first.velocity,
      b = second.velocity;
    const d = Math.hypot(dx, dy);
    const safe =
      [dx, dy, d, spacing, pull, push, damping, step.value].every(ordinary) &&
      (!damping ||
        [a.xPerSecond, a.yPerSecond, b.xPerSecond, b.yPerSecond].every(
          ordinary,
        ));
    let payment: { x: number; y: number } | undefined;
    if (safe) {
      // Dot with the original displacement so a tangent remains tangent.
      const x = d ? dx : 1,
        y = d ? dy : 0;
      const vx = damping ? (b.xPerSecond - a.xPerSecond) * x : 0;
      const vy = damping ? (b.yPerSecond - a.yPerSecond) * y : 0;
      const speed = (vx + vy) / (d || 1);
      const spring = (d - spacing) * (d < spacing ? push : pull);
      const drag = damping * speed;
      const nearRest =
        Math.abs(d - spacing) <= 8 * Number.EPSILON * Math.max(d, spacing);
      const exactRest =
        !dx || !dy
          ? exactDifference(first.at.x, second.at.x, dx) &&
            exactDifference(first.at.y, second.at.y, dy)
          : false;
      if (
        (!nearRest || exactRest) &&
        !cancels(vx, vy) &&
        !cancels(spring, drag)
      ) {
        let force = spring + drag;
        if (!pull) force = Math.min(0, force);
        else if (!push) force = Math.max(0, force);
        const [nx, ny] = d ? unitBearing([dx, dy]) : [1, 0];
        const h = step.value / 1000;
        payment = { x: -nx * force * h, y: -ny * force * h };
      }
    }
    payment ??= exactImpulse(dx, dy, first, second, law, step.value);
    return {
      frame: "world" as const,
      unit: "N s" as const,
      ...payment,
    };
  }
  return Object.freeze({
    range: Object.freeze({ unit: "m" as const, value: reach }),
    impulse,
    [springLoad]: load,
  });
}
