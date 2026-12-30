import {
  sampleField,
  type Field,
  type Quantity,
  type Tick,
} from "@promptctl/candymotion";
import type { Surface } from "./solar-types.js";

export type Beam = Field<Quantity<"W/m²">>;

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
  return { at, projectedArea, intensity: sampleField(beam, at, time) };
}
