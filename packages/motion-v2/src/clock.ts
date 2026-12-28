import type { Interval, Step, Quantity, Tick } from "./description.js";
import {
  accumulate,
  duration,
  milliseconds,
  scaled,
  delay,
  type Duration,
} from "./duration.js";
import type { Report } from "./occurrence.js";

export type Elapsed = Quantity<"host ms">;
export type Forecast =
  | {
      readonly paused: boolean;
      readonly wake: undefined;
      readonly unavailable?: never;
    }
  | {
      readonly paused: false;
      readonly wake: { readonly tick: Tick; readonly delay: Elapsed };
      readonly unavailable?: never;
    }
  | {
      readonly paused: false;
      readonly wake: undefined;
      readonly unavailable: Tick;
    };
export type Advance = Report & {
  readonly completed: number;
  readonly tick: Tick;
};

type Run = (
  begin: () => number | undefined,
  commit: (count: number) => void,
  next: () => Interval,
) => Report;

export interface ClockState {
  readonly step: Step;
  readonly at: number;
  readonly owed: number;
  readonly part: Duration;
  readonly rate: number;
  readonly paused: boolean;
}
// Only an accepted interval spends a step. Idle time can advance in one
// span. A separately accepted edit cannot increment the simulation clock.
export function clock(
  step: Step,
  run: Run,
  due: (at: number) => number | undefined,
  saved?: ClockState,
) {
  const ms = step.value;
  if (!Number.isFinite(ms) || ms <= 0)
    throw RangeError("expected a positive simulation step");
  const interval = duration(ms);
  let { at, owed, part, rate, paused } = saved ?? {
    at: 0,
    owed: 0,
    part: duration(0),
    rate: 1,
    paused: false,
  };
  const instant = (value = at): Tick =>
    Object.freeze({ unit: "simulation tick", value });
  const next = (): Interval =>
    Object.freeze({ start: instant(), end: instant(at + 1), step });
  function spend(begin: () => number | undefined): Advance {
    const start = at;
    const outcome = run(
      begin,
      (n) => {
        at += n;
        owed = Math.max(0, owed - n);
      },
      next,
    );
    return { ...outcome, completed: at - start, tick: instant() };
  }
  function advance(count: number): Advance {
    if (
      !Number.isSafeInteger(count) ||
      count < 0 ||
      !Number.isSafeInteger(at + count)
    )
      throw RangeError("expected a representable tick count");
    return spend(() => (paused ? undefined : count));
  }
  function intervals(host: Duration) {
    const next = accumulate(part, scaled(host, duration(rate)), interval);
    if (!Number.isSafeInteger(at + owed + next.steps))
      throw RangeError("unrepresentable tick");
    return next;
  }
  function elapse(elapsed: Elapsed, limit = Number.MAX_SAFE_INTEGER): Advance {
    if (!Number.isSafeInteger(limit) || limit < 0)
      throw RangeError("invalid interval budget");
    const host = duration(elapsed.value);
    return spend(() => {
      if (paused) return undefined;
      const next = intervals(host);
      owed += next.steps;
      part = next.remainder;
      return Math.min(limit, owed);
    });
  }
  function setRate(next: number, elapsed?: Elapsed): Advance {
    if (!Number.isFinite(next) || next <= 0)
      throw RangeError("expected a positive playback rate");
    const outcome =
      elapsed === undefined ? spend(() => undefined) : elapse(elapsed);
    if (outcome.accepted) rate = next;
    return outcome;
  }
  function playback(stop: boolean, next = rate) {
    const outcome = setRate(next);
    if (outcome.accepted) paused = stop;
    return outcome;
  }
  function delayUntil(deadline: Tick): Elapsed | undefined {
    const due = deadline.value;
    if (!Number.isSafeInteger(due) || due < 0)
      throw RangeError("expected an exact tick");
    if (paused) return undefined;
    if (owed || due <= at) return { unit: "host ms", value: 0 };
    const value = delay(due - at, interval, part, duration(rate));
    if (intervals(duration(value)).steps !== due - at)
      throw RangeError("host delay skips deadline");
    return { unit: "host ms", value };
  }
  function forecast(): Forecast {
    const requested = due(at);
    if (requested === undefined || paused) return { paused, wake: undefined };
    const tick = instant(requested);
    try {
      const delay = delayUntil(tick);
      if (delay) return { paused: false, wake: { tick, delay } };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
    return { paused: false, wake: undefined, unavailable: tick };
  }
  const time = {
    pause: () => playback(true),
    resume: (next?: number) => playback(false, next),
    get paused() {
      return paused;
    },
    setRate,
    get rate() {
      return rate;
    },
    elapse,
    get backlog() {
      return owed;
    },
    get remainder() {
      return { unit: "simulation ms", decimal: milliseconds(part) } as const;
    },
    delayUntil,
    get wake() {
      const prediction = forecast();
      if (prediction.unavailable)
        throw RangeError("unrepresentable host delay");
      return prediction.wake;
    },
    get step(): Step {
      return { unit: "simulation ms", value: ms };
    },
    get tick() {
      return instant();
    },
    advance,
  };
  return {
    time,
    forecast,
    snapshot: (): ClockState => ({ step, at, owed, part, rate, paused }),
  };
}
