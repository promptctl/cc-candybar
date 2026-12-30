import { inUnit, type Point, type Quantity, type Tick } from "./description.js";
import type { Field } from "./field.js";
import { capturePhysicalPoint } from "./physical-point.js";

export type DistanceLaw<Sample> = (
  distance: Quantity<"m">,
  when: Tick,
) => Sample;

export function radialField<Sample>(
  origin: Point<"world">,
  law: DistanceLaw<Sample>,
): Field<Sample> {
  const centre = capturePhysicalPoint(origin);
  if (centre.frame !== "world") throw RangeError("expected a world source");
  return {
    sample({ frame, x, y }, when) {
      if (frame !== "world" || !Number.isFinite(x) || !Number.isFinite(y))
        throw RangeError("expected a finite world probe");
      const value = Math.hypot(x - centre.x, y - centre.y);
      if (!Number.isFinite(value))
        throw RangeError("expected a representable distance");
      return law({ unit: "m", value }, when);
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
    // Division in two steps keeps a representable reading when r² underflows.
    const value = watts / r / r;
    if (!Number.isFinite(value)) throw RangeError("unrepresentable irradiance");
    return { unit: "W/m²", value };
  };
}
