import {
  bearingCosine,
  incidentLight,
  projectIrradiance,
  sampleField,
  type Bearing,
  type Point,
  type Quantity,
  type Tick,
} from "@promptctl/candymotion";

export function meter(at: Point<"world">, face: Bearing) {
  return (
    id: symbol,
    tip: Point<"world">,
    intensity: Quantity<"W/sr">,
    when: Tick,
  ) => {
    const lamp = incidentLight({ kind: "point", id, at: tip, intensity });
    const sample = sampleField(lamp, at, when);
    const path = sample.paths[0]!;
    const cosine = bearingCosine(face, path.towardSource);
    return Object.freeze({
      when: sample.when,
      source: sample.source,
      distance: Math.hypot(...path.towardSource),
      power: intensity.value,
      irradiance: projectIrradiance(path.normal, cosine),
    });
  };
}
export type LightReading = ReturnType<ReturnType<typeof meter>>;

export function closeTo(value: number, expected: number, error = 1e-4) {
  if (!(Math.abs(value - expected) <= error))
    throw Error(`Expected ${expected}, got ${value}`);
}
