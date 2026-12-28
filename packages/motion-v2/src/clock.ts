import type { Quantity, Tick } from "./description.js";
import {
  accumulate,
  duration,
  milliseconds,
  scaled,
  delay,
  type Duration,
} from "./duration.js";
import type { Outcome } from "./outcome.js";

export type Elapsed = Quantity<"host ms">;
export type Step = Quantity<"simulation ms">;
export type Advance = Outcome<undefined> & {
  readonly completed: number;
  readonly tick: Tick;
};

type Run = (
  begin: () => number,
  commit: (count: number) => void,
) => Outcome<undefined>;

// Only an accepted interval spends a step. Idle time can advance in one
// span. A separately accepted edit cannot increment the simulation clock.
export function clock(step: Step, run: Run) {
  const ms = step.value;
  if (!Number.isFinite(ms) || ms <= 0)
    throw RangeError("expected a positive simulation step");
  const interval = duration(ms);
  let at = 0,
    owed = 0;
  let part = duration(0);
  let rate = 1;
  let paused = false;
  const instant = (): Tick => ({ unit: "simulation tick", value: at });
  function spend(begin: () => number): Advance {
    const start = at;
    const outcome = run(begin, (n) => {
      at += n;
      owed = Math.max(0, owed - n);
    });
    return { ...outcome, completed: at - start, tick: instant() };
  }
  function advance(count: number): Advance {
    if (
      !Number.isSafeInteger(count) ||
      count < 0 ||
      !Number.isSafeInteger(at + count)
    )
      throw RangeError("expected a representable tick count");
    return spend(() => (paused ? 0 : count));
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
      if (paused) return 0;
      const next = intervals(host);
      owed += next.steps;
      part = next.remainder;
      return Math.min(limit, owed);
    });
  }
  function playback(next: number, change?: boolean | Elapsed): Advance {
    if (!Number.isFinite(next) || next <= 0)
      throw RangeError("expected a positive playback rate");
    const outcome =
      typeof change === "object" ? elapse(change) : spend(() => 0);
    if (outcome.accepted) {
      rate = next;
      if (typeof change === "boolean") paused = change;
    }
    return outcome;
  }
  return {
    pause: () => playback(rate, true),
    resume: (next = rate) => playback(next, false),
    get paused() {
      return paused;
    },
    setRate(next: number, elapsed?: Elapsed) {
      return playback(next, elapsed);
    },
    get rate() {
      return rate;
    },
    elapse,
    delayUntil(deadline: Tick): Elapsed | undefined {
      const due = deadline.value;
      if (!Number.isSafeInteger(due) || due < 0)
        throw RangeError("expected an exact tick");
      if (paused) return undefined;
      if (owed || due <= at) return { unit: "host ms", value: 0 };
      const value = delay(due - at, interval, part, duration(rate));
      if (intervals(duration(value)).steps !== due - at)
        throw RangeError("host delay skips deadline");
      return { unit: "host ms", value };
    },
    get backlog() {
      return owed;
    },
    get remainder() {
      return { unit: "simulation ms", decimal: milliseconds(part) } as const;
    },
    get step(): Step {
      return { unit: "simulation ms", value: ms };
    },
    get tick() {
      return instant();
    },
    advance,
  };
}
