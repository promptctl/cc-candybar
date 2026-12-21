import { add, difference, rotate, type Point } from "./geometry.js";

// [LAW:one-source-of-truth] All gravity-driven media use SI units.
export const gravity = 9.81;
export const restitution = 0.28;

export interface Kinematics {
  readonly center: Point;
  readonly velocity: Point;
  readonly angle: number;
  readonly spin: number;
}
export interface BodyState extends Kinematics {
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

// [LAW:one-source-of-truth] A grip, an exposed edge and a spring all
// sample the same point velocity, including the moment arm of a turn.
export function siteAt(state: Kinematics, local: Point) {
  const arm = rotate(local, state.angle);
  return {
    arm,
    point: add(state.center, arm),
    speed: {
      x: state.velocity.x - state.spin * arm.y,
      y: state.velocity.y + state.spin * arm.x,
    },
  };
}

export function loadAt(arm: Point, force: Point, turn = 0): Load {
  return { force, torque: arm.x * force.y - arm.y * force.x + turn };
}

function response(state: BodyState, spring: Spring): Load {
  const { arm, point, speed } = siteAt(state, spring.local);
  const delta = difference(spring.target(), point);
  const w = 2 * Math.PI * spring.frequency;
  const c = 2 * spring.damping * w;
  const force = {
    x: state.mass * (w * w * delta.x - c * speed.x),
    y: state.mass * (w * w * delta.y - c * speed.y),
  };
  const turn = spring.upright
    ? -state.inertia * (w * w * state.angle + c * state.spin)
    : 0;
  return loadAt(arm, force, turn);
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
  return reduceLoads(Array.from(springs, (spring) => response(state, spring)));
}
export const noLoad: Load = Object.freeze({
  force: Object.freeze({ x: 0, y: 0 }),
  torque: 0,
});
export function reduceLoads(loads: readonly Load[]): Load {
  if (!loads.length) return noLoad;
  if (loads.length === 1) return loads[0]!;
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
function springRate(state: BodyState, springs: ReadonlySet<Spring>) {
  if (!springs.size) return 0;
  const k: number[] = [],
    c: number[] = [];
  for (const { local, frequency, damping } of springs) {
    const factor =
      1 + (state.mass * (local.x ** 2 + local.y ** 2)) / state.inertia;
    const w = 2 * Math.PI * frequency;
    k.push(factor * w * w);
    c.push(factor * 2 * damping * w);
  }
  return Math.max(Math.sqrt(sum(k)), sum(c));
}

// [LAW:single-enforcer] Even a field without rigid riders has a Courant
// limit. Add the largest spring rate before rounding to whole intervals.
export function subdivisions(
  sites: ReadonlyArray<{ state: BodyState; springs: ReadonlySet<Spring> }>,
  seconds: number,
  exchangeRate: number,
) {
  let fastest = 0;
  for (const { state, springs } of sites)
    fastest = Math.max(fastest, springRate(state, springs));
  const count = Math.max(1, Math.ceil(seconds * (fastest + exchangeRate)));
  if (!Number.isSafeInteger(count)) throw Error("Invalid coupled step rate");
  return count;
}
