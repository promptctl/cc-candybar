import { captureTick, type Point, type Tick } from "./description.js";
import { captureWorldPoint } from "./physical-point.js";

export interface Field<Sample> {
  readonly sample: (at: Point<"world">, when: Tick) => Sample;
}

export function sampleField<Sample>(
  field: Field<Sample>,
  at: Point<"world">,
  when: Tick,
): Sample {
  const time = captureTick(when);
  return field.sample(captureWorldPoint(at), time);
}
