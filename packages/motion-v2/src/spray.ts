import { inUnit, type Quantity } from "./description.js";
import type { Velocity } from "./placement.js";
import { unitBearing, type Bearing } from "./source.js";

export type SprayAim = "world" | "local";

/** A fan or a repeating sequence of directions, measured in the chosen frame. */
export type Spray<A extends SprayAim = SprayAim> = {
  readonly aim: A;
  readonly speed: Quantity<"m/s">;
} & (
  | {
      readonly direction: Bearing;
      readonly halfAngle: Quantity<"rad">;
      readonly directions?: never;
    }
  | {
      readonly directions: readonly Bearing[];
      readonly direction?: never;
      readonly halfAngle?: never;
    }
);

export type CapturedSpray<A extends SprayAim = SprayAim> = {
  readonly aim: A;
  readonly speed: number;
} & (
  | {
      readonly kind: "fan";
      readonly direction: Bearing;
      readonly halfAngle: number;
    }
  | { readonly kind: "sequence"; readonly directions: readonly Bearing[] }
);

// [LAW:one-source-of-truth] Read each authored row once. A provider may
// reuse its row storage, and an accepted request outlives that storage.
export function captureSpray<A extends SprayAim>(
  spray: Spray<A>,
): CapturedSpray<A> {
  const { aim, speed } = spray;
  if (aim !== "world" && aim !== "local")
    throw RangeError("expected a spray frame");
  const metresPerSecond = inUnit("m/s", speed);
  if (metresPerSecond < 0)
    throw RangeError("expected a nonnegative spray speed");
  const { directions, direction, halfAngle } = spray;
  if (directions !== undefined) {
    if (direction !== undefined || halfAngle !== undefined)
      throw RangeError("expected one spray distribution");
    const length = directions.length;
    if (!Number.isSafeInteger(length) || length < 1)
      throw RangeError("expected at least one spray direction");
    const rows: Bearing[] = [];
    for (let i = 0; i < length; i++) rows.push(unitBearing(directions[i]!));
    return Object.freeze({
      kind: "sequence",
      aim,
      speed: metresPerSecond,
      directions: Object.freeze(rows),
    });
  }
  const angle = inUnit("rad", halfAngle!);
  if (angle < 0 || angle > Math.PI)
    throw RangeError("expected a spray half angle from 0 to π");
  return Object.freeze({
    kind: "fan",
    aim,
    speed: metresPerSecond,
    direction: unitBearing(direction!),
    halfAngle: angle,
  });
}

export function worldSpray(spray: Spray<"world">): CapturedSpray<"world"> {
  const captured = captureSpray(spray);
  if (captured.aim !== "world") throw RangeError("expected a world spray");
  return captured;
}

// Ordinals belong to the request, independently of the flight's grain numbers.
export function sprayVector(
  spray: CapturedSpray,
  ordinal: number,
  count: number,
  rotation?: number,
): readonly [xPerSecond: number, yPerSecond: number] {
  let x: number, y: number;
  if (spray.kind === "sequence") {
    [x, y] = spray.directions[ordinal % spray.directions.length]!;
  } else {
    const angle =
      count === 1 ? 0 : spray.halfAngle * ((2 * ordinal) / (count - 1) - 1);
    const cos = Math.cos(angle),
      sin = Math.sin(angle);
    const [u, v] = spray.direction;
    // A rotation can round a component above one. Normalize before scaling
    // so even the largest finite authored speed remains finite.
    x = u * cos - v * sin;
    y = u * sin + v * cos;
  }
  // Rotate only the sampled direction. A sequence can be much larger than
  // the number of grains due in this interval.
  if (rotation !== undefined) {
    const cos = Math.cos(rotation),
      sin = Math.sin(rotation);
    [x, y] = unitBearing([x * cos - y * sin, x * sin + y * cos]);
  } else if (spray.kind === "fan") [x, y] = unitBearing([x, y]);
  return [x * spray.speed, y * spray.speed];
}

export function sprayVelocity(
  spray: CapturedSpray,
  ordinal: number,
  count: number,
  rotation?: number,
): Velocity {
  const [xPerSecond, yPerSecond] = sprayVector(spray, ordinal, count, rotation);
  return { frame: "world", xPerSecond, yPerSecond };
}
