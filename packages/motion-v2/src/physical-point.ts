import type { Point } from "./description.js";
import { capture, compare } from "./planar.js";

export interface LocalFrame<Id extends symbol> {
  readonly local: Id;
}

export type PhysicalPointFrame<Id extends symbol = symbol> =
  | "world"
  | LocalFrame<Id>;

export function captureWorldPoint(point: Point<"world">): Point<"world"> {
  if (point.frame !== "world") throw RangeError("expected a world point");
  return capture("world", point);
}

/** Compare physical locations, including retained material offsets. */
export function sameWorldPoint(a: Point<"world">, b: Point<"world">) {
  return compare(captureWorldPoint(a), captureWorldPoint(b)) === 0;
}

// Retain the frame identity and any exact point supplied by a material
// conversion. Lifetime checks belong to the operation using the point.
export function capturePhysicalPoint(point: Point<"world">): Point<"world">;
export function capturePhysicalPoint<Id extends symbol>(
  point: Point<LocalFrame<Id>>,
): Point<LocalFrame<Id>>;
export function capturePhysicalPoint<Id extends symbol>(
  point: Point<PhysicalPointFrame<Id>>,
): Point<PhysicalPointFrame<Id>>;
export function capturePhysicalPoint(
  point: Point<PhysicalPointFrame>,
): Point<PhysicalPointFrame> {
  const frame = point.frame;
  if (frame === "world") return capture(frame, point);
  const local = frame?.local;
  if (typeof local !== "symbol")
    throw RangeError("expected a body frame or world coordinates");
  return capture({ local }, point);
}
