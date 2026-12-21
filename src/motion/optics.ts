import type { Control } from "./inputs.js";
import { add, rotate, type Point } from "./geometry.js";
import type { Drawing } from "./host.js";

// [LAW:domain-language] Albedo and ink are sRGB 0xRRGGBB. The depth
// places a face in front of the layout plane, in metres toward the viewer.
export interface Finish {
  readonly albedo: number;
  readonly ink: number;
  readonly depth: number;
  readonly roughness: number;
  readonly castsShadow: boolean;
}

export const finishProperty = Symbol("finish");
export const paper: Finish = {
  albedo: 0xcad7df,
  ink: 0x152133,
  roughness: 0.62,
  depth: 0,
  castsShadow: true,
};

function srgb(value: number) {
  if (!(Number.isInteger(value) && value >= 0 && value <= 0xffffff))
    throw new RangeError("Expected an sRGB color");
  return value;
}

export function finish(properties: Partial<Finish>): Finish {
  const result = { ...paper, ...properties };
  if (
    !(
      result.roughness >= 0 &&
      result.roughness <= 1 &&
      Number.isFinite(result.depth)
    )
  )
    throw new RangeError("Expected finite depth and roughness from 0 to 1");
  srgb(result.ink);
  srgb(result.albedo);
  return result;
}

export interface Lamp {
  readonly offset: Point;
  /** Distance in front of the layout plane in metres. */
  readonly depth: number;
  /** Aim relative to the lamp's projected position on the layout plane. */
  readonly aim: Point;
  readonly candela: number;
  readonly color: number;
}
export type Beam = Omit<Lamp, "offset"> & { readonly at: Point };
export type Emitter = (
  drawings: ReadonlyMap<Control, Drawing>,
) => Beam | undefined;

export function lamp(reading: Lamp): Lamp {
  if (
    !(
      reading.depth > 0 &&
      reading.candela >= 0 &&
      Number.isFinite(
        reading.offset.x +
          reading.offset.y +
          reading.aim.x +
          reading.aim.y +
          reading.candela +
          reading.depth,
      )
    )
  )
    throw new RangeError(
      "Expected a lamp above the plane with finite coordinates and nonnegative intensity",
    );
  srgb(reading.color);
  return reading;
}

// [LAW:one-source-of-truth] The light samples the completed drawing. There
// is no second read of a body after the view has sampled its receivers.
export function emission(origin: Control | Point, read: () => Lamp): Emitter {
  return (drawings) => {
    const { offset, aim, depth, candela, color } = read();
    if (candela === 0) return;
    if (!("content" in origin))
      return { at: add(origin, offset), depth, candela, color, aim };
    const pose = drawings.get(origin)?.pose;
    if (pose?.presence !== "visible") return;
    const at = add(pose.center, rotate(offset, pose.angle));
    return { at, depth, candela, color, aim: rotate(aim, pose.angle) };
  };
}
