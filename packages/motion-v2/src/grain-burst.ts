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

export interface BurstSite {
  readonly at: Point<"world">;
  readonly velocity?: Velocity;
}
export interface BurstLocation {
  readonly at: Point<"world">;
  /** Identity of the straight span containing this site. */
  readonly section: object | undefined;
  /** Distinguishes repeated uses of the same path. */
  readonly path: number;
  /** Last requested ordinal on this path. */
  readonly last: number;
}
export interface BurstSites {
  readonly locate: (ordinal: number, count: number) => BurstLocation;
  readonly sample: (ordinal: number, count: number) => BurstSite;
}
// A contiguous prefix needs no ordinal list. Spatially blocked requests keep
// their original ordinals when the remaining sites are admitted.
export type BurstReservation = number | readonly number[];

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
  readonly count: number;
} & (
  | { readonly at: Point<"world">; readonly sites?: never }
  | { readonly sites: BurstSites; readonly at?: never }
) &
  (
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
  const { at, sites, count, velocity, spray, carried, rotation } = burst;
  if (!Number.isSafeInteger(count) || count < 0)
    throw RangeError("expected a nonnegative whole grain count");
  const origin = sites ? { sites } : { at: captureWorldPoint(at!) };
  if (spray !== undefined) {
    if (velocity !== undefined)
      throw RangeError("expected one launch distribution");
    return Object.freeze({
      kind: "burst",
      ...origin,
      count,
      ...orientSpray(spray, rotation ?? 0),
      ...(carried && { carried: captureVelocity(carried) }),
    });
  }
  if (velocity === undefined)
    return Object.freeze({ kind: "burst", ...origin, count });
  return Object.freeze({
    kind: "burst",
    ...origin,
    count,
    velocity: captureVelocity(velocity),
  });
}

export function burstSite(burst: GrainBurst, ordinal: number): BurstSite {
  return burst.sites
    ? burst.sites.sample(ordinal, burst.count)
    : { at: burst.at };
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
  bursts: readonly BurstRequest[],
  reserve: (request: BurstRequest) => BurstReservation,
): Generator<{ readonly grain: Launch; readonly source: GrainSource }> {
  let number = 0;
  for (const request of bursts) {
    const { burst, source } = request;
    const { count, velocity, spray, carried, rotation } = burst;
    const reservation = reserve(request);
    const allowed =
      typeof reservation === "number" ? reservation : reservation.length;
    for (let index = 0; index < allowed; index++) {
      const ordinal =
        typeof reservation === "number" ? index : reservation[index]!;
      const site = burstSite(burst, ordinal);
      while (prior.members.member(number)) number++;
      if (!Number.isSafeInteger(number))
        throw RangeError("grain numbers exhausted");
      const angle =
        count === 1 ? 0 : ((2 * ordinal) / (count - 1) - 1) * (Math.PI / 6);
      const kick = spray && sprayVelocity(spray, ordinal, count, rotation);
      const launch = velocity ??
        kick ?? {
          frame: "world" as const,
          xPerSecond: 2 * Math.sin(angle),
          yPerSecond: 2 * Math.cos(angle),
        };
      const offset = site.velocity ?? carried;
      yield {
        source,
        grain: {
          number,
          at: site.at,
          velocity: offset
            ? {
                frame: "world",
                xPerSecond: launch.xPerSecond + offset.xPerSecond,
                yPerSecond: launch.yPerSecond + offset.yPerSecond,
              }
            : launch,
        },
      };
      number++;
    }
  }
}
export interface BurstRequest {
  readonly burst: GrainBurst;
  readonly source: GrainSource;
}
