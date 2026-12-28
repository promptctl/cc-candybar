import type { Point, Quantity, Tick } from "@promptctl/candymotion";

// The beam travels along +x. Each provider projects onto the plane normal to it.
export interface Surface {
  readonly at: Point<"world">;
  readonly projectedArea: Quantity<"m²">;
}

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
