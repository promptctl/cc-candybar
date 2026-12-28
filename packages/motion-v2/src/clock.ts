import type { Quantity } from "./description.js";

export type Tick = Quantity<"simulation tick">;

export interface Ratio {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

export interface Clock {
  readonly tick: Tick;
  readonly stepNs: bigint;
  readonly pendingNs: Ratio;
  readonly rate: Ratio;
  readonly paused: boolean;
}

export interface Playback {
  readonly rate?: Ratio;
  readonly paused?: boolean;
  readonly maxSteps?: number;
}

// [LAW:one-source-of-truth] The balance holds whole steps and fractional
// nanoseconds together. Neither a frame boundary nor a rate change rounds it.
function ratio(numerator: bigint, denominator: bigint): Ratio {
  let a = numerator,
    b = denominator;
  while (b) [a, b] = [b, a % b];
  return Object.freeze({
    numerator: numerator / a,
    denominator: denominator / a,
  });
}

export function tick(value: number): Tick {
  if (!Number.isSafeInteger(value) || value < 0)
    throw RangeError("invalid tick");
  return Object.freeze({ unit: "simulation tick", value });
}

export function initial(stepNs: bigint): Clock {
  if (stepNs <= 0n) throw RangeError("invalid step");
  return Object.freeze({
    tick: tick(0),
    stepNs,
    pendingNs: ratio(0n, 1n),
    rate: ratio(1n, 1n),
    paused: false,
  });
}

export function elapsed(clock: Clock, ns: bigint, update: Playback) {
  const {
    rate = clock.rate,
    paused = clock.paused,
    maxSteps = Number.MAX_SAFE_INTEGER,
  } = update;
  const { numerator, denominator } = rate;
  if (
    ns < 0n ||
    numerator <= 0n ||
    denominator <= 0n ||
    !Number.isSafeInteger(maxSteps) ||
    maxSteps < 0
  )
    return undefined;
  const p = clock.pendingNs,
    r = clock.rate;
  const pendingNs = clock.paused
    ? p
    : ratio(
        p.numerator * r.denominator + ns * r.numerator * p.denominator,
        p.denominator * r.denominator,
      );
  const steps = pendingNs.numerator / (pendingNs.denominator * clock.stepNs);
  if (steps > BigInt(Number.MAX_SAFE_INTEGER - clock.tick.value))
    return undefined;
  return {
    clock: Object.freeze({
      ...clock,
      pendingNs,
      rate: ratio(numerator, denominator),
      paused,
    }),
    count: clock.paused && paused ? 0 : Math.min(Number(steps), maxSteps),
  };
}

export function advance(
  clock: Clock,
  count: number,
  source: "host" | "direct",
): Clock {
  const p = clock.pendingNs;
  return Object.freeze({
    ...clock,
    tick: tick(clock.tick.value + count),
    pendingNs:
      source === "direct"
        ? p
        : ratio(
            p.numerator - BigInt(count) * clock.stepNs * p.denominator,
            p.denominator,
          ),
  });
}

// [LAW:no-ambient-temporal-coupling] Round up only at the host boundary.
// A timer must not fire early because its duration was truncated.
export function delayNs(clock: Clock, target: Tick) {
  const d = tick(target.value).value;
  if (clock.paused) return undefined;
  const { rate, pendingNs: p } = clock;
  const needed =
    BigInt(d - clock.tick.value) * clock.stepNs * p.denominator - p.numerator;
  if (needed <= 0n) return 0n;
  const divisor = p.denominator * rate.numerator;
  return (needed * rate.denominator + divisor - 1n) / divisor;
}
