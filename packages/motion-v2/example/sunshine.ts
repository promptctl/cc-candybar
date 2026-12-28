import type { Point, Quantity, Tick } from "@promptctl/candymotion";
import type { Surface } from "./solar-surfaces.js";

export interface Beam {
  readonly sample: (at: Point<"world">, time: Tick) => Quantity<"W/m²">;
}

export const lightSpeed = 299_792_458; // m/s

export const sunlight: Beam = {
  sample: ({ y }, time) => ({
    unit: "W/m²",
    value: Math.max(0, 2 + y + time.value) * lightSpeed,
  }),
};

export function illuminate(
  { at, projectedArea }: Surface,
  beam: Beam,
  time: Tick,
) {
  return { at, projectedArea, intensity: beam.sample(at, time) };
}
