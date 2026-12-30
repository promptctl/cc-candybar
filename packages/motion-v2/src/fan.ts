import { insideRadius } from "./binary.js";
import { inUnit, type Quantity } from "./description.js";
import type { Field } from "./field.js";
import { captureWorldPoint } from "./physical-point.js";
import type { Velocity } from "./placement.js";
import {
  cone,
  directionalSource,
  unitBearing,
  type DirectionalSource,
} from "./source.js";

export function parallelFan(
  source: DirectionalSource<"world">,
  minimumCosine: number,
  reach: Quantity<"m">,
  speed: Quantity<"m/s">,
): Field<Velocity | undefined> {
  const r = inUnit("m", reach);
  const v = inUnit("m/s", speed);
  if (r < 0) throw RangeError("expected a non-negative fan reach");
  const at = captureWorldPoint(source.at);
  const placement = directionalSource(at, source.forward);
  const contains = cone(placement, minimumCosine);
  const [x, y] = unitBearing(placement.forward);
  const wind = Object.freeze({
    frame: "world" as const,
    xPerSecond: x * v,
    yPerSecond: y * v,
  });
  return {
    sample(probe) {
      const point = captureWorldPoint(probe);
      return r > 0 &&
        insideRadius(point.x, point.y, at.x, at.y, r) &&
        contains(point)
        ? wind
        : undefined;
    },
  };
}
