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

  const originRemainder = typeof start === "number" ? start % value : undefined;
  const exactOrigin = typeof start === "number" ? fraction(start) : start;
  const [periodTop, periodBottom] = fraction(value);
  return (at) => {
    // [LAW:locality-or-seam] The author chooses the frame for each stripe.
    if (at.frame !== frame) throw RangeError("foreign stripe frame");
    const x = abscissa(at);
    // Reduce before subtracting so a distant coordinate cannot erase the
    // origin's fractional phase.
    if (typeof x === "number" && originRemainder !== undefined) {
      const distance = (x % value) - originRemainder;
      // Inside one period the sign chooses the wrap. At the period itself
      // rounding could have hidden a remainder on either side.
      if (Math.abs(distance) < value) {
        const phase = distance / value;
        return distance < 0 ? Math.min(lastPhase, 1 + phase) : phase + 0;
      }
    }
    // A projected or material point can lie on the other side of a seam
    // from its rounded x. Reduce its exact displacement before rounding.
    const [offset, scale] = subtractRatios(
      typeof x === "number" ? fraction(x) : x,
      exactOrigin,
    );
    const denominator = scale * periodTop;
    const numerator = offset * periodBottom;
    const residue = ((numerator % denominator) + denominator) % denominator;
    return Math.min(lastPhase, ratio(residue, denominator));
  };
}
