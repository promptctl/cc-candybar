import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { translate } from "./planar.js";

// A captured body origin and a length conversion suffice for a mark.
// No shape, native installation or surface ownership is required.
export function materialFrame<S extends symbol>(
  origin: Point<S>,
  metresPerUnit: number,
) {
  const frame = origin.frame;
  const scale = metresPerUnit;
  if (!(scale > 0) || !Number.isFinite(scale))
    throw RangeError("expected positive metres per unit");
  const zero = capturePoint(frame, origin);
  function metres(at: Point<S>) {
    const { x, y } = translate(frame, capturePoint(frame, at), zero, -1);
    return { x: x * scale, y: y * scale };
  }
  function material({
    x,
    y,
  }: {
    readonly x: number;
    readonly y: number;
  }): Point<S> {
    return translate(
      frame,
      capturePoint(frame, { x: x / scale, y: y / scale, frame }),
      zero,
      1,
    );
  }
  function world(
    at: Point<S>,
    pose: { readonly x: number; readonly y: number; readonly angle: number },
  ): Point<"world"> {
    const { x, y } = metres(at);
    const { angle } = pose;
    const cos = Math.cos(angle),
      sin = Math.sin(angle);
    return {
      frame: "world",
      x: pose.x + x * cos - y * sin,
      y: pose.y + x * sin + y * cos,
    };
  }
  return { metres, material, world };
}
