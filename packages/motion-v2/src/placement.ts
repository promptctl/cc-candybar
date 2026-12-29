import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { capture, fraction, scalePoint, translate } from "./planar.js";

export function inWorld(
  at: { readonly x: number; readonly y: number },
  pose: { readonly x: number; readonly y: number; readonly angle: number },
): Point<"world"> {
  const { x, y } = at;
  const { angle } = pose;
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  return {
    frame: "world",
    x: pose.x + x * cos - y * sin,
    y: pose.y + x * sin + y * cos,
  };
}

// A captured body origin and a length conversion suffice for a mark.
// No shape, native installation or surface ownership is required.
export function materialFrame<S extends symbol>(
  origin: Point<S>,
  metresPerUnit: number,
) {
  const frame = origin.frame;
  const scale = metresPerUnit;
  const coordinates = Object.freeze({ metres: Symbol("body") });
  function local(x: number, y: number): Point<typeof coordinates> {
    if (!Number.isFinite(x) || !Number.isFinite(y))
      throw RangeError("expected finite body metres");
    return { frame: coordinates, x, y };
  }
  if (!(scale > 0) || !Number.isFinite(scale))
    throw RangeError("expected positive metres per unit");
  const zero = capture(frame, origin);
  const [top, bottom] = fraction(scale);
  function metres(at: Point<S>): Point<typeof coordinates> {
    const offset = translate(frame, capturePoint(frame, at), zero, -1);
    return scalePoint(coordinates, offset, top, bottom);
  }
  function material(point: Point<typeof coordinates>): Point<S> {
    if (point.frame !== coordinates)
      throw RangeError("foreign body coordinates");
    return translate(frame, scalePoint(frame, point, bottom, top), zero, 1);
  }
  function world(
    at: Point<S>,
    pose: { readonly x: number; readonly y: number; readonly angle: number },
  ): Point<"world"> {
    return inWorld(metres(at), pose);
  }
  return { local, metres, material, world };
}
