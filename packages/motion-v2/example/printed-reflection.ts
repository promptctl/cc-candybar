import {
  mountedSource,
  reflectAt,
  unitBearing,
  type Bearing,
  type DirectionalSource,
  type Quantity,
} from "@promptctl/candymotion";

export interface SpotMount<Id extends symbol> {
  readonly id: Id;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
}

export interface ReflectionBeam {
  readonly band: symbol;
  readonly towardSource: Bearing;
  readonly irradiance: Quantity<"W/m²">;
}

export function captureReflectionBeam(value: ReflectionBeam | undefined) {
  if (value === undefined) return;
  const band = value.band;
  if (typeof band !== "symbol") throw RangeError("expected a declared band");
  const { unit, value: power } = value.irradiance;
  if (unit !== "W/m²" || !Number.isFinite(power) || power < 0)
    throw RangeError("expected nonnegative beam-normal irradiance");
  const [x, y] = value.towardSource;
  unitBearing([x, y]);
  return Object.freeze({
    band,
    towardSource: Object.freeze([x, y] as const),
    irradiance: Object.freeze({ unit, value: power }),
  });
}

export function reflectNormal(
  normal: Bearing,
  beam: ReflectionBeam | undefined,
  relativeIndex: number,
) {
  if (beam === undefined) return;
  const [nx, ny] = unitBearing(normal);
  const [bx, by] = unitBearing(beam.towardSource);
  // The roundoff of a unit dot product can extend just past either endpoint.
  const cosine = Math.max(-1, Math.min(1, nx * bx + ny * by));
  return Object.freeze({
    band: beam.band,
    cosine,
    ...reflectAt(beam.irradiance, cosine, relativeIndex),
  });
}

export function reflectSpot<Id extends symbol>(
  pose: SpotMount<Id>,
  spot: DirectionalSource<{ readonly local: NoInfer<Id> }>,
  beam: ReflectionBeam | undefined,
  relativeIndex: number,
) {
  const { at, forward } = mountedSource(pose, spot);
  return Object.freeze({
    at,
    optical: reflectNormal(forward, beam, relativeIndex),
  });
}
