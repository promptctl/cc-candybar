import type { Point } from "./description.js";
import {
  components,
  insideCone,
  insideRadius,
  rootRatio,
  squaredLength,
} from "./binary.js";
import {
  capturePhysicalPoint,
  captureWorldPoint,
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

function exactBearing([x, y]: Bearing) {
  checkBearing(x, y);
  return components(x, y);
}

// Each bearing's grid scale cancels in the quotient. Normalizing the
// bearings first can round a small positive projection to zero.
export function bearingCosine(left: Bearing, right: Bearing): number {
  const [a, b] = exactBearing(left);
  const [x, y] = exactBearing(right);
  const dot = a * x + b * y;
  const cosine = rootRatio(
    dot * dot,
    squaredLength(a, b) * squaredLength(x, y),
  );
  return dot < 0n ? -cosine : cosine;
}

/** Positive rescaling preserves a bearing. A rounded cosine of 1 can hide a turn. */
export function sameBearingDirection(left: Bearing, right: Bearing): boolean {
  const [a, b] = exactBearing(left);
  const [x, y] = exactBearing(right);
  return a * y === b * x && a * x + b * y > 0n;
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
  return directionalDomain(source, minimumCosine).contains;
}

export function directionalDomain(
  source: DirectionalSource<"world">,
  minimumCosine: number,
  radius?: number,
) {
  const at = captureWorldPoint(source.at);
  if (!Number.isFinite(minimumCosine) || Math.abs(minimumCosine) > 1)
    throw RangeError("expected a cone cosine between -1 and 1");
  const [dx, dy] = source.forward;
  checkBearing(dx, dy);
  const inCone = insideCone(at.x, at.y, dx, dy, minimumCosine);
  return {
    forward: [dx, dy] as const,
    contains({ frame, x, y }: Point<"world">) {
      if (frame !== "world" || !Number.isFinite(x) || !Number.isFinite(y))
        throw RangeError("expected a finite world probe");
      const inReach =
        radius === undefined ||
        (radius > 0 && insideRadius(x, y, at.x, at.y, radius));
      return inReach && inCone(x, y);
    },
  };
}
