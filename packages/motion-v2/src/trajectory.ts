import { worldComponents, type WorldVector } from "./description.js";
import { addRatios, components, fraction, ratio } from "./binary.js";
import type { AccelerationComponents } from "./grain-acceleration.js";

export type Acceleration = WorldVector<"m/s²">;

// World metres and seconds. A sampled row is borrowed until the next call.
export interface FlightLaw {
  readonly accelerates: boolean;
  readonly sample: (
    seconds: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
  ) => {
    readonly x: number;
    readonly y: number;
    readonly vx: number;
    readonly vy: number;
  };
}

export interface AcceleratedFlightLaw extends FlightLaw {
  readonly acceleratedSample: (
    seconds: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
    ax: number,
    ay: number,
  ) => ReturnType<FlightLaw["sample"]>;
}

interface Components {
  readonly x: number;
  readonly y: number;
}
const ballisticMotion = Symbol.for("@promptctl/candymotion/ballistic-motion");
const ballisticTerms = Symbol.for("@promptctl/candymotion/ballistic-terms");
type Terms = readonly [AccelerationComponents, AccelerationComponents];
type PreciseSample = (
  t: number,
  x: number,
  y: number,
  vx: number,
  vy: number,
  terms: Terms,
) => ReturnType<FlightLaw["sample"]>;
interface PreciseMethod {
  readonly owner: AcceleratedFlightLaw["acceleratedSample"];
  readonly sample: PreciseSample;
}
export interface Trajectory extends FlightLaw {
  readonly acceptsAcceleration: boolean;
  readonly constantAcceleration?: () => Components;
  readonly sample: (
    seconds: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
    field?: AccelerationComponents,
  ) => ReturnType<FlightLaw["sample"]>;
}

export function ballistic(acceleration: Acceleration): AcceleratedFlightLaw {
  const [ax, ay] = worldComponents("m/s²", acceleration);
  const row = { x: 0, y: 0, vx: 0, vy: 0 };
  function cancels(sum: number, left: number, right: number) {
    return Math.abs(sum) < Math.max(Math.abs(left), Math.abs(right)) / 2;
  }
  function subnormal(product: number, left: number, right: number) {
    return left !== 0 && right !== 0 && Math.abs(product) < 2 ** -1022;
  }
  function move(
    axis: "x" | "y",
    speed: "vx" | "vy",
    t: number,
    x: number,
    v: number,
    base: number,
    field: number,
    terms?: readonly [number, number],
  ) {
    const acceleration = base + field;
    const change = acceleration * t;
    const halfChange = change / 2;
    const mean = v + halfChange;
    const distance = t * mean;
    const position = x + distance;
    const velocity = v + change;
    if (
      !terms &&
      Number.isFinite(position) &&
      Number.isFinite(velocity) &&
      !cancels(velocity, v, change) &&
      !cancels(mean, v, halfChange) &&
      !cancels(position, x, distance) &&
      !subnormal(halfChange, acceleration, t) &&
      !subnormal(distance, mean, t)
    ) {
      row[axis] = position;
      row[speed] = velocity;
      return;
    }
    // The acceleration sum or change in velocity may exceed binary64
    // even when both final readings can be represented. Cancellation can
    // also make a discarded low term observable in either reading.
    const [p, u, readingScale] = components(x, v);
    const [a, b, accelerationScale] = terms
      ? (() => {
          const [n, d] = addRatios(fraction(terms[0]), fraction(terms[1]));
          const [a, , scale] = components(base, 0);
          return [a * d, n * scale, scale * d] as const;
        })()
      : components(base, field);
    const [seconds, timeScale] = fraction(t);
    const stepScale = timeScale * accelerationScale;
    const prior = u * stepScale;
    const next = prior + (a + b) * seconds * readingScale;
    const twiceTimeScale = 2n * timeScale;
    row[axis] = ratio(
      p * stepScale * twiceTimeScale + seconds * (prior + next),
      readingScale * stepScale * twiceTimeScale,
    );
    row[speed] = ratio(next, readingScale * stepScale);
  }
  function advance(
    t: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
    fx: number,
    fy: number,
    terms?: Terms,
  ) {
    move("x", "vx", t, x, vx, ax, fx, terms && [terms[0].x, terms[1].x]);
    move("y", "vy", t, y, vy, ay, fy, terms && [terms[0].y, terms[1].y]);
    return row;
  }
  const law: AcceleratedFlightLaw = {
    accelerates: ax !== 0 || ay !== 0,
    sample(t, x, y, vx, vy) {
      return advance(t, x, y, vx, vy, 0, 0);
    },
    acceleratedSample(t, x, y, vx, vy, fx, fy, terms?: Terms) {
      return advance(t, x, y, vx, vy, fx, fy, terms);
    },
  };
  Object.defineProperty(law, ballisticMotion, {
    value: Object.freeze({
      ax,
      ay,
      sample: law.sample,
      accelerated: law.acceleratedSample,
    }),
  });
  // The built-in method alone opts into exact sampling of independent terms.
  // A custom law keeps the public seven-argument call, including its receiver.
  const precise: PreciseSample = (t, x, y, vx, vy, terms) =>
    advance(t, x, y, vx, vy, 0, 0, terms);
  Object.defineProperty(law.acceleratedSample, ballisticTerms, {
    value: Object.freeze({ owner: law.acceleratedSample, sample: precise }),
  });
  return law;
}

