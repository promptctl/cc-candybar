import type { Point } from "./description.js";
import type { Launch } from "./flight.js";
import type { Population } from "./grains.js";
import type { Velocity } from "./placement.js";
import { captureWorldPoint } from "./physical-point.js";
import { sprayVelocity, type CapturedSpray } from "./spray.js";

/** A batch has no grain numbers until its flight accepts it. */
export type GrainBurst = {
  readonly kind: "burst";
  readonly at: Point<"world">;
  readonly count: number;
} & (
  | { readonly velocity?: Velocity; readonly spray?: never }
  | { readonly spray: CapturedSpray<"world">; readonly velocity?: never }
);

export function captureBurst({
  at,
  count,
  velocity,
  spray,
}: GrainBurst): GrainBurst {
  if (!Number.isSafeInteger(count) || count < 0)
    throw RangeError("expected a nonnegative whole grain count");
  const point = captureWorldPoint(at);
  if (spray !== undefined) {
    if (velocity !== undefined)
      throw RangeError("expected one launch distribution");
    return Object.freeze({ kind: "burst", at: point, count, spray });
  }
  if (velocity === undefined)
    return Object.freeze({ kind: "burst", at: point, count });
  const { frame, xPerSecond, yPerSecond } = velocity;
  if (
    frame !== "world" ||
    !Number.isFinite(xPerSecond) ||
    !Number.isFinite(yPerSecond)
  )
    throw RangeError("invalid burst velocity");
  return Object.freeze({
    kind: "burst",
    at: point,
    count,
    velocity: Object.freeze({ frame, xPerSecond, yPerSecond }),
  });
}

// [LAW:single-enforcer] Only the flight knows its live and reserved names.
// Allocate in request order after reserving every numbered arrival, including
// arrivals that appeared later in the batch.
export function allocateBursts<P extends symbol>(
  prior: Population<P>,
  reserved: Iterable<number>,
  bursts: readonly GrainBurst[],
): Launch[] {
  const taken = new Set(reserved);
  const births: Launch[] = [];
  let number = 0;
  for (const { at, count, velocity, spray } of bursts) {
    for (let ordinal = 0; ordinal < count; ordinal++) {
      while (taken.has(number) || prior.members.member(number)) number++;
      if (!Number.isSafeInteger(number))
        throw RangeError("grain numbers exhausted");
      const angle =
        count === 1 ? 0 : ((2 * ordinal) / (count - 1) - 1) * (Math.PI / 6);
      births.push({
        number,
        at,
        velocity:
          velocity ??
          (spray
            ? sprayVelocity(spray, ordinal, count)
            : {
                frame: "world",
                xPerSecond: 2 * Math.sin(angle),
                yPerSecond: 2 * Math.cos(angle),
              }),
      });
      number++;
    }
  }
  return births;
}
