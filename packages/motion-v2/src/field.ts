import {
  captureTick,
  vectorComponents,
  type Point,
  type Tick,
  type VectorReading,
} from "./description.js";
import { observeRejectedPromise } from "./operation.js";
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

export function requireVectorUnit(unit: string) {
  if (typeof unit !== "string" || unit.trim() === "")
    throw RangeError("expected a declared vector unit");
}

export function fieldComponents<
  const F extends "world" | symbol,
  const U extends string,
>(frame: F, unit: U, sample: VectorReading<NoInfer<F>, NoInfer<U>>) {
  try {
    return vectorComponents(frame, unit, sample);
  } catch (error) {
    observeRejectedPromise(sample);
    throw error;
  }
}
