import type { RigidBody, Vector } from "@dimforge/rapier2d-compat";
import type { Vec } from "./contract.js";
import type { Acceleration } from "./solids.js";

/** A spring pulling a point on one body toward a target that may move. */
export interface Tether {
  /** The pulled point, in metres in the body's local frame. */
  readonly local: Vec;
  readonly target: Vector;
  readonly velocity: Vector;
  /** N/m */
  readonly stiffness: number;
  /** N s/m */
  readonly damping: number;
  /** Rest length in metres. */
  readonly length: number;
}

// [LAW:one-source-of-truth] Rapier's userForce() omits joint forces. Bound
// each spring's pull over the whole candidate step, with the constants
// Rapier solves. The ends move apart or together at most at their relative
// speed, spin included, so the stretch can grow by that drift whether or
// not the spring is damped. Where the ends can meet within the step, a
// compressed spring has no direction to project on, so its whole pull
// counts along both axes. A lever arm turns the body by at most the pull.
export function tetherAcceleration(
  body: RigidBody,
  radius: number,
  tethers: Iterable<Tether>,
  seconds: number,
): Acceleration {
  let ax = 0,
    ay = 0,
    turn = 0;
  const origin = body.translation(),
    angle = body.rotation(),
    centre = body.worldCom();
  const c = Math.cos(angle),
    s = Math.sin(angle);
  for (const {
    local: [x, y],
    target,
    velocity,
    stiffness,
    damping,
    length,
  } of tethers) {
    const anchor = {
      x: origin.x + c * x - s * y,
      y: origin.y + s * x + c * y,
    };
    const v = body.velocityAtPoint(anchor);
    const dx = target.x - anchor.x,
      dy = target.y - anchor.y;
    const distance = Math.hypot(dx, dy);
    const closing = Math.hypot(v.x - velocity.x, v.y - velocity.y);
    const drift = closing * seconds;
    const pull =
      stiffness * (Math.abs(distance - length) + drift) + damping * closing;
    if (!pull) continue;
    // A pull along a face cannot close a gap perpendicular to it.
    const apart = distance - drift;
    ax += apart > 0 ? Math.min(1, (Math.abs(dx) + drift) / apart) * pull : pull;
    ay += apart > 0 ? Math.min(1, (Math.abs(dy) + drift) / apart) * pull : pull;
    turn += Math.hypot(anchor.x - centre.x, anchor.y - centre.y) * pull;
  }
  const mass = body.mass();
  return {
    ax: ax / mass,
    ay: ay / mass,
    turn: turn && (turn * radius) / body.principalInertia(),
  };
}
