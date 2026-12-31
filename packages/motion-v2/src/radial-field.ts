import { inUnit, type Point, type Quantity, type Tick } from "./description.js";
import { fieldContext, type Field } from "./field.js";
import { captureWorldPoint } from "./physical-point.js";
import { divideBySquare } from "./binary.js";
import { rotatedOffset } from "./planar.js";

export type DistanceLaw<Sample> = (
  distance: Quantity<"m">,
  when: Tick,
) => Sample;

// Scalar and directional fields measure the same displacement. A pair of
// constructed points can have identical rounded coordinates a metre apart.
export function radialPath(probe: Point<"world">, centre: Point<"world">) {
  const { x, y } = rotatedOffset("world", probe, centre, { cos: 1, sin: 0 });
  const value = Math.hypot(x, y);
  if (!Number.isFinite(value))
    throw RangeError("expected a representable distance");
  return { x, y, distance: { unit: "m", value } } as const;
}

export function radialField<Sample>(
  origin: Point<"world">,
  law: DistanceLaw<Sample>,
): Field<Sample> {
  const centre = captureWorldPoint(origin);
  return {
    sample(point, time) {
      const { at, when } = fieldContext(point, time);
      return law(radialPath(at, centre).distance, when);
    },
  };
}

// Irradiance on a receiving plane normal to the ray from an ideal point lamp.
export function inverseSquare(
  intensity: Quantity<"W/sr">,
): DistanceLaw<Quantity<"W/m²">> {
  const watts = inUnit("W/sr", intensity);
  if (watts < 0) throw RangeError("expected non-negative radiant intensity");
  return (distance) => {
    const r = inUnit("m", distance);
    if (r <= 0) throw RangeError("inverse square requires positive distance");
    const value = divideBySquare(watts, r);
    if (!Number.isFinite(value)) throw RangeError("unrepresentable irradiance");
    return { unit: "W/m²", value };
  };
}
