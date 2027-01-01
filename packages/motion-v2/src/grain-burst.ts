import type { Point } from "./description.js";
import type { Launch } from "./flight.js";
import type { Population } from "./grains.js";
import type { Velocity } from "./placement.js";
import { captureWorldPoint } from "./physical-point.js";
import { sprayVelocity, type CapturedSpray } from "./spray.js";
import type { GrainSource } from "./grain-source.js";

export type OrientedSpray =
  | { readonly spray: CapturedSpray<"world">; readonly rotation?: never }
  | { readonly spray: CapturedSpray<"local">; readonly rotation: number };

// The authored rows stay shared. The sampler rotates only the rows actually
// used by a birth, before multiplying by the authored speed.
export function orientSpray(
  spray: CapturedSpray,
  rotation: number,
): OrientedSpray {
  if (!Number.isFinite(rotation)) throw RangeError("invalid spray rotation");
  return spray.aim === "world"
    ? { spray: spray as CapturedSpray<"world"> }
    : { spray: spray as CapturedSpray<"local">, rotation };
}

/** A batch has no grain numbers until its flight accepts it. */
export type GrainBurst = {
  readonly kind: "burst";
  readonly at: Point<"world">;
  readonly count: number;
} & (
  | {
      readonly velocity?: Velocity;
      readonly spray?: never;
      readonly carried?: never;
      readonly rotation?: never;
    }
  | (OrientedSpray & {
      readonly carried?: Velocity;
      readonly velocity?: never;
    })
);

export function captureBurst(burst: GrainBurst): GrainBurst {
  const { at, count, velocity, spray, carried, rotation } = burst;
  if (!Number.isSafeInteger(count) || count < 0)
    throw RangeError("expected a nonnegative whole grain count");
  const point = captureWorldPoint(at);
  if (spray !== undefined) {
    if (velocity !== undefined)
      throw RangeError("expected one launch distribution");
    return Object.freeze({
      kind: "burst",
      at: point,
      count,
      ...orientSpray(spray, rotation ?? 0),
      ...(carried && { carried: captureVelocity(carried) }),
    });
  }
  if (velocity === undefined)
    return Object.freeze({ kind: "burst", at: point, count });
  return Object.freeze({
    kind: "burst",
    at: point,
    count,
    velocity: captureVelocity(velocity),
  });
}

function captureVelocity(velocity: Velocity): Velocity {
  const { frame, xPerSecond, yPerSecond } = velocity;
  if (
    frame !== "world" ||
    !Number.isFinite(xPerSecond) ||
    !Number.isFinite(yPerSecond)
  )
    throw RangeError("invalid burst velocity");
  return Object.freeze({ frame, xPerSecond, yPerSecond });
}

// [LAW:single-enforcer] Only the flight knows its live and reserved names.
// Numbered and stock arrivals have already joined the proposed population.
export function* allocateBursts<P extends symbol>(
  prior: Population<P>,
  bursts: ReadonlyArray<BurstRequest>,
  capacity: (
    source: GrainSource,
    count: number,
    request: BurstRequest,
  ) => number,
  accept: (source: GrainSource, count: number, served: number) => void,
  blocked: (at: Point<"world">) => boolean,
): Generator<{ readonly grain: Launch; readonly source: GrainSource }> {
  let number = 0;
  for (const request of bursts) {
    const {
      burst: { at, count, velocity, spray, carried, rotation },
      source,
    } = request;
    const allowed = capacity(source, count, request);
    let served = 0;
    for (let ordinal = 0; ordinal < allowed; ordinal++) {
      if (blocked(at)) break;
      while (prior.members.member(number)) number++;
      if (!Number.isSafeInteger(number))
        throw RangeError("grain numbers exhausted");
      const angle =
        count === 1 ? 0 : ((2 * ordinal) / (count - 1) - 1) * (Math.PI / 6);
      const kick = spray && sprayVelocity(spray, ordinal, count, rotation);
      yield {
        source,
        grain: {
          number,
          at,
          velocity:
            velocity ??
            (kick
              ? carried
                ? {
                    frame: "world",
                    xPerSecond: kick.xPerSecond + carried.xPerSecond,
                    yPerSecond: kick.yPerSecond + carried.yPerSecond,
                  }
                : kick
              : {
                  frame: "world",
                  xPerSecond: 2 * Math.sin(angle),
                  yPerSecond: 2 * Math.cos(angle),
                }),
        },
      };
      served++;
      number++;
    }
    accept(source, count, served);
  }
}
export interface BurstRequest {
  readonly burst: GrainBurst;
  readonly source: GrainSource;
}
