import { fraction, ratio, subtractRatios } from "./binary.js";
import type { Operation, Point, Quantity } from "./description.js";
import { abscissa } from "./planar.js";

// The last representable phase before the next cycle.
const lastPhase = 1 - Number.EPSILON / 2;

/** A repeating stripe along the frame's positive x axis. */
export function stripePhase<F>(
  origin: Point<F>,
  period: Quantity<"m" | "px">,
): Operation<Point<F>, number> {
  const frame = origin.frame;
  const start = abscissa(origin);
  const { unit, value } = period;
  if (
    (unit !== "m" && unit !== "px") ||
    (frame === "world" && unit !== "m") ||
    !Number.isFinite(value) ||
    value <= 0
  )
    throw RangeError("expected a finite origin and positive stripe period");

  const [periodTop, periodBottom] = fraction(value);
  return (at) => {
    // [LAW:locality-or-seam] The author chooses the frame for each stripe.
    if (at.frame !== frame) throw RangeError("foreign stripe frame");
    // Reduce the exact displacement before rounding. Subtracting rounded
    // remainders can move even a plain mark across a colour boundary.
    const [offset, scale] = subtractRatios(abscissa(at), start);
    const denominator = scale * periodTop;
    const numerator = offset * periodBottom;
    const residue = ((numerator % denominator) + denominator) % denominator;
    return Math.min(lastPhase, ratio(residue, denominator));
  };
}
