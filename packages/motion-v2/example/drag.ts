import type { Operation, Point, Quantity } from "@promptctl/candymotion";

export type Tick = Quantity<"simulation tick">;
export type Sample = (at: Point<"world">, time: Tick) => number;
export type Air = { readonly sample: Sample };
export type Motion = {
  readonly position: Point<"world">;
  readonly metresPerSecond: number;
};
export type Impulse = Quantity<"N s">;
type Inputs = {
  readonly motion: Motion;
  readonly wind: Air;
  readonly time: Tick;
  readonly duration: Quantity<"simulation s">;
};

// Horizontal drag with coefficient 1 kg/s.
export const drag: Operation<Inputs, Impulse> = ({
  motion,
  wind,
  time,
  duration,
}) => ({
  unit: "N s",
  value:
    (wind.sample(motion.position, time) - motion.metresPerSecond) *
    duration.value,
});
