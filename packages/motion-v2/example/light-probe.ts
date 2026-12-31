import {
  bearingCosine,
  captureWorldPoint,
  incidentLight,
  projectIrradiance,
  sampleField,
  type Bearing,
  type Point,
  type Quantity,
  type Tick,
} from "@promptctl/candymotion";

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
    const lamp = incidentLight({ kind: "point", id, at: tip, intensity });
    const sample = sampleField(lamp, position, when);
    const path = sample.paths[0]!;
    const cosine = bearingCosine(normal, path.towardSource);
    return Object.freeze({
      when: sample.when,
      source: sample.source,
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
