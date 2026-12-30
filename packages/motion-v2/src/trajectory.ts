import { worldComponents, type WorldVector } from "./description.js";
import { components, fraction, ratio } from "./binary.js";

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
export interface Trajectory extends FlightLaw {
  readonly sample: (
    seconds: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
    field?: Components,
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
  ) {
    const acceleration = base + field;
    const change = acceleration * t;
    const halfChange = change / 2;
    const mean = v + halfChange;
    const distance = t * mean;
    const position = x + distance;
    const velocity = v + change;
    if (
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
    const [a, b, accelerationScale] = components(base, field);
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
  ) {
    move("x", "vx", t, x, vx, ax, fx);
    move("y", "vy", t, y, vy, ay, fy);
    return row;
  }
  return {
    accelerates: ax !== 0 || ay !== 0,
    sample(t, x, y, vx, vy) {
      return advance(t, x, y, vx, vy, 0, 0);
    },
    acceleratedSample(t, x, y, vx, vy, fx, fy) {
      return advance(t, x, y, vx, vy, fx, fy);
    },
  };
}

export function acceleratedTrajectory(
  policy: AcceleratedFlightLaw,
): Trajectory {
  const { accelerates, sample } = capturePolicy(policy);
  const accelerated = policy.acceleratedSample;
  if (typeof accelerated !== "function")
    throw Error("expected an acceleration-aware trajectory");
  const withField = accelerated.bind(policy);
  return {
    accelerates,
    sample(t, x, y, vx, vy, field) {
      return field
        ? withField(t, x, y, vx, vy, field.x, field.y)
        : sample(t, x, y, vx, vy);
    },
  };
}
function capturePolicy(policy: FlightLaw): FlightLaw {
  const { accelerates, sample } = policy;
  if (typeof accelerates !== "boolean" || typeof sample !== "function")
    throw Error("invalid trajectory");
  return { accelerates, sample: sample.bind(policy) };
}
export function trajectory(policy: FlightLaw): Trajectory {
  const { accelerates, sample } = capturePolicy(policy);
  return {
    accelerates,
    sample(t, x, y, vx, vy, field) {
      if (field) throw Error("trajectory does not accept acceleration");
      return sample(t, x, y, vx, vy);
    },
  };
}
