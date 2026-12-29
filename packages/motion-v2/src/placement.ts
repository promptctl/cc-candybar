import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { capture, fraction, scalePoint, translate } from "./planar.js";

export function rotated(
  at: { readonly x: number; readonly y: number },
  angle: number,
) {
  const { x, y } = at;
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  return {
    x: x * cos - y * sin,
    y: x * sin + y * cos,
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
    const arm = rotated(metres(at), pose.angle);
    return { frame: "world", x: pose.x + arm.x, y: pose.y + arm.y };
  }
  return { local, metres, material, world };
}

// At an accepted instant the centre and angular motion determine the
// velocity anywhere on a rigid body. Positive spin is counterclockwise.
export function pointVelocity(
  motion: {
    readonly x: number;
    readonly y: number;
    readonly vx: number;
    readonly vy: number;
    readonly spin: number;
  },
  at: Point<"world">,
) {
  if (at.frame !== "world") throw Error("expected a world point");
  return {
    frame: "world",
    xPerSecond: motion.vx - motion.spin * (at.y - motion.y),
    yPerSecond: motion.vy + motion.spin * (at.x - motion.x),
  } as const;
}
