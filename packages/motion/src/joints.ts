import { JointData, type RigidBody } from "@dimforge/rapier2d-compat";
import type { Vec } from "./contract.js";
import type { Joint } from "./rules.js";

// Anchor offsets are in the rigid body's own frame, which need not have
// its origin at the centre of mass.
interface End {
  readonly body: RigidBody;
  readonly local: Vec;
}

function at([x, y]: Vec) {
  return { x, y };
}

export function constraint(joint: Joint, a: End, b: End) {
  const from = at(a.local),
    to = at(b.local);
  switch (joint.kind) {
    case "spring":
      return JointData.spring(
        joint.length,
        joint.stiffness,
        joint.damping,
        from,
        to,
      );
    case "damper":
      return JointData.spring(0, 0, joint.damping, from, to);
    case "cord":
      return JointData.rope(joint.length, from, to);
    case "pivot":
      return JointData.revolute(from, to);
    case "rail":
      return JointData.prismatic(
        from,
        to,
        joint.axis === "x" ? { x: 1, y: 0 } : { x: 0, y: 1 },
      );
    case "weld": {
      // The two points select pieces, even on a cut sheet. A rigid link
      // holds the entire relative pose, so any common frame will do.
      // Use the second origin expressed in the first body's frame.
      const first = a.body,
        second = b.body;
      const p = first.translation(),
        q = second.translation();
      const dx = q.x - p.x,
        dy = q.y - p.y;
      const angle = first.rotation(),
        c = Math.cos(angle),
        s = Math.sin(angle);
      return JointData.fixed(
        { x: c * dx + s * dy, y: c * dy - s * dx },
        second.rotation() - angle,
        { x: 0, y: 0 },
        0,
      );
    }
  }
}

function pointMotion({ body, local: [x, y] }: End) {
  const origin = body.translation();
  const angle = body.rotation(),
    c = Math.cos(angle),
    s = Math.sin(angle);
  const point = { x: origin.x + c * x - s * y, y: origin.y + s * x + c * y };
  return { point, velocity: body.velocityAtPoint(point) };
}

// [LAW:one-source-of-truth] Rapier applies the load. Estimate dissipated
// power from the actual relative speed along the joint, including spin.
export function dampingPower(joint: Joint, a: End, b: End) {
  if (!("damping" in joint) || !joint.damping) return 0;
  const from = pointMotion(a),
    to = pointMotion(b);
  const dx = to.point.x - from.point.x,
    dy = to.point.y - from.point.y;
  const square = dx * dx + dy * dy;
  if (!square) return 0;
  const dot =
    dx * (to.velocity.x - from.velocity.x) +
    dy * (to.velocity.y - from.velocity.y);
  return (joint.damping * dot * dot) / square;
}

export interface Joined<P> {
  wake(): void;
  readonly links: ReadonlySet<{ other(portion: P): { wake(): void } }>;
}

// [LAW:one-source-of-truth] One wake propagation reaches the body, its
// contacting neighbors and every dynamic member joined to it.
export function wakeJoined<P extends Joined<P>>(
  portion: P,
  solid?: { wakeNeighbors(): void },
) {
  portion.wake();
  solid?.wakeNeighbors();
  for (const link of portion.links) link.other(portion).wake();
}
