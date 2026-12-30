import type { Point } from "./description.js";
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
  bearing: Bearing,
): DirectionalSource<PhysicalPointFrame> {
  const at = capturePhysicalPoint(point);
  const [dx, dy] = bearing;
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
  const at = capturePhysicalPoint(source.at);
  if (at.frame !== "world")
    throw RangeError("expected world source coordinates");
  if (!Number.isFinite(minimumCosine) || Math.abs(minimumCosine) > 1)
    throw RangeError("expected a cone cosine between -1 and 1");
  const [dx, dy] = source.forward;
  checkBearing(dx, dy);
  const contains = insideCone(at.x, at.y, dx, dy, minimumCosine);
  return ({ frame, x, y }) => {
    if (frame !== "world" || !Number.isFinite(x) || !Number.isFinite(y))
      throw RangeError("expected a finite world probe");
    return contains(x, y);
  };
}
