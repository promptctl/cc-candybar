import {
  axialEnd,
  axialReading,
  springTension,
  type Elasticity,
} from "./axial.js";
import { bodyArm } from "./body-mass.js";
import type { Point, Quantity } from "./description.js";
import { capturePhysicalPoint, type LocalFrame } from "./physical-point.js";
import { velocityAtOffset, worldPoint } from "./placement.js";
import type { BodyForce } from "./point-load.js";
import type { Frame } from "./rigid.js";
import type { BodyId } from "./roster.js";

export type SpringAnchor<S extends symbol = symbol> = Point<
  LocalFrame<BodyId<S>>
>;
export interface SpringMaterial extends Elasticity {
  readonly restLength: Quantity<"m">;
}

// [LAW:single-enforcer] Keep both point forces together. The receiving
// assembly alone converts each local arm into its moment about the mass centre.
export function springForces<S extends symbol>(
  frame: Pick<Frame<S>, "get">,
  a: SpringAnchor<NoInfer<S>>,
  b: SpringAnchor<NoInfer<S>>,
  material: SpringMaterial,
) {
  function end(input: SpringAnchor<S>) {
    const anchor = capturePhysicalPoint(input);
    const pose = frame.get(anchor.frame.local);
    if (!pose) throw RangeError("inactive spring endpoint");
    return {
      anchor,
      motion: axialEnd(
        {
          at: worldPoint(pose, anchor),
          velocity: velocityAtOffset(
            { vx: 0, vy: 0, spin: pose.spin },
            bodyArm(pose, anchor),
          ),
        },
        pose,
      ),
    };
  }
  const first = end(a),
    second = end(b);
  const reading = axialReading(
    first.motion,
    second.motion,
    material.restLength,
  );
  const tension = springTension(reading, material);
  function force(at: SpringAnchor<S>, pull: number): BodyForce {
    return Object.freeze({
      target: Object.freeze({ id: at.frame.local, accepts: "N" as const }),
      at,
      x: Object.freeze({ unit: "N" as const, value: pull * reading.axis.x }),
      y: Object.freeze({ unit: "N" as const, value: pull * reading.axis.y }),
    });
  }
  return {
    reading,
    tension,
    a: force(first.anchor, tension.value),
    b: force(second.anchor, -tension.value),
  };
}
