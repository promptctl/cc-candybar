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

interface Centre {
  readonly x: number;
  readonly y: number;
}
interface Orientation<Id extends symbol> {
  readonly id: Id;
  readonly angle: number;
}
interface Motion {
  readonly vx: number;
  readonly vy: number;
  readonly spin: number;
}
interface Local<Id extends symbol> {
  readonly local: Id;
}

// Keep a carried offset relative, even when adding it to a distant
// world position would erase the displacement.
export function lever(
  pose: Centre | Orientation<symbol>,
  point: Point<"world" | Local<symbol>>,
) {
  const { frame } = point;
  if (frame === "world" && "x" in pose)
    return { x: point.x - pose.x, y: point.y - pose.y };
  if (frame !== "world" && "id" in pose && frame.local === pose.id)
    return rotated(point, pose.angle);
  throw RangeError("expected a point on this body or in world metres");
}

export interface Velocity {
  readonly frame: "world";
  readonly xPerSecond: number;
  readonly yPerSecond: number;
}
export function pointVelocity<M extends Motion & Centre>(
  motion: M,
  at: Point<"world">,
): Velocity;
export function pointVelocity<const M extends Motion & Orientation<symbol>>(
  motion: M,
  at: Point<Local<NoInfer<M["id"]>>>,
): Velocity;
export function pointVelocity<
  const M extends Motion & Centre & Orientation<symbol>,
>(motion: M, at: Point<"world" | Local<NoInfer<M["id"]>>>): Velocity;
export function pointVelocity(
  motion: Motion & (Centre | Orientation<symbol>),
  at: Point<"world" | Local<symbol>>,
): Velocity {
  const arm = lever(motion, at);
  const { spin, vx, vy } = motion;
  return {
    frame: "world",
    xPerSecond: vx - spin * arm.y,
    yPerSecond: vy + spin * arm.x,
  };
}
