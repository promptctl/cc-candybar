import type { Control } from "./inputs.js";
import { add, rotate, type Point } from "./geometry.js";
import type { BodyState } from "./loads.js";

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
export const paper: Finish = Object.freeze({
  albedo: 0xcad7df,
  ink: 0x152133,
  roughness: 0.62,
  depth: 0,
  castsShadow: true,
});

function checkSrgb(value: number) {
  if (!(Number.isInteger(value) && value >= 0 && value <= 0xffffff))
    throw new RangeError("Expected an sRGB color");
}

export function finish(properties: Partial<Finish>): Finish {
  const result = { ...paper, ...properties };
  if (typeof result.castsShadow !== "boolean")
    throw new RangeError("Expected a boolean shadow setting");
  if (
    !(
      Number.isFinite(result.roughness) &&
      result.roughness >= 0 &&
      result.roughness <= 1 &&
      Number.isFinite(result.depth)
    )
  )
    throw new RangeError("Expected finite depth and roughness from 0 to 1");
  checkSrgb(result.ink);
  checkSrgb(result.albedo);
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
  visible: ReadonlyMap<Control, { readonly pose: BodyState }>,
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
  checkSrgb(reading.color);
  return { ...reading, offset: { ...reading.offset }, aim: { ...reading.aim } };
}

// [LAW:one-source-of-truth] The light samples the completed drawing. There
// is no second read of a body after the view has sampled its receivers.
export function emission(
  site: { kind: "fixed"; at: Point } | { kind: "attached"; origin: Control },
  read: () => Lamp | undefined,
): Emitter {
  return (visible) => {
    const current = read();
    if (!current) return;
    const { offset, aim, depth, candela, color } = current;
    if (candela === 0) return;
    if (site.kind === "fixed")
      return { at: add(site.at, offset), depth, candela, color, aim };
    // Attachment ends on removal. A hidden member can remain attached
    // but has no surface in this picture to carry a light.
    const pose = visible.get(site.origin)?.pose;
    if (!pose) return;
    const at = add(pose.center, rotate(offset, pose.angle));
    return { at, depth, candela, color, aim: rotate(aim, pose.angle) };
  };
}
