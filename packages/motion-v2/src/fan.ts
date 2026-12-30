import { projection } from "./binary.js";
import { inUnit, type Quantity } from "./description.js";
import type { Field } from "./field.js";
import type { Velocity } from "./placement.js";
import { directionalDomain, type DirectionalSource } from "./source.js";

export function parallelFan(
  source: DirectionalSource<"world">,
  minimumCosine: number,
  reach: Quantity<"m">,
  speed: Quantity<"m/s">,
): Field<Velocity | undefined> {
  const r = inUnit("m", reach);
  const v = inUnit("m/s", speed);
  if (r < 0) throw RangeError("expected a non-negative fan reach");
  const {
    contains,
    forward: [x, y],
  } = directionalDomain(source, minimumCosine, r);
  const wind = Object.freeze({
    frame: "world" as const,
    xPerSecond: projection(v, 0, x, y),
    yPerSecond: projection(0, v, x, y),
  });
  return {
    sample(probe) {
      return contains(probe) ? wind : undefined;
    },
  };
}
