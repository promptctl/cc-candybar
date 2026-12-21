import { difference, rotate, type Point } from "./geometry.js";

export interface BodyState {
  readonly center: Point;
  readonly velocity: Point;
  readonly angle: number;
  readonly spin: number;
  readonly mass: number;
  readonly inertia: number;
}

export interface Spring {
  // Anchor in body coordinates. Only the support moves on a refit.
  readonly local: Point;
  readonly target: () => Point;
  readonly frequency: number;
  readonly damping: number;
  readonly upright: boolean;
}

export interface Load {
  readonly force: Point;
  readonly torque: number;
}

// [LAW:one-source-of-truth] A grip and an ordinary follow spring read
// the same point velocity. Their lever arms determine the torque.
function response(state: BodyState, spring: Spring): Load {
  const arm = rotate(spring.local, state.angle);
  const point = { x: state.center.x + arm.x, y: state.center.y + arm.y };
  const delta = difference(spring.target(), point);
  const speed = {
    x: state.velocity.x - state.spin * arm.y,
    y: state.velocity.y + state.spin * arm.x,
  };
  const w = 2 * Math.PI * spring.frequency;
  const c = 2 * spring.damping * w;
  const force = {
    x: state.mass * (w * w * delta.x - c * speed.x),
    y: state.mass * (w * w * delta.y - c * speed.y),
  };
  const turn = spring.upright
    ? -state.inertia * (w * w * state.angle + c * state.spin)
    : 0;
  return { force, torque: arm.x * force.y - arm.y * force.x + turn };
}

// [LAW:composability] A fixed reduction order keeps the floating-point
// total independent of which spring the author attached first.
function sum(terms: number[]) {
  return terms.sort((a, b) => a - b).reduce((a, b) => a + b, 0);
}

// [LAW:dataflow-not-control-flow] No force observes another contributor's
// partial velocity change.
export function combinedLoad(
  state: BodyState,
  springs: ReadonlySet<Spring>,
): Load {
  const loads = Array.from(springs, (spring) => response(state, spring));
  return {
    force: {
      x: sum(loads.map((l) => l.force.x)),
      y: sum(loads.map((l) => l.force.y)),
    },
    torque: sum(loads.map((l) => l.torque)),
  };
}

// [LAW:single-enforcer] Bound the assembled spring and damping rates.
// Off-center forces accelerate the site by translation AND rotation.
export function subdivisions(
  state: BodyState,
  springs: ReadonlySet<Spring>,
  seconds: number,
) {
  const k: number[] = [],
    c: number[] = [];
  for (const { local, frequency, damping } of springs) {
    const factor =
      1 + (state.mass * (local.x ** 2 + local.y ** 2)) / state.inertia;
    const w = 2 * Math.PI * frequency;
    k.push(factor * w * w);
    c.push(factor * 2 * damping * w);
  }
  return Math.max(1, Math.ceil(seconds * Math.max(Math.sqrt(sum(k)), sum(c))));
}
