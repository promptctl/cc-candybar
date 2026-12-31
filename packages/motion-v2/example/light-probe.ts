import {
  bearingCosine,
  captureWorldPoint,
  incidentLight,
  projectIrradiance,
  sampleField,
  type Aperture,
  type Bearing,
  type Point,
  type Quantity,
  type Tick,
} from "@promptctl/candymotion";

// A single aperture has one unprojected ray. The receiving instrument
// decides how to use its incidence angle.
export function fromPoint(
  lamp: Aperture,
  at: Point<"world">,
  face: Bearing,
  when: Tick,
) {
  const field = incidentLight({
    kind: "point",
    id: lamp.id,
    at: lamp.at,
    intensity: lamp.intensity,
  });
  const sample = sampleField(field, at, when);
  const path = sample.paths[0]!;
  const cosine = bearingCosine(face, path.towardSource);
  return { source: sample.source, when: sample.when, path, cosine };
}

export function meter(at: Point<"world">, face: Bearing) {
  const position = captureWorldPoint(at);
  const normal: Bearing = [face[0], face[1]];
  return (
    id: symbol,
    tip: Point<"world">,
    { unit, value }: Quantity<"W/sr">,
    when: Tick,
  ) => {
    const intensity = Object.freeze({ unit, value });
    const {
      source,
      when: stamp,
      path,
      cosine,
    } = fromPoint({ id, at: tip, intensity }, position, normal, when);
    return Object.freeze({
      when: stamp,
      source,
      distance: Math.hypot(...path.towardSource),
      intensity,
      irradiance: projectIrradiance(path.normal, cosine),
    });
  };
}
export type LightReading = ReturnType<ReturnType<typeof meter>>;

export function closeTo(value: number, expected: number, error = 1e-4) {
  if (!(Math.abs(value - expected) <= error))
    throw Error(`Expected ${expected}, got ${value}`);
}
