import { captureTick, type Point, type Tick } from "./description.js";
import { captureWorldPoint } from "./physical-point.js";

export interface Field<Sample> {
  readonly sample: (at: Point<"world">, when: Tick) => Sample;
}

export function fieldContext(point: Point<"world">, time: Tick) {
  const when = captureTick(time);
  const at = Object.freeze(captureWorldPoint(point));
  return { at, when };
}

export function sampleField<Sample>(
  field: Field<Sample>,
  at: Point<"world">,
  when: Tick,
): Sample {
  const context = fieldContext(at, when);
  return field.sample(context.at, context.when);
}
