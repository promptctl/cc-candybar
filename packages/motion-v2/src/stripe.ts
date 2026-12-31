import { components, fraction, ratio } from "./binary.js";
import type { Operation, Point, Quantity } from "./description.js";

/** A repeating stripe along the frame's positive x axis. */
export function stripePhase<F>(
  origin: Point<F>,
  period: Quantity<"m" | "px">,
): Operation<Point<F>, number> {
  const frame = origin.frame;
  const start = origin.x;
  const { unit, value } = period;
  if (
    (unit !== "m" && unit !== "px") ||
    (frame === "world" && unit !== "m") ||
    !Number.isFinite(start) ||
    !Number.isFinite(value) ||
    value <= 0
  )
    throw RangeError("expected a finite origin and positive stripe period");

  const originRemainder = start % value;
  const [periodTop, periodBottom] = fraction(value);
  return (at) => {
    // [LAW:locality-or-seam] The author chooses the frame for each stripe.
    if (at.frame !== frame) throw RangeError("foreign stripe frame");
    const x = at.x;
    if (!Number.isFinite(x))
      throw RangeError("expected a finite stripe coordinate");
    // Reduce before subtracting so a distant coordinate cannot erase the
    // origin's fractional phase.
    const remainder = x % value;
    const distance = remainder - originRemainder;
    // Near a seam, subtraction can round onto the next period. Compare
    // the exact binary coordinates before choosing the side of the seam.
    if (
      !Number.isFinite(distance) ||
      Math.abs(distance) >= value * (1 - Number.EPSILON)
    ) {
      const [point, origin, scale] = components(x, start);
      const denominator = scale * periodTop;
      const numerator = (point - origin) * periodBottom;
      const residue = ((numerator % denominator) + denominator) % denominator;
      return Math.min(1 - Number.EPSILON / 2, ratio(residue, denominator));
    }
    const residue = distance % value;
    const phase = residue / value;
    return residue < 0
      ? Math.min(1 - Number.EPSILON / 2, 1 + phase)
      : phase + 0;
  };
}
