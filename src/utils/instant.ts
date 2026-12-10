import type { Timekeeper } from "../time";

// The instant a render is drawn at: seconds since the Unix epoch, fractional,
// the unit rich-js effects take their `t` in. Wall-clock time rather than a
// daemon-relative clock, because the daemon restarts routinely (a rebuilt
// binary, the memory backstop) and a relative clock would jump at every restart.
// [LAW:types-are-the-program] Branded, so a millisecond count (`Date.now()`)
// cannot be passed where seconds are meant: `instantOf` is the one way in.
export type Instant = number & { readonly __instant: unique symbol };

export const instantOf = (date: Date): Instant =>
  (date.getTime() / 1000) as Instant;

export function clippedMilliseconds(at: number): number {
  const milliseconds = at * 1000;
  const rounded = Math.round(milliseconds);
  // Recover exact input milliseconds lost in the division into epoch seconds.
  // A genuine fractional millisecond keeps the normal ECMAScript TimeClip.
  const epoch = rounded / 1000 === at ? rounded : milliseconds;
  return Math.trunc(epoch);
}

export const dateOf = (at: Instant): Date => new Date(+clippedMilliseconds(at));

export const isDateInstant = (at: Instant): boolean =>
  Math.abs(clippedMilliseconds(at)) <= 8.64e15;

// The first representable second whose Date reaches a whole millisecond.
// Negative fractions clip toward zero, so a pre-epoch change can already
// be visible during the preceding millisecond. The two domains also have
// different precision near Date's limits.
export function dateBoundary(milliseconds: number): number {
  if (!Number.isFinite(milliseconds)) return milliseconds;
  const first = Math.ceil(milliseconds);
  let seconds = (first <= 0 ? first - 1 : first) / 1000;
  const bits = new DataView(new ArrayBuffer(8));
  const adjacent = (value: number, direction: 1 | -1): number => {
    if (value === 0) return direction * Number.MIN_VALUE;
    bits.setFloat64(0, value);
    const ascending = value > 0 === direction > 0;
    bits.setBigUint64(0, bits.getBigUint64(0) + (ascending ? 1n : -1n));
    return bits.getFloat64(0);
  };
  while (clippedMilliseconds(seconds) < first) seconds = adjacent(seconds, 1);
  for (;;) {
    const prior = adjacent(seconds, -1);
    if (clippedMilliseconds(prior) < first) return seconds;
    seconds = prior;
  }
}

// [LAW:single-enforcer] The clock's wall reading (epoch milliseconds) as the
// instant a stamp carries (epoch seconds): the one conversion, so a stamp is
// never a millisecond count.
export const instantAt = (clock: Pick<Timekeeper, "now">): Instant =>
  instantOf(new Date(clock.now()));

// A time on a session's ANIMATION clock (brandon-menus-sjhy.nt2): seconds,
// like an Instant, but advancing at the session's animation speed — equal to
// the wall instant for a session that has only ever run at 1x. Every looping
// effect, transition and template `frames` reads it; nothing measuring real
// time does.
// [LAW:types-are-the-program] Branded apart from Instant, so a wall instant
// cannot be subtracted from an animation stamp, or handed to an animation where
// animation time is meant: `SessionEffects.clockAt` is the one way in.
export type AnimationTime = number & {
  readonly __animationTime: unique symbol;
};

// A reading of the host's monotonic clock, in seconds: what everything
// scheduled is measured on (a feed's next frame, a menu's idle close, a held
// deferral), because a tick never runs back while the wall may step.
// [LAW:types-are-the-program] Branded apart from Instant, so a wall instant
// is never held where a schedule is meant, or the reverse: `tickAt` is the
// one way in.
export type Tick = number & { readonly __tick: unique symbol };

// [LAW:single-enforcer] The clock's monotonic reading (milliseconds) as the
// tick a schedule is measured on (seconds).
export const tickFromMilliseconds = (ms: number): Tick => (ms / 1000) as Tick;

export const tickAt = (clock: Pick<Timekeeper, "monotonic">): Tick =>
  tickFromMilliseconds(clock.monotonic());

// [LAW:one-source-of-truth] The earliest of some schedules' ticks, or null
// when none holds one: what every owner of a tick, and the renderer's wake
// over them, answers as its next.
export const earliestOf = (ticks: Iterable<Tick | null>): Tick | null => {
  let earliest: Tick | null = null;
  for (const tick of ticks)
    if (tick !== null && (earliest === null || tick < earliest))
      earliest = tick;
  return earliest;
};

// What the host reads as an input's slot in a renderer's mailbox comes: the
// wall instant, for what the bar shows and what is stamped, and the tick, for
// what is scheduled.
export interface Readings {
  readonly at: Instant;
  readonly tick: Tick;
}

// [LAW:single-enforcer] Both readings, taken together.
export const readingsAt = (
  clock: Pick<Timekeeper, "now" | "monotonic">,
): Readings => ({ at: instantAt(clock), tick: tickAt(clock) });
