import { stretch, elasticForce } from "./elastic.js";
import {
  components,
  fraction,
  ratio,
  rootRatio,
  squaredLength,
} from "./binary.js";
import { inUnit, type Point, type Quantity } from "./description.js";
import { captureWorldPoint } from "./physical-point.js";
import { coordinates, displacement } from "./planar.js";
import type { Velocity } from "./placement.js";
import type { Axis } from "./tension.js";

export interface MovingPoint {
  readonly at: Point<"world">;
  readonly velocity: Velocity;
}
export interface AxialReading {
  readonly restLength: Quantity<"m">;
  readonly length: Quantity<"m">;
  readonly extension: Quantity<"m">;
  readonly separationSpeed: Quantity<"m/s">;
  readonly axis: Axis;
}
export interface Elasticity {
  readonly stiffness: Quantity<"N/m">;
  readonly damping: Quantity<"N s/m">;
}

function reading<U extends string>(unit: U, value: number): Quantity<U> {
  if (!Number.isFinite(value))
    throw RangeError("unrepresentable axial reading");
  return Object.freeze({ unit, value });
}
export function axialEnd(
  end: MovingPoint,
  translation?: { readonly vx: number; readonly vy: number },
) {
  const at = coordinates(captureWorldPoint(end.at));
  const { frame, xPerSecond: x, yPerSecond: y } = end.velocity;
  if (frame !== "world" || !Number.isFinite(x) || !Number.isFinite(y))
    throw RangeError("expected finite world velocity");
  const v = components(x, y);
  if (!translation) return { at, v };
  // Keep centre drift and spin separate until they share an exact grid.
  // Rounding the absolute velocity can erase the entire damping term.
  const { vx, vy } = translation;
  if (!Number.isFinite(vx) || !Number.isFinite(vy))
    throw RangeError("expected finite centre velocity");
  return { at, v: displacement(components(-vx, -vy), v) };
}

// [LAW:decomposition] Separation is a property of the moving points.
// It does not depend on whether anything resists that motion.
export function measureAxial(
  first: MovingPoint,
  second: MovingPoint,
  restLength: Quantity<"m">,
): AxialReading {
  return axialReading(axialEnd(first), axialEnd(second), restLength);
}

export function axialReading(
  a: ReturnType<typeof axialEnd>,
  b: ReturnType<typeof axialEnd>,
  restLength: Quantity<"m">,
): AxialReading {
  const rest = inUnit("m", restLength);
  if (rest < 0) throw RangeError("negative rest length");
  const [x, y, z] = displacement(a.at, b.at);
  const square = squaredLength(x, y);
  if (!square) throw RangeError("coincident ends have no axis");
  const length = rootRatio(square, z * z);
  if (!length || !Number.isFinite(length))
    throw RangeError("unrepresentable length");
  const extension = stretch([square, z * z], fraction(length), fraction(rest));
  const [dx, dy, dz] = displacement(a.v, b.v);
  function normalized(n: bigint, denominator = 1n) {
    const magnitude = rootRatio(n * n, square * denominator * denominator);
    return n < 0n ? -magnitude : magnitude;
  }
  return Object.freeze({
    restLength: reading("m", rest),
    length: reading("m", length),
    extension: reading("m", ratio(...extension)),
    separationSpeed: reading("m/s", normalized(dx * x + dy * y, dz)),
    axis: Object.freeze({
      frame: "world" as const,
      x: normalized(x),
      y: normalized(y),
    }),
  });
}

export function springTension(
  motion: Pick<AxialReading, "extension" | "separationSpeed">,
  law: Elasticity,
): Quantity<"N"> {
  const stiffness = inUnit("N/m", law.stiffness);
  const damping = inUnit("N s/m", law.damping);
  if (stiffness < 0 || damping < 0)
    throw RangeError("negative elastic coefficient");
  const pull = elasticForce(
    fraction(inUnit("m", motion.extension)),
    fraction(inUnit("m/s", motion.separationSpeed)),
    stiffness,
    damping,
  );
  return reading("N", ratio(...pull));
}
