import type { Quantity, Tick } from "./description.js";
import { accumulate, duration, milliseconds, scaled } from "./duration.js";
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
  function elapse(elapsed: Elapsed, limit = Number.MAX_SAFE_INTEGER): Advance {
    if (!Number.isSafeInteger(limit) || limit < 0)
      throw RangeError("invalid interval budget");
    const delta = scaled(duration(elapsed.value), duration(rate));
    return spend(() => {
      if (paused) return 0;
      const next = accumulate(part, delta, interval);
      if (!Number.isSafeInteger(at + owed + next.steps))
        throw RangeError("unrepresentable tick");
      owed += next.steps;
      part = next.remainder;
      return Math.min(limit, owed);
    });
  }
  function setRate(
    next: number,
    elapsed: Elapsed = { unit: "host ms", value: 0 },
  ): Advance {
    if (!Number.isFinite(next) || next <= 0)
      throw RangeError("expected a positive playback rate");
    const outcome = elapse(elapsed);
    if (outcome.accepted) rate = next;
    return outcome;
  }
  return {
    pause() {
      const outcome = spend(() => 0);
      if (outcome.accepted) paused = true;
      return outcome;
    },
    resume(next = rate) {
      const outcome = setRate(next);
      if (outcome.accepted) paused = false;
      return outcome;
    },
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
    get step(): Step {
      return { unit: "simulation ms", value: ms };
    },
    get tick() {
      return instant();
    },
    advance,
  };
}
