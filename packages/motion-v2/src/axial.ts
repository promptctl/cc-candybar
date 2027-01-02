import {
  addRatios,
  components,
  fraction,
  ratio,
  rootRatio,
  squaredLength,
  subtractRatios,
  type Ratio,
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
function motion(end: MovingPoint) {
  const at = coordinates(captureWorldPoint(end.at));
  const { frame, xPerSecond: x, yPerSecond: y } = end.velocity;
  if (frame !== "world" || !Number.isFinite(x) || !Number.isFinite(y))
    throw RangeError("expected finite world velocity");
  return { at, v: components(x, y) };
}
function product([a, b]: Ratio, [c, d]: Ratio): Ratio {
  return [a * c, b * d];
}

// [LAW:decomposition] Separation is a property of the moving points.
// It does not depend on whether anything resists that motion.
export function measureAxial(
  first: MovingPoint,
  second: MovingPoint,
  restLength: Quantity<"m">,
): AxialReading {
  const rest = inUnit("m", restLength);
  if (rest < 0) throw RangeError("negative rest length");
  const a = motion(first),
    b = motion(second);
  const [x, y, z] = displacement(a.at, b.at);
  const square = squaredLength(x, y);
  if (!square) throw RangeError("coincident ends have no axis");
  const length = rootRatio(square, z * z);
  if (!length || !Number.isFinite(length))
    throw RangeError("unrepresentable length");
  const spacing = fraction(rest);
  // d - rest = (d² - rest²)/(d + rest) even if rounded d equals rest.
  const delta = subtractRatios([square, z * z], product(spacing, spacing));
  const [sum, scale] = addRatios(fraction(length), spacing);
  const [dx, dy, dz] = displacement(a.v, b.v);
  function normalized(n: bigint, denominator = 1n) {
    const magnitude = rootRatio(n * n, square * denominator * denominator);
    return n < 0n ? -magnitude : magnitude;
  }
  return Object.freeze({
    restLength: reading("m", rest),
    length: reading("m", length),
    extension: reading("m", ratio(...product(delta, [scale, sum]))),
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
  return reading(
    "N",
    ratio(
      ...addRatios(
        product(fraction(stiffness), fraction(inUnit("m", motion.extension))),
        product(
          fraction(damping),
          fraction(inUnit("m/s", motion.separationSpeed)),
        ),
      ),
    ),
  );
}
