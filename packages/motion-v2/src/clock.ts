import type { Tick } from "./description.js";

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
  return Object.freeze({ unit: "simulation tick", value }) as Tick;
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

// [LAW:single-enforcer] A request reserves room for unspent elapsed time,
// including when the author also asks for explicit simulation steps.
function span(start: Clock, request: { steps: number } | { limit: number }) {
  const p = start.pendingNs;
  const step = start.stepNs * p.denominator;
  const owed = p.numerator / step;
  const direct = "steps" in request;
  const additional = direct ? BigInt(request.steps) : 0n;
  if (owed + additional > BigInt(Number.MAX_SAFE_INTEGER - start.tick.value))
    return undefined;
  const count = direct ? request.steps : Math.min(Number(owed), request.limit);
  return {
    start,
    end: start.tick.value + count,
    at(value: number): Clock {
      // Subtracting whole steps preserves a reduced fraction.
      const pendingNs = direct
        ? p
        : Object.freeze({
            numerator: p.numerator - BigInt(value - start.tick.value) * step,
            denominator: p.denominator,
          });
      return Object.freeze({ ...start, tick: tick(value), pendingNs });
    },
  };
}

export function steps(clock: Clock, count: number) {
  if (clock.paused || !Number.isSafeInteger(count) || count < 0)
    return undefined;
  return span(clock, { steps: count });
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
  return span(
    Object.freeze({
      ...clock,
      pendingNs,
      rate: ratio(numerator, denominator),
      paused,
    }),
    { limit: clock.paused && paused ? 0 : maxSteps },
  );
}

// [LAW:no-ambient-temporal-coupling] Round up only at the host boundary.
// A timer must not fire early because its duration was truncated.
export function delayNs(clock: Clock, target: Tick) {
  const d = target.value;
  if (clock.paused) return undefined;
  const { rate, pendingNs: p } = clock;
  const needed =
    BigInt(d - clock.tick.value) * clock.stepNs * p.denominator - p.numerator;
  if (needed <= 0n) return 0n;
  const divisor = p.denominator * rate.numerator;
  const delay = (needed * rate.denominator + divisor - 1n) / divisor;
  // The least representable host delay can fund several ticks. Check the
  // same clock input the host will submit before promising that wake.
  if (!elapsed(clock, delay, {})) throw RangeError("delay exceeds tick range");
  return delay;
}
