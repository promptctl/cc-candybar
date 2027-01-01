import {
  inUnit,
  type Interval,
  type Point,
  type Quantity,
  type Step,
} from "./description.js";
import { capture, compare } from "./planar.js";
import type { BodyId } from "./roster.js";

/** One new solved reaction, measured on the named plate's material rim. */
export interface Impact {
  readonly on: BodyId;
  readonly other: BodyId;
  readonly at: Point<symbol>;
  readonly normal: { readonly unit: "N s"; readonly value: number };
  readonly interval: Interval;
  readonly offset: Step;
}
export const noImpacts: readonly Impact[] = Object.freeze([]);

/** Recover a measured point in its specific material frame. */
export function impactAt<S extends symbol, P extends symbol>(
  frame: S,
  point: Point<P> &
    (symbol extends P ? unknown : P extends NoInfer<S> ? unknown : never),
): Point<S> {
  const expected: symbol = frame;
  if (point.frame !== expected)
    throw RangeError("impact belongs to another material frame");
  return capture(frame, point);
}

// [LAW:one-source-of-truth] Equal reactions use time, then the material
// point. The producer retains admission order for the final tie.
export function impactOn(impacts: readonly Impact[], on: BodyId) {
  let best: Impact | undefined;
  for (const impact of impacts) {
    if (impact.on !== on) continue;
    if (
      !best ||
      impact.normal.value > best.normal.value ||
      (impact.normal.value === best.normal.value &&
        (impact.offset.value < best.offset.value ||
          (impact.offset.value === best.offset.value &&
            compare(impact.at, best.at) < 0)))
    )
      best = impact;
  }
  return best;
}

/** Select a new reaction only when its normal impulse exceeds the rating. */
export function ratedImpact(
  impacts: readonly Impact[],
  on: BodyId,
  rating: Quantity<"N s">,
) {
  const limit = inUnit("N s", rating);
  if (limit < 0) throw RangeError("expected a nonnegative impulse rating");
  const impact = impactOn(impacts, on);
  return impact && impact.normal.value > limit ? impact : undefined;
}
