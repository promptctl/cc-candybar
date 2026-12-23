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
// each spring's pull along the line of its ends, including the turn it
// gives a corner, with the constants Rapier solves.
export function tetherAcceleration(
  body: RigidBody,
  radius: number,
  tethers: Iterable<Tether>,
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
    if (!distance) continue;
    const closing = dx * (v.x - velocity.x) + dy * (v.y - velocity.y);
    const pull =
      stiffness * Math.abs(distance - length) +
      (damping * Math.abs(closing)) / distance;
    // A pull along a face cannot close a gap perpendicular to it.
    ax += (Math.abs(dx) / distance) * pull;
    ay += (Math.abs(dy) / distance) * pull;
    turn +=
      (Math.abs((anchor.x - centre.x) * dy - (anchor.y - centre.y) * dx) /
        distance) *
      pull;
  }
  const mass = body.mass();
  return {
    ax: ax / mass,
    ay: ay / mass,
    turn: turn && (turn * radius) / body.principalInertia(),
  };
}
