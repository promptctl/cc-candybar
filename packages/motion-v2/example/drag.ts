import type { Operation, Point, Quantity } from "@promptctl/candymotion";

export type Tick = Quantity<"simulation tick">;
export type Speed = Quantity<"m/s">;
export type Sample = (at: Point<"world">, time: Tick) => Speed;
export type Air = { readonly sample: Sample };
export type Motion = {
  readonly position: Point<"world">;
  readonly velocity: Speed;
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
    (wind.sample(motion.position, time).value - motion.velocity.value) *
    duration.value,
});
