import { fraction, ratio, subtractRatios } from "./binary.js";
import type { Operation, Point, Quantity } from "./description.js";
import { retainedX } from "./planar.js";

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
  const exactOrigin = retainedX(origin, start);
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
    // A projected or material point can lie on the other side of a seam
    // from its rounded x. Reduce its exact displacement before rounding.
    const sample = retainedX(at, x);
    if (
      exactOrigin ||
      sample ||
      !Number.isFinite(distance) ||
      Math.abs(distance) >= value * (1 - Number.EPSILON)
    ) {
      const [offset, scale] = subtractRatios(
        sample ?? fraction(x),
        exactOrigin ?? fraction(start),
      );
      const denominator = scale * periodTop;
      const numerator = offset * periodBottom;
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
