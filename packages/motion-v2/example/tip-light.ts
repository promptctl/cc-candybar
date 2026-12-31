import {
  bearingCosine,
  colourTransform,
  incidentLight,
  linearRGB,
  reflectAt,
  sampleField,
  type Aperture,
  type Bearing,
  type LinearRGB,
  type Point,
  type Tick,
} from "@promptctl/candymotion";

// A coated black spot can be read even when nobody is looking at the tip.
export function coupon(
  lamp: Aperture | undefined,
  at: Point<"world">,
  face: Bearing,
  when: Tick,
) {
  if (lamp === undefined) return;
  const field = incidentLight({
    kind: "point",
    id: lamp.id,
    at: lamp.at,
    intensity: lamp.intensity,
  });
  const light = sampleField(field, at, when);
  const path = light.paths[0]!;
  const cosine = bearingCosine(face, path.towardSource);
  return Object.freeze({
    source: light.source,
    when: light.when,
    ...reflectAt(path.normal, cosine, 1.5),
  });
}

// A one-dimensional display profile with a linear falloff around the tip.
const encode = colourTransform("srgb").convert;
export function glow(patch: LinearRGB, offsetPx: number, radiusPx: number) {
  const gain = Math.max(0, 1 - Math.abs(offsetPx) / radiusPx);
  return encode(linearRGB(patch.r * gain, patch.g * gain, patch.b * gain));
}
