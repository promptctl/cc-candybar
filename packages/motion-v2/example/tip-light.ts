import {
  colourRamp,
  colourTransform,
  linearRGB,
  reflectAt,
  type Aperture,
  type Bearing,
  type LinearRGB,
  type Point,
  type Tick,
} from "@promptctl/candymotion";
import { fromPoint } from "./light-probe.js";

// A coated black spot can be read even when nobody is looking at the tip.
export function coupon(
  lamp: Aperture | undefined,
  at: Point<"world">,
  face: Bearing,
  when: Tick,
) {
  if (lamp === undefined) return;
  const light = fromPoint(lamp, at, face, when);
  return Object.freeze({
    source: light.source,
    when: light.when,
    ...reflectAt(light.path.normal, light.cosine, 1.5),
  });
}

// A one-dimensional display profile with a linear falloff around the tip.
const encode = colourTransform("srgb").convert;
export function glow(patch: LinearRGB, radiusPx: number) {
  const falloff = colourRamp(
    { at: 0, colour: patch },
    { at: radiusPx, colour: linearRGB(0, 0, 0) },
  );
  return (offsetPx: number) => encode(falloff(Math.abs(offsetPx)));
}
