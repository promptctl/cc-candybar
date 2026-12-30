import {
  sampleField,
  type Field,
  type Operation,
  type Point,
  type Quantity,
  type Tick,
} from "@promptctl/candymotion";

export type { Tick };
export type Speed = Quantity<"m/s">;
export type Air = Field<Speed>;
export type Sample = Air["sample"];
export interface Motion {
  readonly position: Point<"world">;
  readonly velocity: Speed;
}
export type Impulse = Quantity<"N s">;
// This authored law uses a linear resistance of 1 kg/s.
export function dragNewtons(air: Speed, speed: Speed) {
  return air.value - speed.value;
}
interface Inputs {
  readonly motion: Motion;
  readonly wind: Air;
  readonly time: Tick;
  readonly duration: Quantity<"simulation s">;
}

// Horizontal drag with coefficient 1 kg/s.
export const drag: Operation<Inputs, Impulse> = ({
  motion,
  wind,
  time,
  duration,
}) => ({
  unit: "N s",
  value:
    dragNewtons(sampleField(wind, motion.position, time), motion.velocity) *
    duration.value,
});