function issuedBallistic(
  policy: FlightLaw,
  sample: FlightLaw["sample"],
  accelerated?: AcceleratedFlightLaw["acceleratedSample"],
) {
  const motion = Object.getOwnPropertyDescriptor(policy, ballisticMotion)
    ?.value as
    | {
        ax: number;
        ay: number;
        sample: FlightLaw["sample"];
        accelerated: AcceleratedFlightLaw["acceleratedSample"];
      }
    | undefined;
  return motion &&
    motion.sample === sample &&
    (!accelerated || motion.accelerated === accelerated)
    ? motion
    : undefined;
}

// Ordinary trajectories may be supplied by a provider. Inspect the extra
// contract only when a contact solver actually requests a parabolic path.
function constantMotion(
  policy: FlightLaw,
  sample: FlightLaw["sample"],
  accelerated?: AcceleratedFlightLaw["acceleratedSample"],
) {
  return () => {
    const motion = issuedBallistic(policy, sample, accelerated);
    if (!motion)
      throw RangeError("disc contact requires a ballistic trajectory");
    return { x: motion.ax, y: motion.ay };
  };
}

export function acceleratedTrajectory(
  policy: AcceleratedFlightLaw,
): Trajectory {
  const { accelerates, sample, original } = capturePolicy(policy);
  const accelerated = policy.acceleratedSample;
  if (typeof accelerated !== "function")
    throw Error("expected an acceleration-aware trajectory");
  const withField = accelerated.bind(policy);
  let precise: PreciseSample | null | undefined;
  return {
    accelerates,
    acceptsAcceleration: true,
    constantAcceleration: constantMotion(policy, original, accelerated),
    sample(t, x, y, vx, vy, field) {
      if (field?.terms) {
        if (precise === undefined) {
          // Precision is an optional capability of the built-in law. A custom
          // provider retains its seven-argument call and its own semantics.
          try {
            const method = Object.getOwnPropertyDescriptor(
              accelerated,
              ballisticTerms,
            )?.value as PreciseMethod | undefined;
            precise = method?.owner === accelerated ? method.sample : null;
          } catch {
            precise = null;
          }
        }
        if (precise) return precise(t, x, y, vx, vy, field.terms);
        if (!Number.isFinite(field.x) || !Number.isFinite(field.y))
          throw RangeError(
            "unrepresentable acceleration for a custom trajectory",
          );
      }
      return field
        ? withField(t, x, y, vx, vy, field.x, field.y)
        : sample(t, x, y, vx, vy);
    },
  };
}
function capturePolicy(
  policy: FlightLaw,
): FlightLaw & { readonly original: FlightLaw["sample"] } {
  const { accelerates, sample } = policy;
  if (typeof accelerates !== "boolean" || typeof sample !== "function")
    throw Error("invalid trajectory");
  return { accelerates, sample: sample.bind(policy), original: sample };
}
export function trajectory(policy: FlightLaw): Trajectory {
  const { accelerates, sample, original } = capturePolicy(policy);
  return {
    accelerates,
    acceptsAcceleration: false,
    constantAcceleration: constantMotion(policy, original),
    sample(t, x, y, vx, vy, field) {
      if (field) throw Error("trajectory does not accept acceleration");
      return sample(t, x, y, vx, vy);
    },
  };
}
