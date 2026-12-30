import { tickValue, type Point, type Tick } from "./description.js";
import { capturePhysicalPoint } from "./physical-point.js";

export interface Field<Sample> {
  readonly sample: (at: Point<"world">, when: Tick) => Sample;
}

export function sampleField<Sample>(
  field: Field<Sample>,
  at: Point<"world">,
  when: Tick,
): Sample {
  const value = tickValue(when);
  const point = capturePhysicalPoint(at);
  if (point.frame !== "world") throw RangeError("expected a world probe");
  return field.sample(point, { unit: "simulation tick", value });
}
