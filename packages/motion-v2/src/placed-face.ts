import { captureFace } from "./geometry.js";
import type { PlacedFace, XYZ } from "./perspective.js";

function vector(position: XYZ): XYZ {
  const x = position[0],
    y = position[1],
    z = position[2];
  if (![x, y, z].every(Number.isFinite))
    throw RangeError("invalid picture plane");
  return Object.freeze([x, y, z] as const);
}

// [LAW:single-enforcer] Drawing and hit testing select the same placement
// before any authored operation can advance a borrowed row.
export function capturePlacement<R extends symbol>({
  face: source,
  plane,
  region,
}: PlacedFace<R>): PlacedFace<R> {
  const face = captureFace<R>(source);
  const frame = plane.frame;
  if (frame !== face.representation || region.representation !== frame)
    throw RangeError("invalid picture face");
  return Object.freeze({
    face,
    plane: Object.freeze({
      frame,
      origin: vector(plane.origin),
      u: vector(plane.u),
      v: vector(plane.v),
    }),
    region,
  });
}
