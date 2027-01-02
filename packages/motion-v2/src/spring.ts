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
  const {
    reading,
    tension,
    a: first,
    b: second,
  } = springPair(frame, a, b, material);
  return { reading, tension, a: first.force, b: second.force };
}

export function springPair<S extends symbol>(
  frame: Pick<Frame<S>, "get">,
  a: SpringAnchor<S>,
  b: SpringAnchor<S>,
  material: SpringMaterial,
  strength?: Quantity<"N">,
) {
  function end(input: SpringAnchor<S>) {
    const anchor = capturePhysicalPoint(input);
    const pose = frame.get(anchor.frame.local);
    if (!pose) throw RangeError("inactive spring endpoint");
    const at = worldPoint(pose, anchor);
    return {
      point: { anchor, pose, at },
      motion: axialEnd(
        {
          at,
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
  const pull = springTension(reading, material);
  // A tensile slider in parallel resists only an opening that reaches
  // the material strength. Include it in the one signed point-force pair.
  const resistance =
    strength &&
    reading.separationSpeed.value > 0 &&
    pull.value >= strength.value
      ? strength
      : undefined;
  const tension = resistance
    ? Object.freeze({
        unit: "N" as const,
        value: pull.value + resistance.value,
      })
    : pull;
  if (!Number.isFinite(tension.value))
    throw RangeError("unrepresentable tensile load");
  function endpoint({ point }: ReturnType<typeof end>, pull: number) {
    const at = point.anchor;
    const force: BodyForce = Object.freeze({
      target: Object.freeze({ id: at.frame.local, accepts: "N" as const }),
      at,
      x: Object.freeze({ unit: "N" as const, value: pull * reading.axis.x }),
      y: Object.freeze({ unit: "N" as const, value: pull * reading.axis.y }),
    });
    return { ...point, force };
  }
  return {
    reading,
    tension,
    resistance,
    a: endpoint(first, tension.value),
    b: endpoint(second, -tension.value),
  };
}
