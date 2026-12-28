import type { Quantity, Tick } from "./description.js";
import { accumulate, duration, milliseconds } from "./duration.js";
import type { Outcome } from "./outcome.js";

export type Elapsed = Quantity<"host ms">;
export type Step = Quantity<"simulation ms">;
export type Advance = Outcome<undefined> & {
  readonly completed: number;
  readonly tick: Tick;
};

type Run = (
  limit: number,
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
  const instant = (): Tick => ({ unit: "simulation tick", value: at });
  function advance(count: number): Advance {
    if (
      !Number.isSafeInteger(count) ||
      count < 0 ||
      !Number.isSafeInteger(at + count)
    )
      throw RangeError("expected a representable tick count");
    const start = at,
      end = at + count;
    let outcome: Outcome<undefined>;
    do {
      outcome = run(end - at, (n) => {
        at += n;
        owed = Math.max(0, owed - n);
      });
    } while (outcome.accepted && at < end);
    return { ...outcome, completed: at - start, tick: instant() };
  }
  function elapse(elapsed: Elapsed, limit = Number.MAX_SAFE_INTEGER): Advance {
    if (!Number.isSafeInteger(limit) || limit < 0)
      throw RangeError("invalid interval budget");
    const delta = duration(elapsed.value);
    const next = accumulate(part, delta, interval);
    if (!Number.isSafeInteger(at + owed + next.steps))
      throw RangeError("unrepresentable tick");
    const result = run(0, () => {
      owed += next.steps;
      part = next.remainder;
    });
    if (!result.accepted) return { ...result, completed: 0, tick: instant() };
    return advance(Math.min(limit, owed));
  }
  return {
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
