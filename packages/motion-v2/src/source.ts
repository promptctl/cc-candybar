import type { Point, Tick } from "./description.js";
import { insideCone } from "./binary.js";
import {
  capturePhysicalPoint,
  type LocalFrame,
  type PhysicalPointFrame,
} from "./physical-point.js";

export type Bearing = readonly [x: number, y: number];

export interface DirectionalSource<F> {
  readonly at: Point<F>;
  readonly forward: Bearing;
}

export interface Field<Sample> {
  readonly sample: (at: Point<"world">, when: Tick) => Sample;
}

export function sampleField<Sample>(
  field: Field<Sample>,
  at: Point<"world">,
  when: Tick,
): Sample {
  const { unit, value } = when;
  if (unit !== "simulation tick" || !Number.isSafeInteger(value) || value < 0)
    throw RangeError("expected a simulation tick");
  const point = capturePhysicalPoint(at);
  if (point.frame !== "world") throw RangeError("expected a world probe");
  return field.sample(point, { unit, value });
}

export function checkBearing(x: number, y: number) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || (!x && !y))
    throw RangeError("expected a finite, nonzero bearing");
}

export function unitBearing([x, y]: Bearing): Bearing {
  checkBearing(x, y);
  const scale = Math.max(Math.abs(x), Math.abs(y));
  const u = x / scale;
  const v = y / scale;
  const length = Math.hypot(u, v);
  return Object.freeze([u / length, v / length]);
}

export function directionalSource(
  at: Point<"world">,
  forward: Bearing,
): DirectionalSource<"world">;
export function directionalSource<const Id extends symbol>(
  at: Point<LocalFrame<Id>>,
  forward: Bearing,
): DirectionalSource<LocalFrame<Id>>;
export function directionalSource(
  point: Point<PhysicalPointFrame>,
  [dx, dy]: Bearing,
): DirectionalSource<PhysicalPointFrame> {
  const at = capturePhysicalPoint(point);
  checkBearing(dx, dy);
  if (at.frame !== "world") Object.freeze(at.frame);
  return Object.freeze({
    at: Object.freeze(at),
    forward: Object.freeze([dx, dy] as const),
  });
}

export function cone(
  source: DirectionalSource<"world">,
  minimumCosine: number,
): (probe: Point<"world">) => boolean {
  const { at, forward } = directionalSource(source.at, source.forward);
  if (at.frame !== "world")
    throw RangeError("expected world source coordinates");
  if (!Number.isFinite(minimumCosine) || Math.abs(minimumCosine) > 1)
    throw RangeError("expected a cone cosine between -1 and 1");
  const contains = insideCone(
    at.x,
    at.y,
    forward[0],
    forward[1],
    minimumCosine,
  );
  return ({ frame, x, y }) => {
    if (frame !== "world" || !Number.isFinite(x) || !Number.isFinite(y))
      throw RangeError("expected a finite world probe");
    return contains(x, y);
  };
}
